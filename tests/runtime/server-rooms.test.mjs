// Real server processes with the real rooms, temporary state and a made-up model on this computer.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { openServerCore, prepareServer } from "../../app/server-core.mjs";
import { openLocalMemoryStore } from "../../src/memory/local-memory-store.mjs";
import { saveEndpoint } from "../../src/runtime/pi/custom-endpoints.mjs";
import { writePiRuntimeSelection } from "../../src/runtime/pi/runtime-settings.mjs";
import { clientEnvironment } from "../../src/runtime/server/client-environment.mjs";
import { serverPaths } from "../../src/runtime/server/protocol.mjs";
import { askServer, createRuntimeClient, stopServer } from "../../src/runtime/server/runtime-client.mjs";
import { startServer } from "../../src/runtime/server/start-server.mjs";
import { runTerminalClient } from "../../src/surfaces/cli/terminal-client.mjs";

const posix = { skip: process.platform === "win32", timeout: 120_000 };
const root = fileURLToPath(new URL("../../", import.meta.url));
const launcher = path.join(root, "scripts/moondog.mjs");

async function until(check, message = "Timed out", timeout = 30_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > deadline) assert.fail(typeof message === "function" ? message() : message);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}

async function modelServer(t) {
  const open = [];
  const server = createHttpServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { messages = [], stream } = JSON.parse(body || "{}");
    const prompt = JSON.stringify(messages.findLast(({ role }) => role === "user")?.content ?? "");
    if (!stream) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Fictional title" }, finish_reason: "stop" }] }));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const write = (choice) => response.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, ...choice }] })}\n\n`);
    open.push({ prompt, authorization: request.headers.authorization, say: (content) => write({ delta: { role: "assistant", content } }),
      end() { write({ finish_reason: "stop" }); response.end("data: [DONE]\n\n"); } });
  });
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { open, url: `http://127.0.0.1:${server.address().port}/v1` };
}

