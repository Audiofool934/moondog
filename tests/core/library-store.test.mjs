import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MAX_DEPTH, openLibraryStore, SAVED_PLAYLIST_ID } from "../../src/core/library-store.mjs";

const MADE = "0b7c6f1e-2a3d-4c5e-8f90-1a2b3c4d5e6f";

test("folders nest, keep one order with playlists, and give up what they held when deleted", async () => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  const moods = library.saveFolder({ name: "Moods" });
  const night = library.saveFolder({ name: "Night", parentId: moods.id });
  const rain = library.savePlaylist({ name: "Rain", folderId: night.id });
  const first = library.savePlaylist({ name: "First", folderId: moods.id, beforeId: night.id });
  const order = (parent) => {
    const { folders, playlists } = library.view();
    return [...folders.filter((f) => f.parentId === parent).map((f) => [f.name, f.position]),
      ...playlists.filter((p) => p.folderId === parent && !p.saved).map((p) => [p.name, p.position])]
      .sort((a, b) => a[1] - b[1]).map(([name]) => name);
  };
  assert.deepEqual(order(moods.id), ["First", "Night"]);

  // Never inside itself, and never deeper than MAX_DEPTH.
  assert.throws(() => library.saveFolder({ id: moods.id, parentId: night.id }), { code: "library_folder_cycle" });
  let parent = night.id;
  for (let depth = 2; depth < MAX_DEPTH; depth += 1) parent = library.saveFolder({ name: `L${depth}`, parentId: parent }).id;
  assert.throws(() => library.saveFolder({ name: "Too deep", parentId: parent }), { code: "library_too_deep" });

  library.deleteFolder(night.id);
  assert.deepEqual(order(moods.id), ["First", "Rain", "L2"]);
  assert.equal(library.playlist(rain.id).folderId, moods.id);
  assert.equal(library.playlist(first.id).name, "First");
  library.close();
});

test("saving a known recording enriches an older name-only entry and keeps a different take separate", async t => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  t.after(() => library.close());
  const song = { title: "Same Night", artist: "Harbor Line" };
  const add = entry => library.addEntries(SAVED_PLAYLIST_ID, [entry]);
  const [id] = add(song).entry_ids;
  const named = { ...song, refs: { apple_music_id: "200" } };
  assert.equal(add(named).already, 1);
  assert.deepEqual(library.playlist(SAVED_PLAYLIST_ID).entries.map(row => [row.id, row.refs]), [[id, named.refs]]);
  const other = { ...song, refs: { apple_music_id: "300" } };
  assert.equal(add(other).added, 1);
  assert.equal(add(named).already, 1);
  assert.deepEqual(library.playlist(SAVED_PLAYLIST_ID).entries.map(row => row.refs), [other.refs, named.refs]);
  assert.equal(library.savedKeys().size, 2);
});

test("same-title recordings from different services need a shared ID to combine in Saved", async t => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  t.after(() => library.close());
  const song = { title: "Low Water", artist_credit: "North Frame" };
  const studio = { ...song, album: "Studio", refs: { apple_music_id: "200" } };
  const concert = { ...song, album: "Live in March", refs: { netease_id: "501" } };
  const add = entry => library.addEntries(SAVED_PLAYLIST_ID, entry);
  assert.equal(add(studio).added, 1);
  assert.equal(add(concert).added, 1);
  assert.equal(add({ ...song, album: studio.album }).already, 1);
  assert.equal(add(song).added, 1);
  assert.equal(add(song).already, 1);
  assert.equal(add({ ...concert, refs: { ...concert.refs, apple_music_id: "300" } }).already, 1);
  assert.deepEqual(library.playlist(SAVED_PLAYLIST_ID).entries.map(row => row.refs), [
    {}, { netease_id: "501", apple_music_id: "300" }, { apple_music_id: "200" },
  ]);
  assert.equal(library.collection().albums.length, 2);
});

test("one song kept from the Music app, Apple Music and NetEase is one row in Saved, and two Apple recordings stay two", async t => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  t.after(() => library.close());
  const song = { title: "Karma Police", artist_credit: "Radiohead", album: "OK Computer" };
  const add = refs => library.addEntries(SAVED_PLAYLIST_ID, { ...song, refs });
  assert.equal(add({ music_app_persistent_id: "A1B2C3D4E5F60708" }).added, 1);
  assert.equal(add({ apple_music_id: "1097862062" }).already, 1);
  assert.equal(add({ netease_id: "123456" }).already, 1);
  assert.equal(library.addEntries(SAVED_PLAYLIST_ID, { ...song, title: "karma police", isrc: "GBAYE9700107",
    refs: { spotify_uri: "spotify:track:63OQupATfueTdZMWTxW03A" } }).already, 1);
  assert.deepEqual(library.playlist(SAVED_PLAYLIST_ID).entries.map(row => [row.isrc, row.refs]), [["GBAYE9700107", {
    music_app_persistent_id: "A1B2C3D4E5F60708", apple_music_id: "1097862062", netease_id: "123456",
    spotify_uri: "spotify:track:63OQupATfueTdZMWTxW03A" }]]);
  // Another Apple recording of the same title on the same album is another row.
  assert.equal(add({ apple_music_id: "1097862999" }).added, 1);
  assert.equal(library.playlist(SAVED_PLAYLIST_ID).entries.length, 2);
});

