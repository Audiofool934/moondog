// PROTOTYPE: four looks for the line under the composer.
import { look as readLook, onLook } from "./halftone.mjs";
import { motion } from "./music-motion.mjs";
import { createSwells } from "./swells.mjs";
import { wander } from "./wander.mjs";
const hash = (n) => { const s = Math.sin(n * 91.3458 + 7.13) * 47453.5453; return s - Math.floor(s); };
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const LUCK = Math.random() * 900;
const noise = (x, row = 0) => { x += LUCK + row * 211.37; const i = Math.floor(x), f = x - i, k = f * f * (3 - 2 * f); return hash(i) + (hash(i + 1) - hash(i)) * k; };
const PITCH = 3;
export function mountWave(field, style, music = motion) {
  const canvas = document.createElement("canvas"); canvas.className = "field-wave"; canvas.setAttribute("aria-hidden", "true"); field.append(canvas); field.classList.add("waved");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const soft = document.createElement("canvas");
  const many = style === "trace" ? 15 : 9, ups = createSwells({ count: many, reach: 1 }), downs = createSwells({ count: many - 1, reach: 1.05 });
  const layers = [ups, createSwells({ count: 8, broad: 1.25 }), createSwells({ count: 7, broad: 1.4 })];
  const pace = wander(5, 9, 6), births = wander(6, 16, 4);
  let values = null, last = 0, ghosts = [], ghostAt = 0, bits = [], due = 0;
  let W = 0, H = 0;
  const taper = (x) => smooth(0, 0.13, x) * smooth(0, 0.13, 1 - x);
  // A line whose thickness is wide(x), about y(x), as one filled shape.
  function line(c, y, wide, from = 0, to = W) {
    const top = [], low = []; let open = false;
    const close = () => { if (open && top.length > 1) { c.moveTo(...top[0]); for (const p of top) c.lineTo(...p); for (const p of low.reverse()) c.lineTo(...p); c.closePath(); } top.length = 0; low.length = 0; open = false; };
    for (let x = from; x <= to; x += 1) { const w = wide(x); if (w < 0.12) { close(); continue; } const at = y(x); open = true; top.push([x, at - w / 2]); low.push([x, at + w / 2]); }
    close();
  }
  function draw(c, dt) {
    const u = (x) => x / W, at = (x) => u(x) * 2 - 1;
    if (style === "trace") {
      const mid = H * 0.52, shape = Float32Array.from({ length: W + 2 }, (_, x) => (ups.height(at(x)) - downs.height(at(x))) * 36 * taper(u(x)));
      for (let x = 0; x < shape.length; x += 1) shape[x] = Math.tanh(shape[x] / 9.5) * 9.5;
      if (dt) { ghostAt += dt; ghosts.push([ghostAt, shape]); while (ghosts[0][0] < ghostAt - 1.2) ghosts.shift(); }
      const trace = (s, strong, row) => line(c, (x) => mid - s[Math.round(x)], (x) => {
        const steep = Math.abs(s[Math.min(W, x + 1)] - s[Math.max(0, x - 1)]) / 2;
        const lost = noise(x / 17) * 0.6 + noise(x / 5, 9) * 0.4;
        return (row ? strong : 1.8) * taper(u(x)) ** 0.5 * (1.15 - Math.min(0.55, steep * 0.7)) * smooth(row ? 0.3 : 0.18, row ? 0.42 : 0.27, lost); });
      trace(shape, 2, 0); if (ghosts.length) [0.55, 1.1].forEach((ago, i) => trace((ghosts.find(([when]) => when >= ghostAt - ago) ?? ghosts[0])[1], 0.8 - i * 0.2, i + 1));
    } else if (style === "lines" || style === "crumble") {
      const rows = Math.floor(H / PITCH), deep = (x) => (0.9 + ups.height(at(x)) * (style === "crumble" ? 13 : 19)) * taper(u(x));
      const many = style === "crumble";
      for (let k = 0; k < rows; k += 1) line(c, () => k * PITCH + 2.2, (x) => {
        const left = deep(x) - k; const torn = noise(x / 15, k * 3) * 0.7 + noise(x / 4, k * 5 + 1) * 0.3;
        const gone = many ? smooth(-0.05, 0.05, torn - 0.62 + Math.min(1, Math.max(0, left / 3.2)) * 0.45) : smooth(-0.06, 0.06, torn - 0.3 + Math.min(0.12, left * 0.05));
        return 2 * smooth(-0.1, 1.6, left) * gone * (1 - 0.35 * k / rows); });
      if (many && dt) {
        const speed = pace(dt); due -= dt * births(dt) * (0.25 + (values?.loud[0] ?? 0)) * 1.6;
        while (due < 0) { due += -Math.log(1 - Math.random() * 0.98); const x = W * (0.06 + 0.88 * Math.random()), d = deep(x);
          bits.push({ x, y: d * PITCH * (0.5 + 0.4 * Math.random()), v: 0.6 + 0.9 * Math.random(), w: 3 + 9 * Math.random() ** 2, age: 0, seed: Math.random() * 99, drift: (Math.random() - 0.5) * 1.5 }); }
        for (const b of bits) { b.age += dt; b.y += b.v * speed * dt * Math.min(1, b.age); b.x += b.drift * dt; }
        bits = bits.filter((b) => b.y < H + 2);
      }
      if (many) for (const b of bits) { const left = 1 - smooth(H * 0.35, H, b.y), show = smooth(0, 0.6, b.age);
        const n = Math.ceil(b.w / 3); for (let i = 0; i < n; i += 1) { const apart = (1 - left) * 3, w = Math.min(3.2, b.w) * (0.45 + 0.55 * left) * show, h = 1.7 * (0.5 + 0.5 * left) * show;
          c.roundRect(b.x + (i - n / 2) * (2.6 + apart * hash(b.seed + i)), b.y + (hash(b.seed + i * 3) - 0.5) * apart * 2, w, h, 0.7); } }
    } else {
      const n = 5;
      for (let k = 0; k < n; k += 1) {
        const f = k / (n - 1), rest = 3 + k * 2.6, l = [layers[0], layers[1], layers[2]];
        const lift = (x) => (l[0].height(at(x)) * (1 - f) * 0.6 + l[1].height(at(x)) * f) * (2 + 19 * f) * taper(u(x));
        line(c, (x) => { const free = H - 1.5 - rest; return rest + Math.tanh(lift(x) / free) * free; }, (x) => { const lost = noise(x / 19, k * 2 + 3) * 0.6 + noise(x / 5, k * 7) * 0.4; return (1.7 - 0.8 * f) * taper(u(x)) ** 0.6 * smooth(0.22, 0.32, lost); });
      }
    }
  }
  function paint(now = 0, moving = false) {
    W = canvas.clientWidth; H = canvas.clientHeight; if (!W) return;
    const r = devicePixelRatio || 1, w = Math.round(W * r), h = Math.round(H * r), { ink, dark } = readLook();
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; soft.width = Math.ceil(w / 4); soft.height = Math.ceil(h / 4); }
    const dt = moving && last ? Math.min(0.1, (now - last) / 1000) : 0; last = moving ? now : 0;
    const c = canvas.getContext("2d"); c.setTransform(r, 0, 0, r, 0, 0); c.clearRect(0, 0, W, H);
    c.fillStyle = `rgb(${ink.join(" ")} / ${dark ? 0.82 : 0.78})`; c.beginPath(); draw(c, dt); c.fill();
    // Light spreads round it in the glass.
    const s = soft.getContext("2d"); s.clearRect(0, 0, soft.width, soft.height); s.filter = "blur(1.6px)"; s.drawImage(canvas, 0, 0, soft.width, soft.height);
    c.setTransform(1, 0, 0, 1, 0, 0); c.globalCompositeOperation = "destination-over"; c.globalAlpha = dark ? 0.55 : 0.3; c.drawImage(soft, 0, 0, w, h); c.globalAlpha = 1; c.globalCompositeOperation = "source-over";
  }
  let before = 0;
  music.draw((v, now) => {
    values = v; const sec = before ? Math.min(0.1, (now - before) / 1000) : 0; before = now;
    if (still.matches) return;
    for (const [i, s] of [ups, downs, layers[1], layers[2]].entries()) { const d = i > 1 ? 1 : 0; s.step(sec, { loud: v.loud[d], notes: v.depths[d], sway: v.sway * 0.4 }); }
    paint(now, true);
  });
  new ResizeObserver(() => paint()).observe(canvas); onLook(() => paint());
}
