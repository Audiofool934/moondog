// A playlist from the library, open on the room's library face one level below its top (face.mjs): its sleeve,
// its name and what it holds, songs and Moondog's tracks in one list. Play starts it on the listener's service; a
// double-click or Enter plays from that entry. Entries drag to a new place in the list, or onto a playlist in the
// sidebar to copy them there. An album, an artist or Moondog's made tracks open the same way, read only: what
// they hold comes from the playlists. The composer stays below, so the listener can go on talking to Moondog.
import { albumFamily } from "../../src/core/library-names.mjs";
import { ENTRY_DRAG } from "./library.mjs";
import { coverUrl, drawCover, entryCover, libraryActions, reconcile, sameSong, songRow } from "./library-parts.mjs";
import { discButton } from "./disc.mjs";
import { primaryModifier } from "./platform.mjs";
import { icon, make, name } from "./ui.mjs";

// Where the opened view keeps its sleeve, from the room's own corner, as it was last measured, with the room's width
// then. A record pulled off the wall travels there (face.mjs). In a room of another width, or before any view was
// opened, the place is worked out from the sheet's own measures (library.css).
let measured = null;
export function artBox(wide, bar = 44) {
  if (measured && Math.abs(measured.wide - wide) < 0.5) return measured;
  const narrow = globalThis.matchMedia?.("(max-width: 720px)").matches === true; const pad = narrow ? 24 : 44;
  return { left: Math.max(pad, (wide - 920) / 2), top: bar + 50, side: narrow ? 120 : 168, wide };
}
// The record on its way from the wall: the playlist it opens, with the cover and the name it carries, the line under
// the name (who made it, how many songs), and whether it has a menu.
let coming = null;
/** Says which playlist is about to open from the wall, so its view opens with that sleeve and those words in place. */
export function land(record) { coming = record; }

