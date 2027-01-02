// A development stand-in for the core, on the same message protocol, so every state the window can
// draw can be drawn on demand: no model, no music service, and none of the listener's own data.
// Not packaged (pack.mjs names the files it ships). Run it with `npm run harness` from app/.

const channel = new MessageChannel();
const core = channel.port1;
// The page keeps the port from the first "moondog-room" message. Module scripts run before
// DOMContentLoaded, so announcing then lands after the page listens.
const announce = () => window.postMessage("moondog-room", "*", [channel.port2]);
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", announce, { once: true });
else announce();
// One run must not inherit another's panel widths or folded panels.
try {
  localStorage.clear();
  const priorView = process.env.MOONDOG_HARNESS_PRIOR_VIEW;
  if (priorView) localStorage.setItem("moondog.library.view", priorView);
} catch { /* A private window starts empty anyway. */ }
// Previews play through an Audio element; this one plays silence, 30 seconds long, so the preview player can be seen.
class FakeAudio extends EventTarget {
  constructor() { super(); this.paused = true; this.currentTime = 0; this.duration = 30; this.ended = false; this.preload = "auto"; this.src = ""; }
  play() { this.paused = false; this.currentTime = 11; queueMicrotask(() => this.dispatchEvent(new Event("playing"))); return Promise.resolve(); }
  pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
  load() {}
  removeAttribute(name) { if (name === "src") this.src = ""; }
}
window.Audio = FakeAudio;
// The real preload's bridge, minus what needs the main process: dialogs answer "nothing", and so do menus, except in
// a window shown to try by hand, where harness.mjs opens real ones.
const { ipcRenderer } = require("electron");
const handsOn = process.env.MOONDOG_HARNESS_SHOW === "1";
window.moondogApp = { platform: process.env.MOONDOG_HARNESS_PLATFORM || process.platform,
  pathForFile: () => null, onCommand() {}, setLanguage() {}, setBusy() {}, setPlayback() {},
  showMenu: handsOn ? (items, at) => ipcRenderer.invoke("harness-menu", { items, ...(at ?? {}) }) : async () => null,
  confirm: async () => false, ask: async () => ({ confirmed: false, checked: false }), chooseFile: async () => null, chooseFolder: async () => null,
  exportPlaylistFiles: async () => {}, version: async () => "0.2.0-beta.1" };
// A newer Moondog, as the main process reports one; the states below push it.
const updateListeners = [];
const setUpdate = (update) => updateListeners.forEach((listener) => listener(update));
Object.assign(window.moondogApp, { updateState: async () => null, onUpdate: (listener) => updateListeners.push(listener), installUpdate() {} });
// The update channel as the main process keeps it, and what a check from Settings finds.
const updateChannel = { enabled: true, beta: false, finds: "current" };
Object.assign(window.moondogApp, {
  updateChannel: async () => ({ enabled: updateChannel.enabled, beta: updateChannel.beta }),
  setUpdateChannel: async (beta) => { updateChannel.beta = beta; return { enabled: true, beta }; },
  checkUpdate: async () => updateChannel.finds,
});
// The iPhone's way in, as app/phone.mjs reports it. Its code is a made-up pattern that no camera reads.
const fakeCode = Array.from({ length: 35 }, (_, y) => Array.from({ length: 35 }, (_, x) => {
  for (const [left, top] of [[1, 1], [27, 1], [1, 27]]) {
    const ring = Math.max(Math.abs(x - left - 3), Math.abs(y - top - 3));
    if (ring <= 4) return ring === 3 || ring <= 1 ? "1" : "0";
  }
  return x && y && x < 34 && y < 34 && (x * 7 + y * 13 + x * y * 5) % 11 < 5 ? "1" : "0";
}).join(""));
const phone = { state: { on: false, paired: false, phase: "off", problem: null, link: null, code: null, connected: false }, listeners: [] };
const setPhone = (next) => { phone.state = { ...phone.state, ...next }; phone.listeners.forEach((listener) => listener(phone.state)); return phone.state; };
const phoneReady = { on: true, phase: "ready", link: "moondog://pair?host=100.100.0.1&key=fictional", code: fakeCode };
Object.assign(window.moondogApp, { phone: async () => phone.state, onPhone: (listener) => phone.listeners.push(listener), retryPhone: async () => phone.state,
  renewPhone: async () => setPhone({ ...phoneReady, paired: false, connected: false }),
  setPhone: async (on) => setPhone(on ? phoneReady : { on: false, phase: "off", link: null, code: null, connected: false }) });
// The window's look as the main process keeps it. The harness sets the theme itself, so a choice here only shows.
let appearance = { theme: process.env.MOONDOG_HARNESS_THEME || "system", cover: process.env.MOONDOG_HARNESS_COVER || "normal", icon: "light" };
Object.assign(window.moondogApp, { appearanceNow: appearance, appearance: async () => appearance,
  // A theme chosen in Settings takes its scheme with it, as the main process sets it.
  setAppearance: async (choice) => { appearance = { ...appearance, ...choice }; await ipcRenderer.invoke("harness-appearance", appearance).catch(() => {}); return appearance; } });
// A stand-in for the Apple Music helper. It says it can play whole songs only in the state that asks
// it to, as the real one does once MusicKit is enabled for the app, and plays them silently.
const music = { whole: false, listeners: [], playing: null };
const WHOLE = ["Pink Moon", "Place to Be", "Road"];
const musicState = () => music.listeners.forEach((listener) => listener({ type: "state", token: music.playing.token, status: music.playing.status, positionMs: music.playing.positionMs,
  index: music.playing.index, song: { title: WHOLE[music.playing.index], artist: "Nick Drake", album: "Pink Moon", durationMs: 124_000 } }));
window.moondogApp.appleMusic = async (command) => {
  if (command.type === "check" || command.type === "authorize") return music.whole ? { authorization: "authorized", canPlay: true } : { authorization: "notDetermined", canPlay: false };
  if (!music.whole) return { error: "unavailable" };
  if (command.type === "play") music.playing = { index: command.start ?? 0, status: "playing", positionMs: 47_000, token: command.token };
  if (!music.playing) return {};
  if (command.type === "pause") music.playing.status = "paused";
  if (command.type === "resume") music.playing.status = "playing";
  if (command.type === "next") music.playing = { ...music.playing, index: Math.min(WHOLE.length - 1, music.playing.index + 1), positionMs: 0 };
  if (command.type === "seek") music.playing.positionMs = command.ms;
  if (command.type === "stop") music.playing.status = "stopped";
  setTimeout(musicState, 30);
  return {};
};
window.moondogApp.onAppleMusic = (listener) => music.listeners.push(listener);
// The music as the helper hears it, for the drawings that move with it.
// With MOONDOG_HARNESS_HEARS=1 the Mac can hear it, and the record's switch for it is there.
const soundListeners = [];
window.moondogApp.hearsMusic = async () => process.env.MOONDOG_HARNESS_HEARS === "1";
window.moondogApp.onSound = (listener) => soundListeners.push(listener);
const hear = (sound) => soundListeners.forEach((listener) => listener({ type: "sound", ...sound }));

// Covers are drawn, not fetched: the page allows data: images and the harness needs no network.
const cover = ([a, b, c], shape) => `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><defs>` +
  `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>` +
  `<rect width="600" height="600" fill="url(#g)"/>${shape(c)}</svg>`)}`;
const COVERS = [
  cover(["#0f1d33", "#3d5a80", "#e0b45c"], (c) => `<circle cx="420" cy="170" r="92" fill="${c}" opacity=".92"/><rect y="430" width="600" height="170" fill="#08111f" opacity=".55"/>`),
  cover(["#1b3a4b", "#65909a", "#f2efe6"], (c) => `<rect x="0" y="250" width="120" height="350" fill="#0a1820" opacity=".92"/><rect x="120" y="170" width="110" height="430" fill="#0a1820" opacity=".92"/><rect x="230" y="300" width="90" height="300" fill="#0a1820" opacity=".92"/><rect x="320" y="120" width="130" height="480" fill="#0a1820" opacity=".92"/><rect x="450" y="220" width="150" height="380" fill="#0a1820" opacity=".92"/><rect x="14" y="272" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="14" y="310" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="14" y="348" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="14" y="386" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="14" y="424" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="40" y="272" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="40" y="310" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="40" y="348" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="40" y="386" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="40" y="424" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="66" y="272" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="66" y="310" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="66" y="348" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="66" y="386" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="66" y="424" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="134" y="192" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="134" y="230" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="134" y="268" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="134" y="306" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="134" y="344" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="134" y="382" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="134" y="420" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="160" y="192" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="160" y="230" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="160" y="268" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="160" y="306" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="160" y="344" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="160" y="382" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="160" y="420" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="186" y="192" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="186" y="230" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="186" y="268" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="186" y="306" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="186" y="344" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="186" y="382" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="186" y="420" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="244" y="322" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="244" y="360" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="244" y="398" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="270" y="322" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="270" y="360" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="270" y="398" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="334" y="142" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="334" y="180" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="334" y="218" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="334" y="256" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="334" y="294" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="334" y="332" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="334" y="370" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="334" y="408" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="360" y="142" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="360" y="180" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="360" y="218" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="360" y="256" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="360" y="294" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="360" y="332" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="360" y="370" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="360" y="408" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="386" y="142" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="386" y="180" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="386" y="218" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="386" y="256" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="386" y="294" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="386" y="332" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="386" y="370" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="386" y="408" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="412" y="142" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="412" y="180" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="412" y="218" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="412" y="256" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="412" y="294" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="412" y="332" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="412" y="370" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="412" y="408" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="464" y="242" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="464" y="280" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="464" y="318" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="464" y="356" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="464" y="394" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="490" y="242" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="490" y="280" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="490" y="318" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="490" y="356" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="490" y="394" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="516" y="242" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="516" y="280" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="516" y="318" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="516" y="356" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="516" y="394" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="542" y="242" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="542" y="280" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="542" y="318" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="542" y="356" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="542" y="394" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="568" y="242" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="568" y="280" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="568" y="318" width="12" height="18" fill="${c}" opacity="0.15"/><rect x="568" y="356" width="12" height="18" fill="${c}" opacity="0.9"/><rect x="568" y="394" width="12" height="18" fill="${c}" opacity="0.9"/><rect y="470" width="600" height="130" fill="#0a1820"/><path d="M300 470 l10 -70 l12 0 l8 70 Z M306 388 a10 10 0 1 0 20 0 a10 10 0 1 0 -20 0" fill="${c}" opacity=".85"/><text x="40" y="560" font-family="Helvetica" font-size="44" fill="${c}">kind of blue</text>`),
  cover(["#5b2a1d", "#d1813f", "#fbe3c4"], (c) => `<circle cx="300" cy="300" r="190" fill="none" stroke="${c}" stroke-width="40" opacity=".5"/><circle cx="300" cy="300" r="60" fill="${c}"/>`),
  cover(["#20172e", "#6b4f8c", "#f6c6d6"], (c) => `<path d="M0 420 Q150 300 300 420 T600 420 V600 H0Z" fill="${c}" opacity=".7"/>`),
  cover(["#2f3a1f", "#8a9a5b", "#f4f1de"], (c) => `<rect x="160" y="120" width="280" height="360" fill="${c}" opacity=".85"/><rect x="200" y="160" width="200" height="200" fill="#2f3a1f"/>`),
  cover(["#111111", "#3a3a3a", "#d8d2c4"], (c) => `<circle cx="300" cy="300" r="210" fill="none" stroke="${c}" stroke-width="2"/><circle cx="300" cy="300" r="170" fill="none" stroke="${c}" stroke-width="2"/><circle cx="300" cy="300" r="130" fill="none" stroke="${c}" stroke-width="2"/>`),
];
const TRACKS = [
  { title: "Moondance", artists: ["Van Morrison"], album: "Moondance", durationMs: 273_000 },
  { title: "Blue in Green", artists: ["Miles Davis", "Bill Evans"], album: "Kind of Blue", durationMs: 337_000 },
  { title: "Harvest Moon", artists: ["Neil Young"], album: "Harvest Moon", durationMs: 303_000 },
  { title: "Pink Moon", artists: ["Nick Drake"], album: "Pink Moon", durationMs: 124_000 },
  { title: "Moonlight Mile", artists: ["The Rolling Stones"], album: "Sticky Fingers", durationMs: 356_000 },
  { title: "Clair de lune", artists: ["Claude Debussy", "Alexis Weissenberg"], album: "Suite bergamasque", durationMs: 301_000 },
].map((track, index) => ({ ...track, keepRef: `harness:${index}`, image: COVERS[index], link: `https://open.spotify.com/track/harness${index}` }));

const day = (days, hour) => new Date(new Date().setHours(hour, 0, 0, 0) - days * 86_400_000).toISOString();
const SESSIONS = [
  { id: "s1", title: "Records for a late train home", updatedAt: day(0, 9), pinned: true, folderId: null },
  { id: "s2", title: "Something quiet for a long mix", updatedAt: day(0, 8), pinned: false, folderId: null },
  { id: "s3", title: "What did I play in March?", updatedAt: day(1, 21), pinned: false, folderId: "f1" },
  { id: "s4", title: "Brass that doesn't shout", updatedAt: day(2, 14), pinned: false, folderId: "f1" },
  { id: "s5", title: "A walk home in the rain", updatedAt: day(3, 19), pinned: false, folderId: null },
  { id: "s6", title: "给我来一首，灰色轨迹", updatedAt: day(4, 11), pinned: false, folderId: null },
  { id: "s7", title: "Songs with a dog in them", updatedAt: day(12, 11), pinned: false, folderId: null },
  { id: "s8", title: "Play John Denver's original recordings", updatedAt: day(20, 11), pinned: false, folderId: null },
  { id: "s9", title: "Country roads, but not that one", updatedAt: day(31, 11), pinned: false, folderId: null },
];
const FOLDERS = [{ id: "f1", name: "Archive questions", position: 0 }];
const LOCALES = [["en", "English", "English"], ["zh", "Chinese (Simplified)", "简体中文"], ["zh-Hant", "Chinese (Traditional)", "繁體中文"],
  ["ja", "Japanese", "日本語"], ["ko", "Korean", "한국어"], ["es", "Spanish", "Español"], ["fr", "French", "Français"], ["de", "German", "Deutsch"],
  ["pt", "Portuguese (Brazil)", "Português (Brasil)"], ["it", "Italian", "Italiano"]].map(([code, name, nativeName]) => ({ code, name, nativeName }));
