// MOONDOG_HARNESS_STATES=library-face-artist MOONDOG_HARNESS_EVAL=check-artist.mjs npm run harness
const { send, collection } = window.__harness;
const find = (selector) => document.querySelector(selector);
const check = (ok, message) => { if (!ok) throw new Error(message); };
const waitFor = async (read, message) => {
  const until = performance.now() + 5000;
  while (!read()) {
    check(performance.now() < until, message);
    await new Promise((resolve) => setTimeout(resolve, 24));
  }
};
const key = (value) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
const called = () => find(".shelf-name").textContent;
await waitFor(() => called() && !find("[data-shelf]").hidden && document.querySelector(".shelf-row"), "No artist opened");
const artist = called();
const real = collection().albums.find((album) => album.artist === artist);
check(real, "The artist has no album in the harness");
// A long run of albums: one row at first, and only part of the rest once they are asked for.
const many = Array.from({ length: 1500 }, (_, at) => ({ id: `album:run ${at}|${artist.toLowerCase()}`, name: `Run ${at}`, artist, count: 3, cover: null }));
const give = () => send({ type: "library-collection", ...collection(), albums: [real, ...many] });
give();
const tiles = () => [...document.querySelectorAll(".artist-albums .tile-open")];
await waitFor(() => tiles().length > 1, "The artist's albums are missing");
const row = tiles().length;
const top = tiles()[0].getBoundingClientRect().top;
check(tiles().every((tile) => tile.getBoundingClientRect().top === top), "The closed row is more than one row");
const all = find(".artist-albums-all");
check(all.getAttribute("aria-expanded") === "false" && !all.disabled, "The heading does not open the rest");
check(tiles().filter((tile) => tile.tabIndex === 0).length === 1, "The row is more than one Tab stop");
tiles()[0].focus();
key("ArrowRight");
check(document.activeElement === tiles()[1], "Right did not reach the next album");
key("ArrowDown");
check(document.activeElement.matches(".shelf-tracks .shelf-open"), "Down did not go on to the songs");
all.click();
check(tiles().length > row && tiles().length < 300, `Opening the albums drew ${tiles().length} of 1,501`);
const drawn = tiles().length;
tiles()[0].focus();
key("End");
await waitFor(() => tiles().length > drawn, "The end of the albums brought no more");
check(tiles().length < 600, "Nearing the end drew too many albums");
all.click();
check(tiles().length === row, "The heading did not put the albums away");
// An album opened here comes back here, and from here Escape goes on to the library.
tiles()[0].click();
await waitFor(() => called() === real.name, "The album did not open");
check(find(".shelf-back").ariaLabel === artist || find(".shelf-back").dataset.tip === artist, "Back does not name the artist");
check(find(".artist-albums").hidden && find(".shelf-songs").hidden, "An album's page shows the artist's row");
find(".shelf-play").focus();
key("Escape");
await waitFor(() => called() === artist && !find("[data-shelf]").hidden && !find(".artist-albums").hidden, "Escape did not go back to the artist");
key("Escape");
await waitFor(() => find("[data-shelf]").hidden && !find("[data-face]").hidden, "Escape did not go on to the library");
return { row, drawn };
