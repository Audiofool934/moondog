import assert from "node:assert/strict";
import test from "node:test";
import { needleMarks } from "../../app/renderer/needle-marks.mjs";

test("the needle leaves one or two lines, on different grooves, and they move without a jump", () => {
  const marks = needleMarks();
  marks.settle();
  const lanes = new Set(), counts = new Set(), lengths = new Set();
  let drawing = 0;
  const FRAME = 1 / 1200, FRAMES = 60000;
  for (let i = 0; i < FRAMES; i += 1) {
    const before = new Map(marks.lines.map((line) => [line, [line.from, line.to]]));
    marks.step(FRAME);
    const { lines } = marks;
    assert.ok(lines.length === 1 || lines.length === 2);
    assert.equal(new Set(lines.map((line) => line.lane)).size, lines.length);
    for (const line of lines) {
      const [from, to] = before.get(line) ?? [0, 0];
      assert.ok(line.from - from <= FRAME + 1e-9 && line.to - to <= FRAME + 1e-9 && line.to < 0.4);
      lanes.add(line.lane);
      lengths.add(line.long);
    }
    counts.add(lines.length);
    if (lines.some((line) => line.from === 0)) drawing += 1;
  }
  assert.deepEqual([...counts].sort(), [1, 2]);
  assert.ok(lanes.size > 2 && lengths.size > 40);
  assert.ok(drawing > FRAMES * 0.6, `something lies under the needle for ${drawing} frames of ${FRAMES}`);
});

test("no two needles leave the same lines", () => {
  const drawn = () => { const marks = needleMarks(); marks.settle(); for (let i = 0; i < 500; i += 1) marks.step(0.01); return JSON.stringify(marks.lines); };
  assert.notEqual(drawn(), drawn());
});
