import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { openLibraryStore } from "../../src/core/library-store.mjs";
import { createLocalMusic, LOCAL_LIBRARY_ID } from "../../src/integrations/local-music/local-music.mjs";
import { createLocalMedia } from "../../src/integrations/local-music/media-request.mjs";
import { namesFromFile, repairedText } from "../../src/integrations/local-music/read-tags.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const chunk = (id, data) => {
  const head = Buffer.alloc(8);
  head.write(id, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
};
/** A second of a quiet tone. The frequency makes one file's sound differ from another's. */
function wave({ hz = 440, bits = 16, tags = {} } = {}) {
  const rate = 8000;
  const bytes = bits / 8;
  const sound = Buffer.alloc(rate * bytes);
  for (let at = 0; at < rate; at += 1) sound.writeIntLE(Math.round(Math.sin(at * hz * 2 * Math.PI / rate) * 2000), at * bytes, bytes);
  const format = Buffer.alloc(16);
  format.writeUInt16LE(1, 0);
  format.writeUInt16LE(1, 2);
  format.writeUInt32LE(rate, 4);
  format.writeUInt32LE(rate * bytes, 8);
  format.writeUInt16LE(bytes, 12);
  format.writeUInt16LE(bits, 14);
  const info = Buffer.concat([Buffer.from("INFO"), ...Object.entries(tags).map(([id, text]) => chunk(id, Buffer.from(`${text}\0`)))]);
  const body = Buffer.concat([Buffer.from("WAVE"), chunk("fmt ", format), ...(Object.keys(tags).length ? [chunk("LIST", info)] : []), chunk("data", sound)]);
  return chunk("RIFF", body);
}
const song = (title, extra = {}) => wave({ ...extra, tags: { INAM: title, IART: "Mara Vale", IPRD: "Glass Highway", ...extra.tags } });

/** A FLAC's headers with its tags, each of which may be given several times; its sound is filler no player hears. */
function flac(tags, seed) {
  const block = (type, data, last = false) => Buffer.concat([Buffer.from([type | (last ? 128 : 0), data.length >> 16, (data.length >> 8) & 255, data.length & 255]), data]);
  const info = Buffer.alloc(34);
  info.writeUInt16BE(4096, 0);
  info.writeUInt16BE(4096, 2);
  // 44.1 kHz, two channels, 16 bits, and the number of samples in the last 36 bits.
  info.writeBigUInt64BE((44100n << 44n) | (1n << 41n) | (15n << 36n) | BigInt(44100 * (3 + seed)), 10);
  const sized = (text) => { const data = Buffer.from(text); const size = Buffer.alloc(4); size.writeUInt32LE(data.length); return Buffer.concat([size, data]); };
  const count = Buffer.alloc(4);
  count.writeUInt32LE(tags.length);
  return Buffer.concat([Buffer.from("fLaC"), block(0, info), block(4, Buffer.concat([sized(""), count, ...tags.map(sized)]), true), Buffer.alloc(5000, seed)]);
}

async function room(context) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-local-music-"));
  const music = path.join(root, "Music");
  await mkdir(path.join(music, "Glass Highway"), { recursive: true });
  const environment = { MOONDOG_STATE_HOME: path.join(root, "state"), PATH: "" };
  const library = await openLibraryStore({ databasePath: ":memory:" });
  const local = await createLocalMusic({ libraryStore: library, environment });
  context.after(async () => { await local.close(); library.close(); await rm(root, { recursive: true, force: true }); });
  const songs = () => (library.playlist(LOCAL_LIBRARY_ID)?.entries ?? []).map((entry) => entry.title);
  const idOf = (title) => library.playlist(LOCAL_LIBRARY_ID).entries.find((entry) => entry.title === title).refs.local_id;
  const add = async (folder = music) => { const added = await local.addFolder(folder); await local.scan(); return added; };
  return { music, album: path.join(music, "Glass Highway"), environment, library, local, songs, idOf, add };
}

