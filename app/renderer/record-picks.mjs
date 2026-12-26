// A conversation reply can reopen its albums in the Library. Only the core's matched ids, in the host's
// order, can put a record here. Titles can repeat and a library can change during a reply.
import { albumSleeves } from "../../src/core/library-names.mjs";
import { albumTitle, coverUrl, drawCover, libraryActions, menuKey } from "./library-parts.mjs";
import { icon, make, name } from "./ui.mjs";

export function createRecordPicks({ state, send, t, menu, open, show }) {
  const actions = libraryActions({ state, send, t, menu });
  let collection;
  let albums = new Map();
  const rendered = new WeakMap();
  return function render(host, ids) {
    if (!ids?.length) {
      host.hidden = true;
      if (rendered.delete(host)) host.replaceChildren();
      return;
    }
    if (collection !== state.collection?.albums) {
      collection = state.collection?.albums;
      albums = new Map(collection?.map((album) => [album.id, album]));
    }
    const prior = rendered.get(host);
    // Refreshing a sleeve can bring the whole collection back. Keep the buttons, focus and
    // scroll position if the albums in this answer still look the same.
    const picks = albumSleeves(ids.map((id) => albums.get(id)).filter(Boolean));
    host.hidden = !picks.length;
    if (prior?.ids === ids && prior.locale === state.locale && prior.picks.length === picks.length &&
        picks.every((album, at) => {
          const old = prior.picks[at];
          return old === album || (old.id === album.id && old.name === album.name && old.artist === album.artist && coverUrl(old.cover) === coverUrl(album.cover));
        })) return;
    const focused = host.contains(document.activeElement) ? document.activeElement.closest("[data-album]")?.dataset.album : null;
    const list = make("div", "pick-list");
    rendered.set(host, { ids, picks, locale: state.locale });
    host.replaceChildren();
    if (!picks.length) return;
    host.setAttribute("role", "group");
    host.setAttribute("aria-label", t()("faceAlbums"));
    const control = (glyph, label, action) => {
      const button = make("button", "tool");
      button.type = "button";
      button.append(icon(glyph));
      name(button, label);
      button.addEventListener("click", action);
      return button;
    };
    const buttons = [];
    for (const album of picks) {
      const item = make("div", "pick-album");
      item.dataset.album = album.id;
      const button = make("button", "pick-open");
      button.type = "button";
      name(button, [album.name, album.artist].filter(Boolean).join(" · "));
      const art = make("span", "tile-art");
      drawCover(art, coverUrl(album.cover), "record", { songs: album.count ?? null, name: album.id, album: albumTitle(album), small: true });
      const words = make("span", "pick-words");
      words.append(make("strong", "", album.name), make("span", "", album.artist));
      button.append(art, words);
      button.addEventListener("click", () => open(album.id));
      const more = (event) => {
        event.preventDefault();
        void actions.playlistMenu(album, event, { gathered: true });
      };
      item.addEventListener("contextmenu", more);
      button.addEventListener("keydown", (event) => {
        if (menuKey(event)) { more(event); return; }
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const at = buttons.indexOf(button);
        const index = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: buttons.length - 1 }[event.key];
        if (!Number.isInteger(index)) return;
        event.preventDefault();
        buttons[index]?.focus();
      });
      buttons.push(button);
      const play = control("play", t()("play"), () => actions.play(album.id));
      play.classList.add("pick-play");
      play.setAttribute("aria-label", [t()("play"), album.name, album.artist].join(" · "));
      item.append(button, play);
      list.append(item);
    }
    if (picks.length > 1) {
      const step = (direction) => {
        list.scrollBy({ left: direction * list.clientWidth });
        edges();
      };
      const prev = control("chevron", t()("previousRecords"), () => step(-1));
      const next = control("chevron", t()("nextRecords"), () => step(1));
      prev.classList.add("pick-prev");
      next.classList.add("pick-next");
      const edges = () => {
        prev.disabled = list.scrollLeft <= 1;
        next.disabled = list.scrollLeft + list.clientWidth >= list.scrollWidth - 1;
      };
      list.addEventListener("scroll", edges, { passive: true });
      new ResizeObserver(edges).observe(list);
      host.append(prev, list, next);
    } else host.append(list);
    host.append(control("library", t()("showRecords"), () => show(ids)));
    if (focused) buttons.find((button) => button.parentNode.dataset.album === focused)?.focus({ preventScroll: true });
  };
}
