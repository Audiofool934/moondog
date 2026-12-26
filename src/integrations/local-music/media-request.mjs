// Answers the desktop window's requests for the listener's own music: moondog-media://local/<song id> for its sound
// and moondog-media://local/cover/<picture> for its cover. The page names an id and never learns a path, and only
// what the index holds can be asked for.
import { stat } from "node:fs/promises";
import path from "node:path";
import { localMusicDirectory, localMusicIndexPath, openLocalMusicIndex } from "./index-store.mjs";
import { playableFile } from "./playable-file.mjs";

const SONG = /^\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/u;
const COVER = /^\/cover\/([0-9a-f]{40}\.(jpg|png|webp))$/u;

export function createLocalMedia({ environment = process.env } = {}) {
  let index = null;
  return {
    /** { file, type, immutable } for a request's address, or null. */
    async find(address) {
      const { hostname, pathname } = new URL(address);
      if (hostname !== "local") return null;
      const cover = COVER.exec(pathname);
      if (cover) return { file: path.join(localMusicDirectory(environment), "covers", cover[1]), type: `image/${cover[2] === "jpg" ? "jpeg" : cover[2]}`, immutable: true };
      const id = SONG.exec(pathname)?.[1];
      if (!id) return null;
      index ??= openLocalMusicIndex({ databasePath: localMusicIndexPath(environment), readOnly: true }).catch(() => { index = null; return null; });
      const row = (await index)?.prepare("SELECT * FROM local_tracks WHERE track_id = ? AND missing = 0 AND problem IS NULL").get(id);
      if (!row || !(await stat(row.path).catch(() => null))?.isFile()) return null;
      return playableFile(row, { environment });
    },
  };
}
