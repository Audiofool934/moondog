// The window's record: the key visual (assets/brand/moondog-lunar-record) as a living print. Its lines are drawn by a
// shader at the screen's own resolution, so they stay fine at any size and turn as smoothly as the display. Where
// WebGL isn't there, the window draws the terminal's field of dots instead (record.mjs).
//
//   The moon   One groove, spiralling in from the rim, its turns far enough apart that no screen makes moiré of them. Only
//              the craters ride the record as it turns; the light on the vinyl stays where the lamp is.
//   The dog    Always still, with a slim crescent moon for an earcup. It looks copied often: slits and pieces are missing.
//   The grains What the needle rubs off, riding away on the grooves behind it (needle-grains.mjs).
//   The glass  All of it is seen as on an old picture tube: drawn first as a plain picture, then shown through a second
//              shader in fine beam lines, a little out of true, with light spreading round it. The glass stands still.
//   The neck   It has no cut edge: it comes apart along the tube's lines, and pieces of them come loose, fall
//              across the grooves and crumble into grains (waterfall.mjs).
//   The light  Always the same. Nothing on the record grows brighter or darker while it plays: not with the music, not
//              with the song's place, not on a timer. It only turns, slowly.
//   The arm    Long, slim and straight, its headshell set at an angle, with the key visual's own parts (tonearm.mjs).
//
// Colour is a trace of the cover's, in the grooves alone; the dog and the arm stay in ink.
import { logoPlate } from "../../src/surfaces/brand/logo.mjs";
import { drawCrescent } from "./earcup.mjs";
import { look, onLook } from "./halftone.mjs";
import { keepContext } from "./keep-context.mjs";
import { everyOther, forget } from "./frames.mjs";
import { motion } from "./music-motion.mjs";
import { mountRecord } from "./record.mjs";
import { needleGrains } from "./needle-grains.mjs";
import { lineBegins } from "./picture-tube.mjs";
import { drawTonearm, PIVOT as ARM_PIVOT, STYLUS as ARM_STYLUS } from "./tonearm.mjs";
import { wander } from "./wander.mjs";
import { createWaterfall } from "./waterfall.mjs";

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
// A row and a column of the falling neck, in the plate's units.
const BAR = Object.freeze([18.2, 8.3]);
// The neck's left and right, its lower edge at x, and that edge at even steps for the shader.
const [LEFT, RIGHT] = [PLATE.neck[0][0], PLATE.neck.at(-1)[0]];
const neckLow = (x) => {
  const at = Math.max(1, PLATE.neck.findIndex(([to]) => to >= x)), [from, to] = [PLATE.neck[at - 1], PLATE.neck[at]];
  return from[1] + (to[1] - from[1]) * (x - from[0]) / (to[0] - from[0]);
};
const LOW = Array.from({ length: 24 }, (_, at) => neckLow(LEFT + (RIGHT - LEFT) * at / 23));
// How far up the neck it comes apart.
const TORN = 56;
// The neck's columns, `wide` apart, each with its lower edge and the way from there to the rim.
const neckColumns = (wide) => Array.from({ length: Math.ceil(RIGHT / wide) }, (_, column) => (column + 0.5) * wide).filter((x) => x > LEFT && x < RIGHT).map((x) => {
  const low = neckLow(x);
  return { x, low, room: RECORD.cy + Math.sqrt((RECORD.rim - 4) ** 2 - (x - RECORD.cx) ** 2) - low };
});
// All records in the window share one waterfall, so it goes on where it was when one takes over from another. It falls
// in rows of BAR, whatever the size of the record; a small one shows only some of its columns.
const NECK = neckColumns(BAR[0]);
let waterfall = null;
// Where the light falls on the vinyl, another place each time the window opens.
const LUCK = 5 + Math.random() * 40;
// The arm is drawn once, in this box of the record's unit coordinates, and turned about its pivot.
const ARM_BOX = { x: 0.3, y: -1.1, side: 1.5 };
// One turn takes about this long, now a little more and now a little less. Turning faster, the craters' blank rounds
// pass a place on the record often enough to look like a light that comes and goes.
const TURN_MS = 40000;
// The platter comes up to speed and runs down like one, each over about this long.
const SPIN_UP_MS = 420;
const SPIN_DOWN_MS = 620;
const HELD_MS = 220;
// The arm swings as if on a spring that never overshoots: this quickly, a little different each time, and in under a
// second. It keeps its speed when it is sent back on its way, so nothing that interrupts it shows as a jump.
const SWING = 8.6;
// A seek stops the music for a moment. The arm waits this long before it lifts, so then it stays down. A press doesn't wait.
const STAYS_MS = 220;
// The least room from one groove to the next, in the window's own pixels.
const GROOVE_PX = 5;
const DRIFT_MS = 2400;
const OPEN_MS = 900;
// A screen that keeps falling behind SLOW_MS a frame turns the record in
// the dotted record's steps instead, as sharp as before and at a fraction of the work.
const SLOW_MS = 45;
const STEP_MS = 125;
const LATE = 24;
// Out of sight this long, the record gives its bitmap and masks back: at the full window's size they are many megabytes.
const KEPT_MS = 4000;
// The arm's swing off the record, about its pivot: as far as takes the needle just past the rim.
const LIFTED = (() => {
  const [x, y] = [STYLUS[0] - PIVOT[0], STYLUS[1] - PIVOT[1]];
  let turn = 0;
  while (Math.hypot(PIVOT[0] + x * Math.cos(turn) - y * Math.sin(turn), PIVOT[1] + x * Math.sin(turn) + y * Math.cos(turn)) < 1.06) turn -= 0.01;
  return turn;
})();
// As on the dotted record: a click takes the arm within REACH of its middle, and a pointer lights it from NEAR_PX beyond. The arm's own ends are never out of reach, however small the record.
const REACH = 0.46;
const HALF = Math.hypot(PIVOT[0] - STYLUS[0], PIVOT[1] - STYLUS[1]) / 2;
const NEAR_PX = 36;
const NEAR_MS = 90;

