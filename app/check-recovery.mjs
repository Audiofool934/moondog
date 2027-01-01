// Ends the packaged app's graphics process again and again, under the record above the words, the record in the full
// window and every scene, and checks that each is drawn again by itself and never leaves Chromium's white box.
// Runs before every release beside the smoke check, on the same app (MOONDOG_SMOKE_EXECUTABLE names another).
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { desktopTarget } from "./pack-config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const target = desktopTarget();
const { version } = JSON.parse(await readFile(path.join(here, "..", "package.json"), "utf8"));
const executable = process.env.MOONDOG_SMOKE_EXECUTABLE || path.join(here, "release", "qa.noindex", version, target.unpacked, ...({
  darwin: ["Moondog.app", "Contents", "MacOS", "Moondog"], win32: ["Moondog.exe"], linux: ["moondog"],
}[target.platform]));
const out = path.join(here, "release", "smoke");
const isolated = await mkdtemp(path.join(os.tmpdir(), "moondog-recovery-"));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deadline = Date.now() + 150_000;
// Only what a window needs from this machine, never credentials or the maintainer's own Moondog.
const environment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|SHELL|DISPLAY|XAUTHORITY|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|LANG|LC_.+|CI|APPIMAGE_EXTRACT_AND_RUN)$/iu.test(key))),
  MOONDOG_CONFIG_HOME: path.join(isolated, "config"), MOONDOG_STATE_HOME: path.join(isolated, "state"),
};
let log = "";
let exited = false;
const child = spawn(executable, [
  "--remote-debugging-port=0",
  // The runners have no graphics card, so WebGL is drawn in software. Chromium quits an app whose graphics process
  // ends this often in a row; here it is ended on purpose.
  "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-process-crash-limit",
  ...(process.env.CI && process.platform === "linux" ? ["--no-sandbox"] : []),
], {
  cwd: isolated, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"],
  env: { ...environment, MOONDOG_APP_USER_DATA: path.join(isolated, "window"), MOONDOG_LANGUAGE: "en", MOONDOG_UPDATE_CHECK: "off", MOONDOG_SYSTEM_MUSIC: "off", MOONDOG_LYRICS: "off" },
});
const gone = new Promise((resolve) => { for (const end of ["exit", "error"]) child.once(end, (why) => { exited = true; log += `\n${end}: ${why}`; resolve(); }); });
for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { log = (log + data).slice(-64 * 1024); });

async function until(fn, label, limit = deadline - Date.now()) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    assert(!exited, `The app exited before ${label}.\n${log}`);
    const result = await fn();
    if (result) return result;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}
// One DevTools connection, to the page or to the whole browser.
async function connect(url) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  const waiting = new Map();
  let sequence = 0;
  socket.addEventListener("message", ({ data }) => {
    const { id, result, error } = JSON.parse(String(data));
    const waiter = waiting.get(id);
    waiting.delete(id);
    if (error) waiter?.reject(new Error(error.message)); else waiter?.resolve(result);
  });
  return {
    send: (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`No answer to ${method}`)); }, 15_000);
      const settle = (fn) => (value) => { clearTimeout(timer); fn(value); };
      waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      socket.send(JSON.stringify({ id, method, params }));
    }),
    close: () => socket.close(),
  };
}

