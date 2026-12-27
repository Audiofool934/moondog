import { lstat } from "node:fs/promises";
import path from "node:path";
import { openZipArchive } from "../../importers/zip-reader.mjs";

import { isUuid, uuidV5 } from "../../core/uuid-v5.mjs";
import {
  spotifyAccountDataEventIdentity,
} from "./account-data-history.mjs";
import { SPOTIFY_TRACK_NAMESPACE } from "./recent-activity.mjs";
import { clippedText, hashParts, lexicalCompare } from "../../core/values.mjs";

export const SPOTIFY_EXTENDED_HISTORY_SOURCE =
  "spotify.extended_streaming_history.music";
const SPOTIFY_EXTENDED_HISTORY_FORMAT =
  "spotify_extended_streaming_history_music_v1";
export const SPOTIFY_EXTENDED_HISTORY_SCOPE =
  "lifetime_extended_streaming_history";
const SPOTIFY_EXTENDED_HISTORY_EVENT_NAMESPACE =
  "8ec283b4-13d8-50a4-bb3d-f67bb3f0d2c6";
const SPOTIFY_EXTENDED_HISTORY_BATCH_NAMESPACE =
  "584a5465-d764-59e0-91d2-1be1e51beaef";

const SPOTIFY_EXTENDED_HISTORY_LIMITS = Object.freeze({
  maximumArchiveBytes: 512 * 1024 * 1024,
  maximumHistoryMembers: 100,
  maximumMemberBytes: 64 * 1024 * 1024,
  // One file is read at a time. A play with every field Spotify writes takes 700 to 1,000 bytes, so this holds the most plays with room to spare.
  maximumTotalJsonBytes: 768 * 1024 * 1024,
  maximumRecords: 500_000,
});

const historyDirectory = "Spotify Extended Streaming History/";
const historyMemberPattern = /^Streaming_History_(Audio|Video)_([0-9]{4})(?:-([0-9]{4}))?(?:_([0-9]+))?\.json$/u;
const trackUriPattern = /^spotify:track:([A-Za-z0-9]{22})$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const unsafeTextPattern =
  /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu;

class SpotifyExtendedHistoryError extends Error {
  constructor(message, code = "spotify_extended_history_invalid") {
    super(message);
    this.name = "SpotifyExtendedHistoryError";
    this.code = code;
  }
}

function fail(message, code) {
  throw new SpotifyExtendedHistoryError(message, code);
}

function timestamp(value, label) {
  if (
    typeof value !== "string" ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?Z$/u.test(value)
  ) {
    fail(`${label} is invalid.`);
  }
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) fail(`${label} is invalid.`);
  return new Date(milliseconds).toISOString();
}

function cleanText(value, maximum, label, index) {
  if (typeof value !== "string") {
    fail(`Spotify Extended History record ${index + 1} has an invalid ${label}.`);
  }
  const cleaned = value
    .normalize("NFC")
    .replace(unsafeTextPattern, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!cleaned || Array.from(cleaned).length > maximum) {
    fail(`Spotify Extended History record ${index + 1} has an invalid ${label}.`);
  }
  return cleaned;
}

function isBlank(value) {
  return value === null || value === undefined ||
    (typeof value === "string" && !value.replace(unsafeTextPattern, " ").trim());
}

function optionalText(value, maximum, label, index) {
  if (isBlank(value)) return null;
  return cleanText(value, maximum, label, index);
}

function nullableBoolean(value, label, index) {
  if (value === null || typeof value === "boolean") return value;
  fail(`Spotify Extended History record ${index + 1} has an invalid ${label}.`);
}

function standardOccurredAt(occurredAt) {
  return `${occurredAt.slice(0, 16)}:00.000Z`;
}

