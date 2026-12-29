// A playlist can hold songs from the listener's own files beside songs only a music service has, and no one player
// takes both. A relay plays such a list in order all the same: each run of neighbouring songs goes to the player
// that has them, and when it ends the next run starts on the other. Moondog's own player says when it is done;
// a service is read around the time its last song should end. Whatever else starts playing ends the relay.

const START_GRACE_MS = 15_000;
const LOOK_MS = 60_000;
const AFTER_END_MS = 400;
// On a run's last song a jump made in the service's own app is met within this long.
const LAST_LOOK_MS = 15_000;
// A song this far in has been heard, so finding it back at its start is not the service still loading it.
const BEGUN_MS = 1_000;
// A service can answer with the state before a pause or a jump for about a second after it.
const SETTLES_MS = 2_000;
// A press meant for the service can still come this long after the listener's own files took over.
const HANDED_MS = 3_000;
// How much further than the clock says a song that started over can already be.
const AGAIN_MS = 3_000;
// How far from its expected time an end still reads as the song's own end, and not as the listener choosing.
const EARLY_MS = 6_000;
const LATE_MS = 60_000;
const RETRY_MS = 20_000;
const MAX_MISSES = 4;
// A list left paused this long is no longer waited for.
const PAUSED_MS = 60 * 60_000;

/** Neighbouring songs that play in the same place, as runs in the list's order. */
export function relayRuns(songs, isLocal) {
  const runs = [];
  for (const song of songs) {
    const local = isLocal(song);
    if (runs.at(-1)?.local === local) runs.at(-1).songs.push(song); else runs.push({ local, songs: [song] });
  }
  return runs;
}

/**
 * read(run, { signal, index }) answers what the service plays: { state: "playing" | "paused" | "stopped", at, position_ms, duration_ms },
 * where `at` is the song's place in the run it was asked about, or -1 for a song that is not in it. shuffled says the
 * service picks the order within the run; the run is over once each of its songs has been heard. repeats says the listener
 * has the service repeat one song, which then goes on until they turn that off.
 * lost says the service gave up on the run by itself.
 * play(run, { signal }) starts a run and answers whether anything of it plays.
 */
