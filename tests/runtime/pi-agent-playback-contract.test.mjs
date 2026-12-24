import assert from "node:assert/strict";
import test from "node:test";
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createSimulatedSpotify } from "../../src/evaluation/simulated-spotify.mjs";
import { createSpotifyService } from "../../src/integrations/spotify/service.mjs";
import { createSpotifyWebApiClient } from "../../src/integrations/spotify/web-api-client.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";

// Playback, queue and device moves are reversible: the model acts on the listener's words in any
// language and writes the reply, while Spotify's real state and the structured receipts stay true.
function fixture(t, setup = {}, { toolTrace } = {}) {
  const spotify = createSimulatedSpotify({ devices: [{ id: "simMac", name: "Fictional MacBook Pro", type: "Computer" }, { id: "simPC", name: "PC", type: "Computer" }], ...setup });
  const client = createSpotifyWebApiClient({ tokenProvider: async () => "SIMULATED", fetchImpl: spotify.fetchImpl });
  const application = new MoondogApplication({ importsRoot: "/tmp/fictional-playback-contract-no-imports",
    spotifyConnection: { service: createSpotifyService({ client, thisComputerName: "Fictional MacBook Pro" }), ready: () => true,
      missingScopes: () => [], publicStatus: () => ({ provider: "spotify", state: "ready" }) } });
  t.after(() => application.close());
  const faux = fauxProvider(), models = createModels(); models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1", toolTrace });
  const call = (name, args = {}) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
  const say = text => fauxAssistantMessage([fauxText(text)]);
  const lastResult = context => context.messages.filter(message => message.role === "toolResult").at(-1);
  const found = (context, title) => JSON.parse(context.messages.filter(message => message.role === "toolResult" && message.toolName === "moondog_spotify_search")
    .at(-1).content[0].text).items.find(item => item.name === title).item_ref_id;
  const prompt = (text, responses) => { faux.setResponses(responses); return runtime.prompt(text); };
  const plays = () => spotify.state.writes.filter(write => write.path === "/me/player/play").length;
  return { spotify, application, runtime, call, say, lastResult, found, prompt, plays };
}

test("the model's reply stands after it plays a song, and the result keeps the receipt", async t => {
  const f = fixture(t);
  const result = await f.prompt("我要听伍佰的被动", [f.call("moondog_spotify_search", { query: "伍佰 被动" }),
    c => f.call("moondog_spotify_player_control", { action: "resume", item_ref_id: f.found(c, "被動") }), f.say("在放《被動》了。")]);
  assert.equal(result.text, "在放《被動》了。");
  assert.equal(f.spotify.state.current.id, "simBeidong");
  assert.equal(f.spotify.state.active, "simMac");
  assert.equal(result.spotify_write_receipts[0].action, "playback.resume");
  assert.equal(result.spotify_write_receipts[0].targets[0].title, "被動");
});

test("a reference from an earlier search still plays after later searches", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner" });
  let beyond;
  await f.prompt("搜一下 Beyond 和陈奕迅的歌", [f.call("moondog_spotify_search", { query: "Beyond" }),
    c => { beyond = f.found(c, "海闊天空"); return f.call("moondog_spotify_search", { query: "陈奕迅" }); }, f.say("找到了。")]);
  const result = await f.prompt("放刚才那首海阔天空", [f.call("moondog_spotify_player_control", { action: "resume", item_ref_id: beyond }), f.say("好。")]);
  assert.equal(result.spotify_playback_failures, undefined);
  assert.equal(f.spotify.state.current.id, "simHaiKuoTianKong");
});

test("moving playback starts the song on the target when Spotify refuses the transfer", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidongDuet", refuseTransfersTo: ["simPC"] });
  const result = await f.prompt("切到 PC 播放", [f.call("moondog_spotify_device_transfer", { device_name: "PC" }), f.say("已经在 PC 上放了。")]);
  assert.equal(result.text, "已经在 PC 上放了。");
  assert.deepEqual([f.spotify.state.active, f.spotify.state.playing, f.spotify.state.current.id], ["simPC", true, "simBeidongDuet"]);
  assert.deepEqual(f.spotify.state.writes.map(write => `${write.path} ${write.status}`), ["/me/player 403", "/me/player/play 204"]);
});

