import { lstat, readFile } from "node:fs/promises";

// Keep the receipt beside the UUID directory so older Music importers see the same four files.
export const appleImportSaveTimePath = (batchDirectory) => `${batchDirectory}.saved-at`;

export async function readAppleImportSaveTime(batchDirectory) {
  try {
    const file = appleImportSaveTimePath(batchDirectory);
    const metadata = await lstat(file);
    if (!metadata.isFile() || metadata.size > 32 || (process.platform !== "win32" && (metadata.mode & 0o077) !== 0)) return null;
    const time = (await readFile(file, "utf8")).trim();
    return Number.isFinite(Date.parse(time)) && new Date(time).toISOString() === time ? time : null;
  } catch {
    // A canonical snapshot remains usable when its optional local save time is unavailable.
    return null;
  }
}