// Takes the plays file by file, so only what the import keeps outlives its file. The device and the network address, say, do not.
function musicRowCollector(capturedAt) {
  const capturedMilliseconds = Date.parse(capturedAt);
  const rows = [];
  const excluded = { non_music: 0, unidentified: 0 };
  // The same songs come back thousands of times. One copy of each text serves every play.
  const texts = new Map();
  const shared = (text) => {
    if (text === null) return null;
    if (!texts.has(text)) texts.set(text, text);
    return texts.get(text);
  };
  let taken = 0;
  return {
    add(records) {
      if (!Array.isArray(records)) {
        fail("Spotify Extended History records are invalid.");
      }
      if (taken + records.length > SPOTIFY_EXTENDED_HISTORY_LIMITS.maximumRecords) {
        fail("This history has more than 500,000 plays, the most Moondog can read from one file.", "history_import_too_long");
      }
      records.forEach((record, offset) => addRecord(record, taken + offset));
      taken += records.length;
    },
    finish: () => ({ rows: rows.sort((left, right) => lexicalCompare(left.tuple, right.tuple)), excluded }),
  };

  function addRecord(record, index) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      fail(`Spotify Extended History record ${index + 1} is invalid.`);
    }
    // A file from the listener's own disk has a spotify:local: address, which names no Spotify track.
    if (isBlank(record.spotify_track_uri) || String(record.spotify_track_uri).startsWith("spotify:local:")) {
      const named = [record.episode_name, record.episode_show_name, record.audiobook_title, record.audiobook_chapter_title]
        .some(value => typeof value === "string" && value.trim());
      const identified = [record.spotify_episode_uri, record.audiobook_uri, record.audiobook_chapter_uri]
        .some(value => typeof value === "string" && /^spotify:(?:episode|audiobook|chapter):[A-Za-z0-9]{22}$/u.test(value));
      if (named || identified) excluded.non_music += 1;
      else excluded.unidentified += 1;
      return;
    }
    const uri = cleanText(
      record.spotify_track_uri,
      64,
      "spotify_track_uri",
      index,
    );
    const uriMatch = trackUriPattern.exec(uri);
    if (!uriMatch) {
      fail(
        `Spotify Extended History record ${index + 1} has an invalid spotify_track_uri.`,
      );
    }
    if (isBlank(record.master_metadata_track_name) || isBlank(record.master_metadata_album_artist_name)) {
      excluded.unidentified += 1;
      return;
    }
    const occurredAt = timestamp(
      record.ts,
      `Spotify Extended History record ${index + 1} timestamp`,
    );
    if (Date.parse(occurredAt) > capturedMilliseconds) {
      fail(`Spotify Extended History record ${index + 1} is later than the import time.`);
    }
    if (!Number.isSafeInteger(record.ms_played) || record.ms_played < 0) {
      fail(`Spotify Extended History record ${index + 1} has an invalid ms_played.`);
    }
    const title = cleanText(
      record.master_metadata_track_name,
      512,
      "master_metadata_track_name",
      index,
    );
    const artist = cleanText(
      record.master_metadata_album_artist_name,
      512,
      "master_metadata_album_artist_name",
      index,
    );
    const album = optionalText(
      record.master_metadata_album_album_name,
      512,
      "master_metadata_album_album_name",
      index,
    );
    const reasonStart = optionalText(
      record.reason_start,
      128,
      "reason_start",
      index,
    );
    const reasonEnd = optionalText(
      record.reason_end,
      128,
      "reason_end",
      index,
    );
    const shuffle = nullableBoolean(record.shuffle, "shuffle", index);
    const skipped = nullableBoolean(record.skipped, "skipped", index);
    const offline = nullableBoolean(record.offline, "offline", index);
    const incognitoMode = nullableBoolean(
      record.incognito_mode,
      "incognito_mode",
      index,
    );
    const trackId = uriMatch[1];
    const tuple = [
      occurredAt,
      trackId,
      String(record.ms_played),
      reasonStart ?? "",
      reasonEnd ?? "",
      String(shuffle),
      String(skipped),
      String(offline),
      String(incognitoMode),
    ].join("\0");
    rows.push({
      occurredAt,
      playedMs: record.ms_played,
      title: shared(title),
      artist: shared(artist),
      album: shared(album),
      reasonStart: shared(reasonStart),
      reasonEnd: shared(reasonEnd),
      shuffle,
      skipped,
      offline,
      incognitoMode,
      trackId: shared(trackId),
      tuple,
    });
  }
}

