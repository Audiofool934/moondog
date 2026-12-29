// The app icon, for the Mac, Windows, Linux and the iPhone: the record as the app plays it (app/renderer/engraving.mjs),
// cut down to what an icon can hold. Its few heavy grooves drop out here and there, a crescent moon is the dog's earcup,
// and the neck comes apart along the tube's lines. The dog is the logo's own (logo.mjs), a little larger on the disc.
//
// It stands still and is the same every time: its chance numbers come from fixed seeds. scripts/generate-logo.mjs
// writes the icon files from here, and the Appearance settings draw it too.
import { RECORD, logoFigure, logoPlate } from "./logo.mjs";

const PAPERS = Object.freeze({ light: ["#f5f3ec", "#161614"], dark: ["#141518", "#f0eee6"] });
const f = (n) => Number(n.toFixed(1));
const pt = ([x, y]) => `${f(x)} ${f(y)}`;
const { cx: CX, cy: CY } = RECORD;
const TAU = Math.PI * 2;

// The rim, whole, and the grooves inside it, each as radius and width.
const RIM = [428, 9];
const GROOVES = [[392, 14], [357, 14], [322, 14], [287, 13]];
// The grooves start and end either side of the neck, where the pieces fall.
const OPENS = [-1.12 * Math.PI, 0.455 * Math.PI];
// How much larger than the logo's the dog is, and the margins: between its parts, and to the grooves.
const DOG = 1.1, GAP = 15, HALO = 16;
// The lines that never came through on the dog, as x, y and length, in the logo's square.
const SLITS = [[330, 596, 128], [468, 641, 62], [300, 668, 74], [560, 566, 86]];
// The neck comes apart in rows this tall, from TORN above its edge, and what is loose falls as far as FALL below.
const ROW = 15, TORN = 100, FALL = 88;
const ARM = [
  "M861 122L877 123L853 402L837 400Z", "M847 52L893 56L889 104L843 100Z", "M828 393L863 409L822 482L789 463Z", "M790 470L812 483L788 514Z",
];
const BEARING = [867, 146, 23];

/** A run of numbers from 0 to 1, the same for the same seed. */
function lot(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The measured outline is a few dozen nodes, and at an icon's size the flats between them show. This eases it by a unit
// or two and keeps its corners.
function eased(points, sigma = 9) {
  const nodes = points.filter((point, index) => !index || Math.hypot(point[0] - points[index - 1][0], point[1] - points[index - 1][1]) > 0.01);
  const turn = (index) => {
    const [a, b, c] = [nodes.at(index - 1), nodes[index], nodes[(index + 1) % nodes.length]];
    const by = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]);
    return Math.abs(Math.atan2(Math.sin(by), Math.cos(by)));
  };
  const dense = nodes.flatMap((from, index) => {
    const to = nodes[(index + 1) % nodes.length];
    const steps = Math.max(1, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / 2));
    return Array.from({ length: steps }, (_, step) => ({ x: from[0] + (to[0] - from[0]) * step / steps, y: from[1] + (to[1] - from[1]) * step / steps, corner: !step && turn(index) > 0.62 }));
  });
  const wrap = (index) => dense[(index + dense.length) % dense.length], reach = Math.round(sigma * 1.5);
  return dense.flatMap((point, index) => {
    let room = 0;
    while (room < reach && !wrap(index + room).corner && !wrap(index - room).corner) room += 1;
    if (room && index % 3) return [];
    let [x, y, weight] = [0, 0, 0];
    for (let away = -room; away <= room; away += 1) {
      const share = Math.exp(-((away * 2) ** 2) / (2 * sigma ** 2)), near = wrap(index + away);
      x += near.x * share; y += near.y * share; weight += share;
    }
    return [[x / weight, y / weight]];
  });
}

