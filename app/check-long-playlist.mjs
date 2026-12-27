// MOONDOG_HARNESS_STATES=playlist MOONDOG_HARNESS_EVAL=check-long-playlist.mjs npm run harness
// A collection of 50,000 songs draws only the rows in view, and still scrolls, selects and moves by keyboard as one list.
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
const id = "lp1";
const entries = Array.from({ length: 50_000 }, (_, index) => ({ id: `long-${index}`, kind: "song", title: `Song ${index}`, artist_credit: `Artist ${index % 700}`,
  album: `Album ${index % 4000}`, refs: {} }));
const show = (list) => send({ type: "library-playlist", id, playlist: { id, name: "Everything", origin: "listener", entries: list } });
await waitFor(() => all(".shelf-row").length, "No playlist");
const started = performance.now();
show(entries);
await waitFor(() => find(".shelf-row")?.dataset.id === "long-0", "The long list didn't open");
const took = performance.now() - started;
const pane = find(".shelf-scroll");
const rows = () => all(".shelf-row");
const numberOf = (row) => Number(row.dataset.id.slice(5));
const place = (row) => row.getBoundingClientRect().top - pane.getBoundingClientRect().top;
const press = (key, more = {}) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }));
check(rows().length < 300 && took < 3000, `${rows().length} rows in ${Math.round(took)} ms`);
check(rows()[0].ariaSetSize === "50000" && rows()[0].ariaPosInSet === "1", "A row doesn't say its place in the list");
const height = pane.scrollHeight;
const inView = () => rows().find((row) => place(row) > 200 && place(row) < pane.clientHeight);
const scrollTo = async (top) => { pane.scrollTop = top; await waitFor(inView, `No rows at ${top}`); };
await scrollTo(height / 2);
const middle = inView();
check(pane.scrollHeight === height, "The page changed height while scrolling");
check(rows().length < 300 && Math.abs(numberOf(middle) - 25_000) < 200, "The middle of the list isn't at the middle of the page");

// Each row stands where it would with all of them drawn, so nothing jumps as others come and go.
const pitch = () => (rows().at(-1).getBoundingClientRect().top - rows()[0].getBoundingClientRect().top) / (rows().length - 1);
const origin = () => place(rows()[0]) + pane.scrollTop - numberOf(rows()[0]) * pitch();
const at = origin();
for (const top of [1900, 2100, height / 3, height - 3000]) {
  await scrollTo(top);
  check(Math.abs(origin() - at) < 2, `Rows are ${origin() - at}px off at ${top}`);
}
// Another face and back, the page is where it was.
const before = pane.scrollTop;
const face = async (name) => { find(`[data-face-button="${name}"]`).click(); await waitFor(() => Boolean(find("[data-shelf]").offsetWidth) === (name === "library"), `No ${name}`); };
await face("conversation");
send({ type: "library-playlist", id, playlist: { id, name: "Everything", origin: "listener", entries } });
await face("library");
await waitFor(inView, "No rows after coming back");
check(Math.abs(pane.scrollTop - before) < 2, `Came back to ${pane.scrollTop}, not ${before}`);
await scrollTo(height / 2);

// The arrows go on from the row they were on, though the page has scrolled away from it.
const kept = inView();
kept.querySelector(".shelf-open").focus();
await scrollTo(0);
check(!kept.isConnected && find(".shelf-tracks").contains(document.activeElement), "The keyboard lost the list");
press("ArrowDown");
const next = document.activeElement.closest(".shelf-row");
check(next?.dataset.id === `long-${numberOf(kept) + 1}` && place(next) > 0 && place(next) < pane.clientHeight, "Down didn't go on from the row before");
await scrollTo(1e9);
check(rows().at(-1).dataset.id === "long-49999" && place(rows().at(-1)) < pane.clientHeight, "The list doesn't end with its last song");

// A range reaches past the rows drawn, and Delete removes all of it. The stand-in core then sends its own songs again.
await scrollTo(height / 2);
const first = inView();
first.querySelector(".shelf-open").click();
await scrollTo(height * 0.6);
const last = inView();
last.querySelector(".shelf-open").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
last.querySelector(".shelf-open").focus();
press("Delete");
const sentRemoval = () => sent.findLast((message) => message.type === "library-entries-remove");
await waitFor(sentRemoval, "Delete removed nothing");
const removed = sentRemoval();
const [from, to] = [first, last].map(numberOf);
check(removed.ids.length === to - from + 1 && removed.ids[0] === first.dataset.id, `Removed ${removed.ids.length} of ${to - from + 1}`);

// A short list is drawn whole again.
show(entries.slice(0, 30));
await waitFor(() => rows().length === 30, "The short list isn't whole");
check(!find(".shelf-tracks").style.paddingBlock && !rows()[0].ariaSetSize, "The short list kept the long one's layout");
return "ok";
