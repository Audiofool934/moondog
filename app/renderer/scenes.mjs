// The full window's other scenes, beside the record (engraving.mjs): engraved in the same one ink and the cover's colours,
// and moved by the same music.
//
//   Hills   Land under a moon. Each line is a moment: with Move with the music on, the nearest lines rise in slow
//           waves all along the land and keep that shape as they recede, so the last few minutes of the song lie
//           behind them. Without it the land is quiet, and rolls by while music plays.
//           The ring about the moon closes as the song goes.
//   Stars   The sky about its pole, photographed for as long as the song lasts: every trail starts where its star
//           was at the first note and grows to where it is now.
//   Signal  A radio mast on a hill, on the air. A ring leaves its tip for each moment of the music and carries it out:
//           thick where that moment's notes lay round the circle of fifths. The moon crosses the sky once in a song.
//   Sleeve  The playing album's own print (sleeves.mjs), over the whole window, and drifting. It is
//           inked line by line as the song goes.
//   Water   Still water with the moon in it, swaying a little. The moon goes over once in a song.
//
// Each is drawn as a picture first, and then shown on the record's old picture tube (picture-tube.mjs).
//
// What is near moves slowly, and as slowly for a fast song as for a slow one. What is far off answers the music sooner, the
// farthest soonest, so the eye has a calm place to rest: the last ridges in Hills, the back of the ground in Stars and
// Signal and the outer rings there, the far side of a sleeve and of the water. Only what belongs to a picture moves in it. It swells and sinks with the notes and never
// snaps to a beat (music-motion.mjs). Its waves stand all along it, each by chance (swells.mjs). No light comes and goes with the music; it shows only in shapes.
// The moon wears its phase of the day (moon.mjs). None draws while nothing moves, and with reduced motion each is a still picture that follows the song's place.
import { look, onLook } from "./halftone.mjs";
import { keepContext } from "./keep-context.mjs";
import { createSwells } from "./swells.mjs";
import { moonPhase } from "./moon.mjs";
import { motion } from "./music-motion.mjs";
import { FLAWS, GLOW, lineBegins, TUBE } from "./picture-tube.mjs";
import { wander } from "./wander.mjs";

export const SCENES = Object.freeze(["hills", "stars", "signal", "sleeve", "water"]);
const FPS = 30;
// The most pixels a scene draws; a larger window is drawn a little softer rather than at more cost.
const MOST = 3_600_000;
const FIFTHS = Array.from({ length: 12 }, (_, at) => at * 7 % 12);
// The most numbers a printed sleeve has.
const NUMBERS = 25;
const ROWS = 46;
const COLUMNS = 256;
// The far ridges, from the slowest to the quickest (music-motion.mjs).
const DEPTHS = [0, 1, 2];
const FAR = DEPTHS.length + 1;
// How far the land reaches either side of the middle, in the units its shape is made in.
const REACH = 1.75;
const ROW_MS = 3500;
// The mast sends a ring this often, and keeps the notes of this many, enough to cross a large window.
const RING_MS = 3500;
const RINGS = 256;
const HEARD = 13;
// A line still answers the music while it is this near, then keeps its shape.
const LIVE = 9;
const DRIFT_MS = 2400;
// Out of sight this long, a scene gives its bitmap back, which at a large window's size is many megabytes.
const KEPT_MS = 4000;
const OPEN_MS = 1100;
// How worn the tube's picture is, from 0, whole and sharp, to 1, as on the record.
const WEAR = 0.6;

const HEAD = `#version 300 es
precision highp float;
uniform vec2 size;      // the bitmap, in pixels
uniform float unit;     // pixels to a CSS pixel
uniform vec3 ink, rings[3];
uniform float dark, song, open, clock, phase, luck;
uniform highp sampler2D ridges;
float covered(float away, float half_) { return clamp(half_ - away + .5, 0., 1.); }
float hash(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
float hash(vec2 p) { vec3 q = fract(p.xyx * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
// Under a pixel a line keeps its width and gives up strength instead, so it never breaks.
float line(float away, float half_) { return covered(away, max(half_, .5)) * min(1., half_ * 2.); }
// The day's phase on the moon's face, as moon.mjs has it; its night side keeps a trace of earthlight.
float sunlit(vec2 v) {
  float turn = cos(phase * 6.28319), edge = turn * sqrt(max(0., 1. - v.y * v.y));
  return mix(.02, 1., smoothstep(0., 1., ((phase < .5 ? v.x : -v.x) - edge) / .12 + .5 - turn * .5));
}
// How high the music stands at x, from -1 to 1, in the distance: at a depth of 1 it answers soonest, at 0 slowly.
float afar(float x, float depth) {
  return texture(ridges, vec2(x * .5 + .5, (depth * 2. + .5) / 4.)).r;
}
vec3 tint(float at) { return at < .5 ? mix(rings[0], rings[1], at * 2.) : mix(rings[1], rings[2], at * 2. - 1.); }
`;
const FLAT = `#version 300 es
in vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }`;

