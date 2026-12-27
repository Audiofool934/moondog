// The sleeve of a track Moondog made: a small print, drawn as an SVG, never an image model.
// It reads only the track's receipt: the seed, what shaped the sound, and how loud the track ran from
// start to end. So one track always has one cover, and a stream that keeps only its newest audio
// still draws every cover. The loud band across the middle is the track itself; the field behind it
// takes its shape from the seed and its colour from the track's textures, genres and moods.
// The window shows the print: an engraving on paper in one ink and one tint, as the record above the words is. Its
// lines are a record's grooves or hills over water under a moon, and they swell where the track is loud. A terminal
// shows the same cover as a grid of characters (`lines`), with the track's readout above and below.
import { open, readFile } from "node:fs/promises";
import path from "node:path";

// How many loudness readings a receipt keeps, from the start of the track to its end.
export const LOUDNESS_POINTS = 64;
// The terminal's grid: 40 columns by 24 rows.
const COLUMNS = 40;
const ROWS = 24;
// The rows the art fills; the rows above and below carry the readout.
const ART_TOP = 2;
const ART_ROWS = 19;
// The print: a 600-point square sheet, and the way from one engraved line to the next. A thumbnail of 40 points still
// shows about as many lines as it has pixels to draw them, so it settles into even tones.
const SIZE = 600;
const PITCH = 15;
// The steps a line is drawn in, in points.
const STEP = 12;
// How much of the pitch a line fills: on bare paper, what the field adds, and in the loud band at its edge and its middle.
const WIDTH = { bare: 0.09, field: 0.3, edge: 0.46, middle: 0.86 };
// The tint that lies flat under the band, so the track reads at any size.
const FLAT = 0.3;
// The band's half height as a share of the sheet: the quietest stretch, what the loudest adds, and how much of
// the sheet's height the whole band may take against the terminal's band.
const BAND = { least: 0.06, most: 0.36, reach: 0.68 };
// Where the band's middle lies on the print, and how far it reaches above and below: even across a record, and over
// water as hills with their shorter reflection.
const ACROSS = { rings: { middle: 0.5, above: 1, below: 1 }, waves: { middle: 0.7, above: 1, below: 0.5 } };
// The skyline: its lowest stretch and what its highest adds, as shares of the sheet. A track that hardly changes keeps a low one.
const HILLS = { low: 0.13, rise: 0.25, least: 0.3 };
// The reflection's lines against the hills'.
const REFLECTED = 0.5;
// How far the lines of the paper run in under the band, and the band's run out past it, before the band's outline cuts both.
const LAP = STEP * 2;
const COVER_VERSION = 3;

// ── Loudness ──────────────────────────────────────────────────────────────────────────────────

/**
 * How loud a WAV runs from start to end: `points` readings from 0 (30 dB under its loudest stretch,
 * or quieter) to 1 (its loudest). Reads 16-, 24- and 32-bit PCM and 32-bit float. Null when the file
 * is not a WAV it can read.
 */
