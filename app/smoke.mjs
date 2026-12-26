// Launch the real packaged desktop with empty state, exercise its first run and Settings, then quit.
// Uses Node's built-in CDP transport; no model, account, or browser driver is needed.
// MOONDOG_SMOKE_EXECUTABLE runs an installed app or an AppImage instead of the unpacked build.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { desktopTarget } from "./pack-config.mjs";
import { createFictionalSpotifyHistoryArchive } from "../src/demo/fictional-spotify-history.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const target = desktopTarget();
const { version } = JSON.parse(await readFile(path.join(here, "..", "package.json"), "utf8"));
// Where `npm run pack:dir` leaves the unpacked app.
const base = path.join(here, "release", "qa.noindex", version, target.unpacked);
const executable = process.env.MOONDOG_SMOKE_EXECUTABLE || path.join(base, ...({
  darwin: ["Moondog.app", "Contents", "MacOS", "Moondog"], win32: ["Moondog.exe"], linux: ["moondog"],
}[target.platform]));
const out = path.join(here, "release", "smoke");
const isolated = await mkdtemp(path.join(os.tmpdir(), "moondog-desktop-smoke-"));
const server = net.createServer();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
await new Promise((resolve) => server.close(resolve));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let child;
let socket;
let exited = false;
let exit;
let log = "";
let sequence = 0;
const pending = new Map();
const exceptions = [];
const deadline = Date.now() + 60_000;
// Carry only the host settings needed to launch a window, never provider credentials or
// personal Moondog overrides from the maintainer's shell.
const hostEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|SHELL|DISPLAY|XAUTHORITY|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|LANG|LC_.+|CI|APPIMAGE_EXTRACT_AND_RUN)$/iu.test(key)));
async function until(fn, label) {
  while (Date.now() < deadline) {
    if (exited) throw new Error(`App exited before ${label}.\n${log}`);
    const result = await fn();
    if (result) return result;
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${label}.\n${await windowState()}\n${log}`);
}
// What the window showed when a wait ran out, so a failure on another system can be read from its log.
async function windowState() {
  try {
    const state = await evaluate(`JSON.stringify({ width: innerWidth, layout: document.getElementById("window")?.className,
      focus: document.activeElement?.outerHTML.slice(0, 160),
      sidebar: document.querySelector("[data-toggle-sidebar]")?.getAttribute("aria-pressed"),
      search: document.querySelector(".taste-search")?.getClientRects().length ?? null,
      turns: document.querySelectorAll("[data-column] > *").length,
      text: document.querySelector("[data-column]")?.innerText.slice(0, 120) })`, 2_000);
    const { data } = await cdp("Page.captureScreenshot", { format: "png" }, 5_000);
    await writeFile(path.join(out, `${process.platform}-timeout.png`), Buffer.from(data, "base64"));
    return state;
  } catch { return ""; }
}
function cdp(method, params = {}, timeoutMs = 10_000) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timed out: ${method}`)); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression, timeoutMs) {
  const result = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result?.value;
}

// A real file drop, which goes through the sandboxed preload.
async function dropFile(file) {
  const drag = { x: 450, y: 350, data: { items: [], files: [file], dragOperationsMask: 1 } };
  for (const type of ["dragEnter", "dragOver", "drop"]) await cdp("Input.dispatchDragEvent", { type, ...drag });
}

async function previewDroppedArchive(archive) {
  await dropFile(archive);
  return until(() => evaluate(`document.querySelector('.sheet:not([hidden]) [data-key="import:commit"]') &&
    document.querySelector('.sheet:not([hidden]) .facts').innerText`), "the fictional history preview");
}

