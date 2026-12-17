// A second view of the same records as the listening room. Only the nine visible
// jackets own images. Turning a page keeps the common ones on the counter.
import { make, name, icon } from "./ui.mjs";
import { drawCover, menuKey, reconcile } from "./library-parts.mjs";

const wrap = (n, length) => (n % length + length) % length;
const button = (style, glyph) => {
  const node = make("button", style);
  node.type = "button";
  if (glyph) node.append(icon(glyph));
  return node;
};

export function recordCounter({ state, t, play, search, onRelease, onMenu, switchView }) {
  const picker = make("div", "counter-picker");
  const select = make("select", "counter-menu");
  const heading = make("span", "counter-heading");
  const count = make("span", "counter-count");
  const menu = make("label", "counter-choice");
  menu.append(heading, icon("chevron"), select);
  picker.append(menu, count);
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
  details.append(prev, now, caption, next);
  const ruler = make("div", "counter-ruler");
  const steps = make("div", "counter-steps");
  const range = make("input");
  range.type = "range"; range.min = "0"; range.step = "1";
  ruler.append(steps, range);
  fan.append(tabs, jackets);
  stage.append(fan, details, ruler);

  let all = []; let groups = []; let records = []; let at = 0; let filter = "";
  let picks = null; let beforePicks = null; let isRoom = false; let menuSign = "";
  let loaded = false;
  const visible = new Map();
  const selected = () => records[at];
  const choose = (key) => {
    const index = records.findIndex((record) => record.key === key);
    at = Math.max(0, index);
  };
  const label = (record) => [record.chip.title, record.chip.sub].filter(Boolean).join(", ");
  const open = () => selected()?.chip.open();
  const changeGroup = (id, keep = selected()?.key) => {
    filter = groups.some((group) => group.id === id) ? id : "";
    records = filter ? all.filter((item) => item.group === filter) : all;
    choose(keep);
    draw();
  };
  select.addEventListener("change", () => {
    const room = select.value === "room";
    if (!room) changeGroup(select.value);
    if (room !== isRoom) switchView(room);
  });

  const showTabs = () => {
    const current = groups.findIndex((group) => group.id === selected()?.group);
    const index = Math.max(0, current);
    // A short row cannot cover the bottoms of the two outer dividers.
    const wanted = records.length < 7 ? groups.slice(index, index + 1)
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
      tab.onclick = () => changeGroup(filter === group.id ? "" : group.id);
      return tab;
    });
    reconcile(tabs, nodes);
  };

  const jacket = () => {
    const node = button("counter-jacket");
    const sleeve = make("span", "counter-sleeve");
    const cover = make("span", "counter-cover");
    const blank = make("span", "counter-print");
    const note = make("span", "counter-note");
    sleeve.append(cover, blank, note);
    node.append(sleeve);
    node.tabIndex = -1;
    node.onclick = () => {
      const diff = Number(node.dataset.offset);
      if (diff) { turn(diff); stage.focus({ preventScroll: true }); }
      else open();
    };
    jackets.append(node);
    return { node, cover, blank, note, url: undefined };
  };
  const draw = () => {
    const current = selected();
    stage.classList.toggle("vacant", !current);
    const active = groups.find((group) => group.id === filter);
    heading.textContent = isRoom ? t()("listeningRoom") : active?.name ?? t()("allRecords");
    select.value = isRoom ? "room" : filter;
    count.hidden = isRoom || Boolean(filter);
    if (isRoom) return;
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
      const { node, cover, blank, note } = sleeve;
      if (sleeve.url !== chip.cover) {
        sleeve.url = chip.cover;
        drawCover(cover, chip.cover, chip.saved ? "saved" : !chip.opens ? "folder" : "record", { now: true });
      }
      node.dataset.offset = offset;
      node.setAttribute("aria-label", label(record));
      node.setAttribute("aria-current", String(offset === 0));
      const distance = Math.abs(offset);
      node.style.setProperty("--step", distance);
      node.style.setProperty("--direction", Math.sign(offset));
      node.style.setProperty("--tilt", [0, 1.4, -1.2, 0.8, -0.8][distance] * Math.sign(offset) + "deg");
      node.style.zIndex = 5 - distance;
      blank.textContent = chip.title;
      note.hidden = Boolean(offset);
      if (!offset) {
        const text = state.pointed?.ids.has(chip.id) ? t()("hostPick") : chip.here ? t()("nowPlaying")
          : chip.line?.counted || chip.sub;
        note.replaceChildren(make("span", "", text));
        note.hidden = !note.textContent;
      }
    }
    for (const [key, { node }] of visible) if (!seen.has(key)) { node.remove(); visible.delete(key); }
    if (!current) return;
    const { chip } = current;
    if (title.textContent !== chip.title) title.textContent = chip.title;
    if (credit.textContent !== chip.sub) credit.textContent = chip.sub;
    caption.title = label(current);
    name(now, t()("play") + " · " + chip.title);
    now.hidden = !chip.opens || chip.playable === false;
    prev.disabled = next.disabled = range.disabled = records.length < 2;
    range.max = records.length - 1; range.value = at;
    range.setAttribute("aria-valuetext", label(current));
    const ticks = Math.min(27, records.length);
    if (ticks !== steps.childElementCount) steps.replaceChildren(...Array.from({ length: ticks }, () => make("i")));
    ruler.hidden = records.length < 2;
  };
  const turn = (by) => {
    if (records.length <= 1) return;
    at = wrap(at + by, records.length);
    draw();
  };
  prev.onclick = () => turn(-1); next.onclick = () => turn(1);
  caption.onclick = open;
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
    filter = ""; records = all; at = index; draw();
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
    const bins = new Map(names.map(({ id }) => [id, []]));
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
    if (!bins.get(filter)?.length) filter = "";
    const options = [["", t()("allRecords")], ...groups.map((group) => [group.id, group.name]), ["room", t()("listeningRoom")]];
    const nextMenu = JSON.stringify(options);
    if (menuSign !== nextMenu) {
      menuSign = nextMenu;
      select.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
    }
    select.setAttribute("aria-label", t()("library"));
    stage.setAttribute("aria-label", t()("library"));
    range.setAttribute("aria-label", t()("allRecords"));
    name(prev, t()("previous")); name(next, t()("next"));
    records = filter ? bins.get(filter) : all;
    choose(records.some((record) => record.key === key) ? key : records.find((record) => record.chip.here)?.key);
    if (!isRoom && state.pointed && picks !== state.pointed) {
      picks = state.pointed;
      beforePicks ??= { filter, key: selected()?.key };
      highlight(picks.active || picks.records[0]);
    }
    draw();
  }
  return { stage, picker, update, highlight, restore, release, sleep() { drag = null; } };
}
