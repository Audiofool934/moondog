import { setImmediate as nextTurn } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { resolveMoondogStateDirectory } from "../core/state-directory.mjs";
import { isUuid } from "../core/uuid-v5.mjs";
import { historyAvoidArtists } from "../core/listener-avoids.mjs";
import { LISTENBRAINZ_HISTORY_SOURCE, listenBrainzMsidTrackRefId } from "../integrations/listenbrainz/history-file.mjs";
import { SPOTIFY_ACCOUNT_DATA_HISTORY_SOURCE } from "../integrations/spotify/account-data-history.mjs";
import { isPreviouslySkippedSpotifyHistoryMember, SPOTIFY_EXTENDED_HISTORY_SOURCE } from "../integrations/spotify/extended-streaming-history.mjs";
import {
  createListenerCorrection,
  createListenerCorrectionRetraction,
} from "./listener-corrections.mjs";
import { listeningProfileSteps, projectedPlay } from "./listening-profile-projection.mjs";
import {
  listeningFamiliarity, markMoondogStartedPlays, mixSlot, PLAYLIST_SAVE_ACTION, sameCompletedRecording, suggestionEntry, suggestionIdentities, SUGGESTION_WINDOW,
} from "./moondog-suggestions.mjs";
import { ListenerProfileStore, listenerProfileSchema } from "./listener-profile-store.mjs";

export const LISTENING_HISTORY_SCHEMA_VERSION = 7;
const SPOTIFY_QUICK_FORMAT = "spotify_quick_import_v1";

// The profile excludes Spotify's explicit private-session flag. Both attention views use the same rule.
const attentionEvents = `e.subject_id = ?
  AND NOT EXISTS (SELECT 1 FROM listening_event_supersessions s WHERE s.superseded_event_id = e.listening_event_id)
  AND NOT EXISTS (SELECT 1 FROM listening_event_mirrors m WHERE m.mirror_event_id = e.listening_event_id)
  AND json_type(e.record_json, '$.extensions."spotify.incognito_mode"') IS NOT 'true'`;

// The tables a cached projection, build input, Avoid gate or status reads, apart from the
// suggestions ledger (listeningDataVersion). Changes to a stored play also append a
// supersession, an import batch or a repair marker. Import batch rows are read in full.
// A new table those caches read, or a new update or delete, belongs here.
const APPENDED_EVIDENCE_TABLES = Object.freeze([
  "track_refs", "listening_events", "listening_event_supersessions", "listening_event_mirrors", "listening_history_repairs",
  "spotify_profile_evidence", "taste_events",
]);
const UPDATED_EVIDENCE_TABLES = Object.freeze(["import_batches", "profile_import_batches"]);
// The ones that say nothing about plays, so a Like leaves the day counts as they were.
const EVIDENCE_WITHOUT_PLAYS = new Set(["taste_events", "spotify_profile_evidence", "profile_import_batches"]);

// The most plays kept in memory between reads. A longer history is read again for each change.
const KEPT_PLAYS_LIMIT = 500_000;
// More new plays than this are read together with the rest again.
const ADDED_PLAYS_LIMIT = 1_000;
const HASH_CHUNK = 1 << 20;
const HASHED_PLAYS = 2_000;
// The long reads below go a page of plays at a time, so a reading ahead of need can stop between pages.
const READ_PLAYS = 2_000;

// Goes through a paged read in one go, for a caller that needs its answer now.
function finish(steps) {
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}

// Where a play belongs in the order the projection reads plays in: by time, then ID.
function playPosition(rows, occurredAt, id) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const { event } = rows[middle];
    if (event.occurred_at < occurredAt || (event.occurred_at === occurredAt && event.listening_event_id < id)) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function resolveListeningHistoryPath(environment = process.env) {
  return path.join(resolveMoondogStateDirectory(environment), "listening-history.sqlite");
}

export const defaultListeningHistoryPath = resolveListeningHistoryPath();

const schema = `
  PRAGMA foreign_keys = ON;
  PRAGMA trusted_schema = OFF;

  CREATE TABLE IF NOT EXISTS local_music_subject (
    singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
    subject_id TEXT NOT NULL UNIQUE
  ) STRICT;

  CREATE TABLE IF NOT EXISTS track_refs (
    track_ref_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    record_json TEXT NOT NULL,
    PRIMARY KEY (track_ref_id, revision)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS listening_events (
    listening_event_id TEXT PRIMARY KEY NOT NULL,
    subject_id TEXT NOT NULL,
    track_ref_id TEXT NOT NULL,
    track_ref_revision INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    deduplication_key TEXT NOT NULL UNIQUE,
    record_json TEXT NOT NULL,
    FOREIGN KEY (track_ref_id, track_ref_revision)
      REFERENCES track_refs(track_ref_id, revision)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS listening_events_subject_time
    ON listening_events(subject_id, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS listening_events_subject_track
    ON listening_events(subject_id, track_ref_id, track_ref_revision);

  CREATE TABLE IF NOT EXISTS source_cursors (
    source_key TEXT PRIMARY KEY NOT NULL,
    cursor_after_ms INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  -- Spotify keeps only a listener's last 50 plays. When a sync finds the window full,
  -- plays between the last stored one and the oldest returned one may be gone for good.
  CREATE TABLE IF NOT EXISTS listening_coverage_gaps (
    subject_id TEXT NOT NULL,
    source_key TEXT NOT NULL,
    gap_start TEXT NOT NULL,
    gap_end TEXT NOT NULL,
    detected_at TEXT NOT NULL,
    PRIMARY KEY (subject_id, gap_start, gap_end),
    CHECK (gap_start < gap_end)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS import_batches (
    import_batch_id TEXT PRIMARY KEY NOT NULL,
    subject_id TEXT NOT NULL,
    source_key TEXT NOT NULL,
    source_format TEXT NOT NULL,
    data_scope TEXT NOT NULL,
    archive_sha256 TEXT NOT NULL,
    archive_size_bytes INTEGER NOT NULL,
    member_names_json TEXT NOT NULL,
    input_records INTEGER NOT NULL,
    earliest_occurred_at TEXT,
    latest_occurred_at TEXT,
    imported_at TEXT NOT NULL,
    inserted_events INTEGER NOT NULL,
    duplicate_events INTEGER NOT NULL,
    inserted_track_refs INTEGER NOT NULL,
    UNIQUE (source_key, subject_id, archive_sha256)
  ) STRICT;

  -- A repeat is another confirmed import even when it adds no listening evidence.
  CREATE TABLE IF NOT EXISTS listening_import_receipts (
    receipt_id INTEGER PRIMARY KEY,
    import_batch_id TEXT REFERENCES import_batches(import_batch_id) ON DELETE CASCADE,
    subject_id TEXT NOT NULL,
    source_key TEXT NOT NULL,
    source_format TEXT NOT NULL,
    data_scope TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    earliest_occurred_at TEXT,
    latest_occurred_at TEXT,
    input_records INTEGER NOT NULL,
    inserted_events INTEGER NOT NULL,
    duplicate_events INTEGER NOT NULL,
    captured_at TEXT,
    input_profile_evidence INTEGER,
    superseded_events INTEGER,
    mirrored_events INTEGER,
    inserted_profile_evidence INTEGER,
    events_with_played_ms INTEGER,
    already_imported INTEGER CHECK (already_imported IN (0, 1))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS listening_import_receipts_batch ON listening_import_receipts(import_batch_id);
  CREATE INDEX IF NOT EXISTS listening_import_receipts_time ON listening_import_receipts(subject_id, imported_at DESC, receipt_id DESC);

  CREATE TABLE IF NOT EXISTS listening_event_supersessions (
    superseded_event_id TEXT PRIMARY KEY NOT NULL,
    superseding_event_id TEXT NOT NULL UNIQUE,
    import_batch_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (superseded_event_id)
      REFERENCES listening_events(listening_event_id),
    FOREIGN KEY (superseding_event_id)
      REFERENCES listening_events(listening_event_id),
    FOREIGN KEY (import_batch_id)
      REFERENCES import_batches(import_batch_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS listening_event_reconciliation_candidates (
    superseded_event_id TEXT PRIMARY KEY NOT NULL,
    superseding_event_id TEXT NOT NULL UNIQUE,
    import_batch_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (superseding_event_id)
      REFERENCES listening_events(listening_event_id),
    FOREIGN KEY (import_batch_id)
      REFERENCES import_batches(import_batch_id)
  ) STRICT;

  -- A Last.fm scrobble that repeats a play another service recorded stays stored,
  -- linked to that play, and is left out of every count. So does a Music app play that
  -- another open window also kept, linked to the one that heard more of the song, and a
  -- Spotify Account Data play that Extended History also holds under another spelling.
  CREATE TABLE IF NOT EXISTS listening_event_mirrors (
    mirror_event_id TEXT PRIMARY KEY NOT NULL,
    original_event_id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    FOREIGN KEY (mirror_event_id)
      REFERENCES listening_events(listening_event_id),
    FOREIGN KEY (original_event_id)
      REFERENCES listening_events(listening_event_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS listening_history_repairs (
    repair_key TEXT PRIMARY KEY NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS profile_import_batches (
    profile_import_id TEXT PRIMARY KEY NOT NULL,
    subject_id TEXT NOT NULL,
    source_key TEXT NOT NULL,
    source_format TEXT NOT NULL,
    archive_sha256 TEXT NOT NULL,
    archive_size_bytes INTEGER NOT NULL,
    member_names_json TEXT NOT NULL,
    input_records INTEGER NOT NULL,
    imported_at TEXT NOT NULL,
    inserted_evidence INTEGER NOT NULL,
    UNIQUE (source_key, subject_id, archive_sha256)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS spotify_profile_evidence (
    profile_evidence_id TEXT PRIMARY KEY NOT NULL,
    evidence_key TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    evidence_kind TEXT NOT NULL,
    profile_import_id TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    record_json TEXT NOT NULL,
    UNIQUE (profile_import_id, evidence_key),
    FOREIGN KEY (profile_import_id)
      REFERENCES profile_import_batches(profile_import_id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS spotify_profile_evidence_subject_kind
    ON spotify_profile_evidence(subject_id, evidence_kind, observed_at DESC);

  CREATE TABLE IF NOT EXISTS taste_events (
    taste_event_id TEXT PRIMARY KEY NOT NULL,
    subject_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('assert', 'retract')),
    target_key TEXT,
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    supersedes_taste_event_id TEXT,
    retracts_taste_event_id TEXT,
    record_json TEXT NOT NULL,
    CHECK (
      (operation = 'assert' AND target_key IS NOT NULL AND retracts_taste_event_id IS NULL) OR
      (operation = 'retract' AND target_key IS NULL AND retracts_taste_event_id IS NOT NULL)
    ),
    FOREIGN KEY (subject_id) REFERENCES local_music_subject(subject_id),
    FOREIGN KEY (supersedes_taste_event_id) REFERENCES taste_events(taste_event_id),
    FOREIGN KEY (retracts_taste_event_id) REFERENCES taste_events(taste_event_id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS taste_events_subject_time
    ON taste_events(subject_id, recorded_at DESC, taste_event_id DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS taste_events_one_supersession
    ON taste_events(supersedes_taste_event_id)
    WHERE supersedes_taste_event_id IS NOT NULL;

  CREATE UNIQUE INDEX IF NOT EXISTS taste_events_one_retraction
    ON taste_events(retracts_taste_event_id)
    WHERE retracts_taste_event_id IS NOT NULL;

  -- What Moondog itself queued or played, written from the host's accepted receipts. Plays
  -- that match one are left out of the listener's own attention when the profile is read
  -- (src/profile/moondog-suggestions.mjs). Provider track identities never leave the host.
  CREATE TABLE IF NOT EXISTS moondog_suggestions (
    suggestion_id TEXT PRIMARY KEY NOT NULL,
    service TEXT NOT NULL,
    action TEXT NOT NULL,
    provider_track_id TEXT,
    isrc TEXT,
    track_key TEXT,
    release_key TEXT,
    title TEXT NOT NULL,
    artist_credit TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    mix_slot TEXT
  ) STRICT;

  CREATE INDEX IF NOT EXISTS moondog_suggestions_time
    ON moondog_suggestions(requested_at);

  -- How each song Moondog started went: played through, skipped within 30 seconds, or left
  -- partway. An outcome of a suggestion, never a dislike. Older Moondogs leave this table alone.
  CREATE TABLE IF NOT EXISTS moondog_suggestion_outcomes (
    suggestion_id TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'skipped', 'partial')),
    heard_ms INTEGER NOT NULL,
    observed_at TEXT NOT NULL,
    PRIMARY KEY (suggestion_id, observed_at)
  ) STRICT;

  ${listenerProfileSchema}
`;

function listenerCorrectionError(code, message) {
  const error = new Error(message);
  error.name = "ListenerCorrectionError";
  error.code = code;
  return error;
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function suggestionsByIdentity(suggestions) {
  const byIdentity = new Map();
  for (const suggestion of suggestions) {
    for (const identity of suggestionIdentities(suggestion)) {
      if (!byIdentity.has(identity)) byIdentity.set(identity, []);
      byIdentity.get(identity).push(suggestion);
    }
  }
  return byIdentity;
}

function lookupSuggestion(track) {
  return suggestionEntry({ service: "spotify", action: "lookup", ...track, artistCredit: track?.artistCredit ?? track?.artist_credit });
}

function cleanSourceKey(value) {
  if (
    typeof value !== "string" ||
    !/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/u.test(value)
  ) {
    throw new TypeError("Listening history source key is invalid");
  }
  return value;
}

function normalizedBundle(value, maximumRecords = 50) {
  if (
    !isPlainObject(value) ||
    !Array.isArray(value.track_refs) ||
    !Array.isArray(value.listening_events) ||
    value.track_refs.length > maximumRecords ||
    value.listening_events.length > maximumRecords
  ) {
    throw new TypeError("Listening history ingestion bundle is invalid");
  }
  return {
    sourceKey: cleanSourceKey(value.source_key),
    cursorAfterMs:
      value.cursor_after_ms === null
        ? null
        : Number.isSafeInteger(value.cursor_after_ms) &&
            value.cursor_after_ms >= 0
          ? value.cursor_after_ms
          : (() => {
              throw new TypeError("Listening history cursor is invalid");
            })(),
    capturedAt: new Date(value.captured_at).toISOString(),
    trackRefs: value.track_refs,
    listeningEvents: value.listening_events,
    windowFull: value.window_full === true,
  };
}

function normalizedUtcTimestamp(value, label, { nullable = false } = {}) {
  if (nullable && value === null) return null;
  if (typeof value !== "string") throw new TypeError(`${label} is invalid`);
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== value) {
    throw new TypeError(`${label} is invalid`);
  }
  return value;
}

function safeProfileAttributes(value) {
  if (!isPlainObject(value) || Object.keys(value).length > 24) {
    throw new TypeError("Spotify profile evidence attributes are invalid");
  }
  for (const [key, entry] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_]*$/u.test(key)) {
      throw new TypeError("Spotify profile evidence attributes are invalid");
    }
    if (typeof entry === "string") {
      if (
        Array.from(entry).length > 2_000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(entry)
      ) {
        throw new TypeError("Spotify profile evidence attributes are invalid");
      }
      continue;
    }
    if (
      typeof entry === "boolean" ||
      (typeof entry === "number" && Number.isFinite(entry))
    ) {
      continue;
    }
    throw new TypeError("Spotify profile evidence attributes are invalid");
  }
  return value;
}

function normalizedProfileInput(value, batch) {
  const profileImport = value.profile_import;
  const profileEvidence = value.profile_evidence;
  if (profileImport === undefined && profileEvidence === undefined) return null;
  if (
    !isPlainObject(profileImport) ||
    !Array.isArray(profileEvidence) ||
    profileEvidence.length > 100_000 ||
    !isUuid(profileImport.profile_import_id) ||
    !isUuid(profileImport.subject_id) ||
    cleanSourceKey(profileImport.source_key) !== profileImport.source_key ||
    typeof profileImport.source_format !== "string" ||
    !/^[a-z][a-z0-9_]+_v[1-9][0-9]*$/u.test(profileImport.source_format) ||
    profileImport.archive_sha256 !== batch.archiveSha256 ||
    !Number.isSafeInteger(profileImport.archive_size_bytes) ||
    profileImport.archive_size_bytes !== batch.archiveSizeBytes ||
    !Array.isArray(profileImport.member_names) ||
    profileImport.member_names.length < 1 ||
    profileImport.member_names.length > 100 ||
    new Set(profileImport.member_names).size !== profileImport.member_names.length ||
    !Number.isSafeInteger(profileImport.input_records) ||
    profileImport.input_records !== profileEvidence.length
  ) {
    throw new TypeError("Spotify profile import manifest is invalid");
  }
  const subjectId = profileImport.subject_id.toLowerCase();
  const profileImportId = profileImport.profile_import_id.toLowerCase();
  if (subjectId !== batch.subjectId) {
    throw new TypeError("Spotify profile import subject scope is invalid");
  }
  const importedAt = normalizedUtcTimestamp(
    profileImport.imported_at,
    "Spotify profile import timestamp",
  );
  for (const memberName of profileImport.member_names) {
    if (
      typeof memberName !== "string" ||
      memberName.length < 1 ||
      memberName.length > 255 ||
      /[\/\\\u0000-\u001f\u007f]/u.test(memberName)
    ) {
      throw new TypeError("Spotify profile import member name is invalid");
    }
  }
  const allowedDirections = new Set(["supports", "contradicts", "context"]);
  const allowedStrengths = new Set([
    "explicit",
    "curated",
    "behavioral",
    "provider_derived",
  ]);
  const evidenceIds = new Set();
  const evidenceKeys = new Set();
  const records = profileEvidence.map((record) => {
    if (
      !isPlainObject(record) ||
      record.schema_version !== 1 ||
      !isUuid(record.profile_evidence_id) ||
      typeof record.evidence_key !== "string" ||
      !/^[a-f0-9]{64}$/u.test(record.evidence_key) ||
      !isUuid(record.subject_id) ||
      record.subject_id.toLowerCase() !== subjectId ||
      typeof record.evidence_kind !== "string" ||
      !/^[a-z][a-z0-9_]*$/u.test(record.evidence_kind) ||
      !allowedDirections.has(record.direction) ||
      !allowedStrengths.has(record.strength_class) ||
      !isPlainObject(record.entity) ||
      typeof record.entity.entity_type !== "string" ||
      !/^[a-z][a-z0-9_]*$/u.test(record.entity.entity_type) ||
      !isUuid(record.entity.entity_ref_id) ||
      !isPlainObject(record.provenance) ||
      record.provenance.source_kind !== "import" ||
      !(record.provenance.source_system === "spotify_account_data" ||
        (record.provenance.source_system === "spotify_web_api" && profileImport.source_key === "spotify.web_api_library") ||
        (["youtube_music", "qq_music", "netease", "lastfm", "spotify_playlist", "apple_music_playlist"].includes(record.provenance.source_system) &&
          profileImport.source_key === `${record.provenance.source_system}.music_import`)) ||
      !profileImport.member_names.includes(record.provenance.source_member) ||
      record.provenance.profile_import_id?.toLowerCase() !== profileImportId ||
      record.provenance.captured_at !== importedAt
    ) {
      throw new TypeError("Spotify profile evidence record is invalid");
    }
    const evidenceId = record.profile_evidence_id.toLowerCase();
    if (evidenceIds.has(evidenceId) || evidenceKeys.has(record.evidence_key)) {
      throw new TypeError("Spotify profile evidence contains duplicate records");
    }
    evidenceIds.add(evidenceId);
    evidenceKeys.add(record.evidence_key);
    for (const field of ["label", "artist_credit", "release"]) {
      if (
        record.entity[field] !== undefined &&
        (typeof record.entity[field] !== "string" ||
          !record.entity[field].trim() ||
          Array.from(record.entity[field]).length > 512)
      ) {
        throw new TypeError("Spotify profile evidence entity is invalid");
      }
    }
    if (
      (record.entity.track_ref_id !== undefined &&
        !isUuid(record.entity.track_ref_id)) ||
      (record.entity.track_ref_revision !== undefined &&
        record.entity.track_ref_revision !== 1) ||
      (record.entity.track_ref_id === undefined) !==
        (record.entity.track_ref_revision === undefined)
    ) {
      throw new TypeError("Spotify profile evidence track reference is invalid");
    }
    const observedAt = normalizedUtcTimestamp(
      record.observed_at,
      "Spotify profile evidence timestamp",
    );
    if (Date.parse(observedAt) > Date.parse(importedAt)) {
      throw new TypeError("Spotify profile evidence timestamp is in the future");
    }
    safeProfileAttributes(record.attributes);
    return record;
  });
  return {
    profileImport: {
      profileImportId,
      subjectId,
      sourceKey: profileImport.source_key,
      sourceFormat: profileImport.source_format,
      archiveSha256: profileImport.archive_sha256,
      archiveSizeBytes: profileImport.archive_size_bytes,
      memberNames: [...profileImport.member_names],
      inputRecords: profileImport.input_records,
    },
    profileEvidence: records,
  };
}

