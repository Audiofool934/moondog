import { MoondogApplication } from "../core/moondog-application.mjs";
import { openLocalMemoryStore } from "../memory/local-memory-store.mjs";
import { followTimeZone } from "../core/host.mjs";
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
import { createSoundAnalysis } from "../integrations/sound-analysis/sound-analysis.mjs";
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
import { createProblemReport, problemsFile } from "./problem-report.mjs";
import { keepProblems } from "../core/recent-problems.mjs";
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
    listeningHistoryStore.subjectDataState({ subjectId }) === "ready"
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

// Stores finished plays of the Music app, or of the listener's own files. Like Spotify's recent plays, the Music app's
// never start a history: a listener who has imported nothing yet still chooses when to begin. Adding a folder of
// music and playing it here is such a choice, so starts is set for those, and the first real play begins one.
export async function recordRoomPlays(plays, project, { starts = false } = {}) {
  const store = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    const subjectId = store.localSubjectId({ ...(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {}), create: starts && plays.some((play) => !play.skipped) });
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
 * The player of one client, a window or a terminal, and the music Moondog makes for it. Each client keeps
 * one generator, so each makes one track at a time; a choice saved by one is checked again by the others.
 */
async function openPlaying({ host, previewPlayer, libraryStore, localPlays, generationSetup, musicApp }) {
  const localGenerator = previewPlayer ? createLocalGenerator({ keeps: (id) => libraryStore?.holdsMade(id) === true }) : null;
  // A model set up or removed, here or on the other side, is checked again.
  const unwatchGenerationSetup = localGenerator ? generationSetup?.subscribe(() => { void localGenerator.check().catch(() => {}); }) : null;
  await localGenerator?.check();
  void localGenerator?.sweep().catch(() => {});
  const unwatchGeneration = localGenerator?.watch();
  // How each made track landed (played through, skipped, stopped) comes from this client's player.
  await localGenerator?.load();
  const unobservePlayer = localGenerator ? previewPlayer.subscribe?.((event) => localGenerator.observe(event)) : null;
  // Moondog's atmosphere stream: one per client, on its generator and its player, moved along by what the player reports.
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
  // What this client's player plays of the listener's own files.
  const localListening = localPlays && previewPlayer ? createLocalListening({ player: previewPlayer, ...localPlays }) : null;
  return { previewPlayer, localGenerator, atmosphereStream,
    async close() {
      localListening?.stop();
      unwatchGeneration?.();
      unwatchGenerationSetup?.();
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
    } };
}

/**
 * Gives the main application and those on its forks the domain services an import made. The old ones close
 * once no taste build writes to them, in any window or terminal: a build goes on with what it began from, and
 * its reading then shows as older than the import. retired holds the ones still open, as functions that close them.
 */
export function swapDomainServices(applications, next, retired = new Set()) {
  const [main] = applications;
  const old = applications.map((each) => each.domainServices);
  const builds = applications.flatMap((each) => each.profileBuilds);
  for (const each of applications) {
    each.domainServices = each === main ? next.domainServices : next.domainServices?.fork?.() ?? null;
    each.domainServicesError = next.domainServicesError;
  }
  // The main one closes last, after every fork over it.
  const closeOld = () => {
    if (!retired.delete(closeOld)) return;
    for (const services of old.reverse()) services?.close?.();
  };
  retired.add(closeOld);
  if (builds.length) void Promise.allSettled(builds).then(closeOld);
  else closeOld();
}

/**
 * Builds everything one Moondog process shares between its conversations: the stores, the music services,
 * the players and the main application. A room also gets a player and reads the Music app; a one-shot
 * command does not. A server has no player of its own: it keeps what is shared, and openClient() adds each
 * window and terminal. A memoryStore opened by the caller is used and closed with the rest. close() ends all
 * of it, in the order the parts depend on each other.
 */
export async function createListenerServices({ room = false, server = false, host = null, syncRecentPlays = async () => null, memoryStore: ownedStore = null } = {}) {
  const domainState = await loadDomainServices();
  const memoryStore = ownedStore ?? await openLocalMemoryStore();
  // The listener's library: Saved, their playlists and folders, on one file the terminal and the window share.
  // A library that can't open leaves the rest of Moondog working, without it.
  const libraryStore = await openLibraryStore().catch(() => null);
  // The listener's own music files, whose songs go in that library. Without an index the rest works as before.
  const localMusic = libraryStore ? await createLocalMusic({ libraryStore }).catch(() => null) : null;
  // What those files sound like, once the listener turns that on: similar songs, and songs found by a description.
  const soundAnalysis = localMusic ? await createSoundAnalysis({ localMusic }).catch(() => null) : null;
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
  // A host may play on a service of its own, as the iPhone plays Apple Music whatever this Mac chose; it
  // then neither saves a choice nor follows one made elsewhere.
  const ownPlayback = typeof host?.playbackService === "string" ? host.playbackService : null;
  const playbackService = ownPlayback ?? await resolvePlaybackService();
  if (playbackService === "netease") await neteasePlayer.check();
  let closing = false;
  let playWrites = Promise.resolve();
  const keepPlay = (project, options) => (play) => {
    playWrites = playWrites.then(async () => {
      const kept = await recordRoomPlays([play], project, options);
      // Open domain services read new plays as they land; only a first history needs opening.
      if (kept?.inserted_events > 0 && !closing && main.application && !main.application.domainServices) replaceDomainServices(await loadDomainServices());
    }).catch(() => null);
  };
  const localPlays = localMusic ? { describe: localMusic.describe, record: keepPlay(projectLocalPlays, { starts: true }) } : null;
  if ((room || server) && musicApp.available) {
    musicAppListening = createMusicAppListening({
      read: () => musicApp.nowPlaying(),
      record: keepPlay(projectMusicAppPlays),
      // A listener who chose Apple Music has the room read the Music app from the start. A host that plays
      // elsewhere, as the iPhone does, says nothing of what this Mac may read.
      allowed: !ownPlayback && playbackService === "apple_music",
    });
  }
  // Moondog makes music on this Mac with Stable Audio 3 once the listener turns it on, in a room
  // that can play what it makes: Moondog's own install, downloaded when they ask, or their folder.
  const generationSetup = previewPlayer || server ? createStableAudioSetup() : null;
  const playing = await openPlaying({ host, previewPlayer, libraryStore, localPlays, generationSetup, musicApp });
  const playbackSelection = createPlaybackSelection({ service: playbackService, save: ownPlayback ? async () => {} : writePlaybackPreference });
  // A reply language the listener asks for in words is saved like the picker's and reaches every surface.
  const languageSelection = createLanguageSelection({ save: (locale) => writeLanguagePreference(locale) });
  // The listener's model menu, shared by the window, the terminal and a model asked for in words.
  const modelSettings = createModelSettings({ environment: process.env });
  const modelSwitch = createModelSwitch({ list: () => modelSettings.list() });
  // The main application's own parts. Each client a server opens has its own of these.
  const main = { application: null, memoryStore, webResearch, modelSettings, modelSwitch, playing, host, playbackSelection, environment: process.env };
  // The main application and every conversation the window opens beside it are built from
  // this one list, so they cannot drift apart. Each passes in what may change after launch:
  // its domain services, the Spotify connection, the language and the music service.
  // Spotify's four-week top artists, as the listening upkeep last read them.
  const spotifyTopArtists = { read_at: null, artists: [] };
  const applicationOptions = ({ domainServices, domainServicesError, spotifyConnection, locale, playbackService }, client = main) => ({
    domainServices, domainServicesError, spotifyConnection, locale, playbackService, playbackSelection: client.playbackSelection, languageSelection, modelSwitch: client.modelSwitch,
    webResearch: client.webResearch, memoryStore: client.memoryStore, musicCatalog, musicPreviewPlayer: client.playing.previewPlayer, neteasePlayer,
    localGenerator: client.playing.localGenerator, atmosphereStream: client.playing.atmosphereStream, musicSimilarity, artistIdentityResolver,
    appleCatalogPlaylistReader: readCatalogPlaylist,
    spotifyTopArtists, musicApp, libraryStore, localMusic, soundAnalysis, problemReport,
    // What the host says of itself to the agent, such as where its music plays.
    agentHostNotes: Array.isArray(client.host?.agentNotes) ? client.host.agentNotes : [],
    // A playlist that shapes the taste reloads the profile services at once, so the evidence counts in this session.
    playlistTaste: async (found) => { const receipt = await addPlaylistToTaste(found); replaceDomainServices(await loadDomainServices()); return receipt; },
  });
  const problemReport = createProblemReport({ server });
  const application = main.application = new MoondogApplication(applicationOptions({
    ...domainState, spotifyConnection, locale: await resolveListenerLocale(), playbackService,
  }));
  // Every application on a fork of the main one's services: a client's own, and those it runs beside it.
  const conversations = new Set();
  const clients = new Set();
  // The terminal and the window share playback.json. Switching away in the other
  // client also stops this client's Apple lookups and songs. Made tracks keep playing.
  const unwatchPlayback = ownPlayback ? () => {} : watchPlaybackPreference(playbackSelection, {
    onChange: (service) => {
      if (service === "apple_music") return;
      for (const client of [main, ...clients]) {
        // One that plays on a service of its own plays on.
        if (client.playbackSelection !== playbackSelection) continue;
        const { previewPlayer: player } = client.playing;
        client.application.cancelPendingMusicPreviews();
        if (player?.holdsCatalogSongs?.() !== false) player?.stop?.();
      }
    },
  });
  // Those an import replaced that a taste build still writes to.
  const retired = new Set();
  const replaceDomainServices = (next) => swapDomainServices([application, ...[...conversations].map((conversation) => conversation.application)], next, retired);
  const setSpotifyConnection = (connection, options) => {
    application.setSpotifyConnection(connection, options);
    for (const conversation of conversations) conversation.application.setSpotifyConnection(connection, options);
  };
  // The command keeps a local trace of the agent's tool calls in the state directory.
  const toolTrace = createToolTrace(process.env);
  const agentsOf = (client) => (target = client.application, { environment = null, ...options } = {}) =>
    createConfiguredRuntime(target, environment ? { ...client.environment, ...environment } : client.environment, { ...options, toolTrace });
  const createAgent = agentsOf(main);

  let lyrics = null;
  let unfollowTimeZone = null;
  let listeningUpkeep = null;
  /** What only a room needs: lyrics, the Music app's plays, and the background upkeep. */
  async function startRoom() {
    keepProblems(problemsFile(process.env));
    unfollowTimeZone = followTimeZone();
    lyrics = await createLyricService().catch(() => null);
    musicAppListening?.watch();
    localMusic?.watch();
    soundAnalysis?.watch();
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

  // Another application on the shared services, with its own fork of the domain services.
  const applicationFor = (client) => new MoondogApplication({
    ...applicationOptions({
      domainServices: application.domainServices?.fork?.() ?? null,
      domainServicesError: application.domainServicesError,
      spotifyConnection: application.spotifyConnection,
      locale: (client.application ?? application).locale,
      playbackService: client.playbackSelection.service,
    }, client),
    ownsServices: false,
  });
  // The window answers in several sessions at the same time: each busy session gets its own application
  // and its own agent. The terminal never opens one.
  const conversationsOf = (client) => async ({ sessionId = null, reason = "user_new" } = {}) => {
    // Two agents writing one session would mix their turns.
    const bound = [client.application, ...[...conversations].filter((conversation) => conversation.client === client).map((conversation) => conversation.application)];
    if (sessionId && bound.some((candidate) => candidate.memorySession?.session_id === sessionId)) {
      throw new Error("That conversation is already open.");
    }
    const conversationApplication = applicationFor(client);
    const conversation = {
      client,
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
      conversation.runtime = await agentsOf(client)(conversationApplication);
      return conversation;
    } catch (error) {
      conversation.close();
      throw error;
    }
  };
  const openConversation = conversationsOf(main);

  /**
   * Adds one window or terminal to a server. environment holds only what that client sent, such as its
   * language or a provider key: it stays in memory, and applies to nobody else. previewPlayer plays in
   * the client. host is what its player says of itself: one with a playbackService of its own neither follows
   * nor changes the listener's choice. close() ends its conversations and its player, and leaves the rest open.
   */
  async function openClient({ host = null, previewPlayer: player = null, environment = process.env }) {
    const settings = createModelSettings({ environment });
    const client = { application: null, environment, host, modelSettings: settings,
      playbackSelection: typeof host?.playbackService === "string" ? createPlaybackSelection({ service: host.playbackService, save: async () => {} }) : playbackSelection, modelSwitch: createModelSwitch({ list: () => settings.list() }),
      memoryStore: memoryStore.view(), webResearch: await createWebResearch({ environment }),
      playing: await openPlaying({ host, previewPlayer: player, libraryStore, localPlays, generationSetup, musicApp }) };
    client.application = applicationFor(client);
    client.application.locale = await resolveListenerLocale(environment);
    const own = { client, application: client.application, close() { conversations.delete(own); client.application.close(); } };
    conversations.add(own);
    clients.add(client);
    // The client's screen and player are gone. A reply still running goes on, and can start no music.
    let detached = null;
    const detach = () => detached ??= (async () => {
      clients.delete(client);
      for (const conversation of conversations) if (conversation.client === client) conversation.application.leavePlayer();
      await client.playing.close();
      player?.close?.();
    })();
    return { application: client.application, webResearch: client.webResearch, previewPlayer: player, localGenerator: client.playing.localGenerator,
      generationSetup, modelSettings: settings, toolTrace, environment, lyrics,
      createAgent: agentsOf(client), openConversation: conversationsOf(client), replaceDomainServices, setSpotifyConnection,
      detach,
      async close() {
        await detach();
        for (const conversation of [...conversations]) if (conversation.client === client) conversation.close();
        client.webResearch.close?.();
        client.memoryStore.close();
      } };
  }

  /** Whether a client plays music, builds the taste profile or sets up music making: what ending the server would cut off. */
  const busy = () => [...clients].some(({ playing: { previewPlayer: player } }) => player?.nowPlaying?.())
    || [...conversations].some(({ application: { buildingProfile } }) => buildingProfile) || generationSetup?.status().job?.running === true;

  async function close() {
    closing = true;
    unwatchPlayback();
    unfollowTimeZone?.();
    // A download or uv run this process owns would keep it alive after the room closes; it stops and
    // resumes next time. One owned by the other window or terminal runs on.
    await generationSetup?.close?.();
    await playing.close();
    listeningUpkeep?.stop();
    musicAppListening?.stop();
    await playWrites;
    lyrics?.close();
    await soundAnalysis?.close();
    await localMusic?.close();
    // Conversations close first: their domain services are forks of the main application's.
    for (const conversation of conversations) conversation.close();
    application.close();
    for (const closeOld of retired) closeOld();
  }

  return { application, webResearch, previewPlayer, localGenerator: playing.localGenerator, generationSetup, modelSettings, toolTrace, memoryStore,
    environment: process.env, createAgent, openConversation, openClient, replaceDomainServices, setSpotifyConnection, startRoom, busy, close };
}
