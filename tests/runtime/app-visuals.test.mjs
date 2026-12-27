import assert from "node:assert/strict";
import test from "node:test";
import { MOST, STEPS, adjustable, createVisuals, ownColours } from "../../app/renderer/visuals.mjs";
import { WINDOW_LOCALES, windowStringKeys } from "../../app/strings.mjs";

const storeOf = (first = {}) => { const kept = new Map(Object.entries(first)); return { get: (key) => kept.get(key) ?? null, set: (key, value) => kept.set(key, value) }; };
const ids = (visuals, shown = "record") => visuals.corner(shown).map(({ id }) => id);

test("four visuals stand in the corner at first, and the one a listener already used stays with them", () => {
  assert.deepEqual(ids(createVisuals({ store: storeOf() })), ["record", "hills", "stars", "water"]);
  assert.deepEqual(ids(createVisuals({ store: storeOf(), chosen: "signal" })), ["record", "hills", "stars", "signal", "water"]);
  assert.deepEqual(ids(createVisuals({ store: storeOf(), chosen: "nothing" })), ["record", "hills", "stars", "water"]);
});

test("the corner holds at least one and at most six, shows what is on, and is kept", () => {
  const store = storeOf(), visuals = createVisuals({ store });
  assert.equal(visuals.tick("signal"), null);
  assert.equal(visuals.tick("sleeve"), null);
  const mine = visuals.copy("hills", "My Hills");
  assert.equal(ids(visuals).length, MOST);
  assert.equal(visuals.tick(mine), "full");
  assert.deepEqual(ids(visuals, mine).at(-1), mine, "one on show stands there, ticked or not");
  for (const id of ["record", "hills", "stars", "water", "signal"]) assert.equal(visuals.tick(id), null);
  assert.equal(visuals.tick("sleeve"), "last");
  assert.deepEqual(ids(createVisuals({ store }), "sleeve"), ["sleeve"]);
});

test("an adjusted scene is kept as the listener's own, and Moondog's gets its design back", () => {
  const store = storeOf(), visuals = createVisuals({ store });
  visuals.adjust("hills", { grain: 2, lines: 1.6 });
  assert.equal(visuals.changed("hills"), true);
  const mine = visuals.copy("hills", "My Hills"), again = visuals.copy("hills", "My Hills");
  assert.equal(visuals.changed("hills"), false);
  assert.deepEqual([visuals.get(mine).grain, visuals.get(mine).lines, visuals.get("hills").grain], [2, 1.6, 0]);
  assert.equal(visuals.get(again).name, "My Hills 2");
  visuals.rename(mine, "  Night train ");
  visuals.rename(mine, " ");
  assert.equal(createVisuals({ store }).get(mine).name, "Night train");
  visuals.remove(mine);
  assert.equal(visuals.has(mine), false);
  assert.equal(visuals.copy("record", "My Record"), null, "the record is only ever Moondog's");
});

test("only the steps on offer are taken, from a change and from what was kept", () => {
  const store = storeOf({ "moondog.visuals": JSON.stringify({ corner: ["hills", "hills", "gone", 4], adjusted: { hills: { grain: 40, answer: 9, colour: "strobe", own: "red" }, record: { wear: 7, grain: 2 } },
    own: [{ id: "own-1", kind: "stars", name: "Mine", lines: 50 }, { id: "own-1", kind: "stars", name: "Twice" }, { id: "own-2", kind: "record", name: "Dog" }, null] }) });
  const visuals = createVisuals({ store });
  visuals.adjust("hills", { answer: 1.5, wear: 1 });
  assert.deepEqual(visuals.get("hills"), { wear: 0.6, grain: 0, lines: 1, answer: 1, colour: "album", own: "#C97B4A", id: "hills", kind: "hills", mine: false });
  assert.equal(visuals.get("record").wear, 0.6);
  assert.deepEqual(visuals.all().filter(({ mine }) => mine).map(({ name, lines }) => [name, lines]), [["Mine", 1]]);
  assert.deepEqual(ids(visuals, "hills"), ["hills"]);
  assert.deepEqual(ids(createVisuals({ store: storeOf({ "moondog.visuals": "{" }) })), ["record", "hills", "stars", "water"]);
});

test("a colour of the listener's own can be seen on light and dark", () => {
  for (const hex of ["#000000", "#FFFFFF", "#C97B4A", "#1020FF"]) for (const dark of [false, true]) {
    const colours = ownColours(hex, dark);
    assert.equal(colours.length, 3);
    for (const [r, g, b] of colours) {
      const light = (Math.max(r, g, b) + Math.min(r, g, b)) / 2 / 255;
      assert.ok(dark ? light > 0.55 : light < 0.55, `${hex} ${dark ? "dark" : "light"} ${light}`);
    }
  }
});

test("every step has its words", () => {
  for (const locale of WINDOW_LOCALES) {
    const keys = new Set(windowStringKeys(locale));
    for (const name of new Set(["record", "hills"].flatMap(adjustable))) STEPS[name].forEach((_, at) => assert.ok(keys.has(`visual.${name}`) && keys.has(`visual.${name}.${at}`), `${locale} ${name} ${at}`));
  }
});
