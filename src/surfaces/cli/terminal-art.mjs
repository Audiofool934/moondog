import { logoFigure } from "../brand/logo.mjs";

export const LOGO_MOTION_FRAMES = 64;
export const LOGO_MOTION_INTERVAL_MS = 125;

const turn = Math.PI * 2;

/** Record layers from faintest to strongest, matching the logo's fine grooves and solid dog. */
export const RECORD_LAYERS = Object.freeze({ groove: 1, surface: 2, figure: 3 });

// Where the dog's eye would be, in the record's unit coordinates; layouts line the title up with it.
// The logo draws no eye, so neither does the record.
const eye = [0.22, -0.13];

// The dog and its headphones, measured from the logo (src/surfaces/brand/logo.mjs).
const figure = logoFigure();

const smallAscii = [
  "                  /",
  "      .-======-. /",
  "   .-'  .--.   [/]",
  "  /   /\\   o    \\",
  " /   /  \\___     \\",
  "|   ((o))== `>    |",
  "|    \\=======/    |",
  " \\    |====|    /",
  "  \\ o /====|   /",
  "   '-.______.-'",
];

const mediumAscii = [
  "                                  /",
  "              .-==========-.     //",
  "         .-=='  .------.    '==. [/]",
  "      .-'   .--'        '--.   '-/'",
  "    .'   .-'   (o)         '-.   '.",
  "   /   .'       /\\     (o)    '.   \\",
  "  /   /        /  \\            \\   \\",
  " |   |        / /\\ \\___         |   |",
  " |   |       / /  \\====='-.     |   |",
  " |   |      (( O ))======= `>   |   |",
  " |   |       \\_//========__/    |   |",
  " |   |       /==========|       |   |",
  "  \\   \\     /===========|      /   /",
  "   \\   '.  /============|    .'   /",
  "    '.   '-.___________   .-'   .'",
  "      '-.   '--._____.--'   .-'",
  "         '==-._________.-=='",
];

const largeAscii = [
  "                                               /",
  "                                             //",
  "                  .-================-.     .//",
  "             .-=='  .------------.    '==. [//]",
  "          .-'   .--'   .------.   '--.   '-./'",
  "       .-'   .-'   .--'        '--.   '-.   '-.",
  "     .'   .-'   .-'                '-.   '-.   '.",
  "    /   .'   .-'   ((o))    /\\       '-.   '.   \\",
  "   /   /   .'             /  \\    (o)  '.   \\   \\",
  "  /   /   /             / /\\ \\           \\   \\   \\",
  " |   |   |             / /  \\ \\____       |   |   |",
  " |   |   |            / /    \\======'-.   |   |   |",
  " |   |   |           / /      \\========'-.|   |   |",
  " |   |   |    o     ((  O  ))=========== `>   |   |",
  " |   |   |           \\___//==============/|   |   |",
  " |   |   |            /=================/ |   |   |",
  " |   |   |           /============|       |   |   |",
  "  \\   \\   \\         /=============|      /   /   /",
  "   \\   \\   '.      /==============|    .'   /   /",
  "    \\   '.   '-.  /===============| .-'   .'   /",
  "     '.   '-.   '-._______________.-'   .-'   .'",
  "       '-.   '-.   '--._______.--'   .-'   .-'",
  "          '-.   '--._____________.--'   .-'",
  "             '==-._________________.-=='",
];

// Where the outline crosses the height y, from left to right. A point is inside when an odd number of
// crossings lie to its right.
function crossingsAt(y, points) {
  const crossings = [];
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
    const [ax, ay] = points[index];
    const [bx, by] = points[previous];
    if ((ay > y) !== (by > y)) crossings.push((bx - ax) * (y - ay) / (by - ay) + ax);
  }
  return crossings.sort((left, right) => left - right);
}

