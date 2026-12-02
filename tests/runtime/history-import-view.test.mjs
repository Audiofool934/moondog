import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import test from "node:test";
import { CURSOR_MARKER, renderFakeCursor, visibleWidth } from "@earendil-works/pi-tui";

import { LOCALES, screenTranslator } from "../../src/i18n/index.mjs";
import { importHistoryStrings } from "../../src/i18n/import-history.mjs";
import { formatImportReceipt } from "../../src/surfaces/cli/format-output.mjs";
import { prepareLocalFileImport } from "../../src/profile/local-file-import.mjs";
import { createMoondogTheme } from "../../src/surfaces/cli/brand-theme.mjs";
import { HistoryImportView } from "../../src/surfaces/cli/history-import-view.mjs";

const preview = {
  sourceLabel: "Spotify Extended history", fileName: "My Spotify history.zip",
  sourceFormat: "private_schema_marker", dataScope: "private_scope_marker",
  listeningEvents: 12450, tracks: 420,
  earliestListeningAt: "2016-01-01T00:00:00.000Z", latestListeningAt: "2026-09-01T00:00:00.000Z",
  eventsWithPlayedMs: 12000, profileEvidence: 5,
  scopeNote: "A history export describes the listening included in this file.",
};

function fixture(options = {}) {
  let rows = options.rows ?? 20;
  const actions = [];
  const theme = createMoondogTheme({ mode: options.mode ?? "charcoal", environment: options.environment ?? { TERM: "xterm-256color" } });
  const view = new HistoryImportView({
    tui: { terminal: { rows: 24 }, requestRender: options.onRender ?? (() => {}) },
    getTheme: () => theme, getRows: () => rows,
    getLocale: options.locale ? () => options.locale : undefined,
    profileReady: options.profileReady ?? false, onAction: (action) => actions.push(action),
  });
  view.focused = true;
  return { view, actions, resize: (value) => { rows = value; } };
}

function screen(view, width = 80) { return view.render(width).map(stripVTControlCharacters).join("\n"); }

test("a Spotify archive with a follow and no plays describes collection evidence", () => {
  const { view } = fixture();
  view.setState({ page: "preview", preview: { kind: "history", source: "spotify-account", fileName: "Account Data.zip",
    tracks: 0, listeningEvents: 0, eventsWithPlayedMs: 0, profileEvidence: 1 } });
  const content = view.pageContent().paragraphs.join("\n");
  assert.match(content, /Collection entries read 1/u);
  assert.match(content, /This shows what you keep, so no plays will be added\./u);
  assert.doesNotMatch(content, /Listening time is known for every play|0 plays|0 tracks|No dates in this file/u);
});

test("Spotify Extended previews separate music plays from excluded and unidentified entries", () => {
  const { view, actions } = fixture();
  const data = { source: "spotify-extended", fileName: "Streaming History.zip", listeningEvents: 2, tracks: 2,
    eventsWithPlayedMs: 2, earliestListeningAt: "2026-08-01", latestListeningAt: "2026-08-02" };
  const review = extra => {
    view.setState({ page: "preview", preview: { ...data, ...extra } });
    return view.pageContent().paragraphs.join("\n");
  };
  const music = review({});
  assert.match(music, /2 plays · 2 tracks/u);
  assert.match(music, /including short listens and skips/u);
  assert.doesNotMatch(music, /left out/u);
  assert.match(review({ excludedNonMusic: 1, unidentifiedEntries: 1 }), /Podcast and audiobook entries left out 1 · Unidentified entries left out 1/u);
  const empty = review({ listeningEvents: 0, tracks: 0, eventsWithPlayedMs: 0, earliestListeningAt: null, latestListeningAt: null,
    excludedNonMusic: 0, unidentifiedEntries: 2 });
  assert.match(empty, /0 plays · 0 tracks\nNo identifiable music plays in this file\.\nUnidentified entries left out 2/u);
  assert.doesNotMatch(empty, /podcast|time is known|dates in this file/iu);
  view.handleInput("\r");
  assert.deepEqual(actions.pop(), { type: "file" });
});

