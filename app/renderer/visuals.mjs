// What the full window can show: the record and the scenes, and copies of the scenes the listener has adjusted and kept.
// The listener ticks which of them stand in the window's corner; the rest stay in Settings › Visuals, so however many
// there are, the corner stays short. Each can be adjusted within fixed steps, and no step lets anything move fast, repeat
// or pulse. All of it is kept in the window's own storage; the one on show is kept by full-window.mjs.
import { grooveColours } from "./mood.mjs";

const KEY = "moondog.visuals";
/** The most the corner holds. */
export const MOST = 6;
const MOST_OWN = 12;
const LONGEST = 40;
const KINDS = ["record", "hills", "stars", "signal", "sleeve", "water"];
const FIRST = ["record", "hills", "stars", "water"];

/** What each can be adjusted by, and the steps of each, as Settings and the full window's panel offer them. */
export const STEPS = Object.freeze({ wear: [0, 0.3, 0.6, 1], grain: [0, 1, 2, 3], lines: [0.8, 1, 1.6], answer: [0, 0.5, 1], colour: ["album", "ink", "own"] });
const AS_DESIGNED = Object.freeze({ wear: 0.6, grain: 0, lines: 1, answer: 1, colour: "album", own: "#C97B4A" });
export const adjustable = (kind) => (kind === "record" ? ["wear"] : ["grain", "lines", "answer", "colour"]);

const HEX = /^#[0-9a-f]{6}$/iu;
// Only what is on offer is taken, so a value from elsewhere or an older window can't do anything a step doesn't.
function taken(kind, value) {
  const kept = {};
  for (const name of adjustable(kind)) if (STEPS[name].includes(value?.[name])) kept[name] = value[name];
  if (kind !== "record" && HEX.test(value?.own)) kept.own = value.own;
  return kept;
}

/** One colour as the three a scene is drawn in, as light or dark as the cover's would be, so it can be seen on any ground. */
export function ownColours(hex, dark) {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  const high = Math.max(r, g, b), low = Math.min(r, g, b), apart = high - low, l = (high + low) / 2;
  const h = !apart ? 0 : high === r ? ((g - b) / apart + 6) % 6 : high === g ? (b - r) / apart + 2 : (r - g) / apart + 4;
  const s = apart ? apart / (1 - Math.abs(2 * l - 1)) : 0;
  return grooveColours([l, l - 0.25, l + 0.25].map((each) => ({ h: h * 60, s, l: Math.min(1, Math.max(0, each)) })), dark);
}

/** `chosen` is what the full window showed before the corner could be chosen, which keeps its place there. */
export function createVisuals({ store, chosen = null }) {
  let saved = null;
  try { saved = JSON.parse(store.get(KEY)); } catch { /* Read as nothing kept. */ }
  const adjusted = Object.fromEntries(KINDS.map((kind) => [kind, taken(kind, saved?.adjusted?.[kind])]));
  const seen = new Set();
  let own = (Array.isArray(saved?.own) ? saved.own : []).filter((each) => {
    const good = /^own-\d+$/u.test(each?.id) && !seen.has(each.id) && KINDS.includes(each.kind) && each.kind !== "record" && typeof each.name === "string" && each.name.trim();
    seen.add(each?.id);
    return good;
  }).slice(0, MOST_OWN).map((each) => ({ id: each.id, kind: each.kind, name: each.name.trim().slice(0, LONGEST), ...taken(each.kind, each) }));
  const has = (id) => KINDS.includes(id) || own.some((each) => each.id === id);
  let corner = Array.isArray(saved?.corner) ? [...new Set(saved.corner)].filter(has).slice(0, MOST) : [...FIRST, ...(KINDS.includes(chosen) && !FIRST.includes(chosen) ? [chosen] : [])];
  if (!corner.length) corner = [...FIRST];

  const listeners = new Set();
  function keep() {
    store.set(KEY, JSON.stringify({ corner, adjusted, own }));
    for (const tell of listeners) tell();
  }
  const visuals = {
    /** All of them, Moondog's first: { id, kind, name, mine } and the values it is drawn with. `name` is only on the listener's own. */
    all: () => [...KINDS.map((kind) => ({ ...AS_DESIGNED, ...adjusted[kind], id: kind, kind, mine: false })), ...own.map((each) => ({ ...AS_DESIGNED, ...each, mine: true }))],
    has,
    get: (id) => visuals.all().find((each) => each.id === id) ?? visuals.get("record"),
    ticked: (id) => corner.includes(id),
    /** What the corner shows: those ticked, and the one on show wherever it was chosen. */
    corner: (shown) => visuals.all().filter(({ id }) => corner.includes(id) || id === shown),
    /** Ticks or unticks one. Returns "full" or "last" where it can't. */
    tick(id) {
      if (!has(id)) return null;
      if (corner.includes(id)) {
        if (corner.length === 1) return "last";
        corner = corner.filter((each) => each !== id);
      } else {
        if (corner.length >= MOST) return "full";
        corner = [...corner, id];
      }
      keep();
      return null;
    },
    adjust(id, change) {
      const mine = own.find((each) => each.id === id);
      if (mine) Object.assign(mine, taken(mine.kind, change));
      else if (KINDS.includes(id)) Object.assign(adjusted[id], taken(id, change));
      else return;
      keep();
    },
    changed: (id) => !own.some((each) => each.id === id) && Object.entries(adjusted[id] ?? {}).some(([name, value]) => value !== AS_DESIGNED[name] && (name !== "own" || adjusted[id].colour === "own")),
    restore(id) { if (adjusted[id]) { adjusted[id] = {}; keep(); } },
    get room() { return own.length < MOST_OWN; },
    /** Keeps a scene as it is now under a name of its own, and gives Moondog's its design back. Returns the copy's id. */
    copy(id, name) {
      const from = visuals.get(id);
      if (from.kind === "record" || from.mine || !visuals.room) return null;
      const next = `own-${Math.max(0, ...own.map((each) => Number(each.id.slice(4)))) + 1}`;
      let called = name, again = 2;
      while (own.some((each) => each.name === called)) called = `${name} ${again++}`;
      own = [...own, { id: next, kind: from.kind, name: called.slice(0, LONGEST), ...taken(from.kind, from) }];
      adjusted[from.kind] = {};
      if (corner.length < MOST) corner = [...corner, next];
      keep();
      return next;
    },
    rename(id, name) {
      const mine = own.find((each) => each.id === id), called = String(name).trim().slice(0, LONGEST);
      if (!mine || !called || called === mine.name) return;
      mine.name = called;
      keep();
    },
    remove(id) {
      if (!own.some((each) => each.id === id)) return;
      own = own.filter((each) => each.id !== id);
      corner = corner.filter((each) => each !== id);
      if (!corner.length) corner = ["record"];
      keep();
    },
    /** Calls fn after each change. */
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  return visuals;
}
