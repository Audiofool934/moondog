import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { writePortablePlaylist } from "../../src/core/portable-playlist.mjs";

const madeId = "11111111-1111-4111-8111-111111111111";
const missingId = "22222222-2222-4222-8222-222222222222";
const spotifyId = "AbCdEf0123456789GhIjKl";
const uri = "spotify:track:" + spotifyId;
const spotifyUrl = "https://open.spotify.com/track/" + spotifyId;
const wav = Buffer.from("UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==", "base64");
const song = (title, refs = {}) => ({ kind: "song", title, artist_credit: "Lake Choir", refs });
const made = (title, id = madeId) => ({ kind: "made", title, made_id: id, artist_credit: "Moondog" });

async function temporary(t) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-portable-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function readExport(folder) {
  const m3u = await readFile(path.join(folder, "playlist.m3u8"), "utf8");
  const json = await readFile(path.join(folder, "playlist.json"), "utf8");
  const lines = m3u.trimEnd().split("\n");
  assert.equal(lines[0], "#EXTM3U");
  const locations = lines.filter((line) => line && !line.startsWith("#"));
  assert.deepEqual(lines.flatMap((line, i) => line.startsWith("#EXTINF:") ? [lines[i + 1]] : []), locations);
  return { m3u, json, locations, manifest: JSON.parse(json) };
}