test("a Takeout library does not acquire a source date from the day its file was opened", () => {
  const { view } = fixture();
  const data = { kind: "collection", tracks: 3, listeningEvents: 0, capturedAt: "2026-09-15T08:00:00Z" };
  view.setState({ page: "preview", preview: { ...data, source: "youtube-music", fileName: "Library.csv" } });
  assert.doesNotMatch(view.pageContent().paragraphs.join("\n"), /As of|2026-09-15/u);
  view.setState({ page: "preview", preview: { ...data, source: "qq_music" } });
  assert.match(view.pageContent().paragraphs.join("\n"), /Source read 2026-09-15 \(UTC\)/u);
});

test("import actions remain host-owned and the profile shortcut follows readiness", () => {
  const { view, actions } = fixture();
  assert.doesNotMatch(screen(view), /View my profile/u);
  view.handleInput("\r");
  assert.deepEqual(actions.pop(), { type: "spotify" });
  assert.equal(view.state.page, "start");
  view.handleInput("\x1b[B");
  view.handleInput("\r");
  assert.deepEqual(actions.pop(), { type: "apple" });
  view.handleInput("\x1b[B");
  view.handleInput("\r");
  assert.deepEqual(actions.pop(), { type: "youtube_music" });
  for (const type of ["lastfm", "qq_music", "netease", "other"]) {
    view.handleInput("\x1b[B"); view.handleInput("\r");
    assert.deepEqual(actions.pop(), { type });
  }
  view.handleInput("\x1b");
  assert.deepEqual(actions.pop(), { type: "close" });
  view.setState({ page: "start", profileReady: true });
  assert.match(screen(view), /View my profile/u);
  view.handleInput("\x1b[B");
  view.handleInput("\r");
  assert.deepEqual(actions.pop(), { type: "profile" });
  for (const page of ["spotify", "waiting", "other", "file", "preview"]) {
    view.setState({ page, preview });
    view.handleInput("\x1b");
    assert.deepEqual(actions.pop(), { type: "back" });
  }
});

test("native editor retains literal paths, inspection errors, and expanded split pastes", () => {
  const { view, actions } = fixture();
  view.setState({ page: "file" });
  assert.ok(view.render(80).some((line) => line.includes(CURSOR_MARKER + renderFakeCursor(" "))));
  const file = "/tmp/listener/My Downloads/Spotify history.zip";
  view.setPath(file);
  view.handleInput("\r");
  assert.deepEqual(actions.pop(), { type: "inspect", path: file });
  assert.equal(view.getPath(), file);
  view.setState({ page: "file", error: "This file is not a supported history archive." });
  assert.equal(view.getPath(), file);
  assert.match(screen(view), /not a supported history archive/u);
  assert.match(screen(view), /My Downloads\/Spotify history.zip/u);
  view.setPath("");
  const longPath = `/tmp/${"saved-history-".repeat(90)}.zip`;
  view.handleInput(`\x1b[200~${longPath}`);
  view.handleInput("\x1b[20");
  view.handleInput("1~");
  assert.deepEqual(actions, []);
  assert.equal(view.getPath(), longPath);
  view.handleInput("\r");
  assert.deepEqual(actions.pop(), { type: "inspect", path: longPath });
  assert.equal(view.getPath(), longPath);
  view.setState({ page: "preview", preview });
  view.setState({ page: "file", error: "Try another export." });
  assert.equal(view.getPath(), longPath);
});

test("Enter inspects the exact typed filename when another file starts with the same name", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-import-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "Listening history.zip");
  await Promise.all([writeFile(file, ""), writeFile(file + ".old", "")]);
  const { promise: suggestionsRendered, resolve: onRender } = Promise.withResolvers();
  const { view, actions } = fixture({ onRender });
  view.setState({ page: "file" });
  view.setPath(file.slice(0, -1));
  view.handleInput("p");
  await suggestionsRendered;
  view.handleInput("\r");
  assert.deepEqual(actions, [{ type: "inspect", path: file }]);
});

