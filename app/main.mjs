// Moondog: a native window on the same core as the `moondog` command, as a desktop
// app is to its command line. The core runs in its own Node process (core-process.mjs); the
// window draws conversations, the conversation, and what is playing. On macOS the music
// keeps going when the window hides.
import { app, autoUpdater as squirrel, BrowserWindow, dialog, ipcMain, Menu, MessageChannelMain, nativeTheme, protocol, screen, shell, utilityProcess } from "electron";
import electronUpdater from "electron-updater";
import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { readLoginShellPath } from "../src/core/host.mjs";
import { resolveMoondogStateDirectory } from "../src/core/state-directory.mjs";
import { createLocalMedia } from "../src/integrations/local-music/media-request.mjs";
import { trackFolderCover } from "../src/integrations/stable-audio/cover.mjs";
import { windowLocale, windowStrings } from "./strings.mjs";
import { coverLight, themeChoice, themeLook } from "./themes.mjs";
import { createUpdates } from "./updates.mjs";
import { accelerators, choosePlaylistExport, lightsAt, needsLoginShell, playlistExportResult, savePicture, smallestWindow, windowChrome, zoomOf, zoomStep } from "./platform.mjs";
import { graphicsEnded, graphicsReport, installDownloadedUpdate, pageGone, restartOptions } from "./lifecycle.mjs";
import { createPhone } from "./phone.mjs";
import { createCoreShutdown } from "./shutdown.mjs";
import { coded, runsWithoutServer, usesServer } from "../src/runtime/server/protocol.mjs";
import { openServerCore, prepareServer, stopServerForUpdate } from "./server-core.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const isMac = process.platform === "darwin";
if (!app.isPackaged && process.argv.includes("--simulated")) process.env.MOONDOG_APP_SIMULATED = "1";
// Packaged release and smoke checks keep window preferences and Chromium storage disposable too.
if (process.env.MOONDOG_APP_USER_DATA) {
  const directory = process.env.MOONDOG_APP_USER_DATA;
  if (!path.isAbsolute(directory)) throw new Error("MOONDOG_APP_USER_DATA must be an absolute path.");
  mkdirSync(directory, { recursive: true });
  app.setPath("userData", directory);
  app.setPath("sessionData", directory);
}
if (process.platform === "win32") app.setAppUserModelId("ai.audiofool.moondog");
// One Moondog per profile. A second launch shows the open window instead of starting a second core on
// the same conversations; macOS's own launcher already does this for an app opened from Finder.
const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();
// Chromium stops giving a page WebGL once the graphics process has ended a few times, which a Mac's sleep or a change of
// cards can bring about, and the record would stay lost until the next start. This page draws only Moondog's own shaders.
app.disableDomainBlockingFor3DAPIs();
const graphicsFile = () => path.join(app.getPath("userData"), "graphics-ended.json");
const graphicsEnds = () => { try { return JSON.parse(readFileSync(graphicsFile(), "utf8")); } catch { return []; } };
app.on("child-process-gone", (_event, details) => {
  if (details.type !== "GPU" || quitting) return;
  process.stderr.write(`The graphics process ended: ${details.reason}, exit code ${details.exitCode}.\n`);
  try { writeFileSync(graphicsFile(), JSON.stringify(graphicsEnded(graphicsEnds(), details, { at: Date.now(), uptime: process.uptime() }))); } catch { /* Only a report is the poorer. */ }
});
ipcMain.handle("graphics-report", () => graphicsReport(graphicsEnds(), Date.now()));
// For automated checks: lets a DevTools client drive the window.
if (process.env.MOONDOG_APP_DEBUG_PORT) app.commandLine.appendSwitch("remote-debugging-port", process.env.MOONDOG_APP_DEBUG_PORT);

// The tracks Moondog makes on this Mac (src/integrations/stable-audio) play in the window from
// moondog-media://generated/<id>. The scheme serves those files and nothing else, so the page never
// holds a path or reads a folder; it answers byte ranges, so the listener can move in a track.
// moondog-media://generated/<id>/cover.svg is the track's cover, drawn from its receipt (cover.mjs);
// it allows a cross-origin read, so the window can take its colours as it does any cover's.
// moondog-media://local/ serves the listener's own songs and their covers the same way (media-request.mjs).
protocol.registerSchemesAsPrivileged([{ scheme: "moondog-media", privileges: { standard: true, secure: true, stream: true, corsEnabled: true } }]);
const generatedTrackId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
let localMedia = null;
async function mediaResponse(request) {
  const url = new URL(request.url);
  if (url.hostname === "local") {
    localMedia ??= createLocalMedia({ environment: { ...process.env, PATH: await loginShellPath ?? process.env.PATH } });
    const found = await localMedia.find(request.url).catch(() => null);
    return found ? serveFile(request, found.file, found.type, found.immutable ? { "Access-Control-Allow-Origin": "*", "Cache-Control": "max-age=31536000, immutable" } : {})
      : new Response(null, { status: 404 });
  }
  const cover = /^\/([^/]+)\/cover\.svg$/u.exec(url.pathname);
  if (cover) {
    const svg = url.hostname === "generated" && generatedTrackId.test(cover[1])
      ? await trackFolderCover(path.join(resolveMoondogStateDirectory(), "generated", cover[1])).catch(() => null) : null;
    return svg ? new Response(svg, { headers: { "Content-Type": "image/svg+xml", "Access-Control-Allow-Origin": "*", "Cache-Control": "max-age=3600" } })
      : new Response(null, { status: 404 });
  }
  const id = url.pathname.slice(1);
  if (url.hostname !== "generated" || !generatedTrackId.test(id)) return new Response(null, { status: 404 });
  const file = path.join(resolveMoondogStateDirectory(), "generated", id, "track.wav");
  return serveFile(request, file, "audio/wav");
}
// A file as the page's players ask for it, whole or by a byte range.
async function serveFile(request, file, type, headers = {}) {
  let size;
  try {
    const info = await stat(file);
    if (!info.isFile()) return new Response(null, { status: 404 });
    size = info.size;
  } catch {
    return new Response(null, { status: 404 });
  }
  const range = /^bytes=(\d*)-(\d*)$/u.exec(request.headers.get("range") ?? "");
  let start = 0;
  let end = size - 1;
  if (range && (range[1] || range[2])) {
    start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  return new Response(Readable.toWeb(createReadStream(file, { start, end })), {
    status: range ? 206 : 200,
    headers: { ...headers, "Content-Type": type, "Content-Length": String(end - start + 1), "Accept-Ranges": "bytes",
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) },
  });
}

