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
  // Ten paused minutes and a position jump of 40 seconds in 20 add no measured hearing.
  at(610, playing(a, 10_000)); at(630, playing(a, 50_000)); at(640, playing(a, 58_000));
  // Starting over begins a new occurrence. The earlier seek cannot establish a completion.
  at(650, playing(a, 2_000)); at(670, playing(a, 22_000, "paused"));
  at(1270, playing(a, 22_000, "paused")); at(1275, { state: "not_running" });
  assert.deepEqual(plays.map((play) => [play.played_ms, play.skipped, play.completed]), [
    [10_000 + 8_000, true, false],
    [20_000, true, false],
  ]);
  assert.equal(plays[1].ended_at, Date.UTC(2026, 10, 29, 12) + 670_000);
});

test("Music seeks, skips and room shutdown preserve only the time heard and the first observed position", async () => {
  const baseline = Date.UTC(2026, 10, 29, 12);
  let now = baseline, index = 0, position = 0;
  const recordings = [song("A", "Long Song", 180_000), song("B", "Short Song", 9000), song("C", "Already Playing", 180_000)];
  const plays = [];
  const listening = createMusicAppListening({ now: () => now, record: play => plays.push(play) });
  const player = createMusicAppPlayer({ platform: "darwin", environment: {}, onRead: answer => listening.observe(answer),
    run: async args => {
      if (args[4] === "seek") position = Number(args[5]);
      if (args[4] === "next") { index += 1; position = index === 2 ? 175 : 0; }
      const current = recordings[index];
      return JSON.stringify({ running: true, state: "playing", position,
        track: { id: current.id, title: current.title, artist: current.artists[0], duration: current.duration_ms / 1000 } });
    } });
  // Music can report seconds rounded around several reads in the same second.
  for (const [ms, seconds] of [[0, 0], [600, 1], [1000, 1], [1600, 2], [2000, 2], [3000, 3]]) {
    now = baseline + ms; position = seconds; await player.nowPlaying();
  }
  await player.seek({ positionMs: 176_000 });
  now += 1000; await player.next();
  now += 3000; position = 3; await player.nowPlaying();
  await player.next();
  now += 3000; position = 178; await player.nowPlaying();
  listening.stop();
  assert.deepEqual(plays.map(p => [p.song.title, p.played_ms, p.skipped, p.completed, p.first_observed_at - baseline, p.first_position_ms]), [
    ["Long Song", 3000, true, false, 0, 0], ["Short Song", 3000, true, false, 4000, 0], ["Already Playing", 3000, false, false, 7000, 175_000],
  ]);
});

