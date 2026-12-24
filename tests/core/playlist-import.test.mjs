import assert from "node:assert/strict";
import test from "node:test";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { parsePlaylistLink, readApplePlaylist } from "../../src/integrations/playlist-links.mjs";
import { createSpotifyService } from "../../src/integrations/spotify/service.mjs";

test("a Spotify playlist reads its catalog songs and whether the listener owns it, leaving local files out", async () => {
  const song = (id, name) => ({ is_local: false, item: { type: "track", uri: `spotify:track:${id}`, name, artists: ["Nick Drake"] } });
  const client = {
    getPlaylist: async () => ({ name: "Night drive", uri: "spotify:playlist:MINE00000000", owner_id: "me", tracks_total: 3 }),
    getPlaylistItems: async () => ({ items: [song("a", "Pink Moon"), { is_local: true, item: { type: "track", uri: "spotify:local:x:y:z:1", name: "Demo", artists: ["Me"] } }, song("b", "Road")], has_more: false }),
    getAccount: async () => ({ account_id: "me" }),
  };
  const read = await createSpotifyService({ client }).readPlaylist({ playlistId: "MINE00000000" });
  assert.deepEqual([read.owned, read.tracks_total, read.tracks.map((track) => track.uri)], [true, 3, ["spotify:track:a", "spotify:track:b"]]);
});

