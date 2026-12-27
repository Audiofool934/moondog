// The tonearm of the engraved record (engraving.mjs) and of the posters (poster.mjs), set in the dog's own type: the
// headshell and the counterweight are stacks of the mosaic's bars on one plain tube, the bearing is the earcup again, a
// small record of its own, and the cartridge is the one solid black, down on the groove. The logo keeps its plainer arm (logo.mjs).
//
// `t` runs along the headshell toward the stylus and `s` across it, in the logo plate's units.
import { ARM } from "../../src/surfaces/brand/logo.mjs";

const TAU = Math.PI * 2;
const { origin: ORIGIN, down: DOWN } = ARM;
const onPlate = ([t, s]) => [ORIGIN[0] + t * DOWN[0] + s * DOWN[1], ORIGIN[1] + t * DOWN[1] - s * DOWN[0]];

const HUB = [-140, 0];
const BEARING = 32;
// The dog's bars, larger and closer, few enough to stay clear while the arm moves.
const PITCH = 13.4;
const THICK = 9.8;
const HALF = 17;
const SHELL = { from: 9, bars: 5 };
const WEIGHT = { from: 140 + BEARING + 12, bars: 3 };

/** Where the arm turns and where its needle stands, on the logo plate. */
export const PIVOT = Object.freeze(onPlate(HUB));
export const STYLUS = Object.freeze(onPlate([104, -2.5]));

/**
 * Draws the arm into a context set to the plate's units. `pass(part)` sets the paint before each step: "clear" for the
 * margin the grooves keep from the arm, "ink", and "paper" for what is cut out of the ink.
 */
export function drawTonearm(ctx, pass, { halo = 6 } = {}) {
  const stack = (from, bars) => {
    for (let at = 0; at < bars; at += 1) ctx.fillRect(from + at * PITCH + (PITCH - THICK) / 2, -HALF, THICK, HALF * 2);
  };
  const disc = (r) => { ctx.beginPath(); ctx.arc(...HUB, r, 0, TAU); };
  const cartridge = new Path2D("M77 -11L97 -9L97 -6L104 -4L104 -1L97 1L97 4L77 6Z");
  const back = -WEIGHT.from - WEIGHT.bars * PITCH;

  ctx.save();
  ctx.transform(DOWN[0], DOWN[1], DOWN[1], -DOWN[0], ...ORIGIN);
  ctx.lineJoin = "round";
  pass("clear");
  disc(BEARING + halo); ctx.fill();
  ctx.lineWidth = halo * 2;
  for (const [from, to, half] of [[back, -WEIGHT.from, HALF], [back, SHELL.from, 4], [SHELL.from, 77, HALF]]) {
    ctx.fillRect(from - halo, -half - halo, to - from + halo * 2, (half + halo) * 2);
  }
  ctx.fill(cartridge); ctx.stroke(cartridge);

  pass("ink");
  ctx.fillRect(back + PITCH, -4, SHELL.from + 77 - back - PITCH * 2, 8);
  stack(back, WEIGHT.bars);
  stack(SHELL.from, SHELL.bars);
  ctx.fill(cartridge);
  pass("paper");
  disc(BEARING + halo * 0.8); ctx.fill();
  pass("ink");
  disc(BEARING); ctx.fill();
  pass("paper");
  ctx.lineWidth = 5;
  for (const r of [9, 21]) { disc(r); ctx.stroke(); }
  ctx.restore();
}
