// The page's own prints: posters of a made-up listener's years, a song and a playlist, the full window's scenes, and the
// hills the page ends on. All are drawn by the app's own modules, in the page's ink and in whatever colours the window
// above lends the page.
import { look, onLook } from "../app/renderer/halftone.mjs";
import { grooveColours } from "../app/renderer/mood.mjs";
import { motion } from "../app/renderer/music-motion.mjs";
import { playsBand, printPoster, songBand } from "../app/renderer/poster.mjs";
import { mountScenes } from "../app/renderer/scenes.mjs";
import { PICTURES, sleeveShape } from "../app/renderer/sleeves.mjs";
import moments from "./land.json";
import { EXCHANGES } from "./window/scene.mjs";

const YEARS = [["Northbound, 5 a.m.", "Delmar Frost"], ["Paper Lanterns", "Delmar Frost"], ["Cold Orchard", "Okara Strings"],
  ["First Snow", "Okara Strings"], ["Tidewater", "Salt Harbor"], ["Slow Static", "The Hollow Pines"], ["Pine Light", "The Hollow Pines"],
  ["Lanterns on the Water", "Juniper & Vale"], ["Low Tide", "The Hollow Pines"], ["Paper Boats", "Mira Lune"], ["Glass Summer", "Mira Lune"]];
// Eleven years of weeks: each has a season it leans to, and ordinary unevenness from week to week.
const weeks = (year) => Array.from({ length: 52 }, (_, week) => {
  const season = 1 + 0.75 * Math.cos((week / 52 - (year * 0.37 % 1)) * Math.PI * 2);
  return season * (0.55 + 0.45 * Math.abs(Math.sin(year * 12.9 + week * 78.2)));
});
// The scene's songs, the late train's first, as one playlist; and its train song's land, as land.json has it
// (song-land-data.mjs): twelve notes in fifths and the loudness of each moment, from 0 to 99.
const songs = EXCHANGES.toReversed().flatMap((exchange) => exchange.songs);
const train = songs[0];

const SHEETS = {
  years: () => ({
    title: "2016 – 2026", line: "18,406 plays",
    bands: YEARS.map((_, year) => playsBand(weeks(year), 1.6)),
    rows: YEARS.map(([title, by], year) => ({ mark: String(2016 + year), title, by })),
  }),
  song: () => ({
    title: train.title, line: `${train.artists[0]} · ${train.album}`,
    land: moments.map((moment) => ({ notes: moment.slice(0, 12).map((value) => value / 99), level: moment[12] / 99 })),
  }),
  playlist: () => ({
    title: "A late train home", line: `${songs.length} songs`,
    bands: songs.map(({ title, artists }) => songBand({ title, artist_credit: artists[0] })),
    rows: songs.map(({ title, artists }, index) => ({ mark: String(index + 1), title, by: artists[0] })),
  }),
};

// A sheet is printed when it comes near the window, and again when its size or the page's ink changes.
for (const sheet of document.querySelectorAll("[data-poster]")) {
  let near = false;
  let printed = 0;
  const print = () => {
    const width = Math.round(sheet.clientWidth * (globalThis.devicePixelRatio || 1));
    if (!near || !width) return;
    const { ink, ground, dark } = look();
    const style = getComputedStyle(document.documentElement);
    printPoster(sheet, { ...SHEETS[sheet.dataset.poster](), ink, ground, dark,
      sans: style.getPropertyValue("--sans"), serif: style.getPropertyValue("--serif") }, { width });
  };
  const soon = () => { cancelAnimationFrame(printed); printed = requestAnimationFrame(print); };
  new ResizeObserver(soon).observe(sheet);
  onLook(print);
  const watch = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    near = true;
    watch.disconnect();
    soon();
  }, { rootMargin: "600px" });
  watch.observe(sheet);
}

let palette = null;
const dark = matchMedia("(prefers-color-scheme: dark)");
const drawn = [];
const tint = () => { for (const scene of drawn) scene.tint(grooveColours(palette, dark.matches)); };
dark.addEventListener("change", tint);

// A scene is made when it comes near the window's edge, and moves only while it is in it.
function mountNear(canvas, { first, ready = () => {}, missing }) {
  let scenes = null;
  let near = false;
  // Off the screen a scene hears that it is quiet, once, and then nothing, or it would be drawn on while the music plays.
  let told = false;
  const sound = { draw: (fn) => motion.draw((values, now) => {
    if (near) fn(values, now);
    else if (!told) fn({ ...values, level: 0, quiet: true }, now);
    told = !near;
  }) };
  const watch = new IntersectionObserver(([entry]) => {
    near = entry.isIntersecting;
    if (near && !scenes) {
      scenes = mountScenes(canvas, { scene: first, sound });
      if (!scenes) { missing(); watch.disconnect(); return; }
      drawn.push(scenes);
      tint();
      ready(scenes);
      scenes.open();
    }
    scenes?.turn(near);
  }, { rootMargin: "80px" });
  watch.observe(canvas);
}

const land = document.querySelector("[data-hills]");
mountNear(land, { first: "hills", missing() { land.hidden = true; } });

// The full window's scenes, one at a time, with the song part of the way through. The names choose between them.
const FADE_MS = 600;
const gallery = document.querySelector("[data-scenes]");
const view = gallery.querySelector("[data-scene-view]");
const line = gallery.querySelector("[data-scene-line]");
const names = [...gallery.querySelectorAll("[data-scene]")];
let shown = null;
let changing = 0;
// The words for a scene are its button's own, after its name.
const describe = (button) => {
  const words = button.getAttribute("aria-label").split(": ")[1];
  line.textContent = `${words[0].toUpperCase()}${words.slice(1)}.`;
  view.setAttribute("aria-label", button.getAttribute("aria-label"));
};
gallery.hidden = false;
describe(names[0]);
mountNear(view, {
  first: names[0].dataset.scene,
  ready(scenes) {
    shown = scenes;
    scenes.along(0.44);
    const { kind, upright, numbers } = sleeveShape(train.album);
    scenes.sleeve({ picture: PICTURES.indexOf(kind), upright, numbers });
  },
  missing() { gallery.hidden = true; },
});
for (const button of names) {
  button.addEventListener("click", () => {
    if (!shown || button.getAttribute("aria-pressed") === "true") return;
    for (const each of names) each.setAttribute("aria-pressed", String(each === button));
    describe(button);
    view.classList.add("changing");
    clearTimeout(changing);
    changing = setTimeout(() => {
      shown.show(button.dataset.scene);
      shown.open();
      view.classList.remove("changing");
    }, FADE_MS);
  });
}

/** The colours of the cover playing in the window above, as the page's light takes them. */
export function colourArt(next) {
  palette = next;
  tint();
}
