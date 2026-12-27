// The listener's library: their own collection, kept on this Mac and shared by the terminal and the window.
// Songs by artists and the tracks Moondog made sit side by side in it, each entry saying which it is, so a
// playlist can hold both and still tell "Moondog made this" from a song someone recorded.
//
// Folders hold playlists and other folders, up to MAX_DEPTH deep; inside a folder, folders and playlists share
// one order, which the listener sets by dragging. Saved is the one built-in playlist: single songs and made
// tracks the listener kept, first in the list, never renamed or deleted. An entry keeps what names the song
// (title, artist, album, ISRC) and the ids each service found for it, so the same playlist plays on whichever
// service the listener chose, and any one service can be dropped without losing it.
//
// A playlist is made and arranged here. A service gets a copy when the listener exports it: library_exports keeps
// where that copy is and what it held, so the next export brings the same copy up to date instead of making another.
import { randomUUID } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { resolveMoondogStateDirectory } from "./state-directory.mjs";
import { albumFamily, namedLibraryRecording } from "./library-names.mjs";
import { rollBack } from "./sqlite.mjs";
import { parsePlaylistLink } from "../integrations/playlist-links.mjs";

const LIBRARY_SCHEMA_VERSION = 1;
export const SAVED_PLAYLIST_ID = "saved";
export const MAX_DEPTH = 4;
export const MAX_ENTRIES = 2000;
// A whole library read from a service is one collection of its own, far larger than a playlist someone made.
const MAX_SOURCE_LIBRARY = 50_000;
// The listener's own files are all theirs to keep, so their limit is only a guard.
const MAX_LOCAL_LIBRARY = 250_000;
// How long one part of a long read or write may take.
const PART_MS = 15;
export const sourceLibraryId = (provider) => `library:${provider}`;
const ORIGINS = new Set(["listener", "moondog", "spotify", "apple_music", "netease", "qq_music", "file", "local"]);
// "source" marks the songs a playlist link brought in, at import or refresh; a later refresh may remove those only.
const ADDERS = new Set(["listener", "moondog", "source"]);

const resolveLibraryPath = (environment = process.env) => path.join(resolveMoondogStateDirectory(environment), "library.sqlite");

const schema = `
  CREATE TABLE IF NOT EXISTS library_folders (
    folder_id TEXT PRIMARY KEY NOT NULL,
    parent_id TEXT REFERENCES library_folders(folder_id),
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS library_playlists (
    playlist_id TEXT PRIMARY KEY NOT NULL,
    folder_id TEXT REFERENCES library_folders(folder_id),
    name TEXT NOT NULL,
    origin TEXT NOT NULL,
    source_json TEXT,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS library_entries (
    entry_id TEXT PRIMARY KEY NOT NULL,
    playlist_id TEXT NOT NULL REFERENCES library_playlists(playlist_id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('song', 'made')),
    title TEXT NOT NULL,
    artist_credit TEXT NOT NULL DEFAULT '',
    album TEXT,
    isrc TEXT,
    made_id TEXT,
    refs_json TEXT NOT NULL DEFAULT '{}',
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS library_exports (
    playlist_id TEXT NOT NULL REFERENCES library_playlists(playlist_id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    url TEXT,
    count INTEGER NOT NULL,
    signature TEXT,
    exported_at TEXT NOT NULL,
    PRIMARY KEY (playlist_id, provider)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS library_map (
    map_id INTEGER PRIMARY KEY CHECK (map_id = 1),
    map_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  -- Rooms the listener kept before 0.4.0-beta.11. Nothing reads them now; the table stays so they are not lost.
  CREATE TABLE IF NOT EXISTS library_room (
    room_id INTEGER PRIMARY KEY CHECK (room_id = 1),
    room_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS library_entries_by_playlist ON library_entries(playlist_id, position);
  CREATE INDEX IF NOT EXISTS library_entries_by_made ON library_entries(made_id) WHERE made_id IS NOT NULL;
`;

const libraryError = (code, message) => Object.assign(new Error(message), { code });

// The collections the room's library face opens beside the playlists; none is stored, each is read from the entries.
const MADE_COLLECTION_ID = "made";
const SEARCH_LIMIT = 200;
export const isCollectionId = (id) => {
  const text = String(id ?? "");
  return text === MADE_COLLECTION_ID || /^(album|artist|search):/u.test(text);
};
// Long reads are written as steps, which a caller takes all at once or a few at a time.
function finish(steps) {
  for (;;) { const { done, value } = steps.next(); if (done) return value; }
}

// A credit without its guests, and the names it can stand for, shortest first: a comma can join two artists or
// belong to one artist's own name ("Tyler, The Creator"). Past a comma, "&" can join a guest too. next is the one
// name each goes on to.
const billedArtist = (credit) => String(credit ?? "").split(/\s*(?:;|\s+feat\.?\s+|\s+ft\.?\s+|\s+featuring\s+)\s*/iu)[0].trim();
const creditKey = (text) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-US").replace(/\s*[,、]\s*/gu, ",").replace(/\s+/gu, " ").trim();
function creditNames(billed) {
  const names = [];
  for (const { 0: mark, index } of billed.matchAll(/\s*[,、]\s*|\s+&\s+/gu)) {
    const comma = !mark.includes("&");
    if (index && (comma || names.length)) names.push({ name: billed.slice(0, index), comma, next: billed.slice(index + mark.length).split(/\s*[,、]\s*|\s+&\s+/u)[0] });
  }
  return names;
}

// The part after a comma that finishes one artist's name: "Tyler, The Creator", "Harry Connick, Jr.".
const NAME_GOES_ON = /,(?:the .+|[js]r\.?)$/u;

// An album and an artist go by the first artist a song credits; a duet stays under its first singer. Where that
// artist's name ends comes from the library's other songs: at a shorter credit another song has on its own, or where
// the credits go on to different guests. A credit that has an album to itself, or that nothing explains, stays whole.
function* artistNaming(entries) {
  const credits = new Set();
  const nexts = new Map();
  const albums = new Map();
  for (const entry of entries) {
    yield;
    if (entry.kind !== "song") continue;
    const billed = billedArtist(entry.artist_credit);
    const key = creditKey(billed);
    // The files' own tags can say where the first artist's name ends.
    if (entry.refs?.lead_artist) credits.add(creditKey(entry.refs.lead_artist));
    credits.add(key);
    for (const { name, comma, next } of creditNames(billed)) {
      const prefix = creditKey(name);
      const following = nexts.get(prefix) ?? { names: new Set(), comma: false };
      following.names.add(creditKey(next));
      following.comma ||= comma;
      nexts.set(prefix, following);
    }
    if (entry.album) {
      const album = `${fold(entry.album)}|${creditKey(billed.split(/\s*[,、]/u)[0])}`;
      const known = albums.get(album);
      albums.set(album, { key: !known || known.key === key ? key : null, songs: (known?.songs ?? 0) + 1 });
    }
  }
  const ownAlbum = new Set([...albums.values()].filter(({ songs }) => songs > 1).map(({ key }) => key));
  // "Wind" and "Wind and Fire" go on the same way; two others make the name before them an artist. With only "&"
  // after it, "Emerson, Lake" is as likely half of two bands, so the name has to read as a whole one.
  const forks = new Set();
  for (const [prefix, following] of nexts) {
    if (!following.comma && !NAME_GOES_ON.test(prefix)) continue;
    const [first, ...others] = [...following.names].sort();
    if (others.some((next) => !next.startsWith(`${first} `))) forks.add(prefix);
  }
  const named = new Map();
  return (credit) => {
    const billed = billedArtist(credit);
    if (named.has(billed)) return named.get(billed);
    const names = [...creditNames(billed).map(({ name }) => name), billed];
    let lead = names.find((name) => credits.has(creditKey(name)) || forks.has(creditKey(name)));
    if (!lead || !credits.has(creditKey(lead))) lead = names.find((name) => ownAlbum.has(creditKey(name))) ?? lead ?? billed;
    named.set(billed, lead);
    return lead;
  };
}

const artistNamer = (entries) => finish(artistNaming(entries));

// An album can credit a different artist on every song, as a soundtrack or a collection does. Songs that share an
// album's name and its cover are one album: it goes by the artist most of its songs credit, or by "Various Artists"
// when no one credits half of them. Without a cover, a song's album goes by the song's own artist.
function* albumNaming(entries, leadArtist) {
  const groups = new Map();
  const groupOf = (entry) => (entry.album && entry.refs?.artwork_url ? `${fold(entry.album)}|${entry.refs.artwork_url}` : null);
  for (const entry of entries) {
    yield;
    const group = groupOf(entry);
    if (entry.kind !== "song" || !group) continue;
    const artist = leadArtist(entry.artist_credit);
    if (!groups.has(group)) groups.set(group, new Map());
    const credits = groups.get(group);
    const known = credits.get(fold(artist)) ?? { artist, count: 0 };
    known.count += 1;
    credits.set(fold(artist), known);
  }
  const named = new Map();
  for (const [group, credits] of groups) {
    const all = [...credits.values()];
    const most = all.reduce((best, each) => (each.count > best.count ? each : best));
    named.set(group, most.count * 2 >= all.reduce((sum, each) => sum + each.count, 0) ? most.artist : "Various Artists");
  }
  return (entry) => {
    if (entry.kind !== "song" || !entry.album) return null;
    const artist = entry.refs?.album_artist ?? named.get(groupOf(entry)) ?? leadArtist(entry.artist_credit);
    return { id: `album:${fold(entry.album)}|${fold(artist)}`, artist };
  };
}

