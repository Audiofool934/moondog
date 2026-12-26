// What an audio file says about itself: its names, its sound, and its cover. The file is only read.
import { readFile } from "node:fs/promises";
import path from "node:path";

/** The files a scan looks at. Some play only through another decoder; see playable-file.mjs. */
const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".aac", ".flac", ".wav", ".aif", ".aiff", ".aifc", ".ogg", ".oga", ".opus",
  ".ape", ".wv", ".wma", ".dsf", ".dff"]);
export const isAudioFile = (name) => AUDIO_EXTENSIONS.has(path.extname(name).toLowerCase());

const LARGEST_COVER = 12 * 1024 * 1024;
const COVER_NAMES = ["cover", "folder", "front", "album", "albumart"];

// Windows-1252 gives these bytes their own letters; every other byte keeps its value.
const CP1252 = new Map([..."€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ"].map((letter, index) => [letter, 0x80 + index]));
const strictText = (label) => new TextDecoder(label, { fatal: true });

/**
 * Older Chinese taggers wrote GBK bytes into a field that says it is Latin-1, which reads as "ÖÜ½ÜÂ×". Two or more
 * accented letters side by side that are also valid GB18030 made only of common Chinese are put back; "Björk",
 * "Sigur Rós" and "Motörhead" have no such run.
 */
export function repairedText(value) {
  if (typeof value !== "string") return value;
  const text = value.replace(/\u0000+$/gu, "").trim();
  if (!/[\u0080-\u00ff]{2}/u.test(text)) return text;
  const bytes = [];
  for (const letter of text) {
    const byte = CP1252.get(letter) ?? letter.codePointAt(0);
    if (byte > 0xff) return text;
    bytes.push(byte);
  }
  const buffer = Uint8Array.from(bytes);
  // UTF-8 stored in a Latin-1 field is certain when it decodes at all.
  try { return strictText("utf-8").decode(buffer); } catch { /* Not UTF-8. */ }
  try {
    const decoded = strictText("gb18030").decode(buffer);
    const foreign = [...decoded].filter((letter) => letter.codePointAt(0) > 0x7f);
    // GB2312's own characters are the ones in use; a chance match from accented letters lands among the rare ones.
    const common = foreign.filter((letter) => /[\u3000-\u303f\uff00-\uffef]/u.test(letter) || /\p{Script=Han}/u.test(letter));
    const pairs = bytes.filter((byte) => byte >= 0xa1).length;
    // One such pair inside a Latin name is more likely that name's own accents.
    const enough = foreign.length > 1 || (foreign.length === 1 && !/[a-z]/iu.test(decoded));
    return enough && common.length === foreign.length && pairs === foreign.length * 2 ? decoded : text;
  } catch { return text; }
}

const clean = (value) => {
  const text = repairedText(value);
  return typeof text === "string" && text ? text : null;
};
// What rippers and players write when they do not know.
const PLACEHOLDER = /^<?(?:unknown(?: (?:artist|album|title))?|未知(?:艺术家|艺人|歌手|专辑|標題|标题)?|untitled album|no (?:artist|title))>?$/iu;
const said = (value) => { const text = clean(value); return text && !PLACEHOLDER.test(text) ? text : null; };
const whole = (value) => (Number.isSafeInteger(value) && value > 0 ? value : null);

/** A name for a file without tags: "03 - Mara Vale - Midnight Lines.flac" gives its number, artist and title. */
export function namesFromFile(file) {
  const base = path.basename(file, path.extname(file)).replace(/_/gu, " ").replace(/\s+/gu, " ").trim();
  const numbered = /^(\d{1,3})(?:\s*[-.、]\s*|\s+)(?=\S)(.+)$/u.exec(base);
  const track = numbered ? Number(numbered[1]) : /^\d{1,2}$/u.test(base) ? Number(base) : null;
  const rest = numbered ? numbered[2] : base;
  const parted = /^(.+?)\s+[-–—]\s+(.+)$/u.exec(rest);
  return { title: (parted ? parted[2] : rest) || base, artist: parted ? parted[1] : null, track: whole(track) };
}

/** A folder that holds one disc of an album. */
export const DISC_FOLDER = /^(?:cd|dis[ck]|disque|碟|第)[\s_.-]*(\d{1,2})(?:$|[\s_.張张碟-])/iu;

/**
 * What the folders around a song say when its tags do not: "Mara Vale - 1998 - Harbour/CD 2/03 Pier.mp3" gives the
 * album, its artist and the disc. root is the folder the listener added, whose own name says nothing.
 */
