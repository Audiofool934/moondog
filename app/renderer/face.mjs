// The room's library face: the listener's own music at the conversation's level. Its top level shows the
// playlists as the sidebar files them (Saved, what Moondog made, folders, playlists), then the albums and
// artists the library holds. A click opens one in the room as a playlist (shelf.mjs), a folder steps in and
// shows only what it holds, and the search field finds playlists, albums, artists and songs at once. It works
// without typing and without the sidebar: every sleeve opens, plays from its own button, is renamed, moved and
// deleted from its menu, the + makes a playlist or a folder or reads a link, and the arrow keys walk the grid.
import { primaryModifier } from "./platform.mjs";
import { matchLibraryNames } from "../../src/core/library-names.mjs";
import { DEFAULT_ROOM } from "../../src/core/listening-room.mjs";
import { artistRoom, placeMusicMap } from "../../src/core/music-map.mjs";
import { coverUrl, drawCover, libraryActions, menuKey, nameField, reconcile, songRow } from "./library-parts.mjs";
import { castUnder, GLSL_SCREEN, look, onLook, reduced, tile as screenTile } from "./halftone.mjs";
import { artBox, land } from "./shelf.mjs";
import { icon, make, name } from "./ui.mjs";
import { recordCounter } from "./counter.mjs";

const SEARCH_WAIT_MS = 140;

// The room's print (map() below). The scene is painted flat on a 2D canvas, with a margin round the glass; this
// program reads it as a texture and prints it: the colour at each place, held by the window's own 45 degree screen.
// Places are in CSS px on the glass. No name here may hold two underscores in a row.
const PRINT_UNIFORMS = ["room", "ratio", "view", "shift", "size", "pitch", "tile", "print", "dark", "shape", "time", "flat", "mute", "grain", "air", "scatter", "fade"];
const PRINT_VERTEX = "#version 300 es\nin vec2 at;void main(){gl_Position=vec4(at,0.,1.);}";
const PRINT_FRAGMENT = `#version 300 es
  precision highp float;
  // uRoom: the sheet in its own pixels, uRatio of them to a CSS px. uView: the room's corner on the glass, on a whole
  // pixel. uSize: the scene texture in pixels; uShift: what is added to a sheet pixel to find its scene pixel (the
  // margin, less how far the room was slid since the scene was painted).
  uniform vec2 uRoom; uniform float uRatio; uniform vec2 uView; uniform vec2 uShift; uniform vec2 uSize;
  // uPitch: the space between dots. uTile: the screen's tile, the measure of the loose squares. uPrint: 1 far away, 0
  // close up, where a cover is itself. uShape: the room's scale, wall length, height and floor point, in the units
  // the edge was tuned in.
  uniform float uPitch; uniform float uTile; uniform float uPrint; uniform float uDark; uniform vec4 uShape; uniform float uTime;
  // uFlat: the share of each tone held flat. uMute: how much colour goes to grey. uAir: the room's dim air, its
  // colour and strength. uScatter: the loose squares' alpha and reach. uFade: where the room goes at the top (from,
  // to) and at the bottom (from, to).
  uniform float uFlat; uniform float uMute; uniform float uGrain; uniform vec4 uAir; uniform vec2 uScatter; uniform vec4 uFade;
  uniform sampler2D uScene;
  out vec4 ink;
  const vec3 LIGHT = vec3(0.299, 0.587, 0.114);
  ${GLSL_SCREEN}
  float chance(vec2 seed) { return fract(sin(dot(seed, vec2(127.1, 311.7))) * 43758.5453); }
  float wave(float x) { float i = floor(x); float f = fract(x); f = f * f * (3. - 2. * f); return mix(chance(vec2(i, 1.)), chance(vec2(i + 1., 1.)), f); }
  vec4 sceneAt(vec2 place) { return texture(uScene, (place * uRatio + uShift) / uSize); }
  void main() {
    vec2 p = vec2(gl_FragCoord.x, uRoom.y - gl_FragCoord.y) / uRatio;
    // The screen starts at the room's corner, on a pixel's middle: it travels with the room and its dots stand on
    // whole pixels at rest.
    vec2 origin = uView + 0.5 / uRatio;
    // The room has no clean edge. Along the tops and the ends of the walls and the front of the floor it breaks
    // into small squares: they thin out inside the edge, and past it they drift away in lines of their own
    // length and fade, each carrying the colour of the edge it left. The lines move slowly, like falling code.
    // A square is one, two or three of the screen's tiles, counted from the screen's own start a quarter tile in,
    // so every square holds whole dots.
    float s = uShape.x; float L = uShape.y; float size = uTile * clamp(floor(s * 0.2 / uTile + 0.5), 1., 3.);
    vec2 corner = origin + uTile * 0.25;
    vec2 block = floor((p - corner) / size); vec2 mid = corner + (block + 0.5) * size;
    // Under the bar and above the composer the room goes in squares too: fewer of them are kept, and those are
    // fainter, the nearer the window's edge. These squares are never more than two tiles, so close up, where the
    // loose squares are larger, the room still ends in a fine edge.
    float fine = min(size, uTile * 2.);
    vec2 cell = floor((p - corner) / fine); float cellY = corner.y + (cell.y + 0.5) * fine;
    float through = smoothstep(uFade.x, uFade.y, cellY) * (1. - smoothstep(uFade.z, uFade.w, cellY));
    if (chance(cell + 71.) >= through) { ink = vec4(0.); return; }
    // The floor's front is not the square's corner: it runs from the wall ends to a soft point, as far out as
    // the room's things need.
    vec2 d = (mid - uView) / s; float wide = abs(d.x); float w = min(wide, L);
    // The front is no clean line: it wanders in and out along its way.
    float front = L * 0.5 + (uShape.w - L * 0.5) * (1. - pow(w / L, 1.6))
      + (wave(d.x * 0.22 + 7.) - 0.5) * 0.9 + (wave(d.x * 0.7 + 31.) - 0.5) * 0.6 + (wave(d.x * 2.1) - 0.5) * 0.3;
    // Toward the wall ends the floor itself stops, in a straight line. The front keeps inside it there, by its
    // own uneven measure, so that line never shows.
    front = min(front, L - w * 0.5 - 0.12 - 0.6 * wave(d.x * 0.9 + 53.) - 0.3 * wave(d.x * 2.7 + 11.));
    float out_ = (w * 0.5 - uShape.z) - d.y; int edge = 0;
    if (d.y - front > out_) { out_ = d.y - front; edge = 1; }
    if (wide - L > out_) { out_ = wide - L; edge = 2; }
    float line = edge == 2 ? block.y : block.x;
    float column = chance(vec2(line, 3. + float(edge) * 4.));
    float breath = 0.78 + 0.22 * sin(uTime * (0.2 + column * 0.35) + column * 40.);
    float reach = (edge == 0 ? 1.4 + 9. * column * column : edge == 1 ? 1.6 + 9. * column * column : 1. + 6. * column * column) * breath * uScatter.y;
    float bite = edge == 1 ? 0.2 + 0.65 * chance(vec2(line, 11.)) : 0.06 + 0.19 * column;
    float gone = floor(uTime * (0.5 + 1.5 * chance(vec2(line, 17.))));
    vec2 moving = edge == 2 ? vec2(block.x - sign(d.x) * gone, block.y) : vec2(block.x, block.y + (edge == 0 ? gone : -gone));
    float pick = chance(moving); float faint = through; bool loose = false; vec2 at = p;
    if (out_ > 0.) {
      float left = 1. - out_ / reach;
      if (left <= 0. || pick > pow(left, 1.4) * 0.94) { ink = vec4(0.); return; }
      // The colour comes from just inside the edge this square left.
      float inset = (0.15 + 0.7 * chance(moving + 5.)) * s;
      if (edge == 0) at = vec2(mid.x, uView.y + (w * 0.5 - uShape.z) * s + inset);
      else if (edge == 1) at = vec2(mid.x, uView.y + front * s - inset);
      else at = vec2(uView.x + sign(d.x) * (L * s - inset), mid.y);
      faint *= left * uScatter.x; loose = true;
    } else if (-out_ < bite && pick > 0.25 + 0.75 * (-out_ / bite)) { ink = vec4(0.); return; }
    vec4 raw = sceneAt(at);
    vec4 here = raw * faint;
    if (here.a < 0.004) { ink = vec4(0.); return; }
    // Newsprint is a texture: the colour is read at this very place, and a fine screen at 45 degrees only
    // decides how much ink the paper holds there.
    mat2 turn = mat2(0.7071, -0.7071, 0.7071, 0.7071);
    vec2 middle = (transpose(turn) * (floor(turn * ((p - origin) / uPitch)) + 0.5)) * uPitch + origin;
    // A square that left the room has nothing under it; it prints with its own colour.
    vec4 under = loose ? raw : sceneAt(middle);
    float light = smoothstep(0.03, 0.8, dot(under.rgb / max(under.a, 0.001), LIGHT));
    // No tone is too pale to print: the palest things hold an even fine screen, not a ragged one.
    float tone = max(uDark > 0.5 ? light : 1. - light, 0.1);
    float held = mix(1., htHeld(p - origin, uPitch, tone, uFlat), uPrint);
    float grain = fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453);
    vec3 colour = here.rgb * mix(vec3(1.), uAir.rgb, uAir.a);
    colour = mix(colour, vec3(dot(colour, LIGHT)), uMute) * (1. + (grain - 0.5) * uGrain * uPrint);
    ink = vec4(colour * held, here.a * held);
  }`;

