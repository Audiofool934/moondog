// A print to keep: a playlist, or a stretch of the listener's history, as one engraved sheet with its record, its name
// and what is on it. Everything is drawn here in the logo's own shapes, at the size it is saved, so a line in the
// picture is as sharp on paper as on the screen. The sheet is laid out 1000 wide and 1414 high, a page of ISO paper.
import { logoPlate } from "../../src/surfaces/brand/logo.mjs";
import { entryCover } from "./library-parts.mjs";
import { coverPalette, grooveColours } from "./mood.mjs";
import { make } from "./ui.mjs";

const WIDE = 1000, HIGH = 1414, EDGE = 72;
const DISC = Object.freeze({ x: 500, y: 512, r: 404 });
const TAU = Math.PI * 2;
// An A4 page at 300 dots an inch.
const FULL = 2480;
// Bars and the gaps between them, in the logo's square.
const BAR = Object.freeze({ x: 15.4, y: 8.6, wide: 0.8, high: 0.6 });
const LINES = 66;
// The most rows of names a sheet holds; the last then counts the rest.
const ROWS = 14, COLUMNS = 3;

/** A number from 0 to 1 that is always the same for the same words, and unlike the next one's. */
export function chance(words) {
  let seed = 2166136261;
  for (const letter of words) seed = Math.imul(seed ^ letter.codePointAt(0), 16777619);
  return () => {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 1;
    return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296;
  };
}

/**
 * The record's lines from the rim in, each { band, at }: which band it belongs to and how far through it, or null for
 * the space between two bands. Every band has a line while there are lines enough; past that, bands share them evenly.
 */
export function pressLines(bands, lines = Math.min(132, Math.max(LINES, bands.length))) {
  const count = bands.length;
  if (!count) return [];
  const spaced = count > 1 && count * 3 <= lines;
  const room = lines - (spaced ? count - 1 : 0);
  if (count > room) return Array.from({ length: Math.min(count, lines) }, (_, line) => ({ band: Math.floor(line * count / Math.min(count, lines)), at: 0.5 }));
  const total = bands.reduce((sum, band) => sum + (band.share ?? 1), 0);
  const out = [];
  let owed = 0, given = 0;
  bands.forEach((band, index) => {
    owed += (band.share ?? 1) / total * (room - count);
    const own = 1 + Math.round(owed) - given;
    given += own - 1;
    for (let line = 0; line < own; line += 1) out.push({ band: index, at: own > 1 ? line / (own - 1) : 0.5 });
    if (spaced && index < count - 1) out.push(null);
  });
  return out;
}

// How a song's own band swells round the record: a few slow waves of its own, always the same for the same song.
function waves(words) {
  const next = chance(words);
  const parts = [[2, 0.5], [3, 0.4], [5, 0.3], [9, 0.18]].map(([base, size]) => ({ times: base + Math.floor(next() * 3), size: size * (0.5 + next()), phase: next() * TAU, lean: (next() - 0.5) * 2.4 }));
  const whole = parts.reduce((sum, part) => sum + part.size, 0);
  return (turn, at) => 0.5 + 0.5 * parts.reduce((sum, part) => sum + part.size * Math.sin(turn * TAU * part.times + part.phase + at * part.lean), 0) / whole;
}
/** A playlist's songs as bands: their widths and waves come from each song's own name. */
export const songBand = (entry) => {
  const words = `${entry.title} ${entry.artist_credit ?? ""}`;
  return { share: 0.6 + chance(words)(), swell: waves(words) };
};
/** A stretch of history as a band that swells with the plays in each part of it. */
export const playsBand = (plays, loud) => ({
  swell(turn) {
    const x = turn * plays.length - 0.5, i = Math.floor(x), f = x - i;
    const near = (index) => Math.min(1, (plays[Math.min(plays.length - 1, Math.max(0, index))] ?? 0) / loud);
    return (near(i) + (near(i + 1) - near(i)) * f * f * (3 - 2 * f)) ** 0.7;
  },
});

const css = (colour, alpha = 1) => `rgb(${colour.map(Math.round).join(" ")} / ${alpha})`;

