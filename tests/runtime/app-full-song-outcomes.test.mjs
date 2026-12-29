import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createWindowPreviewPlayer } from "../../app/preview-player.mjs";
import { createPreviews } from "../../app/renderer/previews.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { openEphemeralListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";

const made = { generated: true, id: "7a2d3c4e-5f60-4a71-9b82-1c2d3e4f5a6b", title: "Tide Glass" };
const song = (id, onFullSongOutcome) => ({
  title: "Paper Moons", artist_credit: "The Rivers",
  preview_url: "https://audio-ssl.itunes.apple.com/fixture.m4a",
  catalog_url: `https://music.apple.com/us/album/fixture/1?i=${id}`, onFullSongOutcome,
});

async function desktop(t, { checked = true, helper = true, failCheck = false } = {}) {
  const port = new EventEmitter();
  const loads = [];
  const audioSources = [];
  const nativeCommands = [];
  let audio, fromNative, failedPlay = false, canPlay = true;
  let clock = Date.parse("2026-10-03T12:00:00Z");
  t.mock.method(Date, "now", () => clock);
  const originalAudio = globalThis.Audio;
  const originalWindow = globalThis.window;
  globalThis.Audio = class extends EventTarget {
    constructor() { super(); audio = this; }
    async play() { audioSources.push(this.src); }
    pause() {}
    load() {}
    removeAttribute() {}
  };
  globalThis.window = { moondogApp: {
    onAppleMusic: cb => { fromNative = cb; },
    appleMusic: async cmd => {
      nativeCommands.push(cmd.type);
      if (cmd.type === "check" && failCheck) throw new Error("Fixture helper exited");
      if (cmd.type === "play") { loads.push(cmd); if (failedPlay) return { error: "unavailable" }; }
      return { canPlay };
    },
  } };
  if (!helper) globalThis.window = {};
  const host = createWindowPreviewPlayer(port);
  const view = createPreviews({ onChange() {}, send: data => port.emit("message", { data: structuredClone(data) }) });
  // A host callback crossing the renderer boundary would fail here as it does on Electron's MessagePort.
  port.postMessage = message => view.receive(structuredClone(message));
  t.after(() => { host.close(); globalThis.Audio = originalAudio; globalThis.window = originalWindow; });
  if (checked) await view.check();
  function native(index, positionMs, status = "playing", { duration = 60_000, elapsed = 0, run = loads.at(-1), id = run.ids[index] } = {}) {
    clock += elapsed;
    fromNative({ type: "state", token: run.token, status, index, positionMs,
      ...(id ? { song: { id, title: "Paper Moons", artist: "The Rivers", durationMs: duration } } : {}) });
  }
  const media = type => {
    if (type === "playing" || type === "pause") audio.paused = type === "pause";
    audio.dispatchEvent(new Event(type));
  };
  return { host, view, loads, audioSources, native, nativeCommands, media, audioElement: () => audio,
    hostCapability: canPlay => port.emit("message", { data: { type: "whole-songs", canPlay } }),
    iso: () => new Date(clock).toISOString(), exited: () => fromNative({ type: "exited" }),
    previewsOnly: async () => { canPlay = false; await view.check(); }, failPlay: () => { failedPlay = true; } };
}

test("the host can check a cold native player without asking for permission or touching playback", async t => {
  for (const [name, options, expected, commands] of [
    ["entitled", {}, true, ["check"]], ["helper failed", { failCheck: true }, false, ["check"]],
    ["no helper", { helper: false }, false, []],
  ]) await t.test(name, async child => {
    const { host, view, nativeCommands, audioSources } = await desktop(child, { checked: false, ...options });
    assert.equal(view.fullStatus(), null);
    assert.deepEqual(await Promise.all([host.checkWholeSongs(), host.checkWholeSongs()]), [expected, expected]);
    assert.deepEqual(nativeCommands, commands);
    assert.deepEqual(audioSources, []);
    assert.equal(view.active(), false);
  });
});