const PLATE = logoPlate(), { cup: CUP, neck: NECK } = PLATE;
const outline = (points) => `M${eased(points.map(([x, y]) => [x * RECORD.rim + CX, y * RECORD.rim + CY])).map(pt).join("L")}Z`;
const FIGURE = logoFigure();
const HEAD = outline(FIGURE.head), BAND = outline(FIGURE.band);
const [LEFT, RIGHT] = [NECK[0][0], NECK.at(-1)[0]];
function neckLow(x) {
  const at = Math.max(1, NECK.findIndex(([to]) => to >= x)), [from, to] = [NECK[at - 1], NECK[at]];
  return from[1] + (to[1] - from[1]) * (x - from[0]) / (to[0] - from[0]);
}

const pill = (x, y, wide, tall) => `<rect x="${f(x)}" y="${f(y)}" width="${f(wide)}" height="${f(tall)}" rx="${f(Math.min(wide, tall) / 2)}"/>`;

/** What has gone from the neck, and the pieces loose under it. They grow fewer and smaller as they fall. */
function torn() {
  const next = lot(12);
  let gone = "", loose = "";
  for (let y = 690; y < 850 + FALL; y += ROW) {
    for (let x = LEFT - 8; x < RIGHT + 4;) {
      const wide = 16 + 62 * next() ** 1.8, below = y - neckLow(Math.min(RIGHT - 1, Math.max(LEFT + 1, x + wide / 2)));
      if (below < ROW && -below < TORN && next() < 0.75 * (1 - Math.max(0, -below) / TORN) ** 1.25) gone += pill(x, y + 1.5, wide, ROW - 2);
      const fallen = below / FALL;
      if (below > -2 && fallen < 1 && x + wide < RIGHT + 6 && next() < 0.7 * (1 - fallen) ** 1.1) {
        const size = 1 - fallen * 0.4;
        const at = [x + 14 * next() * fallen, y + 2 + 9 * (next() - 0.5) * fallen];
        const long = Math.max((10 + 7 * next()) * size, wide * 0.8 * (1 - fallen) ** 1.5);
        // Nothing falls onto the rim.
        if (Math.hypot(at[0] - CX, at[1] + ROW - CY) * DOG < RIM[0] - 15) loose += pill(...at, long, (ROW - 3.5) * size);
      }
      x += wide + 5;
    }
  }
  return { gone, loose };
}

/** The crescent moon in the earcup, its horns up and toward the face, as in app/renderer/earcup.mjs but heavier. */
function crescent() {
  const outer = CUP.r - 3, inner = outer - 5, off = 25, away = (145 / 180) * Math.PI + Math.PI;
  const across = (off * off + outer * outer - inner * inner) / (2 * off), high = Math.sqrt(outer * outer - across * across);
  const horn = (turn) => pt([CUP.cx + outer * Math.cos(away + turn), CUP.cy + outer * Math.sin(away + turn)]);
  const back = Math.atan2(high, across);
  return `M${horn(back)}A${outer} ${outer} 0 1 1 ${horn(-back)}A${inner} ${inner} 0 1 0 ${horn(back)}Z`;
}

/** The grooves, each in pieces of uneven length. */
function grooves() {
  const next = lot(11), [from, to] = OPENS;
  return GROOVES.map(([r, wide], index) => {
    const on = (angle) => pt([CX + r * Math.cos(angle), CY + r * Math.sin(angle)]), end = to - 0.012 * index;
    let line = "";
    for (let angle = from + 0.2 * next(); angle < end;) {
      const stop = Math.min(end, angle + (170 + 470 * next() ** 1.6) / r);
      if ((stop - angle) * r > 24) line += `M${on(angle)}A${r} ${r} 0 ${stop - angle > Math.PI ? 1 : 0} 1 ${on(stop)}`;
      angle = stop + (18 + 26 * next() + wide) / r;
    }
    return `<path d="${line}" stroke-width="${wide}"/>`;
  }).join("");
}