// The sky the hills stand under: the moon, and lines that swell round it.
const SKY = `${HEAD}
out vec4 paint;
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  float radius = min(size.y * .15, size.x * .17);
  vec2 v = (p - vec2(size.x * .5, size.y * .27)) / radius;
  float d = length(v), pixel = 1. / radius;
  float pitch = 5. * unit;
  float away = abs(fract(p.y / pitch + .012 * sin(v.x * 1.7)) - .5) * pitch;
  float a = 0.;
  if (d < 1.) {
    // The seas are darker, yet never as dark as the night side, so the phase keeps its edge; on paper the light is what the ink leaves.
    float seas = noise(v * 2.3 + 9.) * .65 + noise(v * 5.7 + 2.) * .35;
    float light = clamp(.78 + dot(v, vec2(-.12, -.16)) + (seas - .5) * 1.2, .42, 1.) * sunlit(v);
    float tone = mix(1. - light, light, dark);
    a = line(away, pitch * mix(.05, .46, tone));
  } else {
    float glow = exp(-(d - 1.) * 1.2);
    float broken = smoothstep(.36, .62, noise(vec2(p.x / (90. * unit) + clock * .03, floor(p.y / pitch) * 3.7)));
    a = line(away, pitch * (.03 + .15 * glow) * broken) * smoothstep(1.02, 1.3, d) * (.25 + .75 * glow);
    a *= smoothstep(0., .25, open * 1.6 - (d - 1.) * .25);
  }
  a = max(a, line(abs(d - 1.) * radius, .55 * unit));
  a *= smoothstep(0., .3, open * 1.3);
  vec3 colour = d < 1. ? mix(rings[0], ink, .3) : tint(clamp((d - 1.) * .4, 0., 1.));
  // The song: a ring that closes round the moon from its top.
  float turn = fract(atan(v.x, -v.y) / 6.28319);
  float ring = line(abs(d - 1.2) * radius, .9 * unit) * step(turn, song) * step(.0005, song);
  colour = mix(colour, ink, ring);
  a = max(a * .85, ring * .9 * open);
  paint = vec4(colour * a, a);
}`;

