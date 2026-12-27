import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { clampMaxTokensToContext } from "@earendil-works/pi-ai/api/simple-options";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { commitSpotifyQuickImport, prepareHistoryImport, prepareSpotifyQuickImport } from "../../src/profile/history-import.mjs";
import { projectSpotifyExtendedStreamingHistory } from "../../src/integrations/spotify/extended-streaming-history.mjs";
import { projectSpotifyAccountDataHistory } from "../../src/integrations/spotify/account-data-history.mjs";
import { mergeSpotifyAccountProfile, projectSpotifyAccountDataProfile } from "../../src/integrations/spotify/account-data-profile.mjs";
import { projectSpotifyRecentActivity } from "../../src/integrations/spotify/recent-activity.mjs";
import { compactListenerProfile, listenerProfileDossier, smallContextProfileDossier } from "../../src/profile/listener-profile-build.mjs";
import { PROFILE_REPLY_ROOM, ProfileBuildRuntime } from "../../src/runtime/pi/profile-build-runtime.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";
import { runListenerProfileCommand } from "../../src/surfaces/cli/listener-profile-command.mjs";

// The dates below are read where UTC is the listener's own time.
process.env.TZ = "UTC";

const subjectId = "11111111-1111-4111-8111-111111111111";
const modelStatus = { state: "configured", provider: "faux", model: "faux-1", worker_version: "profile-investigation/2" };

function bundle(count = 141, digest = "a") {
  return projectSpotifyExtendedStreamingHistory({
    subjectId, capturedAt: "2026-09-01T00:00:00Z", archiveSha256: digest.repeat(64), archiveSizeBytes: 4096,
    memberNames: ["Streaming_History_Audio_2026.json"],
    records: Array.from({ length: count }, (_, index) => ({
      ts: new Date(Date.UTC(2026, 7, 1, 0, index)).toISOString(), ms_played: index === 140 ? 60_000 : 180_000,
      master_metadata_track_name: index === 140 ? "Quiet interest" : `Fixture ${String(index).padStart(3, "0")}`,
      master_metadata_album_artist_name: index === 140 ? "Smaller artist" : "Dominant artist",
      master_metadata_album_album_name: "Fixture album", spotify_track_uri: `spotify:track:${String(index).padStart(22, "0")}`,
      incognito_mode: false, skipped: false, shuffle: false, offline: false,
    })),
  });
}

async function fixture(t, initial = bundle()) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-profile-build-"));
  const options = { databasePath: path.join(root, "listening-history.sqlite"), boundaryRoot: root };
  const state = { root };
  state.open = async () => {
    state.store = await openListeningHistoryStore(options);
    state.application = new MoondogApplication({
      domainServices: createListeningProfileDomainServices({ listeningHistoryStore: state.store, subjectId }),
      importsRoot: path.join(root, "no-imports"),
    });
  };
  await state.open();
  state.store.ingestImport(initial);
  t.after(async () => { await state.application.close(); await rm(root, { recursive: true, force: true }); });
  return state;
}

function insight(ref, statement, kind = "observation") {
  return { kind, statement, scope: "Imported listening history.", uncertainty: "Attention is not a confirmed preference.",
    supporting_refs: [ref], contradicting_refs: [] };
}

// The leading artist comes from the dossier; the quiet tail track only from a catalog search.
function write(session, summary = "Most of your listening goes to one artist, and a smaller interest stays with you.") {
  assert.doesNotMatch(JSON.stringify(session.dossier), /spotify:track:|subject_id|track_ref_id|correction_id|evidence_id/u);
  const leader = session.dossier.lifetime_artists[0];
  const tail = session.search({ query: "Quiet interest" }).items[0];
  return session.submit({ summary, insights: [
    insight(leader.ref, `${leader.name} leads your listening.`),
    ...(tail ? [insight(tail.reference_id, "Quiet interest by Smaller artist is a smaller retained interest.", "hypothesis")] : []),
  ] });
}

function verdict(session, issues = []) {
  return session.record({ candidate_id: session.candidate.candidate_id, verdict: issues.length ? "revise" : "pass", issues });
}

function scriptedRuntime(investigate = async session => (session.phase === "check" ? verdict(session) : write(session))) {
  return async () => ({ publicStatus: () => modelStatus, investigate, abort() {} });
}

test("a saved reading from an Apple collection names the library that supplied its evidence", async () => {
  const coverage = { effective_listening_events: 0, apple_library_tracks: 3, apple_aggregate_plays: 99 };
  const application = { getListenerProfile: () => ({ state: "current", sequence: 1, built_at: "2026-09-01T10:00:00Z",
    coverage: { coverage }, verification: { state: "passed" }, summary: "Three tracks in the library.", claims: [], total_claims: 0 }) };
  let rendered = "";
  await runListenerProfileCommand({ application, args: ["saved"], output: { write(text) { rendered += text; } } });
  assert.match(rendered, /Built 2026-09-01 · Apple Music library: 3 tracks · checked/u);
  assert.doesNotMatch(rendered, /from 0 plays|99 plays/u);
});

test("a first build keeps mixed-source play counts, observed skips and saved-only interests distinct", async t => {
  const capturedAt = "2026-11-30T00:00:00.000Z";
  const timed = projectSpotifyExtendedStreamingHistory({
    subjectId, capturedAt, archiveSha256: "a".repeat(64), archiveSizeBytes: 2048,
    memberNames: ["Streaming_History_Audio_2026.json"],
    records: ["Timed Cameo", "Long Thread"].map((artist, index) => ({
      ts: new Date(Date.UTC(2026, 10, 19 + index)).toISOString(), ms_played: index === 0 ? 180_000 : 500,
      master_metadata_track_name: `Timed piece ${index}`, master_metadata_album_artist_name: artist,
      master_metadata_album_album_name: "Fictional album", spotify_track_uri: `spotify:track:${String(index).padStart(22, "0")}`,
      incognito_mode: false, skipped: index === 1, shuffle: false, offline: false,
    })),
  });
  const state = await fixture(t, timed);
  const listens = (artist, year, month, count) => Array.from({ length: count }, (_, i) => ({
    listened_at: Date.UTC(year, month, i + 1) / 1000,
    track_metadata: { artist_name: artist, track_name: `Piece by ${artist}` },
  }));
  const filePath = path.join(state.root, "listens.json");
  await writeFile(filePath, JSON.stringify({ listen_type: "import", payload: [
    ...listens("Long Thread", 2025, 0, 15), ...listens("Long Thread", 2026, 0, 20), ...listens("Recent Lamp", 2026, 10, 10),
  ] }));
  state.store.ingestImport((await prepareHistoryImport({ subjectId, capturedAt, filePath })).bundle);
  const librarySnapshot = {
    saved_tracks: Array.from({ length: 28 }, (_, i) => ({
      id: String(500 + i).padStart(22, "0"), name: `${i < 21 ? "A" : "Z"} piece ${i}`,
      artists: [i < 21 ? `Guest ${i}` : "Collection Choir"], album: "Fictional collection", added_at: capturedAt,
    })),
    saved_albums: [], followed_artists: [], playlists: [], top_artists: {}, top_tracks: {},
  };
  commitSpotifyQuickImport(state.store, prepareSpotifyQuickImport({
    subjectId, capturedAt, page: { provider: "spotify", items: [] }, librarySnapshot,
  }));

  const summary = await state.application.getProfileSummary();
  assert.equal(summary.listening_behavior.enduring_artists[0].name, "Long Thread");
  assert.equal(summary.listening_behavior.recent_artists[0].name, "Recent Lamp");
  const season = summary.listening_behavior.listening_seasons.seasons.at(-1);
  assert.deepEqual([season.leading_artist.name, season.signature_track.artist_credit], ["Recent Lamp", "Recent Lamp"]);
  let dossier;
  const runtimeFactory = scriptedRuntime(async session => {
    if (session.phase === "check") return verdict(session);
    dossier = session.dossier;
    const group = dossier.curated_beyond_listening[0];
    return session.submit({ summary: "A saved collection sits alongside the listening history.",
      insights: [insight(group.refs[0], `The collection includes a saved track by ${group.artist}.`)] });
  });
  const built = await state.application.buildListenerProfile({ runtimeFactory });
  assert.equal(built.state, "ready");
  assert.equal(built.revision.verification.state, "passed");
  assert.deepEqual(dossier.years.map(row => [row.year, row.top_artist.name, row.top_artist.play_count, row.top_artist_ranked_by]),
    [[2025, "Long Thread", 15, "plays"], [2026, "Long Thread", 21, "plays"]]);
  const leader = dossier.lifetime_artists[0];
  assert.deepEqual([leader.name, leader.play_count, leader.plays_with_skip_data, leader.recorded_skips], ["Long Thread", 36, 1, 1]);
  assert.equal(leader.engaged_play_count, undefined);
  assert.equal(leader.explicit_skips, undefined);
  assert.equal(leader.listening_minutes, undefined);
  assert.deepEqual([dossier.recent_artists[0].name, dossier.recent_artists[0].play_count], ["Recent Lamp", 10]);
  assert.equal(dossier.recent_artists[0].engaged_play_count, undefined);
  const small = smallContextProfileDossier(dossier);
  assert.equal(small.lifetime_artists[0].ref, leader.ref);
  assert.equal(small.lifetime_artists[0].listening_minutes, undefined);
  assert.equal(small.lifetime_artists[0].recorded_skips, 1);
  assert.match(small.ordering.history_artists, /Ranked by plays/u);
  assert.equal(small.curated_beyond_listening[0].artist, "Collection Choir");
  assert.equal(small.recent_artists[0].lifetime_rank, dossier.recent_artists[0].lifetime_rank);
  const group = dossier.curated_beyond_listening[0];
  assert.deepEqual([group.artist, group.saved_tracks, group.refs.length], ["Collection Choir", 7, 4]);
  assert.ok(dossier.saved_tracks.every(track => track.artist_credit !== group.artist));
  assert.ok(dossier.lifetime_artists.every(artist => artist.name !== group.artist));
  assert.deepEqual(built.revision.listener_assertions, []);
  const detail = await state.application.getListenerProfile({ claimId: built.revision.highlights[0].claim_id });
  assert.deepEqual(detail.supporting_evidence.map(row => [row.section, row.data.artist_credit]), [["saved_tracks", "Collection Choir"]]);
});

