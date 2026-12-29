// The albums on an artist's page, above their songs: one row of sleeves, and the rest behind the heading. The keys move
// among them as on the album wall, and Down from the last row goes on to the songs.
import { albumSleeves } from "../../src/core/library-names.mjs";
import { albumTitle, coverUrl, drawCover, inParts, menuKey, reconcile } from "./library-parts.mjs";
import { icon, make, name } from "./ui.mjs";

const TILE = 128;
const GAP = 18;

export function createArtistAlbums({ scroller, state, t, actions, open, below }) {
  const section = make("section", "artist-albums");
  const heading = make("h2", "face-head");
  const toggle = make("button", "artist-albums-all");
  toggle.type = "button";
  const label = make("span"), count = make("span", "artist-albums-count");
  toggle.append(label, count, icon("chevron"));
  heading.append(toggle);
  const grid = make("div", "tiles");
  section.append(heading, grid);
  section.hidden = true;

  let artist = null;
  let source = null;
  let albums = [];
  // The artist whose albums all show, so coming back from one of them finds the page as it was.
  let opened = null;
  let columns = 0;
  let focused = 0;
  const tiles = new Map();
  const parts = inParts({ scroller, step: 60, draw });

  function tileFor(album) {
    const sign = JSON.stringify([album.name, album.count, coverUrl(album.cover), state.locale]);
    const kept = tiles.get(album.id);
    if (kept?.sign === sign) return kept.item;
    const place = () => albums.findIndex((each) => each.id === album.id);
    const item = make("div", "tile");
    item.dataset.key = album.id;
    const enter = make("button", "tile-open");
    enter.type = "button";
    const art = make("span", "tile-art");
    drawCover(art, coverUrl(album.cover), "record", { songs: album.count ?? null, name: album.id, album: albumTitle(album) });
    const words = make("span", "tile-words");
    words.append(make("strong", "", album.name), make("span", "", album.count === 1 ? t()("oneEntry") : t()("entries", { count: album.count })));
    enter.append(art, words);
    const play = make("button", "tile-play");
    play.type = "button";
    play.tabIndex = -1;
    play.append(icon("play"));
    name(play, t()("play"));
    play.addEventListener("click", () => actions.play(album.id));
    const menu = (event) => { event.preventDefault(); void actions.playlistMenu(album, event, { gathered: true }); };
    enter.addEventListener("click", () => open(album.id));
    enter.addEventListener("focus", () => { focused = place(); stops(); });
    enter.addEventListener("keydown", (event) => { if (menuKey(event)) menu(event); else walk(event, place()); });
    item.addEventListener("contextmenu", menu);
    item.append(enter, play);
    tiles.set(album.id, { item, sign });
    return item;
  }
  const buttons = () => [...grid.querySelectorAll(".tile-open")];
  // One Tab stop for all of them.
  function stops() { buttons().forEach((each, at) => { each.tabIndex = at === focused ? 0 : -1; }); }
  function walk(event, at) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const all = buttons();
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, ArrowUp: at - columns, ArrowDown: at + columns, Home: 0, End: all.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    if (to < 0) { if (event.key === "ArrowUp") (toggle.disabled ? all[at] : toggle).focus(); return; }
    if (to < all.length) all[to].focus();
    else if (event.key === "ArrowDown") {
      // A short last row takes the keys from anywhere above it.
      if (Math.floor(at / columns) < Math.floor((all.length - 1) / columns)) all.at(-1).focus(); else below();
    }
  }
  toggle.addEventListener("click", () => {
    opened = opened === artist ? null : artist;
    parts.reset();
    focused = 0;
    draw();
  });
  toggle.addEventListener("keydown", (event) => { if (event.key === "ArrowDown") { event.preventDefault(); buttons()[0]?.focus(); } });

  function draw() {
    // The page is as wide as its songs, however many columns fit.
    columns = Math.max(1, Math.floor((grid.clientWidth + GAP) / (TILE + GAP)));
    const all = opened === artist;
    const shown = all ? parts.part(albums) : albums.slice(0, columns);
    focused = Math.max(0, Math.min(focused, shown.length - 1));
    reconcile(grid, shown.map(tileFor));
    for (const id of tiles.keys()) if (!tiles.get(id).item.isConnected) tiles.delete(id);
    stops();
    parts.watch(all ? grid.lastChild : null, albums);
    label.textContent = t()("faceAlbums");
    count.textContent = albums.length.toLocaleString();
    toggle.disabled = !all && albums.length <= columns;
    toggle.setAttribute("aria-expanded", String(all));
  }
  let width = 0;
  new ResizeObserver(() => {
    if (section.hidden || !grid.clientWidth || width === grid.clientWidth) return;
    width = grid.clientWidth;
    draw();
  }).observe(section);

  return {
    section,
    /** Draws the albums of the artist open now, or nothing for any other page. */
    render(current) {
      const by = current?.collection === "artist" ? current.name.toLocaleLowerCase() : null;
      if (artist !== (by && current.id) || source !== state.collection?.albums) {
        if (artist !== (by && current.id)) { focused = 0; parts.reset(); }
        artist = by && current.id;
        source = state.collection?.albums;
        albums = by ? albumSleeves((source ?? []).filter((album) => album.artist?.toLocaleLowerCase() === by)) : [];
      }
      section.hidden = !albums.length;
      if (section.hidden) { parts.watch(null, albums); grid.replaceChildren(); tiles.clear(); } else draw();
      return !section.hidden;
    },
  };
}
