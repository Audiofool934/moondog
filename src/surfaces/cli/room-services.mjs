// What a room is given beside its application and agent: imports, sign-ins, settings and commands. The
// terminal and the window take the same list.
import { randomUUID } from "node:crypto";

import { createFirstRun } from "../../core/first-run.mjs";
import { openInDefaultBrowser } from "../../core/host.mjs";
import { writeLanguagePreference } from "../../i18n/preferences.mjs";
import { readLastfmConfiguration, writeLastfmConfiguration } from "../../integrations/lastfm/settings.mjs";
import { refreshAppleLibraryImport } from "../../profile/apple-library-import.mjs";
import { openListeningHistoryStore, readListeningImportSubject } from "../../profile/listening-history-store.mjs";
import { prepareListeningImport } from "../../profile/local-file-import.mjs";
import { loadDomainServices, loadSpotifyConnection, optionalAppleMusicSubjectId, spotifyResolutionCacheIfConfigured } from "../../runtime/listener-services.mjs";
import { watchRuntimeSettings, writePiRuntimeSelection } from "../../runtime/pi/runtime-settings.mjs";
import { runAuthCommand } from "./auth-command.mjs";
import { runEndpointCommand } from "./endpoint-command.mjs";
import { IMPORT_GUIDE_URLS } from "./import-guides.mjs";
import { runInviteCommand } from "./invite-command.mjs";
import { runListenerProfileCommand, savedProfileActions } from "./listener-profile-command.mjs";
import { runModelRolesCommand } from "./model-roles-command.mjs";
import { runProfileCommand } from "./profile-command.mjs";
import { runSpotifyCommand } from "./spotify-command.mjs";
import { runUpdateCommand } from "./update-command.mjs";
import { runWebCommand } from "./web-command.mjs";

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
export async function syncRecentSpotifyListening({ signal } = {}) {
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

export async function runSpotifySurface(options) {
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

/**
 * services: from createListenerServices, or one client's from its openClient. host: the window, or a client
 * elsewhere; without one the room has this process's own terminal. updater: null where the client updates itself.
 */
export function createRoomServices({ services, runtime, host = null, updater, lyrics }) {
  const { application, webResearch, previewPlayer, localGenerator, generationSetup, modelSettings, toolTrace, environment, openConversation, replaceDomainServices } = services;
  // The history is read in pages here, so that showing the profile next does not hold up every other client.
  const openImported = async () => {
    replaceDomainServices(await loadDomainServices());
    await application.readListeningAhead({ checkReading: false }).catch(() => null);
  };
  return {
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
      await openImported();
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
      const fixed = environment.MOONDOG_PROVIDER !== undefined || environment.MOONDOG_MODEL !== undefined;
      return watchRuntimeSettings({ environment, onChange: (selection, changed) => {
        if (changed === "roles") return void webResearch.refresh().then(() => onChange(selection, changed), () => {});
        if (!fixed) onChange(selection, changed);
      } });
    },
    // The one-time music service and model setup, shared by the terminal and the window.
    firstRun: createFirstRun({ environment }),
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
        await openImported();
      }
      const connection = await loadSpotifyConnection();
      const sameAuthorization = !["login", "logout", "configure"].includes(args[0]);
      services.setSpotifyConnection(connection, { sameAuthorization });
      return output.trim();
    },
  };
}
