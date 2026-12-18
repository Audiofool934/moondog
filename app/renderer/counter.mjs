// The shop, an open bin and the listening room share one collection.
import { printSleeve, recordLabel as label, recordShop } from "./record-shop.mjs";
import { make, name, icon, setIcon } from "./ui.mjs";
import { reduced } from "./halftone.mjs";
import { menuKey, reconcile } from "./library-parts.mjs";

const wrap = (n, length) => (n % length + length) % length;
const button = (style, glyph) => {
  const node = make("button", style);
  node.type = "button";
  if (glyph) node.append(icon(glyph));
  return node;
};

// The index only changes which records are in reach.
function libraryIndex(trigger, choose) {
  const menu = make("div", "counter-menu");
  menu.id = "library-index";
  menu.popover = "auto";
  menu.setAttribute("role", "menu");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", menu.id);
  trigger.popoverTargetElement = menu;
  let signature, prefix = "", lastKey = 0;
  function update(entries, title) {
    menu.setAttribute("aria-label", title);
    const next = JSON.stringify(entries);
    if (next === signature) return;
    signature = next;
    const focused = menu.contains(document.activeElement) ? document.activeElement.dataset.view : null;
    menu.replaceChildren(...entries.map(([id, text, glyph, total]) => {
      const item = button("counter-entry");
      item.dataset.view = id;
      item.tabIndex = -1;
      item.setAttribute("role", "menuitemradio");
      item.append(icon("check"), make("span", "", text));
      if (glyph) item.append(icon(glyph));
      else item.append(make("small", "", total));
      item.onclick = () => { menu.hidePopover(); choose(id); };
      if (!glyph) item.title = text;
      return item;
    }));
    if (focused != null) ([...menu.children].find((item) => item.dataset.view === focused) ?? menu.firstElementChild).focus();
  }
  const select = (id) => {
    if (menu.querySelector('[aria-checked="true"]')?.dataset.view === id) return;
    for (const item of menu.children) {
      item.autofocus = item.dataset.view === id;
      item.setAttribute("aria-checked", String(item.autofocus));
    }
  };
  function position() {
    const box = trigger.getBoundingClientRect();
    const right = box.left > innerWidth / 2;
    menu.style.left = right ? "auto" : Math.max(8, box.left - 6) + "px";
    menu.style.right = right ? Math.max(8, innerWidth - box.right - 6) + "px" : "auto";
    menu.style.top = box.bottom + 5 + "px";
  }
  menu.onbeforetoggle = ({ newState }) => {
    const open = newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      prefix = "";
      position();
      window.addEventListener("resize", position);
    } else window.removeEventListener("resize", position);
  };
  trigger.onkeydown = (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!menu.matches(":popover-open")) trigger.click();
  };
  menu.onkeydown = (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const items = [...menu.children];
    const index = items.indexOf(event.target);
    let next;
    if (event.key === "Escape" || event.key === "Tab") {
      menu.hidePopover();
      trigger.focus();
      if (event.key === "Tab") return;
    } else if (event.key === "Home") next = items[0];
    else if (event.key === "End") next = items.at(-1);
    else if (event.key === "ArrowDown") next = items[wrap(index + 1, items.length)];
    else if (event.key === "ArrowUp") next = items[wrap(index - 1, items.length)];
    else if (event.key.length === 1 && event.key !== " ") {
      prefix = (event.timeStamp - lastKey < 600 ? prefix : "") + event.key.toLocaleLowerCase();
      lastKey = event.timeStamp;
      next = items.find((item) => item.querySelector("span").textContent.toLocaleLowerCase().startsWith(prefix));
    } else return;
    event.preventDefault(); event.stopPropagation();
    next?.focus();
  };
  return { menu, update, select };
}

