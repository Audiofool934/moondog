import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { prepareHistoryImport } from "../../src/profile/history-import.mjs";
import { listenerProfileDossier } from "../../src/profile/listener-profile-build.mjs";
import { compareListeningImport, openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import {
  listenBrainzHelpText,
  runListenBrainzCommand,
} from "../../src/surfaces/cli/listenbrainz-command.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const subjectId = "11111111-1111-4111-8111-111111111111";

const emberMsid = "96a404d6-5ffd-47ae-94e1-fc2b1230a56a";
const glassMsid = "ce5f4841-96f5-41c4-ba17-ed0b5ef1e7a3";
const glassMbid = "7d0d90b3-ab02-491c-9b84-40745bd13f07";
function exportedListen(index, msid, { mbid, seconds = 180 } = {}) {
  const glass = msid !== emberMsid;
  return { listened_at: 1_766_000_000 + index * 3600, recording_msid: msid,
    track_metadata: { artist_name: glass ? "Glass Arcade" : "Ember Coast", track_name: glass ? "Lamp Light" : "Small Hours",
      additional_info: { duration_played: seconds }, ...(mbid ? { mbid_mapping: { recording_mbid: mbid } } : {}) } };
}

async function fixtureFile(root, name, listens) {
  const filePath = path.join(root, name + ".json");
  await writeFile(filePath, JSON.stringify({ payload: { count: listens.length, user_id: "fixture", listens } }));
  return filePath;
}

function buildArtists(store) {
  const domain = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId });
  const dossier = listenerProfileDossier(domain.getProfileBuildContext().input);
  return dossier.lifetime_artists.map(({ name, play_count, distinct_tracks }) => [name, play_count, distinct_tracks]);
}

function captureStream() {
  let value = "";
  const stream = new PassThrough();
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    value += chunk;
  });
  stream.value = () => value;
  return stream;
}

function receipt() {
  return {
    state: "ready",
    source_key: "listenbrainz.listen_history",
    source_format: "listenbrainz_listen_json_v1",
    data_scope: "saved_listen_json_selection",
    import_batch_id: "22222222-2222-4222-8222-222222222222",
    archive_sha256: "a".repeat(64),
    input_records: 2,
    inserted_events: 2,
    duplicate_events: 0,
    inserted_track_refs: 2,
    superseded_events: 0,
    effective_event_delta: 2,
    cursor_after_ms: 1_740_000_000_000,
    earliest_occurred_at: "2025-01-01T00:00:00.000Z",
    latest_occurred_at: "2025-02-01T00:00:00.000Z",
    already_imported: false,
    profile_effects: "updated",
  };
}

test("ListenBrainz command imports exactly one local JSON file", async () => {
  const stdout = captureStream();
  const calls = [];
  const bundle = {
    track_refs: [
      { identity_status: "resolved" },
      { identity_status: "provisional" },
    ],
    listening_events: [{ played_ms: 180_000 }, {}],
  };
  const result = await runListenBrainzCommand({
    args: ["import-history", "/private/source.json", "--json"],
    stdout,
    subjectId,
    now: () => Date.parse("2026-09-02T06:00:00.000Z"),
    historyFileImporter: async (value) => {
      calls.push(["import", value]);
      return bundle;
    },
    historyStore: {
      ingestImport(value) {
        calls.push(["store", value]);
        return receipt();
      },
    },
  });

  assert.equal(result.provider, "listenbrainz");
  assert.equal(result.mapped_track_refs, 1);
  assert.equal(result.events_with_played_ms, 1);
  assert.equal(result.source_file_retained, false);
  assert.equal(result.direct_account_identifiers_retained, false);
  assert.deepEqual(calls[0], [
    "import",
    {
      filePath: "/private/source.json",
      subjectId,
      capturedAt: "2026-09-02T06:00:00.000Z",
    },
  ]);
  assert.deepEqual(calls[1], ["store", bundle]);
  assert.equal(stdout.value().includes("/private/source.json"), false);
  assert.deepEqual(JSON.parse(stdout.value()), result);
});

test("ListenBrainz command help and argument failures do not initialize storage", async () => {
  const stdout = captureStream();
  await runListenBrainzCommand({ args: ["help"], stdout });
  assert.equal(stdout.value().trim(), listenBrainzHelpText());
  assert.match(stdout.value(), /local and offline/iu);

  await assert.rejects(
    runListenBrainzCommand({ args: ["import-history"] }),
    /Usage: moondog listenbrainz import-history/iu,
  );
  await assert.rejects(
    runListenBrainzCommand({
      args: ["import-history", "one.json", "--json", "extra"],
    }),
    /--json option must appear once at the end/iu,
  );
});