function drawing(columns, rows, cellAspect) {
  const width = columns * 2;
  const height = rows * 4;
  // Each dot remembers which layer inked it, so callers can tone the record like the logo.
  const dots = new Uint8Array(width * height);
  let layer = RECORD_LAYERS.figure;
  // A Braille dot is as tall as a quarter cell and as wide as half of one.
  const stretch = cellAspect / 2;
  const radius = Math.min((width - 4) / 2.35, (height - 4) * stretch / 2.24);
  const centerX = (width - 1) / 2 - radius * 0.09;
  const centerY = (height - 1) / 2 + radius * 0.045 / stretch;
  const pixel = 1 / radius;

  function scan(left, top, right, bottom, predicate, ink) {
    for (let y = Math.max(0, Math.floor(centerY + top * radius / stretch)); y <= Math.min(height - 1, Math.ceil(centerY + bottom * radius / stretch)); y += 1) {
      for (let x = Math.max(0, Math.floor(centerX + left * radius)); x <= Math.min(width - 1, Math.ceil(centerX + right * radius)); x += 1) {
        const nx = (x - centerX) / radius;
        const ny = (y - centerY) * stretch / radius;
        if (predicate(nx, ny, x, y)) dots[y * width + x] = ink ? layer : 0;
      }
    }
  }

  function circle(x, y, size, lineWidth = pixel, ink = true) {
    const half = lineWidth / 2;
    scan(x - size - half, y - size - half, x + size + half, y + size + half,
      (nx, ny) => Math.abs(Math.hypot(nx - x, ny - y) - size) <= half, ink);
  }

  function disc(x, y, size, ink = true) {
    scan(x - size, y - size, x + size, y + size,
      (nx, ny) => Math.hypot(nx - x, ny - y) <= size, ink);
  }

  function line(points, thickness = pixel, ink = true) {
    for (let index = 1; index < points.length; index += 1) {
      const [ax, ay] = points[index - 1];
      const [bx, by] = points[index];
      const length = Math.hypot(bx - ax, by - ay);
      const steps = Math.max(1, Math.ceil(length * radius * 2));
      for (let step = 0; step <= steps; step += 1) {
        const t = step / steps;
        disc(ax + (bx - ax) * t, ay + (by - ay) * t, thickness / 2, ink);
      }
    }
  }

  function polygon(points, ink, mosaic = false) {
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    // The scan goes row by row, so the outline is walked once a row and not once a dot.
    let row = null;
    let crossings = [];
    let passed = 0;
    const inside = (x, y, dy) => {
      if (dy !== row) { row = dy; crossings = crossingsAt(y, points); passed = 0; }
      while (passed < crossings.length && crossings[passed] <= x) passed += 1;
      return (crossings.length - passed) % 2 === 1;
    };
    scan(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys),
      (x, y, dx, dy) => inside(x, y, dy)
        // The dog is the key visual's mosaic: bars three dots high and five wide, a dot apart.
        && (!mosaic || (dy % 4 < 3 && dx % 6 < 5)), ink);
  }

  const paintLayer = (value) => { layer = value; };
  return { dots, width, height, radius, centerX, centerY, pixel, circle, disc, line, polygon, paintLayer };
}

// The tonearm in the record's unit coordinates: the disc has radius 1 around 0,0.
const shapes = {
  arm: [[1.17, -1.095], [0.91, -0.8]],
  cartridge: [[0.92, -0.845], [0.998, -0.777], [0.808, -0.567], [0.73, -0.635]],
  // Two short highlights ride fixed grooves as the record turns: the groove's place from the rim, its angle, its length.
  highlights: [[1, -0.91, 0.12], [3, 2.44, 0.09]],
};

/** The shapes the record is drawn from, for surfaces that draw it as vectors, such as the window's small mark. */
export function lunarRecordShapes() {
  return structuredClone({ eye, ...shapes, grooves: [1, 0.91, 0.8, 0.66] });
}

