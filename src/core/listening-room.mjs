// The app owns the two record walls. The host designs the rest of the room from the solids checked here.

export const ROOM_FLOOR = 12;
export const ROOM_KINDS = ["box", "cylinder", "cone", "rug", "plant", "record", "sleeve", "stack", "light"];
export const ROOM_MATERIALS = ["wood", "fabric", "wool", "leather", "metal", "ceramic", "paper", "glass", "rubber", "plaster", "shade"];
export const ROOM_FLOORS = ["boards", "carpet", "concrete"];
const MAX_ITEMS = 120;
const MAX_HEIGHT = 8;

/** The room before the host has designed one. */
export const DEFAULT_ROOM = { name: "Listening room", note: "", palette: { floor: "#9e7253", trim: "#493125", wall: "#654532", dim: 0.3 }, items: [
  { kind: "rug", at: [7, 7.2], radius: 3.4, colours: ["#233f49", "#53777a", "#325660", "#517378"] },
  { kind: "cylinder", at: [5.1, 4.1, 0], radius: 0.5, height: 0.9, material: "ceramic", colour: "#e1c59e" },
  { kind: "plant", at: [5.1, 4.1, 0.9], height: 2.6, spread: 1.1, colour: "#427357" },
  { kind: "cylinder", at: [10.3, 5.25, 0], radius: 0.45, height: 0.08, material: "metal", colour: "#1c1c20" },
  { kind: "cylinder", at: [10.3, 5.25, 0], radius: 0.06, height: 4.0, material: "metal", colour: "#5d3721" },
  { kind: "cone", at: [10.3, 5.25, 3.9], radius: 0.7, top: 0.38, height: 1.0, material: "shade", colour: "#ffb955", glow: 0.35 },
  { kind: "light", at: [10.3, 5.25, 4.2], reach: 6, strength: 0.74, colour: "#ffae4d" },
  { kind: "box", at: [8.6, 5.9, 0], size: [0.6, 2.6, 2.7], material: "fabric", colour: "#ba5d31", round: 0.2 },
  { kind: "box", at: [6.5, 5.9, 0], size: [2.1, 2.6, 1.1], material: "fabric", colour: "#e88b47", round: 0.18 },
  { kind: "box", at: [6.5, 5.9, 1.1], size: [2.1, 0.45, 0.55], material: "fabric", colour: "#ba5d31", round: 0.3 },
  { kind: "box", at: [6.5, 8.05, 1.1], size: [2.1, 0.45, 0.55], material: "fabric", colour: "#ba5d31", round: 0.3 },
  { kind: "box", at: [3.1, 6.2, 0], size: [1.7, 4.4, 1.4], detail: "console", material: "wood", colour: "#99562e" },
  { kind: "box", at: [3.4, 6.4, 1.4], size: [1, 0.8, 1.5], detail: "speaker", material: "rubber", colour: "#373231" },
  { kind: "box", at: [3.4, 9.6, 1.4], size: [1, 0.8, 1.5], detail: "speaker", material: "rubber", colour: "#373231" },
  { kind: "box", at: [3.25, 7.55, 1.4], size: [1.4, 1.6, 0.2], material: "metal", colour: "#888580" },
  { kind: "record", at: [3.95, 8.35, 1.62], radius: 0.6, detail: "arm" },
  { kind: "sleeve", at: [5.0, 10.9, 0], size: 1.5, colour: "#c9b8a0" },
  { kind: "cylinder", at: [9.95, 9.45, 1.05], radius: 0.72, height: 0.15, material: "wood", colour: "#a6592d" },
  { kind: "cylinder", at: [9.95, 9.45, 1.2], radius: 0.23, height: 0.32, detail: "cup", material: "ceramic", colour: "#ece6da" },
  { kind: "stack", at: [8.2, 10.6, 0], size: [1.4, 1.4], count: 9 },
  { kind: "cylinder", at: [9.58, 9.59, 0], radius: 0.07, height: 1.05, material: "wood", colour: "#562e21" },
  { kind: "cylinder", at: [10.09, 9.08, 0], radius: 0.07, height: 1.05, material: "wood", colour: "#562e21" },
  { kind: "cylinder", at: [10.23, 9.73, 0], radius: 0.07, height: 1.05, material: "wood", colour: "#562e21" },
] };

