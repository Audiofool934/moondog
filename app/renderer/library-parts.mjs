// What the library's three places share: the sidebar's list (library.mjs), the room's library face (face.mjs)
// and a playlist open on it (shelf.mjs). Covers, one song row, and what a playlist or folder can be asked to do,
// so a row and a menu read the same wherever the listener meets them.
import { mirrorsSource } from "../../src/core/library-names.mjs";
import { printedSleeve } from "./sleeves.mjs";
import { icon, make, smallRecord, songBands } from "./ui.mjs";

export const MAX_DEPTH = 4;

// moveBefore keeps focus and hover; older engines fall back to insertBefore.
const put = (parent, node, before) => (node.isConnected && node.parentNode === parent && parent.moveBefore ? parent.moveBefore(node, before) : parent.insertBefore(node, before));
/** Makes a parent hold exactly these nodes in this order, moving only what is out of place. */
export function reconcile(parent, wanted) {
  let cursor = parent.firstChild;
  for (const node of wanted) {
    if (node === cursor) cursor = cursor.nextSibling;
    else put(parent, node, cursor);
  }
  while (cursor) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
}

/** Draws a long run of tiles a part at a time: `step` at first, and as many again whenever the last one comes near the view. */
export function inParts({ scroller, step, draw }) {
  let shown = step;
  const end = new IntersectionObserver((seen) => {
    if (!seen.some((each) => each.isIntersecting)) return;
    shown += step;
    draw();
  }, { root: scroller, rootMargin: "0px 0px 800px" });
  return {
    reset() { shown = step; },
    part: (all) => all.slice(0, shown),
    /** Waits for `last`, the last tile drawn, unless the whole of `all` is; with no tile it waits for nothing. */
    watch(last, all) { end.disconnect(); if (last && all.length > shown) end.observe(last); },
  };
}

// ── Covers ─────────────────────────────────────────────────────────────────────────────────
const madeCover = (id) => `moondog-media://generated/${id}/cover.svg`;
// A playlist's cover: its own or the first song's artwork, or the first made track's drawn cover.
export function coverUrl(cover) {
  if (cover?.made_id) return madeCover(cover.made_id);
  return cover?.artwork_url ?? null;
}
/** Once the music folders are read, what was found in the one called `name`, in place of the word that it is being read; null before. */
export function folderRead({ folders = [], scanning, waiting }, name, t, locale) {
  const folder = !scanning && !waiting && folders.find((each) => each.path.split(/[\\/]/u).filter(Boolean).at(-1) === name);
  return folder ? `${name} · ${folder.songs === 1 ? t("oneEntry") : t("entries", { count: new Intl.NumberFormat(locale).format(folder.songs) })}` : null;
}
/** The title a sleeve is printed for, when a collection is an album; an artist, a playlist and the made tracks have none. */
export const albumTitle = (collection) => (String(collection?.id).startsWith("album:") ? collection.name ?? "" : "");
export const entryCover = (entry) => (entry.kind === "made" ? madeCover(entry.made_id) : entry.refs?.artwork_url ?? null);

/**
 * Draws a cover into its holder, lazily; one that is missing or fails leaves the glyph, or nothing. `now` is for a
 * cover the window has already read and shows this instant: it is not put off. `songs` is how many a large sleeve
 * holds: with no picture it shows their record about the glyph. An album says its title in `album` and shows a print of
 * its own instead; `small` is for a sleeve the size of a song's row, which without either shows a small record.
 */
export function drawCover(holder, url, glyph = null, { now = false, songs = null, name = "", album = "", small = false } = {}) {
  const blank = () => {
    if (album || small) { holder.classList.remove("blank-art"); holder.replaceChildren(album ? printedSleeve(album, { small }) : smallRecord()); return; }
    holder.replaceChildren(...(glyph && songs !== null ? [songBands(songs, name)] : []), ...(glyph ? [icon(glyph)] : []));
    holder.classList.toggle("blank-art", Boolean(glyph));
  };
  if (!url) { blank(); return; }
  const image = make("img");
  image.alt = "";
  image.loading = now ? "eager" : "lazy";
  if (now) image.decoding = "sync";
  image.addEventListener("error", blank);
  image.src = url;
  holder.classList.remove("blank-art");
  holder.replaceChildren(image);
}

