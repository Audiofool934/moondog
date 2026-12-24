import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

import { createWindowPreviewPlayer } from "../../app/preview-player.mjs";
import { createPreviews } from "../../app/renderer/previews.mjs";
import { listAgentCapabilityDescriptors } from "../../src/core/capability-catalog.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createSyntheticDomainServices } from "../../src/core/synthetic-domain-services.mjs";
import { createAppleMusicCatalog, createAppleMusicCatalogClient } from "../../src/integrations/apple-music/catalog.mjs";
import { createTerminalPreviewPlayer } from "../../src/integrations/apple-music/terminal-preview-player.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";
import { addMoondogModel } from "../../src/runtime/pi/moondog-model.mjs";

const now = () => Date.parse("2026-10-08T05:00:00.000Z");

function song(trackId, trackName, previewUrl) {
  return {
    wrapperType: "track",
    kind: "song",
    trackId,
    trackName,
    artistName: "Scorpions",
    collectionName: "Crazy World",
    trackTimeMillis: 312000,
    releaseDate: "1990-11-06T08:00:00Z",
    trackViewUrl: `https://music.apple.com/us/album/crazy-world/${trackId}`,
    ...(previewUrl ? { previewUrl } : {}),
  };
}

function scorpionsCatalog(albumLink = true) {
  const json = (results) => new Response(JSON.stringify({ results }), { headers: { "content-type": "application/json" } });
  const fetchImpl = async (input) => {
    const url = new URL(input);
    if (url.searchParams.get("entity") === "album") {
      return json([
        { wrapperType: "collection", collectionId: 11, collectionName: "Crazy World (Live)", artistName: "Scorpions", collectionViewUrl: "https://music.apple.com/us/album/11" },
        { wrapperType: "collection", collectionId: 10, collectionName: "Crazy World", artistName: "Scorpions",
          ...(albumLink ? { collectionViewUrl: "https://music.apple.com/us/album/10" } : {}), artworkUrl100: "https://is1-ssl.mzstatic.com/image/cover/100x100bb.jpg" },
      ]);
    }
    if (url.pathname === "/lookup") {
      assert.equal(url.searchParams.get("id"), "10");
      return json([
        { wrapperType: "collection", collectionId: 10 },
        { ...song(5, "Wind of Change", "https://audio-ssl.itunes.apple.com/itunes-assets/4.m4a"), trackNumber: 4, discNumber: 1 },
        { ...song(4, "Tease Me Please Me", "https://audio-ssl.itunes.apple.com/itunes-assets/1.m4a"), trackNumber: 1, discNumber: 1 },
        { ...song(6, "Hidden Track"), trackNumber: 12, discNumber: 1 },
      ]);
    }
    return json([
      song(1, "Wind of Change (Re-Recorded)", "https://audio-ssl.itunes.apple.com/itunes-assets/rerecorded.m4a"),
      song(2, "Wind of Change", "https://audio-ssl.itunes.apple.com/itunes-assets/original.m4a"),
      song(3, "Wind of Change (Live)", "https://example.com/not-apple.m4a"),
    ]);
  };
  return createAppleMusicCatalog({ client: createAppleMusicCatalogClient({ fetchImpl, now }), now });
}

function application({ played = [], spotify = false, wholeSongs, discovery = false, neteasePlayer } = {}) {
  return new MoondogApplication({
    importsRoot: "/private/moondog-synthetic-missing-source",
    ...(discovery ? { domainServices: createSyntheticDomainServices({ subjectScope: "preview-discovery-test" }) } : {}),
    ...(neteasePlayer ? { neteasePlayer } : {}),
    musicCatalog: scorpionsCatalog(),
    musicPreviewPlayer: { play: async (tracks, options) => { played.push({ tracks, options }); }, ...(wholeSongs === undefined ? {} : { wholeSongs: () => wholeSongs }) },
    ...(spotify ? { spotifyConnection: { ready: () => true, service: {}, publicStatus: () => ({ provider: "spotify", state: "configured" }) } } : {}),
  });
}

function runtimeFor(app) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  return { faux, runtime: new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" }) };
}

test("named Apple playback and saved Library rows keep the selected symbols and full artist credit", async t => {
  const artist = "North Relay";
  const duet = "Nila Vale & Briar Key";
  const row = (id, title, credit) => ({
    ...song(id, title, `https://audio-ssl.itunes.apple.com/itunes-assets/${id}.m4a`),
    artistName: credit, trackViewUrl: `https://music.apple.com/us/song/${id}`, trackNumber: 1,
  });
  const tracks = [row(101, "+", artist), row(102, "÷", artist), row(40, "Night Ferry", "Nila Vale & !!!"), row(41, "Night Ferry", "Nila Vale"), row(42, "Night Ferry", duet),
    row(51, "North Point", "???"), row(52, "North Point", "!!!"), row(61, "Spring", "The Lanterns"), row(62, "Spring", "The Lanterns and the Sea")];
  const albums = ["+", "÷"].map((title, i) => ({ wrapperType: "collection", collectionId: 10 + i, collectionName: title, artistName: artist,
    collectionViewUrl: `https://music.apple.com/us/album/${10 + i}` }));
  const catalog = available => createAppleMusicCatalog({ client: createAppleMusicCatalogClient({ fetchImpl: async input => {
    const url = new URL(input);
    const id = Number(url.searchParams.get("id"));
    const entity = url.searchParams.get("entity");
    let results = available;
    if (url.pathname === "/lookup") results = available.filter(track => track.trackId === (id === 10 || id === 11 ? id + 91 : id));
    else if (entity === "album") results = albums;
    else if (entity === "musicArtist") results = [];
    return new Response(JSON.stringify({ results }));
  } }) });
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const dispatched = [];
  const play = rows => { dispatched.push(rows.map(track => track.catalog_id)); return rows; };
  const app = new MoondogApplication({ importsRoot: "/fictional/no-imports", libraryStore, musicCatalog: catalog(tracks),
    playbackService: "apple_music", musicPreviewPlayer: { wholeSongs: () => true, play, playList: play } });
  t.after(() => app.close());
  const { runtime, faux } = runtimeFor(app);
  for (const [album, title, credit, id] of [[true, "÷", artist, "102"], [false, "÷", artist, "102"],
    [false, "Night Ferry", duet, "42"], [false, "North Point", "!!!", "52"]]) {
    const query = { title, artist: credit };
    faux.setResponses([fauxAssistantMessage([fauxToolCall("moondog_music_preview", album ? { album: query } : { tracks: [query] })], { stopReason: "toolUse" }),
      context => {
        const result = context.messages.findLast(message => message.role === "toolResult");
        assert.equal(result.isError, false, result.content[0].text);
        const receipt = JSON.parse(result.content[0].text);
        assert.deepEqual(receipt.playing_in_order.map(track => [track.title, track.artist_credit]), [[title, credit]]);
        if (album) assert.equal(receipt.album.title, title);
        return fauxAssistantMessage([fauxText("Playing the selected recording.")]);
      }]);
    await runtime.prompt(`Play the ${album ? "album" : "song"} “${title}” by ${credit}.`);
    assert.deepEqual(dispatched.at(-1), [id]);
  }
  const saved = async (title, credit, id, cached) => {
    const entry = { title, artist: credit, ...(cached ? { refs: { apple_music_id: cached } } : {}) };
    const list = libraryStore.savePlaylist({ name: title, entries: [entry] });
    const entryId = libraryStore.playlist(list.id).entries[0].id;
    const before = dispatched.length;
    const receipt = await app.playLibrary({ playlistId: list.id, entryId });
    assert.equal(receipt.state, id ? "playing" : "not_found");
    assert.deepEqual(dispatched.slice(before), id ? [[id]] : []);
    if (id) assert.equal(libraryStore.playlist(list.id).entries[0].refs.apple_music_id, id);
  };
  await saved("÷", artist, "102");
  // A stored ID that names another song is a stale match: the saved song is found again by name.
  await saved("÷", artist, "102", "101");
  await saved("÷", artist, "102", "102");
  await saved("Night Ferry", "Nila Vale", "41");
  await saved("Night Ferry", duet, "42");
  await saved("Night Ferry", duet, "42", "41");
  await saved("North Point", "!!!", "52");
  await saved("Spring", "The Lanterns and the Sea", "62");
  app.musicCatalog = catalog(tracks.filter(track => track.trackId !== 42 && track.trackId !== 62));
  await saved("Night Ferry", duet, null);
  await saved("Spring", "The Lanterns and the Sea", null);
});

