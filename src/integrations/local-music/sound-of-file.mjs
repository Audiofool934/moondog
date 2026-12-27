// Which song a file is, wherever it sits and whatever its tags say: how much sound it has, and what is in the
// middle of it. Tags are written before the sound or after it, and a tagger that writes new ones often moves the
// file as well, so neither its size nor its place says which song it is.
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

const SAMPLE_BYTES = 64 * 1024;
const HEAD_BYTES = 8 * 1024;
const OGG_TAIL = 256 * 1024;
const MOST_STEPS = 200;

const latin = (bytes, at, length) => bytes.toString("latin1", at, at + length);
const sevenBit = (bytes, at) => ((bytes[at] & 127) << 21) | ((bytes[at + 1] & 127) << 14) | ((bytes[at + 2] & 127) << 7) | (bytes[at + 3] & 127);

const MP3_KBPS = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

// The length of an MP3's first frame when it describes the file and holds no sound, otherwise 0. Tools that copy the
// sound as it is write this frame anew.
function describingFrame(frame) {
  // Layer III after the eleven bits that begin every frame.
  if (frame.length < 40 || frame[0] !== 0xff || (frame[1] & 0xe6) !== 0xe2) return 0;
  const version = (frame[1] >> 3) & 3;
  const kbps = MP3_KBPS[version === 3 ? 1 : 2][frame[2] >> 4];
  const rate = [44_100, 48_000, 32_000][(frame[2] >> 2) & 3] / ({ 3: 1, 2: 2, 0: 4 }[version] ?? 0);
  if (!kbps || !Number.isFinite(rate)) return 0;
  const mono = frame[3] >> 6 === 3;
  const side = version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
  if (!["Xing", "Info"].includes(latin(frame, 4 + side, 4)) && latin(frame, 36, 4) !== "VBRI") return 0;
  return Math.floor((version === 3 ? 144_000 : 72_000) * kbps / rate) + ((frame[2] >> 1) & 1);
}

/** Where the sound is in a file of a known kind, { start, end }. Any other file is all sound. */
async function soundWithin(read, size) {
  let start = 0;
  let end = size;
  for (let step = 0; step < MOST_STEPS; step += 1) {
    const head = await read(start, 10);
    if (head.length < 10 || latin(head, 0, 3) !== "ID3") break;
    start += 10 + sevenBit(head, 6) + (head[5] & 16 ? 10 : 0);
  }
  const last = await read(size - 160, 160);
  const old = last.length === 160 && latin(last, 32, 3) === "TAG";
  if (old) end -= 128;
  const foot = old ? last.subarray(0, 32) : last.subarray(-32);
  if (foot.length === 32 && latin(foot, 0, 8) === "APETAGEX") end -= foot.readUInt32LE(12) + (foot[23] & 128 ? 32 : 0);
  const head = await read(start, 12);
  const kind = latin(head, 0, 4);
  if (kind === "fLaC") {
    start += 4;
    for (let step = 0; step < MOST_STEPS; step += 1) {
      const block = await read(start, 4);
      if (block.length < 4) break;
      start += 4 + block.readUIntBE(1, 3);
      if (block[0] & 128) break;
    }
  } else if (kind === "RIFF" || kind === "FORM") {
    const big = kind === "FORM";
    for (let at = start + 12, step = 0; step < MOST_STEPS; step += 1) {
      const chunk = await read(at, 8);
      if (chunk.length < 8) break;
      const length = big ? chunk.readUInt32BE(4) : chunk.readUInt32LE(4);
      if (["data", "SSND"].includes(latin(chunk, 0, 4))) return { start: at + 8, end: Math.min(size, at + 8 + length) };
      at += 8 + length + (length % 2);
    }
  } else if (latin(head, 4, 4) === "ftyp") {
    for (let at = start, step = 0; step < MOST_STEPS; step += 1) {
      const box = await read(at, 16);
      if (box.length < 8) break;
      const short = box.readUInt32BE(0);
      const length = short === 1 && box.length === 16 ? Number(box.readBigUInt64BE(8)) : short || size - at;
      if (latin(box, 4, 4) === "mdat") return { start: at + (short === 1 ? 16 : 8), end: Math.min(size, at + length) };
      if (length < 8) break;
      at += length;
    }
  } else start += describingFrame(await read(start, 40));
  return start < end ? { start, end } : { start: 0, end: size };
}

// An Ogg file numbers and sums each of its pages, so longer tags change every page after them, but not the sound in
// it. The last pages' sound, and where the last one says it ends, are the song's.
function oggSound(tail) {
  const hash = createHash("sha256");
  let pages = 0;
  for (let at = tail.length; pages < 4;) {
    at = tail.lastIndexOf("OggS", at - 1, "latin1");
    if (at < 0 || at + 27 > tail.length) break;
    const segments = tail.subarray(at + 27, at + 27 + tail[at + 26]);
    const from = at + 27 + segments.length;
    hash.update(tail.subarray(at + 6, at + 14)).update(tail.subarray(from, from + segments.reduce((sum, length) => sum + length, 0)));
    pages += 1;
    if (at === 0) break;
  }
  return pages ? hash.digest("hex") : null;
}

export async function soundOfFile(file, size) {
  const handle = await open(file, "r");
  try {
    const { buffer: first, bytesRead: held } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    const read = async (at, length) => {
      if (at < 0 || at >= size) return Buffer.alloc(0);
      if (at + length <= held) return first.subarray(at, at + length);
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, at);
      return buffer.subarray(0, bytesRead);
    };
    if (latin(await read(0, 4), 0, 4) === "OggS") {
      const sound = oggSound(await read(Math.max(0, size - OGG_TAIL), OGG_TAIL));
      if (sound) return sound;
    }
    const { start, end } = await soundWithin(read, size);
    const length = Math.min(SAMPLE_BYTES, end - start);
    return createHash("sha256").update(`${end - start}:`).update(await read(start + Math.floor((end - start - length) / 2), length)).digest("hex");
  } finally { await handle.close(); }
}
