import assert from "node:assert/strict";
import test from "node:test";

import { PICTURES, sleevePrint, sleeveShape } from "../../app/renderer/sleeves.mjs";

const TITLES = Array.from({ length: 400 }, (_, index) => `${["Paper Rooms", "Night Signals", "深夜散步", "Tin Roof"][index % 4]} ${index}`);

test("an album has the same printed sleeve wherever its title is written the same", () => {
  assert.equal(sleevePrint("Paper Rooms").path, sleevePrint("  paper rooms ").path);
  assert.equal(new Set(TITLES.map((title) => sleevePrint(title).path)).size, TITLES.length, "Titles share a print");
  // The size of a song's row is the same picture in fewer lines.
  for (const title of TITLES) assert.equal(sleevePrint(title, 11).kind, sleevePrint(title, 26).kind);
});

test("a wall of printed sleeves shows every picture, on paper and on ink", () => {
  const prints = TITLES.map((title) => sleevePrint(title));
  const many = Map.groupBy(prints, ({ kind }) => kind);
  assert.equal(many.size, 8);
  for (const [kind, each] of many) assert.ok(each.length > 20, `${kind} is rare: ${each.length} of ${prints.length}`);
  const night = prints.filter((print) => print.night).length / prints.length;
  assert.ok(night > 0.25 && night < 0.48, `${night} stand on ink`);
});

test("a printed sleeve is a closed path of real numbers, for a title in any script or none", () => {
  for (const title of ["", "X", "فرقة القمر", "🌕", "雨后的站台（2019 现场版）", "A".repeat(2000)]) {
    const { path } = sleevePrint(title);
    assert.match(path, /^(?:M[-\d. L]+Z)+$/u, title);
  }
});

test("the full window's Sleeve scene can draw every print the wall can", () => {
  // The scene's shader holds 25 numbers and knows the pictures by their place in this order.
  assert.deepEqual([...PICTURES].sort(), [...new Set(TITLES.map((title) => sleevePrint(title).kind))].sort());
  for (const title of [...TITLES, ""]) {
    const { kind, numbers } = sleeveShape(title);
    assert.equal(kind, sleevePrint(title).kind);
    assert.ok(numbers.length <= 25 && numbers.every(Number.isFinite), `${kind} has ${numbers.length} numbers`);
  }
});
