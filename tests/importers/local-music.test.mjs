import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { connectedDrives, mountOf, volumeOf } from "../../src/integrations/local-music/drives.mjs";
import { createLocalMusic, LOCAL_LIBRARY_ID } from "../../src/integrations/local-music/local-music.mjs";
import { soundOfFile } from "../../src/integrations/local-music/sound-of-file.mjs";
import { createLocalMedia } from "../../src/integrations/local-music/media-request.mjs";
import { filesInSheet, parseCueSheet } from "../../src/integrations/local-music/cue-sheet.mjs";
import { namesFromFile, namesFromFolders, repairedText } from "../../src/integrations/local-music/read-tags.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const chunk = (id, data) => {
  const head = Buffer.alloc(8);
  head.write(id, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
};
/** A second of a quiet tone. The frequency makes one file's sound differ from another's. */
function wave({ hz = 440, bits = 16, seconds = 1, tags = {} } = {}) {
  const rate = 8000;
  const bytes = bits / 8;
  const sound = Buffer.alloc(seconds * rate * bytes);
  for (let at = 0; at < seconds * rate; at += 1) sound.writeIntLE(Math.round(Math.sin(at * hz * 2 * Math.PI / rate) * 2000), at * bytes, bytes);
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

async function room(context, options = {}) {
  // A Mac's temporary folder is reached through a link, and a folder is kept under its real path.
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "moondog-local-music-")));
  const music = path.join(root, "Music");
  await mkdir(path.join(music, "Glass Highway"), { recursive: true });
  const environment = { MOONDOG_STATE_HOME: path.join(root, "state"), PATH: "" };
  const library = await openLibraryStore({ databasePath: ":memory:" });
  const local = await createLocalMusic({ libraryStore: library, environment, ...options });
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

