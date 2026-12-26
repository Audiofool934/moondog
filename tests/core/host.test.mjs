import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { signalWithin, watchForWake, within } from "../../src/core/host.mjs";

const host = new URL("../../src/core/host.mjs", import.meta.url).href;

test("a running process follows the computer to another time zone, and keeps one the listener set", { skip: process.platform === "win32" }, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "moondog-zone-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // In a process of its own, since a zone belongs to the whole process.
  const hours = (name, TZ) => {
    const { TZ: _own, ...environment } = process.env;
    const { stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { rmSync, symlinkSync } from "node:fs";
      import { setTimeout as wait } from "node:timers/promises";
      import { followTimeZone } from ${JSON.stringify(host)};
      const link = ${JSON.stringify(path.join(directory, name))};
      const move = (zone) => { rmSync(link, { force: true }); symlinkSync("/var/db/timezone/zoneinfo/" + zone, link); };
      const hour = () => new Date(Date.UTC(2026, 0, 1, 12)).getHours();
      const before = hour();
      move("Etc/UTC");
      const stop = followTimeZone({ link, every: 20 });
      await wait(100);
      const seen = [hour() === before];
      for (const zone of ["Asia/Tokyo", "America/New_York"]) { move(zone); await wait(200); seen.push(hour()); }
      stop();
      move("Asia/Tokyo");
      await wait(100);
      console.log(JSON.stringify([...seen, hour()]));`], { env: { ...environment, ...(TZ ? { TZ } : {}) }, encoding: "utf8" });
    assert.equal(stderr, "");
    return JSON.parse(stdout);
  };
  assert.deepEqual(hours("followed"), [true, 21, 7, 7]);
  assert.deepEqual(hours("set", "Europe/Berlin"), [true, 13, 13, 13]);
});

test("a clock that was set back makes no wait longer", () => {
  assert.equal(within(1_000, 500, 1_400), true);
  assert.equal(within(1_000, 500, 1_500), false);
  assert.equal(within(1_000, 500, 999), false);
});

test("a clock that moves on without its timers means the computer slept", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 0 });
  let woke = 0;
  const stop = watchForWake(() => { woke += 1; });
  t.mock.timers.tick(5_000);
  t.mock.timers.setTime(5_000);
  assert.equal(woke, 0);
  const now = Date.now;
  t.mock.method(Date, "now", () => now() + 600_000);
  t.mock.timers.tick(5_000);
  assert.equal(woke, 1);
  t.mock.timers.tick(5_000);
  assert.equal(woke, 1, "one sleep is one wake");
  stop();
});

test("a signal with a time limit aborts late or with another, and is freed when nobody listened", async () => {
  const short = signalWithin(5);
  await delay(50);
  assert.throws(() => short.throwIfAborted(), { name: "TimeoutError" });
  const stop = new AbortController();
  const signal = signalWithin(60_000, undefined, stop.signal);
  stop.abort(new Error("Stopped."));
  assert.throws(() => signal.throwIfAborted(), /Stopped/u);

  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc");
  const made = Array.from({ length: 20 }, () => {
    const other = new AbortController();
    const unheard = new WeakRef(signalWithin(60_000, other.signal));
    other.abort();
    return unheard;
  });
  for (let round = 0; round < 10 && made.some((ref) => ref.deref()); round += 1) { await delay(10); collect(); }
  assert.equal(made.filter((ref) => ref.deref()).length, 0);
});
