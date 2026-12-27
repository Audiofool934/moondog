// MOONDOG_HARNESS_STATES=library-albums MOONDOG_HARNESS_EVAL=check-albums.mjs npm run harness
const { send, sent } = window.__harness;
const find = (selector) => document.querySelector(selector);
const all = (selector) => Array.from(document.querySelectorAll(selector));
const check = (ok, message) => { if (!ok) throw new Error(message); };
const waitFor = async (read, message) => {
  const until = performance.now() + 5000;
  while (!read()) {
    check(performance.now() < until, message);
    await new Promise((resolve) => setTimeout(resolve, 24));
  }
};
const key = (target, value) => target.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
const type = (field, text) => { field.value = text; field.dispatchEvent(new Event("input", { bubbles: true })); };
const albums = () => all(".album-item").map((node) => node.dataset.album);
await waitFor(() => find(".album-browser")?.offsetWidth && albums().length, "No albums");
const pane = find(".album-pane");
const search = find(".album-browser .face-search");
const size = find(".album-size");
const input = find("[data-input]");
function checkSearchPosition() {
  const field = search.getBoundingClientRect();
  const composer = find("[data-form]").getBoundingClientRect();
  const center = box => box.left + box.width / 2;
  check(field.width > 0 && Math.abs(center(field) - center(composer)) < 1, "Search is off the composer's centreline");
  for (const control of all(".album-bar button, .album-size, .album-bar strong")) {
    if (!control.offsetWidth || control.closest(".face-find")) continue;
    const box = control.getBoundingClientRect();
    check(box.bottom <= field.top || box.top >= field.bottom || box.right <= field.left || box.left >= field.right,
      "A Library control overlaps search");
  }
}
checkSearchPosition();
check(albums().length < 90 && pane.scrollHeight > 10000, "Unbounded rendering or missing albums");
const stops = () => all(".album-sheet button").filter((node) => node.tabIndex === 0);
check(stops().length === 1 && stops()[0].matches(".album-open"), "The wall is more than one Tab stop");
key(find(".album-open"), "End");
check(pane.scrollTop > 10000 && albums().length < 90, "End did not reach the last row");
check(stops().length === 1, "Scrolling added Tab stops to the wall");
key(document.activeElement, "Home");
check(pane.scrollTop === 0, "Home did not return to the first album");
// The collection changes elsewhere: the cover under the keyboard keeps the focus and the wall its place.
const collectionNow = structuredClone(window.__harness.collection());
const push = (change) => { const next = structuredClone(collectionNow); change(next.albums); send({ type: "library-collection", ...next }); };
const onto = (selector) => { const row = all(".album-strip")[3]; const node = row.children[1].querySelector(selector); node.focus({ preventScroll: true }); return row.children[1].dataset.album; };
const focusedAlbum = () => document.activeElement.closest(".album-item")?.dataset.album;
for (let step = 0; step < 14; step += 1) key(document.activeElement, "ArrowDown");
for (const selector of [".album-open", ".album-select"]) {
  const mine = onto(selector);
  const [node, top] = [document.activeElement, pane.scrollTop];
  check(top > 0, "The wall did not scroll for the focus check");
  push((albums) => { albums.at(-1).cover = null; });
  await waitFor(() => !node.isConnected, "The changed collection was not drawn");
  check(focusedAlbum() === mine && document.activeElement.matches(selector), "A change elsewhere in the Library took the keyboard off its album");
  check(pane.scrollTop === top, "Keeping the focus moved the wall");
  push(() => {});
  await waitFor(() => document.activeElement !== node && document.activeElement.isConnected, "The collection did not come back");
}
// Changes that arrive all through a scroll leave it alone.
document.activeElement.blur();
const from = pane.scrollTop;
for (let step = 1; step <= 5; step += 1) {
  pane.scrollTop = from + step * 200;
  push((albums) => { albums.at(-1).cover = null; });
  await new Promise((resolve) => setTimeout(resolve, 0));
}
check(Math.abs(pane.scrollTop - from - 1000) < 2, `A changed collection took the wall back while it scrolled, to ${pane.scrollTop} from ${from + 1000}`);
pane.scrollTop = from;
push(() => {});
await new Promise((resolve) => setTimeout(resolve, 200));
const removed = onto(".album-open");
push((albums) => { albums.splice(albums.findIndex((album) => album.id === removed), 1); });
await waitFor(() => !albums().includes(removed), "The removed album stayed");
check(document.activeElement.matches(".album-open"), "Removing the album under the keyboard dropped the focus from the wall");
push(() => {});
await waitFor(() => albums().includes(removed), "The removed album did not come back");
// Coming back to the window, or the same conversation read again, leaves the focus in the Library.
const again = () => { window.dispatchEvent(new Event("focus")); send({ type: "session", current: "s1", transcript: [] }); };
for (const node of [find(".album-open[tabindex='0']"), search]) {
  node.focus({ preventScroll: true });
  again();
  await new Promise((resolve) => setTimeout(resolve, 60));
  check(document.activeElement === node, "The composer took the focus from the Library");
}
// An Escape that only dismisses an input method's candidates keeps the chosen albums; the next one lets them go.
find(".album-select").click();
search.focus();
search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }));
check(all(".album-ref").length === 1, "Escape in an input method cleared the chosen albums");
key(search, "Escape");
check(!all(".album-ref").length, "Escape no longer clears the chosen albums");
key(find(".album-open[tabindex='0']"), "Home");
await new Promise((resolve) => setTimeout(resolve, 60));
find(".album-view").click();
check(find(".as-list") && !find(".album-play") && albums().length < 40, "The list did not stay bounded");
const initialHeight = find(".album-item").offsetHeight;
find(".album-sizing button:last-child").click();
check(find(".album-item").offsetHeight > initialHeight, "Larger covers did not resize list rows");
find(".album-sizing button:first-child").click();
find(".album-view").click();
const first = albums()[0];
const firstTitle = find(".album-caption strong").textContent;
find(".album-open").click();
await waitFor(() => !find("[data-shelf]").hidden && find(".shelf-name").textContent === firstTitle, "Fixture album did not open");
find(".shelf-back").click();
await waitFor(() => pane.offsetWidth && albums()[0] === first, "Fixture album lost the grid");
find(".album-order").click();
find(".album-order").click();
check(albums()[0] === first, "Sort did not return to album order");
find(".album-rail button:last-child").click();
const position = pane.scrollTop;
check(position > 0, "Letter index did not jump");
const topAlbum = () => all(".album-strip").find(row => row.offsetTop + row.offsetHeight > pane.scrollTop)?.firstElementChild;
const pinned = topAlbum().dataset.album;
topAlbum().querySelector(".album-select").click();
const tabs = () => all(".library-switch button");
const tabPositions = () => tabs().map(tab => {
  const box = tab.getBoundingClientRect();
  check(box.width > 0 && box.height > 0 && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest("button") === tab,
    "Library switch is unreachable");
  return [box.x, box.y, box.width, box.height];
});
const start = tabPositions();
check(start.length === 2 && start[0][0] < search.getBoundingClientRect().left && tabs()[0].ariaPressed === "true", "Missing upper-left navigation");
find(".album-playlists").click();
await waitFor(() => find('.playlist-browser .tile[data-key="p:saved"]')?.offsetWidth, "Saved is unreachable");
check(JSON.stringify(tabPositions()) === JSON.stringify(start) && tabs()[1].ariaPressed === "true", "Switch moved on Playlists");
find('.playlist-browser .tile[data-key="f:lf1"] .tile-open').click();
check(find(".playlist-browser strong").textContent === "Moods", "Folder did not open");
find(".library-albums").click();
find(".album-playlists").click();
check(find(".playlist-browser strong").textContent === "Moods", "Switching lost the folder");
find(".playlist-browser .album-exit").click();
check(find(".playlist-browser .album-exit").hidden, "Playlist root still shows a back arrow");
find(".library-albums").click();
check(JSON.stringify(tabPositions()) === JSON.stringify(start), "Switch moved on return");
key(tabs()[0], "ArrowRight");
check(document.activeElement === tabs()[1] && tabs()[1].ariaPressed === "true", "Right did not switch to playlists");
key(tabs()[1], "ArrowLeft");
check(document.activeElement === tabs()[0] && tabs()[0].ariaPressed === "true", "Left did not switch back to albums");
check(Math.abs(pane.scrollTop - position) <= 1 && find('.album-select[aria-pressed="true"]')?.closest(".album-item").dataset.album === pinned,
  "Visiting a folder lost the selection or the scroll position");
