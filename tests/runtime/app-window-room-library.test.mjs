import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MessageChannel } from "node:worker_threads";
import { runWindowRoom } from "../../app/window-room.mjs";
import { createWindowPreviewPlayer } from "../../app/preview-player.mjs";
import { createPreviews } from "../../app/renderer/previews.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createLocalMusic } from "../../src/integrations/local-music/local-music.mjs";
import { retainedTrackFile } from "../../src/integrations/stable-audio/local-generator.mjs";
import { choosePlaylistExport, playlistExportResult } from "../../app/platform.mjs";
import { addedReceipt, addTargets, collectionName, confirmPlaylistRefresh, libraryActions, localName, playlistImportQuestion, playlistImportReceipt, playlistPlaybackNotice } from "../../app/renderer/library-parts.mjs";
import { dropHint, droppedPaths } from "../../app/renderer/drops.mjs";
import { windowStrings } from "../../app/strings.mjs";
import { countedPlaylistPage, id as applePlaylistId, longCatalogTracks, url as applePlaylistUrl } from "../fixtures/apple-playlist-page.mjs";

const tick = async () => {
  for (let step = 0; step < 6; step += 1) await new Promise((resolve) => { setImmediate(resolve); });
};
const settle = () => new Promise((resolve) => { setTimeout(resolve, 80); });

function application(libraryStore) {
  return {
    locale: "en", playbackService: "spotify", sessionId: "A", libraryStore,
    ensureMemorySession() { return { session_id: this.sessionId }; },
    startNewSession() {}, resumeSession() {},
    listSavedSessions() { return []; }, listConversationFolders() { return []; }, currentConversationTurns() { return []; },
    spotifyReady() { return false; }, spotifyStatus() { return { state: "unavailable" }; }, memoryStatus() { return { state: "unavailable" }; },
    profileServicesReady() { return false; },
    libraryView() { return libraryStore.view(); },
    async libraryPlaylist(id) { return libraryStore.playlist(id); },
    async previewPlaylistLink({ link }) {
      if (!link.includes("spotify")) throw Object.assign(new Error("unsupported"), { code: "playlist_link_unsupported" });
      return { token: "t1", provider: "spotify", name: "Night drive", read: 2, total: 2, owned: true, sample: ["Pink Moon - Nick Drake"] };
    },
    async exportLibraryPlaylist({ playlistId, replace }) {
      return { state: replace ? "updated" : "created", service: "spotify", playlist: { id: playlistId, name: "Saved" }, exported: 2, not_found: 0, left_out_made: 0 };
    },
    async importPlaylistLink({ token, taste, folderId }) {
      return { playlist: { id: `imported-${token}-${taste}-${folderId}`, name: "Night drive" }, added: 2, taste: taste ? "added" : "not_added" };
    },
  };
}
const runtime = { publicStatus: () => ({ state: "configured", provider: "p", model: "m", effort: null, effort_levels: [] }), reset() {}, restoreSession() {} };

test("the desktop Library confirms a retained made track only while the local queue still accepts it", { timeout: 15_000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "moondog-made-row-"));
  const made = { id: "0b7c6f1e-2a3d-4c5e-8f90-1a2b3c4d5e6f", title: "Pocket Rain" };
  const current = { id: "7a2d3c4e-5f60-4a71-9b82-1c2d3e4f5a6b", title: "Glass House" };
  const folder = path.join(directory, "generated", made.id);
  await mkdir(folder, { recursive: true });
  // Two silent samples in a PCM wave, at the generator's normal retained-file location.
  await writeFile(path.join(folder, "track.wav"), Buffer.from("524946462600000057415645666d74201000000001000100401f0000401f00000100080064617461020000008080", "hex"));
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  libraryStore.addEntries("saved", [{ kind: "made", ...made }]);
  const events = new EventEmitter();
  const wire = new EventEmitter();
  const { port1, port2 } = new MessageChannel();
  const port = { on: (type, fn) => port1.addEventListener(type, fn), removeListener: (type, fn) => port1.removeEventListener(type, fn),
    postMessage: message => port1.postMessage(message), start: () => port1.start() };
  let audio, delayStop = false, stopped, delayAck = false, ack, beforeChoice = () => {};
  const originalAudio = globalThis.Audio;
  const originalWindow = globalThis.window;
  globalThis.Audio = class extends EventTarget {
    constructor() { super(); this.paused = true; audio = this; }
    async play() { this.paused = false; this.dispatchEvent(new Event("playing")); }
    pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
    load() {}
    removeAttribute() {}
  };
  globalThis.window = {};
  const host = createWindowPreviewPlayer(port);
  const view = createPreviews({ onChange() {}, send(message) {
    if (delayStop && message.event?.type === "stopped") stopped = message;
    else if (delayAck && message.type === "preview-appended") ack = message;
    else port2.postMessage(message);
  } });
  port2.on("message", message => { view.receive(message); wire.emit(message.type, message); });
  const app = new MoondogApplication({ libraryStore, playbackService: "apple_music", musicPreviewPlayer: host,
    importsRoot: path.join(directory, "no-imports"), musicApp: { nowPlaying: async () => ({ state: "stopped" }) },
    localGenerator: { trackFile: id => retainedTrackFile(id, { MOONDOG_STATE_HOME: directory }) } });
  const quit = new AbortController();
  const room = runWindowRoom({ application: app, runtime, modelSettings: { async models() { return { models: [] }; } } }, {
    port, send: message => events.emit(message.type, message), quit: quit.signal, focus: new EventTarget(),
  });
  t.after(async () => {
    quit.abort(); await room; await app.close();
    port1.close(); port2.close();
    globalThis.Audio = originalAudio; globalThis.window = originalWindow;
    await rm(directory, { recursive: true, force: true });
  });
  const row = (await app.libraryPlaylist("saved")).entries[0];
  assert.equal(row.audio_kept, true);
  const actions = libraryActions({ state: { library: libraryStore.view() }, t: () => windowStrings("en"),
    send: data => port2.postMessage(data), menu: items => {
      const choice = items.find(item => item.id === "queue");
      assert.equal(choice.label, "Add to Up next");
      assert.equal(choice.enabled, true);
      beforeChoice();
      return choice.id;
    } });
  async function addRow() {
    const result = once(events, "library-queued");
    await actions.entryMenu(row, null, { from: "saved", saved: true, now: { ...view.state(), local: true } });
    return (await result)[0].state;
  }
  let loading = once(wire, "preview");
  host.playGenerated(current);
  await loading;
  delayStop = true;
  beforeChoice = () => {
    audio.dispatchEvent(new Event("ended"));
    assert.equal(view.active(), false);
    assert.ok(host.nowPlaying(), "the stop is still in transit");
  };
  assert.equal(await addRow(), "not_playing");
  assert.equal(host.nowPlaying(), null);
  assert.equal(view.active(), false);
  port2.postMessage(stopped);
  beforeChoice = () => {};
  delayStop = false;

  // The stream can still start an idle player immediately.
  loading = once(wire, "preview");
  host.enqueueGenerated(current);
  await loading;
  view.seek(3500);
  view.toggle();
  delayAck = true;
  const arrived = once(wire, "preview-enqueue");
  const result = addRow();
  const [request] = await arrived;
  assert.deepEqual(view.state().next.map(track => track.title), [made.title]);
  assert.equal(host.nowPlaying().next.length, 0, "the host waits for the renderer's acknowledgement");
  assert.deepEqual(request.tracks, [{ title: made.title, artist_credit: "", generated: true, media_url: `moondog-media://generated/${made.id}`, keepRef: `made:${made.id}` }]);
  assert.equal(JSON.stringify(request).includes(directory), false);
  port2.postMessage(ack);
  assert.equal(await result, "queued");
  assert.deepEqual([view.state().title, view.state().playing, view.state().progressMs], [current.title, false, 3500]);
  assert.equal(host.nowPlaying().next[0].id, made.id);
  assert.equal(host.holdsCatalogSongs(), false);
  const streamed = once(wire, "preview-enqueue");
  host.enqueueGenerated({ ...made, title: "Following stream track" });
  const [next] = await streamed;
  assert.equal(next.request, undefined, "the stream's active enqueue remains immediate");
  assert.deepEqual(view.state().next.map(track => track.title), [made.title, "Following stream track"]);
});

test("the window appends the selected Library row and reads the changed queue immediately", async (t) => {
  const store = await openLibraryStore({ databasePath: ":memory:" });
  const calls = [];
  const messages = [];
  const next = [];
  const item = { uri: "spotify:track:current", name: "Current", artists: ["Band"] };
  const service = { currentPlayer: async () => ({ state: "available", item, device: { id: "desk" }, is_playing: false, progress_ms: 32000 }),
    queue: async () => ({ queue: next.slice() }) };
  const app = { ...application(store), spotifyReady: () => true, spotifyConnection: { service },
    async queueLibraryEntry(request) { calls.push(request); next.push({ uri: "spotify:track:selected", name: "Selected", artists: ["Band"] }); return { state: "queued" }; } };
  let listener;
  const quit = new AbortController();
  const room = runWindowRoom({ application: app, runtime, modelSettings: { async models() { return { models: [] }; } },
    openConversation: async () => { throw new Error("unused"); } }, {
    port: { on(_type, fn) { listener = fn; }, start() {} }, send: (message) => messages.push(message), quit: quit.signal, focus: new EventTarget(),
  });
  t.after(async () => { quit.abort(); await room; store.close(); });
  await settle();
  const request = { playlistId: "search:evening", entryId: "second", where: "spotify" };
  listener({ data: { type: "library-queue", ...request } });
  await settle();
  assert.deepEqual(calls, [request]);
  assert.equal(messages.findLast((message) => message.type === "library-queued").state, "queued");
  const player = messages.findLast((message) => message.type === "player");
  assert.deepEqual([player.now.title, player.now.playing, player.now.progressMs, ...player.next.map((track) => track.title)], ["Current", false, 32000, "Selected"]);
});

