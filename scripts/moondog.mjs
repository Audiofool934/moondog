#!/usr/bin/env node

import path from "node:path";

import { createApplicationUpdater } from "../src/core/application-update.mjs";
import { runUpdateCommand } from "../src/surfaces/cli/update-command.mjs";
import { MoondogApplication } from "../src/core/moondog-application.mjs";
import { openLocalMemoryStore } from "../src/memory/local-memory-store.mjs";
import { formatLocalResult, formatDemoResult, helpText, sanitizeTerminalText } from "../src/surfaces/cli/format-output.mjs";
import { runAuthCommand } from "../src/surfaces/cli/auth-command.mjs";
import { runEndpointCommand } from "../src/surfaces/cli/endpoint-command.mjs";
import { runInviteCommand } from "../src/surfaces/cli/invite-command.mjs";
import { runDataCommand } from "../src/surfaces/cli/data-command.mjs";
import { runCatalogCommand } from "../src/surfaces/cli/catalog-command.mjs";
import { runProfileCommand } from "../src/surfaces/cli/profile-command.mjs";
import { runListenerProfileCommand, savedProfileActions } from "../src/surfaces/cli/listener-profile-command.mjs";
import { createWebResearch } from "../src/integrations/web/web-research.mjs";
import { runServeCommand } from "../src/surfaces/cli/serve-command.mjs";
import { serverPaths, usesServer } from "../src/runtime/server/protocol.mjs";
import { createRuntimeClient, stopServer } from "../src/runtime/server/runtime-client.mjs";
import { clientEnvironment } from "../src/runtime/server/client-environment.mjs";
import { runTerminalClient } from "../src/surfaces/cli/terminal-client.mjs";
import { runWebCommand } from "../src/surfaces/cli/web-command.mjs";
import { runListenBrainzCommand } from "../src/surfaces/cli/listenbrainz-command.mjs";
import { openListeningHistoryStore } from "../src/profile/listening-history-store.mjs";
import { runMoondogTui } from "../src/surfaces/cli/tui.mjs";
import { createRoomServices, runSpotifySurface, syncRecentSpotifyListening } from "../src/surfaces/cli/room-services.mjs";
import { checkSharedCommand, emitTasteprintArtifact, isSharedCommand, needsOnlyMemory, runMemoryCommand, runSharedCommand } from "../src/surfaces/cli/shared-commands.mjs";
import { createAppleMusicCatalog } from "../src/integrations/apple-music/catalog.mjs";
import { createWikidataArtistResolver } from "../src/integrations/open-music-similarity/artist-radio.mjs";
import { runMoondogDemo } from "../src/demo/moondog-demo.mjs";
import { writeFictionalSpotifyHistoryArchive } from "../src/demo/fictional-spotify-history.mjs";
import {
  persistTasteFromSpotifyArchive,
  projectTasteFromSpotifyArchives,
  projectTasteFromSpotifyArchive,
  SPOTIFY_ARCHIVE_SET_MAXIMUM,
} from "../src/profile/spotify-archive-taste.mjs";
import { deriveArtistReleaseHintsFromSpotifyArchive } from "../src/profile/spotify-archive-catalog-hints.mjs";
import { createListenerServices, closeSpotifyResolutionCache, loadDomainServices, optionalAppleMusicSubjectId, spotifyResolutionCacheIfConfigured } from "../src/runtime/listener-services.mjs";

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

// A server that nobody uses holds the files an update or a reset replaces. One in use stays, and the update
// or the reset then says that Moondog is open.
async function releaseIdleServer() {
  if (process.platform !== "win32") await stopServer(serverPaths());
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
      if (!args.includes("--check")) await releaseIdleServer();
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
    if (options.rest[0] === "reset") await releaseIdleServer();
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

  checkSharedCommand(options);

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

  if (options.command && !isSharedCommand(options)) throw new Error(`Unknown command: ${options.command}`);
  // The server holds the memory these commands read, so a running one answers them. A question starts one.
  const served = usesServer();
  const connect = async () => createRuntimeClient({ version: await updater.version() });
  if (options.command && process.platform !== "win32") {
    const client = await connect();
    try {
      const answer = await client.command({ options: { ...options, output: options.output && path.resolve(options.output) },
        environment: clientEnvironment() }, { start: served && options.command === "ask" });
      if (answer) {
        process.stdout.write(answer.output);
        process.exitCode = answer.exitCode;
        return;
      }
    } finally { client.close(); }
  }
  if (needsOnlyMemory(options)) {
    const application = new MoondogApplication({ memoryStore: await openLocalMemoryStore() });
    try { process.exitCode = await runMemoryCommand({ options, application }); } finally { application.close(); }
    return;
  }

  // The desktop app (app/) stands in for the terminal: it registers its screen and
  // preview player here before the room starts. Without it, nothing changes.
  const host = globalThis[Symbol.for("moondog.host")] ?? null;
  if (!options.command && !host && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    throw new Error(
      "The listening room needs an interactive terminal. For a quick check without one, try moondog status.",
    );
  }
  if (served && !options.command && !host) {
    const client = await connect();
    let end;
    try {
      end = await runTerminalClient({ client, environment: clientEnvironment(),
        checkUpdates: (options) => updater.startupCheck(options),
        runUpdate: (args, options) => runUpdateCommand({ args, updater, deferInstall: true, ...options }) });
    } catch (error) {
      // A Moondog that keeps its own memory open is here, such as an older app. This one joins it as before the server.
      if (error.code !== "memory_in_use") throw error;
    } finally { client.close(); }
    if (end) {
      process.exitCode = end.exitCode;
      if (end.request?.update) await installUpdate(["--channel", end.request.update.channel]);
      return;
    }
  }
  const services = await createListenerServices({ room: !options.command, host, syncRecentPlays: syncRecentSpotifyListening });
  let exitRequest;
  try {
    if (options.command) {
      process.exitCode = await runSharedCommand({ options, services });
      return;
    }
    const runtime = await services.createAgent();
    const { lyrics } = await services.startRoom();
    // The desktop app draws its own window on this same application and agent.
    exitRequest = await (host?.runRoom ?? runMoondogTui)(createRoomServices({ services, runtime, host, updater, lyrics }));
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
