// The project page's script: the scene's light and music, and the copy button beside the install commands.
// The window's scene runs in its own frame (window/host.mjs).
import { startScreen } from "../app/renderer/halftone.mjs";
import { moodColours } from "../app/renderer/mood.mjs";
import { colourArt } from "./art.mjs";
import "./copy.mjs";
import { createHearing } from "./hearing.mjs";

// The cover that is playing lights the whole page, as it lights the window in the app: its colours, read
// in the frame, become the page's three faint fields, printed on the window's screen of dots, and change
// as the song does. The screen stands on the device's own pixels.
startScreen();
const mood = document.querySelector("[data-mood]");
const dark = matchMedia("(prefers-color-scheme: dark)");
let palette = null;
function paintMood() {
  moodColours(palette, dark.matches).forEach((colour, index) => mood.style.setProperty(`--mood-${index + 1}`, colour));
}
dark.addEventListener("change", paintMood);

// The scene's music. The frame says which song plays from when; the page plays it, because a page plays
// sound only after a click on it. It starts off, follows the scene while the window is on screen, and
// fades between songs. Further down, while the full window's scenes are on screen, the train song plays
// for them over and over, and they move with what the page hears of it (hearing.mjs).
const buttons = [...document.querySelectorAll("[data-sound]")];
const [button] = buttons;
const SCENES_SONG = "static/scene/last-tram-home.m4a";
let hearing = null;
let scenesInView = false;
let playingFor = null;
let context = null;
let on = false;
let inView = false;
let song = null;
const tracks = new Map();

// Sounds are loaded before they are needed, while the cover shows, so the ident comes the instant the arm is clicked.
const loaded = new Map();
function load(sound) {
  if (!loaded.has(sound)) {
    const audio = new Audio(sound);
    audio.preload = "auto";
    loaded.set(sound, audio);
  }
  return loaded.get(sound);
}
function trackFor(sound) {
  if (!tracks.has(sound)) {
    const audio = load(sound);
    const gain = context.createGain();
    gain.gain.value = 0;
    context.createMediaElementSource(audio).connect(gain).connect(context.destination);
    gain.connect(hearing.input);
    tracks.set(sound, { audio, gain, stop: 0 });
  }
  return tracks.get(sound);
}
function ramp(track, to, seconds) {
  const now = context.currentTime;
  track.gain.gain.cancelScheduledValues(now);
  track.gain.gain.setValueAtTime(track.gain.gain.value, now);
  track.gain.gain.linearRampToValueAtTime(to, now + seconds);
}
function follow() {
  if (!context) return;
  const heard = on && document.visibilityState === "visible";
  const place = heard && inView ? "window" : heard && scenesInView ? "scenes" : null;
  const wanted = place === "scenes" ? SCENES_SONG : place && song ? song.sound : null;
  hearing.listen(place === "scenes");
  for (const [sound, track] of tracks) {
    if (sound === wanted || track.audio.paused) continue;
    ramp(track, 0, 0.9);
    const stop = ++track.stop;
    setTimeout(() => { if (track.stop === stop) track.audio.pause(); }, 950);
  }
  if (!wanted) { playingFor = null; return; }
  const track = trackFor(wanted);
  track.stop += 1;
  // The one song both places play starts from its own place in each.
  if (playingFor !== place) track.audio.pause();
  playingFor = place;
  track.audio.loop = place === "scenes";
  // A song joined late starts where the scene is in it, faded in; one heard from its start, such as the
  // ident as the scene begins, comes in at once, with its first sound whole. A sound that played to its
  // end before, as the ident does on every play, starts again.
  let fadeIn = 1.2;
  if (track.audio.paused) {
    const at = place === "scenes" ? 0 : Math.max(0, (Date.now() - song.startedAt) / 1000);
    if (at >= (track.audio.duration || Infinity)) return;
    track.audio.currentTime = at;
    if (at < 0.25 && place === "window") fadeIn = 0.02;
    void track.audio.play().catch(() => {});
  }
  ramp(track, 1, fadeIn);
}

// Sound needs a click on the page, so it starts inside one. iPhone mutes web audio with its ringer
// unless the page says it plays music.
function setSound(next) {
  on = next;
  for (const each of buttons) each.setAttribute("aria-pressed", String(on));
  button.classList.remove("hint");
  if (on && navigator.audioSession) navigator.audioSession.type = "playback";
  context ??= new AudioContext();
  hearing ??= createHearing(context);
  void context.resume();
  follow();
}
for (const each of buttons) each.addEventListener("click", () => setSound(!on));

// The cover. The scene waits on the record until the visitor lets it begin, with sound, or chooses to
// watch without it; after a while on screen it begins on its own, silently, and the sound switch stands
// out until it is used. Then it plays on, again and again. The record doesn't answer the visitor's pointer: the
// scene's own pointer clicks the record's arm.
const frame = document.querySelector(".stage iframe");
const cover = document.querySelector("[data-cover]");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const WAIT_MS = 10_000;
let begun = false;
let waited = 0;
let waiting = null;
const toScene = (message) => frame.contentWindow?.postMessage({ source: "moondog-page", ...message }, location.origin);

function begin({ sound = false } = {}) {
  if (begun) return;
  begun = true;
  clearInterval(waiting);
  if (sound) setSound(true);
  cover.classList.add("leaving");
  setTimeout(() => { cover.hidden = true; }, 500);
  toScene({ start: true });
}
function ready() {
  if (begun) return toScene({ start: true });
  if (reduced) return begin();
  if (!cover.hidden) return;
  cover.hidden = false;
  waiting = setInterval(() => {
    if (inView && document.visibilityState === "visible") waited += 250;
    if (waited < WAIT_MS) return;
    begin();
    button.classList.add("hint");
  }, 250);
}
cover.addEventListener("click", (event) => begin({ sound: !event.target.closest("[data-silent]") }));

addEventListener("message", (event) => {
  if (event.origin !== location.origin || event.data?.source !== "moondog-scene") return;
  if (event.data.ready) { for (const sound of event.data.sounds ?? []) load(sound); ready(); }
  if ("mood" in event.data) { palette = event.data.mood; paintMood(); colourArt(palette); }
  if ("song" in event.data) { song = event.data.song; follow(); }
});
new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; follow(); }, { threshold: 0.35 }).observe(document.querySelector(".stage"));
new IntersectionObserver(([entry]) => { scenesInView = entry.isIntersecting; follow(); }, { threshold: 0.35 }).observe(document.querySelector("[data-scene-view]"));
document.addEventListener("visibilitychange", follow);
// The frame may have loaded first; it answers that it's ready.
toScene({ ask: true });

// The intro's button follows the visitor's system. Without this script the Mac's line shows, and the
// downloads below name every system. Phones and Chromebooks keep the Mac's line: none of them runs Moondog.
const system = (() => {
  const name = `${navigator.userAgentData?.platform ?? ""} ${navigator.userAgent}`;
  if (/Android|CrOS|iPhone|iPad/u.test(name)) return null;
  if (/Win/u.test(name)) return "windows";
  if (/Linux/u.test(name)) return "linux";
  return null;
})();
const line = system && document.querySelector(`.intro [data-platform="${system}"]`);
if (line) {
  for (const each of document.querySelectorAll(".intro [data-platform]")) each.hidden = each !== line;
}