test("the radio host distinguishes a failed preview, the playing recording and the rest of the queue", async t => {
  const titles = ["Fog Signal", "North Window", "Bright Morning", "Absent Recording"];
  const logged = [];
  let options;
  let mode = "playing";
  const play = (rows, request) => {
    options = request;
    return { started: mode === "playing" ? rows[1] : null, startedAs: "preview",
      queued: mode === "failed" ? [] : rows.slice(2), failed: mode === "failed" ? rows : [rows[0]],
      ...(mode === "pending" ? { pending: rows[1] } : {}) };
  };
  const app = new MoondogApplication({ importsRoot: "/fictional/apple-failure", playbackService: "apple_music",
    musicPreviewPlayer: { play, wholeSongs: () => true }, domainServices: { recordMoondogSuggestions: rows => logged.push(...rows) },
    musicCatalog: { findArtistReleases: async () => ({}), findPreview: async ({ title }) => title === titles[3]
      ? { state: "not_found" } : { state: "resolved", track: { title, artist_credit: "Night Crew" } } } });
  t.after(() => app.close());
  const { faux, runtime } = runtimeFor(app);
  const names = rows => rows.map(track => track.title);
  for (mode of ["playing", "pending", "failed"]) {
    let receipt;
    faux.setResponses([fauxAssistantMessage([fauxToolCall("moondog_music_preview", {
      tracks: titles.map(title => ({ title, artist: "Night Crew" })),
    })], { stopReason: "toolUse" }), context => {
      receipt = JSON.parse(context.messages.findLast(message => message.role === "toolResult").content[0].text);
      return fauxAssistantMessage([fauxText("Thanks.")]);
    }]);
    logged.length = 0;
    await runtime.prompt("Choose a few songs for me and play them.");
    assert.equal(receipt.result, mode);
    assert.deepEqual(names(receipt.failed_to_play), mode === "failed" ? titles.slice(0, 3) : titles.slice(0, 1));
    assert.deepEqual(names(receipt.not_found), titles.slice(3));
    assert.deepEqual(names(receipt.playing_in_order), mode === "playing" ? [titles[1]] : []);
    assert.deepEqual(names(receipt.queued_in_order ?? []), mode === "failed" ? [] : [titles[2]]);
    if (mode === "pending") assert.equal(receipt.pending.title, titles[1]);
    if (mode === "playing") assert.equal(receipt.plays, "30_second_previews");
    assert.deepEqual(logged.map(row => [row.title, row.action]), [
      ...(mode === "playing" ? [[titles[1], "apple_music.preview"]] : []),
      ...(mode === "failed" ? [] : [[titles[2], "apple_music.queue"]]),
    ]);
    assert.equal(options.confirmStart, true);
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test("two occurrences from one cached catalog row can have different playback outcomes", async t => {
  const track = { title: "Sea Glass", artist_credit: "Night Crew" };
  const logged = [];
  const app = new MoondogApplication({ importsRoot: "/fictional/duplicate-preview", playbackService: "apple_music",
    musicCatalog: { findArtistReleases: async () => ({}), findPreview: async () => ({ state: "resolved", track }) },
    musicPreviewPlayer: { play: ([a, b]) => ({ failed: [a], started: b, queued: [] }) },
    domainServices: { recordMoondogSuggestions: rows => logged.push(...rows) } });
  t.after(() => app.close());
  const wanted = { title: track.title, artist: track.artist_credit };
  const receipt = await app.playMusicPreview({ tracks: [wanted, wanted] });
  assert.deepEqual(receipt.failed_to_play, [track]);
  assert.deepEqual(receipt.played, [track]);
  assert.deepEqual(logged.map(row => row.action), ["apple_music.preview"]);
});

test("a reaction to this song cannot set a direction or replace playback before the model sees the song", async t => {
  const played = [];
  const app = application({ played });
  t.after(() => app.close());
  app.musicPreviewPlayer.nowPlaying = () => ({
    state: "playing", song: { title: "Fog Signal", artist_credit: "Night Crew" },
    next: [{ title: "North Window", artist_credit: "Night Crew" }], position: 1, count: 2,
  });
  const { runtime, faux } = runtimeFor(app);
  const calls = (...tools) => fauxAssistantMessage(tools, { stopReason: "toolUse" });
  const say = text => fauxAssistantMessage([fauxText(text)]);
  const now = () => fauxToolCall("moondog_listening_now", {});
  const play = () => fauxToolCall("moondog_music_preview", {
    mode: "play", tracks: [{ title: "Wind of Change", artist: "Scorpions" }],
  });
  const reaction = "这首挺带劲，金属";
  const comment = "你说的金属味，是吉他那段吗？";
  faux.setResponses([
    calls(fauxToolCall("moondog_listening_moment", { source_text: reaction, likes: ["金属"] }), play()),
    context => {
      const results = context.messages.filter(message => message.role === "toolResult");
      assert.deepEqual(results.map(message => message.isError), [true, true]);
      assert.deepEqual(app.currentListeningMoment().likes, []);
      assert.deepEqual(played, []);
      return calls(now());
    },
    context => {
      const read = context.messages.findLast(message => message.role === "toolResult");
      const source = JSON.parse(read.content[0].text).sources[0];
      assert.deepEqual([source.song.title, source.next[0].title], ["Fog Signal", "North Window"]);
      return say(comment);
    },
  ]);
  assert.equal((await runtime.prompt(reaction)).text, comment);
  assert.deepEqual(played, []);

  const direction = "这首继续放，这轮之后多选点金属";
  faux.setResponses([
    calls(now()),
    calls(fauxToolCall("moondog_listening_moment", { source_text: direction, likes: ["金属"] })),
    () => {
      assert.deepEqual(app.currentListeningMoment().likes, ["金属"]);
      return say("好，之后会多选些金属。");
    },
  ]);
  assert.equal((await runtime.prompt(direction)).status, "completed");
  assert.deepEqual(played, []);

  // Neither last turn's read nor a simultaneous read informs the new choice.
  faux.setResponses([
    calls(now(), play()),
    context => {
      assert.equal(context.messages.findLast(message => message.role === "toolResult").isError, true);
      assert.deepEqual(played, []);
      return calls(play());
    },
    say("Playing Wind of Change."),
  ]);
  assert.equal((await runtime.prompt("Replace this song with Wind of Change now.")).status, "completed");
  assert.equal(played.length, 1);
});

test("an unheard Apple Music request checks the resolved recording before playing", async t => {
  const played = [];
  const app = application({ played });
  t.after(() => app.close());
  app.domainServices = { filterDiscoveryTracks: tracks => tracks, isKnownDiscoveryTrack: track => track.providerTrackId === "apple_music:2" };
  const { runtime, faux } = runtimeFor(app);
  const play = fauxAssistantMessage([fauxToolCall("moondog_music_preview", {
    tracks: [{ title: "Wind of Change", artist: "Scorpions" }],
  })], { stopReason: "toolUse" });
  let receipt;
  faux.setResponses([play, context => {
    receipt = JSON.parse(context.messages.filter(message => message.role === "toolResult").at(-1).content[0].text);
    return fauxAssistantMessage([fauxText("I’ll choose another recording.")]);
  }]);
  await runtime.prompt("Play something I haven't heard before.");
  assert.equal(receipt.result, "none");
  assert.equal(receipt.skipped_known_count, 1);
  assert.equal(receipt.skipped_avoided_count, undefined);
  assert.deepEqual(played, []);
  const remembered = context => JSON.parse(context.messages.findLast(message => message.role === "toolResult" &&
    message.toolName === "moondog_music_preview").content[0].text);
  faux.setResponses([context => {
    assert.deepEqual(remembered(context), { result: "none", accepted_count: 0, skipped_known_count: 1 });
    return play;
  }, fauxAssistantMessage([fauxText("Playing.")])]);
  await runtime.prompt("Play Wind of Change by Scorpions.");
  assert.deepEqual(played.map(({ tracks }) => tracks.map(track => track.preview_url)), [["https://audio-ssl.itunes.apple.com/itunes-assets/original.m4a"]]);
  faux.setResponses([context => {
    assert.deepEqual(remembered(context), { result: "playing", accepted_count: 1, plays: "30_second_previews",
      songs: [{ position: 1, title: "Wind of Change", artist_credit: "Scorpions" }] });
    return fauxAssistantMessage([fauxText("A preview of Wind of Change.")]);
  }]);
  await runtime.prompt("What did you start?");
});

test("a model retry after Stop stays silent until the listener makes a fresh request", async () => {
  const played = [];
  const app = application({ played });
  const catalog = app.musicCatalog;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let lookups = 0;
  app.musicCatalog = { ...catalog, async findPreview(query, options) {
    if (++lookups === 1) {
      started.resolve();
      await release.promise;
    }
    return catalog.findPreview(query, options);
  } };
  const { runtime, faux } = runtimeFor(app);
  const play = () => fauxAssistantMessage([fauxToolCall("moondog_music_preview", {
    tracks: [{ title: "Wind of Change", artist: "Scorpions" }],
  })], { stopReason: "toolUse" });
  const receipt = context => JSON.parse(context.messages.filter(message => message.role === "toolResult").at(-1).content[0].text);
  faux.setResponses([play(), context => {
    assert.deepEqual(receipt(context), { state: "stopped", result: "stopped" });
    return play();
  }, context => {
    assert.deepEqual(receipt(context), { state: "stopped", result: "stopped" });
    return fauxAssistantMessage([fauxText("Stopped.")]);
  }]);
  const first = runtime.prompt("Play Wind of Change by Scorpions.");
  try {
    await started.promise;
    assert.equal(app.cancelPendingMusicPreviews(), true);
    await first;
  } finally {
    release.resolve();
  }
  assert.equal(lookups, 1);
  assert.deepEqual(played, []);
  faux.setResponses([play(), context => {
    assert.equal(receipt(context).result, "playing");
    return fauxAssistantMessage([fauxText("Playing.")]);
  }]);
  await runtime.prompt("Play Wind of Change again.");
  assert.equal(lookups, 2);
  assert.equal(played.length, 1);
});

const systemText = (context) => [context.systemPrompt, ...context.messages.filter((message) => message.role === "system").map((message) => JSON.stringify(message))].join("\n");

test("Apple Music appends the accepted songs after the existing desktop queue and starts only when requested or idle", async (t) => {
  const songs = ["First Ferry", "Hold the Light", "Old Future", "New Leaf", "After Rain", "Aster Mile"].map((title, index) => ({
    title, artist_credit: "The Lanterns", catalog_id: String(index + 1),
    catalog_url: `https://music.apple.com/us/album/fixture/900?i=${index + 1}`,
    preview_url: `https://audio-ssl.itunes.apple.com/fixture/${index + 1}.m4a`,
  }));
  const port = new EventEmitter();
  const sent = [];
  const nativeLoads = [];
  let reportNative, canPlay = true, delayStop = false, stopped;
  const originalAudio = globalThis.Audio, originalWindow = globalThis.window;
  globalThis.Audio = class extends EventTarget {
    async play() { this.paused = false; this.dispatchEvent(new Event("playing")); }
    pause() { this.paused = true; }
    load() {}
    removeAttribute() {}
  };
  globalThis.window = { moondogApp: {
    onAppleMusic: listen => { reportNative = listen; },
    appleMusic: async message => { if (message.type === "play") nativeLoads.push(message); return { canPlay }; },
  } };
  t.after(() => { globalThis.Audio = originalAudio; globalThis.window = originalWindow; });
  const player = createWindowPreviewPlayer(port);
  const windowPlayer = createPreviews({ onChange() {}, send(message) {
    if (delayStop && message.event?.type === "stopped") stopped = message;
    else port.emit("message", { data: message });
  } });
  port.postMessage = message => { sent.push(message); windowPlayer.receive(message); };
  await windowPlayer.check();
  const logged = [];
  let quiets = 0;
  const app = new MoondogApplication({ importsRoot: "/fictional/apple-append", playbackService: "apple_music", musicPreviewPlayer: player,
    musicApp: { nowPlaying: async () => { quiets++; return { state: "stopped" }; } },
    domainServices: { filterDiscoveryTracks: tracks => tracks.filter(track => track.title !== "After Rain"),
      recordMoondogSuggestions: entries => logged.push(...entries) },
    musicCatalog: { findArtistReleases: async () => ({}), findPreview: async ({ title }) => ({ state: "resolved", track: songs.find(track => track.title === title) }) } });
  t.after(() => { player.close(); app.close(); });
  const { faux, runtime } = runtimeFor(app);
  async function request(text, tracks, mode) {
    let receipt, moment;
    faux.setResponses([fauxAssistantMessage([fauxToolCall("moondog_music_preview", {
      tracks: tracks.map(song => ({ title: song.title, artist: song.artist_credit })), ...(mode ? { mode } : {}),
    })], { stopReason: "toolUse" }), context => {
      const tool = context.messages.findLast(message => message.role === "toolResult");
      receipt = JSON.parse(tool.content[0].text);
      moment = app.currentListeningMoment().last_playback_action;
      return fauxAssistantMessage([fauxText("Ready.")]);
    }]);
    const turn = await runtime.prompt(text);
    assert.equal(turn.status, "completed", turn.text);
    return { receipt, moment };
  }

  player.play(songs.slice(0, 3));
  reportNative({ type: "state", token: nativeLoads[0].token, status: "paused", index: 1, positionMs: 12000 });
  const appended = await request("Add a few songs after what is playing.", songs.slice(3), "queue");
  assert.equal(appended.receipt.result, "queued");
  assert.equal(appended.receipt.plays, "whole_songs");
  assert.equal(appended.receipt.playing_in_order, undefined);
  assert.deepEqual(appended.receipt.queued_in_order.map(song => song.title), ["New Leaf", "Aster Mile"]);
  assert.equal(appended.receipt.skipped_avoided_count, 1);
  assert.deepEqual(appended.moment, { service: "apple_music", action: "queued", count: 2 });
  assert.deepEqual(logged.map(entry => [entry.title, entry.action]), [["New Leaf", "apple_music.queue"], ["Aster Mile", "apple_music.queue"]]);
  const now = player.nowPlaying();
  assert.deepEqual([now.state, now.position, now.song.title, ...now.next.map(song => song.title)], ["paused", 2, "Hold the Light", "Old Future", "New Leaf", "Aster Mile"]);
  assert.deepEqual(sent.map(message => message.type), ["preview", "preview-enqueue"]);
  assert.equal(windowPlayer.state().progressMs, 12000);
  assert.equal(nativeLoads.length, 1);
  assert.equal(quiets, 0);

  reportNative({ type: "state", token: nativeLoads[0].token, status: "ended" });
  assert.deepEqual(nativeLoads.map(load => load.ids), [["1", "2", "3"], ["4", "6"]]);
  // The audio ends before its stopped event arrives at the core. The window confirms it is idle.
  delayStop = true;
  reportNative({ type: "state", token: nativeLoads[1].token, status: "ended" });
  assert.equal(windowPlayer.state(), null);
  assert.ok(player.nowPlaying());
  canPlay = false;
  await windowPlayer.check();
  const idle = await request("Queue something for me.", songs.slice(0, 2), "queue");
  assert.equal(idle.receipt.result, "playing");
  assert.equal(idle.receipt.plays, "30_second_previews");
  assert.deepEqual(idle.receipt.playing_in_order.map(song => song.title), ["First Ferry"]);
  assert.deepEqual(idle.receipt.queued_in_order.map(song => song.title), ["Hold the Light"]);
  assert.deepEqual(idle.moment, { service: "apple_music", action: "started", count: 2 });
  port.emit("message", { data: stopped });
  assert.equal(player.nowPlaying().song.title, "First Ferry");
  const immediate = await request("Play this one now.", [songs[3]]);
  assert.equal(immediate.receipt.result, "playing");
  assert.deepEqual(player.remaining().map(song => song.title), ["New Leaf"]);
});

test("when the window plays whole songs, the agent hears so and is told not to call them previews", async () => {
  const { faux, runtime } = runtimeFor(application({ wholeSongs: true }));
  faux.setResponses([
    (context) => {
      assert.match(systemText(context), /When it is whole_songs, do not call them previews/u);
      return fauxAssistantMessage([fauxToolCall("moondog_music_preview", { tracks: [{ title: "Wind of Change", artist: "Scorpions" }] })], { stopReason: "toolUse" });
    },
    (context) => {
      const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === "moondog_music_preview");
      assert.equal(JSON.parse(result.content[0].text).plays, "whole_songs");
      return fauxAssistantMessage([fauxText("Wind of Change is playing.")]);
    },
  ]);
  await runtime.prompt("Play Wind of Change by Scorpions");
});

test("the catalog finds the exact recording's preview, only from Apple's audio host", async () => {
  const result = await scorpionsCatalog().findPreview({ title: "Wind of Change", artist: "Scorpions" });
  assert.equal(result.state, "resolved");
  assert.equal(result.track.title, "Wind of Change");
  assert.equal(result.track.preview_url, "https://audio-ssl.itunes.apple.com/itunes-assets/original.m4a");
  const live = await scorpionsCatalog().findPreview({ title: "Wind of Change (Live)", artist: "Scorpions" });
  assert.equal(live.state, "not_found", "a preview from another host is dropped");
});

test("an album's previews come back in track order, without songs that have no preview", async () => {
  const result = await scorpionsCatalog().findAlbumPreviews({ title: "Crazy World", artist: "Scorpions" });
  assert.equal(result.state, "resolved");
  assert.equal(result.album.catalog_url, "https://music.apple.com/us/album/10");
  assert.equal(result.album.artwork_url, "https://is1-ssl.mzstatic.com/image/cover/300x300bb.jpg");
  assert.deepEqual(result.tracks.map((track) => track.title), ["Tease Me Please Me", "Wind of Change"]);
});

test("previews are offered only when the host can play them", () => {
  const ids = (options) => listAgentCapabilityDescriptors(options).map((descriptor) => descriptor.capability_id);
  assert.ok(!ids({ musicCatalogReady: true }).includes("music.preview.play"));
  assert.ok(ids({ musicCatalogReady: true, musicPreviewReady: true }).includes("music.preview.play"));
  assert.equal(new MoondogApplication({ musicCatalog: scorpionsCatalog() }).musicPreviewReady(), false);
  assert.equal(application().musicPreviewReady(), true);
  assert.equal(application({ spotify: true }).musicPreviewReady(), false, "with Spotify connected, the agent plays the full songs there");
});

test("in the terminal, the agent's pick plays from Apple's audio host through the system player", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-terminal-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = path.join(root, "played.log");
  // A silent stand-in for afplay that records what it was given.
  await writeFile(path.join(root, "afplay"), `#!/bin/sh\nprintf '%s\\n' "$(cat "$1")" >> "${log}"\n`);
  await chmod(path.join(root, "afplay"), 0o755);
  const downloads = [];
  const player = await createTerminalPreviewPlayer({
    platform: "darwin",
    environment: { PATH: root },
    temporaryRoot: root,
    fetchImpl: async (url) => { downloads.push(url); return new Response(`audio at ${new URL(url).pathname}`); },
  });
  const app = new MoondogApplication({ importsRoot: "/private/moondog-synthetic-missing-source", musicCatalog: scorpionsCatalog(), musicPreviewPlayer: player });
  t.after(() => app.close());
  const events = [];
  player.subscribe((event) => events.push(event));
  const { faux, runtime } = runtimeFor(app);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_music_preview", { tracks: [{ title: "Wind of Change", artist: "Scorpions" }] })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("Here's a 30-second preview. The full song is on Apple Music.")]),
  ]);
  await runtime.prompt("Play Wind of Change by Scorpions");
  for (const deadline = performance.now() + 5000; events.at(-1)?.type !== "stopped";) {
    assert.ok(performance.now() < deadline, "the preview did not finish");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.deepEqual(events[0].tracks, [{ title: "Wind of Change", artist_credit: "Scorpions", catalog_url: "https://music.apple.com/us/album/crazy-world/2" }]);
  assert.deepEqual(downloads, ["https://audio-ssl.itunes.apple.com/itunes-assets/original.m4a"]);
  assert.equal(await readFile(log, "utf8"), "audio at /itunes-assets/original.m4a\n");
});

