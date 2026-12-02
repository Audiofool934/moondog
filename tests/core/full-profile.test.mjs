import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import * as plist from "plist";
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";

import { createAppleProjectionDomainServices } from "../../src/core/apple-projection-domain-services.mjs";
import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { openEphemeralListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { commitSpotifyQuickImport, prepareHistoryImport, prepareSpotifyQuickImport } from "../../src/profile/history-import.mjs";
import { listenerProfileDossier } from "../../src/profile/listener-profile-build.mjs";
import { projectSpotifyExtendedStreamingHistory } from "../../src/integrations/spotify/extended-streaming-history.mjs";
import { projectSpotifyAccountDataHistory } from "../../src/integrations/spotify/account-data-history.mjs";
import { mergeSpotifyAccountProfile, projectSpotifyAccountDataProfile } from "../../src/integrations/spotify/account-data-profile.mjs";
import { normalizeAppleMusicLibrary, parseAppleMusicLibraryBuffer, writeAppleMusicImportBatch,
  rebuildAppleMusicSqliteProjection, openAppleMusicSqliteProjection } from "../../src/importers/apple-music-library/index.mjs";

const subjectId = "11111111-1111-4111-8111-111111111111";

async function appleServices(t, listeningHistoryStore = null, { tailInterest = false, titleMatchesAlias = false } = {}) {
  const parsed = parseAppleMusicLibraryBuffer(await readFile(new URL("../fixtures/apple-music-library/minimal.xml", import.meta.url)));
  parsed.root.Tracks = Object.fromEntries(Array.from({ length: 140 }, (_, index) => [String(index + 1), {
    "Track ID": index + 1, "Persistent ID": (index + 1).toString(16).padStart(16, "0"),
    Name: `Fixture song ${index}`, Artist: index < 60 ? "Small selection" : "Broad preference",
    Album: "Fixture album", Genre: index === 139 ? "" : index < 60 ? "Small genre" : "Broad genre",
    ...(tailInterest && index === 60 ? { Artist: "Quiet curator", Genre: "Chamber music" } : {}),
    ...(titleMatchesAlias && index === 101 ? { Name: "Fixture song 102 - Broad preference" } : {}),
    Loved: true, "Play Count": index + 1,
    ...(index < 60 ? { Favorited: true } : {}),
  }]));
  const root = await mkdtemp(path.join(tmpdir(), "moondog-full-profile-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const importsRoot = path.join(root, "imports");
  const databasePath = path.join(root, "projection.sqlite");
  const rebuilt = parseAppleMusicLibraryBuffer(Buffer.from(plist.build(parsed.root)));
  await writeAppleMusicImportBatch(await normalizeAppleMusicLibrary(rebuilt, { subjectId }), { outputRoot: importsRoot, boundaryRoot: root });
  await rebuildAppleMusicSqliteProjection({ importsRoot, databasePath, boundaryRoot: root });
  const projection = await openAppleMusicSqliteProjection({ databasePath, subjectId });
  const services = createAppleProjectionDomainServices({ projection, subjectId, listeningHistoryStore });
  t.after(() => services.close());
  return services;
}

test("Apple artist and genre facets use preferences beyond the first fifty tracks", async (t) => {
  const store = await openEphemeralListeningHistoryStore();
  t.after(() => store.close());
  const services = await appleServices(t, store);
  const profile = await services.getProfileSummary({ maxItems: 1 });
  assert.equal(profile.coverage.tracks_observed, 140);
  assert.equal(profile.artist_facets[0].name, "Broad preference");
  assert.equal(profile.genre_facets[0].name, "Broad genre");
  const explanation = await services.explainProfileEvidence({ evidenceId: profile.artist_facets[0].evidence_id });
  assert.match(explanation.basis_summary, /80 tracks with positive provider preferences among 80 library tracks/u);
  const page = await services.exploreProfile({ section: "apple_tracks", query: "Fixture song 139" });
  assert.equal(page.matched, 1);
  assert.equal(page.items[0].label, "Fixture song 139");
  store.recordListenerCorrection({ subjectId, entityType: "artist", label: "Broad preference", stance: "avoid",
    occurredAt: "2026-09-01T00:00:00Z" });
  for (let index = 0; index < 60; index++) store.recordListenerCorrection({ subjectId, entityType: "artist",
    label: `Other artist ${index}`, stance: "avoid", occurredAt: "2026-09-02T00:00:00Z" });
  assert.equal((await services.getProfileSummary({ maxItems: 1 })).artist_facets[0].name, "Small selection");
  const avoided = await services.exploreProfile({ section: "apple_artists", query: "Broad preference" });
  assert.equal(avoided.items[0].library_tracks, 80);
  assert.equal(avoided.items[0].preferred_tracks, 0);
});

test("Apple exploration honors and retracts legacy track Avoids beyond the first page", async (t) => {
  const store = await openEphemeralListeningHistoryStore();
  t.after(() => store.close());
  const services = await appleServices(t, store, { titleMatchesAlias: true });
  const correction = store.recordListenerCorrection({
    subjectId, entityType: "track", label: "Fixture song 100 - Broad preference",
    artistCredit: "Broad preference", stance: "avoid", occurredAt: "2026-09-01T00:00:00Z",
  });
  for (let index = 0; index < 60; index++) {
    store.recordListenerCorrection({ subjectId, entityType: "artist", label: `Other artist ${index}`,
      stance: "avoid", occurredAt: "2026-09-02T00:00:00Z" });
  }

  const track = await services.exploreProfile({ section: "apple_tracks", query: "Fixture song 100" });
  assert.equal(track.items[0].preference_strength, 0);
  assert.equal(track.items[0].loved, 1, "the source preference remains inspectable");
  const query = "Fixture song 100 by Broad preference";
  assert.equal((await services.exploreProfile({ section: "apple_tracks", query })).matched, 0);
  const namedChoice = await services.exploreProfile({ section: "listener_avoids", query });
  assert.equal(namedChoice.matched, 1);
  assert.equal(namedChoice.items[0].correction_id, correction.correction_id);
  const literalTitle = "Fixture song 102 - Broad preference";
  store.recordListenerCorrection({ subjectId, entityType: "track", label: literalTitle,
    artistCredit: "Broad preference", stance: "like", occurredAt: "2026-09-03T00:00:00Z" });
  const likes = query => services.exploreProfile({ section: "listener_preferences", query });
  assert.equal((await likes("Fixture song 102 by Broad preference")).matched, 0);
  assert.equal((await likes(`${literalTitle} by Broad preference`)).items[0].label, literalTitle);
  const profile = await services.getProfileSummary({ maxItems: 1 });
  assert.equal(profile.artist_facets[0].preferred_tracks, 79);
  assert.equal(profile.genre_facets[0].preferred_tracks, 78);
  const explanation = await services.explainProfileEvidence({ evidenceId: profile.artist_facets[0].evidence_id });
  assert.match(explanation.basis_summary, /79 tracks with positive provider preferences among 80 library tracks/u);

  store.retractListenerCorrection({ subjectId, correctionId: correction.correction_id });
  assert.equal((await services.getProfileSummary({ maxItems: 1 })).artist_facets[0].preferred_tracks, 80);
  assert.ok((await services.exploreProfile({ section: "apple_tracks", query: "Fixture song 100" })).items[0].preference_strength > 0);
});

test("named listener choices match the full track and artist beyond the compact list", async t => {
  const store = await openEphemeralListeningHistoryStore();
  const services = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId });
  t.after(() => services.close());
  const title = "Drift by Night";
  const avoid = "listener_avoids";
  const like = "listener_preferences";
  for (const [label, artistCredit, stance, day] of [
    [title, "Línen Harbor", "avoid", "04"], [title, "Linen Harbor Tribute", "avoid", "03"],
    [title, "Salt Glade", "like", "02"], ["Quay Sélo", null, "avoid", "01"], ["海ガ", null, "like", "01"],
  ]) {
    store.recordListenerCorrection({ subjectId, label, entityType: artistCredit ? "track" : "artist",
      artistCredit, stance, occurredAt: `2021-01-${day}T00:00:00.000Z` });
  }
  for (let i = 0; i < 32; i++) {
    store.recordListenerCorrection({ subjectId, entityType: "artist", label: `Newer choice ${i}`,
      stance: "avoid", occurredAt: "2025-01-01T00:00:00.000Z" });
  }
  const search = (section, query, offset = 0) => services.exploreProfile({ section, query, offset, limit: 1 });
  const selected = await search(avoid, " DRIFT by Night  by  Linen Harbor ");
  assert.equal(selected.matched, 1);
  assert.equal(selected.items[0].artist_credit, "Línen Harbor");
  assert.ok(selected.items[0].evidence_id);
  assert.equal((await search(avoid, "Drift by Night - Linen Harbor")).items[0].evidence_id, selected.items[0].evidence_id);
  assert.equal((await search(like, "Drift by Night by Salt Glade")).items[0].stance, "like");
  assert.equal((await search(avoid, "Drift by Night by Salt Glade")).matched, 0);
  assert.equal((await search(avoid, "Quay Selo")).items[0].label, "Quay Sélo");
  assert.equal((await search(like, "海カ")).matched, 0);
  const first = await search(avoid, title);
  assert.deepEqual([first.total, first.matched, first.next_offset, first.items[0].artist_credit], [35, 2, 1, "Línen Harbor"]);
  const second = await search(avoid, title, first.next_offset);
  assert.deepEqual([second.next_offset, second.items[0].artist_credit], [null, "Linen Harbor Tribute"]);
});

test("full profile exploration reaches every retained history track beyond summary limits", async (t) => {
  const store = await openEphemeralListeningHistoryStore();
  const services = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId });
  t.after(() => services.close());
  const records = Array.from({ length: 141 }, (_, index) => ({
    ts: new Date(Date.UTC(2026, 7, 1, 0, index)).toISOString(), ms_played: 180_000,
    master_metadata_track_name: `Fixture ${String(index).padStart(3, "0")}`,
    master_metadata_album_artist_name: "Fixture artist", master_metadata_album_album_name: "Fixture album",
    spotify_track_uri: `spotify:track:${String(index).padStart(22, "0")}`,
    incognito_mode: index === 140, skipped: false, shuffle: false, offline: false,
  }));
  const bundle = projectSpotifyExtendedStreamingHistory({ subjectId, records, capturedAt: "2026-09-01T00:00:00Z",
    archiveSha256: "a".repeat(64), archiveSizeBytes: 1000, memberNames: ["Streaming_History_Audio_2026.json"] });
  store.ingestImport(bundle);
  store.ingestImport(bundle);
  const summary = await services.getProfileSummary({ maxItems: 6 });
  assert.equal(summary.listening_behavior.repeat_tracks.length, 6);
  const seen = new Set();
  let offset = 0;
  do {
    const page = await services.exploreProfile({ section: "history_tracks", offset, limit: 17 });
    assert.equal(page.total, 140);
    for (const row of page.items) seen.add(row.label);
    offset = page.next_offset;
  } while (offset !== null);
  assert.equal(seen.size, 140);
  const tail = await services.exploreProfile({ section: "history_tracks", query: "Fixture 139" });
  assert.equal(tail.items[0].label, "Fixture 139");
  const explanation = await services.explainProfileEvidence({ evidenceId: tail.items[0].evidence_id });
  assert.ok(explanation);
  const overview = await services.exploreProfile({});
  assert.equal(overview.coverage.effective_listening_events, 141);
  assert.equal(overview.coverage.profiled_listening_events, 140);
  assert.equal(overview.coverage.stored_listening_events, 141);
  assert.equal(overview.context.incognito_events_excluded, 1);
  assert.equal(overview.context.recent_window_days, 90);
  await assert.rejects(services.exploreProfile({ subjectId }), /arguments/u);
  await assert.rejects(services.exploreProfile({ limit: 21 }), /selection/u);
});

