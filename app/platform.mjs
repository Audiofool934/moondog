// Native chrome and keys stay with the host; the listening room is shared.
// Only the native folder picker hands a destination to the core. The page supplies a playlist id.
export async function choosePlaylistExport({ dialog, window, core, playlistId, t }) {
  if (!window || !core || typeof playlistId !== "string" || !playlistId) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: t("exportFilesFolder"), properties: ["openDirectory"],
  });
  if (!canceled && filePaths[0]) core.postMessage({ type: "library-export-files", playlistId, directory: filePaths[0], savedName: t("saved") });
}

export function playlistExportResult(result, t) {
  if (result.error) return { type: "warning", message: t("exportFilesFailed"), detail: result.error };
  // As in the terminal, a count of nothing missing is left out.
  const missing = [result.missingAudio && t("exportFilesMissingAudio", result), result.unlinkedSongs && t("exportFilesUnlinked", result)].filter(Boolean);
  return { type: "info", message: t("exportFilesDone"),
    detail: [result.directory, t("exportFilesCounts", result), ...(missing.length ? [missing.join("\n")] : [])].join("\n\n") };
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MOST_PICTURE_BYTES = 64 * 1024 * 1024;
// Only the native dialog names the file; the page supplies a PNG and a name to suggest.
export async function savePicture({ dialog, window, write, picture }) {
  const bytes = Buffer.from(picture?.bytes ?? []);
  if (!window || bytes.length > MOST_PICTURE_BYTES || PNG.some((byte, at) => bytes[at] !== byte)) return false;
  // Characters no file system takes, and a leading dot that would hide the file, are left out of the suggestion.
  const name = String(picture.name ?? "").replace(/[\s\p{Cc}/\\:*?"<>|]+/gu, " ").replace(/^[\s.]+/u, "").trim().slice(0, 80).trim() || "Moondog";
  const { canceled, filePath } = await dialog.showSaveDialog(window, { defaultPath: `${name}.png`, filters: [{ name: "PNG", extensions: ["png"] }] });
  if (canceled || !filePath) return false;
  await write(filePath, bytes);
  return true;
}

export function windowChrome(platform) {
  return platform === "darwin"
    ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 15 } }
    : { autoHideMenuBar: true };
}

// The menu's keys, which the window's labels read too. Every menu key is live while the listener
// types, so none may type a character or edit text. Windows and Linux use Control with Shift for the
// window and Alt with Shift for playback: Control with Alt is AltGr on many Windows keyboards, and
// GNOME moves windows between workspaces with Control, Alt, Shift and an arrow.
export function accelerators(platform) {
  const mac = platform === "darwin";
  return {
    new: "CmdOrCtrl+N", settings: "CmdOrCtrl+,", stop: "CmdOrCtrl+.",
    sidebar: mac ? "CmdOrCtrl+Alt+S" : "Ctrl+Shift+S",
    library: mac ? "CmdOrCtrl+Alt+L" : "Ctrl+Shift+L",
    taste: mac ? "CmdOrCtrl+Alt+T" : "Ctrl+Shift+T",
    player: mac ? "CmdOrCtrl+Alt+P" : "Ctrl+Shift+P",
    record: mac ? "CmdOrCtrl+Alt+R" : "Ctrl+Shift+R",
    play: mac ? "Ctrl+Cmd+P" : "Alt+Shift+P",
    next: mac ? "Ctrl+Cmd+Right" : "Alt+Shift+Right",
    previous: mac ? "Ctrl+Cmd+Left" : "Alt+Shift+Left",
    onAir: mac ? "Ctrl+Cmd+O" : "Alt+Shift+O",
  };
}

// How a key reads in the window: macOS's symbols in its own order, and the others spelled out.
export function keyLabel(accelerator, platform) {
  const parts = accelerator.split("+");
  const key = { Right: "→", Left: "←" }[parts.at(-1)] ?? parts.at(-1);
  const has = (...names) => parts.slice(0, -1).some((part) => names.includes(part));
  if (platform === "darwin") return `${has("Ctrl") ? "⌃" : ""}${has("Alt") ? "⌥" : ""}${has("Shift") ? "⇧" : ""}${has("Cmd", "CmdOrCtrl") ? "⌘" : ""}${key}`;
  return [...(has("Ctrl", "CmdOrCtrl") ? ["Ctrl"] : []), ...(has("Alt") ? ["Alt"] : []), ...(has("Shift") ? ["Shift"] : []), key].join("+");
}

// macOS applications launched from Finder need their login shell's PATH. Windows and Linux
// inherit the desktop session's environment, including its own executable search rules.
export function needsLoginShell(platform, packaged) {
  return platform === "darwin" && packaged;
}