// The window's canvas, from app/renderer/tokens.css.
const background = () => themeLook(appearance).ground ?? (nativeTheme.shouldUseDarkColors ? "#141413" : "#F7F6F2");
let locale = "en";

// Opened from Finder or the Dock, the app gets a minimal PATH, and the core couldn't find
// programs such as codex for web research. The packaged app gives it the PATH a login shell sets.
const loginShellPath = needsLoginShell(process.platform, app.isPackaged) ? readLoginShellPath() : Promise.resolve(null);

// Asking the shell can take longer than everything else at launch, so the core starts with the PATH it
// gave last time, and hears of a different one when the shell answers.
const shellPathFile = () => path.join(app.getPath("userData"), "shell-path.json");
function lastShellPath() {
  try { return JSON.parse(readFileSync(shellPathFile(), "utf8")); } catch { return null; /* The first launch waits for the shell. */ }
}
async function startingShellPath() {
  if (!needsLoginShell(process.platform, app.isPackaged)) return null;
  const last = lastShellPath();
  const now = loginShellPath.then((found) => {
    if (found && found !== last) {
      try { writeFileSync(shellPathFile(), JSON.stringify(found)); } catch { /* The next launch waits again. */ }
      if (typeof last === "string") core?.postMessage({ type: "shell-path", path: found });
    }
    return found;
  });
  return typeof last === "string" && last ? last : now;
}

function coreEnvironment(shellPath) {
  const environment = { ...process.env };
  // Without a terminal's locale, the core speaks the system's language unless the listener chose one.
  if (!environment.LC_ALL && !environment.LC_MESSAGES && !environment.LANG) {
    environment.LANG = `${{ zh: "zh_CN", "zh-Hant": "zh_TW", pt: "pt_BR" }[locale] ?? locale}.UTF-8`;
  }
  return {
    ...environment,
    ...(shellPath ? { PATH: shellPath } : {}),
    MOONDOG_CODE_CACHE: path.join(app.getPath("userData"), "core-cache"),
    // The Mac's own region, which LANG above may not carry, for the Apple Music storefront.
    ...(app.getLocaleCountryCode() ? { MOONDOG_SYSTEM_REGION: app.getLocaleCountryCode() } : {}),
    // The packaged app updates as a whole, so the npm update notice doesn't apply.
    ...(app.isPackaged ? { MOONDOG_UPDATE_CHECK: "off" } : {}),
  };
}

let window = null;
let core = null;
let quitting = false;
const shutdownCore = createCoreShutdown({ getCore: () => core, stopMusic: () => musicHelper?.stdin.end() });
// What the page last said it can do; the menu greys out what would do nothing. onAir is Moondog's own
// channel: whether it can start, and whether it is on.
const playback = { controllable: false, streaming: false, onAir: { available: false, on: false } };
let dockMenu = null;
const command = (name) => () => window?.webContents.send("command", name);
// An invite link, moondog://invite/<code>, opens Moondog with the code for its own model. The page
// hands the code to the core, which checks it. A link that starts the app waits for the page.
const INVITE_LINK = /^moondog:\/\/invite\/(md-[0-9a-z]{24})\/?$/iu;
const inviteLink = (values) => values.find((value) => typeof value === "string" && value.toLowerCase().startsWith("moondog://"));
let pageLoaded = false;
let waitingInvite = null;
function openInvite(link) {
  const code = INVITE_LINK.exec(String(link ?? ""))?.[1]?.toLowerCase();
  if (!code) return;
  if (!window || !pageLoaded) { waitingInvite = code; return; }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  window.webContents.send("invite", code);
}
app.on("open-url", (event, link) => { event.preventDefault(); openInvite(link); });
// Windows and Linux hand a link to the app as an argument.
if (process.platform !== "darwin") openInvite(inviteLink(process.argv));
// On Air is checked while it is on. A click asks the page, whose answer sets the check, so the click
// itself leaves the check as it was.
const onAirItem = (t, extra = {}) => ({ id: "on-air", type: "checkbox", label: t("menuOnAir"), ...extra,
  enabled: playback.onAir.available || playback.onAir.on, checked: playback.onAir.on,
  click: (item) => { item.checked = playback.onAir.on; command("on-air")(); } });

// A newer Moondog from GitHub releases (updates.mjs): the window offers it at the top right and shows
// its download, and the Moondog menu checks for one, downloads it, or restarts into it.
let updatePhase = "idle";
// The update channel the listener picked in Settings, kept beside the window's place. Until they
// pick, a beta version follows beta and a stable one stable.
const updateChannelFile = () => path.join(app.getPath("userData"), "updates.json");
const savedBeta = () => {
  try {
    const saved = JSON.parse(readFileSync(updateChannelFile(), "utf8"));
    if (typeof saved?.beta === "boolean") return saved.beta;
  } catch { /* Nothing picked yet. */ }
  return app.getVersion().includes("-");
};
const updates = createUpdates({
  beta: savedBeta(),
  // Only a packaged app updates; reading autoUpdater makes electron-updater's platform updater.
  // Linux updates run inside an AppImage, not an unpacked development or smoke-test directory.
  autoUpdater: app.isPackaged && process.env.MOONDOG_UPDATE_CHECK !== "off"
    && (process.platform !== "linux" || process.env.APPIMAGE) ? electronUpdater.autoUpdater : null,
  squirrel,
  onChange: (state) => {
    window?.webContents.send("update", state);
    const phase = `${state.phase}${state.installing ? "+installing" : ""}`;
    if (phase !== updatePhase) { updatePhase = phase; buildMenu(); }
  },
  // macOS closes the windows to install the update, so a closing window closes instead of hiding.
  onRestart: () => { quitting = true; },
  beforeInstall: async () => {
    quitting = true;
    try {
      // The phone's room would start the server again while the app is being replaced.
      await phone.stop();
      await shutdownCore();
      if (servesWindow) await stopServerForUpdate(process.env);
    } catch (error) { quitting = false; phone.start(); throw error; }
  },
  // macOS installs through Squirrel after the app quits. Windows and Linux install once the core has
  // stopped, and quit.
  ...(isMac ? {} : {
    quitAndInstall: () => {
      installDownloadedUpdate({ updater: electronUpdater.autoUpdater, platform: process.platform, relaunch: (options) => app.relaunch(options ?? restartOptions({ argv: process.argv })), appImage: process.env.APPIMAGE });
      app.quit();
    },
  }),
});
function updateItem(t) {
  const { phase, installing } = updates.state();
  if (phase === "available") return { label: t("menuInstallUpdate"), click: () => updates.install() };
  if (phase !== "idle") return { label: t("menuRestartUpdate"), enabled: !installing, click: () => updates.install() };
  return { label: t("menuCheckUpdates"), click: () => void checkForUpdates() };
}
// Asked from the menu, a check answers: an update on its way shows in the window, anything else in a dialog.
async function checkForUpdates() {
  const t = windowStrings(locale);
  const result = await updates.check();
  if (result === "available") { window?.show(); return; }
  const message = result === "current" ? t("updateCurrent", { version: app.getVersion() }) : t("updateFailed");
  if (window?.isVisible()) await dialog.showMessageBox(window, { message }); else await dialog.showMessageBox({ message });
}

