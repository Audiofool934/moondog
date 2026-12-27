// The page's own process can end by a crash or for want of memory, and the window then answers nothing.
// Moondog restarts, so the core saves its conversations and the new page gets its own port. A page lost in
// the first minute would only be lost again, so Moondog says so and quits instead.
export function pageGone({ reason, uptime, quitting }) {
  if (quitting || reason === "clean-exit") return null;
  return uptime < 60 ? "quit" : "restart";
}

// How Moondog starts again after that. An AppImage starts from its own file. The invite link that may have
// started this Moondog was opened then, so it is not opened a second time.
export function restartOptions({ appImage, argv }) {
  return appImage ? { execPath: appImage, args: [] } : { args: argv.slice(1).filter((value) => !value.toLowerCase().startsWith("moondog://")) };
}

// The graphics process, which draws the record, can end by itself or for want of memory, and Chromium starts another.
// Why it ended is kept for a problem report, the last few times, since the listener may restart before making one.
export function graphicsEnded(before, { reason, exitCode }, { at, uptime }) {
  return [...(Array.isArray(before) ? before : []), { at, reason: String(reason), exitCode: Number(exitCode) || 0, uptime: Math.round(uptime) }].slice(-10);
}
export function graphicsReport(ended, now) {
  return ended.map(({ at, reason, exitCode, uptime }) =>
    `Graphics process ended: ${reason}, exit code ${exitCode}, ${Math.max(0, Math.round((now - at) / 60_000))} min ago, ${Math.round(uptime / 60)} min after Moondog opened`).join("\n");
}

// Windows and Linux install a downloaded update after beforeInstall has stopped the core, and the
// app then quits. Linux leaves the relaunch to Electron, which starts the new build only after this
// process exits: the AppImage updater would start it at once, and the new one would find this
// Moondog still holding the single-instance lock and close.
export function installDownloadedUpdate({ updater, platform, relaunch, appImage }) {
  let file = appImage;
  const renamed = (next) => { file = next; };
  updater.once("appimage-filename-updated", renamed);
  const restart = updater.autoRunAppAfterInstall !== false;
  // Silent: the listener already asked, and the installer has no choices to offer.
  const installed = updater.install(true, platform === "win32" && restart);
  updater.removeListener("appimage-filename-updated", renamed);
  if (!restart) return;
  if (platform === "linux") relaunch({ execPath: file, args: [] });
  // A failed install leaves the installed app as it is. Its core has stopped, so open it again.
  else if (!installed) relaunch();
}