// The tonearm swings about its pivot, the arm's first point; a negative swing turns it off the record.
// Only an arm at rest on the record touches a groove, where its contact pulses as the record turns.
function paintTonearm({ pixel, disc, line, polygon }, rotation, swing = 0) {
  const [pivotX, pivotY] = shapes.arm[0];
  const [cosine, sine] = [Math.cos(swing), Math.sin(swing)];
  const swung = ([x, y]) => [pivotX + (x - pivotX) * cosine - (y - pivotY) * sine, pivotY + (x - pivotX) * sine + (y - pivotY) * cosine];
  const cartridge = shapes.cartridge.map(swung);
  line(shapes.arm.map(swung), Math.max(pixel * 1.8, 0.03));
  polygon(cartridge, true);
  line([...cartridge, cartridge[0]], pixel);
  disc(...swung([0.914, -0.764]), Math.max(pixel * 0.7, 0.021), false);
  line([[0.775, -0.615], [0.735, -0.559]].map(swung), pixel * 1.3);
  if (swing) return;
  const pulse = Math.sin(rotation * 4);
  const angle = -0.612 + pulse * pixel * 0.85;
  disc(Math.cos(angle) * 0.928, Math.sin(angle) * 0.928, pixel * (0.95 + pulse * 0.15));
}

// The record as a field of dots, two across and four down per terminal cell, each marked with its layer.
function paint(columns, rows, phase, cellAspect, tonearm = true) {
  const art = drawing(columns, rows, cellAspect);
  const { radius, pixel, circle, disc, line, polygon, paintLayer } = art;
  const detail = radius >= 39 ? 2 : radius >= 27 ? 1 : 0;
  const grooves = detail === 2
    ? [1, 0.975, 0.935, 0.895, 0.85, 0.8, 0.74, 0.67, 0.59, 0.51]
    : detail === 1 ? [1, 0.955, 0.89, 0.82, 0.74, 0.64, 0.53]
      : [1, 0.91, 0.8, 0.66];
  paintLayer(RECORD_LAYERS.groove);
  // A full dot keeps each ring continuous through its diagonals without merging neighbours.
  for (const groove of grooves) circle(0, 0, groove, pixel);
  paintLayer(RECORD_LAYERS.surface);

  const rotation = phase / LOGO_MOTION_FRAMES * turn;
  const cosine = Math.cos(rotation);
  const sine = Math.sin(rotation);

  const craters = [
    [-0.5, -0.64, 0.068], [0.47, -0.54, 0.057], [0.73, 0.28, 0.05],
    ...(detail > 0 ? [[-0.71, -0.02, 0.047], [-0.57, 0.68, 0.047], [0.3, 0.81, 0.059]] : []),
  ];
  for (const [originalX, originalY, size] of craters) {
    const x = originalX * cosine - originalY * sine;
    const y = originalX * sine + originalY * cosine;
    disc(x, y, size + pixel * 2, false);
    circle(x, y, size, pixel);
    if (size * radius > 2.8) circle(x + pixel * 0.5, y + pixel * 0.3, size * 0.53, pixel * 0.8);
  }

  // These short highlights follow fixed grooves; the record geometry never deforms.
  // Painting the portrait afterward keeps the moving surface behind the dog and headphones.
  for (const [index, offset, length] of shapes.highlights) {
    const groove = grooves[index];
    const angle = rotation + offset;
    const points = Array.from({ length: 13 }, (_, index) => {
      const position = angle - length + index / 12 * length;
      return [Math.cos(position) * groove, Math.sin(position) * groove];
    });
    line(points, pixel * 1.65);
    disc(Math.cos(angle) * groove, Math.sin(angle) * groove, pixel * 1.1);
  }

  paintLayer(RECORD_LAYERS.figure);
  // Like the logo, a clear halo separates the dog from the grooves around it.
  const { head, headEdge, bandCenter, bandGap, gap, cup } = figure;
  line(headEdge, pixel * 4.5, false);
  line(bandCenter, Math.max(pixel * 7, 0.11), false);
  polygon(head, false);
  polygon(head, true, true);
  line(headEdge, pixel * 0.8);
  // As in the logo, a gap parts the band from the head.
  line(bandGap, Math.max(gap, pixel * 2), false);

  line(bandCenter, Math.max(pixel * 3.5, 0.065));
  line(bandCenter, Math.max(pixel * 1.2, 0.025), false);
  const [earX, earY] = cup.center;
  disc(earX, earY, cup.radius + pixel * 1.6, false);
  circle(earX, earY, cup.radius, pixel * 1.1);
  circle(earX, earY, cup.radius * 0.69, pixel);
  if (detail > 0) circle(earX, earY, cup.radius * 0.35, pixel);
  else disc(earX, earY, pixel * 0.9);

  if (tonearm) paintTonearm(art, rotation);
  return art;
}

