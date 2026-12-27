// NetEase Cloud Music through its official command line tool, ncm-cli (npm @music163/ncm-cli).
// ncm-cli keeps its own App ID, key and sign-in and plays through mpv; Moondog only runs its
// commands and reads their JSON. It serves listeners in mainland China: elsewhere, and for many
// original recordings, NetEase marks songs as not playable (`visible: false`), most often for
// copyright, and no membership changes that.
import { execFile } from "node:child_process";
import { access, constants, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { environmentPathKey } from "../../core/host.mjs";
import { ARTIST_CREDIT_SEPARATORS } from "../../core/listener-avoids.mjs";
import { catalogNameKey as catalogKey, matchesLibrarySong, normalizedTrackTitle } from "../../core/track-title.mjs";
import { NeteaseQueueOccurrence } from "./queue-occurrence.mjs";

const COMMAND_TIMEOUT_MS = 20_000;
// Where Homebrew and npm put ncm-cli, the node it runs on, and mpv, for a PATH that lacks them.
const EXTRA_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin"];
// play returns before mpv runs, so Moondog waits for the player to report the song.
// Each reading takes time of its own, so the wait is by the clock.
const START_WAIT_MS = 12_000;
// With no song named at all by then, play is asked once more.
const ASK_AGAIN_MS = 6_000;
const START_POLL_MS = 250;
// ncm-cli's player daemon quits about three seconds after its last client leaves, even in the
// middle of a song, so Moondog reads its state this often while a song plays or is paused.
// state is read locally and sends NetEase nothing.
const KEEP_ALIVE_MS = 1_500;
const KNOWN_SONGS = 300;
// ncm-cli gives its daemon three seconds to come up. When that takes longer, the daemon can quit
// a few seconds into the song. A song lost this soon after its start is played once more; later,
// an empty player is more likely one the listener stopped with ncm-cli itself.
const LOST_WITHIN_MS = 15_000;
// Such a start plays for a few seconds while ncm-cli's own queue stays empty; one that will last has the song
// there. Playing the song again while its daemon is still up usually keeps it. Before its three seconds are
// over, a second play is lost with the first.
const CHECK_START_MS = 4_000;
const START_CHECKS = 3;

// What ncm-cli says when its daemon did not come up in time, such as "daemon 无响应（3s 超时）".
const daemonSilent = (error) => error?.code === "netease_failed" && /daemon.*(?:无响应|超时|not respond|time[d ]*out)/iu.test(error.message);

const failure = (code, message) => Object.assign(new Error(message), { code });

const folders = (value) => String(value ?? "").split(path.delimiter).filter((folder) => path.isAbsolute(folder));
const searchPath = (environment, platform) => [...new Set([...folders(environment[environmentPathKey(environment)]),
  ...(platform === "win32" ? (environment.APPDATA ? [path.join(environment.APPDATA, "npm")] : []) : EXTRA_FOLDERS)])];

async function executable(file) {
  try {
    if (!(await stat(file)).isFile()) return false;
    await access(file, constants.X_OK);
    return true;
  } catch { return false; }
}

async function findIn(places, platform) {
  for (const folder of places) {
    const file = path.join(folder, platform === "win32" ? "ncm-cli.exe" : "ncm-cli");
    if (await executable(file)) return { file, args: [] };
    if (platform !== "win32") continue;
    // npm's Windows launcher is a .cmd file. Run its package entry with Node directly so
    // artist names and queries never pass through cmd.exe's quoting and expansion rules.
    for (const packageRoot of [path.join(folder, "node_modules", "@music163", "ncm-cli"), path.resolve(folder, "..", "@music163", "ncm-cli")]) {
      try {
        const metadata = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
        const bin = typeof metadata.bin === "string" ? metadata.bin : metadata.bin?.["ncm-cli"];
        if (typeof bin !== "string") continue;
        const entry = path.resolve(packageRoot, bin);
        if (!(await stat(entry)).isFile()) continue;
        for (const nodeFolder of [folder, ...places]) {
          const node = path.join(nodeFolder, "node.exe");
          if (await executable(node)) return { file: node, args: [entry] };
        }
      } catch {}
    }
  }
  return null;
}

// Opened from Finder, the app has its login shell's PATH, which lacks the folders ~/.zshrc adds,
// such as nvm's for npm's global commands. There, the listener's shell as Terminal opens it says.
function terminalPath(environment, platform) {
  if (platform === "win32") return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(environment.SHELL || (platform === "darwin" ? "/bin/zsh" : "/bin/sh"), ["-ilc", 'printf "\\n__MOONDOG_PATH__%s\\n" "$PATH"'], { env: environment, timeout: 5_000 },
      (_error, stdout) => resolve(folders(String(stdout ?? "").match(/__MOONDOG_PATH__(.+)/u)?.[1])));
  });
}

