// Chance for whatever moves in the window, so nothing repeats and no two starts are alike.

/** A rate that wanders between `low` and `high`: each call moves it on by `seconds` and gives it, always smooth, toward a new place every `every` seconds or so. */
export function wander(low, high, every, random = Math.random) {
  const pick = () => low + (high - low) * random();
  let from = pick(), to = pick(), at = 0, long = every * (0.5 + random());
  return (seconds) => {
    at += seconds;
    if (at >= long) { from = to; to = pick(); at = 0; long = every * (0.5 + random()); }
    const k = at / long;
    return from + (to - from) * k * k * (3 - 2 * k);
  };
}
