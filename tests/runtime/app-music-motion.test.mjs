import assert from "node:assert/strict";
import test from "node:test";

import { createMotionSwitch } from "../../app/renderer/motion-switch.mjs";
import { createMusicMotion, lipLift } from "../../app/renderer/music-motion.mjs";
import { heardLand } from "../../app/renderer/scenes.mjs";

// Frames run by hand, 16 ms apart, in place of the window's animation frames.
function frames() {
  const waiting = [];
  let now = 0;
  globalThis.requestAnimationFrame = (fn) => { waiting.push(fn); return waiting.length; };
  return {
    run(count) {
      for (let i = 0; i < count && waiting.length; i += 1) { now += 16; waiting.shift()(now); }
    },
    get pending() { return waiting.length; },
  };
}

const everyFrame = { again: (fn) => globalThis.requestAnimationFrame(fn) };

const E = [0, 0, 0, 0, 1, 0.1, 0, 0, 0, 0, 0, 0];
const sound = (fields) => ({ type: "sound", level: 0.8, pulse: 0, tempo: 120, chroma: E, ...fields });

test("the music's motion follows the sound over seconds, leans toward its pitch class and rests after silence", () => {
  const clock = frames();
  const motion = createMusicMotion({}, everyFrame);
  const seen = [];
  motion.draw((values) => seen.push({ ...values }));
  assert.equal(motion.drawn, true);

  motion.hear(sound({ pulse: 1 }));
  clock.run(1);
  const first = seen.at(-1);
  assert.ok(first.level > 0 && first.level < 0.8, "level rises toward the sound, not at once");
  for (let i = 0; i < 60; i += 1) { motion.hear(sound()); clock.run(1); }
  assert.ok(seen.at(-1).level < 0.2, "after a second it has barely begun");
  for (let i = 0; i < 2200; i += 1) { motion.hear(sound()); clock.run(1); }
  const settled = seen.at(-1);
  assert.ok(Math.abs(settled.level - 0.8) < 0.02);
  assert.ok(Math.abs(settled.pitch - 4 / 12) < 0.03, "E leans the pitch to E");
  assert.ok(settled.focus > 0.7);

  motion.hear({ type: "sound", quiet: true });
  clock.run(1000);
  assert.equal(clock.pending, 0, "frames stop once the music has come to rest");
  assert.deepEqual([seen.at(-1).level, seen.at(-1).focus], [0, 0]);
});

test("no drawing can follow a beat, and a fast song moves the window no more than a slow one", () => {
  const swing = (tempo) => {
    const clock = frames();
    const motion = createMusicMotion({}, everyFrame);
    const steps = [], chroma = [];
    let before = null;
    motion.draw((values) => {
      assert.deepEqual(Object.keys(values).sort(), ["chroma", "depths", "focus", "level", "pitch", "quiet", "sway", "tempo"], "no beat or attack to follow");
      if (before) { steps.push(Math.abs(values.level - before.level)); chroma.push(Math.abs(values.chroma[4] - before.chroma[4])); }
      before = { level: values.level, chroma: [...values.chroma] };
    });
    // A drum on each beat: loud as it is struck, silent before the next, and the note comes and goes with it.
    for (let i = 0; i < 3000; i += 1) {
      const into = (i * 0.016 * tempo / 60) % 1;
      motion.hear(sound({ level: 1 - into, pulse: into < 0.05 ? 1 : 0, tempo, chroma: into < 0.5 ? E : Array(12).fill(0) }));
      clock.run(1);
    }
    return Math.max(...steps.slice(2400), ...chroma.slice(2400));
  };
  const slow = swing(60), fast = swing(180);
  assert.ok(fast <= slow * 1.05, `${fast} at 180 beats a minute, ${slow} at 60`);
  assert.ok(slow < 0.006, "a frame changes too little to be seen as a flicker");
});

test("the distance answers soonest and what is near slowly, and neither snaps to a beat", () => {
  for (const tempo of [60, 180]) {
    const clock = frames();
    const motion = createMusicMotion({}, everyFrame);
    const most = [0, 0, 0], rose = [null, null, null];
    let before = null, sway = 0, frame = 0;
    motion.draw((values) => {
      frame += 1;
      values.depths.forEach((notes, depth) => {
        if (before) most[depth] = Math.max(most[depth], Math.abs(notes[4] - before[depth]));
        if (rose[depth] === null && notes[4] > 0.2) rose[depth] = frame;
      });
      before = values.depths.map((notes) => notes[4]);
      sway = values.sway;
    });
    for (let i = 0; i < 1500; i += 1) {
      const into = (i * 0.016 * tempo / 60) % 1;
      motion.hear(sound({ level: 0.9, pulse: into < 0.05 ? 1 : 0, tempo }));
      clock.run(1);
    }
    assert.ok(rose[2] < rose[1] && rose[1] < rose[0], `${rose}`);
    assert.ok(most[2] < 0.045, `a frame moves the distance by ${most[2]} at most, at ${tempo} beats a minute`);
    assert.ok(sway < 1500 * 0.016 * 0.75 * 1.3, "it never sways oftener than its limit");
  }
});