const LOCALE = new URLSearchParams(location.search).get("locale") || "en";
const STATUS = {
  locale: LOCALE, locales: LOCALES,
  model: { state: "configured", provider: "anthropic", model: "claude-sonnet-5-5", effort: "medium", thinking: "medium", effortLevels: ["low", "medium", "high", "xhigh", "max"], reason: null },
  spotify: "ready", spotifyAccount: { state: "ready", clientId: true }, playbackService: "spotify", memory: "ready", firstRun: null,
  generation: null,
  onAir: null,
};
// Stable Audio 3's downloads as the core's setup reports them: Medium on this Mac and in use, unless a
// state says otherwise. Sizes are the real ones, the shared text encoder counted in each model.
const MANAGED = "/Users/example/Library/Application Support/Moondog/stable-audio-3/mlx";
const MODEL_BYTES = { medium: 5_179_055_990, "small-music": 1_704_727_702 };
const models = (medium, small, partial = 0.31) => Object.fromEntries([["medium", medium], ["small-music", small]].map(([id, state]) =>
  [id, { state, bytes: state === "ready" ? MODEL_BYTES[id] : state === "partial" ? Math.round(MODEL_BYTES[id] * partial) : 0, total: MODEL_BYTES[id] }]));
const setupOf = ({ medium = "ready", small = "absent", accepted = true, job = null, partial } = {}) => ({ supported: true,
  root: "/Users/example/Library/Application Support/Moondog/stable-audio-3", licenses: { accepted, at: accepted ? "2026-10-30T09:00:00.000Z" : null },
  job, models: models(medium, small, partial), base: { uv: "ready", code: "ready", python: "ready" } });
const generationOf = ({ setup = setupOf(), enabled = true, model = "medium" } = {}) => {
  const install = setup.models[model]?.state === "ready" ? "ready" : "missing";
  return { state: !enabled ? "off" : install, enabled, install, missing: null, path: MANAGED, source: "managed", model, managed: true, setup };
};
STATUS.generation = generationOf();
// Nothing downloaded yet and the licenses not agreed to; the default folder is empty too.
const NONE = () => ({ ...generationOf({ setup: setupOf({ medium: "absent", accepted: false }) }), source: "default", managed: false,
  path: "/Users/example/Developer/stable-audio-3/optimized/mlx" });
const OFFLINE = { ...STATUS, model: { state: "offline", provider: null, model: null, effort: null, effortLevels: [], reason: null },
  spotify: "unavailable", spotifyAccount: { state: "unavailable", clientId: true } };
// The one-time first run, as the core reports it: over once a service is saved and a model answers.
const over = (run) => (run?.needed && run.service && run.model ? { ...run, needed: false } : run);

const REPLY = [
  "Three from the stretch you keep coming back to, and one that returned after a long quiet.",
  "",
  "Your last month leans on **late-night records made in one room**, with the tape hiss left in. You played *Kind of Blue* four times, always after eleven.",
  "",
  "- **Blue in Green**: the one you replay at 1:12",
  "- **Harvest Moon**: twice back to back on the 14th",
  "- **Pink Moon**: back after seven quiet months",
  "",
  "I read that as an appetite for space more than for a genre. That is my reading, not something your history says outright.",
].join("\n");
const SHORT = "Starting *Moondance* now, then Blue in Green and Harvest Moon in the queue.";
// What an imported profile reads like: the longest reply the room has to hold under the record.
const PROFILE = [
  "Here is how your listening reads after the import: **41,208 plays from 2014 to 2026**.",
  "",
  "**What lasts.** Late-night records made in one room: Van Morrison, Nick Drake, Miles Davis. They come back every autumn, and you rarely skip them.",
  "",
  "**What you are into now.** Since August, more piano and fewer voices: Bill Evans, Keith Jarrett, and two Ryuichi Sakamoto albums you played start to finish.",
  "",
  "**What your collection holds.** 3,114 artists. A long tail of Cantonese classics, mostly on Sunday mornings, and folk from the early seventies.",
  "",
  "- **Most returned to**: *Kind of Blue*, *Pink Moon*, *Astral Weeks*",
  "- **Played once and kept**: *Hejira*, *Spirit of Eden*",
  "- **Time of day**: two thirds after nine in the evening",
  "",
  "What I can't tell from history: why these records matter to you, or where you listen. That stays unknown until you tell me.",
].join("\n");
// A reply that searched the web: the source list the core appends, with plain http:// pages among https:// ones.
const SOURCES = [
  "*Pink Moon* was recorded in two late-night sessions: Nick Drake, his guitar, and one piano overdub.",
  "",
  "### Public web sources (Brave Search)",
  "",
  "- [Pink Moon at fifty: the night sessions](<https://example.org/pink-moon-at-fifty>) - source date: 2022-02-25 - retrieved: 2026-10-26",
  "- [\\[Interview\\] The engineer who recorded Pink Moon](<http://example.com/s?__biz=MzY4MTI0NjU5MA==&mid=2247483923&idx=1>) - source date: 2026-09-02 - retrieved: 2026-10-26",
  "- [Nick Drake - millions of lossless tracks, new songs and hits every day!](<http://example.net/n/singer/0003yiXu3FA4pc>) - retrieved: 2026-10-26",
].join("\n");
// Scrolls the conversation up from the latest words by `by` points (or to the top), once it is drawn.
function scrollUp(by) {
  setTimeout(() => {
    const scroll = document.querySelector("[data-scroll]");
    scroll.scrollTop = by === "top" ? 0 : scroll.scrollHeight - scroll.clientHeight - by;
  }, 150);
}
const LONG_TURNS = [
  ["Play something for a late train home", SHORT],
  ["Why that one?", "It sits where your night listening lives: warm, unhurried, a voice close to the microphone. You played Van Morrison eleven times this autumn, mostly after ten."],
  ["What did I play most in March?", REPLY],
  ["Make it quieter", "Moving to *Pink Moon*. Nick Drake keeps the warmth with almost no drums.\n\n> Saturday sun came early one morning\n\nThat line is the whole record in one breath."],
  ["Remember that I don't like live recordings", "Got it. I'll leave live recordings out from now on, unless you ask for one."],
  ["Queue three more like this", "Queued:\n\n1. **Clair de lune**: Alexis Weissenberg\n2. **Moonlight Mile**: The Rolling Stones\n3. **Harvest Moon**: Neil Young\n\nThe mix: 2 you know well, 1 new to you."],
];

// The status the stand-in core last announced, so a settings refresh answers with the same one.
let status = STATUS;
// Models: where they come from, what each offers, and the menu's list with its default.
const PROVIDERS = [
  { id: "openai", name: "OpenAI", signedIn: false, signIn: "api_key", chatgpt: true },
  { id: "anthropic", name: "Anthropic", signedIn: true, signIn: "api_key", source: "saved" },
  { id: "google", name: "Google", signedIn: false, signIn: "api_key" },
  { id: "xai", name: "xAI", signedIn: false, signIn: "api_key" },
  { id: "deepseek", name: "DeepSeek", signedIn: true, signIn: "api_key", source: "saved" },
  { id: "endpoint-home", name: "Home server", signedIn: true, signIn: "endpoint", source: "saved",
    endpoint: { format: "openai", baseUrl: "http://localhost:11434/v1", keySaved: false, models: ["qwen3:32b", "gemma-4-31b-it"] } },
  // The other providers that take a key, without one yet: marked more, they wait under one folded row.
  { id: "moonshotai", name: "Moonshot AI (Kimi)", signedIn: false, signIn: "api_key", more: true },
  { id: "moonshotai-cn", name: "Moonshot AI China (Kimi)", signedIn: false, signIn: "api_key", more: true },
  { id: "openrouter", name: "OpenRouter", signedIn: false, signIn: "api_key", more: true },
  { id: "zai", name: "Z.AI (GLM API)", signedIn: false, signIn: "api_key", more: true },
];
// The providers every install lists up front, as FEATURED in src/runtime/pi/model-settings.mjs.
const FEATURED = ["openai", "anthropic", "google", "xai"];
const PROVIDER_MODELS = {
  anthropic: [["claude-opus-5-5", "Claude Opus 5.5"], ["claude-sonnet-5-5", "Claude Sonnet 5.5"], ["claude-haiku-5-5", "Claude Haiku 5.5"]],
  deepseek: [["deepseek-flash", "DeepSeek V4.1 Flash"], ["deepseek-v4-pro", "DeepSeek V4 Pro"]],
  "endpoint-home": [["qwen3:32b", "qwen3:32b"], ["gemma-4-31b-it", "Gemma 4 31B IT"]],
  moonshotai: [["kimi-k3", "Kimi K3"], ["kimi-k3.1-pro", "Kimi K3.1 Pro"]],
  "moonshotai-cn": [["kimi-k3", "Kimi K3"], ["kimi-k3.1-pro", "Kimi K3.1 Pro"]],
  openrouter: [["anthropic/claude-sonnet-5.5", "Anthropic: Claude Sonnet 5.5"], ["deepseek/deepseek-flash", "DeepSeek: DeepSeek V4.1 Flash"]],
  zai: [["glm-5.3", "GLM-5.3"], ["glm-5.3-flash", "GLM-5.3-Flash"]],
};
// A first-run state signs out of them all, and then signs in to them for real.
let providers = PROVIDERS;
let signingIn = null;
const providerName = (id) => PROVIDERS.find((provider) => provider.id === id)?.name ?? id;
const modelName = (provider, model) => PROVIDER_MODELS[provider]?.find(([id]) => id === model)?.[1] ?? model;
let listed = [["anthropic", "claude-sonnet-5-5"], ["anthropic", "claude-opus-5-5"], ["deepseek", "deepseek-flash"], ["endpoint-home", "qwen3:32b"]];
let defaultModel = { provider: "anthropic", model: "claude-sonnet-5-5", effort: "medium" };
const sendList = () => send({ type: "model-list",
  models: listed.map(([provider, model]) => ({ provider, model, name: modelName(provider, model), providerName: providerName(provider), ready: true, reasoning: provider !== "endpoint-home", vision: provider === "anthropic" })),
  default: { ...defaultModel, effort: defaultModel.effort ?? null, reasoning: true, thinking: defaultModel.provider === "deepseek" && defaultModel.effort === "medium" ? "low" : defaultModel.effort ?? null } });
// What each model is for: vision on auto follows a chat model that sees images; web search lists its services.
let roleChoices = { vision: null, web_search: null };
const describe = ({ provider, model }) => ({ provider, model, name: modelName(provider, model), providerName: providerName(provider), known: true, vision: provider === "anthropic" });
const sendRoles = () => send({ type: "model-roles", roles: [
  { id: "chat", kind: "model", state: "enabled", choice: describe(defaultModel) },
  { id: "vision", kind: "model", state: "enabled", input: "image", choice: roleChoices.vision && describe(roleChoices.vision),
    auto: defaultModel.provider === "anthropic" ? describe(defaultModel) : null },
  { id: "web_search", kind: "service", state: "enabled", choice: roleChoices.web_search, search: roleChoices.web_search?.service === "brave" ? "brave" : "deepseek", read: "deepseek",
    services: [{ id: "deepseek", provider: "deepseek", name: "DeepSeek", ready: true, search: true, read: true },
      { id: "brave", provider: "brave", name: "Brave Search", ready: true, search: true, read: false },
      { id: "codex", provider: "codex_cli", name: "Codex CLI", ready: false, search: false, read: false }] },
  { id: "audio", kind: "model", state: "planned", input: "audio", choice: null },
] });
// What Check again finds: NetEase ready, unless a state says otherwise.
let neteaseCheck = { netease: "ready" };
const previewKeeps = new Map();
const send = (message) => {
  if (message.type === "preview" || message.type === "preview-enqueue") {
    for (const track of message.tracks ?? [message.track]) {
      if (!track) continue;
      const madeId = track.generated && track.media_url.split("/").at(-1);
      track.keepRef = madeId ? `made:${madeId}` : `preview:${track.title}:${track.artist_credit}`;
      previewKeeps.set(track.keepRef, { kind: madeId ? "made" : "song", title: track.title, artist_credit: madeId ? "Moondog" : track.artist_credit,
        ...(madeId ? { made_id: madeId, audio_kept: true } : {}), refs: {} });
    }
  }
  if (message.type === "ready" || message.type === "status") status = { ...status, ...Object.fromEntries(Object.keys(STATUS).map((key) => [key, message[key] ?? status[key]])) };
  core.postMessage(message);
};
// The conversation on screen, so Branch can go on from one of its replies.
let shown = [];
// Messages sent while a reply runs wait their turn, as the room keeps them: a posed reply counts as running.
let answering = false;
let queued = [];
const sendQueued = () => send({ type: "queued", session: null, items: queued.map(({ id, text }) => ({ id, text, images: [] })) });
function ready(extra = {}) {
  shown = extra.transcript ?? [];
  answering = Boolean(extra.live);
  queued = (extra.queued ?? []).map(({ id, text }) => ({ id, text }));
  send({ type: "ready", ...STATUS, sessions: SESSIONS, folders: FOLDERS, current: "s1", running: [], transcript: [], ...extra });
  sendLibrary();
}

