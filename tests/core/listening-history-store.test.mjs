import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  compareListeningImport,
  compareSpotifyQuickImport,
  openEphemeralListeningHistoryStore,
  openListeningHistoryStore,
  readListeningImportSubject,
  resolveListeningHistoryPath,
} from "../../src/profile/listening-history-store.mjs";
import {
  SPOTIFY_RECENT_ACTIVITY_SOURCE,
  projectSpotifyRecentActivity,
} from "../../src/integrations/spotify/recent-activity.mjs";
import { projectSpotifyLibrarySnapshot } from "../../src/integrations/spotify/library-snapshot.mjs";
import { prepareMusicBundle } from "../../src/profile/music-import-bundle.mjs";
import { projectListenBrainzHistory } from "../../src/integrations/listenbrainz/history-file.mjs";
import { projectSpotifyAccountDataHistory } from "../../src/integrations/spotify/account-data-history.mjs";
import {
  mergeSpotifyAccountProfile,
  projectSpotifyAccountDataProfile,
} from "../../src/integrations/spotify/account-data-profile.mjs";
import { projectSpotifyExtendedStreamingHistory } from "../../src/integrations/spotify/extended-streaming-history.mjs";
import {
  contractSchemaIds,
  createContractValidator,
  formatValidationErrors,
} from "../../scripts/contract-lib.mjs";

const subjectId = "11111111-1111-4111-8111-111111111111";

const capturedAt = "2026-08-29T05:00:00.000Z";

function recentPage() {
  return {
    provider: "spotify",
    cursor_after_ms: 1_788_000_060_000,
    items: [
      {
        played_at: "2026-08-29T04:00:00.000Z",
        track: {
          id: "spotify-track-1",
          name: "Echoes",
          artists: ["Pink Floyd"],
          album: "Meddle",
          duration_ms: 1_413_000,
          isrc: "GBN9Y1100019",
          release_date: "1971-11-05",
          external_url: "https://open.spotify.com/track/spotify-track-1",
        },
        context_type: "album",
      },
      {
        played_at: "2026-08-29T04:01:00.000Z",
        track: {
          id: "spotify-track-1",
          name: "Echoes",
          artists: ["Pink Floyd"],
          album: "Meddle",
          duration_ms: 1_413_000,
        },
        context_type: "collection",
      },
    ],
  };
}

test("Spotify recent activity projects into valid provider-neutral contracts", async () => {
  const bundle = projectSpotifyRecentActivity({
    subjectId,
    page: recentPage(),
    capturedAt,
  });
  const { ajv } = await createContractValidator();
  const validateTrack = ajv.getSchema(contractSchemaIds.get("track-ref"));
  const validateEvent = ajv.getSchema(
    contractSchemaIds.get("listening-event"),
  );

  assert.equal(bundle.source_key, SPOTIFY_RECENT_ACTIVITY_SOURCE);
  assert.equal(bundle.track_refs.length, 1);
  assert.equal(bundle.listening_events.length, 2);
  for (const record of bundle.track_refs) {
    assert.equal(
      validateTrack(record),
      true,
      formatValidationErrors(validateTrack.errors),
    );
  }
  for (const record of bundle.listening_events) {
    assert.equal(
      validateEvent(record),
      true,
      formatValidationErrors(validateEvent.errors),
    );
    assert.equal(record.event_type, "play_observed");
    assert.equal(record.interaction_mode, "unknown");
  }
  assert.equal(bundle.listening_events[1].context.context_type, "unknown");
  assert.equal(JSON.stringify(bundle).includes("spotify:track"), false);
});

test("listening history sync is private, cursor-based, and idempotent", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listening-history-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "private", "listening-history.sqlite");
  const store = await openListeningHistoryStore({ databasePath });
  context.after(() => store.close());
  const bundle = projectSpotifyRecentActivity({
    subjectId,
    page: recentPage(),
    capturedAt,
  });

  const first = store.ingest(bundle);
  const second = store.ingest(bundle);

  assert.equal(store.localSubjectId(), subjectId);
  assert.deepEqual(first, {
    state: "ready",
    source_key: SPOTIFY_RECENT_ACTIVITY_SOURCE,
    fetched_events: 2,
    inserted_events: 2,
    duplicate_events: 0,
    inserted_track_refs: 1,
    cursor_after_ms: 1_788_000_060_000,
    profile_effects: "updated",
  });
  assert.equal(second.inserted_events, 0);
  assert.equal(second.duplicate_events, 2);
  assert.equal(second.inserted_track_refs, 0);
  assert.deepEqual(store.status(), {
    state: "ready",
    track_refs: 1,
    listening_events: 2,
    effective_listening_events: 2,
    superseded_listening_events: 0,
    sources: 1,
    import_batches: 0,
    profile_import_batches: 0,
    profile_evidence: 0,
    taste_assertions: 0,
    active_taste_assertions: 0,
  });
  assert.equal(store.recentEvents({ subjectId }).length, 2);
  assert.equal((await stat(path.dirname(databasePath))).mode & 0o777, 0o700);
  assert.equal((await stat(databasePath)).mode & 0o777, 0o600);
});

test("the listening store owns one stable local music subject", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-local-subject-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({
    databasePath: path.join(root, "listening-history.sqlite"),
  });
  context.after(() => store.close());

  assert.equal(store.localSubjectId(), null);
  const generated = store.localSubjectId({ create: true });
  assert.match(
    generated,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  );
  assert.equal(store.localSubjectId({ create: true }), generated);
  assert.throws(
    () => store.localSubjectId({ preferredSubjectId: subjectId }),
    /do not match/iu,
  );
  assert.deepEqual(store.subjectDataStatus({ subjectId: generated }), {
    state: "empty",
    effective_listening_events: 0,
    profile_evidence: 0,
    active_taste_assertions: 0,
  });
});

test("reading an import subject preserves missing state and older schemas without a registry", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-preview-subject-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const environment = { MOONDOG_STATE_HOME: path.join(root, "missing") };
  const apple = "abcdefab-cdef-4abc-8def-abcdefabcdef";
  assert.equal(await readListeningImportSubject({ environment }), null);
  assert.equal(await readListeningImportSubject({ environment, preferredSubjectId: apple.toUpperCase() }), apple);
  await assert.rejects(readListeningImportSubject({ environment, preferredSubjectId: "invalid" }), /valid preferred/u);
  await assert.rejects(stat(environment.MOONDOG_STATE_HOME), { code: "ENOENT" });

  const databasePath = path.join(root, "old.sqlite");
  const old = new DatabaseSync(databasePath);
  t.after(() => old.close());
  old.exec("PRAGMA user_version = 1; CREATE TABLE listening_events (subject_id TEXT NOT NULL)");
  if (process.platform !== "win32") await chmod(databasePath, 0o640);
  const originalMode = (await stat(databasePath)).mode;
  assert.equal(await readListeningImportSubject({ databasePath }), null);
  assert.equal(await readListeningImportSubject({ databasePath, preferredSubjectId: apple }), apple);
  old.prepare("INSERT INTO listening_events VALUES (?), (?)").run(subjectId, subjectId);
  assert.equal(await readListeningImportSubject({ databasePath }), subjectId);
  await assert.rejects(readListeningImportSubject({ databasePath, preferredSubjectId: apple }), /subjects do not match/u);
  old.exec("CREATE TABLE import_batches (subject_id TEXT NOT NULL)");
  old.prepare("INSERT INTO import_batches VALUES (?)").run(apple);
  await assert.rejects(readListeningImportSubject({ databasePath }), /multiple local music subjects/u);
  assert.equal(old.prepare("PRAGMA user_version").get().user_version, 1);
  assert.equal(old.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'local_music_subject'").get(), undefined);
  assert.equal((await stat(databasePath)).mode, originalMode);
});

test("a preview reads the current WAL subject and a later import cannot replace a concurrently bound listener", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-preview-subject-race-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  const store = await openListeningHistoryStore({ databasePath });
  t.after(() => store.close());
  const other = await openListeningHistoryStore({ databasePath });
  t.after(() => other.close());
  const previewSubject = await readListeningImportSubject({ databasePath, preferredSubjectId: subjectId });
  assert.equal(previewSubject, subjectId);
  assert.equal(store.localSubjectId(), null);
  const boundSubject = other.localSubjectId({ create: true });
  assert.equal(await readListeningImportSubject({ databasePath }), boundSubject);
  await assert.rejects(readListeningImportSubject({ databasePath, preferredSubjectId: previewSubject }), /subjects do not match/u);

  const bundle = projectSpotifyAccountDataHistory({
    subjectId: previewSubject, capturedAt, archiveSha256: "a".repeat(64), archiveSizeBytes: 800, memberNames: ["StreamingHistory_music_0.json"],
    records: [{ endTime: "2022-03-04 05:06", artistName: "Glass Crossing", trackName: "Harbor", msPlayed: 30_000 }],
  });
  assert.throws(() => store.ingestImport(bundle), /subjects do not match/u);
  assert.equal(store.localSubjectId(), boundSubject);
  assert.equal(store.status().listening_events, 0);
  assert.equal(store.importSourceHistory({ subjectId: boundSubject }).total, 0);
});

test("a failed first ingestion does not bind the local music subject", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-subject-rollback-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({
    databasePath: path.join(root, "listening-history.sqlite"),
  });
  context.after(() => store.close());
  const bundle = projectSpotifyRecentActivity({
    subjectId,
    page: recentPage(),
    capturedAt,
  });
  bundle.track_refs = [];

  assert.throws(() => store.ingest(bundle));
  assert.equal(store.localSubjectId(), null);
});

test("a Spotify Quick confirmation atomically saves its recent plays, optional collection and single receipt", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-quick-transaction-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  const store = await openListeningHistoryStore({ databasePath });
  t.after(() => store.close());
  const database = new DatabaseSync(databasePath);
  t.after(() => database.close());
  const recentBundle = projectSpotifyRecentActivity({ subjectId, capturedAt, page: recentPage() });
  const emptyRecent = projectSpotifyRecentActivity({ subjectId, capturedAt, page: { provider: "spotify", items: [] } });
  const snapshot = {
    saved_tracks: [], saved_albums: [], followed_artists: [{ id: "1234567890123456789012", name: "Glass Crossing" }],
    playlists: [], top_artists: {}, top_tracks: {},
  };
  const libraryBundle = projectSpotifyLibrarySnapshot({ subjectId, snapshot, capturedAt }).bundle;
  const otherSubject = "22222222-2222-4222-8222-222222222222";
  assert.throws(() => store.ingestSpotifyQuick({ subjectId: otherSubject, recentBundle }), /selected listener/u);
  assert.throws(() => store.ingestSpotifyQuick({ subjectId: otherSubject, recentBundle: emptyRecent, libraryBundle }), /selected listener/u);

  const initialStatus = store.status();
  database.exec(`CREATE TRIGGER reject_quick BEFORE INSERT ON listening_import_receipts
    WHEN NEW.source_format = 'spotify_quick_import_v1' BEGIN SELECT RAISE(ABORT, 'fixture receipt failure'); END`);
  assert.throws(() => store.ingestSpotifyQuick({ subjectId, recentBundle, libraryBundle }), /fixture receipt failure/u);
  assert.deepEqual(store.status(), initialStatus);
  assert.equal(store.localSubjectId(), null);
  assert.equal(store.sourceCursor(SPOTIFY_RECENT_ACTIVITY_SOURCE), null);
  assert.deepEqual(store.importSourceHistory({ subjectId }), { total: 0, items: [] });
  database.exec("DROP TRIGGER reject_quick");

  const result = store.ingestSpotifyQuick({ subjectId, recentBundle, libraryBundle });
  assert.deepEqual([result.fetched_events, result.inserted_events, result.inserted_profile_evidence], [2, 2, 1]);
  assert.equal(store.sourceCursor(SPOTIFY_RECENT_ACTIVITY_SOURCE), recentBundle.cursor_after_ms);
  const history = store.importSourceHistory({ subjectId });
  assert.equal(history.total, 1);
  const [receipt] = history.items;
  assert.deepEqual([receipt.sourceKey, receipt.kind, receipt.observedAt, receipt.importedAt, receipt.firstImportedAt],
    ["spotify.quick_import", "listening", capturedAt, result.imported_at, null]);
  assert.deepEqual([receipt.inputRecords, receipt.insertedEvents, receipt.eventsWithPlayedMs, receipt.inputProfileEvidence,
    receipt.insertedProfileEvidence, receipt.alreadyImported, receipt.legacy], [2, 2, 0, 1, 1, null, false]);
});

