import assert from "node:assert/strict";
import test from "node:test";

import { PIVOT, STYLUS } from "../../app/renderer/tonearm.mjs";
import { logoPlate, logoSvg } from "../../src/surfaces/brand/logo.mjs";

test("the engraved record is drawn from the logo's own shapes", () => {
  const svg = logoSvg();
  const plate = logoPlate();
  for (const path of [plate.head, plate.band, plate.bandGap]) assert.ok(svg.includes(path), `the logo draws ${path.slice(0, 24)}`);
  const { record, craters, cup } = plate;
  for (const { cx, cy, r } of [...craters, cup]) {
    assert.ok(Math.hypot(cx - record.cx, cy - record.cy) + r < record.rim, "every crater and the earcup lie on the disc");
  }
  const [x, y] = STYLUS;
  assert.ok(Math.hypot(x - record.cx, y - record.cy) < record.rim, "the stylus rests on the grooves");
  const [px, py] = PIVOT;
  assert.ok(Math.hypot(px - record.cx, py - record.cy) > record.rim, "the arm turns from beyond the rim");
});
