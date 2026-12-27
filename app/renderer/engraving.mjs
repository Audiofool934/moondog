// The window's record: the key visual (assets/brand/moondog-lunar-record) as a living print. Its lines are drawn by a
// shader at the screen's own resolution, so they stay fine at any size and turn as smoothly as the display. Where
// WebGL isn't there, the window draws the terminal's field of dots instead (record.mjs).
//
//   The moon   One groove, spiralling in from the rim, swelling and thinning with the moon's surface under it, as an
//              engraver's line does. It bends round the craters, which ride the record as it turns, while
//              the light on the vinyl stays where the lamp is.
//   The dog    The key visual's mosaic of bars, and with Move with the music on, a level meter: each column is a band
//              of the sound, the lowest at the back of the neck and the highest at the nose. Its bars fill from the
//              foot up to the level, the highest of the last moment stays lit, and the rest thin to hairs, so the dog
//              keeps its shape. Without it a slow swell, tied to the record's turn, passes through the bars while music
//              plays. The grooves answer too: they swell where the music's notes lie round the circle of fifths, and
//              an attack runs out through them.
//   The arm    Set in the same bars, lines and rings (tonearm.mjs).
//   The song   Where the needle is: one turn of the groove in ink, its head running round from the needle and in from
//              the rim as the song goes, its tail fading where the needle has been.
//
// Colour is a trace of the cover's, in the grooves alone; the dog and the arm stay in ink.
import { logoPlate } from "../../src/surfaces/brand/logo.mjs";
import { look, onLook } from "./halftone.mjs";
import { keepContext } from "./keep-context.mjs";
import { BANDS, motion } from "./music-motion.mjs";
import { mountRecord } from "./record.mjs";
import { drawTonearm, PIVOT as ARM_PIVOT, STYLUS as ARM_STYLUS } from "./tonearm.mjs";

const TAU = Math.PI * 2;
// The disc's place in the canvas's square, as shares of its side: the same as the dotted record's, so the
// two are one record seen near and far, with room at the upper right for the arm.
const PLACE = { x: 0.4627, y: 0.5187, radius: 0.4149 };
const PLATE = logoPlate();
const { record: RECORD } = PLATE;
const unit = ([x, y]) => [(x - RECORD.cx) / RECORD.rim, (y - RECORD.cy) / RECORD.rim];
const PIVOT = unit(ARM_PIVOT);
const STYLUS = unit(ARM_STYLUS);
const MIDDLE = [(PIVOT[0] + STYLUS[0]) / 2, (PIVOT[1] + STYLUS[1]) / 2];
// The arm is drawn once, in this box of the record's unit coordinates, and turned about its pivot.
const ARM_BOX = { x: 0.62, y: -1.2, side: 0.84 };
// One turn takes eight seconds, as the dotted record's does.
const TURN_MS = 8000;
// The platter comes up to speed and runs down like one, each over about this long.
const SPIN_UP_MS = 420;
const SPIN_DOWN_MS = 620;
const HELD_MS = 220;
// The arm rises, swings and comes down, all in this long, the rise and the landing each taking their share of it. Up, it
// is drawn a little larger, as something nearer the eye.
const SWING_MS = 900;
const RISE = 0.2;
const RAISED = 0.05;
// A seek stops the music for a moment. The arm waits this long before it lifts, so then it only slides to the new place.
const STAYS_MS = 220;
// Resting on a song it drifts inward, this far by the song's end, and follows a seek over about FOLLOW_MS.
const DRIFT = 8 / 180 * Math.PI;
const FOLLOW_MS = 500;
const DRIFT_MS = 2400;
const OPEN_MS = 900;
// A screen that keeps falling behind SLOW_MS a frame turns the record in
// the dotted record's steps instead, as sharp as before and at a fraction of the work.
const SLOW_MS = 45;
const STEP_MS = 125;
const LATE = 24;
// Out of sight this long, the record gives its bitmap and masks back: at the full window's size they are many megabytes.
const KEPT_MS = 4000;
// The pitch classes in fifths from C.
const FIFTHS = Array.from({ length: 12 }, (_, at) => at * 7 % 12);
// The arm's swing off the record, about its pivot.
const LIFTED = -36 / 180 * Math.PI;
// As on the dotted record: a click takes the arm within REACH of its middle, and a pointer lights it from NEAR_PX beyond. The arm's own ends are never out of reach, however small the record.
const REACH = 0.46;
const HALF = Math.hypot(PIVOT[0] - STYLUS[0], PIVOT[1] - STYLUS[1]) / 2;
const NEAR_PX = 36;
const NEAR_MS = 90;

