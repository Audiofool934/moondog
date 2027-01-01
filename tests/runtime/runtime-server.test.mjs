import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { closeSync, fstatSync, openSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { openServerCore, prepareServer } from "../../app/server-core.mjs";
import { runTerminalClient } from "../../src/surfaces/cli/terminal-client.mjs";
import { createPiModels } from "../../src/runtime/pi/model-catalog.mjs";
import { supportedPiProviderIds } from "../../src/runtime/pi/provider-registry.mjs";
import { clientEnvironment, environmentFor, readClientEnvironment } from "../../src/runtime/server/client-environment.mjs";
import { RUN_VARIABLES, runsWithoutServer, secureDirectory, SERVER_PROTOCOL, serverPaths, usesServer } from "../../src/runtime/server/protocol.mjs";
import { askServer, connectToServer, createRuntimeClient, stopServer } from "../../src/runtime/server/runtime-client.mjs";
import { createRuntimeServer } from "../../src/runtime/server/runtime-server.mjs";
import { closeInheritedFiles, findMacApp, launchdJob, serverEnvironment, startServer } from "../../src/runtime/server/start-server.mjs";

const posix = { skip: process.platform === "win32", timeout: 20_000 };

async function until(check, message = "Timed out", timeout = 15_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > deadline) assert.fail(message);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}
async function directories(t) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-server-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const environment = { PATH: process.env.PATH, HOME: path.join(root, "home"), LANG: "en_US.UTF-8", MOONDOG_UPDATE_CHECK: "off",
    MOONDOG_STATE_HOME: path.join(root, "state"), MOONDOG_CONFIG_HOME: path.join(root, "config") };
  await mkdir(environment.MOONDOG_STATE_HOME, { mode: 0o700 });
  return { root, environment, paths: serverPaths(environment) };
}

// Rooms the test plays itself, on the real socket.
async function served(t, options = {}) {
  const { environment, paths } = await directories(t);
  const rooms = [];
  const server = createRuntimeServer({ paths, version: "0.0.0-test", runCommand: async ({ options: { command } }) => ({ output: `${command}\n`, exitCode: 0 }),
    windows: true, openRoom: async (params, { send, client }) => {
      const { promise: ended, resolve: end } = Promise.withResolvers();
      const room = { params, send, client, end, ended, received: [], left: 0, interrupted: 0,
        receive(message) { room.received.push(message); }, leave(restart) { room.left += 1; room.restart = restart; }, interrupt() { room.interrupted += 1; end(); } };
      rooms.push(room);
      return room;
    }, ...options });
  await server.listen();
  t.after(() => server.stop({ mode: "interrupt" }));
  const client = (settings = {}) => {
    const made = createRuntimeClient({ environment, version: "0.0.0-test", start: async () => assert.fail("a server is running"), ...settings });
    t.after(() => made.close());
    return made;
  };
  return { environment, paths, server, client, rooms };
}
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

test("a room and its client exchange messages in order, and closing the client leaves the room", posix, async (t) => {
  const { client, rooms } = await served(t);
  const heard = [];
  const room = await client().openRoom({ kind: "terminal", columns: 80 }, { onMessage: (message) => heard.push(message) });
  assert.deepEqual([rooms[0].params, rooms[0].client], [{ kind: "terminal", columns: 80 }, "terminal"]);
  for (let index = 0; index < 50; index += 1) { room.send({ index }); rooms[0].send({ back: index }); }
  await until(() => heard.length === 50 && rooms[0].received.length === 50);
  assert.deepEqual(heard.map(({ back }) => back), Array.from({ length: 50 }, (_, index) => index));
  assert.deepEqual(rooms[0].received.map(({ index }) => index), Array.from({ length: 50 }, (_, index) => index));
  room.close();
  await until(() => rooms[0].left === 1);
  assert.equal(rooms[0].interrupted, 0);
});