test("real CLI persists ListenBrainz history idempotently and enables a provider-neutral Tasteprint", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listenbrainz-cli-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const configRoot = path.join(root, "config");
  const stateRoot = path.join(root, "state");
  const filePath = path.join(root, "listenbrainz-history.json");
  const source = JSON.stringify({
    payload: {
      count: 2,
      user_id: "PRIVATE_REAL_CLI_USER_SENTINEL",
      listens: [
        {
          listened_at: 1_735_689_600,
          recording_msid: "fd0cad33-ea33-453b-8155-1292379277db",
          user_name: "PRIVATE_REAL_CLI_USER_SENTINEL",
          track_metadata: {
            artist_name: "Portishead",
            track_name: "Roads",
            release_name: "Dummy",
            additional_info: {
              duration_ms: 305_000,
              duration_played: 240,
              origin_url: "https://private.example/real-cli-sentinel",
            },
            mbid_mapping: {
              recording_mbid: "30d08f4c-d825-4ae1-b79c-44242cddd7c0",
            },
          },
        },
        {
          listened_at: 1_738_368_000,
          track_metadata: {
            artist_name: "Björk",
            track_name: "Jóga",
          },
        },
      ],
    },
  });
  await writeFile(filePath, source, { mode: 0o600 });
  const before = await stat(filePath);
  const environment = {
    ...process.env,
    MOONDOG_CONFIG_HOME: configRoot,
    MOONDOG_STATE_HOME: stateRoot,
    MOONDOG_APPLE_IMPORTS_ROOT: path.join(root, "missing-apple-imports"),
    MOONDOG_APPLE_PROJECTION_PATH: path.join(root, "missing-apple.sqlite"),
    NO_COLOR: "1",
  };
  const run = (args) =>
    execFileAsync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        path.join(repositoryRoot, "scripts/moondog.mjs"),
        ...args,
      ],
      {
        cwd: repositoryRoot,
        env: environment,
        encoding: "utf8",
        timeout: 30_000,
      },
    );

  const first = JSON.parse(
    (await run(["listenbrainz", "import-history", filePath, "--json"]))
      .stdout,
  );
  const second = JSON.parse(
    (await run(["listenbrainz", "import-history", filePath, "--json"]))
      .stdout,
  );
  const taste = JSON.parse((await run(["taste", "--json"])).stdout);
  const after = await stat(filePath);

  assert.equal(first.inserted_events, 2);
  assert.equal(first.mapped_track_refs, 1);
  assert.equal(first.events_with_played_ms, 1);
  assert.equal(first.already_imported, false);
  assert.equal(second.inserted_events, 0);
  assert.equal(second.already_imported, true);
  assert.equal(taste.profile_version, "profile-projection/listening-history/1");
  assert.equal(taste.coverage.effective_listening_events, 2);
  assert.equal(taste.coverage.events_with_played_duration, 1);
  assert.deepEqual(taste.listening_source.providers, ["listenbrainz"]);
  assert.deepEqual(
    taste.listening_behavior.repeat_tracks.map(({ label, play_count }) => [label, play_count]),
    [["Jóga", 1], ["Roads", 1]],
    "one track has no duration, so the two single plays tie and sort by title",
  );
  assert.equal(
    JSON.stringify({ first, second, taste }).includes(
      "PRIVATE_REAL_CLI_USER_SENTINEL",
    ),
    false,
  );
  assert.equal(
    JSON.stringify({ first, second, taste }).includes("private.example"),
    false,
  );
  assert.equal(before.size, after.size);
  assert.equal(before.mtimeMs, after.mtimeMs);
});

