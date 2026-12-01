// The room's library face: the listener's own music at the conversation's level. Its top level shows the
// playlists as the sidebar files them (Saved, folders, playlists, and what Moondog made), then the albums and
// artists the library holds. A click opens one in the room as a playlist (shelf.mjs), a folder steps in, and
// the search field finds playlists, albums, artists and songs at once. It works without typing: every tile
// opens, plays from its menu, and the arrow keys walk the grid.
import { coverUrl } from "./library.mjs";
import { icon, make, name } from "./ui.mjs";

const SEARCH_WAIT_MS = 140;

export function createFace({ root, state, send, t, menuPoint, open, onExport = () => {} }) {
  const menu = (items, event) => window.moondogApp?.showMenu?.(items, event ? menuPoint(event) : undefined);
  const scroller = make("div", "face-scroll");
  const top = make("div", "face-top");
  const search = make("input", "face-search");
  search.type = "search";
  search.spellcheck = false;
  top.append(icon("library", "icon face-search-mark"), search);
  const sections = make("div", "face-sections");
  const empty = make("p", "face-empty");
  scroller.append(top, sections, empty);
  root.append(scroller);

  // The folder the playlists show, null for the top level; and the query and what the core found for it.
  let folderId = null;
  let query = "";
  let found = { query: "", entries: [] };
  let searchTimer = 0;
  search.addEventListener("input", () => {
    query = search.value.replace(/\s+/gu, " ").trim();
    clearTimeout(searchTimer);
    if (!query) { found = { query: "", entries: [] }; render(); return; }
    render();
    searchTimer = setTimeout(() => send({ type: "library-search", query }), SEARCH_WAIT_MS);
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && search.value) { event.preventDefault(); event.stopPropagation(); search.value = ""; search.dispatchEvent(new Event("input")); }
    if (event.key === "ArrowDown") { event.preventDefault(); sections.querySelector(".tile, .shelf-open")?.focus(); }
  });

  const library = () => state.library ?? { folders: [], playlists: [] };
  const collection = () => state.collection ?? { songs: 0, albums: [], artists: [], made: { count: 0 } };
  const folded = (value) => String(value ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim();
  const matches = (...texts) => { const wanted = folded(query); return !wanted || texts.some((text) => folded(text).includes(wanted)); };

  // ── Tiles ────────────────────────────────────────────────────────────────────────────────
  // One sleeve with its name under it. Covers load lazily and fall back to the icon when they fail.
  function tile({ key, cover, glyph, round = false, title, sub, onOpen, onMenu }) {
    const button = make("button", `tile${round ? " round" : ""}`);
    button.type = "button";
    button.dataset.key = key;
    const art = make("span", "tile-art");
    if (cover) {
      const image = make("img");
      image.alt = "";
      image.loading = "lazy";
      image.src = cover;
      image.addEventListener("error", () => { art.replaceChildren(icon(glyph)); art.classList.add("blank-art"); });
      art.append(image);
    } else {
      art.append(icon(glyph));
      art.classList.add("blank-art");
    }
    const words = make("span", "tile-words");
    words.append(make("strong", "", title));
    if (sub) words.append(make("span", "", sub));
    button.append(art, words);
    button.addEventListener("click", onOpen);
    button.addEventListener("keydown", (event) => {
      if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) { event.preventDefault(); void onMenu?.(event); }
      walk(event, button);
    });
    if (onMenu) button.addEventListener("contextmenu", (event) => { event.preventDefault(); void onMenu(event); });
    return button;
  }
  // The arrow keys move through a grid by its columns, and from one section into the next.
  function walk(event, from) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    const all = [...sections.querySelectorAll(".tile, .shelf-open")];
    const at = all.indexOf(from);
    const box = from.getBoundingClientRect();
    let next = null;
    if (event.key === "ArrowRight") next = all[at + 1];
    if (event.key === "ArrowLeft") next = all[at - 1];
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const below = event.key === "ArrowDown";
      const centre = box.left + box.width / 2;
      const ahead = all.filter((node) => { const own = node.getBoundingClientRect(); return below ? own.top > box.top + 4 : own.top < box.top - 4; });
      const row = below ? Math.min(...ahead.map((node) => node.getBoundingClientRect().top)) : Math.max(...ahead.map((node) => node.getBoundingClientRect().top));
      next = ahead.filter((node) => Math.abs(node.getBoundingClientRect().top - row) < 4)
        .sort((a, b) => Math.abs(a.getBoundingClientRect().left + a.offsetWidth / 2 - centre) - Math.abs(b.getBoundingClientRect().left + b.offsetWidth / 2 - centre))[0];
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
    const list = make("div", className);
    list.append(...items);
    node.append(make("h2", "face-head", title), list);
    return node;
  };

  // Play, shuffle and the playlist's own actions from a tile's menu; the same play the shelf's button sends.
  async function collectionMenu(id, event, { playlist = null } = {}) {
    const items = [{ id: "play", label: t()("play") }, { id: "shuffle", label: t()("shufflePlaylist") }];
    if (playlist && state.spotify === "ready") items.push({ type: "separator" }, { id: "export", label: t()("exportToSpotify") });
    const chosen = await menu(items, event);
    if (chosen === "play" || chosen === "shuffle") send({ type: "library-play", playlistId: id, shuffle: chosen === "shuffle" });
    if (chosen === "export") onExport(playlist);
  }
  const songsLine = (count) => (count === 1 ? t()("oneEntry") : t()("entries", { count }));

  function playlistTiles() {
    const { folders, playlists } = library();
    const inFolder = (parentId) => [
      ...folders.filter((folder) => folder.parentId === parentId).map((folder) => ({ kind: "folder", node: folder })),
      ...playlists.filter((playlist) => !playlist.saved && playlist.folderId === parentId).map((playlist) => ({ kind: "playlist", node: playlist })),
    ].sort((a, b) => a.node.position - b.node.position || a.node.name.localeCompare(b.node.name));
    const playlistTile = (playlist) => tile({ key: `p:${playlist.id}`, cover: playlist.saved ? null : coverUrl(playlist.cover), glyph: playlist.saved ? "saved" : "playlist",
      title: playlist.saved ? t()("saved") : playlist.name, sub: songsLine(playlist.count), onOpen: () => open(playlist.id),
      onMenu: (event) => collectionMenu(playlist.id, event, { playlist }) });
    const folderTile = (folder) => tile({ key: `f:${folder.id}`, glyph: "folder", title: folder.name,
      onOpen: () => { folderId = folder.id; render(); scroller.scrollTop = 0; sections.querySelector(".tile")?.focus(); } });
    if (query) {
      // A search looks through every folder; folders themselves don't show.
      return playlists.filter((playlist) => matches(playlist.saved ? t()("saved") : playlist.name)).map(playlistTile);
    }
    const tiles = [];
    if (folderId === null) {
      const saved = playlists.find((playlist) => playlist.saved);
      if (saved) tiles.push(playlistTile(saved));
      const made = collection().made;
      if (made?.count) tiles.push(tile({ key: "made", cover: coverUrl(made.cover), glyph: "record", title: t()("madeByMoondog"), sub: songsLine(made.count),
        onOpen: () => open(made.id), onMenu: (event) => collectionMenu(made.id, event) }));
    }
    tiles.push(...inFolder(folderId).map(({ kind, node }) => (kind === "folder" ? folderTile(node) : playlistTile(node))));
    return tiles;
  }
  // Inside a folder, its name leads the playlists with a way back up.
  function playlistsHead() {
    const folder = library().folders.find((each) => each.id === folderId);
    if (!folder || query) return t()("facePlaylists");
    return folder.name;
  }
  function backUp() {
    const folder = library().folders.find((each) => each.id === folderId);
    folderId = folder?.parentId ?? null;
    render();
  }

  function songRows() {
    if (!query || found.query !== query) return [];
    return found.entries.map((entry, index) => {
      const item = make("li", "shelf-row");
      const button = make("button", "shelf-open");
      button.type = "button";
      const thumb = make("span", "sleeve");
      const cover = entry.kind === "made" ? `moondog-media://generated/${entry.made_id}/cover.svg` : entry.refs?.artwork_url;
      if (cover) { const image = make("img"); image.alt = ""; image.loading = "lazy"; image.src = cover; image.addEventListener("error", () => image.remove()); thumb.append(image); }
      const words = make("span", "shelf-words");
      words.append(make("strong", "", entry.title), make("span", "", entry.kind === "made" ? t()("madeByMoondog") : [entry.artist_credit, entry.album].filter(Boolean).join(" · ")));
      button.append(make("span", "shelf-index", String(index + 1)), thumb, words);
      const play = () => send({ type: "library-play", playlistId: `search:${found.query}`, entryId: entry.id });
      button.addEventListener("dblclick", play);
      button.addEventListener("keydown", (event) => {
        if (event.key === "Enter") { event.preventDefault(); play(); }
        if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) { event.preventDefault(); void songMenu(entry, event); }
        walk(event, button);
      });
      item.addEventListener("contextmenu", (event) => { event.preventDefault(); void songMenu(entry, event); });
      item.append(button);
      return item;
    });
  }
  async function songMenu(entry, event) {
    const others = library().playlists.filter((each) => !each.saved).sort((a, b) => a.name.localeCompare(b.name));
    const from = `search:${found.query}`;
    const chosen = await menu([
      { id: "play", label: t()("playFromHere"), enabled: entry.kind === "song" || entry.audio_kept },
      { type: "separator" },
      { id: "keep", label: t()("saveToSaved") },
      { id: "add", label: t()("addToPlaylist"), enabled: others.length > 0, submenu: others.map((each) => ({ id: `to:${each.id}`, label: each.name })) },
    ], event);
    if (chosen === "play") send({ type: "library-play", playlistId: from, entryId: entry.id });
    if (chosen === "keep") send({ type: "library-entries-copy", fromPlaylistId: from, ids: [entry.id], playlistId: "saved" });
    if (chosen?.startsWith("to:")) send({ type: "library-entries-copy", fromPlaylistId: from, ids: [entry.id], playlistId: chosen.slice(3) });
  }

  function render() {
    root.hidden = state.face !== "library" || Boolean(state.shelf) || Boolean(state.taste);
    if (root.hidden) return;
    search.placeholder = t()("searchLibrary");
    search.setAttribute("aria-label", t()("searchLibrary"));
    // Keep the focused tile focused across a redraw, as the library changes under it.
    const focused = document.activeElement?.closest?.(".tile")?.dataset.key ?? null;
    if (folderId && !library().folders.some((each) => each.id === folderId)) folderId = null;
    const { albums, artists } = collection();
    const playlists = section(playlistsHead(), playlistTiles());
    if (playlists && folderId && !query) {
      const head = playlists.querySelector(".face-head");
      const back = make("button", "tool face-back");
      back.type = "button";
      back.append(icon("chevron", "icon chevron back"));
      name(back, t()("facePlaylists"));
      back.addEventListener("click", backUp);
      head.prepend(back);
    }
    const albumTiles = albums.filter((album) => matches(album.name, album.artist)).map((album) => tile({ key: album.id, cover: coverUrl(album.cover), glyph: "record",
      title: album.name, sub: album.artist, onOpen: () => open(album.id), onMenu: (event) => collectionMenu(album.id, event) }));
    const artistTiles = artists.filter((artist) => matches(artist.name)).map((artist) => tile({ key: artist.id, cover: coverUrl(artist.cover), glyph: "record", round: true,
      title: artist.name, sub: songsLine(artist.count), onOpen: () => open(artist.id), onMenu: (event) => collectionMenu(artist.id, event) }));
    const songs = songRows();
    const shown = [
      query ? section(t()("faceSongs"), songs, "shelf-tracks face-songs") : null,
      playlists ?? (folderId && !query ? section(playlistsHead(), [make("p", "face-note", t()("playlistEmpty"))]) : null),
      section(t()("faceAlbums"), albumTiles),
      section(t()("faceArtists"), artistTiles),
    ].filter(Boolean);
    sections.replaceChildren(...shown);
    const nothing = !shown.length || (query && found.query === query && !songs.length && !albumTiles.length && !artistTiles.length && !(playlists?.querySelector(".tile")));
    empty.textContent = query ? t()("searchNothing", { query }) : t()("faceEmpty");
    empty.hidden = !nothing;
    if (focused) sections.querySelector(`.tile[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  return {
    render,
    found(data) { if (data.query === query) { found = { query: data.query, entries: data.entries ?? [] }; render(); } },
    focus() { (sections.querySelector(".tile") ?? search).focus({ preventScroll: true }); },
    focusSearch() { search.focus(); search.select(); },
    get searching() { return document.activeElement === search; },
  };
}
