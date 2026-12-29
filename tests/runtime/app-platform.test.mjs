import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { accelerators, keyLabel, lightsAt, needsLoginShell, smallestWindow, windowChrome, zoomOf, zoomStep } from "../../app/platform.mjs";

test("Windows and Linux keep native controls and do not launch a POSIX login shell", () => {
  for (const platform of ["win32", "linux"]) {
    const chrome = windowChrome(platform);
    assert.equal(chrome.titleBarStyle, undefined);
    assert.equal(chrome.trafficLightPosition, undefined);
    assert.equal(chrome.autoHideMenuBar, true);
    assert.equal(needsLoginShell(platform, true), false);
  }
  assert.equal(windowChrome("darwin").titleBarStyle, "hiddenInset");
  assert.equal(needsLoginShell("darwin", true), true);
  assert.equal(needsLoginShell("darwin", false), false);
});

test("the page zooms in steps, and the window keeps room for it", () => {
  assert.deepEqual([zoomStep(1, 1), zoomStep(1, -1), zoomStep(1.5, 1), zoomStep(0.9, -1)], [1.1, 0.9, 1.5, 0.9]);
  // A saved zoom that is none of the steps, or that an older window never wrote, is the page's own size.
  assert.deepEqual([zoomOf(1.25), zoomOf(7), zoomOf(undefined)], [1.25, 1, 1]);
  const least = { width: 760, height: 520 };
  assert.deepEqual(smallestWindow(least, 1.5), { width: 1140, height: 780 });
  assert.deepEqual(smallestWindow(least, 0.9), least);
  assert.deepEqual(smallestWindow(least, 1.5, { width: 1024, height: 700 }), { width: 1024, height: 700 });
  assert.deepEqual(lightsAt(1), { x: 18, y: 15 });
  assert.deepEqual(windowChrome("darwin", 1.5).trafficLightPosition, { x: 27, y: 26 });
  assert.deepEqual(["darwin", "win32"].map((platform) => ["zoomIn", "zoomOut", "zoomNone"].map((name) => keyLabel(accelerators(platform)[name], platform))),
    [["⌘+", "⌘−", "⌘0"], ["Ctrl++", "Ctrl+−", "Ctrl+0"]]);
});

test("Settings lists every key the menu has", async () => {
  const source = await readFile(new URL("../../app/renderer/settings.mjs", import.meta.url), "utf8");
  const list = source.match(/const SHORTCUTS = ([\s\S]*?\]\]);/u)[1];
  for (const name of Object.keys(accelerators("darwin"))) assert(list.includes(`shortcuts.${name},`), `Settings leaves out ${name}`);
});

test("menu keys type nothing and avoid AltGr and GNOME's workspace keys", () => {
  for (const platform of ["win32", "linux"]) {
    for (const [name, keys] of Object.entries(accelerators(platform))) {
      assert(!keys.includes("Cmd") || keys.startsWith("CmdOrCtrl+"), `${platform} ${name}`);
      // Control with Alt is AltGr on many Windows keyboards.
      assert(!(/(?:Ctrl|CmdOrCtrl)\+/u.test(keys) && keys.includes("Alt")), `${platform} ${name}: ${keys}`);
      assert(/(?:Ctrl|CmdOrCtrl|Alt)\+/u.test(keys), `${platform} ${name} needs a modifier that types nothing`);
    }
  }
  const mac = accelerators("darwin");
  assert.deepEqual([mac.play, mac.next, mac.previous], ["Ctrl+Cmd+P", "Ctrl+Cmd+Right", "Ctrl+Cmd+Left"]);
  assert.equal(keyLabel(mac.sidebar, "darwin"), "⌥⌘S");
  assert.equal(keyLabel(mac.next, "darwin"), "⌃⌘→");
  assert.equal(keyLabel(accelerators("linux").next, "linux"), "Alt+Shift+→");
  assert.equal(keyLabel(accelerators("win32").sidebar, "win32"), "Ctrl+Shift+S");
});

test("desktop labels and conversation selection follow the host's modifier", async () => {
  const previous = globalThis.window;
  try {
    for (const platform of ["darwin", "win32", "linux"]) {
      globalThis.window = { moondogApp: { platform } };
      const renderer = await import(`../../app/renderer/platform.mjs?${platform}`);
      assert.equal(renderer.primaryModifier({ metaKey: true, ctrlKey: false }), platform === "darwin");
      assert.equal(renderer.primaryModifier({ metaKey: false, ctrlKey: true }), platform !== "darwin");
      assert.equal(renderer.shortcuts.new, platform === "darwin" ? "⌘N" : "Ctrl+N");
      assert.equal(renderer.shortcuts.play, keyLabel(accelerators(platform).play, platform), "Labels read the menu's own keys");
    }
    globalThis.window = { moondogApp: {} };
    const scene = await import("../../app/renderer/platform.mjs?scene");
    assert.equal(scene.platform, "darwin", "The project page keeps its existing Mac scene");
    assert.equal(scene.shortcuts.play, "⌃⌘P");
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});