test("Pi agent can inspect complete library coverage, a tail result, and its aggregate basis", async (t) => {
  const services = await appleServices(t);
  const application = new MoondogApplication({ domainServices: services, importsRoot: "/private/fixture-no-imports" });
  t.after(() => application.close());
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const results = (context, name) => context.messages.filter((message) => message.role === "toolResult" && message.toolName === name)
    .map((message) => JSON.parse(message.content[0].text));
  faux.setResponses([
    fauxAssistantMessage([
      fauxToolCall("moondog_profile_explore", {}),
      fauxToolCall("moondog_profile_explore", { section: "apple_tracks", query: "Fixture song 139" }),
      fauxToolCall("moondog_profile_explore", { section: "apple_artists", limit: 1 }),
    ], { stopReason: "toolUse" }),
    (context) => {
      const [overview, tail, artist] = results(context, "moondog_profile_explore");
      assert.equal(overview.coverage.apple_library_tracks, 140);
      assert.equal(tail.items[0].label, "Fixture song 139");
      assert.equal(artist.items[0].preferred_tracks, 80);
      assert.equal(artist.total, 2);
      assert.equal(artist.next_offset, 1);
      assert.doesNotMatch(JSON.stringify([overview, tail, artist]), /PRIVATE_COMMENT|PRIVATE_GROUPING|subject_id|external_id|file:\/\//u);
      return fauxAssistantMessage([fauxToolCall("moondog_profile_explain", { evidence_id: artist.items[0].evidence_id })], { stopReason: "toolUse" });
    },
    (context) => {
      const [explanation] = results(context, "moondog_profile_explain");
      assert.match(explanation.basis_summary, /80 tracks/u);
      return fauxAssistantMessage([fauxText("The full library supports the broader preference.")]);
    },
  ]);
  const result = await runtime.prompt("Build my music profile from all my data.");
  assert.equal(result.text, "The full library supports the broader preference.");
});

test("fresh playlist imports keep both song credits and count distinct playlists with one name", async t => {
  const store = await openEphemeralListeningHistoryStore();
  const application = new MoondogApplication({ domainServices: createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId }),
    importsRoot: "/private/fixture-no-imports" });
  t.after(() => application.close());
  const capturedAt = "2026-09-01T00:00:00.000Z";
  for (const [id, artist, songId] of [[48001, "Mira Vale", 71001], [48002, "Lena Kestrel", 71002]]) {
    const tracks = [{ id: songId, name: "Night Ferry", artists: [{ name: artist }] },
      { id: 71003, name: "Copper Wake", artists: [{ name: "Iona Reed" }] }];
    const imported = await prepareHistoryImport({ subjectId, capturedAt, filePath: `https://music.163.com/playlist?id=${id}`,
      fetchImpl: async () => Response.json({ code: 200, playlist: { id, name: "Public Mix", tracks,
        trackIds: tracks.map(track => ({ id: track.id })), trackCount: tracks.length } }) });
    assert.equal(imported.preview.kind, "collection");
    store.ingestImport(imported.bundle);
  }
  const dossier = listenerProfileDossier(application.getProfileBuildContext().input);
  assert.deepEqual([dossier.coverage.collection_tracks, dossier.coverage.playlist_memberships,
    dossier.coverage.effective_listening_events, dossier.explicit_choices.length], [3, 4, 0, 0]);
  function checkAnchors(rows) {
    assert.equal(rows[0].label, "Copper Wake");
    assert.equal(rows[0].playlist_count, 2);
    assert.deepEqual(rows[0].playlist_names, ["Public Mix"]);
    assert.deepEqual(rows.filter(row => row.label === "Night Ferry").map(row => row.artist_credit).sort(), ["Lena Kestrel", "Mira Vale"]);
    assert.ok(rows.every(row => !("last_added_at" in row)));
  }
  checkAnchors(dossier.playlist_tracks);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  faux.setResponses([fauxAssistantMessage([fauxToolCall("moondog_profile_summary", {}),
    fauxToolCall("moondog_profile_explore", { section: "playlist_tracks" })], { stopReason: "toolUse" }), context => {
    const read = name => JSON.parse(context.messages.find(message => message.role === "toolResult" && message.toolName === name).content[0].text);
    checkAnchors(read("moondog_profile_summary").curated_preferences.playlist_anchors);
    checkAnchors(read("moondog_profile_explore").items);
    return fauxAssistantMessage([fauxText("Copper Wake appears in both playlists.")]);
  }]);
  assert.equal((await runtime.prompt("What song appears in both of the playlists I imported?")).text, "Copper Wake appears in both playlists.");
});