export function recordCounter({ state, t, store, play, search, onRelease, onMenu, switchView }) {
  const picker = make("div", "counter-picker");
  const heading = make("span", "counter-heading");
  const count = make("span", "counter-count");
  const menu = button("counter-choice");
  menu.append(heading, icon("chevron"));
  const index = libraryIndex(menu, navigate);
  const zoom = button("counter-zoom", "expand");
  const back = button("counter-back", "chevron");
  picker.append(back, menu, count, index.menu);
  const stage = make("section", "counter");
  stage.tabIndex = -1;
  const fan = make("div", "counter-fan");
  const tabs = make("div", "counter-tabs");
  const jackets = make("div", "counter-jackets");
  const details = make("div", "counter-details");
  const prev = button("counter-prev", "chevron");
  const next = button("counter-next", "chevron");
  const now = button("counter-play", "play");
  const title = make("strong"); const credit = make("span");
  const caption = button("counter-caption");
  caption.setAttribute("aria-live", "polite"); caption.setAttribute("aria-atomic", "true");
  caption.append(title, credit);
  const pin = button("counter-pin", "pin");
  details.append(prev, now, caption, pin, next);
  const ruler = make("div", "counter-ruler");
  const range = make("input");
  range.type = "range"; range.min = "0"; range.step = "1";
  ruler.append(range);
  fan.append(tabs, jackets);
  // Carry the front sleeve between the bin and the open fan. Only the cover
  // moves, so the controls and their hit targets stay where they belong.
  const carry = (from, to) => {
    if (!from?.width || !to || reduced()) return;
    const box = to.getBoundingClientRect();
    if (!box.width || box.right < 0 || box.left > innerWidth) return;
    const dx = from.left - box.left + (from.width - box.width) / 2;
    const dy = from.top - box.top + (from.height - box.height) / 2;
    to.querySelector(".counter-sleeve").animate([
      { transform: `translate(${dx}px, ${dy}px) scale(${from.width / box.width})` },
      { transform: "none" },
    ], { duration: 265, easing: "cubic-bezier(.2,.72,.2,1)" });
  };
  const shop = recordShop({ store, t, play, search, onMenu, inspect(record, source) {
    const from = source.getBoundingClientRect();
    changeGroup(record.group, record.key);
    carry(from, visible.get(record.key)?.node);
    stage.focus({ preventScroll: true });
  } });
  stage.append(shop.node, fan, details, ruler);

  let bins = new Map();
  let all = []; let groups = []; let records = []; let at = 0; let filter = "";
  let picks = null; let beforePicks = null; let isRoom = false;
  let loaded = false;
  const visible = new Map();
  const selected = () => records[at];
  const choose = (key) => {
    const index = records.findIndex((record) => record.key === key);
    at = Math.max(0, index);
  };
  const open = () => selected()?.chip.open();
  const changeGroup = (id, keep = selected()?.key, returning = false) => {
    filter = id === "all" || groups.some((group) => group.id === id) ? id : "";
    records = bins.get(filter) ?? all;
    choose(keep);
    draw(returning ? selected() : null);
  };
  const focus = () => {
    if (shop.node.hidden) stage.focus({ preventScroll: true });
    else shop.focus();
  };
  const enter = () => {
    if (filter && selected() && !state.pointed) shop.follow(selected());
    const key = filter ? selected()?.key : shop.last();
    switchView(true, state.pointed ? null : key);
  };
  zoom.onclick = () => isRoom ? back.click() : enter();
  back.onclick = () => {
    if (isRoom) switchView(false);
    else {
      const record = selected();
      const from = visible.get(record?.key)?.node.getBoundingClientRect();
      changeGroup("", record?.key, true);
      carry(from, shop.front(record?.group));
    }
    focus();
  };
  function navigate(choice) {
    const returning = !choice && Boolean(filter) && !state.pointed;
    if (!choice && state.pointed) onRelease();
    const prior = selected();
    if (filter && prior && !state.pointed) shop.follow(prior);
    const keep = choice && choice !== "all" ? shop.last(choice) : filter ? prior?.key : shop.last();
    changeGroup(choice, keep ?? prior?.key, returning && !isRoom);
    if (isRoom) switchView(false);
    focus();
  }

  const showTabs = () => {
    const current = groups.findIndex((group) => group.id === selected()?.group);
    const index = Math.max(0, current);
    // A short row cannot cover the bottoms of the two outer dividers.
    const wanted = filter !== "all" || records.length < 7 ? groups.slice(index, index + 1)
      : groups.length >= 3 ? [-1, 0, 1].map((d) => groups[wrap(index + d, groups.length)]) : groups;
    tabs.style.setProperty("--reach", Math.min(4, Math.floor((records.length - 1) / 2)));
    const existing = [...tabs.children];
    const nodes = wanted.map((group, i) => {
      const tab = existing.find((node) => node.dataset.group === group.id) ?? button("counter-tab");
      tab.dataset.group = group.id;
      if (tab.textContent !== group.name) tab.replaceChildren(make("span", "", group.name));
      tab.title = group.name;
      tab.style.setProperty("--place", wanted.length === 2 ? (i ? 0.75 : -0.75) : i - (wanted.length - 1) / 2);
      tab.setAttribute("aria-current", String(group.id === selected()?.group));
      tab.setAttribute("aria-pressed", String(group.id === filter));
      tab.onclick = () => filter === group.id && !state.pointed ? back.click() : changeGroup(filter === group.id ? "all" : group.id);
      return tab;
    });
    reconcile(tabs, nodes);
  };

  const jacket = () => {
    const node = button("counter-jacket");
    const { sleeve, show } = printSleeve();
    node.append(sleeve);
    node.tabIndex = -1;
    node.onclick = () => {
      const diff = Number(node.dataset.offset);
      if (diff) { turn(diff); stage.focus({ preventScroll: true }); }
      else open();
    };
    jackets.append(node);
    return { node, show };
  };
  const draw = (returned) => {
    const current = selected();
    stage.classList.toggle("vacant", !current);
    stage.inert = isRoom;
    stage.classList.toggle("distant", isRoom);
    const active = groups.find((group) => group.id === filter);
    const overview = isRoom || (!filter && !state.pointed);
    heading.textContent = overview ? t()("library") : active?.name ?? t()("allRecords");
    picker.classList.toggle("overview", overview);
    setIcon(menu, overview ? "library" : "chevron");
    back.hidden = overview || Boolean(state.pointed);
    setIcon(zoom, isRoom ? "restore" : "expand");
    name(zoom, t()(isRoom ? "back" : "listeningRoom"));
    name(menu, heading.textContent);
    name(back, t()("back"));
    index.select(overview ? "" : filter);
    count.hidden = isRoom || filter !== "all";
    shop.node.hidden = !overview;
    fan.hidden = details.hidden = ruler.hidden = overview;
    if (overview) {
      shop.update(groups, bins, returned, loaded);
      return;
    }
    showTabs();
    const seen = new Set();
    const left = Math.min(4, Math.floor((records.length - 1) / 2));
    const right = Math.min(4, records.length - left - 1);
    for (let offset = -left; offset <= right && current; offset += 1) {
      const record = records[wrap(at + offset, records.length)];
      const { chip, key } = record;
      seen.add(key);
      if (!visible.has(key)) visible.set(key, jacket());
      const sleeve = visible.get(key);
      const { node } = sleeve;
      node.dataset.offset = offset;
      node.setAttribute("aria-label", label(record));
      node.setAttribute("aria-current", String(offset === 0));
      const distance = Math.abs(offset);
      node.style.setProperty("--step", distance);
      node.style.setProperty("--direction", Math.sign(offset));
      node.style.setProperty("--tilt", [0, 1.4, -1.2, 0.8, -0.8][distance] * Math.sign(offset) + "deg");
      node.style.zIndex = 5 - distance;
      sleeve.show(record, offset ? "" : state.pointed?.ids.has(chip.id) ? t()("hostPick") : chip.here ? t()("nowPlaying") : "");
    }
    for (const [key, { node }] of visible) if (!seen.has(key)) { node.remove(); visible.delete(key); }
    if (!current) return;
    const { chip } = current;
    if (title.textContent !== chip.title) title.textContent = chip.title;
    if (credit.textContent !== chip.sub) credit.textContent = chip.sub;
    caption.title = label(current);
    shop.labelPin(pin, current);
    name(now, t()("play") + " · " + chip.title);
    now.hidden = !chip.opens || chip.playable === false;
    prev.disabled = next.disabled = range.disabled = records.length < 2;
    range.max = records.length - 1; range.value = at;
    range.setAttribute("aria-valuetext", label(current));
    ruler.hidden = records.length < 2;
  };
  const turn = (by) => {
    if (records.length <= 1) return;
    at = wrap(at + by, records.length);
    draw();
  };
  prev.onclick = () => turn(-1); next.onclick = () => turn(1);
  caption.onclick = open;
  pin.onclick = () => {
    shop.togglePin(selected());
    shop.labelPin(pin, selected());
  };
  const optionsFor = (event) => {
    const offset = Number(event.target.closest(".counter-jacket")?.dataset.offset ?? 0);
    event.preventDefault();
    void onMenu(records[wrap(at + offset, records.length)], event);
  };
  jackets.oncontextmenu = caption.oncontextmenu = optionsFor;
  now.onclick = () => { const chip = selected()?.chip; if (chip?.opens && chip.playable !== false) play(chip.opens); };
  range.oninput = () => { at = range.valueAsNumber; draw(); };
  stage.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !records.length) return;
    if (!shop.node.hidden) {
      if (event.target === stage && ["ArrowRight", "ArrowDown", "Enter"].includes(event.key)) {
        event.preventDefault(); shop.focus();
      } else if (event.target === stage && event.key === "ArrowUp") search.focus();
      return;
    }
    if (event.key === "Escape" && !back.hidden) {
      event.preventDefault(); event.stopPropagation(); back.click(); return;
    }
    if (menuKey(event)) optionsFor(event);
    else if (event.key === "Escape" && release()) event.stopPropagation();
    else if (event.target === range) return;
    else if (event.key === "ArrowUp") search.focus();
    else if (event.key === "ArrowLeft") turn(-1);
    else if (event.key === "ArrowRight") turn(1);
    else if (event.key === "Home" || event.key === "End") { at = event.key === "Home" ? 0 : records.length - 1; draw(); }
    else if (event.target === stage && event.key === "Enter") open();
    else return;
    event.preventDefault();
  });

  // One step per wheel notch, or per short sweep on a trackpad. A wheel over the
  // composer or a list of picks still belongs to that surface.
  let last = 0; let distance = 0;
  fan.addEventListener("wheel", (event) => {
    if (event.ctrlKey || records.length < 2) return;
    event.preventDefault();
    if (event.timeStamp - last > 160) distance = 0;
    last = event.timeStamp;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    distance += event.deltaMode ? delta * 24 : delta;
    if (Math.abs(distance) >= 65) { turn(Math.sign(distance)); distance = 0; }
  }, { passive: false });
  let drag = null;
  jackets.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    drag = { x: event.clientX, start: at, moved: false };
  };
  jackets.onpointermove = (event) => {
    if (!drag || !event.buttons || !records.length) return;
    const dx = event.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 6) return;
    if (!drag.moved) jackets.setPointerCapture(event.pointerId);
    drag.moved = true;
    const index = wrap(drag.start - Math.round(dx / Math.max(32, fan.clientWidth * 0.078)), records.length);
    if (index !== at) { at = index; draw(); }
  };
  jackets.onpointerup = jackets.onpointercancel = jackets.onlostpointercapture = () => { drag = null; };

  const release = () => {
    if (!state.pointed) return false;
    onRelease();
    return true;
  };
  fan.addEventListener("click", (event) => { if (event.target === fan) release(); });
  const highlight = (id) => {
    if (!id) return;
    const index = all.findIndex((record) => record.chip.id === id);
    if (index < 0) return;
    filter = "all"; records = all; at = index; draw();
  };
  const restore = () => {
    if (beforePicks) changeGroup(beforePicks.filter, beforePicks.key);
    beforePicks = picks = null;
  };
  function update(points, names, room) {
    isRoom = room;
    // On launch the playlists arrive ahead of the albums. Wait for both before keeping our place.
    const key = loaded ? selected()?.key : null;
    loaded = Boolean(state.collection);
    bins = new Map(names.map(({ id }) => [id, []]));
    let albums = 0;
    for (const { key: point, chips, group } of points) {
      if (!bins.has(group)) bins.set(group, []);
      for (const chip of chips) {
        if (chip.id) albums += 1;
        bins.get(group).push({ group, chip, key: chip.id ?? point });
      }
    }
    count.textContent = albums === 1 ? t()("oneAlbum") : t()("albumCount", { count: albums });
    all = [...bins.values()].flat();
    groups = names.filter(({ id }) => bins.get(id).length).map((group) => group.name ? group : { ...group, name: t()("faceAlbums") });
    if (filter !== "all" && !bins.get(filter)?.length) filter = "";
    index.update([["", t()("library"), "library"],
      ["all", t()("allRecords"), "record"], ...groups.map((group) => [group.id, group.name, null, bins.get(group.id).length])], t()("library"));
    stage.setAttribute("aria-label", t()("library"));
    range.setAttribute("aria-label", t()("allRecords"));
    name(prev, t()("previous")); name(next, t()("next"));
    records = bins.get(filter) ?? all;
    choose(records.some((record) => record.key === key) ? key : records.find((record) => record.chip.here)?.key);
    if (!isRoom && state.pointed && picks !== state.pointed) {
      picks = state.pointed;
      shop.remember(picks.records);
      beforePicks ??= { filter, key: selected()?.key };
      highlight(picks.active || picks.records[0]);
    }
    draw();
  }
  function follow(key) {
    if (state.pointed) return;
    const record = all.find((item) => item.key === key);
    if (!record) return;
    shop.follow(record);
    if (filter) changeGroup(filter === "all" ? filter : record.group, key);
  }
  function step(out, target) {
    if (isRoom) {
      if (!out) back.click();
    } else if (out) {
      if (shop.node.hidden && !state.pointed) back.click();
      else enter();
    } else if (!shop.node.hidden) {
      const tile = target.closest(".shop-tile") ?? document.activeElement.closest(".shop-tile");
      if (tile) tile.querySelector(".shop-open").click();
      else shop.browse();
    }
  }
  return { stage, picker, back, zoom, step, display: shop.node, wall: shop.wall, aisle: shop.aisle,
    follow, update, highlight, restore, release,
    closeMenu() { index.menu.hidePopover(); },
    sleep() { drag = null; },
  };
}
