import { createAvoidGate, historyAvoidArtists } from "../core/listener-avoids.mjs";
import { uuidV5 } from "../core/uuid-v5.mjs";
import { musicProviderLabel } from "./music-providers.mjs";
import { rankingTimeCoverage, recordedMeasures } from "./recorded-measures.mjs";
import { lexicalCompare } from "../core/values.mjs";

const LISTENING_PROFILE_SCHEMA_VERSION = "listening-profile/1";
const LISTENING_PROFILE_EVIDENCE_NAMESPACE =
  "5d9a8b8d-c66c-547f-98c2-c8a0559f56be";

const dayMs = 86_400_000;
const recentWindowDays = 90;
const rediscoveryMinimumPlays = 3;
const rediscoveryMinimumEngagedPlays = 2;
const rediscoveryMinimumPlayedMs = 10 * 60_000;
const historicalReturnMinimumGapDays = 180;
const historicalReturnMinimumPlays = 3;
const historicalReturnMinimumEngagedPlays = 3;
const historicalReturnMinimumPlayedMs = 10 * 60_000;
const timeCapsuleMinimumYears = 2;
const timeCapsuleMinimumEngagedPlays = 2;
const timeCapsuleMinimumPlayedMs = 5 * 60_000;
const relationshipMinimumYears = 2;
const continuityArtistLimit = 10;
const releaseMinimumDistinctTracks = 3;
const sessionGapMinutes = 30;
const extendedSequenceMinimumPlays = 5;
const backToBackMinimumConsecutivePlays = 2;
const backToBackMinimumPlayedMs = 30_000;
const backToBackMaximumGapMinutes = 30;
// Movement compares an artist's share of each year's plays, so a year with
// less listening overall, or fewer records, does not read as fading. Play
// counts are the measure because every dated play records one.
const movementMinimumPlays = 20;
const movementMinimumYears = 3;
// A year counts only when the history holds this many plays in it.
const movementMinimumYearPlays = 50;
// The latest year is read only when the artist has, or at its earlier share
// would have, this many plays in it, so a few plays more or less, such as in a
// barely started partial year, cannot swing a label.
const movementMinimumLatestPlays = 10;
const movementSeriesYears = 12;
const movementViewLimit = 5;
const returningMinimumGapYears = 2;
const returningMinimumPlays = 3;
const burstMinimumPeakShare = 0.7;
// A burst drops off at once: the next counted year holds under a tenth of the
// peak year's share. A decline that tapers is fading.
const burstMaximumAfterRatio = 0.1;
const fadingMaximumRatio = 0.5;
const risingMinimumRatio = 2;
const monthlyActivityMaximumMonths = 240;
const listeningSeasonMaximumSeasons = 80;
const spotifyExtendedHistorySystem = "spotify-extended-history";
const directStartReasons = new Set([
  "clickrow",
  "clickside",
  "playbtn",
  "remote",
  "search",
  "uriopen",
]);

// Plays repeat a much smaller set of names and tracks, so each is worked out once in a
// projection. Emptied after it, since a long-lived room reads many histories.
const folded = new Map();
const describedTracks = new Map();
const calendarMonths = new Map();

function normalizedText(value) {
  let text = folded.get(value);
  if (text === undefined) folded.set(value, text = value.normalize("NFKC").toLocaleLowerCase("und"));
  return text;
}

function descendingTimestamp(left, right) {
  return lexicalCompare(right ?? "", left ?? "");
}

function minutes(milliseconds) {
  return Math.round(milliseconds / 60_000);
}

function hours(milliseconds) {
  return Math.round(milliseconds / 360_000) / 10;
}

function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

function day(timestamp) {
  return typeof timestamp === "string" ? timestamp.slice(0, 10) : timestamp;
}

const signalPhrases = {
  "historical attention only": "how much you played it",
  "saved-library state": "that it is saved in your library",
  "private playlist curation": "that it is on one of your playlists",
  "explicit listener preference": "that you said you like it",
};

function signalPhrase(value) {
  return signalPhrases[value] ?? value;
}

function signalNote(value) {
  return value === "historical attention only" ? "" : ` It helps ${signalPhrase(value)}.`;
}

// A basis states each measure for the plays that recorded it, so an unrecorded
// one never reads as no time or no skips.
function listeningTime(aggregate) {
  const { time } = recordedMeasures(aggregate);
  if (time === "none") return "";
  const minutesText = `${minutes(aggregate.playedMs)} minutes`;
  return time === "all"
    ? `, ${minutesText} in all`
    : `, ${minutesText} across the ${plural(aggregate.timedPlayCount, "timed play")}`;
}

function skipSentence(aggregate) {
  const { skips } = recordedMeasures(aggregate);
  if (skips === "none") return "";
  const skipped = aggregate.skippedCount === 0
    ? "Never skipped"
    : `Skipped ${plural(aggregate.skippedCount, "time")}`;
  return skips === "all"
    ? ` ${skipped}.`
    : ` ${skipped} in the ${plural(aggregate.skipKnownCount, "play")} with skip data.`;
}

function unskippedNote(aggregate) {
  const { skips } = recordedMeasures(aggregate);
  if (skips === "none") return "";
  return skips === "all"
    ? ` (${aggregate.engagedPlayCount} not skipped)`
    : ` (${aggregate.skipKnownCount - aggregate.skippedCount} of the ${aggregate.skipKnownCount} with skip data not skipped)`;
}

// Minutes gate and rank listen-again picks only when every play recorded its
// length; otherwise the play counts decide.
function fullyTimed(aggregate) {
  return recordedMeasures(aggregate).time === "all";
}

function compareAttention(left, right, byTime) {
  return byTime
    ? right.playedMs - left.playedMs || right.engagedPlayCount - left.engagedPlayCount
    : right.playCount - left.playCount;
}

// A row states minutes only when every play recorded its length, because a
// partial total undercounts and can't compare rows. It states skips, and plays
// not skipped, only when some play recorded whether it was skipped.
function recordedMinutes(aggregate, key = "listening_minutes") {
  return fullyTimed(aggregate) ? { [key]: minutes(aggregate.playedMs) } : {};
}

function recordedSkips(aggregate, key = "explicit_skips") {
  return recordedMeasures(aggregate).skips === "none" ? {} : { [key]: aggregate.skippedCount };
}

// Older summary readers interpret engaged plays and explicit skips as counts for
// every play. A partial observation gets a separate count with its own denominator.
function summarySkipCounts(aggregate, { includeSkipped = false } = {}) {
  const { skips } = recordedMeasures(aggregate);
  if (skips === "none") return {};
  if (skips === "some") return { plays_with_skip_data: aggregate.skipKnownCount,
    recorded_skips: aggregate.playCount - aggregate.engagedPlayCount };
  return { engaged_play_count: aggregate.engagedPlayCount, ...(includeSkipped ? { explicit_skips: aggregate.skippedCount } : {}) };
}

function aggregateEvidenceId(subjectId, kind, key) {
  return uuidV5(
    `${subjectId}\0${kind}\0${key}`,
    LISTENING_PROFILE_EVIDENCE_NAMESPACE,
  );
}

function explanation({
  evidenceId,
  dimension,
  value,
  direction = "supports",
  basis,
  name,
  confidence,
  limitation,
}) {
  return {
    evidence_id: evidenceId,
    claim: { dimension, value, direction },
    basis_summary: basis,
    derivation: {
      kind: "deterministic_projection",
      name,
      version: LISTENING_PROFILE_SCHEMA_VERSION,
    },
    confidence,
    interpretation_limit: limitation,
  };
}

function confidenceForCount(count, floor = 0.55, ceiling = 0.95) {
  return Math.min(ceiling, floor + Math.log10(Math.max(1, count)) * 0.16);
}

function trackFields({ track, event, fields: known }) {
  if (known) return known;
  const source = event?.provenance?.external_ref?.system;
  const described = describedTracks.get(track);
  if (described && described.source === source) return described.fields;
  const fields = describeTrack(track, source);
  describedTracks.set(track, { source, fields });
  return fields;
}

function describeTrack(track, source) {
  const title =
    typeof track?.title === "string" && track.title.trim()
      ? track.title.trim()
      : "Unknown track";
  const artist =
    Array.isArray(track?.artist_credits) &&
    typeof track.artist_credits[0]?.name === "string" &&
    track.artist_credits[0].name.trim()
      ? track.artist_credits[0].name.trim()
      : "Unknown artist";
  const release =
    typeof track?.release?.title === "string" && track.release.title.trim()
      ? track.release.title.trim()
      : null;
  return {
    trackRefId: track?.track_ref_id,
    identityStatus:
      track?.identity_status === "resolved" ? "resolved" : "provisional",
    title,
    artist,
    // Every credited artist, so an Avoid on a featured artist also keeps the track out.
    artists: historyAvoidArtists(track, source),
    artistKnown: Boolean(track?.artist_credits?.[0]?.name?.trim()),
    release,
    artistKey: normalizedText(artist),
    releaseKey: release === null ? null : `${normalizedText(artist)}\0${normalizedText(release)}`,
  };
}

const readExtensions = [
  "spotify.incognito_mode", "spotify.skipped", "apple_music.skipped", "local.skipped", "spotify.reason_start",
  "spotify.reason_end", "spotify.shuffle", "spotify.offline",
];

/**
 * The part of a stored play that a projection, or its match to a Moondog suggestion, reads. The
 * store keeps these for a whole history, so the few values plays share are held once in `shared`.
 */
export function projectedPlay(event, shared) {
  const once = (value) => {
    const key = JSON.stringify(value);
    if (!shared.has(key)) shared.set(key, value);
    return shared.get(key);
  };
  const { source_kind, captured_at, external_ref } = event.provenance ?? {};
  const extensions = {};
  for (const key of readExtensions) if (event.extensions?.[key] !== undefined) extensions[key] = event.extensions[key];
  return {
    listening_event_id: event.listening_event_id,
    event_type: event.event_type,
    occurred_at: event.occurred_at,
    played_ms: event.played_ms,
    extensions: once(extensions),
    provenance: once({ source_kind, captured_at,
      external_ref: { system: external_ref?.system, entity_type: external_ref?.entity_type } }),
  };
}

// Says when a pass has worked for this long, so that it stops and the caller can answer others in between.
const PART_MS = 20;
function pace() {
  let since = performance.now();
  let count = 0;
  return () => {
    count += 1;
    if (count % 128 || performance.now() - since < PART_MS) return false;
    since = performance.now();
    return true;
  };
}
function* mapInParts(items, change) {
  const due = pace();
  const changed = [];
  for (const item of items) {
    if (due()) yield;
    changed.push(change(item));
  }
  return changed;
}

function* aggregateHistoryArc(rows) {
  const years = new Map();
  const firstObservedYearByTrack = new Map();

  const due = pace();
  for (const row of rows) {
    if (due()) yield;
    const { year } = row;
    if (!Number.isInteger(year)) continue;

    const metadata = trackFields(row);
    const currentFirstYear = firstObservedYearByTrack.get(metadata.trackRefId);
    if (currentFirstYear === undefined || year < currentFirstYear) {
      firstObservedYearByTrack.set(metadata.trackRefId, year);
    }

    const aggregate = years.get(year) ?? {
      playCount: 0,
      playedMs: 0,
      timedPlayCount: 0,
      trackRefs: new Set(),
      artists: new Map(),
    };
    aggregate.playCount += 1;
    aggregate.playedMs += row.playedMs;
    if (row.timed) aggregate.timedPlayCount += 1;
    aggregate.trackRefs.add(metadata.trackRefId);

    const { artistKey } = metadata;
    const artist = aggregate.artists.get(artistKey) ?? {
      key: artistKey,
      name: metadata.artist,
      playCount: 0,
      playedMs: 0,
      timedPlayCount: 0,
    };
    artist.playCount += 1;
    artist.playedMs += row.playedMs;
    if (row.timed) artist.timedPlayCount += 1;
    if (metadata.artistKnown) aggregate.artists.set(artistKey, artist);
    years.set(year, aggregate);
  }

  const rankedYears = [];
  const historyArc = yield* mapInParts([...years.entries()].sort(([left], [right]) => left - right), ([year, aggregate]) => {
      const byTime = rankingTimeCoverage(aggregate.playCount, aggregate.timedPlayCount) === "all";
      const artists = [...aggregate.artists.values()].sort((left, right) => {
        if (byTime && right.playedMs !== left.playedMs) return right.playedMs - left.playedMs;
        if (right.playCount !== left.playCount) return right.playCount - left.playCount;
        return lexicalCompare(left.name, right.name);
      }).slice(0, continuityArtistLimit);
      const topArtist = artists[0];
      if (topArtist) rankedYears.push({ year, artists });
      const firstObservedTracks = [...aggregate.trackRefs].filter(
        (trackRefId) => firstObservedYearByTrack.get(trackRefId) === year,
      ).length;

      return {
        year,
        event_count: aggregate.playCount,
        ...recordedMinutes(aggregate),
        distinct_tracks: aggregate.trackRefs.size,
        first_observed_tracks: firstObservedTracks,
        ...(topArtist
          ? {
              top_artist: {
                name: topArtist.name,
                play_count: topArtist.playCount,
                ...(byTime ? recordedMinutes(topArtist) : {}),
              },
              ...(!byTime ? { top_artist_ranked_by: "plays" } : {}),
            }
          : {}),
      };
    });
  return { historyArc, rankedYears };
}

// Years with plays, oldest first. Years before the most recent twelve roll
// into one entry so a long history stays small.
function yearlyPlays(years) {
  const series = [...years.entries()]
    .sort(([left], [right]) => left - right)
    .map(([year, value]) => ({ year, plays: value.playCount }));
  if (series.length <= movementSeriesYears) return series;
  const earlier = series.slice(0, -movementSeriesYears);
  return [
    {
      from_year: earlier[0].year,
      to_year: earlier.at(-1).year,
      plays: earlier.reduce((sum, item) => sum + item.plays, 0),
    },
    ...series.slice(-movementSeriesYears),
  ];
}

function meanShare(items) {
  return items.reduce((sum, item) => sum + item.share, 0) / items.length;
}