function buildMenu() {
  const t = windowStrings(locale);
  const dev = !app.isPackaged;
  const keys = accelerators(process.platform);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "Moondog", submenu: [
      { label: t("menuAbout"), role: "about" },
      ...(updates.enabled ? [updateItem(t)] : []),
      { type: "separator" },
      { label: t("menuSettings"), accelerator: keys.settings, click: command("settings") },
      { type: "separator" },
      ...(isMac ? [
        { label: t("menuHide"), role: "hide" },
        { label: t("menuHideOthers"), role: "hideOthers" },
        { label: t("menuShowAll"), role: "unhide" },
        { type: "separator" },
      ] : []),
      { label: t("menuQuit"), role: "quit" },
    ] },
    { label: t("menuEdit"), submenu: [
      { label: t("menuUndo"), role: "undo" },
      { label: t("menuRedo"), role: "redo" },
      { type: "separator" },
      { label: t("menuCut"), role: "cut" },
      { label: t("menuCopy"), role: "copy" },
      { label: t("menuPaste"), role: "paste" },
      { label: t("menuSelectAll"), role: "selectAll" },
    ] },
    { label: t("menuConversation"), submenu: [
      { label: t("menuNew"), accelerator: keys.new, click: command("new") },
      { id: "stop", label: t("menuStop"), accelerator: keys.stop, click: command("stop"), enabled: playback.streaming },
    ] },
    { label: t("menuPlayback"), submenu: [
      // Every menu accelerator is live, even while typing, so these keys type nothing (app/platform.mjs):
      // Space or Command with an arrow would play, pause and skip in the middle of a sentence.
      { id: "toggle-playback", label: t("menuPlayPause"), accelerator: keys.play, click: command("toggle-playback"), enabled: playback.controllable },
      { id: "next", label: t("menuNext"), accelerator: keys.next, click: command("next"), enabled: playback.controllable },
      { id: "previous", label: t("menuPrevious"), accelerator: keys.previous, click: command("previous"), enabled: playback.controllable },
      { type: "separator" },
      onAirItem(t, { accelerator: keys.onAir }),
    ] },
    { label: t("menuView"), submenu: [
      { label: t("menuSidebar"), accelerator: keys.sidebar, click: command("toggle-sidebar") },
      { label: t("menuLibrary"), accelerator: keys.library, click: command("toggle-library") },
      { label: t("menuTaste"), accelerator: keys.taste, click: command("toggle-taste") },
      { label: t("menuPlayer"), accelerator: keys.player, click: command("toggle-inspector") },
      { label: t("menuRecord"), accelerator: keys.record, click: command("toggle-record") },
      { type: "separator" },
      { label: t("menuZoomNone"), accelerator: keys.zoomNone, click: () => setZoom(1) },
      { label: t("menuZoomIn"), accelerator: keys.zoomIn, click: () => setZoom(zoomStep(zoom, 1)) },
      // The same key without Shift, which is the one most hands press.
      { label: t("menuZoomIn"), accelerator: "CmdOrCtrl+=", visible: false, acceleratorWorksWhenHidden: true, click: () => setZoom(zoomStep(zoom, 1)) },
      { label: t("menuZoomOut"), accelerator: keys.zoomOut, click: () => setZoom(zoomStep(zoom, -1)) },
      { type: "separator" },
      ...(dev ? [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }] : []),
      { label: t("menuFullScreen"), role: "togglefullscreen" },
    ] },
    { label: t("menuWindow"), ...(isMac ? { role: "windowMenu" } : {}), submenu: [
      { label: t("menuMinimize"), role: "minimize" },
      { label: t("menuZoom"), ...(isMac ? { role: "zoom" } : { click: () => window?.isMaximized() ? window.unmaximize() : window?.maximize() }) },
      { label: t("menuClose"), role: "close" },
      ...(isMac ? [{ type: "separator" }, { label: t("menuFront"), role: "front" }] : []),
    ] },
  ]));
  // The Dock icon's menu reaches the music while the window is closed.
  dockMenu = Menu.buildFromTemplate([
    { id: "toggle-playback", label: t("menuPlayPause"), click: command("toggle-playback"), enabled: playback.controllable },
    { id: "next", label: t("menuNext"), click: command("next"), enabled: playback.controllable },
    { id: "previous", label: t("menuPrevious"), click: command("previous"), enabled: playback.controllable },
    { type: "separator" },
    onAirItem(t),
  ]);
  app.dock?.setMenu(dockMenu);
}

