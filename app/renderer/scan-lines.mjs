// The lines under the composer: a few lines of the record's picture tube (engraving.mjs), lying along its lower edge
// and round its lower corners, each as far from the edge all the way.
// With Move with the music on they reach further down where a swell stands (swells.mjs); without it, and with reduced
// motion, they lie still.
//
// They are drawn lightly, and fainter the further they are from the composer: downward, and toward both ends. That
// belongs to the place, so the music changes only how far down they reach, never how strong they are. Where a line
// drops out belongs to the glass, and stands still too.
import { look, onLook } from "./halftone.mjs";
import { motion } from "./music-motion.mjs";
import { createSwells } from "./swells.mjs";

export const ROWS = 7;
// How many rows are there in silence, how many more a swell of 1 would add, and the most rows a second any place moves.
const REST = 1.9, SWELL = 17, FASTEST = 3;
// The swells sway less often than the distance in the scenes does.
const CALM = 0.4;
// CSS pixels from one row to the next and the thickness of a line; how far the first row's middle is from the composer.
const PITCH = 3, THICK = 2, FIRST = 3.2;
// The room the canvas has beside the composer and under it, as the stylesheet gives it.
const BESIDE = 10, UNDER = 23;
// The strength of the first row in the middle, on light and on dark, and of the light round the lines.
const INK = { light: 0.5, dark: 0.54 }, GLOW = { light: 0.24, dark: 0.45 };

const smooth = (from, to, x) => { const k = Math.min(1, Math.max(0, (x - from) / (to - from))); return k * k * (3 - 2 * k); };
const ends = (along) => smooth(0, 0.16, along) * smooth(0, 0.16, 1 - along);

/**
 * How strong a line is, 1 at the most: `row` rows down, `along` the edge from 0 to 1. `corner` is a corner's share of
 * the edge: the lines come round it and are gone before its upper end.
 */
export const strength = (row, along, corner = 0.03) => (1 - row / ROWS) ** 1.5 * (1 - 0.62 * (along * 2 - 1) ** 2) * smooth(corner * 0.2, corner * 2.6, Math.min(along, 1 - along));

/**
 * The composer's lower edge at even steps of about a pixel, from the upper end of its left corner round to that of its
 * right one: `x` from its left side, `y` down from where the corners begin, and which way is out. A corner is
 * a superellipse, as CSS draws it: `bend` 1 is round, and more is squarer.
 */
export function lowerEdge(width, radius, bend = 1) {
  const power = 2 / 2 ** bend, corner = [[0, 0]];
  let long = 0;
  for (let step = 1, next = 1, from = corner[0]; step <= 2000; step += 1) {
    const turn = step / 2000 * Math.PI / 2, to = [radius * (1 - Math.cos(turn) ** power), radius * Math.sin(turn) ** power];
    long += Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (long >= next) { corner.push(to); next += 1; }
    from = to;
  }
  const points = [...corner];
  for (let x = Math.ceil(radius); x <= width - radius; x += 1) points.push([x, radius]);
  for (const [x, y] of corner.toReversed()) points.push([width - x, y]);
  return points.map(([x, y], at) => {
    const [a, b] = [points[Math.max(0, at - 1)], points[Math.min(points.length - 1, at + 1)]], away = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return { x, y, out: [-(b[1] - a[1]) / away, (b[0] - a[0]) / away], corner: corner.length / points.length };
  });
}
// How the field's corners bend: CSS says "superellipse(1.5)", "round", or nothing where it knows only round ones.
const bendOf = (style) => Number(/superellipse\(([\d.]+)\)/u.exec(style.cornerBottomLeftShape ?? "")?.[1] ?? 1);

/** How many rows deep the lines reach, at `places` even steps along the composer. */
export function createReach({ random = Math.random } = {}) {
  const swells = createSwells({ count: 9, random });
  let depths = new Float32Array(0);
  // The first row goes all the way round; the others end one after another before it.
  const rest = (along) => REST * (0.62 + 0.38 * ends(along));
  return {
    /** The depths for this many places; in another number they start again from rest. */
    at(places) {
      if (depths.length !== places) depths = Float32Array.from({ length: places }, (_, at) => rest(at / (places - 1)));
      return depths;
    },
    step(seconds, { loud, depths: notes, sway }) {
      swells.step(seconds, { loud: loud[0], notes: notes[0], sway: sway * CALM });
      const most = FASTEST * seconds;
      depths.forEach((depth, at) => {
        const along = at / (depths.length - 1), to = Math.min(ROWS, rest(along) + swells.height(along * 2 - 1) * SWELL * ends(along));
        depths[at] = depth + Math.min(most, Math.max(-most, to - depth));
      });
    },
    settle() { depths = depths.map((_, at) => rest(at / (depths.length - 1))); },
  };
}

// Where each row drops out, 0 to 1, for every pixel along it: by chance, the same for as long as the window is open.
const CHANCES = Float32Array.from({ length: 1024 }, () => Math.random());
function noise(x, from) {
  const whole = Math.floor(x), k = x - whole, a = CHANCES[(whole + from) % 1024], b = CHANCES[(whole + from + 1) % 1024];
  return a + (b - a) * k * k * (3 - 2 * k);
}
// Each row has lengths of its own, so no two rows break at the same places.
const dropsOut = (width) => Array.from({ length: ROWS }, (_, row) => {
  const [long, short] = [13 + 6 * CHANCES[row], 4 + 2 * CHANCES[row + ROWS]], from = CHANCES[row + ROWS * 2] * 400;
  return Float32Array.from({ length: width }, (_each, x) => noise(x / long + from, row * 149) * 0.7 + noise(x / short + from, row * 149 + 71) * 0.3);
});