// A deterministic label for how an artist's share of yearly plays moved, from
// its first year to the latest counted year. Checked in order: returning (at
// least two counted years with no plays, then back in the latest two), burst
// (one year that is not the latest holds 70% of the share and the next year
// drops off at once), then fading or rising (the latest share is at most half,
// or at least twice, the mean share of the years before it), else steady.
// Fading also needs the recent window to agree: an artist played again at its
// earlier share there is returning. Too few plays or years is unknown.
function artistTrajectory(artist, yearTotals, referenceYear, recentTotal) {
  const firstYear = Math.min(...artist.years.keys());
  let counted = [...yearTotals.entries()]
    .filter(([year, total]) => year >= firstYear && total >= movementMinimumYearPlays)
    .sort(([left], [right]) => left - right)
    .map(([year, total]) => {
      const plays = artist.years.get(year)?.playCount ?? 0;
      return { year, plays, total, share: plays / total };
    });
  const readable = (item, before) =>
    Math.max(item.plays, meanShare(before) * item.total) >= movementMinimumLatestPlays;
  if (counted.length > 1 && counted.at(-1).year === referenceYear &&
    !readable(counted.at(-1), counted.slice(0, -1))) {
    counted = counted.slice(0, -1);
  }
  const plays = counted.reduce((sum, item) => sum + item.plays, 0);
  if (counted.length < movementMinimumYears || plays < movementMinimumPlays) {
    return "unknown";
  }
  const latest = counted.at(-1);
  const lastAbsent = counted.slice(0, -1).findLastIndex((item) => item.plays === 0);
  if (lastAbsent >= 0 && lastAbsent >= counted.length - 3) {
    let gapStart = lastAbsent;
    while (gapStart > 0 && counted[gapStart - 1].plays === 0) gapStart -= 1;
    const returnedPlays = counted
      .slice(lastAbsent + 1)
      .reduce((sum, item) => sum + item.plays, 0);
    if (
      lastAbsent - gapStart + 1 >= returningMinimumGapYears &&
      counted.slice(0, gapStart).some((item) => item.plays > 0) &&
      latest.plays > 0 &&
      returnedPlays >= returningMinimumPlays
    ) {
      return "returning";
    }
  }
  const shareSum = counted.reduce((sum, item) => sum + item.share, 0);
  const peakIndex = counted.reduce(
    (best, item, index) => (item.share > counted[best].share ? index : best),
    0,
  );
  const peak = counted[peakIndex];
  if (
    peak !== latest &&
    peak.share >= shareSum * burstMinimumPeakShare &&
    counted[peakIndex + 1].share < peak.share * burstMaximumAfterRatio
  ) {
    return "burst";
  }
  const before = counted.slice(0, -1);
  if (!readable(latest, before)) return "unknown";
  const beforeShare = meanShare(before);
  if (latest.share <= beforeShare * fadingMaximumRatio) {
    const recentShare = recentTotal > 0 ? artist.recentPlayCount / recentTotal : 0;
    if (
      artist.recentPlayCount < movementMinimumLatestPlays ||
      recentShare <= beforeShare * fadingMaximumRatio
    ) {
      return "fading";
    }
    return recentShare >= beforeShare ? "returning" : "steady";
  }
  if (latest.share >= beforeShare * risingMinimumRatio) return "rising";
  return "steady";
}

// ACT-R base-level activation at the history's latest play: the log of the
// summed play ages in days (at least one) to the power -0.5. Recent plays
// weigh more, and an old archive is read against its own end, not today.
function activation(sum) {
  return Math.round(Math.log(sum) * 100) / 100;
}

function monthIndex(monthKey) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(monthKey)) return null;
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  if (!Number.isInteger(year) || year < 1900 || year > 9999) return null;
  return year * 12 + month - 1;
}