const VERTEX = `#version 300 es
in vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }`;

// The dog as a meter: its bars stand in columns, one to a band of the sound, from the lowest at the back of the neck to
// the highest at the nose. A column lights from its own foot in the dog to its own top.
const BAR = 18.2;
const FIRST = 12;
// The record is a print in one ink: the cover leaves a trace of its colours in the grooves, and the lamp a trace of light.
const TRACE = 0.18;
const SHEEN = 0.1;

let feet = null;
// Where the dog's foot and top are in each column.
function columnSpans() {
  if (feet) return feet;
  const context = new OffscreenCanvas(1, 1).getContext("2d");
  const { cup } = PLATE;
  const whole = new Path2D(`${PLATE.head}${PLATE.band}M${cup.cx + cup.r} ${cup.cy}A${cup.r} ${cup.r} 0 1 1 ${cup.cx - cup.r} ${cup.cy}A${cup.r} ${cup.r} 0 1 1 ${cup.cx + cup.r} ${cup.cy}Z`);
  feet = Array.from({ length: BANDS }, (_, column) => {
    let foot = 0, top = 1024;
    for (let y = 240; y < 860; y += 4) {
      if (![0.2, 0.5, 0.8].some((across) => context.isPointInPath(whole, (FIRST + column + across) * BAR, y))) continue;
      foot = Math.max(foot, y);
      top = Math.min(top, y);
    }
    return [foot, Math.min(foot, top)];
  });
  return feet;
}

