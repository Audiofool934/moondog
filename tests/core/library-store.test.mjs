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

test("a long source library written in parts ends as it does in one write, whatever else is written meanwhile", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-library-parts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const songs = (names) => names.map((title, index) => ({ title, artist_credit: "Mara Vale", album: "Harbour", refs: { local_id: `id-${title}-${index % 2}` } }));
  const before = songs(["A", "B", "C", "D"]);
  const after = songs(["D", "E", "A", "F", "C"]);
  const options = { name: "Local music", partMs: -1 };
  const titles = (library) => library.playlist("library:local").entries.map((entry) => [entry.title, entry.added_by]);
  const start = async (name) => {
    const databasePath = path.join(root, name);
    const library = await openLibraryStore({ databasePath });
    library.saveSourceLibrary("local", before, options);
    library.addEntries("library:local", [{ title: "Mine", artist_credit: "Jon Oak" }]);
    return { library, databasePath };
  };
  const { library: whole } = await start("whole.sqlite");
  whole.saveSourceLibrary("local", after, options);
  assert.deepEqual(titles(whole).map(([title]) => title), ["D", "E", "A", "F", "C", "Mine"]);

  const { library: parted } = await start("parted.sqlite");
  let heard = 0;
  let waits = 0;
  parted.subscribe(() => { heard += 1; });
  await parted.fillSourceLibrary("local", after, options, async () => { waits += 1; });
  assert.deepEqual(titles(parted), titles(whole));
  assert.ok(waits > 10, `it waited ${waits} times`);
  assert.equal(heard, 1, "surfaces hear of it once");

  // Another Moondog reads the same folder at the same moment.
  const { library: first, databasePath } = await start("both.sqlite");
  const second = await openLibraryStore({ databasePath });
  let at = 0;
  await first.fillSourceLibrary("local", after, options, async () => { at += 1; if (at === 9) second.saveSourceLibrary("local", after, options); });
  assert.deepEqual(titles(first), titles(whole), "no song is there twice");
  // The collection goes away partway.
  at = 0;
  await first.fillSourceLibrary("local", before, options, async () => { at += 1; if (at === 3) first.deletePlaylist("library:local"); });
  assert.deepEqual(titles(first).map(([title]) => title), ["A", "B", "C", "D"]);
  for (const library of [whole, parted, first, second]) library.close();
});

test("a file tagged anew only in capitals, accents or punctuation takes its new names, and keeps its entry", async () => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  const read = (names, more = {}) => {
    library.saveSourceLibrary("local", names.map(([title, artist_credit, album], index) => ({ title, artist_credit, album, refs: { local_id: `file-${index}` }, ...more })), { name: "Local music" });
    return library.playlist("library:local").entries;
  };
  const before = read([["HELLO", "Beyonce", "Nights"], ["What", "Mara Vale", "deja vu"]], { isrc: "USAAA0000001" });
  const names = [["Hello", "Beyoncé", "Nights"], ["What?", "Mara Vale", "Déjà vu"]];
  const after = read(names);
  assert.deepEqual(after.map((entry) => [entry.title, entry.artist_credit, entry.album]), names);
  assert.deepEqual(after.map((entry) => [entry.id, entry.isrc]), before.map((entry) => [entry.id, "USAAA0000001"]));
  library.close();
});

