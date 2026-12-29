import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { openLocalMemoryStore } from "../../src/memory/local-memory-store.mjs";
import { APPROVAL_HOLD_MS, createListenerRuntime, WAITING_LIMIT } from "../../src/runtime/listener-runtime.mjs";

const tick = async () => { for (let step = 0; step < 6; step += 1) await new Promise((resolve) => { setImmediate(resolve); }); };

// An agent that saves its conversation as Pi's adapter does. Its reply ends when the test says.
function fakeAgent(application) {
  const calls = [];
  const agent = {
    calls,
    publicStatus: () => ({ state: "configured" }),
    reset() {},
    restoreSession() {},
    abort() { calls.find((call) => !call.done)?.end("aborted"); },
    async prompt(text, callbacks) {
      const entry = application.beginConversationEntry(text, callbacks.libraryRef, text, callbacks.runId);
      let shown = "";
      const { promise, resolve, reject } = Promise.withResolvers();
      const call = { text, entry, callbacks, done: false,
        say(delta) { shown += delta; callbacks.onTextDelta(delta); },
        end(status = "completed") { call.done = true; application.finishConversationEntry({ status, text: shown }); resolve({ status, text: shown }); },
        fail() { call.done = true; application.finishConversationEntry({ status: "failed", text: shown }); reject(new Error("offline")); } };
      calls.push(call);
      return promise;
    },
  };
  return agent;
}

async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-runtime-"));
  const databasePath = path.join(root, "memory.sqlite");
  const stores = [];
  const start = async ({ processId = process.pid, ...extras } = {}) => {
    const store = await openLocalMemoryStore({ databasePath, processId });
    stores.push(store);
    const build = () => { const application = new MoondogApplication({ memoryStore: store, ownsServices: false }); return { application, agent: fakeAgent(application) }; };
    const main = build();
    main.application.startNewSession("test");
    const agents = [main.agent];
    const runtime = createListenerRuntime({ ...main, rebuildAgent: async () => main.agent, ...options, ...extras,
      openConversation: async ({ sessionId }) => {
        const opened = build();
        if (sessionId) opened.application.resumeSession(sessionId); else opened.application.startNewSession("test");
        agents.push(opened.agent);
        return { application: opened.application, runtime: opened.agent };
      } });
    return { store, runtime, agents, ...main, session: runtime.sessionOf(runtime.slots[0]) };
  };
  t.after(async () => { for (const store of stores) { try { store.close(); } catch { /* Closed by the test. */ } } await rm(root, { recursive: true, force: true }); });
  return { start };
}
const follow = (runtime, scope = {}) => { const events = []; const stop = runtime.subscribe(scope, (event) => events.push(event)); return { events, stop }; };
// A process ID that has ended.
const endedPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

test("a second client cancels a reply after the client that sent it left", async (t) => {
  const { start } = await fixture(t);
  const { runtime, agent, application, session } = await start();
  const first = follow(runtime);
  const { runId, state, done } = runtime.submit({ sessionId: session, commandId: "c1", text: "Something quiet" });
  assert.equal(state, "running");
  agent.calls[0].say("Try ");
  const second = follow(runtime, { sessionId: session });
  const seen = runtime.snapshot({ sessionId: session });
  assert.equal(seen.live.text, "Try ");
  assert.equal(seen.live.id, runId);
  first.stop();
  agent.calls[0].say("Harbor");
  assert.equal(second.events.at(-1).append, "Harbor");
  assert.equal(second.events.at(-1).seq, seen.seq + 1);
  assert.deepEqual(runtime.cancel({ runId }), { runId, state: "cancelling" });
  await done;
  const [entry] = application.conversationEntries();
  assert.deepEqual([entry.entry_id, entry.outcome, entry.assistant_text], [runId, "aborted", "Try Harbor"]);
  assert.equal(second.events.some((event) => event.type === "run.ended"), true);
});

