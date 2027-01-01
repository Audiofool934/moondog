// The window's room in the server that the terminal shares. For main.mjs it stands where the core process
// does (core-process.mjs): the same messages reach it, and it ends with the same exit event.
import { EventEmitter } from "node:events";

import { clientEnvironment } from "../src/runtime/server/client-environment.mjs";
import { coded, serverPaths } from "../src/runtime/server/protocol.mjs";
import { createRuntimeClient, stopServer } from "../src/runtime/server/runtime-client.mjs";

// A server that keeps ending is not started for ever.
const RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;
// The time an update takes to replace the app. Terminals wait this long for the new one's server.
const UPDATE_MS = 45_000;

// The window's client, or the iPhone's (kind "phone", mobile/host/start.mjs). whileWaiting(tell): who hears why the server is slow.
function windowClient({ createClient = createRuntimeClient, kind = "desktop", ...options }) {
  let why = null;
  let tell = null;
  const client = createClient({ ...options, client: kind, onWaiting: (reason) => { why = reason; tell?.(reason); } });
  return Object.assign(client, { whileWaiting(next) { tell = next; if (!next) why = null; else if (why) next(why); } });
}

/** A client whose server starts at once, before there is a window to draw. */
export function prepareServer(options) {
  const client = windowClient(options);
  client.prepare();
  return client;
}

/**
 * version: this app's. environment: what the core process would get. connectPage(): gives the page a new port
 * and resolves with this side of it; it loads the page again for every server after the first, because the
 * page's state belongs to the room it was drawn from. client: from prepareServer, to use the server it started.
 */
export function openServerCore({ version, environment, connectPage, createClient, kind = "desktop", client = windowClient({ environment, version, createClient, kind }) }) {
  const core = new EventEmitter();
  let room = null;
  let ended = false;
  const waiting = [];
  function end(code, error) {
    if (ended) return;
    ended = true;
    client.close();
    core.emit("exit", code, error);
  }
  async function run() {
    let resume = null;
    let startAfter = 0;
    const starts = [];
    for (let again = false; !ended; again = true) {
      const port = await connectPage({ again });
      if (ended) return;
      const { promise, resolve } = Promise.withResolvers();
      let mine = null;
      const early = [];
      port.on("message", ({ data }) => { if (mine) mine.send({ port: data }); else early.push(data); });
      port.start();
      // The page is there already, and says why it stays empty.
      client.whileWaiting((why) => port.postMessage({ type: "notice", code: `server_${why}` }));
      mine = await client.openRoom({ kind, environment: clientEnvironment(environment), resume }, {
        startAfter,
        onLost: () => resolve({}),
        onMessage: (message) => {
          if (message.port) port.postMessage(message.port);
          else if (message.type === "session") resume = message.id;
          else if (message.host?.type === "exit") resolve(message.host);
          else if (message.host) core.emit("message", message.host);
        },
      });
      client.whileWaiting(null);
      for (const data of early.splice(0)) mine.send({ port: data });
      room = mine;
      for (const message of waiting.splice(0)) mine.send({ host: message });
      const last = await promise;
      room = null;
      port.close();
      mine.close();
      if (ended) return;
      // The server was stopped by hand, or the room itself ended.
      if (last.error) throw new Error(last.error);
      if (last.type === "exit" && last.restart === undefined) return end(0);
      startAfter = last.restart ?? 0;
      starts.push(Date.now());
      if (starts.filter((at) => Date.now() - at < RESTART_WINDOW_MS).length > RESTARTS) throw coded("server_unavailable", `The Moondog server keeps stopping. Its log is ${serverPaths(environment).log}.`);
    }
  }
  void run().catch((error) => end(1, error));
  return Object.assign(core, {
    postMessage(message) {
      // A reply under way goes on in the server, so quitting only lets go of the room.
      if (message.type === "quit") return void setImmediate(() => end(0));
      if (room) room.send({ host: message }); else if (message.type !== "focus") waiting.push(message);
    },
    kill() { end(0); return true; },
  });
}

/** Before an update replaces the app. The server runs from the files that go, and terminals wait for the new one. */
export const stopServerForUpdate = (environment) => stopServer(serverPaths(environment), { now: true, restart: UPDATE_MS });
