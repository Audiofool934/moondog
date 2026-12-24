// Draws the window against the stand-in core in harness-preload.cjs and captures each state in
// light and dark, so a change to the window can be looked at without a model, a music service,
// or the listener's own data. Not packaged.
//
//   npm run harness                                  every state, light and dark, 1240x800
//   MOONDOG_HARNESS_STATES=empty,reply npm run harness
//   MOONDOG_HARNESS_THEMES=dark MOONDOG_HARNESS_SIZE=900x700 npm run harness
//   MOONDOG_HARNESS_LOCALE=zh npm run harness       the window's words in another language
//   MOONDOG_HARNESS_SCALE=1 npm run harness         the device scale: 1, 1.25, 1.5 or 2 (the screen's own without it)
//   MOONDOG_HARNESS_THEME=nord npm run harness      one of the window's themes, once, in that theme's own scheme
//   MOONDOG_HARNESS_COVER=strong npm run harness    album colour strength: off, soft, normal or strong
//                                                    a file is named state-theme.png, or state-theme-cover.png
//   MOONDOG_HARNESS_SHOW=1 npm run harness           a visible window to try by hand, in the first of
//                                                    MOONDOG_HARNESS_STATES when it names one
//   MOONDOG_HARNESS_EVAL=check.js npm run harness    runs a script in the page after each state, before the
//                                                    capture, and prints what it returns (for checks)
import { app, BrowserWindow, ipcMain, Menu, nativeTheme, protocol } from "electron";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { windowChrome } from "./platform.mjs";
import { THEMES, themeLook } from "./themes.mjs";
import { drawCover } from "../src/integrations/stable-audio/cover.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.env.MOONDOG_HARNESS_OUT || path.join(here, "release", "harness");
const [width, height] = (process.env.MOONDOG_HARNESS_SIZE || "1240x800").split("x").map(Number);
// A theme the listener can choose is drawn once, in its own scheme; without one the window's own light and dark are.
const worn = THEMES.some((theme) => theme.id === process.env.MOONDOG_HARNESS_THEME && theme.id !== "system") ? process.env.MOONDOG_HARNESS_THEME : null;
const cover = process.env.MOONDOG_HARNESS_COVER || null;
const themes = worn ? [themeLook({ theme: worn }).scheme] : (process.env.MOONDOG_HARNESS_THEMES || "light,dark").split(",").filter(Boolean);
// The device scale is set through the page's debugger, because a Mac's screen decides it otherwise.
const scale = [1, 1.25, 1.5, 2].includes(Number(process.env.MOONDOG_HARNESS_SCALE)) ? Number(process.env.MOONDOG_HARNESS_SCALE) : null;
if (process.env.MOONDOG_HARNESS_SCALE && !scale) process.stderr.write("[harness] MOONDOG_HARNESS_SCALE is 1, 1.25, 1.5 or 2\n");
const locale = process.env.MOONDOG_HARNESS_LOCALE || "en";
const settle = Number(process.env.MOONDOG_HARNESS_SETTLE || 900);
const show = process.env.MOONDOG_HARNESS_SHOW === "1";
const check = process.env.MOONDOG_HARNESS_EVAL ? readFileSync(process.env.MOONDOG_HARNESS_EVAL, "utf8") : null;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = false;

// Each run keeps its own throwaway profile, so its panel widths and choices never reach the real
// app's, and two runs at once don't share one.
const profile = path.join(os.tmpdir(), `moondog-harness-${process.pid}`);
app.setPath("userData", profile);
app.on("quit", () => rmSync(profile, { recursive: true, force: true }));
// Chromium can write into a profile after quit; earlier runs' leftovers go now, unless that run is still alive.
for (const name of readdirSync(os.tmpdir())) {
  const pid = Number(name.match(/^moondog-harness-(\d+)$/u)?.[1]);
  if (!pid || pid === process.pid) continue;
  try { process.kill(pid, 0); } catch { rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true }); }
}
if (!show) setTimeout(() => { process.stderr.write("[harness] timed out\n"); app.exit(1); }, 240_000);