// ── One song ───────────────────────────────────────────────────────────────────────────────
const menuKey = (event) => event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
export { menuKey };

/**
 * A song's row: its place or its sound, its sleeve, its name over who made it, and the album at the row's end
 * when there is room. The number turns into a play mark under the pointer, and into moving bars while the song
 * plays. `update` redraws it for an entry; the caller adds what is its own (selection, dragging).
 */
export function songRow({ t, onPlay, onMenu }) {
  const item = make("li", "shelf-row");
  const button = make("button", "shelf-open");
  button.type = "button";
  const lead = make("span", "shelf-index");
  const number = make("span", "shelf-number");
  const bars = make("span", "shelf-bars");
  bars.append(make("i"), make("i"), make("i"));
  lead.append(number, icon("play", "icon shelf-go"), bars);
  const thumb = make("span", "sleeve");
  const words = make("span", "shelf-words");
  const song = make("strong");
  const by = make("span");
  words.append(song, by);
  const album = make("span", "shelf-album");
  button.append(lead, thumb, words, album);
  const more = make("button", "more");
  more.type = "button";
  more.tabIndex = -1;
  more.append(icon("more"));
  item.append(button, more);
  const row = { item, button, more, album, credit: by, entry: null, cover: undefined };
  const playable = () => row.entry && (row.entry.kind !== "made" || row.entry.audio_kept);
  const play = () => { if (playable()) onPlay(row.entry); };
  // A click on the number plays; anywhere else on the row it is the caller's click.
  lead.addEventListener("click", (event) => { event.stopPropagation(); play(); });
  button.addEventListener("dblclick", play);
  button.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); play(); }
    if (menuKey(event)) { event.preventDefault(); void onMenu(row.entry, event); }
  });
  more.addEventListener("click", (event) => { event.stopPropagation(); void onMenu(row.entry, event); });
  row.update = (entry, index) => {
    row.entry = entry;
    item.dataset.id = entry.id;
    number.textContent = index === null ? "" : String(index + 1);
    if (song.textContent !== entry.title) song.textContent = entry.title;
    const credit = entry.kind === "made" ? t()("madeByMoondog") : entry.artist_credit;
    by.hidden = false;
    delete album.dataset.tip;
    if (by.textContent !== credit) by.textContent = credit;
    const from = entry.kind === "made" ? "" : entry.album ?? "";
    if (album.textContent !== from) album.textContent = from;
    const gone = entry.kind === "made" && !entry.audio_kept;
    item.classList.toggle("gone", gone);
    item.classList.toggle("made", entry.kind === "made");
    const away = isAway(entry);
    item.classList.toggle("away", away);
    if (gone || away) item.dataset.tip = t()(gone ? "receiptOnly" : "songAway"); else delete item.dataset.tip;
    const cover = entryCover(entry), shown = cover ?? `album:${entry.album ?? ""}`;
    if (row.cover !== shown) { row.cover = shown; drawCover(thumb, cover, null, { album: entry.album ?? "", small: true }); }
    more.setAttribute("aria-label", t()("entryActions"));
  };
  // The song the player holds: its bars show, and move while it sounds.
  row.setPlaying = (mine, sounding) => {
    item.classList.toggle("current", mine);
    item.classList.toggle("sounding", mine && sounding);
  };
  return row;
}
// A song that is only a file of the listener's, on a drive that is not connected or since deleted. A service can still have it.
const SERVICE_REFS = ["spotify_uri", "apple_music_id", "netease_id", "qq_music_id"];
export const isAway = (entry) => Boolean(entry.refs?.local_id && !entry.on_device && !SERVICE_REFS.some((ref) => entry.refs[ref]));
const told = (value) => String(value ?? "").normalize("NFKC").toLocaleLowerCase().trim();
// How surely an entry is the player's song: 0 when it is not, 1 by its name alone, 2 by its album too, 3 by the recording.
function matchOf(entry, now) {
  const [, key, id] = /^(\w+):(.+)$/su.exec(now.keepRef ?? "") ?? [];
  const own = entry.kind === "made" ? key === "made" && entry.made_id : key && entry.refs?.[key];
  if (own && String(own) === id) return 3;
  if (own && (key === "made" || key === "local_id")) return 0;
  if (!now.title || told(now.title) !== told(entry.title)) return 0;
  if (entry.kind === "made" || now.generated) return entry.kind === "made" && now.generated ? 1 : 0;
  const artists = (now.artists ?? []).map(told).filter(Boolean);
  if (artists.length && !artists.some((artist) => told(entry.artist_credit).includes(artist))) return 0;
  if (now.album && entry.album && told(now.album) === told(entry.album)) return 2;
  // A service can play its own copy of a recording under another id, but then the album is the same.
  return own ? 0 : 1;
}

