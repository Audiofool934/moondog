// Builds the window's page into dist/: the renderer bundle, its styles, and index.html.
// The room itself is not bundled; it runs from the source tree in the room process.
import { copyFile, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const outdir = path.join(here, "dist");

await rm(outdir, { recursive: true, force: true });
await mkdir(path.join(outdir, "static"), { recursive: true });
await copyFile(path.join(here, "renderer", "index.html"), path.join(outdir, "index.html"));
await copyFile(path.join(here, "..", "assets", "brand", "moondog-logo-small.svg"), path.join(outdir, "static", "moondog-logo-small.svg"));
// The Apple Music helper for `npm start`, built again only when its source changed.
if (process.platform === "darwin") {
  const { buildMusicHelper } = await import("./native/build.mjs");
  const built = path.join(here, "native", "build", "apps.noindex", "Moondog Music.app", "Contents", "MacOS", "moondog-music");
  const sources = await Promise.all(["music.swift", "catalog-playlist.swift", "build.mjs"].map(name => stat(path.join(here, "native", name))));
  const existing = await stat(built).catch(() => null);
  const stale = !existing || sources.some(source => source.mtimeMs > existing.mtimeMs);
  if (stale) await buildMusicHelper();
}
await esbuild.build({
  entryPoints: { renderer: path.join(here, "renderer", "renderer.mjs") },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "chrome130",
  loader: { ".webp": "file" },
  assetNames: "static/[name]",
  outdir,
  sourcemap: true,
  logLevel: "warning",
});
