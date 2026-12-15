// Checks that a state of the window is printed, not glazed: no blur, no soft shadow, a screen that stands on whole
// device pixels, and no words too small or too faint to read.
// Run with MOONDOG_HARNESS_STATES=long,player,library-face,playlist,settings-appearance,first-run,taste
// MOONDOG_HARNESS_EVAL=check-halftone.mjs npm run harness, with MOONDOG_HARNESS_THEME for another theme and
// MOONDOG_HARNESS_SCALE for another density. A failure names what it found and exits with a nonzero status.
const SMALLEST = 12; // CSS px: no visible text is smaller
const SHOWN = 14; // of each kind of finding, how many the message names

// States set themselves up over a few timers, and an entrance fades in; the check reads the window at rest.
await new Promise((resolve) => setTimeout(resolve, 900));
await Promise.race([
  Promise.all(document.getAnimations().filter((each) => each.effect?.getComputedTiming().iterations !== Infinity).map((each) => each.finished.catch(() => {}))),
  new Promise((resolve) => setTimeout(resolve, 1500)),
]);

const found = { backdrop: [], blur: [], shadow: [], small: [], faint: [] };
const named = (node, pseudo = "") => {
  const data = [...node.attributes].filter((each) => each.name.startsWith("data-")).slice(0, 2).map((each) => `[${each.name}]`).join("");
  const classes = [...node.classList].slice(0, 3).map((each) => `.${each}`).join("");
  // The nearest thing above it with a class says where it is.
  let above = node.parentElement;
  while (above && !above.classList.length) above = above.parentElement;
  const inside = above ? `.${above.classList[0]} ` : "";
  return `${inside}${node.localName}${classes}${data}${pseudo}`;
};
const note = (kind, what) => { if (!found[kind].includes(what)) found[kind].push(what); };

// A computed list splits on the commas outside brackets.
const layers = (value) => { const list = []; let depth = 0; let each = ""; for (const mark of value) { if (mark === "(") depth += 1; if (mark === ")") depth -= 1; if (mark === "," && !depth) { list.push(each); each = ""; } else each += mark; } return [...list, each].map((text) => text.trim()).filter(Boolean); };
// A computed shadow is its colour and x, y, blur and spread in px; the third length is the blur.
const blurOf = (shadow) => Number.parseFloat(shadow.replace(/(?:rgba?|color|hsla?|lab|lch|oklab|oklch)\([^)]*\)/gu, "").match(/-?[\d.]+px/gu)?.[2] ?? "0");

// 1 to 3: every element and its two pseudo-elements, shown or not, so a rule waiting on a hidden panel is found too.
for (const node of document.querySelectorAll("body, body *")) {
  for (const pseudo of ["", "::before", "::after"]) {
    const style = getComputedStyle(node, pseudo || undefined);
    if (pseudo && (style.content === "none" || style.content === "normal")) continue;
    const backdrop = style.backdropFilter || style.webkitBackdropFilter || "none";
    if (backdrop !== "none") note("backdrop", `${named(node, pseudo)}: ${backdrop}`);
    if (/blur\(/u.test(style.filter)) note("blur", `${named(node, pseudo)}: ${style.filter}`);
    if (style.boxShadow !== "none" && layers(style.boxShadow).some((shadow) => blurOf(shadow) > 0)) note("shadow", `${named(node, pseudo)}: ${style.boxShadow}`);
  }
}

// 4: the screen's tile is a whole, even number of device pixels.
const root = getComputedStyle(document.documentElement);
const tileSide = Number.parseFloat(root.getPropertyValue("--ht-T")) * devicePixelRatio;
const whole = Math.round(tileSide);
const screen = Number.isFinite(tileSide) && Math.abs(tileSide - whole) < 0.01 && whole % 2 === 0 && whole >= 4;

// 5 and 6: the words a listener can see now. A word's strength is its colour's alpha times every opacity over it.
const faintest = Number.parseFloat(root.getPropertyValue("--a-3"));
const alphaOf = (colour) => {
  if (colour === "transparent") return 0;
  const slash = /\/\s*([\d.]+%?)\s*\)$/u.exec(colour)?.[1];
  const comma = /^rgba\((?:[^,]+,){3}\s*([\d.]+)\s*\)$/u.exec(colour)?.[1];
  const read = slash ?? comma;
  return read === undefined ? 1 : read.endsWith("%") ? Number.parseFloat(read) / 100 : Number.parseFloat(read);
};
const seen = (rect) => rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
const veiled = (node) => { let share = 1; for (let at = node; at instanceof Element; at = at.parentElement) share *= Number.parseFloat(getComputedStyle(at).opacity); return share; };
const off = (node) => Boolean(node.closest(":disabled, [aria-disabled='true']"));
const weigh = (node, style, what, pseudo = "") => {
  const size = Number.parseFloat(style.fontSize);
  if (size < SMALLEST - 0.01) note("small", `${named(node, pseudo)}: ${size}px "${what}"`);
  if (off(node)) return;
  const strength = alphaOf(style.color) * veiled(node);
  if (strength < faintest - 0.005) note("faint", `${named(node, pseudo)}: ${strength.toFixed(2)} "${what}"`);
};
let words = 0;
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
for (let text = walker.nextNode(); text; text = walker.nextNode()) {
  const holder = text.parentElement;
  if (!text.data.trim() || !holder || ["script", "style", "title", "template", "noscript"].includes(holder.localName)) continue;
  if (!holder.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) continue;
  const range = document.createRange();
  range.selectNodeContents(text);
  if (![...range.getClientRects()].some(seen)) continue;
  words += 1;
  weigh(holder, getComputedStyle(holder), text.data.trim().slice(0, 24));
}
// A field's own words, and its placeholder while that shows.
for (const field of document.querySelectorAll("input:not([type=hidden], [type=color], [type=range], [type=checkbox], [type=radio]), textarea")) {
  if (!field.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || !seen(field.getBoundingClientRect())) continue;
  if (field.value) weigh(field, getComputedStyle(field), field.value.slice(0, 24));
  else if (field.placeholder) weigh(field, getComputedStyle(field, "::placeholder"), field.placeholder.slice(0, 24), "::placeholder");
}

const said = { backdrop: "backdrop-filter", blur: "filter with a blur", shadow: "box-shadow with a blur radius", small: `text under ${SMALLEST}px`, faint: `text fainter than --a-3 (${faintest})` };
const failures = Object.entries(found).filter(([, list]) => list.length)
  .map(([kind, list]) => `${said[kind]}, ${list.length}: ${list.slice(0, SHOWN).join(" | ")}${list.length > SHOWN ? " | ..." : ""}`);
if (!screen) failures.unshift(`--ht-T is ${root.getPropertyValue("--ht-T").trim()} at ${devicePixelRatio} device px to one: ${tileSide} device px is not an even whole number`);
if (failures.length) throw new Error(failures.join("\n"));
return { halftone: "ok", tile: whole, words };
