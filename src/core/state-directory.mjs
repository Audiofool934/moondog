import { statSync, unwatchFile, watchFile } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** The one directory that holds a listener's private Moondog state. */
export function resolveMoondogStateDirectory(environment = process.env) {
  for (const name of ["MOONDOG_STATE_HOME", "MOONDOG_CONFIG_HOME"]) {
    const configured = environment[name]?.trim();
    if (!configured) continue;
    if (!path.isAbsolute(configured)) {
      throw new TypeError(`${name} must be an absolute path`);
    }
    return path.resolve(configured);
  }
  const xdgState = environment.XDG_STATE_HOME?.trim();
  if (xdgState && path.isAbsolute(xdgState)) {
    return path.join(path.resolve(xdgState), "moondog");
  }
  return path.join(homedir(), ".local", "state", "moondog");
}

/**
 * Calls onChange when a file the terminal and the window share is saved, created or removed. Returns the stop.
 * watchFile alone misses a save that lands before its own first look at the file, so the file is
 * compared once more, one interval later, with what it was when the watch began.
 */
export function watchSharedFile(file, { interval = 2000, onChange }) {
  const stampOf = (stat) => (stat?.mtimeMs ? `${stat.mtimeMs}:${stat.size}` : "missing");
  const look = () => stampOf(statSync(file, { throwIfNoEntry: false }));
  let seen = look();
  const notice = (stamp) => {
    if (stamp === seen) return;
    seen = stamp;
    onChange();
  };
  const listener = (now) => notice(stampOf(now));
  watchFile(file, { interval, persistent: false }, listener);
  const secondLook = setTimeout(() => notice(look()), interval);
  secondLook.unref();
  return () => {
    clearTimeout(secondLook);
    unwatchFile(file, listener);
  };
}