/** What the host is told about a scene, in the words of the tool that writes one. */
export const ROOM_FORMAT = [
  `The floor is ${ROOM_FLOOR} by ${ROOM_FLOOR} units, seen from above the open front toward the corner at (0, 0). x runs along the right wall, y along the left wall, z is up. Both walls are record shelves. One unit feels like 30 cm: a chair seat is about 1.1 high, a low cabinet 1.4, a floor lamp 4 to 5.`,
  "Keep the focus near the corner (x + y at most 13). Use mid-tones for the walls and floor. The room's dim air already darkens them. " +
  "Hard rule: nothing may hide a record. A thing whose top is at height h keeps both its x and its y at least h - 1. Low things may stand nearer the walls.",
  `A scene is { name, note, palette, items }. palette: wall, floor, trim and ambient are hex colours; floorKind is ${ROOM_FLOORS.join(", ")}; dim is 0 to 0.7, the strength of the room's dim air. A dim room with one or two warm lights reads as night.`,
  `Every item has kind and at: [x, y, z]. Optional detail: speaker or console for a box, arm for a record, cup for a cylinder. Colours are hex. Materials: ${ROOM_MATERIALS.join(", ")}.`,
  "box: size [w along x, d along y, h], material, colour, optional round (0 to 0.5, a soft top for cushions), optional glow (0 to 1, lit from inside); at is its corner nearest the room's corner.",
  "cylinder: radius, height, material, colour, optional glow; at is the centre of its foot. cone: a cylinder with top, the radius at its top; a lampshade is a cone of material shade with glow.",
  "rug: at [x, y]; round with radius and colours (outer to inner), or shape rect with size [w, d], colours and optional pattern stripes.",
  "plant: foliage only, on a pot you build: height, spread, colour, optional leaf long. record: a disc lying flat, radius, optional colour for its label. sleeve: the playing record's cover standing upright, size; the app fills in the real cover; use exactly one, near the deck. stack: a pile of sleeves lying flat, size [w, d], count.",
  "light: no body, only light: reach, strength (0 to 1), colour. Put one inside each lamp you build, and give every lamp a visible stem and base.",
  "Build furniture from these solids, with thin details (legs, feet, a tonearm, a cup, books), and stand each thing on the floor or on another thing. The room must hold a record deck with a record, a place to sit, at least one light and one sleeve. Leave the middle readable: a few well-chosen things beat many.",
].join(" ");

const HEX = /^#[0-9a-f]{6}$/iu;
const number = (value, low, high) => (typeof value === "number" && Number.isFinite(value) && value >= low && value <= high ? Math.round(value * 1000) / 1000 : null);
const text = (value, most) => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, most) : "");

/**
 * A scene the host wrote, checked. Returns { room, problems }: room holds only what the window draws, and problems
 * says, in words the host can act on, each thing that does not hold. A scene with problems is not kept.
 */
