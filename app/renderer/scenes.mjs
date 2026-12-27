// The full window's other scenes, beside the record (engraving.mjs): engraved in the same one ink and the cover's colours,
// and moved by the same music.
//
//   Hills   Land under a moon. Each line is a moment: with Move with the music on, the nearest lines rise where the
//           music's notes lie, in fifths from left to right, and keep that shape as they recede, so the last half
//           minute of the song lies behind them. Without it the land is quiet, and rolls by while music plays.
//           The ring about the moon closes as the song goes.
//   Stars   The sky about its pole, photographed for as long as the song lasts: every trail starts where its star
//           was at the first note and grows to where it is now. Trails swell where the notes lie round the circle
//           of fifths, and an attack runs out through them.
//   Signal  A radio mast on a hill, on the air. A ring leaves its tip for each moment of the music and carries it out:
//           thick where that moment's notes lay round the circle of fifths. The moon crosses the sky once in a song.
//   Sleeve  The playing album's own print (sleeves.mjs), over the whole window and alive: each of its eight pictures
//           answers the notes in its own way. It is inked line by line as the song goes.
//   Water   Still water with the moon in it. Each attack is a drop, which falls where the loudest note lies, in fifths
//           from left to right, and its rings break the moon and cross the others. The moon goes over once in a song.
//
// The moon wears its phase of the day (moon.mjs). None draws while nothing moves, and with reduced motion each is a still picture that follows the song's place.
import { look, onLook } from "./halftone.mjs";
import { keepContext } from "./keep-context.mjs";
import { moonPhase } from "./moon.mjs";
import { motion } from "./music-motion.mjs";

export const SCENES = Object.freeze(["hills", "stars", "signal", "sleeve", "water"]);
const FPS = 30;
// The most pixels a scene draws; a larger window is drawn a little softer rather than at more cost.
const MOST = 3_600_000;
const FIFTHS = Array.from({ length: 12 }, (_, at) => at * 7 % 12);
// The most numbers a printed sleeve has.
const NUMBERS = 25;
const ROWS = 46;
const COLUMNS = 256;
// How far the land reaches either side of the middle, in the units its shape is made in.
const REACH = 1.75;
const ROW_MS = 700;
// The mast sends a ring this often, and keeps the notes of this many, enough to cross a large window.
const RING_MS = 460;
const RINGS = 256;
const HEARD = 14;
// The water keeps the rings of this many drops, each for as many seconds as DROP_LASTS, and none falls so soon after another
// that one still there must give way. With no sound to hear, one
// falls every few seconds while the music plays.
const DROPS = 12;
const DROP_LASTS = 4.5;
const DROP_EVERY = 2.7;
// A line still answers the music while it is this near, then keeps its shape.
const LIVE = 9;
const DRIFT_MS = 2400;
// Out of sight this long, a scene gives its bitmap back, which at a large window's size is many megabytes.
const KEPT_MS = 4000;
const OPEN_MS = 1100;

