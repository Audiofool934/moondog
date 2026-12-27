// The record alone: the window holds only the record, engraved (engraving.mjs), or a scene in its place (scenes.mjs),
// over the cover's light. A click anywhere else, or Esc, brings the conversation back, and a drag moves the window. A pin
// keeps the window above the others and locks it on the record: clicks and Esc leave it there until the pin is clicked
// again. The pin shows while the pointer is over the window.
//
// The mini player is the record alone in a small square that floats above the others, pinned. Going in or out of it,
// the main process fades the window out, resizes it and fades it back in; the page changes only once the window is out
// of sight, so neither view is seen squeezed.
import { mountEngraving } from "./engraving.mjs";
import { mountRecord } from "./record.mjs";
import { mountScenes } from "./scenes.mjs";
import { PICTURES, sleeveShape } from "./sleeves.mjs";
import { icon, make, name, setIcon, travel } from "./ui.mjs";
import { createVisualPanel } from "./visual-panel.mjs";
import { ownColours } from "./visuals.mjs";

const MINI_FADE = 120;
const LABELS = { record: "sceneRecord", hills: "sceneHills", stars: "sceneStars", signal: "sceneSignal", sleeve: "sceneSleeve", water: "sceneWater" };

/**
 * `visuals` is what there is to show, how each is adjusted and which stand in the corner (visuals.mjs). `room` is what the conversation's side of the window lends: `record()`, the one above the words; `recordAway()`, whether
 * it is folded; `album()`, the title of the album playing, or of the song when it names none; `playing()`, `armDown()` and `colours()` now; `renderProgress()`, which places the song; `arm`, how a
 * record answers the pointer; `land()`, the land the song has made so far, if enough of it was heard, and `onPoster()`,
 * which prints it; `dark()`, whether the window is; `motion()`, whether it moves with the music (visual-panel.mjs);
 * `onVisuals()`, which opens Settings on them; and `onLeave()`, which lays the conversation out again.
 */
