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
import { mountScenes, SCENES } from "./scenes.mjs";
import { PICTURES, sleeveShape } from "./sleeves.mjs";
import { name, setIcon, travel } from "./ui.mjs";

const MINI_FADE = 120;
const VIEWS = ["record", ...SCENES];
const LABELS = { record: "sceneRecord", hills: "sceneHills", stars: "sceneStars", signal: "sceneSignal", sleeve: "sceneSleeve", water: "sceneWater" };

/**
 * `room` is what the conversation's side of the window lends: `record()`, the one above the words; `recordAway()`, whether
 * it is folded; `album()`, the title of the album playing, or of the song when it names none; `playing()`, `armDown()` and `colours()` now; `renderProgress()`, which places the song; `arm`, how a
 * record answers the pointer; `land()`, the land the song has made so far, if enough of it was heard, and `onPoster()`,
 * which prints it; and `onLeave()`, which lays the conversation out again.
 */
export function createFullWindow({ $, t, store, room, native = globalThis.window?.moondogApp }) {
  const root = $("immersive"), canvas = $("immersive-record"), land = $("scene"), pin = $("pin"), poster = $("song-poster");
  const buttons = [...root.querySelectorAll("[data-scene-button]")];
  let deep = null;
  let scenes = null;
  let view = VIEWS.includes(store.get("moondog.room.scene")) ? store.get("moondog.room.scene") : "record";
  let pinned = false;
  let pinChange = 0;
  let mini = false;
  let miniSwitch = 0;
  const on = () => !root.hidden;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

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
    root.querySelector(".leaving")?.remove();
    $("window").classList.toggle("immersed", next);
    pinChange += 1;
    pinned = mini;
    renderPin();
    if (next) {
      record?.turn(false);
      if (!deep) {
        deep = mountEngraving(canvas, { across: 160 }) ?? mountRecord(canvas, { across: 160 });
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
    const box = from.getBoundingClientRect();
    Object.assign(leaving.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    art.printOn(leaving.getContext("2d"));
    leaving.addEventListener("animationend", () => leaving.remove());
    land.before(leaving);
  }
  let worn = "";
  function wearSleeve() {
    if (!scenes || view !== "sleeve") return;
    const album = room.album();
    if (worn !== album && !land.hidden && worn) dissolve();
    worn = album;
    const { kind, upright, numbers } = sleeveShape(album);
    scenes.sleeve({ picture: PICTURES.indexOf(kind), upright, numbers });
  }

  // The choice between the record and the scenes is kept; the mini player is always the record.
  function choose(next) {
    if (next === view || mini) return;
    dissolve();
    worn = "";
    view = next;
    store.set("moondog.room.scene", next);
    renderView();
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
      scenes = mountScenes(land, { scene: view, onGone: sceneGone });
      if (scenes) room.renderProgress();
    }
    // Without WebGL, or while it is lost, there is only the record. The listener's choice is kept for next time.
    if (!mini && view !== "record" && (!scenes || scenes.lost)) view = "record";
    const scene = !mini && view !== "record";
    land.hidden = !scene;
    canvas.hidden = scene;
    $("scenes").hidden = mini;
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.sceneButton === view));
    if (!scene) return;
    scenes.tint(room.colours(), true);
    wearSleeve();
    scenes.show(view);
    scenes.open();
  }

  for (const button of buttons) button.addEventListener("click", () => choose(button.dataset.sceneButton));
  poster.addEventListener("click", () => room.onPoster());
  $("expand").addEventListener("click", () => show(true));
  $("mini-player").addEventListener("click", () => show(true, { small: true }));
  // The main process moves the window while the button is held; a press that barely moved is a click.
  // A press on the arm stays with the arm, which plays and pauses here as it does above the words,
  // and the wheel anywhere scratches the record.
  root.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest("button") || room.arm.under(deep, event)) return;
    try { root.setPointerCapture(event.pointerId); } catch { /* A synthetic press has no pointer to capture. */ }
    const started = native?.dragWindow?.("start");
    const over = new AbortController();
    // A press the system takes away lets go of the window too, and is no click.
    for (const end of ["pointerup", "pointercancel"]) root.addEventListener(end, async () => {
      over.abort();
      await started;
      const moved = (await native?.dragWindow?.("end")) ?? 0;
      if (end === "pointerup" && moved < 4 && !pinned) show(false);
    }, { signal: over.signal });
  });
  root.addEventListener("click", (event) => { if (event.detail && room.arm.under(deep, event)) room.arm.set(); });
  root.addEventListener("pointermove", (event) => room.arm.near(deep, event));
  root.addEventListener("wheel", (event) => room.arm.scratch(deep, event), { passive: false });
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
    /** Esc leaves, unless the pin holds; the left and right arrows go through the record and the scenes. */
    key(event) {
      if (event.key === "Escape" && !pinned) show(false);
      const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (by && !event.metaKey && !event.ctrlKey && !event.altKey) choose(VIEWS[(VIEWS.indexOf(view) + by + VIEWS.length) % VIEWS.length]);
    },
    turn,
    needle(down, pressed) { deep?.needle(down, false, pressed); },
    rest() { deep?.near(null); },
    along(place) { deep?.along?.(place); scenes?.along(place); },
    tint(colours, instant) { deep?.tint(colours, instant); scenes?.tint(colours, instant); },
    language() {
      root.setAttribute("aria-label", t()("restore"));
      for (const [node, key] of [[$("expand"), "immerse"], [$("mini-player"), "miniPlayer"], [pin, "keepOnTop"], [$("scenes"), "scenes"]]) node.setAttribute("aria-label", t()(key));
      name(poster, t()("makePoster"));
      for (const button of buttons) name(button, t()(LABELS[button.dataset.sceneButton]));
    },
  };
}