test("the profile writer and checker keep each year's measured minutes across mixed histories", async t => {
  const capturedAt = "2026-01-01T00:00:00.000Z";
  const timed = (year, artist, track, plays, ms) => Array.from({ length: plays }, (_, i) => ({
    ts: new Date(Date.UTC(year, track, i + 1)).toISOString(), ms_played: ms,
    master_metadata_track_name: `Piece ${track}`, master_metadata_album_artist_name: artist,
    master_metadata_album_album_name: "Fictional release", spotify_track_uri: `spotify:track:${String(track).padStart(22, "0")}`,
    incognito_mode: false, skipped: ms === 5000, shuffle: false, offline: false,
  }));
  const state = await fixture(t, projectSpotifyExtendedStreamingHistory({ subjectId, capturedAt,
    archiveSha256: "a".repeat(64), archiveSizeBytes: 2048, memberNames: ["Streaming_History_Audio_2019-2022_0.json"],
    records: [...timed(2019, "Glass Estuary", 1, 2, 1_200_000), ...timed(2019, "Short Signal", 2, 12, 5000),
      ...timed(2020, "Bridge", 3, 1, 180_000), ...timed(2021, "Threshold", 4, 19, 60_000), ...timed(2022, "Threshold", 4, 18, 60_000)],
  }));
  const scrobbles = (year, count) => Array.from({ length: count }, (_, i) => ({
    listened_at: Date.UTC(year, 10, i + 1) / 1000, track_metadata: { artist_name: "Later record", track_name: "Untimed song" },
  }));
  const importListens = async records => {
    const filePath = path.join(state.root, "listens.json");
    await writeFile(filePath, JSON.stringify({ listen_type: "import", payload: records }));
    state.store.ingestImport((await prepareHistoryImport({ subjectId, capturedAt, filePath })).bundle);
  };
  await importListens(scrobbles(2021, 1));
  assert.match(state.application.getProfileBuildContext().input.manifest.limitations.join(" "), /52 of 53 plays.*ranks by measured duration/u);
  await importListens([...scrobbles(2022, 2), ...scrobbles(2025, 15)]);
  const faux = fauxProvider(), models = createModels();
  models.setProvider(faux.provider);
  const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
  for (const contextWindow of [65536, 8192]) {
    const model = { ...faux.getModel(), contextWindow, maxTokens: 8192 };
    const packet = context => {
      const value = JSON.parse(context.messages.find(message => message.role === "user").content[0].text);
      const years = new Map(value.dossier.years.map(row => [row.year, row]));
      assert.equal(years.has(2020), contextWindow === 65536, "the smaller request samples its years");
      assert.equal(years.get(2019).listening_minutes, 41);
      assert.deepEqual(years.get(2019).top_artist, { name: "Glass Estuary", play_count: 2, listening_minutes: 40 });
      assert.equal(years.get(2021).listening_minutes, undefined);
      assert.deepEqual(years.get(2021).top_artist, { name: "Threshold", play_count: 19, listening_minutes: 19 });
      assert.equal(years.get(2022).top_artist_ranked_by, "plays");
      assert.equal(years.get(2022).top_artist.listening_minutes, undefined);
      assert.equal(years.get(2025).listening_minutes, undefined);
      return value;
    };
    faux.setResponses([context => {
      packet(context);
      return call("moondog_search_profile_evidence", { section: "history_years", query: "Bridge" });
    }, context => {
      const [found] = JSON.parse(context.messages.at(-1).content[0].text).items;
      assert.equal(found.data.listening_minutes, 3);
      return call("moondog_submit_listener_profile", { summary: "Bridge appears in the 2020 records.",
        insights: [insight(found.reference_id, "One three-minute play of Bridge appears in 2020.")] });
    }, context => call("moondog_record_profile_check", { candidate_id: packet(context).candidate.candidate_id, verdict: "pass", issues: [] })]);
    const runtime = new ProfileBuildRuntime({ models, model, provider: model.provider, modelId: model.id });
    const result = await state.application.buildListenerProfile({ force: true, runtimeFactory: async () => runtime });
    assert.equal(result.revision.verification.state, "passed");
  }
});

test("a build writes, checks and saves a reading with a smaller interest, survives restart, and updates after a choice", async t => {
  const state = await fixture(t);
  const phases = [];
  const runtimeFactory = scriptedRuntime(async session => {
    phases.push(session.phase);
    return session.phase === "check" ? verdict(session) : write(session);
  });
  const built = await state.application.buildListenerProfile({ runtimeFactory });
  assert.equal(built.state, "ready");
  assert.deepEqual(phases, ["synthesis", "check"]);
  assert.equal(built.revision.verification.state, "passed");
  const tail = built.revision.highlights.find(claim => claim.statement.includes("Quiet interest"));
  assert.equal(tail.kind, "hypothesis");
  const detail = await state.application.getListenerProfile({ claimId: tail.claim_id });
  assert.ok(detail.supporting_evidence.some(item => item.data.label === "Quiet interest"));
  await state.application.close();
  await state.open();
  assert.deepEqual(await state.application.getListenerProfile({ claimId: tail.claim_id }), detail);
  state.store.ingestImport(bundle());
  assert.equal((await state.application.buildListenerProfile({ runtimeFactory: () => { throw new Error("model must not run"); } })).state, "unchanged");

  state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Smaller artist", stance: "avoid" });
  assert.equal((await state.application.getListenerProfile()).state, "stale");
  const next = await state.application.buildListenerProfile({ runtimeFactory });
  assert.equal(next.revision.sequence, 2);
  assert.equal(next.revision.parent_revision_id, built.revision.revision_id);
  assert.ok(next.revision.listener_assertions.some(claim => claim.kind === "listener_assertion" && claim.stance === "avoid" && /Smaller artist/u.test(claim.statement)));
  assert.equal((await state.application.getListenerProfile({ revisionId: built.revision.revision_id })).state, "stale");

  // A reply waits a moment for a long history, then goes on with the reading as saved and says it is unchecked.
  const { state: profileState } = await state.application.profileStatus();
  assert.deepEqual(await state.application.replyProfile(), { state: profileState, reading: await state.application.getListenerProfile() });
  const { readListeningAhead } = state.application;
  state.application.readListeningAhead = () => new Promise(() => {});
  const early = await state.application.replyProfile({ patienceMs: 1 });
  state.application.readListeningAhead = readListeningAhead;
  assert.equal(early.state, profileState);
  const said = compactListenerProfile(early.reading);
  assert.equal(said.state, "unchecked");
  assert.equal(said.summary, next.revision.summary);
  assert.match(said.note, /still being read/u);
  assert.equal(said.listener_assertions, undefined);
  assert.deepEqual(said.listener_choices.items.map(({ stance, name }) => [stance, name]), [["avoid", "Smaller artist"]]);

  // The terminal asks for lyric seeds as it opens, and draws while a long history is read in steps.
  const steps = [];
  const { domainServices } = state.application;
  const { getLyricSeeds } = domainServices;
  state.application.readListeningAhead = async (options) => { await new Promise(setImmediate); steps.push(["read", options]); return true; };
  domainServices.getLyricSeeds = function () { steps.push(["seeds"]); return getLyricSeeds.call(this); };
  const seeds = await state.application.getLyricSeeds();
  state.application.readListeningAhead = readListeningAhead;
  domainServices.getLyricSeeds = getLyricSeeds;
  assert.deepEqual(steps, [["read", { checkReading: false }], ["seeds"]]);
  assert.equal(seeds.subjectId, subjectId);

  let output = "";
  await runListenerProfileCommand({ application: state.application, args: ["saved"], output: { write: text => { output += text; } } });
  assert.match(output, /saved listening profile · v2/u);
  assert.match(output, /Built \d{4}-\d{2}-\d{2} from 141 plays, 2026-08-01 to 2026-08-01 · checked/u);
  // Markdown renumbers ordered lists from the first item, so findings print in ascending order.
  assert.deepEqual([...output.matchAll(/^(\d+)\. /gmu)].map(match => Number(match[1])), [1, 2, 3]);
  assert.match(output, /your choice · artist/u);
  assert.match(output, /interpretation · Imported listening history/u);
  output = "";
  await runListenerProfileCommand({ application: state.application, args: ["explain", "1"], output: { write: text => { output += text; } } });
  assert.match(output, /Supporting evidence:/u);
  assert.doesNotMatch(output, /subject_id|spotify:track:|track_ref_id/u);
});

