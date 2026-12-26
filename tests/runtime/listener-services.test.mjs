import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { projectMusicAppPlays } from "../../src/integrations/apple-music/music-app-listening.mjs";
import { projectLocalPlays } from "../../src/integrations/local-music/local-listening.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { loadDomainServices, recordRoomPlays, swapDomainServices } from "../../src/runtime/listener-services.mjs";

// Domain services that only a taste build uses, with one fictional row to read.
function services(name, log) {
  const make = (label) => ({ getProfileBuildContext: () => ({ input: { evidence: new Map([["row", {}]]), input_digest: name }, store: { current: () => null } }),
    fork: () => make(`${label} fork`), close: () => log.push(`${label} closed`) });
  return make(name);
}

test("an import leaves the old store open for a taste build in another client, and closes it when the build ends", async () => {
  const log = [];
  const first = services("old", log);
  const main = new MoondogApplication({ domainServices: first });
  const other = new MoondogApplication({ domainServices: first.fork(), ownsServices: false });
  for (const application of [main, other]) application.profileBuildReady = () => true;
  const connecting = Promise.withResolvers();
  const build = other.buildListenerProfile({ runtimeFactory: () => connecting.promise });
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  const retired = new Set();
  swapDomainServices([main, other], { domainServices: services("new", log) }, retired);
  assert.equal(main.getProfileBuildContext().input.input_digest, "new");
  assert.deepEqual([log, retired.size, other.buildingProfile], [[], 1, true]);
  connecting.resolve({ publicStatus: () => ({ state: "not_configured" }) });
  await assert.rejects(build, { code: "profile_model_required" });
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual([log, retired.size], [["old fork closed", "old closed"], 0]);
  // With no build under way it closes at once.
  swapDomainServices([main, other], { domainServices: null, domainServicesError: null }, retired);
  assert.deepEqual(log.slice(2), ["new fork closed", "new closed"]);
});

test("the first song heard from the listener's own files begins a history; a skip and the Music app's plays do not", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-first-history-"));
  const before = process.env.MOONDOG_STATE_HOME;
  process.env.MOONDOG_STATE_HOME = root;
  t.after(async () => {
    if (before === undefined) delete process.env.MOONDOG_STATE_HOME; else process.env.MOONDOG_STATE_HOME = before;
    await rm(root, { recursive: true, force: true });
  });
  const at = Date.UTC(2026, 10, 29, 12);
  const play = (skipped, minute) => ({ song: { id: "a", title: "Midnight Lines", artists: ["Mara Vale"], album: null, duration_ms: 60_000 }, playlist: null,
    first_observed_at: at + minute * 60_000, ended_at: at + (minute + 1) * 60_000, played_ms: skipped ? 5000 : 60_000, skipped, completed: !skipped });
  assert.equal(await recordRoomPlays([play(false, 0)], projectMusicAppPlays), null);
  assert.equal(await recordRoomPlays([play(true, 1)], projectLocalPlays, { starts: true }), null);
  assert.equal((await loadDomainServices()).domainServices, null);
  assert.equal((await recordRoomPlays([play(false, 2)], projectLocalPlays, { starts: true })).inserted_events, 1);
  const { domainServices } = await loadDomainServices();
  assert.ok(domainServices, "the conversation can open it");
  domainServices.close();
  assert.equal((await recordRoomPlays([play(false, 3)], projectMusicAppPlays)).inserted_events, 1, "once there is a history, the Music app's plays join it");
});
