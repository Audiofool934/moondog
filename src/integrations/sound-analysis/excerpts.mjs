// A few seconds of a song as the samples a model hears: one channel, at the model's rate. A plain WAV is read here.
// FFmpeg reads anything else where the computer has it, and a Mac's own converter reads most files without it.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import path from "node:path";
import { findProgram } from "../local-music/playable-file.mjs";
import { waveLayout } from "../local-music/wave-part.mjs";

const TIMEOUT_MS = 120_000;
export const noDecoder = () => Object.assign(new Error("Nothing on this computer can read this kind of file."), { code: "no_decoder" });

/** Samples at another rate, through the same windowed sinc the model's own front end uses. */
export function resample(samples, from, to) {
  if (from === to) return samples;
  const divisor = (a, b) => (b ? divisor(b, a % b) : a);
  const shared = divisor(from, to);
  const orig = from / shared;
  const next = to / shared;
  const base = Math.min(orig, next) * 0.99;
  const width = Math.ceil((6 * orig) / base);
  const span = 2 * width + orig;
  const kernels = Array.from({ length: next }, (_, phase) => Float64Array.from({ length: span }, (_value, n) => {
    const t = Math.max(-6, Math.min(6, (-phase / next + (n - width) / orig) * base));
    const windowed = Math.cos((t * Math.PI) / 12) ** 2 * (base / orig);
    return t === 0 ? windowed : (windowed * Math.sin(t * Math.PI)) / (t * Math.PI);
  }));
  const output = new Float32Array(Math.ceil((samples.length * next) / orig));
  for (let n = 0; n < output.length; n += 1) {
    const kernel = kernels[n % next];
    const start = Math.floor(n / next) * orig - width;
    let sum = 0;
    for (let k = Math.max(0, -start); k < span && start + k < samples.length; k += 1) sum += samples[start + k] * kernel[k];
    output[n] = sum;
  }
  return output;
}

const readers = {
  "1:8": (bytes, at) => (bytes[at] - 128) / 128,
  "1:16": (bytes, at) => bytes.readInt16LE(at) / 2 ** 15,
  "1:24": (bytes, at) => bytes.readIntLE(at, 3) / 2 ** 23,
  "1:32": (bytes, at) => bytes.readInt32LE(at) / 2 ** 31,
  "3:32": (bytes, at) => bytes.readFloatLE(at),
  "3:64": (bytes, at) => bytes.readDoubleLE(at),
};
async function fromWave(file, spans, rate) {
  const wave = await waveLayout(file).catch(() => null);
  if (!wave) return null;
  const tag = wave.format.readUInt16LE(0);
  const kind = tag === 0xfffe ? (wave.format.length >= 26 ? wave.format.readUInt16LE(24) : 0) : tag;
  const channels = wave.format.readUInt16LE(2);
  const own = wave.format.readUInt32LE(4);
  const frame = wave.format.readUInt16LE(12);
  const read = readers[`${kind}:${(frame / channels) * 8}`];
  if (!read || !channels || !own) return null;
  const handle = await open(file, "r");
  try {
    const found = [];
    for (const { start, seconds } of spans) {
      const from = Math.min(wave.length, Math.round(start * own) * frame);
      const wanted = Math.min(wave.length - from, Math.round(seconds * own) * frame);
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(wanted), 0, wanted, wave.at + from);
      const samples = new Float32Array(Math.floor(bytesRead / frame));
      for (let n = 0; n < samples.length; n += 1) {
        let sum = 0;
        for (let channel = 0; channel < channels; channel += 1) sum += read(buffer, n * frame + (channel * frame) / channels);
        samples[n] = sum / channels;
      }
      found.push(resample(samples, own, rate));
    }
    return found;
  } finally { await handle.close(); }
}

const run = (command, args, signal) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"], timeout: TIMEOUT_MS, windowsHide: true, signal });
  const chunks = [];
  child.stdout.on("data", (chunk) => chunks.push(chunk));
  child.once("error", reject);
  child.once("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error("The file could not be read."))));
});
const floats = (bytes) => Float32Array.from({ length: Math.floor(bytes.length / 4) }, (_, n) => bytes.readFloatLE(n * 4));

/** The samples of each { start, seconds } of a file, in seconds from its beginning. */
export async function readExcerpts(file, spans, { rate, temporary, environment = process.env, platform = process.platform, signal }) {
  const plain = await fromWave(file, spans, rate);
  if (plain) return plain;
  const ffmpeg = await findProgram("ffmpeg", environment);
  if (ffmpeg) {
    const found = [];
    for (const { start, seconds } of spans) {
      found.push(floats(await run(ffmpeg, ["-nostdin", "-v", "error", "-ss", String(start), "-t", String(seconds), "-i", file,
        "-map", "0:a:0", "-ac", "1", "-ar", String(rate), "-f", "f32le", "pipe:1"], signal)));
    }
    return found;
  }
  if (platform !== "darwin" || !/\.(?:flac|m4a|aac|mp3|wav|aif|aiff|aifc)$/iu.test(file)) throw noDecoder();
  // The converter has no way to ask for a part, so the song is converted whole and the copy goes at once.
  await mkdir(temporary, { recursive: true, mode: 0o700 });
  const whole = path.join(temporary, `${randomUUID()}.wav`);
  try {
    await run("/usr/bin/afconvert", ["-f", "WAVE", "-d", `LEF32@${rate}`, file, whole], signal);
    const converted = await fromWave(whole, spans, rate);
    if (!converted) throw new Error("The file could not be read.");
    return converted;
  } finally { await rm(whole, { force: true }); }
}
