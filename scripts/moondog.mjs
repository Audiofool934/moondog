#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { createApplicationUpdater } from "../src/core/application-update.mjs";
import { openInDefaultBrowser } from "../src/core/host.mjs";
import { runUpdateCommand } from "../src/surfaces/cli/update-command.mjs";
import { MoondogApplication } from "../src/core/moondog-application.mjs";
import { openLocalMemoryStore } from "../src/memory/local-memory-store.mjs";
import { runMemoryReflection } from "../src/memory/reflection-worker.mjs";
import { watchRuntimeSettings, writePiRuntimeSelection } from "../src/runtime/pi/runtime-settings.mjs";
import {
  collectionCoverageLines,
  formatLocalResult,
  formatDemoResult,
  formatLearnedSkill,
  formatLearnedSkills,
  formatMemoryReflection,
  helpText,
  sanitizeTerminalText,
} from "../src/surfaces/cli/format-output.mjs";
import { runAuthCommand } from "../src/surfaces/cli/auth-command.mjs";
import { runEndpointCommand } from "../src/surfaces/cli/endpoint-command.mjs";
import { runInviteCommand } from "../src/surfaces/cli/invite-command.mjs";
import { runDataCommand } from "../src/surfaces/cli/data-command.mjs";
import { runCatalogCommand } from "../src/surfaces/cli/catalog-command.mjs";
import { runProfileCommand } from "../src/surfaces/cli/profile-command.mjs";
import { runListenerProfileCommand, savedProfileActions } from "../src/surfaces/cli/listener-profile-command.mjs";
import { createWebResearch } from "../src/integrations/web/web-research.mjs";
import { runModelRolesCommand } from "../src/surfaces/cli/model-roles-command.mjs";
import { runServeCommand } from "../src/surfaces/cli/serve-command.mjs";
import { runWebCommand } from "../src/surfaces/cli/web-command.mjs";
import { runSpotifyCommand } from "../src/surfaces/cli/spotify-command.mjs";
import { runListenBrainzCommand } from "../src/surfaces/cli/listenbrainz-command.mjs";
import { openListeningHistoryStore, readListeningImportSubject } from "../src/profile/listening-history-store.mjs";
import { prepareListeningImport } from "../src/profile/local-file-import.mjs";
import { refreshAppleLibraryImport } from "../src/profile/apple-library-import.mjs";
import { IMPORT_GUIDE_URLS } from "../src/surfaces/cli/import-guides.mjs";
import { readLastfmConfiguration, writeLastfmConfiguration } from "../src/integrations/lastfm/settings.mjs";
import { runMoondogTui } from "../src/surfaces/cli/tui.mjs";
import { createAppleMusicCatalog } from "../src/integrations/apple-music/catalog.mjs";
import { createWikidataArtistResolver } from "../src/integrations/open-music-similarity/artist-radio.mjs";
import { runMoondogDemo } from "../src/demo/moondog-demo.mjs";
import { writeFictionalSpotifyHistoryArchive } from "../src/demo/fictional-spotify-history.mjs";
import { writeTasteprintArtifact } from "../src/surfaces/html/tasteprint-artifact.mjs";
import {
  persistTasteFromSpotifyArchive,
  projectTasteFromSpotifyArchives,
  projectTasteFromSpotifyArchive,
  SPOTIFY_ARCHIVE_SET_MAXIMUM,
} from "../src/profile/spotify-archive-taste.mjs";
import { deriveArtistReleaseHintsFromSpotifyArchive } from "../src/profile/spotify-archive-catalog-hints.mjs";
import { writeLanguagePreference } from "../src/i18n/preferences.mjs";
import { createFirstRun } from "../src/core/first-run.mjs";
import { createListenerServices, closeSpotifyResolutionCache, loadDomainServices, loadSpotifyConnection, optionalAppleMusicSubjectId, spotifyResolutionCacheIfConfigured } from "../src/runtime/listener-services.mjs";