const HEAD = `#version 300 es
precision highp float;
uniform vec2 size;      // the bitmap, in pixels
uniform float unit;     // pixels to a CSS pixel
uniform vec3 ink, rings[3];
uniform float dark, song, open, level, pulse, clock, phase;
float covered(float away, float half_) { return clamp(half_ - away + .5, 0., 1.); }
float hash(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
float hash(vec2 p) { p = fract(p * vec2(127.1, 311.7)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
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
    float glow = exp(-(d - 1.) * mix(1.5, .8, level));
    float broken = smoothstep(.36, .62, noise(vec2(p.x / (90. * unit) + clock * .03, floor(p.y / pitch) * 3.7)));
    a = line(away, pitch * (.03 + .15 * glow + .1 * pulse * glow) * broken) * smoothstep(1.02, 1.3, d) * (.25 + .75 * glow);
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
uniform float unit, age, hides, pulse, dark, open;
uniform int slot, next;
out float across, half_, far;
float raised(float x, int slot) {
  float at = clamp((x / ${REACH.toFixed(2)} * .5 + .5) * ${COLUMNS - 1}., 0., ${COLUMNS - 1}.001);
  int i = int(at);
  return mix(texelFetch(land, ivec2(i, slot), 0).r, texelFetch(land, ivec2(min(i + 1, ${COLUMNS - 1}), slot), 0).r, at - float(i));
}
vec2 place(float x, float near, int slot) {
  float wide = (x - .5) * mix(3.4, 1.15, near);
  float foot = size.y * (.5 + .6 * near * near);
  return vec2(x * size.x, foot - raised(wide, slot) * size.y * .3 * pow(near, 1.05) * smoothstep(0., 1., open * 1.5 - (1. - near) * .5));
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
  float front = (far - (1. - pulse)) / .13;
  half_ = unit * mix(.35, 1.5, near) * (.35 + 1.15 * mix(1. - light, light, dark) + 1.1 * pulse * exp(-front * front));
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
void stand(vec2 p, float hill, inout vec3 colour, inout float a) {
  float down = p.y - hill;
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
uniform float notes[12];
uniform float hears;
out vec4 paint;
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec2 v = p - vec2(size.x * .5, size.y * .43);
  float r = length(v), pitch = 6.5 * unit;
  float ring = floor(r / pitch), middle = (ring + .5) * pitch;
  float away = abs(r - middle);
  float around = atan(v.x, -v.y) / 6.28319 + .5;
  // Each ring holds a few stars, more of them further out, each with room for its trail.
  float room = 1. + floor(hash(ring + 3.) * 2. + min(2., middle / (size.y * .28)));
  float spin = fract(around - clock / 420. + hash(ring * 1.7)) * room;
  float star = floor(spin), at = fract(spin);
  float seed = ring * 7.31 + star * 3.17;
  float bright = pow(hash(seed), 2.6);
  // The exposure: the same angle for every star, a third of a turn for a whole song, as far as its room allows.
  float trail = min(.94, (.006 + .33 * song) * room * mix(.8, 1., hash(seed + 1.)));
  float since = (trail - at) / max(trail, 1e-4);      // 0 where the star is now, 1 where the song began
  float end = min(at, trail - at) / room * 6.28319 * middle;
  float half_ = pitch * mix(.07, .36, bright) * mix(1., .55, smoothstep(0., 1., since));
  half_ *= 1. + .22 * sin(at / room * 38. - clock * 1.1 + ring * .35) * (1. - hears);
  if (hears > 0.) {
    float hour = fract(atan(v.x, -v.y) / 6.28319) * 12.;
    int note = int(hour) % 12;
    float petal = mix(notes[note], notes[(note + 1) % 12], smoothstep(0., 1., fract(hour)));
    float front = (r / size.y - (1. - pulse) * .75) / .06;
    half_ = mix(half_, half_ * (.7 + 1.3 * petal * (.35 + .65 * level)) + pitch * .12 * pulse * exp(-front * front), hears);
  }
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
  stand(p, size.y * (.87 - .075 * exp(-pow((x + .34) / .42, 2.)) - .035 * exp(-pow((x - .55) / .3, 2.)) + .008 * noise(vec2(x * 9., 2.))), colour, a);
  paint = vec4(colour * a, a);
}`;

// A radio mast on its hill. What it sends spreads from its tip in rings, a ring for each moment.
const AIR = `${HEAD}${HILL}
precision highp sampler2D;
uniform sampler2D sent;   // a row for each ring: the twelve notes in fifths, the attack, and how far it left with the music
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

  // Ring n left the tip when row n was new; it has gone a pitch for each row since.
  float at = place - r / pitch;
  float row = floor(at + .5);
  float age = r / pitch;
  float away = abs(at - row) * pitch;
  float around = fract(atan(v.x, -v.y) / 6.28319);
  float quiet = .5 + .5 * sin(row * .55 + noise(v / max(r, 1.) * 1.6 + vec2(row * .11, 7.)) * 5.);
  float half_ = pitch * mix(.05, .2, quiet * quiet);
  int back = born - int(row);
  if (back >= 0 && back < ${RINGS}) {
    int slot = (int(row) % ${RINGS} + ${RINGS}) % ${RINGS};
    half_ = mix(half_, pitch * (.045 + .3 * heard(slot, around) + .16 * texelFetch(sent, ivec2(12, slot), 0).r), texelFetch(sent, ivec2(13, slot), 0).r);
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

  // The mast: two legs that meet at the tip, braced across, and a lamp that lights with each attack.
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
  float lamp = covered(r, (2.2 + 2.6 * pulse) * unit);
  colour = mix(colour, ink, lamp);
  a = max(a, lamp * open);
  stand(p, hill, colour, a);
  paint = vec4(colour * a, a);
}`;

