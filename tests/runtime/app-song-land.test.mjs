import assert from "node:assert/strict";
import { test } from "node:test";
import { createSongLand, ROWS } from "../../app/renderer/song-land.mjs";

function setup() {
  let draw = null, now = 0, enough = 0;
  let playing = { key: "one", at: 0 };
  const values = { quiet: false, level: 0.5, pulse: 0, chroma: Array(12).fill(0) };
  const lands = createSongLand({ song: () => playing, onEnough: () => { enough += 1; }, sound: { draw(fn) { draw = fn; return () => { draw = null; }; } } });
  return { lands, values, enough: () => enough,
    play(key, from, to) { for (let row = from; row < to; row += 1) { playing = { key, at: (row + 0.5) / ROWS }; draw(values, now += 100); } },
    rest() { playing = null; draw(values, now += 100); } };
}

test("a song's land is offered once a quarter of it was heard, and only once", () => {
  const { lands, play, enough } = setup();
  play("one", 0, ROWS / 4 - 1);
  assert.equal(lands.of("one"), null);
  play("one", ROWS / 4 - 1, ROWS / 2);
  assert.equal(enough(), 1);
  assert.equal(lands.of("one").filter(Boolean).length, ROWS / 2);
  assert.equal(lands.of("two"), null);
});

test("silence and a stopped player leave no land", () => {
  const { lands, values, play, rest } = setup();
  values.quiet = true;
  play("one", 0, ROWS);
  assert.equal(lands.of("one"), null);
  values.quiet = false;
  rest();
  assert.equal(lands.of("one"), null);
});

test("a moment holds the mean of what it heard, with D in the middle of the notes", () => {
  const { lands, values, play } = setup();
  values.chroma[2] = 1;
  play("one", 0, ROWS);
  values.level = 1;
  play("one", 0, ROWS);
  const moment = lands.of("one")[10];
  assert.equal(moment.level, 0.75);
  assert.deepEqual([...moment.notes], [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]);
});

test("going back to a song goes on with its land, and only the last few songs are kept", () => {
  const { lands, play } = setup();
  play("one", 0, 30);
  play("two", 0, 30);
  play("one", 30, 60);
  assert.equal(lands.of("one").filter(Boolean).length, 60);
  for (const key of ["three", "four", "five", "six", "seven"]) play(key, 0, 30);
  assert.equal(lands.of("two"), null);
  assert.ok(lands.of("one"));
});