test("without Spotify, a request to play a song becomes a preview in the listener's player", async () => {
  const played = [];
  const { faux, runtime } = runtimeFor(application({ played }));
  faux.setResponses([
    (context) => {
      const prompt = systemText(context);
      assert.match(prompt, /Spotify is not connected in this session/u);
      assert.match(prompt, /moondog_music_preview/u);
      return fauxAssistantMessage([fauxToolCall("moondog_music_preview", { tracks: [{ title: "Wind of Change", artist: "Scorpions" }, { title: "Not A Real Song", artist: "Scorpions" }] })], { stopReason: "toolUse" });
    },
    (context) => {
      const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === "moondog_music_preview");
      assert.equal(result.isError, false, result.content[0].text);
      const value = JSON.parse(result.content[0].text);
      assert.deepEqual(value.playing_in_order, [{ title: "Wind of Change", artist_credit: "Scorpions" }]);
      assert.equal(value.plays, "30_second_previews");
      assert.deepEqual(value.not_found, [{ title: "Not A Real Song", artist: "Scorpions" }]);
      assert.doesNotMatch(result.content[0].text, /audio-ssl/u, "the audio address stays with the host");
      return fauxAssistantMessage([fauxText("Here's a 30-second preview. The full song is on Apple Music.")]);
    },
  ]);
  assert.match((await runtime.prompt("I want to listen to Scorpions' Wind of Change")).text, /30-second preview/u);
  assert.deepEqual(played.map(({ tracks }) => tracks.map((track) => track.preview_url)), [["https://audio-ssl.itunes.apple.com/itunes-assets/original.m4a"]]);
});