let priorWidth = 0;
for (const level of [-4, -3, -2, -1, 0, 1, 2]) {
  type(size, String(level));
  const cover = find(".album-art").clientWidth;
  if (level === -4) {
    check((find(".album-sheet").clientWidth < 392 || find(".album-strip").childElementCount > 6) && !find(".album-caption").offsetHeight, "Missing compact cover grid");
    check(find(".album-open").dataset.tip && !find(".album-play"), "Missing album tooltip or stray play button");
  }
  check(cover >= priorWidth, "Increasing the size made the covers smaller");
  priorWidth = cover;
  const pin = find('.album-select[aria-pressed="true"]')?.closest(".album-item");
  check(pin?.dataset.album === pinned && pin.getBoundingClientRect().top < pane.getBoundingClientRect().bottom,
    "Changing density lost the listener's place or selection");
}
check(localStorage.getItem("moondog.albums.size") === "2", "Cover size was not saved");
size.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
check(size.value === "0" && Math.abs(pane.scrollTop - position) <= 1, "Reset failed to restore the default and its row");
find(".album-tray .tool").click();
type(search, "Sunday kitchen");
await waitFor(() => find('.album-results .tile-open')?.offsetWidth, "A playlist was missing from search");
type(search, "Miles Davis");
await waitFor(() => find('.album-results .tile[data-key="artist:miles davis"]')?.offsetWidth && find(".album-results .shelf-open")?.offsetWidth,
  "Search did not include both the artist and the songs");
