import assert from "node:assert/strict";
import { hostname } from "node:os";
import test from "node:test";
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createSpotifyWebApiClient } from "../../src/integrations/spotify/web-api-client.mjs";
import { createSpotifyService } from "../../src/integrations/spotify/service.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";
import { runSpotifyCommand } from "../../src/surfaces/cli/spotify-command.mjs";

const device = (id = "mac", active = true) => ({ id, name: id === "mac" ? "Fictional Mac" : `Fictional ${id}`, type: "Computer", is_active: active, is_restricted: false });
const song = { id: "rose", uri: "spotify:track:rose", name: "玫瑰少年", type: "track", artists: [{ name: "JOLIN" }] };
const source = { uris: [song.uri], positionMs: 123 };
const tool = (name, args = {}) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const say = (text = "已播放。") => fauxAssistantMessage([fauxText(text)]);
function fixture(t, options = {}) {
  const state = { devices: [device()], playback: { is_playing: false, device: device(), item: song },
    playStatuses: [], transferStatus: 204, autoActivate: true, reads: [], writes: [], sleeps: 0, ...options };
  const client = createSpotifyWebApiClient({ tokenProvider: options.tokenProvider ?? (async () => "FICTIONAL"), writeTimeoutMs: 30,
    fetchImpl: async (url, init) => {
      const parsed = new URL(url), route = parsed.pathname;
      if (init.method === "GET") {
        state.reads.push(route);
        const override = await state.onRead?.(route, init.signal);
        if (override) return override;
        if (route === "/v1/me/player/devices") return Response.json({ devices: state.devices });
        if (route === "/v1/me/player") return state.playback === null ? new Response(null, { status: 204 }) : Response.json(state.playback);
        if (route === "/v1/search") return Response.json({ tracks: { items: [song] } });
        if (route === "/v1/me/player/queue") return Response.json({ currently_playing: null, queue: [] });
        throw new Error(`Unexpected fictional read: ${route}`);
      }
      const write = { route, device: parsed.searchParams.get("device_id"), body: JSON.parse(init.body ?? "null") };
      state.writes.push(write);
      await state.onWrite?.(write);
      const status = route === "/v1/me/player" ? state.transferStatus : state.playStatuses.shift() ?? 204;
      if (status === "network") throw new Error("Fictional network loss");
      if (status === "timeout") return new Promise(() => {});
      if (route === "/v1/me/player" && status === 204 && state.autoActivate) {
        state.devices = state.devices.map(entry => ({ ...entry, is_active: entry.id === write.body.device_ids[0] }));
        if (state.playback) state.playback.device = state.devices.find(entry => entry.is_active);
      }
      return status === 204 ? new Response(null, { status }) : Response.json({ error: { status, reason: state.reason ?? "NO_ACTIVE_DEVICE" } }, { status });
    } });
  const service = createSpotifyService({ client, playbackReadinessTimeoutMs: options.timeout ?? 1000,
    playbackReadinessSleep: async () => { state.sleeps++; await state.onSleep?.(); } });
  const app = new MoondogApplication({ importsRoot: "/tmp/fictional-cold-start-no-imports",
    spotifyConnection: { service, ready: () => true, missingScopes: () => [], publicStatus: () => ({ provider: "spotify", state: "ready" }) } });
  t.after(() => app.close());
  const faux = fauxProvider(), models = createModels(); models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const prompt = async (text, responses) => { faux.setResponses(responses); return runtime.prompt(text); };
  return { state, service, app, runtime, prompt };
}
const playTrace = (extra = [], deviceName) => [tool("moondog_spotify_search", { query: "玫瑰少年 JOLIN" }), context => {
  const result = JSON.parse(context.messages.filter(message => message.toolName === "moondog_spotify_search" && message.role === "toolResult").at(-1).content[0].text);
  return tool("moondog_spotify_player_control", { action: "resume", item_ref_id: result.items[0].item_ref_id, ...(deviceName ? { device_name: deviceName } : {}) });
}, ...extra, say("错误的模型声明：任何操作都没发生")];

