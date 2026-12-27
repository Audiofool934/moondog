/**
 * Ends a transaction that failed. SQLite has already done so after some errors, such as a full disk, and a
 * second rollback would then hide what went wrong.
 */
export function rollBack(database) {
  try { database.exec("ROLLBACK"); } catch { /* It was rolled back already. */ }
}

const FULL = 13, READ_ONLY = 8, CANNOT_OPEN = 14, IO_ERROR = 10;
/** What a listener can do about files that can't be read or written, or null for any other error. */
export function storageProblem(error) {
  const sqlite = Number.isInteger(error?.errcode) ? error.errcode & 0xff : null;
  if (error?.code === "ENOSPC" || error?.code === "EDQUOT" || sqlite === FULL) return "The disk is full. Free some space, then open Moondog again.";
  if ((error?.path && ["EROFS", "EACCES", "EPERM"].includes(error.code)) || sqlite === READ_ONLY) return `Moondog can't write to its files${error.path ? ` at ${error.path}` : ""}. Check that its folder belongs to you and is not read-only.`;
  if (sqlite === IO_ERROR || sqlite === CANNOT_OPEN) return `Moondog can't use its files (${error.message}). Check that the disk is not full and that its folder can be written.`;
  return null;
}
