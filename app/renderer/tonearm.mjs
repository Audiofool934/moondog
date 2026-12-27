// The tonearm of the engraved record (engraving.mjs) and of the posters (poster.mjs): the key visual's own arm
// (src/surfaces/brand/logo.mjs), its tube, collar, headshell, finger lift and cartridge, drawn long and slim. It turns on
// a small moon, a crater of the record's own that touches the rim, and bends down the record's side with the grooves, so
// its length lies on the record and the disc stays the middle of the picture.
//
// `t` runs from the pivot to the stylus and `s` to its right, in the logo plate's units.
import { RECORD } from "../../src/surfaces/brand/logo.mjs";

const TAU = Math.PI * 2;
const around = (angle, r) => [RECORD.cx + Math.cos(angle) * r, RECORD.cy + Math.sin(angle) * r];
const MOON = 34;

/** Where the arm turns and where its needle stands, on the logo plate. */
export const PIVOT = Object.freeze(around(-0.78, RECORD.rim + MOON + 8));
export const STYLUS = Object.freeze(around(0.32, RECORD.rim * 0.77));

const LENGTH = Math.hypot(STYLUS[0] - PIVOT[0], STYLUS[1] - PIVOT[1]);
const DOWN = [(STYLUS[0] - PIVOT[0]) / LENGTH, (STYLUS[1] - PIVOT[1]) / LENGTH];

// The head's own coordinates have the stylus at 0 and run back from it; it points in from the tube's bend.
const TILT = 0.26;
const HEAD = 86;
const quad = (corners) => `M${corners.map((corner) => corner.join(" ")).join("L")}Z`;
const PARTS = [
  quad([[-86, -6.5], [-86, 6.5], [-80, 6.5], [-80, -6.5]]),
  quad([[-78, -9.5], [-78, 9.5], [-49, 10.5], [-49, -11.5]]),
  quad([[-47, -14.5], [-47, 12.5], [-22, 10.5], [-22, -14]]),
  quad([[-20, -8], [-20, 5.5], [-5, 3.6], [-5, -6]]),
  quad([[-5, -3.4], [-5, 1.2], [0, 0.6], [0, -1.6]]),
];
const LIFT = "M-44 11C-42 22 -43 30 -49 37";

// The tube, one bend from the pivot to the collar, a little slimmer toward the head.
const TUBE = (() => {
  const back = [-Math.cos(TILT), Math.sin(TILT)];
  const end = [LENGTH + back[0] * (HEAD - 1), back[1] * (HEAD - 1)];
  const curve = [[0, 0], [LENGTH * 0.3, LENGTH * 0.085], [end[0] + back[0] * LENGTH * 0.3, end[1] + back[1] * LENGTH * 0.3], end];
  const [left, right] = [[], []];
  for (let step = 0; step <= 40; step += 1) {
    const k = step / 40, m = 1 - k;
    const at = (axis) => m ** 3 * curve[0][axis] + 3 * m * m * k * curve[1][axis] + 3 * m * k * k * curve[2][axis] + k ** 3 * curve[3][axis];
    const slope = (axis) => m * m * (curve[1][axis] - curve[0][axis]) + 2 * m * k * (curve[2][axis] - curve[1][axis]) + k * k * (curve[3][axis] - curve[2][axis]);
    const size = Math.hypot(slope(0), slope(1)), half = 5.4 - 2 * k;
    const [x, y] = [-slope(1) / size * half, slope(0) / size * half];
    left.push([at(0) + x, at(1) + y]);
    right.unshift([at(0) - x, at(1) - y]);
  }
  return quad([...left, ...right]);
})();

/**
 * Draws the arm into a context set to the plate's units. `pass(part)` sets the paint before each step: "clear" for the
 * margin the grooves keep from the arm, "ink", and "paper" for what is cut out of the ink.
 */
export function drawTonearm(ctx, pass, { halo = 5 } = {}) {
  const [tube, lift, ...parts] = [TUBE, LIFT, ...PARTS].map((path) => new Path2D(path));
  const disc = (r) => { ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); };
  const atHead = (draw) => { ctx.save(); ctx.translate(LENGTH, 0); ctx.rotate(-TILT); draw(); ctx.restore(); };

  ctx.save();
  ctx.transform(DOWN[0], DOWN[1], DOWN[1], -DOWN[0], ...PIVOT);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  pass("clear");
  ctx.lineWidth = halo * 2;
  ctx.fill(tube); ctx.stroke(tube);
  atHead(() => {
    for (const part of parts) { ctx.fill(part); ctx.stroke(part); }
    ctx.lineWidth = 3.4 + halo * 2;
    ctx.stroke(lift);
  });
  disc(MOON + halo); ctx.fill();

  pass("ink");
  // The moon it turns on, under the tube.
  ctx.lineCap = "butt";
  ctx.lineWidth = 1.7;
  disc(MOON); ctx.stroke();
  ctx.setLineDash([9, 3.2]);
  disc(MOON * 0.78); ctx.stroke();
  ctx.setLineDash([]);
  pass("paper");
  ctx.lineWidth = 7;
  ctx.fill(tube); ctx.stroke(tube);
  pass("ink");
  ctx.fill(tube);
  ctx.lineCap = "round";
  ctx.lineWidth = 3.4;
  atHead(() => { for (const part of parts) ctx.fill(part); ctx.stroke(lift); });
  pass("paper");
  disc(17); ctx.fill();
  pass("ink");
  disc(14); ctx.fill();
  pass("paper");
  ctx.lineWidth = 2;
  disc(8.5); ctx.stroke();
  // The headshell's screw and the cartridge's two, as the key visual has them.
  ctx.lineWidth = 1.6;
  atHead(() => {
    ctx.beginPath(); ctx.arc(-63, -0.5, 4.8, 0, TAU); ctx.stroke();
    for (const s of [-7.4, 4.4]) { ctx.beginPath(); ctx.arc(-33, s, 3.1, 0, TAU); ctx.fill(); }
  });
  ctx.restore();
}