test("a server recording mapping preserves the same listens in the preview, receipt and first-build dossier", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listenbrainz-mapping-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const rows = [emberMsid, glassMsid, emberMsid, glassMsid, emberMsid, glassMsid, emberMsid];
  const plain = await fixtureFile(root, "before", rows.map((msid, index) => exportedListen(index, msid)));
  const mapped = await fixtureFile(root, "mapped", rows.map((msid, index) => exportedListen(index, msid, { mbid: msid === glassMsid ? glassMbid : null })));
  const expectedArtists = [["Ember Coast", 4, 1], ["Glass Arcade", 3, 1]];
  for (const [first, second] of [[plain, mapped], [mapped, plain]]) {
    const databasePath = path.join(root, path.basename(first) + ".sqlite");
    const store = await openListeningHistoryStore({ databasePath });
    try {
      const commit = (file, stdout = captureStream()) => runListenBrainzCommand({
        args: ["import-history", file], historyStore: store, stdout, subjectId,
      });
      assert.equal((await commit(first)).effective_event_delta, 7);
      const { bundle } = await prepareHistoryImport({ filePath: second, subjectId });
      const preview = await compareListeningImport(bundle, { databasePath });
      assert.deepEqual([preview.state, preview.insertedEvents, preview.duplicateEvents, preview.supersededEvents, preview.effectiveEventDelta],
        ["exact", 0, 7, 0, 0]);
      assert.equal(preview.upgradedRecordingEvents, first === plain ? 3 : undefined);
      assert.deepEqual(buildArtists(store), expectedArtists, "preview leaves the existing seven listens intact");
      const stdout = captureStream();
      const receipt = await commit(second, stdout);
      assert.deepEqual([receipt.inserted_events, receipt.duplicate_events, receipt.superseded_events, receipt.effective_event_delta], [0, 7, 0, 0]);
      assert.equal(receipt.upgraded_recording_events ?? 0, first === plain ? 3 : 0);
      assert.match(stdout.value(), /Change in play count 0/u);
      assert.deepEqual(buildArtists(store), expectedArtists);
      const recording = store.profileCatalog({ subjectId }).sections.history_tracks.find(row => row.label === "Lamp Light");
      assert.equal(recording.identity_status, "resolved");
      const repeat = await commit(second);
      assert.deepEqual([repeat.inserted_events, repeat.duplicate_events, repeat.superseded_events, repeat.effective_event_delta], [0, 7, 0, 0]);
    } finally { store.close(); }

    const checked = await openListeningHistoryStore({ databasePath });
    try {
      assert.deepEqual(buildArtists(checked), expectedArtists);
      assert.deepEqual(checked.importSourceHistory({ subjectId }).items.map(row => row.effectiveEventDelta), [0, 0, 7]);
    } finally { checked.close(); }
  }
});

test("ListenBrainz mapping reconciliation preserves repeated plays and requires the source recording and played duration", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listenbrainz-distinct-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  const store = await openListeningHistoryStore({ databasePath });
  context.after(() => store.close());
  const otherMsid = "fde8436d-9002-45e1-8291-52e995c8cc20";
  const plain = (index, settings) => exportedListen(index, glassMsid, settings);
  const mapped = (index, msid = glassMsid) => exportedListen(index, msid, { mbid: glassMbid });
  // The file itself reported both identities at hour 4, so both count.
  const first = await fixtureFile(root, "first", [plain(0), plain(0), plain(1, { seconds: 90 }), plain(2), plain(3), plain(4), mapped(4)]);
  const second = await fixtureFile(root, "second", [mapped(0), mapped(0), mapped(1), mapped(2, otherMsid), mapped(3, null), mapped(4)]);
  for (const [filePath, added] of [[first, 7], [second, 3]]) {
    const { bundle } = await prepareHistoryImport({ filePath, subjectId });
    const receipt = store.ingestImport(bundle);
    assert.equal(receipt.effective_event_delta, added);
  }
  assert.equal(store.profileSummary({ subjectId }).coverage.effective_listening_events, 10);
});

test("opening a pre-fix ListenBrainz database reconciles its stored variants and preserves the original receipts", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listenbrainz-upgrade-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  const plain = exportedListen(0, glassMsid);
  const rich = exportedListen(0, glassMsid, { mbid: glassMbid });
  const prepare = async (name, records) => (await prepareHistoryImport({ filePath: await fixtureFile(root, name, records), subjectId })).bundle;
  const early = await prepare("early", [plain, exportedListen(1, emberMsid)]);
  const later = await prepare("later", [rich]);
  // Earlier builds derived the event ID from the server MBID. The current
  // reader still uses that same ID when a mapped recording has no source MSID.
  const [oldId] = (await prepare("old-identity", [{ ...rich, recording_msid: null }])).listening_events;
  const record = later.listening_events[0];
  record.listening_event_id = oldId.listening_event_id;
  record.deduplication_key = oldId.deduplication_key;
  record.provenance.external_ref = oldId.provenance.external_ref;
  record.extensions = { "listenbrainz.recording_msid": null };
  const prior = await openListeningHistoryStore({ databasePath });
  try {
    assert.equal(prior.ingestImport(early).effective_event_delta, 2);
    assert.equal(prior.ingestImport(later).effective_event_delta, 1);
  } finally { prior.close(); }
  const db = new DatabaseSync(databasePath);
  try {
    db.exec(`DELETE FROM listening_history_repairs WHERE repair_key LIKE 'listenbrainz_recording_mapping:%';
      UPDATE listening_events SET record_json = json_remove(record_json, '$.extensions')`);
  } finally { db.close(); }
  for (let open = 0; open < 2; open += 1) {
    const repaired = await openListeningHistoryStore({ databasePath });
    try {
      assert.deepEqual(buildArtists(repaired), [["Ember Coast", 1, 1], ["Glass Arcade", 1, 1]]);
      assert.deepEqual(repaired.importSourceHistory({ subjectId }).items.map(row => row.effectiveEventDelta), [1, 2]);
    } finally { repaired.close(); }
  }
});

