// The listener's history pressed as a record, at the top of the taste page. The groove is one spiral from the
// rim to the label, a turn a unit of time: a year, a quarter, a month or a week, whichever gives between four
// and fourteen turns, so a short history is a small single and a long one an album. Each turn is a band
// of fine engraved lines, and the lines swell with the plays of each stretch of it. The arm is the needle in time: it rests on now, the wheel scratches back
// through the years as the record turns, a click drops the needle on a groove, and the arm drags. A double-click,
// a pinch or Enter opens one turn as its own record, and the trail above goes back out. Beside it, the liner
// notes follow the turn under the needle: its plays, its song, and who moved across the range, read within the
// range only. A name recuts the record to that artist's plays alone. Moondog's own picks show hollow, apart.
import { icon, make } from "./ui.mjs";
import { look, onLook } from "./halftone.mjs";

const DAY = 86_400_000;
const TAU = Math.PI * 2;
const PITCH = 3.1; // between the engraved lines of a turn, in CSS pixels, about as fine as the record above the words
const HAIR = 0.34; // the thinnest line, where nothing played
const RECUT_MS = 320, PRESS_MS = 900;
// The label is never narrower than a third of the record, about an LP's own, so its 12px caption stands clear of the grooves.
const RIM = 0.95, LABEL_MIN = 0.34, BAND_MAX = 0.078;
// The arm's base at the top right corner of the square about the disc, long enough to reach the label.
const PIVOT = [1, -1], ARM = 1.16;
const UNIT_ORDER = ["year", "quarter", "month", "week"];
// Stretches of time along one turn, never shorter than a day.
const BINS_BY_UNIT = { year: 52, quarter: 46, month: 31, week: 7 };
const PRESETS = [["tasteLast12", 365], ["tasteLast3", 91]];
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