test("Spotify playlist identities and addition dates stay comparable across exports, a live library and older rows", async t => {
  const store = await openEphemeralListeningHistoryStore();
  t.after(() => store.close());
  const capturedAt = "2026-09-01T00:00:00.000Z";
  const source = { subjectId, capturedAt, archiveSha256: "c".repeat(64), archiveSizeBytes: 4096 };
  const song = (name, id, addedDate) => ({ track: { trackName: name, artistName: "Mira Vale", albumName: "Sea",
    trackUri: `spotify:track:${String(id).padStart(22, "0")}` }, ...(addedDate ? { addedDate } : {}) });
  const sharedSong = song("Shared recording", 1, "2026-08-01");
  const playlist = items => ({ name: "Same name", lastModifiedDate: "2026-08-29", items });
  const profile = projectSpotifyAccountDataProfile({ ...source, documents: { "Playlist1.json": { playlists: [
    playlist([sharedSong, sharedSong, song("Added on modification day", 2, "2026-08-29"), song("Only the modification date", 3),
      song("Older ambiguous date", 4, "2026-08-29")]), playlist([sharedSong]),
  ] } } });
  // Published rows did not separately mark an item's addition date. Some older rows have only a playlist name.
  for (const row of profile.profile_evidence) {
    if (["Shared recording", "Older ambiguous date"].includes(row.entity.label)) delete row.attributes.playlist_added_at;
    if (row.entity.label === "Shared recording" && row.attributes.playlist_position === 2) delete row.attributes.playlist_ref_id;
  }
  const history = projectSpotifyAccountDataHistory({ ...source, records: [], memberNames: ["StreamingHistory_music_0.json"] });
  store.ingestImport(mergeSpotifyAccountProfile(history, profile));
  const later = { ...source, archiveSha256: "d".repeat(64), capturedAt: "2026-09-02T00:00:00.000Z" };
  const moved = projectSpotifyAccountDataProfile({ ...later, documents: { "Playlist1.json": { playlists: [
    playlist([]), playlist([]), playlist([sharedSong]),
  ] } } });
  store.ingestImport(mergeSpotifyAccountProfile(
    projectSpotifyAccountDataHistory({ ...later, records: [], memberNames: ["StreamingHistory_music_0.json"] }), moved));
  const quick = prepareSpotifyQuickImport({ subjectId, capturedAt, page: { provider: "spotify", items: [] }, librarySnapshot: {
    saved_tracks: [], saved_albums: [], followed_artists: [], top_tracks: {}, top_artists: {},
    playlists: [{ id: "live-playlist", name: "Same name", tracks: [
      { id: "1".padStart(22, "0"), name: "Shared recording", artists: ["Mira Vale"], position: 1 },
      { id: "5".padStart(22, "0"), name: "Added at capture", artists: ["Mira Vale"], position: 2, added_at: capturedAt },
      { id: "6".padStart(22, "0"), name: "Only the capture date", artists: ["Mira Vale"], position: 3 },
      { id: "7".padStart(22, "0"), name: "Shared in live playlists", artists: ["Mira Vale"], position: 4 },
    ] }, { id: "other-live-playlist", name: "Same name", tracks: [
      { id: "7".padStart(22, "0"), name: "Shared in live playlists", artists: ["Mira Vale"], position: 1 },
    ] }] } });
  commitSpotifyQuickImport(store, quick);
  const anchors = store.profileSummary({ subjectId }).curated_preferences.playlist_anchors;
  const row = name => anchors.find(anchor => anchor.label === name);
  assert.equal(row("Shared recording").playlist_count, 2);
  assert.equal(row("Shared in live playlists").playlist_count, 2);
  assert.deepEqual(row("Shared recording").playlist_names, ["Same name"]);
  assert.equal(row("Shared recording").last_added_at, "2026-08-01T00:00:00.000Z");
  assert.equal(row("Added on modification day").last_added_at, "2026-08-29T00:00:00.000Z");
  assert.equal(row("Added at capture").last_added_at, capturedAt);
  for (const name of ["Only the modification date", "Older ambiguous date", "Only the capture date"]) {
    assert.equal(row(name).last_added_at, undefined);
  }
});