test("a more-like-this turn sees a Library selection loading until the desktop player starts it", async t => {
  for (const mode of ["preview", "full song", "fallback preview"]) await t.test(mode, async child => {
    const { host, view, native, media, failPlay } = await desktop(child, { helper: mode !== "preview" });
    const track = song("71");
    let phonePlaying = true;
    const phone = { type: "track", name: "Remote Signal", artists: ["Phone Choir"], uri: "spotify:track:phone1" };
    const spotify = { currentPlayer: async () => ({ state: "available", is_playing: phonePlaying, item: phone,
      device: { type: "Smartphone", name: "Fictional phone" } }), queue: async () => ({ queue: [] }) };
    const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
    const app = new MoondogApplication({ importsRoot: "/moondog-fictional-missing-source", libraryStore,
      playbackService: "spotify", musicPreviewPlayer: host, musicCatalog: { findPreview: async () => ({ state: "resolved", track }) },
      spotifyConnection: { service: spotify, ready: () => true, missingScopes: () => [] } });
    child.after(() => app.close());
    const faux = fauxProvider(), models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
    const read = async () => {
      let result;
      faux.setResponses([fauxAssistantMessage([fauxToolCall("moondog_listening_now", {})], { stopReason: "toolUse" }), context => {
        const message = context.messages.findLast(item => item.role === "toolResult" && item.toolName === "moondog_listening_now");
        result = JSON.parse(message.content[0].text);
        return fauxAssistantMessage([fauxText("Here is the listening reference.")]);
      }]);
      await runtime.prompt("More like this, please.");
      return result;
    };
    const { id } = libraryStore.savePlaylist({ name: "Night notes", entries: [{ title: track.title, artist: track.artist_credit }] });
    if (mode === "full song") { host.playGenerated(made); media("playing"); }
    if (mode === "fallback preview") failPlay();
    const loading = Promise.withResolvers();
    const unsubscribe = host.subscribe(event => { if (event.type === "loading") loading.resolve(); });
    const receipt = app.playLibrary({ playlistId: id, entryId: libraryStore.playlist(id).entries[0].id, withAppleMusic: true });
    await loading.promise;
    unsubscribe();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(view.state().full === true, mode === "full song");
    assert.equal(view.state().playing, false);
    // The outgoing audio element can dispatch its pause after MusicKit has begun loading the new queue.
    if (mode === "full song") media("pause");
    let snapshot = await read();
    assert.equal(snapshot.active, "spotify");
    assert.deepEqual(snapshot.sources.map(row => [row.state, row.song.title, ...row.song.artists]),
      [["playing", "Remote Signal", "Phone Choir"], ["loading", track.title, track.artist_credit]]);
    assert.equal(snapshot.sources[1].from.loading_position, 1);
    phonePlaying = false;
    snapshot = await read();
    assert.equal(snapshot.active, "moondog");
    assert.equal(snapshot.sources[0].state, "loading");
    phonePlaying = true;
    if (mode === "full song") native(0, 0);
    else media("playing");
    assert.equal((await receipt).playing, 1);
    assert.equal(view.state().playing, true);
    snapshot = await read();
    assert.equal(snapshot.active, "moondog");
    assert.deepEqual([snapshot.sources[0].state, snapshot.sources[0].song.title], ["playing", track.title]);
    if (mode === "preview") {
      media("waiting");
      assert.equal(view.state().playing, false);
      assert.equal((await read()).active, "spotify");
      media("playing");
      assert.equal(view.state().playing, true);
    }
  });
});