test("a version 7 archive saved after opening is accounted for before its first exact repeat receipt", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-receipt-old-writer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  let store = await openListeningHistoryStore({ databasePath });
  t.after(() => store.close());
  const database = new DatabaseSync(databasePath);
  t.after(() => database.close());
  assert.equal(database.prepare("PRAGMA user_version").get().user_version, 7);
  const bundle = projectSpotifyAccountDataHistory({
    subjectId, capturedAt, archiveSha256: "a".repeat(64), archiveSizeBytes: 800, memberNames: ["StreamingHistory_music_0.json"],
    records: [{ endTime: "2022-03-04 05:06", artistName: "Glass Crossing", trackName: "Harbor", msPlayed: 30_000 }],
  });
  // Earlier clients write the batch and listening events without writing a receipt.
  database.exec("CREATE TRIGGER omit_receipt BEFORE INSERT ON listening_import_receipts BEGIN SELECT RAISE(IGNORE); END");
  const earlier = store.ingestImport(bundle);
  database.exec("DROP TRIGGER omit_receipt");
  assert.equal(store.importSourceHistory({ subjectId }).total, 0);
  assert.equal(store.ingestImport(bundle).already_imported, true);

  store.close();
  store = await openListeningHistoryStore({ databasePath });
  const history = store.importSourceHistory({ subjectId });
  assert.equal(history.total, 2);
  const [repeat, legacy] = history.items;
  assert.deepEqual([legacy.legacy, legacy.firstImportedAt, legacy.inputRecords, legacy.insertedEvents, legacy.effectiveEventDelta],
    [true, earlier.imported_at, 1, 1, null]);
  assert.deepEqual([repeat.legacy, repeat.firstImportedAt, repeat.alreadyImported, repeat.duplicateEvents, repeat.effectiveEventDelta],
    [false, earlier.imported_at, true, 1, 0]);
});

test("listening history imports are atomic, manifested, and idempotent", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-history-import-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "listening-history.sqlite");
  let store = await openListeningHistoryStore({ databasePath });
  context.after(() => store.close());
  const bundle = projectSpotifyAccountDataHistory({
    subjectId,
    capturedAt,
    archiveSha256: "b".repeat(64),
    archiveSizeBytes: 2048,
    memberNames: ["StreamingHistory_music_0.json"],
    records: [
      {
        endTime: "2026-08-29 04:00",
        artistName: "Pink Floyd",
        trackName: "Echoes",
        msPlayed: 1_413_000,
      },
      {
        endTime: "2026-08-29 04:01",
        artistName: "Portishead",
        trackName: "Roads",
        msPlayed: 305_000,
      },
    ],
  });

  const savedAt = "2026-09-01T10:00:00.000Z";
  const repeatedAt = "2026-09-11T12:00:00.000Z";
  context.mock.timers.enable({ apis: ["Date"], now: Date.parse(savedAt) });
  const first = store.ingestImport(bundle);
  store.close();
  store = await openListeningHistoryStore({ databasePath });
  context.mock.timers.setTime(Date.parse(repeatedAt));
  const second = store.ingestImport(bundle);

  assert.equal(first.imported_at, savedAt);
  assert.equal(first.first_imported_at, savedAt);
  assert.equal(second.imported_at, repeatedAt);
  assert.equal(second.first_imported_at, savedAt);
  for (const receipt of [first, second]) {
    assert.equal(receipt.earliest_occurred_at, "2026-08-29T04:00:00.000Z");
    assert.equal(receipt.latest_occurred_at, "2026-08-29T04:01:00.000Z");
  }
  assert.equal(first.input_records, 2);
  assert.equal(first.inserted_events, 2);
  assert.equal(first.duplicate_events, 0);
  assert.equal(first.inserted_track_refs, 2);
  assert.equal(first.already_imported, false);
  assert.equal(second.inserted_events, 0);
  assert.equal(second.duplicate_events, 2);
  assert.equal(second.inserted_track_refs, 0);
  assert.equal(second.already_imported, true);
  assert.deepEqual(store.status(), {
    state: "ready",
    track_refs: 2,
    listening_events: 2,
    effective_listening_events: 2,
    superseded_listening_events: 0,
    sources: 1,
    import_batches: 1,
    profile_import_batches: 0,
    profile_evidence: 0,
    taste_assertions: 0,
    active_taste_assertions: 0,
  });
});

test("archive history retains each confirmation, including undated collection evidence and unchanged repeats", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-source-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  let store = await openListeningHistoryStore({ databasePath });
  t.after(() => store.close());
  const importedAt = "2026-09-01T09:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(importedAt) });
  const member = "fictional-library.csv";
  const row = { id: "fictional-song", artist: "Glass Crossing", title: "Crossing", member };
  const make = (digest, rows) => prepareMusicBundle({
    provider: "youtube_music", subjectId, capturedAt, rows, digest: digest.repeat(64), size: 500, members: [member],
  }).bundle;
  const firstPlay = "2024-07-01T01:00:00.000Z";
  const listening = make("a", [{ ...row, occurredAt: firstPlay }]);
  const collection = make("b", [row]);
  store.ingestImport(listening);
  store.ingestImport(collection);
  const beforeRepeat = store.profileEvidenceRevision({ subjectId });
  store.ingestImport(listening);
  assert.equal(store.profileEvidenceRevision({ subjectId }), beforeRepeat);
  store.close();
  store = await openListeningHistoryStore({ databasePath });

  const results = store.importSourceHistory({ subjectId });
  assert.equal(results.total, 3);
  const [repeat, saved, first] = results.items;
  assert.deepEqual(repeat, {
    kind: "listening", sourceKey: "youtube_music.music_import", sourceFormat: "youtube_music_music_v1",
    dataScope: "selected_music_records", importedAt, firstImportedAt: importedAt, earliestOccurredAt: firstPlay,
    latestOccurredAt: firstPlay, inputRecords: 1, insertedEvents: 0, duplicateEvents: 1, effectiveEventDelta: 0,
    supersededEvents: 0, mirroredEvents: 0, inputProfileEvidence: 0, insertedProfileEvidence: 0,
    observedAt: null, eventsWithPlayedMs: 0, alreadyImported: true, legacy: false,
  });
  assert.deepEqual([saved.kind, saved.earliestOccurredAt, saved.latestOccurredAt, saved.observedAt,
    saved.inputRecords, saved.inputProfileEvidence, saved.insertedProfileEvidence], ["collection", null, null, null, 0, 1, 1]);
  assert.equal(first.alreadyImported, false);
  assert.equal(first.effectiveEventDelta, 1);
  assert.deepEqual(store.importSourceHistory({ subjectId, limit: 1, offset: 1 }), { total: 3, items: [saved] });
  assert.deepEqual(store.importSourceHistory({ subjectId, limit: 1000, offset: 3 }), { total: 3, items: [] });
  assert.deepEqual(store.importSourceHistory({ subjectId: "22222222-2222-4222-8222-222222222222" }), { total: 0, items: [] });
  assert.throws(() => store.importSourceHistory({ subjectId, offset: -1 }), /pagination/u);

  for (const [member, observedAt] of [["public-playlist.json", capturedAt], ["playlist-link.json", null]]) {
    const playlist = prepareMusicBundle({ provider: "netease", subjectId, capturedAt, size: 500,
      digest: (observedAt ? "c" : "d").repeat(64), members: [member],
      rows: [{ ...row, member, playlistId: "fictional", playlistName: "Dusk" }] });
    store.ingestImport(playlist.bundle);
    const item = store.importSourceHistory({ subjectId, limit: 1 }).items[0];
    assert.deepEqual([item.kind, item.observedAt, item.inputProfileEvidence], ["collection", observedAt, 1]);
  }
});

test("older databases retain one archive summary with unknown per-confirmation changes", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-legacy-source-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  let store = await openListeningHistoryStore({ databasePath });
  t.after(() => store.close());
  const args = { subjectId, capturedAt, archiveSha256: "c".repeat(64), archiveSizeBytes: 2_048 };
  const listening = projectSpotifyAccountDataHistory({ ...args, memberNames: ["StreamingHistory_music_0.json"],
    records: [{ endTime: "2022-03-04 05:06", artistName: "Glass Crossing", trackName: "Harbor", msPlayed: 30_000 }] });
  const collection = projectSpotifyAccountDataProfile({ ...args, documents: {
    "YourLibrary.json": { tracks: [{ track: "Harbor", artist: "Glass Crossing", album: "Cove", uri: "spotify:track:1234567890123456789012" }],
      albums: [], artists: [] },
  } });
  const bundle = mergeSpotifyAccountProfile(listening, collection);
  store.ingestImport(bundle);
  store.ingestImport(bundle);
  const snapshot = { saved_tracks: [], saved_albums: [], followed_artists: [{ id: "1234567890123456789012", name: "Glass Crossing" }],
    playlists: [], top_artists: {}, top_tracks: {} };
  const live = projectSpotifyLibrarySnapshot({ subjectId, snapshot, capturedAt }).bundle;
  store.ingestImport(live);
  store.close();

  // Version 7 kept the archive and profile batch rows, without a receipt for each save.
  const firstRecordedAt = "2026-09-01T10:00:00.000Z";
  const previous = new DatabaseSync(databasePath);
  try {
    previous.exec("DROP TABLE listening_import_receipts; PRAGMA user_version = 7");
    previous.prepare("UPDATE import_batches SET imported_at = ?").run(firstRecordedAt);
  } finally { previous.close(); }
  store = await openListeningHistoryStore({ databasePath });
  const migrated = store.importSourceHistory({ subjectId });
  assert.equal(migrated.total, 2);
  const [library, old] = migrated.items;
  assert.equal(old.legacy, true);
  assert.equal(old.kind, "listening");
  assert.equal(old.inputProfileEvidence, 1);
  assert.equal(old.observedAt, null);
  assert.deepEqual([library.legacy, library.kind, library.earliestOccurredAt, library.latestOccurredAt,
    library.observedAt, library.inputProfileEvidence, library.insertedProfileEvidence], [true, "collection", null, null, capturedAt, 1, 1]);
  assert.deepEqual([old.importedAt, old.firstImportedAt], [firstRecordedAt, firstRecordedAt]);
  assert.deepEqual([old.inputRecords, old.insertedEvents, old.duplicateEvents, old.insertedProfileEvidence], [1, 1, 0, 1]);
  assert.deepEqual([old.alreadyImported, old.effectiveEventDelta, old.supersededEvents, old.mirroredEvents, old.eventsWithPlayedMs],
    [null, null, null, null, null]);

  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-02T00:00:00Z") });
  store.ingestImport(bundle);
  const recheckedAt = "2026-09-30T00:00:00.000Z";
  store.ingestImport(projectSpotifyLibrarySnapshot({ subjectId, snapshot, capturedAt: recheckedAt }).bundle);
  store.close();
  store = await openListeningHistoryStore({ databasePath });
  const result = store.importSourceHistory({ subjectId });
  assert.equal(result.total, 4);
  assert.deepEqual(result.items.slice(2), [library, old]);
  const [libraryRepeat, fileRepeat] = result.items;
  assert.deepEqual([libraryRepeat.kind, libraryRepeat.observedAt, libraryRepeat.inputProfileEvidence,
    libraryRepeat.insertedProfileEvidence], ["collection", recheckedAt, 1, 0]);
  assert.equal(fileRepeat.firstImportedAt, firstRecordedAt);
  assert.equal(fileRepeat.alreadyImported, true);
  assert.equal(fileRepeat.eventsWithPlayedMs, 1);
});

