import { N_ } from "../i18n/index.mjs";

// Tool labels are marked English; screens translate them when shown.
const catalog = [
  {
    id: "playback.service", version: "1", state: "enabled", effect: "write_local",
    description: "Inspect or change the current music service through the same saved selection as the host's service picker.",
    agent_tool: { name: "moondog_playback_service", label: N_("Choose a music service") },
  },
  {
    id: "settings", version: "1", state: "enabled", effect: "write_local",
    description: "Read Moondog's own setup (model, music service, reply language) and change the settings the listener may change by asking.",
    agent_tool: { name: "moondog_settings", label: N_("Read or change Moondog's settings") },
  },
  {
    id: "spotify.discovery.search", version: "1", state: "enabled", effect: "read_external", requires_spotify: true,
    description: "Verify open-world music hypotheses with bounded Spotify queries, retaining a shared candidate pool.",
    agent_tool: { name: "moondog_spotify_discover", label: N_("Discover verified Spotify tracks") },
  },
  {
    id: "spotify.queue.batch", version: "1", state: "enabled", effect: "write_external", requires_spotify: true,
    description: "Queue up to twelve verified tracks for an explicit listener request with Avoid, deduplication and partial receipts.",
    agent_tool: { name: "moondog_spotify_queue_batch", label: N_("Queue the verified selection") },
  },
  {
    id: "web.search", version: "1", state: "enabled", effect: "read_external",
    description: "Search public music reviews, news, interviews and event information through {provider}.",
    requires_web: "search",
    agent_tool: { name: "moondog_web_search", label: N_("Search the public web") },
  },
  {
    id: "web.read", version: "1", state: "enabled", effect: "read_external",
    description: "Read a public web page with dated source attribution through {provider}.",
    requires_web: "read",
    agent_tool: { name: "moondog_web_read", label: N_("Read a public web page") },
  },
  {
    id: "source.apple_music.status",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Inspect Apple Music readiness or read saved import receipts.",
    agent_tool: {
      name: "moondog_source_status",
      label: N_("Check your music sources"),
    },
  },
  {
    id: "profile.status",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Inspect evidence-backed profile readiness.",
    agent_tool: {
      name: "moondog_profile_status",
      label: N_("Check your profile"),
    },
  },
  {
    id: "memory.status",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Inspect conversation and long-term memory readiness.",
    agent_tool: {
      name: "moondog_memory_status",
      label: N_("Check what I remember"),
    },
  },
  {
    id: "skill.read",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Read one local learned practice by name when its index description matches the current request.",
    agent_tool: {
      name: "moondog_skill",
      label: N_("Read a learned practice"),
    },
  },
  {
    id: "capability.status",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Inspect the Moondog capability registry.",
    agent_tool: {
      name: "moondog_capability_status",
      label: N_("Check what I can do"),
    },
  },
  {
    id: "runtime.status",
    version: "1",
    state: "enabled",
    effect: "read_runtime",
    description: "Inspect the configured model runtime.",
    agent_tool: {
      name: "moondog_runtime_status",
      label: N_("Check the model connection"),
    },
  },
  {
    id: "library.search",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Search a bounded view of the private normalized music library.",
    requires_domain_services: true,
    agent_tool: {
      name: "moondog_library_search",
      label: N_("Search your music library"),
    },
  },
  {
    id: "profile.summary",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Read a compact evidence-backed personal music profile.",
    requires_profile_services: true,
    agent_tool: {
      name: "moondog_profile_summary",
      label: N_("Read your music profile"),
    },
  },
  {
    id: "profile.saved", version: "1", state: "enabled", effect: "read_local",
    description: "Read a durable listener-profile revision and trace a finding to its frozen evidence.",
    requires_profile_build: true,
    agent_tool: { name: "moondog_profile_saved", label: N_("Read your saved listening profile") },
  },
  {
    id: "profile.build", version: "1", state: "enabled", effect: "write_local",
    description: "Build or resume a grounded local listener-profile revision with the configured model.",
    requires_profile_build: true,
    agent_tool: { name: "moondog_profile_build", label: N_("Build your saved listening profile") },
  },
  {
    id: "profile.explore", version: "1", state: "enabled", effect: "read_local",
    description: "Analyze all retained profile evidence with coverage, full-library facets, search, and pagination.",
    requires_profile_exploration: true,
    agent_tool: { name: "moondog_profile_explore", label: N_("Explore your complete music profile") },
  },
  {
    id: "profile.rediscovery",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description:
      "Create a prompt-local playlist candidate set from meaningful older listening that has gone quiet.",
    requires_rediscovery_services: true,
    agent_tool: {
      name: "moondog_rediscovery_candidates",
      label: N_("Find music worth another listen"),
    },
  },
  {
    id: "profile.historical_returns",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description:
      "Create a prompt-local playlist candidate set from tracks that reappeared after long gaps in retained listening history.",
    requires_historical_return_services: true,
    agent_tool: {
      name: "moondog_historical_return_candidates",
      label: N_("Find music that came back"),
    },
  },
  {
    id: "profile.time_capsule",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description:
      "Create a prompt-local chronological candidate set from representative listening years.",
    requires_time_capsule_services: true,
    agent_tool: {
      name: "moondog_time_capsule_candidates",
      label: N_("Travel through your years"),
    },
  },
  {
    id: "profile.back_to_back",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description:
      "Create a prompt-local playlist candidate set from bounded adjacent same-track sequences in retained Spotify Extended History.",
    requires_back_to_back_services: true,
    agent_tool: {
      name: "moondog_back_to_back_candidates",
      label: N_("Find music played back to back"),
    },
  },
  {
    id: "profile.explain",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Explain one bounded profile evidence record.",
    requires_profile_services: true,
    agent_tool: {
      name: "moondog_profile_explain",
      label: N_("Look at why it's in your profile"),
    },
  },
  {
    id: "playlist.plan",
    version: "1",
    state: "enabled",
    effect: "derive_local",
    description: "Validate and derive an inspectable in-memory playlist plan.",
    requires_playlist_services: true,
    agent_tool: {
      name: "moondog_playlist_plan",
      label: N_("Build a playlist plan"),
    },
  },
  {
    id: "music.catalog.artist_releases",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description:
      "Find dated artist releases in a bounded external music catalog.",
    requires_music_catalog: true,
    agent_tool: {
      name: "moondog_music_artist_releases",
      label: N_("Find current artist releases"),
    },
  },
  {
    id: "music.catalog.track_search",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description:
      "Search bounded external catalog candidates and register them for prompt-local planning.",
    requires_music_discovery: true,
    agent_tool: {
      name: "moondog_music_catalog_search",
      label: N_("Search outside your library"),
    },
  },
  {
    id: "music.preview.play",
    version: "1",
    state: "enabled",
    effect: "play_preview",
    description:
      "Play or append named Apple Music songs or an album in the host's player.",
    requires_music_preview: true,
    agent_tool: {
      name: "moondog_music_preview",
      label: N_("Play previews"),
    },
  },
  // NetEase Cloud Music through ncm-cli. The application offers these only while NetEase is the
  // chosen service and ncm-cli is signed in.
  {
    id: "netease.search",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description: "Search NetEase Music for songs, with whether each one can be played.",
    agent_tool: { name: "moondog_netease_search", label: N_("Search NetEase Music") },
  },
  {
    id: "netease.play",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description: "Play or queue songs on NetEase Music through ncm-cli.",
    agent_tool: { name: "moondog_netease_play", label: N_("Play on NetEase Music") },
  },
  {
    id: "netease.control",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description: "Pause, resume, skip, go back, move in the song or stop NetEase Music.",
    agent_tool: { name: "moondog_netease_control", label: N_("Control NetEase Music") },
  },
  {
    id: "netease.now_playing",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description: "Read what NetEase Music is playing and what is queued after it.",
    agent_tool: { name: "moondog_netease_now_playing", label: N_("See what is playing") },
  },
  {
    id: "listening.now",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description: "Read what the listener plays right now in the Music app, on Spotify's active device or on NetEase, and the playlist it plays from.",
    agent_tool: { name: "moondog_listening_now", label: N_("See what you're listening to") },
  },
  {
    id: "player.control", version: "1", state: "enabled", effect: "write_local",
    description: "Control the listening room's own player and read its resulting state.",
    agent_tool: { name: "moondog_player_control", label: N_("Control playback") },
  },
  {
    id: "music_app.control",
    version: "1",
    state: "enabled",
    effect: "write_local",
    description: "Pause, resume, skip or go back in the Music app on this Mac, which the listener plays themselves.",
    agent_tool: { name: "moondog_music_app_control", label: N_("Control the Music app") },
  },
  {
    id: "music.discovery.artist_similarity",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description:
      "Find bounded external candidates through open listening-derived artist similarity.",
    requires_music_similarity: true,
    agent_tool: {
      name: "moondog_music_artist_similarity",
      label: N_("Find music nearby"),
    },
  },
  {
    id: "listening.moment", version: "1", state: "enabled", effect: "write_local",
    description: "Keep the listener's current situation and temporary directions in this conversation.",
    agent_tool: { name: "moondog_listening_moment", label: N_("Update this listening session") },
  },
  {
    id: "memory.inspect",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Inspect short-term episodes and explicit long-term memory claims.",
    requires_memory: true,
    agent_tool: {
      name: "moondog_memory_recall",
      label: N_("Remember what you've told me"),
    },
  },
  {
    id: "memory.remember",
    version: "1",
    state: "enabled",
    effect: "write_local",
    description:
      "Persist a durable general fact, relationship preference, constraint, or goal explicitly stated by the user.",
    requires_memory: true,
    agent_tool: {
      name: "moondog_memory_remember",
      label: N_("Remember something you said"),
    },
  },
  {
    id: "memory.forget",
    version: "1",
    state: "enabled",
    effect: "write_local",
    description: "Forget one explicit long-term memory when the user directly requests it.",
    requires_memory: true,
    agent_tool: {
      name: "moondog_memory_forget",
      label: N_("Forget something"),
    },
  },
  {
    id: "taste.choice", version: "1", state: "enabled", effect: "write_local",
    description: "Save a lasting Like or Avoid for an artist or song, or undo one, when the listener states it in their own words.",
    requires_taste_choices: true,
    agent_tool: { name: "moondog_taste_choice", label: N_("Save your choice") },
  },
  {
    id: "spotify.history.import",
    version: "1",
    state: "enabled",
    effect: "write_local",
    description:
      "Import Spotify Account Data or Extended Streaming History into private local music records.",
  },
  {
    id: "spotify.player.status",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description: "Inspect bounded Spotify playback metadata, device capabilities, and state.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_player_status",
      label: N_("Check what Spotify is playing"),
    },
  },
  {
    id: "spotify.player.now_playing",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description:
      "Read full Spotify now-playing metadata: track, artists, album, progress, and device.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_now_playing",
      label: N_("See what's playing in detail"),
    },
  },
  {
    id: "spotify.player.control",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description: "Control the active Spotify player after a direct user request.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_player_control",
      label: N_("Control Spotify playback"),
    },
  },
  {
    id: "spotify.queue.add",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description:
      "Add one resolved track, one explicit Spotify URI, or the pending plan to the playback queue.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_queue_add",
      label: N_("Add to Spotify queue"),
    },
  },
  {
    id: "spotify.queue.similar",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description: "Queue a bounded artist-similarity selection from current Spotify playback, with filtering and partial receipts.",
    requires_spotify: true,
    requires_music_similarity: true,
    agent_tool: { name: "moondog_spotify_queue_similar", label: N_("Queue more like this on Spotify") },
  },
  {
    id: "spotify.queue.status",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description:
      "Inspect the current Spotify playback queue with track metadata.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_queue_status",
      label: N_("See what's queued on Spotify"),
    },
  },
  {
    id: "spotify.device.list",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description:
      "List visible Spotify Connect devices by name and type, without device identifiers.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_devices",
      label: N_("See your Spotify devices"),
    },
  },
  {
    id: "spotify.device.transfer",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description:
      "Transfer Spotify playback to a device the user named, or to a device ID the user pasted.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_device_transfer",
      label: N_("Move Spotify playback"),
    },
  },
  {
    id: "spotify.catalog.resolve",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description:
      "Resolve trusted library, history, and external catalog tracks to Spotify catalog identities by title, artist, and release.",
    requires_spotify: true,
    requires_playlist_services: true,
    agent_tool: {
      name: "moondog_spotify_resolve_tracks",
      label: N_("Find your songs on Spotify"),
    },
  },
  {
    id: "spotify.top",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description: "Read bounded Spotify top artists or tracks as transient calculated-affinity evidence.",
    requires_spotify: true,
    agent_tool: { name: "moondog_spotify_top", label: N_("Your Spotify top artists and tracks") },
  },
  {
    id: "spotify.library.browse", version: "1", state: "enabled", effect: "read_external", requires_spotify: true,
    description: "Browse bounded pages of saved Spotify tracks, albums, and shows.",
    agent_tool: { name: "moondog_spotify_library_browse", label: N_("Browse your Spotify library") },
  },
  {
    id: "spotify.history.recent", version: "1", state: "enabled", effect: "read_external", requires_spotify: true,
    description: "Read a bounded page of recent Spotify listening with timestamps and cursors.",
    agent_tool: { name: "moondog_spotify_history_recent", label: N_("Read recent Spotify listening") },
  },
  {
    id: "spotify.catalog.items", version: "1", state: "enabled", effect: "read_external", requires_spotify: true,
    description: "Read bounded album tracks or podcast episodes from a selected host reference.",
    agent_tool: { name: "moondog_spotify_catalog_items", label: N_("Browse album tracks or podcast episodes") },
  },
  {
    id: "spotify.library.remove", version: "1", state: "enabled", effect: "write_external", requires_spotify: true,
    description: "Confirm removal of one selected saved track, album, episode, show, or owned private playlist.",
    agent_tool: { name: "moondog_spotify_library_remove", label: N_("Remove a saved Spotify item") },
  },
  {
    id: "spotify.search",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description:
      "Search the Spotify catalog for tracks by free text, with bounded results.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_search",
      label: N_("Search Spotify"),
    },
  },
  {
    id: "spotify.library.check",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description: "Check whether resolved tracks are already saved in the Spotify library.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_library_check",
      label: N_("Check Spotify saved tracks"),
    },
  },
  {
    id: "spotify.library.save",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description: "Save explicitly requested resolved tracks to the Spotify library.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_library_save",
      label: N_("Save tracks to Spotify library"),
    },
  },
  {
    id: "spotify.playlist.read",
    version: "1",
    state: "enabled",
    effect: "read_external",
    description:
      "List and inspect owned private Spotify playlists through prompt-local opaque references.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_playlist_read",
      label: N_("Look at your Spotify playlists"),
    },
  },
  {
    id: "spotify.playlist.edit.quick",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description: "Apply one exact user-authorized rename or unambiguous single-track removal to an inspected owned private playlist.",
    requires_spotify: true,
    agent_tool: { name: "moondog_spotify_playlist_edit_quick", label: N_("Make an exact playlist edit") },
  },
  {
    id: "spotify.playlist.remove", version: "1", state: "enabled", effect: "write_external", requires_spotify: true,
    description: "Confirm and remove an owned private playlist from the current user's library without claiming global deletion.",
    agent_tool: { name: "moondog_spotify_playlist_remove", label: N_("Remove a playlist from your library") },
  },
  {
    id: "spotify.playlist.edit.preview",
    version: "1",
    state: "enabled",
    effect: "derive_local",
    description:
      "Preview an exact existing-playlist rewrite without changing Spotify.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_playlist_edit_preview",
      label: N_("Preview a playlist change"),
    },
  },
  {
    id: "spotify.playlist.edit.apply",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description:
      "Apply the exact host-retained Spotify playlist edit after later explicit confirmation.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_spotify_playlist_edit_apply",
      label: N_("Change a Spotify playlist"),
    },
  },
  {
    id: "collection.list",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Find playlists in the listener's own library on this Mac, by name, with what each holds.",
    agent_tool: {
      name: "moondog_collection_list",
      label: N_("Look in the library"),
    },
  },
  {
    id: "collection.sound",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Find the listener's own music files by how they sound: ones that fit a description, or ones like another song.",
    requires_sound_search: true,
    agent_tool: {
      name: "moondog_collection_sound",
      label: N_("Listen for a sound"),
    },
  },
  {
    id: "collection.show",
    version: "1",
    state: "enabled",
    effect: "read_local",
    description: "Show an ordered selection of albums in the listener's Library.",
    agent_tool: {
      name: "moondog_show_records",
      label: N_("Show records on the wall"),
    },
  },
  {
    id: "collection.save",
    version: "1",
    state: "enabled",
    effect: "write_local",
    description: "Keep songs or tracks Moondog made in the listener's library on this Mac: in Saved, in one of their playlists, or in a new playlist.",
    agent_tool: {
      name: "moondog_collection_save",
      label: N_("Save to the library"),
    },
  },
  {
    id: "collection.edit",
    version: "1",
    state: "enabled",
    effect: "write_local",
    description: "Rename one of the listener's playlists on this Mac, take songs out of it, or move songs within it, when they ask.",
    agent_tool: {
      name: "moondog_collection_edit",
      label: N_("Change a playlist"),
    },
  },
  {
    id: "collection.import",
    version: "1",
    state: "enabled",
    effect: "write_local",
    description: "Import a playlist link from Spotify, Apple Music, NetEase Music or QQ Music into the listener's library on this Mac.",
    agent_tool: {
      name: "moondog_collection_import",
      label: N_("Import a playlist"),
    },
  },
  {
    id: "collection.play",
    version: "1",
    state: "enabled",
    effect: "play_library",
    description: "Play a playlist from the listener's library on the music service they chose.",
    agent_tool: {
      name: "moondog_collection_play",
      label: N_("Play from the library"),
    },
  },
  {
    id: "collection.plan_save",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description: "Keep the exact validated playlist plan as a playlist in the listener's library, and send it to Spotify as that playlist's copy when the listener names Spotify.",
    requires_playlist_services: true,
    agent_tool: {
      name: "moondog_playlist_save",
      label: N_("Save the playlist"),
    },
  },
  {
    id: "collection.export",
    version: "1",
    state: "enabled",
    effect: "write_external",
    description: "Export a playlist from the listener's library to Spotify as a playlist there, or bring the copy an earlier export made up to date.",
    requires_spotify: true,
    agent_tool: {
      name: "moondog_collection_export",
      label: N_("Export a playlist"),
    },
  },
  {
    id: "music.generate.local",
    version: "1",
    state: "enabled",
    effect: "generate_local",
    description:
      "Make an instrumental track on this computer with the listener's own Stable Audio 3 install, shaped by their taste, and play it in Moondog's player. Stable Audio 3 runs offline; the track stays on this computer.",
    requires_local_generation: true,
    agent_tool: {
      name: "moondog_make_track",
      label: N_("Make a track"),
    },
  },
  {
    id: "music.generate.score",
    version: "1",
    state: "enabled",
    effect: "generate_local",
    description:
      "Write an instrumental track as a score and play it in Moondog's player. Moondog writes the chords, the beat and the lines; a renderer in Moondog plays them on this machine's processor, with no model to download. It is how Moondog makes music where Stable Audio 3 is not set up or cannot run.",
    requires_score_generation: true,
    agent_tool: {
      name: "moondog_write_track",
      label: N_("Write a track"),
    },
  },
  {
    id: "music.generate.replay",
    version: "1",
    state: "enabled",
    effect: "generate_local",
    description: "Play again a track Moondog made on this computer, from its own folder.",
    requires_made_tracks: true,
    agent_tool: {
      name: "moondog_play_made_track",
      label: N_("Play a track Moondog made"),
    },
  },
  {
    id: "music.generate.stream",
    version: "1",
    state: "enabled",
    effect: "generate_local",
    description: "Keep making instrumental tracks on this computer from the listener's taste, one after another, until they stop it or the time runs out.",
    requires_local_generation: true,
    agent_tool: {
      name: "moondog_start_stream",
      label: N_("Start a stream"),
    },
  },
  {
    id: "music.generate.stream.stop",
    version: "1",
    state: "enabled",
    effect: "generate_local",
    description: "Stop Moondog's stream of tracks made on this computer.",
    requires_local_generation: true,
    agent_tool: {
      name: "moondog_stop_stream",
      label: N_("Stop the stream"),
    },
  },
  {
    id: "music.generate",
    version: "1",
    state: "disabled",
    effect: "spend_and_write_external",
    description: "Call a music generation provider.",
  },
  {
    id: "gateway.openclaw",
    version: "1",
    state: "deferred",
    effect: "external_ingress_and_delivery",
    description: "Expose Moondog through OpenClaw and Telegram.",
  },
];

