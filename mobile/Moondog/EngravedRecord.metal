#include <metal_stdlib>
using namespace metal;

// The desktop's engraved record (app/renderer/engraving.mjs) on the phone: the same two shaders, line for line. First the
// record is drawn as a plain picture, red what is ink and green what is groove; then that picture is shown through the
// glass of an old picture tube. A change there belongs here too.

constant int CRATERS = 6;
constant int LOWS = 24;

struct Print {
  float4 shape;      // side in pixels, turn, pitch, 1 in the dark
  float4 look;       // depth, open, luck, wear
  float4 rows;       // the dog's rows (x, y) and a line of the beam, in the plate's units; the needle's angle
  float4 place;      // the disc's middle and radius as shares of the side; the rim in the plate's units
  float4 arm;        // its swing as cosine and sine; its pivot
  float4 armBox;     // the box its picture fills; the label's edge
  float4 neck;       // left, right, how far up it comes apart; the plate's middle
  float4 craters[CRATERS];
  float4 low[LOWS / 4];
};
struct Glass {
  float4 shape;      // side, pixels to a point, 1 in the dark, wear
  float4 place;
  float4 reach[3];   // how far apart the picture is read, sharp, for the halo and for the wash, and from which copy
  float4 ink;
  float4 rings[3];
};
struct Spread { float4 position [[position]]; };

vertex Spread record_whole(uint id [[vertex_id]]) {
  float2 at = float2(id == 1 ? 3 : -1, id == 2 ? 3 : -1);
  return { float4(at, 0, 1) };
}

constexpr sampler fine(filter::linear, mip_filter::linear, address::clamp_to_edge);

static float hash(float2 p) { float3 q = fract(p.xyx * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
static float hash(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
static float noise(float2 p) {
  float2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + float2(1, 0)), f.x), mix(hash(i + float2(0, 1)), hash(i + float2(1, 1)), f.x), f.y);
}
// The share of a pixel a line of this half width covers, at this distance from its middle.
static float covered(float away, float half_, float pixel) { return clamp((half_ - away) / pixel + .5, 0., 1.); }
static float ringed(float d, float angle, float r, float half_, float pixel, float dash, float gap) {
  float along = gap > 0. ? covered(abs(fract(angle * r / (dash + gap)) - .5) * (dash + gap), dash * .5, pixel) : 1.;
  return covered(abs(d - r), half_, pixel) * along;
}

