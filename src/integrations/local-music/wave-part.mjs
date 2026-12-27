// Copies a part of an uncompressed WAV into a WAV of its own, a piece at a time, without another program.
import { createReadStream, createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

const MOST_CHUNKS = 1000;
// Where a WAV keeps its format and its sound, or null when it is not uncompressed sound.
export async function waveLayout(file) {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const read = async (at, length) => { const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, at); return buffer.subarray(0, bytesRead); };
    const head = await read(0, 12);
    if (head.length < 12 || head.toString("latin1", 0, 4) !== "RIFF" || head.toString("latin1", 8, 12) !== "WAVE") return null;
    let format = null;
    for (let at = 12, step = 0; at + 8 <= size && step < MOST_CHUNKS; step += 1) {
      const chunk = await read(at, 8);
      const id = chunk.toString("latin1", 0, 4);
      const length = chunk.readUInt32LE(4);
      if (id === "fmt ") format = await read(at + 8, Math.min(length, 64));
      if (id === "data") {
        // 1 is whole numbers, 3 fractions, and 0xfffe either of them with more said about the channels.
        if (!format || format.length < 16 || ![1, 3, 0xfffe].includes(format.readUInt16LE(0)) || !format.readUInt16LE(12)) return null;
        return { format, at: at + 8, length: Math.min(length, size - at - 8) };
      }
      at += 8 + length + (length % 2);
    }
    return null;
  } finally { await handle.close(); }
}

/** Whether a file is a WAV that can be cut here. */
export const isPlainWave = async (file) => Boolean(await waveLayout(file).catch(() => null));

/** Writes start_ms to end_ms (null for the end) of a WAV to output. False when it is not one that can be cut. */
export async function writeWavePart(file, output, { start_ms, end_ms = null }) {
  const wave = await waveLayout(file).catch(() => null);
  if (!wave) return false;
  const rate = wave.format.readUInt32LE(4);
  const frame = wave.format.readUInt16LE(12);
  const byte = (ms) => Math.min(wave.length - wave.length % frame, Math.round(ms * rate / 1000) * frame);
  const from = byte(start_ms);
  const to = byte(end_ms ?? Infinity);
  if (to <= from) return false;
  const head = Buffer.alloc(28 + wave.format.length);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(Math.min(0xffffffff, head.length - 8 + to - from), 4);
  head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(wave.format.length, 16);
  wave.format.copy(head, 20);
  head.write("data", head.length - 8, "latin1");
  head.writeUInt32LE(to - from, head.length - 4);
  await pipeline(async function* bytes() {
    yield head;
    yield* createReadStream(file, { start: wave.at + from, end: wave.at + to - 1, highWaterMark: 1024 * 1024 });
  }, createWriteStream(output, { mode: 0o600 }));
  return true;
}
