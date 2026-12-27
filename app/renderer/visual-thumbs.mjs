// Small still pictures of the visuals for Settings, drawn by the record and the scenes themselves in the window's ink and
// the playing cover's colours. One is drawn a frame, off to the side, and kept as an image; once all are drawn, the
// graphics memory goes back.
import { mountEngraving } from "./engraving.mjs";
import { look } from "./halftone.mjs";
import { mountScenes } from "./scenes.mjs";
import { PICTURES, sleeveShape } from "./sleeves.mjs";

const WIDE = 240, HIGH = 150;
const KEPT = 60;
const REST_MS = 1500;
// How far into its song each picture stands, and how much finer than in the window it is cut.
const PLACE = 0.42, DETAIL = 0.55;
// No picture answers the music.
const SILENT = { draw: () => () => {} };

/** `colours(visual)` gives what a visual is drawn in, `album()` the title a sleeve is cut from; `onDrawn()` is called as each is ready. */
export function createVisualThumbs({ colours, album, onDrawn }) {
  const drawn = new Map();
  // Those still to draw, each only as it was last asked for: the cover's colours can arrive meanwhile.
  const waiting = new Map();
  let frame = 0, rest = 0, holder = null, scenes, record;

  function mount(kind) {
    if (!holder) {
      holder = document.createElement("div");
      holder.className = "visual-thumbs";
      holder.setAttribute("aria-hidden", "true");
      document.body.append(holder);
    }
    const canvas = document.createElement("canvas");
    const [wide, high] = kind === "record" ? [HIGH * 2, HIGH * 2] : [WIDE, HIGH];
    Object.assign(canvas.style, { width: `${wide}px`, height: `${high}px` });
    holder.append(canvas);
    if (kind !== "record") {
      const made = mountScenes(canvas, { sound: SILENT, detail: DETAIL });
      made?.along(PLACE, true);
      return made;
    }
    const made = mountEngraving(canvas, { fps: 30 });
    made?.needle(true, true);
    return made;
  }
  function stop() {
    scenes?.stop();
    record?.stop();
    holder?.remove();
    scenes = record = undefined;
    holder = null;
  }
  function draw(visual) {
    const art = visual.kind === "record" ? (record === undefined ? record = mount("record") : record) : (scenes === undefined ? scenes = mount("scene") : scenes);
    if (!art || art.lost) return "";
    const print = document.createElement("canvas");
    print.width = WIDE * 2;
    print.height = HIGH * 2;
    if (visual.kind === "record") {
      art.wear = visual.wear;
      art.tint(colours(visual), true);
      const whole = document.createElement("canvas");
      whole.width = whole.height = HIGH * 4;
      art.printOn(whole.getContext("2d"));
      print.getContext("2d").drawImage(whole, WIDE - HIGH, 0, HIGH * 2, HIGH * 2);
    } else {
      const { kind, upright, numbers } = sleeveShape(album());
      art.sleeve({ picture: PICTURES.indexOf(kind), upright, numbers });
      art.tint(colours(visual), true, { whole: visual.colour === "own" });
      art.cut(visual);
      art.show(visual.kind);
      const pen = print.getContext("2d");
      pen.imageSmoothingEnabled = !visual.grain;
      art.settled();
      art.printOn(pen);
    }
    return print.toDataURL("image/webp", 0.9);
  }
  function next() {
    frame = 0;
    const [entry] = waiting.values();
    if (!entry) return;
    const { key, visual } = entry;
    waiting.delete(visual.id);
    let picture = "";
    try { picture = draw(visual); } catch { /* Its icon stands there instead. */ }
    drawn.set(key, picture);
    if (drawn.size > KEPT) drawn.delete(drawn.keys().next().value);
    onDrawn();
    if (waiting.size) frame ||= requestAnimationFrame(next);
    else { clearTimeout(rest); rest = setTimeout(stop, REST_MS); }
  }
  return {
    /** The picture as an address, "" where it can't be drawn, or null while it is on its way. */
    of(visual) {
      const { ink, dark, coverLight } = look();
      const { id: _id, name: _name, mine: _mine, answer: _answer, ...drawnWith } = visual;
      const key = JSON.stringify([drawnWith, colours(visual), visual.kind === "sleeve" ? album() : "", ink, dark, coverLight]);
      if (drawn.has(key)) return drawn.get(key);
      waiting.set(visual.id, { key, visual });
      clearTimeout(rest);
      frame ||= requestAnimationFrame(next);
      return null;
    },
    /** Lets go of what is still waiting, as when Settings closes. */
    leave() { waiting.clear(); clearTimeout(rest); rest = setTimeout(stop, REST_MS); },
  };
}
