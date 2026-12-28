// The composer: the edge of a giant record. The words stand on the smooth band between its grooves, where a pressing
// plant scratches its own small messages, and they follow the record's curve. Images for the next message stand
// over the words on the same band. The grooves are the main record's (engraving.mjs), seen on the same old picture tube:
// pieces of them are missing, a beam draws them in fine lines a little out of true, and light spreads round them. They
// take a trace of the playing cover's colours, and stand wider where it is light. Nothing here moves by itself.
//
// The text area still does all the work: it takes the keys, the input method, the pointer and the screen reader. It is
// only unseen (opacity 0), and its words, caret and selection are drawn along the curve from where it lays them out. It
// slides so that the spot in use, the pointer's or the caret's, lies where the curve shows it: a click lands on the
// letter under it, and an input method opens its list beside the caret.
import { look, onLook } from "./halftone.mjs";
import { lineBegins } from "./picture-tube.mjs";

/** The giant record's radius to the top of the composer, in CSS px. */
export const RADIUS = 2600;
// Grooves over the band and under it, the px from one to the next over it and under it, how far over them the rim's thin line runs, and the
// smooth px beside the words.
const OVER = 3, UNDER = 7, PITCH = 6, UNDER_PITCH = 7.5, RIM = 20, MARGIN = 7, UNDER_MARGIN = 5;
// The px the drawing reaches over the band. style.css keeps 26 of them clear.
const REACH = 40;
// The px over which it fades out beside a panel.
const FADE = 96;
// The share of the cover's colour in the lines, and the strength of a line and of the light round it, by day and by night.
const TRACE = 0.3, INK = { light: 0.5, dark: 0.5 }, GLOW = { light: 0.2, dark: 0.3 };
// The words keep the middle of the record while that leaves them this many px.
const LEAST = 160;

/**
 * The curve, for a composer `width` px wide. bend(x, y) is where a point of the flat composer lies on it, with its
 * `turn` in radians; flatten(x, y) is the way back; sag is how far its ends hang below its middle.
 */
export function arc(width, radius = RADIUS) {
  const centre = width / 2;
  return {
    bend(x, y) { const r = radius - y, turn = (x - centre) / r; return { x: centre + r * Math.sin(turn), y: radius - r * Math.cos(turn), turn }; },
    flatten(x, y) { const across = x - centre, down = radius - y, r = Math.hypot(across, down); return { x: centre + Math.atan2(across, down) * r, y: radius - r }; },
    sag: radius - Math.sqrt(radius * radius - centre * centre),
  };
}

// Letters that join or stack across signs keep whole words: bent one by one they would come apart.
const JOINED = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}\p{Script=Mongolian}]/u;
const LEFTWARD = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}]/u;
const signs = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const words = new Intl.Segmenter(undefined, { granularity: "word" });

/** The pieces a text is bent in, as { segment, index }: one sign each, or one word where its letters join. */
export function pieces(text) {
  if (!JOINED.test(text)) return [...signs.segment(text)].map(({ segment, index }) => ({ segment, index }));
  return [...words.segment(text)].flatMap(({ segment, index }) => (JOINED.test(segment) ? [{ segment, index }]
    : [...signs.segment(segment)].map((each) => ({ segment: each.segment, index: index + each.index }))));
}

