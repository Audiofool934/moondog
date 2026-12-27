import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createTerminalPreviewPlayer, findSystemPlayer } from "../../src/integrations/apple-music/terminal-preview-player.mjs";

async function until(predicate, message = "the player did not reach the expected state") {
  const deadline = performance.now() + 5000;
  while (!(await predicate())) {
    assert.ok(performance.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

// A silent stand-in for the system's player. It logs its process ID, its argument
// count, and the bytes of the file it was given, then waits as long as a song lasts.
async function silentPlayers(t, names, { seconds = 0 } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-preview-player-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  const temporaryRoot = path.join(root, "tmp");
  const log = path.join(root, "played.log");
  await mkdir(bin);
  await mkdir(temporaryRoot);
  for (const name of names) {
    const script = path.join(bin, name);
    await writeFile(script, `#!/bin/sh\nfor last; do :; done\nprintf '%s|%s|%s\\n' "$$" "$#" "$(cat "$last")" >> "${log}"\nexec sleep ${seconds}\n`);
    await chmod(script, 0o755);
  }
  const played = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => {
    const [pid, count, bytes] = line.split("|");
    return { pid: Number(pid), args: Number(count), bytes };
  });
  return { bin, temporaryRoot, played, environment: { PATH: bin } };
}

const preview = (name) => `https://audio-ssl.itunes.apple.com/itunes-assets/${name}.m4a`;
const song = (name, overrides = {}) => ({
  title: `Song ${name}`,
  artist_credit: "Fixture Artist",
  preview_url: preview(name),
  catalog_url: `https://music.apple.com/us/album/fixture/1?i=${name}`,
  artwork_url: "https://is1-ssl.mzstatic.com/image/cover/300x300bb.jpg",
  ...overrides,
});

function fakeApple() {
  const fetched = [];
  const fetchImpl = async (url, { signal } = {}) => {
    fetched.push(url);
    signal?.throwIfAborted();
    const name = /\/(\w+)\.m4a$/u.exec(url)?.[1];
    // "slow" never arrives; only an abort ends it.
    if (name === "slow") return await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    return name === "missing" ? new Response("", { status: 404 }) : new Response(`audio of ${name}`);
  };
  return { fetched, fetchImpl };
}

function record(player) {
  const events = [];
  player.subscribe((event) => events.push(event));
  return events;
}
const summary = (events) => events.map((event) => event.type === "playing" ? `${event.position}/${event.count} ${event.track.title}`
  : ["loading", "failed"].includes(event.type) ? `${event.type} ${event.position}/${event.count} ${event.track.title}` : event.type);

test("the room finds a system player on PATH, or none", async (t) => {
  const { bin, environment } = await silentPlayers(t, ["afplay", "ffplay", "mpv"]);
  assert.deepEqual(await findSystemPlayer({ platform: "darwin", environment }), { command: path.join(bin, "afplay"), args: [] });
  assert.equal((await findSystemPlayer({ platform: "darwin", environment, confirmStart: true })).command, path.join(bin, "ffplay"));
  assert.deepEqual(await findSystemPlayer({ platform: "linux", environment }), { command: path.join(bin, "ffplay"), args: ["-nodisp", "-autoexit", "-loglevel", "quiet"] });
  const onlyMpv = await silentPlayers(t, ["mpv"]);
  assert.equal((await findSystemPlayer({ platform: "darwin", environment: onlyMpv.environment, confirmStart: true })).command, path.join(onlyMpv.bin, "mpv"));
  assert.deepEqual(await findSystemPlayer({ platform: "linux", environment: onlyMpv.environment }), { command: path.join(onlyMpv.bin, "mpv"), args: ["--no-video", "--no-terminal"] });
  // Relative PATH entries never count: a folder you happen to be in can't supply a player.
  assert.equal(await findSystemPlayer({ platform: "linux", environment: { PATH: `.${path.delimiter}bin` } }), null);
  assert.equal(await findSystemPlayer({ platform: "win32", environment }), null);
  assert.equal(await createTerminalPreviewPlayer({ platform: "linux", environment: { PATH: path.join(bin, "none") } }), null);
});

test("previews play one after another from temporary files, each next to its Apple Music link", async (t) => {
  const players = await silentPlayers(t, ["afplay"]);
  const apple = fakeApple();
  const player = await createTerminalPreviewPlayer({ platform: "darwin", environment: players.environment, fetchImpl: apple.fetchImpl, temporaryRoot: players.temporaryRoot });
  t.after(() => player.close());
  const events = record(player);
  player.play([
    song("one"),
    song("web", { preview_url: "https://example.com/web.m4a" }),
    song("store", { catalog_url: "https://example.com/store" }),
    song("missing"),
    song("two"),
  ], { album: { title: "Fixture Album", artist_credit: "Fixture Artist", catalog_url: "https://music.apple.com/us/album/fixture/1" } });
  assert.equal(player.holdsCatalogSongs(), true, "leaving Apple Music stops these");
  await until(() => events.at(-1)?.type === "stopped");
  assert.equal(player.holdsCatalogSongs(), false);

  assert.deepEqual(events[0], {
    type: "queue",
    tracks: ["one", "missing", "two"].map((name) => ({ title: `Song ${name}`, artist_credit: "Fixture Artist", catalog_url: `https://music.apple.com/us/album/fixture/1?i=${name}` })),
    album: { title: "Fixture Album", artist_credit: "Fixture Artist", catalog_url: "https://music.apple.com/us/album/fixture/1" },
  }, "only https previews from Apple's audio host, with links on music.apple.com, join the queue");
  assert.deepEqual(summary(events.slice(1)),
    ["loading 1/3 Song one", "1/3 Song one", "failed 2/3 Song missing", "loading 3/3 Song two", "3/3 Song two", "stopped"],
    "a preview that fails to download is reported, then passed over");
  assert.deepEqual(apple.fetched, [preview("one"), preview("missing"), preview("two")]);
  assert.deepEqual((await players.played()).map(({ args, bytes }) => `${args} ${bytes}`), ["1 audio of one", "1 audio of two"]);
  const [folder] = await readdir(players.temporaryRoot);
  assert.match(folder, /^moondog-previews-/u);
  assert.deepEqual(await readdir(path.join(players.temporaryRoot, folder)), [], "each file goes once it has played");
  player.close();
  assert.deepEqual(await readdir(players.temporaryRoot), []);
});

test("a library playlist plays up to fifty entries, songs and made tracks in one queue", async (t) => {
  const players = await silentPlayers(t, ["afplay"], { seconds: 5 });
  const apple = fakeApple();
  const player = await createTerminalPreviewPlayer({ platform: "darwin", environment: players.environment, fetchImpl: apple.fetchImpl, temporaryRoot: players.temporaryRoot });
  t.after(() => player.close());
  const made = path.join(players.temporaryRoot, "made.wav");
  await writeFile(made, "made");
  const rows = Array.from({ length: 55 }, (_, index) => (index === 1
    ? { generated: true, id: "0b7c6f1e-2a3d-4c5e-8f90-1a2b3c4d5e6f", title: "Tide glass", file: made }
    : song(`s${index}`)));
  const noPreview = song("no-preview", { preview_url: null });
  const noFile = { ...rows[1], file: "relative.wav" };
  assert.deepEqual(player.playList([]), []);
  const accepted = player.playList([noPreview, rows[0], noFile, ...rows.slice(1)]);
  assert.deepEqual(accepted, rows.slice(0, 50));
  assert.equal(accepted[1], rows[1]);
  assert.deepEqual(player.playList([noPreview, noFile]), []);
  const queue = player.remaining();
  assert.equal(queue.length, 50);
  assert.deepEqual(queue.map(row => row.title), accepted.map(row => row.title));
  assert.deepEqual([queue[1].title, queue[1].generated], ["Tide glass", true]);
  // The first preview is still downloading; the folder goes only once the player has let go of it.
  player.close();
  assert.deepEqual(player.playList(rows), []);
  await until(async () => (await readdir(players.temporaryRoot)).every((name) => name === "made.wav"), "the player left preview files behind");
});

test("a song kept inside a longer file plays only its own part, and the file and its copy stay", async (t) => {
  const players = await silentPlayers(t, ["afplay"]);
  const environment = { ...players.environment, MOONDOG_STATE_HOME: path.join(players.temporaryRoot, "state") };
  const player = await createTerminalPreviewPlayer({ platform: "darwin", environment, temporaryRoot: players.temporaryRoot });
  t.after(() => player.close());
  const events = record(player);
  // Twenty letters, one for each 50 ms of eight-bit sound.
  const file = path.join(players.temporaryRoot, "album.wav");
  const header = Buffer.from("RIFF....WAVEfmt \x10\0\0\0\x01\0\x01\0\x14\0\0\0\x14\0\0\0\x01\0\x08\0data\x14\0\0\0", "latin1");
  await writeFile(file, Buffer.concat([header, Buffer.from("abcdefghijklmnopqrst")]));
  const part = (id, start_ms, end_ms) => ({ local: true, id, title: id, artist_credit: "Mara Vale", file,
    part: { track_id: id, path: file, modified_ms: 1, start_ms, end_ms, codec: "PCM", lossless: 1, bits: 8, sample_rate: 20 } });
  player.playList([part("one", 0, 400), part("two", 400, null)]);
  await until(() => events.at(-1)?.type === "stopped");
  assert.deepEqual((await players.played()).map(({ bytes }) => /[a-t]+$/u.exec(bytes)?.[0]), ["abcdefgh", "ijklmnopqrst"]);
  assert.ok((await readFile(file)).length > 40);
  assert.equal((await readdir(path.join(environment.MOONDOG_STATE_HOME, "local-music", "converted"))).length, 2);
});

test("a new queue replaces the one playing; skip, stop, and close end the sound at once", async (t) => {
  const players = await silentPlayers(t, ["ffplay"], { seconds: 30 });
  const apple = fakeApple();
  const player = await createTerminalPreviewPlayer({ platform: "linux", environment: players.environment, fetchImpl: apple.fetchImpl, temporaryRoot: players.temporaryRoot });
  t.after(() => player.close());
  const events = record(player);
  assert.equal(player.stop(), false, "nothing is playing yet");
  assert.equal(player.skip(), false);

  player.play([song("one"), song("two")]);
  await until(async () => (await players.played()).length === 1);
  const [first] = await players.played();
  assert.equal(first.args, 5, "ffplay gets its quiet, windowless flags before the file");

  player.play([song("three"), song("four")]);
  await until(async () => (await players.played()).length === 2 && !alive(first.pid), "the replaced preview kept playing");
  assert.equal((await players.played())[1].bytes, "audio of three");
  assert.deepEqual(summary(events),
    ["queue", "loading 1/2 Song one", "1/2 Song one", "stopped", "queue", "loading 1/2 Song three", "1/2 Song three"]);

  assert.equal(player.skip(), true);
  await until(async () => (await players.played()).length === 3);
  assert.equal((await players.played())[2].bytes, "audio of four");

  assert.equal(player.stop(), true);
  const fourth = (await players.played())[2];
  await until(() => !alive(fourth.pid), "stop left the preview playing");
  assert.equal(events.at(-1).type, "stopped");

  player.play([song("five")]);
  await until(async () => (await players.played()).length === 4);
  const fifth = (await players.played())[3];
  player.close();
  await until(() => !alive(fifth.pid), "close left the preview playing");
  assert.deepEqual(await readdir(players.temporaryRoot), [], "close removes the temporary files");
  player.play([song("six")]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await players.played()).length, 4, "a closed player plays nothing");
});

test("skip while a preview is still loading moves on to the next song", async (t) => {
  const players = await silentPlayers(t, ["afplay"]);
  const apple = fakeApple();
  const player = await createTerminalPreviewPlayer({ platform: "darwin", environment: players.environment, fetchImpl: apple.fetchImpl, temporaryRoot: players.temporaryRoot });
  t.after(() => player.close());
  const events = record(player);
  player.play([song("slow"), song("two")]);
  assert.deepEqual(summary(events), ["queue", "loading 1/2 Song slow"]);
  assert.deepEqual([player.nowPlaying().state, player.nowPlaying().song.title], ["loading", "Song slow"]);
  assert.equal(player.skip(), true);
  await until(() => events.at(-1)?.type === "stopped");
  assert.deepEqual(summary(events), ["queue", "loading 1/2 Song slow", "loading 2/2 Song two", "2/2 Song two", "stopped"],
    "a download the listener skipped is not reported as a failure");
  assert.deepEqual((await players.played()).map(({ bytes }) => bytes), ["audio of two"]);
});

test("a preview whose system player cannot start is never reported as playing", async t => {
  const players = await silentPlayers(t, ["afplay"]);
  const player = await createTerminalPreviewPlayer({ platform: "darwin", environment: players.environment,
    fetchImpl: fakeApple().fetchImpl, temporaryRoot: players.temporaryRoot });
  t.after(() => player.close());
  const events = record(player);
  await rm(path.join(players.bin, "afplay"));
  player.play([song("one")]);
  await until(() => events.at(-1)?.type === "stopped");
  assert.deepEqual(events.map(event => event.type), ["queue", "loading", "failed", "stopped"]);
  assert.equal(player.nowPlaying(), null);
});

test("a Mac prefers clock evidence for confirmed play, keeping afplay for ordinary starts", async t => {
  const players = await silentPlayers(t, ["afplay", "ffplay"]);
  await writeFile(path.join(players.bin, "ffplay"), `#!/bin/sh
for file; do :; done
case "$(cat "$file")" in
  rejected) echo '[error] Invalid data found when processing input' >&2; exit 0 ;;
  *) printf '[info] 0.02 M-A: 0.000 fd= 0 aq= 3KB\\r[info] 0.06 M-A: 0.000 fd= 0 aq= 1KB\\r' >&2; exec sleep 10 ;;
esac
`);
  const player = await createTerminalPreviewPlayer({ platform: "darwin", environment: players.environment,
    fetchImpl: fakeApple().fetchImpl, temporaryRoot: players.temporaryRoot });
  t.after(() => player.close());
  const events = record(player);
  const file = path.join(players.temporaryRoot, "fixture.wav");
  await writeFile(file, "rejected");
  const missing = song("missing"), rejected = { generated: true, id: "bad", title: "Rejected WAV", file };
  const start = song("two"), later = song("three");
  player.play([start]);
  await until(() => events.at(-1)?.type === "stopped");
  assert.equal((await players.played()).length, 1, "ordinary play used the silent afplay fixture");
  events.length = 0;
  const input = [missing, rejected, start, later];
  const receipt = await player.playList(input, { confirmStart: true });
  assert.equal(receipt.started, start);
  assert.deepEqual(receipt.queued, [later]);
  assert.equal(receipt.queued[0], later);
  assert.deepEqual(receipt.failed, [missing, rejected]);
  assert.deepEqual(events.filter(event => event.type === "playing").map(event => event.track.title), [start.title]);
  assert.deepEqual(await player.play([missing], { confirmStart: true }), { started: null, queued: [], failed: [missing] });
});

test("afplay confirms a start once it keeps running, a quick exit is no start, and cancelling or replacing a start cannot touch the next queue", async t => {
  const players = await silentPlayers(t, ["afplay"]);
  const slow = Promise.withResolvers();
  const fetchImpl = async (input, options) => {
    if (input.endsWith("/slow.m4a")) { await slow.promise; return new Response("late"); }
    return fakeApple().fetchImpl(input, options);
  };
  const script = path.join(players.bin, "afplay");
  await writeFile(script, '#!/bin/sh\nfor file; do :; done\ncase "$(cat "$file")" in "audio of two") exit 0;; esac\nexec sleep 10\n');
  const player = await createTerminalPreviewPlayer({ platform: "darwin", environment: players.environment,
    fetchImpl, temporaryRoot: players.temporaryRoot, startConfirmationMs: 3000 });
  t.after(() => { slow.resolve(); player.close(); });
  const first = song("one"), later = song("two"), stalled = song("slow");
  const options = { confirmStart: true };
  const events = record(player);
  assert.deepEqual(await player.play([first, later], options), { started: first, queued: [later], failed: [] });
  assert.equal(player.nowPlaying().state, "playing");
  assert.deepEqual(summary(events), ["queue", "loading 1/2 Song one", "1/2 Song one"]);
  const held = player.play([stalled], options);
  const controller = new AbortController();
  const replacement = player.play([stalled], { ...options, signal: controller.signal });
  await assert.rejects(held, { name: "AbortError", code: "apple_music_playback_stopped" });
  controller.abort();
  await assert.rejects(replacement, { name: "AbortError" });
  const finished = player.play([later], options);
  slow.resolve();
  assert.deepEqual(await finished, { started: null, queued: [], failed: [], completed: [later] });
  await until(() => player.nowPlaying() === null);
});

test("appending previews keeps the terminal player process and plays existing and new songs in order", async (t) => {
  const players = await silentPlayers(t, ["afplay"], { seconds: 30 });
  const apple = fakeApple();
  const player = await createTerminalPreviewPlayer({ platform: "darwin", environment: players.environment, fetchImpl: apple.fetchImpl, temporaryRoot: players.temporaryRoot });
  t.after(() => player.close());
  assert.equal(player.enqueuePreviews([song("three")]), null);
  player.play([song("one"), song("two")]);
  await until(async () => (await players.played()).length === 1);
  const [{ pid }] = await players.played();
  const added = player.enqueuePreviews([song("three"), song("unavailable", { preview_url: "https://example.com/preview" }), song("four")]);
  assert.deepEqual(added.map(track => track.title), ["Song three", "Song four"]);
  assert.ok(alive(pid));
  assert.equal(player.nowPlaying().position, 1);
  assert.deepEqual(player.remaining().map(track => track.title), ["Song one", "Song two", "Song three", "Song four"]);
  for (const length of [2, 3, 4]) {
    assert.equal(player.skip(), true);
    await until(async () => (await players.played()).length === length);
  }
  assert.deepEqual((await players.played()).map(play => play.bytes), ["audio of one", "audio of two", "audio of three", "audio of four"]);
  player.stop();
  assert.equal(player.enqueuePreviews([song("five")]), null);
});

test("the terminal's player is told to turn a loud file down, and is told nothing for the rest", async (t) => {
  const players = await silentPlayers(t, ["afplay"]);
  await writeFile(path.join(players.bin, "afplay"), `#!/bin/sh\nprintf '1|%s|%s\\n' "$#" "$1 $2" >> "${path.join(players.bin, "..", "played.log")}"\n`);
  const player = await createTerminalPreviewPlayer({ platform: "darwin", environment: players.environment, temporaryRoot: players.temporaryRoot });
  t.after(() => player.close());
  const events = record(player);
  const file = (title, loudness) => ({ title, artist_credit: "Mara Vale", local: true, id: title, file: `/music/${title}.flac`, loudness });
  player.playList([file("one", { on: true, song: -6, album: null, of: null, disc: 1, track: 1 }), file("two", null)]);
  await until(() => events.at(-1)?.type === "stopped");
  assert.deepEqual((await players.played()).map(({ args, bytes }) => [args, bytes.trim()]), [[3, "-v 0.501"], [1, "/music/two.flac"]]);
});
