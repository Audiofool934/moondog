import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createPreviews } from "../../app/renderer/previews.mjs";
import { createWindowPreviewPlayer } from "../../app/preview-player.mjs";

const tracks = [{
  title: "Midnight Lines", artist_credit: "Mara Vale",
  preview_url: "https://audio-ssl.itunes.apple.com/fixture.m4a",
  catalog_url: "https://music.apple.com/us/album/fictional/1?i=2",
}];

function fixture(context) {
  const port = new EventEmitter();
  const sent = [];
  port.postMessage = (message) => sent.push(message);
  const player = createWindowPreviewPlayer(port);
  const events = [];
  player.subscribe((event) => events.push(event));
  const receive = (id, event) => port.emit("message", { data: { type: "preview-event", id, event } });
  context.after(() => player.close());
  return { port, sent, player, events, receive };
}

test("desktop previews share controls and playback events with the room", (context) => {
  const { player, sent, receive, events, port } = fixture(context);
  assert.equal(player.skip(), false);
  assert.equal(player.stop(), false);
  player.play(tracks);
  const id = sent[0].id;
  assert.deepEqual(sent[0], { type: "preview", id, tracks: [{ ...tracks[0], artwork_url: undefined, keepRef: "apple_music_id:2" }], album: null });
  assert.equal(player.skip(), true, "controls also work while the window is receiving a new queue");
  assert.deepEqual(sent.at(-1), { type: "preview-control", action: "skip", id });
  const song = { track: tracks[0], position: 1, count: 1 };
  receive(id, { type: "queue", tracks, album: null });
  receive(id, { type: "loading", ...song });
  receive(id, { type: "playing", ...song });
  receive(id, { type: "paused", ...song });
  assert.equal(player.stop(), true, "a paused queue can be stopped");
  assert.deepEqual(sent.at(-1), { type: "preview-control", action: "stop", id });
  assert.deepEqual(events.map(({ type }) => type), ["queue", "loading", "playing", "paused", "stopped"]);
  receive(id, { type: "playing", ...song });
  assert.equal(events.at(-1).type, "stopped", "an event already in transit cannot restart the stopped queue");
  assert.equal(player.skip(), false);
  player.close();
  assert.equal(port.listenerCount("message"), 0);
  player.play(tracks);
  assert.equal(sent.length, 3, "a closed player sends nothing");
});

test("concurrent callers share a capability probe, and a cancelled caller never resumes", async t => {
  const { player, port, sent } = fixture(t);
  const abort = new AbortController();
  const cancelled = player.checkWholeSongs({ signal: abort.signal });
  const other = player.checkWholeSongs();
  assert.deepEqual(sent.map(message => message.type), ["preview-capability"]);
  const { request } = sent[0];
  abort.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  port.emit("message", { data: { type: "whole-songs", request: request + 1, canPlay: true } });
  assert.equal(player.wholeSongs(), false);
  port.emit("message", { data: { type: "whole-songs", request, canPlay: true } });
  assert.equal(await other, true);
  assert.equal(await player.checkWholeSongs(), true);
  port.emit("message", { data: { type: "whole-songs", canPlay: false } });
  assert.equal(await player.checkWholeSongs(), false);
  assert.equal(sent.length, 1);
});

test("an abandoned, timed-out or closed capability probe releases its callers and ignores late replies", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { player, port, sent } = fixture(t);
  const abort = new AbortController();
  const abandoned = player.checkWholeSongs({ signal: abort.signal });
  abort.abort();
  await assert.rejects(abandoned, { name: "AbortError" });
  const timeout = player.checkWholeSongs();
  port.emit("message", { data: { type: "whole-songs", request: sent[0].request, canPlay: true } });
  assert.equal(player.wholeSongs(), false);
  t.mock.timers.tick(21_000);
  assert.equal(await timeout, false);
  const closed = player.checkWholeSongs();
  port.emit("message", { data: { type: "whole-songs", request: sent[1].request, canPlay: true } });
  assert.equal(player.wholeSongs(), false);
  player.close();
  assert.equal(await closed, false);
  assert.equal(await player.checkWholeSongs(), false);
  assert.equal(sent.length, 3);
});