function historyMemberParts(name) {
  const match = typeof name === "string" && historyMemberPattern.exec(name);
  if (!match) return null;
  const [, kind, first, last, segment] = match;
  if (last !== undefined && last < first) return null;
  return { kind, first: Number(first), last: last === undefined ? null : Number(last), segment: Number(segment ?? -1) };
}

export function spotifyExtendedHistoryArchiveMember(name) {
  if (typeof name !== "string" || !name.startsWith(historyDirectory)) return null;
  const basename = name.slice(historyDirectory.length);
  const parts = historyMemberParts(basename);
  return parts && { name, basename, ...parts };
}

export function isPreviouslySkippedSpotifyHistoryMember(name) {
  const parts = historyMemberParts(name);
  return parts !== null && (parts.kind === "Video" || parts.last !== null);
}

function normalizedMemberNames(memberNames) {
  if (
    !Array.isArray(memberNames) ||
    memberNames.length < 1 ||
    memberNames.length > SPOTIFY_EXTENDED_HISTORY_LIMITS.maximumHistoryMembers
  ) {
    fail("Spotify Extended History member names are invalid.");
  }
  if (memberNames.some((name) => !historyMemberParts(name))) {
    fail("Spotify Extended History member names are invalid.");
  }
  if (new Set(memberNames).size !== memberNames.length) {
    fail("Spotify Extended History contains duplicate member names.");
  }
  return [...memberNames].sort(lexicalCompare);
}

export function projectSpotifyExtendedStreamingHistory({ records, capturedAt = new Date().toISOString(), ...archive } = {}) {
  const collected = musicRowCollector(timestamp(capturedAt, "Spotify Extended History import timestamp"));
  collected.add(records);
  return projectMusicRows({ ...archive, collected, capturedAt });
}

