// The listener's music map: which artists stand together, what each group is called, which artists a line joins,
// and where on an endless ground each artist stands. The host decides the groups, the names and the joins, once
// (src/runtime/pi/music-map.mjs); this file turns that answer into places and keeps them. A place, once set, does
// not move: a later artist lands beside the artists it shares most with, and nothing else is redrawn.
// Everything here is plain arithmetic with no clock and no chance in it, so the core and the window, which both
// read it, set the same artist at the same place.

export const MUSIC_MAP_VERSION = 1;
// The group for artists nobody has placed yet. It has no name, and the map shows none.
export const UNPLACED_GROUP = "rest";
const MAX_GROUPS = 12;
const MAX_NAME = 40;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const SPACING = 1.75;

const hash = (text) => { let h = 2166136261; for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return h >>> 0; };
const unit = (text, salt) => (hash(`${salt}:${text}`) % 100000) / 100000;
// Only use coordinates on which a one-cell step can still make progress.
const placed = (at) => Number.isSafeInteger(at?.x) && Number.isSafeInteger(at?.y);
// How much ground an artist needs: its name, and its albums in a block under it.
export const artistRoom = (albums) => 56 + Math.sqrt(Math.max(1, Number(albums) || 1)) * 21;
const emptyMap = () => ({ version: MUSIC_MAP_VERSION, drawn_at: null, groups: [], members: {}, joins: [], centres: {}, places: {} });

/** A stored map, or an empty one when the text is missing, damaged or from another version. */
export function readMusicMap(text) {
  try {
    const map = typeof text === "string" ? JSON.parse(text) : text;
    if (!map || map.version !== MUSIC_MAP_VERSION || !Array.isArray(map.groups)) return emptyMap();
    return { ...emptyMap(), ...map };
  } catch { return emptyMap(); }
}

/**
 * The host's answer as groups of artists. The model was given the artists as a numbered list and replies with
 * { "groups": [{ "name", "artists": [numbers], "near": [group numbers] }], "joins": [[number, number]] }.
 * Anything that does not hold is dropped: a number outside the list, an artist named twice, a group left empty.
 */
