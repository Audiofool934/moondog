// A list too long to draw whole. It holds only the rows in view and some on each side, and its padding stands for
// the others, so the page scrolls as if they were all there. Every row has the same height. A shorter list is whole.
const WHOLE = 400;
const AROUND = 40;

/** redraw() draws the list again, when other rows come into view. held() is true while no row may leave, as in a drag. */
export function createLongList({ scroller, list, redraw, held = () => false }) {
  let height = 0;
  let count = 0;
  let shown = [0, 0];
  const top = () => scroller.getBoundingClientRect().top - list.getBoundingClientRect().top;
  function inView() {
    if (count <= WHOLE) return [0, count];
    // A list that isn't on screen keeps its rows, and so its place, until it is again.
    if (!scroller.clientHeight && shown[1] && shown[1] <= count) return shown;
    const first = height ? Math.max(0, Math.min(count, Math.floor(top() / height))) : 0;
    const from = Math.max(0, Math.floor(first / AROUND) * AROUND - AROUND);
    const to = Math.min(count, from + 4 * AROUND + Math.ceil(height ? scroller.clientHeight / height : 0));
    return held() && shown[1] <= count ? [Math.min(from, shown[0]), Math.max(to, shown[1])] : [from, to];
  }
  function look() {
    if (count <= WHOLE || !scroller.clientHeight) return;
    const [first, last] = [list.firstElementChild, list.lastElementChild];
    // Measured over many rows, since one row's height is rarely a whole number of pixels.
    const measured = list.childElementCount > 1
      ? (last.getBoundingClientRect().top - first.getBoundingClientRect().top) / (list.childElementCount - 1) : height;
    const resized = Math.abs(measured - height) > 0.01;
    if (resized) height = measured;
    const [from, to] = inView();
    if (resized || from !== shown[0] || to !== shown[1]) redraw();
  }
  scroller.addEventListener("scroll", look, { passive: true });
  new ResizeObserver(look).observe(scroller);
  return {
    look,
    /** The first and the past-the-last row to draw of `total`, with the list made ready to hold them. */
    span(total) {
      count = total;
      shown = inView();
      const long = total > WHOLE;
      list.classList.toggle("long", long);
      list.style.paddingBlock = long ? `${shown[0] * height}px ${(total - shown[1]) * height}px` : "";
      return shown;
    },
    /** Tells a screen reader which row of the whole list this is. */
    place(item, index) {
      item.ariaPosInSet = count > WHOLE ? String(index + 1) : null;
      item.ariaSetSize = count > WHOLE ? String(count) : null;
    },
    /** Brings a row that may not be drawn to the middle of the page. */
    reveal(index) {
      scroller.scrollTop += (index + 0.5) * height - top() - scroller.clientHeight / 2;
      look();
    },
  };
}
