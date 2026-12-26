// What differs between the operating systems the core runs on: the environment's PATH key and
// how a link opens in the listener's browser.
import { execFile, spawn } from "node:child_process";
import { readlink } from "node:fs/promises";
import os from "node:os";

/** Windows spells the PATH variable as it likes (often "Path"); the others use PATH. */
export function environmentPathKey(environment) {
  return Object.keys(environment).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
}

/** The PATH a login shell sets, for a process macOS started with a minimal one. Null when it can't be read. */
export const readLoginShellPath = () => new Promise((resolve) => {
  execFile(os.userInfo().shell || "/bin/zsh", ["-lc", 'printf "\\n__MOONDOG_PATH__%s\\n" "$PATH"'], { timeout: 3000 },
    (_error, stdout) => resolve(String(stdout ?? "").match(/__MOONDOG_PATH__(.+)/u)?.[1] ?? null));
});

// The clock can be corrected after the computer starts.
const START_MARGIN_MS = 5 * 60_000;
const ZONE_LINK = "/etc/localtime";
const ZONE_LOOK_MS = 60_000;
/**
 * Follows this computer to another time zone. Node reads the zone once, so a server that runs for days would keep the one
 * it started in. A TZ the listener set stays. Returns a function that stops looking.
 */
export function followTimeZone({ environment = process.env, link = ZONE_LINK, every = ZONE_LOOK_MS } = {}) {
  if (environment.TZ) return () => {};
  const read = async () => (await readlink(link).catch(() => "")).split("/zoneinfo/")[1] || null;
  let known;
  let stopped = false;
  const look = async () => {
    const zone = await read();
    if (stopped || !zone) return;
    if (known !== undefined && zone !== known) environment.TZ = zone;
    known = zone;
  };
  void look();
  const timer = setInterval(look, every);
  timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}

/** Whether less than ms has passed since a moment. A clock that was set back makes no wait longer: a moment still to come counts as past. */
export const within = (moment, ms, now = Date.now()) => moment <= now && now - moment < ms;

/** Whether a time is from before this computer started. What ran then is gone, though another program can have its process number now. */
export const beforeComputerStarted = (time) => time < Date.now() - os.uptime() * 1000 - START_MARGIN_MS;

/** Opens a link in the default browser, and resolves once the opener has started. */
export function openInDefaultBrowser(url, platform = process.platform) {
  const [command, args] =
    platform === "darwin"
      ? ["open", [url]]
      : platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/**
 * A signal that aborts after ms, or with any of the given signals. Node never frees an
 * AbortSignal.any() with an AbortSignal.timeout() in it when the other signal aborts it and nothing listened, and
 * a server that runs for days makes many.
 */
export function signalWithin(ms, ...signals) {
  const late = new AbortController();
  setTimeout(() => late.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), ms).unref?.();
  return AbortSignal.any([late.signal, ...signals.filter(Boolean)]);
}

/**
 * Tells when the computer has slept: the clock moved on much further than a timer did. A clock set ahead by hand
 * looks the same. Returns a function that stops watching.
 */
export function watchForWake(onWake, { every = 5_000, gap = 30_000 } = {}) {
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    const slept = now - last > every + gap;
    last = now;
    if (slept) onWake();
  }, every);
  timer.unref();
  return () => clearInterval(timer);
}
