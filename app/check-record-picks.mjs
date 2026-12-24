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
const picks = () => find(".album-browser");
const inReply = () => find(".reply:last-child .record-picks");
const wall = () => picks()?.offsetWidth && !picks().querySelector(".album-exit").hidden;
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
const prior = search.value;
const sheet = picks();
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
check(sheet === picks(), "The picks replaced the Library");
const long = state === "reply";
const text = long ? "Start with the piano on Blue in Green.\n\nThen listen to the guitar on Pink Moon." : "Start with the piano on Blue in Green.";
send({ type: "turn", id, state: "end", text, status: "completed" });
await waitFor(() => inReply() && find(".reply:last-child .text")?.textContent.includes("Blue in Green"), "The reply lost its records");
const completeRow = (row) => [...row.querySelectorAll(".pick-album")].map(album =>
  album.querySelector(".pick-open") && album.querySelector(".pick-play") ? album.dataset.album : null).join() === ids.join();
check(completeRow(inReply()), "The player refresh removed a reply control");
if (long) {
  await waitFor(() => find("[data-library-reply]").textContent.includes("Pink Moon"), "The longer answer is hidden");
  find("[data-library-reply]").click();
  await waitFor(() => face() === "conversation", "The reply did not open");
  inReply().lastElementChild.click();
  await waitFor(wall, "The reply could not show its records again");
} else {
  check(wall() && find("[data-library-reply]").textContent === text, "A short answer hid the albums");
}
const covers = () => picks().querySelectorAll(".album-open");
search.focus();
key(search, "ArrowDown");
check(document.activeElement === covers()[0], "Down did not reach the first album");
key(document.activeElement, "End");
check(document.activeElement === covers()[ids.length - 1], "End missed the last album");
key(document.activeElement, "Home");
key(document.activeElement, "ArrowRight");
const second = covers()[1];
check(document.activeElement === second, "Right missed the second album");
second.click();
await waitFor(() => find(".shelf-name").textContent === "Pink Moon" && !find("[data-shelf]").hidden, "The album did not open");
check(!plays().length, "Browsing started playback");
find(".shelf-play").click();
await waitFor(() => plays().length, "Play did not reach the core");
check(plays().length === 1 && plays()[0].playlistId === ids[1], "Play chose a different record");
await waitFor(() => find("[data-song]").textContent === "Pink Moon", "The player did not follow the selected album");
find(".shelf-back").click();
await waitFor(wall, "Back lost the records");
check(document.activeElement === covers()[1], "Back lost the album in focus");
check(labels(picks()).join() === ids.join() && completeRow(inReply()), "A playback change damaged the records");
check(find("[data-now] .album").textContent === "Pink Moon", "The player lost the album title");
key(covers()[1], "Escape");
check(!wall() && search.value === prior, "Escape did not restore the Library");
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