test("songs by artists the listener named are left out of the queue", async () => {
  const played = [];
  const { faux, runtime } = runtimeFor(application({ played }));
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_music_preview", {
      tracks: [{ title: "Wind of Change", artist: "Scorpions" }, { title: "Glory Box", artist: "Portishead" }],
      exclude_artists: ["Portishead"],
    })], { stopReason: "toolUse" }),
    (context) => {
      const value = JSON.parse(context.messages.find((message) => message.role === "toolResult").content[0].text);
      assert.deepEqual(value.playing_in_order.map((song) => song.title), ["Wind of Change"]);
      assert.equal(value.left_out_by_excluded_artist, 1);
      return fauxAssistantMessage([fauxText("Wind of Change is playing.")]);
    },
  ]);
  await runtime.prompt("I love Portishead");
  assert.deepEqual(played[0].tracks.map((track) => track.title), ["Wind of Change"]);
});

for (const albumLink of [true, false]) test(`an album request plays its previews in order ${albumLink ? "with" : "without"} a catalog link`, async t => {
  const played = [];
  const app = application({ played });
  t.after(() => app.close());
  app.musicCatalog = scorpionsCatalog(albumLink);
  const { faux, runtime } = runtimeFor(app);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_music_preview", { album: { title: "Crazy World", artist: "Scorpions" } })], { stopReason: "toolUse" }),
    (context) => {
      const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === "moondog_music_preview");
      assert.equal(result.isError, false, result.content[0].text);
      const value = JSON.parse(result.content[0].text);
      assert.equal(value.album.title, "Crazy World");
      assert.equal(value.album.apple_music_url, albumLink ? "https://music.apple.com/us/album/10" : undefined);
      assert.equal(value.playing_in_order.length, 2);
      assert.doesNotMatch(result.content[0].text, /mzstatic|audio-ssl/u);
      return fauxAssistantMessage([fauxText("Crazy World, from the top.")]);
    },
  ]);
  const answer = await runtime.prompt("Play the album Crazy World by Scorpions");
  assert.equal(answer.text, "Crazy World, from the top.");
  assert.equal(played.length, 1);
  assert.deepEqual(played[0].tracks.map((track) => track.title), ["Tease Me Please Me", "Wind of Change"]);
  assert.equal(played[0].options.album.title, "Crazy World");
});

