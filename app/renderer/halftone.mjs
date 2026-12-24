// The window's one screen, for everything a script draws. The sheets print their tones from tokens.css; the record,
// the record buttons, the working mark, the pressing and the Library's room read the same lattice and the same look
// here, so a canvas and a style rule put their dots in the same places and in the same ink.
// It runs in the project page too, in Safari and Firefox: no Electron API, and nothing that can throw without WebGL.

/** The record family's shared numbers. */
export const SCREEN = Object.freeze({ angle: 45, pitch: 2, dot: 0.32, ink: Object.freeze([0, 0.22, 0.5, 0.93]), rim: 0.8, groove: 0.36 });

/** The cast's reach under a box and its fade at each end, in CSS px, as tokens.css draws it. */
const CAST = Object.freeze({ height: 8, ends: 14, radius: 0.283, light: 0.28, dark: 0.22 });

const deviceDensity = () => (typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);
const media = (query) => (typeof matchMedia === "function" ? matchMedia(query) : null);

/**
 * The window lattice at a density. Returns { device, css, half, edge, spacing }: the tile's side in device px and in
 * CSS px, half a device pixel and the dot's soft edge in CSS px, and the space between dots on the diagonal in CSS px.
 * The tile is a whole, even number of device pixels, so its two dots both stand on pixel middles.
 */
export function tile(dpr = deviceDensity()) {
  const device = Math.max(4, 2 * Math.round(1.5 * dpr));
  const css = device / dpr;
  return { device, css, half: 0.5 / dpr, edge: 0.34 / dpr, spacing: css / Math.SQRT2 };
}

// Calls change() the next time the density is no longer what it is now. A resolution query only says that it stopped
// matching, so it is armed again after each change. Returns a way to stop waiting.
function nextDensity(change) {
  const query = media(`(resolution: ${deviceDensity()}dppx)`);
  if (!query?.addEventListener) return () => {};
  query.addEventListener("change", change, { once: true });
  return () => query.removeEventListener("change", change);
}

/** Sets --ht-T, --ht-h, --ht-e on the root and keeps them right when the density changes. Returns stop(). */
export function startScreen(root = document.documentElement) {
  let disarm = () => {};
  const px = (value) => `${Number(value.toFixed(4))}px`;
  const set = () => {
    const { css, half, edge } = tile();
    root.style.setProperty("--ht-T", px(css));
    root.style.setProperty("--ht-h", px(half));
    root.style.setProperty("--ht-e", px(edge));
    disarm = nextDensity(set);
  };
  set();
  return () => disarm();
}

const lookers = new Set();
let unwatch = null;
function watch() {
  let frame = 0;
  let disarm = () => {};
  const tell = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; for (const fn of [...lookers]) fn(); });
  };
  const scheme = media("(prefers-color-scheme: dark)");
  scheme?.addEventListener?.("change", tell);
  // A theme and the album colour are set on the root's own style (theme.mjs).
  const styled = typeof MutationObserver === "function" ? new MutationObserver(tell) : null;
  styled?.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  const denser = () => { tell(); disarm = nextDensity(denser); };
  disarm = nextDensity(denser);
  return () => {
    scheme?.removeEventListener?.("change", tell);
    styled?.disconnect();
    disarm();
    if (frame) cancelAnimationFrame(frame);
  };
}
/**
 * Calls fn once per frame at most when the look changes: the colour scheme, the root's inline style (a theme or
 * the album colour), or the density. Returns off().
 */
export function onLook(fn) {
  lookers.add(fn);
  unwatch ??= watch();
  return () => {
    lookers.delete(fn);
    if (!lookers.size && unwatch) { unwatch(); unwatch = null; }
  };
}

