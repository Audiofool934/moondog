import assert from "node:assert/strict";
import test from "node:test";
import { arc, pieces, RADIUS } from "../../app/renderer/record-edge.mjs";

test("a point bent onto the record's edge comes back to where it was", () => {
  for (const width of [300, 680, 1200]) {
    const { bend, flatten } = arc(width);
    for (const x of [0, 40, width / 2, width - 1]) for (const y of [0, 12, 44, 150]) {
      const at = bend(x, y), back = flatten(at.x, at.y);
      assert.ok(Math.abs(back.x - x) < 1e-6 && Math.abs(back.y - y) < 1e-6, `${x}, ${y} at ${width} came back as ${back.x}, ${back.y}`);
    }
  }
});

test("the middle stands level, and both ends hang the same way down", () => {
  const { bend, sag } = arc(680);
  assert.deepEqual(bend(340, 20), { x: 340, y: 20, turn: 0 });
  const [left, right] = [bend(0, 20), bend(680, 20)];
  assert.ok(left.turn < 0 && right.turn > 0 && Math.abs(left.turn + right.turn) < 1e-12);
  assert.ok(Math.abs(left.y - right.y) < 1e-9 && left.y > 20);
  assert.ok(sag > 20 && sag < 25, `the ends hang ${sag}px`);
  assert.ok(arc(300).sag < 5, "in a narrow window the curve is nearly flat");
  assert.equal(RADIUS, 2600);
});

test("every sign is one piece, joined letters keep their word, and nothing is lost", () => {
  assert.deepEqual(pieces("安静的 go").map(({ segment }) => segment), ["安", "静", "的", " ", "g", "o"]);
  assert.deepEqual(pieces("a👩‍👩‍👧e\u0301b"), [{ segment: "a", index: 0 }, { segment: "👩‍👩‍👧", index: 1 }, { segment: "e\u0301", index: 9 }, { segment: "b", index: 11 }]);
  assert.ok(pieces("play أغنية now").some(({ segment, index }) => segment === "أغنية" && index === 5));
  for (const text of ["", "a\nb", "play أغنية now", "रात का गाना 🎧"]) {
    assert.equal(pieces(text).map(({ segment }) => segment).join(""), text);
    for (const { segment, index } of pieces(text)) assert.equal(text.slice(index, index + segment.length), segment);
  }
});
