// A form of a local song that a player without its codec can play. The desktop window decodes MP3, AAC, FLAC, WAV,
// Ogg and Opus itself. Apple Lossless and AIFF go through macOS's own converter, and anything else through FFmpeg
// when the computer has it. A song that is a part of a file is cut out of it the same way. The converted copy is kept a while beside the index; the song's own file is not touched.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, constants, mkdir, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { localMusicDirectory } from "./index-store.mjs";
import { isPlainWave, writeWavePart } from "./wave-part.mjs";

const CACHE_BYTES = 2 * 1024 ** 3;
const CONVERT_TIMEOUT_MS = 120_000;
const TYPES = { ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg" };
const apple = (row) => /alac|apple lossless/iu.test(row.codec ?? "") || /\.(?:aif|aiff|aifc)$/iu.test(row.path);

const isPart = (row) => row.start_ms > 0 || Number.isFinite(row.end_ms);
/** What macOS's converter reads. */
const APPLE_READS = /\.(?:flac|m4a|aac|mp3|wav|aif|aiff|aifc)$/iu;

/** Whether a Chromium window plays this file as it is. */
function playsDirectly(row) {
  return !isPart(row) && Object.hasOwn(TYPES, path.extname(row.path).toLowerCase()) && !apple(row);
}

/** A program's file, or null when this computer doesn't have it. */
export async function findProgram(name, environment) {
  // An app opened from Finder has a short PATH, so Homebrew's folders are looked in as well.
  const folders = [...String(environment.PATH ?? "").split(path.delimiter), ...(process.platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : [])];
  for (const folder of folders.filter((each) => path.isAbsolute(each))) {
    const file = path.join(folder, process.platform === "win32" ? `${name}.exe` : name);
    if (await access(file, constants.X_OK).then(() => true, () => false)) return file;
  }
  return null;
}

const run = (command, args) => new Promise((resolve) => {
  const child = spawn(command, args, { stdio: "ignore", timeout: CONVERT_TIMEOUT_MS });
  child.once("error", () => resolve(false));
  child.once("close", (code) => resolve(code === 0));
});

/** Whether songs can be cut out of this file on this computer. */
export async function canCut(file, environment = process.env) {
  return (process.platform === "darwin" && APPLE_READS.test(file)) || await isPlainWave(file) || Boolean(await findProgram("ffmpeg", environment));
}

async function convert(row, output, environment) {
  const deep = row.lossless && (row.bits ?? 16) > 16;
  const part = isPart(row);
  if (part && await writeWavePart(row.path, output, row)) return true;
  if (process.platform === "darwin" && (apple(row) || (part && APPLE_READS.test(row.path)))) {
    const whole = part ? `${output}.whole` : output;
    try {
      if (await run("/usr/bin/afconvert", ["-f", "WAVE", "-d", deep ? "LEI24" : "LEI16", row.path, whole]) &&
        (!part || await writeWavePart(whole, output, row))) return true;
    } finally { if (part) await rm(whole, { force: true }); }
  }
  const ffmpeg = await findProgram("ffmpeg", environment);
  // DSD comes out at a rate no window plays, so it is brought down to one that does.
  const rate = (row.sample_rate ?? 0) > 192_000 ? ["-ar", "96000"] : [];
  // A file can call itself music and be a list of other places. Nothing but files is opened for it.
  return Boolean(ffmpeg) && run(ffmpeg, ["-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file",
    ...(part ? ["-ss", String(row.start_ms / 1000), ...(row.end_ms === null ? [] : ["-t", String((row.end_ms - row.start_ms) / 1000)])] : []), "-i", row.path, "-map", "0:a:0", "-map_metadata", "-1", ...rate,
    "-c:a", deep ? "pcm_s24le" : "pcm_s16le", "-f", "wav", output]);
}

async function trimCache(directory, keep) {
  const files = await Promise.all((await readdir(directory).catch(() => [])).map(async (name) => {
    const info = await stat(path.join(directory, name)).catch(() => null);
    return info && { name, size: info.size, at: info.mtimeMs };
  }));
  let held = 0;
  for (const file of files.filter(Boolean).sort((a, b) => b.at - a.at)) {
    held += file.size;
    if (held > CACHE_BYTES && file.name !== keep) await rm(path.join(directory, file.name), { force: true });
  }
}

const converting = new Map();
/** { file, type } for a row of the index, converted first when it has to be, or null when nothing here can play it. */
export async function playableFile(row, { environment = process.env } = {}) {
  if (playsDirectly(row)) return { file: row.path, type: TYPES[path.extname(row.path).toLowerCase()] };
  const directory = path.join(localMusicDirectory(environment), "converted");
  const name = `${row.track_id}-${row.modified_ms}${isPart(row) ? `-${row.start_ms}-${row.end_ms ?? "end"}` : ""}.wav`;
  const file = path.join(directory, name);
  if (await stat(file).catch(() => null)) {
    await utimes(file, new Date(), new Date()).catch(() => {});
    return { file, type: "audio/wav" };
  }
  // The window asks for a song's bytes several times at once; they share one conversion.
  if (!converting.has(file)) {
    converting.set(file, (async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const draft = path.join(directory, `${randomUUID()}.part`);
      const done = await convert(row, draft, environment);
      if (done) await rename(draft, file); else await rm(draft, { force: true });
      await trimCache(directory, name);
      return done;
    })().finally(() => converting.delete(file)));
  }
  return await converting.get(file) ? { file, type: "audio/wav" } : null;
}