// A track Moondog made plays from moondog-media: as in the app; here every id answers with two minutes of
// silence, and its cover is drawn as main draws one, from a made-up receipt for that id.
protocol.registerSchemesAsPrivileged([{ scheme: "moondog-media", privileges: { standard: true, secure: true, stream: true, corsEnabled: true } }]);
const madeUpReceipt = (id) => {
  const position = parseInt(id.slice(0, 2), 16) % 6 + 1;
  return {
    generated_track_id: id, created_at: "2026-11-02T21:40:00.000Z", bpm: 82,
    shaped_by: [{ term: "dream pop", facet: "genre" }, { term: "reverb wash", facet: "texture" }, { term: "tape saturation", facet: "texture" }],
    stream: { position, featured: ["dream pop", "reverb wash"] },
    generator: { seed: parseInt(id.slice(0, 8), 16), seconds: 150 }, audio: { duration_seconds: 150,
      loudness: Array.from({ length: 64 }, (_, index) => Math.min(1, index / 6) * (0.7 + 0.3 * Math.sin(index / (3 + position)))) },
  };
};
const silence = (() => {
  const data = Buffer.alloc(120 * 44100 * 4);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii"); header.writeUInt32LE(36 + data.length, 4); header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii"); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22);
  header.writeUInt32LE(44100, 24); header.writeUInt32LE(176400, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii"); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
})();

