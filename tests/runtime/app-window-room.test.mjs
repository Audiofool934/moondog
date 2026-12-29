import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { runWindowRoom } from "../../app/window-room.mjs";
import { createPhotoDrafts } from "../../app/renderer/photo-drafts.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";

const tick = async () => {
  for (let step = 0; step < 6; step += 1) await new Promise((resolve) => { setImmediate(resolve); });
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("an unsent photo belongs to its conversation through a late decode, return from the queue, and deletion", async () => {
  const watched = [];
  const drafts = createPhotoDrafts({ limit: 2, watch: (id, kept) => watched.push([id, kept]) });
  const held = deferred();
  const picture = { name: "fictional-sleeve.png", data: "fixture" };
  const pending = drafts.add([picture], () => held.promise);
  drafts.select("A"); // Initially pasted while the window was waiting for its first session ID.
  assert.deepEqual(drafts.rows([]).map(row => row.id), ["A"]);
  drafts.select("B");
  held.resolve(picture);
  assert.equal(await pending, false, "a background decode must not refocus the other composer");
  assert.deepEqual(drafts.images, []);
  drafts.select("A");
  assert.deepEqual(drafts.images, [picture]);
  assert.equal(drafts.rows([])[0].title, "fictional-sleeve.png");
  assert.equal(drafts.rows([{ id: "A" }]).length, 1, "the saved sidebar row takes over from the local image-only row");
  drafts.remember("A", "queued", drafts.images);
  drafts.clear();
  drafts.select("B");
  assert.deepEqual(drafts.take("B", "queued"), []);
  drafts.restore("A", drafts.take("A", "queued"));
  assert.deepEqual(drafts.images, []);
  drafts.select("A");
  assert.deepEqual(drafts.images, [picture]);
  const late = deferred();
  const last = drafts.add([picture], () => late.promise);
  drafts.remember("A", "discarded", drafts.images);
  drafts.select("B");
  drafts.forget("A");
  late.resolve(picture);
  assert.equal(await last, false);
  assert.deepEqual(drafts.rows([]), []);
  assert.deepEqual(drafts.take("A", "discarded"), []);
  assert.deepEqual(watched, [["A", true], ["A", false], ["A", true], ["A", false]]);
});

function application(id) {
  return {
    locale: "en",
    playbackService: "spotify",
    sessionId: id,
    ready: false,
    ensureMemorySession() { return { session_id: this.sessionId }; },
    startNewSession() {},
    resumeSession(next) { this.sessionId = next; },
    listSavedSessions() { return []; },
    listConversationFolders() { return []; },
    currentConversationTurns() { return []; },
    spotifyReady() { return this.ready === true; },
    spotifyStatus() { return { state: "unavailable" }; },
    memoryStatus() { return { state: "unavailable" }; },
    profileServicesReady() { return false; },
  };
}

function runtime(model = "m") {
  const prompts = [];
  let releaseHold = null;
  return {
    model,
    prompts,
    hold: false,
    publicStatus() {
      return { state: "configured", provider: "p", model: this.model, effort: null, effort_levels: [] };
    },
    reset() {},
    restoreSession() {},
    abort() { releaseHold?.({ status: "aborted", text: "", spotify_write_receipts: [] }); },
    prompt(text) {
      prompts.push(text);
      if (!this.hold) return Promise.resolve({ status: "ok", text: "ok", spotify_write_receipts: [] });
      return new Promise((resolve) => { releaseHold = resolve; });
    },
  };
}

// A runtime whose replies end when the test says: finish() as a reply does, fail() as an unreachable model does.
function gatedRuntime() {
  const calls = [];
  const ended = (status) => ({ status, text: status === "completed" ? "ok" : "", spotify_write_receipts: [] });
  return {
    ...runtime(),
    calls,
    abort() { calls.find((call) => !call.done)?.end(ended("aborted")); },
    finish() { calls.find((call) => !call.done)?.end(ended("completed")); },
    fail() { calls.find((call) => !call.done)?.end(null, Object.assign(new Error("offline"), { code: "model_connection_failed" })); },
    prompt(text) {
      return new Promise((resolve, reject) => {
        const call = { text, done: false, end(result, error) { call.done = true; if (error) reject(error); else resolve(result); } };
        calls.push(call);
      });
    },
  };
}
// The waiting messages of a conversation, as the window last heard them.
const queuedIn = (harness, session) => harness.messages.findLast((message) => message.type === "queued" && message.session === session)?.items.map((item) => item.text) ?? null;
const startsOf = (harness) => harness.messages.filter((message) => message.type === "turn" && message.state === "start").map((message) => message.text);

async function openRoom(extras = {}) {
  const messages = [];
  let listener = null;
  const port = { on(_type, fn) { listener = fn; }, start() {} };
  const base = extras.application ?? application("A");
  const firstRuntime = extras.runtime ?? runtime();
  const quit = new AbortController();
  const focus = new EventTarget();
  if (extras.quitNow) quit.abort();
  const opened = [];
  const saved = [];
  const built = [];
  let releaseBuild = null;
  const room = runWindowRoom({
    application: base,
    runtime: firstRuntime,
    modelSettings: { async models() { return { models: [{ id: "opus" }, { id: "sonnet" }] }; } },
    openConversation: async ({ sessionId, reason }) => {
      const openedApplication = application(sessionId ?? `opened-${reason}`);
      const openedRuntime = runtime("opened");
      opened.push({ application: openedApplication, runtime: openedRuntime });
      return { application: openedApplication, runtime: openedRuntime, close() {} };
    },
    saveRuntimeSelection: async (selection) => { saved.push(selection); },
    rebuildRuntime: async (selection) => {
      built.push(selection?.model ?? null);
      if (extras.holdFirstBuild && built.length === 1) {
        const gate = deferred();
        releaseBuild = gate.resolve;
        await gate.promise;
      }
      return runtime(selection?.model ?? "rebuilt");
    },
    ...extras.services,
  }, {
    port, hostPort: extras.hostPort,
    send: (message) => { messages.push(message); },
    quit: quit.signal,
    focus,
    resume: extras.resume ?? null,
  });
  const post = (data) => listener({ data });
  if (!extras.quitNow) await tick();
  return {
    messages,
    post,
    // The app's window gaining focus, as main.mjs reports it to the core.
    focus: () => focus.dispatchEvent(new Event("focus")),
    opened,
    saved,
    built,
    releaseBuild: () => releaseBuild?.(),
    stop: async () => { quit.abort(); await room; },
    room,
  };
}

test("a quit that arrived while the core was starting still stops the room", async () => {
  const harness = await openRoom({ quitNow: true });
  await Promise.race([
    harness.room,
    new Promise((_resolve, reject) => { setTimeout(() => reject(new Error("room did not stop")), 500); }),
  ]);
});

test("the room returns an unsent message and its exact draft to the original conversation", async () => {
  const base = application("A");
  const version = 1;
  const sessions = new Set(["A", "B"]);
  const saved = [];
  base.memoryStore = { dataVersion: () => version, sessionExists: id => sessions.has(id), conversationPending: (...args) => saved.push(args) };
  const held = gatedRuntime();
  const harness = await openRoom({ application: base, runtime: held });
  try {
    await harness.post({ type: "photo-draft", session: "A", kept: true });
    await harness.post({ type: "open", id: "B" });
    const image = { name: "fictional-cover.png", mimeType: "image/png", data: "AAAA" };
    await harness.post({ type: "prompt", session: "A", key: "photo-A", text: "", images: [image] });
    assert.deepEqual(harness.messages.findLast(message => message.type === "notice"), {
      type: "notice", code: "message_session_changed", session: "A", key: "photo-A", text: "",
    });
    await harness.post({ type: "photo-draft", session: "A", kept: false });
    const text = "@Evening\nWhich recording should come next?";
    const libraryLocation = { ref: "playlist-A", label: "Evening" };
    await harness.post({ type: "prompt", session: "A", key: "text-A", text, recovery: { libraryLocation }, libraryRef: "playlist-A" });
    assert.deepEqual(harness.messages.findLast(message => message.type === "notice"), {
      type: "notice", code: "message_session_changed", session: "A", key: "text-A", text,
    });
    assert.deepEqual(saved, [["A", { draft: text, libraryLocation }]], "the words wait as the draft of their own conversation");
    assert.deepEqual(held.calls, []);
  } finally { await harness.stop(); }
});

test("a service chosen by the agent reaches the picker before its reply ends without rebuilding it", async () => {
  const base = new MoondogApplication({
    importsRoot: "/private/moondog-synthetic-missing-source",
    musicCatalog: { findArtistReleases() {}, findPreview() {} },
    musicPreviewPlayer: { play() {} },
  });
  const held = runtime();
  held.hold = true;
  const harness = await openRoom({ application: base, runtime: held });
  const promptJob = harness.post({ type: "prompt", text: "不要 Spotify，用 Apple Music 听" });
  try {
    await tick();
    await base.selectPlaybackService("apple_music");
    await tick();
    assert.equal(harness.messages.findLast((message) => message.type === "status")?.playbackService, "apple_music");
    assert.deepEqual(harness.built, [], "service selection must not replace a running agent");
    assert.equal(harness.messages.some((message) => message.type === "turn" && message.state === "end"), false);
  } finally {
    held.abort();
    await promptJob;
    await harness.stop();
    base.close();
  }
});

test("a message waiting on a new model stays in that conversation", async () => {
  const harness = await openRoom({ holdFirstBuild: true });
  try {
    const modelJob = harness.post({ type: "model", provider: "p", model: "opus" });
    await tick();
    assert.deepEqual(harness.built, ["opus"]);
    const promptJob = harness.post({ type: "prompt", text: "typed in A" });
    await tick();
    const secondJob = harness.post({ type: "prompt", text: "not yet" });
    await tick();
    assert.deepEqual(queuedIn(harness, "A"), ["not yet"]);
    const openJob = harness.post({ type: "open", id: "B" });
    await tick();
    assert.equal(harness.opened[0]?.application.sessionId, "B");
    harness.releaseBuild();
    await Promise.all([modelJob, promptJob, secondJob, openJob]);
    await tick();
    // The message that waited goes after the first, in the conversation it was typed in.
    const starts = harness.messages.filter((message) => message.type === "turn" && message.state === "start");
    assert.deepEqual(starts.map((message) => [message.session, message.text]), [["A", "typed in A"], ["A", "not yet"]]);
  } finally {
    await harness.stop();
  }
});

test("a message typed while an import saves is not sent in the conversation opened meanwhile", async () => {
  const gate = deferred();
  const harness = await openRoom({
    services: {
      prepareImport: async () => ({
        preview: { listeningEvents: 2, tracks: 1 },
        commit: () => gate.promise.then(() => ({ inserted_events: 2 })),
        close() {},
      }),
      refreshImportedData: async () => {},
    },
  });
  try {
    await harness.post({ type: "import-file", path: "/tmp/history.json" });
    const commitJob = harness.post({ type: "import-commit" });
    await tick();
    const promptJob = harness.post({ type: "prompt", text: "typed in A" });
    await tick();
    assert.equal(harness.messages.some((message) => message.code === "waiting_for_import"), true);
    const secondJob = harness.post({ type: "prompt", text: "not yet" });
    await tick();
    assert.deepEqual(queuedIn(harness, "A"), ["not yet"]);
    const openJob = harness.post({ type: "open", id: "B" });
    await tick();
    assert.equal(harness.opened[0]?.application.sessionId, "B");
    gate.resolve();
    await Promise.all([commitJob, promptJob, openJob, secondJob]);
    await tick();
    const starts = harness.messages.filter((message) => message.type === "turn" && message.state === "start");
    assert.deepEqual(starts.map((message) => [message.session, message.text]), [["A", "typed in A"], ["A", "not yet"]]);
  } finally {
    gate.resolve();
    await harness.stop();
  }
});

test("the desktop shows what a matching import changed even if its profile cannot refresh", async (t) => {
  for (const refreshFails of [false, true]) {
    await t.test(refreshFails ? "refresh fails" : "profile follows the receipt", async () => {
      const base = application("A");
      base.profileServicesReady = () => true;
      base.runLocalCommand = async () => ({});
      const harness = await openRoom({ application: base, services: {
        prepareImport: async () => ({
          preview: { listeningEvents: 1, tracks: 1 },
          commit: async () => ({ inserted_events: 1, mirrored_events: 1, effective_event_delta: 0 }),
        }),
        refreshImportedData: async () => { if (refreshFails) throw new Error("fixture refresh failed"); },
      } });
      try {
        await harness.post({ type: "import-file", path: "/tmp/history.json" });
        await harness.post({ type: "import-commit" });
        const result = harness.messages.find((message) => message.type === "local" && message.session === "A");
        assert.equal(result?.source, "import");
        const markdown = result.markdown;
        assert.match(markdown, /The profile's play count is unchanged\./u);
        assert.match(markdown, /1 play was already here from another service, so it counts once\./u);
        if (refreshFails) assert.ok(harness.messages.some((message) => message.stage === "refresh-failed"));
        else assert.ok(markdown.indexOf("Your listening, so far") > markdown.indexOf("unchanged"));
      } finally { await harness.stop(); }
    });
  }
});

test("messages sent while a reply runs wait in order, and each goes when the reply before it ends or is stopped", async () => {
  const held = gatedRuntime();
  const harness = await openRoom({ runtime: held });
  try {
    harness.post({ type: "prompt", text: "first" });
    await tick();
    harness.post({ type: "prompt", text: "second", key: "k2", images: [{ data: "AAAA", mimeType: "image/png", name: "cover.png" }] });
    harness.post({ type: "prompt", text: "third", key: "k3" });
    await tick();
    assert.deepEqual(held.calls.map((call) => call.text), ["first"], "one reply at a time");
    assert.deepEqual(harness.messages.findLast((message) => message.type === "queued"), { type: "queued", session: "A",
      items: [{ id: "k2", text: "second", images: ["cover.png"] }, { id: "k3", text: "third", images: [] }] });

    held.finish();
    await tick();
    assert.deepEqual(startsOf(harness), ["first", "second"]);
    assert.equal(harness.messages.findLast((message) => message.type === "turn" && message.state === "start").queued, "k2", "the window knows which waiting message started");
    assert.deepEqual(queuedIn(harness, "A"), ["third"]);

    // Stop ends the reply that runs, and the next waiting message goes.
    harness.post({ type: "cancel" });
    await tick();
    assert.deepEqual(startsOf(harness), ["first", "second", "third"]);
    assert.deepEqual(queuedIn(harness, "A"), []);
    held.finish();
    await tick();
  } finally {
    await harness.stop();
  }
});

test("after a reply that failed the waiting messages stay, and go on after the next reply that ends", async () => {
  const held = gatedRuntime();
  const harness = await openRoom({ runtime: held });
  try {
    harness.post({ type: "prompt", text: "first" });
    await tick();
    harness.post({ type: "prompt", text: "second" });
    await tick();
    held.fail();
    await tick();
    assert.equal(harness.messages.findLast((message) => message.type === "turn").state, "error");
    assert.deepEqual(startsOf(harness), ["first"], "an unreachable model does not fail the waiting messages one by one");
    assert.deepEqual(queuedIn(harness, "A"), ["second"]);

    harness.post({ type: "prompt", text: "try again" });
    await tick();
    assert.deepEqual(startsOf(harness), ["first", "try again"]);
    held.finish();
    await tick();
    assert.deepEqual(startsOf(harness), ["first", "try again", "second"]);
    held.finish();
    await tick();
  } finally {
    await harness.stop();
  }
});

test("a waiting message whose images were lost says so in the window, and when it is taken back", async () => {
  const base = application("A");
  base.takeOverInputs = () => [{ runId: "r1", commandId: "k1", kind: "message", text: "What is this sleeve?", extras: { imageNames: ["sleeve.png"] } },
    { runId: "r2", commandId: "k2", kind: "message", text: "Then something slower", extras: {} }];
  const harness = await openRoom({ application: base });
  try {
    await harness.post({ type: "open", id: "B" });
    assert.deepEqual(harness.messages.findLast((message) => message.type === "session").queued,
      [{ id: "k1", text: "What is this sleeve?", images: ["sleeve.png"], imagesLost: true }, { id: "k2", text: "Then something slower", images: [] }]);
    await harness.post({ type: "unqueue", id: "k1", back: true });
    assert.deepEqual(harness.messages.findLast((message) => message.type === "unqueued"),
      { type: "unqueued", session: "B", id: "k1", text: "What is this sleeve?", imagesLost: true });
  } finally {
    await harness.stop();
  }
});

test("a message that can't be saved comes back whole, and Stop reaches the conversation it was pressed in", async () => {
  const held = gatedRuntime();
  const base = application("A");
  const harness = await openRoom({ runtime: held, application: base });
  try {
    harness.post({ type: "prompt", session: "A", text: "first" });
    await tick();
    base.acceptInput = () => { throw Object.assign(new Error("There is no space left."), { code: "storage_full" }); };
    await harness.post({ type: "prompt", session: "A", text: "second", key: "k2" });
    assert.deepEqual(harness.messages.at(-1), { type: "notice", code: "prompt", message: "There is no space left.", session: "A", text: "second" });
    await harness.post({ type: "prompt", session: "A", text: "@Saved\nWhich?", key: "k3", images: [{}], libraryRef: "library:saved" });
    assert.deepEqual(harness.messages.at(-1), { type: "notice", code: "prompt", message: "There is no space left.", session: "A", text: "@Saved\nWhich?", key: "k3", libraryRef: "library:saved" });
    await harness.post({ type: "open", id: "B" });
    await harness.post({ type: "cancel", session: "B" });
    assert.equal(held.calls[0].done, false);
    await harness.post({ type: "cancel", session: "A" });
    assert.equal(held.calls[0].done, true);
  } finally {
    await harness.stop();
  }
});

test("a waiting message can be dropped or taken back, the queue stays with its conversation, and a full one gives the message back", async () => {
  const held = gatedRuntime();
  const harness = await openRoom({ runtime: held });
  try {
    harness.post({ type: "prompt", text: "first" });
    await tick();
    for (const key of ["k2", "k3", "k4"]) harness.post({ type: "prompt", text: `message ${key}`, key });
    await tick();

    await harness.post({ type: "unqueue", id: "k3" });
    assert.deepEqual(queuedIn(harness, "A"), ["message k2", "message k4"]);
    assert.equal(harness.messages.some((message) => message.type === "unqueued"), false, "a dropped message is not handed back");
    await harness.post({ type: "unqueue", id: "k4", back: true });
    assert.deepEqual(harness.messages.findLast((message) => message.type === "unqueued"), { type: "unqueued", session: "A", id: "k4", text: "message k4" });
    assert.deepEqual(queuedIn(harness, "A"), ["message k2"]);

    // Another conversation shows no waiting messages; coming back shows them again.
    await harness.post({ type: "open", id: "B" });
    assert.deepEqual(harness.messages.findLast((message) => message.type === "session").queued, []);
    // The reply ends while the other conversation shows; the waiting message still goes in its own.
    held.finish();
    await tick();
    assert.deepEqual(harness.messages.findLast((message) => message.type === "turn" && message.state === "start"), { type: "turn", session: "A", id: harness.messages.findLast((message) => message.type === "turn" && message.state === "start").id, state: "start", text: "message k2", queued: "k2" });
    await harness.post({ type: "open", id: "A" });
    assert.deepEqual(harness.messages.findLast((message) => message.type === "session").queued, []);

    // At most 30 wait; one more comes back for the composer.
    for (let index = 0; index < 30; index += 1) harness.post({ type: "prompt", text: `waiting ${index}` });
    await tick();
    assert.equal(harness.messages.findLast((message) => message.type === "queued").items.length, 30);
    await harness.post({ type: "prompt", text: "one too many" });
    assert.deepEqual(harness.messages.findLast((message) => message.type === "notice"), { type: "notice", code: "message_busy", text: "one too many", session: "A" });
    assert.equal(harness.messages.findLast((message) => message.type === "queued").items.length, 30);
  } finally {
    await harness.stop();
  }
});

test("two model changes rebuild in order and the later one stays", async () => {
  const harness = await openRoom({ holdFirstBuild: true });
  try {
    const first = harness.post({ type: "model", provider: "p", model: "opus" });
    await tick();
    const second = harness.post({ type: "model", provider: "p", model: "sonnet" });
    await tick();
    assert.deepEqual(harness.built, ["opus"]);
    harness.releaseBuild();
    await Promise.all([first, second]);
    assert.deepEqual(harness.built, ["opus", "sonnet"]);
    assert.equal(harness.messages.findLast((message) => message.type === "status")?.model.model, "sonnet");
  } finally {
    await harness.stop();
  }
});

test("a default chosen during a reply is saved before that reply ends", async () => {
  const held = runtime();
  held.hold = true;
  const harness = await openRoom({ runtime: held });
  try {
    const promptJob = harness.post({ type: "prompt", text: "play something" });
    await tick();
    await harness.post({ type: "default-model", provider: "p", model: "opus" });
    assert.equal(harness.saved[0]?.model, "opus");
    assert.deepEqual(harness.built, []);
    held.abort();
    await promptJob;
    // The conversation follows the default, so it is rebuilt from the saved settings.
    assert.deepEqual(harness.built, [null]);
  } finally {
    held.abort();
    await harness.stop();
  }
});

test("a model chosen in the menu is that conversation's alone, and a new conversation starts on the default", async () => {
  const first = application("A");
  // The launch's own new conversation keeps A; the listener's next one is B.
  first.startNewSession = function (reason) { if (reason === "user_new") this.sessionId = "B"; };
  const harness = await openRoom({ application: first });
  const status = () => harness.messages.findLast((message) => message.type === "status")?.model;
  try {
    await harness.post({ type: "model", provider: "p", model: "opus" });
    assert.deepEqual(harness.saved, [], "the default stays as it was");
    assert.deepEqual(harness.built, ["opus"]);
    assert.equal(status().model, "opus");
    assert.equal(status().own, true);
    await harness.post({ type: "new" });
    assert.deepEqual(harness.built, ["opus", null]);
    assert.equal(status().own, false);
    // Going back to the first conversation brings back the model chosen for it.
    await harness.post({ type: "open", id: "A" });
    assert.deepEqual(harness.built, ["opus", null, "opus"]);
    assert.equal(status().model, "opus");
  } finally {
    await harness.stop();
  }
});

test("the first model ever picked in the menu is the default too, and a later pick is not", async () => {
  const first = application("A");
  first.startNewSession = function (reason) { if (reason === "user_new") this.sessionId = "B"; };
  let selection = null;
  const writes = [];
  const harness = await openRoom({ application: first, services: {
    modelSettings: { async models() { return { models: [{ id: "opus" }, { id: "sonnet" }] }; }, current: async () => selection },
    saveRuntimeSelection: async (chosen) => { selection = chosen; writes.push(chosen.model); },
  } });
  const status = () => harness.messages.findLast((message) => message.type === "status")?.model;
  try {
    await harness.post({ type: "model", provider: "p", model: "opus" });
    assert.deepEqual(writes, ["opus"]);
    assert.equal(status().own, false, "the conversation follows the default");
    await harness.post({ type: "new" });
    await harness.post({ type: "model", provider: "p", model: "sonnet" });
    assert.deepEqual(writes, ["opus"], "a default that exists stays");
    assert.equal(status().own, true);
  } finally {
    await harness.stop();
  }
});

test("an endpoint that brings the first model gives it to the open conversation", async () => {
  const harness = await openRoom({ services: { modelSettings: {
    async models() { return { models: [{ id: "opus" }] }; },
    saveEndpoint: async () => ({ id: "endpoint-first", models: ["house-model"], defaultModel: "house-model" }),
  } } });
  try {
    await harness.post({ type: "endpoint-save", endpoint: { name: "First" } });
    assert.deepEqual(harness.messages.findLast((message) => message.type === "endpoint"), { type: "endpoint", state: "saved", id: "endpoint-first" });
    assert.deepEqual(harness.built, [null], "rebuilt from the saved default");
    // The menu now offers it as the default, so choosing another is this conversation's alone.
    await harness.post({ type: "model", provider: "p", model: "opus" });
    assert.deepEqual(harness.saved, []);
  } finally {
    await harness.stop();
  }
});

test("a conversation keeps the model chosen for it across launches", async () => {
  const saved = new Map();
  const settings = {
    async models() { return { models: [{ id: "opus" }, { id: "sonnet" }] }; },
    async conversationModels() { return Object.fromEntries(saved); },
    async setConversationModel(session, selection) { if (selection) saved.set(session, selection); else saved.delete(session); },
  };
  const first = application("A");
  const launch = await openRoom({ application: first, services: { modelSettings: settings } });
  try {
    await launch.post({ type: "model", provider: "p", model: "opus" });
    assert.deepEqual(saved.get("A"), { provider: "p", model: "opus" });
  } finally {
    await launch.stop();
  }
  // The next launch opens a new conversation on the default; going back to A brings its model back.
  const second = application("new");
  second.startNewSession = function () { this.sessionId = "new"; };
  const relaunch = await openRoom({ application: second, services: { modelSettings: settings } });
  try {
    await relaunch.post({ type: "open", id: "A" });
    assert.deepEqual(relaunch.built, ["opus"]);
    assert.equal(relaunch.messages.findLast((message) => message.type === "status")?.model.own, true);
  } finally {
    await relaunch.stop();
  }
  // A window whose server ended opens the conversation it had, which answers with its own model again.
  const reopened = await openRoom({ application: application("new"), resume: "A", services: { modelSettings: settings } });
  try {
    assert.deepEqual(reopened.built, ["opus"]);
    const { own, model } = reopened.messages.findLast((message) => message.type === "status").model;
    assert.deepEqual({ own, model }, { own: true, model: "opus" });
  } finally {
    await reopened.stop();
  }
});

test("a successful device transfer reads the device list after Spotify has caught up", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  const service = {
    async transfer() {},
    async devices() {
      reads += 1;
      return { devices: [{ id: "desk", name: "Desk", type: "computer", is_active: reads > 1 }] };
    },
    async currentPlayer() { return { state: "unavailable" }; },
    async queue() { return { queue: [] }; },
  };
  const desk = application("A");
  desk.ready = true;
  desk.spotifyConnection = { service };
  const harness = await openRoom({ application: desk });
  try {
    await harness.post({ type: "devices" });
    const before = reads;
    await harness.post({ type: "transfer", ref: "0" });
    assert.equal(reads, before);
    mock.timers.tick(1200);
    await tick();
    assert.equal(reads, before + 1);
  } finally {
    mock.timers.reset();
    await harness.stop();
  }
});

test("switching conversations retires Up next picks and discards late answers", async t => {
  const desk = application("A");
  const queued = [];
  desk.queueUpNextProposal = async ref => { queued.push(ref); return { state: "queued" }; };
  const agent = runtime();
  const gate = deferred();
  let calls = 0;
  agent.proposeNextSongs = async () => ++calls === 1 ? [{ ref: "first" }] : gate.promise;
  const harness = await openRoom({ application: desk, runtime: agent });
  t.after(() => harness.stop());
  const ask = key => harness.post({ type: "up-next-proposals", key, session: "A", where: "spotify", playing: { title: "Canal Glass" } });
  await ask("initial");
  const pending = ask("later");
  await tick();
  await harness.post({ type: "open", id: "B" });
  gate.resolve([{ ref: "late" }]);
  await pending;
  await harness.post({ type: "up-next-queue", ref: "first" });
  assert.deepEqual(queued, []);
  assert.deepEqual(harness.messages.filter(m => m.type === "up-next-proposals").map(m => [m.session, m.key]), [["A", "initial"]]);
});

test("a confirmed Up next pick refreshes Spotify's queue even when it reports the add one read late", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const current = { uri: "spotify:track:current", name: "Canal Glass", artists: ["Fictional Harbor"], duration_ms: 120_000 };
  const picked = { ...current, uri: "spotify:track:picked", name: "Evening Ferry" };
  const queue = [];
  let reads = 0;
  const desk = application("A");
  desk.ready = true;
  desk.spotifyConnection = { service: {
    currentPlayer: async () => ({ state: "available", is_playing: true, item: current }),
    async queue() { reads += 1; return { queue: [...queue] }; },
  } };
  desk.queueUpNextProposal = async ref => ({ state: ref === "expired" ? "not_playing" : "queued" });
  const agent = runtime();
  agent.proposeNextSongs = async () => [{ ref: "expired" }, { ref: "accepted" }];
  const harness = await openRoom({ application: desk, runtime: agent });
  t.after(async () => { t.mock.timers.reset(); await harness.stop(); });
  const screenQueue = () => harness.messages.findLast(message => message.type === "player").next.map(song => song.title);
  assert.deepEqual(screenQueue(), []);
  const before = reads;
  await harness.post({ type: "up-next-proposals", key: "current", where: "spotify", playing: { title: current.name } });
  await harness.post({ type: "up-next-queue", ref: "expired" });
  t.mock.timers.tick(900);
  await tick();
  assert.equal(reads, before);
  assert.deepEqual(screenQueue(), []);
  await harness.post({ type: "up-next-queue", ref: "accepted" });
  assert.equal(reads, before + 1);
  assert.deepEqual(screenQueue(), []);
  queue.push(picked);
  t.mock.timers.tick(900);
  await tick();
  assert.deepEqual(screenQueue(), [picked.name]);
  assert.equal(reads, before + 2);
});

