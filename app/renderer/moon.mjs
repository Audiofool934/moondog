// The moon over the window's scenes and on a song's poster wears its own phase of the day, worked out here from the date.
const DAY_MS = 86_400_000;
const J2000 = Date.UTC(2000, 0, 1, 12);
const sin = (degrees) => Math.sin(degrees * Math.PI / 180);

/** How far the moon is from one new moon to the next, 0 to 1 with full at a half, right to within an hour or two (Meeus, chapter 48). */
export function moonPhase(at = Date.now()) {
  const days = (at - J2000) / DAY_MS;
  const apart = 297.8502 + 12.19074912 * days, sun = 357.5291 + 0.98560028 * days, moon = 134.9634 + 13.06499295 * days;
  const angle = apart + 6.289 * sin(moon) - 2.1 * sin(sun) + 1.274 * sin(2 * apart - moon) + 0.658 * sin(2 * apart) + 0.214 * sin(2 * moon) + 0.11 * sin(apart);
  return ((angle / 360) % 1 + 1) % 1;
}
/** How much sunlight falls at x, y on the moon's face, its middle at 0 and its rim at 1, as the north sees it. The scenes' shader does the same. */
export function sunlit(x, y, phase) {
  // The soft edge lies outside a new moon and inside a full one, so neither has a rim of the other.
  const turn = Math.cos(phase * Math.PI * 2), edge = turn * Math.sqrt(Math.max(0, 1 - y * y));
  const k = Math.min(1, Math.max(0, ((phase < 0.5 ? x : -x) - edge) / 0.12 + 0.5 - turn / 2));
  return k * k * (3 - 2 * k);
}
