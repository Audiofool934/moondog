// The listener's own music files. They add a folder; Moondog reads what is in it, keeps an index of it
// (index-store.mjs), and puts its songs in the library as a collection of their own, where they are songs like any
// other. The files are only ever read. A folder is read again when the room opens, when something in it changes,
// and when the listener asks.
import { createHash, randomUUID } from "node:crypto";
import { watch as watchDirectory } from "node:fs";
import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { sourceLibraryId } from "../../core/library-store.mjs";
import { catalogNameKey, sameCreditedArtist } from "../../core/track-title.mjs";
import { lexicalCompare } from "../../core/values.mjs";
import { filesInSheet, parseCueSheet, songsInFile } from "./cue-sheet.mjs";
import { connectedDrives } from "./drives.mjs";
import { localMusicDirectory, localMusicIndexPath, openLocalMusicIndex } from "./index-store.mjs";
import { canCut, playableFile } from "./playable-file.mjs";
import { matchOwnSongs, readPlaylistFile } from "./playlist-file.mjs";
import { rollBack } from "../../core/sqlite.mjs";
import { DISC_FOLDER, isAudioFile, loadParser, namesFromPlace, readFolderCover, readTags } from "./read-tags.mjs";
import { soundOfFile } from "./sound-of-file.mjs";

/** The library's collection of these songs. */
export const LOCAL_LIBRARY_ID = sourceLibraryId("local");
const UNKNOWN_ARTIST = "Unknown artist";
// Two, so that a drive that stops answering leaves some of the four threads that read files for the rest of Moondog.
const READERS = 2;
const BATCH = 100;
const CHANGE_SETTLES_MS = 3000;
const LOOK_AGAIN_MS = 10 * 60_000;
// Nothing says when a drive is taken away or comes back, so the system's list of drives is looked at this often.
const DRIVES_MS = 4000;
// A network drive can stop answering without an error. A song on it counts as away after this long.
const ANSWERS_MS = 5000;
const OPENS_SLOWLY_MS = 2000;
// While a folder is read for a long time its songs join the library after this long, then each time that doubles.
const FIRST_SONGS_MS = 5000;
// The fingerprint of a song that is in iCloud and has not been downloaded, before its path. Nothing in it was read.
const IN_CLOUD = "cloud:";
const AWAY = 0;
const REFUSED = -1;

const localError = (code, message) => Object.assign(new Error(message), { code });
const isRefusal = (error) => error?.code === "EPERM" || error?.code === "EACCES";
const pause = () => new Promise((resolve) => setImmediate(resolve));
// A long loop asks due() at each step and awaits rest() when it is, so that it never holds everything else up for long.
const PART_MS = 15;
function parts() {
  let since = performance.now();
  return { due: () => performance.now() - since > PART_MS, rest: async () => { await pause(); since = performance.now(); } };
}

const imageType = (data) => (data[0] === 0xff && data[1] === 0xd8 ? "jpg" : data[0] === 0x89 && data[1] === 0x50 ? "png"
  : data.length > 12 && Buffer.from(data.buffer, data.byteOffset, 12).toString("latin1").startsWith("RIFF") ? "webp" : null);

/** Every audio file under a folder, with the folders that could not be opened. Links and hidden files are passed over. */
async function listAudio(root, signal) {
  const found = [];
  const closed = [];
  const pictures = new Map();
  const queue = [root];
  while (queue.length) {
    signal?.throwIfAborted();
    const directory = queue.pop();
    let names;
    try { names = await readdir(directory, { withFileTypes: true }); }
    catch { closed.push(directory); continue; }
    pictures.set(directory, names.filter((each) => each.isFile() && !each.name.startsWith(".")).map((each) => each.name));
    for (const each of names) {
      if (each.name.startsWith(".")) continue;
      const file = path.join(directory, each.name);
      if (each.isDirectory()) queue.push(file);
      else if (each.isFile() && isAudioFile(each.name)) found.push(file);
    }
  }
  return { found, closed, pictures };
}

const LARGEST_SHEET = 256 * 1024;
// The audio files that a CUE sheet beside them splits into songs: path → { sheet, file, stamp }, where the stamp
// changes with the sheet.
async function readSheets(pictures) {
  const split = new Map();
  for (const [directory, names] of pictures) {
    const audio = names.filter(isAudioFile);
    if (!audio.length) continue;
    for (const name of names.filter((each) => /\.cue$/iu.test(each)).sort()) {
      const file = path.join(directory, name);
      if (!((await stat(file).catch(() => null))?.size <= LARGEST_SHEET)) continue;
      const bytes = await readFile(file).catch(() => null);
      if (!bytes) continue;
      const sheet = parseCueSheet(bytes);
      const stamp = createHash("sha256").update(name).update("\0").update(bytes).digest("hex").slice(0, 16);
      for (const [each, part] of filesInSheet(sheet, name, audio)) {
        const whole = path.join(directory, each);
        if (!split.has(whole)) split.set(whole, { sheet, file: part, stamp });
      }
    }
  }
  return split;
}