test("the check can ask for one revision, and an unresolved concern is saved and shown with the reading", async t => {
  for (const finalVerdict of ["pass", "revise"]) {
    const state = await fixture(t, bundle(3));
    const phases = [];
    const issue = target => [{ target, problem: "The summary calls the leader a favorite.", correction: "Describe attention, not love." }];
    const built = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime(async session => {
      phases.push(session.phase);
      if (session.phase === "synthesis") return write(session, "Your favorite is the leading artist.");
      if (session.phase === "revision") {
        assert.equal(session.check.issues[0].target, "summary");
        return write(session, "Most of your attention goes to the leading artist.");
      }
      return verdict(session, phases.length === 2 || finalVerdict === "revise" ? issue("summary") : []);
    }) });
    assert.deepEqual(phases, ["synthesis", "check", "revision", "check"]);
    assert.equal(built.revision.summary, "Most of your attention goes to the leading artist.");
    assert.equal(built.revision.verification.revisions, 1);
    assert.equal(built.revision.verification.checks.length, 2);
    assert.equal(built.revision.verification.state, finalVerdict === "pass" ? "revised" : "flagged");
    assert.equal((await state.application.getListenerProfile()).state, "current");
    let output = "";
    await runListenerProfileCommand({ application: state.application, args: ["saved"], output: { write: text => { output += text; } } });
    if (finalVerdict === "pass") {
      assert.match(output, /checked and revised once/u);
      assert.doesNotMatch(output, /still flagged/u);
    } else {
      assert.match(output, /checked; one concern remains/u);
      assert.match(output, /The final check still flagged:\n- The summary calls the leader a favorite\./u);
    }
  }
});

test("an interrupted build resumes from its saved draft and keeps the previous reading", async t => {
  const state = await fixture(t, bundle(3));
  const first = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Dominant artist", stance: "like" });
  const controller = new AbortController();
  await assert.rejects(state.application.buildListenerProfile({ signal: controller.signal, runtimeFactory: scriptedRuntime(async session => {
    if (session.phase === "synthesis") return write(session);
    controller.abort();
  }) }), { name: "AbortError" });
  assert.equal((await state.application.getListenerProfile()).revision_id, first.revision.revision_id);
  await state.application.close();
  await state.open();
  const phases = [];
  const progress = [];
  const final = await state.application.buildListenerProfile({ onProgress: value => progress.push(value),
    runtimeFactory: scriptedRuntime(async session => {
      phases.push(session.phase);
      return session.phase === "check" ? verdict(session) : write(session);
    }) });
  assert.deepEqual(phases, ["check"], "the saved draft is checked, not rewritten");
  assert.equal(progress[0].resumed, true);
  assert.equal(final.revision.sequence, 2);
  assert.equal(final.revision.parent_revision_id, first.revision.revision_id);
});

test("a plain build resumes a stopped forced reading on unchanged evidence after restart", async t => {
  const state = await fixture(t, bundle(3));
  const first = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  const controller = new AbortController();
  const summary = "A second reading of the same listening.";
  await assert.rejects(state.application.buildListenerProfile({ force: true, signal: controller.signal,
    runtimeFactory: scriptedRuntime(async session => {
      if (session.phase === "synthesis") return write(session, summary);
      controller.abort();
    }) }), { name: "AbortError" });
  await state.application.close();
  await state.open();

  const reading = await state.application.getListenerProfile({ includeBuildStatus: true });
  assert.equal(reading.state, "current");
  assert.equal(reading.revision_id, first.revision.revision_id);
  assert.equal(reading.resumable_build.model.model, modelStatus.model);
  assert.equal(reading.resumable_build.failure, undefined);
  assert.equal((await state.application.getListenerProfile()).resumable_build, undefined);
  assert.equal(compactListenerProfile(reading).resumable_build, undefined);
  const { build_id: resumeBuildId } = reading.resumable_build;
  await assert.rejects(state.application.buildListenerProfile({ resumeBuildId, runtimeFactory: async () => ({
    publicStatus: () => ({ ...modelStatus, model: "another-model" }), investigate: () => assert.fail("incompatible draft"),
  }) }), { code: "profile_resume_model_changed" });

  const final = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime(async session => {
    assert.equal(session.phase, "check");
    return verdict(session);
  }) });
  assert.equal(final.resumed, true);
  assert.equal(final.revision.summary, summary);
  assert.equal(final.revision.parent_revision_id, first.revision.revision_id);
  assert.equal(final.revision.sequence, 2);
  assert.equal((await state.application.getListenerProfile({ includeBuildStatus: true })).resumable_build, undefined);
  const rejectModel = () => assert.fail("no model needed");
  assert.equal((await state.application.buildListenerProfile({ runtimeFactory: rejectModel })).state, "unchanged");
  await assert.rejects(state.application.buildListenerProfile({ resumeBuildId, runtimeFactory: rejectModel }), { code: "profile_resume_unavailable" });
});

test("a second window cannot take an active rebuild lease or show an old failure after stopping it", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 10, 30) });
  const state = await fixture(t, bundle(3));
  const first = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  const failure = Object.assign(new Error("The fictional checker stopped."), { code: "fictional_check" });
  await assert.rejects(state.application.buildListenerProfile({ force: true, runtimeFactory: scriptedRuntime(async session => {
    if (session.phase === "synthesis") return write(session, "A second draft.");
    throw failure;
  }) }), failure);
  const saved = () => state.application.getListenerProfile({ includeBuildStatus: true });
  const pending = (await saved()).resumable_build;
  assert.equal(pending.failure.code, failure.code);
  assert.equal(pending.failure.message, failure.message);

  const otherStore = await openListeningHistoryStore({ databasePath: path.join(state.root, "listening-history.sqlite") });
  const other = new MoondogApplication({ domainServices: createListeningProfileDomainServices({ listeningHistoryStore: otherStore, subjectId }),
    importsRoot: path.join(state.root, "no-imports") });
  t.after(() => other.close());
  const resumeBuildId = pending.build_id;
  const started = Promise.withResolvers(), finish = Promise.withResolvers(), stop = new AbortController();
  let active;
  try {
    await assert.rejects(state.application.buildListenerProfile({ resumeBuildId, runtimeFactory: async () => {
      active = other.buildListenerProfile({ resumeBuildId, signal: stop.signal, runtimeFactory: scriptedRuntime(async session => {
        assert.equal(session.phase, "check");
        started.resolve();
        await finish.promise;
      }) });
      await started.promise;
      return scriptedRuntime(() => assert.fail("a live draft cannot be claimed again"))();
    } }), { code: "profile_resume_unavailable" });
    assert.equal((await saved()).resumable_build, undefined);
  } finally {
    stop.abort();
    finish.resolve();
    if (active) await assert.rejects(active, { name: "AbortError" });
  }
  const stopped = await saved();
  assert.equal(stopped.revision_id, first.revision.revision_id);
  assert.equal(stopped.resumable_build.build_id, resumeBuildId);
  assert.equal(stopped.resumable_build.failure, undefined);
  const resumed = await other.buildListenerProfile({ resumeBuildId, runtimeFactory: scriptedRuntime(session => verdict(session)) });
  assert.equal(resumed.revision.sequence, 2);
  assert.equal(resumed.revision.summary, "A second draft.");
});

