// A CUE sheet says where each song starts in an album kept as one audio file. It is a text file beside the audio, or
// a tag inside it. Only a sheet that gives one file several songs is of use here; one that lists a file for each
// song says nothing the files do not.
import path from "node:path";
import { nameFrom, repairedText } from "./read-tags.mjs";

const FRAMES = 75;
const LONGEST_PATH = 4096;
const strict = (label, bytes) => { try { return new TextDecoder(label, { fatal: true }).decode(bytes); } catch { return null; } };

/** The text of a sheet or a playlist file. Few say how they are written: UTF-8, then Japanese when kana says so, then line by line. */
export function sheetText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const unicode = strict("utf-8", bytes);
  if (unicode !== null) return unicode;
  const japanese = strict("shift_jis", bytes);
  // GBK read as Shift JIS is full of half-width kana, which no sheet is written in.
  if (japanese && /[\u3041-\u30fe]/u.test(japanese) && !/[\uff61-\uff9f]/u.test(japanese)) return japanese;
  return new TextDecoder("windows-1252").decode(bytes);
}

const time = (text) => {
  const [, minutes, seconds, frames] = /^(\d{1,4}):(\d{1,2}):(\d{1,2})$/u.exec(text) ?? [];
  return minutes === undefined ? null : Math.round((Number(minutes) * 60 + Number(seconds) + Number(frames) / FRAMES) * 1000);
};
const number = (text) => { const value = Number.parseInt(text, 10); return value > 0 ? value : null; };

/**
 * { title, performer, year, genre, disc, files: [{ name, tracks: [{ number, title, performer, isrc, start_ms }] }] },
 * from a sheet's bytes or its text.
 */
export function parseCueSheet(sheet) {
  const album = { title: null, performer: null, year: null, genre: null, disc: null, files: [] };
  let file = null;
  let track = null;
  for (const each of (typeof sheet === "string" ? sheet : sheetText(sheet)).replace(/^\ufeff/u, "").split(/\r\n|\r|\n/u)) {
    const line = each.trim();
    const [, word, rest] = /^(\S+)\s+(.*)$/u.exec(line) ?? [];
    if (!word) continue;
    const value = nameFrom(/^"(.*)"$/u.exec(rest)?.[1] ?? rest);
    switch (word.toUpperCase()) {
      case "FILE":
        // The word after the name is the file's type.
        file = { name: repairedText((/^"(.*)"/u.exec(rest)?.[1] ?? rest.slice(0, LONGEST_PATH).replace(/\s+\S+$/u, "")).slice(0, LONGEST_PATH)), tracks: [] };
        track = null;
        album.files.push(file);
        break;
      case "TRACK":
        track = { number: number(rest), title: null, performer: null, isrc: null, start_ms: null };
        if (file && /\bAUDIO$/iu.test(rest)) file.tracks.push(track);
        break;
      case "TITLE": (track ?? album).title = value; break;
      case "PERFORMER": (track ?? album).performer = value; break;
      case "ISRC": if (track) track.isrc = value; break;
      case "INDEX": {
        const [index, at] = rest.split(/\s+/u);
        // INDEX 00 is the quiet before a song, which players leave at the end of the one before.
        if (track && Number(index) === 1) track.start_ms = time(at ?? "");
        break;
      }
      case "REM": {
        const [, name, said] = /^(\S+)\s+"?(.*?)"?$/u.exec(rest) ?? [];
        if (track || !name) break;
        if (name.toUpperCase() === "DATE") album.year = number(/\d{4}/u.exec(said)?.[0]);
        else if (name.toUpperCase() === "GENRE") album.genre = nameFrom(said);
        else if (name.toUpperCase() === "DISCNUMBER") album.disc = number(said);
        break;
      }
      default:
    }
  }
  return album;
}

/** The sheet's file with several songs in it, in order and each with a start; anything else is not split. */
const splits = (file) => file.tracks.length > 1 && file.tracks.every((track, index) => track.start_ms !== null &&
  (index === 0 || track.start_ms > file.tracks[index - 1].start_ms));

/**
 * Which of a folder's audio files a sheet splits, as Map(name → the sheet's file). Sheets are often made for a WAV
 * that was compressed afterwards, so the same name with another ending is the same file, and so is the only one here.
 */
export function filesInSheet(sheet, sheetName, audioNames) {
  const stem = (name) => path.parse(name.replace(/^.*[/\\]/u, "")).name.normalize("NFC").toLowerCase();
  const found = new Map();
  for (const file of sheet.files.filter(splits)) {
    const plain = file.name.replace(/^.*[/\\]/u, "").normalize("NFC").toLowerCase();
    const name = audioNames.find((each) => each.normalize("NFC").toLowerCase() === plain) ?? audioNames.find((each) => stem(each) === stem(file.name)) ??
      (sheet.files.length === 1 ? audioNames.find((each) => stem(each) === stem(sheetName)) ?? (audioNames.length === 1 ? audioNames[0] : null) : null);
    if (name && !found.has(name)) found.set(name, file);
  }
  return found;
}

/** What each song of a split file goes by, from the sheet first and the file's own tags after. Null when the times do not fit. */
export function songsInFile(sheet, file, tags) {
  if (!splits(file) || file.tracks.at(-1).start_ms >= tags.duration_ms) return null;
  const albumArtist = sheet.performer ?? tags.album_artist ?? tags.artist;
  return file.tracks.map((track, index) => {
    const end = file.tracks[index + 1]?.start_ms ?? null;
    return { ...tags, start_ms: track.start_ms, end_ms: end, duration_ms: (end ?? tags.duration_ms) - track.start_ms,
      title: track.title ?? `Track ${track.number ?? index + 1}`, artist: track.performer ?? albumArtist, lead_artist: null,
      album: sheet.title ?? tags.album ?? tags.title, album_artist: albumArtist, disc: sheet.disc ?? tags.disc, track: track.number ?? index + 1,
      year: sheet.year ?? tags.year, genre: sheet.genre ?? tags.genre, // The file's loudness is the whole album's.
      song_gain: null, album_gain: tags.album_gain ?? tags.song_gain ?? null, isrc: track.isrc?.replace(/[\s-]/gu, "").toUpperCase() ?? null };
  });
}
