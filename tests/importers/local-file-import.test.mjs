import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { listAppleLibraryImportHistory } from "../../src/core/apple-library-source-status.mjs";
import { createFictionalSpotifyHistoryArchive } from "../../src/demo/fictional-spotify-history.mjs";
import { openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { prepareLocalFileImport } from "../../src/profile/local-file-import.mjs";

const subjectId = "11111111-1111-4111-8111-111111111111";
const capturedAt = "2026-09-23T00:00:00.000Z";
const appleFile = new URL("../fixtures/apple-music-library/minimal.xml", import.meta.url);

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-local-file-import-"));
  const environment = { MOONDOG_STATE_HOME: path.join(root, "state"), MOONDOG_APPLE_IMPORTS_ROOT: path.join(root, "apple") };
  const sessions = [];
  t.after(async () => {
    await Promise.all(sessions.map(session => session.close()));
    await rm(root, { recursive: true, force: true });
  });
  return {
    root, environment,
    async prepare(filePath, options = {}) {
      const session = await prepareLocalFileImport({ filePath, subjectId, capturedAt, environment, ...options });
      sessions.push(session);
      return session;
    },
  };
}

test("Spotify saves the inspected ZIP once, even if the file changes and the surface closes during confirmation", async t => {
  const { root, environment, prepare } = await fixture(t);
  const file = path.join(root, "fictional.zip");
  const bytes = createFictionalSpotifyHistoryArchive();
  await writeFile(file, bytes);
  const controller = new AbortController();
  const progress = [];
  const session = await prepare(file, { signal: controller.signal, onProgress: step => progress.push(step) });
  assert.deepEqual(Object.keys(session).sort(), ["close", "commit", "preview", "provider"]);
  assert.equal(session.provider, "spotify");
  assert.equal(session.preview.listeningEvents, 52);
  assert.deepEqual(progress.map(step => [step.stage, step.count, step.total]), [
    ["files", 1, 4], ["files", 2, 4], ["files", 3, 4], ["files", 4, 4],
  ]);
  assert.deepEqual(await readdir(root), ["fictional.zip"]);
  await writeFile(file, "replaced after inspection");

  const saving = session.commit();
  const closed = session.close();
  controller.abort();
  await assert.rejects(session.commit(), { code: "history_import_preview_gone" });
  const receipt = await saving;
  await closed;
  assert.equal(receipt.archive_sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.deepEqual([receipt.inserted_events, receipt.events_with_played_ms, receipt.already_imported], [52, 52, false]);
  const store = await openListeningHistoryStore({ environment });
  try {
    assert.equal(store.status().listening_events, 52);
    assert.equal(store.importSourceHistory({ subjectId }).total, 1);
  } finally { store.close(); }
});

test("aborting during a ZIP read and closing a ready preview both release the worker without saving", async t => {
  const { root, prepare } = await fixture(t);
  const file = path.join(root, "fictional.zip");
  await writeFile(file, createFictionalSpotifyHistoryArchive());
  const controller = new AbortController();
  const counts = [];
  await assert.rejects(prepare(file, {
    signal: controller.signal,
    onProgress(step) { counts.push(step.count); controller.abort(); },
  }), { name: "AbortError" });
  assert.deepEqual(counts, [1]);
  await assert.rejects(prepare(file, { signal: controller.signal }), { name: "AbortError" });
  const session = await prepare(file);
  await Promise.all([session.close(), session.close()]);
  await assert.rejects(session.commit(), { code: "history_import_preview_gone" });
  await rm(file);
  assert.deepEqual(await readdir(root), []);
});

test("a failed save retries the same inspected file after storage is repaired", async t => {
  const { root, environment, prepare } = await fixture(t);
  const file = path.join(root, "fictional.zip");
  const state = environment.MOONDOG_STATE_HOME;
  const bytes = createFictionalSpotifyHistoryArchive();
  await writeFile(file, bytes);
  const session = await prepare(file);
  await writeFile(state, "a file where the state directory should be");
  await assert.rejects(session.commit(), { code: "EEXIST" });
  await rm(file);
  await rm(state);
  await mkdir(state);

  const receipt = await session.commit();
  assert.equal(receipt.archive_sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.deepEqual([receipt.inserted_events, receipt.already_imported], [session.preview.listeningEvents, false]);
  await assert.rejects(session.commit(), { code: "history_import_preview_gone" });
  const store = await openListeningHistoryStore({ environment });
  try { assert.equal(store.importSourceHistory({ subjectId }).total, 1); }
  finally { store.close(); }
});

test("closing or aborting during a failed confirmation releases the preview after reporting the storage error", async t => {
  const { root, environment, prepare } = await fixture(t);
  const file = path.join(root, "fictional.zip");
  await writeFile(file, createFictionalSpotifyHistoryArchive());
  await writeFile(environment.MOONDOG_STATE_HOME, "temporarily unavailable");
  for (const action of ["close", "abort"]) {
    const controller = new AbortController();
    const session = await prepare(file, { signal: controller.signal });
    const writing = session.commit();
    if (action === "close") void session.close();
    else controller.abort();
    await assert.rejects(writing, { code: "EEXIST" });
    await assert.rejects(session.commit(), { code: "history_import_preview_gone" });
    await session.close();
  }
});

test("Apple XML rechecks the registered listener at confirmation and saves the inspected collection", async t => {
  const { root, environment, prepare } = await fixture(t);
  const file = path.join(root, "library.xml");
  await copyFile(appleFile, file);
  const first = await prepare(file, { provider: "apple" });
  assert.equal(first.preview.tracks, 3);
  assert.deepEqual(await readdir(root), ["library.xml"]);
  const otherSubject = "22222222-2222-4222-8222-222222222222";
  const store = await openListeningHistoryStore({ environment });
  try { store.localSubjectId({ preferredSubjectId: otherSubject }); }
  finally { store.close(); }
  await assert.rejects(first.commit(), /subjects do not match/u);
  await first.close();
  const importsRoot = environment.MOONDOG_APPLE_IMPORTS_ROOT;
  assert.deepEqual(await listAppleLibraryImportHistory({ importsRoot, subjectId }), []);

  const matching = await prepare(file, { subjectId: otherSubject });
  await rm(file);
  const receipt = await matching.commit();
  assert.deepEqual([receipt.provider, receipt.library_tracks, receipt.earliest_occurred_at], ["apple-music-library", 3, null]);
  const rows = await listAppleLibraryImportHistory({ importsRoot, subjectId: otherSubject });
  assert.deepEqual(rows.map(row => row.trackCount), [3]);
});

test("ListenBrainz and YouTube Music keep their provider-specific listening and collection receipts", async t => {
  const { root, prepare } = await fixture(t);
  const json = path.join(root, "listens.json");
  const track_metadata = { artist_name: "Example Artist", track_name: "Example Song",
    mbid_mapping: { recording_mbid: "44444444-4444-4444-8444-444444444444" }, additional_info: { duration_played: 120 } };
  await writeFile(json, JSON.stringify({ payload: { count: 1, user_id: "fictional", listens: [{ listened_at: 1735725600, track_metadata }] } }));
  const listen = await prepare(json);
  assert.equal(listen.preview.listeningEvents, 1);
  const receipt = await listen.commit();
  assert.deepEqual([receipt.provider, receipt.mapped_track_refs, receipt.events_with_played_ms,
    receipt.source_file_retained, receipt.direct_account_identifiers_retained], ["listenbrainz", 1, 1, false, false]);

  const csv = path.join(root, "collection.csv");
  await writeFile(csv, "Video ID,Song Title,Album Title,Artist Name\nAbcdefgh_12,Example Song,Example Album,Example Artist\n");
  const collection = await prepare(csv);
  const saved = await collection.commit();
  assert.deepEqual([saved.provider, saved.inserted_events, saved.inserted_profile_evidence], ["youtube_music", 0, 1]);
});

test("worker parse errors keep the file reader's code and message", async t => {
  const { root, prepare } = await fixture(t);
  const file = path.join(root, "broken.zip");
  await writeFile(file, "incomplete fictional download");
  await assert.rejects(prepare(file), {
    code: "history_import_zip_unreadable", message: "This ZIP could not be read safely. Choose the original downloaded ZIP.",
  });
  assert.deepEqual(await readdir(root), ["broken.zip"]);
});