app.whenReady().then(async () => {
  protocol.handle("moondog-media", (request) => {
    const cover = /^\/([0-9a-f-]{36})\/cover\.svg$/u.exec(new URL(request.url).pathname);
    if (cover) return new Response(drawCover(madeUpReceipt(cover[1])).svg, { headers: { "Content-Type": "image/svg+xml", "Access-Control-Allow-Origin": "*" } });
    return new Response(silence, { headers: { "Content-Type": "audio/wav" } });
  });
  const window = new BrowserWindow({
    width, height, useContentSize: true, show, title: "Moondog harness",
    ...windowChrome(process.env.MOONDOG_HARNESS_PLATFORM || process.platform),
    webPreferences: {
      preload: path.join(here, "harness-preload.cjs"),
      // The stand-in core shares the page's context. The shipped window isolates it.
      contextIsolation: false, sandbox: false, backgroundThrottling: false,
    },
  });
  window.webContents.on("console-message", (event) => {
    if (event.level === "error" || event.level === "warning") process.stderr.write(`[page] ${event.message}\n`);
  });
  const load = () => window.loadFile(path.join(here, "dist", "index.html"), { query: { locale } });
  // A theme chosen in Settings sets the scheme, as main.mjs does; System is the scheme this run draws.
  let drawing = themes[0] ?? "light";
  ipcMain.handle("harness-appearance", (_event, choice) => {
    const { scheme } = themeLook(choice);
    nativeTheme.themeSource = scheme === "system" ? drawing : scheme;
  });
  if (show) {
    if (worn) nativeTheme.themeSource = drawing;
    // A window to try by hand opens real menus, as main.mjs builds them, so a menu's choices can be tried too.
    const template = (items, choose) => items.map((item) => item.type === "separator" ? { type: "separator" } : item.type === "header" ? { type: "header", label: String(item.label ?? "") } : {
      label: String(item.label ?? ""), enabled: item.enabled !== false,
      ...(item.checked !== undefined ? { type: "checkbox", checked: item.checked === true } : {}),
      ...(Array.isArray(item.submenu) ? { submenu: template(item.submenu, choose) } : { click: () => choose(item.id) }),
    });
    ipcMain.handle("harness-menu", (_event, { items, x, y, positioningItem }) => new Promise((resolve) => {
      let chosen = null;
      const list = Array.isArray(items) ? items : [];
      const menu = Menu.buildFromTemplate(template(list, (id) => { chosen = id; resolve(id); }));
      menu.popup({ window, ...(Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x), y: Math.round(y) } : {}),
        ...(Number.isInteger(positioningItem) && positioningItem >= 0 && positioningItem < list.length ? { positioningItem } : {}),
        callback: () => setTimeout(() => resolve(chosen), 50) });
    }));
    await load();
    const first = process.env.MOONDOG_HARNESS_STATES?.split(",")[0];
    if (first) { await wait(350); await window.webContents.executeJavaScript(`window.__harness.setState(${JSON.stringify(first)})`); }
    return;
  }

  await mkdir(out, { recursive: true });
  await load();
  // The debugger answers only once a page is there.
  if (scale || check) window.webContents.debugger.attach();
  // A hidden window has no focus of its own; a check needs the page to act and draw as the one being typed in.
  if (check) await window.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  const scaled = () => (scale ? window.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: scale, mobile: false }) : null);
  await scaled();
  // A state can carry its own size, as narrow does.
  const states = process.env.MOONDOG_HARNESS_STATES?.split(",").filter(Boolean)
    ?? (await window.webContents.executeJavaScript("window.__harness.states")).map((name) => (name === "narrow" ? "narrow@760x600" : name));
  for (const theme of themes) {
    drawing = theme;
    for (const entry of states) {
      // A state that chose a theme of its own must not leave its scheme to the next one.
      nativeTheme.themeSource = theme;
      // A state name may end in @WIDTHxHEIGHT to draw it at another size.
      const [name, size] = entry.split("@");
      const [w, h] = size ? size.split("x").map(Number) : [width, height];
      window.setContentSize(w, h);
      await scaled();
      // Every capture starts from a fresh page at its own size: the page decides which panels fit when it loads.
      await load();
      await wait(350);
      // A state that fails is reported and skipped, so one mistake doesn't hold the run open.
      const actions = await window.webContents.executeJavaScript(`window.__harness.setState(${JSON.stringify(name)})`)
        .catch((error) => { process.stderr.write(`[harness] ${entry}: ${error.message}\n`); return { skip: true }; });
      if (actions?.skip) continue;
      if (actions?.hover) {
        // The page draws a state on its next frame; the pointer aims once it has, or later when the state says so.
        await wait(actions.hoverAfter ?? 250);
        // The pointer aims at the middle, or at the share of the width and height the state names.
        const [across, down] = actions.at ?? [0.5, 0.5];
        const point = await window.webContents.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(actions.hover)})?.getBoundingClientRect();
          return r ? { x: Math.round(r.x + r.width * ${Number(across)}), y: Math.round(r.y + r.height * ${Number(down)}) } : null; })()`);
        if (point) window.webContents.sendInputEvent({ type: "mouseMove", ...point });
      }
      // A state that takes longer to come to rest says how much longer.
      if (actions?.wait) await wait(actions.wait);
      if (check) {
        const result = await window.webContents.executeJavaScript(`(async () => { ${check}\n })()`).catch((error) => { failed = true; return { error: String(error) }; });
        process.stdout.write(`[check] ${entry} ${worn ?? theme} ${JSON.stringify(result)}\n`);
      }
      await wait(settle);
      // At a set scale the picture comes from the debugger too, in that scale's own pixels.
      const png = scale ? Buffer.from((await window.webContents.debugger.sendCommand("Page.captureScreenshot", { format: "png" })).data, "base64")
        : (await window.webContents.capturePage()).toPNG();
      const file = path.join(out, `${entry.replace(/[@x]/gu, (c) => (c === "@" ? "-" : "x"))}-${worn ?? theme}${cover ? `-${cover}` : ""}.png`);
      await writeFile(file, png);
      process.stdout.write(`${path.relative(here, file)}\n`);
    }
  }
  window.destroy();
  app.exit(failed ? 1 : 0);
}, (error) => { process.stderr.write(`${error?.stack ?? error}\n`); app.exit(1); });
