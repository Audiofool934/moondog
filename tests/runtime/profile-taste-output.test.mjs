import assert from "node:assert/strict";
import test from "node:test";

import { formatLocalResult } from "../../src/surfaces/cli/format-output.mjs";
import { buildTasteProfileModel } from "../../src/surfaces/cli/taste-profile-model.mjs";
import { projectListeningProfile } from "../../src/profile/listening-profile-projection.mjs";
import { createListeningHistoryProfileProjection } from "../../src/profile/spotify-archive-taste.mjs";

// The dates below are read where UTC is the listener's own time.
process.env.TZ = "UTC";

test("the Taste overview and import report count listening time and plays from the same eligible rows", () => {
  const track = { track_ref_id: "11111111-1111-4111-8111-111111111111", title: "Low Light", artist_credits: [{ name: "Silver Lamp" }] };
  const play = { track, event: { occurred_at: "2021-05-15T12:00:00.000Z", event_type: "play_observed", played_ms: 60000 } };
  const privatePlay = { track, event: { ...play.event, extensions: { "spotify.incognito_mode": true } } };
  const untimed = { track, event: { occurred_at: "2021-05-16T12:00:00.000Z", event_type: "play_observed" } };
  const profile = eventRows => createListeningHistoryProfileProjection(projectListeningProfile({ subjectId: track.track_ref_id, eventRows }).summary);
  const show = value => [buildTasteProfileModel(value).summaryLines.join("\n"), formatLocalResult("taste", value)];

  const mixed = profile([privatePlay, { ...play, moondog_suggestion_id: "host-pick" }, play, untimed]);
  assert.deepEqual([mixed.coverage.effective_listening_events, mixed.coverage.events_with_played_duration], [4, 3]);
  for (const text of show(mixed)) {
    assert.match(text, /2 plays · <0\.1 h · 1 track/u);
    assert.match(text, /Listening time is known for 1 of those plays/u);
    assert.match(text, /1 private-session play left out/u);
  }
  const [untimedView, untimedReport] = show(profile([privatePlay, untimed]));
  assert.match(untimedView, /1 play · 1 track · listening time unknown/u);
  assert.match(untimedReport, /- 1 play · 1 track\n/u);
  assert.doesNotMatch(untimedView + untimedReport, /0 h|<0\.1 h|0 min/u);

  const privateOnly = profile([privatePlay]);
  for (const text of show(privateOnly)) assert.match(text, /0 plays · 0 tracks/u);
  const collection = { ...privateOnly, coverage: { ...privateOnly.coverage, tracks_observed: 2 } };
  for (const text of show(collection)) {
    assert.match(text, /Apple Music library: 2 tracks/u);
    assert.doesNotMatch(text, /0 plays|0 h/u);
  }
  for (const text of show({ coverage: { listening_tracks: 2 } })) assert.doesNotMatch(text, /0 plays/u);
});

test("music imports retain platform labels and do not display missing duration or playback context as measured zero", () => {
  const output = formatLocalResult("taste", {
    coverage: { effective_listening_events: 1, events_with_played_duration: 0, listening_hours: 0,
      collection_sources: [{ label: "YouTube Music", tracks: 2 }] },
    listening_behavior: { repeat_tracks: [{ label: "Moon", play_count: 1, listening_minutes: 0 }],
      context: { direct_selection_starts: 0, start_reason_events: 0 } },
  });
  assert.match(output, /- 1 play\n/u);
  assert.match(output, /YouTube Music: 2 tracks/u);
  assert.match(output, /Moon · 1 play\n/u);
  assert.doesNotMatch(output, /0 min|How you listen|unknown|skip/u);
});

test("Taste identifies a leading artist even when they account for only two of ten plays", () => {
  const period = { event_count: 10, listening_minutes: 30 };
  const output = formatLocalResult("taste", {
    listening_behavior: {
      history_arc: [{ year: 2026, ...period, top_artist: { name: "North Quay", play_count: 2 } }],
      listening_seasons: { seasons: [{ key: "2026-Q3", ...period, leading_artist: { name: "North Quay", event_count: 2 } }] },
    },
  });
  assert.match(output, /2026 · 30 min, 10 plays, a leading artist was North Quay \(2 plays\)/u);
  assert.match(output, /2026 Q3 · 30 min, 10 plays, a leading artist was North Quay \(2 plays\)/u);
});

