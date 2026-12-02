#!/usr/bin/env node

import { createApplicationUpdater } from "../src/core/application-update.mjs";
import { openInDefaultBrowser } from "../src/core/host.mjs";
import { runUpdateCommand } from "../src/surfaces/cli/update-command.mjs";

import { MoondogApplication } from "../src/core/moondog-application.mjs";
import { openLocalMemoryStore } from "../src/memory/local-memory-store.mjs";
import { openLibraryStore } from "../src/core/library-store.mjs";
import {
  openAppleProjectionDomainServices,
  resolveAppleMusicSubjectId,
} from "../src/core/apple-projection-domain-services.mjs";
import { readAppleMusicSourceStatus } from "../src/core/apple-library-source-status.mjs";
import { createListeningProfileDomainServices } from "../src/core/listening-profile-domain-services.mjs";
import { runMemoryReflection, runMemoryReflectionIfDue } from "../src/memory/reflection-worker.mjs";
import { createConfiguredRuntime } from "../src/runtime/pi/configured-runtime.mjs";
import { createModelSettings } from "../src/runtime/pi/model-settings.mjs";
import { createToolTrace } from "../src/runtime/pi/tool-trace.mjs";
import { watchRuntimeSettings, writePiRuntimeSelection } from "../src/runtime/pi/runtime-settings.mjs";
import {
  formatLocalResult,
  formatDemoResult,
  formatLearnedSkill,
  formatLearnedSkills,
  formatMemoryReflection,
  helpText,
  sanitizeTerminalText,
} from "../src/surfaces/cli/format-output.mjs";
import { runAuthCommand } from "../src/surfaces/cli/auth-command.mjs";
import { runEndpointCommand } from "../src/surfaces/cli/endpoint-command.mjs";
import { runInviteCommand } from "../src/surfaces/cli/invite-command.mjs";
import { runDataCommand } from "../src/surfaces/cli/data-command.mjs";
import { runCatalogCommand } from "../src/surfaces/cli/catalog-command.mjs";
import { runProfileCommand } from "../src/surfaces/cli/profile-command.mjs";
import { runListenerProfileCommand, savedProfileActions } from "../src/surfaces/cli/listener-profile-command.mjs";
import { createWebResearch } from "../src/integrations/web/web-research.mjs";
import { runModelRolesCommand } from "../src/surfaces/cli/model-roles-command.mjs";
import { runWebCommand } from "../src/surfaces/cli/web-command.mjs";
import { openSpotifyConnection } from "../src/integrations/spotify/connection.mjs";
import { preferredIdleDevice, thisComputerName } from "../src/integrations/spotify/service.mjs";
import {
  openSpotifyResolutionCache,
} from "../src/integrations/spotify/resolution-cache.mjs";
import {
  readSpotifyConfiguration,
} from "../src/integrations/spotify/settings.mjs";
import { runSpotifyCommand } from "../src/surfaces/cli/spotify-command.mjs";
import { runListenBrainzCommand } from "../src/surfaces/cli/listenbrainz-command.mjs";
import { openListeningHistoryStore } from "../src/profile/listening-history-store.mjs";
import { createMusicAppListening, projectMusicAppPlays } from "../src/integrations/apple-music/music-app-listening.mjs";
import { musicHash, prepareMusicBundle } from "../src/profile/music-import-bundle.mjs";
import { commitSpotifyQuickImport, prepareHistoryImport, prepareSpotifyQuickImport } from "../src/profile/history-import.mjs";
import { persistAppleLibraryImport, refreshAppleLibraryImport } from "../src/profile/apple-library-import.mjs";
import { IMPORT_GUIDE_URLS } from "../src/surfaces/cli/import-guides.mjs";
import { readLastfmConfiguration, writeLastfmConfiguration } from "../src/integrations/lastfm/settings.mjs";
import { runMoondogTui } from "../src/surfaces/cli/tui.mjs";
import { createLyricService } from "../src/core/lyric-service.mjs";
import { startListeningUpkeep } from "../src/core/listening-upkeep.mjs";
import { createAppleMusicCatalog } from "../src/integrations/apple-music/catalog.mjs";
import { createTerminalPreviewPlayer } from "../src/integrations/apple-music/terminal-preview-player.mjs";
import { createNeteasePlayer } from "../src/integrations/netease/ncm-cli-player.mjs";
import { createAtmosphereStream, createLocalGenerator } from "../src/integrations/stable-audio/local-generator.mjs";
import { createStableAudioSetup } from "../src/integrations/stable-audio/setup.mjs";
import { createMusicAppPlayer } from "../src/integrations/apple-music/music-app.mjs";
import {
  createOpenMusicSimilarity,
  createWikidataArtistResolver,
} from "../src/integrations/open-music-similarity/artist-radio.mjs";
import { runMoondogDemo } from "../src/demo/moondog-demo.mjs";
import { writeFictionalSpotifyHistoryArchive } from "../src/demo/fictional-spotify-history.mjs";
import { writeTasteprintArtifact } from "../src/surfaces/html/tasteprint-artifact.mjs";
import {
  persistTasteFromSpotifyArchive,
  projectTasteFromSpotifyArchives,
  projectTasteFromSpotifyArchive,
  SPOTIFY_ARCHIVE_SET_MAXIMUM,
} from "../src/profile/spotify-archive-taste.mjs";
import { deriveArtistReleaseHintsFromSpotifyArchive } from "../src/profile/spotify-archive-catalog-hints.mjs";
import { createLanguageSelection, resolveListenerLocale, writeLanguagePreference } from "../src/i18n/preferences.mjs";
import { createModelSwitch } from "../src/runtime/pi/model-switch.mjs";
import { createPlaybackSelection, resolvePlaybackService, watchPlaybackPreference, writePlaybackPreference } from "../src/core/playback-preferences.mjs";
import { createFirstRun } from "../src/core/first-run.mjs";

const localCommands = new Set([
  "status",
  "sources",
  "profile",
  "taste",
  "memory",
  "tools",
  "doctor",
]);

