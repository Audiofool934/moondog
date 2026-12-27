import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { runWindowRoom } from "../../app/window-room.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { openLocalMemoryStore } from "../../src/memory/local-memory-store.mjs";
import { projectSpotifyRecentActivity } from "../../src/integrations/spotify/recent-activity.mjs";
import { openEphemeralListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";

const subjectId = "0b6f8a84-7d0a-5d3e-9a51-3f7f3c2b9e10";
const settle = () => new Promise((resolve) => { setTimeout(resolve, 80); });
const runtime = { publicStatus: () => ({ state: "offline" }), reset() {}, restoreSession() {} };

// Fictional plays as the recent-play sync reads them: one band played often, one song once.
function syncPlays(store) {
  const plays = [];
  for (let day = 1; day <= 12; day += 1) {
    plays.push([`hp${day % 3}`, ["Slow Static", "Pine Light", "Low Tide"][day % 3], ["The Hollow Pines"], `2026-10-${String(day).padStart(2, "0")}T21:00:00.000Z`]);
  }
  plays.push(["mv1", "Paper Boats", ["Mira Lune"], "2026-10-13T22:00:00.000Z"]);
  return store.ingest(projectSpotifyRecentActivity({
    subjectId,
    capturedAt: "2026-10-14T10:00:00.000Z",
    page: { provider: "spotify", items: plays.map(([id, name, artists, playedAt]) => ({
      played_at: playedAt, track: { id, name, artists, album: `${name} Record`, duration_ms: 200_000 }, context_type: "album" })) },
  }));
}

async function openTasteRoom(t, services = {}, memoryStore = null) {
  const store = await openEphemeralListeningHistoryStore();
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  syncPlays(store);
  const application = new MoondogApplication({ importsRoot: "/tmp/fictional-taste-no-imports", libraryStore, memoryStore,
    domainServices: createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId }) });
  const messages = [];
  let listener = null;
  const quit = new AbortController();
  const done = runWindowRoom({ application, runtime, modelSettings: { async models() { return { models: [] }; } },
    openConversation: async () => { throw new Error("unused"); }, ...services }, {
    port: { on(_type, fn) { listener = fn; }, start() {} }, send: (message) => { messages.push(message); }, quit: quit.signal, focus: new EventTarget(),
  });
  const stop = () => { quit.abort(); return done; };
  t.after(async () => { await stop(); store.close(); libraryStore.close(); });
  await settle();
  const last = (type) => messages.findLast((message) => message.type === type);
  const ask = (data) => listener({ data });
  return { application, ask, last, stop, messages, store };
}

test("Taste reviews older track and artist choices with their own evidence and exact Undo", async t => {
  const { application, ask, last, store } = await openTasteRoom(t);
  const choose = (target, day) => store.recordListenerCorrection({ subjectId, ...target, stance: "like",
    occurredAt: `2020-10-${String(day).padStart(2, "0")}T12:00:00Z` });
  const track = choose({ entityType: "track", label: "Slow Static", artistCredit: "The Hollow Pines" }, 1);
  const artist = choose({ entityType: "artist", label: "Mira Lune" }, 2);
  for (let day = 3; day <= 14; day++) choose({ entityType: "artist", label: `Band ${day}` }, day);
  const bounded = await application.getProfileSummary({ maxItems: 10 });
  assert.equal(bounded.listener_assertions.active.length, 10);
  assert.ok(!bounded.listener_assertions.active.some(row => row.correction_id === track.correction_id));

  await ask({ type: "taste" });
  const subjects = last("taste").subjects;
  assert.equal(subjects.filter(row => row.chosen).length, 14);
  for (const saved of [track, artist]) {
    const row = subjects.find(item => item.correctionId === saved.correction_id);
    assert.equal(row.stance, "like");
    assert.ok(row.evidence.some(item => item.id === saved.correction_id));
    await ask({ type: "taste-why", key: row.key, evidenceId: saved.correction_id });
    assert.match(last("taste-why").basis, /You said you like/u);
  }
  const row = subjects.find(item => item.correctionId === track.correction_id);
  await ask({ type: "taste-choice", key: row.key, target: row.target, stance: "retract", correctionId: row.correctionId });
  assert.equal(last("taste").subjects.find(item => item.key === row.key).chosen, false);
  assert.equal(last("taste").subjects.filter(item => item.chosen).length, 13);
  assert.ok(store.listListenerCorrections({ subjectId, includeInactive: true, limit: null })
    .some(item => item.correction_id === track.correction_id && item.state === "retracted"));

  const replacement = choose(row.target, 16);
  await ask({ type: "taste-choice", key: row.key, target: row.target, stance: "retract", correctionId: row.correctionId });
  assert.equal(last("notice").code, "taste-choice");
  assert.ok(store.listListenerCorrections({ subjectId, limit: null }).some(item => item.correction_id === replacement.correction_id));
});

