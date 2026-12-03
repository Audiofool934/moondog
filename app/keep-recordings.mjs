import { namedLibraryRecording } from "../src/core/library-names.mjs";

// Only the player that supplied a recording can put it in this window's Keep menu.
// A short history lets a choice finish after playback advances.
export function createKeepRecordings() {
  const recordings = new Map();
  return {
    remember(key, entry) {
      if (!entry.title || (entry.kind !== "made" && !entry.artist_credit)) return null;
      recordings.delete(key);
      recordings.set(key, entry);
      if (recordings.size > 128) recordings.delete(recordings.keys().next().value);
      return key;
    },
    get: key => recordings.get(key),
  };
}

export function rememberKeepSong(recordings, song, idKey, id, isrc) {
  const artist = (song.artists ?? []).join(", ");
  const refs = id ? { [idKey]: String(id) } : {};
  if (id && idKey === "spotify_uri") Object.assign(refs, { spotify_title: song.title, spotify_credit: artist });
  if (song.image) refs.artwork_url = song.image;
  const album = typeof song.album === "string" ? song.album : song.album?.name ?? null;
  const entry = { kind: "song", title: song.title, artist_credit: artist, album, ...(isrc ? { isrc } : {}), refs };
  const key = id ? `${idKey}:${id}` : namedLibraryRecording(entry);
  return recordings.remember(key, entry);
}