test("a Library play returns the original rows accepted into the window queue", (t) => {
  const { player, sent, port } = fixture(t);
  const made = { generated: true, id: "7a2d3c4e-5f60-4a71-9b82-1c2d3e4f5a6b", title: "Tide glass" };
  const noPreview = { ...tracks[0], preview_url: null };
  const badId = { ...made, id: "missing" };
  assert.deepEqual(player.playList([noPreview]), []);
  port.emit("message", { data: { type: "whole-songs", canPlay: true } });
  assert.deepEqual(player.playList([]), []);
  const badCatalog = { ...noPreview, catalog_id: "3" };
  const rows = [noPreview, made, ...Array(51).fill(tracks[0])];
  const accepted = player.playList([badCatalog, rows[0], badId, ...rows.slice(1)]);
  assert.deepEqual(accepted, rows.slice(0, 50));
  assert.equal(accepted[0], rows[0]);
  assert.equal(accepted[1], made);
  assert.deepEqual(sent[0].tracks.map(row => row.title), accepted.map(row => row.title));
  assert.deepEqual(player.playList([badCatalog, badId]), []);
  assert.equal(sent.length, 1);
  player.close();
  assert.deepEqual(player.playList(rows), []);
});

test("the window plays the listener's own files by id, never by path, and does not count them as Apple Music", (t) => {
  const { player, sent } = fixture(t);
  const file = { local: true, id: "7a2d3c4e-5f60-4a71-9b82-1c2d3e4f5a6b", title: "Midnight Lines", artist_credit: "Mara Vale", album: "Glass Highway", seconds: 12,
    artwork_url: `moondog-media://local/cover/${"a".repeat(40)}.jpg`, file: "/fictional/Music/01.flac" };
  assert.deepEqual(player.playList([{ ...file, id: "../secret" }, file]), [file]);
  assert.equal(sent[0].tracks[0].media_url, `moondog-media://local/${file.id}`);
  player.playList([{ ...file, entry_id: "row" }]);
  assert.equal(sent.at(-1).tracks[0].entry_id, "row");
  assert.doesNotMatch(JSON.stringify(sent), /fictional/u);
  assert.equal(player.holdsCatalogSongs(), false);
  assert.deepEqual(player.recordingForKeep(sent[0].tracks[0].keepRef).refs, { local_id: file.id, artwork_url: file.artwork_url });
  assert.equal(player.nowPlaying().song.id, file.id);
});

test("the window says whether its queue ran out or was stopped", (t) => {
  const original = { Audio: globalThis.Audio, window: globalThis.window };
  let audio;
  globalThis.Audio = class extends EventTarget { paused = true; constructor() { super(); audio = this; } async play() { this.paused = false; } pause() { this.paused = true; } load() {} removeAttribute() {} };
  globalThis.window = {};
  t.after(() => Object.assign(globalThis, original));
  const sent = [];
  const view = createPreviews({ onChange() {}, send: (message) => sent.push(message) });
  const start = (id) => view.receive({ type: "preview", id, tracks: [{ title: "One", artist_credit: "Mara Vale", local: true, media_url: "moondog-media://local/12345678-1234-4234-8234-123456789abc" }] });
  const reason = () => sent.findLast((message) => message.event?.type === "stopped")?.event.reason;
  start(1);
  audio.dispatchEvent(new Event("ended"));
  assert.equal(reason(), "ended");
  start(2);
  view.next();
  assert.deepEqual([sent.at(-1).id, reason()], [2, "ended"], "a skip past the last song is its end too");
  start(3);
  view.stop();
  assert.deepEqual([sent.at(-1).id, reason()], [3, undefined]);
  const file = (title, album) => ({ title, album, artist_credit: "Mara Vale", local: true, entry_id: `row-${title}`, media_url: "moondog-media://local/12345678-1234-4234-8234-123456789abc" });
  view.receive({ type: "preview", id: 4, tracks: [file("One", "Tidewater"), file("Two", "Glass Highway")] });
  assert.deepEqual([view.state().entryId, view.state().next.map((track) => track.album)], ["row-One", ["Glass Highway"]], "a list knows its row, and Up next the album");
});

test("Library enqueues catalog and made tracks after existing songs without playing or resuming the current song", (t) => {
  const { player, sent, receive } = fixture(t);
  const made = { generated: true, id: "7a2d3c4e-5f60-4a71-9b82-1c2d3e4f5a6b", title: "Tide glass", seconds: 12 };
  assert.equal(player.enqueue(made), false);
  player.playList([...tracks, { ...tracks[0], title: "Already next" }]);
  const id = sent[0].id;
  receive(id, { type: "paused", position: 1 });
  assert.equal(player.enqueue(made), true);
  assert.equal(player.enqueue({ ...tracks[0], title: "Last" }), true);
  assert.equal(player.enqueue({ ...made, id: "missing" }), false);
  assert.deepEqual(sent.map((event) => [event.type, event.id]), [["preview", id], ["preview-enqueue", id], ["preview-enqueue", id]]);
  assert.equal(sent[1].track.media_url, `moondog-media://generated/${made.id}`);
  const now = player.nowPlaying();
  assert.deepEqual([now.state, now.song.title, ...now.next.map((track) => track.title)], ["paused", "Midnight Lines", "Already next", "Tide glass", "Last"]);
  player.stop();
  assert.equal(player.enqueue(made), false);
});