test("a used-up Spotify quota rests the player and the devices until Spotify's time, and says until when", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const calls = { player: 0, devices: 0, queue: 0 };
  let exhausted = true;
  const quota = () => Object.assign(new Error("Spotify development quota is exhausted."), { code: "spotify_quota_exceeded", retryAfterSeconds: 3600 });
  const service = {
    async currentPlayer() {
      calls.player += 1;
      if (exhausted) throw quota();
      return { state: "available", is_playing: true, progress_ms: 0, item: { name: "Song", uri: "spotify:track:a", artists: ["A"], duration_ms: 200_000 } };
    },
    async devices() { calls.devices += 1; throw quota(); },
    async queue() { calls.queue += 1; return { queue: [] }; },
  };
  const desk = application("A");
  desk.ready = true;
  desk.spotifyConnection = { service };
  const harness = await openRoom({ application: desk });
  try {
    await harness.post({ type: "visible", visible: true });
    await tick();
    const player = harness.messages.findLast((message) => message.type === "player");
    assert.equal(player.spotify, "limited");
    assert.equal(player.resumeAt, 1_000_000 + 3_600_000);
    // Neither the devices nor the polls ask Spotify again before then.
    const asked = { ...calls };
    await harness.post({ type: "devices" });
    assert.deepEqual(harness.messages.findLast((message) => message.type === "devices"), { type: "devices", devices: [], error: "limited", resumeAt: 1_000_000 + 3_600_000 });
    mock.timers.tick(3_500_000);
    await tick();
    assert.deepEqual(calls, asked);
    // Once the time passes, the window reads again, and the queue only once for the new song.
    exhausted = false;
    mock.timers.tick(110_000);
    await tick();
    assert.equal(harness.messages.findLast((message) => message.type === "player").spotify, "ready");
    mock.timers.tick(30_000);
    await tick();
    assert.ok(calls.player >= asked.player + 2);
    assert.equal(calls.queue, asked.queue + 1);
  } finally {
    mock.timers.reset();
    await harness.stop();
  }
});