test("Tab uses Pi file completion and retains the completed path after inspection", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog import path-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "Listening history.zip");
  await writeFile(file, "synthetic fixture");
  const { view, actions } = fixture({ rows: 12 });
  context.after(() => { view.focused = false; });
  view.setState({ page: "file" });
  view.setPath(path.join(root, "List"));
  view.handleInput("\t");
  const deadline = performance.now() + 1000;
  while (!view.getPath().includes("Listening history.zip") && !view.editor.isShowingAutocomplete()) {
    assert.ok(performance.now() < deadline, "Pi should return local path completions");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (view.editor.isShowingAutocomplete()) {
    const lines = view.render(40);
    assert.equal(lines.length, 12);
    assert.ok(lines.some((line) => line.includes(CURSOR_MARKER)));
    assert.ok(lines.every((line) => visibleWidth(line) === 40));
    view.handleInput("\t");
  }
  assert.ok(view.getPath().includes(file));
  assert.deepEqual(actions, []);
  const completed = view.getPath();
  view.handleInput("\r");
  assert.deepEqual(actions.pop(), { type: "inspect", path: completed });
  assert.equal(view.getPath(), completed);
});

test("preview exposes human facts and requires explicit commit; working ignores commands", () => {
  const { view, actions } = fixture();
  view.setState({ page: "preview", preview });
  const text = screen(view);
  assert.match(text, /Nothing is added until you import it/u);
  assert.match(text, /12,450 plays · 420 tracks/u);
  assert.match(text, /2016-01-01 to 2026-09-01/u);
  assert.doesNotMatch(text, /private_schema_marker|private_scope_marker/u);
  assert.deepEqual(actions, []);
  view.handleInput("\r");
  assert.deepEqual(actions.pop(), { type: "commit" });
  view.setState({ page: "working", message: "Updating your listening profile." });
  for (const key of ["\r", "\x1b", "\x1b[B", "\x03", "\t", "\x1b[200~text\x1b[201~"]) view.handleInput(key);
  assert.deepEqual(actions, []);
  assert.match(screen(view), /Updating your listening profile/u);
  assert.doesNotMatch(screen(view), /cancel|Ctrl\+C|percent|\d+%/u);
});

test("an import preview compares raw records, effective plays, and UTC dates before confirmation", () => {
  const { view } = fixture({ rows: 24 });
  const first = "2025-05-03T23:30:00-02:00";
  const near = { earliest: first, latest: first };
  const wide = { earliest: "2023-01-15T08:20:00Z", latest: "2025-05-04T08:13:20Z" };
  const impact = { state: "exact", insertedEvents: 2, duplicateEvents: 0, supersededEvents: 1, mirroredEvents: 0,
    effectiveEventDelta: 1, insertedProfileEvidence: 0, alreadyImported: false, before: near, after: wide };
  const file = { ...preview, source: "spotify-extended", listeningEvents: 2, tracks: 2, eventsWithPlayedMs: 2,
    profileEvidence: 0, earliestListeningAt: wide.earliest, latestListeningAt: wide.latest };
  view.setState({ page: "preview", preview: { ...file, impact } });
  const body = screen(view);
  assert.match(body, /Change in play count \+1 · New records 2 · Duplicates 0/u);
  assert.match(body, /Overlaps replaced 1/u);
  assert.match(body, /Saved listening dates 2025-05-04 → 2023-01-15 – 2025-05-04 \(UTC\)/u);
  assert.match(body, /Add to my profile/u);

  const same = { ...impact, insertedEvents: 0, duplicateEvents: 2, supersededEvents: 0, effectiveEventDelta: 0,
    alreadyImported: true, firstImportedAt: first, before: wide };
  view.setState({ page: "preview", preview: { ...file, impact: same } });
  const repeated = view.pageContent().paragraphs.join("\n");
  assert.match(repeated, /Already imported\. No changes expected\.\s+First import recorded 2025-05-04 \(UTC\)/u);
  assert.match(repeated, /Change in play count 0 · New records 0 · Duplicates 2/u);
  assert.match(repeated, /Listening span unchanged 2023-01-15 – 2025-05-04/u);

  view.setState({ page: "preview", preview: { ...file, impact: { ...same, mirroredEvents: 1, effectiveEventDelta: -1, insertedProfileEvidence: 2 } } });
  const changed = view.pageContent().paragraphs.join("\n");
  assert.match(changed, /Imported before\. This import still has changes to apply\./u);
  assert.match(changed, /Change in play count -1/u);
  assert.match(changed, /Plays matched across services 1 · New collection entries 2/u);
  assert.doesNotMatch(changed, /No changes expected/u);
});

