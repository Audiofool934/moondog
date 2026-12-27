import assert from "node:assert/strict";
import { test } from "node:test";
import { createAsks } from "../../app/renderer/asks.mjs";

// The window as far as the arm and the On Air button know it, with a clock that moves by hand.
function setup(context, { playing = null } = {}) {
  context.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const before = globalThis.document;
  globalThis.document = { hidden: false, addEventListener() {} };
  context.after(() => { globalThis.document = before; });
  const state = { ready: true, streaming: null, current: "s1", model: { state: "configured" }, generation: { state: "ready" }, onAir: null };
  const sent = [], said = [], pressed = [];
  let now = playing;
  const button = { addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {} };
  const asks = createAsks({ state, t: () => (key) => key, send: (message) => sent.push(message), button, reduced: { matches: true },
    nowPlaying: () => now, can: () => true, control: (action) => pressed.push(action), rest() {}, notice: (text) => said.push(text),
    submit: (words) => { said.push(words); return true; }, streamingTurn: () => null, settle() {}, redraw() { asks.armDown(now); } });
  return { asks, state, sent, said, pressed, play: (song) => { now = song; }, wait: (ms) => context.mock.timers.tick(ms) };
}

test("the arm asks once for a song, waits on the record, and stays down when the music comes", (context) => {
  const { asks, state, said, play } = setup(context);
  asks.setArm();
  asks.setArm();
  assert.deepEqual(said, ["armPrompt"]);
  assert.equal(asks.armDown(null), true);
  state.streaming = "r1";
  asks.answered();
  play({ playing: true });
  assert.equal(asks.armDown({ playing: true }), true);
  // Its wait ended with the music, so a later pause lifts it at once.
  assert.equal(asks.armDown({ playing: false }), false);
});

test("the arm lifts a few seconds after a reply that starts no music", (context) => {
  const { asks, state, wait } = setup(context);
  asks.setArm();
  state.streaming = "r1";
  asks.answered();
  wait(60_000);
  assert.equal(asks.armDown(null), true);
  state.streaming = null;
  assert.equal(asks.armDown(null), true);
  wait(3_000);
  assert.equal(asks.armDown(null), true);
  wait(1_500);
  assert.equal(asks.armDown(null), false);
});

test("with a song loaded the arm only plays or pauses it", (context) => {
  const { asks, said, pressed } = setup(context, { playing: { playing: false } });
  asks.setArm();
  assert.deepEqual([said, pressed], [[], ["toggle"]]);
});

test("a second click on On Air takes the request back with its reply and lifts the arm", (context) => {
  const { asks, state, sent, said } = setup(context);
  asks.toggle();
  assert.deepEqual(said, ["onAirPrompt"]);
  assert.equal(asks.armDown(null), true);
  state.streaming = "r1";
  asks.answered();
  asks.toggle();
  assert.deepEqual(sent, [{ type: "cancel", session: "s1" }]);
  assert.equal(asks.armDown(null), false);
});

test("taking the request back in another conversation leaves that one's reply alone", (context) => {
  const { asks, state, sent } = setup(context);
  asks.toggle();
  state.current = "s2";
  state.streaming = "r2";
  asks.toggle();
  assert.deepEqual(sent, []);
});

test("a click while on the air stops the stream", (context) => {
  const { asks, state, sent } = setup(context);
  state.onAir = { phase: "playing", endsAt: "2026-12-27T00:00:00Z" };
  asks.toggle();
  assert.deepEqual(sent, [{ type: "on-air-stop" }]);
});
