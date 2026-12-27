// The tonearm of the engraved record (engraving.mjs) and of the posters (poster.mjs): the key visual's own arm
// (src/surfaces/brand/logo.mjs), its tube, collar, headshell, finger lift and cartridge, drawn long and slim enough to reach
// well onto the record. It turns on a small moon: a crater of the record's own, ringed whole and in dashes.
//
// `t` runs along the arm from its pivot to the stylus and `s` across it, in the logo plate's units.
import { ARM, RECORD } from "../../src/surfaces/brand/logo.mjs";

const TAU = Math.PI * 2;
const { down: DOWN } = ARM;
const REACH = 372;
// Where the needle stands: about a third of the way in from the rim.
const NEEDLE = [RECORD.cx + 0.6 * RECORD.rim, RECORD.cy - 0.36 * RECORD.rim];
const ORIGIN = [NEEDLE[0] - REACH * DOWN[0], NEEDLE[1] - REACH * DOWN[1]];

/** Where the arm turns and where its needle stands, on the logo plate. */
export const PIVOT = Object.freeze(ORIGIN);
export const STYLUS = Object.freeze(NEEDLE);

const MOON = 34;
const quad = (corners) => new Path2D(`M${corners.map((corner) => corner.join(" ")).join("L")}Z`);
// The tube tapers toward the headshell; `bow` lets it arc a little, as a long arm does.
function shapes(bow) {
  const tube = new Path2D(`M0 -5.6C110 ${-5.6 - bow} 200 ${-4.6 - bow} 288 -3.4L288 3.4C200 ${4.6 - bow} 110 ${5.6 - bow} 0 5.6Z`);
  return {
    tube,
    solid: [
      quad([[287, -6.5], [287, 6.5], [293, 6.5], [293, -6.5]]),
      quad([[295, -9.5], [295, 9.5], [324, 10.5], [324, -11.5]]),
      quad([[326, -14.5], [326, 12.5], [351, 10.5], [351, -14]]),
      quad([[353, -8], [353, 5.5], [367, 3.6], [367, -6]]),
      quad([[367, -3.4], [367, 1.2], [372, 0.6], [372, -1.6]]),
    ],
  };
}

/**
 * Draws the arm into a context set to the plate's units. `pass(part)` sets the paint before each step: "clear" for the
 * margin the grooves keep from the arm, "ink", and "paper" for what is cut out of the ink.
 */
export function drawTonearm(ctx, pass, { halo = 5, bow = 10 } = {}) {
  const { tube, solid } = shapes(bow);
  const disc = (r) => { ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); };
  const lift = new Path2D("M329 11C331 22 330 30 324 37");

  ctx.save();
  ctx.transform(DOWN[0], DOWN[1], DOWN[1], -DOWN[0], ...ORIGIN);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  pass("clear");
  ctx.lineWidth = halo * 2;
  for (const part of [tube, ...solid]) { ctx.fill(part); ctx.stroke(part); }
  ctx.lineWidth = 3.4 + halo * 2;
  ctx.stroke(lift);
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
  ctx.stroke(tube);
  ctx.fill(tube);
  pass("ink");
  for (const part of [tube, ...solid]) ctx.fill(part);
  ctx.lineCap = "round";
  ctx.lineWidth = 3.4;
  ctx.stroke(lift);
  pass("paper");
  disc(17); ctx.fill();
  pass("ink");
  disc(14); ctx.fill();
  pass("paper");
  ctx.lineWidth = 2;
  disc(8.5); ctx.stroke();
  // The headshell's screw and the cartridge's two, as the key visual has them.
  ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.arc(309, -0.5, 4.8, 0, TAU); ctx.stroke();
  for (const s of [-7.4, 4.4]) { ctx.beginPath(); ctx.arc(339, s, 3.1, 0, TAU); ctx.fill(); }
  ctx.restore();
}
