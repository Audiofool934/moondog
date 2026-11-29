// What the listener plays in the Music app on this Mac, kept as dated plays in their listening
// history, as Spotify's recent plays are. Apple gives no play history to read later, so the room
// keeps watch while it is open: every read of the Music app, the window's and its own, shows how
// far the playing song got. A play that reached 30 seconds, or the song's end, is a play; a
// shorter one is a skip. Each is stored when the next song starts or the music stops.
import { createHash } from "node:crypto";

import { isUuid, uuidV5 } from "../../core/uuid-v5.mjs";

export const MUSIC_APP_LISTENING_SOURCE = "apple_music.music_app";
const TRACK_NAMESPACE = "5c4f693a-f35c-40e6-a9f6-653067b014c7";
const EVENT_NAMESPACE = "4943e59e-6f5f-4e47-a055-d233a687eae8";

// A stream, as streaming services count one.
export const COUNTED_PLAY_MS = 30_000;
// Less than this was not really heard: a song seen only paused, or gone at once.
const HEARD_MS = 2_000;
// The last seconds of a song count as its end; reads come a few seconds apart.
const END_SLACK_MS = 10_000;
// A position that moves back this far, near the start, is the same song again.
const RESTART_MS = 5_000;
// Between reads a position can move a little more than the clock, never much more.
const READ_SLACK_MS = 2_000;
// The room reads the Music app itself this often when nothing else has.
export const MUSIC_APP_WATCH_MS = 20_000;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const clip = (value, maximum) => Array.from(String(value).replace(/\s+/gu, " ").trim()).slice(0, maximum).join("");

const songKey = (song) => song.id ? `id:${song.id}` : `song:${song.title}\n${song.artists.join(", ")}\n${song.album ?? ""}`;

/** The listening-history bundle for finished Music app plays (at most 50). */
export function projectMusicAppPlays({ subjectId, plays, capturedAt = new Date().toISOString() }) {
  if (!isUuid(subjectId)) throw new TypeError("A trusted subject ID is required");
  if (!Array.isArray(plays) || plays.length > 50) throw new TypeError("Music app plays are not bounded");
  const subject = subjectId.toLowerCase();
  const trackRefs = new Map();
  const listeningEvents = [];
  let cursor = 0;
  for (const play of plays) {
    const title = clip(play.song.title, 512);
    const artists = play.song.artists.map((name) => clip(name, 512)).filter(Boolean).slice(0, 5);
    const endedAt = new Date(play.ended_at).toISOString();
    // A library song keeps its own id, hashed as the library import hashes it; a radio song has only its names.
    const identity = play.song.id ? `library\0${play.song.id}` : `named\0${title}\0${artists.join("\0")}\0${play.song.album ?? ""}`;
    const trackRefId = uuidV5(identity, TRACK_NAMESPACE);
    if (!trackRefs.has(trackRefId)) {
      trackRefs.set(trackRefId, {
        schema_version: 1, track_ref_id: trackRefId, revision: 1, identity_status: "resolved",
        display_label: clip(`${title} - ${artists.join(", ")}`, 512), title,
        artist_credits: artists.map((name) => ({ name, role: "unknown" })),
        ...(play.song.album ? { release: { title: clip(play.song.album, 512) } } : {}),
        ...(Number.isSafeInteger(play.song.duration_ms) && play.song.duration_ms > 0 ? { duration_ms: play.song.duration_ms } : {}),
        external_refs: [{ system: "apple_music", entity_type: "apple_music.music_app_track", external_id: sha256(identity) }],
        created_at: endedAt, resolved_at: endedAt,
      });
    }
    const fingerprint = sha256(`apple_music.music_app\0${subject}\0${identity}\0${endedAt}`);
    listeningEvents.push({
      schema_version: 1, listening_event_id: uuidV5(fingerprint, EVENT_NAMESPACE), subject_id: subject,
      track_ref_id: trackRefId, track_ref_revision: 1,
      event_type: play.skipped ? "play_skipped" : "play_observed",
      // As Spotify's: when the play ended.
      occurred_at: endedAt, ingested_at: capturedAt, played_ms: play.played_ms, interaction_mode: "unknown",
      context: { context_type: play.playlist ? "playlist" : "unknown" },
      extensions: { "apple_music.skipped": play.skipped, "apple_music.completed": play.completed },
      provenance: { source_kind: "tool", captured_at: capturedAt,
        external_ref: { system: "apple_music", entity_type: "apple_music.music_app_play", external_id: fingerprint } },
      deduplication_key: fingerprint,
    });
    cursor = Math.max(cursor, Date.parse(endedAt));
  }
  return { source_key: MUSIC_APP_LISTENING_SOURCE, captured_at: capturedAt, cursor_after_ms: cursor || null, window_full: false,
    track_refs: [...trackRefs.values()], listening_events: listeningEvents };
}

