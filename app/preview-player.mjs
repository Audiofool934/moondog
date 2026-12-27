// The room uses the same player interface in a terminal and in the desktop app.
// Audio stays in the window; its events come back so the room can show and control it.
import { createPlayerNow } from "../src/core/listening-now.mjs";
import { appleMusicSongId } from "../src/integrations/apple-music/song-id.mjs";
import { createKeepRecordings, rememberKeepSong } from "./keep-recordings.mjs";

// A track Moondog made and a song from the listener's own files both have an id of this shape.
const generatedTrackId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const startStopped = () => Object.assign(new Error("Playback was stopped before a recording started."),
  { name: "AbortError", code: "apple_music_playback_stopped" });

export function createWindowPreviewPlayer(port) {
  const keepRecordings = createKeepRecordings();
  function windowTrack({ id, ...track }) {
    const catalogId = appleMusicSongId(track);
    const keepRef = track.generated ? keepRecordings.remember(`made:${id}`, { kind: "made", id, title: track.title })
      : track.local ? rememberKeepSong(keepRecordings, { title: track.title, artists: [track.artist_credit], album: track.album, image: track.artwork_url }, "local_id", id)
        : rememberKeepSong(keepRecordings, { title: track.title, artists: [track.artist_credit], image: track.artwork_url },
        "apple_music_id", catalogId);
    return { ...track, keepRef };
  }
  const listeners = new Set();
  const pendingAppends = new Map();
  const outcomeAt = new Map();
  let nextAppend = 0;
  let sequence = 0;
  let queueId = null;
  let pendingStart = null;
  let active = false;
  // Whether the queue sent last holds Apple Music songs, rather than only audio on this computer.
  const fromCatalog = song => !song.generated && !song.local;
  let catalog = false;
  let closed = false;
  // What it plays, for the agent: the queue sent last, moved along by the window's events.
  const now = createPlayerNow();
  const https = (value, host) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.hostname === host ? url.href : null;
    } catch { return null; }
  };
  // The same recordings can start a Library playlist or be appended to an existing queue.
  const playable = (track) => {
    const song = playableSong(track);
    // Its row in the playlist it plays from.
    if (song && typeof track.entry_id === "string") song.entry_id = track.entry_id;
    return song;
  };
  const playableSong = (track) => {
    const title = String(track?.title ?? "").trim();
    if (!title) return null;
    if (track.generated === true) {
      const id = String(track.id ?? "");
      return generatedTrackId.test(id) ? { title, artist_credit: "", generated: true, id, media_url: `moondog-media://generated/${id}`,
        ...(Number.isFinite(track.seconds) && track.seconds > 0 ? { duration_seconds: track.seconds } : {}) } : null;
    }
    if (track.local === true) {
      const id = String(track.id ?? "");
      return generatedTrackId.test(id) ? { title, artist_credit: String(track.artist_credit ?? "").trim(), local: true, id, media_url: `moondog-media://local/${id}`,
        album: track.album ?? null, artwork_url: track.artwork_url ?? null, ...(track.loudness ? { loudness: track.loudness } : {}),
        ...(Number.isFinite(track.seconds) && track.seconds > 0 ? { duration_seconds: track.seconds } : {}) } : null;
    }
    const preview_url = https(track.preview_url, "audio-ssl.itunes.apple.com");
    const catalog_url = https(track.catalog_url, "music.apple.com");
    const nativeId = wholeSongs && appleMusicSongId(track);
    return (preview_url && catalog_url) || nativeId ? { title, artist_credit: String(track.artist_credit ?? "").trim(), preview_url, catalog_url,
      ...(nativeId ? { catalog_id: nativeId } : {}), artwork_url: track.artwork_url,
      ...(typeof track.onFullSongOutcome === "function" ? { observeOutcome: true } : {}) } : null;
  };
  const emit = (event) => {
    for (const listener of listeners) listener(event);
  };
  const rememberOutcome = (source, position) => {
    if (!source.generated && typeof source.onFullSongOutcome === "function") outcomeAt.set(position, source.onFullSongOutcome);
  };
  const beginQueue = () => {
    pendingStart?.cancel(startStopped());
    outcomeAt.clear();
    queueId = ++sequence;
    active = true;
  };
  // Whether the window plays whole songs through MusicKit, as its last check found; until then, previews.
  let wholeSongs = null;
  let nextCapability = 0;
  let capability = null;
  function finishCapability(canPlay) {
    const pending = capability;
    if (!pending) return;
    capability = null;
    clearTimeout(pending.timer);
    for (const finish of pending.waiters) finish(canPlay);
  }
  async function checkWholeSongs({ signal } = {}) {
    signal?.throwIfAborted();
    if (closed) return false;
    if (wholeSongs !== null) return wholeSongs;
    const start = !capability;
    const pending = capability ??= { request: ++nextCapability, waiters: new Set(), timer: null };
    const result = new Promise((resolve, reject) => {
      const finish = canPlay => {
        signal?.removeEventListener("abort", abort);
        resolve(canPlay);
      };
      const abort = () => {
        pending.waiters.delete(finish);
        if (capability === pending && !pending.waiters.size) finishCapability(false);
        reject(signal.reason);
      };
      pending.waiters.add(finish);
      signal?.addEventListener("abort", abort, { once: true });
    });
    if (start) {
      // The native status command has a 20-second deadline; allow its reply to cross the window port.
      pending.timer = setTimeout(() => finishCapability(false), 21_000);
      try { port.postMessage({ type: "preview-capability", request: pending.request }); }
      catch { finishCapability(false); }
    }
    return result;
  }
  // Wait only for the first audible recording in this submitted queue. Later tracks keep their
  // original positions, including duplicate recordings and rows removed while the first loads.
  function waitForStart(rows, signal) {
    const id = queueId;
    const promise = Promise.withResolvers();
    const failed = new Set();
    const removed = new Set();
    let current = 0;
    let received = false;
    const dispose = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      pendingStart = null;
    };
    const finish = (state, startedAs) => {
      const hasCurrent = current < rows.length && !failed.has(current) && !removed.has(current);
      const receipt = { started: state === "playing" && hasCurrent ? rows[current] : null,
        queued: state !== "stopped" && hasCurrent && received ? rows.filter((_, i) => i > current && !removed.has(i) && !failed.has(i)) : [],
        failed: rows.filter((_, i) => failed.has(i)) };
      if (receipt.started && ["full_song", "preview", "made"].includes(startedAs)) receipt.startedAs = startedAs;
      if (state === "pending" && hasCurrent) receipt.pending = rows[current];
      dispose();
      promise.resolve(receipt);
    };
    const cancel = reason => { dispose(); promise.reject(reason); };
    const abort = () => { if (queueId === id) stop(signal.reason); };
    const timer = setTimeout(() => finish("pending"), 5000);
    signal?.addEventListener("abort", abort, { once: true });
    pendingStart = {
      cancel,
      observe(event) {
        if (event.type === "stopped") {
          if (failed.has(current)) finish("stopped");
          else cancel(startStopped());
          return;
        }
        const i = event.position - 1;
        if (!Number.isInteger(i) || i < 0) return;
        // If the first song heard is a later append, none of these original rows is still queued.
        if (i >= rows.length) { if (event.type === "playing") finish("stopped"); return; }
        received = true;
        if (event.type === "removed") { removed.add(i); return; }
        if (event.type === "failed") { failed.add(i); current = i; return; }
        if (event.type === "loading" || event.type === "paused" || event.type === "playing") current = i;
        if (event.type === "playing" && !removed.has(i)) { failed.delete(i); finish("playing", event.startedAs); }
      },
    };
    return promise.promise;
  }

  const receive = ({ data }) => {
    if (data?.type === "preview-appended") {
      const pending = pendingAppends.get(data.request);
      if (pending && pending.queueId === data.id) {
        pendingAppends.delete(data.request);
        pending.resolve(data);
      }
      return;
    }
    if (data?.type === "whole-songs") {
      if (closed || (data.request !== undefined && data.request !== capability?.request)) return;
      wholeSongs = data.canPlay === true;
      finishCapability(wholeSongs);
      return;
    }
    if (closed || queueId === null || data?.type !== "preview-event" || data.id !== queueId) return;
    const event = data.event;
    if (event?.type === "full-song-outcome") {
      const callback = outcomeAt.get(event.position);
      if (!callback || !["completed", "partial", "skipped"].includes(event.outcome)
        || !Number.isSafeInteger(event.heardMs) || event.heardMs <= 0
        || typeof event.at !== "string" || !Number.isFinite(Date.parse(event.at))) return;
      outcomeAt.delete(event.position);
      try { Promise.resolve(callback({ outcome: event.outcome, heardMs: event.heardMs, at: new Date(event.at).toISOString() })).catch(() => {}); }
      catch { /* Recording an outcome must not interrupt the next song. */ }
      return;
    }
    if (event && ["queue", "loading", "playing", "paused", "failed", "removed", "stopped"].includes(event.type)) pendingStart?.observe(event);
    if (event?.type === "removed" || event?.type === "failed") outcomeAt.delete(event.position);
    // A song taken out of Up next changes only what the room reads as queued; the stream hears nothing of it.
    if (event?.type === "removed") { now.observe(event); return; }
    if (!["queue", "loading", "playing", "paused", "finished", "skipped", "failed", "stopped"].includes(event?.type)) return;
    if (event.type === "stopped") { active = false; outcomeAt.clear(); }
    else if (event.type !== "failed") active = true;
    now.observe(event);
    emit(event);
  };
  port.on("message", receive);

  const stop = (reason = startStopped()) => {
    if (!active || closed) return false;
    pendingStart?.cancel(reason);
    port.postMessage({ type: "preview-control", action: "stop", id: queueId });
    // Ignore events already in transit from the queue that was just stopped.
    queueId = null;
    active = false;
    outcomeAt.clear();
    now.clear();
    emit({ type: "stopped" });
    return true;
  };

  // The final song can end while the window's stopped event is still in transit.
  // Let the window confirm the batch before reporting an append or starting an idle player.
  async function appendTracks(items, expectedQueue) {
    if (!items.length) return [];
    const request = ++nextAppend;
    const pending = Promise.withResolvers();
    pendingAppends.set(request, { queueId: expectedQueue, resolve(answer) {
      if (answer.result === "queued" && Array.isArray(answer.added) && Number.isSafeInteger(answer.position) && answer.position > 0) {
        const accepted = items.filter((_, index) => answer.added.includes(index));
        if (queueId === expectedQueue && active && accepted.length) {
          accepted.forEach((item, index) => {
            if (fromCatalog(item.song)) catalog = true;
            now.appended(item.song, answer.position + index);
            rememberOutcome(item.source, answer.position + index);
          });
        }
        return pending.resolve(accepted.map(item => item.source));
      }
      if (answer.result === "idle" && queueId === expectedQueue) {
        active = false;
        outcomeAt.clear();
        now.clear();
        return pending.resolve(null);
      }
      pending.reject(Object.assign(new Error("The Apple Music queue changed before the songs could be added."), { code: "apple_music_queue_changed" }));
    } });
    const timer = setTimeout(() => pending.reject(Object.assign(new Error("The player did not confirm the addition. Check the queue before trying again."),
      { code: "apple_music_queue_unconfirmed" })), 5000);
    try {
      port.postMessage({ type: "preview-enqueue", request, id: expectedQueue, tracks: items.map(item => windowTrack(item.song)) });
      return await pending.promise;
    } finally {
      clearTimeout(timer);
      pendingAppends.delete(request);
    }
  }

  function playQueue(items, { album, confirmStart = false, signal } = {}) {
    if (confirmStart && signal?.aborted) return Promise.reject(signal.reason);
    if (closed || !items.length) return confirmStart ? Promise.resolve({ started: null, queued: [], failed: [] }) : [];
    const rows = items.map(item => item.source);
    const songs = items.map(item => item.song);
    beginQueue();
    items.forEach((item, index) => rememberOutcome(item.source, index + 1));
    catalog = songs.some(fromCatalog);
    now.queued(songs);
    const receipt = confirmStart ? waitForStart(rows, signal) : rows;
    try {
      port.postMessage({ type: "preview", id: queueId, tracks: songs.map(windowTrack), album: album?.title ? {
        title: String(album.title), artist_credit: String(album.artist_credit ?? ""),
        catalog_url: https(album.catalog_url, "music.apple.com"), artwork_url: album.artwork_url,
      } : null });
    } catch (error) {
      queueId = null;
      active = false;
      outcomeAt.clear();
      now.clear();
      if (!confirmStart) throw error;
      pendingStart?.cancel(error);
    }
    return receipt;
  }
  return {
    supportsFullSongOutcomes: true,
    play(tracks, options) {
      const items = (Array.isArray(tracks) ? tracks : []).map(source => ({ source, song: playable(source) }))
        .filter(item => item.song && !item.song.generated).slice(0, 30);
      return playQueue(items, options);
    },
    // A Library playlist can mix catalog recordings, the listener's own files and tracks Moondog made.
    playList(tracks, options) {
      const items = (Array.isArray(tracks) ? tracks : []).map(source => ({ source, song: playable(source) })).filter(item => item.song).slice(0, 50);
      return playQueue(items, options);
    },
    // A track Moondog made on this Mac. The window asks main for it by id through moondog-media:,
    // so its path never reaches the page.
    playGenerated({ id, title, seconds } = {}) {
      const name = String(title ?? "").trim();
      if (closed || !name || !generatedTrackId.test(String(id ?? ""))) return;
      beginQueue();
      catalog = false;
      now.queued([{ title: name, generated: true, id }]);
      port.postMessage({
        type: "preview", id: queueId,
        tracks: [windowTrack({ title: name, artist_credit: "", generated: true, id, media_url: `moondog-media://generated/${id}`,
          ...(Number.isFinite(seconds) && seconds > 0 ? { duration_seconds: seconds } : {}) })],
        album: null,
      });
    },
    // A made track queued behind the one playing, as Moondog's stream does; with nothing playing, it plays now.
    enqueueGenerated({ id, title, seconds } = {}) {
      if (!active || queueId === null) return this.playGenerated({ id, title, seconds });
      this.enqueue({ generated: true, id, title, seconds });
    },
    // Append without starting or replacing playback, even if the current track is paused.
    enqueue(track, { confirm = false } = {}) {
      if (closed || !active || queueId === null) return false;
      const song = playable(track);
      if (!song) return false;
      // The Library reports a result to the listener. Wait for the window to accept this exact row.
      if (confirm) return appendTracks([{ source: track, song }], queueId).then(accepted => Boolean(accepted?.length));
      if (!song.generated && typeof track.onFullSongOutcome === "function") {
        // The window supplies the real position, including appends whose replies are still in flight.
        void appendTracks([{ source: track, song }], queueId).catch(() => {});
        return true;
      }
      if (fromCatalog(song)) catalog = true;
      now.appended(song);
      port.postMessage({ type: "preview-enqueue", id: queueId, track: windowTrack(song) });
      return true;
    },
    // null means there is no queue to append to. Otherwise return the songs that joined it.
    enqueuePreviews(tracks) {
      if (closed) return [];
      if (!active || queueId === null) return null;
      const items = tracks.map(source => ({ source, song: playable(source) })).filter(item => item.song && !item.song.generated);
      return appendTracks(items, queueId);
    },
    skip() {
      if (!active || closed) return false;
      port.postMessage({ type: "preview-control", action: "skip", id: queueId });
      return true;
    },
    stop,
    // What plays now, as createPlayerNow reads it: null, or { state, song, position, count, next }.
    nowPlaying: () => (closed ? null : now.read()),
    recordingForKeep: ref => closed ? null : keepRecordings.get(ref),
    // The song playing and every one after it, for keeping the whole queue in the library.
    remaining: () => (closed ? [] : now.remaining()),
    // Leaving Apple Music stops its songs here, never what plays from this computer.
    holdsCatalogSongs: () => active && catalog,
    wholeSongs: () => wholeSongs === true,
    checkWholeSongs,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      if (closed) return;
      finishCapability(false);
      stop();
      closed = true;
      for (const pending of pendingAppends.values()) pending.resolve({ result: "closed" });
      listeners.clear();
      port.removeListener("message", receive);
    },
  };
}
