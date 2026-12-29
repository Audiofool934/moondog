// A client of the local server. It starts the server when there is none and opens one room on it. When the
// connection is lost it says so, and the next room it opens starts another server if it has to.
import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";

import { coded, elapsed, MEMORY_IN_USE_EXIT, readMessages, secureDirectory, SERVER_OWNS_EXIT, SERVER_PROTOCOL, serverPaths, writeMessage } from "./protocol.mjs";
import { endSilentServer, startServer, watchForWork } from "./start-server.mjs";

// How long the clients of a replaced server leave starting the next one to the client that replaced it.
const HANDOVER_MS = 5_000;
// How long to look for a server that has the memory after all, when several start at once and refuse each other.
const REFUSED_MS = 1_500;
// One that ends with an error this often is not going to start.
const START_ATTEMPTS = 3;
// A server that neither answers nor does any work for this long has stopped.
const SILENT_MS = 15_000;
// A server that ends once its replies have. The listener hears why nothing opens, and past the limit the
// replies are stopped and saved, because one whose model never answers would keep Moondog closed.
const ENDING_NOTICE_MS = 1_000;
const SILENT_NOTICE_MS = 3_000;
const ENDING_LIMIT_MS = 60_000;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// Nothing answers at the socket: no server, or one that has just ended.
const ABSENT = new Set(["ENOENT", "ECONNRESET", "EPIPE", "connection_lost", "server_stopping", "server_replaced", "server_silent"]);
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
    // within: how long the server may be silent without doing any work.
    request: (method, params = {}, { within = null } = {}) => new Promise((resolve, reject) => {
      if (lost) return reject(coded("connection_lost", "The connection to the Moondog server was lost."));
      const id = ++next;
      // Looked at three times, which also keeps a computer that wakes up from taking the time asleep for silence.
      const idleFor = within && watchForWork(paths);
      const look = async () => {
        const idle = await idleFor();
        if (!pending.has(id)) return;
        if (idle < 2) { late = setTimeout(look, within / 3); return; }
        pending.delete(id);
        reject(coded("server_silent", "The Moondog server does not answer."));
        lose();
      };
      let late = within && setTimeout(look, within / 3);
      const settled = (settle) => (value) => { clearTimeout(late); settle(value); };
      pending.set(id, { resolve: settled(resolve), reject: settled(reject) });
      writeMessage(socket, { id, method, params });
    }),
    send: (message) => { if (!lost) writeMessage(socket, { room: message }); },
    close: () => socket.end(),
    get lost() { return lost; },
  };
}

/**
 * client: "terminal", "desktop" or "phone". version: this client's own. onOlderServer({ version, running }): asked
 * when a server that has to make way still answers; "stop" ends its replies, anything else waits for them.
 * onWaiting(why): what this client waits for: "ending", a server that ends after its replies, or "silent", one
 * that has not answered yet.
 * onRefused(): a Moondog without a server has the memory. Unless a server turns up after all, memory_in_use follows.
 */