export function parseMusicMapReply(text, artists) {
  const raw = String(text ?? "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let reply;
  try { reply = JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  if (!Array.isArray(reply?.groups)) return null;
  const at = (number) => (Number.isInteger(number) && number >= 1 && number <= artists.length ? artists[number - 1] : null);
  const members = {};
  const groups = [];
  const numberOf = new Map();
  reply.groups.slice(0, MAX_GROUPS).forEach((group, index) => {
    const name = typeof group?.name === "string" ? group.name.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, MAX_NAME) : "";
    const held = (Array.isArray(group?.artists) ? group.artists : []).map(at).filter((artist) => artist && !(artist.id in members));
    if (!name || !held.length) return;
    const id = `g${groups.length + 1}`;
    for (const artist of held) members[artist.id] = id;
    numberOf.set(index + 1, id);
    groups.push({ id, name, near: Array.isArray(group.near) ? group.near.filter(Number.isInteger) : [] });
  });
  if (!groups.length) return null;
  for (const group of groups) group.near = [...new Set(group.near.map((number) => numberOf.get(number)).filter((id) => id && id !== group.id))].slice(0, 4);
  const seen = new Set();
  const joins = (Array.isArray(reply.joins) ? reply.joins : []).flatMap((pair) => {
    const a = at(pair?.[0]); const b = at(pair?.[1]);
    if (!a || !b || a.id === b.id || !(a.id in members) || !(b.id in members)) return [];
    const key = [a.id, b.id].sort().join("\u0000");
    if (seen.has(key)) return [];
    seen.add(key);
    return [[a.id, b.id]];
  }).slice(0, artists.length * 2);
  return { groups, members, joins };
}

// An artist nobody placed goes where it shares the most playlists with artists already placed; with nothing
// shared, it waits in the group without a name.
function adopt(map, artists, together) {
  let groups = map.groups;
  const members = { ...map.members };
  for (const artist of artists) {
    if (artist.id in members) continue;
    const votes = new Map();
    for (const [other, count] of together?.get(artist.id) ?? []) {
      const group = members[other];
      if (group && group !== UNPLACED_GROUP) votes.set(group, (votes.get(group) ?? 0) + count);
    }
    const best = [...votes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? UNPLACED_GROUP;
    if (best === UNPLACED_GROUP && !groups.some((group) => group.id === UNPLACED_GROUP)) groups = [...groups, { id: UNPLACED_GROUP, name: "", near: [] }];
    members[artist.id] = best;
  }
  return { ...map, groups, members };
}

// Where each group's middle stands: on a widening turn at first, then groups that belong near each other draw
// together and groups that overlap step apart. A middle already known is kept as it is.
function centresOf(map, reach) {
  const centres = { ...map.centres };
  const fresh = map.groups.filter((group) => !placed(centres[group.id]));
  if (!fresh.length) return centres;
  const first = !Object.keys(map.centres ?? {}).length;
  const spread = Math.max(...Object.values(reach), 200);
  map.groups.forEach((group, index) => {
    if (placed(centres[group.id])) return;
    const turn = index * GOLDEN_ANGLE;
    const far = first && index === 0 ? 0 : spread * 1.5 * Math.sqrt(index + (first ? 0 : Object.keys(map.centres).length));
    centres[group.id] = { x: Math.cos(turn) * far, y: Math.sin(turn) * far * 0.72, fresh: true };
  });
  const ids = map.groups.map((group) => group.id);
  for (let pass = 0; pass < 120; pass += 1) {
    for (const group of map.groups) {
      for (const other of group.near ?? []) {
        const a = centres[group.id]; const b = centres[other];
        if (!a || !b) continue;
        const dx = b.x - a.x; const dy = b.y - a.y; const d = Math.hypot(dx, dy) || 1;
        const want = (reach[group.id] + reach[other]) * 1.05;
        if (d <= want) continue;
        const pull = (d - want) * 0.04;
        if (a.fresh) { a.x += (dx / d) * pull; a.y += (dy / d) * pull; }
        if (b.fresh) { b.x -= (dx / d) * pull; b.y -= (dy / d) * pull; }
      }
    }
    for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) {
      const a = centres[ids[i]]; const b = centres[ids[j]];
      const dx = (b.x - a.x) || 0.5; const dy = (b.y - a.y) || 0.5; const d = Math.hypot(dx, dy);
      const need = (reach[ids[i]] + reach[ids[j]]) * 1.02;
      if (d >= need) continue;
      const push = (need - d) / ((a.fresh ? 1 : 0) + (b.fresh ? 1 : 0) || 1);
      if (a.fresh) { a.x -= (dx / d) * push; a.y -= (dy / d) * push; }
      if (b.fresh) { b.x += (dx / d) * push; b.y += (dy / d) * push; }
    }
  }
  for (const id of ids) centres[id] = { x: Math.round(centres[id].x), y: Math.round(centres[id].y) };
  return centres;
}

/**
 * The map with a place for every artist given. artists: [{ id, albums }]; together: Map(id -> Map(id -> shared
 * playlists)), for artists the host has not placed. Groups, joins and every place already set stay as they are.
 */
export function placeMusicMap(map, artists, together = null) {
  const adopted = adopt(readMusicMap(map), artists, together);
  if (artists.every((artist) => placed(adopted.places?.[artist.id]))) return adopted;
  const places = { ...adopted.places };
  const rooms = new Map(artists.map((artist) => [artist.id, artistRoom(artist.albums)]));
  const held = new Map(adopted.groups.map((group) => [group.id, []]));
  for (const artist of artists) held.get(adopted.members[artist.id])?.push(artist);
  // A group reaches as far as the ground its artists need together.
  const reach = Object.fromEntries(adopted.groups.map((group) => [group.id,
    Math.max(160, Math.sqrt(held.get(group.id).reduce((sum, artist) => sum + rooms.get(artist.id) ** 2, 0)) * SPACING)]));
  const centres = centresOf(adopted, reach);
  // The artists the library holds most of stand nearest their group's middle. Work out each
  // rank once, including settled artists in the count but leaving their places alone.
  const put = spatialIndex();
  for (const { id } of artists) if (placed(places[id])) put(places[id], rooms.get(id), true);
  for (const [group, members] of held) {
    const centre = centres[group];
    members.sort((a, b) => (b.albums ?? 0) - (a.albums ?? 0) || (a.id < b.id ? -1 : 1));
    let area = 0;
    for (const [rank, { id }] of members.entries()) {
      const radius = rooms.get(id);
      const far = SPACING * Math.sqrt(area + unit(id, "far") * 0.6 * radius ** 2);
      area += radius ** 2;
      if (placed(places[id])) continue;
      const turn = rank * GOLDEN_ANGLE + unit(id, "turn") * 0.8;
      const x = centre.x + Math.cos(turn) * far;
      const y = centre.y + Math.sin(turn) * far * 0.8;
      // If that space is taken, spiral out from it until the artist fits.
      for (let step = 0; ; step += 1) {
        const distance = radius * Math.sqrt(step);
        const at = { x: Math.round(x + Math.cos(step * GOLDEN_ANGLE) * distance), y: Math.round(y + Math.sin(step * GOLDEN_ANGLE) * distance) };
        if (put(at, radius)) { places[id] = at; break; }
      }
    }
  }
  return { ...adopted, centres, places };
}

// Index each artist in the cells its disc touches. Even an import of thousands of artists
// only has to check a handful of neighbours for each new place.
function spatialIndex() {
  const bins = new Map();
  const cell = 2 * artistRoom(1);
  return ({ x, y }, radius, fixed = false) => {
    const keys = [];
    for (let col = Math.floor((x - radius) / cell); col <= Math.floor((x + radius) / cell); col += 1) {
      for (let row = Math.floor((y - radius) / cell); row <= Math.floor((y + radius) / cell); row += 1) {
        const key = `${col},${row}`;
        keys.push(key);
        if (fixed) continue;
        for (const other of bins.get(key) ?? []) {
          if ((other.x - x) ** 2 + (other.y - y) ** 2 < (other.radius + radius) ** 2) return false;
        }
      }
    }
    const here = { x, y, radius };
    for (const key of keys) {
      if (!bins.has(key)) bins.set(key, []);
      bins.get(key).push(here);
    }
    return true;
  };
}

/** A new drawing from the host's answer. Only a drawing the listener asked for replaces one, so every place is set again. */
export function drawnMusicMap(drawing, artists, { at = null, together = null } = {}) {
  return placeMusicMap({ ...emptyMap(), drawn_at: at, groups: drawing.groups, members: drawing.members, joins: drawing.joins }, artists, together);
}