test("a real import adds a listening date between the first and last saved dates", async context => {
  const directory = await mkdtemp(path.join(tmpdir(), "moondog-preview-gap-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const subjectId = "7dffea2d-4ad0-43a7-9e38-2d48d1f69ad0";
  const environment = { MOONDOG_STATE_HOME: path.join(directory, "state"), MOONDOG_CONFIG_HOME: path.join(directory, "config"), HOME: directory };
  async function prepare(name, dates) {
    const filePath = path.join(directory, name);
    const payload = dates.map(day => ({ listened_at: Date.parse(day + "T22:00:00Z") / 1000,
      track_metadata: { artist_name: "Windward Trio", track_name: "Second Light" } }));
    await writeFile(filePath, JSON.stringify({ listen_type: "import", payload }));
    return prepareLocalFileImport({ filePath, subjectId, environment });
  }
  const ends = await prepare("endpoints.json", ["2025-05-01", "2025-05-03"]);
  try { await ends.commit(); } finally { await ends.close(); }
  const middle = await prepare("middle.json", ["2025-05-02"]);
  try {
    const { view } = fixture({ rows: 24 });
    view.setState({ page: "preview", preview: middle.preview });
    const text = screen(view);
    assert.match(text, /Change in play count \+1/u);
    assert.match(text, /Listening span unchanged 2025-05-01 – 2025-05-03 \(UTC\)/u);
    assert.match(text, /New listening dates 1 \(UTC\)/u);
  } finally { await middle.close(); }
});

test("a partial or unavailable comparison keeps verified overlap separate from the change on save", () => {
  const { view } = fixture();
  const previous = { earliest: "2026-07-01T09:00:00Z", latest: "2026-08-01T10:00:00Z" };
  const file = { ...preview, listeningEvents: 4, earliestListeningAt: "2024-05-17T12:00:00Z", latestListeningAt: previous.latest };
  view.setState({ page: "preview", preview: { ...file, impact: { state: "partial", archiveCoverage: "partial",
    sourceRecordsAlreadyStored: 2, before: previous, reason: "internal-limit" } } });
  const partial = view.pageContent().paragraphs.join("\n");
  assert.match(partial, /Some parts of this import are on record/u);
  assert.match(partial, /Listening records already saved 2\/4/u);
  assert.match(partial, /beyond the saved listening dates of 2026-07-01 – 2026-08-01/u);
  assert.match(partial, /The change in play count will be calculated when you import/u);
  assert.doesNotMatch(partial, /Change in play count [0-9+-]|Duplicates [0-9]|internal-limit/u);
  view.setState({ page: "preview", preview: { ...file, impact: { state: "unavailable", reason: "private path" } } });
  const unavailable = view.pageContent();
  assert.match(unavailable.paragraphs.join("\n"), /could not be compared with your saved music/u);
  assert.doesNotMatch(unavailable.paragraphs.join("\n"), /private path|Change in play count|Duplicates/u);
  assert.ok(unavailable.actions.some(action => action.type === "commit"));
});

test("Apple compares snapshots of the same library without turning sizes into plays or new songs", () => {
  const { view } = fixture();
  const apple = { kind: "library", source: "apple-library", fileName: "Older Library.xml", tracks: 12, tracksWithLastPlayedAt: 0, capturedAt: "2008-05-02T23:30:00-02:00" };
  const compare = (impact) => {
    view.setState({ page: "preview", preview: { ...apple, impact: { state: "apple-library", ...impact } } });
    return view.pageContent().paragraphs.join("\n");
  };
  const old = compare({ status: "changed", previousTrackCount: 12, previousObservedAt: "2025-09-01T12:43:00Z" });
  assert.match(old, /This file · Songs in library 12 · Library observed 2008-05-03 \(UTC\)/u);
  assert.match(old, /Latest saved snapshot · Songs in library 12 · Library observed 2025-09-01 \(UTC\)/u);
  assert.doesNotMatch(old, /Change in play count|New collection entries|removed songs/u);
  assert.match(old, /Songs with a last-played date · 0\/12/u);
  assert.doesNotMatch(old, /when you last played each song/u);
  assert.match(compare({ status: "first" }), /first saved snapshot/u);
  const same = compare({ status: "same", firstImportedAt: null });
  assert.match(same, /Already imported\. No changes expected/u);
  assert.doesNotMatch(same, /First import recorded|2008-05-03.*First import/u);
  assert.match(compare({ status: "unavailable" }), /could not be compared/u);
  const { view: french } = fixture({ locale: "fr" });
  french.setState({ page: "preview", preview: { ...apple, tracksWithLastPlayedAt: 2 } });
  assert.match(french.pageContent().paragraphs.join("\n"), /date de dernière écoute · 2\/12/u);
});

test("Apple previews and receipts distinguish excluded media, an empty export and older unfiltered copies", () => {
  const apple = { kind: "library", source: "apple-library", tracks: 3, excludedNonMusic: 4 };
  for (const locale of Object.keys(LOCALES)) {
    const labels = importHistoryStrings(locale), tr = screenTranslator(locale);
    const { view } = fixture({ locale });
    function review(tracks, status) {
      view.setState({ page: "preview", preview: { ...apple, tracks, impact: { state: "apple-library", status } } });
      return view.pageContent();
    }
    assert.ok(review(3, "first").paragraphs.includes(`${labels.appleNonMusic} 4`));
    assert.ok(formatImportReceipt(apple, { library_tracks: 3, excluded_non_music: 4 }, tr, locale).includes(labels.appleNonMusic));
    const empty = review(0, "first"), prior = review(0, "changed"), old = review(3, "legacy-unclassified");
    assert.ok(empty.paragraphs.includes(labels.appleNoMusic));
    assert.ok(!empty.paragraphs.includes(labels.appleExistingKept));
    assert.ok(prior.paragraphs.includes(labels.appleExistingKept));
    assert.ok(old.paragraphs.includes(labels.appleLegacyMedia));
    assert.ok(!old.paragraphs.some(line => line.includes(labels.appleNonMusic)));
    for (const page of [empty, prior, old]) assert.ok(!page.actions.some(action => action.type === "commit"));
    assert.equal(formatImportReceipt(apple, { already_imported: true, legacy_unclassified: true }, tr, locale), labels.appleLegacyMedia);
  }
});

test("Spotify Quick uses the comparison and the listener's full desktop locale", () => {
  const { view } = fixture({ locale: "fr" });
  view.setState({ page: "preview", preview: { kind: "spotify-quick", source: "spotify-quick-recent", listeningEvents: 1,
    impact: { state: "exact", insertedEvents: 1, duplicateEvents: 0, supersededEvents: 0, mirroredEvents: 0, insertedProfileEvidence: 0, effectiveEventDelta: 1 } } });
  assert.match(view.pageContent().paragraphs.join("\n"), /Si vous importez maintenant/u);
});

test("every page fits wide and narrow body viewports with an intact file cursor and plain colors", () => {
  for (const options of [{ mode: "paper" }, { mode: "charcoal" }, { environment: { NO_COLOR: "1" } }]) {
    const { view, resize } = fixture({ ...options, profileReady: true });
    view.setPath("/tmp/listener/Downloads/a long listening history file.zip");
    for (const [width, rows] of [[80, 20], [40, 14], [40, 12], [26, 8], [8, 3], [1, 1], [40, 0]]) {
      resize(rows);
      for (const page of ["start", "spotify", "spotifyHistory", "apple", "appleQuick", "appleHistory", "youtube_music", "youtubeQuick", "youtubeHistory", "qq_music", "netease", "waiting", "other", "quick", "setup", "client", "empty", "file", "preview", "working"]) {
        view.setState({ page, preview, ...(page === "file" ? { error: "Choose a supported file; your path is still here." } : {}) });
        const lines = view.render(width);
        assert.equal(lines.length, rows, `${page} height at ${width}x${rows}`);
        assert.ok(lines.every((line) => visibleWidth(line) === width), `${page} width at ${width}x${rows}`);
        if (["file", "client"].includes(page) && width >= 40 && rows >= 12) assert.ok(lines.some((line) => line.includes(CURSOR_MARKER)));
        if (page === "preview" && width >= 40 && rows >= 12) assert.match(lines.join("\n"), /Add to my profile/u);
        if (options.environment?.NO_COLOR) assert.ok(lines.every((line) => !/\x1b\[[\d;:]*m/u.test(line)));
      }
    }
  }
});

test("short guides scroll while actions remain visible and external text cannot issue terminal controls", () => {
  const { view, actions } = fixture({ rows: 12 });
  view.setState({ page: "spotifyHistory" });
  const first = screen(view, 40);
  assert.match(first, /Open Spotify data export/u);
  view.handleInput("\x1b[6~");
  assert.notEqual(screen(view, 40), first);
  assert.match(screen(view, 40), /Open Spotify data export/u);
  view.handleInput("\x1b[B");
  view.handleInput("\r");
  assert.deepEqual(actions.pop(), { type: "openSpotify" });
  view.setState({ page: "preview", preview: { ...preview, fileName: "history\x1b[2J\u202ezip" }, error: "failed\x1b]52;c;payload\x07\u2066" });
  let rendered = view.render(40).join("\n");
  assert.doesNotMatch(rendered, /\x1b\[2J|\x1b\]52|\u202e|\u2066/u);
  view.setState({ page: "file", error: "failed\x1b[2J" });
  view.setPath("/tmp/history\x1b[2J\u202e.zip");
  rendered = view.render(40).join("\n");
  assert.doesNotMatch(rendered, /\x1b\[2J|\u202e/u);
  assert.ok(rendered.includes(CURSOR_MARKER));
  view.handleInput("\x1b[200~");
  view.handleInput("\r");
  view.handleInput("\x1b[201~");
  assert.deepEqual(actions, []);
});


test("a ListenBrainz recording match appears in the guided preview and receipt in every room language", () => {
  const impact = { state: "exact", alreadyImported: true, insertedEvents: 0, duplicateEvents: 7, supersededEvents: 0,
    mirroredEvents: 0, insertedProfileEvidence: 0, effectiveEventDelta: 0, upgradedRecordingEvents: 3 };
  const file = { ...preview, source: "listenbrainz", listeningEvents: 7, tracks: 2, profileEvidence: 0, impact };
  const receipt = { duplicate_events: 7, effective_event_delta: 0, upgraded_recording_events: 3 };
  for (const locale of Object.keys(LOCALES)) {
    const { view } = fixture({ locale, rows: 28 });
    const labels = importHistoryStrings(locale);
    const counts = `${labels.recordingMatches} 3`;
    view.setState({ page: "preview", preview: file });
    const review = screen(view, 160);
    assert.ok(review.includes(counts) && review.includes(labels.repeatChanged), locale);
    const result = formatImportReceipt(file, receipt, screenTranslator(locale), locale);
    assert.ok(result.includes(counts) && result.includes(`${labels.playChange} 0`) && result.includes(`${labels.duplicates} 7`), locale);
    view.setState({ page: "preview", preview: { ...file, impact: { ...impact, upgradedRecordingEvents: 0 } } });
    assert.ok(screen(view, 160).includes(labels.repeatSame), locale);
    assert.ok(!screen(view, 160).includes(labels.recordingMatches), locale);
    assert.ok(!formatImportReceipt(file, { duplicate_events: 7 }, screenTranslator(locale), locale).includes(labels.recordingMatches), locale);
  }
});