test("an accepted Spotify start always quiets Moondog's own audio, and pauses the Music app only on this Mac", async t => {
  const mac = { ...device(), name: hostname().replace(/\.local$/iu, "") };
  const phone = { ...device("phone"), type: "Smartphone" };
  // A Mac whose computer name differs from its host name, as with a CJK computer name.
  const renamedMac = { ...device(), name: "小狗的 Mac mini" };
  const observed = [];
  const expectedEvents = [];
  for (const [target, status, expected] of [[null, 204, []], [mac, 403, ["play"]], [phone, 204, ["play", "quiet"]],
    [renamedMac, 204, ["play", "quiet"]], [mac, 204, ["play", "quiet", "pause music app"]]]) {
    const events = [];
    const f = fixture(t, { devices: target ? [target] : [], playback: target ? { is_playing: false, device: target, item: song } : null,
      playStatuses: [status], onWrite: write => { if (write.route.endsWith("/play")) events.push("play"); } });
    f.app.musicPreviewPlayer = { stop() { events.push("quiet"); } };
    f.app.musicApp = { nowPlaying: async () => ({ state: "playing" }), pause: async () => { events.push("pause music app"); } };
    await f.prompt("Play 玫瑰少年 by JOLIN on Spotify.", playTrace());
    observed.push(events);
    expectedEvents.push(expected);
  }
  assert.deepEqual(observed, expectedEvents);
});

test("a terminal transfer preserves a paused session and hands off an ongoing song on this Mac", async t => {
  const mac = { ...device("mac", false), name: hostname().replace(/\.local$/iu, "") };
  const phone = { ...device("phone"), type: "Smartphone" };
  for (const [wasPlaying, transferStatus, expected] of [
    [false, 204, ["transfer"]], [false, 403, ["transfer"]],
    [true, 204, ["transfer", "quiet"]], [true, 403, ["transfer", "play", "quiet"]],
  ]) {
    const events = [];
    const f = fixture(t, { devices: [mac, phone], playback: { is_playing: wasPlaying, device: phone, item: song },
      transferStatus, onWrite: write => events.push(write.route === "/v1/me/player" ? "transfer" : write.route.split("/").at(-1)) });
    f.app.musicPreviewPlayer = { stop() { events.push("quiet"); } };
    const move = runSpotifyCommand({ args: ["transfer", mac.id], spotify: { service: f.service }, stdout: { write() {} },
      onPlaybackStarted: f.app.spotifyPlaybackStarted });
    // A refused move of a paused session starts nothing there, and tells the agent to stop trying.
    if (!wasPlaying && transferStatus === 403) await assert.rejects(move, { code: "spotify_device_refused" });
    else await move;
    assert.deepEqual(events, expected);
  }
});

test("selected Spotify transport pins Next and Pause to the device playing the current item", async t => {
  const { app, state } = fixture(t, { playback: { is_playing: true, device: device("phone"), item: song } });
  assert.deepEqual(await app.controlSelectedPlayback("skip"), { service: "spotify", state: "skipped" });
  assert.deepEqual(await app.controlSelectedPlayback("stop"), { service: "spotify", state: "paused" });
  assert.deepEqual(state.reads, ["/v1/me/player", "/v1/me/player"]);
  assert.deepEqual(state.writes, [
    { route: "/v1/me/player/next", device: "phone", body: null },
    { route: "/v1/me/player/pause", device: "phone", body: null },
  ]);
  state.playStatuses.push(500);
  assert.deepEqual(await app.controlSelectedPlayback("skip"), { service: "spotify", state: "unavailable" });
  assert.equal(state.writes.length, 3);
});

