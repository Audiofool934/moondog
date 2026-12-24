import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

import { createFictionalSpotifyHistoryArchive } from "../../src/demo/fictional-spotify-history.mjs";
import { openZipArchive } from "../../src/importers/zip-reader.mjs";
import { commitSpotifyQuickImport, prepareHistoryImport, prepareSpotifyQuickImport } from "../../src/profile/history-import.mjs";
import { openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { compareAppleLibraryImport, persistAppleLibraryImport, refreshAppleLibraryImport } from "../../src/profile/apple-library-import.mjs";
import { normalizeAppleMusicLibrary, parseAppleMusicLibraryBuffer } from "../../src/importers/apple-music-library/index.mjs";
import { prepareLocalFileImport } from "../../src/profile/local-file-import.mjs";
import { openAppleProjectionDomainServices } from "../../src/core/apple-projection-domain-services.mjs";
import { listAppleLibraryImportHistory, readAppleMusicSourceStatus } from "../../src/core/apple-library-source-status.mjs";
import { runSpotifyCommand } from "../../src/surfaces/cli/spotify-command.mjs";

const exec = promisify(execFile);
const subjectId = "11111111-1111-4111-8111-111111111111";
const capturedAt = "2026-09-15T00:00:00.000Z";
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-prepare-import-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const zip = path.join(root, "My history.zip");
  await writeFile(zip, createFictionalSpotifyHistoryArchive());
  return { root, zip };
}
const prepare = (filePath) => prepareHistoryImport({ filePath, subjectId, capturedAt });

test("Spotify rejects a ZIP changed while its music files are being inspected", async t => {
  const { zip } = await fixture(t);
  const progress = [];
  await assert.rejects(prepareHistoryImport({
    filePath: zip, subjectId, capturedAt,
    onProgress(step) {
      progress.push(step);
      if (step.count === step.total) appendFileSync(zip, "changed");
    },
  }), { code: "history_import_zip_changed", message: /ZIP changed/u });
  assert.deepEqual(progress, [1, 2, 3, 4].map(count => ({ stage: "files", count, total: 4 })));
});

test("a single large Spotify member can contain over 150,000 records", async t => {
  const { root, zip } = await fixture(t);
  const source = await openZipArchive(zip);
  let name, song;
  try {
    name = source.names.find(member => member.endsWith(".json"));
    [song] = JSON.parse(await source.read(name, 64 * 1024 * 1024));
  } finally { source.close(); }
  await mkdir(path.join(root, path.dirname(name)), { recursive: true });
  const records = Array(150_000).fill({ spotify_track_uri: null });
  records.push(song);
  await writeFile(path.join(root, name), JSON.stringify(records));
  const large = path.join(root, "large.zip");
  await exec("zip", ["-q", large, name], { cwd: root });
  assert.equal((await prepare(large)).preview.listeningEvents, 1);
});

test("a Spotify download named takeout.zip previews Spotify and a cross-service ZIP needs separate exports", async t => {
  const { root, zip } = await fixture(t);
  const renamed = path.join(root, "takeout.zip");
  await writeFile(renamed, await readFile(zip));
  const original = await prepare(zip);
  for (const provider of [undefined, "spotify"]) {
    const { provider: found, preview } = await prepareHistoryImport({ filePath: renamed, subjectId, capturedAt, provider });
    assert.deepEqual([found, preview.source, preview.listeningEvents], ["spotify", original.preview.source, original.preview.listeningEvents]);
    assert.equal(preview.fileName, "takeout.zip");
  }
  await writeFile(path.join(root, "watch-history.json"), "[]");
  await exec("/usr/bin/zip", ["-q", renamed, "watch-history.json"], { cwd: root });
  await assert.rejects(prepare(renamed), { code: "history_import_zip_ambiguous" });
  const unknown = path.join(root, "other.zip");
  await writeFile(path.join(root, "notes.txt"), "Fictional notes");
  await exec("/usr/bin/zip", ["-q", unknown, "notes.txt"], { cwd: root });
  await assert.rejects(prepare(unknown), { code: "history_import_zip_unsupported" });
});

