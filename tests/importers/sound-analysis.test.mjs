import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createLocalMusic, LOCAL_LIBRARY_ID } from "../../src/integrations/local-music/local-music.mjs";
import { readExcerpts, resample } from "../../src/integrations/sound-analysis/excerpts.mjs";
import { soundPatches } from "../../src/integrations/sound-analysis/features.mjs";
import { SOUND_MODELS, SOUND_RUNTIME, soundDownloadBytes } from "../../src/integrations/sound-analysis/models.mjs";
import { createSoundAnalysis, excerptSpans, fillExcerpt, soundAnalysisDirectory } from "../../src/integrations/sound-analysis/sound-analysis.mjs";
import { createTokenizer } from "../../src/integrations/sound-analysis/tokenizer.mjs";

const chunk = (id, data) => {
  const head = Buffer.alloc(8);
  head.write(id, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
};
/** One second of a tone at 8 kHz, tagged. */
function wave(title, { hz = 440, artist = "Mara Vale", album = title } = {}) {
  const rate = 8000;
  const sound = Buffer.alloc(rate * 2);
  for (let at = 0; at < rate; at += 1) sound.writeInt16LE(Math.round(Math.sin(at * hz * 2 * Math.PI / rate) * 16_000), at * 2);
  const format = Buffer.from("0100010000000000000000000200100000", "hex").subarray(0, 16);
  format.writeUInt32LE(rate, 4);
  format.writeUInt32LE(rate * 2, 8);
  const info = Buffer.concat([Buffer.from("INFO"), ...Object.entries({ INAM: title, IART: artist, IPRD: album }).map(([id, text]) => chunk(id, Buffer.from(`${text}\0`)))]);
  return chunk("RIFF", Buffer.concat([Buffer.from("WAVE"), chunk("fmt ", format), chunk("LIST", info), chunk("data", sound)]));
}

const served = { "https://files.example/runtime": Buffer.from("the runtime"), "https://files.example/weights": Buffer.from("..SOUNDS..WORDS") };
const file = (name, extra = {}) => { const url = `https://files.example/${name}`;
  return { name, url, size: served[url].length, sha256: createHash("sha256").update(served[url]).digest("hex"), ...extra }; };
const smallRuntime = { version: "1", files: [file("runtime")] };
// A pretend model of two dimensions: how high a sound is, so songs of near frequencies are alike.
const smallModel = { ...SOUND_MODELS["clap2-xxs"], id: "small", dimensions: 2, sampleRate: 8000, excerptSeconds: 1,
  files: [file("weights", { parts: [{ name: "sounds", from: 2, to: 8 }, { name: "words", from: 10, to: 15 }] })] };
const vectorAt = (hz) => Float32Array.from([Math.cos(hz / 1000), Math.sin(hz / 1000)]);
const pitchOf = (samples) => { let turns = 0; for (let n = 1; n < samples.length; n += 1) if (samples[n - 1] < 0 && samples[n] >= 0) turns += 1; return turns; };

async function room(context, songs, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-sound-"));
  const music = path.join(root, "Music");
  await mkdir(music);
  for (const [title, given] of Object.entries(songs)) await writeFile(path.join(music, `${title}.wav`), wave(title, given));
  const environment = { MOONDOG_STATE_HOME: path.join(root, "state"), PATH: "" };
  const library = await openLibraryStore({ databasePath: ":memory:" });
  const local = await createLocalMusic({ libraryStore: library, environment });
  await local.addFolder(music);
  await local.scan();
  const asked = { fetched: [], heard: 0, closed: 0 };
  const engine = () => ({ sound: async (samples) => { asked.heard += 1; return vectorAt(pitchOf(samples)); }, words: async (text) => vectorAt(Number(text)), close: async () => { asked.closed += 1; } });
  const open = (extra = {}) => createSoundAnalysis({ localMusic: local, environment, model: smallModel, runtime: smallRuntime, createEngine: engine,
    freeSpace: async () => 1e12, fetchImpl: async (url) => { asked.fetched.push(url); return new Response(served[url]); }, ...options, ...extra });
  const sound = await open();
  context.after(async () => { await sound.close(); await local.close(); library.close(); await rm(root, { recursive: true, force: true }); });
  const idOf = (title) => library.playlist(LOCAL_LIBRARY_ID).entries.find((entry) => entry.title === title).refs.local_id;
  const titles = (found) => found.map(({ id }) => local.describe(id).title);
  return { root, music, environment, library, local, sound, open, asked, idOf, titles };
}
const songs = { Low: { hz: 200 }, Lower: { hz: 150 }, High: { hz: 1500 }, Higher: { hz: 1600 } };

test("nothing is fetched or heard until the listener turns it on, and its whole size is told before", async (context) => {
  const { sound, asked } = await room(context, songs);
  sound.watch();
  await sound.wait();
  assert.equal(sound.status().state, "off");
  assert.equal(sound.ready(), false);
  assert.deepEqual(asked, { fetched: [], heard: 0, closed: 0 });
  assert.equal(sound.status().download.total, 26);
  await assert.rejects(sound.describe("150"), { code: "sound_not_ready" });
});

test("once on, songs are found by likeness and by words, and off deletes the model and what it heard", async (context) => {
  const { sound, asked, idOf, titles, environment, local, music } = await room(context, songs);
  await sound.turnOn();
  await sound.wait();
  assert.deepEqual(sound.status().songs, { total: 4, heard: 4, failed: 0, undecoded: 0 });
  assert.deepEqual(asked.fetched.length, 2);
  assert.deepEqual(titles(sound.similar(idOf("Low"))), ["Lower", "High", "Higher"]);
  assert.deepEqual(titles(await sound.describe("1700", { limit: 2 })), ["Higher", "High"]);

  // Only a new song is listened to.
  const before = asked.heard;
  await writeFile(path.join(music, "Middle.wav"), wave("Middle", { hz: 800 }));
  await local.scan();
  sound.listen();
  await sound.wait();
  assert.equal(asked.heard, before + 1);
  assert.equal(titles(await sound.describe("800", { limit: 1 }))[0], "Middle");

  await sound.turnOff();
  assert.equal(sound.status().state, "off");
  assert.equal(sound.status().songs.heard, 0);
  assert.equal(existsSync(soundAnalysisDirectory(environment)), false);
});

test("an answer leaves out the song itself, and names more than two songs of one album only when others run out", async (context) => {
  const { sound, idOf, titles } = await room(context, { One: { hz: 300, album: "Glass" }, Two: { hz: 310, album: "Glass" }, Three: { hz: 320, album: "Glass" },
    Four: { hz: 330, album: "Glass" }, Far: { hz: 1500 } });
  await sound.turnOn();
  await sound.wait();
  assert.deepEqual(titles(sound.similar(idOf("One"))), ["Two", "Three", "Far", "Four"]);
  assert.deepEqual(titles(sound.similar(idOf("One"), { limit: 3 })), ["Two", "Three", "Far"]);
  assert.equal(sound.similar(["unknown"]), null);
});

test("a file that is not the one Moondog expects is refused, and the listener can try again", async (context) => {
  let broken = true;
  const { sound, environment } = await room(context, songs, { fetchImpl: async (url) => new Response(broken ? Buffer.alloc(served[url].length) : served[url]) });
  await sound.turnOn();
  const { state, error } = await sound.wait();
  assert.equal(state, "off");
  assert.equal(error.code, "setup_verification_failed");
  assert.equal(existsSync(path.join(soundAnalysisDirectory(environment), "working.lock")), false);
  broken = false;
  await sound.turnOn();
  assert.equal((await sound.wait()).state, "ready");
});

test("too little space is refused before anything is fetched, and a cancelled download can go on", async (context) => {
  const { sound, open, asked } = await room(context, songs, { freeSpace: async () => 1000 });
  await sound.turnOn();
  assert.equal((await sound.wait()).error.code, "setup_disk_full");
  assert.deepEqual(asked.fetched, []);

  const waiting = await open({ freeSpace: async () => { await new Promise((r) => setTimeout(r, 60)); return 1e12; }, fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
    // As fetch does, also for a request that was cancelled before it was made.
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason));
  }) });
  context.after(() => waiting.close());
  await waiting.turnOn();
  assert.equal(waiting.status().state, "downloading");
  await assert.rejects(sound.turnOn(), { code: "setup_busy" }, "the other window's download is left alone");
  await waiting.cancel();
  assert.deepEqual([waiting.status().state, waiting.status().error], ["off", null]);
});

