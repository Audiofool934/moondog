import assert from "node:assert/strict";
import test from "node:test";
import { listen, openings, validAction } from "../../src/evaluation/listening-session.mjs";
import { createSimulatedSpotify } from "../../src/evaluation/simulated-spotify.mjs";

test("the simulated clock crosses songs, pauses and ends without fabricating host writes", () => {
  const player = createSimulatedSpotify(openings.album);
  const { state } = player;
  const remaining = state.current.duration_ms - state.progressMs;
  assert.deepEqual(player.elapse(remaining + 900).map(t => t.name), ["Reckoner"]);
  assert.equal(state.current.name, "Nude");
  assert.equal(state.progressMs, 900);
  state.playing = false;
  assert.deepEqual(player.elapse(70000), []);
  assert.equal(state.progressMs, 900);
  state.playing = true;
  assert.deepEqual(player.elapse(900000).map(t => t.name), ["Nude", "Weird Fishes/Arpeggi"]);
  assert.equal(state.current, null);
  assert.equal(state.playing, false);
  assert.deepEqual(state.writes, []);
});

test("a malformed or ambiguous listener action is not counted as silence", () => {
  const act = { intent: "let it finish", action: "wait", seconds: 10 };
  assert.equal(validAction(act), true);
  for (const patch of [{ action: "say" }, { action: "invalid" }, { seconds: -1 }, { seconds: 0 }, { intent: "" }]) {
    assert.equal(validAction({ ...act, ...patch }), false);
  }
});

test("only the experience review sees the private goals and only the host sees its tool calls before review", async () => {
  const player = createSimulatedSpotify(openings.album);
  const actions = [
    { action: "say", seconds: 0, text: "What a song." },
    { action: "skip", seconds: 4 },
    { action: "wait", seconds: 12 },
    { action: "leave", seconds: 0 },
  ];
  const decisions = [];
  let time = 0;
  const session = await listen({
    bio: "private bio", player, artists: [], steps: 8,
    advanceClock: delta => { time += delta; },
    respond: async text => {
      assert.equal(text, "What a song.");
      return { text: "The bass line gets me.", status: "completed", tools: [{ name: "internal_read" }] };
    },
    interlude: async input => {
      assert.doesNotMatch(JSON.stringify(input), /private|internal_read/u);
      return { text: "", status: "experiment", tools: [] };
    },
    ask: async (role, prompt, input, valid) => {
      let result;
      if (role === "listener") {
        assert.doesNotMatch(JSON.stringify(input), /internal_read|assessment/u);
        result = { ...actions.shift(), intent: "private intention" };
      } else if (role === "decision") {
        assert.doesNotMatch(JSON.stringify(input), /private|leave/u);
        decisions.push(input.timeline.length);
        result = { assessment: "sound", evidence: "No interruption." };
      } else {
        assert.equal(role, "experience");
        assert.equal(input.privateGoals.length, 4);
        assert.equal(input.bio, "private bio");
        assert.equal(input.timeline[1].beforeHost.song.title, "Nude");
        assert.doesNotMatch(JSON.stringify(input), /internal_read|assessment/u);
        result = { assessment: "mixed", evidence: "The listener had hoped for more.", event: 2 };
      }
      assert.ok(valid(result));
      return result;
    },
  });
  assert.deepEqual(decisions, [1, 2, 3]);
  assert.equal(time, 16000);
  assert.equal(session.ended, "listener");
  assert.equal(session.experience.assessment, "mixed");
  assert.deepEqual(session.diagnostics.flatMap(turn => turn.writes), []);
  assert.equal(session.timeline[2].reply, "");
});

test("without experimental interludes, waiting never initiates a model turn for the host", async () => {
  const session = await listen({
    bio: "Waiting for the next track", steps: 1, player: createSimulatedSpotify(openings.last), artists: [],
    advanceClock() {}, respond: assert.fail,
    ask: async role => {
      if (role === "listener") return { action: "wait", seconds: 400, intent: "listen" };
      assert.equal(role, "experience");
      return { assessment: "uncertain", evidence: "No response requested.", event: 1 };
    },
  });
  assert.equal(session.ended, "step limit");
  assert.equal(session.timeline[0].beforeHost.playing, false);
  assert.deepEqual(session.decisions, []);
});
