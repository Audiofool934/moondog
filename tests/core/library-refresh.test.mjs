import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MAX_ENTRIES, openLibraryStore } from "../../src/core/library-store.mjs";

const source = { provider: "qq_music", id: "12345", url: "https://y.qq.com/n/ryqq/playlist/12345" };
const song = (title, recording, extra = {}) => ({ title, artist: "Room Band", ...(recording ? { refs: { qq_music_id: recording } } : {}), ...extra });
const made = { kind: "made", id: "392aaaab-3c4d-4e5f-8a9b-0c1d2e3f4a5b", title: "Made here" };

async function setup(t, entries, options = {}) {
  const store = await openLibraryStore({ databasePath: ":memory:" });
  t.after(() => store.close());
  const { id } = store.savePlaylist({ name: "My local name", origin: source.provider, source, entries, ...options });
  const preview = (entries, options = {}) => store.previewPlaylistRefresh(id, { entries, source, total: entries.length, ...options });
  return { store, id, preview, rows: () => store.playlist(id).entries };
}

test("a full refresh changes the imported playlist in place, carries duplicate occurrences and made rows, and preserves local identities", async (t) => {
  const keep = { spotify_uri: "spotify:track:cached", spotify_credit: "Room Band", spotify_title: "First", apple_music_id: "apple1" };
  const { store, id, preview, rows } = await setup(t, [song("First", null, { refs: { ...keep, qq_music_id: "q1" } }), made,
    song("Second", null, { isrc: "USABC2600001", album: "Old album" }), song("Local addition"), song("Again", "q3"), song("Again", "q3")],
  { source: { ...source, importedBy: "listener", cover: "https://example.test/old.jpg" } });
  const before = rows();
  const tracks = [song("Again", "q3"), song("Second", "q2", { isrc: "USABC2600001", album: "New album" }), song("First renamed", "q1"),
    song("Again", "q3"), song("New", "q4")];
  const incoming = { ...source, cover: "https://example.test/new.jpg", url: "https://y.qq.com/n/ryqq_v2/playlist/12345", remoteOnly: true };
  const plan = preview(tracks, { source: incoming });
  assert.deepEqual(plan.summary, { added: 1, removed: 1, kept: 4, made: 1, own: 0, reordered: true, partial: false, unreadable: 0, changed: true });
  assert.deepEqual(rows(), before, "preview leaves the local copy untouched");
  const folder = store.saveFolder({ name: "Elsewhere" });
  store.savePlaylist({ id, name: "Renamed locally", folderId: folder.id });
  store.rememberExport(id, { provider: "spotify", id: "exportcopy", count: 6, signature: "export-hash" });
  let notices = 0;
  store.subscribe(() => { notices += 1; });
  assert.deepEqual(store.applyPlaylistRefresh(plan), plan.summary);
  const after = store.playlist(id);
  assert.deepEqual(after.entries.map((row) => row.title), ["Again", "Made here", "Second", "First renamed", "Again", "New"]);
  assert.deepEqual(after.entries.slice(0, 5).map((row) => row.id), [before[4].id, before[1].id, before[2].id, before[0].id, before[5].id]);
  assert.deepEqual(after.entries[1], before[1]);
  assert.equal(after.entries[2].album, "New album");
  assert.deepEqual(after.entries[3].refs, { ...keep, qq_music_id: "q1" });
  assert.deepEqual([after.id, after.name, after.folderId, after.exports[0].id], [id, "Renamed locally", folder.id, "exportcopy"]);
  assert.deepEqual(after.source, { ...source, importedBy: "listener", cover: incoming.cover });
  assert.equal(store.view().playlists.filter((p) => p.linked).length, 1);
  assert.equal(notices, 1);
  assert.throws(() => store.applyPlaylistRefresh(plan), { code: "playlist_refresh_stale" });
  const unchanged = preview(tracks, { source: incoming });
  assert.equal(unchanged.summary.changed, false);
  store.applyPlaylistRefresh(unchanged);
  assert.equal(store.playlist(id).updatedAt, after.updatedAt);
  assert.equal(notices, 1, "a no-op does not notify other surfaces of an edit");
});