type(search, "kind of blue");
check(albums().length === 1, "The search did not narrow to an album");
for (const control of all(".album-bar button, .album-bar input")) {
  check(!control.offsetWidth || control.textContent.trim() || control.getAttribute("aria-label"), `A Library control has no name: ${control.className}`);
}
find(".album-open").click();
await waitFor(() => !find("[data-shelf]").hidden && find(".shelf-name").textContent === "Kind of Blue", "Album did not open");
find(".shelf-back").click();
await waitFor(() => pane.offsetWidth && albums().length === 1, "Returning lost the filter");
find(".album-reset").click();
check(Math.abs(position - pane.scrollTop) <= 1, "Clearing search lost the previous row: " + position + " to " + pane.scrollTop);
type(search, "kind of blue");
find(".album-select").click();
type(input, "What connects these two albums?");
type(search, "pink moon");
find(".album-select").click();
const selected = ["album:kind of blue|miles davis", "album:pink moon|nick drake"];
const ref = "albums:" + JSON.stringify(selected);
check(all(".album-ref").length === 2, "Selection did not cross searches");
check(!sent.some((message) => message.type === "library-play"), "Browsing changed playback");
const id = "albums-check";
let request;
window.__harness.onPrompt = (data) => {
  request = data;
  send({ type: "turn", state: "start", id, key: data.key, text: data.text, libraryRef: data.libraryRef });
};
key(input, "Enter");
await waitFor(() => request, "Prompt did not arrive");
check(request.libraryRef === ref && request.text.endsWith("What connects these two albums?"), "Selection changed on send");
const picks = [...selected].reverse();
send({ type: "library-point", id, ids: picks, session: request.session });
await waitFor(() => albums().join() === picks.join(), "The host's order did not reach the browser");
checkSearchPosition();
const text = "Start with Pink Moon.\n\nThen listen to the space between the notes on Kind of Blue.";
send({ type: "text", id, delta: text });
send({ type: "turn", state: "end", id, status: "completed", text });
await waitFor(() => find("[data-library-reply]").textContent.includes("between"), "The longer reply did not reach the composer");
check(pane.offsetWidth && find(".album-tray").hidden, "The reply covered the collection");
type(input, "And the second one?");
await waitFor(() => sent.some((message) => message.type === "draft" && message.libraryLocation?.ref === "albums:" + JSON.stringify(picks)),
  "A follow-up lost the order on screen");
