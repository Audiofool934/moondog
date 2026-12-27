import assert from "node:assert/strict";
import { test } from "node:test";
import { createSongRelay, relayRuns } from "../../src/core/song-relay.mjs";

const song = (title, local) => ({ title, local });
const runsOf = (...songs) => relayRuns(songs, (each) => each.local);
const settle = async () => { for (let step = 0; step < 8; step += 1) await new Promise((resolve) => { setImmediate(resolve); }); };

/** A clock and a service whose songs last a minute, so an hour of listening takes no time. */
function stage(runs, { missing = () => false } = {}) {
  const at = { now: 0, wake: null, reads: 0 };
  const service = { run: null, from: 0, state: "stopped", override: null };
  const played = [];
  const relay = createSongRelay({ runs, clock: () => at.now,
    setTimer: (fn, ms) => (at.wake = { fn, due: at.now + ms }), clearTimer: (timer) => { if (at.wake === timer) at.wake = null; },
    play: async (run) => {
      if (missing(run)) return false;
      played.push(run.songs.map((each) => each.title).join("+"));
      Object.assign(service, run.local ? { state: "stopped", run: null } : { state: "playing", run, from: at.now });
      return true;
    },
    read: async (run) => {
      at.reads += 1;
      if (service.override) return service.override();
      const passed = at.now - service.from;
      const place = Math.floor(passed / 60_000);
      if (service.state !== "playing" || place >= run.songs.length) return { state: "stopped", at: -1 };
      return { state: "playing", at: place, position_ms: passed % 60_000, duration_ms: 60_000 };
    } });
  const run = async (ms) => {
    const end = at.now + ms;
    await settle();
    while (at.wake && at.wake.due <= end) { const { fn, due } = at.wake; at.wake = null; at.now = due; fn(); await settle(); }
    at.now = end;
  };
  return { relay, service, played, run, at };
}

test("a list passes from the listener's files to the service and back, in order", async () => {
  const runs = runsOf(song("A", true), song("B", false), song("C", false), song("D", true));
  assert.deepEqual(runs.map((run) => [run.local, run.songs.length]), [[true, 1], [false, 2], [true, 1]]);
  const { relay, played, run, at } = stage(runs);
  assert.deepEqual(relay.ahead(), { local: true, left: 0, songs: [...runs[1].songs, ...runs[2].songs] });
  relay.localStopped("ended");
  await run(70_000);
  assert.deepEqual(played, ["B+C"]);
  assert.deepEqual([relay.ahead().left, relay.ahead().songs.map((each) => each.title)], [0, ["D"]], "the second song is reached");
  await run(55_000);
  assert.deepEqual(played, ["B+C", "D"]);
  assert.ok(at.reads < 10, `${at.reads} reads for two minutes of a service`);
  relay.localStopped("ended");
  await settle();
  assert.equal(relay.active, false, "the end of the last run ends the list");
});

test("a service that goes on to a song of its own at the end hands over; one put on in the middle is the listener's", async () => {
  const autoplay = stage(runsOf(song("B", false), song("D", true)));
  autoplay.service.state = "playing";
  await autoplay.run(10_000);
  autoplay.service.override = () => (autoplay.at.now < 60_000 ? { state: "playing", at: 0, position_ms: autoplay.at.now, duration_ms: 60_000 }
    : { state: "playing", at: -1, position_ms: 300, duration_ms: 200_000 });
  await autoplay.run(60_000);
  assert.deepEqual(autoplay.played, ["D"]);

  const chosen = stage(runsOf(song("B", false), song("C", false), song("D", true)));
  chosen.service.state = "playing";
  await chosen.run(5_000);
  chosen.service.override = () => ({ state: "playing", at: -1, position_ms: 300, duration_ms: 200_000 });
  await chosen.run(120_000);
  assert.deepEqual([chosen.played, chosen.relay.active], [[], false]);
});

test("a pause holds the list, and it goes on after the song is resumed", async () => {
  const { relay, service, played, run, at } = stage(runsOf(song("B", false), song("D", true)));
  service.state = "playing";
  await run(20_000);
  service.override = () => ({ state: "paused", at: 0, position_ms: 20_000, duration_ms: 60_000 });
  await run(300_000);
  assert.deepEqual([played, relay.active], [[], true]);
  service.override = null;
  service.from = at.now - 20_000;
  await run(75_000);
  assert.deepEqual(played, ["D"]);
});

test("Stop ends the list, a skip past a service's last song goes on, and a run with nothing to play is passed over", async () => {
  const stopped = stage(runsOf(song("A", true), song("B", false)));
  stopped.relay.localStopped(undefined);
  await stopped.run(100_000);
  assert.deepEqual([stopped.played, stopped.relay.active], [[], false]);

  const skipped = stage(runsOf(song("B", false), song("C", false), song("D", true)));
  skipped.service.state = "playing";
  Object.assign(skipped.service, { from: 0 });
  await skipped.run(10_000);
  assert.equal(await skipped.relay.skip(), false, "the service has another song");
  await skipped.run(60_000);
  assert.equal(await skipped.relay.skip(), true);
  assert.deepEqual(skipped.played, ["D"]);

  const gap = stage(runsOf(song("A", true), song("B", false), song("D", true)), { missing: (run) => !run.local });
  gap.relay.localStopped("ended");
  await settle();
  assert.deepEqual([gap.played, gap.relay.active], [["D"], true]);
});