test("a song that can't be read is counted and does not stop the others; closing gives up the one being heard", async (context) => {
  const { sound, open, asked } = await room(context, songs, { readSound: async (name, spans, options) => {
    if (name.endsWith("Low.wav")) throw Object.assign(new Error("no"), { code: "no_decoder" });
    return readExcerpts(name, spans, options);
  } });
  await sound.turnOn();
  await sound.wait();
  assert.deepEqual(sound.status().songs, { total: 4, heard: 3, failed: 1, undecoded: 1 });

  // Opened again, the unread song is tried again. This one never answers.
  let stop;
  const again = await open({ readSound: readExcerpts, createEngine: () => ({ sound: () => new Promise((_resolve, reject) => { asked.heard += 1; stop = reject; }), close: async () => stop?.(new Error("stopped")) }) });
  const heard = asked.heard;
  again.listen();
  while (asked.heard === heard) await new Promise((resolve) => { setTimeout(resolve, 5); });
  await again.close();
  assert.deepEqual(sound.status().songs, { total: 4, heard: 3, failed: 0, undecoded: 0 });
});

test("a model that keeps failing is given up without blaming the songs, and downloaded again when asked", async (context) => {
  let works = false;
  const many = Object.fromEntries(Array.from({ length: 6 }, (_, n) => [`Song ${n}`, { hz: 200 + n * 100 }]));
  const { sound, asked } = await room(context, many, { createEngine: () => ({
    sound: async (samples) => { asked.heard += 1; if (!works) throw new Error("bad graph"); return vectorAt(pitchOf(samples)); }, close: async () => {} }) });
  await sound.turnOn();
  await sound.wait();
  assert.equal(asked.heard, 3);
  assert.deepEqual([sound.ready(), sound.status().state, sound.status().error.code, sound.status().songs.failed], [false, "off", "sound_model_failed", 0]);
  // Looking again changes nothing.
  sound.listen();
  await sound.wait();
  assert.equal(asked.heard, 3);

  works = true;
  await sound.turnOn();
  await sound.wait();
  assert.equal(asked.fetched.length, 4, "both files are fetched again");
  assert.deepEqual([sound.status().error, sound.status().songs.heard], [null, 6]);
});