test("coming back to the window reads Spotify once, at most every 10 s", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  let reads = 0;
  const service = {
    async currentPlayer() { reads += 1; return { state: "unavailable" }; },
    async queue() { return { queue: [] }; },
  };
  const desk = application("A");
  desk.ready = true;
  desk.spotifyConnection = { service };
  const harness = await openRoom({ application: desk });
  try {
    await tick();
    const before = reads;
    harness.focus();
    await tick();
    assert.equal(reads, before + 1);
    // Switching away and back again within 10 s reads nothing more.
    mock.timers.tick(9_000);
    harness.focus();
    await tick();
    assert.equal(reads, before + 1);
    mock.timers.tick(1_000);
    harness.focus();
    await tick();
    assert.equal(reads, before + 2);
  } finally {
    mock.timers.reset();
    await harness.stop();
  }
});

test("a showing window reads Spotify every 30 s, and once just after the playing song should end", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  let reads = 0;
  // Spotify plays 200 s songs back to back, and the first has 12 s left when the window opens.
  const started = 1_000_000 - 188_000;
  const service = {
    async currentPlayer() {
      reads += 1;
      const song = Math.floor((Date.now() - started) / 200_000);
      return { state: "available", is_playing: true, progress_ms: (Date.now() - started) % 200_000,
        item: { name: `Song ${song}`, uri: `spotify:track:${song}`, artists: ["A"], duration_ms: 200_000 } };
    },
    async queue() { return { queue: [] }; },
  };
  const desk = application("A");
  desk.ready = true;
  desk.spotifyConnection = { service };
  const harness = await openRoom({ application: desk });
  try {
    await harness.post({ type: "visible", visible: true });
    await tick();
    const first = reads;
    mock.timers.tick(13_000);
    await tick();
    assert.equal(reads, first);
    mock.timers.tick(1_000);
    await tick();
    assert.equal(reads, first + 1);
    // A new song from its start: the next read is the regular one, 30 s on.
    mock.timers.tick(29_000);
    await tick();
    assert.equal(reads, first + 1);
    mock.timers.tick(1_000);
    await tick();
    assert.equal(reads, first + 2);
  } finally {
    mock.timers.reset();
    await harness.stop();
  }
});

