import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { runWindowRoom } from "../../app/window-room.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { choosePlaylistExport, playlistExportResult } from "../../app/platform.mjs";
import { confirmPlaylistRefresh, libraryActions, playlistImportQuestion, playlistImportReceipt } from "../../app/renderer/library-parts.mjs";
import { windowStrings } from "../../app/strings.mjs";
import { countedPlaylistPage, url as applePlaylistUrl } from "../fixtures/apple-playlist-page.mjs";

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
  assert.deepEqual([result.entries, result.catalogLinked, result.madeCopied, result.missingAudio, result.unlinkedSongs], [1, 0, 0, 0, 1]);
  const files = await readdir(result.directory);
  assert.ok(files.some(file => file.endsWith(".m3u8")));
  assert.match(await readFile(path.join(result.directory, files.find(file => file.endsWith(".json"))), "utf8"), /Loose song/u);
  const dialog = playlistExportResult(result, t);
  assert.equal(dialog.message, "Playlist files exported");
  assert.ok(dialog.detail.includes(result.directory));
  assert.match(dialog.detail, /Missing audio · 0\nSongs without a link · 1/u);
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
  assert.match(questions[0].detail, /Songs added only here are removed\. Tracks made in Moondog stay/u);
  await confirmPlaylistRefresh({ ...full, added: 0, removed: 0, reordered: false }, native);
  assert.match(questions.at(-1).detail, /track information or artwork/u);
  assert.deepEqual(sent, []);
  accept = true;
  await confirmPlaylistRefresh({ ...full, token: "part", partial: true, read: 3, total: 7, removed: 0, reordered: false }, native);
  assert.match(questions.at(-1).detail, /3 of 7 songs/u);
  assert.match(questions.at(-1).detail, /existing songs, their order, and tracks made in Moondog stay/u);
  assert.deepEqual(sent, [{ type: "library-refresh", token: "part" }]);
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
  const answering = { ...runtime, async prompt(text, { libraryRef }) {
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

  listener({ data: { type: "prompt", key: "rain", text: "@Rain\ntoo loud", libraryRef: "artist:rain" } });
  listener({ data: { type: "prompt", key: "saved", text: "@Saved\nplay this", libraryRef: "saved" } });
  await settle();
  assert.equal(asked.length, 1);
  assert.deepEqual(messages.findLast((message) => message.type === "queued").items.map((item) => item.id), ["rain", "saved"]);
  firstReply.resolve();
  await settle();
  assert.deepEqual(asked.slice(1), [[first, "@Rain\ntoo loud", "artist:rain"], [first, "@Saved\nplay this", "saved"]]);
  const starts = messages.filter((message) => message.type === "turn" && message.state === "start");
  assert.deepEqual(starts.slice(1).map(({ key, libraryRef }) => [key, libraryRef]), [["rain", "artist:rain"], ["saved", "saved"]]);

  listener({ data: { type: "new" } });
  listener({ data: { type: "prompt", text: "another conversation" } });
  await settle();
  assert.notEqual(asked.at(-1)[0], first);
  quit.abort();
  await room;
});