function parseArguments(argv) {
  const values = [...argv];
  const jsonIndex = values.indexOf("--json");
  const json = jsonIndex !== -1;
  if (json) values.splice(jsonIndex, 1);
  const dryRunIndex = values.indexOf("--dry-run");
  const dryRun = dryRunIndex !== -1;
  if (dryRun) values.splice(dryRunIndex, 1);
  const offlineIndex = values.indexOf("--offline");
  const offline = offlineIndex !== -1;
  if (offline) values.splice(offlineIndex, 1);
  const htmlIndex = values.indexOf("--html");
  const html = htmlIndex !== -1;
  if (html) values.splice(htmlIndex, 1);
  const cardIndex = values.indexOf("--card");
  const card = cardIndex !== -1;
  if (card) values.splice(cardIndex, 1);
  const saveIndex = values.indexOf("--save");
  const save = saveIndex !== -1;
  if (save) values.splice(saveIndex, 1);
  const outputIndex = values.indexOf("--output");
  let output = null;
  if (outputIndex !== -1) {
    if (values.lastIndexOf("--output") !== outputIndex) {
      throw new Error("The --output option may be provided only once.");
    }
    output = values[outputIndex + 1];
    if (!output || output.startsWith("--")) {
      throw new Error("The --output option requires a file or directory path.");
    }
    values.splice(outputIndex, 2);
  }
  const fromArchives = [];
  let fromIndex = values.indexOf("--from");
  while (fromIndex !== -1) {
    const archivePath = values[fromIndex + 1];
    if (!archivePath || archivePath.startsWith("--")) {
      throw new Error("The --from option requires a Spotify history ZIP path.");
    }
    fromArchives.push(archivePath);
    values.splice(fromIndex, 2);
    fromIndex = values.indexOf("--from");
  }
  if (fromArchives.length > SPOTIFY_ARCHIVE_SET_MAXIMUM) {
    throw new Error(
      `The --from option may be provided at most ${SPOTIFY_ARCHIVE_SET_MAXIMUM} times.`,
    );
  }
  return {
    command: values[0],
    rest: values.slice(1),
    json,
    dryRun,
    offline,
    html,
    card,
    save,
    output,
    from: fromArchives[0] ?? null,
    fromArchives,
  };
}

// A playlist imported into the library adds its songs to the listener's taste evidence, as a kept playlist, the
// same way a public playlist imported from the Import guide does. Its source names where it came from.
const PLAYLIST_TASTE_SOURCES = { spotify: "spotify_playlist", apple_music: "apple_music_playlist", netease: "netease", qq_music: "qq_music" };
async function addPlaylistToTaste(found) {
  const provider = PLAYLIST_TASTE_SOURCES[found.provider];
  if (!provider) throw new Error("This playlist's service can't shape the profile.");
  const historyStore = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    const subjectId = historyStore.localSubjectId({ ...(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {}), create: true });
    const rows = found.tracks.map((track, index) => ({ id: track.id, title: track.title, artist: track.artist, ...(track.album ? { album: track.album } : {}),
      playlistId: found.id, playlistName: found.name, position: index + 1, member: "playlist-link.json", listenerMade: found.owned === true }));
    const bytes = Buffer.from(JSON.stringify({ provider, id: found.id, name: found.name, rows }));
    const prepared = prepareMusicBundle({ provider, subjectId, capturedAt: new Date().toISOString(), rows, digest: musicHash(bytes), size: bytes.length,
      members: ["playlist-link.json"], fileName: found.name,
      scopeNote: "A playlist the listener imported into their library. It shows what they keep, not what they played." });
    return historyStore.ingestImport(prepared.bundle);
  } finally {
    historyStore.close();
  }
}

async function optionalAppleMusicSubjectId() {
  const source = await readAppleMusicSourceStatus();
  if (source.state === "missing") return null;
  if (source.state === "invalid") {
    const error = new Error("The canonical Apple Music import source is invalid");
    error.code = "projection_source_invalid";
    throw error;
  }
  return resolveAppleMusicSubjectId();
}

function projectionErrorCode(error) {
  return typeof error?.code === "string" &&
    /^projection_[a-z0-9_]+$/u.test(error.code)
    ? error.code
    : null;
}

async function loadDomainServices() {
  const listeningHistoryStore = await openListeningHistoryStore();
  let domainServicesError = null;
  let subjectId = null;
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    subjectId = listeningHistoryStore.localSubjectId({
      ...(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {}),
    });
    if (appleSubjectId) {
      try {
        return {
          domainServices: await openAppleProjectionDomainServices({
            listeningHistoryStore,
            subjectId: appleSubjectId,
          }),
          domainServicesError: null,
        };
      } catch (error) {
        domainServicesError = projectionErrorCode(error);
        if (!domainServicesError) throw error;
      }
    } else {
      domainServicesError = "projection_subject_unavailable";
    }
  } catch (error) {
    domainServicesError = projectionErrorCode(error);
    if (!domainServicesError) {
      listeningHistoryStore.close();
      throw error;
    }
    subjectId ??= listeningHistoryStore.localSubjectId();
  }

  if (
    subjectId &&
    listeningHistoryStore.subjectDataStatus({ subjectId }).state === "ready"
  ) {
    return {
      domainServices: createListeningProfileDomainServices({
        listeningHistoryStore,
        subjectId,
      }),
      domainServicesError,
    };
  }
  listeningHistoryStore.close();
  return { domainServices: null, domainServicesError };
}

let spotifyResolutionCachePromise = null;

function spotifyResolutionCache() {
  spotifyResolutionCachePromise ??= openSpotifyResolutionCache().catch(
    () => null,
  );
  return spotifyResolutionCachePromise;
}

async function closeSpotifyResolutionCache() {
  if (!spotifyResolutionCachePromise) return;
  const cache = await spotifyResolutionCachePromise;
  cache?.close?.();
  spotifyResolutionCachePromise = null;
}

async function spotifyResolutionCacheIfConfigured() {
  return (await readSpotifyConfiguration(process.env))
    ? await spotifyResolutionCache()
    : null;
}

async function loadSpotifyConnection() {
  try {
    return await openSpotifyConnection({
      resolutionCache: await spotifyResolutionCacheIfConfigured(),
    });
  } catch (error) {
    const reason =
      typeof error?.code === "string" && /^spotify_[a-z0-9_]+$/u.test(error.code)
        ? error.code
        : "spotify_connection_failed";
    return {
      service: null,
      authentication: null,
      ready: () => false,
      publicStatus: () => ({
        provider: "spotify",
        state: "unavailable",
        reason,
        client_id_configured: false,
        external_effects: "disabled",
      }),
    };
  }
}

async function spotifyRecentSyncContext(args) {
  if (!new Set(["sync-recent", "sync-library", "import-history"]).has(args[0])) return {};
  const recentActivityStore = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    return {
      subjectId: recentActivityStore.localSubjectId({
        ...(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {}),
        create: true,
      }),
      recentActivityStore,
    };
  } catch (error) {
    recentActivityStore.close();
    throw error;
  }
}

// Reads the latest Spotify plays into a listener's existing history. It never starts one:
// a listener who has imported nothing yet still chooses when to begin.
async function syncRecentSpotifyListening({ signal } = {}) {
  const recentActivityStore = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    const subjectId = recentActivityStore.localSubjectId(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {});
    if (!subjectId) return null;
    return await runSpotifyCommand({
      args: ["sync-recent"], json: true, stdout: { write() {} }, signal, recentActivityStore, subjectId,
    });
  } finally {
    recentActivityStore.close();
  }
}

// Stores finished Music app plays in an existing history. Like Spotify's recent plays, they never
// start one: a listener who has imported nothing yet still chooses when to begin.
async function recordMusicAppPlays(plays) {
  const store = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    const subjectId = store.localSubjectId(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {});
    if (!subjectId) return null;
    return store.ingest(projectMusicAppPlays({ subjectId, plays }));
  } finally {
    store.close();
  }
}