export function checkListeningRoom(scene) {
  const problems = [];
  if (!scene || typeof scene !== "object" || !Array.isArray(scene.items)) return { room: null, problems: ["The scene needs an items list."] };
  if (scene.items.length > MAX_ITEMS) problems.push(`The scene has ${scene.items.length} items; keep it to ${MAX_ITEMS}.`);
  const palette = {};
  for (const key of ["wall", "floor", "trim", "ambient"]) {
    const value = scene.palette?.[key];
    if (value === undefined) continue;
    if (HEX.test(value)) palette[key] = value.toLowerCase(); else problems.push(`palette.${key} must be a hex colour such as #5a6079.`);
  }
  if (scene.palette?.floorKind !== undefined) {
    if (ROOM_FLOORS.includes(scene.palette.floorKind)) palette.floorKind = scene.palette.floorKind; else problems.push(`palette.floorKind must be one of ${ROOM_FLOORS.join(", ")}.`);
  }
  if (scene.palette?.dim !== undefined) {
    const dim = number(scene.palette.dim, 0, 0.7);
    if (dim === null) problems.push("palette.dim must be between 0 and 0.7."); else palette.dim = dim;
  }
  const items = [];
  scene.items.slice(0, MAX_ITEMS).forEach((raw, index) => {
    const where = `items[${index}]${typeof raw?.kind === "string" ? ` (${raw.kind.slice(0, 12)})` : ""}`;
    const fail = (message) => { problems.push(`${where}: ${message}`); return null; };
    if (!raw || !ROOM_KINDS.includes(raw.kind)) return fail(`kind must be one of ${ROOM_KINDS.join(", ")}.`);
    const flat = raw.kind === "rug";
    if (!Array.isArray(raw.at) || raw.at.length < 2) return fail("at must be [x, y, z].");
    const x = number(raw.at[0], 0, ROOM_FLOOR); const y = number(raw.at[1], 0, ROOM_FLOOR); const z = flat ? 0 : number(raw.at[2] ?? 0, 0, MAX_HEIGHT);
    if (x === null || y === null || z === null) return fail(`at must stay on the floor: x and y from 0 to ${ROOM_FLOOR}, z from 0 to ${MAX_HEIGHT}.`);
    const item = { kind: raw.kind, at: flat ? [x, y] : [x, y, z] };
    const need = (key, low, high) => { const value = number(raw[key], low, high); if (value === null) fail(`${key} must be a number from ${low} to ${high}.`); else item[key] = value; return value; };
    const may = (key, low, high) => { if (raw[key] === undefined) return; const value = number(raw[key], low, high); if (value === null) fail(`${key} must be a number from ${low} to ${high}.`); else item[key] = value; };
    const sizes = (count, high) => {
      const size = Array.isArray(raw.size) && raw.size.length === count ? raw.size.map((value, at) => number(value, 0.002, at === 2 ? MAX_HEIGHT : high)) : null;
      if (!size || size.includes(null)) { fail(`size must be ${count} numbers.`); return null; }
      item.size = size; return size;
    };
    const colour = (required) => {
      if (raw.colour === undefined && !required) return;
      if (HEX.test(raw.colour ?? "")) item.colour = raw.colour.toLowerCase(); else fail("colour must be a hex colour.");
    };
    const colours = () => {
      if (raw.colours === undefined) return;
      if (Array.isArray(raw.colours) && raw.colours.length && raw.colours.length <= 8 && raw.colours.every((value) => HEX.test(value))) item.colours = raw.colours.map((value) => value.toLowerCase());
      else fail("colours must be one to eight hex colours.");
    };
    const material = () => { if (ROOM_MATERIALS.includes(raw.material)) item.material = raw.material; else fail(`material must be one of ${ROOM_MATERIALS.join(", ")}.`); };
    let top = z; let near = [x, y];
    if (raw.kind === "box") { const size = sizes(3, ROOM_FLOOR); material(); colour(true); may("round", 0, 0.5); may("glow", 0, 1); if (size) top = z + size[2]; }
    else if (raw.kind === "cylinder" || raw.kind === "cone") {
      const radius = need("radius", 0.01, 6); const height = need("height", 0.01, MAX_HEIGHT); material(); colour(true); may("glow", 0, 1);
      if (raw.kind === "cone") need("top", 0, 6);
      if (radius !== null && height !== null) { top = z + height; near = [x - radius, y - radius]; }
    } else if (raw.kind === "rug") {
      colours();
      if (raw.shape === "rect") { item.shape = "rect"; sizes(2, ROOM_FLOOR); if (raw.pattern === "stripes") item.pattern = "stripes"; } else need("radius", 0.2, 6);
    } else if (raw.kind === "plant") {
      const height = need("height", 0.1, MAX_HEIGHT); const spread = need("spread", 0.1, 4); colour(true); if (raw.leaf === "long") item.leaf = "long";
      if (height !== null && spread !== null) { top = z + height; near = [x - spread / 2, y - spread / 2]; }
    } else if (raw.kind === "record") { need("radius", 0.1, 2); colour(false); }
    else if (raw.kind === "sleeve") { const size = need("size", 0.3, 3); colour(false); if (size !== null) top = z + size; }
    else if (raw.kind === "stack") { sizes(2, 4); need("count", 1, 40); colours(); }
    else if (raw.kind === "light") { need("reach", 0.5, 12); need("strength", 0, 1); colour(true); top = 0; }
    if ((raw.kind === "box" && ["console", "speaker"].includes(raw.detail)) ||
      (raw.kind === "record" && raw.detail === "arm") || (raw.kind === "cylinder" && raw.detail === "cup")) item.detail = raw.detail;
    const clear = Math.round((top - 1) * 100) / 100;
    if (top > 1 && Math.min(near[0], near[1]) < clear - 0.05) fail(`its top is at ${Math.round(top * 100) / 100}, so it must keep x and y at least ${clear}; move it out from the walls or make it lower.`);
    items.push(item);
  });
  const count = (kind) => items.filter((item) => item.kind === kind).length;
  if (count("sleeve") !== 1) problems.push("The room needs exactly one sleeve, near the deck.");
  if (!count("light")) problems.push("The room needs at least one light.");
  if (!count("record")) problems.push("The room needs a record on its deck.");
  if (problems.length) return { room: null, problems: problems.slice(0, 12) };
  return { room: { name: text(scene.name, 60) || "Listening room", note: text(scene.note, 300), palette, items }, problems: [] };
}

