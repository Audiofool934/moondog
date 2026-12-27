import assert from "node:assert/strict";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";

import { runWindowRoom } from "../../app/window-room.mjs";
import { createNeteasePlayer } from "../../src/integrations/netease/ncm-cli-player.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { prepareSpotifyQuickImport, commitSpotifyQuickImport } from "../../src/profile/history-import.mjs";
import { openEphemeralListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";

const record = (id, name, artist, visible, seconds = 198) => ({
  id, originalId: Number.parseInt(id.slice(0, 6), 16), name, artists: [{ name: artist }], album: { name: `${name} album` },
  duration: seconds * 1000, coverImgUrl: "http://p1.music.126.net/cover.jpg", visible,
});
const SONGS = [
  record("1D71F87C34BD42F6F13574EB6AFA8516", "稻香", "Jay", true),
  record("81804C7DB01B6A0CB44E9AE685E829AA", "稻香", "周杰伦", false),
  record("FC9E6A32E6C9F52C40D07E85B076B329", "稻香(治愈版)", "街道办GDC", true, 121),
];
const queueSongs = [
  record("FA01", "Slipway", "Harbor Wrens", true),
  record("FA02", "Paper Current", "Orchard Bell", true),
  record("FA03", "Tidal Ink", "Lantern Finch", true),
];

// A stand-in ncm-cli whose player behaves like the real one: play loads the song one state read
// later, seek moves it, a paused song reads as stopped with its title, and a song stops at its end.
function fakeCli({ search = SONGS } = {}) {
  const byId = new Map(search.map((song) => [song.id, song]));
  const calls = [];
  const player = { song: null, status: "stopped", position: 0, loading: 0 };
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "search") return { code: 200, data: { records: search } };
    if (args[0] === "login") return { success: true, message: "已登录实名账号" };
    if (args[0] === "play") { Object.assign(player, { song: byId.get(args[3]), status: "stopped", position: 0, loading: 1 }); return {}; }
    if (args[0] === "pause") player.status = "stopped";
    if (args[0] === "resume") player.status = "playing";
    if (args[0] === "seek") player.position = Number(args[1]);
    if (args[0] === "stop") Object.assign(player, { song: null, status: "stopped", position: 0 });
    if (args[0] === "state") {
      if (player.loading && !--player.loading) player.status = "playing";
      if (!player.song) return { success: true, state: { status: "stopped", position: 0, currentIndex: 0, queueLength: 0 } };
      if (player.status === "playing" && player.position >= player.song.duration / 1000) player.status = "stopped";
      return { success: true, state: { status: player.status, title: `${player.song.name} - ${player.song.artists[0].name}`, position: player.position,
        duration: player.song.duration / 1000, currentIndex: 0, queueLength: 0 } };
    }
    return { success: true };
  };
  return { run, calls, player };
}
const plays = (calls) => calls.filter((args) => args[0] === "play").map((args) => args[3]);

test("search keeps NetEase's playable mark, serves covers over https and sends only a short intent", async () => {
  const { run, calls } = fakeCli();
  const player = createNeteasePlayer({ run, wait: async () => {} });
  const songs = await player.search({ query: "稻香", limit: 3, intent: "  听 一首\n稻香  " });
  assert.deepEqual(songs.map((song) => song.playable), [true, false, true]);
  assert.equal(songs[0].image, "https://p1.music.126.net/cover.jpg");
  assert.deepEqual(calls[0], ["search", "song", "--keyword", "稻香", "--limit", "3", "--userInput", "听 一首 稻香"]);
});

test("play picks the exact title by another artist over a longer title, and never sends an unplayable one", async () => {
  const { run, calls } = fakeCli();
  const player = createNeteasePlayer({ run, wait: async () => {} });
  const result = await player.play({ items: [{ title: "稻香", artist: "周杰伦" }, { title: "Bohemian Rhapsody", artist: "Queen" }], intent: "播放稻香" });
  assert.equal(result.mode, "playing");
  assert.deepEqual(result.songs.map((song) => [song.title, song.other_artist]), [["稻香", true]]);
  assert.deepEqual(result.not_found, [{ title: "Bohemian Rhapsody", artist: "Queen" }]);
  assert.ok(!calls.some((args) => args.includes("81804C7DB01B6A0CB44E9AE685E829AA")));
  player.stop();
});

test("a named NetEase follow-up keeps the playing song when only an unrelated title shares its prefix", async t => {
  const name = "Nila Vale";
  const rows = [
    record("FA10", "Warm Lamps", name, true),
    record("FA11", "Pineapple Radio", name, true),
    record("FA12", "Pine Mountain", name, true),
    record("FA13", "Pine (Another Story)", name, true),
    record("FA14", "Quiet Brick", "Willow Bell", true),
    record("FA15", "Quiet Brick", name, true),
    { ...record("FA16", "Quiet Brick", name, true), artists: [{ name }, { name: "Briar Key" }] },
  ];
  const { run, calls } = fakeCli({ search: rows });
  const order = [];
  let systemPlaying = true;
  const player = createNeteasePlayer({ run: async args => {
    if (["search", "play"].includes(args[0])) order.push(args[0]);
    return run(args);
  }, wait: async () => {} });
  await player.check();
  const app = new MoondogApplication({ importsRoot: "/moondog-synthetic-missing-source", neteasePlayer: player, playbackService: "netease",
    musicApp: { nowPlaying: async () => ({ state: systemPlaying ? "playing" : "paused" }),
      pause: async () => { systemPlaying = false; order.push("pause other player"); } },
  });
  const faux = fauxProvider(), models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  t.after(async () => { await player.stop(); app.close(); });
  const ask = async (request, title, artist) => {
    let receipt;
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("moondog_netease_play", { songs: [{ title, artist }], user_intent: "Play the requested song." })], { stopReason: "toolUse" }),
      context => {
        const tool = context.messages.findLast(message => message.role === "toolResult");
        assert.equal(tool.isError, false, tool.content[0].text);
        receipt = JSON.parse(tool.content[0].text);
        return fauxAssistantMessage([fauxText("Fictional reply.")]);
      },
    ]);
    assert.equal((await runtime.prompt(request)).status, "completed");
    return receipt;
  };

  await ask("Play Warm Lamps by Nila Vale.", "Warm Lamps", name);
  assert.deepEqual(order, ["search", "pause other player", "play"]);
  order.length = 0;
  systemPlaying = true;
  const missing = await ask("Now play Pine by Nila Vale.", "Pine", name);
  assert.equal(missing.result, "none");
  assert.deepEqual(missing.not_found, [{ title: "Pine", artist: name }]);
  assert.deepEqual(missing.songs, []);
  assert.equal(systemPlaying, true);
  assert.deepEqual(order, ["search"]);
  assert.deepEqual(plays(calls), ["FA10"]);
  assert.equal((await player.nowPlaying()).song.title, "Warm Lamps");

  order.length = 0;
  const joint = await ask("Try Quiet Brick by Nila Vale and Briar Key.", "Quiet Brick", "Nila Vale & Briar Key");
  assert.deepEqual(joint.songs[0].artists, [name, "Briar Key"]);
  assert.equal(joint.songs[0].other_artist, undefined);
  assert.deepEqual(plays(calls), ["FA10", "FA16"]);
  assert.deepEqual(order, ["search", "pause other player", "play"]);
});

