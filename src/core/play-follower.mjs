// Follows one player from its reads and tells each finished play apart: a play that reached 30
// seconds, or the song's end, is a play; a shorter one is a skip. The Music app's plays go into the
// listening history this way, and the songs Moondog starts on Spotify get their outcome.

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

const songKey = (song) => song.id ? `id:${song.id}` : `song:${song.title}\n${song.artists.join(", ")}\n${song.album ?? ""}`;

/**
 * `observe` takes each read: { state: "playing" | "paused" | "stopped" | ..., song: { id, title,
 * artists, album, duration_ms }, position_ms, playlist }. Any state but playing or paused, or no
 * song, ends the play in progress. `record` gets each finished play: { song, playlist, ended_at,
 * played_ms, skipped, completed }.
 */
export function createPlayFollower({ record }) {
  let current = null;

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

  function observe(answer, at) {
    const song = answer?.song;
    if (!["playing", "paused"].includes(answer?.state) || !song?.title || !song.artists?.length) {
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

  return { observe, finish: () => finish() };
}
