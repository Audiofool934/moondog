// moondog serve: the local server that the desktop and the terminal will share. Clients start it; run by
// hand it stays in the foreground.
import { setTimeout as wait } from "node:timers/promises";

import { readLoginShellPath } from "../../core/host.mjs";
import { openLocalMemoryStore, resolveMoondogMemoryPath } from "../../memory/local-memory-store.mjs";
import { createListenerRuntime } from "../../runtime/listener-runtime.mjs";
import { createListenerServices } from "../../runtime/listener-services.mjs";
import { watchRuntimeSettings } from "../../runtime/pi/runtime-settings.mjs";
import { assertIsolated, MEMORY_IN_USE_EXIT, RUN_VARIABLES, serverPaths } from "../../runtime/server/protocol.mjs";
import { connectToServer } from "../../runtime/server/runtime-client.mjs";
import { createRuntimeServer } from "../../runtime/server/runtime-server.mjs";

const USAGE = "Usage: moondog serve [--status | --stop [--now]].";
// Two servers that start together can each refuse the other, so a refusal is tried again for a moment.
const OWNER_ATTEMPTS = 10;
const INTERRUPT_LIMIT_MS = 5_000;

async function ownMemory(environment) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await openLocalMemoryStore({ databasePath: resolveMoondogMemoryPath(environment), exclusive: true }); }
    catch (error) {
      if (error.code !== "memory_in_use" || attempt === OWNER_ATTEMPTS) throw error;
      await wait(50 + Math.random() * 100);
    }
  }
}

async function ask(paths, method, params) {
  let connection;
  try { connection = await connectToServer(paths); }
  catch (error) {
    if (["ENOENT", "ECONNREFUSED"].includes(error.code)) return null;
    throw error;
  }
  try { return await connection.request(method, params); } finally { connection.close(); }
}

export async function runServeCommand({ args, version, output = process.stdout, environment = process.env, idleMs }) {
  const [action, now, ...extra] = args;
  if (extra.length || ![undefined, "--status", "--stop"].includes(action) || (now !== undefined && (action !== "--stop" || now !== "--now"))) throw new Error(USAGE);
  if (process.platform === "win32") throw new Error("The Moondog server runs on macOS and Linux.");
  assertIsolated(environment);
  const paths = serverPaths(environment);
  if (action) {
    const answer = await ask(paths, action === "--stop" ? "server.stop" : "server.status", action === "--stop" ? { now: now === "--now" } : {});
    if (!answer) output.write("No Moondog server is running here.\n");
    else if (action === "--stop") output.write(now ? "The Moondog server is stopping.\n" : "The Moondog server stops when its replies end.\n");
    else output.write(`${JSON.stringify(answer, null, 2)}\n`);
    return;
  }

  let memoryStore;
  try { memoryStore = await ownMemory(environment); }
  catch (error) {
    throw error.code === "memory_in_use" ? Object.assign(error, { exitCode: MEMORY_IN_USE_EXIT }) : error;
  }
  // A model or key belongs to the client that sent it, never to whoever started the server.
  for (const name of RUN_VARIABLES) delete environment[name];
  const shellPath = process.platform === "darwin" ? await readLoginShellPath() : null;
  if (shellPath) environment.PATH = shellPath;

  let services;
  try { services = await createListenerServices({ memoryStore }); }
  catch (error) { memoryStore.close(); throw error; }
  let server;
  let unwatch = () => {};
  try {
    const { application, createAgent, openConversation } = services;
    const runtime = createListenerRuntime({ application, agent: await createAgent(), openConversation,
      rebuildAgent: (selection, target = application, sent = null) => createAgent(target, { ...(selection ? { selection } : {}), environment: sent }),
      // Replies follow the language of the client that sent the message, unless the listener asked for one in words.
      beforeStart: (slot, { context }) => {
        if (context?.locale && !slot.application.replyLanguagePin) slot.application.locale = context.locale;
        return true;
      } });
    // A default model or a sign-in saved by a client.
    unwatch = watchRuntimeSettings({ environment, onChange: () => void services.webResearch.refresh().catch(() => {}).then(() => {
      for (const slot of runtime.slots) void runtime.select(slot, null).catch(() => {});
    }) });
    server = createRuntimeServer({ runtime, paths, version, idleMs,
      settings: Object.keys(environment).filter((name) => name.startsWith("MOONDOG_")).sort() });
    await server.listen();
    output.write(`Moondog ${version} server, process ${process.pid}, at ${paths.socket}\n`);
    const interrupt = () => {
      // A reply that does not stop is found as interrupted by the next server.
      setTimeout(() => process.exit(1), INTERRUPT_LIMIT_MS).unref();
      void server.stop({ mode: "interrupt" });
    };
    process.on("SIGTERM", interrupt);
    process.on("SIGINT", interrupt);
    process.on("SIGHUP", interrupt);
    await server.closed;
  } finally {
    unwatch();
    await services.close();
  }
}