test("playlist links are recognized by service, and anything else is refused", () => {
  assert.deepEqual(parsePlaylistLink("listen https://open.spotify.com/intl-de/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc"),
    { provider: "spotify", id: "37i9dQZF1DXcBWIGoYBM5M", url: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M" });
  assert.equal(parsePlaylistLink("spotify:playlist:37i9dQZF1DXcBWIGoYBM5M").provider, "spotify");
  assert.deepEqual(parsePlaylistLink("https://music.apple.com/jp/playlist/night/pl.u-abc123XYZ?l=en"),
    { provider: "apple_music", id: "pl.u-abc123XYZ", storefront: "jp", url: "https://music.apple.com/jp/playlist/pl.u-abc123XYZ" });
  assert.equal(parsePlaylistLink("https://music.163.com/#/playlist?id=123").provider, "public");
  assert.throws(() => parsePlaylistLink("https://open.spotify.com/album/1A2B3C4D5E6F7G8H9I0J"), { code: "playlist_link_unsupported" });
  assert.throws(() => parsePlaylistLink("https://example.com/playlist/1"), { code: "playlist_link_unsupported" });
  assert.throws(() => parsePlaylistLink("two links https://a.example https://b.example"), { code: "playlist_link_missing" });
});

const lockup = (id, title, artist) => ({ id: `track-lockup - ${id}`, title, artistName: artist, contentDescriptor: { kind: "song", identifiers: { storeAdamID: id } },
  artwork: { dictionary: { url: `https://is1-ssl.mzstatic.com/image/thumb/${id}/{w}x{h}bb.{f}` } } });
const applePage = (tracks, { total = tracks.length } = {}) => `<html><head><meta property="og:title" content="Fallback name">
<script id=schema:music-playlist type="application/ld+json">${JSON.stringify({ "@type": "MusicPlaylist", name: "Late Window", numTracks: total })}</script>
<script type="application/json" id="serialized-server-data">${JSON.stringify({ data: [{ data: { sections: [{ items: tracks }, { items: [tracks[0]] }] } }] })}</script></head></html>`;
const respond = (html, url = "https://music.apple.com/us/playlist/pl.u-1") => async () => new Response(html, { status: 200, headers: { "content-type": "text/html" } });

test("an Apple Music playlist page gives its name, its total and each song once, with its catalog id and cover", async () => {
  const link = parsePlaylistLink("https://music.apple.com/us/playlist/late-window/pl.u-1abcdefg");
  const page = applePage([lockup("11", "Pink Moon", "Nick Drake"), lockup("12", "Road", "Nick Drake")], { total: 80 });
  const playlist = await readApplePlaylist(link, { fetchImpl: respond(page) });
  assert.deepEqual([playlist.name, playlist.total, playlist.tracks.length], ["Late Window", 80, 2]);
  assert.deepEqual(playlist.tracks[0], { id: "11", title: "Pink Moon", artist: "Nick Drake", artwork: "https://is1-ssl.mzstatic.com/image/thumb/11/300x300bb.jpg" });
  await assert.rejects(readApplePlaylist(link, { fetchImpl: respond("<html></html>") }), { code: "playlist_unavailable" });
});

test("a listener's own Apple Music playlist has no schema block: its name, count and cover come from its own entry", async () => {
  const link = parsePlaylistLink("https://music.apple.com/us/playlist/a-song/pl.u-1abcdefg");
  const header = { title: "A Song", trackCount: 80, contentDescriptor: { kind: "playlist", identifiers: { storeAdamID: "pl.u-1abcdefg" } },
    artwork: { dictionary: { url: "https://is1-ssl.mzstatic.com/image/thumb/gen/{w}x{h}AM.PDCXS14.{f}?t=x" } } };
  const other = { ...header, title: "Another", trackCount: 3, contentDescriptor: { kind: "playlist", identifiers: { storeAdamID: "pl.other" } } };
  const intent = { contentDescriptor: header.contentDescriptor };
  const data = { data: [{ intent, data: { sections: [{ items: [other] }, { items: [header] }, { items: [lockup("11", "Pink Moon", "Nick Drake")] }] } }] };
  const page = `<html><meta property="og:title" content="A Song by A Listener on Apple Music"><script type="application/json" id="serialized-server-data">${JSON.stringify(data)}</script></html>`;
  const playlist = await readApplePlaylist(link, { fetchImpl: respond(page) });
  assert.deepEqual([playlist.name, playlist.total, playlist.cover], ["A Song", 80, "https://is1-ssl.mzstatic.com/image/thumb/gen/600x600AM.PDCXS14.jpg?t=x"]);
});

test("a NetEase playlist reads every song, in its order, when the playlist answer details only the first", async () => {
  const song = (id, name) => ({ id, name, artists: [{ name: "求导乐队" }], album: { name: "圈中乐园", picUrl: `http://p2.music.126.net/${id}.jpg` } });
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(new URL(url).pathname);
    if (url.includes("/api/v6/playlist/detail")) return new Response(JSON.stringify({ code: 200, playlist: { id: 1983017976, name: "Audiofool喜欢的音乐", privacy: 0, trackCount: 3,
      trackIds: [{ id: 11 }, { id: 12 }, { id: 13 }], tracks: [song(11, "First")] } }));
    // song/detail answers in its own order; the playlist's order is restored.
    if (url.includes("/api/song/detail")) return new Response(JSON.stringify({ code: 200, songs: [song(13, "Third"), song(12, "Second")] }));
    return new Response("{}", { status: 404 });
  };
  const { readPublicPlaylistLink } = await import("../../src/integrations/playlist-links.mjs");
  const playlist = await readPublicPlaylistLink({ url: "https://music.163.com/#/playlist?id=1983017976" }, { fetchImpl });
  assert.deepEqual([playlist.name, playlist.total, playlist.tracks.map((track) => track.title)], ["Audiofool喜欢的音乐", 3, ["First", "Second", "Third"]]);
  assert.equal(playlist.tracks[1].artwork, "https://p2.music.126.net/12.jpg");
  assert.deepEqual(asked, ["/api/v6/playlist/detail", "/api/song/detail/"]);
  // A private one says so, with a kind the window can name.
  const closed = async () => new Response(JSON.stringify({ code: 200, playlist: { id: 5, name: "Mine", privacy: 10, trackIds: [] } }));
  await assert.rejects(readPublicPlaylistLink({ url: "https://music.163.com/#/playlist?id=5" }, { fetchImpl: closed }), { code: "playlist_unavailable" });
  // A service that answers with an error status is an unavailable playlist, not a bad link, though its words mention the link.
  const failing = async () => new Response("{}", { status: 500 });
  await assert.rejects(readPublicPlaylistLink({ url: "https://music.163.com/#/playlist?id=5" }, { fetchImpl: failing }), { code: "playlist_unavailable" });
  // A song link is a link the library can't read.
  await assert.rejects(readPublicPlaylistLink({ url: "https://music.163.com/#/song?id=5" }, { fetchImpl: failing }), { code: "playlist_link_unsupported" });
});

test("a Spotify playlist imports as a copy; one the listener made shapes their taste unless they say no", async () => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const tasted = [];
  const application = new MoondogApplication({ libraryStore, playlistTaste: async (found) => { tasted.push(found.id); return { state: "ready" }; } });
  const playlists = {
    mine: { name: "Night drive", owned: true, tracks_total: 2, tracks: [
      { type: "track", uri: "spotify:track:a", name: "Pink Moon", artists: ["Nick Drake"], isrc: "GBAAA0000001", image: "https://i.scdn.co/image/ab67616d0000b273aaaa" },
      { type: "track", uri: "spotify:track:b", name: "Road", artists: ["Nick Drake"] }] },
    theirs: { name: "Today's Top Hits", owned: false, tracks_total: 50, tracks: [{ type: "track", uri: "spotify:track:c", name: "Hit", artists: ["Star"] }] },
  };
  application.spotifyReady = () => true;
  application.requireSpotifyService = () => ({ readPlaylist: async ({ playlistId }) => playlists[playlistId === "MINE00000000" ? "mine" : "theirs"] });

  const preview = await application.previewPlaylistLink({ link: "https://open.spotify.com/playlist/MINE00000000" });
  assert.deepEqual([preview.name, preview.read, preview.owned, preview.sample[0]], ["Night drive", 2, true, "Pink Moon - Nick Drake"]);
  const mine = await application.importPlaylistLink({ token: preview.token });
  assert.deepEqual([mine.added, mine.taste], [2, "added"]);
  const kept = libraryStore.playlist(mine.playlist.id);
  assert.deepEqual([kept.origin, kept.source.url, kept.entries[0].refs.spotify_uri, kept.entries[0].isrc], ["spotify", "https://open.spotify.com/playlist/MINE00000000", "spotify:track:a", "GBAAA0000001"]);
  // Each song keeps its album cover, so the playlist and its rows show it as an Apple Music import does.
  assert.equal(kept.entries[0].refs.artwork_url, "https://i.scdn.co/image/ab67616d0000b273aaaa");
  assert.deepEqual(libraryStore.view().playlists.find((playlist) => playlist.id === mine.playlist.id).cover, { artwork_url: "https://i.scdn.co/image/ab67616d0000b273aaaa" });
  // A preview imports once.
  await assert.rejects(application.importPlaylistLink({ token: preview.token }), { code: "playlist_preview_gone" });

  // Someone else's playlist is kept but shapes nothing, unless the listener says so.
  const theirs = await application.importPlaylistFromLink({ link: "https://open.spotify.com/playlist/THEIRS000000" });
  assert.deepEqual([theirs.taste, theirs.total, theirs.owned], ["not_added", 50, false]);
  const asked = await application.importPlaylistFromLink({ link: "https://open.spotify.com/playlist/THEIRS000000", taste: true });
  assert.equal(asked.taste, "added");
  assert.deepEqual(tasted, ["MINE00000000", "THEIRS000000"]);

  // Without Spotify connected, a Spotify link says so.
  application.spotifyReady = () => false;
  await assert.rejects(application.previewPlaylistLink({ link: "spotify:playlist:MINE00000000" }), { code: "spotify_not_ready" });
  application.close();
});

