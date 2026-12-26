import assert from "node:assert/strict";
import { test } from "node:test";
import { moonPhase, sunlit } from "../../app/renderer/moon.mjs";

const away = (a, b) => Math.abs(((a - b + 1.5) % 1) - 0.5) * 29.53;

test("the phase is right to within a few hours at eclipses, when the moon is new or full to the minute", () => {
  assert.ok(away(moonPhase(Date.UTC(2024, 3, 8, 18, 21)), 0) < 0.2);
  assert.ok(away(moonPhase(Date.UTC(2026, 7, 12, 17, 37)), 0) < 0.2);
  assert.ok(away(moonPhase(Date.UTC(2026, 2, 3, 11, 38)), 0.5) < 0.2);
  assert.ok(away(moonPhase(Date.UTC(2025, 8, 7, 18, 9)), 0.5) < 0.2);
});

test("a waxing moon is lit on the right, a waning one on the left, and a full one all over", () => {
  assert.deepEqual([sunlit(0.6, 0, 0.25), sunlit(-0.6, 0, 0.25)], [1, 0]);
  assert.deepEqual([sunlit(0.6, 0, 0.75), sunlit(-0.6, 0, 0.75)], [0, 1]);
  for (const x of [-0.95, 0, 0.95]) { assert.equal(sunlit(x, 0, 0.5), 1); assert.equal(sunlit(x, 0, 0), 0); }
});
