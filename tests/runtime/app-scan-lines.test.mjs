import assert from "node:assert/strict";
import test from "node:test";

import { createReach, lowerEdge, ROWS, strength } from "../../app/renderer/scan-lines.mjs";

const chance = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const heard = (loud, seconds) => ({ loud: [loud, loud, loud], depths: [new Float32Array(12).fill(loud * 0.6)], sway: seconds * 0.75 });
const PLACES = 61;

function play(loud, random, seconds = 40) {
  const reach = createReach({ random });
  let before = [...reach.at(PLACES)], fastest = 0;
  const low = [...before], high = [...before];
  for (let frame = 1; frame <= seconds * 30; frame += 1) {
    reach.step(1 / 30, heard(loud, frame / 30));
    const now = [...reach.at(PLACES)];
    now.forEach((depth, at) => {
      fastest = Math.max(fastest, Math.abs(depth - before[at]) * 30);
      low[at] = Math.min(low[at], depth);
      high[at] = Math.max(high[at], depth);
    });
    before = now;
  }
  return { fastest, low, high, last: before, reach };
}

test("the lines under the composer fade downward and toward both ends, and stay in their place", () => {
  for (let row = 1; row < ROWS; row += 1) assert.ok(strength(row, 0.5) < strength(row - 1, 0.5), `row ${row} is fainter than the one above`);
  for (const [near, far] of [[0.5, 0.3], [0.3, 0.1], [0.1, 0], [0.7, 0.9]]) assert.ok(strength(0, far) < strength(0, near), `${far} is fainter than ${near}`);
  assert.equal(strength(0, 0), 0);
  assert.equal(strength(0, 0.5), 1);
});

test("the lines reach further down with the music, slowly, by chance, and lie at rest in silence", () => {
  for (const seed of [11, 2026, 90210]) {
    const { fastest, low, high } = play(0.8, chance(seed));
    assert.ok(fastest <= 3.01, `no place moves more than three rows a second: ${fastest}`);
    assert.ok(Math.max(...high) <= ROWS);
    const middle = high.slice(12, -12).map((depth, at) => depth - low[at + 12]);
    assert.ok(Math.min(...middle) > 0.5, `every place moves, the least by ${Math.min(...middle)}`);
  }
  assert.notDeepEqual(play(0.8, Math.random, 5).last, play(0.8, Math.random, 5).last, "no two are alike");
  const rest = [...createReach().at(PLACES)];
  assert.deepEqual(play(0, chance(7)).last.map((depth) => depth.toFixed(3)), rest.map((depth) => depth.toFixed(3)));
  const { reach } = play(0.8, chance(7), 5);
  reach.settle();
  assert.deepEqual([...reach.at(PLACES)], rest);
});

test("the lines lie along the composer's lower edge and round its corners, evenly, whatever its corner", () => {
  for (const [radius, bend] of [[12, 1], [16, 1.5]]) {
    const edge = lowerEdge(640, radius, bend), power = 2 ** bend;
    assert.deepEqual([edge[0].x, edge[0].y, edge.at(-1).x, edge.at(-1).y], [0, 0, 640, 0]);
    edge.forEach(({ x, y, out }, at) => {
      if (at) assert.ok(Math.hypot(x - edge[at - 1].x, y - edge[at - 1].y) < 1.2, "no gap where a corner meets the straight edge");
      if (x < radius) assert.ok(Math.abs((1 - x / radius) ** power + (y / radius) ** power - 1) < 1e-6, "it is on the corner");
      assert.ok(Math.abs(Math.hypot(...out) - 1) < 1e-9 && out[1] > -1e-9, "out is away from the composer");
    });
    assert.equal(edge[Math.floor(edge.length / 2)].out[1], 1, "under the middle, out is down");
  }
});