function braille(columns, rows, phase, cellAspect) {
  const art = paint(columns, rows, phase, cellAspect);
  const { radius } = art;
  const bit = [[1, 8], [2, 16], [4, 32], [64, 128]];
  const tones = [];
  const lines = Array.from({ length: rows }, (_, row) => {
    const rowTones = [];
    const line = Array.from({ length: columns }, (_, column) => {
      let mask = 0;
      let tone = 0;
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 2; x += 1) {
          const value = art.dots[(row * 4 + y) * art.width + column * 2 + x];
          if (value) mask |= bit[y][x];
          tone = Math.max(tone, value);
        }
      }
      rowTones.push(tone);
      return mask ? String.fromCodePoint(0x2800 + mask) : " ";
    }).join("");
    tones.push(rowTones);
    return line;
  });
  // The disc's own center in cells; the tonearm reaches past it, so layouts align on this.
  const stretch = cellAspect / 2;
  const cell = (x, y) => [(art.centerX + x * radius + 0.5) / 2, (art.centerY + y * radius / stretch + 0.5) / 4];
  return { lines, tones, center: cell(0, 0), eye: cell(...eye), radius: [radius / 2, radius / stretch / 4] };
}

function ascii(columns, rows, phase) {
  const templates = [
    { lines: largeAscii, orbit: [25.5, 12.5, 22, 9.5], needle: [37, 6] },
    { lines: mediumAscii, orbit: [18, 8.5, 15.5, 6.9], needle: [29, 4] },
    { lines: smallAscii, orbit: [9, 5.2, 7.7, 3.7], needle: [14, 3] },
  ];
  const selected = templates.find(({ lines }) => lines.length <= rows && Math.max(...lines.map((line) => line.length)) <= columns);
  const template = selected?.lines ?? [" .-o-.", "/ (o)>\\", "\\___/ "];
  const width = Math.max(...template.map((line) => line.length));
  const left = Math.max(0, Math.floor((columns - width) / 2));
  const top = Math.max(0, Math.floor((rows - template.length) / 2));
  const animated = template.map((line) => Array.from(line.padEnd(width)));
  if (selected) {
    const [centerX, centerY, radiusX, radiusY] = selected.orbit;
    const [needleX, needleY] = selected.needle;
    const angle = phase / LOGO_MOTION_FRAMES * turn - 2.17;
    // A crater and two lighter groove marks travel around the hand-drawn perimeter.
    for (const [offset, mark] of [[-0.19, "."], [2.47, ":"], [0, "o"]]) {
      const x = Math.round(centerX + Math.cos(angle + offset) * radiusX);
      const y = Math.round(centerY + Math.sin(angle + offset) * radiusY);
      if (x >= needleX && y <= needleY) continue;
      if (animated[y]?.[x] !== undefined) animated[y][x] = mark;
    }
  }
  const lines = Array.from({ length: rows }, (_, row) => {
    const content = animated[row - top]?.join("") ?? "";
    return (" ".repeat(left) + content).slice(0, columns).padEnd(columns);
  });
  const [centerX, centerY, radiusX, radiusY] = selected?.orbit ?? [width / 2, template.length / 2, width / 2, template.length / 2];
  return {
    lines,
    center: [left + centerX + 0.5, top + centerY + 0.5],
    eye: [left + centerX + eye[0] * radiusX + 0.5, top + centerY + eye[1] * radiusY + 0.5],
    radius: [radiusX, radiusY],
  };
}

/**
 * Original terminal drawing, composed from geometry and hand-lettered ASCII.
 * Braille uses a 2-by-4 dot grid; cellAspect (cell height over width) keeps the record round,
 * and the default 2 suits a typical 1:2 terminal cell.
 * phase advances the moon surface and groove highlights through an eight-second loop.
 * The portrait and cartridge stay fixed; scheduling and motion preferences belong to the caller.
 * Every cell also gets a RECORD_LAYERS tone, so each layer can take its own ink.
 */