test("a saved Taste request reopens with its chosen track, preserves a terminal queue, and sends through the normal prompt", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "moondog-room-taste-draft-"));
  const databasePath = path.join(dir, "memory.sqlite");
  const firstStore = await openLocalMemoryStore({ databasePath });
  const other = await openLocalMemoryStore({ databasePath });
  const calls = [];
  try {
    const first = await openTasteRoom(t, {}, firstStore);
    const session = first.last("ready").current;
    await first.ask({ type: "taste" });
    const page = first.last("taste");
    const song = page.subjects.find(row => row.label === "Paper Boats");
    const draft = `${page.ask}\n\nTrack: "Paper Boats"\nArtist: "Mira Lune"`;
    await first.ask({ type: "draft", session, text: draft, profileSeed: song.target });
    other.conversationPending(session, { ...other.conversationPending(session), queued: ["A separate terminal request"] });
    const edited = `For this afternoon.\n${draft}`;
    await first.ask({ type: "draft", session, text: edited });
    await first.stop();

    const second = await openTasteRoom(t, { runtime: { ...runtime,
      publicStatus: () => ({ state: "configured" }),
      async prompt(text, options) { calls.push([text, options.profileSeed]); return { status: "completed", text: "OK" }; },
    } }, other);
    const fresh = second.last("ready");
    assert.notEqual(fresh.current, session);
    assert.ok(fresh.sessions.some(row => row.id === session));
    await second.ask({ type: "draft", session, text: "Late edit from the closed window" });
    assert.deepEqual(second.application.conversationPending(), { draft: "", queued: [] });
    await second.ask({ type: "open", id: session });
    const target = { entityType: "track", label: "Paper Boats", artistCredit: "Mira Lune" };
    assert.deepEqual(second.last("session").pending, { draft: edited, profileSeed: target });
    assert.deepEqual(second.application.conversationPending().queued, ["A separate terminal request"]);
    await second.ask({ type: "prompt", session, text: edited, tasteDraft: true });
    assert.deepEqual(calls, [[edited, target]]);

    const changed = edited.replace("Mira Lune", "Another Artist");
    await second.ask({ type: "draft", session, text: changed });
    firstStore.conversationPending(session, { draft: "Another client rewound a message" });
    await second.ask({ type: "draft", session, text: edited });
    assert.equal(second.application.conversationPending().draft, edited, "the last save wins");
    await second.ask({ type: "prompt", session, text: edited, tasteDraft: true });
    assert.equal(calls.at(-1)[1], undefined, "typing the same metadata cannot select a track");
    await second.stop();
  } finally {
    firstStore.close(); other.close(); await rm(dir, { recursive: true, force: true });
  }
});

test("a Taste request waits for an in-flight reply and leaves newer composer text intact", async t => {
  const selected = { entityType: "track", label: "Paper Boats", artistCredit: "Mira Lune" };
  const draft = 'Find music like this.\n\nTrack: "Paper Boats"\nArtist: "Mira Lune"';
  const started = Promise.withResolvers(), release = Promise.withResolvers(), sent = Promise.withResolvers();
  const { ask, last, application } = await openTasteRoom(t, { runtime: { ...runtime,
    publicStatus: () => ({ state: "configured" }),
    async prompt(text, options) {
      application.beginConversationEntry(text);
      if (text === "First request") { started.resolve(); await release.promise; }
      application.finishConversationEntry({ status: "completed", text: "Done" });
      if (text === draft) sent.resolve(options.profileSeed);
      return { status: "completed", text: "Done" };
    },
  } });
  const session = last("ready").current;
  const first = ask({ type: "prompt", text: "First request" });
  try {
    await started.promise;
    await ask({ type: "draft", session, text: draft, profileSeed: selected });
    await ask({ type: "prompt", session, text: draft, tasteDraft: true });
    assert.deepEqual(last("queued").items.map(item => item.text), [draft]);
    await ask({ type: "draft", session, text: "" });
    await ask({ type: "draft", session, text: "Later, please." });
  } finally { release.resolve(); await first; }
  assert.deepEqual(await sent.promise, selected);
  assert.equal(application.conversationPending().draft, "Later, please.");
});

