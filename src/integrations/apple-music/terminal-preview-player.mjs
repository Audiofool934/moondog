// Plays the agent's Apple Music previews from the terminal. Each 30-second preview is
// downloaded to a temporary file and played by the system's own player, one after another.
// A track Moondog made on this Mac, or a song from the listener's own files, plays the same way from where it is.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { access, constants, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { signalWithin } from "../../core/host.mjs";
import { createPlayerNow } from "../../core/listening-now.mjs";
import { levelOf } from "../../core/loudness.mjs";
import { playableFile } from "../local-music/playable-file.mjs";

// Players that play one file without a window and exit at its end, in order of preference.
// None of them may read or write the terminal: the listening room owns it.
const playersWithProgress = [
  { command: "ffplay", args: ["-nodisp", "-autoexit", "-loglevel", "quiet"] },
  { command: "mpv", args: ["--no-video", "--no-terminal"] },
];
const systemPlayers = { darwin: [{ command: "afplay", args: [] }], linux: playersWithProgress };
const longestQueue = 30;
// A library playlist plays as many entries as the application sends it, as the window does.
const longestPlaylist = 50;
const largestPreview = 10 * 1024 * 1024;
// Some routes to Apple's audio host take over 20 seconds for one preview.
const downloadTimeoutMs = 60_000;
const stoppedError = () => Object.assign(new Error("Apple Music playback was stopped."), { name: "AbortError", code: "apple_music_playback_stopped" });

// Only this request's rows belong on its receipt, even if another request appends to the queue.
function firstStartReceipt(sources, timeoutMs) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const failed = [], completed = [];
  let index = 0;
  let settled = false;
  const finish = (started = null, pending = null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve({ started, queued: started || pending ? sources.slice(index + 1) : [], failed: [...failed],
      ...(pending ? { pending } : {}), ...(completed.length ? { completed: [...completed] } : {}) });
  };
  const timer = setTimeout(() => finish(null, sources[index]), timeoutMs);
  return {
    promise,
    waiting: () => !settled,
    playing() { finish(sources[index]); },
    advance(how) {
      if (settled) return;
      if (how === "failed") failed.push(sources[index]);
      if (how === "ended") completed.push(sources[index]);
      if (++index === sources.length) finish();
    },
    cancel() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(stoppedError());
    },
  };
}

// What the room and the agent see of a queued track; a file's path stays here.
const shownTrack = ({ title, artist_credit, catalog_url, generated, local, id, album, artwork_url }) => (generated ? { title, artist_credit: "", generated: true, id }
  : local ? { title, artist_credit, local: true, id, album, artwork_url } : { title, artist_credit, catalog_url });
const absoluteFile = (file) => (typeof file === "string" && path.isAbsolute(file) ? file : null);
const localTrack = (track) => ({ title: String(track.title ?? "").trim(), artist_credit: String(track.artist_credit ?? "").trim(), local: true,
  id: String(track.id ?? ""), album: track.album ?? null, artwork_url: track.artwork_url ?? null, file: absoluteFile(track.file), part: track.part ?? null, loudness: track.loudness ?? null });
// Each player's own way to play at a part of full volume.
const volumeArgs = { ffplay: (level) => ["-af", `volume=${level}`], mpv: (level) => [`--af=lavfi=[volume=${level}]`], afplay: (level) => ["-v", String(level)] };

// The same addresses the website's player accepts.
const https = (value, allowed) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && allowed(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
};
const previewHost = (host) => host === "audio-ssl.itunes.apple.com";
const linkHost = (host) => host === "music.apple.com";

/** The first system player on PATH that can play a preview, or null. */
export async function findSystemPlayer({ platform = process.platform, environment = process.env, confirmStart = false } = {}) {
  const folders = String(environment.PATH ?? "").split(path.delimiter).filter((folder) => path.isAbsolute(folder));
  const candidates = confirmStart && platform === "darwin" ? [...playersWithProgress, ...systemPlayers.darwin] : systemPlayers[platform] ?? [];
  for (const { command, args } of candidates) {
    for (const folder of folders) {
      const file = path.join(folder, command);
      try {
        if (!(await stat(file)).isFile()) continue;
        await access(file, constants.X_OK);
        return { command: file, args };
      } catch {}
    }
  }
  return null;
}

/**
 * The listening room's preview player, or null when this system has no player.
 * play(tracks, { album }) replaces the queue. subscribe(listener) reports a new queue,
 * a song still loading, a song that could not load, each song as it starts, and the
 * end of playback.
 */