const FRAGMENT = `#version 300 es
precision highp float;
#define COLUMNS ${BANDS}
uniform float side, turn, pitch, dark, depth, open, idle, hears, song;
uniform vec3 ink, rings[3];
uniform vec2 sound;   // level, pulse
uniform vec2 bands[COLUMNS]; // each column of the mosaic: how high it stands, and its peak
uniform vec2 spans[COLUMNS]; // and where the dog's foot and top are in it
uniform float notes[12]; // the twelve pitch classes in fifths, from C at the top
uniform vec2 tile;    // a bar of the mosaic with its gaps, in the plate's units
uniform vec3 near;    // the pointer in unit coordinates, and how strongly the arm answers it
uniform vec3 swing;   // the arm's turn, as cosine and sine, and how large it is drawn
uniform sampler2D plate, arm;
out vec4 paint;
const vec2 PLACE = vec2(${PLACE.x}, ${PLACE.y});
const float RADIUS = ${PLACE.radius};
const float RIM = ${RECORD.rim.toFixed(3)};
const vec2 PIVOT = vec2(${PIVOT.map((n) => n.toFixed(5)).join(", ")});
const vec2 CUP = vec2(${PLATE.cup.cx.toFixed(1)}, ${PLATE.cup.cy.toFixed(1)});
const vec3 CRATERS[${PLATE.craters.length}] = vec3[](${PLATE.craters.map(({ cx, cy, r }) => `vec3(${[...unit([cx, cy]), r / RECORD.rim].map((n) => n.toFixed(5)).join(", ")})`).join(", ")});
const float INNER = ${(RECORD.inner / RECORD.rim).toFixed(4)};
const float NEEDLE = ${Math.atan2(STYLUS[1], STYLUS[0]).toFixed(4)};

float hash(vec2 p) { p = fract(p * vec2(127.1, 311.7)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
// The share of a pixel a line of this half width covers, at this distance from its middle.
float covered(float away, float half_, float pixel) { return clamp((half_ - away) / pixel + .5, 0., 1.); }
// A ring about a crater, whole or in dashes: its radius, half width, and its dash and gap along the ring.
float ringed(float d, float angle, float r, float half_, float pixel, float dash, float gap) {
  float along = gap > 0. ? covered(abs(fract(angle * r / (dash + gap)) - .5) * (dash + gap), dash * .5, pixel) : 1.;
  return covered(abs(d - r), half_, pixel) * along;
}

void main() {
  float pixel = 1. / (side * RADIUS);
  vec2 at = vec2(gl_FragCoord.x, side - gl_FragCoord.y) / side;
  vec2 p = (at - PLACE) / RADIUS;
  float r = length(p);
  vec4 shape = texture(plate, at);            // red the dog, green where the grooves stop, blue the earcup

  // The arm, turned back to where it was drawn.
  vec2 q = p - PIVOT;
  q = vec2(q.x * swing.x + q.y * swing.y, q.y * swing.x - q.x * swing.y) / swing.z + PIVOT;
  vec2 cell = (q - vec2(${ARM_BOX.x}, ${ARM_BOX.y})) / ${ARM_BOX.side};
  // Read everywhere, then kept to its box: a texture read on one side of a branch alone has no size to pick its
  // detail by along the edge, and a GPU may take its coarsest there, which shows as a hairline.
  vec2 needle = texture(arm, cell).rg * float(all(greaterThan(cell, vec2(0))) && all(lessThan(cell, vec2(1))));

  float grooves = 0., played = 0.;
  if (r < 1.02 && shape.g < .999) {
    float c = cos(turn), s = sin(turn);
    vec2 m = vec2(p.x * c + p.y * s, p.y * c - p.x * s);   // the same place on the turning moon
    float line = .0033, bend = 0., clear = 1., relief = 0.;
    for (int i = 0; i < CRATERS.length(); i++) {
      vec3 crater = CRATERS[i];
      vec2 v = m - crater.xy;
      float d = length(v), size = crater.z;
      float edge = size * 1.24;
      if (d > size * 4.) continue;
      // The grooves run round a crater: pushed out on its rim side, in on its other.
      float outward = dot(v, normalize(crater.xy)) / max(d, 1e-4);
      bend += outward * size * .4 * exp(-d * d / (edge * edge * 1.7)) * smoothstep(0., edge, d);
      clear *= smoothstep(edge - pixel, edge + pixel, d);
      // A bright wall away from the lamp and a dark one toward it, in the room's light, not the moon's.
      vec2 w = vec2(v.x * c - v.y * s, v.y * c + v.x * s) / max(d, 1e-4);
      relief += dot(w, vec2(.6, .8)) * exp(-pow((d - edge * 1.35) / (size * .55), 2.));
      if (d < edge) {
        float angle = atan(v.y, v.x) + 3.1416;
        float wide = size > .06 ? 1. : 0.;
        grooves = max(grooves, ringed(d, angle, size * .27, line * .5, pixel, size * 1.2, size * .5));
        grooves = max(grooves, ringed(d, angle, size * .46, line * .62, pixel, 1., 0.));
        grooves = max(grooves, ringed(d, angle, size * mix(1., .72, wide), line * .5, pixel, size * .5, size * .12));
        grooves = max(grooves, wide * ringed(d, angle, size, line * .42, pixel, size * .28, size * .1));
      }
    }
    // One groove winds in from the rim. How far along it this is, in turns from the needle, and how far from its middle;
    // near the rim it stays round, however close a crater rides.
    float round_ = fract((atan(p.y, p.x) - NEEDLE) / 6.28319);
    float count = (1. - r + bend * smoothstep(0., .12, 1. - r)) / pitch - round_;
    float index = floor(count + .5);
    float away = abs(count - index) * pitch;
    float along = index + round_;
    // The moon's seas and plains, and the lamp's two fans of light on the vinyl, uneven from groove to groove.
    float sea = noise(m * 2.6 + 7.) * .62 + noise(m * 6.1 + 3.) * .38;
    float grain = noise(vec2(along, 4.5));
    float fan = pow(abs(cos(atan(p.y, p.x) + .86 + (grain - .5) * .16)), 14.);
    float light = clamp(.5 + (sea - .5) * 1.5 + relief * .42 + fan * ${SHEEN}, 0., 1.);
    float tone = mix(1. - light, light, dark);
    float half_ = pitch * mix(.055, .34, tone * tone * .55 + tone * .45);
    // The harmony: each pitch class has its place round the record, a fifth from the next, and the grooves swell where
    // the music's notes are. A chord stands as petals, a change of key turns them, and drums alone leave the record
    // even. An attack runs out through the grooves from the label.
    if (hears > 0.) {
      float hour = fract(atan(p.x, -p.y) / 6.28319) * 12.;
      int note = int(hour) % 12;
      float petal = mix(notes[note], notes[(note + 1) % 12], smoothstep(0., 1., fract(hour)));
      float front = (r - mix(1.04, INNER, sound.y)) / .07;
      half_ = mix(half_, half_ * .5 + pitch * (.15 * petal * (.4 + .6 * sound.x) + .1 * sound.y * exp(-front * front)), hears);
    }
    // It starts from nothing under the rim, and its last turns thin out before the label.
    half_ *= smoothstep(.7, 1.15, along) * smoothstep(INNER, INNER + .11, r);
    // The turn the needle is in: how long ago, in turns, it was here.
    float since = song - along;
    float here = song > 0. && since > 0. ? pow(max(0., 1. - since), .7) : 0.;
    half_ = mix(half_, max(half_, pitch * .24), here);
    float drawn = step(.7, along) * step(INNER, r);
    // Under a pixel a line keeps its width and gives up strength instead, so it never breaks.
    float thin = min(1., half_ * 2. / pixel);
    float groove = covered(away, max(half_, pixel * .5), pixel) * thin * drawn * clear;
    grooves = max(max(grooves, groove), covered(abs(r - 1.), .0026, pixel));
    played = here * groove;
    // Opening, the record is cut from the rim inward.
    grooves *= smoothstep(0., .12, open * 1.4 - (1. - r) * 1.6);
    grooves *= (1. - shape.g) * (1. - needle.y);
  }

  // The dog's bars, each thickened by what reaches it from the ear.
  float dog = 0.;
  if (shape.r > .001) {
    vec2 plot = p * RIM + 512.;
    vec2 bar = (floor(plot / tile) + .5) * tile;
    float from = distance(bar, CUP);
    float swell = idle * .5 * (.5 + .5 * sin(from / 46. - turn * 9.));
    // Below its column's level a bar is full, above it a hair, and the peak stays lit a moment longer.
    int column = clamp(int(floor(bar.x / ${BAR} - .25)) - ${FIRST}, 0, COLUMNS - 1);
    vec2 span = spans[column], band = bands[column];
    float tall = max(1., (span.x - span.y) / tile.y);
    float up = (span.x - bar.y) / tile.y;
    float lit_ = clamp(band.x * tall - up + .5, 0., 1.);
    float peak = step(.02, band.y) * step(abs(band.y * tall - up), .5);
    float full = clamp(mix(.52 + .2 * swell, .3 + .46 * max(lit_, peak), hears), .12, .92);
    full *= smoothstep(0., .35, open * 1.5 - from / 620.);
    float scale = RIM * pixel;
    vec2 off = abs(plot - bar);
    float mosaic = covered(off.x, tile.x * .4, scale) * covered(off.y, tile.y * .5 * full, scale);
    dog = shape.r * mix(mosaic, smoothstep(0., .4, open), shape.b);
  }

  float lit = near.z * (.55 + .45 * exp(-dot(p - near.xy, p - near.xy) / .012));
  float held = needle.r * mix(.84, 1., lit);

  vec3 tint = r > .78 ? mix(rings[1], rings[0], smoothstep(.78, .98, r)) : mix(rings[2], rings[1], smoothstep(.52, .78, r));
  float a = grooves * depth;
  vec3 colour = mix(mix(ink, tint, ${TRACE}), ink, played * .9) * a;
  float over = max(dog * .93, held);
  colour = colour * (1. - over) + ink * over;
  paint = vec4(colour, a * (1. - over) + over);
}`;

