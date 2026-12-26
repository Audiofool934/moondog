import { MoondogApplication } from "../core/moondog-application.mjs";
import { openLocalMemoryStore } from "../memory/local-memory-store.mjs";
import { openLibraryStore } from "../core/library-store.mjs";
import { openAppleProjectionDomainServices, resolveAppleMusicSubjectId } from "../core/apple-projection-domain-services.mjs";
import { readAppleMusicSourceStatus } from "../core/apple-library-source-status.mjs";
import { createListeningProfileDomainServices } from "../core/listening-profile-domain-services.mjs";
import { runMemoryReflectionIfDue } from "../memory/reflection-worker.mjs";
import { createConfiguredRuntime } from "./pi/configured-runtime.mjs";
import { createModelSettings } from "./pi/model-settings.mjs";
import { createToolTrace } from "./pi/tool-trace.mjs";
import { createWebResearch } from "../integrations/web/web-research.mjs";
import { openSpotifyConnection } from "../integrations/spotify/connection.mjs";
import { openSpotifyResolutionCache } from "../integrations/spotify/resolution-cache.mjs";
import { readSpotifyConfiguration } from "../integrations/spotify/settings.mjs";
import { openListeningHistoryStore } from "../profile/listening-history-store.mjs";
import { createMusicAppListening, projectMusicAppPlays } from "../integrations/apple-music/music-app-listening.mjs";
import { createLocalListening, projectLocalPlays } from "../integrations/local-music/local-listening.mjs";
import { musicHash, prepareMusicBundle } from "../profile/music-import-bundle.mjs";
import { createLocalMusic } from "../integrations/local-music/local-music.mjs";
import { createLyricService } from "../core/lyric-service.mjs";
import { startListeningUpkeep } from "../core/listening-upkeep.mjs";
import { createAppleMusicCatalog } from "../integrations/apple-music/catalog.mjs";
import { readCatalogPlaylist } from "../integrations/apple-music/catalog-playlist-reader.mjs";
import { createTerminalPreviewPlayer } from "../integrations/apple-music/terminal-preview-player.mjs";
import { createNeteasePlayer } from "../integrations/netease/ncm-cli-player.mjs";
import { createAtmosphereStream, createLocalGenerator } from "../integrations/stable-audio/local-generator.mjs";
import { createStableAudioSetup } from "../integrations/stable-audio/setup.mjs";
import { createMusicAppPlayer } from "../integrations/apple-music/music-app.mjs";
import { createOpenMusicSimilarity, createWikidataArtistResolver } from "../integrations/open-music-similarity/artist-radio.mjs";
import { createLanguageSelection, resolveListenerLocale, writeLanguagePreference } from "../i18n/preferences.mjs";
import { createModelSwitch } from "./pi/model-switch.mjs";
import { createPlaybackSelection, resolvePlaybackService, watchPlaybackPreference, writePlaybackPreference } from "../core/playback-preferences.mjs";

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