test("refresh changes the selected copy once, after confirmation, using the read the listener previewed", async (t) => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const tasted = [];
  const app = new MoondogApplication({ libraryStore, playlistTaste: async (found) => { tasted.push(found.id); } });
  t.after(() => app.close());
  const song = (id) => ({ uri: `spotify:track:${id}`, name: id, artists: ["The Fixtures"] });
  let remote = { name: "Source", tracks_total: 2, owned: true, tracks: ["A", "B"].map(song) };
  let reads = 0;
  app.spotifyReady = () => true;
  app.requireSpotifyService = () => ({ readPlaylist: async () => { reads++; return remote; } });
  const link = "spotify:playlist:FIXTURE00000";
  const original = await app.previewPlaylistLink({ link });
  assert.throws(() => app.refreshPlaylistLink({ token: original.token }), { code: "playlist_preview_gone" });
  const first = await app.importPlaylistLink({ token: original.token, name: "My copy" });
  const other = await app.importPlaylistFromLink({ link, taste: false });
  const playlistId = first.playlist.id;
  const names = (id = playlistId) => libraryStore.playlist(id).entries.map((row) => row.title);
  remote.tracks = ["B", "C"].map(song);
  const preview = await app.previewPlaylistRefresh({ playlistId });
  assert.deepEqual([preview.playlist, preview.added, preview.removed, preview.partial], [{ id: playlistId, name: "My copy" }, 1, 1, false]);
  assert.deepEqual(names(), ["A", "B"]);
  await assert.rejects(app.importPlaylistLink({ token: preview.token }), { code: "playlist_preview_gone" });
  remote.tracks = ["D"].map(song);
  const applied = app.refreshPlaylistLink({ token: preview.token });
  assert.deepEqual([applied.playlist, applied.added, applied.removed, reads], [preview.playlist, 1, 1, 3]);
  assert.deepEqual(names(), ["B", "C"]);
  assert.deepEqual(names(other.playlist.id), ["A", "B"]);
  assert.throws(() => app.refreshPlaylistLink({ token: preview.token }), { code: "playlist_preview_gone" });

  remote.tracks_total = null;
  const partial = await app.previewPlaylistRefresh({ playlistId });
  assert.deepEqual([partial.partial, partial.total, partial.added, partial.removed], [true, null, 1, 0]);
  app.refreshPlaylistLink({ token: partial.token });
  assert.deepEqual(names(), ["B", "C", "D"]);
  remote = { ...remote, tracks: [], tracks_total: null };
  const unknown = await app.previewPlaylistRefresh({ playlistId });
  assert.deepEqual([unknown.changed, unknown.partial, unknown.removed], [false, true, 0]);
  remote.tracks_total = 0;
  const empty = await app.previewPlaylistRefresh({ playlistId });
  assert.deepEqual([empty.changed, empty.partial, empty.removed], [true, false, 3]);
  app.refreshPlaylistLink({ token: empty.token });
  assert.deepEqual(names(), []);
  assert.deepEqual(tasted, ["FIXTURE00000"]);
});

