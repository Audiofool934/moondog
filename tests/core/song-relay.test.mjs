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
    each.start = async () => { await each.run(20_000); if (told) each.relay.did("seek", { position_ms: 46_000 }); };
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
  await put.run(16_000);
  position = 0;
  await put.run(300_000);
  assert.deepEqual([put.played, put.relay.active], [[], true]);
});

test("what the listener does here is known before the service says so", async () => {
  // The service answers with what was so a second ago.
  const late = (repeats = false) => {
    const each = stage(runsOf(song("B", false), song("D", true)));
    each.service.state = "playing";
    const states = [{ at: -1e9, from: 0, playing: true }];
    const state = (now) => {
      const { from, playing, position } = states.findLast((one) => one.at <= now);
      const passed = playing ? now - from : position;
      if (passed < 60_000) return { state: playing ? "playing" : "paused", at: 0, position_ms: passed, duration_ms: 60_000 };
      return repeats ? { state: "playing", at: 0, position_ms: passed - 60_000, duration_ms: 60_000 } : { state: "paused", at: 0, position_ms: 0, duration_ms: 60_000 };
    };
    each.service.override = () => state(each.at.now - 1_000);
    each.seek = (to) => {
      const { playing } = states.at(-1);
      states.push({ at: each.at.now, playing, from: each.at.now - to, position: to });
      each.relay.did("seek", { position_ms: to });
    };
    each.pause = () => { states.push({ at: each.at.now, playing: false, position: each.at.now - states.at(-1).from }); each.relay.did("pause"); };
    each.resume = () => { states.push({ at: each.at.now, playing: true, from: each.at.now - states.at(-1).position }); each.relay.did("resume"); };
    return each;
  };
  for (const repeats of [false, true]) {
    for (const left of [14_000, 5_000, 1_500, 300]) {
      const each = late(repeats);
      await each.run(20_000);
      each.seek(60_000 - left);
      await each.run(left - 100);
      assert.deepEqual(each.played, []);
      await each.run(4_000);
      assert.deepEqual(each.played, ["D"], `${left} ms before the end, repeat ${repeats ? "on" : "off"}`);
    }
  }
  for (const gap of [0, 500, 3_000, 12_000]) {
    const each = late();
    await each.run(20_000);
    each.pause();
    await each.run(gap);
    each.seek(0);
    await each.run(60_000);
    assert.deepEqual([each.played, each.relay.active], [[], true], `put back ${gap} ms after the pause`);
    each.resume();
    await each.run(64_000);
    assert.deepEqual(each.played, ["D"], "and it goes on once resumed");
  }
  const end = late();
  await end.run(58_500);
  end.pause();
  await end.run(5_000);
  end.resume();
  await end.run(4_000);
  assert.deepEqual(end.played, ["D"], "paused and resumed just before the end");
});

test("a skip in the first seconds of a service's last song goes on, however the song was reached", async () => {
  const one = stage(runsOf(song("A", true), song("B", false), song("D", true)));
  one.relay.localStopped("ended");
  await one.run(500);
  assert.equal(one.at.reads, 0, "before the service was ever read");
  const presses = [one.relay.skip(), one.relay.skip()];
  assert.deepEqual(await Promise.all(presses), [true, true], "the second press does not reach the service either");
  await one.run(200);
  assert.deepEqual([await one.relay.skip(), one.relay.passing], [true, true], "nor does one just after it");
  assert.deepEqual(one.played, ["B", "D"]);
  await one.run(5_000);
  assert.deepEqual([await one.relay.skip(), one.relay.passing], [false, false]);

  const start = async () => {
    const each = stage(runsOf(song("A", true), song("B", false), song("C", false), song("D", true)));
    each.relay.localStopped("ended");
    await each.run(500);
    return each;
  };
  const itself = await start();
  await itself.run(60_500);
  assert.equal(await itself.relay.skip(), true, "it came up by itself a second ago");
  assert.deepEqual(itself.played, ["B+C", "D"]);

  const pressed = await start();
  assert.equal(await pressed.relay.skip(), false, "the service has C after B");
  pressed.service.from = pressed.at.now - 60_000;
  pressed.relay.did("next");
  await pressed.run(200);
  assert.equal(await pressed.relay.skip(), true, "pressed twice in a row");
  assert.deepEqual(pressed.played, ["B+C", "D"]);

  const back = await start();
  await back.run(62_000);
  back.service.from = back.at.now;
  back.relay.did("previous");
  assert.equal(await back.relay.skip(), false, "it went back to B");
  assert.deepEqual(back.played, ["B+C"]);
});