test("Pi exploration searches playlist context and provider descriptions beyond the first page", async (t) => {
  const store = await openEphemeralListeningHistoryStore();
  t.after(() => store.close());
  const shared = { subjectId, capturedAt: "2026-09-01T00:00:00.000Z", archiveSha256: "b".repeat(64), archiveSizeBytes: 4096 };
  const history = projectSpotifyAccountDataHistory({ ...shared, records: [], memberNames: ["StreamingHistory_music_0.json"] });
  const evidence = projectSpotifyAccountDataProfile({ ...shared, documents: {
    "Playlist1.json": { playlists: Array.from({ length: 25 }, (_, index) => Array.from({ length: 4 }, (_, collection) => ({
      name: index === 24 && collection === 3 ? "Night drive" : `Fixture collection ${index}-${collection}`,
      lastModifiedDate: "2026-08-29",
      items: [{ addedDate: "2026-08-20", track: {
        trackName: `Fixture song ${String(index).padStart(2, "0")}`, artistName: "Fixture artist",
        albumName: "Fixture album", trackUri: `spotify:track:${String(index).padStart(22, "0")}`,
      } }],
    }))).flat() },
    "TasteProfile.json": { tasteProfile: { artistUris: [], musicalIdentity: "The provider describes an interest in string quartets." } },
  } });
  store.ingestImport(mergeSpotifyAccountProfile(history, evidence));
  const services = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId });
  assert.equal((await services.getProfileSummary({ maxItems: 1 })).curated_preferences.playlist_anchors[0].playlist_names.length, 3);
  const application = new MoondogApplication({ domainServices: services, importsRoot: "/private/fixture-no-imports" });
  t.after(() => application.close());
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  faux.setResponses([
    fauxAssistantMessage([
      fauxToolCall("moondog_profile_explore", { section: "playlist_tracks", query: "NIGHT drive" }),
      fauxToolCall("moondog_profile_explore", { section: "provider_evidence", query: "Night drive" }),
      fauxToolCall("moondog_profile_explore", { section: "provider_evidence", query: "quartets" }),
    ], { stopReason: "toolUse" }),
    (context) => {
      const [playlist, membership, interpretation] = context.messages
        .filter(message => message.role === "toolResult" && message.toolName === "moondog_profile_explore")
        .map(message => JSON.parse(message.content[0].text));
      assert.equal(playlist.total, 25);
      assert.equal(playlist.matched, 1);
      assert.equal(playlist.items[0].label, "Fixture song 24");
      assert.ok(playlist.items[0].playlist_names.includes("Night drive"));
      assert.equal(playlist.items[0].playlist_names.length, 3);
      assert.equal(playlist.items[0].playlist_count, 4);
      assert.equal(playlist.items[0].last_added_at, "2026-08-20T00:00:00.000Z");
      assert.equal(membership.items[0].playlist_name, "Night drive");
      assert.equal(interpretation.items[0].evidence_kind, "provider_interpretation");
      assert.match(interpretation.items[0].text, /string quartets/u);
      assert.doesNotMatch(JSON.stringify([playlist, membership, interpretation]), /spotify:track:|subject_id|playlist_ref_id/u);
      return fauxAssistantMessage([fauxText("Found the curation context and the separate provider interpretation.")]);
    },
  ]);
  const result = await runtime.prompt("Investigate my Night drive playlist and the provider's quartet description.");
  assert.match(result.text, /curation context/u);
});

