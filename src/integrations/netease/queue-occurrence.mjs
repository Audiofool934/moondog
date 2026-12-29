// Only the adapter holds this occurrence. Reading the public queue returns its song.
import { COUNTED_PLAY_MS } from "../../core/play-follower.mjs";

const MIN_HEARD_MS = 2_000;
// Some ncm-cli clocks report only whole seconds.
const POSITION_SLACK_MS = 1_000;

export class NeteaseQueueOccurrence {
  #keepAliveMs;
  #started = false;
  #finished = false;
  #continuous = true;
  #heardBeforeSegment = 0;
  #segmentMoved = 0;
  #segmentElapsed = 0;
  #playingSince = null;
  #elapsedSinceRead = 0;
  #sample = null;
  #paused = false;
  #record = null;
  #outcome = null;

  constructor(song, keepAliveMs) {
    this.song = song;
    this.#keepAliveMs = keepAliveMs;
  }

  bind(record) {
    if (this.#finished && !this.#outcome) return;
    if (typeof record !== "function") { this.discard(); return; }
    this.#record = record;
    this.#deliver();
  }

  get tracking() { return !this.#finished && this.#record !== null; }

  #deliver() {
    if (!this.#record || !this.#outcome) return;
    const record = this.#record, result = this.#outcome;
    this.#record = null;
    this.#outcome = null;
    try { record(result)?.catch?.(() => {}); } catch { /* Playback continues if the ledger is unavailable. */ }
  }

  get #heardMs() {
    // A whole-second clock can move one second and then two between 1.5-second reads.
    // Bound the accumulated distance by elapsed playing time across the segment.
    return this.#heardBeforeSegment + Math.max(0, Math.min(this.#segmentMoved, this.#segmentElapsed));
  }

  #finish(outcome, at, limit = Infinity) {
    this.#finished = true;
    this.#sample = null;
    this.#outcome = { outcome, heardMs: Math.round(Math.min(this.#heardMs, limit)), at: new Date(at).toISOString() };
    this.#deliver();
  }

  discard() {
    if (this.#finished) return;
    this.#finished = true;
    this.#sample = null;
    this.#record = null;
  }

  start(now) {
    // Going Back to a previously visited slot is the listener's replay of that recording.
    if (this.#started) { this.discard(); return; }
    this.#started = true;
    this.observe(now);
  }

  /** The same play begins anew, because the player could not keep it. */
  again() {
    if (this.#finished) return;
    this.seek();
    this.#heardBeforeSegment = 0;
    this.#continuous = true;
    this.#started = false;
  }

  seek() {
    this.#heardBeforeSegment = this.#heardMs;
    this.#segmentMoved = 0;
    this.#segmentElapsed = 0;
    this.#playingSince = null;
    this.#elapsedSinceRead = 0;
    this.#sample = null;
    this.#continuous = false;
  }

  #tick(playing, at) {
    if (this.#playingSince !== null) this.#elapsedSinceRead += Math.max(0, at - this.#playingSince);
    this.#playingSince = playing ? at : null;
  }

  setPaused(paused) {
    if (!this.#started || this.#finished) return;
    this.#paused = paused;
    // The next read supplies the parked position. Count the time between the last
    // poll and the pause, including when the listener resumes before the next poll.
    this.#tick(!paused, Date.now());
  }

  observe(now) {
    if (!this.#started || this.#finished) return;
    if (!["playing", "paused", "stopped"].includes(now?.status) || !Number.isFinite(now.position) || now.position < 0) {
      this.seek();
      return;
    }
    const at = Date.now();
    const position = Math.round(now.position * 1000);
    const playing = now.status === "playing" && !this.#paused;
    this.#tick(playing, at);
    const elapsed = this.#elapsedSinceRead;
    this.#elapsedSinceRead = 0;
    const previous = this.#sample;
    if (previous) {
      const moved = position - previous.position;
      // An unexpected restart may be a second player selecting the same recording.
      if (moved < -1000 && position < 5000) { this.discard(); return; }
      if (at < previous.at || elapsed > Math.max(5_000, 4 * this.#keepAliveMs) ||
          moved < -POSITION_SLACK_MS || moved > elapsed + POSITION_SLACK_MS) {
        this.seek();
        this.#playingSince = playing ? at : null;
      } else if (elapsed > 0) {
        this.#segmentMoved += moved;
        this.#segmentElapsed += elapsed;
      }
    }
    this.#sample = { at, position, playing };
    // A pause is also called "stopped". A known recording parked at its measured duration
    // is an end only if its positions slowly reached that duration while it was playing.
    const duration = Number.isFinite(now.duration) ? Math.round(now.duration * 1000) : 0;
    if (now.status === "stopped" && !this.#paused && duration > 0 && position >= duration) {
      const tolerance = Math.min(2_000, duration * 0.1);
      if ((elapsed > 0 || previous?.playing) && this.#continuous && this.#heardMs >= MIN_HEARD_MS && this.#heardMs >= duration - tolerance) {
        this.#finish("completed", at, duration);
      } else this.discard();
    }
  }

  handoff() {
    if (this.#finished) return;
    if (!this.#sample || this.#heardMs < MIN_HEARD_MS) { this.discard(); return; }
    this.#finish(this.#heardMs < COUNTED_PLAY_MS ? "skipped" : "partial", this.#sample.at);
  }
}
