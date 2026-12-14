import assert from "node:assert/strict";
import test from "node:test";
import { artistRoom, drawnMusicMap, placeMusicMap } from "../../src/core/music-map.mjs";

const library = (size) => Array.from({ length: size }, (_, at) => ({ id: `artist:${at}`, albums: at % 9 + 1 }));

test("a first map makes distinct places for a large library, independent of listing order", () => {
  const artists = library(5000);
  const map = placeMusicMap(null, artists);
  assert.deepEqual(map.places, placeMusicMap(null, artists.toReversed()).places);
  assert.equal(new Set(artists.map(({ id }) => JSON.stringify(map.places[id]))).size, artists.length);
  assert.deepEqual(placeMusicMap(JSON.stringify(map), artists), map);
});

test("new artists fit beside their playlist neighbours without moving existing places or changing the host's groups", () => {
  const artists = library(150);
  artists[0].albums = 200;
  const drawing = { groups: [{ id: "g1", name: "Rain", near: ["g2"] }, { id: "g2", name: "Sea", near: ["g1"] }],
    members: { "artist:0": "g1", "artist:1": "g2" }, joins: [["artist:0", "artist:1"]] };
  const saved = drawnMusicMap(drawing, artists.slice(0, 2));
  const before = structuredClone(saved);
  const together = new Map(artists.slice(2).map(({ id }) => [id, new Map([["artist:1", 1], ["artist:0", 2]])]));
  const map = placeMusicMap(saved, artists, together);
  assert.deepEqual(saved, before);
  assert.deepEqual(map.groups, drawing.groups);
  assert.deepEqual(map.joins, drawing.joins);
  assert.deepEqual(map.centres, before.centres);
  for (const [id, at] of Object.entries(before.places)) assert.deepEqual(map.places[id], at);
  for (const [i, artist] of artists.entries()) {
    if (i < 2) continue;
    assert.equal(map.members[artist.id], "g1");
    const a = map.places[artist.id];
    for (const other of artists.slice(0, i)) {
      const b = map.places[other.id];
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= artistRoom(artist.albums) + artistRoom(other.albums));
    }
  }
});

test("a damaged coordinate is replaced without moving the other artists", () => {
  const artists = library(3);
  const saved = placeMusicMap(null, artists);
  saved.places["artist:0"] = { x: 1e30, y: 1 };
  const repaired = placeMusicMap(saved, [...artists, { id: "artist:new", albums: 1 }]);
  assert.ok(Number.isSafeInteger(repaired.places["artist:0"].x));
  assert.deepEqual(repaired.places["artist:1"], saved.places["artist:1"]);
  assert.deepEqual(repaired.places["artist:2"], saved.places["artist:2"]);
});
