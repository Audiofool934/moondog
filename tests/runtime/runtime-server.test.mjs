import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPiModels } from "../../src/runtime/pi/model-catalog.mjs";
import { supportedPiProviderIds } from "../../src/runtime/pi/provider-registry.mjs";
import { saveEndpoint } from "../../src/runtime/pi/custom-endpoints.mjs";
import { writePiRuntimeSelection } from "../../src/runtime/pi/runtime-settings.mjs";
import { openLocalMemoryStore } from "../../src/memory/local-memory-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createListenerRuntime } from "../../src/runtime/listener-runtime.mjs";
import { assertIsolated, RUN_VARIABLES, secureDirectory, SERVER_PROTOCOL, serverPaths } from "../../src/runtime/server/protocol.mjs";
import { connectToServer, createRuntimeClient } from "../../src/runtime/server/runtime-client.mjs";
import { createRuntimeServer } from "../../src/runtime/server/runtime-server.mjs";
import { findMacApp, launchdJob, serverEnvironment, startServer } from "../../src/runtime/server/start-server.mjs";

const posix = { skip: process.platform === "win32", timeout: 20_000 };
const launcher = fileURLToPath(new URL("../../scripts/moondog.mjs", import.meta.url));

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
  // A server that runs in the directory has to end before it goes.
  const ending = [];
  t.after(async () => { for (const end of ending) await end(); await rm(root, { recursive: true, force: true, maxRetries: 5 }); });
  const environment = { PATH: process.env.PATH, HOME: path.join(root, "home"), LANG: "en_US.UTF-8", MOONDOG_UPDATE_CHECK: "off",
    MOONDOG_STATE_HOME: path.join(root, "state"), MOONDOG_CONFIG_HOME: path.join(root, "config") };
  await mkdir(environment.MOONDOG_STATE_HOME, { mode: 0o700 });
  return { root, environment, paths: serverPaths(environment), ending };
}

// An agent whose replies the test writes, on the real store and the real runtime, served in this process.
async function served(t, { protocolOptions = {}, runtimeOptions = {} } = {}) {
  const { environment, paths } = await directories(t);
  const store = await openLocalMemoryStore({ databasePath: path.join(paths.state, "memory.sqlite"), exclusive: true });
  const calls = [];
  const built = [];
  const agentFor = (application, sent = null) => {
    let current = null;
    return { publicStatus: () => ({ state: "configured" }), reset() {}, restoreSession() {},
      abort() { current?.end("aborted"); },
      prompt(text, callbacks) {
        application.beginConversationEntry(text, callbacks.libraryRef, text, callbacks.runId);
        let shown = "";
        const { promise, resolve } = Promise.withResolvers();
        current = { text, application, environment: sent, locale: application.locale, callbacks,
          say(delta) { shown += delta; callbacks.onTextDelta(delta); },
          end(status = "completed") { application.finishConversationEntry({ status, text: shown.slice(0, 1000) }); resolve({ status, text: shown.slice(0, 1000) }); } };
        calls.push(current);
        return promise;
      } };
  };
  const build = () => { const application = new MoondogApplication({ memoryStore: store, ownsServices: false }); return { application, runtime: agentFor(application) }; };
  const main = build();
  const runtime = createListenerRuntime({ application: main.application, agent: main.runtime, ...runtimeOptions,
    rebuildAgent: async (_selection, application = main.application, sent = null) => { built.push(sent); return agentFor(application, sent); },
    beforeStart: (slot, { context }) => { if (context?.locale) slot.application.locale = context.locale; return true; },
    openConversation: async ({ sessionId }) => {
      const opened = build();
      if (sessionId) opened.application.resumeSession(sessionId); else opened.application.startNewSession("test");
      return opened;
    } });
  const server = createRuntimeServer({ runtime, paths, version: "0.0.0-test", onClose: async () => store.close(), ...protocolOptions });
  await server.listen();
  t.after(() => server.stop({ mode: "interrupt" }));
  const client = (options = {}) => {
    const made = createRuntimeClient({ environment, version: "0.0.0-test", start: async () => assert.fail("a server is running"), ...options });
    const events = [];
    made.on("event", (event) => events.push(event));
    t.after(() => made.close());
    return Object.assign(made, { events });
  };
  return { environment, paths, runtime, server, client, calls, built, store };
}
const said = (events) => events.filter(({ event }) => event === "run.text").map(({ data }) => data.append).join("");