test("Apple XML named takeout.xml previews the same library from a dropped file and the Apple guide", async t => {
  const { root } = await fixture(t);
  const filePath = path.join(root, "takeout.xml");
  await writeFile(filePath, await readFile(new URL("../fixtures/apple-music-library/minimal.xml", import.meta.url)));
  for (const provider of [undefined, "apple"]) {
    const result = await prepareHistoryImport({ filePath, provider, subjectId, capturedAt });
    assert.deepEqual([result.provider, result.preview.kind, result.preview.tracks, result.preview.listeningEvents],
      ["apple-music-library", "library", 3, undefined]);
  }
});

test("Apple excludes explicitly typed non-music before coverage and preferences, while preserving verified old imports", async t => {
  const { root } = await fixture(t);
  const environment = { MOONDOG_STATE_HOME: path.join(root, "state"), MOONDOG_APPLE_IMPORTS_ROOT: path.join(root, "state", "imports"),
    MOONDOG_APPLE_PROJECTION_PATH: path.join(root, "state", "apple", "projection.sqlite") };
  const filePath = path.join(root, "Library.xml");
  const rows = [
    ["Music video", "<key>Music Video</key><true/><key>Has Video</key><true/>"],
    ["Unknown video", "<key>Kind</key><string>MPEG-4 video file</string><key>Genre</key><string>Podcast</string><key>Has Video</key><true/>"],
    ["Song called Podcast", "<key>Podcast</key><false/><key>Media Kind</key><string>Song</string>"],
    ["Spoken bulletin", "<key>Podcast</key><true/><key>Play Date UTC</key><date>2020-01-01T01:00:00Z</date>"],
    ["Fictional film", "<key>Movie</key><true/>"],
    ["Fictional show", "<key>TV Show</key><true/>"],
    ["Narrated atlas", "<key>Kind</key><string>Purchased AAC audiobook</string>"],
    ["Spoken map", "<key>Media Kind</key><string>Audiobook</string>"],
  ];
  function xml(year, entries) {
    const tracks = entries.map(([name, fields], i) => `<key>${i+1}</key><dict><key>Track ID</key><integer>${i+1}</integer>
      <key>Persistent ID</key><string>${String(i+1).padStart(16, "0")}</string><key>Name</key><string>${name}</string>
      <key>Artist</key><string>Fictional Ensemble</string><key>Loved</key><true/>${fields}</dict>`).join("");
    return Buffer.from(`<plist version="1.0"><dict><key>Date</key><date>${year}-03-01T00:00:00Z</date>
      <key>Library Persistent ID</key><string>ABABABABABABABAB</string><key>Tracks</key><dict>${tracks}</dict></dict></plist>`);
  }
  const importsRoot = environment.MOONDOG_APPLE_IMPORTS_ROOT;
  const compare = bundle => compareAppleLibraryImport(bundle, { environment });
  const save = bundle => persistAppleLibraryImport(bundle, { environment });
  await writeFile(filePath, xml(2026, rows.slice(3)));
  const allSpoken = await prepareLocalFileImport({ filePath, subjectId, environment });
  try {
    assert.deepEqual([allSpoken.preview.tracks, allSpoken.preview.excludedNonMusic, allSpoken.preview.impact.status], [0, 5, "first"]);
    await assert.rejects(allSpoken.commit(), { code: "apple_library_no_music" });
  } finally { await allSpoken.close(); }
  await assert.rejects(readdir(environment.MOONDOG_STATE_HOME), { code: "ENOENT" });

  const oldXml = xml(2024, rows);
  await writeFile(filePath, oldXml);
  const first = await prepare(filePath);
  assert.deepEqual([first.preview.tracks, first.preview.excludedNonMusic, first.preview.tracksWithLastPlayedAt], [3, 5, 0]);
  assert.doesNotMatch(JSON.stringify(first.bundle), /Spoken bulletin|Fictional film|Fictional show|Narrated atlas|Spoken map/u);
  // Older importers ignored these fields. Preserve the original source hash and recreate those canonical bytes.
  const previous = parseAppleMusicLibraryBuffer(oldXml);
  for (const track of Object.values(previous.root.Tracks)) {
    for (const field of ["Podcast", "Movie", "TV Show", "Media Kind", "Kind"]) delete track[field];
  }
  const oldCopy = await save(await normalizeAppleMusicLibrary(previous, { subjectId }));
  const batchDir = path.join(importsRoot, first.bundle.manifest.import_batch_id);
  const dataPath = path.join(batchDir, "track-snapshots.ndjson");
  const savedData = await readFile(dataPath);
  assert.deepEqual([(await compare(first.bundle)).status, (await save(first.bundle)).legacy_unclassified, oldCopy.library_tracks],
    ["legacy-unclassified", true, rows.length]);
  assert.deepEqual(await readFile(dataPath), savedData);

  await writeFile(filePath, xml(2025, rows));
  const newer = await prepare(filePath);
  const saved = await save(newer.bundle);
  assert.deepEqual([saved.library_tracks, saved.excluded_non_music, (await save(newer.bundle)).already_imported], [3, 5, true]);
  await writeFile(filePath, xml(2023, rows.slice(0, 1)));
  await save((await prepare(filePath)).bundle);
  await writeFile(filePath, xml(2026, rows.slice(3)));
  const nonMusic = await prepare(filePath);
  assert.equal((await compare(nonMusic.bundle)).status, "changed");
  await assert.rejects(save(nonMusic.bundle), { code: "apple_library_no_music" });
  await refreshAppleLibraryImport({ environment });
  const services = await openAppleProjectionDomainServices({ databasePath: environment.MOONDOG_APPLE_PROJECTION_PATH, importsRoot, subjectId });
  try {
    const summary = await services.getProfileSummary({ maxItems: 10 });
    assert.equal(summary.coverage.tracks_observed, 3);
    assert.deepEqual(summary.strong_preferences.map(track => track.label).sort(), rows.slice(0, 3).map(([name]) => name).sort());
    assert.equal((await readAppleMusicSourceStatus(importsRoot)).latest.tracks, 3);
  } finally { services.close(); }

  await writeFile(dataPath, Buffer.from(savedData.toString().replace('"loved":true', '"loved":null')));
  assert.equal((await compare(first.bundle)).status, "unavailable");
  await assert.rejects(save(first.bundle), { code: "existing_batch_conflict" });
});