test("selected Spotify transport leaves idle, restricted and unconfirmed playback alone", async t => {
  const { app, state } = fixture(t);
  const playing = { is_playing: true, device: device(), item: song };
  for (const [playback, expected] of [
    [null, "idle"], [{ ...playing, is_playing: false }, "idle"],
    [{ ...playing, is_playing: null }, "unavailable"], [{ ...playing, item: null }, "unavailable"],
    [{ ...playing, device: device("offline", false) }, "unavailable"],
    [{ ...playing, device: { ...device(), id: null } }, "unavailable"],
    [{ ...playing, device: { ...device(), is_restricted: true } }, "unavailable"],
    [{ ...playing, device: { ...device(), is_restricted: null } }, "unavailable"],
    [{ ...playing, actions: { disallows: { skipping_next: true, pausing: true } } }, "unavailable"],
  ]) {
    state.playback = playback;
    for (const command of ["skip", "stop"]) {
      assert.deepEqual(await app.controlSelectedPlayback(command), { service: "spotify", state: expected });
    }
  }
  assert.deepEqual(state.writes, []);
  assert.ok(state.reads.every(route => route === "/v1/me/player"));
});

test("a Spotify transport read cannot write after switching the selected service or closing the room", async t => {
  const { app, state } = fixture(t, { playback: { is_playing: true, device: device(), item: song } });
  state.onRead = () => { app.playbackSelection.set("apple_music"); };
  assert.deepEqual(await app.controlSelectedPlayback("skip"), { service: "spotify", state: "unavailable" });
  assert.deepEqual(await app.controlSelectedPlayback("stop"), { service: "apple_music", state: "unavailable" });
  app.musicPreviewPlayer = { nowPlaying: () => null, stop: () => assert.fail("the terminal already tried its local player") };
  assert.deepEqual(await app.controlSelectedPlayback("stop"), { service: "apple_music", state: "idle" });
  app.playbackSelection.set("spotify");
  const room = new AbortController();
  state.onRead = () => room.abort();
  assert.deepEqual(await app.controlSelectedPlayback("stop", { signal: room.signal }), { service: "spotify", state: "unavailable" });
  assert.deepEqual(state.reads, ["/v1/me/player", "/v1/me/player"]);
  assert.deepEqual(state.writes, []);
});

for (const playing of [false, true]) test(`active device plays exact song once, without transfer; playing=${playing}`, async t => {
  const f = fixture(t); f.state.playback.is_playing = playing;
  const receipt = await f.service.resume(source);
  assert.equal(receipt.state, "accepted");
  assert.deepEqual(f.state.writes, [{ route: "/v1/me/player/play", device: "mac", body: { uris: source.uris, position_ms: 123 } }]);
});

test("paused inactive device transfers once preserving pause, waits for readiness, then plays", async t => {
  const f = fixture(t, { devices: [device("mac", false)], playback: { is_playing: false, device: device("mac", false) }, autoActivate: false });
  f.state.onSleep = () => { if (f.state.sleeps === 2) { f.state.devices[0].is_active = true; f.state.playback.device.is_active = true; } };
  const receipt = await f.service.resume(source);
  assert.equal(f.state.sleeps, 2);
  assert.deepEqual(f.state.writes.map(write => write.route), ["/v1/me/player", "/v1/me/player/play"]);
  assert.deepEqual(f.state.writes[0].body, { device_ids: ["mac"], play: false });
  assert.deepEqual(f.state.writes[1].body, { uris: source.uris, position_ms: 123 });
  assert.equal(receipt.preparation_effects[0].action, "playback.transfer");
});

test("fresh startup with a sole inactive device and no playback state targets exact play without warming old content", async t => {
  const f = fixture(t, { devices: [device("mac", false)], playback: null });
  await f.service.resume(source);
  assert.equal(f.state.writes.length, 1);
  assert.equal(f.state.writes[0].device, "mac");
  assert.equal(f.state.writes[0].route, "/v1/me/player/play");
});

test("only definite 404 NO_ACTIVE_DEVICE permits one same-device, identical-payload recovery", async t => {
  const f = fixture(t, { playStatuses: [404, 204] });
  const receipt = await f.service.resume(source);
  assert.equal(receipt.recovered_no_active_device, true);
  assert.equal(f.state.writes.length, 2);
  assert.deepEqual(f.state.writes[0], f.state.writes[1]);
  assert.equal(f.state.sleeps, 1);
});