test("a service's whole library is a collection of its own, apart from Saved, and a second reading brings it up to date", async () => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  library.addEntries(SAVED_PLAYLIST_ID, [{ title: "Hand Saved", artist_credit: "Listener Pick" }]);
  const song = (title, album, id) => ({ title, artist_credit: "Nina Simone", album, refs: { apple_music_id: id } });
  const first = library.saveSourceLibrary("apple_music", [
    song("Feeling Good", "I Put a Spell on You", "101"), song("Lilac Wine", "Wild Is the Wind", "102"), song("Feeling Good", "I Put a Spell on You", "101"),
    { title: "", artist_credit: "No Title" },
  ], { name: "Apple Music" });
  assert.deepEqual({ songs: first.songs, albums: first.albums, added: first.added, removed: first.removed, unreadable: first.unreadable },
    { songs: 2, albums: 2, added: 2, removed: 0, unreadable: 1 });
  assert.equal(library.playlist(SAVED_PLAYLIST_ID).entries.length, 1, "Saved keeps only what the listener saved");
  assert.deepEqual(library.collection().albums.map((album) => album.name), ["I Put a Spell on You", "Wild Is the Wind"]);
  const kept = library.playlist(first.playlist_id);
  assert.equal(kept.name, "Apple Music");
  assert.equal(kept.linked, false);

  // The listener's own addition stays; a song still there keeps its entry; a song that left goes.
  library.addEntries(first.playlist_id, [{ title: "My Own", artist_credit: "Me" }]);
  const second = library.saveSourceLibrary("apple_music", [song("Feeling Good", "I Put a Spell on You", "101"), song("Sinnerman", "Pastel Blues", "103")], { name: "Apple Music" });
  assert.deepEqual({ added: second.added, removed: second.removed, kept: second.kept }, { added: 1, removed: 1, kept: 1 });
  const after = library.playlist(first.playlist_id).entries;
  assert.deepEqual(after.map((entry) => entry.title), ["Feeling Good", "Sinnerman", "My Own"]);
  assert.equal(after[0].id, kept.entries[0].id);
  assert.equal(library.view().playlists.filter((playlist) => playlist.id === first.playlist_id).length, 1);

  // A reading that stopped early removes nothing.
  const partial = library.saveSourceLibrary("apple_music", [song("Sinnerman", "Pastel Blues", "103")], { name: "Apple Music", complete: false });
  assert.equal(partial.removed, 0);
  assert.equal(library.playlist(first.playlist_id).entries.length, 3);
  assert.throws(() => library.saveSourceLibrary("somewhere", []), { code: "library_invalid" });
});

test("a library of thousands of songs is kept and read in good time", async () => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  const songs = Array.from({ length: 6000 }, (_, index) => ({ title: `Song ${index}`, artist_credit: `Artist ${index % 300}`, album: `Album ${index % 600}`, refs: { apple_music_id: String(1000 + index) } }));
  const started = Date.now();
  const result = library.saveSourceLibrary("apple_music", songs, { name: "Apple Music" });
  const { albums } = library.collection();
  library.mapArtists();
  assert.equal(result.songs, 6000);
  assert.equal(albums.length, 600);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});

test("songs that share an album's name and cover are one album, whoever each song credits", async () => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  const cover = "https://is1-ssl.mzstatic.com/image/thumb/a/600x600bb.jpg";
  const other = "https://is1-ssl.mzstatic.com/image/thumb/b/600x600bb.jpg";
  library.addEntries(SAVED_PLAYLIST_ID, [
    { title: "One", artist_credit: "Ana", album: "Film Music", refs: { artwork_url: cover } },
    { title: "Two", artist_credit: "Ben", album: "Film Music", refs: { artwork_url: cover } },
    { title: "Three", artist_credit: "Cy", album: "Film Music", refs: { artwork_url: cover } },
    { title: "Solo", artist_credit: "Dee", album: "Greatest Hits", refs: { artwork_url: other } },
    { title: "Guest", artist_credit: "Eli, Dee", album: "Greatest Hits", refs: { artwork_url: other } },
    { title: "Also Solo", artist_credit: "Dee", album: "Greatest Hits", refs: { artwork_url: other } },
    { title: "Bare", artist_credit: "Fay", album: "Greatest Hits" },
  ]);
  const albums = library.collection().albums.map((album) => [album.name, album.artist, album.count]);
  assert.deepEqual(albums, [["Film Music", "Various Artists", 3], ["Greatest Hits", "Dee", 3], ["Greatest Hits", "Fay", 1]]);
  const film = library.collection().albums[0];
  assert.equal(library.playlist(film.id).entries.length, 3);
  assert.equal(library.playlist(film.id).artist, "Various Artists");
});

