// The ledge borrows records from the bins. Nothing moves out of the collection.
import { make, name, icon, setIcon } from "./ui.mjs";
import { drawCover, menuKey, reconcile } from "./library-parts.mjs";

export const recordLabel = ({ chip }) => [chip.title, chip.sub].filter(Boolean).join(", ");

export function printSleeve() {
  const sleeve = make("span", "counter-sleeve");
  const cover = make("span", "counter-cover");
  const blank = make("span", "counter-print");
  const note = make("span", "counter-note");
  sleeve.append(cover, blank, note);
  let previous;
  return { sleeve, show({ chip }, message = "", now = true) {
    const glyph = chip.saved ? "saved" : !chip.opens ? "folder" : "record";
    if (previous?.url !== chip.cover || previous?.glyph !== glyph) {
      previous = { url: chip.cover, glyph };
      drawCover(cover, chip.cover, glyph, { now });
    }
    if (blank.textContent !== chip.title) blank.textContent = chip.title;
    note.hidden = !message;
    if (note.textContent !== message) note.replaceChildren(make("span", "", message));
  } };
}

const control = (style, glyph) => {
  const node = make("button", style);
  node.type = "button";
  if (glyph) node.append(icon(glyph));
  return node;
};

const capacity = 3;
const maxLayers = 7;
const pinKey = "moondog.library.pins";
function readPins(store) {
  try {
    const ids = JSON.parse(store.get(pinKey));
    if (Array.isArray(ids)) return [...new Set(ids.filter((id) => typeof id === "string"))].slice(0, capacity);
  } catch { /* An unreadable preference leaves the wall to the host. */ }
  return [];
}