test("stopping a reply, clearing NetEase or choosing another service during lookup never starts a late handoff", async t => {
  const { run, calls } = fakeCli({ search: queueSongs });
  let lookup;
  let playerRead;
  let pauses = 0;
  const player = createNeteasePlayer({ run: async args => {
    if (lookup && args[0] === "search") { lookup.entered.resolve(); await lookup.release.promise; }
    return run(args);
  }, wait: async () => {} });
  await player.check();
  const app = new MoondogApplication({ importsRoot: "/moondog-synthetic-missing-source", neteasePlayer: player, playbackService: "netease",
    musicApp: { nowPlaying: async () => {
      if (playerRead) { playerRead.entered.resolve(); await playerRead.release.promise; }
      return { state: "playing" };
    }, pause: async () => { pauses++; } },
  });
  t.after(async () => { lookup?.release.resolve(); playerRead?.release.resolve(); await player.stop(); app.close(); });
  const items = [{ title: "Slipway", artist: "Harbor Wrens" }];
  const faux = fauxProvider(), models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  faux.setResponses([fauxAssistantMessage([fauxToolCall("moondog_netease_play", {
    songs: items, user_intent: "Play the requested song.",
  })], { stopReason: "toolUse" })]);
  lookup = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
  const reply = runtime.prompt("Play Slipway by Harbor Wrens.");
  await lookup.entered.promise;
  runtime.abort();
  lookup.release.resolve();
  assert.equal((await reply).status, "aborted");

  for (const cancel of [() => player.stop(), () => app.playbackSelection.set("apple_music")]) {
    lookup = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
    const pending = assert.rejects(app.playNetease({ items }), { name: "AbortError" });
    await lookup.entered.promise;
    const stopping = cancel();
    lookup.release.resolve();
    await stopping;
    await pending;
  }
  lookup = null;
  app.playbackSelection.set("netease");
  // Cancellation during the other player's status read must also get there before its pause.
  playerRead = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
  const controller = new AbortController();
  const handoff = assert.rejects(app.playNetease({ items }, { signal: controller.signal }), { name: "AbortError" });
  await playerRead.entered.promise;
  controller.abort();
  playerRead.release.resolve();
  await handoff;
  playerRead = null;
  assert.equal(pauses, 0);
  assert.deepEqual(plays(calls), []);
  assert.equal((await app.playNetease({ items })).mode, "playing");
  assert.equal(pauses, 1);
  assert.deepEqual(plays(calls), [queueSongs[0].id]);
});

test("NetEase recognizes a labeled edition or cover while keeping unrelated and unavailable titles distinct", async t => {
  const rows = [
    record("FB01", "月桥来信", "云窗", true), record("FB02", "月桥（治愈版）", "云窗", true),
    record("FB03", "Reed Line", "Nila Vale", true), record("FB04", "Reed", "Nila Vale", false), record("FB05", "Reed", "Willow Bell", true),
    record("FB06", "Keys", "Nila Vale", false), record("FB07", "Keys and Stars", "Nila Vale", true),
    record("FB08", "North Pier (Live) - 2020 Remaster", "Briar Key", true),
    record("FB09", "Signal【Rooftop Remix】", "Willow Bell", true),
  ];
  const { run, calls } = fakeCli({ search: rows });
  const player = createNeteasePlayer({ run, wait: async () => {} });
  t.after(() => player.stop());
  const result = await player.play({ items: [
    { title: "月桥", artist: "云窗" }, { title: "Reed", artist: "Nila Vale" }, { title: "Keys", artist: "Nila Vale" },
  ] });
  assert.deepEqual(result.songs.map(song => [song.id, song.other_artist]), [["FB02", false], ["FB05", true]]);
  assert.deepEqual(result.unplayable, [{ title: "Keys", artists: ["Nila Vale"] }]);
  assert.deepEqual(result.not_found, []);
  assert.deepEqual(plays(calls), ["FB02"]);
  assert.equal((await player.find({ title: "North Pier (Live)", artist: "Briar Key" })).id, "FB08");
  assert.equal(await player.find({ title: "North Pier (Acoustic)", artist: "Briar Key" }), null);
  assert.equal((await player.find({ title: "Signal", artist: "Willow Bell" })).id, "FB09");
});

test("an unavailable Library recording never starts its playable cover or disturbs the current player", async () => {
  const { run, calls, player: current } = fakeCli();
  const player = createNeteasePlayer({ run, wait: async () => {} });
  Object.assign(current, { song: queueSongs[0], status: "playing", position: 37 });
  const result = await player.play({ library: true, items: [{ title: "稻香", artist: "周杰伦" }],
    beforePlay: () => assert.fail("an unavailable recording must leave the current player alone") });
  assert.deepEqual([result.mode, result.songs, result.unplayable, result.not_found], ["none", [], [{ title: "稻香", artists: ["周杰伦"] }], []]);
  assert.deepEqual(calls.map(args => args[0]), ["search"]);
  assert.deepEqual([current.song, current.status, current.position], [queueSongs[0], "playing", 37]);
});

test("Library matches exact titles and credited artists against retained original or encrypted IDs", async t => {
  const title = "Paper Current";
  const artist = "Orchard Bell";
  const alternate = record("FA10", title, artist, true);
  const original = { ...record("FA11", title, artist, true), artists: [{ name: artist }, { name: "Lantern Finch" }] };
  const tribute = record("FA12", title, `${artist} Tribute`, true);
  const live = record("FA13", `${title} (Live)`, artist, true);
  const { run, calls } = fakeCli({ search: [alternate, tribute, live, original] });
  const player = createNeteasePlayer({ run, wait: async () => {} });
  t.after(() => player.stop());
  const items = [original.originalId, original.id, tribute.id, live.id].map(recordingId => ({ title, artist, recordingId }));
  items.push({ title, artist: "Lantern Finch" });
  items.push({ title, artist: `${artist} & Lantern Finch` }, { title, artist: `${artist} and Lantern Finch`, recordingId: alternate.id });
  const result = await player.play({ library: true, items });
  assert.deepEqual(result.songs.map(song => [song.id, song.other_artist]), Array.from({ length: 4 }, () => [original.id, false]));
  assert.equal(result.not_found.length, 3);
  assert.deepEqual(result.unplayable, []);
  assert.equal(calls.filter(args => args[0] === "search").length, items.length);
  assert.deepEqual(plays(calls), [original.id]);
  const stale = await player.play({ library: true, items: [{ id: tribute.id, title, artist }],
    beforePlay: () => assert.fail("a cached cover must not replace the queue") });
  assert.deepEqual([stale.mode, stale.songs, stale.not_found], ["none", [], [{ id: tribute.id }]]);
});

test("Moondog keeps the queue: one song plays, next plays the following one, previous goes back", async () => {
  const { run, calls, player: fake } = fakeCli();
  const player = createNeteasePlayer({ run, wait: async () => {} });
  const songs = await player.search({ query: "稻香" });
  await player.play({ items: [{ id: songs[0].id }, { id: songs[2].id }] });
  assert.deepEqual(plays(calls), [songs[0].id], "only the first song goes to the player");
  assert.ok(!calls.some((args) => args[0] === "queue"), "ncm-cli's own queue is never used");
  assert.deepEqual((await player.nowPlaying()).next.map((song) => song.title), ["稻香(治愈版)"]);
  await player.next();
  assert.equal((await player.nowPlaying()).song.title, "稻香(治愈版)");
  await assert.rejects(player.next(), /Nothing is queued after this song/u);
  fake.position = 1;
  await player.previous();
  assert.equal((await player.nowPlaying()).song.title, "稻香", "early in a song, previous goes to the one before");
  fake.position = 40;
  await player.previous();
  assert.equal(fake.position, 0, "later in a song, previous starts it again");
  await player.stop();
});