/** ncm-cli and the PATH to run it with, which has the node it runs on, or null. */
export async function findNcmCli(environment, platform = process.platform) {
  const places = searchPath(environment, platform);
  const command = await findIn(places, platform);
  if (command) return { ...command, places };
  const terminal = await terminalPath(environment, platform);
  const found = await findIn(terminal, platform);
  return found ? { ...found, places: [...new Set([...terminal, ...places])] } : null;
}

// Runs one ncm-cli command and parses its JSON. ncm-cli reports most failures as
// { success: false, message } with exit status 0. play prints no JSON when it starts a song,
// so its answer is {}; the player's state says whether the song started.
function cliRunner({ environment }) {
  // Kept once found. The listener may install ncm-cli while Moondog runs, so a miss is looked for again.
  let found = null;
  return async (args) => {
    found ??= await findNcmCli(environment);
    if (!found) throw failure("netease_cli_missing", "ncm-cli is not installed. Install it with: npm install -g @music163/ncm-cli");
    const env = { ...environment, [environmentPathKey(environment)]: found.places.join(path.delimiter) };
    const stdout = await new Promise((resolve, reject) => {
      execFile(found.file, [...found.args, ...args], { env, windowsHide: true, timeout: COMMAND_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (error, out) =>
        (error && !out ? reject(failure("netease_failed", `ncm-cli ${args[0]} failed: ${String(error.message).slice(0, 200)}`)) : resolve(String(out ?? ""))));
    });
    const start = stdout.indexOf("{");
    if (start < 0 && args[0] === "play") return {};
    try {
      return JSON.parse(start >= 0 ? stdout.slice(start) : stdout);
    } catch {
      throw failure("netease_failed", `ncm-cli ${args[0]} returned no JSON.`);
    }
  };
}

// These replies explicitly reject a recording. A network error or a silent daemon cannot establish that.
const recordingRefusal = /^(?:暂无版权|没有版权|无版权)[。！!]?$/u;
const namedRecordingRefusal = /(?:歌曲|单曲|曲目)(?:暂无版权|没有版权|无版权|已下架)|\b(?:this|the) (?:song|track|recording) is (?:unavailable|not (?:available|playable))\b/iu;

function checked(result, what, { playingSong = false } = {}) {
  const message = String(result?.message ?? "").trim();
  if (result?.success === false || (result?.code !== undefined && result.code !== 200)) {
    if (/请求总量超限/u.test(message)) throw failure("netease_rate_limited", "NetEase says today's request limit is used up (请求总量超限). Stop and tell the listener.");
    if (result?.code === 429) throw failure("netease_rate_limited", "NetEase is limiting requests. Try again later.");
    if (result?.code === 401 || /登录|login|token|授权/iu.test(message)) throw failure("netease_signed_out", `NetEase is not signed in (${message}). The listener can run: ncm-cli login`);
    if (playingSong && !(result?.code >= 500) && (recordingRefusal.test(message) || namedRecordingRefusal.test(message))) {
      throw failure("netease_song_unavailable", `NetEase could not ${what}: ${message}`);
    }
    throw failure("netease_failed", `NetEase could not ${what}${message ? `: ${message}` : "."}`);
  }
  return result;
}

const https = (url) => (typeof url === "string" && /^http:\/\/[a-z0-9-]+\.music\.126\.net\//u.test(url) ? `https://${url.slice(7)}` : url ?? null);

function songOf(record) {
  return {
    id: String(record.id),
    original_id: String(record.originalId),
    title: String(record.name ?? ""),
    artists: (Array.isArray(record.artists) ? record.artists : []).map((artist) => String(artist?.name ?? "")).filter(Boolean),
    album: record.album?.name ? String(record.album.name) : null,
    duration_ms: Number.isFinite(record.duration) ? Math.round(record.duration) : null,
    image: https(record.coverImgUrl),
    // NetEase's own word for whether the listener may play it: false most often means copyright.
    playable: record.visible === true,
  };
}

const fold = (value) => String(value ?? "").normalize("NFKC").toLocaleLowerCase("en-US").replace(/[\s\p{P}\p{S}]+/gu, "");

function matchesSavedRecording(song, item) {
  return (item.recordingId == null || [song.id, song.original_id].includes(String(item.recordingId))) &&
    matchesLibrarySong({ title: item.title, artist_credit: item.artist }, song.title, song.artists);
}

// A title such as "Pine Mountain" is a different song. Only a labeled recording can extend
// the requested title, including NetEase's covers, remixes and Chinese versions such as (治愈版).
const lastLabel = /(?:\([^()]+\)|\[[^\]]+\]|\s+[-\u2013\u2014]\s+[^-\u2013\u2014]+)$/u;
const neteaseEdition = /(?:\b(?:cover|remix|mix|instrumental|karaoke|ver\.?)|版(?:本)?|翻唱|伴奏|[现現][场場]|混音)\s*[)\]]?$|\b(?:cover|remix) by\s/iu;