test("a song the model can't take is counted as failed once the model has heard another", async (context) => {
  const { sound, asked } = await room(context, songs, { createEngine: () => ({
    sound: async (samples) => { if (pitchOf(samples) > 1550) throw new Error("no"); return vectorAt(pitchOf(samples)); }, close: async () => {} }) });
  await sound.turnOn();
  await sound.wait();
  assert.equal(asked.fetched.length, 2);
  assert.equal(sound.ready(), true);
  assert.equal(sound.status().songs.heard, 3);
});

test("a damaged model is noticed, and only what is missing is fetched", async (context) => {
  const { sound, asked, environment } = await room(context, songs);
  await sound.turnOn();
  await sound.wait();
  await writeFile(path.join(soundAnalysisDirectory(environment), "small", "sounds"), "..");
  assert.deepEqual([sound.ready(), sound.status().state], [false, "off"]);
  asked.fetched.length = 0;
  await sound.turnOn();
  assert.deepEqual([(await sound.wait()).state, asked.fetched], ["ready", ["https://files.example/weights"]]);
  assert.equal(sound.status().songs.heard, 4, "what it heard is kept");
});

test("two windows turning it on at once share one download", async (context) => {
  const { sound, asked } = await room(context, songs);
  const [one, two] = await Promise.all([sound.turnOn(), sound.turnOn()]);
  assert.deepEqual([one.state, two.state], ["downloading", "downloading"]);
  await sound.wait();
  assert.deepEqual([sound.status().state, sound.status().error, asked.fetched.length], ["ready", null, 2]);
});

