// Unsent photos live in this window. A decode keeps its originating draft, even
// if the visible conversation changes before the file is ready.
export function createPhotoDrafts({ limit = 4, changed = () => {}, watch = () => {} } = {}) {
  const drafts = new Map();
  const sent = new Map();
  const fresh = session => ({ session, images: [], pending: 0, updatedAt: new Date().toISOString() });
  let current = fresh(null);
  const hasPhotos = draft => draft.images.length > 0 || draft.pending > 0;
  const retain = (session, draft) => {
    if (!session) return;
    const previous = drafts.has(session);
    if (draft) drafts.set(session, draft);
    else drafts.delete(session);
    if (previous !== Boolean(draft)) watch(session, Boolean(draft));
  };
  const update = draft => {
    if (draft.discarded) return;
    retain(draft.session, hasPhotos(draft) ? draft : null);
    changed(draft === current);
  };
  return {
    get images() { return current.images; },
    get busy() { return hasPhotos(current); },
    get reading() { return current.pending > 0; },
    select(session) {
      if (session === current.session) return;
      if (!current.session && session && hasPhotos(current)) {
        current.session = session;
        retain(session, current);
      } else current = drafts.get(session) ?? fresh(session);
    },
    rows(saved) {
      const known = new Set(saved.map(row => row.id));
      return [...saved, ...[...drafts.values()].filter(draft => !known.has(draft.session))
        .map(draft => ({ id: draft.session, title: draft.images[0]?.name ?? "", updatedAt: draft.updatedAt }))];
    },
    async add(files, read, { full, unreadable } = {}) {
      const draft = current;
      const accepted = files.slice(0, limit - draft.images.length - draft.pending);
      if (accepted.length < files.length) full?.(limit);
      if (!accepted.length) return false;
      draft.pending += accepted.length;
      update(draft);
      for (const file of accepted) {
        try {
          const image = await read(file);
          if (!draft.discarded) draft.images.push(image);
        } catch { if (draft === current && !draft.discarded) unreadable?.(); }
        finally { draft.pending -= 1; }
        if (draft.discarded) break;
      }
      update(draft);
      return draft === current && !draft.discarded;
    },
    // Unsent photos as plain data, for the same window to take back after it loads its page again.
    save() { return [...drafts].filter(([, draft]) => draft.images.length).map(([session, { images }]) => ({ session, images })); },
    remove(index) { current.images.splice(index, 1); update(current); },
    clear() {
      current.discarded = true;
      retain(current.session, null);
      current = fresh(current.session);
      changed(true);
    },
    remember(session, key, images) {
      if (session && key && images.length) sent.set(key, { session, images });
    },
    take(session, key) {
      const entry = sent.get(key);
      if (!entry || entry.session !== session) return [];
      sent.delete(key);
      return entry.images;
    },
    restore(session, images) {
      if (!session || !images?.length) return;
      const draft = session === current.session ? current : drafts.get(session) ?? fresh(session);
      const room = limit - draft.images.length - draft.pending;
      draft.images.push(...images.slice(0, room));
      update(draft);
    },
    forget(session) {
      const draft = drafts.get(session);
      if (draft) draft.discarded = true;
      retain(session, null);
      for (const [key, entry] of sent) if (entry.session === session) sent.delete(key);
      if (current.session === session) current = fresh(session);
      changed(current.session === session);
    },
  };
}