/** A kept room, or null when the text is missing or no longer holds. */
export function readListeningRoom(value) {
  try { return checkListeningRoom(typeof value === "string" ? JSON.parse(value) : value).room; } catch { return null; }
}

export const MAX_ROOMS = 8;
const same = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

/**
 * The rooms the listener has, as kept: { current, rooms }. The room Moondog opens with is always among them and is
 * never stored; current is null while it is the one in use. Text from before there were several rooms holds one room.
 */
export function readRoomShelf(value) {
  let kept = null;
  try { kept = typeof value === "string" ? JSON.parse(value) : value; } catch { kept = null; }
  const list = Array.isArray(kept?.rooms) ? kept.rooms : kept?.items ? [kept] : [];
  const rooms = [];
  for (const each of list) {
    const room = readListeningRoom(each);
    if (room && !same(room.name, DEFAULT_ROOM.name) && !rooms.some((other) => same(other.name, room.name))) rooms.push(room);
  }
  const current = rooms.find((room) => same(room.name, kept?.current ?? (kept?.items ? kept.name : null)))?.name ?? null;
  return { current, rooms: rooms.slice(0, MAX_ROOMS) };
}

/** The room of that name on the shelf; the opening room answers to its own name. undefined when there is none. */
export function roomNamed(shelf, name) {
  if (same(name, DEFAULT_ROOM.name)) return DEFAULT_ROOM;
  return shelf.rooms.find((room) => same(room.name, name));
}

/** The shelf with this room on it and in use. A room of the same name is replaced; past the limit the oldest other room goes. */
export function shelfWith(shelf, room) {
  const others = shelf.rooms.filter((other) => !same(other.name, room.name));
  return { current: room.name, rooms: [...others.slice(-(MAX_ROOMS - 1)), room] };
}

/** Edit by index in the original scene, then check the result. */
export function changeListeningRoom(room, { palette = null, set = [], remove = [], add = [], name = null, note = null } = {}) {
  const problems = [];
  const items = room.items.map((item) => structuredClone(item));
  const at = (index, what) => { if (Number.isInteger(index) && index >= 0 && index < items.length) return true; problems.push(`${what}: there is no item ${index}; the room has items 0 to ${items.length - 1}.`); return false; };
  for (const change of Array.isArray(set) ? set : []) {
    if (!at(change?.index, "set")) continue;
    // Only the keys given change; the item keeps the rest.
    const { index, item, ...keys } = change;
    items[index] = { ...items[index], ...(item && typeof item === "object" ? item : {}), ...keys };
  }
  const gone = new Set((Array.isArray(remove) ? remove : []).filter((index) => at(index, "remove")));
  if (problems.length) return { room: null, problems };
  const scene = { name: name ?? room.name, note: note ?? room.note, palette: { ...room.palette, ...(palette && typeof palette === "object" ? palette : {}) },
    items: [...items.filter((_, index) => !gone.has(index)), ...(Array.isArray(add) ? add : [])] };
  return checkListeningRoom(scene);
}