// Where the needle stands on the record: its angle, and how far out. A grain is about this many of the window's pixels, fewer on a small record.
const NEEDLE = Math.atan2(STYLUS[1], STYLUS[0]), PLAYED = Math.hypot(...STYLUS);
const GRAIN_PX = 3;
// The seconds a piece falling from the neck is drawn along its way for.
const TRAIL = 1 / 60;

const VERTEX = `#version 300 es
layout(location = 0) in vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }`;

// The record is a print in one ink: the cover leaves a trace of its colours in the grooves, and the lamp a trace of light.
const TRACE = 0.18;
const SHEEN = 0.1;

// How worn the picture is, from 0, whole and sharp, to 1.
const WEAR = 0.6;

const FRAGMENT = `#version 300 es
precision highp float;
uniform float side, turn, pitch, dark, depth, open, luck, wear;
uniform vec2 tile;    // how far apart the dog's lines lie, by rows of two, in the plate's units
uniform float beam;   // a line of the tube's beam, in the plate's units
const float LOW[${LOW.length}] = float[](${LOW.map((y) => y.toFixed(1)).join(", ")});   // the neck's edge, from its left to its right
uniform vec3 near;    // the pointer in unit coordinates, and how strongly the arm answers it
uniform vec2 swing;   // the arm's turn, as cosine and sine
uniform sampler2D plate, arm;
out vec4 paint;        // red what is ink, green what is groove
const vec2 PLACE = vec2(${PLACE.x}, ${PLACE.y});
const float RADIUS = ${PLACE.radius};
const float RIM = ${RECORD.rim.toFixed(3)};
const vec2 PIVOT = vec2(${PIVOT.map((n) => n.toFixed(5)).join(", ")});
const vec3 CRATERS[${PLATE.craters.length}] = vec3[](${PLATE.craters.map(({ cx, cy, r }) => `vec3(${[...unit([cx, cy]), r / RECORD.rim].map((n) => n.toFixed(5)).join(", ")})`).join(", ")});
const float INNER = ${(RECORD.inner / RECORD.rim).toFixed(4)};
const float NEEDLE = ${NEEDLE.toFixed(4)};

float hash(vec2 p) { vec3 q = fract(p.xyx * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float hash(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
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
  q = vec2(q.x * swing.x + q.y * swing.y, q.y * swing.x - q.x * swing.y) + PIVOT;
  vec2 cell = (q - vec2(${ARM_BOX.x}, ${ARM_BOX.y})) / ${ARM_BOX.side};
  // Read everywhere, then kept to its box: a texture read on one side of a branch alone has no size to pick its
  // detail by along the edge, and a GPU may take its coarsest there, which shows as a hairline.
  vec2 needle = texture(arm, cell).rg * float(all(greaterThan(cell, vec2(0))) && all(lessThan(cell, vec2(1))));

  float grooves = 0.;
  if (r < 1.02 && shape.g < .999) {
    float c = cos(turn), s = sin(turn);
    vec2 m = vec2(p.x * c + p.y * s, p.y * c - p.x * s);   // the same place on the turning moon
    float line = .0033, clear = 1.;
    for (int i = 0; i < CRATERS.length(); i++) {
      vec3 crater = CRATERS[i];
      vec2 v = m - crater.xy;
      float d = length(v), size = crater.z;
      float edge = size * 1.24;
      clear *= smoothstep(edge - pixel, edge + pixel, d);
      if (d < edge) {
        float angle = atan(v.y, v.x) + 3.1416;
        float wide = size > .06 ? 1. : 0.;
        grooves = max(grooves, ringed(d, angle, size * .27, line * .5, pixel, size * 1.2, size * .5));
        grooves = max(grooves, ringed(d, angle, size * .46, line * .62, pixel, 1., 0.));
        grooves = max(grooves, ringed(d, angle, size * mix(1., .72, wide), line * .5, pixel, size * .5, size * .12));
        grooves = max(grooves, wide * ringed(d, angle, size, line * .42, pixel, size * .28, size * .1));
      }
    }
    // One groove winds in from the rim. How far along it this is, in turns from the needle, and how far from its middle.
    float theta = atan(p.y, p.x), round_ = fract((theta - NEEDLE) / 6.28319);
    float count = (1. - r) / pitch - round_;
    float index = floor(count + .5);
    float away = abs(count - index) * pitch;
    float along = index + round_;
    // The lines thicken and thin a little with the light on the vinyl, which stays where it is as the record turns.
    float sea = noise(p * 2.6 + luck) * .62 + noise(p * 6.1 + luck) * .38;
    float grain = noise(vec2(along, 4.5));
    float fan = pow(abs(cos(theta + .86 + (grain - .5) * .16)), 14.);
    float light = clamp(.5 + (sea - .5) * 1.2 + fan * ${SHEEN}, 0., 1.);
    float half_ = pitch * mix(.09, .22, mix(1. - light, light, dark));
    // The line drops out here and there. What is lost lies on the record, and turns with it.
    float key = fract((theta - turn) / 6.28319) * 6.28319 * r;
    float lost = noise(vec2(key * 17. + index * 7., index * 3.1)) * .6 + noise(vec2(key * 60., index * 5.7)) * .4;
    half_ *= smoothstep(-.05, .05, lost - mix(.2, .41, wear));
    // It starts from nothing under the rim, and its last turns thin out before the label.
    half_ *= smoothstep(.7, 1.15, along) * smoothstep(INNER, INNER + .11, r);
    float drawn = step(.7, along) * step(INNER, r);
    // Under a pixel a line keeps its width and gives up strength instead, so it never breaks.
    float thin = min(1., half_ * 2. / pixel);
    float groove = covered(away, max(half_, pixel * .5), pixel) * thin * drawn * clear;
    grooves = max(max(grooves, groove), covered(abs(r - 1.), .0026, pixel));
    // Dust, a speck at a time.
    vec2 dust = m * 46., grit = floor(dust);
    if (hash(grit + 3.) > mix(.99, .962, wear)) grooves = max(grooves, covered(length(dust - grit - .5 - .3 * (vec2(hash(grit), hash(grit + 9.)) - .5)) / 46., .002 + .0045 * hash(grit + 5.), pixel));
    // Opening, the record is cut from the rim inward.
    grooves *= smoothstep(0., .12, open * 1.4 - (1. - r) * 1.6);
    grooves *= (1. - shape.g) * (1. - needle.y);
  }

  // The dog is solid, as a picture that has been copied often is: whole pieces of it never came through, and here and
  // there a line between two rows of its bars did. It stands still.
  float dog = 0.;
  if (shape.r > .001) {
    vec2 plot = p * RIM + 512.;
    float rows = tile.y * 2., lost = noise(plot / 15. + 83.) * .5 + noise(plot / 6. + 83.) * .5;   // 83: where the worn spots leave the earcup and the face clear
    float slit = covered(abs(fract(plot.y / rows) - .5) * rows, tile.y * .24, RIM * pixel) * smoothstep(-.04, .04, noise(vec2(plot.x / 42., floor(plot.y / rows) * 3.7)) - mix(.72, .56, wear));
    float gone = smoothstep(-.02, .02, lost - mix(.83, .707, wear));
    dog = shape.r * (1. - gone) * (1. - slit * (1. - shape.b));
    // Toward its edge the neck comes apart line by line, as a picture does where the signal fails.
    float place = (plot.x - ${LEFT.toFixed(1)}) / ${(RIGHT - LEFT).toFixed(1)} * 23.;
    if (place > 0. && place < 23.) {
      int i = int(place);
      float up = mix(LOW[i], LOW[i + 1], fract(place)) - plot.y, row = floor(plot.y / beam);
      if (up < ${TORN}.) {
        float torn = noise(vec2(plot.x / 21. + hash(row + luck) * 40., row * 7.3 + luck)) * .75 + noise(vec2(plot.x / 5., row * 3.1)) * .25;
        dog *= smoothstep(-.05, .05, torn - mix(.95, .02, pow(clamp(up / ${TORN}., 0., 1.), .7)));
      }
    }
  }

  float lit = near.z * (.55 + .45 * exp(-dot(p - near.xy, p - near.xy) / .012));
  float held = needle.r * mix(.84, 1., lit);

  float over = max(dog * .93, held);
  paint = vec4(over, grooves * depth * (1. - over), 0., 1.);
}`;

