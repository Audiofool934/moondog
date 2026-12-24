import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { importHistoryStrings } from "../i18n/import-history.mjs";
import { listZipMembers } from "../importers/zip-reader.mjs";
import { isSpotifyHistoryMember, readSpotifyHistoryArchive } from "../integrations/spotify/history-archive.mjs";
import { readHistoryJsonSource, readListenBrainzHistoryFile } from "../integrations/listenbrainz/history-file.mjs";
import { projectSpotifyRecentActivity } from "../integrations/spotify/recent-activity.mjs";
import { projectSpotifyLibrarySnapshot } from "../integrations/spotify/library-snapshot.mjs";
import { buildAppleMusicLibraryImport } from "../importers/apple-music-library/index.mjs";
import { isYouTubeMusicMember, readYouTubeMusicTakeout } from "../integrations/youtube-music/takeout.mjs";
import { readPublicPlaylist } from "../integrations/public-playlists.mjs";
import { readLastfmHistory } from "../integrations/lastfm/history.mjs";

/**
 * Spotify quick start: the latest plays plus the listener's library (saves,
 * follows, own playlists and Spotify's top artists and tracks) in one preview.
 * The library is optional so an older recent-plays-only sign-in still works.
 */
export function prepareSpotifyQuickImport({ page, librarySnapshot = null, libraryUnavailable = null, subjectId, capturedAt = new Date().toISOString() }) {
  const bundle = projectSpotifyRecentActivity({ page, subjectId, capturedAt });
  const library = librarySnapshot ? projectSpotifyLibrarySnapshot({ subjectId, snapshot: librarySnapshot, capturedAt }) : null;
  const dates = bundle.listening_events.map((event) => event.occurred_at).sort();
  return {
    provider: "spotify-quick",
    subjectId: subjectId.toLowerCase(),
    bundle,
    libraryBundle: library?.bundle ?? null,
    preview: {
      kind: "spotify-quick",
      source: library ? "spotify-quick-library" : "spotify-quick-recent",
      sourceLabel: library ? "Your Spotify library and recent plays" : "Spotify recent listening",
      capturedAt,
      listeningEvents: bundle.listening_events.length,
      tracks: new Set([...bundle.track_refs, ...(library?.bundle.track_refs ?? [])].map((ref) => ref.track_ref_id)).size,
      earliestListeningAt: dates[0],
      latestListeningAt: dates.at(-1),
      eventsWithPlayedMs: 0,
      ...(library ? { library: library.preview } : {}),
      ...(libraryUnavailable ? { libraryUnavailable } : {}),
      scopeNote: library
        ? "Your library shows what you keep and what Spotify ranks highest for you. Recent plays are your latest 50. A history ZIP can add years of listening later."
        : "Your latest plays, up to 50. Spotify doesn't say how long you listened here. A history ZIP can add the older ones later.",
    },
  };
}

/** Save the inspected recent plays and optional collection with one receipt for this confirmation. */
export function commitSpotifyQuickImport(store, { bundle, libraryBundle, subjectId }) {
  return store.ingestSpotifyQuick({ recentBundle: bundle, libraryBundle, subjectId });
}

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function literalPath(input) {
  if (typeof input !== "string" || !input.trim()) {
    fail("history_import_path_required", "Paste one music export file path or a QQ Music / NetEase playlist share link.");
  }
  let value = input.trim();
  if (/[\u0000-\u001f\u007f]/u.test(value)) {
    fail("history_import_path_invalid", "Paste one file path on a single line.");
  }
  const quote = ["'", '"'].includes(value[0]) ? value[0] : null;
  if (quote) {
    if (value.at(-1) !== quote) {
      fail("history_import_path_invalid", "The quoted path is incomplete. Paste the complete file path.");
    }
    value = value.slice(1, -1);
  }
  let decoded = "";
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quote && character === quote) {
      fail("history_import_path_invalid", "Paste one complete file path, not several quoted arguments.");
    }
    // Windows paths use backslashes as separators, including paths from the desktop file picker.
    // Only POSIX input uses backslashes to escape spaces or shell punctuation.
    if (character === "\\" && quote !== "'" && process.platform !== "win32") {
      const next = value[index + 1];
      const allowed = quote === '"' ? /["\\$`]/u : /[ \t()\[\]{}!&;'"\\#$~`]/u;
      if (!next || !allowed.test(next)) {
        fail("history_import_path_invalid", "The path has an unsupported escape. Paste the plain path, including its spaces.");
      }
      decoded += next;
      index += 1;
    } else {
      decoded += character;
    }
  }
  if (!decoded) fail("history_import_path_required", "Paste a file path between the quotes.");
  if (/^file:/iu.test(decoded)) {
    try {
      const url = new URL(decoded);
      if (url.hostname && url.hostname !== "localhost") throw new Error();
      if (url.search || url.hash || url.username || url.password || url.port) throw new Error();
      decoded = fileURLToPath(url);
    } catch {
      fail("history_import_path_invalid", "Use a local file:// URL with no remote host, query, or fragment, or paste the file path.");
    }
  } else if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(decoded)) {
    fail("history_import_path_invalid", "Choose a downloaded local file. Remote URLs are not imported.");
  }
  if (decoded === "~" || decoded.startsWith("~/")) decoded = path.join(homedir(), decoded.slice(1));
  else if (decoded.startsWith("~")) fail("history_import_path_invalid", "Use ~/ for your home folder, or paste the full file path.");
  return path.resolve(decoded);
}