export function createSongRelay({ runs, read, play, onChange = () => {}, clock = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const ended = new AbortController();
  const { signal } = ended;
  let current = 0;
  let index = 0;
  let heard = new Set();
  let shuffled = false;
  let endsAt = null;
  // The song's position at the last look, and when that was if it was playing.
  let position = 0;
  let duration = null;
  let playingAt = null;
  // Counts what the listener did to the service's player here, so an answer from before it is not taken for one after.
  let doings = 0;
  let seen = false;
  // A song's own clock is believed from the second look at it: while a player loads a song, it can still give
  // the one before's position and length, whose end is not this song's.
  let settled = false;
  let fresh = false;
  let startedAt = clock();
  let handedAt = null;
  let pausedAt = null;
  let misses = 0;
  let handing = false;
  let looking = null;
  let timer = null;

  const change = () => { try { onChange(); } catch { /* A surface's redraw can't stop the music. */ } };
  function cancel() {
    if (signal.aborted) return;
    clearTimer(timer);
    ended.abort();
    change();
  }
  function lookIn(ms) {
    clearTimer(timer);
    if (signal.aborted) return;
    timer = setTimer(() => { timer = null; void look(); }, Math.max(500, ms));
    timer?.unref?.();
  }
  const left = () => (shuffled ? runs[current].songs.length - heard.size : runs[current].songs.length - 1 - index);
  function toStart() {
    index = 0;
    heard = new Set();
    shuffled = false;
  }
  function begin() {
    toStart();
    settled = false;
    fresh = false;
    endsAt = null;
    position = 0;
    duration = null;
    playingAt = null;
    seen = false;
    pausedAt = null;
    misses = 0;
    startedAt = clock();
    if (!runs[current].local) lookIn(3_000);
    change();
  }
  async function advance() {
    if (signal.aborted || handing) return false;
    handing = true;
    clearTimer(timer);
    try {
      while (current + 1 < runs.length) {
        current += 1;
        toStart();
        // Finding a song on a service can take seconds, and what the service played before is not what comes.
        if (!runs[current].local) change();
        let started = false;
        try { started = await play(runs[current], { signal }); } catch { /* It is passed over. */ }
        if (signal.aborted) return false;
        if (started) { begin(); handedAt = startedAt; return true; }
      }
    } finally { handing = false; }
    cancel();
    return false;
  }

  function look() {
    looking ??= lookNow().finally(() => { looking = null; });
    return looking;
  }
  async function lookNow() {
    if (signal.aborted || handing || runs[current].local) return;
    const run = current;
    const done = doings;
    let now;
    try { now = await read(runs[run], { signal, index }); } catch { now = null; }
    if (signal.aborted || handing || run !== current) return;
    if (done !== doings) {
      // The look the listener's own doing asked for may have come due while this one was still waiting.
      if (timer === null) lookIn(SETTLES_MS);
      return;
    }
    if (!now) {
      misses += 1;
      if (misses >= MAX_MISSES) cancel(); else lookIn(RETRY_MS * misses);
      return;
    }
    misses = 0;
    // The service could not keep the run playing, so the list goes on with what follows.
    if (now.lost) { await advance(); return; }
    const time = clock();
    const onLast = left() <= 0;
    const due = endsAt !== null && time >= endsAt - EARLY_MS && time <= endsAt + LATE_MS;
    // The service names the last song still, stopped at its start or its end, or has gone on to something of its own.
    const atStart = now.state === "paused" && now.position_ms < BEGUN_MS;
    const halted = now.state === "stopped" || atStart || (now.state === "paused" && now.position_ms >= (now.duration_ms ?? Infinity) - 1_000);
    // A jump forward brings the end before its time. The service then waits at the start of a song already heard.
    // One the listener had paused before is only where they put it.
    const rewound = atStart && now.at >= 0 && playingAt !== null && position + time - playingAt > BEGUN_MS && (onLast || (shuffled && now.at !== index && heard.has(now.at)));
    // With its repeat on, the service starts the run over. A run of one song shows that only by its position.
    const again = settled && onLast && now.state === "playing" && now.at === index && endsAt !== null && time >= endsAt - BEGUN_MS && now.position_ms <= time - endsAt + AGAIN_MS;
    // A shuffled song skipped between two looks is never heard here, so the service stopping of itself is the end too.
    if (seen && !now.repeats && (rewound || (due && (onLast ? halted || again || now.at !== index : shuffled && halted)))) {
      if (settled) { await advance(); return; }
      // Seen once only, the song may be one that is still loading.
      settled = true;
      lookIn(SETTLES_MS);
      return;
    }
    // Between two of its songs a service can have nothing on for a moment.
    if (seen && due && !onLast && now.state === "stopped") { lookIn(SETTLES_MS); return; }
    if (now.state === "stopped" || now.at < 0) {
      // A service takes a moment to report a start. After that, a song from elsewhere is the listener's own choice.
      if (!seen && time - startedAt < START_GRACE_MS) lookIn(2_000); else cancel();
      return;
    }
    const moved = now.at !== index || !seen;
    settled = !moved && !fresh;
    fresh = false;
    seen = true;
    index = now.at;
    heard.add(index);
    shuffled = now.shuffled === true;
    position = now.position_ms ?? 0;
    duration = now.duration_ms > 0 && Number.isFinite(now.duration_ms) ? now.duration_ms : null;
    playingAt = now.state === "playing" ? time : null;
    if (now.state === "paused") {
      pausedAt ??= time;
      endsAt = null;
      if (time - pausedAt > PAUSED_MS) cancel(); else lookIn(onLast ? LAST_LOOK_MS : LOOK_MS / 2);
      if (moved) change();
      return;
    }
    pausedAt = null;
    const rest = duration === null ? null : Math.max(0, duration - position);
    endsAt = rest === null ? null : time + rest;
    // Only the end of the run needs to be met on time. Before its last song, a look a minute keeps the place.
    lookIn(rest === null ? RETRY_MS : Math.min(left() <= 0 ? LAST_LOOK_MS : LOOK_MS, rest + (left() <= 0 ? AFTER_END_MS : 2_000)));
    if (moved) change();
  }

  // The service was told to stop, or is being asked for another song. Told anything else now, it would play beside the list.
  const passing = () => !signal.aborted && (handing || (runs[current].local && handedAt !== null && clock() - handedAt < HANDED_MS));

  begin();
  return {
    signal, cancel,
    get active() { return !signal.aborted; },
    get handing() { return handing; },
    /** The list is going from one player to the next, or just has: a press meant for the service is too late for it. */
    get passing() { return passing(); },
    /** Moondog's own player stopped. Only the end of its list, not a Stop, hands over. */
    localStopped(reason) {
      if (signal.aborted || handing || !runs[current].local) return;
      if (reason === "ended") void advance(); else cancel();
    },
    /** A skip past the last song of a service's run starts the next run. Answers false when the service should skip. */
    async skip() {
      if (signal.aborted) return false;
      // The next song is on its way already, or has just come.
      if (passing()) return true;
      if (runs[current].local || current + 1 >= runs.length) return false;
      const run = current;
      // The service may have gone on to its last song since it was last read.
      if (left() > 0 && (!seen || fresh || endsAt === null || clock() >= endsAt)) await look();
      if (signal.aborted) return false;
      if (handing || run !== current) return true;
      return left() > 0 ? false : advance();
    },
    /** The song a service is being asked for, until it plays. */
    get starting() { return !signal.aborted && handing && !runs[current].local ? runs[current].songs[0] ?? null : null; },
    /** What follows the run that plays: how many of its own songs are left on a service, and the songs of later runs. */
    ahead() {
      if (signal.aborted) return null;
      return { local: runs[current].local, left: left(), songs: runs.slice(current + 1).flatMap((run) => run.songs) };
    },
    look,
    /** The service said by itself that it could not play the rest of the run. */
    gaveUp() { if (!signal.aborted && !handing && !runs[current].local) void advance(); },
    /**
     * The listener did something to the service's player here: "pause", "resume", "seek" to position_ms, or anything else.
     * What that does to the song's end is known at once, and the service is read when it has caught up.
     */
    did(action, { position_ms: to } = {}) {
      if (signal.aborted || handing || runs[current].local) return;
      if (action === "stop") { cancel(); return; }
      const time = clock();
      doings += 1;
      if (action === "pause" && pausedAt === null) {
        if (playingAt !== null) position += time - playingAt;
        pausedAt = time;
        endsAt = null;
        playingAt = null;
      } else if (action === "seek" && Number.isFinite(to)) {
        position = to;
        playingAt = null;
        endsAt = pausedAt === null && duration !== null ? time + Math.max(0, duration - to) : null;
      } else if (action === "resume" && pausedAt !== null) {
        pausedAt = null;
        endsAt = duration === null ? null : time + Math.max(0, duration - position);
      } else if (["next", "previous", "jump", "play"].includes(action)) {
        // Another song plays, or this one from its start, and only the service can say how long it is.
        if (action === "next" && !shuffled) index = Math.min(index + 1, runs[current].songs.length - 1);
        if (action === "previous" && !shuffled) index = Math.max(index - 1, 0);
        fresh = true;
        settled = false;
        position = 0;
        duration = null;
        playingAt = null;
        pausedAt = null;
        endsAt = null;
      }
      lookIn(SETTLES_MS);
      // It may have been done in another window or terminal than the ones that show the player.
      change();
    },
  };
}
