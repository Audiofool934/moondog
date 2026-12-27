import assert from "node:assert/strict";
import test from "node:test";

import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";

import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { createAppleMusicCatalog, createAppleMusicCatalogClient } from "../../src/integrations/apple-music/catalog.mjs";
import { createNeteasePlayer } from "../../src/integrations/netease/ncm-cli-player.mjs";
import { openEphemeralListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";
import { parseNextSongs } from "../../src/runtime/pi/next-songs.mjs";

test("the host's picks are read from the first JSON array in the reply, each once", () => {
  assert.deepEqual(parseNextSongs("Here you go:\n```json\n[{\"title\": \"稻香\", \"artist\": \"Jay\"}, {\"title\": \"稻香\", \"artist\": \"Jay\"}, {\"title\": \"\", \"artist\": \"X\"}]\n```"),
    [{ title: "稻香", artist: "Jay" }]);
  assert.deepEqual(parseNextSongs("no list here"), []);
  assert.deepEqual(parseNextSongs("[not json]"), []);
});

// A stand-in ncm-cli that is signed in, finds one playable 稻香, and plays at once.
function netease() {
  const records = [{ id: "1D71F87C34BD42F6F13574EB6AFA8516", originalId: 3441643322, name: "稻香", artists: [{ name: "Jay" }], album: { name: "稻香" },
    duration: 198_000, coverImgUrl: "https://p1.music.126.net/cover.jpg", visible: true }];
  const run = async (args) => {
    if (args[0] === "login") return { success: true };
    if (args[0] === "search") return { code: 200, data: { records: args[3].includes("稻香") ? records : [] } };
    if (args[0] === "state") return { success: true, state: { status: "playing", title: "稻香 - Jay", position: 2, duration: 198 } };
    return { success: true };
  };
  return createNeteasePlayer({ run, wait: async () => {} });
}

test("when Up next runs low on NetEase, the host's picks found there are offered, and one queues with a click", async () => {
  const player = netease();
  await player.check();
  await player.play({ items: [{ title: "稻香", artist: "Jay" }] });
  const app = new MoondogApplication({ importsRoot: "/private/moondog-synthetic-missing-source", neteasePlayer: player, playbackService: "netease" });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  faux.setResponses([(context) => {
    const asked = JSON.stringify(context.messages);
    assert.match(asked, /<playing>晴天 - 周杰伦<\/playing>/u);
    assert.match(asked, /<offered_before>\\n七里香 - 周杰伦/u);
    return fauxAssistantMessage([fauxText('[{"title": "晴天", "artist": "周杰伦"}, {"title": "Nowhere Song", "artist": "Nobody"}, {"title": "稻香", "artist": "Jay"}]')]);
  }]);

  const picks = await runtime.proposeNextSongs({ playing: { title: "晴天", artists: ["周杰伦"] }, next: [], offered: [{ title: "七里香", artists: ["周杰伦"] }], where: "netease" });
  assert.deepEqual(picks.map(({ title, artists, album, image }) => ({ title, artists, album, image })), [{ title: "稻香", artists: ["Jay"], album: "稻香", image: "https://p1.music.126.net/cover.jpg" }],
    "the song playing and a song NetEase doesn't have are left out");

  assert.deepEqual(await app.queueUpNextProposal(picks[0].ref), { state: "queued" });
  assert.deepEqual((await player.nowPlaying()).next.map((song) => song.title), ["稻香"]);
  assert.deepEqual(await app.queueUpNextProposal(picks[0].ref), { state: "gone" }, "a pick queues once");

  assert.deepEqual(await runtime.proposeNextSongs({ playing: { title: "晴天", artists: ["周杰伦"] }, where: "spotify" }), [], "only the chosen service is asked for");
});

test("Up next takes only completed listening directions from this conversation until cleared or expired", async t => {
  let now = Date.now();
  const app = new MoondogApplication({ playbackService: "apple_music", now: () => now,
    musicCatalog: {}, musicPreviewPlayer: { enqueue() {} } });
  t.after(() => app.close());
  const ask = async () => {
    let context;
    await app.upNextProposals({ where: "moondog", playing: { title: "Morning" } },
      { choose: async value => { context = value; return []; } });
    return context.directions;
  };
  const react = (text, patch, status = "completed") => {
    app.beginConversationEntry(text);
    app.changeListeningMoment({ source_text: text, ...patch });
    app.finishConversationEntry({ status, text: "OK" });
  };
  const before = { situation: "tonight", likes: ["keep that bass"], avoids: ["too busy"] };
  assert.equal(await ask(), undefined);
  assert.equal(app.memorySession, null, "opening Up next alone does not start a conversation");
  react("For tonight, keep that bass but this is too busy.", before);
  react("try brass", { likes: ["brass"] }, "aborted");
  assert.deepEqual(await ask(), before);
  const session = app.memorySession.session_id;
  app.startNewSession();
  assert.equal(await ask(), undefined);
  app.resumeSession(session);
  assert.deepEqual(await ask(), before);
  react("start over", { situation: null, likes: [], avoids: [] });
  assert.equal(await ask(), undefined);
  react("keep that bass", { likes: ["keep that bass"] });
  now += 3 * 60 * 60 * 1000;
  assert.equal(await ask(), undefined);
});

test("Up next skips previous offers even when the catalog gives a different spelling", async t => {
  const app = new MoondogApplication({ playbackService: "apple_music", musicPreviewPlayer: { enqueue() {} },
    musicCatalog: { findPreview: async ({ artist }) => ({ state: "resolved", track: { title: "Last Light", artist_credit: artist } }) } });
  t.after(() => app.close());
  const picks = await app.upNextProposals({ where: "moondog", playing: { title: "Morning" },
    offered: [{ title: "LAST LIGHT", artists: ["Ferry Band"] }] },
  { choose: async () => [{ title: "The Last Light", artist: "Ferry Band" }] });
  assert.deepEqual(picks, []);
});

test("Apple checks only the open Up next slots in parallel and offers playable matches in host order", async t => {
  const searches = [], pending = new Map();
  const controller = new AbortController();
  const app = new MoondogApplication({ playbackService: "apple_music", musicPreviewPlayer: { enqueue() {} },
    musicCatalog: { findPreview({ title }, { signal }) {
      searches.push([title, signal]);
      const request = Promise.withResolvers();
      pending.set(title, request);
      return request.promise;
    } } });
  t.after(() => app.close());
  const offer = app.upNextProposals({ where: "moondog", playing: { title: "First" } }, {
    signal: controller.signal,
    choose: async () => ["First", "A", "B", "C", "D", "E"].map(title => ({ title, artist: "Dawn" })),
  });
  const resolve = title => pending.get(title).resolve({ state: "resolved", track: { title, artist_credit: "Dawn" } });
  await new Promise(setImmediate);
  assert.deepEqual(searches.map(([title]) => title), ["A", "B", "C"]);
  resolve("C");
  pending.get("B").reject(new Error("Unavailable"));
  resolve("A");
  await new Promise(setImmediate);
  assert.deepEqual(searches.map(([title]) => title), ["A", "B", "C", "D"]);
  assert.ok(searches.every(([, signal]) => signal === controller.signal));
  resolve("D");
  assert.deepEqual((await offer).map(song => song.title), ["A", "C", "D"]);
  assert.equal(searches.length, 4);
});

test("cancelled Up next work neither starts inference nor looks for replacements", async t => {
  const controller = new AbortController();
  let choices = 0, searches = 0;
  const app = new MoondogApplication({ playbackService: "apple_music", musicPreviewPlayer: { enqueue() {} },
    musicCatalog: { async findPreview() {
      searches++;
      await Promise.resolve();
      controller.abort();
      return { state: "not_found" };
    } } });
  t.after(() => app.close());
  const offer = () => app.upNextProposals({ where: "moondog", playing: { title: "First" } }, {
    signal: controller.signal,
    choose: async () => { choices++; return ["A", "B", "C", "D"].map(title => ({ title, artist: "Dawn" })); },
  });
  await assert.rejects(offer(), { name: "AbortError" });
  await assert.rejects(offer(), { name: "AbortError" });
  assert.deepEqual([choices, searches], [1, 3]);
});

test("an offered recording respects a new Avoid and a change of player before the listener clicks", async t => {
  const sent = [];
  const app = new MoondogApplication({ playbackService: "apple_music",
    musicCatalog: { findPreview: async ({ title, artist }) => ({ state: "resolved", track: { title, artist_credit: artist } }) },
    musicPreviewPlayer: { enqueue: track => { sent.push(track.title); return true; } } });
  t.after(() => app.close());
  let allowed = true;
  app.avoidAllows = () => allowed;
  const [first, second] = await app.upNextProposals({ where: "moondog", playing: { title: "River" } },
    { choose: async () => [{ title: "Old Light", artist: "Ferry Band" }, { title: "Low Hill", artist: "Ferry Band" }] });
  allowed = false;
  assert.deepEqual(await app.queueUpNextProposal(first.ref), { state: "avoided" });
  allowed = true;
  await app.selectPlaybackService("spotify", { strict: false });
  assert.deepEqual(await app.queueUpNextProposal(second.ref), { state: "not_playing" });
  assert.deepEqual(sent, []);
});

test("Apple Up next honors an avoided guest in the catalog credit both before an offer and when adding it", async t => {
  const lead = "Mara Vale", guest = "Aster North";
  const songs = [
    { title: "North Ledge", credit: `${lead} & ${guest}`, id: 7101 },
    { title: "Third Light", credit: `${lead} feat. Island Choir, ${guest}`, id: 7102 },
    { title: "Quiet Porch", credit: lead, id: 7103 },
  ];
  const client = createAppleMusicCatalogClient({ fetchImpl: async url => {
    const query = new URL(url).searchParams.get("term");
    const results = songs.filter(song => query?.includes(song.title)).map(song => ({ wrapperType: "track", kind: "song",
      trackId: song.id, trackName: song.title, artistName: song.credit, collectionName: "Night Papers",
      previewUrl: "https://audio-ssl.itunes.apple.com/fictional.m4a" }));
    return Response.json({ results });
  } });
  const store = await openEphemeralListeningHistoryStore();
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const domainServices = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId: "6842ab72-29da-4e12-9947-409bae7e6f53" });
  const queued = [];
  const app = new MoondogApplication({ domainServices, libraryStore, musicCatalog: createAppleMusicCatalog({ client }),
    importsRoot: "/moondog-fictional-missing-source", playbackService: "apple_music",
    musicPreviewPlayer: { enqueue(track) { queued.push(track.title); return true; } } });
  t.after(() => { app.close(); store.close(); });
  const entries = songs.map(song => ({ title: song.title, artist: lead }));
  const { id } = libraryStore.savePlaylist({ name: "Field Notes", entries });
  const rows = libraryStore.playlist(id).entries;
  const libraryAdd = index => app.queueLibraryEntry({ where: "moondog", playlistId: id, entryId: rows[index].id });
  const offer = () => app.upNextProposals({ where: "moondog", playing: { title: "A Slower Dawn" } }, { choose: async () => entries });
  const history = () => domainServices.moondogSuggestionHistory(songs.map(song =>
    ({ providerTrackId: `apple_music:${song.id}`, title: song.title, artists: [lead] }))).map(row => row?.times ?? 0);

  const [previous] = await offer();
  assert.deepEqual(previous.artists, [songs[0].credit]);
  app.recordTasteChoice({ entityType: "artist", label: guest, stance: "avoid" });
  assert.deepEqual(await libraryAdd(0), { state: "avoided" });
  assert.deepEqual(await libraryAdd(2), { state: "queued" });
  assert.deepEqual(await app.queueUpNextProposal(previous.ref), { state: "avoided" });
  const fresh = await offer();
  assert.deepEqual(fresh.map(song => song.title), ["Quiet Porch"]);
  assert.deepEqual(history(), [0, 0, 0]);
  assert.deepEqual(await app.queueUpNextProposal(fresh[0].ref), { state: "queued" });
  assert.deepEqual(queued, ["Quiet Porch", "Quiet Porch"]);
  assert.deepEqual(history(), [0, 0, 1]);
});

