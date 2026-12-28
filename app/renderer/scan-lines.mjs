// The lines under the composer: a few lines of the record's picture tube (engraving.mjs), hanging from its lower edge.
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
// CSS pixels from one row to the next and the thickness of a line; the middle of the first row.
const PITCH = 3, THICK = 2, FIRST = 2.2;
// The strength of the first row in the middle, on light and on dark, and of the light round the lines.
const INK = { light: 0.5, dark: 0.54 }, GLOW = { light: 0.24, dark: 0.45 };

const smooth = (from, to, x) => { const k = Math.min(1, Math.max(0, (x - from) / (to - from))); return k * k * (3 - 2 * k); };
const ends = (along) => smooth(0, 0.16, along) * smooth(0, 0.16, 1 - along);

/** How strong a line is, 1 at the most: `row` rows down, `along` the composer from 0 to 1. */
export const strength = (row, along) => (1 - row / ROWS) ** 1.5 * (1 - Math.abs(along * 2 - 1) ** 1.7);

/** How many rows deep the lines reach, at `places` even steps along the composer. */
export function createReach({ random = Math.random } = {}) {
  const swells = createSwells({ count: 9, random });
  let depths = new Float32Array(0);
  const rest = (along) => REST * ends(along);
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
        const along = at / (depths.length - 1), to = Math.min(ROWS, REST + swells.height(along * 2 - 1) * SWELL) * ends(along);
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
  let last = 0;

  // One row, thinning where it ends and where it drops out, as one shape for each unbroken piece.
  function trace(row, y, depths) {
    let piece = null;
    const close = () => {
      if (piece?.length > 1) {
        piece.forEach(([x, half], at) => (at ? context.lineTo(x, y - half) : context.moveTo(x, y - half)));
        for (const [x, half] of piece.reverse()) context.lineTo(x, y + half);
        context.closePath();
      }
      piece = null;
    };
    for (let x = 0; x < depths.length; x += 1) {
      const left = depths[x] - row;
      const half = left <= 0 ? 0 : THICK / 2 * smooth(0, 1.5, left) * smooth(-0.08, 0.08, lost[row][x] - 0.3 + Math.min(0.12, left * 0.05));
      if (half < 0.06) close();
      else (piece ??= []).push([x, half]);
    }
    close();
  }
  function paint() {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (width < 2 || !height) return;
    const ratio = devicePixelRatio || 1, [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (canvas.width !== w || canvas.height !== h) {
      [canvas.width, canvas.height] = [w, h];
      [soft.width, soft.height] = [Math.ceil(w / 4), Math.ceil(h / 4)];
    }
    if (lost[0]?.length !== width) lost = dropsOut(width);
    const depths = reach.at(width), scheme = colour.dark ? "dark" : "light", ink = colour.ink.join(" ");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    // Whole device pixels between rows, so every row is as sharp as the next.
    const pitch = Math.round(PITCH * ratio) / ratio;
    for (let row = 0; row < ROWS; row += 1) {
      const fade = context.createLinearGradient(0, 0, width, 0);
      for (let stop = 0; stop <= 12; stop += 1) fade.addColorStop(stop / 12, `rgb(${ink} / ${(INK[scheme] * strength(row, stop / 12)).toFixed(4)})`);
      context.fillStyle = fade;
      context.beginPath();
      trace(row, FIRST + row * pitch, depths);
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