type(input, "");
find(".album-exit").click();
check(search.value === "pink moon" && all(".album-ref").length === 2, "Leaving host picks lost the selection");
check(!find(".album-play"), "Unexpected play button on the sleeve");
find(".album-open").click();
await waitFor(() => !find("[data-shelf]").hidden && find(".shelf-name").textContent === "Pink Moon" && !find(".shelf-play").disabled, "Missing album controls");
check(!sent.some((message) => message.type === "library-play"), "Opening an album started playback");
find(".shelf-play").click();
await waitFor(() => sent.some((message) => message.type === "library-play" && message.playlistId === selected[1]), "Play went to the wrong album");
find(".shelf-back").click();
await waitFor(() => pane.offsetWidth && search.value === "pink moon", "Lost search after playing");
find(".album-reset").click();
find("[data-face-button=conversation]").click();
await waitFor(() => all(".you .mention").length && find("[data-face]").hidden, "No selection in transcript");
all(".you .mention").at(-1).click();
await waitFor(() => pane.offsetWidth && all(".album-ref").length === 2, "Could not reopen the selection");
window.__harness.onPrompt = null;
const draw = find(".album-draw");
const requests = () => sent.filter(msg => msg.type === "prompt" && msg.albumCandidates);
async function pick() {
  const before = requests().length;
  draw.click();
  draw.click();
  await waitFor(() => requests().length > before && !draw.disabled && find(".featured"), "No recommendation");
  check(requests().length === before + 1, "Double click sent twice");
  const data = requests().at(-1);
  check(albums().length && albums().every(id => data.albumCandidates.includes(id)), "Unexpected recommendation");
  return data;
}
const hand = await pick();
check(hand.libraryRef === ref && hand.albumCandidates.length === 2 && selected.every(id => hand.albumCandidates.includes(id)), "Lost manual choices");
find(".album-exit").click();
check(all(".album-ref").length === 2, "Picking changed manual choices");
find(".album-tray .tool").click();
check(find(".album-tray").hidden, "Clear did not release albums");
type(search, "unmatched-sleeve");
check(draw.disabled, "Empty results allowed a pick");
type(search, "Amber");
type(input, "Keep these words");
const scoped = await pick();
check(scoped.libraryRef === "search:Amber" && !scoped.text.includes("Keep these words"), "Pick sent the draft or lost its scope");
check(new Set(scoped.albumCandidates).size === 20 && scoped.albumCandidates.every(id => id.startsWith("album:amber")), "Search sample ignored scope or repeated albums");
check(input.value.endsWith("Keep these words"), "Picking lost the draft");
const firstPicks = albums();
const next = await pick();
check(next.previousAlbums?.join() === firstPicks.join(), "Further lookups lost the previous picks");
check(next.libraryRef === scoped.libraryRef && next.albumCandidates.every(id => id.startsWith("album:amber") && !firstPicks.includes(id)), "Another pick lost the search or repeated the previous answer");
find(".album-exit").click();
check(search.value === "Amber" && input.value.endsWith("Keep these words"), "Back lost search or draft");
type(input, "");
find(".album-reset").click();
const whole = await pick();
check(whole.libraryRef === "library" && !input.value && new Set(whole.albumCandidates).size === 20, "Missing whole library pick");
check(sent.filter(msg => msg.type === "library-play").length === 1, "Pick changed playback");
// A pick that failed is asked for again as the same pick: its albums, which also keep it from starting music.
find(".album-exit").click();
window.__harness.onPrompt = (data) => {
  send({ type: "turn", state: "start", id: `pick-${requests().length}`, key: data.key, text: data.text, libraryRef: data.libraryRef });
  send({ type: "turn", state: "error", id: `pick-${requests().length}`, connection: true });
};
const asked = requests().length;
draw.click();
await waitFor(() => requests().length > asked && find(".reply:last-child .actions .button"), "A failed pick did not offer Try again");
find("[data-face-button=conversation]").click();
find(".reply:last-child .actions .button").click();
await waitFor(() => sent.filter((msg) => msg.type === "prompt").length && requests().length === asked + 2, "Try again lost the albums of the pick");
check(requests().at(-1).albumCandidates.join() === requests().at(-2).albumCandidates.join() && requests().at(-1).libraryRef === requests().at(-2).libraryRef,
  "Try again asked for a different pick");
