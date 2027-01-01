// Serves this process's rooms and shared commands to local clients. A client draws one room and may leave
// at any time: a reply under way goes on. What a room does is decided elsewhere (room-host.mjs); this file
// only carries it.
import { chmod, lstat, rm } from "node:fs/promises";
import { createServer } from "node:net";

import { coded, readMessages, secureDirectory, SERVER_PROTOCOL, writeMessage } from "./protocol.mjs";
import { errorForLog, noteProblem } from "../../core/recent-problems.mjs";

export const IDLE_EXIT_MS = 60_000;
// A client this far behind has stopped reading. It is let go, and opens its room again when it is back.
export const MAX_BACKLOG_BYTES = 64 * 1024 * 1024;
const HELLO_MS = 10_000;
// How often the server looks whether its socket is still there. A client gives up after twice this time.
const SOCKET_WATCH_MS = 4_000;
// This many stray errors in this time are no longer one room's mistake.
const RUNAWAY_ERRORS = 50;
const RUNAWAY_MS = 10_000;

/**
 * Keeps the server going when something in it fails and nobody waits for it, such as an answer that comes
 * after its room has closed. Every room is in this process, so ending it would end them all. The log gets
 * where it happened, in no words that could be the listener's. If they keep coming, the process ends, and the clients open their rooms in the next one.
 */
export function containErrors({ output = process.stderr, exit = () => process.exit(1), target = process } = {}) {
  let recent = [];
  const contain = (error) => {
    noteProblem("server", error);
    const now = Date.now();
    output.write(`${new Date(now).toISOString()} A stray error in the Moondog server: ${errorForLog(error)}\n`);
    recent = [...recent.filter((at) => now - at < RUNAWAY_MS), now];
    if (recent.length >= RUNAWAY_ERRORS) exit();
  };
  target.on("uncaughtException", contain);
  target.on("unhandledRejection", contain);
  // Node would write a warning out whole.
  target.removeAllListeners("warning");
  target.on("warning", (warning) => output.write(`${new Date().toISOString()} A warning in the Moondog server: ${errorForLog(warning)}\n`));
}

/**
 * openRoom(params, { send, client }) returns { receive(message), leave(), interrupt(), ended }: ended settles
 * once its last reply is saved. runCommand(params) returns a one-shot command's answer. busy(): whether
 * anything else would be lost if the process ended. paths: from serverPaths. settings: the names of the
 * settings the server started with, for its status. windows: whether this server can draw the desktop's room.
 * outdated(): whether the files this server runs from are gone or replaced. displaced(): whether the memory
 * it has open is no longer the one in the state directory. onInterrupt(): a stop that does not wait has begun.
 */