test("a late cancel leaves the next reply running, and waiting messages go in order", async (t) => {
  const { start } = await fixture(t);
  const { runtime, agent, session } = await start();
  follow(runtime);
  const first = runtime.submit({ sessionId: session, commandId: "c1", text: "One" });
  assert.equal(runtime.submit({ sessionId: session, commandId: "c2", text: "Two" }).state, "queued");
  runtime.submit({ sessionId: session, commandId: "c3", text: "Three" });
  agent.calls[0].end();
  await first.done;
  assert.deepEqual(agent.calls.map((call) => call.text), ["One", "Two"]);
  assert.equal(runtime.cancel({ runId: first.runId }).state, "ended");
  await tick();
  assert.equal(agent.calls[1].done, false);
  agent.calls[1].end();
  await tick();
  assert.equal(agent.calls[2].text, "Three");
  agent.calls[2].end();
});

test("the same command makes one run, and reusing it for other words is refused", async (t) => {
  const { start } = await fixture(t);
  const { runtime, agent, application, session } = await start();
  follow(runtime);
  const sent = runtime.submit({ sessionId: session, commandId: "c1", text: "One" });
  const again = runtime.submit({ sessionId: session, commandId: "c1", text: "One" });
  assert.equal(again.runId, sent.runId);
  assert.throws(() => runtime.submit({ sessionId: session, commandId: "c1", text: "Other" }), { code: "command_reused" });
  agent.calls[0].end();
  await sent.done;
  assert.equal(runtime.submit({ sessionId: session, commandId: "c1", text: "One" }).runId, sent.runId);
  assert.equal(agent.calls.length, 1);
  assert.equal(application.conversationEntries().length, 1);
});

test("a message taken back is not sent, and one that began can't be", async (t) => {
  const { start } = await fixture(t);
  const { runtime, agent, application, session } = await start();
  const { events } = follow(runtime);
  const first = runtime.submit({ sessionId: session, text: "One" });
  const second = runtime.submit({ sessionId: session, text: "Two", extras: { libraryRef: "album:a" } });
  assert.deepEqual(application.conversationPending().queued, ["Two"]);
  assert.equal(runtime.withdraw({ runId: first.runId }), null);
  assert.equal(runtime.withdraw({ runId: second.runId }).extras.libraryRef, "album:a");
  assert.equal(events.at(-1).type, "inputs.changed");
  agent.calls[0].end();
  await first.done;
  await tick();
  assert.equal(agent.calls.length, 1);
});

test("after a crash the reply is interrupted and the waiting messages are held in order", async (t) => {
  const { start } = await fixture(t);
  const before = await start({ processId: endedPid() });
  follow(before.runtime);
  before.runtime.submit({ sessionId: before.session, text: "One" });
  before.agent.calls[0].say("Half");
  before.application.showConversationProgress("Half");
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  before.runtime.submit({ sessionId: before.session, text: "Two", extras: { libraryRef: "album:a" } });
  before.runtime.submit({ sessionId: before.session, text: "", images: [{ name: "sleeve.png" }] });
  before.runtime.submit({ sessionId: before.session, text: "Four" });

  const after = await start();
  const slot = await after.runtime.open(before.session);
  const { events } = follow(after.runtime);
  assert.equal(after.runtime.restore(slot), 3);
  assert.equal(after.runtime.restore(slot), 0, "reading them again brings back nothing twice");
  assert.equal(events.at(-1).type, "inputs.changed");
  const [entry] = after.application.conversationEntries();
  assert.equal(entry.outcome, "interrupted");
  assert.match(entry.assistant_text, /^Half/u);
  assert.deepEqual(after.runtime.snapshot({ sessionId: before.session }).waiting.map(({ text, held, images, imagesLost }) => [text, held, images, imagesLost]),
    [["Two", true, [], false], ["", true, ["sleeve.png"], true], ["Four", true, [], false]]);
  await tick();
  assert.equal(after.agent.calls.length, 0, "nothing is sent until the listener acts");

  after.runtime.resume({ sessionId: before.session });
  assert.equal(after.agent.calls[0].text, "Two");
  assert.equal(after.agent.calls[0].callbacks.libraryRef, "album:a");
  after.agent.calls[0].end();
  await tick();
  assert.equal(after.agent.calls[1].text, "Four", "a message that lost its images waits, and holds up no other");
  after.agent.calls[1].end();
  await tick();
  assert.equal(after.agent.calls.length, 2);
  assert.equal(after.runtime.next(before.session), null, "a client that starts messages itself does not get it either");
  const [lost] = after.runtime.waitingOf(before.session);
  assert.deepEqual(after.runtime.withdraw(lost).missingImages, ["sleeve.png"]);
});