test("two clients share a reply: one sends it and leaves, the other sees all of it and cancels", posix, async (t) => {
  const { client, calls } = await served(t);
  const [first, second] = [client(), client({ client: "desktop" })];
  const { sessionId } = await first.open();
  const { runId, state } = await first.submit({ sessionId, input: { text: "Something quiet" } });
  assert.equal(state, "running");
  calls[0].say("Half");
  await until(() => said(first.events) === "Half");
  first.close();
  calls[0].say(" of");
  const snapshot = await second.open();
  assert.equal(snapshot.sessionId, sessionId, "a client without a conversation gets the one last open");
  assert.deepEqual([snapshot.live.id, snapshot.live.text], [runId, "Half of"]);
  calls[0].say(" it");
  await until(() => said(second.events) === " it");
  assert.equal(second.events[0].seq, snapshot.seq + 1, "nothing falls between the snapshot and the first event");
  const { runId: waiting } = await second.submit({ sessionId, input: { text: "Then this", images: [{ data: "aGk=", mimeType: "image/png", name: "sleeve.png" }] } });
  const { commandId: _command, ...taken } = await second.withdraw(waiting);
  assert.deepEqual(taken, { text: "Then this", images: [{ data: "aGk=", mimeType: "image/png", name: "sleeve.png" }], imagesLost: false });
  assert.equal(await second.withdraw(waiting), null);
  assert.deepEqual(await second.cancel(runId), { runId, state: "cancelling" });
  const ended = await until(() => second.events.find(({ event }) => event === "run.ended"));
  assert.deepEqual([ended.data.outcome, ended.data.text], ["cancelled", "Half of it"]);
  assert.deepEqual((await second.open({ sessionId })).entries.map(({ runId: id, outcome }) => [id, outcome]), [[runId, "cancelled"]]);
  assert.equal((await second.cancel(runId)).state, "ended");
});

test("a message whose answer was lost with the connection runs once", posix, async (t) => {
  const { client, calls, paths, runtime } = await served(t);
  const sender = client();
  const { sessionId } = await sender.open();
  // The first connection ends right after the message is written, before its answer can be read.
  const lost = await connectToServer(paths);
  await lost.request("hello", { protocol: SERVER_PROTOCOL, version: "0.0.0-test", client: "terminal", state: paths.state, config: paths.config });
  const answer = lost.request("session.submit", { sessionId, commandId: "once", input: { text: "Play the record" } });
  lost.close();
  await answer.catch(({ code }) => assert.equal(code, "connection_lost"));
  await until(() => calls.length === 1);
  const again = await sender.submit({ sessionId, commandId: "once", input: { text: "Play the record" } });
  assert.deepEqual(again, { runId: runtime.slotFor(sessionId).turn.id, state: "running" });
  calls[0].end();
  await until(() => sender.events.some(({ event }) => event === "run.ended"));
  assert.equal((await sender.submit({ sessionId, commandId: "once", input: { text: "Play the record" } })).state, "ended");
  assert.equal(calls.length, 1);
  await assert.rejects(sender.submit({ sessionId, commandId: "once", input: { text: "Another record" } }), { code: "command_reused" });
});

test("a client that stops reading holds up nobody, and is told to open its conversation again", posix, async (t) => {
  const { client, calls, paths } = await served(t, { protocolOptions: { maxBacklog: 64 * 1024 } });
  const reader = client();
  const { sessionId } = await reader.open();
  const stuck = createConnection(paths.socket);
  t.after(() => stuck.destroy());
  await once(stuck, "connect");
  const say = (id, method, params) => stuck.write(`${JSON.stringify({ id, method, params })}\n`);
  say(1, "hello", { protocol: SERVER_PROTOCOL, version: "0", client: "terminal", state: paths.state, config: paths.config });
  say(2, "session.open", { sessionId });
  let received = "";
  stuck.on("data", (chunk) => { received += chunk; });
  await until(() => received.split("\n").length > 2);
  stuck.pause();
  await reader.submit({ sessionId, input: { text: "A long one" } });
  const line = "a line of text that goes on ".repeat(400);
  // A client that reads keeps up, so each line waits for it to have the one before.
  let heard = 0;
  reader.on("event", ({ event, data }) => { if (event === "run.text") heard += data.append.length; });
  const deadline = Date.now() + 10_000;
  for (let index = 1; index <= 200; index += 1) {
    calls[0].say(line);
    while (heard < index * line.length && Date.now() < deadline) await new Promise((resolve) => { setImmediate(resolve); });
  }
  assert.equal(heard, 200 * line.length, "the other client gets everything");
  assert.ok(stuck.bytesRead < 200 * line.length / 2);
  stuck.resume();
  await until(() => received.includes('"event":"session.resync"'));
  calls[0].end();
});

