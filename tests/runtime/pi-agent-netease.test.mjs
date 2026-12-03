import assert from "node:assert/strict";
import test from "node:test";

import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createNeteasePlayer } from "../../src/integrations/netease/ncm-cli-player.mjs";
import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { openEphemeralListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";

// A stand-in ncm-cli that is signed in (or not), finds two recordings of 稻香, and plays at once.
function netease({ signedIn = true } = {}) {
  const calls = [];
  const records = [
    { id: "1D71F87C34BD42F6F13574EB6AFA8516", originalId: 3441643322, name: "稻香", artists: [{ name: "Jay" }], album: { name: "稻香" },
      duration: 198_000, coverImgUrl: "http://p1.music.126.net/cover.jpg", visible: true },
    { id: "81804C7DB01B6A0CB44E9AE685E829AA", originalId: 1868553, name: "稻香", artists: [{ name: "周杰伦" }], album: { name: "魔杰座" },
      duration: 223_000, coverImgUrl: "http://p1.music.126.net/other.jpg", visible: false },
  ];
  const state = { status: "playing", title: "稻香 - Jay", position: 2, duration: 198, currentIndex: 0, queueLength: 0 };
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "login") return signedIn ? { success: true, message: "已登录实名账号" } : { success: false, message: "未登录" };
    if (args[0] === "search") return { code: 200, data: { records: args[3].includes("稻香") ? records : [] } };
    if (args[0] === "state") return { success: true, state };
    if (args[0] === "play") state.position = 0;
    return { success: true };
  };
  return { player: createNeteasePlayer({ run, wait: async () => {} }), calls, state };
}

function runtimeFor(app) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  return { faux, runtime: new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" }) };
}

const systemText = (context) => [context.systemPrompt, ...context.messages.filter((message) => message.role === "system").map((message) => JSON.stringify(message))].join("\n");
const toolIds = (app) => app.agentCapabilityDescriptors().map((descriptor) => descriptor.capability_id).filter((id) => id.startsWith("netease."));

test("NetEase's tools exist only while it is the chosen service and ncm-cli is signed in", async () => {
  const ready = netease();
  await ready.player.check();
  const preview = { play: async () => {} };
  const chosen = new MoondogApplication({ neteasePlayer: ready.player, playbackService: "netease", musicPreviewPlayer: preview });
  assert.deepEqual(toolIds(chosen).sort(), ["netease.control", "netease.now_playing", "netease.play", "netease.search"]);
  assert.equal(chosen.musicPreviewReady(), false, "Apple Music previews do not play beside NetEase");

  assert.deepEqual(toolIds(new MoondogApplication({ neteasePlayer: ready.player, playbackService: "apple_music" })), []);

  const signedOut = netease({ signedIn: false });
  await signedOut.player.check();
  const waiting = new MoondogApplication({ neteasePlayer: signedOut.player, playbackService: "netease" });
  assert.deepEqual(toolIds(waiting), []);
  assert.equal(waiting.toolsStatus().capabilities.find((capability) => capability.id === "netease.play").blocked_by, "netease_not_ready");
});

test("a request to play goes to NetEase, which plays only a playable recording and keeps covers with the host", async () => {
  const { player, calls } = netease();
  await player.check();
  const app = new MoondogApplication({ importsRoot: "/private/moondog-synthetic-missing-source", neteasePlayer: player, playbackService: "netease" });
  const { faux, runtime } = runtimeFor(app);
  faux.setResponses([
    (context) => {
      const prompt = systemText(context);
      assert.match(prompt, /NetEase Music \(网易云音乐\)/u);
      assert.match(prompt, /most often a copyright limit/u);
      assert.doesNotMatch(prompt, /moondog_music_preview/u);
      return fauxAssistantMessage([fauxToolCall("moondog_netease_play", {
        songs: [{ title: "稻香", artist: "周杰伦" }, { title: "Bohemian Rhapsody", artist: "Queen" }], user_intent: "想听稻香",
      })], { stopReason: "toolUse" });
    },
    (context) => {
      const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === "moondog_netease_play");
      assert.equal(result.isError, false, result.content[0].text);
      const value = JSON.parse(result.content[0].text);
      assert.equal(value.result, "playing");
      assert.deepEqual(value.songs.map((song) => [song.title, song.artists, song.other_artist]), [["稻香", ["Jay"], true]]);
      assert.deepEqual(value.not_found, [{ title: "Bohemian Rhapsody", artist: "Queen" }]);
      assert.doesNotMatch(result.content[0].text, /126\.net/u, "the cover address stays with the host");
      return fauxAssistantMessage([fauxText("网易云上周杰伦的原版放不了，多半是版权原因；现在放的是 Jay 翻唱的《稻香》。")]);
    },
  ]);
  await runtime.prompt("播放周杰伦的稻香");
  assert.ok(calls.some((args) => args[0] === "play" && args.includes("1D71F87C34BD42F6F13574EB6AFA8516")));
  assert.ok(!calls.some((args) => args.includes("81804C7DB01B6A0CB44E9AE685E829AA")), "the unplayable original is never sent");
  assert.ok(calls.some((args) => args[0] === "search" && args.at(-1) === "想听稻香"), "only the short intent goes to NetEase");
});

