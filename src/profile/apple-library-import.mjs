import { mkdir } from "node:fs/promises";
import path from "node:path";

import { listAppleLibraryComparisonSources, resolveAppleMusicImportsRoot } from "../core/apple-library-source-status.mjs";
import { resolveAppleMusicProjectionPath } from "../core/apple-projection-domain-services.mjs";
import { writeAppleMusicImportBatch, rebuildAppleMusicSqliteProjection } from "../importers/apple-music-library/index.mjs";
import { verifySavedAppleMusicBatch } from "../importers/apple-music-library/import-batch.mjs";

function snapshotComparison(status, previous = null, firstImportedAt = null) {
  return {
    state: "apple-library", status, firstImportedAt,
    previousObservedAt: previous?.captured_at ?? null,
    previousTrackCount: previous?.trackCount ?? null,
  };
}

export async function compareAppleLibraryImport(bundle, { environment = process.env } = {}) {
  const manifest = bundle?.manifest;
  if (manifest?.source?.format !== "apple_music_library_xml_plist") return snapshotComparison("unavailable");
  let sources;
  try {
    sources = await listAppleLibraryComparisonSources(resolveAppleMusicImportsRoot(environment));
  } catch {
    return snapshotComparison("unavailable");
  }
  const { valid, invalidBatches, error } = sources;
  if (error || invalidBatches || valid.some(item => item.subject_id !== manifest.subject_id)) {
    return snapshotComparison("unavailable");
  }
  if (!valid.length) return snapshotComparison("first");
  const same = valid.find(item => item.batchId === manifest.import_batch_id);
  if (same) {
    if (same.sourceHash !== manifest.source.sha256) return snapshotComparison("unavailable");
    if (manifest.warning_counts.non_music_media_excluded) {
      try {
        const verified = await verifySavedAppleMusicBatch(bundle, path.join(resolveAppleMusicImportsRoot(environment), same.batchId));
        if (verified.legacyUnclassified) return snapshotComparison("legacy-unclassified", same, verified.firstImportedAt);
      } catch {
        return snapshotComparison("unavailable");
      }
    }
    return snapshotComparison("same", same, same.first_imported_at);
  }

  const sameLibrary = valid.filter(item => item.libraryFingerprint === manifest.source.library_fingerprint_sha256);
  const latest = sameLibrary.at(-1);
  if (!latest || sameLibrary.some(item => item.captured_at === latest.captured_at && item.trackCount !== latest.trackCount)) {
    return snapshotComparison("unavailable");
  }
  return snapshotComparison("changed", latest);
}

export async function persistAppleLibraryImport(bundle, { environment = process.env } = {}) {
  const outputRoot = resolveAppleMusicImportsRoot(environment);
  const boundaryRoot = path.dirname(outputRoot);
  if (bundle.trackRefs.length || !bundle.manifest.warning_counts.non_music_media_excluded) {
    await mkdir(boundaryRoot, { recursive: true, mode: 0o700 });
  }
  const result = await writeAppleMusicImportBatch(bundle, { outputRoot, boundaryRoot });
  const importedAt = result.status === "written" ? result.firstImportedAt : new Date().toISOString();
  return {
    provider: "apple-music-library",
    already_imported: result.status === "unchanged",
    library_tracks: result.manifest.counts.track_refs,
    ...(result.legacyUnclassified ? { legacy_unclassified: true } : {}),
    ...(result.manifest.warning_counts.non_music_media_excluded ? { excluded_non_music: result.manifest.warning_counts.non_music_media_excluded } : {}),
    imported_at: importedAt,
    ...(result.firstImportedAt ? { first_imported_at: result.firstImportedAt } : {}),
    earliest_occurred_at: null,
    latest_occurred_at: null,
  };
}

export async function refreshAppleLibraryImport({ environment = process.env } = {}) {
  const databasePath = resolveAppleMusicProjectionPath(environment);
  // The existing writer requires its output to be below an existing boundary.
  const boundaryRoot = path.dirname(path.dirname(databasePath));
  await mkdir(boundaryRoot, { recursive: true, mode: 0o700 });
  return rebuildAppleMusicSqliteProjection({
    importsRoot: resolveAppleMusicImportsRoot(environment), databasePath, boundaryRoot,
  });
}
