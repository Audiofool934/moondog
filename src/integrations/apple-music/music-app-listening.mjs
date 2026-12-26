// What the listener plays in the Music app on this Mac, kept as dated plays in their listening
// history, as Spotify's recent plays are. Apple gives no play history to read later, so the room
// keeps watch while it is open: every read of the Music app, the window's and its own, shows how
// far the playing song got. A play that reached 30 seconds, or the song's end, is a play; a
// shorter one is a skip. Each is stored when the next song starts or the music stops.
import { createHash } from "node:crypto";

import { within } from "../../core/host.mjs";
import { createPlayFollower } from "../../core/play-follower.mjs";
import { isUuid, uuidV5 } from "../../core/uuid-v5.mjs";

export { COUNTED_PLAY_MS } from "../../core/play-follower.mjs";
const MUSIC_APP = { key: "apple_music.music_app", system: "apple_music", track: "apple_music.music_app_track", play: "apple_music.music_app_play", id: "library" };
const TRACK_NAMESPACE = "5c4f693a-f35c-40e6-a9f6-653067b014c7";
const EVENT_NAMESPACE = "4943e59e-6f5f-4e47-a055-d233a687eae8";

// The room reads the Music app itself this often when nothing else has.
const MUSIC_APP_WATCH_MS = 20_000;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const clip = (value, maximum) => Array.from(String(value).replace(/\s+/gu, " ").trim()).slice(0, maximum).join("");


/** The listening-history bundle for finished Music app plays (at most 50), or for another player's on this computer. */
export function projectMusicAppPlays({ subjectId, plays, source = MUSIC_APP, capturedAt = new Date().toISOString() }) {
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
    const identity = play.song.id ? `${source.id}\0${play.song.id}` : `named\0${title}\0${artists.join("\0")}\0${play.song.album ?? ""}`;
    const trackRefId = uuidV5(identity, TRACK_NAMESPACE);
    if (!trackRefs.has(trackRefId)) {
      trackRefs.set(trackRefId, {
        schema_version: 1, track_ref_id: trackRefId, revision: 1, identity_status: "resolved",
        display_label: clip(`${title} - ${artists.join(", ")}`, 512), title,
        artist_credits: artists.map((name) => ({ name, role: "unknown" })),
        ...(play.song.album ? { release: { title: clip(play.song.album, 512) } } : {}),
        ...(Number.isSafeInteger(play.song.duration_ms) && play.song.duration_ms > 0 ? { duration_ms: play.song.duration_ms } : {}),
        external_refs: [{ system: source.system, entity_type: source.track, external_id: sha256(identity) }],
        created_at: endedAt, resolved_at: endedAt,
      });
    }
    // Two rooms can hear one song end together after joining it at different times; the store tells which heard more.
    const fingerprint = sha256(`${source.key}\0${subject}\0${identity}\0${endedAt}\0${play.played_ms}`);
    listeningEvents.push({
      schema_version: 1, listening_event_id: uuidV5(fingerprint, EVENT_NAMESPACE), subject_id: subject,
      track_ref_id: trackRefId, track_ref_revision: 1,
      event_type: play.skipped ? "play_skipped" : "play_observed",
      // As Spotify's: when the play ended.
      occurred_at: endedAt, ingested_at: capturedAt, played_ms: play.played_ms, interaction_mode: "unknown",
      context: { context_type: play.playlist ? "playlist" : "unknown" },
      extensions: { [`${source.system}.skipped`]: play.skipped, [`${source.system}.completed`]: play.completed,
        // A pause makes a play span more time than it was heard for.
        ...(Number.isFinite(play.first_observed_at) ? { [`${source.system}.first_observed_at`]: new Date(play.first_observed_at).toISOString() } : {}) },
      provenance: { source_kind: "tool", captured_at: capturedAt,
        external_ref: { system: source.system, entity_type: source.play, external_id: fingerprint } },
      deduplication_key: fingerprint,
    });
    cursor = Math.max(cursor, Date.parse(endedAt));
  }
  return { source_key: source.key, captured_at: capturedAt, cursor_after_ms: cursor || null, window_full: false,
    track_refs: [...trackRefs.values()], listening_events: listeningEvents };
}

/**
 * Follows the Music app from its reads. `observe` takes each nowPlaying answer; `record` gets
 * each finished play. `watch` reads the app itself when nothing else has for a while, but only
 * once a read has shown that the listener let Moondog see the Music app, so it never asks first.
 */
export function createMusicAppListening({ read, record, now = Date.now, watchMs = MUSIC_APP_WATCH_MS, allowed: alreadyAllowed = false,
  setTimer = setInterval, clearTimer = clearInterval }) {
  let allowed = alreadyAllowed;
  let lastRead = 0;
  let timer = null;
  const follower = createPlayFollower({ record });

  function observe(answer, at = now()) {
    lastRead = at;
    if (!answer || answer.state === "unavailable" || answer.state === "not_allowed") return;
    // A closed Music app answers without asking the listener anything; a running one answers only
    // once they let Moondog see it.
    if (answer.state !== "not_running") allowed = true;
    follower.observe(answer, at);
  }

  return {
    observe,
    /** Reads the Music app on a slow clock, between other reads, once the listener has allowed it. */
    watch() {
      if (timer) return;
      timer = setTimer(() => {
        if (!allowed || within(lastRead, watchMs - 1_000, now())) return;
        read().then((answer) => observe(answer), () => {});
      }, watchMs);
      timer?.unref?.();
    },
    /** Stores the play in progress, as when the room closes. */
    stop() {
      if (timer) clearTimer(timer);
      timer = null;
      follower.finish();
    },
  };
}