test("a move Spotify refuses every way leaves playback where it was, in plain words for the model", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidongDuet", refuseMovesTo: ["simPC"] });
  let error;
  const result = await f.prompt("切到 PC 播放", [f.call("moondog_spotify_device_transfer", { device_name: "PC" }),
    c => { error = f.lastResult(c); return f.say("没能切到 PC，还在 Mac 上放。"); }]);
  assert.equal(error.isError, true);
  assert.match(error.content[0].text, /would not move playback to PC.*Playback stays on Fictional MacBook Pro/su);
  assert.equal(result.text, "没能切到 PC，还在 Mac 上放。");
  assert.equal(result.spotify_playback_failures[0].code, "spotify_device_refused");
  assert.deepEqual([f.spotify.state.active, f.spotify.state.playing], ["simMac", true]);
});

test("pausing a paused player and resuming a playing one succeed without a change", async t => {
  const f = fixture(t, { active: "simMac", playing: "simWeirdFishes" });
  const pause = f.call("moondog_spotify_player_control", { action: "pause" });
  const resume = f.call("moondog_spotify_player_control", { action: "resume" });
  for (const [text, step, playing] of [["一時停止して", pause, false], ["止めて", pause, false], ["再開して", resume, true], ["続けて", resume, true]]) {
    let outcome;
    await f.prompt(text, [step, c => { outcome = f.lastResult(c); return f.say("はい。"); }]);
    assert.equal(outcome.isError, false, text);
    assert.equal(f.spotify.state.playing, playing, text);
  }
  assert.equal(f.plays(), 1);
  assert.equal(f.spotify.state.writes.filter(write => write.path === "/me/player/pause" && write.status === 204).length, 1);
});

test("asking for the same song twice in one turn plays it once", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner" });
  const resume = c => f.call("moondog_spotify_player_control", { action: "resume", item_ref_id: f.found(c, "Nude") });
  await f.prompt("play Nude", [f.call("moondog_spotify_search", { query: "Nude Radiohead" }), resume, resume, f.say("Playing Nude.")]);
  assert.equal(f.plays(), 1);
  assert.equal(f.spotify.state.current.id, "simNude");
});

test("the device the model chooses from the listener's words is used in any language", async t => {
  const f = fixture(t);
  const result = await f.prompt("PC에서 Reckoner 틀어줘", [f.call("moondog_spotify_search", { query: "Reckoner Radiohead" }),
    c => f.call("moondog_spotify_player_control", { action: "resume", item_ref_id: f.found(c, "Reckoner"), device_name: "PC" }), f.say("PC에서 재생 중이에요.")]);
  assert.equal(result.spotify_playback_failures, undefined);
  assert.deepEqual([f.spotify.state.active, f.spotify.state.current.id], ["simPC", "simReckoner"]);
});

test("a queue request with nothing playing starts the first song on this computer and queues the rest", async t => {
  const f = fixture(t);
  const refs = c => JSON.parse(c.messages.filter(message => message.toolName === "moondog_spotify_search").at(-1).content[0].text).items.map(item => item.item_ref_id);
  const result = await f.prompt("pon tres canciones de Radiohead en la cola", [f.call("moondog_spotify_search", { query: "Radiohead" }),
    c => f.call("moondog_spotify_queue_batch", { item_refs: refs(c), count: 3 }), f.say("Listo: suena Radiohead y hay dos más en la cola.")]);
  assert.equal(result.text, "Listo: suena Radiohead y hay dos más en la cola.");
  assert.deepEqual([f.spotify.state.active, f.spotify.state.playing, f.spotify.state.queue.length], ["simMac", true, 2]);
  assert.equal(result.spotify_queue_plan.queued.length, 3);
});

test("every tool call goes to the local trace with what the model asked and what came back", async t => {
  const records = [];
  const f = fixture(t, {}, { toolTrace: { record: entry => records.push(entry) } });
  await f.prompt("play Nude", [f.call("moondog_spotify_search", { query: "Nude Radiohead" }), f.say("Found it.")]);
  assert.deepEqual(records.map(entry => [entry.tool, entry.state]), [["moondog_spotify_search", "start"], ["moondog_spotify_search", "done"]]);
  assert.deepEqual(records[0].args, { query: "Nude Radiohead" });
  assert.match(records[1].result, /"name":"Nude"/u);
  assert.equal(records[0].call, records[1].call);
});