// Whether the window's room runs in the server the terminal shares, instead of a process of its own.
const servesWindow = usesServer(process.env) && process.env.MOONDOG_APP_SIMULATED !== "1";
const appVersion = () => JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8")).version;
// Starting the server takes longer than the window, so it does not wait for Electron to be ready.
let serverClient;
if (servesWindow && primary && (lastShellPath() || !needsLoginShell(process.platform, app.isPackaged))) {
  locale = windowLocale(app.getPreferredSystemLanguages());
  serverClient = prepareServer({ version: appVersion(), environment: coreEnvironment(lastShellPath()) });
}
// The iPhone app's way in (phone.mjs), in the same server. Its host is read only once it is wanted.
const phone = createPhone({
  file: path.join(app.getPath("userData"), "iphone.json"),
  onChange: (state) => window?.webContents.send("phone", state),
  open: async ({ onConnected }) => {
    if (!isMac || !servesWindow) throw coded("phone_unavailable", "This Moondog runs without the server an iPhone connects to.");
    const { openPhoneHost } = await import("../mobile/host/phone-host.mjs");
    return openPhoneHost({ version: appVersion(), environment: coreEnvironment(await loginShellPath ?? lastShellPath()), onConnected });
  },
  renewKey: async () => (await import("../mobile/host/phone-host.mjs")).renewPairingKey(coreEnvironment(null)),
});
ipcMain.handle("phone", () => phone.state());
ipcMain.handle("set-phone", (_event, on) => phone.set(on === true));
ipcMain.handle("retry-phone", () => phone.retry());
ipcMain.handle("renew-phone", () => phone.renew());
/** Gives the page a port to its room and returns the room's end. The page gets it once it is there, and what the room sent before then waits. */
function connectPage(pageReady) {
  const { port1, port2 } = new MessageChannelMain();
  void pageReady.then(() => window?.webContents.postMessage("room", null, [port1]));
  return port2;
}
const reloadPage = () => new Promise((resolve) => { window.webContents.once("did-finish-load", resolve); window.webContents.reload(); });

// The core starts while the page loads, since each takes about as long.
async function openCore(pageReady) {
  const shellPath = await startingShellPath();
  // A quit in the moments the login shell takes needs no core.
  if (quitting || !window) return;
  if (servesWindow) {
    core = openServerCore({ version: appVersion(), environment: coreEnvironment(shellPath), client: serverClient,
      connectPage: ({ again }) => connectPage(again ? reloadPage() : pageReady) });
    watchCore(core, (error) => error?.message, (error) => {
      if (!runsWithoutServer(error)) return false;
      // Such as beside an older terminal, which keeps its own memory open. This app joins it as before the server.
      process.stderr.write(`${error.message}\n`);
      if (window) forkCore(shellPath, connectPage(pageReady.then(reloadPage)));
      return true;
    });
    return;
  }
  forkCore(shellPath, connectPage(pageReady));
}
function forkCore(shellPath, port) {
  let errors = "";
  const debugPort = Number(process.env.MOONDOG_APP_DEBUG_PORT);
  // Development can run the window on a simulated Spotify (core-sim.mjs, not packaged).
  const entry = process.env.MOONDOG_APP_SIMULATED === "1" && !app.isPackaged ? "core-sim.mjs" : "core-process.mjs";
  core = utilityProcess.fork(path.join(here, entry), [], {
    serviceName: "Moondog",
    stdio: "pipe",
    env: coreEnvironment(shellPath),
    // Automated checks can also reach the core process, one port above the window's.
    execArgv: debugPort ? [`--inspect=127.0.0.1:${debugPort + 1}`] : [],
  });
  core.stdout.on("data", (chunk) => process.stdout.write(chunk));
  core.stderr.on("data", (chunk) => {
    process.stderr.write(chunk);
    errors = `${errors}${chunk}`.slice(-4000);
  });
  watchCore(core, () => errors.trim());
  core.postMessage({ type: "port" }, [port]);
}
function watchCore(running, reason, replaced = () => false) {
  running.on("message", (message) => {
    if (message?.type === "library-export-files-result" && !quitting && window) {
      void dialog.showMessageBox(window, playlistExportResult(message, windowStrings(locale)));
    }
  });
  running.once("exit", (code, error) => {
    core = null;
    if (quitting || replaced(error)) return;
    if (code) dialog.showErrorBox("Moondog stopped", reason(error) || `The core process exited with code ${code}.`);
    app.quit();
  });
}

// The window opens where it was, if that place is still on a screen.
const boundsFile = () => path.join(app.getPath("userData"), "window.json");
// How large the page is drawn is kept with it.
let zoom = 1;
function savedBounds() {
  try {
    const bounds = JSON.parse(readFileSync(boundsFile(), "utf8"));
    zoom = zoomOf(bounds.zoom);
    const visible = screen.getAllDisplays().some(({ workArea: area }) =>
      bounds.x < area.x + area.width - 80 && bounds.x + bounds.width > area.x + 80 && bounds.y >= area.y - 10 && bounds.y < area.y + area.height - 80);
    return visible && [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger) ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : null;
  } catch { return null; }
}
let boundsTimer = null;
const saveBounds = () => {
  clearTimeout(boundsTimer);
  // A window shrunk to a floating record opens at its usual size next time.
  if (immersed) return;
  boundsTimer = setTimeout(() => {
    try { writeFileSync(boundsFile(), JSON.stringify({ ...window.getNormalBounds(), zoom })); } catch { /* The next launch uses the default size. */ }
  }, 400);
};

const smallest = () => smallestWindow(MIN_SIZE, zoom, window && screen.getDisplayMatching(window.getBounds()).workArea);
function setZoom(next) {
  if (!window || next === zoom) return;
  zoom = next;
  window.webContents.setZoomFactor(zoom);
  if (isMac) window.setWindowButtonPosition(lightsAt(zoom));
  if (!immersed) {
    const { width, height } = smallest(), [wide, high] = window.getSize();
    window.setMinimumSize(width, height);
    if (wide < width || high < height) window.setSize(Math.max(wide, width), Math.max(high, height));
  }
  saveBounds();
}

