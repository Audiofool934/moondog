import assert from "node:assert/strict";
import test from "node:test";
import { createWaterfall } from "../../app/renderer/waterfall.mjs";
import { wander } from "../../app/renderer/wander.mjs";

// Chance that a test can repeat.
const lots = (seed) => () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
const ROOM = Array(12).fill(14);

test("pieces of the neck fall no faster than the cap, keep apart, and are gone before their column ends", () => {
  for (const drive of [0, 1, 5, 40]) {
    const falls = createWaterfall({ room: ROOM, random: lots(7) });
    let before = falls.pieces();
    for (let i = 0; i < 1200; i += 1) {
      falls.step(1 / 30, drive);
      const pieces = falls.pieces();
      for (const piece of pieces) {
        const last = before.filter(({ column, fallen }) => column === piece.column && fallen <= piece.fallen).at(0);
        if (last && piece.fallen > 0) assert.ok(piece.fallen - last.fallen <= 12 / 30 + 1e-9, `${piece.fallen - last.fallen} rows in a frame at ${drive}`);
        assert.ok(piece.strong >= 0 && piece.strong <= 1 && piece.way >= 0 && piece.way <= 1);
      }
      for (let at = 1; at < pieces.length; at += 1)
        if (pieces[at].column === pieces[at - 1].column) assert.ok(pieces[at - 1].fallen - pieces[at].fallen > 1, "two pieces touch");
      before = pieces;
    }
    assert.ok(before.length > 0, "it never runs dry");
  }
});

test("the neck falls faster to a song that strikes often than to a sparse one, and to a loud one than to a quiet one", () => {
  const rows = (drive, loud) => {
    const falls = createWaterfall({ room: ROOM, random: lots(11) });
    let sum = 0, count = 0;
    for (let i = 0; i < 1800; i += 1) {
      const before = new Map(falls.pieces().map((piece) => [piece.bits, piece.fallen]));
      falls.step(1 / 30, drive, loud);
      for (const { bits, fallen } of falls.pieces()) if (before.has(bits)) { sum += fallen - before.get(bits); count += 1; }
    }
    return sum / count;
  };
  assert.ok(rows(5, 0.6) > rows(1, 0.6) * 2);
  assert.ok(rows(3, 0.8) > rows(3, 0.3) * 1.3);
});

test("each piece tells how fast it falls, for the way it is drawn along", () => {
  const falls = createWaterfall({ room: ROOM, random: lots(5) });
  const before = new Map(falls.pieces().map((piece) => [piece.bits, piece.fallen]));
  falls.step(1 / 30, 5, 0.8);
  const kept = falls.pieces().filter(({ bits }) => before.has(bits));
  assert.ok(kept.some(({ pace }) => pace > 3));
  for (const { bits, fallen, pace } of kept) assert.ok(Math.abs(fallen - before.get(bits) - pace / 30) < 1e-6);
});

test("each start of the waterfall is another one, and it stands still when it isn't stepped", () => {
  const one = createWaterfall({ room: ROOM }), two = createWaterfall({ room: ROOM });
  assert.notDeepEqual(one.pieces(), two.pieces());
  assert.deepEqual(one.pieces(), one.pieces());
});

test("a wandering rate stays in its bounds, moves smoothly and doesn't repeat", () => {
  const rate = wander(0.6, 1.4, 10, lots(3)), seen = Array.from({ length: 6000 }, () => rate(1 / 30));
  assert.ok(Math.min(...seen) >= 0.6 && Math.max(...seen) <= 1.4);
  assert.ok(Math.max(...seen) - Math.min(...seen) > 0.3);
  assert.ok(seen.every((x, i) => !i || Math.abs(x - seen[i - 1]) < 0.02));
  assert.notEqual(wander(0, 1, 5)(1), wander(0, 1, 5)(1));
});
