// Hands the page the message port that connects it to the core process, the menu's commands,
// and a way to tell the menu which language the core speaks.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

ipcRenderer.once("room", (event) => window.postMessage("moondog-room", "*", event.ports));
// An invite link that opened the app. One that arrives before the page listens waits for it.
let inviteListener = null;
const waitingInvites = [];
ipcRenderer.on("invite", (_event, code) => (inviteListener ? inviteListener(String(code)) : waitingInvites.push(String(code))));
contextBridge.exposeInMainWorld("moondogApp", {
  platform: process.platform,
  pathForFile: (file) => webUtils.getPathForFile(file),
  onCommand: (callback) => ipcRenderer.on("command", (_event, name) => callback(String(name))),
  onInvite: (callback) => { inviteListener = callback; for (const code of waitingInvites.splice(0)) callback(code); },
  setLanguage: (locale) => ipcRenderer.send("language", String(locale)),
  setBusy: (busy) => ipcRenderer.send("busy", busy === true),
  // The record alone in the window: whether it shows, whether it floats above other windows, and
  // whether the pointer is over the window, which the page cannot see over its drag region.
  // The mini player enters it with the window shrunk to a small square, kept above the others.
  setImmersive: (on, mini) => ipcRenderer.send("immersive", on === true, mini === true),
  setPinned: (on) => ipcRenderer.invoke("pin", on === true),
  // Moves the window while the record alone is held: "start", then "end", which answers how far it went.
  dragWindow: (phase) => ipcRenderer.invoke("drag-window", phase === "start" ? "start" : "end"),
  onHover: (callback) => ipcRenderer.on("hover", (_event, inside) => callback(inside === true)),
  setPlayback: (playback) => ipcRenderer.send("playback", { controllable: playback?.controllable === true, streaming: playback?.streaming === true,
    onAir: { available: playback?.onAir?.available === true, on: playback?.onAir?.on === true } }),
  showMenu: (items, at) => ipcRenderer.invoke("menu", { items, ...(at ?? {}) }),
  confirm: (options) => ipcRenderer.invoke("confirm", options),
  ask: (options) => ipcRenderer.invoke("ask", options),
  chooseFolder: (options) => ipcRenderer.invoke("choose-folder", options),
  chooseFile: (options) => ipcRenderer.invoke("choose-file", options),
  exportPlaylistFiles: (playlistId) => ipcRenderer.invoke("export-playlist-files", playlistId),
  // A PNG drawn in the window, saved where the listener chooses. Answers whether it was saved.
  savePicture: ({ name, bytes }) => ipcRenderer.invoke("save-picture", { name: String(name ?? ""), bytes }),
  // Why the graphics process ended, the last few times, as lines for a problem report.
  graphicsReport: () => ipcRenderer.invoke("graphics-report"),
  version: () => ipcRenderer.invoke("version"),
  // The window's light, dark or the system's, and the Dock's icon: { theme, icon }.
  appearance: () => ipcRenderer.invoke("appearance"),
  setAppearance: (choice) => ipcRenderer.invoke("set-appearance", { ...(choice?.theme ? { theme: choice.theme } : {}), ...(choice?.icon ? { icon: choice.icon } : {}), ...(choice?.cover ? { cover: choice.cover } : {}), ...(choice?.custom ? { custom: { ground: choice.custom.ground, ink: choice.custom.ink } } : {}), ...(typeof choice?.motion === "boolean" ? { motion: choice.motion } : {}) }),
  // The theme as the window opens, read at once so the first frame already wears it.
  appearanceNow: (() => { try { return ipcRenderer.sendSync("appearance-now"); } catch { return null; } })(),
  // A newer Moondog on its way or ready, and a way to restart into it.
  updateState: () => ipcRenderer.invoke("update"),
  onUpdate: (callback) => ipcRenderer.on("update", (_event, state) => callback(state)),
  installUpdate: () => ipcRenderer.send("install-update"),
  updateChannel: () => ipcRenderer.invoke("update-channel"),
  setUpdateChannel: (beta) => ipcRenderer.invoke("set-update-channel", beta === true),
  checkUpdate: () => ipcRenderer.invoke("check-update"),
  // The Moondog iPhone app: whether this Mac takes it, its pairing code, and whether it is connected (phone.mjs).
  phone: () => ipcRenderer.invoke("phone"),
  setPhone: (on) => ipcRenderer.invoke("set-phone", on === true),
  retryPhone: () => ipcRenderer.invoke("retry-phone"),
  renewPhone: () => ipcRenderer.invoke("renew-phone"),
  onPhone: (callback) => ipcRenderer.on("phone", (_event, state) => callback(state)),
  // Whole Apple Music songs through the app's MusicKit helper, where this Mac allows them.
  appleMusic: (command) => ipcRenderer.invoke("apple-music", command),
  onAppleMusic: (callback) => ipcRenderer.on("apple-music", (_event, message) => callback(message)),
  // The sound of the music playing, as numbers (native/listen.swift), while Appearance's motion is on.
  hearsMusic: () => ipcRenderer.invoke("hears-music"),
  onSound: (callback) => ipcRenderer.on("sound", (_event, message) => callback(message)),
});