test("a model and keys sent with a message serve that message only, and never show in what clients read", posix, async (t) => {
  const { client, calls, built, environment } = await served(t);
  const secret = "fictional-key-1234";
  const keyed = client({ environment: { ...environment, MOONDOG_PROVIDER: "openai", MOONDOG_MODEL: "m", OPENAI_API_KEY: secret, GITHUB_TOKEN: "not-sent" }, locale: "ja" });
  const plain = client({ locale: "es" });
  const { sessionId } = await keyed.open();
  await plain.open({ sessionId });
  await keyed.submit({ sessionId, input: { text: "One" } });
  await until(() => calls.length === 1);
  assert.deepEqual(calls[0].environment, { MOONDOG_PROVIDER: "openai", MOONDOG_MODEL: "m", OPENAI_API_KEY: secret });
  assert.equal(calls[0].locale, "ja");
  await keyed.submit({ sessionId, input: { text: "Two" } });
  await plain.submit({ sessionId, input: { text: "Three" } });
  calls[0].end();
  await until(() => calls.length === 2);
  assert.equal(calls[1].environment.OPENAI_API_KEY, secret);
  assert.equal(built.length, 1, "the same settings use the same agent");
  calls[1].end();
  await until(() => calls.length === 3);
  assert.deepEqual([calls[2].environment, calls[2].locale], [null, "es"]);
  calls[2].end();
  await until(() => plain.events.filter(({ event }) => event === "run.ended").length === 3);
  await keyed.submit({ sessionId, input: { text: "Four" } });
  await until(() => calls.length === 4);
  calls[3].end();
  await until(() => built.at(-1) === null && built.length === 4, "the keys leave with the last reply");
  const seen = JSON.stringify([plain.events, keyed.events, await plain.open({ sessionId }), await plain.status()]);
  assert.ok(!seen.includes(secret));
  await assert.rejects((await connectAs(environment)).request("session.submit", { sessionId, commandId: "x", input: { text: "y" }, environment: { PATH: "/tmp" } }), { code: "invalid_request" });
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
  await assert.rejects(connection.request("session.open", {}), { code: "hello_required" });
  await assert.rejects(connection.request("hello", { protocol: 99, version: "9.0.0" }), { code: "protocol_mismatch", protocol: SERVER_PROTOCOL, version: "0.0.0-test" });
  await assert.rejects(connection.request("hello", { protocol: SERVER_PROTOCOL, version: "0", state: paths.state, config: "/elsewhere" }), { code: "different_directories" });
  assert.equal((await connection.request("server.status")).protocol, SERVER_PROTOCOL, "any client can ask about any server");
  const known = await connectAs(environment);
  t.after(() => known.close());
  await assert.rejects(known.request("constructor", {}), { code: "unknown_method" });
  await assert.rejects(known.request("session.open", { sessionId: "gone" }), { code: "session_not_found" });
  const raw = createConnection(paths.socket);
  raw.write("not json\n");
  const [answer] = await once(raw, "data");
  assert.equal(JSON.parse(answer).error.code, "invalid_request");
  await once(raw, "close");
  assert.ok(await client().open(), "one broken client leaves the server up");
});

test("the server stays for a client, a reply or an approval, and leaves when none is left", posix, async (t) => {
  let clock = 0;
  const { client, calls, server, runtime } = await served(t, { protocolOptions: { idleMs: 60 }, runtimeOptions: { now: () => clock } });
  let left = false;
  void server.closed.then(() => { left = true; });
  const pause = () => new Promise((resolve) => { setTimeout(resolve, 250); });
  const one = client();
  const { sessionId } = await one.open();
  await pause();
  assert.equal(left, false, "a client is here");
  await one.submit({ sessionId, input: { text: "Remove that playlist" } });
  one.close();
  await pause();
  assert.equal(left, false, "a reply is running");
  runtime.slotFor(sessionId).application.pendingSpotifyRemoval = { name: "Fictional mix" };
  calls[0].end();
  await pause();
  assert.equal(left, false, "an approval is held");
  clock += 31 * 60_000;
  await server.closed;
});