test("a queue request adds after the song playing, and plays when nothing is loaded", async () => {
  const { run, calls } = fakeCli();
  const player = createNeteasePlayer({ run, wait: async () => {} });
  const songs = await player.search({ query: "稻香" });
  // Only the queue that starts a song quiets the other players, just before it starts.
  let quieted = 0;
  const beforePlay = async () => { quieted += 1; };
  assert.equal((await player.play({ items: [{ id: songs[0].id }], mode: "queue", beforePlay })).mode, "playing");
  assert.equal((await player.play({ items: [{ id: songs[2].id }], mode: "queue", beforePlay })).mode, "queued");
  assert.equal(quieted, 1);
  assert.deepEqual(plays(calls), [songs[0].id]);
  assert.deepEqual((await player.nowPlaying()).next.map((song) => song.title), ["稻香(治愈版)"]);
  await player.stop();
});

test("a stale Up next click leaves another player playing when NetEase no longer has a queue", async t => {
  const { run, calls, player: live } = fakeCli({ search: queueSongs });
  const player = createNeteasePlayer({ run, wait: async () => {} });
  await player.check();
  const [first, next] = await player.search({ query: "fictional songs" });
  await player.play({ items: [first] });
  let otherPlaying = false;
  const suggestions = [];
  const app = new MoondogApplication({ importsRoot: "/moondog-synthetic-missing-source", neteasePlayer: player, playbackService: "netease",
    musicApp: { nowPlaying: async () => ({ state: otherPlaying ? "playing" : "stopped" }), pause() { otherPlaying = false; } },
    domainServices: { recordMoondogSuggestions(rows) { suggestions.push(...rows); } },
  });
  const runtime = { proposeNextSongs: (options) => app.upNextProposals(options, {
    choose: async () => [{ title: next.title, artist: next.artists[0] }],
  }) };
  const quit = new AbortController();
  const messages = [];
  let post;
  const port = { on(_event, fn) { post = data => fn({ data }); }, start() {} };
  const room = runWindowRoom({ application: app, runtime }, { port, send: message => messages.push(message), quit: quit.signal });
  t.after(async () => { quit.abort(); await room; app.close(); await player.stop(); });
  await post({ type: "up-next-proposals", key: "current-song", where: "netease", playing: first });
  const [pick] = messages.findLast(message => message.type === "up-next-proposals").songs;
  assert.equal(pick.title, next.title);

  // The last song ended and another source started before the window's next player poll.
  Object.assign(live, { song: null, status: "stopped", position: 0 });
  otherPlaying = true;
  await post({ type: "up-next-queue", ref: pick.ref });
  assert.equal(messages.findLast(message => message.type === "up-next-queued").state, "not_playing");
  assert.deepEqual(plays(calls), [first.id]);
  assert.equal(otherPlaying, true);
  assert.deepEqual(suggestions, []);
  assert.equal(app.playbackService, "netease");

  const conversation = await app.playNetease({ items: [next], mode: "queue" });
  assert.equal(conversation.mode, "playing");
  assert.deepEqual(plays(calls), [first.id, next.id]);
  assert.equal(otherPlaying, false);
  assert.deepEqual(suggestions.map(row => row.action), ["netease.play"]);
});

test("a fresh room reads the shared daemon before its first queue request", async (t) => {
  const { run, calls } = fakeCli({ search: queueSongs });
  const owner = createNeteasePlayer({ run });
  const fresh = createNeteasePlayer({ run });
  t.after(() => Promise.all([owner.stop(), fresh.stop()]));
  const [first] = await owner.search({ query: "fictional" });
  const [, next] = await fresh.search({ query: "fictional" });
  await owner.play({ items: [first] });
  let quieted = 0;
  const append = (startIfIdle) => fresh.play({ items: [next], mode: "queue", startIfIdle, beforePlay: () => { quieted++; } });
  for (const startIfIdle of [true, false]) {
    const before = calls.length;
    const receipt = await append(startIfIdle);
    assert.deepEqual(calls.slice(before), [["state"]]);
    assert.equal(receipt.mode, startIfIdle ? "none" : "not_playing");
    assert.equal(receipt.reason, "external_playback");
    assert.deepEqual(receipt.songs, []);
  }
  assert.equal(quieted, 0);
  await owner.stop();
  const idle = await append(false);
  assert.equal(idle.mode, "not_playing");
  assert.equal(idle.reason, undefined);
  assert.equal((await append(true)).mode, "playing");
  assert.equal(quieted, 1);
  assert.deepEqual(plays(calls), [first.id, next.id]);
});

test("a Library append leaves an idle or externally replaced NetEase player alone and preserves a paused queue", async (t) => {
  const { run, calls, player: live } = fakeCli();
  const player = createNeteasePlayer({ run, wait: async () => {} });
  t.after(() => player.stop());
  const songs = await player.search({ query: "稻香" });
  const append = (song) => player.play({ items: [{ id: song.id }], mode: "queue", startIfIdle: false });
  const byOriginal = await player.find({ title: songs[2].title, artist: songs[2].artists[0], recordingId: songs[2].original_id });
  assert.equal(byOriginal.id, songs[2].id);
  assert.equal(await player.find({ title: songs[2].title, artist: songs[2].artists[0], recordingId: "other" }), null);
  assert.equal((await append(songs[2])).mode, "not_playing");
  assert.deepEqual(plays(calls), []);
  await player.play({ items: [{ id: songs[0].id }, { id: songs[2].id }] });
  await player.pause();
  live.position = 27;
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const app = new MoondogApplication({ libraryStore, neteasePlayer: player, playbackService: "netease" });
  app.neteaseReady = () => true;
  t.after(() => app.close());
  const { id } = libraryStore.savePlaylist({ name: "Night", entries: [{ title: songs[0].title, artist: songs[0].artists[0], refs: { netease_id: songs[0].original_id } }] });
  const request = { playlistId: id, entryId: libraryStore.playlist(id).entries[0].id, where: "netease" };
  assert.equal((await app.queueLibraryEntry(request)).state, "queued");
  const now = await player.nowPlaying();
  assert.deepEqual([now.song.id, now.state, now.position_ms, ...now.next.map((track) => track.id)],
    [songs[0].id, "paused", 27000, songs[2].id, songs[0].id]);
  live.song = { ...SONGS[0], artists: [{ name: "Another artist" }] };
  assert.equal((await append(songs[2])).mode, "not_playing");
  assert.deepEqual(plays(calls), [songs[0].id]);
});

test("when a song ends, the next queued one starts", async () => {
  const { run, calls, player: fake } = fakeCli();
  const player = createNeteasePlayer({ run, wait: async () => {}, keepAliveMs: 5 });
  const songs = await player.search({ query: "稻香" });
  await player.play({ items: [{ id: songs[0].id }, { id: songs[2].id }] });
  fake.position = 197;
  await new Promise((done) => setTimeout(done, 20));
  fake.position = 198;
  for (const deadline = Date.now() + 2000; plays(calls).length < 2;) {
    assert.ok(Date.now() < deadline, "the next song did not start");
    await new Promise((done) => setTimeout(done, 5));
  }
  assert.equal(plays(calls)[1], songs[2].id);
  await player.stop();
});

test("a recording started elsewhere cannot advance Moondog's old queue", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { run, calls, player: live } = fakeCli({ search: queueSongs });
  const player = createNeteasePlayer({ run, wait: async () => {} });
  t.after(() => player.stop());
  const [first, next] = await player.search({ query: "fictional" });
  await player.play({ items: [first, next] });
  const tick = async () => {
    t.mock.timers.tick(1500);
    await new Promise((resolve) => setImmediate(resolve));
  };
  // An outside player takes over with another recording of the same title.
  live.song = { ...queueSongs[0], artists: [{ name: "Ferry Rooks" }] };
  live.position = 197;
  await tick();
  const readsAfterTakeover = calls.length;
  live.position = 198;
  await tick();
  assert.equal(calls.length, readsAfterTakeover, "the old room stops polling the outside song");
  assert.deepEqual(plays(calls), [first.id]);
  assert.equal((await player.nowPlaying()).song.id, null);
  // The listener later starts the original recording themselves.
  Object.assign(live, { song: queueSongs[0], status: "playing", position: 0 });
  const later = await player.nowPlaying();
  assert.deepEqual(later.next, []);
  for (const startIfIdle of [true, false]) {
    const receipt = await player.play({ items: [next], mode: "queue", startIfIdle });
    assert.equal(receipt.mode, startIfIdle ? "none" : "not_playing");
    assert.deepEqual(receipt.songs, []);
  }
  assert.deepEqual(plays(calls), [first.id]);
});