test("Apple XML comparison finds an exact saved file or compares dated collection sizes without saving", async t => {
  const { root } = await fixture(t);
  const importsRoot = path.join(root, "apple-imports");
  const environment = { MOONDOG_STATE_HOME: path.join(root, "state"), MOONDOG_APPLE_IMPORTS_ROOT: importsRoot };
  const compare = prepared => compareAppleLibraryImport(prepared.bundle, { environment });
  const file = path.join(root, "Library.xml");
  const xml = await readFile(new URL("../fixtures/apple-music-library/minimal.xml", import.meta.url), "utf8");
  await writeFile(file, xml);
  const original = await prepare(file);
  assert.equal(original.preview.tracksWithLastPlayedAt, 1);
  const empty = { state: "apple-library", status: "first", previousObservedAt: null, previousTrackCount: null, firstImportedAt: null };
  assert.deepEqual(await compare(original), empty);
  await assert.rejects(readdir(importsRoot), { code: "ENOENT" });

  const firstImportedAt = "2026-09-15T08:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(firstImportedAt) });
  await persistAppleLibraryImport(original.bundle, { environment });
  const originalSize = { previousObservedAt: "2026-08-25T04:37:31.000Z", previousTrackCount: 3 };
  const same = { ...empty, ...originalSize, status: "same", firstImportedAt };
  assert.deepEqual(await compare(original), same);
  const savedFiles = await readdir(importsRoot);
  const changedXml = xml.replace("2026-08-25T04:37:31Z", "2026-09-01T12:00:00Z")
    .replace("1111222233334444", "7777888899990000").replace("Synthetic Alpha", "Replacement Recording");
  await writeFile(file, changedXml);
  const replacement = await prepare(file);
  assert.equal(replacement.preview.tracks, 3);
  const changed = { ...empty, ...originalSize, status: "changed" };
  assert.deepEqual(await compare(replacement), changed);

  const extra = "<key>4</key><dict><key>Track ID</key><integer>4</integer><key>Name</key><string>Extra Recording</string></dict>";
  await writeFile(file, changedXml.replace("    <key>3</key>", extra + "\n    <key>3</key>"));
  const larger = await prepare(file);
  assert.deepEqual([larger.preview.capturedAt, larger.preview.tracks], ["2026-09-01T12:00:00.000Z", 4]);
  assert.deepEqual(await compare(larger), changed);
  assert.deepEqual(await readdir(importsRoot), savedFiles);
  t.mock.timers.setTime(Date.parse("2026-09-16T08:00:00.000Z"));
  await persistAppleLibraryImport(larger.bundle, { environment });
  assert.deepEqual(await compare(original), same); // The exact older export still has its own save date.
  assert.deepEqual(await compare(replacement), { ...changed, previousObservedAt: larger.preview.capturedAt, previousTrackCount: 4 });
  const publicOutput = JSON.stringify([await readAppleMusicSourceStatus(importsRoot), await listAppleLibraryImportHistory({ importsRoot })]);
  for (const privateId of [subjectId, original.bundle.manifest.import_batch_id, original.bundle.manifest.source.sha256,
    original.bundle.manifest.source.library_fingerprint_sha256]) assert.equal(publicOutput.includes(privateId), false);

  const saveMarker = path.join(importsRoot, original.bundle.manifest.import_batch_id + ".saved-at");
  await rm(saveMarker);
  assert.deepEqual(await compare(original), { ...same, firstImportedAt: null });
  await assert.rejects(readFile(saveMarker), { code: "ENOENT" });
  await assert.rejects(readdir(environment.MOONDOG_STATE_HOME), { code: "ENOENT" });
});

