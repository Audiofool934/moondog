// The library in the sidebar, in the conversations' place when the listener turns to it: Saved first, then the
// listener's own folders and playlists, in the order they dragged them. Folders hold playlists and folders, a few
// levels deep; a folder folds like a conversation folder, and its rows step in under its icon. Rows look and act
// like conversation rows: a click opens the playlist in the room, the ⋯ button or a right-click opens its menu,
// and dragging moves it, or drops songs dragged from a playlist into it.
import { mirrorsSource } from "../../src/core/library-names.mjs";
import { primaryModifier } from "./platform.mjs";
import { drawCover, coverUrl, libraryActions, menuKey, nameField as typedName, reconcile } from "./library-parts.mjs";
import { icon, make } from "./ui.mjs";

const NODE_DRAG = "application/x-moondog-library-node";
export const ENTRY_DRAG = "application/x-moondog-library-entries";

export function createLibrary({ root, state, send, t, open, store, menuPoint, onBusy = () => {}, onExport = () => {} }) {
  const collapsed = new Set(JSON.parse(store.get("moondog.library.collapsed") ?? "[]"));
  const rows = new Map();
  const heads = new Map();
  // An inline name being typed: { kind, parentId } for a new one, { kind, id } for a rename.
  let naming = null;
  let field = null;
  const menu = (items, event) => window.moondogApp?.showMenu?.(items, event ? menuPoint(event) : undefined);
  const actions = libraryActions({ state, send, t, menu, onExport });
  const { library, children, fits } = actions;
  const playlistName = (playlist) => (playlist.saved ? t()("saved") : playlist.name);

  // ── Menus ────────────────────────────────────────────────────────────────────────────────
  // The shared menus (library-parts.mjs); a name is typed here in the row's own place.
  async function playlistMenu(playlist, event) {
    if (await actions.playlistMenu(playlist, event) === "rename") { naming = { kind: "playlist", id: playlist.id }; render(); }
  }
  async function folderMenu(folder, event) {
    const chosen = await actions.folderMenu(folder, event);
    if (chosen?.startsWith("new-")) startNew(chosen.slice(4), folder.id);
    if (chosen === "rename") { naming = { kind: "folder", id: folder.id }; render(); }
  }
  // The menu for making something new: from the bar's button, or a right-click on the list's empty space.
  async function newMenu(event) {
    const chosen = await actions.newMenu(event);
    if (chosen) startNew(chosen, null);
  }
  function startNew(kind, parentId) {
    if (parentId) { collapsed.delete(parentId); saveCollapsed(); }
    naming = { kind, parentId };
    field = null;
    render();
  }
  const saveCollapsed = () => store.set("moondog.library.collapsed", JSON.stringify([...collapsed]));

  // ── Naming ───────────────────────────────────────────────────────────────────────────────
  // An inline field: Enter keeps the name, Esc or an empty name leaves things as they were.
  function nameField(value, done, label, depth) {
    const input = typedName("rename", value, label, done);
    input.style.setProperty("--depth", String(depth));
    return input;
  }
  function newField(parentId, depth) {
    if (field) return field;
    const kind = naming.kind;
    field = nameField("", (value) => {
      naming = null;
      field = null;
      // A link is read first; the window asks before the playlist is kept (renderer.mjs, library-import-preview).
      if (value && kind === "import") setImporting(true);
      actions.create(kind, value, parentId);
      render();
    }, actions.newLabel(kind), depth);
    return field;
  }

  // ── Dragging ─────────────────────────────────────────────────────────────────────────────
  const dragged = (event) => (event.dataTransfer.types.includes(NODE_DRAG) ? "node" : event.dataTransfer.types.includes(ENTRY_DRAG) ? "entries" : null);
  let carrying = null;
  // A drop target: what each kind of drag does over it, or null when it can't take that drag.
  function dropTarget(node, accepts) {
    let depth = 0;
    const clear = () => { depth = 0; node.classList.remove("drop-target", "drop-before"); };
    node.addEventListener("dragenter", (event) => {
      const kind = dragged(event);
      const how = kind && accepts(kind, carrying);
      if (!how) return;
      event.stopPropagation();
      depth += 1;
      node.classList.add(how === "before" ? "drop-before" : "drop-target");
    });
    node.addEventListener("dragover", (event) => {
      const kind = dragged(event);
      if (kind && accepts(kind, carrying)) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = kind === "entries" ? "copy" : "move"; }
    });
    node.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) node.classList.remove("drop-target", "drop-before"); });
    node.addEventListener("drop", (event) => {
      const kind = dragged(event);
      clear();
      if (!kind || !accepts(kind, carrying)) return;
      event.preventDefault();
      event.stopPropagation();
      const data = JSON.parse(event.dataTransfer.getData(kind === "node" ? NODE_DRAG : ENTRY_DRAG) || "null");
      if (data) accepts.drop(kind, data);
    });
    node.addEventListener("dragend", clear);
  }
  const moveNode = (data, parentId, beforeId = null) => send(data.kind === "folder"
    ? { type: "library-folder-save", id: data.id, parentId, beforeId }
    : { type: "library-playlist-save", id: data.id, folderId: parentId, beforeId });
  function draggable(node, data) {
    node.draggable = true;
    node.addEventListener("dragstart", (event) => {
      carrying = data();
      event.dataTransfer.setData(NODE_DRAG, JSON.stringify(carrying));
      event.dataTransfer.effectAllowed = "move";
    });
    node.addEventListener("dragend", () => { carrying = null; });
  }

  // ── Rows ─────────────────────────────────────────────────────────────────────────────────
  function thumbFor(entry, playlist) {
    const url = playlist.saved ? null : coverUrl(playlist.cover);
    if (entry.thumbUrl === url && entry.thumbSaved === Boolean(playlist.saved)) return;
    entry.thumbUrl = url;
    entry.thumbSaved = Boolean(playlist.saved);
    drawCover(entry.thumb, url, playlist.saved ? "saved" : "playlist");
    entry.thumb.classList.remove("blank-art");
  }
  function rowFor(playlist, depth) {
    let entry = rows.get(playlist.id);
    if (!entry) {
      const item = make("div", "row");
      item.dataset.id = playlist.id;
      const button = make("button", "open");
      button.type = "button";
      const thumb = make("span", "sleeve");
      const label = make("span", "name");
      button.append(thumb, label);
      const more = make("button", "more");
      more.type = "button";
      more.tabIndex = -1;
      more.append(icon("more"));
      item.append(button, more);
      entry = { item, button, thumb, label, more, playlist };
      button.addEventListener("click", () => open(entry.playlist.id));
      button.addEventListener("keydown", (event) => {
        if (menuKey(event)) { event.preventDefault(); void playlistMenu(entry.playlist, event); }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); step(button, event.key === "ArrowDown" ? 1 : -1); }
        if (!entry.playlist.saved && ((event.key === "Backspace" && primaryModifier(event)) || event.key === "Delete")) {
          event.preventDefault();
          void actions.deletePlaylist(entry.playlist);
        }
      });
      more.addEventListener("click", (event) => { event.stopPropagation(); void playlistMenu(entry.playlist, event); });
      item.addEventListener("contextmenu", (event) => { event.preventDefault(); void playlistMenu(entry.playlist, event); });
      // Saved stays first, so it takes songs but never moves.
      if (!playlist.saved) draggable(item, () => ({ kind: "playlist", id: entry.playlist.id }));
      const accepts = (kind, data) => (kind === "entries" ? (data?.playlistId === entry.playlist.id || mirrorsSource(entry.playlist.id) ? null : "into")
        : !entry.playlist.saved && data && data.id !== entry.playlist.id && fits(data, entry.playlist.folderId) ? "before" : null);
      accepts.drop = (kind, data) => (kind === "entries"
        ? send({ type: "library-entries-copy", fromPlaylistId: data.playlistId, ids: data.ids, playlistId: entry.playlist.id })
        : moveNode(data, entry.playlist.folderId, entry.playlist.id));
      dropTarget(item, accepts);
      rows.set(playlist.id, entry);
    }
    entry.playlist = playlist;
    const text = playlistName(playlist);
    if (entry.label.textContent !== text) entry.label.textContent = text;
    thumbFor(entry, playlist);
    entry.more.setAttribute("aria-label", t()("playlistActions"));
    entry.item.style.setProperty("--depth", String(depth));
    entry.item.classList.toggle("saved-row", Boolean(playlist.saved));
    if (state.shelf?.id === playlist.id) entry.item.setAttribute("aria-current", "true"); else entry.item.removeAttribute("aria-current");
    return naming?.kind === "playlist" && naming.id === playlist.id ? renameField(playlist, depth) : entry.item;
  }
  function renameField(playlist, depth) {
    return field ??= nameField(playlist.name, (value) => {
      naming = null;
      field = null;
      if (value && value !== playlist.name) send({ type: "library-playlist-save", id: playlist.id, name: value });
      render();
    }, t()("renamePlaylist"), depth);
  }

  function folderSection(folder, depth) {
    let entry = heads.get(folder.id);
    if (!entry) {
      const section = make("section", "folder");
      const head = make("div", "folder-head");
      const toggle = make("button", "folder-toggle");
      toggle.type = "button";
      const name = make("span", "name");
      const count = make("span", "count");
      toggle.append(icon("chevron", "icon chevron"), icon("folder"), name, count);
      const more = make("button", "more");
      more.type = "button";
      more.tabIndex = -1;
      more.append(icon("more"));
      head.append(toggle, more);
      const list = make("div", "folder-rows");
      section.append(head, list);
      entry = { section, head, toggle, name, count, more, list, folder };
      toggle.addEventListener("click", () => {
        const id = entry.folder.id;
        if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
        saveCollapsed();
        render();
      });
      toggle.addEventListener("keydown", (event) => {
        if (menuKey(event)) { event.preventDefault(); void folderMenu(entry.folder, event); }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); step(toggle, event.key === "ArrowDown" ? 1 : -1); }
        if (event.key === "ArrowRight" && collapsed.has(entry.folder.id)) toggle.click();
        if (event.key === "ArrowLeft" && !collapsed.has(entry.folder.id)) toggle.click();
      });
      more.addEventListener("click", (event) => { event.stopPropagation(); void folderMenu(entry.folder, event); });
      head.addEventListener("contextmenu", (event) => { event.preventDefault(); void folderMenu(entry.folder, event); });
      draggable(head, () => ({ kind: "folder", id: entry.folder.id }));
      const accepts = (kind, data) => (kind === "node" && data && fits(data, entry.folder.id) ? "into" : null);
      accepts.drop = (_kind, data) => moveNode(data, entry.folder.id);
      dropTarget(head, accepts);
      heads.set(folder.id, entry);
    }
    entry.folder = folder;
    const openFolder = !collapsed.has(folder.id);
    const held = children(folder.id);
    entry.toggle.setAttribute("aria-expanded", String(openFolder));
    entry.more.setAttribute("aria-label", t()("folderActions"));
    entry.head.style.setProperty("--depth", String(depth));
    if (entry.name.textContent !== folder.name) entry.name.textContent = folder.name;
    // The count says how much is inside only while the folder hides it.
    entry.count.textContent = openFolder || !held.length ? "" : String(held.length);
    if (naming?.kind === "folder" && naming.id === folder.id) {
      if (!field) {
        field = nameField(folder.name, (value) => {
          naming = null;
          field = null;
          entry.head.replaceChildren(entry.toggle, entry.more);
          if (value && value !== folder.name) send({ type: "library-folder-save", id: folder.id, name: value });
          render();
        }, t()("renameFolder"), depth);
        entry.head.replaceChildren(field);
      }
    }
    const wanted = [];
    if (openFolder && naming && !naming.id && naming.parentId === folder.id) wanted.push(newField(folder.id, depth + 1));
    if (openFolder) wanted.push(...nodes(folder.id, depth + 1));
    reconcile(entry.list, wanted);
    return entry.section;
  }
  const nodes = (parentId, depth) => children(parentId).map(({ kind, node }) => (kind === "folder" ? folderSection(node, depth) : rowFor(node, depth)));

  // Arrow keys walk every visible row and folder, as in the conversation list.
  function step(from, by) {
    const all = [...root.querySelectorAll(".row .open, .folder-toggle")];
    all[all.indexOf(from) + by]?.focus();
  }

  // The rest of the list, below everything: a drop here moves a playlist or folder to the top level, at the end.
  const tail = make("div", "loose");
  {
    const accepts = (kind, data) => (kind === "node" && data && fits(data, null) ? "into" : null);
    accepts.drop = (_kind, data) => moveNode(data, null);
    dropTarget(tail, accepts);
  }
  // The library's new button is its view's + (views.mjs), which opens newMenu. While a pasted playlist link is read,
  // that + breathes (onBusy) until the window has asked about it.
  let importing = false;
  const setImporting = (value) => { importing = value; onBusy(value); };
  // A link dropped on the list is read as one pasted into the import field.
  root.addEventListener("dragover", (event) => { if (!dragged(event) && event.dataTransfer.types.includes("text/uri-list")) event.preventDefault(); });
  root.addEventListener("drop", (event) => {
    if (dragged(event) || !event.dataTransfer.types.includes("text/uri-list")) return;
    const link = event.dataTransfer.getData("text/uri-list").split("\n").find((line) => line.startsWith("http"));
    if (!link) return;
    event.preventDefault();
    setImporting(true);
    send({ type: "library-import-preview", link: link.trim(), folderId: null });
  });
  let queued = 0;
  function refresh() {
    // Updates wait while a name is being typed, so the field and its text stay.
    if (field && root.contains(document.activeElement)) return;
    if (!queued) queued = requestAnimationFrame(() => { queued = 0; render(); });
  }
  function render() {
    const saved = library().playlists.find((playlist) => playlist.saved);
    const wanted = [];
    if (saved) wanted.push(rowFor(saved, 0));
    if (naming && !naming.id && naming.parentId === null) wanted.push(newField(null, 0));
    wanted.push(...nodes(null, 0), tail);
    reconcile(root, wanted);
    const playlistIds = new Set(library().playlists.map((playlist) => playlist.id));
    for (const id of rows.keys()) if (!playlistIds.has(id)) rows.delete(id);
    const folderIds = new Set(library().folders.map((folder) => folder.id));
    for (const id of heads.keys()) if (!folderIds.has(id)) heads.delete(id);
  }
  root.addEventListener("contextmenu", (event) => {
    if (event.target.closest(".row, .folder-head, .rename")) return;
    event.preventDefault();
    void newMenu(event);
  });

  return { render: refresh, newMenu, startNew, readLink(link, folderId = null) { setImporting(true); actions.create("import", link, folderId); }, importDone() { if (importing) setImporting(false); }, get importing() { return importing; } };
}
