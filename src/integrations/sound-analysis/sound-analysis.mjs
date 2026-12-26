// Lets Moondog hear the listener's own songs: which ones sound alike, and which ones fit a description. It is off
// until they turn it on. Turning it on downloads a model (models.mjs), which then listens to a few seconds of each
// song in the background, on this computer; no sound, title or description leaves it. What it heard is one vector a
// song in the local music index, and turning it off deletes the vectors and the model.
//
// The terminal and the window can both be open without a shared server. One of them, the holder of the lock file,
// downloads and listens; the other reads what is there.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, open, rename, rm, statfs, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveMoondogStateDirectory } from "../../core/state-directory.mjs";
import { localMusicIndexPath, openLocalMusicIndex } from "../local-music/index-store.mjs";
import { downloadVerified, setupError } from "../verified-download.mjs";
import { createSoundEngine } from "./engine.mjs";
import { readExcerpts } from "./excerpts.mjs";
import { DEFAULT_SOUND_MODEL, SOUND_MODELS, SOUND_RUNTIME, soundDownloadBytes } from "./models.mjs";

export const soundAnalysisDirectory = (environment = process.env) => path.join(resolveMoondogStateDirectory(environment), "sound-analysis");

const SPACE_MARGIN = 512 * 1024 ** 2;
const NOTIFY_MS = 250;
// Counting a library of 50,000 songs takes a moment, so it is told less often while songs are listened to.
const NOTIFY_LISTENING_MS = 2000;
const AT_ONCE = 50;
// The model failing on so many songs in a row is the model's fault, and it is given up until the listener downloads it again.
const MODEL_FAILURES = 3;
const LOOK_AGAIN_MS = 30_000;
// After each song the model rests for a share of the time it worked, so a long library stays in the background.
const REST_SHARE = 0.25;
// Two songs of one album at first, so what sounds alike is not the rest of the record. A small library's others follow.
const PER_ALBUM = 2;