/** Draws the composer's words and the record's grooves, and places its buttons and the images in `tray`. Returns { cover(tones) }, for the playing cover's light (mood.mjs). */
export function recordEdge({ composer, field, input, tray, room }) {
  const add = (tag, name) => {
    const node = document.createElement(tag);
    node.className = name;
    node.setAttribute("aria-hidden", "true");
    field.append(node);
    return node;
  };
  const grooves = add("canvas", "grooves"), ruler = add("div", "words-ruler"), drawn = add("div", "bent-words");
  let curve = arc(field.offsetWidth);
  let tones = null;
  let colour = look();
  let composing = null;
  let pointer = null;
  let held = false;
  let caretAt = null;
  let [laid, moved] = ["", false];

  // ── The words ──
  const put = (node, { x, y, width, height }) => {
    const at = curve.bend(x + width / 2, y + height / 2);
    node.style.cssText = `width:${width}px;height:${height}px;line-height:${height}px;transform:translate(${at.x - width / 2}px,${at.y - height / 2}px) rotate(${at.turn}rad)`;
    return node;
  };
  const node = (tag, text = "") => { const made = document.createElement(tag); made.textContent = text; return made; };

  function write() {
    const value = input.value, text = value || input.placeholder, style = getComputedStyle(input), line = Number.parseFloat(style.lineHeight);
    if (!input.clientWidth) return;
    Object.assign(ruler.style, { left: `${input.offsetLeft}px`, top: `${input.offsetTop}px`, width: `${input.clientWidth}px`, direction: style.direction });
    // A sign of no width ends the text, so an empty last line has a place too.
    ruler.textContent = `${text}\u200b`;
    const from = ruler.getBoundingClientRect(), range = document.createRange();
    const [left, top] = [input.offsetLeft - from.left, input.offsetTop - input.scrollTop - from.top];
    const [first, last] = [input.offsetTop, input.offsetTop + input.clientHeight];
    const box = (start, end) => {
      range.setStart(ruler.firstChild, start);
      range.setEnd(ruler.firstChild, end);
      const rect = [...range.getClientRects()].at(-1) ?? range.getBoundingClientRect();
      return { x: rect.left + left, y: rect.top + top + (rect.height - line) / 2, width: rect.width, height: line };
    };
    const shown = ({ y }) => y + line * 0.6 > first && y + line * 0.4 < last;
    // Words laid out anew, as when a panel opens beside them, keep the caret in view; the text area leaves its scroll as it was.
    if (moved && value && document.activeElement === input) {
      const { y } = box(Math.min(input.selectionEnd, text.length), Math.min(input.selectionEnd, text.length) + 1), was = input.scrollTop;
      moved = false;
      if (y < first) input.scrollTop += y - first; else if (y + line > last) input.scrollTop += y + line - last;
      if (input.scrollTop !== was) { write(); return; }
    }
    moved = false;
    // Of a long message only what is in view is measured: the first sign in view is found by halves.
    let start = 0;
    if (input.scrollTop > 0) {
      let end = text.length;
      while (start < end) { const middle = (start + end) >> 1; if (box(middle, middle + 1).y + line * 0.6 > first) end = middle; else start = middle + 1; }
      // From a break before it, so no sign or word is cut in two.
      while (start > 0 && !/\s/u.test(text[start - 1])) start -= 1;
    }
    const focused = document.activeElement === input, [a, b] = [input.selectionStart, input.selectionEnd];
    const signsShown = [], chosen = node("u");
    let caret = null;
    // About as many signs as six lines can hold, and the rest of the word they end in.
    const slice = text.slice(start, start + 2000);
    for (const { segment, index: at } of pieces(slice)) {
      const index = start + at, end = index + segment.length, place = box(index, end);
      if (place.y > last) break;
      if (value && a >= index && a < end) {
        // Inside a joined word the caret stands at its share of the word.
        const share = (a - index) / segment.length;
        caret = { ...place, x: place.x + place.width * (LEFTWARD.test(segment) ? 1 - share : share) };
      }
      if (!shown(place) || segment === "\n") continue;
      if (value && focused && index < b && end > a) chosen.append(put(node("i"), { ...place, x: place.x - 0.3, width: place.width + 0.6 }));
      const inComposition = composing && index >= composing[0] && index < composing[1];
      if (!segment.trim() && !inComposition) continue;
      const sign = put(node("span", segment), place);
      if (inComposition) sign.className = "composing";
      signsShown.push(sign);
    }
    caret ??= value ? box(Math.min(a, text.length), Math.min(a, text.length) + 1) : box(0, 0);
    caretAt = { x: caret.x, y: caret.y + line / 2 };
    const bar = focused && a === b && shown(caret) ? [put(node("b"), { x: caret.x - 1.25, y: caret.y + 2, width: 1.5, height: line - 4 })] : [];
    drawn.classList.toggle("empty", !value);
    drawn.replaceChildren(chosen, ...signsShown, ...bar);
    follow();
  }

  function follow() {
    let slide = [0, 0];
    if (pointer) { const flat = curve.flatten(pointer.x, pointer.y); slide = [pointer.x - flat.x, pointer.y - flat.y]; }
    else if (caretAt) { const at = curve.bend(caretAt.x, caretAt.y); slide = [at.x - caretAt.x, at.y - caretAt.y]; }
    input.style.translate = `${slide[0]}px ${slide[1]}px`;
  }

  // The words centre on the record, not between the buttons: the narrower side gets the room the wider one takes.
  function centre() {
    const own = (side) => Number.parseFloat(input.style[side]) || 0, wide = field.offsetWidth;
    const start = input.offsetLeft - own("marginLeft"), end = wide - input.offsetLeft - input.offsetWidth - own("marginRight"), most = Math.max(start, end);
    const even = wide - most * 2 >= LEAST;
    input.style.marginLeft = `${even ? most - start : 0}px`;
    input.style.marginRight = `${even ? most - end : 0}px`;
  }
  const lay = (item, x, y) => {
    const at = curve.bend(x, y);
    item.style.translate = `${at.x - x}px ${at.y - y}px`;
    item.style.rotate = `${at.turn}rad`;
  };
  function placeAround() {
    for (const button of field.querySelectorAll(":scope > button")) if (button.offsetWidth) lay(button, button.offsetLeft + button.offsetWidth / 2, button.offsetTop + button.offsetHeight / 2);
    for (const image of tray.children) lay(image, tray.offsetLeft + image.offsetLeft - field.offsetLeft + image.offsetWidth / 2, tray.offsetTop + image.offsetTop - field.offsetTop + image.offsetHeight / 2);
  }

  // ── The grooves ──
  // What never came through is chance, the same for as long as the window is open.
  const chance = Float32Array.from({ length: 1024 }, () => Math.random());
  const noise = (at, from) => {
    const whole = Math.floor(at), k = at - whole, [a, b] = [chance[(whole + from) & 1023], chance[(whole + from + 1) & 1023]];
    return a + (b - a) * k * k * (3 - 2 * k);
  };
  const smooth = (from, to, at) => { const k = Math.min(1, Math.max(0, (at - from) / (to - from))); return k * k * (3 - 2 * k); };
  const canvas = () => { const made = document.createElement("canvas"); return { made, on: made.getContext("2d") }; };
  const plain = canvas(), halo = canvas(), wash = canvas();
  const size = ({ made }, w, h) => { made.width = Math.max(1, Math.round(w)); made.height = Math.max(1, Math.round(h)); };

  function engrave() {
    const box = field.getBoundingClientRect(), hall = room.getBoundingClientRect();
    // The band begins over the images, when some wait.
    const over = tray.hidden ? 0 : field.offsetTop - tray.offsetTop;
    const ratio = devicePixelRatio || 1, width = hall.width, left = hall.left - box.left, above = REACH + over, height = Math.ceil(hall.bottom - box.top + above);
    if (!width || height <= above) return;
    const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
    [grooves.width, grooves.height] = [w, h];
    grooves.style.cssText = `left:${left}px;top:${-above}px;width:${width}px;height:${height}px`;
    size(plain, w, h);
    const { ink, dark } = colour, trace = TRACE * Math.min(1, colour.coverLight), scheme = dark ? "dark" : "light";
    const cx = box.width / 2 - left, cy = above + RADIUS, top = RADIUS + over + MARGIN;
    const g = plain.on;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);

    // One groove, as a shape for each unbroken piece: its ends run out to nothing, as the main record's do.
    const groove = (radius, row, strength, least, most, whole = false) => {
      const reach = Math.min(Math.max(cx, width - cx) + 8, radius), steps = Math.ceil(reach);
      const tone = (x) => tones?.(x / width, 0.3 + (0.4 * row) / (OVER + UNDER)) ?? { light: 0.5, colour: ink };
      const fill = g.createLinearGradient(0, 0, width, 0);
      for (let stop = 0; stop <= 16; stop += 1) {
        const { colour: own } = tone((stop / 16) * width), peak = Math.max(...own, 1);
        fill.addColorStop(stop / 16, `rgb(${ink.map((part, at) => Math.round(part * (1 - trace) + (own[at] / peak) * (dark ? 225 : 95) * trace)).join(" ")} / ${strength})`);
      }
      g.fillStyle = fill;
      g.beginPath();
      let piece = [];
      const close = () => {
        if (piece.length > 1) {
          const edge = ([turn, half], side) => [cx + Math.sin(turn) * (radius + half * side), cy - Math.cos(turn) * (radius + half * side)];
          piece.forEach((each, at) => g[at ? "lineTo" : "moveTo"](...edge(each, 1)));
          for (const each of piece.reverse()) g.lineTo(...edge(each, -1));
          g.closePath();
        }
        piece = [];
      };
      let light = 0.5;
      for (let along = -steps; along <= steps; along += 1) {
        const turn = along / radius, x = cx + Math.sin(turn) * radius;
        if (cy - Math.cos(turn) * radius > height + 4 || x < -8 || x > width + 8) { close(); continue; }
        if (!(along & 7)) light += ((dark ? tone(x).light : 1 - tone(x).light) - light) * 0.4;
        const lost = noise(along / 13 + row * 97.3 + 4096, 0) * 0.6 + noise(along / 3.6 + row * 41.7 + 4096, 512) * 0.4;
        const half = (least + (most - least) * light) * (whole ? 1 : smooth(-0.05, 0.05, lost - 0.32));
        if (half < 0.08) close(); else piece.push([turn, half]);
      }
      close();
      g.fill();
    };
    groove(top + RIM, 0, INK[scheme] * 0.5, 0.35, 0.45, true);
    for (let row = 0; row < OVER; row += 1) groove(top + row * PITCH, row + 1, INK[scheme] * (1 - row * 0.16), 0.75, 1.35);
    for (let row = 0; row < UNDER; row += 1) groove(RADIUS - field.offsetHeight - UNDER_MARGIN - row * UNDER_PITCH, OVER + row + 1, INK[scheme] * (0.85 - row * 0.09), 0.65, 1.1);

    // The beam: lines 3px apart, no two of which begin quite at the same place.
    const on = grooves.getContext("2d"), begins = lineBegins(h, ratio * 0.45), beam = Math.max(3, Math.floor(3 * ratio + 0.5));
    for (let y = 0; y < h; y += 1) {
      on.globalAlpha = 0.83 + 0.17 * Math.cos(((y + 0.5) / beam) * Math.PI * 2);
      on.drawImage(plain.made, 0, y, w, 1, begins[y], y, w, 1);
    }
    // The light spreads in a halo close by and a wash beyond: the picture made small and drawn large again.
    size(halo, w / ratio / 3, h / ratio / 3);
    halo.on.drawImage(plain.made, 0, 0, halo.made.width, halo.made.height);
    size(wash, w / ratio / 10, h / ratio / 10);
    wash.on.drawImage(halo.made, 0, 0, wash.made.width, wash.made.height);
    on.imageSmoothingQuality = "high";
    on.globalCompositeOperation = "destination-over";
    on.globalAlpha = GLOW[scheme] * 0.6;
    on.drawImage(halo.made, 0, 0, w, h);
    on.globalAlpha = GLOW[scheme] * 0.5;
    on.drawImage(wash.made, 0, 0, w, h);
    // The vinyl itself, as a thin film from the rim down.
    on.globalAlpha = 1;
    on.setTransform(ratio, 0, 0, ratio, 0, 0);
    on.beginPath();
    on.arc(cx, cy, top + RIM, 0, Math.PI * 2);
    on.fillStyle = `rgb(${ink.join(" ")} / ${dark ? 0.035 : 0.025})`;
    on.fill();
    // Beside an open sidebar or player the record fades out. At the window's own edge it runs on past it.
    on.globalCompositeOperation = "destination-in";
    const fade = on.createLinearGradient(0, 0, width, 0), share = Math.min(0.5, FADE / width);
    fade.addColorStop(0, hall.left > 1 ? "#0000" : "#000");
    fade.addColorStop(share, "#000");
    fade.addColorStop(1 - share, "#000");
    fade.addColorStop(1, hall.right < innerWidth - 1 ? "#0000" : "#000");
    on.fillStyle = fade;
    on.fillRect(0, 0, width, height);
  }

  // ── When to draw ──
  let frame = 0;
  let placed = false;
  const soon = (all = false) => {
    placed ||= all;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (placed) {
        placed = false;
        curve = arc(field.offsetWidth);
        composer.style.setProperty("--sag", `${curve.sag.toFixed(2)}px`);
        centre();
        const size = `${input.clientWidth} ${input.clientHeight}`;
        moved ||= size !== laid;
        laid = size;
        placeAround();
        engrave();
      }
      write();
    });
  };
  // The window sets the words itself too, when a conversation opens or a message goes; that says nothing by itself.
  const { get, set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  Object.defineProperty(input, "value", { configurable: true, get, set(value) { set.call(this, value); soon(); } });
  for (const type of ["input", "scroll", "focus", "blur", "select", "keyup"]) input.addEventListener(type, () => soon());
  document.addEventListener("selectionchange", () => { if (document.activeElement === input) soon(); });
  input.addEventListener("selectionchange", () => soon());
  new MutationObserver(() => soon()).observe(input, { attributes: true, attributeFilter: ["placeholder"] });
  const sizes = new ResizeObserver(() => soon(true));
  for (const each of [field, input, tray, room, composer]) sizes.observe(each);
  for (const button of field.querySelectorAll(":scope > button")) sizes.observe(button);
  new MutationObserver(() => soon(true)).observe(tray, { childList: true });
  onLook(() => { colour = look(); soon(true); });

  input.addEventListener("compositionstart", () => { pointer = null; composing = [input.selectionStart, input.selectionStart]; });
  input.addEventListener("compositionupdate", (event) => { if (composing) composing = [composing[0], composing[0] + event.data.length]; soon(); });
  input.addEventListener("compositionend", () => { composing = null; soon(); });
  addEventListener("keydown", () => { if (pointer) { pointer = null; follow(); } }, { capture: true });
  addEventListener("pointermove", (event) => {
    if (composing) return;
    const box = field.getBoundingClientRect(), at = { x: event.clientX - box.left, y: event.clientY - box.top };
    const near = held || (at.x > -20 && at.x < box.width + 20 && at.y > -20 && at.y < box.height + curve.sag + 10);
    if (!near && !pointer) return;
    pointer = near ? at : null;
    follow();
  }, { capture: true, passive: true });
  addEventListener("pointerdown", (event) => { held = event.target === input; }, { capture: true });
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, () => { held = false; }, { capture: true });
  soon(true);

  return { cover(next) { tones = next; soon(true); } };
}
