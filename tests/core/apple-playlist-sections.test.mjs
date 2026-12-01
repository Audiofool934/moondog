import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readApplePlaylist } from "../../src/integrations/playlist-links.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";

import { body, id, list, nextPage, playlist, song, url } from "../fixtures/apple-playlist-page.mjs";

const other = "pl.u-other456";
const read = (html) => readApplePlaylist({ id, url }, { fetchImpl: async () => new Response(html) });

test("the Mac catalog reader preserves ordered occurrences and rejects incomplete continuations", {
  skip: process.platform !== "darwin",
}, async t => {
  const run = promisify(execFile);
  try { await run("xcrun", ["--find", "swiftc"]); }
  catch { return t.skip("The Apple developer tools are unavailable"); }
  const dir = await mkdtemp(path.join(tmpdir(), "moondog-catalog-pages-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executable = path.join(dir, "catalog-pages");
  const source = fileURLToPath(new URL("../../app/native/catalog-playlist.swift", import.meta.url));
  const fixture = fileURLToPath(new URL("../fixtures/apple-catalog-pages.swift", import.meta.url));
  await run("xcrun", ["--sdk", "macosx", "swiftc", "-parse-as-library", "-swift-version", "5",
    "-module-cache-path", path.join(dir, "cache"), source, fixture, "-o", executable]);
  await run(executable);
});

test("the catalog fills an incomplete Apple Music playlist in source order", async () => {
  const source = { id, url, storefront: "us" };
  const html = body([list([song("11"), song("12")])], { count: 2, nextIntent: nextPage(2) });
  const tracks = ["11", "12", "12", "13"].map(id => ({ id, title: `Song ${id}`, artist: "The Fixtures" }));
  const fetchImpl = async () => new Response(html);
  const result = await readApplePlaylist(source, { fetchImpl, readCatalog: async request => {
    assert.deepEqual(request, { id, storefront: "us" });
    return { ...request, tracks, complete: true, total: 4 };
  } });
  assert.deepEqual([result.name, result.complete, result.total], ["Fixture", true, 4]);
  assert.deepEqual(result.tracks.map(t => t.id), ["11", "12", "12", "13"]);
  const partial = await readApplePlaylist(source, { fetchImpl, readCatalog: async () =>
    ({ ...source, tracks: tracks.slice(0, 3), complete: false, total: null }) });
  assert.deepEqual([partial.complete, partial.tracks.length, partial.total], [false, 3, null]);
  const shorter = await readApplePlaylist(source, { fetchImpl, readCatalog: async () =>
    ({ ...source, tracks: tracks.slice(0, 1), complete: true, total: 1 }) });
  assert.deepEqual([shorter.complete, shorter.tracks.length], [false, 2]);
});

test("a complete public page needs no catalog and a failed read preserves its preview", async () => {
  const source = { id, url, storefront: "us" };
  const rows = [song("11"), song("12")];
  let calls = 0;
  const unavailable = async () => { calls++; throw new Error("Catalog unavailable"); };
  for (const continued of [false, true]) {
    const fetchImpl = async () => new Response(body([list(rows)], { count: 2, nextIntent: continued ? nextPage(2) : null }));
    const result = await readApplePlaylist(source, { fetchImpl, readCatalog: unavailable });
    assert.deepEqual([result.complete, result.tracks.length, calls], [!continued, 2, Number(continued)]);
  }
  const controller = new AbortController();
  const fetchImpl = async () => new Response(body([list(rows)], { count: 2, nextIntent: nextPage(2) }));
  await assert.rejects(readApplePlaylist(source, { signal: controller.signal, fetchImpl,
    readCatalog: async () => { controller.abort(); return null; } }), { name: "AbortError" });
});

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
  const nextIntent = nextPage(rows.length);
  const html = body([list(rows)], { count: 300, nextIntent });
  t.mock.method(globalThis, "fetch", async () => new Response(html));
  const firstPreview = await app.previewPlaylistLink({ link: url });
  assert.deepEqual([firstPreview.read, firstPreview.total, firstPreview.partial], [300, null, true]);
  const imported = await app.importPlaylistLink({ token: firstPreview.token, taste: false });
  assert.deepEqual([imported.provider, imported.added, imported.read, imported.total, imported.partial], ["apple_music", 300, 300, null, true]);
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
