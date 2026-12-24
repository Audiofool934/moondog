import { listAppleLibraryImportHistory } from "./apple-library-source-status.mjs";

// Read only the listening receipts that can land on this page after the XML snapshots are merged.
export async function readImportSourceHistory({ listeningHistoryStore, subjectId, importsRoot, offset = 0, limit = 12 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new RangeError("Invalid import history page.");
  }
  let collections = [];
  let collectionState;
  try {
    collections = await listAppleLibraryImportHistory({ subjectId, importsRoot });
  } catch (error) {
    if (error.code === "apple_library_multiple_subjects") collectionState = "multiple_subjects";
    else if (error.code === "apple_library_history_unavailable") collectionState = "unavailable";
    else throw error;
  }
  const start = Math.max(0, offset - collections.length);
  const listening = listeningHistoryStore?.importSourceHistory({ subjectId, offset: start, limit: offset - start + limit })
    ?? { total: 0, items: [] };
  const total = listening.total + collections.length;
  // Unknown save dates follow dated saves. Only those undated snapshots are sorted by observation.
  const rows = [...listening.items, ...collections].sort((a, b) =>
    (b.importedAt ?? "").localeCompare(a.importedAt ?? "") ||
    (!a.importedAt && !b.importedAt ? (b.observedAt ?? "").localeCompare(a.observedAt ?? "") : 0));
  const items = rows.slice(offset - start, offset - start + limit);
  return { offset, total, items, nextOffset: offset + items.length < total ? offset + items.length : null,
    ...(collectionState ? { collectionState } : {}) };
}