test("a lock from before the computer started, and audio left by a crash, are cleared away", async (context) => {
  const { sound, open, environment } = await room(context, songs);
  await sound.turnOn();
  await sound.wait();
  await sound.close();
  const root = soundAnalysisDirectory(environment);
  const lock = path.join(root, "working.lock");
  // A running process that is not Moondog has the number of the one that wrote it.
  await writeFile(lock, JSON.stringify({ pid: process.ppid, token: "gone" }));
  const later = await open({ model: { ...smallModel, version: "2" } });
  context.after(() => later.close());
  await assert.rejects(later.turnOff(), { code: "setup_busy" });
  await utimes(lock, new Date(0), new Date(0));
  await mkdir(path.join(root, "temporary"));
  await writeFile(path.join(root, "temporary", "left.wav"), "");
  later.listen();
  await later.wait();
  assert.equal(existsSync(path.join(root, "temporary")), false);
  assert.equal(later.status().songs.heard, 4);
  await writeFile(lock, JSON.stringify({ pid: process.ppid, token: "gone" }));
  await utimes(lock, new Date(0), new Date(0));
  await later.turnOff();
  assert.equal(existsSync(root), false);
});

test("a song that is only in iCloud is not read until it is on this computer", async (context) => {
  const read = [];
  const { sound, open, local } = await room(context, songs, { readSound: (name, ...rest) => { read.push(path.basename(name)); return readExcerpts(name, ...rest); } });
  const away = { ...local, onlyInCloud: async (file) => file.endsWith("Low.wav") };
  const first = await open({ localMusic: away });
  context.after(() => first.close());
  await first.turnOn();
  await first.wait();
  assert.deepEqual([read.includes("Low.wav"), first.status().songs], [false, { total: 4, heard: 3, failed: 0, undecoded: 0 }]);

  const later = await open();
  context.after(() => later.close());
  later.listen();
  await later.wait();
  assert.deepEqual([read.includes("Low.wav"), sound.status().songs.heard], [true, 4]);
});

test("the library opens what sounds like a song as a collection, and the host's search answers with library songs", async (context) => {
  const { sound, local, library, idOf } = await room(context, songs);
  const app = new MoondogApplication({ libraryStore: library, localMusic: local, soundAnalysis: sound });
  const tools = () => app.agentCapabilityDescriptors().map((each) => each.tool_name).includes("moondog_collection_sound");
  const id = `similar:${idOf("Low")}`;
  assert.equal(tools(), false);
  assert.equal(await app.libraryPlaylist(id), null);
  await assert.rejects(app.findSongsBySound({ description: "150" }), { code: "sound_not_ready" });

  await sound.turnOn();
  await sound.wait();
  assert.equal(tools(), true);
  const like = await app.libraryPlaylist(id);
  assert.deepEqual([like.name, like.collection, like.entries.map((entry) => entry.title)], ["Low", "similar", ["Lower", "High", "Higher"]]);
  assert.ok(like.entries.every((entry) => entry.on_device && library.entries([entry.id]).length === 1));
  assert.equal(app.libraryLocationAvailable(id), true);
  assert.match(app.libraryMentionNote([{ text: "@Sounds like Low\nwhich is calmest?", libraryRef: id }]), /own files that sound most like "Low".*\n  1\. Lower - Mara Vale/u);

  const found = await app.findSongsBySound({ description: "1700" }, { limit: 1 });
  assert.deepEqual([found.songs[0].title, found.heard, found.total], ["Higher", 4, 4]);
  const low = library.playlist(LOCAL_LIBRARY_ID).entries.find((entry) => entry.title === "Low");
  assert.equal((await app.findSongsBySound({ likeEntryId: low.id })).songs[0].title, "Lower");
  await assert.rejects(app.findSongsBySound({}), { code: "library_invalid" });

  // Every song of a small library comes back, so the answer says that it is only an order.
  assert.equal(found.small_library, undefined);
  assert.equal((await app.findSongsBySound({ description: "1700" })).small_library, true);
  assert.equal((await app.findSongsBySound({ likeEntryId: low.id })).small_library, undefined);
});