function projectMusicRows({
  subjectId,
  collected,
  archiveSha256,
  archiveSizeBytes,
  memberNames,
  capturedAt,
}) {
  if (!isUuid(subjectId)) fail("A trusted subject ID is required.");
  const normalizedSubjectId = subjectId.toLowerCase();
  const normalizedCapturedAt = timestamp(
    capturedAt,
    "Spotify Extended History import timestamp",
  );
  if (typeof archiveSha256 !== "string" || !sha256Pattern.test(archiveSha256)) {
    fail("Spotify Extended History archive SHA-256 is invalid.");
  }
  if (
    !Number.isSafeInteger(archiveSizeBytes) ||
    archiveSizeBytes < 1 ||
    archiveSizeBytes > SPOTIFY_EXTENDED_HISTORY_LIMITS.maximumArchiveBytes
  ) {
    fail("Spotify Extended History archive size is invalid.");
  }
  const normalizedMembers = normalizedMemberNames(memberNames);
  const { rows, excluded } = collected.finish();
  const inputRecords = rows.length;
  const earliestOccurredAt = rows[0]?.occurredAt ?? null;
  const latestOccurredAt = rows.at(-1)?.occurredAt ?? null;
  const importBatchId = uuidV5(
    `${normalizedSubjectId}\0${archiveSha256}`,
    SPOTIFY_EXTENDED_HISTORY_BATCH_NAMESPACE,
  );
  const trackRefs = new Map();
  const listeningEvents = [];
  const reconciliationCandidates = [];
  // The rows are in order of time, so a repeated play follows its first, and plays of the same minute are together.
  let previousTuple = null;
  let duplicateOrdinal = 0;
  let standardMinute = null;
  const standardOrdinals = new Map();
  const trackRefIds = new Map();

  for (let index = 0; index < inputRecords; index += 1) {
    const row = rows[index];
    // Each row is let go once its event is made, so the two never stand in memory whole together.
    rows[index] = null;
    if (!trackRefIds.has(row.trackId)) trackRefIds.set(row.trackId, uuidV5(row.trackId, SPOTIFY_TRACK_NAMESPACE));
    const trackRefId = trackRefIds.get(row.trackId);
    if (!trackRefs.has(trackRefId)) {
      const trackRef = {
        schema_version: 1,
        track_ref_id: trackRefId,
        revision: 1,
        identity_status: "resolved",
        display_label: clippedText(`${row.title} - ${row.artist}`),
        title: row.title,
        artist_credits: [{ name: row.artist, role: "unknown" }],
        external_refs: [
          {
            system: "spotify",
            entity_type: "spotify.track",
            external_id: row.trackId,
          },
        ],
        created_at: row.occurredAt,
        resolved_at: row.occurredAt,
      };
      if (row.album) trackRef.release = { title: row.album };
      trackRefs.set(trackRefId, trackRef);
    }

    duplicateOrdinal = row.tuple === previousTuple ? duplicateOrdinal + 1 : 1;
    previousTuple = row.tuple;
    const eventFingerprint = hashParts(
      "spotify-extended-history-play-v1",
      normalizedSubjectId,
      row.tuple,
      duplicateOrdinal,
    );
    const listeningEventId = uuidV5(
      eventFingerprint,
      SPOTIFY_EXTENDED_HISTORY_EVENT_NAMESPACE,
    );
    const extensions = {};
    if (row.reasonStart !== null) {
      extensions["spotify.reason_start"] = row.reasonStart;
    }
    if (row.reasonEnd !== null) {
      extensions["spotify.reason_end"] = row.reasonEnd;
    }
    if (row.shuffle !== null) extensions["spotify.shuffle"] = row.shuffle;
    if (row.skipped !== null) extensions["spotify.skipped"] = row.skipped;
    if (row.offline !== null) extensions["spotify.offline"] = row.offline;
    if (row.incognitoMode !== null) {
      extensions["spotify.incognito_mode"] = row.incognitoMode;
    }
    const event = {
      schema_version: 1,
      listening_event_id: listeningEventId,
      subject_id: normalizedSubjectId,
      track_ref_id: trackRefId,
      track_ref_revision: 1,
      event_type: row.skipped === true ? "play_skipped" : "play_observed",
      occurred_at: row.occurredAt,
      ingested_at: normalizedCapturedAt,
      interaction_mode: "unknown",
      played_ms: row.playedMs,
      context: { context_type: "unknown" },
      provenance: {
        source_kind: "import",
        captured_at: normalizedCapturedAt,
        external_ref: {
          system: "spotify-extended-history",
          entity_type: "spotify.extended_history.play",
          external_id: eventFingerprint,
        },
        import_batch_id: importBatchId,
      },
      deduplication_key: eventFingerprint,
    };
    if (Object.keys(extensions).length > 0) event.extensions = extensions;
    listeningEvents.push(event);

    const standardTime = standardOccurredAt(row.occurredAt);
    if (standardTime !== standardMinute) standardOrdinals.clear();
    standardMinute = standardTime;
    const standardTuple = [
      standardTime,
      row.artist.normalize("NFKC").toLowerCase(),
      row.title.normalize("NFKC").toLowerCase(),
      String(row.playedMs),
    ].join("\0");
    const standardOrdinal = (standardOrdinals.get(standardTuple) ?? 0) + 1;
    standardOrdinals.set(standardTuple, standardOrdinal);
    const standardIdentity = spotifyAccountDataEventIdentity({
      subjectId: normalizedSubjectId,
      occurredAt: standardTime,
      artist: row.artist,
      title: row.title,
      playedMs: row.playedMs,
      duplicateOrdinal: standardOrdinal,
    });
    reconciliationCandidates.push({
      superseding_event_id: listeningEventId,
      superseded_event_id: standardIdentity.listening_event_id,
    });
  }

  return {
    source_key: SPOTIFY_EXTENDED_HISTORY_SOURCE,
    captured_at: normalizedCapturedAt,
    cursor_after_ms:
      latestOccurredAt === null ? null : Date.parse(latestOccurredAt),
    track_refs: [...trackRefs.values()],
    listening_events: listeningEvents,
    excluded_records: excluded,
    reconciliation_candidates: reconciliationCandidates,
    import_batch: {
      import_batch_id: importBatchId,
      subject_id: normalizedSubjectId,
      source_format: SPOTIFY_EXTENDED_HISTORY_FORMAT,
      data_scope: SPOTIFY_EXTENDED_HISTORY_SCOPE,
      archive_sha256: archiveSha256,
      archive_size_bytes: archiveSizeBytes,
      member_names: normalizedMembers,
      input_records: inputRecords,
      earliest_occurred_at: earliestOccurredAt,
      latest_occurred_at: latestOccurredAt,
      imported_at: normalizedCapturedAt,
    },
  };
}

