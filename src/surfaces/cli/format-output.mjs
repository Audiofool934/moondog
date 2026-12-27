import { N_, intlLocale, screenTranslator } from "../../i18n/index.mjs";
import { importHistoryStrings } from "../../i18n/import-history.mjs";
import { recentListeningPeriod, recordedHistoryThrough } from "./taste-period.mjs";
import { importSourcePage, listenerDay, utcDay } from "../import-source-history.mjs";

export function sanitizeTerminalText(value) {
  return String(value)
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .replace(/[\u202a-\u202e\u2066-\u2069]/gi, "");
}

function words(value) {
  return String(value ?? "unknown").replaceAll("_", " ");
}

function importChanges(preview, receipt, tr, locale) {
  if (preview.kind === "library") {
    const labels = importHistoryStrings(locale);
    if (receipt.legacy_unclassified) return labels.appleLegacyMedia;
    const summary = receipt.already_imported ? tr("You've imported this library before, so nothing changed.") : tr.n(receipt.library_tracks ?? preview.tracks,
      "Saved {count} song from your library. A library shows what you keep, not when you played it, so no plays were added.",
      "Saved {count} songs from your library. A library shows what you keep, not when you played it, so no plays were added.");
    return receipt.excluded_non_music > 0 ? `${summary}\n${labels.appleNonMusic} ${tr.number(receipt.excluded_non_music)}` : summary;
  }
  const inserted = receipt.inserted_events ?? 0;
  const duplicates = receipt.duplicate_events ?? 0;
  const upgraded = receipt.upgraded_recording_events ?? 0;
  const superseded = receipt.superseded_events ?? 0;
  const mirrored = receipt.mirrored_events ?? 0;
  const evidence = receipt.inserted_profile_evidence ?? 0;
  const counts = [];
  if (!inserted && !superseded && !mirrored && !evidence && !upgraded) counts.push(tr("Already up to date. There was nothing new in this one."));
  if (superseded || mirrored) {
    const delta = receipt.effective_event_delta ?? inserted - superseded - mirrored;
    if (inserted) counts.push(tr.n(inserted, "Saved {count} new listening record.", "Saved {count} new listening records."));
    counts.push(delta === 0 ? tr("The profile's play count is unchanged.")
      : delta > 0 ? tr.n(delta, "The profile has {count} more play.", "The profile has {count} more plays.")
      : tr.n(-delta, "The profile has {count} fewer play after reconciling overlaps.", "The profile has {count} fewer plays after reconciling overlaps."));
  } else if (inserted) {
    counts.push(tr.n(inserted, "{count} new play.", "{count} new plays."));
  }
  if (duplicates && !upgraded) counts.push(tr.n(duplicates, "Skipped {count} duplicate record.", "Skipped {count} duplicate records."));
  if (evidence) {
    const items = preview.library
      ? tr.n(evidence, "{count} saved song, album, follow, playlist entry, or Spotify top pick.", "{count} saved songs, albums, follows, playlist entries, and Spotify top picks.")
      : tr.n(evidence, "{count} saved song, follow, or playlist entry.", "{count} saved songs, follows, or playlist entries.");
    counts.push(counts.length ? tr("Also {items}", { items }) : items);
  }
  if (upgraded) {
    const labels = importHistoryStrings(locale);
    const numbers = new Intl.NumberFormat(intlLocale(locale));
    counts.push([!inserted && !superseded && !mirrored && `${labels.playChange} ${numbers.format(0)}`,
      duplicates && `${labels.duplicates} ${numbers.format(duplicates)}`,
      `${labels.recordingMatches} ${numbers.format(upgraded)}`].filter(Boolean).join(" · "));
  }
  const paragraphs = [counts.join(" ")];
  if (superseded) paragraphs.push(tr.n(superseded, "Reconciled {count} overlapping record, keeping the more detailed listening evidence.",
    "Reconciled {count} overlapping records, keeping the more detailed listening evidence."));
  if (mirrored) paragraphs.push(tr.n(mirrored, "{count} play was already here from another service, so it counts once.",
    "{count} plays were already here from another service, so they count once."));
  return paragraphs.join("\n\n");
}

/** The rows of an import that couldn't be used, from its bundle's or receipt's own counts. */
export const leftOutRecords = ({ excluded_records: excluded }) => (excluded?.non_music ?? 0) + (excluded?.unidentified ?? 0);
export const leftOutLine = (count) => `- Left out ${count === 1 ? "1 podcast, video, or incomplete entry" : `${count} podcasts, videos, or incomplete entries`}`;

/** The result of one confirmed import, in the listener's language. The caller supplies its own heading. */
export function formatImportReceipt(preview, receipt, tr = screenTranslator("en"), locale = tr.locale) {
  const dates = [];
  if (preview.kind !== "library" && preview.kind !== "collection") {
    const { earliest_occurred_at = preview.earliestListeningAt, latest_occurred_at = preview.latestListeningAt } = receipt;
    const first = utcDay(earliest_occurred_at), last = utcDay(latest_occurred_at);
    if (first && last && first <= last) dates.push(first === last ? tr("Listening on {date} (UTC).", { date: first })
      : tr("Listening from {first} to {last} (UTC).", { first, last }));
  }
  const imported = utcDay(receipt.imported_at);
  const original = receipt.already_imported ? utcDay(receipt.first_imported_at) : null;
  if (original) dates.push(tr("First import recorded on {date} (UTC).", { date: original }));
  if (imported && imported !== original) dates.push(receipt.already_imported
    ? tr("Checked on {date} (UTC).", { date: imported }) : tr("Imported on {date} (UTC).", { date: imported }));
  return [importChanges(preview, receipt, tr, locale), dates.join(" ")].filter(Boolean).join("\n\n");
}

function formatSource(source, tr) {
  if (!source.latest) return `- ${tr("Apple Music library: not imported")}`;
  return [
    `- ${tr("Apple Music library: {tracks} and {playlists}, as of {date}", {
      tracks: tr.n(source.latest.tracks, "{count} track", "{count} tracks"),
      playlists: tr.n(source.latest.playlists, "{count} playlist", "{count} playlists"),
      date: String(source.latest.captured_at).slice(0, 10) })}`,
    source.semantics?.complete_listening_history_available
      ? `- ${tr("Includes a full listening history")}`
      : `- ${tr("A library shows what you keep, not every play")}`,
  ].join("\n");
}