function withRuntimeAvailability(
  capability,
  domainServicesReady,
  profileServicesReady,
  playlistServicesReady,
  rediscoveryReady,
  historicalReturnReady,
  timeCapsuleReady,
  backToBackReady,
  memoryReady,
  spotifyReady,
  musicCatalogReady,
  musicDiscoveryReady,
  musicSimilarityReady,
  webProviders,
  profileExplorationReady,
  profileBuildReady,
  musicPreviewReady,
  tasteChoicesReady,
  localGenerationReady,
  scoreGenerationReady,
  playerControlsReady,
  soundSearchReady,
) {
  if (capability.id === "player.control" && !playerControlsReady) {
    return { ...capability, state: "blocked", blocked_by: "no_player_controls" };
  }
  if (capability.requires_sound_search && !soundSearchReady) {
    return { ...capability, state: "blocked", blocked_by: "sound_search_not_ready" };
  }
  if (capability.requires_local_generation && !localGenerationReady) {
    return { ...capability, state: "blocked", blocked_by: "local_generation_not_ready" };
  }
  // Writing a track as a score is the way to make music only where Stable Audio 3 is not ready.
  if (capability.requires_score_generation && !scoreGenerationReady) {
    return { ...capability, state: "blocked", blocked_by: localGenerationReady ? "stable_audio_ready" : "score_generation_not_ready" };
  }
  if (capability.requires_made_tracks && !localGenerationReady && !scoreGenerationReady) {
    return { ...capability, state: "blocked", blocked_by: "local_generation_not_ready" };
  }
  if (capability.requires_taste_choices && !tasteChoicesReady) {
    return { ...capability, state: "blocked", blocked_by: "taste_choices_not_ready" };
  }
  if (capability.requires_profile_build && !profileBuildReady) {
    return { ...capability, state: "blocked", blocked_by: "profile_build_not_ready" };
  }
  if (capability.requires_profile_exploration && !profileExplorationReady) {
    return { ...capability, state: "blocked", blocked_by: "profile_exploration_not_ready" };
  }
  if (capability.requires_web) {
    // The description names the service in use, or the ones that could be set up.
    const provider = webProviders[capability.requires_web];
    capability = { ...capability, description: capability.description.replace("{provider}", provider ??
      (capability.requires_web === "search" ? "DeepSeek, Brave Search or the Codex CLI, once one is set up" : "DeepSeek or the Codex CLI, once one is set up")) };
    if (!provider) return { ...capability, state: "blocked", blocked_by: `web_${capability.requires_web}_not_ready` };
  }
  if (capability.requires_domain_services && !domainServicesReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "agent_domain_services_not_ready",
    };
  }
  if (capability.requires_profile_services && !profileServicesReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "profile_services_not_ready",
    };
  }
  if (capability.requires_playlist_services && !playlistServicesReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "playlist_services_not_ready",
    };
  }
  if (capability.requires_rediscovery_services && !rediscoveryReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "listening_history_rediscovery_not_ready",
    };
  }
  if (
    capability.requires_historical_return_services &&
    !historicalReturnReady
  ) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "listening_history_historical_returns_not_ready",
    };
  }
  if (capability.requires_time_capsule_services && !timeCapsuleReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "listening_history_time_capsule_not_ready",
    };
  }
  if (capability.requires_back_to_back_services && !backToBackReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "listening_history_back_to_back_not_ready",
    };
  }
  if (capability.requires_memory && !memoryReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "persistent_memory_not_ready",
    };
  }
  if (capability.requires_spotify && !spotifyReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "spotify_connection_not_ready",
    };
  }
  if (capability.requires_music_catalog && !musicCatalogReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "music_catalog_not_ready",
    };
  }
  if (capability.requires_music_discovery && !musicDiscoveryReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "music_discovery_not_ready",
    };
  }
  if (capability.requires_music_similarity && !musicSimilarityReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "music_similarity_not_ready",
    };
  }
  if (capability.requires_music_preview && !musicPreviewReady) {
    return {
      ...capability,
      state: "blocked",
      blocked_by: "music_preview_not_ready",
    };
  }
  return capability;
}