const playBodies = f => f.spotify.state.writes.filter(write => write.path === "/me/player/play").map(write => write.body);
const modelSaw = context => context.messages.filter(message => message.role === "toolResult").map(message => message.content[0].text).join("\n");

test("a song played alone starts inside its album, so the album goes on after it", async t => {
  const f = fixture(t);
  let seen;
  const result = await f.prompt("我要听伍佰的被动", [f.call("moondog_spotify_search", { query: "伍佰 被动" }),
    c => f.call("moondog_spotify_player_control", { action: "resume", item_ref_id: f.found(c, "被動") }),
    c => { seen = modelSaw(c); return f.say("在放《被動》了。"); }]);
  assert.deepEqual(playBodies(f), [{ context_uri: "spotify:album:albumShuZhiGuNiao", offset: { uri: "spotify:track:simBeidong" } }]);
  assert.deepEqual(result.spotify_write_receipts[0].targets.map(target => target.title), ["被動"], "the target names the song, not the album");
  assert.doesNotMatch(seen, /spotify:/u, "album and track URIs stay with the host");
  assert.doesNotMatch(JSON.stringify(f.application.spotifyReadContext()), /spotify:/u);
  const service = f.application.spotifyConnection.service;
  assert.deepEqual((await service.queue()).queue.map(item => item.name), ["你是我的花朵", "樹枝孤鳥", "牽掛"]);
  await service.next({});
  assert.equal(f.spotify.state.current.id, "simNiShiWoDeHuaDuo");
});

test("when Spotify will not start the album, the song still plays alone", async t => {
  const f = fixture(t, { refuseContexts: ["spotify:album:albumInRainbows"] });
  const result = await f.prompt("play Nude", [f.call("moondog_spotify_search", { query: "Nude Radiohead" }),
    c => f.call("moondog_spotify_player_control", { action: "resume", item_ref_id: f.found(c, "Nude") }), f.say("Playing Nude.")]);
  assert.deepEqual(f.spotify.state.writes.map(write => [write.path, write.status, write.body]), [
    ["/me/player/play", 404, { context_uri: "spotify:album:albumInRainbows", offset: { uri: "spotify:track:simNude" } }],
    ["/me/player/play", 204, { uris: ["spotify:track:simNude"] }]]);
  assert.equal(result.spotify_playback_failures, undefined);
  assert.equal(result.spotify_write_receipts[0].targets[0].title, "Nude");
  assert.equal(f.spotify.state.current.id, "simNude");
});

test("several songs, and a pasted song link, play as given", async t => {
  const f = fixture(t);
  const refs = c => JSON.parse(c.messages.filter(message => message.toolName === "moondog_spotify_search").at(-1).content[0].text).items
    .filter(item => ["Nude", "Reckoner"].includes(item.name)).map(item => item.track_ref_id);
  await f.prompt("play Nude, then Reckoner", [f.call("moondog_spotify_search", { query: "Radiohead" }),
    c => f.call("moondog_spotify_player_control", { action: "resume", track_refs: refs(c) }), f.say("Playing both.")]);
  await f.prompt("play spotify:track:simWeirdFishes", [f.call("moondog_spotify_player_control", { action: "resume", uri: "spotify:track:simWeirdFishes" }), f.say("Playing it.")]);
  assert.deepEqual(playBodies(f), [{ uris: ["spotify:track:simNude", "spotify:track:simReckoner"] }, { uris: ["spotify:track:simWeirdFishes"] }]);
});

test("the same song asked for by reference and by link in one turn plays once", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner" });
  let second;
  await f.prompt("play Nude: spotify:track:simNude", [f.call("moondog_spotify_search", { query: "Nude Radiohead" }),
    c => f.call("moondog_spotify_player_control", { action: "resume", item_ref_id: f.found(c, "Nude") }),
    f.call("moondog_spotify_player_control", { action: "resume", uri: "spotify:track:simNude" }),
    c => { second = JSON.parse(f.lastResult(c).content[0].text); return f.say("Playing Nude."); }]);
  assert.equal(f.plays(), 1);
  assert.equal(second.already, true);
  assert.equal(second.targets[0].title, "Nude");
});