fragment float4 record_print(Spread in [[stage_in]], constant Print &print [[buffer(0)]],
                             texture2d<float> plate [[texture(0)]], texture2d<float> arm [[texture(1)]]) {
  float side = print.shape.x, turn = print.shape.y, pitch = print.shape.z, dark = print.shape.w;
  float depth = print.look.x, open = print.look.y, luck = print.look.z, wear = print.look.w;
  float2 tile = print.rows.xy;
  float beam = print.rows.z, NEEDLE = print.rows.w, RADIUS = print.place.z, RIM = print.place.w, INNER = print.armBox.w;

  float pixel = 1. / (side * RADIUS);
  float2 at = in.position.xy / side;
  float2 p = (at - print.place.xy) / RADIUS;
  float r = length(p);
  float4 shape = plate.sample(fine, at);      // red the dog, green where the grooves stop, blue the earcup

  // The arm, turned back to where it was drawn.
  float2 pivot = print.arm.zw, q = p - pivot;
  q = float2(q.x * print.arm.x + q.y * print.arm.y, q.y * print.arm.x - q.x * print.arm.y) + pivot;
  float2 cell = (q - print.armBox.xy) / print.armBox.z;
  float2 needle = arm.sample(fine, cell).rg * float(all(cell > 0.) && all(cell < 1.));

  float grooves = 0.;
  if (r < 1.02 && shape.g < .999) {
    float c = cos(turn), s = sin(turn);
    float2 m = float2(p.x * c + p.y * s, p.y * c - p.x * s);   // the same place on the turning moon
    float line = .0033, clear = 1.;
    for (int i = 0; i < CRATERS; i++) {
      float3 crater = print.craters[i].xyz;
      float2 v = m - crater.xy;
      float d = length(v), size = crater.z, edge = size * 1.24;
      clear *= smoothstep(edge - pixel, edge + pixel, d);
      if (d < edge) {
        float angle = atan2(v.y, v.x) + 3.1416;
        float wide = size > .06 ? 1. : 0.;
        grooves = max(grooves, ringed(d, angle, size * .27, line * .5, pixel, size * 1.2, size * .5));
        grooves = max(grooves, ringed(d, angle, size * .46, line * .62, pixel, 1., 0.));
        grooves = max(grooves, ringed(d, angle, size * mix(1., .72, wide), line * .5, pixel, size * .5, size * .12));
        grooves = max(grooves, wide * ringed(d, angle, size, line * .42, pixel, size * .28, size * .1));
      }
    }
    // One groove winds in from the rim.
    float theta = atan2(p.y, p.x), round_ = fract((theta - NEEDLE) / 6.28319);
    float count = (1. - r) / pitch - round_;
    float index = floor(count + .5);
    float away = abs(count - index) * pitch;
    float along = index + round_;
    // The light on the vinyl stays where it is as the record turns.
    float sea = noise(p * 2.6 + luck) * .62 + noise(p * 6.1 + luck) * .38;
    float grain = noise(float2(along, 4.5));
    float fan = pow(abs(cos(theta + .86 + (grain - .5) * .16)), 14.);
    float light = clamp(.5 + (sea - .5) * 1.2 + fan * .1, 0., 1.);
    float half_ = pitch * mix(.09, .22, mix(1. - light, light, dark));
    // What is lost of the line lies on the record, and turns with it.
    float key = fract((theta - turn) / 6.28319) * 6.28319 * r;
    float lost = noise(float2(key * 17. + index * 7., index * 3.1)) * .6 + noise(float2(key * 60., index * 5.7)) * .4;
    half_ *= smoothstep(-.05, .05, lost - mix(.2, .41, wear));
    half_ *= smoothstep(.7, 1.15, along) * smoothstep(INNER, INNER + .11, r);
    float drawn = step(.7, along) * step(INNER, r);
    // Under a pixel a line keeps its width and gives up strength instead, so it never breaks.
    float thin = min(1., half_ * 2. / pixel);
    float groove = covered(away, max(half_, pixel * .5), pixel) * thin * drawn * clear;
    grooves = max(max(grooves, groove), covered(abs(r - 1.), .0026, pixel));
    // Dust, a speck at a time.
    float2 dust = m * 46., grit = floor(dust);
    if (hash(grit + 3.) > mix(.99, .962, wear)) grooves = max(grooves, covered(length(dust - grit - .5 - .3 * (float2(hash(grit), hash(grit + 9.)) - .5)) / 46., .002 + .0045 * hash(grit + 5.), pixel));
    // Opening, the record is cut from the rim inward.
    grooves *= smoothstep(0., .12, open * 1.4 - (1. - r) * 1.6);
    grooves *= (1. - shape.g) * (1. - needle.y);
  }

  // The dog stands still. Pieces of it never came through, as in a picture that has been copied often.
  float dog = 0.;
  if (shape.r > .001) {
    float2 plot = p * RIM + print.neck.w;
    float rows = tile.y * 2., lost = noise(plot / 15. + 83.) * .5 + noise(plot / 6. + 83.) * .5;
    float slit = covered(abs(fract(plot.y / rows) - .5) * rows, tile.y * .24, RIM * pixel) * smoothstep(-.04, .04, noise(float2(plot.x / 42., floor(plot.y / rows) * 3.7)) - mix(.72, .56, wear));
    float gone = smoothstep(-.02, .02, lost - mix(.83, .707, wear));
    dog = shape.r * (1. - gone) * (1. - slit * (1. - shape.b));
    // Toward its edge the neck comes apart line by line.
    float place = (plot.x - print.neck.x) / (print.neck.y - print.neck.x) * float(LOWS - 1);
    if (place > 0. && place < float(LOWS - 1)) {
      int i = int(place), j = i + 1;
      float up = mix(print.low[i / 4][i % 4], print.low[j / 4][j % 4], fract(place)) - plot.y, row = floor(plot.y / beam);
      if (up < print.neck.z) {
        float torn = noise(float2(plot.x / 21. + hash(row + luck) * 40., row * 7.3 + luck)) * .75 + noise(float2(plot.x / 5., row * 3.1)) * .25;
        dog *= smoothstep(-.05, .05, torn - mix(.95, .02, pow(clamp(up / print.neck.z, 0., 1.), .7)));
      }
    }
  }

  float over = max(dog * .93, needle.x * .84);
  return float4(over, grooves * depth * (1. - over), 0., 1.);
}