test("a named song and album reach the desktop's available Apple player with the requested recording and exclusions", async t => {
  const recordings = [
    [71, "Quiet Water", "North Room Tribute", true], [72, "Quiet Water", "North Room", false],
    [73, "Quiet Waterfalls", "North Room", true], [74, "Pier (feat. Glass)", "North Room", true],
    [75, "Second Pier", "Glass Harbor", true], [76, "Duet", "North Room", true],
    [77, "Duet", "North Room & Glass Harbor", true],
  ].map(([id, title, artist, preview]) => ({
    ...song(id, title, preview ? `https://audio-ssl.itunes.apple.com/fixture/${id}.m4a` : null),
    artistName: artist, trackViewUrl: `https://music.apple.com/us/album/harbor/70?i=${id}`,
    collectionName: "Harbor", trackNumber: id,
  }));
  const albums = ["North Room Tribute", "North Room"].map((artistName, i) => ({
    wrapperType: "collection", collectionId: 69 + i, collectionName: i === 0 ? "Harbor" : "Harbor (Expanded Edition)", artistName,
    collectionViewUrl: `https://music.apple.com/us/album/harbor/${69 + i}`,
  }));
  const catalog = createAppleMusicCatalog({ client: createAppleMusicCatalogClient({ fetchImpl: async input => {
    const url = new URL(input);
    const results = url.pathname === "/lookup"
      ? (url.searchParams.get("id") === "70" ? [recordings[1], recordings[3], recordings[4]] : [recordings[0]])
      : url.searchParams.get("entity") === "album" ? albums : url.searchParams.get("entity") === "song" ? recordings : [];
    return new Response(JSON.stringify({ results }));
  } }) });
  const originalAudio = globalThis.Audio;
  const originalWindow = globalThis.window;
  t.after(() => { globalThis.Audio = originalAudio; globalThis.window = originalWindow; });
  for (const whole of [true, false]) {
    const port = new EventEmitter();
    const nativeLoads = [];
    const samples = [];
    let nativeState;
    globalThis.Audio = class extends EventTarget {
      async play() { samples.push(this.src); this.paused = false; this.dispatchEvent(new Event("playing")); }
      pause() {}
      load() {}
      removeAttribute() {}
    };
    globalThis.window = { moondogApp: {
      onAppleMusic: listen => { nativeState = listen; },
      appleMusic: async command => {
        if (command.type === "play") {
          nativeLoads.push(command);
          queueMicrotask(() => nativeState({ type: "state", status: "playing", token: command.token, index: 0, song: { id: command.ids[0] } }));
        }
        return { canPlay: whole };
      },
    } };
    const player = createWindowPreviewPlayer(port);
    const windowPlayer = createPreviews({ onChange() {}, send: data => port.emit("message", { data: structuredClone(data) }) });
    port.postMessage = message => windowPlayer.receive(structuredClone(message));
    const app = new MoondogApplication({ musicCatalog: catalog, musicPreviewPlayer: player, playbackService: "apple_music",
      importsRoot: "/private/moondog-synthetic-missing-source" });
    const { runtime, faux } = runtimeFor(app);
    t.after(() => { app.close(); player.close(); });
    async function play(prompt, selection) {
      let receipt;
      faux.setResponses([fauxAssistantMessage([fauxToolCall("moondog_music_preview", selection)], { stopReason: "toolUse" }), context => {
        receipt = JSON.parse(context.messages.filter(message => message.role === "toolResult").at(-1).content[0].text);
        return fauxAssistantMessage([fauxText("Done.")]);
      }]);
      await runtime.prompt(prompt);
      return receipt;
    }
    const track = await play("Play Quiet Water by North Room.", { tracks: [{ title: "Quiet Water", artist: "North Room" }] });
    assert.deepEqual(track.playing_in_order, whole ? [{ title: "Quiet Water", artist_credit: "North Room" }] : []);
    assert.deepEqual(nativeLoads.map(load => load.ids), whole ? [["72"]] : []);
    assert.deepEqual(samples, []);
    const duet = await catalog.findPreview({ title: "Duet", artist: "North Room & Glass Harbor", allowCatalogOnly: whole });
    assert.equal(duet.track.artist_credit, "North Room & Glass Harbor");
    const album = await play("Play Harbor by North Room, but leave Glass off this time.", {
      album: { title: "Harbor", artist: "North Room" }, exclude_artists: ["Glass"],
    });
    assert.equal(album.album.artist_credit, "North Room");
    assert.equal(album.album.title, "Harbor (Expanded Edition)");
    assert.equal(album.left_out_by_excluded_artist, 1);
    assert.deepEqual(album.playing_in_order.map(song => song.title), whole ? ["Quiet Water"] : ["Second Pier"]);
    assert.deepEqual((album.queued_in_order ?? []).map(song => song.title), whole ? ["Second Pier"] : []);
    if (whole) nativeState({ type: "state", status: "ended", token: nativeLoads.at(-1).token });
    assert.deepEqual(nativeLoads.map(load => load.ids), whole ? [["72"], ["72"], ["75"]] : []);
    assert.deepEqual(samples, whole ? [] : [recordings[4].previewUrl]);
  }
});

