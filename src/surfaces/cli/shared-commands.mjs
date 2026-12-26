// The one-shot commands that read or write what conversations share: memory, learned practices, the taste
// report and a single question. A running server does them for the command line, because it alone holds the store.
import { runMemoryReflection } from "../../memory/reflection-worker.mjs";
import { writeTasteprintArtifact } from "../html/tasteprint-artifact.mjs";
import { collectionCoverageLines, formatLearnedSkill, formatLearnedSkills, formatLocalResult, formatMemoryReflection, sanitizeTerminalText } from "./format-output.mjs";

const localCommands = new Set(["status", "sources", "profile", "taste", "memory", "tools", "doctor"]);
/** Whether a command, read as the launcher reads it, is one of these. */
export const isSharedCommand = ({ command }) => localCommands.has(command) || ["ask", "remember", "forget", "skills"].includes(command);
/** These need the memory store and nothing else, so on their own they open no music service. */
export const needsOnlyMemory = ({ command, rest }) => command === "skills" || (command === "memory" && rest[0] === "reflect");

export function checkSharedCommand(options) {
  if (options.command === "skills") {
    const [action, name, ...extra] = options.rest;
    if (!["list", "show", "archive", "restore"].includes(action) ||
        (action === "list" && (name !== undefined || options.dryRun || options.offline)) ||
        (action !== "list" && (typeof name !== "string" || name.length === 0 || extra.length > 0 ||
          options.dryRun || options.offline))) {
      throw new Error("Usage: moondog skills <list|show <name>|archive <name>|restore <name>> [--json].");
    }
    return;
  }
  if (options.command === "memory" && options.rest[0] === "reflect") {
    if (options.rest.length !== 1) {
      throw new Error("Usage: moondog memory reflect [--dry-run] [--json].");
    }
  }
  if (options.dryRun && !needsOnlyMemory(options)) {
    throw new Error("The --dry-run option is only valid for memory reflect.");
  }
}

function tasteCoverage(profile) {
  const coverage = profile.coverage ?? {};
  return {
    effective_listening_events: coverage.effective_listening_events ?? null,
    listening_hours: coverage.effective_listening_events === 0 || coverage.events_with_played_duration === 0
      ? null : coverage.listening_hours ?? null,
    distinct_tracks: coverage.listening_tracks ?? null,
    ...(coverage.tracks_observed > 0 ? { apple_library_tracks: coverage.tracks_observed } : {}),
    ...(coverage.collection_tracks > 0 ? { collection_tracks: coverage.collection_tracks } : {}),
    ...(coverage.collection_sources?.length ? { collection_sources: coverage.collection_sources } : {}),
    ...(coverage.profile_evidence_records > 0 ? { profile_evidence_records: coverage.profile_evidence_records } : {}),
  };
}

function tasteSourceLabel(source) {
  if (source?.data_scope === "combined_spotify_history") {
    return "combined Spotify history archives";
  }
  if (source?.data_scope === "lifetime_extended_streaming_history") {
    return "Spotify Extended Streaming History";
  }
  if (source?.data_scope === "past_year_account_data") {
    return "Spotify Account Data";
  }
  return "Spotify history";
}

export async function emitTasteprintArtifact(
  profile,
  { output, json, generatedAt, source = null, format = "full", stdout = process.stdout } = {},
) {
  const artifact = await writeTasteprintArtifact(profile, {
    outputPath: output ?? undefined,
    generatedAt,
    format,
  });
  const result = {
    ...artifact,
    coverage: tasteCoverage(profile),
    ...(source ? { source } : {}),
  };
  if (json) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const { effective_listening_events: plays, distinct_tracks: tracks, listening_hours: hours } = result.coverage;
    const collections = collectionCoverageLines(profile.coverage);
    const counts = [];
    if (plays > 0) {
      counts.push(`${plays.toLocaleString("en-US")} ${plays === 1 ? "play" : "plays"}`);
      if (hours !== null) {
        const amount = hours === 0 && profile.coverage?.events_with_played_duration > 0 ? "<0.1" : hours.toLocaleString("en-US");
        counts.push(`${amount} ${hours === 1 ? "hour" : "hours"}`);
      }
      if (tracks !== null) counts.push(`${tracks.toLocaleString("en-US")} ${tracks === 1 ? "track" : "tracks"}`);
    }
    const lines = [
      format === "card"
        ? "Your recap card is ready."
        : plays === 0 && collections.length ? "Your collection report is ready." : "Your listening report is ready.",
      `Saved to ${artifact.path}`,
      ...(counts.length ? [`Read from ${counts.join(", ")}.`] : []),
      ...collections,
    ];
    if (source?.persistent_import === false) {
      lines.push(
        `From the ${tasteSourceLabel(source)} you chose. Nothing was saved to your profile.`,
      );
    } else if (source?.persistent_import === true) {
      lines.push(
        `The ${tasteSourceLabel(source)} is now saved in your profile.`,
      );
    }
    lines.push(
      "Open it in any browser. It works offline and loads nothing from the internet.",
    );
    if (format === "card") {
      lines.push(
        "Read it over before you share it. Everything on it is about you.",
      );
    }
    stdout.write(`${lines.join("\n")}\n`);
  }
  return result;
}