function layer(like) {
  const canvas = like.ownerDocument.createElement("canvas");
  canvas.width = like.width; canvas.height = like.height;
  return canvas.getContext("2d");
}
// The page's units on the paper, and the logo's square laid over the disc.
const onPage = (ctx, scale) => ctx.setTransform(scale, 0, 0, scale, 0, 0);
function onDisc(ctx, scale, record) {
  const k = DISC.r / record.rim * scale;
  ctx.setTransform(k, 0, 0, k, DISC.x * scale - record.cx * k, DISC.y * scale - record.cy * k);
}

function grooves(ctx, { bands, ink, dark }, inner) {
  const lines = pressLines(bands);
  const pitch = (DISC.r - inner) / Math.max(24, lines.length - 1);
  const steps = 1080;
  const ring = (r, half) => {
    ctx.beginPath();
    for (const side of [1, -1]) {
      for (let step = 0; step <= steps; step += 1) {
        const turn = (side > 0 ? step : steps - step) / steps, angle = turn * TAU - Math.PI / 2, radius = r + side * half(turn);
        ctx[step || side < 0 ? "lineTo" : "moveTo"](DISC.x + radius * Math.cos(angle), DISC.y + radius * Math.sin(angle));
      }
      ctx.closePath();
    }
    ctx.fill("evenodd");
  };
  // The light on the vinyl, two soft wedges that stay where they are; ink thins there on paper and thickens on a dark sheet.
  const shine = (turn) => Math.max(0, Math.cos((turn - 0.12) * TAU * 2)) ** 3;
  lines.forEach((line, index) => {
    if (!line) return;
    const band = bands[line.band];
    ctx.fillStyle = css(band.colour ?? ink);
    ring(DISC.r - index * pitch, (turn) => pitch * (0.09 + 0.35 * band.swell(turn, line.at) * (1 + (dark ? 0.2 : -0.45) * shine(turn))));
  });
  ctx.fillStyle = css(ink);
  ring(DISC.r + pitch * 2.2, () => 0.8);
}

function craters(ctx, plate) {
  ctx.lineCap = "butt";
  for (const { cx, cy, r } of plate.craters) {
    const ring = (radius, width, dash = [], from = 0, to = TAU) => {
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.arc(cx, cy, radius, from, to);
      ctx.stroke();
    };
    ring(r * 0.27, 1.6, [], 3.5, 8.2);
    ring(r * 0.46, 1.8);
    if (r > 25) ring(r * 0.72, 1.6, [r * 0.5, r * 0.12]);
    ring(r, 1.4, [r * 0.28, r * 0.1, r * 0.06, r * 0.1]);
  }
  ctx.setLineDash([]);
}

function dog(ctx, plate) {
  const { cup, gap } = plate;
  ctx.fill(new Path2D(plate.head));
  ctx.fill(new Path2D(plate.band));
  // Only whole bars are kept, on a grid from the earcup's middle, so the ear hears along a row.
  ctx.globalCompositeOperation = "destination-in";
  const bars = new Path2D();
  for (let y = cup.cy - 60 * BAR.y; y < cup.cy + 60 * BAR.y; y += BAR.y) {
    for (let x = cup.cx - 40 * BAR.x; x < cup.cx + 40 * BAR.x; x += BAR.x) bars.rect(x - BAR.x * BAR.wide / 2, y - BAR.y * BAR.high / 2, BAR.x * BAR.wide, BAR.y * BAR.high);
  }
  ctx.fill(bars);
  ctx.globalCompositeOperation = "destination-out";
  ctx.lineWidth = gap;
  ctx.stroke(new Path2D(plate.bandGap));
  ctx.beginPath(); ctx.arc(cup.cx, cup.cy, cup.r + gap, 0, TAU); ctx.fill();
  ctx.globalCompositeOperation = "source-over";
  ctx.beginPath(); ctx.arc(cup.cx, cup.cy, cup.r, 0, TAU); ctx.fill();
  ctx.globalCompositeOperation = "destination-out";
  ctx.lineWidth = 3.2;
  for (const r of cup.rings) { ctx.beginPath(); ctx.arc(cup.cx, cup.cy, r, 0, TAU); ctx.stroke(); }
  ctx.globalCompositeOperation = "source-over";
}
function arm(ctx, plate) {
  for (const part of plate.arm.parts) ctx.fill(new Path2D(part));
  ctx.beginPath(); ctx.arc(...plate.arm.liftEnd, 4.25, 0, TAU); ctx.fill();
  ctx.globalCompositeOperation = "destination-out";
  ctx.lineWidth = 1.8;
  ctx.beginPath(); ctx.arc(...plate.arm.screw, 7.5, 0, TAU); ctx.stroke();
  for (const hole of plate.arm.holes) { ctx.beginPath(); ctx.arc(...hole, 5.5, 0, TAU); ctx.fill(); }
  ctx.globalCompositeOperation = "source-over";
}