export function recordShop({ store, t, search, inspect, onMenu, play }) {
  const node = make("div", "record-shop");
  const wall = make("div", "shop-wall");
  const ledge = make("div", "shop-ledge");
  const caption = make("div", "shop-caption");
  const line = make("em");
  const by = make("span");
  caption.append(line, by);
  wall.append(ledge, caption);
  const aisle = make("div", "shop-aisle");
  const row = make("div", "shop-row");
  const prev = control("shop-prev", "chevron");
  const next = control("shop-next", "chevron");
  aisle.append(prev, row, next);
  node.append(wall, aisle);

  const bins = new Map();
  let pins = readPins(store);
  let latest = [];
  let active, lastTurned;
  let albums = new Map();
  // Offscreen bins keep their place and keyboard controls, without fetching
  // eight covers per group just to show the first few groups.
  const inView = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const bin = bins.get(entry.target.dataset.group);
      if (bin?.root === entry.target && entry.isIntersecting) bin.paint();
    }
  }, { root: row });

  function pageButtons() {
    if (!row.clientWidth) return;
    prev.disabled = row.scrollLeft <= 1;
    next.disabled = row.scrollLeft + row.clientWidth >= row.scrollWidth - 1;
  }
  row.onscroll = pageButtons;
  new ResizeObserver(pageButtons).observe(row);
  prev.onclick = () => row.scrollBy({ left: -row.clientWidth });
  next.onclick = () => row.scrollBy({ left: row.clientWidth });

  function labelPin(pin, { key, chip }) {
    const pinned = pins.includes(key);
    name(pin, t()(pinned ? "unpin" : "pin") + " · " + chip.title);
    setIcon(pin, pinned ? "pin-filled" : "pin");
    pin.hidden = !chip.id || (!pinned && pins.length === capacity);
    pin.setAttribute("aria-pressed", String(pinned));
  }

  function togglePin({ key }) {
    pins = pins.includes(key) ? pins.filter((id) => id !== key) : [...pins, key];
    store.set(pinKey, JSON.stringify(pins));
  }

  function identify({ record, open, pin, start }) {
    const { chip } = record;
    name(open, recordLabel(record));
    labelPin(pin, record);
    start.hidden = !chip.opens || chip.playable === false;
    name(start, t()("play") + " · " + chip.title);
  }

  function tileFor(style) {
    const root = make("div", "shop-tile " + style);
    const open = control("shop-open");
    const pin = control("shop-pin", "pin");
    const start = control("shop-play", "play");
    const front = printSleeve();
    open.append(front.sleeve);
    root.append(open, pin, start);
    const tile = { root, open, pin, start, front };
    open.onclick = () => inspect(tile.record, open);
    start.onclick = () => play(tile.record.chip.opens);
    pin.onclick = () => {
      togglePin(tile.record);
      display();
      for (const bin of bins.values()) identify(bin);
      if (!pin.isConnected || pin.hidden) (bins.get(tile.record.group) ?? active)?.open.focus({ preventScroll: true });
    };
    open.oncontextmenu = (event) => { event.preventDefault(); void onMenu(tile.record, event); };
    open.onkeydown = (event) => { if (menuKey(event)) open.oncontextmenu(event); };
    return tile;
  }

  // Prefer a coherent group from the listener's own map. A recent reply takes
  // precedence over the map, but never displaces anything the listener pinned.
  const slots = [];
  function display() {
    const chosen = new Set(pins);
    for (const id of latest) if (chosen.size < capacity && albums.has(id)) chosen.add(id);
    const curated = chosen.size > pins.length;
    const candidates = [...bins.values()].filter((bin) => bin.items[0].chip.id);
    const featured = candidates.find((bin) => bin.items.length > capacity) ?? candidates[0];
    const add = (record) => {
      if (chosen.size < capacity && record.chip.cover) chosen.add(record.key);
    };
    for (const bin of new Set([featured, ...candidates])) {
      if (curated || !bin || chosen.size >= capacity) break;
      for (const record of bin.items) {
        if (!record.chip.here && record !== bin.items[0]) add(record);
        if (chosen.size >= capacity) break;
      }
    }
    if (!curated) for (const bin of candidates) add(bin.items[0]);
    const records = [...chosen].map((id) => albums.get(id)).filter(Boolean);
    wall.hidden = !records.length || (albums.size <= capacity && !pins.length && !curated);
    const same = records.every(({ group }) => group === featured?.id);
    const heading = pins.length ? t()("pinned") : curated ? t()("hostPick") : same ? featured?.title : t()("faceAlbums");
    line.textContent = heading ?? "";
    by.textContent = pins.length ? t()("library") : "Moondog";
    reconcile(ledge, records.map((record, index) => {
      const tile = slots[index] ??= tileFor("shop-feature");
      tile.record = record;
      tile.front.show(record);
      identify(tile);
      return tile.root;
    }));
  }

  function createBin(id) {
    const bin = tileFor("shop-bin");
    const tab = control("shop-tab");
    const label = make("span");
    tab.append(label);
    bin.root.prepend(tab);
    bin.root.dataset.group = id;
    const layers = [];
    let at = 0;
    function show(index, moving = true) {
      const { items } = bin;
      at = (index % items.length + items.length) % items.length;
      bin.record = items[at];
      identify(bin);
      if (moving) lastTurned = id;
      if (moving || bin.painted) bin.paint(moving);
    }
    bin.paint = (moving = false) => {
      bin.painted = true;
      const { items } = bin;
      for (let step = 1; step <= maxLayers; step++) {
        if (step >= items.length) { layers[step]?.sleeve.remove(); continue; }
        const layer = layers[step] ??= printSleeve();
        layer.sleeve.style.setProperty("--depth", step);
        layer.sleeve.style.zIndex = -step;
        layer.sleeve.setAttribute("aria-hidden", "true");
        layer.show(items[(at + step) % items.length], "", false);
        if (!layer.sleeve.parentNode) bin.open.append(layer.sleeve);
      }
      const { chip } = bin.record;
      bin.front.show(bin.record, chip.here ? t()("nowPlaying") : "");
      if (moving && items.length > 1 && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        bin.front.sleeve.animate([{ transform: "translateY(-3%) scale(.984)" }, { transform: "none" }], { duration: 155, easing: "ease-out" });
      }
    };
    inView.observe(bin.root);
    tab.onclick = () => inspect(bin.record, bin.open);
    bin.root.onfocusin = () => { active = bin; };
    let last = 0, distance = 0;
    bin.open.onwheel = (event) => {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || bin.items.length < 2) return;
      event.preventDefault();
      if (event.timeStamp - last > 160) distance = 0;
      last = event.timeStamp;
      distance += event.deltaMode ? event.deltaY * 24 : event.deltaY;
      if (Math.abs(distance) >= 65) { show(at + Math.sign(distance)); distance = 0; }
    };
    bin.open.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowDown") show(at + 1);
      else if (event.key === "ArrowUp") show(at - 1);
      else if (event.key === "Home") show(0);
      else if (event.key === "End") show(bin.items.length - 1);
      else return;
      event.preventDefault();
    });
    bin.id = id;
    bin.update = (title, items, key) => {
      bin.items = items;
      bin.title = title;
      label.textContent = title;
      name(tab, title + " · " + items.length);
      bin.root.style.setProperty("--layers", Math.min(items.length - 1, maxLayers));
      tab.style.setProperty("--letters", Math.max(1, Array.from(title).length));
      const initial = items.findIndex((record) => record.key === key);
      show(initial >= 0 ? initial : Math.max(0, items.findIndex((record) => record.chip.here)), false);
    };
    return bin;
  }

  node.onkeydown = (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const controls = [...node.querySelectorAll(".shop-open")].filter((item) => item.offsetWidth);
    const index = controls.indexOf(event.target);
    if (index < 0) return;
    if (event.key === "ArrowUp") search.focus();
    else if (event.key === "ArrowDown") active?.open.focus();
    else if (event.key === "ArrowLeft") controls[Math.max(0, index - 1)].focus();
    else if (event.key === "ArrowRight") controls[Math.min(controls.length - 1, index + 1)].focus();
    else return;
    event.preventDefault();
  };
  // The full-size view may visit several groups before the bins reappear.
  const pending = new Map();
  function last(id = lastTurned) {
    return pending.get(id) ?? bins.get(id)?.record.key;
  }
  function update(groups, contents, current, loaded) {
    if (current) lastTurned = current.group;
    albums = new Map();
    const old = new Map(bins);
    bins.clear();
    reconcile(row, groups.map(({ id, name: title }) => {
      const items = contents.get(id);
      const bin = old.get(id) ?? createBin(id);
      for (const record of items) if (record.chip.id) albums.set(record.key, record);
      bin.update(title, items, current?.group === id ? current.key : pending.get(id) ?? bin.record?.key);
      bins.set(id, bin);
      return bin.root;
    }));
    for (const [id, bin] of old) if (!bins.has(id)) inView.unobserve(bin.root);
    if (loaded && pins.some((key) => !albums.has(key))) {
      pins = pins.filter((key) => albums.has(key));
      store.set(pinKey, JSON.stringify(pins));
    }
    active = bins.get(current?.group ?? (pending.size ? lastTurned : active?.id)) ?? bins.values().next().value;
    pending.clear();
    display();
    requestAnimationFrame(pageButtons);
  }
  return {
    node, update, last, labelPin, togglePin, wall, aisle,
    front(id) { return bins.get(id)?.open; },
    follow({ group, key }) { lastTurned = group; pending.set(group, key); },
    remember(ids) { latest = ids; },
    browse() { (bins.get(lastTurned) ?? active)?.open.click(); },
    focus() { active?.open.focus(); },
  };
}
