// The index of the listener's own music files: which folders they added, and what each song in them is. It lives in
// a file of its own, apart from the library, because all of it can be read again from the folders.
//
// A song is a file, or a part of one: start_ms and end_ms are for an album kept as a single file. Its id outlives a
// rename, a move and new tags, so playlists and analysis keep pointing at it. A song whose file is gone stays here,
// marked missing, and comes back under the same id when the file does. cue says which CUE sheet a file was read with;
// see local-music.mjs.
//
// A folder's available is 1 when it was last read, 0 when it was not there, and -1 when reading it was refused.
//
// local_analysis holds what an analyzer found out about a song's sound, one row per analyzer and version. Nothing
// else depends on it, so it can be emptied and made again.
import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { resolveMoondogStateDirectory } from "../../core/state-directory.mjs";

const SCHEMA_VERSION = 1;
export const localMusicDirectory = (environment = process.env) => path.join(resolveMoondogStateDirectory(environment), "local-music");
export const localMusicIndexPath = (environment = process.env) => path.join(localMusicDirectory(environment), "index.sqlite");

const schema = `
  CREATE TABLE IF NOT EXISTS local_folders (
    folder_id TEXT PRIMARY KEY NOT NULL,
    path TEXT NOT NULL UNIQUE,
    available INTEGER NOT NULL DEFAULT 1,
    added_at TEXT NOT NULL,
    scanned_at TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS local_tracks (
    track_id TEXT PRIMARY KEY NOT NULL,
    folder_id TEXT REFERENCES local_folders(folder_id) ON DELETE SET NULL,
    path TEXT NOT NULL,
    start_ms INTEGER NOT NULL DEFAULT 0,
    end_ms INTEGER,
    size INTEGER NOT NULL,
    modified_ms INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    missing INTEGER NOT NULL DEFAULT 0,
    problem TEXT,
    title TEXT,
    artist TEXT,
    album TEXT,
    album_artist TEXT,
    lead_artist TEXT,
    disc INTEGER,
    track INTEGER,
    year INTEGER,
    genre TEXT,
    isrc TEXT,
    duration_ms INTEGER,
    container TEXT,
    codec TEXT,
    lossless INTEGER NOT NULL DEFAULT 0,
    bitrate INTEGER,
    sample_rate INTEGER,
    bits INTEGER,
    song_gain REAL,
    album_gain REAL,
    cover TEXT,
    cue TEXT,
    added_at TEXT NOT NULL,
    UNIQUE (path, start_ms)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS local_tracks_by_folder ON local_tracks(folder_id);
  CREATE INDEX IF NOT EXISTS local_tracks_by_fingerprint ON local_tracks(fingerprint);
  CREATE INDEX IF NOT EXISTS local_tracks_by_title ON local_tracks(title COLLATE NOCASE);
  CREATE INDEX IF NOT EXISTS local_tracks_by_isrc ON local_tracks(isrc);
  CREATE TABLE IF NOT EXISTS local_analysis (
    track_id TEXT NOT NULL REFERENCES local_tracks(track_id) ON DELETE CASCADE,
    analyzer TEXT NOT NULL,
    version TEXT NOT NULL,
    status TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    vector BLOB,
    facts_json TEXT,
    error TEXT,
    analyzed_at TEXT NOT NULL,
    PRIMARY KEY (track_id, analyzer, version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS local_meta (name TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) STRICT;
  -- Counts every change to a song, in the change's own transaction, so a scan that changed nothing is known at once.
  INSERT INTO local_meta(name, value) VALUES ('songs_version', '0') ON CONFLICT(name) DO NOTHING;
  CREATE TRIGGER IF NOT EXISTS local_track_added AFTER INSERT ON local_tracks
    BEGIN UPDATE local_meta SET value = CAST(value AS INTEGER) + 1 WHERE name = 'songs_version'; END;
  CREATE TRIGGER IF NOT EXISTS local_track_changed AFTER UPDATE ON local_tracks
    BEGIN UPDATE local_meta SET value = CAST(value AS INTEGER) + 1 WHERE name = 'songs_version'; END;
`;

export async function openLocalMusicIndex({ databasePath = localMusicIndexPath(), readOnly = false } = {}) {
  const { DatabaseSync } = await import("node:sqlite");
  const file = path.resolve(databasePath);
  if (!readOnly) mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(file, { readOnly });
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    if (readOnly) return database;
    const version = database.prepare("PRAGMA user_version").get().user_version;
    if (version > SCHEMA_VERSION) throw Object.assign(new Error("The local music index was written by a newer Moondog."), { code: "local_music_newer" });
    database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF");
    database.exec(schema);
    if (!database.prepare("SELECT 1 FROM pragma_table_info('local_tracks') WHERE name = 'cue'").get()) database.exec("ALTER TABLE local_tracks ADD COLUMN cue TEXT");
    if (!database.prepare("SELECT 1 FROM pragma_table_info('local_tracks') WHERE name = 'song_gain'").get()) {
      // Every file counts as changed, so that its loudness is read.
      database.exec("ALTER TABLE local_tracks ADD COLUMN song_gain REAL; ALTER TABLE local_tracks ADD COLUMN album_gain REAL; UPDATE local_tracks SET modified_ms = 0");
    }
    if (version < SCHEMA_VERSION) database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    if (process.platform !== "win32") chmodSync(file, 0o600);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