test("a pending keepalive read cannot remove a queue the listener just replaced", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const cli = fakeCli({ search: queueSongs });
  const sampled = Promise.withResolvers();
  const release = Promise.withResolvers();
  let hold = false;
  const player = createNeteasePlayer({ run: async (args) => {
    const result = await cli.run(args);
    if (args[0] === "state" && hold) {
      hold = false;
      sampled.resolve();
      await release.promise;
    }
    return result;
  } });
  t.after(() => { release.resolve(); return player.stop(); });
  const [first, second, third] = await player.search({ query: "fictional" });
  await player.play({ items: [first, second] });
  cli.player.song = { ...queueSongs[0], artists: [{ name: "Ferry Rooks" }] };
  hold = true;
  t.mock.timers.tick(1500);
  await sampled.promise;
  const replaced = player.play({ items: [first, third] });
  await new Promise((resolve) => setImmediate(resolve));
  release.resolve();
  assert.equal((await replaced).mode, "playing");
  assert.deepEqual((await player.nowPlaying()).next.map((song) => song.id), [third.id]);
});

for (const startIfIdle of [true, false]) {
  test(`a ${startIfIdle ? "conversation" : "Library"} append returns only the songs it could queue`, async (t) => {
    const cli = fakeCli({ search: queueSongs });
    let changeOnRead = false;
    let avoidedId = null;
    const player = createNeteasePlayer({ run: async (args) => {
      const result = await cli.run(args);
      if (changeOnRead && args[0] === "state") avoidedId = queueSongs[1].id;
      return result;
    } });
    t.after(() => player.stop());
    const [first, blocked, kept] = await player.search({ query: "fictional" });
    await player.play({ items: [first] });
    changeOnRead = true;
    const result = await player.play({ items: [blocked, kept], mode: "queue", startIfIdle,
      allow: (song) => song.id !== avoidedId });
    assert.deepEqual({ mode: result.mode, songs: result.songs.map((song) => song.id), avoided: result.skipped_avoided_count },
      { mode: "queued", songs: [kept.id], avoided: 1 });
    assert.deepEqual((await player.nowPlaying()).next.map((song) => song.id), [kept.id]);
  });
}

test("pausing near the end keeps the current song, its position, and its queue", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { run, player: fake } = fakeCli({ search: queueSongs });
  const player = createNeteasePlayer({ run, wait: async () => {} });
  t.after(() => player.stop());
  const [first, next] = await player.search({ query: "fictional" });
  await player.play({ items: [first, next] });
  fake.position = 197.25;
  t.mock.timers.tick(1500);
  await new Promise((resolve) => setImmediate(resolve));
  await player.pause();
  t.mock.timers.tick(1500);
  await new Promise((resolve) => setImmediate(resolve));
  const paused = await player.nowPlaying();
  assert.equal(paused.state, "paused");
  assert.equal(paused.position_ms, 197_250);
  assert.equal(paused.song.id, first.id);
  assert.deepEqual(paused.next.map((song) => song.id), [next.id]);
  assert.equal(paused.song.duration_ms, 198_000);
  await player.stop();
  assert.equal((await player.nowPlaying()).state, "stopped");
});

test("an unplayable search result is reported, not played", async () => {
  const { run, calls } = fakeCli();
  const player = createNeteasePlayer({ run, wait: async () => {} });
  await player.search({ query: "稻香" });
  const result = await player.play({ items: [{ id: "81804C7DB01B6A0CB44E9AE685E829AA" }] });
  assert.equal(result.mode, "none");
  assert.equal(result.unplayable.length, 1);
  assert.deepEqual(plays(calls), []);
});

test("NetEase's own refusals become plain errors", async () => {
  const limited = createNeteasePlayer({ run: async () => ({ code: 429, message: "请求总量超限" }) });
  await assert.rejects(limited.search({ query: "稻香" }), { code: "netease_rate_limited" });
  const signedOut = createNeteasePlayer({ run: async () => ({ success: false, message: "未登录" }) });
  assert.equal((await signedOut.check()).state, "signed_out");
  assert.equal(signedOut.ready(), false);
});

test("ncm-cli commands never overlap, because two at once corrupt its files", async () => {
  let active = 0;
  let most = 0;
  const run = async (args) => {
    active += 1;
    most = Math.max(most, active);
    await new Promise((done) => setTimeout(done, 5));
    active -= 1;
    return args[0] === "search" ? { code: 200, data: { records: SONGS } } : { success: true, state: { status: "playing", title: "稻香 - Jay", currentIndex: 0 } };
  };
  const player = createNeteasePlayer({ run, wait: async () => {} });
  await Promise.all([player.search({ query: "稻香" }), player.nowPlaying(), player.pause(), player.nowPlaying()]);
  assert.equal(most, 1);
});