test("a stop that drains lets the reply end, and one that interrupts saves it as it is", posix, async (t) => {
  const draining = await served(t);
  const one = draining.client();
  const { sessionId } = await one.open();
  await one.submit({ sessionId, input: { text: "Finish this" } });
  await one.stop();
  await until(async () => (await one.status()).stopping);
  draining.calls[0].say("All of it");
  draining.calls[0].end();
  await until(() => one.events.some(({ event, data }) => event === "run.ended" && data.outcome === "completed" && data.text === "All of it"));
  one.close();
  await draining.server.closed;

  const interrupted = await served(t);
  const two = interrupted.client();
  const opened = await two.open();
  await two.submit({ sessionId: opened.sessionId, input: { text: "Cut this" } });
  interrupted.calls[0].say("Part");
  await two.stop({ now: true });
  two.close();
  await interrupted.server.closed;
  const store = await openLocalMemoryStore({ databasePath: path.join(interrupted.paths.state, "memory.sqlite") });
  t.after(() => store.close());
  assert.deepEqual(store.readConversationEntries(opened.sessionId).map(({ outcome, assistant_text: text }) => [outcome, text]), [["aborted", "Part"]]);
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

test("the server refuses the listener's own profile, and never starts with a model or key", posix, async (t) => {
  const { environment } = await directories(t);
  const home = homedir();
  for (const own of [{}, { XDG_STATE_HOME: "/x/state", XDG_CONFIG_HOME: "/x/config" },
    { ...environment, MOONDOG_CONFIG_HOME: path.join(home, ".config/moondog") }, { ...environment, MOONDOG_STATE_HOME: path.join(home, ".local/state/moondog") }]) {
    assert.throws(() => assertIsolated(own), { code: "server_default_profile" });
  }
  assertIsolated(environment);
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
  const run = async ([verb, target, file]) => {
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
  const job = await readFile(path.join(paths.state, "server.plist"), "utf8");
  assert.ok(!job.includes("fictional-key") && job.includes("a &amp; b") && job.includes(paths.config) && job.includes("ELECTRON_RUN_AS_NODE"));
  assert.ok(!/KeepAlive|RunAtLoad/u.test(job));
  assert.equal(job, launchdJob({ label: /<key>Label<\/key>\s*<string>([^<]+)/u.exec(job)[1], ...app, paths, environment: keyed }));
});

test("a client replaces an older server and leaves a newer one alone", posix, async (t) => {
  const { environment, paths } = await directories(t);
  const { createServer } = await import("node:net");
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
  await assert.rejects(make({ start: async () => assert.fail("a server is running") }).connect(), { code: "client_outdated", message: /0\.1\.0.*0\.4\.0.*moondog update/u });
  await new Promise((resolve) => { newer.server.close(resolve); });
  const older = await fake(SERVER_PROTOCOL - 1);
  let started = 0;
  await assert.rejects(make({ onOlderServer: async ({ running }) => { assert.equal(running, 1); return "stop"; },
    start: async () => { started += 1; return { exited: new Promise(() => {}) }; } }).connect(), { code: "server_unavailable" });
  assert.deepEqual(older.asked.find(([method]) => method === "server.stop")[1], { now: true });
  assert.equal(started, 1);
});

// The rest runs real server processes against a made-up model on this computer.
async function modelServer(t) {
  const open = [];
  const server = createHttpServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { messages = [], stream } = JSON.parse(body || "{}");
    const prompt = JSON.stringify(messages.findLast(({ role }) => role === "user")?.content ?? "");
    if (!stream) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Fictional title" }, finish_reason: "stop" }] }));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const say = (content) => response.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content } }] })}\n\n`);
    const end = () => { response.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`); response.end("data: [DONE]\n\n"); };
    open.push({ prompt, say, end });
  });
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { open, url: `http://127.0.0.1:${server.address().port}/v1` };
}
async function profile(t) {
  const found = await directories(t);
  const model = await modelServer(t);
  const { endpoint } = await saveEndpoint({ name: "Fictional", baseUrl: model.url, key: "fictional", models: "fictional-1" }, found.environment);
  await writePiRuntimeSelection({ provider: endpoint.id, model: "fictional-1" }, found.environment);
  const servers = [];
  const start = async (options) => { const started = await startServer({ ...options, platform: "linux" }); servers.push(started.exited); return started; };
  const client = (options = {}) => {
    const made = createRuntimeClient({ environment: found.environment, version: "0.0.0-test", start, startTimeout: 30_000, ...options });
    const events = [];
    made.on("event", (event) => events.push(event));
    // Left open, it would start the server again when the test stops it.
    found.ending.unshift(() => made.close());
    return Object.assign(made, { events });
  };
  // A server that lost the race may still be starting, and would take the directory once the first is gone.
  const stop = async () => {
    let ended = false;
    void Promise.all(servers).then(() => { ended = true; });
    await until(() => { if (!ended) spawnSync(process.execPath, [launcher, "serve", "--stop", "--now"], { env: found.environment }); return ended; }, "the servers end");
  };
  found.ending.push(stop);
  return { ...found, model, client };
}

test("twenty clients that start together share one server", { ...posix, timeout: 120_000 }, async (t) => {
  const { client } = await profile(t);
  const clients = Array.from({ length: 20 }, () => client());
  const servers = await Promise.all(clients.map((one) => one.connect()));
  assert.equal(new Set(servers.map(({ pid }) => pid)).size, 1);
  assert.equal((await clients[0].status()).clients, 20);
});

test("after the server is killed mid-reply the clients come back to the saved text once, with what waited held", { ...posix, timeout: 120_000 }, async (t) => {
  const { client, model, paths } = await profile(t);
  const one = client();
  const first = await one.connect();
  const { sessionId } = await one.open();
  const { runId } = await one.submit({ sessionId, input: { text: "Tell me about the first record" } });
  const reply = await until(() => model.open[0]);
  reply.say("The first half.");
  await until(() => said(one.events).includes("The first half."));
  // The reply is saved up to four times a second.
  await new Promise((resolve) => { setTimeout(resolve, 600); });
  await one.submit({ sessionId, input: { text: "Then the second" } });
  const back = new Promise((resolve) => { one.on("opened", resolve); });
  process.kill(first.pid, "SIGKILL");
  const snapshot = await back;
  const { pid } = await one.status();
  assert.notEqual(pid, first.pid);
  assert.equal(snapshot.live, null);
  assert.deepEqual(snapshot.entries.map(({ runId: id, outcome }) => [id, outcome]), [[runId, "interrupted"]]);
  assert.equal(snapshot.entries[0].text.split("The first half.").length, 2);
  assert.deepEqual(snapshot.waiting.map(({ text, held }) => [text, held]), [["Then the second", true]]);
  assert.equal(model.open.length, 1, "nothing is sent until the listener acts");
  await one.resume(sessionId);
  (await until(() => model.open[1])).end();
  await until(() => one.events.some(({ event, data }) => event === "run.ended" && data.outcome === "completed"));
  assert.ok(!(await readFile(paths.log, "utf8")).includes("The first half"), "the log holds no conversation");
});

test("a server and a client of an older version refuse each other, and a second server says why it ended", { ...posix, timeout: 120_000 }, async (t) => {
  const { environment, client, paths } = await profile(t);
  const databasePath = path.join(paths.state, "memory.sqlite");
  const older = await openLocalMemoryStore({ databasePath });
  await assert.rejects(client({ startTimeout: 4_000 }).connect(), { code: "memory_in_use" });
  older.close();
  const one = client();
  await one.connect();
  await assert.rejects(openLocalMemoryStore({ databasePath }), /locked/u);
  const second = spawn(process.execPath, [launcher, "serve"], { env: environment, stdio: ["ignore", "ignore", "pipe"] });
  let words = "";
  second.stderr.on("data", (chunk) => { words += chunk; });
  assert.deepEqual(await once(second, "exit"), [75, null]);
  assert.match(words, /Another Moondog is using this state directory/u);
  await one.stop();
  one.close();
  await until(async () => openLocalMemoryStore({ databasePath }).then((store) => { store.close(); return true; }, () => false));
});
