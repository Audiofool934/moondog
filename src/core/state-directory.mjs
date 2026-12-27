import { randomUUID } from "node:crypto";
import { statSync, unwatchFile, watchFile } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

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
 * Saves a small private file whole. Another Moondog may read it at any moment, and the disk may be full,
 * so the old file stays until the new one is complete.
 */
export async function writePrivateJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx", flush: true });
    for (let attempt = 1; ; attempt += 1) {
      try { await rename(temporary, file); break; }
      catch (error) {
        // Windows refuses to replace a file while another process reads it.
        if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt === 10) throw error;
        await wait(20 * attempt);
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * Calls onChange when a file the terminal and the window share is saved, created or removed. Returns the stop.
 * watchFile alone misses a save that lands before its own first look at the file, so the file is
 * compared once more, one interval later, with what it was when the watch began.
 */
export function watchSharedFile(file, { interval = 2000, onChange }) {
  const look = () => {
    let stat;
    try { stat = statSync(file, { throwIfNoEntry: false }); } catch { /* One that can't be read is as good as missing. */ }
    return stat ? `${stat.mtimeMs}:${stat.size}` : "missing";
  };
  let seen = look();
  // What watchFile found can be older than what was seen since, so either way the file as it is now counts.
  const compare = () => {
    const stamp = look();
    if (stamp === seen) return;
    seen = stamp;
    onChange();
  };
  watchFile(file, { interval, persistent: false }, compare);
  const secondLook = setTimeout(compare, interval);
  secondLook.unref();
  return () => {
    clearTimeout(secondLook);
    unwatchFile(file, compare);
  };
}