export function createFace({ root, state, send, t, store, menuPoint, open, onLocationChange = () => {}, onRelease, firstRecord, onExport = () => {}, onReadLink = () => {} }) {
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
  const searchHint = () => {
    search.placeholder = root.classList.contains("mapped") && !search.matches(":focus") ? "" : t()("searchLibrary");
  };
  search.addEventListener("focus", searchHint);
  search.addEventListener("blur", searchHint);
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
    else if (event.key === "Escape" && roomShows() && place.release()) { event.preventDefault(); event.stopPropagation(); }
    if (event.key === "ArrowDown") { event.preventDefault(); (roomShows() && firstRecord() || first())?.focus({ preventScroll: true }); }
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
  // Whether the room is what the face shows now, and the first thing the keys reach under the search field.
  const roomShows = () => Boolean(place?.stage.isConnected) && root.classList.contains("mapped");
  const first = () => sections.querySelector("button.tile-open, .shelf-open") ?? (roomShows() ? place.stage : null);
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
    // One sleeve can stand twice: in a crate and in a grid, so each form keeps its own node.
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
    tiles.set(kept_key, entry);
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
      title: playlist.saved ? t()("saved") : playlist.name, sub: songsLine(playlist.count), plays: playlist.count > 0, sign: [playlist.folderId, state.spotify],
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

  const told = (value) => String(value ?? "").normalize("NFKC").toLocaleLowerCase().trim();
  // The collection runs along the left wall in music-map order. The right wall holds
  // the very same DOM used to browse the bins. The floor carries the host's design.
  // The room is built once for the face: one stage, one print, one observer and one ticker. update() hands it the
  // library as it is now, and sleep() stops its work while the face shows something else.
  function map() {
    const stage = make("div", "map");
    const sheet = document.createElement("canvas"); sheet.className = "map-cells";
    const canvas = document.createElement("canvas"); canvas.className = "map-cells";
    const tag = make("p", "map-tag"); tag.hidden = true;
    // The keys reach the room: it takes the focus, and a line nobody sees says which record the keys aim at.
    const said = make("p", "map-said"); said.id = "map-said"; said.setAttribute("aria-live", "polite");
    sheet.setAttribute("aria-hidden", "true"); canvas.setAttribute("aria-hidden", "true");
    stage.tabIndex = 0; stage.setAttribute("role", "application"); stage.setAttribute("aria-describedby", said.id);
    stage.append(sheet, canvas, tag, said);
    const pen = canvas.getContext("2d");
    const letters = new Intl.Segmenter();
    const slipText = (text, limit) => {
      if (pen.measureText(text).width + 16 <= limit) return text;
      let label = "";
      for (const { segment } of letters.segment(text)) {
        if (pen.measureText(label + segment + "…").width + 16 > limit) break;
        label += segment;
      }
      return label.trimEnd() + "…";
    };
    const scene = document.createElement("canvas"); const brush = scene.getContext("2d");
    const BASE = 1; const CROWN = 0.32; const NEAR = 320; const NOOK = 0.8; const PAD = { top: 120, bottom: 28 };
    // The scene is painted this far past the glass on every side, so a drag only slides it. It is painted again when
    // the slide passes SLIP, REST ms after a drag came to rest, and LINGER ms after a zoom did: a wheel's notches
    // come slower than a drag's moves, and the covers of a view are read only once it is the view that stays.
    const MARGIN = 128; const SLIP = 96; const REST = 80; const LINGER = 240;
    // A record pulled off the wall takes this long to reach the opened view's sleeve, and stands there until the
    // view has taken its place.
    const PULL = 320; const HELD = 400;
    // The print: how much of each dot's tone is held flat, the grain, and how many close covers are kept.
    const FLAT = 0.62; const GRAIN = 0.07; const KEPT = 64;
    let records = []; let room = null; let laid = ""; let view = null; let beforePicks = null;
    let pending = 0; let asleep = false; let aimed = null; let travel = null; let pull = null;
    // Whether the keys set the aim, and whether the tag must find its record again after the view moved.
    let keyed = false; let repin = false;
    // Where the search field and the + lie on the glass, measured again when the room changes its size.
    let kept = null;
    // What the scene canvas holds: the view it was painted at, and what it showed. Null until the first paint.
    let painted = null;
    // What must be painted again: the scene, and with it the room's still parts (floor, walls, things).
    const stale = { scene: true, still: true };
    let settle = false; let rest = 0; let frame = 0;
    // The look, read when it changes and not on every frame.
    let seen = null;
    const read = () => {
      const style = getComputedStyle(document.documentElement);
      return { ...look(), type: style.getPropertyValue("--sans").trim() || "-apple-system, sans-serif", bar: Number.parseFloat(style.getPropertyValue("--bar")) || 44 };
    };
    // The shelves on the left hold every record. The right wall carries the live ledge and bins.
    const lay = (groups) => {
      const rows = Math.max(3, Math.round(Math.sqrt(records.length / 1.85)));
      const cols = Math.max(7, Math.ceil(records.length / rows));
      const cells = [new Array(cols * rows).fill(null)];
      const sums = new Map(); let at = 0;
      const side = 0;
      for (let col = 0; col < cols; col += 1) for (let row = 0; row < rows; row += 1) {
        const record = records[at]; if (!record) continue; at += 1;
        cells[side][row * cols + col] = record; record.side = side; record.col = col; record.row = row;
        const key = record.point.group; const sum = sums.get(key) ?? { group: key, col: 0, n: 0 };
        sum.col += col + 0.5; sum.n += 1; sums.set(key, sum);
      }
      const titles = groups.flatMap((group) => {
        const members = sums.get(group.id);
        return group.name && members ? [{ group: group.id, text: group.name, col: members.col / members.n }] : [];
      });
      // The places that hold no record, wall by wall.
      const bare = cells.map((wall) => wall.flatMap((record, at) => (record ? [] : [[at % cols, Math.floor(at / cols)]])));
      return { rows, cols, cells, bare, titles, high: BASE + rows + CROWN };
    };
    const fit = (box) => Math.min(box.width / (room.cols * 2 + 2), (box.height - PAD.top - PAD.bottom) / (room.high + room.cols));
    // Frame the whole furnished part of the floor between the search field and the composer. Reserve a little
    // more headroom for the empty Library's note.
    const headroom = () => PAD.top + (empty.hidden ? 0 : 32);
    const opening = (box) => Math.min(box.width / (room.cols * 2 + 2), (box.height - headroom() - PAD.bottom) / (room.high + room.cols * NOOK));
    const home = (box) => {
      const tall = box.height - headroom() - PAD.bottom; const deep = room.high + room.cols * NOOK;
      view.s = opening(box);
      view.x = box.width / 2; view.y = headroom() + room.high * view.s + Math.max(0, tall - deep * view.s) / 2;
    };
    const hold = (box) => {
      view.s = Math.min(NEAR, Math.max(fit(box), view.s));
      const cx = (box.width / 2 - view.x) / view.s; const cy = (box.height / 2 - view.y) / view.s;
      view.x += (cx - Math.min(room.cols, Math.max(-room.cols, cx))) * view.s;
      view.y += (cy - Math.min(room.cols, Math.max(-room.high, cy))) * view.s;
    };
    // A place in the room, on the glass: X runs along the right wall, Y along the left, Z up.
    const P = (X, Y, Z = 0) => [view.x + (X - Y) * view.s, view.y + (X + Y) * view.s * 0.5 - Z * view.s];
    const corners = (record) => {
      const top = BASE + room.rows - record.row; const u = record.side ? record.col : room.cols - record.col - 1;
      return record.side ? [P(u, 0, top), P(u + 1, 0, top), P(u + 1, 0, top - 1), P(u, 0, top - 1)] : [P(0, u + 1, top), P(0, u, top), P(0, u, top - 1), P(0, u + 1, top - 1)];
    };

    // The press: one WebGL2 context and one program for the life of the face. Without WebGL, or when the program
    // does not build, the room is drawn flat on the 2D canvas, and the stage says which it is.
    const gl = (() => { try { return sheet.getContext("webgl2", { premultipliedAlpha: true, antialias: false }); } catch { return null; } })();
    const press = () => {
      if (!gl || gl.isContextLost()) return null;
      const shader = (kind, source) => { const made = gl.createShader(kind); gl.shaderSource(made, source); gl.compileShader(made); return made; };
      const vertex = shader(gl.VERTEX_SHADER, PRINT_VERTEX); const fragment = shader(gl.FRAGMENT_SHADER, PRINT_FRAGMENT);
      const program = gl.createProgram();
      gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.warn(`The room prints flat: ${(gl.getShaderInfoLog(fragment) || gl.getShaderInfoLog(vertex) || gl.getProgramInfoLog(program) || "the print program did not link").replace(/\0/gu, "").trim()}`);
        return null;
      }
      gl.useProgram(program);
      const tri = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, tri);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const at = gl.getAttribLocation(program, "at"); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
      const made = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, made);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      const u = Object.fromEntries(PRINT_UNIFORMS.map((each) => [each, gl.getUniformLocation(program, `u${each[0].toUpperCase()}${each.slice(1)}`)]));
      gl.uniform1i(gl.getUniformLocation(program, "uScene"), 0);
      return { u };
    };
    let print = null;
    const pressed = () => { try { print = press(); } catch { print = null; } stage.dataset.print = print ? "gl" : "flat"; };
    pressed();
    // A lost context prints flat until it is back; then the same context gets its program again.
    sheet.addEventListener("webglcontextlost", (event) => { event.preventDefault(); print = null; shownLast = null; stage.dataset.print = "flat"; stale.scene = true; apply(); });
    sheet.addEventListener("webglcontextrestored", () => { pressed(); stale.scene = true; apply(); });
    // One print of the sheet from the scene the texture holds. A pan and the drift set only these numbers.
    let shownLast = null;
    const show = (v) => {
      shownLast = v;
      const u = print.u;
      gl.viewport(0, 0, sheet.width, sheet.height);
      gl.disable(gl.SCISSOR_TEST); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(u.room, sheet.width, sheet.height); gl.uniform1f(u.ratio, v.ratio); gl.uniform2f(u.view, v.x, v.y);
      gl.uniform2f(u.shift, v.shift[0], v.shift[1]); gl.uniform2f(u.size, scene.width, scene.height);
      gl.uniform1f(u.pitch, v.pitch); gl.uniform1f(u.tile, v.tile); gl.uniform1f(u.print, v.printed); gl.uniform1f(u.dark, v.dark ? 1 : 0);
      gl.uniform4f(u.shape, ...v.shape); gl.uniform1f(u.time, reduced() ? 0 : performance.now() / 1000);
      gl.uniform1f(u.flat, FLAT); gl.uniform1f(u.mute, v.mute); gl.uniform1f(u.grain, GRAIN);
      gl.uniform4f(u.air, ...v.air); gl.uniform2f(u.scatter, ...v.scatter); gl.uniform4f(u.fade, ...v.fade);
      // Only the room's box, with the reach of its loose squares, is printed.
      gl.enable(gl.SCISSOR_TEST); gl.scissor(...v.cut);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    // Each wall's shelves as one picture: the wood, the boards, and every record's cover in its place. A wall is
    // stocked again only where a place holds another record than it did.
    let boards = null; let stocked = null;
    const WOOD = ["#211817", "#956242", "#38231c"];
    // How far an empty place steps back toward the paper on a pale sheet.
    const BARE = 0.16;
    const TILE = { least: 16, most: 96, across: 4096 };
    // A paper inner sleeve with the record label showing through it. An occupied place is visible even without art.
    const heart = document.querySelector("#i-saved path")?.getAttribute("d");
    const inner = (on, x, y, width, paper, saved = false) => {
      on.save(); on.translate(x, y); on.scale(width, width);
      on.fillStyle = paper; on.fillRect(0, 0, 1, 1);
      if (saved && heart) {
        on.translate(0.15, 0.15); on.scale(0.7 / 16, 0.7 / 16);
        on.fillStyle = "#a4321d"; on.fill(new Path2D(heart));
      } else {
        for (const [radius, colour] of [[0.46, "#583b251c"], [0.175, "#382625"], [0.135, "#bc572c"], [0.024, paper]]) {
          on.fillStyle = colour; on.beginPath(); on.arc(0.5, 0.5, radius, 0, Math.PI * 2); on.fill();
        }
      }
      on.restore();
    };
    // One place on a wall, without its cover: the wood, the record's slot, the shelf under it and a post beside it.
    const slot = (board, record, col, row) => {
      const { pen: on, tile: T } = board; const x = col * T; const y = row * T; const shelf = Math.max(2, T * 0.05);
      on.save(); on.beginPath(); on.rect(x, y, T, T); on.clip();
      on.fillStyle = WOOD[0]; on.fillRect(x, y, T, T);
      if (record?.chip.cover) {
        on.fillStyle = WOOD[2]; on.fillRect(x + T * 0.06, y + T * 0.05, T * 0.88, T * 0.88);
      } else if (record) inner(on, x + T * 0.06, y + T * 0.05, T * 0.88, "#f2dcb2", record.chip.saved);
      else {
        const back = on.createLinearGradient(0, y, 0, y + T);
        back.addColorStop(0, "#251719"); back.addColorStop(0.28, "#513327"); back.addColorStop(0.9, "#79513d"); back.addColorStop(0.91, "#b38057");
        on.fillStyle = back; on.fillRect(x, y, T, T);
      }
      on.fillStyle = WOOD[1]; on.fillRect(x, y + T - shelf, T, shelf);
      on.fillStyle = "#ffcc8b99"; on.fillRect(x, y + T - shelf, T, shelf * 0.28);
      const bay = board.cols < 12 ? 3 : 6;
      for (const post of [col, col + 1]) if (post % bay === 0 || post === board.cols) {
        const left = Math.max(0, Math.min(board.pad.width - shelf, post * T - shelf / 2));
        on.fillStyle = WOOD[1]; on.fillRect(left, y, shelf, T);
        on.fillStyle = "#ffd49199"; on.fillRect(left, y, shelf * 0.32, T);
      }
      on.restore();
    };
    // Covers that arrive are painted together, a few times a second, not one frame each.
    let arrived = 0;
    const arrive = () => { stale.scene = true; arrived ||= setTimeout(() => { arrived = 0; apply(); }, 200); };
    // The walls' covers are read some at a time. Each is drawn on its board and then let go: the wall keeps the
    // small picture, not the image.
    const queue = []; let reading = 0;
    const readNext = () => {
      while (reading < 48 && queue.length) {
        const job = queue.shift();
        if (!job.wanted()) continue;
        reading += 1;
        const image = new Image(); image.crossOrigin = "anonymous";
        const done = (ok) => {
          reading -= 1;
          if (job.wanted()) {
            try { job.draw(ok ? image : null); } catch { job.draw(null); }
            arrive();
          }
          readNext();
        };
        image.onload = () => done(true); image.onerror = () => done(false);
        image.src = job.url;
      }
    };
    const stock = () => {
      const T = Math.max(TILE.least, Math.min(TILE.most, Math.floor(TILE.across / room.cols)));
      if (!boards || boards[0].tile !== T || boards[0].cols !== room.cols || boards[0].rows !== room.rows) {
        for (const old of boards ?? []) old.pad.width = old.pad.height = 0;
        boards = room.cells.map(() => {
          const pad = document.createElement("canvas"); pad.width = room.cols * T; pad.height = room.rows * T;
          const on = pad.getContext("2d"); on.imageSmoothingQuality = "high";
          return { pad, pen: on, tile: T, cols: room.cols, rows: room.rows };
        });
        stocked = [[]];
      }
      for (const [side, board] of boards.entries()) for (let at = 0; at < room.cells[side].length; at += 1) {
        const record = room.cells[side][at]; const want = record?.sign ?? "";
        if (stocked[side][at] === want) continue;
        stocked[side][at] = want;
        const col = at % room.cols; const row = Math.floor(at / room.cols);
        slot(board, record, col, row);
        if (!record?.chip.cover) continue;
        const x = col * T + T * 0.06; const y = row * T + T * 0.05; const width = T * 0.88;
        queue.push({ url: record.chip.cover, wanted: () => boards?.[side] === board && stocked[side][at] === want,
          draw: (image) => image ? board.pen.drawImage(image, x, y, width, width) : inner(board.pen, x, y, width, "#f2dcb2") });
      }
      readNext();
    };
    // A cover close up is read again when it is wanted, at the size the glass can show: a small picture for a
    // sleeve a hundred pixels wide, the image itself for one that fills the window. The last KEPT used are kept,
    // and none that the scene on the glass still shows is let go. While the view moves nothing is read (read is
    // false): what is there stands in, or the wall's own picture, until the view rests.
    const close = new Map();
    const SIDES = [128, 256];
    const near = (url, { still = false, read = true, side = Infinity } = {}) => {
      if (!url) return null;
      let kept = close.get(url);
      if (kept) close.delete(url);
      else if (!read) return null;
      else kept = { image: null, side: 0, asked: 0, still: false, used: 0 };
      const wanted = SIDES.find((each) => side <= each) ?? Infinity;
      if (read && wanted > kept.asked) {
        kept.asked = wanted;
        const mine = kept; const image = new Image(); image.crossOrigin = "anonymous";
        const keep = (picture) => {
          // A finer picture asked for meanwhile takes this one's place when it comes.
          if (wanted < mine.side || close.get(url) !== mine) { picture.close?.(); return; }
          mine.image?.close?.(); mine.image = picture; mine.side = wanted;
          if (mine.still) stale.still = true;
          arrive();
        };
        image.onload = () => {
          if (wanted === Infinity || typeof createImageBitmap !== "function") { keep(image); return; }
          createImageBitmap(image, { resizeWidth: wanted, resizeHeight: wanted, resizeQuality: "high" }).then(keep, () => keep(image));
        };
        image.src = url;
      }
      kept.used = frame; kept.still ||= still;
      close.set(url, kept);
      return kept.image;
    };
    const trim = () => { for (const [url, kept] of close) { if (close.size <= KEPT) break; if (kept.used !== frame) { kept.image?.close?.(); close.delete(url); } } };

    // The room between the shelves is a scene somebody designed: a list of plain solids, each with a material
    // and a colour, on a floor 12 by 12 whatever the library's size (state.room, or the room below). The
    // window draws them with grain, shade and light, so the designer says what stands where and not how to draw.
    let shown; // the room being painted: the one before a change while the change fades, else the room now
    const scene_ = () => { const room_ = shown === undefined ? state.room : shown; return room_?.items?.length ? room_ : DEFAULT_ROOM; };
    const palette = () => ({ wall: "#5a6079", floor: "#8a6c5d", trim: "#33261f", ambient: "#9a9ebd", dim: 0.4, ...(scene_().palette ?? {}) });
    const noise = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
    const grain = (() => {
      const made = (paint) => { const pad = document.createElement("canvas"); pad.width = pad.height = 256; paint(pad.getContext("2d"), noise(7)); return brush.createPattern(pad, "repeat"); };
      const specks = (on, r, count, strength) => { for (let i = 0; i < count; i += 1) { on.fillStyle = r() > 0.5 ? `rgba(0,0,0,${r() * strength})` : `rgba(255,255,255,${r() * strength * 0.7})`; on.fillRect(r() * 256, r() * 256, 1 + r() * 1.5, 1 + r() * 1.5); } };
      const wood = made((on, r) => { for (let i = 0; i < 150; i += 1) { const y = r() * 256; const x = r() * 256; const long = 50 + r() * 220; on.strokeStyle = r() > 0.3 ? `rgba(0,0,0,${0.04 + r() * 0.14})` : `rgba(255,255,255,${0.03 + r() * 0.08})`; on.lineWidth = 0.6 + r() * 1.6; for (const shift of [0, -256]) { on.beginPath(); on.moveTo(x + shift, y); on.bezierCurveTo(x + shift + long * 0.3, y + r() * 3 - 1.5, x + shift + long * 0.7, y + r() * 3 - 1.5, x + shift + long, y); on.stroke(); } } specks(on, r, 500, 0.08); });
      const fabric = made((on, r) => { for (let i = 0; i < 256; i += 3) { on.fillStyle = `rgba(0,0,0,${0.05 + r() * 0.06})`; on.fillRect(0, i, 256, 1); on.fillStyle = `rgba(255,255,255,${0.03 + r() * 0.05})`; on.fillRect(i, 0, 1, 256); } specks(on, r, 2600, 0.12); });
      const grit = made((on, r) => specks(on, r, 3200, 0.09));
      const smooth = made((on, r) => specks(on, r, 700, 0.05));
      return { wood, fabric, wool: fabric, leather: smooth, grit, plaster: grit, ceramic: smooth, metal: smooth, paper: grit, glass: smooth, rubber: grit, shade: fabric };
    })();
    // Far away the screen is the only texture: a material's grain and the floor's joints print at this share of
    // their strength, and come back close up.
    let quiet = 1;
    const rough = (on, material, fill) => { on.globalAlpha = quiet; on.fillStyle = grain[material] ?? grain.grit; fill(); on.globalAlpha = 1; };
    const UNIT = 48;
    // In the plane of a cabinet's front. The small details stay with the box as it moves or changes size.
    const cabinet = (on, W, H, detail) => {
      on.save(); on.scale(W, H);
      on.fillStyle = "#170f11"; on.fillRect(0.05, 0.07, 0.9, 0.84);
      if (detail === "speaker") {
        // A small tweeter over a large paper cone, with the light along the lower lip.
        for (const [y, r] of [[0.26, 0.17], [0.63, 0.36]]) {
          on.save(); on.translate(0.5, y); on.scale(r, Math.min(r * W / H, r * 0.56));
          for (const [radius, tint] of [[1, "#bd9364"], [0.91, "#090808"], [0.74, "#69554a"], [0.61, "#393333"], [0.33, "#0d0c0e"]]) {
            on.fillStyle = tint; on.beginPath(); on.arc(0, 0, radius, 0, Math.PI * 2); on.fill();
          }
          on.restore();
        }
      } else {
        // Two bays of LP spines and a brushed metal receiver.
        const r = noise(81); const spines = ["#c66c38", "#fee1a8", "#598783", "#612726", "#8e795c"];
        for (const left of [0.05, 0.65]) {
          for (let i = 0; i < 15; i += 1) {
            const height = 0.63 + 0.14 * r();
            on.fillStyle = spines[Math.floor(r() * spines.length)];
            on.fillRect(left + 0.02 * i, 0.91 - height, 0.014, height);
          }
        }
        on.fillStyle = "#bea587"; on.fillRect(0.36, 0.53, 0.28, 0.34);
        on.fillStyle = "#302524"; on.fillRect(0.38, 0.59, 0.13, 0.16);
        on.fillStyle = "#ffb447"; on.fillRect(0.395, 0.65, 0.065, 0.04);
        for (const x of [0.55, 0.6]) {
          on.beginPath(); on.ellipse(x, 0.7, 0.019, 0.06, 0, 0, Math.PI * 2); on.fillStyle = "#292121"; on.fill();
        }
      }
      on.restore();
    };
    // One flat face of a solid: its colour, its shade, its material's grain along it, a little dark toward its foot.
    const face = (on, o, u, v, wide, high, material, colour, shade, { round = 0, upright = true, lit = 0, detail } = {}) => {
      const W = Math.max(1, wide * UNIT); const H = Math.max(1, high * UNIT);
      on.save();
      on.transform((u[0] - o[0]) / W, (u[1] - o[1]) / W, (v[0] - o[0]) / H, (v[1] - o[1]) / H, o[0], o[1]);
      on.beginPath(); on.rect(0, 0, W, H);
      on.fillStyle = colour; on.fill();
      if (shade) { on.fillStyle = `rgba(8,8,20,${shade})`; on.fill(); }
      rough(on, material, () => on.fill());
      const fall = on.createLinearGradient(0, 0, upright ? 0 : W, H);
      fall.addColorStop(0, `rgba(255,255,255,${upright ? 0.07 : 0.1})`); fall.addColorStop(0.5, "rgba(255,255,255,0)"); fall.addColorStop(1, `rgba(0,0,10,${upright ? 0.26 : 0.08})`);
      on.fillStyle = fall; on.fill();
      if (lit) { on.fillStyle = `rgba(255,236,190,${lit})`; on.fill(); }
      if (upright && !round) { on.fillStyle = "rgba(255,255,255,0.16)"; on.fillRect(0, 0, W, Math.max(1, UNIT * 0.035)); }
      if (detail) cabinet(on, W, H, detail);
      if (round && ["fabric", "leather", "wool"].includes(material)) {
        // Piping pulled in from the edge, with a narrow band of reflected light.
        const inset = Math.min(4, Math.min(W, H) * 0.12);
        on.beginPath(); on.roundRect(inset, inset, W - 2 * inset, H - 2 * inset, Math.min(W, H) * round);
        on.strokeStyle = "#42130952"; on.lineWidth = inset * 0.85; on.stroke();
        on.strokeStyle = "#ffdf9666"; on.lineWidth = inset * 0.4; on.stroke();
      }
      on.restore();
    };
    // How far out the floor's front point must stand, in the room's own measure, for everything in the scene to keep
    // its ground: each thing asks for the point that clears it at its own place across the room.
    // The loose edge was drawn for a room of this many shelves a wall. Its measures are kept in that room's units, so
    // a small library's room breaks up by the same share of itself as a large one's.
    const TUNED = 25;
    const reachOut = () => {
      const L = room.cols; const k = L * NOOK / 12; let far_ = L * 0.56;
      for (const item of scene_().items ?? []) {
        if (item.kind === "light") continue;
        const [x, y] = item.at; const size = Array.isArray(item.size) ? item.size : null;
        const w = size ? size[0] : item.kind === "sleeve" ? item.size ?? 1.5 : (item.radius ?? item.spread ?? 0.5) * 1.42;
        const dd = size ? size[1] : item.kind === "sleeve" ? 0 : (item.radius ?? item.spread ?? 0.5) * 1.42;
        const deep = (x + y + w + dd) / 2 * k + 2.4 * L / TUNED; const across = Math.min(0.9, Math.abs(x + w / 2 - y - dd / 2) * k / L);
        if (deep > L / 2) far_ = Math.max(far_, L / 2 + (deep - L / 2) / (1 - across ** 1.6));
      }
      return Math.min(L, far_);
    };
    const furnish = (on, s, layer) => {
      // The scene takes up the same share of the floor at every library size.
      const k = room.cols * NOOK / 12; const room_ = scene_();
      const Q = (x, y, z = 0) => P(x * k, y * k, z * k);
      const far = (x) => x * k * s;
      if (layer === "lights") {
        on.save(); on.globalCompositeOperation = "screen";
        for (const item of room_.items) {
          if (item.kind !== "light") continue;
          const [x, y, z = 0] = item.at; const reach = far(item.reach ?? 5); const strong = item.strength ?? 0.5;
          const tint = item.colour ?? "#ffc478";
          const glow = ([sx, sy], radius, squash, alpha) => {
            on.save(); on.translate(sx, sy); on.scale(1, squash);
            const g = on.createRadialGradient(0, 0, 0, 0, 0, radius);
            g.addColorStop(0, tint); g.addColorStop(0.4, tint + "80"); g.addColorStop(1, tint + "00");
            on.globalAlpha = alpha; on.fillStyle = g; on.fillRect(-radius, -radius, radius * 2, radius * 2); on.restore();
          };
          glow(Q(x, y, z), reach * 0.53, 1, strong * 0.76);
          glow(Q(x, y), reach * 1.35, 0.5, strong * 0.52);
        }
        on.restore();
        return;
      }
      const items = room_.items.map((item, at) => ({ ...item, at: item.at ?? [6, 6, 0], seed: at + 11 }));
      const depth = (item) => { const [x, y, z = 0] = item.at; const size = Array.isArray(item.size) ? item.size : [0, 0, 0]; return item.kind === "rug" ? -1e6 : x + y + ((size[0] ?? 0) + (size[1] ?? 0)) / 2 + (item.kind === "sleeve" ? (item.size ?? 1.5) / 2 : 0) + z * 1.6; };
      // A thing that rests on another is drawn after it, wherever their middles fall.
      const foot = (item) => { const [x, y, z = 0] = item.at; const r = item.radius ?? item.spread ?? 0;
        if (item.kind === "sleeve") return { x0: x, x1: x + (item.size ?? 1.5), y0: y, y1: y + 0.06, z0: z, z1: z + (item.size ?? 1.5) };
        if (Array.isArray(item.size)) return { x0: x, x1: x + item.size[0], y0: y, y1: y + item.size[1], z0: z, z1: z + (item.size[2] ?? (item.count ?? 6) * 0.07) };
        return { x0: x - r, x1: x + r, y0: y - r, y1: y + r, z0: z, z1: z + (item.height ?? 0.02) }; };
      for (const item of items) { item.foot = foot(item); item.depth = depth(item); }
      for (const item of items.slice().sort((a, b) => a.foot.z0 - b.foot.z0)) for (const under of items) {
        if (under === item || item.kind === "rug" || under.kind === "rug" || under.kind === "light" || under.foot.z1 > item.foot.z0 + 0.02) continue;
        if (under.foot.x0 < item.foot.x1 && item.foot.x0 < under.foot.x1 && under.foot.y0 < item.foot.y1 && item.foot.y0 < under.foot.y1) item.depth = Math.max(item.depth, under.depth + 0.001);
      }
      items.sort((a, b) => a.depth - b.depth);
      const ellipse = (x, y, z, r, fill, stroke = null) => { const [sx, sy] = Q(x, y, z); on.beginPath(); on.ellipse(sx, sy, far(r) * Math.SQRT2, far(r) * Math.SQRT2 / 2, 0, 0, Math.PI * 2); if (fill) { on.fillStyle = fill; on.fill(); } if (stroke) { on.strokeStyle = stroke; on.stroke(); } };
      if (layer === "shadows") {
        // The rug sits under the contact shadows too.
        for (const item of items) {
          if (item.kind !== "rug") continue;
          const [x, y] = item.at; const colour = item.colour ?? "#8a6a55";
          const colours = item.colours?.length ? item.colours : [colour];
          if (item.shape === "rect") {
            const [w, d] = item.size ?? [4, 3]; const W = w * UNIT; const H = d * UNIT;
            const o = Q(x, y); const u = Q(x + w, y); const v = Q(x, y + d);
            on.save(); on.transform((u[0] - o[0]) / W, (u[1] - o[1]) / W, (v[0] - o[0]) / H, (v[1] - o[1]) / H, o[0], o[1]);
            on.fillStyle = colours[0]; on.fillRect(0, 0, W, H);
            if (item.pattern === "stripes") for (let i = 0; i * 14 < W; i += 1) { on.fillStyle = colours[i % colours.length]; on.fillRect(i * 14, 0, 14, H); }
            else if (colours[1]) { on.strokeStyle = colours[1]; on.lineWidth = 7; on.strokeRect(12, 12, W - 24, H - 24); if (colours[2]) { on.strokeStyle = colours[2]; on.lineWidth = 2.5; on.strokeRect(24, 24, W - 48, H - 48); } }
            rough(on, "wool", () => { on.fillRect(0, 0, W, H); on.fillRect(0, 0, W, H); });
            on.restore();
          } else {
            const r = item.radius ?? 3;
            colours.forEach((each, i) => ellipse(x, y, 0, r * (1 - i / (colours.length + 1)), each));
            on.save(); on.lineWidth = far(r * 0.016);
            ellipse(x, y, 0, r * 0.97, null, "#ffe2a491");
            on.setLineDash([far(r * 0.02), far(r * 0.036)]);
            on.lineWidth = far(r * 0.048); ellipse(x, y, 0, r * 0.9, null, "#ffe0aaa6");
            on.setLineDash([]); on.lineWidth = far(r * 0.012);
            ellipse(x, y, 0, r * 0.83, null, "#ffdc9b96");
            ellipse(x, y, 0, r); on.clip();
            const [sx, sy] = Q(x, y);
            rough(on, "wool", () => on.fillRect(sx - far(r) * 2, sy - far(r), far(r) * 4, far(r) * 2));
            on.restore();
          }
        }
        const lamp = items.find((item) => item.kind === "light" && item.strength)?.at;
        for (const item of items) {
          const [x, y, z = 0] = item.at; if (z > 0.1 || item.kind === "rug" || item.kind === "light") continue;
          const { x0, y0, x1, y1, z1 } = item.foot;
          const dx = (x0 + x1) / 2 - (lamp?.[0] ?? x); const dy = (y0 + y1) / 2 - (lamp?.[1] ?? y);
          const cast = Math.min(0.78, z1 * 0.44) / Math.max(1, Math.hypot(dx, dy));
          const u = dx * cast; const v = dy * cast;
          if (item.radius) {
            ellipse(x + u, y + v, 0, item.radius, "#1e0f2044");
            ellipse(x, y, 0, item.radius * 1.08, "#140c185e");
          } else if (item.kind === "box" || item.kind === "stack" || item.kind === "sleeve") {
            const [a, c] = u > 0 ? [x0, x1] : [x1, x0]; const [b, d] = v > 0 ? [y0, y1] : [y1, y0];
            shape(on, [Q(a, b), Q(c, b), Q(c + u, b + v), Q(c + u, d + v), Q(a + u, d + v), Q(a, d)], "#200f1f50");
            shape(on, [Q(x0, y0), Q(x1 + 0.09, y0), Q(x1 + 0.09, y1 + 0.09), Q(x0, y1 + 0.09)], "#160a1652");
          }
        }
        return;
      }
      for (const item of items) {
        const [x, y, z = 0] = item.at; const colour = item.colour ?? "#8a6a55"; const material = item.material ?? "wood";
        if (item.kind === "box") {
          const [w, d, h] = item.size ?? [1, 1, 1]; const round = item.round ?? 0;
          if (round) {
            // Round the whole silhouette in one pass. Rounding three faces separately leaves holes at the seams.
            const rim = [Q(x, y, z + h), Q(x + w, y, z + h), Q(x + w, y, z), Q(x + w, y + d, z), Q(x, y + d, z), Q(x, y + d, z + h)];
            const radius = far(Math.min(w, d, h) * round);
            on.save(); on.beginPath(); on.moveTo(...Q(x + w / 2, y, z + h));
            rim.forEach((_, i) => on.arcTo(...rim[(i + 1) % 6], ...rim[(i + 2) % 6], radius));
            on.closePath(); on.clip();
          }
          face(on, Q(x, y + d, z + h), Q(x + w, y + d, z + h), Q(x, y + d, z), w, h, material, colour, 0.2, { lit: item.glow, round });
          face(on, Q(x + w, y + d, z + h), Q(x + w, y, z + h), Q(x + w, y + d, z), d, h, material, colour, 0.32, { lit: item.glow, round, detail: item.detail });
          face(on, Q(x, y, z + h), Q(x + w, y, z + h), Q(x, y + d, z + h), w, d, material, colour, 0, { upright: false, round, lit: item.glow ?? 0 });
          if (round) on.restore();
        } else if (item.kind === "cylinder" || item.kind === "cone") {
          const h = item.height ?? 1; const r0 = item.radius ?? 0.5; const r1 = item.kind === "cone" ? (item.top ?? r0 * 0.5) : r0;
          const [bx, by] = Q(x, y, z); const [tx, ty] = Q(x, y, z + h); const w0 = Math.max(0.9, far(r0) * Math.SQRT2); const w1 = Math.max(0.9, far(r1) * Math.SQRT2);
          on.beginPath(); on.moveTo(tx - w1, ty); on.lineTo(bx - w0, by); on.ellipse(bx, by, w0, w0 / 2, 0, Math.PI, 0, true); on.lineTo(tx + w1, ty); on.closePath();
          on.fillStyle = colour; on.fill();
          const turn = on.createLinearGradient(bx - w0, 0, bx + w0, 0);
          turn.addColorStop(0, "rgba(255,255,255,0.1)"); turn.addColorStop(0.35, "rgba(255,255,255,0)"); turn.addColorStop(1, "rgba(6,6,18,0.5)");
          on.fillStyle = turn; on.fill(); rough(on, material, () => on.fill());
          if (item.glow) { on.fillStyle = `rgba(255,236,190,${item.glow})`; on.fill(); }
          if (material === "shade") {
            // The folds follow the two curved rims of the shade.
            on.save(); on.clip();
            const rim = (w, cy, angle) => [tx + w * Math.cos(angle), cy + w * Math.sin(angle) / 2];
            for (let i = 0; i < 24; i += 1) {
              const a = Math.PI * i / 24; const b = Math.PI * (i + 1) / 24;
              shape(on, [rim(w1, ty, a), rim(w0, by, a), rim(w0, by, b), rim(w1, ty, b)], i % 2 ? "#fff2be70" : "#7c340a54");
            }
            on.beginPath(); on.ellipse(bx, by, w0, w0 / 2, 0, 0, Math.PI);
            on.strokeStyle = "#fff0ac"; on.lineWidth = w0 * 0.14; on.stroke(); on.restore();
          }
          on.beginPath(); on.ellipse(tx, ty, w1, w1 / 2, 0, 0, Math.PI * 2); on.fillStyle = colour; on.fill();
          on.fillStyle = item.glow ? `rgba(255,244,214,${item.glow})` : "rgba(255,255,255,0.1)"; on.fill();
          if (item.detail === "cup") {
            on.save(); on.beginPath(); on.ellipse(tx - w1, (ty + by) / 2, w1 * 0.48, w1 * 0.4, 0, Math.PI / 2, Math.PI * 1.5);
            on.strokeStyle = colour; on.lineWidth = w1 * 0.24; on.stroke(); on.restore();
            ellipse(x, y, z + h, r1 * 0.76, "#3e2217");
          }
        } else if (item.kind === "plant") {
          const r = noise(item.seed * 97); const high = far(item.height ?? 2); const spread = far(item.spread ?? 0.9);
          const long = item.leaf === "long"; const leaves = long ? 16 : 13;
          on.save(); on.translate(...Q(x, y, z));
          for (let i = 0; i < leaves; i += 1) {
            // Successive leaves sit lower and reach further out. Both halves meet along a curved midrib.
            const level = i / leaves; const sign = i % 2 ? -1 : 1;
            const dx = sign * spread * (0.15 + 1.1 * Math.sqrt(level)) * (0.58 + 0.5 * r());
            const dy = -high * (1 - level * 0.82) * (0.84 + 0.16 * r());
            const width = Math.min(spread, high) * (long ? 0.1 : 0.26 + r() * 0.16);
            const sx = dx * (long ? 0 : 0.33); const sy = dy * (long ? 0 : 0.61);
            const mx = dx * 0.58; const my = dy - high * 0.12;
            on.beginPath(); on.moveTo(0, 0); on.quadraticCurveTo(sx * 0.28, sy, sx, sy);
            on.strokeStyle = "#304933"; on.lineWidth = width * 0.14; on.stroke();
            for (const half of [-1, 1]) {
              const offset = width * half;
              on.beginPath(); on.moveTo(sx, sy); on.quadraticCurveTo(mx, my, dx, dy);
              on.bezierCurveTo(mx + sign * offset, my + offset, sx + sign * offset, sy + offset * 0.6, sx, sy);
              on.fillStyle = `color-mix(in srgb, ${colour} ${58 + r() * 35}%, ${half < 0 ? "#e6d980" : "#062627"})`; on.fill();
            }
          }
          on.restore();
        } else if (item.kind === "record") {
          const r = item.radius ?? 0.6;
          ellipse(x, y, z, r, "#0b0b0d"); on.lineWidth = far(r * 0.028);
          for (const ring of [0.9, 0.76, 0.62, 0.48]) ellipse(x, y, z, r * ring, null, "#e0d9e538");
          ellipse(x, y, z, r * 0.34, item.colour ?? "#ef762d"); ellipse(x, y, z, r * 0.05, "#fff2ce");
          if (item.detail === "arm") {
            const pivot = [x - r * 0.78, y - r * 0.96, z];
            const needle = Q(x + r * 0.62, y - r * 0.3, z);
            ellipse(...pivot, r * 0.18, "#191513");
            on.beginPath(); on.moveTo(...Q(...pivot)); on.lineTo(...Q(x + r * 0.45, y - r * 0.77, z)); on.lineTo(...needle);
            on.strokeStyle = "#171313"; on.lineWidth = far(r * 0.16); on.stroke();
            on.strokeStyle = "#f4e9ca"; on.lineWidth *= 0.5; on.stroke();
            on.fillStyle = "#e6a144"; on.fillRect(needle[0] - on.lineWidth, needle[1] - on.lineWidth, on.lineWidth * 2, on.lineWidth * 2);
          }
        } else if (item.kind === "sleeve") {
          const here = records.find((record) => record.chip.here); const image = here ? near(here.chip.cover, { still: true }) : null; const size = item.size ?? 1.5;
          const [ox, oy] = Q(x, y, z + size); const side = far(size);
          on.save();
          if (image) { const iw = image.naturalWidth || image.width || 600; const ih = image.naturalHeight || image.height || 600; on.transform(side / iw, side / (2 * iw), 0, side / ih, ox, oy); on.fillStyle = "#efeae0"; on.fillRect(-iw * 0.03, -ih * 0.03, iw * 1.06, ih * 1.06); on.drawImage(image, 0, 0, iw, ih); }
          else { on.transform(side / 100, side / 200, 0, side / 100, ox, oy); inner(on, 0, 0, 100, colour); rough(on, "paper", () => on.fillRect(0, 0, 100, 100)); }
          on.restore();
        } else if (item.kind === "stack") {
          const [w, d] = item.size ?? [1.3, 1.3]; const r = noise(item.seed * 31); const count = item.count ?? 6; const tints = item.colours?.length ? item.colours : ["#c9b8a0", "#7f8fa6", "#b0695a", "#3f4a5a", "#d8c9a3"];
          for (let i = 0; i < count; i += 1) { const dx = (r() - 0.5) * 0.12; const dy = (r() - 0.5) * 0.12; const each = tints[Math.floor(r() * tints.length)]; const zz = z + i * 0.07;
            face(on, Q(x + dx, y + dy + d, zz + 0.07), Q(x + dx + w, y + dy + d, zz + 0.07), Q(x + dx, y + dy + d, zz), w, 0.07, "paper", each, 0.25);
            face(on, Q(x + dx + w, y + dy + d, zz + 0.07), Q(x + dx + w, y + dy, zz + 0.07), Q(x + dx + w, y + dy + d, zz), d, 0.07, "paper", each, 0.42);
            if (i === count - 1) {
              on.save(); on.transform(far(w), far(w) / 2, -far(d), far(d) / 2, ...Q(x + dx, y + dy, zz + 0.07));
              inner(on, 0, 0, 1, each); on.restore();
            }
          }
        }
      }
    };
    // The floor: boards along the right wall, each its own tone, with the wood's grain.
    const floor = (on, look_) => {
      const L = room.cols; const W = 12 * UNIT; const o = P(0, 0); const u = P(L, 0); const v = P(0, L);
      on.save(); on.transform((u[0] - o[0]) / W, (u[1] - o[1]) / W, (v[0] - o[0]) / W, (v[1] - o[1]) / W, o[0], o[1]);
      on.beginPath(); on.rect(0, 0, W, W); on.clip();
      on.fillStyle = look_.floor; on.fillRect(0, 0, W, W);
      if ((look_.floorKind ?? "boards") === "boards") {
        const r = noise(5); const board = UNIT * 0.5;
        for (let row = 0; row * board < W; row += 1) for (let x = -r() * 180; x < W;) { const long = 120 + r() * 200; on.fillStyle = r() > 0.5 ? `rgba(0,0,0,${r() * 0.13})` : `rgba(255,255,255,${r() * 0.08})`; on.fillRect(x, row * board, long, board); on.fillStyle = `rgba(20,12,8,${0.4 * quiet})`; on.fillRect(x + long - 1, row * board, 1.2, board); x += long; }
        on.fillStyle = `rgba(20,12,8,${0.34 * quiet})`; for (let row = 1; row * board < W; row += 1) on.fillRect(0, row * board - 0.6, W, 1.2);
        rough(on, "wood", () => on.fillRect(0, 0, W, W));
      } else rough(on, look_.floorKind === "carpet" ? "wool" : "grit", () => { on.fillRect(0, 0, W, W); on.fillRect(0, 0, W, W); });
      // The floor is darker where it meets the walls.
      for (const along of [true, false]) { const dusk = along ? on.createLinearGradient(0, 0, 0, UNIT * 1.6) : on.createLinearGradient(0, 0, UNIT * 1.6, 0); dusk.addColorStop(0, "rgba(6,6,16,0.5)"); dusk.addColorStop(1, "rgba(6,6,16,0)"); on.fillStyle = dusk; on.fillRect(0, 0, along ? W : UNIT * 1.6, along ? UNIT * 1.6 : W); }
      on.restore();
    };
    const shape = (on, points_, fill) => { on.beginPath(); points_.forEach((p, i) => { if (i) on.lineTo(p[0], p[1]); else on.moveTo(p[0], p[1]); }); on.closePath(); on.fillStyle = fill; on.fill(); };
    // The room's still parts under the records: the floor, what darkens it, the walls and their trim.
    const ground = (on) => {
      const L = room.cols; const H = room.high; const look_ = palette();
      floor(on, look_);
      furnish(on, view.s, "shadows");
      shape(on, [P(0, 0, 0), P(0, L, 0), P(0, L, H), P(0, 0, H)], look_.wall);
      shape(on, [P(0, 0, 0), P(0, L, 0), P(0, L, H), P(0, 0, H)], "rgba(8,8,22,0.24)");
      shape(on, [P(0, 0, 0), P(L, 0, 0), P(L, 0, H), P(0, 0, H)], look_.wall);
      shape(on, [P(0, 0, 0), P(0, L, 0), P(0, L, BASE), P(0, 0, BASE)], look_.trim);
      shape(on, [P(0, 0, 0), P(0, L, 0), P(0, L, BASE), P(0, 0, BASE)], "rgba(8,8,22,0.3)");
      shape(on, [P(0, 0, 0), P(L, 0, 0), P(L, 0, BASE), P(0, 0, BASE)], look_.trim);
    };
    // The collection shelves, painted on every frame the scene is: the boards, the covers close up, the empty
    // place of the record that plays, and the shade over what the host does not point at.
    const shelves = (on, box, pointed, lit, read, ratio) => {
      const s = view.s; const L = room.cols; const top = BASE + room.rows;
      for (const [side, board] of boards.entries()) {
        const T = board.tile; const scale = s / T;
        on.save();
        if (side) on.transform(scale, scale / 2, 0, scale, view.x, view.y - top * s);
        else on.transform(scale, -scale / 2, 0, scale, view.x - L * s, view.y + L * s / 2 - top * s);
        on.drawImage(board.pad, 0, 0);
        // Close up, the covers themselves, as fine as they were made.
        if (s > T * 0.7) for (const record of room.cells[side]) {
          if (!record?.chip.cover) continue;
          const [mx, my] = corners(record)[0];
          if (mx < -MARGIN - s * 2 || mx > box.width + MARGIN + s || my < -MARGIN - s * 2 || my > box.height + MARGIN + s * 2) continue;
          const image = near(record.chip.cover, { read, side: s * 0.88 * ratio });
          if (image) on.drawImage(image, record.col * T + T * 0.06, record.row * T + T * 0.05, T * 0.88, T * 0.88);
        }
        // Crown moulding above the sleeves and a low run of drawers below.
        on.fillStyle = "#ffc28580"; on.fillRect(0, -T * 0.08, board.pad.width, T * 0.055);
        on.fillStyle = "#1c101288"; on.fillRect(0, -T * 0.025, board.pad.width, T * 0.025);
        const drawers = Math.ceil(L / 2); const w = board.pad.width / drawers;
        for (let i = 0; i < drawers; i += 1) {
          on.fillStyle = "#ffa66730"; on.fillRect(i * w + T * 0.018, board.pad.height + T * 0.03, w - T * 0.036, T * BASE * 0.75);
          on.fillStyle = "#f1b66eb0"; on.fillRect(i * w + w / 2 - T * 0.14, board.pad.height + T * 0.2, T * 0.28, T * 0.04);
        }
        // The record that plays is out of its shelf: its sleeve stands by the deck, and its place is empty.
        // It is an empty slot, in the slot's own colour, and the keyline over the print marks it.
        for (const record of room.cells[side]) if (record?.chip.here) { on.fillStyle = WOOD[2]; on.fillRect(record.col * T + T * 0.04, record.row * T + T * 0.03, T * 0.92, T * 0.92); }
        // A place that holds no record steps back toward the paper on a pale sheet, as the wall the host does not
        // point at does: an empty shelf holds little ink, so a small library is not a dark slab beside its records.
        if (!seen.dark && room.bare[side].length) {
          on.beginPath(); for (const [col, row] of room.bare[side]) on.rect(col * T, row * T, T, T);
          on.fillStyle = `rgb(${seen.ground.join(" ")} / ${BARE})`; on.fill();
        }
        // The records the host points at keep their light; the rest of the wall steps back. On pale paper it steps
        // back toward the paper, so it holds less ink and prints finer; on a dark sheet it goes dark.
        if (pointed.size) {
          on.beginPath(); on.rect(0, 0, board.pad.width, board.pad.height);
          for (const record of room.cells[side]) if (record && pointed.has(record)) on.rect(record.col * T + T * 0.03, record.row * T + T * 0.02, T * 0.94, T * 0.94);
          on.fillStyle = seen.dark ? `rgba(6,6,14,${0.66 * lit})` : `rgb(${seen.ground.join(" ")} / ${0.62 * lit})`; on.fill("evenodd");
        }
        if (!side) {
          // The left wall stands in its own shade.
          on.fillStyle = "rgba(10,12,26,0.2)"; on.fillRect(0, 0, board.pad.width, board.pad.height);
        }
        // The shelves are darker toward the corner and toward the floor.
        const nook = on.createLinearGradient(side ? 0 : board.pad.width, 0, side ? T * 2.2 : board.pad.width - T * 2.2, 0); nook.addColorStop(0, "rgba(6,6,16,0.45)"); nook.addColorStop(1, "rgba(6,6,16,0)");
        on.fillStyle = nook; on.fillRect(0, 0, board.pad.width, board.pad.height);
        const foot = on.createLinearGradient(0, board.pad.height - T * 1.5, 0, board.pad.height); foot.addColorStop(0, "rgba(6,6,16,0)"); foot.addColorStop(1, "rgba(6,6,16,0.3)");
        on.fillStyle = foot; on.fillRect(0, 0, board.pad.width, board.pad.height);
        on.restore();
      }
    };
    // Light stays inside the room.
    const lights = (on) => {
      const L = room.cols; const H = room.high;
      on.save(); on.beginPath();
      [P(0, L, 0), P(0, L, H), P(0, 0, H), P(L, 0, H), P(L, 0, 0), P(L, L, 0)].forEach((p, i) => { if (i) on.lineTo(p[0], p[1]); else on.moveTo(p[0], p[1]); });
      on.closePath(); on.clip();
      furnish(on, view.s, "lights");
      on.restore();
    };
    // The room's own dim air lies over everything in it, and lets go close up, where a cover shows as it is. The
    // print lays it in the shader; only the flat room keeps this veil.
    let veil = null;
    const air = (strength, ambient) => {
      if (strength <= 0) return;
      veil ??= document.createElement("canvas");
      if (veil.width !== scene.width || veil.height !== scene.height) { veil.width = scene.width; veil.height = scene.height; }
      const on = veil.getContext("2d");
      on.globalCompositeOperation = "source-over"; on.fillStyle = ambient; on.fillRect(0, 0, veil.width, veil.height);
      on.globalCompositeOperation = "destination-in"; on.drawImage(scene, 0, 0);
      brush.save(); brush.setTransform(1, 0, 0, 1, 0, 0); brush.globalCompositeOperation = "multiply"; brush.globalAlpha = strength; brush.drawImage(veil, 0, 0); brush.restore();
    };
    // While the view comes closer, moves away or travels, the still parts come from two layers painted once and
    // laid down at the view's scale; they are painted again when the scale has changed by a quarter or no longer
    // covers the glass. At rest the scene is painted at its true size and the layers are let go.
    let layers = null;
    const letGo = () => { if (!layers) return; layers.ground.width = layers.ground.height = layers.things.width = layers.things.height = 0; layers = null; };
    const lend = () => {
      layers ??= { ground: document.createElement("canvas"), things: document.createElement("canvas"), at: null };
      for (const each of [layers.ground, layers.things]) if (each.width !== scene.width || each.height !== scene.height) { each.width = scene.width; each.height = scene.height; layers.at = null; }
      return layers;
    };

    let arriving;
    function draw() {
      pending = 0;
      if (asleep || !stage.isConnected || !room) return;
      const box = stage.getBoundingClientRect();
      if (!box.width || !box.height) return;
      seen ??= read();
      // Two canvas pixels to a CSS px at most: a denser screen gains nothing the print would show.
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const margin = Math.round(MARGIN * ratio);
      const wide = Math.round(box.width * ratio); const tall = Math.round(box.height * ratio);
      if (sheet.width !== wide || sheet.height !== tall || scene.width !== wide + margin * 2) {
        sheet.width = canvas.width = wide; sheet.height = canvas.height = tall;
        scene.width = wide + margin * 2; scene.height = tall + margin * 2;
        painted = null; letGo();
      }
      view ??= { s: 0, x: 0, y: 0 };
      // Until the listener moves the view it is the opening view, also after the window changes its size.
      const sized = `${box.width}x${box.height}x${headroom()}:${room.rows}x${room.cols}`;
      // A room that grew or shrank with the library opens afresh even after the listener moved, since its places changed.
      if (!view.s || view.sized?.split(":")[1] !== sized.split(":")[1] || (!view.moved && view.sized !== sized)) { home(box); view.sized = sized; view.moved = false; }
      // Locate the sleeve only after the room has measured its walls.
      if (arriving) {
        const record = records.find(({ chip, point, side }) => side !== undefined && (chip.id ?? point.key) === arriving);
        arriving = null;
        if (record && !state.pointed) {
          travel = null;
          reveal(record, box); aim(record, true); pin(record, box);
        }
      }
      // What the host points at, as records on these walls. The first time, the view travels to them.
      const pointed = new Set(state.pointed ? records.filter((record) => record.side !== undefined && state.pointed.ids.has(record.chip.id)) : []);
      if (pointed.size && !state.pointed.shown) {
        beforePicks ??= { ...view };
        state.pointed.shown = true; state.pointed.at = performance.now();
        const at = [...pointed].flatMap((record) => corners(record)).map(([x, y]) => [(x - view.x) / view.s, (y - view.y) / view.s]);
        const xs = at.map((p) => p[0]); const ys = at.map((p) => p[1]);
        const across = Math.max(...xs) - Math.min(...xs); const up = Math.max(...ys) - Math.min(...ys);
        const s = Math.min(84, Math.max(fit(box), Math.min(box.width * 0.62 / across, (box.height - PAD.top - PAD.bottom) * 0.7 / up)));
        view.moved = true;
        travel = { from: { ...view }, to: { s, x: box.width / 2 - (Math.max(...xs) + Math.min(...xs)) / 2 * s, y: (PAD.top + box.height - PAD.bottom) / 2 - (Math.max(...ys) + Math.min(...ys)) / 2 * s }, at: performance.now() };
      }
      if (travel) {
        const raw = reduced() ? 1 : Math.min(1, (performance.now() - travel.at) / 650); const go = raw * raw * (3 - 2 * raw);
        view.s = travel.from.s * (travel.to.s / travel.from.s) ** go;
        view.x = travel.from.x + (travel.to.x - travel.from.x) * go; view.y = travel.from.y + (travel.to.y - travel.from.y) * go;
        if (raw >= 1) travel = null; else apply();
      }
      const lit = pointed.size ? (reduced() ? 1 : Math.min(1, (performance.now() - state.pointed.at) / 400)) : 0;
      if (pointed.size && lit < 1) apply();
      hold(box);
      // The room stands on a whole pixel, so a slid scene is read pixel for pixel and the screen's dots keep to
      // pixel middles.
      view.x = Math.round(view.x * ratio) / ratio; view.y = Math.round(view.y * ratio) / ratio;
      const s = view.s; const L = room.cols; const H = room.high; const top = BASE + room.rows;
      const ease = (from, to) => { const raw = Math.min(1, Math.max(0, (s - from) / (to - from))); return raw * raw * (3 - 2 * raw); };
      // Keep the live display on the right wall as the space pans, zooms or resizes.
      const [wallX, wallY] = P(L / 2, 0, BASE + room.rows / 2);
      project(wallX, wallY, L * s, room.rows * s);
      const printed = 1 - ease(44, 120);
      // A changed room comes in over the room before it, in under a second.
      const FADE = 700; const from = state.roomFrom; const since = from ? performance.now() - from.at : FADE;
      // The same room sent again changes nothing, so nothing fades.
      if (from) from.same ??= JSON.stringify(from.room ?? null) === JSON.stringify(state.room ?? null);
      const fading = since < FADE && !from.same;
      if (from && !fading) state.roomFrom = null;
      const now = scene_(); const pointing = state.pointed ?? null;
      const slid = painted ? [Math.round((view.x - painted.x) * ratio), Math.round((view.y - painted.y) * ratio)] : [0, 0];
      const zoomed = !painted || painted.s !== s;
      // The same room sent again is the room the scene already holds.
      if (painted && painted.room !== now) { if (from?.same) painted.room = now; else stale.still = true; }
      // A scene laid down from its layers is sure of the glass only, not of the margin round it, so it is not slid.
      const wanted = !painted || stale.scene || stale.still || settle || zoomed || fading || painted.fading || painted.lit !== lit || painted.pointing !== pointing
        || Math.max(Math.abs(slid[0]), Math.abs(slid[1])) > (layers ? 0 : SLIP * ratio);
      if (wanted) {
        frame += 1;
        quiet = 1 - 0.6 * printed;
        const glass = (on) => on.setTransform(ratio, 0, 0, ratio, margin, margin);
        const wipe = (on) => { on.setTransform(1, 0, 0, 1, 0, 0); on.clearRect(0, 0, on.canvas.width, on.canvas.height); glass(on); on.imageSmoothingQuality = "high"; };
        const veiled = () => { if (!print) { const look_ = palette(); air(look_.dim * (0.3 + 0.7 * printed), look_.ambient); } };
        const whole = () => { wipe(brush); ground(brush); shelves(brush, box, pointed, lit, true, ratio); furnish(brush, s, "things"); veiled(); lights(brush); };
        if (fading) {
          const keep = lend().ground; layers.at = null;
          shown = from.room ?? null; whole();
          const on = keep.getContext("2d"); on.setTransform(1, 0, 0, 1, 0, 0); on.clearRect(0, 0, keep.width, keep.height); on.drawImage(scene, 0, 0);
          shown = undefined; whole();
          const raw = since / FADE; const mix = raw * raw * (3 - 2 * raw);
          brush.save(); brush.setTransform(1, 0, 0, 1, 0, 0); brush.globalAlpha = 1 - mix; brush.drawImage(keep, 0, 0); brush.restore();
          apply();
        } else if (painted && !settle && (zoomed || travel || (pointing && lit < 1))) {
          lend();
          // Where a layer painted at one view lies in the scene at this one.
          const laidAt = () => { const k = s / layers.at.s; return [k, margin + ratio * view.x - k * (margin + ratio * layers.at.x), margin + ratio * view.y - k * (margin + ratio * layers.at.y)]; };
          const covers = () => { const [k, x, y] = laidAt(); return k >= 0.8 && k <= 1.25 && x <= margin && y <= margin && x + k * scene.width >= margin + wide && y + k * scene.height >= margin + tall; };
          if (!layers.at || stale.still || layers.at.room !== now || !covers()) {
            const below = layers.ground.getContext("2d"); wipe(below); ground(below);
            const above = layers.things.getContext("2d"); wipe(above); furnish(above, s, "things");
            layers.at = { s, x: view.x, y: view.y, room: now };
          }
          const [k, x, y] = laidAt();
          wipe(brush);
          brush.setTransform(k, 0, 0, k, x, y); brush.drawImage(layers.ground, 0, 0); glass(brush);
          shelves(brush, box, pointed, lit, false, ratio);
          brush.setTransform(k, 0, 0, k, x, y); brush.drawImage(layers.things, 0, 0); glass(brush);
          veiled(); lights(brush);
        } else { whole(); letGo(); }
        painted = { s, x: view.x, y: view.y, lit, pointing, room: now, fading };
        stale.scene = stale.still = false; settle = false;
        trim();
        if (print) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scene);
      }
      // A scene that was slid, or laid down from its layers, is painted true once the view rests.
      const slip = [Math.round((view.x - painted.x) * ratio), Math.round((view.y - painted.y) * ratio)];
      clearTimeout(rest); rest = 0;
      if (layers || slip[0] || slip[1]) rest = setTimeout(() => { rest = 0; settle = true; apply(); }, layers ? LINGER : REST);
      if (print) {
        const look_ = palette(); const m = L / TUNED; const T = screenTile(ratio); const span = s * m;
        const shape_ = [span, L / m, H / m, reachOut() / m];
        // The room's box on the glass with the farthest reach of a loose square, inside the bands where it shows.
        const fade = [seen.bar + 18, seen.bar + 96, box.height - 40, box.height - 8];
        const x0 = Math.max(0, view.x - (shape_[1] + 7.5) * span); const x1 = Math.min(box.width, view.x + (shape_[1] + 7.5) * span);
        const y0 = Math.max(0, fade[0] - T.css * 3, view.y - (shape_[2] + 11) * span); const y1 = Math.min(box.height, fade[3] + T.css * 3, view.y + (shape_[3] + 13.5) * span);
        const strength = seen.coverLight <= 0 ? 0.7 : seen.coverLight < 0.75 ? 0.5 : seen.coverLight < 1.35 ? 0.38 : 0.22;
        show({ ratio, x: view.x, y: view.y, shift: [margin - slip[0], margin - slip[1]], printed, dark: seen.dark, shape: shape_,
          // On a screen of two pixels to one the room's dots are the window's own; a coarser one keeps the pitch it had.
          pitch: ratio >= 1.75 ? T.spacing : 2.2, tile: T.css,
          // Album colour: how much of the covers' colour the far wall gives up to grey.
          mute: strength * printed * 0.65,
          air: [...[1, 3, 5].map((at) => Number.parseInt(look_.ambient.slice(at, at + 2), 16) / 255), look_.dim * (0.3 + 0.7 * printed)],
          // On pale paper the squares that left the room are fainter and stay nearer.
          scatter: seen.dark ? [0.68, 0.4] : [0.4, 0.32], fade,
          cut: [Math.floor(x0 * ratio), Math.floor(tall - y1 * ratio), Math.max(0, Math.ceil((x1 - x0) * ratio)), Math.max(0, Math.ceil((y1 - y0) * ratio))] });
      }
      // Over the print, sharp: the record that plays, the record under the pointer, and the groups' names.
      pen.setTransform(ratio, 0, 0, ratio, 0, 0);
      pen.clearRect(0, 0, box.width, box.height);
      if (!print) pen.drawImage(scene, margin - slip[0], margin - slip[1], wide, tall, 0, 0, box.width, box.height);
      // Where the print lets the room go at the top and the bottom, what lies over it goes too. The flat room's
      // mask does this in the sheet.
      const band = (a, b, y) => { const raw = Math.min(1, Math.max(0, (y - a) / (b - a))); return raw * raw * (3 - 2 * raw); };
      const through = (y) => (print ? band(seen.bar + 18, seen.bar + 96, y) * (1 - band(box.height - 40, box.height - 8, y)) : 1);
      const inkAt = (alpha) => `rgb(${seen.ink.join(" ")} / ${alpha})`;
      const trace = (at) => { pen.beginPath(); at.forEach((p, i) => { if (i) pen.lineTo(p[0], p[1]); else pen.moveTo(p[0], p[1]); }); pen.closePath(); };
      // A ring is a keyline: the ground's colour under a line of the ink, so it is found on a pale cover and on a
      // dark one, on any sheet.
      const ring = (record, under, line, alpha, strength = 1) => {
        const at = corners(record); const share = strength * through((at[0][1] + at[2][1]) / 2); if (share <= 0) return;
        trace(at);
        pen.strokeStyle = `rgb(${seen.ground.join(" ")} / ${share})`; pen.lineWidth = under; pen.stroke();
        pen.strokeStyle = inkAt(alpha * share); pen.lineWidth = line; pen.stroke();
      };
      for (const record of pointed) {
        if (record.chip.id === state.pointed.active) ring(record, 5, 2.5, 1, lit);
        else ring(record, 2.5, 1.25, 0.8, lit);
      }
      for (const record of records) if (record.chip.here && record.side !== undefined) ring(record, 3, 1.25, 0.93);
      // The record the keys hold shows the solid ring of the focus; the one under the pointer a finer line.
      if (aimed && aimed.side !== undefined) { if (keyed) ring(aimed, 4, 2, 0.93); else ring(aimed, 2, 1, 0.8); }
      // The tag follows the record the keys aim at, wherever the view took it.
      if (repin || travel) { repin = false; if (aimed && keyed && !pull && !tag.hidden) pin(aimed, box); }
      // A group's name is a paper slip over the wall's crown, in the words the host wrote. It keeps inside its own
      // wall and inside the window, and under the search field and the +. Slips fade as the listener comes close:
      // between 60 and 90 px a record, or a little past the opening view where a small library opens closer than that.
      const whole = Math.max(60, opening(box) * 1.15);
      const named = Math.min(1, Math.max(0, (whole * 1.5 - s) / (whole * 0.5)));
      if (named > 0 && aimed && room.titles.length) {
        pen.textBaseline = "middle"; pen.textAlign = "center"; pen.font = `500 12px ${seen.type}`; pen.letterSpacing = "0px";
        // What lies over the room: a slip moves down from under the search field and the +, and one that a name being
        // typed or the note of an empty library would cover is left out.
        if (!kept) {
          kept = [[counter.picker, false], [finder, false], [add, false], [stage.parentNode?.querySelector(".map-typing"), true], [empty, true]].filter(([node]) => node).map(([node, covers]) => [node.getBoundingClientRect(), covers])
            .filter(([each]) => each.width).map(([each, covers]) => ({ x0: each.left - box.left - 8, x1: each.right - box.left + 8, y1: each.bottom - box.top + 8, covers }));
        }
        const hair = 1 / ratio; const within = (value, low, high) => (low <= high ? Math.min(high, Math.max(low, value)) : (low + high) / 2);
        for (const title of room.titles) {
          if (title.group !== aimed.point.group) continue;
          let x = view.x + (title.col - L) * s;
          if (x < -200 || x > box.width + 200) continue;
          // Keep the type at reading size even when a long group name would take the whole wall.
          const limit = Math.min(184, box.width * 0.22, L * s / 2);
          const label = slipText(title.text, limit);
          const across = Math.ceil(pen.measureText(label).width) + 16; const half = across / 2;
          const start = view.x - L * s; const end = view.x;
          x = within(within(x, start + half + 5, end - half - 5), 12 + half, box.width - 12 - half);
          // The crown where the slip stands now, and the wall's foot under it.
          const foot = view.y + Math.abs(x - view.x) / 2; const crown = foot - (top + CROWN) * s;
          let y = crown - half / 2 - 19;
          // Under the bar every slip keeps to one line, the one that clears the search field.
          let least = seen.bar + 54;
          for (const each of kept) if (!each.covers && x - half < each.x1 && x + half > each.x0) least = Math.max(least, each.y1);
          y = Math.max(y, least + 11);
          if (kept.some((each) => each.covers && x - half < each.x1 && x + half > each.x0 && y - 11 < each.y1)) continue;
          // A slip is whole or it is not there: none stands off its wall, or where the room goes at the bottom.
          if (y + 11 > foot || y + 11 > box.height - 40) continue;
          const x0 = Math.round((x - half) * ratio) / ratio; const y0 = Math.round((y - 11) * ratio) / ratio;
          pen.globalAlpha = named;
          if (crown > y + 15) {
            pen.fillStyle = inkAt(0.42);
            pen.fillRect(x0 + half, y0 + 22, Math.max(1, hair), crown - y0 - 22);
          }
          pen.beginPath(); pen.roundRect(x0, y0, across, 22, 4); pen.fillStyle = `rgb(${seen.raised.join(" ")})`; pen.fill();
          pen.beginPath(); pen.roundRect(x0 + hair / 2, y0 + hair / 2, across - hair, 22 - hair, 4 - hair / 2); pen.strokeStyle = inkAt(0.22); pen.lineWidth = hair; pen.stroke();
          pen.fillStyle = inkAt(seen.text); pen.fillText(label, x0 + half, y0 + 11.5);
        }
        pen.globalAlpha = 1; pen.textAlign = "left";
      }
      // A chosen record comes off its shelf and travels to where the opened view keeps its sleeve, growing to that
      // sleeve's size, and the view opens under it: the sleeve there is the one that left the wall. What opens no
      // such view (a folder), and a record with no cover to show there, only steps out of its shelf. Nothing here is
      // blurred; the cast is the screen's dots.
      if (pull) {
        const raw = pull.done ? 1 : Math.min(1, (performance.now() - pull.at) / (pull.to ? PULL : 240)); const go = 1 - (1 - raw) ** 3;
        const from_ = corners(pull.record);
        let to = null;
        if (pull.to) { const { left, top, side } = pull.to; to = [[left, top], [left + side, top], [left + side, top + side], [left, top + side]]; }
        else {
          const side = Math.max(s * 1.9, 132); const cx = (from_[0][0] + from_[2][0]) / 2; const cy = (from_[0][1] + from_[2][1]) / 2 - side * 0.12;
          to = [[cx - side / 2, cy - side / 2], [cx + side / 2, cy - side / 2], [cx + side / 2, cy + side / 2], [cx - side / 2, cy + side / 2]];
        }
        const [a, b, c, d] = from_.map((p, i) => [p[0] + (to[i][0] - p[0]) * go, p[1] + (to[i][1] - p[1]) * go]);
        const across = Math.hypot(b[0] - a[0], b[1] - a[1]); const down = Math.hypot(d[0] - a[0], d[1] - a[1]);
        // The corners round as it comes to rest, to the sleeve's own corner.
        const round = { x: 4 * go / Math.max(1, across), y: 4 * go / Math.max(1, down) };
        const cover = pull.record.chip.cover; const image = near(cover); const board = boards?.[pull.record.side];
        pen.save(); pen.transform(b[0] - a[0], b[1] - a[1], d[0] - a[0], d[1] - a[1], a[0], a[1]);
        pen.beginPath(); pen.roundRect(0, 0, 1, 1, round); pen.clip();
        // A record without a cover is a blank sleeve: the ground with a little of the ink, as the opened view shows it.
        pen.fillStyle = `rgb(${seen.ground.join(" ")})`; pen.fillRect(0, 0, 1, 1);
        pen.fillStyle = inkAt(0.045); pen.fillRect(0, 0, 1, 1);
        // As fine as the sheet draws the sleeve it becomes.
        pen.imageSmoothingQuality = "high";
        if (image) pen.drawImage(image, 0, 0, 1, 1);
        // Until the cover itself is read, the wall's small picture of it stands in.
        else if (cover && board) { const T = board.tile; pen.drawImage(board.pad, pull.record.col * T + T * 0.06, pull.record.row * T + T * 0.05, T * 0.88, T * 0.88, 0, 0, 1, 1); }
        pen.restore();
        // The sleeve's hairline, just outside it, as the sheet draws one.
        const mx = (a[0] + c[0]) / 2; const my = (a[1] + c[1]) / 2; const out = 1 + 0.5 / Math.max(1, (across + down) / 2);
        const [ea, eb, , ed] = [a, b, c, d].map((p) => [mx + (p[0] - mx) * out, my + (p[1] - my) * out]);
        pen.save(); pen.transform(eb[0] - ea[0], eb[1] - ea[1], ed[0] - ea[0], ed[1] - ea[1], ea[0], ea[1]);
        pen.beginPath(); pen.roundRect(0, 0, 1, 1, round); pen.restore();
        pen.strokeStyle = inkAt(seen.dark ? 0.24 : 0.22); pen.lineWidth = 0.5; pen.stroke();
        // The cast grows under it as it comes to lie on the sheet.
        const lies = Math.max(0, (go - 0.4) / 0.6);
        if (lies > 0) {
          const wide_ = Math.max(0, (Math.abs(c[0] - d[0]) - 20) * lies); const x = (c[0] + d[0]) / 2 - wide_ / 2; const y = Math.max(c[1], d[1]) + 1;
          // The cast's dots are counted from its own corner, as the sheet counts the cast of the sleeve it becomes.
          const ox = Math.round(((c[0] + d[0]) / 2 - (Math.abs(c[0] - d[0]) - 20) / 2) * ratio) / ratio; const oy = Math.round(y * ratio) / ratio;
          pen.save(); pen.translate(ox, oy); castUnder(pen, x - ox, 0, wide_, seen, ratio); pen.restore();
        }
        if (pull.done) { if (performance.now() - pull.done > HELD) pull = null; apply(); }
        else if (raw >= 1) { const record = pull.record; pull.done = performance.now(); apply(); hand(record); }
        else apply();
      }
    }
    const apply = () => { if (!pending && !asleep) pending = requestAnimationFrame(draw); };
    new ResizeObserver(() => { kept = null; repin = true; apply(); }).observe(stage);
    // A theme, the album colour and the screen's density change the print and what lies over it, not the scene.
    // Only what steps back toward the paper is painted in the sheet's own colour: the wall the host does not point
    // at, and the places that hold no record.
    onLook(() => { seen = null; kept = null; if (state.pointed || room?.bare.some((wall) => wall.length)) stale.scene = true; apply(); });

    // The loose squares move on their own. Only the sheet is printed again for that; the scene is not painted. The
    // ticker runs only while the room shows, the window is in front and seen, and motion is wanted.
    let ticker = 0;
    const tick = () => { if (!pending && print && shownLast) show(shownLast); };
    const wake = () => {
      const on = !asleep && stage.isConnected && !root.hidden && !document.hidden && document.hasFocus() && !reduced();
      if (on && !ticker) ticker = setInterval(tick, 80);
      if (!on && ticker) { clearInterval(ticker); ticker = 0; }
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake); window.addEventListener("blur", wake);
    window.matchMedia?.("(prefers-reduced-motion: reduce)").addEventListener?.("change", () => { wake(); apply(); });

    // The wheel zooms the collection around the pointer. A pinch moves between distances.
    const zoom = (px, py, to, box) => {
      travel = beforePicks = null;
      const s = Math.min(NEAR, Math.max(fit(box), to));
      view.x = px - (px - view.x) * (s / view.s); view.y = py - (py - view.y) * (s / view.s); view.s = s; view.moved = true;
    };
    stage.addEventListener("wheel", (event) => {
      if (!view?.s || !room) return;
      event.preventDefault();
      if (pull) return;
      const box = stage.getBoundingClientRect();
      zoom(event.clientX - box.left, event.clientY - box.top, view.s * Math.exp(-event.deltaY * 0.0035), box);
      tag.hidden = true; apply();
    }, { passive: false });
    let drag = null;
    // The room listens to the mouse's own events, not pointer events: with any other button held, or reported as held
    // by a mouse utility, a press of the main button sends no pointerdown, and the room could not be moved.
    const haul = (event) => {
      if (!drag || !view) return;
      const dx = event.clientX - drag.x; const dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      travel = beforePicks = null;
      if (!drag.moved) { drag.moved = true; stage.classList.add("dragging"); tag.hidden = true; }
      view.x += dx; view.y += dy; view.moved = true; drag.x = event.clientX; drag.y = event.clientY;
      apply();
    };
    // What a chosen record opens, told what lands there (shelf.mjs): the view opens with that sleeve in place, under
    // the name and the line the wall already knows, so nothing moves when the songs arrive. A record without a cover
    // has no sleeve to carry over.
    const carries = (record) => Boolean(record.chip.opens && record.chip.cover);
    const hand = (record) => {
      const chip = record.chip;
      counter.follow(chip.id ?? record.point.key);
      if (carries(record)) land({ id: chip.opens, cover: chip.cover, title: chip.title, by: chip.line?.by ?? "", counted: chip.line?.counted ?? "", menu: chip.menu });
      chip.open?.();
    };
    // A record is taken off the wall and opens. Without motion it opens at once.
    const take = (record) => {
      tag.hidden = true;
      if (keyed) held = record;
      if (reduced()) { hand(record); return; }
      const box = stage.getBoundingClientRect();
      pull = { record, at: performance.now(), to: carries(record) ? artBox(box.width, seen?.bar) : null, done: 0 };
      apply();
    };
    const release = () => { if (!state.pointed) return false; onRelease(); return true; };
    const restore = () => {
      if (beforePicks) view = beforePicks;
      travel = beforePicks = null;
      repin = true;
      apply();
    };
    const drop = (event) => {
      window.removeEventListener("mousemove", haul); window.removeEventListener("mouseup", drop);
      const moved = drag?.moved; drag = null; stage.classList.remove("dragging");
      if (moved || event.type !== "mouseup" || event.button !== 0 || !stage.contains(event.target)) return;
      if (onDisplay(event)) { counter.step(false, stage); return; }
      const hit = under(event);
      if (hit) take(hit);
      // A click on the bare room lets go of what the host pointed at.
      else release();
    };
    // The move and the release are heard on the window, so a drag goes on past the room's edge.
    stage.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || drag || pull) return;
      drag = { x: event.clientX, y: event.clientY, moved: false };
      window.addEventListener("mousemove", haul); window.addEventListener("mouseup", drop);
    });
    // Pick the same right-hand plane used by project().
    const onDisplay = (event) => {
      if (!room || !view?.s || !records.length) return false;
      const box = stage.getBoundingClientRect();
      const x = (event.clientX - box.left - view.x) / view.s;
      const z = (view.y - event.clientY + box.top) / view.s + x / 2;
      return x > 0 && x <= room.cols && z >= BASE && z <= room.high;
    };
    const under = (event) => {
      if (!view?.s || !room) return null;
      const box = stage.getBoundingClientRect();
      const dx = (event.clientX - box.left - view.x) / view.s; const dy = (event.clientY - box.top - view.y) / view.s;
      const side = dx >= 0 ? 1 : 0; const along = Math.abs(dx);
      const row = Math.floor(BASE + room.rows - (along / 2 - dy)); const col = side ? Math.floor(along) : Math.floor(room.cols - along);
      if (col < 0 || row < 0 || col >= room.cols || row >= room.rows) return null;
      return room.cells[side]?.[row * room.cols + col];
    };
    // The record under the pointer, or the one the keys aim at, says what it is: its real cover with its name and
    // its artist. The tag is made when another record is aimed at, not on every move.
    const label = (record) => {
      const words = make("span", "map-tag-words");
      words.append(make("strong", "", record.chip.title), make("span", "", record.chip.sub ?? ""));
      const parts = [words];
      if (record.chip.cover) { const art = make("span", "tile-art"); drawCover(art, record.chip.cover, "record"); parts.unshift(art); }
      tag.replaceChildren(...parts);
    };
    const pin = (record, box = stage.getBoundingClientRect()) => {
      const at = corners(record);
      tag.style.left = `${Math.min(box.width - 150, Math.max(150, (at[2][0] + at[3][0]) / 2))}px`;
      tag.style.top = `${Math.min(box.height - 90, Math.max(at[2][1], at[3][1]) + 10)}px`;
      tag.hidden = false;
    };
    // One record is aimed at, by the pointer or by the keys. Its cover is read now, so it is there if the record is
    // pulled out.
    const aim = (record, byKeys = false) => {
      const was = keyed;
      keyed = Boolean(record) && byKeys;
      stage.classList.toggle("aim", Boolean(record) && !byKeys);
      // The same record, passed between the keys and the pointer, changes only its ring.
      if (record === aimed) { if (was !== keyed) apply(); return; }
      aimed = record;
      if (record) { label(record); near(record.chip.cover); }
      if (byKeys) said.textContent = record ? [record.chip.title, record.chip.sub].filter(Boolean).join(", ") : "";
      apply();
    };
    // A page that moves under a still pointer sends moves of its own; only a pointer that moved takes the aim.
    let pointer = null;
    stage.addEventListener("mousemove", (event) => {
      if (drag?.moved || pull) return;
      const still = pointer && pointer[0] === event.clientX && pointer[1] === event.clientY;
      pointer = [event.clientX, event.clientY];
      if (still && keyed) return;
      const hit = under(event);
      stage.classList.toggle("approach", !hit && onDisplay(event));
      if (hit === aimed && !keyed && (!hit || !tag.hidden)) return;
      aim(hit);
      if (hit) pin(hit); else tag.hidden = true;
    });
    const unaim = () => { tag.hidden = true; pointer = null; aim(null); };
    stage.addEventListener("mouseleave", () => { stage.classList.remove("approach"); pointer = null; if (!keyed) unaim(); });

    // The keys. The arrows move the aim along the collection shelves. Return takes the
    // record out; + and - come closer and move away round it; 0 goes back to the opening view; Escape lets go of what
    // the host pointed at.
    const middle = (record) => { const at = corners(record); return [(at[0][0] + at[2][0]) / 2, (at[0][1] + at[2][1]) / 2]; };
    const cell = (col, row) => room.cells[0][row * room.cols + col];
    // The record nearest a point on the glass: where the keys start when nothing is aimed at.
    const nearest = ([x, y]) => {
      let best = null; let least = Infinity;
      for (const record of records) { if (record.side === undefined) continue; const [cx, cy] = middle(record); const far_ = (cx - x) ** 2 + (cy - y) ** 2; if (far_ < least) { least = far_; best = record; } }
      return best;
    };
    // The view moves just enough to keep the aimed record clear of the bar, the search field and the composer.
    const reveal = (record, box) => {
      const [cx, cy] = middle(record); const reach = view.s * 0.75;
      const low = [48 + reach, (seen?.bar ?? 44) + 70 + reach]; const high = [box.width - 48 - reach, box.height - 150 - reach];
      const dx = low[0] > high[0] ? box.width / 2 - cx : Math.max(0, low[0] - cx) + Math.min(0, high[0] - cx);
      const dy = low[1] > high[1] ? box.height / 2 - cy : Math.max(0, low[1] - cy) + Math.min(0, high[1] - cy);
      if (dx || dy) { view.x += dx; view.y += dy; view.moved = true; }
    };
    // Where the keys take up again: the record they held last, if it still stands there, else the one in the middle
    // of the glass.
    let held = null;
    const resume = (box) => {
      const there = held ? room.cells[held.side]?.[held.row * room.cols + held.col] : null;
      return there?.sign === held?.sign && there ? there : nearest([box.width / 2, box.height / 2]);
    };
    const step = (dx, dy) => {
      travel = beforePicks = null;
      if (!records.some((record) => record.side !== undefined)) return false;
      const box = stage.getBoundingClientRect();
      let next = null;
      if (!aimed || aimed.side === undefined) next = resume(box);
      // The first arrow after the keys came to the room names the record they hold; the next ones move.
      else if (keyed && tag.hidden) next = aimed;
      else {
        let place_ = (aimed.side ? room.cols : 0) + aimed.col + dx; let row = aimed.row + dy;
        for (; !next && place_ >= 0 && place_ < room.cols && row >= 0 && row < room.rows; place_ += dx, row += dy) {
          next = cell(place_, row);
          // Along a shelf that ends early, the nearest record above it in the next column is the next one.
          for (let up = row - 1; !next && dx && up >= 0; up -= 1) next = cell(place_, up);
        }
        if (!next) return false;
      }
      reveal(next, box); aim(next, true); repin = true; pin(next, box); apply();
      return true;
    };
    stage.addEventListener("keydown", (event) => {
      if (event.target !== stage || !room || !view?.s || pull || event.metaKey || event.ctrlKey || event.altKey) return;
      const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (arrow) {
        event.preventDefault();
        // Past the top shelf is the search field, as from a grid's first row.
        if (!step(...arrow) && event.key === "ArrowUp" && aimed?.row === 0) search.focus();
      } else if (event.key === "Enter") {
        if (aimed) { event.preventDefault(); take(aimed); }
      } else if (["+", "=", "-", "_"].includes(event.key)) {
        event.preventDefault();
        const box = stage.getBoundingClientRect(); const [px, py] = aimed ? middle(aimed) : [box.width / 2, box.height / 2];
        zoom(px, py, view.s * (event.key === "-" || event.key === "_" ? 0.8 : 1.25), box);
        repin = true; apply();
      } else if (event.key === "0") {
        event.preventDefault(); travel = beforePicks = null; view.s = 0; view.moved = false; repin = true; apply();
      } else if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        if (!release()) counter.back.click();
      }
    });
    // When the keys come to the room, the record they will start from shows the ring; its tag waits for an arrow.
    stage.addEventListener("focus", () => {
      if (aimed || pull || !room || !view?.s || !stage.matches(":focus-visible")) return;
      const box = stage.getBoundingClientRect(); const next = resume(box);
      if (next) { reveal(next, box); aim(next, true); }
    });
    // An aim the keys set goes when the keys leave the room, and is where they take up again.
    stage.addEventListener("blur", () => { if (keyed) { held = aimed; unaim(); } });

    // The library as it is now. The records take their places again; a wall is stocked only where it changed, and
    // a library that shows the same as before paints nothing.
    const update = (points, groups) => {
      const order = new Map(groups.map((group, at) => [group.id, at]));
      records = points.slice().sort((a, b) => (order.get(a.group) ?? 99) - (order.get(b.group) ?? 99) || a.at.x - b.at.x || a.at.y - b.at.y)
        .flatMap((point) => point.chips.map((chip) => ({ chip, point, sign: `${point.key}\n${chip.id ?? ""}\n${chip.cover ?? ""}` })));
      room = lay(groups);
      const now = JSON.stringify([room.titles, records.map((record) => [record.sign, record.point.group, record.chip.here ? 1 : 0])]);
      if (now !== laid) { laid = now; stock(); stale.scene = stale.still = true; }
      // What lies over the room (a name being typed, the note of an empty library) may have come or gone.
      kept = null;
      // A room with no record has nothing for the keys to hold, so the room itself shows the focus.
      stage.classList.toggle("bare", !records.length);
      // The record under the pointer is the one that stands there now, if it is still the same record.
      if (aimed) {
        const there = room.cells[aimed.side]?.[aimed.row * room.cols + aimed.col];
        if (there?.sign === aimed.sign && there.chip.title === aimed.chip.title && there.chip.sub === aimed.chip.sub) aimed = there; else unaim();
      }
      // A record on its way out is the one that stands in its place now, or the way out ends.
      if (pull) { const there = room.cells[pull.record.side]?.[pull.record.row * room.cols + pull.record.col]; if (there?.sign === pull.record.sign) pull.record = there; else pull = null; }
      apply();
    };
    // Asleep, the room paints nothing, prints nothing and keeps no ticker; awake it shows what it last held.
    const sleep = (on) => {
      if (asleep === on) { wake(); return; }
      asleep = on;
      if (on) { clearTimeout(rest); rest = 0; letGo(); unaim(); pull = null; } else apply();
      wake();
    };
    return { stage, update, sleep, release, restore, apply,
      get browsingShelf() { return Boolean(keyed && aimed && !tag.hidden); },
      enter(key) { arriving = key; stage.focus({ preventScroll: true }); apply(); },
    };
  }
  // One display, measured in its own plane. Project the same DOM onto the wall
  // without recreating buttons, unloading covers or losing scroll positions.
  let movement;
  function moveDisplay(transform) {
    const node = counter.display;
    const from = node.style.transform;
    if (!from && !transform) return;
    node.style.transform = transform;
    if (!from || !transform) {
      movement?.cancel();
      if (!reduced() && !node.hidden) movement = node.animate([
        { transform: from || "none" }, { transform: transform || "none" },
      ], { duration: 360, easing: "cubic-bezier(.2,.72,.2,1)" });
    }
  }
  function project(x, y, width, height) {
    const node = counter.display;
    const { aisle, wall: ledge } = counter;
    const span = aisle.offsetWidth;
    const tall = aisle.offsetTop + aisle.offsetHeight - (ledge.hidden ? aisle : ledge).offsetTop;
    if (!span || !tall) return;
    const scale = Math.min(0.91 * width / span, 0.92 * height / tall);
    const dx = x - node.offsetLeft - node.offsetWidth / 2;
    const dy = y - node.offsetTop - node.offsetHeight / 2;
    // The projected wall descends half a unit per unit of width.
    moveDisplay(`translate(${dx}px, ${dy}px) skewY(26.565deg) scale(${scale})`);
  }

  // Only build the WebGL room when the listener steps away from the bins.
  let place = null; let walls = null;
  let roomView = store.get("moondog.library.view") === "room";
  const switchView = (room, key) => {
    roomView = room;
    store.set("moondog.library.view", room ? "room" : "records");
    render(); onLocationChange();
    if (room) walls?.enter(key);
  };
  const counter = recordCounter({ state, t, store, search, play: actions.play, onRelease, switchView,
    onMenu: ({ key, chip }, event) => {
      if (key.startsWith("f:")) return folderOptions(actions.folderOf(key.slice(2)), event);
      if (key.startsWith("p:")) return playlistOptions(library().playlists.find((item) => item.id === chip.opens), event);
      return actions.playlistMenu({ id: chip.opens }, event, { gathered: true });
    } });
  top.prepend(counter.picker, counter.zoom);
  // A pinch produces many wheel events. Spend each gesture on just one step.
  let lastPinch = -Infinity, distance = 0, stepped = false;
  sections.addEventListener("wheel", (event) => {
    if (!event.ctrlKey || !roomShows() || !event.deltaY) return;
    event.preventDefault(); event.stopPropagation();
    if (event.timeStamp - lastPinch > 220) { distance = 0; stepped = false; }
    lastPinch = event.timeStamp;
    distance += event.deltaY;
    if (stepped || Math.abs(distance) < 8) return;
    stepped = true;
    counter.step(distance > 0, event.target);
  }, { passive: false, capture: true });
  sections.addEventListener("keydown", (event) => {
    if (!roomShows() || event.altKey || event.metaKey || event.ctrlKey || event.target.closest("input, textarea")) return;
    const out = ["-", "_"].includes(event.key);
    if (!out && !["=", "+"].includes(event.key)) return;
    if (roomView && (out || walls.browsingShelf)) return;
    event.preventDefault(); event.stopPropagation();
    if (!event.repeat) counter.step(out, event.target);
  }, true);
  // Where the map puts the artists, kept while the host's map and the library's artists stay the same, so a redraw
  // does not place them again.
  let placing = null;
  const placed = (known) => {
    const sign = JSON.stringify(known); const drawn = state.map ?? null;
    if (placing?.map !== drawn || placing.sign !== sign) placing = { map: drawn, sign, places: placeMusicMap(drawn, known) };
    return placing.places;
  };
  function shop() {
    const { playlists } = library();
    const { albums, artists, made } = collection();
    const points = [];
    const point = (key, name_, group, chips, open_, extra = {}) => points.push({ key, name: name_, group, chips, open: open_, weight: 0.2, sub: "", room: artistRoom(chips.length), ...extra });
    const behind = new Map();
    for (const each of albums) {
      const key = told(each.artist);
      if (!behind.has(key)) behind.set(key, []);
      behind.get(key).push(each);
    }
    const most = Math.max(1, ...[...behind.values()].map((held) => held.length));
    // Two different records can share a title. Take only the playing sleeve off the wall.
    const title = told(playingNow?.album);
    const candidates = title ? albums.filter((album) => told(album.name) === title) : [];
    const playing = candidates.length === 1 ? candidates[0]
      : candidates.find((album) => playingNow.image && coverUrl(album.cover) === playingNow.image)
        ?? candidates.find((album) => playingNow.artists?.some((artist) => told(artist) === told(album.artist)));
    const known = [];
    // The artists by name, the first of a name as a search through them would find it.
    const named = new Map();
    for (const each of artists) { const key = told(each.name); if (!named.has(key)) named.set(key, each); }
    for (const [key, held] of behind) {
      // An artist the library holds only albums of still gets a point, by the name on its albums.
      const artist = named.get(key) ?? { id: `artist:${key}`, name: held[0].artist };
      const chips = held.map((each) => ({ id: each.id, opens: each.id, title: each.name, sub: each.artist, cover: coverUrl(each.cover), open: () => open(each.id), here: each === playing,
        line: { by: each.artist ?? "", counted: each.count ? songsLine(each.count) : "" }, menu: false }));
      known.push({ id: artist.id, albums: held.length });
      point(artist.id, artist.name, null, chips, () => open(artist.id),
        { weight: Math.sqrt(held.length / most), sub: artist.count ? songsLine(artist.count) : "", here: chips.some((chip) => chip.here) });
    }
    // The core's places are used as they are; an artist it has not told of yet is placed here by the same rule.
    const drawn = placed(known);
    for (const each of points) { each.at = drawn.places[each.key]; each.group = drawn.members[each.key]; }
    // The listener's own things stand together in rows above the artists.
    const own = [];
    const mine = (key, name_, chip, open_) => own.push({ key, name: name_, group: "yours", chips: [{ ...chip, title: name_, open: open_ }], open: open_, weight: 0.2, sub: chip.sub, room: artistRoom(1) });
    const saved = playlists.find((playlist) => playlist.saved);
    // What opens as a playlist says which (opens), so its sleeve can land in that view, with the line that view shows
    // under its name and whether it has a menu; a folder only steps in.
    const counted = (node) => (node.count ? [songsLine(node.count), node.made ? t()("madeCount", { count: node.made }) : ""].filter(Boolean).join(" · ") : "");
    if (saved) mine(`p:${saved.id}`, t()("saved"), { saved: true, sub: songsLine(saved.count), cover: null, opens: saved.id, playable: saved.count > 0 }, () => open(saved.id));
    if (made?.count) mine(made.id, t()("madeByMoondog"), { sub: songsLine(made.count), cover: coverUrl(made.cover), opens: made.id, line: { counted: songsLine(made.count) }, menu: false }, () => open(made.id));
    for (const { kind, node } of children(null)) {
      if (draft?.key === `${kind === "folder" ? "f" : "p"}:${node.id}`) continue;
      const go = kind === "folder" ? () => stepInto(node.id) : () => open(node.id);
      mine(`${kind === "folder" ? "f" : "p"}:${node.id}`, node.name,
        { sub: kind === "folder" ? "" : songsLine(node.count), cover: kind === "folder" ? folderCovers(node.id)[0] ?? null : coverUrl(node.cover), opens: kind === "folder" ? null : node.id,
          ...(kind === "folder" ? {} : { playable: node.count > 0, line: { counted: counted(node) }, menu: actions.hasPlaylistMenu(node) }) }, go);
    }
    const top = points.length ? Math.min(...points.map((each) => each.at.y)) : 0;
    const middle = points.length ? (Math.min(...points.map((each) => each.at.x)) + Math.max(...points.map((each) => each.at.x))) / 2 : 0;
    const across = Math.min(6, Math.max(1, own.length));
    own.forEach((each, at) => {
      const rows = Math.ceil(own.length / across);
      each.at = { x: middle + ((at % across) - (across - 1) / 2) * 230, y: top - 300 - (rows - 1 - Math.floor(at / across)) * 130 };
    });
    points.push(...own);
    const groups = [...drawn.groups, { id: "yours", name: own.length ? t()("facePlaylists") : "" }];
    const nodes = [];
    const typing = [];
    if (draft?.kind && draft.parentId === null) {
      typing.push(typingTile({ key: "new", glyph: draft.kind === "folder" ? "folder" : "playlist", value: "", label: actions.newLabel(draft.kind),
        done: ((kind) => (value) => { if (value && kind === "import") onReadLink(value, null); else actions.create(kind, value, null); })(draft.kind) }));
    }
    for (const { kind, node } of children(null)) if (draft?.key === `${kind === "folder" ? "f" : "p"}:${node.id}`) typing.push(kind === "folder" ? folderTile(node) : playlistTile(node));
    if (typing.length) { const list = make("div", "tiles map-typing"); reconcile(list, typing); nodes.push(list); }
    counter.update(points, groups, roomView);
    place = roomView ? (walls ??= map()) : counter;
    if (roomView) {
      place.stage.setAttribute("aria-label", t()("library"));
      place.update(points, [{ id: "yours", name: "" }, ...groups.filter((group) => group.id !== "yours")]);
    } else {
      walls?.sleep(true);
      moveDisplay("");
    }
    nodes.push(counter.stage);
    if (walls) {
      walls.stage.hidden = !roomView;
      nodes.push(walls.stage);
    }
    return nodes;
  }

  function render() {
    const hidden = state.face !== "library" || Boolean(state.shelf) || Boolean(state.taste);
    if (root.hidden !== hidden) root.hidden = hidden;
    if (hidden || query || folderId) counter.closeMenu();
    if (hidden) { shown = false; place?.sleep(true); return; }
    search.setAttribute("aria-label", t()("searchLibrary"));
    name(add, t()("libraryNew"));
    // Updates wait while a name is being typed, so the field and its text stay.
    if (field?.isConnected && document.activeElement === field) return;
    // Keep the focused tile focused across a redraw, as the library changes under it.
    const focusedTile = document.activeElement?.closest?.(".tile");
    const focused = focusedTile?.dataset.key ?? null;
    const focusedForm = ["pin"].find((form) => focusedTile?.classList.contains(form)) ?? null;
    const folder = folderId ? actions.folderOf(folderId) : null;
    if (folderId && !folder) folderId = null;
    const { albums, artists } = collection();
    const matches = matchLibraryNames(query);
    const wanted = [];
    root.classList.toggle("mapped", !query && !folder);
    root.classList.toggle("flipping", !roomView && !query && !folder);
    searchHint();
    counter.picker.hidden = Boolean(query || folder);
    counter.zoom.hidden = counter.picker.hidden;
    if (folder && !query) {
      // A folder shows only what it holds.
      const node = make("section", "face-section");
      const held = playlistTiles(matches);
      const list = make("div", "tiles");
      reconcile(list, held);
      node.append(folderHead(folder), held.length ? list : make("p", "face-note", t()("playlistEmpty")));
      wanted.push(node);
    } else if (!query) {
      wanted.push(...shop());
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
    // The room's stage stays where it is while the face shows it; away from the room it sleeps.
    reconcile(sections, drawn);
    place?.sleep(!drawn.includes(place.stage));
    for (const [key, entry] of tiles) if (!entry.node.isConnected) tiles.delete(key);
    // A search says it found nothing only once the core has answered for these words.
    const waiting = query && found.query !== query;
    empty.textContent = query ? t()("searchNothing", { query }) : t()("faceEmpty");
    // The room always stands, so over it the note shows when the library holds nothing, and not while a name is typed.
    const bare = !albums.length && !collection().made?.count && !children(null).length && !library().playlists.some((playlist) => playlist.count > 0);
    counter.stage.classList.toggle("bare", bare);
    empty.hidden = drawn.includes(place?.stage) ? !bare || Boolean(draft) : Boolean(drawn.length) || Boolean(waiting);
    if (focused) sections.querySelector(`.tile${focusedForm ? `.${focusedForm}` : ""}[data-key="${CSS.escape(focused)}"] button.tile-open`)?.focus({ preventScroll: true });
    if (!shown) { shown = true; scroller.scrollTop = scrolled; }
  }

  return {
    render,
    highlight(id) {
      if (!state.pointed || state.pointed.active === id) return;
      state.pointed.active = id;
      if (place === counter) counter.highlight(id);
      else walls?.apply();
    },
    release() { walls?.restore(); counter.restore(); },
    get roomView() { return roomView; },
    showRoom() { switchView(true); },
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
    focus() { (first() ?? search).focus({ preventScroll: true }); },
    focusSearch() { search.focus(); search.select(); },
    get searching() { return document.activeElement === search; },
    // The player's song among a search's results shows its bars, as in a playlist.
    syncPlaying(now) {
      const before = playingNow;
      playingNow = now ?? null;
      for (const row of rows.values()) row.setPlaying(playingNow);
      if (!root.hidden && !query && !folderId && (before?.album !== playingNow?.album || before?.image !== playingNow?.image ||
          before?.artists?.join() !== playingNow?.artists?.join())) render();
    },
    setBusy(value) { add.classList.toggle("busy", Boolean(value)); },
  };
}