// The listener's library, as the room sends it: Saved, folders inside folders, and playlists that hold songs
// and Moondog's tracks side by side. Edits change it as the core would, so the sidebar and the room can be tried.
const MADE_IDS = ["6f1c1b2e-3c4d-4e5f-8a9b-0c1d2e3f4a5b", "7a2d3c4e-5f60-4a71-9b82-1c2d3e4f5a6b", "8b3e4d5f-6a71-4b82-8c93-2d3e4f5a6b7c"];
const song = (index, id) => ({ id, kind: "song", title: TRACKS[index].title, artist_credit: TRACKS[index].artists.join(", "), album: TRACKS[index].album,
  refs: { artwork_url: COVERS[index] }, added_by: "listener", added_at: "2026-11-02T21:00:00.000Z" });
const made = (index, id, title, kept = true) => ({ id, kind: "made", title, artist_credit: "Moondog", made_id: MADE_IDS[index], refs: {}, audio_kept: kept,
  added_by: "listener", added_at: "2026-11-02T21:00:00.000Z" });
const LIBRARY = {
  folders: [
    { id: "lf1", parentId: null, name: "Moods", position: 0 },
    { id: "lf2", parentId: "lf1", name: "After dark", position: 1 },
    { id: "lf3", parentId: null, name: "Work", position: 2 },
  ],
  playlists: {
    saved: { id: "saved", folderId: null, name: "Saved", origin: "listener", saved: true, position: -1,
      entries: [made(0, "e1", "Late window light"), song(3, "e2"), song(1, "e3"), song(5, "e4")] },
    lp1: { id: "lp1", folderId: "lf2", name: "Rainy Tuesday", origin: "listener", position: 0,
      entries: [song(1, "e5"), made(1, "e6", "Tide glass"), song(3, "e7"), song(0, "e8"), made(2, "e9", "Paper lanterns", false), song(4, "e10")] },
    lp2: { id: "lp2", folderId: "lf1", name: "Sunday kitchen", origin: "moondog", position: 0, entries: [song(0, "e11"), song(2, "e12"), song(4, "e13")] },
    lp3: { id: "lp3", folderId: "lf3", name: "Deep focus", origin: "listener", position: 0, entries: [song(5, "e14"), made(1, "e15", "Tide glass")] },
    lp4: { id: "lp4", folderId: null, name: "Records Moondog cut for me", origin: "moondog", position: 3, entries: [made(0, "e16", "Late window light"), made(1, "e17", "Tide glass")] },
    lp5: { id: "lp5", folderId: null, name: "Road trip, someday", origin: "listener", position: 4, entries: [] },
  },
};
let libraryOpen = null;
let entryCount = 100;
// Set by the state of a listener who has kept nothing yet.
let libraryEmpty = false;
const coverOf = (playlist) => {
  for (const entry of playlist.entries) {
    if (entry.made_id) return { made_id: entry.made_id };
    if (entry.refs?.artwork_url) return { artwork_url: entry.refs.artwork_url };
  }
  return null;
};
const REAL = (() => { try { return process.env.MOONDOG_HARNESS_LIBRARY ? JSON.parse(require("node:fs").readFileSync(process.env.MOONDOG_HARNESS_LIBRARY, "utf8")).filter((each) => each.cover) : null; } catch { return null; } })();
// With a real library the record that plays is one of its own, so its sleeve shows in the room.
if (REAL?.length) { const playing = TRACKS.find((track) => track.album === "Kind of Blue"); const pick = REAL.find((each) => /kind of blue/iu.test(each.name)) ?? REAL[0]; if (playing) { playing.album = pick.name; playing.artists = [pick.artist]; } }
let coverless = false;
function sendLibrary() {
  if (libraryEmpty) {
    send({ type: "library", folders: [], savedRecordings: [], playlists: [{ id: "saved", folderId: null, name: "Saved", origin: "listener", saved: true, position: -1, count: 0, made: 0, cover: null, updatedAt: "2026-11-02T21:00:00.000Z" }] });
    send({ type: "library-collection", songs: 0, albums: [], artists: [], made: { id: "made", count: 0, cover: null } });
    return;
  }
  send({ type: "library", folders: LIBRARY.folders, savedRecordings: LIBRARY.playlists.saved.entries.map(entry =>
    entry.keepRef ?? (entry.made_id ? `made:${entry.made_id}` : TRACKS.find(track => track.title === entry.title)?.keepRef)).filter(Boolean), playlists: Object.values(LIBRARY.playlists).map(({ entries, ...playlist }) => ({
    ...playlist, count: entries.length, made: entries.filter((entry) => entry.kind === "made").length, cover: coverOf({ entries }), updatedAt: "2026-11-02T21:00:00.000Z" })) });
  const held = collection();
  send({ type: "library-collection", ...held });
  if (REAL) {
    // The host pointing at records: albums whose name, artist or genre matches, a while after the room is up.
    if (process.env.MOONDOG_HARNESS_POINT && !sendLibrary.pointed) {
      sendLibrary.pointed = true;
      const wanted = new RegExp(process.env.MOONDOG_HARNESS_POINT, "iu");
      setTimeout(() => send({ type: "library-point", ids: REAL.filter((each) => wanted.test(`${each.name} ${each.artist} ${each.genre}`)).slice(0, 60).map((each) => `album:${fold(each.name)}|${fold(each.artist)}`) }), Number(process.env.MOONDOG_HARNESS_POINT_AFTER ?? 4000));
    }
  }
  sendOpen();
}
function sendOpen() {
  if (libraryOpen) send({ type: "library-playlist", id: libraryOpen, playlist: gathered(libraryOpen) ?? LIBRARY.playlists[libraryOpen] ?? null });
}
// The library by album, artist and made track, read across the playlists as the store reads it, Saved first.
const fold = (value) => String(value ?? "").toLowerCase().trim();
const lead = (credit) => String(credit ?? "").split(/\s*,\s*/u)[0];
function everything() {
  const seen = new Set();
  return Object.values(LIBRARY.playlists).sort((a, b) => a.position - b.position).flatMap((playlist) => playlist.entries.map((entry) => ({ ...entry, playlist_id: playlist.id })))
    .filter((entry) => { const key = entry.made_id ?? `${fold(entry.title)}|${fold(entry.artist_credit)}`; if (seen.has(key)) return false; seen.add(key); return true; });
}
function collection() {
  const albums = new Map();
  const artists = new Map();
  const entries = everything();
  for (const entry of entries.filter((each) => each.kind === "song")) {
    const artist = lead(entry.artist_credit);
    const cover = entry.refs?.artwork_url ? { artwork_url: entry.refs.artwork_url } : null;
    const a = artists.get(`artist:${fold(artist)}`) ?? { id: `artist:${fold(artist)}`, name: artist, count: 0, cover };
    a.count += 1;
    artists.set(a.id, a);
    if (entry.album) {
      const b = albums.get(`album:${fold(entry.album)}|${fold(artist)}`) ?? { id: `album:${fold(entry.album)}|${fold(artist)}`, name: entry.album, artist, count: 0, cover };
      b.count += 1;
      albums.set(b.id, b);
    }
  }
  // A few hundred made-up albums, so the Library can be judged at the size of a real one.
  // Only the album browser fixture supplies these covers with simulated tracks.
  const WORDS_A = ["Quiet", "Paper", "Night", "Glass", "Low", "Salt", "Northern", "Slow", "Borrowed", "Second", "Amber", "Open", "Small", "Last", "Winter", "Green", "Electric", "Soft", "Harbour", "Empty"];
  const WORDS_B = ["Rooms", "Rivers", "Signals", "Letters", "Gardens", "Hours", "Maps", "Windows", "Weather", "Stations", "Fields", "Songs", "Tides", "Lanterns"];
  const FIRST = ["Ada", "Kojo", "Ines", "Tomas", "Mei", "Sol", "Greta", "Idris", "Nana", "Emil", "Wren", "Odile"];
  const LAST = ["Lin", "Mensah", "Duarte", "Vale"];
  const NAMES = FIRST.flatMap((first, at) => LAST.map((last, each) => ((at + each) % 5 === 0 ? `The ${last} ${["Trio", "Quartet", "Club"][at % 3]} ${first}`.replace(/ \w+$/u, "") + ` of ${first}` : `${first} ${last}`)));
  const SHAPES = [
    (c) => `<circle cx="300" cy="300" r="170" fill="${c}" opacity=".85"/>`,
    (c) => `<rect x="120" y="120" width="360" height="360" fill="none" stroke="${c}" stroke-width="18"/>`,
    (c) => `<path d="M0 380 Q150 250 300 380 T600 380 V600 H0Z" fill="${c}" opacity=".8"/>`,
    (c) => `<rect x="0" y="260" width="600" height="80" fill="${c}"/><rect x="0" y="380" width="600" height="24" fill="${c}" opacity=".6"/>`,
    (c) => `<circle cx="210" cy="300" r="130" fill="${c}" opacity=".7"/><circle cx="390" cy="300" r="130" fill="${c}" opacity=".45"/>`,
    (c) => `<polygon points="300,90 520,480 80,480" fill="${c}" opacity=".85"/>`,
  ];
  // A real library for a look at real covers: a file of { name, artist, cover, tracks, genre }, named by
  // MOONDOG_HARNESS_LIBRARY. It stays outside the repository.
  if (REAL) {
    albums.clear(); artists.clear();
    for (const each of REAL) {
      const key = `artist:${fold(each.artist)}`;
      if (!artists.has(key)) artists.set(key, { id: key, name: each.artist, count: 0, cover: null });
      artists.get(key).count += each.tracks;
      albums.set(`album:${fold(each.name)}|${fold(each.artist)}`, { id: `album:${fold(each.name)}|${fold(each.artist)}`, name: each.name, artist: each.artist, count: each.tracks, cover: { artwork_url: each.cover } });
    }
  }
  for (let at = 0; !REAL && at < 1400; at += 1) {
    const hue = (at * 47) % 360;
    const name = `${WORDS_A[at % WORDS_A.length]} ${WORDS_B[(at * 3 + Math.floor(at / WORDS_A.length)) % WORDS_B.length]}${at >= 140 ? ` ${["II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI"][Math.floor(at / 140) - 1]}` : ""}`;
    const spread = (Math.imul(at + 1, 2654435761) >>> 0) / 4294967296;
    const artist = NAMES[Math.floor(NAMES.length * spread * spread)];
    const id = `album:${fold(name)}|${fold(artist)}`;
    if (!artists.has(`artist:${fold(artist)}`)) artists.set(`artist:${fold(artist)}`, { id: `artist:${fold(artist)}`, name: artist, count: 0, cover: null });
    artists.get(`artist:${fold(artist)}`).count += 9;
    if (!albums.has(id)) albums.set(id, { id, name, artist, count: coverless ? 1 + at % 14 : 9, cover: coverless && at % 3 ? null : { artwork_url: cover([`hsl(${hue} 34% 16%)`, `hsl(${(hue + 28) % 360} 38% 38%)`, `hsl(${(hue + 190) % 360} 60% 82%)`], SHAPES[at % SHAPES.length]) } });
  }
  const made = entries.filter((entry) => entry.kind === "made");
  const byName = (a, b) => a.name.localeCompare(b.name);
  return { songs: entries.length - made.length, albums: [...albums.values()].sort(byName), artists: [...artists.values()].sort(byName),
    made: { id: "made", count: made.length, cover: made.length ? { made_id: made.at(-1).made_id } : null } };
}
function gathered(id) {
  const entries = everything();
  if (id === "made") return { id, name: "Made by Moondog", collection: "made", entries: entries.filter((entry) => entry.kind === "made").reverse() };
  if (id.startsWith("album:")) {
    const found = entries.filter((entry) => entry.album && `album:${fold(entry.album)}|${fold(lead(entry.artist_credit))}` === id);
    // The extra covers in the browser fixture also need a detail page and a simulated player.
    if (!found.length && window.__harness.state === "library-albums" && !REAL) {
      const album = collection().albums.find((item) => item.id === id);
      if (album) {
        let start = TRACKS.findIndex((track) => track.keepRef === id);
        if (start < 0) {
          start = TRACKS.length;
          for (let i = 0; i < album.count; i++) {
            COVERS.push(album.cover.artwork_url);
            TRACKS.push({ title: album.name + " / " + (i + 1), artists: [album.artist], album: album.name,
              durationMs: 180000 + i * 16000, image: album.cover.artwork_url, keepRef: i ? id + ":" + i : id });
          }
        }
        for (let i = 0; i < album.count; i++) found.push(song(start + i, "album-track-" + (start + i)));
      }
    }
    return found.length ? { id, name: found[0].album, artist: lead(found[0].artist_credit), collection: "album", entries: found } : null;
  }
  if (id.startsWith("artist:")) {
    const found = entries.filter((entry) => entry.kind === "song" && `artist:${fold(lead(entry.artist_credit))}` === id);
    return found.length ? { id, name: lead(found[0].artist_credit), collection: "artist", entries: found } : null;
  }
  if (id.startsWith("search:")) {
    const words = fold(id.slice(7)).split(/\s+/u).filter(Boolean);
    return { id, name: id.slice(7), collection: "search", entries: entries.filter((entry) => words.every((word) => fold(`${entry.title} ${entry.artist_credit} ${entry.album ?? ""}`).includes(word))) };
  }
  return null;
}
// Places a folder or playlist in a parent before a sibling, renumbering the parent as the store does.
function place(kind, id, parentId, beforeId) {
  const nodes = [...LIBRARY.folders.filter((folder) => folder.parentId === parentId).map((node) => ["folder", node]),
    ...Object.values(LIBRARY.playlists).filter((playlist) => !playlist.saved && playlist.folderId === parentId).map((node) => ["playlist", node])]
    .sort((a, b) => a[1].position - b[1].position).filter(([, node]) => node.id !== id);
  const node = kind === "folder" ? LIBRARY.folders.find((folder) => folder.id === id) : LIBRARY.playlists[id];
  if (kind === "folder") node.parentId = parentId; else node.folderId = parentId;
  const at = beforeId ? nodes.findIndex(([, each]) => each.id === beforeId) : -1;
  nodes.splice(at < 0 ? nodes.length : at, 0, [kind, node]);
  nodes.forEach(([, each], index) => { each.position = index; });
}
function library(data) {
  // As in the app, opening a playlist sends that playlist alone.
  if (data.type === "library-open") { libraryOpen = data.id ?? null; sendOpen(); return; }
  if (data.type === "library-search") send({ type: "library-found", query: data.query, entries: data.query ? gathered(`search:${data.query}`).entries : [] });
  if (data.type === "library-folder-save") {
    if (!data.id) { const id = `lf${LIBRARY.folders.length + 10}`; LIBRARY.folders.push({ id, parentId: data.parentId ?? null, name: data.name, position: 0 }); place("folder", id, data.parentId ?? null, LIBRARY.folders.find((folder) => (folder.parentId ?? null) === (data.parentId ?? null))?.id); }
    else {
      const folder = LIBRARY.folders.find((each) => each.id === data.id);
      if (data.name) folder.name = data.name;
      if (data.parentId !== undefined || data.beforeId !== undefined) place("folder", data.id, data.parentId === undefined ? folder.parentId : data.parentId, data.beforeId ?? null);
    }
  }
  if (data.type === "library-folder-delete") {
    const folder = LIBRARY.folders.find((each) => each.id === data.id);
    for (const each of LIBRARY.folders) if (each.parentId === data.id) each.parentId = folder.parentId;
    for (const each of Object.values(LIBRARY.playlists)) if (each.folderId === data.id) each.folderId = folder.parentId;
    LIBRARY.folders.splice(LIBRARY.folders.indexOf(folder), 1);
  }
  if (data.type === "library-playlist-save") {
    if (!data.id) {
      const id = `lp${Object.keys(LIBRARY.playlists).length + 10}`;
      LIBRARY.playlists[id] = { id, folderId: data.folderId ?? null, name: data.name, origin: "listener", position: 0, entries: [] };
      place("playlist", id, data.folderId ?? null, null);
      send({ type: "library-made", id });
    } else {
      const playlist = LIBRARY.playlists[data.id];
      if (data.name) playlist.name = data.name;
      if (data.folderId !== undefined || data.beforeId !== undefined) place("playlist", data.id, data.folderId === undefined ? playlist.folderId : data.folderId, data.beforeId ?? null);
    }
  }
  if (data.type === "library-playlist-delete") delete LIBRARY.playlists[data.id];
  const playlist = LIBRARY.playlists[data.playlistId];
  if (data.type === "library-entries-remove" && playlist) playlist.entries = playlist.entries.filter((entry) => !data.ids.includes(entry.id));
  if (data.type === "library-entries-move" && playlist) {
    const moving = playlist.entries.filter((entry) => data.ids.includes(entry.id));
    const rest = playlist.entries.filter((entry) => !data.ids.includes(entry.id));
    const at = data.beforeId ? rest.findIndex((entry) => entry.id === data.beforeId) : -1;
    rest.splice(at < 0 ? rest.length : at, 0, ...moving);
    playlist.entries = rest;
  }
  if (data.type === "library-entries-copy" && playlist) {
    const from = LIBRARY.playlists[data.fromPlaylistId];
    playlist.entries.push(...from.entries.filter((entry) => data.ids.includes(entry.id)).map((entry) => ({ ...entry, id: `e${entryCount += 1}` })));
  }
  if (data.type === "library-save") {
    const target = LIBRARY.playlists[data.playlistId ?? "saved"];
    const index = TRACKS.findIndex(track => track.keepRef === data.selection);
    const selected = index >= 0 ? song(index) : previewKeeps.get(data.selection);
    if (!target || !selected) return;
    const already = target.saved && target.entries.some(entry => entry.keepRef === data.selection || (selected.made_id ? selected.made_id === entry.made_id :
      selected.title === entry.title && selected.artist_credit === entry.artist_credit));
    if (!already) target.entries.unshift({ ...selected, id: `e${entryCount += 1}`, keepRef: data.selection });
    send({ type: "library-saved", selection: data.selection, playlist: { id: target.id, name: target.name, ...(target.saved ? { saved: true } : {}) }, added: already ? 0 : 1, already: already ? 1 : 0 });
  }
  if (data.type === "library-play") {
    const playlist = gathered(data.playlistId) ?? LIBRARY.playlists[data.playlistId];
    const songs = playlist?.entries.filter((entry) => entry.kind === "song") ?? [];
    const first = songs.find((entry) => entry.id === data.entryId) ?? songs[0];
    const index = TRACKS.findIndex((track) => track.title === first?.title && track.album === first.album && track.artists.join(", ") === first.artist_credit);
    send({ type: "library-played", state: index < 0 ? "not_found" : "playing", player: "spotify", playlist: { id: data.playlistId },
      playing: songs.length, left_out_made: (playlist?.entries.length ?? 0) - songs.length });
    if (index >= 0) player({ index, fraction: 0.05, playing: true });
  }
  sendLibrary();
}
// The last song the stand-in played, so pause, skip and seek answer about that song.
let last = { fraction: 0.38, playing: true, index: 0, device: "Mac mini", queue: 5 };
function player(options = {}) {
  last = { ...last, ...options };
  const { fraction, playing, index, device, queue } = last;
  const now = TRACKS[index];
  send({ type: "player", spotify: "ready",
    now: { ...now, playing, progressMs: Math.round(now.durationMs * fraction), device, deviceType: "Computer", repeat: "off", shuffle: false, disallows: [], observedAt: Date.now() },
    next: [...TRACKS.slice(index + 1), ...TRACKS.slice(0, index)].slice(0, queue).map((track, at) => ({ ...track, ahead: at + 1 })) });
}
const silent = () => send({ type: "player", spotify: "ready", now: null, next: [] });
// On Air: the stream the stand-in core runs, as the window room reports it, and the tracks it made,
// which play in the window as Moondog's own records do.
let onAir = null;
let onAirNext = false;
let airTurn = null;
const AIR_QUEUE = "air";
const MADE = [
  { title: "Late window light · 1", media_url: "moondog-media://generated/6f1c1b2e-3c4d-4e5f-8a9b-0c1d2e3f4a5b" },
  { title: "Late window light · 2", media_url: "moondog-media://generated/7a2d3c4e-5f60-4a71-9b82-1c2d3e4f5a6b" },
].map((track) => ({ ...track, artist_credit: "", generated: true, duration_seconds: 150 }));
const stream = (phase, tracks) => ({ phase, tracks, startedAt: new Date(Date.now() - 6 * 60_000).toISOString(), endsAt: new Date(Date.now() + 41 * 60_000).toISOString() });
function setOnAir(next, ended = null) {
  onAir = next;
  status = { ...status, onAir };
  send({ type: "on-air", onAir, ended });
}
const ON_AIR = [{ role: "user", text: "Go on air: make new music for right now and keep it going", entry: "e0" }, { role: "assistant", id: "t0", entry: "e0",
  text: "On air. Warm, unhurried keys with the tape hiss left in, out of the late records you keep coming back to. I'll cut the next one while this one plays." }];
