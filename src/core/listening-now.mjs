// What the listener plays right now, wherever it plays: Moondog's own player (the songs it played or
// queued, the tracks it made, its stream), the Music app on this Mac, Spotify on its active device,
// or NetEase through ncm-cli, with the playlist, album or queue it plays from.
// A playing source comes first. In silence, prefer the song just requested over an older paused one.
// For equal states, prefer Moondog's own player, then the listener's chosen service.
import { appleMusicSongId } from "../integrations/apple-music/song-id.mjs";
import { foldedWords } from "./track-title.mjs";

const LISTENING_ORDER = Object.freeze(["moondog", "apple_music", "spotify", "netease"]);

// Only a complete request to replay this recording. A condition, negation or request for another
// version leaves the choice with the host. These words alone never identify the recording.
const currentSong = "(?:it|(?:this|that|the same)(?: (?:one|song|track|recording))?)";
const again = "(?:again|one more time|once more)";
const replayRequests = [
  new RegExp(`^(?:please )?(?:(?:can|could|would) you (?:please )?)?(?:play ${currentSong} ${again}|(?:replay|repeat|restart) ${currentSong}|(?:let me|i want to|i d like to|can i) hear ${currentSong} ${again})(?: please)?$`, "u"),
  /^(?:请|請)?(?:再(?:放|播|播放|听|聽)(?:一遍|一次)?[这這那]首(?:歌|曲)?(?:一遍|一次)?|(?:把)?[这這那]首(?:歌|曲)?再(?:放|播|播放|听|聽)(?:一遍|一次)?)吧?$/u,
  /^(?:この曲|その曲|これ|それ)をもう一(?:度|回)(?:かけて|流して|再生して)(?:ください)?$/u,
  /^(?:이|그) (?:곡|노래)(?:을|를)? (?:다시|한 번 더) (?:틀어|들려) ?(?:줘|주세요)$/u,
  /^(?:vuelve a (?:poner|reproducir) (?:esta|esa) cancion|(?:ponla|ponlo|pon (?:esta|esa) cancion) (?:otra vez|de nuevo))(?: por favor)?$/u,
  /^(?:toque|toca) (?:essa|esta) (?:musica|faixa) (?:de novo|outra vez)(?: por favor)?$/u,
  /^(?:rejoue (?:ce morceau|cette chanson)|remets (?:ce morceau|cette chanson|la))$/u,
  /^(?:spiel|spiele) (?:das|das lied|diesen song|dieses lied) (?:nochmal|noch einmal)(?: bitte)?$/u,
  /^(?:rimetti|risuona) (?:questa|quella) canzone(?: per favore)?$/u,
];
export function requestsCurrentReplay(text) {
  const words = foldedWords(text);
  return replayRequests.some(pattern => pattern.test(words));
}

export function activeListening(sources, chosen) {
  const order = [...new Set(["moondog", chosen, ...LISTENING_ORDER])];
  const states = ["playing", "loading", "paused"];
  const visible = sources.filter(source => source.song && states.includes(source.state));
  return visible.sort((a, b) => states.indexOf(a.state) - states.indexOf(b.state) ||
    order.indexOf(a.service) - order.indexOf(b.service))[0] ?? null;
}

const songOf = (item) => ({
  title: item.name ?? item.title ?? "",
  artists: Array.isArray(item.artists) ? item.artists : [],
  album: item.album ?? null,
  duration_ms: Number.isInteger(item.duration_ms) ? item.duration_ms : null,
  ...(item.track_ref_id ? { track_ref_id: item.track_ref_id } : {}),
});

// What the Music app plays, as one source. Its playlist's songs come only from a read that asked for them.
export function musicAppSource(now) {
  if (!now.song) return { state: now.state, ...(now.reason ? { reason: now.reason } : {}) };
  const playlist = now.playlist;
  return {
    state: now.state,
    player: "Music app on this Mac",
    song: songOf(now.song),
    position_ms: now.position_ms,
    shuffle: now.shuffle,
    repeat: now.repeat,
    from: playlist ? {
      kind: playlist.library ? "library" : "playlist",
      name: playlist.name,
      tracks_total: playlist.tracks_total ?? null,
      position: playlist.position ?? null,
      ...(playlist.tracks ? { first_position: playlist.first_position, tracks: playlist.tracks.map(songOf) } : {}),
    } : null,
  };
}

const musicApp = async (application) => musicAppSource(await application.musicApp.nowPlaying({ tracks: true }));