async function profile(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "moondog-rooms-"));
  const environment = { PATH: process.env.PATH, HOME: path.join(directory, "home"), LANG: "en_US.UTF-8", MOONDOG_UPDATE_CHECK: "off", MOONDOG_SERVER: "on",
    MOONDOG_ART: "off", MOONDOG_MOTION: "off", TERM: "dumb", MOONDOG_STATE_HOME: path.join(directory, "state"), MOONDOG_CONFIG_HOME: path.join(directory, "config") };
  await mkdir(environment.MOONDOG_STATE_HOME, { mode: 0o700 });
  await mkdir(environment.HOME);
  const paths = serverPaths(environment);
  const model = await modelServer(t);
  const { endpoint } = await saveEndpoint({ name: "Fictional", baseUrl: model.url, key: "fictional", models: "fictional-1" }, environment);
  await writePiRuntimeSelection({ provider: endpoint.id, model: "fictional-1" }, environment);
  const servers = [];
  const clients = [];
  const start = async (options) => { const started = await startServer({ ...options, platform: "linux" }); servers.push(started.exited); return started; };
  const client = ({ make = createRuntimeClient, ...options } = {}) => { const made = make({ environment, version: "0.0.0-test", start, startTimeout: 30_000, ...options }); clients.push(made); return made; };
  const run = (...args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", launcher, ...args], { env: environment, encoding: "utf8" });
  t.after(async () => {
    // Left open, a client would start the server again. A server that lost the race may still be starting, and
    // would take the directory once the first is gone.
    for (const one of clients) one.close();
    let ended = false;
    void Promise.all(servers).then(() => { ended = true; });
    await until(() => { if (!ended) run("serve", "--stop", "--now"); return ended; }, "the servers end");
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  const entries = async () => {
    const store = await until(() => openLocalMemoryStore({ databasePath: path.join(paths.state, "memory.sqlite") }).catch(() => null), "the server lets go of the memory");
    try { return store.listSessions().flatMap(({ session_id: id }) => store.readConversationEntries(id)); } finally { store.close(); }
  };
  return { environment, paths, model, client, run, entries, status: () => askServer(paths, "server.status") };
}

// A terminal that keeps what was drawn on it, without the codes.
function screen({ columns = 100, rows = 30 } = {}) {
  let drawn = "";
  let input = null;
  return { columns, rows, kittyProtocolActive: false, starts: 0, stops: 0,
    start(onInput) { input = onInput; this.starts += 1; }, stop() { input = null; this.stops += 1; }, setTitle() {}, setProgress() {}, setProgramStatus() {},
    stdout: { write(data) { drawn += data; return true; } }, stdin: Object.assign(new EventEmitter(), { setRawMode() {}, setEncoding() {}, resume() {}, pause() {} }),
    // Drawing sends only what changed, so words may come with codes between them.
    text: () => drawn.replace(/\x1b\[[0-9;?<>=]*[A-Za-z]|\x1b\][^\x07]*\x07/gu, ""), clear() { drawn = ""; },
    type(words) { input(words); }, enter() { input("\r"); } };
}
function terminal(found, options = {}) {
  const view = screen(options);
  const signals = new EventEmitter();
  const client = found.client();
  const ended = runTerminalClient({ client, environment: clientEnvironment({ ...found.environment, ...options.environment }), cwd: tmpdir(), checkUpdates: async () => null, runUpdate: async () => ({ text: "" }),
    terminal: view, stdin: view.stdin, stdout: view.stdout, signalTarget: signals });
  ended.catch(() => {});
  return { view, signals, ended, shows: (words, timeout) => until(() => view.text().includes(words), () => `"${words}" is not in:\n${view.text().slice(-2_000)}`, timeout),
    async ready() {
      await until(() => /esc skip setup|Help & commands/u.test(view.text()), () => `The terminal shows:\n${view.text().slice(-2_000)}`);
      if (!view.text().includes("Help & commands")) view.type("\x1b");
      await this.shows("Help & commands");
    },
    async ask(words) { view.type(words); await this.shows(words); view.enter(); } };
}
// The desktop's page, without the window around it.
function desktop(found) {
  const pages = [];
  const version = JSON.parse(spawnSync(process.execPath, ["-p", "JSON.stringify(require('./package.json'))"], { cwd: root, encoding: "utf8" }).stdout).version;
  const client = found.client({ make: prepareServer, version });
  const core = openServerCore({ version, environment: found.environment, client,
    connectPage: async ({ again }) => {
      const { port1, port2 } = new MessageChannel();
      const page = { again, seen: [], send: (message) => port1.postMessage(message), close: () => port1.close() };
      port1.onmessage = ({ data }) => page.seen.push(data);
      pages.push(page);
      const port = new EventEmitter();
      port2.onmessage = ({ data }) => port.emit("message", { data });
      return Object.assign(port, { start() {}, postMessage: (data) => port2.postMessage(data), close: () => { port1.close(); port2.close(); } });
    } });
  const page = () => pages.at(-1);
  const saw = (check, message) => until(() => page()?.seen.find(check), message);
  const text = () => page().seen.reduce((words, message) => (message.type === "text" ? message.replace ?? words + message.delta : message.type === "session" ? message.live?.text ?? words : words), "");
  return { core, pages, page, saw, text };
}

test("twenty clients that start together share one server", posix, async (t) => {
  const found = await profile(t);
  await Promise.all(Array.from({ length: 20 }, () => found.client().command({ options: { command: "status", rest: [] }, environment: {} }, { start: true })));
  const rooms = await Promise.all(Array.from({ length: 5 }, () => found.client().openRoom({ kind: "terminal", environment: {}, cwd: "/", columns: 80, rows: 24 }, { onMessage() {} })));
  assert.equal((await found.status()).rooms, 5);
  for (const room of rooms) room.close();
  await until(async () => (await found.status()).rooms === 0, "rooms without a reply end with their client");
});

test("a terminal and the desktop show one reply as it grows, and either can stop it", posix, async (t) => {
  const found = await profile(t);
  const window = desktop(found);
  await window.saw(({ type }) => type === "ready");
  const one = terminal(found);
  await one.ready();
  await one.ask("Something quiet");
  const reply = await until(() => found.model.open[0]);
  reply.say("Half of ");
  await until(() => window.text() === "Half of ");
  reply.say("it");
  await until(() => window.text() === "Half of it");
  await one.shows("Half of it");
  window.page().send({ type: "cancel" });
  await one.shows("Cancelled.");

  await one.ask("Something loud");
  (await until(() => found.model.open[1])).say("Louder");
  await until(() => window.text() === "Louder");
  one.view.type("\x03");
  await window.saw(({ type, live, transcript }) => type === "session" && !live && JSON.stringify(transcript).includes("Louder"));
  one.view.type("\x03");
  assert.deepEqual(await one.ended, { request: undefined, exitCode: 0 });
  assert.equal(one.view.stops, 1);
  window.core.postMessage({ type: "quit" });
  assert.deepEqual((await once(window.core, "exit"))[0], 0);
});

test("a reply outlives the window and the terminal that asked for it", posix, async (t) => {
  const found = await profile(t);
  const one = terminal(found);
  await one.ready();
  await one.ask("A long answer");
  const reply = await until(() => found.model.open[0]);
  reply.say("The start");
  await one.shows("The start");
  one.signals.emit("SIGHUP");
  assert.equal((await one.ended).exitCode, 129);
  const quitter = terminal(found);
  await quitter.ready();
  await quitter.ask("A third one");
  const third = await until(() => found.model.open[1]);
  third.say("The third.");
  await quitter.ask("/quit");
  await quitter.shows("The reply goes on.");
  assert.equal((await quitter.ended).exitCode, 0);
  const window = desktop(found);
  await window.saw(({ type }) => type === "ready");
  window.page().send({ type: "prompt", text: "Another long answer" });
  const other = await until(() => found.model.open[2]);
  other.say("And this");
  await until(() => window.text() === "And this");
  window.core.postMessage({ type: "quit" });
  await once(window.core, "exit");
  assert.equal((await found.status()).running, 3);
  reply.say(" and the end");
  reply.end();
  other.end();
  third.end();
  await until(async () => (await found.status()).rooms === 0);
  found.run("serve", "--stop");
  assert.deepEqual((await found.entries()).map(({ outcome, assistant_text: text }) => [outcome, text]).sort(), [["completed", "And this"], ["completed", "The start and the end"], ["completed", "The third."]]);
});

test("after the server is killed mid-reply both clients come back to the conversation, with the saved text once", posix, async (t) => {
  const found = await profile(t);
  const window = desktop(found);
  await window.saw(({ type }) => type === "ready");
  const one = terminal(found);
  await one.ready();
  await one.ask("Tell me about the first record");
  (await until(() => found.model.open[0])).say("The first half.");
  await until(() => window.text() === "The first half.");
  // The reply is saved up to four times a second.
  await new Promise((resolve) => { setTimeout(resolve, 600); });
  one.view.clear();
  process.kill((await found.status()).pid, "SIGKILL");
  await until(() => window.pages.length === 2 && one.view.starts === 2, "both open again");
  assert.equal(window.page().again, true);
  const ready = await window.saw(({ type }) => type === "ready");
  assert.equal(JSON.stringify(ready.transcript).split("The first half.").length, 2);
  await one.shows("The first half.");
  assert.equal((await found.status()).rooms, 2);
  assert.equal(found.model.open.length, 1, "nothing is asked again");
  assert.match(found.run("doctor").stdout, /Server: running, this process open for \d+ min\n[\s\S]*server: ended_without_closing/u);
  assert.ok(!(await readFile(found.paths.log, "utf8")).includes("The first half"), "the log holds no conversation");
  // It goes on in the same conversation.
  await one.ask("And the second half?");
  const next = await until(() => found.model.open[1]);
  next.say("The second half.");
  next.end();
  await window.saw(({ type, transcript }) => type === "session" && JSON.stringify(transcript).includes("The second half."));
  // An update stops the server the same way, and the reply it cut off says so.
  await one.ask("And the cover?");
  (await until(() => found.model.open.find(({ prompt }) => prompt.includes("And the cover?")))).say("A blue");
  await until(() => window.text().endsWith("A blue"));
  one.view.clear();
  assert.equal(await stopServer(found.paths, { now: true, restart: 200 }), "stopped");
  await until(() => window.pages.length === 3 && one.view.starts === 3, "both open again after the update");
  assert.match(JSON.stringify((await window.saw(({ type }) => type === "ready")).transcript), /A blue\\n\\nThis turn did not finish/u);
  await one.shows("This turn did not finish");
});

test("a terminal whose server froze goes on in the one that replaced it", posix, async (t) => {
  const found = await profile(t);
  const one = terminal(found);
  await one.ready();
  await one.ask("Name a label");
  const first = await until(() => found.model.open[0]);
  first.say("A fictional one.");
  first.end();
  await one.shows("A fictional one.");
  const { pid } = await found.status();
  process.kill(pid, "SIGSTOP");
  one.view.clear();
  const { exitCode } = await found.client({ silentMs: 500 }).command({ options: { command: "status", rest: [] }, environment: {} }, { start: true });
  assert.equal(exitCode, 0);
  await until(() => one.view.starts === 2, "the terminal opens again");
  await one.shows("A fictional one.");
  assert.notEqual((await found.status()).pid, pid);
  await one.ask("And another");
  const second = await until(() => found.model.open.find(({ prompt }) => prompt.includes("And another")));
  second.say("A second one.");
  second.end();
  await one.shows("A second one.");
});

test("a message sent to a window whose server is about to restart comes back, with its picture and place", posix, async (t) => {
  const found = await profile(t);
  const window = desktop(found);
  const { current: session } = await window.saw(({ type }) => type === "ready");
  window.page().send({ type: "prompt", session, text: "Tell me about the first record" });
  const reply = await until(() => found.model.open[0]);
  reply.say("It opens");
  await until(() => window.text() === "It opens");
  // Another conversation, whose reply has ended.
  window.page().send({ type: "new" });
  const { current: other } = await window.saw(({ type, current }) => type === "session" && current !== session);
  window.page().send({ type: "prompt", session: other, text: "Name a label" });
  const short = await until(() => found.model.open[1]);
  short.say("A fictional one.");
  short.end();
  const { entry } = await window.saw(({ type, state, session: at }) => type === "turn" && state === "end" && at === other);
  assert.ok(entry);
  await askServer(found.paths, "server.stop", { restart: 0 });
  await until(async () => (await found.status()).stopping);
  // An edit would take the message and its reply out before the new words are refused.
  window.page().send({ type: "edit", entry, text: "Name two labels" });
  await window.saw(({ code }) => code === "rewind_busy");
  window.page().send({ type: "open", id: session });
  await window.saw(({ type, current }, index, seen) => type === "session" && current === session && seen.findIndex(({ code }) => code === "rewind_busy") < index);
  const image = { data: "iVBORw0KGgo=", mimeType: "image/png", name: "cover.png" };
  window.page().send({ type: "prompt", session, text: "And this cover?", key: "with-picture", images: [image] });
  window.page().send({ type: "prompt", session, text: "@Saved\nWhich of these?", key: "with-place", libraryRef: "library:saved" });
  await window.saw(({ key }) => key === "with-place");
  assert.deepEqual(window.page().seen.filter(({ code }) => code === "message_busy"), [
    { type: "notice", code: "message_busy", text: "And this cover?", session, key: "with-picture" },
    { type: "notice", code: "message_busy", text: "@Saved\nWhich of these?", session, key: "with-place", libraryRef: "library:saved" },
  ]);
  // The page puts the words in the composer, whose draft is still saved.
  window.page().send({ type: "draft", session, text: "And this cover?", edit: 1 });
  // Its answer comes after the draft is saved.
  window.page().send({ type: "unqueue", session, id: "none" });
  await window.saw(({ type }, index, seen) => type === "queued" && seen.findIndex(({ key }) => key === "with-place") < index);
  reply.say(" quietly.");
  reply.end();
  await until(() => window.pages.length === 2, "the window opens again");
  const ready = await window.saw(({ type }) => type === "ready");
  assert.equal(ready.current, session);
  assert.equal(ready.pending.draft, "And this cover?");
  assert.match(JSON.stringify(ready.transcript), /It opens quietly\./u);
  assert.ok(!found.model.open.some(({ prompt }) => /cover|Which of these|two labels/u.test(prompt)), "none of them was asked");
  window.core.postMessage({ type: "quit" });
  found.run("serve", "--stop");
  assert.deepEqual((await found.entries()).map(({ user_text: text }) => text).sort(), ["Name a label", "Tell me about the first record"]);
});

test("each terminal keeps its own colours, model and keys", posix, async (t) => {
  const found = await profile(t);
  const plain = terminal(found);
  await plain.ready();
  const { endpoint } = await saveEndpoint({ name: "Other", baseUrl: found.model.url, key: "fictional-other", models: "fictional-2" }, found.environment);
  const colourful = terminal(found, { environment: { TERM: "xterm-256color", COLORTERM: "truecolor", MOONDOG_PROVIDER: endpoint.id, MOONDOG_MODEL: "fictional-2" } });
  let raw = "";
  const { write } = colourful.view.stdout;
  colourful.view.stdout.write = (data) => { raw += data; return write(data); };
  let plainRaw = "";
  const plainWrite = plain.view.stdout.write;
  plain.view.stdout.write = (data) => { plainRaw += data; return plainWrite(data); };
  await colourful.ready();
  await colourful.shows("fictional-2");
  await plain.ask("From the plain one");
  (await until(() => found.model.open[0])).end();
  await colourful.ask("From the other");
  const second = await until(() => found.model.open[1]);
  assert.deepEqual(found.model.open.map(({ authorization }) => authorization), ["Bearer fictional", "Bearer fictional-other"]);
  second.end();
  assert.match(raw, /\x1b\[38;2;/u);
  assert.doesNotMatch(plainRaw, /\x1b\[(?:38|48);/u);
});

test("a command is answered by the running server, and by its own process when there is none", posix, async (t) => {
  const found = await profile(t);
  assert.match(found.run("remember", "no live albums").stdout, /^Remembered/u);
  assert.equal(await found.status(), null, "a command that needs no reply starts no server");
  const one = terminal(found);
  await one.ready();
  assert.match(found.run("memory").stdout, /no live albums/u);
  assert.equal(JSON.parse(found.run("status", "--json").stdout) !== null, true);
  const forgotten = found.run("forget", "one", "two");
  assert.deepEqual([forgotten.status, /Usage: moondog forget/u.test(forgotten.stderr)], [1, true]);
});

test("an open Moondog of another version and the server refuse each other, and a second server says why it ended", posix, async (t) => {
  const found = await profile(t);
  const databasePath = path.join(found.paths.state, "memory.sqlite");
  const older = await openLocalMemoryStore({ databasePath });
  const status = { options: { command: "status", rest: [] }, environment: {} };
  const since = Date.now();
  await assert.rejects(found.client().command(status, { start: true }), { code: "memory_in_use" });
  assert.ok(Date.now() - since < 9_000, "a Moondog without a server is not waited for");
  // A question is then answered without a server.
  const asking = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", launcher, "ask", "Which records?"], { env: found.environment, stdio: ["ignore", "pipe", "inherit"] });
  let answer = "";
  asking.stdout.on("data", (chunk) => { answer += chunk; });
  const asked = await until(() => found.model.open.at(-1), "the question arrives");
  asked.say("Quiet ones.");
  asked.end();
  assert.deepEqual(await once(asking, "exit"), [0, null]);
  assert.match(answer, /Quiet ones\./u);
  older.close();
  await found.client().command(status, { start: true });
  await assert.rejects(openLocalMemoryStore({ databasePath }), { code: "memory_in_use" });
  const second = spawn(process.execPath, [launcher, "serve"], { env: found.environment, stdio: ["ignore", "ignore", "pipe"] });
  let words = "";
  second.stderr.on("data", (chunk) => { words += chunk; });
  assert.deepEqual(await once(second, "exit"), [76, null], "another server has the memory");
  assert.match(words, /Another Moondog is using this state directory/u);
});
