import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { readAppleMusicSourceStatus } from "../../src/core/apple-library-source-status.mjs";
import { readImportSourceHistory } from "../../src/core/import-source-history.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createSyntheticDomainServices } from "../../src/core/synthetic-domain-services.mjs";
import { formatLocalResult } from "../../src/surfaces/cli/format-output.mjs";

const batchId = "11111111-2222-4333-8444-555555555555";

const stoppedAppleRequest = { name: "AbortError", code: "apple_music_playback_stopped" };
const nextTask = () => new Promise(resolve => setImmediate(resolve));
const appleSong = title => ({ title, artist_credit: "Fictional Transit" });
const appleRequest = (title, mode = "play") => ({ mode, tracks: [{ title, artist: "Fictional Transit" }] });

function previewApplication(t, { player, catalog, logged, musicApp, atmosphereStream }) {
  const app = new MoondogApplication({
    importsRoot: "/fictional/pending-apple-playback", ownsServices: false, playbackService: "apple_music",
    musicPreviewPlayer: player, musicCatalog: { findArtistReleases: async () => ({}), ...catalog }, musicApp, atmosphereStream,
    domainServices: { filterDiscoveryTracks: tracks => tracks, recordMoondogSuggestions: entries => logged.push(...entries) },
  });
  t.after(() => app.close());
  return app;
}

test("Stop cancels pending Apple songs and albums across conversations sharing the same player", { timeout: 3_000 }, async t => {
  const single = Promise.withResolvers(), album = Promise.withResolvers(), separate = Promise.withResolvers();
  const lookedUp = [], dispatched = [], logged = [], independent = [], activeSignals = [];
  let currentSong = "Already Playing";
  const output = {
    play(tracks) { currentSong = tracks[0].title; dispatched.push(currentSong); return tracks; },
    enqueuePreviews(tracks) { dispatched.push(...tracks.map(track => track.title)); return tracks; },
  };
  const catalog = {
    findPreview({ title }, { signal }) {
      lookedUp.push(title);
      if (title === "Fresh Track") return { state: "resolved", track: appleSong(title) };
      activeSignals.push(signal);
      return single.promise;
    },
    findAlbumPreviews(_query, { signal }) { activeSignals.push(signal); return album.promise; },
  };
  const main = previewApplication(t, { player: output, catalog, logged });
  const otherRoom = previewApplication(t, { player: output, catalog, logged });
  const otherPlayer = previewApplication(t, {
    player: { play: tracks => { independent.push(...tracks); return tracks; } }, logged: [],
    catalog: { findPreview: () => separate.promise },
  });
  const pendingSong = appleRequest("Slow Track");
  pendingSong.tracks.push({ title: "Unneeded Lookup", artist: "Fictional Transit" });
  const stopped = Promise.all([
    assert.rejects(main.playMusicPreview(pendingSong), stoppedAppleRequest),
    assert.rejects(otherRoom.playMusicPreview({ mode: "queue", album: { title: "Slow Record", artist: "Fictional Transit" } }), stoppedAppleRequest),
  ]);
  const independentRequest = otherPlayer.playMusicPreview(appleRequest("Different Output"));
  assert.equal(otherRoom.cancelPendingMusicPreviews(), true);
  assert.equal(main.cancelPendingMusicPreviews(), false);
  await stopped; // Neither injected catalog has finished its read.
  assert.equal(activeSignals.length, 2);
  assert.ok(activeSignals.every(signal => signal.aborted));
  assert.equal(currentSong, "Already Playing");
  assert.deepEqual(logged, []);
  assert.equal((await main.playMusicPreview(appleRequest("Fresh Track"))).result, "playing");
  single.resolve({ state: "resolved", track: appleSong("Slow Track") });
  album.resolve({ state: "resolved", album: appleSong("Slow Record"), tracks: [appleSong("Stale Album Track")] });
  separate.resolve({ state: "resolved", track: appleSong("Different Output") });
  assert.equal((await independentRequest).result, "playing");
  await nextTask();
  assert.deepEqual(lookedUp, ["Slow Track", "Fresh Track"]);
  assert.deepEqual(dispatched, ["Fresh Track"]);
  assert.deepEqual(logged.map(entry => entry.title), ["Fresh Track"]);
  assert.deepEqual(independent.map(track => track.title), ["Different Output"]);
  assert.equal(otherRoom.cancelPendingMusicPreviews(), false);
});