test("reimporting a partial Spotify archive recovers range members and keeps the original plays and import date", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-recovered-range-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  const store = await openListeningHistoryStore({ databasePath });
  t.after(() => store.close());
  const single = "Streaming_History_Audio_2022_3.json";
  const expandedNames = [single, "Streaming_History_Audio_2023-2024_0.json", "Streaming_History_Video_2023-2024.json"];
  const bundle = (memberNames, years) => projectSpotifyExtendedStreamingHistory({
    subjectId, capturedAt, memberNames, archiveSha256: "a".repeat(64), archiveSizeBytes: 2_048,
    records: years.map(year => ({
      ts: `${year}-02-07T10:00:00Z`, ms_played: 90_000, master_metadata_track_name: "First Light",
      master_metadata_album_artist_name: "Glass Crossing", spotify_track_uri: "spotify:track:1234567890123456789012",
      shuffle: null, skipped: null, offline: null, incognito_mode: null,
    })),
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-09-01T10:00:00Z") });
  const first = store.ingestImport(bundle([single], [2022]));
  t.mock.timers.setTime(Date.parse("2026-10-01T10:00:00Z"));

  assert.throws(() => store.ingestImport(bundle(expandedNames, [2023, 2024])), /preserve every previously imported event/u);
  assert.equal(store.status().effective_listening_events, 1);
  assert.equal(store.importSourceHistory({ subjectId }).total, 1);
  const full = bundle(expandedNames, [2022, 2023, 2024]);
  const impact = await compareListeningImport(full, { databasePath });
  assert.deepEqual([impact.state, impact.archiveCoverage, impact.firstImportedAt, impact.sourceRecordsAlreadyStored,
    impact.insertedEvents, impact.duplicateEvents, impact.effectiveEventDelta], ["exact", "partial", first.imported_at, 1, 2, 1, 2]);
  const recovered = store.ingestImport(full);
  assert.equal(recovered.already_imported, true);
  assert.equal(recovered.first_imported_at, first.imported_at);
  assert.equal(recovered.imported_at, "2026-10-01T10:00:00.000Z");
  assert.deepEqual([recovered.inserted_events, recovered.duplicate_events, recovered.effective_event_delta], [2, 1, 2]);
  assert.equal(recovered.earliest_occurred_at, "2022-02-07T10:00:00.000Z");
  assert.equal(recovered.latest_occurred_at, "2024-02-07T10:00:00.000Z");
  assert.equal(store.ingestImport(full).inserted_events, 0);
  assert.equal(store.status().effective_listening_events, 3);
});

test("Extended History supersedes exact standard events without deleting evidence", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-history-reconcile-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({
    databasePath: path.join(root, "listening-history.sqlite"),
  });
  context.after(() => store.close());
  const standard = projectSpotifyAccountDataHistory({
    subjectId,
    capturedAt,
    archiveSha256: "c".repeat(64),
    archiveSizeBytes: 1024,
    memberNames: ["StreamingHistory_music_0.json"],
    records: [
      {
        endTime: "2026-08-29 04:00",
        artistName: "Pink Floyd",
        trackName: "Echoes",
        msPlayed: 30_000,
      },
    ],
  });
  const extended = projectSpotifyExtendedStreamingHistory({
    subjectId,
    capturedAt,
    archiveSha256: "d".repeat(64),
    archiveSizeBytes: 2048,
    memberNames: ["Streaming_History_Audio_2026.json"],
    records: [
      {
        ts: "2026-08-29T04:00:42Z",
        ms_played: 30_000,
        master_metadata_track_name: "Echoes",
        master_metadata_album_artist_name: "Pink Floyd",
        master_metadata_album_album_name: "Meddle",
        spotify_track_uri: "spotify:track:1234567890123456789012",
        reason_start: "clickrow",
        reason_end: "fwdbtn",
        shuffle: false,
        skipped: true,
        offline: false,
        incognito_mode: false,
      },
      {
        ts: "2024-08-29T04:00:42Z",
        ms_played: 305_000,
        master_metadata_track_name: "Roads",
        master_metadata_album_artist_name: "Portishead",
        master_metadata_album_album_name: "Dummy",
        spotify_track_uri: "spotify:track:abcdefghijklmnopqrstuv",
        reason_start: "trackdone",
        reason_end: "trackdone",
        shuffle: false,
        skipped: false,
        offline: false,
        incognito_mode: false,
      },
    ],
  });

  store.ingestImport(standard);
  const first = store.ingestImport(extended);
  const second = store.ingestImport(extended);
  const effective = store.recentEvents({ subjectId });
  const summary = store.profileSummary({ subjectId, maxItems: 3 });

  assert.equal(first.inserted_events, 2);
  assert.equal(first.superseded_events, 1);
  assert.equal(first.effective_event_delta, 1);
  assert.equal(second.inserted_events, 0);
  assert.equal(second.superseded_events, 0);
  assert.equal(second.effective_event_delta, 0);
  assert.equal(second.already_imported, true);
  const history = store.importSourceHistory({ subjectId }).items;
  assert.deepEqual(history.map(row => [row.supersededEvents, row.effectiveEventDelta, row.eventsWithPlayedMs]),
    [[0, 0, 2], [1, 1, 2], [0, 1, 1]]);
  assert.equal(effective.length, 2);
  assert.equal(
    effective.filter((event) => event.supersedes_listening_event_id).length,
    1,
  );
  assert.deepEqual(summary.listening_behavior.context, {
    reference_date: "2026-08-29T04:00:42.000Z",
    recent_window_days: 90,
    effective_events_profiled: 2,
    profiled_events_with_played_duration: 2,
    start_reason_events: 2,
    direct_selection_starts: 1,
    trackdone_starts: 1,
    end_reason_events: 2,
    trackdone_endings: 1,
    skip_state_events: 2,
    explicit_skips: 1,
    shuffle_state_events: 2,
    shuffle_events: 0,
    offline_state_events: 2,
    offline_events: 0,
    incognito_events_excluded: 0,
    rediscovery_quiet_days: 90,
    rediscovery_minimum_plays: 3,
    rediscovery_minimum_engaged_plays: 2,
    rediscovery_minimum_listening_minutes: 10,
    historical_return_minimum_gap_days: 180,
    historical_return_minimum_plays: 3,
    historical_return_minimum_engaged_plays: 3,
    historical_return_minimum_listening_minutes: 10,
    time_capsule_minimum_years: 2,
    time_capsule_minimum_engaged_plays: 2,
    time_capsule_minimum_listening_minutes: 5,
    relationship_minimum_years: 2,
    movement_minimum_plays: 20,
    movement_minimum_years: 3,
    movement_minimum_year_plays: 50,
    movement_minimum_latest_plays: 10,
    continuity_artist_limit: 10,
    release_minimum_distinct_tracks: 3,
    session_gap_minutes: 30,
    extended_sequence_minimum_plays: 5,
    back_to_back_minimum_consecutive_plays: 2,
    back_to_back_minimum_played_seconds: 30,
    back_to_back_maximum_gap_minutes: 30,
    monthly_activity_maximum_months: 240,
    listening_season_maximum_seasons: 80,
  });
  assert.deepEqual(summary.listening_behavior.history_arc, [
    {
      year: 2024,
      event_count: 1,
      listening_minutes: 5,
      distinct_tracks: 1,
      first_observed_tracks: 1,
      top_artist: {
        name: "Portishead",
        play_count: 1,
        listening_minutes: 5,
      },
    },
    {
      year: 2026,
      event_count: 1,
      listening_minutes: 1,
      distinct_tracks: 1,
      first_observed_tracks: 1,
      top_artist: {
        name: "Pink Floyd",
        play_count: 1,
        listening_minutes: 1,
      },
    },
  ]);
  assert.deepEqual(store.status(), {
    state: "ready",
    track_refs: 3,
    listening_events: 3,
    effective_listening_events: 2,
    superseded_listening_events: 1,
    sources: 2,
    import_batches: 2,
    profile_import_batches: 0,
    profile_evidence: 0,
    taste_assertions: 0,
    active_taste_assertions: 0,
  });
});

test("Extended History reconciliation is independent of import order", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-history-reconcile-reverse-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "listening-history.sqlite");
  let store = await openListeningHistoryStore({ databasePath });
  context.after(() => store.close());
  const forwardStore = await openListeningHistoryStore({
    databasePath: path.join(root, "forward-listening-history.sqlite"),
  });
  context.after(() => forwardStore.close());
  const standard = projectSpotifyAccountDataHistory({
    subjectId,
    capturedAt,
    archiveSha256: "4".repeat(64),
    archiveSizeBytes: 1024,
    memberNames: ["StreamingHistory_music_0.json"],
    records: [
      {
        endTime: "2026-08-29 04:00",
        artistName: "Pink Floyd",
        trackName: "Echoes",
        msPlayed: 30_000,
      },
    ],
  });
  const extended = projectSpotifyExtendedStreamingHistory({
    subjectId,
    capturedAt,
    archiveSha256: "5".repeat(64),
    archiveSizeBytes: 2048,
    memberNames: ["Streaming_History_Audio_2026.json"],
    records: [
      {
        ts: "2026-08-29T04:00:42Z",
        ms_played: 30_000,
        master_metadata_track_name: "Echoes",
        master_metadata_album_artist_name: "Pink Floyd",
        master_metadata_album_album_name: "Meddle",
        spotify_track_uri: "spotify:track:1234567890123456789012",
        reason_start: "clickrow",
        reason_end: "fwdbtn",
        shuffle: false,
        skipped: true,
        offline: false,
        incognito_mode: false,
      },
    ],
  });

  const first = store.ingestImport(extended);
  store.close();
  store = await openListeningHistoryStore({ databasePath });
  const second = store.ingestImport(standard);
  const repeatedStandard = store.ingestImport(standard);
  const repeatedExtended = store.ingestImport(extended);
  const effective = store.recentEvents({ subjectId });
  forwardStore.ingestImport(standard);
  forwardStore.ingestImport(extended);

  assert.equal(first.effective_event_delta, 1);
  assert.equal(second.inserted_events, 1);
  assert.equal(second.superseded_events, 1);
  assert.equal(second.effective_event_delta, 0);
  assert.equal(repeatedStandard.effective_event_delta, 0);
  assert.equal(repeatedExtended.effective_event_delta, 0);
  assert.equal(effective.length, 1);
  assert.equal(
    effective[0].supersedes_listening_event_id,
    standard.listening_events[0].listening_event_id,
  );
  assert.equal(store.status().listening_events, 2);
  assert.equal(store.status().effective_listening_events, 1);
  assert.equal(store.status().superseded_listening_events, 1);
  assert.deepEqual(
    store.profileSummary({ subjectId, maxItems: 10 }),
    forwardStore.profileSummary({ subjectId, maxItems: 10 }),
  );
});