test("with Spotify connected, the prompt keeps its Spotify playback rules", async () => {
  const { faux, runtime } = runtimeFor(application({ spotify: true }));
  faux.setResponses([(context) => {
    assert.doesNotMatch(systemText(context), /Spotify is not connected in this session/u);
    return fauxAssistantMessage([fauxText("Ready.")]);
  }]);
  await runtime.prompt("Hi");
});

test("the chosen music service decides which tools play music, and the rebuilt runtime says so", () => {
  const playback = ["moondog_spotify_player_control", "moondog_spotify_queue_add", "moondog_spotify_queue_batch", "moondog_spotify_device_transfer"];
  const reads = ["moondog_spotify_search", "moondog_spotify_now_playing", "moondog_spotify_queue_status", "moondog_spotify_devices"];
  const app = application({ spotify: true });
  const offered = () => runtimeFor(app).runtime.agent.state;
  let state = offered();
  let names = state.tools.map((tool) => tool.name);
  for (const name of [...playback, ...reads]) assert.ok(names.includes(name), name);
  assert.ok(!names.includes("moondog_music_preview"));
  assert.doesNotMatch(state.systemPrompt, /Session availability/u);

  app.setPlaybackService("apple_music");
  assert.equal(app.spotifyReady(), true);
  assert.equal(app.spotifyPlaybackReady(), false);
  assert.equal(app.musicPreviewReady(), true);
  state = offered();
  names = state.tools.map((tool) => tool.name);
  for (const name of playback) assert.ok(!names.includes(name), name);
  for (const name of [...reads, "moondog_music_preview"]) assert.ok(names.includes(name), name);
  assert.match(state.systemPrompt, /The listener chose Apple Music to play music/u);
  assert.doesNotMatch(state.systemPrompt, /Spotify is not connected in this session/u);
  const blocked = app.toolsStatus().capabilities.filter((capability) => capability.blocked_by === "playback_service_not_spotify").map((capability) => capability.id);
  assert.deepEqual(blocked.sort(), ["spotify.device.transfer", "spotify.player.control", "spotify.queue.add", "spotify.queue.batch"]);

  // Without Spotify, Apple Music is the only way to play either way.
  const offline = application();
  offline.setPlaybackService("apple_music");
  assert.match(runtimeFor(offline).runtime.agent.state.systemPrompt, /Spotify is not connected in this session/u);
});

test("with Apple Music chosen, a queue request answered with previews is not sent on to Spotify's queue", async () => {
  const played = [];
  const app = application({ played, spotify: true });
  app.setPlaybackService("apple_music");
  const { faux, runtime } = runtimeFor(app);
  assert.ok(runtime.agent.state.tools.some((tool) => tool.name === "moondog_spotify_discover"), "Spotify reads stay");
  let continued = false;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_music_preview", { tracks: [{ title: "Wind of Change", artist: "Scorpions" }] })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("Here's a 30-second preview. The full song is on Apple Music.")]),
    () => { continued = true; return fauxAssistantMessage([fauxText("Queued on Spotify.")]); },
  ]);
  const result = await runtime.prompt("Queue three Scorpions songs");
  assert.equal(continued, false, "no host continuation asks for moondog_spotify_queue_batch");
  assert.match(result.text, /30-second preview/u);
  assert.equal(played.length, 1);
});

test("with Apple Music chosen, a queue request carries no Spotify queue budgets or playlist block", () => {
  const app = application({ spotify: true });
  app.beginPrompt({ text: "Queue three Scorpions songs" });
  assert.equal(app.spotifyPlaybackContextStatus().queue_request.requested, 3);
  assert.throws(() => app.requireSpotifyPlaylistCreationFlow(), { code: "spotify_queue_not_playlist" });
  app.endPrompt();
  app.setPlaybackService("apple_music");
  app.beginPrompt({ text: "Queue three Scorpions songs" });
  assert.equal(app.spotifyPlaybackContextStatus().queue_request, null);
  assert.doesNotThrow(() => app.requireSpotifyPlaylistCreationFlow());
  app.endPrompt();
});

test("switching to Apple Music preserves the playback reply after a catalog lookup for missing songs", async (t) => {
  const played = [];
  const app = application({ played, spotify: true, wholeSongs: true, discovery: true });
  t.after(() => app.close());
  app.setPlaybackService("apple_music");
  const { faux, runtime } = runtimeFor(app);
  const reply = "Apple Music 正在放 Scorpions 的 Wind of Change。另一首没找到。";
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_music_preview", { tracks: [
      { title: "Wind of Change", artist: "Scorpions" },
      { title: "Not A Real Song", artist: "Scorpions" },
    ] })], { stopReason: "toolUse" }),
    (context) => {
      const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === "moondog_music_preview");
      const value = JSON.parse(result.content[0].text);
      assert.equal(result.isError, false);
      assert.equal(value.plays, "whole_songs");
      assert.deepEqual(value.playing_in_order.map((track) => track.title), ["Wind of Change"]);
      assert.equal(value.not_found.length, 1);
      return fauxAssistantMessage([fauxToolCall("moondog_music_catalog_search", { queries: ["Scorpions"], limit: 2 })], { stopReason: "toolUse" });
    },
    (context) => {
      const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === "moondog_music_catalog_search");
      assert.equal(result.isError, false, result.content[0].text);
      assert.ok(JSON.parse(result.content[0].text).candidate_set_id, "the lookup must exercise the external-candidate guard");
      return fauxAssistantMessage([fauxText(reply)]);
    },
  ]);
  let shown = "";
  const tools = [];
  const result = await runtime.prompt("嗯，我换成 Apple Music。", {
    onTextDelta: (delta) => { shown += delta; },
    onTextReplace: (text) => { shown = text; },
    onToolStart: ({ capabilityId }) => tools.push(capabilityId),
  });
  assert.equal(result.text, reply);
  assert.equal(shown, reply);
  assert.equal(runtime.agent.state.messages.at(-1).content[0].text, reply, "the next turn must not inherit a false playlist failure");
  assert.deepEqual(tools, ["music.preview.play", "music.catalog.track_search"]);
  assert.equal(played.length, 1);
  assert.equal("playlist_plan" in result, false);
});