export async function readLoudness(file, points = LOUDNESS_POINTS) {
  const handle = await open(file, "r");
  try {
    const size = (await handle.stat()).size;
    const head = Buffer.alloc(12);
    await handle.read(head, 0, 12, 0);
    if (head.toString("ascii", 0, 4) !== "RIFF" || head.toString("ascii", 8, 12) !== "WAVE") return null;
    let format = null;
    let data = null;
    for (let offset = 12; offset + 8 <= size && !data;) {
      const chunk = Buffer.alloc(8);
      await handle.read(chunk, 0, 8, offset);
      const id = chunk.toString("ascii", 0, 4);
      const length = chunk.readUInt32LE(4);
      if (id === "fmt ") {
        const body = Buffer.alloc(Math.min(length, 40));
        await handle.read(body, 0, body.length, offset + 8);
        let code = body.readUInt16LE(0);
        // WAVE_FORMAT_EXTENSIBLE names the real format in its subformat.
        if (code === 0xfffe && body.length >= 26) code = body.readUInt16LE(24);
        format = { code, channels: body.readUInt16LE(2), bits: body.readUInt16LE(14) };
      } else if (id === "data") {
        data = { start: offset + 8, length: Math.min(length, size - offset - 8) };
      }
      offset += 8 + length + (length % 2);
    }
    if (!format || !data || !format.channels) return null;
    const bytes = format.bits / 8;
    const sample = format.code === 3 && format.bits === 32 ? (buffer, at) => buffer.readFloatLE(at)
      : format.code === 1 && format.bits === 16 ? (buffer, at) => buffer.readInt16LE(at) / 32768
        : format.code === 1 && format.bits === 24 ? (buffer, at) => buffer.readIntLE(at, 3) / 8388608
          : format.code === 1 && format.bits === 32 ? (buffer, at) => buffer.readInt32LE(at) / 2147483648 : null;
    if (!sample) return null;
    const frameBytes = bytes * format.channels;
    const frames = Math.floor(data.length / frameBytes);
    if (frames < points) return null;
    const sums = new Float64Array(points);
    const counts = new Float64Array(points);
    const chunkFrames = 65_536;
    const buffer = Buffer.alloc(chunkFrames * frameBytes);
    for (let frame = 0; frame < frames; frame += chunkFrames) {
      const count = Math.min(chunkFrames, frames - frame);
      const { bytesRead } = await handle.read(buffer, 0, count * frameBytes, data.start + frame * frameBytes);
      const read = Math.floor(bytesRead / frameBytes);
      for (let index = 0; index < read; index += 1) {
        const point = Math.min(points - 1, Math.floor(((frame + index) * points) / frames));
        let energy = 0;
        for (let channel = 0; channel < format.channels; channel += 1) {
          const value = sample(buffer, index * frameBytes + channel * bytes);
          energy += value * value;
        }
        sums[point] += energy / format.channels;
        counts[point] += 1;
      }
      if (read < count) break;
    }
    const decibels = [...sums].map((sum, point) => 10 * Math.log10(Math.max(1e-10, sum / Math.max(1, counts[point]))));
    const loudest = Math.max(...decibels);
    return decibels.map((db) => Math.round(Math.max(0, Math.min(1, (db - (loudest - 30)) / 30)) * 1000) / 1000);
  } finally {
    await handle.close();
  }
}

// ── The look, from what shaped the sound ─────────────────────────────────────────────────────

// Each glyph ramp runs from empty to dense. The track's words pick one.
const RAMPS = [
  { name: "grain", ramp: " .,:;irsXA253hMHGS#9B&@", words: ["tape", "crackle", "vinyl", "lofi", "lo-fi", "dust", "noise", "grit", "distort", "saturat", "fuzz", "analog", "cassette", "hiss", "warble", "boom bap"] },
  { name: "soft", ramp: " .'`-~:=+*", words: ["ambient", "reverb", "wash", "air", "dream", "ether", "drone", "shimmer", "pad", "haze", "mist", "calm", "gentle", "soft", "float", "shoegaze", "new age"] },
  { name: "digital", ramp: " .-:=+01x#", words: ["electronic", "techno", "house", "synth", "glitch", "digital", "idm", "trance", "edm", "chip", "bit", "modular", "acid", "breakbeat", "drum and bass", "dubstep", "electro"] },
  { name: "strings", ramp: " .,-~:;!|/", words: ["piano", "guitar", "string", "folk", "jazz", "acoustic", "orchestra", "wood", "cello", "violin", "harp", "classical", "choir", "brass", "bass clarinet", "upright"] },
];
const DEFAULT_RAMP = " .:-=+*#%@";

// Hues for the words a track carries; light paper for the bright ones.
const HUES = [
  { hue: 32, words: ["warm", "sun", "amber", "golden", "tape", "vinyl", "lofi", "lo-fi", "soul", "funk", "dust", "cassette", "boom bap"] },
  { hue: 232, words: ["night", "dark", "noir", "midnight", "melanchol", "sad", "moody", "deep", "nocturn", "cold", "brooding"] },
  { hue: 182, words: ["ambient", "ocean", "water", "aquatic", "chill", "calm", "dream", "float", "reverb", "shoegaze", "wash", "rain"] },
  { hue: 350, words: ["jazz", "blues", "romantic", "lounge", "love", "sensual", "r&b", "neo soul"] },
  { hue: 286, words: ["electronic", "techno", "synth", "neon", "glitch", "acid", "cyber", "trance", "house", "electro"] },
  { hue: 96, words: ["folk", "acoustic", "pastoral", "forest", "organic", "nature", "country", "earthy"] },
  { hue: 46, light: true, words: ["bright", "happy", "pop", "upbeat", "euphoric", "joy", "sunny", "playful", "uplifting"] },
];