test("a service that cannot be read is asked again, less and less often, and then let go", async () => {
  const { relay, service, run, at } = stage(runsOf(song("B", false), song("D", true)));
  service.override = () => { throw new Error("offline"); };
  await run(600_000);
  assert.deepEqual([relay.active, at.reads], [false, 4]);
});

test("a service that shuffles its songs has each of them heard before the list goes on", async () => {
  const order = (runs, places, skips = []) => {
    const each = stage(runs);
    each.service.state = "playing";
    each.service.override = () => {
      const place = Math.floor(each.at.now / 60_000);
      if (place >= places.length) return { state: "paused", shuffled: true, at: places[0], position_ms: 0, duration_ms: 60_000 };
      return { state: "playing", shuffled: true, at: skips.includes(place) ? places[place + 1] : places[place], position_ms: each.at.now % 60_000, duration_ms: 60_000 };
    };
    return each;
  };
  const runs = () => runsOf(song("S1", false), song("S2", false), song("S3", false), song("S4", false), song("Own", true));
  const shuffled = order(runs(), [0, 3, 1, 2]);
  await shuffled.run(100_000);
  assert.deepEqual([shuffled.played, shuffled.relay.ahead().left], [[], 2], "the list's last song is not the end");
  assert.equal(await shuffled.relay.skip(), false);
  await shuffled.run(135_000);
  assert.deepEqual(shuffled.played, []);
  await shuffled.run(10_000);
  assert.deepEqual(shuffled.played, ["Own"]);

  const unseen = order(runs(), [0, 3, 1, 2], [1]);
  await unseen.run(245_000);
  assert.deepEqual(unseen.played, ["Own"], "a song never seen does not hold the list");
});

test("a player that answers at once, or fails at once, does not break the list", async () => {
  for (const play of [() => false, () => { throw new Error("closed"); }]) {
    const relay = createSongRelay({ runs: runsOf(song("A", true), song("B", false)), read: async () => null, play });
    relay.localStopped("ended");
    await settle();
    assert.equal(relay.active, false);
  }
});

test("a service set to repeat its songs hands over at the end all the same, and one set to repeat a song goes on with it", async () => {
  const again = (repeats) => {
    const each = stage(runsOf(song("B", false), song("D", true)));
    each.service.state = "playing";
    each.service.override = () => ({ state: "playing", at: 0, repeats: repeats(), position_ms: each.at.now % 60_000, duration_ms: 60_000 });
    return each;
  };
  const list = again(() => false);
  await list.run(59_000);
  assert.deepEqual(list.played, []);
  await list.run(3_000);
  assert.deepEqual(list.played, ["D"]);

  let one = true;
  const single = again(() => one);
  await single.run(200_000);
  assert.deepEqual([single.played, single.relay.active], [[], true]);
  one = false;
  await single.run(42_000);
  assert.deepEqual(single.played, ["D"]);
});

test("a jump near the end of a service's last song still hands over, and a song paused and put back to its start waits", async () => {
  // Jumped from 20 s to 46 s, so the song ends at 34 s, where the service waits at its start.
  const jumped = (told) => {
    const each = stage(runsOf(song("B", false), song("D", true)));
    each.service.state = "playing";
    each.service.override = () => {
      const { now } = each.at;
      if (now < 20_000) return { state: "playing", at: 0, position_ms: now, duration_ms: 60_000 };
      return now < 34_000 ? { state: "playing", at: 0, position_ms: now + 26_000, duration_ms: 60_000 } : { state: "paused", at: 0, position_ms: 0, duration_ms: 60_000 };
    };
    each.start = async () => { await each.run(20_000); if (told) each.relay.lookSoon(); };
    return each;
  };
  const here = jumped(true);
  await here.start();
  await here.run(13_500);
  assert.deepEqual(here.played, []);
  await here.run(1_500);
  assert.deepEqual(here.played, ["D"], "at once, when the jump was made in Moondog");
  const elsewhere = jumped(false);
  await elsewhere.start();
  await elsewhere.run(30_000);
  assert.deepEqual(elsewhere.played, ["D"], "soon, when it was made in the service's own app");

  const put = stage(runsOf(song("B", false), song("D", true)));
  put.service.state = "playing";
  let position = null;
  put.service.override = () => ({ state: position === null ? "playing" : "paused", at: 0, position_ms: position ?? put.at.now, duration_ms: 60_000 });
  await put.run(20_000);
  position = 20_000;
  put.relay.lookSoon();
  await put.run(2_000);
  position = 0;
  put.relay.lookSoon();
  await put.run(300_000);
  assert.deepEqual([put.played, put.relay.active], [[], true]);
});
