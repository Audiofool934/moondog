#!/usr/bin/env node

// Writes what the iPhone app's engraved record (Moondog/EngravedRecord.swift) is drawn from, out of the desktop's own
// drawing (app/renderer/engraving.mjs), so the two are one record:
// - record-plate.png, the dog, where the grooves stop, and the earcup, one to a colour channel.
// - record-arm.png, the tonearm and the margin it keeps, in the same way.
// - record-figure.json, the places and sizes the shader and the falling neck need.
// Headless Chrome draws them, as it draws the logo's files; set MOONDOG_CAPTURE_BROWSER to use another Chrome.
//
//   npm run record

import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const out = path.join(root, "mobile", "Moondog");
// The largest record on an iPhone is about this many pixels across.
const SIDE = 1536;

const PAGE = `<!doctype html><pre id="out"></pre><script type="module">
import { recordParts } from "/app/renderer/engraving.mjs";
const { plate, arm, figure } = recordParts(${SIDE});
const png = async (canvas) => { const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer()); let text = ""; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };
document.getElementById("out").textContent = JSON.stringify({ plate: await png(plate), arm: await png(arm), figure });
</script>`;

const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  if (pathname === "/") return void response.writeHead(200, { "Content-Type": "text/html" }).end(PAGE);
  const file = path.join(root, pathname);
  if (!/^\/(app\/renderer|src)\/[\w./-]+\.mjs$/u.test(pathname) || !file.startsWith(root)) return void response.writeHead(404).end();
  response.writeHead(200, { "Content-Type": "text/javascript" });
  createReadStream(file).on("error", () => response.destroy()).pipe(response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

async function browser() {
  const own = process.env.MOONDOG_CAPTURE_BROWSER;
  for (const candidate of own ? [own] : ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium"]) {
    if (await access(candidate).then(() => true, () => false)) return candidate;
  }
  throw new Error("A Chrome or Chromium executable is required. Set MOONDOG_CAPTURE_BROWSER to its path.");
}
const profile = await mkdtemp(path.join(tmpdir(), "moondog-record-"));
try {
  const { stdout } = await promisify(execFile)(await browser(), ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), `--user-data-dir=${profile}`, "--virtual-time-budget=20000", "--dump-dom",
    `http://127.0.0.1:${server.address().port}/`], { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  const text = /<pre id="out">([\s\S]*?)<\/pre>/u.exec(stdout)?.[1];
  if (!text) throw new Error("Chrome did not draw the record.");
  const { plate, arm, figure } = JSON.parse(text);
  const round = (value) => (typeof value === "number" ? Math.round(value * 1e5) / 1e5 : Array.isArray(value) ? value.map(round)
    : Object.fromEntries(Object.entries(value).map(([key, each]) => [key, round(each)])));
  await writeFile(path.join(out, "record-plate.png"), Buffer.from(plate, "base64"));
  await writeFile(path.join(out, "record-arm.png"), Buffer.from(arm, "base64"));
  await writeFile(path.join(out, "record-figure.json"), `${JSON.stringify(round(figure))}\n`);
} finally {
  server.close();
  server.closeAllConnections();
  await rm(profile, { recursive: true, force: true });
}
process.stdout.write("Wrote record-plate.png, record-arm.png and record-figure.json in mobile/Moondog.\n");