function cleanText(value, maximum, label, { optional = false } = {}) {
  if (optional && (value === undefined || value === null || (typeof value === "string" && !value.trim()))) return null;
  if (typeof value !== "string") throw libraryError("library_invalid", `${label} must be text.`);
  const cleaned = value.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/gu, " ").replace(/\s+/gu, " ").trim();
  if (!cleaned) throw libraryError("library_invalid", `${label} must not be empty.`);
  return Array.from(cleaned).slice(0, maximum).join("");
}
const cleanId = (value, label) => cleanText(value, 128, label);
const madeIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

// The ids a service gave a song, kept so the next play skips the search. Only short plain strings are kept.
// A song from the listener's files keeps the album's artist and its own first artist when its tags name them.
// A cached Spotify recording keeps its own title and credit, so a later Avoid is checked against it.
const SOURCE_REF = { spotify: "spotify_uri", apple_music: "apple_music_id", netease: "netease_id", qq_music: "qq_music_id", local: "local_id" };
// The Music app's persistent ID identifies a local track. It cannot resolve a public Apple Music song.
const providerRefs = [...Object.values(SOURCE_REF), "music_app_persistent_id"];
const REF_KEYS = [...providerRefs, "spotify_title", "spotify_credit", "album_artist", "lead_artist"];
const localCover = /^moondog-media:\/\/local\/cover\/[0-9a-f]{40}\.(?:jpg|png|webp)$/u;
function cleanRefs(refs) {
  const kept = {};
  if (!refs || typeof refs !== "object") return kept;
  // A cover from the services' own image hosts, which the window already shows, or one found in the listener's files.
  try {
    const url = new URL(String(refs.artwork_url ?? ""));
    if (localCover.test(url.href)) kept.artwork_url = url.href;
    if (url.protocol === "https:" && /(^|\.)(mzstatic\.com|scdn\.co|music\.126\.net)$/u.test(url.hostname) && url.href.length <= 500) kept.artwork_url = url.href;
  } catch { /* No cover. */ }
  for (const key of REF_KEYS) {
    const value = refs[key];
    if (typeof value === "string" && value.trim() && value.length <= 200) kept[key] = value.trim();
  }
  return kept;
}

/** One entry to add, as it is kept. A song has a title and an artist; a made track has its id and title. */
function normalizeLibraryEntry(entry) {
  if (!entry || typeof entry !== "object") throw libraryError("library_invalid", "An entry must be an object.");
  const kind = entry.kind === "made" ? "made" : "song";
  if (kind === "made") {
    const id = String(entry.made_id ?? entry.id ?? "");
    if (!madeIdPattern.test(id)) throw libraryError("library_invalid", "A made track needs its id.");
    return { kind, title: cleanText(entry.title, 200, "Title"), artist_credit: "Moondog", album: null, isrc: null, made_id: id, refs: {} };
  }
  const isrc = typeof entry.isrc === "string" && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/u.test(entry.isrc.trim().toUpperCase()) ? entry.isrc.trim().toUpperCase() : null;
  return {
    kind,
    title: cleanText(entry.title, 200, "Title"),
    artist_credit: cleanText(entry.artist_credit ?? entry.artist ?? (Array.isArray(entry.artists) ? entry.artists.join(", ") : ""), 200, "Artist"),
    album: cleanText(entry.album, 200, "Album", { optional: true }),
    isrc,
    made_id: null,
    refs: cleanRefs(entry.refs),
  };
}