// A small seeded generator, so a seed always draws the same cover.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (text) => [...String(text)].reduce((sum, character) => (Math.imul(sum, 31) + character.codePointAt(0)) >>> 0, 2166136261);

// The words that shaped the track: texture counts most, then genre, mood and the rest.
function wordsOf(receipt) {
  const weights = { texture: 3, genre: 2, mood: 2, instrument: 1, rhythm: 1 };
  return (Array.isArray(receipt?.shaped_by) ? receipt.shaped_by : [])
    .filter((entry) => typeof entry?.term === "string")
    .map((entry) => ({ term: entry.term.toLowerCase(), weight: weights[entry.facet] ?? 1 }));
}
function bestMatch(options, words) {
  let best = null;
  let bestScore = 0;
  for (const option of options) {
    const score = words.reduce((sum, { term, weight }) => sum + (option.words.some((word) => term.includes(word)) ? weight : 0), 0);
    if (score > bestScore) { best = option; bestScore = score; }
  }
  return best;
}

const hsl = (h, s, l) => `hsl(${Math.round(((h % 360) + 360) % 360)} ${Math.round(s)}% ${Math.round(l)}%)`;

// ── The field ────────────────────────────────────────────────────────────────────────────────

// A field behind the band: a few seeded waves, or rings around a point, as the seed chooses. Values 0 to 1.
function backgroundField(next) {
  const kind = next() < 0.5 ? "waves" : "rings";
  const waves = Array.from({ length: 3 }, () => ({
    angle: next() * Math.PI, frequency: 2 + next() * 7, phase: next() * Math.PI * 2, weight: 0.5 + next(),
  }));
  const center = { x: 0.15 + next() * 0.7, y: 0.15 + next() * 0.7 };
  const ringFrequency = 9 + next() * 10;
  const total = waves.reduce((sum, wave) => sum + wave.weight, 0);
  const field = (x, y) => {
    let value = 0;
    for (const wave of waves) {
      const along = x * Math.cos(wave.angle) + y * Math.sin(wave.angle);
      value += wave.weight * Math.sin(along * wave.frequency * Math.PI + wave.phase);
    }
    value /= total;
    if (kind === "rings") {
      const distance = Math.hypot((x - center.x) * 1.0, y - center.y);
      value = 0.6 * Math.sin(distance * ringFrequency * Math.PI) + 0.4 * value;
    }
    return (value + 1) / 2;
  };
  // What the print needs to draw the same field as lines.
  field.shape = { kind, waves, center, ringFrequency };
  return field;
}

// Readings spread over `columns`, so 64 kept readings fit the grid's 40 columns.
function resample(values, columns) {
  if (!Array.isArray(values) || values.length < 2) return null;
  return Array.from({ length: columns }, (_, column) => {
    const at = (column / (columns - 1)) * (values.length - 1);
    const low = Math.floor(at);
    const high = Math.min(values.length - 1, low + 1);
    const value = values[low] + (values[high] - values[low]) * (at - low);
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  });
}

// Made tracks are loud almost all the way through, so the band shows each track against its own
// quietest and loudest stretch; the quietest still keeps a quarter of the height.
function stretch(values) {
  if (!values) return null;
  const low = Math.min(...values);
  const high = Math.max(...values);
  const range = high - low;
  return values.map((value) => 0.25 + 0.75 * (range >= 0.05 ? (value - low) / range : value));
}

// ── The readout ──────────────────────────────────────────────────────────────────────────────

// A character takes two cells when it is wide, as CJK is.
const wide = (character) => /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]|[\u{20000}-\u{3fffd}]/u.test(character);
const cellsOf = (text) => [...text].reduce((sum, character) => sum + (wide(character) ? 2 : 1), 0);
function fit(text, cells) {
  if (cellsOf(text) <= cells) return text;
  let out = "";
  for (const character of text) {
    if (cellsOf(`${out}${character}`) > cells - 1) break;
    out += character;
  }
  return `${out}…`;
}
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

