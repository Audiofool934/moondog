// Only the Library picker supplies a location. A handwritten @ name remains an ordinary mention.
export function libraryDraftLocation(value) {
  const ref = value?.ref, label = value?.label;
  if (typeof ref !== "string" || !ref || ref.length > 2048 || typeof label !== "string" || !label.trim() ||
    label.length > 1024 || /[\u0000-\u001f\u007f]/u.test(ref + label)) return null;
  return { ref, label };
}

export function hasLibraryDraftHeader(text, location) {
  const header = `@${location.label}`;
  return typeof text === "string" && (text === header || text.startsWith(`${header}\n`));
}

export function libraryDraftText(text, location) {
  return !text || hasLibraryDraftHeader(text, location) ? text : `@${location.label}\n${text}`;
}

// An ordered selection travels with the same draft, queue entry and transcript as a single sleeve.
// JSON keeps separators in titles and artist credits intact. Never send a partial selection.
export function albumSelectionRef(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== "string" || !id.startsWith("album:") || /[\u0000-\u001f\u007f]/u.test(id))
      || new Set(ids).size !== ids.length) return null;
  const ref = `albums:${JSON.stringify(ids)}`;
  return ref.length <= 2048 ? ref : null;
}

export function selectedAlbums(ref) {
  if (typeof ref !== "string" || !ref.startsWith("albums:") || ref.length > 2048) return null;
  try {
    const ids = JSON.parse(ref.slice(7));
    return albumSelectionRef(ids) === ref ? ids : null;
  } catch { return null; }
}