const foldText = (text) => (/^[\0-\x7f]*$/u.test(text) ? text.toLowerCase().replace(/[^a-z0-9]+/gu, " ").trim()
  : text.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-US").replace(/[^\p{L}\p{N}]+/gu, " ").trim());
// A library names the same artists and albums over and over, so the last names folded are kept.
const FOLDED_LIMIT = 20_000;
const folded = new Map();
function fold(value) {
  const text = String(value ?? "");
  let name = folded.get(text);
  if (name === undefined) {
    if (folded.size >= FOLDED_LIMIT) folded.clear();
    folded.set(text, name = foldText(text));
  }
  return name;
}
const nameKey = text => fold(text) || String(text ?? "").normalize("NFKC").trim();
const songNameKey = entry => JSON.stringify([nameKey(entry.title), nameKey(entry.artist_credit)]);
function recordingIds(entry) {
  if (entry.kind === "made") return [`made:${entry.made_id}`];
  const ids = entry.isrc ? [`isrc:${entry.isrc}`] : [];
  for (const key of providerRefs) if (entry.refs?.[key]) ids.push(`${key}:${entry.refs[key]}`);
  return ids;
}
const entryIdentity = entry => recordingIds(entry)[0] ?? `song:${nameKey(entry.title)}|${nameKey(entry.artist_credit)}`;
function compatibleRecordings(a, b) {
  if (a.isrc && b.isrc && a.isrc !== b.isrc) return false;
  return providerRefs.every(key => !a.refs[key] || !b.refs[key] || a.refs[key] === b.refs[key]);
}

function matchUnidentifiedSong(entry, namesakes, hasId) {
  const album = nameKey(entry.album);
  const candidates = namesakes.filter(other => !album || !other.album || nameKey(other.album) === album);
  const unidentified = candidates.filter(other => !recordingIds(other).length);
  // Two identified songs join by a shared recording ID, or by title, artist and album when no ID of one kind
  // (or ISRC) differs: the same song kept from two services. Two IDs of one kind are two recordings.
  const identified = album ? candidates.filter(other => recordingIds(other).length && nameKey(other.album) === album &&
    compatibleRecordings(entry, other)) : [];
  const pool = hasId ? [...unidentified, ...identified] : unidentified.length ? unidentified : candidates;
  const sameAlbum = pool.filter(other => nameKey(other.album) === album);
  const matches = sameAlbum.length ? sameAlbum : pool;
  return matches.length === 1 ? matches[0] : null;
}

// Saved and its derived collections use the same recording identity. Older rows can have
// only names. A later observation fills in their missing IDs without moving the row.
class LibraryRecordings {
  byId = new Map();
  byName = new Map();

  register(entry) {
    for (const id of recordingIds(entry)) this.byId.set(id, entry);
    if (entry.kind === "song") {
      const name = songNameKey(entry);
      const namesakes = this.byName.get(name) ?? [];
      namesakes.push(entry);
      this.byName.set(name, namesakes);
    }
    return entry;
  }

  keep(entry) {
    const ids = recordingIds(entry);
    const namesakes = this.byName.get(songNameKey(entry)) ?? [];
    const exact = ids.map(id => this.byId.get(id)).find(Boolean);
    const kept = exact ?? (entry.kind === "song" && namesakes.length
      ? matchUnidentifiedSong(entry, namesakes, ids.length > 0) : null);
    if (!kept) return this.register(entry);
    // Only add missing references. A second release with the same ISRC can have a different catalog ID.
    if (entry.kind === "song") {
      kept.refs = { ...entry.refs, ...kept.refs };
      kept.isrc ??= entry.isrc;
      kept.album ??= entry.album;
    }
    for (const id of ids) this.byId.set(id, kept);
    return kept;
  }
}

const entryOf = (row) => ({
  id: row.entry_id,
  kind: row.kind,
  title: row.title,
  artist_credit: row.artist_credit,
  ...(row.album ? { album: row.album } : {}),
  ...(row.isrc ? { isrc: row.isrc } : {}),
  ...(row.made_id ? { made_id: row.made_id } : {}),
  refs: JSON.parse(row.refs_json || "{}"),
  added_by: row.added_by,
  added_at: row.added_at,
});

// A word that goes on past a name is another word: @Night is not in @Nightfall. Chinese and Japanese run on without spaces, so they end it.
const WORD = /[\p{Script=Latin}\p{N}]/u;
// Saved goes by its name in each of the window's languages.
const SAVED_NAMES = ["Saved", "收藏", "保存済み", "저장됨", "Guardadas", "Enregistrés", "Gespeichert", "Salvas", "Salvati"];

/**
 * The playlists and folders a listener's messages name with @, newest message first. A longer name wins over one
 * it starts with, so @Night drive is not also @Night.
 */
export function libraryMentions({ folders = [], playlists = [] } = {}, texts = [], { limit = 5 } = {}) {
  const names = [
    ...playlists.flatMap((playlist) => (playlist.saved ? SAVED_NAMES : [playlist.name]).map((name) => ({ kind: "playlist", id: playlist.id, name }))),
    ...folders.map((folder) => ({ kind: "folder", id: folder.id, name: folder.name })),
  ].sort((a, b) => b.name.length - a.name.length);
  const found = new Map();
  for (const message of [...texts].reverse()) {
    let rest = String(message?.text ?? message ?? "").toLowerCase();
    // A message sent from the library has its displayed @name on the first line and the exact
    // location beside it in the journal. Two playlists or albums can have the same name.
    const ref = message?.libraryRef;
    if (typeof ref === "string" && ref && rest.startsWith("@")) {
      const kind = ref === "library" ? "library" : ref.startsWith("folder:") ? "folder" : "playlist";
      const id = kind === "folder" ? ref.slice(7) : ref;
      found.set(`${kind}:${id}`, { kind, id });
      const newline = rest.indexOf("\n");
      rest = newline < 0 ? "" : rest.slice(newline + 1);
    }
    if (!rest.includes("@")) continue;
    for (const { kind, id, name } of names) {
      const wanted = `@${name.toLowerCase()}`;
      for (let at = rest.indexOf(wanted); at >= 0; at = rest.indexOf(wanted, at + 1)) {
        const end = at + wanted.length;
        if ((at > 0 && WORD.test(rest[at - 1])) || (end < rest.length && WORD.test(rest[end]) && WORD.test(wanted.at(-1)))) continue;
        if (!found.has(`${kind}:${id}`)) found.set(`${kind}:${id}`, { kind, id });
        rest = rest.slice(0, at) + " ".repeat(wanted.length) + rest.slice(end);
        break;
      }
    }
  }
  return [...found.values()].slice(0, limit);
}

// Old imports may name a provider without retaining a usable link.
function linkedSource(origin, source) {
  if (!Object.hasOwn(SOURCE_REF, origin) || source?.provider !== origin || !source.id || !source.url) return false;
  try {
    const link = parsePlaylistLink(source.url);
    if (link.provider !== "public") return link.provider === origin && link.id === String(source.id);
    const provider = new URL(link.url).hostname.endsWith(".qq.com") ? "qq_music" : "netease";
    return provider === origin;
  } catch { return false; }
}

// Match occurrences, starting with recording IDs so a song known only by name cannot take a
// later occurrence's exact match. An ordinary playlist can keep the same recording several times.
function matchRefreshSongs(existing, incoming, provider) {
  const available = new Set(existing);
  const matched = Array(incoming.length).fill(null);
  function match(keyOf, compatible = () => true) {
    const byKey = new Map();
    for (const song of available) {
      const key = keyOf(song);
      if (!key) continue;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(song);
    }
    incoming.forEach((song, index) => {
      if (matched[index]) return;
      const options = byKey.get(keyOf(song));
      const found = options?.findIndex((other) => compatible(song, other)) ?? -1;
      if (found < 0) return;
      const [other] = options.splice(found, 1);
      available.delete(other);
      matched[index] = other;
    });
  }
  const sourceRef = SOURCE_REF[provider];
  match((song) => song.refs[sourceRef]);
  match((song) => song.isrc);
  const refs = Object.values(SOURCE_REF);
  for (const key of refs) if (key !== sourceRef) match((song) => song.refs[key]);
  match(songNameKey, compatibleRecordings);
  return { matched, unmatched: available };
}

function mergeRefreshSong(local, song) {
  const refs = { ...local.refs };
  if (song.refs.spotify_uri && refs.spotify_uri !== song.refs.spotify_uri) {
    delete refs.spotify_title;
    delete refs.spotify_credit;
  }
  Object.assign(refs, song.refs);
  const album = song.album ?? local.album;
  const isrc = song.isrc ?? local.isrc;
  if (local.title === song.title && local.artist_credit === song.artist_credit && local.album === album && local.isrc === isrc &&
      JSON.stringify(local.refs) === JSON.stringify(refs)) return local;
  return { ...local, title: song.title, artist_credit: song.artist_credit, album, isrc, refs };
}

// Whether a playlist's link brought this song in. Imports before the "source" mark kept their songs as the
// listener's, added in the moment the playlist was made; a playlist with any marked song has the mark.
function fromLink(song, playlist, marked) {
  if (song.added_by === "source") return true;
  return !marked && song.added_by === "listener" && Date.parse(song.added_at) - Date.parse(playlist.createdAt) < 10_000;
}

// Snapshot only the rows a refresh can change. Renames, folder moves and exports survive a confirmation.
const refreshBasis = (playlist) => JSON.stringify([playlist.origin, playlist.source, playlist.entries]);

class LibraryStore {
  #database;
  #clock;
  #closed = false;
  #listeners = new Set();
  #refreshPlans = new WeakMap();
  #held = null;
  #reading = null;
  #ahead = null;

  constructor(database, { clock = () => new Date() } = {}) {
    this.#database = database;
    this.#clock = clock;
    this.#ensureSaved();
  }

  #now() { return new Date(this.#clock()).toISOString(); }
  #open() { if (this.#closed) throw libraryError("library_closed", "The library is closed."); }
  // This connection's own writes leave its data version alone, so its surfaces hear of them here.
  #announce() { for (const listener of this.#listeners) { try { listener(); } catch { /* A surface's redraw can't undo the write. */ } } }
  #transaction(work, notify = true) {
    this.#open();
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#database.exec("COMMIT");
      if (notify) this.#announce();
      return result;
    } catch (error) {
      rollBack(this.#database);
      throw error;
    }
  }
  #ensureSaved() {
    const at = this.#now();
    this.#database.prepare(`INSERT OR IGNORE INTO library_playlists(playlist_id, folder_id, name, origin, source_json, position, created_at, updated_at)
      VALUES (?, NULL, 'Saved', 'listener', NULL, -1, ?, ?)`).run(SAVED_PLAYLIST_ID, at, at);
  }

  // Folders and playlists in one parent share one order, as the listener dragged them.
  #children(parentId) {
    const folders = this.#database.prepare(`SELECT folder_id AS id, position, 'folder' AS kind FROM library_folders WHERE parent_id IS ?`).all(parentId);
    const playlists = this.#database.prepare(`SELECT playlist_id AS id, position, 'playlist' AS kind FROM library_playlists
      WHERE folder_id IS ? AND playlist_id != ?`).all(parentId, SAVED_PLAYLIST_ID);
    return [...folders, ...playlists].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  }
  #renumber(parentId, order) {
    const folder = this.#database.prepare("UPDATE library_folders SET position = ? WHERE folder_id = ?");
    const playlist = this.#database.prepare("UPDATE library_playlists SET position = ? WHERE playlist_id = ?");
    order.forEach((node, index) => (node.kind === "folder" ? folder : playlist).run(index, node.id));
  }
  #requireFolder(id) {
    if (id === null) return null;
    const row = this.#database.prepare("SELECT folder_id, parent_id FROM library_folders WHERE folder_id = ?").get(id);
    if (!row) throw libraryError("library_folder_not_found", "That folder is not in the library.");
    return row;
  }
  #depth(folderId) {
    let depth = 0;
    for (let id = folderId; id !== null; depth += 1) id = this.#requireFolder(id).parent_id ?? null;
    return depth;
  }
  // How many levels a folder holds below itself, counting itself.
  #height(folderId) {
    const kids = this.#database.prepare("SELECT folder_id FROM library_folders WHERE parent_id = ?").all(folderId);
    return 1 + Math.max(0, ...kids.map((kid) => this.#height(kid.folder_id)));
  }
  #requirePlaylist(id) {
    const row = this.#database.prepare("SELECT playlist_id, folder_id, name FROM library_playlists WHERE playlist_id = ?").get(id);
    if (!row) throw libraryError("library_playlist_not_found", "That playlist is not in the library.");
    return row;
  }
  // Puts a node in a parent before a sibling, or last; the parent's order is written again.
  #place(node, parentId, beforeId) {
    const order = this.#children(parentId).filter((each) => !(each.id === node.id && each.kind === node.kind));
    const at = beforeId ? order.findIndex((each) => each.id === beforeId) : -1;
    order.splice(at < 0 ? order.length : at, 0, node);
    this.#renumber(parentId, order);
  }
  #touch(playlistId) {
    this.#database.prepare("UPDATE library_playlists SET updated_at = ? WHERE playlist_id = ?").run(this.#now(), playlistId);
  }

  /**
   * The tree the sidebar draws: folders, and playlists with their counts and a cover (the playlist's own from
   * where it was imported, else the first entry's artwork or the first made track, whose cover the window draws),
   * Saved among them.
   */
  view() {
    this.#open();
    const folders = this.#database.prepare("SELECT folder_id, parent_id, name, position FROM library_folders").all()
      .map((row) => ({ id: row.folder_id, parentId: row.parent_id ?? null, name: row.name, position: row.position }));
    const firsts = this.#database.prepare("SELECT made_id, refs_json FROM library_entries WHERE playlist_id = ? ORDER BY position LIMIT 8");
    const coverOf = (playlistId) => {
      for (const row of firsts.all(playlistId)) {
        if (row.made_id) return { made_id: row.made_id };
        const artwork = JSON.parse(row.refs_json || "{}").artwork_url;
        if (artwork) return { artwork_url: artwork };
      }
      return null;
    };

    const playlists = this.#database.prepare(`SELECT p.playlist_id, p.folder_id, p.name, p.origin, p.source_json, p.position, p.updated_at,
        (SELECT COUNT(*) FROM library_entries e WHERE e.playlist_id = p.playlist_id) AS count,
        (SELECT COUNT(*) FROM library_entries e WHERE e.playlist_id = p.playlist_id AND e.kind = 'made') AS made
      FROM library_playlists p`).all()
      .map((row) => {
        const source = row.source_json ? JSON.parse(row.source_json) : null;
        return { id: row.playlist_id, folderId: row.folder_id ?? null, name: row.name, origin: row.origin, position: row.position,
          updatedAt: row.updated_at, count: row.count, made: row.made, cover: source?.cover ? { artwork_url: source.cover } : coverOf(row.playlist_id),
          linked: linkedSource(row.origin, source), ...(row.playlist_id === SAVED_PLAYLIST_ID ? { saved: true } : {}) };
      });
    return { folders, playlists };
  }

  hasPlaylist(id) {
    this.#open();
    return Boolean(this.#database.prepare("SELECT 1 FROM library_playlists WHERE playlist_id = ?").get(String(id ?? "")));
  }

  /** Where a playlist came from, or null. */
  playlistSource(id) {
    this.#open();
    const row = this.#database.prepare("SELECT source_json FROM library_playlists WHERE playlist_id = ?").get(String(id ?? ""));
    return row?.source_json ? JSON.parse(row.source_json) : null;
  }

  /** One playlist with its entries in order, or null. An album, artist, made or search id reads a collection. */
  playlist(id) {
    this.#open();
    return isCollectionId(id) ? this.#gathered(String(id)) : finish(this.#playlistSteps(id));
  }

  /** The same, read in short parts, so that one of tens of thousands of songs holds nothing up. Null once the library closes. */
  async readPlaylist(id) {
    if (isCollectionId(id)) {
      await this.readAhead();
      return this.#closed ? null : this.playlist(id);
    }
    // A write starts it over; where writes keep coming, it is read at once.
    for (let starts = 0; starts < 5; starts += 1) {
      const version = this.#version();
      const steps = this.#playlistSteps(id);
      while (this.#version() === version) {
        for (const until = performance.now() + PART_MS; performance.now() < until;) {
          const { done, value } = steps.next();
          if (done) return value;
        }
        await nextTurn();
        if (this.#closed) return null;
      }
    }
    return this.playlist(id);
  }

  *#playlistSteps(id) {
    const row = this.#database.prepare("SELECT * FROM library_playlists WHERE playlist_id = ?").get(String(id ?? ""));
    if (!row) return null;
    const entries = [];
    for (const rows of this.#pagesOf(row.playlist_id)) {
      for (const each of rows) entries.push(entryOf(each));
      yield;
    }
    const exports = this.#database.prepare("SELECT provider, remote_id, url, count, signature, exported_at FROM library_exports WHERE playlist_id = ? ORDER BY provider")
      .all(row.playlist_id).map((copy) => ({ provider: copy.provider, id: copy.remote_id, url: copy.url ?? null, count: copy.count,
        signature: copy.signature ?? null, exportedAt: copy.exported_at }));
    const source = row.source_json ? JSON.parse(row.source_json) : null;
    return { id: row.playlist_id, folderId: row.folder_id ?? null, name: row.name, origin: row.origin, linked: linkedSource(row.origin, source),
      ...(source ? { source } : {}), createdAt: row.created_at, updatedAt: row.updated_at,
      ...(row.playlist_id === SAVED_PLAYLIST_ID ? { saved: true } : {}), ...(exports.length ? { exports } : {}), entries };
  }

  /** The entries with these ids, in the order asked for, wherever they are kept. One no longer kept is left out. */
  entries(ids) {
    this.#open();
    const read = this.#database.prepare("SELECT * FROM library_entries WHERE entry_id = ?");
    return ids.map((id) => read.get(String(id))).filter(Boolean).map(entryOf);
  }

  /** A page of every song and made track the library holds, each once: Saved first, then the playlists in their order. */
  async songs(offset, limit) {
    await this.readAhead();
    if (this.#closed) return { entries: [], total: 0 };
    const { entries } = this.#holdings();
    return { entries: entries.slice(offset, offset + limit).map(({ playlist_ids, ...entry }) => ({ ...entry, refs: { ...entry.refs } })), total: entries.length };
  }

  /** The songs of a playlist that are these files of the listener's own (refs.local_id), without reading the rest of it. */
  entriesOfFiles(playlistId, localIds) {
    this.#open();
    return this.#database.prepare(`SELECT * FROM library_entries WHERE playlist_id = ? AND kind = 'song'
      AND json_extract(refs_json, '$.local_id') IN (SELECT value FROM json_each(?))`).all(playlistId, JSON.stringify(localIds)).map(entryOf);
  }

  // What the library holds, read again only when it changed here or in another window: a long one takes
  // a while to read, and the wall, an album, a search and a conversation each ask for it.
  #holdings() {
    this.#open();
    const version = this.#version();
    if (this.#held?.version !== version) this.#hold(version, finish(this.#readingOf(version)));
    return this.#held;
  }
  #version() { return `${this.dataVersion()}|${this.#database.prepare("SELECT total_changes() AS changes").get().changes}`; }
  #hold(version, held) {
    this.#held = { version, ...held };
    this.#reading = null;
  }
  // The read of this version that is under way, or a new one. A write starts it over.
  #readingOf(version) {
    if (this.#reading?.version !== version) this.#reading = { version, steps: this.#read() };
    return this.#reading.steps;
  }

  /**
   * Reads the library's albums and artists in short parts, so that a large library holds nothing up. What asks for
   * them afterwards finds them read, until the next write.
   */
  readAhead() {
    return this.#ahead ??= this.#readInParts().finally(() => { this.#ahead = null; });
  }
  async #readInParts() {
    let version = null;
    for (let starts = 0; !this.#closed;) {
      const now = this.#version();
      if (this.#held?.version === now) return;
      // Something that keeps writing would start it over forever, so then it is read at once.
      if (now !== version && (starts += 1) > 20) { this.#holdings(); return; }
      version = now;
      const steps = this.#readingOf(version);
      for (const until = performance.now() + PART_MS; performance.now() < until;) {
        const { done, value } = steps.next();
        if (done) { this.#hold(version, value); return; }
      }
      await nextTurn();
    }
  }

  // Every song and made track, the albums and artists they come from (each with its songs), and the collection.
  *#read() {
    const entries = yield* this.#everything();
    const leadArtist = yield* artistNaming(entries);
    const albumOf = yield* albumNaming(entries, leadArtist);
    const albumSongs = new Map();
    const artistSongs = new Map();
    // The songs of every edition of an album, and the ids an album or an artist could have gone by, with the one it goes by now.
    const editions = new Map();
    const families = new Map();
    const formerIds = new Map();
    const albums = [];
    const artists = [];
    // The first song names an album or an artist, and the first cover is its cover. A caller shares these, so they are frozen.
    const sleeve = (id, songs, name) => {
      const artwork = songs.find((entry) => entry.refs?.artwork_url)?.refs.artwork_url;
      return Object.freeze({ id, ...name, count: songs.length, cover: artwork ? Object.freeze({ artwork_url: artwork }) : null });
    };
    const file = (songs, id, entry) => { const held = songs.get(id); if (held) held.push(entry); else songs.set(id, [entry]); };
    const keepFormer = (id, now) => { if (!formerIds.has(id)) formerIds.set(id, now); };
    for (const entry of entries) {
      yield;
      if (entry.kind !== "song") continue;
      const artist = leadArtist(entry.artist_credit);
      const artistId = `artist:${fold(artist)}`;
      if (artist) file(artistSongs, artistId, entry);
      const album = albumOf(entry);
      if (album) {
        file(albumSongs, album.id, entry);
        const named = `${album.id}|${entry.album}`;
        if (!families.has(named)) families.set(named, albumFamily({ ...album, name: entry.album }));
        file(editions, families.get(named), entry);
      }
      const billed = billedArtist(entry.artist_credit);
      for (const name of [...creditNames(billed).map((each) => each.name), billed]) {
        keepFormer(`artist:${fold(name)}`, artistId);
        if (album) keepFormer(`album:${fold(entry.album)}|${fold(name)}`, album.id);
      }
    }
    for (const [id, songs] of albumSongs) { yield; albums.push(sleeve(id, songs, { name: songs[0].album, artist: albumOf(songs[0]).artist })); }
    for (const [id, songs] of artistSongs) { yield; artists.push(sleeve(id, songs, { name: leadArtist(songs[0].artist_credit) })); }
    const byName = (a, b) => a.name.localeCompare(b.name);
    yield;
    albums.sort(byName);
    yield;
    artists.sort(byName);
    const made = entries.filter((entry) => entry.kind === "made");
    const collection = Object.freeze({
      songs: entries.length - made.length,
      albums: Object.freeze(albums),
      artists: Object.freeze(artists),
      made: Object.freeze({ id: MADE_COLLECTION_ID, count: made.length, cover: made.length ? Object.freeze({ made_id: made.at(-1).made_id }) : null }),
    });
    return { entries, leadArtist, albumOf, albumSongs, artistSongs, editions, formerIds, collection, words: null };
  }

  // A playlist's rows in order, a page at a time.
  *#pagesOf(playlistId) {
    const page = this.#database.prepare(`SELECT * FROM library_entries WHERE playlist_id = ? AND (position, added_at, entry_id) > (?, ?, ?)
      ORDER BY position, added_at, entry_id LIMIT 200`);
    for (let last = { position: Number.MIN_SAFE_INTEGER, added_at: "", entry_id: "" }; last;) {
      const rows = page.all(playlistId, last.position, last.added_at, last.entry_id);
      if (rows.length) yield rows;
      last = rows.length === 200 ? rows.at(-1) : null;
    }
  }

  // Every song and made track in the library once, read across all its playlists: Saved first, then the playlists in
  // their order, so a song kept in several places is the one Saved holds. Each entry keeps the playlist it came from.
  *#everything() {
    const seen = new LibraryRecordings();
    const entries = [];
    for (const { playlist_id: playlistId } of this.#database.prepare("SELECT playlist_id FROM library_playlists ORDER BY position, playlist_id").all()) {
      for (const rows of this.#pagesOf(playlistId)) {
        for (const row of rows) {
          yield;
          const entry = { ...entryOf(row), playlist_id: playlistId };
          const kept = playlistId === SAVED_PLAYLIST_ID ? seen.register(entry) : seen.keep(entry);
          if (kept === entry) entries.push(entry);
          if (!(kept.playlist_ids ??= []).includes(playlistId)) kept.playlist_ids.push(playlistId);
        }
      }
    }
    return entries;
  }

  /**
   * The library by what it holds rather than how it is filed: the albums and artists its songs come from, and the
   * tracks Moondog made, for the room's library face. Each opens as a playlist of its own (`playlist(id)`), read only.
   * The same library gives the same frozen object. sampleAlbums adds a few real titles to the albums it names.
   */
  collection({ sampleAlbums } = {}) {
    const { collection, albumSongs } = this.#holdings();
    if (!sampleAlbums) return collection;
    return { ...collection, albums: collection.albums.map((album) => (sampleAlbums.has(album.id)
      ? { ...album, saved_songs: albumSongs.get(album.id).slice(0, 3).map((entry) => entry.title) } : album)) };
  }

  /**
   * What the music map is drawn from: every artist with its songs and albums, most held first, and for each artist
   * the artists it shares playlists with (Map(id -> Map(id -> shared playlists))). Saved is not a playlist here:
   * everything the listener keeps is in it, so it says nothing about what belongs together.
   */
  mapArtists() {
    const { artists, albums } = this.collection();
    const albumsOf = new Map();
    for (const album of albums) { const key = `artist:${fold(album.artist)}`; albumsOf.set(key, (albumsOf.get(key) ?? 0) + 1); }
    const rows = this.#database.prepare("SELECT playlist_id, artist_credit FROM library_entries WHERE kind = 'song' AND playlist_id != ?").all(SAVED_PLAYLIST_ID);
    const { leadArtist } = this.#holdings();
    const filed = new Map();
    for (const row of rows) {
      const artist = leadArtist(row.artist_credit);
      if (!artist) continue;
      if (!filed.has(row.playlist_id)) filed.set(row.playlist_id, new Set());
      filed.get(row.playlist_id).add(`artist:${fold(artist)}`);
    }
    const together = new Map();
    for (const held of filed.values()) {
      // A playlist of everything says as little as Saved does.
      if (held.size < 2 || held.size > 60) continue;
      for (const a of held) for (const b of held) {
        if (a === b) continue;
        if (!together.has(a)) together.set(a, new Map());
        together.get(a).set(b, (together.get(a).get(b) ?? 0) + 1);
      }
    }
    return {
      artists: artists.map((artist) => ({ id: artist.id, name: artist.name, songs: artist.count, albums: albumsOf.get(artist.id) ?? 0 }))
        .sort((a, b) => b.songs - a.songs || a.name.localeCompare(b.name)),
      together,
    };
  }

  /** The music map as it was last kept, or null. */
  map() {
    this.#open();
    const row = this.#database.prepare("SELECT map_json FROM library_map WHERE map_id = 1").get();
    return row ? row.map_json : null;
  }

  /** Keeps the music map. It tells no surface: the map changes only when the caller made it change. */
  saveMap(map) {
    return this.#transaction(() => {
      this.#database.prepare(`INSERT INTO library_map(map_id, map_json, updated_at) VALUES (1, ?, ?)
        ON CONFLICT(map_id) DO UPDATE SET map_json = excluded.map_json, updated_at = excluded.updated_at`).run(JSON.stringify(map), this.#now());
    }, false);
  }

  // A collection the face opens: an album, an artist, the made tracks, or a search, shaped as a playlist without a
  // place of its own. Its entries keep their real ids, so playing, keeping and copying them work as from a playlist.
  #gathered(id) {
    const held = this.#holdings();
    const { entries, leadArtist, albumOf, albumSongs, artistSongs, editions } = held;
    // Callers get entries of their own. Only an album says which playlists its songs are in.
    const own = ({ playlist_ids, ...entry }) => ({ ...entry, refs: { ...entry.refs } });
    const ownOfAlbum = (entry) => ({ ...own(entry), playlist_ids: [...entry.playlist_ids] });
    if (id === MADE_COLLECTION_ID) {
      return { id, name: "Made by Moondog", collection: "made", entries: entries.filter((entry) => entry.kind === "made").reverse().map(own) };
    }
    if (id.startsWith("album:")) {
      const found = (albumSongs.get(id) ?? []).map(ownOfAlbum);
      if (!found.length) return this.#renamed(id);
      const album = { id, name: found[0].album, artist: albumOf(found[0]).artist, collection: "album", entries: found };
      // A title-only save can refer to a song on a named edition. Share provenance only
      // for unambiguous matches, without changing either recording or its playlist.
      const family = albumFamily(album);
      const siblings = editions.get(family).filter((entry) => albumOf(entry).id !== id);
      // A catalog track may only have been kept on a sibling edition. Keep the
      // recording id as evidence for the open album, never add it to its saved rows.
      if (siblings.length) album.relatedSources = Object.fromEntries(siblings.filter(entry => entry.refs.apple_music_id)
        .map(entry => [entry.refs.apple_music_id, entry.playlist_ids]));
      for (const entry of found) {
        const matches = siblings.filter(other => songNameKey(other) === songNameKey(entry) && compatibleRecordings(entry, other));
        if (matches.length === 1 && found.filter(other => songNameKey(other) === songNameKey(entry)).length === 1) {
          entry.playlist_ids = [...new Set([...entry.playlist_ids, ...matches[0].playlist_ids])];
        }
      }
      return album;
    }
    if (id.startsWith("artist:")) {
      const found = artistSongs.get(id) ?? [];
      if (!found.length) return this.#renamed(id);
      // Album by album, then the loose songs, each in the order it was kept.
      const ordered = [...found].sort((a, b) => (a.album ? 0 : 1) - (b.album ? 0 : 1) || String(a.album ?? "").localeCompare(String(b.album ?? "")));
      return { id, name: leadArtist(found[0].artist_credit), collection: "artist", entries: ordered.map(own) };
    }
    if (id.startsWith("search:")) {
      const words = fold(id.slice(7)).split(" ").filter(Boolean);
      if (!words.length) return null;
      held.words ??= entries.map((entry) => foldText(`${entry.title} ${entry.artist_credit} ${entry.album ?? ""}`));
      const found = entries.filter((_entry, index) => words.every((word) => held.words[index].includes(word))).slice(0, SEARCH_LIMIT).map(own);
      return { id, name: id.slice(7), collection: "search", entries: found };
    }
    return null;
  }

  // An id kept in a conversation can name an artist by less or more of the credit than the library reads now.
  #renamed(id) {
    const now = this.currentCollectionId(id);
    return now ? { ...this.#gathered(now), id } : null;
  }

  /** The id an album or an artist goes by now, for an id kept while its credit was read another way; null when it is gone. */
  currentCollectionId(id) {
    const { albumSongs, artistSongs, formerIds } = this.#holdings();
    return albumSongs.has(id) || artistSongs.has(id) ? id : formerIds.get(id) ?? null;
  }

  /** Playlists whose names hold the words, best first, for the agent and the terminal. */
  findPlaylists(query, { limit = 8 } = {}) {
    const wanted = fold(query);
    const { playlists } = this.view();
    if (!wanted) return playlists.slice(0, limit);
    const scored = playlists.map((playlist) => {
      const name = fold(playlist.saved ? "saved" : playlist.name);
      return { playlist, score: name === wanted ? 3 : name.startsWith(wanted) ? 2 : name.includes(wanted) || wanted.includes(name) ? 1 : 0 };
    }).filter((each) => each.score > 0);
    return scored.sort((a, b) => b.score - a.score || b.playlist.updatedAt.localeCompare(a.playlist.updatedAt)).slice(0, limit).map((each) => each.playlist);
  }

  /** Makes a folder, or renames or moves one. Moving keeps it within MAX_DEPTH and never inside itself. */
  saveFolder({ id, name, parentId, beforeId } = {}) {
    return this.#transaction(() => {
      const parent = parentId === undefined ? undefined : parentId === null ? null : cleanId(parentId, "Folder");
      if (!id) {
        const folderName = cleanText(name, 80, "Folder name");
        const under = parent ?? null;
        if (under !== null && this.#depth(under) >= MAX_DEPTH) throw libraryError("library_too_deep", `Folders go ${MAX_DEPTH} levels deep at most.`);
        if (under !== null) this.#requireFolder(under);
        const folderId = randomUUID();
        this.#database.prepare("INSERT INTO library_folders(folder_id, parent_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)")
          .run(folderId, under, folderName, 1e9, this.#now());
        this.#place({ id: folderId, kind: "folder" }, under, beforeId ?? null);
        return { id: folderId, parentId: under, name: folderName };
      }
      const folderId = cleanId(id, "Folder");
      const current = this.#requireFolder(folderId);
      if (name !== undefined) this.#database.prepare("UPDATE library_folders SET name = ? WHERE folder_id = ?").run(cleanText(name, 80, "Folder name"), folderId);
      if (parent !== undefined || beforeId !== undefined) {
        const under = parent === undefined ? current.parent_id ?? null : parent;
        for (let at = under; at !== null; at = this.#requireFolder(at).parent_id ?? null) {
          if (at === folderId) throw libraryError("library_folder_cycle", "A folder can't go inside itself.");
        }
        if ((under === null ? 0 : this.#depth(under)) + this.#height(folderId) > MAX_DEPTH) {
          throw libraryError("library_too_deep", `Folders go ${MAX_DEPTH} levels deep at most.`);
        }
        this.#database.prepare("UPDATE library_folders SET parent_id = ? WHERE folder_id = ?").run(under, folderId);
        this.#place({ id: folderId, kind: "folder" }, under, beforeId ?? null);
        if ((current.parent_id ?? null) !== under) this.#renumber(current.parent_id ?? null, this.#children(current.parent_id ?? null));
      }
      const row = this.#requireFolder(folderId);
      return { id: folderId, parentId: row.parent_id ?? null };
    });
  }

  /** Deletes a folder; what it held moves up into its parent, in its place, so nothing is lost. */
  deleteFolder(id) {
    return this.#transaction(() => {
      const folderId = cleanId(id, "Folder");
      const folder = this.#requireFolder(folderId);
      const parent = folder.parent_id ?? null;
      const held = this.#children(folderId);
      this.#database.prepare("UPDATE library_folders SET parent_id = ? WHERE parent_id = ?").run(parent, folderId);
      this.#database.prepare("UPDATE library_playlists SET folder_id = ? WHERE folder_id = ?").run(parent, folderId);
      const order = this.#children(parent).filter((node) => !held.some((each) => each.id === node.id));
      const at = order.findIndex((node) => node.id === folderId);
      order.splice(at, 1, ...held);
      this.#database.prepare("DELETE FROM library_folders WHERE folder_id = ?").run(folderId);
      this.#renumber(parent, order);
      return { deleted: true, moved: held.length };
    });
  }

  /** Makes a playlist, optionally with entries, or renames or moves one. */
  savePlaylist({ id, name, folderId, beforeId, origin, source, entries, addedBy = "listener" } = {}) {
    return this.#transaction(() => {
      const folder = folderId === undefined ? undefined : folderId === null ? null : cleanId(folderId, "Folder");
      if (folder) this.#requireFolder(folder);
      if (!id) {
        const playlistId = randomUUID();
        const at = this.#now();
        const kept = ORIGINS.has(origin) ? origin : "listener";
        this.#database.prepare(`INSERT INTO library_playlists(playlist_id, folder_id, name, origin, source_json, position, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(playlistId, folder ?? null, cleanText(name, 120, "Playlist name"), kept,
          source && typeof source === "object" ? JSON.stringify(source).slice(0, 2000) : null, 1e9, at, at);
        this.#place({ id: playlistId, kind: "playlist" }, folder ?? null, beforeId ?? null);
        const by = linkedSource(kept, source) ? "source" : addedBy;
        const added = entries?.length ? this.#add(playlistId, entries, { addedBy: by }) : { added: 0, already: 0 };
        return { id: playlistId, ...added };
      }
      const playlistId = cleanId(id, "Playlist");
      const current = this.#requirePlaylist(playlistId);
      if (name !== undefined) {
        if (playlistId === SAVED_PLAYLIST_ID) throw libraryError("library_saved_fixed", "Saved keeps its name.");
        this.#database.prepare("UPDATE library_playlists SET name = ? WHERE playlist_id = ?").run(cleanText(name, 120, "Playlist name"), playlistId);
        this.#touch(playlistId);
      }
      if (folder !== undefined || beforeId !== undefined) {
        if (playlistId === SAVED_PLAYLIST_ID) throw libraryError("library_saved_fixed", "Saved stays at the top.");
        const under = folder === undefined ? current.folder_id ?? null : folder;
        this.#database.prepare("UPDATE library_playlists SET folder_id = ? WHERE playlist_id = ?").run(under, playlistId);
        this.#place({ id: playlistId, kind: "playlist" }, under, beforeId ?? null);
        if ((current.folder_id ?? null) !== under) this.#renumber(current.folder_id ?? null, this.#children(current.folder_id ?? null));
      }
      return { id: playlistId };
    });
  }

  /**
   * Keeps the listener's whole library from one service as a collection of its own, apart from Saved: its songs
   * fill the library's albums and artists, and Saved stays what the listener saved here. Reading it again changes
   * the collection to what the service holds now: a song still there keeps its entry, a new one is added, one
   * that left is removed. A song the listener put in the collection themselves stays.
   */
  saveSourceLibrary(provider, songs, options) {
    const { incoming, ...result } = this.#transaction(() => {
      const work = this.#sourceLibrary(provider, songs, options);
      for (;;) { const { done, value } = work.next(); if (done) return value; }
    });
    const leadArtist = artistNamer(incoming);
    const albums = new Set(incoming.filter((entry) => entry.album).map((entry) => `${fold(entry.album)}|${fold(leadArtist(entry.artist_credit))}`));
    return { ...result, albums: albums.size };
  }

  /**
   * The same, for a library large enough that one write would hold every window up: it is written in short parts,
   * with a wait between them, and the library's surfaces hear of it at the end. When something else writes to the
   * library meanwhile, the rest is written at once, from what is there then.
   */
  async fillSourceLibrary(provider, songs, options, wait) {
    const work = this.#sourceLibrary(provider, songs, options);
    const playlist = this.#database.prepare("SELECT 1 FROM library_playlists WHERE playlist_id = ?");
    let version = null;
    for (;;) {
      const part = this.#transaction(() => {
        if (version !== null && (this.dataVersion() !== version || !playlist.get(sourceLibraryId(provider)))) return null;
        version = this.dataVersion();
        return work.next();
      }, false);
      if (!part) { this.saveSourceLibrary(provider, songs, options); return; }
      if (part.done) break;
      await wait();
    }
    this.#announce();
  }

  // Yields every few milliseconds, where what is written so far can stand on its own.
  *#sourceLibrary(provider, songs, { name, complete = true, partMs = PART_MS } = {}) {
    if (!Object.hasOwn(SOURCE_REF, provider)) throw libraryError("library_invalid", "That service has no library to keep.");
    if (!Array.isArray(songs)) throw libraryError("library_invalid", "The source must supply a list of songs.");
    let since = performance.now();
    const due = () => performance.now() - since > partMs;
    const playlistId = sourceLibraryId(provider);
    const at = this.#now();
    const source = JSON.stringify({ provider, kind: "library", read_at: at });
    if (this.#database.prepare("SELECT 1 FROM library_playlists WHERE playlist_id = ?").get(playlistId)) {
      this.#database.prepare("UPDATE library_playlists SET source_json = ? WHERE playlist_id = ?").run(source, playlistId);
    } else {
      this.#database.prepare(`INSERT INTO library_playlists(playlist_id, folder_id, name, origin, source_json, position, created_at, updated_at)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`).run(playlistId, cleanText(name, 120, "Playlist name"), provider, source, 1e9, at, at);
      this.#place({ id: playlistId, kind: "playlist" }, null, null);
    }
    const keyOf = (entry) => JSON.stringify([entry.refs?.[SOURCE_REF[provider]] ?? "", nameKey(entry.title), nameKey(entry.artist_credit), nameKey(entry.album ?? "")]);
    const incoming = new Map();
    let unreadable = 0;
    for (const song of songs.slice(0, provider === "local" ? MAX_LOCAL_LIBRARY : MAX_SOURCE_LIBRARY)) {
      try {
        const entry = normalizeLibraryEntry({ ...song, kind: "song" });
        const key = keyOf(entry);
        if (!incoming.has(key)) incoming.set(key, entry);
      } catch (error) {
        if (error.code !== "library_invalid") throw error;
        unreadable += 1;
      }
      if (due()) { yield; since = performance.now(); }
    }
    const held = new Map();
    const own = [];
    const rows = [];
    const page = this.#database.prepare("SELECT * FROM library_entries WHERE playlist_id = ? AND (position, entry_id) > (?, ?) ORDER BY position, entry_id LIMIT 500");
    for (let last = { position: -1, entry_id: "" }; last;) {
      const some = page.all(playlistId, last.position, last.entry_id);
      for (const row of some) {
        rows.push(row);
        if (row.added_by !== "source") { own.push(row); continue; }
        const key = keyOf(entryOf(row));
        if (!held.has(key)) held.set(key, row);
      }
      last = some.at(-1);
      if (due()) { yield; since = performance.now(); }
    }
    const kept = new Set();
    const update = this.#database.prepare("UPDATE library_entries SET title = ?, artist_credit = ?, album = ?, isrc = ?, refs_json = ? WHERE entry_id = ?");
    const move = this.#database.prepare("UPDATE library_entries SET position = ? WHERE entry_id = ?");
    const insert = this.#database.prepare(`INSERT INTO library_entries(entry_id, playlist_id, position, kind, title, artist_credit, album, isrc, made_id, refs_json, added_by, added_at)
      VALUES (?, ?, ?, 'song', ?, ?, ?, ?, NULL, ?, 'source', ?)`);
    let position = 0;
    const place = (row) => { if (row.position !== position) move.run(position, row.entry_id); position += 1; };
    let added = 0;
    for (const [key, entry] of incoming) {
      const row = held.get(key);
      if (row) {
        const refs = JSON.stringify({ ...JSON.parse(row.refs_json || "{}"), ...entry.refs });
        // The key leaves out capitals, accents and punctuation, so the names can still differ.
        const isrc = entry.isrc ?? row.isrc;
        if (refs !== row.refs_json || row.title !== entry.title || row.artist_credit !== entry.artist_credit || row.album !== entry.album || row.isrc !== isrc) {
          update.run(entry.title, entry.artist_credit, entry.album, isrc, refs, row.entry_id);
        }
        kept.add(row.entry_id);
        place(row);
      } else {
        insert.run(randomUUID(), playlistId, position, entry.title, entry.artist_credit, entry.album, entry.isrc, JSON.stringify(entry.refs), at);
        position += 1;
        added += 1;
      }
      if (due()) { yield; since = performance.now(); }
    }
    // A reading that did not reach the end says nothing about the songs it did not reach; they stay.
    let removed = 0;
    const remove = this.#database.prepare("DELETE FROM library_entries WHERE entry_id = ?");
    for (const row of rows) {
      if (row.added_by !== "source" || kept.has(row.entry_id)) continue;
      if (complete) { remove.run(row.entry_id); removed += 1; } else place(row);
      if (due()) { yield; since = performance.now(); }
    }
    for (const row of own) place(row);
    this.#touch(playlistId);
    if (provider === "local") this.#renameFiles(playlistId, incoming.values());
    return { incoming: [...incoming.values()], playlist_id: playlistId, songs: incoming.size, added, removed, kept: kept.size, unreadable, complete: complete === true };
  }

  // The listener's own files are named by their tags, so a file that was tagged anew has its new names in every
  // playlist it is in. A song that a service named keeps the service's.
  #renameFiles(playlistId, songs) {
    const copies = this.#database.prepare("SELECT * FROM library_entries WHERE playlist_id != ? AND kind = 'song' AND refs_json LIKE '%\"local_id\"%'").all(playlistId);
    if (!copies.length) return;
    const files = new Map();
    for (const song of songs) files.set(song.refs.local_id, song);
    const rename = this.#database.prepare("UPDATE library_entries SET title = ?, artist_credit = ?, album = ?, isrc = ?, refs_json = ? WHERE entry_id = ?");
    for (const row of copies) {
      const held = JSON.parse(row.refs_json);
      const file = files.get(held.local_id);
      if (!file || Object.entries(SOURCE_REF).some(([service, ref]) => service !== "local" && held[ref])) continue;
      const refs = JSON.stringify(file.refs);
      if (row.title === file.title && row.artist_credit === file.artist_credit && row.album === file.album && row.isrc === file.isrc && row.refs_json === refs) continue;
      rename.run(file.title, file.artist_credit, file.album, file.isrc, refs, row.entry_id);
    }
  }

  deletePlaylist(id) {
    return this.#transaction(() => {
      const playlistId = cleanId(id, "Playlist");
      if (playlistId === SAVED_PLAYLIST_ID) throw libraryError("library_saved_fixed", "Saved can't be deleted.");
      const current = this.#requirePlaylist(playlistId);
      this.#database.prepare("DELETE FROM library_entries WHERE playlist_id = ?").run(playlistId);
      this.#database.prepare("DELETE FROM library_playlists WHERE playlist_id = ?").run(playlistId);
      this.#renumber(current.folder_id ?? null, this.#children(current.folder_id ?? null));
      return { deleted: true };
    });
  }

  #add(playlistId, entries, { addedBy = "listener", beforeId = null, repeats = true } = {}) {
    const list = (Array.isArray(entries) ? entries : [entries]).map(normalizeLibraryEntry);
    // Saved holds each song once; a playlist may hold one twice, as a set can.
    const saved = playlistId === SAVED_PLAYLIST_ID;
    const once = saved || !repeats;
    const rows = this.#database.prepare(`SELECT ${once ? "*" : "entry_id"} FROM library_entries WHERE playlist_id = ? ORDER BY position`).all(playlistId);
    const known = new LibraryRecordings();
    if (once) for (const row of rows) known.register(entryOf(row));
    const fresh = [];
    let already = 0;
    for (const entry of list) {
      const kept = once ? known.keep(entry) : entry;
      if (kept !== entry) {
        already++;
        if (saved && kept.id && entry.kind === "song") this.#database.prepare("UPDATE library_entries SET refs_json = ?, album = ?, isrc = ? WHERE entry_id = ?")
          .run(JSON.stringify(kept.refs), kept.album ?? null, kept.isrc ?? null, kept.id);
        continue;
      }
      fresh.push(entry);
    }
    if (rows.length + fresh.length > MAX_ENTRIES) throw libraryError("library_full", `A playlist holds up to ${MAX_ENTRIES} entries.`);
    const by = ADDERS.has(addedBy) ? addedBy : "listener";
    const at = this.#now();
    const insert = this.#database.prepare(`INSERT INTO library_entries(entry_id, playlist_id, position, kind, title, artist_credit, album, isrc, made_id, refs_json, added_by, added_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const ids = fresh.map((entry) => {
      const entryId = randomUUID();
      insert.run(entryId, playlistId, 1e9, entry.kind, entry.title, entry.artist_credit, entry.album, entry.isrc, entry.made_id, JSON.stringify(entry.refs), by, at);
      return entryId;
    });
    // Saved shows the newest first; a playlist adds at the end, or before the entry it was dropped on.
    const order = rows.map((row) => row.entry_id);
    const before = beforeId ? order.indexOf(beforeId) : -1;
    if (saved && !beforeId) order.unshift(...ids);
    else order.splice(before < 0 ? order.length : before, 0, ...ids);
    this.#renumberEntries(order);
    this.#touch(playlistId);
    return { added: ids.length, already, entry_ids: ids };
  }
  #renumberEntries(order) {
    const update = this.#database.prepare("UPDATE library_entries SET position = ? WHERE entry_id = ?");
    order.forEach((entryId, index) => update.run(index, entryId));
  }

  /** Adds songs or made tracks to a playlist (Saved when none is named). Without repeats, one it already has is left out. */
  addEntries(playlistId = SAVED_PLAYLIST_ID, entries, { addedBy = "listener", beforeId = null, repeats = true } = {}) {
    return this.#transaction(() => {
      const id = cleanId(playlistId ?? SAVED_PLAYLIST_ID, "Playlist");
      this.#requirePlaylist(id);
      return { playlist_id: id, ...this.#add(id, entries, { addedBy, beforeId, repeats }) };
    });
  }

  removeEntries(playlistId, entryIds) {
    return this.#transaction(() => {
      const id = cleanId(playlistId, "Playlist");
      this.#requirePlaylist(id);
      const remove = this.#database.prepare("DELETE FROM library_entries WHERE playlist_id = ? AND entry_id = ?");
      const removed = (Array.isArray(entryIds) ? entryIds : [entryIds]).reduce((count, entryId) => count + remove.run(id, String(entryId)).changes, 0);
      this.#renumberEntries(this.#database.prepare("SELECT entry_id FROM library_entries WHERE playlist_id = ? ORDER BY position").all(id).map((row) => row.entry_id));
      this.#touch(id);
      return { removed };
    });
  }

  /** Read-only. Keep the returned plan until the listener confirms its summary. */
  previewPlaylistRefresh(playlistId, { entries, total, complete, source } = {}) {
    const playlist = this.playlist(playlistId);
    if (!playlist?.linked || source?.provider !== playlist.source.provider || String(source.id) !== String(playlist.source.id)) {
      throw libraryError("playlist_not_linked", "This playlist has no matching source link.");
    }
    if (!Array.isArray(entries)) throw libraryError("library_invalid", "The source must supply a list of songs.");
    const knownTotal = Number.isSafeInteger(total) && total >= 0;
    let unreadable = knownTotal ? Math.max(0, total - entries.length) : 0;
    const incoming = [];
    for (const row of entries) {
      try {
        if (row?.kind && row.kind !== "song") { unreadable += 1; continue; }
        incoming.push(normalizeLibraryEntry(row));
      } catch (error) {
        if (error.code !== "library_invalid") throw error;
        unreadable += 1;
      }
    }
    const partial = complete === false || !knownTotal || total !== entries.length || unreadable > 0;
    if (incoming.length > MAX_ENTRIES) throw libraryError("library_full", `A playlist holds up to ${MAX_ENTRIES} entries.`);
    const existing = playlist.entries.filter((song) => song.kind === "song");
    const { matched, unmatched } = matchRefreshSongs(existing, incoming, source.provider);
    // A song the listener (or Moondog) added here stays when the source lacks it, in its place like a made track.
    const marked = playlist.entries.some((row) => row.added_by === "source");
    const own = new Set([...unmatched].filter((song) => !fromLink(song, playlist, marked)));
    const updates = [];
    const songs = incoming.map((song, index) => {
      const local = matched[index];
      if (!local || partial) return local ?? song;
      const merged = mergeRefreshSong(local, song);
      if (merged !== local) updates.push(merged);
      return merged;
    });
    const fresh = songs.filter((song) => !song.id);
    const remove = partial ? [] : [...unmatched].filter((song) => !own.has(song)).map((song) => song.id);
    const made = playlist.entries.length - existing.length;
    // Made tracks retain their place among the catalog rows as far as the new source order allows.
    const order = [];
    if (partial) order.push(...playlist.entries, ...fresh);
    else {
      let index = 0;
      for (const local of playlist.entries) {
        if (local.kind === "made" || own.has(local)) order.push(local);
        else if (index < songs.length) order.push(songs[index++]);
      }
      order.push(...songs.slice(index));
    }
    if (order.length > MAX_ENTRIES) throw libraryError("library_full", `A playlist holds up to ${MAX_ENTRIES} entries.`);
    const removed = new Set(remove);
    const survivors = playlist.entries.filter((row) => !removed.has(row.id)).map((row) => row.id);
    const reordered = order.filter((row) => row.id).some((row, index) => row.id !== survivors[index]);
    const cover = typeof source.cover === "string" && source.cover.length <= 2000 && source.cover.trim() && source.cover !== playlist.source.cover ? source.cover : null;
    const changed = Boolean(fresh.length || remove.length || reordered || updates.length || cover);
    const summary = Object.freeze({ added: fresh.length, removed: remove.length, kept: incoming.length - fresh.length, made, own: own.size, reordered, partial, unreadable, changed });
    const plan = Object.freeze({ summary });
    this.#refreshPlans.set(plan, { id: playlist.id, basis: refreshBasis(playlist), order, fresh, remove, updates, cover });
    return plan;
  }

  /** Apply exactly the approved change while holding the SQLite write lock. */
  applyPlaylistRefresh(plan) {
    const edit = this.#refreshPlans.get(plan);
    const stale = () => libraryError("playlist_refresh_stale", "The playlist changed. Preview its refresh again.");
    if (!edit) throw stale();
    const result = this.#transaction(() => {
      const playlist = this.playlist(edit.id);
      if (!playlist || refreshBasis(playlist) !== edit.basis) throw stale();
      if (!plan.summary.changed) return plan.summary;
      const remove = this.#database.prepare("DELETE FROM library_entries WHERE playlist_id = ? AND entry_id = ?");
      for (const id of edit.remove) remove.run(edit.id, id);
      const update = this.#database.prepare("UPDATE library_entries SET title = ?, artist_credit = ?, album = ?, isrc = ?, refs_json = ? WHERE entry_id = ?");
      for (const row of edit.updates) update.run(row.title, row.artist_credit, row.album ?? null, row.isrc ?? null, JSON.stringify(row.refs), row.id);
      const added = edit.fresh.length ? this.#add(edit.id, edit.fresh, { addedBy: "source" }).entry_ids : [];
      let next = 0;
      if (!plan.summary.partial) this.#renumberEntries(edit.order.map((row) => row.id ?? added[next++]));
      if (edit.cover) this.#database.prepare("UPDATE library_playlists SET source_json = ? WHERE playlist_id = ?")
        .run(JSON.stringify({ ...playlist.source, cover: edit.cover }), edit.id);
      this.#touch(edit.id);
      return plan.summary;
    }, plan.summary.changed);
    this.#refreshPlans.delete(plan);
    return result;
  }

  /** An imported playlist's own cover, found after it came in. */
  setPlaylistCover(playlistId, cover) {
    return this.#transaction(() => {
      const id = cleanId(playlistId, "Playlist");
      const row = this.#database.prepare("SELECT source_json FROM library_playlists WHERE playlist_id = ?").get(id);
      if (!row?.source_json) return;
      this.#database.prepare("UPDATE library_playlists SET source_json = ? WHERE playlist_id = ?").run(JSON.stringify({ ...JSON.parse(row.source_json), cover }), id);
    });
  }

  /**
   * Keeps where a playlist's copy on a service is, after an export: the copy's id and link there, how many songs
   * it took, and a signature of what it held, which tells a later export whether the copy was changed there.
   */
  rememberExport(playlistId, { provider, id, url, count, signature } = {}) {
    return this.#transaction(() => {
      const playlist = cleanId(playlistId, "Playlist");
      this.#requirePlaylist(playlist);
      this.#database.prepare(`INSERT INTO library_exports(playlist_id, provider, remote_id, url, count, signature, exported_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(playlist_id, provider) DO UPDATE SET remote_id = excluded.remote_id, url = excluded.url, count = excluded.count,
          signature = excluded.signature, exported_at = excluded.exported_at`)
        .run(playlist, cleanId(provider, "Service"), cleanId(id, "Copy"), cleanText(url, 400, "Link", { optional: true }),
          Number.isInteger(count) && count >= 0 ? count : 0, cleanText(signature, 128, "Signature", { optional: true }), this.#now());
    });
  }

  /** Moves entries, in their order, before another entry or to the end. */
  moveEntries(playlistId, entryIds, beforeId = null) {
    return this.#transaction(() => {
      const id = cleanId(playlistId, "Playlist");
      this.#requirePlaylist(id);
      const moving = new Set((Array.isArray(entryIds) ? entryIds : [entryIds]).map(String));
      const order = this.#database.prepare("SELECT entry_id FROM library_entries WHERE playlist_id = ? ORDER BY position").all(id).map((row) => row.entry_id);
      const moved = order.filter((entryId) => moving.has(entryId));
      const rest = order.filter((entryId) => !moving.has(entryId));
      const at = beforeId && !moving.has(beforeId) ? rest.indexOf(beforeId) : -1;
      rest.splice(at < 0 ? rest.length : at, 0, ...moved);
      this.#renumberEntries(rest);
      this.#touch(id);
      return { moved: moved.length };
    });
  }

  /** Keeps service ids and fills a missing release without replacing a named album. */
  rememberRefs(updates) {
    if (!Array.isArray(updates) || !updates.length) return;
    this.#transaction(() => {
      const read = this.#database.prepare("SELECT refs_json FROM library_entries WHERE entry_id = ?");
      const write = this.#database.prepare("UPDATE library_entries SET refs_json = ?, album = COALESCE(album, ?) WHERE entry_id = ?");
      for (const { entryId, refs, album } of updates) {
        const row = read.get(String(entryId));
        if (row) write.run(JSON.stringify({ ...JSON.parse(row.refs_json || "{}"), ...cleanRefs(refs) }), album ?? null, String(entryId));
      }
    });
  }

  /** Whether a made track is in the library, so its audio is kept. */
  holdsMade(madeId) {
    this.#open();
    return Boolean(this.#database.prepare("SELECT 1 FROM library_entries WHERE made_id = ? LIMIT 1").get(String(madeId ?? "")));
  }

  /** Which of these entries Saved already holds, by identity, so a surface can show a filled mark. */
  savedKeys() {
    this.#open();
    return new Set(this.playlist(SAVED_PLAYLIST_ID).entries.flatMap(entry => {
      const ids = recordingIds(entry);
      return ids.length ? ids : [entryIdentity(entry), namedLibraryRecording(entry)];
    }));
  }

  /** Calls listener after each write through this connection; returns the unsubscribe. */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  // SQLite's count of commits by other connections: the terminal's writes reach the window, and the window's the terminal.
  dataVersion() {
    this.#open();
    return this.#database.prepare("PRAGMA data_version").get().data_version;
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#listeners.clear();
    this.#database.close();
  }
}

/** Opens the library at its path, or in memory for the simulated window and tests (":memory:"). */
export async function openLibraryStore({ databasePath = resolveLibraryPath(), clock } = {}) {
  const memory = databasePath === ":memory:";
  if (!memory) {
    const parent = path.dirname(path.resolve(databasePath));
    await mkdir(parent, { recursive: true, mode: 0o700 });
  }
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(memory ? ":memory:" : path.resolve(databasePath));
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    if (!memory) database.exec("PRAGMA journal_mode = WAL");
    database.exec("PRAGMA foreign_keys = ON");
    database.exec("PRAGMA trusted_schema = OFF");
    const version = database.prepare("PRAGMA user_version").get().user_version;
    if (version > LIBRARY_SCHEMA_VERSION) throw libraryError("library_newer", "This library was written by a newer Moondog.");
    database.exec(schema);
    if (version < LIBRARY_SCHEMA_VERSION) database.exec(`PRAGMA user_version = ${LIBRARY_SCHEMA_VERSION}`);
    if (!memory && process.platform !== "win32") await chmod(path.resolve(databasePath), 0o600);
    return new LibraryStore(database, { clock });
  } catch (error) {
    database.close();
    throw error;
  }
}
