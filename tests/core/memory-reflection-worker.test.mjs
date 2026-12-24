import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { openLocalMemoryStore } from "../../src/memory/local-memory-store.mjs";
import { REFLECTION_CADENCE, runMemoryReflection, runMemoryReflectionIfDue } from "../../src/memory/reflection-worker.mjs";

async function withApplication(callback) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-memory-worker-"));
  const memoryStore = await openLocalMemoryStore({
    databasePath: path.join(root, "memory.sqlite"),
  });
  const application = new MoondogApplication({ memoryStore });
  try {
    return await callback(application);
  } finally {
    application.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("memory worker shows active practices to the reflection agent and commits a new explicit one", async () => {
  await withApplication(async (application) => {
    const seed = application.memoryStore.recordEpisode({
      kind: "dialogue", sourceKind: "turn",
      summary: "Listener: For evening requests, name one quiet song before the others.",
    });
    const seedRun = application.beginMemoryReflection({ provider: "faux", model: "faux-1" });
    application.completeMemoryReflection({
      runId: seedRun.run_id, leaseToken: seedRun.lease_token,
      proposals: [{
        action: "candidate_skill", assertion_mode: "explicit", confidence: 0.95,
        description: "Use for open evening music requests.",
        episode_ids: [seed.episode_id],
        instructions: "Name one quiet song first, then the rest.",
        name: "evening-first-pick", rationale: "The listener stated the order.",
        source_quote: "For evening requests, name one quiet song before the others.",
      }],
    });
    const episode = application.memoryStore.recordEpisode({
      kind: "dialogue", sourceKind: "turn",
      summary: "Listener: When I study, keep vocals out of the first three tracks.",
    });
    const runtimeFactory = async () => ({
      publicStatus: () => ({ state: "configured", provider: "faux", model: "faux-1" }),
      async reflect({ activeSkills }) {
        assert.deepEqual(activeSkills, [{
          name: "evening-first-pick",
          description: "Use for open evening music requests.",
        }]);
        return {
          proposals: [{
            action: "candidate_skill", assertion_mode: "explicit", confidence: 0.96,
            description: "Use when the listener asks for study music.",
            episode_ids: [episode.episode_id],
            instructions: "Keep vocals out of the first three candidate tracks.",
            name: "study-first-three-instrumental", rationale: "The listener stated the rule.",
            source_quote: "When I study, keep vocals out of the first three tracks.",
          }],
        };
      },
    });

    const result = await runMemoryReflection({ application, runtimeFactory });

    assert.equal(result.state, "completed");
    assert.equal(result.counts.promoted_skills, 1);
    assert.deepEqual(
      application.listLearnedSkills().map((skill) => skill.name),
      ["evening-first-pick", "study-first-three-instrumental"],
    );
  });
});

test("memory worker skips runtime creation when there is no work", async () => {
  await withApplication(async (application) => {
    let runtimeCreated = false;
    const result = await runMemoryReflection({
      application,
      runtimeFactory: async () => {
        runtimeCreated = true;
        throw new Error("Runtime should not be created");
      },
    });
    assert.equal(result.state, "no_work");
    assert.equal(runtimeCreated, false);
  });
});

test("memory worker commits a model proposal and advances its checkpoint", async () => {
  await withApplication(async (application) => {
    application.commitCompletedPrompt(
      "Please keep this answer short.",
      "Sure.",
    );
    const runtimeFactory = async () => ({
      publicStatus() {
        return {
          state: "configured",
          provider: "faux",
          model: "faux-1",
        };
      },
      async reflect({ episodes }) {
        return {
          proposals: [
            {
              action: "ignore",
              episode_ids: episodes.map((episode) => episode.episode_id),
              reason: "This synthetic test batch is transient.",
            },
          ],
        };
      },
    });

    const result = await runMemoryReflection({ application, runtimeFactory });

    assert.equal(result.state, "completed");
    assert.equal(result.counts.ignored_episodes, 1);
    assert.equal(application.memoryReflectionStatus().pending_episodes, 0);
  });
});

const ignoring = (runs) => async () => ({
  publicStatus: () => ({ state: "configured", provider: "faux", model: "faux-1" }),
  async reflect({ episodes }) {
    runs.push(episodes.length);
    return { proposals: [{ action: "ignore", episode_ids: episodes.map((episode) => episode.episode_id), reason: "Synthetic." }] };
  },
});

test("the room reflects on its own: a backlog a batch per upkeep, then every few hours, and a failure waits", async () => {
  await withApplication(async (application) => {
    const runs = [];
    const runtimeFactory = ignoring(runs);
    assert.equal((await runMemoryReflectionIfDue({ application, runtimeFactory })).state, "no_work");
    for (let turn = 0; turn < 30; turn += 1) application.commitCompletedPrompt(`Synthetic message ${turn}`, "Sure.");

    const first = await runMemoryReflectionIfDue({ application, runtimeFactory });
    assert.equal(first.state, "completed");
    assert.equal(application.memoryReflectionStatus().last_run.trigger, "schedule");
    const startedAt = Date.parse(application.memoryReflectionStatus().last_run.started_at);
    assert.equal((await runMemoryReflectionIfDue({ application, runtimeFactory, now: startedAt + 60_000 })).state, "waiting");
    // Six left: not a full batch, so the next run waits the longer gap.
    assert.equal((await runMemoryReflectionIfDue({ application, runtimeFactory, now: startedAt + REFLECTION_CADENCE.backlogGapMs })).state, "waiting");
    assert.equal((await runMemoryReflectionIfDue({ application, runtimeFactory, now: startedAt + REFLECTION_CADENCE.gapMs })).state, "completed");
    assert.deepEqual(runs, [24, 6]);

    application.commitCompletedPrompt("One more synthetic message", "Sure.");
    const failing = async () => ({ publicStatus: () => ({ state: "configured", provider: "faux", model: "faux-1" }),
      async reflect() { throw new Error("The memory model request failed."); } });
    const later = Date.now() + 2 * REFLECTION_CADENCE.gapMs;
    await assert.rejects(runMemoryReflectionIfDue({ application, runtimeFactory: failing, now: later }));
    const failedAt = Date.parse(application.memoryReflectionStatus().last_run.started_at);
    assert.equal((await runMemoryReflectionIfDue({ application, runtimeFactory, now: failedAt + REFLECTION_CADENCE.backlogGapMs })).state, "waiting");
  });
});

test("a turn that read Spotify keeps the listener's words for reflection and only counts in place of the reply", async () => {
  await withApplication(async (application) => {
    application.transientSpotifyContext = true;
    application.commitCompletedPrompt("I'm studying for an exam this month. What's playing?", "Fictional Song by Fictional Artist is playing.");
    const turns = application.currentSessionTurns();
    assert.deepEqual(turns.map((turn) => turn.text), ["I'm studying for an exam this month. What's playing?",
      "[Moondog's reply used Spotify data, so memory keeps only this line.]"]);
    const pending = application.pendingMemoryReflection({ limit: 5 });
    assert.equal(pending.length, 1);
    assert.doesNotMatch(JSON.stringify(pending), /Fictional Song|Fictional Artist/u);
    assert.doesNotMatch(JSON.stringify(application.memoryContext("Fictional")), /Fictional Song|Fictional Artist/u);
  });
});