test("a narrow mapped export resolves that recording in older and later listens without changing their count", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listenbrainz-narrow-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({ databasePath: path.join(root, "history.sqlite") });
  context.after(() => store.close());
  const plain = index => exportedListen(index, glassMsid);
  const mapped = index => exportedListen(index, glassMsid, { mbid: glassMbid });
  for (const [name, rows, added, total] of [
    ["unmapped", [plain(0), plain(1), plain(2)], 3, 3],
    ["one-mapping", [mapped(1)], 0, 3],
    ["later", [plain(3)], 1, 4],
    ["two-at-once", [plain(1), mapped(1)], 1, 5],
    ["both-again", [mapped(1), plain(1)], 0, 5],
  ]) {
    const { bundle } = await prepareHistoryImport({ filePath: await fixtureFile(root, name, rows), subjectId });
    assert.equal(store.ingestImport(bundle).effective_event_delta, added);
    assert.deepEqual(buildArtists(store), [["Glass Arcade", total, 1]]);
    const [track] = store.profileCatalog({ subjectId }).sections.history_tracks;
    assert.equal(track.identity_status, name === "unmapped" ? "provisional" : "resolved");
  }
});

test("a shared legacy recording keeps distinct source listens until its exact archive identifies each occurrence", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listenbrainz-msids-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  const other = "fde8436d-9002-45e1-8291-52e995c8cc20";
  const mapped = (index, msid) => exportedListen(index, msid, { mbid: glassMbid });
  const plainRows = [1, 2, 2].map(index => exportedListen(index, glassMsid));
  // A and B share the MBID. At hour 1 plain A and mapped B are distinct.
  // At hour 2 the mapped export reports B, A, A in that file order.
  const mappedRows = [mapped(0, glassMsid), mapped(1, other), mapped(2, other), mapped(2, glassMsid), mapped(2, glassMsid)];
  const prepare = async (name, rows) => (await prepareHistoryImport({
    subjectId, filePath: await fixtureFile(root, name, rows), capturedAt: "2026-09-02T06:00:00.000Z",
  })).bundle;
  const plain = await prepare("plain", plainRows);
  const original = await prepare("mapped", mappedRows);
  // The old reader used only the MBID to derive these event IDs and ordinals.
  const { listening_events: oldEvents } = await prepare("old-ids", mappedRows.map(row => ({ ...row, recording_msid: null })));
  for (const event of oldEvents) event.provenance.import_batch_id = original.import_batch.import_batch_id;
  const seed = await openListeningHistoryStore({ databasePath });
  try {
    assert.equal(seed.ingestImport(plain).inserted_events, 3);
    assert.equal(seed.ingestImport({ ...original, listening_events: oldEvents }).inserted_events, 5);
  } finally { seed.close(); }
  const db = new DatabaseSync(databasePath);
  try {
    db.exec(`DELETE FROM listening_history_repairs WHERE repair_key LIKE 'listenbrainz_%';
      UPDATE listening_events SET record_json = json_remove(record_json, '$.extensions')`);
  } finally { db.close(); }
  const store = await openListeningHistoryStore({ databasePath });
  t.after(() => store.close());
  const total = () => store.profileSummary({ subjectId }).coverage.effective_listening_events;
  assert.equal(total(), 8, "another occurrence's TrackRef cannot remove a listen on open");
  const impact = await compareListeningImport(original, { databasePath });
  assert.equal(impact.state, "exact");
  assert.equal(impact.alreadyImported, true);
  assert.equal(impact.effectiveEventDelta, -2);
  assert.equal(total(), 8, "preview leaves the saved history intact");
  const saved = store.ingestImport(original);
  assert.deepEqual([saved.already_imported, saved.inserted_events, saved.superseded_events, saved.effective_event_delta], [true, 0, 2, -2]);
  assert.equal(total(), 6);
  assert.equal(store.ingestImport(original).effective_event_delta, 0);
  const inspect = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const msid = inspect.prepare(`SELECT json_extract(record_json, '$.extensions."listenbrainz.legacy_recording_msid"') AS msid
      FROM listening_events WHERE listening_event_id = ?`);
    assert.deepEqual(oldEvents.map(event => msid.get(event.listening_event_id).msid), mappedRows.map(row => row.recording_msid));
    const counts = inspect.prepare("SELECT inserted_events, superseded_events FROM listening_import_receipts ORDER BY receipt_id").all();
    assert.deepEqual(counts.map(row => [row.inserted_events, row.superseded_events]), [[3, 0], [5, 0], [0, 2], [0, 0]]);
  } finally { inspect.close(); }
});