/**
 * Finds which entries of a list the player's song is, as a set of their ids: the closest matches only. A song that is in
 * the list twice is one row when the player says which it plays, and otherwise both. The answer is kept until the list or
 * the song changes, because a window asks several times a second.
 */
export function playingFinder() {
  let last = { entries: null };
  return (entries, now) => {
    const song = now ? JSON.stringify([now.entryId, now.keepRef, now.title, now.artists, now.album]) : null;
    if (last.entries === entries && last.count === entries.length && last.song === song) return last.ids;
    let best = 1;
    let ids = new Set();
    for (const entry of now ? entries : []) {
      const match = matchOf(entry, now);
      if (match < best) continue;
      if (match > best) { best = match; ids = new Set(); }
      ids.add(entry.id);
    }
    if (ids.has(now?.entryId)) ids = new Set([now.entryId]);
    last = { entries, count: entries.length, song, ids };
    return ids;
  };
}

/** The menu of places a song can be added to: a new playlist, then the listener's own by name. */
export function addTargets(playlists, t, from = null) {
  const own = playlists.filter((each) => each.id !== from && !each.saved && !mirrorsSource(each.id)).sort((a, b) => a.name.localeCompare(b.name));
  return [{ id: "new", label: t("newPlaylist") }, ...(own.length ? [{ type: "separator" }] : []), ...own.map((each) => ({ id: `to:${each.id}`, label: each.name }))];
}

/**
 * Says what became of songs added to a playlist. When it already has all of them, asks whether to add them once more,
 * and `again` does. Saved holds a song once.
 */
export async function addedReceipt({ added, already, playlist, name }, { t, notice, again }) {
  if (added && already) notice(t("addedSome", { added, already, name }));
  else if (added) notice(playlist?.saved ? t("keptInSaved") : t("savedTo", { name }));
  else if (!playlist?.saved && again && window.moondogApp?.confirm) {
    if (await window.moondogApp.confirm({ message: t("alreadyIn", { name }), confirm: t("addAgain"), cancel: t("cancel") })) again();
  } else notice(t("alreadyIn", { name }));
}

// ── What a playlist or a folder can be asked to do ─────────────────────────────────────────
function playlistImportCount({ read, total, partial }, t) {
  if (Number.isInteger(total) && total > read) return t("importReadOf", { read, total });
  return partial ? t("importPartial", { read }) : t("entries", { count: read });
}