// What is loose at the neck and the needle, one rectangle each.
struct Piece { float4 box; float4 strong; };   // its middle and half its size, in the plate's units; how strong it is
struct Loose { float4 position [[position]]; float2 off; float3 bar; };

vertex Loose record_loose(uint corner_ [[vertex_id]], uint id [[instance_id]], constant Piece *pieces [[buffer(0)]],
                          constant Print &print [[buffer(1)]], constant float &clear [[buffer(2)]]) {
  float side = print.shape.x, scale = side * print.place.z / print.place.w;
  float4 box = pieces[id].box;
  float2 reach = (box.zw + clear) * scale;
  float2 corner = float2(corner_ % 2, corner_ / 2) * 2. - 1.;
  Loose out;
  out.off = corner * (reach + 1.);
  out.bar = float3(reach, pieces[id].strong.x);
  float2 at = (box.xy - print.neck.w) * scale + print.place.xy * side + out.off;
  out.position = float4(at.x / side * 2. - 1., 1. - at.y / side * 2., 0., 1.);
  return out;
}
fragment float4 record_piece(Loose in [[stage_in]]) {
  float2 inside = clamp(in.bar.xy - abs(in.off) + .5, 0., 1.);
  float a = inside.x * inside.y * in.bar.z;
  return float4(a * .93, 0., 0., a);
}

// The picture out of focus by its reach: four places round the middle, from a copy as coarse as they lie apart.
static float2 soft(texture2d<float> picture, float2 p, float2 reach) {
  float2 a = reach.x * float2(.92, .38), b = float2(-a.y, a.x);
  return (picture.sample(fine, p + a, level(reach.y)).rg + picture.sample(fine, p - a, level(reach.y)).rg
        + picture.sample(fine, p + b, level(reach.y)).rg + picture.sample(fine, p - b, level(reach.y)).rg) * .25;
}

fragment float4 record_glass(Spread in [[stage_in]], constant Glass &glass [[buffer(0)]],
                             texture2d<float> picture [[texture(0)]], texture2d<float> begins [[texture(1)]]) {
  float side = glass.shape.x, css = glass.shape.y, dark = glass.shape.z, wear = glass.shape.w;
  float2 p = in.position.xy, n = p / side * 2. - 1.;
  float2 q = (n * (1. + .075 * wear * (dot(n, n) - .62)) * .5 + .5) * side;
  // No two of the beam's lines begin quite at the same place.
  q.x += begins.sample(fine, float2(.5, q.y / side)).r;
  float2 at = q / side, wash = soft(picture, at, glass.reach[2].xy);
  if (wash.r + wash.g <= 0.) return float4(0);
  float2 sharp = soft(picture, at, glass.reach[0].xy), halo = soft(picture, at, glass.reach[1].xy);
  float pitch = max(3., floor(3. * css + .5));
  float beam = 1. + mix(.55, .2, sqrt(sharp.r)) * mix(.4, 1., wear) * cos((p.y + .5) / pitch * 6.28319);
  float solid = smoothstep(.2, .72, sharp.r) * min(beam, 1.35);
  solid = min(1., solid + (halo.r * mix(.26, .46, dark) + wash.r * mix(.14, .24, dark)) * mix(.55, 1., wear) * (1. - min(1., solid)));
  float lines = min(1., smoothstep(.1, .6, sharp.g) * mix(1., beam, .5) * .66 + halo.g * .3 * mix(.55, 1., wear)) * (1. - solid);
  float r = length((p / side - glass.place.xy) / glass.place.z);
  float3 tint = r > .78 ? mix(glass.rings[1].rgb, glass.rings[0].rgb, smoothstep(.78, .98, r)) : mix(glass.rings[2].rgb, glass.rings[1].rgb, smoothstep(.52, .78, r));
  return float4(mix(glass.ink.rgb, tint, .18) * lines + glass.ink.rgb * solid, lines + solid);
}
