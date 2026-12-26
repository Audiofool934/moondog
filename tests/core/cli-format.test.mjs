import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";

import { LOCALES, SCREEN_LOCALES, screenTranslator } from "../../src/i18n/index.mjs";
import { importHistoryStrings } from "../../src/i18n/import-history.mjs";
import { importSourcePage } from "../../src/surfaces/import-source-history.mjs";
import { formatImportReceipt, formatLocalResult, helpText, sanitizeTerminalText } from "../../src/surfaces/cli/format-output.mjs";
import { LOGO_MOTION_FRAMES, renderLunarRecordDots, renderLunarRecordLayers } from "../../src/surfaces/cli/terminal-art.mjs";

test("terminal sanitizer removes escape and bidi control sequences", () => {
  const source = "safe\u001b[2J\u202ehidden\u202c\nnext";
  const sanitized = sanitizeTerminalText(source);

  assert.equal(sanitized, "safe[2Jhidden\nnext");
  assert.equal(sanitized.includes("\u001b"), false);
  assert.equal(sanitized.includes("\u202e"), false);
});

test("a richer history import separates duplicates, replacements, net plays and UTC coverage", () => {
  const result = formatImportReceipt({}, {
    inserted_events: 2, duplicate_events: 2, superseded_events: 1, effective_event_delta: 1,
    earliest_occurred_at: "2019-01-12T00:15:00+09:00", latest_occurred_at: "2026-06-25T23:30:00-07:00",
    imported_at: "2026-12-01T23:30:00-08:00",
  });
  assert.equal(result, [
    "Saved 2 new listening records. The profile has 1 more play. Skipped 2 duplicate records.",
    "Reconciled 1 overlapping record, keeping the more detailed listening evidence.",
    "Listening from 2019-01-11 to 2026-06-26 (UTC). Imported on 2026-12-02 (UTC).",
  ].join("\n\n"));
});

test("checking the same file again names the duplicates, original import and new check", () => {
  const result = formatImportReceipt({ earliestListeningAt: "2022-11-30T23:00:00Z", latestListeningAt: "2022-11-30T23:50:00Z" }, {
    already_imported: true, duplicate_events: 1, first_imported_at: "2025-01-02T00:10:00Z", imported_at: "2026-12-01T08:00:00Z",
  });
  assert.equal(result, [
    "Already up to date. There was nothing new in this one. Skipped 1 duplicate record.",
    "Listening on 2022-11-30 (UTC). First import recorded on 2025-01-02 (UTC). Checked on 2026-12-01 (UTC).",
  ].join("\n\n"));
});

test("collection snapshots and a receipt with no listening bounds do not acquire a listening date", () => {
  const preview = { capturedAt: "2018-01-01T00:00:00Z", earliestListeningAt: "2018-01-01T00:00:00Z", latestListeningAt: "2018-01-02T00:00:00Z" };
  const library = formatImportReceipt({ ...preview, kind: "library" }, { library_tracks: 1, imported_at: "2026-12-01T12:00:00Z" });
  assert.equal(library, "Saved 1 song from your library. A library shows what you keep, not when you played it, so no plays were added.\n\nImported on 2026-12-01 (UTC).");
  assert.doesNotMatch(formatImportReceipt({ ...preview, kind: "collection" }, { inserted_profile_evidence: 1 }), /2018|UTC/u);
  assert.doesNotMatch(formatImportReceipt(preview, { earliest_occurred_at: null, latest_occurred_at: null, inserted_events: 1 }), /2018|UTC/u);
});