test("Apple XML comparison withholds prior dates and counts for unverified libraries and listeners", async t => {
  const { root } = await fixture(t);
  const importsRoot = path.join(root, "apple-imports");
  const environment = { MOONDOG_STATE_HOME: path.join(root, "state"), MOONDOG_APPLE_IMPORTS_ROOT: importsRoot };
  const unknown = { state: "apple-library", status: "unavailable", previousObservedAt: null, previousTrackCount: null, firstImportedAt: null };
  const xml = await readFile(new URL("../fixtures/apple-music-library/minimal.xml", import.meta.url), "utf8");
  const file = path.join(root, "Library.xml");
  await writeFile(file, xml);
  const original = await prepare(file);
  assert.deepEqual(await compareAppleLibraryImport(original.bundle, { environment: { MOONDOG_APPLE_IMPORTS_ROOT: file } }), unknown);
  await persistAppleLibraryImport(original.bundle, { environment });
  const otherListener = await prepareHistoryImport({ filePath: file, subjectId: "22222222-2222-4222-8222-222222222222", capturedAt });
  assert.deepEqual(await compareAppleLibraryImport(otherListener.bundle, { environment }), unknown);
  await writeFile(file, xml.replace("AAAABBBBCCCCDDDD", "DDDDAAAABBBBCCCC"));
  assert.deepEqual(await compareAppleLibraryImport((await prepare(file)).bundle, { environment }), unknown);

  const manifestPath = path.join(importsRoot, original.bundle.manifest.import_batch_id, "manifest.json");
  const raw = await readFile(manifestPath, "utf8");
  const legacy = JSON.parse(raw);
  delete legacy.source.library_fingerprint_sha256;
  await writeFile(manifestPath, JSON.stringify(legacy));
  assert.deepEqual(await compareAppleLibraryImport(original.bundle, { environment }), unknown);
  await writeFile(manifestPath, raw);
  await persistAppleLibraryImport(otherListener.bundle, { environment });
  assert.deepEqual(await compareAppleLibraryImport(original.bundle, { environment }), unknown);
});

