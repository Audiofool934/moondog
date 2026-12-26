// Starts the local server as its own process, so that it outlives the client that needed it. On a Mac
// with the app installed, launchd starts the app's own program: macOS gives permission to read the Music
// app to the app that a process belongs to.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, openSync, readdirSync, readlinkSync } from "node:fs";
import { readFile, stat, truncate, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { elapsed, RUN_VARIABLES, secureDirectory, SERVER_PROTOCOL } from "./protocol.mjs";

export const LAUNCHER = fileURLToPath(new URL("../../../scripts/moondog.mjs", import.meta.url));
const MAX_LOG_BYTES = 1024 * 1024;
// After this, a job that has not ended is started again, which does nothing to one that runs.
const JOB_WAIT_MS = 3_000;
// No single step takes a server this long. One still at work has lost its way.
const WORK_LIMIT_MS = 5 * 60_000;
// Set for a server that Electron started on Linux: what it has to close.
const INHERITED = "MOONDOG_INHERITED_FILES";
const ARGUMENTS = ["--disable-warning=ExperimentalWarning"];

/** What a server inherits: the caller's environment without its model, its keys, or its terminal. */
export function serverEnvironment({ state, config }, environment = process.env) {
  const kept = Object.fromEntries(Object.entries(environment).filter(([name]) => !RUN_VARIABLES.includes(name) && !["TERM", "COLUMNS", "LINES", "NODE_OPTIONS", "MOONDOG_CODE_CACHE"].includes(name)));
  // Node keeps the compiled form of the server's files here, so only its first start compiles them.
  return { ...kept, NODE_COMPILE_CACHE: path.join(state, "server-cache"), MOONDOG_STATE_HOME: state, MOONDOG_CONFIG_HOME: config };
}

/**
 * On Linux a new process inherits what Electron has open: the window's sockets and its locked storage, which
 * the app's next start then can't have. These are the ones to close, by number and by what they are. Pipes stay,
 * because one of them keeps an AppImage's files there.
 */
function inheritedFiles() {
  const own = path.dirname(process.execPath);
  return readdirSync("/proc/self/fd").flatMap((name) => {
    const fd = Number(name);
    let target;
    try { target = readlinkSync(`/proc/self/fd/${name}`); } catch { return []; }
    const wanted = target.startsWith("socket:") || (path.isAbsolute(target) && target !== "/dev/null" && target !== own && !target.startsWith(`${own}${path.sep}`));
    return fd > 2 && wanted ? [[fd, target]] : [];
  });
}
/** The server's first step, before it opens anything of its own. */
export function closeInheritedFiles(environment = process.env) {
  const files = environment[INHERITED];
  delete environment[INHERITED];
  for (const [fd, target] of JSON.parse(files ?? "[]")) {
    try { if (readlinkSync(`/proc/self/fd/${fd}`) === target) closeSync(fd); } catch { /* It was not passed on. */ }
  }
}

/** The Mac app whose server this client can talk to. outdated: one is installed, but speaks another protocol. */
export async function findMacApp({ applications = [path.join(os.homedir(), "Applications"), "/Applications"] } = {}) {
  let outdated = false;
  for (const directory of applications) {
    const app = path.join(directory, "Moondog.app");
    const resources = path.join(app, "Contents", "Resources");
    const program = path.join(app, "Contents", "MacOS", "Moondog");
    if (!await stat(program).catch(() => null)) continue;
    const source = await readFile(path.join(resources, "src/runtime/server/protocol.mjs"), "utf8").catch(() => "");
    if (Number(/^export const SERVER_PROTOCOL = (\d+);$/mu.exec(source)?.[1]) === SERVER_PROTOCOL) {
      return { program, launcher: path.join(resources, "scripts/moondog.mjs"), outdated: false };
    }
    outdated = true;
  }
  return outdated ? { outdated } : null;
}

const xml = (value) => String(value).replace(/[&<>]/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character]);
/** A launchd job that runs once: not at login, and not again when it ends. launchd would wait 10 seconds between two starts. */
export function launchdJob({ label, program, launcher, paths, environment }) {
  // This is written to a file, so only settings Moondog knows go in, and no keys.
  const settings = Object.fromEntries(Object.entries(serverEnvironment(paths, environment))
    .filter(([name]) => name === "PATH" || name === "NODE_COMPILE_CACHE" || name === "MOONDOG_STATE_HOME" || name === "MOONDOG_CONFIG_HOME" || (/^MOONDOG_/u.test(name) && !/KEY|TOKEN|SECRET/u.test(name))));
  const pair = (name, value) => `    <key>${xml(name)}</key>\n    <string>${xml(value)}</string>\n`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${[program, ...ARGUMENTS, launcher, "serve"].map((value) => `    <string>${xml(value)}</string>\n`).join("")}  </array>
  <key>EnvironmentVariables</key>
  <dict>
${pair("ELECTRON_RUN_AS_NODE", "1")}${Object.entries(settings).map(([name, value]) => pair(name, value)).join("")}  </dict>
  <key>StandardOutPath</key>
  <string>${xml(paths.log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(paths.log)}</string>
  <key>ThrottleInterval</key>
  <integer>1</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
`;
}

const launchctl = (args) => new Promise((resolve, reject) => {
  execFile("/bin/launchctl", args, { timeout: 10_000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});
// How often launchd has run the job, and how the last run ended. Its words are not a promised format, so
// whoever asks has to manage without an answer.
async function jobState(run, target) {
  const text = String(await run(["print", target]).catch(() => ""));
  const number = (name) => { const found = new RegExp(`^\\s*${name} = (\\d+)`, "mu").exec(text); return found ? Number(found[1]) : null; };
  return { runs: number("runs") ?? 0, running: /^\s*state = running$/mu.test(text), code: number("last exit code") };
}
/** Settles with the exit code of a run after the first `before`, or with nothing after a while, so that the caller asks again. */
async function jobExit(run, target, before) {
  for (const until = elapsed() + JOB_WAIT_MS; elapsed() < until;) {
    await wait(250, undefined, { ref: false });
    const { runs, running, code } = await jobState(run, target);
    if (runs > before && !running && code !== null) return code;
  }
}
async function startWithLaunchd(app, paths, environment, run) {
  const label = `ai.audiofool.moondog.server.${createHash("sha256").update(`${paths.state}\0${paths.config}`).digest("hex").slice(0, 12)}`;
  const domain = `gui/${process.getuid()}`;
  const target = `${domain}/${label}`;
  const file = path.join(paths.state, "server.plist");
  const job = launchdJob({ label, ...app, paths, environment });
  const same = await readFile(file, "utf8").catch(() => null) === job;
  // The same job may be there from an earlier start, or from another client starting now. Kickstart
  // leaves one that runs alone.
  const { runs } = same ? await jobState(run, target) : { runs: 0 };
  if (same && await run(["kickstart", target]).then(() => true, () => false)) return { exited: jobExit(run, target, runs) };
  if (!same) {
    await run(["bootout", target]).catch(() => {});
    await writeFile(file, job, { mode: 0o600 });
  }
  await run(["bootstrap", domain, file]).catch(() => {});
  await run(["kickstart", target]);
  return { exited: jobExit(run, target, 0) };
}

/**
 * Starts a server and returns { by, exited }: exited settles with its exit code when this process can
 * know it. The caller then waits for the socket.
 */
export async function startServer({ paths, environment = process.env, platform = process.platform, applications, run = launchctl } = {}) {
  await secureDirectory(paths.state, { create: true });
  if ((await stat(paths.log).catch(() => null))?.size > MAX_LOG_BYTES) await truncate(paths.log);
  const inApp = Boolean(process.versions.electron);
  const app = platform === "darwin" && !inApp ? await findMacApp({ applications }) : null;
  if (app && !app.outdated) {
    // launchd has no place for the job without a desktop login, such as over SSH.
    const started = await startWithLaunchd(app, paths, environment, run).catch(() => null);
    if (started) return { by: "app", ...started };
  }
  const log = openSync(paths.log, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY, 0o600);
  try {
    const child = spawn(process.execPath, [...ARGUMENTS, LAUNCHER, "serve"], {
      cwd: paths.state, detached: true, stdio: ["ignore", log, log],
      env: { ...serverEnvironment(paths, environment), ...(inApp ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
        ...(inApp && platform === "linux" ? { [INHERITED]: JSON.stringify(inheritedFiles()) } : {}) },
    });
    const exited = new Promise((resolve) => { child.once("exit", resolve); child.once("error", () => resolve(1)); });
    child.unref();
    return { by: "node", outdatedApp: Boolean(app?.outdated), exited };
  } finally {
    closeSync(log);
  }
}

const processField = (pid, field) => new Promise((resolve) => {
  execFile("ps", ["-ww", "-o", `${field}=`, "-p", String(pid)], (_error, stdout) => resolve(String(stdout ?? "").trim()));
});
// Linux's ps counts whole seconds, which on a crowded computer pass between two looks at a busy server.
const processorTime = async (pid) => {
  const line = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => null);
  return line ? line.slice(line.lastIndexOf(")") + 2).split(" ").slice(11, 13).join(" ") : processField(pid, "time");
};
const ownerOf = async ({ owner }) => {
  const pid = Number(await readFile(owner, "utf8").catch(() => ""));
  return Number.isSafeInteger(pid) && pid > 1 ? pid : null;
};

/**
 * Tells a server that is busy with one long step, such as saving a large import, from one that has stopped.
 * Neither answers, but only the first uses the processor. Each call says how many calls in a row, after
 * the first, found no work.
 */
export function watchForWork(paths) {
  const since = elapsed();
  let last = null;
  let idle = -1;
  return async () => {
    const pid = await ownerOf(paths);
    const used = pid ? await processorTime(pid) : "";
    idle = used && used !== last && last !== null && elapsed() - since < WORK_LIMIT_MS ? 0 : idle + 1;
    last = used;
    return idle;
  };
}

/**
 * Ends a server that has stopped answering, so that the next one can start. What its replies had written is
 * saved up to a moment before. True once it is gone. A process that isn't a Moondog server is left alone.
 */
export async function endSilentServer(paths) {
  const pid = await ownerOf(paths);
  if (!pid || !/moondog\.mjs serve$/u.test(await processField(pid, "command"))) return false;
  try { process.kill(pid, "SIGKILL"); } catch { /* It has just ended. */ }
  for (let tries = 0; tries < 100; tries += 1) {
    try { process.kill(pid, 0); } catch { return true; }
    await wait(50);
  }
  return false;
}