// Spotify reports only the device that plays; reading it costs three or four requests of the quota.
async function spotify(application, { signal }) {
  const player = await application.spotifyNowPlaying({ signal });
  if (player.state !== "available" || !player.item) return { state: "stopped" };
  const context = player.context ?? null;
  const [queue, playlist] = await Promise.all([
    application.spotifyQueueStatus({ signal }).catch((error) => (signal?.aborted ? Promise.reject(error) : null)),
    context?.type === "playlist"
      ? application.requireSpotifyService().playingPlaylist({ uri: context.uri }, { signal })
        .catch((error) => (signal?.aborted ? Promise.reject(error) : { unavailable: String(error?.message ?? error).slice(0, 200) }))
      : null,
  ]);
  const from = context?.type === "playlist"
    ? { kind: "playlist", name: playlist.name ?? null, tracks_total: playlist.tracks_total ?? null,
      ...(playlist.tracks ? { first_position: 1, tracks: playlist.tracks.map(songOf) } : {}),
      ...(playlist.unavailable ? { unavailable: playlist.unavailable } : {}) }
    : context?.type === "album" ? { kind: "album", name: player.item.album ?? null }
      : context?.type === "artist" ? { kind: "artist", name: player.item.artists?.[0] ?? null }
        : context?.type === "collection" ? { kind: "liked_songs", name: "Liked Songs" }
          : null;
  return {
    state: player.is_playing === true ? "playing" : "paused",
    recording: player.item.track_ref_id,
    player: player.device?.name ? `Spotify on ${player.device.name}` : "Spotify",
    ...(player.device ? { device: { name: player.device.name ?? null, type: player.device.type ?? null } } : {}),
    song: songOf(player.item),
    position_ms: player.progress_ms ?? 0,
    shuffle: player.shuffle_state === true,
    repeat: player.repeat_state ?? "off",
    from,
    next: (queue?.queue ?? []).map(songOf),
  };
}

// Moondog's own player: Apple Music songs in the window or the terminal, and the tracks Moondog made.
const madeBy = (track, forLibrary) => ({ title: track.title, artists: track.generated ? ["Moondog"] : track.artist_credit ? [track.artist_credit] : [],
  ...(track.generated && track.id ? { made_track_id: track.id } : {}),
  ...(track.album ? { album: track.album } : {}),
  ...(forLibrary && track.local ? { refs: { local_id: track.id, ...(track.artwork_url ? { artwork_url: track.artwork_url } : {}) } } : forLibrary && !track.generated && track.catalog_id ? { refs: { apple_music_id: track.catalog_id } } : {}) });
function moondogPlayer(application, forLibrary) {
  const now = application.musicPreviewPlayer.nowPlaying();
  if (!now?.song?.title) return { state: "stopped" };
  const kind = !now.song.generated ? "moondog_queue" : application.streamView?.() ? "moondog_stream" : "moondog_made";
  // Keep the whole remaining queue with the same observation as the current song.
  const next = forLibrary === "queue" ? application.musicPreviewPlayer.remaining?.()?.slice(1) ?? now.next : now.next;
  return {
    state: now.state,
    recording: now.song.generated ? (now.song.id && `moondog:generated:${now.song.id}`) : now.song.local ? `local:${now.song.id}` :
      (now.song.catalog_id && `apple_music:${now.song.catalog_id}`),
    player: "Moondog's own player",
    song: madeBy(now.song, forLibrary),
    from: { kind, name: null, tracks_total: now.count, position: now.position },
    next: next.map(track => madeBy(track, forLibrary)),
  };
}

async function netease(application, forLibrary) {
  const now = await application.neteaseNowPlaying();
  if (now.state === "stopped" || !now.song) return { state: "stopped" };
  const project = (track) => {
    const id = track.original_id ?? track.id;
    return { ...songOf(track), ...(forLibrary && id ? { refs: { netease_id: String(id) } } : {}) };
  };
  return {
    state: now.state,
    recording: now.song.id && `netease:${now.song.id}`,
    player: "NetEase Music through ncm-cli on this Mac",
    song: project(now.song),
    position_ms: now.position_ms ?? 0,
    from: { kind: "moondog_queue", name: null },
    next: (now.next ?? []).map(project),
  };
}