test("songs in a folder join the library as songs, with their album and the cover beside them", async (context) => {
  const { album, library, local, songs, add, environment } = await room(context);
  const original = song("Midnight Lines");
  await writeFile(path.join(album, "01.wav"), original);
  await writeFile(path.join(album, "02.wav"), song("Last Tram", { hz: 550 }));
  await writeFile(path.join(album, "cover.png"), PNG);
  await writeFile(path.join(album, "03.mp3"), "not music");
  await writeFile(path.join(album, "._01.wav"), "a Mac's hidden file");
  await add();
  assert.deepEqual(songs(), ["Midnight Lines", "Last Tram"]);
  assert.equal(local.folders()[0].unreadable, 1);
  const { albums } = library.collection();
  assert.equal(albums.length, 1);
  assert.equal(albums[0].artist, "Mara Vale");
  assert.match(albums[0].cover.artwork_url, /^moondog-media:\/\/local\/cover\/[0-9a-f]{40}\.png$/u);
  const media = createLocalMedia({ environment });
  assert.deepEqual(await readFile((await media.find(albums[0].cover.artwork_url)).file), PNG);
  // A local song goes into any playlist and is kept once in Saved.
  const [entry] = library.playlist(LOCAL_LIBRARY_ID).entries;
  library.addEntries("saved", [entry]);
  assert.equal(library.addEntries("saved", [entry]).already, 1);
  assert.equal(library.playlist("saved").entries[0].refs.local_id, entry.refs.local_id);
  assert.deepEqual(await readFile(path.join(album, "01.wav")), original, "the listener's file is only read");
});

test("the first folder added while Moondog is already watching is read", { timeout: 10_000 }, async (context) => {
  const { album, local, songs, music } = await room(context);
  local.watch();
  await local.scan();
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  await local.addFolder(music);
  while (!local.folders()[0].scanned_at) await new Promise((resolve) => { setTimeout(resolve, 20); });
  await local.scan();
  assert.deepEqual(songs(), ["Midnight Lines"]);
});

test("an album whose songs name every member goes by the first, in track order, with two songs of one name", async (context) => {
  const { album, library, songs, add } = await room(context);
  const tags = (title, track, isrc) => [`TITLE=${title}`, "ARTIST=Mara Vale", "ARTIST=Ilse Brandt", "ARTIST=Jon Oak", "ALBUM=Harbour", `TRACKNUMBER=${track}`, "DISCNUMBER=1", `ISRC=${isrc}`];
  await writeFile(path.join(album, "c.flac"), flac(tags("Low Tide", 1, "USABC9500001"), 1));
  await writeFile(path.join(album, "a.flac"), flac(tags("Low Tide", 10, "USABC9500010"), 4));
  await writeFile(path.join(album, "b.flac"), flac(tags("Pier", 2, "USABC9500002"), 2));
  await add();
  assert.deepEqual(songs(), ["Low Tide", "Pier", "Low Tide"]);
  const [first] = library.playlist(LOCAL_LIBRARY_ID).entries;
  assert.deepEqual([first.artist_credit, first.isrc], ["Mara Vale, Ilse Brandt, Jon Oak", "USABC9500001"]);
  const { albums, artists } = library.collection();
  assert.deepEqual(albums.map((each) => [each.name, each.artist, each.count]), [["Harbour", "Mara Vale", 3]]);
  assert.deepEqual(artists.map((each) => each.name), ["Mara Vale"]);
});

test("a song keeps its id when it is renamed, moved, retagged or away for a while", async (context) => {
  const { music, album, local, songs, idOf, add } = await room(context);
  const file = path.join(album, "01.wav");
  await writeFile(file, song("Midnight Lines"));
  await add();
  const id = idOf("Midnight Lines");
  await mkdir(path.join(music, "Sorted"));
  const moved = path.join(music, "Sorted", "Midnight Lines.wav");
  await rename(file, moved);
  await local.scan();
  assert.equal(idOf("Midnight Lines"), id);
  assert.equal((await local.track(id)).file, moved);
  await writeFile(moved, song("Midnight Lines (Live)"));
  await local.scan();
  assert.equal(idOf("Midnight Lines (Live)"), id);
  const away = `${music}-away`;
  await rename(moved, away);
  await local.scan();
  assert.deepEqual(songs(), []);
  assert.equal(local.has(id), false);
  await rename(away, moved);
  await local.scan();
  assert.equal(idOf("Midnight Lines (Live)"), id);
  await rm(away, { force: true });
});

