// Serves one listener runtime to local clients. A client follows a conversation, sends to it, and may
// leave at any time: what it started goes on. The runtime decides everything about replies and messages;
// this file only carries them.
import { chmod, rm } from "node:fs/promises";
import { createServer } from "node:net";

import { normalizeLocale } from "../../i18n/index.mjs";
import { coded, readMessages, RUN_VARIABLES, secureDirectory, SERVER_PROTOCOL, writeMessage } from "./protocol.mjs";

export const IDLE_EXIT_MS = 60_000;
// A client this far behind hears nothing more until it catches up, and then opens its conversations again.
export const MAX_BACKLOG_BYTES = 1024 * 1024;
const HELLO_MS = 10_000;
const ENTRIES = 200;

const outcomeOf = ({ result, error }) => {
  if (error || result?.refusal || result?.connectionFailed) return "failed";
  return result?.status === "aborted" ? "cancelled" : "completed";
};
// Only what is named here leaves the process. An input also holds the keys it was sent with.
const EVENTS = {
  "run.started": ({ runId, input }) => ({ runId, commandId: input.commandId, text: input.text, ...(input.extras.libraryRef ? { libraryRef: input.extras.libraryRef } : {}) }),
  "run.text": ({ runId, append, replace }) => ({ runId, ...(replace === undefined ? { append } : { replace }) }),
  "run.activity": ({ runId, call, tool, args, state }) => ({ runId, call, tool, ...(args ? { args } : {}), state }),
  "run.retry": ({ runId, attempt, maxRetries }) => ({ runId, attempt, maxRetries }),
  "run.ended": ({ runId, live, result, error }) => {
    const problem = error ?? result?.refusal;
    return { runId, outcome: outcomeOf({ result, error }), text: result?.text ?? live.text,
      ...(problem ? { error: { code: typeof problem.code === "string" ? problem.code : null, message: String(problem.message ?? "") } }
        : result?.connectionFailed ? { error: { code: "model_connection_failed", message: "" } } : {}) };
  },
  "input.returned": ({ input }) => ({ runId: input.runId, commandId: input.commandId, text: input.text }),
  "session.named": ({ named }) => ({ title: named.title }),
  "approval.changed": ({ approval }) => ({ approval }),
  "approval.expired": () => ({}),
};

const text = (value, name) => {
  if (typeof value !== "string" || !value || value.length > 2048) throw coded("invalid_request", `${name} is missing or invalid.`);
  return value;
};
function inputOf({ text: words = "", images = [], libraryRef, albumCandidates, previousAlbums, profileSeed } = {}) {
  if (typeof words !== "string" || !Array.isArray(images)) throw coded("invalid_request", "A message needs text or images.");
  const extras = { libraryRef, albumCandidates, previousAlbums, profileSeed };
  return { text: words, images: images.map(({ data, mimeType, name }) => ({ data, mimeType, name })),
    extras: Object.fromEntries(Object.entries(extras).filter(([, value]) => value !== undefined && value !== null)) };
}
function environmentOf(sent) {
  if (sent === undefined || sent === null) return null;
  const entries = Object.entries(sent);
  if (entries.some(([name, value]) => !RUN_VARIABLES.includes(name) || typeof value !== "string")) throw coded("invalid_request", "This message carries a setting the server does not take.");
  return entries.length ? Object.fromEntries(entries) : null;
}

/**
 * runtime: from createListenerRuntime. paths: from serverPaths. onClose: ends what the runtime uses.
 * settings: the names of the settings the server started with, for its status.
 */
