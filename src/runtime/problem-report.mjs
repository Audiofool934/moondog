// What a listener can paste into a problem report. It is put together here and goes nowhere by itself. It has no
// keys, messages, songs or names: the home folder is written as ~, and a model service the listener named themselves is "custom".
import { readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { recentProblems } from "../core/recent-problems.mjs";
import { isEndpointProvider } from "./pi/custom-endpoints.mjs";
import { serverPaths, usesServer } from "./server/protocol.mjs";

const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));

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
    return {
      version,
      system: `${process.platform} ${os.release()} ${process.arch}`,
      node: process.versions.node,
      server: server ? "running" : usesServer(environment) ? "not_in_use" : "off",
      running_minutes: Math.max(0, Math.round((now - started) / 60_000)),
      model: runtime?.state !== "configured" ? "none" : custom ? "custom" : `${runtime.provider}/${runtime.model}`,
      music_service: playbackService ?? "none",
      problems: recentProblems().map(({ at, area, code, count }) => ({ minutes_ago: Math.max(0, Math.round((now - at) / 60_000)), area, code, count })),
      log: process.platform === "win32" ? null : shownPath(serverPaths(environment).log, home),
    };
  };
}