test("a message another live process holds stays with it, and one message is never sent by both", async (t) => {
  const { start } = await fixture(t);
  const desktop = await start({ processId: process.ppid });
  follow(desktop.runtime);
  desktop.runtime.submit({ sessionId: desktop.session, text: "One" });
  const second = desktop.runtime.submit({ sessionId: desktop.session, text: "Two" });
  const terminal = await start();
  const slot = await terminal.runtime.open(desktop.session);
  assert.equal(terminal.runtime.restore(slot), 0);
  assert.equal(terminal.store.moveSessionInput(second.runId, "starting"), false);
  assert.throws(() => terminal.store.beginConversationEntry(terminal.session, "Two", null, "Two", second.runId), { code: "input_not_waiting" });
});

test("waiting messages stay while nobody follows the conversation, and go when someone does", async (t) => {
  const { start } = await fixture(t);
  const { runtime, agent, session } = await start();
  const client = follow(runtime);
  const first = runtime.submit({ sessionId: session, text: "One" });
  runtime.submit({ sessionId: session, text: "Two" });
  client.stop();
  agent.calls[0].end();
  await first.done;
  await tick();
  assert.equal(agent.calls.length, 1);
  follow(runtime, { sessionId: session });
  await tick();
  assert.equal(agent.calls[1].text, "Two");
  agent.calls[1].end();
});

test("after a failed reply the rest wait until the next one ends", async (t) => {
  const { start } = await fixture(t);
  const { runtime, agent, session } = await start();
  const { events } = follow(runtime);
  const first = runtime.submit({ sessionId: session, text: "One" });
  runtime.submit({ sessionId: session, text: "Two" });
  agent.calls[0].fail();
  assert.equal((await first.done).error.message, "offline");
  await tick();
  assert.equal(agent.calls.length, 1);
  assert.equal(events.find((event) => event.type === "run.ended").error.message, "offline");
  assert.equal(runtime.waitingOf(session).length, 1);
});

test("a full queue refuses the message without saving it", async (t) => {
  const { start } = await fixture(t);
  const { runtime, application, session } = await start();
  follow(runtime);
  runtime.submit({ sessionId: session, text: "Running" });
  for (let index = 0; index < WAITING_LIMIT; index += 1) runtime.submit({ sessionId: session, text: `Waiting ${index}` });
  assert.throws(() => runtime.submit({ sessionId: session, text: "One too many" }), { code: "queue_full" });
  assert.equal(application.conversationPending().queued.length, WAITING_LIMIT);
});

test("a conversation with something to approve keeps its agent when others open, and either client sees it", async (t) => {
  let clock = 0;
  const { start } = await fixture(t, { now: () => clock });
  const { runtime, application, session } = await start();
  application.pendingSpotifyRemoval = { name: "Fictional mix", confirmable: true };
  const other = await runtime.open(null);
  assert.notEqual(other, runtime.slots[0]);
  assert.equal(runtime.snapshot({ sessionId: session }).approval.kind, "library_removal");
  assert.equal(await runtime.open(session), runtime.slots[0]);
  assert.equal(application.pendingSpotifyRemoval.confirmable, true);

  const { events } = follow(runtime);
  clock = APPROVAL_HOLD_MS;
  await runtime.open(null, runtime.slots[0]);
  assert.equal(application.pendingApproval(), null, "after the hold its place can be used");
  assert.deepEqual(events.filter((event) => event.type === "approval.expired").map((event) => event.sessionId), [session]);
});