for (const [status, reason, count] of [[404, "UNKNOWN", 1], [403, "NO_ACTIVE_DEVICE", 1], [500, "NO_ACTIVE_DEVICE", 1], ["network", null, 1], ["timeout", null, 1], [404, "NO_ACTIVE_DEVICE", 2]]) {
  test(`recovery is bounded for ${status}/${reason}`, async t => {
    const f = fixture(t, { playStatuses: [status, status], reason });
    await assert.rejects(f.service.resume(source));
    assert.equal(f.state.writes.length, count);
    assert.ok(f.state.writes.every(write => write.route === "/v1/me/player/play" && write.device === "mac"));
  });
}

for (const playback of [null, {}, { is_playing: true }]) test(`unknown/playing inactive state cannot transfer an old song: ${JSON.stringify(playback)}`, async t => {
  const f = fixture(t, { devices: [device("mac", false)], playback, playStatuses: [404] });
  await assert.rejects(f.service.resume(source), { code: "spotify_device_not_ready" });
  assert.equal(f.state.writes.length, 1);
  assert.equal(f.state.writes[0].route, "/v1/me/player/play");
});

test("an existing active device wins over an inactive preference; explicit device can play the requested song directly", async t => {
  const f = fixture(t, { devices: [device("mac", false), device("phone")], playback: { is_playing: true, device: device("phone") } });
  await f.service.resume(source, { preferredDeviceId: "mac" });
  await f.service.resume({ ...source, deviceId: "mac" });
  assert.deepEqual(f.state.writes.map(write => [write.route, write.device]), [["/v1/me/player/play", "phone"], ["/v1/me/player/play", "mac"]]);
});

test("retained local-device preference selects among paused inactive devices", async t => {
  const f = fixture(t, { devices: [device("mac", false), device("phone", false)], playback: { is_playing: false } });
  await f.service.resume(source, { preferredDeviceId: "mac" });
  assert.deepEqual(f.state.writes[0].body, { device_ids: ["mac"], play: false });
  assert.equal(f.state.writes[1].device, "mac");
});

for (const [devices, playback, code] of [
  [[], null, "spotify_device_not_found"],
  [[device("mac", false), device("phone", false)], null, "spotify_device_ambiguous"],
  [[{ ...device(), is_restricted: true }], null, "spotify_device_restricted"],
  [[{ id: "mac", name: "Fictional Mac" }], null, "spotify_device_restricted"],
  [[device(), device("phone")], null, "spotify_device_state_unconfirmed"],
  [[device(), device()], null, "spotify_device_state_unconfirmed"],
  [[device()], { is_playing: false, device: device("phone") }, "spotify_device_state_unconfirmed"],
]) test(`unusable or ambiguous state stops before writes: ${code}/${devices.length}`, async t => {
  const f = fixture(t, { devices, playback });
  await assert.rejects(f.service.resume(source), error => error.code === code && error.actionNotDispatched === true);
  assert.equal(f.state.writes.length, 0);
});

test("a disappeared explicit device never falls back to the remaining active device", async t => {
  const f = fixture(t);
  await assert.rejects(f.service.resume({ ...source, deviceId: "oldMac" }), { code: "spotify_device_not_found" });
  assert.equal(f.state.writes.length, 0);
});

for (const change of ["disappear", "other-active", "restricted"]) test(`state change during readiness retains transfer effect and sends no song: ${change}`, async t => {
  const f = fixture(t, { devices: [device("mac", false)], playback: { is_playing: false }, autoActivate: false });
  f.state.onSleep = () => {
    if (change === "disappear") f.state.devices = [];
    else if (change === "restricted") f.state.devices[0].is_restricted = true;
    else f.state.devices.push(device("phone"));
  };
  await assert.rejects(f.service.resume(source), error => error.playbackPreparation.length === 1 && error.playbackNotDispatched && !error.actionNotDispatched);
  assert.equal(f.state.writes.length, 1);
});

