// The page's own prints: a made-up listener's years as a poster, and the hills the page ends on. Both are drawn
// by the app's own modules, in the page's ink and in whatever colours the window above lends the page.
import { look, onLook } from "../app/renderer/halftone.mjs";
import { grooveColours } from "../app/renderer/mood.mjs";
import { playsBand, printPoster } from "../app/renderer/poster.mjs";
import { mountScenes } from "../app/renderer/scenes.mjs";

const YEARS = [["Northbound, 5 a.m.", "Delmar Frost"], ["Paper Lanterns", "Delmar Frost"], ["Cold Orchard", "Okara Strings"],
  ["First Snow", "Okara Strings"], ["Tidewater", "Salt Harbor"], ["Slow Static", "The Hollow Pines"], ["Pine Light", "The Hollow Pines"],
  ["Lanterns on the Water", "Juniper & Vale"], ["Low Tide", "The Hollow Pines"], ["Paper Boats", "Mira Lune"], ["Glass Summer", "Mira Lune"]];
// Eleven years of weeks: each has a season it leans to, and ordinary unevenness from week to week.
const weeks = (year) => Array.from({ length: 52 }, (_, week) => {
  const season = 1 + 0.75 * Math.cos((week / 52 - (year * 0.37 % 1)) * Math.PI * 2);
  return season * (0.55 + 0.45 * Math.abs(Math.sin(year * 12.9 + week * 78.2)));
});

const sheet = document.querySelector("[data-poster]");
function print() {
  const width = Math.round(sheet.clientWidth * (globalThis.devicePixelRatio || 1));
  if (!width) return;
  const { ink, ground, dark } = look();
  const style = getComputedStyle(document.documentElement);
  printPoster(sheet, {
    title: "2016 – 2026", line: "18,406 plays", made: "", ink, ground, dark,
    sans: style.getPropertyValue("--sans"), serif: style.getPropertyValue("--serif"),
    bands: YEARS.map((_, year) => playsBand(weeks(year), 1.6)),
    rows: YEARS.map(([title, by], year) => ({ mark: String(2016 + year), title, by })),
  }, { width });
}
let printed = 0;
new ResizeObserver(() => { cancelAnimationFrame(printed); printed = requestAnimationFrame(print); }).observe(sheet);
onLook(print);

// The hills are made when they come near the window's edge, and move only while they are in it.
const land = document.querySelector("[data-hills]");
let hills = null;
let palette = null;
const dark = matchMedia("(prefers-color-scheme: dark)");
const tint = () => hills?.tint(grooveColours(palette, dark.matches));
dark.addEventListener("change", tint);
new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting && !hills) {
    hills = mountScenes(land);
    if (!hills) { land.hidden = true; return; }
    tint();
    hills.open();
  }
  hills?.turn(entry.isIntersecting);
}, { rootMargin: "80px" }).observe(land);

/** The colours of the cover playing in the window above, as the page's light takes them. */
export function colourArt(next) {
  palette = next;
  tint();
}