function normalizedImportBundle(value) {
  const bundle = normalizedBundle(value, 500_000);
  const batch = value.import_batch;
  if (
    !isPlainObject(batch) ||
    !isUuid(batch.import_batch_id) ||
    !isUuid(batch.subject_id) ||
    typeof batch.source_format !== "string" ||
    !/^[a-z][a-z0-9_]+_v[1-9][0-9]*$/u.test(batch.source_format) ||
    typeof batch.data_scope !== "string" ||
    !/^[a-z][a-z0-9_]+$/u.test(batch.data_scope) ||
    typeof batch.archive_sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(batch.archive_sha256) ||
    !Number.isSafeInteger(batch.archive_size_bytes) ||
    batch.archive_size_bytes < 1 ||
    !Array.isArray(batch.member_names) ||
    batch.member_names.length < 1 ||
    batch.member_names.length > 100 ||
    new Set(batch.member_names).size !== batch.member_names.length ||
    !Number.isSafeInteger(batch.input_records) ||
    batch.input_records < 0 ||
    batch.input_records !== bundle.listeningEvents.length
  ) {
    throw new TypeError("Listening history import manifest is invalid");
  }
  for (const memberName of batch.member_names) {
    if (
      typeof memberName !== "string" ||
      memberName.length < 1 ||
      memberName.length > 255 ||
      /[\/\\\u0000-\u001f\u007f]/u.test(memberName)
    ) {
      throw new TypeError("Listening history import member name is invalid");
    }
  }
  const subjectId = batch.subject_id.toLowerCase();
  for (const event of bundle.listeningEvents) {
    if (
      event?.subject_id?.toLowerCase() !== subjectId ||
      event?.provenance?.import_batch_id?.toLowerCase() !==
        batch.import_batch_id.toLowerCase()
    ) {
      throw new TypeError("Listening history import records do not match their manifest");
    }
  }
  const reconciliationCandidates = value.reconciliation_candidates ?? [];
  if (
    !Array.isArray(reconciliationCandidates) ||
    reconciliationCandidates.length > bundle.listeningEvents.length
  ) {
    throw new TypeError("Listening history reconciliation candidates are invalid");
  }
  const eventIds = new Set(
    bundle.listeningEvents.map((event) => event?.listening_event_id?.toLowerCase()),
  );
  const supersedingIds = new Set();
  const supersededIds = new Set();
  for (const candidate of reconciliationCandidates) {
    const supersedingEventId = candidate?.superseding_event_id?.toLowerCase();
    const supersededEventId = candidate?.superseded_event_id?.toLowerCase();
    if (
      !isPlainObject(candidate) ||
      !isUuid(supersedingEventId) ||
      !isUuid(supersededEventId) ||
      supersedingEventId === supersededEventId ||
      !eventIds.has(supersedingEventId) ||
      supersedingIds.has(supersedingEventId) ||
      supersededIds.has(supersededEventId)
    ) {
      throw new TypeError("Listening history reconciliation candidates are invalid");
    }
    supersedingIds.add(supersedingEventId);
    supersededIds.add(supersededEventId);
  }
  const earliestOccurredAt = normalizedUtcTimestamp(
    batch.earliest_occurred_at,
    "Listening history import earliest timestamp",
    { nullable: true },
  );
  const latestOccurredAt = normalizedUtcTimestamp(
    batch.latest_occurred_at,
    "Listening history import latest timestamp",
    { nullable: true },
  );
  const importedAt = normalizedUtcTimestamp(
    batch.imported_at,
    "Listening history import timestamp",
  );
  if (importedAt !== bundle.capturedAt) {
    throw new TypeError("Listening history import timestamp does not match its manifest");
  }
  if (bundle.listeningEvents.length === 0) {
    if (earliestOccurredAt !== null || latestOccurredAt !== null) {
      throw new TypeError("Empty listening history imports cannot have an event range");
    }
  } else {
    const occurredAt = bundle.listeningEvents
      .map((event) => normalizedUtcTimestamp(
        event?.occurred_at,
        "Listening history event timestamp",
      ))
      .sort();
    if (
      earliestOccurredAt !== occurredAt[0] ||
      latestOccurredAt !== occurredAt.at(-1)
    ) {
      throw new TypeError("Listening history import event range is invalid");
    }
  }
  const normalized = {
    ...bundle,
    importBatch: {
      importBatchId: batch.import_batch_id.toLowerCase(),
      subjectId,
      sourceFormat: batch.source_format,
      dataScope: batch.data_scope,
      archiveSha256: batch.archive_sha256,
      archiveSizeBytes: batch.archive_size_bytes,
      memberNames: batch.member_names,
      inputRecords: batch.input_records,
      earliestOccurredAt,
      latestOccurredAt,
      importedAt,
    },
    reconciliationCandidates: reconciliationCandidates.map((candidate) => ({
      supersedingEventId: candidate.superseding_event_id.toLowerCase(),
      supersededEventId: candidate.superseded_event_id.toLowerCase(),
    })),
  };
  const profile = normalizedProfileInput(value, normalized.importBatch);
  return profile ? { ...normalized, ...profile } : normalized;
}