test("taste shows an Apple library snapshot separately from dated listening", () => {
  const profile = {
    coverage: { tracks_observed: 3, loved_or_favorited: 1, effective_listening_events: 0, listening_hours: 0, listening_tracks: 0 },
    source: { kind: "provider_library_snapshot", captured_at: "2026-08-24T21:37:31-07:00" },
    familiarity: [{ label: "Synthetic Alpha", play_count: 99 }],
  };
  const library = formatLocalResult("taste", profile);
  assert.match(library, /- Apple Music library: 3 tracks · 1 loved\n- Library as of 2026-08-25/u);
  assert.match(library, /A library shows what you keep, not every play/u);
  assert.doesNotMatch(library, /0 plays|0 h|0 tracks|99 plays|on repeat/u);

  const mixed = formatLocalResult("taste", { ...profile,
    coverage: { ...profile.coverage, effective_listening_events: 1, events_with_played_duration: 1, listening_tracks: 1 },
    listening_source: { listening_range: { earliest: "2024-01-01T03:00:00Z", latest: "2024-01-01T03:00:00Z" } },
  });
  assert.match(mixed, /- 1 play · <0\.1 h · 1 track\n- 2024-01-01 to 2024-01-01\n- Apple Music library: 3 tracks · 1 loved\n- Library as of 2026-08-25/u);
  assert.match(mixed, /Plays show attention, not love/u);

  const legacy = formatLocalResult("taste", { coverage: { listening_hours: 0, effective_listening_events: 1 } });
  assert.match(legacy, /- 1 play · 0 h\n/u);
});

test("taste labels saved songs, playlist entries and non-track collections without inventing a listening total", () => {
  const coverage = { effective_listening_events: 0, listening_hours: 0, listening_tracks: 0 };
  const collections = formatLocalResult("taste", { coverage: { ...coverage, collection_tracks: 2, saved_tracks: 1, playlist_memberships: 2,
    collection_sources: [{ label: "YouTube Music", tracks: 1 }, { label: "QQ\nMusic", tracks: 2 }] } });
  assert.match(collections, /2 songs across 2 services\n- YouTube Music: 1 track\n- QQ Music: 2 tracks\n- 1 saved track\n- 2 songs on your playlists/u);
  assert.doesNotMatch(collections, /0 plays|0 h|0 tracks|Apple Music|Library as of/u);
  const follows = formatLocalResult("taste", { coverage: { ...coverage, collection_sources: [
    { label: "Spotify", tracks: 0, saved_albums: 1, followed_artists: 2 },
  ] } });
  assert.match(follows, /- Spotify: 1 saved album · 2 followed artists/u);
  assert.doesNotMatch(follows, /0 plays|0 tracks|0 h/u);
});

