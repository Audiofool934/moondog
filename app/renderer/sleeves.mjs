// A sleeve for an album that has no picture: a small print in the window's one ink, engraved in level lines as the
// brand's own pictures are. The album's title chooses what it shows and how, so an album has the same sleeve on the wall,
// on its page and beside each of its songs, and two on a wall seldom look alike. Nothing is kept or fetched.
import { element, make, smallRecord } from "./ui.mjs";

/** A steady stream of numbers from 0 to 1 for the same words. */
export function chance(words) {
  let seed = 2166136261;
  for (const letter of words) seed = Math.imul(seed ^ letter.codePointAt(0), 16777619);
  return () => {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 1;
    return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296;
  };
}

const TAU = Math.PI * 2;
const SIDE = 200;
const between = (next, from, to) => from + (to - from) * next();
const soft = (from, to, at) => { const k = Math.min(1, Math.max(0, (at - from) / (to - from))); return k * k * (3 - 2 * k); };

// What a sleeve can show. Each returns how much ink stands at x, y (0 to 1 across the sheet, y down), and where a line
// lies away from its level, in lines.
const PRINTS = {
  moon(next) {
    const x0 = between(next, 0.36, 0.64), y0 = between(next, 0.34, 0.6), r = between(next, 0.2, 0.33), lit = between(next, 0, TAU);
    return { ink: (x, y) => {
      const [u, v] = [(x - x0) / r, (y - y0) / r], d = Math.hypot(u, v);
      return d < 1 ? 0.62 + 0.38 * (u * Math.cos(lit) + v * Math.sin(lit)) : 0.1 + 0.12 * soft(0.55, 1, y);
    } };
  },
  hills(next) {
    const ridges = Array.from({ length: 3 }, (_, at) => {
      const [a, b, c] = [between(next, 0, TAU), between(next, 0, TAU), between(next, 4, 9)], base = 0.42 + at * 0.19;
      return (x) => base + 0.09 * Math.sin(x * c + a) + 0.035 * Math.sin(x * c * 2.7 + b);
    });
    const x0 = between(next, 0.2, 0.8), r = between(next, 0.07, 0.12);
    return { ink: (x, y) => {
      const under = ridges.filter((ridge) => y > ridge(x)).length;
      return under ? [0, 0.34, 0.62, 0.95][under] : Math.hypot(x - x0, y - 0.22) < r ? 0.9 : 0.07;
    } };
  },
  ripples(next) {
    const [xa, ya, xb, yb] = [between(next, 0.05, 0.4), between(next, 0.1, 0.9), between(next, 0.6, 0.95), between(next, 0.1, 0.9)], close = between(next, 15, 24);
    return { ink: (x, y) => 0.5 + 0.25 * (Math.cos(Math.hypot(x - xa, y - ya) * close) + Math.cos(Math.hypot(x - xb, y - yb) * close)) };
  },
  waves(next) {
    const [a, b, long] = [between(next, 0, TAU), between(next, 0, TAU), between(next, 5, 10)], tall = between(next, 1.2, 2.6);
    return { shift: (x, y) => tall * Math.sin(x * long + a + y * 3) + tall * 0.4 * Math.sin(x * long * 2.1 + b),
      ink: (x, y) => 0.1 + 0.75 * soft(-1, 1, Math.sin(x * long * 0.5 + b + y * 5)) };
  },
  towers(next) {
    const wide = Math.round(between(next, 6, 11)), tall = Array.from({ length: wide + 1 }, () => between(next, 0.24, 0.84)), tone = tall.map(() => (next() < 0.5 ? 0.95 : 0.5));
    return { ink: (x, y) => { const at = Math.min(wide - 1, Math.floor(x * wide)); return y > tall[at] ? tone[at] : 0.08; } };
  },
  rays(next) {
    const x0 = between(next, 0.3, 0.7), y0 = between(next, 0.58, 0.82), many = Math.round(between(next, 7, 12)) * 2, r = between(next, 0.13, 0.2);
    return { ink: (x, y) => {
      if (y > y0) return 0.92;
      const d = Math.hypot(x - x0, y - y0);
      return d < r ? 0.04 : d < r + 0.045 ? 0.9 : Math.floor(Math.atan2(y0 - y, x - x0) / Math.PI * many) % 2 ? 0.62 : 0.06;
    } };
  },
  arches(next) {
    const x0 = between(next, 0.36, 0.64), foot = between(next, 0.86, 1.05), band = between(next, 0.075, 0.11);
    return { ink: (x, y) => {
      const spring = foot - 0.42, d = y < spring ? Math.hypot(x - x0, y - spring) : Math.abs(x - x0);
      return y > foot ? 0.06 : Math.floor(d / band) % 2 ? 0.88 : 0.1;
    } };
  },
  dots(next) {
    const many = Math.round(between(next, 3, 5)), [x0, y0] = [next(), next()];
    return { ink: (x, y) => {
      const [u, v] = [x * many % 1 - 0.5, y * many % 1 - 0.5], far = Math.hypot((Math.floor(x * many) + 0.5) / many - x0, (Math.floor(y * many) + 0.5) / many - y0);
      return Math.hypot(u, v) < 0.45 - 0.3 * Math.min(1, far) ? 0.92 : 0.08;
    } };
  },
};
const KINDS = Object.keys(PRINTS);

