// The music's motion, for whatever in the window moves with it. With Settings › Appearance › Move with
// the music on, the app hears the music playing (app/native/listen.swift) and sends about thirty
// messages a second; this turns them into values that change slowly, over many seconds:
//
//   level   0-1, how loud
//   pitch   0-1, where the music's pitch classes lean, C at 0 rising to B, read around the circle so B
//           and C sit side by side; focus 0-1 is how strongly they lean there
//   chroma  the twelve pitch classes
//   depths  the twelve pitch classes again, as high as each stands now, for three depths of a picture: the nearest is
//           slow and the farthest quick, though none of them snaps to a beat
//   loud    how loud it is at each of those depths, a little more as something is struck
//   sway    how often the distance has swayed: about a whole number of beats each time, never quite evenly
//   tempo   beats a minute, 0 until one is heard, for the pace of what falls or drifts
//
// The messages carry the beat and each attack, but no drawing gets them: a fast song must move the window as
// calmly as a slow one, and fine lines that flicker with a beat make people dizzy. The quickest depth lets an
// attack through only as a swell that takes about half a second.
//
// A drawing calls motion.draw(fn): fn(values, now) runs every frame while the music moves, and once
// more with everything at rest when it stops. Settings offers the choice only while something draws.

import { everyOther } from "./frames.mjs";
import { wander } from "./wander.mjs";

// How long a change in the sound takes to show: longer than a bar, so neither a beat nor a phrase does.
const EASE_MS = 7000;
// Once the sound has gone, everything comes to rest sooner, and the frames stop.
const REST_MS = 1800;
// What stands in the distance answers sooner than what is near, so the eye has a calm place to rest: how long each of
// three depths takes, the nearest first. Each is eased twice over, so a note swells and sinks and never snaps.
const DEPTHS_MS = [1500, 620, 210];
// The distance also sways, once in two, four or more beats: never oftener than this many times a second.
const FASTEST_SWAY = 0.75;
// A tempo is easily heard at half or twice what it is. Music mostly strikes about twice a beat, so of the tempo, its half
// and its double, the one that fits how often the music strikes is taken, and kept until another fits clearly better.
const STRIKES_MS = 5000, SLOWEST = 50, FASTEST = 190, KEPT = 0.2;
export function fitTempo(tempo, strikes, now = 0) {
  if (!(tempo > 0) || !(strikes > 0)) return tempo;
  const misfit = (to) => Math.abs(Math.log2(to / (strikes / 2))) - (now && Math.abs(Math.log2(to / now)) < 0.25 ? KEPT : 0);
  return [tempo, tempo / 2, tempo * 2].filter((to) => to === tempo || (to >= SLOWEST && to <= FASTEST)).reduce((best, to) => misfit(to) < misfit(best) ? to : best);
}

export function createMusicMotion(app = globalThis.window?.moondogApp, { again = everyOther } = {}) {
  const drawings = new Set();
  const target = { level: 0, tempo: 0, chroma: new Array(12).fill(0) };
  const values = { level: 0, pitch: 0, focus: 0, tempo: 0, chroma: new Array(12).fill(0), depths: DEPTHS_MS.map(() => new Float32Array(12)), loud: new Float32Array(DEPTHS_MS.length), sway: 0, quiet: true };
  const halfway = DEPTHS_MS.map(() => new Float32Array(13));
  const sways = wander(0.7, 1.3, 9);
  let struck = 0;
  // Attacks since the last step, how many a minute they make, and how much of STRIKES_MS has been heard.
  let strikes = 0, often = 0, heard = 0;
  let frame = 0;
  let last = 0;

  function hear(message) {
    if (message?.type !== "sound") return;
    if (message.quiet) {
      values.quiet = true;
      target.level = 0;
      target.chroma.fill(0);
      strikes = often = heard = 0;
    } else {
      values.quiet = false;
      target.level = clamp(message.level);
      if (message.tempo > 0) target.tempo = message.tempo;
      if (message.pulse > 0) strikes += 1;
      struck = Math.min(1, struck + clamp(message.pulse) * 0.7);
      if (Array.isArray(message.chroma) && message.chroma.length === 12) message.chroma.forEach((x, i) => { target.chroma[i] = clamp(x); });
    }
    wake();
  }

  function step(now) {
    const dt = last ? Math.min(100, now - last) : 16;
    last = now;
    const share = 1 - Math.exp(-dt / (values.quiet ? REST_MS : EASE_MS));
    values.level += (target.level - values.level) * share;
    const lately = 1 - Math.exp(-dt / STRIKES_MS);
    if (!values.quiet) {
      often += (strikes / dt * 60_000 - often) * lately;
      heard += (1 - heard) * lately;
      strikes = 0;
    }
    const tempo = heard > 0.5 ? fitTempo(target.tempo, often / heard, values.tempo) : target.tempo;
    values.tempo = values.tempo ? values.tempo + (tempo - values.tempo) * share : tempo;
    struck *= Math.exp(-dt / 380);
    DEPTHS_MS.forEach((ms, depth) => {
      const pull = 1 - Math.exp(-dt / ms);
      const loud = values.quiet ? 0 : (0.3 + 0.7 * target.level) * (0.6 + 0.4 * struck), half = halfway[depth];
      for (let i = 0; i < 12; i += 1) {
        half[i] += (target.chroma[i] * loud - half[i]) * pull;
        values.depths[depth][i] += (half[i] - values.depths[depth][i]) * pull;
      }
      half[12] += (loud - half[12]) * pull;
      values.loud[depth] += (half[12] - values.loud[depth]) * pull;
    });
    let pace = (values.tempo || 84) / 120;
    while (pace > FASTEST_SWAY) pace /= 2;
    values.sway += dt / 1000 * pace * sways(dt / 1000);
    let x = 0, y = 0, sum = 0;
    for (let i = 0; i < 12; i += 1) {
      values.chroma[i] += (target.chroma[i] - values.chroma[i]) * share;
      const angle = (i / 12) * Math.PI * 2;
      x += Math.cos(angle) * values.chroma[i];
      y += Math.sin(angle) * values.chroma[i];
      sum += values.chroma[i];
    }
    if (sum > 0.01) {
      values.pitch = wrap(Math.atan2(y, x) / (Math.PI * 2));
      values.focus = clamp(Math.hypot(x, y) / sum);
    } else values.focus = 0;
  }

  // Frames run only while something draws and the music moves; at rest each drawing hears once more.
  function wake() {
    if (frame || !drawings.size) return;
    last = 0;
    frame = requestAnimationFrame(tick);
  }
  function tick(now) {
    frame = 0;
    step(now);
    const resting = values.quiet && values.level < 0.002;
    if (resting) { values.level = 0; values.focus = 0; }
    for (const draw of drawings) draw(values, now);
    if (!resting) frame = again(tick);
  }

  app?.onSound?.(hear);
  return {
    values,
    hear,
    draw(fn) {
      drawings.add(fn);
      return () => drawings.delete(fn);
    },
    get drawn() { return drawings.size > 0; },
    /** Whether this Mac and this build can hear the music at all. */
    available: () => Promise.resolve(app?.hearsMusic?.() ?? false).catch(() => false),
  };
}