test("an episode, or a song whose album no read has shown, plays as it is", async t => {
  const resumed = [];
  const service = {
    searchTracks: async () => ({ provider: "spotify", items: [
      { type: "episode", uri: "spotify:episode:fictionalTalk", name: "Fictional Talk", artists: [] },
      { uri: "spotify:track:fictionalLoose", id: "fictionalLoose", name: "Loose", artists: ["Fictional Artist"] },
      { uri: "spotify:track:fictionalHome", id: "fictionalHome", name: "Home", artists: ["Fictional Artist"], album_uri: "spotify:album:fictionalHomeAlbum" },
    ] }),
    resume: async (parameters, options) => {
      resumed.push([parameters, options.trackFallback]);
      return { provider: "spotify", ok: true, effect: "write_external", action: "playback.resume", state: "accepted" };
    },
  };
  const application = new MoondogApplication({ importsRoot: "/tmp/fictional-playback-contract-no-imports",
    spotifyConnection: { service, ready: () => true, missingScopes: () => [], publicStatus: () => ({ provider: "spotify", state: "ready" }) } });
  t.after(() => application.close());
  const { items } = await application.spotifySearchTracks({ query: "fictional" });
  assert.doesNotMatch(JSON.stringify(items), /spotify:/u);
  for (const item of items) {
    application.beginPrompt({ text: "play it" });
    await application.spotifyControl({ action: "resume", itemRefId: item.item_ref_id });
    application.endPrompt();
  }
  assert.deepEqual(resumed, [[{ uris: ["spotify:episode:fictionalTalk"] }, false], [{ uris: ["spotify:track:fictionalLoose"] }, false],
    [{ contextUri: "spotify:album:fictionalHomeAlbum", offsetUri: "spotify:track:fictionalHome" }, true]]);
});

test("a later song of the album playing is still queued, while the listener's own queue and the playing song are not queued twice", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner", queue: ["simLeiQiao"] });
  await f.prompt("我要听伍佰的被动", [f.call("moondog_spotify_search", { query: "伍佰 被动" }),
    c => f.call("moondog_spotify_player_control", { action: "resume", item_ref_id: f.found(c, "被動") }), f.say("在放《被動》了。")]);
  const titles = ["被動", "牽掛", "淚橋", "突然的自我", "挪威的森林"];
  const refs = c => JSON.parse(f.lastResult(c).content[0].text).items.filter(item => titles.includes(item.name))
    .sort((left, right) => titles.indexOf(left.name) - titles.indexOf(right.name)).map(item => item.item_ref_id);
  const result = await f.prompt("queue three more Wu Bai songs", [f.call("moondog_spotify_search", { query: "伍佰", limit: 10 }),
    c => f.call("moondog_spotify_queue_batch", { item_refs: refs(c), count: 3 }), f.say("Queued three more.")]);
  assert.deepEqual(f.spotify.state.queue.map(track => track.id), ["simLeiQiao", "simQianGua", "simTuRanDeZiWo", "simNuoWeiDeSenLin"]);
  assert.deepEqual(result.spotify_queue_plan.queued.map(track => track.title), ["牽掛", "突然的自我", "挪威的森林"]);
  assert.equal(result.spotify_queue_plan.skipped_duplicate_count, 2, "the playing song and the listener's own queued song");
});