let page;
let browser;
const evaluate = async (expression) => {
  const { result, exceptionDetails } = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return result.value;
};
const picture = async (name) => writeFile(path.join(out, `${process.platform}-recovery-${name}.png`), Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
// A lost canvas that can be seen is the white box. The context asked for again is the one the canvas already has.
const stateOf = (canvas) => evaluate(`(() => { const canvas = document.querySelector("[data-${canvas}]"); const gl = canvas.getContext("webgl2");
  const lost = !gl || gl.isContextLost(); const seen = getComputedStyle(canvas).visibility === "visible" && canvas.clientWidth > 0;
  return { webgl: Boolean(gl), lost, box: lost && seen, drawn: !lost && seen && !document.querySelector(".stand-in"), losses: window.losses ?? 0 }; })()`);

try {
  await mkdir(out, { recursive: true });
  const port = await until(async () => (await readFile(path.join(isolated, "window", "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0], "the desktop debugger");
  const json = async (name) => { try { return await (await fetch(`http://127.0.0.1:${port}/json/${name}`, { signal: AbortSignal.timeout(1000) })).json(); } catch { return null; } };
  page = await connect((await until(async () => (await json("list"))?.find((entry) => entry.type === "page" && entry.url.startsWith("file:")), "the window")).webSocketDebuggerUrl);
  browser = await connect((await until(() => json("version"), "the browser")).webSocketDebuggerUrl);
  await until(() => evaluate('Boolean(document.querySelector(".sheet:not([hidden]) .sheet-card.asking"))'), "the first-run screen");
  for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await until(() => evaluate('Boolean(document.querySelector(".sheet[hidden]"))'), "the first-run screen to close");
  await evaluate(`addEventListener("webglcontextlost", () => { window.losses = (window.losses ?? 0) + 1; }, true)`);

  const views = [["record", "home", null], ["immersive-record", "record", "[data-expand]"],
    // Each scene is chosen in Settings, as not all of them stand in the full window's corner.
    ...["hills", "stars", "signal", "sleeve", "water"].map((scene) => ["scene", scene, "[data-all-visuals]", `.sheet [data-key="visual:${scene}"]`, ".sheet-close"])];
  for (const [canvas, name, ...steps] of views) {
    for (const step of steps.filter(Boolean)) await evaluate(`document.querySelector(${JSON.stringify(step)}).click()`);
    const before = await until(async () => { const state = await stateOf(canvas); return state.drawn && state; }, `${name} to be drawn`, 15_000);
    // Twice each: one loss alone was always recovered from.
    for (let time = 1; time <= 2; time += 1) {
      const { losses } = time === 1 ? before : await stateOf(canvas);
      await browser.send("Browser.crashGpuProcess").catch(() => {});
      await until(async () => {
        const state = await stateOf(canvas);
        // A context is lost before the page is told, on a slow computer by more than a quarter of a second. A box that
        // is still there after this long stays.
        if (state.box) {
          const told = Date.now() + 2_000;
          while ((await stateOf(canvas)).box) {
            assert(Date.now() < told, `${name} shows a white box after the graphics process ended (${time})`);
            await delay(50);
          }
        }
        return state.losses > losses && state.drawn;
      }, `${name} to be drawn again after the graphics process ended (${time})`, 20_000);
    }
    await delay(300);
    await picture(name);
  }
  // Closed, the full window gives its graphics memory back; opened again, it is drawn as before.
  for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await until(() => evaluate(`["immersive-record", "scene"].every((name) => document.querySelector(\`[data-\${name}]\`).width === 1)`), "the closed full window to give back its memory", 10_000);
  await evaluate('document.querySelector("[data-expand]").click()');
  await until(async () => (await stateOf("scene")).drawn && evaluate('document.querySelector("[data-scene]").width > 1'), "the last scene to be drawn on opening again", 5_000);
  await evaluate(`document.querySelector('[data-scene-button="record"]').click()`);
  await until(async () => (await stateOf("immersive-record")).drawn && evaluate('document.querySelector("[data-immersive-record]").width > 1'), "the record to be drawn on opening again", 5_000);
  await delay(1200);
  await picture("record-again");
  assert.match(await evaluate("window.moondogApp.graphicsReport()"), /^Graphics process ended: /u);
  console.log(`The record and every scene came back each time on ${process.platform}/${process.arch}.`);
} catch (error) {
  if (page) await picture("failure").catch(() => {});
  throw error;
} finally {
  page?.close();
  browser?.close();
  if (child.pid && !exited) {
    if (process.platform === "win32") await promisify(execFile)("taskkill", ["/PID", String(child.pid), "/T", "/F"]).catch(() => {});
    else { try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already closed. */ } }
    await gone;
  }
  if (process.platform !== "win32") await promisify(execFile)(process.execPath, [path.join(here, "..", "scripts", "moondog.mjs"), "serve", "--stop", "--now"], { env: environment }).catch(() => {});
  await writeFile(path.join(out, `${process.platform}-recovery.log`), log).catch(() => {});
  await rm(isolated, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