const inside = (file, directory) => file === directory || file.startsWith(directory.endsWith(path.sep) ? directory : directory + path.sep);

const folded = (text) => String(text ?? "").normalize("NFKC").trim().toLowerCase();
/**
 * An album whose songs are by different people and whose tags do not say whose it is would fall apart into one
 * album for each of them. Songs of one album name in one folder are kept together: by the artist all or most of
 * them name, or by Various Artists.
 */
async function withAlbumArtists(rows) {
  const { due, rest } = parts();
  const albums = new Map();
  for (const row of rows) {
    if (!row.album) continue;
    const folder = path.dirname(row.path);
    const key = JSON.stringify([DISC_FOLDER.test(path.basename(folder)) ? path.dirname(folder) : folder, folded(row.album)]);
    const songs = albums.get(key);
    if (songs) songs.push(row); else albums.set(key, [row]);
    if (due()) await rest();
  }
  for (const songs of albums.values()) {
    if (due()) await rest();
    const named = new Set(songs.map((row) => row.album_artist).filter(Boolean));
    if (named.size > 1 || songs.every((row) => row.album_artist)) continue;
    let artist = [...named][0];
    if (!artist) {
      const leads = new Map();
      for (const row of songs) { const lead = row.lead_artist ?? row.artist; if (lead) leads.set(folded(lead), { lead, count: (leads.get(folded(lead))?.count ?? 0) + 1 }); }
      if (leads.size < 2) continue;
      const names = (row, who) => { const credit = folded(row.artist); return credit === who || (credit.startsWith(who) && /^[^\p{L}\p{N}]/u.test(credit.slice(who.length))); };
      const [most] = [...leads].map(([who, { lead }]) => ({ lead, songs: songs.filter((row) => names(row, who)).length })).sort((a, b) => b.songs - a.songs);
      artist = most.songs * 2 > songs.length ? most.lead : "Various Artists";
    }
    for (const row of songs) row.album_artist ??= artist;
  }
  return rows;
}

/** The path a listener typed, from where they typed it. */
function resolveFolder(typed, cwd) {
  const text = String(typed ?? "").trim();
  if (!text) throw localError("local_music_folder_missing", "Choose a folder of music.");
  if (text === "~" || /^~[/\\]/u.test(text)) return path.join(homedir(), text.slice(1));
  if (path.isAbsolute(text)) return path.resolve(text);
  if (!cwd) throw localError("local_music_folder_missing", "Give the folder's full path.");
  return path.resolve(cwd, text);
}

/**
 * libraryStore receives the songs. Everything else about them stays in the index.
 */