// The glass the picture is seen through, a picture tube's: it bulges, a beam draws in lines that are wider where there is
// more to draw, and light spreads in it, in a halo close round and a faint wash beyond. All of that stands still, so
// nothing flickers and nothing rolls.
const GLASS = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform highp sampler2D begins;   // how far aside each line of the beam begins, in pixels
uniform vec2 reach[3];            // how far apart the picture is read, sharp, for the halo and for the wash, and from which copy
uniform float side, css, dark, wear;   // css: the bitmap's pixels to one of the window's
uniform vec3 ink, rings[3];
out vec4 paint;
// The picture out of focus by its reach in pixels: four places round the middle, from a copy as coarse as they lie apart.
vec2 soft(vec2 p, vec2 reach) {
  vec2 a = reach.x * vec2(.92, .38), b = vec2(-a.y, a.x);
  return (textureLod(picture, p + a, reach.y).rg + textureLod(picture, p - a, reach.y).rg + textureLod(picture, p + b, reach.y).rg + textureLod(picture, p - b, reach.y).rg) * .25;
}
void main() {
  vec2 p = gl_FragCoord.xy, n = p / side * 2. - 1.;
  vec2 q = (n * (1. + .075 * wear * (dot(n, n) - .62)) * .5 + .5) * side;
  // No two of the beam's lines begin quite at the same place.
  q.x += texture(begins, vec2(.5, q.y / side)).r;
  vec2 at = q / side, wash = soft(at, reach[2]);
  if (wash.r + wash.g <= 0.) { paint = vec4(0); return; }
  vec2 sharp = soft(at, reach[0]), halo = soft(at, reach[1]);
  float pitch = max(3., floor(3. * css + .5));
  float beam = 1. + mix(.55, .2, sqrt(sharp.r)) * mix(.4, 1., wear) * cos((p.y + .5) / pitch * 6.28319);
  float solid = smoothstep(.2, .72, sharp.r) * min(beam, 1.35);
  solid = min(1., solid + (halo.r * mix(.26, .46, dark) + wash.r * mix(.14, .24, dark)) * mix(.55, 1., wear) * (1. - min(1., solid)));
  float lines = min(1., smoothstep(.1, .6, sharp.g) * mix(1., beam, .5) * .66 + halo.g * .3 * mix(.55, 1., wear)) * (1. - solid);
  float r = length((vec2(p.x, side - p.y) / side - vec2(${PLACE.x}, ${PLACE.y})) / ${PLACE.radius});
  vec3 tint = r > .78 ? mix(rings[1], rings[0], smoothstep(.78, .98, r)) : mix(rings[2], rings[1], smoothstep(.52, .78, r));
  paint = vec4(mix(ink, tint, ${TRACE}) * lines + ink * solid, lines + solid);
}`;

// What is loose at the neck and the needle, one rectangle each: its middle and half its size in the plate's units, and how strong it is.
const LOOSE = [`#version 300 es
uniform float side;
uniform float clear;   // how far round it the grooves are cleared, in the plate's units; 0 for the bar itself
in vec4 box;
in float strong;
out vec2 off;
out vec3 bar;
void main() {
  float scale = side * ${PLACE.radius} / ${RECORD.rim.toFixed(3)};
  vec2 reach = (box.zw + clear) * scale;
  vec2 corner = vec2(gl_VertexID % 2, gl_VertexID / 2) * 2. - 1.;
  off = corner * (reach + 1.);
  bar = vec3(reach, strong);
  vec2 at = (box.xy - ${RECORD.cx.toFixed(1)}) * scale + vec2(${PLACE.x}, ${PLACE.y}) * side + off;
  gl_Position = vec4(at.x / side * 2. - 1., 1. - at.y / side * 2., 0., 1.);
}`, `#version 300 es
precision highp float;
in vec2 off;
in vec3 bar;
out vec4 paint;
void main() {
  vec2 inside = clamp(bar.xy - abs(off) + .5, 0., 1.);
  float a = inside.x * inside.y * bar.z;
  paint = vec4(a * .93, 0., 0., a);
}`];

function compile(gl, sources = [VERTEX, FRAGMENT]) {
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, sources[0]], [gl.FRAGMENT_SHADER, sources[1]]]) {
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

function uniforms(gl, program) {
  const places = {};
  for (let index = 0; index < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); index += 1) {
    const { name } = gl.getActiveUniform(program, index);
    places[name.replace("[0]", "")] = gl.getUniformLocation(program, name);
  }
  return places;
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
// How far down the grooves are quiet at x, smoothly from one column to the next.
function fallsAt(ends, x) {
  const next = Math.max(1, ends.findIndex(({ x: at }) => at >= x)), [a, b] = [ends[next - 1], ends[next]];
  const k = Math.min(1, Math.max(0, (x - a.x) / (b.x - a.x)));
  return a.falls + (b.falls - a.falls) * k * k * (3 - 2 * k);
}
function dogMask(side, ends) {
  const scale = side * PLACE.radius / RECORD.rim;
  const { cup, gap, halo } = PLATE;
  return mask(side, scale, side * PLACE.x - RECORD.cx * scale, side * PLACE.y - RECORD.cy * scale, (context, pass) => {
    const circle = (r) => { context.beginPath(); context.arc(cup.cx, cup.cy, r, 0, TAU); };
    const whole = new Path2D(`${PLATE.head}${PLATE.band}`);
    pass("#f00");
    context.fill(whole);
    // The gaps between head and band, and the blank earcup, cut from the dog alone.
    pass("#0ff", "multiply");
    context.lineWidth = gap;
    context.stroke(new Path2D(PLATE.bandGap));
    circle(cup.r + gap); context.fill();
    pass("#f00");
    drawCrescent(context, cup);
    pass("#0f0");
    context.lineWidth = halo * 2;
    context.fill(whole); context.stroke(whole);
    circle(cup.r + halo); context.fill();
    pass("#00f");
    circle(cup.r + gap / 2); context.fill();
    // Under the neck the grooves are quiet, further down in one place than in another, so what falls stands clear of them.
    for (let x = LEFT; x < RIGHT + 36; x += 3) {
      const low = neckLow(Math.min(x, RIGHT)), falls = fallsAt(ends, x), quiet = context.createLinearGradient(0, low, 0, low + falls);
      quiet.addColorStop(0, "#0f0");
      quiet.addColorStop(0.35, "#0b0");
      quiet.addColorStop(1, "#000");
      pass(quiet, "lighter");
      // The grooves come back softly beside the neck.
      context.globalAlpha = Math.min(1, (RIGHT + 36 - x) / 72);
      context.fillRect(x, low, 3, falls);
    }
  });
}
// The columns of the neck a record this size shows, how far down the grooves give way under each, and which column of
// the waterfall it is.
function neckEnds(tile) {
  waterfall ??= createWaterfall({ room: NECK.map(({ room }) => room / BAR[1]) });
  return neckColumns(tile[0]).map(({ x, low }) => {
    const column = NECK.reduce((best, { x: at }, index) => (Math.abs(at - x) < Math.abs(NECK[best].x - x) ? index : best), 0);
    return { column, x, low, falls: waterfall.falls[column] * BAR[1] };
  });
}
function armMask(side) {
  const scale = side / (ARM_BOX.side * RECORD.rim);
  return mask(side, scale, -(RECORD.cx + ARM_BOX.x * RECORD.rim) * scale, -(RECORD.cy + ARM_BOX.y * RECORD.rim) * scale, (context, pass) => {
    drawTonearm(context, (part) => (part === "clear" ? pass("#0f0") : part === "ink" ? pass("#f00") : pass("#0ff", "multiply")), { halo: PLATE.halo });
  });
}

/** The record's parts at one size, for the iPhone app, which draws the same record with Metal (mobile/scripts/write-record.mjs). */
export const recordParts = (side) => ({
  plate: dogMask(side, neckEnds(BAR)), arm: armMask(side),
  figure: {
    place: [PLACE.x, PLACE.y, PLACE.radius], rim: RECORD.rim, middle: [RECORD.cx, RECORD.cy], inner: RECORD.inner / RECORD.rim, pitch: RECORD.pitch / RECORD.rim,
    pivot: PIVOT, stylus: STYLUS, armBox: [ARM_BOX.x, ARM_BOX.y, ARM_BOX.side], lifted: LIFTED, bar: BAR,
    craters: PLATE.craters.map(({ cx, cy, r }) => [...unit([cx, cy]), r / RECORD.rim]),
    neck: { left: LEFT, right: RIGHT, torn: TORN, low: LOW, columns: NECK.map(({ x, low, room }) => [x, low, room]) },
  },
});

/**
 * Draws the engraved record into `canvas`, sized by its CSS box, with the controls mountRecord returns, and three of
 * its own: along(fraction) says how far into the song the needle is, open() cuts the record afresh as it
 * comes into view, and turned is how far round it is. `fps` is the most frames it draws a second. Returns null where WebGL 2 isn't there, and the caller draws the dotted record instead.
 * Where WebGL goes away later and stays away, the dotted record, `across` dots wide, stands in until it is back.
 */
export function mountEngraving(canvas, { fps = 60, sound = motion, across = null, wear = WEAR } = {}) {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  if (!gl) return null;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let program = null;
  let places = {};
  let loose = null;
  let glass = null;
  // How strongly the needle's grains show: they fade once it is off.
  let worn = 0;
  const grains = needleGrains();
  let size = 0;
  // The bitmap's side as the box is laid out and as a transform shows it, so the screen never resamples the lines.
  let full = 0;
  let pixels = 0;
  let scale = 1;
  // The dog's rows and the grooves' pitch, chosen for the laid-out size and kept while the record shrinks.
  let tile = [...BAR];
  let ends = [];
  let pitch = RECORD.pitch / RECORD.rim;
  const frameMs = 1000 / fps - 3;
  let colour = { ink: [0, 0, 0], dark: false, coverLight: 1 };
  let raf = 0;
  let last = 0;
  let settle = 0;
  let kept = 0;
  let stopped = false;
  let angle = Math.random() * TAU;
  const pace = wander(0.65, 1.4, 9);
  let speed = 0;
  let turning = false;
  let heldUntil = 0;
  // The needle: on the record or off it, and its swing as drawn.
  let down = true;
  let swing = 0;
  let rate = 0;
  let spring = SWING;
  let swinging = false;
  let lifting = 0;
  let rings = { from: null, to: null, start: 0 };
  let opened = -Infinity;
  let pointer = null;
  let near = { p: 0, x: 0, y: 0 };
  let late = 0;
  let timer = 0;
  let shared = false;

  function build() {
    const falls = compile(gl, LOOSE);
    loose = { program: falls, shape: gl.createVertexArray(), boxes: gl.createBuffer(), ...Object.fromEntries(["side", "clear"].map((name) => [name, gl.getUniformLocation(falls, name)])) };
    gl.bindVertexArray(loose.shape);
    gl.bindBuffer(gl.ARRAY_BUFFER, loose.boxes);
    for (const [name, count, from] of [["box", 4, 0], ["strong", 1, 16]]) {
      const slot = gl.getAttribLocation(falls, name);
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, count, gl.FLOAT, false, 20, from);
      gl.vertexAttribDivisor(slot, 1);
    }
    gl.bindVertexArray(null);
    program = compile(gl);
    places = uniforms(gl, program);
    const seen = compile(gl, [VERTEX, GLASS]);
    glass = { program: seen, places: uniforms(gl, seen), frame: gl.createFramebuffer(), picture: gl.createTexture(), side: 0 };
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, glass.picture);
    for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    ["plate", "arm"].forEach((name, index) => {
      gl.activeTexture(gl.TEXTURE0 + index);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
      gl.uniform1i(places[name], index);
    });
  }
  function press() {
    // Whole rows of pixels, so every row is as sharp as the next; too fine for the screen, they are twice the size.
    const radius = full * PLACE.radius;
    const plate = radius / RECORD.rim;
    const coarse = plate * BAR[1] < 4.6 ? 2 : 1;
    tile = [BAR[0] * coarse, Math.max(3, Math.round(BAR[1] * coarse * plate)) / plate];
    ends = neckEnds(tile);
    [dogMask(full, ends), armMask(Math.ceil(2 * full * PLACE.radius * ARM_BOX.side))].forEach((art, index) => {
      gl.activeTexture(gl.TEXTURE0 + index);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, art);
      gl.generateMipmap(gl.TEXTURE_2D);
    });
    // Fewer grooves than the logo's, and never so close that a screen's own pixels could make a pattern with them.
    pitch = Math.max(1.35 * RECORD.pitch / RECORD.rim, GROOVE_PX / (size * PLACE.radius));
  }
  function fit() {
    pixels = Math.max(1, Math.round(full * scale));
    // Both sides are compared: a new canvas is 300 by 150, so its width alone may already fit.
    if (canvas.width !== pixels || canvas.height !== pixels) canvas.width = canvas.height = pixels;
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
  const resting = () => (down ? 0 : LIFTED);

  function step(now) {
    raf = 0;
    if (stopped || !size) return;
    // Out of sight, nothing is drawn until something asks again.
    if (!canvas.clientWidth) { last = 0; return; }
    // Too soon after the last. A record at half speed waits for the shared frame: asking for one of its own, it would stay
    // a frame apart from the rest for good, and the window would wake for both.
    if (last && !swinging && now - last < frameMs) { if (fps > 30) paint(); else shared = everyOther(inTurn); return; }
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
    const was = angle;
    if (speed) { moving = true; if (now >= heldUntil) angle = (angle + lapse / TURN_MS * TAU * speed * pace(lapse / 1000)) % (TAU * 8); }
    if (speed) waterfall?.step(lapse / 1000 * speed, sound.values?.drive, sound.values && !sound.values.quiet ? sound.values.loud[1] : undefined);
    // The grains lie on the record and go round with it. Each time the needle comes down it begins afresh.
    if (!worn) grains.clear();
    if (speed && down && !swinging) grains.step(lapse / 1000 * speed, Math.abs(angle - was) % TAU / TAU);
    worn = ease(worn, down && !swinging ? 1 : 0, down ? 900 : 1600);
    if (swinging) {
      const seconds = lapse / 1000, away = swing - resting(), pull = (rate + spring * away) * seconds, left = Math.exp(-spring * seconds);
      swing = resting() + (away + pull) * left;
      rate = (rate - spring * pull) * left;
      if (Math.abs(swing - resting()) < 0.0008 && Math.abs(rate) < 0.004) { swing = resting(); rate = 0; swinging = false; }
      else moving = true;
    }
    const at = pointer && measure(pointer.x, pointer.y);
    if (at) { near.x = at.nx; near.y = at.ny; }
    near.p = ease(near.p, at ? Math.min(1, Math.max(0, 1 - (at.gap - Math.max(REACH, HALF + 10 / at.one)) * at.one / NEAR_PX)) : 0, NEAR_MS, 0.01);
    if (draw(now)) moving = true;
    if (!moving || document.hidden) last = 0;
    else if (late >= LATE) timer = setTimeout(() => { timer = 0; paint(); }, STEP_MS);
    // The arm's swing is short, and drawn at every frame the screen has.
    else if (fps > 30 || swinging) paint();
    else shared = everyOther(inTurn);
  }
  const inTurn = (now) => { shared = false; step(now); };
  const paint = () => { if (!raf && !timer && !shared && !stopped) raf = requestAnimationFrame(step); };

  // Draws the record as it is now, and says whether its opening or its colours are still on their way.
  function draw(now) {
    if (gl.isContextLost()) return false;
    const opening = reduced.matches ? 1 : Math.min(1, (now - opened) / OPEN_MS);
    const { colours, done } = blend(now);
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE2);
    if (glass.side !== pixels) {
      glass.side = pixels;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, pixels, pixels, 0, gl.RG, gl.UNSIGNED_BYTE, null);
    }
    const css = pixels / size, set = `${pixels} ${size} ${wear}`;
    if (glass.set !== set) {
      glass.set = set;
      glass.reach = [0.7 + 0.7 * wear, 4.2, 11].flatMap((px) => [px * css * 0.62 / pixels, Math.max(0, Math.floor(Math.log2(px * css) + 0.3))]);
      gl.activeTexture(gl.TEXTURE3);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, 1, size * 2, 0, gl.RED, gl.FLOAT, lineBegins(size * 2, css * wear));
      gl.activeTexture(gl.TEXTURE2);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, glass.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, glass.picture, 0);
    gl.viewport(0, 0, pixels, pixels);
    const share = (list) => list.map((value) => value / 255);
    gl.uniform1f(places.pitch, pitch);
    gl.uniform1f(places.side, pixels);
    gl.uniform1f(places.turn, angle);
    gl.uniform1f(places.dark, colour.dark ? 1 : 0);
    gl.uniform1f(places.depth, rings.to && colour.coverLight > 0 ? 0.95 : 0.72);
    gl.uniform1f(places.luck, LUCK);
    gl.uniform1f(places.open, 1 - (1 - opening) ** 2);
    gl.uniform1f(places.wear, wear);
    gl.uniform2f(places.tile, tile[0], tile[1]);
    gl.uniform1f(places.beam, 3 * RECORD.rim / (size * PLACE.radius));
    gl.uniform3f(places.near, near.x, near.y, near.p);
    gl.uniform2f(places.swing, Math.cos(swing), Math.sin(swing));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    pour(opening);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.useProgram(glass.program);
    gl.uniform1i(glass.places.picture, 2);
    gl.uniform1f(glass.places.side, pixels);
    gl.uniform1f(glass.places.css, css);
    gl.uniform1f(glass.places.dark, colour.dark ? 1 : 0);
    gl.uniform1i(glass.places.begins, 3);
    gl.uniform2fv(glass.places.reach, glass.reach);
    gl.uniform1f(glass.places.wear, wear);
    gl.uniform3fv(glass.places.ink, share(colour.ink));
    gl.uniform3fv(glass.places.rings, colours.flatMap(share));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return opening < 1 || !done;
  }

  // The pieces falling from the neck, over the record: first each clears the grooves round it, as the dog does, then its ink.
  function pour(opening) {
    const boxes = [], pieces = Map.groupBy(waterfall.pieces(), ({ column }) => column);
    // As thin as the tube's lines, but no speck on a large record, and in fewer, longer bits on a small one.
    const px = RECORD.rim / (size * PLACE.radius), thin = Math.max(1.7, Math.min(px, 4)), count = px > 3 ? 3 : 5;
    for (const { column, x, low } of ends) for (const { fallen, pace, strong, way, aside, from, long, bits } of pieces.get(column) ?? []) {
      // Drawn as long as the way it falls while it is seen, a quick piece glides and doesn't jump.
      const trail = pace * BAR[1] * TRAIL;
      // It leaves the neck as a piece of a line, and crumbles on its way down.
      const crumbled = Math.min(1, way * 1.7);
      const wide = BAR[0] * long * (1 - 0.45 * way) / count, middle = x + aside * BAR[0], y = low - from * 26 + fallen * BAR[1];
      bits.slice(0, count).forEach(([a, b, big], at) => {
        const across = middle + (at - (count - 1) / 2) * wide * (1 + crumbled * 0.6) + a * crumbled * 7, down = y + b * crumbled * 9;
        // None gets past the rim.
        const inside = Math.min(1, Math.max(0, (RECORD.rim - 6 - Math.hypot(across - RECORD.cx, down - RECORD.cy)) / 26));
        if (!inside) return;
        const half = (1.05 + 0.35 * big) * thin * (1 - 0.35 * way);
        boxes.push(across, down, Math.max(half * 1.1, wide * (1 - crumbled) / 2), half + trail, strong * inside * opening * (1 - crumbled * (at % 2) * 0.35) * Math.sqrt(half / (half + trail)));
      });
    }
    const falling = boxes.length / 5, dot = Math.min(GRAIN_PX, Math.max(1.9, size / 200)) * px;
    if (worn) for (const { behind, off, size: big, long, strong } of grains.list()) {
      const at = NEEDLE + behind * TAU, r = (PLAYED + off) * RECORD.rim, half = dot * big / 2;
      boxes.push(RECORD.cx + r * Math.cos(at), RECORD.cy + r * Math.sin(at), half * long, half, strong * worn);
    }
    if (!boxes.length) return;
    gl.useProgram(loose.program);
    gl.bindVertexArray(loose.shape);
    gl.bindBuffer(gl.ARRAY_BUFFER, loose.boxes);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(boxes), gl.DYNAMIC_DRAW);
    gl.uniform1f(loose.side, pixels);
    gl.enable(gl.BLEND);
    // The grooves give way to the pieces, and stay whole under the grains.
    for (const [clear, from, count] of [[3, gl.ZERO, falling], [0, gl.ONE, boxes.length / 5]]) {
      gl.uniform1f(loose.clear, clear);
      gl.blendFunc(from, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  function release() {
    if (stopped || canvas.clientWidth) return;
    size = full = 0;
    canvas.width = canvas.height = 1;
    glass.side = 0;
    for (const index of [0, 1, 2]) {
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
    swinging = !instant && !reduced.matches;
    if (swinging) spring = SWING * (0.92 + Math.random() * 0.16);
    else { swing = resting(); rate = 0; }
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
    // `pressed` when the listener has just asked for it, which it follows at once.
    needle(on, instant = false, pressed = false) {
      on = Boolean(on);
      if (on === down && !instant) { clearTimeout(lifting); lifting = 0; return; }
      if (!on && !instant && !pressed) { lifting ||= setTimeout(() => move(false, false), STAYS_MS); return; }
      move(on, instant);
    },
    open() { opened = performance.now(); if (!size) resize(); wake(); },
    // Drawn again first: a WebGL canvas keeps no picture once the frame that drew it has been shown.
    printOn(print) { if (size && !context.lost) { draw(performance.now()); print.drawImage(canvas, 0, 0, print.canvas.width, print.canvas.height); } },
    // How far the record has turned, so another drawing of it can take over in place.
    set wear(next) { wear = Math.min(1, Math.max(0, Number(next) || 0)); wake(); },
    get turned() { return angle; },
    // Drawn at once and at its new size, before the next frame shows it, or that frame would have it as it was left.
    set turned(next) { angle = next; resize(); if (size) draw(performance.now()); wake(); },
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
      forget(inTurn);
      clearTimeout(lifting);
      clearTimeout(settle);
      clearTimeout(kept);
      observer.disconnect();
      unlook();
      document.removeEventListener("visibilitychange", wake);
      reduced.removeEventListener("change", wake);
      context.stop();
      dots?.leave();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
