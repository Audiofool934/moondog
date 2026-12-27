// The window's record: the key visual (assets/brand/moondog-lunar-record) as a living print. Its lines are drawn by a
// shader at the screen's own resolution, so they stay fine at any size and turn as smoothly as the display. Where
// WebGL isn't there, the window draws the terminal's field of dots instead (record.mjs).
//
//   The moon   One groove, spiralling in from the rim, its turns far enough apart that no screen makes moiré of them. Only
//              the craters ride the record as it turns; the light on the vinyl stays where the lamp is.
//   The dog    The key visual's mosaic of bars, always whole and always still, with a slim crescent moon for an earcup.
//   The music  With Move with the music on, the cover's colours come up a little in a loud passage, over seconds. The
//              lines never move with it.
//   The arm    Long, slim and straight, its headshell set at an angle, with the key visual's own parts (tonearm.mjs).
//   The song   Where the needle is: one turn of the groove in ink, its head running round from the needle and in from
//              the rim as the song goes, its tail fading where the needle has been.
//
// Colour is a trace of the cover's, in the grooves alone; the dog and the arm stay in ink.
import { logoPlate } from "../../src/surfaces/brand/logo.mjs";
import { drawCrescent } from "./earcup.mjs";
import { look, onLook } from "./halftone.mjs";
import { keepContext } from "./keep-context.mjs";
import { motion } from "./music-motion.mjs";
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
const ARM_BOX = { x: 0.3, y: -1.1, side: 1.5 };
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
// A seek stops the music for a moment. The arm waits this long before it lifts, so then it stays down.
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

const VERTEX = `#version 300 es
in vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }`;

// The record is a print in one ink: the cover leaves a trace of its colours in the grooves, and the lamp a trace of light.
const TRACE = 0.18;
// With Move with the music on, a loud passage brings that trace up by this much at the most, over seconds, never on a beat.
const WARMTH = 0.24;
const WARM_MS = 2600;
const SHEEN = 0.1;

const FRAGMENT = `#version 300 es
precision highp float;
uniform float side, turn, pitch, dark, depth, open, trace, song;
uniform vec3 ink, rings[3];
uniform vec2 tile;    // a bar of the mosaic with its gaps, in the plate's units
uniform vec3 near;    // the pointer in unit coordinates, and how strongly the arm answers it
uniform vec3 swing;   // the arm's turn, as cosine and sine, and how large it is drawn
uniform sampler2D plate, arm;
out vec4 paint;
const vec2 PLACE = vec2(${PLACE.x}, ${PLACE.y});
const float RADIUS = ${PLACE.radius};
const float RIM = ${RECORD.rim.toFixed(3)};
const vec2 PIVOT = vec2(${PIVOT.map((n) => n.toFixed(5)).join(", ")});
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
    float round_ = fract((atan(p.y, p.x) - NEEDLE) / 6.28319);
    float count = (1. - r) / pitch - round_;
    float index = floor(count + .5);
    float away = abs(count - index) * pitch;
    float along = index + round_;
    // The lines thicken and thin a little with the light on the vinyl, which stays where it is as the record turns.
    float sea = noise(p * 2.6 + 7.) * .62 + noise(p * 6.1 + 3.) * .38;
    float grain = noise(vec2(along, 4.5));
    float fan = pow(abs(cos(atan(p.y, p.x) + .86 + (grain - .5) * .16)), 14.);
    float light = clamp(.5 + (sea - .5) * 1.2 + fan * ${SHEEN}, 0., 1.);
    float half_ = pitch * mix(.09, .25, mix(1. - light, light, dark));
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

  // The dog's bars, all of one weight.
  float dog = 0.;
  if (shape.r > .001) {
    vec2 plot = p * RIM + 512.;
    vec2 bar = (floor(plot / tile) + .5) * tile;
    float scale = RIM * pixel;
    vec2 off = abs(plot - bar);
    float mosaic = covered(off.x, tile.x * .4, scale) * covered(off.y, tile.y * .28, scale);
    dog = shape.r * mix(mosaic, 1., shape.b);
  }

  float lit = near.z * (.55 + .45 * exp(-dot(p - near.xy, p - near.xy) / .012));
  float held = needle.r * mix(.84, 1., lit);

  vec3 tint = r > .78 ? mix(rings[1], rings[0], smoothstep(.78, .98, r)) : mix(rings[2], rings[1], smoothstep(.52, .78, r));
  float a = grooves * depth;
  vec3 colour = mix(mix(ink, tint, trace), ink, played * .9) * a;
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
  let tile = [18.2, 8.3];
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
  // Heard: the music's own motion, while Move with the music is on.
  let heard = null;
  let warm = 0;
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
    // Fewer grooves than the logo's, and never so close that a screen's own pixels could make a pattern with them.
    const radius = full * PLACE.radius;
    pitch = Math.max(1.35 * RECORD.pitch / RECORD.rim, GROOVE_PX / (size * PLACE.radius));
    // Whole rows of pixels, so every bar is as sharp as the next; too fine for the screen, the bars are twice the size.
    const plate = radius / RECORD.rim;
    const coarse = plate * 8.3 < 4.6 ? 2 : 1;
    tile = [18.2 * coarse, Math.max(3, Math.round(8.3 * coarse * plate)) / plate];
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
  const resting = () => (down ? 0 : LIFTED);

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
    }
    const at = pointer && measure(pointer.x, pointer.y);
    if (at) { near.x = at.nx; near.y = at.ny; }
    near.p = ease(near.p, at ? Math.min(1, Math.max(0, 1 - (at.gap - Math.max(REACH, HALF + 10 / at.one)) * at.one / NEAR_PX)) : 0, NEAR_MS, 0.01);
    warm = ease(warm, heard ? heard.level : 0, WARM_MS);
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
    gl.uniform1f(places.trace, TRACE + WARMTH * warm);
    gl.uniform3fv(places.ink, share(colour.ink));
    gl.uniform3fv(places.rings, colours.flatMap(share));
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
    const on = !values.quiet || values.level > 0;
    heard = on && turning && !reduced.matches ? { level: values.level } : null;
    if (!size || !canvas.clientWidth || !(heard || warm)) return;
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