test("a cut reply runs its stage again, and a failed build says why until a reading is saved", async t => {
  const state = await fixture(t, bundle(3));
  const cut = () => Object.assign(new Error("moondog: Stream ended without finish_reason"), { code: "profile_model_reply_cut" });
  let cuts = 0;
  const built = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime(async session => {
    if (session.phase === "synthesis" && cuts++ === 0) throw cut();
    return session.phase === "check" ? verdict(session) : write(session);
  }) });
  assert.equal(built.state, "ready");
  assert.equal(cuts, 2, "the cut session ran again");
  assert.equal((await state.application.getListenerProfile()).last_build_failure, undefined);

  state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Dominant artist", stance: "like" });
  await assert.rejects(state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime(async () => { throw cut(); }) }),
    /Stream ended without finish_reason/u);
  const failed = await state.application.getListenerProfile();
  assert.equal(failed.state, "stale");
  assert.equal(failed.last_build_failure.code, "profile_model_reply_cut");
  assert.match(failed.last_build_failure.message, /Stream ended/u);
  assert.equal(failed.last_build_failure.model.provider, "faux");
  let output = "";
  await runListenerProfileCommand({ application: state.application, args: ["saved"], output: { write: text => { output += text; } } });
  assert.match(output, /The last update, on \d{4}-\d{2}-\d{2}, did not finish: moondog: Stream ended without finish_reason/u);

  // A build the listener stops is not a failure to report.
  const controller = new AbortController();
  await assert.rejects(state.application.buildListenerProfile({ signal: controller.signal, runtimeFactory: scriptedRuntime(async () => controller.abort()) }),
    { name: "AbortError" });
  assert.match((await state.application.getListenerProfile()).last_build_failure.message, /Stream ended/u);

  const fixed = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  assert.equal(fixed.revision.last_build_failure, undefined);
  assert.equal((await state.application.getListenerProfile()).last_build_failure, undefined);
});

test("a build left running by a process that ended is released a day later", async t => {
  const state = await fixture(t, bundle(3));
  const { input, store } = state.application.getProfileBuildContext();
  const abandoned = store.begin(input, { provider: "faux", model: "old", worker_version: "x" });
  const old = new Date(Date.now() - 25 * 3_600_000).toISOString();
  store.database.prepare("UPDATE listener_profile_builds SET record_json = json_set(record_json, '$.attempted_at', ?) WHERE build_id = ?")
    .run(old, abandoned.build_id);
  await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  const row = store.database.prepare("SELECT state FROM listener_profile_builds WHERE build_id = ?").get(abandoned.build_id);
  assert.equal(row.state, "interrupted");
});

test("a stalled session, a changed input or an invalid finding cannot publish a profile", async t => {
  const state = await fixture(t, bundle(3));
  const first = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  await assert.rejects(state.application.buildListenerProfile({ force: true, runtimeFactory: scriptedRuntime(async () => {}) }),
    /stopped making progress/u);
  await assert.rejects(state.application.buildListenerProfile({ force: true, runtimeFactory: scriptedRuntime(async session => {
    write(session);
    state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Dominant artist", stance: "avoid" });
  }) }), /changed during the build/u);
  const ref = (await state.application.getProfileBuildContext()).input.evidence.keys().next().value;
  for (const [bad, message] of [
    [{ ...insight(ref, "Invented."), supporting_refs: ["invented"] }, /unknown IDs/u],
    [{ ...insight(ref, "This artist is your favorite."), kind: "listener_assertion" }, /Only the listener/u],
  ]) {
    await assert.rejects(state.application.buildListenerProfile({ force: true, runtimeFactory: scriptedRuntime(async session =>
      session.submit({ summary: "A fictional reading.", insights: [bad] })) }), message);
  }
  assert.equal((await state.application.getListenerProfile()).revision_id, first.revision.revision_id);
});

function syncOnePlay(state, playedAt) {
  state.store.ingest(projectSpotifyRecentActivity({ subjectId, capturedAt: playedAt, page: { provider: "spotify", items: [{
    played_at: playedAt, track: { id: `recent${Date.parse(playedAt)}`, name: "New song", artists: ["New artist"], album: "New album" },
  }] } }));
}

test("plays synced during a build do not stop it, and the reading stays usable up to the plays it read", async t => {
  const state = await fixture(t);
  const built = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime(async session => {
    if (session.phase === "check") return verdict(session);
    write(session);
    syncOnePlay(state, "2026-09-02T12:00:00.000Z");
  }) });
  assert.equal(built.state, "ready");
  const reading = await state.application.getListenerProfile();
  assert.equal(reading.state, "stale");
  assert.equal(reading.newer_listening_only, true);
  const compact = compactListenerProfile(reading);
  assert.equal(compact.state, "current_through");
  assert.ok(compact.summary);
});

test("a reading holds through its last play only when all additional evidence is later listening", async t => {
  const state = await fixture(t, bundle(3));
  const build = () => state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  const read = async () => compactListenerProfile(await state.application.getListenerProfile());
  await build();
  syncOnePlay(state, "2026-08-01T00:03:00.000Z");
  const catalog = t.mock.method(state.store, "profileCatalog");
  const forward = await read();
  assert.equal((await read()).state, "current_through");
  assert.equal(catalog.mock.callCount(), 1, "unchanged host reads reuse the verified cutoff");
  assert.equal(forward.state, "current_through");
  assert.equal(forward.coverage.last_played_at, "2026-08-01T00:02:00.000Z");

  syncOnePlay(state, "2026-08-01T00:01:30.000Z");
  const mixed = await read();
  assert.equal(mixed.previous_reading, true, "a backfill inside the old span matters even when the latest play advanced");
  assert.equal(mixed.coverage.listening_events, 3);
  await build();
  syncOnePlay(state, "2026-08-01T00:01:45.000Z");
  assert.equal((await read()).previous_reading, true, "a backfill alone changes the earlier reading");

  const current = await build();
  const { store } = state.application.getProfileBuildContext();
  store.database.prepare("UPDATE listener_profile_revisions SET record_json = json_remove(record_json, '$.history_through_digest') WHERE revision_id = ?")
    .run(current.revision.revision_id);
  assert.equal((await read()).state, "current", "a previous format can still exactly match");
  syncOnePlay(state, "2026-08-01T00:04:00.000Z");
  assert.equal((await read()).previous_reading, true, "a previous format cannot prove that only later plays changed");
});

test("a new saved collection changes a reading with or without dated listening", async t => {
  const library = songs => prepareSpotifyQuickImport({
    subjectId, capturedAt: "2026-09-01T00:00:00.000Z", page: { provider: "spotify", items: [] },
    librarySnapshot: { saved_tracks: songs.map((name, i) => ({
      id: String(500 + i).padStart(22, "0"), name, artists: ["Paper Stars"], album: "Maps",
      added_at: "2026-08-01T00:00:00.000Z",
    })), saved_albums: [], followed_artists: [], playlists: [], top_artists: {}, top_tracks: {} },
  });
  const state = await fixture(t, library(["Plume"]).libraryBundle);
  const runtimeFactory = scriptedRuntime(async session => {
    if (session.phase === "check") return verdict(session);
    return session.submit({ summary: "Paper Stars appears in the saved library.",
      insights: [insight(session.search({ query: "Plume" }).items[0].reference_id, "Plume is on the shelf.")] });
  });
  await state.application.buildListenerProfile({ runtimeFactory });
  commitSpotifyQuickImport(state.store, library(["Plume", "Ridge"]));
  const read = async () => compactListenerProfile(await state.application.getListenerProfile());
  const collection = await read();
  assert.equal(collection.coverage.listening_events, 0);
  assert.equal(collection.previous_reading, true);
  syncOnePlay(state, "2026-08-01T12:00:00.000Z");
  await state.application.buildListenerProfile({ runtimeFactory });
  syncOnePlay(state, "2026-09-02T12:00:00.000Z");
  commitSpotifyQuickImport(state.store, library(["Plume", "Ridge", "Cove"]));
  assert.equal((await read()).previous_reading, true, "simultaneous later plays do not hide changed curation");
});

test("after a choice changes, the reading stays in view as the previous one, with the current choices and what changed", async t => {
  const state = await fixture(t);
  state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Smaller artist", stance: "avoid",
    occurredAt: "2026-09-01T00:00:00.000Z" });
  await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  const built = compactListenerProfile(await state.application.getListenerProfile());
  assert.equal(built.state, "current");
  assert.equal(built.choices_since_reading, undefined);
  assert.deepEqual(built.listener_choices, { total: 1, items: [{ stance: "avoid", subject: "artist", name: "Smaller artist",
    chosen_at: "2026-09-01T00:00:00.000Z" }] });

  const correction = state.store.listListenerCorrections({ subjectId })[0];
  state.store.retractListenerCorrection({ subjectId, correctionId: correction.correction_id });
  state.store.recordListenerCorrection({ subjectId, entityType: "track", label: "Quiet interest", artistCredit: "Smaller artist", stance: "like" });
  const stale = compactListenerProfile(await state.application.getListenerProfile());
  assert.equal(stale.state, "stale");
  assert.equal(stale.previous_reading, true);
  assert.match(stale.note, /the listener's choices win/u);
  assert.ok(stale.summary && stale.claims.length);
  assert.equal(stale.listener_assertions, undefined, "the previous reading's own choices are out of date");
  assert.deepEqual(stale.listener_choices.items.map(choice => [choice.stance, choice.name, choice.artist]), [["like", "Quiet interest", "Smaller artist"]]);
  assert.deepEqual(stale.choices_since_reading.added.map(choice => choice.name), ["Quiet interest"]);
  assert.deepEqual(stale.choices_since_reading.retracted.map(choice => [choice.stance, choice.name]), [["avoid", "Smaller artist"]]);
  assert.doesNotMatch(JSON.stringify(stale.listener_choices), /correction_id|evidence_id/u);
});