/** Draws the lines under `field`, moving with `music`. */
export function drawScanLines(field, music = motion) {
  if (!field) return;
  const canvas = document.createElement("canvas");
  canvas.className = "field-lines";
  canvas.setAttribute("aria-hidden", "true");
  field.append(canvas);
  const context = canvas.getContext("2d");
  const soft = document.createElement("canvas"), softly = soft.getContext("2d");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const reach = createReach();
  let colour = look();
  let lost = [];
  let edge = [];
  let shape = "";
  let last = 0;

  // One row, `off` from the edge, thinning where it ends and where it drops out, as one shape for each unbroken piece.
  function trace(row, off, depths) {
    let piece = null;
    const place = ([at, half], side) => {
      const { x, y, out } = edge[at], away = off + half * side;
      return [BESIDE + x + out[0] * away, y + out[1] * away];
    };
    const close = () => {
      if (piece?.length > 1) {
        piece.forEach((each, at) => context[at ? "lineTo" : "moveTo"](...place(each, -1)));
        for (const each of piece.reverse()) context.lineTo(...place(each, 1));
        context.closePath();
      }
      piece = null;
    };
    for (let at = 0; at < depths.length; at += 1) {
      const left = depths[at] - row, along = at / (depths.length - 1), near = Math.min(along, 1 - along), { corner } = edge[at];
      // Toward the ends a line is whole, and runs out to a hair instead of breaking off.
      const whole = 0.4 * (1 - ends(along));
      const half = left <= 0 ? 0 : THICK / 2 * smooth(0, 1.5, left) * smooth(-0.08, 0.08, lost[row][at] - 0.3 + whole + Math.min(0.12, left * 0.05)) * smooth(0, corner * 3, near) ** 0.5;
      if (half < 0.06) close();
      else (piece ??= []).push([at, half]);
    }
    close();
  }
  // A row's ink from end to end. In the corners it follows the edge, where a pixel across is several along.
  function inkOf(row, off, ink, most) {
    const place = ({ x, out }) => BESIDE + x + out[0] * off, first = place(edge[0]), wide = place(edge.at(-1)) - first;
    const fade = context.createLinearGradient(first, 0, first + wide, 0), last = edge.length - 1, turn = Math.ceil(edge[0].corner * last * 3);
    for (let at = 0; at <= last; at += at < turn || at >= last - turn ? 2 : Math.min(24, last - turn - at)) {
      fade.addColorStop(Math.min(1, Math.max(0, (place(edge[at]) - first) / wide)), `rgb(${ink} / ${(most * strength(row, at / last, edge[at].corner)).toFixed(4)})`);
    }
    return fade;
  }
  function paint() {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (width < 100 || !height) return;
    const ratio = devicePixelRatio || 1, [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (canvas.width !== w || canvas.height !== h) {
      [canvas.width, canvas.height] = [w, h];
      [soft.width, soft.height] = [Math.ceil(w / 4), Math.ceil(h / 4)];
    }
    const wide = width - BESIDE * 2, radius = height - UNDER, bend = bendOf(getComputedStyle(field));
    if (shape !== (shape = `${wide} ${radius} ${bend}`)) {
      edge = lowerEdge(wide, radius, bend);
      lost = dropsOut(edge.length);
    }
    const depths = reach.at(edge.length), scheme = colour.dark ? "dark" : "light", ink = colour.ink.join(" ");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    // Whole device pixels between rows, so every row is as sharp as the next.
    const pitch = Math.round(PITCH * ratio) / ratio;
    for (let row = 0; row < ROWS; row += 1) {
      const off = FIRST + row * pitch;
      context.fillStyle = inkOf(row, off, ink, INK[scheme]);
      context.beginPath();
      trace(row, off, depths);
      context.fill();
    }
    // Light spreads softly round them, as it does round the record.
    softly.clearRect(0, 0, soft.width, soft.height);
    softly.filter = "blur(1.6px)";
    softly.drawImage(canvas, 0, 0, soft.width, soft.height);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalCompositeOperation = "destination-over";
    context.globalAlpha = GLOW[scheme];
    context.drawImage(soft, 0, 0, w, h);
    context.globalAlpha = 1;
    // None of it falls on the composer itself.
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.globalCompositeOperation = "destination-out";
    context.fillStyle = "#000";
    context.beginPath();
    for (const { x, y } of edge) context.lineTo(BESIDE + x, y);
    context.fill();
    context.globalCompositeOperation = "source-over";
  }

  music.draw((values, now) => {
    const seconds = last ? Math.min(0.1, (now - last) / 1000) : 0;
    last = values.level === 0 ? 0 : now;
    if (still.matches || values.level === 0) reach.settle();
    else reach.step(seconds, values);
    paint();
  });
  new ResizeObserver(paint).observe(canvas);
  onLook(() => { colour = look(); paint(); });
}