try {
  await mkdir(out, { recursive: true });
  child = spawn(executable, process.env.CI && process.platform === "linux" ? ["--no-sandbox"] : [], {
    cwd: isolated,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...hostEnvironment,
      MOONDOG_APP_DEBUG_PORT: String(port), MOONDOG_APP_USER_DATA: path.join(isolated, "window"),
      MOONDOG_CONFIG_HOME: path.join(isolated, "config"), MOONDOG_STATE_HOME: path.join(isolated, "state"),
      MOONDOG_LANGUAGE: "en", MOONDOG_UPDATE_CHECK: "off", MOONDOG_SYSTEM_MUSIC: "off", MOONDOG_LYRICS: "off",
    },
  });
  exit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => { exited = true; resolve({ code, signal }); });
  });
  // A failed launch must be reported even while the debugger endpoint is still being polled.
  exit.catch((error) => { exited = true; log += error.message; });
  const collect = (data) => { log = (log + data).slice(-64 * 1024); };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const page = await until(async () => {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
      return pages.find((entry) => entry.type === "page" && entry.url.startsWith("file:"));
    } catch { return null; }
  }, "the desktop debugger");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, "open");
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(message.error.message)); else waiter.resolve(message.result);
  });
  await cdp("Runtime.enable");
  // The sheet is opened only after the real utility process has returned first-run state.
  // A cold AppImage can expose its debugger before the renderer answers its first DOM read.
  await until(() => evaluate('Boolean(document.querySelector(".sheet:not([hidden]) .sheet-card.asking"))',
    Math.max(1, deadline - Date.now())), "the core's first-run screen");
  assert.equal(await evaluate("typeof window.moondogApp.version"), "function", "The sandboxed preload must load");
  const { data: firstRun } = await cdp("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(out, `${process.platform}-first-run.png`), Buffer.from(firstRun, "base64"));
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await until(async () => {
    try { return JSON.parse(await readFile(path.join(isolated, "config", "first-run.json"), "utf8")).skipped; } catch { return false; }
  }, "the core to save the skipped first run");
  await until(() => evaluate('Boolean(document.querySelector(".sheet[hidden]"))'), "the first-run screen to close");
  const archive = path.join(isolated, "fictional history.zip");
  await writeFile(archive, createFictionalSpotifyHistoryArchive());
  const firstPreview = await previewDroppedArchive(archive);
  assert.match(firstPreview, /Change in play count \+52 · New records 52 · Duplicates 0/u);
  await evaluate('document.querySelector(\'[data-key="import:commit"]\').click()');
  await until(() => evaluate('Boolean(document.querySelector(".sheet[hidden]")) && document.querySelector("[data-column]").innerText.includes("Midnight Lines")'), "the imported listening profile");
  const { data: profile } = await cdp("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(out, `${process.platform}-profile.png`), Buffer.from(profile, "base64"));
  const playlist = path.join(isolated, "Fictional night drive.m3u8");
  await writeFile(playlist, "#EXTM3U\n#EXTINF:180,Mara Vale - Midnight Lines\nMidnight Lines.flac\n");
  await dropFile(playlist);
  await until(() => evaluate('document.body.innerText.includes("Imported Fictional night drive.")'), "the dropped playlist file to join the library");
  await evaluate('document.querySelector("[data-input]").focus()');
  await cdp("Input.insertText", { text: "/taste" });
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await until(() => evaluate('document.activeElement.matches(".taste-search") && document.querySelector("[data-toggle-sidebar]").getAttribute("aria-pressed") === "true"'), "the Taste sidebar and its focused search");
  await cdp("Input.insertText", { text: "Midnight Lines" });
  await until(() => evaluate('document.querySelectorAll(".taste-open").length === 1 && document.querySelector(".taste-open").innerText.includes("Mara Vale")'), "the matching recording");
  await evaluate('document.querySelector(".taste-open").click()');
  assert.equal(await evaluate('document.querySelector(".taste-row.open .taste-words span").innerText'), "Mara Vale");
  await evaluate('document.querySelector(\'.taste-row.open [data-key^="more:"]\').click()');
  await until(() => evaluate('document.querySelector("[data-input]").value.includes(\'Artist: "Mara Vale"\') && document.querySelector("[data-toggle-sidebar]").getAttribute("aria-pressed") === "false"'), "the selected recording in the conversation");
  const repeatPreview = await previewDroppedArchive(archive);
  assert.match(repeatPreview, /Already imported\. No changes expected\./u);
  assert.match(repeatPreview, /Change in play count 0 · New records 0 · Duplicates 52/u);
  await evaluate(`Array.from(document.querySelectorAll('.sheet:not([hidden]) .facts li'))
    .find(row => row.innerText.startsWith("Change in play count")).scrollIntoView({ block: "nearest", behavior: "instant" })`);
  const { data: impact } = await cdp("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(out, `${process.platform}-import-impact.png`), Buffer.from(impact, "base64"));
  await evaluate(`document.querySelector('.sheet:not([hidden]) [data-key="import:back"]').click()`);
  await until(() => evaluate(`Boolean(document.querySelector('.sheet:not([hidden]) [data-key="import:file"]'))`), "Cancel to return to file selection");
  await evaluate(`document.querySelector('.sheet:not([hidden]) [data-key="close"]').click()`);
  await until(() => evaluate('Boolean(document.querySelector(".sheet[hidden]"))'), "the import sheet to close");
  await evaluate('document.querySelector("[data-settings-button]").click()');
  await until(() => evaluate(`Boolean(document.querySelector('.sheet:not([hidden]) [aria-label="Settings"] [data-key="nav:general"]'))`), "Settings to reopen");
  await evaluate(`document.querySelector('.sheet:not([hidden]) [data-key="nav:general"]').click()`);
  await until(() => evaluate(`Boolean(document.querySelector('.sheet:not([hidden]) [data-section="general"]'))`), "General settings to open");
  assert.equal(await evaluate('Boolean(document.querySelector("[data-input]") && document.querySelector("[data-record]").width > 0)'), true);
  const { data: settings } = await cdp("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(out, `${process.platform}-settings.png`), Buffer.from(settings, "base64"));
  assert.deepEqual(exceptions, [], "The real renderer must not throw");
  // Windows/Linux's Close button must quit the app. macOS keeps its window after Close, so quit
  // the browser process instead. Both routes must let the utility process stop cleanly.
  await cdp(process.platform === "darwin" ? "Browser.close" : "Page.close").catch(() => {});
  const result = await Promise.race([exit, delay(12_000).then(() => { throw new Error("The app did not quit cleanly"); })]);
  assert.equal(result.code, 0, `App quit failed: ${JSON.stringify(result)}\n${log}`);
  await writeFile(path.join(out, `${process.platform}.json`), `${JSON.stringify({ platform: process.platform, arch: process.arch, firstRun: true, saved: true, imported: true, playlistDropped: true, importImpact: true, repeatCancelled: true, settings: true, cleanExit: true }, null, 2)}\n`);
  console.log(`Packaged desktop smoke passed on ${process.platform}/${process.arch}. Screenshots: ${path.relative(here, out)}`);
} catch (error) {
  // A provider-independent import error is often visible in the sheet rather than stderr.
  // Keep that evidence before the isolated app and its data are removed.
  if (socket?.readyState === WebSocket.OPEN) {
    const page = await evaluate('document.body.innerText.slice(0, 12000)').catch(() => null);
    await writeFile(path.join(out, `${process.platform}-failure.json`), `${JSON.stringify({ error: error.message, page, exceptions }, null, 2)}\n`).catch(() => {});
    const screenshot = await cdp("Page.captureScreenshot", { format: "png" }).catch(() => null);
    if (screenshot) await writeFile(path.join(out, `${process.platform}-failure.png`), Buffer.from(screenshot.data, "base64")).catch(() => {});
  }
  throw error;
} finally {
  socket?.close();
  for (const { timer, reject } of pending.values()) { clearTimeout(timer); reject(new Error("Smoke test closed")); }
  if (child?.pid && !exited) {
    if (process.platform === "win32") await promisify(execFile)("taskkill", ["/PID", String(child.pid), "/T", "/F"]).catch(() => {});
    else { try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already closed. */ } }
    await exit.catch(() => {});
  }
  // The app leaves its server for a minute, in case it opens again.
  if (process.platform !== "win32") await promisify(execFile)(process.execPath, [path.join(here, "..", "scripts", "moondog.mjs"), "serve", "--stop", "--now"], {
    env: { ...hostEnvironment, MOONDOG_CONFIG_HOME: path.join(isolated, "config"), MOONDOG_STATE_HOME: path.join(isolated, "state") },
  }).catch((error) => { log += `\n${error.message}`; });
  await writeFile(path.join(out, `${process.platform}.log`), log).catch(() => {});
  await rm(isolated, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