test("Apple XML preview retains the exact snapshot, merges with existing history and reimports idempotently", async (t) => {
  const { root, zip } = await fixture(t);
  const environment = {
    MOONDOG_STATE_HOME: path.join(root, "state"),
    MOONDOG_APPLE_IMPORTS_ROOT: path.join(root, "apple-imports"),
    MOONDOG_APPLE_PROJECTION_PATH: path.join(root, "apple", "projection.sqlite"),
  };
  const store = await openListeningHistoryStore({ environment });
  t.after(() => store.close());
  store.localSubjectId({ preferredSubjectId: subjectId, create: true });
  await runSpotifyCommand({ args: ["import-history", zip], subjectId, recentActivityStore: store, stdout: { write() {} } });
  const source = await readFile(new URL("../fixtures/apple-music-library/minimal.xml", import.meta.url));
  const file = path.join(root, "Library.xml");
  await writeFile(file, source);
  const prepared = await prepare(file);
  assert.equal(prepared.provider, "apple-music-library");
  assert.equal(prepared.preview.kind, "library");
  assert.ok(prepared.preview.tracks > 0);
  assert.equal(prepared.preview.listeningEvents, undefined);
  assert.equal(prepared.bundle.manifest.counts.core_listening_events, 0);
  assert.equal((await readdir(root)).includes("apple-imports"), false);
  // A subsequent file edit must not change what the listener confirmed.
  await writeFile(file, "replaced after preview");
  const savedAt = "2026-09-17T13:15:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(savedAt) });
  const receipt = await persistAppleLibraryImport(prepared.bundle, { environment });
  assert.equal(receipt.already_imported, false);
  assert.equal(prepared.preview.capturedAt, "2026-08-25T04:37:31.000Z");
  assert.equal(receipt.imported_at, savedAt);
  assert.equal(receipt.first_imported_at, savedAt);
  assert.deepEqual([receipt.earliest_occurred_at, receipt.latest_occurred_at], [null, null]);
  await refreshAppleLibraryImport({ environment });
  const services = await openAppleProjectionDomainServices({
    databasePath: environment.MOONDOG_APPLE_PROJECTION_PATH,
    importsRoot: environment.MOONDOG_APPLE_IMPORTS_ROOT,
    listeningHistoryStore: store, subjectId,
  });
  t.after(() => services.close());
  const profile = await services.getProfileSummary({ maxItems: 10 });
  assert.ok(profile.coverage.tracks_observed > 0);
  assert.equal(profile.coverage.effective_listening_events, 52);
  assert.equal(profile.coverage.events_with_played_duration, 52);
  assert.equal(store.localSubjectId(), subjectId);
  const checkedAt = "2026-09-21T19:00:00.000Z";
  t.mock.timers.setTime(Date.parse(checkedAt));
  const repeated = await persistAppleLibraryImport(prepared.bundle, { environment });
  assert.equal(repeated.already_imported, true);
  assert.equal(repeated.imported_at, checkedAt);
  assert.equal(repeated.first_imported_at, savedAt);
  assert.deepEqual([repeated.earliest_occurred_at, repeated.latest_occurred_at], [null, null]);
  assert.deepEqual(await listAppleLibraryImportHistory({ importsRoot: environment.MOONDOG_APPLE_IMPORTS_ROOT }), [{
    kind: "collection", sourceKey: "apple_music_library_xml", sourceFormat: "apple-music-library",
    observedAt: prepared.preview.capturedAt, importedAt: savedAt, trackCount: prepared.preview.tracks,
  }]);
  assert.equal((await readdir(environment.MOONDOG_APPLE_IMPORTS_ROOT, { withFileTypes: true })).filter(entry => entry.isDirectory()).length, 1);
  assert.equal(await readFile(file, "utf8"), "replaced after preview");
});

test("a saved Apple library export reports collection coverage in the shell and JSON receipts", async t => {
  const { root } = await fixture(t);
  const environment = { MOONDOG_STATE_HOME: path.join(root, "state"), MOONDOG_CONFIG_HOME: path.join(root, "config"),
    MOONDOG_APPLE_IMPORTS_ROOT: path.join(root, "imports"), MOONDOG_APPLE_PROJECTION_PATH: path.join(root, "projection", "apple.sqlite"),
    MOONDOG_SYSTEM_MUSIC: "off" };
  const filePath = fileURLToPath(new URL("../fixtures/apple-music-library/minimal.xml", import.meta.url));
  const prepared = await prepareHistoryImport({ filePath, subjectId, capturedAt, provider: "apple" });
  await persistAppleLibraryImport(prepared.bundle, { environment });
  await refreshAppleLibraryImport({ environment });
  const cli = fileURLToPath(new URL("../../scripts/moondog.mjs", import.meta.url));
  const run = args => exec(process.execPath, [cli, "taste", ...args], { cwd: root, env: { ...process.env, ...environment } });
  const full = await run(["--html", "--output", path.join(root, "report.html")]);
  assert.match(full.stdout, /Your collection report is ready\./u);
  assert.match(full.stdout, /Apple Music library: 3 tracks/u);
  assert.doesNotMatch(full.stdout, /0 plays|0 hours|0 tracks/u);
  const card = await run(["--card", "--json", "--output", path.join(root, "card.html")]);
  const { coverage } = JSON.parse(card.stdout);
  assert.equal(coverage.apple_library_tracks, 3);
  assert.equal(coverage.effective_listening_events, 0);
  assert.equal(coverage.listening_hours, null);
});

