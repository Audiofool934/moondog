import assert from "node:assert/strict";
import test from "node:test";
import { readApplePlaylist } from "../../src/integrations/playlist-links.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";

const id = "pl.u-room1234";
const url = `https://music.apple.com/us/playlist/${id}`;
const other = "pl.u-other456";
const playlist = (id) => ({ kind: "playlist", identifiers: { storeAdamID: id } });
const song = (id) => ({ title: `Song ${id}`, artistName: "The Fixtures", contentDescriptor: { kind: "song", identifiers: { storeAdamID: id } } });
const list = (items, owner = id) => ({ id: `track-list - ${owner}`, itemKind: "trackLockup", containerContentDescriptor: playlist(owner), items });
const body = (sections, { count, schemaCount = count, schemaUrl = url, pageId = id, nextIntent, more = [] } = {}) => {
  const header = { id: `playlist-detail-header-section - ${pageId}`, itemKind: "containerDetailHeaderLockup",
    items: [{ title: "Fixture", contentDescriptor: playlist(pageId), trackCount: count }] };
  const pages = [{ intent: { $kind: "PlaylistDetailPageIntent", contentDescriptor: playlist(pageId) }, data: { sections: [header, ...sections], nextIntent } }, ...more];
  return `<script id="schema:music-playlist" type="application/ld+json">${JSON.stringify({ "@type": "MusicPlaylist", url: schemaUrl, numTracks: schemaCount })}</script>
    <script id="serialized-server-data" type="application/json">${JSON.stringify({ data: pages })}</script>`;
};
const read = (html) => readApplePlaylist({ id, url }, { fetchImpl: async () => new Response(html) });

test("Apple Music uses only the linked playlist's ordered rows and keeps repeated songs once per occurrence", async () => {
  const intended = list([song("11"), song("11"), song("12")]);
  const related = { ...list([song("13")], other), id: "recommendations" };
  const wrongPage = { intent: { contentDescriptor: playlist(other) }, data: { sections: [list([song("14")])] } };
  const result = await read(body([related, intended, intended, list([song("15")], other)], { count: 3, more: [wrongPage] }));
  assert.deepEqual(result.tracks.map((track) => track.id), ["11", "11", "12"]);
  assert.deepEqual([result.total, result.complete], [3, true]);
});

test("conflicting renderings, unreadable rows and unverified counts cannot authorize replacing a Library playlist", async () => {
  const rows = [song("11"), song("12")];
  const cases = [
    body([list(rows), list([...rows].reverse())], { count: 2 }),
    body([list([...rows, {}])], { count: 2 }),
    body([list(rows)], { count: 3, schemaCount: 2 }),
    body([list(rows)], { schemaCount: 2, schemaUrl: `https://music.apple.com/us/playlist/${other}` }),
    body([{ items: rows }], { count: 2 }),
  ];
  for (const html of cases) assert.equal((await read(html)).complete, false);
  assert.equal((await read(body([list([])], { count: 0 }))).complete, true);
  assert.equal((await read(body([{ items: [] }], { count: 0 }))).complete, false);
  await assert.rejects(read(body([list(rows)], { count: 2, pageId: other })), { code: "playlist_unavailable" });
});

test("a readable legacy Apple Music page with an equal total keeps existing local songs during refresh", async (t) => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const app = new MoondogApplication({ libraryStore });
  t.after(() => app.close());
  const { id: playlistId } = libraryStore.savePlaylist({ name: "My copy", origin: "apple_music", source: { id, provider: "apple_music", url },
    entries: [{ title: "Song 11", artist: "The Fixtures", refs: { apple_music_id: "11" } }, { title: "Local addition", artist: "The Fixtures" }] });
  t.mock.method(globalThis, "fetch", async () => new Response(body([{ items: [song("11"), song("12")] }, { items: [song("11")] }], { count: 2 })));
  const preview = await app.previewPlaylistRefresh({ playlistId });
  assert.deepEqual([preview.read, preview.total, preview.partial, preview.added, preview.removed], [2, 2, true, 1, 0]);
  app.refreshPlaylistLink({ token: preview.token });
  assert.deepEqual(libraryStore.playlist(playlistId).entries.map((row) => row.title), ["Song 11", "Local addition", "Song 12"]);
});

test("Apple Music's playlist continuation makes a 300-row preview partial and keeps local songs during refresh", async (t) => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const app = new MoondogApplication({ libraryStore });
  t.after(() => app.close());
  const rows = Array.from({ length: 300 }, (_, index) => song(String(index + 1)));
  const nextIntent = { $kind: "PlaylistPaginationIntent", id, url: `/v1/catalog/us/playlists/${id}/tracks?l=en-US&offset=300`, isChart: false };
  const html = body([list(rows)], { count: 300, nextIntent });
  t.mock.method(globalThis, "fetch", async () => new Response(html));
  const imported = await app.importPlaylistFromLink({ link: url, taste: false });
  assert.deepEqual([imported.added, imported.read, imported.total], [300, 300, null]);
  libraryStore.addEntries(imported.playlist.id, [{ title: "Local addition", artist: "The Fixtures" }]);
  const preview = await app.previewPlaylistRefresh({ playlistId: imported.playlist.id });
  assert.deepEqual([preview.read, preview.total, preview.partial, preview.removed], [300, null, true, 0]);
  app.refreshPlaylistLink({ token: preview.token });
  assert.equal(libraryStore.playlist(imported.playlist.id).entries.at(-1).title, "Local addition");

  const moreKnown = await read(body([list(rows)], { count: 520, nextIntent }));
  assert.deepEqual([moreKnown.total, moreKnown.complete], [520, false]);
  const unrelatedPage = { data: { sections: [list(rows, other)], nextIntent } };
  for (const ignored of [null, { ...nextIntent, id: other }, { ...nextIntent, $kind: "MusicVideoPaginationIntent" }]) {
    const full = await read(body([list(rows)], { count: 300, nextIntent: ignored, more: [unrelatedPage] }));
    assert.deepEqual([full.total, full.complete], [300, true]);
  }
});
