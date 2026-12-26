// One album browser for the collection, search results and the host's picks.
import { albumSelectionRef, selectedAlbums } from "../../src/core/library-draft.mjs";
import { albumSleeves, matchLibraryNames } from "../../src/core/library-names.mjs";
import { albumTitle, coverUrl, drawCover, menuKey, reconcile } from "./library-parts.mjs";
import { blankRecord, icon, make, name, setIcon } from "./ui.mjs";
import { primaryModifier } from "./platform.mjs";

function button(style, glyph, action) {
  const node = make("button", style);
  node.type = "button";
  if (glyph) node.append(icon(glyph));
  node.addEventListener("click", action);
  return node;
}

export function albumBrowser({ state, t, store, open, actions, onNew, onSearch, onRelease, onPick, onSelection, onLocationChange, notice }) {
  const stage = make("section", "album-browser");
  const bar = make("div", "album-bar");
  const leading = make("div", "album-leading");
  const tools = make("div", "album-tools");
  const exit = button("tool album-exit", "chevron", () => onRelease());
  const add = button("tool face-add", "plus", onNew);
  const title = make("strong");
  const total = make("span", "album-total");
  const finder = make("label", "face-find");
  const search = make("input", "face-search");
  search.type = "search";
  search.maxLength = 200;
  search.spellcheck = false;
  const reset = button("tool album-reset", "close", () => { search.value = ""; filter(); search.focus(); });
  finder.append(icon("search", "icon face-search-mark"), search, reset);
  const order = button("tool album-order", "sort", () => {
    byArtist = !byArtist;
    store.set("moondog.albums.artist", String(byArtist));
    rebuild(0);
  });
  const view = button("tool album-view", "rows", () => {
    list = !list;
    store.set("moondog.albums.list", String(list));
    layout();
  });
  const sizing = make("div", "album-sizing");
  const size = make("input", "album-size");
  size.type = "range";
  size.min = "-4";
  size.max = "2";
  size.value = String(Number(store.get("moondog.albums.size")) || 0);
  const smaller = button("tool", "", () => resize(size.valueAsNumber - 1));
  const larger = button("tool", "", () => resize(size.valueAsNumber + 1));
  smaller.textContent = "−";
  larger.textContent = "+";
  sizing.append(smaller, size, larger);
  size.addEventListener("input", () => resize(size.valueAsNumber));
  size.addEventListener("dblclick", () => resize(0));
  const draw = button("tool album-draw", "moondog", pickAlbums);
  leading.append(exit, title);
  tools.append(draw, sizing, order, view, add);
  bar.append(leading, finder, tools);
  const pane = make("div", "album-pane");
  const sheet = make("div", "album-sheet");
  const empty = make("div", "album-empty");
  const start = make("div", "empty-actions");
  const scanWords = make("span");
  const rail = make("div", "album-rail");
  const results = make("div", "face-sections album-results");
  pane.append(sheet, results, empty);
  stage.append(bar, pane, rail);
  const tray = make("div", "album-tray");
  tray.hidden = true;
  stage.hidden = true;
  let list = store.get("moondog.albums.list") === "true";
  let byArtist = store.get("moondog.albums.artist") === "true";
  let source, locale, picks, items = [], chosen = [], anchor, previous, priorSearch;
  let columns = 1, pitch = 1, width = 0, position = 0, focused = 0;
  const rows = new Map();
  const index = new Map();
  const albumCount = (count) => count === 1 ? t()("oneAlbum") : t()("albumCount", { count });
  const label = (album) => [album.name, album.artist].filter(Boolean).join(" · ");
  const location = () => {
    if (chosen.length) return { ref: albumSelectionRef(chosen), label: chosen.length === 1 ? label(index.get(chosen[0])) : albumCount(chosen.length) };
    const context = picks && albumSelectionRef(items.map((album) => album.id));
    if (context) return { ref: context, label: t()("hostPick") };
    const q = search.value.trim();
    return q ? { ref: "search:" + q, label: "“" + q + "”" } : { ref: "library", label: t()("library") };
  };
  let waiting = false;
  function updateDraw() {
    draw.disabled = waiting || (!chosen.length && !items.length);
    name(draw, t()(picks && !chosen.length && !search.value ? "albumAgain" : "albumDraw"));
  }
  function renderSelection() {
    updateDraw();
    const nodes = chosen.map((id) => {
      const album = index.get(id);
      const remove = button("album-ref", "", () => select(id));
      drawCover(remove, coverUrl(album.cover), "record", { now: true, album: albumTitle(album), small: true });
      name(remove, t()("remove") + " · " + label(album));
      return remove;
    });
    if (nodes.length) {
      const clear = button("tool", "close", () => change([]));
      name(clear, t()("remove") + " · " + albumCount(chosen.length));
      const refs = make("div", "album-refs");
      refs.append(...nodes);
      tray.replaceChildren(refs, make("span", "album-chosen", chosen.length === 1 ? label(index.get(chosen[0])) : albumCount(chosen.length)), clear);
      refs.scrollLeft = refs.scrollWidth;
    } else tray.replaceChildren();
    tray.hidden = !nodes.length || stage.hidden;
    for (const tile of sheet.querySelectorAll(".album-item")) {
      tile.querySelector(".album-select").setAttribute("aria-pressed", String(chosen.includes(tile.dataset.album)));
    }
  }
  function pickAlbums() {
    // Another pick uses the original search or hand selection, not the last answer.
    const repeat = Boolean(picks && !chosen.length && !search.value && previous);
    const scope = repeat ? previous.scope : location();
    const selected = repeat ? previous.chosen : chosen;
    const matches = matchLibraryNames(repeat ? previous.query : search.value);
    const pool = selected.length ? selected.filter(id => index.has(id))
      : (repeat ? albumSleeves(source.filter(album => matches(album.name, album.artist))) : items).map(album => album.id);
    const fresh = repeat ? pool.filter(id => !state.pointed.ids.has(id)) : [];
    const candidates = fresh.length ? fresh : pool;
    // A page of possibilities for the host. Only its final picks appear on the wall.
    const sample = [];
    while (sample.length < 20 && candidates.length) {
      const at = Math.floor(Math.random() * candidates.length);
      sample.push(candidates[at]);
      candidates[at] = candidates.at(-1);
      candidates.pop();
    }
    if (sample.length) onPick(scope, sample, repeat);
  }
  function change(ids) {
    if (ids.length && !albumSelectionRef(ids)) { notice(t()("albumLimit")); return; }
    const before = location();
    chosen = ids;
    renderSelection();
    onSelection(before, location());
  }
  function select(id, range = false) {
    const start = items.findIndex((album) => album.id === anchor);
    const end = items.findIndex((album) => album.id === id);
    if (range && start >= 0 && end >= 0) {
      const between = items.slice(Math.min(start, end), Math.max(start, end) + 1);
      change([...new Set([...chosen, ...between.map((album) => album.id)])]);
    } else {
      change(chosen.includes(id) ? chosen.filter((key) => key !== id) : [...chosen, id]);
      anchor = id;
    }
  }
  // Albums that join the wall while it shows are printed onto it, one just after another. A folder being read brings
  // more of them every moment and each time the wall is drawn again, so a print goes on from where it was.
  // A sleeve with a cover waits as paper until the cover is there.
  const PRINT_MS = 640;
  const WAIT_MS = 5000;
  let joined = { ids: new Set(), until: 0 };
  let scanning = false;   // A folder was read into the empty wall, so what comes next joins it.
  const printing = new Map();   // Each album being printed: its turn, and when its print began.
  const over = ({ turn, begun }, now) => now - (begun ?? turn) > (begun === null ? WAIT_MS : PRINT_MS);
  function join(ids) {
    const now = performance.now();
    for (const [id, print] of printing) if (over(print, now)) printing.delete(id);
    joined = { ids, until: now + 300 };
  }
  /** The print an album's sleeve is in the middle of, or starts now. */
  function printOf(id) {
    const now = performance.now();
    if (!printing.has(id) && joined.ids.has(id) && now < joined.until) {
      const last = Math.max(now, ...Array.from(printing.values(), (print) => print.turn));
      printing.set(id, { turn: Math.min(now + 500, last + 28), begun: null });
    }
    const print = printing.get(id);
    return print && !over(print, now) ? print : null;
  }
  function begin(item, print) {
    const now = performance.now();
    print.begun ??= Math.max(now, print.turn);
    item.classList.remove("awaiting");
    item.style.setProperty("--print-from", `${Math.round(print.begun - now)}ms`);
  }
  function tile(album, at) {
    const item = make("div", "album-item");
    item.dataset.album = album.id;
    const print = printOf(album.id), cover = coverUrl(album.cover);
    const art = make("span", "album-art");
    // A cover about to be printed is hidden, and one put off until it is seen would never be read.
    drawCover(art, cover, "record", { now: Boolean(print), songs: album.count ?? null, name: album.id, album: albumTitle(album) });
    if (print) {
      item.classList.add("joining");
      if (cover && print.begun === null) {
        item.classList.add("awaiting");
        item.style.setProperty("--print-from", "0ms");
        for (const end of ["load", "error"]) art.firstChild.addEventListener(end, () => begin(item, print), { once: true });
      } else begin(item, print);
    }
    const words = make("span", "album-caption");
    words.append(make("strong", "", album.name), make("span", "", album.artist));
    const enter = button("album-open", "", (event) => {
      if (primaryModifier(event) || event.shiftKey) select(album.id, event.shiftKey);
      else { remember(); open(album.id); }
    });
    enter.append(art, words);
    enter.tabIndex = at === focused ? 0 : -1;
    if (sheet.classList.contains("compact")) name(enter, label(album));
    else enter.setAttribute("aria-label", label(album));
    function remember() {
      sheet.querySelector('.album-open[tabindex="0"]')?.setAttribute("tabindex", "-1");
      focused = at; enter.tabIndex = 0;
    }
    enter.addEventListener("focus", remember);
    const pick = button("album-select", "check", (event) => select(album.id, event.shiftKey));
    // Space on the cover selects, so the circle is no Tab stop: one per album would never let Tab out of the wall.
    pick.tabIndex = -1;
    pick.setAttribute("aria-pressed", String(chosen.includes(album.id)));
    name(pick, t()("albumAttach") + " · " + label(album));
    const more = (event) => { event.preventDefault(); void actions.playlistMenu(album, event, { gathered: true }); };
    item.addEventListener("contextmenu", more);
    enter.addEventListener("keydown", (event) => {
      if (menuKey(event)) return more(event);
      if (event.key === " ") { event.preventDefault(); select(album.id, event.shiftKey); return; }
      const next = { ArrowLeft: at - 1, ArrowRight: at + 1, ArrowUp: at - columns, ArrowDown: at + columns,
        Home: 0, End: items.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      if (next < 0) search.focus();
      else if (next >= items.length && results.firstChild) results.querySelector(".shelf-open, button.tile-open")?.focus();
      else focusAt(Math.min(next, items.length - 1));
    });
    item.append(enter, pick);
    return item;
  }
  function focusAt(at) {
    if (!items.length) return;
    const row = Math.floor(at / columns);
    const y = row * pitch;
    if (y < pane.scrollTop) pane.scrollTop = y;
    else if (y + pitch > pane.scrollTop + pane.clientHeight) pane.scrollTop = y + pitch - pane.clientHeight;
    position = pane.scrollTop / pitch * columns;
    paint();
    rows.get(row)?.children[at % columns]?.querySelector(".album-open")?.focus({ preventScroll: true });
  }
  function paint() {
    if (!pane.clientWidth || stage.hidden) return;
    const start = Math.max(0, Math.floor(pane.scrollTop / pitch) - 1);
    const stop = Math.min(Math.ceil(items.length / columns), Math.ceil((pane.scrollTop + pane.clientHeight) / pitch) + 1);
    const visible = [];
    for (let row = start; row < stop; row++) {
      let strip = rows.get(row);
      if (!strip) {
        strip = make("div", "album-strip");
        strip.style.top = row * pitch + "px";
        const from = row * columns;
        strip.append(...items.slice(from, from + columns).map((album, j) => tile(album, from + j)));
        rows.set(row, strip);
      }
      visible.push(strip);
    }
    for (const key of rows.keys()) if (key < start || key >= stop) rows.delete(key);
    reconcile(sheet, visible);
    if (visible.length && !sheet.querySelector('.album-open[tabindex="0"]')) {
      focused = start * columns;
      visible[0].querySelector(".album-open").tabIndex = 0;
    }
  }
  // Keep the same album at the top through a drag, even when it moves to a different column.
  let sizeAnchor, paneHeight;
  function resize(value) {
    if (!sizeAnchor || sizeAnchor.top !== pane.scrollTop) {
      const row = pane.scrollTop / pitch;
      sizeAnchor = { index: Math.floor(row) * columns, fraction: row % 1 };
    }
    size.value = String(value);
    store.set("moondog.albums.size", size.value);
    layout(position, false, sizeAnchor);
    sizeAnchor.top = pane.scrollTop;
  }

  function layout(at = position, retainFocus = true, pin = null) {
    sizeAnchor = pin;
    if (stage.hidden) return;
    const level = size.valueAsNumber;
    smaller.disabled = size.value === size.min;
    larger.disabled = size.value === size.max;
    const featured = Boolean(!list && picks && items.length && items.length <= 4);
    stage.classList.toggle("featured", featured);
    const compact = !list && !featured && level < -2;
    const artOnly = compact && level === -4;
    sheet.classList.toggle("compact", compact);
    sheet.classList.toggle("art-only", artOnly);
    paneHeight = pane.clientHeight;
    const sleeve = items.length === 1 ? 320 : 248;
    const room = Math.max(128, paneHeight - 94);
    const target = Math.min(room, Math.max(150, sleeve + level * 32));
    sheet.style.maxWidth = featured ? items.length * target + "px" : "";
    if (!sheet.clientWidth) return;
    const hasFocus = retainFocus && sheet.contains(document.activeElement);
    width = sheet.clientWidth;
    const narrow = width < 500;
    // Vary the column count before spacing so a larger size never makes a cover smaller.
    const normal = Math.floor((width + (narrow ? 14 : 20)) / (narrow ? 134 : 153));
    const shift = Math.round(level * Math.max(1, normal / 5));
    const limit = Math.max(1, Math.floor((width + 8) / 56));
    columns = list ? 1 : Math.min(limit, Math.max(1, normal - shift));
    if (featured) columns = Math.min(items.length, Math.max(1, Math.floor((width + 20) / 128)));
    const gap = featured ? 20 : Math.max(8, narrow ? 14 + level * 2 : 20 + level * 4);
    const listCover = level < -2 ? 40 + level * 4 : 44 + level * 6;
    const cover = list ? listCover : Math.ceil((width + gap) / columns - gap);
    const caption = artOnly ? gap : compact ? 34 : Math.max(57, 65 + level * 4);
    pitch = cover + (list ? 14 : caption);
    sheet.style.setProperty("--row-cover", cover + "px");
    stage.classList.toggle("as-list", list);
    sheet.style.setProperty("--columns", columns);
    sheet.style.setProperty("--gap", gap + "px");
    sheet.style.height = Math.ceil(items.length / columns) * pitch + "px";
    rows.clear();
    setIcon(view, list ? "grid" : "rows");
    name(view, t()(list ? "albumGrid" : "albumList"));
    pane.scrollTop = (pin ? Math.floor(pin.index / columns) + pin.fraction : at / columns) * pitch;
    position = pane.scrollTop / pitch * columns;
    paint();
    if (hasFocus && items.length) focusAt(Math.min(focused, items.length - 1));
  }
  pane.addEventListener("scroll", () => {
    if (!pane.clientWidth) return;
    position = pane.scrollTop / pitch * columns;
    paint();
  }, { passive: true });
  new ResizeObserver(() => {
    if (width !== sheet.clientWidth || (picks && paneHeight !== pane.clientHeight)) layout();
    else paint();
  }).observe(pane);

  function rebuild(at, keep) {
    const matches = matchLibraryNames(search.value.trim());
    items = albumSleeves((picks ? picks.map((id) => index.get(id)).filter(Boolean) : source).filter((album) => matches(album.name, album.artist)));
    const key = (album) => byArtist ? album.artist || album.name : album.name;
    if (!picks && byArtist) items.sort((a, b) => key(a).localeCompare(key(b)));
    const initials = new Map();
    items.forEach((album, i) => {
      // An accented letter stands with its plain one; a name in another script, a digit or a sign stands under #.
      const first = key(album).normalize("NFD")[0]?.toUpperCase();
      const letter = /^[A-Z]$/u.test(first) ? first : "#";
      if (first && !initials.has(letter)) initials.set(letter, i);
    });
    const stops = [...initials];
    rail.replaceChildren(...stops.map(([letter, i]) => {
      const jump = button("", "", () => { pane.scrollTop = Math.floor(i / columns) * pitch; paint(); focusAt(i); });
      jump.textContent = letter;
      return jump;
    }));
    rail.hidden = Boolean(picks || items.length < 60 || stops.length < 3);
    exit.hidden = !picks;
    title.hidden = !picks;
    name(add, t()("libraryNew"));
    title.textContent = t()("hostPick");
    total.textContent = items.length.toLocaleString();
    order.hidden = Boolean(picks);
    order.setAttribute("aria-pressed", String(byArtist));
    updateDraw();
    name(size, t()("albumSize"));
    name(smaller, t()("albumSmaller"));
    name(larger, t()("albumLarger"));
    name(order, t()(byArtist ? "faceAlbums" : "faceArtists"));
    name(exit, t()("backToLibrary"));
    name(reset, t()("clearSearch"));
    search.placeholder = t()(picks ? "albumFind" : "searchLibrary");
    search.setAttribute("aria-label", search.placeholder);
    reset.hidden = !search.value;
    empty.hidden = Boolean(items.length);
    onSearch(picks ? "" : search.value.trim());
    // A redraw leaves the empty library alone while one of its buttons has the focus.
    if (search.value) empty.replaceChildren(t()("searchNothing", { query: search.value }));
    else if (!items.length && !start.contains(document.activeElement)) {
      drawEmpty();
    }
    focused = keep ? Math.max(0, items.findIndex((album) => album.id === keep)) : 0;
    layout(at, false);
  }
  // A library with nothing in it yet offers what to do; while a music folder is read into it, a record is being cut.
  function drawEmpty() {
    const scan = state.musicScan;
    scanning ||= Boolean(scan);
    if (scan && !scanWords.isConnected) empty.replaceChildren(blankRecord({ cutting: true }), scanWords);
    if (scan) {
      const number = new Intl.NumberFormat(state.locale).format;
      scanWords.textContent = scan.total ? t()("musicFolderReading", { read: number(scan.read), total: number(scan.total) }) : t()("loading");
      return;
    }
    start.replaceChildren(...actions.starts());
    empty.replaceChildren(blankRecord(), t()("faceEmpty"), start);
  }
  function filter() {
    if (search.value && priorSearch === undefined) priorSearch = pane.scrollTop / pitch * columns;
    rebuild(search.value ? 0 : priorSearch ?? 0);
    if (!search.value) priorSearch = undefined;
    onLocationChange();
  }
  search.addEventListener("input", filter);
  search.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (items.length) focusAt(0);
      else results.querySelector(".shelf-open, button.tile-open")?.focus();
    }
    if (event.key === "Escape" && search.value) { event.preventDefault(); event.stopPropagation(); reset.click(); }
  });
  stage.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (chosen.length) change([]);
    else if (picks) onRelease();
    else return;
    event.preventDefault(); event.stopPropagation();
  });
  // The count stays beside Playlists too, where the wall itself is not drawn.
  function count(albums) { if (source !== albums) total.textContent = albums.length.toLocaleString(); }

  /** How far reading the music folders has come changed (state.musicScan). */
  function scanned() {
    if (!empty.hidden && !search.value) drawEmpty();
  }
  function update(albums) {
    const incoming = state.pointed?.records;
    // The scroll event that records the place comes a frame late, so a change while the wall scrolls would take it back.
    if (!stage.hidden && pane.clientWidth) position = pane.scrollTop / pitch * columns;
    stage.hidden = false;
    if (source === albums && incoming === picks && locale === state.locale) {
      tray.hidden = !chosen.length;
      if (width !== sheet.clientWidth) layout();
      else paint();
      return;
    }
    locale = state.locale;
    if (incoming && !picks) previous = { position, focused: items[focused]?.id, query: search.value, priorSearch, chosen, scope: location() };
    if (incoming && incoming !== picks) {
      search.value = "";
      priorSearch = undefined;
      chosen = [];
      anchor = undefined;
    }
    const restore = !incoming && picks && previous;
    if (restore) {
      chosen = restore.chosen.filter((id) => index.has(id));
      search.value = restore.query;
      priorSearch = restore.priorSearch;
      previous = null;
    }
    if (source !== albums) {
      const known = new Set(index.keys());
      if (source && incoming === picks && (known.size || scanning)) join(new Set(albums.map((album) => album.id).filter((id) => !known.has(id))));
      if (albums.length) scanning = false;
      source = albums;
      index.clear();
      for (const album of albums) index.set(album.id, album);
      chosen = chosen.filter((id) => index.has(id));
    }
    const at = restore ? restore.position : incoming !== picks ? 0 : position;
    const keep = restore ? restore.focused : incoming === picks ? items[focused]?.id : null;
    // An album saved elsewhere redraws the wall; the cover the listener is on keeps the focus, or the one now nearest.
    const active = document.activeElement;
    const held = incoming === picks && sheet.contains(active) ? active.closest(".album-item")?.dataset.album : null;
    const place = held ? items.findIndex((album) => album.id === held) : -1;
    picks = incoming;
    rebuild(at, keep);
    renderSelection();
    if (held) {
      const now = items.findIndex((album) => album.id === held);
      const index = now >= 0 ? now : Math.min(place, items.length - 1);
      const tile = rows.get(Math.floor(index / columns))?.children[index % columns];
      (tile?.querySelector(active.matches(".album-select") ? ".album-select" : ".album-open")
        ?? sheet.querySelector('.album-open[tabindex="0"]') ?? search).focus({ preventScroll: true });
    }
  }
  return {
    stage, leading, total, tray, update, scanned, count, search, location, results, pane, add,
    showMatches(nodes, waiting) {
      reconcile(results, nodes);
      empty.hidden = Boolean(items.length || nodes.length || waiting);
    },
    setQuery(value) {
      if (chosen.length) change([]);
      search.value = value;
      filter();
    },
    setWaiting(value) { waiting = value; updateDraw(); },
    get showingPicks() { return Boolean(picks && !chosen.length && !search.value); },
    resetSelection() {
      chosen = [];
      anchor = undefined;
      previous = null;
      renderSelection();
    },
    hide() { stage.hidden = true; tray.hidden = true; },
    focus() { (sheet.querySelector('.album-open[tabindex="0"]') ?? search).focus({ preventScroll: true }); },
    restore(ref, albums) {
      const ids = selectedAlbums(ref);
      if (!ids) return;
      update(albums);
      chosen = ids.filter((id) => index.has(id));
      priorSearch = undefined;
      search.value = "";
      rebuild(0);
      renderSelection();
      const at = items.findIndex((album) => album.id === chosen[0]);
      if (at >= 0) focusAt(at);
    },
  };
}