const clamp = (x) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
const wrap = (x) => x - Math.floor(x);

export const motion = createMusicMotion();

// ── The composer's lip ─────────────────────────────────────────────────────────────────────────
// The dotted lip under the composer (style.css, .field::after) moves with the music. While it moves
// a canvas draws it on the same screen: tiles of side T, two dots each at 45 degrees, the top row the
// cast's largest dot and each row below a tone smaller. The music lowers each column: a crest where
// the pitch classes lean (C toward the left, B toward the right), as deep as the music is loud. At rest the canvas is
// cleared and the lip is the stylesheet's again; with reduced motion it never moves.
const RADII = [0.283, 0.24, 0.21, 0.153]; // --ht-r4 to --ht-r1, as fractions of T
const DEEPEST = 8; // half-tile rows a column can lower beyond the lip's own four
const SPAN = [0.15, 0.85]; // where the pitch classes lie across the lip

export function lipLift(x, values) {
  const { level, pitch, focus } = values;
  const u = (x - SPAN[0]) / (SPAN[1] - SPAN[0]);
  const around = Math.abs(u - pitch) % 1;
  const d = Math.min(around, 1 - around);
  const crest = level * (0.35 + 0.65 * focus) * 6 * Math.exp(-((d / 0.12) ** 2));
  return Math.min(DEEPEST, crest + level);
}

// How big a dot is, as a fraction of T, at e rows below where its column's tones begin.
function radius(e) {
  if (e <= 0) return RADII[0];
  if (e >= 4) return 0;
  if (e >= 3) return RADII[3] * (4 - e);
  const i = Math.floor(e);
  return RADII[i] + (RADII[i + 1] - RADII[i]) * (e - i);
}

// The lip's ends taper as the stylesheet's fade does.
const taper = (x) => {
  const t = Math.min(1, Math.max(0, (Math.abs(x - 0.5) * 2 - 0.8) / 0.2));
  return 1 - t * t * (3 - 2 * t);
};

export function moveComposerLip(field, music = motion) {
  if (!field) return () => {};
  const canvas = document.createElement("canvas");
  canvas.className = "field-motion";
  canvas.setAttribute("aria-hidden", "true");
  field.append(canvas);
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let look = null;
  let lookAt = 0;
  const read = (now) => {
    if (look && now - lookAt < 500) return look;
    const style = getComputedStyle(field);
    look = { T: parseFloat(style.getPropertyValue("--ht-T")) || 3, h: parseFloat(style.getPropertyValue("--ht-h")) || 0.25,
      ink: style.getPropertyValue("--ink-rgb").trim().split(/[\s,]+/u).join(" "), alpha: parseFloat(style.getPropertyValue("--ht-cast-a")) || 0.28 };
    lookAt = now;
    return look;
  };
  return music.draw((values, now) => {
    const resting = still.matches || values.level === 0;
    field.classList.toggle("moving", !resting);
    if (resting) { canvas.width = 0; return; }
    const { T, h, ink, alpha } = read(now);
    const ratio = devicePixelRatio || 1;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const context = canvas.getContext("2d");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.fillStyle = `rgb(${ink} / ${alpha})`;
    context.beginPath();
    // Dot middles as the stylesheet places them: half a tile in, the second row half a tile across.
    // A lowered column spreads the lip's four tones over more rows, so it tapers further down.
    const rows = Math.min(4 + DEEPEST, Math.floor((height - h) / (T / 2)));
    const lifts = [];
    for (let row = 0; row < rows; row += 1) {
      const y = h + T / 2 + row * (T / 2);
      let column = 0;
      for (let x = h + T / 2 + (row % 2) * (T / 2); x < width; x += T, column += 1) {
        const along = x / width;
        const key = column * 2 + (row % 2);
        const lift = lifts[key] ??= lipLift(along, values);
        const r = radius((row * 4) / (4 + lift)) * T * taper(along);
        if (r < 0.15) continue;
        context.moveTo(x + r, y);
        context.arc(x, y, r, 0, Math.PI * 2);
      }
    }
    context.fill();
  });
}