const played = (index) => [{ action: "playback.resume", state: "accepted", targets: [{ title: TRACKS[index].title, artist_credit: TRACKS[index].artists.join(", ") }] }];
const conversation = (pairs) => pairs.flatMap(([user, reply], index) => [{ role: "user", text: user, entry: `e${index}` },
  { role: "assistant", id: `t${index}`, text: reply, entry: `e${index}`, receipts: index === 0 ? played(0) : [] }]);
// Pastes made-up record sleeves into the composer, one per label, through a real paste event.
async function pasteImages(labels) {
  const transfer = new DataTransfer();
  for (const [index, label] of labels.entries()) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 480;
    const context = canvas.getContext("2d");
    const gradient = context.createLinearGradient(0, 0, 480, 480);
    gradient.addColorStop(0, ["#c9653f", "#3f6fc9"][index % 2]);
    gradient.addColorStop(1, ["#2b1d3a", "#1d3a2b"][index % 2]);
    context.fillStyle = gradient;
    context.fillRect(0, 0, 480, 480);
    context.fillStyle = "rgba(255,255,255,0.9)";
    context.font = "600 64px -apple-system, sans-serif";
    context.fillText(label, 40, 420);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    transfer.items.add(new File([blob], `${label.toLowerCase()}.png`, { type: "image/png" }));
  }
  const input = document.querySelector("[data-input]");
  input.focus();
  input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
}
// Brings a file over the window, as a drag from Finder would, without letting go.
function dragOver(file) {
  const transfer = new DataTransfer();
  transfer.items.add(file);
  window.dispatchEvent(new DragEvent("dragenter", { dataTransfer: transfer, bubbles: true }));
}
// Opens a settings section the way a listener can: a slash command typed into the composer.
function slash(command) {
  const input = document.querySelector("[data-input]");
  input.focus();
  input.value = `/${command}`;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
}

// Playback with music generation unfolded, as the given status has it, before the harness aims the pointer.
function unfoldGeneration(generation) {
  ready({ generation });
  player();
  slash("service");
  setTimeout(unfoldShown, 60);
}
// Its row clicked open and scrolled to the top of the sheet, under Spotify's open devices.
function unfoldShown() {
  const row = document.querySelector('[data-key="generation:stable-audio"]');
  row.click();
  document.querySelector('.sheet [data-key="generation:stable-audio"]').closest(".group").scrollIntoView({ block: "start" });
}
// A download the stand-in core runs: a few steps of progress, then the model on this Mac and in use.
let downloading = null;
function setupSent(setup) {
  status = { ...status, generation: { ...status.generation, setup } };
  core.postMessage({ type: "generation-setup", setup });
}
function download(model) {
  clearInterval(downloading);
  const total = MODEL_BYTES[model];
  let received = 0;
  const step = () => {
    const setup = status.generation.setup;
    received = Math.min(total, received + total / 12);
    if (received < total) return setupSent({ ...setup, licenses: { accepted: true, at: new Date().toISOString() },
      job: { model, step: "weights", running: true, received, total }, models: { ...setup.models, [model]: { state: "partial", bytes: received, total } } });
    clearInterval(downloading);
    downloading = null;
    const next = { ...setup, job: null, models: { ...setup.models, [model]: { state: "ready", bytes: total, total } } };
    setupSent(next);
    send({ type: "status", ...status, generation: status.generation.install === "ready" ? { ...status.generation, setup: next } : generationOf({ setup: next, model }) });
  };
  step();
  downloading = setInterval(step, 400);
}