// The latest prints, so a wall scrolled back up doesn't cut them again.
const KEPT = 400;
const kept = new Map();
/** The print for an album's title, as one path on a sheet 200 wide in `lines` lines, and whether it stands on ink rather than paper. */
export function sleevePrint(title, lines = 30) {
  const words = String(title).normalize("NFKC").trim().toLowerCase(), key = `${lines} ${words}`;
  const before = kept.get(key);
  if (before) return before;
  const next = chance(words);
  // The first numbers lie close together for titles that differ by a letter.
  for (let skip = 0; skip < 5; skip += 1) next();
  const kind = KINDS[Math.floor(next() * KINDS.length)], night = next() < 0.36;
  // Most prints are cut level; one in three stands on its side.
  const upright = !["hills", "moon"].includes(kind) && next() < 0.34;
  const { ink, shift } = PRINTS[kind](next);
  const pitch = SIDE / lines, steps = lines > 16 ? 50 : 20;
  // Lines that wander need more of them past each edge, so the sheet is full.
  const more = shift ? 4 : 0;
  let path = "";
  for (let line = -more; line < lines + more; line += 1) {
    const level = (line + 0.5) * pitch, over = [], under = [];
    for (let at = 0; at <= steps; at += 1) {
      const along = at / steps, across = level / SIDE;
      const half = pitch * (0.05 + 0.4 * Math.min(1, Math.max(0, upright ? ink(across, along) : ink(along, across))));
      const y = level + pitch * (shift?.(along, across) ?? 0);
      over.push([along * SIDE, (y - half).toFixed(1)]);
      under.push([along * SIDE, (y + half).toFixed(1)]);
    }
    // A point in a level stretch says nothing its neighbours don't.
    const said = (points) => points.filter(([, y], at) => !at || at === steps || y !== points[at - 1][1] || y !== points[at + 1][1]);
    path += `M${[...said(over), ...said(under).reverse()].map(([x, y]) => (upright ? `${y} ${x}` : `${x} ${y}`)).join("L")}Z`;
  }
  const print = { kind, night, path };
  if (kept.size >= KEPT) kept.delete(kept.keys().next().value);
  kept.set(key, print);
  return print;
}

/** An album's sleeve, to lie over the whole of its holder. `small` is for one the size of a song's row, cut in fewer lines. */
export function printedSleeve(title, { small = false } = {}) {
  const { night, path } = sleevePrint(title, small ? 11 : 26);
  const svg = element("svg", { class: `printed-sleeve${night ? " night" : ""}`, viewBox: `0 0 ${SIDE} ${SIDE}`, "aria-hidden": "true" });
  svg.append(element("rect", { width: SIDE, height: SIDE }), element("path", { d: path }));
  return svg;
}

// A small cover that is missing or can't load gives way to its album's sleeve, or to a small record, never a broken-image mark.
export function thumb(src, lazy = false, album = "") {
  const bare = () => { const sleeve = make("span", "thumb"); sleeve.append(album ? printedSleeve(album, { small: true }) : smallRecord()); return sleeve; };
  if (!src) return bare();
  const image = make("img");
  image.alt = "";
  if (lazy) image.loading = "lazy";
  image.addEventListener("error", () => image.replaceWith(bare()), { once: true });
  image.src = src;
  return image;
}
