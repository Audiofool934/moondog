// A client of the local server. It starts the server when there is none, comes back when the connection
// is lost, opens its conversations again, and sends once more what was never answered.
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { createConnection } from "node:net";

import { coded, MEMORY_IN_USE_EXIT, readMessages, runEnvironment, secureDirectory, SERVER_PROTOCOL, serverPaths, writeMessage } from "./protocol.mjs";
import { startServer } from "./start-server.mjs";

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// Nothing answers at the socket: no server, or one that has just ended.
const ABSENT = new Set(["ENOENT", "ECONNREFUSED", "ECONNRESET", "EPIPE", "connection_lost", "server_stopping", "server_replaced"]);
// Sending these twice does no more than sending them once.
const REPEATABLE = new Set(["session.open", "session.submit", "session.resume", "session.close", "run.cancel", "server.status"]);

/** One connection. request() rejects with the server's code, or connection_lost. */
export async function connectToServer(paths, { onEvent = () => {}, onLost = () => {} } = {}) {
  await secureDirectory(paths.socketDirectory);
  const socket = createConnection(paths.socket);
  await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  const pending = new Map();
  let next = 0;
  let lost = false;
  const lose = () => {
    if (lost) return;
    lost = true;
    socket.destroy();
    for (const { reject } of pending.values()) reject(coded("connection_lost", "The connection to the Moondog server was lost."));
    pending.clear();
    onLost();
  };
  socket.on("error", lose);
  socket.on("close", lose);
  readMessages(socket, { onError: lose, maximum: Infinity, onMessage: (message) => {
    if (message.event) return onEvent(message);
    const waiting = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) {
      const { code, message: words, ...details } = message.error;
      waiting?.reject(coded(code, words, details));
    } else waiting?.resolve(message.result);
  } });
  return {
    request: (method, params = {}) => new Promise((resolve, reject) => {
      if (lost) return reject(coded("connection_lost", "The connection to the Moondog server was lost."));
      const id = ++next;
      pending.set(id, { resolve, reject });
      writeMessage(socket, { id, method, params });
    }),
    close: () => socket.end(),
    get lost() { return lost; },
  };
}

/**
 * client: "terminal" or "desktop". version, locale: this client's own.
 * onOlderServer({ version, running }): asked when an older server still answers; "stop" ends its replies,
 * anything else waits for them.
 * Emits "event" with { event, sessionId, seq, data }, "opened" with a snapshot after a reconnect, and
 * "error" when the server can't be reached again.
 */