test("leaving Apple Music cancels its pending lookup and preserves the made track already playing", async t => {
  const held = Promise.withResolvers();
  let current = "Made Here", signal;
  const logged = [];
  const player = { holdsCatalogSongs: () => false, stop: () => { current = null; }, play: tracks => { current = tracks[0].title; return tracks; } };
  const catalog = { findPreview({ title }, options) {
    if (title === "New Request") return { state: "resolved", track: appleSong(title) };
    signal = options.signal;
    return held.promise;
  } };
  const picker = previewApplication(t, { player, catalog, logged });
  const conversation = previewApplication(t, { player, catalog, logged });
  const pending = conversation.playMusicPreview(appleRequest("From the Former Service"));
  assert.equal((await picker.selectPlaybackService("apple_music", { strict: false })).changed, false);
  assert.equal((await picker.selectPlaybackService("spotify")).changed, false);
  assert.equal(signal.aborted, false);
  const cancelled = assert.rejects(pending, stoppedAppleRequest);
  assert.equal((await picker.selectPlaybackService("spotify", { strict: false })).changed, true);
  await cancelled;
  held.resolve({ state: "resolved", track: appleSong("From the Former Service") });
  await nextTask();
  assert.equal(current, "Made Here");
  assert.deepEqual(logged, []);
  await picker.selectPlaybackService("apple_music", { strict: false });
  assert.equal((await picker.playMusicPreview(appleRequest("New Request"))).result, "playing");
  assert.equal(current, "New Request");
});

test("aborting a reply during an Apple queue acknowledgement never falls through to starting a new queue", async t => {
  for (const outcome of ["queued", "idle"]) {
    const acknowledged = Promise.withResolvers(), requested = Promise.withResolvers();
    const controller = new AbortController();
    const calls = [], logged = [];
    const app = previewApplication(t, {
      catalog: { findPreview: ({ title }) => ({ state: "resolved", track: appleSong(title) }) },
      player: {
        play: tracks => { calls.push("play"); return tracks; },
        enqueuePreviews(tracks) { calls.push("append"); requested.resolve(tracks); return acknowledged.promise; },
      },
      musicApp: { nowPlaying() { calls.push("quiet"); return { state: "playing" }; }, pause() { calls.push("pause"); } }, logged,
    });
    const result = app.playMusicPreview(appleRequest("After the Ferry", "queue"), { signal: controller.signal });
    const tracks = await requested.promise;
    const stopped = assert.rejects(result, stoppedAppleRequest);
    controller.abort();
    await stopped;
    assert.equal(app.cancelPendingMusicPreviews(), false);
    acknowledged.resolve(outcome === "queued" ? tracks : null);
    await nextTask();
    assert.deepEqual(calls, ["append"]);
    assert.deepEqual(logged, []);
  }
});

test("Stop while another player's state is loading leaves that player and the stream alone", async t => {
  const checking = Promise.withResolvers(), externalState = Promise.withResolvers();
  const calls = [], logged = [];
  const app = previewApplication(t, {
    catalog: { findPreview: ({ title }) => ({ state: "resolved", track: appleSong(title) }) },
    player: { play: tracks => { calls.push("play"); return tracks; }, enqueuePreviews() { calls.push("append"); return null; } },
    musicApp: { nowPlaying() { checking.resolve(); return externalState.promise; }, pause() { calls.push("pause"); } },
    atmosphereStream: { stop() { calls.push("stream stopped"); } }, logged,
  });
  const result = app.playMusicPreview(appleRequest("A Later Play", "queue"));
  await checking.promise;
  const stopped = assert.rejects(result, stoppedAppleRequest);
  assert.equal(app.cancelPendingMusicPreviews(), true);
  await stopped;
  externalState.resolve({ state: "playing" });
  await nextTask();
  assert.deepEqual(calls, ["append"]);
  assert.deepEqual(logged, []);
});


test("a selected profile discovery seed belongs to one active prompt and never becomes a playlist candidate", () => {
  const domainServices = createSyntheticDomainServices({ subjectScope: "profile-discovery-seed" });
  const application = new MoondogApplication({ domainServices });
  const selection = { entityType: "track", label: '返程 "现场" - Live', artistCredit: "Mara Vale" };
  try {
    assert.throws(() => application.setProfileDiscoverySeed(selection), /active prompt/u);
    application.beginPrompt();
    assert.throws(() => application.setProfileDiscoverySeed({ ...selection, artistCredit: "" }), /invalid/u);
    application.setProfileDiscoverySeed(selection);
    const seed = application.profileDiscoverySeedContext();
    assert.equal(seed.title, selection.label);
    assert.throws(() => domainServices.getTrustedTracks([seed.track_ref_id]));
    seed.title = "Changed caller copy";
    assert.equal(application.profileDiscoverySeedContext().title, selection.label);
    application.resetPromptState();
    assert.equal(application.profileDiscoverySeedContext(), null);
    application.beginPrompt();
    assert.equal(application.profileDiscoverySeedContext(), null);
    application.setProfileDiscoverySeed(selection);
    application.endPrompt();
    assert.equal(application.profileDiscoverySeedContext(), null);
  } finally {
    application.close();
  }
});

function syntheticManifest() {
  return {
    schema_version: "apple-music-library-import-manifest/1",
    subject_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    source: {
      captured_at: "2026-08-25T00:00:00.000Z",
      sha256: "f".repeat(64),
    },
    counts: {
      source_tracks: 3,
      source_playlists: 1,
      source_playlist_item_references: 2,
      aggregate_track_snapshots: 3,
      core_listening_events: 0,
      core_taste_events: 0,
    },
    coverage: {
      loved_or_favorited: 1,
      aggregate_play_count: 1,
    },
    semantics: {
      source_is_library_snapshot: true,
      source_is_complete_listening_history: false,
      aggregate_counts_expanded_into_events: false,
      explicit_states_projected_into_taste_events: false,
    },
  };
}