test("a song is not ended by the clock of the one before it", async () => {
  // While the player loads C it gives B's position and length, or none.
  for (const loading of [{ state: "playing", position_ms: 59_500, duration_ms: 60_000 }, { state: "playing", position_ms: 0, duration_ms: 0 }, { state: "paused", position_ms: 59_500, duration_ms: 60_000 }]) {
    for (const alone of [true, false]) {
      const each = stage(alone ? runsOf(song("C", false), song("D", true)) : runsOf(song("B", false), song("C", false), song("D", true)));
      const from = alone ? 2_800 : 61_800;
      const at = alone ? 0 : 1;
      each.service.override = () => {
        const { now } = each.at;
        if (now < from - 1_000) return alone ? { state: "stopped", at: -1 } : { state: "playing", at: 0, position_ms: Math.min(now, 60_000), duration_ms: 60_000 };
        if (now < from + 400) return { at, ...loading };
        const passed = now - from - 400;
        return passed < 60_000 ? { state: "playing", at, position_ms: passed, duration_ms: 60_000 } : { state: "stopped", at: -1 };
      };
      await each.run(from + 55_000);
      assert.deepEqual([each.played, each.relay.active], [[], true], `${loading.state} ${loading.position_ms} alone ${alone}`);
      await each.run(10_000);
      assert.deepEqual(each.played, ["D"]);
    }
  }
});

test("a service with nothing on between two of its songs keeps the list, and Stop ends it", async () => {
  const each = stage(runsOf(song("B", false), song("C", false), song("D", true)));
  each.service.override = () => {
    const { now } = each.at;
    if (now < 60_000) return { state: "playing", at: 0, position_ms: now, duration_ms: 60_000 };
    if (now < 65_000) return { state: "stopped", at: -1 };
    return now < 125_000 ? { state: "playing", at: 1, position_ms: now - 65_000, duration_ms: 60_000 } : { state: "stopped", at: -1 };
  };
  await each.run(120_000);
  assert.deepEqual([each.played, each.relay.active, each.relay.ahead()?.left], [[], true, 0]);
  await each.run(10_000);
  assert.deepEqual(each.played, ["D"]);

  const stopped = stage(runsOf(song("B", false), song("D", true)));
  stopped.service.state = "playing";
  await stopped.run(58_000);
  stopped.relay.did("stop");
  await stopped.run(60_000);
  assert.deepEqual([stopped.played, stopped.relay.active], [[], false], "also just before the song's end");
});

test("an answer dropped for a press does not leave the service unwatched, and a song being found is known", async () => {
  let answer = null;
  const timers = [];
  let now = 0;
  const played = [];
  let found = null;
  const relay = createSongRelay({ runs: runsOf(song("B", false), song("D", true), song("E", false)), clock: () => now,
    setTimer: (fn) => { const timer = { fn }; timers.push(timer); return timer; }, clearTimer: (timer) => { if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1); },
    read: () => new Promise((resolve) => { answer = resolve; }),
    play: (run) => { played.push(run.songs[0].title); return run.local ? true : new Promise((resolve) => { found = resolve; }); } });
  const wake = async () => { timers.shift().fn(); await settle(); };
  await wake();
  now = 3_000;
  relay.did("seek", { position_ms: 1_000 });
  await wake();
  assert.equal(timers.length, 0, "the look after the seek waits for the first answer");
  answer({ state: "playing", at: 0, position_ms: 3_000, duration_ms: 60_000 });
  await settle();
  assert.equal(timers.length, 1);

  assert.equal(await relay.skip(), true);
  assert.equal(relay.starting, null);
  relay.localStopped("ended");
  await settle();
  assert.equal(relay.starting?.title, "E");
  assert.equal(await relay.skip(), true, "the next song is on its way");
  found(true);
  await settle();
  assert.deepEqual([relay.starting, played], [null, ["D", "E"]]);
  relay.cancel();
});

test("a service that gives up on its songs by itself hands over at once", async () => {
  const each = stage(runsOf(song("A", true), song("B", false), song("D", true)));
  each.relay.localStopped("ended");
  each.service.override = () => ({ state: "stopped", at: -1, lost: true });
  await each.run(4_000);
  assert.deepEqual([each.played, each.relay.active], [["B", "D"], true]);

  const told = stage(runsOf(song("B", false), song("D", true)));
  told.relay.gaveUp();
  await settle();
  assert.deepEqual([told.played, told.at.reads], [["D"], 0], "at once, without waiting for the next look");
  told.relay.gaveUp();
  await settle();
  assert.equal(told.relay.active, true, "an own file is not the service's to give up");
});