test("Up next shows what another player takes over, and not what Spotify would go on to by itself", async (t) => {
  const store = await openLibraryStore({ databasePath: ":memory:" });
  const messages = [];
  const item = { uri: "spotify:track:current", name: "Current", artists: ["Band"] };
  let part = { local: false, left: 1, songs: [{ title: "From a file", artists: ["Mara Vale"] }] };
  const calls = [];
  let starting = null;
  let passing = false;
  let ownFile = false;
  const service = { currentPlayer: async () => ({ state: "available", item, device: { id: "desk" }, is_playing: true, progress_ms: 0 }),
    queue: async () => ({ queue: [{ uri: "spotify:track:last", name: "Last here", artists: ["Band"] }, { uri: "spotify:track:auto", name: "Suggested", artists: ["Other"] }] }),
    async next() { calls.push("service"); } };
  const app = { ...application(store), spotifyReady: () => true, spotifyConnection: { service },
    songsAfter: () => part,
    onSongsAfter: () => () => {}, async skipToNextRun() { calls.push("relay"); return true; }, followPlayer: () => calls.push("followed"),
    startingSong: () => starting, passingPlayers: () => passing, ownFilePlays: () => ownFile };
  let listener;
  const quit = new AbortController();
  const room = runWindowRoom({ application: app, runtime, modelSettings: { async models() { return { models: [] }; } },
    openConversation: async () => { throw new Error("unused"); } }, {
    port: { on(_type, fn) { listener = fn; }, start() {} }, send: (message) => messages.push(message), quit: quit.signal, focus: new EventTarget(),
  });
  t.after(async () => { quit.abort(); await room; store.close(); });
  await settle();
  const player = messages.findLast((message) => message.type === "player");
  assert.deepEqual([player.next.map((track) => track.title), player.after.map((track) => track.title)], [["Last here"], ["From a file"]]);
  assert.deepEqual([player.further, player.afterFurther], [0, undefined]);
  // With more songs than it shows, it says how many wait on each player.
  part = { local: false, left: 30, songs: Array.from({ length: 11 }, (_, at) => ({ title: `File ${at}`, artists: [] })) };
  listener({ data: { type: "control", action: "next" } });
  await settle();
  assert.deepEqual(calls, ["relay"]);
  const later = messages.findLast((message) => message.type === "player");
  assert.deepEqual([later.next.length, later.further, later.after.length, later.afterFurther], [2, 28, 8, 3]);
  // While the service looks for the list's next song, that one is shown, and not the last one it played.
  starting = { title: "Coming up", artists: ["Mara Vale"], album: null, image: null };
  listener({ data: { type: "control", action: "next" } });
  await settle();
  const waiting = messages.findLast((message) => message.type === "player").now;
  assert.deepEqual([waiting.title, waiting.playing, waiting.progressMs], ["Coming up", false, 0]);
  passing = true;
  const before = calls.length;
  for (const action of ["next", "previous", "resume"]) listener({ data: { type: "control", action } });
  await settle();
  assert.equal(calls.length, before, "a press as the list changes players reaches none of them");
  passing = false;
  ownFile = true;
  listener({ data: { type: "control", action: "previous" } });
  listener({ data: { type: "control", action: "jump", ahead: 1 } });
  await settle();
  assert.equal(calls.length, before, "nor does going back or ahead on the service while a file plays elsewhere");
});

test("the window adds a folder of music, hears it read, and deleting the collection forgets the folder", { timeout: 15_000 }, async t => {
  // Without this package no song is ever read; a checkout from before it was added needs npm install.
  await import("music-metadata");
  const root = await mkdtemp(path.join(tmpdir(), "moondog-window-folder-"));
  const music = path.join(root, "Music");
  await mkdir(music);
  // A silent wave too short to say much; its name gives the song.
  await writeFile(path.join(music, "01 - Mara Vale - Midnight Lines.wav"), Buffer.from("524946462600000057415645666d74201000000001000100401f0000401f00000100080064617461020000008080", "hex"));
  const store = await openLibraryStore({ databasePath: ":memory:" });
  const localMusic = await createLocalMusic({ libraryStore: store, environment: { MOONDOG_STATE_HOME: path.join(root, "state"), PATH: "" } });
  const messages = [];
  let listener;
  const quit = new AbortController();
  const room = runWindowRoom({ application: { ...application(store), localMusic, async libraryPlaylist(id) {
    const playlist = store.playlist(id);
    for (const entry of playlist?.entries ?? []) entry.on_device = localMusic.has(entry.refs.local_id);
    return playlist;
  } }, runtime, modelSettings: { async models() { return { models: [] }; } },
    openConversation: async () => { throw new Error("unused"); } }, {
    port: { on(_type, fn) { listener = fn; }, start() {} }, send: (message) => messages.push(message), quit: quit.signal, focus: new EventTarget(),
  });
  t.after(async () => { quit.abort(); await room; await localMusic.close(); store.close(); await rm(root, { recursive: true, force: true }); });
  const latest = (type) => messages.findLast((message) => message.type === type);
  const until = async (ready) => { while (!ready()) await new Promise((resolve) => { setTimeout(resolve, 20); }); };
  await settle();
  assert.deepEqual(latest("music-folders").folders, []);

  listener({ data: { type: "music-folder-add", path: path.join(root, "Nowhere") } });
  await until(() => latest("notice"));
  assert.equal(latest("notice").code, "local_music_folder_missing");

  listener({ data: { type: "music-folder-add", path: music } });
  await until(() => latest("music-folders").folders[0]?.songs === 1 && !latest("music-folders").scanning && latest("library").playlists.some((each) => each.id === "library:local"));
  assert.equal(latest("music-folder-added").name, "Music");

  // The drive goes and comes back while its songs are on screen.
  const here = () => latest("library-playlist")?.playlist?.entries[0]?.on_device;
  listener({ data: { type: "library-open", id: "library:local" } });
  await until(() => here() === true);
  await rename(music, `${music} unplugged`);
  await localMusic.scan();
  await until(() => here() === false);
  await rename(`${music} unplugged`, music);
  await localMusic.scan();
  await until(() => here() === true);

  listener({ data: { type: "library-playlist-delete", id: "library:local" } });
  await until(() => !latest("music-folders").folders.length && !latest("library").playlists.some((each) => each.id === "library:local"));
  assert.deepEqual(await readdir(music), ["01 - Mara Vale - Midnight Lines.wav"], "the listener's file stays");
});

test("the window follows the sound model, turns it on and off, and says why it couldn't", { timeout: 5000 }, async t => {
  const store = await openLibraryStore({ databasePath: ":memory:" });
  const asked = [];
  let changed;
  let status = { state: "off", download: { received: 0, total: 431 }, songs: { total: 2, heard: 0, failed: 0, undecoded: 0 }, listening: false, error: null };
  const soundAnalysis = { status: () => status, subscribe(listener) { changed = listener; return () => { changed = null; }; },
    turnOn: async () => { asked.push("on"); status = { ...status, state: "downloading" }; changed(); }, cancel: async () => { asked.push("cancel"); },
    turnOff: async () => { throw Object.assign(new Error("busy"), { code: "setup_busy" }); } };
  const messages = [];
  let listener;
  const quit = new AbortController();
  const room = runWindowRoom({ application: { ...application(store), soundAnalysis }, runtime, modelSettings: { async models() { return { models: [] }; } },
    openConversation: async () => { throw new Error("unused"); } }, {
    port: { on(_type, fn) { listener = fn; }, start() {} }, send: (message) => messages.push(message), quit: quit.signal, focus: new EventTarget(),
  });
  t.after(() => store.close());
  await settle();
  const latest = (type) => messages.findLast((message) => message.type === type);
  assert.equal(latest("sound-analysis").sound.state, "off");
  listener({ data: { type: "sound-on" } });
  await settle();
  assert.equal(latest("sound-analysis").sound.state, "downloading");
  listener({ data: { type: "sound-cancel" } });
  listener({ data: { type: "sound-off" } });
  await settle();
  assert.deepEqual(asked, ["on", "cancel"]);
  assert.deepEqual([latest("notice").code, latest("notice").error], ["sound-analysis", "setup_busy"]);
  quit.abort();
  await room;
  assert.equal(changed, null, "a closed window stops listening");
});