export function createFullWindow({ $, t, store, visuals, room, native = globalThis.window?.moondogApp }) {
  const root = $("immersive"), canvas = $("immersive-record"), land = $("scene"), pin = $("pin"), poster = $("song-poster");
  const corner = $("scenes"), sheet = $("visual-panel");
  let deep = null;
  let scenes = null;
  let view = visuals.has(store.get("moondog.room.scene")) ? store.get("moondog.room.scene") : "record";
  let pinned = false;
  let pinChange = 0;
  let mini = false;
  let miniSwitch = 0;
  const on = () => !root.hidden;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  const shown = () => visuals.get(view);
  const title = (visual) => visual.name ?? t()(LABELS[visual.kind]);
  const coloursOf = (visual, album = room.colours()) => (visual.colour === "own" ? ownColours(visual.own, room.dark()) : visual.colour === "ink" ? null : album);
  const tintScene = (instant, album) => scenes?.tint(coloursOf(shown(), album), instant, { whole: shown().colour === "own" });
  const panel = createVisualPanel({ node: sheet, t, visuals, room: { view: () => view, choose, title, motion: room.motion, onClose: () => adjusting(false) } });
  function adjusting(open) {
    if (open === !sheet.hidden) return;
    const held = sheet.contains(document.activeElement);
    sheet.hidden = !open;
    root.classList.toggle("adjusting", open);
    panel.render();
    renderCorner();
    if (open) sheet.focus({ preventScroll: true });
    else if (held) (corner.querySelector("[data-adjust]") ?? root).focus({ preventScroll: true });
  }
  // The corner's buttons: what is ticked for it, then the two that adjust and that show them all.
  let laid = "";
  function renderCorner() {
    const all = visuals.corner(view);
    const now = JSON.stringify([all.map(({ id, kind, name }) => [id, kind, name]), view, !sheet.hidden, t()("scenes")]);
    if (laid === now) return;
    laid = now;
    const held = corner.contains(document.activeElement) ? [...corner.children].indexOf(document.activeElement) : -1;
    const tool = (glyph, words, onClick) => {
      const button = make("button", "tool");
      button.type = "button";
      button.append(icon(glyph));
      name(button, words);
      button.addEventListener("click", onClick);
      return button;
    };
    const adjust = tool("adjust", t()("visualAdjust"), () => adjusting(sheet.hidden));
    adjust.dataset.adjust = "";
    adjust.setAttribute("aria-expanded", String(!sheet.hidden));
    const more = tool("grid", t()("visualsAll"), () => { adjusting(false); room.onVisuals(); });
    more.dataset.allVisuals = "";
    corner.replaceChildren(...all.map((visual) => {
      const button = tool(visual.kind, title(visual), () => choose(visual.id));
      button.dataset.sceneButton = visual.id;
      button.classList.toggle("mine", visual.mine);
      button.setAttribute("aria-pressed", String(visual.id === view));
      return button;
    }), adjust, more);
    root.style.setProperty("--corner", String(corner.children.length));
    if (held >= 0) corner.children[Math.min(held, corner.children.length - 1)].focus({ preventScroll: true });
  }
  function renderPin() {
    pin.setAttribute("aria-pressed", String(pinned));
    setIcon(pin, pinned ? "pin-filled" : "pin");
  }
  function show(next, { small = false } = {}) {
    if (next === on() || miniSwitch) return;
    const resizing = next ? small : mini;
    mini = next && small;
    native?.setImmersive?.(next, small);
    if (resizing) miniSwitch = setTimeout(() => { miniSwitch = 0; change(next, true); }, MINI_FADE);
    else change(next, false);
  }
  function change(next, resized) {
    const record = room.record();
    // The record grows out of its place above the words and goes back to it, unless the window itself changes size.
    // Either way it goes on from where the other has turned to.
    const same = (resized || view === "record") && !room.recordAway();
    const from = same && !resized ? (next ? $("record") : canvas).getBoundingClientRect() : null;
    root.hidden = !next;
    if (!next || mini) adjusting(false);
    root.querySelector(".leaving")?.remove();
    $("window").classList.toggle("immersed", next);
    pinChange += 1;
    pinned = mini;
    renderPin();
    if (next) {
      record?.turn(false);
      if (!deep) {
        deep = mountEngraving(canvas, { across: 160, wear: visuals.get("record").wear }) ?? mountRecord(canvas, { across: 160 });
        room.renderProgress();
        deep.needle(room.armDown(), true);
      }
      deep.tint(room.colours(), true);
      renderView();
      // Only a record with no other to take over from is cut afresh.
      if (!same) deep.open?.();
      else if (record?.turned !== undefined) deep.turned = record.turned;
      root.classList.add("hovered");
      root.focus({ preventScroll: true });
      travel(canvas, from);
    } else {
      root.classList.remove("hovered");
      room.onLeave();
      if (same && deep?.turned !== undefined && record) record.turned = deep.turned;
      if (from) requestAnimationFrame(() => { if (!on()) travel($("record"), from); });
    }
    turn();
  }
  function turn() {
    poster.hidden = mini || !room.land();
    const playing = on() && room.playing();
    deep?.turn(playing && (mini || view === "record"));
    scenes?.turn(playing && view !== "record");
    wearSleeve();
  }

  // What stood in the window goes dot by dot, as a halftone lightens, while what comes next is drawn over it.
  function dissolve() {
    const gone = root.querySelector(".leaving");
    gone?.remove();
    const [from, art] = canvas.hidden ? [land, scenes] : [canvas, deep];
    if (!on() || from.hidden || !art?.printOn || reduced.matches || document.hidden) return;
    const leaving = document.createElement("canvas");
    leaving.className = "leaving";
    leaving.setAttribute("aria-hidden", "true");
    leaving.width = from.width;
    leaving.height = from.height;
    leaving.style.imageRendering = from.style.imageRendering;
    const box = from.getBoundingClientRect();
    Object.assign(leaving.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    art.printOn(leaving.getContext("2d"));
    leaving.addEventListener("animationend", () => leaving.remove());
    land.before(leaving);
  }
  let worn = "";
  function wearSleeve() {
    if (!scenes || shown().kind !== "sleeve") return;
    const album = room.album();
    if (worn !== album && !land.hidden && worn) dissolve();
    worn = album;
    const { kind, upright, numbers } = sleeveShape(album);
    scenes.sleeve({ picture: PICTURES.indexOf(kind), upright, numbers });
  }

  // The choice between the record and the scenes is kept; the mini player is always the record.
  function choose(next) {
    if (next === view || mini || !visuals.has(next)) return;
    dissolve();
    worn = "";
    view = next;
    store.set("moondog.room.scene", next);
    // Chosen in Settings with the window closed: it is drawn when the window opens.
    if (!on()) { renderCorner(); return; }
    renderView();
    panel.render();
    turn();
    if (view === "record") deep?.open?.();
  }
  function sceneGone() {
    if (view === "record" || mini) return;
    renderView();
    turn();
  }
  function renderView() {
    if (!mini && view !== "record" && !scenes) {
      land.hidden = false;
      scenes = mountScenes(land, { scene: shown().kind, onGone: sceneGone });
      if (scenes) room.renderProgress();
    }
    // Without WebGL, or while it is lost, there is only the record. The listener's choice is kept for next time.
    if (!mini && view !== "record" && (!scenes || scenes.lost)) view = "record";
    const scene = !mini && view !== "record";
    land.hidden = !scene;
    canvas.hidden = scene;
    corner.hidden = mini;
    renderCorner();
    if (!scene) return;
    tintScene(true);
    scenes.cut(shown());
    wearSleeve();
    scenes.show(shown().kind);
    scenes.open();
  }

  // An adjustment shows at once, in the picture that is there. One of the listener's own that is gone gives way to its scene.
  visuals.onChange(() => {
    if (!visuals.has(view)) choose("record");
    if (deep && "wear" in deep) deep.wear = visuals.get("record").wear;
    renderCorner();
    if (!on() || view === "record" || !scenes) return;
    tintScene(true);
    scenes.cut(shown());
  });
  poster.addEventListener("click", () => room.onPoster());
  $("expand").addEventListener("click", () => show(true));
  $("mini-player").addEventListener("click", () => show(true, { small: true }));
  // The main process moves the window while the button is held; a press that barely moved is a click.
  // A press on the arm stays with the arm, which plays and pauses here as it does above the words,
  // and the wheel anywhere scratches the record.
  root.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest("button, .visual-panel") || room.arm.under(deep, event)) return;
    try { root.setPointerCapture(event.pointerId); } catch { /* A synthetic press has no pointer to capture. */ }
    // With the panel open, a click beside it puts only the panel away.
    const adjusted = !sheet.hidden;
    const started = native?.dragWindow?.("start");
    const over = new AbortController();
    // A press the system takes away lets go of the window too, and is no click.
    for (const end of ["pointerup", "pointercancel"]) root.addEventListener(end, async () => {
      over.abort();
      await started;
      const moved = (await native?.dragWindow?.("end")) ?? 0;
      if (end !== "pointerup" || moved >= 4) return;
      if (adjusted) adjusting(false);
      else if (!pinned) show(false);
    }, { signal: over.signal });
  });
  root.addEventListener("click", (event) => { if (event.detail && room.arm.under(deep, event)) room.arm.set(); });
  root.addEventListener("pointermove", (event) => room.arm.near(deep, event));
  root.addEventListener("wheel", (event) => { if (!event.target.closest(".visual-panel")) room.arm.scratch(deep, event); }, { passive: false });
  pin.addEventListener("click", async () => {
    const asked = ++pinChange;
    const before = pinned;
    const want = !pinned;
    pinned = want;
    renderPin();
    try {
      const actual = (await native?.setPinned?.(want)) ?? want;
      if (asked === pinChange) { pinned = actual; renderPin(); }
    } catch {
      if (asked === pinChange) { pinned = before; renderPin(); }
    }
  });
  native?.onHover?.((inside) => root.classList.toggle("hovered", inside));

  return {
    get on() { return on(); },
    leave() { show(false); },
    get view() { return view; },
    title,
    coloursOf,
    choose,
    /** Opens the window on one of them, with its panel. */
    adjust(id) { show(true); choose(id); adjusting(true); },
    /** Whether it moves with the music has changed. */
    moved() { panel.render(); },
    /** Esc leaves, unless the pin holds; the left and right arrows go through the record and the scenes. */
    key(event) {
      if (event.key === "Escape" && !sheet.hidden) { adjusting(false); return; }
      if (event.key === "Escape" && !pinned) show(false);
      const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (by && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const ring = visuals.corner(view).map(({ id }) => id);
        choose(ring[(ring.indexOf(view) + by + ring.length) % ring.length]);
      }
    },
    turn,
    needle(down, pressed) { deep?.needle(down, false, pressed); },
    rest() { deep?.near(null); },
    along(place) { deep?.along?.(place); scenes?.along(place); },
    tint(colours, instant) { deep?.tint(colours, instant); tintScene(instant, colours); },
    language() {
      root.setAttribute("aria-label", t()("restore"));
      for (const [node, key] of [[$("expand"), "immerse"], [$("mini-player"), "miniPlayer"], [pin, "keepOnTop"], [corner, "scenes"]]) node.setAttribute("aria-label", t()(key));
      name(poster, t()("makePoster"));
      renderCorner();
      panel.render();
    },
  };
}