function readout(receipt) {
  const position = Number.isInteger(receipt?.stream?.position) ? receipt.stream.position : null;
  const date = typeof receipt?.created_at === "string" ? receipt.created_at.slice(0, 10).replaceAll("-", ".") : "";
  const featured = Array.isArray(receipt?.stream?.featured) && receipt.stream.featured.length ? receipt.stream.featured
    : wordsOf(receipt).slice(0, 3).map(({ term }) => term);
  const seconds = receipt?.audio?.duration_seconds ?? receipt?.generator?.seconds;
  const bpm = Number.isInteger(receipt?.bpm) ? receipt.bpm : null;
  const seed = Number.isInteger(receipt?.generator?.seed) ? receipt.generator.seed : null;
  return {
    left: "moondog",
    right: position ? `on air #${String(position).padStart(2, "0")}` : date,
    terms: featured.length ? fit(`// ${featured.join(", ")}`, COLUMNS) : "// made on this mac",
    facts: fit([Number.isFinite(seconds) ? clock(seconds) : null, bpm ? `${bpm} bpm` : null, seed !== null ? `seed ${seed}` : null]
      .filter(Boolean).join("  "), COLUMNS),
  };
}

// ── Drawing ──────────────────────────────────────────────────────────────────────────────────

const short = (value) => String(Math.round(value * 10) / 10);
// The loudness band as one smooth closed shape, from its half heights along the sheet.
function bandPath(halves, { middle, above, below }) {
  const edge = (side) => {
    const points = halves.map((half, column) => [(column / (halves.length - 1)) * SIZE, SIZE * middle + side * half * (side < 0 ? above : below)]);
    if (side > 0) points.reverse();
    // Through the middle of each pair of readings, bent at the reading between them.
    let path = `${short(points[0][0])} ${short(points[0][1])}`;
    for (let at = 1; at < points.length - 1; at += 1) {
      const [x, y] = points[at];
      const [nx, ny] = points[at + 1];
      path += ` Q${short(x)} ${short(y)} ${short((x + nx) / 2)} ${short((y + ny) / 2)}`;
    }
    const [lx, ly] = points.at(-1);
    return `${path} L${short(lx)} ${short(ly)}`;
  };
  return `M${edge(-1)} L${edge(1)}Z`;
}
const smooth = (from, to, value) => { const x = Math.max(0, Math.min(1, (value - from) / (to - from))); return x * x * (3 - 2 * x); };
// A line of changing width as closed shapes: `points` are [x, y, nx, ny, width], and where the width is nothing the
// line breaks off.
function swelling(points) {
  let path = "";
  let run = [];
  const close = () => {
    if (run.length > 1) {
      const side = (sign) => run.map(([x, y, nx, ny, width]) => `${short(x + sign * nx * width / 2)} ${short(y + sign * ny * width / 2)}`);
      path += `M${side(1).join("L")}L${side(-1).reverse().join("L")}Z`;
    }
    run = [];
  };
  for (const point of points) { if (point[4] > 0.15) run.push(point); else close(); }
  close();
  return path;
}

// The lines of the sheet, as points with the way across each: a record's grooves about the field's centre, or water,
// level lines that the field's waves lift.
function sheetLines({ kind, waves, center }) {
  const all = [];
  const margin = PITCH;
  const inside = (x, y) => x > -margin && x < SIZE + margin && y > -margin && y < SIZE + margin;
  if (kind === "rings") {
    const [cx, cy] = [center.x * SIZE, center.y * SIZE];
    const far = Math.max(...[[0, 0], [SIZE, 0], [0, SIZE], [SIZE, SIZE]].map(([x, y]) => Math.hypot(x - cx, y - cy)));
    for (let r = LABEL + PITCH; r < far; r += PITCH) {
      const steps = Math.max(48, Math.ceil(r * Math.PI * 2 / STEP));
      let run = [];
      for (let at = 0; at <= steps; at += 1) {
        const angle = at / steps * Math.PI * 2, [nx, ny] = [Math.cos(angle), Math.sin(angle)];
        if (inside(cx + nx * r, cy + ny * r)) run.push([cx + nx * r, cy + ny * r, nx, ny]);
        else if (run.length) { all.push(run); run = []; }
      }
      if (run.length) all.push(run);
    }
    return all;
  }
  const total = waves.reduce((sum, wave) => sum + wave.weight, 0);
  const lift = (x, y) => waves.reduce((sum, { angle, frequency, phase, weight }) => sum + weight / total
    * Math.sin((x * Math.cos(angle) + y * Math.sin(angle)) / SIZE * frequency * 0.6 * Math.PI + phase), 0) * SWELL;
  for (let row = -SWELL; row < SIZE + SWELL; row += PITCH) {
    const run = [];
    for (let x = -STEP; x <= SIZE + STEP; x += STEP) {
      const slope = (lift(x + 1, row) - lift(x - 1, row)) / 2, length = Math.hypot(1, slope);
      run.push([x, row + lift(x, row), -slope / length, 1 / length]);
    }
    all.push(run);
  }
  return all;
}
// The record's label, and the moon over the water, in points.
const LABEL = 44;
const MOON = 58;
// How far the waves lift a line. Under a line's pitch over a half wave, so two lines never meet.
const SWELL = 15;