export function namesFromFolders(file, root) {
  const folders = path.relative(root, path.dirname(file)).split(path.sep).filter(Boolean);
  const disc = DISC_FOLDER.exec(folders.at(-1) ?? "");
  if (disc) folders.pop();
  const year = String.raw`(?:19|20)\d{2}`;
  const name = (folders.at(-1) ?? "").replace(/_/gu, " ").replace(/\s*[[(](?:flac|mp3|ape|wav|m4a|alac|aac|\d+\s*k(?:bps)?|\d+bit)[^\])]*[\])]/giu, "")
    // A year is taken off only when it is set apart, so "Live 1998" keeps its own.
    .replace(new RegExp(String.raw`^(?:[[(]${year}[\])]|${year}\s*[-–—.])\s*`, "u"), "").replace(new RegExp(String.raw`\s*(?:[[(]${year}[\])]|[-–—]\s*${year})$`, "u"), "").trim();
  const parted = new RegExp(String.raw`^(.+?)\s+[-–—]\s+(?:[[(]?${year}[\])]?\s+[-–—]\s+)?(.+)$`, "u").exec(name);
  return { album: (parted ? parted[2] : name) || null, artist: parted ? parted[1] : null, disc: disc ? whole(Number(disc[1])) : null };
}

let parser = null;
/** Loaded with the first folder. When it can't be, the reading stops, rather than calling every file broken. */
export const loadParser = () => (parser ??= import("music-metadata"));

/**
 * Reads one file, under the folder root the listener added. Throws when it is not audio that can be understood.
 * cover is the picture inside it, { data, type }, or null, and cue the text of a CUE sheet kept inside it, or null.
 */
export async function readTags(file, { root = path.dirname(file) } = {}) {
  const { parseFile, selectCover } = await loadParser();
  const { common, format, native } = await parseFile(file, { id3v23Separator: "" });
  let seconds = format.duration;
  // Some files carry no length in their header, so it has to be counted.
  if (!(seconds > 0)) seconds = (await parseFile(file, { duration: true, estimateDuration: true, skipCovers: true })).format.duration;
  if (!(seconds > 0) || format.hasAudio === false) throw Object.assign(new Error("This file has no sound to play."), { code: "local_music_unreadable" });
  const named = namesFromFile(file);
  const around = namesFromFolders(file, root);
  const picture = selectCover(common.picture);
  // A tag can name each artist on its own; the first is who the song goes by, and the credit names them all.
  const artists = [...new Set((common.artists?.length ? common.artists : [common.artist]).map(said).filter(Boolean))];
  const albumArtist = said(common.albumArtist) ?? (common.compilation ? "Various Artists" : null);
  const title = said(common.title);
  const track = whole(common.trackNumber) ?? named.track;
  // A numbered song sits in an album's folder; one without a number may be in a folder of anything.
  const tagged = said(common.album);
  // Discs tagged "Harbour (Disc 1)" and "Harbour (Disc 2)" are one album.
  const disc = tagged && /^(.*\S)\s*[([](?:cd|dis[ck])\s*(\d{1,2})[)\]]$/iu.exec(tagged);
  const album = disc ? disc[1] : tagged ?? (track ? around.album : null);
  const cue = Object.values(native ?? {}).flat().find((tag) => /^(?:TXXX:)?cuesheet$/iu.test(tag.id) && typeof tag.value === "string")?.value ?? null;
  return {
    // A title from the tags with no artist keeps the title; the file name may still say who it is by.
    title: title ?? named.title,
    artist: artists.join(", ") || (albumArtist ?? named.artist ?? (track ? around.artist : null)),
    lead_artist: artists.length > 1 ? artists[0] : null,
    album,
    album_artist: albumArtist,
    disc: disc ? Number(disc[2]) : whole(common.discNumber) ?? around.disc,
    track,
    year: whole(common.year),
    genre: clean(common.genres?.[0]),
    isrc: clean(common.isrcs?.[0])?.replace(/[\s-]/gu, "").toUpperCase() ?? null,
    duration_ms: Math.round(seconds * 1000),
    container: clean(format.container),
    codec: clean(format.codec),
    lossless: format.lossless === true,
    bitrate: Number.isFinite(format.bitrate) ? Math.round(format.bitrate) : null,
    sample_rate: whole(format.sampleRate),
    bits: whole(format.bitsPerSample),
    cue,
    cover: picture?.data?.length && picture.data.length <= LARGEST_COVER ? { data: picture.data, type: picture.format } : null,
  };
}

/** The picture an album's folder keeps beside its songs, or null. files are the names in that folder. */
export async function readFolderCover(directory, files) {
  const pictures = files.filter((name) => /\.(?:jpe?g|png|webp)$/iu.test(name));
  const rank = (name) => {
    const at = COVER_NAMES.indexOf(path.parse(name).name.toLowerCase());
    return at < 0 ? COVER_NAMES.length : at;
  };
  // A lone picture is the cover whatever it is called; among several, only a name that says so.
  const [name] = pictures.length === 1 ? pictures : pictures.filter((each) => rank(each) < COVER_NAMES.length).sort((a, b) => rank(a) - rank(b));
  if (!name) return null;
  const data = await readFile(path.join(directory, name)).catch(() => null);
  return data?.length && data.length <= LARGEST_COVER ? { data } : null;
}