// The print of the playing album (sleeves.mjs) over the whole window, cut finer. What each picture is made of answers the
// notes: ridges and towers rise, rays and arches fill, dots grow, water runs higher.
const SLEEVE = `${HEAD}
uniform float notes[12];
uniform float hears;
uniform int picture, upright;
// An attack comes whole in one frame, so what it makes larger or darker grows with swell, which takes a few to rise.
uniform float swell;
uniform float n[${NUMBERS}];
out vec4 paint;
float note(float at) {
  at = fract(at) * 12.;
  int i = int(at) % 12;
  return hears * mix(notes[i], notes[(i + 1) % 12], smoothstep(0., 1., fract(at))) * (.4 + .6 * level);
}
float past(float edge, float at) { return smoothstep(-.006, .006, at - edge); }
float front(float d) { return hears * swell * exp(-pow((d - (1. - pulse) * 1.1) / .1, 2.)); }
float moved(vec2 p) {
  float wide = n[2], tall = n[3] * (1. + .7 * hears * level) / 26.;
  return tall * sin(p.x * wide + n[0] + p.y * 3. + clock * .4) + tall * .4 * sin(p.x * wide * 2.1 + n[1] - clock * .23);
}
float ink_(vec2 p) {
  if (picture == 0) {
    vec2 v = (p - vec2(n[0], n[1])) / n[2];
    float d = length(v), lit = n[3] + song * 6.28319;
    float sky = .1 + .12 * smoothstep(.55, 1., p.y) + .8 * note(atan(v.x, -v.y) / 6.28319) * exp(-max(0., d - 1.) * 1.1) + .4 * front(d * .4 - .3);
    return mix(.62 + .38 * dot(v, vec2(cos(lit), sin(lit))), sky, past(1., d));
  }
  if (picture == 1) {
    float t = mix(.9, .07, past(n[10] * (1. + .3 * hears * swell), length(p - vec2(n[9], .22))));
    for (int at = 0; at < 3; at++) {
      float k = n[at * 3 + 2], slide = clock * .035 * float(at + 1);
      float ridge = .42 + float(at) * .19 + .09 * sin((p.x + slide) * k + n[at * 3]) + .035 * sin((p.x + slide) * k * 2.7 + n[at * 3 + 1]) - .3 * note(p.x * .5 + float(at) * .31);
      t = mix(t, at == 0 ? .34 : at == 1 ? .62 : .95, past(ridge, p.y));
    }
    return t;
  }
  if (picture == 2) {
    float a = length(p - vec2(n[0], n[1])), b = length(p - vec2(n[2], n[3])), high = .25 * mix(1., .55 + .9 * level, hears);
    return .5 + high * (cos(a * n[4] - clock * 1.1) + cos(b * n[4] - clock * .9)) + .35 * (front(a) + front(b)) + .3 * (note(a) - .3 * hears);
  }
  if (picture == 3) return .1 + .75 * smoothstep(-1., 1., sin(p.x * n[2] * .5 + n[1] + p.y * 5. + clock * .3)) * mix(1., .6, hears) + .5 * note(p.y * .8 + p.x * .2);
  if (picture == 4) {
    float at = p.x * n[0], i = floor(at), wide = n[0];
    int stands = int(mod(i, wide));
    float top = mix(n[1 + stands], .84 - .06 * hash(i) - .72 * note((i + .5) / 12.) , hears);
    // The gap between two towers is narrower than a line, and keeps their sides apart.
    return mix(.08, n[13 + stands], past(top, p.y) * smoothstep(0., .06, min(fract(at), 1. - fract(at))));
  }
  if (picture == 5) {
    vec2 v = p - vec2(n[0], n[1]);
    float d = length(v), r = n[3] * (1. + .2 * hears * swell), around = atan(-v.y, v.x) / 3.14159;
    float beam = sin((around * n[2] + clock * .12) * 3.14159);
    float t = mix(.06, .55 + .4 * note(around * .5) + .3 * front(d) - .15 * hears, smoothstep(-.12, .12, beam));
    t = mix(.9, t, past(r + .045, d));
    t = mix(.04, t, past(r, d));
    return mix(t, .8 - .25 * smoothstep(0., .4, p.y - n[1]), past(n[1], p.y));
  }
  if (picture == 6) {
    float spring = n[1] - .42, d = p.y < spring ? length(p - vec2(n[0], spring)) : abs(p.x - n[0]);
    float at = d / n[2] - clock * .16, band = floor(at * .5);
    float t = mix(.1, .85 * (1. - .45 * hears) + .6 * note(band / 12.), smoothstep(-.12, .12, -sin(at * 3.14159)));
    return mix(t + .3 * front(d), .06, past(n[1], p.y));
  }
  vec2 cell = floor(p * n[0]), v = fract(p * n[0]) - .5;
  float far = length((cell + .5) / n[0] - vec2(n[1], n[2])), own = hash(cell + 7.);
  float r = (.45 - .3 * min(1., far)) * mix(1. + .08 * sin(clock * .8 + own * 6.3), .55 + .1 * swell, hears) + .5 * note(own);
  return mix(.92, .08, smoothstep(-.03, .03, length(v) - min(r, .47)));
}
void main() {
  vec2 p = vec2(gl_FragCoord.x - size.x * .5, size.y * .5 - gl_FragCoord.y) / size.y + .5;
  float pitch = 11. * unit / size.y;
  float across = upright == 1 ? p.x : p.y, along = upright == 1 ? p.y : p.x;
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

// Water seen from its edge, in level lines. A drop's rings lift them, and lean the moon's light aside.
const WATER = `${HEAD}
uniform int fallen;
uniform vec4 drops[${DROPS}];   // where each fell, how many seconds ago, and how hard
out vec4 paint;
void main() {
  vec2 p = vec2(gl_FragCoord.x - size.x * .5, size.y - gl_FragCoord.y) / size.y;
  // The far side is at the top, and smaller: where this point lies on the water.
  float near = p.y + .3;
  vec2 w = vec2(p.x, -1.4) / near;
  float high = .012 * sin(w.x * 5. + w.y * 4. + clock * .7) + .009 * sin(w.x * -8. + w.y * 6. + clock * .9);
  vec2 lean = vec2(.05 * cos(w.x * 5. + w.y * 4. + clock * .7), .09 * cos(w.x * -8. + w.y * 6. + clock * .9));
  float rings = 0., slope = 0.;
  for (int at = 0; at < fallen; at++) {
    vec4 drop = drops[at];
    vec2 v = w - drop.xy;
    float r = length(v), behind = drop.z * .3 - r;
    // The rings are a few waves wide, wider as they go, and weaker.
    float wide = .085 + .03 * drop.z;
    if (abs(behind - wide) > wide * 2.4) continue;
    float there = (behind - wide) / wide;
    float strong = drop.w * smoothstep(0., .05, r) * exp(-there * there) * smoothstep(0., .22, drop.z) * exp(-drop.z * .42) * (1. - smoothstep(${(DROP_LASTS - 1.5).toFixed(1)}, ${DROP_LASTS.toFixed(1)}, drop.z));
    float turn = behind * 52.;
    rings += .034 * strong * sin(turn);
    slope += strong * abs(v.y) / max(r, .02);
    lean += v / max(r, .02) * strong * cos(turn) * smoothstep(.34, .62, near);
  }
  // Where strong rings meet, together they lift the lines less than they would, or one line would fold over the next.
  slope *= .79 / near;
  high += rings / sqrt(1. + slope * slope * 3.6);
  float pitch = 6. * unit / size.y;
  float level_ = p.y + high * .32 * near;
  float at = level_ / pitch, steep = max(length(vec2(dFdx(level_), dFdy(level_))) * size.y, .3), gap = pitch * size.y / steep;

  // The moon stands in the water, and below it lies its light, in pieces.
  vec2 over = vec2(p.x - mix(-.3, .3, song) * size.x / size.y, p.y - .36) + lean * vec2(.05, .075) * near;
  float radius = min(.135, size.x / size.y * .15), d = length(over) / radius;
  float row = floor(at);
  float path = exp(-pow(over.x / (radius * mix(.55, 1.5, smoothstep(.3, 1., p.y))), 2.)) * smoothstep(.9, 1.5, d) * step(0., over.y);
  if (path > .01) path *= smoothstep(.38, .62, noise(vec2(p.x * 11. + row * 5.3, row * .7 + clock * .5)) + lean.y * .3);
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

const SHADERS = { sky: [FLAT, SKY], land: [LAND, LINE], night: [FLAT, NIGHT], air: [FLAT, AIR], sleeve: [FLAT, SLEEVE], water: [FLAT, WATER] };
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
/** What the music raises at `x`: a peak for each pitch class, in fifths from left to right with D in the middle, as high as it sounds. */
export function heardLand(x, { level, chroma }) {
  let height = 0;
  for (let at = 0; at < 12; at += 1) {
    const away = (x - (at - 6) * 0.13) / 0.066;
    if (Math.abs(away) < 3.2) height += chroma[(at * 7 + 8) % 12] ** 2 * Math.exp(-away * away);
  }
  return height * (0.25 + 0.75 * level) * 0.85;
}

/**
 * Draws a scene over the whole of `canvas`, with the controls the record has where they mean something here: turn, along,
 * tint, open and stop; show(name) changes the scene. Returns null where WebGL 2 isn't there.
 * Where it goes away later, `lost` says so, and `onGone` is called if it stays away.
 */
export function mountScenes(canvas, { scene = SCENES[0], sound = motion, onGone } = {}) {
  // With no WebGL, or none that can draw the scene, there is only the record.
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  if (!gl) return null;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const heights = new Float32Array(ROWS * COLUMNS);
  const raisedBy = new Float32Array(ROWS * COLUMNS);
  const across = Array.from({ length: COLUMNS }, (_, at) => (at / (COLUMNS - 1) * 2 - 1) * REACH);
  let programs = null;
  let colour = null;
  let raf = 0;
  let last = 0;
  let settle = 0;
  let kept = 0;
  let stopped = false;
  let turning = false;
  let speed = 0;
  let clock = 0;
  let place = 0;      // rows gone by
  let born = 0;       // the newest row's number
  let sentPlace = RINGS;
  let sentBorn = RINGS;
  const sent = new Float32Array(RINGS * HEARD);
  let along = 0;
  let drawnAlong = 0;
  let heard = null;
  let hears = 0;
  let rise = 0;
  let swell = 0;      // an attack, a few frames in coming
  let carries = 0;
  let opened = -Infinity;
  let print = null;
  // A few have fallen already, so the water is never blank, also with reduced motion.
  const drops = Array.from({ length: DROPS }, (_, at) => ({ x: [-0.42, 0.5, 0.06][at] ?? 0, y: [-1.35, -1.9, -1.6][at] ?? 0, at: at < 3 ? -[2.4, 1.5, 0.7][at] : -Infinity, hard: 0.8 }));
  let fell = 3;
  let before = 0;     // the pulse a frame ago
  let rings = { from: null, to: null, start: 0 };

  const slotOf = (row) => ((row % ROWS) + ROWS) % ROWS;
  function lay(row) {
    const slot = slotOf(row) * COLUMNS;
    for (let at = 0; at < COLUMNS; at += 1) { raisedBy[slot + at] = 0; heights[slot + at] = quietLand(across[at], row); }
  }
  // The rows still near rise and fall with the music; the further back, the less they change.
  function raise(lapse) {
    if (!heard && !hears) return;
    const shape = across.map((x) => (heard ? heardLand(x, heard) : 0));
    for (let back = 0; back < LIVE; back += 1) {
      const row = born - back, slot = slotOf(row) * COLUMNS;
      const pull = (1 - Math.exp(-lapse / 160)) * (1 - (place - row + 1) / LIVE);
      if (pull <= 0) continue;
      for (let at = 0; at < COLUMNS; at += 1) {
        raisedBy[slot + at] += (shape[at] - raisedBy[slot + at]) * pull;
        heights[slot + at] = quietLand(across[at], row) * (1 - 0.4 * Math.min(1, raisedBy[slot + at] * 3)) + raisedBy[slot + at];
      }
    }
  }

  // The ring leaving the tip takes the loudest of each note while it leaves, and is then what it was. The rings
  // sent before the music began keep their quiet width; the first few with it swell towards their own.
  function send() {
    const slot = sentBorn % RINGS * HEARD;
    if (heard) {
      for (let at = 0; at < 12; at += 1) sent[slot + at] = Math.max(sent[slot + at], heard.chroma[FIFTHS[at]] ** 2 * (0.35 + 0.65 * heard.level));
      sent[slot + 12] = Math.max(sent[slot + 12], heard.pulse);
    }
    sent[slot + 13] = carries;
  }

  // A drop for each attack, where the loudest note lies; with nothing to hear, one now and then.
  function rain() {
    const last = Math.max(...drops.map((drop) => drop.at)), pulse = heard?.pulse ?? 0;
    const falls = heard ? pulse > before + 0.2 && clock - last > 0.36 : clock - last > DROP_EVERY;
    before = pulse;
    if (!falls) return;
    // D is in the middle, as in the hills.
    const sounds = FIFTHS.map((_, at) => heard?.chroma[(at * 7 + 8) % 12] ?? 0);
    const loudest = heard ? sounds.indexOf(Math.max(...sounds)) : fell * 5 % 12;
    const aside = (fell * 0.618034) % 1;
    drops[fell % DROPS] = { x: (loudest - 6) * 0.15 + (aside - 0.5) * 0.4, y: -1.2 - 0.95 * ((aside * 7.3) % 1), at: clock, hard: heard ? 0.45 + 0.55 * heard.level : 0.7 };
    fell += 1;
  }

  // Each scene's shaders are prepared the first time it is shown, not all of them at once, which holds a frame up.
  const ready = (each) => (programs[each] ??= program(gl, ...SHADERS[each]));
  function build() {
    programs = {};
    for (const each of PROGRAMS[scene]) ready(each);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.NEAREST);
    gl.enable(gl.BLEND);
  }

  function held(colours) {
    const strength = colours ? Math.min(1, colour.coverLight) : 0;
    return Array.from({ length: 3 }, (_, index) => colour.ink.map((value, channel) => (colours ? value + (colours[index][channel] - value) * strength : value)));
  }
  function blend(now) {
    const k = reduced.matches ? 1 : Math.min(1, (now - rings.start) / DRIFT_MS);
    const eased = k * k * (3 - 2 * k), to = held(rings.to);
    return { colours: rings.from ? to.map((each, index) => each.map((value, channel) => rings.from[index][channel] + (value - rings.from[index][channel]) * eased)) : to, done: k >= 1 || !rings.from };
  }

  function draw(now) {
    if (gl.isContextLost() || !colour) return false;
    const opening = reduced.matches ? 1 : Math.min(1, (now - opened) / OPEN_MS);
    const { colours, done } = blend(now);
    const share = (list) => list.map((value) => value / 255);
    const use = ({ made, places }) => {
      gl.useProgram(made);
      gl.uniform2f(places.size, canvas.width, canvas.height);
      gl.uniform1f(places.unit, canvas.width / canvas.clientWidth);
      gl.uniform3fv(places.ink, share(colour.ink));
      gl.uniform3fv(places.rings, colours.flatMap(share));
      gl.uniform1f(places.dark, colour.dark ? 1 : 0);
      gl.uniform1f(places.song, drawnAlong);
      gl.uniform1f(places.open, 1 - (1 - opening) ** 2);
      gl.uniform1f(places.level, heard?.level ?? 0);
      gl.uniform1f(places.pulse, heard?.pulse ?? 0);
      gl.uniform1f(places.clock, clock);
      gl.uniform1f(places.phase, moonPhase());
      return places;
    };
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enableVertexAttribArray(0);
    if (scene === "stars") {
      const places = use(ready("night"));
      gl.uniform1f(places.hears, hears);
      gl.uniform1fv(places.notes, FIFTHS.map((note) => (heard ? heard.chroma[note] : 0) ** 2));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else if (scene === "sleeve") {
      const places = use(ready("sleeve"));
      gl.uniform1f(places.hears, hears);
      gl.uniform1fv(places.notes, FIFTHS.map((note) => (heard ? heard.chroma[note] : 0) ** 2));
      gl.uniform1f(places.swell, Math.min(1, swell * 1.7));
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
      const places = use(ready("water"));
      const falling = drops.filter(({ at }) => clock - at < DROP_LASTS);
      gl.uniform1i(places.fallen, falling.length);
      if (falling.length) gl.uniform4fv(places.drops, falling.flatMap(({ x, y, at, hard }) => [x, y, clock - at, hard]));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      use(ready("sky"));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disableVertexAttribArray(0);
      const places = use(ready("land"));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, COLUMNS, ROWS, 0, gl.RED, gl.FLOAT, heights);
      // From the back to the front, each line first clearing what it hides.
      for (let back = ROWS - 1; back >= 0; back -= 1) {
        const row = born - back;
        gl.uniform1i(places.slot, slotOf(row));
        gl.uniform1i(places.next, back ? slotOf(row + 1) : -1);
        gl.uniform1f(places.age, place - row + 1);
        gl.uniform1f(places.hides, 1);
        gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 512);
        gl.uniform1f(places.hides, 0);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 512);
      }
    }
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
      clock += lapse / 1000 * speed;
      place += lapse / ROW_MS * speed;
      while (place >= born + 1) { born += 1; lay(born); }
      sentPlace += lapse / RING_MS * speed;
      while (sentPlace >= sentBorn + 1) { sentBorn += 1; sent.fill(0, sentBorn % RINGS * HEARD, (sentBorn % RINGS + 1) * HEARD); }
      carries = ease(carries, heard ? 1 : 0, 1500);
      send();
    }
    hears = ease(hears, heard ? 1 : 0, 300);
    // Two steps after one another, so it starts gently too.
    rise = ease(rise, heard?.pulse ?? 0, 60);
    swell = ease(swell, rise, 60);
    drawnAlong = ease(drawnAlong, along, 260, 0.0004);
    if (scene === "hills") raise(lapse);
    if (scene === "water" && speed) rain();
    if (draw(now) || heard) moving = true;
    if (moving && !document.hidden) paint(); else last = 0;
  }
  const paint = () => { if (!raf && !stopped) raf = requestAnimationFrame(step); };
  const wake = () => { if (!document.hidden) paint(); };

  function release() { if (!stopped && !canvas.clientWidth) canvas.width = canvas.height = 1; }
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
    const on = !values.quiet || values.level > 0 || values.pulse > 0;
    heard = on && !reduced.matches ? { level: values.level, pulse: values.pulse, chroma: values.chroma } : null;
    if (canvas.clientWidth) paint();
  });
  const context = keepContext(canvas, { restore() { build(); resize(); }, gone: onGone });
  observer.observe(canvas);
  document.addEventListener("visibilitychange", wake);
  reduced.addEventListener("change", wake);
  resize();

  return {
    turn(on) { turning = Boolean(on); wake(); },
    along(fraction) {
      const next = Math.min(1, Math.max(0, Number(fraction) || 0));
      if (next === along) return;
      along = next;
      wake();
    },
    get lost() { return context.lost; },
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
    tint(colours, instant = false) {
      const next = colours?.length ? colours.slice(0, 3) : null;
      if (JSON.stringify(next) === JSON.stringify(rings.to)) return;
      const now = performance.now();
      rings = { from: instant || !colour ? null : blend(now).colours, to: next, start: now };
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