// The words that fit in `room`, with an ellipsis where they end early.
function fitted(ctx, words, room) {
  if (ctx.measureText(words).width <= room) return words;
  const letters = [...words];
  let low = 0, high = letters.length;
  while (low < high) { const middle = (low + high + 1) >> 1; if (ctx.measureText(`${letters.slice(0, middle).join("").trimEnd()}…`).width <= room) low = middle; else high = middle - 1; }
  return `${letters.slice(0, low).join("").trimEnd()}…`;
}
// A title takes one line at the largest size that holds it, then two.
function titleLines(ctx, words, room, font) {
  for (const size of [60, 52, 45]) { ctx.font = font(size); if (ctx.measureText(words).width <= room) return { size, lines: [words] }; }
  ctx.font = font(42);
  const parts = [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(words)].map(({ segment }) => segment);
  let first = "";
  while (parts.length && ctx.measureText(first + parts[0]).width <= room) first += parts.shift();
  if (!first) return { size: 42, lines: [fitted(ctx, words, room)] };
  return { size: 42, lines: [first.trimEnd(), fitted(ctx, parts.join("").trimStart(), room)].filter(Boolean) };
}

/**
 * Prints a sheet on `canvas`, `width` pixels wide. `bands` are the record's, from the rim in; `rows` are what is on it,
 * each { mark, title, by, colour }; `line` stands under the name and `made` in the lower corner.
 */