async function withSyntheticImports(callback) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-source-status-"));
  const batch = path.join(root, batchId);
  await mkdir(batch, { mode: 0o700 });
  await writeFile(
    path.join(batch, "manifest.json"),
    `${JSON.stringify(syntheticManifest(), null, 2)}\n`,
    { mode: 0o600 },
  );
  try {
    return await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("source status returns aggregate readiness without personal identifiers", async () => {
  await withSyntheticImports(async (importsRoot) => {
    const status = await readAppleMusicSourceStatus(importsRoot);

    assert.equal(status.state, "ready");
    assert.equal(status.latest.tracks, 3);
    assert.equal(status.latest.listening_events, 0);
    assert.equal(status.latest.taste_events, 0);
    assert.equal(status.semantics.profile_materialization_ready, false);

    const serialized = JSON.stringify(status);
    assert.equal(serialized.includes(batchId), false);
    assert.equal(serialized.includes("aaaaaaaa-bbbb"), false);
    assert.equal(serialized.includes("f".repeat(64)), false);
  });
});

test("source pages keep undated Apple snapshots accessible after dated listening receipts", async () => {
  await withSyntheticImports(async (importsRoot) => {
    const listening = Array.from({ length: 27 }, (_, i) => ({
      kind: "listening", importedAt: new Date(Date.UTC(2026, 7, 28 - i)).toISOString(),
    }));
    const subjectId = syntheticManifest().subject_id;
    const store = { importSourceHistory: ({ offset, limit, subjectId: scope }) => {
      assert.equal(scope, subjectId);
      assert.ok(limit <= 13, "a late page only reads the overlapping SQLite window");
      return { total: listening.length, items: listening.slice(offset, offset + limit) };
    } };
    const options = { importsRoot, subjectId, listeningHistoryStore: store };
    const all = [];
    let offset = 0;
    do {
      const page = await readImportSourceHistory({ ...options, offset });
      assert.equal(page.total, 28);
      all.push(...page.items);
      offset = page.nextOffset;
    } while (offset !== null);
    assert.deepEqual(all.slice(0, -1), listening);
    assert.equal(all.at(-1).kind, "collection");
    assert.equal(all.at(-1).importedAt, null);
    assert.equal(all.at(-1).observedAt, syntheticManifest().source.captured_at);
    assert.deepEqual((await readImportSourceHistory({ ...options, offset: 100 })).items, []);
    await assert.rejects(readImportSourceHistory({ ...options, offset: -1 }), /page/);
  });
});

test("unscoped source status refuses to combine multiple subjects", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-source-subjects-"));
  const manifests = [
    syntheticManifest(),
    {
      ...syntheticManifest(),
      subject_id: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
      source: {
        ...syntheticManifest().source,
        captured_at: "2026-08-26T00:00:00.000Z",
      },
    },
  ];
  const batchIds = [
    batchId,
    "66666666-7777-4888-8999-aaaaaaaaaaaa",
  ];
  try {
    for (let index = 0; index < batchIds.length; index += 1) {
      const batch = path.join(root, batchIds[index]);
      await mkdir(batch, { mode: 0o700 });
      await writeFile(
        path.join(batch, "manifest.json"),
        `${JSON.stringify(manifests[index], null, 2)}\n`,
        { mode: 0o600 },
      );
    }

    const status = await readAppleMusicSourceStatus(root);

    assert.equal(status.state, "invalid");
    assert.equal(status.error, "multiple_subjects");
    assert.equal(status.latest, null);
    assert.equal(JSON.stringify(status).includes("bbbbbbbb"), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a symlinked source root is rejected", async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), "moondog-source-link-"));
  const target = path.join(temporary, "target");
  const link = path.join(temporary, "link");
  await mkdir(target);
  await symlink(target, link);
  try {
    const status = await readAppleMusicSourceStatus(link);
    assert.equal(status.state, "invalid");
    assert.equal(status.error, "source_root_invalid");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("a root directory read race returns a stable error without leaking its path", async () => {
  const privateRoot = "/private/example/apple-music-library";
  const status = await readAppleMusicSourceStatus(privateRoot, {
    async lstat() {
      return {
        isDirectory: () => true,
        isSymbolicLink: () => false,
      };
    },
    async readdir() {
      const error = new Error(`EACCES: permission denied, scandir '${privateRoot}'`);
      error.code = "EACCES";
      throw error;
    },
  });

  assert.equal(status.state, "invalid");
  assert.equal(status.error, "source_unreadable");
  assert.equal(JSON.stringify(status).includes(privateRoot), false);
});

test("a source root disappearing before readdir returns a private missing status", async () => {
  const privateRoot = "/private/example/disappeared-apple-library";
  const status = await readAppleMusicSourceStatus(privateRoot, {
    async lstat() {
      return {
        isDirectory: () => true,
        isSymbolicLink: () => false,
      };
    },
    async readdir() {
      const error = new Error(`ENOENT: no such file or directory, scandir '${privateRoot}'`);
      error.code = "ENOENT";
      throw error;
    },
  });

  assert.equal(status.state, "missing");
  assert.equal("error" in status, false);
  assert.equal(JSON.stringify(status).includes(privateRoot), false);
});

test("profile status requires a disposable projection without fabricating events", async () => {
  await withSyntheticImports(async (importsRoot) => {
    const application = new MoondogApplication({ importsRoot });
    const profile = await application.profileStatus();

    assert.equal(profile.state, "not_materialized");
    assert.equal(profile.evidence_records, 0);
    assert.equal(profile.claims, 0);
    assert.match(profile.reason, /projection rebuild/iu);
    assert.ok(profile.next_contracts.includes("library_track_observation"));
  });
});

test("a projection startup failure is reported without leaking details", async () => {
  const application = new MoondogApplication({
    importsRoot: path.join(tmpdir(), "moondog-does-not-exist"),
    domainServicesError: "projection_digest_mismatch",
  });

  const profile = await application.profileStatus();
  const doctor = await application.doctor();

  assert.equal(profile.state, "invalid");
  assert.equal(profile.error, "projection_digest_mismatch");
  assert.match(profile.reason, /rebuild/iu);
  assert.equal(
    doctor.checks.find((check) => check.id === "profile.projection").ok,
    false,
  );
  assert.equal(JSON.stringify(profile).includes("/private/"), false);
});

test("a new install with nothing imported is a library to start, not a failed checkup", async () => {
  const application = new MoondogApplication({
    importsRoot: path.join(tmpdir(), "moondog-does-not-exist"),
    domainServicesError: "projection_subject_unavailable",
    musicSimilarity: {},
  });

  const doctor = await application.doctor();

  assert.equal(doctor.ok, true);
  assert.equal(doctor.checks.find((check) => check.id === "music.discovery.open_similarity").state, "waiting_for_library");
  assert.equal(doctor.library, "none");
  for (const id of ["apple_music.source", "profile.projection"]) {
    const check = doctor.checks.find((item) => item.id === id);
    assert.equal(check.state, "no_library");
    assert.equal(check.optional_for_local_commands, true);
  }
  const text = formatLocalResult("doctor", doctor);
  assert.match(text, /^- No library yet\n {2}Type `\/import`/mu);
  assert.doesNotMatch(text, /Apple Music library|missing/u);
});

test("capability catalog keeps external effects disabled", async () => {
  const application = new MoondogApplication({
    importsRoot: path.join(tmpdir(), "moondog-does-not-exist"),
  });
  const tools = application.toolsStatus().capabilities;

  assert.equal(
    tools.find((tool) => tool.id === "collection.plan_save").state,
    "blocked",
  );
  assert.equal(
    tools.find((tool) => tool.id === "spotify.catalog.resolve").state,
    "blocked",
  );
  assert.equal(
    tools.find((tool) => tool.id === "spotify.library.save").state,
    "blocked",
  );
  assert.equal(
    tools.find((tool) => tool.id === "music.generate").state,
    "disabled",
  );
  assert.equal(
    tools.find((tool) => tool.id === "source.apple_music.status").state,
    "enabled",
  );
  assert.equal(
    tools.find((tool) => tool.id === "library.search").state,
    "blocked",
  );
  assert.equal(
    tools.find((tool) => tool.id === "profile.rediscovery").state,
    "blocked",
  );
  assert.equal(
    tools.find((tool) => tool.id === "spotify.history.import").state,
    "enabled",
  );
});

test("ready domain services expose four descriptor-driven A1 capabilities", () => {
  const application = new MoondogApplication({
    domainServices: createSyntheticDomainServices({
      subjectScope: "trusted-synthetic-subject",
    }),
  });
  const tools = application.toolsStatus().capabilities;
  const descriptors = application.agentCapabilityDescriptors();

  for (const capabilityId of [
    "library.search",
    "profile.summary",
    "profile.explain",
    "playlist.plan",
  ]) {
    assert.equal(
      tools.find((capability) => capability.id === capabilityId).state,
      "enabled",
    );
    assert.ok(
      descriptors.some(
        (descriptor) => descriptor.capability_id === capabilityId,
      ),
    );
  }
  assert.equal(
    tools.find((capability) => capability.id === "playlist.plan").effect,
    "derive_local",
  );
  // These two local writes keep the requested reply language and the current listening direction.
  assert.ok(
    descriptors.every((descriptor) =>
      new Set(["read_local", "read_runtime", "derive_local"]).has(
        descriptor.effect,
      ) || ["settings", "listening.moment"].includes(descriptor.capability_id),
    ),
  );

  descriptors[0].label = "mutated";
  assert.notEqual(application.agentCapabilityDescriptors()[0].label, "mutated");
});

test("rediscovery capability appears only when trusted history candidates are available", async () => {
  const domainServices = createSyntheticDomainServices({
    subjectScope: "trusted-synthetic-subject",
  });
  domainServices.getRediscoveryCandidates = async () => ({
    state: "empty",
    candidate_set_id: null,
    candidate_scope: "private_history",
    result_count: 0,
    limit_applied: 6,
    reference_date: "2026-08-29T04:00:00.000Z",
    quiet_days: 90,
    minimum_plays: 3,
    minimum_engaged_plays: 2,
    minimum_listening_minutes: 10,
    expires_on: "prompt_end",
    tracks: [],
  });
  domainServices.rediscoveryReady = () => true;
  const application = new MoondogApplication({ domainServices });

  assert.equal(application.rediscoveryServicesReady(), true);
  assert.equal(
    application
      .toolsStatus()
      .capabilities.find((capability) => capability.id === "profile.rediscovery")
      .state,
    "enabled",
  );
  assert.equal(
    application
      .agentCapabilityDescriptors()
      .some((descriptor) => descriptor.capability_id === "profile.rediscovery"),
    true,
  );
  assert.equal((await application.getRediscoveryCandidates({})).state, "empty");
  application.close();
});

test("Time Machine capability appears only with trusted cross-year candidates", async () => {
  const domainServices = createSyntheticDomainServices({
    subjectScope: "trusted-synthetic-subject",
  });
  domainServices.getTimeCapsuleCandidates = async () => ({
    state: "empty",
    candidate_set_id: null,
    candidate_scope: "private_history",
    result_count: 0,
    limit_applied: 6,
    reference_date: "2026-08-29T04:00:00.000Z",
    history_start_year: null,
    history_end_year: null,
    represented_years: [],
    minimum_years: 2,
    minimum_engaged_plays: 2,
    minimum_listening_minutes: 5,
    expires_on: "prompt_end",
    tracks: [],
  });
  domainServices.timeCapsuleReady = () => true;
  const application = new MoondogApplication({ domainServices });

  assert.equal(application.timeCapsuleServicesReady(), true);
  assert.equal(
    application
      .toolsStatus()
      .capabilities.find(
        (capability) => capability.id === "profile.time_capsule",
      ).state,
    "enabled",
  );
  assert.equal(
    application
      .agentCapabilityDescriptors()
      .some((descriptor) => descriptor.capability_id === "profile.time_capsule"),
    true,
  );
  assert.equal((await application.getTimeCapsuleCandidates({})).state, "empty");
  application.close();
});

test("taste is an offline local command over the bounded profile projection", async () => {
  const application = new MoondogApplication({
    domainServices: createSyntheticDomainServices({
      subjectScope: "trusted-synthetic-subject",
    }),
  });

  try {
    const taste = await application.runLocalCommand("taste");

    assert.equal(taste.profile_version, "profile_projection/0");
    assert.equal(taste.max_items_applied, 5);
    assert.ok(taste.strong_preferences.length > 0);
    assert.ok(taste.limitations.includes("Play count supports familiarity, not liking."));
  } finally {
    application.close();
  }
});

test("partial profile adapters enable profile reads without library or planning tools", async () => {
  const application = new MoondogApplication({
    importsRoot: path.join(tmpdir(), "moondog-does-not-exist"),
    domainServices: {
      async searchLibrary() {},
      async getProfileSummary() {},
      async explainProfileEvidence() {},
      async buildPlaylistPlan() {},
      beginPrompt() {},
      endPrompt() {},
    },
  });

  assert.equal(application.domainServicesReady(), false);
  assert.equal(application.profileServicesReady(), true);
  assert.equal(
    application
      .toolsStatus()
      .capabilities.find((capability) => capability.id === "library.search")
      .state,
    "blocked",
  );
  assert.equal(
    application
      .agentCapabilityDescriptors()
      .some((descriptor) => descriptor.capability_id === "playlist.plan"),
    false,
  );
  assert.equal(
    application
      .agentCapabilityDescriptors()
      .some((descriptor) => descriptor.capability_id === "profile.summary"),
    true,
  );
  await assert.rejects(
    application.searchLibrary({ query: "night" }),
    /projection is not ready/iu,
  );
});

test("application source status reflects a ready local profile projection", async () => {
  await withSyntheticImports(async (importsRoot) => {
    const application = new MoondogApplication({
      importsRoot,
      domainServices: createSyntheticDomainServices({
        subjectScope: "trusted-synthetic-subject",
      }),
    });

    const source = await application.sourceStatus();

    assert.equal(source.state, "ready");
    assert.equal(source.semantics.profile_materialization_ready, true);
  });
});

test("application delegates domain calls without accepting a model subject", async () => {
  const calls = [];
  const domainServices = {
    async searchLibrary(input) {
      calls.push(["search", input]);
      return { ok: true };
    },
    async getProfileSummary(input) {
      calls.push(["summary", input]);
      return { ok: true };
    },
    async explainProfileEvidence(input) {
      calls.push(["explain", input]);
      return { ok: true };
    },
    async buildPlaylistPlan(input) {
      calls.push(["plan", input]);
      return { ok: true };
    },
    getTrustedTracks(trackRefIds) {
      calls.push(["trusted", trackRefIds]);
      return trackRefIds.map((trackRefId) => ({ track_ref_id: trackRefId }));
    },
    registerRetainedPlaylistCandidateSet() {},
    beginPrompt() {},
    endPrompt() {},
    resetCandidateSets() {},
  };
  const application = new MoondogApplication({ domainServices });

  await application.searchLibrary({ query: "night" });
  await application.getProfileSummary({ maxItems: 4 });
  await application.explainProfileEvidence({ evidenceId: "evidence" });
  await application.buildPlaylistPlan({ intent: "night" });

  assert.deepEqual(calls, [
    ["search", { query: "night" }],
    ["summary", { maxItems: 4 }],
    ["explain", { evidenceId: "evidence" }],
    ["plan", { intent: "night" }],
  ]);
  assert.equal(JSON.stringify(calls).includes("subject"), false);
});

test("artist release lookup uses one exact local artist release as a bounded hint", async () => {
  const searches = [];
  const catalogCalls = [];
  const domainServices = {
    async searchLibrary(input) {
      searches.push(input);
      return {
        tracks: [
          {
            artist_credit: "刘森乐队",
            release: "Wrong Artist Release",
          },
          {
            artist_credit: "刘森",
            release: "华北浪革",
          },
          {
            artist_credit: "刘森",
            release: "Another Private Release",
          },
        ],
      };
    },
    async getProfileSummary() {},
    async explainProfileEvidence() {},
    async buildPlaylistPlan() {},
    getTrustedTracks() {},
    registerRetainedPlaylistCandidateSet() {},
    beginPrompt() {},
    endPrompt() {},
    resetCandidateSets() {},
  };
  const musicCatalog = {
    async findArtistReleases(input) {
      catalogCalls.push(input);
      return { state: "resolved" };
    },
  };
  const application = new MoondogApplication({
    domainServices,
    musicCatalog,
  });
  const input = { artistName: "刘森", limit: 4 };

  await application.findArtistReleases(input);
  await application.findArtistReleases({
    artistName: "刘森",
    knownRelease: "用户指定发行",
    limit: 2,
  });

  assert.deepEqual(input, { artistName: "刘森", limit: 4 });
  assert.deepEqual(searches, [
    {
      query: "刘森",
      limit: 12,
      offset: 0,
      filters: { artists: ["刘森"] },
    },
  ]);
  assert.deepEqual(catalogCalls, [
    {
      artistName: "刘森",
      knownRelease: "华北浪革",
      limit: 4,
    },
    {
      artistName: "刘森",
      knownRelease: "用户指定发行",
      limit: 2,
    },
  ]);
});

test("artist release lookup recovers one exact public alias across catalogs", async () => {
  const catalogCalls = [];
  const identityCalls = [];
  const musicCatalog = {
    async findArtistReleases(input) {
      catalogCalls.push(["name", input]);
      return {
        state: "ambiguous_artist",
        source: {
          provider: "apple_music",
          catalog: "itunes_search_api",
          storefront: "US",
          retrieved_at: "2026-09-03T11:23:19.147Z",
          coverage: "Apple Music US storefront catalog only.",
        },
        query: {
          artist_name: "Hikki",
        },
        candidates: [],
      };
    },
    async findArtistReleasesByCatalogId(input) {
      catalogCalls.push(["identity", input]);
      return {
        state: "resolved",
        source: {
          provider: "apple_music",
          catalog: "itunes_search_api",
          storefront: "US",
          retrieved_at: "2026-09-03T11:23:19.147Z",
          coverage: "Apple Music US storefront catalog only.",
        },
        query: {
          artist_catalog_id: "18756224",
        },
        artist: {
          catalog_id: "18756224",
          name: "Hikaru Utada",
          catalog_url: "https://music.apple.com/us/artist/18756224",
        },
        selection_basis: "explicit_artist_catalog_identity",
        releases: [],
        latest_released_single: null,
        upcoming_releases: [],
        candidates: [],
      };
    },
  };
  const artistIdentityResolver = {
    async resolveArtist(artistName) {
      identityCalls.push(artistName);
      return {
        state: "resolved",
        artist_name: "Hikki",
        canonical_name: "Hikaru Utada",
        artist_mbid: "b539e453-c4fe-47e3-8a07-8517eac74429",
        wikidata_ids: ["Q234598"],
        apple_music_artist_ids: ["18756224"],
        candidates: [
          {
            wikidata_id: "Q234598",
          },
        ],
      };
    },
  };
  const application = new MoondogApplication({
    musicCatalog,
    artistIdentityResolver,
  });

  const result = await application.findArtistReleases({
    artistName: "Hikki",
    limit: 4,
  });

  assert.deepEqual(identityCalls, ["Hikki"]);
  assert.deepEqual(catalogCalls, [
    ["name", { artistName: "Hikki", limit: 4 }],
    ["identity", { artistCatalogId: "18756224", limit: 8 }],
  ]);
  assert.equal(result.state, "resolved");
  assert.equal(result.artist.name, "Hikaru Utada");
  assert.deepEqual(result.query, { artist_name: "Hikki" });
  assert.equal(
    result.selection_basis,
    "wikidata_exact_label_or_alias_cross_catalog",
  );
  assert.equal(result.cross_catalog_identity.wikidata_ids[0], "Q234598");
  assert.equal(
    result.cross_catalog_identity.musicbrainz_artist_id,
    "b539e453-c4fe-47e3-8a07-8517eac74429",
  );
  application.close();
});

test("a ready Spotify connection enables bounded player capabilities", async () => {
  const calls = [];
  const service = {
    async currentPlayer() {
      return {
        provider: "spotify",
        state: "available",
        is_playing: true,
        shuffle_state: false,
        repeat_state: "off",
        currently_playing_type: "track",
        device: {
          id: "private-device",
          name: "Private speaker name",
          is_active: true,
          is_restricted: false,
        },
        item: {
          uri: "spotify:track:PrivateTrack",
          name: "Private track title",
        },
      };
    },
    async pause(input) {
      calls.push(["pause", input]);
      return {
        provider: "spotify",
        ok: true,
        effect: "write_external",
        action: "playback.pause",
        state: "accepted",
      };
    },
    async queueTarget() {
      return { active: true };
    },
    async addToQueue(input) {
      calls.push(["queue", input]);
      return { ok: true };
    },
    async transfer(input) {
      calls.push(["transfer", input]);
      return { ok: true };
    },
  };
  const application = new MoondogApplication({
    spotifyConnection: {
      service,
      ready: () => true,
      publicStatus: () => ({
        provider: "spotify",
        state: "ready",
        external_effects: "spotify_control",
      }),
    },
  });

  const descriptors = application.agentCapabilityDescriptors();
  for (const capabilityId of [
    "spotify.player.status",
    "spotify.player.control",
    "spotify.queue.add",
    "spotify.device.list",
    "spotify.device.transfer",
  ]) {
    assert.ok(
      descriptors.some(
        (descriptor) => descriptor.capability_id === capabilityId,
      ),
    );
  }

  const player = await application.spotifyPlayerStatus();
  const { item, device, ...state } = player;
  assert.deepEqual(state, {
    provider: "spotify",
    state: "available",
    is_playing: true,
    shuffle_state: false,
    repeat_state: "off",
    currently_playing_type: "track",
    active_device: true,
    restricted_device: false,
    item_available: true,
  });
  assert.equal(item.name, "Private track title");
  assert.equal(device.name, "Private speaker name");
  assert.equal(item.uri, undefined);
  assert.ok(item.track_ref_id);
  assert.equal(application.transientSpotifyContext, true);

  await application.spotifyControl({ action: "pause" });
  await application.spotifyAddToQueue({ uri: "spotify:track:one" });
  await application.spotifyTransfer({ deviceId: "device" });
  assert.deepEqual(calls, [
    ["pause", {}],
    ["queue", { uri: "spotify:track:one" }],
    ["transfer", { deviceId: "device" }],
  ]);
});

test("Spotify catalog resolution asks for a fresh login when search scope is missing", async () => {
  let resolverCalls = 0;
  const application = new MoondogApplication({
    domainServices: createSyntheticDomainServices({
      subjectScope: { subjectId: "trusted-synthetic-subject" },
    }),
    spotifyConnection: {
      service: {},
      resolver: {
        async resolve() {
          resolverCalls += 1;
          return { resolutions: [] };
        },
      },
      ready: () => true,
      missingScopes: () => ["user-read-private"],
    },
  });

  await assert.rejects(
    application.spotifyResolveTracks({ trackRefs: ["track-ref"] }),
    {
      code: "spotify_scopes_missing",
      message:
        "Spotify authorization is missing scopes: user-read-private. Run moondog spotify login again to grant them.",
    },
  );
  assert.equal(resolverCalls, 0);
});

test("the agent reads its own setup and changes the reply language the listener asks for", async () => {
  const { createLanguageSelection } = await import("../../src/i18n/preferences.mjs");
  const saved = [];
  const heard = [];
  const languageSelection = createLanguageSelection({ save: async (locale) => { saved.push(locale); } });
  languageSelection.subscribe((locale) => heard.push(locale));
  const application = new MoondogApplication({ locale: "en", languageSelection });
  const runtime = { provider: "deepseek", model: "deepseek-flash", effort: "high" };
  const status = await application.settingsStatus(runtime);
  assert.deepEqual(status.model, { provider: "deepseek", model: "deepseek-flash", effort: "high", change: "not_by_agent",
    where: "Settings › Models in the window, or /model in the terminal" });
  assert.equal(status.reply_language.current, "en");
  assert.ok(status.reply_language.choices.includes("zh"));
  const changed = await application.setReplyLanguage("zh", runtime);
  assert.deepEqual(changed.changed, { setting: "reply_language", from: "en", to: "zh" });
  assert.equal(application.locale, "zh");
  assert.equal(application.conversationLocale, "zh");
  assert.equal(application.replyLanguagePin, "zh");
  assert.deepEqual(saved, ["zh"]);
  assert.deepEqual(heard, ["zh"]);
  await assert.rejects(application.setReplyLanguage("klingon", runtime), { code: "unsupported_reply_language" });
});

test("a song by title and artist matches the artist's identity, never a name inside another act's", async () => {
  const application = new MoondogApplication({});
  const items = {
    "Hello Adele": [{ type: "track", name: "Hello", artists: ["Adele Tribute Band"], track_ref_id: "tribute", item_ref_id: "tribute" },
      { type: "track", name: "Hello", artists: ["Adele"], track_ref_id: "adele", item_ref_id: "adele" }],
    "被動 伍佰": [{ type: "track", name: "被動", artists: ["伍佰 & China Blue"], track_ref_id: "wubai", item_ref_id: "wubai" }],
    "Slow Dancing V": [{ type: "track", name: "Slow Dancing", artists: ["V"], track_ref_id: "v", item_ref_id: "v" }],
    "Tribute Only Adele": [{ type: "track", name: "Tribute Only", artists: ["Adele Tribute Band"], track_ref_id: "only", item_ref_id: "only" }],
  };
  application.spotifySearchTracks = async ({ query }) => ({ items: items[query] ?? [] });
  const { matched, unmatched } = await application.spotifyResolveSongs([
    { title: "Hello", artist: "Adele" }, { title: "被動", artist: "伍佰" }, { title: "Slow Dancing", artist: "V" }, { title: "Tribute Only", artist: "Adele" }]);
  assert.deepEqual(matched.map((item) => item.track_ref_id), ["adele", "wubai", "v"]);
  assert.deepEqual(unmatched.map((song) => [song.title, song.candidates.map((item) => item.item_ref_id)]), [["Tribute Only", ["only"]]]);
});

test("a model asked for in words comes from the listener's menu, signed in, and goes to the surface", async () => {
  const { createModelSwitch } = await import("../../src/runtime/pi/model-switch.mjs");
  const modelSwitch = createModelSwitch({ list: async () => ({ models: [
    { provider: "deepseek", model: "deepseek-flash", name: "DeepSeek V4.1 Flash", ready: true },
    { provider: "deepseek", model: "deepseek-v4-pro", name: "DeepSeek V4 Pro", ready: true },
    { provider: "openai", model: "gpt-6.1-sol", name: "GPT 6.1 sol", ready: false },
  ] }) });
  const requests = [];
  modelSwitch.subscribe((request) => requests.push(request));
  const application = new MoondogApplication({ locale: "en", modelSwitch });
  const runtime = { provider: "deepseek", model: "deepseek-flash" };
  assert.deepEqual((await application.settingsStatus(runtime)).model.choices.map((choice) => choice.model),
    ["deepseek/deepseek-flash", "deepseek/deepseek-v4-pro", "openai/gpt-6.1-sol"]);
  for (const wanted of ["deepseek/deepseek-v4-pro", "deepseek-v4-pro", "DeepSeek V4 Pro"]) {
    const result = await application.requestModel(wanted, runtime);
    assert.deepEqual(result.changed, { setting: "model", from: "deepseek/deepseek-flash", to: "deepseek/deepseek-v4-pro", takes_effect: "after this reply" });
  }
  assert.equal(requests.length, 3);
  assert.equal(requests[0].application, application);
  assert.deepEqual(requests[0].selection, { provider: "deepseek", model: "deepseek-v4-pro" });
  await assert.rejects(application.requestModel("gpt-6.1-sol", runtime), { code: "model_not_signed_in" });
  await assert.rejects(application.requestModel("claude-opus-5-5", runtime), { code: "model_not_listed" });
  assert.equal(requests.length, 3);
  await assert.rejects(new MoondogApplication({}).requestModel("deepseek-v4-pro", runtime), { code: "model_change_unavailable" });
});

test("a listener who has imported nothing is told how to begin, not to rebuild a projection", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-nothing-imported-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const domainServicesError of [null, "projection_subject_unavailable"]) {
    const application = new MoondogApplication({ importsRoot: root, domainServicesError });
    t.after(() => application.close());
    for (const command of ["status", "profile"]) {
      const output = formatLocalResult(command, await application.runLocalCommand(command));
      assert.match(output, /Not ready yet\n.*\/import/u);
      assert.doesNotMatch(output, /ProfileProjection|import batch/u);
    }
    await assert.rejects(application.runLocalCommand("taste"), /^Error: No listening history yet\. .*\/import/u);
  }
  // A projection that really is damaged still says so, for the person who has to rebuild it.
  const damaged = new MoondogApplication({ importsRoot: root, domainServicesError: "projection_schema_incompatible" });
  t.after(() => damaged.close());
  assert.match((await damaged.profileStatus()).reason, /ProfileProjection/u);
  await assert.rejects(damaged.runLocalCommand("taste"), /projection is not ready/u);
});