const PLAYLIST_SERVICES = { spotify: "Spotify", apple_music: "Apple Music", netease: "netease", qq_music: "qqMusic" };
export function playlistImportQuestion(preview, t) {
  const service = PLAYLIST_SERVICES[preview.provider] ?? "";
  const from = service === "netease" || service === "qqMusic" ? t(service) : service;
  return { message: t("importQuestion", { name: preview.name }), detail: `${playlistImportCount(preview, t)} · ${from}\n${preview.sample.join("\n")}`,
    confirm: t("importConfirm"), cancel: t("cancel"), checkbox: t("importShapesTaste"), checked: preview.owned === true };
}

export function playlistImportReceipt(data, t) {
  const receipt = data.taste === "added" ? t("importedWithTaste", { name: data.playlist?.name ?? "" }) : data.taste === "failed" ? t("importedTasteFailed")
    : t("importedPlaylist", { name: data.playlist?.name ?? "" });
  if (data.left_out) return `${receipt} ${t("importLeftOut", { count: data.left_out })}`;
  return data.partial ? `${receipt} ${playlistImportCount(data, t)}` : receipt;
}

export function playlistPlaybackNotice(data, t) {
  if (data.state === "empty") return t("playlistEmpty");
  // The service didn't answer, which says nothing about the songs.
  if (data.state === "service_unreachable") return t("noticePlaylistUnreachable");
  // The one song the listener chose isn't there, so nothing plays in its place.
  if (data.state === "not_found" && data.chosen) return t("libraryQueueNotFound");
  if (data.state === "not_found" && !(data.withAppleMusic && data.remaining_count)) return t("noticeNothingFound");
  const parts = [];
  if (data.player === "moondog") {
    if (data.state === "playing" && data.withAppleMusic) parts.push(t(data.whole_songs ? "mixFullSongs" : "mixPreviews"));
    if (data.state === "pending") parts.push(t("localPlayPending"));
    if (data.state === "completed") parts.push(t("localPlayCompleted"));
    if (data.state === "failed" && !data.failed_to_play) parts.push(t("localPlayFailed"));
    if (data.withAppleMusic) {
      const count = (data.playing ?? 0) + (data.queued ?? 0) + (data.completed ?? 0) + Number(data.state === "pending");
      if (count > 0) parts.push(count === 1 ? t("oneEntry") : t("entries", { count }));
    }
    if (data.failed_to_play) parts.push(t("localPlayFailures", { count: data.failed_to_play }));
    if (data.not_started) parts.push(t("localPlayUnattempted", { count: data.not_started }));
  }
  if ((data.player === "moondog" || data.withAppleMusic || data.unreached) && data.not_found) parts.push(t("mixUnavailable", { count: data.not_found }));
  if (data.needs_service) parts.push(t("needService", { count: data.needs_service }));
  if (data.files_away) parts.push(t("songsAway", { count: data.files_away }));
  if (data.unreached) parts.push(t("mixUnreached", { count: data.unreached }));
  if (data.withAppleMusic && data.remaining_count) parts.push(t("mixRemaining", { count: data.remaining_count }));
  if (parts.length) return parts.join(" · ");
  return data.left_out_made ? t("madeLeftOut", { action: t("playAppleMix") }) : data.not_found ? t("notFoundSome") : null;
}

export async function confirmPlaylistRefresh(preview, { t, confirm, send, notice }) {
  if (!preview.changed) {
    notice(t(preview.partial ? "refreshNothingNew" : "refreshUpToDate", { name: preview.playlist.name }));
    return;
  }
  notice("");
  const details = [t("refreshCounts", { added: preview.added, removed: preview.removed })];
  if (preview.reordered) details.push(t("refreshReordered"));
  if (preview.partial) details.push(Number.isInteger(preview.total) ? t("importReadOf", { read: preview.read, total: preview.total })
    : t("entries", { count: preview.read }));
  const onlyDetails = !preview.added && !preview.removed && !preview.reordered;
  details.push(t(onlyDetails ? "refreshDetails" : preview.partial ? "refreshPartial" : "refreshFull"));
  const confirmed = await confirm?.({ message: t("refreshQuestion", { name: preview.playlist.name }),
    detail: details.join("\n"), confirm: t("refreshFromLink"), cancel: t("cancel") });
  if (confirmed) send({ type: "library-refresh", token: preview.token });
}

