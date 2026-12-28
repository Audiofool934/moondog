// The old picture tube the full window's scenes (scenes.mjs) are seen through, as the record is (engraving.mjs). A scene is
// drawn into a picture first, and the tube then shows that picture: it bulges a little, a beam draws it in fine lines
// that don't begin quite at the same place, light spreads round what is bright, and here and there a piece of a line
// never came through. All of that stands still, so nothing flickers and nothing rolls.

// How far aside each line of the beam begins, at two places to a pixel of the window: a slow drift and a finer one, by
// chance, the same for every tube in the window.
const CHANCES = Float32Array.from({ length: 1024 }, () => Math.random() - 0.5);
export function lineBegins(rows, scale) {
  const drift = (at, from) => {
    const whole = Math.floor(at), k = at - whole, [a, b] = [CHANCES[(whole + from) % 1024], CHANCES[(whole + from + 1) % 1024]];
    return a + (b - a) * k * k * (3 - 2 * k);
  };
  return Float32Array.from({ length: rows }, (_, at) => (drift((at + 0.5) / 52, 0) * 3.4 + drift((at + 0.5) / 10, 512) * 0.9) * scale);
}

/** What is wrong with the tube's picture: how much of it came through at each place, and the dust on it. */
export const FLAWS = `#version 300 es
precision highp float;
uniform float css, wear, luck;
out vec4 paint;
// For whole numbers. It doesn't come round again for thousands of them, or the dust would stand in an even grid.
float hash(vec2 p) { vec3 q = fract(p.xyx * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
// As noise(), but each row begins somewhere else, so its pieces never stand in columns.
float torn(vec2 p) {
  float i = floor(p.y), f = p.y - i;
  return mix(noise(vec2(p.x + hash(vec2(i, 5.)) * 61., i * 3.)), noise(vec2(p.x + hash(vec2(i + 1., 5.)) * 61., i * 3. + 3.)), f * f * (3. - 2. * f));
}
void main() {
  // What never came through: pieces of lines, longer than high.
  vec2 at = gl_FragCoord.xy / css + luck * 37.;
  float lost = torn(at / vec2(46., 4.5)) * .6 + torn(at / vec2(13., 3.7) + 90.) * .4;
  // Dust, a speck at a time.
  vec2 cell = floor(at / 13.), speck = (fract(at / 13.) - .5 - .3 * (vec2(hash(cell), hash(cell + 9.)) - .5)) * 13.;
  float dust = hash(cell + 3.) > mix(.995, .98, wear) ? clamp((.5 + .9 * hash(cell + 5.) - length(speck)) * css + .5, 0., 1.) * .55 : 0.;
  paint = vec4(smoothstep(-.05, .05, lost - mix(.0, .33, wear)), dust, 0., 1.);
}`;

/** The light that spreads round the picture, in a halo close by and a faint wash beyond. It is soft, so it is drawn at a quarter of the size. */
export const GLOW = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform vec2 size, reach[2];
out vec4 paint;
vec4 soft(vec2 p, vec2 reach) {
  vec2 a = reach.x * vec2(.92, .38), b = vec2(-a.y, a.x);
  return (textureLod(picture, (p + a) / size, reach.y) + textureLod(picture, (p - a) / size, reach.y) + textureLod(picture, (p + b) / size, reach.y) + textureLod(picture, (p - b) / size, reach.y)) * .25;
}
void main() {
  vec2 p = gl_FragCoord.xy * 4.;
  paint = soft(p, reach[0]) * .65 + soft(p, reach[1]) * .35;
}`;

/** The tube's shader, for a picture of any shape in the scene's own colours. */
export const TUBE = `#version 300 es
precision highp float;
uniform sampler2D picture;        // colour times strength, and strength
uniform highp sampler2D begins;   // how far aside each line of the beam begins, in pixels
uniform sampler2D flaws;          // what never came through, and dust; they stand still, so they are drawn once a size
uniform sampler2D glow;           // the light spread round what is drawn, from GLOW
uniform vec2 size, reach;         // reach: how far apart the picture is read, in pixels, and from which copy
uniform float css, dark, wear;
uniform float ruled;              // 1 where the picture is itself in level lines: the beam would make dark rings with them, so it only draws what is solid
out vec4 paint;
vec4 soft(vec2 p, vec2 reach) {
  vec2 a = reach.x * vec2(.92, .38), b = vec2(-a.y, a.x);
  return (textureLod(picture, (p + a) / size, reach.y) + textureLod(picture, (p - a) / size, reach.y) + textureLod(picture, (p + b) / size, reach.y) + textureLod(picture, (p - b) / size, reach.y)) * .25;
}
void main() {
  vec2 p = gl_FragCoord.xy, n = p / size * 2. - 1.;
  // The bulge draws the middle nearer, and never reads past the picture's own edge.
  vec2 q = (n * (1. + .05 * wear * (dot(n, n) - 2.)) * .5 + .5) * size;
  q.x += texture(begins, vec2(.5, q.y / size.y)).r;
  vec4 sharp = soft(q, reach), round = texture(glow, q / size);
  vec2 flaw = texture(flaws, q / size).rg;
  float full = smoothstep(.45, .85, round.a);          // a solid part of the picture, not lines
  float pitch = max(3., floor(3. * css + .5));
  float beam = 1. + mix(.22 * (1. - ruled), .42, full) * mix(.4, 1., wear) * cos((p.y + .5) / pitch * 6.28319);
  float a = min(1., sharp.a * mix(1., 1.4, wear) * flaw.r * min(beam, 1.3));
  a = min(1., a + round.a * mix(.3, .54, dark) * mix(.4, 1., wear) * (1. - a));
  vec3 colour = (sharp.rgb * 2. + round.rgb * 1.2) / max(sharp.a * 2. + round.a * 1.2, 1e-4);
  a = max(a, flaw.g * smoothstep(.0, .05, round.a));
  paint = vec4(colour * a, a);
}`;