test("a partial read adds missing occurrences at the end and preserves all local songs, metadata and order", async (t) => {
  const { store, preview, rows } = await setup(t, [song("A", "a"), made, song("Local only", "own"), song("B", "b"), song("A", "a")]);
  const before = rows();
  const tracks = [song("A", "a"), song("B renamed on the service", "b"), song("A", "a"), song("A", "a"), song("New", "n"), { title: "No artist" }];
  const plan = preview(tracks, { total: 8 });
  assert.deepEqual(plan.summary, { added: 2, removed: 0, kept: 3, made: 1, own: 0, reordered: false, partial: true, unreadable: 3, changed: true });
  store.applyPlaylistRefresh(plan);
  assert.deepEqual(rows().slice(0, before.length), before);
  assert.deepEqual(rows().slice(before.length).map((row) => row.title), ["A", "New"]);
  for (const options of [{ total: null, entries: [] }, { total: 2, entries: [song("A", "a"), { title: "no artist" }] },
    { total: 1, entries: [song("B", "b")], complete: false }, { total: 0, entries: [song("A", "a")] }]) {
    const limited = preview(options.entries, options);
    assert.equal(limited.summary.partial, true);
    assert.equal(limited.summary.removed, 0);
    assert.equal(limited.summary.changed, false);
    store.applyPlaylistRefresh(limited);
  }
});

test("metadata, cache or cover changes alone are visible to the confirmation and keep existing references", async (t) => {
  const { store, id, rows, preview } = await setup(t, [song("Again", "q"),
    song("Early reference", null, { refs: { spotify_uri: "spotify:track:early" } })]);
  const originalIds = rows().map((row) => row.id);
  const sourceRows = [song("Again", "q", { album: "New album name" }), song("Early reference", "new-q")];
  const changed = preview(sourceRows);
  assert.deepEqual([changed.summary.changed, changed.summary.added, changed.summary.removed, changed.summary.reordered], [true, 0, 0, false]);
  store.applyPlaylistRefresh(changed);
  assert.deepEqual(rows().map((row) => row.id), originalIds);
  assert.deepEqual(rows()[1].refs, { spotify_uri: "spotify:track:early", qq_music_id: "new-q" });
  assert.equal(preview(sourceRows).summary.changed, false);
  const cover = "https://example.test/cover-new.jpg";
  const art = preview(sourceRows, { source: { ...source, cover } });
  assert.deepEqual([art.summary.changed, art.summary.added, art.summary.removed, art.summary.reordered], [true, 0, 0, false]);
  store.applyPlaylistRefresh(art);
  assert.equal(store.playlist(id).source.cover, cover);
  assert.equal(preview(sourceRows, { source: { ...source, cover } }).summary.changed, false);
});

test("recording IDs take priority over earlier name-only occurrences, and conflicting recordings stay distinct", async (t) => {
  const { store, preview, rows } = await setup(t, [song("Twin", "known"), song("Twin"), song("Edition", "old"),
    song("Alias", null, { isrc: "USABC2600002" })]);
  const before = rows();
  const plan = preview([song("Twin"), song("Twin", "known"), song("Edition", "different"), song("Alias", null, { isrc: "USABC2600003" })]);
  assert.deepEqual([plan.summary.added, plan.summary.removed, plan.summary.kept, plan.summary.reordered], [2, 2, 2, true]);
  store.applyPlaylistRefresh(plan);
  const after = rows();
  assert.deepEqual(after.slice(0, 2).map((row) => row.id), [before[1].id, before[0].id]);
  assert.ok(after.slice(2).every((row) => !before.some((previous) => previous.id === row.id)));
});

test("a complete refresh keeps the songs the listener added here, in place, and still follows the source", async (t) => {
  const { store, id, preview, rows } = await setup(t, [song("A", "a"), song("B", "b"), song("C", "c")]);
  store.addEntries(id, song("Mine", null, { refs: { spotify_uri: "spotify:track:mine" } }), { beforeId: rows()[2].id });
  store.addEntries(id, song("Moondog's", null), { addedBy: "moondog" });
  // The source dropped B, added D, and still has C before A.
  const plan = preview([song("C", "c"), song("A", "a"), song("D", "d")]);
  assert.deepEqual([plan.summary.added, plan.summary.removed, plan.summary.own, plan.summary.reordered], [1, 1, 2, true]);
  store.applyPlaylistRefresh(plan);
  assert.deepEqual(rows().map((row) => [row.title, row.added_by]), [["C", "source"], ["A", "source"], ["Mine", "listener"],
    ["D", "source"], ["Moondog's", "moondog"]]);
  // Once the source drops D, it goes; the listener's songs stay.
  store.applyPlaylistRefresh(preview([song("C", "c"), song("A", "a")]));
  assert.deepEqual(rows().map((row) => row.title), ["C", "A", "Mine", "Moondog's"]);
});

