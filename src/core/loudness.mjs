// How loud a song from the listener's own files plays, from the loudness that tagging tools write into them. A song
// louder than their common level is turned down to it. One that is quieter plays as it is: turning it up could clip.
const BY_NAME = /(?:^|:)(?:(replaygain)|(r128))_(track|album)_gain$/iu;
// R128 tags aim at -23 LUFS in 256ths of a decibel, ReplayGain at -18 LUFS.
const R128_STEPS = 256;
const R128_BELOW = 5;
const LARGEST = 60;

/** { song_gain, album_gain } in decibels from a file's tags, { id, value } each. Null where a file says nothing. */
export function gainsFrom(tags) {
  const found = {};
  for (const { id, value } of tags) {
    const name = BY_NAME.exec(String(id));
    const number = name && /^\s*([+-]?\d+(?:[.,]\d+)?)\s*(?:dB)?\s*$/iu.exec(String(value))?.[1];
    if (!number) continue;
    const gain = Number(number.replace(",", ".")) / (name[2] ? R128_STEPS : 1) + (name[2] ? R128_BELOW : 0);
    if (Math.abs(gain) > LARGEST) continue;
    const of = name[3].toLowerCase() === "album" ? "album_gain" : "song_gain";
    // A file with both kinds says the same thing twice.
    if (name[1] || found[of] === undefined) found[of] = Math.round(gain * 100) / 100;
  }
  return { song_gain: found.song_gain ?? null, album_gain: found.album_gain ?? null };
}

const follows = (song, before) => Boolean(before && song.of && song.of === before.of)
  && ((song.disc === before.disc && song.track === before.track + 1) || (song.disc === before.disc + 1 && song.track === 1));

/**
 * The volume a song plays at, from 0 to 1, by its loudness { on, song, album, of, disc, track } and those of the songs
 * before and after it. Beside its neighbour on the album it keeps the album's own balance of loud and quiet songs.
 */
export function levelOf(song, before = null, after = null) {
  if (!song?.on) return 1;
  const gain = follows(song, before) || (after && follows(after, song)) ? song.album ?? song.song : song.song ?? song.album;
  return Number.isFinite(gain) && gain < 0 ? Math.round(10 ** (gain / 20) * 1000) / 1000 : 1;
}
