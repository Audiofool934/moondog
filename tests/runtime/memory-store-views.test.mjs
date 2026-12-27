import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { openLocalMemoryStore } from "../../src/memory/local-memory-store.mjs";

async function owned(t) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-views-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "memory.sqlite");
  const store = await openLocalMemoryStore({ databasePath, exclusive: true });
  t.after(() => store.close());
  return { store, databasePath };
}

test("views of one owned store are to each other what separate processes are", async (t) => {
  const { store } = await owned(t);
  const [window, terminal] = [store.view(), store.view()];
  const { session_id: session } = window.startSession();
  const runId = randomUUID();
  window.acceptSessionInput({ runId, sessionId: session, commandId: runId, text: "A quiet album" });
  assert.deepEqual(terminal.takeOverSessionInputs(session), [], "a live view keeps its own waiting messages");
  window.moveSessionInput(runId, "starting");
  window.beginConversationEntry(session, "A quiet album", null, "A quiet album", runId);
  window.showConversationProgress(session, runId, "Try ");

  assert.equal(window.replyElsewhere(session), null);
  assert.deepEqual(terminal.replyElsewhere(session), { entry_id: runId, user_text: "A quiet album", assistant_text: "Try " });
  assert.throws(() => terminal.beginConversationEntry(session, "And another"), { code: "conversation_busy" });

  window.finishConversationEntry(session, runId, { text: "Try this one.", status: "completed" });
  assert.equal(terminal.replyElsewhere(session), null);
});

test("only another view's writes move a view's data version", async (t) => {
  const { store } = await owned(t);
  const [window, terminal] = [store.view(), store.view()];
  const before = [window.dataVersion(), terminal.dataVersion()];
  const { session_id: session } = window.startSession();
  window.conversationPending(session, { draft: "Something slow" });
  assert.equal(window.dataVersion(), before[0]);
  const seen = terminal.dataVersion();
  assert.notEqual(seen, before[1]);
  terminal.readConversationEntries(session);
  assert.equal(terminal.dataVersion(), seen);
  terminal.conversationPending(session, { draft: "Something slower" });
  assert.equal(terminal.dataVersion(), seen);
  assert.notEqual(window.dataVersion(), before[0]);
});

test("a view that closes in the middle of a reply leaves it interrupted, with its messages held for the next", async (t) => {
  const { store } = await owned(t);
  const [window, terminal] = [store.view(), store.view()];
  const { session_id: session } = window.startSession();
  const [runId, waiting] = [randomUUID(), randomUUID()];
  window.acceptSessionInput({ runId, sessionId: session, commandId: runId, text: "First" });
  window.moveSessionInput(runId, "starting");
  window.beginConversationEntry(session, "First", null, "First", runId);
  window.showConversationProgress(session, runId, "Half an ans");
  window.acceptSessionInput({ runId: waiting, sessionId: session, commandId: waiting, text: "Second" });
  window.close();
  assert.throws(() => window.status(), /closed/u);

  assert.equal(terminal.replyElsewhere(session), null);
  assert.deepEqual(terminal.takeOverSessionInputs(session).map(({ runId: id, held }) => ({ id, held })), [{ id: waiting, held: true }]);
  const [entry] = terminal.readConversationEntries(session);
  assert.equal(entry.outcome, "interrupted");
  assert.match(entry.assistant_text, /Half an ans/u);
});

test("the owner's close ends its views, and another connection is refused until then", async (t) => {
  const { store, databasePath } = await owned(t);
  const view = store.view();
  await assert.rejects(openLocalMemoryStore({ databasePath, exclusive: true }), { code: "memory_in_use" });
  store.close();
  assert.throws(() => view.status(), /closed/u);
  const next = await openLocalMemoryStore({ databasePath });
  assert.throws(() => next.view(), /owns its file/u);
  next.close();
});

test("the kept list of conversations always shows the last write, whoever made it", async (t) => {
  const names = (store) => store.listSessions().map((row) => row.title);
  const { store } = await owned(t);
  const [window, terminal] = [store.view(), store.view()];
  const { session_id: session } = window.startSession();
  window.beginConversationEntry(session, "A quiet album");
  assert.deepEqual(names(terminal), ["A quiet album"]);
  terminal.listSessions()[0].title = "changed by its reader";
  assert.deepEqual(names(window), ["A quiet album"]);
  window.labelConversation(session, { title: "Evenings" });
  assert.deepEqual(names(terminal), ["Evenings"]);

  const root = await mkdtemp(path.join(tmpdir(), "moondog-views-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "memory.sqlite");
  const [one, other] = [await openLocalMemoryStore({ databasePath }), await openLocalMemoryStore({ databasePath })];
  t.after(() => { one.close(); other.close(); });
  const { session_id: shared } = one.startSession();
  one.beginConversationEntry(shared, "A quiet album");
  assert.deepEqual(names(other), ["A quiet album"]);
  one.labelConversation(shared, { title: "Evenings" });
  assert.deepEqual(names(other), ["Evenings"]);
});