function ingestionStatements(database) {
  return {
    insertTrack: database.prepare(
      `INSERT OR IGNORE INTO track_refs (
        track_ref_id, revision, record_json
      ) VALUES (?, ?, ?)`,
    ),
    insertEvent: database.prepare(
      `INSERT OR IGNORE INTO listening_events (
        listening_event_id, subject_id, track_ref_id, track_ref_revision,
        occurred_at, deduplication_key, record_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ),
    upsertCursor: database.prepare(
      `INSERT INTO source_cursors (
        source_key, cursor_after_ms, updated_at
      ) VALUES (?, ?, ?)
      ON CONFLICT(source_key) DO UPDATE SET
        cursor_after_ms = MAX(source_cursors.cursor_after_ms, excluded.cursor_after_ms),
        updated_at = excluded.updated_at`,
    ),
    hasEvent: database.prepare(
      "SELECT 1 FROM listening_events WHERE deduplication_key = ?",
    ),
    touchCursor: database.prepare(
      "UPDATE source_cursors SET updated_at = MAX(updated_at, ?) WHERE source_key = ?",
    ),
  };
}

// Records the span between the newest stored play and `before` as possibly missed.
function recordCoverageGap(database, { subjectId, sourceKey, before, detectedAt }) {
  const after = database.prepare(
    "SELECT MAX(occurred_at) AS occurred_at FROM listening_events WHERE subject_id = ? AND occurred_at < ?",
  ).get(subjectId, before)?.occurred_at;
  // A history that starts with this read has nothing to have missed.
  if (!after) return;
  database.prepare(
    `INSERT OR IGNORE INTO listening_coverage_gaps (subject_id, source_key, gap_start, gap_end, detected_at)
    VALUES (?, ?, ?, ?, ?)`,
  ).run(subjectId, sourceKey, after, before, detectedAt);
}

// Recent syncs from before gaps were recorded: a run that stored a full window of 50
// new plays at once may have missed plays before its oldest one.
function recordEarlierRecentSyncGaps(database) {
  const runs = database.prepare(
    `SELECT subject_id, json_extract(record_json, '$.ingested_at') AS ingested_at,
      MIN(occurred_at) AS earliest, COUNT(*) AS plays
    FROM listening_events
    WHERE json_extract(record_json, '$.provenance.external_ref.entity_type') = 'spotify.play_history'
    GROUP BY subject_id, ingested_at HAVING plays >= 50`,
  ).all();
  for (const run of runs) {
    recordCoverageGap(database, {
      subjectId: run.subject_id, sourceKey: "spotify.recently_played", before: run.earliest, detectedAt: run.ingested_at,
    });
  }
}

function insertBundleRecords(bundle, statements) {
  let insertedTracks = 0;
  let insertedEvents = 0;
  for (const record of bundle.trackRefs) {
    insertedTracks += statements.insertTrack.run(
      record.track_ref_id,
      record.revision,
      JSON.stringify(record),
    ).changes;
  }
  for (const record of bundle.listeningEvents) {
    insertedEvents += statements.insertEvent.run(
      record.listening_event_id,
      record.subject_id,
      record.track_ref_id,
      record.track_ref_revision,
      record.occurred_at,
      record.deduplication_key,
      JSON.stringify(record),
    ).changes;
  }
  if (bundle.cursorAfterMs !== null) {
    statements.upsertCursor.run(
      bundle.sourceKey,
      bundle.cursorAfterMs,
      bundle.capturedAt,
    );
  }
  return { insertedTracks, insertedEvents };
}

const MUSIC_APP_PLAY = "apple_music.music_app_play";
// Two reads of one listening share more than this, or half of a shorter one. A song on repeat
// ends and starts again within about two seconds.
const SAME_LISTENING_MS = 5_000;
// Rooms that heard a song to its end can place that end this far apart.
const SONG_END_MS = 15_000;
// The most of a play that no counted play heard before it is counted too. As COUNTED_PLAY_MS,
// the shortest listening that is a play.
const UNHEARD_MS = 30_000;
// A play that runs across a restart its room missed lasts at least 10 s longer than the music it heard.
const UNBROKEN_MS = 5_000;
const SPOTIFY_ACCOUNT_PLAY = "spotify.account_data.play_history";
const SPOTIFY_EXTENDED_PLAY = "spotify.extended_history.play";

// Where stored plays came from, in words the agent can repeat. Others keep their kind.
const COVERAGE_SOURCE_LABELS = {
  "spotify.play_history": "Spotify recent plays, read while Moondog runs",
  [SPOTIFY_EXTENDED_PLAY]: "Spotify Extended Streaming History file",
  [SPOTIFY_ACCOUNT_PLAY]: "Spotify Account Data file",
  "listenbrainz.listen": "ListenBrainz export file",
  [MUSIC_APP_PLAY]: "Music app plays on this Mac, kept while Moondog runs",
};

const SCROBBLE_SOURCE_KEY = "lastfm.music_import";
// Scrobbles record when a song started. Spotify Account Data times are rounded to the minute.
const MIRROR_TOLERANCE_MS = 150_000;
const DAY_MS = 86_400_000;

// A local calendar date, such as 2026-10-25.
function localDate(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const isMusicAppPlay = (event) => event.provenance?.source_kind === "tool" &&
  event.provenance.external_ref?.system === "apple_music" && event.provenance.external_ref.entity_type === MUSIC_APP_PLAY;

function musicAppListening(event) {
  const endMs = Date.parse(event.occurred_at);
  const playedMs = Number.isSafeInteger(event.played_ms) ? event.played_ms : 0;
  const observedMs = Date.parse(event.extensions?.["apple_music.first_observed_at"] ?? "");
  return { id: event.listening_event_id, endMs, playedMs, startMs: Math.min(endMs - playedMs, Number.isFinite(observedMs) ? observedMs : Infinity),
    completed: event.extensions?.["apple_music.completed"] === true, observed: Number.isFinite(observedMs) };
}

// Whether one room heard a listening without a break, and the other play is part of it.
const holdsListening = (whole, part) => whole.observed && whole.endMs - whole.startMs - whole.playedMs < UNBROKEN_MS &&
  whole.playedMs >= part.playedMs && part.startMs >= whole.startMs - SAME_LISTENING_MS && part.endMs <= whole.endMs + SONG_END_MS;

function sameMusicAppListening(left, right) {
  const shared = Math.min(left.endMs, right.endMs) - Math.max(left.startMs, right.startMs);
  const shorter = Math.min(left.endMs - left.startMs, right.endMs - right.startMs);
  if (shared <= Math.min(SAME_LISTENING_MS, shorter / 2)) return false;
  // A song heard to its end was over. What a room heard well after that is another play.
  const [first, last] = left.endMs <= right.endMs ? [left, right] : [right, left];
  return !(first.completed && last.endMs - first.endMs > SONG_END_MS);
}

const mirrorOf = (database) => database.prepare("SELECT mirror_event_id AS id FROM listening_event_mirrors WHERE original_event_id = ?");

// Whether the others together heard all of a play but moments too short to be a play.
function heardByOthers(play, others) {
  let heardTo = play.startMs;
  for (const other of [...others].sort((left, right) => left.startMs - right.startMs)) {
    if (other.startMs - heardTo >= UNHEARD_MS) return false;
    heardTo = Math.max(heardTo, other.endMs);
  }
  return play.endMs - heardTo < UNHEARD_MS;
}

/**
 * The terminal and the app each keep the Music app's plays while they are open, so one listening
 * can arrive from both, cut short by one that opened or closed during the song. The play that
 * heard the most counts, and each other is linked as its mirror. An event has at most one mirror,
 * so a further one is linked to the last in that line. A play heard without a break takes in every
 * part of it, such as two from an app reopened mid-song. A room that missed a restart keeps one play
 * across two listenings: it never joins those two, and when in doubt both count. Called inside the
 * write that stored them.
 */
function linkMusicAppMirrors(database, subjectId, events, createdAt) {
  const counted = database.prepare(`SELECT record_json FROM listening_events e
    WHERE e.subject_id = ? AND e.track_ref_id = ? AND e.occurred_at > ? AND e.listening_event_id <> ?
      AND NOT EXISTS (SELECT 1 FROM listening_event_mirrors m WHERE m.mirror_event_id = e.listening_event_id)
    ORDER BY e.occurred_at, e.listening_event_id`);
  const next = database.prepare(`SELECT m.mirror_event_id AS id, e.record_json FROM listening_event_mirrors m
    JOIN listening_events e ON e.listening_event_id = m.mirror_event_id WHERE m.original_event_id = ?`);
  // Plays stored in the same write wait for their own turn.
  const waiting = new Set(events.map((event) => event.listening_event_id));
  const heardSince = (event, startMs) => counted.all(subjectId, event.track_ref_id, new Date(startMs).toISOString(), event.listening_event_id)
    .map((row) => JSON.parse(row.record_json)).filter((other) => isMusicAppPlay(other) && !waiting.has(other.listening_event_id)).map(musicAppListening);
  const link = database.prepare("INSERT INTO listening_event_mirrors (mirror_event_id, original_event_id, created_at) VALUES (?, ?, ?)");
  const unlink = database.prepare("DELETE FROM listening_event_mirrors WHERE mirror_event_id = ?");
  // A counted play, the Music app plays linked to it, and the last event in that line.
  const lineOf = (kept) => {
    const line = { kept, plays: [kept], last: kept.id };
    for (let row = next.get(line.last); row; row = next.get(line.last)) {
      const event = JSON.parse(row.record_json);
      if (isMusicAppPlay(event)) line.plays.push(musicAppListening(event));
      line.last = row.id;
    }
    return line;
  };
  let linked = 0;
  for (const event of events) {
    waiting.delete(event.listening_event_id);
    const added = musicAppListening(event);
    const others = heardSince(event, added.startMs);
    const matched = others.filter((other) => sameMusicAppListening(added, other)).map(lineOf);
    const whole = matched.find((line) => holdsListening(line.kept, added));
    if (whole) {
      linked += link.run(added.id, whole.last, createdAt).changes;
      continue;
    }
    const parts = matched.filter((line) => holdsListening(added, line.kept));
    let last = added.id;
    for (const part of parts) {
      linked += link.run(part.kept.id, last, createdAt).changes;
      last = part.last;
    }
    const lines = matched.filter((line) => !parts.includes(line));
    if (!lines.length) continue;
    const joined = lines.find((line) => line.plays.every((play) => sameMusicAppListening(added, play)));
    if (lines.length > 1) {
      // It spans plays that are counted apart, so it is a mirror unless it heard a play they did not.
      if (joined && heardByOthers(added, others)) linked += link.run(added.id, joined.last, createdAt).changes;
    } else if (joined) {
      const [mirror, original] = joined.kept.playedMs >= added.playedMs ? [added.id, joined.last] : [joined.kept.id, last];
      linked += link.run(mirror, original, createdAt).changes;
    } else {
      // The counted play spans this one and an earlier one, which counts again in its place.
      const [{ kept, plays, last: end }] = lines;
      const earlier = plays.filter((play) => !sameMusicAppListening(added, play))
        .reduce((longest, play) => play.playedMs > longest.playedMs ? play : longest);
      const rest = heardSince(event, kept.startMs).filter((play) => play.id !== kept.id);
      if (!heardByOthers(kept, [added, earlier, ...rest])) continue;
      // The line turns round to start at the earlier play. Linked before unlinking, so a kept read sees the change.
      link.run(kept.id, end, createdAt);
      unlink.run(earlier.id);
    }
  }
  return linked;
}

const foldLabel = (value) => String(value ?? "").normalize("NFKC").toLocaleLowerCase("und")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const lexicalCompare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/**
 * Many Last.fm scrobbles repeat plays that another service recorded too. Each scrobble
 * that matches another service's play (same artist and title, starting within a few minutes)
 * is linked to it once, whichever was imported first, so the play counts once.
 */
function reconcileScrobbleMirrors(database, subjectId, earliest, latest, createdAt, { musicAppOnly = false, maxPairs = Infinity } = {}) {
  if (!subjectId || !earliest || !latest) return 0;
  const scrobbled = database.prepare(
    "SELECT 1 FROM import_batches WHERE subject_id = ? AND source_key = ? LIMIT 1",
  ).get(subjectId, SCROBBLE_SOURCE_KEY);
  if (!scrobbled) return 0;
  const rows = database.prepare(
    `SELECT e.listening_event_id AS id, e.occurred_at AS at,
      e.record_json AS event_json, t.record_json AS track_json,
      (SELECT mirror_event_id FROM listening_event_mirrors m WHERE m.original_event_id = e.listening_event_id) AS mirror_id
    FROM listening_events e
    JOIN track_refs t
      ON t.track_ref_id = e.track_ref_id AND t.revision = e.track_ref_revision
    WHERE e.subject_id = ? AND e.occurred_at BETWEEN ? AND ?
      AND NOT EXISTS (
        SELECT 1 FROM listening_event_supersessions s
        WHERE s.superseded_event_id = e.listening_event_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM listening_event_mirrors m
        WHERE m.mirror_event_id = e.listening_event_id
      )`,
  ).all(
    subjectId,
    new Date(Date.parse(earliest) - DAY_MS).toISOString(),
    new Date(Date.parse(latest) + DAY_MS).toISOString(),
  );
  const mirror = mirrorOf(database);
  const stored = database.prepare("SELECT record_json FROM listening_events WHERE listening_event_id = ?");
  // A play that already has its scrobble is done. One that another window or Spotify's Account Data also
  // kept takes its scrobble at the end of that line.
  const openEnd = (id, mirrorId) => {
    let last = id;
    for (let next = mirrorId; next; next = mirror.get(last)?.id) {
      const event = JSON.parse(stored.get(next).record_json);
      if (!isMusicAppPlay(event) && event.provenance?.external_ref?.entity_type !== SPOTIFY_ACCOUNT_PLAY) return null;
      last = next;
    }
    return last;
  };
  const scrobbles = new Map();
  const plays = [];
  for (const row of rows) {
    const event = JSON.parse(row.event_json);
    const track = JSON.parse(row.track_json);
    const artist = foldLabel(track.artist_credits?.[0]?.name);
    const title = foldLabel(track.title);
    if (!artist || !title) continue;
    const key = `${artist}\u0000${title}`;
    const at = Date.parse(row.at);
    const source = event.provenance?.external_ref;
    const system = String(source?.system ?? "");
    if (system === "lastfm") {
      if (!scrobbles.has(key)) scrobbles.set(key, []);
      scrobbles.get(key).push({ id: row.id, start: at });
      continue;
    }
    const musicApp = isMusicAppPlay(event);
    if (musicAppOnly && !musicApp) continue;
    const id = openEnd(row.id, row.mirror_id);
    if (!id) continue;
    let start = at;
    if (musicApp || system.startsWith("spotify")) {
      // The Music app watcher records the end and how long it actually heard the song.
      // A catalog duration cannot recover the beginning of a partial or skipped play.
      let duration = event.played_ms;
      if (!musicApp && !Number.isSafeInteger(duration)) duration = track.duration_ms;
      if (!Number.isSafeInteger(duration) || duration < 0) continue;
      start -= duration;
    }
    plays.push({ id, key, start });
  }
  const pairs = [];
  for (const list of scrobbles.values()) list.sort((left, right) => left.start - right.start);
  for (const play of plays) {
    const list = scrobbles.get(play.key);
    if (!list) continue;
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (list[middle].start < play.start - MIRROR_TOLERANCE_MS) low = middle + 1;
      else high = middle;
    }
    for (let index = low; index < list.length && list[index].start <= play.start + MIRROR_TOLERANCE_MS; index += 1) {
      if (pairs.length === maxPairs) throw comparisonLimit();
      pairs.push({ gap: Math.abs(list[index].start - play.start), play: play.id, scrobble: list[index].id });
    }
  }
  // Closest pairs first, so each play and each scrobble is used once.
  pairs.sort((left, right) => left.gap - right.gap ||
    lexicalCompare(left.scrobble, right.scrobble) || lexicalCompare(left.play, right.play));
  const insert = database.prepare(
    `INSERT INTO listening_event_mirrors (mirror_event_id, original_event_id, created_at)
    VALUES (?, ?, ?)`,
  );
  const usedPlays = new Set();
  const usedScrobbles = new Set();
  let linked = 0;
  for (const pair of pairs) {
    if (usedPlays.has(pair.play) || usedScrobbles.has(pair.scrobble)) continue;
    usedPlays.add(pair.play);
    usedScrobbles.add(pair.scrobble);
    linked += insert.run(pair.scrobble, pair.play, createdAt).changes;
  }
  return linked;
}

// Spotify's two exports spell some songs and artists differently: accents, punctuation, and words in brackets or after a dash.
const foldSpotifyLabel = (value) => foldLabel(String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/gu, "").normalize("NFC"));

/**
 * Spotify Account Data and Extended History hold the same plays. An import pairs the ones spelled
 * alike exactly (reconciliation candidates). Here, one left over in each is one play when both were
 * heard for the same time to the millisecond, the Extended one ended within the Account Data one's
 * minute, their title or artist agrees, and neither has another possible partner. The Account Data
 * play is linked as the mirror. Everything else stays as it is.
 */
function reconcileSpotifyExportMirrors(database, subjectId, earliest, latest, createdAt) {
  if (!subjectId || !earliest || !latest) return 0;
  const imported = database.prepare("SELECT 1 FROM import_batches WHERE subject_id = ? AND source_key = ? LIMIT 1");
  if (![SPOTIFY_ACCOUNT_DATA_HISTORY_SOURCE, SPOTIFY_EXTENDED_HISTORY_SOURCE].every((source) => imported.get(subjectId, source))) return 0;
  // Account Data keeps the minute a play ended in, and Extended History the second.
  const minuteOf = (time) => Math.floor(Date.parse(time) / 60_000) * 60_000;
  const unpaired = database.prepare(`SELECT e.listening_event_id AS id, e.occurred_at AS at, e.track_ref_id, e.track_ref_revision,
      json_extract(e.record_json, '$.provenance.external_ref.entity_type') AS kind, json_extract(e.record_json, '$.played_ms') AS played_ms
    FROM listening_events e
    WHERE e.subject_id = ? AND e.occurred_at >= ? AND e.occurred_at < ?
      AND NOT EXISTS (SELECT 1 FROM listening_event_supersessions s WHERE s.superseded_event_id = e.listening_event_id)
      AND NOT EXISTS (SELECT 1 FROM listening_event_supersessions s WHERE s.superseding_event_id = e.listening_event_id)
      AND NOT EXISTS (SELECT 1 FROM listening_event_mirrors m WHERE m.mirror_event_id = e.listening_event_id)
      AND NOT EXISTS (SELECT 1 FROM listening_event_mirrors m WHERE m.original_event_id = e.listening_event_id)
      AND json_extract(e.record_json, '$.provenance.external_ref.entity_type') IN ('${SPOTIFY_ACCOUNT_PLAY}', '${SPOTIFY_EXTENDED_PLAY}')
      AND json_extract(e.record_json, '$.played_ms') > 0`);
  const moments = new Map();
  for (const row of unpaired.iterate(subjectId, new Date(minuteOf(earliest)).toISOString(), new Date(minuteOf(latest) + 60_000).toISOString())) {
    const key = `${minuteOf(row.at)}:${row.played_ms}`;
    if (!moments.has(key)) moments.set(key, { account: [], extended: [] });
    moments.get(key)[row.kind === SPOTIFY_ACCOUNT_PLAY ? "account" : "extended"].push(row);
  }
  const readTrack = database.prepare("SELECT record_json FROM track_refs WHERE track_ref_id = ? AND revision = ?");
  const labels = new Map();
  const labelsOf = (row) => {
    const key = `${row.track_ref_id}\0${row.track_ref_revision}`;
    if (!labels.has(key)) {
      const track = JSON.parse(readTrack.get(row.track_ref_id, row.track_ref_revision).record_json);
      labels.set(key, [foldSpotifyLabel(track.title), foldSpotifyLabel(track.artist_credits?.[0]?.name)]);
    }
    return labels.get(key);
  };
  const same = (left, right) => {
    const other = labelsOf(right);
    return labelsOf(left).some((label, index) => label && label === other[index]);
  };
  const link = database.prepare("INSERT INTO listening_event_mirrors (mirror_event_id, original_event_id, created_at) VALUES (?, ?, ?)");
  let linked = 0;
  for (const { account, extended } of moments.values()) {
    for (const play of account) {
      const partners = extended.filter((other) => same(play, other));
      if (partners.length !== 1 || account.filter((other) => same(other, partners[0])).length !== 1) continue;
      linked += link.run(play.id, partners[0].id, createdAt).changes;
    }
  }
  return linked;
}

// Runs a correction to what earlier versions stored, once for each history.
function repairOnce(database, key, work) {
  if (database.prepare("SELECT 1 FROM listening_history_repairs WHERE repair_key = ?").get(key)) return;
  database.exec("BEGIN IMMEDIATE");
  try {
    if (database.prepare("INSERT OR IGNORE INTO listening_history_repairs (repair_key) VALUES (?)").run(key).changes) work(new Date().toISOString());
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function repairEarlierMirrors(database, maxPairs = Infinity) {
  repairOnce(database, "music_app_scrobble_starts", (now) => {
    const watched = `json_extract(record_json, '$.provenance.source_kind') = 'tool'
      AND json_extract(record_json, '$.provenance.external_ref.system') = 'apple_music'
      AND json_extract(record_json, '$.provenance.external_ref.entity_type') = '${MUSIC_APP_PLAY}'`;
    const windows = database.prepare(`SELECT MIN(occurred_at) AS earliest, MAX(occurred_at) AS latest
      FROM listening_events WHERE subject_id = ? AND ${watched} GROUP BY substr(occurred_at, 1, 7) ORDER BY earliest`);
    const unlink = database.prepare(`DELETE FROM listening_event_mirrors WHERE original_event_id IN
      (SELECT listening_event_id FROM listening_events WHERE subject_id = ? AND ${watched})`);
    for (const { subject_id } of database.prepare("SELECT DISTINCT subject_id FROM import_batches WHERE source_key = ?").all(SCROBBLE_SOURCE_KEY)) {
      const months = windows.all(subject_id);
      if (!months.length) continue;
      // The old comparison could link the next scrobble to the previous play of the same song.
      unlink.run(subject_id);
      for (const { earliest, latest } of months) {
        reconcileScrobbleMirrors(database, subject_id, earliest, latest, now, { musicAppOnly: true, maxPairs });
      }
    }
  });
  repairOnce(database, "spotify_export_spellings", (now) => {
    for (const { subject_id, earliest, latest } of database.prepare(`SELECT subject_id, MIN(earliest_occurred_at) AS earliest,
      MAX(latest_occurred_at) AS latest FROM import_batches WHERE source_key = ? GROUP BY subject_id`).all(SPOTIFY_ACCOUNT_DATA_HISTORY_SOURCE)) {
      reconcileSpotifyExportMirrors(database, subject_id, earliest, latest, now);
    }
  });
}

const isListenBrainzEvent = `json_extract(e.record_json, '$.provenance.external_ref.system') = 'listenbrainz'
  AND json_extract(e.record_json, '$.provenance.external_ref.entity_type') = 'listenbrainz.listen'`;

// 0.4.0-beta.3 and earlier keyed a mapped listen on its MusicBrainz recording, so a
// listen saved once unmapped and again mapped became two rows. A mapped listen now
// finds the first by its deduplication key and the second by its event ID: count one.
function supersedeEarlierListenBrainzCopies(database, bundle, createdAt) {
  const pair = database.prepare(`SELECT p.listening_event_id AS provisional FROM listening_events p, listening_events r
    WHERE p.deduplication_key = ? AND r.listening_event_id = ? AND p.listening_event_id <> r.listening_event_id
      AND p.subject_id = r.subject_id
      AND json_type(r.record_json, '$.extensions."listenbrainz.recording_msid"') IS NULL
      AND NOT EXISTS (SELECT 1 FROM listening_event_supersessions s
        WHERE s.superseded_event_id IN (p.listening_event_id, r.listening_event_id)
          OR s.superseding_event_id IN (p.listening_event_id, r.listening_event_id))
      AND NOT (EXISTS (SELECT 1 FROM listening_event_mirrors WHERE original_event_id = p.listening_event_id)
        AND EXISTS (SELECT 1 FROM listening_event_mirrors WHERE original_event_id = r.listening_event_id))`);
  const link = database.prepare(`INSERT INTO listening_event_supersessions
    (superseded_event_id, superseding_event_id, import_batch_id, created_at) VALUES (?, ?, ?, ?)`);
  const record = database.prepare(`UPDATE listening_events SET record_json =
    json_set(record_json, '$.supersedes_listening_event_id', ?) WHERE listening_event_id = ?`);
  let linked = 0;
  for (const event of bundle.listeningEvents) {
    if (!event.extensions || !Object.hasOwn(event.extensions, "listenbrainz.recording_msid")) continue;
    const match = pair.get(event.deduplication_key, event.listening_event_id);
    if (!match) continue;
    link.run(match.provisional, event.listening_event_id, bundle.importBatch.importBatchId, createdAt);
    record.run(match.provisional, event.listening_event_id);
    linked += 1;
  }
  return linked;
}

function upgradeListenBrainzRecordings(database, subjectId, bundle) {
  const provisional = database.prepare("SELECT 1 FROM listening_events WHERE subject_id = ? AND track_ref_id = ? LIMIT 1");
  const involved = new Map();
  const resolvedTracks = new Set();
  for (const track of bundle.trackRefs) {
    if (track.identity_status === "resolved") resolvedTracks.add(track.track_ref_id);
    const msid = track.external_refs?.find(ref => ref.system === "listenbrainz" && ref.entity_type === "listenbrainz.recording_msid")?.external_id;
    if (msid) involved.set(msid, listenBrainzMsidTrackRefId(msid));
  }
  for (const event of bundle.listeningEvents) {
    const msid = event.extensions?.["listenbrainz.recording_msid"];
    if (msid && !involved.has(msid)) involved.set(msid, listenBrainzMsidTrackRefId(msid));
  }
  for (const [msid, trackId] of involved) {
    if (!provisional.get(subjectId, trackId)) involved.delete(msid);
  }
  if (!involved.size) return 0;
  const mappings = new Map();
  const observe = (msid, trackId) => {
    if (involved.has(msid)) mappings.set(msid, !mappings.has(msid) || mappings.get(msid) === trackId ? trackId : null);
  };
  for (const event of bundle.listeningEvents) {
    if (resolvedTracks.has(event.track_ref_id)) observe(event.extensions?.["listenbrainz.recording_msid"], event.track_ref_id);
  }
  const known = database.prepare(`SELECT DISTINCT json_extract(e.record_json, '$.extensions."listenbrainz.recording_msid"') AS msid, e.track_ref_id
    FROM listening_events e JOIN track_refs t ON t.track_ref_id = e.track_ref_id AND t.revision = e.track_ref_revision
    WHERE e.subject_id = ? AND json_extract(t.record_json, '$.identity_status') = 'resolved' AND ${isListenBrainzEvent}`);
  for (const row of known.iterate(subjectId)) observe(row.msid, row.track_ref_id);
  const upgrade = database.prepare(`UPDATE listening_events AS e SET track_ref_id = ?,
      record_json = json_set(record_json, '$.track_ref_id', ?, '$.extensions."listenbrainz.recording_msid"', ?)
    WHERE e.subject_id = ? AND e.track_ref_id = ? AND e.track_ref_revision = 1 AND ${isListenBrainzEvent}
      AND NOT EXISTS (SELECT 1 FROM listening_event_supersessions WHERE superseded_event_id = e.listening_event_id)`);
  let upgraded = 0;
  for (const [msid, trackId] of mappings) {
    if (trackId) upgraded += upgrade.run(trackId, trackId, msid, subjectId, involved.get(msid)).changes;
  }
  return upgraded;
}

function preserveExtendedHistoryMatches(bundle, retainedMatch) {
  const candidates = bundle.reconciliationCandidates;
  if (bundle.importBatch.sourceFormat !== "spotify_extended_streaming_history_music_v1") return candidates;
  const retained = new Map(candidates.map((candidate) => [
    candidate.supersedingEventId, retainedMatch(candidate.supersedingEventId),
  ]));
  if (!candidates.some((candidate) => retained.get(candidate.supersedingEventId) &&
    retained.get(candidate.supersedingEventId) !== candidate.supersededEventId)) return candidates;

  // Account Data cannot distinguish equal-duration plays of the same title and
  // artist within one minute. Newly recovered plays can reorder those ordinals.
  // A narrower export may omit an established counterpart's ordinal entirely.
  // Keep those pairs too; only new plays use this archive's remaining candidates.
  // The store's conflict checks still reject a new play claiming an absent play's
  // retained counterpart, so an incomplete export cannot invent another match.
  const events = new Map(bundle.listeningEvents.map((event) => [event.listening_event_id, event]));
  const tracks = new Map(bundle.trackRefs.map((track) => [track.track_ref_id, track]));
  const groups = new Map();
  for (const candidate of candidates) {
    const event = events.get(candidate.supersedingEventId);
    const track = tracks.get(event.track_ref_id);
    const key = JSON.stringify([
      event.occurred_at.slice(0, 16), event.played_ms,
      track.title.normalize("NFKC").toLowerCase(),
      track.artist_credits[0].name.normalize("NFKC").toLowerCase(),
    ]);
    const group = groups.get(key) ?? [];
    group.push(candidate);
    groups.set(key, group);
  }
  const matches = new Map();
  for (const group of groups.values()) {
    const available = new Set(group.map((candidate) => candidate.supersededEventId));
    for (const candidate of group) {
      const previous = retained.get(candidate.supersedingEventId);
      if (!previous) continue;
      available.delete(previous);
      matches.set(candidate.supersedingEventId, previous);
    }
    const remaining = available.values();
    for (const candidate of group) {
      if (matches.has(candidate.supersedingEventId)) continue;
      const selected = available.has(candidate.supersededEventId)
        ? candidate.supersededEventId : remaining.next().value;
      matches.set(candidate.supersedingEventId, selected);
      available.delete(selected);
    }
  }
  return candidates.map((candidate) => ({
    ...candidate, supersededEventId: matches.get(candidate.supersedingEventId),
  }));
}

const localSubjectSources = ["listening_events", "import_batches", "profile_import_batches", "spotify_profile_evidence", "taste_events"];

function resolveLocalMusicSubject(database, { preferredSubjectId, create = false, register = false, availableTables, schemaName = "main" } = {}) {
  if (preferredSubjectId !== undefined && !isUuid(preferredSubjectId)) {
    throw new TypeError("A valid preferred local music subject is required");
  }
  if (typeof create !== "boolean") throw new TypeError("Local music subject creation flag is invalid");
  const preferred = preferredSubjectId?.toLowerCase() ?? null;
  if (!database) return preferred;

  const hasTable = name => !availableTables || availableTables.has(name);
  const registered = hasTable("local_music_subject")
    ? database.prepare(`SELECT subject_id FROM ${schemaName}.local_music_subject WHERE singleton = 1`).get()?.subject_id
    : undefined;
  let stored;
  if (registered !== undefined) {
    if (!isUuid(registered)) throw new Error("The local music subject registry is invalid");
    stored = registered.toLowerCase();
  } else {
    const sources = localSubjectSources.filter(hasTable);
    const select = sources.map(name => `SELECT DISTINCT subject_id FROM ${schemaName}.${name}`).join(" UNION ");
    const observed = select ? database.prepare(select).all().map(row => row.subject_id?.toLowerCase()) : [];
    if (observed.some(id => !isUuid(id))) throw new Error("Stored listening history contains an invalid subject");
    if (observed.length > 1) throw new Error("Stored listening history contains multiple local music subjects");
    stored = observed[0];
  }
  if (preferred && stored && preferred !== stored) {
    throw new Error("The trusted Apple and local listening-history subjects do not match");
  }
  const resolved = stored ?? preferred ?? (create ? randomUUID() : null);
  if (register && registered === undefined && resolved) {
    database.prepare("INSERT INTO local_music_subject (singleton, subject_id) VALUES (1, ?)").run(resolved);
  }
  return resolved;
}

export class ListeningHistoryStore {
  #database;
  #maxMirrorPairs;
  #closed = false;
  #snapshot = null;
  #projection = null;
  #coverageSources = null;
  #coverageCounts = null;
  #evidence = null;
  #ledgerChanges = 0;
  #listeningDays = null;
  #plays = null;
  #storedPlays = null;
  #marked = null;

  constructor(database, { maxMirrorPairs = Infinity } = {}) {
    this.#database = database;
    this.#maxMirrorPairs = maxMirrorPairs;
  }

  sourceCursor(sourceKey) {
    if (this.#closed) throw new Error("Listening history store is closed");
    const row = this.#database
      .prepare(
        "SELECT cursor_after_ms FROM source_cursors WHERE source_key = ?",
      )
      .get(cleanSourceKey(sourceKey));
    return Number.isSafeInteger(row?.cursor_after_ms)
      ? row.cursor_after_ms
      : null;
  }

  localSubjectId({ preferredSubjectId, create = false } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    return resolveLocalMusicSubject(this.#database, { preferredSubjectId, create, register: true });
  }

  subjectDataStatus({ subjectId } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) {
      throw new TypeError("A valid listening profile subject ID is required");
    }
    const normalized = subjectId.toLowerCase();
    const effectiveListeningEvents = this.#plays?.subjectId === normalized ? this.#effectivePlays(normalized).rows.length : this.#database
      .prepare(
        // Few plays are left out, so counting those takes far less than asking about each play.
        `SELECT (SELECT COUNT(*) FROM listening_events WHERE subject_id = :subject) -
          (SELECT COUNT(*) FROM listening_events WHERE +subject_id = :subject AND listening_event_id IN (
            SELECT superseded_event_id FROM listening_event_supersessions
            UNION SELECT mirror_event_id FROM listening_event_mirrors)) AS count`,
      )
      .get({ subject: normalized }).count;
    const profileEvidence = this.#database
      .prepare(
        `SELECT COUNT(*) AS count FROM spotify_profile_evidence
        WHERE subject_id = ?`,
      )
      .get(normalized).count;
    const activeTasteAssertions = this.#database
      .prepare(
        `SELECT COUNT(*) AS count FROM taste_events a
        WHERE a.subject_id = ?
          AND a.operation = 'assert'
          AND NOT EXISTS (
            SELECT 1 FROM taste_events r
            WHERE r.retracts_taste_event_id = a.taste_event_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM taste_events s
            WHERE s.supersedes_taste_event_id = a.taste_event_id
          )`,
      )
      .get(normalized).count;
    return {
      state:
        effectiveListeningEvents > 0 ||
        profileEvidence > 0 ||
        activeTasteAssertions > 0
          ? "ready"
          : "empty",
      effective_listening_events: effectiveListeningEvents,
      profile_evidence: profileEvidence,
      active_taste_assertions: activeTasteAssertions,
    };
  }

  recordListenerCorrection({
    subjectId,
    entityType,
    label,
    artistCredit,
    stance,
    note,
    occurredAt = new Date().toISOString(),
    recordedAt = occurredAt,
    correctionId,
  } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) {
      throw new TypeError("A valid listener correction subject is required");
    }
    const normalizedSubjectId = subjectId.toLowerCase();
    const initial = createListenerCorrection({
      subjectId: normalizedSubjectId,
      entityType,
      label,
      artistCredit,
      stance,
      note,
      occurredAt,
      recordedAt,
      correctionId,
    });
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.localSubjectId({ preferredSubjectId: normalizedSubjectId });
      const previous = this.#database
        .prepare(
          `SELECT a.taste_event_id, a.record_json
          FROM taste_events a
          WHERE a.subject_id = ?
            AND a.operation = 'assert'
            AND a.target_key = ?
            AND NOT EXISTS (
              SELECT 1 FROM taste_events r
              WHERE r.retracts_taste_event_id = a.taste_event_id
            )
            AND NOT EXISTS (
              SELECT 1 FROM taste_events s
              WHERE s.supersedes_taste_event_id = a.taste_event_id
            )
          ORDER BY a.recorded_at DESC, a.taste_event_id DESC
          LIMIT 1`,
        )
        .get(normalizedSubjectId, initial.targetKey);
      const value = previous
        ? createListenerCorrection({
            subjectId: normalizedSubjectId,
            entityType,
            label,
            artistCredit,
            stance,
            note,
            occurredAt,
            recordedAt,
            correctionId: initial.record.taste_event_id,
            supersedesCorrectionId: previous.taste_event_id,
          })
        : initial;
      if (previous) {
        const previousRecord = JSON.parse(previous.record_json);
        if (
          value.record.occurred_at < previousRecord.occurred_at ||
          value.record.recorded_at < previousRecord.recorded_at
        ) {
          throw listenerCorrectionError(
            "listener_correction_time_invalid",
            "A listener correction cannot supersede a later assertion.",
          );
        }
      }
      this.#database
        .prepare(
          `INSERT INTO taste_events (
            taste_event_id, subject_id, operation, target_key, occurred_at,
            recorded_at, supersedes_taste_event_id,
            retracts_taste_event_id, record_json
          ) VALUES (?, ?, 'assert', ?, ?, ?, ?, NULL, ?)`,
        )
        .run(
          value.record.taste_event_id,
          normalizedSubjectId,
          value.targetKey,
          value.record.occurred_at,
          value.record.recorded_at,
          value.record.supersedes_taste_event_id ?? null,
          JSON.stringify(value.record),
        );
      this.#database.exec("COMMIT");
      return {
        state: "active",
        correction_id: value.record.taste_event_id,
        subject_id: normalizedSubjectId,
        entity_type: value.record.target.entity_type,
        label: value.record.target.label,
        ...(value.record.extensions?.["moondog.artist_credit"]
          ? {
              artist_credit:
                value.record.extensions["moondog.artist_credit"],
            }
          : {}),
        stance,
        occurred_at: value.record.occurred_at,
        ...(value.record.note ? { note: value.record.note } : {}),
        ...(previous
          ? { superseded_correction_id: previous.taste_event_id }
          : {}),
        profile_effects: "updated",
      };
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  retractListenerCorrection({
    subjectId,
    correctionId,
    occurredAt = new Date().toISOString(),
    recordedAt = occurredAt,
    retractionId,
  } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId) || !isUuid(correctionId)) {
      throw new TypeError("A valid listener correction and subject are required");
    }
    const normalizedSubjectId = subjectId.toLowerCase();
    const normalizedCorrectionId = correctionId.toLowerCase();
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const assertion = this.#database
        .prepare(
          `SELECT a.record_json,
            EXISTS (
              SELECT 1 FROM taste_events r
              WHERE r.retracts_taste_event_id = a.taste_event_id
            ) AS retracted,
            EXISTS (
              SELECT 1 FROM taste_events s
              WHERE s.supersedes_taste_event_id = a.taste_event_id
            ) AS superseded
          FROM taste_events a
          WHERE a.subject_id = ?
            AND a.taste_event_id = ?
            AND a.operation = 'assert'`,
        )
        .get(normalizedSubjectId, normalizedCorrectionId);
      if (!assertion) {
        throw listenerCorrectionError(
          "listener_correction_not_found",
          "The listener correction was not found in the trusted subject scope.",
        );
      }
      if (assertion.retracted || assertion.superseded) {
        throw listenerCorrectionError(
          "listener_correction_inactive",
          "Only an active listener correction can be retracted.",
        );
      }
      const retraction = createListenerCorrectionRetraction({
        subjectId: normalizedSubjectId,
        retractsCorrectionId: normalizedCorrectionId,
        occurredAt,
        recordedAt,
        correctionId: retractionId,
      });
      const previous = JSON.parse(assertion.record_json);
      if (
        retraction.occurred_at < previous.occurred_at ||
        retraction.recorded_at < previous.recorded_at
      ) {
        throw listenerCorrectionError(
          "listener_correction_time_invalid",
          "A listener correction cannot be retracted before it was asserted.",
        );
      }
      this.#database
        .prepare(
          `INSERT INTO taste_events (
            taste_event_id, subject_id, operation, target_key, occurred_at,
            recorded_at, supersedes_taste_event_id,
            retracts_taste_event_id, record_json
          ) VALUES (?, ?, 'retract', NULL, ?, ?, NULL, ?, ?)`,
        )
        .run(
          retraction.taste_event_id,
          normalizedSubjectId,
          retraction.occurred_at,
          retraction.recorded_at,
          normalizedCorrectionId,
          JSON.stringify(retraction),
        );
      this.#database.exec("COMMIT");
      return {
        state: "retracted",
        correction_id: normalizedCorrectionId,
        retraction_id: retraction.taste_event_id,
        subject_id: normalizedSubjectId,
        entity_type: previous.target.entity_type,
        label: previous.target.label,
        profile_effects: "updated",
      };
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  listListenerCorrections({
    subjectId,
    targetKey = null,
    includeInactive = false,
    limit = 50,
  } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) {
      throw new TypeError("A valid listener correction subject is required");
    }
    if (typeof includeInactive !== "boolean") {
      throw new TypeError("Listener correction history flag is invalid");
    }
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
      throw new TypeError("Listener correction limit is invalid");
    }
    const rows = this.#database
      .prepare(
        `SELECT a.record_json,
          CASE
            WHEN EXISTS (
              SELECT 1 FROM taste_events r
              WHERE r.retracts_taste_event_id = a.taste_event_id
            ) THEN 'retracted'
            WHEN EXISTS (
              SELECT 1 FROM taste_events s
              WHERE s.supersedes_taste_event_id = a.taste_event_id
            ) THEN 'superseded'
            ELSE 'active'
          END AS state,
          (
            SELECT r.taste_event_id FROM taste_events r
            WHERE r.retracts_taste_event_id = a.taste_event_id
          ) AS retracted_by,
          (
            SELECT s.taste_event_id FROM taste_events s
            WHERE s.supersedes_taste_event_id = a.taste_event_id
          ) AS superseded_by
        FROM taste_events a
        WHERE a.subject_id = ?
          AND a.operation = 'assert'
          AND (? IS NULL OR a.target_key = ?)
          AND (
            ? = 1 OR (
              NOT EXISTS (
                SELECT 1 FROM taste_events active_r
                WHERE active_r.retracts_taste_event_id = a.taste_event_id
              )
              AND NOT EXISTS (
                SELECT 1 FROM taste_events active_s
                WHERE active_s.supersedes_taste_event_id = a.taste_event_id
              )
            )
          )
        ORDER BY a.recorded_at DESC, a.taste_event_id DESC
        LIMIT ?`,
      )
      .all(subjectId.toLowerCase(), targetKey, targetKey, includeInactive ? 1 : 0, limit ?? -1);
    return rows
      .map((row) => {
        const record = JSON.parse(row.record_json);
        return {
          correction_id: record.taste_event_id,
          state: row.state,
          entity_type: record.target.entity_type,
          label: record.target.label,
          ...(record.extensions?.["moondog.artist_credit"]
            ? {
                artist_credit:
                  record.extensions["moondog.artist_credit"],
              }
            : {}),
          stance: record.signal_type === "avoidance" ? "avoid" : "like",
          strength: record.strength,
          occurred_at: record.occurred_at,
          ...(record.note ? { note: record.note } : {}),
          ...(record.supersedes_taste_event_id
            ? {
                supersedes_correction_id:
                  record.supersedes_taste_event_id,
              }
            : {}),
          ...(row.retracted_by
            ? { retracted_by: row.retracted_by }
            : {}),
          ...(row.superseded_by
            ? { superseded_by: row.superseded_by }
            : {}),
        };
      });
  }

  // How many choices are in force, beyond the ones a list shows.
  countActiveListenerCorrections({ subjectId } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) {
      throw new TypeError("A valid listener correction subject is required");
    }
    return this.#database
      .prepare(
        `SELECT COUNT(*) AS count FROM taste_events a
        WHERE a.subject_id = ? AND a.operation = 'assert'
          AND NOT EXISTS (SELECT 1 FROM taste_events r WHERE r.retracts_taste_event_id = a.taste_event_id)
          AND NOT EXISTS (SELECT 1 FROM taste_events s WHERE s.supersedes_taste_event_id = a.taste_event_id)`,
      )
      .get(subjectId.toLowerCase()).count;
  }

  #ingestTransaction(work) {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#database.exec("COMMIT");
      return result;
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  ingest(value) {
    if (this.#closed) throw new Error("Listening history store is closed");
    const bundle = normalizedBundle(value);
    return this.#ingestTransaction(() => this.#saveRecent(bundle));
  }

  #saveRecent(bundle) {
    const subjects = new Set(
      bundle.listeningEvents.map((record) => record.subject_id?.toLowerCase()),
    );
    if (subjects.size > 1) {
      throw new TypeError("Listening history ingestion spans multiple subjects");
    }
    const subjectId = [...subjects][0];
    const statements = ingestionStatements(this.#database);

    if (subjectId !== undefined) this.localSubjectId({ preferredSubjectId: subjectId });
    const times = bundle.listeningEvents.map((record) => record.occurred_at).sort();
    // A read that overlaps a stored play joins up with it.
    const overlaps = bundle.listeningEvents.some((record) => statements.hasEvent.get(record.deduplication_key));
    if (bundle.windowFull && subjectId !== undefined && !overlaps) {
      recordCoverageGap(this.#database, { subjectId, sourceKey: bundle.sourceKey, before: times[0], detectedAt: bundle.capturedAt });
    }
    // A play listed twice in one write is stored, and linked, once.
    const musicAppPlays = [...new Map(bundle.listeningEvents.filter((record) => isMusicAppPlay(record) && !statements.hasEvent.get(record.deduplication_key))
      .map((record) => [record.deduplication_key, record])).values()];
    const { insertedTracks, insertedEvents } = insertBundleRecords(bundle, statements);
    const repeatedPlays = linkMusicAppMirrors(this.#database, subjectId, musicAppPlays, bundle.capturedAt);
    // A read that finds nothing new still moves the source's checked time.
    statements.touchCursor.run(bundle.capturedAt, bundle.sourceKey);
    const mirroredEvents = repeatedPlays +
      reconcileScrobbleMirrors(this.#database, subjectId, times[0], times.at(-1), bundle.capturedAt, { maxPairs: this.#maxMirrorPairs });

    return {
      state: "ready",
      source_key: bundle.sourceKey,
      fetched_events: bundle.listeningEvents.length,
      inserted_events: insertedEvents,
      duplicate_events: bundle.listeningEvents.length - insertedEvents,
      inserted_track_refs: insertedTracks,
      ...(mirroredEvents ? { mirrored_events: mirroredEvents } : {}),
      cursor_after_ms: this.sourceCursor(bundle.sourceKey),
      profile_effects: insertedEvents > 0 ? "updated" : "unchanged",
    };
  }

  ingestImport(value) {
    if (this.#closed) throw new Error("Listening history store is closed");
    const bundle = normalizedImportBundle(value);
    return this.#ingestTransaction(() => {
      const receipt = this.#saveArchive(bundle, new Date().toISOString());
      this.#recordImportReceipt(bundle.importBatch.subjectId, bundle.capturedAt, receipt);
      return receipt;
    });
  }

  #saveArchive(bundle, importedAt) {
    const batch = bundle.importBatch;
    const eventsWithPlayedMs = bundle.listeningEvents.reduce(
      (count, event) => Number.isSafeInteger(event.played_ms) ? count + 1 : count, 0,
    );
    const existingBatch = this.#database.prepare(
      `SELECT * FROM import_batches
      WHERE import_batch_id = ?`,
    );
    const insertBatch = this.#database.prepare(
      `INSERT INTO import_batches (
        import_batch_id, subject_id, source_key, source_format, data_scope,
        archive_sha256, archive_size_bytes, member_names_json, input_records,
        earliest_occurred_at, latest_occurred_at, imported_at,
        inserted_events, duplicate_events, inserted_track_refs
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const selectBySuperseded = this.#database.prepare(
      `SELECT superseding_event_id FROM listening_event_supersessions
      WHERE superseded_event_id = ?`,
    );
    const selectBySuperseding = this.#database.prepare(
      `SELECT superseded_event_id FROM listening_event_supersessions
      WHERE superseding_event_id = ?`,
    );
    const insertSupersession = this.#database.prepare(
      `INSERT INTO listening_event_supersessions (
        superseded_event_id, superseding_event_id, import_batch_id, created_at
      ) VALUES (?, ?, ?, ?)`,
    );
    const releaseMirror = this.#database.prepare("DELETE FROM listening_event_mirrors WHERE mirror_event_id = ?");
    const selectCandidateBySuperseded = this.#database.prepare(
      `SELECT superseding_event_id FROM listening_event_reconciliation_candidates
      WHERE superseded_event_id = ?`,
    );
    const selectCandidateBySuperseding = this.#database.prepare(
      `SELECT superseded_event_id FROM listening_event_reconciliation_candidates
      WHERE superseding_event_id = ?`,
    );
    const insertCandidate = this.#database.prepare(
      `INSERT INTO listening_event_reconciliation_candidates (
        superseded_event_id, superseding_event_id, import_batch_id, created_at
      ) VALUES (?, ?, ?, ?)`,
    );
    const selectResolvableCandidates = this.#database.prepare(
      `SELECT
        candidate.superseded_event_id,
        candidate.superseding_event_id,
        candidate.import_batch_id
      FROM listening_event_reconciliation_candidates candidate
      JOIN listening_events superseded
        ON superseded.listening_event_id = candidate.superseded_event_id
      JOIN listening_events superseding
        ON superseding.listening_event_id = candidate.superseding_event_id
      LEFT JOIN listening_event_supersessions resolved
        ON resolved.superseded_event_id = candidate.superseded_event_id
      WHERE resolved.superseded_event_id IS NULL
      ORDER BY candidate.superseded_event_id, candidate.superseding_event_id`,
    );
    const selectEventRecord = this.#database.prepare(
      "SELECT record_json FROM listening_events WHERE listening_event_id = ?",
    );
    const updateEventRecord = this.#database.prepare(
      `UPDATE listening_events SET record_json = ?
      WHERE listening_event_id = ?`,
    );
    const existingProfileBatch = this.#database.prepare(
      `SELECT profile_import_id FROM profile_import_batches
      WHERE profile_import_id = ?`,
    );
    const insertProfileBatch = this.#database.prepare(
      `INSERT INTO profile_import_batches (
        profile_import_id, subject_id, source_key, source_format,
        archive_sha256, archive_size_bytes, member_names_json, input_records,
        imported_at, inserted_evidence
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    );
    const insertProfileEvidence = this.#database.prepare(
      `INSERT OR IGNORE INTO spotify_profile_evidence (
        profile_evidence_id, evidence_key, subject_id, evidence_kind,
        profile_import_id, observed_at, captured_at, record_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const updateProfileBatch = this.#database.prepare(
      `UPDATE profile_import_batches SET inserted_evidence = ?
      WHERE profile_import_id = ?`,
    );
    const statements = ingestionStatements(this.#database);

    let insertedTracks = 0;
    let insertedEvents = 0;
    let supersededEvents = 0;
    let upgradedListens = 0;
    let insertedProfileEvidence = 0;
    let profileAlreadyImported = bundle.profileImport === undefined;
    this.localSubjectId({ preferredSubjectId: batch.subjectId });
    const previousBatch = existingBatch.get(batch.importBatchId);
    // An older open client can add a batch since this store last checked for missing receipts.
    if (previousBatch) recordEarlierImportReceipts(this.#database, batch.importBatchId);
    if (!previousBatch) {
      ({ insertedTracks, insertedEvents } = insertBundleRecords(
        bundle,
        statements,
      ));
      insertBatch.run(
        batch.importBatchId,
        batch.subjectId,
        bundle.sourceKey,
        batch.sourceFormat,
        batch.dataScope,
        batch.archiveSha256,
        batch.archiveSizeBytes,
        JSON.stringify(batch.memberNames),
        batch.inputRecords,
        batch.earliestOccurredAt,
        batch.latestOccurredAt,
        importedAt,
        insertedEvents,
        batch.inputRecords - insertedEvents,
        insertedTracks,
      );
    } else {
      // Earlier readers skipped year ranges, and some skipped video members.
      // Extend that same archive's receipt without replacing its existing rows.
      const previousMembers = JSON.parse(previousBatch.member_names_json);
      const addedMembers = batch.memberNames.filter((name) => !previousMembers.includes(name));
      const expandsExtendedArchive = batch.sourceFormat === "spotify_extended_streaming_history_music_v1" &&
        previousBatch.subject_id === batch.subjectId && previousBatch.source_key === bundle.sourceKey &&
        previousBatch.source_format === batch.sourceFormat && previousBatch.data_scope === batch.dataScope &&
        previousBatch.archive_sha256 === batch.archiveSha256 && previousBatch.archive_size_bytes === batch.archiveSizeBytes &&
        previousMembers.every((name) => batch.memberNames.includes(name)) && addedMembers.length > 0 &&
        addedMembers.every(isPreviouslySkippedSpotifyHistoryMember);
      if (expandsExtendedArchive) {
        const incomingIds = new Set(bundle.listeningEvents.map((event) => event.listening_event_id));
        const previousEvents = this.#database.prepare(`SELECT listening_event_id FROM listening_events
          WHERE subject_id = ? AND json_extract(record_json, '$.provenance.import_batch_id') = ?`)
          .all(batch.subjectId, batch.importBatchId);
        if (batch.inputRecords < previousBatch.input_records || previousEvents.some((event) => !incomingIds.has(event.listening_event_id))) {
          throw new Error("Extended archive expansion must preserve every previously imported event");
        }
        ({ insertedTracks, insertedEvents } = insertBundleRecords(bundle, statements));
        this.#database.prepare(`UPDATE import_batches SET member_names_json = ?, input_records = ?,
          earliest_occurred_at = ?, latest_occurred_at = ?,
          inserted_events = inserted_events + ?, duplicate_events = ? - inserted_events - ?,
          inserted_track_refs = inserted_track_refs + ? WHERE import_batch_id = ?`)
          .run(JSON.stringify(batch.memberNames), batch.inputRecords, batch.earliestOccurredAt, batch.latestOccurredAt,
            insertedEvents, batch.inputRecords, insertedEvents, insertedTracks, batch.importBatchId);
      }
    }
    const reconciliationCandidates = preserveExtendedHistoryMatches(bundle, (eventId) =>
      selectCandidateBySuperseding.get(eventId)?.superseded_event_id ??
      selectBySuperseding.get(eventId)?.superseded_event_id);
    for (const candidate of reconciliationCandidates) {
      const existingBySuperseded = selectCandidateBySuperseded.get(
        candidate.supersededEventId,
      )?.superseding_event_id;
      const existingBySuperseding = selectCandidateBySuperseding.get(
        candidate.supersedingEventId,
      )?.superseded_event_id;
      const resolvedSuperseding = selectBySuperseded.get(
        candidate.supersededEventId,
      )?.superseding_event_id;
      const resolvedSuperseded = selectBySuperseding.get(
        candidate.supersedingEventId,
      )?.superseded_event_id;
      if (
        (existingBySuperseded &&
          existingBySuperseded !== candidate.supersedingEventId) ||
        (existingBySuperseding &&
          existingBySuperseding !== candidate.supersededEventId) ||
        (resolvedSuperseding &&
          resolvedSuperseding !== candidate.supersedingEventId) ||
        (resolvedSuperseded &&
          resolvedSuperseded !== candidate.supersededEventId)
      ) {
        throw new Error("Listening history reconciliation conflict");
      }
      if (!existingBySuperseded && !existingBySuperseding) {
        insertCandidate.run(
          candidate.supersededEventId,
          candidate.supersedingEventId,
          batch.importBatchId,
          batch.importedAt,
        );
      }
    }
    for (const candidate of selectResolvableCandidates.all()) {
      const supersededEventId = candidate.superseded_event_id;
      const supersedingEventId = candidate.superseding_event_id;
      const existingSuperseding = selectBySuperseded.get(
        supersededEventId,
      )?.superseding_event_id;
      const existingSuperseded = selectBySuperseding.get(
        supersedingEventId,
      )?.superseded_event_id;
      if (
        (existingSuperseding && existingSuperseding !== supersedingEventId) ||
        (existingSuperseded && existingSuperseded !== supersededEventId)
      ) {
        throw new Error("Listening history reconciliation conflict");
      }
      const eventRow = selectEventRecord.get(supersedingEventId);
      const event = JSON.parse(eventRow.record_json);
      if (
        event.supersedes_listening_event_id !== undefined &&
        event.supersedes_listening_event_id.toLowerCase() !== supersededEventId
      ) {
        throw new Error("Listening history reconciliation conflict");
      }
      if (event.supersedes_listening_event_id === undefined) {
        updateEventRecord.run(
          JSON.stringify({
            ...event,
            supersedes_listening_event_id: supersededEventId,
          }),
          supersedingEventId,
        );
      }
      if (!existingSuperseding && !existingSuperseded) {
        // An exact match replaces a looser one. That play was already left out of the count, so it is not counted out twice.
        const alreadyMirrored = releaseMirror.run(supersededEventId).changes > 0;
        const { changes } = insertSupersession.run(
          supersededEventId,
          supersedingEventId,
          candidate.import_batch_id,
          batch.importedAt,
        );
        if (!alreadyMirrored) supersededEvents += changes;
      }
    }
    if (bundle.profileImport) {
      const profile = bundle.profileImport;
      profileAlreadyImported = Boolean(
        existingProfileBatch.get(profile.profileImportId),
      );
      if (!profileAlreadyImported) {
        if (previousBatch) {
          for (const record of bundle.trackRefs) {
            insertedTracks += statements.insertTrack.run(
              record.track_ref_id,
              record.revision,
              JSON.stringify(record),
            ).changes;
          }
        }
        insertProfileBatch.run(
          profile.profileImportId,
          profile.subjectId,
          profile.sourceKey,
          profile.sourceFormat,
          profile.archiveSha256,
          profile.archiveSizeBytes,
          JSON.stringify(profile.memberNames),
          profile.inputRecords,
          importedAt,
        );
        for (const record of bundle.profileEvidence) {
          insertedProfileEvidence += insertProfileEvidence.run(
            record.profile_evidence_id,
            record.evidence_key,
            record.subject_id,
            record.evidence_kind,
            profile.profileImportId,
            record.observed_at,
            record.provenance.captured_at,
            JSON.stringify(record),
          ).changes;
        }
        if (insertedProfileEvidence !== profile.inputRecords) {
          throw new Error("Spotify profile evidence import was incomplete");
        }
        updateProfileBatch.run(
          insertedProfileEvidence,
          profile.profileImportId,
        );
      }
    }
    if (bundle.sourceKey === LISTENBRAINZ_HISTORY_SOURCE) {
      supersededEvents += supersedeEarlierListenBrainzCopies(this.#database, bundle, importedAt);
      upgradedListens = upgradeListenBrainzRecordings(this.#database, batch.subjectId, bundle);
    }
    const spellingMirrors = [SPOTIFY_ACCOUNT_DATA_HISTORY_SOURCE, SPOTIFY_EXTENDED_HISTORY_SOURCE].includes(bundle.sourceKey)
      ? reconcileSpotifyExportMirrors(this.#database, batch.subjectId, batch.earliestOccurredAt, batch.latestOccurredAt, batch.importedAt) : 0;
    const mirroredEvents = spellingMirrors + reconcileScrobbleMirrors(
      this.#database, batch.subjectId, batch.earliestOccurredAt, batch.latestOccurredAt, batch.importedAt,
      { maxPairs: this.#maxMirrorPairs },
    );

    return {
      state: "ready",
      source_key: bundle.sourceKey,
      source_format: batch.sourceFormat,
      data_scope: batch.dataScope,
      import_batch_id: batch.importBatchId,
      archive_sha256: batch.archiveSha256,
      input_records: batch.inputRecords,
      events_with_played_ms: eventsWithPlayedMs,
      inserted_events: insertedEvents,
      duplicate_events: batch.inputRecords - insertedEvents,
      inserted_track_refs: insertedTracks,
      superseded_events: supersededEvents,
      ...(upgradedListens ? { upgraded_recording_events: upgradedListens } : {}),
      ...(mirroredEvents ? { mirrored_events: mirroredEvents } : {}),
      effective_event_delta: insertedEvents - supersededEvents - mirroredEvents,
      cursor_after_ms: this.sourceCursor(bundle.sourceKey),
      earliest_occurred_at: batch.earliestOccurredAt,
      latest_occurred_at: batch.latestOccurredAt,
      imported_at: importedAt,
      first_imported_at: previousBatch?.imported_at ?? importedAt,
      already_imported: Boolean(previousBatch),
      ...(bundle.profileImport
        ? {
            profile_input_records: bundle.profileImport.inputRecords,
            inserted_profile_evidence: insertedProfileEvidence,
            profile_already_imported: profileAlreadyImported,
            profile_evidence_by_kind: Object.fromEntries(
              Object.entries(
                Object.groupBy(
                  bundle.profileEvidence,
                  (record) => record.evidence_kind,
                ),
              )
                .map(([kind, records]) => [kind, records.length])
                .sort(([left], [right]) => left.localeCompare(right)),
            ),
          }
        : {}),
      profile_effects:
        insertedEvents > 0 || supersededEvents > 0 || mirroredEvents > 0 || insertedProfileEvidence > 0 || upgradedListens > 0
          ? "updated"
          : "unchanged",
    };
  }

  #recordImportReceipt(subjectId, capturedAt, receipt) {
    this.#database.prepare(`INSERT INTO listening_import_receipts (
      subject_id, source_key, source_format, data_scope, import_batch_id, imported_at,
      earliest_occurred_at, latest_occurred_at, input_records, inserted_events, duplicate_events,
      superseded_events, mirrored_events, inserted_profile_evidence, events_with_played_ms,
      already_imported, captured_at, input_profile_evidence
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      subjectId, receipt.source_key, receipt.source_format, receipt.data_scope, receipt.import_batch_id ?? null,
      receipt.imported_at, receipt.earliest_occurred_at, receipt.latest_occurred_at, receipt.input_records,
      receipt.inserted_events, receipt.duplicate_events, receipt.superseded_events ?? 0, receipt.mirrored_events ?? 0,
      receipt.inserted_profile_evidence ?? 0, receipt.events_with_played_ms,
      receipt.already_imported == null ? null : Number(receipt.already_imported), capturedAt, receipt.profile_input_records ?? 0,
    );
  }

  ingestSpotifyQuick({ recentBundle, libraryBundle, subjectId } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) throw new TypeError("A valid Spotify Quick import subject is required");
    const subject = subjectId.toLowerCase();
    const recent = normalizedBundle(recentBundle);
    const library = libraryBundle ? normalizedImportBundle(libraryBundle) : null;
    if (recent.sourceKey !== "spotify.recently_played" ||
      recent.listeningEvents.some(event => event?.subject_id?.toLowerCase() !== subject) ||
      (library && (library.sourceKey !== "spotify.web_api_library" || library.importBatch.subjectId !== subject ||
        library.importBatch.dataScope !== "account_library_snapshot" || library.listeningEvents.length))) {
      throw new TypeError("Spotify Quick import sources do not match the selected listener");
    }
    return this.#ingestTransaction(() => {
      this.localSubjectId({ preferredSubjectId: subject });
      const importedAt = new Date().toISOString();
      const savedLibrary = library ? this.#saveArchive(library, importedAt) : null;
      const savedRecent = this.#saveRecent(recent);
      const times = recent.listeningEvents.map(event => event.occurred_at).sort();
      const superseded = savedLibrary?.superseded_events ?? 0;
      const mirrored = (savedRecent.mirrored_events ?? 0) + (savedLibrary?.mirrored_events ?? 0);
      const receipt = {
        ...savedRecent, provider: "spotify-quick", imported_at: importedAt,
        earliest_occurred_at: times[0] ?? null, latest_occurred_at: times.at(-1) ?? null,
        events_with_played_ms: 0, effective_event_delta: savedRecent.inserted_events - superseded - mirrored,
        ...(superseded ? { superseded_events: superseded } : {}),
        ...(mirrored ? { mirrored_events: mirrored } : {}),
        ...(savedLibrary ? {
          inserted_track_refs: savedRecent.inserted_track_refs + savedLibrary.inserted_track_refs,
          profile_input_records: savedLibrary.profile_input_records ?? 0,
          inserted_profile_evidence: savedLibrary.inserted_profile_evidence ?? 0,
          library_already_imported: savedLibrary.already_imported,
        } : {}),
        profile_effects: savedRecent.profile_effects === "updated" || savedLibrary?.profile_effects === "updated" || mirrored
          ? "updated" : "unchanged",
      };
      // This rolling read has no archive identity. The optional batch link accounts for the collection part on later opens.
      this.#recordImportReceipt(subject, library?.capturedAt ?? recent.capturedAt, {
        ...receipt, source_key: "spotify.quick_import", source_format: SPOTIFY_QUICK_FORMAT,
        data_scope: library ? "recent_listening_and_library" : "recent_listening",
        import_batch_id: savedLibrary?.import_batch_id, input_records: savedRecent.fetched_events,
      });
      return receipt;
    });
  }

  importSourceHistory({ subjectId, limit = 20, offset = 0 } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) throw new TypeError("A valid import history subject is required");
    if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new TypeError("Import history pagination is invalid");
    }
    const subject = subjectId.toLowerCase();
    const source = `FROM listening_import_receipts r LEFT JOIN import_batches b USING (import_batch_id)
      WHERE r.subject_id = ?`;
    this.#database.exec("BEGIN");
    try {
      const { total } = this.#database.prepare(`SELECT COUNT(*) AS total ${source}`).get(subject);
      // These live reads timestamp the collection itself. File reads and saved playlist copies do not.
      const rows = this.#database.prepare(`SELECT r.source_key AS sourceKey, r.source_format AS sourceFormat,
        r.data_scope AS dataScope, r.imported_at AS importedAt,
        CASE WHEN r.source_format <> '${SPOTIFY_QUICK_FORMAT}' THEN b.imported_at END AS firstImportedAt,
        r.earliest_occurred_at AS earliestOccurredAt, r.latest_occurred_at AS latestOccurredAt,
        r.input_records AS inputRecords, r.inserted_events AS insertedEvents, r.duplicate_events AS duplicateEvents,
        r.superseded_events AS supersededEvents, r.mirrored_events AS mirroredEvents,
        r.inserted_events - r.superseded_events - r.mirrored_events AS effectiveEventDelta,
        r.input_profile_evidence AS inputProfileEvidence, r.inserted_profile_evidence AS insertedProfileEvidence,
        r.events_with_played_ms AS eventsWithPlayedMs,
        CASE WHEN r.source_format = '${SPOTIFY_QUICK_FORMAT}' THEN r.captured_at
          WHEN r.input_profile_evidence > 0 AND (b.source_key = 'spotify.web_api_library' OR
          (b.source_key IN ('qq_music.music_import', 'netease.music_import') AND
            EXISTS (SELECT 1 FROM json_each(b.member_names_json) WHERE value = 'public-playlist.json')))
          THEN r.captured_at END AS observedAt,
        r.already_imported AS alreadyImported ${source} ORDER BY r.imported_at DESC, r.receipt_id DESC LIMIT ? OFFSET ?`)
        .all(subject, limit, offset);
      const items = rows.map(row => ({
        ...row, kind: row.inputRecords === 0 && row.inputProfileEvidence > 0 ? "collection" : "listening",
        legacy: row.sourceFormat !== SPOTIFY_QUICK_FORMAT && row.alreadyImported === null,
        alreadyImported: row.alreadyImported === null ? null : Boolean(row.alreadyImported),
      }));
      this.#database.exec("COMMIT");
      return { total, items };
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  recentEvents({ subjectId, limit = 20 } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (typeof subjectId !== "string" || !subjectId.trim()) {
      throw new TypeError("A listening history subject ID is required");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new TypeError("Listening history limit is invalid");
    }
    return this.#database
      .prepare(
      `SELECT record_json FROM listening_events
        WHERE subject_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM listening_event_supersessions
            WHERE superseded_event_id = listening_events.listening_event_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM listening_event_mirrors m
            WHERE m.mirror_event_id = listening_events.listening_event_id
          )
        ORDER BY occurred_at DESC, listening_event_id DESC
        LIMIT ?`,
      )
      .all(subjectId.toLowerCase(), limit)
      .map((row) => JSON.parse(row.record_json));
  }

  // What the plays held when they were last read. Plays are added a row at a time; everything that
  // changes stored ones, such as an import, also leaves a row in one of the other tables. Asked
  // inside #readTogether, so the mark and the rows read with it are of one moment.
  #playsMark() {
    const version = this.profileDataVersion();
    if (this.#marked?.version === version) return this.#marked;
    const mark = (table) => this.#database.prepare(`SELECT COUNT(*) AS rows, MAX(rowid) AS last FROM ${table}`).get();
    this.#marked = { version, events: mark("listening_events"), mirrors: mark("listening_event_mirrors"),
      rewrites: JSON.stringify([
        ...["listening_event_supersessions", "listening_history_repairs", "listening_import_receipts"].map(mark),
        this.#database.prepare("SELECT * FROM import_batches ORDER BY rowid").all(),
      ]) };
    return this.#marked;
  }

  // Whether plays and mirrors were only added since `before`.
  #playsOnlyAdded(before, now) {
    return before.rewrites === now.rewrites && [["listening_events", "events"], ["listening_event_mirrors", "mirrors"]].every(([table, key]) =>
      now[key].rows - before[key].rows === (now[key].last === before[key].last ? 0
        : this.#database.prepare(`SELECT COUNT(*) AS added FROM ${table} WHERE rowid > ?`).get(before[key].last ?? 0).added));
  }

  // One view of the tables, while another window may be writing.
  #readTogether(work) {
    this.#database.exec("BEGIN");
    try {
      return work();
    } finally {
      this.#database.exec("COMMIT");
    }
  }

  /**
   * The subject's effective plays, in time order, as the projection reads them. They are kept
   * between reads, so a song that just ended adds its row instead of reading a whole history again.
   */
  #effectivePlays(subjectId) {
    return this.#readTogether(() => {
      const mark = this.#playsMark();
      const kept = this.#plays?.subjectId === subjectId ? this.#plays : null;
      this.#plays = null;
      const plays = kept && this.#addPlays(kept, mark) ? kept : finish(this.#readPlays(subjectId));
      plays.mark = mark;
      if (plays.rows.length <= KEPT_PLAYS_LIMIT) this.#plays = plays;
      return plays;
    });
  }

  #playRow(plays, row) {
    const linkedTrack = plays.exactTrackLinks.get(row.track_ref_id);
    const key = `${row.track_ref_id}\0${row.track_ref_revision}`;
    let track = linkedTrack ?? plays.tracks.get(key);
    if (!track) {
      track = JSON.parse(plays.readTrack.get(row.track_ref_id, row.track_ref_revision).record_json);
      plays.tracks.set(key, track);
    }
    return {
      event: projectedPlay(JSON.parse(row.event_json), plays.shared),
      track,
      ...(linkedTrack
        ? { cross_format_source_track_ref_id: row.track_ref_id }
        : {}),
      ...(!linkedTrack && plays.ambiguousTrackSources.has(row.track_ref_id)
        ? { cross_format_ambiguous_track_ref_id: row.track_ref_id }
        : {}),
    };
  }

  #addPlays(plays, mark) {
    if (!this.#playsOnlyAdded(plays.mark, mark) || mark.events.rows - plays.mark.events.rows > ADDED_PLAYS_LIMIT ||
      mark.mirrors.rows - plays.mark.mirrors.rows > ADDED_PLAYS_LIMIT) return false;
    const changed = (index) => { plays.changedFrom = Math.min(plays.changedFrom, index); };
    for (const row of this.#database.prepare(`SELECT e.listening_event_id AS id, e.occurred_at, e.track_ref_id, e.track_ref_revision,
      e.record_json AS event_json FROM listening_events e WHERE e.rowid > ? AND +e.subject_id = ?`).all(plays.mark.events.last ?? 0, plays.subjectId)) {
      const index = playPosition(plays.rows, row.occurred_at, row.id);
      plays.rows.splice(index, 0, this.#playRow(plays, row));
      changed(index);
    }
    for (const row of this.#database.prepare(`SELECT e.listening_event_id AS id, e.occurred_at FROM listening_event_mirrors m
      JOIN listening_events e ON e.listening_event_id = m.mirror_event_id
      WHERE m.rowid > ? AND +e.subject_id = ?`).all(plays.mark.mirrors.last ?? 0, plays.subjectId)) {
      const index = playPosition(plays.rows, row.occurred_at, row.id);
      if (plays.rows[index]?.event.listening_event_id !== row.id) continue;
      plays.rows.splice(index, 1);
      changed(index);
    }
    return true;
  }

  * #readPlays(subjectId) {
    const linkCandidates = this.#database
      .prepare(
        `SELECT
          superseded.track_ref_id AS source_track_ref_id,
          superseding.track_ref_id AS target_track_ref_id,
          superseding.track_ref_revision AS target_track_ref_revision,
          source_track.record_json AS source_track_json,
          target_track.record_json AS target_track_json
        FROM listening_event_supersessions link
        JOIN listening_events superseded
          ON superseded.listening_event_id = link.superseded_event_id
        JOIN listening_events superseding
          ON superseding.listening_event_id = link.superseding_event_id
        JOIN track_refs source_track
          ON source_track.track_ref_id = superseded.track_ref_id
          AND source_track.revision = superseded.track_ref_revision
        JOIN track_refs target_track
          ON target_track.track_ref_id = superseding.track_ref_id
          AND target_track.revision = superseding.track_ref_revision
        WHERE superseded.subject_id = ?
          AND superseding.subject_id = ?
        ORDER BY
          superseded.track_ref_id,
          superseding.track_ref_id,
          superseding.track_ref_revision`,
      )
      .all(subjectId, subjectId);
    const groupedLinks = new Map();
    for (const row of linkCandidates) {
      const sourceTrack = JSON.parse(row.source_track_json);
      const targetTrack = JSON.parse(row.target_track_json);
      const group = groupedLinks.get(row.source_track_ref_id) ?? {
        source_is_provisional: true,
        targets: new Map(),
      };
      group.source_is_provisional &&=
        sourceTrack.identity_status !== "resolved";
      const currentTarget = group.targets.get(row.target_track_ref_id);
      if (
        !currentTarget ||
        row.target_track_ref_revision > currentTarget.revision
      ) {
        group.targets.set(row.target_track_ref_id, {
          revision: row.target_track_ref_revision,
          resolved: targetTrack.identity_status === "resolved",
          track: targetTrack,
        });
      }
      groupedLinks.set(row.source_track_ref_id, group);
    }
    const exactTrackLinks = new Map();
    const ambiguousTrackSources = new Set();
    for (const [sourceTrackRefId, group] of groupedLinks) {
      if (!group.source_is_provisional) continue;
      if (group.targets.size > 1) {
        const resolvedTargets = [...group.targets.values()].filter(
          (target) => target.resolved,
        ).length;
        if (resolvedTargets > 1) {
          ambiguousTrackSources.add(sourceTrackRefId);
        }
        continue;
      }
      if (group.targets.size !== 1) continue;
      const [target] = group.targets.values();
      if (!target.resolved) continue;
      exactTrackLinks.set(sourceTrackRefId, target.track);
    }
    const plays = { subjectId, exactTrackLinks, ambiguousTrackSources, tracks: new Map(), shared: new Map(), changedFrom: Infinity, hashed: null,
      readTrack: this.#database.prepare("SELECT record_json FROM track_refs WHERE track_ref_id = ? AND revision = ?") };
    const page = this.#database
      .prepare(
        `SELECT
          e.track_ref_id,
          e.track_ref_revision,
          e.occurred_at,
          e.listening_event_id AS id,
          e.record_json AS event_json
        FROM listening_events e
        WHERE e.subject_id = ?
          AND (e.occurred_at, e.listening_event_id) > (?, ?)
          AND NOT EXISTS (
            SELECT 1 FROM listening_event_supersessions s
            WHERE s.superseded_event_id = e.listening_event_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM listening_event_mirrors m
            WHERE m.mirror_event_id = e.listening_event_id
          )
        ORDER BY e.occurred_at, e.listening_event_id
        LIMIT ${READ_PLAYS}`,
      );
    plays.rows = [];
    for (let last = { occurred_at: "", id: "" }; ;) {
      const stored = page.all(subjectId, last.occurred_at, last.id);
      for (const row of stored) plays.rows.push(this.#playRow(plays, row));
      if (stored.length < READ_PLAYS) break;
      last = stored.at(-1);
      yield;
    }
    return plays;
  }

  * #profileProjection(subjectId) {
    let digests = null;
    const plays = this.#effectivePlays(subjectId);
    const profileEvidence = this.#database
      .prepare(
        `SELECT record_json FROM spotify_profile_evidence
        WHERE subject_id = ?
        ORDER BY observed_at, profile_evidence_id`,
      )
      .all(subjectId)
      .map((row) => JSON.parse(row.record_json));
    const tasteEvents = this.#database
      .prepare(
        `SELECT record_json FROM taste_events
        WHERE subject_id = ?
        ORDER BY recorded_at, taste_event_id`,
      )
      .all(subjectId)
      .map((row) => JSON.parse(row.record_json));
    const { rows, adopted } = markMoondogStartedPlays(plays.rows, this.#suggestionsForMatching());
    const projected = yield* listeningProfileSteps({
      subjectId,
      eventRows: rows,
      profileEvidence,
      tasteEvents,
      adoptedSuggestionIds: adopted,
    });
    const { summary } = projected.view(1);
    const hashed = (cutoffs) => this.#historyDigests(plays, rows, cutoffs, profileEvidence, tasteEvents);
    return {
      ...projected, summary, adoptedSuggestionIds: adopted,
      // Only a saved reading is checked against these, and they read every stored play again, so they
      // wait until one is. The projection is dropped once a play changes, before they could be stale.
      * historyDigests(readingThrough) {
        const latest = summary.coverage.latest_played_at;
        if (![readingThrough, latest].filter(Boolean).every((date) => digests?.[date])) {
          digests = yield* hashed([readingThrough, latest]);
        }
        return digests;
      },
    };
  }

  // Hash the actual collection, choices, and projected play rows held by each dated reading.
  // Plays are ordered by timestamp and ID, so all saved cutoffs share one pass through the history,
  // and plays that only came later continue the last pass. Saved readings hold these digests, so
  // each row is hashed as { event, track, ... } with the stored records written out in full.
  * #historyDigests(plays, rows, cutoffs, profileEvidence, tasteEvents) {
    const dates = [...new Set(cutoffs.filter(Boolean))].sort();
    if (!dates.length) return {};
    let digest = createHash("sha256");
    for (const group of [profileEvidence, tasteEvents]) {
      for (const row of group) digest.update(JSON.stringify(row)).update("\n");
      digest.update("\0");
    }
    const evidence = digest.copy().digest("hex");
    const startedBefore = (count) => JSON.stringify(rows === plays.rows ? [] : rows.slice(0, count)
      .flatMap((row, index) => row.moondog_suggestion_id ? [[index, row.moondog_suggestion_id]] : []));
    const last = plays.hashed;
    const continues = last !== null && last.evidence === evidence && plays.changedFrom >= last.count &&
      !(rows[last.count]?.event.occurred_at <= last.through) && last.started === startedBefore(last.count) &&
      dates.every((date) => date > last.through || last.digests[date]);
    let index = continues ? last.count : 0;
    if (continues) digest = last.digest.copy();
    // The stored records in the same order as the rows, a page at a time.
    const page = this.#database.prepare(`SELECT listening_event_id AS id, record_json FROM listening_events
      WHERE subject_id = ? AND (occurred_at, listening_event_id) > (?, ?) ORDER BY occurred_at, listening_event_id LIMIT ${READ_PLAYS}`);
    const readPage = () => {
      const { event } = rows[index - 1] ?? {};
      return new Map(page.all(plays.subjectId, event?.occurred_at ?? "", event?.listening_event_id ?? "").map((row) => [row.id, row.record_json]));
    };
    const readEvent = this.#database.prepare("SELECT record_json FROM listening_events WHERE listening_event_id = ?");
    const tracks = new Map();
    const written = ({ event, track, ...extra }, records) => {
      if (!tracks.has(track)) tracks.set(track, JSON.stringify(track));
      const rest = JSON.stringify(extra).slice(1, -1);
      return `{"event":${records.get(event.listening_event_id) ?? readEvent.get(event.listening_event_id).record_json},"track":${tracks.get(track)}${rest && `,${rest}`}}\n`;
    };
    const digests = {};
    let records = new Map();
    for (const through of dates) {
      if (continues && last.digests[through]) {
        digests[through] = last.digests[through];
        continue;
      }
      let text = "";
      while (index < rows.length && rows[index].event.occurred_at <= through) {
        if (!records.has(rows[index].event.listening_event_id)) {
          if (records.size) yield;
          records = readPage();
        }
        text += written(rows[index++], records);
        if (text.length > HASH_CHUNK) { digest.update(text); text = ""; }
      }
      digests[through] = digest.update(text).copy().digest("hex");
    }
    plays.hashed = { evidence, count: index, through: dates.at(-1), started: startedBefore(index), digest, digests };
    plays.changedFrom = Infinity;
    return digests;
  }

  #suggestionsForMatching() {
    return this.#database.prepare(`SELECT suggestion_id, action, provider_track_id, isrc, track_key, release_key, title, artist_credit,
      requested_at FROM moondog_suggestions ORDER BY requested_at, suggestion_id`).all();
  }

  /** Records songs Moondog saved in a playlist, queued or played, from accepted host writes. */
  recordMoondogSuggestions({ entries, includeIds = false } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!Array.isArray(entries) || entries.length > 50) throw new TypeError("Moondog suggestions are invalid");
    const insert = this.#database.prepare(`INSERT INTO moondog_suggestions
      (suggestion_id, service, action, provider_track_id, isrc, track_key, release_key, title, artist_credit, requested_at, mix_slot)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    let recorded = 0;
    const suggestionIds = includeIds === true ? Array(entries.length).fill(null) : null;
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      for (const [index, value] of entries.entries()) {
        const entry = suggestionEntry(value ?? {});
        if (!entry || !/^[a-z][a-z0-9_.]{1,63}$/u.test(entry.action ?? "") || !Number.isFinite(Date.parse(entry.requested_at))) continue;
        const id = randomUUID();
        insert.run(id, entry.service, entry.action, entry.provider_track_id, entry.isrc, entry.track_key, entry.release_key,
          entry.title, entry.artist_credit, new Date(entry.requested_at).toISOString(), entry.mix_slot);
        if (suggestionIds) suggestionIds[index] = id;
        recorded += 1;
      }
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
    this.#ledgerChanges += recorded;
    return suggestionIds ? { recorded, suggestionIds } : { recorded };
  }

  /**
   * Moondog owns each Apple and NetEase queue entry. Spotify reports only the playing song,
   * so an observed play needs an unambiguous matching suggestion accepted before that play.
   */
  recordSuggestionOutcome({ service, suggestionId, providerTrackId = null, title, artists, artistCredit, outcome, heardMs, startedBy, at } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!["completed", "skipped", "partial"].includes(outcome) || !Number.isSafeInteger(heardMs) || heardMs < 0) {
      throw new TypeError("Suggestion outcome is invalid");
    }
    const observedMs = Date.parse(at);
    if (!Number.isFinite(observedMs)) throw new TypeError("Suggestion outcome time is invalid");
    if (service === "apple_music" || service === "netease") {
      const providerId = service === "apple_music" ? /^apple_music:\d{1,20}$/u : /^netease:\S+$/u;
      if (!isUuid(suggestionId) || typeof providerTrackId !== "string" || !providerId.test(providerTrackId)) return { recorded: false };
      const observedAt = new Date(observedMs).toISOString();
      // Two windows can report different stop times for one occurrence. The first observation
      // wins in one SQLite write, including after reopening the history or waiting in a queue.
      const inserted = this.#database.prepare(`INSERT INTO moondog_suggestion_outcomes (suggestion_id, outcome, heard_ms, observed_at)
        SELECT s.suggestion_id, ?, ?, ? FROM moondog_suggestions s
        WHERE s.suggestion_id = ? AND s.service = ? AND s.provider_track_id = ?
          AND (s.action IN (s.service || '.play', s.service || '.queue') OR (s.service = 'apple_music' AND s.action = 'apple_music.queue.up_next'))
          AND s.track_key IS NOT NULL AND s.requested_at <= ?
          AND NOT EXISTS (SELECT 1 FROM moondog_suggestion_outcomes WHERE suggestion_id = s.suggestion_id)`)
        .run(outcome, heardMs, observedAt, suggestionId.toLowerCase(), service, providerTrackId, observedAt);
      return { recorded: inserted.changes === 1 };
    }
    if (service !== "spotify" || suggestionId != null) return { recorded: false };
    const entry = suggestionEntry({ service, action: "lookup", providerTrackId, title, artists, artistCredit, requestedAt: at });
    if (!entry) return { recorded: false };
    const identities = new Set(suggestionIdentities(entry).filter((identity) => !identity.startsWith("release:")));
    const startBound = startedBy == null ? observedMs : Date.parse(startedBy);
    if (!Number.isFinite(startBound) || startBound > observedMs) return { recorded: false };
    // Both clocks are local. A pick accepted while this copy was already playing belongs to a later play.
    const latestStart = Math.min(startBound, observedMs - heardMs);
    const from = new Date(latestStart - SUGGESTION_WINDOW.afterMs).toISOString();
    const to = new Date(latestStart).toISOString();
    const candidates = this.#database.prepare(`SELECT suggestion_id, provider_track_id, isrc, track_key, release_key, title, artist_credit,
      EXISTS (SELECT 1 FROM moondog_suggestion_outcomes o WHERE o.suggestion_id = s.suggestion_id) AS observed
      FROM moondog_suggestions s WHERE requested_at BETWEEN ? AND ? AND service = ? AND action <> ? AND track_key IS NOT NULL
      ORDER BY requested_at DESC, rowid DESC`).all(from, to, service, PLAYLIST_SAVE_ACTION);
    const matches = candidates.filter(suggestion => entry.provider_track_id && suggestion.provider_track_id
      ? entry.provider_track_id === suggestion.provider_track_id
      : suggestionIdentities(suggestion).some(identity => identities.has(identity)));
    const match = matches[0];
    // Spotify supplies no queue-entry ID. Two outstanding copies cannot identify which one was heard.
    if (!match || match.observed || matches.slice(1).some(other => !other.observed)) return { recorded: false };
    const inserted = this.#database.prepare(`INSERT INTO moondog_suggestion_outcomes (suggestion_id, outcome, heard_ms, observed_at)
      SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM moondog_suggestion_outcomes WHERE suggestion_id = ?)`)
      .run(match.suggestion_id, outcome, heardMs, new Date(observedMs).toISOString(), match.suggestion_id);
    return { recorded: inserted.changes === 1, suggestion_id: match.suggestion_id };
  }

  /**
   * Moondog's earlier suggestions of each track, matched as stored plays are: the same provider
   * track, ISRC or song. Adopted means the listener later played it again on their own; outcomes
   * count how the plays Moondog started went.
   */
  moondogSuggestionHistory({ subjectId, tracks } = {}) {
    if (!Array.isArray(tracks)) throw new TypeError("Suggestion history tracks are invalid");
    const suggestions = this.#suggestionsForMatching();
    if (!suggestions.length) return tracks.map(() => null);
    const { adopted } = this.#listeningSnapshot(subjectId);
    const byIdentity = suggestionsByIdentity(suggestions);
    const outcomes = new Map();
    // Older readers could count later replays again or attach an outcome to a playlist save.
    for (const row of this.#database.prepare(`SELECT suggestion_id, outcome FROM moondog_suggestion_outcomes
      JOIN moondog_suggestions USING (suggestion_id) WHERE action <> ? ORDER BY observed_at`).all(PLAYLIST_SAVE_ACTION)) {
      if (!outcomes.has(row.suggestion_id)) outcomes.set(row.suggestion_id, row.outcome);
    }
    return tracks.map((track) => {
      const entry = lookupSuggestion(track);
      const matches = new Set(entry ? suggestionIdentities(entry).flatMap((identity) => byIdentity.get(identity) ?? []) : []);
      if (!matches.size) return null;
      const last = [...matches].reduce((latest, item) => item.requested_at > latest ? item.requested_at : latest, "");
      const heard = { completed: 0, skipped: 0, partial: 0 };
      for (const item of matches) {
        const outcome = outcomes.get(item.suggestion_id);
        if (outcome && (outcome !== "completed" || sameCompletedRecording(entry, item))) heard[outcome] += 1;
      }
      return { times: matches.size, last_suggested_at: last.slice(0, 10),
        adopted: [...matches].some((item) => adopted.has(item.suggestion_id)),
        ...(heard.completed + heard.skipped + heard.partial ? { outcomes: heard } : {}) };
    });
  }

  /** Where each track sits in the listener's own plays (MIX_SLOTS in moondog-suggestions.mjs). */
  listeningMix({ subjectId, tracks } = {}) {
    if (!Array.isArray(tracks)) throw new TypeError("Listening mix tracks are invalid");
    const { familiarity } = this.#listeningSnapshot(subjectId);
    // Outcomes change independently of the taste projection. The underlying SQLite change counters
    // invalidate this small index even when the projection's evidence fingerprint stays the same.
    this.#evidence.completedRecordings ??= suggestionsByIdentity(this.#database.prepare(`SELECT s.provider_track_id, s.isrc,
      s.track_key, s.title, s.artist_credit FROM moondog_suggestion_outcomes o JOIN moondog_suggestions s USING (suggestion_id)
      WHERE o.outcome = 'completed' AND s.track_key IS NOT NULL AND s.action NOT IN (?, 'apple_music.preview')
        AND NOT EXISTS (SELECT 1 FROM moondog_suggestion_outcomes first WHERE first.suggestion_id = o.suggestion_id
          AND first.observed_at < o.observed_at)`).all(PLAYLIST_SAVE_ACTION));
    return tracks.map(track => {
      const entry = this.#evidence.completedRecordings.size ? lookupSuggestion(track) : null;
      const completed = entry && suggestionIdentities(entry).some(identity =>
        this.#evidence.completedRecordings.get(identity)?.some(heard => sameCompletedRecording(entry, heard)));
      return mixSlot(track, familiarity, completed);
    });
  }

  // One projection serves the status, the Avoids, the catalog, the mix, the suggestion history and
  // every size of summary until the listening data changes. Callers copy what they return.
  #sharedProjection(subjectId) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) {
      throw new TypeError("A valid listening profile subject ID is required");
    }
    const subject = subjectId.toLowerCase();
    const version = `${subject}:${this.listeningDataVersion()}`;
    if (this.#projection?.version !== version) {
      // Let the previous one go first, so a long history is not held twice.
      this.#projection = null;
      this.#projection = { version, value: finish(this.#profileProjection(subject)) };
    }
    return this.#projection.value;
  }

  #summary(subjectId, maxItems) {
    return this.#sharedProjection(subjectId).view(maxItems).summary;
  }

  #listeningSnapshot(subjectId) {
    const version = `${subjectId}:${this.listeningDataVersion()}`;
    if (this.#snapshot?.version !== version) {
      const projected = this.#sharedProjection(subjectId);
      this.#snapshot = { version, adopted: projected.adoptedSuggestionIds,
        familiarity: listeningFamiliarity(projected.catalog, projected.summary.listening_behavior.context.reference_date) };
    }
    return this.#snapshot;
  }

  /** Every track the subject has played, with its play count, most played first. */
  listenedTracks({ subjectId } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (typeof subjectId !== "string" || !subjectId.trim()) {
      throw new TypeError("A listening history subject ID is required");
    }
    const trackStatement = this.#database.prepare(
      `SELECT record_json FROM track_refs
      WHERE track_ref_id = ?
      ORDER BY revision DESC
      LIMIT 1`,
    );
    return this.#database
      .prepare(
        `SELECT track_ref_id, COUNT(*) AS play_count
        FROM listening_events
        WHERE subject_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM listening_event_supersessions
            WHERE superseded_event_id = listening_events.listening_event_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM listening_event_mirrors m
            WHERE m.mirror_event_id = listening_events.listening_event_id
          )
        GROUP BY track_ref_id
        ORDER BY play_count DESC, track_ref_id`,
      )
      .all(subjectId.toLowerCase())
      .flatMap((row) => {
        const record = trackStatement.get(row.track_ref_id);
        if (!record) return [];
        const track = JSON.parse(record.record_json);
        const artistCredit = track.artist_credits?.[0]?.name;
        if (typeof track.title !== "string" || typeof artistCredit !== "string") return [];
        return [{
          track_ref_id: row.track_ref_id,
          title: track.title,
          artist_credit: artistCredit,
          release: typeof track.release?.title === "string" && track.release.title.trim()
            ? track.release.title
            : "Unknown release",
          play_count: row.play_count,
          ...(Number.isInteger(track.duration_ms) ? { duration_ms: track.duration_ms } : {}),
        }];
      });
  }

  lyricProfile({ subjectId } = {}) {
    return structuredClone({ ...this.#summary(subjectId, 50), lyric_exclusions: this.#sharedProjection(subjectId).lyricExclusions });
  }

  activeAvoidances({ subjectId } = {}) {
    // Host-side filtering must include corrections outside the bounded display.
    return structuredClone(this.#sharedProjection(subjectId).lyricExclusions);
  }

  profileSummary({ subjectId, maxItems = 10 } = {}) {
    return structuredClone(this.#summary(subjectId, maxItems));
  }

  // The last play the saved reading covers. Its digest shares one pass through the history with the latest play's.
  #readingThrough(subjectId, asked = null) {
    return asked ?? this.#database.prepare(`SELECT json_extract(record_json, '$.coverage.coverage.latest_played_at') AS through
      FROM listener_profile_revisions WHERE subject_id = ? ORDER BY sequence DESC LIMIT 1`).get(subjectId)?.through ?? null;
  }

  /**
   * Reads a long history before anyone asks about it, with a pause after each page of plays, so whatever
   * comes meanwhile is answered between them. Anything written meanwhile ends it, and the next question
   * then reads what is left, as it would have without this.
   */
  async readAhead({ subjectId, signal } = {}) {
    if (!isUuid(subjectId)) throw new TypeError("A valid profile subject is required");
    const subject = subjectId.toLowerCase();
    if (this.#closed) return false;
    const version = this.profileDataVersion();
    const stopped = () => this.#closed || signal?.aborted === true || this.profileDataVersion() !== version;
    const unhurried = async (steps) => {
      for (;;) {
        const { done, value } = steps.next();
        await nextTurn();
        if (stopped()) return null;
        if (done) return value;
      }
    };
    if (this.#plays?.subjectId !== subject) {
      const mark = this.#playsMark();
      if (mark.events.rows > KEPT_PLAYS_LIMIT) return false;
      const plays = await unhurried(this.#readPlays(subject));
      if (!plays) return false;
      if (this.#plays?.subjectId !== subject) this.#plays = { ...plays, mark };
    }
    if (this.#projection?.version !== `${subject}:${this.listeningDataVersion()}`) {
      const value = await unhurried(this.#profileProjection(subject));
      if (!value) return false;
      this.#projection = { version: `${subject}:${this.listeningDataVersion()}`, value };
    }
    const projection = this.#projection.value;
    // Without a saved reading there is nothing to check against the history.
    const through = this.#readingThrough(subject);
    if (!through) return true;
    return Boolean(await unhurried(projection.historyDigests(through)) && await unhurried(this.#storedPlaysDigest(subject)));
  }

  profileCatalog({ subjectId, readingThrough } = {}) {
    const projected = this.#sharedProjection(subjectId);
    const normalizedSubjectId = subjectId.toLowerCase();
    const imports = this.#database.prepare(`SELECT source_format AS format, data_scope AS scope,
      SUM(input_records) AS input_records, MIN(earliest_occurred_at) AS earliest,
      MAX(latest_occurred_at) AS latest
      FROM import_batches WHERE subject_id = ? GROUP BY source_format, data_scope ORDER BY source_format`)
      .all(normalizedSubjectId);
    const stored = this.#database.prepare("SELECT COUNT(*) AS count FROM listening_events WHERE subject_id = ?")
      .get(normalizedSubjectId).count;
    return structuredClone({
      coverage: { ...projected.summary.coverage,
        stored_listening_events: stored,
        superseded_listening_events: stored - projected.summary.coverage.effective_listening_events },
      sources: imports,
      ...(readingThrough !== undefined ? { historyDigests: finish(projected.historyDigests(this.#readingThrough(normalizedSubjectId, readingThrough))) } : {}),
      rankingWindows: projected.rankingWindows,
      context: {
        reference_date: projected.summary.listening_behavior.context.reference_date,
        recent_window_days: projected.summary.listening_behavior.context.recent_window_days,
        incognito_events_excluded: projected.summary.listening_behavior.context.incognito_events_excluded,
        ...(projected.summary.listening_behavior.context.moondog_started_events_excluded
          ? { moondog_started_events_excluded: projected.summary.listening_behavior.context.moondog_started_events_excluded } : {}),
        release_minimum_distinct_tracks: projected.summary.listening_behavior.context.release_minimum_distinct_tracks,
      },
      sections: projected.catalog,
    });
  }

  // What the listener played lately: stored plays on today and the `days` - 1 local days before
  // it, by artist. It reads the clock, not the newest play, so a history that stopped shows as
  // quiet. Whole local days keep the window, and so the model's context, the same all day.
  recentAttention({ subjectId, days = 28, now = Date.now(), limit = 10 } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) throw new TypeError("A valid profile subject is required");
    const today = new Date(now);
    const start = new Date(today);
    start.setDate(start.getDate() - (days - 1));
    start.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setHours(24, 0, 0, 0);
    const range = [subjectId.toLowerCase(), start.toISOString(), tomorrow.toISOString()];
    const effective = `${attentionEvents} AND e.occurred_at >= ? AND e.occurred_at < ?`;
    // Plays Moondog started are not the listener's own attention.
    const suggestions = this.#suggestionsForMatching()
      .filter((suggestion) => Date.parse(suggestion.requested_at) + SUGGESTION_WINDOW.afterMs >= start.getTime());
    const started = suggestions.length === 0 ? [] : markMoondogStartedPlays(this.#database.prepare(`SELECT
      e.listening_event_id, e.record_json AS event_json, t.record_json AS track_json FROM listening_events e
      JOIN track_refs t ON t.track_ref_id = e.track_ref_id AND t.revision = e.track_ref_revision WHERE ${effective}`)
      .all(...range).map((row) => ({ id: row.listening_event_id, event: JSON.parse(row.event_json), track: JSON.parse(row.track_json) })),
    suggestions).rows.filter((row) => row.moondog_suggestion_id).map((row) => row.id);
    const own = `${effective} AND e.listening_event_id NOT IN (SELECT value FROM json_each(?))`;
    const plays = this.#database.prepare(`SELECT COUNT(*) AS plays FROM listening_events e WHERE ${own}`)
      .get(...range, JSON.stringify(started)).plays;
    const artists = this.#database.prepare(`SELECT json_extract(a.value, '$.name') AS name, COUNT(*) AS plays,
      MAX(e.occurred_at) AS last_played_at
      FROM listening_events e
      JOIN track_refs t ON t.track_ref_id = e.track_ref_id AND t.revision = e.track_ref_revision
      JOIN json_each(t.record_json, '$.artist_credits') a
      WHERE ${own} AND name IS NOT NULL
      GROUP BY name ORDER BY plays DESC, last_played_at DESC LIMIT ?`).all(...range, JSON.stringify(started), limit);
    return structuredClone({ from_date: localDate(start), through_date: localDate(today), plays,
      ...(started.length ? { moondog_started_plays: started.length } : {}), top_artists: artists });
  }

  // The listener's own plays a local day at a time, for the window's taste record: every day's plays, the
  // same for the most played artists, and the plays Moondog started, kept apart as recentAttention keeps
  // them. Counts and artist names only. Kept until the stored plays change, since a long history is many rows.
  listeningDays({ subjectId, artists = 8 } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) throw new TypeError("A valid profile subject is required");
    if (!Number.isSafeInteger(artists) || artists < 0 || artists > 20) throw new TypeError("Artist count is invalid");
    const subject = subjectId.toLowerCase();
    const version = `${this.listeningDataVersion() && this.#evidence.plays}:${subject}:${artists}`;
    if (this.#listeningDays?.version === version) return structuredClone(this.#listeningDays.value);
    const suggestions = this.#suggestionsForMatching();
    const since = suggestions.length ? new Date(Date.parse(suggestions[0].requested_at) - SUGGESTION_WINDOW.beforeMs).toISOString() : null;
    // The projection keeps these plays, in time order, so the page that asks for both reads them once.
    const plays = this.#effectivePlays(subject).rows.filter(({ event }) => event.extensions["spotify.incognito_mode"] !== true);
    const first = since ? playPosition(plays, since, "") : plays.length;
    const rows = [...plays.slice(0, first), ...markMoondogStartedPlays(plays.slice(first), suggestions).rows];
    const days = new Map();
    const moondog = new Map();
    const credits = new Map();
    const count = (counts, day) => counts.set(day, (counts.get(day) ?? 0) + 1);
    for (const { event, track, moondog_suggestion_id: started } of rows) {
      const day = localDate(new Date(event.occurred_at));
      if (started) { count(moondog, day); continue; }
      count(days, day);
      for (const { name } of track.artist_credits ?? []) {
        if (typeof name !== "string") continue;
        let credit = credits.get(name);
        if (!credit) credits.set(name, credit = { name, plays: 0, days: new Map() });
        credit.plays += 1;
        count(credit.days, day);
      }
    }
    const listed = [...days];
    const value = !listed.length ? null : { first_day: listed[0][0], last_day: listed.at(-1)[0], days: listed,
      artists: [...credits.values()].sort((left, right) => right.plays - left.plays || (left.name < right.name ? -1 : 1)).slice(0, artists)
        .map((credit) => ({ ...credit, days: [...credit.days] })),
      moondog_days: [...moondog] };
    this.#listeningDays = { version, value };
    return structuredClone(value);
  }

  // Which spans of time the stored plays cover, and where plays may be missing.
  listeningCoverage({ subjectId } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) throw new TypeError("A valid profile subject is required");
    const subject = subjectId.toLowerCase();
    // Reading every play is the slow part, so its counts are kept, and new plays are added to them.
    const version = `${subject}:${this.listeningDataVersion()}`;
    if (this.#coverageSources?.version !== version) {
      this.#coverageSources = { version, sources: this.#readTogether(() => this.#playsBySource(subject)) };
    }
    const { sources } = this.#coverageSources;
    // A history file imported later can fill a span that a sync missed.
    const filled = this.#database.prepare(`SELECT earliest_occurred_at AS earliest, latest_occurred_at AS latest
      FROM import_batches WHERE subject_id = ? AND earliest_occurred_at IS NOT NULL AND latest_occurred_at IS NOT NULL`).all(subject);
    const gaps = this.#database.prepare(`SELECT gap_start AS "from", gap_end AS "to"
      FROM listening_coverage_gaps WHERE subject_id = ? ORDER BY gap_start`).all(subject)
      .flatMap((gap) => filled.reduce((spans, { earliest, latest }) => spans.flatMap((span) =>
        latest <= span.from || earliest >= span.to ? [span] : [
          ...(earliest > span.from ? [{ from: span.from, to: earliest }] : []),
          ...(latest < span.to ? [{ from: latest, to: span.to }] : []),
        ]), [{ ...gap }]));
    const checked = this.#database.prepare("SELECT updated_at FROM source_cursors WHERE source_key = 'spotify.recently_played'").get();
    return structuredClone({
      sources: sources.map(({ kind, ...source }) => ({ source: COVERAGE_SOURCE_LABELS[kind] ?? kind, ...source })),
      gaps: gaps.slice(-10),
      ...(checked ? { recent_plays_checked_at: checked.updated_at } : {}),
    });
  }

  // Every stored play by source. A Music app play that another window also kept is one play.
  #playsBySource(subjectId) {
    const mark = this.#playsMark();
    const kept = this.#coverageCounts;
    const from = kept?.subjectId === subjectId && this.#playsOnlyAdded(kept.mark, mark) ? kept : { sources: new Map(), mark: null };
    const kind = "json_extract(e.record_json, '$.provenance.external_ref.entity_type')";
    const sources = new Map(from.sources);
    for (const row of this.#database.prepare(`SELECT ${kind} AS kind, COUNT(*) AS plays, MIN(e.occurred_at) AS first_played_at,
      MAX(e.occurred_at) AS last_played_at FROM listening_events e WHERE +e.subject_id = ? AND e.rowid > ? GROUP BY kind`)
      .all(subjectId, from.mark?.events.last ?? 0)) {
      const counted = sources.get(row.kind);
      sources.set(row.kind, !counted ? { ...row } : { kind: row.kind, plays: counted.plays + row.plays,
        first_played_at: row.first_played_at < counted.first_played_at ? row.first_played_at : counted.first_played_at,
        last_played_at: row.last_played_at > counted.last_played_at ? row.last_played_at : counted.last_played_at });
    }
    const { repeated } = this.#database.prepare(`SELECT COUNT(*) AS repeated FROM listening_event_mirrors m
      JOIN listening_events e ON e.listening_event_id = m.mirror_event_id
      WHERE m.rowid > ? AND +e.subject_id = ? AND ${kind} = '${MUSIC_APP_PLAY}'`).get(from.mark?.mirrors.last ?? 0, subjectId);
    if (repeated) sources.set(MUSIC_APP_PLAY, { ...sources.get(MUSIC_APP_PLAY), plays: sources.get(MUSIC_APP_PLAY).plays - repeated });
    this.#coverageCounts = { subjectId, mark, sources };
    return [...sources.values()].sort((left, right) => lexicalCompare(left.first_played_at, right.first_played_at) ||
      lexicalCompare(left.kind ?? "", right.kind ?? ""));
  }

  listenerProfileStorage({ subjectId } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) throw new TypeError("A valid profile subject is required");
    return new ListenerProfileStore(this.#database, subjectId.toLowerCase());
  }

  profileDataVersion() {
    if (this.#closed) throw new Error("Listening history store is closed");
    // data_version observes other connections; total_changes observes our own.
    // This is a connection-local cache key, never a persisted evidence digest.
    return `${this.#database.prepare("PRAGMA data_version").get().data_version}:${
      this.#database.prepare("SELECT total_changes() AS changes").get().changes}`;
  }

  // A version of the listening evidence that no suggestions ledger write changes, from this
  // connection or another, such as the other surface's. A new suggestion changes no projection
  // until its plays arrive, so caches of the projection, the Avoids, the status and the build
  // input key on this and are not rebuilt after every queue. This connection's own writes count
  // by total_changes. Another connection's commit moves data_version whatever it wrote, so then
  // the evidence tables themselves say whether the evidence changed.
  listeningDataVersion() {
    if (this.#closed) throw new Error("Listening history store is closed");
    const dataVersion = this.#database.prepare("PRAGMA data_version").get().data_version;
    const ownChanges = this.#database.prepare("SELECT total_changes() AS changes").get().changes - this.#ledgerChanges;
    if (this.#evidence?.dataVersion !== dataVersion || this.#evidence.ownChanges !== ownChanges) {
      this.#evidence = { dataVersion, ownChanges, ...this.#evidenceFingerprints() };
    }
    return this.#evidence.fingerprint;
  }

  #evidenceFingerprints() {
    const digests = [createHash("sha256"), createHash("sha256")];
    const add = (table, row) => {
      digests[0].update(JSON.stringify(row));
      if (!EVIDENCE_WITHOUT_PLAYS.has(table)) digests[1].update(JSON.stringify(row));
    };
    for (const table of APPENDED_EVIDENCE_TABLES) {
      add(table, this.#database.prepare(`SELECT COUNT(*) AS rows, MAX(rowid) AS last FROM ${table}`).get());
    }
    for (const table of UPDATED_EVIDENCE_TABLES) {
      for (const row of this.#database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).iterate()) add(table, row);
    }
    const [fingerprint, plays] = digests.map((digest) => digest.digest("hex"));
    return { fingerprint, plays };
  }

  profileEvidenceRevision({ subjectId } = {}) {
    if (this.#closed) throw new Error("Listening history store is closed");
    if (!isUuid(subjectId)) throw new TypeError("A valid profile subject is required");
    const digest = this.#readTogether(() => finish(this.#storedPlaysDigest(subjectId.toLowerCase())));
    // Build artifacts never feed back into source evidence. Hash locally; raw
    // events, source identifiers and private import metadata do not go to Pi.
    const queries = [
      "SELECT record_json FROM spotify_profile_evidence WHERE subject_id = ? ORDER BY profile_evidence_id",
      "SELECT record_json FROM taste_events WHERE subject_id = ? ORDER BY taste_event_id",
      "SELECT * FROM import_batches WHERE subject_id = ? ORDER BY import_batch_id",
      "SELECT * FROM profile_import_batches WHERE subject_id = ? ORDER BY profile_import_id",
      `SELECT t.record_json FROM track_refs t WHERE EXISTS (SELECT 1 FROM listening_events e
        WHERE e.subject_id = ? AND e.track_ref_id = t.track_ref_id AND e.track_ref_revision = t.revision)
        ORDER BY t.track_ref_id, t.revision`,
    ];
    for (const query of queries) {
      digest.update(query).update("\0");
      for (const row of this.#database.prepare(query).iterate(subjectId.toLowerCase())) {
        digest.update(JSON.stringify(row)).update("\0");
      }
    }
    // Moondog's suggestions decide which plays count as the listener's own. A play can match a
    // suggestion made up to SUGGESTION_WINDOW.beforeMs after it, for clock skew; one made later
    // than that after the latest stored play matches nothing yet, so it leaves the reading current.
    const latest = this.#database.prepare("SELECT MAX(occurred_at) AS latest FROM listening_events WHERE subject_id = ?")
      .get(subjectId.toLowerCase()).latest;
    const latestMs = Date.parse(latest ?? "");
    const suggestions = Number.isFinite(latestMs) ? this.#database.prepare(`SELECT suggestion_id, provider_track_id, isrc, track_key,
      release_key, title, artist_credit, requested_at FROM moondog_suggestions WHERE requested_at <= ? AND action <> ? ORDER BY suggestion_id`)
      .all(new Date(latestMs + SUGGESTION_WINDOW.beforeMs).toISOString(), PLAYLIST_SAVE_ACTION) : [];
    if (suggestions.length) digest.update("moondog_suggestions\0").update(JSON.stringify(suggestions));
    return digest.digest("hex");
  }

  // The first part of the revision: every stored play in ID order. It is most of the work and a new
  // play's ID can fall anywhere, so points along the way are kept and the hash goes on from the
  // last one before it. The text hashed is what every saved reading's digest was made from.
  * #storedPlaysDigest(subjectId) {
    const mark = this.#playsMark();
    const kept = this.#storedPlays;
    let points = [];
    if (kept?.subjectId === subjectId && this.#playsOnlyAdded(kept.mark, mark)) {
      const { first } = this.#database.prepare("SELECT MIN(listening_event_id) AS first FROM listening_events WHERE rowid > ? AND +subject_id = ?")
        .get(kept.mark.events.last ?? 0, subjectId);
      points = first === null ? kept.points : kept.points.filter((point) => point.id < first);
    }
    const digest = points.at(-1)?.digest.copy() ??
      createHash("sha256").update("SELECT record_json FROM listening_events WHERE subject_id = ? ORDER BY listening_event_id").update("\0");
    // The unary plus has SQLite walk the ID index instead of sorting every record. Its text is what
    // JSON.stringify({ record_json }) and a zero byte write, joined there to save a call for each row.
    // Node 22.19 reads a text only up to its first zero byte, so a line break, which JSON never
    // holds unescaped, stands in for it until here.
    const next = this.#database.prepare(`SELECT COUNT(*) AS rows, MAX(id) AS id, group_concat(written, '') AS text FROM (
      SELECT listening_event_id AS id, '{"record_json":' || json_quote(record_json) || '}' || char(10) AS written FROM listening_events
      WHERE +subject_id = ? AND listening_event_id > ? ORDER BY listening_event_id LIMIT ${HASHED_PLAYS})`);
    for (;;) {
      const { rows, id, text } = next.get(subjectId, points.at(-1)?.id ?? "");
      if (!rows) break;
      digest.update(text.replaceAll("\n", "\0"));
      points = [...points, { id, digest: digest.copy() }];
      yield;
    }
    this.#storedPlays = { subjectId, mark, points };
    return digest;
  }

  // Resolve a history selection in its original listener scope. Older plans retained its
  // track reference and primary artist, which by itself cannot identify a featured artist.
  historyTrackArtists({ subjectId, trackRefId } = {}) {
    if (!isUuid(subjectId) || !isUuid(trackRefId)) return null;
    const row = this.#database.prepare(`SELECT t.record_json AS track, json_extract(e.record_json, '$.provenance.external_ref.system') AS source
      FROM listening_events e JOIN track_refs t ON t.track_ref_id = e.track_ref_id AND t.revision = e.track_ref_revision
      WHERE e.subject_id = ? AND e.track_ref_id = ? ORDER BY e.track_ref_revision DESC, e.rowid LIMIT 1`)
      .get(subjectId.toLowerCase(), trackRefId.toLowerCase());
    return row ? historyAvoidArtists(JSON.parse(row.track), row.source) : null;
  }

  rediscoveryCandidates({ subjectId, limit = 6 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 12) {
      throw new TypeError("Listening rediscovery limit is invalid");
    }
    const summary = this.#summary(subjectId, limit);
    const candidates = summary.listening_behavior.rediscovery_tracks ?? [];
    const trackStatement = this.#database.prepare(
      `SELECT record_json FROM track_refs
      WHERE track_ref_id = ?
      ORDER BY revision DESC
      LIMIT 1`,
    );
    const tracks = candidates.map((candidate) => {
      const row = trackStatement.get(candidate.track_ref_id);
      if (!row) {
        throw new Error("A rediscovery track is missing from the trusted store");
      }
      const track = JSON.parse(row.record_json);
      const artistCredit = track.artist_credits?.[0]?.name;
      if (
        typeof track.title !== "string" ||
        typeof artistCredit !== "string" ||
        track.track_ref_id !== candidate.track_ref_id
      ) {
        throw new Error("A trusted rediscovery track is invalid");
      }
      return {
        track_ref_id: candidate.track_ref_id,
        title: track.title,
        artist_credit: artistCredit,
        release:
          typeof track.release?.title === "string" && track.release.title.trim()
            ? track.release.title
            : "Unknown release",
        candidate_scope: "private_history",
        identity_status:
          track.identity_status === "resolved" ? "resolved" : "provisional",
        labels: { genres: [] },
        observation_summary: {
          preference_signals: [],
          familiarity: {
            level:
              candidate.play_count >= 20
                ? "high"
                : candidate.play_count >= 5
                  ? "medium"
                  : "low",
            basis: "effective_listening_history",
            play_count: candidate.play_count,
          },
        },
        rediscovery: {
          listening_minutes: candidate.listening_minutes,
          engaged_play_count: candidate.engaged_play_count,
          explicit_skips: candidate.explicit_skips,
          first_played_at: candidate.first_played_at,
          last_played_at: candidate.last_played_at,
          quiet_days: candidate.quiet_days,
          rediscovery_signal: candidate.rediscovery_signal,
          peak_year: candidate.peak_year,
          peak_year_play_count: candidate.peak_year_play_count,
          peak_year_listening_minutes:
            candidate.peak_year_listening_minutes,
          evidence_id: candidate.evidence_id,
        },
        ...(Number.isInteger(track.duration_ms)
          ? { duration_ms: track.duration_ms }
          : {}),
        ...(Array.isArray(track.external_refs)
          ? { external_refs: structuredClone(track.external_refs) }
          : {}),
      };
    });
    return {
      reference_date: summary.listening_behavior.context.reference_date,
      quiet_days: summary.listening_behavior.context.rediscovery_quiet_days,
      minimum_plays:
        summary.listening_behavior.context.rediscovery_minimum_plays,
      minimum_engaged_plays:
        summary.listening_behavior.context.rediscovery_minimum_engaged_plays,
      minimum_listening_minutes:
        summary.listening_behavior.context
          .rediscovery_minimum_listening_minutes,
      tracks,
    };
  }

  historicalReturnCandidates({ subjectId, limit = 6 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 12) {
      throw new TypeError("Listening historical-return limit is invalid");
    }
    const summary = this.#summary(subjectId, limit);
    const candidates =
      summary.listening_behavior.historical_return_tracks ?? [];
    const trackStatement = this.#database.prepare(
      `SELECT record_json FROM track_refs
      WHERE track_ref_id = ?
      ORDER BY revision DESC
      LIMIT 1`,
    );
    const tracks = candidates.map((candidate) => {
      const row = trackStatement.get(candidate.track_ref_id);
      if (!row) {
        throw new Error(
          "A historical-return track is missing from the trusted store",
        );
      }
      const track = JSON.parse(row.record_json);
      const artistCredit = track.artist_credits?.[0]?.name;
      if (
        typeof track.title !== "string" ||
        typeof artistCredit !== "string" ||
        track.track_ref_id !== candidate.track_ref_id
      ) {
        throw new Error("A trusted historical-return track is invalid");
      }
      return {
        track_ref_id: candidate.track_ref_id,
        title: track.title,
        artist_credit: artistCredit,
        release:
          typeof track.release?.title === "string" && track.release.title.trim()
            ? track.release.title
            : "Unknown release",
        candidate_scope: "private_history",
        identity_status:
          track.identity_status === "resolved" ? "resolved" : "provisional",
        labels: { genres: [] },
        observation_summary: {
          preference_signals: [],
          familiarity: {
            level:
              candidate.play_count >= 20
                ? "high"
                : candidate.play_count >= 5
                  ? "medium"
                  : "low",
            basis: "effective_listening_history",
            play_count: candidate.play_count,
          },
        },
        historical_return: {
          listening_minutes: candidate.listening_minutes,
          engaged_play_count: candidate.engaged_play_count,
          explicit_skips: candidate.explicit_skips,
          first_played_at: candidate.first_played_at,
          last_played_at: candidate.last_played_at,
          return_count: candidate.return_count,
          longest_gap_days: candidate.longest_gap_days,
          latest_return_at: candidate.latest_return_at,
          latest_return_gap_days: candidate.latest_return_gap_days,
          historical_return_signal: candidate.historical_return_signal,
          evidence_id: candidate.evidence_id,
        },
        ...(Number.isInteger(track.duration_ms)
          ? { duration_ms: track.duration_ms }
          : {}),
        ...(Array.isArray(track.external_refs)
          ? { external_refs: structuredClone(track.external_refs) }
          : {}),
      };
    });
    return {
      reference_date: summary.listening_behavior.context.reference_date,
      minimum_gap_days:
        summary.listening_behavior.context
          .historical_return_minimum_gap_days,
      minimum_plays:
        summary.listening_behavior.context.historical_return_minimum_plays,
      minimum_engaged_plays:
        summary.listening_behavior.context
          .historical_return_minimum_engaged_plays,
      minimum_listening_minutes:
        summary.listening_behavior.context
          .historical_return_minimum_listening_minutes,
      tracks,
    };
  }

  backToBackCandidates({ subjectId, limit = 6 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 12) {
      throw new TypeError("Listening back-to-back limit is invalid");
    }
    const summary = this.#summary(subjectId, limit);
    const candidates = summary.listening_behavior.back_to_back_tracks ?? [];
    const trackStatement = this.#database.prepare(
      `SELECT record_json FROM track_refs
      WHERE track_ref_id = ?
      ORDER BY revision DESC
      LIMIT 1`,
    );
    const tracks = candidates.map((candidate) => {
      const row = trackStatement.get(candidate.track_ref_id);
      if (!row) {
        throw new Error("A back-to-back track is missing from the trusted store");
      }
      const track = JSON.parse(row.record_json);
      const artistCredit = track.artist_credits?.[0]?.name;
      if (
        typeof track.title !== "string" ||
        typeof artistCredit !== "string" ||
        track.track_ref_id !== candidate.track_ref_id
      ) {
        throw new Error("A trusted back-to-back track is invalid");
      }
      return {
        track_ref_id: candidate.track_ref_id,
        title: track.title,
        artist_credit: artistCredit,
        release:
          typeof track.release?.title === "string" && track.release.title.trim()
            ? track.release.title
            : "Unknown release",
        candidate_scope: "private_history",
        identity_status:
          track.identity_status === "resolved" ? "resolved" : "provisional",
        labels: { genres: [] },
        observation_summary: {
          preference_signals: [],
          familiarity: {
            level:
              candidate.play_count >= 20
                ? "high"
                : candidate.play_count >= 5
                  ? "medium"
                  : "low",
            basis: "effective_listening_history",
            play_count: candidate.play_count,
          },
        },
        back_to_back: {
          engaged_play_count: candidate.engaged_play_count,
          explicit_skips: candidate.explicit_skips,
          burst_count: candidate.burst_count,
          maximum_consecutive_plays: candidate.maximum_consecutive_plays,
          plays_in_bursts: candidate.plays_in_bursts,
          listening_minutes_in_bursts:
            candidate.listening_minutes_in_bursts,
          latest_burst_at: candidate.latest_burst_at,
          sequence_signal: candidate.sequence_signal,
          evidence_id: candidate.evidence_id,
        },
        ...(Number.isInteger(track.duration_ms)
          ? { duration_ms: track.duration_ms }
          : {}),
        ...(Array.isArray(track.external_refs)
          ? { external_refs: structuredClone(track.external_refs) }
          : {}),
      };
    });
    return {
      reference_date: summary.listening_behavior.context.reference_date,
      minimum_consecutive_plays:
        summary.listening_behavior.context
          .back_to_back_minimum_consecutive_plays,
      minimum_played_seconds:
        summary.listening_behavior.context
          .back_to_back_minimum_played_seconds,
      maximum_gap_minutes:
        summary.listening_behavior.context
          .back_to_back_maximum_gap_minutes,
      tracks,
    };
  }

  timeCapsuleCandidates({ subjectId, limit = 6 } = {}) {
    if (!Number.isInteger(limit) || limit < 2 || limit > 12) {
      throw new TypeError("Listening time capsule limit is invalid");
    }
    const summary = this.#summary(subjectId, limit);
    const candidates = summary.listening_behavior.time_capsule_tracks ?? [];
    const trackStatement = this.#database.prepare(
      `SELECT record_json FROM track_refs
      WHERE track_ref_id = ?
      ORDER BY revision DESC
      LIMIT 1`,
    );
    const tracks = candidates.map((candidate) => {
      const row = trackStatement.get(candidate.track_ref_id);
      if (!row) {
        throw new Error("A time capsule track is missing from the trusted store");
      }
      const track = JSON.parse(row.record_json);
      const artistCredit = track.artist_credits?.[0]?.name;
      if (
        typeof track.title !== "string" ||
        typeof artistCredit !== "string" ||
        track.track_ref_id !== candidate.track_ref_id
      ) {
        throw new Error("A trusted time capsule track is invalid");
      }
      return {
        track_ref_id: candidate.track_ref_id,
        title: track.title,
        artist_credit: artistCredit,
        release:
          typeof track.release?.title === "string" && track.release.title.trim()
            ? track.release.title
            : "Unknown release",
        candidate_scope: "private_history",
        identity_status:
          track.identity_status === "resolved" ? "resolved" : "provisional",
        labels: { genres: [] },
        observation_summary: {
          preference_signals: [],
          familiarity: {
            level:
              candidate.lifetime_play_count >= 20
                ? "high"
                : candidate.lifetime_play_count >= 5
                  ? "medium"
                  : "low",
            basis: "effective_listening_history",
            play_count: candidate.lifetime_play_count,
          },
        },
        time_capsule: {
          year: candidate.capsule_year,
          year_play_count: candidate.year_play_count,
          year_engaged_play_count: candidate.year_engaged_play_count,
          year_listening_minutes: candidate.year_listening_minutes,
          year_explicit_skips: candidate.year_explicit_skips,
          lifetime_listening_minutes: candidate.lifetime_listening_minutes,
          representative_signal: candidate.representative_signal,
          evidence_id: candidate.evidence_id,
        },
        ...(Number.isInteger(track.duration_ms)
          ? { duration_ms: track.duration_ms }
          : {}),
        ...(Array.isArray(track.external_refs)
          ? { external_refs: structuredClone(track.external_refs) }
          : {}),
      };
    });
    const years = tracks.map((track) => track.time_capsule.year);
    return {
      reference_date: summary.listening_behavior.context.reference_date,
      history_start_year:
        summary.listening_behavior.history_arc[0]?.year ?? null,
      history_end_year:
        summary.listening_behavior.history_arc.at(-1)?.year ?? null,
      minimum_years:
        summary.listening_behavior.context.time_capsule_minimum_years,
      minimum_engaged_plays:
        summary.listening_behavior.context
          .time_capsule_minimum_engaged_plays,
      minimum_listening_minutes:
        summary.listening_behavior.context
          .time_capsule_minimum_listening_minutes,
      represented_years: years,
      tracks,
    };
  }

  explainProfileEvidence({ subjectId, evidenceId } = {}) {
    if (!isUuid(evidenceId)) {
      throw new TypeError("Listening profile evidence ID is invalid");
    }
    const projected = this.#sharedProjection(subjectId);
    const id = evidenceId.toLowerCase();
    const value = projected.explanations.get(id) ?? projected.view(50).capsuleExplanations.get(id);
    return value ? structuredClone(value) : null;
  }

  status() {
    if (this.#closed) return { state: "closed" };
    return {
      state: "ready",
      track_refs: this.#database
        .prepare("SELECT COUNT(*) AS count FROM track_refs")
        .get().count,
      listening_events: this.#database
        .prepare("SELECT COUNT(*) AS count FROM listening_events")
        .get().count,
      effective_listening_events: this.#database
        .prepare(
          `SELECT COUNT(*) AS count FROM listening_events
          WHERE NOT EXISTS (
            SELECT 1 FROM listening_event_supersessions
            WHERE superseded_event_id = listening_events.listening_event_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM listening_event_mirrors m
            WHERE m.mirror_event_id = listening_events.listening_event_id
          )`,
        )
        .get().count,
      superseded_listening_events: this.#database
        .prepare("SELECT COUNT(*) AS count FROM listening_event_supersessions")
        .get().count,
      sources: this.#database
        .prepare("SELECT COUNT(*) AS count FROM source_cursors")
        .get().count,
      import_batches: this.#database
        .prepare("SELECT COUNT(*) AS count FROM import_batches")
        .get().count,
      profile_import_batches: this.#database
        .prepare("SELECT COUNT(*) AS count FROM profile_import_batches")
        .get().count,
      profile_evidence: this.#database
        .prepare("SELECT COUNT(*) AS count FROM spotify_profile_evidence")
        .get().count,
      taste_assertions: this.#database
        .prepare(
          "SELECT COUNT(*) AS count FROM taste_events WHERE operation = 'assert'",
        )
        .get().count,
      active_taste_assertions: this.#database
        .prepare(
          `SELECT COUNT(*) AS count FROM taste_events a
          WHERE a.operation = 'assert'
            AND NOT EXISTS (
              SELECT 1 FROM taste_events r
              WHERE r.retracts_taste_event_id = a.taste_event_id
            )
            AND NOT EXISTS (
              SELECT 1 FROM taste_events s
              WHERE s.supersedes_taste_event_id = a.taste_event_id
            )`,
        )
        .get().count,
    };
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#database.close();
  }
}

let databaseConstructorPromise;

function databaseConstructor() {
  databaseConstructorPromise ??= import("node:sqlite").then(
    ({ DatabaseSync }) => DatabaseSync,
  );
  return databaseConstructorPromise;
}

// Older versions kept one cumulative row per archive. They did not record which
// confirmation caused a reconciliation, or when unchanged repeats happened.
function recordEarlierImportReceipts(database, batchId) {
  const parameters = batchId ? [batchId] : [];
  const missing = `${batchId ? "b.import_batch_id = ? AND " : ""}NOT EXISTS (
    SELECT 1 FROM listening_import_receipts r WHERE r.import_batch_id = b.import_batch_id)`;
  if (!database.prepare(`SELECT 1 FROM import_batches b WHERE ${missing} LIMIT 1`).get(...parameters)) return;
  database.prepare(`INSERT INTO listening_import_receipts (
      subject_id, source_key, source_format, data_scope, import_batch_id, imported_at, earliest_occurred_at, latest_occurred_at,
      input_records, inserted_events, duplicate_events, input_profile_evidence, inserted_profile_evidence, captured_at,
      events_with_played_ms
    ) SELECT b.subject_id, b.source_key, b.source_format, b.data_scope, b.import_batch_id, b.imported_at,
      b.earliest_occurred_at, b.latest_occurred_at,
      b.input_records, b.inserted_events, b.duplicate_events, p.input_records, p.inserted_evidence,
      (SELECT e.captured_at FROM spotify_profile_evidence e WHERE e.profile_import_id = p.profile_import_id LIMIT 1),
      CASE WHEN b.input_records = 0 THEN 0 END
    FROM import_batches b LEFT JOIN profile_import_batches p
      ON p.subject_id = b.subject_id AND p.archive_sha256 = b.archive_sha256 AND p.archive_size_bytes = b.archive_size_bytes
        AND p.source_key = CASE b.source_key WHEN 'spotify.account_data.streaming_history'
          THEN 'spotify.account_data.music_profile' ELSE b.source_key END
    WHERE ${missing} ORDER BY b.imported_at, b.rowid`).run(...parameters);
}

function listeningSchemaVersion(database) {
  const currentVersion = database.prepare("PRAGMA user_version").get()
    .user_version;
  if (
    !Number.isInteger(currentVersion) ||
    currentVersion < 0 ||
    currentVersion > LISTENING_HISTORY_SCHEMA_VERSION
  ) {
    throw new Error("Listening history database schema is incompatible");
  }
  return currentVersion;
}

async function initializeListeningHistoryDatabase(
  database,
  { journalMode, filePath = null },
) {
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec(`PRAGMA journal_mode = ${journalMode}`);
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("PRAGMA trusted_schema = OFF");
  const currentVersion = listeningSchemaVersion(database);
  const recordsGaps = database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'listening_coverage_gaps'",
  ).get();
  database.exec(schema);
  if (!recordsGaps) recordEarlierRecentSyncGaps(database);
  repairEarlierMirrors(database);
  recordEarlierImportReceipts(database);
  if (currentVersion < LISTENING_HISTORY_SCHEMA_VERSION) {
    database.exec(
      `PRAGMA user_version = ${LISTENING_HISTORY_SCHEMA_VERSION}`,
    );
  }
  if (filePath && process.platform !== "win32") {
    await chmod(filePath, 0o600);
  }
}

export async function openEphemeralListeningHistoryStore() {
  const DatabaseSync = await databaseConstructor();
  const database = new DatabaseSync(":memory:");
  try {
    await initializeListeningHistoryDatabase(database, {
      journalMode: "MEMORY",
    });
    return new ListeningHistoryStore(database);
  } catch (error) {
    database.close();
    throw error;
  }
}

function listeningDatabasePath({ databasePath = defaultListeningHistoryPath, environment = process.env } = {}) {
  return path.resolve(databasePath === defaultListeningHistoryPath ? resolveListeningHistoryPath(environment) : databasePath);
}


// Compare in a disposable SQLite database using the same writes as a confirmed import.
// The limits apply only to previews. An oversized archive can still be saved normally.
const comparisonRowLimit = 100_000;
const comparisonLookupLimit = 100_000;
const comparisonPageLimit = 32_768; // 128 MiB with the private database's 4 KiB pages
const comparisonPairLimit = 150_000;
const comparisonTables = [
  "import_batches", "profile_import_batches", "source_cursors", "listening_history_repairs",
  "listening_events", "listening_event_reconciliation_candidates", "listening_event_supersessions", "listening_event_mirrors",
];

function comparisonLimit() {
  return Object.assign(new Error("Listening comparison exceeds the preview limit"), { code: "comparison_limit" });
}

function effectiveComparisonEvents(schemaName, tables) {
  const conditions = ["e.subject_id = ?"];
  if (tables.has("listening_event_supersessions")) {
    conditions.push(`NOT EXISTS (SELECT 1 FROM ${schemaName}.listening_event_supersessions s WHERE s.superseded_event_id = e.listening_event_id)`);
  }
  if (tables.has("listening_event_mirrors")) {
    conditions.push(`NOT EXISTS (SELECT 1 FROM ${schemaName}.listening_event_mirrors m WHERE m.mirror_event_id = e.listening_event_id)`);
  }
  return `FROM ${schemaName}.listening_events e WHERE ${conditions.join(" AND ")}`;
}

function effectiveBounds(database, schemaName, tables, subjectId) {
  if (!tables.has("listening_events")) return { earliest: null, latest: null };
  const select = `SELECT e.occurred_at ${effectiveComparisonEvents(schemaName, tables)} ORDER BY e.occurred_at`;
  return {
    earliest: database.prepare(`${select} ASC LIMIT 1`).get(subjectId)?.occurred_at ?? null,
    latest: database.prepare(`${select} DESC LIMIT 1`).get(subjectId)?.occurred_at ?? null,
  };
}

function savedArchiveCoverage(database, schemaName, tables, bundle) {
  if (!bundle) return { alreadyImported: null, firstImportedAt: null, archiveCoverage: null };
  const batch = bundle.import_batch;
  const previous = tables.has("import_batches") && database.prepare(
    `SELECT * FROM ${schemaName}.import_batches WHERE import_batch_id = ? AND subject_id = ? AND source_key = ? AND archive_sha256 = ?`,
  ).get(batch.import_batch_id, batch.subject_id, bundle.source_key, batch.archive_sha256);
  if (!previous) return { alreadyImported: false, firstImportedAt: null, archiveCoverage: "none" };
  const covers = (old, incoming) => {
    if (old?.source_format !== incoming.source_format || old.archive_size_bytes !== incoming.archive_size_bytes ||
      old.input_records < incoming.input_records) return false;
    const savedMembers = new Set(JSON.parse(old.member_names_json));
    return incoming.member_names.every(name => savedMembers.has(name));
  };
  const profile = bundle.profile_import;
  const previousProfile = profile && tables.has("profile_import_batches") && database.prepare(
    `SELECT * FROM ${schemaName}.profile_import_batches WHERE profile_import_id = ? AND subject_id = ? AND source_key = ? AND archive_sha256 = ?`,
  ).get(profile.profile_import_id, profile.subject_id, profile.source_key, profile.archive_sha256);
  return {
    alreadyImported: true,
    firstImportedAt: previous.imported_at,
    archiveCoverage: covers(previous, batch) && (!profile || covers(previousProfile, profile)) ? "complete" : "partial",
  };
}

function existingSourceRecords(database, schemaName, tables, events, subjectId) {
  if (!events.length || !tables.has("listening_events")) return 0;
  const from = `FROM ${schemaName}.listening_events WHERE subject_id = ?`;
  if (!database.prepare(`SELECT 1 ${from} LIMIT 1`).get(subjectId)) return 0;
  if (events.length > comparisonLookupLimit) return null;
  // Both identities are unique. Keep these as direct indexed lookups even
  // when SQLite's statistics favor an index over the listener's entire span.
  const byId = database.prepare(`SELECT subject_id FROM ${schemaName}.listening_events WHERE listening_event_id = ?`);
  const byKey = database.prepare(`SELECT subject_id FROM ${schemaName}.listening_events WHERE deduplication_key = ?`);
  let count = 0;
  for (const event of events) {
    if (byId.get(event.listening_event_id)?.subject_id === subjectId || byKey.get(event.deduplication_key)?.subject_id === subjectId) count += 1;
  }
  return count;
}

function copyImportState(database, tables, bundles, rowsLeft) {
  // These tables contain the prior candidates and one-to-one links the writer can
  // resolve even when its input arrived through a different client or archive.
  const copy = comparisonTables.filter(table => tables.has(table));
  for (const table of copy) {
    const { count } = database.prepare(`SELECT count(*) AS count FROM (SELECT 1 FROM saved.${table} LIMIT ?)`).get(rowsLeft + 1);
    rowsLeft -= count;
    if (rowsLeft < 0) throw comparisonLimit();
  }
  // A saved collection can contain many tracks without a play. Only records
  // referenced by saved events or the incoming bundles can affect this import.
  if (tables.has("track_refs")) {
    if (tables.has("listening_events")) database.exec(`INSERT INTO main.track_refs
      SELECT t.* FROM (SELECT DISTINCT track_ref_id, track_ref_revision FROM saved.listening_events) e
      JOIN saved.track_refs t ON t.track_ref_id = e.track_ref_id AND t.revision = e.track_ref_revision`);
    const copyTrack = database.prepare("INSERT OR IGNORE INTO main.track_refs SELECT * FROM saved.track_refs WHERE track_ref_id = ? AND revision = ?");
    for (const bundle of bundles) {
      for (const track of bundle.track_refs) copyTrack.run(track.track_ref_id, track.revision);
    }
  }
  for (const table of copy) database.exec(`INSERT INTO main.${table} SELECT * FROM saved.${table}`);
  // Other stored profile observations cannot collide with the two unique keys
  // used by an incoming observation. The comparison does not need their content.
  if (tables.has("spotify_profile_evidence")) {
    const copyEvidence = database.prepare(`INSERT OR IGNORE INTO main.spotify_profile_evidence SELECT * FROM saved.spotify_profile_evidence
      WHERE profile_evidence_id = ? OR (profile_import_id = ? AND evidence_key = ?)`);
    for (const bundle of bundles) {
      for (const record of bundle.profile_evidence ?? []) {
        copyEvidence.run(record.profile_evidence_id, bundle.profile_import.profile_import_id, record.evidence_key);
      }
    }
  }
}

async function comparePreparedListening({ bundle, libraryBundle, subjectId, quick = false }, options) {
  let database;
  let facts;
  try {
    if (!isUuid(subjectId)) throw new Error("Invalid local music subject");
    subjectId = subjectId.toLowerCase();
    const filePath = listeningDatabasePath(options);
    const exists = await stat(filePath).then(() => true, error => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    const DatabaseSync = await databaseConstructor();
    database = new DatabaseSync(":memory:");
    database.exec(`PRAGMA temp_store = MEMORY; PRAGMA page_size = 4096; PRAGMA max_page_count = ${comparisonPageLimit}`);
    database.exec(schema);
    const source = exists ? "saved" : "main";
    if (exists) {
      const url = pathToFileURL(filePath);
      url.searchParams.set("mode", "ro");
      database.prepare("ATTACH DATABASE ? AS saved").run(url.href);
    }
    database.exec("BEGIN");
    const version = database.prepare(`PRAGMA ${source}.user_version`).get().user_version;
    if (version > LISTENING_HISTORY_SCHEMA_VERSION) throw new Error("Incompatible listening schema");
    const tables = new Set(database.prepare(`SELECT name FROM ${source}.sqlite_schema WHERE type = 'table'`).all().map(row => row.name));
    resolveLocalMusicSubject(database, { preferredSubjectId: subjectId, availableTables: tables, schemaName: source });
    facts = {
      before: effectiveBounds(database, source, tables, subjectId),
      ...savedArchiveCoverage(database, source, tables, quick ? null : bundle),
      sourceRecordsAlreadyStored: existingSourceRecords(database, source, tables, bundle.listening_events, subjectId),
    };
    const bundles = libraryBundle ? [bundle, libraryBundle] : [bundle];
    let rowsLeft = comparisonRowLimit;
    for (const part of bundles) {
      rowsLeft -= part.listening_events.length + part.track_refs.length +
        (part.profile_evidence?.length ?? 0) + (part.reconciliation_candidates?.length ?? 0);
    }
    if (rowsLeft < 0) throw comparisonLimit();
    if (exists) copyImportState(database, tables, bundles, rowsLeft);
    database.exec("COMMIT");
    if (exists) database.exec("DETACH DATABASE saved");
    const privateTables = new Set(comparisonTables);
    const listeningDays = database.prepare(`SELECT DISTINCT substr(e.occurred_at, 1, 10) AS day ${effectiveComparisonEvents("main", privateTables)}`);
    const priorDays = new Set(listeningDays.all(subjectId).map(row => row.day));
    // A legacy database can still need the same one-shot repair as the normal
    // writer. Apply it only to the snapshot before predicting its receipt.
    repairEarlierMirrors(database, comparisonPairLimit);
    const store = new ListeningHistoryStore(database, { maxMirrorPairs: comparisonPairLimit });
    const receipt = quick
      ? store.ingestSpotifyQuick({ recentBundle: bundle, libraryBundle, subjectId })
      : store.ingestImport(bundle);
    return {
      state: "exact", ...facts,
      after: effectiveBounds(database, "main", privateTables, subjectId),
      newListeningDays: listeningDays.all(subjectId).filter(row => !priorDays.has(row.day)).length,
      insertedEvents: receipt.inserted_events,
      duplicateEvents: receipt.duplicate_events,
      ...(receipt.upgraded_recording_events ? { upgradedRecordingEvents: receipt.upgraded_recording_events } : {}),
      supersededEvents: receipt.superseded_events ?? 0,
      mirroredEvents: receipt.mirrored_events ?? 0,
      effectiveEventDelta: receipt.effective_event_delta,
      insertedProfileEvidence: receipt.inserted_profile_evidence ?? 0,
    };
  } catch (error) {
    const reason = error.code === "comparison_limit" || error.errcode === 13 ? "comparison_limit" : "comparison_unavailable";
    return facts ? { state: "partial", reason, ...facts } : { state: "unavailable", reason };
  } finally {
    database?.close();
  }
}

/** Compare the prepared archive with one snapshot of the saved listener, before confirmation. */
export function compareListeningImport(bundle, options = {}) {
  return comparePreparedListening({ bundle, subjectId: bundle?.import_batch?.subject_id }, options);
}

/** A rolling Spotify read has no prior archive date or immutable file identity. */
export function compareSpotifyQuickImport({ bundle, libraryBundle, subjectId } = {}, options = {}) {
  return comparePreparedListening({ bundle, libraryBundle, subjectId, quick: true }, options);
}

export async function readListeningImportSubject({ preferredSubjectId, ...options } = {}) {
  const filePath = listeningDatabasePath(options);
  try {
    await stat(filePath);
  } catch (error) {
    if (error.code === "ENOENT") return resolveLocalMusicSubject(null, { preferredSubjectId });
    throw error;
  }
  const DatabaseSync = await databaseConstructor();
  const database = new DatabaseSync(filePath, { readOnly: true });
  try {
    // Use normal SQLite locking so a commit in a live WAL is visible.
    database.exec("PRAGMA trusted_schema = OFF; BEGIN");
    listeningSchemaVersion(database);
    const availableTables = new Set(database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name));
    return resolveLocalMusicSubject(database, { preferredSubjectId, availableTables });
  } finally {
    database.close();
  }
}

export async function openListeningHistoryStore(options = {}) {
  const resolvedPath = listeningDatabasePath(options);
  const parent = path.dirname(resolvedPath);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(parent, 0o700);

  const DatabaseSync = await databaseConstructor();
  const database = new DatabaseSync(resolvedPath);
  try {
    await initializeListeningHistoryDatabase(database, {
      journalMode: "WAL",
      filePath: resolvedPath,
    });
    return new ListeningHistoryStore(database);
  } catch (error) {
    database.close();
    throw error;
  }
}