test("a checked desktop plays a catalog-only song, a made track and a second catalog-only song in order", async t => {
  const { host, view, loads, native, media, audioSources } = await desktop(t, { checked: false });
  const first = { ...song("71"), title: "North", preview_url: null, catalog_url: "https://music.apple.com/us/song/north/71" };
  const last = { ...song("72"), title: "South", preview_url: null, catalog_url: null, catalog_id: "72" };
  const mixed = [first, made, last];
  assert.deepEqual(host.playList(mixed), [made]);
  assert.deepEqual(loads, []);
  host.stop();
  audioSources.length = 0;
  await view.check();
  assert.deepEqual(host.playList(mixed), mixed);
  native(0, 0);
  native(0, 60_000, "ended", { elapsed: 60_000 });
  assert.equal(view.state().generated, true);
  media("ended");
  assert.deepEqual(loads.map(load => load.ids), [["71"], ["72"]]);
  native(0, 0);
  native(0, 60_000, "ended", { elapsed: 60_000 });
  assert.equal(view.active(), false);
  assert.deepEqual(audioSources, [`moondog-media://generated/${made.id}`]);
});

test("an unavailable catalog-only recording fails without credit and the next playable recording starts", async t => {
  const { host, view, native, media, hostCapability, previewsOnly, audioSources } = await desktop(t);
  const outcomes = [];
  const fullOnly = { ...song("81", outcome => outcomes.push(outcome)), preview_url: null };
  const later = { ...fullOnly, catalog_url: song("82").catalog_url };
  const preview = song("83", outcome => outcomes.push(outcome));
  const failed = [];
  host.subscribe(event => { if (event.type === "failed") failed.push(event.position); });
  host.playList([fullOnly, made, later, preview]);
  native(0, 0);
  native(0, 5000, "playing", { elapsed: 5000 });
  await previewsOnly();
  assert.deepEqual(failed, [1]);
  assert.equal(view.state().generated, true);
  media("ended");
  assert.deepEqual(failed, [1, 3]);
  assert.deepEqual(audioSources, [`moondog-media://generated/${made.id}`, preview.preview_url]);
  assert.deepEqual(outcomes, []);
  // The window already lost permission, but the core's last report still allowed this starting queue.
  hostCapability(true);
  host.playList([fullOnly, made]);
  assert.deepEqual(failed, [1, 3, 1]);
  assert.equal(host.nowPlaying().position, 2);
  assert.equal(view.state().generated, true);
});

test("a native play failure passes over a previewless song and keeps an ordinary preview fallback", async t => {
  const { host, view, media, exited, failPlay, audioSources } = await desktop(t);
  const outcomes = [];
  const fullOnly = { ...song("91", outcome => outcomes.push(outcome)), preview_url: null };
  const preview = song("92", outcome => outcomes.push(outcome));
  const failed = [];
  host.subscribe(event => { if (event.type === "failed") failed.push(event.position); });
  host.playList([fullOnly, made]);
  exited();
  assert.equal(host.wholeSongs(), false);
  assert.equal(view.state().generated, true);
  host.stop();
  await view.check();
  failPlay();
  host.playList([fullOnly, made, preview]);
  await Promise.resolve();
  assert.equal(view.state().generated, true);
  media("ended");
  await Promise.resolve();
  assert.deepEqual(failed, [1, 1]);
  assert.deepEqual(audioSources, [`moondog-media://generated/${made.id}`, `moondog-media://generated/${made.id}`, preview.preview_url]);
  assert.deepEqual(outcomes, []);
});

test("a fresh desktop preview queue recovers after failures in previous queues", async t => {
  const { host, view, media, audioElement } = await desktop(t, { helper: false });
  const rows = [song("31"), song("32"), song("33")];
  for (let i = 0; i < 2; i++) {
    const single = host.play([rows[0]], { confirmStart: true });
    media("error");
    assert.deepEqual(await single, { started: null, queued: [], failed: [rows[0]] });
  }
  const oldAudio = audioElement();
  const receipt = host.play(rows, { confirmStart: true });
  oldAudio.paused = false;
  oldAudio.dispatchEvent(new Event("playing"));
  oldAudio.dispatchEvent(new Event("error"));
  assert.equal(host.nowPlaying().state, "loading");
  assert.equal(host.nowPlaying().position, 1);
  media("error");
  assert.equal(host.nowPlaying().position, 2);
  assert.equal(view.state().playing, false);
  media("playing");
  const confirmed = await receipt;
  assert.equal(confirmed.started, rows[1]);
  assert.equal(confirmed.startedAs, "preview");
  assert.equal(confirmed.failed[0], rows[0]);
  assert.equal(confirmed.queued[0], rows[2]);
  view.next();
  media("playing");
  assert.equal(host.nowPlaying().position, 3);
  assert.equal(view.state().playing, true);
});

