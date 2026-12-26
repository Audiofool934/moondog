import { readAppleMusicLibrary } from "./parse-plist.mjs";
import {
  normalizeAppleMusicLibrary,
  summarizeAppleMusicLibrary,
} from "./normalize.mjs";

export {
  AppleMusicImportError,
  parseAppleMusicLibraryBuffer,
} from "./parse-plist.mjs";
export { normalizeAppleMusicLibrary } from "./normalize.mjs";
export { writeAppleMusicImportBatch } from "./import-batch.mjs";
export {
  listAppleMusicImportBatches,
  readAppleMusicImportBatch,
} from "./read-batch.mjs";
export {
  computeAppleProjectionInputDigest,
  promoteAppleMusicImportBatches,
} from "./projection-records.mjs";
export {
  defaultAppleMusicProjectionPath,
  defaultAppleMusicProjectionPathFor,
  openAppleMusicSqliteProjection,
  rebuildAppleMusicSqliteProjection,
} from "./sqlite-projection.mjs";
export { isUuid } from "./stable-ids.mjs";

export async function inspectAppleMusicLibraryFile(inputPath, options = {}) {
  const parsed = await readAppleMusicLibrary(inputPath, options);
  return summarizeAppleMusicLibrary(parsed);
}

export async function buildAppleMusicLibraryImport(
  inputPath,
  { subjectId, limits } = {},
) {
  const parsed = await readAppleMusicLibrary(inputPath, { limits });
  return normalizeAppleMusicLibrary(parsed, { subjectId });
}