const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const sizeOf = (file) => { try { return statSync(file).size; } catch { return null; } };
const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === "EPERM"; }
};
// The process that wrote a lock: one from before this computer started is gone, though its number can be another's now.
const START_MARGIN_MS = 60_000;
const holds = (lock, file) => alive(lock.pid) && (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= Date.now() - os.uptime() * 1000 - START_MARGIN_MS;
const plain = (text) => String(text ?? "").normalize("NFKC").trim().toLowerCase();
const unit = (vector) => { const length = Math.hypot(...vector) || 1; return vector.map((value) => value / length); };

/** Where a song's excerpts begin, in seconds from the start of its file. A short song is heard once, whole. */
export function excerptSpans({ start_ms, end_ms, duration_ms }, { excerpts, excerptSeconds }) {
  const from = start_ms / 1000;
  const length = (Number.isFinite(end_ms) ? end_ms - start_ms : duration_ms ?? 0) / 1000;
  const last = Math.max(0, length - excerptSeconds);
  const starts = excerpts.map((at) => Math.min(last, Math.max(0, length * at - excerptSeconds / 2)));
  return [...new Set(starts.map((at) => Math.round(at * 1000) / 1000))].map((at) => ({ start: from + at, seconds: Math.min(excerptSeconds, length || excerptSeconds) }));
}

/** Exactly the samples a model takes: a shorter excerpt is repeated. Null when there is nothing in it. */
export function fillExcerpt(samples, count) {
  if (!samples.some((value) => value !== 0)) return null;
  return Float32Array.from({ length: count }, (_, n) => samples[n % samples.length]);
}

/**
 * localMusic tells when songs came or went. createEngine, readSound and fetchImpl are the model, the decoder and the
 * network.
 */
export async function createSoundAnalysis({ localMusic, environment = process.env, clock = () => new Date(), model = SOUND_MODELS[DEFAULT_SOUND_MODEL],
  runtime = SOUND_RUNTIME, createEngine = createSoundEngine, readSound = readExcerpts, fetchImpl = globalThis.fetch,
  freeSpace = async (folder) => { const info = await statfs(folder); return info.bavail * info.bsize; } } = {}) {
  const database = await openLocalMusicIndex({ databasePath: localMusicIndexPath(environment) });
  const root = soundAnalysisDirectory(environment);
  const files = {
    lock: path.join(root, "working.lock"), downloads: path.join(root, "downloads"), temporary: path.join(root, "temporary"),
    runtime: path.join(root, `onnxruntime-${runtime.version}`), model: path.join(root, model.id),
    ready: path.join(root, model.id, "ready.json"),
  };
  const token = randomUUID();
  const total = soundDownloadBytes(model, runtime);
  // One vector stands for a song as it was heard: this file, this part of it.
  const HEARD = "t.fingerprint || ':' || t.start_ms || ':' || COALESCE(t.end_ms, '')";
  const HERE = "FROM local_tracks t JOIN local_folders f ON f.folder_id = t.folder_id WHERE t.missing = 0 AND t.problem IS NULL AND f.available = 1";
  const ROW = `SELECT 1 FROM local_analysis a WHERE a.track_id = t.track_id AND a.analyzer = ? AND a.version = ? AND a.fingerprint = ${HEARD}`;
  const by = [model.id, model.version];
  const sql = {
    next: database.prepare(`SELECT t.track_id, t.path, t.start_ms, t.end_ms, t.duration_ms, ${HEARD} AS heard ${HERE} AND NOT EXISTS (${ROW}) ORDER BY t.added_at, t.path, t.start_ms LIMIT ${AT_ONCE}`),
    counts: database.prepare(`SELECT COUNT(*) AS songs, SUM(a.status = 'done') AS heard, SUM(a.status = 'failed' AND a.error <> 'in_cloud') AS failed, SUM(a.error = 'no_decoder') AS undecoded
      FROM local_tracks t JOIN local_folders f ON f.folder_id = t.folder_id
      LEFT JOIN local_analysis a ON a.track_id = t.track_id AND a.analyzer = ? AND a.version = ? AND a.fingerprint = ${HEARD}
      WHERE t.missing = 0 AND t.problem IS NULL AND f.available = 1`),
    put: database.prepare(`INSERT INTO local_analysis(track_id, analyzer, version, status, fingerprint, vector, error, analyzed_at)
      SELECT t.track_id, ?, ?, ?, ?, ?, ?, ? FROM local_tracks t WHERE t.track_id = ?
      ON CONFLICT(track_id, analyzer, version) DO UPDATE SET status = excluded.status, fingerprint = excluded.fingerprint, vector = excluded.vector, error = excluded.error, analyzed_at = excluded.analyzed_at`),
    vectors: database.prepare(`SELECT t.track_id, t.title, t.artist, t.album, t.fingerprint, t.start_ms, a.vector FROM local_analysis a JOIN local_tracks t ON t.track_id = a.track_id
      WHERE a.analyzer = ? AND a.version = ? AND a.status = 'done' AND a.fingerprint = ${HEARD} AND t.missing = 0 AND t.problem IS NULL AND t.folder_id IS NOT NULL`),
    // Tried again each time Moondog opens: a file nothing here could read, as FFmpeg may have come since, and one that
    // was only in iCloud, as it may have been downloaded.
    retry: database.prepare("DELETE FROM local_analysis WHERE analyzer = ? AND status = 'failed' AND error IN ('no_decoder', 'in_cloud')"),
    old: database.prepare("DELETE FROM local_analysis WHERE analyzer = ? AND version <> ?"),
    forget: database.prepare("DELETE FROM local_analysis WHERE analyzer = ?"),
    changes: database.prepare("PRAGMA data_version"),
  };

  const listeners = new Set();
  let closed = false;
  let engine = null;
  let job = null;
  let failure = null;
  let listening = null;
  let wrote = 0;
  let broken = false;
  // Songs the model failed on, by how they were heard, until it is known whether the song or the model is at fault.
  const suspects = new Map();

  const partial = (file) => path.join(files.downloads, `${file.name}.part`);
  const targets = [...runtime.files.map((file) => ({ file, folder: files.runtime })), ...model.files.map((file) => ({ file, folder: files.model }))];
  const isKept = ({ file, folder }) => (file.parts
    ? file.parts.every((part) => sizeOf(path.join(folder, part.name)) === part.to - part.from) : sizeOf(path.join(folder, file.name)) === file.size);
  const ready = () => { const kept = readJson(files.ready); return !broken && kept?.model === model.id && kept.runtime === runtime.version && targets.every(isKept); };
  const holder = () => { const lock = readJson(files.lock); return lock && holds(lock, files.lock) ? lock : null; };
  /** { state: off | downloading | ready, model, download, songs, listening, error }. undecoded counts the failed songs that need FFmpeg. */
  function status() {
    const elsewhere = !job && holder();
    const downloading = job ?? (elsewhere && elsewhere.token !== token && !ready() ? elsewhere : null);
    const row = sql.counts.get(...by);
    return {
      state: downloading ? "downloading" : ready() ? "ready" : "off",
      model: { id: model.id, name: model.name, maker: model.maker, license: { ...model.license } },
      download: { received: job?.received ?? (downloading ? received() : 0), total },
      songs: { total: row.songs, heard: row.heard ?? 0, failed: row.failed ?? 0, undecoded: row.undecoded ?? 0 },
      listening: Boolean(listening), error: failure,
    };
  }
  let timer = null;
  const notify = () => {
    clearTimeout(timer);
    timer = null;
    if (closed) return;
    const now = status();
    for (const listener of [...listeners]) { try { listener(now); } catch { /* A surface's redraw can't stop the work. */ } }
  };
  const notifySoon = () => { timer ??= setTimeout(notify, listening ? NOTIFY_LISTENING_MS : NOTIFY_MS); timer.unref?.(); };

  async function takeLock() {
    await mkdir(root, { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await writeFile(files.lock, JSON.stringify({ pid: process.pid, token }), { flag: "wx", mode: 0o600 });
        return true;
      } catch (error) { if (error?.code !== "EEXIST") throw error; }
      const lock = readJson(files.lock);
      if (lock?.token === token) return true;
      if (lock ? holds(lock, files.lock) : Date.now() - (statSync(files.lock, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 5000) return false;
      await rm(files.lock, { force: true });
    }
    return false;
  }
  const releaseLock = async () => { if (readJson(files.lock)?.token === token) await rm(files.lock, { force: true }); };

  const received = () => targets.reduce((sum, each) => sum + (isKept(each) ? each.file.size : Math.min(each.file.size, sizeOf(partial(each.file)) ?? 0)), 0);

  // Copies the named ranges of a checked file into files of their own, then deletes it.
  async function cut(source, parts, folder, signal) {
    const from = await open(source, "r");
    try {
      const buffer = Buffer.alloc(8 * 1024 ** 2);
      for (const part of parts) {
        const target = path.join(folder, part.name);
        const to = await open(`${target}.tmp`, "w", 0o600);
        try {
          for (let at = part.from; at < part.to;) {
            signal.throwIfAborted();
            const { bytesRead } = await from.read(buffer, 0, Math.min(buffer.length, part.to - at), at);
            if (!bytesRead) throw setupError("setup_verification_failed", "The sound model could not be unpacked. Try again.");
            await to.write(buffer, 0, bytesRead);
            at += bytesRead;
          }
        } finally { await to.close(); }
        await rename(`${target}.tmp`, target);
      }
    } finally { await from.close(); }
    await rm(source, { force: true });
  }

  async function download({ signal }) {
    signal.throwIfAborted();
    const missing = targets.filter((each) => !isKept(each));
    // The weights are there twice while they are cut.
    const needed = missing.reduce((sum, { file }) => sum + file.size * (file.parts ? 2 : 1) - Math.min(file.size, sizeOf(partial(file)) ?? 0), SPACE_MARGIN);
    const free = await freeSpace(root);
    if (free < needed) throw setupError("setup_disk_full", `There is not enough space: ${(needed / 1024 ** 3).toFixed(1)} GB is needed and ${(free / 1024 ** 3).toFixed(1)} GB is free.`, { needed, free });
    let done = targets.reduce((sum, each) => sum + (isKept(each) ? each.file.size : 0), 0);
    for (const { file, folder } of missing) {
      const target = path.join(folder, file.name);
      if (!file.parts || sizeOf(target) !== file.size) {
        await downloadVerified({ ...file, target, partial: partial(file), signal, fetchImpl, onBytes: (bytes) => { job.received = done + bytes; notifySoon(); } });
      }
      if (file.parts) await cut(target, file.parts, folder, signal);
      done += file.size;
    }
    await writeFile(files.ready, `${JSON.stringify({ model: model.id, runtime: runtime.version, at: new Date(clock()).toISOString() })}\n`, { mode: 0o600 });
    await rm(files.downloads, { recursive: true, force: true });
  }

  /** Downloads what is missing and starts listening. Resolves once the download has begun; wait() tells when it ended. */
  async function turnOn() {
    if (job || closed) return status();
    if (ready()) { listen(); return status(); }
    const controller = new AbortController();
    const { signal } = controller;
    // Set before anything is waited for: two windows can ask at once.
    const mine = { controller, received: received() };
    job = mine;
    failure = null;
    const locked = takeLock();
    mine.done = (async () => {
      let held = false;
      try {
        held = await locked;
        if (!held) return;
        await stopListening();
        // A model that kept failing is fetched anew, whatever its files' sizes say.
        if (broken) await Promise.all([files.model, files.runtime].map((folder) => rm(folder, { recursive: true, force: true })));
        broken = false;
        suspects.clear();
        await engine?.close();
        engine = null;
        await download({ signal });
      } catch (error) {
        if (!signal.aborted) {
          const known = typeof error?.code === "string" && error.code.startsWith("setup_");
          failure = { code: known ? error.code : "setup_failed", message: known ? error.message : "The sound model could not be set up. Try again." };
        }
      } finally {
        if (held) await releaseLock();
        job = null;
      }
      if (held && ready()) listen();
      notify();
    })();
    notify();
    if (!await locked) {
      await mine.done;
      throw setupError("setup_busy", "The sound model is already being set up in the other Moondog window or terminal.");
    }
    return status();
  }
  /** Stops a download; what arrived stays, and turning it on again goes on from there. */
  async function cancel() {
    const stopping = job;
    stopping?.controller.abort();
    await stopping?.done;
  }
  /** Stops, and deletes the model and all it heard. */
  async function turnOff() {
    await cancel();
    await stopListening();
    if (!await takeLock()) throw setupError("setup_busy", "The sound model is in use in the other Moondog window or terminal. Close it, then try again.");
    await engine?.close();
    engine = null;
    broken = false;
    suspects.clear();
    sql.forget.run(model.id);
    wrote += 1;
    failure = null;
    await rm(root, { recursive: true, force: true });
    notify();
  }

  const model_ = () => engine ??= createEngine({ model, folder: files.model, runtime: files.runtime });
  async function hear(row, signal) {
    const spans = excerptSpans(row, model);
    const found = await readSound(row.path, spans, { rate: model.sampleRate, temporary: files.temporary, environment, signal });
    const sum = new Float64Array(model.dimensions);
    let heard = 0;
    for (const samples of found) {
      const filled = fillExcerpt(samples, model.sampleRate * model.excerptSeconds);
      if (!filled) continue;
      signal.throwIfAborted();
      const vector = await model_().sound(filled).catch((error) => { throw Object.assign(new Error(String(error?.message ?? error)), { code: "model_failed" }); });
      vector.forEach((value, n) => { sum[n] += value; });
      heard += 1;
    }
    if (!heard) throw Object.assign(new Error("There is no sound in it."), { code: "silent" });
    return Float32Array.from(unit([...sum]));
  }
  const keep = (row, { vector = null, error = null }) => {
    sql.put.run(...by, vector ? "done" : "failed", row.heard, vector && Buffer.from(vector.buffer), error, new Date(clock()).toISOString(), row.track_id);
    wrote += 1;
  };

  /** Listens to every song not heard yet, one after another, until none is left. */
  function listen() {
    if (listening || closed || !ready()) return;
    const controller = new AbortController();
    const { signal } = controller;
    const pause = (ms) => new Promise((resolve) => {
      const wake = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => { clearTimeout(wake); resolve(); }, { once: true });
    });
    const work = async () => {
      if (!sql.next.get(...by) || !await takeLock()) return;
      try {
        // What a converter left behind when Moondog ended in the middle of a song. Only the lock's holder listens.
        await rm(files.temporary, { recursive: true, force: true });
        const waiting = () => sql.next.all(...by).filter((row) => !suspects.has(`${row.track_id}:${row.heard}`));
        for (let rows = waiting(); rows.length && !signal.aborted; rows = rows.length ? rows : waiting()) {
          const row = rows.shift();
          const began = performance.now();
          // Listening to it would download it, and a whole library of them would fill the disk.
          if (await localMusic?.onlyInCloud?.(row.path)) { keep(row, { error: "in_cloud" }); notifySoon(); continue; }
          try {
            keep(row, { vector: await hear(row, signal) });
            // The model works, so those it failed on before are the songs' fault.
            for (const each of suspects.values()) keep(each.row, { error: each.error });
            suspects.clear();
          } catch (error) {
            if (signal.aborted) return;
            // A drive taken away in the middle says nothing about the song: the next scan marks it.
            if (!existsSync(row.path)) return;
            const message = String(error?.message ?? error).slice(0, 300);
            if (error?.code === "model_failed") {
              suspects.set(`${row.track_id}:${row.heard}`, { row, error: message });
              if (suspects.size >= MODEL_FAILURES) {
                broken = true;
                failure = { code: "sound_model_failed", message: "The sound model stopped working. Download it again." };
                return;
              }
            } else keep(row, { error: ["no_decoder", "silent"].includes(error?.code) ? error.code : message });
          }
          notifySoon();
          await pause((performance.now() - began) * REST_SHARE);
        }
      } finally { await releaseLock(); }
    };
    listening = { controller, done: null };
    listening.done = work().catch(() => {}).finally(() => { listening = null; notify(); });
    notifySoon();
  }
  async function stopListening() {
    const stopping = listening;
    stopping?.controller.abort();
    await stopping?.done;
  }

  // Every song's vector in one block, read again only when the index changed, here or in the other process.
  let held = null;
  function vectors() {
    const version = `${sql.changes.get().data_version}:${wrote}`;
    if (held?.version === version) return held;
    const songs = sql.vectors.all(...by).filter((row) => row.vector?.byteLength === model.dimensions * 4);
    const block = new Float32Array(songs.length * model.dimensions);
    songs.forEach((row, n) => {
      block.set(new Float32Array(row.vector.buffer.slice(row.vector.byteOffset, row.vector.byteOffset + row.vector.byteLength)), n * model.dimensions);
      row.vector = null;
    });
    held = { version, songs, block };
    return held;
  }
  function nearest(vector, { limit, skip = () => false }) {
    const { songs, block } = vectors();
    const scores = songs.map((song, n) => {
      let score = 0;
      for (let at = n * model.dimensions, k = 0; k < model.dimensions; k += 1) score += block[at + k] * vector[k];
      return { song, score };
    }).sort((a, b) => b.score - a.score);
    const found = [];
    const held = [];
    const albums = new Map();
    const names = new Set();
    for (const { song, score } of scores) {
      if (found.length >= limit) break;
      if (skip(song)) continue;
      const album = song.album ? plain(song.album) : null;
      const name = JSON.stringify([plain(song.title), plain(song.artist)]);
      if (names.has(name)) continue;
      names.add(name);
      if (album && (albums.get(album) ?? 0) >= PER_ALBUM) { held.push({ id: song.track_id, score }); continue; }
      if (album) albums.set(album, (albums.get(album) ?? 0) + 1);
      found.push({ id: song.track_id, score });
    }
    return [...found, ...held.slice(0, limit - found.length)];
  }

  /** The songs that sound most like one of them, best first: [{ id, score }], or null when that song has not been heard. */
  function similar(id, { limit = 30 } = {}) {
    const { songs, block } = vectors();
    const at = songs.findIndex((song) => song.track_id === id);
    if (at < 0) return null;
    const own = songs[at];
    return nearest(block.subarray(at * model.dimensions, (at + 1) * model.dimensions), { limit,
      skip: (song) => (song.fingerprint === own.fingerprint && song.start_ms === own.start_ms) || (plain(song.title) === plain(own.title) && plain(song.artist) === plain(own.artist)) });
  }
  /** The songs that fit a description, best first. A model that knows only English refuses other scripts instead of giving a poor order. */
  async function describe(text, { limit = 30 } = {}) {
    const words = String(text ?? "").replace(/\s+/gu, " ").trim().slice(0, 500);
    if (!words) throw Object.assign(new Error("Describe the sound to look for."), { code: "sound_words_missing" });
    if (model.englishOnly && /[^\p{Script=Latin}\P{L}]/u.test(words)) throw Object.assign(new Error("The sound model understands only English. Write the description in English and look again."), { code: "sound_words_not_english" });
    if (!ready()) throw Object.assign(new Error("Finding songs by sound is not turned on."), { code: "sound_not_ready" });
    if (!vectors().songs.length) return [];
    return nearest(await model_().words(words), { limit });
  }

  if (ready()) { sql.retry.run(model.id); sql.old.run(model.id, model.version); }
  // Songs that a scan found, and work the other process left, are taken up here.
  let watching = null;
  function watch() {
    if (watching || closed) return;
    const stop = localMusic?.subscribe(({ scanning }) => { if (!scanning) listen(); });
    const again = setInterval(listen, LOOK_AGAIN_MS);
    again.unref?.();
    watching = () => { stop?.(); clearInterval(again); };
    listen();
  }

  return {
    status, turnOn, turnOff, cancel, listen, watch, similar, describe,
    /** Whether any song can be found by its sound now. */
    ready: () => !closed && ready(),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    /** Resolves when the download under way has ended. */
    async downloaded() { await job?.done; return status(); },
    /** Resolves when the download and the listening under way have ended. */
    async wait() { while (job || listening) await (job ?? listening).done; return status(); },
    async close() {
      if (closed) return;
      watching?.();
      closed = true;
      clearTimeout(timer);
      listeners.clear();
      // The song being heard is given up: it is the first one next time.
      listening?.controller.abort();
      await engine?.close();
      await cancel();
      await stopListening();
      database.close();
    },
  };
}