test("catalog lookups do not turn other playback outcomes into playlist failures", async (t) => {
  for (const [service, outcome] of [
    ["apple_music", "preview"], ["apple_music", "not_found"], ["apple_music", "failed"],
    ["netease", "playing"], ["netease", "queued"], ["netease", "none"], ["netease", "failed"],
  ]) {
    await t.test(`${service}: ${outcome}`, async (t) => {
      const played = [];
      const app = application({ played, discovery: true, neteasePlayer: {
        ready: () => true,
        play: async () => {
          if (outcome === "failed") throw new Error("Playback unavailable");
          return { mode: outcome, songs: outcome === "none" ? [] : [{ title: "Wind of Change", artists: ["Scorpions"], playable: true }] };
        },
      } });
      t.after(() => app.close());
      app.setPlaybackService(service);
      if (outcome === "failed") app.musicPreviewPlayer.play = async () => { throw new Error("Playback unavailable"); };
      const { faux, runtime } = runtimeFor(app);
      const tool = service === "apple_music" ? "moondog_music_preview" : "moondog_netease_play";
      const tracks = [{ title: outcome === "not_found" ? "Not A Real Song" : "Wind of Change", artist: "Scorpions" }];
      const reply = outcome === "failed" || outcome === "none" || outcome === "not_found"
        ? "这首没能播放。" : "已交给播放器。";
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall("moondog_music_catalog_search", { queries: ["Scorpions"], limit: 2 })], { stopReason: "toolUse" }),
        (context) => {
          const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === "moondog_music_catalog_search");
          assert.equal(result.isError, false, result.content[0].text);
          assert.ok(JSON.parse(result.content[0].text).candidate_set_id);
          return fauxAssistantMessage([fauxToolCall(tool, service === "apple_music" ? { tracks }
            : { songs: tracks, mode: outcome === "queued" ? "queue" : "play", user_intent: "听一首歌" })], { stopReason: "toolUse" });
        },
        (context) => {
          const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === tool);
          assert.equal(result.isError, outcome === "failed", result.content[0].text);
          return fauxAssistantMessage([fauxText(reply)]);
        },
      ]);
      assert.equal((await runtime.prompt("放首歌")).text, reply);
      assert.equal(played.length, service === "apple_music" && outcome === "preview" ? 1 : 0);
    });
  }
});

test("a catalog search alone, such as checking whether a song is there, keeps the model's reply", async () => {
  const app = application({ discovery: true });
  const { faux, runtime } = runtimeFor(app);
  const reply = "我又在 Apple Music 搜了一遍，这次的结果里没有刘森的《疯土》。";
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_music_catalog_search", { queries: ["Scorpions"], limit: 2 })], { stopReason: "toolUse" }),
    (context) => {
      const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === "moondog_music_catalog_search");
      assert.ok(JSON.parse(result.content[0].text).candidate_set_id, "the lookup must exercise the external-candidate guard");
      return fauxAssistantMessage([fauxText(reply)]);
    },
  ]);
  try {
    const result = await runtime.prompt("apple music我搜了，明明是有的");
    assert.equal(result.text, reply);
    assert.equal(runtime.agent.state.messages.at(-1).content[0].text, reply);
  } finally {
    app.close();
  }
});

test("non-Spotify playback instructions use the selected service's verification, not a playlist gate", () => {
  for (const service of ["apple_music", "netease"]) {
    const app = application({ spotify: true, discovery: true, neteasePlayer: { ready: () => true } });
    try {
      app.setPlaybackService(service);
      const { systemPrompt, tools } = runtimeFor(app).runtime.agent.state;
      const availability = systemPrompt.slice(systemPrompt.indexOf("Session availability:"));
      assert.match(availability, /Playback verification belongs to the selected music service/u);
      assert.match(availability, /do not run another catalog search or playlist planner just to recheck a successful playback result/u);
      assert.match(availability, /service change continues the current listening request/u);
      const catalogSearch = tools.find((tool) => tool.name === "moondog_music_catalog_search");
      assert.ok(catalogSearch);
      assert.doesNotMatch(catalogSearch.description, /before returning any track list/u);
      assert.match(catalogSearch.description, /For a playlist plan/u);
    } finally { app.close(); }
  }
});

test("playing a song does not validate a separately requested playlist plan", async (t) => {
  const app = application({ discovery: true });
  t.after(() => app.close());
  const { faux, runtime } = runtimeFor(app);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_music_preview", { tracks: [{ title: "Wind of Change", artist: "Scorpions" }] })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("moondog_playlist_plan", {
      intent: "Also draft a playlist",
      requested_track_count: 1,
      candidate_set_ids: ["unregistered-candidates"],
      track_refs: [{ track_ref_id: "unregistered-track", selection_reason: "An invented selection" }],
      ordering_notes: "An invented order",
    })], { stopReason: "toolUse" }),
    (context) => {
      const result = context.messages.find((message) => message.role === "toolResult" && message.toolName === "moondog_playlist_plan");
      assert.equal(result.isError, true);
      return fauxAssistantMessage([fauxText("Here's the playlist.")]);
    },
  ]);
  const result = await runtime.prompt("放首歌，再给我做个歌单方案");
  assert.match(result.text, /无法验证这次 playlist plan/u);
  assert.equal("playlist_plan" in result, false);
});

test("a song played after a plan failed is reported in the model's words", async (t) => {
  for (const plays of [true, false]) {
    const played = [];
    const app = application({ played, discovery: true });
    t.after(() => app.close());
    const { faux, runtime } = runtimeFor(app);
    const reply = "Playing Wind of Change by Scorpions.";
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("moondog_playlist_plan", {
        intent: "Late night", requested_track_count: 1, candidate_set_ids: ["unregistered-candidates"],
        track_refs: [{ track_ref_id: "unregistered-track", selection_reason: "Fits" }], ordering_notes: "One song",
      })], { stopReason: "toolUse" }),
      ...(plays ? [fauxAssistantMessage([fauxToolCall("moondog_music_preview", { tracks: [{ title: "Wind of Change", artist: "Scorpions" }] })], { stopReason: "toolUse" })] : []),
      fauxAssistantMessage([fauxText(reply)]),
    ]);
    let shown = "";
    const result = await runtime.prompt("Play me something late-night.", {
      onTextDelta: (delta) => { shown += delta; }, onTextReplace: (text) => { shown = text; } });
    assert.equal(played.length, plays ? 1 : 0);
    if (plays) assert.equal(result.text, reply);
    else assert.match(result.text, /could not validate this playlist plan/u);
    assert.equal(shown, result.text);
    assert.equal(runtime.agent.state.messages.at(-1).content[0].text, result.text);
  }
});

test("music that could not play after a plan failed is explained in the model's words", async (t) => {
  const song = { title: "Wind of Change", artist: "Scorpions" };
  const missing = { title: "Not A Real Song", artist: "Scorpions" };
  const record = "00000000-0000-4000-8000-000000000001";
  for (const [label, tool, args, prepare] of [
    ["not found", "moondog_music_preview", { tracks: [missing] }],
    ["player failed", "moondog_music_preview", { tracks: [song] }, (app) => { app.musicPreviewPlayer.play = async () => { throw new Error("offline"); }; }],
    ["library song not found", "moondog_collection_play", { playlist_id: "rain" }, (app) => { app.playLibrary = async () => ({ state: "not_found", not_found: 1 }); }],
    ["library failed", "moondog_collection_play", { playlist_id: "rain" }, (app) => { app.playLibrary = async () => { throw new Error("offline"); }; }],
    ["made track played", "moondog_play_made_track", { id: record }, (app) => { app.playMadeTrack = async () => ({ state: "playing", track: { id: record, title: "Night Bus" }, chosen_by: "listener" }); }],
    ["made track gone", "moondog_play_made_track", { id: record }, (app) => { app.playMadeTrack = async () => { throw new Error("gone"); }; }],
  ]) {
    const app = application({ discovery: true });
    t.after(() => app.close());
    app.libraryStore = await openLibraryStore({ databasePath: ":memory:" });
    app.localGenerator = { ready: () => true, recentTracks: () => [] };
    app.musicPreviewPlayer.playGenerated = () => {};
    prepare?.(app);
    const { faux, runtime } = runtimeFor(app);
    const reply = `What happened: ${label}.`;
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("moondog_playlist_plan", {
        intent: "Late night", requested_track_count: 1, candidate_set_ids: ["unregistered-candidates"],
        track_refs: [{ track_ref_id: "unregistered-track", selection_reason: "Fits" }], ordering_notes: "One song",
      })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall(tool, args)], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText(reply)]),
    ]);
    assert.equal((await runtime.prompt("Play me something late-night.")).text, reply, label);
  }
});

