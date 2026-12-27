// What CLAP2 is given of a piece of sound: a mel spectrogram in decibels, cut into 16 by 16 patches. The numbers
// are those of the model's own front end in OpenCLIP (audio/dsp.py and audio/naflex_audio.py).
const FFT = 1024;
const HOP = 320;
const MELS = 128;
const PATCH = 16;
const LOWEST_HZ = 50;
const BINS = FFT / 2 + 1;

const window_ = Float64Array.from({ length: FFT }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / FFT));
const cosines = Float64Array.from({ length: FFT / 2 }, (_, n) => Math.cos((2 * Math.PI * n) / FFT));
const sines = Float64Array.from({ length: FFT / 2 }, (_, n) => -Math.sin((2 * Math.PI * n) / FFT));
const reversed = Uint16Array.from({ length: FFT }, (_, n) => { let to = 0; for (let bit = 1, at = n; bit < FFT; bit *= 2, at >>= 1) to = to * 2 + (at & 1); return to; });

// In place, for FFT values already in bit-reversed order.
function transform(real, imaginary) {
  for (let size = 2; size <= FFT; size *= 2) {
    const half = size / 2;
    const step = FFT / size;
    for (let start = 0; start < FFT; start += size) {
      for (let k = 0; k < half; k += 1) {
        const a = start + k;
        const b = a + half;
        const cosine = cosines[k * step];
        const sine = sines[k * step];
        const re = real[b] * cosine - imaginary[b] * sine;
        const im = real[b] * sine + imaginary[b] * cosine;
        real[b] = real[a] - re; imaginary[b] = imaginary[a] - im;
        real[a] += re; imaginary[a] += im;
      }
    }
  }
}

const toMel = (hz) => 2595 * Math.log10(1 + hz / 700);
const toHz = (mel) => 700 * (10 ** (mel / 2595) - 1);
// Each mel band's first bin and its weights.
function melBands(rate) {
  const low = toMel(LOWEST_HZ);
  const high = toMel(rate / 2);
  const points = Array.from({ length: MELS + 2 }, (_, n) => toHz(low + ((high - low) * n) / (MELS + 1)));
  return Array.from({ length: MELS }, (_, band) => {
    const weights = [];
    let first = 0;
    for (let bin = 0; bin < BINS; bin += 1) {
      const hz = (bin * rate) / FFT;
      const weight = Math.min((hz - points[band]) / (points[band + 1] - points[band]), (points[band + 2] - hz) / (points[band + 2] - points[band + 1]));
      if (weight <= 0) continue;
      if (!weights.length) first = bin;
      weights.push(weight);
    }
    return { first, weights: Float64Array.from(weights) };
  });
}
const bandsAt = new Map();

/** The patches of one mono excerpt, frequency by frequency and in time order within each. */
export function soundPatches(samples, rate) {
  if (!bandsAt.has(rate)) bandsAt.set(rate, melBands(rate));
  const bands = bandsAt.get(rate);
  const frames = Math.floor(samples.length / HOP) + 1;
  const across = Math.ceil(frames / PATCH);
  const rows = MELS / PATCH;
  const patches = new Float32Array(rows * across * PATCH * PATCH);
  const place = (mel, frame) => ((Math.floor(mel / PATCH) * across + Math.floor(frame / PATCH)) * PATCH + (mel % PATCH)) * PATCH + (frame % PATCH);
  const real = new Float64Array(FFT);
  const imaginary = new Float64Array(FFT);
  const last = samples.length - 1;
  let floor = Infinity;
  for (let frame = 0; frame < frames; frame += 1) {
    const from = frame * HOP - FFT / 2;
    for (let n = 0; n < FFT; n += 1) {
      // The sound is mirrored at both ends.
      let at = Math.abs(from + n);
      if (at > last) at = 2 * last - at;
      real[reversed[n]] = samples[at] * window_[n];
    }
    imaginary.fill(0);
    transform(real, imaginary);
    for (let mel = 0; mel < MELS; mel += 1) {
      const { first, weights } = bands[mel];
      let power = 0;
      for (let n = 0; n < weights.length; n += 1) power += weights[n] * (real[first + n] ** 2 + imaginary[first + n] ** 2);
      const level = 10 * Math.log10(Math.max(power, 1e-10));
      floor = Math.min(floor, level);
      patches[place(mel, frame)] = level;
    }
  }
  // The last patch is filled up with the quietest level heard.
  for (let frame = frames; frame < across * PATCH; frame += 1) for (let mel = 0; mel < MELS; mel += 1) patches[place(mel, frame)] = floor;
  return { patches, shape: [1, rows * across, PATCH * PATCH] };
}