test("a reply that failed after something ran says so to the window, and one that ran nothing does not", async () => {
  const held = gatedRuntime();
  const harness = await openRoom({ runtime: held });
  try {
    for (const toolsExecuted of [true, false]) {
      harness.post({ type: "prompt", text: "play Pink Moon" });
      await tick();
      held.calls.at(-1).end(null, Object.assign(new Error("offline"), { code: "model_connection_failed", toolsExecuted }));
      await tick();
      const ended = harness.messages.findLast((message) => message.type === "turn");
      assert.equal(ended.state, "error");
      assert.equal(ended.connection, true);
      assert.equal(ended.toolsExecuted === true, toolsExecuted);
    }
  } finally {
    await harness.stop();
  }
});

test("whatever ends a reply after a tool started, the window hears that something may have run", async () => {
  const held = gatedRuntime();
  let emit;
  held.agent = { subscribe(listener) { emit = listener; return () => {}; } };
  const harness = await openRoom({ runtime: held });
  const ends = [
    [null, Object.assign(new Error("Too many requests"), { code: "moondog_rate_limited" })],
    [null, new Error("The provider failed")],
    [{ status: "aborted", text: "" }],
  ];
  try {
    for (const started of [true, false]) {
      for (const end of ends) {
        harness.post({ type: "prompt", text: "play Pink Moon" });
        await tick();
        if (started) emit({ type: "tool_execution_start", toolCallId: "c", toolName: "moondog_music_play", args: {} });
        held.calls.at(-1).end(...end);
        await tick();
        const ended = harness.messages.findLast((message) => message.type === "turn");
        assert.notEqual(ended.state, "start");
        assert.equal(ended.toolsExecuted === true, started);
      }
    }
  } finally {
    await harness.stop();
  }
});

test("a reply that broke after music started carries its reason, and the waiting messages stay", async () => {
  for (const [broken, expected] of [
    [{ refusal: { code: "moondog_daily_allowance_used", message: "Used" } }, { code: "moondog_daily_allowance_used", connection: undefined }],
    [{ connectionFailed: true }, { code: undefined, connection: true }],
  ]) {
    const held = gatedRuntime();
    const harness = await openRoom({ runtime: held });
    try {
      harness.post({ type: "prompt", text: "play Pink Moon" });
      await tick();
      harness.post({ type: "prompt", text: "and then?" });
      await tick();
      held.calls[0].end({ status: "interrupted", text: "Interrupted.\n\n- Pink Moon - Nick Drake", ...broken });
      await tick();
      const ended = harness.messages.findLast((message) => message.type === "turn");
      assert.equal(ended.state, "end");
      assert.match(ended.text, /Pink Moon/u);
      assert.deepEqual({ code: ended.code, connection: ended.connection }, expected);
      assert.deepEqual(startsOf(harness), ["play Pink Moon"]);
      assert.deepEqual(queuedIn(harness, "A"), ["and then?"]);
    } finally {
      await harness.stop();
    }
  }
});

test("a long conversation opens from its first message, and the list asks for more conversations than fit one page", async () => {
  const base = application("A");
  const entries = Array.from({ length: 60 }, (_, index) => ({ entry_id: `e${index + 1}`, user_text: `message ${index + 1}`, assistant_text: `reply ${index + 1}`, outcome: "completed" }));
  base.conversationEntries = ({ limit }) => entries.slice(-limit);
  base.conversationEntryTurns = (entry) => [{ role: "user", text: entry.user_text }, { role: "assistant", text: entry.assistant_text }];
  const saved = Array.from({ length: 260 }, (_, index) => ({ session_id: `s${index}`, title: `Conversation ${index}`, updated_at: "2026-10-23T08:00:00.000Z", folder_id: index === 259 ? "f1" : null }));
  base.listSavedSessions = ({ limit }) => saved.slice(0, limit);
  const harness = await openRoom({ application: base });
  try {
    await harness.post({ type: "open", id: "A" });
    const { transcript } = harness.messages.findLast((message) => message.type === "session");
    assert.equal(transcript[0].text, "message 1");
    assert.equal(transcript.length, 120);
    const ready = harness.messages.find((message) => message.type === "ready");
    assert.equal(ready.sessions.length, 260);
    assert.equal(ready.sessions.at(-1).folderId, "f1", "the oldest conversation stays in its folder");
  } finally {
    await harness.stop();
  }
});

