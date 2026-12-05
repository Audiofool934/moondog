// Puts a theme on the page: the tokens it sets over the window's own, and nothing for Light, Dark and System.
import { themeLook } from "../themes.mjs";

let worn = [];
export function wearTheme(appearance) {
  const { tokens } = themeLook(appearance);
  const root = document.documentElement;
  for (const name of worn) if (!(name in tokens)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
  worn = Object.keys(tokens);
}
