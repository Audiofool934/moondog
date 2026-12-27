// Downloads a pinned file: what arrives is checked against the size and sha256 Moondog expects before it is put in
// place, and a download that was cut off goes on from where it stopped.
import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";

export const setupError = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
export const setupCancelled = () => setupError("setup_cancelled", "The download was cancelled.");

const sizeOf = (file) => {
  try { return statSync(file).size; } catch { return null; }
};

export async function sha256File(file, signal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    if (signal?.aborted) throw setupCancelled();
    hash.update(chunk);
  }
  return hash.digest("hex");
}

/**
 * Downloads url into partial, resuming with an HTTP Range request, checks its size and sha256, and renames it to
 * target. A file that fails the check is deleted; one cut off by a dropped connection or a cancel stays, so the
 * next try resumes it. size and sha256 may be left out for a file checked another way.
 */
export async function downloadVerified({ url, name, size, sha256, partial, target, onBytes, signal, fetchImpl = globalThis.fetch }) {
  await mkdir(path.dirname(partial), { recursive: true, mode: 0o700 });
  let offset = sizeOf(partial) ?? 0;
  if (size !== undefined && offset > size) {
    await rm(partial, { force: true });
    offset = 0;
  }
  let hash = createHash("sha256");
  if (offset > 0) {
    for await (const chunk of createReadStream(partial, { end: offset - 1 })) {
      if (signal.aborted) throw setupCancelled();
      hash.update(chunk);
    }
  }
  const host = new URL(url).host;
  let response;
  try {
    response = await fetchImpl(url, { headers: offset > 0 ? { Range: `bytes=${offset}-` } : {}, redirect: "follow", signal });
  } catch {
    if (signal.aborted) throw setupCancelled();
    throw setupError("setup_offline", `Moondog could not reach ${host}. Check the connection, then try again.`);
  }
  const finished = offset > 0 && response.status === 416 && size !== undefined && offset === size;
  if (offset > 0 && response.status === 416 && !finished) {
    // A partial file the server no longer accepts cannot be continued.
    await rm(partial, { force: true });
    throw setupError("setup_download_failed", `The download from ${host} could not continue. Try again.`);
  }
  if (offset > 0 && !finished && response.status !== 206) {
    // The server sent the whole file again, or nothing usable: start over.
    offset = 0;
    hash = createHash("sha256");
  }
  if (!finished && !response.ok) {
    await response.body?.cancel().catch(() => {});
    throw setupError("setup_download_failed", `The download from ${host} failed (HTTP ${response.status}). Try again later.`);
  }
  let received = offset;
  const length = Number(response.headers.get("content-length"));
  const total = size ?? (Number.isFinite(length) && length > 0 ? offset + length : 0);
  onBytes?.(received, total);
  if (finished) await response.body?.cancel().catch(() => {});
  else {
    const handle = await open(partial, offset > 0 ? "a" : "w", 0o600);
    try {
      for await (const chunk of response.body) {
        if (signal.aborted) throw setupCancelled();
        await handle.write(chunk);
        hash.update(chunk);
        received += chunk.length;
        if (size !== undefined && received > size) break;
        onBytes?.(received, total);
      }
    } catch (error) {
      if (signal.aborted || error?.code === "setup_cancelled") throw setupCancelled();
      throw setupError("setup_download_failed", `The download from ${host} stopped. Try again to continue it.`);
    } finally {
      await handle.close();
    }
  }
  if (size !== undefined && received < size) {
    throw setupError("setup_download_failed", `The download from ${host} stopped. Try again to continue it.`);
  }
  if ((size !== undefined && received !== size) || (sha256 && hash.digest("hex") !== sha256)) {
    await rm(partial, { force: true });
    throw setupError("setup_verification_failed", `${name} did not match the file Moondog expects, so it was deleted. Try again.`, { file: name });
  }
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await rename(partial, target);
  return target;
}