// One line of the land. Its strip of vertices reaches either side of it, or, to hide what stands behind, down to the next
// line: whatever a nearer line stands above is covered on the way down to the window's foot, and little is drawn twice.
const LAND = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D land;
uniform vec2 size;
uniform float unit, age, hides, dark, open;
uniform int slot, next;
out float across, half_, far;
float raised(float x, int slot) {
  float at = clamp((x / ${REACH.toFixed(2)} * .5 + .5) * ${COLUMNS - 1}., 0., ${COLUMNS - 1}.001);
  int i = int(at);
  return mix(texelFetch(land, ivec2(i, slot), 0).r, texelFetch(land, ivec2(min(i + 1, ${COLUMNS - 1}), slot), 0).r, at - float(i));
}
// The far ridges move with the music, the farthest soonest; toward the near ones it slows and dies away.
float ridge(float x, float near) {
  float deep = clamp(1. - near / .62, 0., 1.);
  if (deep <= 0.) return 0.;
  float at = deep * 1.999;
  int depth = int(at);
  float high = mix(raised(x, ${ROWS} + depth), raised(x, ${ROWS + 1} + depth), fract(at));
  return high * smoothstep(0., .45, deep);
}
vec2 place(float x, float near, int slot) {
  float wide = (x - .5) * mix(3.4, 1.15, near);
  float foot = size.y * (.5 + .6 * near * near);
  return vec2(x * size.x, foot - raised(wide, slot) * size.y * .3 * pow(near, 1.05) * smoothstep(0., 1., open * 1.5 - (1. - near) * .5) - ridge(wide / 1.7, near) * size.y * .2 * open);
}
void main() {
  float near = clamp(1. - age / ${ROWS}., 0., 1.);
  float x = float(gl_VertexID / 2) / 255.;
  float side = float(gl_VertexID % 2) * 2. - 1.;
  vec2 here = place(x, near, slot);
  vec2 along = normalize(place(x + .004, near, slot) - place(x - .004, near, slot));
  far = 1. - near;
  // Slopes that face the moon, over the middle, are lit; the ink lies thick on the others, or on paper the other way round.
  float light = clamp(.5 + along.y * sign(x - .5) * smoothstep(0., .12, abs(x - .5)) * -.9, 0., 1.);
  half_ = unit * mix(.35, 1.5, near) * (.35 + 1.15 * mix(1. - light, light, dark));
  across = side * (half_ + 1.);
  vec2 out_ = here + vec2(-along.y, along.x) * across;
  if (hides > .5) out_ = vec2(here.x, side < 0. ? here.y : next < 0 ? size.y + 2. : max(here.y, place(x, near + 1. / ${ROWS}., next).y));
  gl_Position = vec4(out_.x / size.x * 2. - 1., 1. - out_.y / size.y * 2., 0., 1.);
}`;
const LINE = `${HEAD}
uniform float hides;
in float across, half_, far;
out vec4 paint;
void main() {
  if (hides > .5) { paint = vec4(0., 0., 0., 1.); return; }
  float a = line(abs(across), half_) * mix(.95, .4, far * far) * smoothstep(1., .93, far) * open;
  paint = vec4(tint(1. - far) * a, a);
}`;

// The hill a sky is seen from, in lines that follow its back.
const HILL = `
// With the music the whole ground sways like slow water, its back the most and what is near you the least.
void stand(vec2 p, float hill, float moves, inout vec3 colour, inout float a) {
  float below = max(0., p.y - hill) / size.y;
  float down = p.y - hill + size.y * moves * mix(1., .3, smoothstep(0., .15, below)) * texture(ridges, vec2(p.x / size.x + below * .5, .875)).r;
  if (down < -1.) return;
  float gap = 5.5 * unit, k = max(down, 0.) / gap;
  float grass = noise(vec2((p.x - size.x * .5) / size.y * 26., floor(k + .5) * 2.3));
  float swell = mix(.1, .32, grass) * mix(1., .6, smoothstep(0., 12., k));
  float ground = max(line(abs(fract(k + .5) - .5) * gap, gap * swell), line(abs(down), .8 * unit)) * .85 * open;
  float over = clamp(down + 1., 0., 1.);
  colour = mix(colour, tint(.9), over);
  a = mix(a, ground, over);
}`;

const NIGHT = `${HEAD}${HILL}
out vec4 paint;
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec2 v = p - vec2(size.x * .5, size.y * .43);
  float r = length(v), pitch = 6.5 * unit;
  float ring = floor(r / pitch), middle = (ring + .5) * pitch;
  float away = abs(r - middle);
  float around = atan(v.x, -v.y) / 6.28319 + .5;
  // Each ring holds a few stars, more of them further out, each with room for its trail.
  float room = 1. + floor(hash(ring + 3. + luck) * 2. + min(2., middle / (size.y * .28)));
  float spin = fract(around - clock / 420. + hash(ring * 1.7 + luck)) * room;
  float star = floor(spin), at = fract(spin);
  float seed = ring * 7.31 + star * 3.17 + luck;
  float bright = pow(hash(seed), 2.6);
  // The exposure: the same angle for every star, a third of a turn for a whole song, as far as its room allows.
  float trail = min(.94, (.006 + .33 * song) * room * mix(.8, 1., hash(seed + 1.)));
  float since = (trail - at) / max(trail, 1e-4);      // 0 where the star is now, 1 where the song began
  float end = min(at, trail - at) / room * 6.28319 * middle;
  float half_ = pitch * mix(.07, .36, bright) * mix(1., .55, smoothstep(0., 1., since));
  half_ *= 1. + .22 * sin(at / room * 38. + hash(ring + luck) * 6.3);
  float shown = step(at, trail) * clamp(end / max(half_, .5) + .5, 0., 1.) * step(1., ring);
  float a = line(away, min(half_, pitch * .42)) * shown * mix(.45, 1., bright);
  // The star itself, at the head of its trail.
  float head = (trail - at) / room * 6.28319 * middle;
  float point = covered(length(vec2(head - 1.2 * unit, away)), (.55 + 1.35 * bright) * unit) * step(1., ring);
  a *= smoothstep(0., .3, open * 1.5 - r / size.y);
  point *= smoothstep(0., .3, open * 1.5 - r / size.y);
  vec3 colour = mix(tint(clamp(1.15 - r / size.y * 1.3, 0., 1.)), ink, max(point, .25 * bright));
  a = max(a * .9, point);

  float x = p.x / size.y - size.x / size.y * .5;
  stand(p, size.y * (.87 - .075 * exp(-pow((x + .34) / .42, 2.)) - .035 * exp(-pow((x - .55) / .3, 2.)) + .008 * noise(vec2(x * 9., 2.))), .058, colour, a);
  paint = vec4(colour * a, a);
}`;

// A radio mast on its hill. What it sends spreads from its tip in rings, a ring for each moment.
const AIR = `${HEAD}${HILL}
precision highp sampler2D;
uniform sampler2D sent;   // a row for each ring: the twelve notes in fifths, and how far it left with the music
uniform float place;
uniform int born;
out vec4 paint;
float heard(int slot, float around) {
  float hour = around * 12.;
  int note = int(hour) % 12;
  return mix(texelFetch(sent, ivec2(note, slot), 0).r, texelFetch(sent, ivec2((note + 1) % 12, slot), 0).r, smoothstep(0., 1., fract(hour)));
}
float moon(vec2 v, float radius) {
  float light = clamp(.76 + dot(v, vec2(-.12, -.16)) / radius + (noise(v / radius * 2.4 + 9.) - .5) * 1.05, .42, 1.) * sunlit(v / radius);
  float gap = 3.4 * unit;
  return max(line(abs(fract(v.y / gap) - .5) * gap, gap * mix(.05, .46, mix(1. - light, light, dark))), line(abs(length(v) - radius), .55 * unit));
}
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  float x = (p.x - size.x * .5) / size.y;
  float hill = size.y * (.86 - .05 * exp(-pow(x / .5, 2.)) + .008 * noise(vec2(x * 9., 5.)));
  vec2 tip = vec2(size.x * .5, size.y * .42);
  vec2 v = p - tip;
  float r = length(v), pitch = 7.5 * unit;
  // Far out, the rings lean where the music's notes stand; round the mast they stay round.
  float lean = smoothstep(.18, .75, r / size.y);
  r -= lean * size.y * .05 * afar(v.x / max(r, 1.) * .92, lean);

  // Ring n left the tip when row n was new; it has gone a pitch for each row since.
  float at = place - r / pitch;
  float row = floor(at + .5);
  float age = r / pitch;
  float away = abs(at - row) * pitch;
  float around = fract(atan(v.x, -v.y) / 6.28319);
  float quiet = noise(vec2(row * .43 + luck, 2.)) * .6 + noise(v / max(r, 1.) * 1.6 + vec2(row * .11, luck)) * .4;
  float half_ = pitch * mix(.09, .15, quiet * quiet);
  int back = born - int(row);
  if (back >= 0 && back < ${RINGS}) {
    int slot = (int(row) % ${RINGS} + ${RINGS}) % ${RINGS};
    half_ = mix(half_, pitch * (.06 + .32 * heard(slot, around)), texelFetch(sent, ivec2(12, slot), 0).r);
  }
  float reach = r / length(size) * 1.6;
  float a = line(away, min(half_, pitch * .42)) * mix(1., .3, smoothstep(.1, 1., reach)) * smoothstep(1.2, 2.2, age);
  a *= smoothstep(0., .25, open * 1.5 - reach);
  vec3 colour = tint(clamp(reach * 1.25, 0., 1.));

  // The moon rises as the song begins and sets as it ends. The rings pass behind it.
  float radius = min(size.y * .052, size.x * .07);
  float way = mix(-1., 1., song);
  vec2 over = p - vec2(size.x * (.5 + way * .4), size.y * (.16 + .62 * way * way));
  if (length(over) < radius + 5. * unit) { a = length(over) < radius + 1. ? moon(over, radius) * open : 0.; colour = mix(rings[0], ink, .4); }

  // The mast: two legs that meet at the tip, braced across, and a lamp.
  float tall = size.y * .81 + 2. * unit - tip.y, up = 1. - v.y / tall, wide = size.y * .03 * (1. - up);
  if (up < 1.02 && abs(v.x) < wide + 5. * unit && v.y > -5. * unit) {
    float bays = 11., bay = pow(1. - up, .8) * bays;
    float zig = abs(fract(bay * .5) * 2. - 1.) * 2. - 1.;
    float slope = max(1., 2. * wide / (tall / bays));
    float legs = line(abs(abs(v.x) - wide), 1. * unit);
    float braces = abs(v.x) < wide ? max(line(abs(v.x - zig * wide) / slope, .5 * unit), max(line(abs(v.x + zig * wide) / slope, .5 * unit), line(abs(fract(bay + .5) - .5) * tall / bays, .45 * unit))) : 0.;
    a = up > 0. && v.y > 0. ? max(legs, braces) * open : 0.;
    colour = ink;
  }
  float lamp = covered(r, 2.8 * unit);
  colour = mix(colour, ink, lamp);
  a = max(a, lamp * open);
  // The ground keeps still under the mast.
  stand(p, hill, .058 * smoothstep(.02, .3, abs(x)), colour, a);
  paint = vec4(colour * a, a);
}`;

// The print of the playing album (sleeves.mjs) over the whole window, cut finer, its picture drifting.
const SLEEVE = `${HEAD}
uniform int picture, upright;
uniform float n[${NUMBERS}];
out vec4 paint;
float past(float edge, float at) { return smoothstep(-.006, .006, at - edge); }
float moved(vec2 p) {
  float wide = n[2], tall = n[3] / 26.;
  return tall * sin(p.x * wide + n[0] + p.y * 3. + clock * .4) + tall * .4 * sin(p.x * wide * 2.1 + n[1] - clock * .23);
}
float ink_(vec2 p) {
  if (picture == 0) {
    vec2 v = (p - vec2(n[0], n[1])) / n[2];
    float d = length(v), lit = n[3] + song * 6.28319;
    float sky = .1 + .12 * smoothstep(.55, 1., p.y);
    return mix(.62 + .38 * dot(v, vec2(cos(lit), sin(lit))), sky, past(1., d));
  }
  if (picture == 1) {
    float t = mix(.9, .07, past(n[10], length(p - vec2(n[9], .22))));
    for (int at = 0; at < 3; at++) {
      float k = n[at * 3 + 2], slide = clock * .035 * float(at + 1);
      float ridge = .42 + float(at) * .19 + .09 * sin((p.x + slide) * k + n[at * 3]) + .035 * sin((p.x + slide) * k * 2.7 + n[at * 3 + 1]);
      t = mix(t, at == 0 ? .34 : at == 1 ? .62 : .95, past(ridge, p.y));
    }
    return t;
  }
  if (picture == 2) {
    float a = length(p - vec2(n[0], n[1])), b = length(p - vec2(n[2], n[3]));
    return .5 + .25 * (cos(a * n[4] - clock * 1.1) + cos(b * n[4] - clock * .9));
  }
  if (picture == 3) return .1 + .75 * smoothstep(-1., 1., sin(p.x * n[2] * .5 + n[1] + p.y * 5. + clock * .3));
  if (picture == 4) {
    float at = p.x * n[0], i = floor(at), wide = n[0];
    int stands = int(mod(i, wide));
    float top = n[1 + stands];
    // The gap between two towers is narrower than a line, and keeps their sides apart.
    return mix(.08, n[13 + stands], past(top, p.y) * smoothstep(0., .06, min(fract(at), 1. - fract(at))));
  }
  if (picture == 5) {
    vec2 v = p - vec2(n[0], n[1]);
    float d = length(v), r = n[3], around = atan(-v.y, v.x) / 3.14159;
    float beam = sin((around * n[2] + clock * .12) * 3.14159);
    float t = mix(.06, .55, smoothstep(-.12, .12, beam));
    t = mix(.9, t, past(r + .045, d));
    t = mix(.04, t, past(r, d));
    return mix(t, .8 - .25 * smoothstep(0., .4, p.y - n[1]), past(n[1], p.y));
  }
  if (picture == 6) {
    float spring = n[1] - .42, d = p.y < spring ? length(p - vec2(n[0], spring)) : abs(p.x - n[0]);
    float at = d / n[2] - clock * .16;
    float t = mix(.1, .85, smoothstep(-.12, .12, -sin(at * 3.14159)));
    return mix(t, .06, past(n[1], p.y));
  }
  vec2 cell = floor(p * n[0]), v = fract(p * n[0]) - .5;
  float far = length((cell + .5) / n[0] - vec2(n[1], n[2])), own = hash(cell + 7.);
  float r = (.45 - .3 * min(1., far)) * (1. + .08 * sin(clock * .8 + own * 6.3));
  return mix(.92, .08, smoothstep(-.03, .03, length(v) - min(r, .47)));
}
void main() {
  vec2 p = vec2(gl_FragCoord.x - size.x * .5, size.y * .5 - gl_FragCoord.y) / size.y + .5;
  float pitch = 11. * unit / size.y;
  float across = upright == 1 ? p.x : p.y, along = upright == 1 ? p.y : p.x;
  // The far side of the picture, its top or either edge of one cut upright, lifts with the music; the rest stays calm.
  float edge = upright == 1 ? smoothstep(.2, .62, abs(across - .5) * size.y / size.x + .2 * abs(along - .5)) : smoothstep(.02, .55, .55 - across);
  across += .06 * edge * afar(clamp((along - .5) * (upright == 1 ? 1.9 : 1.9 * size.y / size.x), -1., 1.), edge);
  float level_ = across;
  // Lines that wander: the level this point lies on is found by going back and forth a few times.
  if (picture == 3) for (int i = 0; i < 4; i++) level_ = across - moved(vec2(along, level_));
  float at = level_ / pitch, middle = (floor(at) + .5) * pitch;
  float steep = max(length(vec2(dFdx(level_), dFdy(level_))) * size.y, .3);
  float t = clamp(ink_(upright == 1 ? vec2(middle, along) : vec2(along, middle)), 0., 1.);
  // The song: the sheet is inked from its top, or its left, as far as the song has come.
  float place = upright == 1 ? (middle - .5) * size.y / size.x + .5 : middle;
  float inked = song > 0. ? mix(.5, 1., smoothstep(-.02, .02, song - place)) : 1.;
  float gap = pitch * size.y / steep;
  float a = line(abs(fract(at) - .5) * gap, gap * (.05 + .4 * t)) * inked * .92;
  float reach = length(p - .5);
  a *= smoothstep(0., .25, open * 1.5 - reach);
  paint = vec4(tint(clamp(1.1 - reach * 1.2, 0., 1.)) * a, a);
}`;

// Water seen from its edge, in level lines that sway, and lean the moon's light aside.
const WATER = `${HEAD}
out vec4 paint;
void main() {
  vec2 p = vec2(gl_FragCoord.x - size.x * .5, size.y - gl_FragCoord.y) / size.y;
  // The far side is at the top, and smaller: where this point lies on the water.
  float near = p.y + .3;
  vec2 w = vec2(p.x, -1.4) / near;
  // Two swells cross, bent and broken by chance, so no wave is like the last.
  float bent = 4.2 * noise(w * vec2(.9, .7) + vec2(clock * .05, luck)), high_ = .35 + 1.3 * noise(w * vec2(.7, 1.3) + vec2(luck, clock * .07));
  float one = w.x * 5. + w.y * 4. + clock * .35 + bent, two = w.x * -8. + w.y * 6. + clock * .45 - bent * 1.4;
  float high = .02 * (noise(w * vec2(1.7, 1.1) + vec2(clock * .06, luck)) - .5) + (.012 * sin(one) + .009 * sin(two)) * high_;
  vec2 lean = vec2(.05 * cos(one), .09 * cos(two)) * high_;
  float pitch = 6. * unit / size.y;
  // The far side swells with the music; the near side only sways.
  float far = 1. - smoothstep(.0, .62, p.y);
  float level_ = p.y + high * .32 * near + .055 * far * afar(clamp(p.x * 1.8 * size.y / size.x, -1., 1.), far);
  float at = level_ / pitch, steep = max(length(vec2(dFdx(level_), dFdy(level_))) * size.y, .3), gap = pitch * size.y / steep;

  // The moon stands in the water, and below it lies its light, in pieces.
  vec2 over = vec2(p.x - mix(-.3, .3, song) * size.x / size.y, p.y - .36) + lean * vec2(.05, .075) * near;
  float radius = min(.135, size.x / size.y * .15), d = length(over) / radius;
  float row = floor(at);
  float path = exp(-pow(over.x / (radius * mix(.55, 1.5, smoothstep(.3, 1., p.y))), 2.)) * smoothstep(.9, 1.5, d) * step(0., over.y);
  if (path > .01) path *= smoothstep(.38, .62, noise(vec2(p.x * 11. + row * 5.3, row * .7 + clock * .15)) + lean.y * .3);
  float edge = .5 * fwidth(d), face = 0.;
  if (d < 1. + edge) {
    float seas = noise(over / radius * 2.3 + 9.) * .65 + noise(over / radius * 5.7 + 2.) * .35;
    face = clamp(.84 + (seas - .5) * .9, .45, 1.) * sunlit(over / radius);
  }
  float light = mix(.42, .27, dark) - .1 * p.y + .7 * lean.y + .15 * lean.x + .62 * path;
  light = clamp(mix(face, light, smoothstep(1. - edge, 1. + edge, d)), 0., 1.);
  float a = line(abs(fract(at) - .5) * gap, gap * mix(.04, .44, mix(1. - light, light, dark))) * .92;
  float reach = length(p - vec2(0., .4));
  a *= smoothstep(0., .25, open * 1.5 - reach);
  vec3 colour = mix(tint(clamp(reach * 1.15, 0., 1.)), ink, d < 1. ? .3 : .35 * path);
  paint = vec4(colour * a, a);
}`;

const SHADERS = { sky: [FLAT, SKY], land: [LAND, LINE], night: [FLAT, NIGHT], air: [FLAT, AIR], sleeve: [FLAT, SLEEVE], water: [FLAT, WATER], tube: [FLAT, TUBE], flaws: [FLAT, FLAWS], glow: [FLAT, GLOW] };
const PROGRAMS = { hills: ["sky", "land"], stars: ["night"], signal: ["air"], sleeve: ["sleeve"], water: ["water"] };

function program(gl, vertex, fragment) {
  const made = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(made, shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader));
  }
  gl.bindAttribLocation(made, 0, "at");
  gl.linkProgram(made);
  if (!gl.getProgramParameter(made, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(made));
  const places = {};
  for (let index = 0; index < gl.getProgramParameter(made, gl.ACTIVE_UNIFORMS); index += 1) {
    const { name } = gl.getActiveUniform(made, index);
    places[name.replace("[0]", "")] = gl.getUniformLocation(made, name);
  }
  return { made, places };
}

/** The land's own shape at `row`, `x` from its middle: low where the moon stands, higher to the sides, each line close to the last. */
export function quietLand(x, row) {
  const wave = (scale, along, phase) => Math.sin(x * scale + phase + Math.sin(row * along + phase * 2.1) * 1.3);
  const rough = 0.5 + 0.2 * wave(2.3, 0.05, 0.4) + 0.14 * wave(5.1, 0.083, 1.9) + 0.09 * wave(11.7, 0.13, 4.2) + 0.05 * wave(23.3, 0.21, 2.6);
  const valley = Math.min(1, Math.max(0, (Math.abs(x) - 0.04) / 0.7));
  return Math.max(0, rough) ** 1.4 * (0.24 + 1.05 * valley * valley * (3 - 2 * valley));
}

/**
 * Draws a scene over the whole of `canvas`, with the controls the record has where they mean something here: turn, along,
 * tint, open and stop; show(name) changes the scene. Returns null where WebGL 2 isn't there.
 * Where it goes away later, `lost` says so, and `onGone` is called if it stays away. `detail` under 1 cuts it finer, for a small picture.
 */
export function mountScenes(canvas, { scene = SCENES[0], sound = motion, answer = 1, wear = WEAR, detail = 1, onGone } = {}) {
  // With no WebGL, or none that can draw the scene, there is only the record.
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  if (!gl) return null;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  // The last rows are the far ridges', from the slowest to the quickest, and the ground's.
  const heights = new Float32Array((ROWS + FAR) * COLUMNS);
  const raisedBy = new Float32Array(ROWS * COLUMNS);
  const across = Array.from({ length: COLUMNS }, (_, at) => (at / (COLUMNS - 1) * 2 - 1) * REACH);
  let programs = null;
  let tube = null;
  let colour = null;
  // How far apart its lines stand, 1 as designed.
  let lines = 1;
  let raf = 0;
  let last = 0;
  let settle = 0;
  let kept = 0;
  let stopped = false;
  let turning = false;
  let speed = 0;
  // Everything drifts at a rate that wanders, from another start each time.
  const luck = Math.random() * 40;
  const early = Math.floor(Math.random() * 9000);
  const [drifts, rolls, sends] = [wander(0.5, 1.5, 11), wander(0.6, 1.4, 13), wander(0.6, 1.4, 12)];
  let clock = Math.random() * 400;
  let place = 0;      // rows gone by
  const swells = DEPTHS.map(() => createSwells()), land = createSwells({ count: 25, reach: REACH }), ground = createSwells({ count: 8, broad: 1.45 });
  let born = 0;       // the newest row's number
  let sentPlace = RINGS;
  let sentBorn = RINGS;
  const sent = new Float32Array(RINGS * HEARD);
  let along = 0;
  let drawnAlong = 0;
  let heard = null;
  let carries = 0;
  let opened = -Infinity;
  let print = null;
  let rings = { from: null, to: null, start: 0 };

  const slotOf = (row) => ((row % ROWS) + ROWS) % ROWS;
  function lay(row) {
    const slot = slotOf(row) * COLUMNS;
    for (let at = 0; at < COLUMNS; at += 1) { raisedBy[slot + at] = 0; heights[slot + at] = quietLand(across[at], row + early); }
  }
  // What stands far off, at each depth, from one side of the window to the other.
  function lift(seconds) {
    DEPTHS.forEach((depth) => {
      const slot = (ROWS + depth) * COLUMNS;
      if (!heard) return void heights.fill(0, slot, slot + COLUMNS);
      swells[depth].step(seconds, { loud: heard.loud[depth], notes: heard.depths[depth], sway: heard.sway });
      for (let at = 0; at < COLUMNS; at += 1) heights[slot + at] = Math.min(1.1, swells[depth].height(across[at] / REACH) * 0.95) * answer;
    });
    // The ground only sways: what rises in one place sinks in another.
    const slot = (ROWS + DEPTHS.length) * COLUMNS;
    if (!heard) return void heights.fill(0, slot, slot + COLUMNS);
    ground.step(seconds, { loud: heard.loud[1], notes: heard.depths[1], sway: heard.sway });
    let sum = 0;
    for (let at = 0; at < COLUMNS; at += 1) sum += heights[slot + at] = ground.height(across[at] / REACH) * answer;
    for (let at = 0; at < COLUMNS; at += 1) heights[slot + at] -= sum / COLUMNS;
  }
  // The rows still near rise and fall with the music; the further back, the less they change.
  function raise(lapse) {
    if (!heard) return;
    // What is near takes its time: its waves breathe four times as slowly, and hear only how the music lies as a whole.
    land.step(lapse / 1000, { loud: heard.level, notes: heard.chroma, sway: heard.sway / 4 });
    const shape = across.map((x) => land.height(x) * 0.72 * answer);
    for (let back = 0; back < LIVE; back += 1) {
      const row = born - back, slot = slotOf(row) * COLUMNS;
      const pull = (1 - Math.exp(-lapse / 600)) * (1 - (place - row + 1) / LIVE);
      if (pull <= 0) continue;
      for (let at = 0; at < COLUMNS; at += 1) {
        raisedBy[slot + at] += (shape[at] - raisedBy[slot + at]) * pull;
        heights[slot + at] = quietLand(across[at], row + early) * (1 - 0.4 * Math.min(1, raisedBy[slot + at] * 3)) + raisedBy[slot + at];
      }
    }
  }

  // The ring leaving the tip takes the loudest of each note while it leaves, and is then what it was. The rings
  // sent before the music began keep their quiet width; the first few with it swell towards their own.
  function send() {
    const slot = sentBorn % RINGS * HEARD;
    if (heard) {
      for (let at = 0; at < 12; at += 1) sent[slot + at] = Math.max(sent[slot + at], heard.chroma[FIFTHS[at]] ** 2 * (0.35 + 0.65 * heard.level));
    }
    sent[slot + 12] = carries;
  }

  // Each scene's shaders are prepared the first time it is shown, not all of them at once, which holds a frame up.
  const ready = (each) => (programs[each] ??= program(gl, ...SHADERS[each]));
  function build() {
    programs = {};
    for (const each of [...PROGRAMS[scene], "tube", "flaws", "glow"]) ready(each);
    tube = { frame: gl.createFramebuffer(), picture: gl.createTexture(), flaws: gl.createTexture(), glow: gl.createTexture(), set: "" };
    [tube.picture, gl.createTexture(), tube.flaws, tube.glow].forEach((texture, index) => {
      gl.activeTexture(gl.TEXTURE2 + index);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, index ? gl.LINEAR : gl.LINEAR_MIPMAP_NEAREST], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.NEAREST);
    // What stands in the distance, for the scenes drawn in one pass: read smoothly, on a unit of its own.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.BLEND);
  }

  function held(colours) {
    const strength = colours ? (rings.whole ? 1 : Math.min(1, colour.coverLight)) : 0;
    return Array.from({ length: 3 }, (_, index) => colour.ink.map((value, channel) => (colours ? value + (colours[index][channel] - value) * strength : value)));
  }
  function blend(now) {
    const k = reduced.matches ? 1 : Math.min(1, (now - rings.start) / DRIFT_MS);
    const eased = k * k * (3 - 2 * k), to = held(rings.to);
    return { colours: rings.from ? to.map((each, index) => each.map((value, channel) => rings.from[index][channel] + (value - rings.from[index][channel]) * eased)) : to, done: k >= 1 || !rings.from };
  }

  // The picture as the tube shows it: its size, and the beam's lines, are made anew when the window's change.
  function fit() {
    const set = `${canvas.width} ${canvas.height} ${canvas.clientHeight} ${wear}`;
    if (tube.set === set) return;
    tube.set = set;
    const css = canvas.width / canvas.clientWidth, rows = canvas.clientHeight * 2;
    tube.reach = [0.4 + 0.7 * wear, 4.2, 11].flatMap((px) => [px * css * 0.62, Math.max(0, Math.floor(Math.log2(px * css) + 0.3))]);
    gl.activeTexture(gl.TEXTURE2);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, canvas.width, canvas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.activeTexture(gl.TEXTURE3);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, 1, rows, 0, gl.RED, gl.FLOAT, lineBegins(rows, css * wear));
    gl.activeTexture(gl.TEXTURE5);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, Math.ceil(canvas.width / 4), Math.ceil(canvas.height / 4), 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.activeTexture(gl.TEXTURE4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, canvas.width, canvas.height, 0, gl.RG, gl.UNSIGNED_BYTE, null);
    gl.activeTexture(gl.TEXTURE0);
    const { made, places } = ready("flaws");
    gl.bindFramebuffer(gl.FRAMEBUFFER, tube.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tube.flaws, 0);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(made);
    for (const [name, value] of Object.entries({ css, wear, luck })) gl.uniform1f(places[name], value);
    over();
  }
  // One pass over the whole window that leaves nothing of what was there.
  function over() {
    gl.enableVertexAttribArray(0);
    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);
  }
  function throughTube() {
    gl.activeTexture(gl.TEXTURE2);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
    const glow = ready("glow");
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tube.glow, 0);
    gl.viewport(0, 0, Math.ceil(canvas.width / 4), Math.ceil(canvas.height / 4));
    gl.useProgram(glow.made);
    gl.uniform1i(glow.places.picture, 2);
    gl.uniform2f(glow.places.size, canvas.width, canvas.height);
    gl.uniform2fv(glow.places.reach, tube.reach.slice(2));
    over();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    const { made, places } = ready("tube");
    gl.useProgram(made);
    gl.uniform1i(places.picture, 2);
    gl.uniform1i(places.begins, 3);
    gl.uniform1i(places.flaws, 4);
    gl.uniform1i(places.glow, 5);
    gl.uniform2f(places.size, canvas.width, canvas.height);
    gl.uniform2fv(places.reach, tube.reach.slice(0, 2));
    gl.uniform1f(places.css, canvas.width / canvas.clientWidth);
    gl.uniform1f(places.dark, colour.dark ? 1 : 0);
    gl.uniform1f(places.wear, wear);
    gl.uniform1f(places.ruled, scene === "water" ? 1 : 0);
    over();
  }

  function draw(now) {
    if (gl.isContextLost() || !colour || !canvas.clientWidth) return false;
    fit();
    gl.bindFramebuffer(gl.FRAMEBUFFER, tube.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tube.picture, 0);
    const opening = reduced.matches ? 1 : Math.min(1, (now - opened) / OPEN_MS);
    const { colours, done } = blend(now);
    const share = (list) => list.map((value) => value / 255);
    const use = ({ made, places }) => {
      gl.useProgram(made);
      gl.uniform2f(places.size, canvas.width, canvas.height);
      gl.uniform1f(places.unit, canvas.width / canvas.clientWidth * detail * lines);
      gl.uniform3fv(places.ink, share(colour.ink));
      gl.uniform3fv(places.rings, colours.flatMap(share));
      gl.uniform1f(places.dark, colour.dark ? 1 : 0);
      gl.uniform1f(places.song, drawnAlong);
      gl.uniform1f(places.open, 1 - (1 - opening) ** 2);
      // A sleeve's picture is large and plain, and drifts slower still.
      gl.uniform1f(places.clock, scene === "sleeve" ? clock / 4 : clock);
      gl.uniform1f(places.phase, moonPhase());
      gl.uniform1f(places.luck, luck);
      gl.uniform1i(places.ridges, 1);
      return places;
    };
    if (scene !== "hills") {
      gl.activeTexture(gl.TEXTURE1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, COLUMNS, FAR, 0, gl.RED, gl.FLOAT, heights, ROWS * COLUMNS);
      gl.activeTexture(gl.TEXTURE0);
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enableVertexAttribArray(0);
    if (scene === "stars") {
      use(ready("night"));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else if (scene === "sleeve") {
      const places = use(ready("sleeve"));
      gl.uniform1i(places.picture, print?.picture ?? 0);
      gl.uniform1i(places.upright, print?.upright ? 1 : 0);
      gl.uniform1fv(places.n, Array.from({ length: NUMBERS }, (_, at) => print?.numbers[at] ?? 0));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else if (scene === "signal") {
      const places = use(ready("air"));
      gl.uniform1f(places.place, sentPlace);
      gl.uniform1i(places.born, sentBorn);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, HEARD, RINGS, 0, gl.RED, gl.FLOAT, sent);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else if (scene === "water") {
      use(ready("water"));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      use(ready("sky"));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disableVertexAttribArray(0);
      const places = use(ready("land"));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, COLUMNS, ROWS + FAR, 0, gl.RED, gl.FLOAT, heights);
      // Where lines stand well apart, every other one of the land's is left out, always the same ones.
      const every = lines > 1.5 ? 2 : 1;
      // From the back to the front, each line first clearing what it hides.
      for (let back = ROWS - 1; back >= 0; back -= 1) {
        const row = born - back;
        if (row % every) continue;
        gl.uniform1i(places.slot, slotOf(row));
        gl.uniform1i(places.next, back >= every ? slotOf(row + every) : -1);
        gl.uniform1f(places.age, place - row + 1);
        gl.uniform1f(places.hides, 1);
        gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 512);
        gl.uniform1f(places.hides, 0);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 512);
      }
    }
    throughTube();
    return opening < 1 || !done;
  }

  function step(now) {
    raf = 0;
    if (stopped || !canvas.clientWidth) { last = 0; return; }
    if (last && now - last < 1000 / FPS - 3) { paint(); return; }
    const lapse = last ? Math.min(200, now - last) : 16;
    last = now;
    let moving = false;
    const ease = (value, to, ms, enough = 0.002) => {
      const next = reduced.matches || Math.abs(to - value) < enough ? to : to + (value - to) * Math.exp(-lapse / ms);
      if (next !== to) moving = true;
      return next;
    };
    speed = reduced.matches ? 0 : ease(speed, turning ? 1 : 0, 700, 0.01);
    if (speed) {
      moving = true;
      clock += lapse / 1000 * speed * drifts(lapse / 1000);
      place += lapse / ROW_MS * speed * rolls(lapse / 1000);
      while (place >= born + 1) { born += 1; lay(born); }
      sentPlace += lapse / RING_MS * speed * sends(lapse / 1000);
      while (sentPlace >= sentBorn + 1) { sentBorn += 1; sent.fill(0, sentBorn % RINGS * HEARD, (sentBorn % RINGS + 1) * HEARD); }
      carries = ease(carries, heard ? 1 : 0, 1500);
      send();
    }
    drawnAlong = ease(drawnAlong, along, 260, 0.0004);
    lift(lapse / 1000);
    if (scene === "hills") raise(lapse);
    if (draw(now) || heard) moving = true;
    if (moving && !document.hidden) paint(); else last = 0;
  }
  const paint = () => { if (!raf && !stopped) raf = requestAnimationFrame(step); };
  const wake = () => { if (!document.hidden) paint(); };

  // The tube's pictures go with the bitmap.
  function release() {
    if (stopped || canvas.clientWidth) return;
    canvas.width = canvas.height = 1;
    if (context.lost) return;
    for (const unit of [gl.TEXTURE2, gl.TEXTURE4, gl.TEXTURE5]) {
      gl.activeTexture(unit);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    gl.activeTexture(gl.TEXTURE0);
    tube.set = "";
  }
  function resize() {
    clearTimeout(kept);
    if (stopped) return;
    if (!canvas.clientWidth) { kept = setTimeout(release, KEPT_MS); return; }
    const { clientWidth: width, clientHeight: height } = canvas;
    const scale = Math.min(devicePixelRatio || 1, Math.sqrt(MOST / (width * height)));
    const [wide, high] = [Math.round(width * scale), Math.round(height * scale)];
    const { ink, dark, coverLight } = look();
    colour = { ink, dark, coverLight };
    if (canvas.width !== wide || canvas.height !== high) { canvas.width = wide; canvas.height = high; }
    draw(performance.now());
    wake();
  }
  for (let back = 0; back < ROWS; back += 1) lay(born - back);
  try { build(); } catch { return null; }
  const observer = new ResizeObserver(() => { clearTimeout(settle); settle = setTimeout(resize, colour ? 140 : 0); });
  const unlook = onLook(resize);
  const unhear = sound.draw((values) => {
    const on = !values.quiet || values.level > 0;
    heard = on && !reduced.matches ? { level: values.level, chroma: values.chroma, depths: values.depths, loud: values.loud, sway: values.sway } : null;
    if (canvas.clientWidth) paint();
  });
  const context = keepContext(canvas, { restore() { build(); resize(); }, gone: onGone });
  observer.observe(canvas);
  document.addEventListener("visibilitychange", wake);
  reduced.addEventListener("change", wake);
  resize();

  return {
    turn(on) { turning = Boolean(on); wake(); },
    along(fraction, instant = false) {
      const next = Math.min(1, Math.max(0, Number(fraction) || 0));
      if (instant) drawnAlong = next;
      if (next === along) return;
      along = next;
      wake();
    },
    get lost() { return context.lost; },
    /** How far the distance moves with the music: 1 as designed, 0 not at all. */
    set answer(next) { answer = Math.min(1.5, Math.max(0, Number(next) || 0)); wake(); },
    /** How the picture is drawn (visuals.mjs): the `wear` of its tube, its `lines` apart, 1 as designed, and its `answer`. */
    cut(next) {
      answer = Math.min(1.5, Math.max(0, Number(next.answer) || 0));
      wear = Math.min(1, Math.max(0, Number(next.wear) || 0));
      lines = Math.min(2, Math.max(0.5, Number(next.lines) || 1));
      wake();
    },
    /** Ends the opening at once. */
    settled() { opened = -Infinity; },
    show(name) { if (SCENES.includes(name)) scene = name; wake(); },
    /** What the Sleeve scene shows: { picture, upright, numbers }, as an album's title chooses them. */
    sleeve(next) {
      if (JSON.stringify(next) === JSON.stringify(print)) return;
      print = next;
      if (scene === "sleeve") opened = performance.now();
      wake();
    },
    open() { opened = performance.now(); if (canvas.width === 1) resize(); wake(); },
    // Drawn again first: a WebGL canvas keeps no picture once the frame that drew it has been shown.
    // Cleared after, as this canvas still shows until the next scene is drawn, and the picture would stand there twice.
    printOn(print) {
      if (!colour || context.lost) return;
      draw(performance.now());
      print.drawImage(canvas, 0, 0, print.canvas.width, print.canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    // `whole` for a colour the listener chose for the scene itself, which the album colour's strength doesn't weaken.
    tint(colours, instant = false, { whole = false } = {}) {
      const next = colours?.length ? colours.slice(0, 3) : null;
      if (JSON.stringify(next) === JSON.stringify(rings.to) && whole === Boolean(rings.whole)) return;
      const now = performance.now();
      rings = { from: instant || !colour ? null : blend(now).colours, to: next, start: now, whole };
      wake();
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      clearTimeout(settle);
      clearTimeout(kept);
      observer.disconnect();
      unlook();
      unhear();
      document.removeEventListener("visibilitychange", wake);
      reduced.removeEventListener("change", wake);
      context.stop();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