function isRecordingVersion(title, wanted) {
  let name = title.normalize("NFKC").replaceAll("【", "[").replaceAll("】", "]").trim();
  let suffix;
  while ((suffix = name.match(lastLabel))) {
    if (catalogKey(normalizedTrackTitle(name)) === catalogKey(name) && !neteaseEdition.test(suffix[0])) break;
    name = name.slice(0, suffix.index).trimEnd();
    if (catalogKey(name) === wanted) return true;
  }
  return false;
}

// The best playable recording of a named song: by the named artist before another artist's, and
// the exact title before a longer one such as "稻香(治愈版)".
function pick(songs, { title, artist }, savedItem) {
  if (savedItem) {
    const matches = songs.filter(song => matchesSavedRecording(song, savedItem));
    const song = matches.find(song => song.playable);
    return song ? { song, other_artist: false } : { song: null, unplayable: matches.length > 0 };
  }
  const wantTitle = catalogKey(title);
  if (!wantTitle) return { song: null, unplayable: false };
  const exactTitle = song => catalogKey(song.title) === wantTitle;
  const titled = songs.filter(song => exactTitle(song) || isRecordingVersion(song.title, wantTitle));
  const wantArtist = catalogKey(artist);
  const requestedArtists = artist.normalize("NFKC").split(ARTIST_CREDIT_SEPARATORS)
    .flatMap(name => name.split(/\s+(?:and|x|×)\s+/iu)).map(catalogKey).filter(Boolean);
  const byArtist = song => {
    const credits = song.artists.map(catalogKey);
    return !wantArtist || credits.includes(wantArtist) || (requestedArtists.length > 1 && requestedArtists.every(name => credits.includes(name)));
  };
  const playable = titled.filter((song) => song.playable);
  const own = playable.filter(byArtist);
  const found = own.find(exactTitle) ?? own[0];
  if (found) return { song: found, other_artist: false };
  const other = playable.find(exactTitle) ?? playable[0];
  if (other) return { song: other, other_artist: true };
  return { song: null, unplayable: titled.length > 0 };
}

const shortIntent = (intent) => String(intent ?? "").replace(/\s+/gu, " ").trim().slice(0, 60) || "搜索歌曲";

/**
 * The NetEase player. check() reads whether ncm-cli is installed and signed in, and ready()
 * answers from that. Moondog keeps the queue itself and plays each song with ncm-cli's play:
 * ncm-cli's own queue needs the play client that its start handshake sometimes loses, and its
 * queue file breaks under concurrent commands. While a song is loaded, Moondog reads the
 * player's state every keepAliveMs, which keeps ncm-cli's daemon running and starts the next
 * queued song when one ends.
 */
