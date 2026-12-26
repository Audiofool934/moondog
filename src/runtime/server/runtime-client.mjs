// A client of the local server. It starts the server when there is none and opens one room on it. When the
// connection is lost it says so, and the next room it opens starts another server if it has to.
import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";

import { coded, MEMORY_IN_USE_EXIT, readMessages, secureDirectory, SERVER_OWNS_EXIT, SERVER_PROTOCOL, serverPaths, writeMessage } from "./protocol.mjs";
import { startServer } from "./start-server.mjs";

// How long the clients of a replaced server leave starting the next one to the client that replaced it.
const HANDOVER_MS = 5_000;
// How long to look for a server that has the memory after all, when several start at once and refuse each other.
const REFUSED_MS = 1_500;
// One that ends with an error this often is not going to start.
const START_ATTEMPTS = 3;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// Nothing answers at the socket: no server, or one that has just ended.
const ABSENT = new Set(["ENOENT", "ECONNRESET", "EPIPE", "connection_lost", "server_stopping", "server_replaced"]);
// Failing to connect has a different code on each system when something else is at the socket's place.
const absent = (error) => error.syscall === "connect" || ABSENT.has(error.code);

/** One connection. request() rejects with the server's code, or connection_lost. */
export async function connectToServer(paths, { onRoom = () => {}, onLost = () => {} } = {}) {
  await lstat(paths.socket);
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
    if (Object.hasOwn(message, "room")) return onRoom(message.room);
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
    send: (message) => { if (!lost) writeMessage(socket, { room: message }); },
    close: () => socket.end(),
    get lost() { return lost; },
  };
}

/**
 * client: "terminal" or "desktop". version: this client's own. onOlderServer({ version, running }): asked
 * when a server that has to make way still answers; "stop" ends its replies, anything else waits for them.
 * onRefused(): a Moondog without a server has the memory. Unless a server turns up after all, memory_in_use follows.
 */