test("a song the listener queued from the album playing is not queued again", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner", queue: ["simShuZhiGuNiao"] });
  await f.prompt("我要听伍佰的被动", [f.call("moondog_spotify_search", { query: "伍佰 被动" }),
    c => f.call("moondog_spotify_player_control", { action: "resume", item_ref_id: f.found(c, "被動") }), f.say("在放《被動》了。")]);
  const titles = ["樹枝孤鳥", "牽掛"];
  const refs = c => JSON.parse(f.lastResult(c).content[0].text).items.filter(item => titles.includes(item.name))
    .sort((left, right) => titles.indexOf(left.name) - titles.indexOf(right.name)).map(item => item.item_ref_id);
  const result = await f.prompt("queue 樹枝孤鳥 and 牽掛", [f.call("moondog_spotify_search", { query: "伍佰", limit: 10 }),
    c => f.call("moondog_spotify_queue_batch", { item_refs: refs(c), count: 2 }), f.say("Queued.")]);
  assert.deepEqual(f.spotify.state.queue.map(track => track.id), ["simShuZhiGuNiao", "simQianGua"]);
  assert.equal(result.spotify_queue_plan.skipped_duplicate_count, 1, "the listener already queued 樹枝孤鳥");
});

test("a queue pick skipped as a duplicate is filled from this request's discovery results by the same artist", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidong" });
  const titles = ["被動", "牽掛", "淚橋"];
  const refs = c => JSON.parse(f.lastResult(c).content[0].text).items.filter(item => titles.includes(item.name))
    .sort((left, right) => titles.indexOf(left.name) - titles.indexOf(right.name)).map(item => item.item_ref_id);
  const result = await f.prompt("add three more Wu Bai songs to the queue", [f.call("moondog_spotify_discover", { queries: ["伍佰"] }),
    c => f.call("moondog_spotify_queue_batch", { item_refs: refs(c), count: 3 }), f.say("Queued three.")]);
  const queued = result.spotify_queue_plan.queued.map(track => track.title);
  assert.equal(queued.length, 3, "the playing song is skipped and a third Wu Bai song takes its place");
  assert.deepEqual(queued.slice(0, 2), ["牽掛", "淚橋"]);
  assert.ok(f.spotify.state.queue.every(track => track.artists.some(artist => /伍佰|Wu Bai/u.test(artist.name))));
  assert.equal(result.spotify_queue_plan.skipped_duplicate_count, 1);
});

test("a failed search for songs by title sends nothing and leaves later playback in the turn open", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner" });
  const search = f.application.spotifySearchTracks.bind(f.application);
  let failed = false;
  f.application.spotifySearchTracks = async (...args) => {
    if (!failed) { failed = true; throw Object.assign(new Error("Spotify search failed."), { code: "spotify_search_unavailable", status: 503 }); }
    return search(...args);
  };
  const result = await f.prompt("放伍佰的被动", [f.call("moondog_spotify_player_control", { action: "resume", songs: [{ title: "被動", artist: "伍佰" }] }),
    f.call("moondog_spotify_player_control", { action: "resume", songs: [{ title: "被動", artist: "伍佰" }] }), f.say("在放《被動》了。")]);
  assert.equal(result.spotify_playback_failures[0].not_sent, true);
  assert.equal(f.spotify.state.current.id, "simBeidong");
});

test("songs with a reference are refused before any search, and a similar Chinese title is not guessed", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner" });
  let conflict;
  await f.prompt("放伍佰的被动", [f.call("moondog_spotify_player_control", { action: "resume", songs: [{ title: "被動", artist: "伍佰" }], track_refs: ["not-a-real-ref"] }),
    c => { conflict = f.lastResult(c); return f.say("没放。"); }]);
  assert.equal(conflict.isError, true);
  assert.match(conflict.content[0].text, /spotify_playback_source_conflict/u);
  assert.equal(f.plays(), 0);
  // 突然的愛 shares half its characters with 突然的自我 by the same artist, yet is another song.
  let seen;
  await f.prompt("放伍佰的突然的爱", [f.call("moondog_spotify_player_control", { action: "resume", songs: [{ title: "突然的愛", artist: "伍佰" }] }),
    c => { seen = JSON.parse(f.lastResult(c).content[0].text); return f.say("没找到。"); }]);
  assert.equal(seen.state, "not_found");
  assert.equal(f.plays(), 0);
  assert.equal(f.spotify.state.current.id, "simReckoner");
});