test("only a matching MusicKit playing report confirms the desktop recording", async t => {
  const { host, view, native } = await desktop(t);
  const rows = [song("41"), song("42")];
  const receipt = host.play(rows, { confirmStart: true });
  native(0, 0, "playing", { id: "999" });
  assert.equal(host.nowPlaying().state, "loading");
  native(0, 0, "paused");
  view.toggle();
  native(0, 0, "paused");
  assert.equal(view.state().playing, false);
  native(1, 0, "playing");
  assert.deepEqual(await receipt, { started: rows[1], startedAs: "full_song", queued: [], failed: [] });
});

test("native song fallback and a helper exit before the first song preserve the actual playback mode", async t => {
  const { host, view, exited, native, nativeCommands, media, failPlay, audioSources } = await desktop(t);
  const rows = [song("51"), song("52")];
  const first = host.play(rows, { confirmStart: true });
  exited();
  assert.equal(host.wholeSongs(), false);
  assert.equal(view.state().playing, false);
  assert.equal(audioSources.at(-1), rows[0].preview_url);
  assert.equal(nativeCommands.at(-1), "play");
  media("playing");
  assert.deepEqual(await first, { started: rows[0], startedAs: "preview", queued: [rows[1]], failed: [] });

  await view.check();
  const full = host.play(rows, { confirmStart: true });
  native(0, 0);
  assert.equal((await full).startedAs, "full_song");
  exited();
  assert.equal(host.wholeSongs(), false);
  assert.equal(view.state(), null);
  assert.equal(nativeCommands.at(-1), "play");

  await view.check();
  failPlay();
  const fallback = host.play(rows, { confirmStart: true });
  await Promise.resolve();
  media("playing");
  assert.equal(host.wholeSongs(), true);
  assert.equal((await fallback).startedAs, "preview");
  exited();
  assert.equal(host.wholeSongs(), false);
  assert.equal(view.state().playing, true);
  const mix = host.playList([made, ...rows], { confirmStart: true });
  media("playing");
  assert.deepEqual(await mix, { started: made, startedAs: "made", queued: rows, failed: [] });
});