export function printPoster(canvas, { title, line = "", rows = [], bands, made = "", ink, ground, dark, sans, serif }, { width = FULL } = {}) {
  const scale = width / WIDE;
  canvas.width = width;
  canvas.height = Math.round(HIGH * scale);
  const ctx = canvas.getContext("2d");
  const plate = logoPlate({ reach: 420 });
  ctx.fillStyle = css(ground);
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // The grooves stop short of the dog, the craters and the arm, as in the logo.
  const record = layer(canvas);
  onPage(record, scale);
  grooves(record, { bands, ink, dark }, DISC.r * plate.record.inner / plate.record.rim);
  onDisc(record, scale, plate.record);
  record.globalCompositeOperation = "destination-out";
  record.lineJoin = "round";
  record.lineWidth = plate.halo * 2;
  for (const path of [plate.head, plate.band, ...plate.arm.parts]) { const shape = new Path2D(path); record.fill(shape); record.stroke(shape); }
  record.beginPath(); record.arc(plate.cup.cx, plate.cup.cy, plate.cup.r + plate.halo, 0, TAU); record.fill();
  for (const { cx, cy, r } of plate.craters) { record.beginPath(); record.arc(cx, cy, r + 9, 0, TAU); record.fill(); }
  record.globalCompositeOperation = "source-over";
  record.strokeStyle = record.fillStyle = css(ink);
  craters(record, plate);
  ctx.drawImage(record.canvas, 0, 0);
  for (const draw of [dog, arm]) {
    const over = layer(canvas);
    onDisc(over, scale, plate.record);
    over.fillStyle = css(ink);
    draw(over, plate);
    ctx.drawImage(over.canvas, 0, 0);
  }

  onPage(ctx, scale);
  ctx.textBaseline = "alphabetic";
  const room = WIDE - EDGE * 2;
  const heading = titleLines(ctx, title, room, (size) => `500 ${size}px ${serif}`);
  let y = 1046 - (heading.lines.length - 1) * 14;
  ctx.fillStyle = css(ink);
  for (const words of heading.lines) { ctx.fillText(words, EDGE - heading.size * 0.04, y); y += heading.size * 1.12; }
  // The line under it stands clear of the tail of a "g", however large the name is set.
  y += 25 + heading.size * 0.24 - heading.size * 1.12;
  if (line) { ctx.font = `400 16px ${sans}`; ctx.fillStyle = css(ink, 0.62); ctx.fillText(fitted(ctx, line, room), EDGE, y); }

  // As many columns as the names need, so a short list keeps its lines long.
  const large = rows.length <= 7 ? 1.32 : 1, type = (size) => `${size * large}px ${sans}`;
  const top = y + 48 + (large - 1) * 20, step = 20.5 * large, most = Math.min(ROWS, Math.floor((HIGH - EDGE - 20 - top) / step) + 1);
  const columns = rows.length <= most ? (rows.length > 7 ? 2 : 1) : rows.length <= most * 2 ? 2 : COLUMNS;
  const deep = Math.min(most, Math.ceil(rows.length / columns));
  const gutter = 30, wide = (room - gutter * (COLUMNS - 1)) / COLUMNS, span = columns === COLUMNS ? wide : (room - gutter) / 2;
  const held = rows.length > deep * columns ? deep * columns - 1 : rows.length;
  ctx.font = `400 ${type(13)}`;
  const marks = Math.max(18 * large, ...rows.slice(0, held).map((row) => ctx.measureText(row.mark).width)) + 12;
  rows.slice(0, held).forEach((row, index) => {
    const x = EDGE + Math.floor(index / deep) * (span + gutter), at = top + index % deep * step;
    ctx.font = `400 ${type(13)}`;
    ctx.fillStyle = css(row.colour ?? ink, row.colour ? 1 : 0.5);
    ctx.fillText(row.mark, x, at);
    ctx.font = `500 ${type(14)}`;
    ctx.fillStyle = css(ink);
    const name = fitted(ctx, row.title, (span - marks) * (row.by ? 0.68 : 1));
    ctx.fillText(name, x + marks, at);
    const after = marks + ctx.measureText(name).width + 9;
    ctx.font = `400 ${type(14)}`;
    ctx.fillStyle = css(ink, 0.55);
    if (row.by && span - after > 34) ctx.fillText(fitted(ctx, row.by, span - after), x + after, at);
  });
  if (held < rows.length) {
    ctx.font = `400 ${type(14)}`; ctx.fillStyle = css(ink, 0.55);
    ctx.fillText(`+ ${rows.length - held}`, EDGE + (columns - 1) * (span + gutter) + marks, top + (deep - 1) * step);
  }
  ctx.font = `400 12px ${sans}`;
  ctx.fillStyle = css(ink, 0.5);
  ctx.fillText("Moondog", EDGE, HIGH - 44);
  ctx.textAlign = "right";
  ctx.fillText(made, WIDE - EDGE, HIGH - 44);
  ctx.textAlign = "left";
  return canvas;
}

// The two papers it is printed on, the window's own light and dark (tokens.css), whatever theme the window wears.
const PAPERS = Object.freeze({
  light: { ink: [27, 26, 23], ground: [247, 246, 242], dark: false },
  dark: { ink: [236, 234, 228], ground: [20, 20, 19], dark: true },
});
// The title's face, by names a canvas resolves on a Mac, which finds neither New York nor ui-serif. The Latin faces come
// first, so a dash between two dates keeps its Latin width, and each other script finds its own after them.
const SERIF = '"Iowan Old Style", Charter, Georgia, "Songti SC", "Songti TC", "Hiragino Mincho ProN", AppleMyungjo, serif';
// A cover that answers slowly leaves its song in ink rather than keep the listener waiting.
const COVER_MS = 4000;
const soon = (promise) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, COVER_MS, null))]);

/**
 * The poster over the window: the sheet as it will be saved, its two papers and Save. `playlist` and `history` open it,
 * with a playlist and its entries, or with what the taste record shows (pressing.mjs, print).
 */