// The window's look and the Dock's icon, chosen in Settings and kept beside the window's place.
// The theme is what the page's prefers-color-scheme sees. The Dock shows the chosen icon while
// Moondog runs; macOS shows the app's own light icon everywhere else.
const appearanceFile = () => path.join(app.getPath("userData"), "appearance.json");
const DOCK_ICONS = ["light", "dark"];
// The theme is one of app/themes.mjs, with the listener's own two colours when they have made a theme.
// motion: whether the window moves with the music playing, which needs listening (see updateHearing).
const appearanceOf = (value) => ({ ...themeChoice(value), cover: coverLight(value?.cover), icon: DOCK_ICONS.includes(value?.icon) ? value.icon : "light",
  motion: value?.motion === true });
let appearance = appearanceOf(null);
const iconFile = (name) => path.join(app.isPackaged ? path.join(process.resourcesPath, "brand") : path.join(here, "..", "assets", "brand"),
  `moondog-app-icon${name === "dark" ? "-dark" : ""}.png`);
function applyAppearance({ starting = false } = {}) {
  // A theme is light or dark, and the system's controls and the page's own tokens follow that.
  nativeTheme.themeSource = themeLook(appearance).scheme;
  window?.setBackgroundColor(background());
  // A packaged app already carries the light icon; in development the Dock would show Electron's.
  if (!starting || appearance.icon === "dark" || !app.isPackaged) app.dock?.setIcon(iconFile(appearance.icon));
}

// Right-click offers what the text under the pointer allows, in the window's language.
function contextMenu(params) {
  const t = windowStrings(locale);
  const items = [
    ...(params.dictionarySuggestions ?? []).slice(0, 4).map((word) => ({ label: word, click: () => window.webContents.replaceMisspelling(word) })),
    ...(params.dictionarySuggestions?.length ? [{ type: "separator" }] : []),
    ...(params.isEditable ? [{ label: t("menuCut"), role: "cut", enabled: params.editFlags.canCut }] : []),
    ...(params.selectionText || params.isEditable ? [{ label: t("menuCopy"), role: "copy", enabled: params.editFlags.canCopy }] : []),
    ...(params.isEditable ? [{ label: t("menuPaste"), role: "paste", enabled: params.editFlags.canPaste }, { label: t("menuSelectAll"), role: "selectAll" }] : []),
  ];
  if (items.length) Menu.buildFromTemplate(items).popup({ window });
}

function createWindow() {
  const bounds = savedBounds();
  const least = smallestWindow(MIN_SIZE, zoom, bounds ? screen.getDisplayMatching(bounds).workArea : screen.getPrimaryDisplay().workArea);
  window = new BrowserWindow({
    ...(bounds ?? { width: 1240, height: 800 }),
    minWidth: least.width,
    minHeight: least.height,
    title: "Moondog",
    backgroundColor: background(),
    ...windowChrome(process.platform, zoom),
    icon: iconFile("light"),
    show: false,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      zoomFactor: zoom,
      spellcheck: true,
      // The agent starts previews from the core, without a click in the window.
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  // Links open in the listener's browser; the window itself never navigates away.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//u.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("context-menu", (_event, params) => contextMenu(params));
  window.on("resize", saveBounds);
  window.on("move", saveBounds);
  // Coming back to the window after playing with Spotify elsewhere shows where Spotify is now.
  window.on("focus", () => core?.postMessage({ type: "focus" }));
  // Automated checks open the window without taking focus from the listener.
  window.once("ready-to-show", () => (process.env.MOONDOG_APP_DEBUG_PORT ? window.showInactive() : window.show()));
  for (const change of ["show", "hide", "minimize", "restore", "closed"]) window.on(change, () => setImmediate(updateHearing));
  const pageReady = Promise.withResolvers();
  window.webContents.once("did-finish-load", () => {
    pageLoaded = true;
    window.webContents.setZoomFactor(zoom);
    pageReady.resolve();
    phone.start();
    if (waitingInvite) { window.webContents.send("invite", waitingInvite); waitingInvite = null; }
  });
  window.webContents.on("render-process-gone", (_event, { reason }) => {
    const next = pageGone({ reason, uptime: process.uptime(), quitting });
    if (!next) return;
    if (next === "restart") app.relaunch(restartOptions({ appImage: process.env.APPIMAGE, argv: process.argv }));
    else dialog.showErrorBox("Moondog", windowStrings(locale)("windowStopped"));
    app.quit();
  });
  // A Mac can return through the Dock. Other desktops quit, so no unreachable player stays alive.
  window.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    if (isMac) window.hide();
    else app.quit();
  });
  // Windows ends a session without before-quit, so it would stop the core with replies unsaved. Moondog
  // asks Windows to wait while it quits as usual, which takes the core at most a few seconds.
  window.on("query-session-end", (event) => {
    if (!core) return;
    event.preventDefault();
    app.quit();
  });
  // Restarting into an update closes the window before the core and the music helper stop, so
  // whatever reports to the window afterwards must find none rather than a destroyed one.
  window.on("closed", () => {
    window = null;
    clearInterval(immersed?.timer);
    immersed = null;
    clearInterval(dragging?.timer);
    dragging = null;
  });
  void window.loadFile(path.join(here, "dist", "index.html"));
  void openCore(pageReady.promise);
}