export function listCapabilities({
  domainServicesReady = false,
  profileServicesReady = domainServicesReady,
  playlistServicesReady = domainServicesReady,
  rediscoveryReady = false,
  historicalReturnReady = false,
  timeCapsuleReady = false,
  backToBackReady = false,
  memoryReady = false,
  spotifyReady = false,
  musicCatalogReady = false,
  musicDiscoveryReady = false,
  musicSimilarityReady = false,
  webSearchProvider = null,
  webReadProvider = null,
  profileExplorationReady = false,
  profileBuildReady = false,
  musicPreviewReady = false,
  tasteChoicesReady = false,
  localGenerationReady = false,
  scoreGenerationReady = false,
  playerControlsReady = false,
  soundSearchReady = false,
} = {}) {
  return structuredClone(
    catalog.map((capability) =>
      withRuntimeAvailability(
        capability,
        domainServicesReady,
        profileServicesReady,
        playlistServicesReady,
        rediscoveryReady,
        historicalReturnReady,
        timeCapsuleReady,
        backToBackReady,
        memoryReady,
        spotifyReady,
        musicCatalogReady,
        musicDiscoveryReady,
        musicSimilarityReady,
        { search: webSearchProvider, read: webReadProvider },
        profileExplorationReady,
        profileBuildReady,
        musicPreviewReady,
        tasteChoicesReady,
        localGenerationReady,
        scoreGenerationReady,
        playerControlsReady,
        soundSearchReady,
      ),
    ),
  );
}

export function listAgentCapabilityDescriptors(options = {}) {
  return listCapabilities(options)
    .filter(
      (capability) =>
        capability.state === "enabled" && capability.agent_tool,
    )
    .map((capability) => ({
      capability_id: capability.id,
      capability_version: capability.version,
      effect: capability.effect,
      tool_name: capability.agent_tool.name,
      label: capability.agent_tool.label,
    }));
}