test("a folder counts as being read from the moment it is added, before its files are listed", async (context) => {
  const { album, local, music } = await room(context);
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  const told = [];
  context.after(local.subscribe((status) => { if (status.folders.length) told.push(status.scanning); }));
  assert.equal(local.status().scanning, null);
  await local.addFolder(music);
  await local.scan();
  // Nothing in between says that no folder is being read, or the window would call the library empty.
  assert.deepEqual([told[0], told.at(-1)], [{ folder: null, read: 0, total: 0 }, null]);
  assert.equal(told.indexOf(null), told.length - 1);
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

test("a folder reached through a link is the folder it leads to, and its songs are there once", { skip: process.platform === "win32" }, async (context) => {
  const { music, album, local, songs, idOf, add } = await room(context);
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  const link = `${music}-link`;
  await symlink(music, link);
  assert.equal((await add(link)).folder.path, music);
  const id = idOf("Midnight Lines");
  assert.equal((await add(music)).already, true);
  await rm(link);
  await local.scan();
  assert.deepEqual([songs(), idOf("Midnight Lines"), local.folders().length], [["Midnight Lines"], id, 1]);
  assert.equal(local.has(id), true, "the link is not needed again");
});

test("songs join the library while a folder is still being read", async (context) => {
  const { album, library, songs, add } = await room(context, { firstSongsMs: 0.01 });
  for (let at = 0; at < 130; at += 1) await writeFile(path.join(album, `${at}.wav`), song(`Take ${at}`, { hz: 200 + at }));
  const counts = [];
  library.subscribe(() => counts.push(songs().length));
  await add();
  assert.ok(counts[0] >= 100 && counts[0] < 130, `some songs came early: ${counts}`);
  assert.equal(counts.at(-1), 130);
});

test("a scan leaves songs that are only in iCloud where they are, and reads them once they are here", { skip: process.platform === "win32" }, async (context) => {
  const home = await realpath(tmpdir());
  const { album, library, local, songs, idOf, add } = await room(context, { platform: "darwin", home });
  const file = path.join(album, "02 - Mara Vale - Midnight Lines.wav");
  // A file with a size and nothing on the disk, as iCloud leaves one.
  const sound = song("Midnight Lines (2019)", { seconds: 6 });
  await truncate(await writeFile(file, "").then(() => file), sound.length);
  await add();
  assert.deepEqual(songs(), ["Midnight Lines"]);
  const id = idOf("Midnight Lines");
  assert.equal(library.playlist(LOCAL_LIBRARY_ID).entries[0].artist_credit, "Mara Vale");
  assert.equal(local.has(id), true, "it can be played, which downloads it");
  assert.equal(await local.onlyInCloud(file), true);
  const { mtime } = await stat(file);
  await writeFile(file, sound);
  await utimes(file, mtime, mtime);
  assert.equal(await local.onlyInCloud(file), false);
  await local.scan();
  assert.deepEqual([songs(), idOf("Midnight Lines (2019)")], [["Midnight Lines (2019)"], id]);
  // Taken off the Mac again, it keeps what was read.
  await writeFile(file, "");
  await truncate(file, sound.length);
  await local.scan();
  assert.deepEqual([songs(), idOf("Midnight Lines (2019)")], [["Midnight Lines (2019)"], id]);
});

test("a file that a tagger rewrote and moved at once is still the same song, under its new names in every playlist", async (context) => {
  const { music, album, library, local, songs, idOf, add } = await room(context);
  const tagged = (title, more = []) => [`TITLE=${title}`, "ARTIST=Mara Vale", "ALBUM=Harbour", ...more];
  const long = "z".repeat(9000);
  const id3 = (text) => {
    const words = Buffer.from(`\u0003${text}`);
    const size = (length) => Buffer.from([length >> 21, (length >> 14) & 127, (length >> 7) & 127, length & 127]);
    const frame = Buffer.concat([Buffer.from("TIT2"), size(words.length), Buffer.alloc(2), words]);
    return Buffer.concat([Buffer.from("ID3\u0004\0\0"), size(frame.length), frame]);
  };
  // Silence, in frames a parser accepts.
  const frames = Buffer.concat(Array.from({ length: 60 }, () => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413)])));
  await writeFile(path.join(album, "a.flac"), flac(tagged("Untitled"), 1));
  await writeFile(path.join(album, "b.wav"), song("Demo"));
  await writeFile(path.join(album, "c.mp3"), Buffer.concat([id3("Take 3"), frames]));
  await add();
  const ids = [idOf("Untitled"), idOf("Demo"), idOf("Take 3")];
  const { id: playlist } = library.savePlaylist({ name: "Late" });
  library.addEntries(playlist, library.playlist(LOCAL_LIBRARY_ID).entries.map(({ kind, title, artist_credit, album: name, refs }) => ({ kind, title, artist_credit, album: name, refs })));
  await mkdir(path.join(music, "Sorted"));
  await writeFile(path.join(music, "Sorted", "01.flac"), flac(tagged("Low Tide", [`COMMENT=${long}`]), 1));
  await writeFile(path.join(music, "Sorted", "02.wav"), song("Last Tram", { tags: { ICMT: long } }));
  await writeFile(path.join(music, "Sorted", "03.mp3"), Buffer.concat([id3("Pier"), frames, Buffer.from("TAG"), Buffer.alloc(125)]));
  await rm(album, { recursive: true });
  await local.scan();
  assert.deepEqual(songs().sort(), ["Last Tram", "Low Tide", "Pier"]);
  assert.deepEqual([idOf("Low Tide"), idOf("Last Tram"), idOf("Pier")], ids);
  assert.deepEqual(library.playlist(playlist).entries.map((entry) => entry.title).sort(), ["Last Tram", "Low Tide", "Pier"]);
});

