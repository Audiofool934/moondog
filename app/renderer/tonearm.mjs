// The tonearm of the engraved record (engraving.mjs) and of the posters (poster.mjs), set in the dog's own type: the
// headshell and the counterweight are stacks of the mosaic's bars, the tube is two lines like the grooves', the bearing is
// the earcup again, a small record of its own, and the cartridge is the one solid black, down on the groove. The logo keeps its plainer arm (logo.mjs).
//
// `t` runs along the headshell toward the stylus and `s` across it, in the logo plate's units.
import { ARM } from "../../src/surfaces/brand/logo.mjs";

const TAU = Math.PI * 2;
const { origin: ORIGIN, down: DOWN } = ARM;
const onPlate = ([t, s]) => [ORIGIN[0] + t * DOWN[0] + s * DOWN[1], ORIGIN[1] + t * DOWN[1] - s * DOWN[0]];

const HUB = [-140, 0];
const BEARING = 35;
const RINGS = [5, 13, 21, 29];
// The mosaic's bars, as the dog has them at rest: one to a pitch, a little over half of it in ink.
const PITCH = 8.3;
const THICK = 4.8;
// The headshell and the counterweight stand two of the dog's columns wide; the last bars step in to the cartridge.
const HALF = 20;
const SHELL = { from: 8, bars: 8, steps: [13, HALF, HALF, HALF, HALF, HALF, 17, 13] };
const WEIGHT = { from: 140 + BEARING + 14, bars: 5 };

/** Where the arm turns and where its needle stands, on the logo plate. */
export const PIVOT = Object.freeze(onPlate(HUB));
export const STYLUS = Object.freeze(onPlate([104, -2.5]));

/**
 * Draws the arm into a context set to the plate's units. `pass(part)` sets the paint before each step: "clear" for the
 * margin the grooves keep from the arm, "ink", and "paper" for what is cut out of the ink. `coarse` draws bars twice
 * the size, for an arm too small for the others.
 */
export function drawTonearm(ctx, pass, { coarse = false, halo = 6 } = {}) {
  const size = coarse ? 2 : 1;
  const step = PITCH * size, thick = THICK * size;
  // A stack of bars from `from` on, each parted in two as the dog's columns are.
  const stack = (from, bars, half) => {
    for (let at = 0; at < bars; at += size) {
      const wide = half(at), top = from + at * PITCH + (step - thick) / 2;
      ctx.fillRect(top, -wide, thick, wide - 1.8);
      ctx.fillRect(top, 1.8, thick, wide - 1.8);
    }
  };
  const disc = (r) => { ctx.beginPath(); ctx.arc(...HUB, r, 0, TAU); };
  const cartridge = new Path2D("M77 -11L97 -9L97 -6L104 -4L104 -1L97 1L97 4L77 6Z");
  const lift = new Path2D(`M37 ${HALF}L37 52`);
  const back = -WEIGHT.from - WEIGHT.bars * PITCH;

  ctx.save();
  ctx.transform(DOWN[0], DOWN[1], DOWN[1], -DOWN[0], ...ORIGIN);
  ctx.lineJoin = "round";
  pass("clear");
  disc(BEARING + halo); ctx.fill();
  ctx.lineWidth = halo * 2;
  for (const [from, to, half] of [[back, -WEIGHT.from, HALF], [back, SHELL.from, 6], [SHELL.from, 77, HALF]]) {
    ctx.fillRect(from - halo, -half - halo, to - from + halo * 2, (half + halo) * 2);
  }
  ctx.fill(cartridge); ctx.stroke(cartridge);
  ctx.lineWidth = 5 + halo * 2;
  ctx.stroke(lift);

  pass("ink");
  // The tube is two lines, as the grooves are lines, and runs through the bearing to the weight.
  for (const s of [-6.5, 1.8]) ctx.fillRect(-WEIGHT.from, s, WEIGHT.from + SHELL.from, 4.7);
  stack(back, WEIGHT.bars, () => HALF);
  stack(SHELL.from, SHELL.bars, (at) => SHELL.steps[at]);
  ctx.lineWidth = coarse ? 7 : 5;
  ctx.stroke(lift);
  ctx.fill(cartridge);
  pass("paper");
  disc(BEARING + halo * 0.8); ctx.fill();
  pass("ink");
  disc(BEARING); ctx.fill();
  pass("paper");
  ctx.lineWidth = coarse ? 5 : 3.2;
  for (const r of coarse ? [10, 24] : RINGS) { disc(r); ctx.stroke(); }
  ctx.restore();
}
