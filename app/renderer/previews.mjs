// The Apple Music songs the agent plays when Spotify isn't there, the listener's own music files, and the
// tracks Moondog makes on this Mac. Audio lives in the window; every
// change goes back to the core, which reports it as the terminal's player would. When the Apple Music
// helper can play the catalog (native/music.swift, through MusicKit), the same queue plays whole
// songs; until it can, or if it fails, the window plays 30-second previews as before.
import { levelOf } from "../../src/core/loudness.mjs";
import { COUNTED_PLAY_MS } from "../../src/core/play-follower.mjs";
import { appleMusicSongId } from "../../src/integrations/apple-music/song-id.mjs";

const allowed = (value, host) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (typeof host === "string" ? url.hostname === host : host(url.hostname)) ? url.href : null;
  } catch { return null; }
};
// Apple's image host serves any size; the cover is drawn at 288 points.
const artwork = (url) => {
  const safe = allowed(url, (host) => host.endsWith(".mzstatic.com"));
  return safe ? safe.replace(/\/\d+x\d+bb\.(jpg|png|webp)$/u, "/600x600bb.$1") : null;
};

// A track Moondog made on this Mac, which main serves by its id and nothing else.
const generatedMedia = (value) => /^moondog-media:\/\/generated\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
  .test(String(value ?? "")) ? value : null;

// A song from the listener's own files, and its cover, which main also serves by id.
const localMedia = (value) => /^moondog-media:\/\/local\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(String(value ?? "")) ? value : null;
const localCover = (value) => /^moondog-media:\/\/local\/cover\/[0-9a-f]{40}\.(?:jpg|png|webp)$/u.test(String(value ?? "")) ? value : null;

// The system's media controls can't open Moondog's own addresses, so they are handed the picture itself.
let drawn = { image: null, src: null };
function drawnCover(address) {
  if (drawn.image !== address) {
    drawn = { image: address, src: new Promise((resolve) => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.addEventListener("load", () => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 300, height: 300 });
        const side = Math.min(image.naturalWidth, image.naturalHeight);
        canvas.getContext("2d").drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 300, 300);
        try { resolve(canvas.toDataURL("image/jpeg", 0.85)); } catch { resolve(null); }
      }, { once: true });
      image.addEventListener("error", () => resolve(null), { once: true });
      image.src = address;
    }) };
  }
  return drawn.src;
}

// Its cover, which main draws from the track's receipt in characters (src/integrations/stable-audio/cover.mjs).
const coverOf = (media) => (media ? `${media}/cover.svg` : null);

// Decode a track the same way whether it starts a playlist or joins one already playing.
function readTrack(track, ...rest) {
  const read = readSong(track, ...rest);
  if (read && typeof track.entry_id === "string") read.entryId = track.entry_id;
  return read;
}
function readSong(track, albumArt, wholeSongs, keepSentPosition) {
  const title = String(track?.title ?? "");
  if (!title) return null;
  if (track.generated === true) {
    const media = generatedMedia(track.media_url);
    return media ? { title, artist_credit: "", preview_url: media, catalog_url: null, image: coverOf(media), generated: true, keepRef: track.keepRef,
      generated_id: media.split("/").at(-1), duration_seconds: Number.isFinite(track.duration_seconds) ? track.duration_seconds : null } : null;
  }
  if (track.local === true) {
    const media = localMedia(track.media_url);
    return media ? { title, artist_credit: String(track.artist_credit ?? ""), album: track.album ?? null, preview_url: media, catalog_url: null, local: true,
      local_id: media.split("/").at(-1), loudness: track.loudness ?? null, image: localCover(track.artwork_url) ?? artwork(track.artwork_url), keepRef: track.keepRef,
      duration_seconds: Number.isFinite(track.duration_seconds) ? track.duration_seconds : null } : null;
  }
  const preview = allowed(track.preview_url, "audio-ssl.itunes.apple.com");
  const catalog_id = appleMusicSongId(track);
  // If capability changed in transit, fail the sent recording at its original position.
  // New appends are acknowledged individually and may be declined outright.
  const sentNative = keepSentPosition && track.catalog_id === catalog_id;
  return preview || (catalog_id && (wholeSongs || sentNative)) ? { title, artist_credit: String(track.artist_credit ?? ""), preview_url: preview,
    catalog_id, catalog_url: allowed(track.catalog_url, "music.apple.com"), image: artwork(track.artwork_url ?? albumArt), keepRef: track.keepRef,
    observeOutcome: track.observeOutcome === true } : null;
}

