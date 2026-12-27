// The full window's panel for adjusting what it shows, over the picture itself, so each choice is seen as it is made.
import { adjustable, STEPS } from "./visuals.mjs";
import { make, setIcon } from "./ui.mjs";

/**
 * `node` is the panel. `room` lends `view()`, the visual on show; `choose(id)`; `motion()`, "on", "off" or "none" where
 * this Mac can't hear the music; `title(visual)`, its name; and `onClose()`.
 */
export function createVisualPanel({ node, t, visuals, room }) {
  const say = (key, params) => t()(key, params);
  const button = (words, className, key, onClick) => {
    const made = make("button", className, words);
    made.type = "button";
    made.dataset.key = key;
    made.addEventListener("click", onClick);
    return made;
  };
  function steps(name, visual) {
    const field = make("div", "field-row");
    const label = make("p", "", say(`visual.${name}`));
    const row = make("div", "segments");
    row.setAttribute("role", "radiogroup");
    row.setAttribute("aria-label", label.textContent);
    const off = name === "answer" && room.motion() === "off";
    STEPS[name].forEach((step, at) => {
      const chosen = visual[name] === step;
      const segment = button(say(`visual.${name}.${at}`), "segment", `${name}:${at}`, () => { if (!chosen) visuals.adjust(visual.id, { [name]: step }); });
      segment.setAttribute("role", "radio");
      segment.setAttribute("aria-checked", String(chosen));
      segment.tabIndex = chosen ? 0 : -1;
      segment.disabled = off;
      row.append(segment);
    });
    field.append(label, row);
    if (off) field.append(make("p", "note", say("visualNeedsMotion", { motion: say("motion") })));
    return field;
  }
  function render() {
    if (node.hidden) return;
    const visual = visuals.get(room.view());
    const held = node.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const head = make("div", "panel-head");
    if (visual.mine) {
      const field = make("input", "panel-name");
      field.value = visual.name;
      field.maxLength = 40;
      field.dataset.key = "name";
      field.setAttribute("aria-label", say("visualName"));
      field.addEventListener("change", () => { visuals.rename(visual.id, field.value); render(); });
      head.append(field);
    } else head.append(make("h2", "", room.title(visual)));
    const close = button("", "tool", "close", () => room.onClose());
    const glyph = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    glyph.setAttribute("class", "icon");
    glyph.append(document.createElementNS("http://www.w3.org/2000/svg", "use"));
    close.append(glyph);
    setIcon(close, "close");
    close.setAttribute("aria-label", say("close"));
    head.append(close);
    const parts = [head, ...adjustable(visual.kind).filter((name) => name !== "answer" || room.motion() !== "none").map((name) => steps(name, visual))];
    if (visual.colour === "own" && visual.kind !== "record") {
      const well = make("label", "theme-well");
      const input = document.createElement("input");
      input.type = "color";
      input.value = visual.own;
      input.dataset.key = "own";
      // Drawn as it is picked. The panel isn't made again meanwhile, or the picker would close.
      input.addEventListener("input", () => { picking = true; visuals.adjust(visual.id, { own: input.value }); picking = false; });
      well.append(input, make("span", "", say("visualOwnColour")));
      parts.push(well);
    }
    const actions = make("div", "actions");
    if (visual.mine) actions.append(button(say("delete"), "button", "delete", () => { room.choose(visual.kind); visuals.remove(visual.id); }));
    else {
      if (visual.kind !== "record" && visuals.room) actions.append(button(say("visualKeep"), "button primary", "keep", () => {
        const copy = visuals.copy(visual.id, say("visualMine", { name: room.title(visual) }));
        if (copy) room.choose(copy);
      }));
      const back = button(say("visualRestore"), "button", "restore", () => visuals.restore(visual.id));
      back.disabled = !visuals.changed(visual.id);
      actions.append(back);
    }
    parts.push(actions);
    node.setAttribute("aria-label", say("visualAdjust"));
    node.replaceChildren(...parts);
    if (held) (node.querySelector(`[data-key="${CSS.escape(held)}"]:not(:disabled)`) ?? node).focus({ preventScroll: true });
  }
  let picking = false;
  // The arrows move along a row of choices or in the name; they don't change the scene from in here. Esc still leaves.
  node.addEventListener("keydown", (event) => {
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (event.key === "Enter" && event.target.matches(".panel-name")) event.target.blur();
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const row = step && event.target.closest('[role="radiogroup"]');
    if (!row) return;
    event.preventDefault();
    const key = [...row.children][[...row.children].indexOf(event.target) + step]?.dataset.key;
    if (!key) return;
    node.querySelector(`[data-key="${CSS.escape(key)}"]`).focus();
    document.activeElement.click();
  });
  visuals.onChange(() => { if (!picking) render(); });
  return { render };
}