async function outcomeFixture(t, run = (daemon, args) => daemon.run(args)) {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: Date.UTC(2026, 6, 12, 18) });
  const records = queueSongs.map((song, index) => ({ ...song, duration: index === 0 ? 18_000 : 90_000 }));
  const daemon = fakeCli({ search: records });
  const player = createNeteasePlayer({ run: args => run(daemon, args), wait: async () => {} });
  await player.check();
  const store = await openEphemeralListeningHistoryStore();
  const subjectId = "419fd303-bcef-4497-b175-94acc40a4a63";
  const domainServices = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId });
  const app = new MoondogApplication({ importsRoot: "/moondog-fictional-missing-source", domainServices, neteasePlayer: player, playbackService: "netease" });
  t.after(async () => { await player.stop(); app.close(); store.close(); });
  // Public history groups repeated recordings together. Read the underlying rows to check each occurrence and its heard time.
  const ledger = store.listenerProfileStorage({ subjectId }).database.prepare(`SELECT title, outcome, heard_ms FROM moondog_suggestions s
    LEFT JOIN moondog_suggestion_outcomes USING(suggestion_id) ORDER BY s.rowid, observed_at`);
  const rows = () => ledger.all().map(({ title, outcome, heard_ms }) => [title, outcome, heard_ms]);
  const hear = async seconds => {
    for (let elapsed = 0; elapsed < seconds; elapsed += 1.5) {
      daemon.player.position += 1.5;
      t.mock.timers.tick(1500);
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  const songs = await app.searchNetease({ query: "fictional songs" });
  return { app, player, daemon, records, songs, rows, hear, store, subjectId };
}

test("Pi reports a refused first recording and attributes only its accepted successors", async t => {
  const attempts = [];
  const { app, player, songs: [first, second, third], rows, hear } = await outcomeFixture(t, (cli, args) => {
    if (args[0] === "play") {
      attempts.push(args[3]);
      if (args[3] === queueSongs[0].id) return { success: false, message: "当前歌曲暂无版权" };
    }
    return cli.run(args);
  });
  const faux = fauxProvider(), models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const songs = [first, second, third].map(song => ({ title: song.title, artist: song.artists[0] }));
  faux.setResponses([fauxAssistantMessage([fauxToolCall("moondog_netease_play", {
    songs: [...songs, { title: "Missing recording", artist: "Missing artist" }], user_intent: "Pick a short set.",
  })], { stopReason: "toolUse" }), context => {
    const receipt = JSON.parse(context.messages.at(-1).content[0].text);
    assert.equal(receipt.result, "playing");
    assert.deepEqual(receipt.songs.map(song => song.title), [second.title, third.title]);
    assert.deepEqual(receipt.unplayable.map(song => song.title), [first.title]);
    assert.deepEqual(receipt.not_found.map(song => song.title), ["Missing recording"]);
    return fauxAssistantMessage([fauxText(`Playing ${receipt.songs[0].title}. NetEase could not play ${receipt.unplayable[0].title}.`)]);
  }]);
  assert.match((await runtime.prompt("Choose a short set for me.")).text, /Playing Paper Current\. NetEase could not play Slipway/u);
  assert.deepEqual(attempts, [first.id, second.id]);
  assert.deepEqual((await player.nowPlaying()).next.map(song => song.id), [third.id]);
  const refused = await app.playNetease({ items: [first] });
  assert.deepEqual([refused.mode, refused.songs, refused.unplayable.map(song => song.title)], ["none", [], [first.title]]);
  assert.deepEqual((await player.nowPlaying()).next.map(song => song.id), [third.id]);
  await hear(3);
  assert.equal((await app.controlSelectedPlayback("skip")).state, "skipped");
  assert.deepEqual(rows(), [[second.title, "skipped", 3000], [third.title, null, null]]);
});

for (const transition of ["natural end", "Next"]) {
  test(`a ${transition} passes a newly refused queue entry without recording it as heard`, async t => {
    const attempts = [];
    const { app, player, songs: [first, denied, last], rows, hear } = await outcomeFixture(t, (cli, args) => {
      if (args[0] === "play") {
        attempts.push(args[3]);
        if (args[3] === queueSongs[1].id) return { success: false, message: "This track is not available in your region." };
      }
      return cli.run(args);
    });
    assert.deepEqual((await app.playNetease({ items: [first, denied, last] })).songs.map(song => song.id), [first.id, denied.id, last.id]);
    const natural = transition === "natural end";
    await hear(natural ? 18 : 3);
    if (!natural) assert.equal((await app.controlSelectedPlayback("skip")).state, "skipped");
    assert.deepEqual(attempts, [first.id, denied.id, last.id]);
    assert.equal((await player.nowPlaying()).song.id, last.id);
    assert.deepEqual(rows(), [[first.title, natural ? "completed" : "skipped", natural ? 18000 : 3000],
      [denied.title, null, null], [last.title, null, null]]);
  });
}

test("a rate limit at the natural end waits for a new request", async t => {
  const attempts = [];
  const { app, songs, hear } = await outcomeFixture(t, (cli, args) => {
    if (args[0] === "play") {
      attempts.push(args[3]);
      if (args[3] === queueSongs[1].id) return { code: 429, message: "请求总量超限" };
    }
    return cli.run(args);
  });
  await app.playNetease({ items: songs });
  await hear(24);
  assert.deepEqual(attempts, [songs[0].id, songs[1].id]);
});

test("a rate limit, uncertain start, or changed player keeps the next recording from starting", async t => {
  for (const [kind, code] of [["limit", "netease_rate_limited"], ["outage", "netease_failed"], ["unknown", "netease_not_started"],
    ["external", "netease_transport_changed"], ["stop", "netease_transport_changed"]]) {
    const cli = fakeCli({ search: queueSongs });
    const attempts = [];
    const read = Promise.withResolvers(), release = Promise.withResolvers();
    let waiting = true;
    const player = createNeteasePlayer({ wait: async () => {}, run: async args => {
      if (args[0] === "play") {
        attempts.push(args[3]);
        if (kind === "limit") return { code: 429, message: "This track is unavailable" };
        if (kind === "outage") return { code: 503, message: "This track is unavailable" };
        if (kind === "unknown") return {};
        cli.player.song = kind === "external" ? queueSongs[2] : null;
        cli.player.status = kind === "external" ? "playing" : "stopped";
        return { success: false, message: "当前歌曲暂无版权" };
      }
      if (kind === "stop" && args[0] === "state" && waiting) { waiting = false; read.resolve(); await release.promise; }
      return cli.run(args);
    } });
    try {
      const [first, second] = await player.search({ query: "fictional songs" });
      const refused = assert.rejects(player.play({ items: [first, second] }), { code });
      if (kind === "stop") {
        await read.promise;
        const stopped = player.stop();
        release.resolve();
        await stopped;
      }
      await refused;
      // A player that names no song at all is asked for the same one again.
      assert.deepEqual(attempts, kind === "unknown" ? [first.id, first.id] : [first.id]);
      if (kind === "external") assert.equal((await player.nowPlaying()).song.title, queueSongs[2].name);
    } finally { release.resolve(); await player.stop(); }
  }
});

test("an unheard request leaves out a completed host pick but can play a saved or queued-only song", async t => {
  const { app, daemon, songs: [first, second, third], rows, hear, store, subjectId } = await outcomeFixture(t);
  const capturedAt = "2026-07-10T11:00:00.000Z";
  commitSpotifyQuickImport(store, prepareSpotifyQuickImport({ subjectId, capturedAt,
    page: { provider: "spotify", items: [{ played_at: "2026-07-10T09:00:00.000Z", context_type: "album",
      track: { id: "existing", name: "Birch Lines", artists: ["Tern Shade"], album: "Sleepy Eye", duration_ms: 180000 } }] },
    librarySnapshot: { saved_tracks: [{ id: "1111111111111111111111", name: third.title, artists: third.artists,
      album: third.album, added_at: capturedAt }], followed_artists: [], saved_albums: [], playlists: [], top_tracks: {}, top_artists: {} } }));
  app.beginPrompt({ text: "Play me two songs." });
  assert.equal((await app.playNetease({ items: [first, second] })).mix.new, 2);
  await hear(18);
  assert.deepEqual(rows(), [[first.title, "completed", 18000], [second.title, null, null]]);
  app.endPrompt();
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const call = (tool, input) => fauxAssistantMessage([fauxToolCall(tool, input)], { stopReason: "toolUse" });
  const result = context => JSON.parse(context.messages.filter(message => message.role === "toolResult").at(-1).content[0].text);
  let candidates, fresh;
  faux.setResponses([call("moondog_netease_search", { query: "fictional songs", user_intent: "unheard songs" }), context => {
    candidates = result(context);
    return call("moondog_netease_play", { songs: [{ id: first.id }, { title: first.title, artist: first.artists[0] },
      { id: third.id }, { id: second.id }], user_intent: "unheard songs" });
  }, context => {
    fresh = result(context);
    return fauxAssistantMessage([fauxText("Two songs.")]);
  }]);
  const turn = await runtime.prompt("Play two songs I haven't heard before.");
  assert.equal(turn.status, "completed", turn.text);
  assert.deepEqual(candidates.songs.map(song => song.id), [second.id, third.id]);
  assert.deepEqual(fresh.songs.map(song => song.id), [third.id, second.id]);
  assert.equal(fresh.skipped_known_count, 2);
  assert.equal(fresh.skipped_avoided_count, undefined);
  assert.equal(fresh.mix.new, 2);
  assert.deepEqual(plays(daemon.calls), [first.id, second.id, third.id]);
  assert.deepEqual(store.profileCatalog({ subjectId }).sections.history_tracks.map(track => track.label), ["Birch Lines"]);
  app.beginPrompt({ text: "Play me two songs." });
  const repeat = await app.playNetease({ items: [first, second] });
  assert.deepEqual(repeat.songs.map(song => song.id), [first.id, second.id]);
  assert.equal(repeat.mix.heard, 1);
  assert.equal(repeat.mix.new, 1);
});

test("selected NetEase transport advances its playing queue and can stop it while parked", async t => {
  const { app, player, daemon, songs: [first, second], rows, hear } = await outcomeFixture(t);
  await app.playNetease({ items: [first, second] });
  let otherReads = 0;
  app.musicApp = { async nowPlaying() { otherReads++; return { state: "stopped" }; } };
  await hear(6);
  await player.pause();
  assert.deepEqual(await app.controlSelectedPlayback("skip"), { service: "netease", state: "idle" });
  assert.deepEqual(plays(daemon.calls), [first.id]);
  await player.resume();
  assert.deepEqual(await app.controlSelectedPlayback("skip"), { service: "netease", state: "skipped" });
  assert.deepEqual(plays(daemon.calls), [first.id, second.id]);
  assert.deepEqual(rows(), [[first.title, "skipped", 6000], [second.title, null, null]]);
  assert.deepEqual(await app.controlSelectedPlayback("skip"), { service: "netease", state: "no_next" });
  await player.pause();
  assert.deepEqual(await app.controlSelectedPlayback("stop"), { service: "netease", state: "stopped" });
  assert.deepEqual(await app.controlSelectedPlayback("stop"), { service: "netease", state: "idle" });
  assert.deepEqual((await player.nowPlaying()).next, []);
  assert.equal(daemon.calls.filter(args => args[0] === "stop").length, 1);
  assert.equal(otherReads, 0);
});

test("selected NetEase transport leaves empty and foreign daemons alone and abandons a stale read", async t => {
  let changeOnRead;
  const { app, player, daemon, records, songs: [first, second] } = await outcomeFixture(t, async (cli, args) => {
    const reading = await cli.run(args);
    if (args[0] === "state") changeOnRead?.();
    return reading;
  });
  for (const song of [null, records[2]]) {
    await player.play({ items: [first, second] });
    Object.assign(daemon.player, { song, status: song ? "playing" : "stopped" });
    const before = daemon.calls.length;
    for (const command of ["skip", "stop"]) {
      assert.deepEqual(await app.controlSelectedPlayback(command), { service: "netease", state: "idle" });
    }
    assert.ok(daemon.calls.slice(before).every(args => args[0] === "state"));
    assert.equal(daemon.player.song, song);
  }
  await player.play({ items: [first, second] });
  const before = daemon.calls.length;
  changeOnRead = () => app.playbackSelection.set("spotify");
  assert.deepEqual(await app.controlSelectedPlayback("stop"), { service: "netease", state: "unavailable" });
  assert.deepEqual(daemon.calls.slice(before), [["state"]]);
  assert.equal(daemon.player.song.id, first.id);
});

for (const interruption of ["closed", "external", "none"]) {
  test(`a busy NetEase transport checks ownership again after an intervening search: ${interruption}`, async t => {
    const sampled = Promise.withResolvers(), releaseRead = Promise.withResolvers();
    const searching = Promise.withResolvers(), releaseSearch = Promise.withResolvers();
    let held = false;
    const { app, player, daemon, records, songs: [first, second] } = await outcomeFixture(t, async (cli, args) => {
      const response = await cli.run(args);
      if (held && args[0] === "state") { sampled.resolve(); await releaseRead.promise; }
      if (held && args[0] === "search") { searching.resolve(); await releaseSearch.promise; }
      return response;
    });
    await player.play({ items: [first, second] });
    const room = new AbortController();
    const before = daemon.calls.length;
    held = true;
    try {
      const action = app.controlSelectedPlayback(interruption === "closed" ? "skip" : "stop", { signal: room.signal });
      await sampled.promise;
      const search = player.search({ query: "another fictional song" });
      releaseRead.resolve();
      await searching.promise;
      await new Promise(resolve => setImmediate(resolve));
      if (interruption === "closed") room.abort();
      if (interruption === "external") daemon.player.song = records[2];
      held = false;
      releaseSearch.resolve();
      await search;
      const expected = { closed: "unavailable", external: "idle", none: "stopped" }[interruption];
      assert.deepEqual(await action, { state: expected, service: "netease" });
      const writes = daemon.calls.slice(before).filter(args => ["play", "stop"].includes(args[0]));
      assert.deepEqual(writes, interruption === "none" ? [["stop"]] : []);
    } finally { releaseRead.resolve(); releaseSearch.resolve(); }
  });
}

test("the terminal records a natural NetEase completion, an early Next and a later partial on their exact queue entries", async t => {
  const { app, daemon, songs: [first, second, third], rows, hear } = await outcomeFixture(t);
  assert.equal((await app.playNetease({ items: [first, second, third] })).mode, "playing");
  // A second offer of the first recording must not steal the first occurrence's outcome.
  assert.equal((await app.playNetease({ items: [first], mode: "queue" })).mode, "queued");
  await hear(18);
  assert.deepEqual(plays(daemon.calls), [first.id, second.id]);
  assert.deepEqual(rows(), [[first.title, "completed", 18_000], [second.title, null, null], [third.title, null, null], [first.title, null, null]]);
  await hear(6);
  await app.controlNetease({ action: "next" });
  await hear(33);
  await app.controlNetease({ action: "next" });
  assert.deepEqual(plays(daemon.calls), [first.id, second.id, third.id, first.id]);
  assert.deepEqual(rows(), [[first.title, "completed", 18_000], [second.title, "skipped", 6000], [third.title, "partial", 33_000], [first.title, null, null]]);
  await hear(18);
  assert.deepEqual(rows().filter(([title]) => title === first.title), [[first.title, "completed", 18_000], [first.title, "completed", 18_000]]);
});

test("NetEase leaves listener-named and removed entries uncounted and never treats a seek as a completion", async t => {
  const { app, player, songs: [first, named, third], rows, hear } = await outcomeFixture(t);
  app.beginPrompt({ text: 'Play "Paper Current", then surprise me.' });
  assert.equal((await app.playNetease({ items: [named, first, third, first] })).mode, "playing");
  player.remove({ ahead: 1 });
  await hear(6);
  await app.controlNetease({ action: "next" });
  await hear(6);
  await app.controlNetease({ action: "next" });
  assert.deepEqual(rows(), [[first.title, null, null], [third.title, "skipped", 6000], [first.title, null, null]]);
  await hear(3);
  await app.controlNetease({ action: "seek", positionSeconds: 15 });
  await hear(3);
  const [removed, , replay] = rows();
  assert.deepEqual(removed, [first.title, null, null]);
  assert.notEqual(replay[1], "completed");
  assert.ok((replay[2] ?? 0) <= 6000, "a seek must not add the skipped seconds to heard time");
});

test("a second window observing the terminal's daemon cannot count a skip twice or claim an outside replay", async t => {
  const { app, daemon, records, songs: [first, second], rows, hear } = await outcomeFixture(t);
  assert.equal((await app.playNetease({ items: [first, second] })).mode, "playing");
  const observer = createNeteasePlayer({ run: daemon.run });
  await observer.check();
  const windowApp = new MoondogApplication({ importsRoot: "/moondog-fictional-missing-source", domainServices: app.domainServices,
    neteasePlayer: observer, playbackService: "netease" });
  const quit = new AbortController();
  let post;
  const messages = [];
  const room = runWindowRoom({ application: windowApp, runtime: {} }, { quit: quit.signal, send: message => messages.push(message),
    port: { on(_event, receive) { post = data => receive({ data }); }, start() {} } });
  try {
    const refresh = async () => { await post({ type: "visible", visible: true }); await new Promise(resolve => setImmediate(resolve)); };
    await refresh();
    await hear(6);
    await refresh();
    await app.controlNetease({ action: "next" });
    await refresh();
    assert.equal(messages.findLast(message => message.type === "player").now.title, second.title);
    assert.deepEqual(rows(), [[first.title, "skipped", 6000], [second.title, null, null]]);
    await hear(6);
    // Another app starts a different recording, then the same recording Moondog had once queued.
    Object.assign(daemon.player, { song: { ...records[1], artists: [{ name: "Ferry Rooks" }] }, position: 0 });
    await hear(3);
    await refresh();
    Object.assign(daemon.player, { song: records[1], position: 0 });
    await hear(6);
    await refresh();
    Object.assign(daemon.player, { song: null, status: "stopped", position: 0 });
    await refresh();
    assert.deepEqual(rows(), [[first.title, "skipped", 6000], [second.title, null, null]]);
  } finally { quit.abort(); await room; windowApp.close(); }
});

test("an early Next to a duplicate requires the new occurrence to start before recording a skip", async t => {
  let keepOldPosition = false;
  const { app, songs: [song], rows, hear } = await outcomeFixture(t, (daemon, args) => {
    if (keepOldPosition && args[0] === "play") return { success: true };
    return daemon.run(args);
  });
  await app.playNetease({ items: [song, song, song] });
  await hear(3);
  await app.controlNetease({ action: "next" }); // The second copy starts from zero.
  await hear(3);
  keepOldPosition = true;
  await assert.rejects(app.controlNetease({ action: "next" }), { code: "netease_not_started" });
  await assert.rejects(app.controlNetease({ action: "next" }), /Nothing is queued/u);
  assert.deepEqual(rows(), [[song.title, "skipped", 3000], [song.title, null, null], [song.title, null, null]]);
});

test("NetEase hears a full track across an off-tick pause and whole-second player readings", async t => {
  const { app, daemon, songs: [first, second], rows, hear } = await outcomeFixture(t, async (daemon, args) => {
    const answer = await daemon.run(args);
    if (args[0] === "state" && Number.isFinite(answer.state?.position)) answer.state.position = Math.floor(answer.state.position);
    return answer;
  });
  await app.playNetease({ items: [first, second] });
  await hear(3);
  daemon.player.position += 1.1;
  t.mock.timers.tick(1100);
  await app.controlNetease({ action: "pause" });
  // Remain parked through three keepalive reads.
  for (const ms of [400, 1500, 1500]) {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual(rows(), [[first.title, null, null], [second.title, null, null]]);
  await app.controlNetease({ action: "resume" });
  await hear(13.5);
  daemon.player.position = 18;
  t.mock.timers.tick(1500);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(rows(), [[first.title, "completed", 18_000], [second.title, null, null]]);
  await hear(90);
  assert.deepEqual(rows(), [[first.title, "completed", 18_000], [second.title, "completed", 90_000]]);
});

// ncm-cli's daemon, slow to come up, quits a moment into the song.
async function coldStart(t, { quits, items = 2, silentPlays = 0, afterMs = 4_000, named = false }) {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const cli = fakeCli({ search: queueSongs });
  let started = 0;
  const settle = async () => { for (let step = 0; step < 40; step += 1) await new Promise((done) => { setImmediate(done); }); };
  const player = createNeteasePlayer({ wait: async () => {}, run: async (args) => {
    if (args[0] === "play" && silentPlays-- > 0) { cli.calls.push(args); return { success: false, message: "daemon 无响应（3s 超时）" }; }
    return cli.run(args);
  } });
  const lost = [];
  player.onSongLost((song) => lost.push(song.title));
  const songs = await player.search({ query: "songs" });
  await player.play({ items: songs.slice(0, items).map(({ id }) => ({ id })) });
  const pass = async (ms) => {
    for (let gone = 0; gone < ms; gone += 500) {
      const { length } = plays(cli.calls);
      if (length !== started) { started = length; cli.at = Date.now(); }
      // The daemon can name the song for a last moment, stopped at its start.
      const gone = Date.now() - cli.at - afterMs;
      if (length <= quits && gone >= 0) Object.assign(cli.player, { ...(named && gone < 2_000 ? {} : { song: null }), status: "stopped", position: 0 });
      if (cli.player.status === "playing") cli.player.position += 0.5;
      t.mock.timers.tick(500);
      await settle();
    }
  };
  t.after(() => player.stop());
  return { cli, player, lost, pass, songs, settle, played: () => plays(cli.calls) };
}

test("a song whose player quits just after its start plays once more, and stays the one that plays", async (t) => {
  const { cli, player, lost, pass, songs, played } = await coldStart(t, { quits: 1 });
  await pass(4_000);
  Object.assign(cli.player, { song: null, status: "stopped", position: 0 });
  const between = await player.nowPlaying();
  assert.deepEqual([between.state, between.song.title, between.next.map((song) => song.title)], ["playing", "Slipway", ["Paper Current"]]);
  await pass(20_000);
  assert.deepEqual([played(), lost], [[songs[0].id, songs[0].id], []]);
  const now = await player.nowPlaying();
  assert.deepEqual([now.state, now.song.title, now.next.map((song) => song.title)], ["playing", "Slipway", ["Paper Current"]]);
});

test("a song named by the player for a last moment, stopped at its start, is lost and not at its end", async (t) => {
  const { player, lost, pass, songs, played } = await coldStart(t, { quits: 1, named: true });
  await pass(4_500);
  const now = await player.nowPlaying();
  assert.deepEqual([now.state, now.song.title], ["playing", "Slipway"], "a playlist following it does not take this for the end");
  await pass(1_500);
  assert.deepEqual(played(), [songs[0].id, songs[0].id], "while the daemon is still up");
  await pass(20_000);
  assert.deepEqual([played().length, lost, (await player.nowPlaying()).song.title], [2, [], "Slipway"]);
});

test("an empty player while a song loads is not a lost song, and a short song's end is its end", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const brief = record("FA04", "Brief", "Harbor Wrens", true, 6);
  const cli = fakeCli({ search: [brief, queueSongs[1]] });
  let empty = 6;
  const player = createNeteasePlayer({ wait: async () => {}, run: async (args) => {
    if (args[0] === "state" && empty > 0 && plays(cli.calls).length) { empty -= 1; return { success: true, state: { status: "stopped", position: 0, volume: null, currentIndex: 0, queueLength: 0 } }; }
    return cli.run(args);
  } });
  t.after(() => player.stop());
  const lost = [];
  player.onSongLost((song) => lost.push(song.title));
  const songs = await player.search({ query: "songs" });
  await player.play({ items: songs.map(({ id }) => ({ id })) });
  assert.deepEqual([plays(cli.calls), empty], [[brief.id], 0]);
  for (let gone = 0; gone < 9_000; gone += 500) {
    if (cli.player.status === "playing") cli.player.position += 0.5;
    if (cli.player.song?.id === brief.id && cli.player.position >= 6) Object.assign(cli.player, { status: "stopped", position: 0 });
    t.mock.timers.tick(500);
    for (let step = 0; step < 40; step += 1) await new Promise((done) => { setImmediate(done); });
  }
  assert.deepEqual([plays(cli.calls), lost], [[brief.id, queueSongs[1].id], []]);
});

test("a song lost twice is named and the next one plays; with none after it, the player says that it gave up", async (t) => {
  const two = await coldStart(t, { quits: 2 });
  await two.pass(20_000);
  assert.deepEqual([two.played(), two.lost], [[two.songs[0].id, two.songs[0].id, two.songs[1].id], ["Slipway"]]);
  assert.equal((await two.player.nowPlaying()).song.title, "Paper Current");
  await two.player.stop();
  assert.equal((await two.player.nowPlaying()).lost, undefined, "a stop is not a loss");
  t.mock.timers.reset();

  const one = await coldStart(t, { quits: 9, items: 1 });
  await one.pass(30_000);
  assert.deepEqual([one.played().length, one.lost], [2, ["Slipway"]]);
  assert.deepEqual(await one.player.nowPlaying(), { state: "stopped", song: null, position_ms: 0, next: [], lost: true });
});

test("the listener's stop or pause, and a player gone later in a song, never start it again", async (t) => {
  for (const act of ["stop", "pause", "late"]) {
    const { cli, player, lost, pass, played } = await coldStart(t, { quits: act === "late" ? 1 : 0, afterMs: 30_000 });
    await pass(act === "late" ? 60_000 : 3_000);
    if (act !== "late") await player[act]();
    if (act === "pause") Object.assign(cli.player, { song: null, status: "stopped", position: 0 });
    await pass(30_000);
    assert.deepEqual([played().length, lost], [1, []], act);
    await player.stop();
    t.mock.timers.reset();
  }
});

test("a stop while a lost song starts again wins, and a daemon that did not answer play is asked once more", async (t) => {
  const { cli, player, lost, pass, played, settle } = await coldStart(t, { quits: 1 });
  await pass(3_000);
  Object.assign(cli.player, { song: null, status: "stopped", position: 0 });
  t.mock.timers.tick(1_500);
  await player.stop();
  await settle();
  await pass(20_000);
  assert.equal(cli.player.song, null);
  assert.deepEqual(lost, []);
  assert.ok(played().length <= 2);
  t.mock.timers.reset();

  const silent = await coldStart(t, { quits: 0, silentPlays: 1 });
  assert.equal(silent.played().length, 2);
  assert.equal((await silent.player.nowPlaying()).song.title, "Slipway");
});

test("a song that never starts is passed over by the clock, and the list goes on", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  for (const silent of [[0], [0, 1], [1], [0, 1, 2]]) {
    const cli = fakeCli({ search: queueSongs });
    const deaf = new Set(silent.map((at) => queueSongs[at].id));
    // Each reading takes a second, as it can on a busy computer.
    const player = createNeteasePlayer({ wait: async () => {}, run: async (args) => {
      if (args[0] === "state") t.mock.timers.setTime(Date.now() + 1_000);
      if (args[0] === "play" && deaf.has(args[3])) { cli.calls.push(args); Object.assign(cli.player, { song: null, status: "stopped", position: 0 }); return {}; }
      return cli.run(args);
    } });
    const lost = [];
    player.onSongLost((song, { last }) => lost.push([song.title, last]));
    const items = queueSongs.map(({ name, artists }) => ({ title: name, artist: artists[0].name }));
    const from = Date.now();
    const receipt = await player.play({ items, library: true });
    const first = queueSongs.find(({ id }) => !deaf.has(id));
    if (silent.length === 3) {
      assert.deepEqual([receipt.mode, lost.map(([title]) => title)], ["none", queueSongs.map(({ name }) => name)]);
      continue;
    }
    assert.deepEqual([receipt.mode, receipt.songs[0].title], ["playing", first.name]);
    if (silent[0] === 0) {
      assert.deepEqual(lost.map(([title]) => title), silent.map((at) => queueSongs[at].name));
      assert.ok(Date.now() - from < 17_000 * silent.length, `${Date.now() - from} ms`);
      assert.deepEqual((await player.nowPlaying()).next.map((song) => song.title), queueSongs.slice(silent.length + 1).map(({ name }) => name));
    } else {
      // The second song never starts after the first one's end.
      cli.player.position = 197;
      const settle = async () => { for (let step = 0; step < 200; step += 1) await new Promise((done) => { setImmediate(done); }); };
      t.mock.timers.tick(1_500);
      await settle();
      cli.player.position = 198;
      t.mock.timers.tick(1_500);
      await settle();
      assert.deepEqual(lost, [["Paper Current", false]]);
      assert.equal((await player.nowPlaying()).song.title, "Tidal Ink");
    }
    await player.stop();
  }
  // The listener's own pick is not swapped for the song after it.
  const cli = fakeCli({ search: queueSongs });
  const player = createNeteasePlayer({ wait: async () => {}, run: async (args) => (args[0] === "play" ? {} : cli.run(args)) });
  await assert.rejects(player.play({ items: queueSongs.map(({ name, artists }) => ({ title: name, artist: artists[0].name })), library: true, chosen: true }), { code: "netease_not_started" });
});

