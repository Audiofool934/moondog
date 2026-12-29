// The page hears its own music, so the scenes on it move with it as they do in the app. There the Mac's helper listens
// (app/native/listen.swift); here a web page hears what it plays itself, reads the same few numbers from it by the same
// rules, and gives them to the app's own motion (app/renderer/music-motion.mjs). The tempo is left out, and the motion
// then keeps a slow pace of its own.
import { motion } from "../app/renderer/music-motion.mjs";

const EVERY_MS = 33;
// The pitch classes change slowly, and are read on every third turn.
const CHROMA_EVERY = 3;
const SILENT_DB = -60;
const decibels = (samples) => 20 * Math.log10(Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length) || 1e-6);

/** Listens to what is connected to `input`, while `listen(true)`. */
export function createHearing(context, hear = motion.hear) {
  const input = context.createGain();
  const analyser = (size) => {
    const node = context.createAnalyser();
    node.fftSize = size;
    node.smoothingTimeConstant = 0;
    input.connect(node);
    return node;
  };
  const short = analyser(2048), long = analyser(8192);
  const samples = new Float32Array(short.fftSize);
  const spectrum = new Float32Array(short.frequencyBinCount), pitches = new Float32Array(long.frequencyBinCount);
  let before = new Float32Array(spectrum.length);
  let rises = [];
  let chroma = Array(12).fill(0);
  let peak = -20, turns = 0, silent = 0, quiet = true, timer = 0;

  function rest() {
    if (!quiet) hear({ type: "sound", quiet: true });
    quiet = true;
    rises = [];
  }
  function pitchClasses() {
    long.getFloatFrequencyData(pitches);
    const hertz = context.sampleRate / long.fftSize, classes = Array(12).fill(0);
    for (let bin = Math.ceil(100 / hertz); bin * hertz < 2000; bin += 1) {
      const note = Math.round(69 + 12 * Math.log2(bin * hertz / 440));
      classes[note % 12] += 10 ** (pitches[bin] / 10);
    }
    const most = Math.max(...classes);
    return most > 0 ? classes.map((value) => value / most) : classes;
  }
  // How far a rise in the whole spectrum stands above the last second's, from 0 to 1: a drum, or a struck chord.
  function struck() {
    short.getFloatFrequencyData(spectrum);
    const now = spectrum.map((value) => Math.log1p(100 * short.fftSize * 10 ** (value / 20)));
    const rise = now.reduce((sum, value, bin) => sum + Math.max(0, value - before[bin]), 0);
    before = now;
    rises = [...rises, rise].slice(-30);
    const mean = rises.reduce((sum, value) => sum + value, 0) / rises.length;
    const spread = Math.sqrt(rises.reduce((sum, value) => sum + (value - mean) ** 2, 0) / rises.length);
    return rises.length > 8 && rise > mean + 1.2 * spread ? Math.min(1, (rise - mean) / Math.max(3 * spread, 1e-6)) : 0;
  }
  function turn() {
    short.getFloatTimeDomainData(samples);
    const loud = decibels(samples);
    silent = loud < SILENT_DB ? silent + EVERY_MS : 0;
    if (silent > 500) return rest();
    if (quiet && silent) return;
    quiet = false;
    peak = Math.max(loud, peak - 0.6 * EVERY_MS / 1000);
    if (turns++ % CHROMA_EVERY === 0) chroma = pitchClasses();
    hear({ type: "sound", level: Math.min(1, Math.max(0, (loud - peak + 30) / 30)), pulse: struck(), tempo: 0, chroma });
  }
  return {
    input,
    listen(on) {
      if (on === Boolean(timer)) return;
      clearInterval(timer);
      timer = on ? setInterval(turn, EVERY_MS) : 0;
      if (!on) rest();
    },
  };
}
