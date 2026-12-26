// Owns a listener's live conversations for whichever client shows them: the application and agent each
// one runs on, the reply under way, and the messages waiting behind it. Clients submit, cancel and
// withdraw by ID and hear what happens as events. It knows no window, terminal or socket.
import { randomUUID } from "node:crypto";

// At most this many messages wait in one conversation.
export const WAITING_LIMIT = 30;
// A conversation with something waiting for the listener's yes keeps its agent this long after its last use.
export const APPROVAL_HOLD_MS = 30 * 60_000;

const sameSelection = (left, right) => ["provider", "model", "effort"].every((key) => (left?.[key] ?? null) === (right?.[key] ?? null));
const sameEnvironment = (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
const coded = (code, message) => Object.assign(new Error(message), { code });

/**
 * application, agent: the conversation this process starts with.
 * openConversation({ sessionId, reason }), rebuildAgent(selection, application?, environment?): how another one is built, and an agent again.
 * selectionOf(sessionId): the model chosen for a conversation, or null for the default.
 * gate(): a promise while every new reply has to wait, such as while an import is saved, or null.
 * beforeStart(slot, input, { waited }): false when an accepted message can no longer be sent.
 * replies: from createReplyDirectory, when other clients in this process may follow and stop what runs here.
 * commands: whether this client also queues slash commands. autoStart: false when the client starts waiting messages itself.
 */
export function createListenerRuntime({ application, agent, openConversation, rebuildAgent, selectionOf = () => null, gate = () => null,
  beforeStart = () => true, replies = null, commands = false, autoStart = true, maxSessions = 4, now = Date.now }) {
  const newSlot = (opened) => ({ application: opened.application, runtime: opened.runtime, close: opened.close ?? null,
    selection: null, environment: null, nextEnvironment: null, stale: null, rebuilding: null, turn: null, live: null, waiting: false, usedAt: now() });
  const slots = [newSlot({ application, runtime: agent })];
  const waitingBySession = new Map();
  // Conversations whose next message waits for a reply another process writes, with the slot kept for them.
  const blocked = new Map();
  const opening = new Map();
  // Messages out of the queue and not yet ended, so reading the saved ones again can't bring one back.
  const taken = new Set();
  const sequences = new Map();
  const listeners = new Set();
  let closed = false;

  const sessionOf = (slot) => slot.application.ensureMemorySession?.()?.session_id ?? null;
  const slotFor = (sessionId) => slots.find((slot) => sessionOf(slot) === sessionId) ?? null;
  const waitingOf = (sessionId) => waitingBySession.get(sessionId) ?? [];
  const sequenceOf = (sessionId) => sequences.get(sessionId) ?? 0;

  function emit(type, sessionId, data = {}) {
    const seq = sequenceOf(sessionId) + 1;
    sequences.set(sessionId, seq);
    for (const entry of [...listeners]) {
      if (entry.sessionId !== undefined && entry.sessionId !== sessionId) continue;
      // One client's failure must not end a reply that another one is following.
      try { entry.listener({ type, sessionId, seq, ...data }); } catch (error) { process.emitWarning(error instanceof Error ? error : String(error)); }
    }
  }
  const attached = (sessionId) => [...listeners].some((entry) => entry.sessionId === undefined || entry.sessionId === sessionId);

  function setWaiting(sessionId, items) {
    if (items.length) waitingBySession.set(sessionId, items);
    else { waitingBySession.delete(sessionId); blocked.delete(sessionId); }
    emit("inputs.changed", sessionId);
  }
  // Images stay in memory, so after a restart a message only knows their names.
  const imageName = (image) => String(image?.name ?? "");
  const extrasOf = ({ images, extras, context }) => ({ ...extras, ...(context ? { context } : {}), ...(images.length ? { imageNames: images.map(imageName) } : {}) });
  const itemOf = (row) => {
    const { imageNames = [], context = null, ...extras } = row.extras ?? {};
    return { ...row, extras, context, images: [], missingImages: imageNames };
  };

  /** Reads what an earlier process left waiting in a conversation. It stays held until the listener acts. */
  function restore(slot) {
    const sessionId = sessionOf(slot);
    const rows = slot.application.takeOverInputs?.({ commands }) ?? [];
    const known = new Set(waitingOf(sessionId).map((item) => item.runId));
    const found = rows.filter((row) => !known.has(row.runId) && !taken.has(row.runId)).map((row) => itemOf({ ...row, held: true }));
    if (found.length) setWaiting(sessionId, [...found, ...waitingOf(sessionId)]);
    return found.length;
  }

  // Agents
  const reusable = (slot) => !slot.turn && !slot.waiting && !blocked.has(sessionOf(slot));
  /** Whether something here would be lost if the process ended: a reply, or an approval still held. */
  const busy = () => slots.some((slot) => slot.turn || slot.waiting || holdsApproval(slot)) || opening.size > 0;
  const holdsApproval = (slot) => Boolean(slot.application.pendingApproval?.()) && now() - slot.usedAt < APPROVAL_HOLD_MS;
  /** An idle slot another conversation may take. One holding an approval goes only when no other place is left. */
  function freeSlot(preferred = slots[0]) {
    const idle = [preferred, ...slots.filter((slot) => slot !== preferred)].filter(reusable);
    const free = idle.find((slot) => !holdsApproval(slot));
    if (free) return free;
    if (idle.length && slots.length + opening.size < maxSessions && typeof openConversation === "function") return null;
    return idle.sort((left, right) => left.usedAt - right.usedAt)[0] ?? null;
  }
  /** Call before a slot moves to another conversation, which drops what waited for a yes in this one. */
  function leave(slot) {
    if (slot.application.pendingApproval?.()) emit("approval.expired", sessionOf(slot));
    slot.usedAt = now();
  }
  function allocate(sessionId) {
    if (typeof openConversation !== "function" || slots.length + opening.size >= maxSessions) return null;
    const key = sessionId ?? Symbol("new");
    const work = (async () => {
      const opened = await openConversation(sessionId ? { sessionId } : { reason: "user_new" });
      if (closed) { opened.close?.(); return null; }
      const slot = newSlot(opened);
      slots.push(slot);
      await settle(slot);
      return slot;
    })().finally(() => opening.delete(key));
    opening.set(key, work);
    return work;
  }
  /** The slot that shows a conversation, or a new one without an ID. Null when every slot is busy. */
  async function open(sessionId, preferred) {
    // A slot holding a message that waits for an import or a rebuild is not free. Reusing it would
    // send that message in the conversation opened meanwhile.
    if (sessionId && opening.has(sessionId)) return opening.get(sessionId);
    const holder = sessionId ? slotFor(sessionId) : null;
    if (holder) return holder;
    const slot = freeSlot(preferred);
    if (!slot) return allocate(sessionId);
    leave(slot);
    if (sessionId) {
      slot.application.resumeSession(sessionId);
      slot.runtime.restoreSession?.();
    } else {
      slot.application.startNewSession?.("user_new");
      slot.runtime.reset?.();
    }
    await settle(slot);
    return slot;
  }
  // A slot that holds another conversation than the one it was built for gets that one's model.
  async function settle(slot) {
    const wanted = selectionOf(sessionOf(slot)) ?? null;
    if (slot.turn || sameSelection(slot.selection, wanted)) return;
    await rebuild(slot, wanted);
  }
  // A rebuilt agent keeps the conversation so far. A null selection builds the default. environment holds
  // the model and keys one client sent with one message; without it the process's own settings apply.
  async function rebuild(slot, selection, environment = null) {
    const earlier = slot.rebuilding;
    let finish = () => {};
    const work = new Promise((resolve) => { finish = resolve; });
    // Set before any await, so a message in this turn waits for this rebuild and not an older one.
    slot.rebuilding = work;
    slot.nextEnvironment = environment;
    try {
      if (earlier) await earlier.catch(() => {});
      // A newer choice queued behind this one does the swap. This one must not finish last and replace it.
      if (slot.rebuilding !== work) return;
      slot.stale = null;
      const previous = slot.runtime;
      const next = environment ? await rebuildAgent(selection ?? undefined, slot.application, environment)
        : slot === slots[0] ? await rebuildAgent(selection ?? undefined) : await rebuildAgent(selection ?? undefined, slot.application);
      if (slot.rebuilding !== work) {
        try { next.reset?.(); } catch { /* The newer rebuild owns the slot. */ }
        return;
      }
      next.restoreSession?.();
      slot.runtime = next;
      slot.selection = selection ?? null;
      slot.environment = environment;
      try { previous.reset?.(); } catch { /* A finished agent has nothing left to clear. */ }
    } finally {
      finish();
      if (slot.rebuilding === work) { slot.rebuilding = null; slot.nextEnvironment = slot.environment; }
    }
  }
  /** Rebuilds now, or when the reply under way ends. */
  async function select(slot, selection) {
    if (slot.turn) slot.stale = { selection };
    else await rebuild(slot, selection);
  }

  // Messages
  const elsewhere = (slot) => Boolean(slot.application.replyElsewhere?.());
  const mustWait = (slot) => Boolean(slot.turn || slot.waiting || blocked.has(sessionOf(slot)) || elsewhere(slot));

  // extras go to the agent with the message; context is the client's own, kept with it.
  function accept(slot, { commandId, text, images = [], extras = {}, context = null, kind = "message", environment = null }) {
    const runId = randomUUID();
    const input = { runId, commandId: commandId ?? runId, kind, text, images, extras, context, held: false, missingImages: [], environment };
    // Saved before anyone is told it was accepted.
    const saved = slot.application.acceptInput?.({ runId, commandId: input.commandId, kind, text, extras: extrasOf(input) });
    return saved?.duplicate ? { duplicate: { runId: saved.runId, state: saved.state } } : { input };
  }
  const move = (slot, input, state) => slot.application.moveInput?.(input.runId, state);
  const drop = (slot, input) => { taken.delete(input.runId); move(slot, input, "withdrawn"); };

  /**
   * Accepts a message for an open conversation. It starts at once, or waits its turn. The same commandId
   * again returns the first run. done settles when a message that started at once has ended.
   */
  function submit({ sessionId, commandId, text, images, extras, context, kind, environment }) {
    const slot = slotFor(sessionId);
    if (!slot || closed) throw coded("session_not_open", "Open this conversation before sending to it.");
    const wait = mustWait(slot);
    // A retry of one that already waits is not another message.
    const retried = waitingOf(sessionId).some((item) => item.commandId === commandId);
    if (wait && !retried && waitingOf(sessionId).length >= WAITING_LIMIT) throw coded("queue_full", "Too many messages are waiting in this conversation.");
    const { duplicate, input } = accept(slot, { commandId, text, images, extras, context, kind, environment });
    if (duplicate) return { ...duplicate, done: Promise.resolve(null) };
    slot.usedAt = now();
    if (wait) {
      enqueue(slot, input);
      return { runId: input.runId, state: "queued", done: Promise.resolve(null) };
    }
    return { runId: input.runId, state: "running", done: start(slot, input) };
  }
  function enqueue(slot, input, { first = false } = {}) {
    const sessionId = sessionOf(slot);
    taken.delete(input.runId);
    if (!slot.turn && !slot.waiting && elsewhere(slot)) blocked.set(sessionId, slot);
    setWaiting(sessionId, first ? [input, ...waitingOf(sessionId)] : [...waitingOf(sessionId), input]);
  }

  /** Takes a waiting message back, or returns null when it already began. */
  function withdraw({ runId }) {
    for (const [sessionId, items] of waitingBySession) {
      const input = items.find((item) => item.runId === runId);
      if (!input) continue;
      const slot = slotFor(sessionId) ?? slots[0];
      if (move(slot, input, "withdrawn") === false) return null;
      setWaiting(sessionId, items.filter((item) => item !== input));
      return input;
    }
    return null;
  }

  /** Stops one reply by its ID. A reply that ended, or the one after it, is left alone. */
  function cancel({ runId }) {
    const slot = slots.find((candidate) => candidate.turn?.id === runId);
    if (!slot) return { runId, state: "ended" };
    slot.runtime.abort?.();
    return { runId, state: "cancelling" };
  }

  // For a client that decides itself when a message goes, as the terminal does around its slash commands.
  /** Saves a message to wait, even when nothing is answering. */
  function queue({ sessionId, ...message }) {
    const slot = slotFor(sessionId);
    if (waitingOf(sessionId).length >= WAITING_LIMIT) throw coded("queue_full", "Too many messages are waiting in this conversation.");
    const { duplicate, input } = accept(slot, message);
    if (!duplicate) enqueue(slot, input);
    return duplicate ?? { runId: input.runId, state: "queued" };
  }
  /** Runs a message now: one taken with next(), or a new one. Its words, extras and images are the ones to send. */
  function send({ sessionId, input = null, ...message }) {
    const slot = slotFor(sessionId);
    const accepted = input ? { ...input, ...message } : accept(slot, message).input;
    taken.add(accepted.runId);
    return { runId: accepted.runId, done: run(slot, accepted) };
  }
  // A message whose images were lost with an earlier process waits to be taken back, and holds up no other.
  const sendable = (input) => !input.missingImages.length;
  /** Takes the next message that can be sent out of the queue, for a client that starts them itself. */
  function next(sessionId) {
    const input = waitingOf(sessionId).find(sendable);
    if (!input) return null;
    taken.add(input.runId);
    setWaiting(sessionId, waitingOf(sessionId).filter((item) => item !== input));
    return input;
  }
  /** Puts back a message taken with next() that could not be sent. */
  function putBack(sessionId, input) {
    taken.delete(input.runId);
    setWaiting(sessionId, [input, ...waitingOf(sessionId)]);
  }
  /** Ends a message taken with next() that is not sent to the agent, such as a command. */
  function finish(sessionId, input) {
    drop(slotFor(sessionId) ?? slots[0], input);
  }

  /** Starts the next waiting message once nothing answers in its conversation. */
  function drain(slot) {
    if (closed || !autoStart || slot.turn || slot.waiting || elsewhere(slot)) return;
    const sessionId = sessionOf(slot);
    if (!attached(sessionId)) return;
    const input = waitingOf(sessionId).find(sendable);
    if (!input) return;
    setWaiting(sessionId, waitingOf(sessionId).filter((item) => item !== input));
    void start(slot, input, { waited: true });
  }
  /** Releases what waits in a conversation, held or not. */
  function resume({ sessionId }) {
    const slot = slotFor(sessionId);
    if (slot) drain(slot);
  }
  /** Looks again at conversations another process was answering in. exists(sessionId): false once it was deleted. */
  function checkElsewhere(exists = () => true) {
    for (const [sessionId, slot] of [...blocked]) {
      if (!exists(sessionId) || sessionOf(slot) !== sessionId) setWaiting(sessionId, []);
      else if (!elsewhere(slot)) {
        blocked.delete(sessionId);
        drain(slot);
      }
    }
  }

  async function start(slot, input, { waited = false } = {}) {
    const sessionId = sessionOf(slot);
    taken.add(input.runId);
    // The agent is built with what this message was sent with, again if another change came in between.
    let builds = 0;
    const prepare = () => {
      if (sameEnvironment(slot.nextEnvironment, input.environment) || (builds += 1) > 3) return;
      void rebuild(slot, slot.stale?.selection ?? slot.selection, input.environment ?? null).catch(() => {});
    };
    prepare();
    // A new agent being built, or an import replacing the profile under every agent, finishes first.
    // The slot stays reserved for this conversation until the message starts.
    if (gate() || slot.rebuilding) {
      slot.waiting = true;
      if (gate()) emit("run.gated", sessionId, { runId: input.runId });
      while (slot.rebuilding || gate()) {
        await (slot.rebuilding ?? gate()).catch(() => {});
        prepare();
      }
      if (closed || sessionOf(slot) !== sessionId || slot.turn) {
        slot.waiting = false;
        // After a quit it stays saved, for the next launch.
        if (closed) return null;
        // A message that already waited in the queue goes back to its front; the client no longer holds it.
        if (waited) enqueue(slot, input, { first: true });
        else { drop(slot, input); emit("input.returned", sessionId, { input }); }
        return null;
      }
    }
    slot.waiting = false;
    if (!beforeStart(slot, input, { waited })) {
      drop(slot, input);
      return null;
    }
    return run(slot, input, { waited });
  }

  /** Runs one accepted message now. Everything it does is also sent as events. Never rejects: see error. */
  async function run(slot, input, { waited = false } = {}) {
    const sessionId = sessionOf(slot);
    const { runId, text, images, extras } = input;
    const settled = Promise.withResolvers();
    slot.usedAt = now();
    const approval = JSON.stringify(slot.application.pendingApproval?.() ?? null);
    slot.turn = { id: runId, input, settled: settled.promise };
    const live = slot.live = { id: runId, user: text, text: "", activity: [], ...(extras.libraryRef ? { libraryRef: extras.libraryRef } : {}) };
    let result = null;
    let error = null;
    let failed = false;
    let unsubscribe = () => {};
    let shared = null;
    const report = (type, data) => { emit(type, sessionId, { runId, ...data }); shared?.report(type, data); };
    try {
      if (move(slot, input, "starting") === false) throw coded("input_not_waiting", "This message was already sent or taken back.");
      emit("run.started", sessionId, { runId, input, slot, waited });
      shared = replies?.add({ runId, sessionId, live, owner: slots, cancel: () => cancel({ runId }) }) ?? null;
      if (!sameEnvironment(slot.environment, input.environment)) throw coded("model_unavailable", "Couldn't set up the model this message was sent with.");
      unsubscribe = slot.runtime.agent?.subscribe?.((event) => {
        if (event.type === "tool_execution_start") {
          const call = { call: event.toolCallId, tool: event.toolName, args: event.args ?? {}, state: "running" };
          live.activity.push(call);
          report("run.activity", call);
        }
        if (event.type === "tool_execution_end") {
          const state = event.isError ? "failed" : "done";
          const call = live.activity.find((entry) => entry.call === event.toolCallId);
          if (call) call.state = state;
          report("run.activity", { call: event.toolCallId, tool: event.toolName, state });
        }
      }) ?? (() => {});
      result = await slot.runtime.prompt(text, {
        ...extras,
        runId,
        ...(images.length ? { images } : {}),
        // The conversation keeps the words with each image's stand-in or description, so the saved
        // turn matches this live one by that text.
        onImagesReady: ({ text: kept }) => { live.user = kept; },
        onTextDelta: (delta) => { live.text += delta; report("run.text", { append: delta }); },
        onTextReplace: (replacement) => { live.text = replacement; report("run.text", { replace: replacement }); },
        onModelRetry: ({ attempt, maxRetries }) => emit("run.retry", sessionId, { runId, attempt, maxRetries }),
        onToolStart: (tool) => emit("run.tool", sessionId, { runId, stage: "start", tool }),
        onToolUpdate: (tool) => emit("run.tool", sessionId, { runId, stage: "update", tool }),
        onToolEnd: (tool) => emit("run.tool", sessionId, { runId, stage: "end", tool }),
        onConversationNamed: (named) => { if (!closed) emit("session.named", sessionId, { named }); },
      });
      failed = Boolean(result.refusal || result.connectionFailed);
    } catch (caught) {
      error = caught;
      failed = true;
    }
    try { unsubscribe(); } catch { /* The agent is gone. */ }
    // One that never reached the conversation is not sent again.
    try { drop(slot, input); } catch { /* A closing store; the next process finds it as it was left. */ }
    slot.turn = null;
    slot.live = null;
    slot.usedAt = now();
    emit("run.ended", sessionId, { runId, input, slot, live, result, error });
    const pending = slot.application.pendingApproval?.() ?? null;
    if (JSON.stringify(pending) !== approval) emit("approval.changed", sessionId, { approval: pending });
    shared?.end();
    settled.resolve();
    // A model or service change made while this ran applies now.
    if (slot.stale) await rebuild(slot, slot.stale.selection ?? null).catch(() => {});
    emit("run.settled", sessionId, { runId, slot });
    // A reply that ended, or that the listener stopped, lets the next waiting message go. After one that
    // failed the rest keep waiting, so a model out of reach does not fail them one by one; they go on
    // after the next reply that ends.
    if (!failed) drain(slot);
    // Keys sent with a message leave with its reply.
    if (slot.environment && !slot.turn && !slot.waiting && !closed) void rebuild(slot, slot.selection).catch(() => {});
    return { result, error };
  }

  /** What a client needs to draw a conversation. Events after seq bring it up to date. */
  function snapshot({ sessionId }) {
    const slot = slotFor(sessionId);
    return { sessionId, seq: sequenceOf(sessionId), live: slot?.live ? structuredClone(slot.live) : null,
      waiting: waitingOf(sessionId).map(({ runId, commandId, kind, text, images, missingImages, held }) => ({ runId, commandId, kind, text, held,
        images: images.length ? images.map(imageName) : missingImages, imagesLost: missingImages.length > 0 })),
      approval: slot?.application.pendingApproval?.() ?? null };
  }
  /** Follows one conversation, or every one without a sessionId. Returns how to stop, which leaves replies running. */
  function subscribe({ sessionId } = {}, listener) {
    const entry = { sessionId, listener };
    listeners.add(entry);
    // Messages wait while nobody follows their conversation. Those an earlier process left stay held.
    const slot = sessionId === undefined ? null : slotFor(sessionId);
    if (slot && waitingOf(sessionId).length && !waitingOf(sessionId).some((item) => item.held)) queueMicrotask(() => drain(slot));
    return () => { listeners.delete(entry); };
  }

  /** Forgets a deleted conversation's messages; the store deletes its own. */
  function forget(sessionId) {
    waitingBySession.delete(sessionId);
    blocked.delete(sessionId);
  }
  /** Stops accepting and starting. interrupt also stops replies; both wait for the ones running to be saved. */
  async function close({ mode = "drain" } = {}) {
    closed = true;
    const running = slots.filter((slot) => slot.turn);
    const settling = running.map((slot) => slot.turn.settled);
    if (mode === "interrupt") for (const slot of running) slot.runtime.abort?.({ unasked: true });
    await Promise.allSettled(settling);
  }

  return { slots, sessionOf, slotFor, freeSlot, leave, open, opening, allocate, settle, rebuild, select, restore, mustWait,
    submit, queue, send, cancel, withdraw, resume, next, putBack, finish, drain, start, run, waitingOf, blocked, busy, checkElsewhere, snapshot, subscribe, forget, close };
}