export function renderLunarRecordLayers({ columns = 56, rows = 24, style = "braille", phase = 0, cellAspect = 2 } = {}) {
  const width = Number.isFinite(columns) ? Math.max(0, Math.floor(columns)) : 56;
  const height = Number.isFinite(rows) ? Math.max(0, Math.floor(rows)) : 24;
  if (!width || !height) {
    const center = [width / 2, height / 2];
    return { lines: Array.from({ length: height }, () => ""), tones: Array.from({ length: height }, () => []), center, eye: center, radius: center };
  }
  const frame = Number.isFinite(phase)
    ? ((Math.floor(phase) % LOGO_MOTION_FRAMES) + LOGO_MOTION_FRAMES) % LOGO_MOTION_FRAMES
    : 0;
  if (style === "ascii" || width < 20 || height < 9) {
    // Hand-lettered ASCII has no separable layers; it keeps one ink.
    const { lines, ...geometry } = ascii(width, height, frame);
    return { lines, ...geometry, tones: lines.map((line) => Array.from(line, (character) => character === " " ? 0 : RECORD_LAYERS.figure)) };
  }
  const aspect = Number.isFinite(cellAspect) ? Math.min(3, Math.max(1.5, cellAspect)) : 2;
  return braille(width, height, frame, aspect);
}

/**
 * The same record as dots rather than Braille characters, for surfaces that draw their own dots,
 * such as the desktop window's canvas. Dots sit on a square grid of width x height, row by row;
 * each holds 0 or the RECORD_LAYERS value that inked it. With tonearm: false the arm is left out, for
 * a surface that draws it apart with renderTonearmDots so it can lift. centerX, centerY and radius
 * place the record's unit coordinates on the grid, in dots.
 */
export function renderLunarRecordDots({ columns = 56, rows = 28, phase = 0, tonearm = true } = {}) {
  const frame = Number.isFinite(phase) ? ((Math.floor(phase) % LOGO_MOTION_FRAMES) + LOGO_MOTION_FRAMES) % LOGO_MOTION_FRAMES : 0;
  const { dots, width, height, centerX, centerY, radius } = paint(Math.max(10, Math.floor(columns)), Math.max(5, Math.floor(rows)), frame, 2, tonearm);
  return { dots, width, height, centerX, centerY, radius };
}

/**
 * The tonearm alone, on the same grid as renderLunarRecordDots, swung `swing` radians about its pivot
 * (negative lifts it off the record). At rest on the record its contact follows the record's phase.
 */
export function renderTonearmDots({ columns = 56, rows = 28, phase = 0, swing = 0 } = {}) {
  const art = drawing(Math.max(10, Math.floor(columns)), Math.max(5, Math.floor(rows)), 2);
  art.paintLayer(RECORD_LAYERS.figure);
  paintTonearm(art, (Number.isFinite(phase) ? phase : 0) / LOGO_MOTION_FRAMES * turn, Number.isFinite(swing) ? swing : 0);
  return { dots: art.dots, width: art.width, height: art.height };
}

/** Five-pixel letterforms, packed into three terminal rows without color or escapes. */
export function renderMoondogWordmark() {
  const letters = {
    M: ["10001", "11011", "10101", "10001", "10001"],
    O: ["01110", "10001", "10001", "10001", "01110"],
    N: ["10001", "11001", "10101", "10011", "10001"],
    D: ["11110", "10001", "10001", "10001", "11110"],
    G: ["01110", "10000", "10111", "10001", "01110"],
  };
  const blocks = [" ", "▄", "▀", "█"];
  return Array.from({ length: 3 }, (_, row) => Array.from("MOONDOG", (letter) =>
    Array.from({ length: 5 }, (_, column) => {
      const upper = letters[letter][row * 2][column] === "1" ? 2 : 0;
      const lower = letters[letter][row * 2 + 1]?.[column] === "1" ? 1 : 0;
      return blocks[upper + lower];
    }).join(""),
  ).join(" "));
}