test("cancelling during model setup leaves the foreground profile build in control", async t => {
  const state = await fixture(t);
  const built = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  syncOnePlay(state, "2026-09-02T12:00:00.000Z");
  const configuring = Promise.withResolvers();
  const configured = Promise.withResolvers();
  const backgroundFactory = scriptedRuntime();
  const background = state.application.refreshListenerProfile({
    now: Date.parse(built.revision.built_at) + 8 * 86_400_000,
    runtimeFactory: async () => {
      configuring.resolve();
      await configured.promise;
      return backgroundFactory();
    },
  });
  await configuring.promise;
  const manual = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime(async session => {
    if (session.phase === "check") return verdict(session);
    configured.resolve();
    await assert.rejects(background, { name: "AbortError" });
    return write(session);
  }) });
  assert.equal(manual.revision.sequence, 2);
});

test("the background refresh waits for a week of new plays, and half a day after any build attempt", async t => {
  const state = await fixture(t);
  const built = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  const day = 86_400_000;
  const builtAt = Date.parse(built.revision.built_at);
  const refuse = () => { throw new Error("model must not run"); };
  assert.equal((await state.application.refreshListenerProfile({ runtimeFactory: refuse })).state, "current");
  syncOnePlay(state, "2026-09-02T12:00:00.000Z");
  assert.equal((await state.application.refreshListenerProfile({ now: builtAt + day, runtimeFactory: refuse })).state, "waiting");
  const weekly = await state.application.refreshListenerProfile({ now: builtAt + 8 * day, runtimeFactory: scriptedRuntime() });
  assert.equal(weekly.state, "ready");
  assert.equal(weekly.revision.sequence, 2);
  // A changed choice is due at once, but not within half a day of the last attempt.
  state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Smaller artist", stance: "avoid" });
  assert.equal((await state.application.refreshListenerProfile({ now: Date.now() + 3_600_000, runtimeFactory: refuse })).state, "waiting");
  const corrected = await state.application.refreshListenerProfile({ now: Date.now() + 13 * 3_600_000, runtimeFactory: scriptedRuntime() });
  assert.equal(corrected.revision.sequence, 3);
});

test("an upkeep tick waits while a requested profile build connects to the model", async t => {
  const state = await fixture(t);
  const built = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  syncOnePlay(state, "2026-09-02T12:00:00.000Z");
  const configured = scriptedRuntime();
  const result = await state.application.buildListenerProfile({ runtimeFactory: async () => {
    const refresh = await state.application.refreshListenerProfile({
      now: Date.parse(built.revision.built_at) + 8 * 86_400_000,
      runtimeFactory: () => { throw new Error("upkeep tried to start a second build"); },
    });
    assert.equal(refresh.state, "waiting");
    return configured();
  } });
  assert.equal(result.revision.sequence, 2);
});

test("the background refresh leaves a reading a newer Moondog wrote, and the listener's own build replaces it", async t => {
  const state = await fixture(t);
  await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  const { DatabaseSync } = await import("node:sqlite");
  const saveAs = version => {
    const raw = new DatabaseSync(path.join(state.root, "listening-history.sqlite"));
    raw.prepare("UPDATE listener_profile_revisions SET record_json = json_set(record_json, '$.synthesis_version', ?)").run(version);
    raw.close();
  };
  const later = Date.now() + 13 * 3_600_000;
  const refuse = () => { throw new Error("model must not run"); };
  saveAs("listener-synthesis/99");
  assert.equal((await state.application.getListenerProfile()).state, "stale");
  assert.equal((await state.application.refreshListenerProfile({ now: later, runtimeFactory: refuse })).state, "newer_version");
  const own = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  assert.equal(own.state, "ready");
  assert.equal(own.revision.sequence, 2);
  assert.equal(own.revision.state, "current");
  // An older version's reading is still rebuilt in the background.
  saveAs("listener-synthesis/1");
  const rebuilt = await state.application.refreshListenerProfile({ now: Date.now() + 26 * 3_600_000, runtimeFactory: scriptedRuntime() });
  assert.equal(rebuilt.state, "ready");
  assert.equal(rebuilt.revision.sequence, 3);
});

// An older Moondog only leaves a reading alone when its synthesis number is higher, so the same
// stored data must keep its input digest within one synthesis version.
test("the same plays, saves and playlists keep their profile input digest within a synthesis version", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 8, 3, 12) });
  const state = await fixture(t);
  commitSpotifyQuickImport(state.store, prepareSpotifyQuickImport({ subjectId, capturedAt: "2026-09-02T00:00:00.000Z",
    page: { provider: "spotify", items: [] }, librarySnapshot: {
      saved_tracks: [{ id: "A".repeat(22), name: "Saved song", artists: [{ name: "Shelf artist" }], added_at: "2026-08-20T00:00:00.000Z" }],
      saved_albums: [], followed_artists: [], top_tracks: {}, top_artists: {},
      playlists: [{ id: "shelf-playlist", name: "Shelf", tracks: [
        { id: "B".repeat(22), name: "Listed song", artists: ["Shelf artist"], position: 1 }] }] } }));
  const { LISTENER_PROFILE_SYNTHESIS_VERSION } = await import("../../src/profile/listener-profile-build.mjs");
  const digests = { "listener-synthesis/6": "41c75c72fbcd79f55f83fab6cb38cd8afe545edc91c55c27dc17303341fa38b0" };
  assert.equal(state.application.getProfileBuildContext().input.input_digest, digests[LISTENER_PROFILE_SYNTHESIS_VERSION],
    "the input digest changed: bump LISTENER_PROFILE_SYNTHESIS_VERSION and record the new digest here");
});

test("the Pi runtime writes with the dossier and checks in a fresh session through its own tools", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2032, 11, 1, 12) });
  const state = await fixture(t, bundle(2));
  const rankedAt = "2024-04-08T14:00:00.000Z";
  commitSpotifyQuickImport(state.store, prepareSpotifyQuickImport({
    subjectId, capturedAt: rankedAt, page: { provider: "spotify", items: [] },
    librarySnapshot: { saved_tracks: [], saved_albums: [], followed_artists: [], playlists: [], top_tracks: {},
      top_artists: { short_term: [{ name: "Shelf Tide", rank: 1 }] } },
  }));
  assert.equal(state.application.recentAttention().stored_plays.plays, 0);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new ProfileBuildRuntime({ models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const initial = context => {
    const content = context.messages.find(message => message.role === "user").content;
    const packet = JSON.parse(typeof content === "string" ? content : content.map(item => item.text ?? "").join(""));
    assert.equal(packet.today_utc, "2032-12-01");
    for (const dossier of [packet.dossier, smallContextProfileDossier(packet.dossier)]) {
      assert.equal(dossier.context.recent_window_ends_at, "2026-08-01T00:01:00.000Z");
      assert.equal(dossier.context.recent_window_days, 90);
      assert.equal(dossier.recent_artists[0].name, "Dominant artist");
      assert.equal(dossier.spotify_top.observed_at, rankedAt);
      assert.equal(dossier.spotify_top.artists[0].ranks["the last four weeks"], 1);
    }
    const instructions = JSON.stringify([context.systemPrompt, ...context.messages.filter(item => item.role === "system")]);
    assert.match(instructions, /leave present listening unknown/u);
    assert.doesNotMatch(instructions, /Recent listening shows current attention/u);
    if (packet.phase === "check") assert.match(instructions, /old plays or Spotify ranks presented as current/u);
    return packet;
  };
  faux.setResponses([context => {
    const value = initial(context);
    assert.equal(value.phase, "synthesis");
    const full = listenerProfileDossier(state.application.getProfileBuildContext().input);
    assert.deepEqual(value.dossier, JSON.parse(JSON.stringify(full)));
    assert.equal(value.candidate, undefined);
    const tools = JSON.stringify(context.tools ?? context.messages[0]);
    assert.match(tools, /moondog_submit_listener_profile/u);
    assert.doesNotMatch(tools, /moondog_record_profile_check|moondog_read_profile_digest|moondog_record_profile_findings/u);
    const leader = value.dossier.lifetime_artists[0];
    return fauxAssistantMessage([fauxToolCall("moondog_submit_listener_profile", { summary: "Your listening centers on one artist.",
      insights: [insight(leader.ref, `${leader.name} leads your listening.`)] })], { stopReason: "toolUse" });
  }, context => {
    const value = initial(context);
    assert.equal(value.phase, "check");
    assert.equal(value.candidate.insights.length, 1);
    assert.ok(value.candidate.cited_evidence.length > 0);
    const tools = JSON.stringify(context.tools ?? context.messages[0]);
    assert.match(tools, /moondog_record_profile_check/u);
    assert.doesNotMatch(tools, /moondog_submit_listener_profile/u);
    return fauxAssistantMessage([fauxToolCall("moondog_record_profile_check", {
      candidate_id: value.candidate.candidate_id, verdict: "pass", issues: [] })], { stopReason: "toolUse" });
  }]);
  let output = "";
  const result = await runListenerProfileCommand({ application: state.application, args: ["build"],
    runtimeFactory: async () => runtime, output: { write: text => { output += text; } } });
  assert.equal(result.state, "ready");
  assert.equal(result.revision.verification.state, "passed");
  assert.match(output, /Saved your new listening profile/u);
  assert.equal(runtime.activeAgent, null);
});

