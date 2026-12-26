// A playlist file (M3U, M3U8 or PLS) lists songs by where they are: a path on some computer, or a link. The songs in
// it are matched to the listener's own files; one that only a music service has keeps its name and link.
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { catalogNameKey, sameCreditedArtist } from "../../core/track-title.mjs";
import { sheetText } from "./cue-sheet.mjs";
import { nameFrom, repairedText } from "./read-tags.mjs";

const MAX_BYTES = 8 * 1024 ** 2;
// Longer than any path or link.
const LONGEST_LINE = 16 * 1024;
const CLOSE_MS = 3000;
export const PLAYLIST_FILE = /\.(?:m3u8?|pls)$/iu;

const playlistError = (code, message) => Object.assign(new Error(message), { code });

// "Artist - Title", as players write a song's name.
function named(text) {
  const label = nameFrom(text) ?? "";
  const at = /\s+[-–—]\s+/u.exec(label);
  return at?.index ? { artist: label.slice(0, at.index), title: label.slice(at.index + at[0].length) } : { artist: null, title: label || null };
}
const lengthOf = (text) => { const seconds = Number(text); return seconds > 0 ? Math.round(seconds * 1000) : null; };

function parseM3u(lines) {
  const playlist = { name: null, items: [] };
  let next = {};
  for (const line of lines) {
    const info = /^#EXTINF:([^,]*),(.*)$/iu.exec(line);
    if (info) next = { ...named(info[2]), duration_ms: lengthOf(/^\s*(-?[\d.]+)/u.exec(info[1])?.[1]) };
    else if (/^#PLAYLIST:/iu.test(line)) playlist.name = nameFrom(line.slice(10));
    else if (!line.startsWith("#")) { playlist.items.push({ artist: null, title: null, duration_ms: null, ...next, location: line }); next = {}; }
  }
  return playlist;
}

function parsePls(lines) {
  const items = new Map();
  for (const line of lines) {
    const [, key, number, value] = /^(File|Title|Length)(\d+)\s*=\s*(.*)$/iu.exec(line) ?? [];
    if (!key) continue;
    const item = items.get(Number(number)) ?? { artist: null, title: null, duration_ms: null, location: null };
    if (/^file$/iu.test(key)) item.location = value;
    else if (/^title$/iu.test(key)) Object.assign(item, named(value));
    else item.duration_ms = lengthOf(value);
    items.set(Number(number), item);
  }
  return { name: null, items: [...items].sort((a, b) => a[0] - b[0]).map(([, item]) => item).filter((item) => item.location) };
}

// The ids in the song links that Moondog's own exports write (portable-playlist.mjs).
const LINKS = [
  ["spotify_uri", /^https:\/\/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/([a-zA-Z0-9]{22})(?:[?#]|$)/u, (id) => `spotify:track:${id}`],
  ["spotify_uri", /^(spotify:track:[a-zA-Z0-9]{22})$/u],
  ["apple_music_id", /^https:\/\/music\.apple\.com\/(?:[a-z]{2}\/)?song\/(?:[^/?#]+\/)?(\d{1,20})(?:[?#]|$)/u],
  ["netease_id", /^https:\/\/music\.163\.com\/(?:#\/)?song\?id=(\d{1,20})(?:&|$)/u],
  ["qq_music_id", /^https:\/\/i\.y\.qq\.com\/v8\/playsong\.html\?songid=(\d{1,20})(?:&|$)/u],
  ["qq_music_id", /^https:\/\/y\.qq\.com\/n\/ryqq\/songDetail\/([a-zA-Z0-9]{14})(?:[?#]|$)/u],
];
function linkedRefs({ location, title, artist }) {
  for (const [key, pattern, write = (id) => id] of LINKS) {
    const id = pattern.exec(location)?.[1];
    if (id) return { [key]: write(id), ...(key === "spotify_uri" ? { spotify_title: title, spotify_credit: artist } : {}) };
  }
  return null;
}

/** { name, items: [{ location, file, artist, title, duration_ms, refs }] }. file is null for a link. */
export async function readPlaylistFile(file) {
  const unreadable = () => playlistError("playlist_file_unreadable", "Moondog couldn't read that playlist file.");
  const info = await stat(file).catch(() => null);
  if (!info?.isFile() || info.size > MAX_BYTES) throw unreadable();
  const bytes = await readFile(file).catch(() => { throw unreadable(); });
  const lines = sheetText(bytes).replace(/^\ufeff/u, "").split(/\r\n|\r|\n/u).map((line) => line.trim()).filter((line) => line && line.length <= LONGEST_LINE);
  const { name, items } = /\.pls$/iu.test(file) ? parsePls(lines) : parseM3u(lines);
  return { name: name ?? nameFrom(path.basename(file, path.extname(file))) ?? "Playlist", items: items.map((item) => {
    if (/^(?:[a-z][a-z\d+.-]+:\/\/|spotify:)/iu.test(item.location)) {
      if (!/^file:/iu.test(item.location)) return { ...item, file: null, refs: linkedRefs(item) };
      try { return { ...item, file: fileURLToPath(item.location), refs: null }; } catch { return { ...item, file: null, refs: null }; }
    }
    const location = repairedText(item.location);
    // A path from Windows has a drive or backslashes. Anywhere else a backslash is a letter of the name.
    const windows = /^[a-z]:[\\/]/iu.test(location) || (!location.includes("/") && location.includes("\\"));
    const local = windows ? location.replaceAll("\\", "/") : location;
    return { ...item, refs: null, file: windows && /^[a-z]:/iu.test(local) ? local : path.resolve(path.dirname(file), local) };
  }) };
}

// macOS can hand back a name's accents apart from their letters, and a path from another computer can differ in case.
const steps = (file) => file.normalize("NFC").toLowerCase().split(/[\\/]+/u).filter(Boolean);
const near = (a, b) => !a || !b || Math.abs(a - b) < CLOSE_MS;
const titled = (item, song) => Boolean(item.title) && catalogNameKey(item.title) === catalogNameKey(song.title);

/**
 * For each item of a playlist, the listener's own songs it means, or null. songs is [{ title, artist_credit,
 * duration_ms, files }]. A path that is not here is matched by how it ends, so a playlist still finds its songs after the
 * music moved to another folder or computer; a file's name alone needs the song's title or length to agree.
 */
export function matchOwnSongs(items, songs) {
  const byName = new Map();
  const byTitle = new Map();
  const put = (map, key, value) => { const held = map.get(key); if (held) held.push(value); else map.set(key, [value]); };
  for (const song of songs) {
    put(byTitle, catalogNameKey(song.title), song);
    for (const file of song.files) { const at = steps(file); put(byName, at.at(-1), { song, at }); }
  }
  return items.map((item) => {
    if (item.file) {
      const wanted = steps(item.file);
      let best = 0;
      let found = [];
      for (const { song, at } of byName.get(wanted.at(-1)) ?? []) {
        let same = 0;
        while (same < wanted.length && same < at.length && wanted.at(-1 - same) === at.at(-1 - same)) same += 1;
        if (same > best) { best = same; found = []; }
        if (same === best) found.push({ song, at: at.join("/") });
      }
      // Several songs in one file are all meant; the same ending in two places is a guess, and is not made.
      const one = found.length > 0 && found.every(({ at }) => at === found[0].at);
      if (one && (best > 1 || titled(item, found[0].song) || (item.duration_ms && near(item.duration_ms, found[0].song.duration_ms)))) return found.map(({ song }) => song);
    }
    if (!item.title || !item.artist) return null;
    const named = (byTitle.get(catalogNameKey(item.title)) ?? []).filter((song) => sameCreditedArtist(item.artist, [song.artist_credit]) && near(item.duration_ms, song.duration_ms));
    return named.length === 1 ? named : null;
  });
}
