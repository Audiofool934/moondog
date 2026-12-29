import { compareReleaseVersions, releaseVersion } from "../src/core/application-update.mjs";

// electron-builder names an x64 AppImage x86_64, as AppImage tools expect.
const assetNames = {
  mac: (version) => `Moondog-${version}-arm64.dmg`,
  windows: (version) => `Moondog-${version}-win-x64.exe`,
  linux: (version) => `Moondog-${version}-linux-x86_64.AppImage`,
};

// The newest complete release with this platform's uploaded file. A beta counts unless stable releases alone do.
function newestDownload(releases, assetName, { stableOnly = false } = {}) {
  const candidates = releases.flatMap(release => {
    const version = release.tag_name?.replace(/^v/u, "");
    if (release.draft || !releaseVersion(version)) return [];
    const beta = release.prerelease || version.includes("-");
    if (beta && stableOnly) return [];
    const asset = release.assets?.find(item => item.name === assetName(version) && item.state === "uploaded");
    return asset ? [{ url: asset.browser_download_url, name: asset.name, size: asset.size, version, ...(beta ? { beta: true } : {}) }] : [];
  });
  return candidates.sort((a, b) => compareReleaseVersions(b.version, a.version))[0] ?? null;
}

/**
 * Each platform's download: its newest version, marked when that is a beta. Each platform's file can arrive
 * separately, so each is chosen on its own, and a stable release newer than the beta takes its place.
 */
export function desktopDownloads(releases) {
  return Object.fromEntries(Object.entries(assetNames).map(([platform, assetName]) => [platform, newestDownload(releases, assetName)]));
}

/** The newest stable release of each platform whose download is a beta, for a listener who would rather have that. */
export function stableDownloads(releases) {
  return Object.fromEntries(Object.entries(desktopDownloads(releases)).map(([platform, download]) =>
    [platform, download?.beta ? newestDownload(releases, assetNames[platform], { stableOnly: true }) : null]));
}

/** Whether npm's beta is newer than its latest, so the terminal's install line names it. */
export function terminalBeta({ latest, beta } = {}) {
  return Boolean(releaseVersion(beta) && beta.includes("-") && (!releaseVersion(latest) || compareReleaseVersions(beta, latest) > 0));
}
