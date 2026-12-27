import { importHistoryStrings } from "../i18n/import-history.mjs";
import { MUSIC_PROVIDER_LABELS } from "../profile/music-providers.mjs";

export function utcDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))?$/u.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : null;
}

/** The day a moment fell on where the listener is, as the record on the Taste page counts it. A date without a time stays. */
export function listenerDay(value) {
  const day = utcDay(value);
  if (!day || value === day) return day;
  const at = new Date(value), pad = (number) => String(number).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

function sourceTitle(record, labels) {
  switch (record.sourceFormat) {
    case "apple-music-library": return labels.apple;
    case "spotify_account_data_streaming_history_v1": return "Spotify Account Data";
    case "spotify_account_data_music_profile_v1": return `Spotify Account Data · ${labels.collection}`;
    case "spotify_extended_streaming_history_music_v1": return "Spotify Extended Streaming History";
    case "spotify_quick_import_v1": return record.dataScope === "recent_listening_and_library" ? labels.quickLibrary : labels.quickRecent;
    case "spotify_playlist_music_v1": return `Spotify · ${labels.playlist}`;
    case "apple_music_playlist_music_v1": return `Apple Music · ${labels.playlist}`;
    case "spotify_web_api_library_v1": return `Spotify · ${labels.collection}`;
    case "listenbrainz_listen_json_v1": return "ListenBrainz JSON";
    case "youtube_music_music_v1": return "YouTube Music · Google Takeout";
    default: return MUSIC_PROVIDER_LABELS[String(record.sourceKey ?? "").split(".")[0]] ?? labels.history;
  }
}

function importEntry(record, labels, number) {
  const dates = [], effects = [];
  const dated = (key, value) => { if (value) dates.push(`${labels[key]} ${value} (UTC)`); };
  const count = (key, value) => { if (Number.isSafeInteger(value)) effects.push(`${labels[key]} ${number(value)}`); };
  const saved = utcDay(record.importedAt);
  if (record.sourceFormat === "apple-music-library") {
    dated("observed", utcDay(record.observedAt));
    dated("saved", saved);
    count("songs", record.trackCount);
  } else {
    const first = utcDay(record.earliestOccurredAt), last = utcDay(record.latestOccurredAt);
    dated("readAt", utcDay(record.observedAt));
    if (record.kind === "listening" && first && last && first <= last) dated("listening", first === last ? first : `${first} – ${last}`);
    if (record.alreadyImported || record.legacy) dated("first", utcDay(record.firstImportedAt) ?? (record.legacy ? saved : null));
    if (!record.legacy) dated(record.alreadyImported ? "checked" : "saved", saved);
    if (record.kind === "listening" && Number.isSafeInteger(record.inputRecords)) {
      count("input", record.inputRecords);
      count("inserted", record.insertedEvents);
      count("duplicates", record.duplicateEvents);
      if (record.inputRecords > 0 && Number.isSafeInteger(record.eventsWithPlayedMs)) {
        effects.push(`${labels.duration} ${number(record.eventsWithPlayedMs)}/${number(record.inputRecords)}`);
      }
    }
    if (record.supersededEvents > 0) count("reconciled", record.supersededEvents);
    if (record.mirroredEvents > 0) count("mirrored", record.mirroredEvents);
    if (record.kind === "listening" && Number.isSafeInteger(record.effectiveEventDelta)) {
      const delta = record.effectiveEventDelta;
      effects.push(`${labels.playChange} ${delta > 0 ? "+" : ""}${number(delta)}`);
    }
    if (record.inputProfileEvidence > 0 || record.kind === "collection") {
      count("collectionRead", record.inputProfileEvidence);
      count("collectionAdded", record.insertedProfileEvidence);
    } else if (record.insertedProfileEvidence > 0) count("collectionAdded", record.insertedProfileEvidence);
  }
  return { title: sourceTitle(record, labels), dates: dates.join(" · "), effects: effects.join(" · "),
    note: record.legacy ? labels.legacy : "" };
}

/** Both listening rooms describe the same stored receipts; the native controls and terminal commands stay separate. */
export function importSourcePage(history, locale) {
  const labels = importHistoryStrings(locale);
  const number = new Intl.NumberFormat(locale ?? "en").format;
  const { items, offset, nextOffset, total, collectionState } = history;
  const entries = items.map(record => importEntry(record, labels, number));
  let note = "";
  if (collectionState === "multiple_subjects") note = labels.multiple;
  else if (collectionState === "unavailable") note = labels.unavailable;
  if (!entries.length && total > 0) note = [labels.beyond, note].filter(Boolean).join(" ");
  if (!entries.length && !note) note = labels.none;
  return { title: labels.heading, entries, note,
    position: entries.length ? `${number(offset + 1)}–${number(offset + entries.length)} / ${number(total)}` : "",
    previous: labels.previous, next: labels.next,
    previousOffset: offset > 0 && total > 0 ? Math.min(Math.max(0, offset - 12), Math.floor((total - 1) / 12) * 12) : null,
    nextOffset: nextOffset ?? null };
}
