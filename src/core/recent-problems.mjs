// The last errors of this process, as codes. A listener who reports a problem can pass them on, so nothing that
// could name the listener or their music is ever kept: no message, no address, no path.

const MOST = 20;
const CODE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u;
const problems = [];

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
  if (last?.area === place && last.code === code) { last.count += 1; last.at = now; return; }
  problems.push({ at: now, area: place, code, count: 1 });
  if (problems.length > MOST) problems.shift();
}

/** Newest first. */
export const recentProblems = () => problems.toReversed().map((problem) => ({ ...problem }));
