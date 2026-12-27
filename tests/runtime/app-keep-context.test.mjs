import assert from "node:assert/strict";
import test from "node:test";

import { keepContext } from "../../app/renderer/keep-context.mjs";

function lostAndFound(t, options = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const canvas = Object.assign(new EventTarget(), { style: { visibility: "" } });
  const calls = [];
  const kept = keepContext(canvas, {
    restore() { calls.push(`restore ${canvas.style.visibility}`); options.restore?.(); },
    gone: () => calls.push("gone"),
    back: () => calls.push("back"),
  });
  const send = (name) => { const event = new Event(name, { cancelable: true }); canvas.dispatchEvent(event); return event; };
  return { canvas, calls, kept, lose: () => send("webglcontextlost"), restore: () => send("webglcontextrestored"), wait: (ms) => t.mock.timers.tick(ms) };
}

test("a canvas that loses its context is hidden until it is drawn again", (t) => {
  const { canvas, calls, kept, lose, restore, wait } = lostAndFound(t);
  assert.equal(lose().defaultPrevented, true, "Chromium restores only a context whose loss was handled");
  assert.equal(canvas.style.visibility, "hidden");
  assert.equal(kept.lost, true);
  wait(1000);
  restore();
  assert.equal(canvas.style.visibility, "");
  assert.equal(kept.lost, false);
  wait(10_000);
  assert.deepEqual(calls, ["restore hidden"], "a short loss needs nothing in its place");
});

test("a context that stays away gets a stand-in once, which leaves when it is back", (t) => {
  const { canvas, calls, lose, restore, wait } = lostAndFound(t);
  lose();
  wait(3000);
  lose();
  wait(3000);
  assert.deepEqual(calls, ["gone"]);
  assert.equal(canvas.style.visibility, "hidden");
  restore();
  assert.deepEqual(calls, ["gone", "restore hidden", "back"]);
  assert.equal(canvas.style.visibility, "");
});

test("a stopped canvas gets no stand-in", (t) => {
  const { calls, kept, lose, wait } = lostAndFound(t);
  lose();
  kept.stop();
  wait(10_000);
  assert.deepEqual(calls, []);
});
