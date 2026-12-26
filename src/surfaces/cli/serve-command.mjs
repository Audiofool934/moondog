// moondog serve: the local server that the desktop and the terminal share. Clients start it; run by hand it
// stays in the foreground.
import { existsSync, statSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

import { readLoginShellPath } from "../../core/host.mjs";
import { openLocalMemoryStore, resolveMoondogMemoryPath } from "../../memory/local-memory-store.mjs";
import { createListenerServices } from "../../runtime/listener-services.mjs";
import { MEMORY_IN_USE_EXIT, RUN_VARIABLES, SERVER_OWNS_EXIT, serverPaths } from "../../runtime/server/protocol.mjs";
import { createRoomHost } from "../../runtime/server/room-host.mjs";
import { askServer } from "../../runtime/server/runtime-client.mjs";
import { containErrors, createRuntimeServer } from "../../runtime/server/runtime-server.mjs";
import { closeInheritedFiles, LAUNCHER } from "../../runtime/server/start-server.mjs";
import { syncRecentSpotifyListening } from "./room-services.mjs";

const USAGE = "Usage: moondog serve [--status | --stop [--now]].";
// Two servers that start together can each refuse the other, so a refusal is tried again for a moment.
const OWNER_ATTEMPTS = 10;
const INTERRUPT_LIMIT_MS = 5_000;
// The desktop app ships beside this code. The npm package has no window to draw.
const WINDOW = new URL("../../../app/window-room.mjs", import.meta.url);
const loadWindow = async () => {
  const [{ runWindowRoom }, { createWindowPreviewPlayer }] = await Promise.all([import(WINDOW.href), import(new URL("preview-player.mjs", WINDOW).href)]);
  return { runRoom: runWindowRoom, createPlayer: createWindowPreviewPlayer };
};

const launcherId = () => statSync(LAUNCHER, { throwIfNoEntry: false })?.ino ?? null;
const ownerRuns = async ({ owner }) => {
  try { return process.kill(Number(await readFile(owner, "utf8")), 0); }
  catch (error) { return error.code === "EPERM"; }
};
async function ownMemory(environment) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await openLocalMemoryStore({ databasePath: resolveMoondogMemoryPath(environment), exclusive: true }); }
    catch (error) {
      if (error.code !== "memory_in_use" || attempt === OWNER_ATTEMPTS) throw error;
      await wait(50 + Math.random() * 100);
    }
  }
}

export async function runServeCommand({ args, version, output = process.stdout, environment = process.env, idleMs }) {
  const [action, now, ...extra] = args;
  if (extra.length || ![undefined, "--status", "--stop"].includes(action) || (now !== undefined && (action !== "--stop" || now !== "--now"))) throw new Error(USAGE);
  if (process.platform === "win32") throw new Error("The Moondog server runs on macOS and Linux.");
  const paths = serverPaths(environment);
  if (action) {
    const answer = await askServer(paths, action === "--stop" ? "server.stop" : "server.status", action === "--stop" ? { now: now === "--now" } : {});
    if (!answer) output.write("No Moondog server is running here.\n");
    else if (action === "--stop") output.write(now ? "The Moondog server is stopping, and every open Moondog closes with it.\n" : "The Moondog server stops when its replies end, and every open Moondog closes with it.\n");
    else output.write(`${JSON.stringify(answer, null, 2)}\n`);
    return;
  }

  closeInheritedFiles(environment);
  const launcher = launcherId();
  let memoryStore;
  try { memoryStore = await ownMemory(environment); }
  catch (error) {
    throw error.code === "memory_in_use" ? Object.assign(error, { exitCode: await ownerRuns(paths) ? SERVER_OWNS_EXIT : MEMORY_IN_USE_EXIT }) : error;
  }
  // Written before anything slow, so that a server which finds the memory in use can tell that a server has it.
  await writeFile(paths.owner, String(process.pid), { mode: 0o600 });
  // A model or key belongs to the client that sent it, never to whoever started the server.
  for (const name of RUN_VARIABLES) delete environment[name];
  // Asking the shell takes a while. Until it answers, whoever started the server has a PATH that will do.
  if (process.platform === "darwin") void readLoginShellPath().then((found) => { if (found) environment.PATH = found; });

  let services;
  try { services = await createListenerServices({ server: true, memoryStore, syncRecentPlays: syncRecentSpotifyListening }); }
  catch (error) { memoryStore.close(); throw error; }
  try {
    const { lyrics } = await services.startRoom();
    const windows = existsSync(WINDOW);
    const rooms = createRoomHost({ services, lyrics, window: windows ? loadWindow : null });
    const server = createRuntimeServer({ openRoom: rooms.openRoom, runCommand: rooms.runCommand, busy: services.busy, running: () => rooms.replies.sessions().length,
      paths, version, idleMs, windows, outdated: () => launcherId() !== launcher, settings: Object.keys(environment).filter((name) => name.startsWith("MOONDOG_")).sort() });
    await server.listen();
    containErrors();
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
    await services.close();
    await rm(paths.owner, { force: true });
  }
}