/** The collection of the listener's own music files (src/integrations/local-music). Its name is Moondog's until they give it another. */
const LOCAL_MUSIC = "library:local";
export const localName = (playlist, t) => (playlist?.id === LOCAL_MUSIC && (playlist.unnamed || playlist.name === "Local music")
  ? { ...playlist, unnamed: true, name: t("localMusic") } : playlist);
// Room for a title inside another heading.
const shortTitle = (title) => { const letters = [...title]; return letters.length > 48 ? `${letters.slice(0, 47).join("").trimEnd()}…` : title; };
/** What a collection is called where its name stands alone. */
export const collectionName = (playlist, t) => (playlist.saved ? t("saved") : playlist.collection === "made" ? t("madeByMoondog")
  : playlist.collection === "similar" ? t("similarTo", { name: shortTitle(playlist.name) }) : playlist.name);
/** Asks for a folder of the listener's own music and adds it; answers whether one was chosen. */
export async function chooseMusicFolder({ native = globalThis.window?.moondogApp, send, title }) {
  const path = await native?.chooseFolder?.({ title });
  if (path) send({ type: "music-folder-add", path });
  return Boolean(path);
}

/** A playlist file: the one at path, or one the listener chooses. */
export async function importPlaylistFile({ native = globalThis.window?.moondogApp, send, notice, t, path, folderId = null }) {
  const file = path ?? await native?.chooseFile?.({ title: t("importPlaylistFile"), filterName: t("playlistFiles"), playlists: true });
  if (!file) return;
  notice?.(t("readingPlaylist"));
  send({ type: "playlist-file-import", path: file, folderId });
}

/**
 * The menus the sidebar, the face and the open playlist share. Each place adds only what is its own: where a
 * name is typed (`rename`), and what making something new means there.
 */
