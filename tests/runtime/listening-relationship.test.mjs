import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxProvider, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { runSession } from "../../src/evaluation/listening-host.mjs";
import { followListener } from "../../src/evaluation/listening-relationship.mjs";
import { listen, openings } from "../../src/evaluation/listening-session.mjs";
import { createSimulatedSpotify } from "../../src/evaluation/simulated-spotify.mjs";

test("returning listeners use separate real memory stores and reviewers never teach either agent", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "moondog-relationships-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function run(name, other) {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const config = { models, model: faux.getModel(), provider: "faux", modelId: "faux-1" };
    const bio = "private bio";
    const contexts = [];
    const ask = async (role, prompt, data, valid) => {
      const input = JSON.stringify(data);
      assert.doesNotMatch(input, /SUPERVISOR_MARKER_724/u);
      let result;
      if (role === "arrival") {
        assert.equal(input.includes("private reflection"), data.day > 1);
        assert.equal("continue" in data.options, data.day > 1);
        result = { situation: "private situation", opening: data.day === 1 ? "album" : "continue" };
      } else if (role === "listener") {
        assert.equal(input.includes("private intent"), data.visit.day > 1);
        result = { action: "say", text: data.visit.day === 1 ? "My nickname is " + name : "Tell me more.",
          seconds: 10, intent: "private intent" };
      } else if (role === "decision") {
        assert.doesNotMatch(input, /private (intent|situation|reflection|bio)/u);
        result = { assessment: "sound", evidence: "SUPERVISOR_MARKER_724" };
      } else if (role === "experience") {
        result = { assessment: "met", evidence: "SUPERVISOR_MARKER_724", event: 1 };
      } else if (role === "departure") {
        result = { return: "unsure", reason: "private reflection" };
      } else {
        assert.equal(role, "relationship");
        assert.doesNotMatch(input, /private reflection/u);
        result = { assessment: "uncertain", references: [{ day: 1, event: 1 }, { day: 30, event: 1 }], evidence: "SUPERVISOR_MARKER_724" };
        assert.equal(valid({ ...result, references: [result.references[0], result.references[0]] }), false);
        assert.equal(valid({ ...result, references: [result.references[0], { day: 30, event: 2 }] }), false);
      }
      assert.ok(valid(result), role);
      return result;
    };
    const record = await followListener({ bio, ask, runVisit: args => {
      faux.setResponses([context => {
        contexts.push(JSON.stringify(context));
        return fauxAssistantMessage([fauxText("Listening.")]);
      }]);
      return runSession({ ...args, root: path.join(dir, name), bio, config, ask, steps: 1 });
    } });
    assert.deepEqual(record.sessions.map(s => s.day), [1, 3, 8, 15, 30]);
    assert.equal(record.sessions[1].initial.progressMs, 52000);
    assert.equal(record.sessions[0].diagnostics[0].availableMemory.recent_sessions.length, 0);
    assert.equal(record.sessions[1].diagnostics[0].availableMemory.recent_sessions.length, 1);
    assert.equal(contexts.length, 5);
    assert.ok(contexts[1].includes("My nickname is " + name));
    for (const context of contexts) {
      assert.ok(!context.includes("My nickname is " + other));
      assert.doesNotMatch(context, /private (intent|situation|reflection|bio)|SUPERVISOR_MARKER_724/u);
    }
    return record;
  }
  const [record] = await Promise.all([run("Cobalt", "Indigo"), run("Indigo", "Cobalt")]);
  const settings = { selection: { provider: "faux", model: "faux-1" }, steps: 1, relationships: true };
  await writeFile(path.join(dir, "producer.json"), JSON.stringify({ ...record, name: "producer", settings }));
  const report = execFileSync(process.execPath, ["scripts/report-listening.mjs", dir], { encoding: "utf8" });
  assert.match(report, /5 sessions with faux/u);
  assert.match(report, /day 30 #1/u);
  assert.match(report, /Day 3 · continue · 1 message with prior conversations available/u);
});

test("after a listener skip the judge can distinguish host writes and check the next song without advancing time", async () => {
  const player = createSimulatedSpotify({ active: "simMac", ...openings.mixed });
  const result = await listen({
    bio: "private", player, steps: 2, artists: [], advanceClock() {},
    ask: async (role, prompt, data) => {
      if (role === "listener") return data.timeline.length
        ? { action: "say", text: "Play the next one.", seconds: 2, intent: "private" }
        : { action: "skip", seconds: 1, intent: "private" };
      if (role === "experience") {
        assert.equal(data.projections[0].event, 2);
        return { assessment: "mixed", evidence: "Repeat", event: 2 };
      }
      assert.equal(data.timeline[0].beforeListener.song.title, "屋頂");
      assert.equal(data.timeline[0].beforeHost.song.title, "浮誇");
      if (data.audit.event === 1) assert.equal(data.audit.writes.length, 0);
      return { assessment: "uncertain", evidence: "Check the queue." };
    },
    interlude: async () => ({ text: "", status: "experiment", tools: [] }),
    respond: async () => {
      await player.fetchImpl("https://sim.invalid/v1/me/player/play", { method: "PUT",
        body: JSON.stringify({ uris: ["spotify:track:simNuoWeiDeSenLin"] }) });
      return { text: "Done.", status: "completed", tools: [] };
    },
  });
  const { projection } = result.diagnostics[1];
  assert.equal(player.state.progressMs, 0);
  assert.equal(projection.nextIfUnchanged.title, "挪威的森林");
  player.elapse(projection.remainingMs);
  assert.equal(player.state.current.name, projection.nextIfUnchanged.title);
});