async function runSpotifySurface(options) {
  const syncContext = await spotifyRecentSyncContext(options.args);
  try {
    return await runSpotifyCommand({
      ...options,
      ...syncContext,
    });
  } finally {
    syncContext.recentActivityStore?.close?.();
  }
}

async function runListenBrainzSurface(options) {
  if (options.args[0] !== "import-history") {
    return runListenBrainzCommand(options);
  }
  const historyStore = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    const subjectId = historyStore.localSubjectId({
      ...(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {}),
      create: true,
    });
    return await runListenBrainzCommand({
      ...options,
      historyStore,
      subjectId,
    });
  } finally {
    historyStore.close();
  }
}

async function prepareTuiHistoryImport(filePath, { recentPage, librarySnapshot, libraryUnavailable, provider, onProgress, signal } = {}) {
  const historyStore = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    const subjectId = historyStore.localSubjectId({
      ...(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {}),
      create: true,
    });
    const prepared = recentPage ? prepareSpotifyQuickImport({ page: recentPage, librarySnapshot, libraryUnavailable, subjectId }) : await prepareHistoryImport({
      filePath, subjectId, provider, capturedAt: new Date().toISOString(), onProgress, signal,
    });
    let closed = false;
    let committed = false;
    return {
      provider: prepared.provider,
      preview: prepared.preview,
      async commit() {
        if (closed || committed) throw new Error("That preview is gone. Open it again before importing.");
        const options = { args: ["import-history", filePath], stdout: { write() {} }, subjectId };
        // Commit the exact inspected bundle, even if the source file later changes.
        const receipt = prepared.provider === "spotify-quick"
          ? commitSpotifyQuickImport(historyStore, prepared)
          : prepared.provider === "apple-music-library"
          ? await persistAppleLibraryImport(prepared.bundle)
          : prepared.provider === "spotify"
          ? await runSpotifyCommand({
              ...options, recentActivityStore: historyStore,
              historyArchiveImporter: async () => prepared.bundle,
            })
          : prepared.provider === "listenbrainz" ? await runListenBrainzCommand({
              ...options, historyStore,
              historyFileImporter: async () => prepared.bundle,
            }) : { ...historyStore.ingestImport(prepared.bundle), provider: prepared.provider };
        committed = true;
        return receipt;
      },
      close() {
        if (closed) return;
        closed = true;
        historyStore.close();
      },
    };
  } catch (error) {
    historyStore.close();
    throw error;
  }
}

async function openImportHelp(destination) {
  const url = IMPORT_GUIDE_URLS[destination];
  if (!url) throw new Error("Unknown import guide.");
  await openInDefaultBrowser(url);
}

function tasteCoverage(profile) {
  return {
    effective_listening_events:
      profile.coverage?.effective_listening_events ?? null,
    listening_hours: profile.coverage?.listening_hours ?? null,
    distinct_tracks: profile.coverage?.listening_tracks ?? null,
  };
}

function tasteSourceLabel(source) {
  if (source?.data_scope === "combined_spotify_history") {
    return "combined Spotify history archives";
  }
  if (source?.data_scope === "lifetime_extended_streaming_history") {
    return "Spotify Extended Streaming History";
  }
  if (source?.data_scope === "past_year_account_data") {
    return "Spotify Account Data";
  }
  return "Spotify history";
}

async function emitTasteprintArtifact(
  profile,
  { output, json, generatedAt, source = null, format = "full" } = {},
) {
  const artifact = await writeTasteprintArtifact(profile, {
    outputPath: output ?? undefined,
    generatedAt,
    format,
  });
  const result = {
    ...artifact,
    coverage: tasteCoverage(profile),
    ...(source ? { source } : {}),
  };
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const lines = [
      format === "card"
        ? "Your recap card is ready."
        : "Your listening report is ready.",
      `Saved to ${artifact.path}`,
      `Read from ${(result.coverage.effective_listening_events ?? 0).toLocaleString("en-US")} plays, ${(result.coverage.listening_hours ?? 0).toLocaleString("en-US")} hours, ${(result.coverage.distinct_tracks ?? 0).toLocaleString("en-US")} tracks.`,
    ];
    if (source?.persistent_import === false) {
      lines.push(
        `From the ${tasteSourceLabel(source)} you chose. Nothing was saved to your profile.`,
      );
    } else if (source?.persistent_import === true) {
      lines.push(
        `The ${tasteSourceLabel(source)} is now saved in your profile.`,
      );
    }
    lines.push(
      "Open it in any browser. It works offline and loads nothing from the internet.",
    );
    if (format === "card") {
      lines.push(
        "Read it over before you share it. Everything on it is about you.",
      );
    }
    process.stdout.write(`${lines.join("\n")}\n`);
  }
  return result;
}

// While the terminal's stream runs, the Music app is read this often. Only a change from not playing
// to playing ends the stream, and only in a read that began after the stream last changed and past its
// start: the song the first track pauses keeps playing while that track is made.
const STREAM_MUSIC_APP_MS = 5_000;
function watchMusicAppForStream(stream, { musicApp, interval = STREAM_MUSIC_APP_MS }) {
  if (musicApp?.available !== true) return () => {};
  let timer = null;
  let reading = false;
  let playing = null;
  let phase = null;
  let changedAt = 0;
  const read = async () => {
    if (reading) return;
    reading = true;
    const began = Date.now();
    try {
      const now = await musicApp.nowPlaying().catch(() => null);
      const view = stream.view();
      if (!view || began <= changedAt) return;
      const playingNow = now?.state === "playing";
      if (playingNow && playing === false && view.phase !== "starting") stream.stop("other_music");
      playing = playingNow;
    } finally {
      reading = false;
    }
  };
  const unsubscribe = stream.subscribe(({ view }) => {
    changedAt = Date.now();
    // The first track just paused the Music app, so playing at a later read is news.
    if (phase === "starting" && view && view.phase !== "starting") playing = false;
    phase = view?.phase ?? null;
    if (view && !timer) {
      playing = null;
      timer = setInterval(() => void read(), interval);
      timer.unref?.();
    } else if (!view && timer) {
      clearInterval(timer);
      timer = null;
    }
  });
  return () => {
    unsubscribe();
    clearInterval(timer);
    timer = null;
  };
}