const localCommands = new Set([
  "status",
  "sources",
  "profile",
  "taste",
  "memory",
  "tools",
  "doctor",
]);

function parseArguments(argv) {
  const values = [...argv];
  const jsonIndex = values.indexOf("--json");
  const json = jsonIndex !== -1;
  if (json) values.splice(jsonIndex, 1);
  const dryRunIndex = values.indexOf("--dry-run");
  const dryRun = dryRunIndex !== -1;
  if (dryRun) values.splice(dryRunIndex, 1);
  const offlineIndex = values.indexOf("--offline");
  const offline = offlineIndex !== -1;
  if (offline) values.splice(offlineIndex, 1);
  const htmlIndex = values.indexOf("--html");
  const html = htmlIndex !== -1;
  if (html) values.splice(htmlIndex, 1);
  const cardIndex = values.indexOf("--card");
  const card = cardIndex !== -1;
  if (card) values.splice(cardIndex, 1);
  const saveIndex = values.indexOf("--save");
  const save = saveIndex !== -1;
  if (save) values.splice(saveIndex, 1);
  const outputIndex = values.indexOf("--output");
  let output = null;
  if (outputIndex !== -1) {
    if (values.lastIndexOf("--output") !== outputIndex) {
      throw new Error("The --output option may be provided only once.");
    }
    output = values[outputIndex + 1];
    if (!output || output.startsWith("--")) {
      throw new Error("The --output option requires a file or directory path.");
    }
    values.splice(outputIndex, 2);
  }
  const fromArchives = [];
  let fromIndex = values.indexOf("--from");
  while (fromIndex !== -1) {
    const archivePath = values[fromIndex + 1];
    if (!archivePath || archivePath.startsWith("--")) {
      throw new Error("The --from option requires a Spotify history ZIP path.");
    }
    fromArchives.push(archivePath);
    values.splice(fromIndex, 2);
    fromIndex = values.indexOf("--from");
  }
  if (fromArchives.length > SPOTIFY_ARCHIVE_SET_MAXIMUM) {
    throw new Error(
      `The --from option may be provided at most ${SPOTIFY_ARCHIVE_SET_MAXIMUM} times.`,
    );
  }
  return {
    command: values[0],
    rest: values.slice(1),
    json,
    dryRun,
    offline,
    html,
    card,
    save,
    output,
    from: fromArchives[0] ?? null,
    fromArchives,
  };
}

async function spotifyRecentSyncContext(args) {
  if (!new Set(["sync-recent", "sync-library", "import-history"]).has(args[0])) return {};
  const recentActivityStore = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    return {
      subjectId: recentActivityStore.localSubjectId({
        ...(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {}),
        create: true,
      }),
      recentActivityStore,
    };
  } catch (error) {
    recentActivityStore.close();
    throw error;
  }
}

// Reads the latest Spotify plays into a listener's existing history. It never starts one:
// a listener who has imported nothing yet still chooses when to begin.
async function syncRecentSpotifyListening({ signal } = {}) {
  const recentActivityStore = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    const subjectId = recentActivityStore.localSubjectId(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {});
    if (!subjectId) return null;
    return await runSpotifyCommand({
      args: ["sync-recent"], json: true, stdout: { write() {} }, signal, recentActivityStore, subjectId,
    });
  } finally {
    recentActivityStore.close();
  }
}

async function runSpotifySurface(options) {
  const syncContext = await spotifyRecentSyncContext(options.args);
  try {
    return await runSpotifyCommand({
      ...options,
      ...syncContext,
    });
  } finally {
    syncContext.recentActivityStore?.close?.();
  }
}

async function runListenBrainzSurface(options) {
  if (options.args[0] !== "import-history") {
    return runListenBrainzCommand(options);
  }
  const historyStore = await openListeningHistoryStore();
  try {
    const appleSubjectId = await optionalAppleMusicSubjectId();
    const subjectId = historyStore.localSubjectId({
      ...(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {}),
      create: true,
    });
    return await runListenBrainzCommand({
      ...options,
      historyStore,
      subjectId,
    });
  } finally {
    historyStore.close();
  }
}