export async function createTerminalPreviewPlayer({
  platform,
  environment,
  fetchImpl = globalThis.fetch,
  temporaryRoot = tmpdir(),
  startConfirmationMs = 1500,
} = {}) {
  const player = await findSystemPlayer({ platform, environment });
  if (!player) return null;
  // Prefer audio-clock evidence when the Mac already has FFplay or mpv. Ordinary play still uses afplay.
  const confirmingPlayer = (platform ?? process.platform) === "darwin"
    ? await findSystemPlayer({ platform, environment, confirmStart: true }) ?? player : player;
  const listeners = new Set();
  let folder = null;
  let files = 0;
  let queue = null;
  let child = null;
  let closed = false;
  // What it plays, for the agent: the queue it holds, moved along by its own events.
  const now = createPlayerNow();

  const emit = (event) => {
    now.observe(event);
    for (const listener of listeners) {
      try { listener(event); } catch {}
    }
  };
  const previewTrack = (track) => {
    const title = String(track?.title ?? "").trim();
    const catalog_url = https(track?.catalog_url, linkHost);
    const preview = https(track?.preview_url, previewHost);
    return title && catalog_url && preview ? { title, artist_credit: String(track.artist_credit ?? "").trim(), catalog_url, preview } : null;
  };
  const removeFolder = () => {
    if (folder) rmSync(folder, { recursive: true, force: true });
    folder = null;
  };
  // A process that ends without closing the player still stops the sound and leaves no files.
  const onExit = () => {
    child?.kill();
    removeFolder();
  };
  process.once("exit", onExit);

  const download = async (url, signal) => {
    signal.throwIfAborted();
    folder ??= mkdtempSync(path.join(temporaryRoot, "moondog-previews-"));
    const file = path.join(folder, `${(files += 1)}.m4a`);
    const response = await fetchImpl(url, { signal: signalWithin(downloadTimeoutMs, signal) });
    if (!response.ok || !response.body) throw new Error(`Apple Music answered ${response.status}`);
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      if ((size += chunk.byteLength) > largestPreview) throw new Error("The preview is too large");
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    await writeFile(file, Buffer.concat(chunks));
    return file;
  };

  // Resolves "ended" when the song played to its end, "stopped" when /skip or /stop ended it, and
  // "failed" when the player could not play it (no audio device, an unreadable file).
  const playFile = (file, onStart, confirmStart, level = 1) => new Promise((resolve) => {
    const chosen = confirmStart ? confirmingPlayer : player;
    const backend = path.basename(chosen.command);
    const ffplay = confirmStart && backend === "ffplay";
    const mpv = confirmStart && backend === "mpv";
    const args = ffplay ? ["-nodisp", "-autoexit", "-hide_banner", "-loglevel", "level+info", "-stats"]
      : mpv ? ["--no-video", "--no-input-terminal", "--terminal=yes", "--term-playing-msg=MOONDOG_AUDIO_STARTED", "--term-status-msg="] : chosen.args;
    const playing = spawn(chosen.command, [...args, ...(level < 1 ? volumeArgs[backend]?.(level) ?? [] : []), file], { stdio: ["ignore", mpv ? "pipe" : "ignore", ffplay ? "pipe" : "ignore"] });
    child = playing;
    let started = false, audioStream = false, decoderError = false;
    const start = () => {
      if (!started && child === playing && !playing.killed) { started = true; onStart(); }
    };
    // FFplay reports its audio clock and mpv the playback start. afplay reports neither, so
    // it starts once it runs 300 ms; a bad file or no audio device ends it sooner.
    const progress = ffplay ? playing.stderr : mpv ? playing.stdout : null;
    let survived = null;
    if (progress) {
      let tail = "", lastClock = null;
      progress.setEncoding("utf8").on("data", chunk => {
        const lines = (tail + chunk).split(/[\r\n]/u);
        tail = lines.pop().slice(-512);
        for (const line of lines) {
          if (mpv && line.trim() === "MOONDOG_AUDIO_STARTED") { start(); return; }
          if (!ffplay) continue;
          if (/\[(?:error|fatal|panic)\]/u.test(line)) decoderError = true;
          if (/^\[info\]\s*Stream #\d+:\d+[^:]*: Audio:/u.test(line)) audioStream = true;
          const clock = !started && /^\[info\]\s*(-?\d+(?:\.\d+)?)\s+M-A:\s*[-\d.]+\s+fd=\s*\d+\s+aq=/u.exec(line);
          if (!clock) continue;
          const position = Number(clock[1]);
          if (position > 0 && lastClock !== null && position > lastClock) { start(); return; }
          lastClock = position;
        }
      });
    }
    const finish = (how) => {
      clearTimeout(survived);
      if (child === playing) child = null;
      resolve(how);
    };
    if (!confirmStart) playing.once("spawn", start);
    else if (!progress) playing.once("spawn", () => { survived = setTimeout(start, 300); });
    playing.once("error", () => finish("failed"));
    // FFplay also exits zero on corrupt input. A short, valid file can reach EOF between two clock samples.
    playing.once("close", code => finish(playing.killed ? "stopped"
      : code === 0 && (!ffplay || started || (audioStream && !decoderError)) ? "ended" : "failed"));
  });

  const start = (tracks, { sources, confirmStart, signal } = {}) => {
    const controller = new AbortController();
    const downloads = new Map();
    const receipt = confirmStart ? firstStartReceipt(sources, startConfirmationMs) : null;
    // skip() ends the song playing, or the download of the song about to play.
    const current = { controller, receipt, skipDownload: null, tracks, accepting: true };
    queue = current;
    const abort = () => { if (queue === current && receipt?.waiting()) stop(); };
    if (receipt) signal?.addEventListener("abort", abort, { once: true });
    const confirmation = receipt?.promise.finally(() => signal?.removeEventListener("abort", abort));
    if (receipt && signal?.aborted) { abort(); return confirmation; }
    const fetchFile = (index) => {
      if (!downloads.has(index)) {
        const own = new AbortController();
        const pending = { ready: false, abort: () => own.abort(), skipped: () => own.signal.aborted };
        pending.file = download(tracks[index].preview, AbortSignal.any([controller.signal, own.signal]))
          .catch(() => null)
          .then((file) => { pending.ready = true; return file; });
        downloads.set(index, pending);
      }
      return downloads.get(index);
    };
    // A song kept inside a longer file is cut out of it first, and the copy stays for the next time.
    const cuts = new Map();
    const cutPart = (index) => {
      if (!cuts.has(index)) {
        const own = new AbortController();
        const given = new Promise((resolve) => { AbortSignal.any([controller.signal, own.signal]).addEventListener("abort", () => resolve(null), { once: true }); });
        cuts.set(index, { ready: false, abort: () => own.abort(), skipped: () => own.signal.aborted,
          file: Promise.race([playableFile(tracks[index].part, { environment }).then((found) => found?.file ?? null, () => null), given]) });
      }
      return cuts.get(index);
    };
    void (async () => {
      try {
        for (let index = 0; index < tracks.length; index += 1) {
          const { generated } = tracks[index];
          const song = { track: shownTrack(tracks[index]), position: index + 1, count: tracks.length };
          // Audio already on this computer plays from where it is and outlives the queue.
          const pending = tracks[index].part ? cutPart(index) : tracks[index].file
            ? { ready: true, file: Promise.resolve(tracks[index].file), abort: () => {}, skipped: () => false }
            : fetchFile(index);
          // Even a prefetched or local file waits for its player process to start.
          if (!confirmStart && pending.ready && !generated) now.observe({ type: "loading", position: index + 1 });
          else emit({ type: "loading", ...song });
          current.skipDownload = pending.abort;
          const file = await pending.file;
          current.skipDownload = null;
          if (controller.signal.aborted) break;
          // The next preview downloads while this one plays.
          if (tracks[index + 1]?.part) cutPart(index + 1);
          else if (index + 1 < tracks.length && !tracks[index + 1].file) void fetchFile(index + 1);
          if (!file) {
            // An error, a timeout, or an oversized file; a listener's /skip is not a failure.
            if (!pending.skipped()) emit({ type: "failed", reason: "download", ...song });
            receipt?.advance(pending.skipped() ? "stopped" : "failed");
            continue;
          }
          const how = await playFile(file, () => { receipt?.playing(); emit({ type: "playing", ...song }); }, confirmStart,
            levelOf(tracks[index].loudness, tracks[index - 1]?.loudness, tracks[index + 1]?.loudness));
          // A made track that played to its end, that /skip ended, or that could not play, as the loop
          // back from listening and Moondog's stream count it; /stop aborts the queue first.
          if (!controller.signal.aborted) {
            if (how === "failed") emit({ type: "failed", reason: "decoder", ...song });
            else if (generated) emit({ type: how === "ended" ? "finished" : "skipped", ...song });
            receipt?.advance(how);
          }
          if (!tracks[index].file) await rm(file, { force: true });
          if (controller.signal.aborted) break;
        }
      } finally {
        current.accepting = false;
        await Promise.all([...downloads.values()].map(async (pending) => {
          const file = await pending.file;
          if (file) await rm(file, { force: true });
        }));
        if (queue === current) {
          queue = null;
          emit({ type: "stopped", reason: "ended" });
        }
      }
    })();
    return confirmation;
  };

  const stop = () => {
    if (!queue) return false;
    queue.receipt?.cancel();
    queue.controller.abort();
    queue = null;
    child?.kill();
    child = null;
    emit({ type: "stopped" });
    return true;
  };

  return {
    // A new set of previews replaces the queue and starts from its first song.
    play(tracks, { album, confirmStart = false, signal } = {}) {
      if (confirmStart) signal?.throwIfAborted();
      if (closed) return confirmStart ? { started: null, queued: [], failed: [] } : [];
      const accepted = (Array.isArray(tracks) ? tracks : []).map(source => ({ source, song: previewTrack(source) }))
        .filter(item => item.song).slice(0, longestQueue);
      if (!accepted.length) return confirmStart ? { started: null, queued: [], failed: [] } : [];
      const previews = accepted.map(item => item.song);
      stop();
      emit({
        type: "queue",
        tracks: previews.map(({ title, artist_credit, catalog_url }) => ({ title, artist_credit, catalog_url })),
        album: album?.title
          ? { title: String(album.title), artist_credit: String(album.artist_credit ?? ""), catalog_url: https(album.catalog_url, linkHost) }
          : null,
      });
      const sources = accepted.map(item => item.source);
      return start(previews, { sources, confirmStart, signal }) ?? sources;
    },
    // The player loop reads this same array when the current song ends.
    enqueuePreviews(tracks) {
      if (closed || !queue?.accepting) return null;
      const firstPosition = queue.tracks.length + 1;
      const accepted = tracks.filter((track) => {
        const song = previewTrack(track);
        if (!song) return false;
        queue.tracks.push(song);
        now.appended(song);
        return true;
      });
      if (accepted.length) emit({ type: "append", firstPosition,
        tracks: queue.tracks.slice(firstPosition - 1).map(shownTrack) });
      return accepted;
    },
    // A playlist from the listener's library: Apple Music previews, their own files and tracks Moondog made, in one queue.
    // A song is { title, artist_credit, catalog_url, preview_url }; a file { local: true, id, title, artist_credit, file };
    // a made track { generated: true, id, title, file }.
    playList(tracks, { confirmStart = false, signal } = {}) {
      if (confirmStart) signal?.throwIfAborted();
      if (closed) return confirmStart ? { started: null, queued: [], failed: [] } : [];
      const accepted = (Array.isArray(tracks) ? tracks : []).map(source => {
        const song = source?.generated === true
          ? { title: String(source.title ?? "").trim(), artist_credit: "", generated: true, id: String(source.id ?? ""),
            file: absoluteFile(source.file) }
          : source?.local === true ? localTrack(source) : previewTrack(source);
        return { source, song };
      }).filter(({ song }) => song?.title && (!(song.generated || song.local) || song.file)).slice(0, longestPlaylist);
      if (!accepted.length) return confirmStart ? { started: null, queued: [], failed: [] } : [];
      const songs = accepted.map(item => item.song);
      stop();
      emit({ type: "queue", tracks: songs.map(shownTrack), album: null });
      const sources = accepted.map(item => item.source);
      return start(songs, { sources, confirmStart, signal }) ?? sources;
    },
    // A track Moondog made on this Mac: { id, title, file }, played whole and kept after it ends.
    playGenerated({ id, title, file } = {}) {
      const name = String(title ?? "").trim();
      if (closed || !name || typeof file !== "string" || !path.isAbsolute(file)) return;
      stop();
      const track = { title: name, artist_credit: "", generated: true, id: String(id ?? "") };
      emit({ type: "queue", tracks: [{ title: track.title, artist_credit: "", generated: true, id: track.id }], album: null });
      start([{ ...track, file }]);
    },
    // A made track queued behind the one playing, as Moondog's stream does; with nothing playing, it plays now.
    enqueueGenerated({ id, title, file } = {}) {
      const name = String(title ?? "").trim();
      if (closed || !name || typeof file !== "string" || !path.isAbsolute(file)) return;
      if (!queue?.accepting) return this.playGenerated({ id, title, file });
      queue.tracks.push({ title: name, artist_credit: "", generated: true, id: String(id ?? ""), file });
      now.appended({ title: name, generated: true, id: String(id ?? "") });
    },
    // Ends the song now playing, or still loading; the next one starts after it.
    skip() {
      if (!queue) return false;
      if (child) child.kill();
      else queue.skipDownload?.();
      return true;
    },
    stop,
    // What plays now, as createPlayerNow reads it: null, or { state, song, position, count, next }.
    nowPlaying: () => (closed ? null : now.read()),
    // The song playing and every one after it, for keeping the whole queue in the library.
    remaining: () => (closed ? [] : now.remaining()),
    // Leaving Apple Music stops its previews here, never what plays from this computer.
    holdsCatalogSongs: () => Boolean(queue?.tracks.some((track) => !track.generated && !track.local)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      if (closed) return;
      closed = true;
      stop();
      listeners.clear();
      process.removeListener("exit", onExit);
      removeFolder();
    },
  };
}
