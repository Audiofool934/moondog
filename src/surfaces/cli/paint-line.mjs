import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** The text cut or filled with spaces to exactly this many columns. */
export function fitLine(text, width) {
  const clipped = truncateToWidth(text, Math.max(1, width), "");
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

/** One line of the screen on the theme's own ground. */
export function paintLine(text, width, theme) {
  const line = fitLine(text, width);
  // NO_COLOR affects styling, not Pi's zero-width cursor marker or IME placement.
  return theme.plain ? line.replace(/\u001b\[[\d;:]*m/g, "") : theme.background(theme.text(line));
}
