import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { resolveMoondogStateDirectory } from "./state-directory.mjs";
import { readAppleImportSaveTime } from "../importers/apple-music-library/save-time.mjs";

export function defaultAppleMusicImportsRootFor(environment = process.env) {
  return path.join(resolveMoondogStateDirectory(environment), "apple-music-library", "imports");
}

export function resolveAppleMusicImportsRoot(environment = process.env) {
  const configured = environment.MOONDOG_APPLE_IMPORTS_ROOT?.trim();
  if (!configured) return defaultAppleMusicImportsRootFor(environment);
  if (!path.isAbsolute(configured)) {
    throw new TypeError("MOONDOG_APPLE_IMPORTS_ROOT must be an absolute path");
  }
  return path.resolve(configured);
}

const uuidDirectoryPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maximumManifestBytes = 256 * 1024;
const isSourceDigest = value => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);

function missingStatus() {
  return {
    source: "apple_music_library_xml",
    state: "missing",
    valid_batches: 0,
    invalid_batches: 0,
    latest: null,
    semantics: {
      library_snapshot_available: false,
      complete_listening_history_available: false,
      profile_materialization_ready: false,
    },
  };
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

function requireCount(record, key) {
  const value = record?.[key];
  if (!isNonNegativeInteger(value)) {
    throw new Error("manifest_count_invalid");
  }
  return value;
}

function sanitizeManifest(manifest) {
  if (
    !manifest ||
    manifest.schema_version !== "apple-music-library-import-manifest/1"
  ) {
    throw new Error("manifest_schema_invalid");
  }

  const capturedAt = manifest.source?.captured_at;
  if (
    typeof capturedAt !== "string" ||
    !Number.isFinite(Date.parse(capturedAt))
  ) {
    throw new Error("manifest_timestamp_invalid");
  }

  if (
    typeof manifest.subject_id !== "string" ||
    !uuidDirectoryPattern.test(manifest.subject_id) ||
    manifest.semantics?.source_is_library_snapshot !== true ||
    manifest.semantics?.source_is_complete_listening_history !== false ||
    manifest.semantics?.aggregate_counts_expanded_into_events !== false ||
    manifest.semantics?.explicit_states_projected_into_taste_events !== false
  ) {
    throw new Error("manifest_semantics_invalid");
  }

  return {
    subject_id: manifest.subject_id.toLowerCase(),
    captured_at: new Date(capturedAt).toISOString(),
    tracks: requireCount(manifest.counts, manifest.warning_counts?.non_music_media_excluded ? "track_refs" : "source_tracks"),
    playlists: requireCount(manifest.counts, "source_playlists"),
    playlist_item_references: requireCount(
      manifest.counts,
      "source_playlist_item_references",
    ),
    aggregate_track_snapshots: requireCount(
      manifest.counts,
      "aggregate_track_snapshots",
    ),
    listening_events: requireCount(
      manifest.counts,
      "core_listening_events",
    ),
    taste_events: requireCount(manifest.counts, "core_taste_events"),
    loved_or_favorited_coverage: requireCount(
      manifest.coverage,
      "loved_or_favorited",
    ),
    aggregate_play_count_coverage: requireCount(
      manifest.coverage,
      "aggregate_play_count",
    ),
  };
}

async function readPrivateManifest(batchDirectory, includeIdentity) {
  const directoryMetadata = await lstat(batchDirectory);
  if (!directoryMetadata.isDirectory() || directoryMetadata.isSymbolicLink()) {
    throw new Error("batch_directory_invalid");
  }

  const manifestPath = path.join(batchDirectory, "manifest.json");
  const manifestMetadata = await lstat(manifestPath);
  if (
    !manifestMetadata.isFile() ||
    manifestMetadata.isSymbolicLink() ||
    manifestMetadata.size > maximumManifestBytes
  ) {
    throw new Error("manifest_file_invalid");
  }

  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.import_batch_id !== undefined && manifest.import_batch_id !== path.basename(batchDirectory)) {
    throw new Error("manifest_identity_invalid");
  }
  const summary = sanitizeManifest(manifest);
  if (includeIdentity) {
    if (!manifest.import_batch_id ||
        !isSourceDigest(manifest.source.sha256) || !isSourceDigest(manifest.source.library_fingerprint_sha256)) {
      throw new Error("manifest_identity_invalid");
    }
    return {
      ...summary,
      batchId: manifest.import_batch_id,
      sourceHash: manifest.source.sha256,
      libraryFingerprint: manifest.source.library_fingerprint_sha256,
      trackCount: requireCount(manifest.counts, "track_refs"),
    };
  }
  return summary;
}