test("refresh requires an imported local copy and a current preview", async (t) => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const app = new MoondogApplication({ libraryStore });
  t.after(() => app.close());
  await assert.rejects(app.previewPlaylistRefresh({ playlistId: libraryStore.savePlaylist({ name: "Unlinked" }).id }), { code: "playlist_not_linked" });
  const { id } = libraryStore.savePlaylist({ name: "Linked", origin: "spotify",
    source: { provider: "spotify", id: "FIXTURE00000", url: "https://open.spotify.com/playlist/FIXTURE00000" } });
  app.spotifyReady = () => true;
  app.requireSpotifyService = () => ({ readPlaylist: async () => ({ tracks_total: 0, tracks: [] }) });
  const preview = await app.previewPlaylistRefresh({ playlistId: id });
  libraryStore.addEntries(id, [{ kind: "song", title: "Local edit", artist_credit: "The Fixtures" }]);
  assert.throws(() => app.refreshPlaylistLink({ token: preview.token }), { code: "playlist_refresh_stale" });
  app.spotifyReady = () => false;
  await assert.rejects(app.previewPlaylistRefresh({ playlistId: id }), { code: "spotify_not_ready" });
  assert.equal(libraryStore.playlist(id).entries[0].title, "Local edit");
});

test("public playlist readers distinguish a reported empty playlist from missing counts", async () => {
  const apple = parsePlaylistLink("https://music.apple.com/us/playlist/pl.u-1abcdefg");
  assert.equal((await readApplePlaylist(apple, { fetchImpl: respond(applePage([])) })).total, 0);
  const redirected = async () => Object.defineProperty(new Response(applePage([])), "url", { value: "https://music.apple.com/us/playlist/pl.u-different" });
  await assert.rejects(readApplePlaylist(apple, { fetchImpl: redirected }), { code: "playlist_unavailable" });
  await assert.rejects(readApplePlaylist(apple, { fetchImpl: respond(applePage([], { total: "" })) }), { code: "playlist_unavailable" });
  const { readPublicPlaylistLink } = await import("../../src/integrations/playlist-links.mjs");
  for (const [count, expected] of [[null, null], [0, 0]]) {
    const fetchImpl = async () => Response.json({ code: 200, playlist: { id: 71, trackCount: count, tracks: [], trackIds: [] } });
    const result = await readPublicPlaylistLink({ url: "https://music.163.com/#/playlist?id=71" }, { fetchImpl });
    assert.equal(result.total, expected);
  }
});

test("a Spotify playlist modified between page reads cannot authorize a complete refresh", async () => {
  let reads = 0;
  const client = {
    getPlaylist: async () => ({ name: "Changed", tracks_total: 2, snapshot_id: String(++reads) }),
    getPlaylistItems: async ({ offset }) => ({ items: [{ item: { type: "track", uri: `spotify:track:x${offset}`, name: "Track", artists: ["Artist"] } }], has_more: offset === 0 }),
    getAccount: async () => ({}),
  };
  const result = await createSpotifyService({ client }).readPlaylist({ playlistId: "FIXTURE00000" });
  assert.deepEqual([result.tracks.length, result.complete, reads], [2, false, 2]);
});