test("a cold start that ncm-cli's queue shows will not last is played again while its daemon is up", async (t) => {
  // doomed: which play commands the daemon does not keep. Its queue stays empty for those, and it quits 7 s after them.
  const stage = async ({ doomed, items = 2 }) => {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
    const cli = fakeCli({ search: queueSongs });
    let playedAt = null;
    const count = () => plays(cli.calls).length;
    const player = createNeteasePlayer({ wait: async () => {}, run: async (args) => {
      if (args[0] === "play") playedAt = Date.now();
      if (args[0] === "queue") { cli.calls.push(args); return { success: true, queue: [], total: doomed.includes(count()) ? 0 : 1 }; }
      return cli.run(args);
    } });
    const lost = [], outcomes = [];
    player.onSongLost((song) => lost.push(song.title));
    const songs = await player.search({ query: "songs" });
    const receipt = await player.play({ items: songs.slice(0, items).map(({ id }) => ({ id })) });
    player.bindSuggestionOutcomes(receipt, receipt.songs.map((song) => (result) => { outcomes.push([song.title, result.outcome]); }));
    const pass = async (ms) => {
      for (let gone = 0; gone < ms; gone += 500) {
        if (cli.player.status === "playing") cli.player.position += 0.5;
        t.mock.timers.tick(500);
        if (doomed.includes(count()) && Date.now() - playedAt >= 7_000) Object.assign(cli.player, { song: null, status: "stopped", position: 0 });
        for (let step = 0; step < 40; step += 1) await new Promise((done) => { setImmediate(done); });
      }
    };
    return { cli, player, lost, outcomes, pass, count, checks: () => cli.calls.filter(([command]) => command === "queue").length };
  };

  const good = await stage({ doomed: [] });
  await good.pass(30_000);
  assert.deepEqual([good.count(), good.checks()], [1, 1], "a good start is left alone, and looked at once");
  await good.player.next();
  await good.pass(30_000);
  assert.deepEqual([good.count(), good.checks()], [2, 1], "with the daemon up, the next song needs no look");
  await good.player.stop();

  const once = await stage({ doomed: [1] });
  await once.pass(3_500);
  assert.equal(once.count(), 1);
  await once.pass(1_000);
  assert.equal(once.count(), 2, "about 4 s after the play command");
  assert.deepEqual([(await once.player.nowPlaying()).state, (await once.player.nowPlaying()).song.title], ["playing", "Slipway"]);
  await once.pass(30_000);
  assert.deepEqual([once.count(), once.checks(), once.lost], [2, 2, []]);
  await once.pass(170_000);
  assert.deepEqual([once.outcomes, (await once.player.nowPlaying()).song.title], [[["Slipway", "completed"]], "Paper Current"], "it still counts as one play heard to its end");
  await once.player.stop();

  const never = await stage({ doomed: [1, 2, 3, 4, 5, 6, 7, 8, 9], items: 1 });
  await never.pass(60_000);
  assert.deepEqual([never.lost, never.count() <= 8, (await never.player.nowPlaying()).lost], [["Slipway"], true, true], "it ends, with the song named");

  for (const act of ["pause", "seek", "next", "stop"]) {
    const each = await stage({ doomed: [1] });
    await each.pass(2_500);
    await each.player[act]({ positionMs: 30_000 });
    const after = each.count();
    await each.pass(3_000);
    assert.equal(each.count(), after, `${act} in between leaves it to the listener`);
    await each.pass(2_000);
    assert.equal(each.checks(), act === "next" ? 1 : 0, "the next song is on the same daemon, so it is looked at too");
    await each.player.stop();
  }
});
