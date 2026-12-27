// The dog's earcup on the engraved record (engraving.mjs) and the posters (poster.mjs): blank, with a slim crescent moon
// in it. The rings of the logo's own earcup are too fine to rest the eye on at the size of a window.
//
// The crescent lies at the lower left, where the head's outline is open, and its horns point up and toward the face. It
// is flat and lighter than the ink, a little darker than the dog's bars and gaps look together.
const TONE = 0.66;
const FACES = 145 / 180 * Math.PI;
// From the crescent's back to the cup's rim, and the disc cut from it: how far off, and how much smaller. In the logo's square.
const EDGE = 8, OFF = 17, LESS = 4;

/** Draws the crescent in the blank `cup`, in the context's own fill. */
export function drawCrescent(context, { cx, cy, r }) {
  const outer = r - EDGE, inner = outer - LESS;
  const away = FACES + Math.PI;
  const [x, y] = [cx + Math.cos(away) * OFF, cy + Math.sin(away) * OFF];
  // Where the two discs' edges cross, as an angle to either side of the line between their middles.
  const across = (OFF * OFF + outer * outer - inner * inner) / (2 * OFF);
  const high = Math.sqrt(outer * outer - across * across);
  const [back, front] = [Math.atan2(high, across), Math.atan2(high, across - OFF)];
  context.save();
  context.globalAlpha = TONE;
  context.beginPath();
  context.arc(cx, cy, outer, away + back, away - back + Math.PI * 2);
  context.arc(x, y, inner, away - front, away + front, true);
  context.closePath();
  context.fill();
  context.restore();
}