test("exact cross-format overlap links remaining provisional plays to one resolved track", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-history-track-link-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "listening-history.sqlite");
  let store = await openListeningHistoryStore({ databasePath });
  context.after(() => store.close());
  const standard = projectSpotifyAccountDataHistory({
    subjectId,
    capturedAt,
    archiveSha256: "6".repeat(64),
    archiveSizeBytes: 1024,
    memberNames: ["StreamingHistory_music_0.json"],
    records: [
      {
        endTime: "2026-08-29 04:00",
        artistName: "Archive Artist",
        trackName: "One Known Signal",
        msPlayed: 30_000,
      },
      {
        endTime: "2025-07-01 12:00",
        artistName: "Archive Artist",
        trackName: "One Known Signal",
        msPlayed: 90_000,
      },
    ],
  });
  const extended = projectSpotifyExtendedStreamingHistory({
    subjectId,
    capturedAt,
    archiveSha256: "7".repeat(64),
    archiveSizeBytes: 2048,
    memberNames: ["Streaming_History_Audio_2026.json"],
    records: [
      {
        ts: "2026-08-29T04:00:42Z",
        ms_played: 30_000,
        master_metadata_track_name: "One Known Signal",
        master_metadata_album_artist_name: "Archive Artist",
        master_metadata_album_album_name: "Mapped Rooms",
        spotify_track_uri: "spotify:track:1111111111111111111111",
        reason_start: "clickrow",
        reason_end: "trackdone",
        shuffle: false,
        skipped: false,
        offline: false,
        incognito_mode: false,
      },
    ],
  });

  store.ingestImport(standard);
  store.ingestImport(extended);
  store.close();
  store = await openListeningHistoryStore({ databasePath });

  const summary = store.profileSummary({ subjectId, maxItems: 10 });
  const remainingAccountEvent = store
    .recentEvents({ subjectId })
    .find((event) => !event.supersedes_listening_event_id);

  assert.equal(summary.coverage.effective_listening_events, 2);
  assert.equal(summary.coverage.distinct_tracks, 1);
  assert.equal(summary.coverage.resolved_tracks, 1);
  assert.equal(summary.coverage.cross_format_track_links, 1);
  assert.equal(summary.coverage.cross_format_linked_events, 1);
  assert.equal(summary.coverage.cross_format_ambiguous_tracks, 0);
  assert.equal(summary.coverage.cross_format_ambiguous_events, 0);
  assert.equal(summary.listening_behavior.repeat_tracks.length, 1);
  assert.equal(summary.listening_behavior.repeat_tracks[0].play_count, 2);
  assert.equal(
    summary.listening_behavior.repeat_tracks[0].track_ref_id,
    extended.track_refs[0].track_ref_id,
  );
  assert.equal(
    remainingAccountEvent.track_ref_id,
    standard.track_refs[0].track_ref_id,
  );
  assert.deepEqual(store.status(), {
    state: "ready",
    track_refs: 2,
    listening_events: 3,
    effective_listening_events: 2,
    superseded_listening_events: 1,
    sources: 2,
    import_batches: 2,
    profile_import_batches: 0,
    profile_evidence: 0,
    taste_assertions: 0,
    active_taste_assertions: 0,
  });
});

test("cross-format track links fail closed when exact overlaps resolve to multiple tracks", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-history-track-ambiguity-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({
    databasePath: path.join(root, "listening-history.sqlite"),
  });
  context.after(() => store.close());
  const standard = projectSpotifyAccountDataHistory({
    subjectId,
    capturedAt,
    archiveSha256: "8".repeat(64),
    archiveSizeBytes: 1024,
    memberNames: ["StreamingHistory_music_0.json"],
    records: [
      {
        endTime: "2026-08-29 04:00",
        artistName: "Edition Artist",
        trackName: "Two Possible Masters",
        msPlayed: 30_000,
      },
      {
        endTime: "2026-08-29 04:20",
        artistName: "Edition Artist",
        trackName: "Two Possible Masters",
        msPlayed: 30_000,
      },
      {
        endTime: "2025-07-01 12:00",
        artistName: "Edition Artist",
        trackName: "Two Possible Masters",
        msPlayed: 90_000,
      },
    ],
  });
  const extended = projectSpotifyExtendedStreamingHistory({
    subjectId,
    capturedAt,
    archiveSha256: "9".repeat(64),
    archiveSizeBytes: 2048,
    memberNames: ["Streaming_History_Audio_2026.json"],
    records: [
      {
        ts: "2026-08-29T04:00:42Z",
        ms_played: 30_000,
        master_metadata_track_name: "Two Possible Masters",
        master_metadata_album_artist_name: "Edition Artist",
        master_metadata_album_album_name: "First Edition",
        spotify_track_uri: "spotify:track:2222222222222222222222",
        reason_start: "clickrow",
        reason_end: "trackdone",
        shuffle: false,
        skipped: false,
        offline: false,
        incognito_mode: false,
      },
      {
        ts: "2026-08-29T04:20:42Z",
        ms_played: 30_000,
        master_metadata_track_name: "Two Possible Masters",
        master_metadata_album_artist_name: "Edition Artist",
        master_metadata_album_album_name: "Second Edition",
        spotify_track_uri: "spotify:track:3333333333333333333333",
        reason_start: "clickrow",
        reason_end: "trackdone",
        shuffle: false,
        skipped: false,
        offline: false,
        incognito_mode: false,
      },
    ],
  });

  store.ingestImport(standard);
  store.ingestImport(extended);

  const summary = store.profileSummary({ subjectId, maxItems: 10 });

  assert.equal(summary.coverage.effective_listening_events, 3);
  assert.equal(summary.coverage.distinct_tracks, 3);
  assert.equal(summary.coverage.resolved_tracks, 2);
  assert.equal(summary.coverage.cross_format_track_links, 0);
  assert.equal(summary.coverage.cross_format_linked_events, 0);
  assert.equal(summary.coverage.cross_format_ambiguous_tracks, 1);
  assert.equal(summary.coverage.cross_format_ambiguous_events, 1);
  assert.equal(summary.listening_behavior.repeat_tracks.length, 3);
  assert.equal(
    summary.listening_behavior.repeat_tracks.reduce(
      (total, track) => total + track.play_count,
      0,
    ),
    3,
  );
  assert.equal(store.status().listening_events, 5);
  assert.equal(store.status().effective_listening_events, 3);
  assert.equal(store.status().superseded_listening_events, 2);
});

test("rediscovery candidates retain trusted provider identity only inside the local store boundary", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-rediscovery-store-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({
    databasePath: path.join(root, "listening-history.sqlite"),
  });
  context.after(() => store.close());
  const rediscoveryTrackId = "4uLU6hMCjMI75M1A2tKUQC";
  const record = (timestamp) => ({
    ts: timestamp,
    ms_played: 240_000,
    master_metadata_track_name: "Old Signal",
    master_metadata_album_artist_name: "Archive Artist",
    master_metadata_album_album_name: "Earlier Rooms",
    spotify_track_uri: `spotify:track:${rediscoveryTrackId}`,
    reason_start: "clickrow",
    reason_end: "trackdone",
    shuffle: false,
    skipped: false,
    offline: false,
    incognito_mode: false,
  });
  const bundle = projectSpotifyExtendedStreamingHistory({
    subjectId,
    capturedAt,
    archiveSha256: "1".repeat(64),
    archiveSizeBytes: 4096,
    memberNames: ["Streaming_History_Audio_2026.json"],
    records: [
      record("2024-01-10T01:00:00Z"),
      record("2024-01-11T01:00:00Z"),
      record("2024-01-12T01:00:00Z"),
      {
        ...record("2026-08-29T04:00:00Z"),
        master_metadata_track_name: "Current Anchor",
        master_metadata_album_artist_name: "Present Artist",
        master_metadata_album_album_name: "Now",
        spotify_track_uri: "spotify:track:1234567890123456789012",
      },
    ],
  });
  store.ingestImport(bundle);

  const result = store.rediscoveryCandidates({ subjectId, limit: 1 });

  assert.equal(result.reference_date, "2026-08-29T04:00:00.000Z");
  assert.equal(result.quiet_days, 90);
  assert.equal(result.minimum_plays, 3);
  assert.equal(result.minimum_engaged_plays, 2);
  assert.equal(result.minimum_listening_minutes, 10);
  assert.equal(result.tracks.length, 1);
  assert.equal(result.tracks[0].candidate_scope, "private_history");
  assert.equal(result.tracks[0].title, "Old Signal");
  assert.equal(result.tracks[0].rediscovery.listening_minutes, 12);
  assert.deepEqual(result.tracks[0].external_refs, [
    {
      system: "spotify",
      entity_type: "spotify.track",
      external_id: rediscoveryTrackId,
    },
  ]);
  assert.throws(
    () => store.rediscoveryCandidates({ subjectId, limit: 13 }),
    /limit is invalid/iu,
  );
});