test("the desktop attributes full-song progress across matching titles, repeated IDs, and mixed appends", async t => {
  const { host, view, loads, native, media, iso } = await desktop(t);
  const outcomes = [];
  const pick = (id, label) => song(id, result => outcomes.push([label, result]));
  host.play([pick("11", "first"), pick("12", "second")]);
  host.enqueueGenerated(made);
  const appended = [pick("11", "third"), pick("11", "fourth")];
  assert.deepEqual(await host.enqueuePreviews(appended), appended);
  assert.deepEqual(loads.map(load => load.ids), [["11", "12"]]);
  native(0, 0, "playing", { duration: 20_000 });
  native(0, 5000, "playing", { duration: 20_000, elapsed: 5000 });
  native(0, 6000, "paused", { duration: 20_000, elapsed: 1000 });
  native(0, 6000, "playing", { duration: 20_000, elapsed: 80_000 });
  native(0, 11_000, "playing", { duration: 20_000, elapsed: 5000 });
  native(0, 16_000, "playing", { duration: 20_000, elapsed: 5000 });
  native(1, 0, "playing", { elapsed: 4000 });
  assert.deepEqual(outcomes, [["first", { outcome: "completed", heardMs: 20_000, at: iso() }]]);
  native(1, 5000, "playing", { elapsed: 5000 });
  view.next();
  assert.deepEqual(outcomes.at(-1), ["second", { outcome: "skipped", heardMs: 5000, at: iso() }]);
  assert.equal(view.state().title, made.title);
  media("ended");
  assert.deepEqual(loads.at(-1).ids, ["11"]);
  const firstTwin = loads.at(-1);
  native(0, 0);
  for (let ms = 5000; ms <= 35_000; ms += 5000) native(0, ms, "playing", { elapsed: 5000 });
  view.next();
  assert.deepEqual(outcomes.at(-1), ["third", { outcome: "partial", heardMs: 35_000, at: iso() }]);
  const secondTwin = loads.at(-1);
  assert.notEqual(secondTwin.token, firstTwin.token);
  native(0, 60_000, "ended", { run: firstTwin });
  native(0, 0, "playing", { duration: 10_000 });
  native(0, 5000, "playing", { elapsed: 5000, duration: 10_000 });
  native(0, 10_000, "ended", { elapsed: 5000, duration: 10_000 });
  native(0, 10_000, "ended", { run: secondTwin, duration: 10_000 });
  assert.deepEqual(outcomes.at(-1), ["fourth", { outcome: "completed", heardMs: 10_000, at: iso() }]);
  assert.equal(outcomes.length, 4);
  assert.equal(host.supportsFullSongOutcomes, true);
});

test("seeking counts only audible progress and a restarted occurrence cannot acquire a second outcome", async t => {
  const { host, view, native, iso } = await desktop(t);
  const outcomes = [];
  const pick = song("17", result => outcomes.push(result));
  host.play([pick]);
  native(0, 0);
  native(0, 5000, "playing", { elapsed: 5000 });
  view.seek(55_000);
  native(0, 55_000);
  native(0, 58_000, "playing", { elapsed: 3000 });
  view.next();
  assert.deepEqual(outcomes, [{ outcome: "skipped", heardMs: 8000, at: iso() }]);
  host.play([pick]);
  native(0, 0);
  native(0, 5000, "playing", { elapsed: 5000 });
  view.previous();
  native(0, 0);
  native(0, 5000, "playing", { elapsed: 5000 });
  view.next();
  assert.equal(outcomes.length, 1);
  host.play([pick]);
  native(0, 0);
  native(0, 5000, "playing", { elapsed: 5000 });
  // A position changed by an external seek does not prove the intervening song was heard.
  native(0, 58_000, "playing", { elapsed: 200 });
  native(0, 60_000, "ended", { elapsed: 2000 });
  host.play([pick]);
  native(0, 0);
  native(0, 5000, "playing", { elapsed: 5000 });
  native(0, 0, "playing", { elapsed: 300 });
  native(0, 5000, "playing", { elapsed: 5000 });
  view.next();
  assert.equal(outcomes.length, 1);
});

test("the append acknowledgement binds the callback before the next player report and a native wrap closes the last song", async t => {
  const { host, view, native, iso } = await desktop(t);
  const results = [];
  const pick = song("31", result => results.push(result));
  host.play([song("30")]);
  const pending = host.enqueuePreviews([song("30"), pick]);
  view.jump(1);
  native(1, 0, "playing", { duration: 12_000 });
  native(1, 5000, "playing", { elapsed: 5000, duration: 12_000 });
  native(1, 10_000, "playing", { elapsed: 5000, duration: 12_000 });
  native(0, 0, "ended", { elapsed: 2000 });
  assert.deepEqual(results, [{ outcome: "completed", heardMs: 12_000, at: iso() }]);
  assert.equal((await pending).length, 2);
});