// Each state leaves the page settled; the main process captures after the entrances finish.
// A state may return actions for the main process: { hover: selector } moves the real pointer there.
// Set by the Spotify-limited states, so the devices answer the same way the core does.
// A fictional listener's taste, in the shape the core's taste page sends: the terminal's /taste view, the saved
// reading beside it, and choices that stick as the core would keep them.
const taste = { reading: true, empty: false, choices: new Map([["artist:the hollow pines", "like"], ["track:paper boats|mira lune", "avoid"]]) };
const tasteSubject = (kind, label, artist, details) => {
  const key = kind === "track" ? `track:${label.toLowerCase()}|${artist.toLowerCase()}` : `artist:${label.toLowerCase()}`;
  return { key, label, subtitle: kind === "track" ? artist : "Artist", kind, details, evidence: [{ id: `ev-${key}`, source: details[0].split(":")[0] }],
    target: kind === "track" ? { entityType: "track", label, artistCredit: artist } : { entityType: "artist", label } };
};
const TASTE_SUBJECTS = [
  tasteSubject("artist", "The Hollow Pines", null, ["Across the years: 1,284 plays · 96 tracks · last played 2026-11-01"]),
  tasteSubject("track", "Lanterns on the Water", "Juniper & Vale", ["Most played: 212 plays · 182 heard properly · up to 9 in a row · last played 2026-10-30", "Your song of 2024: 88 plays"]),
  tasteSubject("artist", "Mira Lune", null, ["Lately (last 28 days): 64 plays · 11 tracks"]),
  tasteSubject("track", "Slow Static", "The Hollow Pines", ["Came back: came back 3 times · longest time away 412 days"]),
  tasteSubject("artist", "Okara Strings", null, ["Gone quiet: 340 plays · quiet for 610 days"]),
  tasteSubject("track", "Paper Boats", "Mira Lune", ["Played in a row: up to 6 in a row · 2 separate runs"]),
  tasteSubject("track", "Northbound, 5 a.m.", "Delmar Frost", ["Saved in your Spotify library", "On your Spotify playlists: on 4 playlists"]),
  tasteSubject("artist", "Juniper & Vale", null, ["Followed on Spotify", "Across the years: 702 plays · 41 tracks"]),
];
// A fictional listener's plays a day at a time, in the shape the core's listeningDays sends: by calendar year,
// so a shorter history is the same listener's latest stretch.
const TASTE_HISTORY = (() => {
  const DAY = 86400000, end = Date.UTC(2026, 10, 2);
  const yearly = {
    "The Hollow Pines": [[120, 140, 130, 150, 135, 128, 140, 132, 138, 126, 120], "autumn"], "Okara Strings": [[10, 60, 180, 220, 160, 90, 40, 15, 6, 2, 0], "winter"],
    "Mira Lune": [[0, 0, 0, 0, 0, 0, 5, 20, 60, 140, 230], "summer"], "Delmar Frost": [[80, 90, 40, 5, 0, 0, 0, 2, 30, 90, 80], "flat"],
    "Juniper & Vale": [[40, 50, 60, 70, 80, 70, 60, 65, 70, 60, 55], "flat"], "Salt Harbor": [[0, 0, 0, 0, 210, 12, 0, 0, 0, 0, 0], "summer"],
  };
  const others = [520, 610, 760, 880, 960, 700, 640, 690, 760, 820, 760];
  const season = { flat: (f) => 1 + 0.25 * Math.sin(Math.PI * 4 * f), winter: (f) => 1 + 0.85 * Math.cos(Math.PI * 2 * f),
    summer: (f) => 1 - 0.7 * Math.cos(Math.PI * 2 * f), autumn: (f) => 1 + 0.8 * Math.cos(Math.PI * 2 * (f - 0.77)) };
  return (startDay) => {
    let seed = 7;
    const rand = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const start = Date.parse(`${startDay}T00:00:00Z`);
    const iso = (ts) => new Date(ts).toISOString().slice(0, 10);
    const totals = new Map(), byArtist = new Map(Object.keys(yearly).map((name) => [name, []])), moondog = [];
    for (let ts = start; ts <= end; ts += DAY) {
      const date = new Date(ts), y = date.getUTCFullYear(), f = (ts - Date.UTC(y, 0, 1)) / (365 * DAY), weekend = [0, 6].includes(date.getUTCDay()) ? 1.35 : 0.86;
      const draw = (level, shape, gap = 1) => { const lambda = (level ?? 0) / 365 * season[shape](f) * weekend * gap; return rand() < 0.55 ? Math.round(lambda * (0.4 + rand() * 1.6) / 0.55) : 0; };
      let day = draw(others[y - 2016], "flat", y === 2021 && date.getUTCMonth() >= 5 && date.getUTCMonth() <= 7 ? 0.15 : 1);
      for (const [name, [levels, shape]] of Object.entries(yearly)) { const plays = draw(levels[y - 2016], shape); if (plays) byArtist.get(name).push([iso(ts), plays]); day += plays; }
      if (day) totals.set(iso(ts), day);
      if (ts >= Date.UTC(2025, 6, 1) && rand() < 0.4) moondog.push([iso(ts), 1 + Math.round(rand() * 2)]);
    }
    const artists = [...byArtist].map(([name, days]) => ({ name, plays: days.reduce((sum, [, n]) => sum + n, 0), days })).filter((a) => a.plays).sort((a, b) => b.plays - a.plays);
    return { first_day: startDay, last_day: iso(end), days: [...totals], artists, moondog_days: moondog };
  };
})();
function tastePage() {
  if (taste.empty) return { type: "taste", state: "empty", lines: ["Nothing to look at yet.", "Import your history or library and it will show up here."] };
  const page = readTaste();
  return taste.waiting ? { type: "taste", state: "reading", lines: [], reading: page.reading } : page;
}
function readTaste() {
  const subjects = TASTE_SUBJECTS.map((subject) => {
    const stance = taste.choices.get(subject.key) ?? null;
    const said = stance === "like" ? "You said: I like this · 2026-10-12" : stance === "avoid" ? "You said: keep this out · 2026-10-20" : null;
    return { ...subject, stance, chosen: Boolean(stance), details: said ? [said, ...subject.details] : subject.details };
  });
  return { type: "taste", state: "ready", subjects, canChoose: true, ask: "Find me 3 songs to go to from here, and tell me why each one.",
    history: TASTE_HISTORY(taste.from ?? "2016-02-03"),
    songs: [[2016, "Northbound, 5 a.m.", "Delmar Frost"], [2017, "Paper Lanterns", "Delmar Frost"], [2018, "Cold Orchard", "Okara Strings"], [2019, "Cold Orchard", "Okara Strings"],
      [2020, "Tidewater", "Salt Harbor"], [2021, "Slow Static", "The Hollow Pines"], [2022, "Pine Light", "The Hollow Pines"], [2023, "Lanterns on the Water", "Juniper & Vale"],
      [2024, "Low Tide", "The Hollow Pines"], [2025, "Paper Boats", "Mira Lune"], [2026, "Glass Summer", "Mira Lune"]].map(([year, title, artist]) => ({ year, title, artist })),
    overview: ["18,406 plays · 1,212.5 h · 3,904 tracks", "Spotify history · 2016-02-03 to 2026-11-02", `${taste.choices.size} choices you've made`],
    reading: taste.reading ? { state: "current", version: 3, builtAt: "2026-10-28",
      summary: "A listener who keeps a small circle of quiet, guitar-led bands for years and lets newer, brighter pop pass through in short bursts. Late evenings carry most of the listening, and old favourites come back after long gaps rather than fading for good.",
      findings: [
        { number: 1, statement: "The Hollow Pines are the steadiest thread: played in every year of the history, with no gap longer than three months.", kind: "observation", scope: "enduring" },
        { number: 2, statement: "Recent attention leans to Mira Lune, but at four weeks this is a burst, not yet a change in enduring taste.", kind: "hypothesis", scope: "recent" },
        { number: 4, statement: "Keeps Paper Boats out of suggestions, while still liking the artist's other work.", kind: "listener_assertion", scope: "track" },
      ] } : { state: "missing" } };
}
let limitedUntil = 0;
const STATES = {
  empty() { ready(); player(); },
  "empty-silent"() { ready(); silent(); },
  offline() { send({ type: "ready", ...OFFLINE, sessions: SESSIONS, folders: FOLDERS, current: "s1", running: [], transcript: [] }); send({ type: "player", spotify: "unavailable", now: null, next: [] }); },
  reply() { ready({ transcript: conversation([["What have I been playing at night?", REPLY]]) }); player({ index: 1 }); },
  long() { ready({ transcript: conversation(LONG_TURNS) }); player({ index: 0, fraction: 0.71 }); },
  // The record above the words: shrinking, shrunk to half its size, folded by hand, and over a long reply.
  history() { STATES.long(); scrollUp(120); },
  "history-top"() { STATES.long(); scrollUp("top"); },
  folded() { STATES.long(); setTimeout(() => document.querySelector("[data-record-button]").click(), 150); },
  "record-hover"() { STATES.long(); return { hover: "[data-record-frame]" }; },
  record() { STATES.long(); setTimeout(() => document.querySelector("[data-expand]").click(), 150); },
  // Every visual in Settings, and the full window's panel on the hills.
  "settings-visuals"() { STATES.reply(); slash("visuals"); },
  "visual-adjust"() { STATES.record(); setTimeout(() => { document.querySelector('[data-scene-button="hills"]').click(); document.querySelector("[data-adjust]").click(); }, 300); },
  "record-pinned"() { STATES.record(); setTimeout(() => document.querySelector("[data-pin]").click(), 300); },
  profile() { ready({ transcript: conversation([["Import my Spotify history", PROFILE]]) }); player({ index: 1 }); },
  sources() { ready({ transcript: conversation([["How was Pink Moon recorded?", SOURCES]]) }); player({ index: 1 }); },
  // The one-time first run: the music service, then the model, on a fresh install with nothing signed
  // in; the model alone when the terminal already saved a service; NetEase among the services once it is
  // ready; the model's sign-in by key and in the browser; and the close button that skips the rest.
  "first-run"(run = { needed: true, service: null, model: false }, extra = {}) {
    // Signed out, a provider that is not one of the featured ones waits under More providers.
    providers = PROVIDERS.map((provider) => ({ ...provider, signedIn: false, source: undefined,
      ...(provider.signIn === "api_key" && !FEATURED.includes(provider.id) ? { more: true } : {}) }));
    providers = [...providers.filter((provider) => !provider.more), ...providers.filter((provider) => provider.more)];
    // As the core does: unknown in "ready", then read.
    send({ type: "ready", ...OFFLINE, sessions: [], folders: [], current: null, running: [], transcript: [], ...extra });
    silent();
    setTimeout(() => send({ type: "status", ...status, firstRun: run }), 60);
  },
  "first-run-netease"() { STATES["first-run"](undefined, { netease: "ready" }); },
  // The library in the sidebar's place, a playlist open in the room, Saved, and a playlist with nothing in it yet.
  // The library's tab shows once the core has sent the library; the click waits for it.
  library() {
    STATES.reply();
    const click = () => { const tab = document.querySelector('[data-view-tab="library"]'); if (tab && !tab.hidden) tab.click(); else setTimeout(click, 30); };
    setTimeout(click, 60);
  },
  // Your taste from its own tab in the sidebar, as a listener finds it: the list beside, the record in the room.
  "taste-view"() {
    STATES.reply();
    const click = () => { const tab = document.querySelector('[data-view-tab="taste"]'); if (tab && !tab.hidden) tab.click(); else setTimeout(click, 30); };
    setTimeout(click, 60);
  },
  // A row of the taste view unfolded: its evidence and choices under it, and its artist lit across the record.
  "taste-row"() {
    STATES["taste-view"]();
    const open = () => { const row = document.querySelector("[data-taste-list] .taste-open"); if (row) row.click(); else setTimeout(open, 30); };
    setTimeout(open, 300);
  },
  // The library dragged by its tab to the lower part of the sidebar: conversations above, the library below.
  // The taste view dragged by its tab to the lower part: conversations above, taste below, each named once.
  "taste-split"() { STATES["library-split"]("taste"); },
  "library-split"(view = "library") {
    STATES.reply();
    setTimeout(() => {
      const tab = document.querySelector(`[data-view-tab="${view}"]`);
      const sidebar = document.querySelector("[data-sidebar]");
      const views = document.querySelector("[data-views]").getBoundingClientRect();
      const transfer = new DataTransfer();
      const at = { clientX: views.left + 40, clientY: views.bottom - 40, bubbles: true, dataTransfer: transfer };
      tab.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
      sidebar.querySelector("[data-views]").dispatchEvent(new DragEvent("dragover", at));
      sidebar.querySelector("[data-views]").dispatchEvent(new DragEvent("drop", at));
      tab.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
    }, 160);
  },
  playlist(id = "lp1") {
    STATES.library();
    const open = () => { const row = document.querySelector(`[data-library] .row[data-id="${id}"] .open`); if (row) row.click(); else setTimeout(open, 30); };
    setTimeout(open, 260);
  },
  "playlist-saved"() { STATES.playlist("saved"); },
  // The room turned to the library: its top level, a folder stepped into, an album opened, and a search.
  "library-face"(then) {
    STATES.reply();
    const turn = () => { const button = document.querySelector('[data-face-button="library"]'); if (button && !button.closest("[hidden]")) { button.click(); then?.(); } else setTimeout(turn, 30); };
    setTimeout(turn, 60);
  },
  // What opens from the wall opens as the room opens it: a folder from a message sent from inside it, by its
  // mention; an album, an artist and the made tracks by the message that opens a playlist just made.
  "library-face-folder"() {
    ready({ transcript: [...conversation([["What have I been playing at night?", REPLY]]), { role: "user", text: "@Moods What here suits a slow evening?", entry: "e1", libraryRef: "folder:lf1" },
      { role: "assistant", id: "t1", entry: "e1", text: "Start with Sunday kitchen, then step into After dark." }] });
    player({ index: 1 });
    const open = () => { const mention = document.querySelector("button.mention"); if (mention) mention.click(); else setTimeout(open, 30); };
    setTimeout(open, 200);
  },
  "library-face-album"() { STATES["library-face"](() => setTimeout(() => send({ type: "library-made", id: "album:kind of blue|miles davis" }), 400)); },
  "library-face-artist"() { STATES["library-face"](() => setTimeout(() => send({ type: "library-made", id: "artist:miles davis" }), 400)); },
  "library-face-made"() { STATES["library-face"](() => setTimeout(() => send({ type: "library-made", id: "made" }), 400)); },
  // Files of the listener's own often carry no picture: most of the wall is drawn from the songs it holds.
  "library-albums-coverless"() { coverless = true; sendLibrary(); STATES["library-albums"](); },
  "library-albums"() {
    STATES["library-face"](() => {
      if (handsOn) {
        if (document.querySelector(".window.no-sidebar")) document.querySelector("[data-toggle-sidebar]").click();
        if (document.querySelector(".window.no-inspector")) document.querySelector("[data-toggle-inspector]").click();
      }
    });
  },
  // A listener who has kept nothing yet, and the host pointing at records on the wall.
  "library-face-empty"() { libraryEmpty = true; STATES["library-face"](); },
  "library-face-point"() {
    STATES["library-face"](() => setTimeout(() => send({ type: "library-point", ids: collection().albums.filter((album) => album.name.startsWith("Night ")).slice(0, 24).map((album) => album.id) }), 500));
    return { wait: 1600 };
  },
  "library-face-search"() {
    STATES["library-face"](() => setTimeout(() => {
      const field = document.querySelector("[data-face] .face-search");
      field.value = "a";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }, 400));
    return { wait: 1200 };
  },
  // A new playlist being named on its tile, and a sleeve lifted under the pointer.
  "library-face-new"() {
    STATES.reply();
    setTimeout(() => { const input = document.querySelector("[data-input]"); input.focus(); input.value = "/playlist"; input.dispatchEvent(new Event("input", { bubbles: true }));
      setTimeout(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })), 150); }, 200);
  },
  "library-face-hover"() { STATES["library-face"](); return { hover: "[data-face] .album-open", at: [0.1, 0.45], hoverAfter: 900 }; },
  // The record buttons (disc.mjs): the playlist's play under the pointer, and the composer's send with words typed.
  "play-hover"() { STATES.playlist(); return { hover: "[data-shelf] .shelf-play", hoverAfter: 900 }; },
  "send-ready"() {
    STATES.reply();
    setTimeout(() => { const input = document.querySelector("[data-input]"); input.value = "Something for a slow Sunday"; input.dispatchEvent(new Event("input", { bubbles: true })); }, 200);
    return { hover: "[data-send]", hoverAfter: 500 };
  },
  "playlist-empty"() { STATES.playlist("lp5"); },
  // The heart beside the song in the player, after a click kept it.
  "keep-song"() { STATES.reply(); setTimeout(() => document.querySelector("[data-toggle-inspector]")?.click(), 150); setTimeout(() => document.querySelector("[data-keep]")?.click(), 450); },
  "first-run-model"() { STATES["first-run"](); setTimeout(() => document.querySelector('[data-key="service:apple_music"]').click(), 400); },
  "first-run-model-only"() { STATES["first-run"]({ needed: true, service: "spotify", model: false }); },
  "first-run-key"() { STATES["first-run-model-only"](); setTimeout(() => document.querySelector('[data-key="sign-in:anthropic:api_key"]').click(), 500); },
  "first-run-browser"() {
    STATES["first-run-model-only"]();
    setTimeout(() => document.querySelector('[data-key="provider:openai"]').click(), 450);
    setTimeout(() => document.querySelector('[data-key="sign-in:openai:oauth"]').click(), 550);
  },
  "first-run-skip-tip"() { STATES["first-run"](); return { hover: ".sheet-close" }; },
  // A fresh install, as the getting-started guide's pictures show it (site/guide-pictures.mjs): the model
  // step with Moondog's own model and its invite code first, then the providers every install lists
  // (FEATURED in src/runtime/pi/model-settings.mjs) and the rest folded under More providers, and
  // Spotify's row in Settings › Playback before the listener has made a Spotify app.
  "first-run-fresh"() {
    STATES["first-run-model-only"]();
    providers = [{ id: "moondog", name: "Moondog", signedIn: false, signIn: "invite" },
      ...providers.filter((provider) => FEATURED.includes(provider.id) || provider.more)];
  },
  // More providers unfolded on that fresh install: each of the rest with its Add key. Then a key pasted
  // for DeepSeek, which moves up among the providers and opens to its models.
  "first-run-more"() {
    STATES["first-run-fresh"]();
    setTimeout(() => document.querySelector('[data-key="providers:more"]')?.click(), 450);
  },
  "first-run-more-key"() {
    STATES["first-run-more"]();
    setTimeout(() => document.querySelector('[data-key="sign-in:deepseek:api_key"]')?.click(), 550);
    setTimeout(() => {
      const field = document.querySelector('[data-key^="auth-field:"]');
      field.value = "sk-harness";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.closest("form").requestSubmit();
    }, 680);
  },
  // A new install just after its first run: Apple Music chosen, Moondog's own model, no conversation yet
  // and nothing playing.
  "new-room"() {
    ready({ sessions: [], folders: [], current: null, playbackService: "apple_music", spotify: "unavailable", spotifyAccount: { state: "unavailable", clientId: false },
      model: { ...STATUS.model, provider: "moondog", model: "moondog", effort: null, thinking: null, effortLevels: [] } });
    send({ type: "player", spotify: "unavailable", now: null, next: [] });
  },
  // The whole first run of a new install: the service, then that model step, with the same providers.
  "first-run-new"() {
    STATES["first-run"]();
    providers = [{ id: "moondog", name: "Moondog", signedIn: false, signIn: "invite" },
      ...providers.filter((provider) => FEATURED.includes(provider.id) || provider.more)];
  },
  "settings-spotify-setup"() {
    ready({ spotify: "unavailable", spotifyAccount: { state: "unavailable", clientId: false }, netease: "missing", generation: NONE() });
    send({ type: "player", spotify: "unavailable", now: null, next: [] });
    slash("service");
  },
  // The composer's own words for what isn't chosen yet: the model, and the service while the first run still asks for it.
  "first-launch-offline"() { send({ type: "ready", ...OFFLINE, sessions: [], folders: [], current: null, running: [], transcript: [] }); silent(); },
  "service-tip"() { STATES.reply(); return { hover: "[data-service]" }; },
  "model-tip"() { STATES.reply(); return { hover: "[data-model]" }; },
  "picks-apple"() { ready({ playbackService: "apple_music", transcript: conversation([["Something for the morning", SHORT]]) }); silent(); return { hover: "[data-service]" }; },
  "picks-netease"() { STATES.netease(); return { hover: "[data-service]" }; },
  // Settings › Playback with NetEase not installed yet, its row opened to the setup; installed but
  // signed out; and a Check again that still finds it missing.
  "settings-netease-setup"() {
    ready({ netease: "missing" });
    player();
    slash("service");
    setTimeout(() => document.querySelector('[data-key="service:netease"]').click(), 300);
  },
  "settings-netease-signed-out"() {
    ready({ netease: "signed_out" });
    player();
    slash("service");
    setTimeout(() => document.querySelector('[data-key="service:netease"]').click(), 300);
  },
  // The pointer on a service's row: the switch of one that can play, Set up on one that can't yet.
  "settings-service-switch"() { STATES["settings-playback"](); return { hover: '.sheet [data-key="service:apple_music"]' }; },
  "settings-service-set-up"() {
    ready({ netease: "missing" });
    player();
    slash("service");
    return { hover: '.sheet [data-key="service:netease"]' };
  },
  "settings-netease-still-missing"() {
    neteaseCheck = { netease: "missing" };
    STATES["settings-netease-setup"]();
    setTimeout(() => document.querySelector('[data-key="netease:check"]').click(), 600);
  },
  streaming() {
    ready({ running: ["s1", "s2"], transcript: conversation([["Play something for a late train home", SHORT]]),
      live: { id: "t9", user: "Find me something that sounds like a streetlamp at 2am", text: "Two candidates so far. The first is a record you have never played, from a session",
        activity: [{ call: 1, tool: "moondog_spotify_search", args: {}, state: "done" }, { call: 2, tool: "moondog_profile_evidence", args: {}, state: "done" },
          { call: 3, tool: "moondog_spotify_queue_add", args: {}, state: "running" }] } });
    player({ index: 0, fraction: 0.2 });
  },
  // Two messages sent while the reply runs wait above the composer.
  queued() {
    ready({ transcript: conversation([["Play something for a late train home", SHORT]]),
      live: { id: "t9", user: "Find me something that sounds like a streetlamp at 2am", text: "Two candidates so far. The first is a record you have never played, from a session",
        activity: [{ call: 1, tool: "moondog_spotify_search", args: {}, state: "done" }, { call: 2, tool: "moondog_spotify_queue_add", args: {}, state: "running" }] },
      queued: [{ id: "q1", text: "Keep it instrumental if you can", images: [] },
        { id: "q2", text: "And after that, one long record for the walk from the station, something that takes its time and never hurries, even when the street is empty and the last train has gone", images: [] }] });
    player({ index: 0, fraction: 0.2 });
    // The pointer rests on the second one, so its mark shows.
    return { hover: ".queued-message:last-child" };
  },
  thinking() {
    ready({ transcript: [], live: { id: "t9", user: "Something for cooking dinner, not too slow", text: "", activity: [] } });
    player({ index: 2, fraction: 0.55 });
  },
  failed() {
    ready({ transcript: [{ role: "user", text: "Play something new" }] });
    send({ type: "turn", state: "start", id: "f1", text: "Play it on the kitchen speaker", session: "s1" });
    send({ type: "turn", state: "error", id: "f1", connection: true, session: "s1" });
    player({ playing: false });
  },
  // The connection broke in the middle of a reply, with a message waiting behind it.
  dropped() {
    ready({ transcript: [{ role: "user", text: "Play something new" }] });
    send({ type: "turn", state: "start", id: "f2", text: "What should I hear before the last train?", session: "s1" });
    send({ type: "text", id: "f2", session: "s1", delta: "Two candidates so far. The first is a record you have never played," });
    send({ type: "queued", session: "s1", items: [{ id: "q1", text: "Keep it instrumental if you can", images: [] }] });
    send({ type: "turn", state: "error", id: "f2", connection: true, session: "s1" });
    player({ playing: false });
  },
  // A Like or Avoid said in chat: the host's own line under the reply, and the save step while it runs.
  "taste-choice"() {
    ready({ transcript: conversation([["Never play The Paper Comets again", "Understood. Staying with the quiet side tonight: *Pink Moon*, then Bill Evans.\n\nSaved: I'll keep The Paper Comets out of what I play and suggest. Tell me any time to change it."]]),
      live: { id: "t9", user: "I love this one, keep it coming", text: "",
        activity: [{ call: 1, tool: "moondog_listening_now", args: {}, state: "done" }, { call: 2, tool: "moondog_taste_choice", args: {}, state: "running" }] } });
    player({ index: 0, fraction: 0.4 });
  },
  paused() { ready({ transcript: conversation([["Play something for a late train home", SHORT]]) }); player({ playing: false, fraction: 0.62 }); },
  palette() {
    STATES.reply();
    // Typed once the page has the core's language, as a listener would.
    setTimeout(() => { const input = document.querySelector("[data-input]"); input.focus(); input.value = "/"; input.dispatchEvent(new Event("input", { bubbles: true })); }, 50);
  },
  typing() { STATES.reply(); const input = document.querySelector("[data-input]"); input.focus(); input.value = "Something like this but with more piano, and nothing from before 1970"; input.dispatchEvent(new Event("input", { bubbles: true })); },
  "settings-general"() { STATES.reply(); slash("language"); },
  "settings-about"() { STATES.reply(); slash("help"); },
  "settings-about-beta"() { updateChannel.beta = true; STATES["settings-about"](); },
  "settings-about-report"() { STATES["settings-about"](); setTimeout(() => document.querySelector('[data-key="make-report"]')?.click(), 300); },
  "settings-about-current"() {
    STATES["settings-about"]();
    setTimeout(() => document.querySelector('.sheet [data-key="update-check"]')?.click(), 300);
  },
  "settings-about-available"() {
    updateChannel.beta = true;
    updateChannel.finds = "available";
    window.moondogApp.updateState = async () => ({ phase: "available", version: "0.3.0-beta.5" });
    STATES["settings-about"]();
    setTimeout(() => document.querySelector('.sheet [data-key="update-check"]')?.click(), 300);
  },
  // Mac only: with MOONDOG_HARNESS_PLATFORM=darwin elsewhere.
  "settings-iphone"() { STATES.reply(); slash("iphone"); },
  "settings-iphone-code"() { setPhone(phoneReady); STATES["settings-iphone"](); },
  "settings-iphone-connected"() { setPhone({ ...phoneReady, paired: true, connected: true }); STATES["settings-iphone"](); },
  "settings-iphone-tailscale"() { setPhone({ on: true, phase: "problem", problem: "tailscale" }); STATES["settings-iphone"](); },
  "settings-appearance"() { STATES.reply(); slash("appearance"); },
  // The listener's own theme chosen: its two colour wells under the themes, and the window in those colours.
  "settings-appearance-custom"() {
    STATES["settings-appearance"]();
    const choose = () => { const custom = document.querySelector('.sheet [data-key="theme:custom"]'); if (custom) custom.click(); else setTimeout(choose, 30); };
    setTimeout(choose, 200);
  },
  "settings-model"() { STATES.reply(); slash("model"); },
  // A provider open to its models, each ticked when the menu offers it.
  "settings-model-provider"() {
    STATES.reply(); slash("model");
    setTimeout(() => document.querySelector('[data-key="provider:anthropic"]')?.click(), 200);
  },
  "settings-model-openai"() {
    STATES.reply(); slash("model");
    setTimeout(() => document.querySelector('[data-key="provider:openai"]')?.click(), 200);
  },
  // More providers unfolded: the providers without a key yet, each with its Add key. The providers
  // are the last group, so the sheet scrolls down to them.
  "settings-model-more"() {
    STATES.reply(); slash("model");
    setTimeout(() => document.querySelector('[data-key="providers:more"]')?.click(), 200);
    setTimeout(() => document.querySelector('[data-key="endpoint:add"]')?.scrollIntoView({ block: "end" }), 300);
  },
  // Images pasted into the composer, as a listener would, waiting above it for the next message.
  "composer-images"() { STATES.reply(); setTimeout(() => void pasteImages(["LP", "Live"]), 200); },
  // A message sent with an image: the picture sits above its words in the bubble, and the reply streams.
  "reply-image"() {
    STATES.reply();
    setTimeout(async () => {
      await pasteImages(["LP"]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const field = document.querySelector("[data-input]");
      field.value = "What record is this?";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    }, 200);
  },
  // A file dragged over the window blurs all of it, without a frame: an image goes with the next
  // message, a history file to import.
  "drop-image"() { STATES.reply(); setTimeout(() => dragOver(new File([new Uint8Array([137, 80, 78, 71])], "cover.png", { type: "image/png" })), 200); },
  "drop-file"() { STATES.reply(); setTimeout(() => dragOver(new File(["{}"], "listening-history.zip", { type: "application/zip" })), 200); },
  // The sent image opened at full size over the window.
  "image-open"() {
    STATES["reply-image"]();
    setTimeout(() => document.querySelector(".you-image")?.click(), 1400);
  },
  // Auxiliary models, open to vision and to web search: auto first, then the models or services it can pick.
  "settings-model-vision"() {
    STATES.reply(); slash("model");
    setTimeout(() => document.querySelector('[data-key="role:vision"]')?.click(), 200);
  },
  "settings-model-web"() {
    STATES.reply(); slash("model");
    setTimeout(() => document.querySelector('[data-key="role:web_search"]')?.click(), 200);
  },
  "settings-endpoint"() {
    STATES.reply(); slash("model");
    setTimeout(() => document.querySelector('[data-key="endpoint:edit:endpoint-home"]')?.click(), 200);
  },
  // Saved: the form shows its working mark, and the stand-in core then refuses it with what to fix.
  "settings-endpoint-refused"() {
    STATES["settings-endpoint"]();
    setTimeout(() => document.querySelector("form.endpoint")?.requestSubmit(), 400);
  },
  "settings-playback"() { STATES.reply(); slash("service"); },
  // Music generation beside the music services: on, with the pointer on its row; off with the install
  // found; and not found, its row opened to the folder and Check again.
  // The listener's own folders of music: one read, one being read, and one on a drive that is away.
  "settings-music-folders"() {
    STATES.reply();
    slash("import");
    setTimeout(() => {
      send({ type: "music-folders", scanning: { folder: "/Users/example/Music/Bandcamp", read: 148, total: 312 }, folders: [
        { id: "f1", path: "/Users/example/Music/Records", songs: 1284, available: true, unreadable: 3 },
        { id: "f2", path: "/Users/example/Music/Bandcamp", songs: 148, available: true, unreadable: 0 },
        { id: "f3", path: "/Volumes/Tapes/Live", songs: 96, available: false, unreadable: 0 },
      ] });
      setTimeout(() => document.querySelector('.sheet [data-key="import:music-folder"]')?.scrollIntoView({ block: "end" }), 200);
    }, 300);
  },
  "settings-generation"() { STATES["settings-playback"](); return { hover: '.sheet [data-key="generation:stable-audio"]' }; },
  "settings-generation-off"() {
    ready({ generation: { ...STATUS.generation, state: "off", enabled: false } });
    player();
    slash("service");
    return { hover: '.sheet [data-key="generation:stable-audio"]' };
  },
  "settings-generation-setup"() {
    ready({ generation: NONE() });
    player();
    slash("service");
    setTimeout(unfoldShown, 300);
  },
  // One-click Stable Audio 3, unfolded under its row: nothing downloaded, with the pointer on Medium; the
  // licenses asked for at the first Download; Medium downloading; Medium in use, the pointer on Small
  // Music; both on this Mac; and a download that stopped for want of space.
  "generation-setup-none"() {
    unfoldGeneration(NONE());
    return { hover: '.sheet [data-key="generation:download:medium"]' };
  },
  "generation-setup-agreement"() {
    unfoldGeneration(NONE());
    setTimeout(() => document.querySelector('[data-key="generation:download:medium"]').click(), 120);
  },
  "generation-setup-downloading"() {
    const job = { model: "medium", step: "weights", running: true, received: Math.round(MODEL_BYTES.medium * 0.42), total: MODEL_BYTES.medium };
    unfoldGeneration(generationOf({ setup: setupOf({ medium: "partial", job, partial: 0.42 }) }));
    return { hover: '.sheet [data-key="generation:cancel:medium"]' };
  },
  "generation-setup-installed"() {
    unfoldGeneration(generationOf());
    return { hover: '.sheet [data-key="generation:download:small-music"]' };
  },
  "generation-setup-both"() {
    unfoldGeneration(generationOf({ setup: setupOf({ small: "ready" }) }));
    return { hover: '.sheet [data-key="generation:use:small-music"]' };
  },
  "generation-setup-error"() {
    unfoldGeneration(generationOf({ setup: setupOf({ medium: "partial", job: { model: "medium", step: "weights", running: false, received: 0, total: MODEL_BYTES.medium,
      error: { code: "setup_disk_full", message: "Not enough free space." } } }), enabled: false }));
  },
  // A track Moondog made, playing in the window under the reply that made it.
  generated() {
    ready({ playbackService: "apple_music", transcript: [{ role: "user", text: "Make me something for late tonight" }, { role: "assistant", id: "t0",
      text: "Something unhurried for the last hour of the day, out of the hushed dream pop you keep coming back to.\n\nMade on this Mac with Stable Audio 3: \"Unhurried dream pop\" (2:00, seed 1234)." }] });
    silent();
    send({ type: "preview", id: "g1", album: null, tracks: [{ title: "Unhurried dream pop", artist_credit: "", generated: true,
      media_url: "moondog-media://generated/6f1c1b2e-3c4d-4e5f-8a9b-0c1d2e3f4a5b", duration_seconds: 120 }] });
  },
  // The player column with all that Up next can hold: two songs queued, the host's picks after them, and the row of
  // a record being cut. The window shows picks and that row at different times (the row only on air), so the row
  // is posed here, built as renderer.mjs builds it, to judge the three kinds of row side by side.
  player() {
    ready({ transcript: conversation([["What have I been playing at night?", REPLY]]) });
    player({ index: 1, queue: 2 });
    setTimeout(() => document.querySelector("[data-toggle-inspector]").click(), 150);
    const pose = () => {
      const pick = document.querySelector("[data-queue] li.proposal");
      if (!pick) { setTimeout(pose, 30); return; }
      const row = document.createElement("li");
      row.className = "making";
      const thumb = document.createElement("span");
      thumb.className = "thumb";
      const words = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = "Cutting the next record";
      words.append(name);
      row.append(thumb, words);
      pick.before(row);
    };
    setTimeout(pose, 300);
    return { wait: 400 };
  },
  // On Air, Moondog's own channel: offered in the bar while music making and a model are ready, and named
  // in its tooltip; lit after a click, while the reply makes the stream's first track; on air with a made
  // track, the next one queued and the one after it being cut; and in the dry gap, where the record being
  // cut shows instead of the paused Spotify song. Never "streaming", which means a reply here.
  "on-air-available"() { ready(); silent(); },
  "on-air-tip"() { STATES["on-air-available"](); return { hover: "[data-on-air]" }; },
  "on-air-starting"() {
    STATES["on-air-available"]();
    onAirNext = true;
    setTimeout(() => document.querySelector("[data-on-air]").click(), 150);
  },
  "on-air-playing"() {
    ready({ transcript: ON_AIR });
    player({ playing: false, fraction: 0.62 });
    setOnAir(stream("making", 2));
    send({ type: "preview", id: AIR_QUEUE, album: null, tracks: [MADE[0]] });
    send({ type: "preview-enqueue", id: AIR_QUEUE, track: MADE[1] });
    setTimeout(() => document.querySelector("[data-toggle-inspector]").click(), 150);
  },
  "on-air-waiting"() {
    ready({ transcript: ON_AIR });
    player({ playing: false, fraction: 0.62 });
    setOnAir(stream("waiting", 2));
    setTimeout(() => document.querySelector("[data-toggle-inspector]").click(), 150);
  },
  "settings-import"() { STATES.reply(); slash("import"); },
  "settings-memory"() { STATES.reply(); slash("memory"); },
  taste() { STATES.reply(); slash("taste"); },
  "taste-open"() {
    STATES.taste();
    setTimeout(() => document.querySelector('[data-key="subject:track:lanterns on the water|juniper & vale"]')?.click(), 250);
    setTimeout(() => document.querySelector('[data-key="why:track:lanterns on the water|juniper & vale"]')?.click(), 450);
  },
  // A long history still being read: the saved reading stands, the record is being cut.
  "taste-reading"() { taste.waiting = true; STATES.taste(); },
  "taste-no-reading"() { taste.reading = false; STATES.taste(); },
  "taste-empty"() { taste.empty = true; STATES.taste(); },
  "taste-short"() { taste.from = "2026-04-06"; STATES.taste(); },
  // The needle scratched back a few years from the keyboard, and one artist lit across the record.
  "taste-back"() {
    STATES.taste();
    setTimeout(() => { const record = document.querySelector(".pressing canvas"); record?.focus(); for (let i = 0; i < 4; i += 1) record?.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true })); }, 400);
  },
  "taste-focus"() { STATES.taste(); return { hover: ".pressing li:nth-child(4) .person" }; },
  "settings-offline"() { STATES.offline(); slash("service"); },
  // NetEase Cloud Music chosen and signed in, playing another artist's recording of a song.
  netease() {
    ready({ transcript: conversation([["放一首周杰伦的稻香", "网易云上周杰伦的原版这里放不了，多半是版权原因。现在放的是 Jay 翻唱的《稻香》。"]]), playbackService: "netease", netease: "ready" });
    send({ type: "player", spotify: "ready", next: TRACKS.slice(2, 4).map((track, at) => ({ ...track, ahead: at + 1 })),
      now: { ...TRACKS[1], service: "netease", link: null, playing: true, progressMs: 61_000, device: null, deviceType: "computer", repeat: "off", shuffle: false, disallows: [], observedAt: Date.now() } });
  },
  "settings-netease"() { STATES.netease(); slash("service"); },
  // Apple Music chosen, before the listener allowed whole songs: only then does its row ask.
  "settings-apple"() { STATES.preview(); slash("service"); },
  // Spotify used up the app's quota: still connected, with nothing to read until the time it gave.
  "spotify-limited"() { limitedUntil = Date.now() + 4 * 3600_000; ready(); send({ type: "player", spotify: "limited", resumeAt: limitedUntil, now: null, next: [] }); },
  "settings-limited"() { STATES["spotify-limited"](); slash("service"); },
  "import-preview"() {
    STATES.reply();
    send({ type: "import", stage: "preview", preview: { title: "Spotify extended streaming history", notice: "Nothing is saved until you add it.",
      paragraphs: ["41,208 plays from March 2014 to October 2026", "3,114 artists, 9,870 songs", "Most played: Van Morrison, Nick Drake, Miles Davis"] } });
  },
  "hover-track"() { STATES.reply(); return { hover: "[data-track]" }; },
  // A conversation's row under the pointer; the sidebar opens first where the window starts without it.
  "hover-row"() {
    STATES.long();
    setTimeout(() => { if (document.querySelector(".window.no-sidebar")) document.querySelector("[data-toggle-sidebar]").click(); }, 150);
    return { hover: ".loose .row", hoverAfter: 700 };
  },
  tooltip() { STATES.reply(); return { hover: "[data-new]" }; },
  "turn-tip"() { STATES.long(); return { hover: ".turns button:nth-child(2)" }; },
  narrow() { STATES.reply(); },
  // A newer Moondog at the top right: offered, downloading after the click, ready, and named in its tooltip.
  "update-available"() { STATES.reply(); setUpdate({ phase: "available", version: "0.2.0-beta.4" }); },
  "update-downloading"() { STATES.reply(); setUpdate({ phase: "downloading", version: "0.2.0-beta.4", progress: 0.4, installing: true }); },
  "update-ready"() { STATES.reply(); setUpdate({ phase: "ready", version: "0.2.0-beta.4" }); },
  // Copy and Edit under a message, and Copy and Branch under a reply, while the pointer is on them.
  "message-tools"() { STATES.reply(); return { hover: ".you p" }; },
  "reply-tools"() { STATES.reply(); return { hover: ".reply .text" }; },
  "branch-tip"() { STATES.reply(); return { hover: ".reply .message-tools .tool:nth-child(2)" }; },
  // Edit opens the message in its own place; Branch moves to a new conversation that ends with that reply.
  editing() {
    ready({ transcript: conversation([["What have I been playing at night?", SHORT], ["Something slower for the walk home, nothing with drums", REPLY]]) });
    player({ index: 1 });
    setTimeout(() => document.querySelectorAll(".you .message-tools .tool:nth-child(2)")[1].click(), 150);
  },
  branched() {
    ready({ transcript: conversation([["What have I been playing at night?", REPLY], ["Something slower for the walk home", SHORT]]) });
    player({ index: 1 });
    setTimeout(() => document.querySelector(".reply .message-tools .tool:nth-child(2)").click(), 150);
  },
  // A message sent with a reply that outgrows the window: the message stays in view under the record.
  hold() {
    STATES.long();
    setTimeout(() => {
      const input = document.querySelector("[data-input]");
      input.value = "Something slower for the walk home";
      document.querySelector("[data-form]").requestSubmit();
    }, 300);
  },
  "update-tip"() { STATES["update-available"](); return { hover: "[data-update]" }; },
  // Whole Apple Music songs through the helper, once Apple allows them.
  whole() {
    music.whole = true;
    ready({ transcript: [{ role: "user", text: "Play Pink Moon, the whole album" }, { role: "assistant", id: "t0", text: "Starting *Pink Moon* from the top." }], playbackService: "apple_music" });
    silent();
    setTimeout(() => send({ type: "preview", id: "p2", tracks: WHOLE.map((title, index) => ({ title, artist_credit: "Nick Drake",
      preview_url: "https://audio-ssl.itunes.apple.com/harness.m4a", catalog_url: `https://music.apple.com/album/harness?i=14408412${65 + index}` })) }), 200);
  },
  preview() {
    ready({ transcript: [{ role: "user", text: "Play me a few previews of Nick Drake" }, { role: "assistant", id: "t0", text: "Here are three previews from *Pink Moon*." }], playbackService: "apple_music" });
    silent();
    const art = "https://is1-ssl.mzstatic.com/image/thumb/Music/harness/600x600bb.jpg";
    send({ type: "preview", id: "p1", album: { artwork_url: art }, tracks: ["Pink Moon", "Place to Be", "Road"].map((title) => ({ title, artist_credit: "Nick Drake",
      preview_url: "https://audio-ssl.itunes.apple.com/harness.m4a", catalog_url: "https://music.apple.com/album/harness", artwork_url: art })) });
  },
};

