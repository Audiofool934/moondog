// What the needle rubs off the record: fine grains that gather under it, lie down on the grooves behind it and ride away
// as the record turns, thinner and thinner, like the noise on an old tube. They come in ones and in flurries, and no two
// needles leave the same.
import { wander } from "./wander.mjs";

// Grains a second, at a pace that wanders.
const RATE = [10, 40];
// Seconds a grain takes to show, and then to settle where it was thrown.
const SHOWS = 0.45, SETTLES = 2.6;

export function needleGrains(random = Math.random) {
  const between = (low, high) => low + (high - low) * random();
  const lot = () => -Math.log(1 - random() * 0.98);
  // About the middle, most of them near it.
  const spread = () => random() + random() + random() - 1.5;
  const rate = wander(...RATE, 2.5, random);
  let grains = [];
  let next = 0;
  return {
    /** Moves on by some seconds, in which the record went round by `turned`. */
    step(seconds, turned) {
      for (const grain of grains) { grain.age += seconds; grain.behind += turned * (1 - grain.slips * Math.exp(-grain.age / SETTLES)); }
      grains = grains.filter((grain) => grain.behind < grain.reach);
      next -= seconds * rate(seconds);
      for (; next <= 0; next += lot()) {
        grains.push({
          age: 0, behind: between(0, 0.006), reach: Math.min(0.42, 0.045 + 0.09 * lot()), slips: between(-0.5, 0.6),
          from: spread() * 0.011, to: spread() * (random() < 0.25 ? 0.13 : 0.05), size: 0.5 + 0.8 * random() ** 2.5, long: between(0.8, 1.5), ink: between(0.6, 1),
        });
      }
    },
    /** Each grain: how far behind the needle in turns, how far outward from its groove, its size and shape, and its strength. */
    list: () => grains.map(({ age, behind, reach, from, to, size, long, ink }) => {
      const left = Math.min(1, (1 - behind / reach) / 0.35), shown = Math.min(1, age / SHOWS);
      return { behind, off: from + (to - from) * (1 - Math.exp(-age / SETTLES)), size: size * (0.6 + 0.4 * left), long, strong: ink * left * shown * shown * (3 - 2 * shown) };
    }),
    clear() { grains = []; next = 0; },
  };
}