test("sources after restart shows each Spotify Quick confirmation once and excludes automatic sync", async (t) => {
  const { root } = await fixture(t);
  const environment = { MOONDOG_STATE_HOME: root, MOONDOG_CONFIG_HOME: path.join(root, "config"), MOONDOG_SYSTEM_MUSIC: "off" };
  const store = await openListeningHistoryStore({ environment });
  t.after(() => store.close());
  store.localSubjectId({ preferredSubjectId: subjectId, create: true });
  const track = { id: "synthetic-track", name: "Synthetic song", artists: ["Synthetic artist"], album: "Synthetic album", duration_ms: 240000 };
  const playedAt = "2026-09-01T10:00:00.000Z", newerPlay = "2026-09-02T10:00:00.000Z";
  const preparePage = (times, librarySnapshot) => prepareSpotifyQuickImport({ subjectId, capturedAt, librarySnapshot,
    page: { provider: "spotify", items: times.map(played_at => ({ played_at, track })) } });
  const prepared = preparePage([playedAt]);
  assert.equal(prepared.preview.listeningEvents, 1);
  assert.equal(prepared.preview.eventsWithPlayedMs, 0);
  assert.equal(prepared.bundle.listening_events[0].played_ms, undefined);
  assert.equal(Object.hasOwn(prepared.preview, "subjectId"), false);
  assert.equal(store.ingest(preparePage([newerPlay]).bundle).inserted_events, 1);
  assert.equal(store.importSourceHistory({ subjectId }).total, 0);

  const savedAt = "2026-09-17T12:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(savedAt) });
  const first = commitSpotifyQuickImport(store, prepared);
  assert.equal(first.provider, "spotify-quick");
  assert.deepEqual([first.inserted_events, first.duplicate_events, first.cursor_after_ms], [1, 0, Date.parse(newerPlay)]);
  const library = { saved_tracks: [], saved_albums: [], playlists: [], top_tracks: {}, top_artists: {},
    followed_artists: [{ id: "1111111111111111111111", name: "Fictional Choir" }] };
  t.mock.timers.tick(1_000);
  const combined = commitSpotifyQuickImport(store, preparePage([playedAt], library));
  assert.deepEqual([combined.inserted_events, combined.duplicate_events, combined.inserted_profile_evidence], [0, 1, 1]);
  t.mock.timers.tick(1_000);
  const collectionOnly = commitSpotifyQuickImport(store, preparePage([], library));
  assert.equal(collectionOnly.library_already_imported, true);
  assert.equal(store.status().listening_events, 2);
  store.close();

  const cli = fileURLToPath(new URL("../../scripts/moondog.mjs", import.meta.url));
  const { stdout } = await exec(process.execPath, [cli, "sources", "--json"], { cwd: root, env: { ...process.env, ...environment } });
  const { total, items } = JSON.parse(stdout).importSourceHistory;
  assert.equal(total, 3);
  assert.deepEqual(items.map(row => [row.dataScope, row.inputRecords, row.insertedEvents, row.duplicateEvents, row.insertedProfileEvidence]), [
    ["recent_listening_and_library", 0, 0, 0, 0],
    ["recent_listening_and_library", 1, 0, 1, 1],
    ["recent_listening", 1, 1, 0, 0],
  ]);
  assert.ok(items.every(row => row.sourceFormat === "spotify_quick_import_v1" && row.observedAt === capturedAt));
  assert.deepEqual([items[0].kind, items[0].earliestOccurredAt, items[0].latestOccurredAt], ["collection", null, null]);
  assert.deepEqual([items[2].importedAt, items[2].earliestOccurredAt, items[2].latestOccurredAt], [savedAt, playedAt, playedAt]);
});