test("dropped folders all join the library, and what is held over the window says what will happen", () => {
  const folder = (name) => [{ name, type: "" }, { type: "", webkitGetAsEntry: () => ({ isDirectory: true }) }];
  const plain = (name, type) => [{ name, type }, { type, webkitGetAsEntry: () => ({ isDirectory: false }) }];
  const drop = (...rows) => droppedPaths({ files: rows.map(([file]) => file), items: rows.map(([, item]) => item) }, (file) => `/${file.name}`);
  assert.deepEqual(drop(folder("A"), folder("B")), { folders: ["/A", "/B"], playlists: [], file: null, songs: false });
  assert.deepEqual(drop(plain("history.json", "application/json"), folder("A")), { folders: ["/A"], playlists: [], file: "/history.json", songs: false });
  assert.deepEqual(drop(plain("song.flac", "audio/flac")), { folders: [], playlists: [], file: "/song.flac", songs: true });
  assert.deepEqual(drop(plain("Night.M3U8", "audio/x-mpegurl"), plain("Mix.pls", "")), { folders: [], playlists: ["/Night.M3U8", "/Mix.pls"], file: null, songs: false });
  assert.equal(dropHint([{ type: "" }, { type: "" }]), "dropToAddMusic");
  assert.equal(dropHint([{ type: "application/zip" }]), "dropToImport");
  assert.equal(dropHint([{ type: "image/png" }]), "dropToAttach");
  assert.equal(dropHint([]), "dropToImport");
});

test("Local music is named in the window's language until the listener names it", () => {
  const given = { id: "library:local", name: "Local music" };
  const shown = localName(given, windowStrings("zh"));
  assert.equal(shown.name, "本地音乐");
  assert.equal(localName(shown, windowStrings("fr")).name, "Musique locale", "a new language renames it again");
  assert.equal(localName({ ...given, name: "My records" }, windowStrings("zh")).name, "My records");
  assert.equal(localName({ id: "other", name: "Local music" }, windowStrings("zh")).name, "Local music");
});

test("the new menu adds a folder of music where the desktop can choose one", async () => {
  const sent = [];
  const make = (native) => libraryActions({ state: {}, send: (message) => sent.push(message), t: () => windowStrings("en"), native,
    menu: async (items) => items.find((item) => item.id === "music-folder")?.id ?? "playlist" });
  assert.equal(await make({ chooseFolder: async () => "/music" }).newMenu({}), null);
  await tick();
  assert.deepEqual(sent, [{ type: "music-folder-add", path: "/music" }]);
  assert.equal(await make({ chooseFolder: async () => null }).newMenu({}), null);
  await tick();
  assert.equal(sent.length, 1, "a cancelled choice adds nothing");
  assert.equal(await make({}).newMenu({}), "playlist");
});

test("Saved and the listener's playlists offer file export offline in the sidebar and open sleeve", async () => {
  const invoked = [];
  const shown = [];
  const actions = libraryActions({ state: { spotify: "offline" }, t: () => windowStrings("en"),
    native: { exportPlaylistFiles: id => invoked.push(id) },
    menu: async items => { shown.push(items); return items.find(item => item.id === "export-files")?.id; } });
  for (const playlist of [{ id: "linked", linked: true }, { id: "local" }, { id: "saved", saved: true }]) {
    for (const plays of [true, false]) {
      assert.equal(actions.hasPlaylistMenu(playlist), true);
      await actions.playlistMenu(playlist, null, { plays });
      assert.equal(shown.at(-1).find(item => item.id === "export-files").label, "Export playlist files…");
      assert.ok(!shown.at(-1).some(item => item.id === "export"));
      assert.equal(invoked.at(-1), playlist.id);
    }
  }
  assert.equal(actions.hasPlaylistMenu({ id: "album:fixture" }, { gathered: true }), false);
  await actions.playlistMenu({ id: "album:fixture" }, null, { gathered: true });
  assert.ok(!shown.at(-1).some(item => item.id === "export-files"));
});

test("the sleeve and its open playlist offer the Apple Music mix only for a known mixed playlist on an external service", async () => {
  const state = { playbackService: "spotify" };
  const sent = [];
  let shown, choice = "play-apple-mix";
  const t = windowStrings("en");
  const actions = libraryActions({ state, send: msg => sent.push(msg), t: () => t,
    menu: async items => { shown = items; return items.find(item => item.id === choice)?.id; } });
  const tree = { id: "first", name: "Rain", count: 2, made: 1 };
  const detail = { id: "second", name: "Rain", entries: [{ kind: "song" }, { kind: "made", audio_kept: true }] };
  await actions.playlistMenu(tree, null);
  assert.equal(shown.find(item => item.id === choice).label, "Play mix with Apple Music");
  assert.deepEqual(sent.pop(), { type: "library-play", playlistId: "first", withAppleMusic: true });
  state.playbackService = "netease";
  await actions.playlistMenu(detail, null, { plays: false });
  assert.deepEqual(sent.pop(), { type: "library-play", playlistId: "second", withAppleMusic: true });
  assert.ok(!shown.some(item => item.id === "play"));
  for (const playlist of [{ ...tree, made: 0 }, { ...tree, made: 2 }, { ...detail, entries: [{ kind: "made", audio_kept: false }, { kind: "song" }] }]) {
    await actions.playlistMenu(playlist, null);
    assert.ok(!shown.some(item => item.id === choice));
  }
  state.playbackService = "apple_music";
  await actions.playlistMenu(detail, null);
  assert.ok(!shown.some(item => item.id === choice));
  choice = "play";
  await actions.playlistMenu(tree, null);
  assert.deepEqual(sent.pop(), { type: "library-play", playlistId: "first" });
  assert.deepEqual(sent, []);
});

test("Stop cancels a cold Apple capability check and the next mix uses the available playback mode", { timeout: 5000 }, async t => {
  const store = await openLibraryStore({ databasePath: ":memory:" });
  const { port1, port2 } = new MessageChannel();
  const port = { on: (type, fn) => port1.addEventListener(type, fn), removeListener: (type, fn) => port1.removeEventListener(type, fn),
    postMessage: message => port1.postMessage(message), start: () => port1.start() };
  const originalAudio = globalThis.Audio, originalWindow = globalThis.window;
  const checking = Promise.withResolvers(), answer = Promise.withResolvers(), playable = Promise.withResolvers();
  const nativeCalls = [], attempts = [];
  let publishNativeState;
  globalThis.Audio = class extends EventTarget { pause() {} removeAttribute() {} load() {} };
  globalThis.window = { moondogApp: {
    onAppleMusic(fn) { publishNativeState = fn; },
    async appleMusic(request) {
      nativeCalls.push(request.type);
      if (request.type === "check") { checking.resolve(); return answer.promise; }
      if (request.type === "play") {
        attempts.push(request.ids);
        if (request.ids[0] === "12344") return { error: "unavailable" };
        playable.resolve(request);
      }
      return {};
    },
  } };
  const host = createWindowPreviewPlayer(port);
  const send = message => port2.postMessage(message);
  const view = createPreviews({ send, onChange() {} });
  port2.on("message", message => view.receive(message));
  const lookedUp = [];
  const ids = new Map([["Silt signal", "12344"], ["Paper current", "12345"], ["Return ferry", "12346"]]);
  const app = new MoondogApplication({ libraryStore: store, playbackService: "spotify", musicPreviewPlayer: host,
    musicCatalog: { async findPreview(query) {
      lookedUp.push([query.title, query.allowCatalogOnly]);
      if (!ids.has(query.title)) return { state: "not_found" };
      return { state: "resolved", track: { title: query.title, artist_credit: query.artist, catalog_id: ids.get(query.title) } };
    } } });
  const save = (...titles) => store.savePlaylist({ name: titles[0], entries: titles.map(title => ({
    title, artist: "Harbor Light", refs: { artwork_url: "https://is1-ssl.mzstatic.com/cover.jpg" },
  })) }).id;
  const first = save("Slow ferry"), next = save(...ids.keys(), "Missing take");
  const quit = new AbortController(), events = new EventEmitter(), receipts = [];
  const room = runWindowRoom({ application: app, runtime }, { port, quit: quit.signal, send(message) {
    if (message.type === "library-played") { receipts.push(message); events.emit("played", message); }
  } });
  port.on("message", ({ data }) => { if (data.type === "library-play-cancel") events.emit("cancel"); });
  t.after(async () => {
    answer.resolve({ canPlay: true }); quit.abort(); await room; await app.close(); host.close(); port1.close(); port2.close();
    globalThis.Audio = originalAudio; globalThis.window = originalWindow;
  });
  send({ type: "library-play", playlistId: first, withAppleMusic: true });
  await checking.promise;
  const cancelled = once(events, "cancel");
  send({ type: "library-play-cancel" });
  await cancelled;
  answer.resolve({ canPlay: true });
  await tick();
  assert.deepEqual(lookedUp, []);
  assert.deepEqual(attempts, []);
  assert.equal(host.nowPlaying(), null);
  const result = once(events, "played");
  send({ type: "library-play", playlistId: next, withAppleMusic: true });
  const { token } = await playable.promise;
  assert.deepEqual(receipts, []);
  publishNativeState({ type: "state", status: "playing", token, index: 0, positionMs: 0, song: { id: "12345" } });
  const [selected] = await result;
  assert.deepEqual(new Set(nativeCalls), new Set(["check", "play", "stop"]));
  assert.deepEqual(attempts, [["12344"], ["12345"]]);
  assert.deepEqual(lookedUp, [...ids.keys(), "Missing take"].map(title => [title, true]));
  assert.equal(app.playbackService, "spotify");
  assert.deepEqual(receipts, [selected]);
  assert.deepEqual([selected.playlist.id, selected.playing, selected.queued, selected.failed_to_play, selected.not_found, selected.whole_songs],
    [next, 1, 1, 1, 1, true]);
  assert.equal(playlistPlaybackNotice(selected, windowStrings("en")),
    "Playing here with full Apple Music songs · 2 songs · 1 failed to play · 1 unavailable");
});

