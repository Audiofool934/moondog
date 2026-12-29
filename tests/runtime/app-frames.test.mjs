import assert from "node:assert/strict";
import test from "node:test";
import { everyOther, forget } from "../../app/renderer/frames.mjs";

test("everything that moves slowly shares one frame, and what was taken back stays away", async () => {
  let wakes = 0;
  globalThis.requestAnimationFrame = (fn) => { wakes += 1; return setTimeout(() => fn(performance.now()), 1); };
  const seen = [];
  const gone = () => seen.push("gone");
  await new Promise((done) => {
    let rounds = 0;
    const one = (now) => { seen.push(["one", now]); everyOther(one); };
    const two = (now) => { seen.push(["two", now]); if ((rounds += 1) === 3) { forget(one); done(); } else everyOther(two); };
    everyOther(one); everyOther(gone); everyOther(two); forget(gone);
  });
  assert.equal(wakes, 3);
  assert.deepEqual(seen.map(([name]) => name), ["one", "two", "one", "two", "one", "two"]);
  for (let at = 0; at < 6; at += 2) assert.equal(seen[at][1], seen[at + 1][1]);
  assert.ok(seen[2][1] - seen[0][1] >= 25);
});
