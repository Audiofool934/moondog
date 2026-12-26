import { constants } from "node:fs";
import { chmod, copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { matchesLibrarySong } from "./track-title.mjs";

const oneLine = (value) => typeof value === "string"
  ? value.toWellFormed().replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, " ").replace(/\s+/gu, " ").trim()
  : "";

// Both folder and audio names have a fixed prefix, including when a title is a Windows device name.
function fileLabel(title) {
  const clean = oneLine(title).normalize("NFC").replace(/[<>:"/\\|?*#%]/gu, " ").replace(/\s+/gu, " ").trim();
  let label = "";
  for (const letter of clean) {
    if (Buffer.byteLength(label + letter) > 120) break;
    label += letter;
  }
  return label.replace(/[. ]+$/u, "") || "Untitled";
}

function catalogLinks(entry, storefront) {
  const refs = entry.refs ?? {};
  const links = {};
  const spotify = typeof refs.spotify_uri === "string" && /^spotify:track:([a-zA-Z0-9]{22})$/u.exec(refs.spotify_uri);
  if (spotify && (!(refs.spotify_title || refs.spotify_credit) ||
    matchesLibrarySong(entry, refs.spotify_title || entry.title, [refs.spotify_credit || entry.artist_credit], true))) {
    links.spotify = `https://open.spotify.com/track/${spotify[1]}`;
  }
  const numeric = (id) => typeof id === "string" && /^[1-9]\d{0,19}$/u.test(id);
  if (numeric(refs.apple_music_id)) {
    const region = typeof storefront === "string" && /^[a-z]{2}$/u.test(storefront) ? storefront + "/" : "";
    links.apple_music = `https://music.apple.com/${region}song/${refs.apple_music_id}`;
  }
  if (numeric(refs.netease_id)) links.netease = `https://music.163.com/song?id=${refs.netease_id}`;
  // QQ's public playlist can supply either a songmid or its older numeric songid.
  const qq = refs.qq_music_id;
  if (numeric(qq)) links.qq_music = `https://i.y.qq.com/v8/playsong.html?songid=${qq}`;
  else if (typeof qq === "string" && /^[a-zA-Z0-9]{14}$/u.test(qq) && /[a-zA-Z]/u.test(qq)) {
    links.qq_music = `https://y.qq.com/n/ryqq/songDetail/${qq}`;
  }
  return links;
}

async function copyAudio(source, destination) {
  if (!source) return false;
  // On a disk that can share a file's bytes between copies, as a Mac's can, the copy takes no room.
  try { await copyFile(source, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE); }
  catch (error) {
    if (error.code === "ENOENT") return false; // Its audio was removed after the Library checked it.
    throw error;
  }
  await chmod(destination, 0o600);
  return true;
}

async function newExportFolder(directory, name, signal) {
  const base = path.resolve(directory, `Moondog - ${fileLabel(name)}`);
  for (let copy = 1; ; copy++) {
    signal?.throwIfAborted();
    const folder = copy === 1 ? base : `${base} (${copy})`;
    try {
      await mkdir(folder, { mode: 0o700 });
      return folder;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

/**
 * A movable folder containing the ordered playlist, and a copy of the audio that is on this computer: the made tracks
 * (trackFile) and the listener's own files (songFile). Any other song is listed by its link.
 */
export async function writePortablePlaylist({ playlist, directory, trackFile, songFile, signal }) {
  const name = oneLine(playlist?.name);
  if (!name || !Array.isArray(playlist.entries)) throw new TypeError("Choose a Library playlist to export.");
  if (typeof directory !== "string" || !directory.trim()) throw new TypeError("Choose a directory for the playlist.");
  signal?.throwIfAborted();
  const output = await newExportFolder(directory, name, signal);
  try {
    await mkdir(path.join(output, "audio"), { mode: 0o700 });
    const entries = [];
    const files = new Map();
    const lines = ["#EXTM3U", `#PLAYLIST:${name}`, "# Catalog links open song pages on their music services."];
    let catalogLinked = 0, audioCopied = 0, missingAudio = 0, unlinkedSongs = 0;
    // Each file is copied once, however often the playlist holds it.
    const audioOf = async (id, title, find) => {
      if (!files.has(id)) {
        const source = await find?.(id) ?? null;
        const audio = `audio/${String(entries.length + 1).padStart(3, "0")} - ${fileLabel(title)}${path.extname(source ?? "").toLowerCase()}`;
        files.set(id, await copyAudio(source, path.join(output, audio)) ? audio : null);
      }
      return files.get(id);
    };
    for (const entry of playlist.entries) {
      signal?.throwIfAborted();
      const title = oneLine(entry.title);
      const artist = oneLine(entry.artist_credit);
      const label = [artist, title].filter(Boolean).join(" - ");
      let location;
      if (entry.kind === "made") {
        location = entry.made_id ? await audioOf(entry.made_id, title, trackFile) : null;
        entries.push({ kind: "made", title, artist_credit: artist, audio: location });
        if (location) audioCopied++;
        else { missingAudio++; lines.push(`# Audio unavailable: ${label}`); }
      } else {
        const links = catalogLinks(entry, playlist.storefront);
        const album = oneLine(entry.album);
        const isrc = typeof entry.isrc === "string" && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/u.test(entry.isrc) ? entry.isrc : null;
        const audio = entry.refs?.local_id ? await audioOf(entry.refs.local_id, label, songFile) : null;
        entries.push({ kind: "song", title, artist_credit: artist, ...(album && { album }), ...(isrc && { isrc }), links, ...(audio && { audio }) });
        location = audio ? null : Object.hasOwn(links, playlist.origin) ? links[playlist.origin] : Object.values(links)[0];
        if (location) catalogLinked++;
        else if (audio) { audioCopied++; location = audio; }
        else { unlinkedSongs++; lines.push(`# No catalog link: ${label}`); }
      }
      if (location) lines.push(`#EXTINF:-1,${label}`, location);
    }
    const options = { flag: "wx", mode: 0o600, encoding: "utf8", signal };
    await writeFile(path.join(output, "playlist.m3u8"), lines.join("\n") + "\n", options);
    await writeFile(path.join(output, "playlist.json"), JSON.stringify({ version: 1, name, entries }, null, 2) + "\n", options);
    signal?.throwIfAborted();
    return { directory: output, entries: entries.length, catalogLinked, audioCopied, missingAudio, unlinkedSongs };
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}