async function prepareTuiHistoryImport(filePath, { recentPage, librarySnapshot, libraryUnavailable, provider, onProgress, signal } = {}) {
  signal?.throwIfAborted();
  const preferredSubjectId = await optionalAppleMusicSubjectId();
  const subjectId = await readListeningImportSubject({ preferredSubjectId: preferredSubjectId ?? undefined }) ?? randomUUID();
  signal?.throwIfAborted();
  return prepareListeningImport({ filePath, subjectId, provider, capturedAt: new Date().toISOString(),
    recentPage, librarySnapshot, libraryUnavailable, onProgress, signal });
}

async function openImportHelp(destination) {
  const url = IMPORT_GUIDE_URLS[destination];
  if (!url) throw new Error("Unknown import guide.");
  await openInDefaultBrowser(url);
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

async function emitTasteprintArtifact(
  profile,
  { output, json, generatedAt, source = null, format = "full" } = {},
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
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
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
    process.stdout.write(`${lines.join("\n")}\n`);
  }
  return result;
}

async function main() {
  const updater = createApplicationUpdater();
  const argv = process.argv.slice(2);
  if (argv.length === 1 && ["--version", "-v"].includes(argv[0])) {
    process.stdout.write(`${await updater.version()}\n`);
    return;
  }
  const installUpdate = async (args) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once("SIGINT", abort);
    process.once("SIGTERM", abort);
    try {
      const result = await runUpdateCommand({ args, updater, signal: controller.signal,
        onProgress: text => process.stdout.write(`${sanitizeTerminalText(text)}\n`) });
      process.stdout.write(`${sanitizeTerminalText(result.text)}\n`);
      if (result.result?.state === "unavailable") process.exitCode = 1;
    } finally {
      process.removeListener("SIGINT", abort);
      process.removeListener("SIGTERM", abort);
    }
  };
  if (argv[0] === "update") { await installUpdate(argv.slice(1)); return; }
  const options = parseArguments(process.argv.slice(2));

  if (options.command === "help" || options.command === "--help" || options.command === "-h") {
    process.stdout.write(`${helpText()}\n`);
    return;
  }

  await updater.assertNotUpdating();

  if (options.command === "serve") {
    // --stop, --now and --status are the command's own.
    await runServeCommand({ args: argv.slice(1), version: await updater.version() });
    return;
  }

  if (options.command === "web") {
    if (options.dryRun || options.offline || options.html || options.card || options.save || options.from || options.output) {
      throw new Error("Usage: moondog web status|search|read [arguments] [--json].");
    }
    const webResearch = await createWebResearch();
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once("SIGINT", abort);
    process.once("SIGTERM", abort);
    try {
      process.stdout.write(`${await runWebCommand({ args: options.rest, webResearch, json: options.json, signal: controller.signal })}\n`);
    } finally {
      process.removeListener("SIGINT", abort);
      process.removeListener("SIGTERM", abort);
      webResearch.close();
    }
    return;
  }

  if (options.command === "demo-history") {
    if (
      options.rest.length > 0 ||
      options.dryRun ||
      options.offline ||
      options.html ||
      options.card ||
      options.save ||
      options.from ||
      !options.output
    ) {
      throw new Error(
        "Usage: moondog demo-history --output <absolute-file.zip> [--json].",
      );
    }
    const result = await writeFictionalSpotifyHistoryArchive({
      outputPath: options.output,
    });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        [
          "Made a fictional Spotify history ZIP.",
          `Archive: ${sanitizeTerminalText(result.archive_path)}`,
          `${result.record_count} plays across ${result.years.join(", ")}.`,
          `SHA-256: ${result.archive_sha256}`,
          "None of your own data was read, and nothing was saved or sent anywhere.",
          "Next: run moondog, type /import, and choose this ZIP under Spotify > Add past listening history.",
        ].join("\n") + "\n",
      );
    }
    return;
  }

  if (options.command === "catalog") {
    if (
      options.dryRun ||
      options.offline ||
      options.html ||
      options.card ||
      options.save ||
      options.output ||
      options.fromArchives.length > 1
    ) {
      throw new Error(
        "Usage: moondog catalog latest-single --artist <name> [--artist-page <Apple Music artist URL> | --known-release <title> | --from <spotify-history.zip>] [--json].",
      );
    }
    const catalog = createAppleMusicCatalog();
    const identityResolver = createWikidataArtistResolver();
    try {
      await runCatalogCommand({
        args: options.rest,
        json: options.json,
        archivePath: options.from ?? undefined,
        deriveArchiveHints: deriveArtistReleaseHintsFromSpotifyArchive,
        catalog,
        identityResolver,
      });
    } finally {
      catalog.close?.();
    }
    return;
  }

  if (options.command === "data") {
    if (
      options.dryRun ||
      options.offline ||
      options.html ||
      options.card ||
      options.save ||
      options.from
    ) {
      throw new Error(
        "Usage: moondog data <inspect|export|reset> --scope <listening|apple|profile>.",
      );
    }
    await runDataCommand({
      args: options.rest,
      json: options.json,
      outputPath: options.output,
    });
    return;
  }

  if (options.command === "profile" && options.rest.length > 0 && !savedProfileActions.has(options.rest[0])) {
    if (
      options.dryRun ||
      options.offline ||
      options.html ||
      options.card ||
      options.save ||
      options.output ||
      options.from
    ) {
      throw new Error(
        "Usage: moondog profile <corrections|correct|retract>.",
      );
    }
    await runProfileCommand({
      args: options.rest,
      json: options.json,
      resolvePreferredSubjectId: optionalAppleMusicSubjectId,
    });
    return;
  }

  if (options.offline && options.command !== "demo") {
    throw new Error("The --offline option is only valid for moondog demo.");
  }

  if (options.html && options.command !== "taste") {
    throw new Error("The --html option is only valid for moondog taste.");
  }

  if (options.card && options.command !== "taste") {
    throw new Error("The --card option is only valid for moondog taste.");
  }

  if (options.html && options.card) {
    throw new Error("Choose either --html or --card for moondog taste, not both.");
  }

  if (options.save && options.command !== "taste") {
    throw new Error("The --save option is only valid for moondog taste.");
  }

  if (options.from && options.command !== "taste") {
    throw new Error("The --from option is only valid for moondog taste.");
  }

  if (options.save && !options.from) {
    throw new Error("The --save option requires --from <spotify-history.zip>.");
  }

  if (options.save && options.fromArchives.length > 1) {
    throw new Error(
      "The two-archive --from path is an in-memory preview. Persist each ZIP with moondog spotify import-history, then run moondog taste --html.",
    );
  }

  if (
    options.output &&
    !(options.command === "taste" && (options.html || options.card))
  ) {
    throw new Error("The --output option requires moondog taste --html or --card.");
  }

  if (options.command === "taste" && options.rest.length > 0) {
    throw new Error(
      "Usage: moondog taste [--from <spotify-history.zip> [--from <spotify-history.zip>] [--save]] [--json] [(--html|--card) [--output <file.html>]].",
    );
  }

  if (options.command === "sources") {
    const [offset = "0", ...extra] = options.rest;
    if (extra.length || !/^\d+$/u.test(offset) || !Number.isSafeInteger(Number(offset))) {
      throw new Error("Usage: moondog sources [offset] [--json].");
    }
  }

  if (options.command === "auth") {
    await runAuthCommand({
      args: options.rest,
      json: options.json,
    });
    return;
  }

  if (options.command === "endpoint") {
    await runEndpointCommand({ args: options.rest, json: options.json });
    return;
  }

  if (options.command === "invite") {
    await runInviteCommand({ args: options.rest, json: options.json });
    return;
  }

  if (options.command === "spotify") {
    await runSpotifySurface({
      args: options.rest,
      json: options.json,
      resolutionCache:
        options.rest[0] === "resolve"
          ? await spotifyResolutionCacheIfConfigured()
          : null,
    });
    return;
  }

  if (options.command === "listenbrainz") {
    if (
      options.dryRun ||
      options.offline ||
      options.html ||
      options.save ||
      options.output ||
      options.from
    ) {
      throw new Error(
        "Usage: moondog listenbrainz import-history <listen-history.json> [--json].",
      );
    }
    await runListenBrainzSurface({
      args: options.rest,
      json: options.json,
    });
    return;
  }

  if (options.command === "demo") {
    if (options.dryRun) {
      throw new Error("The --dry-run option is not valid for moondog demo.");
    }
    if (options.offline && options.rest.length > 0) {
      throw new Error("Usage: moondog demo --offline [--json].");
    }
    const prompt = options.rest.join(" ").trim() || undefined;
    const value = await runMoondogDemo({ prompt, offline: options.offline });
    process.stdout.write(
      `${options.json ? JSON.stringify(value, null, 2) : formatDemoResult(value)}\n`,
    );
    return;
  }

  if (options.command === "skills") {
    const [action, name, ...extra] = options.rest;
    if (!["list", "show", "archive", "restore"].includes(action) ||
        (action === "list" && (name !== undefined || options.dryRun || options.offline)) ||
        (action !== "list" && (typeof name !== "string" || name.length === 0 || extra.length > 0 ||
          options.dryRun || options.offline))) {
      throw new Error("Usage: moondog skills <list|show <name>|archive <name>|restore <name>> [--json].");
    }
    const memoryStore = await openLocalMemoryStore();
    try {
      let value;
      if (action === "list") {
        value = memoryStore.listLearnedSkills();
        process.stdout.write(`${options.json ? JSON.stringify(value, null, 2) : formatLearnedSkills(value)}\n`);
      } else if (action === "show") {
        value = memoryStore.readLearnedSkill(name, { includeArchived: true });
        process.stdout.write(`${options.json ? JSON.stringify(value, null, 2) : formatLearnedSkill(value)}\n`);
      } else if (action === "archive") {
        value = memoryStore.archiveLearnedSkill(name);
        process.stdout.write(`${options.json ? JSON.stringify(value, null, 2) : `Archived learned practice: ${value.name}.\n`}`);
      } else {
        value = memoryStore.restoreLearnedSkill(name);
        process.stdout.write(`${options.json ? JSON.stringify(value, null, 2) : `Restored learned practice: ${value.name}.\n`}`);
      }
    } finally {
      memoryStore.close();
    }
    return;
  }

  if (options.command === "memory" && options.rest[0] === "reflect") {
    if (options.rest.length !== 1) {
      throw new Error("Usage: moondog memory reflect [--dry-run] [--json].");
    }
    const memoryStore = await openLocalMemoryStore();
    const application = new MoondogApplication({ memoryStore });
    try {
      const value = await runMemoryReflection({
        application,
        dryRun: options.dryRun,
      });
      process.stdout.write(
        `${options.json ? JSON.stringify(value, null, 2) : formatMemoryReflection(value)}\n`,
      );
    } finally {
      application.close();
    }
    return;
  }

  if (options.dryRun) {
    throw new Error("The --dry-run option is only valid for memory reflect.");
  }

  if (options.command === "taste" && options.from) {
    const generatedAt = new Date().toISOString();
    let listeningHistoryStore;
    let preview;
    try {
      if (options.save) {
        listeningHistoryStore = await openListeningHistoryStore();
        const appleSubjectId = await optionalAppleMusicSubjectId();
        const subjectId = listeningHistoryStore.localSubjectId({
          ...(appleSubjectId ? { preferredSubjectId: appleSubjectId } : {}),
          create: true,
        });
        preview = await persistTasteFromSpotifyArchive({
          archivePath: options.from,
          subjectId,
          store: listeningHistoryStore,
          capturedAt: generatedAt,
          maxItems: 10,
        });
      } else {
        preview = options.fromArchives.length === 1
          ? await projectTasteFromSpotifyArchive({
              archivePath: options.from,
              capturedAt: generatedAt,
              maxItems: 10,
            })
          : await projectTasteFromSpotifyArchives({
              archivePaths: options.fromArchives,
              capturedAt: generatedAt,
              maxItems: 10,
            });
      }
    } finally {
      listeningHistoryStore?.close?.();
    }
    const profile = {
      ...preview.profile,
      preview_source: preview.source,
    };
    if (options.html || options.card) {
      await emitTasteprintArtifact(profile, {
        output: options.output,
        json: options.json,
        generatedAt,
        source: preview.source,
        format: options.card ? "card" : "full",
      });
    } else {
      process.stdout.write(
        `${options.json ? JSON.stringify(profile, null, 2) : formatLocalResult("taste", profile)}\n`,
      );
    }
    return;
  }

  if (options.command === "profile" && savedProfileActions.has(options.rest[0])) {
    if (options.dryRun || options.offline || options.html || options.card || options.save || options.output || options.from) {
      throw new Error("Usage: moondog profile <build|saved|explain> [--json].");
    }
    const application = new MoondogApplication(await loadDomainServices());
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once("SIGINT", abort);
    try {
      // Saved reads only need the profile domain. The builder connects its own
      // model when new analysis is actually required.
      const stages = { synthesis: "Writing your profile", check: "Checking the draft",
        revision: "Revising after the check", complete: "Saving your profile" };
      let stage;
      await runListenerProfileCommand({ application, args: options.rest, json: options.json,
        signal: controller.signal, onProgress: options.json ? undefined : progress => {
          if (progress.model_retry) {
            process.stderr.write(`Retrying the model, ${progress.model_retry.attempt} of ${progress.model_retry.maxRetries}\n`);
          } else if (progress.phase !== stage) {
            stage = progress.phase;
            process.stderr.write(`${stages[stage] ?? "Building your profile"}\n`);
          }
        } });
    } finally {
      process.removeListener("SIGINT", abort);
      application.close();
    }
    return;
  }

  // The desktop app (app/) stands in for the terminal: it registers its screen and
  // preview player here before the room starts. Without it, nothing changes.
  const host = globalThis[Symbol.for("moondog.host")] ?? null;
  const services = await createListenerServices({ room: !options.command, host, syncRecentPlays: syncRecentSpotifyListening });
  const { application, webResearch, previewPlayer, localGenerator, generationSetup, modelSettings, toolTrace, openConversation, replaceDomainServices } = services;
  let exitRequest;
  try {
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
        });
        return;
      }
      const value = await application.runLocalCommand(
        options.command,
        runtimeStatus,
        options.command === "sources" ? { offset: Number(options.rest[0] ?? 0) } : undefined,
      );
      process.stdout.write(
        `${options.json ? JSON.stringify(value, null, 2) : formatLocalResult(options.command, value)}\n`,
      );
      // A failed required check makes the checkup fail, so scripts can rely on it.
      if (options.command === "doctor" && !value.ok) process.exitCode = 1;
      return;
    }

    if (options.command === "remember") {
      const text = options.rest.join(" ").trim();
      if (!text) throw new Error("Tell me what to remember, like moondog remember no live albums.");
      const value = application.rememberMemory({ text, kind: "fact" });
      process.stdout.write(
        `${options.json ? JSON.stringify(value, null, 2) : `Remembered ${value.memory_id}: ${value.text}`}\n`,
      );
      return;
    }

    if (options.command === "forget") {
      const memoryId = options.rest[0]?.trim();
      if (!memoryId || options.rest.length !== 1) {
        throw new Error("Usage: moondog forget <memory-id>.");
      }
      const value = application.forgetMemory(memoryId);
      process.stdout.write(
        `${options.json ? JSON.stringify(value, null, 2) : value.forgotten ? `Forgot ${memoryId}.` : `I don't have a memory called ${memoryId}.`}\n`,
      );
      return;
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
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(`${sanitizeTerminalText(result.text)}\n`);
      }
      return;
    }

    if (options.command) {
      throw new Error(`Unknown command: ${options.command}`);
    }

    if (!host && (!process.stdin.isTTY || !process.stdout.isTTY)) {
      throw new Error(
        "The listening room needs an interactive terminal. For a quick check without one, try moondog status.",
      );
    }
    const { lyrics } = await services.startRoom();
    // The desktop app draws its own window on this same application and agent.
    exitRequest = await (host?.runRoom ?? runMoondogTui)({
      application,
      runtime,
      toolTrace,
      openConversation,
      terminal: host?.terminal,
      previewPlayer,
      lyrics,
      checkUpdates: options => updater.startupCheck(options),
      runUpdate: (args, options) => runUpdateCommand({ args, updater, deferInstall: true, ...options }),
      prepareImport: prepareTuiHistoryImport,
      prepareRecentImport: async ({ onProgress, signal } = {}) => {
        const recentPage = await runSpotifySurface({ args: ["recent", "--limit", "50"], stdout: { write() {} }, signal });
        let librarySnapshot = null;
        let libraryUnavailable = null;
        try {
          librarySnapshot = await runSpotifySurface({ args: ["library"], stdout: { write() {} }, onProgress, signal });
        } catch (error) {
          // An older recent-plays-only sign-in can still import recent plays.
          if (error?.code !== "spotify_scope_insufficient") throw error;
          libraryUnavailable = "missing_permission";
        }
        return prepareTuiHistoryImport(undefined, { recentPage, librarySnapshot, libraryUnavailable, onProgress, signal });
      },
      openImportHelp,
      // Local generation: what the room shows and the switch the listener turns, in Settings or with /generation.
      generation: localGenerator && {
        status: () => localGenerator.status(),
        check: () => localGenerator.check(),
        save: (settings) => localGenerator.save(settings),
        // Uses an installed model of Moondog's own install.
        use: async (model) => (generationSetup?.status()?.models?.[model]?.state === "ready"
          ? localGenerator.save({ source: "managed", model }) : localGenerator.check()),
        subscribe: (listener) => localGenerator.subscribe(listener),
        // Download, cancel and remove, shared by the window and the terminal.
        setup: generationSetup,
      },
      // The room asks whether a Last.fm key is set, and saves one the listener pastes.
      lastfm: {
        status: async () => {
          const access = await readLastfmConfiguration().catch(() => undefined);
          return { configured: Boolean(access?.apiKey), source: access?.source ?? null };
        },
        save: async (apiKey) => ({ configured: true, source: (await writeLastfmConfiguration(apiKey)).source }),
      },
      saveLanguage: locale => writeLanguagePreference(locale),
      // The service picker and the agent use the same persisted selection, shared by every conversation.
      savePlaybackService: async (service) => {
        const result = await application.selectPlaybackService(service, { strict: false });
        if (result.refused) throw new Error(result.refused);
        return result.selected_service;
      },
      refreshImportedData: async (receipt) => {
        if (receipt?.provider === "apple-music-library") await refreshAppleLibraryImport();
        replaceDomainServices(await loadDomainServices());
      },
      // The window also rebuilds the agent of each conversation it opened. Only a new default is saved;
      // a model chosen for one conversation is built without touching settings.json.
      saveRuntimeSelection: (selection) => writePiRuntimeSelection(selection),
      rebuildRuntime: async (selection, target = application) => {
        // A key saved with /auth, or a Codex sign-in since, takes effect with the new runtime's tools.
        await webResearch.refresh();
        return services.createAgent(target, { selection });
      },
      // The desktop window lists models and signs in here, with no terminal.
      modelSettings,
      // A model chosen or a sign-in made on the other surface. Model variables fix the model at
      // launch, so a saved choice has nothing to change then; a role chosen elsewhere still does.
      watchModelSettings: (onChange) => {
        const fixed = process.env.MOONDOG_PROVIDER !== undefined || process.env.MOONDOG_MODEL !== undefined;
        return watchRuntimeSettings({ environment: process.env, onChange: (selection, changed) => {
          if (changed === "roles") return void webResearch.refresh().then(() => onChange(selection, changed), () => {});
          if (!fixed) onChange(selection, changed);
        } });
      },
      // The one-time music service and model setup, shared by the terminal and the window.
      firstRun: createFirstRun({ environment: process.env }),
      // A host with its own terminal streams takes the sign-in prompts. The
      // desktop window has none and uses modelSettings instead.
      runAuth: (provider, { chatgpt = false } = {}) =>
        runAuthCommand({
          args: ["login", provider, ...(chatgpt ? ["--chatgpt"] : [])],
          ...(host?.terminalStreams && {
            input: host.terminalStreams.input,
            output: host.terminalStreams.output,
            progressOutput: host.terminalStreams.output,
          }),
        }),
      // The terminal adds an endpoint on its own streams, as it signs in; a list or removal prints nothing.
      runEndpoint: (args, { quiet = false } = {}) =>
        runEndpointCommand({
          args,
          ...(quiet ? { output: { write() {} } } : {}),
          ...(host?.terminalStreams && {
            input: host.terminalStreams.input,
            ...(quiet ? {} : { output: host.terminalStreams.output }),
            progressOutput: host.terminalStreams.output,
          }),
        }),
      // The room says what came of an invite code in its own words, so the command prints nothing.
      runInvite: (args) => runInviteCommand({ args, output: { write() {} }, settings: modelSettings }),
      runWeb: (args, options) => runWebCommand({ args, webResearch, ...options }),
      runModelRoles: (args) => runModelRolesCommand({ args: args.map(String), modelSettings, webResearch }),
      runProfileAction: (args) => runProfileCommand({
        args,
        commandPrefix: "/profile",
        resolvePreferredSubjectId: optionalAppleMusicSubjectId,
        output: { write() {} },
      }),
      runProfile: async (args, controls = {}) => {
        const values = [...args];
        const json = values.at(-1) === "--json";
        if (json) values.pop();
        let output = "";
        const command = savedProfileActions.has(values[0]) ? runListenerProfileCommand : runProfileCommand;
        await command({
          application, ...controls,
          args: values,
          json,
          commandPrefix: "/profile",
          resolvePreferredSubjectId: optionalAppleMusicSubjectId,
          output: { write: (value) => { output += String(value); } },
        });
        return json ? `\`\`\`json\n${output.trim()}\n\`\`\`` : output.trim();
      },
      runSpotify: async (args, { signal, stderr } = {}) => {
        let output = "";
        const capture = {
          write(value) {
            output += String(value);
          },
        };
        await runSpotifySurface({
          args,
          signal,
          onPlaybackStarted: application.spotifyPlaybackStarted,
          stdout: capture,
          stderr: stderr ?? (args[0] === "login" ? host?.terminalStreams?.output ?? process.stderr : capture),
          resolutionCache: await spotifyResolutionCacheIfConfigured(),
        });
        if (["import-history", "sync-recent"].includes(args[0])) {
          replaceDomainServices(await loadDomainServices());
        }
        const connection = await loadSpotifyConnection();
        const sameAuthorization = !["login", "logout", "configure"].includes(args[0]);
        services.setSpotifyConnection(connection, { sameAuthorization });
        return output.trim();
      },
    });
  } finally {
    await services.close();
  }
  if (exitRequest?.update) {
    closeSpotifyResolutionCache();
    await installUpdate(["--channel", exitRequest.update.channel]);
  }
}

main()
  .catch((error) => {
    process.stderr.write(`moondog: ${sanitizeTerminalText(error.message)}\n`);
    process.exitCode = error.exitCode ?? 1;
  })
  .finally(() => {
    closeSpotifyResolutionCache();
    // The desktop app closes when its room does.
    globalThis[Symbol.for("moondog.host")]?.closed?.();
  });
