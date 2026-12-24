// Follows the Music app's local listening and the desktop's Spotify plays from their player reads.
export const COUNTED_PLAY_MS = 30_000;
const HEARD_MS = 2_000;
const POSITION_SLACK_MS = 1_500;
const STOP_SLACK_MS = 2_000;
// The hidden window reads every 60 seconds. A longer interruption cannot establish a handoff.
const MAX_READ_GAP_MS = 65_000;
const RESTART_MS = 5_000;

const songKey = (song) => song.id ? `id:${song.id}` : `song:${song.title}\n${song.artists.join(", ")}\n${song.album ?? ""}`;

/**
 * Each observed occurrence keeps the time it was first seen, the initial playhead when available,
 * and the time actually supported by the player and clock. A stopped player or a changed song can
 * show an end. Closing the observer only saves what it already heard.
 */
export function createPlayFollower({ record }) {
  let current = null;

  function finish({ tail = null, observedEnd = true } = {}) {
    const play = current;
    current = null;
    if (!play) return;
    const playedMs = Math.round(Math.min(play.heard + play.runHeard + (tail ?? 0), play.duration ?? Infinity));
    if (playedMs < HEARD_MS) return;
    try {
      record({ song: play.song, playlist: play.playlist, first_observed_at: play.firstAt, first_position_ms: play.firstPosition,
        ended_at: tail > 0 ? play.at + tail : play.heardAt,
        played_ms: playedMs, skipped: observedEnd && tail === null && playedMs < COUNTED_PLAY_MS, completed: tail !== null });
    } catch { /* A play that can't be stored is let go; the next one tries again. */ }
  }

  // A new song's position tells how long ago it began. If that agrees with the previous
  // song's remaining time, it corroborates a natural handoff between ordinary polls.
  // Return the supported last milliseconds, zero for an observed stop, or null for no confirmed end.
  function ending(at, nextPosition) {
    const play = current;
    const duration = play?.duration;
    if (!play?.playing || play.position === null || duration === null) return null;
    const elapsed = at - play.at;
    if (elapsed < 0 || elapsed > MAX_READ_GAP_MS) return null;
    const left = Math.max(0, duration - play.position);
    const slack = Math.min(POSITION_SLACK_MS, duration / 10);
    let tail = null;
    if (nextPosition !== null) {
      const beforeNext = elapsed - nextPosition;
      if (beforeNext >= 0 && Math.abs(beforeNext - left) <= slack) tail = Math.min(beforeNext, left);
    } else if (play.heard + play.runHeard >= HEARD_MS && left <= Math.min(10_000, duration / 10) && Math.abs(elapsed - left) <= STOP_SLACK_MS) {
      // A stopped player has no successor timestamp. Keep only the directly observed duration.
      tail = 0;
    }
    // After a seek or lost interval, require a counted play (or the short song) of reliable movement since it.
    if (tail !== null && play.heardBeforeGap !== null &&
        play.heard + play.runHeard + tail - play.heardBeforeGap < Math.min(COUNTED_PLAY_MS, duration - slack)) return null;
    return tail;
  }

  function observe(answer, at) {
    if (!Number.isFinite(at) || (current && at < current.at)) return;
    const song = answer?.song;
    if (!["playing", "paused"].includes(answer?.state) || !song?.title || !song.artists?.length) {
      finish({ tail: answer?.state === "stopped" ? ending(at, null) : null,
        observedEnd: ["stopped", "not_running"].includes(answer?.state) });
      return;
    }
    const duration = Number.isSafeInteger(song.duration_ms) && song.duration_ms > 0 ? song.duration_ms : null;
    const reported = Number.isFinite(answer.position_ms) && answer.position_ms >= 0 ? Math.round(answer.position_ms) : -1;
    const position = Number.isSafeInteger(reported) && reported >= 0 && (duration === null || reported <= duration + POSITION_SLACK_MS)
      ? Math.min(reported, duration ?? Infinity) : null;
    const playing = answer.state === "playing";
    const key = songKey(song);
    if (current) {
      const same = current.key === key;
      const moved = position !== null && current.position !== null ? position - current.position : null;
      const backwards = moved !== null && moved < -POSITION_SLACK_MS;
      const tail = playing && position !== null && (!same || backwards) ? ending(at, position) : null;
      const restarted = backwards && position < RESTART_MS && moved < -RESTART_MS;
      if (!same || tail !== null || restarted) {
        finish({ tail });
      } else {
        const elapsed = at - current.at;
        const plausible = moved !== null && !backwards && moved <= elapsed + POSITION_SLACK_MS && elapsed <= MAX_READ_GAP_MS;
        if (current.playing && plausible && position - current.runPosition <= at - current.runAt + POSITION_SLACK_MS) {
          // Compare the whole uninterrupted stretch so integer-second rounding neither adds nor loses time on each read.
          const supported = Math.min(position - current.runPosition, at - current.runAt);
          if (supported > current.runHeard) {
            current.runHeard = supported;
            current.heardAt = at;
          }
        } else {
          current.heard += current.runHeard;
          if (current.playing || moved === null || Math.abs(moved) > POSITION_SLACK_MS) current.heardBeforeGap = current.heard;
          Object.assign(current, { runHeard: 0, runAt: at, runPosition: position });
        }
        Object.assign(current, { at, position, playing });
        return;
      }
    }
    current = { key, song, duration, playlist: answer.playlist?.name ?? null, firstAt: at, firstPosition: position, at, position, playing,
      heardAt: at, heard: 0, runHeard: 0, runAt: at, runPosition: position, heardBeforeGap: position === null ? 0 : null };
  }

  return { observe, finish: () => finish({ observedEnd: false }) };
}