test("the taste page shows the real profile, saves a choice and its undoing, and explains a row", async (t) => {
  const today = new Date("2026-10-13T22:00:00.000Z");
  today.setDate(today.getDate() + 27);
  t.mock.timers.enable({ apis: ["Date"], now: today.getTime() });
  const { ask, last, messages } = await openTasteRoom(t);

  await ask({ type: "taste" });
  const page = last("taste");
  assert.equal(page.state, "ready");
  assert.ok(page.overview.some((line) => /13 plays/u.test(line)), page.overview.join(" | "));
  assert.equal(page.canChoose, true);
  const band = page.subjects.find((subject) => subject.kind === "artist" && subject.label === "The Hollow Pines");
  assert.ok(band, page.subjects.map((subject) => subject.label).join(", "));
  assert.equal(band.stance, null);
  assert.ok(band.details.some(line => line.startsWith("All recorded listening: 12 plays")));
  assert.ok(band.details.some(line => line.startsWith("Lately · 90 days ending 2026-10-13 (UTC): 12 plays")));
  // The overview names no terminal command; the page draws the reading itself.
  assert.ok(!page.overview.some((line) => line.includes("/profile")));
  // The record: thirteen plays over thirteen local days, the band on twelve of them, nothing Moondog started.
  assert.equal(page.history.days.reduce((sum, [, plays]) => sum + plays, 0), 13);
  assert.equal(page.history.days.length, 13);
  assert.deepEqual(page.history.artists.map((artist) => [artist.name, artist.plays]), [["The Hollow Pines", 12], ["Mira Lune", 1]]);
  assert.equal(page.history.artists[0].days.length, 12);
  assert.deepEqual(page.history.moondog_days, []);
  assert.equal(page.recent.plays, 1);
  assert.deepEqual(page.recent.top_artists.map(artist => artist.name), ["Mira Lune"]);

  await ask({ type: "taste-choice", key: band.key, target: band.target, stance: "like" });
  assert.equal(last("taste-saved").stance, "like");
  const liked = last("taste").subjects.find((subject) => subject.key === band.key);
  assert.deepEqual([liked.stance, liked.chosen], ["like", true]);

  await ask({ type: "taste-choice", key: band.key, target: band.target, stance: "retract" });
  const undone = last("taste").subjects.find((subject) => subject.key === band.key);
  assert.deepEqual([undone.stance, undone.chosen], [null, false]);

  const evidence = last("taste").subjects.find((subject) => subject.evidence.length)?.evidence[0];
  assert.ok(evidence, "a row with evidence");
  await ask({ type: "taste-why", key: "row", evidenceId: evidence.id });
  const why = last("taste-why");
  assert.equal(why.evidenceId, evidence.id);
  assert.ok(why.basis && why.limit, JSON.stringify(why));

  await ask({ type: "taste-report" });
  assert.match(last("local").markdown, /Hollow Pines/u);
  assert.equal(messages.filter((message) => message.type === "notice").length, 0, JSON.stringify(messages.filter((message) => message.type === "notice")));
});

