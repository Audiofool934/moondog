import assert from "node:assert/strict";
import test from "node:test";

import { screenTranslator } from "../../src/i18n/index.mjs";
import { createAppleProjectionDomainServices } from "../../src/core/apple-projection-domain-services.mjs";
import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { projectSpotifyAccountDataHistory } from "../../src/integrations/spotify/account-data-history.mjs";
import { mergeSpotifyAccountProfile, projectSpotifyAccountDataProfile } from "../../src/integrations/spotify/account-data-profile.mjs";
import { projectSpotifyRecentActivity } from "../../src/integrations/spotify/recent-activity.mjs";
import { openEphemeralListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { buildTasteProfileModel, readTasteReviewProfile } from "../../src/surfaces/cli/taste-profile-model.mjs";

// The dates below are read where UTC is the listener's own time.
process.env.TZ = "UTC";

const subjectId = "11111111-1111-4111-8111-111111111111";
const evidence = (number) => `20000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

test("collection-only profile reports useful coverage and preserves the actual provider", () => {
  const model = buildTasteProfileModel({
    coverage: { effective_listening_events: 0, listening_hours: 0, listening_tracks: 0, collection_tracks: 1,
      collection_sources: [{ label: "QQ Music", tracks: 1 }] },
    curated_preferences: { playlist_anchors: [{ label: "Song", artist_credit: "Artist", source_label: "QQ Music", evidence_id: evidence(1) }] },
  });
  const text = JSON.stringify(model);
  assert.match(text, /QQ Music: 1 track/u);
  assert.match(text, /On your QQ Music playlists/u);
  assert.doesNotMatch(text, /Spotify|0 plays/u);
});

test("a followed artist is the first profile fact after importing an archive with no played tracks", async (t) => {
  const store = await openEphemeralListeningHistoryStore();
  t.after(() => store.close());
  const archive = { subjectId, capturedAt: "2026-08-01T12:00:00.000Z", archiveSha256: "a".repeat(64), archiveSizeBytes: 340 };
  const history = projectSpotifyAccountDataHistory({ ...archive, memberNames: ["StreamingHistory_music_0.json"], records: [] });
  const library = projectSpotifyAccountDataProfile({ ...archive, documents: {
    "YourLibrary.json": { tracks: [], albums: [], artists: [{ name: "Juniper Static", uri: "spotify:artist:1234567890123456789012" }] },
  } });
  store.ingestImport(mergeSpotifyAccountProfile(history, library));
  const services = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId });
  const profile = await services.getProfileSummary({ maxItems: 10 });
  const model = buildTasteProfileModel(profile);
  const artist = model.subjects.find(subject => subject.label === "Juniper Static");
  assert.deepEqual(artist?.detailLines, ["Followed on Spotify"]);
  assert.equal(model.summaryLines[0], "Spotify: 1 followed artist");
  assert.doesNotMatch(model.summaryLines.join(" "), /0 plays|0 h|0 tracks/u);
});

test("a short timed session shows a localized upper bound on rounded listening hours", () => {
  const coverage = { effective_listening_events: 1, listening_hours: 0, listening_tracks: 1 };
  const measured = { coverage: { ...coverage, events_with_played_duration: 1 } };
  assert.equal(buildTasteProfileModel(measured).summaryLines[0], "1 play · <0.1 h · 1 track");
  assert.match(buildTasteProfileModel(measured, screenTranslator("pt")).summaryLines[0], /<0,1 h/u);
  assert.equal(buildTasteProfileModel({ coverage }).summaryLines[0], "1 play · 0 h · 1 track");
});

test("the days on the Taste page are the listener's own, as on its record", (t) => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  process.env.TZ = "America/Los_Angeles";
  const lines = (earliest, latest) => buildTasteProfileModel({ coverage: { effective_listening_events: 1 },
    listening_source: { providers: ["local"], listening_range: { earliest, latest } } }).summaryLines.join("\n");
  assert.match(lines("2026-12-27T01:10:00.000Z", "2026-12-27T09:00:00.000Z"), /2026-12-26 to 2026-12-27/u);
  // A date without a time is that day everywhere.
  assert.match(lines("2026-12-26", "2026-12-27"), /2026-12-26 to 2026-12-27/u);
});

test("taste review merges structured identities and retains every evidence source", () => {
  const profile = {
    coverage: { effective_listening_events: 12, listening_hours: 1.5, listening_tracks: 3 },
    listening_source: {
      providers: ["spotify"],
      listening_range: { earliest: "2024-01-01T01:00:00Z", latest: "2026-09-01T01:00:00Z" },
    },
    listening_behavior: {
      repeat_tracks: [{ label: "Ｅchoes", artist_credit: "  North\nWindow ", play_count: 12, engaged_play_count: 9, listening_minutes: 40, evidence_id: evidence(1) }],
      recent_tracks: [
        { label: "echoes", artist_credit: "north window", play_count: 2, last_played_at: "2026-09-01T01:00:00Z", evidence_id: evidence(2) },
        { label: "Echoes", artist_credit: "Another Artist", play_count: 1, evidence_id: evidence(3) },
      ],
    },
    curated_preferences: {
      saved_tracks: [{ label: "Echoes", artist_credit: "North Window", evidence_id: evidence(4) }],
    },
    familiarity: [{ label: "Danger - Parsed Artist", play_count: 5, evidence_id: evidence(5) }],
    strong_preferences: [{ label: "An Album", artist_credit: "North Window", signal: "Saved album", evidence_id: evidence(6) }],
  };
  const original = structuredClone(profile);
  const model = buildTasteProfileModel(profile);
  assert.deepEqual(profile, original);
  assert.equal(model.subjects.length, 2);
  const track = model.subjects[0];
  assert.deepEqual(track.target, { entityType: "track", label: "Ｅchoes", artistCredit: "  North\nWindow " });
  assert.equal(track.subtitle, "North Window");
  assert.equal(track.stance, undefined);
  assert.equal(track.correctionId, undefined);
  assert.deepEqual(track.evidence.map((item) => item.id), [evidence(1), evidence(2), evidence(4)]);
  assert.equal(track.evidenceId, evidence(1));
  assert.match(track.detailLines.join("\n"), /12 plays.*9 heard properly.*40 min/u);
  assert.match(track.detailLines.join("\n"), /2 plays.*last played 2026-09-01/u);
  assert.match(track.detailLines.join("\n"), /Saved in your Spotify library/u);
  assert.doesNotMatch(track.detailLines.join("\n"), /confidence|Like/u);
  assert.match(model.summaryLines.join("\n"), /12 plays.*1.5 h/u);
  assert.match(model.summaryLines.join("\n"), /2024-01-01 to 2026-09-01/u);
});

test("Taste dates its recent evidence and distinguishes overall rank from multi-year listening", () => {
  const profile = {
    listening_source: { listening_range: { latest: "2020-11-04T03:00:00Z" } },
    listening_behavior: {
      context: { recent_window_days: 90, reference_date: "2020-08-23T20:00:00-04:00" },
      enduring_artists: [
        { name: "Drift Assembly", play_count: 8, yearly_plays: [{ year: 2020, plays: 8 }] },
        { name: "North Window", first_played_at: "2018-03-02T10:00:00Z", last_played_at: "2020-02-03T10:00:00Z" },
        { name: "Untimed Artist" },
        { name: "Sparse Years", yearly_plays: [{ year: 2018, plays: 2 }, { year: 2020, plays: 1 }] },
      ],
      recent_artists: [{ name: "Drift Assembly", play_count: 4 }],
      rediscovery_tracks: [{ label: "Old Signal", artist_credit: "North Window", quiet_days: 269 }],
    },
  };
  const [drift, north, untimed, sparse, quiet] = buildTasteProfileModel(profile).subjects;
  assert.match(drift.detailLines[0], /All recorded listening.*8 plays/u);
  assert.match(drift.detailLines[1], /Lately.*90 days ending 2020-08-24 \(UTC\).*4 plays/u);
  assert.match(north.detailLines[0], /Across the years/u);
  assert.match(untimed.detailLines[0], /All recorded listening/u);
  assert.match(sparse.detailLines[0], /Across the years/u);
  assert.match(quiet.detailLines[0], /Gone quiet · History through 2020-08-24 \(UTC\): quiet for 269 days/u);
  delete profile.listening_behavior.context.reference_date;
  assert.match(buildTasteProfileModel(profile).subjects[0].detailLines[1], /90 days ending 2020-11-04/u);
  assert.match(buildTasteProfileModel(profile).subjects.at(-1).detailLines[0], /History through 2020-11-04/u);
  delete profile.listening_source;
  assert.match(buildTasteProfileModel(profile).subjects[0].detailLines[1], /Final 90 days of recorded history/u);
  assert.match(buildTasteProfileModel(profile).subjects.at(-1).detailLines[0], /Near the end of your recorded history: quiet for 269 days/u);
});

test("taste review sanitizes display without changing correction targets or parsing delimiters", () => {
  const rawLabel = "Title - Part II\u001b[2J\u202e\nFinal";
  const rawArtist = "Artist\tA";
  const model = buildTasteProfileModel({
    listener_assertions: {
      active: [{ entity_type: "track", label: rawLabel, artist_credit: rawArtist, stance: "like", correction_id: evidence(1), evidence_id: evidence(1), note: "Keep\nthis\u0007" }],
    },
  });
  const track = model.subjects[0];
  assert.equal(track.target.label, rawLabel);
  assert.equal(track.target.artistCredit, rawArtist);
  assert.equal(track.label, "Title - Part II[2J Final");
  assert.equal(track.subtitle, "Artist A");
  assert.equal(track.stance, "like");
  assert.equal(track.correctionId, evidence(1));
  assert.doesNotMatch([track.label, track.subtitle, ...track.detailLines].join(""), /[\u0000-\u001f\u202e]/u);
  assert.equal(buildTasteProfileModel({ listening_behavior: { repeat_tracks: [{ label: "Title - Artist" }] } }).subjects.length, 0);
});

test("taste review shows imported Avoid without exposing an own correction to retract", () => {
  const model = buildTasteProfileModel({
    curated_preferences: { avoids: [{ entity_type: "artist", label: "Imported Artist", evidence_id: evidence(1) }] },
  });
  assert.equal(model.subjects.length, 1);
  assert.equal(model.subjects[0].stance, undefined);
  assert.equal(model.subjects[0].correctionId, undefined);
  assert.match(model.subjects[0].detailLines.join("\n"), /You disliked this in your music service/u);
});

test("real listening projection keeps artist Avoid and track Like independent across refresh and reset", async (context) => {
  const store = await openEphemeralListeningHistoryStore();
  context.after(() => store.close());
  store.ingest(projectSpotifyRecentActivity({
    subjectId,
    capturedAt: "2026-09-01T05:00:00.000Z",
    page: {
      provider: "spotify",
      cursor_after_ms: Date.parse("2026-09-01T04:00:00.000Z"),
      items: [{
        played_at: "2026-09-01T04:00:00.000Z",
        track: { id: "synthetic-track", name: "Echoes - Live", artists: ["North Window"], album: "Night", duration_ms: 240000 },
        context_type: "album",
      }],
    },
  }));
  const services = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId });
  const refresh = async () => buildTasteProfileModel(await services.getProfileSummary({ maxItems: 10 }));
  const initial = await refresh();
  assert.match(initial.summaryLines.join("\n"), /1 play · 1 track/u);
  assert.match(initial.summaryLines.join("\n"), /listening time unknown/u);
  assert.doesNotMatch(initial.summaryLines.join("\n"), /0 h/u);
  const initialTrack = initial.subjects.find((item) => item.kind === "track");
  const avoided = store.recordListenerCorrection({
    subjectId, entityType: "artist", label: "North Window", stance: "avoid", occurredAt: "2026-09-02T01:00:00Z",
  });
  let model = await refresh();
  assert.equal(model.subjects[0].kind, "artist");
  assert.equal(model.subjects[0].correctionId, avoided.correction_id);
  let track = model.subjects.find((item) => item.kind === "track");
  assert.equal(track.key, initialTrack.key);
  assert.equal(track.correctionId, undefined);
  assert.equal(track.stance, undefined);
  assert.match(track.detailLines.join("\n"), /You asked me to keep North Window out/u);
  assert.ok(track.evidence.some((item) => item.id === avoided.correction_id && item.source === "Your choice for the artist"));
  const liked = store.recordListenerCorrection({
    subjectId, ...track.target, stance: "like", occurredAt: "2026-09-02T02:00:00Z",
  });
  model = await refresh();
  track = model.subjects[0];
  assert.equal(track.key, initialTrack.key);
  assert.equal(track.stance, "like");
  assert.equal(track.correctionId, liked.correction_id);
  assert.equal(track.evidenceId, liked.correction_id);
  assert.match(track.detailLines.join("\n"), /That still applies, even though you like this track/u);
  assert.match(track.detailLines.join("\n"), /1 play\b/u);
  for (const item of track.evidence) {
    const explanation = await services.explainProfileEvidence({ evidenceId: item.id });
    assert.equal(explanation.evidence_id, item.id);
  }
  store.retractListenerCorrection({ subjectId, correctionId: liked.correction_id, occurredAt: "2026-09-02T03:00:00Z" });
  model = await refresh();
  track = model.subjects.find((item) => item.kind === "track");
  assert.equal(track.key, initialTrack.key);
  assert.equal(track.stance, undefined);
  assert.equal(track.correctionId, undefined);
  assert.match(track.detailLines.join("\n"), /You asked me to keep/u);
  assert.ok(track.evidence.every((item) => item.id !== liked.correction_id));
  store.retractListenerCorrection({ subjectId, correctionId: avoided.correction_id, occurredAt: "2026-09-02T04:00:00Z" });
  track = (await refresh()).subjects.find((item) => item.kind === "track");
  assert.equal(track.key, initialTrack.key);
  assert.doesNotMatch(track.detailLines.join("\n"), /Artist correction/u);
});

test("Apple-only summaries preserve correction identity and distinct artists for the same title", async () => {
  const row = (artist, id, extra = {}) => ({
    label: "Shared - Title", artist_credit: artist,
    track_ref: { track_ref_id: evidence(id + 10), revision: 1 },
    evidence_id: evidence(id), direction: "supports", strength: 0.8,
    confidence: 0.9, observed_at: "2026-09-01T00:00:00Z",
    observation_summary: { loved: true, play_count: 42 },
    ...extra,
  });
  const services = createAppleProjectionDomainServices({
    projection: {
      getProfileSummary: () => ({
        schema_version: "profile-projection/0",
        preference: [row("Artist - One", 1), row("Artist Two", 2)],
        familiarity: [row("Artist - One", 3)],
        coverage: { current_tracks: 2, loved_or_favorited: 2, source_timestamp: "2026-09-01T00:00:00Z" },
        limitations: [],
      }),
    },
  });
  const profile = await services.getProfileSummary({ maxItems: 10 });
  assert.equal(profile.strong_preferences.length, 2);
  assert.deepEqual(profile.strong_preferences.map((item) => item.artist_credit), ["Artist - One", "Artist Two"]);
  const model = buildTasteProfileModel(profile);
  const tracks = model.subjects.filter((item) => item.kind === "track");
  assert.equal(tracks.length, 2);
  assert.deepEqual(tracks[0].target, { entityType: "track", label: "Shared - Title", artistCredit: "Artist - One" });
  assert.equal(tracks[0].stance, undefined);
  assert.deepEqual(tracks[0].evidence.map((item) => item.id), [evidence(1), evidence(3)]);
  assert.match(tracks[0].detailLines.join("\n"), /In your Apple Music library: Loved.*90% sure/u);
  assert.match(tracks[0].detailLines.join("\n"), /Apple Music play count: 42 plays/u);
  assert.match(model.summaryLines.join("\n"), /Apple Music library: 2 tracks/u);
  const libraryOnly = buildTasteProfileModel({
    ...profile,
    coverage: { ...profile.coverage, effective_listening_events: 0, listening_hours: 0, listening_tracks: 0 },
  });
  assert.match(libraryOnly.summaryLines[0], /Apple Music library: 2 tracks/u);
  assert.doesNotMatch(libraryOnly.summaryLines.join("\n"), /0 listening events|0 h|0 tracks/u);
});

test("taste review tolerates an empty profile and bounds every input ranking", () => {
  assert.deepEqual(buildTasteProfileModel(null).subjects, []);
  assert.deepEqual(buildTasteProfileModel({}).summaryLines, []);
  assert.match(buildTasteProfileModel({}).emptyLines.join("\n"), /Import your history or library/u);
  const model = buildTasteProfileModel({
    listening_behavior: { repeat_tracks: Array.from({ length: 20 }, (_, index) => ({ label: `Track ${index}`, artist_credit: "Artist" })) },
  });
  assert.equal(model.subjects.length, 10);
});

test("Apple collection review includes unrated recordings beyond the ranked examples", async () => {
  const tracks = Array.from({ length: 16 }, (_, i) => ({
    label: i < 14 ? `Crossing ${i}` : "Copper Harbor", artist_credit: i === 15 ? "Pine Lantern" : "Vela Mere",
    track_ref_id: evidence(i + 1), preference_strength: 0,
  }));
  const services = createAppleProjectionDomainServices({ projection: {
    getProfileSummary: () => ({ preference: [], familiarity: [], limitations: [],
      coverage: { current_tracks: tracks.length, source_timestamp: "2021-04-17T23:40:00Z" } }),
    getProfileCatalog: () => ({ sections: { apple_tracks: tracks, apple_artists: [], apple_genres: [] } }),
  } });
  const ordinary = await services.getProfileSummary({ maxItems: 10 });
  assert.deepEqual(ordinary.strong_preferences, []);
  assert.deepEqual(ordinary.familiarity, []);
  assert.equal(ordinary.reviewLibraryTracks, undefined);
  const profile = await readTasteReviewProfile(services);
  const model = buildTasteProfileModel(profile);
  assert.equal(model.subjects.length, tracks.length);
  const pair = model.subjects.filter(({ label }) => label === "Copper Harbor");
  assert.deepEqual(pair.map(({ target }) => target.artistCredit).sort(), ["Pine Lantern", "Vela Mere"]);
  assert.notEqual(pair[0].key, pair[1].key);
  for (const row of pair) {
    assert.deepEqual(row.detailLines, ["In your Apple Music library"]);
    assert.deepEqual(row.evidence, []);
    assert.equal(row.stance, undefined);
  }
  const liked = buildTasteProfileModel({ ...profile, reviewChoices: [{
    entity_type: "track", label: "Copper Harbor", artist_credit: "Pine Lantern", stance: "like", correction_id: evidence(90),
  }] });
  assert.equal(liked.subjects.length, tracks.length);
  assert.deepEqual(liked.subjects[0].detailLines, ["You said: I like this", "In your Apple Music library"]);
  assert.equal(liked.subjects.find(row => row.target.artistCredit === "Vela Mere").stance, undefined);
});