// Native menus for the page: a conversation's actions, and the model, device and service pickers.
// The page sends plain items { id, label, checked, enabled, type, submenu }; the chosen id comes back.
// A header names the group of items under it, such as a model maker over its models.
const menuTemplate = (items, choose) => items.map((item) => item.type === "separator" ? { type: "separator" } : item.type === "header" ? { ...(isMac ? { type: "header" } : { enabled: false }), label: String(item.label ?? "") } : {
  label: String(item.label ?? ""), enabled: item.enabled !== false,
  ...(item.checked !== undefined ? { type: "checkbox", checked: item.checked === true } : {}),
  ...(Array.isArray(item.submenu) ? { submenu: menuTemplate(item.submenu, choose) } : { click: () => choose(item.id) }),
});
// On macOS the menu can report closing before the chosen item's click runs, so a click answers at
// once and closing answers "nothing" only a moment later.
// A menu that belongs to a control can name the item to set at the point, so it opens over the control with its
// current choice there, as a native pop-up button opens (positioningItem, macOS).
ipcMain.handle("menu", (_event, { items, x, y, positioningItem }) => new Promise((resolve) => {
  const list = Array.isArray(items) ? items : [];
  const menu = Menu.buildFromTemplate(menuTemplate(list, (id) => resolve(id)));
  menu.popup({ window, ...(Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x * zoom), y: Math.round(y * zoom) } : {}),
    ...(Number.isInteger(positioningItem) && positioningItem >= 0 && positioningItem < list.length ? { positioningItem } : {}),
    callback: () => setTimeout(() => resolve(null), 150) });
}));
// A confirmation for something that cannot be undone, such as deleting a conversation.
ipcMain.handle("confirm", async (_event, { message, detail, confirm, cancel }) => {
  const { response } = await dialog.showMessageBox(window, { type: "warning", message: String(message ?? ""), detail: String(detail ?? ""),
    buttons: [String(confirm ?? "OK"), String(cancel ?? "Cancel")], defaultId: 1, cancelId: 1 });
  return response === 0;
});
// A plain question with one choice beside it, such as importing a playlist and whether it shapes the listener's taste.
ipcMain.handle("ask", async (_event, { message, detail, confirm, cancel, checkbox, checked } = {}) => {
  const { response, checkboxChecked } = await dialog.showMessageBox(window, { type: "none", message: String(message ?? ""), detail: String(detail ?? ""),
    buttons: [String(confirm ?? "OK"), String(cancel ?? "Cancel")], defaultId: 0, cancelId: 1,
    ...(checkbox ? { checkboxLabel: String(checkbox), checkboxChecked: checked === true } : {}) });
  return { confirmed: response === 0, checked: checkboxChecked === true };
});
ipcMain.handle("choose-file", async (_event, { title, filterName, playlists } = {}) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, { title: String(title ?? ""), properties: ["openFile"],
    filters: [{ name: String(filterName ?? "Listening history"), extensions: playlists === true ? ["m3u", "m3u8", "pls"] : ["zip", "json", "xml", "csv"] }] });
  return canceled ? null : filePaths[0] ?? null;
});
ipcMain.handle("choose-folder", async (_event, { title } = {}) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, { title: String(title ?? ""), message: String(title ?? ""), properties: ["openDirectory"] });
  return canceled ? null : filePaths[0] ?? null;
});
ipcMain.handle("export-playlist-files", async (_event, playlistId) => {
  const t = windowStrings(locale);
  try { await choosePlaylistExport({ dialog, window, core, playlistId, t }); }
  catch (error) {
    if (window && !quitting) await dialog.showMessageBox(window, playlistExportResult({ error: String(error?.message ?? error) }, t));
  }
});
ipcMain.handle("save-picture", (_event, picture) => savePicture({ dialog, window, picture,
  // An app told to quit under the open dialog gets an answer nobody gave.
  write: async (...file) => { if (!quitting) await writeFile(...file); } }));
ipcMain.handle("version", () => app.getVersion());
ipcMain.handle("appearance", () => appearance);
// The page asks once, before it draws, so the window never shows another theme first.
ipcMain.on("appearance-now", (event) => { event.returnValue = appearance; });
ipcMain.handle("set-appearance", (_event, choice) => {
  appearance = appearanceOf({ ...appearance, ...choice });
  applyAppearance();
  updateHearing();
  try { writeFileSync(appearanceFile(), JSON.stringify(appearance)); } catch { /* The choice holds until Moondog quits. */ }
  return appearance;
});
ipcMain.handle("update", () => updates.state());
ipcMain.on("install-update", () => updates.install());
ipcMain.handle("update-channel", () => ({ enabled: updates.enabled, beta: updates.beta() }));
ipcMain.handle("set-update-channel", (_event, beta) => {
  const next = updates.setBeta(beta === true);
  try { writeFileSync(updateChannelFile(), JSON.stringify({ beta: next })); } catch { /* The choice holds until Moondog quits. */ }
  return { enabled: updates.enabled, beta: next };
});
// Settings' own check answers in the sheet: "available", "current" or "failed".
ipcMain.handle("check-update", () => updates.check());

// Apple Music's whole songs come from a helper MusicKit knows as Moondog (native/music.swift): it sits
// beside the app's own executable when packaged, and in its own bundle for development. It starts the
// first time the window asks and goes when the app quits. One JSON object per line each way.
const MUSIC_COMMANDS = new Set(["check", "authorize", "play", "pause", "resume", "next", "previous", "seek", "stop", "library"]);
let musicHelper = null;
let musicSequence = 0;
const musicWaiting = new Map();
const musicHelperFile = () => (app.isPackaged ? path.join(path.dirname(app.getPath("exe")), "moondog-music")
  : path.join(here, "native", "build", "apps.noindex", "Moondog Music.app", "Contents", "MacOS", "moondog-music"));
