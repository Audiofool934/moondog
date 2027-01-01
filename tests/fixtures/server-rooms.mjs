// Real server processes with the real rooms, temporary state and a made-up model on this computer.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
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

export const posix = { skip: process.platform === "win32", timeout: 120_000 };
const root = fileURLToPath(new URL("../../", import.meta.url));
export const launcher = path.join(root, "scripts/moondog.mjs");
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

export async function until(check, message = "Timed out", timeout = 30_000) {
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
    open.push({ prompt, body, authorization: request.headers.authorization, say: (content) => write({ delta: { role: "assistant", content } }),
      end() { write({ finish_reason: "stop" }); response.end("data: [DONE]\n\n"); } });
  });
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { open, url: `http://127.0.0.1:${server.address().port}/v1` };
}

export async function profile(t) {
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
    await until(async () => { if (!ended) await stopServer(paths, { now: true }); return ended; }, "the servers end");
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  const entries = async () => {
    const store = await until(() => openLocalMemoryStore({ databasePath: path.join(paths.state, "memory.sqlite") }).catch(() => null), "the server lets go of the memory");
    try { return store.listSessions().flatMap(({ session_id: id }) => store.readConversationEntries(id)); } finally { store.close(); }
  };
  const alsoClose = (close) => clients.push({ close });
  return { environment, paths, model, client, alsoClose, run, entries, status: () => askServer(paths, "server.status") };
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
export function terminal(found, options = {}) {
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
// The desktop's page, without the window around it, or with kind "phone" what the iPhone's host passes on.
export function desktop(found, { kind } = {}) {
  const pages = [];
  const client = found.client({ make: prepareServer, version, kind });
  const core = openServerCore({ version, environment: found.environment, client, kind,
    connectPage: async ({ again }) => {
      const { port1, port2 } = new MessageChannel();
      const page = { again, seen: [], send: (message) => port1.postMessage(message), close: () => port1.close() };
      port1.onmessage = ({ data }) => page.seen.push(data);
      pages.push(page);
      const port = new EventEmitter();
      port2.onmessage = ({ data }) => port.emit("message", { data });
      return Object.assign(port, { start() {}, postMessage: (data) => port2.postMessage(data), close: () => { port1.close(); port2.close(); } });
    } });
  found.alsoClose(() => core.kill());
  const page = () => pages.at(-1);
  const saw = (check, message) => until(() => page()?.seen.find(check), message);
  const text = () => page().seen.reduce((words, message) => (message.type === "text" ? message.replace ?? words + message.delta : message.type === "session" ? message.live?.text ?? words : words), "");
  return { core, pages, page, saw, text };
}