export function createNeteasePlayer({
  environment = process.env,
  run: runCli = cliRunner({ environment }),
  wait = (ms) => new Promise((done) => setTimeout(done, ms)),
  keepAliveMs = KEEP_ALIVE_MS,
} = {}) {
  // ncm-cli's commands share its state files, and two at once can corrupt them ("队列文件损坏"),
  // so they run one at a time.
  let line = Promise.resolve();
  let running = 0;
  const run = (args, beforeDispatch) => {
    running += 1;
    const result = line.then(() => { beforeDispatch?.(); return runCli(args); }).finally(() => { running -= 1; });
    line = result.catch(() => {});
    return result;
  };
  let status = { state: "unknown", message: null };
  let queue = [];
  let index = -1;
  // Separate occurrences can use the same cached song. Only the original local receipt
  // can bind its matching suggestion callbacks, including the nulls for listener choices.
  const receiptEntries = new WeakMap();
  let active = null;
  let playAttempt = 0;
  let untilStop = new AbortController();
  let starting = false;
  let readRevision = 0;
  // The last state read while a song played, to tell the end of a song from a pause.
  let last = null;
  // When the song playing started, whether the listener paused it, and the last song that could not be kept playing.
  let startedAt = 0;
  let paused = false;
  let recovering = null;
  let playerUp = false;
  // Whether the daemon that plays came up too recently to be trusted.
  let unproven = false;
  let checkTimer = null;
  let lost = false;
  const lostListeners = new Set();
  const known = new Map();
  const remember = (songs) => {
    for (const song of songs) {
      known.delete(song.id);
      known.set(song.id, song);
    }
    while (known.size > KNOWN_SONGS) known.delete(known.keys().next().value);
  };
  const titleOf = (now) => (typeof now?.title === "string" && now.title.trim() ? now.title.trim() : null);
  const isSong = (now, song) => {
    const title = titleOf(now);
    if (!title || !song) return false;
    if (title === song.title) return true;
    const prefix = `${song.title} - `;
    if (!title.startsWith(prefix)) return false;
    const credit = fold(title.slice(prefix.length));
    return [song.artists.join(", "), ...song.artists].some((artist) => fold(artist) === credit);
  };

  let keepAlive = null;
  async function state(onCurrent) {
    const readQueue = queue;
    const readIndex = index;
    const timer = keepAlive;
    const revision = readRevision;
    const loading = starting;
    const result = checked(await run(["state"]), "read what is playing");
    const now = result.state ?? {};
    playerUp = Boolean(titleOf(now));
    // Playback controls can replace the queue or stop this timer while the daemon answers.
    if (loading || starting || revision !== readRevision || readQueue !== queue || readIndex !== index || timer !== keepAlive) return now;
    const expected = queue[index];
    // A different recording took the daemon away from this queue. A later play of our
    // old song by the listener must not bring its former Up next back.
    if (expected && titleOf(now) && !isSong(now, expected.song)) {
      active?.discard();
      active = null;
      queue = [];
      index = -1;
      last = null;
      letGo();
    } else {
      if (expected && active === expected) {
        if (isSong(now, expected.song)) expected.observe(now);
        else expected.discard(); // An empty daemon state also follows a stop or loss of the player.
      }
      if (onCurrent) await onCurrent(now);
    }
    return now;
  }

  const near = () => last && Number.isFinite(last.duration) && last.duration > 0 && last.position >= last.duration - keepAliveMs / 1000 - 1.5;
  // The song that plays is ours, the listener did not pause it, and the player has let go of it just after its start.
  // For its last seconds the daemon can still name it, stopped at its start. A song at its end reads the same, after
  // playing nearly all of its length. Asked again while it is still up, the daemon needs no second cold start.
  const isLost = (now) => Boolean(active) && active === queue[index] && !starting && !paused && !near() && Date.now() - startedAt < LOST_WITHIN_MS &&
    (!titleOf(now) || (last?.position > 0 && now.status === "stopped" && !(now.position > 0) && isSong(now, active.song)));

  const announce = (song, last) => { for (const listener of lostListeners) try { listener(song, { last }); } catch { /* The next song still plays. */ } };
  async function again(selected, at, options) {
    queue = selected;
    const start = playAt(at, false, { cold: true, ...options, beforeDispatch: () => { if (paused) throw failure("netease_not_started", "The song was paused."); } });
    const attempt = playAttempt;
    try { await start; return "playing"; } catch {
      if (attempt !== playAttempt) return "taken";
      if (paused) { queue = selected; index = at; active = selected[at]; return "taken"; }
      return "failed";
    }
  }
  // Says that a song could not be kept playing and goes on with the one after it.
  async function passOver(selected, at) {
    for (; selected[at + 1]; at += 1) {
      announce(selected[at].song, false);
      // A start that was never confirmed has let go of the queue.
      index = at;
      active = null;
      if (await again(selected, at + 1) !== "failed") return;
    }
    clearQueue();
    lost = true;
    announce(selected[at].song, true);
  }
  // Looks once at a song played with the daemon down, and plays it again when the daemon will not last.
  function checkStart(entry, askedAt, checks) {
    clearTimeout(checkTimer);
    unproven = true;
    const revision = readRevision;
    const mine = () => active === entry && queue[index] === entry && revision === readRevision && !paused && !starting && !recovering;
    checkTimer = setTimeout(async () => {
      try {
        if (!mine()) return;
        const kept = (await run(["queue"]))?.total !== 0;
        if (!mine()) return;
        if (kept) { unproven = false; return; }
        const now = (await run(["state"]))?.state;
        if (!mine() || now?.status !== "playing" || !isSong(now, entry.song)) return;
        recovering = entry;
        const selected = queue, position = index;
        entry.again();
        if (await again(selected, position, { from: now.position, checks: checks - 1 }) === "failed") await passOver(selected, position);
      } catch { /* The song plays on; if it is lost, the next reading says so. */ } finally { if (recovering === entry) recovering = null; }
    }, Math.max(0, askedAt + CHECK_START_MS - Date.now()));
    checkTimer.unref?.();
  }
  // Plays a lost song once more, and when it is lost again passes over it. Anything the listener does
  // meanwhile takes over.
  async function recover() {
    const selected = queue, position = index, entry = active;
    if (recovering || !entry) return;
    recovering = entry;
    try {
      if (!entry.retried) {
        entry.retried = true;
        if (await again(selected, position) !== "failed") return;
      }
      await passOver(selected, position);
    } finally { if (recovering === entry) recovering = null; }
  }

  function stayConnected() {
    if (keepAlive) return;
    let idle = 0;
    let silent = 0;
    const follow = async (now) => {
      silent = 0;
      if (isLost(now)) { await recover(); return; }
      // ncm-cli also calls a pause "stopped". A song parked partway through still
      // owns its queue, even when it was paused just before the end.
      const duration = last?.duration;
      const parked = titleOf(now) && now.position > 0 && now.position < duration;
      const ended = now.status !== "playing" && !parked && Number.isFinite(duration) && duration > 0 &&
        last.position >= duration - keepAliveMs / 1000 - 1.5;
      if (ended && index + 1 < queue.length) {
        const owner = active, selected = queue, next = index + 1;
        const start = playForward(next, false);
        const attempt = playAttempt;
        try { await start; }
        catch (error) {
          if (error.code === "netease_not_started" && attempt === playAttempt && !paused) await passOver(selected, next);
          else if (active === owner) last = null;
        } // A service error needs a new request, not a retry on every poll.
        return;
      }
      if (now.status === "playing" && isSong(now, queue[index]?.song)) last = { position: Number(now.position) || 0, duration: Number(now.duration) };
      idle = now.status === "playing" || titleOf(now) ? 0 : idle + 1;
      if (idle >= 2) letGo();
    };
    const timer = setInterval(() => {
      // A command already running keeps the daemon company.
      if (!running && keepAlive === timer) return state(follow).catch((error) => {
        silent = daemonSilent(error) ? silent + 1 : 0;
        if (silent >= 2 && isLost(null)) { silent = 0; return recover(); }
      });
    }, keepAliveMs);
    keepAlive = timer;
    timer.unref?.();
  }
  function letGo() {
    clearInterval(keepAlive);
    keepAlive = null;
  }
  function clearQueue() {
    clearTimeout(checkTimer);
    untilStop.abort();
    untilStop = new AbortController();
    ++playAttempt;
    ++readRevision;
    starting = false;
    paused = false;
    recovering = null;
    lost = false;
    active?.discard();
    active = null;
    letGo();
    queue = [];
    index = -1;
    last = null;
  }

  // Plays one queued song and waits until the player reports it from its start, so a song of
  // the same title still finishing is not taken for it.
  async function playAt(position, explicit = true, { currentState, beforeDispatch, cold = !keepAlive || !playerUp || unproven, from = null, checks = START_CHECKS } = {}) {
    clearTimeout(checkTimer);
    const entry = queue[position], previous = active;
    if (!entry) throw failure("netease_failed", "That song is no longer queued.");
    const song = entry.song;
    const attempt = ++playAttempt;
    let awaitingStart = false;
    ++readRevision;
    starting = true;
    if (explicit) { paused = false; lost = false; }
    const notStarted = () => failure("netease_not_started", `NetEase did not confirm that ${song.title} started.`);
    const checkTarget = () => { if (attempt !== playAttempt || queue[position] !== entry) throw notStarted(); };
    try {
      let repeatPosition = from;
      let askedAt = null;
      if (explicit && previous && (previous.tracking || previous.song.title === song.title)) {
        // A different client may have taken the daemon. Only an owned final reading
        // can attach a manual handoff to this occurrence.
        let before = currentState;
        if (!before) {
          try { before = checked(await run(["state"]), "read what is playing").state; } catch { /* The new song can still play. */ }
          checkTarget();
          if (isSong(before, previous.song)) previous.observe(before);
          else previous.discard();
        }
        if (isSong(before, song) && before.status === "playing" && Number.isFinite(before.position) && before.position < 5) {
          repeatPosition = before.position;
        }
      }
      const ask = async () => {
        const result = await run(["play", "--song", "--encrypted-id", song.id, "--original-id", song.original_id], () => {
          checkTarget();
          beforeDispatch?.(entry);
          askedAt = Date.now();
        });
        checkTarget();
        checked(result, `play ${song.title}`, { playingSong: true });
      };
      try { await ask(); } catch (error) {
        // By the second time the daemon is up.
        if (!daemonSilent(error)) throw error;
        await ask();
      }
      awaitingStart = true;
      index = -1;
      last = null;
      active = null;
      const since = Date.now();
      let named = false;
      let askedAgain = false;
      for (let waited = 0; waited < START_WAIT_MS && Date.now() - since < START_WAIT_MS; waited += START_POLL_MS) {
        if (!named && !askedAgain && Math.max(waited, Date.now() - since) >= ASK_AGAIN_MS) { askedAgain = true; await ask(); }
        const now = await state().catch((error) => { if (daemonSilent(error)) return {}; throw error; });
        checkTarget();
        named = Boolean(titleOf(now));
        const playingTarget = now.status === "playing" && isSong(now, song);
        const startSeconds = Number(now.position) || 0;
        const measured = Number.isFinite(now.position) && now.position >= 0;
        if (!playingTarget) repeatPosition = null;
        // mpv can still name the last copy. If it was already audible, its clock
        // must reset before the same recording counts as a new queue occurrence.
        const reset = repeatPosition === null || repeatPosition === 0 ||
          (measured && startSeconds <= repeatPosition - Math.min(0.25, repeatPosition / 2));
        if (playingTarget && startSeconds < 5 && reset) {
          if (!measured || repeatPosition === 0) {
            // A missing clock or two identical starts at zero cannot identify a new occurrence.
            previous?.discard();
            entry.discard();
          } else if (explicit && previous !== entry) previous?.handoff();
          else if (explicit || previous !== entry) previous?.discard();
          index = position;
          active = entry;
          startedAt = Date.now();
          entry.start(now);
          stayConnected();
          if (cold && checks > 0) checkStart(entry, askedAt, checks);
          return;
        }
        await wait(START_POLL_MS);
      }
      throw notStarted();
    } finally {
      if (attempt === playAttempt) {
        starting = false;
        if (awaitingStart && !active && queue[position] === entry) {
          previous?.discard();
          queue = [];
          letGo();
        }
      }
    }
  }

  // A refused recording never started. Move past it only while this set still owns the next action.
  async function playForward(position, explicit = true, { currentState, beforeDispatch, onUnavailable, passUnstarted = false } = {}) {
    const selected = queue;
    let owner = active;
    while (selected[position]) {
      const entry = selected[position];
      const start = playAt(position, explicit, { currentState, beforeDispatch });
      const attempt = playAttempt;
      try {
        await start;
        return true;
      } catch (error) {
        if (passUnstarted && error.code === "netease_not_started" && attempt === playAttempt && !paused) {
          // It let go of the queue when the wait was over.
          queue = selected;
          owner = active = null;
          selected.splice(position, 1);
          announce(entry.song, false);
          if (onUnavailable?.(entry.song) === false) return false;
          continue;
        }
        if (error.code !== "netease_song_unavailable" || attempt !== playAttempt || queue !== selected ||
          selected[position] !== entry || active !== owner) throw error;
      }
      entry.discard();
      selected.splice(position, 1);
      ++readRevision;
      if (onUnavailable?.(entry.song) === false || !selected[position]) return false;
      currentState = checked(await run(["state"]), "read what is playing").state;
      const idle = currentState?.status === "stopped" && !titleOf(currentState);
      if (queue !== selected || attempt !== playAttempt || active !== owner || (!idle && !isSong(currentState, owner?.song))) {
        throw failure("netease_transport_changed", "NetEase playback changed before the next song could start.");
      }
    }
    return false;
  }

  const player = {
    /** Calls the listener with a song that could not be kept playing, and { last }: whether nothing was queued after it to go on with. */
    onSongLost(listener) { lostListeners.add(listener); return () => lostListeners.delete(listener); },
    status: () => ({ ...status }),
    ready: () => status.state === "ready",

    bindSuggestionOutcomes(receipt, bindings) {
      const entries = receiptEntries.get(receipt);
      if (!entries || !Array.isArray(bindings) || bindings.length !== entries.length) return;
      receiptEntries.delete(receipt);
      entries.forEach((entry, index) => entry.bind(bindings[index]));
    },

    async check() {
      try {
        const result = await run(["login", "--check"]);
        status = result?.success === true ? { state: "ready", message: null } : { state: "signed_out", message: String(result?.message ?? "") || null };
      } catch (error) {
        status = { state: error.code === "netease_cli_missing" ? "missing" : "unavailable", message: error.message };
      }
      return player.status();
    },

    /** Up to 20 songs for one search, playable or not. */
    async search({ query, limit = 10, intent } = {}) {
      const keyword = String(query ?? "").trim().slice(0, 100);
      if (!keyword) throw failure("netease_failed", "Give a song, artist or album to search for.");
      const count = Math.min(20, Math.max(1, Math.round(Number(limit) || 10)));
      const result = checked(await run(["search", "song", "--keyword", keyword, "--limit", String(count), "--userInput", shortIntent(intent)]), "search");
      const songs = (Array.isArray(result.data?.records) ? result.data.records : []).map(songOf);
      remember(songs);
      return songs;
    },

    /**
     * Finds and plays songs: each item is a search result's id, or a title and artist to look
     * up. mode "play" replaces the queue and starts the first; "queue" adds after what is
     * playing. Songs NetEase marks as not playable are never sent to the player, nor songs
     * allow(song) refuses, such as the listener's Avoids; those are only counted. Before a lookup,
     * allow gets the title and artist asked for, as { title, artist_credit }. beforePlay runs just
     * before a song starts, which a queue with nothing loaded does too. A Library item must
     * match the saved title, credit and any retained original or encrypted recordingId. When a
     * Library lookup fails, that item and those after it are unreached, and what was found plays.
     * chosen means the listener picked the first item: if it is missing or refused, nothing plays.
     */
    async play({ items = [], mode = "play", intent, allow = () => true, knownTrack, beforePlay, startIfIdle = true, library = false, chosen = false, signal: callerSignal } = {}) {
      const signal = callerSignal ? AbortSignal.any([callerSignal, untilStop.signal]) : untilStop.signal;
      signal.throwIfAborted();
      const found = [];
      const unplayable = [];
      const notFound = [];
      let unreached = [];
      // The song found for the listener's own pick, unless an Avoid held it back.
      let chosenSong = null;
      let chosenMissing = false;
      let avoided = 0;
      let skippedKnown = 0;
      const accept = (song) => {
        if (!allow(song)) { avoided += 1; return false; }
        if (knownTrack?.(song)) { skippedKnown += 1; return false; }
        return true;
      };
      const asked = items.slice(0, 20);
      for (const [at, item] of asked.entries()) {
        signal.throwIfAborted();
        if (chosenMissing) break;
        if (item?.id) {
          const song = known.get(String(item.id));
          if (!song || (library && !matchesSavedRecording(song, item))) notFound.push({ id: String(item.id) });
          else if (!song.playable) unplayable.push(song);
          else if (accept(song)) found.push({ song, other_artist: false });
          continue;
        }
        const wanted = { title: String(item?.title ?? ""), artist: String(item?.artist ?? "") };
        if (!allow({ title: wanted.title, artist_credit: wanted.artist })) { avoided += 1; continue; }
        let songs;
        try {
          songs = await player.search({ query: `${wanted.title} ${wanted.artist}`.trim(), limit: 10, intent });
        } catch (error) {
          signal.throwIfAborted();
          // Signed out or over the limit has its own words. Each song asked for offline can wait out the command's time.
          if (!library || error.code !== "netease_failed") throw error;
          unreached = asked.slice(at);
          break;
        }
        signal.throwIfAborted();
        const result = pick(songs, wanted, library ? item : null);
        chosenMissing = chosen && at === 0 && !result.song;
        if (result.song) {
          if (accept(result.song)) {
            found.push(result);
            if (chosen && at === 0) chosenSong = result.song;
          }
        }
        else if (result.unplayable) unplayable.push({ title: wanted.title, artists: [wanted.artist].filter(Boolean) });
        else notFound.push(wanted);
      }
      let outcome = "none";
      let reason;
      let accepted = [];
      let entries = [];
      if (found.length) {
        // An owned, paused song keeps its queue. A song started elsewhere stays with its player.
        const current = mode === "queue" ? await state() : null;
        signal.throwIfAborted();
        const loaded = isSong(current, queue[index]?.song);
        const canStart = mode !== "queue" || (startIfIdle && current.status !== "playing" && !titleOf(current));
        if (loaded || canStart) {
          accepted = found.filter(({ song }) => accept(song));
          if (!loaded && accepted.length && beforePlay) {
            await beforePlay(signal);
            signal.throwIfAborted();
            accepted = accepted.filter(({ song }) => accept(song));
          }
          entries = accepted.map(({ song }) => new NeteaseQueueOccurrence(song, keepAliveMs));
          if (entries.length) {
            const oldQueue = queue, oldIndex = index;
            const replacement = loaded ? [...queue, ...entries] : [...entries];
            queue = replacement;
            if (!loaded) {
              let refused = 0;
              try {
                await playForward(0, true, { beforeDispatch: () => signal.throwIfAborted(), passUnstarted: library && !chosen,
                  onUnavailable: song => {
                    refused++;
                    unplayable.push({ title: song.title, artists: song.artists });
                    if (song !== chosenSong) return;
                    chosenMissing = true;
                    refused = entries.length;
                    return false;
                  } });
                entries = entries.slice(refused);
                accepted = accepted.slice(refused);
              } finally {
                // A refusal left the old queue playing. An unconfirmed start has no owned next action.
                if (queue === replacement && (!active || active === oldQueue[oldIndex])) {
                  queue = active ? oldQueue : [];
                  index = active ? oldIndex : -1;
                }
              }
            }
            if (entries.length) outcome = loaded ? "queued" : "playing";
          }
        } else {
          if (!startIfIdle) outcome = "not_playing";
          if (titleOf(current)) reason = "external_playback";
        }
      }
      const receipt = {
        mode: outcome,
        ...(reason ? { reason } : {}),
        songs: accepted.map(({ song, other_artist: otherArtist }) => ({ ...song, other_artist: otherArtist })),
        unplayable,
        not_found: notFound,
        ...(unreached.length ? { unreached: unreached.map((item) => ({ title: item.title, artist: item.artist })) } : {}),
        ...(chosenMissing ? { chosen_missing: true } : {}),
        ...(avoided ? { skipped_avoided_count: avoided } : {}),
        ...(skippedKnown ? { skipped_known_count: skippedKnown } : {}),
      };
      if (entries.length) receiptEntries.set(receipt, entries);
      return receipt;
    },

    async pause() {
      const entry = active;
      ++readRevision;
      paused = true;
      checked(await run(["pause"]), "pause");
      if (entry === active) entry?.setPaused(true);
    },
    async resume() {
      const entry = active;
      ++readRevision;
      paused = false;
      checked(await run(["resume"]), "resume");
      if (entry === active) entry?.setPaused(false);
      stayConnected();
    },
    // beforePlay runs just before a song starts, so the other players go quiet only for one.
    async next({ beforePlay } = {}) {
      if (index + 1 >= queue.length) throw failure("netease_failed", "Nothing is queued after this song.");
      await beforePlay?.();
      if (!await playForward(index + 1)) throw failure("netease_song_unavailable", "No playable song remains in this queue.");
    },
    // The terminal controls only a song this adapter loaded. The state callback runs
    // only while the same queue and position still own that read.
    async controlOwnedPlayback(command, isSelected) {
      const owner = active;
      if (!owner || starting) return "idle";
      let result;
      let busy = false;
      const act = async now => {
        if (!isSelected() || active !== owner || !isSong(now, owner.song)) return;
        // A queued CLI command can delay this write long enough for the daemon to change.
        if (running) { busy = true; return; }
        const next = queue[index + 1];
        const verify = (target = next) => {
          if (!isSelected() || active !== owner || queue[index] !== owner || (command === "skip" && queue[index + 1] !== target)) {
            throw failure("netease_transport_changed", "The selected queue changed.");
          }
        };
        if (command === "stop" && ["playing", "paused", "stopped"].includes(now.status)) {
          checked(await run(["stop"], () => { verify(); clearQueue(); }), "stop");
          result = "stopped";
        } else if (command === "skip" && now.status === "playing") {
          if (!next) { result = "no_next"; return; }
          result = await playForward(index + 1, true, { currentState: now, beforeDispatch: verify }) ? "skipped" : "no_next";
        }
      };
      await state(act);
      if (busy && isSelected()) { busy = false; await state(act); }
      return result ?? (isSelected() && !busy ? "idle" : "unavailable");
    },
    /** One playable song for a title and artist, matched as play() matches, or null. play() takes it back by id. */
    async find({ title, artist, intent, recordingId } = {}) {
      const wanted = { title: String(title ?? ""), artist: String(artist ?? "") };
      if (!wanted.title.trim()) return null;
      const songs = await player.search({ query: `${wanted.title} ${wanted.artist}`.trim(), limit: 10, intent });
      if (recordingId) return songs.find((song) => song.playable && (song.original_id === recordingId || song.id === recordingId)) ?? null;
      const result = pick(songs, wanted);
      return result.song && !result.other_artist ? result.song : null;
    },
    // A song in Up next, counted from the one after this (1 is the next): it plays now, past the ones before it.
    async jump({ ahead, beforePlay } = {}) {
      if (!Number.isInteger(ahead) || ahead < 1 || index + ahead >= queue.length) throw failure("netease_failed", "That song is no longer queued.");
      await beforePlay?.();
      await playAt(index + ahead);
    },
    // A song taken out of Up next, counted the same way. The one playing stays.
    remove({ ahead } = {}) {
      if (!Number.isInteger(ahead) || ahead < 1 || index + ahead >= queue.length) return;
      queue = [...queue.slice(0, index + ahead), ...queue.slice(index + ahead + 1)];
    },
    // Back to the start of the song, or to the one before when it has only just begun.
    async previous({ beforePlay } = {}) {
      const now = await state();
      if (index > 0 && (Number(now.position) || 0) <= 3) {
        await beforePlay?.();
        await playAt(index - 1);
      } else {
        const entry = active;
        ++readRevision;
        checked(await run(["seek", "0"]), "go back to the start");
        if (entry === active) entry?.discard();
      }
    },
    async seek({ positionMs = 0 } = {}) {
      const entry = active;
      ++readRevision;
      checked(await run(["seek", String(Math.max(0, Math.round(positionMs / 1000)))]), "move in the song");
      if (entry === active) entry?.seek();
      last = null;
    },
    async stop() {
      clearQueue();
      checked(await run(["stop"]), "stop");
    },

    /**
     * What is playing: "playing", "paused" (ncm-cli reports a paused song as stopped, with its
     * title still set) or "stopped", the song, its position, and the songs queued after it.
     */
    async nowPlaying() {
      const now = await state();
      const title = titleOf(now);
      // Lost a moment ago and about to play again, the song is still the one that plays.
      const again = now.status === "playing" ? null : recovering ?? (isLost(now) ? active : null);
      if (again && !paused) return { state: "playing", song: again.song, position_ms: 0, next: queue.slice(queue.indexOf(again) + 1).map(entry => entry.song) };
      if (!title) return { state: "stopped", song: null, position_ms: 0, next: [], ...(lost ? { lost: true } : {}) };
      const queued = queue[index]?.song;
      // ncm-cli names the song "title - artist"; a song played from elsewhere is shown by that name.
      const ours = isSong(now, queued);
      const song = ours ? queued : { id: null, original_id: null, title: title.replace(/\s+-\s+[^-]+$/u, ""),
        artists: title.includes(" - ") ? [title.split(" - ").pop()] : [], album: null, duration_ms: null, image: null, playable: true };
      return {
        state: now.status === "playing" ? "playing" : "paused",
        song: { ...song, duration_ms: Number.isFinite(now.duration) ? Math.round(now.duration * 1000) : song.duration_ms },
        position_ms: Number.isFinite(now.position) ? Math.round(now.position * 1000) : 0,
        next: ours ? queue.slice(index + 1).map(entry => entry.song) : [],
      };
    },
  };
  return player;
}