// Whether a /spotify command starts Spotify on this Mac: play on the device it resumes on (the active one,
// or with none active the one it would pick), or a move onto this Mac with --play or while Spotify plays (a
// move keeps playing what plays). A command its own checks refuse, or reads that fail, start nothing here.
async function spotifyStartsHere(application, args, { signal } = {}) {
  if (!application.spotifyReady?.()) return false;
  // A trailing --json changes only how the result is written.
  if (args.at(-1) === "--json") args = args.slice(0, -1);
  const play = args[0] === "play" && args.length <= 2;
  const transfer = args[0] === "transfer" && args.length >= 2 && args.length <= 3 && (args.length === 2 || args[2] === "--play");
  if (!play && !transfer) return false;
  const service = application.requireSpotifyService();
  const [listed, player] = await Promise.all([service.devices({ signal }).catch(() => null), service.currentPlayer({ signal }).catch(() => null)]);
  const devices = listed?.devices ?? [];
  if (transfer) {
    const device = devices.find((entry) => entry.id === args[1]);
    const playing = player?.state === "available" && player.is_playing === true;
    return Boolean(device) && application.spotifyOnThisMac(device) && (args[2] === "--play" || playing);
  }
  const active = player?.device?.is_active === true ? player.device : devices.find((device) => device.is_active === true);
  const device = active ?? preferredIdleDevice(devices, { thisComputer: await thisComputerName() });
  return Boolean(device) && application.spotifyOnThisMac(device);
}

