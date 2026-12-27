// Stands in for the desktop app's preload and core process, so the app's own window plays the page's
// scene. The core's side is the app's window-room, on the scene's agent and Music app (agent.mjs,
// application.mjs); the director (director.mjs) moves the pointer and types, as a visitor would.
import { coverPalette } from "../../app/renderer/mood.mjs";
import { SceneAgent, openSceneRoom } from "./agent.mjs";
import { SceneApplication, createSceneMusicApp } from "./application.mjs";
import { createClock, direct } from "./director.mjs";
import { EXCHANGES, IDENT, MODEL } from "./scene.mjs";

// The window is one frame among the page's words, and nobody types in it. It never takes focus, so
// playing the scene never scrolls the page or takes its keys.
HTMLElement.prototype.focus = function focusNowhere() {};
// Safari has no idle callbacks, which the record uses to work out its frames ahead; a short wait stands in.
window.requestIdleCallback ??= (run) => setTimeout(run, 50);
window.cancelIdleCallback ??= clearTimeout;

// The page plays the music when the visitor turns the sound on (page.mjs); a page plays sound only after a
// click on it, and nobody clicks in here. The scene tells it which song plays from when, and the cover's
// colours, read as the window reads them, so the whole page takes the cover's light; and when it ends.
const tell = (news) => { if (window.parent !== window) window.parent.postMessage({ source: "moondog-scene", ...news }, location.origin); };
function playing(song, startedAt) {
  tell({ song: song.sound ? { sound: song.sound, startedAt } : null });
  void coverPalette(song.image).then((mood) => tell({ mood }));
}

const quick = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clock = createClock({ quick });
const musicApp = createSceneMusicApp({ onPlay: playing });
const application = new SceneApplication({ musicApp });
const agent = new SceneAgent({ application, musicApp, clock, exchanges: EXCHANGES, model: MODEL });

openSceneRoom({ application, agent, access: { signIn: "api_key", source: "environment" } });

// The page says when the scene may begin (page.mjs): on the visitor's own click on its cover, or on its
// own after a while. The station's ident starts then, so the music answers the visitor's click, and again
// on each later click on the record's arm, while Moondog picks, before the first song; one already
// playing plays on. The needle's lift at the end stops the music.
const ident = () => tell({ song: { sound: IDENT, startedAt: Date.now() } });
const begin = Promise.withResolvers();
let begun = false;
addEventListener("message", (event) => {
  if (event.origin !== location.origin || event.data?.source !== "moondog-page") return;
  if (event.data.start && !begun) {
    begun = true;
    ident();
    begin.resolve();
  }
  // The page may load after this frame; it asks, and hears that the scene is ready.
  if (event.data.ask) tell(ready);
});
// Ready, with the sounds the first moments play, so the page can load them while its cover shows.
const ready = { ready: true, sounds: [IDENT, ...EXCHANGES[0].songs.slice(0, 1).map((song) => song.sound)] };
tell(ready);

void direct({ clock, agent, request: EXCHANGES[1].request, quick, begin: begin.promise, needle: ident, ending: () => tell({ song: null, mood: null }) });
