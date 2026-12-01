import assert from "node:assert/strict";
import test from "node:test";
import { runWindowRoom } from "../../app/window-room.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";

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