test("Spotify preparation describes the retained bundle and leaves source/state untouched", async (t) => {
  const { root, zip } = await fixture(t);
  const before = await readFile(zip);
  const files = await readdir(root);
  const prepared = await prepare(zip);
  assert.equal(prepared.provider, "spotify");
  assert.equal(prepared.preview.sourceLabel, "Spotify Extended Streaming History");
  assert.equal(prepared.preview.fileName, "My history.zip");
  assert.equal(prepared.preview.listeningEvents, 52);
  assert.equal(prepared.preview.eventsWithPlayedMs, 52);
  assert.equal(prepared.preview.profileEvidence, 0);
  assert.equal(prepared.preview.tracks, prepared.bundle.track_refs.length);
  assert.match(prepared.preview.earliestListeningAt, /^2023/u);
  assert.match(prepared.preview.latestListeningAt, /^2026/u);
  assert.equal(JSON.stringify(prepared.preview).includes(subjectId), false);
  assert.equal(JSON.stringify(prepared.preview).includes(root), false);
  assert.deepEqual(await readFile(zip), before);
  assert.deepEqual(await readdir(root), files);
});

test("literal pasted, quoted, escaped, relative, home and local URL paths identify the same file", async (t) => {
  const { root, zip } = await fixture(t);
  const forms = [zip, `  ${zip}  `, `'${zip}'`, `"${zip}"`, zip.replaceAll(" ", "\\ "), path.relative(process.cwd(), zip), `~/${path.relative(homedir(), zip)}`, pathToFileURL(zip).href, pathToFileURL(zip).href.replace("file:///", "file://localhost/")];
  const ids = [];
  for (const value of forms) ids.push((await prepare(value)).bundle.import_batch.import_batch_id);
  assert.equal(new Set(ids).size, 1);
  for (const value of [`'${zip}`, `'${zip}' '${zip}'`, `${zip}\n${zip}`, "file://elsewhere/history.zip", `${pathToFileURL(zip)}?download=1`]) {
    await assert.rejects(prepare(value), { code: "history_import_path_invalid" });
  }
  for (const value of ["$(pwd)/history.zip", "$HOME/history.zip"]) {
    await assert.rejects(prepare(value), { code: "history_import_file_missing" });
  }
  assert.deepEqual((await readdir(root)).sort(), ["My history.zip"]);
});

test("dollar signs, backticks and substitution-looking filenames remain literal", async (t) => {
  const { root, zip } = await fixture(t);
  const fileName = "Ke$ha `literal` $(pwd).zip";
  const special = path.join(root, fileName);
  await writeFile(special, await readFile(zip));
  const escaped = special.replaceAll(" ", "\\ ").replaceAll("$", "\\$").replaceAll("`", "\\`");
  for (const value of [special, `'${special}'`, `"${special}"`, escaped]) {
    const result = await prepare(value);
    assert.equal(result.preview.fileName, fileName);
    assert.equal(result.preview.listeningEvents, 52);
  }
  assert.deepEqual((await readdir(root)).sort(), [fileName, "My history.zip"].sort());
});

test("ListenBrainz preview preserves unknown actual durations and rejects raw Spotify JSON", async (t) => {
  const { root } = await fixture(t);
  const file = path.join(root, "takeout.json");
  await writeFile(file, JSON.stringify({ listen_type: "import", payload: [
    { listened_at: 1704103200, track_metadata: { artist_name: "Example Artist", track_name: "Unknown duration", additional_info: { duration_ms: 200000 } } },
    { listened_at: 1735725600, track_metadata: { artist_name: "Example Artist", track_name: "Measured", additional_info: { duration_played: 120 } } },
  ] }));
  const result = await prepare(file);
  assert.equal(result.provider, "listenbrainz");
  assert.equal(result.preview.listeningEvents, 2);
  assert.equal(result.preview.eventsWithPlayedMs, 1);
  assert.match(result.preview.scopeNote, /plays without minutes/u);
  assert.equal(result.preview.tracks, 2);
  const preparedFromGuide = await prepareHistoryImport({ filePath: file, provider: "other", subjectId, capturedAt });
  assert.deepEqual(preparedFromGuide.bundle, result.bundle);
  await assert.rejects(prepareHistoryImport({ filePath: file, provider: "youtube_music", subjectId, capturedAt }), /watch-history\.json array/u);
  await writeFile(file, JSON.stringify({ listen_type: "single", payload: [
    { listened_at: 1735725600, track_metadata: { artist_name: "Example Artist", track_name: "Measured", additional_info: { duration_played: 120 } } },
  ] }));
  assert.equal((await prepare(file)).preview.scopeNote, "");
  await writeFile(file, JSON.stringify([{ endTime: "2026-01-01 12:00", artistName: "Example", trackName: "Song", msPlayed: 1000 }]));
  await assert.rejects(prepare(file), { code: "history_import_json_unsupported", message: /Spotify.*original ZIP/iu });
  await assert.rejects(prepareHistoryImport({ filePath: file, provider: "spotify", subjectId, capturedAt }),
    { code: "history_import_json_unsupported", message: /Spotify.*original ZIP/iu });
  await writeFile(file, JSON.stringify({ unrelated: true }));
  await assert.rejects(prepare(file), { code: "listenbrainz_history_invalid" });
  await writeFile(file, JSON.stringify([1, null, { unrelated: true }]));
  await assert.rejects(prepare(file), { code: "history_import_json_unsupported" });
  await writeFile(file, JSON.stringify(Array(100_001).fill(null)));
  await assert.rejects(prepare(file), { code: "history_import_json_unsupported", message: /100,000.*Spotify.*original ZIP/iu });
  await writeFile(file, "{");
  await assert.rejects(prepare(file), /invalid JSON/iu);
});