test("saved Apple profile retains a curated tail interest and normalizes legacy corrections in its next version", async t => {
  const store = await openEphemeralListeningHistoryStore();
  const services = await appleServices(t, store, { tailInterest: true });
  const application = new MoondogApplication({ domainServices: services, importsRoot: "/private/fixture-no-imports" });
  t.after(() => application.close());
  const firstInput = application.getProfileBuildContext().input;
  const appleTracks = [...firstInput.evidence.values()].filter(entry => entry.section === "apple_tracks");
  assert.ok(appleTracks.findIndex(entry => entry.data.label === "Fixture song 60") >= 100);
  const runtimeFactory = async () => ({
    publicStatus: () => ({ state: "configured", provider: "faux", model: "faux-1", worker_version: "1" }),
    abort() {},
    async investigate(session) {
      if (session.phase === "check") {
        session.record({ candidate_id: session.candidate.candidate_id, verdict: "pass", issues: [] });
        return;
      }
      // The tail row is beyond the dossier's library rows; the writer reaches it through
      // catalog search. Only a later explicit choice lists it directly.
      assert.ok(!JSON.stringify({ ...session.dossier, explicit_choices: [] }).includes("Fixture song 60"));
      const entry = session.search({ section: "apple_tracks", query: "Fixture song 60" }).items[0];
      session.submit({ summary: "A smaller curated interest is preserved alongside dominant preferences.", insights: [{
        kind: "observation", statement: `Quiet curator has an imported Apple preference strength of ${entry.data.preference_strength}.`,
        scope: "Apple library snapshot, separate from dated listening history.",
        uncertainty: "Imported library choices are provider evidence, not a new assertion to Moondog.",
        supporting_refs: [entry.reference_id], contradicting_refs: [],
      }] });
    },
  });
  const built = await application.buildListenerProfile({ runtimeFactory });
  assert.equal(built.revision.coverage.coverage.apple_library_tracks, 140);
  const claim = built.revision.highlights.find(item => item.statement.startsWith("Quiet curator"));
  const catalog = t.mock.method(store, "profileCatalog");
  const digest = t.mock.method(store, "profileEvidenceRevision");
  const explanation = await application.getListenerProfile({ claimId: claim.claim_id });
  assert.ok(explanation.supporting_evidence[0].data.preference_strength > 0);
  assert.equal((await application.getListenerProfile()).state, "current");
  assert.equal(catalog.mock.callCount(), 0, "Apple reads reuse the input cached by the completed build");
  assert.equal(digest.mock.callCount(), 0);
  store.recordListenerCorrection({ subjectId, entityType: "track", label: "Fixture song 60 - Quiet curator",
    artistCredit: "Quiet curator", stance: "avoid", occurredAt: "2026-09-01T00:00:00Z" });
  assert.equal((await application.getListenerProfile()).state, "stale");
  assert.equal(catalog.mock.callCount(), 1);
  assert.equal(digest.mock.callCount(), 1);
  const updated = await application.buildListenerProfile({ runtimeFactory });
  assert.equal(updated.revision.sequence, 2);
  assert.ok(updated.revision.highlights.some(item => item.statement === "Quiet curator has an imported Apple preference strength of 0."));
  assert.ok(updated.revision.listener_assertions.some(item => item.kind === "listener_assertion" && item.statement === "Fixture song 60 by Quiet curator: keep out of suggestions."));
});