test("when every place holds an approval the one used longest ago gives way", async (t) => {
  let clock = 0;
  const { start } = await fixture(t, { now: () => (clock += 1), maxSessions: 2 });
  const { runtime } = await start();
  runtime.slots[0].application.pendingSpotifyRemoval = { name: "Fictional mix" };
  await runtime.open(null);
  assert.equal(runtime.slots.length, 2);
  runtime.slots[1].application.pendingSpotifyRemoval = { name: "Fictional mix" };
  const oldest = runtime.slots.toSorted((left, right) => left.usedAt - right.usedAt)[0];
  assert.equal(await runtime.open(null), oldest);
  assert.equal(runtime.slots.length, 2);
  assert.equal(runtime.slots.filter((slot) => slot.application.pendingApproval()).length, 1);
});

test("closing keeps unsent messages for the next launch and saves the reply as stopped", async (t) => {
  const { start } = await fixture(t);
  const { runtime, agent, application, session } = await start({ processId: process.pid });
  follow(runtime);
  runtime.submit({ sessionId: session, text: "One" });
  runtime.submit({ sessionId: session, text: "Two" });
  agent.calls[0].say("Half");
  await runtime.close({ mode: "interrupt" });
  assert.equal(application.conversationEntries()[0].outcome, "aborted");
  assert.deepEqual(application.conversationPending().queued, ["Two"]);
  assert.throws(() => runtime.submit({ sessionId: session, text: "Three" }), { code: "session_not_open" });
});

test("messages an older terminal saved are moved once, and slash commands stay for the terminal", async (t) => {
  const { start } = await fixture(t);
  const desktop = await start();
  desktop.application.conversationPending({ draft: "Unsent", queued: ["Two", "/taste"] });
  assert.equal(desktop.runtime.restore(desktop.runtime.slots[0]), 0);
  const terminal = await start({ commands: true, autoStart: false });
  const slot = await terminal.runtime.open(desktop.session);
  assert.equal(terminal.runtime.restore(slot), 2);
  assert.deepEqual(terminal.application.conversationPending(), { draft: "Unsent", queued: ["Two", "/taste"] });
  const input = terminal.runtime.next(desktop.session);
  assert.equal(input.kind, "message");
  terminal.runtime.putBack(desktop.session, input);
  terminal.runtime.finish(desktop.session, terminal.runtime.next(desktop.session));
  assert.equal(terminal.runtime.next(desktop.session).kind, "command");
  assert.deepEqual(terminal.application.conversationPending().queued, ["/taste"]);
});

test("the conversation keeps working without a memory store", async () => {
  const application = new MoondogApplication({});
  const agent = fakeAgent(application);
  const runtime = createListenerRuntime({ application, agent, rebuildAgent: async () => agent });
  follow(runtime);
  const sessionId = runtime.sessionOf(runtime.slots[0]);
  const first = runtime.submit({ sessionId, commandId: "c1", text: "One" });
  runtime.submit({ sessionId, commandId: "c2", text: "Two" });
  assert.deepEqual(application.conversationPending().queued, ["Two"]);
  agent.calls[0].end();
  await first.done;
  assert.equal(agent.calls[1].text, "Two");
  assert.deepEqual(application.conversationPending().queued, []);
  assert.equal(application.conversationEntries()[1].entry_id, agent.calls[1].entry);
});

test("a message that can't be started is given back to its sender, or kept, but never both", async (t) => {
  const { start } = await fixture(t);
  let full = true;
  const { runtime, agent, session } = await start({ beforeStart: () => { if (full) throw new Error("There is no space left."); return true; } });
  await assert.rejects(runtime.submit({ sessionId: session, commandId: "c1", text: "Something quiet" }).done, /no space/u);
  assert.deepEqual(runtime.snapshot({ sessionId: session }).waiting, []);
  full = false;
  runtime.submit({ sessionId: session, commandId: "c2", text: "Something quiet" });
  await tick();
  assert.deepEqual(agent.calls.map((call) => call.text), ["Something quiet"]);
  agent.calls[0].end();
});