test("a newer Library play, Stop or closing the room cancels an older catalog lookup", { timeout: 5000 }, async t => {
  const store = await openLibraryStore({ databasePath: ":memory:" });
  const played = [], notices = [];
  let catalog;
  const made = { kind: "made", id: "0b7c6f1e-2a3d-4c5e-8f90-1a2b3c4d5e6f", title: "Tide glass" };
  const older = store.savePlaylist({ name: "Old mix", entries: [{ title: "Slow ferry", artist: "Harbor Light",
    refs: { artwork_url: "https://is1-ssl.mzstatic.com/cover.jpg" } }, made] }).id;
  const newer = store.savePlaylist({ name: "New choice", entries: [made] }).id;
  const app = new MoondogApplication({ libraryStore: store, playbackService: "spotify", localGenerator: { trackFile: async () => "/fictional/track.wav" },
    musicPreviewPlayer: { playList(tracks) { played.push(tracks.map(track => track.title)); return tracks; } },
    musicCatalog: { async findPreview({ title, artist }) {
      catalog.entered.resolve(); await catalog.release.promise;
      return { state: "resolved", track: { title, artist_credit: artist, catalog_id: "12345" } };
    } } });
  const play = app.playLibrary.bind(app);
  let pending;
  app.playLibrary = (request, options) => {
    const work = play(request, options);
    if (request.playlistId === older) pending = { work, signal: options.signal };
    return work;
  };
  const { port1, port2 } = new MessageChannel();
  const port = { on: (type, fn) => port1.addEventListener(type, fn), start: () => port1.start() };
  const quit = new AbortController(), events = new EventEmitter();
  const room = runWindowRoom({ application: app, runtime }, { port, quit: quit.signal, send(message) {
    if (message.type === "library-played" || message.type === "notice") { notices.push(message); events.emit(message.type, message); }
  } });
  t.after(async () => { catalog?.release.resolve(); quit.abort(); await room; await app.close(); port1.close(); port2.close(); });
  for (const action of ["play", "stop", "close"]) {
    catalog = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
    port2.postMessage({ type: "library-play", playlistId: older, withAppleMusic: true });
    await catalog.entered.promise;
    const aborted = once(pending.signal, "abort");
    if (action === "play") {
      const result = once(events, "library-played");
      port2.postMessage({ type: "library-play", playlistId: newer });
      assert.equal((await result)[0].playlist.id, newer);
    } else if (action === "stop") port2.postMessage({ type: "library-play-cancel" });
    else quit.abort();
    await aborted;
    catalog.release.resolve();
    await assert.rejects(pending.work, { name: "AbortError" });
  }
  assert.deepEqual(played, [["Tide glass"]]);
  assert.deepEqual(notices.map(message => message.playlist?.id), [newer]);
});

test("the local Stop cancels another conversation's Apple lookup and leaves a later request playable", { timeout: 5000 }, async t => {
  const store = await openLibraryStore({ databasePath: ":memory:" });
  const { port1, port2 } = new MessageChannel();
  const port = { on: (type, fn) => port1.addEventListener(type, fn), removeListener: (type, fn) => port1.removeEventListener(type, fn),
    postMessage: data => port1.postMessage(data), start: () => port1.start() };
  const player = createWindowPreviewPlayer(port);
  const song = title => ({ title, artist_credit: "Glass Harbor", catalog_url: "https://music.apple.com/us/album/123",
    preview_url: "https://audio-ssl.itunes.apple.com/fixture.m4a" });
  let lookup;
  const musicCatalog = { findArtistReleases() {}, async findPreview({ title }) {
    lookup.started.resolve();
    await lookup.release.promise;
    return { state: "resolved", track: song(title) };
  } };
  const services = { libraryStore: store, playbackService: "apple_music", musicPreviewPlayer: player, musicCatalog };
  const base = new MoondogApplication(services);
  const conversation = new MoondogApplication({ ...services, ownsServices: false });
  const quit = new AbortController();
  const room = runWindowRoom({ application: base, runtime }, { port, send() {}, quit: quit.signal });
  t.after(async () => {
    lookup?.release.resolve(); quit.abort(); await room;
    await conversation.close(); await base.close(); port1.close(); port2.close();
  });
  const send = async message => {
    const delivered = once(port1, "message");
    port2.postMessage(message);
    await delivered;
  };
  const request = title => {
    lookup = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    return conversation.playMusicPreview({ tracks: [{ title, artist: "Glass Harbor" }] });
  };
  const packets = new EventEmitter();
  port2.on("message", data => {
    if (data.type === "preview-capability") port2.postMessage({ type: "whole-songs", request: data.request, canPlay: false });
    packets.emit(data.type, data);
  });
  const startLocal = async (title, state) => {
    const packet = once(packets, "preview");
    player.play([song(title)]);
    const [{ id }] = await packet;
    await send({ type: "preview-event", id, event: { type: state, position: 1 } });
    assert.equal(player.nowPlaying().state, state);
    return id;
  };
  const held = await startLocal("Held song", "paused");
  const cancelled = assert.rejects(request("Slow ferry"), { name: "AbortError", code: "apple_music_playback_stopped" });
  await lookup.started.promise;
  await send({ type: "local-playback-stop" });
  await send({ type: "preview-event", id: held, event: { type: "stopped" } });
  lookup.release.resolve();
  await cancelled;
  await tick();
  assert.equal(player.nowPlaying(), null);

  const ending = await startLocal("Last song", "playing");
  const later = request("Fresh tide");
  await lookup.started.promise;
  await send({ type: "preview-event", id: ending, event: { type: "stopped" } });
  await send({ type: "library-open", id: null });
  await send({ type: "library-play-cancel" });
  const fresh = once(packets, "preview");
  lookup.release.resolve();
  const [{ id: replacement }] = await fresh;
  await send({ type: "preview-event", id: replacement, event: { type: "playing", position: 1, startedAs: "preview" } });
  assert.equal((await later).result, "playing");
  assert.equal(player.nowPlaying().song.title, "Fresh tide");
});

test("local Stop also clears a replacement already sent to the window", { timeout: 5000 }, async t => {
  const originalAudio = globalThis.Audio, originalWindow = globalThis.window;
  globalThis.Audio = class extends EventTarget {
    async play() { this.paused = false; queueMicrotask(() => this.dispatchEvent(new Event("playing"))); }
    pause() { this.paused = true; }
    load() {}
    removeAttribute() {}
  };
  globalThis.window = {};
  const { port1, port2 } = new MessageChannel();
  const port = { on: (type, fn) => port1.addEventListener(type, fn), removeListener: (type, fn) => port1.removeEventListener(type, fn),
    postMessage: message => port1.postMessage(message), start: () => port1.start() };
  const player = createWindowPreviewPlayer(port);
  const send = message => port2.postMessage(message);
  const view = createPreviews({ send, onChange() {} });
  const app = new MoondogApplication({ playbackService: "apple_music", musicPreviewPlayer: player, musicCatalog: {
    findArtistReleases() {}, async findPreview({ title, artist }) { return { state: "resolved", track: {
      title, artist_credit: artist, catalog_url: "https://music.apple.com/us/album/123", preview_url: "https://audio-ssl.itunes.apple.com/fixture.m4a",
    } }; },
  } });
  const quit = new AbortController();
  const room = runWindowRoom({ application: app, runtime }, { port, send() {}, quit: quit.signal });
  t.after(async () => {
    quit.abort(); await room; await app.close(); port1.close(); port2.close();
    globalThis.Audio = originalAudio; globalThis.window = originalWindow;
  });
  const received = new EventEmitter(), waiting = [];
  let hold = false;
  port1.on("message", message => { if (message.type === "drain-test-port") port1.postMessage(message); });
  port2.on("message", message => {
    if (message.type === "drain-test-port") received.emit("drained");
    else if (hold) { waiting.push(message); received.emit("held", message); }
    else view.receive(message);
  });
  const drain = async () => {
    const done = once(received, "drained");
    send({ type: "drain-test-port" });
    await done;
  };
  const play = title => app.playMusicPreview({ tracks: [{ title, artist: "Glass Harbor" }] });
  assert.equal((await play("Current song")).result, "playing");
  hold = true;
  const inTransit = once(received, "held");
  const cancelled = assert.rejects(play("Crossing the wire"), { name: "AbortError", code: "apple_music_playback_stopped" });
  assert.equal((await inTransit)[0].type, "preview");
  assert.equal(player.nowPlaying().song.title, "Crossing the wire");
  assert.equal(view.state().title, "Current song");
  send({ type: "local-playback-stop" });
  view.stop();
  send({ type: "local-playback-stop" });
  await drain();
  await cancelled;
  const [queue, control] = waiting;
  assert.deepEqual(waiting.map(message => message.type), ["preview", "preview-control"]);
  assert.equal(control.action, "stop");
  assert.equal(control.id, queue.id);
  hold = false;
  for (const message of waiting) view.receive(message);
  await drain();
  assert.equal(view.active(), false);
  assert.equal(player.nowPlaying(), null);
  assert.equal((await play("After Stop")).result, "playing");
  assert.equal(view.state().title, "After Stop");
});