test("a showing window picks up a conversation saved elsewhere, and sends nothing when the list is the same", async () => {
  const base = application("A");
  let saved = [];
  base.memoryStore = { version: 1, dataVersion() { return this.version; } };
  base.listSavedSessions = () => saved;
  const harness = await openRoom({ application: base });
  try {
    const lists = () => harness.messages.filter((message) => message.type === "sessions");
    base.memoryStore.version = 2;
    await harness.post({ type: "visible", visible: true });
    assert.equal(lists().length, 0);
    saved = [{ session_id: "T", title: "from the terminal", updated_at: "2026-10-23T08:00:00.000Z" }];
    base.memoryStore.version = 3;
    await harness.post({ type: "visible", visible: true });
    assert.deepEqual(lists().at(-1)?.sessions.map((session) => session.id), ["T"]);
  } finally {
    await harness.stop();
  }
});

test("a selection's pin, new folder and delete reach every conversation in it, and one refusal leaves the rest done", async () => {
  const base = application("A");
  const labelled = [];
  const deleted = [];
  base.labelSavedSession = (id, patch) => {
    if (id === "unsaved") throw new Error("Saved conversation not found for this route.");
    labelled.push([id, patch]);
  };
  base.deleteSavedSession = (id) => { deleted.push(id); return null; };
  base.saveConversationFolder = ({ name }) => ({ folder_id: `folder-${name}` });
  const harness = await openRoom({ application: base });
  try {
    const lists = () => harness.messages.filter((message) => message.type === "sessions").length;
    const notices = () => harness.messages.filter((message) => message.type === "notice");
    let before = lists();
    await harness.post({ type: "label", ids: ["B", "unsaved", "C"], patch: { pinned: true } });
    assert.deepEqual(labelled, [["B", { pinned: true }], ["C", { pinned: true }]]);
    assert.equal(lists(), before + 1);
    assert.equal(notices().length, 1);

    labelled.length = 0;
    await harness.post({ type: "folder-save", name: "Rain", moveSessions: ["B", "C"] });
    assert.deepEqual(labelled, [["B", { folderId: "folder-Rain" }], ["C", { folderId: "folder-Rain" }]]);

    before = lists();
    await harness.post({ type: "delete", ids: ["B", "C"] });
    assert.deepEqual(deleted, ["B", "C"]);
    assert.deepEqual(harness.messages.findLast(message => message.type === "sessions-deleted")?.ids, ["B", "C"]);
    assert.equal(lists(), before + 1);

    // One row still sends one id.
    labelled.length = 0;
    await harness.post({ type: "label", id: "D", patch: { folderId: null } });
    assert.deepEqual(labelled, [["D", { folderId: null }]]);
    assert.equal(notices().length, 1);
  } finally {
    await harness.stop();
  }
});

test("the window follows the conversation the terminal opened and draws the terminal's reply as it grows", async () => {
  const base = application("A");
  let active = "A";
  let reply = null;
  let saved = [];
  base.memoryStore = { version: 1, dataVersion() { return this.version; } };
  base.activeConversationId = () => active;
  base.followActiveConversation = function () {
    if (active === this.sessionId) return null;
    this.sessionId = active;
    return { session_id: active };
  };
  base.replyElsewhere = () => reply;
  base.currentConversationTurns = () => saved;
  const harness = await openRoom({ application: base });
  const look = async (change) => {
    change();
    base.memoryStore.version += 1;
    await harness.post({ type: "visible", visible: true });
  };
  try {
    const lastSession = () => harness.messages.filter((message) => message.type === "session").at(-1);
    await look(() => {
      active = "T";
      reply = { entry_id: "e1", user_text: "play something calm", assistant_text: "" };
      saved = [{ role: "user", text: "play something calm" }];
    });
    assert.equal(lastSession().current, "T");
    assert.deepEqual(lastSession().transcript, []);
    assert.equal(lastSession().live.user, "play something calm");

    await look(() => { reply = { ...reply, assistant_text: "Here is" }; });
    assert.deepEqual(harness.messages.filter((message) => message.type === "text").at(-1), { type: "text", session: "T", id: "e1", replace: "Here is" });

    // One reply at a time: a message sent while the terminal answers waits, and goes when that reply ends.
    await harness.post({ type: "prompt", text: "and louder" });
    assert.deepEqual(queuedIn(harness, "T"), ["and louder"]);
    assert.equal(harness.messages.some((message) => message.type === "turn"), false);

    await look(() => {
      reply = null;
      saved = [{ role: "user", text: "play something calm" }, { role: "assistant", text: "Here is a calm set." }];
    });
    assert.equal(lastSession().live, null);
    assert.deepEqual(lastSession().transcript.map((turn) => turn.text), ["play something calm", "Here is a calm set."]);
    await tick();
    assert.deepEqual(queuedIn(harness, "T"), []);
    assert.deepEqual(harness.messages.filter((message) => message.type === "turn" && message.state === "start").map((message) => [message.session, message.text]), [["T", "and louder"]]);
  } finally {
    await harness.stop();
  }
});

test("a remote writer can exit between SQLite writes and release the waiting desktop request", async () => {
  const base = application("A");
  const reply = { entry_id: "partial", user_text: "First request", assistant_text: "Part of the answer" };
  let alive = true;
  base.memoryStore = { dataVersion: () => 3 };
  base.replyElsewhere = () => alive ? reply : null;
  base.currentConversationTurns = () => [{ role: "user", text: reply.user_text }];
  const harness = await openRoom({ application: base });
  const look = () => harness.post({ type: "visible", visible: true });
  try {
    await look();
    await harness.post({ type: "prompt", text: "Waiting request" });
    assert.deepEqual(queuedIn(harness, "A"), ["Waiting request"]);
    const reports = harness.messages.length;
    await look();
    assert.equal(harness.messages.slice(reports).some(message => message.type === "session" || message.type === "text"), false);

    alive = false;
    await look();
    await tick();
    assert.equal(harness.messages.findLast(message => message.type === "session").live, null);
    assert.deepEqual(queuedIn(harness, "A"), []);
    assert.deepEqual(startsOf(harness), ["Waiting request"]);
    await look();
    assert.deepEqual(startsOf(harness), ["Waiting request"]);
  } finally {
    await harness.stop();
  }
});

test("a desktop follow-up waits in its original conversation while both clients open another", async () => {
  const base = application("A");
  let active = "A", alive = true;
  base.activeConversationId = () => active;
  base.memoryStore = { dataVersion: () => 3 };
  base.replyElsewhere = () => alive ? { entry_id: "remote", user_text: "First request", assistant_text: "Starting" } : null;
  const harness = await openRoom({ application: base });
  const look = () => harness.post({ type: "visible", visible: true });
  try {
    await look();
    await harness.post({ type: "prompt", key: "remove", text: "Take this one back" });
    await harness.post({ type: "prompt", key: "keep", text: "Keep this follow-up" });
    await harness.post({ type: "unqueue", session: "A", id: "remove", back: true });
    active = "B";
    await look();
    await tick();
    await look();
    assert.equal(harness.messages.findLast(message => message.type === "session").current, "B");
    assert.deepEqual(startsOf(harness), []);
    alive = false;
    await look();
    await tick();
    assert.deepEqual(harness.messages.filter(message => message.type === "turn" && message.state === "start")
      .map(message => [message.session, message.text]), [["A", "Keep this follow-up"]]);
    assert.deepEqual(queuedIn(harness, "A"), []);
    assert.equal(harness.messages.findLast(message => message.type === "session").current, "B");
    await look();
    assert.deepEqual(startsOf(harness), ["Keep this follow-up"]);
  } finally {
    await harness.stop();
  }
});

