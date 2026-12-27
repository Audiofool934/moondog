import assert from "node:assert/strict";
import { test } from "node:test";

import { gainsFrom, levelOf } from "../../src/core/loudness.mjs";

test("a file's loudness is read from the names each kind of tag uses", () => {
  const tags = (values) => Object.entries(values).map(([id, value]) => ({ id, value }));
  assert.deepEqual(gainsFrom(tags({ REPLAYGAIN_TRACK_GAIN: "-7.20 dB", REPLAYGAIN_ALBUM_GAIN: "+1.5 dB", REPLAYGAIN_TRACK_PEAK: "0.98" })), { song_gain: -7.2, album_gain: 1.5 });
  assert.deepEqual(gainsFrom(tags({ "TXXX:replaygain_track_gain": "-7,2", "----:com.apple.iTunes:replaygain_album_gain": "-6 dB" })), { song_gain: -7.2, album_gain: -6 });
  // R128 aims 5 dB lower than ReplayGain does, in 256ths.
  assert.deepEqual(gainsFrom(tags({ R128_TRACK_GAIN: "-2560" })), { song_gain: -5, album_gain: null });
  assert.deepEqual(gainsFrom(tags({ R128_TRACK_GAIN: "-2560", REPLAYGAIN_TRACK_GAIN: "-4 dB" })), { song_gain: -4, album_gain: null });
  assert.deepEqual(gainsFrom(tags({ REPLAYGAIN_TRACK_GAIN: "loud", REPLAYGAIN_ALBUM_GAIN: "-900 dB" })), { song_gain: null, album_gain: null });
});

test("an album in order keeps its own balance, any other song goes by its own loudness, and none is turned up", () => {
  const song = (track, more = {}) => ({ on: true, song: -6, album: -12, of: "glass-highway", disc: 1, track, ...more });
  assert.equal(levelOf(song(1)), 0.501);
  assert.equal(levelOf(song(1), null, song(2)), 0.251);
  assert.equal(levelOf(song(2), song(1)), 0.251);
  assert.equal(levelOf(song(1, { disc: 2 }), song(9)), 0.251, "the next disc goes on with the album");
  assert.equal(levelOf(song(4), song(1), song(2)), 0.501, "shuffled");
  assert.equal(levelOf(song(2), song(1, { of: "pier" })), 0.501);
  assert.equal(levelOf(song(2, { of: null }), song(1, { of: null })), 0.501);
  assert.equal(levelOf(song(1, { song: null })), 0.251);
  assert.equal(levelOf(song(1, { song: 4 })), 1);
  assert.equal(levelOf(song(1, { on: false })), 1);
  assert.equal(levelOf(null), 1);
});