test("reading the folders again with nothing changed leaves the library alone, and any change reaches it", async (context) => {
  const { album, library, local, songs, add } = await room(context);
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  await add();
  const save = library.fillSourceLibrary.bind(library);
  let saves = 0;
  library.fillSourceLibrary = (...given) => { saves += 1; return save(...given); };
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

const soon = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

test("a drive that goes or comes back is noticed within moments, and a song on it plays at once", { timeout: 10_000 }, async (context) => {
  let connected = true;
  const looks = [];
  const { music, album, local, idOf, add } = await room(context, { drivesMs: 20, drives: async () => (folder) => { looks.push(folder); return connected ? "1" : "2"; } });
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  await add();
  const id = idOf("Midnight Lines");
  const until = async (here) => { while (local.has(id) !== here) await soon(10); };
  // Playing looks at the file itself, whatever the last reading said.
  await rename(music, `${music}-ejected`);
  assert.equal(await local.track(id), null);
  await until(false);
  await rename(`${music}-ejected`, music);
  assert.ok(await local.track(id), "it plays although the folder has not been read again");
  await until(true);
  local.watch();
  await local.scan();
  while (looks.length < 2) await soon(10);
  assert.equal(looks[0], music);
  // The place a drive is connected to can stay behind, empty.
  await rename(music, `${music}-ejected`);
  await mkdir(music);
  connected = false;
  await until(false);
  await rm(music, { recursive: true });
  await rename(`${music}-ejected`, music);
  connected = true;
  await until(true);
  // A folder that was moved away and put back is noticed too, although its drive stayed.
  await rename(music, `${music}-ejected`);
  await local.scan();
  assert.equal(local.has(id), false);
  await rename(`${music}-ejected`, music);
  await until(true);
});

test("a network drive that stops answering holds up one look at a file, however many songs on it are played", { timeout: 10_000 }, async (context) => {
  let answer = null;
  let open = 0;
  const { album, local, idOf, add } = await room(context, { answersMs: 30, lookAt: (file) => {
    if (!answer) return stat(file);
    open += 1;
    return answer.promise.then(() => stat(file));
  } });
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  await add();
  const id = idOf("Midnight Lines");
  answer = Promise.withResolvers();
  assert.deepEqual(await Promise.all([local.track(id), local.track(id), local.track(id)]), [null, null, null]);
  assert.equal(await local.track(id), null);
  assert.equal(open, 1);
  assert.equal(local.has(id), true, "no answer is not a missing file, and nothing is read again for it");
  answer.resolve();
  assert.ok(await local.track(id), "it plays once the drive answers");
});

test("a folder's drive is found in the system's own list, without a look at the drive", async () => {
  assert.equal(volumeOf("/Volumes/Night Drive/Music"), "Night Drive");
  assert.equal(volumeOf("/Music"), null);
  const mounts = ["22 1 8:1 / / rw - ext4 /dev/a rw", "31 22 8:17 / /media/mara/Night\\040Drive rw - ext4 /dev/b rw", "35 22 8:33 / /media/mara/Night rw - ext4 /dev/c rw"];
  assert.equal(mountOf("/media/mara/Night Drive/Music", mounts.join("\n")), "31 /media/mara/Night Drive");
  assert.equal(mountOf("/media/mara/Night Drive/Music", `${mounts[0]}\n`), "22 /");
  assert.equal(mountOf("/media/mara/Nightfall", mounts.join("\n")), "22 /");
  if (process.platform === "linux") assert.match((await connectedDrives())(tmpdir()), /^\d+ \//u);
  assert.equal(await connectedDrives("win32"), null);
});

test("an MP3 is the same song when a tool writes its describing frame anew, and another song is not", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-mp3-sound-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  // 128 kbps at 44.1 kHz in stereo: 417 bytes a frame.
  const frame = (fill) => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0]), Buffer.alloc(413, fill)]);
  const describing = (name, encoder) => { const bytes = frame(0); bytes.write(name, 36, "latin1"); bytes.write(encoder, 156, "latin1"); return bytes; };
  const sound = (from) => Buffer.concat(Array.from({ length: 40 }, (_, at) => frame(from + at)));
  const identity = async (...parts) => {
    const file = path.join(root, "song.mp3");
    const bytes = Buffer.concat(parts);
    await writeFile(file, bytes);
    return soundOfFile(file, bytes.length);
  };
  const first = await identity(describing("Xing", "LAME3.100"), sound(1));
  assert.equal(await identity(describing("Info", "Lavf"), sound(1)), first);
  assert.equal(await identity(sound(1)), first, "nor does it matter whether there is one");
  assert.notEqual(await identity(describing("Xing", "LAME3.100"), sound(2)), first);
  assert.notEqual(await identity(sound(1).subarray(417)), first, "a frame with sound in it counts");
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

