// The window draws only while some of it is on the visitor's screen. A browser keeps giving frames to a window scrolled
// out of sight, where the turning record would go on being drawn for nobody, so its frames are held until it is back.
const next = window.requestAnimationFrame.bind(window);
const cancel = window.cancelAnimationFrame.bind(window);
const held = new Map();
let seen = true;
let last = 0;

// A held frame's number is below zero, where the browser's own never are.
window.requestAnimationFrame = (run) => {
  if (seen) return next(run);
  held.set(--last, run);
  return last;
};
const freed = new Map();
window.cancelAnimationFrame = (id) => {
  held.delete(id);
  cancel(freed.get(id) ?? id);
  freed.delete(id);
};
new IntersectionObserver(([entry]) => {
  seen = entry.isIntersecting;
  if (!seen) return;
  for (const [id, run] of held) freed.set(id, next((now) => { freed.delete(id); run(now); }));
  held.clear();
}).observe(document.documentElement);