test("an artist whose own name holds a comma keeps it, and a duet stays under its first singer", async t => {
  const names = async credits => {
    const library = await openLibraryStore({ databasePath: ":memory:" });
    t.after(() => library.close());
    library.savePlaylist({ name: "Fictional shelf", entries: credits.map((credit, index) => {
      const [artist_credit, album] = [credit].flat();
      return { title: `Song ${index}`, artist_credit, album: album ?? `Record ${index}` };
    }) });
    return { library, artists: library.collection().artists.map(artist => [artist.name, artist.count]) };
  };
  // A whole library of one credit has nothing to say its comma joins two artists.
  assert.deepEqual((await names(["Earth, Wind & Fire"])).artists, [["Earth, Wind & Fire", 1]]);
  // The shorter credit another song has is where the name ends, with a guest after a comma or an "&".
  assert.deepEqual((await names(["Earth, Wind & Fire", "Tyler, The Creator", "Tyler, The Creator, Guest", "Tyler, The Creator & Other Guest", "Singer", "Singer, Guest",
    "Singer, Guest feat. Someone"])).artists, [["Earth, Wind & Fire", 1], ["Singer", 3], ["Tyler, The Creator", 3]]);
  // Real duets without the singer alone: two guests who are not one name going on.
  assert.deepEqual((await names(["Singer, Ana", "Singer, Ben", "Singer、Cy"])).artists, [["Singer", 3]]);
  assert.deepEqual((await names(["Tyler, The Creator, Ana", "Tyler, The Creator, Ben"])).artists, [["Tyler, The Creator", 2]]);
  // Artists who share a first part stay apart, one name going on from another or each with an album to itself.
  assert.deepEqual((await names(["Crosby, Stills & Nash", "Crosby, Stills, Nash & Young"])).artists, [["Crosby, Stills & Nash", 1], ["Crosby, Stills, Nash & Young", 1]]);
  assert.deepEqual((await names([["Emerson, Lake & Palmer", "First"], ["Emerson, Lake & Palmer", "First"], ["Emerson, Lake & Powell", "Second"], ["Emerson, Lake & Powell", "Second"]])).artists,
    [["Emerson, Lake & Palmer", 2], ["Emerson, Lake & Powell", 2]]);
  // The same with one song each: "&" after a shared first part does not make "Emerson" or "Emerson, Lake" an artist.
  assert.deepEqual((await names(["Emerson, Lake & Palmer", "Emerson, Lake & Powell"])).artists, [["Emerson, Lake & Palmer", 1], ["Emerson, Lake & Powell", 1]]);
  // A name known only with its guests, after a comma or an "&".
  assert.deepEqual((await names(["Tyler, The Creator & Ana", "Tyler, The Creator & Ben"])).artists, [["Tyler, The Creator", 2]]);
  assert.deepEqual((await names(["Tyler, The Creator & Ana", "Tyler, The Creator, Ben", "Tyler, The Creator, Cy & Di", "Tyler, The Creator feat. Ed"])).artists, [["Tyler, The Creator", 4]]);
  assert.deepEqual((await names(["Harry Connick, Jr. & Ana", "Harry Connick, Jr. & Ben"])).artists, [["Harry Connick, Jr.", 2]]);
  assert.deepEqual((await names(["Earth, Wind & Fire & Ana", "Earth, Wind & Fire, Ben"])).artists, [["Earth, Wind & Fire", 2]]);
  // A singer never credited alone, with some guests on more than one song.
  assert.deepEqual((await names(["Singer, Ana", "Singer, Ana, Ben", "Singer, Cy", "Singer, Di & Ed"])).artists, [["Singer", 4]]);
  // One album with a different guest on each song is its singer's.
  const guests = await names([["Singer, Ana", "Duets"], ["Singer, Ben", "Duets"], ["Singer, Ana", "Duets"]]);
  assert.deepEqual(guests.library.collection().albums.map(album => [album.name, album.artist, album.count]), [["Duets", "Singer", 3]]);
  // The map reads playlists by the same names.
  const { library } = await names(["Earth, Wind & Fire", "Singer", "Singer, Guest"]);
  assert.deepEqual([...library.mapArtists().together.keys()].sort(), ["artist:earth wind fire", "artist:singer"]);
  assert.equal(library.saveSourceLibrary("apple_music", [{ title: "One", artist_credit: "Singer", album: "LP" }, { title: "Two", artist_credit: "Singer, Guest", album: "LP" }],
    { name: "Apple Music" }).albums, 1);
});