test("Spotify Account Data distinguishes listening dates from saved-library evidence", async (t) => {
  const { root } = await fixture(t);
  const folder = path.join(root, "Spotify Account Data");
  await mkdir(folder);
  await writeFile(path.join(folder, "StreamingHistory_music_0.json"), JSON.stringify([
    { endTime: "2025-10-01 12:00", artistName: "Example Artist", trackName: "History song", msPlayed: 123000 },
  ]));
  await writeFile(path.join(folder, "YourLibrary.json"), JSON.stringify({
    tracks: [{ track: "Saved song", artist: "Example Artist", album: "Example album", uri: "spotify:track:1111111111111111111111" }],
    albums: [],
    artists: [],
  }));
  const zip = path.join(root, "account.zip");
  await exec("/usr/bin/zip", ["-q", "-r", zip, "Spotify Account Data"], { cwd: root });
  const progress = [];
  const result = await prepareHistoryImport({ filePath: zip, subjectId, capturedAt, onProgress: step => progress.push(step) });
  assert.deepEqual(progress, [1, 2].map(count => ({ stage: "files", count, total: 2 })));
  assert.equal(result.preview.sourceLabel, "Spotify Account Data");
  assert.equal(result.preview.dataScope, "past_year_account_data");
  assert.equal(result.preview.listeningEvents, 1);
  assert.equal(result.preview.eventsWithPlayedMs, 1);
  assert.equal(Array.isArray(result.bundle.profile_evidence), true);
  assert.equal(result.bundle.profile_evidence.length, 1);
  assert.equal(result.preview.profileEvidence, 1);
  assert.equal(result.preview.tracks, 2);
  assert.equal(result.preview.earliestListeningAt, "2025-10-01T12:00:00.000Z");
  assert.equal(result.preview.latestListeningAt, "2025-10-01T12:00:00.000Z");
  assert.match(result.preview.scopeNote, /can include saved music and playlists/u);
});

test("missing paths, folders, malformed Apple snapshots, unsupported files and ambiguous archives explain the boundary", async (t) => {
  const { root } = await fixture(t);
  await assert.rejects(prepare(path.join(root, "missing.zip")), { code: "history_import_file_missing" });
  await assert.rejects(prepare(root), /folder.*music export file.*original ZIP/u);
  for (const extension of ["xml", "csv"]) {
    const file = path.join(root, `history.${extension}`);
    await writeFile(file, "example");
    await assert.rejects(prepare(file), extension === "xml" ? /XML|plist|library/iu : /not supported/u);
  }
  const invalid = path.join(root, "invalid.zip");
  await writeFile(invalid, "not a ZIP");
  await assert.rejects(prepare(invalid), /ZIP.*read/iu);
  for (const [folder, member] of [["Spotify Account Data", "StreamingHistory_music_0.json"], ["Spotify Extended Streaming History", "Streaming_History_Audio_2026.json"]]) {
    await mkdir(path.join(root, folder));
    await writeFile(path.join(root, folder, member), "[]");
  }
  const ambiguous = path.join(root, "ambiguous.zip");
  await exec("/usr/bin/zip", ["-q", "-r", ambiguous, "Spotify Account Data", "Spotify Extended Streaming History"], { cwd: root });
  await assert.rejects(prepare(ambiguous), /one unambiguous Spotify history format/u);
});