function startMusicHelper() {
  if (musicHelper || process.env.MOONDOG_SYSTEM_MUSIC === "off" || !isMac || !existsSync(musicHelperFile())) return musicHelper;
  const helper = spawn(musicHelperFile(), [], { stdio: ["pipe", "pipe", "ignore"] });
  musicHelper = helper;
  let buffer = "";
  helper.stdout.setEncoding("utf8");
  helper.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.type === "answer" && musicWaiting.has(message.id)) { musicWaiting.get(message.id)(message); musicWaiting.delete(message.id); }
      else if (message.type === "state") window?.webContents.send("apple-music", message);
      else if (message.type === "sound") { if (hearing) window?.webContents.send("sound", message); }
      // The helper shares the app's identifier, so a quit meant for Moondog can reach it; the app quits.
      else if (message.type === "quit") app.quit();
    }
  });
  // A helper that fails to start or stops answers everything waiting, and the window hears it went.
  let gone = false;
  const lost = () => {
    if (gone) return;
    gone = true;
    if (musicHelper === helper) { musicHelper = null; hearing = false; }
    for (const resolve of musicWaiting.values()) resolve({ error: "helperExited", canPlay: false });
    musicWaiting.clear();
    window?.webContents.send("apple-music", { type: "exited" });
  };
  helper.once("exit", lost);
  helper.once("error", lost);
  helper.stdin.on("error", () => {});
  return helper;
}
ipcMain.handle("apple-music", (_event, command) => new Promise((resolve) => {
  if (!MUSIC_COMMANDS.has(command?.type)) return resolve({ error: "unknownCommand" });
  if (quitting) return resolve({ error: "unavailable", canPlay: false });
  const helper = startMusicHelper();
  if (!helper) return resolve({ error: "unavailable", canPlay: false });
  // Only what each command needs crosses over: catalog ids are digits, a position is a number.
  const message = { type: command.type, id: ++musicSequence };
  if (command.type === "play") {
    // A queue with any id that isn't a catalog id goes back whole, so the window plays previews instead.
    const ids = Array.isArray(command.ids) ? command.ids.map(String) : [];
    if (!ids.length || ids.length > 100 || !ids.every((id) => /^\d{1,20}$/u.test(id))) return resolve({ error: "invalidIds" });
    message.ids = ids;
    message.start = Number.isInteger(command.start) ? command.start : 0;
    if (typeof command.token === "string" && command.token.length <= 80) message.token = command.token;
  }
  if (command.type === "seek") message.ms = Number.isFinite(command.ms) ? Math.max(0, command.ms) : 0;
  musicWaiting.set(message.id, resolve);
  helper.stdin.write(`${JSON.stringify(message)}\n`);
  // Asking the listener waits for their answer, and a large library takes a while to read; anything else answers
  // quickly or not at all.
  setTimeout(() => { if (musicWaiting.delete(message.id)) resolve({ error: "timeout", canPlay: false }); }, command.type === "authorize" ? 300_000 : command.type === "library" ? 180_000 : 20_000);
}));

// With Settings › Appearance › Move with the music on, the helper hears the players (native/listen.swift)
// while the window shows, and the window gets a few numbers about thirty times a second. Process taps
// came in macOS 14.2; macOS asks the listener once, the first time. A hidden window hears nothing.
const [macMajor = 0, macMinor = 0] = isMac ? process.getSystemVersion().split(".").map(Number) : [];
const canHearMusic = () => isMac && (macMajor > 14 || (macMajor === 14 && macMinor >= 2)) && existsSync(musicHelperFile());
let hearing = false;
function updateHearing() {
  const shown = Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized());
  const want = appearance.motion && shown && !quitting && canHearMusic();
  if (want === hearing) return;
  const helper = want ? startMusicHelper() : musicHelper;
  hearing = Boolean(want && helper);
  if (!helper) return;
  const id = ++musicSequence;
  // A failure stays quiet: the window keeps still, as it does with the setting off.
  musicWaiting.set(id, (answer) => { if (answer?.error) console.warn(`Moondog could not hear the music: ${answer.error}`); });
  helper.stdin.write(`${JSON.stringify({ type: "listen", id, on: want })}\n`);
  if (!want) window?.webContents.send("sound", { type: "sound", quiet: true });
}
ipcMain.handle("hears-music", () => canHearMusic());

