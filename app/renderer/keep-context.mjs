// A canvas drawn on the graphics card can lose its context at any time: the graphics process ends, a Mac changes cards
// or wakes. Chromium then paints a white box with a broken face in its place, for as long as no new context comes. So a
// lost canvas is hidden at once, and shows again only once it has been drawn again.

// A context mostly comes back within a second or so; only one that takes longer needs something in its place.
const LONG_MS = 2500;

/**
 * Keeps `canvas` out of sight while its context is lost. `restore()` makes again what the lost context held and draws;
 * `gone()` is called when the context stays away, and `back()` once it is drawn again after that. Returns { lost, stop() }.
 */
export function keepContext(canvas, { restore, gone, back }) {
  let lost = false;
  let away = false;
  let timer = 0;
  const onLost = (event) => {
    // Without this, Chromium never gives the canvas another context.
    event.preventDefault();
    lost = true;
    canvas.style.visibility = "hidden";
    clearTimeout(timer);
    if (!away) timer = setTimeout(() => { away = true; gone?.(); }, LONG_MS);
  };
  const onRestored = () => {
    lost = false;
    // Should this fail, the canvas stays hidden and what stands in for it stays, or comes.
    restore();
    clearTimeout(timer);
    canvas.style.visibility = "";
    if (away) { away = false; back?.(); }
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  return {
    get lost() { return lost; },
    stop() {
      clearTimeout(timer);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
    },
  };
}
