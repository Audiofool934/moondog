// What the listener drags onto the window: images for the next message, folders of music, or a history file to import.
export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export const onlyImages = (list) => list.length > 0 && [...list].every((entry) => IMAGE_TYPES.has(entry.type));

/** The hint while something is held over the window. A browser says only the type then, and a folder has none. */
export function dropHint(items) {
  if (onlyImages(items)) return "dropToAttach";
  return items.length > 0 && [...items].every((item) => !item.type) ? "dropToAddMusic" : "dropToImport";
}

const PLAYLIST_FILE = /\.(?:m3u8?|pls)$/iu;

/** { folders, playlists, file, songs } of a drop: every folder's and playlist file's path, the first other file's, and whether that is a song. */
export function droppedPaths({ files, items }, pathOf) {
  const dropped = [...files].map((file, at) => ({ path: pathOf(file), type: file.type, folder: items[at]?.webkitGetAsEntry?.()?.isDirectory === true })).filter(({ path }) => path);
  const isPlaylist = ({ folder, path }) => !folder && PLAYLIST_FILE.test(path);
  const file = dropped.find((each) => !each.folder && !isPlaylist(each));
  return { folders: dropped.filter(({ folder }) => folder).map(({ path }) => path), playlists: dropped.filter(isPlaylist).map(({ path }) => path), file: file?.path ?? null, songs: Boolean(file?.type?.startsWith("audio/")) };
}