// The page reports the language the core speaks, which a saved choice can set.
ipcMain.on("language", (_event, value) => {
  if (typeof value !== "string" || value === locale) return;
  locale = windowLocale([value]);
  buildMenu();
});
// A reply in progress shows in the Dock while the window is away, and keeps the hidden window
// drawing at full speed until it ends. An idle hidden window is throttled, so its timers rest
// while the music plays for hours; previews still play, because a window making sound is never throttled.
ipcMain.on("busy", (_event, busy) => {
  window?.setProgressBar(busy === true ? 2 : -1, { mode: "indeterminate" });
  window?.webContents.setBackgroundThrottling(busy !== true);
});
// The record alone: the page fills the window with it, and the window may shrink to a small square
// and float above the others. The traffic lights and the page's two corner buttons show only while
// the pointer is over the window. The main process watches the pointer, because the page sees no
// pointer over the drag region that fills it. The mini player is the same record, entered with the
// window shrunk to a small square at its top right corner and kept above the others.
const MIN_SIZE = { width: 760, height: 520 };
const RECORD_MIN = 140;
const MINI_SIZE = 200;
let immersed = null;
// Growing or shrinking the window as a native animation lays the whole page out again at every step,
// and it stutters. The window instead fades out, takes its new size at once, and fades back in
// after the page has drawn at that size. The fade is the system's, so the page's work never shows.
let fading = 0;
const fadeWindow = (from, to, ms) => new Promise((resolve) => {
  const start = Date.now();
  const step = () => {
    if (!window) return resolve();
    const t = Math.min(1, (Date.now() - start) / ms);
    window.setOpacity(from + (to - from) * (to > from ? 1 - (1 - t) ** 3 : t * t));
    if (t < 1) setTimeout(step, 8); else resolve();
  };
  step();
});
async function resizeFaded(bounds) {
  const turn = ++fading;
  if (!isMac && process.platform !== "win32") { window.setBounds(bounds); return; }
  await fadeWindow(window.getOpacity(), 0, 110);
  if (turn !== fading || !window) return;
  window.setBounds(bounds);
  // The page changes views once the window is out of sight (MINI_FADE in renderer.mjs), then needs a
  // few frames to lay out and draw at the new size.
  await new Promise((resolve) => setTimeout(resolve, 90));
  if (turn !== fading || !window) return;
  await fadeWindow(0, 1, 200);
}
ipcMain.on("immersive", (_event, on, mini) => {
  if (!window) return;
  if (on === true && !immersed) {
    immersed = { bounds: window.getBounds(), timer: null, inside: null, mini: false };
    const side = Math.round(RECORD_MIN * zoom), size = Math.round(MINI_SIZE * zoom);
    window.setMinimumSize(side, side);
    // A full-screen window has no corner to shrink to, so there the mini player is the record alone.
    if (mini === true && !window.isFullScreen()) {
      const { x, y, width } = immersed.bounds;
      immersed.mini = true;
      void resizeFaded({ x: x + width - size, y, width: size, height: size });
    }
    if (mini === true) window.setAlwaysOnTop(true, "floating");
    const watch = () => {
      // While the page moves the window, the pointer is over it by definition. Showing or hiding the
      // traffic lights makes macOS fit the window back on the screen, which would fight the drag.
      if (dragging) return;
      const point = screen.getCursorScreenPoint();
      const box = window.getBounds();
      const inside = window.isVisible() && point.x >= box.x && point.x < box.x + box.width && point.y >= box.y && point.y < box.y + box.height;
      if (inside === immersed.inside) return;
      immersed.inside = inside;
      if (isMac) window.setWindowButtonVisibility(inside);
      window.webContents.send("hover", inside);
    };
    immersed.timer = setInterval(watch, 120);
    watch();
  } else if (on !== true && immersed) {
    clearInterval(immersed.timer);
    const { bounds } = immersed;
    immersed = null;
    window.setAlwaysOnTop(false);
    if (isMac) window.setWindowButtonVisibility(true);
    const least = smallest();
    window.setMinimumSize(least.width, least.height);
    // A window shrunk while it held only the record goes back to the size it had.
    const now = window.getBounds();
    if (now.width < least.width || now.height < least.height) void resizeFaded(bounds);
  }
});
// In the record alone the page moves the window itself, so a click can return to the conversation:
// while the button is held the window follows the pointer, and the end says how far it went. The mini
// player stays whole on the screen the pointer is on, so it can be pushed into a corner and rest there.
// macOS may also keep a window off part of a screen, as Stage Manager does with its strip, and it moves
// the window back about 100 ms after it was placed there. Pushed again on every small move, the window
// would flicker between the two places, so where the system put it back becomes that screen's edge.
let dragging = null;
const systemEdges = new Map();
const placeWithin = (x, y, at) => {
  const display = screen.getDisplayNearestPoint(at);
  const [width, height] = window.getSize();
  const area = immersed?.mini ? display.workArea : { x: -Infinity, y: -Infinity, width: Infinity, height: Infinity };
  const edges = systemEdges.get(display.id) ?? {};
  const left = Math.max(area.x, edges.left ?? -Infinity), top = Math.max(area.y, edges.top ?? -Infinity);
  const right = Math.min(area.x + area.width - width, edges.right ?? Infinity);
  const bottom = Math.min(area.y + area.height - height, edges.bottom ?? Infinity);
  return { x: Math.round(Math.min(Math.max(x, left), right)), y: Math.round(Math.min(Math.max(y, top), bottom)), display };
};
// Called before each move: a window that is not where it was last put was moved back by the system.
const learnSystemEdge = (last) => {
  const [x, y] = window.getPosition();
  if (!last || (x === last.x && y === last.y)) return;
  const edges = systemEdges.get(last.display.id) ?? {};
  if (x > last.x) edges.left = x; else if (x < last.x) edges.right = x;
  if (y > last.y) edges.top = y; else if (y < last.y) edges.bottom = y;
  systemEdges.set(last.display.id, edges);
};
ipcMain.handle("drag-window", (_event, phase) => {
  if (!window) return 0;
  if (phase === "start") {
    clearInterval(dragging?.timer);
    const from = screen.getCursorScreenPoint();
    const [x, y] = window.getPosition();
    dragging = { from, x, y, moved: 0, last: null, timer: setInterval(() => {
      const at = screen.getCursorScreenPoint();
      const dx = at.x - from.x, dy = at.y - from.y;
      dragging.moved = Math.max(dragging.moved, Math.hypot(dx, dy));
      if (dragging.moved < 4) return;
      learnSystemEdge(dragging.last);
      const to = placeWithin(x + dx, y + dy, at);
      const [nowX, nowY] = window.getPosition();
      if (to.x === nowX && to.y === nowY) { dragging.last = to; return; }
      dragging.last = to;
      window.setPosition(to.x, to.y);
    }, 8) };
    return 0;
  }
  const moved = dragging?.moved ?? 0;
  clearInterval(dragging?.timer);
  dragging = null;
  return moved;
});
ipcMain.handle("pin", (_event, on) => {
  if (!window || !immersed) return false;
  window.setAlwaysOnTop(on === true, "floating");
  return window.isAlwaysOnTop();
});
ipcMain.on("playback", (_event, next) => {
  const controllable = next?.controllable === true;
  const streaming = next?.streaming === true;
  const onAir = { available: next?.onAir?.available === true, on: next?.onAir?.on === true };
  if (controllable === playback.controllable && streaming === playback.streaming &&
    onAir.available === playback.onAir.available && onAir.on === playback.onAir.on) return;
  Object.assign(playback, { controllable, streaming, onAir });
  for (const menu of [Menu.getApplicationMenu(), dockMenu]) {
    for (const id of ["toggle-playback", "next", "previous"]) { const item = menu?.getMenuItemById(id); if (item) item.enabled = controllable; }
    const item = menu?.getMenuItemById("on-air");
    if (item) Object.assign(item, { enabled: onAir.available || onAir.on, checked: onAir.on });
  }
  const menu = Menu.getApplicationMenu();
  const stop = menu?.getMenuItemById("stop");
  if (stop) stop.enabled = streaming;
});
nativeTheme.on("updated", () => window?.setBackgroundColor(background()));
// Quitting first asks the core to stop its replies and close its conversations, so each one is
// saved as it ended; a core that takes too long is stopped.
let stopping = false;
app.on("before-quit", (event) => {
  quitting = true;
  if (!core) { void shutdownCore(); return; }
  event.preventDefault();
  if (stopping) return;
  stopping = true;
  void shutdownCore().then(() => app.quit(), (error) => {
    stopping = false;
    quitting = false;
    dialog.showErrorBox("Moondog could not quit", error.message);
  });
});
app.on("second-instance", (_event, argv) => {
  if (!window || quitting) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  openInvite(inviteLink(argv ?? []));
});
app.on("activate", () => window?.show());
app.whenReady().then(() => {
  if (!primary) return;
  protocol.handle("moondog-media", mediaResponse);
  // Only an installed Moondog answers moondog:// links; a development run would point them at Electron.
  if (app.isPackaged) app.setAsDefaultProtocolClient("moondog");
  locale = windowLocale(app.getPreferredSystemLanguages());
  try { appearance = appearanceOf(JSON.parse(readFileSync(appearanceFile(), "utf8"))); } catch { /* The system's look and the light icon. */ }
  applyAppearance({ starting: true });
  buildMenu();
  createWindow();
  updates.start();
});