test("a room that fails says why, in the terminal and in the window", posix, async (t) => {
  const { environment, client, rooms } = await served(t);
  const terminal = { columns: 80, rows: 24, stop() {} };
  const quiet = Object.assign(new EventEmitter(), { setRawMode() {}, pause() {} });
  const ended = runTerminalClient({ client: client(), environment: {}, terminal, stdin: quiet, stdout: { write() {} }, signalTarget: new EventEmitter() });
  const core = openServerCore({ version: "0.0.0-test", environment, createClient: () => client({ client: "desktop" }),
    connectPage: async () => Object.assign(new EventEmitter(), { start() {}, postMessage() {}, close() {} }) });
  await until(() => rooms.length === 2);
  const exit = once(core, "exit");
  for (const room of rooms) room.send(room.client === "terminal" ? { type: "exit", error: "Fictional failure" } : { host: { type: "exit", error: "Fictional failure" } });
  await assert.rejects(ended, /Fictional failure/u);
  const [code, error] = await exit;
  assert.deepEqual([code, error.message], [1, "Fictional failure"]);
});

test("a client that stops reading is let go, and holds up nobody", posix, async (t) => {
  const { client, rooms, paths } = await served(t, { maxBacklog: 64 * 1024 });
  let heard = 0;
  await client().openRoom({ kind: "terminal" }, { onMessage: ({ data }) => { heard += data.length; } });
  const stuck = createConnection(paths.socket);
  t.after(() => stuck.destroy());
  stuck.on("error", () => {});
  await once(stuck, "connect");
  const say = (id, method, params) => stuck.write(`${JSON.stringify({ id, method, params })}\n`);
  say(1, "hello", { protocol: SERVER_PROTOCOL, version: "0", client: "terminal", state: paths.state, config: paths.config });
  say(2, "room.open", { kind: "terminal" });
  await until(() => rooms.length === 2);
  stuck.pause();
  const line = "a line of text that goes on ".repeat(400);
  const deadline = Date.now() + 10_000;
  for (let index = 1; index <= 200; index += 1) {
    for (const room of rooms) room.send({ data: line });
    while (heard < index * line.length && Date.now() < deadline) await new Promise((resolve) => { setImmediate(resolve); });
  }
  assert.equal(heard, 200 * line.length);
  await until(() => rooms[1].left === 1);
  assert.equal(rooms[0].left, 0);
});

test("a client sends its terminal, its settings and its keys, and nothing else of its environment", posix, () => {
  const mine = { PATH: "/bin", HOME: "/h", GITHUB_TOKEN: "fictional", TERM: "xterm", LANG: "ja_JP.UTF-8", MOONDOG_MOTION: "off", OPENAI_API_KEY: "fictional-key", MOONDOG_STATE_HOME: "/s" };
  const sent = clientEnvironment(mine);
  assert.deepEqual(sent, { TERM: "xterm", LANG: "ja_JP.UTF-8", MOONDOG_MOTION: "off", OPENAI_API_KEY: "fictional-key" });
  assert.deepEqual(readClientEnvironment(sent), sent);
  assert.throws(() => readClientEnvironment({ PATH: "/tmp" }), { code: "invalid_request" });
  assert.throws(() => readClientEnvironment({ MOONDOG_STATE_HOME: "/tmp" }), { code: "invalid_request" });
  assert.throws(() => readClientEnvironment({ TERM: 1 }), { code: "invalid_request" });
  // Another client's terminal and settings, which the server was started with, do not reach this one.
  assert.deepEqual(environmentFor({ TERM: "dumb" }, { PATH: "/bin", TERM: "xterm", COLUMNS: "80", MOONDOG_MOTION: "off", MOONDOG_STATE_HOME: "/s", LANG: "de" }),
    { PATH: "/bin", MOONDOG_STATE_HOME: "/s", TERM: "dumb" });
});

async function connectAs(environment) {
  const paths = serverPaths(environment);
  const connection = await connectToServer(paths);
  await connection.request("hello", { protocol: SERVER_PROTOCOL, version: "0", client: "terminal", state: paths.state, config: paths.config });
  return connection;
}

test("the server takes only requests it knows from a client that said hello, and names both versions to another protocol", posix, async (t) => {
  const { paths, environment, client } = await served(t);
  const connection = await connectToServer(paths);
  t.after(() => connection.close());
  await assert.rejects(connection.request("room.open", {}), { code: "hello_required" });
  await assert.rejects(connection.request("hello", { protocol: 99, version: "9.0.0" }), { code: "protocol_mismatch", protocol: SERVER_PROTOCOL, version: "0.0.0-test" });
  await assert.rejects(connection.request("hello", { protocol: SERVER_PROTOCOL, version: "0", state: paths.state, config: "/elsewhere" }), { code: "different_directories" });
  assert.equal((await connection.request("server.status")).protocol, SERVER_PROTOCOL, "any client can ask about any server");
  const known = await connectAs(environment);
  t.after(() => known.close());
  await assert.rejects(known.request("constructor", {}), { code: "unknown_method" });
  await known.request("room.open", {});
  await assert.rejects(known.request("room.open", {}), { code: "invalid_request" });
  const raw = createConnection(paths.socket);
  raw.write("not json\n");
  const [answer] = await once(raw, "data");
  assert.equal(JSON.parse(answer).error.code, "invalid_request");
  await once(raw, "close");
  assert.deepEqual(await client().command({ options: { command: "status" } }), { output: "status\n", exitCode: 0 }, "one broken client leaves the server up");
});