const sheet = (file, starts = ["00:00:00", "00:02:00", "00:05:37"]) => `REM DATE 1998\r\nREM DISCNUMBER 2\r\nPERFORMER "Mara Vale"\r\nTITLE "Harbour"\r\nFILE "${file}" WAVE\r\n${starts.map((at, index) =>
  `  TRACK 0${index + 1} AUDIO\r\n    TITLE "${["Low Tide", "Pier", "Last Boat"][index]}"\r\n${index === 1 ? "    PERFORMER \"Ilse Brandt\"\r\n    INDEX 00 00:01:50\r\n" : ""}    INDEX 01 ${at}\r\n`).join("")}`;

test("an album kept as one file is the songs its CUE sheet names, each playing its own part", async (context) => {
  const { music, album, environment, library, local, songs, idOf, add } = await room(context);
  const whole = wave({ seconds: 8 });
  await writeFile(path.join(album, "Harbour.wav"), whole);
  await writeFile(path.join(album, "Harbour.cue"), sheet("Harbour.wav"));
  await add();
  assert.deepEqual(songs(), ["Low Tide", "Pier", "Last Boat"]);
  const { entries } = library.playlist(LOCAL_LIBRARY_ID);
  assert.deepEqual(entries.map((entry) => entry.artist_credit), ["Mara Vale", "Ilse Brandt", "Mara Vale"]);
  assert.deepEqual(library.collection().albums.map((each) => [each.name, each.artist, each.count]), [["Harbour", "Mara Vale", 3]]);
  const pier = await local.track(idOf("Pier"));
  assert.deepEqual([pier.duration_ms, pier.part.start_ms, pier.part.end_ms], [3493, 2000, 5493]);
  const sound = whole.subarray(44);
  const media = createLocalMedia({ environment });
  const parts = [];
  for (const title of songs()) parts.push((await readFile((await media.find(`moondog-media://local/${idOf(title)}`)).file)).subarray(44));
  assert.deepEqual(Buffer.concat(parts), sound, "the parts join into the album without a gap");

  const ids = entries.map((entry) => entry.refs.local_id);
  const version = () => library.playlist(LOCAL_LIBRARY_ID).entries.map((entry) => entry.refs.local_id);
  await mkdir(path.join(music, "Moved"));
  for (const name of ["Harbour.wav", "Harbour.cue"]) await rename(path.join(album, name), path.join(music, "Moved", name));
  await local.scan();
  assert.deepEqual(version(), ids, "moved together, they are the same songs");
  await rm(path.join(music, "Moved", "Harbour.cue"));
  await local.scan();
  assert.deepEqual(songs(), ["Harbour"], "without the sheet it is one song again");
  await local.scan();
  assert.equal(songs().length, 1, "and the songs it had stay away");
  await writeFile(path.join(music, "Moved", "Harbour.cue"), sheet("Harbour.wav"));
  await local.scan();
  assert.deepEqual(version(), ids);
  await writeFile(path.join(music, "Moved", "Harbour.cue"), sheet("Harbour.wav", ["00:00:00", "00:02:00"]));
  await local.scan();
  assert.deepEqual(songs(), ["Low Tide", "Pier"], "a changed sheet is read again");
});

test("a CUE sheet that does not fit its file, or a file nothing here can cut, leaves the file as one song", async (context) => {
  const { album, songs, add } = await room(context);
  await writeFile(path.join(album, "Short.wav"), song("Short", { seconds: 3 }));
  await writeFile(path.join(album, "Short.cue"), sheet("Short.wav"));
  await writeFile(path.join(album, "Odd.ogg"), "not music");
  await add();
  assert.deepEqual(songs(), ["Short"]);
});

test("a CUE sheet inside a FLAC is used, and read again once the computer can cut it", { skip: process.platform !== "linux" }, async (context) => {
  const { music, album, environment, local, songs, add } = await room(context);
  await writeFile(path.join(album, "Harbour.flac"), flac(["TITLE=Harbour, whole", `CUESHEET=${sheet("Harbour.wav")}`], 7));
  await add();
  assert.deepEqual(songs(), ["Harbour, whole"]);
  const programs = path.join(path.dirname(music), "bin");
  await mkdir(programs);
  await writeFile(path.join(programs, "ffmpeg"), "#!/bin/sh\n", { mode: 0o755 });
  environment.PATH = programs;
  await local.scan();
  assert.deepEqual(songs(), ["Low Tide", "Pier", "Last Boat"]);
  await local.scan();
  assert.equal(songs().length, 3);
});