test("a model refusal after music started keeps the song and the reason", async (t) => {
  const run = async (title, finish) => {
    const app = application();
    t.after(() => app.close());
    const models = addMoondogModel(createModels(), { code: "md-0123456789abcdefghjkmnpq" }, {});
    let requests = 0;
    const runtime = new PiAgentRuntime({ application: app, models, model: models.getModel("moondog", "moondog"), provider: "moondog", modelId: "moondog",
      modelRetryDelay: async () => {},
      modelFetch: async () => {
        requests += 1;
        if (requests > 1) return finish();
        const chunk = { id: "1", object: "chat.completion.chunk", created: 1, model: "moondog", choices: [{ index: 0, finish_reason: "tool_calls",
          delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function",
            function: { name: "moondog_music_preview", arguments: JSON.stringify({ tracks: [{ title, artist: "Scorpions" }] }) } }] } }] };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
      } });
    return runtime.prompt("Play it.");
  };
  const refuse = () => Response.json({ error: { code: "daily_allowance_used", message: "used" } }, { status: 429 });
  const refused = await run("Wind of Change", refuse);
  assert.equal(refused.status, "interrupted");
  assert.match(refused.text, /- Wind of Change - Scorpions$/u);
  assert.equal(refused.refusal.code, "moondog_daily_allowance_used");
  assert.match(refused.refusal.message, /today's Moondog allowance/u);
  assert.equal("connectionFailed" in refused, false);

  const dropped = await run("Wind of Change", () => { throw new TypeError("fetch failed"); });
  assert.equal(dropped.status, "interrupted");
  assert.match(dropped.text, /- Wind of Change - Scorpions$/u);
  assert.equal(dropped.connectionFailed, true);
  assert.equal("refusal" in dropped, false);

  // Nothing played, so the error itself reaches the surface, and says that a tool ran.
  await assert.rejects(run("Not A Real Song", refuse), { code: "moondog_daily_allowance_used", toolsExecuted: true });
});

test("any error after a tool ran says so, and one before any tool does not", async (t) => {
  for (const ran of [true, false]) {
    const app = application();
    t.after(() => app.close());
    const { faux, runtime } = runtimeFor(app);
    faux.setResponses([
      ...(ran ? [fauxAssistantMessage([fauxToolCall("moondog_music_preview", { tracks: [{ title: "Not A Real Song", artist: "Scorpions" }] })], { stopReason: "toolUse" })] : []),
      fauxAssistantMessage([], { stopReason: "error", errorMessage: "400 bad request" }),
    ]);
    await assert.rejects(runtime.prompt("Play it."), (error) => {
      assert.notEqual(error.code, "model_connection_failed");
      assert.equal(error.toolsExecuted === true, ran);
      return true;
    });
  }
});

test("a turn that breaks after music started still names the music", async (t) => {
  const song = { title: "Wind of Change", artist: "Scorpions" };
  for (const [service, [name, args], line] of [
    ["apple_music", ["moondog_music_preview", { tracks: [song] }], "- Wind of Change - Scorpions"],
    ["netease", ["moondog_netease_play", { songs: [song], user_intent: "play a song" }], "- Wind of Change - Scorpions"],
    ["apple_music", ["moondog_collection_play", {}], "- Rain"],
    ["apple_music", ["moondog_play_made_track", { id: "00000000-0000-4000-8000-000000000001" }], "- Night Bus"],
  ]) for (const stops of [false, true]) {
    const app = application({ neteasePlayer: { ready: () => true,
      play: async () => ({ mode: "playing", songs: [{ title: song.title, artists: [song.artist], playable: true }] }) } });
    t.after(() => app.close());
    app.libraryStore = await openLibraryStore({ databasePath: ":memory:" });
    const rain = app.libraryStore.savePlaylist({ name: "Rain", entries: [{ kind: "song", title: song.title, artist_credit: song.artist }] });
    app.musicPreviewPlayer.playList = async () => {};
    app.localGenerator = { ready: () => true, recentTracks: () => [] };
    app.musicPreviewPlayer.playGenerated = () => {};
    app.playMadeTrack = async ({ id }) => ({ state: "playing", track: { id, title: "Night Bus" }, chosen_by: "listener" });
    app.setPlaybackService(service);
    const { faux, runtime } = runtimeFor(app);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall(name, name === "moondog_collection_play" ? { playlist_id: rain.id } : args)], { stopReason: "toolUse" }),
      () => {
        if (stops) runtime.abort();
        return fauxAssistantMessage([], { stopReason: "error", errorMessage: "fetch failed" });
      },
    ]);
    const result = await runtime.prompt("Play it.");
    const heading = stops ? "Cancelled further work." : "The reply was interrupted. Here is what Moondog recorded.";
    assert.equal(result.status, stops ? "aborted" : "interrupted", name);
    assert.equal(result.text, `${heading}\n\n${line}`);
    let seen;
    faux.setResponses([(context) => { seen = context.messages; return fauxAssistantMessage([fauxText("That one.")]); }]);
    await runtime.prompt("Which song was that?");
    assert.equal(seen.filter((message) => message.role === "assistant").at(-1).content[0].text, result.text);
  }
});

test("a turn that breaks after nothing played still reports the lost connection and that a tool ran", async (t) => {
  const app = application({});
  t.after(() => app.close());
  app.setPlaybackService("apple_music");
  const { faux, runtime } = runtimeFor(app);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("moondog_music_preview", { tracks: [{ title: "Not A Real Song", artist: "Scorpions" }] })], { stopReason: "toolUse" }),
    fauxAssistantMessage([], { stopReason: "error", errorMessage: "fetch failed" }),
  ]);
  await assert.rejects(runtime.prompt("Play it."), { code: "model_connection_failed", toolsExecuted: true });
});

test("host notes reach the agent's instructions, and the terminal passes none", async () => {
  const withNotes = runtimeFor(new MoondogApplication({ agentHostNotes: ["This is Moondog's public demo on its website."] }));
  withNotes.faux.setResponses([(context) => {
    assert.match(systemText(context), /About this session:(?:\n|\\n)- This is Moondog.s public demo on its website\./u);
    return fauxAssistantMessage([fauxText("Hi.")]);
  }]);
  await withNotes.runtime.prompt("Hi");
  const plain = runtimeFor(new MoondogApplication({}));
  plain.faux.setResponses([(context) => {
    assert.doesNotMatch(systemText(context), /About this session:/u);
    return fauxAssistantMessage([fauxText("Hi.")]);
  }]);
  await plain.runtime.prompt("Hi");
});
