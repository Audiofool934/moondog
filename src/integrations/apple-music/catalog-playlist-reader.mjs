// Reads public Apple Music playlist metadata through a marked, one-shot Mac helper.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { signalWithin } from "../../core/host.mjs";

const execute = promisify(execFile);
const packageRoot = fileURLToPath(new URL("../../../", import.meta.url));
const maxOutput = 4 * 1024 * 1024;
// The standalone npm package ships without the desktop packaging and signing tools.
const releaseRequirement = [
  '=anchor apple generic', 'identifier "ai.audiofool.moondog"',
  "certificate 1[field.1.2.840.113635.100.6.2.6] exists",
  "certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
  'certificate leaf[subject.OU] = "DAK5S3455A"',
].join(" and ");

async function runFile(file, args, { signal, ...options }) {
  signal.throwIfAborted();
  const running = execute(file, args, options);
  const stop = () => running.child.kill("SIGKILL");
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await running;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

function bundles(root, applications) {
  const parent = path.dirname(root);
  if (path.basename(root) === "Resources" && path.basename(parent) === "Contents" &&
      path.extname(path.dirname(parent)) === ".app") return [{ contents: parent, external: false }];
  return [
    { contents: path.join(root, "app", "native", "build", "apps.noindex", "Moondog Music.app", "Contents"), external: false },
    ...applications.map(directory => ({ contents: path.join(directory, "Moondog.app", "Contents"), external: true })),
  ];
}

const label = (value) => typeof value === "string" && value.length <= 1024
  ? value.replace(/\s+/gu, " ").trim() : "";

function playlist(stdout, id, storefront) {
  const data = JSON.parse(stdout);
  if (data?.id !== id || data.storefront !== storefront || typeof data.complete !== "boolean" ||
      !Array.isArray(data.tracks) || data.tracks.length > 2000) return null;
  const { total, complete } = data;
  if (total !== null && (!Number.isSafeInteger(total) || total < data.tracks.length)) return null;
  if (complete && total !== data.tracks.length) return null;
  const tracks = [];
  for (const row of data.tracks) {
    const title = label(row?.title), artist = label(row?.artist);
    if (typeof row?.id !== "string" || !/^[1-9]\d{0,19}$/u.test(row.id) ||
        !title || !artist || /[\u0000-\u001f\u007f-\u009f]/u.test(title + artist)) return null;
    tracks.push({ id: row.id, title, artist });
  }
  return { id, storefront, tracks, complete, total };
}

export function createCatalogPlaylistReader({
  platform = process.platform, environment = process.env, root = packageRoot,
  applications = [path.join(homedir(), "Applications"), "/Applications"], run = runFile, timeoutMs = 25_000,
} = {}) {
  return async function readCatalogPlaylist(input, { signal } = {}) {
    signal?.throwIfAborted();
    const { id, storefront } = input ?? {};
    if (platform !== "darwin" || environment.MOONDOG_SYSTEM_MUSIC === "off" ||
        typeof id !== "string" || !/^pl\.[A-Za-z0-9.-]{6,80}$/u.test(id) ||
        typeof storefront !== "string" || !/^[a-z]{2}$/u.test(storefront)) return null;
    const deadline = signalWithin(timeoutMs);
    const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const options = { signal: bounded, encoding: "utf8", killSignal: "SIGKILL" };
    for (const { contents, external } of bundles(root, applications)) {
      signal?.throwIfAborted();
      if (deadline.aborted) return null;
      const file = path.join(contents, "MacOS", "moondog-music");
      try {
        await access(file, constants.X_OK);
        // Check the actual plist type, including binary plists. Older helpers enter
        // the interactive player even when given a command-line argument.
        const { stdout } = await run("/usr/bin/plutil", ["-extract", "MoondogPublicPlaylistReader", "raw",
          "-expect", "bool", "-o", "-", "--", path.join(contents, "Info.plist")], { ...options, maxBuffer: 1024, timeout: 2_000 });
        if (stdout.trim() !== "true") continue;
        if (external) {
          // The bundle seals the capability marker. The executable must also match Moondog's release signature.
          await run("/usr/bin/codesign", ["--verify", "--strict", "--test-requirement", releaseRequirement,
            path.dirname(contents), file], { ...options, maxBuffer: 4096, timeout: 8_000 });
        }
      } catch {
        signal?.throwIfAborted();
        continue;
      }
      try {
        const { stdout } = await run(file, ["--catalog-playlist", storefront, id], { ...options, maxBuffer: maxOutput });
        signal?.throwIfAborted();
        if (deadline.aborted) return null;
        return playlist(stdout, id, storefront);
      } catch {
        signal?.throwIfAborted();
        return null;
      }
    }
    signal?.throwIfAborted();
    return null;
  };
}

export const readCatalogPlaylist = createCatalogPlaylistReader();