async function openArchive(archivePath) {
  try {
    return await openZipArchive(archivePath);
  } catch {
    fail(
      "The Spotify Extended History ZIP could not be read safely.",
      "spotify_extended_history_archive_unreadable",
    );
  }
}

async function zipText(archive, maximumBytes, member) {
  try {
    return (await archive.read(member, maximumBytes)).toString("utf8");
  } catch {
    fail(
      "The Spotify Extended History ZIP could not be read safely.",
      "spotify_extended_history_archive_unreadable",
    );
  }
}

function selectedHistoryMembers(names) {
  const selected = names.map(spotifyExtendedHistoryArchiveMember).filter(Boolean)
    .sort((left, right) => left.first - right.first ||
      (left.last ?? left.first) - (right.last ?? right.first) ||
      left.segment - right.segment || lexicalCompare(left.name, right.name));
  if (selected.length < 1) {
    fail("The ZIP does not contain Spotify Extended History audio/video files.");
  }
  if (selected.length > SPOTIFY_EXTENDED_HISTORY_LIMITS.maximumHistoryMembers) {
    fail("The ZIP contains too many Spotify Extended History audio/video files.");
  }
  if (new Set(selected.map(({ name }) => name)).size !== selected.length) {
    fail("The ZIP contains duplicate Spotify Extended History audio/video files.");
  }
  return selected;
}

export async function readSpotifyExtendedStreamingHistoryArchive({
  archivePath,
  subjectId,
  capturedAt = new Date().toISOString(),
  onProgress,
} = {}) {
  if (typeof archivePath !== "string" || !archivePath.trim()) {
    fail("A Spotify Extended History ZIP path is required.");
  }
  const resolvedPath = path.resolve(archivePath);
  if (path.extname(resolvedPath).toLowerCase() !== ".zip") {
    fail("Spotify Extended History must be supplied as a ZIP archive.");
  }
  let file;
  try {
    file = await lstat(resolvedPath);
  } catch {
    fail(
      "The Spotify Extended History ZIP could not be opened.",
      "spotify_extended_history_archive_unreadable",
    );
  }
  if (
    !file.isFile() ||
    file.isSymbolicLink() ||
    file.size < 1 ||
    file.size > SPOTIFY_EXTENDED_HISTORY_LIMITS.maximumArchiveBytes
  ) {
    fail("The Spotify Extended History ZIP is not a supported regular file.");
  }

  // One open archive serves the listing and every member, and is closed even when a check fails.
  const archive = await openArchive(resolvedPath);
  let members;
  let archiveSha256;
  const collected = musicRowCollector(timestamp(capturedAt, "Spotify Extended History import timestamp"));
  try {
    members = selectedHistoryMembers(archive.names);
    let totalJsonBytes = 0;
    for (const [index, member] of members.entries()) {
      const jsonText = await zipText(archive, SPOTIFY_EXTENDED_HISTORY_LIMITS.maximumMemberBytes, member.name);
      totalJsonBytes += Buffer.byteLength(jsonText, "utf8");
      if (
        totalJsonBytes > SPOTIFY_EXTENDED_HISTORY_LIMITS.maximumTotalJsonBytes
      ) {
        fail("Spotify Extended History JSON is too large to import safely.");
      }
      let parsed;
      try {
        parsed = JSON.parse(jsonText.replace(/^\uFEFF/u, ""));
      } catch {
        fail(
          `Spotify Extended History file ${member.basename} is invalid JSON.`,
        );
      }
      if (!Array.isArray(parsed)) {
        fail(
          `Spotify Extended History file ${member.basename} is not an array.`,
        );
      }
      collected.add(parsed);
      onProgress?.({ stage: "files", count: index + 1, total: members.length });
    }
    archiveSha256 = await archive.digest(file);
  } finally {
    archive.close();
  }

  return projectMusicRows({
    subjectId,
    collected,
    archiveSha256,
    archiveSizeBytes: file.size,
    memberNames: members.map(({ basename }) => basename),
    capturedAt,
  });
}
