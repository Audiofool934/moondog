import assert from "node:assert/strict";
import test from "node:test";

import { savePicture } from "../../app/platform.mjs";
import { playsBand, pressLines, songBand } from "../../app/renderer/poster.mjs";
import { chance } from "../../app/renderer/sleeves.mjs";

test("every song has its own band on a poster's record, in order, however many there are", () => {
  for (const count of [1, 2, 9, 22, 34, 66, 120]) {
    const lines = pressLines(Array.from({ length: count }, (_, index) => songBand({ title: `Song ${index}`, artist_credit: "Someone" })));
    const bands = lines.filter(Boolean).map((line) => line.band);
    assert.equal(new Set(bands).size, count, `${count} songs`);
    assert.deepEqual(bands, [...bands].sort((a, b) => a - b));
    assert.ok(lines.length <= 134, `${count} songs keep to the record's room, not ${lines.length} lines`);
  }
  const many = pressLines(Array.from({ length: 900 }, () => ({})));
  assert.equal(many.length, 132);
  assert.ok(many.at(-1).band < 900);
  assert.deepEqual(pressLines([]), []);
});

test("a song's band is the same on every print, and a history's swells where the plays are", () => {
  const song = { title: "Pink Moon", artist_credit: "Nick Drake" };
  assert.equal(songBand(song).share, songBand(song).share);
  assert.notEqual(chance("Pink Moon")(), chance("Blue Moon")());
  for (let turn = 0; turn < 1; turn += 0.01) {
    const swell = songBand(song).swell(turn, 0.3);
    assert.ok(swell >= 0 && swell <= 1);
  }
  const band = playsBand([0, 0, 40, 0], 40);
  assert.ok(band.swell(0.625) > 0.99 && band.swell(0.1) === 0);
});

test("a picture is written only as a PNG, only where the listener chose, under a name a file can have", async () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
  const run = async (picture, answer = { filePath: "/tmp/chosen.png" }) => {
    const asked = [], written = [];
    const saved = await savePicture({ window: {}, picture, write: async (...args) => { written.push(args); },
      dialog: { showSaveDialog: async (_window, options) => { asked.push(options.defaultPath); return answer; } } });
    return { saved, asked, written };
  };
  const good = await run({ name: "../AC/DC: live?", bytes: png.buffer });
  assert.equal(good.saved, true);
  assert.equal(good.written[0][0], "/tmp/chosen.png");
  assert.deepEqual([...good.written[0][1]], [...png]);
  assert.equal(good.asked[0], "AC DC live.png");
  assert.equal((await run({ name: "", bytes: png })).asked[0], "Moondog.png");
  assert.deepEqual(await run({ name: "x", bytes: new TextEncoder().encode("#!/bin/sh") }), { saved: false, asked: [], written: [] });
  assert.equal((await run({ name: "x", bytes: png }, { canceled: true })).written.length, 0);
});