test("preview audio, failed or replaced playback, removed songs, and paused-only reports leave no outcome", async t => {
  const { host, view, loads, native, media, exited, previewsOnly, failPlay } = await desktop(t);
  const outcomes = [];
  const pick = song("21", result => outcomes.push(result));
  const another = song("22", result => outcomes.push(result));
  host.play([pick]);
  native(0, 0);
  native(0, 5000, "playing", { elapsed: 5000 });
  const replaced = loads.at(-1);
  host.play([pick, another]);
  native(0, 60_000, "ended", { run: replaced, elapsed: 55_000 });
  native(0, 0, "paused");
  native(0, 16_000, "paused", { elapsed: 16_000 });
  view.remove(1);
  native(1, 0);
  native(1, 20_000, "ended", { duration: 20_000, elapsed: 20_000 });
  host.play([pick]);
  native(0, 0);
  native(0, 5000, "playing", { elapsed: 5000 });
  exited();
  host.play([pick]);
  native(0, 0);
  native(0, 5000, "playing", { elapsed: 5000 });
  native(0, 5000, "stopped");
  host.play([pick]);
  native(0, 0, "playing", { id: "99" });
  native(0, 5000, "playing", { id: "99", elapsed: 5000 });
  view.next();
  failPlay();
  host.play([pick]);
  await Promise.resolve();
  media("error");
  await previewsOnly();
  host.play([pick]);
  media("playing");
  media("ended");
  assert.deepEqual(outcomes, []);
});

test("a late full-song outcome belongs to its original request and exact occurrence", async t => {
  for (const choice of ["host", "named track", "named album", "current replay", "stopped", "preview", "new history"]) await t.test(choice, async sub => {
    const { host, loads, native, iso, exited, media } = await desktop(sub);
    sub.mock.timers.enable({ apis: ["setTimeout"] });
    const store = await openEphemeralListeningHistoryStore();
    const subjectId = store.localSubjectId({ create: true });
    const domain = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId });
    const recording = { ...song("71"), catalog_id: "71" };
    const album = { title: "Moss Rooms", artist: "The Rivers" };
    const app = new MoondogApplication({ importsRoot: "/private/moondog-synthetic-missing-source", domainServices: domain,
      musicPreviewPlayer: host, playbackService: "apple_music", musicCatalog: {
        findArtistReleases: async () => ({}), findPreview: async () => ({ state: "resolved", track: { ...recording } }),
        findAlbumPreviews: async () => ({ state: "resolved", album: { title: album.title, artist_credit: album.artist }, tracks: [recording] }),
      } });
    sub.after(async () => { await app.close(); store.close(); });
    const database = store.listenerProfileStorage({ subjectId }).database;
    const history = () => database.prepare(`SELECT suggestion_id, action, requested_at, outcome, heard_ms
      FROM moondog_suggestions LEFT JOIN moondog_suggestion_outcomes USING (suggestion_id) ORDER BY moondog_suggestions.rowid`).all();
    const wanted = { title: recording.title, artist: recording.artist_credit };
    const originalTime = iso();
    const [older] = domain.recordMoondogSuggestions([{ service: "apple_music", action: "apple_music.play",
      providerTrackId: "apple_music:71", title: wanted.title, artistCredit: wanted.artist, requestedAt: originalTime }], { includeIds: true }).suggestionIds;
    if (choice === "current replay") { host.play([recording]); native(0, 0); }
    const count = loads.length;
    app.beginPrompt({ text: { "named track": 'Play "Paper Moons".', "named album": 'Play the album "Moss Rooms".',
      "current replay": "Play that song again." }[choice] ?? "Choose songs for me." });
    if (choice === "current replay") assert.equal((await app.listeningNow()).active, "moondog");
    // Submit two identical host selections so an outcome cannot fall through to the next copy.
    const hostPick = choice === "host";
    const two = hostPick || choice === "current replay";
    const request = app.playMusicPreview(choice === "named album" ? { album } : { tracks: two ? [wanted, wanted] : [wanted] });
    for (let i = 0; i < 20 && loads.length === count; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(loads.length, count + 1);
    // A newer turn can be on screen before either the confirmation deadline or the outcome.
    app.endPrompt();
    app.beginPrompt({ text: hostPick ? 'Next time, play "Paper Moons".' : "Choose something for me." });
    sub.mock.timers.tick(5000);
    const receipt = await request;
    assert.equal(receipt.result, "pending");
    assert.equal(receipt.pending.catalog_id, "71");
    assert.deepEqual(history().map(row => row.action), two ? ["apple_music.play", "apple_music.queue"] : ["apple_music.play"]);
    let replacement;
    if (choice === "new history") {
      const next = await openEphemeralListeningHistoryStore();
      const subject = next.localSubjectId({ create: true });
      app.domainServices = createListeningProfileDomainServices({ listeningHistoryStore: next, subjectId: subject });
      replacement = next.listenerProfileStorage({ subjectId: subject }).database;
      sub.after(() => next.close());
    }
    if (choice === "stopped") host.stop();
    if (choice === "preview") { exited(); media("playing"); media("ended"); }
    native(0, 0, "playing", { elapsed: 20_000, duration: 10_000 });
    native(0, 5000, "playing", { elapsed: 5000, duration: 10_000 });
    native(0, 10_000, "ended", { elapsed: 5000, duration: 10_000 });
    const rows = history();
    assert.equal(rows[0].suggestion_id, older);
    assert.equal(rows[0].outcome, null);
    if (two) {
      assert.deepEqual(rows.map(row => [row.action, row.outcome, row.heard_ms]), [
        ["apple_music.play", null, null], ["apple_music.queue", null, null],
        ...(hostPick ? [["apple_music.play", "completed", 10_000]] : []),
      ]);
      if (hostPick) assert.equal(rows[2].requested_at, originalTime);
      assert.equal(new Set(rows.map(row => row.suggestion_id)).size, rows.length);
      native(0, 0, "playing", { duration: 20_000 });
      for (const ms of [5000, 10_000, 15_000]) native(0, ms, "playing", { elapsed: 5000, duration: 20_000 });
      native(0, 20_000, "ended", { elapsed: 5000, duration: 20_000 });
      assert.deepEqual(history().map(row => row.heard_ms), [null, 20_000, ...(hostPick ? [10_000] : [])]);
    } else assert.equal(rows.length, 1);
    if (replacement) assert.equal(replacement.prepare("SELECT COUNT(*) AS n FROM moondog_suggestions").get().n, 0);
    app.endPrompt();
  });
});