export async function optionalAppleMusicSubjectId() {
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

export async function loadDomainServices() {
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

export async function closeSpotifyResolutionCache() {
  if (!spotifyResolutionCachePromise) return;
  const cache = await spotifyResolutionCachePromise;
  cache?.close?.();
  spotifyResolutionCachePromise = null;
}

export async function spotifyResolutionCacheIfConfigured() {
  return (await readSpotifyConfiguration(process.env))
    ? await spotifyResolutionCache()
    : null;
}

export async function loadSpotifyConnection() {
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

// Stores finished plays of the Music app, or of the listener's own files, in an existing history. Like Spotify's recent plays, they never
// start one: a listener who has imported nothing yet still chooses when to begin.
async function recordRoomPlays(plays, project) {
  const store = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    const subjectId = store.localSubjectId(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {});
    if (!subjectId) return null;
    return store.ingest(project({ subjectId, plays }));
  } finally {
    store.close();
  }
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

/**
 * Builds everything one Moondog process shares between its conversations: the stores, the music services,
 * the players and the main application. A room also gets a player and reads the Music app; a one-shot
 * command does not. A memoryStore opened by the caller is used and closed with the rest. close() ends all of it, in the order the parts depend on each other.
 */
export async function createListenerServices({ room = false, host = null, syncRecentPlays = async () => null, memoryStore: ownedStore = null } = {}) {
  const domainState = await loadDomainServices();
  const memoryStore = ownedStore ?? await openLocalMemoryStore();
  // The listener's library: Saved, their playlists and folders, on one file the terminal and the window share.
  // A library that can't open leaves the rest of Moondog working, without it.
  const libraryStore = await openLibraryStore().catch(() => null);
  // The listener's own music files, whose songs go in that library. Without an index the rest works as before.
  const localMusic = libraryStore ? await createLocalMusic({ libraryStore }).catch(() => null) : null;
  const spotifyConnection = await loadSpotifyConnection();
  const musicCatalog = createAppleMusicCatalog();
  const artistIdentityResolver = createWikidataArtistResolver();
  const musicSimilarity = createOpenMusicSimilarity({
    identityResolver: artistIdentityResolver,
  });
  const webResearch = await createWebResearch();
  // The listening room plays previews through the system's player when there is one.
  // One-shot commands get none: they would exit in the middle of the first song.
  // In the desktop app, the window's own player plays them instead.
  const previewPlayer = !room ? null : host ? host.musicPreviewPlayer : await createTerminalPreviewPlayer();
  // What the listener plays in the Music app on this Mac, read but never opened. While the room is
  // open, what it plays goes into the listening history, as Spotify's recent plays do.
  let musicAppListening = null;
  const musicApp = createMusicAppPlayer({ onRead: (answer) => musicAppListening?.observe(answer) });
  // NetEase Cloud Music plays through ncm-cli in the terminal and the window alike. Its tools
  // appear once ncm-cli says it is signed in; only listeners who chose it wait for that check.
  const neteasePlayer = createNeteasePlayer();
  const playbackService = await resolvePlaybackService();
  if (playbackService === "netease") await neteasePlayer.check();
  let playWrites = Promise.resolve();
  const keepPlay = (project) => (play) => { playWrites = playWrites.then(() => recordRoomPlays([play], project)).catch(() => null); };
  const localListening = localMusic && previewPlayer
    ? createLocalListening({ player: previewPlayer, describe: localMusic.describe, record: keepPlay(projectLocalPlays) }) : null;
  if (room && musicApp.available) {
    musicAppListening = createMusicAppListening({
      read: () => musicApp.nowPlaying(),
      record: keepPlay(projectMusicAppPlays),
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
  // The main application and every conversation the window opens beside it are built from
  // this one list, so they cannot drift apart. Each passes in what may change after launch:
  // its domain services, the Spotify connection, the language and the music service.
  // Spotify's four-week top artists, as the listening upkeep last read them.
  const spotifyTopArtists = { read_at: null, artists: [] };
  const applicationOptions = ({ domainServices, domainServicesError, spotifyConnection, locale, playbackService }) => ({
    domainServices, domainServicesError, spotifyConnection, locale, playbackService, playbackSelection, languageSelection, modelSwitch,
    webResearch, memoryStore, musicCatalog, musicPreviewPlayer: previewPlayer, neteasePlayer, localGenerator, atmosphereStream, musicSimilarity, artistIdentityResolver,
    appleCatalogPlaylistReader: readCatalogPlaylist,
    spotifyTopArtists, musicApp, libraryStore, localMusic,
    // A playlist that shapes the taste reloads the profile services at once, so the evidence counts in this session.
    playlistTaste: async (found) => { const receipt = await addPlaylistToTaste(found); replaceDomainServices(await loadDomainServices()); return receipt; },
  });
  const application = new MoondogApplication(applicationOptions({
    ...domainState, spotifyConnection, locale: await resolveListenerLocale(), playbackService,
  }));
  // The terminal and the window share playback.json. Switching away in the other
  // client also stops this client's Apple lookups and songs. Made tracks keep playing.
  const unwatchPlayback = watchPlaybackPreference(playbackSelection, {
    onChange: (service) => {
      if (service === "apple_music") return;
      application.cancelPendingMusicPreviews();
      if (previewPlayer?.holdsCatalogSongs?.() !== false) previewPlayer?.stop?.();
    },
  });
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
  const setSpotifyConnection = (connection, options) => {
    application.setSpotifyConnection(connection, options);
    for (const conversation of conversations) conversation.application.setSpotifyConnection(connection, options);
  };
  // The command keeps a local trace of the agent's tool calls in the state directory.
  const toolTrace = createToolTrace(process.env);
  const createAgent = (target = application, { environment = null, ...options } = {}) =>
    createConfiguredRuntime(target, environment ? { ...process.env, ...environment } : process.env, { ...options, toolTrace });

  let lyrics = null;
  let listeningUpkeep = null;
  /** What only a room needs: lyrics, the Music app's plays, and the background upkeep. */
  async function startRoom() {
    lyrics = await createLyricService().catch(() => null);
    musicAppListening?.watch();
    localMusic?.watch();
    // Each step stands alone, so a Spotify outage does not hold back a due rebuild.
    listeningUpkeep = startListeningUpkeep({
      run: async ({ signal }) => {
        const spotify = application.spotifyReady() ? application.spotifyConnection : null;
        if (spotify && !spotify.missingScopes?.().includes("user-read-recently-played")) {
          const synced = await syncRecentPlays({ signal }).catch(() => null);
          // Open domain services read new plays as they land; only a first history needs opening.
          if (synced?.inserted_events > 0 && !application.domainServices) replaceDomainServices(await loadDomainServices());
        }
        await application.readListeningAhead({ signal }).catch(() => null);
        await application.refreshSpotifyTopArtists({ signal }).catch(() => null);
        signal.throwIfAborted();
        // Completed conversations become durable memory a batch at a time, before the longer rebuild.
        await runMemoryReflectionIfDue({ application }).catch(() => null);
        signal.throwIfAborted();
        await application.refreshListenerProfile({ signal });
      },
    });
    return { lyrics };
  }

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
      conversation.runtime = await createAgent(conversationApplication);
      return conversation;
    } catch (error) {
      conversation.close();
      throw error;
    }
  };

  async function close() {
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
    localListening?.stop();
    await playWrites;
    lyrics?.close();
    await localMusic?.close();
    // Conversations close first: their domain services are forks of the main application's.
    for (const conversation of conversations) conversation.close();
    application.close();
  }

  return { application, webResearch, previewPlayer, localGenerator, generationSetup, modelSettings, toolTrace,
    createAgent, openConversation, replaceDomainServices, setSpotifyConnection, startRoom, close };
}