export function createRuntimeClient({ environment = process.env, client = "terminal", version, start = startServer, startTimeout = 10_000,
  onOlderServer = async () => "wait", onRefused = () => {} } = {}) {
  const paths = serverPaths(environment);
  const links = new Set();
  let closed = false;

  // An older server makes way for this client's own. A newer one stays, and this client has to be updated.
  async function replace(link, { version: theirs }) {
    const { running } = await link.request("server.status");
    const now = running > 0 && await onOlderServer({ version: theirs, running }) === "stop";
    await link.request("server.stop", { now, restart: HANDOVER_MS });
    while (!link.lost) await wait(50);
    throw coded("server_replaced", "The older Moondog server has stopped.");
  }
  async function greet(handlers) {
    const link = await connectToServer(paths, handlers);
    try {
      let server;
      try { server = await link.request("hello", { protocol: SERVER_PROTOCOL, version, client, state: paths.state, config: paths.config }); }
      catch (error) {
        if (error.code !== "protocol_mismatch") throw error;
        if (!(error.protocol < SERVER_PROTOCOL)) {
          throw coded("client_outdated", `Moondog ${error.version} is already running, and this is Moondog ${version}. Update this one with moondog update, or close the other.`);
        }
        await replace(link, error);
      }
      // The window and the server it draws are one version: what passes between them is not a protocol.
      if (client === "desktop" && (!server.windows || server.version !== version)) await replace(link, server);
      links.add(link);
      return link;
    } catch (error) {
      link.close();
      throw error;
    }
  }
  // startAfter: leaves starting a server to someone else for this long.
  async function connect(handlers = {}, startAfter = 0) {
    const patience = Date.now() + startAfter;
    let deadline = patience + startTimeout;
    let starting = null;
    let refused = false;
    let failures = 0;
    let failure = null;
    for (;;) {
      if (closed) throw coded("client_closed", "This client has closed.");
      try { return await greet(handlers); }
      catch (error) {
        if (!absent(error)) throw error;
        // Waiting for an older server to finish its replies is not part of starting one.
        if (error.code === "server_replaced") deadline = Date.now() + startTimeout;
      }
      if (Date.now() > deadline) {
        throw refused ? coded("memory_in_use", "Another Moondog is open with this state directory. Close it and try again.")
          : coded("server_unavailable", `The Moondog server did not start. ${failure ? `${failure.message.split("\n")[0]} ` : ""}Its log is ${paths.log}.`);
      }
      if (!starting && Date.now() < patience) { await wait(200); continue; }
      if (!starting) {
        const mine = starting = { ended: false };
        try {
          const { exited } = await start({ paths, environment });
          // One that lost the race to another client's server ends at once. Look for that server, then try again.
          void exited.then((code) => {
            mine.ended = true;
            if (code && ![MEMORY_IN_USE_EXIT, SERVER_OWNS_EXIT].includes(code) && ++failures === START_ATTEMPTS) deadline = 0;
            if (code === SERVER_OWNS_EXIT && refused) { refused = false; deadline = Date.now() + startTimeout; }
            if (code !== MEMORY_IN_USE_EXIT || refused) return;
            refused = true;
            onRefused();
            deadline = Math.min(deadline, Date.now() + REFUSED_MS);
          });
        } catch (error) { failure = error; mine.ended = true; }
      } else if (starting.ended) starting = null;
      await wait(50 + Math.random() * 100);
    }
  }
  const release = (link) => { links.delete(link); link.close(); };

  // A connection made before there is a room to open.
  let early = null;

  return {
    /** Connects, starting a server if there is none, so that the first room opens sooner. Its failure is that room's. */
    prepare() {
      early ??= connect();
      early.catch(() => {});
    },
    /** Opens this client's room. onLost: the server went away; what was saved is there when it opens again. */
    async openRoom(params, { onMessage, onLost = () => {}, startAfter = 0 }) {
      // Held until the room is there, so that the server sees a client all along.
      const held = early;
      early = null;
      const first = await held;
      try {
        for (;;) {
          let open = false;
          // An attempt that never got as far as this one's room can also lose its connection.
          const link = await connect({ onRoom: onMessage, onLost: () => { if (open) onLost(); } }, startAfter);
          try {
            await link.request("room.open", params);
            open = true;
            if (link.lost) queueMicrotask(onLost);
            return { send: link.send, close: () => { open = false; release(link); } };
          } catch (error) {
            release(link);
            // A server that was already on its way out.
            if (!["connection_lost", "server_stopping"].includes(error.code)) throw error;
            await wait(100);
          }
        }
      } finally { if (first) release(first); }
    },
    /** Runs a one-shot command in the server. Null when none is running, unless start is true. */
    async command(params, { start: mayStart = false } = {}) {
      let link;
      try { link = mayStart ? await connect() : await greet({}); }
      catch (error) { if (!mayStart && absent(error)) return null; throw error; }
      try { return await link.request("command.run", params); } finally { release(link); }
    },
    close() { closed = true; for (const link of [...links]) release(link); },
  };
}

/** Asks a running server something every version answers. Null when none is running. */
export async function askServer(paths, method, params = {}) {
  let link;
  try { link = await connectToServer(paths); }
  catch (error) { if (absent(error)) return null; throw error; }
  try { return await link.request(method, params); } finally { link.close(); }
}

/**
 * Stops a running server and waits for it to be gone. "none": there was none. "busy": it has a client or a
 * reply, and now is false; it is left alone. restart: the milliseconds its other clients leave for the next
 * server to start before they start one; without it they close.
 */
export async function stopServer(paths, { now = false, restart } = {}) {
  let link;
  try { link = await connectToServer(paths); }
  catch (error) { if (absent(error)) return "none"; throw error; }
  try {
    if (!now) {
      const { clients, busy } = await link.request("server.status");
      if (clients > 0 || busy) return "busy";
    }
    await link.request("server.stop", { now, restart });
    while (!link.lost) await wait(50);
    return "stopped";
  } finally { link.close(); }
}