test("Apple mix receipts name the playback mode and report findings only for the rows checked", () => {
  const t = windowStrings("en");
  const playing = { state: "playing", player: "moondog", withAppleMusic: true, whole_songs: true, playing: 3, not_found: 1, remaining_count: 2 };
  assert.equal(playlistPlaybackNotice(playing, t), "Playing here with full Apple Music songs · 3 songs · 1 unavailable · 2 beyond the queue limit");
  assert.match(playlistPlaybackNotice({ ...playing, whole_songs: false }, t), /Apple Music previews/);
  assert.equal(playlistPlaybackNotice({ ...playing, withAppleMusic: false, not_found: 0 }, t), null);
  const receipt = { state: "not_found", withAppleMusic: true, not_found: 50, remaining_count: 1 };
  assert.equal(playlistPlaybackNotice(receipt, t), "50 unavailable · 1 beyond the queue limit");
  assert.equal(playlistPlaybackNotice({ ...receipt, remaining_count: 0 }, t), t("noticeNothingFound"));
  assert.equal(playlistPlaybackNotice({ ...receipt, withAppleMusic: false }, t), t("noticeNothingFound"));
});

test("the Library tells a service that did not answer from songs it does not have", () => {
  const t = windowStrings("en");
  assert.equal(playlistPlaybackNotice({ state: "service_unreachable", unreached: 12 }, t), "Couldn't reach the music service.");
  assert.equal(playlistPlaybackNotice({ state: "service_unreachable", withAppleMusic: true, unreached: 2, not_found: 1 }, t), "Couldn't reach the music service.");
  assert.equal(playlistPlaybackNotice({ state: "not_found", chosen: true, not_found: 1 }, t), t("libraryQueueNotFound"));
  assert.equal(playlistPlaybackNotice({ state: "not_found", chosen: true, withAppleMusic: true, not_found: 1, remaining_count: 3 }, t), t("libraryQueueNotFound"));
  assert.equal(playlistPlaybackNotice({ state: "not_found", not_found: 4 }, t), t("noticeNothingFound"));
  assert.equal(playlistPlaybackNotice({ state: "playing", playing: 1, not_found: 1, unreached: 2 }, t), "1 unavailable · Couldn't look up 2");
});

test("the Library keeps pending, finished and failed songs distinct from catalog misses", () => {
  const t = windowStrings("en");
  const local = { player: "moondog", whole_songs: false };
  assert.equal(playlistPlaybackNotice({ ...local, withAppleMusic: true, state: "playing", playing: 1, queued: 2, failed_to_play: 1 }, t),
    "Playing here with Apple Music previews · 3 songs · 1 failed to play");
  assert.equal(playlistPlaybackNotice({ ...local, withAppleMusic: true, state: "pending", playing: 0, queued: 2 }, t),
    "Waiting for the song to start · 3 songs");
  assert.equal(playlistPlaybackNotice({ ...local, withAppleMusic: true, state: "completed", completed: 1 }, t),
    "Playback finished · 1 song");
  assert.equal(playlistPlaybackNotice({ ...local, state: "failed", failed_to_play: 2, not_started: 1, not_found: 3 }, t),
    "2 failed to play · 1 not attempted · 3 unavailable");
  assert.equal(playlistPlaybackNotice({ ...local, state: "failed" }, t), "Playback failed");
  assert.equal(playlistPlaybackNotice({ ...local, state: "playing", playing: 1, queued: 2 }, t), null);
});

test("only a native folder choice exports files and returns the actual directory and missing counts", async context => {
  const directory = await mkdtemp(path.join(tmpdir(), "moondog-window-playlist-"));
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  libraryStore.addEntries("saved", [{ title: "Loose song", artist: "Fixture artist" }]);
  const app = new MoondogApplication({ libraryStore, importsRoot: path.join(directory, "no-imports") });
  const host = new EventEmitter();
  host.postMessage = receipt => host.emit("receipt", receipt);
  const quit = new AbortController();
  let fromWindow;
  const room = runWindowRoom({ application: app, runtime, modelSettings: { async models() { return { models: [] }; } } }, {
    port: { on(_type, fn) { fromWindow = fn; }, start() {} }, hostPort: host, send() {}, quit: quit.signal, focus: new EventTarget(),
  });
  context.after(async () => { quit.abort(); await room; await app.close(); await rm(directory, { recursive: true, force: true }); });
  const t = windowStrings("en");
  let pick = { canceled: true, filePaths: [] };
  const window = {};
  const ask = () => choosePlaylistExport({ window, playlistId: "saved", t,
    dialog: { async showOpenDialog(parent, options) {
      assert.equal(parent, window);
      assert.deepEqual(options, { title: "Choose where to export the playlist", properties: ["openDirectory"] });
      return pick;
    } },
    core: { postMessage: data => host.emit("message", { data }) } });
  await fromWindow({ data: { type: "library-export-files", playlistId: "saved", directory } });
  await ask();
  assert.deepEqual(await readdir(directory), []);
  pick = { canceled: false, filePaths: [directory] };
  const ready = once(host, "receipt");
  await ask();
  const [result] = await ready;
  assert.equal(result.type, "library-export-files-result");
  assert.equal(result.error, undefined);
  assert.equal(path.dirname(result.directory), directory);
  assert.deepEqual([result.entries, result.catalogLinked, result.audioCopied, result.missingAudio, result.unlinkedSongs], [1, 0, 0, 0, 1]);
  const files = await readdir(result.directory);
  assert.ok(files.some(file => file.endsWith(".m3u8")));
  assert.match(await readFile(path.join(result.directory, files.find(file => file.endsWith(".json"))), "utf8"), /Loose song/u);
  const dialog = playlistExportResult(result, t);
  assert.equal(dialog.message, "Playlist files exported");
  assert.ok(dialog.detail.includes(result.directory));
  assert.match(dialog.detail, /Songs without a link · 1$/u);
  assert.doesNotMatch(dialog.detail, /Missing audio/u);
  assert.doesNotMatch(playlistExportResult({ ...result, unlinkedSongs: 0 }, t).detail, /Songs without a link/u);
});

test("the first playlist import shows its available songs in the desktop question and receipt", async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), "moondog-playlist-receipt-"));
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const app = new MoondogApplication({ libraryStore, importsRoot: path.join(directory, "no-imports") });
  const events = new EventEmitter();
  const quit = new AbortController();
  let fromWindow, html;
  context.mock.method(globalThis, "fetch", async (link) => {
    assert.equal(link, applePlaylistUrl);
    return new Response(html);
  });
  const room = runWindowRoom({ application: app, runtime, modelSettings: { async models() { return { models: [] }; } } }, {
    port: { on(_type, fn) { fromWindow = fn; }, start() {} }, send: event => events.emit(event.type, event), quit: quit.signal, focus: new EventTarget(),
  });
  context.after(async () => { quit.abort(); await room; await app.close(); await rm(directory, { recursive: true, force: true }); });
  const t = windowStrings("en");
  for (const [read, total, continued, count, receipt] of [
    [300, 300, true, "Partial playlist · 300 available", "Imported Fixture. Partial playlist · 300 available"],
    [2, 5, true, "2 of 5 songs", "Imported Fixture. 2 of 5 songs"],
    [2, 2, false, "2 songs", "Imported Fixture."],
  ]) {
    html = countedPlaylistPage(read, total, continued);
    const previewed = once(events, "library-import-preview", { signal: AbortSignal.timeout(3000) });
    await fromWindow({ data: { type: "library-import-preview", link: applePlaylistUrl } });
    const [preview] = await previewed;
    assert.equal(playlistImportQuestion(preview, t).detail.split("\n")[0], `${count} · Apple Music`);
    const completed = once(events, "library-imported", { signal: AbortSignal.timeout(3000) });
    await fromWindow({ data: { type: "library-import", token: preview.token, taste: false } });
    const [imported] = await completed;
    assert.equal(playlistImportReceipt(imported, t), receipt);
  }
});