export function createRuntimeClient({ environment = process.env, client = "terminal", version, locale = null, start = startServer,
  startTimeout = 10_000, onOlderServer = async () => "wait" } = {}) {
  const paths = serverPaths(environment);
  const events = new EventEmitter();
  const following = new Set();
  let connection = null;
  let connecting = null;
  let closed = false;

  const lostBy = (mine) => () => {
    if (connection !== mine.current) return;
    connection = null;
    if (!closed && following.size) void reopen();
  };
  async function reopen() {
    try {
      await connected();
    } catch (error) {
      if (!closed && events.listenerCount("error")) events.emit("error", error);
    }
  }
  async function follow(link, sessionId) {
    const snapshot = await link.request("session.open", { sessionId });
    events.emit("opened", snapshot);
  }
  async function greet() {
    const mine = { current: null };
    const link = await connectToServer(paths, { onLost: lostBy(mine), onEvent: (message) => {
      if (message.event === "session.resync") return void follow(link, message.sessionId).catch(() => {});
      events.emit("event", message);
    } });
    try {
      const server = await link.request("hello", { protocol: SERVER_PROTOCOL, version, client, locale, state: paths.state, config: paths.config });
      return { link, mine, server };
    } catch (error) {
      try { if (error.code === "protocol_mismatch") await replace(link, error); }
      finally { link.close(); }
      throw error;
    }
  }
  // An older server makes way for this client's own. A newer one stays, and this client has to be updated.
  async function replace(link, { protocol, version: theirs }) {
    if (!(protocol < SERVER_PROTOCOL)) {
      throw coded("client_outdated", `Moondog ${theirs} is already running, and this is Moondog ${version}. Update this one with moondog update, or close the other.`);
    }
    const { running } = await link.request("server.status");
    const now = running > 0 && await onOlderServer({ version: theirs, running }) === "stop";
    await link.request("server.stop", { now });
    await new Promise((resolve) => { const look = setInterval(() => { if (link.lost) { clearInterval(look); resolve(); } }, 50); });
    throw coded("server_replaced", "The older Moondog server has stopped.");
  }
  async function establish() {
    let deadline = Date.now() + startTimeout;
    let starting = null;
    let refused = false;
    let failure = null;
    for (;;) {
      if (closed) throw coded("client_closed", "This client has closed.");
      try {
        const { link, mine, server } = await greet();
        // What was open is open again before anything unanswered is sent.
        for (const id of [...following]) {
          await follow(link, id).catch((error) => { if (error.code !== "session_not_found") throw error; following.delete(id); });
        }
        if (link.lost) continue;
        mine.current = link;
        connection = link;
        return { connection: link, server };
      } catch (error) {
        if (!ABSENT.has(error.code)) throw error;
        // Waiting for an older server to finish its replies is not part of starting one.
        if (error.code === "server_replaced") deadline = Date.now() + startTimeout;
      }
      if (Date.now() > deadline) {
        throw refused ? coded("memory_in_use", "Another Moondog is open with this state directory. Close it and try again.")
          : coded("server_unavailable", `The Moondog server did not start. ${failure ? `${failure.message.split("\n")[0]} ` : ""}Its log is ${paths.log}.`);
      }
      if (!starting) {
        const mine = starting = { ended: false };
        try {
          const { exited } = await start({ paths, environment });
          // One that lost the race to another client's server ends at once. Look for that server, then try again.
          void exited.then((code) => { mine.ended = true; refused = code === MEMORY_IN_USE_EXIT; });
        } catch (error) { failure = error; mine.ended = true; }
      } else if (starting.ended) starting = null;
      await wait(50 + Math.random() * 100);
    }
  }
  const connected = () => (connection ? Promise.resolve({ connection }) : connecting ??= establish().finally(() => { connecting = null; }));

  async function request(method, params) {
    for (;;) {
      const { connection: link } = await connected();
      try { return await link.request(method, params); }
      catch (error) {
        const gone = error.code === "connection_lost" || error.code === "server_stopping";
        if (!gone || closed || !REPEATABLE.has(method)) throw error;
        if (error.code === "server_stopping") await wait(100);
      }
    }
  }
  const keys = runEnvironment(environment);
  return {
    on: (name, listener) => { events.on(name, listener); return () => events.off(name, listener); },
    connect: async () => (await connected()).server ?? null,
    /** The conversation last open, the one with this ID, or with fresh a new one. Its events follow. */
    open: async ({ sessionId = null, fresh = false } = {}) => {
      const snapshot = await request("session.open", { sessionId, fresh });
      following.add(snapshot.sessionId);
      return snapshot;
    },
    submit: ({ sessionId, input, commandId = randomUUID() }) => request("session.submit", { sessionId, commandId, input, ...(keys ? { environment: keys } : {}) }),
    resume: (sessionId) => request("session.resume", { sessionId }),
    leave: (sessionId) => { following.delete(sessionId); return request("session.close", { sessionId }); },
    cancel: (runId) => request("run.cancel", { runId }),
    withdraw: async (runId) => (await request("run.withdraw", { runId })).input,
    status: () => request("server.status", {}),
    stop: ({ now = false } = {}) => request("server.stop", { now }),
    close() { closed = true; connection?.close(); connection = null; },
  };
}
