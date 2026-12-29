import assert from "node:assert/strict";
import test from "node:test";
import { createHearing } from "../../site/hearing.mjs";

// A stand-in for Web Audio that plays one steady tone, or nothing.
function context(tone) {
  const sampleRate = 48_000;
  return {
    sampleRate,
    createGain: () => ({ connect() {} }),
    createAnalyser: () => ({
      fftSize: 2048,
      get frequencyBinCount() { return this.fftSize / 2; },
      getFloatTimeDomainData(out) { out.forEach((_, at) => { out[at] = tone.hertz ? 0.3 * Math.sin(2 * Math.PI * tone.hertz * at / sampleRate) : 0; }); },
      getFloatFrequencyData(out) { out.fill(-120); if (tone.hertz) out[Math.round(tone.hertz * this.fftSize / sampleRate)] = -12; },
    }),
  };
}

test("the page hears which note its music plays, and says once that it has gone quiet", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const tone = { hertz: 440 }, heard = [];
  const hearing = createHearing(context(tone), (message) => heard.push(message));
  hearing.listen(true);
  t.mock.timers.tick(330);
  const { type, level, tempo, chroma } = heard.at(-1);
  assert.deepEqual([type, tempo, chroma.indexOf(1)], ["sound", 0, 9]);
  assert.ok(level > 0.9 && level <= 1);
  assert.ok(chroma.every((value, note) => note === 9 || value < 0.01));

  tone.hertz = 0;
  t.mock.timers.tick(3000);
  assert.equal(heard.filter(({ quiet }) => quiet).length, 1);
  assert.equal(heard.at(-1).quiet, true);

  tone.hertz = 440;
  t.mock.timers.tick(66);
  assert.equal(heard.at(-1).quiet, undefined);
  hearing.listen(false);
  assert.equal(heard.at(-1).quiet, true);
  const count = heard.length;
  t.mock.timers.tick(1000);
  assert.equal(heard.length, count);
});