function record(ink, id) {
  const { gone, loose } = torn();
  const mask = (name, body) => `<mask id="${id}-${name}" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024"><rect width="1024" height="1024" fill="#fff"/>${body}</mask>`;
  const place = `transform="translate(${CX} ${CY}) scale(${DOG}) translate(${-CX - 6} ${-CY - 4})"`;
  const arm = `${ARM.map((part) => `<path d="${part}"/>`).join("")}<circle cx="${BEARING[0]}" cy="${BEARING[1]}" r="${BEARING[2]}"/>`;
  const armClear = `<g fill="#000" stroke="#000" stroke-width="36" stroke-linejoin="round">${arm}</g>`;
  const dog = `<path d="${HEAD}"/><path d="${BAND}"/>`;
  return `<defs>${mask("rim", armClear)}`
    + mask("clear", `${armClear}<g ${place} fill="#000" stroke="#000" stroke-width="${HALO * 2}" stroke-linejoin="round">${dog}<circle cx="${CUP.cx}" cy="${CUP.cy}" r="${CUP.r + 4}"/></g>`)
    + mask("cut", `<path d="${PLATE.bandGap}" fill="none" stroke="#000" stroke-width="${GAP}"/><circle cx="${CUP.cx}" cy="${CUP.cy}" r="${CUP.r + GAP}"/>${gone}${SLITS.map(([x, y, wide]) => pill(x, y, wide, 7)).join("")}`)
    + `</defs><g fill="none" stroke="${ink}" stroke-linecap="round"><circle cx="${CX}" cy="${CY}" r="${RIM[0]}" stroke-width="${RIM[1]}" mask="url(#${id}-rim)"/><g mask="url(#${id}-clear)">${grooves()}</g></g>`
    + `<g ${place} fill="${ink}"><g mask="url(#${id}-cut)">${dog}</g><path d="${crescent()}"/>${loose}</g>`
    + `<g fill="${ink}" stroke="${ink}" stroke-width="3" stroke-linejoin="round">${arm}</g>`;
}

/**
 * The icon's tile on its 1024 canvas: a superellipse, the shape of a macOS icon, `half` from the center to each side.
 * Larger halves draw the same shape round the tile, as a ring that follows it.
 */
export function iconShape(half = 412) {
  const corner = Array.from({ length: 160 }, (_, index) => {
    const angle = (index / 160) * TAU, cos = Math.cos(angle), sin = Math.sin(angle);
    return `${Number((512 + half * Math.sign(cos) * Math.abs(cos) ** 0.4).toFixed(2))} ${Number((512 + half * Math.sign(sin) * Math.abs(sin) ** 0.4).toFixed(2))}`;
  });
  return `M${corner.join("L")}Z`;
}

/**
 * The app icon as SVG. Light is the app's own; dark is the one the listener can choose, and the iPhone's dark icon. On
 * the Mac it is a rounded tile of Apple's 824 px grid, with its shadow. `bleed` fills the whole square instead, for
 * iOS, which rounds the corners itself. `id` keeps the masks of several icons on one page apart.
 */
export function appIconSvg({ dark = false, bleed = false, id = "moondog-icon" } = {}) {
  const [paper, ink] = dark ? PAPERS.dark : PAPERS.light;
  // The arm reaches past the disc at the right, so the picture sits a little left of the tile's middle.
  const art = (scale) => `<g transform="translate(512 512) scale(${scale}) translate(-522 -506)">${record(ink, id)}</g>`;
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">`;
  if (bleed) return `${open}<rect width="1024" height="1024" fill="${paper}"/>${art(1.04)}</svg>`;
  const shape = iconShape();
  return `${open}<defs><clipPath id="${id}-tile"><path d="${shape}"/></clipPath>`
    + `<filter id="${id}-shadow" x="-10%" y="-10%" width="120%" height="125%" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#000" flood-opacity="0.28"/></filter></defs>`
    + `<path d="${shape}" fill="${paper}" filter="url(#${id}-shadow)"/><g clip-path="url(#${id}-tile)">${art(Number((1.04 * 412 / 512).toFixed(4)))}</g></svg>`;
}