test("a desktop build resumes a saved draft at its check and reopening Taste shows progress from the same job", async t => {
  const { application, ask, last, messages } = await openTasteRoom(t);
  const run = application.buildListenerProfile.bind(application);
  const checking = Promise.withResolvers();
  const release = Promise.withResolvers();
  let starts = 0;
  let firstSignal;
  const phases = [];
  application.buildListenerProfile = options => {
    starts++;
    firstSignal ??= options.signal;
    return run({ ...options, runtimeFactory: async () => ({
      publicStatus: () => ({ state: "configured", provider: "fixture", model: "default", worker_version: "1" }),
      abort: () => release.resolve(),
      async investigate(session) {
        phases.push(session.phase);
        if (session.phase === "synthesis") {
          const artist = session.dossier.lifetime_artists[0];
          return session.submit({ summary: "The Hollow Pines recur in your listening.", insights: [{
            kind: "observation", statement: "The Hollow Pines lead your listening.", scope: "Imported plays",
            uncertainty: "A count alone cannot establish liking.", supporting_refs: [artist.ref], contradicting_refs: [],
          }] });
        }
        if (starts === 1) {
          session.modelRetry({ attempt: 1, maxRetries: 2 });
          checking.resolve();
          await release.promise;
          options.signal.throwIfAborted();
        }
        session.record({ candidate_id: session.candidate.candidate_id, verdict: "pass", issues: [] });
      },
    }) });
  };
  await ask({ type: "taste" });
  assert.deepEqual(last("taste").build, { state: "idle" });
  assert.equal(starts, 0);
  const first = ask({ type: "taste-build" });
  const duplicate = ask({ type: "taste-build" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 1);
  await checking.promise;
  try {
    await ask({ type: "cancel" });
    assert.equal(firstSignal.aborted, false);
    await ask({ type: "taste" });
    assert.deepEqual(last("taste").build, { state: "running", phase: "check", retry: { attempt: 1, max: 2 } });
    assert.deepEqual(last("taste-build-state"), { type: "taste-build-state", ...last("taste").build });
    await ask({ type: "taste-build-cancel" });
  } finally {
    release.resolve();
    await Promise.all([first, duplicate]);
  }
  assert.deepEqual(last("taste").build, { state: "cancelled" });
  assert.equal(last("taste").reading.state, "missing");
  await ask({ type: "taste-build" });
  assert.deepEqual(phases, ["synthesis", "check", "check"]);
  assert.deepEqual(last("taste").build, { state: "idle" });
  assert.equal(last("taste").reading.summary, "The Hollow Pines recur in your listening.");
  assert.equal(last("taste").reading.version, 1);
  assert.ok(messages.indexOf(last("taste")) < messages.indexOf(last("taste-build-state")));
});

test("a failed desktop build offers model settings only for the default model connection error", async t => {
  const { application, ask, last } = await openTasteRoom(t);
  let error = Object.assign(new Error("Connect a model."), { code: "profile_model_required" });
  application.buildListenerProfile = async () => { throw error; };
  await ask({ type: "taste-build" });
  assert.deepEqual(last("taste").build, { state: "error", reason: "model_required", error: "Connect a model." });
  await ask({ type: "taste" });
  assert.equal(last("taste").build.reason, "model_required");
  error = new Error("The model reached its output limit.");
  await ask({ type: "taste-build" });
  assert.deepEqual(last("taste-build-state"), { type: "taste-build-state", state: "error", error: error.message });
  assert.equal(last("taste").subjects.some(row => row.label === "The Hollow Pines"), true);
});

test("the reopened Taste page reports the saved listening cutoff and the cause of a failed first reading", async t => {
  const { application, ask, last } = await openTasteRoom(t);
  application.getListenerProfile = async () => ({
    state: "stale", newer_listening_only: true, sequence: 1, built_at: "2026-12-02T12:00:00Z",
    coverage: { coverage: { latest_played_at: "2021-06-10T12:00:00Z" } },
  });
  await ask({ type: "taste" });
  const reading = last("taste").reading;
  assert.equal(reading.state, "current_through");
  assert.equal(reading.listeningThrough, "2021-06-10");
  assert.equal(reading.builtAt, "2026-12-02");

  application.getListenerProfile = async () => ({ state: "missing",
    last_build_failure: { at: "2026-12-01T08:00:00Z", message: "The model stopped during its check." } });
  await ask({ type: "taste" });
  assert.deepEqual(last("taste").reading, { state: "missing", failedOn: "2026-12-01", failureReason: "The model stopped during its check." });
  assert.equal(last("taste").build.state, "idle");
});

test("the first Taste page shows the saved reading while a long history is still read", async t => {
  const { application, ask, messages } = await openTasteRoom(t);
  const saved = { state: "unchecked", sequence: 3, built_at: "2026-10-14T10:00:00.000Z", summary: "Mostly late, slow guitar bands.",
    highlights: [], coverage: { coverage: { latest_played_at: "2026-10-13T22:00:00.000Z" } } };
  application.getListenerProfile = async (input) => ({ ...saved, state: input?.unchecked ? "unchecked" : "current" });
  let finish;
  const read = new Promise((resolve) => { finish = resolve; });
  application.readListeningAhead = () => read;
  const first = ask({ type: "taste" });
  await new Promise((resolve) => { setTimeout(resolve, 400); });
  const pages = () => messages.filter((message) => message.type === "taste");
  assert.deepEqual(pages().map((page) => [page.state, page.reading.state, page.reading.summary]), [["reading", "unchecked", saved.summary]]);
  finish(true);
  await first;
  assert.equal(pages().at(-1).state, "ready");
  assert.equal(pages().at(-1).reading.state, "current");
  // Once a full page was shown, a later read keeps it on screen.
  application.listeningReadSoon = async () => false;
  await ask({ type: "taste" });
  assert.deepEqual(pages().map((page) => page.state), ["reading", "ready", "ready"]);
});

test("a fresh Taste window can continue the selected draft beside a current reading", async t => {
  const { application, ask, last } = await openTasteRoom(t);
  const buildId = "2060d615-041b-47ca-984f-02155e21613d";
  application.getListenerProfile = async ({ includeBuildStatus } = {}) => ({
    state: "current", sequence: 1, summary: "The first reading.",
    ...(includeBuildStatus ? { resumable_build: { build_id: buildId } } : {}),
  });
  await ask({ type: "taste" });
  assert.equal(last("taste").reading.resumeBuildId, buildId);
  application.buildListenerProfile = async ({ resumeBuildId }) => {
    assert.equal(resumeBuildId, buildId);
    throw Object.assign(new Error("Select the model that wrote this draft."), { code: "profile_resume_model_changed" });
  };
  await ask({ type: "taste-build", resumeBuildId: last("taste").reading.resumeBuildId });
  assert.equal(last("taste").build.reason, "resume_model_changed");
  assert.equal(last("taste").reading.summary, "The first reading.");
});

test("a saved build clears the running indicator even if its Taste refresh fails", async t => {
  const { application, ask, last } = await openTasteRoom(t);
  application.buildListenerProfile = async () => ({ state: "ready" });
  application.getProfileSummary = async () => { throw new Error("Could not reopen the saved profile."); };
  await ask({ type: "taste-build" });
  assert.deepEqual(last("taste-build-state"), { type: "taste-build-state", state: "idle" });
  assert.equal(last("notice").message, "Could not reopen the saved profile.");
});

test("a confirmed Taste import and room shutdown wait for a cancelled profile worker", async t => {
  for (const action of ["file", "playlist", "quit"]) await t.test(action, async child => {
    let swapped = false;
    const { application, ask, last, stop, messages } = await openTasteRoom(child, {
      prepareImport: async () => ({ preview: { fileName: "fictional.zip", listeningEvents: 1 },
        commit: async () => ({ inserted_events: 1 }), close() {} }),
      refreshImportedData: async () => { swapped = true; },
    });
    application.importPlaylistLink = async () => { swapped = true; return { playlist: { name: "Fictional mix" } }; };
    const release = Promise.withResolvers();
    let signal;
    application.buildListenerProfile = async options => {
      signal = options.signal;
      await release.promise;
      signal.throwIfAborted();
      return { state: "ready" };
    };
    if (action === "file") await ask({ type: "import-file", path: "fictional.zip" });
    const build = ask({ type: "taste-build" });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(signal);
    let ended = false;
    const done = (action === "quit" ? stop() : action === "file" ? ask({ type: "import-commit" })
      : ask({ type: "library-import", token: "fictional-link", taste: true })).then(() => { ended = true; });
    try {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(signal.aborted, true);
      assert.equal(swapped, false);
      assert.equal(ended, false);
    } finally {
      release.resolve();
      await Promise.all([build, done]);
    }
    if (action === "quit") assert.equal(messages.some(message => message.type === "taste" && message.build.state === "cancelled"), false);
    else {
      assert.equal(swapped, true);
      assert.deepEqual(last("taste").build, { state: "cancelled", beforeStart: true });
    }
  });
});
