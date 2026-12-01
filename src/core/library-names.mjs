// Shelf names match the same way in the window and in the host's library tools.
export function matchLibraryNames(query) {
  const fold = (value) => String(value ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
  const wanted = fold(query);
  return (...names) => !wanted || names.some((name) => fold(name).includes(wanted));
}