// A token's colour as [r, g, b]: the themes write "#RRGGBB", the ink "r g b".
function channels(value, fallback) {
  const text = String(value ?? "").trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/iu.exec(text)?.[1];
  if (hex) return (hex.length === 3 ? [...hex].map((digit) => digit + digit) : hex.match(/../gu)).map((pair) => Number.parseInt(pair, 16));
  const numbers = text.match(/-?\d+(?:\.\d+)?/gu)?.slice(0, 3).map(Number);
  return numbers?.length === 3 ? numbers : fallback;
}
const number = (value, fallback) => { const read = Number.parseFloat(String(value ?? "").trim()); return Number.isFinite(read) ? read : fallback; };

/** The look now: { ink, ground, paper, raised: [r, g, b], dark, coverLight, text, text2, text3, mark: alpha }. */
export function look(node = document.documentElement) {
  const style = getComputedStyle(node);
  const token = (name) => style.getPropertyValue(name);
  const dark = media("(prefers-color-scheme: dark)")?.matches === true;
  const ink = channels(token("--ink-rgb"), dark ? [237, 234, 227] : [27, 26, 23]);
  const ground = channels(token("--canvas"), dark ? [20, 20, 19] : [247, 246, 242]);
  // --text is "rgb(r g b / alpha)" once its ink is put in.
  const text = number(/\/\s*([\d.]+)\s*\)\s*$/u.exec(token("--text").trim())?.[1], dark ? 0.92 : 0.93);
  return {
    ink, ground, paper: channels(token("--surface"), ground), raised: channels(token("--raised"), ground), dark,
    coverLight: number(token("--cover-light"), 1),
    text, text2: number(token("--a-2"), dark ? 0.64 : 0.7), text3: number(token("--a-3"), dark ? 0.54 : 0.62), mark: number(token("--a-mark"), dark ? 0.42 : 0.48),
  };
}

/** The record's snap rule: a dot centre on the middle of a device pixel when pitch * density >= 1.9, else unchanged. */
export function snap(at, pitch, density) {
  return pitch * density >= 1.9 ? (Math.round(at * density - 0.5) + 0.5) / density : at;
}

export const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A printed cast on a 2D canvas: lattice dots under the segment (x, y, width), thinning over 8 CSS px.
 * x, y and width are in CSS px, and the context draws in CSS px (its transform holds the density). The dots stand on
 * the window's lattice from the canvas's own corner, so they meet device pixels as the sheets' casts do.
 */
export function castUnder(context, x, y, width, { ink, dark }, density) {
  const { css, half } = tile(density);
  const radius = css * CAST.radius;
  const strength = dark ? CAST.dark : CAST.light;
  const ends = Math.min(CAST.ends, width / 2);
  context.save();
  context.fillStyle = `rgb(${ink[0]} ${ink[1]} ${ink[2]})`;
  // Two dots to a tile: one at its middle, one half a tile across and down.
  for (const shift of [0, css / 2]) {
    const first = (edge) => Math.ceil((edge - half - shift) / css) * css + half + shift;
    for (let cy = first(y); cy < y + CAST.height; cy += css) {
      const down = 1 - (cy - y) / CAST.height;
      for (let cx = first(x); cx < x + width; cx += css) {
        const along = ends > 0 ? Math.min(1, (cx - x) / ends, (x + width - cx) / ends) : 1;
        const alpha = strength * down * along;
        if (alpha <= 0.004) continue;
        context.globalAlpha = alpha;
        context.beginPath();
        context.arc(cx, cy, radius, 0, Math.PI * 2);
        context.fill();
      }
    }
  }
  context.restore();
}

/** GLSL: float htHeld(vec2 p, float pitch, float tone, float flat); the share of ink the screen holds at p (CSS px, origin already taken off). */
export const GLSL_SCREEN = `
  float htHeld(vec2 p, float pitch, float tone, float flat_) {
    mat2 turn = mat2(0.7071, -0.7071, 0.7071, 0.7071);
    vec2 middle = (transpose(turn) * (floor(turn * (p / pitch)) + 0.5)) * pitch;
    float radius = pitch * 0.88 * sqrt(tone);
    return mix(smoothstep(radius + 0.3, radius - 0.3, distance(p, middle)), 1., flat_);
  }`;
