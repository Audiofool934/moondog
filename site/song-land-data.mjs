// Writes land.json: what the page's song poster (art.mjs) is drawn from. For each of the land's moments, how loud the
// scene's second song is and which notes sound in it, as the app hears a song (app/renderer/song-land.mjs), read once from
// the page's own file so that a visitor's browser need not. Run it again when the song changes. It needs ffmpeg.
//
//   node song-land-data.mjs
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ROWS } from "../app/renderer/song-land.mjs";

const at = (name) => fileURLToPath(new URL(name, import.meta.url));
const RATE = 11025;
const raw = execFileSync("ffmpeg", ["-v", "error", "-i", at("static/scene/last-tram-home.m4a"), "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
const sound = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));

// How strongly one pitch sounds in a stretch of samples (Goertzel, under a Hann window).
function strength(samples, frequency) {
  const turn = 2 * Math.cos(2 * Math.PI * frequency / RATE);
  let before = 0, last = 0;
  samples.forEach((value, index) => {
    const next = value * (0.5 - 0.5 * Math.cos(2 * Math.PI * index / samples.length)) + turn * last - before;
    before = last;
    last = next;
  });
  return Math.sqrt(Math.max(0, last * last + before * before - turn * last * before)) / samples.length;
}

const step = sound.length / ROWS, reach = RATE * 0.75;
const moments = Array.from({ length: ROWS }, (_, row) => {
  const middle = (row + 0.5) * step;
  const samples = sound.subarray(Math.max(0, Math.round(middle - reach / 2)), Math.round(middle + reach / 2));
  const chroma = Array.from({ length: 12 }, (_, note) => [48, 60, 72].reduce((sum, octave) => sum + strength(samples, 440 * 2 ** ((octave + note - 69) / 12)), 0));
  return { chroma, loud: Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length) };
});
const loudest = Math.max(...moments.map(({ loud }) => loud));
// Twelve notes in fifths, then the loudness, each from 0 to 99.
const land = moments.map(({ chroma, loud }) => {
  const most = Math.max(...chroma, 1e-6);
  return [...Array.from({ length: 12 }, (_, place) => (chroma[(place * 7 + 8) % 12] / most) ** 2), loud / loudest].map((value) => Math.round(value * 99));
});
writeFileSync(at("land.json"), `${JSON.stringify(land)}\n`);
