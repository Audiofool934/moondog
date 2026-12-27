// Shelf names match the same way in the window and in the host's library tools.
export function matchLibraryNames(query) {
  const fold = (value) => String(value ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
  const wanted = fold(query);
  return (...names) => !wanted || names.some((name) => fold(name).includes(wanted));
}

// A player with no recording ID can only identify the displayed title, credit and album.
export function namedLibraryRecording(entry) {
  const labels = [entry.title, entry.artist_credit, entry.album].map(text => String(text ?? "").trim().normalize("NFC"));
  return `named:${JSON.stringify(labels)}`;
}

// Strip only recognized release labels. A concert, remix, re-recording or numbered volume stays distinct.
const edition = /^(?:bonus tracks?(?: version| edition)?|(?:\d{4} )?(?:digitally )?remaster(?:ed)?(?: \d{4})?(?: edition)?|(?:\d+(?:st|nd|rd|th) anniversary(?: )?)?(?:(?:super )?deluxe|expanded|special|standard)(?: edition| version)?|\d+(?:st|nd|rd|th) anniversary(?: edition)?)$/iu;
export function albumTitle(name) {
  const suffix = /(?:\s*[(\[]([^()[\]]+)[)\]]|\s+[-–]\s+(.+))$/u.exec(name);
  return suffix?.index && edition.test((suffix[1] ?? suffix[2]).trim()) ? name.slice(0, suffix.index) : name;
}

export function albumFamily({ id, name, artist }) {
  if (!artist || /^various artists$/iu.test(artist)) return id;
  return JSON.stringify([artist, albumTitle(name)].map(value => value.normalize("NFC").trim().toLowerCase()));
}

// Group after filtering so a search for a specific edition opens that exact record.
export function albumSleeves(albums) {
  const groups = new Map();
  for (const album of albums) {
    const key = albumFamily(album);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(album);
  }
  return Array.from(groups.values(), editions => {
    if (editions.length === 1) return editions[0];
    const primary = editions.find(album => album.name === albumTitle(album.name)) ?? editions[0];
    return { ...primary, name: albumTitle(primary.name), cover: primary.cover ?? editions.find(album => album.cover)?.cover, editions };
  });
}

/** Whether a playlist is the songs of a folder or a service, kept in step with it, so the listener adds none there. */
export const mirrorsSource = (id) => String(id ?? "").startsWith("library:");