test("a CUE sheet is matched to its audio and read in the encodings it comes in", () => {
  const names = (parsed, cue, files) => [...filesInSheet(parsed, cue, files).keys()];
  const parsed = parseCueSheet(sheet("D:\\Rips\\Harbour.wav"));
  assert.deepEqual([parsed.title, parsed.year, parsed.disc, parsed.files[0].tracks[1].start_ms], ["Harbour", 1998, 2, 2000]);
  assert.deepEqual(names(parsed, "x.cue", ["Harbour.ape", "Other.ape"]), ["Harbour.ape"]);
  assert.deepEqual(names(parsed, "CD1.cue", ["CD1.flac", "CD2.flac"]), ["CD1.flac"]);
  assert.deepEqual(names(parsed, "x.cue", ["album.flac"]), ["album.flac"]);
  assert.deepEqual(names(parsed, "x.cue", ["a.flac", "b.flac"]), []);
  const eachItsOwn = parseCueSheet('FILE "1.wav" WAVE\nTRACK 01 AUDIO\nINDEX 01 00:00:00\nFILE "2.wav" WAVE\nTRACK 02 AUDIO\nINDEX 01 00:00:00');
  assert.deepEqual(names(eachItsOwn, "x.cue", ["1.wav", "2.wav"]), []);
  const titled = (...bytes) => parseCueSheet(Buffer.concat([Buffer.from('TITLE "'), Buffer.from(bytes), Buffer.from('"\r\n')])).title;
  assert.equal(titled(0xba, 0xa3, 0xc0, 0xab, 0xcc, 0xec, 0xbf, 0xd5), "海阔天空");
  assert.equal(titled(0x83, 0x54, 0x83, 0x4e, 0x83, 0x89), "サクラ");
  assert.equal(titled(0x42, 0x6a, 0xf6, 0x72, 0x6b), "Björk");
});

test("the folders around a song name its album when its tags do not", async (context) => {
  const from = (file) => namesFromFolders(`/music/${file}`, "/music");
  assert.deepEqual(from("Mara Vale - 1998 - Harbour/CD 2/03 Pier.mp3"), { album: "Harbour", artist: "Mara Vale", disc: 2 });
  assert.deepEqual(from("Harbour (1998) [FLAC]/01.flac"), { album: "Harbour", artist: null, disc: null });
  assert.deepEqual(from("1998 - Harbour/01.flac").album, "Harbour");
  assert.deepEqual(from("Live 1998/01.flac").album, "Live 1998");
  assert.deepEqual(from("1979/01.flac").album, "1979");
  assert.deepEqual(from("01.flac"), { album: null, artist: null, disc: null });
  const { music, library, add } = await room(context);
  for (const disc of [1, 2]) {
    await mkdir(path.join(music, "Mara Vale - Harbour", `CD${disc}`), { recursive: true });
    await writeFile(path.join(music, "Mara Vale - Harbour", `CD${disc}`, "01 Low Tide.wav"), wave({ hz: 300 * disc }));
  }
  await writeFile(path.join(music, "Glass Highway", "Loose.wav"), wave({ hz: 900 }));
  await add();
  const { albums } = library.collection();
  assert.deepEqual(albums.map((each) => [each.name, each.artist, each.count]), [["Harbour", "Mara Vale", 2]]);
});