export async function createLocalMusic({ libraryStore, environment = process.env, clock = () => new Date(),
  platform = process.platform, openDirectory = readdir, slowMs = OPENS_SLOWLY_MS, firstSongsMs = FIRST_SONGS_MS, drivesMs = DRIVES_MS, drives = connectedDrives, lookAt = stat, answersMs = ANSWERS_MS, home = homedir() } = {}) {
  // iCloud Drive keeps a file's name and size when it takes the file off this Mac, and reading one downloads it. A
  // whole library of them would fill the disk, so they are left where they are until the listener plays them.
  const inCloud = (file, info) => platform === "darwin" && info.blocks === 0 && info.size > 64 * 1024 && inside(file, home);
  const database = await openLocalMusicIndex({ databasePath: localMusicIndexPath(environment) });
  const covers = path.join(localMusicDirectory(environment), "covers");
  const listeners = new Set();
  const closing = new AbortController();
  const opening = new Set();
  let scanning = null;
  let progress = null;
  let again = false;
  let watching = null;
  let started = 0;
  let fillAfter = 0;

  const sql = {
    folders: database.prepare(`SELECT f.folder_id AS id, f.path, f.available, f.scanned_at,
      (SELECT COUNT(*) FROM local_tracks t WHERE t.folder_id = f.folder_id AND t.missing = 0 AND t.problem IS NULL) AS songs,
      (SELECT COUNT(*) FROM local_tracks t WHERE t.folder_id = f.folder_id AND t.missing = 0 AND t.problem IS NOT NULL) AS unreadable
      FROM local_folders f ORDER BY f.added_at, f.path`),
    addFolder: database.prepare("INSERT INTO local_folders(folder_id, path, added_at) VALUES (?, ?, ?)"),
    dropFolder: database.prepare("DELETE FROM local_folders WHERE folder_id = ?"),
    folderState: database.prepare("UPDATE local_folders SET available = ?, scanned_at = COALESCE(?, scanned_at) WHERE folder_id = ?"),
    tracks: database.prepare("SELECT track_id, folder_id, path, start_ms, size, modified_ms, fingerprint, missing, problem, cue, rowid AS place FROM local_tracks WHERE rowid > ? ORDER BY rowid LIMIT 1000"),
    adopt: database.prepare("UPDATE local_tracks SET folder_id = ?, missing = 0 WHERE track_id = ?"),
    missing: database.prepare("UPDATE local_tracks SET missing = 1 WHERE track_id = ?"),
    // The file is here but no longer has this song in it.
    retire: database.prepare("UPDATE local_tracks SET missing = 1, cue = 'gone' WHERE track_id = ?"),
    leaveFolder: database.prepare("UPDATE local_tracks SET missing = 1 WHERE folder_id = ?"),
    put: database.prepare(`INSERT INTO local_tracks(track_id, folder_id, path, start_ms, end_ms, size, modified_ms, fingerprint, missing, problem, title, artist, album,
        album_artist, lead_artist, disc, track, year, genre, isrc, duration_ms, container, codec, lossless, bitrate, sample_rate, bits, song_gain, album_gain, cover, cue, added_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(track_id) DO UPDATE SET folder_id = excluded.folder_id, path = excluded.path, start_ms = excluded.start_ms, end_ms = excluded.end_ms, size = excluded.size, modified_ms = excluded.modified_ms,
        fingerprint = excluded.fingerprint, missing = 0, problem = excluded.problem, title = excluded.title, artist = excluded.artist, album = excluded.album,
        album_artist = excluded.album_artist, lead_artist = excluded.lead_artist, disc = excluded.disc, track = excluded.track, year = excluded.year, genre = excluded.genre, isrc = excluded.isrc,
        duration_ms = excluded.duration_ms, container = excluded.container, codec = excluded.codec, lossless = excluded.lossless, bitrate = excluded.bitrate,
        sample_rate = excluded.sample_rate, bits = excluded.bits, song_gain = excluded.song_gain, album_gain = excluded.album_gain, cover = excluded.cover, cue = excluded.cue
      ON CONFLICT(path, start_ms) DO NOTHING`),
    songs: database.prepare(`SELECT t.track_id, t.title, t.artist, t.album, t.album_artist, t.lead_artist, t.disc, t.track, t.isrc, t.duration_ms, t.lossless, t.bitrate, t.sample_rate, t.bits, t.cover, t.path, t.start_ms, t.rowid AS place
      FROM local_tracks t WHERE t.rowid > ? AND t.missing = 0 AND t.problem IS NULL AND t.folder_id IS NOT NULL ORDER BY t.rowid LIMIT 1000`),
    track: database.prepare(`SELECT t.*, f.available FROM local_tracks t LEFT JOIN local_folders f ON f.folder_id = t.folder_id WHERE t.track_id = ?`),
    here: database.prepare(`SELECT 1 FROM local_tracks t JOIN local_folders f ON f.folder_id = t.folder_id
      WHERE t.track_id = ? AND t.missing = 0 AND t.problem IS NULL AND f.available = 1`),
    // Two lookups, each by its index: with an OR between them, SQLite reads every song.
    titled: database.prepare(`SELECT t.* FROM local_tracks t JOIN local_folders f ON f.folder_id = t.folder_id
      WHERE t.missing = 0 AND t.problem IS NULL AND f.available = 1 AND t.track_id IN (
        SELECT track_id FROM local_tracks WHERE title = ? COLLATE NOCASE UNION SELECT track_id FROM local_tracks WHERE isrc = ?)
      ORDER BY t.rowid`),
    some: database.prepare(`SELECT t.title, t.artist FROM local_tracks t JOIN local_folders f ON f.folder_id = t.folder_id
      WHERE t.missing = 0 AND t.problem IS NULL AND f.available = 1 AND t.title IS NOT NULL AND t.artist IS NOT NULL
      ORDER BY (t.lead_artist = ? COLLATE NOCASE OR t.artist = ? COLLATE NOCASE) DESC, random() LIMIT ?`),
    meta: database.prepare("SELECT value FROM local_meta WHERE name = ?"),
    setMeta: database.prepare("INSERT INTO local_meta(name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"),
  };
  const transaction = (work) => {
    database.exec("BEGIN IMMEDIATE");
    try { const result = work(); database.exec("COMMIT"); return result; } catch (error) { rollBack(database); throw error; }
  };
  async function allOf(statement) {
    const { due, rest } = parts();
    const rows = [];
    for (let some = statement.all(0); some.length; some = statement.all(some.at(-1).place)) {
      for (const row of some) rows.push(row);
      if (due()) await rest();
    }
    return rows;
  }
  const now = () => new Date(clock()).toISOString();
  const notify = () => { for (const listener of listeners) { try { listener(status()); } catch { /* A surface's redraw can't stop a scan. */ } } };
  const folders = () => sql.folders.all().map((row) => ({ id: row.id, path: row.path, available: row.available === 1, refused: row.available === REFUSED, scanned_at: row.scanned_at ?? null,
    songs: row.songs, unreadable: row.unreadable }));

  // Kept here, so that the window and the terminal share it.
  const evenLoudness = () => sql.meta.get("even_loudness")?.value !== "off";
  /** Whether songs whose files say how loud they are play at an even loudness. */
  function setEvenLoudness(on) {
    sql.setMeta.run("even_loudness", on ? "on" : "off");
    notify();
  }
  const albumFolder = (file) => { const folder = path.dirname(file); return DISC_FOLDER.test(path.basename(folder)) ? path.dirname(folder) : folder; };
  // What levelOf in core/loudness.mjs takes. of tells one album from another without saying where it is.
  const loudnessOf = (row) => (row.song_gain === null && row.album_gain === null ? null : { on: evenLoudness(), song: row.song_gain, album: row.album_gain,
    of: row.album ? createHash("sha256").update(JSON.stringify([folded(row.album), albumFolder(row.path)])).digest("hex").slice(0, 16) : null, disc: row.disc ?? 1, track: row.track });

  function status() {
    // Listing a large folder takes a moment, and until then there is nothing to count.
    return { scanning: progress ? { ...progress } : scanning ? { folder: null, read: 0, total: 0 } : null, waiting: [...opening][0] ?? null, evenLoudness: evenLoudness(), folders: folders() };
  }

  /**
   * Looks into a folder. macOS can hold the answer back while it asks the listener whether Moondog may read it, and
   * a network drive while it wakes, so a slow one is shown as waiting. Closing Moondog does not wait for the answer.
   */
  async function openFolder(directory) {
    closing.signal.throwIfAborted();
    const slow = setTimeout(() => { opening.add(directory); notify(); }, slowMs);
    const closed = Promise.withResolvers();
    const close = () => closed.reject(closing.signal.reason);
    closing.signal.addEventListener("abort", close, { once: true });
    try { return await Promise.race([openDirectory(directory), closed.promise]); }
    finally {
      clearTimeout(slow);
      closing.signal.removeEventListener("abort", close);
      if (opening.delete(directory) && !closing.signal.aborted) notify();
    }
  }
  // macOS keeps its own list of the folders an app may read; anything else is the folder's own permissions.
  const refusal = (error) => (platform === "darwin" && error.code === "EPERM"
    ? localError("local_music_folder_refused", "macOS isn't letting Moondog read that folder. Allow it in System Settings › Privacy & Security › Files & Folders, then try again.")
    : localError("local_music_folder_closed", "Moondog isn't allowed to read that folder."));

  async function keepCover(picture) {
    const data = picture?.data;
    const type = data && imageType(data);
    if (!type) return null;
    const name = `${createHash("sha256").update(data).digest("hex").slice(0, 40)}.${type}`;
    const file = path.join(covers, name);
    if (await stat(file).catch(() => null)) return name;
    await mkdir(covers, { recursive: true, mode: 0o700 });
    // The terminal and the window can find the same cover at once; each writes its own file and renames it.
    const draft = `${file}.${randomUUID()}`;
    await writeFile(draft, data, { mode: 0o600 });
    await rename(draft, file);
    return name;
  }

  async function readFolder(folder, signal) {
    // A drive that is not connected, or a folder Moondog may not read, says nothing about the songs in it.
    try { await openFolder(folder.path); }
    catch (error) {
      signal.throwIfAborted();
      sql.folderState.run(isRefusal(error) ? REFUSED : AWAY, null, folder.id);
      return;
    }
    const { found, closed, pictures } = await listAudio(folder.path, signal);
    if (closed.includes(folder.path)) { sql.folderState.run(AWAY, null, folder.id); return; }
    const rows = await allOf(sql.tracks);
    // The place where a drive was connected can stay behind, empty.
    if (!found.length && !pictures.get(folder.path)?.length && pictures.size === 1 && rows.some((row) => row.folder_id === folder.id && !row.missing)) {
      sql.folderState.run(AWAY, null, folder.id);
      return;
    }
    if (found.length) await loadParser();
    const sheets = await readSheets(pictures);
    const sound = (row) => `${row.fingerprint}:${row.start_ms}`;
    const known = new Map();
    const lost = new Map();
    for (const row of rows) {
      const same = known.get(row.path);
      if (same) same.push(row); else known.set(row.path, [row]);
      if (row.missing) lost.set(sound(row), row);
    }
    const seen = new Set(found);
    for (const row of rows) if (row.folder_id === folder.id && !row.missing && !seen.has(row.path)) lost.set(sound(row), row);
    // A song's cue is null for a file with no sheet, or "<the sheet's stamp, or inside>:<cut or whole>". A file left
    // whole because nothing here could cut it is read again once something can.
    const cutters = new Map();
    const cuts = (file) => {
      const type = path.extname(file).toLowerCase();
      if (!/\.wav$/u.test(type) && cutters.has(type)) return cutters.get(type);
      const can = canCut(file, environment);
      cutters.set(type, can);
      return can;
    };
    const current = async (row, away) => {
      if (row.cue === "gone") return false;
      if (away) return true;
      if (row.fingerprint.startsWith(IN_CLOUD)) return false;
      const [stamp, how] = row.cue?.split(":") ?? [null, null];
      const beside = sheets.get(row.path)?.stamp ?? null;
      return (stamp === "inside" ? beside === null : stamp === beside) && !(how === "whole" && await cuts(row.path));
    };
    progress = { folder: folder.path, read: 0, total: found.length };
    notify();
    const folderCovers = new Map();
    const coverBeside = (directory) => {
      if (!folderCovers.has(directory)) folderCovers.set(directory, readFolderCover(directory, pictures.get(directory) ?? []).then(keepCover, () => null));
      return folderCovers.get(directory);
    };
    let batch = [];
    const flush = () => {
      if (!batch.length) return;
      const writes = batch;
      batch = [];
      transaction(() => { for (const write of writes) write(); });
      notify();
    };
    let next = 0;
    const readers = Array.from({ length: READERS }, async () => {
      while (next < found.length) {
        signal.throwIfAborted();
        const file = found[next++];
        const info = await stat(file).catch(() => null);
        progress.read += 1;
        if (!info) continue;
        const modified = Math.round(info.mtimeMs);
        const before = known.get(file) ?? [];
        const away = inCloud(file, info);
        const kept = [];
        // What was read before still names a song that has since left for iCloud, even if it was changed elsewhere.
        for (const row of before) if ((away || (row.size === info.size && row.modified_ms === modified)) && await current(row, away)) kept.push(row);
        if (kept.length) {
          for (const row of kept) if (row.missing || row.folder_id !== folder.id) batch.push(() => sql.adopt.run(folder.id, row.track_id));
        } else {
          const fingerprint = away ? IN_CLOUD + file : await soundOfFile(file, info.size).catch(() => null);
          if (!fingerprint) continue;
          let tags = null;
          let problem = null;
          try { if (!away) tags = await readTags(file, { root: folder.path }); }
          catch (error) {
            // A drive taken away in the middle of a reading is not a broken song.
            if (!(await stat(file).catch(() => null))) continue;
            problem = String(error?.message ?? error).slice(0, 300);
          }
          const cover = tags ? await keepCover(tags.cover) ?? await coverBeside(path.dirname(file)) : null;
          let songs = null;
          let cue = null;
          const beside = sheets.get(file);
          if (tags && (beside || tags.cue)) {
            const sheet = beside?.sheet ?? parseCueSheet(tags.cue);
            const parts = songsInFile(sheet, beside?.file ?? sheet.files[0] ?? { tracks: [] }, tags);
            const can = parts && await cuts(file);
            if (can) songs = parts;
            if (parts || beside) cue = `${beside?.stamp ?? "inside"}:${parts && !can ? "whole" : "cut"}`;
          }
          songs ??= [{ start_ms: 0, end_ms: null, ...(tags ?? namesFromPlace(file, folder.path)) }];
          const ids = songs.map((t) => {
            const own = before.find((row) => row.start_ms === t.start_ms);
            if (own) return own.track_id;
            // A new path with a lost song's sound is that song, moved or renamed.
            const key = `${fingerprint}:${t.start_ms}`;
            const moved = before.length ? null : lost.get(key);
            if (moved) lost.delete(key);
            return moved?.track_id ?? randomUUID();
          });
          batch.push(() => {
            for (const row of before) if (!ids.includes(row.track_id)) sql.retire.run(row.track_id);
            songs.forEach((t, at) => sql.put.run(ids[at], folder.id, file, t.start_ms, t.end_ms, info.size, modified, fingerprint, problem, t.title ?? null, t.artist ?? null, t.album ?? null,
              t.album_artist ?? null, t.lead_artist ?? null, t.disc ?? null, t.track ?? null, t.year ?? null, t.genre ?? null, t.isrc ?? null, t.duration_ms ?? null, t.container ?? null,
              t.codec ?? null, t.lossless ? 1 : 0, t.bitrate ?? null, t.sample_rate ?? null, t.bits ?? null, t.song_gain ?? null, t.album_gain ?? null, cover, cue, now()));
          });
        }
        if (batch.length >= BATCH) {
          flush();
          await pause();
          if (performance.now() - started >= fillAfter) { fillAfter *= 2; await fillLibrary(); }
        }
      }
    });
    await Promise.all(readers);
    flush();
    // What is still lost was deleted or taken elsewhere, unless its folder could not be opened this time.
    transaction(() => {
      for (const row of lost.values()) {
        if (row.folder_id === folder.id && !row.missing && !closed.some((directory) => inside(row.path, directory))) sql.missing.run(row.track_id);
      }
      for (const row of rows) {
        if (row.folder_id === folder.id && !row.missing && !seen.has(row.path) && !lost.has(sound(row))) {
          // Two copies shared one sound: the row that did not move is gone too.
          if (sql.track.get(row.track_id)?.path === row.path && !closed.some((directory) => inside(row.path, directory))) sql.missing.run(row.track_id);
        }
      }
      sql.folderState.run(1, now(), folder.id);
    });
  }

  // The same song kept twice, as an MP3 beside a FLAC, is one song in the library: the better file stands for both.
  const quality = (row) => [row.lossless, row.bits ?? 0, row.sample_rate ?? 0, row.bitrate ?? 0];
  const better = (a, b) => { const x = quality(a), y = quality(b); const at = x.findIndex((value, index) => value !== y[index]); return at < 0 ? a.path < b.path : x[at] > y[at]; };
  async function chosenSongs() {
    const chosen = new Map();
    const { due, rest } = parts();
    for (const row of await withAlbumArtists(await allOf(sql.songs))) {
      if (due()) await rest();
      const key = JSON.stringify([row.title, row.artist, row.album, row.disc, row.track].map((value) => String(value ?? "").normalize("NFKC").toLowerCase()));
      const same = chosen.get(key) ?? [];
      const twin = row.album ? same.findIndex(({ row: other }) => Math.abs((other.duration_ms ?? 0) - (row.duration_ms ?? 0)) < 3000) : -1;
      if (twin < 0) same.push({ row, files: [row.path] });
      else {
        same[twin].files.push(row.path);
        if (better(row, same[twin].row)) same[twin].row = row;
      }
      chosen.set(key, same);
    }
    const order = (row) => [row.album_artist ?? row.lead_artist ?? row.artist ?? "", row.album ?? "", String(row.disc ?? 0).padStart(4, "0"), String(row.track ?? 0).padStart(5, "0"), row.path];
    return [...chosen.values()].flat().map((song) => ({ song, by: order(song.row) }))
      .sort((a, b) => { const at = a.by.findIndex((value, index) => value !== b.by[index]); return at < 0 ? 0 : lexicalCompare(a.by[at], b.by[at]); })
      .map(({ song }) => song);
  }
  const librarySong = (row) => ({ title: row.title, artist_credit: row.artist ?? UNKNOWN_ARTIST, album: row.album, isrc: row.isrc,
    refs: { local_id: row.track_id, ...(row.album_artist ? { album_artist: row.album_artist } : {}), ...(row.lead_artist ? { lead_artist: row.lead_artist } : {}), ...(row.cover ? { artwork_url: `moondog-media://local/cover/${row.cover}` } : {}) } });
  let filling = Promise.resolve();
  /** Brings the library in step with the index, one time after another. */
  function fillLibrary() {
    const filled = filling.then(fill);
    filling = filled.catch(() => {});
    return filled;
  }
  async function fill() {
    if (!libraryStore) return;
    const held = libraryStore.hasPlaylist(LOCAL_LIBRARY_ID);
    // Read before the songs: a change that lands while they are read is met by the next scan.
    const version = sql.meta.get("songs_version")?.value ?? "";
    if (held && folders().length && sql.meta.get("library_version")?.value === version) return;
    const rest = async () => { await pause(); closing.signal.throwIfAborted(); };
    const songs = (await chosenSongs()).map(({ row }) => librarySong(row));
    await rest();
    const signature = createHash("sha256").update(JSON.stringify(songs)).digest("hex");
    if (!songs.length && !folders().length) {
      if (held) libraryStore.deletePlaylist(LOCAL_LIBRARY_ID);
      return;
    }
    if (!held || sql.meta.get("library")?.value !== signature) {
      // Were Moondog to stop partway, the next scan would find that what the library holds is unknown.
      sql.setMeta.run("library", "");
      await libraryStore.fillSourceLibrary("local", songs, { name: "Local music" }, rest);
      sql.setMeta.run("library", signature);
    }
    sql.setMeta.run("library_version", version);
  }

  /** Reads every folder, or joins the reading under way, which then goes around once more. */
  function scan() {
    if (scanning) { again = true; return scanning; }
    scanning = (async () => {
      // With no folder yet there is nothing to wait for, and `scanning` must be set before it is cleared.
      await null;
      started = performance.now();
      fillAfter = firstSongsMs;
      try {
        do {
          again = false;
          for (const folder of folders()) await readFolder(folder, closing.signal);
          closing.signal.throwIfAborted();
          await fillLibrary();
        } while (again);
      } finally {
        scanning = null;
        progress = null;
        if (!closing.signal.aborted) notify();
      }
      return status();
    })();
    return scanning;
  }
  const scanSoon = () => { scan().catch(() => {}); };

  /** Adds a folder and starts reading it. Resolves once the folder is accepted; scan() tells when it is read. */
  async function addFolder(typed, { cwd } = {}) {
    const wanted = resolveFolder(typed, cwd);
    const orRefused = (error) => { if (isRefusal(error)) throw refusal(error); return null; };
    const directory = await realpath(wanted).catch(orRefused);
    if (!directory || !(await stat(directory).catch(orRefused))?.isDirectory()) throw localError("local_music_folder_missing", "That folder can't be found.");
    if (directory === path.parse(directory).root || directory === await realpath(homedir()).catch(() => null)) {
      throw localError("local_music_folder_too_wide", "Choose the folder your music is in, not the whole disk or home folder.");
    }
    try { await openFolder(directory); }
    catch (error) {
      closing.signal.throwIfAborted();
      throw isRefusal(error) ? refusal(error) : localError("local_music_folder_missing", "That folder can't be found.");
    }
    const existing = folders();
    const holds = existing.find((folder) => inside(directory, folder.path));
    if (holds) { scanSoon(); return { folder: holds, already: true }; }
    const id = randomUUID();
    transaction(() => {
      sql.addFolder.run(id, directory, now());
      // A wider folder takes over the ones already added inside it, with their songs.
      for (const folder of existing) if (inside(folder.path, directory)) sql.dropFolder.run(folder.id);
    });
    rewatch();
    scanSoon();
    notify();
    return { folder: folders().find((folder) => folder.id === id), already: false };
  }

  /** Forgets a folder. Its files stay as they are, and its songs leave the local collection. */
  async function removeFolder(id) {
    await scanning?.catch(() => {});
    const folder = folders().find((each) => each.id === id);
    if (!folder) throw localError("local_music_folder_missing", "That folder isn't one of the music folders.");
    transaction(() => { sql.leaveFolder.run(id); sql.dropFolder.run(id); });
    rewatch();
    await fillLibrary();
    notify();
    return { folder };
  }

  /** Forgets every folder, and with them the local collection. */
  async function removeAll() {
    for (const folder of folders()) await removeFolder(folder.id);
  }

  // The last file asked about in each folder. A drive that has stopped answering holds one of the few threads that read
  // files for all of Moondog, so each folder's files are asked about one at a time.
  const asked = new Map();
  /** Whether a song's file is here, or null when its drive does not answer. */
  async function fileIsHere({ folder_id: folder, path: whole }) {
    const answer = (asked.get(folder) ?? Promise.resolve()).then(() => lookAt(whole)).then((info) => info.isFile(), () => false);
    asked.set(folder, answer);
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, answersMs, null); });
    try { return await Promise.race([answer, late]); }
    finally { clearTimeout(timer); }
  }

  /** The song's file and what plays it, or null when it is not on this computer now. part is for a song that has to be cut out of it. */
  async function track(id) {
    const row = sql.track.get(String(id ?? ""));
    if (!row || row.missing || row.problem || ![1, AWAY].includes(row.available)) return null;
    const here = await fileIsHere(row);
    // The drive went or came back since the last reading.
    if (here !== null && here !== (row.available === 1)) scanSoon();
    if (!here) return null;
    const { track_id, path: whole, modified_ms, start_ms, end_ms, codec, lossless, bits, sample_rate } = row;
    return { id: track_id, file: whole, part: start_ms > 0 || end_ms !== null ? { track_id, path: whole, modified_ms, start_ms, end_ms, codec, lossless, bits, sample_rate } : null, title: row.title, artist_credit: row.artist ?? UNKNOWN_ARTIST,
      album: row.album ?? null, duration_ms: row.duration_ms, codec: row.codec, container: row.container, loudness: loudnessOf(row), artwork_url: row.cover ? `moondog-media://local/cover/${row.cover}` : null };
  }

  /** A file with just this song in it, to copy: its own, or one cut out of an album's. Null when it is not here. */
  async function songFile(id) {
    const found = await track(id);
    return found?.part ? (await playableFile(found.part, { environment }))?.file ?? null : found?.file ?? null;
  }

  /**
   * A playlist file's name and songs, in its order, as library entries. A song that is one of the listener's own files is
   * that song; one that is not here keeps its name, so a music service can play it. unknown counts what nothing names.
   */
  async function readPlaylist(typed, { cwd } = {}) {
    const { name, items } = await readPlaylistFile(resolveFolder(typed, cwd));
    // Songs still being read could be the ones it lists.
    await scanning?.catch(() => {});
    closing.signal.throwIfAborted();
    const own = (await chosenSongs()).map(({ row, files }) => ({ title: row.title, artist_credit: row.artist ?? UNKNOWN_ARTIST, duration_ms: row.duration_ms, files, row }));
    const matches = matchOwnSongs(items, own);
    // A link that is not to a song is a radio station or a web page.
    const songs = items.map((item, at) => matches[at]?.map(({ row }) => librarySong(row))
      ?? (item.title && item.artist && (item.file || item.refs) ? [{ title: item.title, artist_credit: item.artist, refs: item.refs ?? {} }] : []));
    return { name, songs: songs.flat(), unknown: songs.filter((found) => !found.length).length };
  }

  /**
   * The listener's own file of a song named elsewhere, as a library entry, or null: the same recording by its ISRC, or the
   * same title and artist, on the same album when both name one. The best file stands for several.
   */
  function find({ title, artist_credit: artist, album = null, isrc = null } = {}) {
    if (!title) return null;
    const found = sql.titled.all(title, isrc).filter((row) => (isrc && row.isrc ? row.isrc === isrc
      : row.title.toLowerCase() === title.toLowerCase() && row.artist && sameCreditedArtist(artist, [row.artist]) && (!album || !row.album || catalogNameKey(album) === catalogNameKey(row.album))));
    return found.length ? librarySong(found.reduce((best, row) => (better(row, best) ? row : best))) : null;
  }

  /** Some of the listener's own songs, { title, artist }, mixed anew each time after those by one artist. */
  function some({ artist = null, limit = 60 } = {}) {
    const few = artist ? sql.some.all(artist, artist, limit) : [];
    const theirs = few.filter((row) => row.artist.toLowerCase().includes(artist.toLowerCase())).slice(0, 12);
    const rest = sql.some.all("", "", limit).filter((row) => !theirs.some((each) => each.title === row.title && each.artist === row.artist));
    return [...theirs, ...rest].slice(0, limit).map((row) => ({ title: row.title, artist: row.artist }));
  }

  /** The song as the listening history keeps it, or null when nobody is known to have made it. */
  function describe(id) {
    const row = sql.track.get(String(id ?? ""));
    if (!row?.title || !row.artist) return null;
    const rest = row.lead_artist && row.artist.startsWith(`${row.lead_artist}, `) ? row.artist.slice(row.lead_artist.length + 2).split(", ") : null;
    return { id: row.track_id, title: row.title, artists: rest ? [row.lead_artist, ...rest] : [row.artist], album: row.album ?? null, duration_ms: row.duration_ms ?? null };
  }

  // A change in a folder is read a few seconds after the last one, so an album being copied is read once.
  function rewatch() {
    if (!watching) return;
    for (const each of watching.watchers) each.close();
    watching.watchers = [];
    for (const folder of folders()) {
      try {
        const each = watchDirectory(folder.path, { recursive: true, persistent: false }, () => {
          clearTimeout(watching?.settle);
          if (watching) { watching.settle = setTimeout(scanSoon, CHANGE_SETTLES_MS); watching.settle.unref?.(); }
        });
        each.on("error", () => each.close());
        watching.watchers.push(each);
      } catch { /* A folder that can't be watched is still read on the timer. */ }
    }
  }
  // The drive that holds each folder, by folder id.
  const places = new Map();
  // The folders that are at their path again and have been read for it, by id. One can still count as away then,
  // when it is the empty place that a drive is connected to.
  const returned = new Set();
  let looking = false;
  async function lookForDrives() {
    if (looking) return;
    looking = true;
    try {
      const driveOf = await drives(platform);
      let changed = false;
      for (const { id, path: directory, available } of folders()) {
        // Only a folder that is away is looked for itself, so nothing is asked of a drive in use.
        const back = !available && await lookAt(directory).then(() => true, () => false);
        if (closing.signal.aborted) return;
        if (back && !returned.has(id)) changed = true;
        if (back) returned.add(id); else returned.delete(id);
        const place = driveOf?.(directory);
        if (places.has(id) && places.get(id) !== place) changed = true;
        places.set(id, place);
      }
      // A watcher ends with the drive it was watching.
      if (changed) { rewatch(); scanSoon(); }
    } finally { looking = false; }
  }
  /** Reads the folders now and keeps the library in step with them while the room is open. */
  function watch() {
    if (watching || closing.signal.aborted) return;
    watching = { watchers: [], settle: null, timer: setInterval(scanSoon, LOOK_AGAIN_MS), drives: setInterval(() => void lookForDrives().catch(() => {}), drivesMs) };
    watching.timer.unref?.();
    watching.drives.unref?.();
    void lookForDrives().catch(() => {});
    rewatch();
    scanSoon();
  }

  return {
    libraryId: LOCAL_LIBRARY_ID, status, folders, addFolder, removeFolder, removeAll, scan, watch, setEvenLoudness, track, describe,
    /** Whether a file is only in iCloud now, so that reading it would download it. */
    onlyInCloud: async (file) => { const info = await stat(file).catch(() => null); return Boolean(info) && inCloud(file, info); },
    songFile, readPlaylist, find, some,
    /** Whether a song's file was here at the last reading. track() looks at the file itself. */
    has: (id) => Boolean(id && sql.here.get(id)),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async close() {
      if (closing.signal.aborted) return;
      closing.abort();
      if (watching) {
        clearInterval(watching.timer);
        clearInterval(watching.drives);
        clearTimeout(watching.settle);
        for (const each of watching.watchers) each.close();
        watching = null;
      }
      await scanning?.catch(() => {});
      await filling;
      listeners.clear();
      database.close();
    },
  };
}