// The cover as an engraving: the sheet, its lines in ink, and the band's stretch of them in tint. The moon, or the
// record's label, is the one flat shape.
function print({ hue, light, shape, field, band, jitter, grain }) {
  const paper = light ? hsl(hue, 34, 90) : hsl(hue, 30, 12);
  const ink = light ? hsl(hue, 34, 24) : hsl(hue, 26, 80);
  const tint = light ? hsl(hue, 56, 46) : hsl(hue, 46, 62);
  const rings = shape.kind === "rings";
  const across = ACROSS[shape.kind];
  // Each column's half height, evened with its neighbours', so the edge rolls and never saws.
  const even = (values, times) => (times ? even(values.map((value, column) => (value * 2 + (values[column - 1] ?? value) + (values[column + 1] ?? value)) / 4), times - 1) : values);
  const rough = band && even(band.map((value, column) => (BAND.least + value * BAND.most * jitter[column]) * SIZE * BAND.reach), rings ? 1 : 3);
  const [low, high] = rough ? [Math.min(...rough), Math.max(...rough)] : [];
  const halves = rings ? rough : rough?.map((half) => SIZE * (HILLS.low + HILLS.rise * (half - low) / Math.max(high - low, high * HILLS.least)));
  const halfAt = (x) => {
    const at = Math.max(0, Math.min(1, x / SIZE)) * (halves.length - 1), column = Math.floor(at);
    return halves[column] + ((halves[column + 1] ?? halves[column]) - halves[column]) * (at - column);
  };
  let quiet = "";
  let loud = "";
  for (const line of sheetLines(shape)) {
    const [bare, full] = [[], []];
    line.forEach(([x, y, nx, ny], at) => {
      const from = y - SIZE * across.middle, away = Math.abs(from);
      const half = band ? halfAt(x) * (from < 0 ? across.above : across.below) : 0;
      const tone = smooth(0.35, 0.85, field(x / SIZE, y / SIZE));
      // A tape's or a worn record's line is a little uneven.
      const wear = grain ? 0.86 + 0.28 * (((at * 7 + Math.round(y)) * 0.618) % 1) : 1;
      bare.push([x, y, nx, ny, PITCH * (WIDTH.bare + (band ? WIDTH.field : WIDTH.field * 2) * tone) * (band && away < half - LAP ? 0 : wear)]);
      full.push([x, y, nx, ny, PITCH * (WIDTH.edge + (WIDTH.middle - WIDTH.edge) * Math.max(0, 1 - away / Math.max(1, half))) * (band && away < half + LAP ? wear : 0) * (rings ? 1 : 1 - (1 - REFLECTED) * smooth(-PITCH, PITCH, from))]);
    });
    quiet += swelling(bare);
    loud += swelling(full);
  }
  const sheet = `<rect width="${SIZE}" height="${SIZE}" fill="${paper}"/>`;
  const outline = band ? bandPath(halves, across) : "";
  const ground = `<path d="${quiet}" fill="${ink}" opacity="0.75"/>`;
  const track = band ? `<clipPath id="track"><path d="${outline}"/></clipPath><path d="${outline}" fill="${paper}"/>`
    + `<path d="${outline}" fill="${tint}" opacity="${rings ? FLAT : FLAT / 2}"/><path d="${loud}" fill="${tint}" clip-path="url(#track)"/>` : "";
  const [mx, my] = rings ? [shape.center.x * SIZE, shape.center.y * SIZE]
    : [shape.center.x * SIZE, SIZE * (0.13 + 0.16 * shape.center.y)];
  // The moon stands behind the hills and the lines. The label covers the grooves, with the spindle's hole in it.
  const disc = rings ? `<circle cx="${short(mx)}" cy="${short(my)}" r="${LABEL}" fill="${ink}"/><circle cx="${short(mx)}" cy="${short(my)}" r="5" fill="${paper}"/>`
    : `<circle cx="${short(mx)}" cy="${short(my)}" r="${MOON}" fill="${ink}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${sheet}${rings ? ground + track + disc : disc + ground + track}</svg>`;
}