// The next song kept on this computer is opened this long before it is due, so that it starts at once: one that a
// window can't play as it is has to be converted first.
const READY_AHEAD_S = 30;
// A change of volume in the middle of a song is spread over this long, since a jump can be heard as a tick.
const FADE_MS = 120;

// How long a press of play or pause outranks the helper's reports that were already on their way.
const HOLD_MS = 1500;
// Skips the helper has not reported yet count for this long.
const SKIPS_MS = 3000;
// The MusicKit helper samples every five seconds and itself allows seven seconds to recognize the end.
const END_WINDOW_MS = 7000;

// Count only position changes that the elapsed clock can explain. A seek starts a new baseline.
function sampleHearing(play, message, at) {
  const position = message.positionMs;
  const last = play.sample;
  if (!Number.isFinite(position) || position < 0) { play.sample = null; return; }
  if (last) {
    const moved = position - last.position;
    const elapsed = Math.max(0, at - last.at);
    if (moved < -1000 || moved > elapsed + 1000 || (!last.playing && moved > 1000)) play.continuous = false;
    else if (last.playing && moved > 0) play.heardMs += Math.min(moved, elapsed);
  }
  if (Number.isFinite(message.song?.durationMs) && message.song.durationMs > 0) play.duration = message.song.durationMs;
  play.sample = { at, position, playing: message.status === "playing" };
}