function monthKey(index) {
  const year = Math.floor(index / 12);
  const month = index % 12 + 1;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

// A play's year, and its month as an index, from the start of its timestamp.
function calendarMonth(key) {
  let calendar = calendarMonths.get(key);
  if (!calendar) {
    const yearText = key.slice(0, 4);
    calendar = { year: /^\d{4}$/u.test(yearText) ? Number(yearText) : null, month: monthIndex(key) };
    calendarMonths.set(key, calendar);
  }
  return calendar;
}

function seasonIndexForMonth(index) {
  return Math.floor(index / 3);
}

function seasonKey(index) {
  const year = Math.floor(index / 4);
  const quarter = index % 4 + 1;
  return `${String(year).padStart(4, "0")}-Q${quarter}`;
}

function* aggregateListeningSeasons(subjectId, eventAnalysis, explanations) {
  const retainedFirstMonth = eventAnalysis.earliest?.slice(0, 7) ?? "";
  const retainedLastMonth = eventAnalysis.latest?.slice(0, 7) ?? "";
  const retainedFirstMonthIndex = monthIndex(retainedFirstMonth);
  const retainedLastMonthIndex = monthIndex(retainedLastMonth);
  if (
    retainedFirstMonthIndex === null ||
    retainedLastMonthIndex === null ||
    retainedFirstMonthIndex > retainedLastMonthIndex
  ) {
    return null;
  }

  const retainedFirstSeasonIndex = seasonIndexForMonth(
    retainedFirstMonthIndex,
  );
  const lastSeasonIndex = seasonIndexForMonth(retainedLastMonthIndex);
  const retainedSeasonCount =
    lastSeasonIndex - retainedFirstSeasonIndex + 1;
  const representedFirstSeasonIndex = Math.max(
    retainedFirstSeasonIndex,
    lastSeasonIndex - listeningSeasonMaximumSeasons + 1,
  );
  const firstObservedSeasonByTrack = new Map();
  const aggregates = new Map();

  const due = pace();
  for (const row of eventAnalysis.eligible) {
    if (due()) yield;
    const observedMonthIndex = row.month;
    if (observedMonthIndex === null) continue;
    const observedSeasonIndex = seasonIndexForMonth(observedMonthIndex);
    const metadata = trackFields(row);
    const trackKey =
      typeof metadata.trackRefId === "string" && metadata.trackRefId
        ? metadata.trackRefId
        : [metadata.title, metadata.artist, metadata.release ?? ""]
            .map(normalizedText)
            .join("\0");
    const firstObservedSeason = firstObservedSeasonByTrack.get(trackKey);
    if (
      firstObservedSeason === undefined ||
      observedSeasonIndex < firstObservedSeason
    ) {
      firstObservedSeasonByTrack.set(trackKey, observedSeasonIndex);
    }

    const aggregate = aggregates.get(observedSeasonIndex) ?? {
      playCount: 0,
      engagedPlayCount: 0,
      playedMs: 0,
      timedPlayCount: 0,
      skipKnownCount: 0,
      activeMonths: new Set(),
      trackRefs: new Set(),
      artists: new Map(),
      tracks: new Map(),
    };
    aggregate.playCount += 1;
    if (!row.skipped) aggregate.engagedPlayCount += 1;
    aggregate.playedMs += row.playedMs;
    if (row.timed) aggregate.timedPlayCount += 1;
    if (row.skipKnown) aggregate.skipKnownCount += 1;
    aggregate.activeMonths.add(observedMonthIndex);
    aggregate.trackRefs.add(trackKey);

    const { artistKey } = metadata;
    const artist = aggregate.artists.get(artistKey) ?? {
      name: metadata.artist,
      playCount: 0,
      engagedPlayCount: 0,
      playedMs: 0,
      timedPlayCount: 0,
      skipKnownCount: 0,
      trackRefs: new Set(),
    };
    artist.playCount += 1;
    if (!row.skipped) artist.engagedPlayCount += 1;
    artist.playedMs += row.playedMs;
    if (row.timed) artist.timedPlayCount += 1;
    if (row.skipKnown) artist.skipKnownCount += 1;
    artist.trackRefs.add(trackKey);
    if (metadata.artistKnown) aggregate.artists.set(artistKey, artist);

    const track = aggregate.tracks.get(trackKey) ?? {
      ...metadata,
      trackKey,
      playCount: 0,
      engagedPlayCount: 0,
      skippedCount: 0,
      playedMs: 0,
      timedPlayCount: 0,
      skipKnownCount: 0,
    };
    track.playCount += 1;
    if (row.skipped) track.skippedCount += 1;
    else track.engagedPlayCount += 1;
    track.playedMs += row.playedMs;
    if (row.timed) track.timedPlayCount += 1;
    if (row.skipKnown) track.skipKnownCount += 1;
    aggregate.tracks.set(trackKey, track);
    aggregates.set(observedSeasonIndex, aggregate);
  }

  const seasons = [];
  for (
    let index = representedFirstSeasonIndex;
    index <= lastSeasonIndex;
    index += 1
  ) {
    yield;
    const aggregate = aggregates.get(index);
    const calendarFirstMonthIndex = index * 3;
    const calendarLastMonthIndex = calendarFirstMonthIndex + 2;
    const firstMonthIndex = Math.max(
      retainedFirstMonthIndex,
      calendarFirstMonthIndex,
    );
    const lastMonthIndex = Math.min(
      retainedLastMonthIndex,
      calendarLastMonthIndex,
    );
    const trackRefs = aggregate?.trackRefs ?? new Set();
    const firstObservedTracks = [...trackRefs].filter(
      (trackRef) => firstObservedSeasonByTrack.get(trackRef) === index,
    ).length;
    const byTime = aggregate && rankingTimeCoverage(aggregate.playCount, aggregate.timedPlayCount) === "all";
    const leadingArtist = [...(aggregate?.artists.values() ?? [])].sort(
      (left, right) => compareAttention(left, right, byTime) || right.playCount - left.playCount || lexicalCompare(left.name, right.name),
    )[0];
    const signatureTrack = [...(aggregate?.tracks.values() ?? [])].sort(
      (left, right) => compareAttention(left, right, byTime) || right.playCount - left.playCount ||
        lexicalCompare(left.title, right.title) || lexicalCompare(left.artist, right.artist) || lexicalCompare(left.trackKey, right.trackKey),
    )[0];

    seasons.push({
      key: seasonKey(index),
      start_month: monthKey(firstMonthIndex),
      end_month: monthKey(lastMonthIndex),
      retained_month_count: lastMonthIndex - firstMonthIndex + 1,
      active_month_count: aggregate?.activeMonths.size ?? 0,
      event_count: aggregate?.playCount ?? 0,
      // A season with no plays has a true zero for each measure the history records.
      ...(aggregate
        ? { ...summarySkipCounts(aggregate), ...recordedMinutes(aggregate) }
        : {
            ...(eventAnalysis.recorded.skips === "none" ? {} : { engaged_play_count: 0 }),
            ...(eventAnalysis.recorded.time === "none" ? {} : { listening_minutes: 0 }),
          }),
      distinct_tracks: trackRefs.size,
      first_observed_tracks: firstObservedTracks,
      returning_tracks: trackRefs.size - firstObservedTracks,
      ...(leadingArtist
        ? {
            leading_artist: {
              name: leadingArtist.name,
              event_count: leadingArtist.playCount,
              ...summarySkipCounts(leadingArtist),
              ...recordedMinutes(leadingArtist),
              distinct_tracks: leadingArtist.trackRefs.size,
            },
          }
        : {}),
      ...(signatureTrack
        ? {
            signature_track: {
              track_ref_id: signatureTrack.trackRefId,
              label: signatureTrack.title,
              artist_credit: signatureTrack.artist,
              ...(signatureTrack.release
                ? { release: signatureTrack.release }
                : {}),
              play_count: signatureTrack.playCount,
              ...summarySkipCounts(signatureTrack, { includeSkipped: true }),
              ...recordedMinutes(signatureTrack),
            },
          }
        : {}),
    });
  }

  const activeSeasonCount = aggregates.size;
  const representedActiveSeasonCount = seasons.filter(
    (season) => season.event_count > 0,
  ).length;
  const evidenceId = aggregateEvidenceId(
    subjectId,
    "listening-seasons",
    `${seasonKey(retainedFirstSeasonIndex)}\0${seasonKey(lastSeasonIndex)}\0${eventAnalysis.eligible.length}`,
  );
  explanations.set(
    evidenceId,
    explanation({
      evidenceId,
      dimension: "listening.seasons",
      value: `${activeSeasonCount} active retained UTC calendar quarters`,
      basis: `${plural(eventAnalysis.eligible.length, "play")} across ${plural(activeSeasonCount, "active quarter")} from ${seasonKey(retainedFirstSeasonIndex)} to ${seasonKey(lastSeasonIndex)}. Showing ${seasons.length} of ${retainedSeasonCount} quarters.`,
      name: "listening-seasons",
      confidence: confidenceForCount(eventAnalysis.eligible.length, 0.65, 0.95),
      limitation:
        "Seasons are fixed three-month windows in UTC. A song counts as new the first time it shows up in your history, which is not always when you found it. An empty season means no history was kept, not that you stopped listening. The top artist or song describes that season only, not your mood or what was happening in your life.",
    }),
  );

  return {
    timezone: "UTC",
    alignment: "calendar_quarter",
    season_length_months: 3,
    retained_first_season: seasonKey(retainedFirstSeasonIndex),
    represented_first_season: seasonKey(representedFirstSeasonIndex),
    last_season: seasonKey(lastSeasonIndex),
    retained_season_count: retainedSeasonCount,
    represented_season_count: seasons.length,
    active_season_count: activeSeasonCount,
    represented_active_season_count: representedActiveSeasonCount,
    omitted_earlier_season_count:
      representedFirstSeasonIndex - retainedFirstSeasonIndex,
    omitted_earlier_active_season_count:
      activeSeasonCount - representedActiveSeasonCount,
    seasons,
    evidence_id: evidenceId,
  };
}

function* aggregateMonthlyActivity(subjectId, eventAnalysis, explanations) {
  const firstMonth = eventAnalysis.earliest?.slice(0, 7) ?? "";
  const lastMonth = eventAnalysis.latest?.slice(0, 7) ?? "";
  const firstIndex = monthIndex(firstMonth);
  const lastIndex = monthIndex(lastMonth);
  if (firstIndex === null || lastIndex === null || firstIndex > lastIndex) {
    return null;
  }

  const retainedSpanMonths = lastIndex - firstIndex + 1;
  const representedFirstIndex = Math.max(
    firstIndex,
    lastIndex - monthlyActivityMaximumMonths + 1,
  );
  const aggregates = new Map();
  const due = pace();
  for (const row of eventAnalysis.eligible) {
    if (due()) yield;
    const index = row.month;
    if (index === null || index < representedFirstIndex || index > lastIndex) {
      continue;
    }
    const aggregate = aggregates.get(index) ?? {
      eventCount: 0,
      engagedPlayCount: 0,
      playedMs: 0,
      trackRefs: new Set(),
    };
    aggregate.eventCount += 1;
    if (!row.skipped) aggregate.engagedPlayCount += 1;
    aggregate.playedMs += row.playedMs;
    const trackRefId = row.track?.track_ref_id;
    if (typeof trackRefId === "string" && trackRefId) {
      aggregate.trackRefs.add(trackRefId);
    }
    aggregates.set(index, aggregate);
  }

  const months = [];
  for (let index = representedFirstIndex; index <= lastIndex; index += 1) {
    const key = monthKey(index);
    const aggregate = aggregates.get(index);
    months.push({
      month: key,
      event_count: aggregate?.eventCount ?? 0,
      engaged_play_count: aggregate?.engagedPlayCount ?? 0,
      listening_minutes: minutes(aggregate?.playedMs ?? 0),
      distinct_tracks: aggregate?.trackRefs.size ?? 0,
    });
  }
  const activeMonths = months.filter((month) => month.event_count > 0);
  const peakListeningMinutes = months.reduce(
    (maximum, month) => Math.max(maximum, month.listening_minutes),
    0,
  );
  const evidenceId = aggregateEvidenceId(
    subjectId,
    "monthly-activity",
    `${firstMonth}\0${lastMonth}\0${eventAnalysis.eligible.length}`,
  );
  explanations.set(
    evidenceId,
    explanation({
      evidenceId,
      dimension: "listening.monthly_activity",
      value: `${activeMonths.length} active retained UTC months`,
      basis: `${plural(eventAnalysis.eligible.length, "play")} across ${plural(activeMonths.length, "active month")} from ${firstMonth} to ${lastMonth}. Showing ${months.length} of the ${retainedSpanMonths} months in that span.`,
      name: "listening-monthly-activity",
      confidence: confidenceForCount(eventAnalysis.eligible.length, 0.65, 0.95),
      limitation:
        "Months follow UTC. A blank month means no history was kept for it, not that you stopped listening.",
    }),
  );
  return {
    timezone: "UTC",
    first_month: monthKey(representedFirstIndex),
    last_month: monthKey(lastIndex),
    retained_span_months: retainedSpanMonths,
    represented_month_count: months.length,
    active_month_count: activeMonths.length,
    omitted_earlier_month_count: representedFirstIndex - firstIndex,
    peak_listening_minutes: peakListeningMinutes,
    months,
    evidence_id: evidenceId,
  };
}

function* aggregateEvents(subjectId, eventRows, explanations) {
  const eligible = [];
  const moondogStarted = [];
  let incognitoEventsExcluded = 0;
  let rawPlayedMs = 0;
  let eventsWithPlayedDuration = 0;
  const due = pace();
  for (const row of eventRows) {
    if (due()) yield;
    const event = row.event;
    const hasPlayedDuration = Number.isSafeInteger(event?.played_ms);
    const playedMs = hasPlayedDuration ? event.played_ms : 0;
    if (hasPlayedDuration) eventsWithPlayedDuration += 1;
    rawPlayedMs += playedMs;
    if (event?.extensions?.["spotify.incognito_mode"] === true) {
      incognitoEventsExcluded += 1;
      continue;
    }
    // Moondog chose these, so they are not the listener's own attention.
    if (row.moondog_suggestion_id) {
      moondogStarted.push(row);
      continue;
    }
    const skipped =
      event?.event_type === "play_skipped" ||
      event?.extensions?.["spotify.skipped"] === true ||
      event?.extensions?.["apple_music.skipped"] === true ||
      event?.extensions?.["local.skipped"] === true;
    eligible.push({
      event,
      track: row.track,
      fields: trackFields(row),
      // Read once here, since every view of the plays asks for them.
      atMs: Date.parse(event.occurred_at),
      ...calendarMonth(event.occurred_at.slice(0, 7)),
      playedMs,
      timed: hasPlayedDuration,
      skipped,
      // Spotify's extended history says whether a play was skipped, not for every play, and
      // the Music app and local file plays Moondog kept say it for each.
      skipKnown:
        skipped || typeof event?.extensions?.["spotify.skipped"] === "boolean" ||
        typeof event?.extensions?.["apple_music.skipped"] === "boolean" ||
        typeof event?.extensions?.["local.skipped"] === "boolean",
    });
  }
  yield;
  const earliest = eligible.reduce(
    (value, row) =>
      value === null || row.event.occurred_at < value
        ? row.event.occurred_at
        : value,
    null,
  );
  const latest = eligible.reduce(
    (value, row) =>
      value === null || row.event.occurred_at > value
        ? row.event.occurred_at
        : value,
    null,
  );
  const recentCutoff = latest
    ? new Date(Date.parse(latest) - recentWindowDays * dayMs).toISOString()
    : null;
  const latestMs = latest ? Date.parse(latest) : null;
  const referenceYear = latest ? Number(latest.slice(0, 4)) : null;
  const yearTotals = new Map();
  let recentTotal = 0;
  for (const row of eligible) {
    if (due()) yield;
    const { year } = row;
    if (Number.isInteger(year)) yearTotals.set(year, (yearTotals.get(year) ?? 0) + 1);
    if (row.event.occurred_at >= recentCutoff) recentTotal += 1;
  }

  function* aggregate(rows, windowKind) {
    const artists = new Map();
    const tracks = new Map();
    let timed = 0;
    for (const row of rows) {
      if (due()) yield;
      if (row.timed) timed += 1;
      const metadata = trackFields(row);
      const trackKey = metadata.trackRefId;
      const { artistKey } = metadata;
      const occurredAt = row.event.occurred_at;
      const track = tracks.get(trackKey) ?? {
        ...metadata,
        playCount: 0,
        engagedPlayCount: 0,
        skippedCount: 0,
        playedMs: 0,
        timedPlayCount: 0,
        skipKnownCount: 0,
        firstPlayedAt: occurredAt,
        lastPlayedAt: occurredAt,
        engagedPlayedAt: [],
        years: new Map(),
      };
      track.playCount += 1;
      track.playedMs += row.playedMs;
      if (row.timed) track.timedPlayCount += 1;
      if (row.skipKnown) track.skipKnownCount += 1;
      if (row.skipped) track.skippedCount += 1;
      else {
        track.engagedPlayCount += 1;
        track.engagedPlayedAt.push({ value: occurredAt, milliseconds: row.atMs });
      }
      if (occurredAt < track.firstPlayedAt) track.firstPlayedAt = occurredAt;
      if (occurredAt > track.lastPlayedAt) track.lastPlayedAt = occurredAt;
      const { year } = row;
      if (Number.isInteger(year)) {
        const yearAggregate = track.years.get(year) ?? {
          playCount: 0,
          engagedPlayCount: 0,
          skippedCount: 0,
          playedMs: 0,
          timedPlayCount: 0,
          skipKnownCount: 0,
        };
        yearAggregate.playCount += 1;
        yearAggregate.playedMs += row.playedMs;
        if (row.timed) yearAggregate.timedPlayCount += 1;
        if (row.skipKnown) yearAggregate.skipKnownCount += 1;
        if (row.skipped) yearAggregate.skippedCount += 1;
        else yearAggregate.engagedPlayCount += 1;
        track.years.set(year, yearAggregate);
      }
      tracks.set(trackKey, track);

      const artist = artists.get(artistKey) ?? {
        name: metadata.artist,
        playCount: 0,
        engagedPlayCount: 0,
        skippedCount: 0,
        playedMs: 0,
        timedPlayCount: 0,
        skipKnownCount: 0,
        trackRefs: new Set(),
        years: new Map(),
        firstPlayedAt: occurredAt,
        lastPlayedAt: occurredAt,
        activationSum: 0,
        recentPlayCount: 0,
      };
      artist.playCount += 1;
      if (occurredAt >= recentCutoff) artist.recentPlayCount += 1;
      artist.activationSum +=
        Math.max((latestMs - row.atMs) / dayMs, 1) ** -0.5;
      artist.playedMs += row.playedMs;
      if (row.timed) artist.timedPlayCount += 1;
      if (row.skipKnown) artist.skipKnownCount += 1;
      if (row.skipped) artist.skippedCount += 1;
      else artist.engagedPlayCount += 1;
      artist.trackRefs.add(trackKey);
      if (Number.isInteger(year)) {
        const artistYear = artist.years.get(year) ?? {
          playCount: 0,
          playedMs: 0,
        };
        artistYear.playCount += 1;
        artistYear.playedMs += row.playedMs;
        artist.years.set(year, artistYear);
      }
      if (occurredAt < artist.firstPlayedAt) artist.firstPlayedAt = occurredAt;
      if (occurredAt > artist.lastPlayedAt) artist.lastPlayedAt = occurredAt;
      if (metadata.artistKnown) artists.set(artistKey, artist);
    }

    yield;
    const byTime = rankingTimeCoverage(rows.length, timed) === "all";
    const rankedArtists = yield* mapInParts([...artists.entries()]
      .sort(([, left], [, right]) => compareAttention(left, right, byTime) || lexicalCompare(left.name, right.name)),
      ([key, item]) => {
        const evidenceId = aggregateEvidenceId(
          subjectId,
          `artist-${windowKind}`,
          `${key}\0${windowKind === "recent" ? latest : "lifetime"}`,
        );
        explanations.set(
          evidenceId,
          explanation({
            evidenceId,
            dimension: "taste.artist_familiarity",
            value: item.name,
            basis: `${plural(item.playCount, "play")} across ${plural(item.trackRefs.size, "track")}${listeningTime(item)}${windowKind === "recent" ? `, in the ${recentWindowDays} days up to ${day(latest)}` : `, from ${day(item.firstPlayedAt)} to ${day(item.lastPlayedAt)}`}.`,
            name: `listening-artist-${windowKind}`,
            confidence: confidenceForCount(item.playCount),
            limitation:
              "Playing an artist a lot shows you know them well, not that you always will love them. A skip is a moment, not a verdict.",
          }),
        );
        return {
          name: item.name,
          play_count: item.playCount,
          ...summarySkipCounts(item, { includeSkipped: true }),
          ...recordedMinutes(item),
          distinct_tracks: item.trackRefs.size,
          ...(windowKind === "lifetime"
            ? {
                first_played_at: item.firstPlayedAt,
                yearly_plays: yearlyPlays(item.years),
                activation: activation(item.activationSum),
                trajectory: artistTrajectory(item, yearTotals, referenceYear, recentTotal),
              }
            : {}),
          last_played_at: item.lastPlayedAt,
          evidence_id: evidenceId,
        };
      });

    yield;
    const rankedTracks = yield* mapInParts([...tracks.values()]
      .sort((left, right) => compareAttention(left, right, byTime) || lexicalCompare(left.title, right.title) || lexicalCompare(left.artist, right.artist)),
      (item) => {
        const evidenceId = aggregateEvidenceId(
          subjectId,
          `track-${windowKind}`,
          `${item.trackRefId}\0${windowKind === "recent" ? latest : "lifetime"}`,
        );
        explanations.set(
          evidenceId,
          explanation({
            evidenceId,
            dimension: "taste.track_familiarity",
            value: `${item.title} - ${item.artist}`,
            basis: `${plural(item.playCount, "play")}${listeningTime(item)}${windowKind === "recent" ? `, in the ${recentWindowDays} days up to ${day(latest)}` : `, from ${day(item.firstPlayedAt)} to ${day(item.lastPlayedAt)}`}.${skipSentence(item)}`,
            name: `listening-track-${windowKind}`,
            confidence: confidenceForCount(item.playCount),
            limitation:
              "This shows how well you know the song. Playing something a lot doesn't prove you like it.",
          }),
        );
        return {
          track_ref_id: item.trackRefId,
          label: item.title,
          artist_credit: item.artist,
          ...(item.release ? { release: item.release } : {}),
          identity_status: item.identityStatus,
          play_count: item.playCount,
          ...summarySkipCounts(item, { includeSkipped: true }),
          ...recordedMinutes(item),
          last_played_at: item.lastPlayedAt,
          evidence_id: evidenceId,
        };
      });
    return { artists, tracks, rankedArtists, rankedTracks, measurement: { plays: rows.length, timed } };
  }

  yield;
  const lifetime = yield* aggregate(eligible, "lifetime");
  yield;
  const recent = yield* aggregate(
    recentCutoff
      ? eligible.filter((row) => row.event.occurred_at >= recentCutoff)
      : [],
    "recent",
  );
  yield;
  const { historyArc, rankedYears } = yield* aggregateHistoryArc(eligible);
  yield;
  // Spotify's details repeat across plays, so each set of them is read once, with its plays.
  const details = new Map();
  for (const { event: { extensions } } of eligible) details.set(extensions, (details.get(extensions) ?? 0) + 1);
  yield;
  const playsWith = (key, test) => [...details].reduce((sum, [extensions, plays]) => test(extensions?.[key]) ? sum + plays : sum, 0);
  const isReason = (reason) => typeof reason === "string" && reason.trim() !== "";
  const isTrackdone = (reason) => isReason(reason) && normalizedText(reason.trim()) === "trackdone";
  const isStated = (value) => typeof value === "boolean";
  const isTrue = (value) => value === true;
  const recorded = recordedMeasures({
    playCount: eligible.length,
    timedPlayCount: eligible.filter((row) => row.timed).length,
    skipKnownCount: eligible.filter((row) => row.skipKnown).length,
  });
  yield;
  const context = {
    reference_date: latest,
    recent_window_days: recentWindowDays,
    effective_events_profiled: eligible.length,
    profiled_events_with_played_duration: lifetime.measurement.timed,
    start_reason_events: playsWith("spotify.reason_start", isReason),
    direct_selection_starts: playsWith("spotify.reason_start",
      (reason) => isReason(reason) && directStartReasons.has(normalizedText(reason.trim()))),
    trackdone_starts: playsWith("spotify.reason_start", isTrackdone),
    end_reason_events: playsWith("spotify.reason_end", isReason),
    trackdone_endings: playsWith("spotify.reason_end", isTrackdone),
    skip_state_events: playsWith("spotify.skipped", isStated),
    ...(recorded.skips === "none"
      ? {}
      : { explicit_skips: eligible.filter((row) => row.skipped).length }),
    shuffle_state_events: playsWith("spotify.shuffle", isStated),
    shuffle_events: playsWith("spotify.shuffle", isTrue),
    offline_state_events: playsWith("spotify.offline", isStated),
    offline_events: playsWith("spotify.offline", isTrue),
    incognito_events_excluded: incognitoEventsExcluded,
    ...(moondogStarted.length ? { moondog_started_events_excluded: moondogStarted.length } : {}),
  };
  yield;
  return {
    eligible,
    moondogStarted,
    earliest,
    latest,
    recentCutoff,
    rawPlayedMs,
    eventsWithPlayedDuration,
    profiledPlayedMs: eligible.reduce((sum, row) => sum + row.playedMs, 0),
    recorded,
    lifetime,
    recent,
    historyArc,
    rankedYears,
    context,
  };
}

function artistRelationships(subjectId, eventAnalysis, explanations) {
  const latestYear = Number(eventAnalysis.latest?.slice(0, 4));
  if (!Number.isInteger(latestYear)) return [];

  return [...eventAnalysis.lifetime.artists.values()]
    .map((artist) => {
      const years = [...artist.years.keys()].sort((left, right) => left - right);
      const firstYear = years[0];
      const lastYear = years.at(-1);
      if (
        years.length < relationshipMinimumYears ||
        lastYear !== latestYear
      ) {
        return null;
      }
      return {
        artist,
        firstYear,
        lastYear,
        activeYears: years.length,
        spanYears: lastYear - firstYear + 1,
      };
    })
    .filter(Boolean)
    .sort((left, right) => {
      if (right.activeYears !== left.activeYears) {
        return right.activeYears - left.activeYears;
      }
      if (right.spanYears !== left.spanYears) {
        return right.spanYears - left.spanYears;
      }
      if (right.artist.playedMs !== left.artist.playedMs) {
        return right.artist.playedMs - left.artist.playedMs;
      }
      if (right.artist.playCount !== left.artist.playCount) {
        return right.artist.playCount - left.artist.playCount;
      }
      return lexicalCompare(left.artist.name, right.artist.name);
    })
    .map(({ artist, firstYear, lastYear, activeYears, spanYears }) => {
      const evidenceId = aggregateEvidenceId(
        subjectId,
        "artist-continuity",
        `${normalizedText(artist.name)}\0${firstYear}\0${lastYear}`,
      );
      explanations.set(
        evidenceId,
        explanation({
          evidenceId,
          dimension: "taste.artist_continuity",
          value: artist.name,
          basis: `${artist.name} shows up in ${plural(activeYears, "year")} of your history, from ${firstYear} to ${lastYear}: ${plural(artist.playCount, "play")}${listeningTime(artist)}.`,
          name: "listening-artist-continuity",
          confidence: confidenceForCount(artist.playCount),
          limitation:
            "This says they kept coming back in your history. It doesn't say you never drifted apart, or how you feel about them now.",
        }),
      );
      return {
        name: artist.name,
        first_year: firstYear,
        last_year: lastYear,
        active_years: activeYears,
        span_years: spanYears,
        play_count: artist.playCount,
        ...recordedMinutes(artist),
        evidence_id: evidenceId,
      };
    });
}

function yearlyArtistTransitions(subjectId, eventAnalysis, explanations) {
  const { rankedYears } = eventAnalysis;
  return rankedYears.slice(1).map((current, index) => {
    const previous = rankedYears[index];
    const previousKeys = new Set(previous.artists.map((artist) => artist.key));
    const retained = current.artists.filter((artist) =>
      previousKeys.has(artist.key),
    );
    const introduced = current.artists.filter(
      (artist) => !previousKeys.has(artist.key),
    );
    const continuityPercent = current.artists.length > 0
      ? Math.round((retained.length / current.artists.length) * 1_000) / 10
      : 0;
    const evidenceId = aggregateEvidenceId(
      subjectId,
      "artist-turnover",
      `${previous.year}\0${current.year}\0${continuityArtistLimit}`,
    );
    explanations.set(
      evidenceId,
      explanation({
        evidenceId,
        dimension: "taste.artist_turnover",
        value: `${previous.year} to ${current.year}`,
        basis: `Of your ${current.artists.length} most played artists in ${current.year}, ${retained.length} were also near the top in ${previous.year} and ${introduced.length} were not.`,
        name: "listening-yearly-artist-turnover",
        confidence: confidenceForCount(
          Math.min(previous.artists.length, current.artists.length),
        ),
        limitation:
          "This compares your top artists year to year. It doesn't measure how wide your taste is, or whether it has really changed.",
      }),
    );
    return {
      from_year: previous.year,
      to_year: current.year,
      artist_limit: continuityArtistLimit,
      from_artist_count: previous.artists.length,
      to_artist_count: current.artists.length,
      retained_artist_count: retained.length,
      new_artist_count: introduced.length,
      continuity_percent: continuityPercent,
      retained_artists: retained.map((artist) => artist.name),
      new_artists: introduced.map((artist) => artist.name),
      evidence_id: evidenceId,
    };
  });
}

function* releaseDepth(subjectId, eventAnalysis, explanations) {
  const releases = new Map();
  const due = pace();
  for (const row of eventAnalysis.eligible) {
    if (due()) yield;
    const metadata = trackFields(row);
    if (!metadata.release || typeof metadata.trackRefId !== "string") continue;
    const key = metadata.releaseKey;
    const { year } = row;
    const release = releases.get(key) ?? {
      title: metadata.release,
      artist: metadata.artist,
      trackRefs: new Set(),
      playCount: 0,
      engagedPlayCount: 0,
      playedMs: 0,
      timedPlayCount: 0,
      skipKnownCount: 0,
      years: new Set(),
    };
    release.trackRefs.add(metadata.trackRefId);
    release.playCount += 1;
    if (!row.skipped) release.engagedPlayCount += 1;
    release.playedMs += row.playedMs;
    if (row.timed) release.timedPlayCount += 1;
    if (row.skipKnown) release.skipKnownCount += 1;
    if (Number.isInteger(year)) release.years.add(year);
    releases.set(key, release);
  }

  yield;
  return yield* mapInParts([...releases.entries()]
    .filter(([, release]) =>
      release.trackRefs.size >= releaseMinimumDistinctTracks,
    )
    .sort(([, left], [, right]) => {
      if (right.playedMs !== left.playedMs) {
        return right.playedMs - left.playedMs;
      }
      if (right.trackRefs.size !== left.trackRefs.size) {
        return right.trackRefs.size - left.trackRefs.size;
      }
      if (right.engagedPlayCount !== left.engagedPlayCount) {
        return right.engagedPlayCount - left.engagedPlayCount;
      }
      const artistOrder = lexicalCompare(left.artist, right.artist);
      return artistOrder || lexicalCompare(left.title, right.title);
    }), ([key, release]) => {
      const years = [...release.years].sort((left, right) => left - right);
      const firstYear = years[0];
      const lastYear = years.at(-1);
      const evidenceId = aggregateEvidenceId(
        subjectId,
        "release-depth",
        `${key}\0${firstYear ?? "unknown"}\0${lastYear ?? "unknown"}`,
      );
      explanations.set(
        evidenceId,
        explanation({
          evidenceId,
          dimension: "taste.release_depth",
          value: `${release.title} - ${release.artist}`,
          basis: `You played ${plural(release.trackRefs.size, "different track")} from ${release.title}: ${plural(release.playCount, "play")}${listeningTime(release)}${years.length > 0 ? `, across ${plural(years.length, "year")}` : ""}.`,
          name: "listening-release-depth",
          confidence: confidenceForCount(release.engagedPlayCount),
          limitation:
            "Playing several tracks from a record shows you went deeper than one song. It doesn't mean you played the whole album in order, own it, or like it.",
        }),
      );
      return {
        title: release.title,
        artist_credit: release.artist,
        distinct_tracks: release.trackRefs.size,
        play_count: release.playCount,
        ...summarySkipCounts(release),
        ...recordedMinutes(release),
        ...(Number.isInteger(firstYear) ? { first_year: firstYear } : {}),
        ...(Number.isInteger(lastYear) ? { last_year: lastYear } : {}),
        active_years: years.length,
        evidence_id: evidenceId,
      };
    });
}

function median(values) {
  if (values.length === 0) return 0;
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  const value = ordered.length % 2 === 0
    ? (ordered[middle - 1] + ordered[middle]) / 2
    : ordered[middle];
  return Math.round(value * 10) / 10;
}

function* listeningSessionSummary(subjectId, eventAnalysis, explanations) {
  const rows = eventAnalysis.eligible
    .filter(
      (row) =>
        row.event?.provenance?.external_ref?.system ===
        spotifyExtendedHistorySystem,
    )
    .sort((left, right) => {
      const timeOrder = lexicalCompare(
        left.event.occurred_at,
        right.event.occurred_at,
      );
      if (timeOrder) return timeOrder;
      return lexicalCompare(
        String(left.track?.track_ref_id ?? ""),
        String(right.track?.track_ref_id ?? ""),
      );
    });
  if (rows.length === 0) return null;
  yield;

  const sessions = [];
  let current = [];
  const due = pace();
  for (const row of rows) {
    if (due()) yield;
    const previous = current.at(-1);
    const gap = previous
      ? row.atMs - previous.atMs
      : 0;
    if (previous && gap > sessionGapMinutes * 60_000) {
      sessions.push(current);
      current = [];
    }
    current.push(row);
  }
  if (current.length > 0) sessions.push(current);

  yield;
  const sessionPlayCounts = sessions.map((session) => session.length);
  const sessionListeningMinutes = sessions.map((session) =>
    minutes(session.reduce((sum, row) => sum + row.playedMs, 0)),
  );
  const singlePlaySessions = sessionPlayCounts.filter(
    (count) => count === 1,
  ).length;
  const shortSequenceSessions = sessionPlayCounts.filter(
    (count) => count >= 2 && count < extendedSequenceMinimumPlays,
  ).length;
  const extendedSequenceSessions = sessionPlayCounts.filter(
    (count) => count >= extendedSequenceMinimumPlays,
  ).length;
  const extendedSequencePercent = Math.round(
    (extendedSequenceSessions / sessions.length) * 1_000,
  ) / 10;
  const evidenceId = aggregateEvidenceId(
    subjectId,
    "listening-session-shape",
    `${rows[0].event.occurred_at}\0${rows.at(-1).event.occurred_at}\0${rows.length}\0${sessionGapMinutes}`,
  );
  explanations.set(
    evidenceId,
    explanation({
      evidenceId,
      dimension: "listening.session_shape",
      value: `${sessions.length} approximate listening sessions`,
      basis: `${plural(rows.length, "play")} fall into about ${plural(sessions.length, "session")}, counting a new session after a break of more than ${sessionGapMinutes} minutes. A typical session is ${median(sessionPlayCounts)} plays and ${median(sessionListeningMinutes)} minutes.`,
      name: "listening-session-shape",
      confidence: confidenceForCount(rows.length),
      limitation:
        "Sessions are estimated from when each song stopped. They say nothing about what you were doing, where you were, or how you felt.",
    }),
  );
  return {
    source: "spotify_extended_history",
    method: "track_stop_gap",
    gap_minutes: sessionGapMinutes,
    event_count: rows.length,
    session_count: sessions.length,
    median_plays: median(sessionPlayCounts),
    median_listening_minutes: median(sessionListeningMinutes),
    single_play_sessions: singlePlaySessions,
    short_sequence_sessions: shortSequenceSessions,
    extended_sequence_sessions: extendedSequenceSessions,
    extended_sequence_minimum_plays: extendedSequenceMinimumPlays,
    extended_sequence_percent: extendedSequencePercent,
    evidence_id: evidenceId,
  };
}

function* backToBackTracks(
  subjectId,
  eventAnalysis,
  evidence,
  direct,
  explanations,
) {
  const rows = eventAnalysis.eligible
    .filter(
      (row) =>
        row.event?.provenance?.external_ref?.system ===
        spotifyExtendedHistorySystem,
    )
    .sort((left, right) => {
      const timeOrder = lexicalCompare(
        left.event.occurred_at,
        right.event.occurred_at,
      );
      if (timeOrder) return timeOrder;
      return lexicalCompare(
        String(left.event?.listening_event_id ?? ""),
        String(right.event?.listening_event_id ?? ""),
      );
    });
  yield;
  const due = pace();
  const bursts = [];
  let current = [];
  for (const row of rows) {
    if (due()) yield;
    const occurredAtMs = row.atMs;
    const metadata = trackFields(row);
    const eligible =
      Number.isFinite(occurredAtMs) &&
      typeof metadata.trackRefId === "string" &&
      !row.skipped &&
      row.playedMs >= backToBackMinimumPlayedMs;
    const previous = current.at(-1);
    const previousMs = previous ? previous.atMs : Number.NaN;
    const gapMs = occurredAtMs - previousMs;
    const continues =
      previous &&
      eligible &&
      metadata.trackRefId === trackFields(previous).trackRefId &&
      gapMs >= 0 &&
      gapMs <= backToBackMaximumGapMinutes * 60_000;
    if (continues) {
      current.push(row);
      continue;
    }
    if (current.length >= backToBackMinimumConsecutivePlays) {
      bursts.push(current);
    }
    current = eligible ? [row] : [];
  }
  if (current.length >= backToBackMinimumConsecutivePlays) {
    bursts.push(current);
  }

  const byTrack = new Map();
  for (const burst of bursts) {
    const metadata = trackFields(burst[0]);
    const burstListeningMs = burst.reduce(
      (sum, row) => sum + row.playedMs,
      0,
    );
    const latestBurstAt = burst.at(-1).event.occurred_at;
    const aggregate = byTrack.get(metadata.trackRefId) ?? {
      ...metadata,
      burstCount: 0,
      maximumConsecutivePlays: 0,
      playsInBursts: 0,
      listeningMsInBursts: 0,
      latestBurstAt,
    };
    aggregate.burstCount += 1;
    aggregate.maximumConsecutivePlays = Math.max(
      aggregate.maximumConsecutivePlays,
      burst.length,
    );
    aggregate.playsInBursts += burst.length;
    aggregate.listeningMsInBursts += burstListeningMs;
    if (latestBurstAt > aggregate.latestBurstAt) {
      aggregate.latestBurstAt = latestBurstAt;
    }
    byTrack.set(metadata.trackRefId, aggregate);
  }

  const avoided = historyAvoidCheck(direct, evidence);
  return [...byTrack.values()]
    .filter((item) => !avoided(item))
    .sort((left, right) => {
      if (
        right.maximumConsecutivePlays !== left.maximumConsecutivePlays
      ) {
        return (
          right.maximumConsecutivePlays - left.maximumConsecutivePlays
        );
      }
      if (right.burstCount !== left.burstCount) {
        return right.burstCount - left.burstCount;
      }
      if (right.playsInBursts !== left.playsInBursts) {
        return right.playsInBursts - left.playsInBursts;
      }
      if (right.listeningMsInBursts !== left.listeningMsInBursts) {
        return right.listeningMsInBursts - left.listeningMsInBursts;
      }
      const titleOrder = lexicalCompare(left.title, right.title);
      return titleOrder || lexicalCompare(left.artist, right.artist);
    })
    .map((item) => {
      const lifetime = eventAnalysis.lifetime.tracks.get(item.trackRefId);
      const evidenceId = aggregateEvidenceId(
        subjectId,
        "track-back-to-back",
        `${item.trackRefId}\0${item.burstCount}\0${item.maximumConsecutivePlays}\0${item.latestBurstAt}`,
      );
      explanations.set(
        evidenceId,
        explanation({
          evidenceId,
          dimension: "listening.back_to_back",
          value: `${item.title} - ${item.artist}`,
          basis: `You played it again right away ${item.burstCount === 1 ? "once" : `${item.burstCount} times`}, ${plural(item.playsInBursts, "play")} in all, with up to ${item.maximumConsecutivePlays} in a row. Each counted play lasted at least ${backToBackMinimumPlayedMs / 1_000} seconds, wasn't skipped, and started within ${backToBackMaximumGapMinutes} minutes of the last.`,
          name: "listening-track-back-to-back",
          confidence: confidenceForCount(
            item.playsInBursts,
            0.58,
            0.9,
          ),
          limitation:
            "Playing a song twice in a row could be love, or repeat mode, or falling asleep. This can't tell which.",
        }),
      );
      return {
        track_ref_id: item.trackRefId,
        label: item.title,
        artist_credit: item.artist,
        ...(item.release ? { release: item.release } : {}),
        identity_status: item.identityStatus,
        play_count: lifetime?.playCount ?? item.playsInBursts,
        engaged_play_count:
          lifetime?.engagedPlayCount ?? item.playsInBursts,
        ...(lifetime ? recordedSkips(lifetime) : {}),
        burst_count: item.burstCount,
        maximum_consecutive_plays: item.maximumConsecutivePlays,
        plays_in_bursts: item.playsInBursts,
        listening_minutes_in_bursts: minutes(item.listeningMsInBursts),
        latest_burst_at: item.latestBurstAt,
        sequence_signal: "adjacent retained plays",
        evidence_id: evidenceId,
      };
    });
}

function deduplicateProfileEvidence(records) {
  // A live library read is a complete snapshot: the newest one replaces older
  // reads, so an unsaved song or unfollowed artist drops out after a re-sync.
  const latestLibraryRead = records.reduce((latest, record) => record.provenance?.source_system === "spotify_web_api" &&
    (record.provenance.captured_at ?? "") > latest ? record.provenance.captured_at : latest, "");
  const selected = new Map();
  for (const record of records) {
    if (record.provenance?.source_system === "spotify_web_api" && record.provenance.captured_at !== latestLibraryRead) continue;
    const current = selected.get(record.evidence_key);
    const capturedAt = record.provenance?.captured_at ?? "";
    const currentCapturedAt = current?.provenance?.captured_at ?? "";
    if (
      !current ||
      capturedAt > currentCapturedAt ||
      (capturedAt === currentCapturedAt &&
        record.profile_evidence_id > current.profile_evidence_id)
    ) {
      selected.set(record.evidence_key, record);
    }
  }
  return [...selected.values()];
}

function persistedExplanation(record) {
  const provider = musicProviderLabel(record.provenance?.source_system);
  const label = record.entity?.label ?? "Unresolved provider entity";
  const attributes = record.attributes ?? {};
  const source = record.provenance?.source_member ?? "Spotify account data";
  const basisByKind = {
    library_track_saved: `The track appears in the saved ${provider} library snapshot captured at ${record.provenance.captured_at}.`,
    library_album_saved: `The album appears in the saved ${provider} library snapshot captured at ${record.provenance.captured_at}.`,
    library_artist_followed: `The artist appears in the followed-artists snapshot captured at ${record.provenance.captured_at}.`,
    library_track_banned: `The track appears in the explicitly banned-tracks snapshot captured at ${record.provenance.captured_at}.`,
    library_artist_banned: `The artist appears in the explicitly banned-artists snapshot captured at ${record.provenance.captured_at}.`,
    playlist_track_added: `The track appears in the ${provider} playlist named ${JSON.stringify(attributes.playlist_name)} at position ${attributes.playlist_position}.` + (attributes.listener_made ? " You made this playlist; listening is not established." : attributes.selected_public_playlist ? " You selected this public playlist; ownership and listening are not established." : ""),
    search_result_interacted: `A Spotify search for ${JSON.stringify(label)} led to an interaction with a ${attributes.result_entity_type} result at ${record.observed_at}.`,
    wrapped_track_ranked: `Spotify Wrapped ranked this track at position ${attributes.rank} for ${attributes.period}.`,
    wrapped_artist_ranked: `Spotify Wrapped ranked this artist at position ${attributes.rank} for ${attributes.period}.`,
    wrapped_album_ranked: `Spotify Wrapped ranked this album at position ${attributes.rank} for ${attributes.period}.`,
    wrapped_genre_ranked: `Spotify Wrapped ranked this genre concept at position ${attributes.rank} for ${attributes.period}.`,
    taste_artist_ranked: `Spotify's exported Taste Profile ranked this artist reference at position ${attributes.rank}.`,
    provider_interpretation: `Spotify supplied this provider-generated ${label.replaceAll("_", " ")} narrative in ${source}.`,
    sound_capsule_artist_ranked: `Spotify Sound Capsule ranked this artist at position ${attributes.rank} for ${attributes.period}.`,
    top_artist_ranked: `Spotify ranked this artist at position ${attributes.rank} of your top artists for ${attributes.period}, as of ${record.provenance.captured_at}.`,
    top_track_ranked: `Spotify ranked this track at position ${attributes.rank} of your top tracks for ${attributes.period}, as of ${record.provenance.captured_at}.`,
    sound_capsule_track_ranked: `Spotify Sound Capsule ranked this track label at position ${attributes.rank} for ${attributes.period}.`,
    sound_capsule_highlight: `Spotify Sound Capsule emitted a ${attributes.highlight_type} highlight dated ${record.observed_at}.`,
    wrapped_metric: `Spotify Wrapped reported ${attributes.value} ${attributes.unit} for ${label} in ${attributes.period}.`,
    sound_capsule_period_metric: `Spotify Sound Capsule reported ${attributes.stream_count} streams and ${attributes.played_seconds} played seconds for ${attributes.period}.`,
  };
  const limitationByClass = {
    explicit: record.provenance?.source_system === "spotify_web_api"
      ? "This is your saved state in Spotify when Moondog read it; it shows what you keep, not how often you play it."
      : "This is an explicit current provider state, but the export does not include the original action timestamp.",
    curated:
      "Playlist inclusion is a curatorial signal, not proof of a permanent preference or the reason for inclusion.",
    behavioral:
      "The query and interacted result show bounded search intent, not durable preference.",
    provider_derived:
      "This is Spotify-generated interpretation or aggregation, not a direct user assertion or instruction.",
  };
  const dimensions = {
    library_track_saved: "taste.track_preference",
    library_album_saved: "taste.album_preference",
    library_artist_followed: "taste.artist_preference",
    library_track_banned: "taste.track_avoidance",
    library_artist_banned: "taste.artist_avoidance",
    playlist_track_added: "taste.track_curation",
    search_result_interacted: "intent.search",
    wrapped_track_ranked: "provider.track_rank",
    wrapped_artist_ranked: "provider.artist_rank",
    wrapped_album_ranked: "provider.album_rank",
    wrapped_genre_ranked: "provider.genre_rank",
    taste_artist_ranked: "provider.artist_rank",
    provider_interpretation: "provider.interpretation",
    sound_capsule_artist_ranked: "provider.artist_rank",
    sound_capsule_track_ranked: "provider.track_rank",
    top_artist_ranked: "provider.artist_rank",
    top_track_ranked: "provider.track_rank",
    sound_capsule_highlight: "provider.highlight",
    wrapped_metric: "provider.metric",
    sound_capsule_period_metric: "provider.metric",
  };
  const confidenceByClass = {
    explicit: 0.95,
    curated: 0.85,
    behavioral: 0.65,
    provider_derived: 0.5,
  };
  return explanation({
    evidenceId: record.profile_evidence_id,
    dimension: dimensions[record.evidence_kind] ?? "profile.context",
    value: label,
    direction: record.direction,
    basis: basisByKind[record.evidence_kind] ?? `The evidence came from ${source}.`,
    name: `${record.provenance.source_system}-${record.evidence_kind}`,
    confidence: confidenceByClass[record.strength_class] ?? 0.5,
    limitation:
      limitationByClass[record.strength_class] ??
      "This evidence must be interpreted within its provider-export context.",
  });
}

function playlistAddedAt(record) {
  const { attributes, observed_at: observed, provenance } = record;
  if (provenance.source_system !== "spotify_web_api" && provenance.source_system !== "spotify_account_data") return null;
  if (attributes.playlist_added_at === observed) return observed;
  // Older Spotify rows used the playlist modification or capture time when no item date was supplied.
  return observed === provenance.captured_at || observed === attributes.playlist_modified_at ? null : observed;
}

function playlistAnchor(records) {
  const byScope = new Map();
  const namesWithoutIds = new Set();
  const observedNamesWithIds = new Set();
  let latest = records[0];
  let addition;
  for (const record of records) {
    if (record.observed_at > latest.observed_at) latest = record;
    const added = playlistAddedAt(record);
    if (added && (!addition || added > addition.observed_at)) addition = record;
    const { playlist_id, playlist_ref_id, playlist_name } = record.attributes;
    const id = playlist_id || playlist_ref_id;
    if (!id) { namesWithoutIds.add(playlist_name); continue; }
    observedNamesWithIds.add(playlist_name);
    // Spotify's Account Data export identifies playlists by position and name within that export.
    // Live Spotify and playlist links retain service IDs. A repeated position within a playlist is one membership.
    const scope = record.provenance.source_system === "spotify_account_data"
      ? record.provenance.profile_import_id : record.provenance.source_system;
    const playlists = byScope.get(scope) ?? new Map();
    const previous = playlists.get(id);
    if (!previous || record.provenance.captured_at > previous.provenance.captured_at) playlists.set(id, record);
    byScope.set(scope, playlists);
  }
  const counts = new Map();
  for (const playlists of byScope.values()) {
    const named = new Map();
    for (const { attributes: { playlist_name: name } } of playlists.values()) named.set(name, (named.get(name) ?? 0) + 1);
    // Unrelated IDs from an export and a live read cannot prove additional playlists with the same name.
    for (const [name, count] of named) counts.set(name, Math.max(counts.get(name) ?? 0, count));
  }
  for (const name of namesWithoutIds) if (!observedNamesWithIds.has(name)) counts.set(name, 1);
  const { entity, provenance } = latest;
  return {
    track_ref_id: entity.track_ref_id, source_label: musicProviderLabel(provenance.source_system),
    label: entity.label, artist_credit: entity.artist_credit, ...(entity.release ? { release: entity.release } : {}),
    playlist_count: [...counts.values()].reduce((sum, count) => sum + count, 0),
    playlist_names: [...counts.keys()].sort(lexicalCompare),
    ...(addition ? { last_added_at: addition.observed_at } : {}),
    evidence_id: (addition ?? latest).profile_evidence_id,
  };
}

function evidenceGroups(records, eventAnalysis, explanations) {
  const byKind = new Map();
  for (const record of records) {
    const values = byKind.get(record.evidence_kind) ?? [];
    values.push(record);
    byKind.set(record.evidence_kind, values);
    explanations.set(record.profile_evidence_id, persistedExplanation(record));
  }
  const kind = (name) => byKind.get(name) ?? [];
  const trackMetrics = eventAnalysis.lifetime.tracks;
  const artistMetrics = eventAnalysis.lifetime.artists;

  const membershipsByTrack = new Map();
  for (const record of kind("playlist_track_added")) {
    const trackRefId = record.entity.track_ref_id;
    const memberships = membershipsByTrack.get(trackRefId) ?? [];
    memberships.push(record);
    membershipsByTrack.set(trackRefId, memberships);
  }
  const anchors = new Map([...membershipsByTrack].map(([id, memberships]) => [id, playlistAnchor(memberships)]));

  const savedTracks = kind("library_track_saved")
    .map((record) => ({
      record,
      metric: trackMetrics.get(record.entity.track_ref_id),
    }))
    .sort((left, right) => {
      const duration = (right.metric?.playedMs ?? 0) - (left.metric?.playedMs ?? 0);
      if (duration) return duration;
      const playlists =
        (anchors.get(right.record.entity.track_ref_id)?.playlist_count ?? 0) -
        (anchors.get(left.record.entity.track_ref_id)?.playlist_count ?? 0);
      if (playlists) return playlists;
      return lexicalCompare(left.record.entity.label, right.record.entity.label);
    })
    .map(({ record, metric }) => ({
      track_ref_id: record.entity.track_ref_id,
      source_label: musicProviderLabel(record.provenance.source_system),
      label: record.entity.label,
      artist_credit: record.entity.artist_credit,
      ...(record.entity.release ? { release: record.entity.release } : {}),
      ...(metric ? recordedMinutes(metric) : {}),
      evidence_id: record.profile_evidence_id,
    }));

  const playlistAnchors = [...anchors.values()].sort((left, right) =>
    right.playlist_count - left.playlist_count ||
    (trackMetrics.get(right.track_ref_id)?.playedMs ?? 0) - (trackMetrics.get(left.track_ref_id)?.playedMs ?? 0) ||
    lexicalCompare(left.label, right.label));

  const followedArtists = kind("library_artist_followed")
    .map((record) => ({
      record,
      metric: artistMetrics.get(normalizedText(record.entity.label)),
    }))
    .sort((left, right) => {
      const duration = (right.metric?.playedMs ?? 0) - (left.metric?.playedMs ?? 0);
      return duration || lexicalCompare(left.record.entity.label, right.record.entity.label);
    })
    .map(({ record, metric }) => ({
      name: record.entity.label,
      ...(metric ? recordedMinutes(metric) : {}),
      evidence_id: record.profile_evidence_id,
    }));

  const savedAlbums = kind("library_album_saved")
    .sort((left, right) => lexicalCompare(left.entity.label, right.entity.label))
    .map((record) => ({
      label: record.entity.label,
      artist_credit: record.entity.artist_credit,
      evidence_id: record.profile_evidence_id,
    }));

  const avoids = [
    ...kind("library_track_banned"),
    ...kind("library_artist_banned"),
  ].map((record) => ({
    entity_type: record.entity.entity_type,
    label: record.entity.label,
    ...(record.entity.artist_credit
      ? { artist_credit: record.entity.artist_credit }
      : {}),
    evidence_id: record.profile_evidence_id,
  }));

  const searchGroups = new Map();
  for (const record of kind("search_result_interacted")) {
    const key = normalizedText(record.entity.label);
    const group = searchGroups.get(key) ?? {
      query: record.entity.label,
      interactions: 0,
      entityTypes: new Set(),
      lastSearchedAt: record.observed_at,
      evidenceId: record.profile_evidence_id,
    };
    group.interactions += 1;
    group.entityTypes.add(record.attributes.result_entity_type);
    if (record.observed_at > group.lastSearchedAt) {
      group.lastSearchedAt = record.observed_at;
      group.evidenceId = record.profile_evidence_id;
    }
    searchGroups.set(key, group);
  }
  const searches = [...searchGroups.values()]
    .sort((left, right) => {
      if (right.interactions !== left.interactions) {
        return right.interactions - left.interactions;
      }
      return descendingTimestamp(left.lastSearchedAt, right.lastSearchedAt);
    })
    .map((group) => ({
      query: group.query,
      quoted_data: true,
      interactions: group.interactions,
      result_entity_types: [...group.entityTypes].sort(lexicalCompare),
      last_searched_at: group.lastSearchedAt,
      evidence_id: group.evidenceId,
    }));

  const providerArtistKinds = new Set([
    "wrapped_artist_ranked",
    "taste_artist_ranked",
    "sound_capsule_artist_ranked",
    "top_artist_ranked",
  ]);
  const providerTrackKinds = new Set([
    "wrapped_track_ranked",
    "sound_capsule_track_ranked",
    "top_track_ranked",
  ]);
  function providerRanked(kinds, outputType) {
    const groups = new Map();
    for (const record of records.filter((item) => kinds.has(item.evidence_kind))) {
      if (!record.entity.label) continue;
      const key = normalizedText(record.entity.label);
      const group = groups.get(key) ?? {
        label: record.entity.label,
        artistCredit: record.entity.artist_credit,
        bestRank: Number.MAX_SAFE_INTEGER,
        periods: new Set(),
        playedSeconds: 0,
        evidenceId: record.profile_evidence_id,
      };
      const rank = Number.isSafeInteger(record.attributes.rank)
        ? record.attributes.rank
        : Number.MAX_SAFE_INTEGER;
      if (rank < group.bestRank) {
        group.bestRank = rank;
        group.evidenceId = record.profile_evidence_id;
      }
      if (record.attributes.period) group.periods.add(record.attributes.period);
      if (Number.isSafeInteger(record.attributes.played_seconds)) {
        group.playedSeconds += record.attributes.played_seconds;
      }
      groups.set(key, group);
    }
    return [...groups.values()]
      .sort((left, right) => {
        if (right.playedSeconds !== left.playedSeconds) {
          return right.playedSeconds - left.playedSeconds;
        }
        if (left.bestRank !== right.bestRank) return left.bestRank - right.bestRank;
        return lexicalCompare(left.label, right.label);
      })
      .map((group) => ({
        ...(outputType === "artist"
          ? { name: group.label }
          : {
              label: group.label,
              ...(group.artistCredit
                ? { artist_credit: group.artistCredit }
                : {}),
            }),
        ...(group.bestRank < Number.MAX_SAFE_INTEGER
          ? { best_rank: group.bestRank }
          : {}),
        periods: [...group.periods].sort(lexicalCompare),
        ...(group.playedSeconds > 0
          ? { listening_minutes: minutes(group.playedSeconds * 1_000) }
          : {}),
        evidence_id: group.evidenceId,
      }));
  }

  const genres = kind("wrapped_genre_ranked")
    .filter((record) => record.entity.label)
    .sort((left, right) => left.attributes.rank - right.attributes.rank)
    .map((record) => ({
      name: record.entity.label,
      rank: record.attributes.rank,
      period: record.attributes.period,
      evidence_id: record.profile_evidence_id,
    }));
  const interpretations = kind("provider_interpretation").map((record) => ({
    kind: record.entity.label,
    text: record.attributes.text,
    quoted_data: true,
    evidence_id: record.profile_evidence_id,
  }));
  const highlights = kind("sound_capsule_highlight")
    .sort((left, right) => descendingTimestamp(left.observed_at, right.observed_at))
    .map((record) => ({
      kind: record.attributes.highlight_type,
      label: record.entity.label,
      ...(record.attributes.related_label
        ? { related_label: record.attributes.related_label }
        : {}),
      ...(record.attributes.metric_name
        ? {
            metric_name: record.attributes.metric_name,
            metric_value: record.attributes.metric_value,
          }
        : {}),
      observed_at: record.observed_at,
      evidence_id: record.profile_evidence_id,
    }));
  const metrics = [
    ...kind("wrapped_metric"),
    ...kind("sound_capsule_period_metric"),
  ].map((record) => ({
    name: record.entity.label,
    ...(record.attributes.value !== undefined
      ? { value: record.attributes.value, unit: record.attributes.unit }
      : {
          stream_count: record.attributes.stream_count,
          played_seconds: record.attributes.played_seconds,
        }),
    period: record.attributes.period,
    evidence_id: record.profile_evidence_id,
  }));

  return {
    byKind,
    savedTracks,
    playlistAnchors,
    followedArtists,
    savedAlbums,
    avoids,
    searches,
    providerArtists: providerRanked(providerArtistKinds, "artist"),
    providerTracks: providerRanked(providerTrackKinds, "track"),
    genres,
    interpretations,
    highlights,
    metrics,
  };
}

function slice(value, maximum) {
  return value.slice(0, maximum);
}

function listenerAssertions(subjectId, records, explanations) {
  const retracted = new Set(
    records
      .filter((record) => record?.operation === "retract")
      .map((record) => record.retracts_taste_event_id)
      .filter((value) => typeof value === "string"),
  );
  const superseded = new Set(
    records
      .filter((record) => record?.operation === "assert")
      .map((record) => record.supersedes_taste_event_id)
      .filter((value) => typeof value === "string"),
  );
  const assertions = records.filter(
    (record) =>
      record?.operation === "assert" &&
      record.subject_id?.toLowerCase() === subjectId &&
      !retracted.has(record.taste_event_id) &&
      !superseded.has(record.taste_event_id),
  );
  const items = assertions
    .sort((left, right) => {
      const time = descendingTimestamp(left.recorded_at, right.recorded_at);
      return time || lexicalCompare(right.taste_event_id, left.taste_event_id);
    })
    .map((record) => {
      const stance = record.signal_type === "avoidance" ? "avoid" : "like";
      const entityType = record.target?.entity_type;
      const label = record.target?.label;
      if (
        !new Set(["artist", "track"]).has(entityType) ||
        typeof label !== "string" ||
        !label.trim()
      ) {
        throw new TypeError("Stored listener correction target is invalid");
      }
      const artistCredit = record.extensions?.["moondog.artist_credit"];
      const value = artistCredit ? `${label} - ${artistCredit}` : label;
      explanations.set(
        record.taste_event_id,
        explanation({
          evidenceId: record.taste_event_id,
          dimension: `taste.${entityType}_${
            stance === "avoid" ? "avoidance" : "preference"
          }`,
          value,
          direction: "supports",
          basis: `You said ${stance === "avoid" ? `to keep ${JSON.stringify(value)} out` : `you like ${JSON.stringify(value)}`} on ${day(record.occurred_at)}.`,
          name: "explicit-listener-correction",
          confidence: 1,
          limitation:
            "This is your own choice. You can change or undo it any time, and it doesn't rewrite your listening history.",
        }),
      );
      return {
        correction_id: record.taste_event_id,
        evidence_id: record.taste_event_id,
        entity_type: entityType,
        label: label.trim(),
        ...(typeof artistCredit === "string" && artistCredit.trim()
          ? { artist_credit: artistCredit.trim() }
          : {}),
        stance,
        strength: record.strength,
        asserted_at: record.occurred_at,
        ...(typeof record.note === "string" && record.note.trim()
          ? { note: record.note.trim() }
          : {}),
      };
    });
  return {
    active: items,
    preferences: items.filter((item) => item.stance === "like"),
    avoids: items.filter((item) => item.stance === "avoid"),
    total_assertions: records.filter((record) => record?.operation === "assert")
      .length,
    retractions: records.filter((record) => record?.operation === "retract")
      .length,
  };
}

function combinedAvoids(listenerAvoids, providerAvoids) {
  const selected = new Map();
  for (const item of [...listenerAvoids, ...providerAvoids]) {
    const key = [
      item.entity_type,
      normalizedText(item.label),
      normalizedText(item.artist_credit ?? ""),
    ].join("\0");
    if (!selected.has(key)) selected.set(key, item);
  }
  return [...selected.values()];
}

// The shared Avoid check of every play path (src/core/listener-avoids.mjs), for history tracks.
function historyAvoidCheck(direct, evidence) {
  const gate = createAvoidGate(combinedAvoids(direct.avoids, evidence.avoids));
  return (track) => gate.size > 0 &&
    gate.avoidsTrack({ title: track.title, artist_credit: track.artist, artists: track.artists?.length ? track.artists : [track.artist] });
}

function assertionMatchesTrack(assertion, track) {
  if (assertion.entity_type === "artist") {
    return normalizedText(assertion.label) === normalizedText(track.artist);
  }
  if (assertion.entity_type !== "track") return false;
  if (normalizedText(assertion.label) !== normalizedText(track.title)) {
    return false;
  }
  return !assertion.artist_credit ||
    normalizedText(assertion.artist_credit) === normalizedText(track.artist);
}

function rediscoverySignal(track, evidence, direct) {
  if (direct.preferences.some((item) => assertionMatchesTrack(item, track))) {
    return { rank: 4, value: "explicit listener preference" };
  }
  if (
    evidence.savedTracks.some(
      (item) => item.track_ref_id === track.trackRefId,
    )
  ) {
    return { rank: 3, value: "saved-library state" };
  }
  if (
    evidence.playlistAnchors.some(
      (item) => item.track_ref_id === track.trackRefId,
    )
  ) {
    return { rank: 2, value: "private playlist curation" };
  }
  return { rank: 1, value: "historical attention only" };
}

function rediscoveryPeakYear(track) {
  const byTime = fullyTimed(track);
  return [...track.years.entries()]
    .sort(([leftYear, left], [rightYear, right]) => {
      if (byTime && right.playedMs !== left.playedMs) {
        return right.playedMs - left.playedMs;
      }
      if (right.playCount !== left.playCount) {
        return right.playCount - left.playCount;
      }
      return leftYear - rightYear;
    })
    .map(([year, aggregate]) => ({
      year,
      play_count: aggregate.playCount,
      engaged_play_count: aggregate.engagedPlayCount,
      explicit_skips: aggregate.skippedCount,
      listening_minutes: minutes(aggregate.playedMs),
      played_ms: aggregate.playedMs,
      plays: aggregate,
    }))[0] ?? null;
}

function* rediscoveryTracks(
  subjectId,
  eventAnalysis,
  evidence,
  direct,
  explanations,
) {
  const latestMs = Date.parse(eventAnalysis.latest ?? "");
  if (!Number.isFinite(latestMs)) return [];
  const avoided = historyAvoidCheck(direct, evidence);
  const candidates = (yield* mapInParts(eventAnalysis.lifetime.tracks.values(), (track) => {
      const lastPlayedMs = Date.parse(track.lastPlayedAt);
      const quietDays = Math.floor((latestMs - lastPlayedMs) / dayMs);
      const signal = rediscoverySignal(track, evidence, direct);
      return {
        track,
        quietDays,
        signal,
        peak: rediscoveryPeakYear(track),
      };
    }))
    .filter(
      ({ track, quietDays }) =>
        quietDays >= recentWindowDays &&
        track.playCount >= rediscoveryMinimumPlays &&
        track.engagedPlayCount >= rediscoveryMinimumEngagedPlays &&
        (!fullyTimed(track) || track.playedMs >= rediscoveryMinimumPlayedMs) &&
        track.engagedPlayCount >= track.skippedCount &&
        !avoided(track),
    );
  const byTime = candidates.every(({ track }) => fullyTimed(track));
  yield;
  return yield* mapInParts(candidates
    .sort((left, right) => {
      if (right.signal.rank !== left.signal.rank) {
        return right.signal.rank - left.signal.rank;
      }
      if (byTime && right.track.playedMs !== left.track.playedMs) {
        return right.track.playedMs - left.track.playedMs;
      }
      if (right.track.engagedPlayCount !== left.track.engagedPlayCount) {
        return right.track.engagedPlayCount - left.track.engagedPlayCount;
      }
      if (right.quietDays !== left.quietDays) {
        return right.quietDays - left.quietDays;
      }
      const titleOrder = lexicalCompare(left.track.title, right.track.title);
      return titleOrder || lexicalCompare(left.track.artist, right.track.artist);
    }), ({ track, quietDays, signal, peak }) => {
      const evidenceId = aggregateEvidenceId(
        subjectId,
        "track-rediscovery",
        `${track.trackRefId}\0${eventAnalysis.latest}`,
      );
      explanations.set(
        evidenceId,
        explanation({
          evidenceId,
          dimension: "listening.rediscovery_candidate",
          value: `${track.title} - ${track.artist}`,
          basis: `${plural(track.playCount, "play")}${unskippedNote(track)}${listeningTime(track)}, from ${day(track.firstPlayedAt)} to ${day(track.lastPlayedAt)}. No further plays recorded for ${plural(quietDays, "day")}, through the last play in this history on ${day(eventAnalysis.latest)} (UTC). The strongest reason to bring it back is ${signalPhrase(signal.value)}.`,
          name: "listening-track-rediscovery",
          confidence:
            signal.rank === 4
              ? 0.95
              : confidenceForCount(track.engagedPlayCount, 0.58, 0.88),
          limitation:
            "This is a nudge to listen again, not proof you liked it or stopped on purpose. Gaps in your history can make the quiet look longer than it was.",
        }),
      );
      return {
        track_ref_id: track.trackRefId,
        label: track.title,
        artist_credit: track.artist,
        ...(track.release ? { release: track.release } : {}),
        identity_status: track.identityStatus,
        play_count: track.playCount,
        engaged_play_count: track.engagedPlayCount,
        ...recordedMinutes(track),
        ...recordedSkips(track),
        first_played_at: track.firstPlayedAt,
        last_played_at: track.lastPlayedAt,
        quiet_days: quietDays,
        rediscovery_signal: signal.value,
        ...(peak
          ? {
              peak_year: peak.year,
              peak_year_play_count: peak.play_count,
              ...recordedMinutes(peak.plays, "peak_year_listening_minutes"),
            }
          : {}),
        evidence_id: evidenceId,
      };
    });
}

function historicalReturnGaps(track) {
  const timestamps = track.engagedPlayedAt
    .filter(({ milliseconds }) => Number.isFinite(milliseconds))
    .sort((left, right) => left.milliseconds - right.milliseconds);
  const returns = [];
  for (let index = 1; index < timestamps.length; index += 1) {
    const gapDays = Math.floor(
      (timestamps[index].milliseconds - timestamps[index - 1].milliseconds) /
        dayMs,
    );
    if (gapDays < historicalReturnMinimumGapDays) continue;
    returns.push({
      gap_days: gapDays,
      returned_at: timestamps[index].value,
    });
  }
  return returns;
}

function* historicalReturnTracks(
  subjectId,
  eventAnalysis,
  evidence,
  direct,
  explanations,
) {
  const avoided = historyAvoidCheck(direct, evidence);
  const candidates = (yield* mapInParts(eventAnalysis.lifetime.tracks.values(), (track) => ({
      track,
      returns: historicalReturnGaps(track),
      signal: rediscoverySignal(track, evidence, direct),
    })))
    .filter(
      ({ track, returns }) =>
        returns.length > 0 &&
        track.playCount >= historicalReturnMinimumPlays &&
        track.engagedPlayCount >= historicalReturnMinimumEngagedPlays &&
        (!fullyTimed(track) || track.playedMs >= historicalReturnMinimumPlayedMs) &&
        track.engagedPlayCount >= track.skippedCount &&
        !avoided(track),
    );
  const byTime = candidates.every(({ track }) => fullyTimed(track));
  yield;
  return yield* mapInParts(candidates
    .sort((left, right) => {
      if (right.returns.length !== left.returns.length) {
        return right.returns.length - left.returns.length;
      }
      const leftLongest = Math.max(
        ...left.returns.map((item) => item.gap_days),
      );
      const rightLongest = Math.max(
        ...right.returns.map((item) => item.gap_days),
      );
      if (rightLongest !== leftLongest) return rightLongest - leftLongest;
      if (right.signal.rank !== left.signal.rank) {
        return right.signal.rank - left.signal.rank;
      }
      if (byTime && right.track.playedMs !== left.track.playedMs) {
        return right.track.playedMs - left.track.playedMs;
      }
      if (right.track.engagedPlayCount !== left.track.engagedPlayCount) {
        return right.track.engagedPlayCount - left.track.engagedPlayCount;
      }
      const titleOrder = lexicalCompare(left.track.title, right.track.title);
      return titleOrder || lexicalCompare(left.track.artist, right.track.artist);
    }), ({ track, returns, signal }) => {
      const longestGapDays = Math.max(
        ...returns.map((item) => item.gap_days),
      );
      const latestReturn = returns.at(-1);
      const evidenceId = aggregateEvidenceId(
        subjectId,
        "track-historical-return",
        `${track.trackRefId}\0${returns.length}\0${longestGapDays}\0${latestReturn.returned_at}`,
      );
      explanations.set(
        evidenceId,
        explanation({
          evidenceId,
          dimension: "listening.historical_return",
          value: `${track.title} - ${track.artist}`,
          basis: `${plural(track.playCount, "play")}${unskippedNote(track)}${listeningTime(track)}, from ${day(track.firstPlayedAt)} to ${day(track.lastPlayedAt)}. It came back ${returns.length === 1 ? "once" : `${returns.length} times`} after ${historicalReturnMinimumGapDays}+ days away; the longest time away was ${plural(longestGapDays, "day")}.${signalNote(signal.value)}`,
          name: "listening-track-historical-return",
          confidence: confidenceForCount(
            track.engagedPlayCount + returns.length,
            0.58,
            0.9,
          ),
          limitation:
            "A song coming back after a long time is a pattern. It doesn't prove you like it, miss it, or left it on purpose. Gaps in your history or renamed tracks can stretch or split the pattern.",
        }),
      );
      return {
        track_ref_id: track.trackRefId,
        label: track.title,
        artist_credit: track.artist,
        ...(track.release ? { release: track.release } : {}),
        identity_status: track.identityStatus,
        play_count: track.playCount,
        engaged_play_count: track.engagedPlayCount,
        ...recordedMinutes(track),
        ...recordedSkips(track),
        first_played_at: track.firstPlayedAt,
        last_played_at: track.lastPlayedAt,
        return_count: returns.length,
        longest_gap_days: longestGapDays,
        latest_return_at: latestReturn.returned_at,
        latest_return_gap_days: latestReturn.gap_days,
        historical_return_signal: signal.value,
        evidence_id: evidenceId,
      };
    });
}

function evenlySpaced(values, maximum) {
  if (values.length <= maximum) return [...values];
  if (maximum === 1) {
    return [
      [...values].sort((left, right) => {
        if (right.strength !== left.strength) {
          return right.strength - left.strength;
        }
        return right.year - left.year;
      })[0],
    ];
  }
  const selected = [];
  for (let index = 0; index < maximum; index += 1) {
    const position = Math.round((index * (values.length - 1)) / (maximum - 1));
    const value = values[position];
    if (!selected.includes(value)) selected.push(value);
  }
  return selected;
}

function* timeCapsuleRanking(
  eventAnalysis,
  evidence,
  direct,
) {
  const avoided = historyAvoidCheck(direct, evidence);
  const byYear = new Map();
  const due = pace();
  for (const track of eventAnalysis.lifetime.tracks.values()) {
    if (due()) yield;
    if (avoided(track)) continue;
    const peak = rediscoveryPeakYear(track);
    if (
      !peak ||
      peak.engaged_play_count < timeCapsuleMinimumEngagedPlays ||
      (fullyTimed(peak.plays) &&
        peak.listening_minutes < minutes(timeCapsuleMinimumPlayedMs)) ||
      peak.engaged_play_count < peak.explicit_skips
    ) {
      continue;
    }
    const values = byYear.get(peak.year) ?? [];
    values.push({
      track,
      peak,
      signal: rediscoverySignal(track, evidence, direct),
    });
    byYear.set(peak.year, values);
  }
  if (byYear.size < timeCapsuleMinimumYears) return [];

  const byTime = [...byYear.values()].every((values) =>
    values.every(({ track }) => fullyTimed(track)),
  );
  return [...byYear.entries()]
    .sort(([left], [right]) => left - right)
    .map(([year, values]) => {
      values.sort((left, right) => {
        if (byTime && right.peak.played_ms !== left.peak.played_ms) {
          return right.peak.played_ms - left.peak.played_ms;
        }
        if (
          right.peak.engaged_play_count !== left.peak.engaged_play_count
        ) {
          return right.peak.engaged_play_count - left.peak.engaged_play_count;
        }
        if (right.signal.rank !== left.signal.rank) {
          return right.signal.rank - left.signal.rank;
        }
        if (byTime && right.track.playedMs !== left.track.playedMs) {
          return right.track.playedMs - left.track.playedMs;
        }
        const titleOrder = lexicalCompare(left.track.title, right.track.title);
        return titleOrder || lexicalCompare(left.track.artist, right.track.artist);
      });
      // Each other year uses one artist, so no pick looks past this many different ones.
      const artists = new Set();
      const contenders = values.filter(({ track }) => artists.size < byYear.size && artists.add(track.artistKey));
      return {
        year,
        values: contenders,
        strength: byTime
          ? values[0].peak.played_ms
          : values[0].peak.engaged_play_count,
      };
    });
}

function timeCapsuleTracks(subjectId, rankedYears, explanations, maximum) {
  const selectedYears = evenlySpaced(rankedYears, maximum).sort(
    (left, right) => left.year - right.year,
  );
  const usedArtists = new Set();
  return selectedYears.map(({ year, values }) => {
    const selected =
      values.find(
        ({ track }) => !usedArtists.has(normalizedText(track.artist)),
      ) ?? values[0];
    const { track, peak, signal } = selected;
    const peakPlays = track.years.get(year);
    usedArtists.add(normalizedText(track.artist));
    const evidenceId = aggregateEvidenceId(
      subjectId,
      "track-time-capsule",
      `${track.trackRefId}\0${year}`,
    );
    explanations.set(
      evidenceId,
      explanation({
        evidenceId,
        dimension: "listening.time_capsule_representative",
        value: `${track.title} - ${track.artist}`,
        basis: `${year} is this song's biggest year in your history: ${plural(peak.play_count, "play")}${unskippedNote(peakPlays)}${listeningTime(peakPlays)}. Songs you asked me to keep out are never picked.${signalNote(signal.value)}`,
        name: "listening-time-capsule",
        confidence: confidenceForCount(peak.engaged_play_count, 0.55, 0.88),
        limitation:
          "One song stands in for the year. That doesn't mean it defined the year, that you found it then, or that you still love it. Gaps in your history can change the pick.",
      }),
    );
    return {
      track_ref_id: track.trackRefId,
      label: track.title,
      artist_credit: track.artist,
      ...(track.release ? { release: track.release } : {}),
      identity_status: track.identityStatus,
      capsule_year: year,
      year_play_count: peak.play_count,
      year_engaged_play_count: peak.engaged_play_count,
      ...recordedMinutes(peakPlays, "year_listening_minutes"),
      ...recordedSkips(peakPlays, "year_explicit_skips"),
      lifetime_play_count: track.playCount,
      ...recordedMinutes(track, "lifetime_listening_minutes"),
      representative_signal: signal.value,
      evidence_id: evidenceId,
    };
  });
}

// Plays Moondog started, one row per song, kept apart from the listener's own rankings.
// Adopted means the listener later played the song again on their own.
function moondogSuggestionTracks(rows, adoptedSuggestionIds) {
  const tracks = new Map();
  for (const row of rows) {
    const metadata = trackFields(row);
    const track = tracks.get(metadata.trackRefId) ?? {
      label: metadata.title, artist_credit: metadata.artist, play_count: 0,
      last_played_at: row.event.occurred_at, adopted: false,
    };
    track.play_count += 1;
    if (row.event.occurred_at > track.last_played_at) track.last_played_at = row.event.occurred_at;
    track.adopted ||= adoptedSuggestionIds.has(row.moondog_suggestion_id);
    tracks.set(metadata.trackRefId, track);
  }
  return [...tracks.values()].sort((left, right) => right.play_count - left.play_count ||
    descendingTimestamp(left.last_played_at, right.last_played_at) || lexicalCompare(left.label, right.label));
}

export function projectListeningProfile({ maxItems = 10, ...input } = {}) {
  const profile = analyzeListeningProfile(input);
  const { summary, capsuleExplanations } = profile.view(maxItems);
  return {
    summary,
    explanations: new Map([...profile.explanations, ...capsuleExplanations]),
    rankingWindows: profile.rankingWindows,
    catalog: profile.catalog,
    lyricExclusions: profile.lyricExclusions,
  };
}

/**
 * Everything about a history that does not depend on how many items a list shows. `view` cuts
 * a summary of one size from it, so one pass through the plays serves every size.
 */
export function analyzeListeningProfile(input) {
  const steps = listeningProfileSteps(input);
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}

/** The same work with a stop after each part of it, for a caller that answers others in between. */
export function* listeningProfileSteps(input) {
  try {
    return yield* analyzeProfile(input);
  } finally {
    // These only save work, so another analysis that ran between the steps may clear them too.
    folded.clear();
    describedTracks.clear();
    calendarMonths.clear();
  }
}

function* analyzeProfile({
  subjectId,
  eventRows = [],
  profileEvidence = [],
  tasteEvents = [],
  adoptedSuggestionIds = new Set(),
}) {
  if (typeof subjectId !== "string" || !subjectId.trim()) {
    throw new TypeError("Listening profile subject ID is required");
  }
  if (
    !Array.isArray(eventRows) ||
    !Array.isArray(profileEvidence) ||
    !Array.isArray(tasteEvents)
  ) {
    throw new TypeError("Listening profile inputs are invalid");
  }
  const normalizedSubjectId = subjectId.toLowerCase();
  const explanations = new Map();
  const events = yield* aggregateEvents(normalizedSubjectId, eventRows, explanations);
  yield;
  const monthlyActivity = yield* aggregateMonthlyActivity(
    normalizedSubjectId,
    events,
    explanations,
  );
  yield;
  const listeningSeasons = yield* aggregateListeningSeasons(
    normalizedSubjectId,
    events,
    explanations,
  );
  yield;
  const deduplicatedEvidence = deduplicateProfileEvidence(profileEvidence);
  const evidence = evidenceGroups(
    deduplicatedEvidence,
    events,
    explanations,
  );
  const direct = listenerAssertions(
    normalizedSubjectId,
    tasteEvents,
    explanations,
  );
  yield;
  const rediscovery = yield* rediscoveryTracks(
    normalizedSubjectId,
    events,
    evidence,
    direct,
    explanations,
  );
  yield;
  const historicalReturns = yield* historicalReturnTracks(
    normalizedSubjectId,
    events,
    evidence,
    direct,
    explanations,
  );
  const timeCapsuleYears = yield* timeCapsuleRanking(
    events,
    evidence,
    direct,
  );
  yield;
  const relationships = artistRelationships(
    normalizedSubjectId,
    events,
    explanations,
  );
  const transitions = yearlyArtistTransitions(
    normalizedSubjectId,
    events,
    explanations,
  );
  yield;
  const releases = yield* releaseDepth(
    normalizedSubjectId,
    events,
    explanations,
  );
  yield;
  const sessions = yield* listeningSessionSummary(
    normalizedSubjectId,
    events,
    explanations,
  );
  yield;
  const backToBack = yield* backToBackTracks(
    normalizedSubjectId,
    events,
    evidence,
    direct,
    explanations,
  );
  yield;
  const kindCounts = Object.fromEntries(
    [...evidence.byKind.entries()]
      .map(([kind, values]) => [kind, values.length])
      .sort(([left], [right]) => lexicalCompare(left, right)),
  );
  const distinctTracks = events.lifetime.tracks.size;
  const resolvedTracks = [...events.lifetime.tracks.values()].filter(
    (track) => track.identityStatus === "resolved",
  ).length;
  const crossFormatLinkedRows = eventRows.filter(
    (row) => typeof row?.cross_format_source_track_ref_id === "string",
  );
  const crossFormatTrackLinks = new Set(
    crossFormatLinkedRows.map((row) => row.cross_format_source_track_ref_id),
  ).size;
  yield;
  const crossFormatAmbiguousRows = eventRows.filter(
    (row) => typeof row?.cross_format_ambiguous_track_ref_id === "string",
  );
  const crossFormatAmbiguousTracks = new Set(
    crossFormatAmbiguousRows.map(
      (row) => row.cross_format_ambiguous_track_ref_id,
    ),
  ).size;
  yield;
  const latestProviderCapture = deduplicatedEvidence.reduce(
    (latest, record) =>
      !latest || record.provenance.captured_at > latest
        ? record.provenance.captured_at
        : latest,
    null,
  );
  const latestCorrectionCapture = tasteEvents.reduce(
    (latest, record) =>
      typeof record?.recorded_at === "string" &&
      (!latest || record.recorded_at > latest)
        ? record.recorded_at
        : latest,
    null,
  );
  const latestListeningCapture = eventRows.reduce(
    (latest, row) => {
      const capturedAt = row?.event?.provenance?.captured_at;
      return typeof capturedAt === "string" &&
        (!latest || capturedAt > latest)
        ? capturedAt
        : latest;
    },
    null,
  );
  yield;
  const listeningProviders = [
    ...new Set(
      eventRows
        .map((row) => row?.event?.provenance?.external_ref?.system)
        .map((system) => {
          if (typeof system !== "string") return null;
          if (system.startsWith("spotify")) return "spotify";
          if (system.startsWith("listenbrainz")) return "listenbrainz";
          if (system === "youtube_music") return "youtube_music";
          if (system === "lastfm") return "lastfm";
          if (system === "apple_music") return "apple_music";
          if (system === "local") return "local";
          return "other";
        })
        .filter(Boolean),
    ),
  ].sort(lexicalCompare);
  const latestProfileCapture = [
    latestProviderCapture,
    latestCorrectionCapture,
    latestListeningCapture,
  ]
    .filter(Boolean)
    .sort()
    .at(-1) ?? null;
  const lengthNote = events.recorded.time === "all"
    ? ""
    : " if every play has a recorded length";
  // A summary is cut after this pass, so keep its totals and rankings and let the plays go.
  const { eligible, moondogStarted, lifetime, recent, ...totals } = events;
  const listening = {
    ...totals,
    lifetime: { rankedArtists: lifetime.rankedArtists, rankedTracks: lifetime.rankedTracks },
    recent: { rankedArtists: recent.rankedArtists, rankedTracks: recent.rankedTracks },
  };
  const effectivePlays = eventRows.length;
  const profiledPlays = eligible.length;
  const moondogPlays = moondogStarted.length;
  const summaryView = (maxItems, timeCapsule) => ({
    summary: {
      schema_version: LISTENING_PROFILE_SCHEMA_VERSION,
      coverage: {
        effective_listening_events: effectivePlays,
        profiled_listening_events: profiledPlays,
        events_with_played_duration: listening.eventsWithPlayedDuration,
        distinct_tracks: distinctTracks,
        resolved_tracks: resolvedTracks,
        cross_format_track_links: crossFormatTrackLinks,
        cross_format_linked_events: crossFormatLinkedRows.length,
        cross_format_ambiguous_tracks: crossFormatAmbiguousTracks,
        cross_format_ambiguous_events: crossFormatAmbiguousRows.length,
        ...(listening.recorded.time === "none"
          ? {}
          : { listening_hours: hours(listening.profiledPlayedMs) }),
        earliest_played_at: listening.earliest,
        latest_played_at: listening.latest,
        profile_evidence_records: deduplicatedEvidence.length,
        collection_tracks: new Set(deduplicatedEvidence.filter((record) => ["library_track_saved", "playlist_track_added"].includes(record.evidence_kind)).map((record) => record.entity.track_ref_id)).size,
        collection_sources: [...new Set(deduplicatedEvidence.map((record) => record.provenance.source_system))].sort().map((system) => {
          const records = deduplicatedEvidence.filter((record) => record.provenance.source_system === system);
          const count = (kind) => records.filter((record) => record.evidence_kind === kind).length;
          return { system, label: musicProviderLabel(system), evidence_records: records.length,
            tracks: new Set(records.filter((record) => ["library_track_saved", "playlist_track_added"].includes(record.evidence_kind)).map((record) => record.entity.track_ref_id)).size,
            saved_tracks: count("library_track_saved"), saved_albums: count("library_album_saved"),
            followed_artists: count("library_artist_followed"), playlist_memberships: count("playlist_track_added") };
        }),
        listener_assertion_events: direct.total_assertions,
        active_listener_assertions: direct.active.length,
        listener_retractions: direct.retractions,
        saved_tracks: evidence.byKind.get("library_track_saved")?.length ?? 0,
        saved_albums: evidence.byKind.get("library_album_saved")?.length ?? 0,
        followed_artists:
          evidence.byKind.get("library_artist_followed")?.length ?? 0,
        playlist_memberships:
          evidence.byKind.get("playlist_track_added")?.length ?? 0,
        verified_search_interactions:
          evidence.byKind.get("search_result_interacted")?.length ?? 0,
        evidence_by_kind: kindCounts,
      },
      listening_behavior: {
        enduring_artists: slice(listening.lifetime.rankedArtists, maxItems),
        recent_artists: slice(listening.recent.rankedArtists, maxItems),
        repeat_tracks: slice(listening.lifetime.rankedTracks, maxItems),
        recent_tracks: slice(listening.recent.rankedTracks, maxItems),
        rediscovery_tracks: slice(rediscovery, maxItems),
        historical_return_tracks: slice(historicalReturns, maxItems),
        time_capsule_tracks: timeCapsule,
        history_arc: listening.historyArc,
        monthly_activity: monthlyActivity,
        listening_seasons: listeningSeasons,
        movement: Object.fromEntries(
          ["fading", "returning", "rising"].map((label) => [
            label,
            listening.lifetime.rankedArtists
              .filter((artist) => artist.trajectory === label)
              .slice(0, Math.min(maxItems, movementViewLimit)),
          ]),
        ),
        artist_relationships: slice(relationships, maxItems),
        year_transitions: slice(transitions, 12),
        release_depth: slice(releases, maxItems),
        session_summary: sessions,
        back_to_back_tracks: slice(backToBack, maxItems),
        context: {
          ...listening.context,
          rediscovery_quiet_days: recentWindowDays,
          rediscovery_minimum_plays: rediscoveryMinimumPlays,
          rediscovery_minimum_engaged_plays: rediscoveryMinimumEngagedPlays,
          rediscovery_minimum_listening_minutes: minutes(
            rediscoveryMinimumPlayedMs,
          ),
          historical_return_minimum_gap_days:
            historicalReturnMinimumGapDays,
          historical_return_minimum_plays: historicalReturnMinimumPlays,
          historical_return_minimum_engaged_plays:
            historicalReturnMinimumEngagedPlays,
          historical_return_minimum_listening_minutes: minutes(
            historicalReturnMinimumPlayedMs,
          ),
          time_capsule_minimum_years: timeCapsuleMinimumYears,
          time_capsule_minimum_engaged_plays:
            timeCapsuleMinimumEngagedPlays,
          time_capsule_minimum_listening_minutes: minutes(
            timeCapsuleMinimumPlayedMs,
          ),
          relationship_minimum_years: relationshipMinimumYears,
          movement_minimum_plays: movementMinimumPlays,
          movement_minimum_years: movementMinimumYears,
          movement_minimum_year_plays: movementMinimumYearPlays,
          movement_minimum_latest_plays: movementMinimumLatestPlays,
          continuity_artist_limit: continuityArtistLimit,
          release_minimum_distinct_tracks: releaseMinimumDistinctTracks,
          session_gap_minutes: sessionGapMinutes,
          extended_sequence_minimum_plays: extendedSequenceMinimumPlays,
          back_to_back_minimum_consecutive_plays:
            backToBackMinimumConsecutivePlays,
          back_to_back_minimum_played_seconds:
            backToBackMinimumPlayedMs / 1_000,
          back_to_back_maximum_gap_minutes:
            backToBackMaximumGapMinutes,
          monthly_activity_maximum_months: monthlyActivityMaximumMonths,
          listening_season_maximum_seasons:
            listeningSeasonMaximumSeasons,
        },
      },
      curated_preferences: {
        saved_tracks: slice(evidence.savedTracks, maxItems),
        playlist_anchors: slice(evidence.playlistAnchors, maxItems).map((item) => ({
          ...item, playlist_names: item.playlist_names.slice(0, 3),
        })),
        followed_artists: slice(evidence.followedArtists, maxItems),
        saved_albums: slice(evidence.savedAlbums, maxItems),
        avoids: slice(combinedAvoids(direct.avoids, evidence.avoids), maxItems),
      },
      listener_assertions: {
        active: slice(direct.active, maxItems),
        preferences: slice(direct.preferences, maxItems),
        avoids: slice(direct.avoids, maxItems),
        retractions: direct.retractions,
      },
      search_intent: slice(evidence.searches, maxItems),
      provider_signals: {
        artists: slice(evidence.providerArtists, maxItems),
        tracks: slice(evidence.providerTracks, maxItems),
        genres: slice(evidence.genres, maxItems),
        interpretations: slice(evidence.interpretations, 2),
        highlights: slice(evidence.highlights, Math.min(maxItems, 4)),
        metrics: slice(evidence.metrics, Math.min(maxItems, 8)),
      },
      source: {
        kind: "private_effective_listening_evidence",
        providers: listeningProviders,
        listening_range: {
          earliest: listening.earliest,
          latest: listening.latest,
        },
        profile_captured_at: latestProfileCapture,
      },
      limitations: [
        "Plays and listening time show attention, not love. A song can be on repeat because it was stuck in your head.",
        ...(listeningProviders.includes("spotify")
          ? [
              "A skip is a moment, not a verdict. Private-session plays are left out of the rankings.",
            ]
          : []),
        ...(listeningProviders.includes("listenbrainz")
          ? [
              "ListenBrainz records when a song started. Listens without a duration count as plays but add no minutes, and a song is only matched when ListenBrainz linked it to MusicBrainz.",
            ]
          : []),
        ...(listeningProviders.length > 1
          ? [
              "Plays from different services are combined, but the same song on two services stays two songs unless both point to the same recording.",
            ]
          : []),
        "Years follow UTC, so a late night can land on the next day.",
        ...(monthlyActivity
          ? [
              "Months follow UTC, and at most 240 are shown. A blank month means no history was kept, not that you stopped listening.",
            ]
          : []),
        ...(listeningSeasons
          ? [
              "Seasons are three-month windows in UTC, up to 80 of them. The top artist and song describe those months only, not your mood or what was happening in your life.",
            ]
          : []),
        "A song counts as new the first time it shows up in your history, which is not always when you found it.",
        `Songs worth another listen need at least 3 plays, 2 of them not skipped, 10 minutes in all${lengthNote}, and no recorded play for at least ${recentWindowDays} days by the end of this history${listening.latest ? ` on ${day(listening.latest)} (UTC)` : ""}. They are nudges to listen again, not claims that you love them.`,
        `Songs that came back need at least 3 plays, none skipped, 10 minutes in all${lengthNote}, and one gap of at least 180 days. That is a pattern, not proof you missed them or left them on purpose.`,
        "The Time Machine needs at least two years with enough listening and picks at most one song per year. A pick does not mean the song defined that year, or that you still love it.",
        "An artist counts as staying with you after at least two years in your history, including the latest. How much your top artists change year to year says nothing about whether your taste really changed.",
        "A record counts as one you went deep on after at least three of its tracks. That does not mean you played the whole album, in order, or that you own or like it.",
        ...(sessions
          ? [
              "Listening stretches are estimated from when each Spotify song stopped, with a new one after 30 quiet minutes. They say nothing about what you were doing, where you were, or how you felt.",
            ]
          : []),
        ...(backToBack.length > 0
          ? [
              "Played back to back means the same song twice or more in a row, each play at least 30 seconds, not skipped, and within 30 minutes of the last. It could be love, or repeat mode, or falling asleep.",
            ]
          : []),
        ...(deduplicatedEvidence.length > 0
          ? [
              "Taste Profile, Wrapped, and Sound Capsule are Spotify's reading of you, not something you said.",
            ]
          : []),
        ...(moondogPlays > 0
          ? [
              "Songs Moondog queued or played for you are left out of the rankings. Playing one again later on your own counts as yours.",
            ]
          : []),
        "What you tell Moondog counts for more than what the data suggests, you can undo it any time, and it never rewrites your history.",
      ],
    },
  });
  return {
    view(maxItems) {
      if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 50) {
        throw new TypeError("Listening profile maxItems is invalid");
      }
      const capsuleExplanations = new Map();
      const timeCapsule = timeCapsuleTracks(normalizedSubjectId, timeCapsuleYears, capsuleExplanations, maxItems);
      return { ...summaryView(maxItems, timeCapsule), capsuleExplanations };
    },
    explanations,
    // The builder ranks only the listener's eligible plays in each window.
    rankingWindows: { lifetime: events.lifetime.measurement, recent: events.recent.measurement },
    // Host-only complete evidence catalogs. Bound pages after selecting a section.
    catalog: {
      history_artists: events.lifetime.rankedArtists,
      history_tracks: events.lifetime.rankedTracks,
      recent_artists: events.recent.rankedArtists,
      recent_tracks: events.recent.rankedTracks,
      history_years: events.historyArc,
      history_releases: releases,
      saved_tracks: evidence.savedTracks,
      playlist_tracks: evidence.playlistAnchors,
      saved_albums: evidence.savedAlbums,
      followed_artists: evidence.followedArtists,
      provider_genres: evidence.genres,
      listener_preferences: direct.preferences,
      listener_avoids: combinedAvoids(direct.avoids, evidence.avoids),
      ...(events.moondogStarted.length ? { moondog_suggestions: moondogSuggestionTracks(events.moondogStarted, adoptedSuggestionIds) } : {}),
      provider_evidence: deduplicatedEvidence.map((record) => ({
        evidence_id: record.profile_evidence_id,
        evidence_kind: record.evidence_kind,
        entity_type: record.entity.entity_type,
        label: record.entity.label ?? "Unresolved provider label",
        ...(record.entity.artist_credit ? { artist_credit: record.entity.artist_credit } : {}),
        source_label: musicProviderLabel(record.provenance.source_system),
        observed_at: record.observed_at,
        ...Object.fromEntries(["rank", "period", "text", "playlist_name", "playlist_position", "value", "unit", "stream_count", "played_seconds"]
          .filter((key) => record.attributes[key] !== undefined).map((key) => [key, record.attributes[key]])),
      })),
    },
    // Host-only consumers need every exclusion, not the bounded display sample.
    lyricExclusions: combinedAvoids(direct.avoids, evidence.avoids),
  };
}