test("ordinary polls corroborate a handoff or repeat across the song boundary, and a long unknown gap adds no time", () => {
  const { plays, at, listening } = follow();
  const a = song("A", "Seventy-Five Seconds", 75_000), b = song("B", "Nine Seconds", 9000), c = song("C", "Long Song");
  at(0, playing(a, 0)); at(20, playing(a, 20_000)); at(40, playing(a, 40_000)); at(60, playing(a, 60_000));
  at(80, playing(a, 5000)); // The 15 seconds left and the new occurrence's 5 account for the entire poll.
  at(110, playing(a, 35_000)); at(140, playing(a, 65_000));
  at(221, playing(b, 0)); // The player could have paused or changed songs during this gap.
  at(231.5, playing(c, 1500)); // This short song finished between two reads.
  // A later genuine stretch can establish the end after a seek without counting the jump.
  at(234.5, playing(c, 4500)); at(235, playing(c, 165_000)); at(255, playing(c, 185_000));
  const missing = song("D", "Unknown Initial Position");
  at(270, playing(a, 0));
  at(280, playing(missing, null)); at(285, playing(missing, 5000)); at(290, playing(missing, 10_000));
  listening.stop();
  assert.deepEqual(plays.map(p => [p.song.title, p.played_ms, p.skipped, p.completed, p.first_position_ms]), [
    [a.title, 75_000, false, true, 0], [a.title, 60_000, false, false, 5000],
    [b.title, 9000, false, true, 0], [c.title, 38_000, false, true, 1500], [missing.title, 5000, false, false, null],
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

// Several surfaces of Moondog on one Mac, each with its own store on one file, watching one Music app.
// `heard(seconds)` is what the app shows; a room is [opened, closed, read every, first read at] in seconds.
async function watchTogether(t, heard, rooms, until) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-music-app-rooms-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const start = Date.UTC(2026, 10, 29, 12);
  const watchers = [];
  for (const [opened, closed, every = 20, offset = 0] of rooms) {
    const store = await openListeningHistoryStore({ databasePath: path.join(root, "listening-history.sqlite"), boundaryRoot: root });
    t.after(() => store.close());
    store.localSubjectId({ preferredSubjectId: subjectId });
    watchers.push({ store, opened, closed, every, offset, listening: createMusicAppListening({
      record: (play) => store.ingest(projectMusicAppPlays({ subjectId, plays: [play] })) }) });
  }
  for (let second = 0; second <= until; second += 1) {
    for (const [index, room] of watchers.entries()) {
      if (second === room.closed) room.listening.stop();
      if (second < room.opened || second >= room.closed || (second - room.opened - room.offset) % room.every !== 0 ||
        second < room.opened + room.offset) continue;
      // Each room gets its answer a little later than it asked, and not equally late.
      room.listening.observe(heard(second), start + second * 1000 + 90 + index * 37);
    }
  }
  const { store } = watchers[0];
  const summary = store.profileSummary({ subjectId });
  assert.equal(store.listeningCoverage({ subjectId }).sources.reduce((sum, source) => sum + source.plays, 0),
    summary.coverage.effective_listening_events, "the sources add up to the plays counted");
  return { store, stored: store.status().listening_events, plays: summary.coverage.effective_listening_events,
    seconds: summary.listening_behavior.enduring_artists.reduce((sum, artist) => sum + artist.listening_minutes * 60, 0) };
}

// Songs of 200 seconds, one after another, on or off repeat.
const inOrder = (titles) => (second) => {
  const index = Math.floor(second / 200);
  return index < titles.length ? playing(song(titles[index], titles[index]), (second % 200) * 1000) : { state: "stopped" };
};

test("the terminal and the app watching together keep one play for each song heard", async (t) => {
  const ten = [...Array(10)].map((_, index) => `Song ${index}`);
  const alone = await watchTogether(t, inOrder(ten), [[0, 2100]], 2100);
  assert.equal(alone.plays, 10);
  assert.equal(alone.stored, 10, "one room alone stores one play for each song");
  for (const offsets of [[0, 7], [0, 0], [3, 13], [0, 7, 14]]) {
    const together = await watchTogether(t, inOrder(ten), offsets.map((offset) => [0, 2100, 20, offset]), 2100);
    assert.equal(together.plays, 10, `rooms reading at ${offsets}`);
    assert.ok(Math.abs(together.seconds - alone.seconds) <= 60, `${together.seconds} seconds against ${alone.seconds}`);
  }
});

test("a room that opens or closes during a song adds no play and the fuller listening counts", async (t) => {
  const one = inOrder(["First Song"]);
  const whole = [0, 230, 20, 0];
  for (const [name, rooms] of Object.entries({
    "the second closes mid-song": [whole, [0, 90, 20, 7]],
    "the second opens mid-song": [whole, [110, 230, 20, 7]],
    "the second is only there for a skip's length": [whole, [60, 75, 5, 0]],
    "the partial play is stored first": [[0, 60, 20, 7], whole],
  })) {
    const { plays, store } = await watchTogether(t, one, rooms, 230);
    assert.equal(plays, 1, name);
    assert.ok(store.recentEvents({ subjectId, limit: 5 }).some((event) => event.played_ms >= 180_000), name);
    assert.ok(store.profileSummary({ subjectId }).coverage.listening_hours >= 0.05, `${name}: the longer play is the one counted`);
  }
  // A long pause in the middle: one room closes during it, and the other hears the rest.
  const paused = (second) => second < 80 ? playing(song("P", "Paused Song"), second * 1000)
    : second < 380 ? playing(song("P", "Paused Song"), 80_000, "paused")
      : second < 500 ? playing(song("P", "Paused Song"), (second - 300) * 1000) : { state: "stopped" };
  assert.equal((await watchTogether(t, paused, [[0, 520, 20, 0], [0, 200, 20, 7]], 520)).plays, 1);
});

test("a song truly played again stays a second play, however many rooms watch", async (t) => {
  const twice = inOrder(["First Song", "First Song"]);
  for (const rooms of [[[0, 420, 20, 0]], [[0, 420, 20, 0], [0, 420, 20, 7]], [[0, 420, 20, 0], [250, 420, 20, 3]],
    [[0, 150, 20, 5], [0, 420, 20, 0], [0, 420, 20, 11]]]) {
    assert.equal((await watchTogether(t, twice, rooms, 420)).plays, 2, JSON.stringify(rooms));
  }
  // One room hears the first play, and the other opens for the second.
  assert.equal((await watchTogether(t, twice, [[0, 200, 20, 0], [201, 420, 20, 0]], 420)).plays, 2);
});

test("two plays that only touch, or a song already heard to its end, are not taken for one listening", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-music-app-touching-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const start = Date.UTC(2026, 10, 29, 12);
  const heard = (from, to, completed) => ({ song: song("A1", "First Song"), playlist: null, ended_at: start + to * 1000, first_observed_at: start + from * 1000,
    played_ms: (to - from) * 1000, skipped: false, completed });
  const count = async (name, plays) => {
    const store = await openListeningHistoryStore({ databasePath: path.join(root, `${name}.sqlite`), boundaryRoot: root });
    for (const play of plays) store.ingest(projectMusicAppPlays({ subjectId, plays: [play] }));
    const { effective_listening_events } = store.subjectDataStatus({ subjectId });
    store.close();
    return effective_listening_events;
  };
  assert.equal(await count("touching", [heard(0, 150, false), heard(148, 300, false)]), 2, "two rooms can place one song change two seconds apart");
  assert.equal(await count("one", [heard(0, 150, false), heard(20, 190, false)]), 1);
  // One room missed the restart and heard on across it.
  assert.equal(await count("across", [heard(0, 200, true), heard(10, 300, false), heard(200, 400, true)]), 2);
});

test("a play that spans a restart one room missed never takes the place of the two real plays", async (t) => {
  // A 200 second song, started over at each of these seconds.
  const startedOver = (...restarts) => (second) => {
    const from = [0, ...restarts].findLast((restart) => restart <= second);
    return second - from < 200 ? playing(song("A1", "First Song"), (second - from) * 1000) : { state: "stopped" };
  };
  for (const restart of [100, 180]) {
    const until = restart + 220;
    const alone = await watchTogether(t, startedOver(restart), [[0, until, 20, 0]], until);
    assert.equal(alone.plays, 2);
    // The second room reads too late after the restart to notice it.
    assert.equal((await watchTogether(t, startedOver(restart), [[0, until, 20, 7]], until)).plays, 1);
    for (const rooms of [[[0, until, 20, 0], [0, until, 20, 7]], [[0, until, 20, 7], [0, until, 20, 0]]]) {
      const together = await watchTogether(t, startedOver(restart), rooms, until);
      assert.deepEqual([together.plays, together.seconds], [2, alone.seconds], `started over at ${restart}`);
    }
  }
});

test("rooms that each missed a different restart keep every play one of them heard, in any order", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-music-app-restarts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const start = Date.UTC(2026, 10, 29, 12);
  const heard = (from, to, completed = false, missed = 0) => ({ song: song("A1", "First Song"), playlist: null, ended_at: start + to * 1000,
    first_observed_at: start + from * 1000, played_ms: Math.min(to - from - missed, 200) * 1000, skipped: false, completed });
  const orders = (plays) => plays.length < 2 ? [plays]
    : plays.flatMap((play, index) => orders(plays.toSpliced(index, 1)).map((rest) => [play, ...rest]));
  let stores = 0;
  const counts = async (plays) => {
    const seen = new Set();
    for (const order of orders(plays)) {
      const store = await openListeningHistoryStore({ databasePath: path.join(root, `${stores += 1}.sqlite`), boundaryRoot: root });
      for (const play of order) store.ingest(projectMusicAppPlays({ subjectId, plays: [play] }));
      // A summary kept from before a play was linked another way must not be served.
      const { effective_listening_events } = store.profileSummary({ subjectId }).coverage;
      assert.equal(effective_listening_events, store.subjectDataStatus({ subjectId }).effective_listening_events);
      seen.add(effective_listening_events);
      store.close();
    }
    return [...seen].sort();
  };
  assert.deepEqual(await counts([heard(0, 80), heard(100, 280), heard(7, 287)]), [2]);
  // One room missed the restart at 100, the other the one at 200. A missed restart hides at least 10 s of the music.
  assert.deepEqual(await counts([heard(0, 195, false, 10), heard(200, 400, true), heard(0, 98), heard(103, 400, true)]), [2]);
  // One room heard it all without a break. The other opened late, closed and opened again.
  assert.deepEqual(await counts([heard(0, 200, true), heard(3, 95), heard(115, 200, true)]), [1]);
  assert.deepEqual(await counts([heard(0, 200, true), heard(45, 95), heard(115, 160), heard(170, 200, true)]), [1]);
  // Both rooms then hear it again.
  assert.deepEqual(await counts([heard(0, 200, true), heard(3, 95), heard(115, 200, true), heard(201, 401, true)]), [2]);
  // Two plays of one listening can arrive in one write.
  const together = await openListeningHistoryStore({ databasePath: path.join(root, "together.sqlite"), boundaryRoot: root });
  together.ingest(projectMusicAppPlays({ subjectId, plays: [heard(0, 150), heard(5, 150), heard(5, 150)] }));
  assert.equal(together.subjectDataStatus({ subjectId }).effective_listening_events, 1);
  together.close();
  // The play across the restart also heard a minute and a half that neither of the others did, so it may be a third.
  assert.ok((await counts([heard(0, 80), heard(170, 280), heard(7, 287)])).every((plays) => plays >= 2));
});
