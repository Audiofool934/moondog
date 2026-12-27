// The waterfall at the dog's neck on the engraved record (engraving.mjs). The neck has no cut edge: its columns of bars
// end unevenly, and bars come loose under them, fall across the grooves, grow narrow and are gone before the rim. The
// head and the body above never move.
//
// Nothing in it repeats. Where each column ends, when a bar comes loose, how fast and how far it falls are drawn by lot,
// anew each time the window opens. The song's tempo only sets the pace: a bar falls half a row, one row or two rows a
// beat, give or take, and never faster than FASTEST, so a quick song doesn't rush it.

// Rows a second.
const FASTEST = 4;
const STEPS = [0.5, 1, 1, 2];
// The pace with no song to hear, in beats a minute.
const UNHEARD = 84;
// How many rows a column may end above the neck's edge.
const RAGGED = 13;
// Seconds, on average, before a column that is free lets go of its next bar, and how many bars fall past the usual reach.
const GAP = 0.5, SPILL = 0.8;
// Seconds a bar takes to appear, and then to come up to its pace.
const FORMS = 1.1, GATHERS = 1.6;
// Rows a bar keeps from the one before it in its column.
const APART = 2.2;

const soft = (at) => { const k = Math.min(1, Math.max(0, at)); return k * k * (3 - 2 * k); };

/**
 * `room` is how many rows each column has under the neck's edge before the rim. `ends[column]` is how many rows above the edge that column stops, and `falls[column]` how far
 * down the grooves give way to it.
 */
export function createWaterfall({ room, random = Math.random }) {
  const between = (low, high) => low + (high - low) * random();
  const lot = (mean) => -Math.log(1 - random() * 0.98) * mean;
  const ends = room.map(() => Math.floor(random() ** 1.6 * RAGGED));
  // Some columns run more than others.
  const columns = room.map((rows, at) => ({ rows: rows + ends[at], busy: between(0.55, 1.6), wait: lot(GAP), falling: [] }));

  function step(seconds, tempo) {
    const beat = (tempo || UNHEARD) / 60;
    for (const column of columns) {
      column.wait -= seconds * column.busy;
      if (column.wait <= 0 && !(column.falling.at(-1)?.fallen < APART + 0.4)) {
        column.falling.push({ age: 0, fallen: 0, step: STEPS[Math.floor(random() * STEPS.length)], own: between(0.75, 1.25), reach: column.rows * between(0.45, 1) + (random() < SPILL ? between(1, 6) : 0) });
        column.wait = lot(GAP);
      }
      let ahead = Infinity;
      for (const bar of column.falling) {
        bar.age += seconds;
        const pace = Math.min(FASTEST, beat * bar.step * bar.own) * soft((bar.age - FORMS * 0.7) / GATHERS);
        bar.fallen = Math.max(bar.fallen, Math.min(ahead - APART, bar.fallen + pace * seconds));
        ahead = bar.fallen;
      }
      while (column.falling[0]?.fallen >= column.falling[0]?.reach) column.falling.shift();
    }
  }
  // It has been falling a while when it is first seen.
  for (let at = 0; at < 400; at += 1) step(0.1);

  return {
    ends,
    falls: columns.map(({ rows }) => rows * between(0.55, 1)),
    step,
    /** Each loose bar: its column, how many rows it has fallen from the column's end, how strong it is and how wide, 0 to 1. */
    bars: () => columns.flatMap(({ falling }, column) => falling.map(({ age, fallen, reach }) => {
      const way = fallen / reach;
      return { column, fallen, strong: soft(age / FORMS) * (1 - 0.35 * way) * soft((1 - way) / 0.25), wide: 1 - 0.5 * soft(way) };
    })),
  };
}
