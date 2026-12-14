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
import { icon, make, name } from "./ui.mjs";

const SEARCH_WAIT_MS = 140;

export function createFace({ root, state, send, t, menuPoint, open, onLocationChange = () => {}, onRelease, firstRecord, onExport = () => {}, onReadLink = () => {} }) {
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
    if (event.key === "ArrowDown") { event.preventDefault(); (first() ?? firstRecord())?.focus(); }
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
      onMenu: async (event) => { if (await actions.playlistMenu(playlist, event) === "rename") rename(key); } });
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

  // The top level is the listener's listening room, drawn by map() below: two walls of shelves hold every record,
  // in the order of the groups the host drew (state.map, src/core/music-map.mjs), and the floor holds a scene the
  // host designed (state.room, src/core/listening-room.mjs). The wheel or a pinch comes closer and moves away
  // round the pointer, a drag moves the room, and it opens where the listener left it. The listener's own
  // playlists stand first on the wall. The keyboard does not reach the records yet; search and the folders do.
  const pictures = new Map();
  let view = null;
  let beforePicks = null;
  let travel = null;
  let redraw = () => {};
  const told = (value) => String(value ?? "").normalize("NFKC").toLocaleLowerCase().trim();
  // The walls and the deck draw the same image. There is no need to read back its pixels
  // or keep a second canvas per album.
  function picture(url) {
    if (!url) return null;
    if (pictures.has(url)) return pictures.get(url);
    pictures.set(url, null);
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => { if (pictures.has(url)) { pictures.set(url, image); redraw(); } };
    image.src = url;
    return null;
  }
  // The Library as a listening room, cut away and seen from above one corner. Two walls of shelves hold every
  // record face out, in the host's order; the floor has the deck, a chair, a lamp. The room grows with the
  // library. The whole scene is drawn flat, then printed: a fine newspaper screen over it that lets go as the
  // listener comes close, so a sleeve up close is the cover itself.
  // The room that stands until somebody designs another: a deck on a low cabinet, a chair turned to it, a lamp.
  let wall = null;
  function map() {
    const stage = make("div", "map");
    const sheet = document.createElement("canvas"); sheet.className = "map-cells";
    const canvas = document.createElement("canvas"); canvas.className = "map-cells";
    const tag = make("p", "map-tag");
    stage.append(sheet, canvas, tag);
    const pen = canvas.getContext("2d");
    const scene = document.createElement("canvas"); const brush = scene.getContext("2d");
    const veil = document.createElement("canvas"); const veilPen = veil.getContext("2d"); const veil2 = document.createElement("canvas");
    tag.hidden = true;
    let records = [];
    const BASE = 1; const CROWN = 0.45; const NEAR = 320; const FLOOR = 0.5; const NOOK = 0.8; const PAD = { top: 64, bottom: 84 };
    let room = null; let pending = 0; let aimed = null; let pull = null;
    // Side 0 is the left wall, filled from its far end to the corner; side 1 is the right wall, from the corner out.
    const lay = (groups) => {
      const rows = Math.max(4, Math.round(Math.sqrt(records.length / 3.4)));
      const cols = Math.max(5, Math.ceil(records.length / (2 * rows)));
      const cells = [new Array(cols * rows).fill(null), new Array(cols * rows).fill(null)];
      const sums = new Map(); let at = 0;
      for (let side = 0; side < 2; side += 1) for (let col = 0; col < cols; col += 1) for (let row = 0; row < rows; row += 1) {
        const record = records[at]; if (!record) continue; at += 1;
        cells[side][row * cols + col] = record; record.side = side; record.col = col; record.row = row;
        const key = `${record.point.group}|${side}`; const sum = sums.get(key) ?? { group: record.point.group, side, col: 0, n: 0 };
        sum.col += col + 0.5; sum.n += 1; sums.set(key, sum);
      }
      const titles = groups.flatMap((group) => {
        const best = [...sums.values()].filter((sum) => sum.group === group.id).sort((a, b) => b.n - a.n)[0];
        return group.name && best ? [{ text: group.name.toUpperCase(), side: best.side, col: best.col / best.n }] : [];
      });
      return { rows, cols, cells, titles, high: BASE + rows + CROWN };
    };
    const fit = (box) => Math.min(box.width / (room.cols * 2 + 2), (box.height - PAD.top - PAD.bottom) / (room.high + room.cols));
    // The view the room opens in: the two record walls fill the window, and only the floor near them shows. The
    // front of the floor is left below the window; the farthest zoom still shows the whole room.
    const home = (box) => {
      const tall = box.height - PAD.top - PAD.bottom; const deep = room.high + room.cols * FLOOR;
      view.s = Math.min(box.width / (room.cols * 2 + 1), tall / deep);
      view.x = box.width / 2; view.y = PAD.top + room.high * view.s + Math.max(0, tall - deep * view.s) / 2;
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
    const PITCH = 2.2;
    const gl = sheet.getContext("webgl2", { premultipliedAlpha: true, antialias: false });
    let print = null;
    if (gl) {
      const shader = (kind, source) => { const made = gl.createShader(kind); gl.shaderSource(made, source); gl.compileShader(made); return made; };
      const program = gl.createProgram();
      gl.attachShader(program, shader(gl.VERTEX_SHADER, "#version 300 es\nin vec2 at;void main(){gl_Position=vec4(at,0.,1.);}"));
      gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `#version 300 es
        precision highp float;
        uniform vec2 uRoom; uniform float uRatio; uniform vec2 uView; uniform float uPitch; uniform float uPrint; uniform float uDark; uniform vec4 uShape; uniform float uTime;
        uniform sampler2D uScene;
        out vec4 ink;
        const vec3 LIGHT = vec3(0.299, 0.587, 0.114);
        float chance(vec2 seed) { return fract(sin(dot(seed, vec2(127.1, 311.7))) * 43758.5453); }
        float wave(float x) { float i = floor(x); float f = fract(x); f = f * f * (3. - 2. * f); return mix(chance(vec2(i, 1.)), chance(vec2(i + 1., 1.)), f); }
        void main() {
          vec2 at = vec2(gl_FragCoord.x, uRoom.y - gl_FragCoord.y);
          vec2 p = at / uRatio;
          // The room has no clean edge. Along the tops and the ends of the walls and the front of the floor it breaks
          // into small squares: they thin out inside the edge, and past it they drift away in lines of their own
          // length and fade, each carrying the colour of the edge it left. The lines move slowly, like falling code.
          // The floor's front is not the square's corner: it runs from the wall ends to a soft point, as far out as
          // the room's things need.
          float s = uShape.x; float L = uShape.y; float size = clamp(s * 0.2, 3., 8.);
          vec2 block = floor(p / size); vec2 mid = (block + 0.5) * size;
          vec2 d = (mid - uView) / s; float wide = abs(d.x); float w = min(wide, L);
          // The front is no clean line: it wanders in and out along its way.
          float front = L * 0.5 + (uShape.w - L * 0.5) * (1. - pow(w / L, 1.6))
            + (wave(d.x * 0.22 + 7.) - 0.5) * 2.6 + (wave(d.x * 0.7 + 31.) - 0.5) * 1.3 + (wave(d.x * 2.1) - 0.5) * 0.5;
          // Toward the wall ends the floor itself stops, in a straight line. The front keeps inside it there, by its
          // own uneven measure, so that line never shows.
          front = min(front, L - w * 0.5 - 0.5 - 1.6 * wave(d.x * 0.9 + 53.) - 0.7 * wave(d.x * 2.7 + 11.));
          float out_ = (w * 0.5 - uShape.z) - d.y; int edge = 0;
          if (d.y - front > out_) { out_ = d.y - front; edge = 1; }
          if (wide - L > out_) { out_ = wide - L; edge = 2; }
          float line = edge == 2 ? block.y : block.x;
          float column = chance(vec2(line, 3. + float(edge) * 4.));
          float breath = 0.78 + 0.22 * sin(uTime * (0.2 + column * 0.35) + column * 40.);
          float reach = (edge == 0 ? 1.4 + 9. * column * column : edge == 1 ? 1.6 + 9. * column * column : 1. + 6. * column * column) * breath;
          float bite = edge == 0 ? 0.2 + 0.8 * column : edge == 1 ? 0.4 + 1.8 * chance(vec2(line, 11.)) : 0.2 + 1.1 * column;
          float gone = floor(uTime * (0.5 + 1.5 * chance(vec2(line, 17.))));
          vec2 moving = edge == 2 ? vec2(block.x - sign(d.x) * gone, block.y) : vec2(block.x, block.y + (edge == 0 ? gone : -gone));
          float pick = chance(moving); float faint = 1.;
          if (out_ > 0.) {
            float left = 1. - out_ / reach;
            if (left <= 0. || pick > pow(left, 1.4) * 0.94) { ink = vec4(0.); return; }
            // The colour comes from just inside the edge this square left.
            float inset = (0.15 + 0.7 * chance(moving + 5.)) * s;
            if (edge == 0) at = vec2(mid.x, uView.y + (w * 0.5 - uShape.z) * s + inset);
            else if (edge == 1) at = vec2(mid.x, uView.y + front * s - inset);
            else at = vec2(uView.x + sign(d.x) * (L * s - inset), mid.y);
            at *= uRatio; faint = left;
          } else if (-out_ < bite && pick > 0.25 + 0.75 * (-out_ / bite)) { ink = vec4(0.); return; }
          vec4 here = texture(uScene, at / uRoom) * faint;
          if (here.a < 0.004) { ink = vec4(0.); return; }
          // Newsprint is a texture: the colour is read at this very place, and a fine screen at 45 degrees only
          // decides how much ink the paper holds there.
          mat2 turn = mat2(0.7071, -0.7071, 0.7071, 0.7071);
          vec2 cell = floor(turn * ((p - uView) / uPitch)) + 0.5;
          vec2 middle = (transpose(turn) * cell) * uPitch + uView;
          // A square that left the room has nothing under it; it prints with its own colour.
          vec4 under = faint < 1. ? here / max(faint, 0.001) : texture(uScene, middle * uRatio / uRoom);
          float light = smoothstep(0.03, 0.8, dot(under.rgb / max(under.a, 0.001), LIGHT));
          float tone = uDark > 0.5 ? light : 1. - light;
          float radius = uPitch * 0.88 * sqrt(tone);
          float cover = smoothstep(radius + 0.3, radius - 0.3, distance(p, middle));
          float held = mix(1., mix(cover, 1., 0.34) * smoothstep(0., 0.1, tone), uPrint);
          float grain = fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453);
          vec3 colour = mix(here.rgb, vec3(dot(here.rgb, LIGHT)), 0.14 * uPrint) * (1. + (grain - 0.5) * 0.12 * uPrint);
          ink = vec4(colour * held, here.a * held);
        }`));
      gl.linkProgram(program);
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.useProgram(program);
        const tri = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, tri);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        const at = gl.getAttribLocation(program, "at"); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
        const made = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, made);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        const name_ = (text) => gl.getUniformLocation(program, text);
        print = { u: { room: name_("uRoom"), ratio: name_("uRatio"), view: name_("uView"), pitch: name_("uPitch"), print: name_("uPrint"), dark: name_("uDark"), shape: name_("uShape"), time: name_("uTime") } };
        gl.uniform1i(name_("uScene"), 0);
      }
    }
    // Each wall's shelves as one picture: the wood, the boards, and every record's cover in its place.
    let boards = null; let waiting = [];
    const WOOD = ["#241a15", "#6f523f", "#33261f"];
    const stock = () => {
      if (!boards) {
        const tile = Math.max(16, Math.min(64, Math.floor(4096 / room.cols)));
        boards = [0, 1].map(() => { const pad = document.createElement("canvas"); pad.width = room.cols * tile; pad.height = room.rows * tile; return { pad, pen: pad.getContext("2d"), tile }; });
        for (const [side, board] of boards.entries()) {
          const { pen: on, tile: T } = board;
          on.fillStyle = WOOD[0]; on.fillRect(0, 0, board.pad.width, board.pad.height);
          on.fillStyle = WOOD[2];
          for (const record of room.cells[side]) if (record) on.fillRect(record.col * T + T * 0.06, record.row * T + T * 0.05, T * 0.88, T * 0.88);
          on.fillStyle = WOOD[1];
          for (let row = 1; row <= room.rows; row += 1) on.fillRect(0, row * T - Math.max(2, T * 0.05), board.pad.width, Math.max(2, T * 0.05));
          for (let col = 0; col <= room.cols; col += 6) on.fillRect(Math.min(board.pad.width - 3, col * T) - (col ? 1.5 : 0), 0, 3, board.pad.height);
        }
        waiting = records.slice();
      }
      waiting = waiting.filter((record) => {
        if (!record.chip.cover) return false;
        const seen = picture(record.chip.cover);
        if (!seen) return true;
        const { pen: on, tile: T } = boards[record.side];
        on.drawImage(seen, record.col * T + T * 0.06, record.row * T + T * 0.05, T * 0.88, T * 0.88);
        return false;
      });
    };
    // The room between the shelves is a scene somebody designed: a list of plain solids, each with a material
    // and a colour, on a floor 12 by 12 whatever the library's size (state.room, or the room below). The
    // window draws them with grain, shade and light, so the designer says what stands where and not how to draw.
    let shown; // the room being painted: the one before a change while the change fades, else the room now
    const scene_ = () => { const room_ = shown === undefined ? state.room : shown; return room_?.items?.length ? room_ : DEFAULT_ROOM; };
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
    const UNIT = 48;
    // One flat face of a solid: its colour, its shade, its material's grain along it, a little dark toward its foot.
    const face = (o, u, v, wide, high, material, colour, shade, { round = 0, upright = true, lit = 0 } = {}) => {
      const W = Math.max(1, wide * UNIT); const H = Math.max(1, high * UNIT);
      brush.save();
      brush.transform((u[0] - o[0]) / W, (u[1] - o[1]) / W, (v[0] - o[0]) / H, (v[1] - o[1]) / H, o[0], o[1]);
      brush.beginPath(); if (round) brush.roundRect(0, 0, W, H, Math.min(W, H) * round); else brush.rect(0, 0, W, H);
      brush.fillStyle = colour; brush.fill();
      if (shade) { brush.fillStyle = `rgba(8,8,20,${shade})`; brush.fill(); }
      brush.fillStyle = grain[material] ?? grain.grit; brush.fill();
      const fall = brush.createLinearGradient(0, 0, upright ? 0 : W, upright ? H : H);
      fall.addColorStop(0, `rgba(255,255,255,${upright ? 0.07 : 0.1})`); fall.addColorStop(0.5, "rgba(255,255,255,0)"); fall.addColorStop(1, `rgba(0,0,10,${upright ? 0.26 : 0.08})`);
      brush.fillStyle = fall; brush.fill();
      if (lit) { brush.fillStyle = `rgba(255,236,190,${lit})`; brush.fill(); }
      if (upright && !round) { brush.fillStyle = "rgba(255,255,255,0.16)"; brush.fillRect(0, 0, W, Math.max(1, UNIT * 0.035)); }
      brush.restore();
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
    // The loose squares move on their own. Only the sheet is printed again for that; the scene is not painted.
    const drift = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (drift && print) setInterval(() => {
      if (!stage.isConnected || root.hidden || pending || document.hidden || !room || !view?.s) return;
      gl.uniform1f(print.u.time, performance.now() / 1000);
      gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 3);
    }, 80);
    const furnish = (s, layer) => {
      // The scene keeps to the corner, so the opening view can leave the front of the floor out.
      const k = room.cols * NOOK / 12; const room_ = scene_();
      const Q = (x, y, z = 0) => P(x * k, y * k, z * k);
      const far = (x) => x * k * s;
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
      const ellipse = (x, y, z, r, fill, stroke = null) => { const [sx, sy] = Q(x, y, z); brush.beginPath(); brush.ellipse(sx, sy, far(r) * Math.SQRT2, far(r) * Math.SQRT2 / 2, 0, 0, Math.PI * 2); if (fill) { brush.fillStyle = fill; brush.fill(); } if (stroke) { brush.strokeStyle = stroke; brush.stroke(); } };
      if (layer === "shadows") {
        // Each thing darkens the floor it stands on, a little to the lamp's far side.
        brush.save(); brush.filter = `blur(${Math.max(1, far(0.22))}px)`; brush.fillStyle = "rgba(6,6,16,0.42)";
        for (const item of items) {
          const [x, y, z = 0] = item.at; if (z > 0.6 || item.kind === "rug" || item.kind === "light") continue;
          if (item.kind === "box" || item.kind === "stack") { const [w, d] = item.size ?? [1, 1]; const at = [Q(x - 0.1, y - 0.1), Q(x + w + 0.25, y - 0.1), Q(x + w + 0.25, y + d + 0.25), Q(x - 0.1, y + d + 0.25)]; brush.beginPath(); at.forEach((p, i) => { if (i) brush.lineTo(p[0], p[1]); else brush.moveTo(p[0], p[1]); }); brush.fill(); }
          else if (item.radius) { const [sx, sy] = Q(x + 0.12, y + 0.12); brush.beginPath(); brush.ellipse(sx, sy, far(item.radius * 1.15) * Math.SQRT2, far(item.radius * 1.15) * Math.SQRT2 / 2, 0, 0, Math.PI * 2); brush.fill(); }
        }
        brush.restore();
        return;
      }
      if (layer === "lights") {
        // A light warms the air round it and lays a pool on the floor under it.
        brush.save(); brush.globalCompositeOperation = "lighter";
        for (const item of items) {
          if (item.kind !== "light") continue;
          const [x, y, z = 0] = item.at; const reach = far(item.reach ?? 5); const strong = item.strength ?? 0.5; const tint = item.colour ?? "#ffc478";
          const glow = (sx, sy, rx, squash, alpha) => { brush.save(); brush.translate(sx, sy); brush.scale(1, squash); const g = brush.createRadialGradient(0, 0, 0, 0, 0, rx); g.addColorStop(0, tint); g.addColorStop(1, "rgba(0,0,0,0)"); brush.globalAlpha = alpha; brush.fillStyle = g; brush.fillRect(-rx, -rx, rx * 2, rx * 2); brush.restore(); };
          const [ax, ay] = Q(x, y, z); glow(ax, ay, reach * 0.5, 1, strong * 0.42);
          const [fx, fy] = Q(x, y, 0); glow(fx, fy, reach * 1.25, 0.5, strong * 0.4);
        }
        brush.restore();
        return;
      }
      for (const item of items) {
        const [x, y, z = 0] = item.at; const colour = item.colour ?? "#8a6a55"; const material = item.material ?? "wood";
        if (item.kind === "box") {
          const [w, d, h] = item.size ?? [1, 1, 1]; const round = item.round ?? 0;
          face(Q(x, y + d, z + h), Q(x + w, y + d, z + h), Q(x, y + d, z), w, h, material, colour, 0.2, { lit: item.glow ?? 0 });
          face(Q(x + w, y + d, z + h), Q(x + w, y, z + h), Q(x + w, y + d, z), d, h, material, colour, 0.4, { lit: item.glow ?? 0 });
          face(Q(x, y, z + h), Q(x + w, y, z + h), Q(x, y + d, z + h), w, d, material, colour, 0, { upright: false, round, lit: item.glow ?? 0 });
        } else if (item.kind === "cylinder" || item.kind === "cone") {
          const h = item.height ?? 1; const r0 = item.radius ?? 0.5; const r1 = item.kind === "cone" ? (item.top ?? r0 * 0.5) : r0;
          const [bx, by] = Q(x, y, z); const [tx, ty] = Q(x, y, z + h); const w0 = Math.max(0.9, far(r0) * Math.SQRT2); const w1 = Math.max(0.9, far(r1) * Math.SQRT2);
          brush.beginPath(); brush.moveTo(tx - w1, ty); brush.lineTo(bx - w0, by); brush.ellipse(bx, by, w0, w0 / 2, 0, Math.PI, 0, true); brush.lineTo(tx + w1, ty); brush.closePath();
          brush.fillStyle = colour; brush.fill();
          const turn = brush.createLinearGradient(bx - w0, 0, bx + w0, 0);
          turn.addColorStop(0, "rgba(255,255,255,0.1)"); turn.addColorStop(0.35, "rgba(255,255,255,0)"); turn.addColorStop(1, "rgba(6,6,18,0.5)");
          brush.fillStyle = turn; brush.fill(); brush.fillStyle = grain[material] ?? grain.grit; brush.fill();
          if (item.glow) { brush.fillStyle = `rgba(255,236,190,${item.glow})`; brush.fill(); }
          brush.beginPath(); brush.ellipse(tx, ty, w1, w1 / 2, 0, 0, Math.PI * 2); brush.fillStyle = colour; brush.fill();
          brush.fillStyle = item.glow ? `rgba(255,244,214,${item.glow})` : "rgba(255,255,255,0.1)"; brush.fill();
        } else if (item.kind === "rug") {
          const colours = item.colours?.length ? item.colours : [colour];
          if (item.shape === "rect") {
            const [w, d] = item.size ?? [4, 3]; const W = w * UNIT; const H = d * UNIT;
            const o = Q(x, y); const u = Q(x + w, y); const v = Q(x, y + d);
            brush.save(); brush.transform((u[0] - o[0]) / W, (u[1] - o[1]) / W, (v[0] - o[0]) / H, (v[1] - o[1]) / H, o[0], o[1]);
            brush.fillStyle = colours[0]; brush.fillRect(0, 0, W, H);
            if (item.pattern === "stripes") for (let i = 0; i * 14 < W; i += 1) { brush.fillStyle = colours[i % colours.length]; brush.fillRect(i * 14, 0, 14, H); }
            else if (colours[1]) { brush.strokeStyle = colours[1]; brush.lineWidth = 7; brush.strokeRect(12, 12, W - 24, H - 24); if (colours[2]) { brush.strokeStyle = colours[2]; brush.lineWidth = 2.5; brush.strokeRect(24, 24, W - 48, H - 48); } }
            brush.fillStyle = grain.wool; brush.fillRect(0, 0, W, H); brush.fillStyle = grain.wool; brush.fillRect(0, 0, W, H);
            brush.restore();
          } else {
            const r = item.radius ?? 3;
            colours.forEach((each, i) => ellipse(x, y, 0, r * (1 - i / (colours.length + 0.6)), each));
            brush.save(); const [sx, sy] = Q(x, y); brush.beginPath(); brush.ellipse(sx, sy, far(r) * Math.SQRT2, far(r) * Math.SQRT2 / 2, 0, 0, Math.PI * 2); brush.clip(); brush.fillStyle = grain.wool; brush.fillRect(sx - far(r) * 2, sy - far(r), far(r) * 4, far(r) * 2); brush.fillRect(sx - far(r) * 2, sy - far(r), far(r) * 4, far(r) * 2); brush.restore();
          }
        } else if (item.kind === "plant") {
          const r = noise(item.seed * 97); const high = item.height ?? 2; const spread = item.spread ?? 0.9; const long = item.leaf === "long";
          const leaves = long ? 16 : 46;
          for (let i = 0; i < leaves; i += 1) {
            const up = long ? 0.35 + r() * 0.65 : 0.25 + r() * 0.75; const out = (long ? 0.25 + up * 0.5 : Math.sin(up * Math.PI) * 0.9 + 0.1) * spread * (0.5 + r() * 0.5); const turn = r() * Math.PI * 2;
            const [sx, sy] = Q(x + Math.cos(turn) * out, y + Math.sin(turn) * out, z + high * up);
            const [rx, ry] = Q(x, y, z);
            brush.fillStyle = `color-mix(in srgb, ${colour} ${62 + r() * 38}%, ${r() > 0.5 ? "#0c1a12" : "#d8e8b0"})`;
            if (long) { brush.beginPath(); brush.moveTo(rx - far(0.07), ry); brush.quadraticCurveTo((rx + sx) / 2 - far(0.12), (ry + sy) / 2, sx, sy); brush.quadraticCurveTo((rx + sx) / 2 + far(0.12), (ry + sy) / 2, rx + far(0.07), ry); brush.fill(); }
            else { brush.beginPath(); brush.ellipse(sx, sy, far(0.3 + r() * 0.16), far(0.16 + r() * 0.08), r() * Math.PI, 0, Math.PI * 2); brush.fill(); }
          }
        } else if (item.kind === "record") {
          const r = item.radius ?? 0.6;
          ellipse(x, y, z, r, "#0b0b0d"); brush.lineWidth = Math.max(0.5, far(0.012));
          for (const ring of [0.86, 0.7, 0.54]) ellipse(x, y, z, r * ring, null, "rgba(255,255,255,0.09)");
          ellipse(x, y, z, r * 0.34, item.colour ?? "#e8c98a"); ellipse(x, y, z, r * 0.04, "#0b0b0d");
        } else if (item.kind === "sleeve") {
          const here = records.find((record) => record.chip.here); const seen = here ? picture(here.chip.cover) : null; const size = item.size ?? 1.5;
          const [ox, oy] = Q(x, y, z + size); const side = far(size);
          brush.save();
          if (seen) { const iw = seen.naturalWidth || 48; const ih = seen.naturalHeight || 48; brush.transform(side / iw, side / (2 * iw), 0, side / ih, ox, oy); brush.fillStyle = "#efeae0"; brush.fillRect(-iw * 0.03, -ih * 0.03, iw * 1.06, ih * 1.06); brush.drawImage(seen, 0, 0, iw, ih); }
          else { brush.transform(side / 100, side / 200, 0, side / 100, ox, oy); brush.fillStyle = colour; brush.fillRect(0, 0, 100, 100); brush.fillStyle = grain.paper; brush.fillRect(0, 0, 100, 100); }
          brush.restore();
        } else if (item.kind === "stack") {
          const [w, d] = item.size ?? [1.3, 1.3]; const r = noise(item.seed * 31); const count = item.count ?? 6; const tints = item.colours?.length ? item.colours : ["#c9b8a0", "#7f8fa6", "#b0695a", "#3f4a5a", "#d8c9a3"];
          for (let i = 0; i < count; i += 1) { const dx = (r() - 0.5) * 0.12; const dy = (r() - 0.5) * 0.12; const each = tints[Math.floor(r() * tints.length)]; const zz = z + i * 0.07;
            face(Q(x + dx, y + dy + d, zz + 0.07), Q(x + dx + w, y + dy + d, zz + 0.07), Q(x + dx, y + dy + d, zz), w, 0.07, "paper", each, 0.25);
            face(Q(x + dx + w, y + dy + d, zz + 0.07), Q(x + dx + w, y + dy, zz + 0.07), Q(x + dx + w, y + dy + d, zz), d, 0.07, "paper", each, 0.42);
            if (i === count - 1) face(Q(x + dx, y + dy, zz + 0.07), Q(x + dx + w, y + dy, zz + 0.07), Q(x + dx, y + dy + d, zz + 0.07), w, d, "paper", each, 0, { upright: false }); }
        }
      }
    };
    function draw() {
      pending = 0;
      if (!stage.isConnected) return;
      const box = stage.getBoundingClientRect();
      if (!box.width || !box.height || !records.length) return;
      view ??= { s: 0, x: 0, y: 0 };
      // Until the listener moves the view it is the opening view, also after the window changes its size.
      const sized = `${box.width}x${box.height}:${room.rows}x${room.cols}`;
      // A room that grew or shrank with the library opens afresh even after the listener moved, since its places changed.
      if (!view.s || view.sized?.split(":")[1] !== sized.split(":")[1] || (!view.moved && view.sized !== sized)) { home(box); view.sized = sized; view.moved = false; }
      // What the host points at, as records on these walls. The first time, the view travels to them.
      const pointed = new Set(state.pointed ? records.filter((record) => record.side !== undefined && state.pointed.ids.has(record.chip.id)) : []);
      if (pointed.size && !state.pointed.shown) {
        beforePicks ??= { ...view };
        state.pointed.shown = true; state.pointed.at = performance.now();
        const at = [...pointed].flatMap((record) => corners(record)).map(([x, y]) => [(x - view.x) / view.s, (y - view.y) / view.s]);
        const xs = at.map((p) => p[0]); const ys = at.map((p) => p[1]);
        const wide = Math.max(...xs) - Math.min(...xs); const tall = Math.max(...ys) - Math.min(...ys);
        const s = Math.min(84, Math.max(fit(box), Math.min(box.width * 0.62 / wide, (box.height - PAD.top - PAD.bottom) * 0.7 / tall)));
        view.moved = true;
        travel = { from: { ...view }, to: { s, x: box.width / 2 - (Math.max(...xs) + Math.min(...xs)) / 2 * s, y: (PAD.top + box.height - PAD.bottom) / 2 - (Math.max(...ys) + Math.min(...ys)) / 2 * s }, at: performance.now() };
      }
      if (travel) {
        const raw = drift ? Math.min(1, (performance.now() - travel.at) / 650) : 1; const go = raw * raw * (3 - 2 * raw);
        view.s = travel.from.s * (travel.to.s / travel.from.s) ** go;
        view.x = travel.from.x + (travel.to.x - travel.from.x) * go; view.y = travel.from.y + (travel.to.y - travel.from.y) * go;
        if (raw >= 1) travel = null; else apply();
      }
      const lit = drift && pointed.size ? Math.min(1, (performance.now() - state.pointed.at) / 400) : 1;
      if (lit < 1) apply();
      hold(box);
      const ratio = window.devicePixelRatio || 1;
      for (const each of [sheet, canvas, scene]) if (each.width !== Math.round(box.width * ratio) || each.height !== Math.round(box.height * ratio)) { each.width = Math.round(box.width * ratio); each.height = Math.round(box.height * ratio); }
      const look = getComputedStyle(stage);
      const ink = look.getPropertyValue("--ink-rgb").trim().split(/[\s,]+/u).join(",") || "255,255,255";
      const type = look.getPropertyValue("--sans").trim() || "-apple-system, sans-serif";
      const dark = ink.split(",").reduce((sum, part) => sum + Number(part), 0) > 380;
      const s = view.s; const L = room.cols; const H = room.high; const top = BASE + room.rows;
      const ease = (from, to) => { const raw = Math.min(1, Math.max(0, (s - from) / (to - from))); return raw * raw * (3 - 2 * raw); };
      stock();
      // A changed room comes in over the room before it, in under a second.
      const FADE = 700; const from = state.roomFrom; const since = from ? performance.now() - from.at : FADE;
      const fading = since < FADE; let printed = 0;
      if (from && !fading) state.roomFrom = null;
      const paint = () => {
      // The scene, flat.
      brush.setTransform(ratio, 0, 0, ratio, 0, 0);
      brush.clearRect(0, 0, box.width, box.height);
      brush.imageSmoothingQuality = "high";
      const shape = (points_, fill) => { brush.beginPath(); points_.forEach((p, i) => { if (i) brush.lineTo(p[0], p[1]); else brush.moveTo(p[0], p[1]); }); brush.closePath(); brush.fillStyle = fill; brush.fill(); };
      const look_ = { wall: "#5a6079", floor: "#8a6c5d", trim: "#33261f", ambient: "#9a9ebd", dim: 0.4, ...(scene_().palette ?? {}) };
      // The floor: boards along the right wall, each its own tone, with the wood's grain.
      {
        const W = 12 * UNIT; const o = P(0, 0); const u = P(L, 0); const v = P(0, L);
        brush.save(); brush.transform((u[0] - o[0]) / W, (u[1] - o[1]) / W, (v[0] - o[0]) / W, (v[1] - o[1]) / W, o[0], o[1]);
        brush.beginPath(); brush.rect(0, 0, W, W); brush.clip();
        brush.fillStyle = look_.floor; brush.fillRect(0, 0, W, W);
        if ((look_.floorKind ?? "boards") === "boards") {
          const r = noise(5); const board = UNIT * 0.5;
          for (let row = 0; row * board < W; row += 1) for (let x = -r() * 180; x < W;) { const long = 120 + r() * 200; brush.fillStyle = r() > 0.5 ? `rgba(0,0,0,${r() * 0.13})` : `rgba(255,255,255,${r() * 0.08})`; brush.fillRect(x, row * board, long, board); brush.fillStyle = "rgba(20,12,8,0.4)"; brush.fillRect(x + long - 1, row * board, 1.2, board); x += long; }
          brush.fillStyle = "rgba(20,12,8,0.34)"; for (let row = 1; row * board < W; row += 1) brush.fillRect(0, row * board - 0.6, W, 1.2);
          brush.fillStyle = grain.wood; brush.fillRect(0, 0, W, W);
        } else { brush.fillStyle = grain[look_.floorKind === "carpet" ? "wool" : "grit"]; brush.fillRect(0, 0, W, W); brush.fillRect(0, 0, W, W); }
        // The floor is darker where it meets the walls.
        for (const along of [true, false]) { const dusk = along ? brush.createLinearGradient(0, 0, 0, UNIT * 1.6) : brush.createLinearGradient(0, 0, UNIT * 1.6, 0); dusk.addColorStop(0, "rgba(6,6,16,0.5)"); dusk.addColorStop(1, "rgba(6,6,16,0)"); brush.fillStyle = dusk; brush.fillRect(0, 0, along ? W : UNIT * 1.6, along ? UNIT * 1.6 : W); }
        brush.restore();
      }
      furnish(s, "shadows");
      shape([P(0, 0, 0), P(0, L, 0), P(0, L, H), P(0, 0, H)], look_.wall);
      shape([P(0, 0, 0), P(0, L, 0), P(0, L, H), P(0, 0, H)], "rgba(8,8,22,0.24)");
      shape([P(0, 0, 0), P(L, 0, 0), P(L, 0, H), P(0, 0, H)], look_.wall);
      shape([P(0, 0, 0), P(0, L, 0), P(0, L, BASE), P(0, 0, BASE)], look_.trim);
      shape([P(0, 0, 0), P(0, L, 0), P(0, L, BASE), P(0, 0, BASE)], "rgba(8,8,22,0.3)");
      shape([P(0, 0, 0), P(L, 0, 0), P(L, 0, BASE), P(0, 0, BASE)], look_.trim);
      for (const [side, board] of boards.entries()) {
        const T = board.tile; const scale = s / T;
        brush.save();
        if (side) brush.transform(scale, scale / 2, 0, scale, view.x, view.y - top * s);
        else brush.transform(scale, -scale / 2, 0, scale, view.x - L * s, view.y + L * s / 2 - top * s);
        brush.drawImage(board.pad, 0, 0);
        // Close up, the covers themselves, as fine as they were made.
        if (s > T * 0.7) for (const record of room.cells[side]) {
          if (!record?.chip.cover) continue;
          const [mx, my] = corners(record)[0];
          if (mx < -s * 2 || mx > box.width + s || my < -s * 2 || my > box.height + s * 2) continue;
          const seen = picture(record.chip.cover);
          if (seen) brush.drawImage(seen, record.col * T + T * 0.06, record.row * T + T * 0.05, T * 0.88, T * 0.88);
        }
        // The record that plays is out of its shelf: its sleeve stands by the deck, and its place is empty.
        for (const record of room.cells[side]) if (record?.chip.here) { brush.fillStyle = "#120d0b"; brush.fillRect(record.col * T + T * 0.04, record.row * T + T * 0.03, T * 0.92, T * 0.92); }
        // The records the host points at keep their light; the rest of the wall steps back.
        if (pointed.size) {
          brush.beginPath(); brush.rect(0, 0, board.pad.width, board.pad.height);
          for (const record of room.cells[side]) if (record && pointed.has(record)) brush.rect(record.col * T + T * 0.03, record.row * T + T * 0.02, T * 0.94, T * 0.94);
          brush.fillStyle = `rgba(6,6,14,${0.66 * lit})`; brush.fill("evenodd");
        }
        if (!side) {
          // The left wall stands in its own shade.
          brush.fillStyle = "rgba(10,12,26,0.2)"; brush.fillRect(0, 0, board.pad.width, board.pad.height);
        }
        // The shelves are darker toward the corner and toward the floor.
        const nook = brush.createLinearGradient(side ? 0 : board.pad.width, 0, side ? T * 2.2 : board.pad.width - T * 2.2, 0); nook.addColorStop(0, "rgba(6,6,16,0.45)"); nook.addColorStop(1, "rgba(6,6,16,0)");
        brush.fillStyle = nook; brush.fillRect(0, 0, board.pad.width, board.pad.height);
        const foot = brush.createLinearGradient(0, board.pad.height - T * 1.5, 0, board.pad.height); foot.addColorStop(0, "rgba(6,6,16,0)"); foot.addColorStop(1, "rgba(6,6,16,0.3)");
        brush.fillStyle = foot; brush.fillRect(0, 0, board.pad.width, board.pad.height);
        brush.restore();
      }
      furnish(s, "things");
      printed = 1 - ease(44, 120);
      // The room's own dim air lies over everything in it, and lets go close up, where a cover shows as it is.
      const air = look_.dim * (0.3 + 0.7 * printed);
      if (air > 0) {
        veil.width = scene.width; veil.height = scene.height;
        veilPen.globalCompositeOperation = "source-over"; veilPen.fillStyle = look_.ambient; veilPen.fillRect(0, 0, veil.width, veil.height);
        veilPen.globalCompositeOperation = "destination-in"; veilPen.drawImage(scene, 0, 0);
        brush.save(); brush.setTransform(1, 0, 0, 1, 0, 0); brush.globalCompositeOperation = "multiply"; brush.globalAlpha = air; brush.drawImage(veil, 0, 0); brush.restore();
      }
      // Light stays inside the room.
      brush.save(); brush.beginPath();
      [P(0, L, 0), P(0, L, H), P(0, 0, H), P(L, 0, H), P(L, 0, 0), P(L, L, 0)].forEach((p, i) => { if (i) brush.lineTo(p[0], p[1]); else brush.moveTo(p[0], p[1]); });
      brush.closePath(); brush.clip();
      furnish(s, "lights");
      brush.restore();
      };
      if (fading) {
        shown = from.room ?? null; paint();
        if (veil2.width !== scene.width || veil2.height !== scene.height) { veil2.width = scene.width; veil2.height = scene.height; }
        const keep = veil2.getContext("2d"); keep.clearRect(0, 0, veil2.width, veil2.height); keep.drawImage(scene, 0, 0);
        shown = undefined; paint();
        const raw = since / FADE; const mix = raw * raw * (3 - 2 * raw);
        brush.save(); brush.setTransform(1, 0, 0, 1, 0, 0); brush.globalAlpha = 1 - mix; brush.drawImage(veil2, 0, 0); brush.restore();
        apply();
      } else paint();
      if (print) {
        gl.viewport(0, 0, sheet.width, sheet.height);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scene);
        gl.uniform2f(print.u.room, sheet.width, sheet.height); gl.uniform1f(print.u.ratio, ratio); gl.uniform2f(print.u.view, view.x, view.y);
        { const m = L / TUNED; gl.uniform4f(print.u.shape, s * m, L / m, H / m, reachOut() / m); } gl.uniform1f(print.u.time, drift ? performance.now() / 1000 : 0); gl.uniform1f(print.u.pitch, PITCH); gl.uniform1f(print.u.print, printed); gl.uniform1f(print.u.dark, dark ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      // Over the print, sharp: the record that plays, the record under the pointer, and the groups' names.
      pen.setTransform(ratio, 0, 0, ratio, 0, 0);
      pen.clearRect(0, 0, box.width, box.height);
      if (!print) pen.drawImage(scene, 0, 0, box.width, box.height);
      const ring = (record, alpha, wide) => { const at = corners(record); pen.beginPath(); at.forEach((p, i) => { if (i) pen.lineTo(p[0], p[1]); else pen.moveTo(p[0], p[1]); }); pen.closePath(); pen.strokeStyle = `rgba(255,255,255,${alpha})`; pen.lineWidth = wide; pen.stroke(); };
      for (const record of records) if (record.chip.here && record.side !== undefined) ring(record, 0.95, 2);
      if (aimed && aimed.side !== undefined) ring(aimed, 0.7, 1.5);
      for (const record of pointed) {
        const active = state.pointed.active === record.chip.id;
        ring(record, (active ? 1 : 0.82) * lit, active ? 3.5 : 1.5);
      }
      // A chosen record comes out of its shelf and turns to face the listener before it opens.
      if (pull) {
        const raw = Math.min(1, (performance.now() - pull.at) / 240); const go = 1 - (1 - raw) ** 3;
        const from = corners(pull.record); const side = Math.max(s * 1.9, 132);
        const cx = (from[0][0] + from[2][0]) / 2; const cy = (from[0][1] + from[2][1]) / 2 - side * 0.12;
        const to = [[cx - side / 2, cy - side / 2], [cx + side / 2, cy - side / 2], [cx + side / 2, cy + side / 2], [cx - side / 2, cy + side / 2]];
        const [a, b, , d] = from.map((p, i) => [p[0] + (to[i][0] - p[0]) * go, p[1] + (to[i][1] - p[1]) * go]);
        const seen = pull.record.chip.cover ? picture(pull.record.chip.cover) : null;
        pen.save(); pen.transform(b[0] - a[0], b[1] - a[1], d[0] - a[0], d[1] - a[1], a[0], a[1]);
        pen.shadowColor = `rgba(0,0,0,${0.5 * go})`; pen.shadowBlur = 24 * go; pen.shadowOffsetY = 10 * go;
        pen.fillStyle = "#1a1512"; pen.fillRect(0, 0, 1, 1); pen.shadowColor = "transparent";
        if (seen) pen.drawImage(seen, 0, 0, 1, 1);
        pen.restore();
        if (raw >= 1) { const open_ = pull.record.chip.open; pull = null; open_?.(); } else apply();
      }
      const show = Math.min(1, Math.max(0, (90 - s) / 30));
      if (show > 0) {
        pen.textBaseline = "middle"; pen.textAlign = "center"; pen.font = `600 11px ${type}`; pen.letterSpacing = "2.2px";
        const set = [];
        for (const title of room.titles) {
          const [x, y0_] = title.side ? P(title.col, 0, top + CROWN) : P(0, L - title.col, top + CROWN); const y = y0_ - 16;
          const wide = pen.measureText(title.text).width + 20;
          if (x < wide / 2 + 6 || x > box.width - wide / 2 - 6 || y < PAD.top + 48 || y > box.height - 16) continue;
          // A name that would lie on one already set is left out; the larger groups come first.
          if (set.some((other) => Math.abs(other.x - x) < (other.wide + wide) / 2 + 6 && Math.abs(other.y - y) < 26)) continue;
          set.push({ x, y, wide });
          pen.globalAlpha = show * 0.82; pen.fillStyle = "rgb(12,14,17)";
          pen.beginPath(); pen.roundRect(x - wide / 2, y - 11, wide, 22, 11); pen.fill();
          pen.globalAlpha = show; pen.fillStyle = "rgba(255,255,255,0.92)"; pen.fillText(title.text, x + 1.1, y + 0.5);
        }
        pen.globalAlpha = 1; pen.letterSpacing = "0px"; pen.textAlign = "left";
      }
    }
    const apply = () => { if (!pending) pending = requestAnimationFrame(draw); };
    redraw = apply;
    new ResizeObserver(apply).observe(stage);
    // The wheel and the pinch both come closer and move away, round the place under the pointer.
    stage.addEventListener("wheel", (event) => {
      if (!view?.s || !room) return;
      event.preventDefault();
      travel = beforePicks = null;
      const box = stage.getBoundingClientRect();
      const px = event.clientX - box.left; const py = event.clientY - box.top;
      const s = Math.min(NEAR, Math.max(fit(box), view.s * Math.exp(-event.deltaY * (event.ctrlKey ? 0.012 : 0.0035))));
      view.x = px - (px - view.x) * (s / view.s); view.y = py - (py - view.y) * (s / view.s); view.s = s; view.moved = true;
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
    const drop = (event) => {
      window.removeEventListener("mousemove", haul); window.removeEventListener("mouseup", drop);
      const moved = drag?.moved; drag = null; stage.classList.remove("dragging");
      if (moved || event.type !== "mouseup" || event.button !== 0 || !stage.contains(event.target)) return;
      const hit = under(event);
      if (hit) { tag.hidden = true; pull = { record: hit, at: performance.now() }; apply(); }
      // A click on the bare room lets go of what the host pointed at.
      else if (state.pointed) onRelease();
    };
    // The move and the release are heard on the window, so a drag goes on past the room's edge.
    stage.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || drag) return;
      drag = { x: event.clientX, y: event.clientY, moved: false };
      window.addEventListener("mousemove", haul); window.addEventListener("mouseup", drop);
    });
    // The record at a place on the glass: the wall it is on, then its shelf and its place along it.
    const under = (event) => {
      if (!view?.s || !room) return null;
      const box = stage.getBoundingClientRect();
      const dx = (event.clientX - box.left - view.x) / view.s; const dy = (event.clientY - box.top - view.y) / view.s;
      const side = dx >= 0 ? 1 : 0; const along = Math.abs(dx);
      const row = Math.floor(BASE + room.rows - (along / 2 - dy)); const col = side ? Math.floor(along) : Math.floor(room.cols - along);
      if (col < 0 || row < 0 || col >= room.cols || row >= room.rows) return null;
      return room.cells[side][row * room.cols + col];
    };
    stage.addEventListener("mousemove", (event) => {
      if (drag?.moved) return;
      // The record under the pointer says what it is: its real cover with its name and its artist.
      const hit = under(event);
      stage.classList.toggle("aim", Boolean(hit));
      if (hit !== aimed) { aimed = hit; apply(); }
      if (!hit) { tag.hidden = true; return; }
      const box = stage.getBoundingClientRect();
      const words = make("span", "map-tag-words");
      words.append(make("strong", "", hit.chip.title), make("span", "", hit.chip.sub ?? ""));
      const parts = [words];
      if (hit.chip.cover) { const art = make("span", "tile-art"); drawCover(art, hit.chip.cover, "record"); parts.unshift(art); }
      tag.replaceChildren(...parts);
      const at = corners(hit);
      tag.style.left = `${Math.min(box.width - 150, Math.max(150, (at[2][0] + at[3][0]) / 2))}px`;
      tag.style.top = `${Math.min(box.height - 90, Math.max(at[2][1], at[3][1]) + 10)}px`;
      tag.hidden = false;
    });
    stage.addEventListener("mouseleave", () => { tag.hidden = true; if (aimed) { aimed = null; apply(); } });
    // Keep the canvases, shader and observer through searches, new picks and song changes.
    return (points, groups) => {
      const order = new Map(groups.map((group, at) => [group.id, at]));
      const previous = records;
      records = points.sort((a, b) => (order.get(a.group) ?? 99) - (order.get(b.group) ?? 99) || a.at.x - b.at.x || a.at.y - b.at.y)
        .flatMap((point) => point.chips.map((chip) => ({ chip, point })));
      if (previous.length !== records.length || records.some((record, i) => record.chip.cover !== previous[i].chip.cover)) {
        const wanted = new Set(records.map((record) => record.chip.cover));
        for (const url of pictures.keys()) if (!wanted.has(url)) pictures.delete(url);
        boards = null;
      }
      room = lay(groups);
      aimed = null;
      if (pull) {
        const hit = records.find((record) => record.point.key === pull.record.point.key && record.chip.id === pull.record.chip.id);
        pull = hit ? { ...pull, record: hit } : null;
      }
      tag.hidden = true;
      stage.classList.remove("aim");
      apply();
      return stage;
    };
  }
  function shop() {
    const { playlists } = library();
    const { albums, artists, made } = collection();
    const points = [];
    const point = (key, name_, group, chips, open_, extra = {}) => points.push({ key, name: name_, group, chips, open: open_, weight: 0.2, sub: "", room: artistRoom(chips.length), ...extra });
    const behind = new Map();
    const byName = new Map(artists.map((artist) => [told(artist.name), artist]));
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
    for (const held of behind.values()) {
      // An artist the library holds only albums of still gets a point, by the name on its albums.
      const artist = byName.get(told(held[0].artist)) ?? { id: `artist:${told(held[0].artist)}`, name: held[0].artist };
      const chips = held.map((each) => ({ id: each.id, title: each.name, sub: each.artist, cover: coverUrl(each.cover), open: () => open(each.id), here: each === playing }));
      known.push({ id: artist.id, albums: held.length });
      point(artist.id, artist.name, null, chips, () => open(artist.id),
        { weight: Math.sqrt(held.length / most), sub: artist.count ? songsLine(artist.count) : "", here: chips.some((chip) => chip.here) });
    }
    // The core's places are used as they are; an artist it has not told of yet is placed here by the same rule.
    const drawn = placeMusicMap(state.map ?? null, known);
    for (const each of points) { each.at = drawn.places[each.key]; each.group = drawn.members[each.key]; }
    // The listener's own things stand together in rows above the artists.
    const own = [];
    const mine = (key, name_, chip, open_) => own.push({ key, name: name_, group: "yours", chips: [{ ...chip, title: name_, open: open_ }], open: open_, weight: 0.2, sub: chip.sub, room: artistRoom(1) });
    const saved = playlists.find((playlist) => playlist.saved);
    if (saved) mine(`p:${saved.id}`, t()("saved"), { sub: songsLine(saved.count), cover: null }, () => open(saved.id));
    if (made?.count) mine(made.id, t()("madeByMoondog"), { sub: songsLine(made.count), cover: coverUrl(made.cover) }, () => open(made.id));
    for (const { kind, node } of children(null)) {
      if (draft?.key === `${kind === "folder" ? "f" : "p"}:${node.id}`) continue;
      const go = kind === "folder" ? () => stepInto(node.id) : () => open(node.id);
      mine(`${kind === "folder" ? "f" : "p"}:${node.id}`, node.name,
        { sub: kind === "folder" ? "" : songsLine(node.count), cover: kind === "folder" ? folderCovers(node.id)[0] ?? null : coverUrl(node.cover) }, go);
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
    if (points.length) {
      wall ??= map();
      nodes.push(wall(points, [{ id: "yours", name: "" }, ...groups.filter((group) => group.id !== "yours")]));
    }
    return nodes;
  }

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
    const focusedTile = document.activeElement?.closest?.(".tile");
    const focused = focusedTile?.dataset.key ?? null;
    const focusedForm = ["pin"].find((form) => focusedTile?.classList.contains(form)) ?? null;
    const folder = folderId ? actions.folderOf(folderId) : null;
    if (folderId && !folder) folderId = null;
    const { albums, artists } = collection();
    const matches = matchLibraryNames(query);
    const wanted = [];
    root.classList.toggle("mapped", !query && !folder);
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
    sections.replaceChildren(...drawn);
    for (const [key, entry] of tiles) if (!entry.node.isConnected) tiles.delete(key);
    // A search says it found nothing only once the core has answered for these words.
    const waiting = query && found.query !== query;
    empty.textContent = query ? t()("searchNothing", { query }) : t()("faceEmpty");
    empty.hidden = Boolean(drawn.length) || Boolean(waiting);
    if (focused) sections.querySelector(`.tile${focusedForm ? `.${focusedForm}` : ""}[data-key="${CSS.escape(focused)}"] button.tile-open`)?.focus({ preventScroll: true });
    if (!shown) { shown = true; scroller.scrollTop = scrolled; }
  }

  return {
    render,
    highlight(id) {
      if (!state.pointed || state.pointed.active === id) return;
      state.pointed.active = id;
      redraw();
    },
    release() {
      if (beforePicks) view = beforePicks;
      travel = beforePicks = null;
      redraw();
    },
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
