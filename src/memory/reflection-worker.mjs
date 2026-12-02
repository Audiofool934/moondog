import {
  createConfiguredMemoryAgentRuntime,
  MAX_REFLECTION_EPISODES,
  MEMORY_AGENT_WORKER_VERSION,
} from "../runtime/pi/memory-agent-runtime.mjs";

function reflectionErrorCode(error) {
  const message = String(error?.message ?? "");
  if (/did not submit|exact episode|structured reflection/iu.test(message)) {
    return "model_output_invalid";
  }
  if (/model request failed|provider/iu.test(message)) return "model_failed";
  return "reflection_failed";
}

function offlineRuntimeError(reason) {
  if (reason === "provider_authentication_required") {
    return new Error(
      "The Memory Agent's model needs a sign-in. Run /auth, or moondog auth login <provider>, first.",
    );
  }
  return new Error(
    "The Memory Agent model is offline. Choose a model with /model or configure MOONDOG_PROVIDER and MOONDOG_MODEL.",
  );
}

export async function runMemoryReflection({
  application,
  environment = process.env,
  trigger = "manual",
  dryRun = false,
  runtimeFactory = createConfiguredMemoryAgentRuntime,
  limit = MAX_REFLECTION_EPISODES,
} = {}) {
  if (!application) throw new TypeError("Memory reflection needs an application");

  const pending = application.pendingMemoryReflection({ limit });
  if (pending.length === 0) {
    return {
      state: "no_work",
      examined_episodes: 0,
      message: "No unprocessed memory episodes are ready for reflection.",
    };
  }

  const runtime = await runtimeFactory(environment);
  const runtimeStatus = runtime.publicStatus();
  if (runtimeStatus.state !== "configured") {
    throw offlineRuntimeError(runtimeStatus.reason);
  }

  const run = application.beginMemoryReflection({
    trigger,
    workerVersion: MEMORY_AGENT_WORKER_VERSION,
    provider: runtimeStatus.provider,
    model: runtimeStatus.model,
    limit,
    leaseMs: 15 * 60 * 1_000,
  });
  if (run.state !== "started") {
    return {
      state: run.state,
      ...(run.active_run ? { active_run: run.active_run } : {}),
      examined_episodes: 0,
    };
  }

  try {
    const reflected = await runtime.reflect({
      episodes: run.episodes,
      activeMemories: run.active_memories,
      activeSkills: run.active_skills ?? [],
    });
    return application.completeMemoryReflection({
      runId: run.run_id,
      leaseToken: run.lease_token,
      proposals: reflected.proposals,
      dryRun,
    });
  } catch (error) {
    application.failMemoryReflection(
      run.run_id,
      run.lease_token,
      reflectionErrorCode(error),
    );
    throw error;
  }
}

// The room reflects without being asked, on its listening upkeep. A backlog drains one batch at
// a time, one each upkeep; after that, reflection waits a few hours between runs, and a failed run
// waits as long before the next try.
export const REFLECTION_CADENCE = Object.freeze({ backlogGapMs: 25 * 60_000, gapMs: 6 * 3_600_000 });

/** Reflect on completed conversations when enough time has passed since the last run. */
export async function runMemoryReflectionIfDue({ application, now = Date.now(), ...options } = {}) {
  if (!application?.memoryStore) return { state: "unavailable" };
  const status = application.memoryReflectionStatus();
  if (status.state === "running") return { state: "busy" };
  if (!status.pending_episodes) return { state: "no_work" };
  const last = status.last_run;
  const backlog = status.pending_episodes >= MAX_REFLECTION_EPISODES && last?.status !== "failed";
  const since = now - Date.parse(last?.started_at ?? "");
  if (since < (backlog ? REFLECTION_CADENCE.backlogGapMs : REFLECTION_CADENCE.gapMs)) return { state: "waiting" };
  return runMemoryReflection({ ...options, application, trigger: "schedule" });
}