test("time capsule candidates preserve chronological years and trusted identities", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-time-capsule-store-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({
    databasePath: path.join(root, "listening-history.sqlite"),
  });
  context.after(() => store.close());
  const firstId = "4uLU6hMCjMI75M1A2tKUQC";
  const secondId = "1234567890123456789012";
  const record = ({ timestamp, title, artist, id }) => ({
    ts: timestamp,
    ms_played: 180_000,
    master_metadata_track_name: title,
    master_metadata_album_artist_name: artist,
    master_metadata_album_album_name: `${title} Release`,
    spotify_track_uri: `spotify:track:${id}`,
    reason_start: "clickrow",
    reason_end: "trackdone",
    shuffle: false,
    skipped: false,
    offline: false,
    incognito_mode: false,
  });
  const bundle = projectSpotifyExtendedStreamingHistory({
    subjectId,
    capturedAt,
    archiveSha256: "2".repeat(64),
    archiveSizeBytes: 4096,
    memberNames: ["Streaming_History_Audio_2026.json"],
    records: [
      record({
        timestamp: "2020-02-01T01:00:00Z",
        title: "First Landmark",
        artist: "Early Artist",
        id: firstId,
      }),
      record({
        timestamp: "2020-03-01T01:00:00Z",
        title: "First Landmark",
        artist: "Early Artist",
        id: firstId,
      }),
      record({
        timestamp: "2025-02-01T01:00:00Z",
        title: "Later Landmark",
        artist: "Later Artist",
        id: secondId,
      }),
      record({
        timestamp: "2025-03-01T01:00:00Z",
        title: "Later Landmark",
        artist: "Later Artist",
        id: secondId,
      }),
    ],
  });
  store.ingestImport(bundle);

  const result = store.timeCapsuleCandidates({ subjectId, limit: 6 });

  assert.equal(result.reference_date, "2025-03-01T01:00:00.000Z");
  assert.equal(result.history_start_year, 2020);
  assert.equal(result.history_end_year, 2025);
  assert.equal(result.minimum_years, 2);
  assert.equal(result.minimum_engaged_plays, 2);
  assert.equal(result.minimum_listening_minutes, 5);
  assert.deepEqual(result.represented_years, [2020, 2025]);
  assert.deepEqual(
    result.tracks.map((track) => [
      track.title,
      track.time_capsule.year,
      track.external_refs[0].external_id,
    ]),
    [
      ["First Landmark", 2020, firstId],
      ["Later Landmark", 2025, secondId],
    ],
  );
  assert.throws(
    () => store.timeCapsuleCandidates({ subjectId, limit: 1 }),
    /limit is invalid/iu,
  );
});

test("private profile projection combines listening, curation, and verified search evidence", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-profile-projection-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({
    databasePath: path.join(root, "listening-history.sqlite"),
  });
  context.after(() => store.close());
  const trackUri = "spotify:track:1234567890123456789012";
  const artistUri = "spotify:artist:abcdefghijklmnopqrstuv";
  const albumUri = "spotify:album:zyxwvutsrqponmlkjihgfe";
  const archiveSha256 = "e".repeat(64);
  const standard = projectSpotifyAccountDataHistory({
    subjectId,
    capturedAt,
    archiveSha256,
    archiveSizeBytes: 4096,
    memberNames: ["StreamingHistory_music_0.json"],
    records: [],
  });
  const profile = projectSpotifyAccountDataProfile({
    subjectId,
    capturedAt,
    archiveSha256,
    archiveSizeBytes: 4096,
    documents: {
      "YourLibrary.json": {
        tracks: [
          {
            track: "Echoes",
            artist: "Pink Floyd",
            album: "Meddle",
            uri: trackUri,
          },
        ],
        albums: [{ album: "Meddle", artist: "Pink Floyd", uri: albumUri }],
        artists: [{ name: "Pink Floyd", uri: artistUri }],
        bannedTracks: [],
        bannedArtists: [],
      },
      "Playlist1.json": {
        playlists: [
          {
            name: "Long Forms",
            lastModifiedDate: "2026-08-29",
            items: [
              {
                addedDate: "2026-08-20",
                track: {
                  trackName: "Echoes",
                  artistName: "Pink Floyd",
                  albumName: "Meddle",
                  trackUri,
                },
              },
            ],
          },
        ],
      },
      "SearchQueries.json": [
        {
          searchQuery: "pink floyd echoes",
          searchTime: "2026-08-29T03:00:00.000Z[UTC]",
          searchInteractionURIs: [trackUri, "spotify:search:ignored"],
          platform: "desktop",
        },
      ],
      "TasteProfile.json": {
        notes: [],
        tasteProfile: {
          artistUris: [artistUri],
          musicalIdentity: "A provider-generated profile statement.",
          contentRhythms: "A provider-generated rhythm statement.",
          audiobookTaste: "Not projected into music taste.",
          audiobookUris: [],
          podcastTaste: "Not projected into music taste.",
          showUris: [],
        },
      },
    },
  });
  const earlier = store.ingestImport(standard);
  const withProfile = store.ingestImport(mergeSpotifyAccountProfile(standard, profile));
  assert.equal(withProfile.already_imported, true);
  assert.equal(withProfile.first_imported_at, earlier.imported_at);
  assert.equal(withProfile.earliest_occurred_at, null);
  assert.equal(withProfile.latest_occurred_at, null);
  assert.equal(withProfile.effective_event_delta, 0);
  assert.equal(withProfile.inserted_profile_evidence, 8);

  const extended = projectSpotifyExtendedStreamingHistory({
    subjectId,
    capturedAt,
    archiveSha256: "f".repeat(64),
    archiveSizeBytes: 2048,
    memberNames: ["Streaming_History_Audio_2026.json"],
    records: [
      {
        ts: "2026-08-29T04:00:00Z",
        ms_played: 120_000,
        master_metadata_track_name: "Echoes",
        master_metadata_album_artist_name: "Pink Floyd",
        master_metadata_album_album_name: "Meddle",
        spotify_track_uri: trackUri,
        reason_start: "clickrow",
        reason_end: "trackdone",
        shuffle: false,
        skipped: false,
        offline: false,
        incognito_mode: false,
      },
      {
        ts: "2026-08-29T04:05:00Z",
        ms_played: 1_000,
        master_metadata_track_name: "Echoes",
        master_metadata_album_artist_name: "Pink Floyd",
        master_metadata_album_album_name: "Meddle",
        spotify_track_uri: trackUri,
        reason_start: "trackdone",
        reason_end: "fwdbtn",
        shuffle: true,
        skipped: true,
        offline: true,
        incognito_mode: false,
      },
      {
        ts: "2026-08-29T04:10:00Z",
        ms_played: 240_000,
        master_metadata_track_name: "Echoes",
        master_metadata_album_artist_name: "Pink Floyd",
        master_metadata_album_album_name: "Meddle",
        spotify_track_uri: trackUri,
        reason_start: "clickrow",
        reason_end: "trackdone",
        shuffle: false,
        skipped: false,
        offline: false,
        incognito_mode: true,
      },
    ],
  });
  store.ingestImport(extended);

  const summary = store.profileSummary({ subjectId, maxItems: 3 });
  assert.equal(summary.coverage.effective_listening_events, 3);
  assert.equal(summary.coverage.profiled_listening_events, 2);
  assert.deepEqual(summary.listening_behavior.context, {
    reference_date: "2026-08-29T04:05:00.000Z",
    recent_window_days: 90,
    effective_events_profiled: 2,
    profiled_events_with_played_duration: 2,
    start_reason_events: 2,
    direct_selection_starts: 1,
    trackdone_starts: 1,
    end_reason_events: 2,
    trackdone_endings: 1,
    skip_state_events: 2,
    explicit_skips: 1,
    shuffle_state_events: 2,
    shuffle_events: 1,
    offline_state_events: 2,
    offline_events: 1,
    incognito_events_excluded: 1,
    rediscovery_quiet_days: 90,
    rediscovery_minimum_plays: 3,
    rediscovery_minimum_engaged_plays: 2,
    rediscovery_minimum_listening_minutes: 10,
    historical_return_minimum_gap_days: 180,
    historical_return_minimum_plays: 3,
    historical_return_minimum_engaged_plays: 3,
    historical_return_minimum_listening_minutes: 10,
    time_capsule_minimum_years: 2,
    time_capsule_minimum_engaged_plays: 2,
    time_capsule_minimum_listening_minutes: 5,
    relationship_minimum_years: 2,
    movement_minimum_plays: 20,
    movement_minimum_years: 3,
    movement_minimum_year_plays: 50,
    movement_minimum_latest_plays: 10,
    continuity_artist_limit: 10,
    release_minimum_distinct_tracks: 3,
    session_gap_minutes: 30,
    extended_sequence_minimum_plays: 5,
    back_to_back_minimum_consecutive_plays: 2,
    back_to_back_minimum_played_seconds: 30,
    back_to_back_maximum_gap_minutes: 30,
    monthly_activity_maximum_months: 240,
    listening_season_maximum_seasons: 80,
  });
  assert.equal(summary.listening_behavior.enduring_artists[0].name, "Pink Floyd");
  assert.deepEqual(summary.listening_behavior.history_arc, [
    {
      year: 2026,
      event_count: 2,
      listening_minutes: 2,
      distinct_tracks: 1,
      first_observed_tracks: 1,
      top_artist: {
        name: "Pink Floyd",
        play_count: 2,
        listening_minutes: 2,
      },
    },
  ]);
  assert.equal(summary.curated_preferences.saved_tracks[0].label, "Echoes");
  assert.equal(summary.curated_preferences.playlist_anchors[0].playlist_count, 1);
  assert.equal(summary.search_intent[0].query, "pink floyd echoes");
  assert.equal(summary.search_intent[0].quoted_data, true);
  assert.equal(summary.provider_signals.interpretations.length, 2);
  assert.equal(JSON.stringify(summary).includes("spotify:"), false);
  assert.equal(JSON.stringify(summary).includes("desktop"), false);

  const explanation = store.explainProfileEvidence({
    subjectId,
    evidenceId: summary.curated_preferences.saved_tracks[0].evidence_id,
  });
  assert.equal(explanation.claim.dimension, "taste.track_preference");
  assert.match(explanation.interpretation_limit, /explicit current provider state/iu);
});