test("an album or artist kept under a shorter or longer credit still opens", async t => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  t.after(() => library.close());
  library.savePlaylist({ name: "Shelf", entries: [{ title: "One", artist_credit: "Earth, Wind & Fire", album: "Sample LP" }, { title: "Two", artist_credit: "Singer, Guest", album: "Duet" }] });
  const album = library.playlist("album:sample lp|earth");
  assert.deepEqual([album.id, album.artist, album.entries.length], ["album:sample lp|earth", "Earth, Wind & Fire", 1]);
  assert.equal(library.playlist("artist:earth").name, "Earth, Wind & Fire");
  assert.equal(library.currentCollectionId("album:sample lp|earth"), "album:sample lp|earth wind fire");
  assert.equal(library.currentCollectionId("album:sample lp|earth wind fire"), "album:sample lp|earth wind fire");
  // The duet was an artist of its own until the singer's own song came in.
  assert.equal(library.playlist("artist:singer guest").name, "Singer, Guest");
  library.addEntries(SAVED_PLAYLIST_ID, [{ title: "Alone", artist_credit: "Singer" }]);
  assert.equal(library.playlist("artist:singer guest").name, "Singer");
  assert.equal(library.currentCollectionId("artist:singer guest"), "artist:singer");
  assert.equal(library.playlist("album:duet|singer guest").artist, "Singer");
  assert.equal(library.playlist("album:sample lp|wind"), null);
  assert.equal(library.currentCollectionId("artist:nobody"), null);
});

test("a large library is read in short parts, and a song kept meanwhile is in it", async (t) => {
  const library = await openLibraryStore({ databasePath: ":memory:" });
  library.saveSourceLibrary("apple_music", Array.from({ length: 6000 }, (_, index) => ({ title: `Song ${index}`, artist: `Artist ${index % 2000 % 900}`,
    album: `Album ${index % 2000}`, refs: { apple_music_id: String(index) } })), { name: "Apple Music" });
  // A part ends by the clock. This one moves 10 ms each time it is read, so a fast machine needs as many parts as a slow one.
  let clock = 0;
  t.mock.method(performance, "now", () => (clock += 10));
  let turns = 0;
  let reading = true;
  const turn = () => { turns += 1; if (reading) setImmediate(turn); };
  setImmediate(turn);
  const read = library.readAhead();
  assert.equal(library.readAhead(), read);
  await new Promise((resolve) => setImmediate(resolve));
  library.addEntries("saved", [{ title: "Kept meanwhile", artist: "Someone New", album: "Just Now" }]);
  await read;
  reading = false;
  assert.ok(turns > 2, `${turns} other turns ran`);
  const collection = library.collection();
  assert.deepEqual([collection.songs, collection.albums.length, collection.artists.length], [6001, 2001, 901]);
  assert.equal(library.collection(), collection);
  assert.equal(library.playlist("artist:someone new").entries[0].title, "Kept meanwhile");
  assert.equal(library.playlist("album:album 7|artist 7").entries.length, 3);

  // One long playlist too: a write while it is read is in what it gives.
  const long = "library:apple_music";
  const opened = library.readPlaylist(long);
  const [{ id: gone }] = library.playlist(long).entries;
  library.removeEntries(long, [gone]);
  const entries = (await opened).entries;
  assert.equal(entries.length, 5999);
  assert.deepEqual(entries, library.playlist(long).entries);
  assert.equal((await library.readPlaylist("artist:someone new")).entries.length, 1);
  assert.equal(await library.readPlaylist("nowhere"), null);

  // A write gives a new collection, and closing ends a read.
  library.savePlaylist({ name: "Mix", entries: [{ title: "Another", artist: "Someone New" }] });
  assert.equal(library.collection().songs, 6001);
  library.savePlaylist({ name: "Empty" });
  const cut = library.readAhead();
  library.close();
  await cut;
});
