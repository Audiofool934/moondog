// The room's library face: the listener's own music at the conversation's level. Its top level shows the
// playlists as the sidebar files them (Saved, what Moondog made, folders, playlists), then the albums and
// artists the library holds. A click opens one in the room as a playlist (shelf.mjs), a folder steps in and
// shows only what it holds, and the search field finds playlists, albums, artists and songs at once. It works
// without typing and without the sidebar: every sleeve opens, plays from its own button, is renamed, moved and
// deleted from its menu, the + makes a playlist or a folder or reads a link, and the arrow keys walk the grid.
import { primaryModifier } from "./platform.mjs";
import { matchLibraryNames } from "../../src/core/library-names.mjs";
import { coverUrl, drawCover, libraryActions, menuKey, nameField, reconcile, songRow } from "./library-parts.mjs";
import { icon, make, name } from "./ui.mjs";

const SEARCH_WAIT_MS = 140;

export function createFace({ root, state, send, t, menuPoint, open, onLocationChange = () => {}, onExport = () => {}, onReadLink = () => {} }) {
  const menu = (items, event) => window.moondogApp?.showMenu?.(items, event ? menuPoint(event) : undefined);
  const actions = libraryActions({ state, send, t, menu, onExport });
  const { library, children } = actions;
  const scroller = make("div", "face-scroll");
  const top = make("div", "face-top");
  const finder = make("label", "face-find");
  const search = make("input", "face-search");
  search.type = "search";
  search.maxLength = 200;
  search.spellcheck = false;
  finder.append(icon("search", "icon face-search-mark"), search);
  const add = make("button", "tool face-add");
  add.type = "button";
  add.append(icon("plus"));
  top.append(finder, add);
  const sections = make("div", "face-sections");
  const empty = make("p", "face-empty");
  scroller.append(top, sections, empty);
  root.append(scroller);

  // The folder the playlists show, null for the top level; the query and what the core found for it; and a name
  // being typed: { kind, parentId } for something new, { key } for the tile being renamed.
  let folderId = null;
  let query = "";
  let found = { query: "", entries: [] };
  let searchTimer = 0;
  let draft = null;
  let field = null;
  search.addEventListener("input", () => {
    query = search.value.replace(/\s+/gu, " ").trim();
    onLocationChange();
    clearTimeout(searchTimer);
    if (!query) { found = { query: "", entries: [] }; render(); return; }
    render();
    searchTimer = setTimeout(() => send({ type: "library-search", query }), SEARCH_WAIT_MS);
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && search.value) { event.preventDefault(); event.stopPropagation(); search.value = ""; search.dispatchEvent(new Event("input")); }
    if (event.key === "ArrowDown") { event.preventDefault(); first()?.focus(); }
  });
  add.addEventListener("click", async (event) => {
    const chosen = await actions.newMenu(event, { folders: actions.depthOf(folderId) < 4 });
    if (chosen) startNew(chosen, folderId);
  });
  // The face comes back where the listener left it, after a playlist or the conversation took its place.
  let scrolled = 0;
  let shown = false;
  scroller.addEventListener("scroll", () => { if (shown) scrolled = scroller.scrollTop; }, { passive: true });

  const collection = () => state.collection ?? { songs: 0, albums: [], artists: [], made: { count: 0 } };
  const first = () => sections.querySelector(".tile-open, .shelf-open");
  const songsLine = (count) => (count === 1 ? t()("oneEntry") : t()("entries", { count }));

  function startNew(kind, parentId) {
    if (query) { search.value = ""; query = ""; found = { query: "", entries: [] }; }
    folderId = parentId;
    onLocationChange();
    draft = { kind, parentId };
    field = null;
    render();
    scroller.scrollTop = 0;
  }
  function stepInto(id) {
    clearTimeout(searchTimer);
    query = search.value = "";
    found = { query: "", entries: [] };
    folderId = id;
    onLocationChange();
    draft = null;
    field = null;
    render();
    scroller.scrollTop = 0;
    first()?.focus({ preventScroll: true });
  }

  // ── Tiles ────────────────────────────────────────────────────────────────────────────────
  // One sleeve with its name under it, kept between redraws while what it shows stays the same, so covers
  // don't blink as the library changes around them.
  const tiles = new Map();
  function tile(props) {
    const sign = JSON.stringify([props.cover, props.covers, props.glyph, props.round, props.title, props.sub, props.plays, props.sign, t()("play")]);
    const kept = tiles.get(props.key);
    if (kept?.sign === sign) { kept.props = props; return kept.node; }
    const node = make("div", `tile${props.round ? " round" : ""}`);
    node.dataset.key = props.key;
    const entry = { node, sign, props };
    const button = make("button", "tile-open");
    button.type = "button";
    const art = make("span", "tile-art");
    if (props.covers?.length) {
      // A folder shows what it holds, as a stack of sleeves: four of its covers on the top one, or the first alone.
      node.classList.add("stack");
      if (props.covers.length >= 4) {
        art.classList.add("mosaic");
        for (const url of props.covers.slice(0, 4)) { const cell = make("span"); drawCover(cell, url); art.append(cell); }
      } else drawCover(art, props.covers[0], props.glyph);
    } else drawCover(art, props.cover, props.glyph);
    const words = make("span", "tile-words");
    const title = make("strong", "", props.title);
    words.append(title);
    if (props.sub) words.append(make("span", "", props.sub));
    button.append(art, words);
    button.addEventListener("click", () => entry.props.onOpen());
    button.addEventListener("keydown", (event) => {
      if (event.target !== button) return;
      if (menuKey(event)) { event.preventDefault(); void entry.props.onMenu?.(event); }
      if ((event.key === "Backspace" && primaryModifier(event)) || event.key === "Delete") { event.preventDefault(); entry.props.onDelete?.(); }
      walk(event, button);
    });
    node.addEventListener("contextmenu", (event) => { event.preventDefault(); void entry.props.onMenu?.(event); });
    node.append(button);
    if (props.plays) {
      const play = make("button", "tile-play");
      play.type = "button";
      play.tabIndex = -1;
      play.append(icon("play"));
      name(play, t()("play"));
      play.addEventListener("click", () => entry.props.onPlay());
      node.append(play);
    }
    entry.title = title;
    tiles.set(props.key, entry);
    return node;
  }
  // A name typed on a tile, in its title's place: a new playlist, folder or link, or a new name for one.
  function typingTile({ key, glyph, value, label, done }) {
    const node = make("div", "tile typing");
    node.dataset.key = key;
    const art = make("span", "tile-art");
    drawCover(art, null, glyph);
    field ??= nameField("tile-rename", value, label, (typed) => { draft = null; field = null; done(typed); render(); });
    const words = make("span", "tile-words");
    words.append(field);
    const holder = make("span", "tile-open");
    holder.append(art, words);
    node.append(holder);
    return node;
  }
  // The arrow keys move through a grid by its columns, and from one section into the next.
  function walk(event, from) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    const all = [...sections.querySelectorAll("button.tile-open, .shelf-open")];
    const at = all.indexOf(from);
    const box = from.getBoundingClientRect();
    let next = null;
    if (event.key === "ArrowRight") next = all[at + 1];
    if (event.key === "ArrowLeft") next = all[at - 1];
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const below = event.key === "ArrowDown";
      const centre = box.left + box.width / 2;
      const boxes = all.map((node) => ({ node, box: node.getBoundingClientRect() }));
      const ahead = boxes.filter((each) => (below ? each.box.top > box.top + 4 : each.box.top < box.top - 4));
      const row = below ? Math.min(...ahead.map((each) => each.box.top)) : Math.max(...ahead.map((each) => each.box.top));
      next = ahead.filter((each) => Math.abs(each.box.top - row) < 4)
        .sort((a, b) => Math.abs(a.box.left + a.box.width / 2 - centre) - Math.abs(b.box.left + b.box.width / 2 - centre))[0]?.node;
      if (!next && !below) { event.preventDefault(); search.focus(); return; }
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
    next.scrollIntoView({ block: "nearest" });
  }
  const section = (title, items, className = "tiles") => {
    if (!items.length) return null;
    const node = make("section", "face-section");
    const list = make(className.startsWith("shelf") ? "ol" : "div", className);
    reconcile(list, items);
    node.append(make("h2", "face-head", title), list);
    return node;
  };

  // The covers a folder's sleeve shows: its playlists' own, and those of the folders inside it, in their order.
  function folderCovers(id, into = []) {
    for (const { kind, node } of children(id)) {
      if (into.length >= 4) break;
      if (kind === "folder") folderCovers(node.id, into);
      else { const url = coverUrl(node.cover); if (url && !into.includes(url)) into.push(url); }
    }
    return into;
  }
  const rename = (key) => { draft = { key }; field = null; render(); };
  function playlistTile(playlist) {
    const key = `p:${playlist.id}`;
    if (draft?.key === key) {
      return typingTile({ key, glyph: "playlist", value: playlist.name, label: t()("renamePlaylist"),
        done: (value) => { if (value && value !== playlist.name) send({ type: "library-playlist-save", id: playlist.id, name: value }); } });
    }
    return tile({ key, cover: playlist.saved ? null : coverUrl(playlist.cover), glyph: playlist.saved ? "saved" : "playlist",
      title: playlist.saved ? t()("saved") : playlist.name, sub: songsLine(playlist.count), plays: playlist.count > 0, sign: [playlist.folderId, state.spotify],
      onOpen: () => open(playlist.id), onPlay: () => actions.play(playlist.id),
      onDelete: playlist.saved ? null : () => void actions.deletePlaylist(playlist),
      onMenu: async (event) => { if (await actions.playlistMenu(playlist, event) === "rename") rename(key); } });
  }
  function folderTile(folder) {
    const key = `f:${folder.id}`;
    if (draft?.key === key) {
      return typingTile({ key, glyph: "folder", value: folder.name, label: t()("renameFolder"),
        done: (value) => { if (value && value !== folder.name) send({ type: "library-folder-save", id: folder.id, name: value }); } });
    }
    const covers = folderCovers(folder.id);
    return tile({ key, covers, glyph: "folder", title: folder.name, sign: [folder.parentId],
      onOpen: () => stepInto(folder.id),
      onMenu: async (event) => {
        const chosen = await actions.folderMenu(folder, event);
        if (chosen?.startsWith("new-")) startNew(chosen.slice(4), folder.id);
        if (chosen === "rename") rename(key);
      } });
  }
  // An album, an artist or the made tracks: read from the playlists, so its menu only plays.
  const gatheredTile = (props) => tile({ plays: true, onOpen: () => open(props.key), onPlay: () => actions.play(props.key),
    onMenu: (event) => actions.playlistMenu({ id: props.key }, event, { gathered: true }), ...props });

  function playlistTiles(matches) {
    const { playlists } = library();
    // A search looks through every folder; folders themselves don't show.
    if (query) return playlists.filter((playlist) => matches(playlist.saved ? t()("saved") : playlist.name)).map(playlistTile);
    const items = [];
    if (folderId === null) {
      const saved = playlists.find((playlist) => playlist.saved);
      if (saved) items.push(playlistTile(saved));
      const made = collection().made;
      if (made?.count) items.push(gatheredTile({ key: made.id, cover: coverUrl(made.cover), glyph: "record", title: t()("madeByMoondog"), sub: songsLine(made.count) }));
    }
    // Something new is named where it will stand first, ahead of the listener's own folders and playlists.
    if (draft?.kind && draft.parentId === folderId) {
      items.push(typingTile({ key: "new", glyph: draft.kind === "folder" ? "folder" : "playlist", value: "", label: actions.newLabel(draft.kind),
        done: ((kind, parentId) => (value) => {
          // A link is read first; the window asks before the playlist is kept (renderer.mjs, library-import-preview).
          if (value && kind === "import") onReadLink(value, parentId); else actions.create(kind, value, parentId);
        })(draft.kind, draft.parentId) }));
    }
    items.push(...children(folderId).map(({ kind, node }) => (kind === "folder" ? folderTile(node) : playlistTile(node))));
    return items;
  }
  // Inside a folder, its name leads with the way back up to where it sits.
  function folderHead(folder) {
    const head = make("h2", "face-head");
    const back = make("button", "tool face-back");
    back.type = "button";
    back.append(icon("chevron", "icon chevron back"));
    name(back, actions.folderOf(folder.parentId)?.name ?? t()("library"));
    back.addEventListener("click", () => stepInto(folder.parentId ?? null));
    head.append(back, make("span", "", folder.name));
    return head;
  }

  // Songs a search found: the playlist view's rows, playing from the search's own results.
  const rows = new Map();
  const from = () => `search:${found.query}`;
  function songRows() {
    if (!query || found.query !== query) return [];
    const wanted = new Set(found.entries.map((entry) => entry.id));
    for (const id of [...rows.keys()]) if (!wanted.has(id)) rows.delete(id);
    return found.entries.map((entry) => {
      let row = rows.get(entry.id);
      if (!row) {
        row = songRow({ t, onPlay: (each) => actions.play(from(), { entryId: each.id }), onMenu: (each, event) => actions.entryMenu(each, event, { from: from(), now: playingNow }) });
        const mine = row;
        row.button.addEventListener("keydown", (event) => walk(event, mine.button));
        row.item.addEventListener("contextmenu", (event) => { event.preventDefault(); void actions.entryMenu(mine.entry, event, { from: from(), now: playingNow }); });
        rows.set(entry.id, row);
      }
      row.update(entry, null);
      row.setPlaying(playingNow);
      return row.item;
    });
  }
  let playingNow = null;

  function render() {
    const hidden = state.face !== "library" || Boolean(state.shelf) || Boolean(state.taste);
    if (root.hidden !== hidden) root.hidden = hidden;
    if (hidden) { shown = false; return; }
    search.placeholder = t()("searchLibrary");
    search.setAttribute("aria-label", t()("searchLibrary"));
    name(add, t()("libraryNew"));
    // Updates wait while a name is being typed, so the field and its text stay.
    if (field?.isConnected && document.activeElement === field) return;
    // Keep the focused tile focused across a redraw, as the library changes under it.
    const focused = document.activeElement?.closest?.(".tile")?.dataset.key ?? null;
    const folder = folderId ? actions.folderOf(folderId) : null;
    if (folderId && !folder) folderId = null;
    const { albums, artists } = collection();
    const matches = matchLibraryNames(query);
    const wanted = [];
    if (folder && !query) {
      // A folder shows only what it holds.
      const node = make("section", "face-section");
      const held = playlistTiles(matches);
      const list = make("div", "tiles");
      reconcile(list, held);
      node.append(folderHead(folder), held.length ? list : make("p", "face-note", t()("playlistEmpty")));
      wanted.push(node);
    } else {
      const songs = songRows();
      wanted.push(
        query ? section(t()("faceSongs"), songs, "shelf-tracks face-songs") : null,
        section(t()("facePlaylists"), playlistTiles(matches)),
        section(t()("faceAlbums"), albums.filter((album) => matches(album.name, album.artist))
          .map((album) => gatheredTile({ key: album.id, cover: coverUrl(album.cover), glyph: "record", title: album.name, sub: album.artist }))),
        section(t()("faceArtists"), artists.filter((artist) => matches(artist.name))
          .map((artist) => gatheredTile({ key: artist.id, cover: coverUrl(artist.cover), glyph: "record", round: true, title: artist.name, sub: songsLine(artist.count) }))),
      );
    }
    const drawn = wanted.filter(Boolean);
    sections.replaceChildren(...drawn);
    for (const [key, entry] of tiles) if (!entry.node.isConnected) tiles.delete(key);
    // A search says it found nothing only once the core has answered for these words.
    const waiting = query && found.query !== query;
    empty.textContent = query ? t()("searchNothing", { query }) : t()("faceEmpty");
    empty.hidden = Boolean(drawn.length) || Boolean(waiting);
    if (focused) sections.querySelector(`.tile[data-key="${CSS.escape(focused)}"] button.tile-open`)?.focus({ preventScroll: true });
    if (!shown) { shown = true; scroller.scrollTop = scrolled; }
  }

  return {
    render,
    get location() {
      if (query) return { ref: `search:${query}`, label: `“${query}”` };
      const folder = folderId && actions.folderOf(folderId);
      return folder ? { ref: `folder:${folder.id}`, label: folder.name } : { ref: "library", label: t()("library") };
    },
    showLocation(ref) {
      stepInto(ref.startsWith("folder:") ? ref.slice(7) : null);
      if (ref.startsWith("search:")) { search.value = ref.slice(7); search.dispatchEvent(new Event("input")); }
    },
    // Something new, named on a tile at the top level or in the folder that shows.
    startNew(kind) { startNew(kind, kind === "playlist" ? null : folderId); },
    found(data) { if (data.query === query) { found = { query: data.query, entries: data.entries ?? [] }; render(); } },
    focus() { (sections.querySelector("button.tile-open") ?? search).focus({ preventScroll: true }); },
    focusSearch() { search.focus(); search.select(); },
    get searching() { return document.activeElement === search; },
    // The player's song among a search's results shows its bars, as in a playlist.
    syncPlaying(now) { playingNow = now ?? null; for (const row of rows.values()) row.setPlaying(playingNow); },
    setBusy(value) { add.classList.toggle("busy", Boolean(value)); },
  };
}