// QQ and NetEase share text can contain a link after the playlist's name.
export function isSharedPlaylistInput(input) {
  return /https?:\/\//iu.test(input ?? "") && !String(input).startsWith("file:");
}

export async function prepareHistoryImport({ filePath, subjectId, provider: selectedProvider, capturedAt = new Date().toISOString(), fetchImpl, onProgress, signal } = {}) {
  signal?.throwIfAborted();
  // Last.fm is read by username (or profile link) rather than from a file.
  if (selectedProvider === "lastfm") {
    return readLastfmHistory({ username: filePath, subjectId, capturedAt, onProgress, signal, ...(fetchImpl ? { fetchImpl } : {}) });
  }
  if (isSharedPlaylistInput(filePath)) {
    return readPublicPlaylist({ input: filePath, subjectId, capturedAt, provider: selectedProvider, fetchImpl, signal });
  }
  const resolvedPath = literalPath(filePath);
  let file;
  try {
    file = await lstat(resolvedPath);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      fail("history_import_file_missing", `File not found: ${resolvedPath}. Paste the path to the downloaded file.`);
    }
    fail("history_import_file_unreadable", `Could not read ${resolvedPath}. Check that the file is accessible.`);
  }
  if (file.isDirectory()) {
    fail("history_import_directory", "This is a folder. Choose the downloaded music export file inside it, or the original ZIP.");
  }
  if (!file.isFile()) fail("history_import_file_invalid", "Choose a regular music export file.");
  const extension = path.extname(resolvedPath).toLowerCase();
  const options = { filePath: resolvedPath, subjectId, capturedAt, onProgress };
  let zipMembers;
  if (extension === ".zip") {
    try { zipMembers = await listZipMembers(resolvedPath); }
    catch { fail("history_import_zip_unreadable", "This ZIP could not be read safely. Choose the original downloaded ZIP."); }
    const spotify = zipMembers.some(isSpotifyHistoryMember);
    const youtube = zipMembers.some(isYouTubeMusicMember);
    if (spotify && youtube) fail("history_import_zip_ambiguous", "This ZIP contains both Spotify and YouTube Music files. Choose each original export separately.");
    if (!spotify && !youtube) fail("history_import_zip_unsupported", "This ZIP contains no supported Spotify history or YouTube Music Takeout files. Choose the original music export.");
    if (youtube) return readYouTubeMusicTakeout(options);
  } else if (selectedProvider === "youtube_music" || extension === ".csv" ||
    (![".xml", ".json"].includes(extension) && /^(?:watch-history|takeout)[-.]/iu.test(path.basename(resolvedPath)))) {
    if (![".csv", ".json"].includes(extension)) fail("history_import_format_unsupported", "Choose your Takeout ZIP, music-library-songs.csv or watch-history.json. For history, select JSON in Takeout instead of HTML.");
    return readYouTubeMusicTakeout(options);
  }
  if (extension === ".xml") {
    const bundle = await buildAppleMusicLibraryImport(resolvedPath, { subjectId });
    return {
      provider: "apple-music-library",
      bundle,
      preview: {
        kind: "library",
        source: "apple-library",
        sourceLabel: "Apple Music library",
        fileName: path.basename(resolvedPath),
        tracks: bundle.trackRefs.length,
        ...(bundle.manifest.warning_counts.non_music_media_excluded ? { excludedNonMusic: bundle.manifest.warning_counts.non_music_media_excluded } : {}),
        capturedAt: bundle.manifest.source.captured_at,
        tracksWithLastPlayedAt: bundle.trackSnapshots.filter(snapshot => snapshot.aggregate_state.last_played_at).length,
        scopeNote: "Apple Music exports can include favorites, ratings and play counts. They do not list individual plays.",
      },
    };
  }
  if (![".zip", ".json"].includes(extension)) {
    fail("history_import_format_unsupported", "This format is not supported. Choose a Spotify history ZIP, Apple Music library XML, YouTube Music Takeout ZIP/CSV/JSON or saved ListenBrainz JSON.");
  }
  const provider = extension === ".zip" ? "spotify" : "listenbrainz";
  let jsonSource;
  if (extension === ".json") {
    if (selectedProvider === "spotify") fail("history_import_json_unsupported", "For Spotify, choose the original ZIP instead of an extracted JSON file.");
    if (selectedProvider === "apple") fail("history_import_format_unsupported", "Choose your exported Apple Music library XML file.");
    if (!selectedProvider) {
      // Takeout uses an array and ListenBrainz uses an object. Each reader validates the contents.
      jsonSource = await readHistoryJsonSource(resolvedPath);
      if (jsonSource.text.trimStart().startsWith("[")) {
        try { return await readYouTubeMusicTakeout(options, jsonSource); }
        catch (error) {
          fail("history_import_json_unsupported", `${error.message} If this is a Spotify export, choose the original ZIP instead of an extracted JSON file.`);
        }
      }
    }
  }
  let bundle;
  try {
    bundle = provider === "spotify"
      ? await readSpotifyHistoryArchive({ archivePath: resolvedPath, subjectId, capturedAt, onProgress }, zipMembers)
      : await readListenBrainzHistoryFile(options, jsonSource);
  } catch (error) {
    if (provider === "listenbrainz" && error.code === "listenbrainz_history_invalid") {
      error.message += " If this is a Spotify export, choose the original ZIP instead of an extracted JSON file.";
    }
    throw error;
  }
  const extended = bundle.import_batch.data_scope === "lifetime_extended_streaming_history";
  const skippedRecords = (bundle.excluded_records?.non_music ?? 0) + (bundle.excluded_records?.unidentified ?? 0);
  const eventsWithPlayedMs = bundle.listening_events.filter(event => Number.isSafeInteger(event.played_ms)).length;
  return {
    provider,
    bundle,
    preview: {
      source: provider === "listenbrainz" ? "listenbrainz" : extended ? "spotify-extended" : "spotify-account",
      sourceLabel: provider === "listenbrainz" ? "ListenBrainz history" : extended ? "Spotify Extended Streaming History" : "Spotify Account Data",
      fileName: path.basename(resolvedPath),
      sourceFormat: bundle.import_batch.source_format,
      dataScope: bundle.import_batch.data_scope,
      listeningEvents: bundle.listening_events.length,
      tracks: bundle.track_refs.length,
      earliestListeningAt: bundle.import_batch.earliest_occurred_at,
      latestListeningAt: bundle.import_batch.latest_occurred_at,
      eventsWithPlayedMs,
      ...(extended ? { excludedNonMusic: bundle.excluded_records.non_music, unidentifiedEntries: bundle.excluded_records.unidentified }
        : skippedRecords ? { skippedRecords } : {}),
      profileEvidence: bundle.profile_evidence?.length ?? 0,
      scopeNote: provider === "listenbrainz"
        ? (eventsWithPlayedMs < bundle.listening_events.length
          ? "Your saved listens. Some don't say how long you listened, so they count as plays without minutes." : "")
        : extended
          ? importHistoryStrings("en")[bundle.listening_events.length ? "extendedMusic" : "noExtendedMusic"]
          : "Account Data includes recent plays and can include saved music and playlists. Extended streaming history can cover earlier years and includes more playback details.",
    },
  };
}