test("the desktop confirms a partial Apple catalog refresh and keeps the open copy when a later read fails", async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), "moondog-apple-refresh-"));
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const tracks = longCatalogTracks();
  const entry = track => ({ title: track.title, artist: track.artist, refs: { apple_music_id: track.id } });
  const { id } = libraryStore.savePlaylist({ name: "Fixture", origin: "apple_music",
    source: { provider: "apple_music", id: applePlaylistId, url: applePlaylistUrl },
    entries: [entry(tracks[1]), { title: "Only in this copy", artist: "The Fixtures" }, entry(tracks[0])] });
  const original = libraryStore.playlist(id).entries;
  let failed = false;
  const calls = [];
  const app = new MoondogApplication({ libraryStore, importsRoot: path.join(directory, "no-imports"),
    async appleCatalogPlaylistReader({ id, storefront }) {
      calls.push([id, storefront]);
      if (failed) throw new Error("Fictional catalog unavailable");
      return { id, storefront, tracks, complete: false, total: 330 };
    },
  });
  context.mock.method(globalThis, "fetch", async (link) => {
    assert.equal(link, applePlaylistUrl);
    return new Response(countedPlaylistPage(300, 300, true));
  });
  const events = new EventEmitter();
  const next = type => once(events, type, { signal: AbortSignal.timeout(3000) }).then(([event]) => event);
  const quit = new AbortController();
  let receive;
  const room = runWindowRoom({ application: app, runtime, modelSettings: { async models() { return { models: [] }; } } }, {
    port: { on(_type, fn) { receive = fn; }, start() {} }, send: event => events.emit(event.type, event), quit: quit.signal, focus: new EventTarget(),
  });
  context.after(async () => { quit.abort(); await room; await app.close(); await rm(directory, { recursive: true, force: true }); });
  const send = data => receive({ data });
  const firstRead = next("library-import-preview");
  send({ type: "library-import-preview", link: applePlaylistUrl });
  assert.match(playlistImportQuestion(await firstRead, windowStrings("en")).detail, /316 of 330 songs · Apple Music/u);
  const open = next("library-playlist");
  send({ type: "library-open", id });
  assert.equal((await open).id, id);
  const previewed = next("library-refresh-preview");
  send({ type: "library-refresh-preview", playlistId: id });
  const preview = await previewed;
  assert.deepEqual([preview.partial, preview.read, preview.total, preview.added, preview.removed, preview.reordered], [true, 316, 330, 314, 0, false]);
  assert.deepEqual(libraryStore.playlist(id).entries, original);
  let apply;
  await confirmPlaylistRefresh(preview, { t: windowStrings("en"), notice() {}, send: data => { apply = data; }, confirm(question) {
    assert.match(question.detail, /316 of 330 songs/u);
    assert.match(question.detail, /Add 314 · Remove 0/u);
    assert.match(question.detail, /Your existing songs, their order, and tracks made in Moondog stay/u);
    return true;
  } });
  assert.deepEqual(apply, { type: "library-refresh", token: preview.token });
  const result = Promise.all([next("library-refreshed"), next("library-playlist")]);
  send(apply);
  const [refreshed, sleeve] = await result;
  assert.equal(refreshed.playlist.id, id);
  const { entries } = sleeve.playlist;
  assert.deepEqual(entries.slice(0, 3).map(row => row.id), original.map(row => row.id));
  assert.deepEqual(entries.slice(3).map(row => row.refs.apple_music_id), tracks.slice(2).map(track => track.id));
  assert.equal(new Set(entries.filter(row => row.refs.apple_music_id === "300").map(row => row.id)).size, 2);
  failed = true;
  const fallback = next("library-refresh-preview");
  send({ type: "library-refresh-preview", playlistId: id });
  const available = await fallback;
  assert.deepEqual([available.partial, available.read, available.removed, available.changed], [true, 300, 0, false]);
  assert.deepEqual(libraryStore.playlist(id).entries.map(row => row.id), entries.map(row => row.id));
  assert.deepEqual(calls, [[applePlaylistId, "us"], [applePlaylistId, "us"], [applePlaylistId, "us"]]);
});

test("linked menus in the tree and open sleeve offer a refresh preview", async () => {
  const sends = [];
  let choices;
  const actions = libraryActions({ state: {}, t: () => windowStrings("en"), send: data => sends.push(data),
    menu: async items => { choices = items; return items.find(item => item.id === "refresh-link")?.id; } });
  for (const plays of [true, false]) {
    await actions.playlistMenu({ id: "rain", linked: true }, null, { plays });
    assert.equal(choices.find(item => item.id === "refresh-link").label, "Refresh from link");
    assert.deepEqual(sends.at(-1), { type: "library-refresh-preview", playlistId: "rain" });
  }
  for (const [playlist, gathered] of [[{ id: "saved", saved: true }, false], [{ id: "local", origin: "spotify" }, false], [{ id: "album" }, true]]) {
    await actions.playlistMenu(playlist, null, { gathered });
    assert.ok(!choices.some(item => item.id === "refresh-link"));
  }
  assert.equal(sends.length, 2);
});

test("the window previews before applying and keeps the open playlist available after a failed refresh", async t => {
  const store = await openLibraryStore({ databasePath: ":memory:" });
  const playlist = store.savePlaylist({ name: "Rain", origin: "spotify", source: { provider: "spotify", url: "https://open.spotify.com/playlist/fictional" } });
  const preview = { token: "preview-1", playlist: { id: playlist.id, name: "Rain" }, provider: "spotify", read: 2, total: 2,
    partial: false, added: 1, removed: 2, reordered: true, changed: true };
  let applied = 0;
  const app = { ...application(store),
    async previewPlaylistRefresh({ playlistId }) { assert.equal(playlistId, playlist.id); return preview; },
    async refreshPlaylistLink({ token }) {
      if (token === "expired") throw Object.assign(new Error("Expired preview"), { code: "playlist_preview_gone" });
      if (token !== preview.token) throw Object.assign(new Error("Stale refresh"), { code: "playlist_refresh_stale" });
      applied += 1;
      store.addEntries(playlist.id, [{ title: "Rain song", artist: "Rain artist" }]);
      return { playlist: preview.playlist, changed: true };
    },
  };
  const messages = [];
  let receive;
  const quit = new AbortController();
  const room = runWindowRoom({ application: app, runtime, modelSettings: { async models() { return { models: [] }; } },
    openConversation: async () => { throw new Error("unused"); } }, {
    port: { on(_type, fn) { receive = fn; }, start() {} }, send: data => messages.push(data), quit: quit.signal, focus: new EventTarget(),
  });
  t.after(async () => { quit.abort(); await room; store.close(); });
  await tick();
  const last = type => messages.findLast(message => message.type === type);
  receive({ data: { type: "library-open", id: playlist.id } });
  await tick();
  receive({ data: { type: "library-refresh-preview", playlistId: playlist.id } });
  await tick();
  assert.deepEqual(last("library-refresh-preview"), { type: "library-refresh-preview", ...preview });
  assert.equal(applied, 0);
  receive({ data: { type: "library-refresh", token: "older" } });
  await tick();
  assert.equal(last("notice").code, "playlist_refresh_stale");
  assert.equal(last("library-playlist").playlist.id, playlist.id);
  receive({ data: { type: "library-refresh", token: "expired" } });
  await tick();
  assert.equal(last("notice").code, "playlist_refresh_stale");
  assert.equal(applied, 0);
  receive({ data: { type: "library-refresh", token: preview.token } });
  await tick();
  assert.equal(applied, 1);
  assert.equal(last("library-refreshed").playlist.id, playlist.id);
  assert.equal(last("library-playlist").playlist.entries[0].title, "Rain song");
});

test("the native confirmation explains the source changes and applies only an accepted preview", async () => {
  const questions = [], sent = [], notices = [];
  let accept = false;
  const native = { t: windowStrings("en"), confirm: async question => { questions.push(question); return accept; },
    send: message => sent.push(message), notice: text => notices.push(text) };
  const full = { playlist: { name: "Rain" }, token: "full", changed: true, added: 2, removed: 1, reordered: true, partial: false };
  await confirmPlaylistRefresh({ ...full, changed: false }, native);
  assert.equal(questions.length, 0);
  assert.match(notices.at(-1), /up to date/u);
  await confirmPlaylistRefresh({ ...full, changed: false, partial: true }, native);
  assert.equal(questions.length, 0);
  assert.match(notices.at(-1), /No new songs/u);
  await confirmPlaylistRefresh(full, native);
  assert.deepEqual(sent, []);
  assert.match(questions[0].detail, /Add 2 · Remove 1\nThe song order will change/u);
  assert.match(questions[0].detail, /Songs added here and tracks made in Moondog stay/u);
  await confirmPlaylistRefresh({ ...full, added: 0, removed: 0, reordered: false }, native);
  assert.match(questions.at(-1).detail, /track information or artwork/u);
  assert.deepEqual(sent, []);
  accept = true;
  await confirmPlaylistRefresh({ ...full, token: "part", partial: true, read: 3, total: 7, removed: 0, reordered: false }, native);
  assert.match(questions.at(-1).detail, /3 of 7 songs/u);
  assert.match(questions.at(-1).detail, /existing songs, their order, and tracks made in Moondog stay/u);
  assert.deepEqual(sent, [{ type: "library-refresh", token: "part" }]);
});