test("Saved is fixed, holds each song once, and keeps the made tracks it holds", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "moondog-library-"));
  try {
    const library = await openLibraryStore({ databasePath: path.join(folder, "library.sqlite") });
    assert.throws(() => library.deletePlaylist(SAVED_PLAYLIST_ID), { code: "library_saved_fixed" });
    assert.throws(() => library.savePlaylist({ id: SAVED_PLAYLIST_ID, name: "Mine" }), { code: "library_saved_fixed" });
    const first = library.addEntries(SAVED_PLAYLIST_ID, [{ title: "Blue in Green", artist: "Miles Davis" }]);
    const again = library.addEntries(SAVED_PLAYLIST_ID, [{ title: "blue in green", artist_credit: "Miles  Davis" }, { kind: "made", id: MADE, title: "Tide Glass" }]);
    assert.equal(first.added, 1);
    assert.deepEqual([again.added, again.already], [1, 1]);
    // The newest first.
    assert.deepEqual(library.playlist(SAVED_PLAYLIST_ID).entries.map((entry) => entry.title), ["Tide Glass", "Blue in Green"]);
    assert.equal(library.holdsMade(MADE), true);

    // A playlist may hold a song twice, keeps the order it is given, and moves entries by hand.
    const set = library.savePlaylist({ name: "Set", entries: [{ title: "A", artist: "X" }, { title: "B", artist: "X" }, { title: "A", artist: "X" }] });
    assert.equal(set.added, 3);
    const ids = library.playlist(set.id).entries.map((entry) => entry.id);
    library.moveEntries(set.id, [ids[2]], ids[0]);
    library.rememberRefs([{ entryId: ids[1], refs: { spotify_uri: "spotify:track:1", other: "dropped" } }]);
    const entries = library.playlist(set.id).entries;
    assert.deepEqual(entries.map((entry) => entry.id), [ids[2], ids[0], ids[1]]);
    assert.deepEqual(entries[2].refs, { spotify_uri: "spotify:track:1" });

    // Another connection sees the writes, and its data version moves.
    const other = await openLibraryStore({ databasePath: path.join(folder, "library.sqlite") });
    const seen = other.dataVersion();
    library.removeEntries(SAVED_PLAYLIST_ID, library.playlist(SAVED_PLAYLIST_ID).entries[0].id);
    assert.notEqual(other.dataVersion(), seen);
    assert.equal(other.holdsMade(MADE), false);
    other.close();
    library.close();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the library reads by album, artist, made track and search across its playlists, read only", async () => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  library.addEntries(SAVED_PLAYLIST_ID, [{ title: "Pink Moon", artist_credit: "Nick Drake", album: "Pink Moon" }]);
  const night = library.savePlaylist({ name: "Night" });
  library.addEntries(night.id, [
    { title: "Pink Moon", artist_credit: "Nick Drake", album: "Pink Moon" },
    { title: "Place to Be", artist_credit: "Nick Drake", album: "Pink Moon", refs: { artwork_url: "https://is1-ssl.mzstatic.com/a.jpg" } },
    { title: "River Man", artist_credit: "Nick Drake, Robert Kirby", album: "Five Leaves Left" },
    { title: "Loose", artist_credit: "Someone feat. Nick Drake" },
    { kind: "made", id: MADE, title: "Moon Hum" },
  ]);
  const { songs, albums, artists, made } = library.collection();
  assert.equal(songs, 4);
  assert.deepEqual(albums.map((album) => [album.name, album.artist, album.count]), [["Five Leaves Left", "Nick Drake", 1], ["Pink Moon", "Nick Drake", 2]]);
  assert.equal(albums[1].cover.artwork_url, "https://is1-ssl.mzstatic.com/a.jpg");
  assert.deepEqual(artists.map((artist) => [artist.name, artist.count]), [["Nick Drake", 3], ["Someone", 1]]);
  assert.deepEqual(made, { id: "made", count: 1, cover: { made_id: MADE } });

  // A song kept twice is the one Saved holds; each entry says which playlist it came from.
  const album = library.playlist(albums[1].id);
  assert.equal(album.collection, "album");
  assert.deepEqual(album.entries.map((entry) => [entry.title, entry.playlist_id]), [["Pink Moon", SAVED_PLAYLIST_ID], ["Place to Be", night.id]]);
  assert.deepEqual(library.playlist(artists[0].id).entries.map((entry) => entry.title), ["River Man", "Pink Moon", "Place to Be"]);
  assert.deepEqual(library.playlist("made").entries.map((entry) => entry.title), ["Moon Hum"]);
  assert.deepEqual(library.playlist("search:drake river").entries.map((entry) => entry.title), ["River Man"]);
  assert.equal(library.playlist("search:   "), null);
  assert.equal(library.playlist("album:nothing|here"), null);

  // Nothing is written to a collection.
  assert.throws(() => library.addEntries(albums[1].id, [{ title: "x", artist_credit: "y" }]), { code: "library_playlist_not_found" });
  assert.throws(() => library.removeEntries("made", [album.entries[0].id]), { code: "library_playlist_not_found" });
  library.close();
});