test("readiness wait is bounded, including a transport that ignores cancellation", async t => {
  const f = fixture(t, { timeout: 20 });
  f.state.onRead = () => new Promise(() => {});
  await assert.rejects(f.service.resume(source), { code: "spotify_device_not_ready", actionNotDispatched: true });
  assert.equal(f.state.writes.length, 0);
});

test("readiness poll exhaustion preserves accepted transfer and never repeats it", async t => {
  const f = fixture(t, { devices: [device("mac", false)], playback: { is_playing: false }, autoActivate: false });
  await assert.rejects(f.service.resume(source), error => error.code === "spotify_device_not_ready" && error.playbackPreparation.length === 1);
  assert.equal(f.state.writes.length, 1);
  assert.equal(f.state.reads.length, 8);
});

for (const status of [404, "network", "timeout"]) test(`transfer failure is never repeated or followed by play: ${status}`, async t => {
  const f = fixture(t, { devices: [device("mac", false)], playback: { is_playing: false }, transferStatus: status });
  await assert.rejects(f.service.resume(source), error => error.playbackAction === "playback.transfer" && error.playbackNotDispatched && error.outcomeUnknown === (status !== 404));
  assert.equal(f.state.writes.length, 1);
});

for (const boundary of ["before", "after-transfer", "during-poll", "after-play"]) test(`cancellation respects accepted effects: ${boundary}`, async t => {
  const controller = new AbortController();
  const f = fixture(t, { devices: [device("mac", false)], playback: { is_playing: false } });
  if (boundary === "before") controller.abort();
  if (boundary === "during-poll") f.state.onSleep = () => controller.abort();
  f.state.onWrite = write => { if (boundary === "after-transfer" && write.route === "/v1/me/player" || boundary === "after-play" && write.route === "/v1/me/player/play") controller.abort(); };
  if (boundary === "after-play") assert.equal((await f.service.resume(source, { signal: controller.signal })).state, "accepted");
  else await assert.rejects(f.service.resume(source, { signal: controller.signal }), error => boundary === "before" || error.playbackPreparation.length === 1);
  assert.deepEqual(f.state.writes.map(write => write.route), { before: [], "after-play": ["/v1/me/player", "/v1/me/player/play", "/v1/me/player/pause"] }[boundary] ?? ["/v1/me/player"]);
});

// Spotify starts a song some time after it accepts the request, and refuses a pause sent before that.
function slowStart(t, { startsAfter = 2, playing = song, before = { ...song, id: "old", uri: "spotify:track:old" }, refused = false } = {}) {
  const f = fixture(t, { playback: { is_playing: false, device: device(), item: before } });
  let sleeps = 0, requested = false;
  f.state.onSleep = () => { if (requested && ++sleeps === startsAfter) f.state.playback = { is_playing: true, device: device(), item: playing }; };
  f.state.onWrite = write => {
    if (write.route === "/v1/me/player/play") { requested = true; if (refused) f.state.playStatuses = ["network"]; f.onPlay?.(); }
    if (write.route === "/v1/me/player/pause") {
      if (f.state.playback.is_playing) f.state.playback = { ...f.state.playback, is_playing: false };
      else f.state.playStatuses = [403];
    }
  };
  f.pauses = () => f.state.writes.filter(write => write.route === "/v1/me/player/pause");
  return f;
}
for (const [name, options] of [["another song was loaded", {}], ["the same song was loaded", { before: song }],
  ["Spotify plays a linked copy", { playing: { ...song, uri: "spotify:track:copy", linked_from: { uri: song.uri } } }]]) {
  test(`Stop after Spotify took the play request pauses the song once it starts: ${name}`, async t => {
    const f = slowStart(t, options);
    const controller = new AbortController();
    f.onPlay = () => controller.abort();
    const started = [];
    const receipt = await f.service.resume(source, { signal: controller.signal, onPlaybackStarted: () => started.push("started") });
    assert.equal(receipt.stopped, true);
    assert.equal(f.state.playback.is_playing, false);
    assert.equal(f.pauses().length, 2);
    assert.ok(f.pauses().every(write => write.device === "mac"));
    assert.deepEqual(started, []);
  });
}

