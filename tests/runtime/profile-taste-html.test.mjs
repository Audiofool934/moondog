import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createTasteprintView,
  renderTasteprintCardHtml,
  renderTasteprintHtml,
} from "../../src/surfaces/html/tasteprint.mjs";
import { writeTasteprintArtifact } from "../../src/surfaces/html/tasteprint-artifact.mjs";
import { projectListeningProfile } from "../../src/profile/listening-profile-projection.mjs";
import { prepareLocalFileImport } from "../../src/profile/local-file-import.mjs";
import { refreshAppleLibraryImport } from "../../src/profile/apple-library-import.mjs";
import { resolveAppleMusicImportsRoot } from "../../src/core/apple-library-source-status.mjs";
import { openAppleProjectionDomainServices, resolveAppleMusicProjectionPath } from "../../src/core/apple-projection-domain-services.mjs";
import { openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { projectSpotifyAccountDataHistory } from "../../src/integrations/spotify/account-data-history.mjs";

const privateEvidenceId = "11111111-2222-4333-8444-555555555555";

test("the saved report and recap show what the Apple XML counted before individual plays are imported", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-collection-tasteprint-"));
  const environment = { MOONDOG_STATE_HOME: path.join(root, "state") };
  const subjectId = privateEvidenceId;
  let store, services;
  t.after(async () => { services?.close(); store?.close(); await rm(root, { recursive: true, force: true }); });
  const filePath = fileURLToPath(new URL("../fixtures/apple-music-library/minimal.xml", import.meta.url));
  const prepared = await prepareLocalFileImport({ filePath, subjectId, environment });
  try { await prepared.commit(); } finally { await prepared.close(); }
  await refreshAppleLibraryImport({ environment });
  store = await openListeningHistoryStore({ environment });
  services = await openAppleProjectionDomainServices({ listeningHistoryStore: store, subjectId,
    databasePath: resolveAppleMusicProjectionPath(environment), importsRoot: resolveAppleMusicImportsRoot(environment) });
  const library = await services.getProfileSummary({ maxItems: 10 });
  assert.deepEqual([library.coverage.effective_listening_events, library.coverage.tracks_observed, library.coverage.loved_or_favorited,
    library.coverage.aggregate_play_count, library.familiarity[0].play_count], [0, 3, 1, 1, 99]);
  for (const format of ["full", "card"]) {
    const artifact = await writeTasteprintArtifact(library, { outputPath: path.join(root, `${format}.html`), format });
    const html = await readFile(artifact.path, "utf8");
    const coverage = html.match(/aria-label="Collection coverage"[^>]*>([\s\S]*?)<\/section>/u)?.[1];
    assert.ok(coverage);
    assert.match(coverage, /<strong>3<\/strong>\s*<span>Apple Music library tracks<\/span>/u);
    assert.match(coverage, /<strong>1<\/strong>\s*<span>loved or favorited Apple Music track<\/span>/u);
    assert.match(coverage, /<strong>1<\/strong>\s*<span>Apple Music track with a play count<\/span>/u);
    assert.doesNotMatch(coverage, /99|listening hours|<span>plays<\/span>/u);
    assert.match(html, /Apple Music library export[\s\S]{0,36}Aug 25, 2026/u);
    assert.doesNotMatch(html, /<h[23][^>]*>(?:Shine On|Lately|Most played|How you listen|Year by year)<|final 90 days|Plays show attention, not love/u);
    if (format === "full") {
      assert.match(html, /<h3>Likes, ratings, and collection<\/h3>[\s\S]*?Synthetic Alpha \/ Example Artist<\/strong><span>Song \/ Apple Music \/ Loved/u);
      assert.match(html, /cumulative total for one track/u);
      assert.doesNotMatch(html, /last 90 days|Years follow UTC|Songs that came back/u);
      assert.doesNotMatch(html, /(?:href="#|id=")(?:taste-shape|listening-arc|tracks-that-stay|playback-flow)"/u);
    } else {
      assert.match(html, /Read it before you share it/u);
      assert.doesNotMatch(html, /Synthetic Alpha|Example Artist|Private Synthetic Playlist|Nothing here yet/u);
    }
  }
  store.ingestImport(projectSpotifyAccountDataHistory({ subjectId, capturedAt: "2026-08-29T12:00:00.000Z",
    archiveSha256: "a".repeat(64), archiveSizeBytes: 600, memberNames: ["StreamingHistory_music_0.json"],
    records: [{ endTime: "2026-08-27 16:22", artistName: "Fictional Tide", trackName: "The Two Ferries", msPlayed: 120_000 }] }));
  const mixed = await services.getProfileSummary({ maxItems: 10 });
  for (const render of [renderTasteprintHtml, renderTasteprintCardHtml]) {
    const html = render(mixed);
    assert.match(html, /aria-label="Listening coverage"/u);
    assert.match(html, /<h2[^>]*>Shine On<\/h2>/u);
    assert.match(html, /<h[23][^>]*>Most played<\/h[23]>/u);
    assert.match(html, /<strong>1<\/strong>\s*<span>plays<\/span>/u);
    assert.match(html, /&lt;0\.1<\/strong>\s*<span>listening hours<\/span>/u);
  }
});

test("a collection-only export can describe saved songs or followed artists without giving them play units", () => {
  for (const [coverage, metric] of [
    [{ collection_tracks: 2, saved_tracks: 2, collection_sources: [{ system: "youtube_music", tracks: 2 }] },
      /<strong>2<\/strong>\s*<span>tracks in your YouTube Music collection<\/span>/u],
    [{ collection_tracks: 0, saved_tracks: 0, collection_sources: [{ system: "spotify_web_api", tracks: 0, followed_artists: 1 }] },
      /<strong>1<\/strong>\s*<span>followed Spotify artist<\/span>/u],
  ]) {
    for (const render of [renderTasteprintHtml, renderTasteprintCardHtml]) {
      const html = render({ coverage: { effective_listening_events: 0, listening_hours: 0, ...coverage } });
      assert.match(html, metric);
      assert.doesNotMatch(html, /<strong>0<\/strong>\s*<span>listening hours<\/span>/u);
    }
  }
});

test("the monthly pulse counts untimed plays and labels recorded minutes when duration coverage is partial", () => {
  const plays = (month, durations) => durations.map((duration, i) => ({
    event: { occurred_at: new Date(Date.UTC(2026, month - 1, i + 1)).toISOString(), event_type: "play_observed",
      ...(duration === null ? {} : { played_ms: duration }) },
    track: { track_ref_id: privateEvidenceId, title: "Fictional track", artist_credits: [{ name: "Fictional artist" }] },
  }));
  const render = eventRows => renderTasteprintHtml(projectListeningProfile({ subjectId: privateEvidenceId, eventRows }).summary);
  const mixed = render([...plays(1, [null, null, null]), ...plays(2, [120_000, null])]);
  assert.match(mixed, /level-4" role="gridcell" title="January 2026: 3 plays, 1 track\."/u);
  assert.match(mixed, /February 2026: 2 plays, 2 recorded minutes, 1 track\./u);
  assert.match(mixed, /Darker means more plays/u);

  const timed = render([...plays(1, [0]), ...plays(2, [60_000])]);
  assert.match(timed, /level-1" role="gridcell" title="January 2026: 1 play, 0 minutes, 1 track\."/u);
  assert.match(timed, /February 2026: 1 play, 1 minute, 1 track\./u);
  assert.match(timed, /Darker means more minutes/u);
});

test("the private report and card date recent listening and identify overall ranks", () => {
  const profile = {
    listening_behavior: {
      context: { reference_date: "2022-08-24T15:00:00Z", recent_window_days: 90 },
      enduring_artists: [{ name: "Drift Assembly", play_count: 8 }],
      recent_artists: [{ name: "Drift Assembly", play_count: 4 }, { name: "Returning Artist", play_count: 1 }],
    },
  };
  for (const render of [renderTasteprintHtml, renderTasteprintCardHtml]) {
    const html = render(profile, { generatedAt: "2026-12-01T00:00:00Z" });
    assert.match(html, /90 days ending 2022-08-24 \(UTC\)/u);
    assert.match(html, /#1 overall/u);
    assert.doesNotMatch(html, /#1 across the years|new lately|stayed with you across the years/u);
  }
});

test("the report and card distinguish calendar coverage from measured listening time", () => {
  const track = { track_ref_id: privateEvidenceId, title: "Fictional track", artist_credits: [{ name: "Fictional artist" }] };
  const plays = [
    { track, event: { occurred_at: "2026-01-01T23:59:00Z", event_type: "play_observed", played_ms: 60_000 } },
    { track, event: { occurred_at: "2026-01-02T00:01:00Z", event_type: "play_observed" } },
  ];
  const profile = rows => projectListeningProfile({ subjectId: privateEvidenceId, eventRows: rows }).summary;
  for (const render of [renderTasteprintHtml, renderTasteprintCardHtml]) {
    const mixed = render(profile(plays));
    assert.match(mixed, /Your history spans 2 days/u);
    assert.match(mixed, /<strong>1 of 2<\/strong>\s*<span>plays with recorded duration<\/span>/u);
    const short = render(profile(plays.slice(0, 1)));
    assert.match(short, /One day in your listening history/u);
    assert.match(short, /<strong>&lt;0\.1<\/strong>\s*<span>listening hours<\/span>/u);
  }
  assert.match(renderTasteprintHtml(profile(plays)), /1 season with listening/u);
});

function sampleProfile() {
  return {
    profile_version: "profile-projection/1",
    coverage: {
      effective_listening_events: 1200,
      profiled_listening_events: 1197,
      listening_hours: 75,
      listening_tracks: 340,
      resolved_listening_tracks: 320,
      cross_format_track_links: 14,
      cross_format_linked_events: 22,
      cross_format_ambiguous_tracks: 3,
      cross_format_ambiguous_events: 5,
      spotify_saved_tracks: 80,
      spotify_saved_albums: 20,
      spotify_followed_artists: 12,
      spotify_playlist_memberships: 120,
      verified_search_interactions: 14,
      tracks_observed: 500,
      loved_or_favorited: 40,
      listener_assertion_events: 3,
      active_listener_assertions: 2,
      listener_retractions: 1,
    },
    listening_behavior: {
      enduring_artists: [
        {
          name: "Mara Vale",
          play_count: 91,
          listening_minutes: 420,
          distinct_tracks: 17,
          evidence_id: privateEvidenceId,
        },
      ],
      recent_artists: [
        {
          name: "North Window",
          play_count: 24,
          listening_minutes: 110,
          distinct_tracks: 6,
          evidence_id: privateEvidenceId,
        },
      ],
      repeat_tracks: [
        {
          track_ref_id: "private-track-ref",
          label: "</strong><script>alert(1)</script>",
          artist_credit: "Mara Vale",
          play_count: 31,
          listening_minutes: 150,
          evidence_id: privateEvidenceId,
        },
      ],
      recent_tracks: [],
      rediscovery_tracks: [
        {
          track_ref_id: "private-rediscovery-ref",
          label: "Quiet Coordinates",
          artist_credit: "Sable Arcade",
          release: "Night Survey",
          play_count: 18,
          listening_minutes: 92,
          first_played_at: "2024-01-12T00:00:00.000Z",
          last_played_at: "2025-12-31T00:00:00.000Z",
          quiet_days: 242,
          peak_year: 2024,
          peak_year_play_count: 12,
          peak_year_listening_minutes: 61,
          rediscovery_signal: "saved-library state",
          evidence_id: privateEvidenceId,
        },
      ],
      historical_return_tracks: [
        {
          track_ref_id: "private-historical-return-ref",
          label: "Recurring Light",
          artist_credit: "North Window",
          release: "Fictional Return",
          play_count: 8,
          listening_minutes: 32,
          first_played_at: "2020-01-01T00:00:00.000Z",
          last_played_at: "2026-01-01T00:00:00.000Z",
          return_count: 3,
          longest_gap_days: 730,
          latest_return_at: "2026-01-01T00:00:00.000Z",
          latest_return_gap_days: 365,
          historical_return_signal: "historical attention only",
          evidence_id: privateEvidenceId,
          external_refs: ["PRIVATE_RETURN_PROVIDER_ID"],
        },
      ],
      time_capsule_tracks: [
        {
          track_ref_id: "private-time-capsule-ref",
          label: "First Light",
          artist_credit: "Early Artist",
          release: "Archive One",
          identity_status: "resolved",
          capsule_year: 2024,
          year_play_count: 8,
          year_engaged_play_count: 8,
          year_listening_minutes: 32,
          year_explicit_skips: 0,
          lifetime_play_count: 12,
          lifetime_listening_minutes: 48,
          representative_signal: "historical attention only",
          evidence_id: privateEvidenceId,
          external_refs: ["PRIVATE_PROVIDER_ID"],
        },
      ],
      back_to_back_tracks: [
        {
          track_ref_id: "private-back-to-back-ref",
          label: "Fictional Echo",
          artist_credit: "Sequence Study",
          release: "Synthetic Playback",
          identity_status: "resolved",
          play_count: 9,
          engaged_play_count: 9,
          explicit_skips: 0,
          burst_count: 2,
          maximum_consecutive_plays: 4,
          plays_in_bursts: 7,
          listening_minutes_in_bursts: 28,
          latest_burst_at: "2026-08-01T12:00:00.000Z",
          sequence_signal: "adjacent retained plays",
          evidence_id: privateEvidenceId,
          external_refs: ["PRIVATE_BACK_TO_BACK_PROVIDER_ID"],
        },
      ],
      history_arc: [
        {
          year: 2026,
          event_count: 620,
          listening_minutes: 2_340,
          distinct_tracks: 190,
          first_observed_tracks: 75,
          top_artist: {
            name: "North Window",
            play_count: 88,
            listening_minutes: 390,
            evidence_id: privateEvidenceId,
          },
          private_path: "/Users/example/private/history.zip",
        },
        {
          year: 2024,
          event_count: 580,
          listening_minutes: 2_160,
          distinct_tracks: 170,
          first_observed_tracks: 170,
          top_artist: {
            name: "Mara Vale",
            play_count: 76,
            listening_minutes: 350,
          },
        },
      ],
      monthly_activity: {
        timezone: "UTC",
        first_month: "2026-01",
        last_month: "2026-03",
        retained_span_months: 3,
        represented_month_count: 3,
        active_month_count: 2,
        omitted_earlier_month_count: 0,
        peak_listening_minutes: 180,
        months: [
          {
            month: "2026-01",
            event_count: 80,
            engaged_play_count: 72,
            listening_minutes: 180,
            distinct_tracks: 31,
            private_timestamps: ["2026-01-01T00:00:00.000Z"],
          },
          {
            month: "2026-02",
            event_count: 0,
            engaged_play_count: 0,
            listening_minutes: 0,
            distinct_tracks: 0,
          },
          {
            month: "2026-03",
            event_count: 46,
            engaged_play_count: 39,
            listening_minutes: 112,
            distinct_tracks: 24,
          },
        ],
        private_path: "/Users/example/private/history.zip",
      },
      listening_seasons: {
        timezone: "UTC",
        alignment: "calendar_quarter",
        season_length_months: 3,
        retained_first_season: "2026-Q1",
        represented_first_season: "2026-Q1",
        last_season: "2026-Q1",
        retained_season_count: 1,
        represented_season_count: 1,
        active_season_count: 1,
        represented_active_season_count: 1,
        omitted_earlier_season_count: 0,
        omitted_earlier_active_season_count: 0,
        seasons: [
          {
            key: "2026-Q1",
            start_month: "2026-01",
            end_month: "2026-03",
            retained_month_count: 3,
            active_month_count: 2,
            event_count: 126,
            engaged_play_count: 111,
            listening_minutes: 292,
            distinct_tracks: 75,
            first_observed_tracks: 55,
            returning_tracks: 20,
            leading_artist: {
              name: "North Window",
              event_count: 40,
              engaged_play_count: 35,
              listening_minutes: 96,
              distinct_tracks: 14,
              private_artist_id: "PRIVATE_SEASON_ARTIST_ID",
            },
            signature_track: {
              track_ref_id: "private-season-track-ref",
              label: "Seasonal Signal",
              artist_credit: "North Window",
              release: "Quarter Study",
              play_count: 12,
              engaged_play_count: 10,
              listening_minutes: 54,
              explicit_skips: 2,
              private_timestamps: ["2026-03-01T00:00:00.000Z"],
            },
          },
        ],
        evidence_id: privateEvidenceId,
        private_path: "/Users/example/private/history.zip",
      },
      artist_relationships: [
        {
          name: "Mara Vale",
          first_year: 2024,
          last_year: 2026,
          active_years: 3,
          span_years: 3,
          play_count: 91,
          listening_minutes: 420,
          evidence_id: privateEvidenceId,
          private_path: "/Users/example/private/history.zip",
        },
      ],
      year_transitions: [
        {
          from_year: 2024,
          to_year: 2026,
          from_artist_count: 10,
          to_artist_count: 10,
          retained_artist_count: 4,
          new_artist_count: 6,
          continuity_percent: 40,
          retained_artists: ["Mara Vale", "North Window"],
          new_artists: ["New Coast Archive", "Low Lanterns"],
          evidence_id: privateEvidenceId,
          private_artist_ids: ["PRIVATE_PROVIDER_ID"],
        },
      ],
      release_depth: [
        {
          title: "Night Transit",
          artist_credit: "Mara Vale",
          distinct_tracks: 8,
          play_count: 120,
          engaged_play_count: 110,
          listening_minutes: 520,
          first_year: 2024,
          last_year: 2026,
          active_years: 3,
          evidence_id: privateEvidenceId,
          private_track_ids: ["PRIVATE_PROVIDER_ID"],
        },
      ],
      session_summary: {
        source: "spotify_extended_history",
        method: "track_stop_gap",
        gap_minutes: 30,
        event_count: 1_000,
        session_count: 180,
        median_plays: 5,
        median_listening_minutes: 18,
        single_play_sessions: 40,
        short_sequence_sessions: 60,
        extended_sequence_sessions: 80,
        extended_sequence_minimum_plays: 5,
        extended_sequence_percent: 44.4,
        evidence_id: privateEvidenceId,
        private_timestamps: ["2026-01-01T00:00:00.000Z"],
      },
      context: {
        recent_window_days: 90,
        effective_events_profiled: 1197,
        start_reason_events: 1000,
        trackdone_starts: 600,
        end_reason_events: 1000,
        skip_state_events: 1000,
        explicit_skips: 100,
        trackdone_endings: 800,
        direct_selection_starts: 300,
        shuffle_state_events: 1000,
        shuffle_events: 250,
        offline_state_events: 1000,
        offline_events: 20,
        incognito_events_excluded: 3,
        rediscovery_quiet_days: 90,
        historical_return_minimum_gap_days: 180,
        historical_return_minimum_plays: 3,
        historical_return_minimum_engaged_plays: 3,
        historical_return_minimum_listening_minutes: 10,
        time_capsule_minimum_years: 2,
        time_capsule_minimum_engaged_plays: 2,
        time_capsule_minimum_listening_minutes: 5,
        relationship_minimum_years: 2,
        continuity_artist_limit: 10,
        release_minimum_distinct_tracks: 3,
        session_gap_minutes: 30,
        extended_sequence_minimum_plays: 5,
        back_to_back_minimum_consecutive_plays: 2,
        back_to_back_minimum_played_seconds: 30,
        back_to_back_maximum_gap_minutes: 30,
        monthly_activity_maximum_months: 240,
      },
    },
    strong_preferences: [
      {
        label: "Favorite Track",
        signal: "Favorited",
        evidence_id: privateEvidenceId,
      },
    ],
    listener_assertions: {
      active: [],
      preferences: [
        {
          correction_id: privateEvidenceId,
          evidence_id: privateEvidenceId,
          entity_type: "artist",
          label: "Mara Vale",
          stance: "like",
          strength: 1,
          asserted_at: "2026-09-01T12:00:00.000Z",
          note: "Keep this close.",
        },
      ],
      avoids: [
        {
          correction_id: privateEvidenceId,
          evidence_id: privateEvidenceId,
          entity_type: "track",
          label: "<Context-only track>",
          artist_credit: "Other Artist",
          stance: "avoid",
          strength: 1,
          asserted_at: "2026-09-02T12:00:00.000Z",
          note: "Played for someone else <not mine>.",
        },
      ],
      retractions: 1,
    },
    artist_facets: [{ name: "Mara Vale", evidence_id: privateEvidenceId }],
    genre_facets: [{ name: "Art Rock", evidence_id: privateEvidenceId }],
    curated_preferences: {
      saved_tracks: [
        {
          track_ref_id: "private-saved-ref",
          label: "Midnight Lines",
          artist_credit: "Mara Vale",
          evidence_id: privateEvidenceId,
        },
      ],
      playlist_anchors: [
        {
          track_ref_id: "private-playlist-ref",
          label: "Night Transit",
          artist_credit: "Mara Vale",
          playlist_count: 3,
          playlist_names: ["PRIVATE PLAYLIST NAME"],
          evidence_id: privateEvidenceId,
        },
      ],
      followed_artists: [
        { name: "North Window", evidence_id: privateEvidenceId },
      ],
      saved_albums: [
        {
          label: "Glass City",
          artist_credit: "North Window",
          evidence_id: privateEvidenceId,
        },
      ],
    },
    search_intent: [
      {
        query: "Mara Vale",
        interactions: 2,
        result_entity_types: ["artist"],
        evidence_id: privateEvidenceId,
      },
    ],
    provider_signals: {
      artists: [
        {
          name: "Provider Artist",
          best_rank: 1,
          periods: ["2025"],
          evidence_id: privateEvidenceId,
        },
      ],
      tracks: [
        {
          label: "Provider Track",
          artist_credit: "Provider Artist",
          best_rank: 2,
          periods: ["2025"],
          evidence_id: privateEvidenceId,
        },
      ],
      genres: [
        { name: "Provider Genre", rank: 1, period: "2025", evidence_id: privateEvidenceId },
      ],
      highlights: [
        {
          kind: "top_track",
          label: "Provider Highlight",
          evidence_id: privateEvidenceId,
        },
      ],
      metrics: [
        {
          name: "minutes listened",
          value: 4500,
          unit: "minutes",
          period: "2025",
          evidence_id: privateEvidenceId,
        },
      ],
      interpretations: [
        {
          text: "PROVIDER_PROSE_MUST_NOT_APPEAR",
          evidence_id: privateEvidenceId,
        },
      ],
    },
    listening_source: {
      listening_range: {
        earliest: "2024-01-01T00:00:00.000Z",
        latest: "2026-08-30T00:00:00.000Z",
      },
      private_source_path: "/Users/example/private/history.zip",
    },
    limitations: ["Play count supports familiarity, not liking."],
  };
}

test("tasteprint view keeps bounded display fields and drops private identifiers", () => {
  const view = createTasteprintView(sampleProfile(), {
    generatedAt: "2026-09-02T12:00:00.000Z",
  });
  const text = JSON.stringify(view);

  assert.equal(view.tasteprint_version, "moondog-tasteprint/1");
  assert.equal(view.coverage.effective_listening_events, 1200);
  assert.equal(view.coverage.cross_format_track_links, 14);
  assert.equal(view.coverage.cross_format_linked_events, 22);
  assert.equal(view.coverage.cross_format_ambiguous_tracks, 3);
  assert.equal(view.coverage.cross_format_ambiguous_events, 5);
  assert.equal(view.timeline.days, 973);
  assert.equal(view.behavior.enduring_artists[0].name, "Mara Vale");
  assert.deepEqual(
    view.behavior.history_arc.map((item) => item.year),
    [2024, 2026],
  );
  assert.equal(view.behavior.history_arc[1].top_artist.name, "North Window");
  assert.equal(view.behavior.monthly_activity.timezone, "UTC");
  assert.equal(view.behavior.monthly_activity.represented_month_count, 3);
  assert.equal(view.behavior.monthly_activity.active_month_count, 2);
  assert.equal(view.behavior.monthly_activity.months[1].event_count, 0);
  assert.equal(
    "private_timestamps" in view.behavior.monthly_activity.months[0],
    false,
  );
  assert.equal(view.behavior.listening_seasons.timezone, "UTC");
  assert.equal(view.behavior.listening_seasons.preview_season_count, 1);
  assert.equal(view.behavior.listening_seasons.seasons[0].key, "2026-Q1");
  assert.equal(
    view.behavior.listening_seasons.seasons[0].signature_track.label,
    "Seasonal Signal",
  );
  assert.equal(
    "track_ref_id" in
      view.behavior.listening_seasons.seasons[0].signature_track,
    false,
  );
  assert.equal(
    "private_artist_id" in
      view.behavior.listening_seasons.seasons[0].leading_artist,
    false,
  );
  assert.equal(view.behavior.artist_relationships[0].name, "Mara Vale");
  assert.equal(view.behavior.artist_relationships[0].span_years, 3);
  assert.equal(view.behavior.year_transitions[0].continuity_percent, 40);
  assert.deepEqual(view.behavior.year_transitions[0].new_artists, [
    "New Coast Archive",
    "Low Lanterns",
  ]);
  assert.equal(view.behavior.release_depth[0].title, "Night Transit");
  assert.equal(view.behavior.release_depth[0].distinct_tracks, 8);
  assert.equal(view.behavior.session_summary.session_count, 180);
  assert.equal(view.behavior.session_summary.extended_sequence_percent, 44.4);
  assert.equal(view.behavior.rediscovery_tracks[0].quiet_days, 242);
  assert.equal(
    view.behavior.rediscovery_tracks[0].rediscovery_signal,
    "saved-library state",
  );
  assert.equal(view.behavior.historical_return_tracks[0].return_count, 3);
  assert.equal(
    view.behavior.historical_return_tracks[0].longest_gap_days,
    730,
  );
  assert.equal(view.behavior.time_capsule_tracks[0].capsule_year, 2024);
  assert.equal(view.behavior.time_capsule_tracks[0].label, "First Light");
  assert.equal("external_refs" in view.behavior.time_capsule_tracks[0], false);
  assert.equal(view.behavior.back_to_back_tracks[0].label, "Fictional Echo");
  assert.equal(
    view.behavior.back_to_back_tracks[0].maximum_consecutive_plays,
    4,
  );
  assert.equal(
    "external_refs" in view.behavior.back_to_back_tracks[0],
    false,
  );
  assert.equal(view.behavior.context.start_reason_events, 1000);
  assert.equal(view.behavior.context.trackdone_starts, 600);
  assert.equal(view.behavior.context.end_reason_events, 1000);
  assert.equal(view.behavior.context.skip_state_events, 1000);
  assert.equal(view.behavior.context.shuffle_state_events, 1000);
  assert.equal(view.behavior.context.offline_state_events, 1000);
  assert.equal(
    view.behavior.context.historical_return_minimum_gap_days,
    180,
  );
  assert.equal(view.behavior.context.relationship_minimum_years, 2);
  assert.equal(view.behavior.context.continuity_artist_limit, 10);
  assert.equal(view.behavior.context.release_minimum_distinct_tracks, 3);
  assert.equal(view.behavior.context.session_gap_minutes, 30);
  assert.equal(view.behavior.context.extended_sequence_minimum_plays, 5);
  assert.equal(
    view.behavior.context.back_to_back_minimum_consecutive_plays,
    2,
  );
  assert.equal(view.deliberate.playlist_anchors[0].playlist_count, 3);
  assert.equal(view.coverage.active_listener_assertions, 2);
  assert.equal(view.deliberate.listener_preferences[0].label, "Mara Vale");
  assert.equal(view.deliberate.listener_avoids[0].label, "<Context-only track>");
  assert.equal(view.provider_snapshot.artists[0].best_rank, 1);
  assert.doesNotMatch(text, /evidence_id/u);
  assert.doesNotMatch(text, new RegExp(privateEvidenceId, "u"));
  assert.doesNotMatch(text, /track_ref_id/u);
  assert.doesNotMatch(text, /private-track-ref/u);
  assert.doesNotMatch(text, /PRIVATE PLAYLIST NAME/u);
  assert.doesNotMatch(text, /PRIVATE_RETURN_PROVIDER_ID/u);
  assert.doesNotMatch(text, /PRIVATE_BACK_TO_BACK_PROVIDER_ID/u);
  assert.doesNotMatch(text, /PROVIDER_PROSE_MUST_NOT_APPEAR/u);
  assert.doesNotMatch(text, /Users\/example/u);
});

test("the private report identifies each recording beside its evidence and keeps those choices off the recap", () => {
  const profile = sampleProfile();
  profile.strong_preferences = [
    { label: "Night Ferry", entity_type: "track", artist_credit: "Mira <Vale>", signal: "You explicitly said you like this track" },
    { label: "Night Ferry", entity_type: "track", artist_credit: "Lena & Kestrel", signal: "Spotify playlist anchor" },
    { label: "Night Ferry", entity_type: "album", artist_credit: "Lena & Kestrel", signal: "Saved album" },
  ];
  const html = renderTasteprintHtml(profile);
  const panel = html.match(/<h3>Likes, ratings, and collection<\/h3>([\s\S]*?)<\/article>/u)?.[1];
  assert.ok(panel);
  assert.match(panel, /Night Ferry \/ Mira &lt;Vale&gt;<\/strong><span>Song \/ Liked by you<\/span>/u);
  assert.match(panel, /Night Ferry \/ Lena &amp; Kestrel<\/strong><span>Song \/ On a playlist from Spotify<\/span>/u);
  assert.match(panel, /Night Ferry \/ Lena &amp; Kestrel<\/strong><span>Album \/ Saved<\/span>/u);
  assert.doesNotMatch(renderTasteprintCardHtml(profile), /Night Ferry|Lena &amp; Kestrel|Mira &lt;Vale&gt;/u);
});

test("tasteprint HTML is static, self-contained, escaped, and visually complete", () => {
  const html = renderTasteprintHtml(sampleProfile(), {
    generatedAt: "2026-09-02T12:00:00.000Z",
  });

  assert.match(html, /Content-Security-Policy/u);
  assert.match(html, /connect-src 'none'/u);
  assert.match(html, /Shine On/u);
  assert.match(html, /aria-label="Tasteprint sections"/u);
  assert.match(html, /In this report/u);
  assert.match(html, /href="#taste-shape"/u);
  assert.match(html, /href="#listening-arc"/u);
  assert.match(html, /href="#listening-seasons"/u);
  assert.match(html, /href="#tracks-that-stay"/u);
  assert.match(html, /href="#listener-corrections"/u);
  assert.match(html, /href="#profile-evidence"/u);
  assert.match(html, /href="#playback-flow"/u);
  assert.match(html, /href="#provider-snapshot"/u);
  assert.match(html, /href="#interpretation-boundaries"/u);
  assert.match(html, /Year by year/u);
  assert.match(html, /What stayed\. What changed\./u);
  assert.match(html, /Artists across the years/u);
  assert.match(html, /Mara Vale/u);
  assert.match(html, /3 years, 2024 to 2026/u);
  assert.match(html, /Year to year/u);
  assert.match(html, /40% stayed/u);
  assert.match(html, /6 new in 2026&#39;s top 10/u);
  assert.match(html, /href="#continuity"/u);
  assert.match(html, /href="#listening-patterns"/u);
  assert.match(html, /Inside a listening stretch/u);
  assert.match(html, /Listening stretches/u);
  assert.match(html, /<h3>Echoes<\/h3>/u);
  assert.match(html, /id="back-to-back"/u);
  assert.match(html, /up to 4 in a row/u);
  assert.match(html, /2 runs/u);
  assert.match(html, /could be love, or repeat mode, or falling asleep/u);
  assert.match(html, /180 listening stretches/u);
  assert.match(html, /44\.4% contain 5 or more plays/u);
  assert.match(html, /Records you went deep on/u);
  assert.match(html, /Night Transit/u);
  assert.match(html, /8 tracks/u);
  assert.doesNotMatch(html, /Fictional archive preview/u);
  assert.match(
    html,
    /14 tracks matched across your two Spotify exports/u,
  );
  assert.match(
    html,
    /22 plays now count toward the same songs/u,
  );
  assert.match(
    html,
    /3 tracks with 5 plays could match more than one song, so they stay apart/u,
  );
  assert.match(html, /Your original history is unchanged/u);
  assert.match(html, /not always when you found it/u);
  assert.match(html, /Listening Pulse/u);
  assert.match(html, /id="listening-pulse"/u);
  assert.match(html, /2 months with listening/u);
  assert.match(html, /January 2026: 80 plays/u);
  assert.match(html, /February 2026: nothing in your history/u);
  assert.match(html, /not that you stopped listening/u);
  assert.match(html, /Listening Seasons/u);
  assert.match(html, /id="listening-seasons"/u);
  assert.match(html, /Three months at a time, in UTC/u);
  assert.match(
    html,
    /\.listening-seasons-panel \.panel-intro \{ margin: 12px 0 24px; \}/u,
  );
  assert.match(html, /<span>A leading artist<\/span><strong>North Window<\/strong>/u);
  assert.match(html, /<dt>A leading artist<\/dt><dd>North Window<\/dd>/u);
  assert.match(html, /Seasonal Signal/u);
  assert.match(html, /55 new/u);
  assert.match(html, /20 heard before/u);
  assert.match(html, /not your mood or what was happening in your life/u);
  assert.match(html, /Tracks that stay, go quiet, and come back/u);
  assert.match(html, /Wish You Were Here/u);
  assert.match(html, /Worth another listen/u);
  assert.match(html, /<h3>Time<\/h3>/u);
  assert.match(html, /Listening Time Machine/u);
  assert.match(html, /id="time-machine"/u);
  assert.match(html, /1 of 2 years has a song/u);
  assert.match(
    html,
    /2026 is still in Year by year, but no song stood out enough to pick/u,
  );
  assert.match(html, /at least 2 plays not skipped and 5 minutes/u);
  assert.match(html, /your song of 2024/u);
  assert.doesNotMatch(html, /PRIVATE_PROVIDER_ID/u);
  assert.match(html, /biggest in 2024/u);
  assert.doesNotMatch(html, /biggest in 2,024/u);
  assert.match(html, /Quiet for 90\+ days/u);
  assert.match(html, /Quiet Coordinates/u);
  assert.match(html, /quiet for 242 days/u);
  assert.match(html, /saved in your library/u);
  assert.match(html, /last play in your history, not today/u);
  assert.match(html, /Coming Back to Life/u);
  assert.match(html, /Back after 180\+ days away/u);
  assert.match(html, /Recurring Light/u);
  assert.match(html, /came back 3 times/u);
  assert.match(html, /longest time away 730 days/u);
  assert.match(html, /last back after 365 days/u);
  assert.doesNotMatch(html, /PRIVATE_RETURN_PROVIDER_ID/u);
  assert.match(html, /What you told me/u);
  assert.match(html, /id="listener-corrections"/u);
  assert.match(html, /you can undo them any time/u);
  assert.match(html, /<h3>You like<\/h3>/u);
  assert.match(html, /<h3>Keep out<\/h3>/u);
  assert.match(html, /&lt;Context-only track&gt;/u);
  assert.match(html, /Played for someone else &lt;not mine&gt;/u);
  assert.match(html, /Kept on purpose/u);
  assert.match(html, /How you listen/u);
  assert.match(html, /Picked yourself/u);
  assert.match(html, /Followed on/u);
  assert.match(html, /Played to the end/u);
  assert.match(html, /30%/u);
  assert.match(html, /60%/u);
  assert.match(html, /1,000 plays with a start reason/u);
  assert.match(html, /Percentages only count plays where Spotify recorded/u);
  assert.match(html, /Spotify&#39;s view|Spotify's view/u);
  assert.match(html, /The dark side of the moon/u);
  assert.match(html, /Mara Vale/u);
  assert.match(html, /&lt;\/strong&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  assert.doesNotMatch(html, /<script/u);
  assert.doesNotMatch(html, /https?:\/\//u);
  assert.doesNotMatch(html, /PROVIDER_PROSE_MUST_NOT_APPEAR/u);
  assert.doesNotMatch(html, new RegExp(privateEvidenceId, "u"));
});

test("tasteprint card is bounded, static, and explicit about review before sharing", () => {
  const html = renderTasteprintCardHtml(sampleProfile(), {
    generatedAt: "2026-09-02T12:00:00.000Z",
  });

  assert.match(html, /Content-Security-Policy/u);
  assert.match(html, /connect-src 'none'/u);
  assert.match(html, /data-artifact="moondog-tasteprint-card\/1"/u);
  assert.match(html, /Private listening recap/u);
  assert.match(html, /Mara Vale, shining on\./u);
  assert.match(html, /Shine On/u);
  assert.match(html, /Lately/u);
  assert.match(html, /North Window/u);
  assert.match(html, /Most played/u);
  assert.match(html, /&lt;\/strong&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  assert.match(html, /Read it before you share it/u);
  assert.match(html, /Check every artist, track, date, and number/u);
  assert.match(html, /2 of your own choices applied/u);
  assert.match(html, /Plays show attention, not love\./u);
  assert.doesNotMatch(html, /<script/u);
  assert.doesNotMatch(html, /https?:\/\//u);
  assert.doesNotMatch(html, /Context-only track/u);
  assert.doesNotMatch(html, /Played for someone else/u);
  assert.doesNotMatch(html, /Favorite Track/u);
  assert.doesNotMatch(html, /Mara Vale<\/strong><span>Favorited/u);
  assert.doesNotMatch(html, /PRIVATE PLAYLIST NAME/u);
  assert.doesNotMatch(html, /Provider Artist/u);
  assert.doesNotMatch(html, /PROVIDER_PROSE_MUST_NOT_APPEAR/u);
  assert.doesNotMatch(html, /evidence[_-]?id/iu);
  assert.doesNotMatch(html, /track[_-]?ref/iu);
  assert.doesNotMatch(html, new RegExp(privateEvidenceId, "u"));
  assert.doesNotMatch(html, /Users\/example/u);
});

test("history-only Tasteprint labels facets honestly and omits empty evidence sections", () => {
  const profile = sampleProfile();
  profile.strong_preferences = [];
  profile.listener_assertions = {
    active: [],
    preferences: [],
    avoids: [],
    retractions: 0,
  };
  profile.curated_preferences = {
    saved_tracks: [],
    playlist_anchors: [],
    followed_artists: [],
    saved_albums: [],
  };
  profile.search_intent = [];
  profile.genre_facets = [];
  profile.provider_signals = {
    artists: [],
    tracks: [],
    genres: [],
    highlights: [],
    metrics: [],
    interpretations: [],
  };

  const html = renderTasteprintHtml(profile, {
    generatedAt: "2026-09-02T12:00:00.000Z",
  });

  assert.match(
    html,
    /A reading of what you know by heart, what you play lately, one song for each year, your months, your seasons, who stayed and who changed, how you listen in a stretch, and songs worth another listen\./u,
  );
  assert.match(html, /<h2>Artists and genres<\/h2>/u);
  assert.match(html, /A summary, not a choice/u);
  assert.match(html, /<h3>Artists<\/h3>/u);
  assert.match(html, /Mara Vale/u);
  assert.match(html, /Tracks that stay/u);
  assert.doesNotMatch(html, /Kept on purpose/u);
  assert.doesNotMatch(html, /No choices yet|No artists or genres yet/u);
  assert.doesNotMatch(html, /Saved songs<\/h3>/u);
  assert.doesNotMatch(html, /On your playlists<\/h3>/u);
  assert.doesNotMatch(html, /Spotify&#39;s view|Spotify's view/u);
  assert.doesNotMatch(html, /href="#listener-corrections"/u);
  assert.doesNotMatch(html, /href="#provider-snapshot"/u);
  assert.doesNotMatch(html, /Spotify did not rank anything here/u);
});

test("partial provider snapshots render only populated provider panels", () => {
  const profile = sampleProfile();
  profile.provider_signals.artists = [];
  profile.provider_signals.tracks = [];
  profile.provider_signals.genres = [];
  profile.provider_signals.metrics = [];

  const html = renderTasteprintHtml(profile, {
    generatedAt: "2026-09-02T12:00:00.000Z",
  });

  assert.match(html, /Spotify&#39;s view|Spotify's view/u);
  assert.match(html, /<span>From Spotify<\/span>/u);
  assert.match(html, /Provider Highlight/u);
  assert.doesNotMatch(html, /<h3>Top artists<\/h3>/u);
  assert.doesNotMatch(html, /<h3>Top songs<\/h3>/u);
  assert.doesNotMatch(html, /Spotify did not rank anything here/u);
});

test("tasteprint artifact defaults to a private state directory and refuses overwrite", async (context) => {
  const temporary = await mkdtemp(path.join(tmpdir(), "moondog-tasteprint-"));
  context.after(() => rm(temporary, { recursive: true, force: true }));
  const generatedAt = "2026-09-02T12:00:00.000Z";
  const environment = { MOONDOG_STATE_HOME: temporary };

  const artifact = await writeTasteprintArtifact(sampleProfile(), {
    generatedAt,
    environment,
  });
  const contents = await readFile(artifact.path, "utf8");
  const fileMode = (await stat(artifact.path)).mode & 0o777;
  const directoryMode = (await stat(path.dirname(artifact.path))).mode & 0o777;

  assert.equal(path.dirname(artifact.path), path.join(temporary, "tasteprints"));
  assert.equal(fileMode, 0o600);
  assert.equal(directoryMode, 0o700);
  assert.equal(artifact.bytes, Buffer.byteLength(contents));
  assert.match(artifact.sha256, /^[a-f0-9]{64}$/u);
  await assert.rejects(
    () =>
      writeTasteprintArtifact(sampleProfile(), {
        generatedAt,
        environment,
      }),
    /output already exists/u,
  );
});

test("tasteprint card artifact uses a distinct private filename and format contract", async (context) => {
  const temporary = await mkdtemp(path.join(tmpdir(), "moondog-tasteprint-card-"));
  context.after(() => rm(temporary, { recursive: true, force: true }));
  const generatedAt = "2026-09-02T12:00:00.000Z";
  const environment = { MOONDOG_STATE_HOME: temporary };

  const artifact = await writeTasteprintArtifact(sampleProfile(), {
    generatedAt,
    environment,
    format: "card",
  });
  const contents = await readFile(artifact.path, "utf8");

  assert.equal(
    path.basename(artifact.path),
    "tasteprint-card-2026-09-02T12-00-00-000Z.html",
  );
  assert.equal(artifact.artifact_version, "moondog-tasteprint-card-artifact/1");
  assert.equal(artifact.artifact_format, "card");
  assert.equal((await stat(artifact.path)).mode & 0o777, 0o600);
  assert.match(contents, /data-artifact="moondog-tasteprint-card\/1"/u);
  await assert.rejects(
    () =>
      writeTasteprintArtifact(sampleProfile(), {
        generatedAt,
        environment,
        format: "card",
      }),
    /output already exists/u,
  );
  await assert.rejects(
    () =>
      writeTasteprintArtifact(sampleProfile(), {
        generatedAt,
        environment,
        format: "poster",
      }),
    /format must be full or card/u,
  );
});