export function createRuntimeServer({ openRoom, runCommand, busy = () => false, running = () => 0, paths, version, settings = [], windows = false, outdated = () => false, displaced = () => false, onInterrupt = () => {},
  onListen = async () => {}, onClose = async () => {}, idleMs = IDLE_EXIT_MS, socketWatchMs = SOCKET_WATCH_MS, maxBacklog = MAX_BACKLOG_BYTES }) {
  const clients = new Set();
  const sockets = new Set();
  const rooms = new Set();
  let working = 0;
  const { promise: closed, resolve: finished } = Promise.withResolvers();
  let idleTimer = null;
  let stopping = null;
  const occupied = () => rooms.size > 0 || working > 0 || busy();

  // Without its files a server can't load what it has not needed yet, and macOS takes back its permission to
  // read Music. Once nothing runs that this would cut off, it leaves the clients to the next one.
  function makeWay() {
    if (!outdated() || running() > 0 || working > 0 || busy()) return false;
    void stop({ restart: 0 });
    return true;
  }
  function watchIdle() {
    clearTimeout(idleTimer);
    if (!stopping && makeWay()) return;
    if (clients.size || stopping) return;
    // A room whose client left stays until its reply ends, and gets another turn of the clock.
    idleTimer = setTimeout(() => { if (occupied()) watchIdle(); else void stop(); }, idleMs);
  }

  const methods = {
    "room.open": async (client, params) => {
      if (client.room) throw coded("invalid_request", "This connection already has a room.");
      const send = (message) => {
        if (client.gone) return;
        if (client.socket.writableLength > maxBacklog) return void client.socket.destroy();
        writeMessage(client.socket, { room: message });
      };
      // Messages that arrive while it opens wait for it.
      const early = [];
      client.room = { receive: (message) => early.push(message) };
      let room;
      try { room = await openRoom(params, { send, client: client.kind }); }
      catch (error) { client.room = null; throw error; }
      client.room = room;
      rooms.add(room);
      void Promise.resolve(room.ended).catch((error) => process.emitWarning(error)).finally(() => { rooms.delete(room); watchIdle(); });
      if (client.gone || stopping) room.leave();
      return { result: {}, after: () => { for (const message of early) room.receive(message); } };
    },
    "command.run": async (_client, params) => {
      working += 1;
      try { return { result: await runCommand(params) }; } finally { working -= 1; }
    },
  };
  // These, hello and the framing stay the same in every protocol version, so any client can replace any server.
  const always = {
    "server.status": async () => ({ result: { protocol: SERVER_PROTOCOL, version, pid: process.pid, clients: clients.size, rooms: rooms.size,
      running: running(), busy: occupied(), stopping: Boolean(stopping), windows, settings } }),
    // restart: the clients open their rooms again in the server that comes next, and start it themselves after this many milliseconds.
    "server.stop": async (_client, { now = false, restart = null }) => ({ result: { stopping: true },
      after: () => void stop({ mode: now === true ? "interrupt" : "drain", restart: Number.isFinite(restart) ? restart : null }) }),
  };
  function hello(client, { protocol, version: theirs, client: kind, state, config }) {
    if (protocol !== SERVER_PROTOCOL) {
      throw coded("protocol_mismatch", `This Moondog server is version ${version}, and the client is version ${String(theirs)}.`, { protocol: SERVER_PROTOCOL, version });
    }
    if (state !== paths.state || config !== paths.config) throw coded("different_directories", "A Moondog server with another config directory is using this state directory.");
    if (makeWay()) throw coded("server_stopping", "The Moondog server is stopping.");
    client.kind = ["desktop", "phone"].includes(kind) ? kind : "terminal";
    client.greeted = true;
    clearTimeout(client.helloTimer);
    clients.add(client);
    clearTimeout(idleTimer);
    // A server from before the iPhone app says nothing of phones.
    return { protocol: SERVER_PROTOCOL, version, pid: process.pid, windows, phones: windows };
  }

  async function handle(client, { id, method, params }) {
    try {
      const values = params ?? {};
      if (method === "hello") return writeMessage(client.socket, { id, result: hello(client, values) });
      const run = Object.hasOwn(always, method) ? always[method] : client.greeted && Object.hasOwn(methods, method) ? methods[method] : null;
      if (!run) throw client.greeted ? coded("unknown_method", "This Moondog server does not know that request.") : coded("hello_required", "Say hello first.");
      if (stopping && !Object.hasOwn(always, method)) throw coded("server_stopping", "The Moondog server is stopping.");
      const { result, after } = await run(client, values);
      if (!client.gone) writeMessage(client.socket, { id, result });
      after?.();
    } catch (error) {
      if (client.gone) return;
      const { code, message, protocol, version: ours } = error;
      writeMessage(client.socket, { id, error: { code: typeof code === "string" ? code : error instanceof TypeError ? "invalid_request" : "server_error", message, ...(protocol ? { protocol, version: ours } : {}) } });
    }
  }
  const accept = (socket) => {
    const client = { socket, kind: null, room: null, greeted: false, gone: false };
    sockets.add(socket);
    client.helloTimer = setTimeout(() => socket.destroy(), HELLO_MS);
    readMessages(socket, {
      onMessage: (message) => {
        if (Object.hasOwn(message, "room")) {
          // A room answers for its own mistakes; one here must not end the others'.
          try { client.room?.receive(message.room); } catch (error) { process.emitWarning(error); }
        } else void handle(client, message);
      },
      onError: ({ code, message }) => { writeMessage(socket, { id: null, error: { code, message } }); socket.destroySoon(); },
    });
    socket.on("error", () => {});
    socket.once("close", () => {
      clearTimeout(client.helloTimer);
      client.gone = true;
      sockets.delete(socket);
      client.room?.leave?.();
      if (clients.delete(client)) watchIdle();
    });
  };
  let server = null;
  let socketId = null;
  let socketTimer = null;
  const socketNow = () => lstat(paths.socket).then(({ ino }) => ino, () => null);

  /** The caller owns the state directory, so a socket already there was left by a server that ended. */
  async function listen() {
    await secureDirectory(paths.socketDirectory, { create: true });
    await rm(paths.socket, { force: true });
    server = createServer(accept);
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(paths.socket, resolve); });
    await chmod(paths.socket, 0o600);
    socketId = await socketNow();
    await onListen();
    watchSocket();
    watchIdle();
  }
  // A socket that was cleaned away, such as from /tmp, would leave a server that nobody reaches and that
  // keeps the memory from everyone else.
  function watchSocket() {
    clearTimeout(socketTimer);
    if (stopping) return;
    socketTimer = setTimeout(async () => {
      if (stopping) return;
      // The listener's files were removed or put back from a copy. What this server writes no longer counts.
      if (displaced()) return void stop({ restart: 0 });
      if (await socketNow() === socketId || stopping) return watchSocket();
      // Connections it already has stay open.
      server.close();
      await listen().catch((error) => { process.emitWarning(error); watchSocket(); });
    }, socketWatchMs);
    socketTimer.unref();
  }
  /** drain lets the running replies end; interrupt stops and saves them. A later interrupt hurries a drain. */
  function stop({ mode = "drain", restart = null } = {}) {
    if (mode === "interrupt") onInterrupt();
    if (stopping && mode === "interrupt") for (const room of rooms) room.interrupt();
    stopping ??= (async () => {
      clearTimeout(idleTimer);
      clearTimeout(socketTimer);
      try {
        const ending = [...rooms].map((room) => { if (mode === "interrupt") room.interrupt(restart); else room.leave(restart); return room.ended; });
        await Promise.allSettled(ending);
      } finally {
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