test("an 8K profile with many Likes keeps its Avoid and finds omitted evidence, and a cut reply there names the context window", async t => {
  const state = await fixture(t);
  for (let index = 0; index < 105; index++) {
    state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: `Workshop Group ${index}`, stance: "like" });
  }
  state.store.recordListenerCorrection({ subjectId, entityType: "track", label: "Paper Boats", artistCredit: "River Hall", stance: "avoid" });
  const { input } = state.application.getProfileBuildContext();
  const full = listenerProfileDossier(input);
  const includesAvoid = dossier => dossier.explicit_choices.some(choice =>
    choice.stance === "avoid" && choice.label === "Paper Boats" && choice.artist_credit === "River Hall");
  assert.equal(full.explicit_choices.length, 100);
  assert.ok(includesAvoid(full));
  const leader = full.lifetime_artists[0];
  const faux = fauxProvider({ models: [{ id: "fictional-8k", contextWindow: 8192, maxTokens: 8192 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  const available = context => clampMaxTokensToContext(model, context, model.maxTokens);
  const user = context => JSON.parse(context.messages.find(message => message.role === "user").content[0].text);
  const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
  let tail;
  faux.setResponses([context => {
    const value = user(context);
    assert.equal(value.dossier.sections.history_tracks, 141);
    assert.equal(value.dossier.sections.listener_preferences, 105);
    assert.ok(value.dossier.explicit_choices.some(choice => choice.stance === "like"));
    assert.ok(includesAvoid(value.dossier));
    assert.equal(value.dossier.context.recent_window_ends_at, input.manifest.context.reference_date);
    assert.equal(value.dossier.lifetime_artists[0].ref, leader.ref);
    assert.deepEqual(value.dossier.lifetime_artists[0].yearly_plays, leader.yearly_plays);
    assert.equal(value.dossier.recent_artists[0].lifetime_rank, 1);
    assert.doesNotMatch(JSON.stringify(value.dossier), /Quiet interest/u);
    assert.ok(available(context) > 600);
    return call("moondog_search_profile_evidence", { section: "history_tracks" });
  }, context => {
    const page = JSON.parse(context.messages.at(-1).content[0].text);
    assert.deepEqual([page.total, page.items.length, page.next_offset], [141, 2, 2]);
    return call("moondog_search_profile_evidence", { section: "history_tracks", query: "Quiet interest" });
  }, context => {
    const result = JSON.parse(context.messages.at(-1).content[0].text);
    tail = result.items[0].reference_id;
    assert.equal(result.items[0].data.label, "Quiet interest");
    assert.ok(available(context) > 600);
    return call("moondog_submit_listener_profile", {
      summary: "Your listening centers on Dominant artist and includes a smaller interest.",
      insights: [insight(leader.ref, "Dominant artist leads the imported history."),
        insight(tail, "Quiet interest also appears in the history.")],
    });
  }, context => {
    const { candidate, dossier } = user(context);
    assert.ok(includesAvoid(dossier));
    assert.equal(dossier.context.recent_window_ends_at, input.manifest.context.reference_date);
    assert.ok(available(context) >= 512);
    assert.equal(candidate.insights[1].supporting_refs[0], tail);
    return call("moondog_record_profile_check", { candidate_id: candidate.candidate_id, verdict: "pass", issues: [] });
  }]);
  const runtime = new ProfileBuildRuntime({ models, model, provider: "faux", modelId: model.id });
  const result = await runListenerProfileCommand({ application: state.application, args: ["build"],
    runtimeFactory: async () => runtime, output: { write() {} } });
  assert.equal(result.revision.verification.state, "passed");
  assert.equal(result.revision.listener_choices.total, 106);
  assert.equal(faux.getPendingResponseCount(), 0);

  const tooSmall = new ProfileBuildRuntime({ models, model: { ...model, contextWindow: 4096 }, provider: "faux", modelId: model.id });
  const calls = faux.state.callCount;
  await assert.rejects(state.application.buildListenerProfile({ force: true, runtimeFactory: async () => tooSmall }),
    { code: "profile_model_context_limit", message: /context window.*\/model.*\/profile build/iu });
  assert.equal(faux.state.callCount, calls);
  assert.equal((await state.application.getListenerProfile()).revision_id, result.revision.revision_id);
  for (const [maxTokens, code] of [[8192, "profile_model_context_limit"], [128, "profile_model_output_limit"]]) {
    const limited = new ProfileBuildRuntime({ models, model: { ...model, maxTokens }, provider: "faux", modelId: model.id });
    faux.setResponses([fauxAssistantMessage([fauxText("An unfinished reply")], { stopReason: "length" })]);
    await assert.rejects(state.application.buildListenerProfile({ force: true, runtimeFactory: async () => limited }), { code });
  }
});

test("the compact profile writer and checker find omitted named choices with their original source", async t => {
  const state = await fixture(t);
  const title = "Drift by Night";
  for (const artistCredit of ["Línen Harbor", "Linen Harbor Tribute"]) {
    state.store.recordListenerCorrection({ subjectId, entityType: "track", label: title, artistCredit,
      stance: "like", occurredAt: "2021-01-01T00:00:00.000Z" });
  }
  for (let i = 0; i < 16; i++) {
    state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: `Newer choice ${i}`,
      stance: i % 2 ? "like" : "avoid", occurredAt: "2025-01-01T00:00:00.000Z" });
  }
  const source = { subjectId, capturedAt: "2026-09-01T00:00:00.000Z", archiveSha256: "b".repeat(64), archiveSizeBytes: 4096 };
  const library = { tracks: [], albums: [], artists: [],
    bannedTracks: [{ track: title, artist: "Sált Glade", uri: "spotify:track:0000000000000000000240" }] };
  const history = projectSpotifyAccountDataHistory({ ...source, records: [], memberNames: ["StreamingHistory_music_0.json"] });
  state.store.ingestImport(mergeSpotifyAccountProfile(history,
    projectSpotifyAccountDataProfile({ ...source, documents: { "YourLibrary.json": library } })));

  const faux = fauxProvider({ models: [{ id: "fictional-8k", contextWindow: 8192, maxTokens: 8192 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  const runtime = new ProfileBuildRuntime({ models, model, provider: "faux", modelId: model.id });
  const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
  const request = context => JSON.parse(context.messages.find(message => message.role === "user").content[0].text);
  const response = context => JSON.parse(context.messages.at(-1).content[0].text);
  function findOmitted(context, args) {
    const choices = request(context).dossier.explicit_choices;
    assert.equal(choices.length, 6);
    assert.ok(choices.every(choice => choice.label !== title));
    return call("moondog_search_profile_evidence", args);
  }
  function readChoice(context, artist, stance, imported) {
    const page = response(context);
    assert.equal(page.total, 1);
    const row = page.items[0];
    assert.equal(row.section, stance === "like" ? "listener_preferences" : "listener_avoids");
    assert.deepEqual([row.data.label, row.data.artist_credit, row.data.stance, !!row.data.from_import], [title, artist, stance, imported]);
    assert.doesNotMatch(JSON.stringify(page), /spotify:track:|subject_id|correction_id|evidence_id/u);
    return call("moondog_read_profile_evidence", { reference_id: row.reference_id });
  }
  faux.setResponses([
    ctx => findOmitted(ctx, { section: "listener_preferences", query: "Drift by Night by Linen Harbor" }),
    ctx => readChoice(ctx, "Línen Harbor", "like", false),
    ctx => {
      assert.match(response(ctx).explanation.basis, /You said you like.*Línen Harbor/u);
      const leader = request(ctx).dossier.lifetime_artists[0];
      return call("moondog_submit_listener_profile", { summary: "One artist leads the imported listening.",
        insights: [insight(leader.ref, `${leader.name} leads the imported plays.`)] });
    },
    ctx => findOmitted(ctx, { query: "Drift by Night by Salt Glade" }),
    ctx => readChoice(ctx, "Sált Glade", "avoid", true),
    ctx => {
      assert.match(response(ctx).explanation.basis, /banned-tracks snapshot captured at 2026-09-01/u);
      return call("moondog_record_profile_check", { candidate_id: request(ctx).candidate.candidate_id, verdict: "pass", issues: [] });
    },
  ]);
  const built = await runListenerProfileCommand({ application: state.application, args: ["build"], runtimeFactory: async () => runtime,
    output: { write() {} } });
  assert.equal(built.revision.verification.state, "passed");
  assert.equal(faux.getPendingResponseCount(), 0);
});

test("a profile above 8K selects evidence using the full Pi request, including its tools", async t => {
  const state = await fixture(t);
  const full = listenerProfileDossier(state.application.getProfileBuildContext().input);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const prompt = context => JSON.parse(context.messages.find(message => message.role === "user").content[0].text);
  const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
  let fullWriter;
  for (const contextWindow of [65536, 14336]) {
    const model = { ...faux.getModel(), contextWindow, maxTokens: 8192 };
    const runtime = new ProfileBuildRuntime({ models, model, provider: model.provider, modelId: model.id });
    faux.setResponses([context => {
      const { dossier } = prompt(context);
      if (contextWindow === 65536) {
        fullWriter = context.messages;
        assert.deepEqual(dossier, JSON.parse(JSON.stringify(full)));
      } else {
        const room = messages => clampMaxTokensToContext(model, messages, model.maxTokens);
        assert.ok(room(fullWriter.filter(message => message.role === "user")) >= PROFILE_REPLY_ROOM.write);
        assert.ok(room(fullWriter) < PROFILE_REPLY_ROOM.write);
        assert.ok(room(context.messages) >= PROFILE_REPLY_ROOM.write);
        assert.ok(dossier.lifetime_tracks.length < full.lifetime_tracks.length);
      }
      assert.equal(dossier.lifetime_artists[0].ref, full.lifetime_artists[0].ref);
      return call("moondog_submit_listener_profile", { summary: "One artist recurs throughout the imported history.",
        insights: [insight(dossier.lifetime_artists[0].ref, "Dominant artist leads your listening.")] });
    }, context => {
      assert.ok(clampMaxTokensToContext(model, context, model.maxTokens) >= PROFILE_REPLY_ROOM.check);
      return call("moondog_record_profile_check", { candidate_id: prompt(context).candidate.candidate_id, verdict: "pass", issues: [] });
    }]);
    const result = await state.application.buildListenerProfile({ force: true, runtimeFactory: async () => runtime });
    assert.equal(result.revision.verification.state, "passed");
  }
});

test("a mid-size window gets the compact dossier when the full one leaves too little reply room, and a cut reply names the window", async t => {
  const state = await fixture(t);
  const full = listenerProfileDossier(state.application.getProfileBuildContext().input);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  // This fixture's full dossier leaves about 3.3K tokens of reply room at 14,336 and 5.3K at 16,384.
  for (const [contextWindow, maxTokens, compact, code] of [
    [14336, 8192, true, "profile_model_context_limit"],
    [16384, 8192, false, "profile_model_context_limit"],
    [65536, 4096, false, "profile_model_output_limit"],
  ]) {
    const model = { ...faux.getModel(), contextWindow, maxTokens };
    faux.setResponses([context => {
      const { dossier } = JSON.parse(context.messages.find(message => message.role === "user").content[0].text);
      assert.equal(dossier.lifetime_tracks.length < full.lifetime_tracks.length, compact, `compact at ${contextWindow}`);
      assert.ok(clampMaxTokensToContext(model, context, model.maxTokens) >= PROFILE_REPLY_ROOM.write);
      return fauxAssistantMessage([fauxText("An unfinished profile")], { stopReason: "length" });
    }]);
    const runtime = new ProfileBuildRuntime({ models, model, provider: model.provider, modelId: model.id });
    await assert.rejects(state.application.buildListenerProfile({ force: true, runtimeFactory: async () => runtime }), { code });
    assert.equal(faux.getPendingResponseCount(), 0);
  }
});

test("the reading is written in the listener's language, and checking stays language-neutral", async t => {
  const userInput = context => {
    const content = context.messages.find(message => message.role === "user").content;
    return JSON.parse(typeof content === "string" ? content : content.map(item => item.text ?? "").join(""));
  };
  const state = await fixture(t, bundle(2));
  state.application.locale = "es";
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new ProfileBuildRuntime({ models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const prompts = [];
  faux.setResponses([context => {
    prompts.push(JSON.stringify(context.messages[0]));
    const value = userInput(context);
    const leader = value.dossier.lifetime_artists[0];
    return fauxAssistantMessage([fauxToolCall("moondog_submit_listener_profile", { summary: "Tu escucha gira en torno a un artista.",
      insights: [insight(leader.ref, `${leader.name} encabeza tu escucha.`)] })], { stopReason: "toolUse" });
  }, context => {
    prompts.push(JSON.stringify(context.messages[0]));
    const value = userInput(context);
    return fauxAssistantMessage([fauxToolCall("moondog_record_profile_check", {
      candidate_id: value.candidate.candidate_id, verdict: "pass", issues: [] })], { stopReason: "toolUse" });
  }]);
  const result = await runListenerProfileCommand({ application: state.application, args: ["build"],
    runtimeFactory: async () => runtime, output: { write() {} } });
  assert.equal(result.state, "ready");
  assert.match(prompts[0], /Write the summary and insights in Spanish\./u);
  assert.doesNotMatch(prompts[1], /in Spanish/u);
});

test("a profile output limit preserves the last reading and draft without retrying a truncated turn", async t => {
  const state = await fixture(t, bundle(2));
  const previous = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Dominant artist", stance: "like" });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new ProfileBuildRuntime({ models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const build = () => state.application.buildListenerProfile({ runtimeFactory: async () => runtime });
  const prompt = context => {
    const content = context.messages.find(message => message.role === "user").content;
    return JSON.parse(typeof content === "string" ? content : content[0].text);
  };
  const unused = fauxAssistantMessage([fauxText("Unexpected retry.")]);
  const failure = { code: "profile_model_output_limit", message: /output limit.*\/model.*\/profile build/iu };
  faux.setResponses([fauxAssistantMessage([fauxText("An unfinished draft")], { stopReason: "length" }), unused]);
  await assert.rejects(build(), failure);
  assert.equal(faux.getPendingResponseCount(), 1);
  const ref = state.application.getProfileBuildContext().input.evidence.keys().next().value;
  const summary = "The draft written before the check was cut short.";
  let draftId;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_submit_listener_profile", { summary,
      insights: [insight(ref, "This artist recurs in the imported listening.")] })], { stopReason: "toolUse" }),
    context => {
      draftId = prompt(context).candidate.candidate_id;
      return fauxAssistantMessage([fauxToolCall("moondog_read_profile_evidence", { reference_id: ref })], { stopReason: "toolUse" });
    },
    context => {
      const read = context.messages.find(message => message.role === "toolResult");
      assert.equal(read.toolName, "moondog_read_profile_evidence");
      assert.equal(read.isError, false);
      return fauxAssistantMessage([fauxToolCall("moondog_record_profile_check", { candidate_id: draftId })], { stopReason: "length" });
    },
    unused,
  ]);
  await assert.rejects(build(), failure);
  assert.equal(faux.getPendingResponseCount(), 1);
  await state.application.close();
  await state.open();
  const reading = await state.application.getListenerProfile();
  assert.equal(reading.revision_id, previous.revision.revision_id);
  assert.equal(reading.last_build_failure.code, failure.code);
  assert.match(reading.last_build_failure.message, failure.message);
  faux.setResponses([context => {
    assert.equal(context.messages.some(message => message.role === "toolResult"), false);
    const { phase, candidate } = prompt(context);
    assert.equal(phase, "check");
    assert.equal(candidate.candidate_id, draftId);
    return fauxAssistantMessage([fauxToolCall("moondog_record_profile_check", {
      candidate_id: draftId, verdict: "pass", issues: [],
    })], { stopReason: "toolUse" });
  }]);
  const resumed = await build();
  assert.equal(faux.getPendingResponseCount(), 0);
  assert.equal(resumed.revision.summary, summary);
  assert.equal(resumed.revision.parent_revision_id, previous.revision.revision_id);
});

