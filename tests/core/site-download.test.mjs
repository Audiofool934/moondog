import assert from "node:assert/strict";
import test from "node:test";
import { desktopDownloads, stableDownloads, terminalBeta } from "../../site/download.mjs";

const asset = (name, version) => ({ name, size: 1000, state: "uploaded", browser_download_url: `https://example.invalid/${version}/${name}` });
const release = (version, changes = {}) => ({ tag_name: `v${version}`, draft: false, prerelease: version.includes("-"),
  assets: [asset(`Moondog-${version}-arm64.dmg`, version)], ...changes });

const files = (version) => ({ assets: [asset(`Moondog-${version}-arm64.dmg`, version), asset(`Moondog-${version}-win-x64.exe`, version)] });

test("the download is the newest complete release by version, and a beta is marked", () => {
  const releases = [release("0.3.0-beta.9"), release("0.4.0", { draft: true }), release("0.2.0"), release("0.3.0-beta.11", { assets: [] }),
    release("0.3.0-beta.12", { assets: [{ name: "Moondog-0.3.0-beta.12-arm64.dmg", state: "starter" }] }), release("0.3.0-beta.10"), release("0.2.1")];
  assert.deepEqual(desktopDownloads(releases).mac, { url: "https://example.invalid/0.3.0-beta.10/Moondog-0.3.0-beta.10-arm64.dmg",
    name: "Moondog-0.3.0-beta.10-arm64.dmg", size: 1000, version: "0.3.0-beta.10", beta: true });
  assert.deepEqual(stableDownloads(releases).mac, { url: "https://example.invalid/0.2.1/Moondog-0.2.1-arm64.dmg",
    name: "Moondog-0.2.1-arm64.dmg", size: 1000, version: "0.2.1" });
  // GitHub's own mark is not needed to know a beta by its version.
  assert.equal(desktopDownloads([release("0.5.0-beta.1", { prerelease: false })]).mac.beta, true);
});

test("a stable release as new as the beta takes the button back, with no second link", () => {
  for (const stable of ["0.4.0", "0.4.1"]) {
    const releases = [release("0.4.0-beta.13", files("0.4.0-beta.13")), release(stable, files(stable)), release("0.3.3", files("0.3.3"))];
    const { mac, windows } = desktopDownloads(releases);
    assert.deepEqual([mac.version, mac.beta, windows.version, windows.beta], [stable, undefined, stable, undefined]);
    assert.deepEqual(stableDownloads(releases), { mac: null, windows: null, linux: null });
  }
});

test("each platform is chosen by its own files", () => {
  const releases = [
    release("0.4.0-beta.2", { assets: [asset("Moondog-0.4.0-beta.2-linux-x86_64.AppImage", "0.4.0-beta.2")] }),
    release("0.3.0", files("0.3.0")),
    release("0.2.1", { assets: [asset("Moondog-0.2.1-win-x64.exe", "0.2.1")] }),
  ];
  const { mac, windows, linux } = desktopDownloads(releases);
  assert.deepEqual([mac.version, windows.version, linux.version], ["0.3.0", "0.3.0", "0.4.0-beta.2"]);
  // Linux has had no stable release, so there is none to link beside its beta.
  assert.equal(stableDownloads(releases).linux, null);
  assert.deepEqual(desktopDownloads([]), { mac: null, windows: null, linux: null });
});

test("the terminal's line names npm's beta only while it is newer than latest", () => {
  assert.equal(terminalBeta({ latest: "0.3.3", beta: "0.4.0-beta.13" }), true);
  assert.equal(terminalBeta({ beta: "0.4.0-beta.13" }), true);
  assert.equal(terminalBeta({ latest: "0.4.0", beta: "0.4.0-beta.13" }), false);
  assert.equal(terminalBeta({ latest: "0.3.3" }), false);
  assert.equal(terminalBeta({}), false);
});