export function createRuntimeServer({ runtime, paths, version, settings = [], onClose = async () => {}, idleMs = IDLE_EXIT_MS, maxBacklog = MAX_BACKLOG_BYTES }) {
  const clients = new Set();
  const sockets = new Set();
  const { promise: closed, resolve: finished } = Promise.withResolvers();
  let idleTimer = null;
  let stopping = null;

  function watchIdle() {
    clearTimeout(idleTimer);
    if (clients.size || stopping) return;
    // What still runs or waits for a yes gets another turn of the clock.
    idleTimer = setTimeout(() => { if (runtime.busy()) watchIdle(); else void stop(); }, idleMs);
  }
  function unfollow(client, sessionId) {
    client.following.get(sessionId)?.();
    client.following.delete(sessionId);
  }
  function deliver(client, sessionId, { type, seq, ...event }) {
    const data = type === "inputs.changed" ? { waiting: runtime.snapshot({ sessionId }).waiting } : EVENTS[type]?.(event);
    if (!data || client.behind) return;
    if (client.socket.writableLength <= maxBacklog) return void writeMessage(client.socket, { event: type, sessionId, seq, data });
    client.behind = true;
    const missed = [...client.following.keys()];
    for (const id of missed) unfollow(client, id);
    client.socket.once("drain", () => {
      client.behind = false;
      for (const id of missed) if (!client.following.has(id)) writeMessage(client.socket, { event: "session.resync", sessionId: id, data: {} });
    });
  }

  // Another client may take the place a conversation had, so each use opens it again.
  async function place(sessionId) {
    if (sessionId && !runtime.slots[0].application.memoryStore?.sessionExists(sessionId)) throw coded("session_not_found", "This conversation no longer exists.");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const slot = await runtime.open(sessionId);
      if (!slot) throw coded("too_many_running", "Four replies are running. Wait for one to finish.");
      if (!sessionId || runtime.sessionOf(slot) === sessionId) {
        runtime.restore(slot);
        return slot;
      }
    }
    throw coded("too_many_running", "This conversation could not be opened. Try again.");
  }
  const stateOf = (sessionId, runId) => {
    if (runtime.slotFor(sessionId)?.turn?.id === runId) return "running";
    const waiting = runtime.waitingOf(sessionId).find((item) => item.runId === runId);
    return waiting ? (waiting.held ? "held" : "queued") : null;
  };

  const methods = {
    "session.open": async (client, { sessionId = null, fresh = false }) => {
      if (sessionId !== null) text(sessionId, "sessionId");
      const slot = await place(fresh ? null : sessionId ?? runtime.slots[0].application.activeConversationId() ?? runtime.sessionOf(runtime.slots[0]));
      const session = runtime.sessionOf(slot);
      unfollow(client, session);
      const entries = slot.application.conversationEntries({ limit: ENTRIES }).filter((entry) => entry.outcome !== "running")
        .map((entry) => ({ runId: entry.entry_id, user: entry.user_text, text: entry.assistant_text, outcome: entry.outcome === "aborted" ? "cancelled" : entry.outcome }));
      // Nothing can happen in the conversation between this answer and the first event after it.
      return { result: { ...runtime.snapshot({ sessionId: session }), entries },
        after: () => { if (!client.gone) client.following.set(session, runtime.subscribe({ sessionId: session }, (event) => deliver(client, session, event))); } };
    },
    "session.submit": async (client, { sessionId, commandId, input, environment }) => {
      text(sessionId, "sessionId");
      text(commandId, "commandId");
      const message = inputOf(input);
      const keys = environmentOf(environment);
      await place(sessionId);
      if (stopping) throw coded("server_stopping", "The Moondog server is stopping.");
      const sent = runtime.submit({ sessionId, commandId, ...message, environment: keys, context: client.locale ? { locale: client.locale } : null });
      return { result: { runId: sent.runId, state: stateOf(sessionId, sent.runId) ?? (sent.state === "running" ? "running" : "ended") } };
    },
    "session.resume": async (_client, { sessionId }) => {
      await place(text(sessionId, "sessionId"));
      runtime.resume({ sessionId });
      return { result: {} };
    },
    "session.close": async (client, { sessionId }) => {
      unfollow(client, text(sessionId, "sessionId"));
      return { result: {} };
    },
    "run.cancel": async (_client, { runId }) => ({ result: runtime.cancel({ runId: text(runId, "runId") }) }),
    "run.withdraw": async (_client, { runId }) => {
      const input = runtime.withdraw({ runId: text(runId, "runId") });
      return { result: { input: input && { commandId: input.commandId, text: input.text, images: input.images, imagesLost: input.missingImages.length > 0, ...input.extras } } };
    },
  };
  // These, hello and the framing stay the same in every protocol version, so any client can replace any server.
  const always = {
    "server.status": async () => ({ result: { protocol: SERVER_PROTOCOL, version, pid: process.pid, clients: clients.size,
      running: runtime.slots.filter((slot) => slot.turn).length, busy: runtime.busy(), stopping: Boolean(stopping), settings } }),
    "server.stop": async (_client, { now = false }) => ({ result: { stopping: true }, after: () => void stop({ mode: now === true ? "interrupt" : "drain" }) }),
  };
  function hello(client, { protocol, version: theirs, locale, state, config }) {
    if (protocol !== SERVER_PROTOCOL) {
      throw coded("protocol_mismatch", `This Moondog server is version ${version}, and the client is version ${String(theirs)}.`, { protocol: SERVER_PROTOCOL, version });
    }
    if (state !== paths.state || config !== paths.config) throw coded("different_directories", "A Moondog server with another config directory is using this state directory.");
    client.locale = normalizeLocale(locale) ?? null;
    client.greeted = true;
    clearTimeout(client.helloTimer);
    clients.add(client);
    clearTimeout(idleTimer);
    return { protocol: SERVER_PROTOCOL, version, pid: process.pid };
  }

  async function handle(client, { id, method, params }) {
    try {
      const values = params ?? {};
      if (method === "hello") return writeMessage(client.socket, { id, result: hello(client, values) });
      const run = Object.hasOwn(always, method) ? always[method] : client.greeted && Object.hasOwn(methods, method) ? methods[method] : null;
      if (!run) throw client.greeted ? coded("unknown_method", "This Moondog server does not know that request.") : coded("hello_required", "Say hello first.");
      if (stopping && !Object.hasOwn(always, method) && !method.startsWith("run.")) throw coded("server_stopping", "The Moondog server is stopping.");
      const { result, after } = await run(client, values);
      if (!client.gone) writeMessage(client.socket, { id, result });
      after?.();
    } catch (error) {
      if (client.gone) return;
      const { code, message, protocol, version: ours } = error;
      writeMessage(client.socket, { id, error: { code: typeof code === "string" ? code : error instanceof TypeError ? "invalid_request" : "server_error", message, ...(protocol ? { protocol, version: ours } : {}) } });
    }
  }
  const server = createServer((socket) => {
    const client = { socket, following: new Map(), locale: null, greeted: false, behind: false, gone: false, queue: Promise.resolve() };
    sockets.add(socket);
    client.helloTimer = setTimeout(() => socket.destroy(), HELLO_MS);
    readMessages(socket, {
      onMessage: (message) => {
        // Messages go in the order they were sent. Stopping one never waits for them.
        if (message.method?.startsWith?.("session.")) client.queue = client.queue.then(() => handle(client, message));
        else void handle(client, message);
      },
      onError: ({ code, message }) => { writeMessage(socket, { id: null, error: { code, message } }); socket.destroySoon(); },
    });
    socket.on("error", () => {});
    socket.once("close", () => {
      clearTimeout(client.helloTimer);
      client.gone = true;
      sockets.delete(socket);
      for (const id of [...client.following.keys()]) unfollow(client, id);
      if (clients.delete(client)) watchIdle();
    });
  });

  /** The caller owns the state directory, so a socket already there was left by a server that ended. */
  async function listen() {
    await secureDirectory(paths.socketDirectory, { create: true });
    await rm(paths.socket, { force: true });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(paths.socket, resolve); });
    await chmod(paths.socket, 0o600);
    watchIdle();
  }
  /** drain lets the running replies end; interrupt stops and saves them. A later interrupt hurries a drain. */
  function stop({ mode = "drain" } = {}) {
    if (stopping && mode === "interrupt") void runtime.close({ mode });
    stopping ??= (async () => {
      clearTimeout(idleTimer);
      try { await runtime.close({ mode }); }
      finally {
        // Closing also removes the socket file, before anyone else can own the directory.
        const ended = new Promise((resolve) => { server.close(resolve); });
        for (const socket of sockets) socket.destroySoon();
        const late = setTimeout(() => { for (const socket of sockets) socket.destroy(); }, 1_000);
        await ended;
        clearTimeout(late);
        try { await onClose(); } finally { finished(); }
      }
    })();
    return closed;
  }
  return { listen, stop, closed };
}