test("the server stays for a client or a room that still answers, and leaves when neither is left", posix, async (t) => {
  const { client, server, rooms } = await served(t, { idleMs: 60 });
  let left = false;
  void server.closed.then(() => { left = true; });
  const room = await client().openRoom({ kind: "terminal" }, { onMessage() {} });
  await pause(250);
  assert.equal(left, false, "a client is here");
  room.close();
  await pause(250);
  assert.equal(left, false, "a reply is running");
  rooms[0].end();
  await server.closed;
});

test("a stop that drains waits for the rooms, one that interrupts does not, and an idle server alone is released", posix, async (t) => {
  const { client, server, rooms, paths } = await served(t);
  assert.equal(await stopServer({ ...paths, socket: `${paths.socket}.none` }), "none");
  await client().openRoom({ kind: "terminal" }, { onMessage() {} });
  assert.equal(await stopServer(paths), "busy");
  let left = false;
  void server.closed.then(() => { left = true; });
  await askServer(paths, "server.stop", { restart: 5_000 });
  await until(async () => (await askServer(paths, "server.status")).stopping);
  assert.deepEqual([rooms[0].left, rooms[0].restart, left], [1, 5_000, false]);
  await askServer(paths, "server.stop", { now: true });
  await server.closed;
  assert.equal(rooms[0].interrupted, 1);
  const idle = await served(t);
  assert.equal(await stopServer(idle.paths), "stopped");
  await idle.server.closed;
});

test("the socket is private, and a long path moves to a private directory", posix, async (t) => {
  const { root, environment, paths } = await directories(t);
  assert.equal(paths.socket, path.join(paths.state, "server.sock"));
  const long = serverPaths({ ...environment, MOONDOG_STATE_HOME: path.join(root, "a".repeat(120)) });
  assert.ok(Buffer.byteLength(long.socket) <= 103 && long.socketDirectory === `/tmp/moondog-${process.getuid()}`);
  assert.notEqual(long.socket, serverPaths({ ...environment, MOONDOG_STATE_HOME: path.join(root, "a".repeat(120)), MOONDOG_CONFIG_HOME: path.join(root, "other") }).socket);
  await chmod(paths.state, 0o755);
  await assert.rejects(secureDirectory(paths.state), { code: "server_directory_unsafe" });
  await secureDirectory(paths.state, { create: true });
  await secureDirectory(paths.state);
});

test("the server never starts with a model, a key or a terminal, and a client uses it unless told not to", posix, async (t) => {
  const { environment } = await directories(t);
  assert.deepEqual([usesServer({}, "darwin"), usesServer({ MOONDOG_SERVER: "off" }, "darwin"), usesServer({ MOONDOG_SERVER: "0" }, "linux"), usesServer({ MOONDOG_SERVER: "1" }, "win32")],
    [true, false, false, false]);
  const sent = serverEnvironment({ state: "/s", config: "/c" }, { ...environment, OPENAI_API_KEY: "fictional", MOONDOG_MODEL: "m", MOONDOG_LYRICS: "off", TERM: "xterm" });
  assert.deepEqual([sent.OPENAI_API_KEY, sent.MOONDOG_MODEL, sent.TERM, sent.MOONDOG_LYRICS, sent.MOONDOG_STATE_HOME], [undefined, undefined, undefined, "off", "/s"]);
  // Every variable a provider asks for has to be one a client can send.
  const asked = new Set();
  const models = await createPiModels({ credentials: { read: async () => undefined, list: async () => [], modify: async () => undefined },
    authContext: { env: async (name) => { asked.add(name); }, fileExists: async () => false } });
  for (const id of supportedPiProviderIds) await models.checkAuth(id);
  assert.ok(asked.size > 5);
  assert.deepEqual([...asked].filter((name) => !RUN_VARIABLES.includes(name)), []);
});