test("a moved SQLite Library export preserves its order, credits, repeated occurrences and WAV bytes", async (t) => {
  const root = await temporary(t);
  const source = path.join(root, "private-generator-output.wav");
  await writeFile(source, wav);
  const library = await openLibraryStore({ databasePath: ":memory:" });
  t.after(() => library.close());
  const linked = { ...song("Waves", { spotify_uri: uri, spotify_title: "Waves", spotify_credit: "Lake Choir", apple_music_id: "301" }),
    album: "On the Shore", isrc: "USABC2600001" };
  const { id } = library.savePlaylist({ name: "Night 水面", origin: "apple_music", entries: [
    linked, made("Waves / #2"), linked, made("Encore"), made("Drift", missingId), made("Drift again", missingId),
    song("Refrain", { spotify_uri: uri, spotify_title: "Refrain", spotify_credit: "Lake Choir Tribute", apple_music_id: "302" }),
    song("On paper", { spotify_uri: "spotify:track:../../injected", artwork_url: "https://i.scdn.co/unused-image" }),
  ] });
  const playlist = library.playlist(id);
  playlist.storefront = "jp";
  const privateMarker = "personal-receipt-and-prompt";
  playlist.entries[1].receipt = { prompt: privateMarker, absolute: source };
  playlist.subject_id = privateMarker;
  const lookups = [];
  const result = await writePortablePlaylist({ playlist, directory: root, trackFile: async (id) => {
    lookups.push(id);
    return id === madeId ? source : null;
  } });
  assert.deepEqual(lookups, [madeId, missingId]);
  const { directory, ...counts } = result;
  assert.deepEqual(counts, { entries: 8, catalogLinked: 3, audioCopied: 2, missingAudio: 2, unlinkedSongs: 1 });
  assert.equal(path.dirname(directory), root);
  assert.match(path.basename(directory), /Night 水面/u);
  const moved = path.join(root, "relocated");
  await rename(directory, moved);
  await rm(source);
  const { m3u, json, locations, manifest } = await readExport(moved);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.name, playlist.name);
  assert.deepEqual(manifest.entries.map((row) => row.title), playlist.entries.map((row) => row.title));
  const rows = manifest.entries;
  const apple = "https://music.apple.com/jp/song/";
  assert.deepEqual(rows[0], { kind: "song", title: "Waves", artist_credit: "Lake Choir", album: "On the Shore", isrc: "USABC2600001",
    links: { spotify: spotifyUrl, apple_music: apple + "301" } });
  const audio = rows[1].audio;
  assert.match(audio, /^audio\/[^/\\#%:*?"<>|]+\.wav$/u);
  assert.deepEqual(await readFile(path.join(moved, audio)), wav);
  assert.deepEqual(await readdir(path.join(moved, "audio")), [path.posix.basename(audio)]);
  assert.equal(rows[3].audio, audio);
  assert.equal(rows[4].audio, null);
  assert.equal(rows[5].audio, null);
  assert.deepEqual(rows[6].links, { apple_music: apple + "302" });
  assert.deepEqual(rows[7].links, {});
  assert.deepEqual(locations, [apple + "301", audio, apple + "301", audio, apple + "302"]);
  assert.equal(m3u.match(/^# Audio unavailable:/gmu)?.length, 2);
  assert.match(m3u, /^# No catalog link: Lake Choir - On paper$/mu);
  for (const privateValue of [root, id, playlist.entries[0].id, madeId, missingId, source, privateMarker, "unused-image"]) {
    assert.equal((m3u + json).includes(privateValue), false);
  }
});

test("only recorded service IDs produce links and conflicting cached Spotify titles keep their other links", async (t) => {
  const root = await temporary(t);
  const qqMid = "0046gQcn3PQmwc";
  const tracks = [
    song("Spotify without comparison metadata", { spotify_uri: uri }),
    song("Original", { spotify_uri: uri, spotify_title: "Different", netease_id: "4321" }),
    { ...song("Quartet", { spotify_uri: uri, spotify_credit: "Lake Choir, Tide Trio" }), artist_credit: "Lake Choir, Tide Trio" },
    song("QQ", { qq_music_id: qqMid }), song("Numeric QQ", { qq_music_id: "123456789" }),
    song("No links\n#EXTINF:999,Injected\u2028https://fixture.invalid/fake", { apple_music_id: "../42", qq_music_id: "x?foo",
      netease_id: "8\nhttps://fixture.invalid", spotify_uri: "spotify:episode:" + spotifyId }),
    made("Removed after lookup"), song("Apple without a known storefront", { apple_music_id: "7654" }),
  ];
  const out = await writePortablePlaylist({ playlist: { name: "Export", entries: tracks, storefront: "../unsafe" }, directory: root,
    trackFile: () => path.join(root, "gone.wav") });
  const { locations, manifest } = await readExport(out.directory);
  assert.deepEqual(locations, [spotifyUrl, "https://music.163.com/song?id=4321", spotifyUrl,
    "https://y.qq.com/n/ryqq/songDetail/" + qqMid, "https://i.y.qq.com/v8/playsong.html?songid=123456789", "https://music.apple.com/song/7654"]);
  assert.deepEqual(manifest.entries[5].links, {});
  assert.equal(manifest.entries[6].audio, null);
  assert.equal(out.missingAudio, 1);
  assert.equal(out.unlinkedSongs, 1);
});

test("simultaneous and repeated exports get separate portable names and leave existing files intact", async (t) => {
  const root = await temporary(t);
  await writeFile(path.join(root, "playlist.json"), "already here");
  const name = "CON. /\\:*?\"<>|%\u202e" + "🌒".repeat(150);
  const source = path.join(root, "source.wav");
  await writeFile(source, wav);
  const run = () => writePortablePlaylist({ playlist: { name, entries: [made(name)] }, directory: root, trackFile: () => source });
  const outputs = await Promise.all([run(), run(), run()]);
  outputs.push(await run());
  assert.equal(new Set(outputs.map((out) => out.directory)).size, 4);
  assert.match(path.basename(outputs.at(-1).directory), / \(4\)$/u);
  for (const { directory } of outputs) {
    const { manifest } = await readExport(directory);
    const audio = manifest.entries[0].audio;
    for (const part of [path.basename(directory), path.posix.basename(audio)]) {
      assert.doesNotMatch(part, /[<>:"/\\|?*#%\p{Cc}\p{Bidi_Control}]|[. ]$/u);
      assert.ok(Buffer.byteLength(part) < 255);
      assert.match(part, /🌒/u);
    }
    assert.equal(path.dirname(directory), root);
    assert.deepEqual(await readFile(path.join(directory, audio)), wav);
  }
  assert.equal(await readFile(path.join(root, "playlist.json"), "utf8"), "already here");
});

test("an I/O error or cancellation cleans up just this export and returns no partial result", async (t) => {
  const root = await temporary(t);
  const parent = path.join(root, "exports");
  await mkdir(parent);
  await writeFile(path.join(parent, "mine.txt"), "keep");
  const source = path.join(root, "source.wav");
  await writeFile(source, wav);
  const playlist = { name: "Evening", entries: [made("First"), made("Second", missingId)] };
  await assert.rejects(writePortablePlaylist({ playlist, directory: parent, trackFile: (id) => {
    if (id === madeId) return source;
    throw Object.assign(new Error("Disk error"), { code: "EIO" });
  } }), { code: "EIO" });
  const controller = new AbortController();
  await assert.rejects(writePortablePlaylist({ playlist, directory: parent, signal: controller.signal, trackFile: (id) => {
    if (id === madeId) return source;
    controller.abort();
    return null;
  } }), { name: "AbortError" });
  await assert.rejects(writePortablePlaylist({ playlist, directory: path.join(root, "unknown-parent") }), { code: "ENOENT" });
  assert.deepEqual(await readdir(parent), ["mine.txt"]);
});