test("replacing a queue ignores old events and preserves the current queue on invalid input", (context) => {
  const { player, sent, receive, events } = fixture(context);
  player.play(tracks);
  const first = sent.at(-1).id;
  player.play(tracks, { album: { title: "Night Walk", artist_credit: "Mara Vale", catalog_url: tracks[0].catalog_url } });
  const second = sent.at(-1).id;
  assert.notEqual(first, second);
  receive(first, { type: "stopped" });
  receive(first, { type: "failed", position: 1 });
  assert.equal(events.length, 0);
  player.play([{ ...tracks[0], preview_url: "file:///fixture.m4a" }]);
  assert.equal(sent.length, 2);
  receive(second, { type: "failed", position: 1 });
  receive(second, { type: "stopped" });
  assert.deepEqual(events.map(({ type }) => type), ["failed", "stopped"]);
  assert.equal(player.skip(), false);
  receive(second, { type: "playing", track: tracks[0], position: 1, count: 1 });
  assert.equal(player.skip(), true, "replaying from the window makes the queue controllable again");
  assert.equal(sent.at(-1).id, second);
});

test("a confirmed start returns original occurrences, the failed rows, and the remaining queue", async t => {
  const { player, sent, receive } = fixture(t);
  const rows = Array.from({ length: 4 }, () => ({ ...tracks[0] }));
  const confirmation = player.play(rows, { confirmStart: true });
  const id = sent.at(-1).id;
  receive(id, { type: "failed", position: 1 });
  receive(id, { type: "loading", position: 2 });
  receive(id, { type: "removed", position: 3 });
  receive(id, { type: "playing", position: 2 });
  const result = await confirmation;
  assert.equal(result.started, rows[1]);
  assert.deepEqual([result.failed.length, result.queued.length], [1, 1]);
  assert.equal(result.failed[0], rows[0]);
  assert.equal(result.queued[0], rows[3]);

  const retry = player.play(rows, { confirmStart: true });
  const next = sent.at(-1).id;
  for (const position of [1, 2, 3]) receive(next, { type: "failed", position });
  receive(next, { type: "stopped", position: 3 });
  assert.deepEqual(await retry, { started: null, queued: [], failed: rows.slice(0, 3) });
});

test("replacing or stopping an unconfirmed desktop queue leaves later playback alone", async t => {
  const { player, sent, receive } = fixture(t);
  const previous = new AbortController();
  const old = player.play(tracks, { confirmStart: true, signal: previous.signal });
  const oldId = sent.at(-1).id;
  const made = { generated: true, id: "7a2d3c4e-5f60-4a71-9b82-1c2d3e4f5a6b", title: "Tide glass" };
  const live = player.playList([made, ...tracks], { confirmStart: true });
  const current = sent.at(-1).id;
  await assert.rejects(old, { name: "AbortError", code: "apple_music_playback_stopped" });
  previous.abort();
  receive(oldId, { type: "playing", position: 2 });
  receive(oldId, { type: "stopped", position: 1 });
  assert.equal(player.nowPlaying().state, "loading");
  assert.equal(sent.length, 2);
  receive(current, { type: "playing", position: 1 });
  const result = await live;
  assert.equal(result.started, made);
  assert.equal(result.queued[0], tracks[0]);

  const interrupt = new AbortController();
  const cancelled = player.play(tracks, { confirmStart: true, signal: interrupt.signal });
  const interruptedId = sent.at(-1).id;
  interrupt.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.deepEqual(sent.at(-1), { type: "preview-control", action: "stop", id: interruptedId });
  receive(interruptedId, { type: "playing", position: 1 });
  assert.equal(player.nowPlaying(), null);
  const closed = player.play(tracks, { confirmStart: true });
  player.close();
  await assert.rejects(closed, { code: "apple_music_playback_stopped" });
});

