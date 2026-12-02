import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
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
  assert.deepEqual(sent[0], { type: "preview", id, tracks: [{ ...tracks[0], artwork_url: undefined }], album: null });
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