function compile(gl) {
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader));
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program));
  return program;
}

// The parts that keep their shape, drawn once a size as masks, one to a colour channel.
function mask(side, scale, x, y, draw) {
  const canvas = new OffscreenCanvas(side, side);
  const context = canvas.getContext("2d");
  context.fillStyle = "#000";
  context.fillRect(0, 0, side, side);
  context.setTransform(scale, 0, 0, scale, x, y);
  context.lineJoin = "round";
  const pass = (colour, mode = "lighter") => { context.globalCompositeOperation = mode; context.fillStyle = colour; context.strokeStyle = colour; };
  draw(context, pass);
  return canvas;
}
function dogMask(side) {
  const scale = side * PLACE.radius / RECORD.rim;
  const { cup, gap, halo } = PLATE;
  return mask(side, scale, side * PLACE.x - RECORD.cx * scale, side * PLACE.y - RECORD.cy * scale, (context, pass) => {
    const circle = (r) => { context.beginPath(); context.arc(cup.cx, cup.cy, r, 0, TAU); };
    const whole = new Path2D(`${PLATE.head}${PLATE.band}`);
    pass("#f00");
    context.fill(whole);
    circle(cup.r); context.fill();
    // The gaps between head, band and earcup, and the earcup's own rings, cut from the dog alone.
    pass("#0ff", "multiply");
    context.lineWidth = gap;
    circle(cup.r + gap / 2); context.stroke();
    context.stroke(new Path2D(PLATE.bandGap));
    context.lineWidth = 3.2;
    for (const r of cup.rings) { circle(r); context.stroke(); }
    pass("#0f0");
    context.lineWidth = halo * 2;
    context.fill(whole); context.stroke(whole);
    circle(cup.r + halo); context.fill();
    pass("#00f");
    circle(cup.r + gap / 2); context.fill();
  });
}
function armMask(side) {
  const scale = side / (ARM_BOX.side * RECORD.rim);
  return mask(side, scale, -(RECORD.cx + ARM_BOX.x * RECORD.rim) * scale, -(RECORD.cy + ARM_BOX.y * RECORD.rim) * scale, (context, pass) => {
    drawTonearm(context, (part) => (part === "clear" ? pass("#0f0") : part === "ink" ? pass("#f00") : pass("#0ff", "multiply")), { halo: PLATE.halo });
  });
}

