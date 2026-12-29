// The last errors, as codes. A listener who reports a problem can pass them on, so nothing that
// could name the listener or their music is ever kept: no message, no address, no path. A process with rooms in it
// keeps them in a file as well, because a report is often written after Moondog has closed.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MOST = 20;
const CODE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u;
const problems = [];
// The same error over and over is written this often at most.
const WRITE_MS = 1000;
let file = null;
let writing = null;

function save() {
  clearTimeout(writing);
  writing = null;
  const draft = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(draft, `${JSON.stringify(problems)}\n`, { mode: 0o600 });
    renameSync(draft, file);
  } catch { rmSync(draft, { force: true }); /* A full disk is a problem of its own; these stay in memory. */ }
}

/** The problems a file holds, oldest first. One that can't be read holds none. */
export function readProblems(from) {
  let held;
  try { held = JSON.parse(readFileSync(from, "utf8")); } catch { return []; }
  return (Array.isArray(held) ? held : []).filter((each) => [each?.area, each?.code].every((word) => typeof word === "string" && CODE.test(word)) && Number.isFinite(each.at) && Number.isSafeInteger(each.count))
    .slice(-MOST).map(({ at, area, code, count }) => ({ at, area, code, count }));
}

/** Keeps this process's problems in a file from now on, after those already in it. */
export function keepProblems(to) {
  if (file === to) return;
  const own = problems.splice(0);
  problems.push(...[...readProblems(to), ...own].slice(-MOST));
  file = to;
  try { mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 }); } catch { /* Saving fails in the same way. */ }
  if (own.length) save();
}
/** Whether this process has rooms, and so keeps its problems. */
export const keepsProblems = () => file !== null;

function codeOf(error) {
  // The innermost code says the most: a lost connection carries the socket's own.
  let found = null;
  for (let at = error, depth = 0; at && typeof at === "object" && depth < 8; at = at.cause, depth += 1) {
    if (typeof at.code === "string" && CODE.test(at.code)) found = at.code;
  }
  if (found) return found;
  return typeof error?.name === "string" && CODE.test(error.name) ? error.name : "unknown";
}

/** Keeps an error's code, or a code itself. area is a word of Moondog's own, such as "model" or "tool". */
export function noteProblem(area, error, now = Date.now()) {
  if (error?.name === "AbortError" || error?.code === "ABORT_ERR") return;
  const code = typeof error === "string" ? (CODE.test(error) ? error : "unknown") : codeOf(error);
  const place = CODE.test(area) ? area : "moondog";
  const last = problems.at(-1);
  if (last?.area === place && last.code === code) {
    last.count += 1;
    last.at = now;
    if (file) writing ??= setTimeout(save, WRITE_MS).unref();
    return;
  }
  problems.push({ at: now, area: place, code, count: 1 });
  if (problems.length > MOST) problems.shift();
  if (file) save();
}

/** Newest first. */
export const recentProblems = () => problems.toReversed().map((problem) => ({ ...problem }));

const FRAME = /^ {4}at (?:async )?(?:[^()]{1,200} \()?(?:file:\/\/|node:|\/|[A-Za-z]:[\\/])[^()]*:\d+:\d+\)?$/u;
/**
 * An error for a log that a listener may pass on: its kind, its code and where it happened. Its message is left out,
 * because it can quote what was being read, such as a conversation or a song.
 */
export function errorForLog(error, home = os.homedir()) {
  const name = typeof error?.name === "string" && CODE.test(error.name) ? error.name : "Error";
  const code = codeOf(error);
  const message = typeof error?.message === "string" ? error.message : "";
  const stack = typeof error?.stack === "string" ? error.stack : "";
  // The message can run over several lines, and they come first.
  const at = message ? stack.indexOf(message) : -1;
  const frames = stack.slice(at < 0 ? 0 : at + message.length).split("\n").filter((line) => FRAME.test(line));
  return [code === name ? name : `${name} ${code}`, ...frames].join("\n").replaceAll(pathToFileURL(home).href, "~").replaceAll(home, "~");
}