export function createPoster({ root, t, locale, dark, notice, native = globalThis.window?.moondogApp }) {
  const sheet = make("canvas", "poster-sheet");
  sheet.setAttribute("role", "img");
  const bar = make("div", "poster-bar");
  const papers = Object.keys(PAPERS).map((paper) => {
    const button = make("button", `poster-paper ${paper}`);
    button.type = "button";
    button.addEventListener("click", () => { if (paper !== chosen) { chosen = paper; print(); } });
    return button;
  });
  const save = make("button", "button primary");
  save.type = "button";
  bar.append(...papers, save);
  root.append(sheet, bar);
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  let chosen = "light", shown = null, asked = 0, opener = null;
  // On the screen the sheet is printed at the size it is seen, and at its full size only to be saved.
  const seen = new ResizeObserver(() => { if (shown && Math.abs(sheet.width - pixels()) > 1) print(); });
  const pixels = () => Math.round(Math.min(sheet.clientWidth, sheet.clientHeight * WIDE / HIGH) * (globalThis.devicePixelRatio || 1));

  function print(on = sheet, width = Math.max(1, pixels())) {
    const paper = PAPERS[chosen], style = getComputedStyle(document.documentElement);
    const coloured = (palette) => (palette ? grooveColours(palette, paper.dark)[0] : null);
    papers.forEach((button, index) => button.setAttribute("aria-pressed", String(Object.keys(PAPERS)[index] === chosen)));
    printPoster(on, {
      ...shown, ...paper, made: new Intl.DateTimeFormat(locale(), { dateStyle: "long" }).format(new Date()),
      bands: shown.bands.map((band) => ({ ...band, colour: coloured(band.palette) })),
      rows: shown.rows.map((row) => ({ ...row, colour: coloured(row.palette) })),
      sans: style.getPropertyValue("--sans"), serif: SERIF,
    }, { width });
  }
  function show(what) {
    shown = what;
    chosen = dark() ? "dark" : "light";
    root.setAttribute("aria-label", t()("poster"));
    sheet.setAttribute("aria-label", what.title);
    [t()("posterLight"), t()("posterDark")].forEach((words, index) => { papers[index].setAttribute("aria-label", words); papers[index].dataset.tip = words; });
    save.textContent = t()("posterSave");
    opener = document.activeElement;
    root.hidden = false;
    print();
    seen.observe(sheet);
    save.focus({ preventScroll: true });
  }
  function close() {
    asked += 1;
    if (root.hidden) return false;
    root.hidden = true;
    shown = null;
    seen.disconnect();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
    return true;
  }
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      const full = document.createElement("canvas");
      print(full, FULL);
      const blob = await new Promise((resolve) => full.toBlob(resolve, "image/png"));
      const saved = await native.savePicture({ name: shown.title, bytes: await blob.arrayBuffer() });
      if (saved) { close(); notice(t()("posterSaved")); }
    } catch { notice(t()("noticeFailed")); }
    save.disabled = false;
    if (!root.hidden) save.focus({ preventScroll: true });
  });
  root.addEventListener("click", (event) => { if (event.target === root) close(); });
  // A press beside the buttons leaves the focus on them, and no key typed here reaches the composer behind.
  root.addEventListener("pointerdown", (event) => { if (!event.target.closest("button")) event.preventDefault(); });
  root.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key !== "Tab") return;
    const all = [...papers, save], at = all.indexOf(document.activeElement);
    event.preventDefault();
    all[(at + (event.shiftKey ? -1 : 1) + all.length) % all.length].focus();
  });

  return {
    close,
    async playlist({ title, line, entries }) {
      const mine = ++asked;
      const covers = new Map(entries.map((entry) => [entryCover(entry), null]));
      covers.delete(null);
      await Promise.all([...covers.keys()].map(async (cover) => covers.set(cover, await soon(coverPalette(cover)))));
      if (mine !== asked) return;
      const palettes = entries.map((entry) => covers.get(entryCover(entry)) ?? null);
      show({ title, line,
        bands: entries.map((entry, index) => ({ ...songBand(entry), palette: palettes[index] })),
        rows: entries.map((entry, index) => ({ mark: String(index + 1), title: entry.title, by: entry.artist_credit ?? "", palette: palettes[index] })) });
    },
    history({ title, line, turns, loud }) {
      asked += 1;
      show({ title, line, bands: turns.map((turn) => playsBand(turn.plays, loud)), rows: turns.filter((turn) => turn.title).map(({ mark, title: name, by }) => ({ mark, title: name, by })) });
    },
  };
}
