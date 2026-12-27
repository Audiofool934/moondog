// A playlist from the library, open on the room's library face one level below its top (face.mjs): its sleeve,
// its name and what it holds, songs and Moondog's tracks in one list. Play starts it on the listener's service; a
// double-click or Enter plays from that entry. Entries drag to a new place in the list, or onto a playlist in the
// sidebar to copy them there. An album, an artist or Moondog's made tracks open the same way, read only: what
// they hold comes from the playlists. The composer stays below, so the listener can go on talking to Moondog.
import { albumFamily } from "../../src/core/library-names.mjs";
import { ENTRY_DRAG } from "./library.mjs";
import { albumTitle, collectionName, coverUrl, drawCover, entryCover, libraryActions, playingFinder, reconcile, songRow } from "./library-parts.mjs";
import { createArtistAlbums } from "./artist-albums.mjs";
import { discButton } from "./disc.mjs";
import { createLongList } from "./long-list.mjs";
import { primaryModifier } from "./platform.mjs";
import { icon, make, name, set, songBands, travel } from "./ui.mjs";

export function createShelf({ root, state, send, t, menuPoint, onClose, open = () => {}, onExport = () => {}, onPoster = null }) {
  const menu = (items, event) => window.moondogApp?.showMenu?.(items, event ? menuPoint(event) : undefined);
  const actions = libraryActions({ state, send, t, menu, open, onExport, onPoster: onPoster && ((current) => onPoster({ title: shownName(current), line: [by.textContent, counted.textContent].filter(Boolean).join(" · "), entries: current.entries })) });
  const scroller = make("div", "shelf-scroll");
  const back = make("button", "tool shelf-back");
  back.type = "button";
  back.append(icon("chevron", "icon chevron back"));
  // An album opened from its artist's page goes back there; every other page goes back to the library.
  const leave = () => { const from = state.shelf?.from; if (from) open(from.id); else onClose(); };
  back.addEventListener("click", leave);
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
  // A record button (disc.mjs): its glints show while this playlist plays.
  const playDisc = discButton(play, { size: 36, glyph: "play-disc", fill: true });
  let playingNow = null;
  const findPlaying = playingFinder();
  const markPlaying = () => {
    const ids = findPlaying(playlist()?.entries ?? [], playingNow);
    for (const [id, row] of rows) row.setPlaying(ids.has(id), Boolean(playingNow?.playing));
    return ids;
  };
  const turnIfPlaying = () => playDisc.setTurning(markPlaying().size > 0 && Boolean(playingNow?.playing));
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
  const records = createArtistAlbums({ scroller, state, t, actions, below: () => firstRow()?.focus(), open: (id) => {
    const { id: artist, name: called } = playlist();
    open(id);
    if (state.shelf?.id === id) state.shelf.from = { id: artist, name: called };
  } });
  const songsHead = make("h2", "face-head shelf-songs");
  scroller.append(back, head, records.section, songsHead, list, empty);
  root.append(scroller);

  const rows = new Map();
  const sources = new Map();
  const selected = new Set();
  let shownArt = undefined;
  let pulled = null;
  let cameFrom = null;
  let renaming = false;
  // A playlist made from songs opens with its name ready to be typed over, once it is read.
  let toName = null;
  const playlist = () => state.shelf?.playlist ?? null;
  // An album, artist, the made tracks or a search: read from the playlists, so nothing in it is renamed, moved or removed.
  const gathered = () => Boolean(playlist()?.collection);
  const shownName = (value) => collectionName(value, t());

  play.addEventListener("click", () => playlist() && actions.play(playlist().id));
  shuffle.addEventListener("click", () => playlist() && actions.play(playlist().id, { shuffle: true }));
  by.addEventListener("click", () => { const artist = artistOf(playlist()); if (artist) open(artist.id); });
  const artistOf = (current) => (current?.collection === "album" && current.artist
    ? (state.collection?.artists ?? []).find((each) => each.name.toLocaleLowerCase() === current.artist.toLocaleLowerCase()) ?? null : null);
  more.addEventListener("click", (event) => void playlistMenu(event));
  title.addEventListener("dblclick", () => { if (playlist() && !playlist().saved && !gathered()) rename(); });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !renaming && !event.defaultPrevented) { event.preventDefault(); leave(); }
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
  const order = () => playlist().entries.map((entry) => entry.id);
  const chosenWith = (id) => (selected.has(id) && selected.size > 1 ? order().filter((each) => selected.has(each)) : [id]);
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
          const ids = order();
          const from = ids.findIndex((id) => selected.has(id));
          const to = ids.indexOf(self.entry.id);
          for (const id of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(id);
        } else { selected.clear(); selected.add(self.entry.id); }
        paint();
      });
      button.addEventListener("keydown", (event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          step(self.entry.id, event.key === "ArrowDown" ? 1 : -1);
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
      item.addEventListener("dragend", () => { dragging = null; long.look(); for (const each of list.children) each.classList.remove("drop-before"); });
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
  const long = createLongList({ scroller, list, redraw: () => drawRows(), held: () => Boolean(dragging) });
  let resting = null;
  function drawRows() {
    const { entries } = playlist();
    // The keyboard goes on from the row it was on, which can be scrolled out of the list.
    const focused = document.activeElement?.closest?.(".shelf-row");
    if (focused?.parentNode === list) resting = focused.dataset.id;
    const [from, to] = long.span(entries.length);
    const items = entries.slice(from, to).map((entry, index) => {
      const item = rowFor(entry, from + index);
      long.place(item, from + index);
      return item;
    });
    const ids = new Set(items.map((item) => item.dataset.id));
    for (const id of rows.keys()) if (!ids.has(id)) rows.delete(id);
    reconcile(list, items);
    if (focused && !focused.isConnected) list.focus({ preventScroll: true });
    paint();
    markPlaying();
  }
  // Up and Down go from a row to the next, which a long list may not have drawn.
  function step(id, by) {
    const { entries } = playlist();
    const next = entries.findIndex((entry) => entry.id === id) + by;
    if (!entries[next]) return;
    selected.clear();
    selected.add(entries[next].id);
    if (!rows.has(entries[next].id)) long.reveal(next);
    rows.get(entries[next].id)?.button.focus();
    paint();
  }
  list.tabIndex = -1;
  list.addEventListener("keydown", (event) => {
    if (event.target !== list || !resting || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    event.preventDefault();
    step(resting, event.key === "ArrowDown" ? 1 : -1);
  });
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

  const firstRow = () => list.querySelector(".shelf-open");

  function render() {
    const current = playlist();
    root.hidden = !state.shelf?.id || state.face !== "library" || Boolean(state.taste);
    // Until the playlist arrives, the page doesn't show the one it held before.
    root.classList.toggle("opening", !current);
    name(back, state.shelf?.from?.name ?? t()("backToLibrary"));
    songsHead.hidden = !records.render(root.hidden ? null : current);
    songsHead.textContent = t()("faceSongs");
    if (!current) {
      rows.clear();
      list.replaceChildren();
      long.span(0);
      turnIfPlaying();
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
    // An album, an artist or the made songs are no playlist.
    name(more, t()(current.collection ? "moreActions" : "playlistActions"));
    more.hidden = !actions.hasPlaylistMenu(current, { gathered: gathered() });
    // The sleeve is its own cover from where it was imported, or the first cover in it, as in the sidebar; a playlist
    // with none shows the blank record.
    art.classList.toggle("round", current.collection === "artist");
    art.classList.toggle("album-art", current.collection === "album");
    const first = current.source?.cover ?? current.entries.map(entryCover).find(Boolean) ?? coverUrl(state.library?.playlists?.find((each) => each.id === current.id)?.cover);
    // With no picture a playlist's sleeve shows a band for each song, so it is drawn again as songs come and go.
    if ((first ?? songs) !== shownArt) {
      shownArt = first ?? songs;
      drawCover(art, first, current.saved ? "saved" : current.collection ? "record" : "playlist", { songs, name: current.id, album: albumTitle(current) });
      pulled = null;
    }
    // Its record stands half out of the sleeve, a band for each song. An artist's round picture has none.
    const bands = (first || albumTitle(current)) && songs && current.collection !== "artist" ? Math.min(12, songs) : 0;
    if (bands !== pulled) {
      pulled = bands;
      const had = art.querySelector(".shelf-record");
      had?.remove();
      if (bands) {
        const record = make("span", `shelf-record${had ? " out" : ""}`);
        record.append(songBands(bands, current.id));
        art.prepend(record);
      }
    }
    // Where the album name would repeat, show where the listener kept the song.
    sources.clear();
    if (current.collection === "album") {
      for (const origin of state.library?.playlists ?? []) sources.set(origin.id, origin);
    }
    list.classList.toggle("one-album", current.collection === "album");
    if (selected.size) {
      const ids = new Set(order());
      for (const id of selected) if (!ids.has(id)) selected.delete(id);
    }
    drawRows();
    long.look();
    empty.textContent = songs ? "" : current.saved ? t()("savedEmpty") : current.collection === "similar" ? t()("similarNone") : t()("playlistEmpty");
    empty.hidden = Boolean(songs);
    turnIfPlaying();
    if (cameFrom && !root.hidden) {
      travel(art, cameFrom);
      cameFrom = null;
    }
    if (toName === current.id && !root.hidden) { toName = null; rename(); }
  }
  return {
    render,
    /** Where the sleeve stands now, for the page that shows it next. */
    get place() { return playlist() && !root.hidden ? art.getBoundingClientRect() : null; },
    reset(from = null) {
      cameFrom = from;
      editions.hidden = true;
      selected.clear(); shownArt = undefined; scroller.scrollTop = 0;
    },
    nameNew() { toName = state.shelf?.id ?? null; if (playlist()) render(); },
    focus() { play.focus({ preventScroll: true }); },
    // The song playing now belongs to this playlist: its play button shows its glints. A paused song puts them out.
    // The playlist can arrive after the player's news, so each draw of the playlist looks again.
    syncPlaying(now) { playingNow = now ?? null; turnIfPlaying(); },
  };
}