test("a bounded desktop check reports which recording is pending without stopping its queue", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { player, sent, receive } = fixture(t);
  const rows = ["Earlier", "Loading", "Later"].map(title => ({ ...tracks[0], title }));
  const controller = new AbortController();
  const confirmation = player.play(rows, { confirmStart: true, signal: controller.signal });
  const id = sent.at(-1).id;
  receive(id, { type: "failed", position: 1 });
  receive(id, { type: "loading", position: 2 });
  t.mock.timers.tick(5000);
  assert.deepEqual(await confirmation, { started: null, pending: rows[1], queued: [rows[2]], failed: [rows[0]] });
  controller.abort();
  assert.equal(sent.at(-1).type, "preview");
  receive(id, { type: "playing", position: 2 });
  assert.equal(player.nowPlaying().state, "playing");
  const unread = player.play(rows, { confirmStart: true });
  t.mock.timers.tick(5000);
  assert.deepEqual(await unread, { started: null, pending: rows[0], queued: [], failed: [] });
});

test("a confirmed batch keeps its place before a Library row added while its reply was in transit", async (t) => {
  const { player, port, sent } = fixture(t);
  player.play(tracks);
  const batch = ["First pick", "Second pick"].map(title => ({ ...tracks[0], title }));
  const receipt = player.enqueuePreviews(batch);
  const { id, request } = sent.at(-1);
  assert.equal(player.enqueue({ ...tracks[0], title: "Later selection" }), true);
  port.emit("message", { data: { type: "preview-appended", id, request, result: "queued", position: 2, added: [0, 1] } });
  assert.deepEqual(await receipt, batch);
  assert.deepEqual(player.remaining().map(song => song.title), ["Midnight Lines", "First pick", "Second pick", "Later selection"]);
});

test("the window opens the next song of the listener's own before it is due, and plays each at its even loudness", async (t) => {
  const original = { Audio: globalThis.Audio, window: globalThis.window };
  const made = [];
  globalThis.Audio = class extends EventTarget {
    paused = true; volume = 1; duration = 200; currentTime = 0; plays = 0;
    constructor() { super(); made.push(this); }
    async play() { this.paused = false; this.plays += 1; }
    pause() { this.paused = true; } load() {} removeAttribute() { this.src = ""; }
  };
  globalThis.window = {};
  t.after(() => Object.assign(globalThis, original));
  const view = createPreviews({ onChange() {}, send() {} });
  const address = (n) => `moondog-media://local/12345678-1234-4234-8234-12345678900${n}`;
  const file = (track) => ({ title: `Song ${track}`, artist_credit: "Mara Vale", local: true, media_url: address(track),
    loudness: { on: true, song: -20, album: -6, of: "glass-highway", disc: 1, track } });
  const playing = () => made.filter((audio) => audio.src && !audio.paused);
  const reach = (seconds) => { playing()[0].currentTime = seconds; playing()[0].dispatchEvent(new Event("timeupdate")); };
  view.receive({ type: "preview", id: 1, tracks: [file(1), file(2), file(3), file(9)] });
  assert.deepEqual([made.at(-1).src, made.at(-1).volume], [address(1), 0.501], "by the album, in its order");
  reach(100);
  const before = made.length;
  reach(175);
  assert.deepEqual([made.length, made.at(-1).src, made.at(-1).plays], [before + 1, address(2), 0], "opened, not playing");
  reach(180);
  assert.equal(made.length, before + 1, "once");
  // The song it opened is taken out, so the one after it is opened instead.
  view.remove(1);
  reach(185);
  const opened = made.at(-1);
  assert.equal(opened.src, address(3));
  playing()[0].dispatchEvent(new Event("ended"));
  assert.deepEqual([made.at(-1) === opened, playing().map((audio) => audio.src)], [true, [address(3)]], "the opened one plays");
  assert.equal(opened.volume, 0.1, "no neighbour of its album is left, so by its own");
  const steps = [];
  let volume = opened.volume;
  Object.defineProperty(opened, "volume", { get: () => volume, set(value) { volume = value; steps.push(value); } });
  view.evenOut(false);
  assert.equal(volume, 0.1, "no jump");
  for (let wait = 0; volume !== 1 && wait < 200; wait += 1) await new Promise((resolve) => { setTimeout(resolve, 10); });
  assert.equal(volume, 1);
  assert.ok(steps.length > 2 && steps.every((value, at) => !at || value >= steps[at - 1]), "it rises in steps");
  view.evenOut(true);
  reach(190);
  view.stop();
  assert.equal(made.some((audio) => audio.src), false, "nothing stays open");
});