// Conversations change as the core would change them, so the sidebar's menus, drags and selections can be tried.
function relabel(data) {
  const ids = data.ids ?? [data.id];
  if (data.type === "label") for (const session of SESSIONS) if (ids.includes(session.id)) Object.assign(session, data.patch);
  if (data.type === "delete") SESSIONS.splice(0, SESSIONS.length, ...SESSIONS.filter((session) => !ids.includes(session.id)));
  if (data.type === "folder-save" && !data.id) {
    const folder = { id: `f${FOLDERS.length + 1}`, name: data.name, position: FOLDERS.length };
    FOLDERS.push(folder);
    for (const session of SESSIONS) if (data.moveSessions?.includes(session.id)) session.folderId = folder.id;
  }
  send({ type: "sessions", sessions: SESSIONS, folders: FOLDERS, current: "s1", running: [] });
}

core.onmessage = ({ data }) => {
  if (!data?.type) return;
  window.__harness?.sent.push(data);
  if (data.type === "prompt" && window.__harness.onPrompt) return window.__harness.onPrompt(data);
  // The request On Air sends, while a state waits for it: a reply that starts the stream and is still
  // making its first track.
  if (data.type === "prompt" && onAirNext) {
    onAirNext = false;
    airTurn = "air-turn";
    send({ type: "turn", state: "start", id: airTurn, text: data.text, session: null });
    send({ type: "activity", id: airTurn, call: 1, tool: "moondog_start_stream", args: {}, state: "running", session: null });
    setTimeout(() => setOnAir(stream("starting", 0)), 250);
    return;
  }
  // Off air: the stream ends and its record stops; the reply starting it, if any, stops too.
  if (data.type === "on-air-stop" && onAir) {
    setOnAir(null, "asked");
    send({ type: "preview-control", id: AIR_QUEUE, action: "stop" });
  }
  if (data.type === "cancel" && airTurn) {
    send({ type: "turn", state: "end", id: airTurn, text: "", status: "aborted", receipts: [], session: null });
    airTurn = null;
  }
  if (data.type === "new") { shown = []; send({ type: "session", current: null, transcript: [] }); }
  if (["label", "delete", "folder-save"].includes(data.type)) relabel(data);
  if (data.type.startsWith("library-")) library(data);
  if (data.type === "models") send({ type: "models", providers });
  if (data.type === "problem-report") send({ type: "problem-report", text: "Moondog 0.4.0-beta.13\nSystem: darwin 27.3.0 arm64, Node 24.22.0\nServer: running, this process open for 312 min\nModel: deepseek/deepseek-chat\nMusic service: apple_music\nRecent errors:\n  4 min ago, model: ECONNRESET (2 times)\n  51 min ago, tool: library_not_ready\nLog: ~/.local/state/moondog/server.log" });
  if (data.type === "provider-models") send({ type: "provider-models", provider: data.provider,
    models: (PROVIDER_MODELS[data.provider] ?? []).map(([id, name]) => ({ id, name })) });
  if (data.type === "model-list") sendList();
  if (data.type === "model-roles") sendRoles();
  if (data.type === "model-role") { roleChoices[data.role] = data.choice ?? null; sendRoles(); }
  if (data.type === "list-model") {
    listed = listed.filter(([provider, model]) => provider !== data.provider || model !== data.model);
    if (data.listed) listed.push([data.provider, data.model]);
    sendList();
  }
  if (data.type === "order-models") {
    const at = ([provider, model]) => data.models.findIndex((entry) => entry.provider === provider && entry.model === model);
    listed = [...listed].sort((left, right) => at(left) - at(right));
    setTimeout(sendList, 150);
  }
  // A new default answers at once, which ends the first run's model step.
  if (data.type === "default-model") {
    defaultModel = { ...defaultModel, provider: data.provider, model: data.model };
    if (!listed.some(([provider, model]) => provider === data.provider && model === data.model)) listed.push([data.provider, data.model]);
    sendList();
    send({ type: "status", ...status, model: { ...status.model, state: "configured", provider: data.provider, model: data.model }, firstRun: over(status.firstRun && { ...status.firstRun, model: true }) });
  }
  if (data.type === "default-effort") { defaultModel = { ...defaultModel, effort: data.effort === "default" ? undefined : data.effort }; sendList(); }
  if (data.type === "endpoint-save") setTimeout(() => send({ type: "endpoint", state: "error", code: "endpoint_models_unavailable" }), 300);
  // A model sign-in: a key pasted into the sheet, or ChatGPT's page opened in the browser. The provider
  // then opens to its models.
  if (data.type === "sign-in" && data.provider !== "spotify") {
    signingIn = data.provider;
    const provider = providers.find((entry) => entry.id === data.provider);
    if (data.method === "oauth") send({ type: "auth-event", provider: data.provider, kind: "auth_url", url: "https://auth.example.com/sign-in", opened: true });
    else send({ type: "auth-prompt", id: "key", provider: data.provider, kind: "secret", message: `Paste your ${provider?.name ?? "provider"} API key.`, placeholder: "sk-…" });
  }
  if (data.type === "sign-in-cancel") send({ type: "sign-in", provider: null, state: "cancelled" });
  if (data.type === "auth-answer") {
    const provider = providers.find((entry) => entry.id === signingIn);
    const { more, ...signed } = { ...provider, signedIn: true, source: "saved", method: "api_key" };
    // As the core lists them: a provider that waited under More providers moves up, before the endpoints.
    const rest = providers.filter((entry) => entry !== provider);
    const before = more ? rest.findIndex((entry) => entry.signIn === "endpoint" || entry.more) : providers.indexOf(provider);
    rest.splice(before < 0 ? rest.length : before, 0, signed);
    providers = rest;
    send({ type: "sign-in", provider: provider.id, state: "done" });
  }
  if (data.type === "first-run-done") send({ type: "status", ...status, firstRun: { ...status.firstRun, needed: false } });
  // An invite code for Moondog's own model: any code is taken, and the model answers at once, which ends
  // the first run's model step.
  if (data.type === "invite-save") {
    providers = providers.map((entry) => (entry.signIn === "invite" ? { ...entry, signedIn: true, source: "saved" } : entry));
    send({ type: "invite", state: "saved" });
    send({ type: "status", ...status, model: { ...status.model, state: "configured", provider: "moondog", model: "moondog" }, firstRun: over(status.firstRun && { ...status.firstRun, model: true }) });
  }
  // An import added to the profile: saved a moment later, and the profile posted in the conversation.
  if (data.type === "import-commit") {
    send({ type: "import", stage: "saving" });
    setTimeout(() => {
      send({ type: "import", stage: "done", receipt: { plays: 41208, duplicates: 0, tracks: null, evidence: null, already: false } });
      send({ type: "local", session: "s1", markdown: PROFILE });
    }, 1200);
  }
  if (data.type === "devices" && limitedUntil) send({ type: "devices", devices: [], error: "limited", resumeAt: limitedUntil });
  else if (data.type === "devices") send({ type: "devices", devices: [
    { ref: "0", name: "Mac mini", type: "Computer", active: true, restricted: false },
    { ref: "1", name: "Kitchen", type: "Speaker", active: false, restricted: false },
    { ref: "2", name: "Pixel 9", type: "Smartphone", active: false, restricted: false } ] });
  if (data.type === "memories" || data.type === "settings") send({ type: "memories", state: "ready", memories: [
    { id: "m1", text: "Prefers records with the room noise left in.", kind: "preference" },
    { id: "m2", text: "Doesn't like live recordings unless asked.", kind: "preference" },
    { id: "m3", text: "Listens to Cantonese classics on Sunday mornings.", kind: "fact" } ] });
  if (data.type === "settings") send({ type: "status", ...status });
  if (data.type === "taste") send(tastePage());
  if (data.type === "taste-why") send({ type: "taste-why", key: data.key, evidenceId: data.evidenceId,
    basis: "Counted from 212 plays in your Spotify history between 2019 and 2026; 182 of them ran past 30 seconds.",
    limit: "Play counts show attention, not how much you like it. A song left on repeat while working counts the same as one you chose.",
    confidence: 0.82 });
  if (data.type === "taste-choice") {
    const key = data.target.entityType === "track" ? `track:${data.target.label.toLowerCase()}|${data.target.artistCredit.toLowerCase()}` : `artist:${data.target.label.toLowerCase()}`;
    if (data.stance === "retract") taste.choices.delete(key); else taste.choices.set(key, data.stance);
    send(tastePage());
  }
  if (data.type === "taste-report") send({ type: "local", session: "s1", markdown: "# Your listening\n\n18,406 plays · 1,212.5 h · 3,904 tracks\n\n## Across the years\n\n1. The Hollow Pines\n2. Juniper & Vale\n3. Okara Strings" });
  if (data.type === "control") {
    if (data.action === "pause" || data.action === "resume") player({ playing: data.action === "resume" });
    if (data.action === "next") player({ index: (last.index + 1) % TRACKS.length, fraction: 0, playing: true });
    if (data.action === "jump") player({ index: (last.index + data.ahead) % TRACKS.length, fraction: 0, playing: true });
    if (data.action === "previous") player({ fraction: 0 });
    if (data.action === "seek") player({ fraction: data.positionMs / TRACKS[last.index].durationMs });
  }
  // The host's picks for Up next, a moment later, as the model and the service search would take.
  if (data.type === "up-next-proposals") {
    setTimeout(() => send({ type: "up-next-proposals", key: data.key, songs: TRACKS.slice(4, 6).map((track, at) => ({ ref: `h${at}`, title: track.title, artists: track.artists, image: track.image })) }), 200);
  }
  if (data.type === "up-next-queue") send({ type: "up-next-queued", ref: data.ref, state: "queued" });
  // Choices made in Settings stick, as the core would keep them.
  if (data.type === "language") send({ type: "status", ...status, locale: data.locale });
  if (data.type === "music-service") send({ type: "status", ...status, playbackService: data.service, firstRun: over(status.firstRun && { ...status.firstRun, service: data.service }) });
  if (data.type === "netease-check") { send({ type: "status", ...status, ...neteaseCheck }); send({ type: "netease-checked" }); }
  if (data.type === "generation") {
    const generation = { ...status.generation, enabled: data.enabled === true, ...(data.path ? { path: data.path } : {}) };
    send({ type: "status", ...status, generation: { ...generation, state: generation.enabled ? generation.install : "off" } });
    send({ type: "generation-checked" });
  }
  if (data.type === "generation-check") { send({ type: "status", ...status }); send({ type: "generation-checked" }); }
  if (data.type === "generation-install") download(data.model);
  if (data.type === "generation-cancel") {
    clearInterval(downloading);
    downloading = null;
    setupSent({ ...status.generation.setup, job: null });
  }
  if (data.type === "generation-remove") {
    const setup = status.generation.setup;
    const next = { ...setup, models: { ...setup.models, [data.model]: { state: "absent", bytes: 0, total: MODEL_BYTES[data.model] } } };
    setupSent(next);
    const other = Object.keys(next.models).find((id) => next.models[id].state === "ready");
    send({ type: "status", ...status, generation: status.generation.model === data.model ? generationOf({ setup: next, model: other ?? data.model, enabled: Boolean(other) && status.generation.enabled }) : { ...status.generation, setup: next } });
  }
  if (data.type === "generation-model") send({ type: "status", ...status, generation: generationOf({ setup: status.generation.setup, model: data.model, enabled: status.generation.enabled }) });
  if (data.type === "model") {
    send({ type: "status", ...status, model: { ...status.model, state: "configured", provider: data.provider, model: data.model }, firstRun: over(status.firstRun && { ...status.firstRun, model: true }) });
  }
  if (data.type === "effort") send({ type: "status", ...status, model: { ...status.model, effort: data.effort === "default" ? null : data.effort } });
  if (data.type === "branch") {
    const end = shown.findLastIndex((turn) => turn.role === "assistant" && turn.entry === data.entry);
    shown = shown.slice(0, end + 1);
    send({ type: "session", current: "s1-branch", transcript: shown });
    send({ type: "branched", session: "s1-branch" });
  }
  // A waiting message leaves the queue, dropped or taken back into the composer.
  if (data.type === "unqueue") {
    const taken = queued.find((item) => item.id === data.id);
    queued = queued.filter((item) => item !== taken);
    sendQueued();
    if (taken && data.back) send({ type: "unqueued", id: taken.id, text: taken.text, libraryRef: taken.libraryRef, session: null });
  }
  // A message sent while a reply runs waits its turn.
  if (data.type === "prompt" && answering) {
    queued.push({ id: data.key, text: data.text, libraryRef: data.libraryRef, albumCandidates: data.albumCandidates });
    sendQueued();
  } else if (data.type === "prompt" || data.type === "edit") reply(data);
};
// A reply arriving word by word, so streaming can be watched rather than posed. The next waiting
// message goes when it ends.
function reply({ text, key, libraryRef, albumCandidates }, waited = null) {
  const id = `live-${Math.random().toString(36).slice(2)}`;
  answering = true;
  send({ type: "turn", state: "start", id, key: key ?? waited, text, libraryRef, session: null, ...(waited ? { queued: waited } : {}) });
  const tool = albumCandidates ? "moondog_show_records" : "moondog_spotify_search";
  send({ type: "activity", id, call: 1, tool, args: {}, state: "running", session: null });
  // The preview varies the group size without pretending to know the listener's history.
  const demo = window.__harness.state === "library-albums" && document.querySelector(".album-browser:not([hidden])");
  let answer = REPLY;
  if (demo) {
    const selected = libraryRef?.startsWith("albums:") ? JSON.parse(libraryRef.slice(7)) : [];
    const ids = albumCandidates ? albumCandidates.slice(0, 1 + Math.floor(Math.random() * 3))
      : selected.length ? selected : ["album:pink moon|nick drake", "album:harvest moon|neil young", "album:kind of blue|miles davis"];
    send({ type: "library-point", id, ids, session: null });
    const zh = document.documentElement.lang.startsWith("zh");
    answer = albumCandidates
      ? (zh ? "这次从这里开始。预览使用随机选曲，未连接模型。" : "Start here. This preview uses random picks without a model.")
      : selected.length
      ? (zh ? "已按你选择的顺序排好。点左上角返回原来的位置。" : "Here they are in the order you picked them. Go back to return to your place.")
      : (zh ? "从 Nick Drake 的木吉他开始，让 Neil Young 加一点摇摆，最后听 Miles Davis 的小号。" : "Start with Nick Drake’s guitar. Let Neil Young add a little swing before Miles Davis comes in.");
  }
  const words = answer.split(" ");
  let sent = 0;
  const timer = setInterval(() => {
    if (sent === Math.min(9, Math.floor((words.length - 1) / 3) * 3)) send({ type: "activity", id, call: 1, tool, args: {}, state: "done", session: null });
    send({ type: "text", id, delta: `${words.slice(sent, sent + 3).join(" ")} `, session: null });
    sent += 3;
    if (sent >= words.length) {
      clearInterval(timer);
      send({ type: "turn", state: "end", id, text: answer, status: "complete", receipts: demo ? [] : played(1), session: null });
      answering = false;
      const next = queued.shift();
      if (next) { sendQueued(); reply(next, next.id); }
    }
  }, 60);
}

window.__harness = {
  states: Object.keys(STATES),
  setState(name) {
    const state = STATES[name];
    if (!state) throw new Error(`No harness state called ${name}`);
    // A check script reads which state it runs in.
    window.__harness.state = name;
    return state() ?? null;
  },
  state: null,
  send,
  // What the app's listening sends while music plays, for checks of what moves with it.
  hear,
  player,
  collection,
  tastePage,
  // What the window sent the stand-in core, for checks.
  sent: [],
};
