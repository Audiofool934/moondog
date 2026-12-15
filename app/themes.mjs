// The window's themes. A theme is two colours: the ground the window stands on and the ink it writes with.
// Every other tone (the sidebar, a raised sheet, a bubble) is mixed from those two, the same way for every
// theme, so a theme the listener makes agrees with itself as the built-in ones do. So are its greys: how strong
// the ink stands for secondary words, the faintest words and marks is worked out from what they must be read on. The main process reads
// this for the window's first colour and the system's light or dark; the page reads it to set its tokens.
// Light and Dark are the window's own tokens (app/renderer/tokens.css) and set nothing here.

/** The themes in the order Settings shows them. system, light and dark are the three Moondog always had. */
export const THEMES = [
  { id: "system" },
  { id: "light", scheme: "light", ground: "#F7F6F2", ink: "#1B1A17" },
  { id: "sepia", scheme: "light", ground: "#F2EADB", ink: "#33291E" },
  { id: "mist", scheme: "light", ground: "#EDF0F2", ink: "#1C232B" },
  { id: "dark", scheme: "dark", ground: "#141413", ink: "#EDEAE3" },
  { id: "graphite", scheme: "dark", ground: "#1F2022", ink: "#E7E8EA" },
  // Nord, the arctic palette by Arctic Ice Studio: its polar night under its snow storm.
  { id: "nord", scheme: "dark", ground: "#2E3440", ink: "#ECEFF4" },
  { id: "midnight", scheme: "dark", ground: "#0D1220", ink: "#DDE4F3" },
  { id: "forest", scheme: "dark", ground: "#0F1613", ink: "#DEE7DD" },
  { id: "custom" },
];
/**
 * How strongly the playing cover lights the window: its share of the light Moondog shows by default.
 * The order is the order Settings shows.
 */
export const COVER_LIGHT = { off: 0, soft: 0.5, normal: 1, strong: 1.7 };
export const coverLight = (value) => (value in COVER_LIGHT ? value : "normal");
/** The listener's own theme before they change it. */
export const CUSTOM_START = { ground: "#17131C", ink: "#EAE4F0" };

const HEX = /^#[0-9a-f]{6}$/iu;
const parts = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
const hex = (rgb) => `#${rgb.map((part) => Math.round(Math.min(255, Math.max(0, part))).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
const mix = (from, to, share) => hex(parts(from).map((part, at) => part + (parts(to)[at] - part) * share));
// How light a colour looks, 0 to 1, as the eye weighs red, green and blue.
const light = (colour) => { const [r, g, b] = parts(colour).map((part) => { const v = part / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

// The window prints its states as a fine screen of ink dots over a thin flat wash (app/renderer/tokens.css).
// These are the screen's numbers: the share of a tile its dots cover at tones 1 to 3, the ink in a dot, and the wash.
const SCREEN_COVER = [0.15, 0.278, 0.367];
const SCREEN_INK = { light: { dot: 0.18, flat: [0.013, 0.025, 0.034] }, dark: { dot: 0.16, flat: [0.016, 0.03, 0.042] } };
// The weakest a mark may stand in each scheme: tokens.css's own --a-mark.
const MARK = { light: 0.48, dark: 0.42 };
/**
 * How strong the ink must be for a theme's greys: secondary words (--a-2), the faintest words (--a-3) and marks
 * (--a-mark), each the weakest hundredth that can still be read on every ground it may stand on. Words need 4.5:1
 * and marks 3:1. The faintest words stand on the ground, on paper and on tone 1; secondary words also on the
 * bubble and on tone 3.
 */
export function inkStrengths({ ground, ink, surface, raised, bubble, dark }) {
  const { dot, flat } = SCREEN_INK[dark ? "dark" : "light"];
  const over = (under, share) => mix(under, ink, share);
  // The mean of a tone on a ground, as the eye sees the screen from reading distance.
  const tone = (under, at) => over(under, flat[at] + dot * SCREEN_COVER[at]);
  const least = (grounds, ratio, from = 30) => {
    for (let step = from; step < 100; step += 1) if (grounds.every((under) => contrast(over(under, step / 100), under) >= ratio)) return step;
    return 100;
  };
  const faint = least([ground, surface, raised, tone(ground, 0), tone(raised, 0)], 4.5);
  const second = Math.max(faint + 8, least([ground, surface, raised, bubble, tone(ground, 2), tone(raised, 2)], 4.5));
  const mark = Math.max(Math.round(MARK[dark ? "dark" : "light"] * 100), least([ground, surface, raised], 3));
  const said = (step) => (step / 100).toFixed(2);
  return { "--a-2": said(second), "--a-3": said(faint), "--a-mark": said(mark) };
}

/** A choice as it is kept: a known theme, and the listener's two colours when they have set them. */
export function themeChoice(value) {
  const theme = THEMES.some((each) => each.id === value?.theme) ? value.theme : "system";
  const custom = HEX.test(value?.custom?.ground ?? "") && HEX.test(value?.custom?.ink ?? "")
    ? { ground: value.custom.ground.toUpperCase(), ink: value.custom.ink.toUpperCase() } : null;
  return { theme, ...(custom ? { custom } : {}) };
}

/**
 * What a choice means for the window: scheme is light, dark or system, and tokens holds the colours the page sets
 * over its own (none for System, Light and Dark). An ink too close to its ground is moved away from it until
 * words can be read, so no pair of colours makes a window nobody can use.
 */
export function themeLook(choice) {
  const { theme, custom } = themeChoice(choice);
  const known = THEMES.find((each) => each.id === theme);
  if (theme === "system") return { scheme: "system", ground: null, tokens: {} };
  if (theme === "light" || theme === "dark") return { scheme: theme, ground: known.ground, tokens: {} };
  const { ground } = theme === "custom" ? custom ?? CUSTOM_START : known;
  let { ink } = theme === "custom" ? custom ?? CUSTOM_START : known;
  const dark = light(ground) < 0.2;
  for (let step = 0; step < 20 && contrast(ink, ground) < 7; step += 1) ink = mix(ink, dark ? "#FFFFFF" : "#000000", 0.12);
  const tokens = dark
    ? { "--side": mix(ground, "#000000", 0.24), "--surface": mix(ground, ink, 0.045), "--raised": mix(ground, ink, 0.07), "--bubble": mix(ground, ink, 0.09) }
    : { "--side": mix(ground, ink, 0.03), "--surface": mix(ground, "#FFFFFF", 0.9), "--raised": mix(ground, "#FFFFFF", 0.9), "--bubble": mix(ground, ink, 0.055) };
  const strengths = inkStrengths({ ground, ink, surface: tokens["--surface"], raised: tokens["--raised"], bubble: tokens["--bubble"], dark });
  return { scheme: dark ? "dark" : "light", ground, tokens: { "--ink-rgb": parts(ink).join(" "), "--canvas": ground, ...tokens, ...strengths } };
}