test("while a file plays, Up next offers the listener's own songs on any service, and adds them as files", async t => {
  const id = "12345678-1234-4234-8234-123456789abc";
  const own = { title: "Last Tram", artist_credit: "Mara Vale", album: "Night Lines", refs: { local_id: id, artwork_url: `moondog-media://local/cover/${"a".repeat(40)}.jpg` } };
  const added = [];
  const app = new MoondogApplication({ playbackService: "spotify", musicPreviewPlayer: { enqueue: async (track) => { added.push(track); return true; } },
    localMusic: { some: () => [{ title: "Last Tram", artist: "Mara Vale" }], find: ({ title }) => (title === own.title ? own : null), has: () => true,
      track: async () => ({ id, file: "/fictional/tram.flac", part: null, duration_ms: 5000, album: null, artwork_url: null }) } });
  t.after(() => app.close());
  let asked;
  const picks = await app.upNextProposals({ where: "moondog", playing: { title: "Pier", artists: ["Mara Vale"] } },
    { choose: async context => { asked = context; return [{ title: "Not Here", artist: "Jon Oak" }, { title: "Last Tram", artist: "Mara Vale" }]; } });
  assert.deepEqual([asked.own.length, asked.ownOnly], [1, true]);
  assert.deepEqual(picks.map(({ title, artists, album, image }) => [title, artists, album, image]), [["Last Tram", ["Mara Vale"], "Night Lines", own.refs.artwork_url]]);
  assert.deepEqual(await app.queueUpNextProposal(picks[0].ref), { state: "queued" });
  assert.deepEqual([added[0].local, added[0].file, added[0].id], [true, "/fictional/tram.flac", id]);
});
