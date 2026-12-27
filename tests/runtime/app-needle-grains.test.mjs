import assert from "node:assert/strict";
import test from "node:test";
import { needleGrains } from "../../app/renderer/needle-grains.mjs";

const TURN = 1 / 40 / 30;   // of the record, in a thirtieth of a second

test("grains leave the needle, ride back with the record, thin out and never flicker", () => {
  const grains = needleGrains();
  let before = [], most = 0, near = 0, far = 0;
  for (let frame = 0; frame < 3000; frame += 1) {
    grains.step(1 / 30, TURN);
    const now = grains.list();
    most = Math.max(most, now.length);
    if (frame > 900) for (const { behind } of now) { if (behind < 0.08) near += 1; else if (behind > 0.16 && behind < 0.24) far += 1; }
    // The newest are last, and only the oldest places can have gone, so the list lines up from its end.
    const fresh = now.filter(({ strong }) => strong === 0).length;
    for (const grain of now) assert.ok(grain.behind >= 0 && grain.behind < 0.45 && grain.strong >= 0 && grain.strong <= 1);
    if (fresh === 0 && now.length === before.length) now.forEach((grain, at) => {
      assert.ok(grain.behind - before[at].behind < TURN * 2 && Math.abs(grain.strong - before[at].strong) < 0.15);
    });
    before = now;
  }
  assert.ok(most > 40 && most < 400, `${most} at once at the most`);
  assert.ok(near > far * 2, "most lie close behind the needle");
  grains.clear();
  assert.equal(grains.list().length, 0);
});

test("no two needles leave the same grains", () => {
  const leave = () => { const grains = needleGrains(); for (let i = 0; i < 90; i += 1) grains.step(1 / 30, TURN); return grains.list(); };
  assert.notDeepEqual(leave(), leave());
});
