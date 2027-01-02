import path from "node:path";
import { ELECTRON_DATA_SIGN_IGNORE } from "./release-tools.mjs";

// Install production dependencies on the same OS and architecture that will run them.
// Cross-compiling Electron alone would carry the build machine's optional native modules.
export function desktopTarget(platform = process.platform, arch = process.arch) {
  if (platform === "darwin" && arch === "arm64") return { platform, arch, targets: ["dmg", "zip"], unpacked: "mac-arm64", feed: "latest-mac.yml" };
  if (platform === "win32" && arch === "x64") return { platform, arch, targets: ["nsis"], unpacked: "win-unpacked", feed: "latest.yml" };
  if (platform === "linux" && arch === "x64") return { platform, arch, targets: ["AppImage"], unpacked: "linux-unpacked", feed: "latest-linux.yml" };
  throw new Error(`No desktop build for ${platform}/${arch}. Build on macOS arm64, Windows x64, or Linux x64.`);
}

// macOS asks before an app reads these places, and shows this as the reason.
const MUSIC_FOLDER_USAGE = "Moondog reads the music folders you add. Your files stay as they are.";
const musicFolderUsage = Object.fromEntries(["DownloadsFolder", "DocumentsFolder", "DesktopFolder", "RemovableVolumes", "NetworkVolumes"]
  .map((place) => [`NS${place}UsageDescription`, MUSIC_FOLDER_USAGE]));

// What app/main.mjs loads of mobile/host; the rest is for Terminal and Simulator.
const PHONE_HOST_FILES = ["phone-host.mjs", "address.mjs", "phone-port.mjs", "qr.mjs", "server.mjs"];

// identity is electron-builder's form of the Developer ID (builderSigningIdentity), or null to leave the app unsigned.
export function desktopConfig({ root, version, buildNumber, output, target, sign = false, identity = null, musicUsage, listenUsage, music = false }) {
  const icon = path.join(root, "assets/brand/moondog-app-icon.png");
  return {
    appId: "ai.audiofool.moondog",
    productName: "Moondog",
    extraMetadata: { version },
    buildVersion: buildNumber,
    directories: { output, buildResources: "build-resources" },
    files: ["package.json", "main.mjs", "preload.cjs", "core-process.mjs", "server-core.mjs", "window-room.mjs", "preview-player.mjs", "keep-recordings.mjs", "strings.mjs", "themes.mjs", "updates.mjs", "shutdown.mjs", "phone.mjs",
      "platform.mjs", "lifecycle.mjs", "dist/**/*", "!dist/**/*.map"],
    // GitHub prereleases use the same per-platform feed names as stable releases.
    publish: [{ provider: "github", owner: "Audiofool934", repo: "moondog", channel: "latest" }],
    // Invite links for Moondog's own model: moondog://invite/<code>.
    protocols: [{ name: "Moondog", schemes: ["moondog"] }],
    asar: false,
    forceCodeSigning: sign,
    extraResources: [
      { from: "build/room", to: ".", filter: ["**/*"] },
      // Types, sources and source maps are most of what npm installs, and nothing the app runs reads them.
      { from: "build/room/node_modules", to: "node_modules", filter: ["**/*", "!**/*.map", "!**/*.{ts,mts,cts}", "!**/CHANGELOG.md"] },
      // The Mac side of the iPhone app, beside Moondog's own package as in the checkout.
      ...(target.platform === "darwin" ? [{ from: path.join(root, "mobile/host"), to: "mobile/host", filter: PHONE_HOST_FILES }] : []),
      { from: "build/release-provenance.json", to: "release-provenance.json" },
      { from: path.join(root, "assets/brand"), to: "brand", filter: ["moondog-app-icon.png", "moondog-app-icon-dark.png"] },
    ],
    extraFiles: target.platform === "darwin" && music ? [{ from: "native/build/moondog-music", to: "MacOS/moondog-music" }] : [],
    mac: {
      category: "public.app-category.music",
      icon,
      hardenedRuntime: true,
      gatekeeperAssess: false,
      type: "distribution",
      entitlements: "build-resources/entitlements.mac.plist",
      entitlementsInherit: "build-resources/entitlements.mac.plist",
      extendInfo: { ...(music ? { MoondogPublicPlaylistReader: true } : {}), NSAppleMusicUsageDescription: musicUsage,
        ...(listenUsage ? { NSAudioCaptureUsageDescription: listenUsage } : {}),
        NSAppleEventsUsageDescription: "Moondog reads what you play in Music, and the playlist it comes from.", ...musicFolderUsage },
      identity,
      // pack.mjs notarizes the app and the DMG itself, so an interrupted submission can resume.
      notarize: false,
      signIgnore: [ELECTRON_DATA_SIGN_IGNORE],
    },
    dmg: { title: "Moondog ${version}" },
    win: { icon, artifactName: "Moondog-${version}-win-${arch}.${ext}" },
    nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false },
    linux: {
      icon,
      executableName: "moondog",
      category: "AudioVideo",
      artifactName: "Moondog-${version}-linux-${arch}.${ext}",
      desktop: { entry: { Comment: "A personal listening room", Categories: "AudioVideo;Audio;", MimeType: "x-scheme-handler/moondog;" } },
    },
  };
}
