import { screenTranslator } from "../../i18n/index.mjs";
import { utcDay } from "../import-source-history.mjs";

function lastRecordedPlay(profile) {
  return utcDay(profile?.listening_behavior?.context?.reference_date)
    ?? utcDay(profile?.listening_source?.listening_range?.latest) ?? utcDay(profile?.coverage?.latest_played_at);
}

export function recordedHistoryThrough(profile, tr = screenTranslator("en")) {
  const date = lastRecordedPlay(profile);
  return date ? tr("History through {date} (UTC)", { date }) : tr("Near the end of your recorded history");
}

export function recentListeningPeriod(profile, tr = screenTranslator("en")) {
  const context = profile?.listening_behavior?.context;
  const days = context?.recent_window_days;
  if (!Number.isSafeInteger(days) || days < 1) return tr("Near the end of your recorded history");
  const date = lastRecordedPlay(profile);
  return date
    ? tr.n(days, "{count} day ending {date} (UTC)", "{count} days ending {date} (UTC)", { date })
    : tr.n(days, "Final {count} day of recorded history", "Final {count} days of recorded history");
}
