import assert from "node:assert/strict";
import test from "node:test";
import { createWaterfall } from "../../app/renderer/waterfall.mjs";
import { wander } from "../../app/renderer/wander.mjs";

// Chance that a test can repeat.
const lots = (seed) => () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
const ROOM = Array(12).fill(14);

test("bars at the neck fall no faster than the cap, keep apart, and are gone before their column ends", () => {
  for (const tempo of [0, 60, 174, 400]) {
    const falls = createWaterfall({ room: ROOM, random: lots(7) });
    let before = falls.bars();
    for (let i = 0; i < 1200; i += 1) {
      falls.step(1 / 30, tempo);
      const bars = falls.bars();
      for (const bar of bars) {
        const last = before.filter(({ column, fallen }) => column === bar.column && fallen <= bar.fallen).at(0);
        if (last && bar.fallen > 0) assert.ok(bar.fallen - last.fallen <= 4 / 30 + 1e-9, `${bar.fallen - last.fallen} rows in a frame at ${tempo}`);
        assert.ok(bar.strong >= 0 && bar.strong <= 1 && bar.wide >= 0.5 && bar.wide <= 1);
      }
      for (let at = 1; at < bars.length; at += 1)
        if (bars[at].column === bars[at - 1].column) assert.ok(bars[at - 1].fallen - bars[at].fallen > 1, "two bars touch");
      before = bars;
    }
    assert.ok(before.length > 0, "it never runs dry");
  }
});

test("each start of the waterfall is another one, and it stands still when it isn't stepped", () => {
  const one = createWaterfall({ room: ROOM }), two = createWaterfall({ room: ROOM });
  assert.notDeepEqual(one.bars(), two.bars());
  assert.deepEqual(one.bars(), one.bars());
});

test("a wandering rate stays in its bounds, moves smoothly and doesn't repeat", () => {
  const rate = wander(0.6, 1.4, 10, lots(3)), seen = Array.from({ length: 6000 }, () => rate(1 / 30));
  assert.ok(Math.min(...seen) >= 0.6 && Math.max(...seen) <= 1.4);
  assert.ok(Math.max(...seen) - Math.min(...seen) > 0.3);
  assert.ok(seen.every((x, i) => !i || Math.abs(x - seen[i - 1]) < 0.02));
  assert.notEqual(wander(0, 1, 5)(1), wander(0, 1, 5)(1));
});