window.__harness.onPrompt = null;
// A search that names thousands of artists draws the first of them, and more as the keyboard or the page nears the end.
find("[data-face-button=library]").click();
await waitFor(() => search.offsetWidth, "The Library did not come back");
const crowd = Array.from({ length: 4000 }, (_, i) => ({ id: `artist:crowd ${i}`, name: `Crowd ${i}`, count: 2, cover: null }));
type(search, "Crowd");
const artistTiles = () => all(".album-results .tile.round button.tile-open");
// The harness answers a search with the library it holds, so the crowd arrives after that answer.
await waitFor(() => sent.some((msg) => msg.type === "library-search" && msg.query === "Crowd"), "The search was not sent");
await new Promise((resolve) => setTimeout(resolve, 200));
send({ type: "library-collection", ...collectionNow, artists: crowd });
await waitFor(() => artistTiles().length, "No artists were found");
check(artistTiles().length < 300, "Every artist was drawn at once");
const drawn = artistTiles().length;
artistTiles().at(-1).focus();
artistTiles().at(-1).scrollIntoView();
await waitFor(() => artistTiles().length > drawn, "The end of the artists brought no more");
check(artistTiles().length < 600, "Nearing the end drew too many artists");
key(document.activeElement, "ArrowRight");
check(document.activeElement === artistTiles()[drawn], "The keyboard stopped at the artists first drawn");
// An album that joins the wall is printed onto it, and one that was there stays as it is.
type(search, "");
await waitFor(() => albums().length, "The wall did not come back after a search");
await new Promise((resolve) => setTimeout(resolve, 200));
find("[data-face] .album-pane").scrollTop = 0;
push((list) => { list.unshift({ ...list[0], id: "album:joined", name: "\u0000 Joined", cover: null }); });
await waitFor(() => find('[data-album="album:joined"]'), "The new album is not on the wall");
check(all(".joining").map((item) => item.dataset.album).join() === "album:joined", "Only the new album should be printed onto the wall");
// A cover is read at once, though its print hides it, and the print begins when the picture is there.
const covered = collectionNow.albums.find((album) => album.cover);
push((list) => { list.unshift({ ...covered, id: "album:covered", name: "\u0000 Covered" }); });
await waitFor(() => find('[data-album="album:covered"]'), "The album with a cover is not on the wall");
const coveredItem = find('[data-album="album:covered"]');
const picture = coveredItem.querySelector(".album-art img");
check(picture.loading === "eager" && coveredItem.matches(".joining") && (picture.complete || coveredItem.matches(".awaiting")), "The print did not wait for its cover");
await waitFor(() => picture.complete && !coveredItem.matches(".awaiting"), "The print did not begin when its cover was there");
// A folder's albums can come after the word that it has been read, and are printed all the same.
const before = structuredClone(collectionNow.albums);
push((list) => { list.length = 0; });
await waitFor(() => !albums().length, "The wall did not empty");
send({ type: "music-folder-added", name: "Records" });
await waitFor(() => find("[data-notice]").textContent.startsWith("Reading"), "Nothing said that the folder is being read");
send({ type: "music-folders", folders: [{ id: "f", path: "/Users/example/Music/Records", songs: 400, available: true }], scanning: null });
await waitFor(() => find("[data-notice]").textContent === "Records · 400 songs", "The notice still says that the folder is being read");
push((list) => { list.push(...before); });
await waitFor(() => albums().length, "The folder's albums are not on the wall");
check(all(".joining").length === albums().length && albums().length, "The albums of a folder just read were not printed");
return { mounted: albums().length, returned: true, sampled: whole.albumCandidates.length };