test("a compilation stays one album, discs tagged as albums join, and placeholder tags count as none", async (context) => {
  const { music, library, add } = await room(context);
  let hz = 200;
  const put = async (file, title, artist, album) => {
    await mkdir(path.dirname(path.join(music, file)), { recursive: true });
    await writeFile(path.join(music, file), wave({ hz: hz += 20, tags: { INAM: title, IART: artist, IPRD: album } }));
  };
  for (const [index, artist] of ["Mara Vale", "Ilse Brandt", "Jon Oak"].entries()) await put(`Night Drive/${index + 1}.wav`, `Road ${index + 1}`, artist, "Night Drive");
  for (const [index, artist] of ["Mara Vale", "Mara Vale feat. Jon Oak", "Teo Lund"].entries()) await put(`Guests/${index + 1}.wav`, `Guest ${index + 1}`, artist, "Guests");
  for (const disc of [1, 2]) await put(`Box/CD${disc}/1.wav`, `Box ${disc}`, "Jon Oak", `The Box (Disc ${disc})`);
  for (const artist of ["Mara Vale", "Jon Oak"]) await put(`${artist}/Hits/1.wav`, "Hit", artist, "Hits");
  await put("Ilse Brandt - Pier/01.wav", "Dawn", "Unknown Artist", "Unknown Album");
  await add();
  assert.deepEqual(library.collection().albums.map((each) => `${each.name}, ${each.artist}, ${each.count}`).sort(), ["Guests, Mara Vale, 3", "Hits, Jon Oak, 1",
    "Hits, Mara Vale, 1", "Night Drive, Various Artists, 3", "Pier, Ilse Brandt, 1", "The Box, Jon Oak, 2"]);
});

test("a folder macOS is asking about shows as waiting, and a refusal says how to allow it and keeps the songs", { timeout: 10_000 }, async (context) => {
  let answer = Promise.withResolvers();
  const { music, album, local, songs, idOf } = await room(context, { platform: "darwin", slowMs: 10, openDirectory: () => answer.promise });
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  const refuse = () => answer.reject(Object.assign(new Error("Operation not permitted"), { code: "EPERM" }));
  const waiting = () => new Promise((resolve) => { const stop = local.subscribe((status) => { if (status.waiting) { stop(); resolve(status.waiting); } }); });
  let shown = waiting();
  const refused = assert.rejects(local.addFolder(music), { code: "local_music_folder_refused", message: /Files & Folders/u });
  assert.equal(await shown, music);
  refuse();
  await refused;
  assert.deepEqual([local.status().waiting, local.folders()], [null, []]);

  answer = Promise.withResolvers();
  answer.resolve([]);
  await local.addFolder(music);
  await local.scan();
  const id = idOf("Midnight Lines");
  answer = Promise.withResolvers();
  refuse();
  await local.scan();
  assert.deepEqual([local.folders()[0].refused, local.folders()[0].available, local.has(id), await local.track(id), songs()], [true, false, false, null, ["Midnight Lines"]]);

  // Closing does not wait for an answer that may never come.
  answer = Promise.withResolvers();
  shown = waiting();
  local.scan().catch(() => {});
  await shown;
  await local.close();
});

test("an empty place where a drive was connected does not take its songs away", async (context) => {
  const { music, album, local, songs, idOf, add } = await room(context);
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  await add();
  const id = idOf("Midnight Lines");
  await rename(music, `${music}-unplugged`);
  await mkdir(music);
  await local.scan();
  assert.deepEqual([songs(), local.has(id), local.folders()[0].available], [["Midnight Lines"], false, false]);
});

test("names come back from GBK read as Latin-1, and from file names", () => {
  assert.equal(repairedText("ÖÜ½ÜÂ×"), "周杰伦");
  assert.equal(repairedText("Beyond - º£À«Ìì¿Õ"), "Beyond - 海阔天空");
  assert.equal(repairedText("CafÃ© del Mar"), "Café del Mar");
  for (const name of ["Björk", "Sigur Rós", "Motörhead", "Nuñéz", "Mötley Crüe", "Hüsker Dü", "“Heroes”", "C’était “ça”…", "’Til", "Þú ert jörðin", "Queensrÿche", "周杰伦"]) assert.equal(repairedText(name), name);
  assert.deepEqual(namesFromFile("/x/03 - Mara Vale - Midnight Lines.flac"), { title: "Midnight Lines", artist: "Mara Vale", track: 3 });
  assert.deepEqual(namesFromFile("/x/99 Luftballons.mp3"), { title: "Luftballons", artist: null, track: 99 });
  assert.deepEqual(namesFromFile("/x/1979.mp3"), { title: "1979", artist: null, track: null });
});