test("reopened import history separates listening, checks, archive totals and library snapshots", () => {
  const history = { offset: 12, total: 28, nextOffset: 24, items: [
    { kind: "listening", sourceFormat: "spotify_extended_streaming_history_music_v1", importedAt: "2026-12-02T01:00:00Z",
      firstImportedAt: "2026-10-04T11:00:00Z", alreadyImported: true, earliestOccurredAt: "2022-11-30T23:30:00-08:00",
      latestOccurredAt: "2022-12-02T04:00:00Z", inputRecords: 4, insertedEvents: 2, duplicateEvents: 2,
      eventsWithPlayedMs: 3, supersededEvents: 1, mirroredEvents: 1, effectiveEventDelta: 0 },
    { kind: "listening", legacy: true, sourceFormat: "listenbrainz_listen_json_v1", importedAt: "2020-01-01T01:00:00Z",
      inputRecords: 1, insertedEvents: 1, duplicateEvents: 0, eventsWithPlayedMs: null, effectiveEventDelta: null },
    { kind: "collection", sourceFormat: "apple-music-library", observedAt: "2022-01-02T02:00:00Z", importedAt: null, trackCount: 6 },
    { kind: "collection", sourceFormat: "youtube_music_music_v1", importedAt: "2026-12-02T01:00:00Z",
      inputProfileEvidence: 6, insertedProfileEvidence: 0, effectiveEventDelta: 0, alreadyImported: true },
  ] };
  const view = importSourcePage(history, "en");
  const [recent, older, apple, youtube] = view.entries;
  assert.equal(recent.title, "Spotify Extended Streaming History");
  assert.equal(recent.dates, "Listening 2022-12-01 – 2022-12-02 (UTC) · First import recorded 2026-10-04 (UTC) · Checked 2026-12-02 (UTC)");
  assert.equal(recent.effects, "Listening records read 4 · New records 2 · Duplicates 2 · Records with listening time 3/4 · Overlaps replaced 1 · Plays matched across services 1 · Change in play count 0");
  assert.equal(older.dates, "First import recorded 2020-01-01 (UTC)");
  assert.doesNotMatch(older.effects, /listening time|Change in play count/);
  assert.match(older.note, /Changes from each import are unknown/);
  assert.deepEqual(apple, { title: "Apple Music library XML", dates: "Library observed 2022-01-02 (UTC)", effects: "Songs in library 6", note: "" });
  assert.equal(youtube.dates, "Checked 2026-12-02 (UTC)");
  assert.equal(youtube.effects, "Collection entries read 6 · New collection entries 0");
  assert.equal(view.previousOffset, 0);
  assert.equal(view.nextOffset, 24);
  const value = { source: {}, profile: {}, memory: {}, importSourceHistory: history };
  const shell = formatLocalResult("sources", value);
  assert.doesNotMatch(shell, /Where things stand|## Memory|## Talking/);
  assert.match(shell, /^# Import history\n13–16 \/ 28/);
  assert.match(shell, /Previous `moondog sources 0` · Next `moondog sources 24`/);
  assert.doesNotMatch(formatLocalResult("status", value), /Import history/);
});

test("unknown Apple library scope or unreadable history is stated even without displayable imports", () => {
  const empty = { offset: 0, total: 0, items: [], nextOffset: null };
  for (const collectionState of ["multiple_subjects", "unavailable"]) {
    const partial = { ...empty, collectionState };
    assert.doesNotMatch(importSourcePage(partial, "en").note, /No recorded imports/);
    assert.match(importSourcePage(partial, "zh-Hant").note, /Apple Music/);
  }
  assert.match(importSourcePage(empty, "en").note, /No recorded imports/);
  const outside = importSourcePage({ ...empty, offset: 9999, total: 17 }, "en");
  assert.equal(outside.previousOffset, 12);
  assert.match(outside.note, /this page/);
});

test("the standalone import history catalog covers each desktop language", () => {
  const english = importHistoryStrings("en");
  for (const locale of Object.keys(LOCALES)) {
    const labels = importHistoryStrings(locale);
    assert.deepEqual(Object.keys(labels).sort(), Object.keys(english).sort(), locale);
    if (locale !== "en") assert.notEqual(labels.heading, english.heading, locale);
    for (const value of Object.values(labels)) assert.ok(value.trim(), locale);
  }
});

test("Spotify rolling imports date the source read separately from plays and collection changes", () => {
  const base = { sourceKey: "spotify.quick_import", sourceFormat: "spotify_quick_import_v1", importedAt: "2026-12-01T02:00:00Z",
    observedAt: "2026-11-30T18:00:00Z", inputProfileEvidence: 2, insertedProfileEvidence: 1 };
  const { entries: [saved, plays] } = importSourcePage({ offset: 0, total: 2, nextOffset: null, items: [
    { ...base, kind: "collection", dataScope: "recent_listening_and_library", inputRecords: 0 },
    { ...base, kind: "listening", dataScope: "recent_listening", inputProfileEvidence: 0, insertedProfileEvidence: 0,
      earliestOccurredAt: "2026-09-02T18:00:00Z", latestOccurredAt: "2026-09-02T18:01:00Z", inputRecords: 1, effectiveEventDelta: 1 },
  ] }, "en");
  assert.equal(saved.title, "Spotify library and recent plays");
  assert.equal(saved.dates, "Source read 2026-11-30 (UTC) · Imported 2026-12-01 (UTC)");
  assert.equal(saved.effects, "Collection entries read 2 · New collection entries 1");
  assert.equal(plays.title, "Spotify recent listening");
  assert.match(plays.dates, /Listening 2026-09-02 \(UTC\)/);
  assert.doesNotMatch(plays.dates, /First import/);
});

test("command help distinguishes import history from setup status in each terminal language", () => {
  for (const locale of SCREEN_LOCALES) {
    const text = helpText(screenTranslator(locale));
    assert.match(text, /moondog sources \[offset\] \[--json\]/, locale);
    assert.match(text, /\x60\/sources \[offset\]\x60/, locale);
  }
});

const digest = (draw) => {
  const hash = createHash("sha256");
  for (let phase = 0; phase < LOGO_MOTION_FRAMES; phase += 1) hash.update(draw(phase));
  return hash.digest("hex").slice(0, 16);
};

// The record is drawn while people use the window and the terminal, so its drawing gets reworked for speed.
// These hold every dot of a full turn in place through that. A new drawing of the record takes new values.
test("a full turn of the record keeps every dot, in the window and in the terminal", () => {
  assert.equal(digest((phase) => renderLunarRecordDots({ columns: 56, rows: 28, phase, tonearm: false }).dots), "07844c1dc89b4624");
  assert.equal(digest((phase) => renderLunarRecordLayers({ columns: 56, rows: 24, phase }).lines.join("\n")), "d66471bfa2d7b179");
});
