const SVG = "http://www.w3.org/2000/svg";
const shape = (name, attributes) => {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
};

// The working mark, in place of the word "Loading": not the logo but one of its parts, the glints
// that travel the record's grooves while music plays, here scratched back and forth about the spindle
// and stretched by the speed of each stroke. Every working mark is in step with the others: its
// `offset` into the scratch is the moment it starts, unless the caller fixes one, and two marks with
// one offset are the same markup, so a redraw that compares markup keeps the one already moving.
export const SCRATCH_MS = 1600;
// The two grooves, each with the angle its path starts from, in degrees: half a turn before its glint.
const SCRATCH_GROOVES = [[0.84, 118], [0.5, -62]];
// A groove is a ring of dots, as the record's grooves are: how far apart they stand along it, and how large each is.
const DOT_GAP = 0.26;
const DOT_RADIUS = 0.065;
const DOT_INK = 0.45;
export function scratchMark(offset = Math.round(performance.now() % SCRATCH_MS)) {
  const mark = shape("svg", { viewBox: "-1 -1 2 2", class: "mark scratching", "aria-hidden": "true", style: `--scratch: ${SCRATCH_MS}ms; --offset: -${offset}ms` });
  for (const [radius] of SCRATCH_GROOVES) {
    const count = Math.round((2 * Math.PI * radius) / DOT_GAP);
    for (let index = 0; index < count; index += 1) {
      const angle = (index / count) * Math.PI * 2;
      mark.append(shape("circle", { cx: (Math.cos(angle) * radius).toFixed(3), cy: (Math.sin(angle) * radius).toFixed(3), r: DOT_RADIUS, class: "ink", opacity: DOT_INK }));
    }
  }
  mark.append(shape("circle", { r: 0.13, class: "ink" }));
  // A path one unit long lets the scratch move and stretch both glints in turns of the record.
  for (const [radius, angle] of SCRATCH_GROOVES) mark.append(shape("circle", { r: radius, pathLength: 1, transform: `rotate(${angle})`, class: "glint" }));
  return mark;
}
