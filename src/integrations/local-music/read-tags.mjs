// What an audio file says about itself: its names, its sound, and its cover. The file is only read.
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { gainsFrom } from "../../core/loudness.mjs";

/** The files a scan looks at. Some play only through another decoder; see playable-file.mjs. */
const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".aac", ".flac", ".wav", ".aif", ".aiff", ".aifc", ".ogg", ".oga", ".opus",
  ".ape", ".wv", ".wma", ".dsf", ".dff"]);
export const isAudioFile = (name) => AUDIO_EXTENSIONS.has(path.extname(name).toLowerCase());

const LARGEST_COVER = 12 * 1024 * 1024;
const COVER_NAMES = ["cover", "folder", "front", "album", "albumart"];

// Windows-1252 gives these bytes their own letters; every other byte keeps its value.
const CP1252 = new Map([..."€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ"].map((letter, index) => [letter, 0x80 + index]));
const strictText = (label) => new TextDecoder(label, { fatal: true });

const HAN = /\p{Script=Han}/u;
const EAST_ASIAN = /[\u3000-\u30ff\uff00-\uff60\uffe0-\uffef]|\p{Script=Han}/u;
const decoded = (label, bytes) => { try { return strictText(label).decode(bytes); } catch { return null; } };
// One that comes out in the middle of a Latin word was that word's own accents.
const eastAsian = (label, bytes) => { const text = decoded(label, bytes); return text === null || /[a-z]\p{Script=Han}|\p{Script=Han}[a-z]/u.test(text) ? null : text; };
const foreignTo = (text) => [...text].filter((letter) => letter.codePointAt(0) > 0x7f);
const isAll = (letters, kind) => letters.every((letter) => kind.test(letter));

/**
 * Older taggers in East Asia wrote their own encoding into a field that says it is Latin-1, so a name reads as
 * "ÖÜ½ÜÂ×". Two or more accented letters side by side that are also valid GBK, Shift-JIS or Big5, made only of the
 * characters each is mostly used for, are put back; "Björk", "Sigur Rós" and "Motörhead" have no such run.
 */
export function repairedText(value) {
  if (typeof value !== "string") return value;
  const text = value.replace(/\u0000+$/gu, "").trim();
  if (!/[^\u0000-\u007f]{2}/u.test(text) && !/[\u0080-\u00a0]|[‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ][^\s]/u.test(text)) return text;
  const bytes = [];
  for (const letter of text) {
    const byte = CP1252.get(letter) ?? letter.codePointAt(0);
    if (byte > 0xff) return text;
    bytes.push(byte);
  }
  const buffer = Uint8Array.from(bytes);
  // UTF-8 stored in a Latin-1 field is certain when it decodes at all.
  const utf8 = decoded("utf-8", buffer);
  if (utf8 !== null) return utf8;
  const chinese = eastAsian("gb18030", buffer);
  const han = chinese === null ? [] : foreignTo(chinese);
  // GB2312's own characters, two high bytes each, are the ones in use; a chance match from accented letters lands
  // among the rare ones. One of them inside a Latin name is more likely that name's own accents.
  const high = bytes.filter((byte) => byte >= 0xa1).length;
  if (isAll(han, EAST_ASIAN) && high === han.length * 2 && (han.length > 1 || (han.length === 1 && !/[a-z]/iu.test(chinese)))) return chinese;
  // Shift-JIS gives the commonest Chinese bytes to half-width kana, which no song is named in, so those tell them apart.
  const japanese = eastAsian("shift_jis", buffer);
  const kanji = japanese === null ? [] : foreignTo(japanese);
  if (kanji.length > 1 && isAll(kanji, EAST_ASIAN) && (/[\u3040-\u30ff]/u.test(japanese) || isAll(kanji, HAN))) return japanese;
  // Traditional characters are in GBK's extension; at least half of a name is usually in GB2312 all the same.
  const common = han.filter((letter) => HAN.test(letter)).length;
  if (common > 1 && isAll(han, EAST_ASIAN) && strictPairs(bytes) * 2 >= han.length) return chinese;
  const traditional = eastAsian("big5", buffer);
  const signs = traditional === null ? [] : foreignTo(traditional);
  return signs.length > 1 && isAll(signs, HAN) && leads(bytes).every((byte) => byte >= 0xa4 && byte <= 0xc6) ? traditional : text;
}
// The first bytes of a text's two-byte characters, and how many of those characters are GB2312's.
function leads(bytes) {
  const found = [];
  for (let at = 0; at < bytes.length; at += 1) if (bytes[at] > 0x80) { found.push(bytes[at]); at += 1; }
  return found;
}
function strictPairs(bytes) {
  let pairs = 0;
  for (let at = 0; at < bytes.length; at += 1) if (bytes[at] > 0x80) { if (bytes[at] >= 0xb0 && bytes[at] <= 0xf7 && bytes[at + 1] >= 0xa1) pairs += 1; at += 1; }
  return pairs;
}

