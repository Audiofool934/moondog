// What a listener can paste into a problem report. It is put together here and goes nowhere by itself. It has no
// keys, messages, songs or names: the home folder is written as ~, and a model service the listener named themselves is "custom".
import { readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { keepsProblems, readProblems, recentProblems } from "../core/recent-problems.mjs";
import { resolveMoondogStateDirectory } from "../core/state-directory.mjs";
import { isEndpointProvider } from "./pi/custom-endpoints.mjs";
import { serverPaths, usesServer } from "./server/protocol.mjs";

const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));

export const problemsFile = (environment = process.env) => path.join(resolveMoondogStateDirectory(environment), "recent-problems.json");

/** Whether the last server left without closing: it was ended, or the computer was. */
export function serverWasCutOff(environment = process.env) {
  let pid;
  try { pid = Number(readFileSync(serverPaths(environment).owner, "utf8")); } catch { return false; }
  try { process.kill(pid, 0); return false; } catch (error) { return error.code !== "EPERM"; }
}

function shownPath(file, home) {
  let whole = home;
  try { whole = realpathSync(home); } catch { /* As given. */ }
  const inside = path.relative(whole, file);
  // A folder elsewhere can have the listener's name in it, so only the file is named.
  return inside && !inside.startsWith("..") && !path.isAbsolute(inside) ? path.join("~", inside) : `${path.basename(file)}, in the folder set as Moondog's state folder`;
}

export function createProblemReport({ server = false, environment = process.env, home = os.homedir(), started = Date.now() - process.uptime() * 1000 } = {}) {
  return ({ runtime = null, playbackService = null } = {}, now = Date.now()) => {
    const custom = runtime?.provider ? isEndpointProvider(runtime.provider) : false;
    // A command run by itself, such as moondog doctor with nothing open, looks at what the last Moondog left.
    const open = keepsProblems();
    const problems = open ? recentProblems() : [...recentProblems(), ...readProblems(problemsFile(environment)).reverse()].sort((a, b) => b.at - a.at).slice(0, 20);
    return {
      version,
      system: `${process.platform} ${os.release()} ${process.arch}`,
      node: process.versions.node,
      server: server ? "running" : !usesServer(environment) ? "off" : open ? "not_in_use" : serverWasCutOff(environment) ? "cut_off" : "not_running",
      running_minutes: open || server ? Math.max(0, Math.round((now - started) / 60_000)) : null,
      model: runtime?.state !== "configured" ? "none" : custom ? "custom" : `${runtime.provider}/${runtime.model}`,
      music_service: playbackService ?? "none",
      problems: problems.map(({ at, area, code, count }) => ({ minutes_ago: Math.max(0, Math.round((now - at) / 60_000)), area, code, count })),
      log: process.platform === "win32" ? null : shownPath(serverPaths(environment).log, home),
    };
  };
}