test("on a Mac with the app, launchd runs the app's own server once, without keys", posix, async (t) => {
  const { root, environment, paths } = await directories(t);
  const applications = [path.join(root, "Applications")];
  const contents = path.join(applications[0], "Moondog.app", "Contents");
  assert.equal(await findMacApp({ applications }), null);
  await mkdir(path.join(contents, "MacOS"), { recursive: true });
  await writeFile(path.join(contents, "MacOS", "Moondog"), "");
  assert.deepEqual(await findMacApp({ applications }), { outdated: true }, "an app from before the server");
  const bundled = path.join(contents, "Resources/src/runtime/server/protocol.mjs");
  await mkdir(path.dirname(bundled), { recursive: true });
  await writeFile(bundled, await readFile(new URL("../../src/runtime/server/protocol.mjs", import.meta.url)));
  const app = await findMacApp({ applications });
  assert.equal(app.launcher, path.join(contents, "Resources/scripts/moondog.mjs"));

  const loaded = new Set();
  const asked = [];
  const launchd = { runs: 0, code: null };
  const run = async ([verb, target, file]) => {
    if (verb === "print") return `\tstate = not running\n\truns = ${launchd.runs}\n\tlast exit code = ${launchd.code ?? "(never exited)"}\n`;
    asked.push(verb);
    if (verb === "bootstrap") loaded.add(/<key>Label<\/key>\s*<string>([^<]+)/u.exec(await readFile(file, "utf8"))[1]);
    if (verb === "bootout" && !loaded.delete(target.split("/").at(-1))) throw new Error("not loaded");
    if (verb === "kickstart" && !loaded.has(target.split("/").at(-1))) throw new Error("not loaded");
  };
  const keyed = { ...environment, OPENAI_API_KEY: "fictional-key", MOONDOG_LASTFM_API_KEY: "fictional-key", MOONDOG_LYRICS: "a & b" };
  const start = () => startServer({ paths, environment: keyed, platform: "darwin", applications, run });
  assert.equal((await start()).by, "app");
  assert.deepEqual(asked.splice(0), ["bootout", "bootstrap", "kickstart"]);
  await start();
  assert.deepEqual(asked.splice(0), ["kickstart"], "the same job is only started, which leaves a running one alone");
  Object.assign(launchd, { runs: 1, code: 75 });
  const { exited } = await start();
  let code = null;
  void exited.then((found) => { code = found; });
  // Asking launchd keeps no process open, so this waits by itself.
  await new Promise((resolve) => { setTimeout(resolve, 600); });
  assert.equal(code, null, "how an earlier run ended says nothing about this one");
  launchd.runs = 2;
  for (let tries = 0; code === null && tries < 20; tries += 1) await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.equal(code, 75, "this one found the memory in use, which the client has to know");
  asked.length = 0;
  const job = await readFile(path.join(paths.state, "server.plist"), "utf8");
  assert.ok(!job.includes("fictional-key") && job.includes("a &amp; b") && job.includes(paths.config) && job.includes("ELECTRON_RUN_AS_NODE"));
  assert.ok(!/KeepAlive|RunAtLoad/u.test(job));
  assert.equal(job, launchdJob({ label: /<key>Label<\/key>\s*<string>([^<]+)/u.exec(job)[1], ...app, paths, environment: keyed }));
  // Over SSH there is no desktop login for launchd to put it in.
  const started = await startServer({ paths, environment, platform: "darwin", applications, run: async () => { throw new Error("Domain does not support specified action"); } });
  assert.equal(started.by, "node");
  await until(() => askServer(paths, "server.status").catch(() => null));
  assert.equal(await stopServer(paths, { now: true }), "stopped");
  await until(() => readFile(paths.owner).then(() => false, () => true));
});

test("a server that cannot start is given up soon, and the client can do without it", posix, async (t) => {
  const { environment, paths } = await directories(t);
  let started = 0;
  const client = createRuntimeClient({ environment, version: "0.4.0", start: async () => { started += 1; return { exited: Promise.resolve(1) }; } });
  t.after(() => client.close());
  const since = Date.now();
  await assert.rejects(client.openRoom({}, { onMessage() {} }), (error) => error.code === "server_unavailable" && runsWithoutServer(error));
  assert.deepEqual([started, Date.now() - since < 5_000], [3, true]);
  // Something else at the socket's place.
  await mkdir(path.join(paths.socket, "taken"), { recursive: true });
  await assert.rejects(client.openRoom({}, { onMessage() {} }), { code: "server_unavailable" });
});

