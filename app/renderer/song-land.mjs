// The land a song makes, for its poster (poster.mjs). While the window hears a song it keeps, for each of ROWS moments
// from the first note to the last, how loud it was and which notes sounded. Printed, each moment is one line across the
// sheet, the first at the back and the last nearest, risen where its notes lie as in the full window's hills
// (scenes.mjs). It stays in the window and goes with it.
import { motion } from "./music-motion.mjs";
import { quietLand } from "./scenes.mjs";

export const ROWS = 88;
// Notes run in fifths from left to right, with D in the middle, as in the hills.
// How much of a song must have been heard before its land is worth a sheet.
const ENOUGH = 0.25;
// The songs whose land is kept, so going back to one goes on where it was.
const KEPT = 6;
const EVERY_MS = 60;

/** Keeps the land of what plays: `song()` is { key, at } now, `at` how far through it from 0 to 1, or null. */
export function createSongLand({ song, onEnough = () => {}, sound = motion }) {
  const lands = new Map();
  let last = 0;
  function landOf(key) {
    const land = lands.get(key) ?? Array(ROWS).fill(null);
    lands.delete(key);
    lands.set(key, land);
    if (lands.size > KEPT) lands.delete(lands.keys().next().value);
    return land;
  }
  const heard = (land) => land.filter(Boolean).length / ROWS;
  const stop = sound.draw((values, now) => {
    if (values.quiet || now - last < EVERY_MS) return;
    const playing = song();
    if (!playing) return;
    last = now;
    const land = landOf(playing.key), row = Math.min(ROWS - 1, Math.floor(playing.at * ROWS));
    const before = heard(land);
    const moment = land[row] ??= { count: 0, level: 0, pulse: 0, notes: new Float32Array(12) };
    moment.count += 1;
    moment.level += (values.level - moment.level) / moment.count;
    moment.pulse = Math.max(moment.pulse, values.pulse);
    for (let at = 0; at < 12; at += 1) moment.notes[at] += (values.chroma[(at * 7 + 8) % 12] ** 2 - moment.notes[at]) / moment.count;
    if (before < ENOUGH && heard(land) >= ENOUGH) onEnough();
  });
  return {
    /** The land of a song, or null while too little of it has been heard. */
    of(key) { const land = lands.get(key); return land && heard(land) >= ENOUGH ? land : null; },
    stop,
  };
}

// The hand's own unevenness, a little different on each line.
const grain = (x, row) => Math.sin(x * 41 + row * 2.4) * Math.sin(x * 23 - row * 1.7) + 0.6 * Math.sin(x * 97 + row * 5.1);

// How high each line stands at `across`, from 0 to about 1, by its own notes and a little by its neighbours'.
function heights(land, across) {
  const raised = land.map((moment) => across.map((x) => {
    if (!moment) return 0;
    let height = 0;
    for (let at = 0; at < 12; at += 1) {
      const away = (x - (at - 6) * 0.13) / 0.058;
      if (Math.abs(away) < 3.2) height += moment.notes[at] * Math.exp(-away * away);
    }
    return height * (0.2 + 0.8 * moment.level) * (0.85 + 0.15 * moment.pulse);
  }));
  // A quiet song fills its sheet as a loud one does.
  const peaks = raised.filter((_, row) => land[row]).map((line) => Math.max(...line)).sort((a, b) => a - b);
  const loud = Math.max(0.05, peaks[Math.floor(peaks.length * 0.95)] ?? 1);
  return raised.map((line, row) => across.map((x, at) => {
    if (!land[row]) return 0;
    const near = [raised[row - 1]?.[at] ?? line[at], line[at], raised[row + 1]?.[at] ?? line[at]];
    const rise = Math.min(1.15, (near[0] * 0.2 + near[1] * 0.6 + near[2] * 0.2) / loud);
    // Its ends run out level, as an engraver's line does.
    const ends = Math.min(1, (1 - Math.abs(x)) / 0.14);
    return (rise ** 0.85 + quietLand(x, row) * (0.05 + 0.08 * land[row].level) + grain(x, row) * (0.012 + 0.03 * land[row].level)) * ends * ends * (3 - 2 * ends);
  }));
}

/** Draws the land in a box on the page, back to front, each line hiding what is behind it. */
export function printLand(ctx, { land, left, right, top, bottom, rise, colour, ground }) {
  const steps = 420;
  const across = Array.from({ length: steps + 1 }, (_, at) => at / steps * 2 - 1);
  const pitch = (bottom - top) / (land.length - 1);
  heights(land, across).forEach((line, row) => {
    const y = top + row * pitch, x = (at) => left + (right - left) * at / steps;
    ctx.beginPath();
    line.forEach((height, at) => ctx[at ? "lineTo" : "moveTo"](x(at), y - height * rise));
    ctx.lineTo(right, y + pitch);
    ctx.lineTo(left, y + pitch);
    ctx.fillStyle = ground;
    ctx.fill();
    // The line is a shape of its own, heavier where the land is high; a moment nobody heard is a hair.
    // On a slope it is as deep as it takes to keep that weight across it, up to a point.
    const half = (at) => {
      if (!land[row]) return pitch * 0.04;
      const slope = ((line[at + 1] ?? line[at]) - (line[at - 1] ?? line[at])) * rise * steps / (right - left) / 2;
      return pitch * (0.1 + 0.15 * Math.min(1, line[at])) * Math.min(2.4, Math.hypot(1, slope));
    };
    ctx.beginPath();
    for (let at = 0; at <= steps; at += 1) ctx[at ? "lineTo" : "moveTo"](x(at), y - line[at] * rise - half(at));
    for (let at = steps; at >= 0; at -= 1) ctx.lineTo(x(at), y - line[at] * rise + half(at));
    ctx.fillStyle = colour(row / (land.length - 1));
    ctx.fill();
  });
}
