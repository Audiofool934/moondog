// MOONDOG_HARNESS_STATES=reply,playlist,library-face,library-face-search MOONDOG_HARNESS_EVAL=check-record-picks.mjs npm run harness
const { state, send, sent } = window.__harness;
const find = (selector) => document.querySelector(selector);
const check = (ok, message) => { if (!ok) throw new Error(message); };
const waitFor = async (read, message) => {
  const until = performance.now() + 5000;
  while (!read()) {
    check(performance.now() < until, message);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
const key = (node, value) => node.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
const face = () => find("[data-face-button][aria-selected=true]")?.dataset.faceButton;
const picks = () => find(".composer .record-picks");
const inReply = () => find(".reply:last-child .record-picks");
const wall = () => find(".counter")?.offsetWidth && picks().offsetWidth;
const input = find("[data-input]");
const search = find(".face-search");
const ids = ["album:kind of blue|miles davis", "album:pink moon|nick drake", "album:harvest moon|neil young",
  "album:moondance|van morrison", "album:sticky fingers|the rolling stones"];
const labels = (row) => Array.from(row.querySelectorAll("[data-album]"), (node) => node.dataset.album);
const plays = () => sent.filter((data) => data.type === "library-play");
const ref = { reply: undefined, playlist: "lp1", "library-face": "library", "library-face-search": "search:a" }[state];
await waitFor(() => face() === (ref ? "library" : "conversation") && !find("[data-flip]").hidden, "The room did not open");
if (state === "playlist") await waitFor(() => find(".shelf-name").textContent, "The playlist did not open");
if (state === "library-face-search") await waitFor(() => search.value === "a", "Search did not open");
const sheet = find(".counter");
const selected = () => find(".counter-caption strong")?.textContent;
const prior = selected();
let request;
const id = "picks";
window.__harness.onPrompt = (data) => {
  request = data;
  send({ type: "turn", state: "start", id, key: data.key, text: data.text, libraryRef: data.libraryRef });
};
input.focus();
input.value = "Show me some records for a late train home.";
input.dispatchEvent(new Event("input", { bubbles: true }));
key(input, "Enter");
await waitFor(() => request, "The question did not reach the host");
check(request.libraryRef === ref, "The listener's location changed");
send({ type: "library-point", id, ids, session: request.session });
await waitFor(wall, "The records did not come forward");
check(labels(picks()).join() === ids.join(), "The row lost a record or changed the order");
if (sheet) check(sheet === find(".counter"), "The picks replaced the counter");
check(selected() === "Kind of Blue", "The first pick did not come forward");
if (state === "library-face") {
  const menu = find(".counter-menu");
  const choose = (id) => {
    find(".counter-choice").click();
    menu.querySelector(`[data-view="${id}"]`).click();
  };
  choose("room");
  await waitFor(() => find(".map-cells")?.width > 300 && picks().offsetWidth, "The picks did not reach the listening room");
  const canvas = find(".map-cells");
  check(labels(picks()).join() === ids.join(), "The room lost the order of the picks");
  choose("");
  choose("room");
  check(canvas === find(".map-cells"), "The wall created another canvas");
  choose("");
  check(wall() && sheet === find(".counter") && selected() === "Kind of Blue", "Returning from the room lost the picks");
}
const long = state === "reply";
const text = long ? "Start with the piano on Blue in Green.\n\nThen listen to the guitar on Pink Moon." : "Start with the piano on Blue in Green.";
send({ type: "turn", id, state: "end", text, status: "completed" });
await waitFor(() => inReply() && find(".reply:last-child .text")?.textContent.includes("Blue in Green"), "The reply lost its records");
const completeRow = (row) => [...row.querySelectorAll(".pick-album")].map(album =>
  album.querySelector(".pick-open") && album.querySelector(".pick-play") ? album.dataset.album : null).join() === ids.join();
check(completeRow(inReply()), "The player refresh removed a reply control");
if (long) {
  await waitFor(() => face() === "conversation", "The longer answer is hidden");
  inReply().lastElementChild.click();
  await waitFor(wall, "The reply could not show its records again");
} else {
  check(wall() && find("[data-library-reply]").textContent === text, "A short answer hid the albums");
}
const list = picks().querySelector(".pick-list");
const first = list.querySelector(".pick-open");
const last = list.lastElementChild.querySelector(".pick-open");
await waitFor(() => !picks().querySelector(".pick-next").disabled, "More records are unreachable");
picks().querySelector(".pick-next").click();
await waitFor(() => list.scrollLeft > 1 && !picks().querySelector(".pick-prev").disabled, "The next button did not page through the albums");
picks().querySelector(".pick-prev").click();
await waitFor(() => list.scrollLeft <= 1, "The previous button did not return to the start");
search.focus();
key(search, "ArrowDown");
check(document.activeElement === first, "Down did not reach the first album");
key(first, "End");
await waitFor(() => document.activeElement === last && list.scrollLeft + list.clientWidth >= list.scrollWidth - 1, "The last album is out of sight");
key(last, "Home");
key(first, "ArrowRight");
const second = list.children[1].querySelector(".pick-open");
check(document.activeElement === second, "Right missed the second album");
// Hidden Electron windows update activeElement without delivering focusin.
if (!document.hasFocus()) second.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
check(selected() === "Pink Moon", "The counter did not follow the second pick");
second.click();
await waitFor(() => find(".shelf-name").textContent === "Pink Moon" && !find("[data-shelf]").hidden, "The album did not open");
check(!plays().length, "Browsing started playback");
find(".shelf-back").click();
await waitFor(wall, "Back lost the records");
check(document.activeElement === second, "Back lost the album in focus");
list.children[1].querySelector(".pick-play").click();
await waitFor(() => plays().length, "Play did not reach the core");
check(plays().length === 1 && plays()[0].playlistId === ids[1], "Play chose a different record");
await waitFor(() => find("[data-song]").textContent === "Pink Moon", "The player did not follow the selected album");
check(completeRow(picks()) && completeRow(inReply()), "A playback change damaged the records");
check(find("[data-now] .album").textContent === "Pink Moon", "The player lost the album title");
key(second, "Escape");
check(picks().hidden && document.activeElement === input, "Escape did not dismiss the records");
if (prior) check(selected() === prior, "The counter lost the listener's place");
find('[data-face-button="conversation"]').click();
await waitFor(() => inReply()?.offsetWidth, "The records vanished from the reply");
check(labels(inReply()).join() === ids.join(), "The answer forgot the host's order");
send({ type: "library-point", id, ids: [ids[0]] });
send({ type: "library-point", session: "elsewhere", ids: [ids[0]] });
if (long) {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  await frame();
  await frame();
  check(face() === "conversation" && labels(inReply()).length === ids.length, "A late answer displaced the conversation");
  send({ type: "library-collection", albums: [{ id: ids[1], name: "Pink Moon", artist: "Nick Drake" }], artists: [], songs: 1 });
  await waitFor(() => labels(inReply()).join() === ids[1], "A removed album could still be played");
  window.__harness.setState("reply");
  await waitFor(() => find(".reply:last-child .text") && !inReply(), "A different transcript kept the previous picks");
  send({ type: "session", current: "s1", transcript: [{ role: "user", text: request.text }, { role: "assistant", text, records: ids }] });
  await waitFor(() => inReply()?.offsetWidth && labels(inReply()).length === ids.length, "The transcript did not restore its albums");
} else {
  inReply().lastElementChild.click();
  await waitFor(wall, "Reopening a selection failed");
}
return { from: ref ?? "conversation", records: ids.length, played: plays()[0].playlistId, face: face() };
