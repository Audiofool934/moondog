// The music's motion, for whatever in the window moves with it. With Settings › Appearance › Move with
// the music on, the app hears the music playing (app/native/listen.swift) and sends about thirty
// messages a second; this turns them into values that change smoothly from frame to frame:
//
//   level   0-1, how loud, rising quickly and falling slowly
//   pulse   0-1, an attack (a drum, a strummed chord), jumping up and fading over a fifth of a second
//   beat    0-1, where the music is between one beat and the next, held to the tempo and drawn toward
//           the attacks; tempo is beats per minute, 0 while it is unclear
//   pitch   0-1, where the music's pitch classes lean, C at 0 rising to B, read around the circle so B
//           and C sit side by side; focus 0-1 is how strongly they lean there
//   chroma  the twelve pitch classes, smoothed
//   bands   0-1 each, how strong the sound is from its lowest notes to its highest, rising at once and falling
//           as a meter's needle does; peaks holds each band's highest for a moment and then lets it down
//
// A drawing calls motion.draw(fn): fn(values, now) runs every frame while the music moves, and once
// more with everything at rest when it stops. Settings offers the choice only while something draws.

const LEVEL_UP = 40, LEVEL_DOWN = 260, PULSE_FADE = 190, CHROMA_EASE = 450, BEAT_PULL = 0.12;
/** How many bands the helper hears (native/listen.swift), about three to an octave. */
export const BANDS = 29;
const BAND_UP = 28, BAND_DOWN = 260, PEAK_HOLD = 500, PEAK_FALL = 0.6 / 1000;

// About thirty frames a second, as many as the messages: the frame after next on a common screen. Waiting it out leaves
// the frames between to rest, where asking for each and passing over half would wake the window for all of them.
const FRAME_WAIT_MS = 20;
const everyOther = (fn, now) => setTimeout(() => requestAnimationFrame(fn), Math.max(0, now + FRAME_WAIT_MS - performance.now()));

export function createMusicMotion(app = globalThis.window?.moondogApp, { again = everyOther } = {}) {
  const drawings = new Set();
  const target = { level: 0, chroma: new Array(12).fill(0), bands: new Array(BANDS).fill(0) };
  const held = new Array(BANDS).fill(0);
  const values = { level: 0, pulse: 0, beat: 0, tempo: 0, pitch: 0, focus: 0, chroma: new Array(12).fill(0),
    bands: new Array(BANDS).fill(0), peaks: new Array(BANDS).fill(0), quiet: true };
  let frame = 0;
  let last = 0;

  function hear(message) {
    if (message?.type !== "sound") return;
    if (message.quiet) {
      values.quiet = true;
      target.level = 0;
      target.chroma.fill(0);
      target.bands.fill(0);
    } else {
      values.quiet = false;
      target.level = clamp(message.level);
      if (message.pulse > 0) {
        values.pulse = Math.max(values.pulse, clamp(message.pulse));
        // An attack close to where the beat falls draws the beat toward it.
        if (values.tempo > 0) {
          const off = values.beat > 0.5 ? values.beat - 1 : values.beat;
          if (Math.abs(off) < 0.25) values.beat = wrap(values.beat - off * BEAT_PULL * 4 * message.pulse);
        } else values.beat = 0;
      }
      if (Number.isFinite(message.tempo) && message.tempo > 0) values.tempo = message.tempo;
      if (Array.isArray(message.chroma) && message.chroma.length === 12) message.chroma.forEach((x, i) => { target.chroma[i] = clamp(x); });
      if (Array.isArray(message.bands) && message.bands.length === BANDS) message.bands.forEach((x, i) => { target.bands[i] = clamp(x); });
    }
    wake();
  }

  function step(now) {
    const dt = last ? Math.min(100, now - last) : 16;
    last = now;
    values.level += (target.level - values.level) * (1 - Math.exp(-dt / (target.level > values.level ? LEVEL_UP : LEVEL_DOWN)));
    values.pulse *= Math.exp(-dt / PULSE_FADE);
    if (values.tempo > 0 && !values.quiet) values.beat = wrap(values.beat + (dt / 1000) * (values.tempo / 60));
    for (let i = 0; i < BANDS; i += 1) {
      const rising = target.bands[i] > values.bands[i];
      values.bands[i] += (target.bands[i] - values.bands[i]) * (1 - Math.exp(-dt / (rising ? BAND_UP : BAND_DOWN)));
      if (values.bands[i] >= values.peaks[i]) { values.peaks[i] = values.bands[i]; held[i] = PEAK_HOLD; }
      else if (held[i] > 0) held[i] -= dt;
      else values.peaks[i] = Math.max(values.bands[i], values.peaks[i] - dt * PEAK_FALL);
    }
    let x = 0, y = 0, sum = 0;
    for (let i = 0; i < 12; i += 1) {
      values.chroma[i] += (target.chroma[i] - values.chroma[i]) * (1 - Math.exp(-dt / CHROMA_EASE));
      const angle = (i / 12) * Math.PI * 2;
      x += Math.cos(angle) * values.chroma[i];
      y += Math.sin(angle) * values.chroma[i];
      sum += values.chroma[i];
    }
    if (sum > 0.01) {
      values.pitch = wrap(Math.atan2(y, x) / (Math.PI * 2));
      values.focus = clamp(Math.hypot(x, y) / sum);
    } else values.focus = 0;
    if (values.quiet) values.tempo = values.level < 0.01 ? 0 : values.tempo;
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
    const resting = values.quiet && values.level < 0.002 && values.pulse < 0.002 && values.peaks.every((peak) => peak < 0.002);
    if (resting) { values.level = 0; values.pulse = 0; values.focus = 0; values.bands.fill(0); values.peaks.fill(0); }
    for (const draw of drawings) draw(values, now);
    if (!resting) frame = again(tick, now);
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
// the pitch classes lean (C toward the left, B toward the right), a breath with the level, a ripple
// that passes once a beat and a ring that runs out from the crest at an attack. At rest the canvas is
// cleared and the lip is the stylesheet's again; with reduced motion it never moves.
const RADII = [0.283, 0.24, 0.21, 0.153]; // --ht-r4 to --ht-r1, as fractions of T
const DEEPEST = 8; // half-tile rows a column can lower beyond the lip's own four
const SPAN = [0.15, 0.85]; // where the pitch classes lie across the lip

export function lipLift(x, values) {
  const { level, pulse, beat, tempo, pitch, focus } = values;
  const u = (x - SPAN[0]) / (SPAN[1] - SPAN[0]);
  const around = Math.abs(u - pitch) % 1;
  const d = Math.min(around, 1 - around);
  const crest = level * (0.35 + 0.65 * focus) * 6 * Math.exp(-((d / 0.08) ** 2));
  const ripple = tempo > 0 ? level * 1.2 * (0.5 + 0.5 * Math.sin(2 * Math.PI * (6 * x - beat))) : 0;
  const ring = pulse * 3 * Math.exp(-(((d - (1 - pulse) * 0.6) / 0.08) ** 2));
  return Math.min(DEEPEST, crest + ripple + ring + level);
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
    const resting = still.matches || (values.level === 0 && values.pulse === 0);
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