test("a named version must match as named, and a shared prefix is not the song", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner" });
  const ask = async (title, artist) => {
    let seen;
    await f.prompt(`play ${title}`, [f.call("moondog_spotify_player_control", { action: "resume", songs: [{ title, artist }] }),
      c => { seen = JSON.parse(f.lastResult(c).content[0].text); return f.say("ok"); }]);
    return seen;
  };
  // Only the studio Nude exists: a live take asked for is not swapped for it.
  assert.equal((await ask("Nude - Live", "Radiohead")).state, "not_found");
  // "Weird Fishes" only starts the title "Weird Fishes/Arpeggi": a candidate, not a guess.
  assert.equal((await ask("Weird Fishes", "Radiohead")).state, "not_found");
  assert.equal(f.plays(), 0);
  // The same song in another version, when none was named, still plays: 被動 asked for, 被動 found.
  assert.equal((await ask("被動", "伍佰")).state, "accepted");
  assert.equal(f.spotify.state.current.id, "simBeidong");
});

test("a finished turn keeps its playback call and outcome in the history, and drops its reads", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner" });
  await f.prompt("我要听伍佰的被动", [f.call("moondog_spotify_search", { query: "伍佰 被动" }),
    c => f.call("moondog_spotify_player_control", { action: "resume", item_ref_id: f.found(c, "被動") }), f.say("在放《被動》了。")]);
  let history;
  await f.prompt("暂停", [c => { history = c.messages.map(message => message.role === "toolResult"
    ? `result ${message.toolName} ${message.content[0].text}`
    : message.role === "assistant" ? `assistant ${message.content.map(block => block.type === "toolCall" ? `call ${block.name}` : "text").join(",")}` : message.role);
  return f.say("好。"); }]);
  const earlier = history.slice(0, history.lastIndexOf("user"));
  assert.ok(earlier.includes("assistant call moondog_spotify_player_control"));
  assert.ok(earlier.includes("result moondog_spotify_player_control Done."));
  assert.ok(!earlier.some(line => line.includes("moondog_spotify_search")));
});

test("a reply in another language is restated, and cancelling during the restatement ends the turn as cancelled", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner" });
  const models = f.runtime.models;
  f.runtime.models = { ...models, completeSimple: async () => ({ stopReason: "stop", content: [{ type: "text", text: "Listo, sigue sonando Reckoner." }] }) };
  const restated = await f.prompt("pon algo de jazz, por favor", [f.say("好的，继续放着 Reckoner。")]);
  assert.equal(restated.status, "completed");
  assert.equal(restated.text, "Listo, sigue sonando Reckoner.");
  let started;
  const waiting = new Promise(resolve => { started = resolve; });
  f.runtime.models = { ...models, completeSimple: (_model, _context, options) => new Promise((_resolve, reject) => {
    started();
    options.signal.addEventListener("abort", () => reject(new Error("aborted")));
  }) };
  const turn = f.prompt("pon algo de jazz, por favor", [f.say("好的，继续放着 Reckoner。")]);
  await waiting;
  f.runtime.abort();
  const cancelled = await turn;
  assert.equal(cancelled.status, "aborted");
});

test("a reply language changed in this turn is the one a restatement aims at", async t => {
  const f = fixture(t, { active: "simMac", playing: "simReckoner" });
  const calls = [];
  f.runtime.models = { ...f.runtime.models, completeSimple: async (_model, context) => { calls.push(context.messages[0].content); return { stopReason: "stop", content: [{ type: "text", text: "unused" }] }; } };
  f.application.locale = "en";
  f.application.replyLanguagePin = "en";
  const result = await f.prompt("from now on answer in Spanish", [f.call("moondog_settings", { reply_language: "es" }), f.say("Listo, desde ahora te respondo en español.")]);
  assert.equal(result.text, "Listo, desde ahora te respondo en español.");
  assert.deepEqual(calls, [], "the Spanish acknowledgment is not restated in English");
});