/**
 * The cover of one made track: { svg, lines, look }. `svg` is the print; `lines` is the same cover as a
 * grid of characters with its readout, for a terminal; `look` names the ramp, field and hue it chose.
 * `loudness` overrides the receipt's own readings, for a track made before receipts kept them.
 */
export function drawCover(receipt, { loudness } = {}) {
  const seed = (Number.isInteger(receipt?.generator?.seed) ? receipt.generator.seed : 0) ^ hash(receipt?.generated_track_id ?? receipt?.title ?? "");
  const next = random(seed);
  const words = wordsOf(receipt);
  const ramp = bestMatch(RAMPS, words);
  const glyphs = ramp?.ramp ?? DEFAULT_RAMP;
  const tint = bestMatch(HUES, words);
  const hue = (tint?.hue ?? Math.floor(next() * 360)) + (next() - 0.5) * 24;
  const light = tint?.light === true;
  const field = backgroundField(next);
  const band = stretch(resample(loudness ?? receipt?.audio?.loudness, COLUMNS));
  // A little unevenness per column, so the band reads as a waveform rather than a block.
  const jitter = Array.from({ length: COLUMNS }, () => 0.86 + next() * 0.28);

  // The terminal's grid, a glyph to a cell.
  const grid = Array.from({ length: ROWS }, () => Array.from({ length: COLUMNS }, () => " "));
  for (let row = 0; row < ART_ROWS; row += 1) {
    for (let column = 0; column < COLUMNS; column += 1) {
      const fx = column / (COLUMNS - 1);
      const fy = row / (ART_ROWS - 1);
      const behind = field(fx, fy);
      // With a band, the field stays low so the band reads first; without one, the field is the cover.
      let value = band ? Math.max(0, behind - 0.35) * 0.75 : Math.max(0, behind - 0.2) * 1.1;
      if (band) {
        // The band is the track: tall where it is loud, mirrored about the middle row as a waveform is.
        const half = BAND.least + band[column] * BAND.most * jitter[column];
        const distance = Math.abs(fy - 0.5);
        if (distance <= half) value = Math.max(value, Math.min(1, 0.38 + 0.62 * (1 - distance / half) ** 0.8 + (behind - 0.5) * 0.4));
      }
      grid[ART_TOP + row][column] = glyphs[Math.min(glyphs.length - 1, Math.floor(value * glyphs.length))];
    }
  }
  const write = (row, text, column) => {
    let at = column;
    for (const character of text) {
      if (at >= COLUMNS) break;
      grid[row][at] = character;
      at += wide(character) ? 2 : 1;
      if (wide(character) && at - 1 < COLUMNS) grid[row][at - 1] = "";
    }
  };
  const info = readout(receipt);
  write(0, info.left, 0);
  write(0, info.right, COLUMNS - cellsOf(info.right));
  write(ROWS - 2, info.terms, 0);
  write(ROWS - 1, info.facts, 0);

  const svg = print({ hue, light, shape: field.shape, field, band, jitter, grain: ramp?.name === "grain" });
  const lines = grid.map((cells) => cells.join("").replace(/\s+$/u, ""));
  return { svg, lines, look: { ramp: ramp?.name ?? "plain", hue: Math.round(((hue % 360) + 360) % 360), light, banded: Boolean(band), version: COVER_VERSION } };
}

/**
 * The cover of the made track in `folder` as SVG text, or null when the folder holds no receipt.
 * A track made before receipts kept its loudness is measured from its audio while it still has some.
 */
export async function trackFolderCover(folder) {
  let receipt;
  try {
    receipt = JSON.parse(await readFile(path.join(folder, "receipt.json"), "utf8"));
  } catch {
    return null;
  }
  const loudness = Array.isArray(receipt?.audio?.loudness) ? null
    : await readLoudness(path.join(folder, "track.wav")).catch(() => null);
  return drawCover(receipt, loudness ? { loudness } : {}).svg;
}
