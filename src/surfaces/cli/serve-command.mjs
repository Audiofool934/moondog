// moondog serve: the local server that the desktop and the terminal share. Clients start it; run by hand it
// stays in the foreground.
import { existsSync, statSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";

import { noteProblem } from "../../core/recent-problems.mjs";
import { readLoginShellPath } from "../../core/host.mjs";
import { openLocalMemoryStore, resolveMoondogMemoryPath } from "../../memory/local-memory-store.mjs";
import { createListenerServices } from "../../runtime/listener-services.mjs";
import { serverWasCutOff } from "../../runtime/problem-report.mjs";
import { MEMORY_IN_USE_EXIT, RUN_VARIABLES, SERVER_OWNS_EXIT, serverPaths } from "../../runtime/server/protocol.mjs";
import { createRoomHost } from "../../runtime/server/room-host.mjs";
import { askServer, stopServer } from "../../runtime/server/runtime-client.mjs";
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

const fileId = (file) => statSync(file, { throwIfNoEntry: false })?.ino ?? null;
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
    // This one waits for the end, and ends a server that no longer answers.
    if (now) return void output.write(await stopServer(paths, { now: true }) === "none" ? "No Moondog server is running here.\n" : "The Moondog server has stopped, and every open Moondog closed with it.\n");
    let answer;
    try { answer = await askServer(paths, action === "--stop" ? "server.stop" : "server.status"); }
    catch (error) { throw error.code === "server_silent" ? new Error(`${error.message} moondog serve --stop --now ends it.`) : error; }
    if (!answer) output.write("No Moondog server is running here.\n");
    else if (action === "--stop") output.write("The Moondog server stops when its replies end, and every open Moondog closes with it.\n");
    else output.write(`${JSON.stringify(answer, null, 2)}\n`);
    return;
  }

  closeInheritedFiles(environment);
  const launcher = fileId(LAUNCHER);
  let memoryStore;
  try { memoryStore = await ownMemory(environment); }
  catch (error) {
    throw error.code === "memory_in_use" ? Object.assign(error, { exitCode: await ownerRuns(paths) ? SERVER_OWNS_EXIT : MEMORY_IN_USE_EXIT }) : error;
  }
  // Written before anything slow, so that a server which finds the memory in use can tell that a server has it.
  const own = () => writeFile(paths.owner, String(process.pid), { mode: 0o600 });
  // Asked before this server writes its own. One that is closing lets go of the memory a moment before it takes its file away.
  const cutOff = serverWasCutOff(environment);
  await own();
  const memoryFile = resolveMoondogMemoryPath(environment);
  const memory = fileId(memoryFile);
  // A model or key belongs to the client that sent it, never to whoever started the server.
  for (const name of RUN_VARIABLES) delete environment[name];
  // Asking the shell takes a while. Until it answers, whoever started the server has a PATH that will do.
  if (process.platform === "darwin") void readLoginShellPath().then((found) => { if (found) environment.PATH = found; });

  let services;
  try { services = await createListenerServices({ server: true, memoryStore, syncRecentPlays: syncRecentSpotifyListening }); }
  catch (error) { memoryStore.close(); throw error; }
  try {
    const { lyrics } = await services.startRoom();
    if (cutOff) noteProblem("server", "ended_without_closing");
    const windows = existsSync(WINDOW);
    const rooms = createRoomHost({ services, lyrics, window: windows ? loadWindow : null });
    // A reply that does not stop is found as interrupted by the next server.
    const limit = () => setTimeout(() => process.exit(1), INTERRUPT_LIMIT_MS).unref();
    const server = createRuntimeServer({ openRoom: rooms.openRoom, runCommand: rooms.runCommand, busy: services.busy, running: () => rooms.replies.sessions().length,
      paths, version, idleMs, windows, outdated: () => fileId(LAUNCHER) !== launcher, displaced: () => fileId(memoryFile) !== memory, onListen: own, onInterrupt: limit, settings: Object.keys(environment).filter((name) => name.startsWith("MOONDOG_")).sort() });
    await server.listen();
    containErrors();
    output.write(`Moondog ${version} server, process ${process.pid}, at ${paths.socket.replace(homedir(), "~")}\n`);
    const interrupt = () => void server.stop({ mode: "interrupt" });
    process.on("SIGTERM", interrupt);
    process.on("SIGINT", interrupt);
    process.on("SIGHUP", interrupt);
    await server.closed;
  } finally {
    await services.close();
    // In files put back from a copy, a newer server may have written its own.
    if (await readFile(paths.owner, "utf8").catch(() => null) === String(process.pid)) await rm(paths.owner, { force: true });
  }
}