test("reading the folders again with nothing changed leaves the library alone, and any change reaches it", async (context) => {
  const { album, library, local, songs, add } = await room(context);
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  await add();
  const save = library.saveSourceLibrary.bind(library);
  let saves = 0;
  library.saveSourceLibrary = (...given) => { saves += 1; return save(...given); };
  await local.scan();
  assert.equal(saves, 0);
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines, again"));
  await writeFile(path.join(album, "02.wav"), song("Last Tram", { hz: 550 }));
  await local.scan();
  assert.deepEqual([saves, songs().sort()], [1, ["Last Tram", "Midnight Lines, again"]]);
  await rm(path.join(album, "01.wav"));
  await local.scan();
  assert.deepEqual([saves, songs()], [2, ["Last Tram"]]);
  library.deletePlaylist(LOCAL_LIBRARY_ID);
  await local.scan();
  assert.deepEqual([saves, songs()], [3, ["Last Tram"]], "a collection taken away while its folder stays comes back");
});

test("a folder that is not connected keeps its songs in the library but not as playable files", async (context) => {
  const { music, album, local, songs, idOf, add } = await room(context);
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  await add();
  const id = idOf("Midnight Lines");
  await rename(music, `${music}-unplugged`);
  await local.scan();
  assert.deepEqual(songs(), ["Midnight Lines"]);
  assert.equal(local.has(id), false);
  assert.equal(await local.track(id), null);
  await rename(`${music}-unplugged`, music);
  await local.scan();
  assert.equal(local.has(id), true);
});

test("taking a folder out removes its songs from the collection and touches no file; adding it back restores their ids", async (context) => {
  const { music, album, library, local, idOf, add } = await room(context);
  const file = path.join(album, "01.wav");
  await writeFile(file, song("Midnight Lines"));
  await add();
  const id = idOf("Midnight Lines");
  await local.removeFolder(local.folders()[0].id);
  assert.equal(library.hasPlaylist(LOCAL_LIBRARY_ID), false);
  assert.ok((await stat(file)).isFile());
  await add();
  assert.equal(idOf("Midnight Lines"), id);
  assert.equal((await add(album)).already, true, "a folder inside one already added is part of it");
  await assert.rejects(local.addFolder(path.join(music, "nowhere")), { code: "local_music_folder_missing" });
  await assert.rejects(local.addFolder("/"), { code: "local_music_folder_too_wide" });
});

test("the better of two copies of a song stands for both", async (context) => {
  const { album, local, songs, idOf, add } = await room(context);
  await writeFile(path.join(album, "a.wav"), song("Midnight Lines"));
  await writeFile(path.join(album, "b.wav"), song("Midnight Lines", { bits: 24 }));
  await add();
  assert.deepEqual(songs(), ["Midnight Lines"]);
  assert.equal(path.basename((await local.track(idOf("Midnight Lines"))).file), "b.wav");
});

test("the window can ask for a song by its id and for nothing else", async (context) => {
  const { album, environment, idOf, add } = await room(context);
  const file = path.join(album, "01.wav");
  await writeFile(file, song("Midnight Lines"));
  await add();
  const media = createLocalMedia({ environment });
  assert.deepEqual(await media.find(`moondog-media://local/${idOf("Midnight Lines")}`), { file, type: "audio/wav" });
  for (const wrong of ["moondog-media://local/11111111-1111-4111-8111-111111111111", "moondog-media://local/cover/../index.sqlite",
    "moondog-media://local/index.sqlite", `moondog-media://generated/${idOf("Midnight Lines")}`]) assert.equal(await media.find(wrong), null, wrong);
});

test("names come back from GBK read as Latin-1, and from file names", () => {
  assert.equal(repairedText("ÖÜ½ÜÂ×"), "周杰伦");
  assert.equal(repairedText("Beyond - º£À«Ìì¿Õ"), "Beyond - 海阔天空");
  assert.equal(repairedText("CafÃ© del Mar"), "Café del Mar");
  for (const name of ["Björk", "Sigur Rós", "Motörhead", "Nuñéz", "Mötley Crüe", "Hüsker Dü", "周杰伦"]) assert.equal(repairedText(name), name);
  assert.deepEqual(namesFromFile("/x/03 - Mara Vale - Midnight Lines.flac"), { title: "Midnight Lines", artist: "Mara Vale", track: 3 });
  assert.deepEqual(namesFromFile("/x/99 Luftballons.mp3"), { title: "Luftballons", artist: null, track: 99 });
  assert.deepEqual(namesFromFile("/x/1979.mp3"), { title: "1979", artist: null, track: null });
});
