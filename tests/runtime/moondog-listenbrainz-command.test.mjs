import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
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

function preparer(root) {
  return async (name, rows) => (await prepareHistoryImport({
    subjectId, filePath: await fixtureFile(root, name, rows), capturedAt: "2026-09-02T06:00:00.000Z",
  })).bundle;
}

// 0.4.0-beta.3 keyed each mapped listen on its MusicBrainz recording alone and
// wrote no extensions. Preparing the rows without an MSID gives those keys.
async function mainEraBundle(prepare, mappedRows, bundle) {
  const { listening_events: events } = await prepare("main-era", mappedRows.map(row => ({ ...row, recording_msid: null })));
  for (const event of events) {
    delete event.extensions;
    event.provenance.import_batch_id = bundle.import_batch.import_batch_id;
  }
  return { ...bundle, listening_events: events };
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

test("the direct import says how many listens it left out", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listenbrainz-left-out-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const unusable = { listened_at: null, track_metadata: {} };
  const file = await fixtureFile(root, "mixed", [exportedListen(0, emberMsid), ...Array(5).fill(unusable)]);
  const store = await openListeningHistoryStore({ databasePath: path.join(root, "history.sqlite") });
  context.after(() => store.close());
  const stdout = captureStream();
  const receipt = await runListenBrainzCommand({ args: ["import-history", file], historyStore: store, stdout, subjectId });
  assert.deepEqual([receipt.input_records, receipt.excluded_records], [1, { non_music: 0, unidentified: 5 }]);
  assert.match(stdout.value(), /^- 6 listens in the file, 1 of them usable, from/mu);
  assert.match(stdout.value(), /^- Left out 5 podcasts, videos, or incomplete entries$/mu);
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

test("a later import counts once a listen that an earlier version saved both unmapped and mapped", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listenbrainz-upgrade-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({ databasePath: path.join(root, "history.sqlite") });
  context.after(() => store.close());
  const prepare = preparer(root);
  const rich = exportedListen(0, glassMsid, { mbid: glassMbid });
  const early = await prepare("early", [exportedListen(0, glassMsid), exportedListen(1, emberMsid)]);
  const later = await prepare("later", [rich]);
  assert.equal(store.ingestImport(early).effective_event_delta, 2);
  // The earlier version saved the mapped copy as a second listen.
  assert.equal(store.ingestImport(await mainEraBundle(prepare, [rich], later)).effective_event_delta, 1);
  assert.deepEqual(buildArtists(store), [["Glass Arcade", 2, 2], ["Ember Coast", 1, 1]]);
  const repaired = store.ingestImport(later);
  assert.deepEqual([repaired.already_imported, repaired.inserted_events, repaired.superseded_events, repaired.effective_event_delta],
    [true, 0, 1, -1]);
  assert.deepEqual(buildArtists(store), [["Ember Coast", 1, 1], ["Glass Arcade", 1, 1]]);
  assert.equal(store.ingestImport(later).effective_event_delta, 0);
  assert.deepEqual(store.importSourceHistory({ subjectId }).items.map(row => row.effectiveEventDelta), [0, -1, 1, 2]);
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

test("ListenBrainz listens an earlier version saved stay one play each in a newer, larger export", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listenbrainz-upgrade-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  const store = await openListeningHistoryStore({ databasePath });
  t.after(() => store.close());
  const total = () => store.profileSummary({ subjectId }).coverage.effective_listening_events;
  const prepare = preparer(root);
  const mapped = (index, msid = glassMsid) => exportedListen(index, msid, { mbid: glassMbid });
  // Real exports repeat a recording, sometimes within one second.
  const first = [mapped(0), mapped(1), mapped(1), mapped(2, emberMsid), mapped(3)];
  const older = await prepare("older", first);
  const saved = await mainEraBundle(prepare, first, older);
  assert.equal(store.ingestImport(saved).inserted_events, 5);
  const newer = await prepare("newer", [...first, mapped(4), mapped(5, emberMsid)]);
  // An earlier version finds the listens this one saves under the same event IDs.
  const ids = new Set(newer.listening_events.map(event => event.listening_event_id));
  assert.ok(saved.listening_events.every(event => ids.has(event.listening_event_id)));
  const impact = await compareListeningImport(newer, { databasePath });
  assert.deepEqual([impact.insertedEvents, impact.effectiveEventDelta], [2, 2]);
  const receipt = store.ingestImport(newer);
  assert.deepEqual([receipt.inserted_events, receipt.duplicate_events, receipt.superseded_events, receipt.effective_event_delta], [2, 5, 0, 2]);
  assert.equal(total(), 7);
  assert.equal(store.ingestImport(newer).effective_event_delta, 0);
  assert.equal(total(), 7);
});

test("a shared recording saved by an earlier version matches a newer export of each distinct source listen", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-listenbrainz-msids-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "history.sqlite");
  const other = "fde8436d-9002-45e1-8291-52e995c8cc20";
  const mapped = (index, msid) => exportedListen(index, msid, { mbid: glassMbid });
  const plainRows = [1, 2, 2].map(index => exportedListen(index, glassMsid));
  // A and B share the MBID. At hour 1 plain A and mapped B are distinct.
  // At hour 2 the mapped export reports B, A, A in that file order.
  const mappedRows = [mapped(0, glassMsid), mapped(1, other), mapped(2, other), mapped(2, glassMsid), mapped(2, glassMsid)];
  const prepare = preparer(root);
  const plain = await prepare("plain", plainRows);
  const original = await prepare("mapped", mappedRows);
  const newer = await prepare("newer", [...mappedRows, mapped(5, glassMsid)]);
  const store = await openListeningHistoryStore({ databasePath });
  t.after(() => store.close());
  assert.equal(store.ingestImport(plain).inserted_events, 3);
  assert.equal(store.ingestImport(await mainEraBundle(prepare, mappedRows, original)).inserted_events, 5);
  const total = () => store.profileSummary({ subjectId }).coverage.effective_listening_events;
  assert.equal(total(), 8, "the earlier version counted the two unmapped hour 2 listens twice");
  const impact = await compareListeningImport(newer, { databasePath });
  assert.equal(impact.state, "exact");
  assert.equal(impact.effectiveEventDelta, -1);
  assert.equal(total(), 8, "preview leaves the saved history intact");
  const saved = store.ingestImport(newer);
  assert.deepEqual([saved.inserted_events, saved.superseded_events, saved.effective_event_delta], [1, 2, -1]);
  assert.equal(total(), 7);
  assert.equal(store.ingestImport(newer).effective_event_delta, 0);
  assert.equal(store.ingestImport(original).effective_event_delta, 0);
});