test("a model that knows only English refuses a description in another script, and one that knows more takes it", async (context) => {
  const { sound, open } = await room(context, songs);
  await sound.turnOn();
  await sound.wait();
  for (const words of ["安静的钢琴", "slow 钢琴", "тихое пианино"]) await assert.rejects(sound.describe(words), { code: "sound_words_not_english" });
  assert.equal((await sound.describe("1700")).length, 4);
  const { englishOnly: _, ...more } = smallModel;
  const other = await open({ model: more, createEngine: () => ({ words: async () => vectorAt(1700), close: async () => {} }) });
  context.after(() => other.close());
  assert.equal((await other.describe("安静的钢琴")).length, 4);
});

test("excerpts are taken inside the song, and a short song is heard once and repeated", () => {
  const model = { excerpts: [0.2, 0.5, 0.8], excerptSeconds: 10 };
  assert.deepEqual(excerptSpans({ start_ms: 60_000, end_ms: 160_000 }, model), [{ start: 75, seconds: 10 }, { start: 105, seconds: 10 }, { start: 135, seconds: 10 }]);
  assert.deepEqual(excerptSpans({ start_ms: 0, end_ms: null, duration_ms: 4000 }, model), [{ start: 0, seconds: 4 }]);
  assert.deepEqual([...fillExcerpt(Float32Array.of(1, 2), 5)], [1, 2, 1, 2, 1]);
  assert.equal(fillExcerpt(new Float32Array(4), 5), null);
});

test("sound is resampled without changing its pitch or level", () => {
  const tone = (rate, count) => Float32Array.from({ length: count }, (_, n) => Math.sin(2 * Math.PI * 440 * n / rate));
  const found = resample(tone(44_100, 44_100), 44_100, 32_000);
  const wanted = tone(32_000, 32_000);
  assert.equal(found.length, 32_000);
  for (let n = 100; n < 31_900; n += 1) assert.ok(Math.abs(found[n] - wanted[n]) < 0.01, `sample ${n}`);
});

test("CLAP2's patches hold what its own front end gives for the same sound", () => {
  const sound = Float32Array.from({ length: 320_000 }, (_, n) => { const t = n / 32_000;
    return 0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * (440 + 200 * t) * t) * (Math.sin(4 * Math.PI * t) > 0 ? 1 : 0); });
  const { patches, shape } = soundPatches(sound, 32_000);
  assert.deepEqual(shape, [1, 504, 256]);
  // Written by OpenCLIP (torchaudio) for this sound: every 37th number of four patches.
  const wantedPatches = { 0: [24.31, -28.0, -9.35, 31.14, 31.35, -10.71, -22.08], 100: [-40.19, -45.81, -50.78, -55.04, -62.14, -18.17, -70.17], 300: [-49.95, -62.49, -100.0, -100.0, -25.65, -100.0, -100.0], 503: [-100.0, -100.0, -100.0, -100.0, -100.0, -100.0, -100.0] };
  for (const [patch, values] of Object.entries(wantedPatches)) {
    values.forEach((value, n) => assert.ok(Math.abs(patches[patch * 256 + n * 37] - value) < 0.05, `patch ${patch}, ${n}`));
  }
});

test("words become GPT-2's byte pairs, the lowest number joined first, between the model's two marks", () => {
  const ranks = ["s", "a", "d", " ", "sa", "ad", "sad", " sad"].map((piece, n) => `${Buffer.from(piece).toString("base64")} ${n}`).join("\n");
  assert.deepEqual(createTokenizer(ranks)("sad sad"), [50259, 6, 7, 50257]);
});

test("every pinned file has a size and a checksum, and the parts lie inside their file", () => {
  for (const each of [...SOUND_RUNTIME.files, ...SOUND_MODELS["clap2-xxs"].files]) {
    assert.match(each.sha256, /^[0-9a-f]{64}$/u);
    assert.match(each.url, /^https:\/\/(?:huggingface\.co\/laion\/[^/]+\/resolve\/[0-9a-f]{40}|cdn\.jsdelivr\.net\/npm\/[^/]+@[\d.]+)\//u);
    for (const part of each.parts ?? []) assert.ok(part.from < part.to && part.to <= each.size);
  }
  assert.equal(soundDownloadBytes(SOUND_MODELS["clap2-xxs"]), 124_962_969);
});