/**
 * Draws the engraved record into `canvas`, sized by its CSS box, with the controls mountRecord returns, and three of
 * its own: along(fraction) says how far into the song the needle is, open() cuts the record afresh as it
 * comes into view, and turned is how far round it is. `fps` is the most frames it draws a second. Returns null where WebGL 2 isn't there, and the caller draws the dotted record instead.
 * Where WebGL goes away later and stays away, the dotted record, `across` dots wide, stands in until it is back.
 */
export function mountEngraving(canvas, { fps = 60, sound = motion, across = null } = {}) {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  if (!gl) return null;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let program = null;
  let places = {};
  let size = 0;
  // The bitmap's side as the box is laid out and as a transform shows it, so the screen never resamples the lines.
  let full = 0;
  let pixels = 0;
  let scale = 1;
  // The mosaic's bars and the grooves' pitch, chosen for the laid-out size and kept while the record shrinks.
  let tile = [BAR, 8.3];
  let spans = [];
  let columns = [];
  let pitch = RECORD.pitch / RECORD.rim;
  const frameMs = 1000 / fps - 3;
  let colour = { ink: [0, 0, 0], dark: false, coverLight: 1 };
  let raf = 0;
  let last = 0;
  let settle = 0;
  let kept = 0;
  let stopped = false;
  let angle = 0;
  let speed = 0;
  let turning = false;
  let heldUntil = 0;
  // The needle: on the record or off it, how far into the song it is, and its swing as drawn.
  let down = true;
  let along = 0;
  let swing = 0;
  let raised = 0;
  let swingTo = null;
  let lifting = 0;
  let rings = { from: null, to: null, start: 0 };
  let opened = -Infinity;
  let pointer = null;
  let near = { p: 0, x: 0, y: 0 };
  // Heard: the music's own motion, while Move with the music is on. Idle: the swell that stands in for it.
  let heard = null;
  // The meter as last heard, so a pause goes from there to the dog at rest without emptying it between.
  let bars = { bands: new Array(BANDS).fill(0), peaks: new Array(BANDS).fill(0) };
  let idle = 0;
  let hears = 0;
  let late = 0;
  let timer = 0;

  function build() {
    program = compile(gl);
    gl.useProgram(program);
    places = {};
    for (let index = 0; index < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); index += 1) {
      const { name } = gl.getActiveUniform(program, index);
      places[name.replace("[0]", "")] = gl.getUniformLocation(program, name);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const slot = gl.getAttribLocation(program, "at");
    gl.enableVertexAttribArray(slot);
    gl.vertexAttribPointer(slot, 2, gl.FLOAT, false, 0, 0);
    ["plate", "arm"].forEach((name, index) => {
      gl.activeTexture(gl.TEXTURE0 + index);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
      gl.uniform1i(places[name], index);
    });
  }
  function press() {
    [dogMask(full), armMask(Math.ceil(2 * full * PLACE.radius * ARM_BOX.side))].forEach((art, index) => {
      gl.activeTexture(gl.TEXTURE0 + index);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, art);
      gl.generateMipmap(gl.TEXTURE_2D);
    });
    // Twice the logo's grooves where the screen has room for them, so a large record is a finer print, not a larger one.
    const radius = full * PLACE.radius;
    const groove = RECORD.pitch / RECORD.rim;
    pitch = radius * groove / 2 >= 6.4 ? groove / 2 : groove;
    // Whole rows of pixels, so every bar is as sharp as the next; too fine for the screen, the bars are twice the size.
    const plate = radius / RECORD.rim;
    const coarse = plate * 8.3 < 4.6 ? 2 : 1;
    tile = [BAR * coarse, Math.max(3, Math.round(8.3 * coarse * plate)) / plate];
    // Bars twice as wide each stand for two bands.
    columns = columnSpans().map((_, at) => (coarse === 1 ? [at] : [at - (FIRST + at) % 2, at + 1 - (FIRST + at) % 2].filter((each) => each >= 0 && each < BANDS)));
    spans = columns.flatMap((of) => [Math.max(...of.map((at) => columnSpans()[at][0])), Math.min(...of.map((at) => columnSpans()[at][1]))]);
  }
  function fit() {
    pixels = Math.max(1, Math.round(full * scale));
    if (canvas.width !== pixels) canvas.width = canvas.height = pixels;
  }

  // The grooves' three colours, from the rim inward: the cover's as strongly as the album colour setting holds them, or ink.
  function held(colours) {
    const strength = colours ? Math.min(1, colour.coverLight) : 0;
    return Array.from({ length: 3 }, (_, index) => colour.ink.map((value, channel) => (colours ? value + (colours[index][channel] - value) * strength : value)));
  }
  function blend(now) {
    const k = reduced.matches ? 1 : Math.min(1, (now - rings.start) / DRIFT_MS);
    const eased = k * k * (3 - 2 * k);
    const to = held(rings.to);
    return { colours: rings.from ? to.map((each, index) => each.map((value, channel) => rings.from[index][channel] + (value - rings.from[index][channel]) * eased)) : to, done: k >= 1 || !rings.from };
  }

  // Where a point in the window falls on the record, as record.mjs measures it.
  function measure(x, y) {
    if (!size) return null;
    const box = canvas.getBoundingClientRect();
    if (!box.width) return null;
    const one = box.width * PLACE.radius;
    const nx = ((x - box.left) / box.width - PLACE.x) / PLACE.radius;
    const ny = ((y - box.top) / box.height - PLACE.y) / PLACE.radius;
    const [cosine, sine] = [Math.cos(swing), Math.sin(swing)];
    const [dx, dy] = [MIDDLE[0] - PIVOT[0], MIDDLE[1] - PIVOT[1]];
    return { nx, ny, one, gap: Math.hypot(nx - PIVOT[0] - dx * cosine + dy * sine, ny - PIVOT[1] - dx * sine - dy * cosine) };
  }
  const resting = () => (down ? along * DRIFT : LIFTED);

  // At thirty frames a second or fewer, a record that hears the music is drawn in the motion's own frames, so the window
  // wakes once for both.
  const led = () => Boolean(heard) && fps <= 30;
  function step(now) {
    raf = 0;
    if (stopped || !size) return;
    // Out of sight, nothing is drawn until something asks again.
    if (!canvas.clientWidth) { last = 0; return; }
    if (last && now - last < frameMs) { if (!led()) paint(); return; }
    if (last && late < LATE) late = now - last > SLOW_MS ? late + 1 : Math.max(0, late - 1);
    const lapse = last ? Math.min(200, now - last) : 16;
    last = now;
    // What moves asks for the next frame; when nothing does, the drawing rests.
    let moving = false;
    const ease = (value, to, ms, enough = 0.002) => {
      const next = reduced.matches || Math.abs(to - value) < enough ? to : to + (value - to) * Math.exp(-lapse / ms);
      if (next !== to) moving = true;
      return next;
    };
    speed = reduced.matches ? 0 : ease(speed, turning ? 1 : 0, turning ? SPIN_UP_MS : SPIN_DOWN_MS, 0.01);
    if (speed) { moving = true; if (now >= heldUntil) angle = (angle + lapse / TURN_MS * TAU * speed) % (TAU * 8); }
    if (swingTo) {
      const k = Math.min(1, (now - swingTo.start) / SWING_MS);
      const soft = (at) => { const to = Math.min(1, Math.max(0, at)); return to * to * (3 - 2 * to); };
      swing = swingTo.from + (resting() - swingTo.from) * soft((k - RISE) / (1 - 2 * RISE));
      raised = Math.min(1, swingTo.raised + soft(k / RISE)) * soft((1 - k) / RISE);
      if (k >= 1) swingTo = null; else moving = true;
    } else swing = ease(swing, resting(), FOLLOW_MS, 0.0005);
    const at = pointer && measure(pointer.x, pointer.y);
    if (at) { near.x = at.nx; near.y = at.ny; }
    near.p = ease(near.p, at ? Math.min(1, Math.max(0, 1 - (at.gap - Math.max(REACH, HALF + 10 / at.one)) * at.one / NEAR_PX)) : 0, NEAR_MS, 0.01);
    idle = ease(idle, turning && !heard && !reduced.matches ? 1 : 0, 700);
    // A stall is no longer than a frame here, or the meter would show before its bars had time to rise.
    hears = ease(hears, heard ? 1 : 0, heard ? 200 * Math.max(1, lapse / 34) : 600);
    if (draw(now) || heard) moving = true;
    if (!moving || document.hidden) last = 0;
    else if (led()) return;
    else if (late < LATE && fps > 30) paint();
    else timer = setTimeout(() => { timer = 0; paint(); }, late < LATE ? Math.max(0, now + 1000 / fps - 13 - performance.now()) : STEP_MS);
  }
  const paint = () => { if (!raf && !timer && !stopped) raf = requestAnimationFrame(step); };

  // Draws the record as it is now, and says whether its opening or its colours are still on their way.
  function draw(now) {
    if (gl.isContextLost()) return false;
    const opening = reduced.matches ? 1 : Math.min(1, (now - opened) / OPEN_MS);
    const { colours, done } = blend(now);
    gl.viewport(0, 0, pixels, pixels);
    const share = (list) => list.map((value) => value / 255);
    gl.uniform1f(places.pitch, pitch);
    // The song runs over the grooves that show, and leaves the thin last ones to its end.
    gl.uniform1f(places.song, along && 0.9 + along * (0.9 - RECORD.inner / RECORD.rim) / pitch);
    gl.uniform1f(places.side, pixels);
    gl.uniform1f(places.turn, angle);
    gl.uniform1f(places.dark, colour.dark ? 1 : 0);
    gl.uniform1f(places.depth, rings.to && colour.coverLight > 0 ? 0.95 : 0.72);
    gl.uniform1f(places.open, 1 - (1 - opening) ** 2);
    gl.uniform1f(places.idle, idle);
    gl.uniform1f(places.hears, hears);
    gl.uniform3fv(places.ink, share(colour.ink));
    gl.uniform3fv(places.rings, colours.flatMap(share));
    gl.uniform2f(places.sound, heard?.level ?? 0, heard?.pulse ?? 0);
    gl.uniform2fv(places.bands, columns.flatMap((of) => [bars.bands, bars.peaks].map((each) => Math.max(...of.map((at) => each[at])))));
    gl.uniform2fv(places.spans, spans);
    gl.uniform1fv(places.notes, FIFTHS.map((note) => (heard ? heard.chroma[note] : 0) ** 2));
    gl.uniform2f(places.tile, tile[0], tile[1]);
    gl.uniform3f(places.near, near.x, near.y, near.p);
    gl.uniform3f(places.swing, Math.cos(swing), Math.sin(swing), 1 + RAISED * raised);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return opening < 1 || !done;
  }

  function release() {
    if (stopped || canvas.clientWidth) return;
    size = full = 0;
    canvas.width = canvas.height = 1;
    for (const index of [0, 1]) {
      gl.activeTexture(gl.TEXTURE0 + index);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
  }
  function resize() {
    clearTimeout(kept);
    const next = Math.floor(Math.min(canvas.clientWidth, canvas.clientHeight));
    if (stopped) return;
    if (!next) { kept = setTimeout(release, KEPT_MS); return; }
    const wanted = Math.min(4096, Math.round(next * (devicePixelRatio || 1)));
    size = next;
    if (wanted !== full) {
      full = wanted;
      press();
    }
    fit();
    read();
    step(performance.now());
  }
  const read = () => { const { ink, dark, coverLight } = look(); colour = { ink, dark, coverLight }; };
  // While the window is being resized the last drawing scales with its box; it is drawn again once the size settles.
  const observer = new ResizeObserver(() => { clearTimeout(settle); settle = setTimeout(resize, size ? 140 : 0); });
  const unlook = onLook(() => { if (!size) return; resize(); });
  const unhear = sound.draw((values, now) => {
    const on = !values.quiet || values.level > 0 || values.pulse > 0;
    heard = on && turning && !reduced.matches ? { level: values.level, pulse: values.pulse, chroma: values.chroma } : null;
    if (heard) bars = { bands: [...values.bands], peaks: [...values.peaks] };
    if (!size || !canvas.clientWidth || !(heard || hears)) return;
    if (!led()) { paint(); return; }
    if (late >= LATE && now - last < STEP_MS) return;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    raf = timer = 0;
    step(now);
  });
  const wake = () => { if (!document.hidden && size) paint(); };
  // The dotted record in this one's place, on a canvas of its own: a canvas that had WebGL can't be drawn on any other way.
  let dots = null;
  function standIn() {
    const node = document.createElement("canvas");
    node.className = `${canvas.className} stand-in`;
    node.setAttribute("aria-hidden", "true");
    canvas.after(node);
    const record = mountRecord(node, { across });
    record.shown(scale);
    record.needle(down, true);
    record.tint(rings.to, true);
    record.turn(turning);
    dots = { record, leave() { record.stop(); node.remove(); dots = null; } };
  }
  const context = keepContext(canvas, {
    // A lost context comes back empty: the program and the masks are made again.
    restore() { build(); full = size = 0; resize(); },
    gone: standIn,
    back() { dots?.leave(); },
  });
  function move(on, instant) {
    clearTimeout(lifting);
    lifting = 0;
    down = on;
    swingTo = instant || reduced.matches ? null : { from: swing, raised, start: performance.now() };
    if (!swingTo) { swing = resting(); raised = 0; }
    dots?.record.needle(on, instant);
    wake();
  }
  build();
  observer.observe(canvas);
  document.addEventListener("visibilitychange", wake);
  reduced.addEventListener("change", wake);
  resize();

  return {
    turn(on) { turning = Boolean(on); dots?.record.turn(on); wake(); },
    needle(on, instant = false) {
      on = Boolean(on);
      if (on === down && !instant) { clearTimeout(lifting); lifting = 0; return; }
      if (!on && !instant) { lifting ||= setTimeout(() => move(false, false), STAYS_MS); return; }
      move(on, instant);
    },
    along(fraction) {
      const next = Math.min(1, Math.max(0, Number(fraction) || 0));
      if (next === along) return;
      along = next;
      wake();
    },
    open() { opened = performance.now(); if (!size) resize(); wake(); },
    // Drawn again first: a WebGL canvas keeps no picture once the frame that drew it has been shown.
    printOn(print) { if (size && !context.lost) { draw(performance.now()); print.drawImage(canvas, 0, 0, print.canvas.width, print.canvas.height); } },
    // How far the record has turned, so another drawing of it can take over in place.
    get turned() { return angle; },
    // Drawn at once, before the next frame shows it, or that frame would have it as it was left.
    set turned(next) { angle = next; if (size) draw(performance.now()); else resize(); wake(); },
    near(x, y) { pointer = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null; dots?.record.near(x, y); wake(); },
    spin(distance) {
      if (!size || !distance) return;
      angle += distance / (size * scale * PLACE.radius);
      heldUntil = performance.now() + HELD_MS;
      dots?.record.spin(distance);
      wake();
    },
    shown(next) {
      if (Math.abs(next - scale) < 0.0005) return;
      scale = next;
      dots?.record.shown(next);
      if (!size) return;
      // A new size empties the bitmap, so it is drawn at once, in the same frame as the transform.
      fit();
      draw(performance.now());
    },
    hit(x, y) {
      const at = measure(x, y);
      if (!at) return null;
      return at.gap <= Math.max(REACH, HALF + 10 / at.one) ? "arm" : Math.hypot(at.nx, at.ny) <= 1.04 ? "disc" : null;
    },
    place() {
      if (!size) return null;
      const box = canvas.getBoundingClientRect();
      return { x: box.left + box.width * PLACE.x, y: box.top + box.height * PLACE.y, radius: box.width * PLACE.radius };
    },
    tint(colours, instant = false) {
      const next = colours?.length ? colours.slice(0, 3) : null;
      if (JSON.stringify(next) === JSON.stringify(rings.to)) return;
      const now = performance.now();
      rings = { from: instant ? null : blend(now).colours, to: next, start: now };
      dots?.record.tint(colours, instant);
      wake();
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      clearTimeout(lifting);
      clearTimeout(settle);
      clearTimeout(kept);
      observer.disconnect();
      unlook();
      unhear();
      document.removeEventListener("visibilitychange", wake);
      reduced.removeEventListener("change", wake);
      context.stop();
      dots?.leave();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
