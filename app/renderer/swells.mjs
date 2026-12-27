// Waves that stand all along a ridge and answer the music, each in its own way. The crests are spread over the whole
// width, so the movement is as much at one end as at the other, but nothing in it repeats: where each stands, how wide
// and how high it goes, which note it listens to and for how long are drawn by lot, anew each time.
import { wander } from "./wander.mjs";

// A crest breathes once in one, two or four sways of the music (music-motion.mjs), each beginning where chance has it.
const BREATHS = [1, 0.5, 0.5, 0.25];
const DEEP = 0.44;
// Of a crest's height, how much comes from how loud the music is; the rest is its note's.
const LOUD = 0.5;
// Seconds a crest listens to one note, and in which it turns to the next.
const LISTENS = [6, 16], TURNS = 1.2;

/** `count` crests from -reach to reach, `broad` times as wide as they need to be to tell them apart. */
export function createSwells({ count = 15, reach = 1, broad = 1, random = Math.random } = {}) {
  const between = (low, high) => low + (high - low) * random();
  const apart = reach * 2 / (count - 1);
  const crests = Array.from({ length: count }, (_, at) => ({
    home: -reach + apart * at, strays: wander(-0.55, 0.55, 16, random), size: wander(0.45, 1.3, 7, random),
    wide: apart * broad * between(0.38, 0.6), breath: BREATHS[Math.floor(random() * BREATHS.length)], begins: random(),
    note: Math.floor(random() * 12), left: between(0, LISTENS[1]), hears: 0, x: 0, high: 0,
  }));
  const swells = {
    /** Moves on: how loud it is and the twelve notes, each from 0 to 1, and how often the music has swayed. */
    step(seconds, { loud, notes, sway }) {
      for (const crest of crests) {
        crest.left -= seconds;
        if (crest.left < 0) { crest.left = between(...LISTENS); crest.turn = notes[crest.note] - notes[crest.note = Math.floor(random() * 12)] + (crest.turn ?? 0); }
        // A new note is taken up slowly, so its crest never jumps.
        crest.turn = (crest.turn ?? 0) * Math.exp(-seconds / TURNS);
        crest.x = crest.home + apart * crest.strays(seconds);
        const breath = 1 - DEEP + DEEP * Math.sin((sway * crest.breath + crest.begins) * Math.PI * 2);
        crest.high = Math.max(0, (loud * LOUD + (notes[crest.note] + crest.turn) * (1 - LOUD)) * crest.size(seconds) * breath);
      }
    },
    /** How high they stand at `x`, about 1 at the most. */
    height(x) {
      let height = 0;
      for (const { x: middle, wide, high } of crests) {
        const away = (x - middle) / wide;
        if (away > -3 && away < 3) height += high * Math.exp(-away * away);
      }
      return height;
    },
  };
  swells.step(0, { loud: 0, notes: new Float32Array(12), sway: 0 });
  return swells;
}
