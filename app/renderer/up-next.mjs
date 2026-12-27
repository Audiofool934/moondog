// Up next in the player: the songs queued, then the host's picks, then the record On Air is cutting.
import { thumb } from "./sleeves.mjs";
import { icon, make, name } from "./ui.mjs";

/**
 * `room` is what the player lends: `now()`, the song and its queue; `can(now, action)`, whether the service allows it;
 * `shown()`, whether the player is open; and `redraw({ jump })`, which draws the player again, at once for a new song.
 */
export function createUpNext({ list, panel, state, send, t, menu, previews, room }) {
  let drawnQueue = "";
  // The last queued song, played from its row, leaves no row to focus; the next one to come takes the focus then.
  let owed = false;

  function queueItem(track, at) {
    const item = make("li");
    item.dataset.at = String(at);
    item.tabIndex = at === 0 ? 0 : -1;
    item.append(thumb(track.image, true, track.album));
    const words = make("div");
    words.append(make("strong", "", track.title), make("span", "", track.generated ? t()("madeByMoondog") : track.artists.join(", ")));
    const play = make("button", "queue-action");
    play.type = "button";
    play.tabIndex = -1;
    play.append(icon("play", "icon fill"));
    name(play, t()("playNow"));
    play.addEventListener("click", (event) => { if (event.detail <= 1) jumpTo(at); });
    item.append(words, ...(track.later ? [] : [play]));
    return item;
  }
  // A song in Up next plays at once: in the window by its place in the queue, elsewhere by how many skips reach it.
  // Only queues Moondog keeps can let one go; Spotify's and the Music app's can't, so they never offer it.
  const canJump = (now) => Boolean(now) && !now.making && (now.local || room.can(now, "skipping_next"));
  const canRemove = (now, track) => Boolean(now) && !now.making && !track?.later && (now.local ? !(state.onAir && track?.generated) : now.service === "netease");
  function jumpTo(at) {
    const now = room.now();
    const track = now?.next?.[at];
    if (!track || track.later || !canJump(now)) return;
    if (now.local) { previews.jump(track.position); return; }
    if (!Number.isInteger(track.ahead)) return;
    send({ type: "control", action: "jump", ahead: track.ahead, via: "queue" });
    // The song shows at once; the next read from the player confirms it.
    const rest = state.player.next.slice(at + 1).map((each) => (Number.isInteger(each.ahead) ? { ...each, ahead: each.ahead - track.ahead } : each));
    state.player = { ...state.player, now: { ...state.player.now, ...track, playing: true, progressMs: 0, observedAt: Date.now() }, next: rest };
    room.redraw({ jump: true });
  }
  function removeAt(at) {
    const now = room.now();
    const track = now?.next?.[at];
    if (!track || !canRemove(now, track)) return;
    if (now.local) { previews.remove(track.position); return; }
    send({ type: "control", action: "remove", ahead: track.ahead, via: "queue" });
    state.player.next = state.player.next.filter((_, each) => each !== at).map((each, index) => (index >= at && Number.isInteger(each.ahead) ? { ...each, ahead: each.ahead - 1 } : each));
    room.redraw();
  }
  // The rows of Up next: the songs queued, then the host's picks.
  const QUEUE_ROWS = "li[data-at], li[data-ref]";
  const queueRow = (event) => event.target.closest?.(`[data-queue] :is(${QUEUE_ROWS})`);
  list.addEventListener("click", (event) => { const row = queueRow(event); if (row?.dataset.ref) addProposal(row.dataset.ref); });
  list.addEventListener("dblclick", (event) => {
    const row = queueRow(event);
    if (row?.dataset.at && !event.target.closest("button")) jumpTo(Number(row.dataset.at));
  });
  list.addEventListener("contextmenu", async (event) => {
    const row = queueRow(event);
    if (!row) return;
    event.preventDefault();
    row.focus();
    if (row.dataset.ref) {
      if (await menu([{ id: "add", label: t()("addToUpNext") }], event) === "add") addProposal(row.dataset.ref);
      return;
    }
    const at = Number(row.dataset.at);
    const now = room.now();
    const track = now?.next?.[at];
    if (!track) return;
    const chosen = await menu([{ id: "play", label: t()("playNow"), enabled: canJump(now) && !track.later },
      ...(canRemove(now, track) ? [{ id: "remove", label: t()("removeFromQueue") }] : [])], event);
    if (chosen === "play") jumpTo(at);
    if (chosen === "remove") removeAt(at);
  });
  // Up and down move between the rows; Return plays a queued song or adds a pick; Delete takes a song out where the queue allows.
  list.addEventListener("keydown", (event) => {
    const row = queueRow(event);
    if (!row || event.metaKey || event.ctrlKey || event.altKey) return;
    const rows = [...list.querySelectorAll(QUEUE_ROWS)];
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      event.preventDefault();
      const to = rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(row) + step))];
      for (const each of rows) each.tabIndex = each === to ? 0 : -1;
      to.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (row.dataset.ref) addProposal(row.dataset.ref);
      else jumpTo(Number(row.dataset.at));
    } else if ((event.key === "Delete" || event.key === "Backspace") && row.dataset.at) {
      event.preventDefault();
      removeAt(Number(row.dataset.at));
    }
  });
  // Up next's picks: when the songs queued run low, the host offers what could come next, after them and quieter.
  // A click or Return adds one to the queue. Ask once per song unless the listener changes direction or conversation.
  let proposals = { key: null, songs: [] };
  let askedKey = null;
  let proposalRevision = 0;
  const offered = [];
  function reset() {
    proposalRevision += 1;
    proposals = { key: null, songs: [] };
    askedKey = null;
  }
  const proposalWhere = (now) => (!now || now.making || now.generated || state.onAir ? null
    : now.local ? (now.file || state.playbackService === "apple_music" ? "moondog" : null)
      : now.service === "netease" ? "netease" : now.service === "apple_music" ? null : "spotify");
  const proposalKey = (now, where) => JSON.stringify([proposalRevision, where, now.title, now.artists ?? []]).slice(0, 2000);
  function askProposals(now, next) {
    const where = proposalWhere(now);
    if (!where || !state.ready || state.streaming || next.length > 2 || !room.shown() || document.hidden) return;
    const key = proposalKey(now, where);
    if (key === askedKey) return;
    askedKey = key;
    send({ type: "up-next-proposals", session: state.current, key, where, playing: { title: now.title, artists: now.artists ?? [] },
      next: next.map((track) => ({ title: track.title, artists: track.artists ?? [] })), offered: offered.slice(-20) });
  }
  // The picks still worth offering: for the song playing now, and not queued already.
  function shownProposals(now, next) {
    const where = proposalWhere(now);
    if (!where || proposals.key !== proposalKey(now, where)) return [];
    const queued = new Set(next.map((track) => track.title.toLowerCase()));
    return proposals.songs.filter((song) => !queued.has(song.title.toLowerCase()));
  }
  function proposalItem(song) {
    const item = make("li", "proposal");
    item.dataset.ref = song.ref;
    item.tabIndex = -1;
    item.append(thumb(song.image, true, song.album));
    const words = make("div");
    words.append(make("strong", "", song.title), make("span", "", song.artists.join(", ")));
    item.append(words, icon("plus", "icon queue-action"));
    item.dataset.tip = t()("addToUpNext");
    return item;
  }
  function addProposal(ref) {
    const song = proposals.songs.find((each) => each.ref === ref);
    if (!song) return;
    proposals = { ...proposals, songs: proposals.songs.filter((each) => each !== song) };
    send({ type: "up-next-queue", ref });
    room.redraw();
  }
  // The record On Air is cutting, after what is queued: a bare record, quieter than a real sleeve.
  function cuttingItem() {
    const item = make("li", "making");
    const sleeve = thumb(null);
    sleeve.replaceChildren(icon("record"));
    item.append(sleeve);
    const words = make("div");
    words.append(make("strong", "", t()("makingNext")));
    item.append(words);
    return item;
  }
  // Songs that wait past the ones shown, so one added at the end is not taken for lost.
  function furtherItem(count) {
    const item = make("li", "further");
    item.append(make("span", "", t()("upNextFurther", { count: count.toLocaleString() })));
    return item;
  }
  // The core's answer. One that comes after the song or the direction changed is dropped.
  function receive({ key, songs }) {
    if (key !== askedKey) return;
    proposals = { key, songs: Array.isArray(songs) ? songs : [] };
    for (const song of proposals.songs) offered.push({ title: song.title, artists: song.artists });
    offered.splice(0, Math.max(0, offered.length - 20));
    room.redraw();
  }
  // Another conversation starts with nothing offered yet.
  function forget() {
    reset();
    offered.length = 0;
  }
  function render(now) {
    const next = now?.next ?? [];
    // While On Air cuts its next record behind the one playing, that record waits at the end of Up next.
    const cutting = state.onAir?.phase === "making" && Boolean(now?.generated) && !now.making;
    askProposals(now, next);
    const picks = now ? shownProposals(now, next) : [];
    const empty = !next.length && !cutting && !picks.length;
    if (panel.hidden !== empty) panel.hidden = empty;
    list.classList.toggle("can-jump", canJump(now));
    const shownQueue = JSON.stringify([next.map((track) => [track.title, track.artists, track.album, track.image]), now?.further ?? 0, cutting && t()("makingNext"), picks.map((song) => song.ref)]);
    if (shownQueue !== drawnQueue) {
      drawnQueue = shownQueue;
      // A row chosen from the keyboard keeps the focus, or the row now in its place.
      const before = [...list.querySelectorAll(QUEUE_ROWS)];
      const at = before.indexOf(document.activeElement?.closest?.(QUEUE_ROWS));
      list.replaceChildren(...next.map(queueItem), ...(now?.further ? [furtherItem(now.further)] : []), ...(cutting ? [cuttingItem()] : []), ...picks.map(proposalItem));
      const rows = [...list.querySelectorAll(QUEUE_ROWS)];
      const to = at >= 0 ? rows[Math.min(at, rows.length - 1)] : rows[0];
      for (const each of rows) each.tabIndex = each === to ? 0 : -1;
      const waiting = at >= 0 || (owed && document.activeElement === document.body);
      if (waiting) to?.focus();
      owed = waiting && !to;
    }
  }

  return { render, receive, reset, forget };
}