export function createPreviews({ send, onChange }) {
  let audio = new Audio();
  let audioPlaying = false;
  const session = "mediaSession" in navigator ? navigator.mediaSession : null;
  let queue = [];
  let index = 0;
  let id = null;
  let failures = 0;
  // "full" while the helper plays whole songs, "preview" while this window plays previews.
  let mode = "preview";
  const bridge = window.moondogApp?.appleMusic ?? null;
  const full = { status: null, state: null, observedAt: 0, started: false, reported: "", token: null };
  let lastCapabilityCheck = 0;
  const playable = (track, art, keepSentPosition = false) => readTrack(track, art, full.status?.canPlay === true, keepSentPosition);
  let nativeRun = 0;
  let hearing = null;
  // The songs the helper plays now, as positions in the queue: a playlist from the listener's library mixes
  // catalog songs with tracks Moondog made, so the helper plays each run of songs and the window each made track.
  let run = { start: 0, end: 0 };

  const current = () => queue[index] ?? null;
  function finishHearing(reason, at = Date.now(), nextPositionMs = 0) {
    const play = hearing;
    hearing = null;
    if (!play || play.heardMs < 2000) return;
    let heardMs = play.heardMs;
    let completed = false;
    if (reason !== "skip" && !play.skipRequested && play.continuous && play.sample && play.duration) {
      const last = play.sample;
      const left = Math.max(0, play.duration - last.position);
      const elapsed = Math.max(0, at - last.at - nextPositionMs);
      // Between the final tick and the next song (or the helper's ended report) only the remaining
      // tail can have played. A pause, a jump near the end, or a short sample cannot fill it in.
      if (left <= END_WINDOW_MS && (left === 0 || (last.playing && elapsed <= END_WINDOW_MS && left <= elapsed + 250))) {
        const total = heardMs + Math.min(left, elapsed);
        if (total >= play.duration - Math.min(END_WINDOW_MS, play.duration * 0.1)) {
          completed = true;
          heardMs = Math.min(total, play.duration);
        }
      }
    }
    // A bare end notification can follow a failed or unavailable item. Only measured listening can establish its end.
    if (!completed && reason === "end" && !play.skipRequested) return;
    const outcome = completed ? "completed" : heardMs < COUNTED_PLAY_MS ? "skipped" : "partial";
    send({ type: "preview-event", id, event: { type: "full-song-outcome", position: play.index + 1,
      outcome, heardMs: Math.round(heardMs), at: new Date(at).toISOString() } });
  }
  function hearNative(message) {
    const at = Date.now();
    const position = run.start + message.index;
    const track = Number.isInteger(message.index) && position >= run.start && position < run.end ? queue[position] : null;
    const matches = track && !track.removed && message.song?.id === track.catalog_id;
    if (message.status === "ended") {
      // MusicKit can report the last item, an empty queue, or the first item wrapped back to zero.
      if (message.song && (!matches || (hearing && position !== hearing.index && (position > hearing.index || message.positionMs >= 1000)))) {
        hearing = null;
        return;
      }
      if (hearing && matches && position === hearing.index && message.positionMs >= hearing.sample?.position) {
        sampleHearing(hearing, message, at);
      }
      finishHearing("end", at);
      return;
    }
    if (!matches || !["playing", "paused"].includes(message.status)) {
      if (hearing && matches && ["seekingForward", "seekingBackward"].includes(message.status)) {
        hearing.sample = null;
        hearing.continuous = false;
      } else hearing = null;
      return;
    }
    if (hearing && hearing.index !== position) finishHearing("change", at, message.positionMs);
    if (!hearing && track.observeOutcome) {
      // Retire this position on its first visit. Going back to it is a replay.
      track.observeOutcome = false;
      hearing = { index: position, heardMs: 0, continuous: true, sample: null };
    }
    if (!hearing) return;
    // A native restart or repeat may arrive without an in-window Previous command.
    if (message.positionMs < 1000 && hearing.sample?.position > message.positionMs + 3000) { hearing = null; return; }
    sampleHearing(hearing, message, at);
  }
  // A song taken out of Up next keeps its place in the queue, so the helper's and the core's positions still
  // match; playing passes over it. The song after a position, or the one before it, that still plays.
  const following = (from) => { let at = from + 1; while (at < queue.length && queue[at].removed) at += 1; return at; };
  const preceding = (from) => { let at = from - 1; while (at > 0 && queue[at].removed) at -= 1; return Math.max(0, at); };
  // "stopped" says why: "ended" when the list ran out or was skipped past, so what follows on another player can start.
  const report = (type, reason) => {
    const track = current();
    if (id === null || !track) return;
    send({ type: "preview-event", id, event: { type, ...(reason ? { reason } : {}),
      ...(type === "playing" ? { startedAs: track.generated ? "made" : track.local ? "full_song" : mode === "full" ? "full_song" : "preview" } : {}),
      track: track.generated ? { title: track.title, artist_credit: "", generated: true, id: track.generated_id }
      : track.local ? { title: track.title, artist_credit: track.artist_credit, local: true, id: track.local_id }
      : { title: track.title, artist_credit: track.artist_credit, catalog_url: track.catalog_url }, position: index + 1, count: queue.length } });
  };
  const describe = () => {
    const track = current();
    if (session && track) {
      session.metadata = new MediaMetadata({ title: track.title, artist: track.generated ? "Moondog" : track.artist_credit, album: track.album ?? "",
        artwork: track.image && !track.generated && !localCover(track.image) ? [{ src: track.image, sizes: "600x600", type: "image/jpeg" }] : [] });
      if (localCover(track.image)) void drawnCover(track.image).then((src) => {
        if (src && current() === track && session.metadata) session.metadata.artwork = [{ src, sizes: "300x300", type: "image/jpeg" }];
      });
      session.playbackState = audioPlaying && !audio.paused ? "playing" : "paused";
    }
    onChange();
  };
  const levelAt = (position) => {
    const before = position > 0 ? queue[preceding(position)] : null;
    return levelOf(queue[position]?.loudness, before?.loudness, queue[following(position)]?.loudness);
  };
  let fading = null;
  const fadeTo = (level) => {
    clearInterval(fading);
    const element = audio;
    const from = element.volume;
    const since = performance.now();
    fading = setInterval(() => {
      const part = Math.min(1, (performance.now() - since) / FADE_MS);
      element.volume = from + (level - from) * part;
      if (part === 1) clearInterval(fading);
    }, 4);
  };
  // The song after the one playing, already opened: { track, element }.
  let ready = null;
  const open = (track) => {
    const element = new Audio();
    element.preload = "auto";
    element.src = track.preview_url;
    return element;
  };
  const shut = (element) => { element.pause(); element.removeAttribute("src"); element.load(); };
  const dropReady = () => { if (ready) shut(ready.element); ready = null; };
  const makeReady = () => {
    const next = queue[following(index)] ?? null;
    if (ready && ready.track !== next) dropReady();
    if (ready || !next || !(next.local || next.generated) || !(audio.duration - audio.currentTime < READY_AHEAD_S)) return;
    ready = { track: next, element: open(next) };
  };
  const load = (position) => {
    index = Math.max(0, Math.min(queue.length - 1, position));
    audioPlaying = false;
    current().observeOutcome = false;
    if (!current().preview_url) {
      report("failed");
      return following(index) < queue.length ? playAt(following(index)) : finish();
    }
    // Events already queued by the previous file belong to its occurrence, even if the same
    // URL is requested again. Give the next file its own element before retiring the old one.
    const previous = audio;
    const opened = ready?.track === current() && !ready.element.error ? ready.element : null;
    if (opened) ready = null; else dropReady();
    audio = opened ?? open(current());
    clearInterval(fading);
    audio.volume = levelAt(index);
    observeAudio(audio);
    if (previous.src) shut(previous);
    report("loading");
    void audio.play().catch(() => {});
    describe();
  };
  // The end of the run of catalog songs that starts at a position.
  const runEnd = (position) => {
    // MusicKit can silently omit an unavailable ID from a batch. Try each previewless recording on its own.
    if (!queue[position].preview_url) return position + 1;
    const ids = new Set();
    let end = position;
    // The helper returns the first position matching its current catalog ID.
    // Start another run at a repeated ID so each occurrence has an unambiguous position.
    while (end < queue.length && !queue[end].removed && queue[end].preview_url) {
      const songId = queue[end].catalog_id;
      if (!songId || ids.has(songId)) break;
      ids.add(songId);
      end += 1;
    }
    return end;
  };
  const fallBack = (token, stopHelper = true) => {
    if (mode !== "full" || full.token !== token) return;
    hearing = null;
    mode = "preview";
    full.state = null;
    full.token = null;
    if (stopHelper) void bridge({ type: "stop" }).catch(() => {});
    load(index);
  };
  // Plays the queue from a position: a catalog song through the helper while it plays whole songs, with the
  // songs after it up to the next made track; anything else in this window.
  const playAt = (position) => {
    hearing = null;
    index = Math.max(0, Math.min(queue.length - 1, position));
    if (queue[index].removed) index = following(index) < queue.length ? following(index) : preceding(index);
    const track = current();
    if (bridge && full.status?.canPlay === true && track.catalog_id) {
      audio.pause();
      run = { start: index, end: runEnd(index) };
      mode = "full";
      const token = `${id}:${++nativeRun}`;
      Object.assign(full, { state: null, started: false, reported: "", hold: null, skipped: null, token });
      report("loading");
      // A helper that can't play this run stops whatever it began and hands the run to the previews.
      void bridge({ type: "play", ids: queue.slice(run.start, run.end).map(each => each.catalog_id), start: 0, token })
        .then(answer => {
          if (answer?.error === "helperExited" && full.token === token) helperExited();
          else if (answer?.error) fallBack(token);
        }, () => fallBack(token));
      onChange();
      return;
    }
    if (mode === "full") void bridge?.({ type: "stop" });
    mode = "preview";
    full.state = null;
    full.token = null;
    load(index);
  };
  // After the helper's run, the queue goes on with the made track after it, or ends.
  const afterRun = () => (following(run.end - 1) < queue.length ? playAt(following(run.end - 1)) : finish());
  const stop = (notify = true, reason = null) => {
    if (!queue.length) return;
    hearing = null;
    if (notify) report("stopped", reason);
    queue = [];
    id = null;
    if (mode === "full") void bridge?.({ type: "stop" });
    mode = "preview";
    full.state = null;
    full.token = null;
    audioPlaying = false;
    dropReady();
    shut(audio);
    if (session) { session.metadata = null; session.playbackState = "none"; }
    onChange();
  };

  const finish = () => stop(true, "ended");

  function observeAudio(element) {
    const on = (type, handler) => element.addEventListener(type, () => {
      if (element === audio && mode === "preview" && current()) handler();
    });
    const reportAudio = state => {
      audioPlaying = state === "playing";
      if (audioPlaying) failures = 0;
      report(state);
      describe();
    };
    on("playing", () => { if (!element.paused) reportAudio("playing"); });
    on("waiting", () => { if (!element.paused) reportAudio("loading"); });
    on("pause", () => { if (element.paused && !element.ended) reportAudio("paused"); });
    on("timeupdate", () => { makeReady(); onChange(); });
    on("ended", () => {
      if (current()?.generated) report("finished");
      return following(index) < queue.length ? playAt(following(index)) : finish();
    });
    on("error", () => {
      report("failed");
      // Three consecutive load failures end this queue.
      if (++failures < 3 && following(index) < queue.length) playAt(following(index));
      else finish();
    });
  }
  function helperExited() {
    lastCapabilityCheck++;
    full.status = null;
    send({ type: "whole-songs", canPlay: false });
    if (mode !== "full" || !queue.length) { onChange(); return; }
    if (full.started && current()?.preview_url) {
      // Do not restart an already heard recording from its preview, or relaunch the exited
      // helper just to stop it.
      mode = "preview";
      stop();
    } else fallBack(full.token, false);
  }
  // Native capability also changes when the helper exits during a preview or between queues.
  window.moondogApp?.onAppleMusic?.((message) => {
    if (message?.type === "exited") { helperExited(); return; }
    if (mode !== "full" || !queue.length) return;
    if (message?.type !== "state" || message.token !== full.token) return;
    if (["playing", "paused"].includes(message.status)) {
      const at = run.start + message.index;
      // The helper reports its index in the submitted catalog IDs. If it also supplies
      // an ID, the two must agree before this native state can identify our recording.
      if (!Number.isInteger(message.index) || at < run.start || at >= run.end ||
          (message.song?.id && message.song.id !== queue[at]?.catalog_id)) {
        hearing = null;
        return;
      }
    }
    // A report the helper sent before a pause or resume took hold still has the old status, so for a
    // moment after the listener's own press the window keeps what they chose.
    const held = full.hold && Date.now() < full.hold.until && ["playing", "paused"].includes(message.status) && message.status !== full.hold.status;
    if (!held) hearNative(message);
    if (message.status === "ended") { afterRun(); return; }
    if (held) message = { ...message, status: full.hold.status, positionMs: full.state?.positionMs ?? message.positionMs };
    full.state = message;
    full.observedAt = Date.now();
    if (Number.isInteger(message.index)) index = Math.max(run.start, Math.min(run.end - 1, run.start + message.index));
    // The helper reached a song taken out after its run was loaded: the queue goes on past it.
    if (queue[index]?.removed) { following(index) < queue.length ? playAt(following(index)) : finish(); return; }
    if (full.skipped && index >= full.skipped.to) full.skipped = null;
    const key = `${message.status}|${index}`;
    if (key !== full.reported) {
      full.reported = key;
      if (message.status === "playing") { full.started = true; failures = 0; report("playing"); }
      else if (message.status === "paused") report("paused");
      // Stopped after it started is the end of the queue.
      else if (message.status === "stopped" && full.started) { afterRun(); return; }
    }
    onChange();
  });
  const fullState = () => full.state?.song ?? null;
  // The next eight songs that still play, each with its place in the queue for jumping to it or taking it out, and how
  // many more wait after them.
  function upNext() {
    const ahead = queue.map((item, position) => ({ item, position })).slice(index + 1).filter(({ item }) => !item.removed);
    return { next: ahead.slice(0, 8).map(({ item, position }) => ({ title: item.title, artists: item.artist_credit ? [item.artist_credit] : [], image: item.image, album: item.album ?? null, position,
      ...(item.generated ? { generated: true } : {}) })), ...(ahead.length > 8 ? { further: ahead.length - 8 } : {}) };
  }
  const fullPlaying = () => full.state?.status === "playing";

  if (session) {
    session.setActionHandler("play", () => api.toggle());
    session.setActionHandler("pause", () => api.toggle());
    session.setActionHandler("nexttrack", () => api.next());
    session.setActionHandler("previoustrack", () => api.previous());
  }

  const api = {
    receive(message) {
      if (message.type === "preview-capability") {
        if (Number.isSafeInteger(message.request) && message.request > 0) void api.check("check", message.request);
        return;
      }
      if (message.type === "preview") {
        const tracks = (Array.isArray(message.tracks) ? message.tracks : []).map(track => playable(track, message.album?.artwork_url, true)).filter(Boolean);
        // Tell the core when the window cannot load the queue it sent.
        if (!tracks.length) { send({ type: "preview-event", id: message.id, event: { type: "stopped" } }); return; }
        if (queue.length) stop();
        queue = tracks;
        failures = 0;
        id = message.id;
        index = 0;
        report("queue");
        playAt(0);
        // A check that failed for a passing reason (the helper was slow, or went away) is asked again for the next queue.
        if (mode === "preview" && full.status?.error && full.status.error !== "unavailable") void api.check();
      }
      if (message.type === "preview-enqueue") {
        const matches = id !== null && message.id === id;
        if (Array.isArray(message.tracks)) {
          const added = [];
          const position = queue.length + 1;
          if (matches) {
            message.tracks.forEach((value, index) => {
              const track = playable(value);
              if (track) { queue.push(track); added.push(index); }
            });
            if (added.length) onChange();
          }
          send({ type: "preview-appended", request: message.request, id: message.id,
            result: matches ? "queued" : id === null ? "idle" : "changed", position, added });
        } else if (matches) {
          const track = playable(message.track);
          if (track) { queue.push(track); onChange(); }
        }
      }
      if (message.type === "preview-control" && message.id === id) {
        if (message.action === "skip") api.next();
        if (message.action === "stop") stop(false);
      }
    },
    active: () => queue.length > 0,
    // Whether whole songs can play: asks the helper, or asks the listener first when they chose to.
    async check(command = "check", request) {
      if (!bridge && request === undefined) return null;
      const sequence = ++lastCapabilityCheck;
      let status = null;
      try { status = await bridge?.({ type: command }) ?? null; } catch { /* The helper is unavailable. */ }
      if (sequence !== lastCapabilityCheck) return full.status;
      full.status = status;
      // The core searches the listener's own storefront, so its songs are ones the helper can play.
      if (typeof full.status?.storefront === "string") send({ type: "storefront", code: full.status.storefront });
      // The agent tells the listener what they hear, so the core learns whether whole songs play.
      send({ type: "whole-songs", canPlay: full.status?.canPlay === true, ...(request === undefined ? {} : { request }) });
      if (mode === "full" && full.status?.canPlay !== true) fallBack(full.token);
      onChange();
      return full.status;
    },
    fullStatus: () => (bridge ? full.status : null),
    toggle() {
      if (!queue.length) return;
      // Until the helper reports this queue, there is nothing of it to pause.
      if (mode === "full" && !full.state) return;
      if (mode === "full") {
        const playing = fullPlaying();
        void bridge({ type: playing ? "pause" : "resume" });
        // A requested resume cannot confirm that an as-yet-unheard recording has started.
        if (!full.started) return;
        full.hold = { status: playing ? "paused" : "playing", until: Date.now() + HOLD_MS };
        if (full.state) full.state = { ...full.state, status: playing ? "paused" : "playing", positionMs: api.state()?.progressMs ?? 0 };
        full.observedAt = Date.now();
        onChange();
        return;
      }
      if (audio.paused) void audio.play().catch(() => {});
      else audio.pause();
    },
    next() {
      if (!queue.length) return;
      if (mode === "full") {
        // Pressed again before the helper told of the first skip, it goes on from where that one leads.
        const from = full.skipped && Date.now() < full.skipped.until ? full.skipped.to : index;
        // Past the run's last song the queue goes on with the made track after it, or ends, as it does for previews;
        // a song taken out after the run was loaded is passed over. A song still loading has nothing to skip in the helper.
        if (!full.state || from + 1 >= run.end || queue[from + 1].removed) {
          finishHearing("skip");
          return following(from) < queue.length ? playAt(following(from)) : finish();
        }
        full.skipped = { to: from + 1, until: Date.now() + SKIPS_MS };
        const play = hearing;
        if (play) play.skipRequested = true;
        return void bridge({ type: "next" }).then(answer => {
          if (!answer?.error) return;
          full.skipped = null;
          if (play) play.skipRequested = false;
        });
      }
      if (following(index) < queue.length) return playAt(following(index));
      // A made track skipped past the end of its queue: Moondog's stream moves on once its next track is made.
      if (current()?.generated) report("skipped");
      finish();
    },
    stop() { stop(); },
    // The listener turned even loudness on or off: the song playing changes with it.
    evenOut(on) {
      let changed = false;
      for (const { loudness } of queue) if (loudness && loudness.on !== on) { loudness.on = on; changed = true; }
      if (changed && mode === "preview") fadeTo(levelAt(index));
    },
    seek(ms) {
      if (!queue.length || !Number.isFinite(ms)) return;
      if (mode === "full") {
        if (!full.state) return;
        if (ms < 1000 && hearing?.sample?.position > 3000) hearing = null;
        if (hearing) { hearing.sample = null; hearing.continuous = false; }
        void bridge({ type: "seek", ms: Math.max(0, ms) });
        if (full.state) { full.state = { ...full.state, positionMs: Math.max(0, ms) }; full.observedAt = Date.now(); }
      } else audio.currentTime = Math.max(0, ms / 1000);
      onChange();
    },
    previous() {
      if (!queue.length) return;
      if (mode === "full") {
        if (!full.state) return;
        hearing = null;
        full.skipped = null;
        // At the run's first song, early on, back goes to the made track before it.
        if (index === run.start && index > 0 && (api.state()?.progressMs ?? 0) < 3000) return playAt(preceding(index));
        return void bridge({ type: "previous" });
      }
      audio.currentTime > 3 || index === 0 ? (audio.currentTime = 0) : playAt(preceding(index));
    },
    // A song in Up next, by its place in the queue: it plays now, past the ones before it.
    jump(position) {
      if (!queue.length || !Number.isInteger(position) || position <= index || position >= queue.length || queue[position].removed) return;
      finishHearing("skip");
      playAt(position);
    },
    // A song taken out of Up next. The one playing stays.
    remove(position) {
      if (!Number.isInteger(position) || position <= index || position >= queue.length || queue[position].removed) return;
      queue[position].removed = true;
      send({ type: "preview-event", id, event: { type: "removed", position: position + 1 } });
      onChange();
    },
    state() {
      const track = current();
      if (!track) return null;
      if (mode === "full") {
        const song = fullState();
        const playing = fullPlaying();
        const progressMs = (full.state?.positionMs ?? 0) + (playing ? Date.now() - full.observedAt : 0);
        return { title: song?.title ?? track.title, artists: [song?.artist ?? track.artist_credit].filter(Boolean), keepRef: track.keepRef, entryId: track.entryId,
          image: artwork(song?.artwork) ?? track.image, link: allowed(song?.link, "music.apple.com") ?? track.catalog_url, album: song?.album ?? null, full: true,
          playing, progressMs: song?.durationMs ? Math.min(progressMs, song.durationMs) : progressMs, durationMs: song?.durationMs ?? null,
          ...upNext() };
      }
      return { title: track.title, artists: track.artist_credit ? [track.artist_credit] : [], image: track.image, link: track.catalog_url, keepRef: track.keepRef, entryId: track.entryId,
        ...(track.generated ? { generated: true } : {}), ...(track.local ? { file: true, album: track.album } : {}),
        playing: audioPlaying && !audio.paused, progressMs: Math.round((audio.currentTime || 0) * 1000),
        durationMs: Math.round((Number.isFinite(audio.duration) ? audio.duration : track.duration_seconds ?? 30) * 1000),
        ...upNext() };
    },
  };
  return api;
}
