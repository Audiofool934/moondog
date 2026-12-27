// What the needle leaves on the groove behind it: one line or two at a time, never the same twice. A line begins under the
// needle and is drawn out as the record turns, until the needle lets go of it; then it rides away and wears off.

const LANES = [0, 0, 1, -1, -2];   // which groove it falls on, counted inward from the needle's own
const SECOND = 0.5;                // how often another joins while one is being drawn

/** Lines of `{ lane, from, to, seed, heavy }`, `from` and `to` in turns behind the needle. */
export function needleMarks(random = Math.random) {
  const within = (low, high) => low + (high - low) * random();
  let lines = [];

  function begin() {
    const free = LANES.filter((lane) => lines.every((line) => line.lane !== lane));
    const long = within(0.09, 0.36);
    lines.push({
      lane: free[Math.floor(random() * free.length)], from: 0, to: 0, seed: within(0, 90), heavy: within(0.2, 0.34),
      long, held: within(0.12, 0.5),   // how long it grows, and for how much of a turn the needle keeps drawing it
      joined: random() < SECOND ? within(0.04, 0.3) : Infinity,
    });
  }

  return {
    get lines() { return lines; },
    /** Moves everything on by a share of a turn. */
    step(turned) {
      for (const line of [...lines]) {
        line.held -= turned;
        line.joined -= turned;
        line.to = Math.min(line.long, line.to + turned);
        if (line.held < 0) line.from += turned;
        if (line.joined < 0 && line.held > 0 && lines.length < 2) { line.joined = Infinity; begin(); }
      }
      lines = lines.filter((line) => line.from < line.to || line.held > 0);
      // The needle is never without one for long: the next begins as the last is let go, or once there is room.
      if (lines.length < 2 && lines.every((line) => line.held <= 0)) begin();
    },
    /** A single line, part drawn already: how the needle finds the groove when it comes down. */
    settle() { lines = []; begin(); lines[0].to = lines[0].long * within(0.45, 0.9); },
  };
}
