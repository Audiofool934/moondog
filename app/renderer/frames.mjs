// About thirty frames a second for whatever moves slowly, and the same ones for all of it: each drawing with a rhythm
// of its own would wake the window for frames the others rest in.
//
// The wait ends between a common screen's first and second frame after the last, and between a fast one's third and
// fourth, so both draw a thirtieth of a second apart.
const WAIT_MS = 27;
const waiting = new Set();
let pending = false;
let last = 0;

/** Calls fn(now) in the next shared frame, once. */
export function everyOther(fn) {
  waiting.add(fn);
  if (!pending) {
    pending = true;
    setTimeout(() => requestAnimationFrame(run), Math.max(0, last + WAIT_MS - performance.now()));
  }
  return true;
}
/** Takes back what everyOther was asked. */
export const forget = (fn) => waiting.delete(fn);

function run(now) {
  pending = false;
  last = now;
  const due = [...waiting];
  waiting.clear();
  for (const fn of due) fn(now);
}