async function scanAppleMusicManifests(importsRoot, operations, { includeSaveTimes = false, includeIdentity = false } = {}) {
  const valid = [];
  let invalidBatches = 0;
  let rootMetadata;
  try {
    rootMetadata = await operations.lstat(importsRoot);
  } catch (error) {
    return { valid, invalidBatches, error: error?.code === "ENOENT" ? null : "source_unreadable" };
  }

  if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
    return { valid, invalidBatches, error: "source_root_invalid" };
  }

  let entries;
  try {
    entries = await operations.readdir(importsRoot, { withFileTypes: true });
  } catch (error) {
    return { valid, invalidBatches, error: error?.code === "ENOENT" ? null : "source_unreadable" };
  }
  const candidateNames = entries
    .filter((entry) => uuidDirectoryPattern.test(entry.name))
    .map((entry) => entry.name)
    .sort();

  for (const candidateName of candidateNames) {
    try {
      const directory = path.join(importsRoot, candidateName);
      const manifest = await readPrivateManifest(directory, includeIdentity);
      if (includeSaveTimes) manifest.first_imported_at = await readAppleImportSaveTime(directory);
      valid.push(manifest);
    } catch {
      invalidBatches += 1;
    }
  }

  valid.sort((left, right) =>
    left.captured_at.localeCompare(right.captured_at),
  );
  return { valid, invalidBatches };
}

export function listAppleLibraryComparisonSources(importsRoot) {
  return scanAppleMusicManifests(importsRoot, { lstat, readdir }, { includeIdentity: true, includeSaveTimes: true });
}

export async function listAppleLibraryImportHistory({ importsRoot = resolveAppleMusicImportsRoot(), subjectId } = {}) {
  if (subjectId != null && (typeof subjectId !== "string" || !uuidDirectoryPattern.test(subjectId))) {
    throw new TypeError("An Apple library subject must be a UUID.");
  }
  const { valid, invalidBatches, error } = await scanAppleMusicManifests(importsRoot, { lstat, readdir }, { includeSaveTimes: true });
  const selected = subjectId == null ? valid : valid.filter(manifest => manifest.subject_id === subjectId.toLowerCase());
  if (error || (!selected.length && invalidBatches)) {
    throw Object.assign(new Error("Apple library import history could not be read."), { code: "apple_library_history_unavailable" });
  }
  if (subjectId == null && new Set(valid.map(manifest => manifest.subject_id)).size > 1) {
    throw Object.assign(new Error("Choose a local listening subject to read Apple library imports."), { code: "apple_library_multiple_subjects" });
  }
  return selected.map(manifest => ({
      kind: "collection", sourceKey: "apple_music_library_xml", sourceFormat: "apple-music-library",
      observedAt: manifest.captured_at, importedAt: manifest.first_imported_at, trackCount: manifest.aggregate_track_snapshots,
  })).sort((left, right) => (right.importedAt ?? right.observedAt).localeCompare(left.importedAt ?? left.observedAt));
}

export async function readAppleMusicSourceStatus(
  importsRoot = resolveAppleMusicImportsRoot(),
  operations = { lstat, readdir },
) {
  const { valid, invalidBatches, error } = await scanAppleMusicManifests(importsRoot, operations);
  if (error) return { ...missingStatus(), state: "invalid", error };
  const latest = valid.at(-1) ?? null;

  if (new Set(valid.map((manifest) => manifest.subject_id)).size > 1) {
    return {
      ...missingStatus(),
      state: "invalid",
      valid_batches: valid.length,
      invalid_batches: invalidBatches,
      error: "multiple_subjects",
    };
  }

  if (!latest) {
    return {
      ...missingStatus(),
      state: invalidBatches > 0 ? "invalid" : "missing",
      invalid_batches: invalidBatches,
      ...(invalidBatches > 0 ? { error: "no_valid_batches" } : {}),
    };
  }

  const { subject_id: ignoredSubjectId, ...safeLatest } = latest;
  void ignoredSubjectId;
  return {
    source: "apple_music_library_xml",
    state: invalidBatches > 0 ? "degraded" : "ready",
    valid_batches: valid.length,
    invalid_batches: invalidBatches,
    latest: safeLatest,
    semantics: {
      library_snapshot_available: true,
      complete_listening_history_available: false,
      profile_materialization_ready: false,
    },
  };
}