test("the window shows the Music app while it plays and Spotify is paused, and its buttons act there", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  let spotifyReads = 0;
  const service = {
    async currentPlayer() {
      spotifyReads += 1;
      return { state: "available", is_playing: false, progress_ms: 5_000, item: { name: "Paused", uri: "spotify:track:p", artists: ["S"], duration_ms: 200_000 } };
    },
    async queue() { return { queue: [] }; },
    async pause() { throw new Error("Spotify should not be paused"); },
  };
  const actions = [];
  const song = { id: "B2", title: "Second", artists: ["M"], album: "Mix", duration_ms: 180_000 };
  const musicApp = {
    available: true,
    async nowPlaying({ tracks } = {}) {
      return { state: actions.includes("pause") ? "paused" : "playing", song, position_ms: 30_000, shuffle: false, repeat: "off",
        playlist: { id: "P", name: "Evening", library: false, ...(tracks ? { tracks_total: 3, position: 2, first_position: 1,
          tracks: [{ title: "First", artists: ["M"] }, song, { title: "Third", artists: ["N"], album: null, duration_ms: 1 }] } : {}) } };
    },
    async cover() { return "data:image/jpeg;base64,AA=="; },
    async pause() { actions.push("pause"); },
  };
  const desk = application("A");
  desk.ready = true;
  desk.spotifyConnection = { service };
  desk.musicApp = musicApp;
  const harness = await openRoom({ application: desk });
  try {
    await harness.post({ type: "visible", visible: true });
    await tick();
    const shown = harness.messages.filter((message) => message.type === "player").at(-1);
    assert.equal(shown.now.title, "Second");
    assert.equal(shown.now.service, "apple_music");
    assert.equal(shown.now.image, "data:image/jpeg;base64,AA==");
    assert.deepEqual(shown.next.map((track) => track.title), ["Third"]);
    // The Music app is read every 5 s; Spotify keeps its own 30 s.
    const reads = spotifyReads;
    mock.timers.tick(5_000);
    await tick();
    assert.equal(spotifyReads, reads);
    await harness.post({ type: "control", action: "pause" });
    await tick();
    assert.deepEqual(actions, ["pause"]);
    assert.equal(spotifyReads, reads);
    mock.timers.tick(25_000);
    await tick();
    assert.equal(spotifyReads, reads + 1);
  } finally {
    mock.timers.reset();
    await harness.stop();
  }
});

test("with both playing, a pause in the window keeps the Music app shown, so the next press resumes it", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const spotifyActions = [];
  const service = {
    async currentPlayer() {
      return { state: "available", is_playing: true, progress_ms: 5_000, item: { name: "Elsewhere", uri: "spotify:track:e", artists: ["S"], duration_ms: 200_000 } };
    },
    async queue() { return { queue: [] }; },
    async pause() { spotifyActions.push("pause"); },
    async resume() { spotifyActions.push("resume"); },
  };
  let playing = true;
  const musicApp = {
    available: true,
    async nowPlaying() { return { state: playing ? "playing" : "paused", song: { id: "1", title: "Here", artists: ["M"] }, position_ms: 0, shuffle: true, repeat: "off", playlist: null }; },
    async cover() { return null; },
    async pause() { playing = false; },
    async resume() { playing = true; },
  };
  const desk = application("A");
  desk.ready = true;
  desk.playbackService = "apple_music";
  desk.spotifyConnection = { service };
  desk.musicApp = musicApp;
  const harness = await openRoom({ application: desk });
  const shown = () => harness.messages.filter((message) => message.type === "player").at(-1).now;
  try {
    await tick();
    assert.equal(shown().title, "Here");
    await harness.post({ type: "control", action: "pause" });
    await tick();
    assert.equal(shown().title, "Here");
    assert.equal(shown().playing, false);
    await harness.post({ type: "control", action: "resume" });
    await tick();
    assert.equal(playing, true);
    assert.deepEqual(spotifyActions, []);
    // Paused and left alone, it gives way to the one still playing.
    await harness.post({ type: "control", action: "pause" });
    mock.timers.tick(31_000);
    await tick();
    assert.equal(shown().title, "Elsewhere");
  } finally {
    mock.timers.reset();
    await harness.stop();
  }
});

test("music the listener starts in the Music app stops Moondog's own player, and play in the window quiets the others", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  let state = "paused";
  const stops = [];
  const quiet = [];
  const musicApp = {
    available: true,
    async nowPlaying() { return { state, song: { id: "1", title: "Here", artists: ["M"] }, position_ms: 0, shuffle: true, repeat: "off", playlist: null }; },
    async cover() { return null; },
    async resume() { state = "playing"; },
  };
  const desk = application("A");
  desk.playbackService = "apple_music";
  desk.musicApp = musicApp;
  desk.musicPreviewPlayer = { stop: () => { stops.push("stop"); } };
  desk.quietOtherPlayers = async (starting) => { quiet.push(starting); };
  const harness = await openRoom({ application: desk });
  try {
    await harness.post({ type: "visible", visible: true });
    await tick();
    assert.deepEqual(stops, []);
    state = "playing";
    mock.timers.tick(5_000);
    await tick();
    assert.deepEqual(stops, ["stop"]);
    state = "paused";
    mock.timers.tick(5_000);
    await tick();
    await harness.post({ type: "control", action: "resume" });
    await tick();
    assert.deepEqual(quiet, ["music_app"]);
    assert.equal(state, "playing");
  } finally {
    mock.timers.reset();
    await harness.stop();
  }
});

test("Edit sends the changed words and leaves the composer's own draft, not the old message", async () => {
  const { openLocalMemoryStore } = await import("../../src/memory/local-memory-store.mjs");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const directory = await mkdtemp(`${tmpdir()}/moondog-edit-draft-`);
  const memoryStore = await openLocalMemoryStore({ databasePath: `${directory}/memory.sqlite` });
  const base = new MoondogApplication({ memoryStore, importsRoot: "/private/moondog-synthetic-missing-source" });
  const room = { ...runtime(), async prompt(text) {
    base.beginConversationEntry(text);
    base.finishConversationEntry({ status: "completed", text: "ok" });
    return { status: "completed", text: "ok", spotify_write_receipts: [] };
  } };
  const harness = await openRoom({ application: base, runtime: room });
  try {
    const session = harness.messages.find((message) => message.type === "ready").current;
    const entry = () => base.conversationEntries({ limit: 1 }).at(-1).entry_id;
    await harness.post({ type: "prompt", session, text: "play jazz" });
    await harness.post({ type: "edit", entry: entry(), text: "play quiet jazz" });
    await tick();
    assert.equal(base.conversationPending().draft, "");
    await harness.post({ type: "draft", session, edit: 1, text: "then something warmer" });
    await harness.post({ type: "edit", entry: entry(), text: "play soft jazz" });
    await tick();
    assert.equal(base.conversationPending().draft, "then something warmer");
    assert.deepEqual(base.conversationEntries({ limit: 5 }).map((row) => row.user_text), ["play soft jazz"]);
  } finally { await harness.stop(); memoryStore.close(); await rm(directory, { recursive: true, force: true }); }
});

test("Edit in the window replaces a saved message in place, and Branch goes on from a reply in a new conversation", async () => {
  const base = application("A");
  let entries = [
    { entry_id: "e1", user_text: "play something calm", assistant_text: "Here is Pink Moon.", outcome: "completed" },
    { entry_id: "e2", user_text: "and louder", assistant_text: "Turned it up.", outcome: "completed" },
  ];
  base.conversationEntries = ({ limit }) => entries.slice(-limit);
  base.conversationEntryTurns = (entry) => [{ role: "user", text: entry.user_text }, { role: "assistant", text: entry.assistant_text }];
  const branched = [];
  base.branchConversation = (entryId) => {
    branched.push(entryId);
    entries = entries.slice(0, entries.findIndex((entry) => entry.entry_id === entryId) + 1);
    base.sessionId = "B";
    return { session_id: "B", parent_session_id: "A" };
  };
  const rewound = [];
  const room = runtime();
  room.rewindTo = async (entryId) => {
    rewound.push(entryId);
    const index = entries.findIndex((entry) => entry.entry_id === entryId);
    const draft = entries[index].user_text;
    entries = entries.slice(0, index);
    return { session_id: "A", draft };
  };
  const harness = await openRoom({ application: base, runtime: room });
  try {
    await harness.post({ type: "open", id: "A" });
    const shown = harness.messages.filter((message) => message.type === "session").at(-1);
    assert.deepEqual(shown.transcript.map((turn) => turn.entry), ["e1", "e1", "e2", "e2"]);

    // Edit rewinds the same conversation and sends the new words in the old message's place.
    await harness.post({ type: "edit", entry: "e2", text: "and quieter" });
    await tick();
    assert.deepEqual(rewound, ["e2"]);
    assert.deepEqual(room.prompts, ["and quieter"]);
    const started = harness.messages.find((message) => message.type === "turn" && message.state === "start");
    assert.deepEqual({ session: started.session, text: started.text }, { session: "A", text: "and quieter" });
    assert.equal(harness.messages.some((message) => message.type === "draft"), false);

    // A turn that just ended names its saved entry, so its message can be edited and its reply branched from.
    entries.push({ entry_id: "e3", user_text: "and quieter", assistant_text: "ok", outcome: "completed" });
    await harness.post({ type: "prompt", text: "something else" });
    await tick();
    assert.equal(harness.messages.filter((message) => message.type === "turn" && message.state === "end").at(-1).entry, "e3");

    // Branch, from the first reply, moves the window to a new conversation that ends with that reply.
    await harness.post({ type: "branch", entry: "e1" });
    await tick();
    assert.deepEqual(branched, ["e1"]);
    const branch = harness.messages.filter((message) => message.type === "session").at(-1);
    assert.equal(branch.current, "B");
    assert.deepEqual(branch.transcript.map((turn) => turn.text), ["play something calm", "Here is Pink Moon."]);
    assert.deepEqual(harness.messages.at(-1), { type: "branched", session: "B" });
  } finally {
    await harness.stop();
  }
});

test("a model saved in the terminal rebuilds the window's agent, and one answering when its turn ends", async () => {
  let saved = null;
  const held = runtime("old");
  held.hold = true;
  const harness = await openRoom({ runtime: held, services: { watchModelSettings: (listener) => { saved = listener; return () => {}; } } });
  try {
    // A token refresh rewrites auth.json with the same model; the agent stays.
    saved({ provider: "p", model: "old" });
    await tick();
    assert.deepEqual(harness.built, []);

    const promptJob = harness.post({ type: "prompt", text: "something calm" });
    await tick();
    saved({ provider: "p", model: "sonnet" });
    await tick();
    assert.deepEqual(harness.built, [], "the answering agent keeps its model until the turn ends");
    held.abort();
    await promptJob;
    await tick();
    assert.deepEqual(harness.built, [null], "the rebuild reads the saved settings");
  } finally {
    await harness.stop();
  }
});