test("Next in an Apple Music song's first moments, or pressed twice, moves on by as many songs", async (t) => {
  const own = { local: true, id: "8b2d3c4e-5f60-4a71-9b82-1c2d3e4f5a6b", title: "From a file", artist_credit: "Mara Vale" };
  const early = await desktop(t);
  early.host.playList([song("71"), song("72"), own]);
  assert.deepEqual(early.loads.map((load) => load.ids), [["71", "72"]]);
  early.view.next();
  assert.deepEqual(early.loads.map((load) => load.ids), [["71", "72"], ["72"]], "before the helper said anything");
  early.native(0, 0, "playing", { run: early.loads[0] });
  assert.equal(early.view.state().playing, false, "a late word of the first song is not the second's");
  early.view.next();
  assert.deepEqual([early.view.state().title, early.view.state().file], ["From a file", true]);
  early.host.stop();

  early.host.playList([song("81"), song("82"), own]);
  early.native(0, 1_000);
  const before = early.nativeCommands.length;
  early.view.next();
  early.view.next();
  assert.deepEqual(early.nativeCommands.slice(before), ["next", "stop"]);
  assert.equal(early.view.state().title, "From a file", "the second press leaves the run that has no more songs");
  early.host.stop();

  early.host.playList([song("91"), song("92"), song("93"), own]);
  early.native(0, 1_000);
  early.view.next();
  early.native(1, 0);
  early.view.next();
  early.native(2, 0);
  assert.equal(early.view.state().full, true, "with the helper's word in between, each press is one song");
  early.view.previous();
  early.native(1, 0);
  early.view.next();
  assert.equal(early.view.state().full, true);
});