test("a store that keeps its plays between reads answers as one that reads them all again", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-kept-plays-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = async () => openListeningHistoryStore({ databasePath: path.join(root, "listening-history.sqlite") });
  const kept = await open();
  const other = await open();
  t.after(() => { kept.close(); other.close(); });
  const firstDay = Date.parse("2024-01-01T09:00:00.000Z");
  const songs = Array.from({ length: 12 }, (_, index) => ({ id: String(index).padStart(22, "0"), name: `Song ${index}`, artist: `Artist ${index % 4}`, album: `Album ${index % 5}` }));
  const at = (day, minute = 0) => new Date(firstDay + day * 86_400_000 + minute * 60_000).toISOString();
  const play = (store, day, index) => store.ingest(projectSpotifyRecentActivity({ subjectId, capturedAt, page: { provider: "spotify",
    cursor_after_ms: Date.parse(at(day)), items: [{ played_at: at(day), context_type: "album",
      track: { id: songs[index].id, name: songs[index].name, artists: [songs[index].artist], album: songs[index].album, duration_ms: 200_000 } }] } }));
  const extended = (store, name, days) => store.ingestImport(projectSpotifyExtendedStreamingHistory({ subjectId, capturedAt, archiveSha256: name.repeat(64),
    archiveSizeBytes: 2048, memberNames: ["Streaming_History_Audio_2024.json"], records: days.map((day, index) => {
      const song = songs[(day * 7 + index) % (index % 3 ? 4 : 12)];
      return { ts: at(day).replace(".000Z", "Z"), ms_played: index % 6 ? 200_000 : 9_000, spotify_track_uri: `spotify:track:${song.id}`,
        master_metadata_track_name: song.name, master_metadata_album_artist_name: song.artist, master_metadata_album_album_name: song.album,
        reason_start: index % 2 ? "clickrow" : "trackdone", reason_end: "trackdone", shuffle: false, skipped: index % 6 === 0, offline: false,
        incognito_mode: index % 40 === 39 };
    }) }));
  const account = (store, name, days) => store.ingestImport(projectSpotifyAccountDataHistory({ subjectId, capturedAt, archiveSha256: name.repeat(64),
    archiveSizeBytes: 1024, memberNames: ["StreamingHistory_music_0.json"], records: days.map((day, index) => {
      const song = songs[(day * 7 + index) % (index % 3 ? 4 : 12)];
      return { endTime: at(day).slice(0, 16).replace("T", " "), artistName: song.artist, trackName: song.name, msPlayed: index % 6 ? 200_000 : 9_000 };
    }) }));
  const choose = (store, stance, artist, minute) => store.recordListenerCorrection({ subjectId, entityType: "artist", label: artist, stance,
    occurredAt: at(900, minute), recordedAt: at(900, minute) });
  const days = (from, count, step) => Array.from({ length: count }, (_, index) => from + index * step);

  let readingThrough = null;
  const answers = (store) => {
    const summaries = [1, 3, 10, 50].map((maxItems) => store.profileSummary({ subjectId, maxItems }));
    const catalog = structuredClone(store.profileCatalog({ subjectId, readingThrough }));
    const latest = catalog.coverage.latest_played_at;
    // A store may still hold the digest of a date asked for earlier.
    catalog.historyDigests = [readingThrough, latest].map((date) => catalog.historyDigests[date]);
    const evidenceIds = [...JSON.stringify(summaries.at(-1)).matchAll(/"evidence_id":"([^"]+)"/gu)].map((match) => match[1]);
    assert.ok(evidenceIds.length > 0);
    return structuredClone({ latest, value: { summaries, catalog, explanations: evidenceIds.map((evidenceId) => store.explainProfileEvidence({ subjectId, evidenceId })),
      status: store.subjectDataStatus({ subjectId }), coverage: store.listeningCoverage({ subjectId }), days: store.listeningDays({ subjectId, artists: 3 }),
      lyrics: store.lyricProfile({ subjectId }), avoids: store.activeAvoidances({ subjectId }), revision: store.profileEvidenceRevision({ subjectId }),
      candidates: ["rediscoveryCandidates", "historicalReturnCandidates", "backToBackCandidates", "timeCapsuleCandidates"].map((name) => store[name]({ subjectId, limit: 6 })) } });
  };
  extended(kept, "a", days(0, 160, 2));
  for (const [name, change] of [
    ["the first import", () => {}],
    ["nothing new", () => {}],
    ["a new play", () => play(kept, 700, 3)],
    ["the same song again", () => play(kept, 701, 3)],
    ["a play from before the last one", () => play(kept, 500, 9)],
    ["a Like", () => choose(kept, "like", "Artist 2", 0)],
    ["an Avoid", () => choose(kept, "avoid", "Artist 1", 1)],
    ["a new play in another window", () => play(other, 702, 5)],
    ["an Avoid in another window", () => choose(other, "avoid", "Artist 3", 2)],
    ["plays with names only", () => account(kept, "b", days(330, 40, 1))],
    ["an import that replaces them, in another window", () => extended(other, "c", days(330, 25, 1))],
    ["a play after the imports", () => play(kept, 703, 1)],
    ["a song Moondog chose", () => {
      other.recordMoondogSuggestions({ entries: [{ service: "spotify", action: "playback.play", provider_track_id: songs[6].id, title: songs[6].name,
        artist_credit: songs[6].artist, artists: [songs[6].artist], requested_at: at(704, -1) }] });
      play(kept, 704, 6);
    }],
  ]) {
    change();
    const fresh = await open();
    const expected = answers(fresh);
    fresh.close();
    assert.deepEqual(answers(kept), expected, `${name}, in the window that has been open all along`);
    assert.deepEqual(answers(other), expected, `${name}, in the other window`);
    // What a caller does with an answer stays its own.
    kept.profileSummary({ subjectId, maxItems: 10 }).listening_behavior.enduring_artists.length = 0;
    readingThrough = expected.latest;
  }
});

test("a new play or a Like does not read the whole history again", async (t) => {
  const { StatementSync } = await import("node:sqlite");
  const store = await openEphemeralListeningHistoryStore();
  t.after(() => store.close());
  const page = recentPage();
  const later = (hour) => ({ ...page, items: [{ ...page.items[0], played_at: `2026-08-29T0${hour}:30:00.000Z` }] });
  store.ingest(projectSpotifyRecentActivity({ subjectId, page, capturedAt }));
  let rowsRead = 0;
  const all = StatementSync.prototype.all;
  t.mock.method(StatementSync.prototype, "all", function (...values) {
    const rows = all.apply(this, values);
    if (/FROM listening_events e\b/u.test(this.sourceSQL) && /AS event_json/u.test(this.sourceSQL)) rowsRead += rows.length;
    return rows;
  });
  const openTaste = () => {
    for (const maxItems of [1, 10, 50]) store.profileSummary({ subjectId, maxItems });
    const [artist] = store.profileSummary({ subjectId }).listening_behavior.enduring_artists;
    store.explainProfileEvidence({ subjectId, evidenceId: artist.evidence_id });
    return artist.play_count;
  };
  assert.equal(openTaste(), 2);
  assert.equal(rowsRead, 2);
  assert.equal(store.listeningDays({ subjectId }).artists[0].plays, 2);
  assert.equal(rowsRead, 2, "the daily record reads the plays already kept");
  assert.equal(openTaste(), 2);
  assert.equal(rowsRead, 2, "opening Taste again reads no play");
  store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Pink Floyd", stance: "like", occurredAt: capturedAt, recordedAt: capturedAt });
  openTaste();
  assert.equal(rowsRead, 2, "a Like reads no play");
  store.ingest(projectSpotifyRecentActivity({ subjectId, page: later(4), capturedAt }));
  rowsRead = 0;
  assert.equal(openTaste(), 3);
  assert.equal(rowsRead, 1, "a new play reads one");
});

test("a history read ahead in steps gives the answers a direct read gives, and a play saved meanwhile is never missed", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-read-ahead-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = async () => {
    const store = await openListeningHistoryStore({ databasePath: path.join(root, "history.sqlite") });
    t.after(() => store.close());
    return store;
  };
  const store = await open();
  // More plays than one page holds, so a pause falls in the middle of the history.
  store.ingestImport(projectSpotifyExtendedStreamingHistory({ subjectId, capturedAt, archiveSha256: "a".repeat(64), archiveSizeBytes: 2048,
    memberNames: ["Streaming_History_Audio_2024.json"], records: Array.from({ length: 4_500 }, (_, index) => ({
      ts: new Date(Date.UTC(2024, 0, 1, 0, index * 5)).toISOString().replace(".000", ""), ms_played: 150_000 + index,
      master_metadata_track_name: `Piece ${index % 90}`, master_metadata_album_artist_name: `Artist ${index % 9}`,
      master_metadata_album_album_name: "Harbor", spotify_track_uri: `spotify:track:${String(index % 90).padStart(22, "0")}`,
      shuffle: false, skipped: index % 7 === 0, offline: false, incognito_mode: false })) }));
  const answers = (source) => ({ summary: source.profileSummary({ subjectId, maxItems: 10 }), days: source.listeningDays({ subjectId }), coverage: source.listeningCoverage({ subjectId }),
    catalog: source.profileCatalog({ subjectId, readingThrough: "2024-01-05T00:00:00.000Z" }), revision: source.profileEvidenceRevision({ subjectId }) });
  const saveReading = (source) => {
    const reading = { coverage: { coverage: { latest_played_at: "2024-01-05T00:00:00.000Z" } } };
    const database = new DatabaseSync(path.join(root, "history.sqlite"));
    database.prepare("INSERT INTO listener_profile_revisions VALUES ('reading', ?, 1, 'digest', ?)").run(subjectId, JSON.stringify(reading));
    database.close();
    return source;
  };
  const ahead = saveReading(await open());
  const expected = answers(await open());
  assert.equal(await ahead.readAhead({ subjectId }), true);
  assert.deepEqual(answers(ahead), expected);
  const daily = await open();
  assert.equal(daily.subjectDataState({ subjectId }), "ready");
  assert.deepEqual(await daily.readListeningDays({ subjectId }), expected.days);
  assert.equal(daily.subjectDataState({ subjectId: "00000000-0000-4000-8000-000000000001" }), "empty");

  const interrupted = await open();
  const reading = interrupted.readAhead({ subjectId });
  await new Promise((resolve) => setImmediate(resolve));
  store.ingest(projectSpotifyRecentActivity({ subjectId, page: recentPage(), capturedAt }));
  assert.equal(await reading, false, "the read stops when another window saves a play");
  const latest = answers(await open());
  assert.notDeepEqual(latest, expected);
  assert.deepEqual(answers(interrupted), latest);
  assert.deepEqual(answers(ahead), latest);

  const stopped = await open();
  assert.equal(await stopped.readAhead({ subjectId, signal: AbortSignal.abort() }), false);
  // A reply that comes while the history is read waits for the same read, and keeps it going when the
  // one that started it no longer wants it.
  const shared = await open();
  const leaving = new AbortController();
  const [first, second] = [shared.readAhead({ subjectId, signal: leaving.signal }), shared.readAhead({ subjectId })];
  leaving.abort();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(await shared.readAhead({ subjectId, signal: AbortSignal.abort() }), true, "a history already read needs no other read");
  assert.deepEqual(answers(shared), latest);
  // Counts leave out checking the saved reading, unless someone who wants it joins.
  const counting = await open();
  assert.equal(await counting.readAhead({ subjectId, checkReading: false }), true);
  assert.equal(await counting.readAhead({ subjectId, signal: AbortSignal.abort() }), false, "the saved reading is still to check");
  assert.deepEqual(answers(counting), latest);
  const joined = await open();
  assert.deepEqual(await Promise.all([joined.readAhead({ subjectId, checkReading: false }), joined.readAhead({ subjectId })]), [true, true]);
  assert.equal(await joined.readAhead({ subjectId, signal: AbortSignal.abort() }), true, "the shared read checked the saved reading");
  const closing = await open();
  const last = closing.readAhead({ subjectId });
  closing.close();
  assert.equal(await last, false, "closing the store ends the read");
});

test("private-session plays stay out of recent attention and the daily Taste record", async t => {
  const store = await openEphemeralListeningHistoryStore();
  t.after(() => store.close());
  const records = [
    ["Hidden Current", true], ["Quay Vectors", false], ["Harbor Draft", null],
  ].map(([artist, incognito], index) => ({
    ts: new Date(2026, 7, 20 + index, 12).toISOString(), ms_played: 150_000,
    master_metadata_track_name: `Piece ${index}`, master_metadata_album_artist_name: artist,
    master_metadata_album_album_name: "Harbor", spotify_track_uri: `spotify:track:${String(index + 1).repeat(22)}`,
    shuffle: false, skipped: false, offline: false, incognito_mode: incognito,
  }));
  store.ingestImport(projectSpotifyExtendedStreamingHistory({
    subjectId, capturedAt, archiveSha256: "a".repeat(64), archiveSizeBytes: 2048,
    memberNames: ["Streaming_History_Audio_2026.json"], records,
  }));

  const recent = store.recentAttention({ subjectId, now: Date.parse(capturedAt) });
  const daily = store.listeningDays({ subjectId });
  assert.equal(recent.plays, 2);
  for (const rows of [recent.top_artists, daily.artists]) {
    assert.deepEqual(Object.fromEntries(rows.map(row => [row.name, row.plays])), { "Quay Vectors": 1, "Harbor Draft": 1 });
  }
  assert.deepEqual(daily.days, [["2026-08-21", 1], ["2026-08-22", 1]]);
});