// A name in a file is anybody's words, of any length. What could move a terminal's cursor or turn a line around is
// taken out, and the rest is cut before anything looks for a pattern in it.
const LONGEST_NAME = 500;
/** A name from a file as one plain line, or null. */
export function nameFrom(value) {
  if (typeof value !== "string") return null;
  const text = repairedText(value.slice(0, LONGEST_NAME * 4)).toWellFormed().replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, " ").replace(/\s+/gu, " ").trim();
  return Array.from(text).slice(0, LONGEST_NAME).join("") || null;
}
// What rippers and players write when they do not know.
const PLACEHOLDER = /^<?(?:unknown(?: (?:artist|album|title))?|未知(?:艺术家|艺人|歌手|专辑|標題|标题)?|untitled album|no (?:artist|title))>?$/iu;
const said = (value) => { const text = nameFrom(value); return text && !PLACEHOLDER.test(text) ? text : null; };
const whole = (value) => (Number.isSafeInteger(value) && value > 0 ? value : null);

/** A name for a file without tags: "03 - Mara Vale - Midnight Lines.flac" gives its number, artist and title. */
export function namesFromFile(file) {
  const base = nameFrom(path.basename(file, path.extname(file)).replace(/_/gu, " ")) ?? "Untitled";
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
  const name = (nameFrom(folders.at(-1)) ?? "").replace(/_/gu, " ").replace(/\s*[[(](?:flac|mp3|ape|wav|m4a|alac|aac|\d+\s*k(?:bps)?|\d+bit)[^\])]*[\])]/giu, "")
    // A year is taken off only when it is set apart, so "Live 1998" keeps its own.
    .replace(new RegExp(String.raw`^(?:[[(]${year}[\])]|${year}\s*[-–—.])\s*`, "u"), "").replace(new RegExp(String.raw`\s*(?:[[(]${year}[\])]|[-–—]\s*${year})$`, "u"), "").trim();
  const parted = new RegExp(String.raw`^(.+?)\s+[-–—]\s+(?:[[(]?${year}[\])]?\s+[-–—]\s+)?(.+)$`, "u").exec(name);
  return { album: (parted ? parted[2] : name) || null, artist: parted ? parted[1] : null, disc: disc ? whole(Number(disc[1])) : null };
}

/** All that is known of a file nothing was read from. */
export function namesFromPlace(file, root) {
  const named = namesFromFile(file);
  // A numbered song sits in an album's folder; one without a number may be in a folder of anything.
  const around = named.track ? namesFromFolders(file, root) : {};
  return { ...named, artist: named.artist ?? around.artist ?? null, album: around.album ?? null, disc: around.disc ?? null };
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
  const tags = Object.values(native ?? {}).flat();
  const cue = tags.find((tag) => /^(?:TXXX:)?cuesheet$/iu.test(tag.id) && typeof tag.value === "string")?.value ?? null;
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
    genre: nameFrom(common.genres?.[0]),
    isrc: nameFrom(common.isrcs?.[0])?.replace(/[\s-]/gu, "").toUpperCase() ?? null,
    duration_ms: Math.round(seconds * 1000),
    container: nameFrom(format.container),
    codec: nameFrom(format.codec),
    lossless: format.lossless === true,
    bitrate: Number.isFinite(format.bitrate) ? Math.round(format.bitrate) : null,
    sample_rate: whole(format.sampleRate),
    bits: whole(format.bitsPerSample),
    ...gainsFrom(tags),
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
  const file = path.join(directory, name);
  if (!((await stat(file).catch(() => null))?.size <= LARGEST_COVER)) return null;
  const data = await readFile(file).catch(() => null);
  return data?.length ? { data } : null;
}