test("the next host turn retains missed, started and queued NetEase recordings with the actual cover artist", async t => {
  const { player, calls } = netease();
  await player.check();
  const app = new MoondogApplication({ importsRoot: "/moondog-fictional-no-imports", neteasePlayer: player, playbackService: "netease" });
  t.after(async () => { await player.stop(); app.close(); });
  const { faux, runtime } = runtimeFor(app);
  const play = (songs, mode = "play") => fauxAssistantMessage([fauxToolCall("moondog_netease_play",
    { songs, mode, user_intent: "Play the requested songs." })], { stopReason: "toolUse" });
  const say = text => fauxAssistantMessage([fauxText(text)]);
  const retained = context => {
    const previous = context.messages.findLast(message => message.role === "toolResult" && message.toolName === "moondog_netease_play");
    // Historical results keep neither the raw provider receipt nor any IDs for another write.
    assert.equal(previous.details, undefined);
    return JSON.parse(previous.content[0].text);
  };
  const original = { title: "稻香", artist: "周杰伦" };
  const singer = { title: "稻香", artist: "Jay" };
  const song = (position, cover = false) => ({ position, title: "稻香", artist_credit: "Jay", ...(cover ? { other_artist: true } : {}) });
  faux.setResponses([play([{ title: "Missing Song", artist: "Fictional Artist" }]), say("I could not find that song.")]);
  assert.equal((await runtime.prompt("Play Missing Song by Fictional Artist.")).status, "completed");
  assert.equal(calls.some(args => args[0] === "play"), false);

  faux.setResponses([context => {
    assert.deepEqual(retained(context), { result: "none", accepted_count: 0, not_found_count: 1 });
    return play([original]);
  }, say("The cover by Jay is playing.")]);
  assert.equal((await runtime.prompt("Play 稻香 by 周杰伦.")).status, "completed");

  faux.setResponses([context => {
    assert.deepEqual(retained(context), { result: "playing", accepted_count: 1, songs: [song(1, true)] });
    return play([singer, singer, singer, original, original], "queue");
  }, say("Added to the queue.")]);
  assert.equal((await runtime.prompt("Queue another set.")).status, "completed");

  faux.setResponses([context => {
    assert.deepEqual(retained(context), { result: "queued", accepted_count: 5, songs: [song(1), song(4, true), song(5, true)] });
    return say("Five were queued.");
  }]);
  assert.equal((await runtime.prompt("Which recordings went in the queue?")).status, "completed");
  assert.equal(calls.filter(args => args[0] === "play").length, 1);
});

test("a new conversation can explain why it left another NetEase queue playing", async () => {
  const { player, calls } = netease();
  await player.check();
  const app = new MoondogApplication({ neteasePlayer: player, playbackService: "netease" });
  const { faux, runtime } = runtimeFor(app);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_netease_play", { mode: "queue",
      songs: [{ title: "稻香", artist: "Jay" }], user_intent: "add one more song" })], { stopReason: "toolUse" }),
    context => {
      const result = context.messages.find(message => message.role === "toolResult");
      const value = JSON.parse(result.content[0].text);
      assert.equal(value.result, "none");
      assert.equal(value.reason, "external_playback");
      assert.deepEqual(value.songs, []);
      return fauxAssistantMessage([fauxText("Another player owns this NetEase queue. Your song is still playing.")]);
    },
  ]);
  await runtime.prompt("Queue 稻香 by Jay after what is playing.");
  assert.equal(calls.some(args => args[0] === "play"), false);
});