test("recent attention reads whole local days, so it reads the same all day", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-recent-attention-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({ databasePath: path.join(root, "listening-history.sqlite") });
  context.after(() => store.close());
  store.ingest(projectSpotifyRecentActivity({ subjectId, page: recentPage(), capturedAt }));

  const morning = store.recentAttention({ subjectId, now: new Date(2026, 8, 10, 9, 5).getTime() });
  const evening = store.recentAttention({ subjectId, now: new Date(2026, 8, 10, 21, 40).getTime() });
  assert.deepEqual(evening, morning);
  // Today and the 27 days before it, as local dates like the listener clock's.
  assert.equal(morning.from_date, "2026-08-14");
  assert.equal(morning.through_date, "2026-09-10");
  assert.equal(morning.plays, 2);
  assert.deepEqual(morning.top_artists.map((artist) => artist.name), ["Pink Floyd"]);

  const later = store.recentAttention({ subjectId, now: new Date(2026, 8, 30, 12).getTime() });
  assert.equal(later.plays, 0);
});

test("recent attention stops at the next local midnight on 23-hour and 25-hour days", async t => {
  const store = await openEphemeralListeningHistoryStore();
  t.after(() => store.close());
  const previousZone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });

  for (const [day, nextMidnight, digest] of [
    ["2026-03-08", "2026-03-09T07:00:00.000Z", "a"],
    ["2026-11-01", "2026-11-02T08:00:00.000Z", "b"],
  ]) {
    const midnight = Date.parse(nextMidnight);
    const stamp = seconds => new Date(midnight + seconds * 1000).toISOString();
    const rows = [["Evening Keys", -1], ["Midnight Ferry", 0], ["Next Signal", 120]].map(([name, seconds]) =>
      ({ id: name, artist: name, title: name, occurredAt: stamp(seconds), member: "history" }));
    store.ingestImport(prepareMusicBundle({ provider: "lastfm", subjectId, capturedAt: stamp(180),
      digest: digest.repeat(64), size: 300, members: ["history"], rows }).bundle);
    store.recordMoondogSuggestions({ entries: [{ service: "spotify", action: "play", title: "Next Signal",
      artists: ["Next Signal"], requestedAt: stamp(60) }] });

    const today = store.recentAttention({ subjectId, now: midnight - 12 * 60 * 60 * 1000 });
    assert.equal(today.through_date, day);
    assert.deepEqual([today.plays, today.top_artists.map(artist => artist.name), today.moondog_started_plays ?? 0],
      [1, ["Evening Keys"], 0]);
    const tomorrow = store.recentAttention({ subjectId, now: midnight });
    assert.deepEqual([tomorrow.plays, tomorrow.moondog_started_plays], [2, 1]);
  }
});

test("listening history path follows the private Moondog state root", () => {
  assert.equal(
    resolveListeningHistoryPath({ MOONDOG_STATE_HOME: "/tmp/moondog-state" }),
    path.join("/tmp/moondog-state", "listening-history.sqlite"),
  );
  assert.equal(
    resolveListeningHistoryPath({ XDG_STATE_HOME: "/tmp/xdg-state" }),
    path.join("/tmp/xdg-state", "moondog", "listening-history.sqlite"),
  );
  assert.throws(
    () => resolveListeningHistoryPath({ MOONDOG_STATE_HOME: "relative" }),
    /absolute path/u,
  );
});

test("archive previews use the real Spotify replacements and Last.fm mirrors without changing the saved history", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-archive-impact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "fictional ? # music.sqlite");
  const options = { databasePath: process.platform === "win32" ? path.join(root, "fictional # music.sqlite") : databasePath };
  const artist = "Fictional Transit";
  const account = projectSpotifyAccountDataHistory({ subjectId, capturedAt, archiveSha256: "1".repeat(64), archiveSizeBytes: 700,
    memberNames: ["StreamingHistory_music_0.json"], records: [
      { endTime: "2026-08-10 04:00", artistName: artist, trackName: "Amber Loop", msPlayed: 30_000 },
    ] });
  const listenbrainz = projectListenBrainzHistory({ subjectId, capturedAt, fileSha256: "2".repeat(64), fileSizeBytes: 300,
    memberName: "listens.json", document: { listen_type: "import", payload: [
      { listened_at: Date.parse("2026-08-11T04:00:00Z") / 1_000, track_metadata: { artist_name: artist, track_name: "Blue Loop" } },
    ] } });
  const lastfm = prepareMusicBundle({ provider: "lastfm", subjectId, capturedAt, digest: "3".repeat(64), size: 300,
    members: ["lastfm-scrobbles.json"], fileName: "fictional", rows: [
      { id: "copper", title: "Copper Loop", artist, occurredAt: "2026-08-12T04:00:00.000Z", member: "lastfm-scrobbles.json" },
    ] }).bundle;
  const extended = projectSpotifyExtendedStreamingHistory({ subjectId, capturedAt, archiveSha256: "4".repeat(64), archiveSizeBytes: 1_000,
    memberNames: ["Streaming_History_Audio_2026.json"], records: [
      ["Amber Loop", "2026-08-10T04:00:42Z", 30_000], ["Blue Loop", "2026-08-11T04:00:40Z", 40_000],
      ["Copper Loop", "2026-08-12T04:01:00Z", 60_000], ["Dawn Loop", "2026-08-09T04:00:20Z", 20_000],
    ].map(([title, ts, ms_played], index) => ({
      ts, ms_played, master_metadata_track_name: title, master_metadata_album_artist_name: artist,
      spotify_track_uri: `spotify:track:${String(index + 1).repeat(22)}`, shuffle: null, skipped: null, offline: null, incognito_mode: null,
    })) });
  const stateDirectory = path.join(root, "new local state");
  const empty = await compareListeningImport(extended, { environment: { MOONDOG_STATE_HOME: stateDirectory } });
  assert.deepEqual([empty.state, empty.before, empty.firstImportedAt, empty.insertedEvents], ["exact", { earliest: null, latest: null }, null, 4]);
  await assert.rejects(stat(stateDirectory), { code: "ENOENT" });
  const store = await openListeningHistoryStore(options);
  t.after(() => store.close());
  for (const source of [account, listenbrainz, lastfm]) store.ingestImport(source);
  const observer = new DatabaseSync(options.databasePath, { readOnly: true });
  t.after(() => observer.close());
  const version = observer.prepare("PRAGMA data_version");
  const beforeVersion = version.get().data_version;
  const impact = await compareListeningImport(extended, options);
  assert.equal(version.get().data_version, beforeVersion);
  assert.equal(store.importSourceHistory({ subjectId }).total, 3);
  assert.deepEqual(impact, {
    state: "exact", alreadyImported: false, firstImportedAt: null, archiveCoverage: "none", sourceRecordsAlreadyStored: 0,
    before: { earliest: "2026-08-10T04:00:00.000Z", latest: "2026-08-12T04:00:00.000Z" },
    after: { earliest: "2026-08-09T04:00:20.000Z", latest: "2026-08-12T04:01:00.000Z" },
    insertedEvents: 4, duplicateEvents: 0, supersededEvents: 1, mirroredEvents: 1, effectiveEventDelta: 2, insertedProfileEvidence: 0, newListeningDays: 1,
  });
  const saved = store.ingestImport(extended);
  assert.deepEqual([saved.inserted_events, saved.duplicate_events, saved.superseded_events, saved.mirrored_events, saved.effective_event_delta],
    [impact.insertedEvents, impact.duplicateEvents, impact.supersededEvents, impact.mirroredEvents, impact.effectiveEventDelta]);
  assert.equal(store.status().effective_listening_events, 5);
  const repeat = await compareListeningImport(extended, options);
  assert.equal(repeat.newListeningDays, 0);
  assert.deepEqual([repeat.state, repeat.archiveCoverage, repeat.firstImportedAt, repeat.sourceRecordsAlreadyStored,
    repeat.insertedEvents, repeat.effectiveEventDelta, repeat.after], ["exact", "complete", saved.imported_at, 4, 0, 0, impact.after]);
});

const accountExport = (hash, rows) => projectSpotifyAccountDataHistory({ subjectId, capturedAt, archiveSha256: hash.repeat(64), archiveSizeBytes: 700,
  memberNames: ["StreamingHistory_music_0.json"],
  records: rows.map(([endTime, trackName, artistName, msPlayed]) => ({ endTime, trackName, artistName, msPlayed })) });
const extendedExport = (hash, rows) => projectSpotifyExtendedStreamingHistory({ subjectId, capturedAt, archiveSha256: hash.repeat(64), archiveSizeBytes: 1_000,
  memberNames: ["Streaming_History_Audio_2026.json"], records: rows.map(([ts, title, artist, ms_played]) => ({
    ts, ms_played, master_metadata_track_name: title, master_metadata_album_artist_name: artist,
    spotify_track_uri: `spotify:track:${Buffer.from(title).toString("hex").padEnd(22, "0").slice(0, 22)}`, shuffle: null, skipped: null, offline: null, incognito_mode: null })) });
const countedPlays = (store) => store.subjectDataStatus({ subjectId }).effective_listening_events;

const spelledApart = {
  account: accountExport("1", [
    ["2026-08-01 10:00", "Numb", "JA\u0178-Z", 201_001],
    ["2026-08-01 10:10", "晴天", "周杰伦", 202_002],
    ["2026-08-01 10:20", "Amber Loop - 2014 Remaster", "Fictional Transit", 203_003],
    ["2026-08-01 10:30", "Blue Loop", "Second Name", 204_004],
    ["2026-08-01 10:40", "Copper Loop", "Fictional Transit", 205_005],
  ]),
  extended: extendedExport("2", [
    ["2026-08-01T10:00:00Z", "Numb", "JAY-Z", 201_001],
    ["2026-08-01T10:10:59Z", "晴天", "周杰倫", 202_002],
    ["2026-08-01T10:20:30Z", "Amber Loop (2014 Remaster)", "Fictional Transit & Co", 203_003],
    ["2026-08-01T10:30:30Z", "Blue Loop", "First Name", 204_004],
    ["2026-08-01T10:40:30Z", "Copper Loop", "Fictional Transit", 205_005],
  ]),
};

