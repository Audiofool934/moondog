import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { appIconSvg, iconShape } from "../../src/surfaces/brand/app-icon.mjs";

const file = (name) => readFile(new URL(`../../assets/brand/${name}`, import.meta.url), "utf8");

test("the app icon files are what the code draws, the same every time", async () => {
  assert.equal(await file("moondog-app-icon.svg"), `${appIconSvg()}\n`);
  assert.equal(await file("moondog-app-icon-dark.svg"), `${appIconSvg({ dark: true })}\n`);
});

test("the icon has no broken numbers, and its masks keep apart on one page", () => {
  for (const options of [{}, { dark: true }, { bleed: true }, { bleed: true, dark: true }]) {
    const svg = appIconSvg({ ...options, id: "one" });
    assert.doesNotMatch(svg, /NaN|undefined|Infinity/u);
    for (const [, id] of svg.matchAll(/ id="([^"]+)"/gu)) assert.ok(id.startsWith("one-"), id);
  }
});

test("only the desktop tile is rounded; iOS rounds its own", () => {
  assert.ok(appIconSvg().includes(iconShape()));
  const phone = appIconSvg({ bleed: true });
  assert.ok(!phone.includes(iconShape()));
  assert.match(phone, /<rect width="1024" height="1024" fill="#f5f3ec"\/>/u);
});
