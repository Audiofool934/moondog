import assert from "node:assert/strict";
import test from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { capabilityText, summaryWithin, withoutRepetition, withPlainChoices } from "../../src/runtime/pi/compact-results.mjs";
import { listCapabilities } from "../../src/core/capability-catalog.mjs";

const track = (index, extra = {}) => ({ track_ref_id: `ref-${index}`, label: `Fictional song ${index}`, artist_credit: "Mara Vale", identity_status: "resolved",
  play_count: 10 + index, engaged_play_count: 10 + index, explicit_skips: 0, ...extra });

test("what every song of a list shares is said once, and what differs stays with its song", () => {
  const value = { tracks: [track(1), track(2)], other: [track(3), track(4, { explicit_skips: 2, engaged_play_count: 1 })], one: [track(5)] };
  const said = withoutRepetition(value);
  assert.deepEqual(said.same_for_all_tracks, { identity_status: "resolved", explicit_skips: 0, engaged_play_count: "same as play_count" });
  // An artist is named with every song, also when it is the same one.
  assert.deepEqual(said.tracks[0], { track_ref_id: "ref-1", label: "Fictional song 1", artist_credit: "Mara Vale", play_count: 11 });
  assert.deepEqual(said.same_for_all_other, { identity_status: "resolved" });
  assert.equal(said.other[1].explicit_skips, 2);
  assert.equal(said.other[1].engaged_play_count, 1);
  assert.deepEqual(said.one, value.one);
});

test("a summary of a very long history is shortened until it fits, keeping the latest years and the first songs", () => {
  const years = Array.from({ length: 40 }, (_, index) => ({ year: 1987 + index, artists: Array.from({ length: 10 }, (_, at) => `Fictional artist ${at}`) }));
  const summary = { limitations: Array.from({ length: 8 }, (_, index) => `Limit ${index}`), coverage: { listening_hours: 5 },
    listening_behavior: { repeat_tracks: Array.from({ length: 10 }, (_, index) => track(index)), history_arc: years } };
  assert.equal(summaryWithin(summary, 100_000).shortened, undefined);
  const short = summaryWithin(summary, 4_000);
  assert.ok(Buffer.byteLength(JSON.stringify(short)) <= 4_000);
  assert.match(short.shortened, /moondog_profile_explore/u);
  assert.equal(short.listening_behavior.history_arc.at(-1).year, 2026);
  assert.equal(short.listening_behavior.repeat_tracks[0].label, "Fictional song 0");
  assert.equal(short.limitations.length, 8);
  assert.deepEqual(short.coverage, summary.coverage);
});

test("the capability list names every capability once, by what it does or why it is not available", () => {
  const capabilities = listCapabilities({});
  const said = capabilityText({ registry_version: "x", capabilities });
  const lines = [...Object.values(said.enabled), ...Object.values(said.unavailable)].flat();
  assert.equal(lines.length, capabilities.length);
  assert.ok(capabilities.some(({ state }) => state !== "enabled"));
  assert.ok(JSON.stringify(said).length < JSON.stringify(capabilities).length / 2);
});

test("a choice between words is one list, and a wrong word is answered with all of them", () => {
  const choice = { anyOf: [{ type: "string", const: "overview" }, { type: "string", const: "history_artists" }], description: "Which part." };
  const mixed = { anyOf: [{ type: "string", const: "all" }, { type: "integer" }] };
  const parameters = withPlainChoices({ type: "object", properties: { section: choice, list: { type: "array", items: choice }, mixed }, additionalProperties: false });
  assert.deepEqual(parameters.properties.section, { type: "string", enum: ["overview", "history_artists"], description: "Which part." });
  assert.deepEqual(parameters.properties.list.items, parameters.properties.section);
  assert.deepEqual(parameters.properties.mixed, mixed);
  const tool = { name: "fictional", parameters };
  assert.deepEqual(validateToolArguments(tool, { name: "fictional", arguments: { section: "overview" } }), { section: "overview" });
  assert.throws(() => validateToolArguments(tool, { name: "fictional", arguments: { section: "artists" } }), /overview.*history_artists/u);
});