test("taste output makes behavioral evidence readable without provider prose", () => {
  const evidenceId = "11111111-2222-4333-8444-555555555555";
  const output = formatLocalResult("taste", {
    coverage: {
      effective_listening_events: 1200,
      listening_hours: 75,
      listening_tracks: 340,
      cross_format_track_links: 14,
      cross_format_linked_events: 22,
      cross_format_ambiguous_tracks: 3,
      cross_format_ambiguous_events: 5,
      spotify_saved_tracks: 80,
      spotify_playlist_memberships: 120,
    },
    listening_behavior: {
      enduring_artists: [
        {
          name: "Mara Vale",
          play_count: 91,
          listening_minutes: 420,
          distinct_tracks: 17,
          evidence_id: evidenceId,
        },
      ],
      recent_artists: [
        {
          name: "North Window",
          play_count: 24,
          listening_minutes: 110,
          distinct_tracks: 6,
          evidence_id: evidenceId,
        },
      ],
      repeat_tracks: [
        {
          label: "Midnight Lines",
          artist_credit: "Mara Vale",
          play_count: 31,
          listening_minutes: 150,
          evidence_id: evidenceId,
        },
      ],
      recent_tracks: [],
      rediscovery_tracks: [
        {
          label: "Quiet Coordinates",
          artist_credit: "Sable Arcade",
          play_count: 18,
          listening_minutes: 92,
          quiet_days: 240,
          peak_year: 2024,
          rediscovery_signal: "saved-library state",
          evidence_id: evidenceId,
        },
      ],
      historical_return_tracks: [
        {
          label: "Recurring Light",
          artist_credit: "North Window",
          play_count: 8,
          listening_minutes: 32,
          return_count: 3,
          longest_gap_days: 730,
          latest_return_gap_days: 365,
          historical_return_signal: "historical attention only",
          evidence_id: evidenceId,
        },
      ],
      time_capsule_tracks: [
        {
          label: "First Light",
          artist_credit: "Early Artist",
          capsule_year: 2024,
          year_play_count: 8,
          year_engaged_play_count: 8,
          year_listening_minutes: 32,
          year_explicit_skips: 0,
          lifetime_play_count: 12,
          lifetime_listening_minutes: 48,
          representative_signal: "historical attention only",
          evidence_id: evidenceId,
        },
      ],
      back_to_back_tracks: [
        {
          label: "Fictional Echo",
          artist_credit: "Sequence Study",
          play_count: 9,
          maximum_consecutive_plays: 4,
          burst_count: 2,
          plays_in_bursts: 7,
          listening_minutes_in_bursts: 28,
          sequence_signal: "adjacent retained plays",
          evidence_id: evidenceId,
        },
      ],
      history_arc: [
        {
          year: 2026,
          event_count: 620,
          listening_minutes: 2_340,
          distinct_tracks: 190,
          first_observed_tracks: 75,
          top_artist: { name: "North Window" },
        },
      ],
      listening_seasons: {
        seasons: [
          {
            key: "2026-Q1",
            start_month: "2026-01",
            end_month: "2026-03",
            event_count: 126,
            listening_minutes: 292,
            distinct_tracks: 75,
            first_observed_tracks: 55,
            returning_tracks: 20,
            leading_artist: { name: "North Window" },
            signature_track: {
              label: "Seasonal Signal",
              artist_credit: "North Window",
            },
          },
          {
            key: "2026-Q2",
            start_month: "2026-04",
            end_month: "2026-06",
            event_count: 0,
          },
        ],
      },
      context: {
        recent_window_days: 90,
        reference_date: "2026-08-24T22:30:00.000Z",
        effective_events_profiled: 1_197,
        start_reason_events: 1_000,
        direct_selection_starts: 300,
        trackdone_starts: 600,
        end_reason_events: 1_000,
        trackdone_endings: 800,
        skip_state_events: 1_000,
        explicit_skips: 100,
        shuffle_state_events: 1_000,
        shuffle_events: 250,
        offline_state_events: 1_000,
        offline_events: 20,
        incognito_events_excluded: 3,
        rediscovery_quiet_days: 90,
        historical_return_minimum_gap_days: 180,
        back_to_back_minimum_consecutive_plays: 2,
      },
    },
    strong_preferences: [
      {
        label: "Mara Vale",
        signal: "Favorited",
        evidence_id: evidenceId,
      },
    ],
    listening_source: {
      listening_range: {
        earliest: "2024-01-01T00:00:00.000Z",
        latest: "2026-08-30T00:00:00.000Z",
      },
    },
    limitations: ["Play count supports familiarity, not liking."],
    provider_signals: {
      interpretations: [
        {
          text: "PROVIDER_PROSE_MUST_NOT_APPEAR",
        },
      ],
    },
  });

  assert.match(output, /# Your listening, so far/u);
  assert.match(output, /- 1,200 plays · 75 h · 340 tracks/u);
  assert.match(output, /14 tracks matched across your two Spotify exports/u);
  assert.match(output, /3 tracks kept apart because the match was unclear/u);
  assert.match(output, /3 private-session plays left out/u);
  assert.match(output, /## Shine On\n\n\*Top artists across your recorded history\*/u);
  assert.match(output, /90 days ending 2026-08-24 \(UTC\)/u);
  assert.match(output, /2026 · 39 h, 620 plays, 190 tracks, 75 new, a leading artist was North Window/u);
  assert.match(output, /2026 Q1 · 4.9 h, 126 plays, 55 new, a leading artist was North Window, top song Seasonal Signal - North Window/u);
  assert.match(output, /2026 Q2 · nothing in your history/u);
  assert.match(output, /## Time\n\n\*The years, one track each\*\n\n- 2024  First Light - Early Artist · 8 plays that year/u);
  assert.match(output, /## Wish You Were Here\n\n\*Frequent plays followed by 90\+ days without a recorded play · History through 2026-08-24 \(UTC\)\*/u);
  assert.match(output, /Quiet Coordinates - Sable Arcade · 18 plays, 92 min · quiet for 240 days, biggest in 2024, saved in your library/u);
  assert.match(output, /## Coming Back to Life/u);
  assert.match(output, /Recurring Light - North Window · 8 plays, 32 min · came back 3 times, longest time away 730 days/u);
  assert.match(output, /## Echoes/u);
  assert.match(output, /Fictional Echo - Sequence Study · 9 plays · up to 4 in a row, 2 separate runs/u);
  assert.match(output, /## Most played/u);
  assert.match(output, /Songs you picked yourself: 30% \(300 of 1,000\)/u);
  assert.match(output, /Offline: 2% \(20 of 1,000\)/u);
  assert.match(output, /## Kept on purpose\n\n- Mara Vale · favorited/u);
  assert.match(output, /## The dark side of the moon/u);
  assert.match(output, /Plays show attention, not love/u);
  assert.doesNotMatch(output, new RegExp(evidenceId, "u"));
  assert.doesNotMatch(output, /PROVIDER_PROSE_MUST_NOT_APPEAR/u);
});