test("profile failures keep the provider diagnosis and the saved draft", async t => {
  const state = await fixture(t, bundle(2));
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new ProfileBuildRuntime({ models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const leader = state.application.getProfileBuildContext().input.evidence.keys().next().value;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_submit_listener_profile", { summary: "Saved before a provider outage.",
      insights: [insight(leader, "This evidence leads your listening.")] })], { stopReason: "toolUse" }),
    fauxAssistantMessage([], { stopReason: "error", errorMessage: "503 Service unavailable" }),
  ]);
  await assert.rejects(state.application.buildListenerProfile({ runtimeFactory: async () => runtime }), error => {
    assert.match(error.message, /503 Service unavailable/u);
    assert.match(error.message, /saved draft are kept/u);
    return true;
  });
  assert.equal(runtime.activeAgent, null);
  const phases = [];
  const resumed = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime(async session => {
    phases.push(session.phase);
    return session.phase === "check" ? verdict(session) : write(session);
  }) });
  assert.deepEqual(phases, ["check"]);
  assert.equal(resumed.revision.summary, "Saved before a provider outage.");
});

test("a fresh Pi listening session receives the saved reading, evidence tools and updated constraints", async t => {
  const state = await fixture(t, bundle(3));
  await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  await state.application.close();
  await state.open();
  const catalog = t.mock.method(state.store, "profileCatalog");
  const digest = t.mock.method(state.store, "profileEvidenceRevision");
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: state.application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  faux.setResponses([context => {
    const prompt = JSON.stringify(context.messages);
    assert.match(prompt, /Saved listener reading/u);
    assert.match(prompt, /a smaller interest stays with you/u);
    return fauxAssistantMessage([fauxToolCall("moondog_profile_saved", { limit: 1 })], { stopReason: "toolUse" });
  }, context => {
    const result = context.messages.find(message => message.role === "toolResult" && message.toolName === "moondog_profile_saved");
    const page = JSON.parse(result.content[0].text);
    assert.equal(page.state, "current");
    return fauxAssistantMessage([fauxToolCall("moondog_profile_saved", { claim_id: page.claims[0].claim_id })], { stopReason: "toolUse" });
  }, context => {
    assert.match(JSON.stringify(context.messages), /supporting_evidence/u);
    return fauxAssistantMessage([fauxText("Recovered the saved reading and its evidence.")]);
  }]);
  assert.match((await runtime.prompt("Use my saved profile to explain a recommendation.")).text, /Recovered/u);
  assert.equal(catalog.mock.callCount(), 1, "model turns and evidence reads reuse the unchanged input");
  assert.equal(digest.mock.callCount(), 1);
  state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Dominant artist", stance: "avoid" });
  const fresh = new PiAgentRuntime({ application: state.application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  faux.setResponses([context => {
    const prompt = JSON.stringify(context.messages);
    // The previous reading stays in view, marked as such, under the new Avoid.
    const lines = context.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
      .map(part => part.text ?? "").find(text => text.includes("[Saved listener reading")).split("\n");
    const reading = JSON.parse(lines[lines.findIndex(line => line.startsWith("[Saved listener reading")) + 1]);
    assert.equal(reading.state, "stale");
    assert.equal(reading.previous_reading, true);
    assert.match(reading.summary, /a smaller interest stays with you/u);
    assert.deepEqual(reading.choices_since_reading.added.map(choice => [choice.stance, choice.name]), [["avoid", "Dominant artist"]]);
    assert.deepEqual(reading.listener_choices.items.map(choice => choice.name), ["Dominant artist"]);
    return fauxAssistantMessage([fauxText("The saved reading needs an update.")]);
  }]);
  await fresh.prompt("What fits my current taste?");
  assert.equal(catalog.mock.callCount(), 2, "a local correction invalidates the saved input");
  assert.equal(digest.mock.callCount(), 2);
});

test("ordinary Pi turns skip build analysis when no saved reading exists", async t => {
  const state = await fixture(t, bundle(3));
  const catalog = t.mock.method(state.store, "profileCatalog");
  const digest = t.mock.method(state.store, "profileEvidenceRevision");
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: state.application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_profile_saved", {})], { stopReason: "toolUse" }),
    context => {
      const result = context.messages.find(message => message.role === "toolResult" && message.toolName === "moondog_profile_saved");
      assert.equal(JSON.parse(result.content[0].text).state, "missing");
      return fauxAssistantMessage([fauxText("No saved reading yet.")]);
    },
    fauxAssistantMessage([fauxText("Ready to listen.")]),
  ]);
  await runtime.prompt("Do I have a saved listening profile?");
  await runtime.prompt("Let's listen.");
  assert.equal(catalog.mock.callCount(), 0);
  assert.equal(digest.mock.callCount(), 0);
});