/** Every player Moondog can read, with the playing or pending selection first. */
export async function readListeningNow(application, { signal, onPlayingRecording, forLibrary } = {}) {
  const readers = [
    typeof application.musicPreviewPlayer?.nowPlaying === "function" ? ["moondog", () => moondogPlayer(application, forLibrary)] : null,
    application.musicApp?.available ? ["apple_music", () => musicApp(application)] : null,
    application.spotifyReady() ? ["spotify", () => spotify(application, { signal })] : null,
    application.neteaseReady() ? ["netease", () => netease(application, forLibrary)] : null,
  ].filter(Boolean);
  const sources = await Promise.all(readers.map(async ([service, read]) => {
    try {
      return { service, ...(await read()) };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { service, state: "unreadable", reason: String(error?.message ?? error).slice(0, 200) };
    }
  }));
  const active = activeListening(sources, application.playbackService);
  if (active?.state === "playing" && active.recording) onPlayingRecording?.(active.service, active.recording);
  const ordered = active ? [active, ...sources.filter((source) => source !== active)] : sources;
  const after = active?.state === "playing" || active?.state === "paused" ? application.songsAfter?.()?.songs ?? [] : [];
  return { active: active?.service ?? null, ...(after.length ? { after_on_another_player: after.slice(0, 10).map(songOf) } : {}), sources: ordered.map(({ recording, ...source }) => source) };
}

// What Moondog's own player plays: the queue it was sent last, and where in it the player's own
// events put it. The window and the terminal players keep one each, so the agent can read the songs
// it played or queued, and the tracks it made, as it reads the Music app or Spotify.

const entry = (track) => {
  const song = { title: String(track?.title ?? "").trim(), artist_credit: String(track?.artist_credit ?? "").trim() };
  if (track?.generated === true) return { ...song, generated: true, ...(typeof track.id === "string" && track.id ? { id: track.id } : {}) };
  if (track?.local === true) return { ...song, local: true, id: track.id, ...(track.album ? { album: track.album } : {}), ...(track.artwork_url ? { artwork_url: track.artwork_url } : {}) };
  const id = appleMusicSongId(track);
  return id ? { ...song, catalog_id: id } : song;
};

export function createPlayerNow() {
  // null, or { tracks, index, state } where state is "loading", "playing" or "paused".
  let queue = null;
  return {
    /** A new queue replaces the last one and starts from its first song. */
    queued(tracks) {
      const list = (Array.isArray(tracks) ? tracks : []).map(entry).filter((track) => track.title);
      queue = list.length ? { tracks: list, index: 0, state: "loading" } : null;
    },
    /** A new track, at the position the player confirmed or at the end of the queue. */
    appended(track, position) {
      const added = entry(track);
      if (!queue || !added.title) return;
      if (Number.isSafeInteger(position) && position >= 1 && position <= queue.tracks.length) {
        // A later Library append can be here already when the window confirms an earlier batch.
        queue.tracks.splice(position - 1, 0, added);
        if (position - 1 <= queue.index) queue.index++;
      } else queue.tracks.push(added);
    },
    /** One of the player's events: { type, position } moves it along; stopped empties it. */
    observe(event) {
      // The terminal's player announces each new queue with its songs; the window's does not.
      if (event?.type === "queue" && Array.isArray(event.tracks)) { this.queued(event.tracks); return; }
      if (!queue) return;
      if (event?.type === "stopped") { queue = null; return; }
      // A song the listener took out of Up next keeps its place, so the positions the player reports still match.
      if (event?.type === "removed") {
        if (Number.isInteger(event.position) && event.position > queue.index + 1 && event.position <= queue.tracks.length) queue.tracks[event.position - 1].removed = true;
        return;
      }
      if (Number.isInteger(event?.position) && event.position >= 1 && event.position <= queue.tracks.length) queue.index = event.position - 1;
      if (event?.type === "playing" || event?.type === "paused" || event?.type === "loading") queue.state = event.type;
    },
    clear() {
      queue = null;
    },
    /** The song playing and every one after it, for keeping the whole queue: read() shows only ten. */
    remaining() {
      return queue ? queue.tracks.slice(queue.index).filter((track) => !track.removed).map((track) => ({ ...track })) : [];
    },
    /** null when nothing is queued, or { state, song, position, count, next } with up to ten songs after it. */
    read() {
      if (!queue) return null;
      return {
        state: queue.state,
        song: { ...queue.tracks[queue.index] },
        position: queue.index + 1,
        count: queue.tracks.length,
        next: queue.tracks.slice(queue.index + 1).filter((track) => !track.removed).slice(0, 10).map((track) => ({ ...track })),
      };
    },
  };
}