async function main() {
  const updater = createApplicationUpdater();
  const argv = process.argv.slice(2);
  if (argv.length === 1 && ["--version", "-v"].includes(argv[0])) {
    process.stdout.write(`${await updater.version()}\n`);
    return;
  }
  const installUpdate = async (args) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once("SIGINT", abort);
    process.once("SIGTERM", abort);
    try {
      const result = await runUpdateCommand({ args, updater, signal: controller.signal,
        onProgress: text => process.stdout.write(`${sanitizeTerminalText(text)}\n`) });
      process.stdout.write(`${sanitizeTerminalText(result.text)}\n`);
      if (result.result?.state === "unavailable") process.exitCode = 1;
    } finally {
      process.removeListener("SIGINT", abort);
      process.removeListener("SIGTERM", abort);
    }
  };
  if (argv[0] === "update") { await installUpdate(argv.slice(1)); return; }
  const options = parseArguments(process.argv.slice(2));

  if (options.command === "help" || options.command === "--help" || options.command === "-h") {
    process.stdout.write(`${helpText()}\n`);
    return;
  }

  await updater.assertNotUpdating();

  if (options.command === "web") {
    if (options.dryRun || options.offline || options.html || options.card || options.save || options.from || options.output) {
      throw new Error("Usage: moondog web status|search|read [arguments] [--json].");
    }
    const webResearch = await createWebResearch();
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once("SIGINT", abort);
    process.once("SIGTERM", abort);
    try {
      process.stdout.write(`${await runWebCommand({ args: options.rest, webResearch, json: options.json, signal: controller.signal })}\n`);
    } finally {
      process.removeListener("SIGINT", abort);
      process.removeListener("SIGTERM", abort);
      webResearch.close();
    }
    return;
  }

  if (options.command === "demo-history") {
    if (
      options.rest.length > 0 ||
      options.dryRun ||
      options.offline ||
      options.html ||
      options.card ||
      options.save ||
      options.from ||
      !options.output
    ) {
      throw new Error(
        "Usage: moondog demo-history --output <absolute-file.zip> [--json].",
      );
    }
    const result = await writeFictionalSpotifyHistoryArchive({
      outputPath: options.output,
    });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        [
          "Made a fictional Spotify history ZIP.",
          `Archive: ${sanitizeTerminalText(result.archive_path)}`,
          `${result.record_count} plays across ${result.years.join(", ")}.`,
          `SHA-256: ${result.archive_sha256}`,
          "None of your own data was read, and nothing was saved or sent anywhere.",
          "Next: run moondog, type /import, and choose this ZIP under Spotify > Add past listening history.",
        ].join("\n") + "\n",
      );
    }
    return;
  }

  if (options.command === "catalog") {
    if (
      options.dryRun ||
      options.offline ||
      options.html ||
      options.card ||
      options.save ||
      options.output ||
      options.fromArchives.length > 1
    ) {
      throw new Error(
        "Usage: moondog catalog latest-single --artist <name> [--artist-page <Apple Music artist URL> | --known-release <title> | --from <spotify-history.zip>] [--json].",
      );
    }
    const catalog = createAppleMusicCatalog();
    const identityResolver = createWikidataArtistResolver();
    try {
      await runCatalogCommand({
        args: options.rest,
        json: options.json,
        archivePath: options.from ?? undefined,
        deriveArchiveHints: deriveArtistReleaseHintsFromSpotifyArchive,
        catalog,
        identityResolver,
      });
    } finally {
      catalog.close?.();
    }
    return;
  }

  if (options.command === "data") {
    if (
      options.dryRun ||
      options.offline ||
      options.html ||
      options.card ||
      options.save ||
      options.from
    ) {
      throw new Error(
        "Usage: moondog data <inspect|export|reset> --scope <listening|apple|profile>.",
      );
    }
    await runDataCommand({
      args: options.rest,
      json: options.json,
      outputPath: options.output,
    });
    return;
  }

  if (options.command === "profile" && options.rest.length > 0 && !savedProfileActions.has(options.rest[0])) {
    if (
      options.dryRun ||
      options.offline ||
      options.html ||
      options.card ||
      options.save ||
      options.output ||
      options.from
    ) {
      throw new Error(
        "Usage: moondog profile <corrections|correct|retract>.",
      );
    }
    await runProfileCommand({
      args: options.rest,
      json: options.json,
      resolvePreferredSubjectId: optionalAppleMusicSubjectId,
    });
    return;
  }

  if (options.offline && options.command !== "demo") {
    throw new Error("The --offline option is only valid for moondog demo.");
  }

  if (options.html && options.command !== "taste") {
    throw new Error("The --html option is only valid for moondog taste.");
  }

  if (options.card && options.command !== "taste") {
    throw new Error("The --card option is only valid for moondog taste.");
  }

  if (options.html && options.card) {
    throw new Error("Choose either --html or --card for moondog taste, not both.");
  }

  if (options.save && options.command !== "taste") {
    throw new Error("The --save option is only valid for moondog taste.");
  }

  if (options.from && options.command !== "taste") {
    throw new Error("The --from option is only valid for moondog taste.");
  }

  if (options.save && !options.from) {
    throw new Error("The --save option requires --from <spotify-history.zip>.");
  }

  if (options.save && options.fromArchives.length > 1) {
    throw new Error(
      "The two-archive --from path is an in-memory preview. Persist each ZIP with moondog spotify import-history, then run moondog taste --html.",
    );
  }

  if (
    options.output &&
    !(options.command === "taste" && (options.html || options.card))
  ) {
    throw new Error("The --output option requires moondog taste --html or --card.");
  }

  if (options.command === "taste" && options.rest.length > 0) {
    throw new Error(
      "Usage: moondog taste [--from <spotify-history.zip> [--from <spotify-history.zip>] [--save]] [--json] [(--html|--card) [--output <file.html>]].",
    );
  }

  if (options.command === "auth") {
    await runAuthCommand({
      args: options.rest,
      json: options.json,
    });
    return;
  }

  if (options.command === "endpoint") {
    await runEndpointCommand({ args: options.rest, json: options.json });
    return;
  }

  if (options.command === "invite") {
    await runInviteCommand({ args: options.rest, json: options.json });
    return;
  }

  if (options.command === "spotify") {
    await runSpotifySurface({
      args: options.rest,
      json: options.json,
      resolutionCache:
        options.rest[0] === "resolve"
          ? await spotifyResolutionCacheIfConfigured()
          : null,
    });
    return;
  }

  if (options.command === "listenbrainz") {
    if (
      options.dryRun ||
      options.offline ||
      options.html ||
      options.save ||
      options.output ||
      options.from
    ) {
      throw new Error(
        "Usage: moondog listenbrainz import-history <listen-history.json> [--json].",
      );
    }
    await runListenBrainzSurface({
      args: options.rest,
      json: options.json,
    });
    return;
  }

  if (options.command === "demo") {
    if (options.dryRun) {
      throw new Error("The --dry-run option is not valid for moondog demo.");
    }
    if (options.offline && options.rest.length > 0) {
      throw new Error("Usage: moondog demo --offline [--json].");
    }
    const prompt = options.rest.join(" ").trim() || undefined;
    const value = await runMoondogDemo({ prompt, offline: options.offline });
    process.stdout.write(
      `${options.json ? JSON.stringify(value, null, 2) : formatDemoResult(value)}\n`,
    );
    return;
  }

  if (options.command === "skills") {
    const [action, name, ...extra] = options.rest;
    if (!["list", "show", "archive", "restore"].includes(action) ||
        (action === "list" && (name !== undefined || options.dryRun || options.offline)) ||
        (action !== "list" && (typeof name !== "string" || name.length === 0 || extra.length > 0 ||
          options.dryRun || options.offline))) {
      throw new Error("Usage: moondog skills <list|show <name>|archive <name>|restore <name>> [--json].");
    }
    const memoryStore = await openLocalMemoryStore();
    try {
      let value;
      if (action === "list") {
        value = memoryStore.listLearnedSkills();
        process.stdout.write(`${options.json ? JSON.stringify(value, null, 2) : formatLearnedSkills(value)}\n`);
      } else if (action === "show") {
        value = memoryStore.readLearnedSkill(name, { includeArchived: true });
        process.stdout.write(`${options.json ? JSON.stringify(value, null, 2) : formatLearnedSkill(value)}\n`);
      } else if (action === "archive") {
        value = memoryStore.archiveLearnedSkill(name);
        process.stdout.write(`${options.json ? JSON.stringify(value, null, 2) : `Archived learned practice: ${value.name}.\n`}`);
      } else {
        value = memoryStore.restoreLearnedSkill(name);
        process.stdout.write(`${options.json ? JSON.stringify(value, null, 2) : `Restored learned practice: ${value.name}.\n`}`);
      }
    } finally {
      memoryStore.close();
    }
    return;
  }

  if (options.command === "memory" && options.rest[0] === "reflect") {
    if (options.rest.length !== 1) {
      throw new Error("Usage: moondog memory reflect [--dry-run] [--json].");
    }
    const memoryStore = await openLocalMemoryStore();
    const application = new MoondogApplication({ memoryStore });
    try {
      const value = await runMemoryReflection({
        application,
        dryRun: options.dryRun,
      });
      process.stdout.write(
        `${options.json ? JSON.stringify(value, null, 2) : formatMemoryReflection(value)}\n`,
      );
    } finally {
      application.close();
    }
    return;
  }

  if (options.dryRun) {
    throw new Error("The --dry-run option is only valid for memory reflect.");
  }

  if (options.command === "taste" && options.from) {
    const generatedAt = new Date().toISOString();
    let listeningHistoryStore;
    let preview;
    try {
      if (options.save) {
        listeningHistoryStore = await openListeningHistoryStore();
        const appleSubjectId = await optionalAppleMusicSubjectId();
        const subjectId = listeningHistoryStore.localSubjectId({
          ...(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {}),
          create: true,
        });
        preview = await persistTasteFromSpotifyArchive({
          archivePath: options.from,
          subjectId,
          store: listeningHistoryStore,
          capturedAt: generatedAt,
          maxItems: 10,
        });
      } else {
        preview = options.fromArchives.length === 1
          ? await projectTasteFromSpotifyArchive({
              archivePath: options.from,
              capturedAt: generatedAt,
              maxItems: 10,
            })
          : await projectTasteFromSpotifyArchives({
              archivePaths: options.fromArchives,
              capturedAt: generatedAt,
              maxItems: 10,
            });
      }
    } finally {
      listeningHistoryStore?.close?.();
    }
    const profile = {
      ...preview.profile,
      preview_source: preview.source,
    };
    if (options.html || options.card) {
      await emitTasteprintArtifact(profile, {
        output: options.output,
        json: options.json,
        generatedAt,
        source: preview.source,
        format: options.card ? "card" : "full",
      });
    } else {
      process.stdout.write(
        `${options.json ? JSON.stringify(profile, null, 2) : formatLocalResult("taste", profile)}\n`,
      );
    }
    return;
  }

  if (options.command === "profile" && savedProfileActions.has(options.rest[0])) {
    if (options.dryRun || options.offline || options.html || options.card || options.save || options.output || options.from) {
      throw new Error("Usage: moondog profile <build|saved|explain> [--json].");
    }
    const application = new MoondogApplication(await loadDomainServices());
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once("SIGINT", abort);
    try {
      // Saved reads only need the profile domain. The builder connects its own
      // model when new analysis is actually required.
      const stages = { synthesis: "Writing your profile", check: "Checking the draft",
        revision: "Revising after the check", complete: "Saving your profile" };
      let stage;
      await runListenerProfileCommand({ application, args: options.rest, json: options.json,
        signal: controller.signal, onProgress: options.json ? undefined : progress => {
          if (progress.model_retry) {
            process.stderr.write(`Retrying the model, ${progress.model_retry.attempt} of ${progress.model_retry.maxRetries}\n`);
          } else if (progress.phase !== stage) {
            stage = progress.phase;
            process.stderr.write(`${stages[stage] ?? "Building your profile"}\n`);
          }
        } });
    } finally {
      process.removeListener("SIGINT", abort);
      application.close();
    }
    return;
  }

  const domainState = await loadDomainServices();
  const memoryStore = await openLocalMemoryStore();
  // The listener's library: Saved, their playlists and folders, on one file the terminal and the window share.
  // A library that can't open leaves the rest of Moondog working, without it.
  const libraryStore = await openLibraryStore().catch(() => null);
  const spotifyConnection = await loadSpotifyConnection();
  const musicCatalog = createAppleMusicCatalog();
  const artistIdentityResolver = createWikidataArtistResolver();
  const musicSimilarity = createOpenMusicSimilarity({
    identityResolver: artistIdentityResolver,
  });
  const webResearch = await createWebResearch();
  // The desktop app (app/) stands in for the terminal: it registers its screen and
  // preview player here before the room starts. Without it, nothing changes.
  const host = globalThis[Symbol.for("moondog.host")] ?? null;
  // The listening room plays previews through the system's player when there is one.
  // One-shot commands get none: they would exit in the middle of the first song.
  // In the desktop app, the window's own player plays them instead.
  const previewPlayer = options.command ? null : host ? host.musicPreviewPlayer : await createTerminalPreviewPlayer();
  // What the listener plays in the Music app on this Mac, read but never opened. While the room is
  // open, what it plays goes into the listening history, as Spotify's recent plays do.
  let musicAppListening = null;
  const musicApp = createMusicAppPlayer({ onRead: (answer) => musicAppListening?.observe(answer) });
  // NetEase Cloud Music plays through ncm-cli in the terminal and the window alike. Its tools
  // appear once ncm-cli says it is signed in; only listeners who chose it wait for that check.
  const neteasePlayer = createNeteasePlayer();
  const playbackService = await resolvePlaybackService();
  if (playbackService === "netease") await neteasePlayer.check();
  let musicAppWrites = Promise.resolve();
  if (!options.command && musicApp.available) {
    musicAppListening = createMusicAppListening({
      read: () => musicApp.nowPlaying(),
      record: (play) => { musicAppWrites = musicAppWrites.then(() => recordMusicAppPlays([play])).catch(() => null); },
      // A listener who chose Apple Music has the room read the Music app from the start.
      allowed: playbackService === "apple_music",
    });
  }
  // Moondog makes music on this Mac with Stable Audio 3 once the listener turns it on, in a room
  // that can play what it makes: Moondog's own install, downloaded when they ask, or their folder.
  // The terminal and the window each keep one generator, so each makes one track at a time; a
  // choice saved on one side is checked again on the other.
  const localGenerator = previewPlayer ? createLocalGenerator({ keeps: (id) => libraryStore?.holdsMade(id) === true }) : null;
  const generationSetup = localGenerator ? createStableAudioSetup() : null;
  // A model set up or removed, here or on the other side, is checked again.
  const unwatchGenerationSetup = generationSetup?.subscribe(() => { void localGenerator.check().catch(() => {}); }) ?? (() => {});
  await localGenerator?.check();
  void localGenerator?.sweep().catch(() => {});
  const unwatchGeneration = localGenerator?.watch() ?? (() => {});
  // How each made track landed (played through, skipped, stopped) comes from this room's player.
  await localGenerator?.load();
  const unobservePlayer = localGenerator ? previewPlayer.subscribe?.((event) => localGenerator.observe(event)) : null;
  // Moondog's atmosphere stream: one per room, on its generator and its player, moved along by what the player reports.
  const atmosphereStream = localGenerator && typeof previewPlayer?.enqueueGenerated === "function"
    ? createAtmosphereStream({ generator: localGenerator, player: previewPlayer }) : null;
  // After the generator's own observer: the stream may stop the player while an event is still being
  // delivered, and the generator must record that event's outcome first.
  const unobserveStream = atmosphereStream ? previewPlayer.subscribe?.((event) => atmosphereStream.observe(event)) : null;
  // Music making turned off, here or on the other surface, ends the stream.
  const unwatchStreamGeneration = atmosphereStream ? localGenerator.subscribe((status) => { if (status.state !== "ready") atmosphereStream.stop("generation_off"); }) : null;
  // The window watches the Music app for its own stream; the terminal has no window, so while its
  // stream runs it reads the Music app itself, and music the listener starts there ends the stream.
  const unwatchStreamMusicApp = atmosphereStream && !host ? watchMusicAppForStream(atmosphereStream, { musicApp }) : null;
  const playbackSelection = createPlaybackSelection({ service: playbackService, save: writePlaybackPreference });
  // A reply language the listener asks for in words is saved like the picker's and reaches every surface.
  const languageSelection = createLanguageSelection({ save: (locale) => writeLanguagePreference(locale) });
  // The listener's model menu, shared by the window, the terminal and a model asked for in words.
  const modelSettings = createModelSettings({ environment: process.env });
  const modelSwitch = createModelSwitch({ list: () => modelSettings.list() });
  // The terminal and the window each run this core on one playback.json. A service chosen on the
  // other side reaches this side's picker and agents, and stops the Apple Music songs this side plays.
  // Moondog's stream is not a service: its made tracks play on.
  const unwatchPlayback = watchPlaybackPreference(playbackSelection, {
    onChange: (service) => { if (service !== "apple_music" && previewPlayer?.holdsCatalogSongs?.() !== false) previewPlayer?.stop?.(); },
  });
  // The main application and every conversation the window opens beside it are built from
  // this one list, so they cannot drift apart. Each passes in what may change after launch:
  // its domain services, the Spotify connection, the language and the music service.
  // Spotify's four-week top artists, as the listening upkeep last read them.
  const spotifyTopArtists = { read_at: null, artists: [] };
  const applicationOptions = ({ domainServices, domainServicesError, spotifyConnection, locale, playbackService }) => ({
    domainServices, domainServicesError, spotifyConnection, locale, playbackService, playbackSelection, languageSelection, modelSwitch,
    webResearch, memoryStore, musicCatalog, musicPreviewPlayer: previewPlayer, neteasePlayer, localGenerator, atmosphereStream, musicSimilarity, artistIdentityResolver,
    spotifyTopArtists, musicApp, libraryStore,
    // A playlist that shapes the taste reloads the profile services at once, so the evidence counts in this session.
    playlistTaste: async (found) => { const receipt = await addPlaylistToTaste(found); replaceDomainServices(await loadDomainServices()); return receipt; },
  });
  const application = new MoondogApplication(applicationOptions({
    ...domainState, spotifyConnection, locale: await resolveListenerLocale(), playbackService,
  }));
  // The conversations the window runs beside the main one, each with its own application and agent.
  const conversations = new Set();
  // An import replaces the domain services under the main application and every open
  // conversation. The old ones close last, once every fork over them has been replaced.
  const replaceDomainServices = (next) => {
    const previous = application.domainServices;
    application.domainServices = next.domainServices;
    application.domainServicesError = next.domainServicesError;
    for (const { application: conversation } of conversations) {
      const fork = conversation.domainServices;
      conversation.domainServices = next.domainServices?.fork?.() ?? null;
      conversation.domainServicesError = next.domainServicesError;
      fork?.close?.();
    }
    previous?.close?.();
  };

  let lyrics = null;
  let listeningUpkeep = null;
  let exitRequest;
  try {
    // The command keeps a local trace of the agent's tool calls in the state directory.
    const toolTrace = createToolTrace(process.env);
    const runtime = await createConfiguredRuntime(application, process.env, { toolTrace });
    const runtimeStatus = runtime.publicStatus();

    if (localCommands.has(options.command)) {
      if (options.command === "taste" && (options.html || options.card)) {
        const generatedAt = new Date().toISOString();
        const profile = await application.getProfileSummary({ maxItems: 10 });
        await emitTasteprintArtifact(profile, {
          output: options.output,
          json: options.json,
          generatedAt,
          format: options.card ? "card" : "full",
        });
        return;
      }
      const value = await application.runLocalCommand(
        options.command,
        runtimeStatus,
      );
      process.stdout.write(
        `${options.json ? JSON.stringify(value, null, 2) : formatLocalResult(options.command, value)}\n`,
      );
      // A failed required check makes the checkup fail, so scripts can rely on it.
      if (options.command === "doctor" && !value.ok) process.exitCode = 1;
      return;
    }

    if (options.command === "remember") {
      const text = options.rest.join(" ").trim();
      if (!text) throw new Error("Tell me what to remember, like moondog remember no live albums.");
      const value = application.rememberMemory({ text, kind: "fact" });
      process.stdout.write(
        `${options.json ? JSON.stringify(value, null, 2) : `Remembered ${value.memory_id}: ${value.text}`}\n`,
      );
      return;
    }

    if (options.command === "forget") {
      const memoryId = options.rest[0]?.trim();
      if (!memoryId || options.rest.length !== 1) {
        throw new Error("Usage: moondog forget <memory-id>.");
      }
      const value = application.forgetMemory(memoryId);
      process.stdout.write(
        `${options.json ? JSON.stringify(value, null, 2) : value.forgotten ? `Forgot ${memoryId}.` : `I don't have a memory called ${memoryId}.`}\n`,
      );
      return;
    }

    if (options.command === "ask") {
      const prompt = options.rest.join(" ").trim();
      if (!prompt) throw new Error("Ask me something, like moondog ask \"what should I play tonight?\"");
      if (runtimeStatus.state !== "configured") {
        if (runtimeStatus.reason === "provider_authentication_required") {
          throw new Error(
            `You're not signed in to ${runtimeStatus.provider} yet. Run moondog auth login ${runtimeStatus.provider} first.`,
          );
        }
        throw new Error(
          "No model is connected. Run moondog and use /model, or set MOONDOG_PROVIDER and MOONDOG_MODEL.",
        );
      }
      const result = await runtime.prompt(prompt);
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(`${sanitizeTerminalText(result.text)}\n`);
      }
      return;
    }

    if (options.command) {
      throw new Error(`Unknown command: ${options.command}`);
    }

    if (!host && (!process.stdin.isTTY || !process.stdout.isTTY)) {
      throw new Error(
        "The listening room needs an interactive terminal. For a quick check without one, try moondog status.",
      );
    }
    lyrics = await createLyricService().catch(() => null);
    musicAppListening?.watch();
    // Each step stands alone, so a Spotify outage does not hold back a due rebuild.
    listeningUpkeep = startListeningUpkeep({
      run: async ({ signal }) => {
        const spotify = application.spotifyReady() ? application.spotifyConnection : null;
        const granted = (scope) => spotify !== null && !spotify.missingScopes?.().includes(scope);
        if (granted("user-read-recently-played")) {
          const synced = await syncRecentSpotifyListening({ signal }).catch(() => null);
          // Open domain services read new plays as they land; only a first history needs opening.
          if (synced?.inserted_events > 0 && !application.domainServices) replaceDomainServices(await loadDomainServices());
        }
        if (granted("user-top-read")) {
          const top = await spotify.service.topItems({ type: "artists", timeRange: "short_term", limit: 10 }, { signal })
            .catch(() => null);
          if (top) {
            spotifyTopArtists.read_at = new Date().toISOString();
            spotifyTopArtists.artists = top.items.flatMap((artist) => typeof artist.name === "string" ? [artist.name.slice(0, 256)] : []);
          }
        }
        signal.throwIfAborted();
        // Completed conversations become durable memory a batch at a time, before the longer rebuild.
        await runMemoryReflectionIfDue({ application }).catch(() => null);
        signal.throwIfAborted();
        await application.refreshListenerProfile({ signal });
      },
    });
    // The window answers in several sessions at the same time: each busy session gets its own
    // application on the shared services, with its own fork of the domain services, and its own
    // agent. The terminal never opens one.
    const openConversation = async ({ sessionId = null, reason = "user_new" } = {}) => {
      // Two agents writing one session would mix their turns.
      const bound = [application, ...[...conversations].map((conversation) => conversation.application)];
      if (sessionId && bound.some((candidate) => candidate.memorySession?.session_id === sessionId)) {
        throw new Error("That conversation is already open.");
      }
      const conversationApplication = new MoondogApplication({
        ...applicationOptions({
          domainServices: application.domainServices?.fork?.() ?? null,
          domainServicesError: application.domainServicesError,
          spotifyConnection: application.spotifyConnection,
          locale: application.locale,
          playbackService: application.playbackService,
        }),
        ownsServices: false,
      });
      const conversation = {
        application: conversationApplication,
        runtime: null,
        close() {
          conversations.delete(conversation);
          conversationApplication.close();
        },
      };
      // It joins before its agent is built, so an import in the meantime reaches it too.
      conversations.add(conversation);
      try {
        // The agent reads the session's turns when it is built, so the session comes first.
        if (sessionId) conversationApplication.resumeSession(sessionId);
        else conversationApplication.startNewSession(reason);
        conversation.runtime = await createConfiguredRuntime(conversationApplication, process.env, { toolTrace });
        return conversation;
      } catch (error) {
        conversation.close();
        throw error;
      }
    };
    // The desktop app draws its own window on this same application and agent.
    exitRequest = await (host?.runRoom ?? runMoondogTui)({
      application,
      runtime,
      toolTrace,
      openConversation,
      terminal: host?.terminal,
      previewPlayer,
      lyrics,
      checkUpdates: options => updater.startupCheck(options),
      runUpdate: (args, options) => runUpdateCommand({ args, updater, deferInstall: true, ...options }),
      prepareImport: prepareTuiHistoryImport,
      prepareRecentImport: async ({ onProgress } = {}) => {
        const recentPage = await runSpotifySurface({ args: ["recent", "--limit", "50"], stdout: { write() {} } });
        let librarySnapshot = null;
        let libraryUnavailable = null;
        try {
          librarySnapshot = await runSpotifySurface({ args: ["library"], stdout: { write() {} }, onProgress });
        } catch (error) {
          // An older recent-plays-only sign-in can still import recent plays.
          if (error?.code !== "spotify_scope_insufficient") throw error;
          libraryUnavailable = "missing_permission";
        }
        return prepareTuiHistoryImport(undefined, { recentPage, librarySnapshot, libraryUnavailable });
      },
      openImportHelp,
      // Local generation: what the room shows and the switch the listener turns, in Settings or with /generation.
      generation: localGenerator && {
        status: () => localGenerator.status(),
        check: () => localGenerator.check(),
        save: (settings) => localGenerator.save(settings),
        // Uses an installed model of Moondog's own install.
        use: async (model) => (generationSetup?.status()?.models?.[model]?.state === "ready"
          ? localGenerator.save({ source: "managed", model }) : localGenerator.check()),
        subscribe: (listener) => localGenerator.subscribe(listener),
        // Download, cancel and remove, shared by the window and the terminal.
        setup: generationSetup,
      },
      // The room asks whether a Last.fm key is set, and saves one the listener pastes.
      lastfm: {
        status: async () => {
          const access = await readLastfmConfiguration().catch(() => undefined);
          return { configured: Boolean(access?.apiKey), source: access?.source ?? null };
        },
        save: async (apiKey) => ({ configured: true, source: (await writeLastfmConfiguration(apiKey)).source }),
      },
      saveLanguage: locale => writeLanguagePreference(locale),
      // The service picker and the agent use the same persisted selection, shared by every conversation.
      savePlaybackService: async (service) => {
        const result = await application.selectPlaybackService(service, { strict: false });
        if (result.refused) throw new Error(result.refused);
        return result.selected_service;
      },
      refreshImportedData: async (receipt) => {
        if (receipt?.provider === "apple-music-library") await refreshAppleLibraryImport();
        replaceDomainServices(await loadDomainServices());
      },
      // The window also rebuilds the agent of each conversation it opened. Only a new default is saved;
      // a model chosen for one conversation is built without touching settings.json.
      saveRuntimeSelection: (selection) => writePiRuntimeSelection(selection),
      rebuildRuntime: async (selection, target = application) => {
        // A key saved with /auth, or a Codex sign-in since, takes effect with the new runtime's tools.
        await webResearch.refresh();
        return createConfiguredRuntime(target, process.env, { selection, toolTrace });
      },
      // The desktop window lists models and signs in here, with no terminal.
      modelSettings,
      // A model chosen or a sign-in made on the other surface. Model variables fix the model at
      // launch, so a saved choice has nothing to change then; a role chosen elsewhere still does.
      watchModelSettings: (onChange) => {
        const fixed = process.env.MOONDOG_PROVIDER !== undefined || process.env.MOONDOG_MODEL !== undefined;
        return watchRuntimeSettings({ environment: process.env, onChange: (selection, changed) => {
          if (changed === "roles") return void webResearch.refresh().then(() => onChange(selection, changed), () => {});
          if (!fixed) onChange(selection, changed);
        } });
      },
      // The one-time music service and model setup, shared by the terminal and the window.
      firstRun: createFirstRun({ environment: process.env }),
      // A host with its own terminal streams takes the sign-in prompts. The
      // desktop window has none and uses modelSettings instead.
      runAuth: (provider, { chatgpt = false } = {}) =>
        runAuthCommand({
          args: ["login", provider, ...(chatgpt ? ["--chatgpt"] : [])],
          ...(host?.terminalStreams && {
            input: host.terminalStreams.input,
            output: host.terminalStreams.output,
            progressOutput: host.terminalStreams.output,
          }),
        }),
      // The terminal adds an endpoint on its own streams, as it signs in; a list or removal prints nothing.
      runEndpoint: (args, { quiet = false } = {}) =>
        runEndpointCommand({
          args,
          ...(quiet ? { output: { write() {} } } : {}),
          ...(host?.terminalStreams && {
            input: host.terminalStreams.input,
            ...(quiet ? {} : { output: host.terminalStreams.output }),
            progressOutput: host.terminalStreams.output,
          }),
        }),
      // The room says what came of an invite code in its own words, so the command prints nothing.
      runInvite: (args) => runInviteCommand({ args, output: { write() {} }, settings: modelSettings }),
      runWeb: (args, options) => runWebCommand({ args, webResearch, ...options }),
      runModelRoles: (args) => runModelRolesCommand({ args: args.map(String), modelSettings, webResearch }),
      runProfileAction: (args) => runProfileCommand({
        args,
        commandPrefix: "/profile",
        resolvePreferredSubjectId: optionalAppleMusicSubjectId,
        output: { write() {} },
      }),
      runProfile: async (args, controls = {}) => {
        const values = [...args];
        const json = values.at(-1) === "--json";
        if (json) values.pop();
        let output = "";
        const command = savedProfileActions.has(values[0]) ? runListenerProfileCommand : runProfileCommand;
        await command({
          application, ...controls,
          args: values,
          json,
          commandPrefix: "/profile",
          resolvePreferredSubjectId: optionalAppleMusicSubjectId,
          output: { write: (value) => { output += String(value); } },
        });
        return json ? `\`\`\`json\n${output.trim()}\n\`\`\`` : output.trim();
      },
      runSpotify: async (args, { signal, stderr } = {}) => {
        // /spotify play, and a move onto this Mac that plays there, start Spotify here: the other players go
        // quiet first. A command its own checks will refuse, or a move to another device, quiets nothing.
        if (await spotifyStartsHere(application, args, { signal })) await application.quietOtherPlayers("spotify", { signal });
        let output = "";
        const capture = {
          write(value) {
            output += String(value);
          },
        };
        await runSpotifySurface({
          args,
          signal,
          stdout: capture,
          stderr: stderr ?? (args[0] === "login" ? host?.terminalStreams?.output ?? process.stderr : capture),
          resolutionCache: await spotifyResolutionCacheIfConfigured(),
        });
        if (["import-history", "sync-recent"].includes(args[0])) {
          replaceDomainServices(await loadDomainServices());
        }
        const connection = await loadSpotifyConnection();
        application.setSpotifyConnection(connection);
        for (const conversation of conversations) conversation.application.setSpotifyConnection(connection);
        return output.trim();
      },
    });
  } finally {
    unwatchPlayback();
    unwatchGeneration();
    unwatchGenerationSetup();
    // A download or uv run this process owns would keep it alive after the room closes; it stops and
    // resumes next time. One owned by the other window or terminal runs on.
    await generationSetup?.close?.();
    // A made track still playing is stopped while the generator listens, so its outcome is kept.
    if (localGenerator) {
      previewPlayer?.stop?.();
      await localGenerator.flush?.();
    }
    unobservePlayer?.();
    unobserveStream?.();
    unwatchStreamGeneration?.();
    unwatchStreamMusicApp?.();
    atmosphereStream?.stop("closed");
    listeningUpkeep?.stop();
    musicAppListening?.stop();
    await musicAppWrites;
    lyrics?.close();
    // Conversations close first: their domain services are forks of the main application's.
    for (const conversation of conversations) conversation.close();
    application.close();
  }
  if (exitRequest?.update) {
    closeSpotifyResolutionCache();
    await installUpdate(["--channel", exitRequest.update.channel]);
  }
}

main()
  .catch((error) => {
    process.stderr.write(`moondog: ${sanitizeTerminalText(error.message)}\n`);
    process.exitCode = 1;
  })
  .finally(() => {
    closeSpotifyResolutionCache();
    // The desktop app closes when its room does.
    globalThis[Symbol.for("moondog.host")]?.closed?.();
  });
