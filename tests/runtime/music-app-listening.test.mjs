import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createMusicAppListening, projectMusicAppPlays } from "../../src/integrations/apple-music/music-app-listening.mjs";
import { createMusicAppPlayer } from "../../src/integrations/apple-music/music-app.mjs";
import { openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";

const subjectId = "11111111-1111-4111-8111-111111111111";
const song = (id, title, duration = 200_000) => ({ id, title, artists: ["Fictional Artist"], album: "Fictional Album", duration_ms: duration });
const playing = (value, position, state = "playing") => ({ state, song: value, position_ms: position, shuffle: false, repeat: "off", playlist: { name: "Fictional List" } });

function follow() {
  const plays = [];
  const listening = createMusicAppListening({ read: async () => ({ state: "not_running" }), record: (play) => plays.push(play) });
  return { plays, listening, at: (seconds, answer) => listening.observe(answer, Date.UTC(2026, 10, 29, 12) + seconds * 1000) };
}

test("a song that played on is a play, a short one is a skip, and one heard to its end is complete", () => {
  const { plays, at } = follow();
  const a = song("A1", "First Song");
  const b = song("B2", "Second Song");
  const c = song("C3", "Third Song", 60_000);
  at(0, playing(a, 0)); at(20, playing(a, 20_000)); at(40, playing(a, 40_000));
  at(45, playing(b, 1_000)); at(55, playing(b, 11_000));
  at(60, playing(c, 0)); at(80, playing(c, 20_000)); at(100, playing(c, 40_000)); at(118, playing(c, 58_000));
  at(122, { state: "stopped" });
  assert.deepEqual(plays.map((play) => [play.song.title, play.played_ms, play.skipped, play.completed]), [
    ["First Song", 40_000, false, false],
    ["Second Song", 10_000, true, false],
    ["Third Song", 58_000, false, true],
  ]);
  assert.equal(plays[0].ended_at, Date.UTC(2026, 10, 29, 12) + 40_000);
  assert.equal(plays[0].playlist, "Fictional List");
});

test("a pause, a seek and the same song again are counted as the listener heard them", () => {
  const { plays, at } = follow();
  const a = song("A1", "First Song", 60_000);
  at(0, playing(a, 0)); at(10, playing(a, 10_000, "paused"));
  // Ten paused minutes add nothing; a seek forward counts no more than the clock.
  at(610, playing(a, 10_000)); at(630, playing(a, 50_000)); at(640, playing(a, 58_000));
  // On repeat the position starts again: the first play ended, and a second one begins.
  at(650, playing(a, 2_000)); at(670, playing(a, 22_000));
  at(675, { state: "not_running" });
  assert.deepEqual(plays.map((play) => [play.played_ms, play.skipped, play.completed]), [
    [10_000 + 22_000 + 8_000, false, true],
    [20_000, true, false],
  ]);
});

test("a song seen only paused, or a read the listener has not allowed, keeps nothing", () => {
  const { plays, at } = follow();
  at(0, playing(song("A1", "First Song"), 30_000, "paused"));
  at(20, { state: "not_allowed" });
  at(40, { state: "stopped" });
  assert.deepEqual(plays, []);
});

test("the room reads the Music app itself only after the listener let Moondog see it", async () => {
  let tick = null;
  let reads = 0;
  let clock = 0;
  const listening = createMusicAppListening({
    read: async () => { reads += 1; return { state: "stopped" }; }, record: () => {}, now: () => clock,
    setTimer: (callback) => { tick = callback; return 1; }, clearTimer: () => { tick = null; },
  });
  listening.watch();
  clock = 60_000; tick();
  listening.observe({ state: "not_running" }, clock);
  clock = 120_000; tick();
  assert.equal(reads, 0, "a closed Music app answers without the listener's leave, so it allows nothing");
  listening.observe(playing(song("A1", "First Song"), 0), clock);
  clock = 125_000; tick();
  assert.equal(reads, 0, "a read a moment ago is enough");
  clock = 200_000; tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);
  listening.stop();
  assert.equal(tick, null);
});

test("every read of the Music app, by the window or the room, reaches the watcher", async () => {
  const seen = [];
  const player = createMusicAppPlayer({ platform: "darwin", environment: {}, onRead: (answer) => seen.push(answer.state),
    run: async () => JSON.stringify({ running: true, state: "playing", track: { id: "A1", title: "First Song", artist: "Fictional Artist", album: "Fictional Album", duration: 200 }, position: 12 }) });
  await player.nowPlaying();
  await player.next();
  assert.deepEqual(seen, ["playing", "playing"]);
});

test("Music app plays join the listening history as dated plays, with skips known", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-music-app-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await openListeningHistoryStore({ databasePath: path.join(root, "listening-history.sqlite"), boundaryRoot: root });
  t.after(() => store.close());
  store.localSubjectId({ preferredSubjectId: subjectId });
  const endedAt = Date.parse("2026-11-29T12:00:00.000Z");
  const plays = [
    { song: song("A1", "First Song"), playlist: null, ended_at: endedAt, played_ms: 180_000, skipped: false, completed: true },
    { song: song("A1", "First Song"), playlist: null, ended_at: endedAt + 400_000, played_ms: 9_000, skipped: true, completed: false },
    { song: { id: null, title: "Radio Song", artists: ["Fictional Radio Artist"], album: "Fictional Station", duration_ms: null },
      playlist: null, ended_at: endedAt + 700_000, played_ms: 90_000, skipped: false, completed: false },
  ];
  const bundle = projectMusicAppPlays({ subjectId, plays, capturedAt: "2026-11-29T12:20:00.000Z" });
  assert.deepEqual(bundle.listening_events.map((event) => event.event_type), ["play_observed", "play_skipped", "play_observed"]);
  assert.equal(bundle.track_refs.length, 2, "one song, played twice, is one track");
  assert.doesNotMatch(JSON.stringify(bundle), /"A1"/u, "the library id is kept only as a hash");
  const first = store.ingest(bundle);
  assert.equal(first.state, "ready");
  // The same plays read again are the same plays.
  store.ingest(projectMusicAppPlays({ subjectId, plays, capturedAt: "2026-11-29T12:30:00.000Z" }));
  const catalog = store.profileCatalog({ subjectId });
  assert.equal(catalog.coverage.effective_listening_events, 3);
  assert.equal(catalog.coverage.distinct_tracks, 2);
  assert.equal(catalog.coverage.events_with_played_duration, 3);
  const coverage = store.listeningCoverage({ subjectId });
  assert.ok(JSON.stringify(coverage).includes("Music app plays on this Mac"));
});