test("a default saved in the terminal leaves a conversation that has its own model alone", async () => {
  let saved = null;
  const first = application("A");
  first.startNewSession = function (reason) { if (reason === "user_new") this.sessionId = "B"; };
  const harness = await openRoom({ application: first, services: { watchModelSettings: (listener) => { saved = listener; return () => {}; } } });
  try {
    await harness.post({ type: "model", provider: "p", model: "opus" });
    assert.deepEqual(harness.built, ["opus"]);
    saved({ provider: "p", model: "sonnet" }, "settings");
    await tick();
    assert.deepEqual(harness.built, ["opus"], "the conversation keeps the model chosen for it");
    // Another conversation follows the new default.
    await harness.post({ type: "new" });
    assert.equal(harness.built.at(-1), null);
  } finally {
    await harness.stop();
  }
});

test("the window carries the shared first run until it ends, and ends it when asked", async () => {
  let finished = null;
  const firstRun = {
    async state({ modelReady }) { return { needed: finished === null, service: null, model: modelReady }; },
    async finish({ skipped }) { finished = { skipped }; },
    watch() { return () => {}; },
  };
  const harness = await openRoom({ services: { firstRun } });
  try {
    assert.equal(harness.messages.find((message) => message.type === "ready").firstRun, null, "unknown until read");
    assert.deepEqual(harness.messages.findLast((message) => message.type === "status").firstRun, { needed: true, service: null, model: true });
    await harness.post({ type: "first-run-done", skipped: true });
    await tick();
    assert.deepEqual(finished, { skipped: true });
    assert.equal(harness.messages.findLast((message) => message.type === "status").firstRun.needed, false);
  } finally {
    await harness.stop();
  }
});

test("choosing the service already in use in the first run ends it at once, without waiting for the file watch", async () => {
  let service = null;
  const firstRun = {
    async state({ modelReady }) { return { needed: !(service && modelReady), service, model: modelReady }; },
    async finish() {},
    watch() { return () => {}; },
  };
  // Spotify is the default, so saving it changes nothing the playback listener hears.
  const harness = await openRoom({ services: { firstRun, savePlaybackService: async (next) => { service = next; return next; } } });
  try {
    assert.equal(harness.messages.findLast((message) => message.type === "status").firstRun.needed, true);
    await harness.post({ type: "music-service", service: "spotify" });
    await tick();
    assert.deepEqual(harness.messages.findLast((message) => message.type === "status").firstRun, { needed: false, service: "spotify", model: true });
  } finally {
    await harness.stop();
  }
});

test("Stable Audio 3's setup reaches the window as it goes, and a download started here is put in use when it ends", async () => {
  const listeners = new Set();
  const calls = [];
  let snapshot = { supported: true, licenses: { accepted: false, at: null }, job: null,
    models: { medium: { state: "absent", bytes: 0, total: 10 }, "small-music": { state: "absent", bytes: 0, total: 5 } } };
  const push = (next) => { snapshot = next; for (const listener of listeners) listener(structuredClone(next)); };
  const setup = {
    status: () => structuredClone(snapshot),
    async install(model, { accepted }) {
      calls.push(["install", model, accepted]);
      if (!accepted && !snapshot.licenses.accepted) throw Object.assign(new Error("Agree first."), { code: "setup_license_required" });
      push({ ...snapshot, licenses: { accepted: true, at: "now" }, job: { model, step: "weights", received: 4, total: 10, running: true } });
      return setup.status();
    },
    async cancel() { calls.push(["cancel"]); },
    async remove(model) { calls.push(["remove", model]); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  let settings = { enabled: false, source: "default", model: "medium" };
  const generation = {
    setup,
    status: () => ({ state: settings.enabled ? "ready" : "off", enabled: settings.enabled, install: settings.source === "managed" ? "ready" : "missing",
      path: null, source: settings.source, model: settings.model, managed: settings.source === "managed" }),
    async check() { return this.status(); },
    async save(next) { calls.push(["save", next]); settings = { ...settings, ...next }; return this.status(); },
    subscribe() { return () => {}; },
  };
  const harness = await openRoom({ services: { generation } });
  const last = (type) => harness.messages.findLast((message) => message.type === type);
  try {
    assert.equal(last("generation-setup").setup.models.medium.state, "absent", "the setup is read once the room opens");
    await harness.post({ type: "generation-install", model: "medium", accepted: false });
    await tick();
    assert.equal(last("notice")?.error, "setup_license_required", "a download without the licenses is refused with its code");
    await harness.post({ type: "generation-install", model: "medium", accepted: true });
    await tick();
    assert.equal(last("generation-setup").setup.job.received, 4, "progress reaches the window");
    push({ ...snapshot, job: null, models: { ...snapshot.models, medium: { state: "ready", bytes: 10, total: 10 } } });
    await tick();
    assert.equal(calls.find(([kind]) => kind === "save"), undefined, "the core's setup chooses what makes music; the window changes no setting");
    assert.equal(last("status").generation.setup.models.medium.state, "ready", "the status carries the setup too");
    // Use on a model that isn't installed (or was removed meanwhile) changes nothing; on an installed
    // one it switches, leaving on or off as saved.
    await harness.post({ type: "generation-model", model: "small-music" });
    await tick();
    assert.equal(calls.filter(([kind]) => kind === "save").length, 0, "a model that isn't there is never put in use");
    await harness.post({ type: "generation-model", model: "medium" });
    await harness.post({ type: "generation-cancel" });
    await harness.post({ type: "generation-remove", model: "medium" });
    await tick();
    assert.deepEqual(calls.at(-3), ["save", { source: "managed", model: "medium" }], "Use keeps music making on or off as it was");
    assert.deepEqual(calls.slice(-2), [["cancel"], ["remove", "medium"]]);
  } finally {
    await harness.stop();
  }
});

test("a check that ends after the room closed neither reads its conversation nor fails", async () => {
  const checked = deferred();
  const desk = application("A");
  desk.neteasePlayer = { status: () => ({ state: "unknown" }), check: () => checked.promise };
  const harness = await openRoom({ application: desk });
  await tick();
  await harness.stop();
  let read = 0;
  // As a conversation answers once the server closed it.
  desk.spotifyStatus = () => { read += 1; throw new Error("This conversation is closed."); };
  checked.resolve();
  await tick();
  assert.equal(read, 0);
});

test("Up next counts the songs that wait past the ones it shows", async () => {
  const desk = application("A");
  let count = 20;
  desk.playbackService = "netease";
  desk.neteaseReady = () => true;
  desk.neteasePlayer = { status: () => ({ state: "ready" }), async nowPlaying() {
    return { state: "playing", song: { id: "1", title: "Here", artists: ["N"], duration_ms: 200_000 }, position_ms: 0,
      next: Array.from({ length: count }, (_, at) => ({ id: String(at + 2), title: `Song ${at}`, artists: ["N"] })) };
  }, async next() {} };
  const harness = await openRoom({ application: desk });
  try {
    await tick();
    const shown = () => { const { next, further } = harness.messages.findLast((message) => message.type === "player"); return [next.length, further]; };
    assert.deepEqual(shown(), [8, 12]);
    count = 8;
    await harness.post({ type: "control", action: "next" });
    await tick();
    assert.deepEqual(shown(), [8, undefined]);
  } finally {
    await harness.stop();
  }
});

test("transport presses reach NetEase one at a time, and the window's stop ends NetEase only", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const calls = [];
  const seekHeld = deferred();
  const neteasePlayer = {
    status() { return { state: "ready" }; },
    async nowPlaying() { return { state: "playing", song: { id: "1", title: "Here", artists: ["N"], duration_ms: 200_000 }, position_ms: 0, next: [] }; },
    async seek() { calls.push("seek start"); await seekHeld.promise; calls.push("seek end"); },
    async next() { calls.push("next"); },
    async stop() { calls.push("stop"); },
  };
  const desk = application("A");
  desk.playbackService = "netease";
  desk.neteasePlayer = neteasePlayer;
  desk.neteaseReady = () => true;
  const harness = await openRoom({ application: desk });
  try {
    await tick();
    // A post waits for its press to finish, so these two go out together.
    const seek = harness.post({ type: "control", action: "seek", positionMs: 60_000 });
    const skip = harness.post({ type: "control", action: "next" });
    await tick();
    // The skip waits for the seek sent before it.
    assert.deepEqual(calls, ["seek start"]);
    seekHeld.resolve();
    await Promise.all([seek, skip]);
    assert.deepEqual(calls, ["seek start", "seek end", "next"]);
    await harness.post({ type: "control", action: "stop" });
    await tick();
    assert.equal(calls.at(-1), "stop");
    // Spotify has no stop here; the press changes nothing.
    desk.playbackService = "spotify";
    desk.ready = true;
    desk.spotifyConnection = { service: { async stop() { calls.push("spotify stop"); },
      async currentPlayer() { return { state: "available", is_playing: false }; }, async queue() { return { queue: [] }; } } };
    await harness.post({ type: "control", action: "stop" });
    await tick();
    assert.equal(calls.includes("spotify stop"), false);
  } finally {
    mock.timers.reset();
    await harness.stop();
  }
});

test("the desktop empty Spotify preview keeps its explanation and offers no import", async t => {
  const room = await openRoom({ services: { prepareImport() { return { preview: {
    source: "spotify-extended", fileName: "Spoken word.zip", listeningEvents: 0, tracks: 0, eventsWithPlayedMs: 0,
    excludedNonMusic: 2, unidentifiedEntries: 1,
  } }; } } });
  t.after(() => room.stop());
  await room.post({ type: "import-file", path: "Spoken word.zip" });
  const { preview } = room.messages.findLast(m => m.stage === "preview");
  assert.equal(preview.empty, true);
  assert.equal(preview.showEmptyDetails, true);
  assert.match(preview.paragraphs.join("\n"), /No identifiable music plays[\s\S]+Podcast and audiobook entries left out 2 · Unidentified entries left out 1/u);
});

test("a file with nothing to import still says what was left out", async t => {
  const room = await openRoom({ services: { prepareImport() { return { preview: {
    source: "listenbrainz", fileName: "listens.json", listeningEvents: 0, tracks: 0, eventsWithPlayedMs: 0, profileEvidence: 0, skippedRecords: 3,
  } }; } } });
  t.after(() => room.stop());
  await room.post({ type: "import-file", path: "listens.json" });
  const { preview } = room.messages.findLast(m => m.stage === "preview");
  assert.equal(preview.empty, true);
  assert.equal(preview.showEmptyDetails, true);
  assert.ok(preview.paragraphs.some(line => line.startsWith("Left out 3 ")));
});

test("desktop Apple previews explain unavailable imports, even when an old copy includes some songs", async t => {
  const library = { kind: "library", source: "apple-library", fileName: "Library.xml", excludedNonMusic: 4 };
  let input;
  const room = await openRoom({ services: { prepareImport: () => ({ preview: { ...library, ...input } }) } });
  t.after(() => room.stop());
  for (const [status, tracks, message] of [
    ["changed", 0, "Your saved library stays in your profile."],
    ["legacy-unclassified", 3, "The earlier import of this file still includes non-music items."],
  ]) {
    input = { tracks, impact: { state: "apple-library", status } };
    await room.post({ type: "import-file", path: "Library.xml" });
    const { preview } = room.messages.findLast(m => m.stage === "preview");
    assert.equal(preview.empty, true);
    assert.equal(preview.showEmptyDetails, true);
    assert.ok(preview.paragraphs.some(line => line.includes(message)));
  }
});

test("a new desktop file or Stop retires the preview and only a current Add can save", async t => {
  const reads = [], closed = [], commits = [];
  const job = name => ({ preview: { fileName: name, listeningEvents: 1, tracks: 1 },
    close() { closed.push(name); }, async commit() { commits.push(name); return { inserted_events: 1 }; } });
  const room = await openRoom({ services: { prepareImport(name, controls) {
    const task = Promise.withResolvers(); reads.push({ name, controls, ...task }); return task.promise;
  } } });
  t.after(() => room.stop());
  const first = room.post({ type: "import-file", path: "A.zip" });
  const staleRequest = room.messages.findLast(m => m.stage === "reading").request;
  const second = room.post({ type: "import-file", path: "B.zip" });
  assert.equal(reads[0].controls.signal.aborted, true);
  const currentRequest = room.messages.findLast(m => m.stage === "reading").request;
  await room.post({ type: "import-cancel", request: staleRequest });
  reads[0].controls.onProgress({ stage: "files", count: 8, total: 9 });
  reads[1].controls.onProgress({ stage: "files", count: 1, total: 2 });
  reads[1].resolve(job("B.zip")); await second;
  reads[0].resolve(job("A.zip")); await first;
  assert.deepEqual(closed, ["A.zip"]);
  assert.deepEqual(room.messages.filter(m => m.stage === "progress").map(m => [m.count,m.total,m.step]), [[1,2,"files"]]);
  assert.deepEqual(room.messages.filter(m => m.stage === "preview").map(m => m.preview.paragraphs[1]), ["B.zip"]);
  await room.post({ type: "import-commit", request: staleRequest });
  assert.deepEqual(commits, []);
  await room.post({ type: "import-commit", request: currentRequest });
  assert.deepEqual(commits, ["B.zip"]);
  const third = room.post({ type: "import-file", path: "A.zip" });
  await room.post({ type: "import-cancel" });
  assert.equal(reads[2].controls.signal.aborted, true);
  assert.equal(room.messages.findLast(m => m.type === "import").stage, "cancelled");
  const last = room.post({ type: "import-file", path: "B.zip" });
  reads[2].reject(new Error("old read failed")); await third;
  assert.equal(room.messages.findLast(m => m.type === "import").stage, "reading");
  reads[3].resolve(job("B.zip")); await last;
  assert.deepEqual(commits, ["B.zip"]);
});

test("desktop Stop, a new file, and quitting all leave a confirmed save and worker close intact", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const hostMessages = [];
  const hostPort = { on() {}, off() {}, postMessage(message) { hostMessages.push(message); } };
  const saving = Promise.withResolvers(), closing = Promise.withResolvers();
  let started = 0, closes = 0, returned = false, reads = 0;
  const room = await openRoom({ hostPort, services: { prepareImport() { reads++; return { preview: { fileName: "B.zip", listeningEvents: 1 },
    commit() { started++; return saving.promise; }, close() { closes++; return closing.promise; } }; } } });
  try {
    await room.post({ type: "import-file", path: "B.zip" });
    const commit = room.post({ type: "import-commit" });
    await room.post({ type: "import-cancel" });
    await room.post({ type: "import-file", path: "A.zip" });
    const stopped = room.stop().then(() => { returned = true; });
    await tick();
    assert.deepEqual([started, reads, closes, returned], [1, 1, 0, false]);
    assert.deepEqual(hostMessages, [{ type: "finishing-import" }]);
    t.mock.timers.tick(1000);
    assert.deepEqual(hostMessages, [{ type: "finishing-import" }, { type: "finishing-import" }]);
    saving.resolve({ inserted_events: 1 }); await tick();
    assert.deepEqual([closes, returned], [1,false]);
    closing.resolve(); await Promise.all([commit, stopped]);
    assert.equal(returned, true);
    t.mock.timers.tick(2000);
    assert.equal(hostMessages.length, 2);
  } finally { saving.resolve({ inserted_events: 1 }); closing.resolve(); await room.stop(); }
});

