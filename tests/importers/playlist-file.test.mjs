import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { matchOwnSongs, readPlaylistFile } from "../../src/integrations/local-music/playlist-file.mjs";

async function written(context, name, content) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-playlist-file-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, name);
  await writeFile(file, content);
  return { root, file };
}
const own = (title, file, extra = {}) => ({ title, artist_credit: "Mara Vale", duration_ms: 200_000, files: [file], ...extra });

test("an M3U file gives its name, paths of every kind, links and lengths, in order", async (context) => {
  const elsewhere = path.join(tmpdir(), "Other Place", "Pier #2.flac");
  const { root, file } = await written(context, "Night drive.m3u8", ["\ufeff#EXTM3U", "#PLAYLIST:After midnight", "#EXTINF:201,Mara Vale - Last Tram",
    "Glass Highway/02 Last Tram.flac", "", "../Loose.mp3", "D:\\Music\\Harbour\\03 Pier.mp3", "Harbour\\04 Rain.mp3", pathToFileURL(elsewhere).href,
    "#EXTINF:-1 tvg-id=\"x\",Lake Choir - Waves", "https://open.spotify.com/track/AbCdEf0123456789GhIjKl?si=1", "https://radio.invalid/stream"].join("\r\n"));
  const { name, items } = await readPlaylistFile(file);
  assert.equal(name, "After midnight");
  assert.deepEqual(items.map((item) => item.file), [path.join(root, "Glass Highway/02 Last Tram.flac"), path.join(path.dirname(root), "Loose.mp3"),
    "D:/Music/Harbour/03 Pier.mp3", path.join(root, "Harbour/04 Rain.mp3"), elsewhere, null, null]);
  assert.deepEqual([items[0].artist, items[0].title, items[0].duration_ms], ["Mara Vale", "Last Tram", 201_000]);
  assert.equal(items[1].title, null, "a name belongs to the one line after it");
  assert.deepEqual(items[5].refs, { spotify_uri: "spotify:track:AbCdEf0123456789GhIjKl", spotify_title: "Waves", spotify_credit: "Lake Choir" });
  assert.equal(items[6].refs, null);
});

test("a PLS file is read by its numbers, and an old M3U in a Chinese encoding is read as written", async (context) => {
  const pls = await written(context, "Mix.pls", "[playlist]\nFile2=b.mp3\nTitle2=Mara Vale - B\nLength2=30\nFile1=a.mp3\nTitle3=No file\nNumberOfEntries=3\n");
  const read = await readPlaylistFile(pls.file);
  assert.equal(read.name, "Mix");
  assert.deepEqual(read.items.map((item) => [path.basename(item.file), item.title, item.duration_ms]), [["a.mp3", null, null], ["b.mp3", "B", 30_000]]);
  // "音乐/夜车.mp3" in GBK.
  const gbk = await written(context, "old.m3u", Buffer.concat([Buffer.from([0xd2, 0xf4, 0xc0, 0xd6]), Buffer.from("/"), Buffer.from([0xd2, 0xb9, 0xb3, 0xb5]), Buffer.from(".mp3\n")]));
  assert.equal((await readPlaylistFile(gbk.file)).items[0].file, path.join(gbk.root, "音乐/夜车.mp3"));
  await assert.rejects(readPlaylistFile(path.join(gbk.root, "none.m3u")), { code: "playlist_file_unreadable" });
});

test("songs are found after their folder moved, and a guess between two is not made", () => {
  const tram = own("Last Tram", "/new/Music/Glass Highway/02 Last Tram.flac");
  const pier = own("Pier", "/new/Music/Harbour/01.mp3");
  const cafe = own("Café", "/new/Music/Cafe\u0301.mp3");
  const other = own("Rain", "/new/Music/Other/01.mp3");
  const parts = [own("One", "/new/Music/Album/album.flac"), own("Two", "/new/Music/Album/album.flac")];
  const songs = [tram, pier, cafe, other, ...parts];
  const match = (item) => matchOwnSongs([{ title: null, artist: null, duration_ms: null, file: null, ...item }], songs)[0];
  assert.deepEqual(match({ file: "D:/MUSIC/Glass Highway/02 last tram.flac" }), [tram]);
  assert.deepEqual(match({ file: "/old/Harbour/01.mp3" }), [pier]);
  assert.equal(match({ file: "/old/01.mp3" }), null, "two songs are named that");
  assert.equal(match({ file: "/old/Caf\u00e9.mp3" }), null, "a name alone is not enough");
  assert.deepEqual(match({ file: "/old/Caf\u00e9.mp3", title: "Café", artist: null }), [cafe]);
  assert.deepEqual(match({ file: "/old/Album/album.flac" }), parts, "an album kept in one file is all its songs");
  assert.deepEqual(match({ file: "/old/renamed.mp3", title: "Rain", artist: "Mara Vale", duration_ms: 201_000 }), [other]);
  assert.equal(match({ file: "/old/renamed.mp3", title: "Rain", artist: "Mara Vale", duration_ms: 400_000 }), null, "another length is another recording");
  assert.equal(match({ title: "Rain", artist: "Lake Choir" }), null);
});

test("a playlist file made to be slow to read is read at once, and its names are plain", async (context) => {
  const gap = " ".repeat(15_000);
  const slow = Array.from({ length: 100 }, () => `#EXTINF:${gap}\n#EXTINF:1,a${gap}b\nx.mp3`).join("\n");
  const { file } = await written(context, "slow.m3u8", `#EXTM3U\n#PLAYLIST:Night\x1b[2J drive\n${slow}\n#EXTINF:${" ".repeat(3_000_000)}\n#EXTINF:9,Mara\x07 Vale - Pier\nlast.mp3\n`);
  const began = performance.now();
  const { name, items } = await readPlaylistFile(file);
  assert.ok(performance.now() - began < 2000);
  assert.equal(name, "Night [2J drive");
  assert.equal(items.length, 101);
  assert.deepEqual([items.at(-1).artist, items.at(-1).title], ["Mara Vale", "Pier"]);
});