test("names come back from Shift-JIS, Big5 and GBK's traditional characters", () => {
  const read = (bytes) => [Buffer.from(bytes, "hex").toString("latin1"), new TextDecoder("windows-1252").decode(Buffer.from(bytes, "hex"))].map(repairedText);
  for (const [bytes, name] of [["96e982c98bec82af82e9", "夜に駆ける"], ["92c596bc97d18ce7", "椎名林檎"], ["4c656d6f6e2095c492c38cba8e74", "Lemon 米津玄師"],
    ["d566bac3b5c4d0d2b8a3c4d8", "說好的幸福呢"], ["aefcc1efa4d1aac5", "海闊天空"], ["a950aa4eaddb", "周杰倫"]]) assert.deepEqual(read(bytes), [name, name]);
});

test("a playlist file becomes a playlist of the listener's own songs and named ones, and goes out again with their audio", async (context) => {
  const { album, music, library, local, idOf, add } = await room(context);
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines"));
  await writeFile(path.join(album, "02.wav"), song("Last Tram", { hz: 550 }));
  await add();
  const file = path.join(music, "Night.m3u8");
  await writeFile(file, "#EXTM3U\n/elsewhere/Glass Highway/02.wav\n#EXTINF:180,Lake Choir - Waves\n/elsewhere/Waves.mp3\nGlass Highway/01.wav\nnobody knows.mp3\n");
  const application = new MoondogApplication({ libraryStore: library, localMusic: local });
  const imported = await application.importPlaylistFile({ file: "Night.m3u8" }, { cwd: music });
  assert.deepEqual([imported.playlist.name, imported.added, imported.on_device, imported.left_out], ["Night", 3, 2, 1]);
  const { entries } = library.playlist(imported.playlist.id);
  assert.deepEqual(entries.map((entry) => [entry.title, entry.refs?.local_id ?? null]), [["Last Tram", idOf("Last Tram")], ["Waves", null], ["Midnight Lines", idOf("Midnight Lines")]]);

  const out = await application.exportLibraryFiles({ playlistId: imported.playlist.id, directory: path.dirname(music) });
  assert.deepEqual([out.entries, out.audioCopied, out.unlinkedSongs], [3, 2, 1]);
  assert.deepEqual(await readFile(path.join(out.directory, "audio", "001 - Mara Vale - Last Tram.wav")), await readFile(path.join(album, "02.wav")));
  const m3u = await readFile(path.join(out.directory, "playlist.m3u8"), "utf8");
  assert.match(m3u, /^#EXTINF:-1,Mara Vale - Last Tram\naudio\/001 - Mara Vale - Last Tram\.wav$/mu);
  assert.equal(m3u.includes(music), false);
  await writeFile(file, "nobody knows.mp3\n");
  await assert.rejects(application.importPlaylistFile({ file }), { code: "playlist_file_empty" });
});

test("the listener's own file is found for a song named elsewhere, and other recordings are not", async (context) => {
  const { album, music, local, idOf, add } = await room(context);
  await writeFile(path.join(album, "01.wav"), song("Midnight Lines", { tags: { ISRC: "USABC2600001" } }));
  await writeFile(path.join(album, "02.wav"), song("Last Tram", { hz: 550 }));
  await writeFile(path.join(album, "02.24.wav"), song("Last Tram", { hz: 550, bits: 24 }));
  await writeFile(path.join(music, "live.wav"), song("Last Tram", { hz: 600, seconds: 2, tags: { IPRD: "On Stage" } }));
  await add();
  const wanted = { title: "LAST TRAM", artist_credit: "Mara Vale", album: "Glass Highway" };
  assert.equal(local.find(wanted).refs.local_id, idOf("Last Tram"));
  assert.equal((await local.track(local.find(wanted).refs.local_id)).file, path.join(album, "02.24.wav"), "the better file");
  assert.equal(local.find({ ...wanted, album: "On Stage" }).album, "On Stage");
  assert.equal(local.find({ ...wanted, album: "Somewhere Else" }), null);
  assert.equal(local.find({ ...wanted, artist_credit: "Lake Choir" }), null);
  const some = local.some({ artist: "Mara Vale", limit: 2 });
  assert.equal(some.length, 2);
  assert.ok(some.every((each) => each.artist === "Mara Vale" && each.title));
});

test("a file's words can't move a terminal's cursor, turn a line around or run on for ever", async (context) => {
  const { album, local, library, songs, add, idOf } = await room(context);
  await writeFile(path.join(album, "01.wav"), song("Pier\x1b]0;Taken over\x07\x1b[2J\nLights \u202edne", { tags: { IART: "Mara\x1b[5m Vale" } }));
  await writeFile(path.join(album, "02.wav"), song("L".repeat(100_000), { hz: 550 }));
  await writeFile(path.join(album, "03.wav"), song("Gap", { hz: 660, tags: { IPRD: `A${" ".repeat(200_000)}B` } }));
  if (process.platform !== "win32") {
    await writeFile(path.join(album, "\x1b\x07.wav"), wave({ hz: 770 }));
    await writeFile(path.join(album, "Rain\x1b[31m\nred.wav"), wave({ hz: 880 }));
  }
  const began = performance.now();
  await add();
  assert.ok(performance.now() - began < 5000);
  const held = library.playlist(LOCAL_LIBRARY_ID).entries;
  assert.equal(held.length, process.platform === "win32" ? 3 : 5);
  for (const { id } of held.map(({ refs }) => ({ id: refs.local_id }))) {
    const { title, artist_credit: artist, album: name } = await local.track(id);
    for (const text of [title, artist, name].filter(Boolean)) {
      assert.doesNotMatch(text, /[\p{Cc}\p{Bidi_Control}]/u);
      assert.ok(text.length <= 500);
    }
  }
  assert.equal((await local.track(idOf("Pier ]0;Taken over [2J Lights dne"))).artist_credit, "Mara [5m Vale");
  if (process.platform !== "win32") assert.ok(songs().includes("Untitled"));
});

test("a CUE sheet made to be slow to read is read at once", () => {
  const gap = " ".repeat(200_000);
  const began = performance.now();
  const sheet = parseCueSheet(`TITLE Harbour${gap}Lights\nFILE a${gap}b.wav WAVE\nREM GENRE x${gap}y\n  TRACK 01 AUDIO${gap}`);
  assert.ok(performance.now() - began < 1000);
  assert.equal(sheet.title, "Harbour");
});

test("a song carries the loudness its file gives, which the listener can turn off, and an older index reads it again", async (context) => {
  const { album, environment, local, library, idOf, add } = await room(context);
  const tags = (title, track) => [`TITLE=${title}`, "ARTIST=Mara Vale", "ALBUM=Glass Highway", `TRACKNUMBER=${track}`];
  await writeFile(path.join(album, "01.flac"), flac([...tags("Midnight Lines", 1), "REPLAYGAIN_TRACK_GAIN=-7.20 dB", "REPLAYGAIN_ALBUM_GAIN=-6.10 dB"], 1));
  await writeFile(path.join(album, "02.flac"), flac(tags("Last Tram", 2), 2));
  await add();
  const { of, ...loudness } = (await local.track(idOf("Midnight Lines"))).loudness;
  assert.deepEqual(loudness, { on: true, song: -7.2, album: -6.1, disc: 1, track: 1 });
  assert.match(of, /^[0-9a-f]{16}$/u, "the album, without the folder it is in");
  assert.equal((await local.track(idOf("Last Tram"))).loudness, null);
  local.setEvenLoudness(false);
  assert.equal(local.status().evenLoudness, false);
  assert.equal((await local.track(idOf("Midnight Lines"))).loudness.on, false);

  const id = idOf("Midnight Lines");
  await local.close();
  const { DatabaseSync } = await import("node:sqlite");
  const old = new DatabaseSync(path.join(environment.MOONDOG_STATE_HOME, "local-music", "index.sqlite"));
  old.exec("ALTER TABLE local_tracks DROP COLUMN song_gain; ALTER TABLE local_tracks DROP COLUMN album_gain");
  old.close();
  const again = await createLocalMusic({ libraryStore: library, environment });
  context.after(() => again.close());
  await again.scan();
  assert.equal((await again.track(id)).loudness.song, -7.2);
});
