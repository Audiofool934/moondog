import assert from "node:assert/strict";
import test from "node:test";
import { desktopDownloads, testBuilds } from "../../site/download.mjs";

const asset = (name, version) => ({ name, size: 1000, state: "uploaded", browser_download_url: `https://example.invalid/${version}/${name}` });
const release = (version, changes = {}) => ({ tag_name: `v${version}`, draft: false, prerelease: version.includes("-"),
  assets: [asset(`Moondog-${version}-arm64.dmg`, version)], ...changes });

test("the default download selects the newest complete stable release by version", () => {
  const { mac } = desktopDownloads([
    release("0.3.0-beta.1"), release("0.4.0", { draft: true }), release("0.2.0"),
    release("0.2.2", { assets: [] }), release("0.2.1"), release("0.5.0-beta.1", { prerelease: false }),
  ]);
  assert.deepEqual(mac, { url: "https://example.invalid/0.2.1/Moondog-0.2.1-arm64.dmg", name: "Moondog-0.2.1-arm64.dmg", size: 1000, version: "0.2.1" });
});

test("no complete stable release leaves the release-list fallback", () => {
  assert.equal(desktopDownloads([release("0.3.0-beta.1"), release("0.2.1", { draft: true }),
    release("0.2.0", { assets: [{ name: "Moondog-0.2.0-arm64.dmg", state: "starter" }] })]).mac, null);
});

test("Windows and Linux each link the newest stable release that has their own file", () => {
  const downloads = desktopDownloads([
    release("0.3.0", { assets: [asset("Moondog-0.3.0-arm64.dmg", "0.3.0"), asset("Moondog-0.3.0-win-x64.exe", "0.3.0")] }),
    release("0.2.1", { assets: [asset("Moondog-0.2.1-win-x64.exe", "0.2.1"), asset("Moondog-0.2.1-linux-x86_64.AppImage", "0.2.1")] }),
    release("0.4.0-beta.1", { assets: [asset("Moondog-0.4.0-beta.1-linux-x86_64.AppImage", "0.4.0-beta.1")] }),
  ]);
  assert.equal(downloads.mac.version, "0.3.0");
  assert.equal(downloads.windows.version, "0.3.0");
  assert.equal(downloads.linux.version, "0.2.1");
  assert.equal(desktopDownloads([release("0.2.0")]).linux, null);
});

test("Windows and Linux offer their newest beta until they have a stable release; the Mac never does", () => {
  const downloads = desktopDownloads([
    release("0.3.0-beta.16", { assets: [asset("Moondog-0.3.0-beta.16-arm64.dmg", "0.3.0-beta.16"), asset("Moondog-0.3.0-beta.16-win-x64.exe", "0.3.0-beta.16")] }),
    release("0.3.0-beta.15", { assets: [asset("Moondog-0.3.0-beta.15-win-x64.exe", "0.3.0-beta.15")] }),
    release("0.2.2"),
  ]);
  assert.equal(downloads.mac.version, "0.2.2");
  assert.equal(downloads.mac.beta, undefined);
  assert.deepEqual(downloads.windows, { url: "https://example.invalid/0.3.0-beta.16/Moondog-0.3.0-beta.16-win-x64.exe", name: "Moondog-0.3.0-beta.16-win-x64.exe", size: 1000, version: "0.3.0-beta.16", beta: true });
  assert.equal(downloads.linux, null);
  assert.equal(desktopDownloads([release("0.3.0-beta.16")]).mac, null);
  const stable = desktopDownloads([
    release("0.4.0-beta.1", { assets: [asset("Moondog-0.4.0-beta.1-win-x64.exe", "0.4.0-beta.1")] }),
    release("0.3.0", { assets: [asset("Moondog-0.3.0-win-x64.exe", "0.3.0")] }),
  ]);
  assert.deepEqual(stable.windows, { url: "https://example.invalid/0.3.0/Moondog-0.3.0-win-x64.exe", name: "Moondog-0.3.0-win-x64.exe", size: 1000, version: "0.3.0" });
});

test("the Mac and Windows link their newest beta only while it is newer than their stable release", () => {
  const files = (version) => ({ assets: [asset(`Moondog-${version}-arm64.dmg`, version), asset(`Moondog-${version}-win-x64.exe`, version)] });
  const builds = testBuilds([release("0.4.0-beta.9", files("0.4.0-beta.9")), release("0.4.0-beta.13", files("0.4.0-beta.13")), release("0.3.3", files("0.3.3"))]);
  assert.equal(builds.mac.name, "Moondog-0.4.0-beta.13-arm64.dmg");
  assert.equal(builds.windows.version, "0.4.0-beta.13");
  assert.deepEqual(testBuilds([release("0.4.0", files("0.4.0")), release("0.4.0-beta.13", files("0.4.0-beta.13"))]), { mac: null, windows: null });
  // Without a stable release, Windows already offers the beta as its download, and the Mac links the release list.
  assert.deepEqual(testBuilds([release("0.4.0-beta.13", files("0.4.0-beta.13"))]), { mac: null, windows: null });
});
