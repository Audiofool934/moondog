// The waterfall at the dog's neck on the engraved record (engraving.mjs). The neck has no cut edge: pieces of its lines
// come loose there, fall across the grooves, crumble into grains on the way and are gone before the rim. The head and
// the body above never move.
//
// Nothing in it repeats. When a piece comes loose, its length, how it crumbles, how fast and how far it falls are drawn
// by lot, anew each time the window opens. The song's tempo only sets the pace: a piece falls half a row, one row or two
// rows a beat, give or take, and never faster than FASTEST, so a quick song doesn't rush it.

// Rows a second.
const FASTEST = 4;
const STEPS = [0.5, 1, 1, 2];
// The pace with no song to hear, in beats a minute.
const UNHEARD = 84;
// How many rows further some columns fall than their room; the drawing fades what comes near the rim.
const FURTHER = 6;
// Seconds, on average, before a column that is free lets go of its next piece, and how many of them fall past the usual reach.
const GAP = 0.5, SPILL = 0.8;
// Seconds a piece takes to appear, and then to come up to its pace.
const FORMS = 1.1, GATHERS = 1.6;
// How many bits a piece crumbles into.
const BITS = 5;
// Rows a piece keeps from the one before it in its column.
const APART = 2.2;

const soft = (at) => { const k = Math.min(1, Math.max(0, at)); return k * k * (3 - 2 * k); };

/**
 * `room` is how many rows each column has under the neck's edge before the rim, and `falls[column]` how many of them the
 * grooves give way to it.
 */
export function createWaterfall({ room, random = Math.random }) {
  const between = (low, high) => low + (high - low) * random();
  const lot = (mean) => -Math.log(1 - random() * 0.98) * mean;
  // Some columns run more than others.
  const columns = room.map((rows) => ({ rows: rows + random() ** 1.6 * FURTHER, busy: between(0.55, 1.6), wait: lot(GAP), falling: [] }));

  function step(seconds, tempo) {
    const beat = (tempo || UNHEARD) / 60;
    for (const column of columns) {
      column.wait -= seconds * column.busy;
      if (column.wait <= 0 && !(column.falling.at(-1)?.fallen < APART + 0.4)) {
        column.falling.push({
          age: 0, fallen: 0, step: STEPS[Math.floor(random() * STEPS.length)], own: between(0.75, 1.25),
          reach: column.rows * between(0.45, 1) + (random() < SPILL ? between(1, 6) : 0),
          look: { aside: between(-0.5, 0.5), from: random(), long: 0.35 + 1.5 * random() ** 1.7, bits: Array.from({ length: BITS }, () => [between(-1, 1), between(-1, 1), between(0.55, 1.3)]) },
        });
        column.wait = lot(GAP);
      }
      let ahead = Infinity;
      for (const piece of column.falling) {
        piece.age += seconds;
        const pace = Math.min(FASTEST, beat * piece.step * piece.own) * soft((piece.age - FORMS * 0.7) / GATHERS);
        piece.fallen = Math.max(piece.fallen, Math.min(ahead - APART, piece.fallen + pace * seconds));
        ahead = piece.fallen;
      }
      while (column.falling[0]?.fallen >= column.falling[0]?.reach) column.falling.shift();
    }
  }
  // It has been falling a while when it is first seen.
  for (let at = 0; at < 400; at += 1) step(0.1);

  return {
    falls: columns.map(({ rows }) => rows * between(0.55, 1)),
    step,
    /**
     * Each loose piece: its column, how many rows it has fallen and what share of its way that is, and how strong it is, 0
     * to 1. Then its look: how far beside the column and up the neck it began, its length in columns, and for each bit
     * how far that strays across and down, and its size.
     */
    pieces: () => columns.flatMap(({ falling }, column) => falling.map(({ age, fallen, reach, look }) => {
      const way = Math.min(1, fallen / reach);
      return { column, fallen, way, strong: soft(age / FORMS) * (1 - 0.35 * way) * soft((1 - way) / 0.25), ...look };
    })),
  };
}
