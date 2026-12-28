import assert from "node:assert/strict";
import test from "node:test";

import { createMotionSwitch } from "../../app/renderer/motion-switch.mjs";
import { createMusicMotion, fitTempo, lipLift } from "../../app/renderer/music-motion.mjs";
import { createSwells } from "../../app/renderer/swells.mjs";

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
      assert.deepEqual(Object.keys(values).sort(), ["chroma", "depths", "focus", "level", "loud", "pitch", "quiet", "sway", "tempo"], "no beat or attack to follow");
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

test("the land moves all along with the music, softly, by chance, and lies flat in silence", () => {
  const notes = new Float32Array(12).fill(0.5), places = Array.from({ length: 41 }, (_, at) => at / 20 - 1);
  // Chance from a seed, so that the limits below are tried on the same waves each time.
  const chance = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const play = (loud, chroma, random = chance(7)) => {
    const swells = createSwells({ random }), low = places.map(() => Infinity), high = places.map(() => 0);
    let most = 0, before = null;
    for (let frame = 0; frame < 1800; frame += 1) {
      swells.step(1 / 30, { loud, notes: chroma, sway: frame / 30 * 0.75 });
      const heights = places.map(swells.height);
      heights.forEach((height, at) => {
        low[at] = Math.min(low[at], height);
        high[at] = Math.max(high[at], height);
        if (before) most = Math.max(most, Math.abs(height - before[at]));
      });
      before = heights;
    }
    return { ranges: high.map((height, at) => height - low[at]), most, last: before };
  };
  for (const seed of [11, 2026, 90210]) {
    const { ranges, most } = play(0.8, notes, chance(seed));
    assert.ok(Math.min(...ranges) > 0.15, `every place moves, the least by ${Math.min(...ranges)}`);
    assert.ok(most < 0.1, `no frame moves it by more than ${most}`);
  }
  const { last } = play(0.8, notes);
  assert.notDeepEqual(play(0.8, notes, Math.random).last, play(0.8, notes, Math.random).last, "no two are alike");
  const mean = (list) => list.reduce((sum, height) => sum + height, 0) / list.length;
  assert.ok(mean(play(0.1, notes.map((note) => note / 8)).last) < mean(last), "Louder is higher");
  assert.equal(Math.max(...play(0, new Float32Array(12)).last), 0);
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

test("a tempo heard at half or twice its speed is put right by how often the music strikes", () => {
  assert.equal(fitTempo(84, 260), 168);
  assert.equal(fitTempo(131, 135), 65.5);
  assert.equal(fitTempo(128, 259), 128);
  assert.equal(fitTempo(122, 328), 122, "never faster than music goes");
  assert.equal(fitTempo(100, 0), 100);
  assert.equal(fitTempo(0, 200), 0);
  // As good a fit either way: it stays with what it has.
  const between = 2 * 100 * Math.SQRT2;
  assert.equal(fitTempo(100, between, 100), 100);
  assert.equal(fitTempo(100, between, 200), 100, "past the fastest");
  assert.equal(fitTempo(80, 2 * 80 * Math.SQRT2, 160), 160);
  assert.equal(fitTempo(160, 2 * 80 * Math.SQRT2, 80), 80);

  const clock = frames(), motion = createMusicMotion({}, everyFrame);
  motion.draw(() => {});
  for (let i = 0; i < 3000; i += 1) {
    const strike = Math.floor(i * 0.016 * 5.6) !== Math.floor((i - 1) * 0.016 * 5.6);
    motion.hear(sound({ pulse: strike ? 0.6 : 0, tempo: 84 }));
    clock.run(1);
  }
  assert.ok(Math.abs(motion.values.tempo - 168) < 4, `${motion.values.tempo}`);
});