export function createShelf({ root, state, send, t, menuPoint, onClose, open = () => {}, onExport = () => {} }) {
  const menu = (items, event) => window.moondogApp?.showMenu?.(items, event ? menuPoint(event) : undefined);
  const actions = libraryActions({ state, send, t, menu, onExport });
  const scroller = make("div", "shelf-scroll");
  const back = make("button", "tool shelf-back");
  back.type = "button";
  back.append(icon("chevron", "icon chevron back"));
  back.addEventListener("click", () => onClose());
  const head = make("header", "shelf-head");
  const art = make("div", "shelf-art");
  const meta = make("div", "shelf-meta");
  const title = make("h1", "shelf-name");
  // An album names who made it, and the name opens that artist.
  const by = make("button", "shelf-by");
  by.type = "button";
  const count = make("p", "shelf-count");
  const counted = make("span");
  const editions = make("button", "shelf-by shelf-editions");
  editions.type = "button";
  editions.hidden = true;
  editions.setAttribute("aria-haspopup", "menu");
  const editionLabel = make("span");
  editions.append(editionLabel, icon("chevron"));
  let releases = [];
  editions.addEventListener("click", async event => {
    const id = playlist()?.id;
    const choice = await menu(releases.map(record => ({ id: record.id, label: record.name, checked: record.id === id })), event);
    if (choice && choice !== id && playlist()?.id === id) open(choice);
  });
  count.append(by, counted, editions);
  const buttons = make("div", "shelf-actions");
  const play = make("button", "shelf-play");
  play.type = "button";
  // A record button (disc.mjs): its glints turn while this playlist plays.
  const playDisc = discButton(play, { size: 36, glyph: "play-disc", fill: true });
  let playingNow = null;
  const turnIfPlaying = () => {
    const current = playlist();
    playDisc.setTurning(Boolean(playingNow?.playing && current?.entries.some((entry) => sameSong(entry, playingNow))));
    for (const row of rows.values()) row.setPlaying(playingNow);
  };
  const shuffle = make("button", "tool");
  shuffle.type = "button";
  shuffle.append(icon("shuffle"));
  const more = make("button", "tool");
  more.type = "button";
  more.append(icon("more"));
  buttons.append(play, shuffle, more);
  meta.append(title, count, buttons);
  head.append(art, meta);
  const list = make("ol", "shelf-tracks");
  const empty = make("p", "shelf-empty");
  scroller.append(back, head, list, empty);
  root.append(scroller);

  const rows = new Map();
  const sources = new Map();
  const selected = new Set();
  let shownArt = undefined;
  let renaming = false;
  const playlist = () => state.shelf?.playlist ?? null;
  // An album, artist, the made tracks or a search: read from the playlists, so nothing in it is renamed, moved or removed.
  const gathered = () => Boolean(playlist()?.collection);
  const shownName = (value) => (value.saved ? t()("saved") : value.collection === "made" ? t()("madeByMoondog") : value.name);

  play.addEventListener("click", () => playlist() && actions.play(playlist().id));
  shuffle.addEventListener("click", () => playlist() && actions.play(playlist().id, { shuffle: true }));
  by.addEventListener("click", () => { const artist = artistOf(playlist()); if (artist) open(artist.id); });
  const artistOf = (current) => (current?.collection === "album" && current.artist
    ? (state.collection?.artists ?? []).find((each) => each.name.toLocaleLowerCase() === current.artist.toLocaleLowerCase()) ?? null : null);
  more.addEventListener("click", (event) => void playlistMenu(event));
  title.addEventListener("dblclick", () => { if (playlist() && !playlist().saved && !gathered()) rename(); });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !renaming && !event.defaultPrevented) { event.preventDefault(); onClose(); }
  });

  // Play and shuffle stand beside the menu, so it holds only the rest; a gathered playlist has no rest.
  async function playlistMenu(event) {
    const current = playlist();
    if (!current) return;
    const chosen = await actions.playlistMenu(current, event, { plays: false, gathered: gathered(), onDeleted: onClose });
    if (chosen === "rename") rename();
  }
  function rename() {
    const current = playlist();
    renaming = true;
    const input = make("input", "shelf-rename");
    input.value = current.name;
    input.spellcheck = false;
    input.setAttribute("aria-label", t()("renamePlaylist"));
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      renaming = false;
      const value = input.value.trim();
      input.replaceWith(title);
      if (keep && value && value !== current.name) { title.textContent = value; send({ type: "library-playlist-save", id: current.id, name: value }); }
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); finish(true); }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
    title.replaceWith(input);
    requestAnimationFrame(() => { input.focus(); input.select(); });
  }

  // The entries a menu, a drag or the delete key acts on: the selection when the row is in it, else the row.
  const chosenWith = (id) => (selected.has(id) && selected.size > 1 ? [...list.children].map((row) => row.dataset.id).filter((each) => selected.has(each)) : [id]);
  const entryMenu = (entry, event) => actions.entryMenu(entry, event,
    { from: playlist().id, now: playingNow, ids: chosenWith(entry.id), saved: Boolean(playlist().saved), removable: !gathered(), onRemove: remove });
  const remove = (ids) => {
    if (gathered()) return;
    for (const id of ids) selected.delete(id);
    send({ type: "library-entries-remove", playlistId: playlist().id, ids });
  };

  // Dragging an entry over another puts it before that one; dropping past the last puts it at the end.
  let dragging = null;
  function rowFor(entry, index) {
    let row = rows.get(entry.id);
    if (!row) {
      row = songRow({ t, onPlay: (each) => actions.play(playlist().id, { entryId: each.id }), onMenu: (each, event) => entryMenu(each, event) });
      const { item, button } = row;
      item.tabIndex = -1;
      const self = row;
      button.addEventListener("click", (event) => {
        if (primaryModifier(event)) { if (selected.has(self.entry.id)) selected.delete(self.entry.id); else selected.add(self.entry.id); }
        else if (event.shiftKey && selected.size) {
          const ids = [...list.children].map((each) => each.dataset.id);
          const from = ids.findIndex((id) => selected.has(id));
          const to = ids.indexOf(self.entry.id);
          for (const id of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(id);
        } else { selected.clear(); selected.add(self.entry.id); }
        paint();
      });
      button.addEventListener("keydown", (event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const next = event.key === "ArrowDown" ? item.nextElementSibling : item.previousElementSibling;
          next?.querySelector(".shelf-open")?.focus();
          if (next) { selected.clear(); selected.add(next.dataset.id); paint(); }
        }
        if ((event.key === "Backspace" && primaryModifier(event)) || event.key === "Delete") { event.preventDefault(); remove(chosenWith(self.entry.id)); }
      });
      item.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        if (!selected.has(self.entry.id)) { selected.clear(); selected.add(self.entry.id); paint(); }
        void entryMenu(self.entry, event);
      });
      item.draggable = true;
      item.addEventListener("dragstart", (event) => {
        const ids = chosenWith(self.entry.id);
        dragging = ids;
        event.dataTransfer.setData(ENTRY_DRAG, JSON.stringify({ playlistId: playlist().id, ids }));
        event.dataTransfer.effectAllowed = "copyMove";
      });
      item.addEventListener("dragend", () => { dragging = null; for (const each of list.children) each.classList.remove("drop-before"); });
      item.addEventListener("dragover", (event) => {
        if (!dragging || dragging.includes(self.entry.id) || gathered()) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        for (const each of list.children) each.classList.toggle("drop-before", each === item);
      });
      item.addEventListener("drop", (event) => {
        if (!dragging) return;
        event.preventDefault();
        item.classList.remove("drop-before");
        send({ type: "library-entries-move", playlistId: playlist().id, ids: dragging, beforeId: self.entry.id });
        dragging = null;
      });
      rows.set(entry.id, row);
    }
    row.update(entry, index);
    if (playlist().collection === "album") {
      const source = row.album;
      row.credit.hidden = entry.artist_credit === playlist().artist;
      const origins = (entry.playlist_ids ?? [entry.playlist_id]).map(id => sources.get(id)).filter(Boolean)
        .sort((a, b) => Number(Boolean(b.saved)) - Number(Boolean(a.saved)));
      const labels = origins.map(shownName).join(" · ");
      source.replaceChildren();
      if (origins.some(origin => origin.saved)) source.append(icon("saved-fill"));
      source.append(make("span", "", labels));
      if (labels) source.dataset.tip = labels;
      else delete source.dataset.tip;
    }
    return row.item;
  }
  // Dropping below the last entry moves the dragged ones to the end.
  list.addEventListener("dragover", (event) => { if (dragging && event.target === list && !gathered()) event.preventDefault(); });
  list.addEventListener("drop", (event) => {
    if (!dragging || event.target !== list || gathered()) return;
    event.preventDefault();
    send({ type: "library-entries-move", playlistId: playlist().id, ids: dragging, beforeId: null });
    dragging = null;
  });
  function paint() {
    for (const [id, row] of rows) row.item.classList.toggle("selected", selected.has(id));
  }

  function render() {
    const current = playlist();
    root.hidden = !state.shelf?.id || state.face !== "library" || Boolean(state.taste);
    name(back, t()("backToLibrary"));
    if (!current) {
      rows.clear();
      list.replaceChildren();
      turnIfPlaying();
      measure();
      return;
    }
    if (!renaming && title.textContent !== shownName(current)) title.textContent = shownName(current);
    const songs = current.entries.length;
    const made = current.entries.filter((entry) => entry.kind === "made").length;
    const artist = current.collection === "album" ? current.artist ?? "" : "";
    const family = artist && albumFamily(current);
    releases = family ? (state.collection?.albums ?? []).filter(record => albumFamily(record) === family) : [];
    editions.hidden = releases.length < 2;
    if (!editions.hidden) editionLabel.textContent = t()("albumEditions", { count: releases.length });
    if (current.collection === "album") title.dataset.tip = current.catalogTitle ?? current.name;
    else delete title.dataset.tip;
    if (by.textContent !== artist) by.textContent = artist;
    by.hidden = !artist;
    by.disabled = !artistOf(current);
    counted.textContent = [songs === 1 ? t()("oneEntry") : t()("entries", { count: songs }),
      made && current.collection !== "made" ? t()("madeCount", { count: made }) : ""].filter(Boolean).join(" · ");
    set(count, "hidden", !songs);
    play.disabled = !songs;
    shuffle.disabled = songs < 2;
    name(play, t()("play"));
    name(shuffle, t()("shufflePlaylist"));
    name(more, t()("playlistActions"));
    more.hidden = !actions.hasPlaylistMenu(current, { gathered: gathered() });
    // The sleeve is its own cover from where it was imported, or the first cover in it, as in the sidebar; a playlist
    // with none shows the blank record.
    art.classList.toggle("round", current.collection === "artist");
    art.classList.toggle("album-art", current.collection === "album");
    const first = current.source?.cover ?? current.entries.map(entryCover).find(Boolean) ?? coverUrl(state.library?.playlists?.find((each) => each.id === current.id)?.cover);
    if (first !== shownArt) {
      shownArt = first;
      art.classList.remove("landed");
      drawCover(art, first, current.saved ? "saved" : "record");
    }
    // Where the album name would repeat, show where the listener kept the song.
    sources.clear();
    if (current.collection === "album") {
      for (const origin of state.library?.playlists ?? []) sources.set(origin.id, origin);
    }
    list.classList.toggle("one-album", current.collection === "album");
    const items = current.entries.map(rowFor);
    const ids = new Set(current.entries.map((entry) => entry.id));
    for (const id of [...rows.keys()]) if (!ids.has(id)) { rows.delete(id); selected.delete(id); }
    reconcile(list, items);
    empty.textContent = songs ? "" : current.saved ? t()("savedEmpty") : t()("playlistEmpty");
    empty.hidden = Boolean(songs);
    paint();
    turnIfPlaying();
    measure();
  }
  const set = (node, key, value) => { if (node[key] !== value) node[key] = value; };
  // Where the sleeve stands with the list at its top, for a record that comes from the wall (artBox).
  function measure() {
    if (root.hidden) return;
    const box = art.getBoundingClientRect(); const room = root.getBoundingClientRect();
    if (box.width && room.width) measured = { left: box.left - room.left, top: box.top - room.top + scroller.scrollTop, side: box.width, wide: room.width };
  }

  return {
    render,
    reset() {
      editions.hidden = true;
      selected.clear(); shownArt = undefined; scroller.scrollTop = 0;
      // A record pulled off the wall is this view's sleeve: it is here, with its name and the line under it, before
      // the songs are read, so nothing moves when they arrive.
      const landed = coming?.id === state.shelf?.id ? coming : null;
      coming = null;
      if (!landed) return;
      title.textContent = landed.title;
      if (by.textContent !== landed.by) by.textContent = landed.by;
      set(by, "hidden", !landed.by); set(by, "disabled", true);
      counted.textContent = landed.counted;
      set(count, "hidden", !landed.by && !landed.counted); set(empty, "hidden", true);
      if (typeof landed.menu === "boolean") set(more, "hidden", !landed.menu);
      art.classList.remove("round", "album-art");
      art.classList.add("landed");
      shownArt = landed.cover;
      drawCover(art, landed.cover, "record", { now: true });
    },
    focus() { play.focus({ preventScroll: true }); },
    // The song playing now belongs to this playlist: its play button's glints turn. A paused song stills them.
    // The playlist can arrive after the player's news, so each draw of the playlist looks again.
    syncPlaying(now) { playingNow = now ?? null; turnIfPlaying(); },
  };
}