const serviceNames = {
  spotify: "Spotify",
  listenbrainz: "ListenBrainz",
  lastfm: "Last.fm",
  apple_music: "Apple Music",
  youtube_music: "YouTube Music",
  qq_music: "QQ Music",
  netease: "NetEase Music",
};

function formatProfile(profile, tr) {
  if (profile.state !== "ready") {
    return `- ${profile.reason ? tr("Not ready yet: {reason}", { reason: profile.reason }) : tr("Not ready yet")}\n- ${tr("`/import` brings in your history")}`;
  }
  const lines = [];
  const listening = [
    Number.isInteger(profile.effective_listening_events) ? tr.n(profile.effective_listening_events, "{count} play", "{count} plays") : null,
    typeof profile.listening_hours === "number" && profile.listening_hours > 0 ? tr("{hours} h", { hours: tr.number(profile.listening_hours) }) : null,
    Array.isArray(profile.listening_sources) && profile.listening_sources.length > 0
      ? tr("from {services}", { services: profile.listening_sources.map((source) => source === "local" ? tr("Local music") : serviceNames[source] ?? words(source)).join(", ") })
      : null,
  ].filter(Boolean);
  if (listening.length > 0) lines.push(`- ${listening.join(" · ")}`);
  if (Number.isInteger(profile.spotify_profile_evidence) && profile.spotify_profile_evidence > 0) {
    lines.push(`- ${tr.n(profile.spotify_profile_evidence, "{count} saved song, follow, or playlist entry from Spotify", "{count} saved songs, follows, and playlist entries from Spotify")}`);
  }
  return lines.join("\n");
}

