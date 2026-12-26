import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createPlayerNow } from "../../src/core/listening-now.mjs";
import { createLocalListening, projectLocalPlays } from "../../src/integrations/local-music/local-listening.mjs";
import { openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";

const start = Date.UTC(2026, 10, 29, 12);
const file = (id, title) => ({ local: true, id, title, artist_credit: "Mara Vale" });

function room() {
  const player = createPlayerNow();
  const listeners = new Set();
  const plays = [];
  let clock = start;
  const listening = createLocalListening({ now: () => clock, record: (play) => plays.push(play),
    player: { nowPlaying: () => player.read(), subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } },
    describe: (id) => (id === "gone" ? null : { id, title: `Song ${id}`, artists: ["Mara Vale", "Ilse Brandt"], album: "Harbour", duration_ms: 60_000 }) });
  const at = (seconds, event) => { clock = start + seconds * 1000; player.observe(event); for (const listener of listeners) listener(event); };
  return { at, plays, listening, close: (seconds) => { clock = start + seconds * 1000; listening.stop(); } };
}
const heard = (plays) => plays.map((play) => [play.song.id, play.played_ms, play.skipped, play.completed]);

test("files heard in Moondog's player are plays or skips by the time they sounded", () => {
  const { at, plays, close } = room();
  at(0, { type: "queue", tracks: [file("a", "A"), file("b", "B"), { title: "Streamed", artist_credit: "Jon Oak" }, file("gone", "G"), file("c", "C")] });
  at(0, { type: "loading", position: 1 }); at(1, { type: "playing", position: 1 });
  at(21, { type: "paused", position: 1 }); at(600, { type: "playing", position: 1 }); at(610, { type: "loading", position: 1 }); at(612, { type: "playing", position: 1 });
  at(642, { type: "loading", position: 2 }); at(642, { type: "playing", position: 2 });
  at(652, { type: "loading", position: 3 }); at(653, { type: "playing", position: 3 });
  at(700, { type: "playing", position: 4 });
  at(750, { type: "playing", position: 5 });
  close(790);
  assert.deepEqual(heard(plays), [["a", 60_000, false, true], ["b", 10_000, true, false], ["c", 40_000, false, false]]);
  assert.equal(plays[0].first_observed_at, start + 1000);
  assert.equal(plays[0].ended_at, start + 642_000);
});

test("stopping keeps the play, and a pause before it is not part of it", () => {
  const { at, plays } = room();
  at(0, { type: "queue", tracks: [file("a", "A")] });
  at(0, { type: "playing", position: 1 }); at(35, { type: "paused", position: 1 }); at(900, { type: "stopped" });
  assert.deepEqual([heard(plays), plays[0].ended_at], [[["a", 35_000, false, false]], start + 35_000]);
});

test("a play of a file is stored in the listening history once, with its artists", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-local-listening-"));
  const store = await openListeningHistoryStore({ databasePath: path.join(root, "history.sqlite") });
  context.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const { at, plays } = room();
  at(0, { type: "queue", tracks: [file("a", "A")] });
  at(0, { type: "playing", position: 1 }); at(45, { type: "stopped" });
  const bundle = projectLocalPlays({ subjectId: "11111111-1111-4111-8111-111111111111", plays });
  assert.deepEqual(bundle.track_refs[0].artist_credits.map((credit) => credit.name), ["Mara Vale", "Ilse Brandt"]);
  assert.deepEqual([bundle.listening_events[0].event_type, bundle.listening_events[0].extensions["local.skipped"]], ["play_observed", false]);
  assert.equal(store.ingest(bundle).inserted_events, 1);
  assert.equal(store.ingest(bundle).inserted_events, 0);
});