test("nothing draws until something asks to, and messages that are not sound are ignored", () => {
  const clock = frames();
  const motion = createMusicMotion({}, everyFrame);
  motion.hear(sound());
  assert.equal(clock.pending, 0);
  assert.equal(motion.drawn, false);
  motion.hear({ type: "state" });
  assert.equal(motion.values.level, 0);
});

test("the composer's lip lowers most where the pitch leans, stays flat at rest and never goes past its depth", () => {
  const values = { level: 0.8, pitch: 0.5, focus: 1 };
  const at = (x, change = {}) => lipLift(x, { ...values, ...change });
  assert.ok(at(0.5) > at(0.2) && at(0.5) > at(0.8), "the crest sits where the pitch leans");
  assert.ok(at(0.15, { pitch: 0 }) > at(0.5, { pitch: 0 }), "C leans to the left");
  assert.equal(at(0.5, { level: 0 }), 0);
  assert.ok(at(0.5, { level: 1 }) <= 8);
});

test("the hills rise where the notes lie, a fifth apart, and stay flat in silence", () => {
  const only = (...notes) => Array.from({ length: 12 }, (_, note) => (notes.includes(note) ? 1 : 0));
  const top = (chroma) => {
    let best = 0;
    for (let x = -1.7; x <= 1.7; x += 0.01) if (heardLand(x, { level: 1, chroma }) > heardLand(best, { level: 1, chroma })) best = x;
    return best;
  };
  const [C, G, D] = [0, 7, 2].map((note) => top(only(note)));
  assert.ok(C < G && G < D, "Fifths run from left to right");
  assert.ok(Math.abs((G - C) - (D - G)) < 0.021, "Each fifth is the same step");
  assert.ok(heardLand(C, { level: 0.2, chroma: only(0) }) < heardLand(C, { level: 1, chroma: only(0) }), "Louder is higher");
  assert.equal(heardLand(C, { level: 1, chroma: only() }), 0);
});

test("the record's switch turns moving with the music on, and says so when nothing can be heard", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  frames();
  const build = async ({ can = true, playing = true } = {}) => {
    const attributes = {}, classes = new Set(), kept = new Map(), notices = [], asked = [];
    let press = null;
    const button = { hidden: false, dataset: {}, setAttribute: (key, value) => { attributes[key] = value; },
      classList: { toggle: (key, on) => (on ? classes.add(key) : classes.delete(key)) }, addEventListener: (_type, fn) => { press = fn; } };
    const native = { appearanceNow: { motion: false }, hearsMusic: async () => can, setAppearance: async (choice) => { asked.push(choice); return choice; } };
    const music = createMusicMotion(native, everyFrame);
    const control = createMotionSwitch({ button, t: () => (key) => key, native, music, playing: () => playing, notice: (words) => notices.push(words),
      store: { get: (key) => kept.get(key) ?? null, set: (key, value) => kept.set(key, value) } });
    await new Promise(setImmediate);
    return { button, attributes, classes, notices, asked, music, control, press: () => press() };
  };
  const none = await build({ can: false });
  assert.equal(none.button.hidden, true, "it is not there where the music cannot be heard");

  const silent = await build();
  assert.equal(silent.button.hidden, false);
  assert.ok(silent.classes.has("invites"), "it stands in view until it has been used");
  await silent.press();
  assert.deepEqual(silent.asked, [{ motion: true }]);
  assert.equal(silent.attributes["aria-pressed"], "true");
  assert.equal(silent.classes.has("invites"), false);
  context.mock.timers.tick(15_000);
  assert.deepEqual(silent.notices, ["motionQuiet"]);

  const loud = await build();
  await loud.press();
  loud.music.hear(sound());
  frames().run(1);
  await loud.press();
  assert.equal(loud.attributes["aria-pressed"], "false");
  context.mock.timers.tick(15_000);
  assert.deepEqual(loud.notices, [], "turned off again, it says nothing");
});