test("Keep saves the selected recording after playback advances, using only observed player references", async t => {
  const store = await openLibraryStore({ databasePath: ":memory:" });
  const messages = [];
  let receive;
  const port = new EventEmitter();
  port.start = () => {};
  port.postMessage = message => messages.push(message);
  const player = createWindowPreviewPlayer(port);
  const ids = ["1234567890123456", "1234567890123457"];
  let index = 0, retained = true;
  const made = { id: "0b7c6f1e-2a3d-4c5e-8f90-1a2b3c4d5e6f", title: "Pocket rain" };
  const app = new MoondogApplication({ libraryStore: store, musicPreviewPlayer: player, playbackService: "apple_music",
    musicApp: { available: true, cover: async () => null, nowPlaying: async () => ({ state: "playing",
      song: { id: ids[index], title: "Shared horizon", artists: ["Glass Harbor"], album: ["Studio", "Concert"][index] } }) },
    musicCatalog: { findPreview: async () => ({ state: "resolved", track: { catalog_id: "99999", release: "Studio", artwork_url: "https://is1-ssl.mzstatic.com/fixture.jpg" } }) },
    localGenerator: { receipt: async id => id === made.id ? made : null, trackFile: async () => retained ? "fictional.wav" : null } });
  const quit = new AbortController();
  const room = runWindowRoom({ application: app, runtime }, {
    port: { on(_type, fn) { receive = fn; }, start() {} }, send: message => messages.push(message), quit: quit.signal, focus: new EventTarget(),
  });
  t.after(async () => { quit.abort(); await room; player.close(); await app.close(); });
  const post = async data => { await receive({ data }); await tick(); };
  const last = type => messages.findLast(message => message.type === type);
  await tick();
  await post({ type: "visible", visible: true });
  const first = last("player").now.keepRef;
  index = 1;
  await post({ type: "visible", visible: true });
  const second = last("player").now.keepRef;
  assert.notEqual(first, second);
  await post({ type: "library-save", selection: first });
  assert.equal(last("library-saved").selection, first);
  assert.ok(store.savedKeys().has(first));
  assert.ok(!store.savedKeys().has(second));
  await post({ type: "library-save", selection: second });
  assert.deepEqual(store.playlist("saved").entries.map(entry => [entry.album, entry.refs]), [
    ["Concert", { music_app_persistent_id: ids[1] }], ["Studio", { music_app_persistent_id: ids[0] }],
  ]);
  await app.libraryPlaylist("saved");
  await tick();
  for (const entry of store.playlist("saved").entries) {
    assert.equal(Boolean(entry.refs.artwork_url), entry.album === "Studio");
    assert.equal(entry.refs.apple_music_id, undefined, "finding artwork by name cannot assign a catalog ID to this local edition");
  }
  await post({ type: "library-save", selection: `apple_music_id:${ids[0]}` });
  assert.equal(last("notice").code, "library_recording_gone");
  assert.equal(store.playlist("saved").entries.length, 2);

  const playlist = store.savePlaylist({ name: "Local set" });
  player.play([{ title: "A different song", artist_credit: "Glass Harbor", preview_url: "https://audio-ssl.itunes.apple.com/fixture.m4a",
    catalog_url: `https://music.apple.com/us/song/studio/${ids[0]}` }]);
  const catalog = last("preview").tracks[0].keepRef;
  player.playGenerated(made);
  const generated = last("preview").tracks[0].keepRef;
  await post({ type: "library-save", selection: catalog, playlistId: playlist.id });
  assert.deepEqual(store.playlist(playlist.id).entries[0].refs, { apple_music_id: ids[0] });
  await post({ type: "library-save", selection: catalog, playlistId: playlist.id });
  assert.deepEqual([last("library-saved").added, last("library-saved").already, store.playlist(playlist.id).entries.length], [0, 1, 1]);
  await post({ type: "library-save", selection: catalog, playlistId: playlist.id, again: true });
  assert.equal(store.playlist(playlist.id).entries.length, 2);
  store.removeEntries(playlist.id, store.playlist(playlist.id).entries[1].id);
  store.saveSourceLibrary("local", [{ title: "Mine", artist_credit: "Jon Oak", refs: { local_id: made.id } }], { name: "Local music" });
  await post({ type: "library-save", selection: catalog, playlistId: "library:local" });
  assert.deepEqual([last("notice").code, store.playlist("library:local").entries.length], ["library_mirrors_source", 1]);
  await post({ type: "library-save", selection: generated });
  assert.equal(store.playlist("saved").entries[0].made_id, made.id);
  retained = false;
  await post({ type: "library-save", selection: generated, playlistId: playlist.id });
  assert.equal(last("notice").code, "made_track_audio_not_kept");
  assert.equal(store.playlist(playlist.id).entries.length, 1);
  await post({ type: "library-save" });
  assert.equal(last("notice").code, "library_recording_gone");
});

test("a song is added to a playlist with an answer, once unless asked again, whether it is a file or a service's", async (t) => {
  const store = await openLibraryStore({ databasePath: ":memory:" });
  const file = "0b7c6f1e-2a3d-4c5e-8f90-1a2b3c4d5e6f";
  store.saveSourceLibrary("local", [{ title: "Pocket rain", artist_credit: "Mara Vale", refs: { local_id: file } }], { name: "Local music" });
  store.addEntries("saved", [{ title: "First Light", artist_credit: "Luna Vale", refs: { spotify_uri: "spotify:track:one" } }]);
  const target = store.savePlaylist({ name: "Evening" });
  const messages = [];
  let receive;
  const quit = new AbortController();
  const room = runWindowRoom({ application: application(store), runtime }, {
    port: { on(_type, fn) { receive = fn; }, start() {} }, send: (message) => messages.push(message), quit: quit.signal, focus: new EventTarget() });
  t.after(async () => { quit.abort(); await room; store.close(); });
  await tick();
  const last = (type) => messages.findLast((message) => message.type === type);
  const send = (data) => receive({ data });
  const count = () => store.playlist(target.id).entries.length;
  const asked = [], notices = [];
  const words = windowStrings("en");
  const original = globalThis.window;
  let accept = false;
  globalThis.window = { moondogApp: { confirm: async (question) => { asked.push(question); return accept; } } };
  t.after(() => { globalThis.window = original; });
  const receipt = (data) => addedReceipt({ ...data, name: "Evening" }, { t: words, notice: (text) => notices.push(text), again: () => send({ type: "library-entries-copy", ...data.request, again: true }) });

  let expected = 0;
  for (const from of ["library:local", "saved"]) {
    const [entry] = store.playlist(from).entries;
    let offered;
    const actions = libraryActions({ state: { library: store.view() }, t: () => words, send, menu: async (items) => { offered = items.find((item) => item.id === "add").submenu; return `to:${target.id}`; } });
    const add = async () => { await actions.entryMenu(entry, null, { from, now: null }); await tick(); await receipt(last("library-copied")); await tick(); };
    await add();
    assert.deepEqual(offered.filter((item) => item.id).map((item) => item.label), ["New playlist", "Evening"], "a list that mirrors a folder is not offered");
    assert.deepEqual([count(), notices.at(-1)], [expected += 1, "Saved to Evening."]);
    accept = false;
    await add();
    assert.deepEqual([count(), asked.at(-1).message, asked.at(-1).confirm], [expected, "Already in Evening.", "Add again"]);
    accept = true;
    await add();
    assert.equal(count(), expected += 1);
  }
  send({ type: "library-entries-copy", fromPlaylistId: "saved", ids: [store.playlist("saved").entries[0].id], playlistId: "library:local" });
  await tick();
  assert.equal(store.playlist("library:local").entries.length, 1);
  send({ type: "library-entries-copy", fromPlaylistId: "library:local", ids: [store.playlist("library:local").entries[0].id], playlistName: "New playlist" });
  await tick();
  const made = last("library-made");
  assert.deepEqual([made.unnamed, store.playlist(made.id).name, store.playlist(made.id).entries.map((entry) => entry.title)], [true, "New playlist", ["Pocket rain"]]);
  assert.deepEqual(addTargets([], words).map((item) => item.label), ["New playlist"], "with no playlist yet there is still one to make");
  await receipt({ added: 2, already: 1 });
  assert.equal(notices.at(-1), "Added 2 to Evening. Already there: 1.");
});

test("the window gets the library, edits it, and hears the terminal's changes", async () => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const messages = [];
  let listener = null;
  const quit = new AbortController();
  const room = runWindowRoom({ application: application(libraryStore), runtime, modelSettings: { async models() { return { models: [] }; } },
    openConversation: async () => { throw new Error("unused"); } }, {
    port: { on(_type, fn) { listener = fn; }, start() {} }, send: (message) => { messages.push(message); }, quit: quit.signal, focus: new EventTarget(),
  });
  await tick();
  const last = (type) => messages.findLast((message) => message.type === type);
  // The tree arrives at launch, Saved in it.
  assert.ok(last("library").playlists.some((playlist) => playlist.saved));

  // A folder, then a playlist made inside it, which opens.
  listener({ data: { type: "library-folder-save", name: "Moods" } });
  await settle();
  const folder = last("library").folders[0];
  listener({ data: { type: "library-playlist-save", name: "Rain", folderId: folder.id } });
  await settle();
  const made = last("library-made");
  assert.ok(made?.id);
  assert.equal(last("library").playlists.find((playlist) => playlist.id === made.id).folderId, folder.id);

  // The open playlist follows its writes: here an entry added as the terminal or the agent would add it.
  listener({ data: { type: "library-open", id: made.id } });
  await settle();
  libraryStore.addEntries(made.id, [{ title: "Pink Moon", artist: "Nick Drake" }]);
  await settle();
  assert.deepEqual(last("library-playlist").playlist.entries.map((entry) => entry.title), ["Pink Moon"]);

  // Deleting the open playlist tells the window it is gone, so the window closes it.
  listener({ data: { type: "library-playlist-delete", id: made.id } });
  await settle();
  assert.deepEqual([last("library-playlist").id, last("library-playlist").playlist], [made.id, null]);

  // A pasted link is read and shown first; the import carries the listener's answer and the folder it was pasted in.
  listener({ data: { type: "library-import-preview", link: "https://open.spotify.com/playlist/x", folderId: folder.id } });
  await settle();
  assert.deepEqual([last("library-import-preview").token, last("library-import-preview").folderId], ["t1", folder.id]);
  listener({ data: { type: "library-import", token: "t1", taste: true, folderId: folder.id } });
  await settle();
  assert.equal(last("library-imported").playlist.id, `imported-t1-true-${folder.id}`);
  listener({ data: { type: "library-import-preview", link: "https://example.com/x" } });
  await settle();
  assert.equal(last("notice").code, "playlist_link_unsupported");

  // An export answers with what the core did, and Saved keeps its mark so the window can name it in its own language.
  listener({ data: { type: "library-export", playlistId: "saved", replace: true } });
  await settle();
  assert.deepEqual([last("library-exported").state, last("library-exported").playlist.saved, last("library-exported").exported], ["updated", true, 2]);

  // A refused edit comes back as a notice with the store's code.
  listener({ data: { type: "library-playlist-delete", id: "saved" } });
  await settle();
  assert.equal(last("notice").code, "library_saved_fixed");
  quit.abort();
  await room;
  libraryStore.close();
});