test("a stalled profile refresh after the write cannot prolong desktop shutdown", async () => {
  const refreshed = Promise.withResolvers(), entered = Promise.withResolvers(), messages = [];
  const hostPort = { on() {}, off() {}, postMessage(message) { messages.push(message); } };
  const room = await openRoom({ hostPort, services: {
    prepareImport: async () => ({ preview: { fileName: "B.zip", listeningEvents: 1 },
      commit: async () => ({ inserted_events: 1 }), close() {} }),
    refreshImportedData: () => { entered.resolve(); return refreshed.promise; },
  } });
  try {
    await room.post({ type: "import-file", path: "B.zip" });
    const committed = room.post({ type: "import-commit" });
    await entered.promise;
    await room.stop();
    assert.deepEqual(messages, []);
    refreshed.resolve();
    await committed;
    assert.equal(room.messages.some(message => message.type === "import" && message.stage === "done"), false);
  } finally { refreshed.resolve(); await room.stop(); }
});

test("record picks stay with their own live and saved answers across simultaneous conversations", async () => {
  function conversation(id) {
    const app = application(id);
    const entries = [];
    app.onRecordsPointed = (listener) => { app.point = listener; return () => { app.point = null; }; };
    app.conversationEntries = ({ limit }) => entries.slice(-limit);
    app.conversationEntryTurns = () => [{ role: "user", text: id }, { role: "assistant", text: "ok" }];
    return { application: app, runtime: gatedRuntime(), entries, close() {} };
  }
  const a = conversation("A"), b = conversation("B");
  const room = await openRoom({ application: a.application, runtime: a.runtime, services: { openConversation: async () => b } });
  const latest = (type) => room.messages.findLast((message) => message.type === type);
  try {
    const first = room.post({ type: "prompt", session: "A", text: "A" });
    await tick();
    await room.post({ type: "open", id: "B" });
    const second = room.post({ type: "prompt", session: "B", text: "B" });
    await tick();
    const id = latest("turn").id;
    assert.equal(a.application.point(["album:a"]), false);
    assert.equal(latest("library-point"), undefined);
    assert.equal(b.application.point(["album:b"]), true);
    assert.deepEqual(latest("library-point"), { type: "library-point", session: "B", id, ids: ["album:b"] });
    await room.post({ type: "open", id: "A" });
    assert.deepEqual(latest("session").live.records, ["album:a"]);
    a.entries.push({ entry_id: "entry-a" });
    b.entries.push({ entry_id: "entry-b" });
    a.runtime.finish();
    b.runtime.finish();
    await Promise.all([first, second]);
    await tick();
    for (const slot of [b, a]) {
      assert.equal(slot.application.point, null);
      const session = slot.application.sessionId;
      await room.post({ type: "open", id: session });
      const [user, answer] = latest("session").transcript;
      assert.equal(user.records, undefined);
      assert.deepEqual(answer.records, ["album:" + session.toLowerCase()]);
    }
  } finally { await room.stop(); }
});