test("replaying the NetEase recording the listener is hearing adds no second suggestion, Like or adoption", async (t) => {
  const { player, calls, state } = netease();
  await player.check();
  const store = await openEphemeralListeningHistoryStore();
  const domain = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId: store.localSubjectId({ create: true }) });
  const app = new MoondogApplication({ importsRoot: "/private/moondog-synthetic-missing-source", neteasePlayer: player,
    playbackService: "netease", domainServices: domain });
  t.after(async () => { await player.stop(); await app.close(); store.close(); });
  const { faux, runtime } = runtimeFor(app);
  const song = { title: "稻香", artist: "Jay" };
  const id = "1D71F87C34BD42F6F13574EB6AFA8516";
  const play = () => fauxAssistantMessage([fauxToolCall("moondog_netease_play", { songs: [song], user_intent: "start this song" })], { stopReason: "toolUse" });
  const receipt = (context, name) => JSON.parse(context.messages.findLast(message => message.role === "toolResult" && message.toolName === name).content[0].text);
  const accepted = context => {
    const result = receipt(context, "moondog_netease_play");
    assert.deepEqual([result.result, result.songs[0].id], ["playing", id]);
    return fauxAssistantMessage([fauxText("Playing it.")]);
  };
  faux.setResponses([play(), accepted]);
  assert.equal((await runtime.prompt("Pick one song for me and play it.")).status, "completed");
  state.position = 6;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_listening_now", {})], { stopReason: "toolUse" }),
    context => {
      const now = receipt(context, "moondog_listening_now");
      assert.deepEqual([now.active, now.sources[0].song.title, now.sources[0].position_seconds], ["netease", song.title, 6]);
      return play();
    }, accepted,
  ]);
  assert.equal((await runtime.prompt("Play that song again.")).status, "completed");
  assert.equal(calls.filter(args => args[0] === "play").length, 2);
  const [history] = domain.moondogSuggestionHistory([{ title: song.title, artists: [song.artist], providerTrackId: `netease:${id}` }]);
  assert.deepEqual([history.times, history.adopted, domain.listenerChoices().total], [1, false, 0]);
});

test("a NetEase set gets the host's mix line under the reply, and one song gets none", async () => {
  const recorded = [];
  const player = {
    ready: () => true, check: async () => {}, search: async () => [], nowPlaying: async () => ({ state: "stopped" }),
    play: async ({ items }) => ({ mode: "playing", songs: items.map((item, index) => ({ id: `fictional${index}`, title: item.title, artists: [item.artist] })) }),
  };
  const app = new MoondogApplication({ importsRoot: "/private/moondog-synthetic-missing-source", neteasePlayer: player, playbackService: "netease",
    domainServices: {
      filterDiscoveryTracks: (tracks) => tracks,
      listeningMix: (tracks) => tracks.map((track) => track.title === "Glass Harbor" ? "familiar" : "new"),
      recordMoondogSuggestions: (entries) => recorded.push(...entries),
    } });
  const { faux, runtime } = runtimeFor(app);
  const play = (songs) => fauxAssistantMessage([fauxToolCall("moondog_netease_play", { songs, user_intent: "something for tonight" })], { stopReason: "toolUse" });
  faux.setResponses([
    play([{ title: "Glass Harbor", artist: "The Lanterns" }, { title: "Night Ferry", artist: "Mira Vale" }]),
    (context) => {
      const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === "moondog_netease_play");
      assert.deepEqual(JSON.parse(result.content[0].text).mix, { familiar: 1, returning: 0, heard: 0, known_artist: 0, new: 1 });
      return fauxAssistantMessage([fauxText("Two songs for tonight.")]);
    },
  ]);
  const set = await runtime.prompt("play me something for tonight");
  assert.equal(set.text, "Two songs for tonight.\n\nThe mix: 1 you know well, 1 new to you.");
  assert.deepEqual(recorded.map((entry) => [entry.title, entry.mixSlot]), [["Glass Harbor", "familiar"], ["Night Ferry", "new"]]);

  faux.setResponses([play([{ title: "Night Ferry", artist: "Mira Vale" }]), fauxAssistantMessage([fauxText("Playing it.")])]);
  assert.equal((await runtime.prompt("play Night Ferry by Mira Vale")).text, "Playing it.");
  assert.equal(recorded.length, 2, "a song the listener named stays out of Moondog's ledger");
});