test("Library messages stay in the current conversation and keep their location while queued", async (t) => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const messages = [];
  let listener = null;
  const quit = new AbortController();
  t.after(() => { quit.abort(); libraryStore.close(); });
  let opened = 0;
  const app = { ...application(libraryStore), startNewSession() { opened += 1; this.sessionId = `new-${opened}`; } };
  const asked = [];
  const firstReply = Promise.withResolvers();
  const batches = [];
  const answering = { ...runtime, async prompt(text, { libraryRef, albumCandidates }) {
    batches.push(albumCandidates);
    asked.push([app.sessionId, text, libraryRef]);
    if (asked.length === 1) await firstReply.promise;
    return { status: "completed", text: "ok" };
  } };
  const room = runWindowRoom({ application: app, runtime: answering, modelSettings: { async models() { return { models: [] }; } },
    openConversation: async () => { throw new Error("unused"); } }, {
    port: { on(_type, fn) { listener = fn; }, start() {} }, send: (message) => { messages.push(message); }, quit: quit.signal, focus: new EventTarget(),
  });
  await tick();

  listener({ data: { type: "prompt", text: "stays here" } });
  await settle();
  const first = asked.at(-1)[0];
  assert.equal(asked.at(-1)[1], "stays here");

  listener({ data: { type: "prompt", key: "rain", text: "@Library\nPick something", libraryRef: "library", albumCandidates: ["album:rain"] } });
  listener({ data: { type: "prompt", key: "saved", text: "@Saved\nplay this", libraryRef: "saved" } });
  await settle();
  assert.equal(asked.length, 1);
  assert.deepEqual(messages.findLast((message) => message.type === "queued").items.map((item) => item.id), ["rain", "saved"]);
  firstReply.resolve();
  await settle();
  assert.deepEqual(asked.slice(1), [[first, "@Library\nPick something", "library"], [first, "@Saved\nplay this", "saved"]]);
  const starts = messages.filter((message) => message.type === "turn" && message.state === "start");
  assert.deepEqual(starts.slice(1).map(({ key, libraryRef }) => [key, libraryRef]), [["rain", "library"], ["saved", "saved"]]);
  assert.deepEqual(batches, [undefined, ["album:rain"], undefined]);

  listener({ data: { type: "new" } });
  listener({ data: { type: "prompt", text: "another conversation" } });
  await settle();
  assert.notEqual(asked.at(-1)[0], first);
  quit.abort();
  await room;
});

test("a reopened Library draft keeps the picked copy and refuses to substitute a namesake", async t => {
  const { openLocalMemoryStore } = await import("../../src/memory/local-memory-store.mjs");
  const { DatabaseSync } = await import("node:sqlite");
  const directory = await mkdtemp(path.join(tmpdir(), "moondog-library-draft-"));
  const databasePath = path.join(directory, "memory.sqlite");
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const a = libraryStore.savePlaylist({ name: "After Hours", entries: [{ title: "Lantern Arithmetic", artist: "Window Lights" }] });
  const b = libraryStore.savePlaylist({ name: "After Hours", entries: [{ title: "Quartz Parade", artist: "Soft Static" }] });
  const other = await openLocalMemoryStore({ databasePath });
  t.after(async () => { libraryStore.close(); other.close(); await rm(directory, { recursive: true, force: true }); });
  const calls = [];
  const open = async () => {
    const memoryStore = await openLocalMemoryStore({ databasePath });
    const app = new MoondogApplication({ memoryStore, libraryStore, importsRoot: path.join(directory, "no-imports") });
    const messages = [];
    let read;
    const quit = new AbortController();
    const done = runWindowRoom({ application: app, runtime: { ...runtime, async prompt(text, { libraryRef }) {
      calls.push(app.libraryMentionNote([{ text, libraryRef }])); return { status: "completed", text: "ok" };
    } }, modelSettings: { async models() { return { models: [] }; } } }, {
      port: { on(_type, fn) { read = fn; }, start() {} }, send: message => messages.push(message), quit: quit.signal, focus: new EventTarget(),
    });
    const close = async () => { quit.abort(); await done; memoryStore.close(); };
    t.after(close);
    await settle();
    return { ask: data => read({ data }), last: type => messages.findLast(message => message.type === type), app, close };
  };
  const draft = "@After Hours\nWhat connects these tracks?";
  const location = { ref: b.id, label: "After Hours" };
  const first = await open();
  const session = first.last("ready").current;
  await first.ask({ type: "draft", session, text: draft, libraryLocation: location });
  // The previous version writes draft and queue together, even when only the queue changed.
  const oldClient = new DatabaseSync(databasePath);
  try { oldClient.prepare("UPDATE conversation_branches SET draft = ?, queued_json = ? WHERE session_id = ?")
    .run(draft, JSON.stringify(["A terminal request"]), session); } finally { oldClient.close(); }
  await first.close();
  const second = await open();
  await second.ask({ type: "open", id: session });
  assert.deepEqual(second.last("session").pending, { draft, libraryLocation: location });
  const send = () => second.ask({ type: "prompt", session, text: draft, libraryRef: b.id, libraryDraft: true });
  const pending = second.app.conversationPending;
  second.app.conversationPending = function (patch, ...rest) {
    if (patch?.draft === "") throw new Error("There is no space left.");
    return pending.call(this, patch, ...rest);
  };
  await send();
  assert.equal(calls.length, 1, "an accepted message is asked, though its draft can't be cleared");
  assert.equal(second.last("notice"), undefined, "and its words don't come back to be sent twice");
  delete second.app.conversationPending;
  calls.length = 0;
  await send();
  assert.match(calls[0], /Quartz Parade/u);
  assert.doesNotMatch(calls[0], /Lantern Arithmetic/u);
  assert.deepEqual(other.conversationPending(session), { draft: "", queued: ["A terminal request"] });
  await second.ask({ type: "draft", session, edit: 1, text: draft, libraryLocation: location });
  const namesake = { ref: a.id, label: location.label };
  other.conversationPending(session, { draft, libraryLocation: namesake });
  await second.ask({ type: "visible", visible: true });
  assert.deepEqual(second.last("composer-draft"), { type: "composer-draft", session, edit: 1, pending: { draft, libraryLocation: namesake } });
  const mine = draft + " Start with the second one.";
  await second.ask({ type: "draft", session, edit: 2, text: mine, libraryLocation: location });
  assert.deepEqual(other.conversationPending(session), { draft: mine, libraryLocation: location, queued: ["A terminal request"] }, "the last save wins");
  other.conversationPending(session, { draft, libraryLocation: namesake });
  const entry = other.beginConversationEntry(session, draft, b.id);
  other.finishConversationEntry(session, entry, { status: "completed", text: "Earlier queued reply" });
  assert.deepEqual(other.conversationPending(session).libraryLocation, namesake, "a queued namesake cannot consume this draft");
  await send();
  assert.equal(calls.length, 1, "a stale window cannot send the other client's selection");
  other.conversationPending(session, { draft, libraryLocation: location });
  libraryStore.deletePlaylist(b.id);
  await send();
  assert.equal(second.last("library-draft-unavailable").gone, true);
  assert.deepEqual(second.last("library-draft-unavailable").pending, { draft, libraryLocation: location });
  assert.equal(calls.length, 1, "the same visible name cannot silently substitute another playlist");
  // An older client edits the visible draft with its original columns. The selected UUID must clear.
  const raw = new DatabaseSync(databasePath);
  try { raw.prepare("UPDATE conversation_branches SET draft = ? WHERE session_id = ?").run(draft, session); } finally { raw.close(); }
  assert.deepEqual(other.conversationPending(session), { draft, queued: ["A terminal request"] });
});

test("a long title is cut where it names what sounds like it", () => {
  const t = windowStrings("en");
  const name = (title) => collectionName({ name: title, collection: "similar" }, t);
  assert.equal(name("Low"), "Sounds like Low");
  assert.equal(name("a".repeat(80)), `Sounds like ${"a".repeat(47)}…`);
});