test("an import from before the source mark counts the songs it brought in as the link's", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "moondog-refresh-"));
  let now = Date.parse("2026-11-01T10:00:00.000Z");
  const options = { databasePath: path.join(dir, "library.sqlite"), clock: () => new Date(now) };
  const store = await openLibraryStore(options);
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const { id } = store.savePlaylist({ name: "Old import", origin: source.provider, source, entries: [song("A", "a"), song("B", "b")] });
  // 0.4.0-beta.3 kept imported songs as the listener's.
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(options.databasePath);
  raw.exec("UPDATE library_entries SET added_by = 'listener'");
  raw.close();
  now += 60_000;
  store.addEntries(id, song("Mine"));
  const plan = store.previewPlaylistRefresh(id, { entries: [song("A", "a")], source, total: 1 });
  assert.deepEqual([plan.summary.removed, plan.summary.own], [1, 1]);
  store.applyPlaylistRefresh(plan);
  assert.deepEqual(store.playlist(id).entries.map((row) => row.title), ["A", "Mine"]);
});

test("an intervening SQLite write invalidates a preview even when a fixed clock leaves timestamps identical", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "moondog-refresh-"));
  const options = { databasePath: path.join(dir, "library.sqlite"), clock: () => new Date("2026-01-01") };
  const first = await openLibraryStore(options);
  const second = await openLibraryStore(options);
  t.after(async () => { first.close(); second.close(); await rm(dir, { recursive: true, force: true }); });
  const { id } = first.savePlaylist({ name: "Source", origin: source.provider, source, entries: [song("A", "a"), song("B", "b")] });
  const preview = () => first.previewPlaylistRefresh(id, { source, total: 1, entries: [song("A", "a")] });
  const beforeNoOp = second.dataVersion();
  first.applyPlaylistRefresh(first.previewPlaylistRefresh(id, { source, total: 2, entries: [song("A", "a"), song("B", "b")] }));
  assert.equal(second.dataVersion(), beforeNoOp, "a no-op commits no SQLite changes");
  const beforeEdit = preview();
  second.addEntries(id, song("My edit"));
  assert.throws(() => first.applyPlaylistRefresh(beforeEdit), { code: "playlist_refresh_stale" });
  const beforeMove = preview();
  const local = second.playlist(id).entries;
  second.moveEntries(id, [local[2].id], local[0].id);
  assert.throws(() => first.applyPlaylistRefresh(beforeMove), { code: "playlist_refresh_stale" });
  const beforeCache = preview();
  second.rememberRefs([{ entryId: local[0].id, refs: { apple_music_id: "fresh-cache" } }]);
  assert.throws(() => first.applyPlaylistRefresh(beforeCache), { code: "playlist_refresh_stale" });
  assert.deepEqual(first.playlist(id).entries.map((row) => row.title), ["My edit", "A", "B"]);
  assert.equal(first.playlist(id).entries[1].refs.apple_music_id, "fresh-cache");
  const beforeDelete = preview();
  second.deletePlaylist(id);
  assert.throws(() => first.applyPlaylistRefresh(beforeDelete), { code: "playlist_refresh_stale" });
});

test("a confirmed complete empty source keeps its made rows and an invalid link cannot refresh", async (t) => {
  const { store, id, preview, rows } = await setup(t, [song("A", "a"), made]);
  const before = rows();
  const empty = preview([]);
  assert.deepEqual([empty.summary.removed, empty.summary.partial], [1, false]);
  store.applyPlaylistRefresh(empty);
  assert.deepEqual(rows(), [before[1]]);
  assert.equal(store.playlist(id).linked, true);
  assert.throws(() => preview([], { source: { ...source, id: "22222" } }), { code: "playlist_not_linked" });
  const bad = store.savePlaylist({ name: "Old copy", origin: "qq_music", source: { ...source, url: "https://example.test" } });
  for (const id of ["saved", bad.id]) {
    assert.equal(store.playlist(id).linked, false);
    assert.equal(store.view().playlists.find((p) => p.id === id).linked, false);
    assert.throws(() => store.previewPlaylistRefresh(id, { source, total: 0, entries: [] }), { code: "playlist_not_linked" });
  }
  assert.throws(() => preview(Array.from({ length: MAX_ENTRIES }, (_, index) => song(String(index), String(index)))), { code: "library_full" });
  assert.deepEqual(rows(), [before[1]]);
});