const ymd = (ts) => { const d = new Date(ts); return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()]; };
const dayOf = (text) => { const [y, m, d] = text.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const UNITS = {
  year: { floor: (t) => Date.UTC(ymd(t)[0], 0, 1), next: (t) => Date.UTC(ymd(t)[0] + 1, 0, 1) },
  quarter: { floor: (t) => { const [y, m] = ymd(t); return Date.UTC(y, m - m % 3, 1); }, next: (t) => { const [y, m] = ymd(t); return Date.UTC(y, m - m % 3 + 3, 1); } },
  month: { floor: (t) => { const [y, m] = ymd(t); return Date.UTC(y, m, 1); }, next: (t) => { const [y, m] = ymd(t); return Date.UTC(y, m + 1, 1); } },
  week: { floor: (t) => t - ((new Date(t).getUTCDay() + 6) % 7) * DAY, next: (t) => t - ((new Date(t).getUTCDay() + 6) % 7) * DAY + 7 * DAY },
};
function turnsOf(unit, from, to) {
  const turns = [];
  for (let at = UNITS[unit].floor(from); at < to; at = UNITS[unit].next(at)) turns.push({ start: at, end: UNITS[unit].next(at) });
  return turns;
}
// The unit whose turns come closest to ten, within four to fourteen.
function fit(from, to) {
  const fits = UNIT_ORDER.map((unit) => [unit, turnsOf(unit, from, to).length]).filter(([, n]) => n >= 4 && n <= 14);
  if (fits.length) return fits.sort((a, b) => Math.abs(a[1] - 10) - Math.abs(b[1] - 10))[0][0];
  return turnsOf("year", from, to).length > 14 ? "year" : "week";
}
export function createPressing({ t, locale, onPoster = null }) {
  const say = (key, params) => t()(key, params);
  const root = make("section", "pressing");
  const deck = make("div", "pressing-deck");
  const range = make("div", "pressing-range");
  const crumbs = make("nav", "pressing-crumbs");
  const presets = make("div", "pressing-presets");
  range.append(crumbs, presets);
  const poster = make("button", "", "");
  poster.type = "button";
  poster.addEventListener("click", () => onPoster?.(print()));
  const platter = make("div", "pressing-platter");
  const canvas = make("canvas");
  canvas.tabIndex = 0;
  // The arrow keys move the needle through the history, so to a screen reader the record is a slider.
  canvas.setAttribute("role", "slider");
  canvas.setAttribute("aria-valuemin", "0");
  canvas.setAttribute("aria-valuemax", "100");
  const label = make("div", "pressing-label");
  platter.append(canvas, label);
  const readout = make("div", "pressing-readout");
  const hint = make("p", "pressing-hint");
  deck.append(range, platter, readout, hint);
  const notesRoot = make("aside", "pressing-notes");
  root.append(deck, notesRoot);
  const ctx = canvas.getContext("2d");

  // The history, as days from its first: everyone's plays, each top artist's, and Moondog's own.
  let history = null, START = 0, END = 0, DAYS = 0, total = null, picksByDay = null, artists = [], songs = new Map(), stances = new Map();
  let historyKey = null, recent = null, shown = null, stack = [], BINS = 52, INNER = LABEL_MIN, BAND = 0;
  let R = 0, cx = 0, cy = 0, dpr = 1, width = 0;
  let T = 1, target = 1, raf = 0, focus = null, pinned = null, picks = false, hover = null, dragging = false, shownTurn = null, pinchAt = 0, notesWidth = 0;
  // The plays as cut into the record now, from 0 to 1 for each stretch, and the change under way to another cut.
  let cut = new Float32Array(0), recut = null, bands = null, hollow = null;
  const lang = () => locale() ?? "en";
  const date = (ts, options) => new Intl.DateTimeFormat(lang(), { timeZone: "UTC", ...options }).format(ts);
  const number = (n) => Math.round(n).toLocaleString(lang());
  const playsText = (n) => (Math.round(n) === 1 ? say("tastePlay") : say("tastePlays", { count: number(n) }));
  // The ink is read when the look changes, not on every frame.
  let inkNow = null;
  const ink = () => (inkNow ??= look().ink);

  function load(data) {
    history = data;
    START = dayOf(data.first_day);
    END = dayOf(data.last_day) + DAY;
    DAYS = Math.round((END - START) / DAY);
    const series = (pairs) => { const out = new Float32Array(DAYS); for (const [day, plays] of pairs ?? []) { const d = Math.round((dayOf(day) - START) / DAY); if (d >= 0 && d < DAYS) out[d] = plays; } return out; };
    total = series(data.days);
    picksByDay = series(data.moondog_days);
    artists = (data.artists ?? []).map((artist) => ({ name: artist.name, days: series(artist.days) }));
    stack = [];
    focus = pinned = null;
    setRange(press(START, END));
  }
  // Presses a range: its turns and, for each turn, the plays in each stretch of it.
  function press(from, to, name = null) {
    from = Math.max(from, START); to = Math.min(to, END);
    const unit = fit(from, to), turns = turnsOf(unit, from, to), N = turns.length, bins = BINS_BY_UNIT[unit];
    const grid = () => turns.map(() => new Float32Array(bins));
    const all = grid(), picked = grid(), by = artists.map(grid);
    let k = 0;
    for (let d = Math.max(0, Math.floor((from - START) / DAY)); d < Math.min(DAYS, Math.ceil((to - START) / DAY)); d += 1) {
      const ts = START + d * DAY;
      while (k < N - 1 && ts >= turns[k].end) k += 1;
      if (ts < turns[k].start || ts >= turns[k].end) continue;
      const b = Math.min(bins - 1, Math.floor((ts - turns[k].start) / (turns[k].end - turns[k].start) * bins));
      all[k][b] += total[d]; picked[k][b] += picksByDay[d];
      artists.forEach((artist, a) => { by[a][k][b] += artist.days[d]; });
    }
    const loud = (rows) => { const v = rows.flatMap((row) => [...row]).filter(Boolean).sort((x, y) => x - y); return v[Math.floor(v.length * 0.96)] || 1; };
    const position = (ts) => { const j = turns.findIndex((turn) => ts >= turn.start && ts < turn.end); return j < 0 ? (ts < from ? 0 : 1) : (j + (ts - turns[j].start) / (turns[j].end - turns[j].start)) / N; };
    return { from, to, unit, turns, N, bins, name, all, picked, by, loud: loud(all), loudBy: by.map(loud), position,
      first: position(from), last: Math.min(1, position(to - 1) + 0.5 / (bins * N)) };
  }
  // A range's name: its span, or the turn it was opened from.
  function rangeName(r) {
    if (r.name) return r.name;
    if (r.to - r.from === DAY) return date(r.from, { day: "numeric", month: "short", year: "numeric" });
    const [fy] = ymd(r.from), [ly] = ymd(r.to - 1);
    if (r.unit === "year") return fy === ly ? String(fy) : `${fy} – ${ly}`;
    return new Intl.DateTimeFormat(lang(), { timeZone: "UTC", month: "short", year: "numeric" }).formatRange(r.from, r.to - 1);
  }
  function turnName(unit, start) {
    if (unit === "year") return String(ymd(start)[0]);
    if (unit === "quarter") return `${date(start, { month: "short" })} – ${date(UNITS.quarter.next(start) - DAY, { month: "short", year: "numeric" })}`;
    if (unit === "month") return date(start, { month: "long", year: "numeric" });
    return say("tasteWeekOf", { date: date(start, { day: "numeric", month: "short", year: "numeric" }) });
  }

  function setRange(next, at = null) {
    shown = next;
    BINS = shown.bins;
    // Few turns press a narrower band and leave a wider label, as a single has.
    INNER = Math.max(LABEL_MIN, RIM - shown.N * BAND_MAX);
    BAND = (RIM - INNER) / shown.N;
    T = target = Math.max(shown.first, Math.min(shown.last, shown.position(at ?? END - DAY)));
    shownTurn = null;
    cut = new Float32Array(shown.N * BINS);
    engrave(PRESS_MS);
    renderRange(); renderLabel(); draw(); notes(true); describe(stylusAt(), false);
  }
  // Opening a turn, or going back out, presses the record again: it fades out and comes back pressed anew.
  function repress(change) {
    if (reduced.matches) { change(); return; }
    canvas.classList.add("pressing-out");
    setTimeout(() => { change(); requestAnimationFrame(() => canvas.classList.remove("pressing-out")); }, 150);
  }
  const timeAt = (t) => { const x = Math.max(0, Math.min(shown.N - 1e-9, t * shown.N)), k = Math.floor(x), turn = shown.turns[k]; return turn.start + (x - k) * (turn.end - turn.start); };
  function open(k, at) {
    const turn = shown.turns[k];
    if (!turn || shown.unit === "week") return;
    const inner = press(turn.start, turn.end, turnName(shown.unit, turn.start));
    if (inner.N < 2) return;
    repress(() => { stack.push(shown); setRange(inner, at); });
  }
  function back(to = stack.length - 1) {
    if (to < 0 || to >= stack.length) return false;
    const at = timeAt(T);
    repress(() => { const outer = stack[to]; stack = stack.slice(0, to); setRange(outer, at); });
    return true;
  }

  function layout() {
    const next = Math.min(deck.clientWidth, 560);
    if (!next || next === width && dpr === (devicePixelRatio || 1)) return;
    width = next;
    R = Math.floor(width / 2.32);
    const w = Math.round(R * 2.32), h = Math.round(R * 2.3);
    dpr = devicePixelRatio || 1;
    // The box is as wide as its bitmap's whole pixels, so the screen never stretches the lines.
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = `${canvas.width / dpr}px`; canvas.style.height = `${canvas.height / dpr}px`;
    cx = R * 1.1; cy = R * 1.18;
    bands = null;
    renderLabel();
    draw();
  }
  // A record's box centred on half a pixel would smear every fine line over two. So the platter is moved, by less than
  // a pixel, onto the screen's own pixels, for where the page lies when its scroll rests on a whole one.
  function seat() {
    if (!R) return;
    platter.style.translate = "";
    const density = devicePixelRatio || 1, box = platter.getBoundingClientRect();
    let scrolled = 0;
    for (let at = root.parentElement; at; at = at.parentElement) scrolled += at.scrollTop - Math.round(at.scrollTop * density) / density;
    const onto = (at) => Math.round(at * density) / density - at;
    const dx = onto(box.left), dy = onto(box.top + scrolled);
    if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) platter.style.translate = `${dx.toFixed(3)}px ${dy.toFixed(3)}px`;
  }
  // Laid out on the next frame, so resizing the canvas never re-enters the observer that asked for it. Anything
  // above the record that changes size can move it, a line that wraps or a panel that opens, so each is watched.
  let laying = 0, above = [];
  const settle = () => {
    const now = [];
    for (let at = root.parentElement; at && at !== document.documentElement; at = at.parentElement) now.push(at);
    if (now.length !== above.length || now.some((each, index) => each !== above[index])) {
      for (const each of above) sizes.unobserve(each);
      for (const each of now) sizes.observe(each);
      above = now;
    }
    layout();
    seat();
    // The artists' grooves are drawn at the notes' own width and the screen's density.
    if (shown && notesRoot.clientWidth * dpr !== notesWidth) notes(true);
  };
  const sizes = new ResizeObserver(() => { cancelAnimationFrame(laying); laying = requestAnimationFrame(settle); });
  sizes.observe(deck);
  sizes.observe(notesRoot);
  function renderLabel() {
    if (!shown || !R) return;
    label.style.left = `${cx}px`; label.style.top = `${cy}px`;
    label.replaceChildren(make("strong", "", rangeName(shown)));
    const caption = shown.N > 1 ? make("span", "", `${say("tasteTurns", { count: shown.N })} · ${say(`tasteEach.${shown.unit}`)}`) : null;
    if (caption) label.append(caption);
    label.hidden = INNER * R < 46;
    // The caption stands under the spindle, where the label is narrower. On a record too small for it to stand clear
    // of the first line about the label, down to its words' own line, it is left out: no word lies on a groove.
    if (caption && !label.hidden) {
      const clear = (INNER - BAND * 0.6) * R, line = caption.offsetTop + caption.offsetHeight * 0.8 - label.offsetHeight / 2;
      if (caption.offsetWidth / 2 + 1 > Math.sqrt(Math.max(0, clear ** 2 - line ** 2))) caption.remove();
    }
  }

  // The arm swings about its base; its stylus meets the groove where a circle about the base crosses it, on
  // the side that hangs down the record's right early in the history and leans in toward now.
  function stylusPoint(r) {
    const [px, py] = PIVOT, d = Math.hypot(px, py);
    const a = (d * d + r * r - ARM * ARM) / (2 * d), h = Math.sqrt(Math.max(0, r * r - a * a));
    return [px * a / d - h * py / d, py * a / d + h * px / d];
  }
  const radiusAt = (t) => RIM - (RIM - INNER) * t;
  // Time runs counter-clockwise on the record, so the record turns clockwise as time goes on, as a record does.
  const turnAt = (t) => { const [sx, sy] = stylusPoint(radiusAt(t)); return Math.atan2(sx, -sy) + (t * shown.N % 1) * TAU; };
  function binAt(r, angle, turn) {
    const along = (((turn - angle) / TAU) % 1 + 1) % 1;
    const u = (RIM - r) / BAND - along;
    const k = Math.round(u);
    if (k < 0 || k >= shown.N) return null;
    const t = (k + along) / shown.N;
    if (t < shown.first || t > shown.last) return null;
    return { k, b: Math.min(BINS - 1, Math.floor(along * BINS)), off: Math.abs(u - k), t };
  }
  const focusIndex = () => artists.findIndex((artist) => artist.name === focus);

  // What the record should be cut to: everyone's plays, or one artist's, and a pick's stretch thinned inside its outline.
  function wanted() {
    const a = focusIndex(), rows = a >= 0 ? shown.by[a] : shown.all, loud = a >= 0 ? shown.loudBy[a] : shown.loud;
    const out = new Float32Array(shown.N * BINS);
    rows.forEach((row, k) => row.forEach((plays, b) => {
      const v = Math.min(1, Math.max(0, plays / loud));
      const level = a >= 0 ? (v > 0.02 ? 0.2 + 0.8 * v ** 0.6 : 0) : v ** 0.75;
      out[k * BINS + b] = level * (picks && shown.picked[k][b] > 0 ? 0.35 : 1);
    }));
    return out;
  }
  // Cuts the record again. A new pressing is cut from the rim inward; a name swells and thins the grooves in place.
  function engrave(ms = RECUT_MS) {
    const to = wanted();
    recut = null; bands = null; hollow = null;
    if (reduced.matches) { cut = to; return; }
    recut = { from: cut, to, ms, sweep: ms === PRESS_MS ? 0.65 : 0, began: null };
    if (!raf) raf = requestAnimationFrame(tick);
  }
  function carve(now) {
    recut.began ??= now;
    const { from, to, ms, sweep } = recut, clock = Math.min(1, (now - recut.began) / ms);
    cut = to.map((goal, i) => {
      const x = Math.max(0, Math.min(1, (clock - sweep * i / to.length) / (1 - sweep)));
      return from[i] + (goal - from[i]) * (1 - (1 - x) ** 3);
    });
    bands = null;
    if (clock === 1) { cut = to; recut = null; }
  }
  // One path for each turn, in the record's own frame, so turning the record only turns them. The point at `along` of
  // turn k lies that share of a circle back from the top, where binAt() looks for it.
  function cutBands() {
    const lines = Math.max(2, Math.round(BAND * R / PITCH)), pitch = BAND * R * 0.9 / lines;
    const sub = Math.max(3, Math.ceil(180 / BINS)), S = BINS * sub;
    const sin = new Float32Array(S + 1), cos = new Float32Array(S + 1);
    for (let i = 0; i <= S; i += 1) { sin[i] = -Math.sin(i / S * TAU); cos[i] = -Math.cos(i / S * TAU); }
    // A stretch's own width stands at its middle, and the line swells from one middle to the next.
    const widthAt = (i) => {
      const x = i / sub - 0.5, b = Math.floor(x), f = x - b, ease = f * f * (3 - 2 * f);
      const v = cut[Math.max(0, b)] ?? 0;
      return v + ((cut[Math.min(cut.length - 1, b + 1)] ?? 0) - v) * ease;
    };
    bands = shown.turns.map((_, k) => {
      const path = new Path2D();
      const from = Math.max(0, Math.ceil((shown.first * shown.N - k) * S)), to = Math.min(S, Math.floor((shown.last * shown.N - k) * S));
      if (to <= from) return path;
      const level = Float32Array.from({ length: to - from + 1 }, (_, i) => widthAt(k * S + from + i));
      for (let line = 0; line < lines; line += 1) {
        const across = (line + 0.5) / lines - 0.5, body = 1 - (across * 2) ** 2 * 0.5;
        const r = (i) => (RIM - (k + i / S) * BAND) * R - across * lines * pitch;
        const half = (i) => (HAIR + (pitch * 0.74 - HAIR) * level[i - from] * body) / 2;
        for (let i = from; i <= to; i += 1) { const at = r(i) + half(i); path.lineTo(sin[i] * at, cos[i] * at); }
        for (let i = to; i >= from; i -= 1) { const at = r(i) - half(i); path.lineTo(sin[i] * at, cos[i] * at); }
        path.closePath();
        if (line < lines - 1) { const at = r(from) - pitch; path.moveTo(sin[from] * at, cos[from] * at); }
      }
      return path;
    });
  }
  // An outline round each stretch Moondog chose in; neighbours share one.
  function outlinePicks() {
    hollow = new Path2D();
    const reach = BAND * R * 0.42;
    shown.picked.forEach((row, k) => {
      for (let b = 0; b < BINS; b += 1) {
        if (!(row[b] > 0)) continue;
        const from = b;
        while (b + 1 < BINS && row[b + 1] > 0) b += 1;
        const steps = Math.max(4, Math.ceil((b + 1 - from) / BINS * 90));
        for (const side of [1, -1]) for (let i = 0; i <= steps; i += 1) {
          const along = (from + (b + 1 - from) * (side > 0 ? i : steps - i) / steps) / BINS;
          const at = (RIM - (k + along) * BAND) * R + side * reach, x = -Math.sin(along * TAU) * at, y = -Math.cos(along * TAU) * at;
          if (side > 0 && i === 0) hollow.moveTo(x, y); else hollow.lineTo(x, y);
        }
        hollow.closePath();
      }
    });
  }

  function draw() {
    if (!shown || !R) return;
    if (!bands) cutBands();
    const [ir, ig, ib] = ink(), tone = (alpha) => `rgb(${ir} ${ig} ${ib} / ${alpha})`;
    const turn = turnAt(T), here = Math.min(shown.N - 1, Math.floor(T * shown.N));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.translate(cx, cy);
    // The record's edge, its label's, and the spindle.
    ctx.lineWidth = 0.75;
    ctx.strokeStyle = tone(0.3);
    for (const r of [0.985, INNER - BAND * 0.6]) { ctx.beginPath(); ctx.arc(0, 0, r * R, 0, TAU); ctx.stroke(); }
    ctx.fillStyle = tone(0.85);
    ctx.beginPath(); ctx.arc(0, 0, 0.012 * R, 0, TAU); ctx.fill();
    ctx.rotate(turn);
    // The turn under the needle is in full ink.
    bands.forEach((path, k) => { ctx.fillStyle = tone(k === here ? 1 : 0.66); ctx.fill(path); });
    if (picks) {
      if (!hollow) outlinePicks();
      ctx.strokeStyle = tone(0.8); ctx.lineWidth = 0.9; ctx.stroke(hollow);
    }
    ctx.rotate(-turn);
    drawArm(tone);
  }
  // The tonearm: a base, a counterweight behind it, a tube that bows a little, and a headshell, as the record above
  // the words has. It keeps a clear halo about itself, so it reads as resting on the grooves.
  function drawArm(tone) {
    const [sx, sy] = stylusPoint(radiusAt(T)), [px, py] = PIVOT, L = Math.hypot(sx - px, sy - py);
    const shape = (points, close = true) => { const path = new Path2D(); for (const [u, v] of points) path.lineTo(u * R, v * R); if (close) path.closePath(); return path; };
    const tube = shape(Array.from({ length: 17 }, (_, i) => { const f = i / 16; return [-0.11 + (L - 0.04) * f, 0.03 * Math.sin(Math.PI * Math.max(0, (f * (L - 0.04) - 0.11) / (L - 0.15)))]; }), false);
    const lift = shape([[L - 0.055, 0.024], [L - 0.047, 0.046]], false);
    const solid = shape([[L - 0.16, -0.024], [L - 0.003, -0.031], [L + 0.011, 0.02], [L - 0.16, 0.024]]);
    solid.addPath(shape([[-0.125, -0.03], [-0.055, -0.03], [-0.055, 0.03], [-0.125, 0.03]]));
    const hub = new Path2D(); hub.arc(0, 0, 0.042 * R, 0, TAU);
    const lit = dragging || hover === "arm", CLEAR = 2.6, thick = (lit ? 0.018 : 0.014) * R;
    ctx.save();
    ctx.translate(px * R, py * R);
    ctx.rotate(Math.atan2(sy - py, sx - px));
    ctx.lineCap = ctx.lineJoin = "round";
    const stroke = (path, width) => { ctx.lineWidth = width; ctx.stroke(path); };
    ctx.globalCompositeOperation = "destination-out";
    stroke(tube, thick + CLEAR * 2); stroke(lift, 0.012 * R + CLEAR * 2); stroke(solid, CLEAR * 2); stroke(hub, CLEAR * 2); ctx.fill(solid); ctx.fill(hub);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = ctx.strokeStyle = tone(1);
    stroke(tube, thick); stroke(lift, 0.012 * R); ctx.fill(solid);
    // The base is a ring about its bearing, over the tube.
    ctx.globalCompositeOperation = "destination-out"; ctx.fill(hub);
    ctx.globalCompositeOperation = "source-over";
    stroke(hub, 0.012 * R);
    ctx.beginPath(); ctx.arc(0, 0, 0.018 * R, 0, TAU); ctx.fill();
    ctx.restore();
  }

  // What the stylus, or the pointer over a groove, rests on.
  const binStart = (k, b) => { const turn = shown.turns[k]; return turn.start + (turn.end - turn.start) * b / BINS; };
  const isNow = (k, b) => {
    const day = binStart(k, b);
    return recent !== null && day >= recent.from && day < recent.to;
  };
  function binName(k, b) {
    const ts = binStart(k, b);
    if (shown.unit === "year") return say("tasteWeekOf", { date: date(ts, { day: "numeric", month: "short", year: "numeric" }) });
    if (shown.unit === "week") return date(ts, { weekday: "short", day: "numeric", month: "short" });
    return date(ts, { day: "numeric", month: "short", year: "numeric" });
  }
  function stylusAt() {
    const t = Math.max(shown.first, Math.min(T, shown.last - 1e-9));
    const x = t * shown.N, k = Math.min(shown.N - 1, Math.floor(x));
    return { k, b: Math.min(BINS - 1, Math.floor((x - k) * BINS)), t };
  }
  function describe(at, preview) {
    const plays = shown.all[at.k][at.b], started = shown.picked[at.k][at.b];
    const top = artists.map((artist, a) => [artist, shown.by[a][at.k][at.b]]).sort((x, y) => y[1] - x[1])[0];
    const head = [isNow(at.k, at.b) ? say("tasteNow") : "", binName(at.k, at.b), preview ? say("tasteDropNeedle") : ""].filter(Boolean).join(" · ");
    const sub = [playsText(plays), top && top[1] > 1 ? say("tasteMost", { name: top[0].name }) : "", picks && started ? say("tasteStarted", { count: number(started) }) : ""].filter(Boolean).join(" · ");
    readout.replaceChildren(make("strong", "", head), make("span", "", sub));
    if (preview) return;
    canvas.setAttribute("aria-valuenow", String(Math.round(at.t * 100)));
    canvas.setAttribute("aria-valuetext", [head, sub].filter(Boolean).join(" · "));
  }

  // The trail above the record, and the shortcuts to a recent stretch beside it.
  function renderRange() {
    const trail = [...stack, shown];
    crumbs.replaceChildren(...trail.flatMap((each, index) => {
      const button = make("button", "", index === 0 && !each.preset ? say("tastePressAll") : rangeName(each));
      button.type = "button";
      const current = index === trail.length - 1;
      button.setAttribute("aria-current", String(current));
      if (!current) button.addEventListener("click", () => back(index));
      return index ? [icon("chevron", "icon chev"), button] : [button];
    }));
    presets.replaceChildren(...PRESETS.filter(([, days]) => END - START > days * DAY * 1.2).map(([key, days]) => {
      const name = say(key);
      const button = make("button", "", name);
      button.type = "button";
      button.setAttribute("aria-pressed", String(shown.name === name));
      button.addEventListener("click", () => {
        if (shown.name === name) { back(0); return; }
        const at = timeAt(T), whole = stack[0] ?? shown;
        const next = Object.assign(press(END - days * DAY, END, name), { preset: true });
        repress(() => { stack = [whole]; setRange(next, at); });
      });
      return button;
    }), ...(onPoster ? [poster] : []));
    poster.textContent = say("poster");
    hint.textContent = say("tastePressHint");
    canvas.setAttribute("aria-label", say("tastePressAll"));
  }

  // What the record shows now, for a poster: each turn's plays, and the song of the year or the artist played most in it.
  function print() {
    const sum = (plays) => plays.reduce((x, y) => x + y, 0);
    const mark = (start) => (shown.unit === "month" ? date(start, { month: "short" }) : shown.unit === "week" ? date(start, { day: "numeric", month: "short" }) : turnName(shown.unit, start));
    const turns = shown.turns.map((turn, k) => {
      const song = shown.unit === "year" ? songs.get(ymd(turn.start)[0]) : null;
      const [top] = artists.map((artist, a) => [artist.name, turnPlays(a, k)]).sort((x, y) => y[1] - x[1]);
      return { mark: mark(turn.start), plays: [...shown.all[k]], ...(song ? { title: song.title, by: song.artist } : top?.[1] ? { title: top[0], by: playsText(top[1]) } : {}) };
    });
    return { title: rangeName({ ...shown, name: shown.preset ? null : shown.name }), line: playsText(sum(turns.map((turn) => sum(turn.plays)))), turns, loud: shown.loud };
  }

  // The liner notes beside the record follow the turn under the stylus.
  const turnPlays = (a, k) => shown.by[a][k].reduce((x, y) => x + y, 0);
  const long = () => shown.to - shown.from >= 700 * DAY;
  // Movement within this range only. Under two years a season can look like a change, so a short range only
  // says more or less lately.
  function movement(a) {
    const series = shown.turns.map((_, k) => turnPlays(a, k));
    const sum = series.reduce((x, y) => x + y, 0);
    if (!sum) return "";
    if (Math.max(...series) > sum * 0.6 && shown.N > 3) return say("tasteBurst");
    const lit = series.map((v) => v > sum * 0.02);
    const firstLit = lit.indexOf(true), lastLit = lit.lastIndexOf(true);
    for (let k = firstLit, gap = 0; k <= lastLit; k += 1) { gap = lit[k] ? 0 : gap + 1; if (gap >= 2 && lit.slice(k).some(Boolean)) return say(long() ? "tasteReturning" : "tasteOnOff"); }
    const third = Math.max(1, Math.floor(shown.N / 3));
    const early = series.slice(0, third).reduce((x, y) => x + y, 0) / third, late = series.slice(-third).reduce((x, y) => x + y, 0) / third;
    if (late >= early * 1.6) return say(long() ? "tasteRising" : "tasteMoreLately");
    if (late <= early * 0.4) return say(long() ? "tasteFading" : "tasteLessLately");
    return say("tasteSteady");
  }
  function thread(a, k) {
    // The artist's own groove, laid flat: its lines swell with the plays of each turn, with a dot on the turn under the needle.
    const c = make("canvas"), w = Math.max(160, notesRoot.clientWidth || 280), h = 14;
    c.width = w * dpr; c.height = h * dpr; c.style.width = `${w}px`; c.style.height = `${h}px`;
    const g = c.getContext("2d"); g.scale(dpr, dpr);
    const [ir, ig, ib] = ink();
    const series = shown.turns.map((_, j) => turnPlays(a, j)), peak = Math.max(...series) || 1, step = w / shown.N;
    const thick = series.map((plays) => (plays > 0.5 ? 0.7 + 2 * Math.sqrt(plays / peak) : HAIR) / 2);
    const at = (x) => {
      const u = x / step - 0.5, j = Math.floor(u), f = u - j, from = thick[Math.max(0, j)], to = thick[Math.min(shown.N - 1, j + 1)];
      return from + (to - from) * f * f * (3 - 2 * f);
    };
    g.fillStyle = `rgb(${ir} ${ig} ${ib} / 0.66)`;
    for (const line of [-PITCH, 0, PITCH]) {
      g.beginPath();
      for (let x = 0; x <= w; x += 1) g.lineTo(x, h / 2 + line - at(x));
      for (let x = Math.floor(w); x >= 0; x -= 1) g.lineTo(x, h / 2 + line + at(x));
      g.fill();
    }
    g.fillStyle = `rgb(${ir} ${ig} ${ib})`;
    g.beginPath(); g.arc(step * (k + 0.5), h / 2, 2 + 3 * Math.sqrt(series[k] / peak), 0, TAU); g.fill();
    return c;
  }
  function notes(force = false) {
    if (!shown) return;
    const { k, b } = stylusAt();
    const now = isNow(k, b);
    const key = now ? "now" : k;
    if (key === shownTurn && !force) return;
    shownTurn = key;
    notesWidth = notesRoot.clientWidth * dpr;
    const nodes = [];
    const turn = shown.turns[k];
    const plays = shown.all[k].reduce((x, y) => x + y, 0);
    if (now) {
      nodes.push(make("div", "era", say("tasteNow")), make("p", "era-sub", say("tasteLastFour", { plays: playsText(recent.plays) })));
    } else {
      nodes.push(make("div", "era", turnName(shown.unit, turn.start)), make("p", "era-sub", playsText(plays)));
    }
    const song = shown.unit === "year" && !now ? songs.get(ymd(turn.start)[0]) : null;
    if (song) {
      const line = make("p", "song", song.title);
      line.append(make("span", "", song.artist));
      nodes.push(make("p", "label", say("tasteSongOfYear")), line, make("p", "caption", say("tasteSongNote")));
    } else if (!now) {
      const [top, second] = artists.map((_, a) => [a, turnPlays(a, k)]).sort((x, y) => y[1] - x[1]);
      if (top && top[1] > 1 && top[1] > (second?.[1] ?? 0)) {
        const line = make("p", "song", artists[top[0]].name);
        line.append(make("span", "", playsText(top[1])));
        nodes.push(make("p", "label", say("tasteMostPlayed")), line);
      }
    }
    const singlePeriod = shown.N === 1;
    const list = make("ul", "people");
    const people = now ? recent.top_artists.slice(0, 5).map(artist => ({ artist, here: artist.plays })) :
      artists.map((artist, a) => ({ artist, a, here: turnPlays(a, k), all: shown.turns.reduce((s, _, j) => s + turnPlays(a, j), 0) }))
      .filter((p) => singlePeriod ? p.here > 0 : p.all > 3).sort((x, y) => y.here - x.here || y.all - x.all).slice(0, 5);
    for (const { artist, a, here } of people) {
      const item = make("li");
      const row = make("button", `person${focus === artist.name ? " on" : ""}`);
      row.type = "button";
      row.setAttribute("aria-pressed", String(pinned === artist.name));
      const stance = stances.get(artist.name.normalize("NFKC").toLocaleLowerCase());
      row.append(make("strong", "", artist.name),
        make("em", "", [now || singlePeriod ? playsText(here) : movement(a), stance === "like" ? say("tasteLiked") : stance === "avoid" ? say("tasteKeptOut") : ""].filter(Boolean).join(" · ")));
      if (!now && !singlePeriod) row.append(thread(a, k));
      row.addEventListener("mouseenter", () => setFocus(artist.name));
      row.addEventListener("mouseleave", () => setFocus(pinned));
      row.addEventListener("focus", () => setFocus(artist.name));
      row.addEventListener("blur", () => setFocus(pinned));
      row.addEventListener("click", () => { pinned = pinned === artist.name ? null : artist.name; setFocus(pinned); });
      item.append(row);
      list.append(item);
    }
    if (people.length) {
      const heading = now ? say("tasteLately") : singlePeriod ? say("tasteArtists") : say("tasteWhoMoved", { range: rangeName(shown) });
      nodes.push(make("p", "label", heading), list);
      if (!singlePeriod) nodes.push(make("p", "caption", now ? say("tasteNowNote") : long() ? say("tasteLongNote") : say("tasteShortNote")));
    }
    if (history.moondog_days?.length) {
      const toggle = make("button", "toggle", say("tastePicks"));
      toggle.type = "button";
      toggle.setAttribute("aria-pressed", String(picks));
      toggle.addEventListener("click", () => { picks = !picks; engrave(); draw(); notes(true); describe(stylusAt(), false); });
      nodes.push(toggle);
      if (picks) nodes.push(make("p", "caption", say("tastePicksNote")));
    }
    // The notes are drawn again as the needle moves; an artist reached with the keyboard keeps the focus.
    const held = document.activeElement?.closest?.(".pressing-notes .person")?.querySelector("strong").textContent;
    notesRoot.replaceChildren(...nodes);
    if (held) [...notesRoot.querySelectorAll(".person")].find((row) => row.querySelector("strong").textContent === held)?.focus({ preventScroll: true });
  }
  function setFocus(name) {
    const was = focus;
    focus = name ?? null;
    for (const row of notesRoot.querySelectorAll(".person")) {
      const artist = row.querySelector("strong").textContent;
      row.classList.toggle("on", artist === focus);
      row.setAttribute("aria-pressed", String(artist === pinned));
    }
    if (focus !== was && shown) { engrave(); draw(); }
  }

  // Motion: the needle eases toward its target, so a needle drop spins the record there and the arm swings in.
  function moveTo(t, instant = false) {
    // The words under the record, and what a screen reader hears, follow the needle again until the pointer moves.
    if (hover === "groove") hover = null;
    target = Math.max(shown.first, Math.min(shown.last, t));
    if (instant || reduced.matches) { T = target; frame(); return; }
    if (!raf) raf = requestAnimationFrame(tick);
  }
  function tick(now) {
    raf = 0;
    if (recut) carve(now);
    const gap = target - T;
    T = Math.abs(gap) < 1e-5 ? target : T + gap * 0.16;
    frame();
    if ((T !== target || recut) && !raf) raf = requestAnimationFrame(tick);
  }
  function frame() { draw(); if (hover !== "groove" || dragging) describe(stylusAt(), false); notes(); }

  // Hands: the wheel scratches, a pinch opens a turn or goes back out, a click drops the needle, a double-click
  // opens the turn under it, the arm drags, the keys step.
  const local = (event) => { const box = canvas.getBoundingClientRect(); return [(event.clientX - box.left - cx) / R, (event.clientY - box.top - cy) / R]; };
  function nearArm([x, y]) {
    const [px, py] = PIVOT, [sx, sy] = stylusPoint(radiusAt(T));
    const dx = sx - px, dy = sy - py, l = dx * dx + dy * dy;
    const k = Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / l));
    return Math.hypot(x - (px + dx * k), y - (py + dy * k)) * R < 14;
  }
  const grooveAt = (p) => { const r = Math.hypot(...p); return r <= RIM + BAND / 2 && r >= INNER - BAND / 2 ? binAt(r, Math.atan2(p[0], -p[1]), turnAt(T)) : null; };
  canvas.addEventListener("wheel", (event) => {
    if (!shown) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      if (Date.now() - pinchAt < 450 || Math.abs(event.deltaY) < 2) return;
      pinchAt = Date.now();
      if (event.deltaY < 0) open(stylusAt().k, timeAt(T)); else back();
      return;
    }
    // A slow wheel moves finely; a quick one covers more, as the record's own scratch does.
    const speed = Math.min(6, 1 + Math.abs(event.deltaY) / 40);
    moveTo(target + event.deltaY * speed / (BINS * shown.N * 40));
  }, { passive: false });
  canvas.addEventListener("pointerdown", (event) => {
    if (!shown) return;
    const p = local(event);
    if (nearArm(p)) { dragging = true; canvas.setPointerCapture(event.pointerId); canvas.classList.add("dragging"); draw(); return; }
    const at = grooveAt(p);
    if (at) moveTo(at.t);
  });
  canvas.addEventListener("dblclick", (event) => { if (!shown) return; const at = grooveAt(local(event)); if (at) open(at.k, binStart(at.k, at.b)); });
  canvas.addEventListener("pointermove", (event) => {
    if (!shown) return;
    const p = local(event);
    if (dragging) { moveTo((RIM - Math.hypot(...p)) / (RIM - INNER), true); return; }
    const arm = nearArm(p), at = arm ? null : grooveAt(p), was = hover;
    hover = arm ? "arm" : at ? "groove" : null;
    canvas.classList.toggle("grab", hover !== null);
    if (at && at.off < 0.5) describe(at, true); else describe(stylusAt(), false);
    if (was !== hover && (was === "arm" || hover === "arm")) draw();
  });
  canvas.addEventListener("pointerleave", () => { if (!shown) return; hover = null; if (!dragging) { describe(stylusAt(), false); draw(); } });
  const release = () => { if (!dragging) return; dragging = false; canvas.classList.remove("dragging"); draw(); };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("keydown", (event) => {
    if (!shown) return;
    const bin = 1 / (BINS * shown.N), turn = 1 / shown.N;
    const by = { ArrowRight: bin, ArrowLeft: -bin, ArrowDown: bin, ArrowUp: -bin, PageDown: turn, PageUp: -turn }[event.key];
    if (by) { event.preventDefault(); moveTo(target + by); }
    if (event.key === "End") { event.preventDefault(); moveTo(shown.last); }
    if (event.key === "Home") { event.preventDefault(); moveTo(shown.first); }
    if (event.key === "Enter") { event.preventDefault(); open(stylusAt().k, timeAt(T)); }
    // Escape goes back out of an opened turn first; at the whole record it closes the page as elsewhere.
    if (event.key === "Escape" && stack.length) { event.preventDefault(); back(); }
  });
  // The theme, the scheme or the screen's density can change under an open page; the record's ink and its lines follow.
  onLook(() => {
    inkNow = null;
    layout(); seat();
    draw(); notes(true);
  });

  return {
    node: root,
    // A new page from the core: the record is pressed again only when the history itself changed.
    update(data, subjects = []) {
      const attention = data?.recent;
      recent = attention ? { ...attention, from: dayOf(attention.from_date), to: dayOf(attention.through_date) + DAY } : null;
      stances = new Map(subjects.filter((subject) => subject.kind === "artist" && subject.stance)
        .map((subject) => [subject.label.normalize("NFKC").toLocaleLowerCase(), subject.stance]));
      songs = new Map((data?.songs ?? []).map((song) => [song.year, song]));
      const next = data?.history ?? null;
      root.hidden = !next;
      if (!next) { historyKey = null; history = null; shown = null; return; }
      // A new play on a known day can leave every leading artist's count unchanged.
      const key = JSON.stringify(next);
      if (historyKey === key) { notes(true); return; }
      historyKey = key;
      layout();
      load(next);
    },
    // A finding that names an artist on the record lights that artist while the pointer rests on it.
    focusFrom(text) {
      if (!history) return;
      const named = artists.find((artist) => text.toLocaleLowerCase().includes(artist.name.toLocaleLowerCase()));
      setFocus(named ? named.name : pinned);
    },
    // An artist held lit from outside, as a row unfolded in the taste view; null lets it go. A name that isn't on
    // the record lights nothing.
    pin(name) {
      const wanted = typeof name === "string" ? name.normalize("NFKC").toLocaleLowerCase() : null;
      const match = wanted ? artists.find((artist) => artist.name.normalize("NFKC").toLocaleLowerCase() === wanted) : null;
      pinned = match ? match.name : null;
      if (history) setFocus(pinned);
    },
    language() { if (shown) { renderRange(); renderLabel(); notes(true); describe(stylusAt(), false); } },
    reset() { stack = []; focus = pinned = null; picks = false; historyKey = null; history = null; shown = null; width = 0; },
  };
}