test("Stop also pauses a song whose play request got no answer", async t => {
  const f = slowStart(t, { refused: true });
  const controller = new AbortController();
  f.onPlay = () => controller.abort();
  await assert.rejects(f.service.resume(source, { signal: controller.signal }), { code: "spotify_network_error", outcomeUnknown: true });
  assert.equal(f.state.playback.is_playing, false);
});

test("a newer start on Spotify is never paused by the Stop of an older one", async t => {
  const f = slowStart(t);
  const controller = new AbortController();
  let newer;
  // A playlist moving on, or another conversation, starts the same song just as this one is stopped.
  f.onPlay = () => { if (!newer) { controller.abort(); newer = f.service.resume(source); } };
  const older = await f.service.resume(source, { signal: controller.signal });
  await newer;
  assert.equal(older.stopped, undefined);
  assert.equal(f.pauses().length, 0);
});

test("Stop leaves music the listener started meanwhile playing, and does not claim a pause", async t => {
  const f = slowStart(t, { startsAfter: 1, playing: { ...song, uri: "spotify:track:mine", name: "Mine" } });
  const controller = new AbortController();
  f.onPlay = () => controller.abort();
  const receipt = await f.service.resume(source, { signal: controller.signal });
  assert.equal(receipt.stopped, undefined);
  assert.equal(f.state.playback.is_playing, true);
  assert.equal(f.pauses().length, 1);
});

test("a reply stopped while its song starts says the song was paused", async t => {
  const f = slowStart(t);
  f.onPlay = () => f.runtime.abort();
  const result = await f.prompt("Play 玫瑰少年 by JOLIN on Spotify.", playTrace());
  assert.equal(result.status, "aborted");
  assert.equal(f.state.playback.is_playing, false);
  assert.deepEqual(result.spotify_write_receipts.map(receipt => [receipt.action, receipt.stopped]), [["playback.resume", true]]);
  assert.match(result.text, /已将它暂停/u);
  assert.doesNotMatch(result.text, /Spotify 已接受/u);
});

for (const [name, elapsed, before] of [["another song was loaded", 0, undefined], ["the same song was loaded", 0, song], ["the song had been playing a while", 2_500, undefined]]) {
  test(`Stop after the play tool finished: ${name}`, async t => {
    const f = slowStart(t, before ? { before } : {});
    const [search, play] = playTrace();
    const result = await f.prompt("Play 玫瑰少年 by JOLIN on Spotify.", [search, play, () => {
      if (elapsed) { f.state.playback = { is_playing: true, device: device(), item: song }; f.app.spotifyRecentStart.start.acceptedAt -= elapsed; }
      f.runtime.abort();
      return say();
    }]);
    assert.equal(result.status, "aborted");
    assert.equal(f.state.playback.is_playing, elapsed > 0);
    assert.equal(result.spotify_write_receipts[0].stopped, elapsed ? undefined : true);
    assert.equal(f.pauses().length > 0, !elapsed);
    assert.match(result.text, elapsed ? /Spotify 已接受/u : /已将它暂停/u);
  });
}

test("a stopped replay of the loaded song is confirmed by an accepted pause and two paused reads", async t => {
  const f = slowStart(t, { before: song });
  const controller = new AbortController();
  f.onPlay = () => { f.state.playback = { is_playing: true, device: device(), item: song }; controller.abort(); };
  f.state.onSleep = () => {};
  assert.equal((await f.service.resume(source, { signal: controller.signal })).stopped, true);
  assert.equal(f.pauses().length, 1);
  assert.equal(f.state.sleeps, 2);
});

