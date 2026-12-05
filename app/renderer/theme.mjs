// Puts a theme on the page: the tokens it sets over the window's own (nothing for Light, Dark and System), and how
// strongly the playing cover lights the window.
import { COVER_LIGHT, coverLight, themeLook } from "../themes.mjs";

let worn = [];
export function wearTheme(appearance) {
  const { tokens } = themeLook(appearance);
  const root = document.documentElement;
  for (const name of worn) if (!(name in tokens)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
  worn = Object.keys(tokens);
  // The cover's light over the window, as much of it as the listener wants.
  root.style.setProperty("--cover-light", String(COVER_LIGHT[coverLight(appearance?.cover)]));
}