test("a play both Spotify exports hold under different spellings counts once, whichever came first", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-spotify-spellings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [first, second] of [["account", "extended"], ["extended", "account"]]) {
    const options = { databasePath: path.join(root, `${first}.sqlite`) };
    const store = await openListeningHistoryStore(options);
    t.after(() => store.close());
    store.ingestImport(spelledApart[first]);
    const impact = await compareListeningImport(spelledApart[second], options);
    const receipt = store.ingestImport(spelledApart[second]);
    assert.deepEqual([receipt.inserted_events, receipt.superseded_events, receipt.mirrored_events, receipt.effective_event_delta], [5, 1, 4, 0], first);
    assert.deepEqual([impact.insertedEvents, impact.supersededEvents, impact.mirroredEvents, impact.effectiveEventDelta], [5, 1, 4, 0], first);
    assert.equal(store.importSourceHistory({ subjectId }).items[0].mirroredEvents, 4);
    assert.equal(countedPlays(store), 5);
    assert.equal(store.status().listening_events, 10, "nothing is deleted");
    const database = new DatabaseSync(options.databasePath, { readOnly: true });
    t.after(() => database.close());
    const kinds = database.prepare(`SELECT DISTINCT json_extract(m.record_json, '$.provenance.external_ref.entity_type') AS mirror,
      json_extract(o.record_json, '$.provenance.external_ref.entity_type') AS original FROM listening_event_mirrors l
      JOIN listening_events m ON m.listening_event_id = l.mirror_event_id JOIN listening_events o ON o.listening_event_id = l.original_event_id`).all();
    assert.deepEqual(kinds.map((row) => ({ ...row })), [{ mirror: "spotify.account_data.play_history", original: "spotify.extended_history.play" }]);
    for (const again of ["account", "extended"]) {
      const repeat = store.ingestImport(spelledApart[again]);
      assert.deepEqual([repeat.mirrored_events, repeat.superseded_events, repeat.effective_event_delta], [undefined, 0, 0]);
    }
    assert.equal(countedPlays(store), 5);
  }
});

test("Spotify plays that only might be the same are both counted", async t => {
  const at = "2026-08-01 10:00";
  const extended = (second, title = "Amber Loop", artist = "Fictional Transit", ms = 200_000) => [`2026-08-01T10:${second}Z`, title, artist, ms];
  for (const [name, account, other, expected] of [
    ["another length", [[at, "Amber", "Fictional Transit", 200_001]], [extended("00:30")], 2],
    ["no length", [[at, "Amber", "Fictional Transit", 0]], [extended("00:30", "Amber Loop", "Fictional Transit", 0)], 2],
    ["the next minute", [[at, "Amber", "Fictional Transit", 200_000]], [extended("01:00")], 2],
    ["the minute before", [[at, "Amber", "Fictional Transit", 200_000]], [["2026-08-01T09:59:59Z", "Amber Loop", "Fictional Transit", 200_000]], 2],
    ["neither name alike", [[at, "Amber", "Someone Else", 200_000]], [extended("00:30")], 2],
    ["names of signs alone", [[at, "!!!", "???", 200_000]], [extended("00:30", "***", "...")], 2],
    ["two possible Extended plays", [[at, "Amber", "Fictional Transit", 200_000]], [extended("00:10"), extended("00:50")], 3],
    ["two possible Account Data plays", [[at, "Amber", "Fictional Transit", 200_000], [at, "Loop", "Fictional Transit", 200_000]], [extended("00:30")], 3],
    ["a partner already matched exactly", [[at, "Amber Loop", "Fictional Transit", 200_000], [at, "Amber", "Fictional Transit", 200_000]], [extended("00:30")], 2],
  ]) {
    for (const accountFirst of [true, false]) {
      const store = await openEphemeralListeningHistoryStore();
      t.after(() => store.close());
      const bundles = [accountExport("1", account), extendedExport("2", other)];
      for (const bundle of accountFirst ? bundles : bundles.toReversed()) store.ingestImport(bundle);
      assert.equal(countedPlays(store), expected, `${name}, Account Data ${accountFirst ? "first" : "second"}`);
    }
  }
});

test("an exact Spotify match found later replaces a pair made by spelling, and every count stays true", async t => {
  const store = await openEphemeralListeningHistoryStore();
  t.after(() => store.close());
  const change = (bundle) => {
    const before = countedPlays(store);
    const receipt = store.ingestImport(bundle);
    assert.equal(receipt.effective_event_delta, countedPlays(store) - before);
    assert.equal(store.importSourceHistory({ subjectId }).items[0].effectiveEventDelta, receipt.effective_event_delta);
    return receipt;
  };
  const account = accountExport("1", [["2026-08-01 10:00", "Amber Loop", "Fictional Transit", 200_000]]);
  const live = ["2026-08-01T10:00:10Z", "Amber Loop (Live)", "Fictional Transit", 200_000];
  change(account);
  assert.equal(change(extendedExport("2", [live])).mirrored_events, 1);
  assert.equal(countedPlays(store), 1);
  // A fuller export also holds the play under the very same names.
  assert.equal(change(extendedExport("3", [live, ["2026-08-01T10:00:50Z", "Amber Loop", "Fictional Transit", 200_000]])).effective_event_delta, 1);
  assert.equal(countedPlays(store), 2);
  for (const bundle of [account, extendedExport("2", [live])]) assert.equal(change(bundle).effective_event_delta, 0);
  assert.equal(countedPlays(store), 2);
});

test("a history from before spellings were compared is corrected once when it is opened", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-spotify-spellings-repair-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { databasePath: path.join(root, "history.sqlite") };
  const store = await openListeningHistoryStore(options);
  store.ingestImport(spelledApart.account);
  store.ingestImport(spelledApart.extended);
  store.close();
  const database = new DatabaseSync(options.databasePath);
  t.after(() => database.close());
  const links = () => database.prepare("SELECT mirror_event_id, original_event_id FROM listening_event_mirrors ORDER BY 1").all();
  const linked = links();
  const [byHand] = linked;
  // One pair is already linked, as a listener's own correction would have left it.
  database.prepare("DELETE FROM listening_event_mirrors WHERE mirror_event_id <> ?").run(byHand.mirror_event_id);
  database.exec("DELETE FROM listening_history_repairs WHERE repair_key = 'spotify_export_spellings'");
  const reopen = async () => {
    const opened = await openListeningHistoryStore(options);
    try { return countedPlays(opened); } finally { opened.close(); }
  };
  assert.equal(await reopen(), 5);
  assert.deepEqual(links(), linked);
  database.exec("DELETE FROM listening_event_mirrors");
  assert.equal(await reopen(), 9, "the correction does not run again");
});

test("a newly covered UTC date can fall inside unchanged listening bounds", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-import-covered-days-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { databasePath: path.join(root, "history.sqlite") };
  const store = await openListeningHistoryStore(options);
  t.after(() => store.close());
  const archive = (hash, times) => projectSpotifyAccountDataHistory({
    subjectId, capturedAt, archiveSha256: hash.repeat(64), archiveSizeBytes: 500, memberNames: ["StreamingHistory_music_0.json"],
    records: times.map(endTime => ({ endTime, artistName: "Fictional Transit", trackName: "Midnight Ferry", msPlayed: 35_000 })),
  });
  store.ingestImport(archive("1", ["2026-07-10 09:00", "2026-07-12 09:00"]));
  const gap = archive("2", ["2026-07-11 00:01", "2026-07-11 23:59"]);
  const impact = await compareListeningImport(gap, options);
  assert.equal(impact.state, "exact");
  assert.deepEqual(impact.after, impact.before);
  assert.deepEqual([impact.effectiveEventDelta, impact.newListeningDays], [2, 1]);
  store.ingestImport(gap);
  assert.equal((await compareListeningImport(gap, options)).newListeningDays, 0);
});

test("Quick compares its rolling page and optional library independently of an archive's first save", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-quick-impact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { databasePath: path.join(root, "history.sqlite") };
  const recent = projectSpotifyRecentActivity({ subjectId, capturedAt, page: recentPage() });
  const library = projectSpotifyLibrarySnapshot({ subjectId, capturedAt, snapshot: {
    saved_tracks: [], saved_albums: [], followed_artists: [{ id: "1234567890123456789012", name: "Glass Crossing" }],
    playlists: [], top_artists: {}, top_tracks: {},
  } }).bundle;
  const prepared = { subjectId, bundle: recent, libraryBundle: library };
  const store = await openListeningHistoryStore(options);
  t.after(() => store.close());
  store.ingest({ ...recent, listening_events: recent.listening_events.slice(0, 1) });
  const impact = await compareSpotifyQuickImport(prepared, options);
  assert.deepEqual([impact.state, impact.insertedEvents, impact.duplicateEvents, impact.insertedProfileEvidence,
    impact.archiveCoverage, impact.alreadyImported, impact.firstImportedAt], ["exact", 1, 1, 1, null, null, null]);
  assert.equal(store.importSourceHistory({ subjectId }).total, 0);
  const receipt = store.ingestSpotifyQuick({ subjectId, recentBundle: recent, libraryBundle: library });
  assert.deepEqual([receipt.effective_event_delta, receipt.inserted_profile_evidence], [impact.effectiveEventDelta, impact.insertedProfileEvidence]);
  const repeat = await compareSpotifyQuickImport(prepared, options);
  assert.deepEqual([repeat.effectiveEventDelta, repeat.duplicateEvents, repeat.insertedProfileEvidence, repeat.firstImportedAt], [0, 2, 0, null]);
});

test("comparison distinguishes a missing collection section and keeps exact-file evidence past its simulation limit", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-profile-impact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { databasePath: path.join(root, "history.sqlite") };
  const args = { subjectId, capturedAt, archiveSha256: "a".repeat(64), archiveSizeBytes: 900 };
  const listening = projectSpotifyAccountDataHistory({ ...args, memberNames: ["StreamingHistory_music_0.json"], records: [
    { endTime: "2026-08-10 04:00", artistName: "Fictional Transit", trackName: "Fog Line", msPlayed: 30_000 },
  ] });
  const profile = projectSpotifyAccountDataProfile({ ...args, documents: {
    "YourLibrary.json": { tracks: [{ track: "Fog Line", artist: "Fictional Transit", album: "Slate", uri: "spotify:track:1234567890123456789012" }],
      albums: [], artists: [] },
  } });
  const full = mergeSpotifyAccountProfile(listening, profile);
  let store = await openListeningHistoryStore(options);
  t.after(() => store.close());
  const initial = store.ingestImport(listening);
  store.close();
  const old = new DatabaseSync(options.databasePath);
  // A maintained older database has the evidence tables but predates receipt history and the mirror repair.
  old.exec("DROP TABLE listening_import_receipts; DROP TABLE listening_history_repairs; PRAGMA user_version = 6");
  old.close();
  const impact = await compareListeningImport(full, options);
  assert.deepEqual([impact.state, impact.archiveCoverage, impact.insertedProfileEvidence, impact.effectiveEventDelta, impact.firstImportedAt],
    ["exact", "partial", 1, 0, initial.imported_at]);
  const verify = new DatabaseSync(options.databasePath, { readOnly: true });
  assert.equal(verify.prepare("PRAGMA user_version").get().user_version, 6);
  assert.equal(verify.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'listening_import_receipts'").get(), undefined);
  verify.close();
  store = await openListeningHistoryStore(options);
  assert.equal(store.ingestImport(full).inserted_profile_evidence, 1);
  const complete = await compareListeningImport(full, options);
  assert.deepEqual([complete.archiveCoverage, complete.insertedProfileEvidence, complete.duplicateEvents], ["complete", 0, 1]);
  const tooManyReferences = { ...full, track_refs: Array(100_001).fill(full.track_refs[0]) };
  const partial = await compareListeningImport(tooManyReferences, options);
  assert.deepEqual(partial, { state: "partial", reason: "comparison_limit", alreadyImported: true, firstImportedAt: initial.imported_at,
    archiveCoverage: "complete", sourceRecordsAlreadyStored: 1, before: complete.before });
  assert.equal(store.importSourceHistory({ subjectId }).total, 2);
});
