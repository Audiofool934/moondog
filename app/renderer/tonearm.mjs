// The tonearm of the engraved record (engraving.mjs) and of the posters (poster.mjs), built as a real one is: a straight,
// slim tube with a counterweight behind its bearing, and a headshell set at an angle to it, so the needle follows the
// groove. The collar, headshell, finger lift and cartridge are the key visual's own (src/surfaces/brand/logo.mjs). The
// bearing stands on a small moon, a crater of the record's own, just outside the rim.
import { RECORD } from "../../src/surfaces/brand/logo.mjs";

const TAU = Math.PI * 2;
const around = (angle, r) => [RECORD.cx + Math.cos(angle) * r, RECORD.cy + Math.sin(angle) * r];
const MOON = 34;

/** Where the arm turns and where its needle stands, on the logo plate. */
export const PIVOT = Object.freeze(around(-0.68, RECORD.rim + 100));
export const STYLUS = Object.freeze(around(0.08, RECORD.rim * 0.75));

// The head's own coordinates have the stylus at 0 and run back from it. It is set OFFSET inward from the tube's line.
const OFFSET = 22 / 180 * Math.PI;
const HEAD = 86 * 1.12;
const quad = (corners) => `M${corners.map((corner) => corner.join(" ")).join("L")}Z`;
const PARTS = [
  quad([[-86, -6.5], [-86, 6.5], [-80, 6.5], [-80, -6.5]]),
  quad([[-78, -9.5], [-78, 9.5], [-49, 10.5], [-49, -11.5]]),
  quad([[-47, -14.5], [-47, 12.5], [-22, 10.5], [-22, -14]]),
  quad([[-20, -8], [-20, 5.5], [-5, 3.6], [-5, -6]]),
  quad([[-5, -3.4], [-5, 1.2], [0, 0.6], [0, -1.6]]),
];
const LIFT = "M-44 11C-42 22 -43 30 -49 37";

// The tube's own coordinates run from the bearing to the collar. Its length and its turn follow from where the needle is.
const REACH = Math.hypot(STYLUS[0] - PIVOT[0], STYLUS[1] - PIVOT[1]);
const TUBE = Math.sqrt(REACH ** 2 - (HEAD * Math.sin(OFFSET)) ** 2) - HEAD * Math.cos(OFFSET);
const TURN = Math.atan2(STYLUS[1] - PIVOT[1], STYLUS[0] - PIVOT[0]) - Math.asin(HEAD * Math.sin(OFFSET) / REACH);
const SHAFT = quad([[-30, -4.6], [0, -4.6], [TUBE + 1, -3.6], [TUBE + 1, 3.6], [0, 4.6], [-30, 4.6]]);
const WEIGHT = [quad([[-58, -13], [-58, 13], [-33, 13], [-33, -13]]), quad([[-64, -10], [-64, 10], [-60, 10], [-60, -10]])];

/**
 * Draws the arm into a context set to the plate's units. `pass(part)` sets the paint before each step: "clear" for the
 * margin the grooves keep from the arm, "ink", and "paper" for what is cut out of the ink.
 */
export function drawTonearm(ctx, pass, { halo = 5 } = {}) {
  const [shaft, lift] = [SHAFT, LIFT].map((path) => new Path2D(path));
  const [weight, parts] = [WEIGHT, PARTS].map((paths) => paths.map((path) => new Path2D(path)));
  const disc = (r) => { ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); };
  const atHead = (draw) => { ctx.save(); ctx.translate(TUBE, 0); ctx.rotate(OFFSET); ctx.scale(1.12, -1.12); ctx.translate(86, 0); draw(); ctx.restore(); };

  ctx.save();
  ctx.translate(...PIVOT);
  ctx.rotate(TURN);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  pass("clear");
  ctx.lineWidth = halo * 2;
  for (const part of [shaft, ...weight]) { ctx.fill(part); ctx.stroke(part); }
  atHead(() => {
    for (const part of parts) { ctx.fill(part); ctx.stroke(part); }
    ctx.lineWidth = 3.4 + halo * 2;
    ctx.stroke(lift);
  });
  disc(MOON + halo); ctx.fill();

  pass("ink");
  // The moon it turns on, under the tube and the counterweight.
  ctx.lineCap = "butt";
  ctx.lineWidth = 1.7;
  disc(MOON); ctx.stroke();
  ctx.setLineDash([9, 3.2]);
  disc(MOON * 0.78); ctx.stroke();
  ctx.setLineDash([]);
  pass("paper");
  ctx.lineWidth = 7;
  for (const part of [shaft, ...weight]) { ctx.fill(part); ctx.stroke(part); }
  pass("ink");
  for (const part of [shaft, ...weight]) ctx.fill(part);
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
