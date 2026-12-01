import assert from "node:assert/strict";
import test from "node:test";
import { listeningAction } from "../../src/core/listening-action.mjs";

const songs = [
  { title: "Night Ferry", artist_credit: "Mira Vale" },
  { title: "Harbor Lights", artist_credit: "The Lanterns" },
];
const spotify = { provider: "spotify", ok: true, effect: "write_external", state: "accepted" };

test("Apple Music counts the selected previews or whole songs in order", () => {
  for (const plays of ["30_second_previews", "whole_songs"]) {
    const receipt = { state: "resolved", plays, playing_in_order: songs, not_found: [{ title: "Another Song" }] };
    assert.deepEqual(listeningAction("music", receipt), { service: "apple_music", action: "started", count: 2 });
  }
  assert.equal(listeningAction("music", { state: "not_found", playing_in_order: [] }), null);
  assert.equal(listeningAction("music", { state: "failed" }), null);
});

test("NetEase distinguishes an append from starting the sequence on an idle player", () => {
  const receipt = { provider: "netease", songs, skipped_avoided_count: 1, unplayable: [{ id: "3" }] };
  assert.deepEqual(listeningAction("music", { ...receipt, result: "queued" }), { service: "netease", action: "queued", count: 2 });
  assert.deepEqual(listeningAction("music", { ...receipt, result: "playing" }), { service: "netease", action: "started", count: 2 });
  assert.equal(listeningAction("music", { ...receipt, result: "none" }), null);
});

test("a made track, its replay, and a stream each start one track", () => {
  const track = { id: "made-track", title: "Pale Morning" };
  const started = { service: "moondog", action: "started", count: 1 };
  assert.deepEqual(listeningAction("generated", { state: "playing", track }), started);
  assert.deepEqual(listeningAction("replay", { state: "playing", track, chosen_by: "listener" }), started);
  assert.deepEqual(listeningAction("generated", { state: "streaming", track, minutes: 120 }), started);
  assert.equal(listeningAction("generated", { state: "not_made" }), null);
});

test("a partial Spotify batch counts accepted songs, including the first song exactly once", () => {
  const plan = { ...spotify, action: "queue.batch", state: "partial", requested: 4, queued: songs, stopped: { title: "Turn" },
    not_added: [{ title: "Dawn Bell" }], outcome_unknown: true,
    verification: { checked: true, accepted_count: 2, confirmed_count: 1 } };
  assert.deepEqual(listeningAction("spotify_plan", plan), { service: "spotify", action: "queued", count: 2 });
  assert.deepEqual(listeningAction("spotify_plan", { ...plan, started_playback: songs[0] }), { service: "spotify", action: "started", count: 2 });
  for (const state of ["no_candidates", "no_playback", "unknown", "failed"]) {
    assert.equal(listeningAction("spotify_plan", { ...spotify, state, queued: [], requested: 4 }), null);
  }
});

test("Spotify records a single write once across both selection and write callbacks", () => {
  const write = { ...spotify, action: "playback.queue.add", targets: songs.slice(0, 1) };
  const selected = { action: write.action, trackRefId: "fictional-retained-ref" };
  const actions = [listeningAction("spotify_write", write), listeningAction("spotify_playback", selected)].filter(Boolean);
  assert.deepEqual(actions, [{ service: "spotify", action: "queued", count: 1 }]);
  assert.deepEqual(listeningAction("spotify_write", { ...write, started_playback: true }), { service: "spotify", action: "started", count: 1 });
  assert.equal(listeningAction("spotify_write", { ...write, ok: false, state: "unknown" }), null);
});

test("only an accepted Spotify resume with a known song count contributes a start", () => {
  const resume = { ...spotify, action: "playback.resume", track_count: 2, targets: songs };
  assert.deepEqual(listeningAction("spotify_write", resume), { service: "spotify", action: "started", count: 2 });
  assert.equal(listeningAction("spotify_write", { ...resume, already: true }), null);
  assert.equal(listeningAction("spotify_write", { ...spotify, action: "playback.resume", targets: [{ title: "A whole album" }] }), null);
  assert.equal(listeningAction("spotify_write", { ...spotify, action: "playback.resume" }), null);
  assert.equal(listeningAction("spotify_write", { ...spotify, action: "playback.transfer", method: "play_on_device" }), null);
  assert.equal(listeningAction("spotify_write", { ...spotify, action: "library.save", track_count: 2 }), null);
});