test("with no saved reading, the listener's choices still reach the model, without build analysis", async t => {
  const state = await fixture(t, bundle(3));
  state.store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Smaller artist", stance: "avoid",
    occurredAt: "2026-09-01T00:00:00.000Z" });
  const catalog = t.mock.method(state.store, "profileCatalog");
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: state.application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  faux.setResponses([context => {
    const lines = context.messages.flatMap(message => [message.content].flat())
      .flatMap(part => typeof part === "string" ? part : part?.text ?? "").join("\n").split("\n");
    const reading = JSON.parse(lines[lines.findIndex(line => line.startsWith("[Saved listener reading")) + 1]);
    assert.deepEqual(reading, { state: "missing", listener_choices: { total: 1, items: [{ stance: "avoid", subject: "artist",
      name: "Smaller artist", chosen_at: "2026-09-01T00:00:00.000Z" }] } });
    return fauxAssistantMessage([fauxText("Noted.")]);
  }]);
  await runtime.prompt("Let's listen.");
  assert.equal(catalog.mock.callCount(), 0);
  assert.deepEqual(compactListenerProfile({ state: "missing", listener_choices: { total: 0, items: [] } }), { state: "missing" });
});

test("saved input detects other connections and new imports without rescanning unchanged evidence", async t => {
  const state = await fixture(t, bundle(3));
  await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  await state.application.close();
  await state.open();
  const other = await openListeningHistoryStore({ databasePath: path.join(state.root, "listening-history.sqlite") });
  try {
    const catalog = t.mock.method(state.store, "profileCatalog");
    const digest = t.mock.method(state.store, "profileEvidenceRevision");
    assert.equal((await state.application.getListenerProfile()).state, "current");
    assert.equal((await state.application.getListenerProfile()).state, "current");
    assert.equal(catalog.mock.callCount(), 1);
    assert.equal(digest.mock.callCount(), 1);

    other.recordListenerCorrection({ subjectId, entityType: "artist", label: "Dominant artist", stance: "avoid" });
    assert.equal((await state.application.getListenerProfile()).state, "stale");
    assert.equal((await state.application.getListenerProfile()).state, "stale");
    assert.equal(catalog.mock.callCount(), 2);
    assert.equal(digest.mock.callCount(), 2);
    assert.ok([...state.application.getProfileBuildContext().input.evidence.values()].some(entry => entry.section === "listener_avoids"));

    state.store.ingestImport(bundle(4, "b"));
    assert.equal((await state.application.getListenerProfile()).state, "stale");
    assert.equal(state.application.getProfileBuildContext().input.manifest.coverage.effective_listening_events, 4);
    assert.equal(catalog.mock.callCount(), 3);
    assert.equal(digest.mock.callCount(), 3);
  } finally { other.close(); }
});

test("saved profile CLI reads and unchanged builds bypass unrelated startup services", async t => {
  const state = await fixture(t, bundle(3));
  state.store.localSubjectId({ preferredSubjectId: subjectId, create: true });
  const built = await state.application.buildListenerProfile({ runtimeFactory: scriptedRuntime() });
  await state.application.close();
  const marker = path.join(state.root, "codex-probed");
  const codex = path.join(state.root, "codex");
  await writeFile(codex, '#!/bin/sh\n: > "$MOONDOG_PROBE_MARKER"\nexit 1\n', { mode: 0o700 });
  for (const file of ["memory.sqlite", "settings.json", "spotify.json", "auth.json"]) {
    await writeFile(path.join(state.root, file), "invalid unrelated service state");
  }
  const environment = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("MOONDOG_"))),
    MOONDOG_STATE_HOME: state.root, MOONDOG_CONFIG_HOME: state.root,
    MOONDOG_CODEX_BIN: codex, MOONDOG_PROBE_MARKER: marker, MOONDOG_UPDATE_CHECK: "off",
  };
  const run = args => promisify(execFile)(process.execPath,
    ["--disable-warning=ExperimentalWarning", fileURLToPath(new URL("../../scripts/moondog.mjs", import.meta.url)), "profile", ...args, "--json"],
    { env: environment, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 });
  const saved = JSON.parse((await run(["saved"])).stdout);
  assert.equal(saved.revision_id, built.revision.revision_id);
  assert.equal(saved.state, "current");
  const explained = JSON.parse((await run(["explain", "1"])).stdout);
  assert.equal(explained.claim.claim_id, saved.claims[0].claim_id);
  assert.ok(explained.supporting_evidence.length);
  assert.equal(JSON.parse((await run(["build"])).stdout).state, "unchanged");
  await assert.rejects(run(["build", "--force"]), error => {
    assert.match(error.stderr, /runtime settings are not valid JSON/u);
    return true;
  });
  await assert.rejects(access(marker), { code: "ENOENT" });
});

test("the agent reads the profile summary of a listener who imported only Spotify", async t => {
  const state = await fixture(t, bundle(3));
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: state.application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_profile_summary", {})], { stopReason: "toolUse" }),
    context => {
      const result = context.messages.find(message => message.role === "toolResult" && message.toolName === "moondog_profile_summary");
      assert.equal(result.isError, false, result.content[0].text);
      const summary = JSON.parse(result.content[0].text);
      assert.equal(summary.coverage.aggregate_play_count, undefined);
      assert.equal(summary.source, undefined);
      assert.equal(summary.listening_source.kind, "private_effective_listening_evidence");
      return fauxAssistantMessage([fauxText("Mostly one artist so far.")]);
    },
  ]);
  assert.equal((await runtime.prompt("What does my listening say?")).text, "Mostly one artist so far.");
});
