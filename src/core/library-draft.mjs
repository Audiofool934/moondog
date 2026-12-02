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