test("a queue batch that came up short is filled by a single add of a missing song, never of a queued one", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidong" });
  const ref = (c, title) => JSON.parse(f.lastResult(c).content[0].text).items.find(item => item.name === title)?.item_ref_id;
  let qianGua, tuRan;
  await f.prompt("搜一下伍佰的牵挂和突然的自我", [f.call("moondog_spotify_search", { query: "伍佰", limit: 10 }),
    c => { qianGua = ref(c, "牽掛"); tuRan = ref(c, "突然的自我"); return f.say("找到了。"); }]);
  const result = await f.prompt("把伍佰的牵挂和突然的自我加到队列里", [
    f.call("moondog_spotify_queue_batch", { item_refs: [qianGua], count: 2 }),
    f.call("moondog_spotify_queue_add", { item_ref_id: qianGua }),
    f.call("moondog_spotify_queue_add", { item_ref_id: tuRan }),
    f.say("都加好了。")]);
  assert.deepEqual(f.spotify.state.queue.map(track => track.id), ["simQianGua", "simTuRanDeZiWo"]);
  assert.equal(result.status, "completed");
});

test("a queue batch leaves out a reference the host never issued and queues the rest", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidong" });
  const titles = ["牽掛", "淚橋"];
  const refs = c => JSON.parse(f.lastResult(c).content[0].text).items.filter(item => titles.includes(item.name)).map(item => item.item_ref_id);
  let receipt;
  await f.prompt("add two more Wu Bai songs to the queue", [f.call("moondog_spotify_search", { query: "伍佰", limit: 10 }),
    c => f.call("moondog_spotify_queue_batch", { item_refs: [...refs(c), "00000000-0000-4000-8000-000000000000"], count: 2 }),
    c => { receipt = JSON.parse(f.lastResult(c).content[0].text); return f.say("Queued two."); }]);
  assert.equal(receipt.state, "accepted");
  assert.equal(receipt.queued.length, 2);
  assert.equal(receipt.skipped_unavailable_count, 1);
});

test("a fill is never the same song twice, nor one already in Spotify's queue", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidong", queue: ["simLeiQiao"] });
  const ref = (c, title) => JSON.parse(f.lastResult(c).content[0].text).items.find(item => item.name === title)?.item_ref_id;
  let qianGua, tuRan, leiQiao;
  await f.prompt("搜一下伍佰", [f.call("moondog_spotify_search", { query: "伍佰", limit: 10 }),
    c => { qianGua = ref(c, "牽掛"); tuRan = ref(c, "突然的自我"); leiQiao = ref(c, "淚橋"); return f.say("找到了。"); }]);
  const errors = [];
  await f.prompt("把伍佰的三首歌加到队列里", [
    f.call("moondog_spotify_queue_batch", { item_refs: [qianGua], count: 3 }),
    f.call("moondog_spotify_queue_add", { item_ref_id: tuRan }),
    c => { return f.call("moondog_spotify_queue_add", { item_ref_id: tuRan }); },
    c => { errors.push(f.lastResult(c).isError); return f.call("moondog_spotify_queue_add", { item_ref_id: leiQiao }); },
    c => { errors.push(f.lastResult(c).isError); return f.say("好。"); }]);
  assert.deepEqual(f.spotify.state.queue.map(track => track.id), ["simLeiQiao", "simQianGua", "simTuRanDeZiWo"]);
  assert.deepEqual(errors, [true, true], "the same song again, and a song already queued, are refused");
});

test("a fill keeps an unheard-only request: a known song is not queued", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidong" });
  const ref = (c, title) => JSON.parse(f.lastResult(c).content[0].text).items.find(item => item.name === title)?.item_ref_id;
  let qianGua, tuRan;
  await f.prompt("搜一下伍佰", [f.call("moondog_spotify_search", { query: "伍佰", limit: 10 }),
    c => { qianGua = ref(c, "牽掛"); tuRan = ref(c, "突然的自我"); return f.say("找到了。"); }]);
  f.application.domainServices = { ...(f.application.domainServices ?? {}), isKnownDiscoveryTrack: track => track.providerTrackId === "spotify:track:simTuRanDeZiWo" };
  let refused;
  await f.prompt("把两首我没听过的伍佰的歌加到队列里", [
    f.call("moondog_spotify_queue_batch", { item_refs: [qianGua], count: 2 }),
    f.call("moondog_spotify_queue_add", { item_ref_id: tuRan }),
    c => { refused = f.lastResult(c); return f.say("ok"); }]);
  assert.ok(!f.spotify.state.queue.some(track => track.id === "simTuRanDeZiWo"));
  assert.equal(refused.isError, true);
});