test("a server whose files are gone lets its reply end, then leaves the clients to the next one", posix, async (t) => {
  const { environment, paths } = await directories(t);
  let gone = false;
  let running = 1;
  let busy = false;
  const make = () => createRuntimeServer({ paths, version: "0.4.0", runCommand: async () => ({}), outdated: () => gone, running: () => running, busy: () => busy,
    openRoom: async (_params, { send }) => {
      const { promise: ended, resolve } = Promise.withResolvers();
      return { ended, receive: send, interrupt: resolve, leave(restart) { send({ type: "exit", restart }); resolve(); } };
    } });
  const server = make();
  await server.listen();
  t.after(() => server.stop({ mode: "interrupt" }));
  const heard = [];
  let next = null;
  const client = () => { const made = createRuntimeClient({ environment, version: "0.4.0", start: async () => {
    next ??= make();
    gone = false;
    await next.listen();
    return { exited: new Promise(() => {}) };
  } }); t.after(() => made.close()); return made; };
  t.after(() => next?.stop({ mode: "interrupt" }));
  await client().openRoom({}, { onMessage: (message) => heard.push(message) });
  gone = true;
  await client().openRoom({}, { onMessage() {} });
  assert.equal(next, null, "a reply is running, so it still takes clients");
  running = 0;
  busy = true;
  await client().openRoom({}, { onMessage() {} });
  assert.equal(next, null, "music plays or a profile is built, which a new client must not cut off");
  busy = false;
  await client().openRoom({}, { onMessage() {} });
  assert.ok(next, "the last one is in another server");
  assert.deepEqual(heard, [{ type: "exit", restart: 0 }]);
});

test("a server whose socket is cleaned away makes another, and one whose memory was replaced ends", posix, async (t) => {
  let displaced = false;
  const { client, rooms, paths, server } = await served(t, { socketWatchMs: 50, displaced: () => displaced });
  const heard = [];
  await client().openRoom({}, { onMessage: (message) => heard.push(message) });
  await rm(paths.socket);
  await client({ start: async () => ({ exited: Promise.resolve(76) }) }).openRoom({}, { onMessage() {} });
  rooms[0].send("still here");
  await until(() => heard.length === 1, "the first client keeps its connection");
  displaced = true;
  await until(() => rooms.every(({ left }) => left === 1));
  assert.equal(rooms[0].restart, 0, "the clients open again on the files that are there now");
  for (const { end } of rooms) end();
  await server.closed;
});

test("a client waits for a server that is finishing its replies, says so, and does not wait for ever", posix, async (t) => {
  const { client, rooms, paths, server } = await served(t);
  await client().openRoom({}, { onMessage() {} });
  await askServer(paths, "server.stop");
  const waits = [];
  let next = null;
  const opened = client({ endingLimit: 1_500, onWaiting: (why) => waits.push(why), start: async () => {
    next ??= createRuntimeServer({ paths, version: "0.0.0-test", runCommand: async () => ({}), openRoom: async () => ({ ended: Promise.resolve(), receive() {}, leave() {}, interrupt() {} }) });
    await next.listen();
    return { exited: new Promise(() => {}) };
  } }).openRoom({}, { onMessage() {} });
  await until(() => waits.length === 1);
  assert.deepEqual([waits, rooms[0].interrupted], [["ending"], 0]);
  await server.closed;
  assert.equal(rooms[0].interrupted, 1, "a reply whose model never answers is stopped in the end");
  (await opened).close();
  await next.stop();
});

test("a server in the middle of one long step, such as saving a large import, is waited for", posix, async (t) => {
  const { root, environment, paths } = await directories(t);
  const file = path.join(root, "moondog.mjs");
  await writeFile(file, `import { writeFileSync } from "node:fs";
import { createRuntimeServer } from ${JSON.stringify(new URL("../../src/runtime/server/runtime-server.mjs", import.meta.url).href)};
const paths = ${JSON.stringify(paths)};
await createRuntimeServer({ paths, version: "0.0.0-test", runCommand: async () => ({}), openRoom: async () => ({ ended: Promise.resolve(), receive() {}, leave() {}, interrupt() {} }) }).listen();
writeFileSync(paths.owner, String(process.pid));
console.log("ready");
setTimeout(() => { for (const until = Date.now() + 3_500; Date.now() < until;); }, 50);
`);
  const busy = spawn(process.execPath, [file, "serve"], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => busy.kill("SIGKILL"));
  await once(busy.stdout, "data");
  await pause(100);
  const client = createRuntimeClient({ environment, version: "0.0.0-test", silentMs: 1_800, start: async () => assert.fail("the busy one is kept") });
  t.after(() => client.close());
  await client.openRoom({}, { onMessage() {} });
  assert.deepEqual([busy.exitCode, busy.signalCode], [null, null]);
});