export function safeInlineText(value) {
  return sanitizeTerminalText(value ?? "")
    .replace(/\\/gu, "\\\\")
    .replace(/([`*_[\]<>])/gu, "\\$1")
    .replace(/\s+/gu, " ")
    .trim();
}

export function formatListeningTime(minutes, tr) {
  if (!Number.isFinite(minutes) || minutes < 0) return tr("unknown duration");
  if (minutes < 120) return tr("{minutes} min", { minutes: Math.round(minutes) });
  return tr("{hours} h", { hours: tr.number(Math.round((minutes / 60) * 10) / 10) });
}

export function formatListeningHours(coverage, tr) {
  const hours = coverage.listening_hours;
  if (!Number.isFinite(hours) || hours < 0) return null;
  // The profile rounds hours to tenths even when it has a recorded duration.
  const amount = hours === 0 && coverage.events_with_played_duration > 0 ? `<${tr.number(0.1)}` : tr.number(hours);
  return tr("{hours} h", { hours: amount });
}

function plays(value, tr) { return tr.n(value, "{count} play", "{count} plays"); }
function tracks(value, tr) { return tr.n(value, "{count} track", "{count} tracks"); }

export function profiledListeningMetrics(profile, tr) {
  const coverage = profile?.coverage ?? {};
  const total = coverage.effective_listening_events;
  const playCount = coverage.profiled_listening_events ?? total;
  const sourceTimed = coverage.events_with_played_duration;
  let timedCount = profile?.listening_behavior?.context?.profiled_events_with_played_duration;
  // Older summaries count durations across the whole source. With exclusions, a partial
  // source count cannot tell how many of the listener's profiled plays have a duration.
  if (timedCount == null) {
    if (playCount === 0 || sourceTimed === 0) timedCount = 0;
    else if (playCount === total) timedCount = sourceTimed;
    else if (Number.isSafeInteger(total) && sourceTimed === total) timedCount = playCount;
  }
  const hours = timedCount === 0 ? null : formatListeningHours({
    listening_hours: coverage.listening_hours, events_with_played_duration: timedCount,
  }, tr);
  return { playCount, timedCount, hours };
}

export function collectionCoverageLines(coverage = {}, tr = screenTranslator("en")) {
  const positive = value => Number.isSafeInteger(value) && value > 0;
  const lines = [];
  if (positive(coverage.tracks_observed)) {
    const count = tracks(coverage.tracks_observed, tr);
    const loved = coverage.loved_or_favorited;
    lines.push(Number.isSafeInteger(loved) && loved >= 0
      ? tr("Apple Music library: {tracks} · {loved} loved", { tracks: count, loved: tr.number(loved) })
      : tr("Apple Music library: {tracks}", { tracks: count }));
  }
  const sources = coverage.collection_sources ?? [];
  const services = new Set(sources.filter(source => positive(source.tracks)).map(source => source.label));
  if (services.size > 1 && positive(coverage.collection_tracks)) {
    lines.push(tr("{songs} across {count} services", { songs: tr.n(coverage.collection_tracks, "{count} song", "{count} songs"), count: services.size }));
  }
  for (const source of sources) {
    const details = [];
    if (positive(source.tracks)) details.push(tracks(source.tracks, tr));
    if (positive(source.saved_albums)) details.push(tr.n(source.saved_albums, "{count} saved album", "{count} saved albums"));
    if (positive(source.followed_artists)) details.push(tr.n(source.followed_artists, "{count} followed artist", "{count} followed artists"));
    if (details.length) lines.push(`${safeInlineText(source.label)}: ${details.join(" · ")}`);
  }
  const saved = coverage.saved_tracks ?? coverage.spotify_saved_tracks;
  if (positive(saved)) lines.push(tr.n(saved, "{count} saved track", "{count} saved tracks"));
  const memberships = coverage.playlist_memberships ?? coverage.spotify_playlist_memberships;
  if (positive(memberships)) lines.push(tr.n(memberships, "{count} song on your playlists", "{count} songs on your playlists"));
  if (!lines.length && positive(coverage.collection_tracks)) lines.push(tracks(coverage.collection_tracks, tr));
  return lines;
}

function formatArtistSignal(item, tr) {
  const details = [];
  if (Number.isInteger(item.play_count)) details.push(plays(item.play_count, tr));
  if (Number.isFinite(item.listening_minutes)) details.push(formatListeningTime(item.listening_minutes, tr));
  if (Number.isInteger(item.distinct_tracks)) details.push(tracks(item.distinct_tracks, tr));
  return `- ${safeInlineText(item.name)}${details.length > 0 ? ` · ${details.join(", ")}` : ""}`;
}

function formatTrackSignal(item, tr) {
  const label = safeInlineText(item.label);
  const artist = safeInlineText(item.artist_credit);
  const details = [];
  if (Number.isInteger(item.play_count)) details.push(plays(item.play_count, tr));
  if (Number.isFinite(item.listening_minutes)) details.push(formatListeningTime(item.listening_minutes, tr));
  return `- ${label}${artist ? ` - ${artist}` : ""}${details.length > 0 ? ` · ${details.join(", ")}` : ""}`;
}

// Attention alone is the default reading, so only stronger evidence is worth naming.
const signalPhrases = {
  "historical attention only": () => null,
  "saved-library state": tr => tr("saved in your library"),
  "private playlist curation": tr => tr("on one of your playlists"),
  "explicit listener preference": tr => tr("you said you like it"),
};

function signalPhrase(value, tr) {
  const text = safeInlineText(value);
  if (!text) return null;
  return Object.hasOwn(signalPhrases, text) ? signalPhrases[text](tr) : text;
}

function withDetails(base, details) {
  const present = details.filter(Boolean);
  return `${base}${present.length > 0 ? ` · ${present.join(", ")}` : ""}`;
}

function formatRediscoveryTrack(item, tr) {
  return withDetails(formatTrackSignal(item, tr), [
    Number.isInteger(item.quiet_days) ? tr.n(item.quiet_days, "quiet for {count} day", "quiet for {count} days") : null,
    Number.isInteger(item.peak_year) ? tr("biggest in {year}", { year: item.peak_year }) : null,
    signalPhrase(item.rediscovery_signal, tr),
  ]);
}

function formatHistoricalReturnTrack(item, tr) {
  return withDetails(formatTrackSignal(item, tr), [
    Number.isInteger(item.return_count)
      ? item.return_count === 1 ? tr("came back once") : tr.n(item.return_count, "came back {count} time", "came back {count} times")
      : null,
    Number.isInteger(item.longest_gap_days) ? tr.n(item.longest_gap_days, "longest time away {count} day", "longest time away {count} days") : null,
    signalPhrase(item.historical_return_signal, tr),
  ]);
}

function formatBackToBackTrack(item, tr) {
  return withDetails(formatTrackSignal(item, tr), [
    Number.isInteger(item.maximum_consecutive_plays) ? tr("up to {count} in a row", { count: tr.number(item.maximum_consecutive_plays) }) : null,
    Number.isInteger(item.burst_count) && item.burst_count > 1 ? tr("{count} separate runs", { count: tr.number(item.burst_count) }) : null,
  ]);
}

function formatTimeCapsuleTrack(item, tr) {
  const label = safeInlineText(item.label);
  const artist = safeInlineText(item.artist_credit);
  return withDetails(
    `- ${Number.isInteger(item.capsule_year) ? item.capsule_year : tr("Unknown year")}  ${label}${artist ? ` - ${artist}` : ""}`,
    [
      Number.isInteger(item.year_play_count) ? tr.n(item.year_play_count, "{count} play that year", "{count} plays that year") : null,
      signalPhrase(item.representative_signal, tr),
    ],
  );
}

function formatLeadingArtist(name, playCount, tr) {
  const artist = safeInlineText(name);
  if (!artist) return null;
  const label = tr("a leading artist was {artist}", { artist });
  return Number.isInteger(playCount) ? `${label} (${plays(playCount, tr)})` : label;
}

function formatHistoryArc(item, tr) {
  const details = [];
  if (Number.isFinite(item.listening_minutes)) details.push(formatListeningTime(item.listening_minutes, tr));
  if (Number.isInteger(item.event_count)) details.push(plays(item.event_count, tr));
  if (Number.isInteger(item.distinct_tracks)) details.push(tracks(item.distinct_tracks, tr));
  if (Number.isInteger(item.first_observed_tracks) && item.first_observed_tracks > 0) {
    details.push(tr("{count} new", { count: tr.number(item.first_observed_tracks) }));
  }
  const artist = formatLeadingArtist(item.top_artist?.name, item.top_artist?.play_count, tr);
  if (artist) details.push(artist);
  return `- ${Number.isInteger(item.year) ? item.year : tr("Unknown year")}${details.length > 0 ? ` · ${details.join(", ")}` : ""}`;
}

function formatListeningSeason(item, tr) {
  const key = safeInlineText(item.key).replace("-", " ");
  if (!Number.isInteger(item.event_count) || item.event_count === 0) {
    return `- ${key || tr("Unknown season")} · ${tr("nothing in your history")}`;
  }
  const signature = safeInlineText(item.signature_track?.label);
  const signatureArtist = safeInlineText(item.signature_track?.artist_credit);
  return withDetails(`- ${key || tr("Unknown season")}`, [
    Number.isFinite(item.listening_minutes) ? formatListeningTime(item.listening_minutes, tr) : null,
    plays(item.event_count, tr),
    Number.isInteger(item.first_observed_tracks) && item.first_observed_tracks > 0
      ? tr("{count} new", { count: tr.number(item.first_observed_tracks) }) : null,
    formatLeadingArtist(item.leading_artist?.name, item.leading_artist?.event_count, tr),
    signature ? tr("top song {song}", { song: `${signature}${signatureArtist ? ` - ${signatureArtist}` : ""}` }) : null,
  ]);
}

function formatListenerAssertion(item, tr) {
  const label = safeInlineText(item.label);
  const artist = safeInlineText(item.artist_credit);
  const target = artist ? `${label} - ${artist}` : label;
  const note = safeInlineText(item.note);
  const entity = item.entity_type === "track" ? tr("track") : item.entity_type === "artist" ? tr("artist") : safeInlineText(item.entity_type);
  return `- ${item.stance === "avoid" ? tr("Keep out") : tr("Like")}${entity ? ` (${entity})` : ""}: ${target}${
    note ? ` · "${note}"` : ""
  } · ${safeInlineText(item.correction_id)}`;
}

function appendTasteSection(lines, title, values, formatter, subtitle) {
  if (!Array.isArray(values) || values.length === 0) return;
  lines.push("", `## ${title}`, "", ...(subtitle ? [`*${subtitle}*`, ""] : []), ...values.map(formatter));
}

function formatBehaviorContextLine(value, total, label, tr) {
  if (!Number.isInteger(value) || total === 0) return null;
  const validTotal = Number.isInteger(total) && total >= value && total > 0;
  if (!validTotal) return `- ${label}: ${tr.number(value)}`;
  const share = Math.round((value / total) * 100);
  return `- ${label}: ${tr("{share}% ({count} of {total})", { share, count: tr.number(value), total: tr.number(total) })}`;
}

// Section names are Pink Floyd titles and stay as they are; their subtitles are translated.
function formatTaste(profile, tr) {
  const coverage = profile.coverage ?? {};
  const { playCount, timedCount, hours } = profiledListeningMetrics(profile, tr);
  const durationUnavailable = timedCount === 0;
  const listeningSignal = (formatter) => (item) => formatter(durationUnavailable ? { ...item, listening_minutes: undefined } : item, tr);
  const signal = (formatter) => (item) => formatter(item, tr);
  const behavior = profile.listening_behavior ?? {};
  const context = behavior.context ?? {};
  const listeningRange = profile.listening_source?.listening_range;
  const range =
    typeof listeningRange?.earliest === "string" &&
    typeof listeningRange?.latest === "string"
      ? tr("{first} to {last}", { first: listenerDay(listeningRange.earliest), last: listenerDay(listeningRange.latest) })
      : null;
  const oneOff = profile.preview_source?.persistent_import === false;
  const lines = [
    `# ${tr("Your listening, so far")}`,
    "",
    oneOff
      ? tr("A one-off reading of the file you chose. Nothing was saved to your profile.")
      : tr("Read from your own files. It stays on this machine."),
    "",
    `## ${tr("What I'm reading from")}`,
    "",
  ];
  const summary = [
    Number.isInteger(playCount) ? plays(playCount, tr) : null,
    hours,
    Number.isInteger(coverage.listening_tracks) ? tracks(coverage.listening_tracks, tr) : null,
  ].filter(Boolean);
  const collection = collectionCoverageLines(coverage, tr);
  const collectionOnly = playCount === 0 && collection.length > 0;
  if (summary.length > 0 && !collectionOnly) lines.push(`- ${summary.join(" · ")}`);
  if (range) lines.push(`- ${range}`);
  lines.push(...collection.map(line => `- ${line}`));
  const snapshotDate = coverage.tracks_observed > 0 && listenerDay(profile.source?.captured_at);
  if (snapshotDate) lines.push(`- ${tr("Library as of {date}", { date: snapshotDate })}`);
  if (timedCount > 0 && timedCount < playCount) {
    lines.push(`- ${tr("Listening time is known for {count} of those plays", { count: tr.number(timedCount) })}`);
  }
  if (Number.isInteger(coverage.cross_format_track_links) && coverage.cross_format_track_links > 0) {
    lines.push(`- ${tr.n(coverage.cross_format_track_links, "{count} track matched across your two Spotify exports", "{count} tracks matched across your two Spotify exports")}`);
  }
  if (Number.isInteger(coverage.cross_format_ambiguous_tracks) && coverage.cross_format_ambiguous_tracks > 0) {
    lines.push(`- ${tr.n(coverage.cross_format_ambiguous_tracks, "{count} track kept apart because the match was unclear", "{count} tracks kept apart because the match was unclear")}`);
  }
  if (Number.isInteger(context.incognito_events_excluded) && context.incognito_events_excluded > 0) {
    lines.push(`- ${tr.n(context.incognito_events_excluded, "{count} private-session play left out", "{count} private-session plays left out")}`);
  }

  appendTasteSection(lines, tr("What you told me"), profile.listener_assertions?.active, signal(formatListenerAssertion));
  const recentPeriod = recentListeningPeriod(profile, tr);
  appendTasteSection(lines, "Shine On", behavior.enduring_artists, listeningSignal(formatArtistSignal),
    tr("Top artists across your recorded history"));
  appendTasteSection(lines, tr("Lately"), behavior.recent_artists, listeningSignal(formatArtistSignal), recentPeriod);
  appendTasteSection(lines, tr("Year by year"), behavior.history_arc, listeningSignal(formatHistoryArc));
  const listeningSeasons = behavior.listening_seasons?.seasons;
  appendTasteSection(lines, tr("Seasons"), Array.isArray(listeningSeasons) ? listeningSeasons.slice(-12) : [],
    listeningSignal(formatListeningSeason),
    tr("Your last twelve quarters. \"New\" means new to your history, not necessarily new to you."));
  appendTasteSection(lines, "Time", behavior.time_capsule_tracks, signal(formatTimeCapsuleTrack), tr("The years, one track each"));
  const quietSongs = Number.isInteger(context.rediscovery_quiet_days)
    ? tr("Frequent plays followed by {count}+ days without a recorded play", { count: context.rediscovery_quiet_days })
    : tr("Gone quiet");
  appendTasteSection(lines, "Wish You Were Here", behavior.rediscovery_tracks, signal(formatRediscoveryTrack),
    `${quietSongs} · ${recordedHistoryThrough(profile, tr)}`);
  appendTasteSection(lines, "Coming Back to Life", behavior.historical_return_tracks, signal(formatHistoricalReturnTrack),
    Number.isInteger(context.historical_return_minimum_gap_days)
      ? tr("Songs that found their way back after {count}+ days away", { count: context.historical_return_minimum_gap_days })
      : tr("Songs that found their way back after long gaps"));
  appendTasteSection(lines, "Echoes", behavior.back_to_back_tracks, signal(formatBackToBackTrack), tr("Songs you played again right away"));
  appendTasteSection(lines, tr("Most played"), behavior.repeat_tracks, listeningSignal(formatTrackSignal));
  appendTasteSection(lines, tr("Recently"), behavior.recent_tracks, listeningSignal(formatTrackSignal), recentPeriod);

  const behaviorContextLines = [
    formatBehaviorContextLine(context.direct_selection_starts, context.start_reason_events, tr("Songs you picked yourself"), tr),
    formatBehaviorContextLine(context.trackdone_starts, context.start_reason_events, tr("Songs that followed on"), tr),
    formatBehaviorContextLine(context.trackdone_endings, context.end_reason_events, tr("Played to the end"), tr),
    formatBehaviorContextLine(context.explicit_skips, context.skip_state_events, tr("Skipped"), tr),
    formatBehaviorContextLine(context.shuffle_events, context.shuffle_state_events, tr("On shuffle"), tr),
    formatBehaviorContextLine(context.offline_events, context.offline_state_events, tr("Offline"), tr),
  ].filter(Boolean);
  if (behaviorContextLines.length > 0) {
    lines.push("", `## ${tr("How you listen")}`, "", ...behaviorContextLines);
  }

  if (Array.isArray(profile.strong_preferences) && profile.strong_preferences.length > 0) {
    lines.push("", `## ${tr("Kept on purpose")}`, "",
      ...profile.strong_preferences.map((item) => `- ${safeInlineText(item.label)} · ${safeInlineText(item.signal).toLowerCase()}`));
  }

  lines.push(
    "",
    "## The dark side of the moon",
    "",
    `*${tr("What this reading can't see")}*`,
    "",
    `- ${collectionOnly ? tr("A library shows what you keep, not every play")
      : tr("Plays show attention, not love. A song can be on repeat because it was stuck in your head.")}`,
    ...(behaviorContextLines.length > 0 ? [`- ${tr("A skip is a moment, not a verdict.")}`] : []),
    ...((behavior.history_arc ?? []).length > 0 || (listeningSeasons ?? []).length > 0
      ? [`- ${tr("Years and seasons follow UTC, so a late night can land on the next day.")}`,
        `- ${tr("A quiet stretch means no history was kept, not that you stopped listening.")}`]
      : []),
    `- ${tr("If something here is wrong, open the song or artist in /taste and tell me.")}`,
    "",
    oneOff
      ? tr("Add `--json` to the same `--from` command for the full data.")
      : tr("For the full data with evidence IDs, run `moondog taste --json`."),
  );
  return lines.join("\n");
}

function formatMemory(memory, tr) {
  const lines = [];
  if (Number.isInteger(memory.sessions)) {
    lines.push(
      `- ${tr.n(memory.sessions, "{count} conversation saved on this machine", "{count} conversations saved on this machine")}`,
      `- ${tr.n(memory.active_memories, "{count} thing I remember about you", "{count} things I remember about you")}`,
    );
    if (memory.reflection?.pending_episodes > 0) {
      lines.push(`- ${tr.n(memory.reflection.pending_episodes, "{count} recent moment I haven't thought over yet", "{count} recent moments I haven't thought over yet")}`);
    }
  } else {
    lines.push(`- ${words(memory.state)}`);
  }
  lines.push(
    "",
    tr("I keep what you tell me in conversation apart from your music profile."),
    tr("I only remember something for good when you say it plainly, or when you ask with `/remember`."),
    tr("`/forget <id>` removes it."),
  );
  if (Array.isArray(memory.memories) && memory.memories.length > 0) {
    lines.push("", `## ${tr("What I remember")}`, "",
      ...memory.memories.map((entry) => `- ${entry.text} · ${entry.kind} · \`${entry.memory_id}\``));
  }
  if (Array.isArray(memory.recent_episodes) && memory.recent_episodes.length > 0) {
    lines.push("", `## ${tr("Lately")}`, "",
      ...memory.recent_episodes.map((episode) => `- ${String(episode.occurred_at).slice(0, 10)} · ${episode.summary}`));
  }
  if (Array.isArray(memory.recent_sessions) && memory.recent_sessions.length > 0) {
    lines.push("", `## ${tr("Recent conversations")}`, "",
      ...memory.recent_sessions.map((session) => {
        const userTurns = session.turns.filter((turn) => turn.role === "user").map((turn) => turn.text).join(" / ");
        return `- ${String(session.started_at).slice(0, 10)} · ${userTurns}`;
      }));
  }
  return lines.join("\n");
}

function formatReflectionProposal(proposal) {
  const evidence = proposal.episode_ids.map((id) => `\`${id}\``).join(", ");
  if (proposal.action === "candidate_memory") {
    return `- [memory/${proposal.assertion_mode}/${proposal.confidence}] ${proposal.statement}\n  Evidence: ${evidence}\n  Why: ${proposal.rationale}`;
  }
  if (proposal.action === "candidate_music_profile") {
    return `- [music-profile/${proposal.direction}/${proposal.confidence}] ${proposal.dimension}: ${proposal.value}\n  Evidence: ${evidence}\n  Why: ${proposal.rationale}`;
  }
  if (proposal.action === "candidate_skill") {
    return `- [learned-skill/${proposal.assertion_mode}/${proposal.confidence}] ${proposal.name}: ${proposal.description}\n  Evidence: ${evidence}\n  Why: ${proposal.rationale}`;
  }
  return `- [ignore] ${proposal.reason}\n  Episodes: ${evidence}`;
}

export function formatMemoryReflection(value) {
  if (value.state === "no_work") {
    return "Memory Agent: no unprocessed episodes.";
  }
  if (value.state === "busy") {
    return `Memory Agent: another reflection is running (${value.active_run?.run_id ?? "unknown"}).`;
  }
  const counts = value.counts ?? {};
  const dryRun = value.state === "dry_run";
  const lines = [
    `# Memory reflection ${value.state}`,
    "",
    `- Run: \`${value.run_id}\``,
    `- Proposals: ${counts.proposals ?? value.proposals?.length ?? 0}`,
    `- ${dryRun ? "Would promote durable memories" : "Durable memories promoted"}: ${counts.promoted_memories ?? 0}`,
    `- ${dryRun ? "Would create durable memories" : "New durable memories"}: ${counts.created_memories ?? 0}`,
    `- ${dryRun ? "Would promote learned practices" : "Learned practices promoted"}: ${counts.promoted_skills ?? 0}`,
    `- ${dryRun ? "Would create learned practices" : "New learned practices"}: ${counts.created_skills ?? 0}`,
    `- ${dryRun ? "Would become candidate episodes" : "Candidate episodes"}: ${counts.candidate_episodes ?? 0}`,
    `- ${dryRun ? "Would ignore episodes" : "Ignored episodes"}: ${counts.ignored_episodes ?? 0}`,
  ];
  if (Array.isArray(value.proposals) && value.proposals.length > 0) {
    lines.push(
      "",
      "## Decisions",
      "",
      ...value.proposals.map(formatReflectionProposal),
    );
  }
  return lines.join("\n");
}

export function formatLearnedSkills(skills) {
  if (skills.length === 0) return "No learned practices yet.";
  return [
    "# Learned practices",
    "",
    ...skills.map((skill) =>
      `- ${skill.name} (revision ${skill.revision}): ${safeInlineText(skill.description)}`),
  ].join("\n");
}

export function formatLearnedSkill(skill) {
  const lines = [
    `# ${skill.name}`,
    "",
    safeInlineText(skill.description),
    "",
    `- Revision: ${skill.revision}`,
    `- Origin: ${skill.origin}`,
    `- Updated: ${skill.updated_at}`,
    `- Evidence episodes: ${skill.evidence_episode_ids.length}`,
  ];
  if (skill.status === "archived") lines.push(`- Archived: ${skill.archived_at}`);
  lines.push("", "## Instructions", "", sanitizeTerminalText(skill.instructions));
  return lines.join("\n");
}

export function formatDemoResult(value) {
  const lines = [
    "# Moondog demo",
    "",
    "This walkthrough uses synthetic music data and has no music-service side effects.",
    "",
    "## Prompt",
    "",
    safeInlineText(value.prompt),
    "",
    "## Tool trace",
    "",
  ];
  if (Array.isArray(value.tool_trace) && value.tool_trace.length > 0) {
    lines.push(
      ...value.tool_trace.map(
        (entry) =>
          `${entry.sequence}. ${safeInlineText(entry.capability)} - ${safeInlineText(entry.status)}`,
      ),
    );
  } else {
    lines.push("No tools were called.");
  }
  lines.push("", "## Result", "", value.result?.text ?? "No result text.");
  if (Array.isArray(value.limitations) && value.limitations.length > 0) {
    lines.push(
      "",
      "## Boundaries",
      "",
      ...value.limitations.map(
        (limitation) => `- ${safeInlineText(limitation)}`,
      ),
    );
  }
  if (Array.isArray(value.next_steps) && value.next_steps.length > 0) {
    lines.push("", "## Keep exploring", "");
    for (const step of value.next_steps) {
      lines.push(
        `### ${safeInlineText(step.title)}`,
        "",
        `- From this checkout: \`${safeInlineText(step.checkout_command)}\``,
        `- From an installed CLI: \`${safeInlineText(step.installed_command)}\``,
        `- ${safeInlineText(step.data_boundary)}`,
      );
    }
  }
  return lines.join("\n");
}

const capabilityStates = {
  ready: tr => tr("ready"),
  enabled: tr => tr("ready"),
  available: tr => tr("ready"),
  blocked: tr => tr("not available yet"),
  unavailable: tr => tr("not available"),
  disabled: tr => tr("off"),
};

function formatTools(value, tr) {
  const rows = value.capabilities.map((capability) => {
    const label = capability.agent_tool?.label ? tr.marked(capability.agent_tool.label) : capability.id;
    const state = capabilityStates[capability.state]?.(tr) ?? words(capability.state);
    return `- **${label}** · ${state}\n  ${capability.description}${
      capability.blocked_by ? `\n  ${tr("Waiting on: {reason}", { reason: words(capability.blocked_by) })}` : ""
    }`;
  });
  return `# ${tr("What I can do")}\n\n${rows.join("\n")}`;
}

const doctorLabels = {
  "web.search": N_("Web search"),
  "web.read": N_("Web page reading"),
  "music.generate.local": process.platform === "darwin" ? N_("Making music on this Mac") : N_("Making music on this computer"),
  "node.version": "Node.js",
  "apple_music.source": N_("Apple Music library"),
  "profile.projection": N_("Listening profile"),
  "agent.runtime": N_("Model"),
  "music.discovery.open_similarity": N_("Finding similar music"),
  "external.effects": N_("Changes to your accounts"),
  "spotify.connection": "Spotify",
  "spotify.connected_action_scopes": N_("Spotify permissions"),
};

const SERVER = { running: "running", not_in_use: "not in use here", not_running: "not running", cut_off: "not running, and the last one ended without closing", off: "off" };
const ago = (minutes) => (minutes < 120 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} hours` : `${Math.round(minutes / 1440)} days`);

/** The report as plain lines, in English for whoever reads it. */
export function problemReportText(report) {
  return [
    `Moondog ${report.version}`,
    `System: ${report.system}, Node ${report.node}`,
    `Server: ${SERVER[report.server]}${report.running_minutes === null ? "" : `, this process open for ${ago(report.running_minutes)}`}`,
    `Model: ${report.model}`,
    `Music service: ${report.music_service}`,
    ...(report.problems.length ? ["Recent errors:", ...report.problems.map(({ minutes_ago: minutes, area, code, count }) => `  ${ago(minutes)} ago, ${area}: ${code}${count > 1 ? ` (${count} times)` : ""}`)]
      : ["Recent errors: none"]),
    ...(report.log ? [`Log: ${report.log}`] : []),
  ].join("\n");
}

function formatDoctor(value, tr) {
  const rows = [];
  for (const check of value.checks) {
    // A new install shows one library line in place of its Apple Music batch and profile.
    if (check.state === "no_library") {
      if (!rows.includes(null)) rows.push(null);
      continue;
    }
    if (check.state === "waiting_for_library") {
      rows.push(`- ${tr.marked(doctorLabels[check.id])}: ${tr("waits for your library")}`);
      continue;
    }
    const state = check.ok ? tr("ok") : check.optional_for_local_commands ? tr("not set up (optional)") : tr("not working");
    const actual = check.actual ?? check.state ?? "unknown";
    // "Spotify: not set up · not configured" says one thing twice, and the second time only in English.
    const repeats = (check.ok ? ["ready", "configured"] : check.optional_for_local_commands ? ["missing", "offline", "off", "not_configured"] : []).includes(actual);
    const detail = repeats ? "" : ` · ${["disabled", "off"].includes(actual) ? tr("off") : words(actual)}`;
    const label = doctorLabels[check.id] ? tr.marked(doctorLabels[check.id]) : check.id;
    rows.push(`- ${label}: ${state}${detail}`);
  }
  return [
    `# ${tr("Checkup")}`,
    "",
    ...rows.map((row) => row ?? `- ${tr("No library yet")}\n  ${tr("Type `/import` in `moondog` to bring in your listening from Spotify, Apple Music, Last.fm or a playlist link.")}\n  ${
      tr("To try it first, `moondog demo-history --output <absolute-file.zip>` makes a fictional Spotify history to import.")}`),
    ...(value.report ? ["", `## ${tr("If something goes wrong")}`, "",
      tr("Copy this into your report. It has no messages, songs or keys, and Moondog sends it nowhere."), "", "```", problemReportText(value.report), "```"] : []),
  ].join("\n");
}

function formatRuntime(runtime, tr) {
  if (runtime?.state === "configured") {
    return `- ${runtime.provider && runtime.model ? tr("Talking through `{model}`", { model: `${runtime.provider}/${runtime.model}` }) : tr("Talking through your chosen model")}`;
  }
  return runtime?.reason === "provider_authentication_required"
    ? `- ${tr("Not signed in yet. `/auth` fixes that.")}`
    : `- ${tr("No model connected. `/model` picks one. Your profile works without it.")}`;
}

function formatSpotifyStatus(spotify, tr) {
  const state = spotify?.state ?? "not_configured";
  if (state === "ready" || state === "connected") return `- ${tr("Connected")}`;
  return state === "not_configured"
    ? `- ${tr("Not connected. `/import` > Spotify walks you through it.")}`
    : `- ${words(state)}`;
}

function formatSources(history, locale, command) {
  const page = importSourcePage(history, locale);
  const lines = [`# ${page.title}`];
  const steps = [[page.previous, page.previousOffset], [page.next, page.nextOffset]];
  const links = steps.filter(([, offset]) => offset !== null).map(([label, offset]) => `${label} \`${command} ${offset}\``);
  const position = [page.position, ...links].filter(Boolean).join(" · ");
  if (position) lines.push(position);
  for (const entry of page.entries) {
    lines.push("", `**${entry.title}**`, ...[entry.dates, entry.effects, entry.note].filter(Boolean));
  }
  if (page.note) lines.push("", page.note);
  return lines.join("\n");
}

/** Local command output. The TUI passes its translator; the shell CLI uses English. */
export function formatLocalResult(command, value, tr = screenTranslator("en"), { sourcesCommand = "moondog sources", locale = tr.locale } = {}) {
  switch (command) {
    case "sources":
      return value.importSourceHistory ? formatSources(value.importSourceHistory, locale, sourcesCommand)
        : formatLocalResult("status", value, tr);
    case "status":
      return [
        `# ${tr("Where things stand")}`,
        "",
        `## ${tr("Your profile")}`,
        "",
        formatProfile(value.profile, tr),
        formatSource(value.source, tr),
        "",
        `## ${tr("Talking")}`,
        "",
        formatRuntime(value.runtime, tr),
        "",
        `## ${tr("Memory")}`,
        "",
        formatMemory(value.memory, tr),
        "",
        "## Spotify",
        "",
        formatSpotifyStatus(value.spotify, tr),
        "",
        value.external_effects === "disabled" && (value.spotify?.external_effects ?? "disabled") === "disabled"
          ? tr("Right now I can't change anything in your music accounts.")
          : tr("I can make changes in your connected accounts, and I always ask first."),
      ].join("\n");
    case "profile":
      return `# ${tr("Your profile")}\n\n${formatProfile(value, tr)}`;
    case "taste":
      return formatTaste(value, tr);
    case "memory":
      return `# ${tr("What I remember")}\n\n${formatMemory(value, tr)}`;
    case "tools":
      return formatTools(value, tr);
    case "doctor":
      return formatDoctor(value, tr);
    default:
      return JSON.stringify(value, null, 2);
  }
}

export function helpText(tr = screenTranslator("en")) {
  return tr("# Every command\n\nFrom your shell:\n\n- `moondog --version` - show the installed version\n- `moondog update [--check] [--channel latest|beta]` - check for or install a published release\n- `moondog web status|search|read [arguments] [--json]` - look things up on public music sites through DeepSeek, Brave Search or the Codex CLI\n- `moondog demo-history --output <absolute-file.zip> [--json]` - make a fictional Spotify history ZIP to try the importer with\n- `moondog auth login <provider>` - sign in to a model provider; the key is typed out of sight; `openai --chatgpt` signs in with your ChatGPT subscription\n- `moondog auth status [provider]` - see which sign-ins are saved\n- `moondog auth logout <provider>` - sign out of a provider\n- `moondog endpoint [add|remove <id>]` - add a model service by its address, or remove it\n- `moondog invite [<code>|remove]` - use an invite code for Moondog's own model\n- `moondog spotify help` - set up and control Spotify\n- `moondog spotify login [client-id]` - connect Spotify in your browser\n- `moondog spotify now|devices|queue` - see what Spotify is playing, where, and what's next\n- `moondog spotify recent` - see what you played lately\n- `moondog spotify sync-recent` - add your latest plays to your profile\n- `moondog spotify sync-library` - add your Spotify library to your profile\n- `moondog spotify play|pause|next|previous` - control Spotify playback\n- `moondog listenbrainz import-history <listen-history.json>` - add a ListenBrainz listens file to your profile\n- `moondog catalog latest-single --artist <name> [--known-release <title> | --from <spotify-history.zip>]` - find an artist's latest single on Apple Music (US), no model needed\n- `moondog status [--json]` - see where things stand\n- `moondog doctor [--json]` - check your setup\n- `moondog sources [offset] [--json]` - see your import history\n- `moondog taste [--json]` - your listening report\n- `moondog taste --html [--output <file.html>]` - save your report as a web page that works offline\n- `moondog taste --card [--output <file.html>]` - save a short recap you can check before sharing\n- `moondog taste --from <spotify-history.zip> --html` - a one-off report from a Spotify ZIP, without saving it\n- `moondog taste --from <account-data.zip> --from <extended-history.zip> --html` - a one-off report from both Spotify exports together\n- `moondog taste --from <spotify-history.zip> --save --html` - save the Spotify history, then show your full report\n- `moondog data inspect --scope <listening|apple|profile>` - see what's stored, and get the code needed to reset it\n- `moondog data export --scope <listening|apple|profile> --output <directory>` - export a copy, leaving the original alone\n- `moondog data reset --scope <listening|apple|profile> --confirm <token>` - set stored data aside (it is archived, not deleted)\n- `moondog profile build [--force]` - build or resume a saved profile with your connected model\n- `moondog profile saved [offset]` - read your saved profile\n- `moondog profile explain <number>` - trace a saved finding to its evidence\n- `moondog profile corrections [--all]` - everything you've told me, including earlier choices\n- `moondog profile correct --artist <name> (--like|--avoid)` - like an artist, or keep them out\n- `moondog profile correct --track <title> --by <artist> (--like|--avoid)` - like a track, or keep it out\n- `moondog profile retract <correction-id>` - undo one of your choices\n- `moondog demo --offline [--json]` - a demo with made-up data, no sign-in needed\n- `moondog demo [prompt] [--json]` - the same demo, talking through your model\n- `moondog ask <prompt>` - ask one question and exit\n- `moondog remember <text>` - ask me to remember something\n- `moondog forget <memory-id>` - forget something\n- `moondog memory reflect [--dry-run] [--json]` - let me think over recent conversations now\n- `moondog skills list|show|archive|restore [name] [--json]` - see or turn off the practices I learned from our conversations\n- `moondog` - open the listening room\n\nInside the listening room:\n\n- `/update [--check] [--channel latest|beta]` - check for updates, or save and close this session to install one\n- `/status` - see where things stand\n- `/sources [offset]` - see your import history\n- `/profile` or `/taste` - your profile, and why each song or artist is there\n- `/taste report` - the whole report on one page\n- `/profile build [--force]` - build or resume a saved reading; Ctrl+C keeps progress\n- `/profile saved [offset]` - read your saved profile\n- `/profile explain <number>` - inspect a saved finding's evidence\n- `/profile corrections [--all]` - everything you've told me\n- `/profile correct --track \"<title>\" --by \"<artist>\" (--like|--avoid)` - like a track, or keep it out\n- `/profile correct --artist \"<name>\" (--like|--avoid)` - like an artist, or keep them out\n- `/profile retract <correction-id>` - undo a choice\n- `/memory` - what I remember\n- `/tools` - what I can do right now\n- `/doctor` - check your setup\n- `/model` - pick the model I talk through\n- `/model <provider> <model>` - switch straight to a model\n- `/model refresh [provider]` - update public model choices; keep the selected model\n- `/model roles` - see what side tasks use: the model that reads images and the web search service\n- `/model vision auto|<provider> <model>` - choose the model that reads images\n- `/model web auto|deepseek|brave|codex` - choose the web search service\n- `/effort` - choose how hard the model thinks\n- `/auth [provider]` - sign in to a model provider\n- `/endpoint add` or `/endpoint remove <id>` - add a model service by its address, or remove it\n- `/web status|search|read` - look things up on public music sites\n- `/import [path]` - bring in your history, library, or a playlist\n- `/library` - your saved songs and playlists\n- `/library play <name>` - play a playlist\n- `/library save [playlist]` - keep the song playing now\n- `/library import <link>` - copy a playlist from a link\n- `/library export <name>` - send a playlist to Spotify\n- `/generation on|off` - turn Stable Audio 3 on or off. Moondog can write a score when it is off\n- `/generation download|use|remove|cancel` - set up a Stable Audio 3 model\n- `/onair` - go on air, or come off it\n- `/language` - choose the language Moondog uses\n- `/service [spotify|apple_music|netease]` - choose where I play music\n- `/spotify` - Spotify commands\n- `/spotify login [client-id]` - connect Spotify\n- `/spotify now|devices|queue` - see what's playing, where, and what's next\n- `/spotify recent|sync-recent` - see or save your latest plays\n- `/spotify import-history \"/path/to/spotify-history.zip\"` - add a Spotify ZIP, no sign-in needed\n- `/skip` or `/stop` - skip the current track or stop playback (Spotify pauses its active device)\n- `/home` - back to the record sleeve; the conversation stays\n- `/theme paper|charcoal|terminal|auto` - change the look\n- `/art braille|ascii|off` - change the artwork\n- `/motion on|off` - turn the animation on or off\n- `/lyrics` - the lyrics on the sleeve; `/lyrics sync` finds more\n- `/reload` - reload model settings and sign-ins\n- `/remember [kind] <text>` - ask me to remember something\n- `/forget <memory-id>` - forget something\n- `/rewind` or Alt+R - edit an earlier message in place; the messages after it are replaced\n- `/branch` - go on from here in a new conversation; this one stays saved\n- `/rewind latest` - edit the most recent message\n- `/resume` - pick up a saved conversation\n- `/resume <session-id>` - go straight to one\n- `/new` - start fresh; the last one stays saved\n- `/quit` - exit\n\nAnything you type that isn't a command goes to the model you picked with `/model`, or the one set in `MOONDOG_PROVIDER` and `MOONDOG_MODEL`.\nSign in with `/auth`, or set the provider's API key in your environment. `/auth openai` signs in with your ChatGPT subscription or an API key.\nOnce your profile is ready, I can search your library, explain what I see, and plan playlists with you.\nI can only control Spotify after `moondog spotify login`. I ask before I remove anything from your library, and I never post, send messages, or spend money.\nAsk me to move playback onto a device by name, such as your iPhone.");
}