test("an accepted fill is part of the retained queue receipt", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidong" });
  const ref = (c, title) => JSON.parse(f.lastResult(c).content[0].text).items.find(item => item.name === title)?.item_ref_id;
  let qianGua, tuRan;
  await f.prompt("搜一下伍佰", [f.call("moondog_spotify_search", { query: "伍佰", limit: 10 }),
    c => { qianGua = ref(c, "牽掛"); tuRan = ref(c, "突然的自我"); return f.say("找到了。"); }]);
  await f.prompt("把伍佰的牵挂和突然的自我加到队列里", [
    f.call("moondog_spotify_queue_batch", { item_refs: [qianGua], count: 2 }),
    f.call("moondog_spotify_queue_add", { item_ref_id: tuRan }), f.say("都加好了。")]);
  const receipt = f.application.spotifyQueueRequest?.receipt;
  assert.deepEqual(receipt.queued.map(track => track.title), ["牽掛", "突然的自我"]);
  assert.equal(receipt.queued_count, 2);
  assert.equal(receipt.shortfall, 0);
});

test("a same-title song by another artist can fill a short batch, and an interrupted reply reports no false shortfall", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidong" });
  const ref = (c, name) => JSON.parse(f.lastResult(c).content[0].text).items.find(item => item.name === name)?.item_ref_id;
  let studio, live;
  await f.prompt("搜一下挪威的森林", [f.call("moondog_spotify_search", { query: "挪威的森林", limit: 10 }),
    c => { studio = ref(c, "挪威的森林"); live = ref(c, "挪威的森林 - Live"); return f.say("找到了。"); }]);
  const result = await f.prompt("把两首挪威的森林加到队列里", [
    f.call("moondog_spotify_queue_batch", { item_refs: [studio], count: 2 }),
    f.call("moondog_spotify_queue_add", { item_ref_id: live }),
    () => { throw new Error("The model stream broke after the writes."); }]);
  assert.deepEqual(f.spotify.state.queue.map(track => track.id), ["simNuoWeiDeSenLin", "simNuoWeiLive"]);
  assert.equal(result.status, "interrupted");
  assert.match(result.text, /请求 2 首；Spotify 已接受 2 首。/u);
  assert.doesNotMatch(result.text, /还差/u);
});

test("a fill works when the queue phrasing was not recognized, as long as the batch named its count", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidong" });
  const ref = (c, title) => JSON.parse(f.lastResult(c).content[0].text).items.find(item => item.name === title)?.item_ref_id;
  let qianGua, tuRan;
  await f.prompt("busca canciones de Wu Bai", [f.call("moondog_spotify_search", { query: "伍佰", limit: 10 }),
    c => { qianGua = ref(c, "牽掛"); tuRan = ref(c, "突然的自我"); return f.say("Listo."); }]);
  await f.prompt("Pon dos canciones de Wu Bai en la cola", [
    f.call("moondog_spotify_queue_batch", { item_refs: [qianGua], count: 2 }),
    f.call("moondog_spotify_queue_add", { item_ref_id: tuRan }), f.say("Hecho.")]);
  assert.deepEqual(f.spotify.state.queue.map(track => track.id), ["simQianGua", "simTuRanDeZiWo"]);
});

test("a fill by track_ref_id is recognized like one by item_ref_id", async t => {
  const f = fixture(t, { active: "simMac", playing: "simBeidong" });
  const ref = (c, title) => JSON.parse(f.lastResult(c).content[0].text).items.find(item => item.name === title)?.track_ref_id;
  let qianGua, tuRan;
  await f.prompt("搜一下伍佰", [f.call("moondog_spotify_search", { query: "伍佰", limit: 10 }),
    c => { qianGua = ref(c, "牽掛"); tuRan = ref(c, "突然的自我"); return f.say("找到了。"); }]);
  await f.prompt("把伍佰的牵挂和突然的自我加到队列里", [
    f.call("moondog_spotify_queue_batch", { item_refs: [qianGua], count: 2 }),
    f.call("moondog_spotify_queue_add", { track_ref_id: tuRan }), f.say("都加好了。")]);
  assert.deepEqual(f.spotify.state.queue.map(track => track.id), ["simQianGua", "simTuRanDeZiWo"]);
});
