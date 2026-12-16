// MOONDOG_HARNESS_STATES=playlist,playlist-saved,library-face-album,library-face-folder,library-face-search,library-face-artist,library-face-made,library-face MOONDOG_HARNESS_EVAL=check-library-conversation.mjs npm run harness
const { state, send } = window.__harness;
const find = (selector) => document.querySelector(selector);
const face = () => find("[data-face-button][aria-selected=true]")?.dataset.faceButton;
const waitFor = async (read, message) => {
  const until = performance.now() + 5000;
  do {
    if (read()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  } while (performance.now() < until);
  throw new Error(message);
};
const check = (ok, message) => { if (!ok) throw new Error(message); };
const refs = {
  playlist: "lp1", "playlist-saved": "saved", "library-face": "library", "library-face-folder": "folder:lf1",
  "library-face-search": "search:a", "library-face-album": "album:", "library-face-artist": "artist:", "library-face-made": "made",
};
const expected = refs[state];
check(expected, `Unexpected check state: ${state}`);
await waitFor(() => face() === "library", "Library did not open");
const switchButton = find('[data-face-button="conversation"]');
const switchBox = switchButton.getBoundingClientRect();
check(document.elementFromPoint(switchBox.x + switchBox.width / 2, switchBox.y + switchBox.height / 2)?.closest("[data-face-button]") === switchButton,
  "The playing song crowded the face switch out of the title bar");
if (["playlist", "playlist-saved", "library-face-album", "library-face-artist", "library-face-made"].includes(state)) {
  await waitFor(() => !find("[data-shelf]").hidden && find(".shelf-name").textContent, "Sleeve did not open");
} else if (state === "library-face-folder") {
  await waitFor(() => find(".face-back"), "Folder did not open");
} else if (state === "library-face-search") {
  await waitFor(() => find(".face-search").value === "a", "Search did not open");
} else if (state === "library-face") {
  await waitFor(() => find(".map-cells")?.width > 300, "The record walls did not open");
  const stage = find(".map"); const tag = find(".map-tag");
  const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  find(".face-search").focus();
  press("ArrowDown");
  await waitFor(() => document.activeElement === stage, "The search field did not lead to the record walls");
  press("ArrowRight");
  await waitFor(() => !tag.hidden && tag.textContent, "The focused sleeve has no label");
  const title = tag.querySelector("strong").textContent;
  for (const step of ["+", "-", "0"]) {
    press(step);
    await new Promise(requestAnimationFrame);
    const box = stage.getBoundingClientRect(); const label = tag.getBoundingClientRect();
    check(!tag.hidden && label.left >= box.left && label.right <= box.right && label.bottom <= box.bottom, "The record label left the room");
    check(tag.querySelector("strong").textContent === title && find(".map-said").textContent.includes(title), "Zoom lost the focused sleeve");
  }
  stage.blur();
}
const prior = [...document.querySelectorAll(".you p")].map((p) => p.textContent);
check(prior.length, "No earlier conversation to check");
let request;
const id = "library-check";
window.__harness.onPrompt = (data) => {
  request = data;
  send({ type: "turn", state: "start", id, key: data.key, text: data.text, libraryRef: data.libraryRef });
};
const action = state === "playlist" || state === "playlist-saved";
const question = action ? "Play this." : "What ties these songs together?";
const input = find("[data-input]");
input.value = question;
input.dispatchEvent(new Event("input", { bubbles: true }));
input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
await waitFor(() => request && !find("[data-library-reply]").hidden, "The host did not answer on the Library");
check(expected.endsWith(":") ? request.libraryRef.startsWith(expected) : request.libraryRef === expected, `Wrong Library reference: ${request.libraryRef}`);
check(request.text.startsWith("@") && request.text.endsWith("\n" + question), "The message lost its visible Library name or the listener's words");
const turns = [...document.querySelectorAll(".you p")].map((p) => p.textContent);
check(prior.every((text) => turns.includes(text)), "Previous conversation disappeared");
const switchTo = async (to) => {
  find(`[data-face-button="${to}"]`).click();
  await waitFor(() => face() === to, `Could not open ${to}`);
};
const manual = state === "library-face-folder";
if (manual) { await switchTo("conversation"); await switchTo("library"); }
const text = action ? "Playing your playlist." : state === "library-face-artist" ? "They share a singer."
  : "They start with a piano figure.\n\nThe drummer takes it up on the next track.";
if (action) send({ type: "activity", id, call: "play", tool: "moondog_collection_play", state: "done" });
send({ type: "text", id, delta: text });
send({ type: "turn", state: "end", id, status: "completed", text });
await waitFor(() => find(".reply:last-child .text")?.textContent.includes(text.split("\n")[0]), "Transcript did not receive the reply");
if (action) {
  const line = find("[data-library-reply]");
  check(face() === "library" && !line.hidden && line.textContent === text, "Action confirmation left the Library");
  if (state === "playlist-saved") {
    line.click();
    await waitFor(() => face() === "conversation", "The confirmation did not open the conversation");
    [...document.querySelectorAll(".you p button.mention")].at(-1).click();
    await waitFor(() => face() === "library" && !find("[data-shelf]").hidden, "The reference did not reopen Saved");
  }
} else if (manual) {
  await new Promise((resolve) => setTimeout(resolve, 450));
  check(face() === "library" && find("[data-library-reply]").hidden, "A late reply overrode the listener's choice");
} else {
  await waitFor(() => face() === "conversation", "The substantive answer stayed hidden in the Library");
}
return { location: request.libraryRef, previousMessages: prior.length, face: face() };