/** For the commands that need only memory. application carries the store, for reflection. */
export async function runMemoryCommand({ options, application, stdout = process.stdout }) {
  const { memoryStore } = application;
  if (options.command === "skills") {
    const [action, name] = options.rest;
    let value;
    if (action === "list") {
      value = memoryStore.listLearnedSkills();
      stdout.write(`${options.json ? JSON.stringify(value, null, 2) : formatLearnedSkills(value)}\n`);
    } else if (action === "show") {
      value = memoryStore.readLearnedSkill(name, { includeArchived: true });
      stdout.write(`${options.json ? JSON.stringify(value, null, 2) : formatLearnedSkill(value)}\n`);
    } else if (action === "archive") {
      value = memoryStore.archiveLearnedSkill(name);
      stdout.write(`${options.json ? JSON.stringify(value, null, 2) : `Archived learned practice: ${value.name}.\n`}`);
    } else {
      value = memoryStore.restoreLearnedSkill(name);
      stdout.write(`${options.json ? JSON.stringify(value, null, 2) : `Restored learned practice: ${value.name}.\n`}`);
    }
  } else {
    const value = await runMemoryReflection({
      application,
      dryRun: options.dryRun,
    });
    stdout.write(
      `${options.json ? JSON.stringify(value, null, 2) : formatMemoryReflection(value)}\n`,
    );
  }
  return 0;
}

/** Runs one command with these services, and returns its exit code. */
export async function runSharedCommand({ options, services, stdout = process.stdout }) {
  const { application } = services;
  if (needsOnlyMemory(options)) return runMemoryCommand({ options, application, stdout });
  const runtime = await services.createAgent();
  const runtimeStatus = runtime.publicStatus();

  if (localCommands.has(options.command)) {
    if (options.command === "taste" && (options.html || options.card)) {
      const generatedAt = new Date().toISOString();
      const profile = await application.getProfileSummary({ maxItems: 10 });
      await emitTasteprintArtifact(profile, {
        output: options.output,
        json: options.json,
        generatedAt,
        format: options.card ? "card" : "full",
        stdout,
      });
      return 0;
    }
    const value = await application.runLocalCommand(
      options.command,
      runtimeStatus,
      options.command === "sources" ? { offset: Number(options.rest[0] ?? 0) } : undefined,
    );
    stdout.write(
      `${options.json ? JSON.stringify(value, null, 2) : formatLocalResult(options.command, value)}\n`,
    );
    // A failed required check makes the checkup fail, so scripts can rely on it.
    if (options.command === "doctor" && !value.ok) return 1;
    return 0;
  }

  if (options.command === "remember") {
    const text = options.rest.join(" ").trim();
    if (!text) throw new Error("Tell me what to remember, like moondog remember no live albums.");
    const value = application.rememberMemory({ text, kind: "fact" });
    stdout.write(
      `${options.json ? JSON.stringify(value, null, 2) : `Remembered ${value.memory_id}: ${value.text}`}\n`,
    );
    return 0;
  }

  if (options.command === "forget") {
    const memoryId = options.rest[0]?.trim();
    if (!memoryId || options.rest.length !== 1) {
      throw new Error("Usage: moondog forget <memory-id>.");
    }
    const value = application.forgetMemory(memoryId);
    stdout.write(
      `${options.json ? JSON.stringify(value, null, 2) : value.forgotten ? `Forgot ${memoryId}.` : `I don't have a memory called ${memoryId}.`}\n`,
    );
    return 0;
  }

  if (options.command === "ask") {
    const prompt = options.rest.join(" ").trim();
    if (!prompt) throw new Error("Ask me something, like moondog ask \"what should I play tonight?\"");
    if (runtimeStatus.state !== "configured") {
      if (runtimeStatus.reason === "provider_authentication_required") {
        throw new Error(
          `You're not signed in to ${runtimeStatus.provider} yet. Run moondog auth login ${runtimeStatus.provider} first.`,
        );
      }
      throw new Error(
        "No model is connected. Run moondog and use /model, or set MOONDOG_PROVIDER and MOONDOG_MODEL.",
      );
    }
    const result = await runtime.prompt(prompt);
    if (options.json) {
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      stdout.write(`${sanitizeTerminalText(result.text)}\n`);
    }
    return 0;
  }
  throw new Error(`Unknown command: ${options.command}`);
}