export function libraryActions({ state, send, t, menu, open = () => {}, onExport = () => {}, onPoster = null, native = globalThis.window?.moondogApp }) {
  const library = () => state.library ?? { folders: [], playlists: [] };
  const folderOf = (id) => library().folders.find((folder) => folder.id === id) ?? null;
  const depthOf = (folderId) => { let depth = 0; for (let at = folderOf(folderId); at; at = folderOf(at.parentId)) depth += 1; return depth; };
  const inside = (folderId, ancestorId) => { for (let at = folderOf(folderId); at; at = folderOf(at.parentId)) if (at.id === ancestorId) return true; return false; };
  // What a folder holds, folders and playlists together in the order the listener gave them.
  const children = (parentId) => [
    ...library().folders.filter((folder) => folder.parentId === parentId).map((folder) => ({ kind: "folder", node: folder })),
    ...library().playlists.filter((playlist) => !playlist.saved && playlist.folderId === parentId).map((playlist) => ({ kind: "playlist", node: playlist })),
  ].sort((a, b) => a.node.position - b.node.position || a.node.name.localeCompare(b.node.name));
  // Folders may not go inside themselves, nor deeper than the library allows.
  const fits = (data, parentId) => {
    if (data?.kind !== "folder") return true;
    if (data.id === parentId || inside(parentId, data.id)) return false;
    const height = (id) => 1 + Math.max(0, ...library().folders.filter((folder) => folder.parentId === id).map((folder) => height(folder.id)));
    return (parentId ? depthOf(parentId) : 0) + height(data.id) <= MAX_DEPTH;
  };
  // Every folder, indented by depth, as places to move to; a folder never offers itself or what is inside it.
  function placesFor(moving) {
    const items = [];
    const walk = (parentId, depth) => {
      for (const { kind, node } of children(parentId)) {
        if (kind !== "folder") continue;
        if (moving.kind === "folder" && (node.id === moving.id || inside(node.id, moving.id))) continue;
        items.push({ id: `into:${node.id}`, label: `${" ".repeat(depth)}${node.name}`, enabled: node.id !== moving.parentId });
        walk(node.id, depth + 1);
      }
    };
    walk(null, 0);
    return [{ id: "into:", label: t()("topLevel"), enabled: moving.parentId !== null }, ...(items.length ? [{ type: "separator" }, ...items] : [])];
  }
  const play = (id, { shuffle = false, entryId = null, withAppleMusic = false } = {}) => send({ type: "library-play", playlistId: id,
    ...(state.shelf?.playlist?.id === id && state.shelf.playlist.catalogId ? { catalogId: state.shelf.playlist.catalogId } : {}),
    ...(shuffle ? { shuffle: true } : {}), ...(entryId ? { entryId } : {}), ...(withAppleMusic ? { withAppleMusic: true } : {}) });
  const canPlayMix = (playlist) => {
    if (!["spotify", "netease"].includes(state.playbackService)) return false;
    if (!Array.isArray(playlist.entries)) return playlist.made > 0 && playlist.count > playlist.made;
    return playlist.entries.some(entry => entry.kind === "song") && playlist.entries.some(entry => entry.kind === "made" && entry.audio_kept !== false);
  };
  /** Asks, then deletes; answers whether the playlist went. */
  async function deletePlaylist(playlist) {
    const local = playlist.id === LOCAL_MUSIC;
    const confirmed = await window.moondogApp?.confirm?.({ message: local ? t()("localMusicRemoveQuestion") : t()("deletePlaylistQuestion", { name: playlist.name }),
      detail: t()(local ? "musicFolderRemoveDetail" : "deletePlaylistDetail"), confirm: t()(local ? "musicFolderRemove" : "delete"), cancel: t()("cancel") });
    if (confirmed) send({ type: "library-playlist-delete", id: playlist.id });
    return Boolean(confirmed);
  }
  async function deleteFolder(folder) {
    const confirmed = await window.moondogApp?.confirm?.({ message: t()("deleteFolderQuestion", { name: folder.name }), detail: t()("libraryFolderDetail"),
      confirm: t()("delete"), cancel: t()("cancel") });
    if (confirmed) send({ type: "library-folder-delete", id: folder.id });
    return Boolean(confirmed);
  }
  const hasPoster = (playlist) => Boolean(onPoster && playlist.entries?.length);
  /**
   * A playlist's menu. `playlist` is one of the listener's own, Saved, or a gathered one (an album, an artist,
   * the made tracks), which only plays. `plays: false` leaves play out where a button beside the menu has it.
   * Answers what was chosen, after doing all but `rename`, which is the caller's.
   */
  async function playlistMenu(playlist, event, { plays = true, gathered = false, onDeleted = () => {} } = {}) {
    const own = !playlist.saved && !gathered;
    const groups = [
      [...(plays ? [{ id: "play", label: t()("play") }, { id: "shuffle", label: t()("shufflePlaylist") }] : []),
        ...(!gathered && canPlayMix(playlist) ? [{ id: "play-apple-mix", label: t()("playAppleMix") }] : [])],
      own ? [{ id: "rename", label: t()("renamePlaylist") },
        { id: "move", label: t()("moveTo"), submenu: placesFor({ kind: "playlist", id: playlist.id, parentId: playlist.folderId ?? null }) }] : [],
      own && (playlist.linked ?? Boolean(playlist.source?.url)) ? [{ id: "refresh-link", label: t()("refreshFromLink") }] : [],
      // A service that takes a playlist is offered once it is connected: the playlist stays here, the service gets a copy.
      !gathered ? [...(native?.exportPlaylistFiles ? [{ id: "export-files", label: t()("exportFiles") }] : []),
        ...(state.spotify === "ready" ? [{ id: "export", label: t()("exportToSpotify") }] : [])] : [],
      // A poster names its songs, so it is offered where they are at hand, on the playlist's own page.
      hasPoster(playlist) ? [{ id: "poster", label: t()("makePoster") }] : [],
      own ? [{ id: "delete", label: t()("deletePlaylist") }] : [],
    ].filter((group) => group.length);
    if (!groups.length) return null;
    const chosen = await menu(groups.flatMap((group, at) => (at ? [{ type: "separator" }, ...group] : group)), event);
    if (!chosen) return null;
    if (chosen === "play" || chosen === "shuffle") play(playlist.id, { shuffle: chosen === "shuffle" });
    if (chosen === "play-apple-mix") play(playlist.id, { withAppleMusic: true });
    if (chosen === "export") onExport(playlist);
    if (chosen === "poster") onPoster(playlist);
    if (chosen === "export-files") await native.exportPlaylistFiles(playlist.id);
    if (chosen === "refresh-link") send({ type: "library-refresh-preview", playlistId: playlist.id });
    if (chosen.startsWith("into:")) send({ type: "library-playlist-save", id: playlist.id, folderId: chosen.slice(5) || null });
    if (chosen === "delete" && await deletePlaylist(playlist)) onDeleted();
    return chosen;
  }
  /** Whether a playlist's menu would hold anything besides play. */
  const hasPlaylistMenu = (playlist, { gathered = false } = {}) => hasPoster(playlist) || !gathered && (!playlist.saved || Boolean(native?.exportPlaylistFiles) || state.spotify === "ready" || canPlayMix(playlist));
  /** A folder's menu; `rename` and the `new-…` items are the caller's, as each place makes and names its own way. */
  async function folderMenu(folder, event) {
    const deep = depthOf(folder.id) >= MAX_DEPTH;
    const chosen = await menu([
      { id: "new-playlist", label: t()("newPlaylist") },
      { id: "new-folder", label: t()("newFolder"), enabled: !deep },
      { id: "new-import", label: t()("importPlaylist") },
      { type: "separator" },
      { id: "rename", label: t()("renameFolder") },
      { id: "move", label: t()("moveTo"), submenu: placesFor({ kind: "folder", id: folder.id, parentId: folder.parentId }) },
      { type: "separator" },
      { id: "delete", label: t()("deleteFolder") },
    ], event);
    if (!chosen) return null;
    if (chosen.startsWith("into:")) send({ type: "library-folder-save", id: folder.id, parentId: chosen.slice(5) || null });
    if (chosen === "delete") await deleteFolder(folder);
    return chosen;
  }
  /** The menu for making something new; answers "playlist", "folder" or "import". */
  const newMenu = (event, { folders = true, parentId = null } = {}) => menu([{ id: "playlist", label: t()("newPlaylist") }, { id: "folder", label: t()("newFolder"), enabled: folders },
    { type: "separator" }, { id: "import", label: t()("importPlaylist") },
    ...(native?.chooseFolder ? [{ id: "import-file", label: `${t()("importPlaylistFile")}…` }, { id: "music-folder", label: `${t()("addMusicFolder")}…` }] : [])], event).then((chosen) => {
    // A file and a folder need no name typed, so they are done here for every place that offers the menu.
    if (chosen === "import-file") void importPlaylistFile({ native, send, t: t(), folderId: parentId });
    else if (chosen === "music-folder") void chooseMusicFolder({ native, send, title: t()("addMusicFolder") });
    else return chosen;
    return null;
  });
  /** What an empty library offers: a folder of the listener's own music, and a playlist from a link or a file. */
  function starts() {
    const offer = (label, act) => {
      const button = make("button", "button", label);
      button.type = "button";
      button.addEventListener("click", act);
      return button;
    };
    return native?.chooseFolder ? [offer(`${t()("addMusicFolder")}…`, () => void chooseMusicFolder({ native, send, title: t()("addMusicFolder") })),
      offer(`${t()("importPlaylistFile")}…`, () => void importPlaylistFile({ native, send, t: t() }))] : [];
  }
  // A row can append only to the player the listener sees. Music.app exposes no editable queue.
  function queuePlayer(entry, now) {
    if (!now || now.making || now.canQueue === false || state.onAir) return null;
    if (now.local) return (entry.kind === "made" ? entry.audio_kept : entry.on_device || state.playbackService === "apple_music") ? "moondog" : null;
    const service = now.service ?? "spotify";
    return entry.kind === "song" && service === state.playbackService && ["spotify", "netease"].includes(service) ? service : null;
  }
  async function entryMenu(entry, event, { from, now, ids = [entry.id], saved = false, removable = false, onRemove = () => {} }) {
    const where = entry.catalogOnly ? null : queuePlayer(entry, now);
    const chosen = await menu([
      ...(ids.length === 1 ? [{ id: "play", label: t()("playFromHere"), enabled: entry.kind === "song" || Boolean(entry.audio_kept) },
        { id: "queue", label: t()("addToUpNext"), enabled: Boolean(where) },
        ...(entry.on_device && entry.refs?.local_id && state.sound?.state === "ready" ? [{ id: "similar", label: t()("similarSongs") }] : []), { type: "separator" }] : []),
      ...(saved ? [] : [{ id: "keep", label: t()("saveToSaved") }]),
      { id: "add", label: t()("addToPlaylist"), submenu: addTargets(library().playlists, t(), from) },
      ...(removable ? [{ type: "separator" },
        { id: "remove", label: ids.length > 1 ? t()("removeEntries", { count: ids.length }) : saved ? t()("removeFromSaved") : t()("removeFromPlaylist") }] : []),
    ], event);
    if (!chosen) return null;
    if (chosen === "play") play(from, { entryId: entry.id });
    if (chosen === "similar") open(`similar:${entry.refs.local_id}`);
    if (chosen === "queue" && where) send({ type: "library-queue", playlistId: from, entryId: entry.id, where });
    if (chosen === "keep") send({ type: "library-entries-copy", fromPlaylistId: from, ids, playlistId: "saved" });
    if (chosen === "new") send({ type: "library-entries-copy", fromPlaylistId: from, ids, playlistName: t()("newPlaylist") });
    if (chosen.startsWith("to:")) send({ type: "library-entries-copy", fromPlaylistId: from, ids, playlistId: chosen.slice(3) });
    if (chosen === "remove") onRemove(ids);
    return chosen;
  }
  /** Keeps what a typed name asked for: a playlist, a folder, or a playlist link to read first. */
  function make_(kind, value, parentId) {
    if (!value) return;
    if (kind === "import") send({ type: "library-import-preview", link: value, folderId: parentId });
    else send(kind === "folder" ? { type: "library-folder-save", name: value, parentId } : { type: "library-playlist-save", name: value, folderId: parentId });
  }
  const newLabel = (kind) => ({ folder: t()("newFolder"), import: t()("pastePlaylistLink") }[kind] ?? t()("newPlaylist"));
  return { library, folderOf, depthOf, inside, children, fits, play, playlistMenu, hasPlaylistMenu, folderMenu, newMenu, starts, entryMenu, deletePlaylist, create: make_, newLabel };
}

/** An inline name: Enter or leaving keeps it, Esc or an empty name leaves things as they were. `done` gets the name or null. */
export function nameField(className, value, label, done) {
  const input = make("input", className);
  input.value = value ?? "";
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  input.spellcheck = false;
  let finished = false;
  const finish = (keep) => {
    if (finished) return;
    finished = true;
    done(keep ? input.value.trim() || null : null);
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); event.stopPropagation(); finish(true); }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(false); }
  });
  input.addEventListener("click", (event) => event.stopPropagation());
  input.addEventListener("blur", () => { if (input.isConnected) finish(true); });
  requestAnimationFrame(() => { input.focus(); input.select(); });
  return input;
}