/**
 * Follows the Music app from its reads. `observe` takes each nowPlaying answer; `record` gets
 * each finished play. `watch` reads the app itself when nothing else has for a while, but only
 * once a read has shown that the listener let Moondog see the Music app, so it never asks first.
 */
export function createMusicAppListening({ read, record, now = Date.now, watchMs = MUSIC_APP_WATCH_MS, allowed: alreadyAllowed = false,
  setTimer = setInterval, clearTimer = clearInterval }) {
  let current = null;
  let allowed = alreadyAllowed;
  let lastRead = 0;
  let timer = null;

  function finish({ ended = false } = {}) {
    const play = current;
    current = null;
    if (!play || play.playedMs < HEARD_MS) return;
    const duration = play.song.duration_ms;
    const completed = ended || (Number.isSafeInteger(duration) && duration > 0 && play.furthestMs >= duration - END_SLACK_MS);
    const skipped = !completed && play.playedMs < COUNTED_PLAY_MS;
    try {
      record({ song: play.song, playlist: play.playlist, ended_at: play.lastAt, played_ms: Math.round(play.playedMs), skipped, completed });
    } catch { /* A play that can't be stored is let go; the next one tries again. */ }
  }

  function observe(answer, at = now()) {
    lastRead = at;
    if (!answer || answer.state === "unavailable" || answer.state === "not_allowed") return;
    // A closed Music app answers without asking the listener anything; a running one answers only
    // once they let Moondog see it.
    if (answer.state !== "not_running") allowed = true;
    const song = answer.song;
    if (answer.state === "not_running" || answer.state === "stopped" || !song?.title || !song.artists?.length) {
      finish();
      return;
    }
    const position = Number.isFinite(answer.position_ms) ? answer.position_ms : 0;
    const playing = answer.state === "playing";
    const key = songKey(song);
    if (current?.key === key) {
      // A position back near the start after the song had played on is the same song again, as on repeat.
      const again = position < RESTART_MS && current.lastPositionMs > position + RESTART_MS;
      if (!again) {
        // Music that was playing at the last read played until about now, even if it is paused now.
        if (current.playing) {
          const moved = position - current.lastPositionMs;
          if (moved > 0) current.playedMs += Math.min(moved, at - current.lastAt + READ_SLACK_MS);
        }
        Object.assign(current, { lastAt: at, lastPositionMs: position, playing, furthestMs: Math.max(current.furthestMs, position) });
        return;
      }
      finish({ ended: current.furthestMs >= (song.duration_ms ?? Infinity) - END_SLACK_MS });
    } else {
      finish();
    }
    current = { key, song, playlist: answer.playlist?.name ?? null, lastAt: at, lastPositionMs: position, furthestMs: position, playing, playedMs: 0 };
  }

  return {
    observe,
    /** Reads the Music app on a slow clock, between other reads, once the listener has allowed it. */
    watch() {
      if (timer) return;
      timer = setTimer(() => {
        if (!allowed || now() - lastRead < watchMs - 1_000) return;
        read().then((answer) => observe(answer), () => {});
      }, watchMs);
      timer?.unref?.();
    },
    /** Stores the play in progress, as when the room closes. */
    stop() {
      if (timer) clearTimer(timer);
      timer = null;
      finish();
    },
    get playing() { return current ? { song: current.song, played_ms: Math.round(current.playedMs) } : null; },
  };
}