export function createRuntimeClient({ environment = process.env, client = "terminal", version, start = startServer, startTimeout = 10_000,
  onOlderServer = async () => "wait", onWaiting = () => {}, onRefused = () => {}, silentMs = SILENT_MS, endingLimit = ENDING_LIMIT_MS } = {}) {
  const paths = serverPaths(environment);
  const links = new Set();
  let closed = false;

  async function outlast(link) {
    const since = elapsed();
    let told = false;
    let hurried = false;
    while (!link.lost && !closed) {
      await wait(50);
      if (!told && elapsed() - since > ENDING_NOTICE_MS) { told = true; onWaiting("ending"); }
      if (!hurried && elapsed() - since > endingLimit) { hurried = true; link.request("server.stop", { now: true }).catch(() => {}); }
    }
  }
  // An older server makes way for this client's own. A newer one stays, and this client has to be updated.
  async function replace(link, { version: theirs }) {
    const { running } = await link.request("server.status");
    const now = running > 0 && await onOlderServer({ version: theirs, running }) === "stop";
    await link.request("server.stop", { now, restart: HANDOVER_MS });
    await outlast(link);
    throw coded("server_replaced", "The older Moondog server has stopped.");
  }
  const withoutPhones = ({ version: theirs }) => coded("phones_unsupported", `Moondog ${theirs} on this computer can't share with the iPhone yet. Update it, or close it while you use the iPhone.`);
  async function greet(handlers) {
    const link = await connectToServer(paths, handlers);
    try {
      let server;
      const quiet = setTimeout(() => onWaiting("silent"), SILENT_NOTICE_MS);
      try { server = await link.request("hello", { protocol: SERVER_PROTOCOL, version, client, state: paths.state, config: paths.config }, { within: silentMs }); }
      catch (error) {
        clearTimeout(quiet);
        if (error.code === "server_silent" && !await endSilentServer(paths)) throw coded("server_unavailable", "The Moondog server does not answer, and it could not be stopped.");
        if (error.code !== "protocol_mismatch") throw error;
        if (!(error.protocol < SERVER_PROTOCOL)) {
          throw coded("client_outdated", `Moondog ${error.version} is already running, and this is Moondog ${version}. Update this one with moondog update, or close the other.`);
        }
        if (client === "phone") throw withoutPhones(error);
        await replace(link, error);
      } finally { clearTimeout(quiet); }
      // The window and the server it draws are one version: what passes between them is not a protocol.
      if (client === "desktop" && (!server.windows || server.version !== version)) await replace(link, server);
      // The phone's app has a version of its own, so any server that knows phones will do. It never makes another way for itself.
      if (client === "phone" && !server.phones) throw withoutPhones(server);
      links.add(link);
      return link;
    } catch (error) {
      link.close();
      throw error;
    }
  }
  // startAfter: leaves starting a server to someone else for this long.
  async function connect(handlers = {}, startAfter = 0) {
    const patience = elapsed() + startAfter;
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
        if (["server_replaced", "server_silent"].includes(error.code)) deadline = elapsed() + startTimeout;
      }
      if (elapsed() > deadline) {
        throw refused ? coded("memory_in_use", "Another Moondog is open with this state directory. Close it and try again.")
          : coded("server_unavailable", `The Moondog server did not start. ${failure ? `${failure.message.split("\n")[0]} ` : ""}Its log is ${paths.log}.`);
      }
      if (!starting && elapsed() < patience) { await wait(200); continue; }
      if (!starting) {
        const mine = starting = { ended: false };
        try {
          const { exited } = await start({ paths, environment });
          // One that lost the race to another client's server ends at once. Look for that server, then try again.
          void exited.then((code) => {
            mine.ended = true;
            if (code && ![MEMORY_IN_USE_EXIT, SERVER_OWNS_EXIT].includes(code) && ++failures === START_ATTEMPTS) deadline = 0;
            if (code === SERVER_OWNS_EXIT && refused) { refused = false; deadline = elapsed() + startTimeout; }
            if (code !== MEMORY_IN_USE_EXIT || refused) return;
            refused = true;
            onRefused();
            deadline = Math.min(deadline, elapsed() + REFUSED_MS);
          });
        } catch (error) { failure = error; mine.ended = true; if (++failures === START_ATTEMPTS) deadline = 0; }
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
            // A server that was already on its way out.
            if (error.code === "server_stopping") await outlast(link);
            release(link);
            if (!["connection_lost", "server_stopping"].includes(error.code)) throw error;
            await wait(100);
          }
        }
      } finally { if (first) release(first); }
    },
    /** Runs a one-shot command in the server. Null when none is running, unless start is true. */
    async command(params, { start: mayStart = false } = {}) {
      for (;;) {
        let link;
        try { link = mayStart ? await connect() : await greet({}); }
        catch (error) { if (!mayStart && absent(error)) return null; throw error; }
        try { return await link.request("command.run", params); }
        catch (error) {
          if (error.code !== "server_stopping") throw error;
          await outlast(link);
        } finally { release(link); }
      }
    },
    close() { closed = true; for (const link of [...links]) release(link); },
  };
}

/** Asks a running server something every version answers. Null when none is running. */
export async function askServer(paths, method, params = {}) {
  let link;
  try { link = await connectToServer(paths); }
  catch (error) { if (absent(error)) return null; throw error; }
  try { return await link.request(method, params, { within: SILENT_MS }); } finally { link.close(); }
}

/**
 * Stops a running server and waits for it to be gone. "none": there was none. "busy": it has a client or a
 * reply, and now is false; it is left alone. restart: the milliseconds its other clients leave for the next
 * server to start before they start one; without it they close.
 */
export async function stopServer(paths, { now = false, restart, silentMs = SILENT_MS } = {}) {
  let link;
  try { link = await connectToServer(paths); }
  catch (error) { if (absent(error)) return "none"; throw error; }
  try {
    if (!now) {
      const { clients, busy } = await link.request("server.status", {}, { within: silentMs });
      if (clients > 0 || busy) return "busy";
    }
    await link.request("server.stop", { now, restart }, { within: silentMs });
    while (!link.lost) await wait(50);
    return "stopped";
  } catch (error) {
    if (error.code !== "server_silent") throw error;
    // Nobody can use it, whatever it was doing.
    return await endSilentServer(paths) ? "stopped" : "busy";
  } finally { link.close(); }
}