test("Stop during the sign-in lookup is a cancellation, not a failed match", async t => {
  let stopAtToken = false;
  const f = fixture(t, { tokenProvider: async () => {
    if (!stopAtToken) return "FICTIONAL";
    f.runtime.abort();
    throw Object.assign(new Error("Spotify authentication was cancelled."), { code: "spotify_auth_aborted" });
  } });
  const [search, play] = playTrace();
  const result = await f.prompt("Play 玫瑰少年 by JOLIN on Spotify.", [search, context => { stopAtToken = true; return play(context); }]);
  assert.equal(result.status, "aborted");
  assert.equal(f.state.writes.length, 0);
  assert.equal(result.spotify_playback_failures, undefined);
  assert.doesNotMatch(result.text, /spotify_auth_aborted|couldn't match|not confirmed/u);
});

test("cancelled preparation retains accepted transfer in runtime audit and truthful final text", async t => {
  const f = fixture(t, { devices: [device("mac", false)], playback: { is_playing: false } });
  f.state.onWrite = () => f.runtime.abort();
  const result = await f.prompt("播放玫瑰少年 JOLIN", playTrace());
  assert.equal(result.status, "aborted");
  assert.equal(result.spotify_write_receipts[0].action, "playback.transfer");
  assert.equal(result.spotify_write_receipts[0].state, "accepted");
  assert.equal(f.state.writes.length, 1);
  assert.match(result.text, /设备切换/u);
  assert.equal(result.spotify_playback_failures, undefined, "Stop is not a playback failure");
});

test("unknown transfer is audited only as transfer, never as dispatched song playback", async t => {
  const f = fixture(t, { devices: [device("mac", false)], playback: { is_playing: false }, transferStatus: "network" });
  const result = await f.prompt("播放玫瑰少年 JOLIN", playTrace([tool("moondog_spotify_player_control", { action: "resume" })]));
  assert.equal(f.state.writes.length, 1);
  assert.deepEqual(result.spotify_write_receipts.map(receipt => [receipt.action, receipt.state]), [["playback.transfer", "unknown"]]);
  assert.equal(result.spotify_playback_failures[0].playback_not_sent, true);
});

test("queue requests never invoke playback preparation or transfer", async t => {
  const f = fixture(t, { devices: [device("mac", false)], playback: { is_playing: false } });
  await f.service.addToQueue({ uri: song.uri });
  assert.deepEqual(f.state.writes.map(write => write.route), ["/v1/me/player/queue"]);
  assert.ok(!f.state.reads.includes("/v1/me/player"));
});

for (const text of ["在 Mac 上播放玫瑰少年 JOLIN", "Play Rose by JOLIN on my Mac"]) test(`listener-selected device prepares then plays only requested song: ${text}`, async t => {
  const f = fixture(t, { devices: [device("mac", false), device("phone")], playback: { is_playing: false, device: device("phone") } });
  await f.prompt(text, playTrace([], "Mac"));
  assert.deepEqual(f.state.writes.map(write => write.route), ["/v1/me/player", "/v1/me/player/play"]);
  assert.equal(f.state.writes[1].device, "mac");
  assert.deepEqual(f.state.writes[1].body, { uris: [song.uri] });
});

test("explicit device preference applies to a later inactive choice and clears on reset", async t => {
  const f = fixture(t);
  await f.prompt("Play Rose on my Mac", playTrace([], "Mac"));
  f.state.devices = [device("mac", false), device("phone", false)]; f.state.playback = { is_playing: false };
  await f.prompt("Play Rose again", playTrace());
  assert.deepEqual(f.state.writes.at(-2).body, { device_ids: ["mac"], play: false });
  f.app.resetSpotifyReadContext();
  f.state.devices = [device("mac", false), device("phone", false)]; f.state.playback = { is_playing: false };
  const result = await f.prompt("Play Rose again", playTrace());
  assert.equal(f.state.writes.length, 3);
  assert.equal(result.spotify_playback_failures[0].code, "spotify_device_ambiguous");
});

test("token cancellation before song dispatch retains transfer without claiming song was sent", async t => {
  const controller = new AbortController(); let tokens = 0;
  const f = fixture(t, { devices: [device("mac", false)], playback: { is_playing: false }, tokenProvider: async () => {
    if (++tokens === 6) controller.abort(); return "FICTIONAL";
  } });
  await assert.rejects(f.service.resume(source, { signal: controller.signal }), error => error.playbackPreparation.length === 1 && error.playbackNotDispatched === true);
  assert.equal(f.state.writes.length, 1);
});

test("unknown flags remain unknown in model-visible player and device results", async t => {
  const f = fixture(t, { devices: [{ id: "mac", name: "Fictional Mac" }], playback: {} });
  await f.prompt("Show Spotify devices and now playing", [tool("moondog_spotify_devices"), tool("moondog_spotify_now_playing"), context => {
    const read = name => JSON.parse(context.messages.filter(message => message.toolName === name && message.role === "toolResult").at(-1).content[0].text);
    assert.equal(read("moondog_spotify_devices").devices[0].is_active, null);
    assert.equal(read("moondog_spotify_devices").devices[0].is_restricted, null);
    assert.equal(read("moondog_spotify_now_playing").is_playing, null);
    return say();
  }]);
  assert.equal(f.state.writes.length, 0);
});

const inAlbum = { contextUri: "spotify:album:roseAlbum", offsetUri: song.uri };
const albumBody = { context_uri: inAlbum.contextUri, offset: { uri: song.uri } };

test("a song started inside its album plays alone once when Spotify definitely refuses the album", async t => {
  for (const status of [400, 404]) {
    const f = fixture(t, { playStatuses: [status, 204], reason: "UNKNOWN" });
    const receipt = await f.service.resume(inAlbum, { trackFallback: true });
    assert.equal(receipt.state, "accepted");
    assert.deepEqual(f.state.writes.map(write => [write.device, write.body]), [["mac", albumBody], ["mac", { uris: [song.uri] }]], String(status));
  }
  const accepted = fixture(t);
  await accepted.service.resume(inAlbum, { trackFallback: true });
  assert.deepEqual(accepted.state.writes.map(write => write.body), [albumBody]);
});

for (const [status, reason, fallback] of [[401, "UNKNOWN", true], [403, "UNKNOWN", true], [429, "UNKNOWN", true], [500, "UNKNOWN", true],
  ["network", null, true], [400, "UNKNOWN", false]]) {
  test(`a refused album start is not replayed as the song alone for ${status}, fallback=${fallback}`, async t => {
    const f = fixture(t, { playStatuses: [status, 204], reason });
    await assert.rejects(f.service.resume(inAlbum, { trackFallback: fallback }));
    assert.deepEqual(f.state.writes.map(write => write.body), [albumBody]);
  });
}

test("the song alone is sent once, and NO_ACTIVE_DEVICE still recovers the album itself", async t => {
  const twice = fixture(t, { playStatuses: [400, 400], reason: "UNKNOWN" });
  await assert.rejects(twice.service.resume(inAlbum, { trackFallback: true }));
  assert.equal(twice.state.writes.length, 2);
  const idle = fixture(t, { playStatuses: [404, 204] });
  const receipt = await idle.service.resume(inAlbum, { trackFallback: true });
  assert.equal(receipt.recovered_no_active_device, true);
  assert.deepEqual(idle.state.writes.map(write => write.body), [albumBody, albumBody]);
});

test("Spotify starts partway only into an album or a playlist", async t => {
  const f = fixture(t);
  await assert.rejects(f.service.resume({ contextUri: "spotify:artist:jolin", offsetUri: song.uri }), { code: "invalid_spotify_offset", actionNotDispatched: true });
  await assert.rejects(f.service.resume({ contextUri: "spotify:artist:jolin", offsetPosition: 2 }), { code: "invalid_spotify_offset" });
  assert.deepEqual([f.state.reads, f.state.writes], [[], []]);
  await f.service.resume({ contextUri: "spotify:playlist:mix", offsetUri: song.uri });
  assert.deepEqual(f.state.writes.map(write => write.body), [{ context_uri: "spotify:playlist:mix", offset: { uri: song.uri } }]);
});
