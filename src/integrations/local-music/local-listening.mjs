// What Moondog plays of the listener's own files, kept as dated plays in their listening history beside those from
// Spotify and the Music app. The player says when a song starts, waits, pauses and gives way; the time between is
// what was heard, so a seek adds nothing.
import { COUNTED_PLAY_MS } from "../../core/play-follower.mjs";
import { projectMusicAppPlays } from "../apple-music/music-app-listening.mjs";

const HEARD_MS = 2_000;
// Events can place a song's end this much early.
const END_SLACK_MS = 3_000;

export const projectLocalPlays = (given) => projectMusicAppPlays({ ...given,
  source: { key: "local.files", system: "local", track: "local.track", play: "local.play", id: "file" } });

/**
 * player is Moondog's own, in the window or the terminal, and describe(id) a file's song or null. record gets each
 * finished play in the shape the play follower gives.
 */
export function createLocalListening({ player, describe, record, now = Date.now }) {
  let current = null;

  function pause(at) {
    if (current?.since === null || !current) return;
    current.heard += Math.max(0, at - current.since);
    current.since = null;
    current.heardAt = at;
  }
  function finish(at) {
    pause(at);
    const play = current;
    current = null;
    if (!play) return;
    const duration = play.song.duration_ms;
    const played = Math.round(Math.min(play.heard, duration ?? Infinity));
    if (played < HEARD_MS) return;
    const completed = duration !== null && played >= duration - Math.min(END_SLACK_MS, duration / 10);
    record({ song: play.song, playlist: null, first_observed_at: play.firstAt, ended_at: play.heardAt, played_ms: played,
      skipped: !completed && played < COUNTED_PLAY_MS, completed });
  }

  const unsubscribe = player.subscribe((event) => {
    const at = now();
    if (event.type === "stopped" || event.type === "queue") { finish(at); return; }
    if (!["loading", "playing", "paused"].includes(event.type)) return;
    const playing = player.nowPlaying();
    const id = playing?.song?.local === true ? playing.song.id : null;
    // A song that is both loaded again and in the same place is the one already playing, waiting for its sound.
    if (current && (current.id !== id || current.position !== playing.position)) finish(at);
    if (!id) return;
    if (event.type !== "playing") { pause(at); return; }
    if (!current) {
      const song = describe(id);
      if (!song) return;
      current = { id, position: playing.position, song, firstAt: at, heardAt: at, heard: 0, since: at };
    } else current.since ??= at;
  });
  return {
    /** Keeps the play in progress, as when the room closes. */
    stop() { unsubscribe?.(); finish(now()); },
  };
}