test("the window says why it waits, also when the wait began before there was a page, and on a first launch", posix, async (t) => {
  const { environment, paths, rooms, client } = await served(t);
  await client().openRoom({}, { onMessage() {} });
  await askServer(paths, "server.stop");
  const start = async () => ({ exited: new Promise(() => {}) });
  const opened = (options) => {
    const shown = { page: [], ready: null };
    const core = openServerCore({ version: "0.0.0-test", environment, ...options, connectPage: () => new Promise((resolve) => {
      shown.ready = () => resolve(Object.assign(new EventEmitter(), { start() {}, postMessage: (message) => shown.page.push(message), close() {} }));
    }) });
    t.after(() => core.kill());
    return shown;
  };
  const early = opened({ client: prepareServer({ version: "0.0.0-test", environment, start }) });
  // A first launch waits for the login shell, so nothing was prepared.
  const first = opened({ createClient: (options) => createRuntimeClient({ ...options, start }) });
  for (const shown of [early, first]) {
    shown.ready();
    await until(() => shown.page.length === 1);
    assert.deepEqual(shown.page, [{ type: "notice", code: "server_ending" }]);
  }
  rooms[0].end();
});

test("a server that stopped answering is ended and replaced, and another program is left alone", posix, async (t) => {
  const { root, environment, paths } = await directories(t);
  const mute = async (name) => {
    const file = path.join(root, name);
    await writeFile(file, `require("node:net").createServer(() => {}).listen(${JSON.stringify(paths.socket)}, () => console.log("ready"));`);
    const child = spawn(process.execPath, ["--input-type=commonjs", "-e", `require(${JSON.stringify(file)})`, file, "serve"], { stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => child.kill("SIGKILL"));
    await once(child.stdout, "data");
    await writeFile(paths.owner, String(child.pid));
    return child;
  };
  const other = await mute("other.cjs");
  const waiting = { environment, version: "0.0.0-test", silentMs: 300 };
  const refused = createRuntimeClient({ ...waiting, start: async () => assert.fail("nothing is started") });
  t.after(() => refused.close());
  await assert.rejects(refused.openRoom({}, { onMessage() {} }), { code: "server_unavailable", message: /could not be stopped/u });
  assert.equal(await stopServer(paths, { now: true, silentMs: 300 }), "busy");
  assert.equal(other.exitCode ?? other.signalCode, null);
  other.kill("SIGKILL");
  await once(other, "exit");
  await rm(paths.socket, { force: true });
  const hung = await mute("moondog.mjs");
  let next = null;
  const client = createRuntimeClient({ ...waiting, start: async () => {
    next = createRuntimeServer({ paths, version: "0.0.0-test", runCommand: async () => ({}), openRoom: async () => ({ ended: Promise.resolve(), receive() {}, leave() {}, interrupt() {} }) });
    await next.listen();
    return { exited: new Promise(() => {}) };
  } });
  t.after(() => { client.close(); return next?.stop({ mode: "interrupt" }); });
  await client.openRoom({}, { onMessage() {} });
  assert.equal(hung.signalCode, "SIGKILL");
});

test("a server closes what it inherited from Electron, and nothing else", { skip: process.platform !== "linux" }, async (t) => {
  const { paths } = await directories(t);
  await mkdir(paths.state, { recursive: true });
  const file = path.join(paths.state, "window");
  await writeFile(file, "");
  const [passed, other] = [openSync(file), openSync(file)];
  t.after(() => closeSync(other));
  const environment = { MOONDOG_INHERITED_FILES: JSON.stringify([[passed, file], [other, "socket:[1]"], [9_999, file]]) };
  closeInheritedFiles(environment);
  assert.throws(() => fstatSync(passed), { code: "EBADF" });
  assert.ok(fstatSync(other).isFile());
  assert.deepEqual(environment, {});
});

test("a room that fails after its client has gone ends no other room, and errors without end do end the server", posix, async (t) => {
  const { environment, paths } = await directories(t);
  const at = (file) => JSON.stringify(new URL(`../../src/runtime/server/${file}`, import.meta.url).href);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { containErrors, createRuntimeServer } from ${at("runtime-server.mjs")};
    import { serverPaths } from ${at("protocol.mjs")};
    const server = createRuntimeServer({ paths: serverPaths(process.env), version: "0.4.0", runCommand: async () => ({}),
      openRoom: async (params, { send }) => {
        const { promise: ended, resolve } = Promise.withResolvers();
        return { ended, interrupt: resolve, leave() { resolve(); setTimeout(() => { throw new Error("late timer"); }, 20); setTimeout(async () => { throw new Error("late answer"); }, 20); },
          receive(message) { if (message === "flood") setInterval(() => { throw new Error("again"); }, 1); send(message); } };
      } });
    await server.listen();
    containErrors();
    process.stdout.write("ready");
  `], { env: environment, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  let log = "";
  child.stderr.on("data", (chunk) => { log += chunk; });
  await once(child.stdout, "data");
  const heard = [];
  const client = () => { const made = createRuntimeClient({ environment, version: "0.4.0", start: async () => assert.fail("the server is there") }); t.after(() => made.close()); return made; };
  const staying = await client().openRoom({}, { onMessage: (message) => heard.push(message) });
  (await client().openRoom({}, { onMessage() {} })).close();
  await until(() => log.match(/A stray error in the Moondog server: Error\n {4}at /gu)?.length === 2);
  assert.doesNotMatch(log, /late timer|late answer/u, "a message can quote the listener");
  staying.send("still here");
  await until(() => heard.includes("still here"));
  assert.equal(child.exitCode, null);
  staying.send("flood");
  assert.deepEqual(await once(child, "exit"), [1, null]);
});

test("a client replaces an older server and leaves a newer one alone", posix, async (t) => {
  const { environment, paths } = await directories(t);
  const fake = async (protocol) => {
    const asked = [];
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        for (const line of String(chunk).split("\n").filter(Boolean)) {
          const { id, method, params } = JSON.parse(line);
          asked.push([method, params]);
          const answer = method === "hello" ? { error: { code: "protocol_mismatch", message: "", protocol, version: "0.1.0" } } : { result: { running: 1 } };
          socket.write(`${JSON.stringify({ id, ...answer })}\n`);
          if (method === "server.stop") { socket.end(); server.close(); }
        }
      });
    });
    await new Promise((resolve) => { server.listen(paths.socket, resolve); });
    t.after(() => server.close());
    return { asked, server };
  };
  const newer = await fake(SERVER_PROTOCOL + 1);
  const make = (options) => { const made = createRuntimeClient({ environment, version: "0.4.0", startTimeout: 400, ...options }); t.after(() => made.close()); return made; };
  await assert.rejects(make({ start: async () => assert.fail("a server is running") }).openRoom({}, { onMessage() {} }), { code: "client_outdated", message: /0\.1\.0.*0\.4\.0.*moondog update/u });
  await new Promise((resolve) => { newer.server.close(resolve); });
  const older = await fake(SERVER_PROTOCOL - 1);
  let started = 0;
  await assert.rejects(make({ onOlderServer: async ({ running }) => { assert.equal(running, 1); return "stop"; },
    start: async () => { started += 1; return { exited: new Promise(() => {}) }; } }).openRoom({}, { onMessage() {} }), { code: "server_unavailable" });
  assert.deepEqual(older.asked.find(([method]) => method === "server.stop")[1], { now: true, restart: 5_000 });
  assert.equal(started, 1);
});

test("a phone shares a server of any version that knows phones, and leaves one that doesn't alone", posix, async (t) => {
  const { client, rooms } = await served(t);
  const open = (phone) => phone.openRoom({ kind: "phone", environment: {} }, { onMessage() {} });
  const room = await open(client({ client: "phone", version: "9.9.9" }));
  assert.deepEqual([rooms.length, rooms[0].client], [1, "phone"]);
  room.close();
  const older = await served(t, { windows: false });
  await assert.rejects(open(older.client({ client: "phone" })), { code: "phones_unsupported" });
  assert.deepEqual(await askServer(older.paths, "server.status").then(({ stopping }) => stopping), false);
});
