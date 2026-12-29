// The switch at the record's upper left corner for Settings › Appearance › Move with the music, where the grooves
// that move with it can be seen. It is there only where this Mac can hear the music. Until the listener has once chosen, it
// stands in view while music plays; after that it shows with the record's other corner buttons. When it has been
// turned on and nothing is heard from a song that plays, it says so once, since macOS gives silence and no reason.
import { motion } from "./music-motion.mjs";
import { name } from "./ui.mjs";

const CHOSEN = "moondog.room.motion";
const LISTENS_MS = 15_000;

export function createMotionSwitch({ button, t, store, playing, notice, music = motion, native = globalThis.window?.moondogApp }) {
  let on = native?.appearanceNow?.motion === true;
  let waiting = 0;
  let heard = false;
  music.draw((values) => { if (!values.quiet) heard = true; });

  function render() {
    button.setAttribute("aria-pressed", String(on));
    button.classList.toggle("invites", !on && !store.get(CHOSEN) && playing());
  }
  function listen() {
    clearTimeout(waiting);
    heard = false;
    if (on) waiting = setTimeout(() => { if (on && !heard && playing()) notice(t()("motionQuiet")); }, LISTENS_MS);
  }
  button.hidden = true;
  void music.available().then((can) => { button.hidden = !can || !native?.setAppearance; render(); });
  button.addEventListener("click", async () => {
    const before = on;
    on = !on;
    store.set(CHOSEN, "chosen");
    render();
    try {
      on = (await native.setAppearance({ motion: on })).motion === true;
      if (on !== before) listen();
    } catch {
      on = before;
      notice(t()("noticeFailed"));
    }
    render();
  });
  return {
    render,
    /** "on", "off", or "none" where the music can't be heard. */
    get state() { return button.hidden ? "none" : on ? "on" : "off"; },
    /** The choice as Settings made it. */
    set(next) { on = next === true; store.set(CHOSEN, "chosen"); render(); },
    language() { name(button, t()("motion")); },
  };
}
