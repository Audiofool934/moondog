// Library opens on albums. The same two buttons stay at the start of both toolbars.
import { primaryModifier } from "./platform.mjs";
import { matchLibraryNames } from "../../src/core/library-names.mjs";
import { coverUrl, drawCover, libraryActions, menuKey, nameField, playingFinder, reconcile, songRow } from "./library-parts.mjs";
import { icon, make, name } from "./ui.mjs";
import { albumBrowser } from "./albums.mjs";
const SEARCH_WAIT_MS = 140;
// A search can name thousands of artists. This many are drawn at first, and as many again each time the end comes near.
const ARTISTS_AT_A_TIME = 60;

export function createFace({ root, state, send, t, store, menuPoint, open, onPick, onSelection, notice, onLocationChange = () => {}, onRelease, onExport = () => {}, onReadLink = () => {} }) {
  const menu = (items, event) => window.moondogApp?.showMenu?.(items, event ? menuPoint(event) : undefined);
  const actions = libraryActions({ state, send, t, menu, onExport });
  const { library, children } = actions;
  const browser = albumBrowser({ state, t, store, open, actions, onRelease, onPick, onSelection, onLocationChange, notice,
    onNew: newMenu, onSearch: searchLibrary });
  const navigation = make("div", "library-switch");
  navigation.setAttribute("role", "group");
  const albumsTab = make("button", "tool library-albums");
  const playlistsTab = make("button", "tool album-playlists");
  albumsTab.type = playlistsTab.type = "button";
  const albumLabel = make("span");
  const playlistLabel = make("span");
  albumsTab.append(icon("record"), albumLabel, browser.total);
  playlistsTab.append(icon("playlist"), playlistLabel);
  navigation.append(albumsTab, playlistsTab);
  albumsTab.addEventListener("click", () => switchTo(false));
  playlistsTab.addEventListener("click", () => switchTo(true));
  navigation.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      switchTo(event.key === "ArrowRight");
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filing) first().focus(); else browser.focus();
    }
  });
  const playlists = make("section", "playlist-browser");
  const bar = make("div", "album-bar");
  const back = make("button", "tool album-exit");
  back.type = "button";
  back.append(icon("chevron"));
  back.addEventListener("click", () => stepInto(actions.folderOf(folderId)?.parentId ?? null));
  const heading = make("strong");
  const add = make("button", "tool face-add");
  add.type = "button";
  add.append(icon("plus"));
  add.addEventListener("click", newMenu);
  bar.append(back, heading, add);
  const scroller = make("div", "face-scroll");
  const sections = make("div", "face-sections");
  scroller.append(sections);
  playlists.append(bar, scroller);
  playlists.hidden = true;
  root.append(browser.stage, playlists);

  // The folder the playlists show, null for the top level; the query and what the core found for it; and a name
  // being typed: { kind, parentId } for something new, { key } for the tile being renamed.
  let folderId = null;
  let query = "";
  let found = { query: "", entries: [] };
  let searchTimer = 0;
  let artistsShown = ARTISTS_AT_A_TIME;
  let draft = null;
  let field = null;
  let filing = false;
  const collection = () => state.collection ?? { songs: 0, albums: [], artists: [], made: { count: 0 } };
  const songsLine = (count) => (count === 1 ? t()("oneEntry") : t()("entries", { count }));
  const first = () => sections.querySelector("button.tile-open, .tile-rename") ?? add;

  function searchLibrary(value) {
    const next = value.replace(/\s+/gu, " ").trim();
    if (query !== next) {
      clearTimeout(searchTimer);
      query = next;
      found = { query: "", entries: [] };
      artistsShown = ARTISTS_AT_A_TIME;
      // Filter albums immediately. Wait for a pause before building the other results.
      searchTimer = query ? setTimeout(() => {
        searchTimer = 0;
        send({ type: "library-search", query });
        renderMatches();
      }, SEARCH_WAIT_MS) : 0;
    }
    renderMatches();
  }
  const artistsEnd = new IntersectionObserver((seen) => {
    if (!seen.some((each) => each.isIntersecting)) return;
    artistsShown += ARTISTS_AT_A_TIME;
    artistSection(matchLibraryNames(query));
  }, { root: browser.pane, rootMargin: "0px 0px 800px" });
  function artistSection(matches) {
    const all = collection().artists.filter((artist) => matches(artist.name));
    const node = section("faceArtists", all.slice(0, artistsShown)
      .map((artist) => gatheredTile({ key: artist.id, cover: coverUrl(artist.cover), glyph: "record", round: true, title: artist.name, sub: songsLine(artist.count) })));
    artistsEnd.disconnect();
    if (all.length > artistsShown) artistsEnd.observe(node.lastChild.lastChild);
    return node;
  }
  function renderMatches() {
    artistsEnd.disconnect();
    if (!query || searchTimer) {
      browser.showMatches([], Boolean(query));
      resultSections.clear();
      rows.clear();
      pruneTiles();
      return;
    }
    const matches = matchLibraryNames(query);
    browser.showMatches([
      section("faceSongs", songRows(), "shelf-tracks face-songs"),
      section("facePlaylists", playlistTiles(matches)),
      artistSection(matches),
    ].filter(Boolean), found.query !== query);
    pruneTiles();
  }

  async function newMenu(event) {
    const parent = filing ? folderId : null;
    const chosen = await actions.newMenu(event, { folders: actions.depthOf(parent) < 4, parentId: parent });
    if (chosen) startNew(chosen, parent);
  }
  function switchTo(toPlaylists) {
    const tab = toPlaylists ? playlistsTab : albumsTab;
    if (filing === toPlaylists) { tab.focus({ preventScroll: true }); return; }
    if (state.pointed) onRelease();
    filing = toPlaylists;
    draft = field = null;
    render();
    onLocationChange();
    tab.focus({ preventScroll: true });
  }
  function startNew(kind, parentId) {
    stepInto(parentId, { kind, parentId });
  }
  function stepInto(id, editing = null) {
    if (state.pointed) onRelease();
    folderId = id;
    filing = true;
    draft = editing;
    field = null;
    render();
    onLocationChange();
    scroller.scrollTop = 0;
    if (!editing) first().focus({ preventScroll: true });
  }
  function showAlbums() {
    switchTo(false);
    browser.focus();
  }
  playlists.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented && !draft) {
      event.preventDefault();
      if (folderId) back.click(); else showAlbums();
    }
  });

  // ── Tiles ────────────────────────────────────────────────────────────────────────────────
  // One sleeve with its name under it, kept between redraws while what it shows stays the same, so covers
  // don't blink as the library changes around them.
  const tiles = new Map();
  function tile(props) {
    // A playlist can appear both in its folder and in search results.
    const kept_key = props.form ? `${props.form}:${props.key}` : props.key;
    const sign = JSON.stringify([props.cover, props.covers, props.glyph, props.round, props.title, props.sub, props.plays, props.sign, props.form, t()("play")]);
    const kept = tiles.get(kept_key);
    if (kept?.sign === sign) { kept.props = props; return kept.node; }
    const node = make("div", `tile${props.round ? " round" : ""}${props.form ? ` ${props.form}` : ""}`);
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
    } else drawCover(art, props.cover, props.glyph, { songs: props.songs ?? null, name: props.key });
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
    tiles.set(kept_key, entry);
    return node;
  }
  // A name typed on a tile, in its title's place: a new playlist, folder or link, or a new name for one.
  function typingTile({ key, glyph, value, label, done }) {
    const node = make("div", "tile typing");
    node.dataset.key = key;
    const art = make("span", "tile-art");
    drawCover(art, null, glyph, { songs: glyph === "playlist" ? 0 : null });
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
    const area = filing ? sections : browser.results;
    const all = [...area.querySelectorAll("button.tile-open, .shelf-open")];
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
      if (!next && !below) { event.preventDefault(); if (filing) (back.hidden ? playlistsTab : back).focus(); else browser.search.focus(); return; }
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
    next.scrollIntoView({ block: "nearest" });
  }
  // Keep the focused result in place when the song search arrives after local matches.
  const resultSections = new Map();
  function section(key, items, className = "tiles") {
    if (!items.length) { resultSections.delete(key); return null; }
    let node = resultSections.get(key);
    if (!node) {
      node = make("section", "face-section");
      node.append(make("h2", "face-head"), make(key === "faceSongs" ? "ol" : "div", className));
      resultSections.set(key, node);
    }
    node.firstChild.textContent = t()(key);
    reconcile(node.lastChild, items);
    return node;
  }

  // The covers a folder's sleeve shows: its playlists' own, and those of the folders inside it, in their order.
  function folderCovers(id, into = []) {
    for (const { kind, node } of children(id)) {
      if (into.length >= 4) break;
      if (kind === "folder") folderCovers(node.id, into);
      else { const url = coverUrl(node.cover); if (url && !into.includes(url)) into.push(url); }
    }
    return into;
  }
  const rename = (key) => {
    const parent = key.startsWith("p:") ? library().playlists.find(item => item.id === key.slice(2))?.folderId
      : actions.folderOf(key.slice(2))?.parentId;
    stepInto(parent ?? null, { key });
  };
  async function playlistOptions(playlist, event) {
    if (await actions.playlistMenu(playlist, event, { plays: playlist.count > 0 }) === "rename") rename(`p:${playlist.id}`);
  }
  async function folderOptions(folder, event) {
    const chosen = await actions.folderMenu(folder, event);
    if (chosen?.startsWith("new-")) startNew(chosen.slice(4), folder.id);
    if (chosen === "rename") rename(`f:${folder.id}`);
  }
  function playlistTile(playlist, form) {
    const key = `p:${playlist.id}`;
    if (draft?.key === key) {
      return typingTile({ key, glyph: "playlist", value: playlist.name, label: t()("renamePlaylist"),
        done: (value) => { if (value && value !== playlist.name) send({ type: "library-playlist-save", id: playlist.id, name: value }); } });
    }
    return tile({ key, form, cover: playlist.saved ? null : coverUrl(playlist.cover), glyph: playlist.saved ? "saved" : "playlist",
      title: playlist.saved ? t()("saved") : playlist.name, sub: songsLine(playlist.count), songs: playlist.count, plays: playlist.count > 0, sign: [playlist.folderId, state.spotify],
      onOpen: () => open(playlist.id), onPlay: () => actions.play(playlist.id),
      onDelete: playlist.saved ? null : () => void actions.deletePlaylist(playlist),
      onMenu: (event) => playlistOptions(playlist, event) });
  }
  function folderTile(folder, form) {
    const key = `f:${folder.id}`;
    if (draft?.key === key) {
      return typingTile({ key, glyph: "folder", value: folder.name, label: t()("renameFolder"),
        done: (value) => { if (value && value !== folder.name) send({ type: "library-folder-save", id: folder.id, name: value }); } });
    }
    const covers = folderCovers(folder.id);
    return tile({ key, form, covers, glyph: "folder", title: folder.name, sign: [folder.parentId],
      onOpen: () => stepInto(folder.id),
      onMenu: (event) => folderOptions(folder, event) });
  }
  // An album, an artist or the made tracks: read from the playlists, so its menu only plays.
  const gatheredTile = (props) => tile({ plays: true, onOpen: () => open(props.key), onPlay: () => actions.play(props.key),
    onMenu: (event) => actions.playlistMenu({ id: props.key }, event, { gathered: true }), ...props });

  function playlistTiles(matches) {
    const { playlists } = library();
    // A search looks through every folder; folders themselves don't show.
    if (matches) return playlists.filter(playlist => matches(playlist.saved ? t()("saved") : playlist.name)).map(playlist => playlistTile(playlist, "result"));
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
  // Songs a search found: the playlist view's rows, playing from the search's own results.
  const rows = new Map();
  const from = () => `search:${found.query}`;
  function songRows() {
    if (!query || found.query !== query) return [];
    const wanted = new Set(found.entries.map((entry) => entry.id));
    for (const id of [...rows.keys()]) if (!wanted.has(id)) rows.delete(id);
    const items = found.entries.map((entry) => {
      let row = rows.get(entry.id);
      if (!row) {
        row = songRow({ t, onPlay: (each) => actions.play(from(), { entryId: each.id }), onMenu: (each, event) => actions.entryMenu(each, event, { from: from(), now: playingNow }) });
        const mine = row;
        row.button.addEventListener("keydown", (event) => walk(event, mine.button));
        row.item.addEventListener("contextmenu", (event) => { event.preventDefault(); void actions.entryMenu(mine.entry, event, { from: from(), now: playingNow }); });
        rows.set(entry.id, row);
      }
      row.update(entry, null);
      return row.item;
    });
    markPlaying();
    return items;
  }
  let playingNow = null;
  const findPlaying = playingFinder();
  function markPlaying() {
    const ids = findPlaying(found.entries, playingNow);
    for (const [id, row] of rows) row.setPlaying(ids.has(id), Boolean(playingNow?.playing));
  }

  function render() {
    root.hidden = state.face !== "library" || Boolean(state.shelf) || Boolean(state.taste);
    if (root.hidden) { browser.hide(); return; }
    if (state.pointed && filing) { filing = false; folderId = null; }
    root.classList.toggle("browsing", !filing);
    playlists.hidden = !filing;
    const toolbar = filing ? bar : browser.leading;
    if (navigation.parentNode !== toolbar) toolbar.prepend(navigation);
    navigation.setAttribute("aria-label", t()("library"));
    albumLabel.textContent = t()("faceAlbums");
    playlistLabel.textContent = t()("facePlaylists");
    name(albumsTab, albumLabel.textContent);
    name(playlistsTab, playlistLabel.textContent);
    albumsTab.setAttribute("aria-pressed", String(!filing));
    playlistsTab.setAttribute("aria-pressed", String(filing));
    if (!filing) {
      browser.update(collection().albums);
    } else {
      browser.hide();
      browser.count(collection().albums);
      if (field?.isConnected && document.activeElement === field) return;
      const folder = folderId && actions.folderOf(folderId);
      if (!folder) folderId = null;
      back.hidden = heading.hidden = !folder;
      heading.textContent = folder?.name ?? "";
      if (folder) name(back, actions.folderOf(folder.parentId)?.name ?? t()("facePlaylists"));
      name(add, t()("libraryNew"));
      const items = playlistTiles();
      if (items.length) {
        sections.className = "face-sections tiles";
        reconcile(sections, items);
      } else {
        sections.className = "face-sections";
        sections.replaceChildren(make("p", "face-note", t()("playlistEmpty")));
      }
    }
    if (filing) pruneTiles();
  }
  function pruneTiles() {
    for (const [key, entry] of tiles) if (!entry.node.isConnected) tiles.delete(key);
  }

  return {
    render,
    release() { render(); onLocationChange(); },
    tray: browser.tray,
    setPickWaiting: browser.setWaiting,
    resetSelection: browser.resetSelection,
    get browsing() { return !browser.stage.hidden; },
    get showingPicks() { return !browser.stage.hidden && browser.showingPicks; },
    get location() {
      if (!filing) return browser.location();
      const folder = folderId && actions.folderOf(folderId);
      return folder ? { ref: "folder:" + folder.id, label: folder.name } : { ref: "library", label: t()("library") };
    },
    showLocation(ref) {
      if (ref.startsWith("folder:")) { stepInto(ref.slice(7)); return; }
      if (!state.pointed && filing) showAlbums();
      if (ref.startsWith("albums:")) browser.restore(ref, collection().albums);
      else if (!state.pointed) browser.setQuery(ref.startsWith("search:") ? ref.slice(7) : "");
      onLocationChange();
    },
    startNew(kind) { startNew(kind, kind === "playlist" || !filing ? null : folderId); },
    found(data) {
      if (data.query !== query) return;
      found = { query, entries: data.entries ?? [] };
      renderMatches();
    },
    focus() { if (!filing) browser.focus(); else first().focus({ preventScroll: true }); },
    focusSearch() { if (filing) showAlbums(); browser.search.focus(); browser.search.select(); },
    syncPlaying(now) {
      playingNow = now ?? null;
      markPlaying();
    },
    setBusy(value) {
      for (const button of [add, browser.add]) button.classList.toggle("busy", Boolean(value));
    },
  };
}
