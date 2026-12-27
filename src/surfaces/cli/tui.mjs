import { hasLibraryDraftHeader, libraryDraftLocation, libraryDraftText } from "../../core/library-draft.mjs";
import { createListenerRuntime } from "../../runtime/listener-runtime.mjs";
import { importHistoryStrings } from "../../i18n/import-history.mjs";
import { homedir } from "node:os";
import { basename, resolve, sep } from "node:path";
import { LOCALES, N_, intlLocale, liveScreenTranslator, normalizeLocale, translator } from "../../i18n/index.mjs";
import {
  CombinedAutocompleteProvider,
  Container,
  getCapabilities,
  hyperlink,
  matchesKey,
  ProcessTerminal,
  ScrollView,
  Text,
  truncateToWidth,
  TuiAltScreen,
  visibleWidth,
  VStack,
} from "@earendil-works/pi-tui";

import {
  listPiModels,
  listPiProviders,
} from "../../runtime/pi/model-catalog.mjs";
import { getPublicPiModelCatalog } from "../../runtime/pi/public-model-catalog.mjs";
import { serviceKeyProviders, supportedAuthProviderIds } from "../../runtime/pi/authentication.mjs";
import { EFFORT_LEVELS, EFFORT_SCALE } from "../../runtime/pi/runtime-settings.mjs";
import { runtimeBehindSelection } from "../../runtime/pi/runtime-selection.mjs";
import { MODEL_ROLE_WORDS } from "./model-roles-command.mjs";
import { followChatModel } from "../../runtime/pi/model-roles.mjs";
import { imagesFromText } from "../../runtime/pi/image-input.mjs";
import {
  formatImportReceipt,
  formatLocalResult,
  helpText,
  safeInlineText,
  sanitizeTerminalText,
} from "./format-output.mjs";

import { createMoondogTheme } from "./brand-theme.mjs";
import { SeasonsChart } from "./seasons-chart.mjs";
import { LOGO_MOTION_INTERVAL_MS } from "./terminal-art.mjs";
import { buildTasteProfileModel, readTasteReviewProfile } from "./taste-profile-model.mjs";
import { TasteProfileView } from "./taste-profile-view.mjs";
import { PLAYLIST_FILE } from "../../integrations/local-music/playlist-file.mjs";
import { lyricTrackKey } from "../../core/lyric-profile.mjs";
import { matchLibraryNames } from "../../core/library-names.mjs";
import { draftWithProfileTrack, profileSeedForDraft } from "../../core/profile-discovery-draft.mjs";
import { HistoryImportView } from "./history-import-view.mjs";
import { FirstRunView, neteaseSetupCommand, playbackServiceChoices, playbackServiceName } from "./first-run-view.mjs";
import { IMPORT_GUIDE_URLS } from "./import-guides.mjs";
import { withCommandCompletions } from "./command-completions.mjs";
import {
  AgentWork,
  BrandSurface,
  ListeningEditor,
  ListeningHeader,
  ListeningMenu,
  PrintedMarkdown,
  RecordSleeve,
  homeActions,
  listeningHelp,
  paintBrandLine,
  setBrandText,
} from "./brand-components.mjs";
import { noteProblem } from "../../core/recent-problems.mjs";

// What making a track says in the footer, stage by stage (src/integrations/stable-audio).
const generationStages = { starting: N_("warming up"), reading: N_("reading your taste"), composing: N_("composing"),
  decoding: N_("pressing the record"), writing: N_("saving it") };

// The lines Moondog shows, as a radio host, while the model thinks; the window has the same ones.
export const hostLines = (tr) => [tr("Reading the room"), tr("Checking the request line"), tr("Finding the groove"), tr("Working the decks"),
  tr("Planning the segue"), tr("Mic check"), tr("Riding the faders"), tr("Finding the cue")];

// Why Moondog's own model refused a request, by the code the runtime gives.
const modelRefusals = {
  moondog_invite_invalid: N_("Moondog doesn't know this invite code. Check it and enter it again."),
  moondog_invite_revoked: N_("This invite code is no longer active."),
  moondog_beta_ended: N_("The Moondog model's test period has ended."),
  moondog_daily_allowance_used: N_("You've used today's Moondog allowance. It starts again at midnight, Beijing time."),
  moondog_beta_capacity_reached: N_("The Moondog model is at today's limit for all testers. It starts again at midnight, Beijing time."),
  moondog_rate_limited: N_("Too many requests in a minute. Wait a moment and try again."),
  moondog_request_too_large: N_("The images in this conversation are too large for Moondog's model. Try a smaller copy, or start a new conversation."),
};

// Well above what a listener keeps, so /resume shows every conversation.
const MAX_LISTED_CONVERSATIONS = 5000;

const LAYOUT_NODE = Symbol.for("@earendil-works/pi-tui/layout-node");

/** Full-screen listening room. The conversation scrolls; the header and draft stay put. */
class ListeningRoom extends TuiAltScreen {
  constructor(terminal, { mouse = true } = {}) {
    super(terminal, false, undefined, { mouse, wheelScrollLines: 3 });
    this.passViewportKeys = () => false;
    this.cursorRow = 0;
  }

  extractCursorPosition(lines, height) {
    const position = super.extractCursorPosition(lines, height);
    this.cursorRow = position?.row ?? 0;
    return position;
  }

  handleViewportInput(data) {
    this.onInput?.();
    if (this.passViewportKeys()) return undefined;
    return super.handleViewportInput(data);
  }

  // A terminal that shares its process with others draws and reads keys with its own settings.
  within(work) { return this.terminal.within ? this.terminal.within(work) : work(); }

  start() { this.within(() => super.start()); }

  doRender() { this.within(() => this.drawFrame()); }

  drawFrame() {
    super.doRender();
    if (this.pendingReveal == null || this.conversationVisible?.() === false) return;
    const line = this.pendingReveal;
    this.pendingReveal = null;
    this.revealScroll?.(line);
  }

  captureRenderState() {
    return {
      previousLines: this.previousScreen ?? [],
      previousWidth: this.previousScreenWidth,
      previousHeight: this.previousScreenHeight,
      previousViewportTop: 0,
      hardwareCursorRow: this.cursorRow,
    };
  }
}

const serviceControlNotices = {
  skipped: N_("Skipped on {service}."),
  stopped: N_("Stopped playback on {service}."),
  paused: N_("Paused playback on {service}."),
  idle: N_("Nothing is playing on {service}."),
  no_next: N_("No next track on {service}."),
  unavailable: N_("Playback controls are unavailable for {service}."),
};

const slashCommands = [
  { name: "update", description: N_("Check for or install a Moondog release") },
  { name: "home", description: N_("Back to the record sleeve") },
  { name: "lyrics", description: N_("Your lyric library, or sync more songs") },
  { name: "import", description: N_("Bring in your listening history or library") },
  { name: "theme", description: N_("Paper, charcoal, or your terminal colors") },
  { name: "language", description: N_("The language Moondog replies in") },
  { name: "art", description: N_("Braille, ASCII, or a quiet opening") },
  { name: "motion", description: N_("Turn the animation on or off") },
  { name: "commands", description: N_("Search every command") },
  { name: "status", description: N_("See what's connected and ready") },
  { name: "sources", description: N_("See where your music data comes from") },
  { name: "profile", description: N_("Review, change, or undo your choices") },
  { name: "taste", description: N_("Your listening profile and the evidence behind it") },
  { name: "memory", description: N_("See what Moondog remembers") },
  { name: "tools", description: N_("See which music tools are available") },
  { name: "doctor", description: N_("Check your setup") },
  { name: "model", description: N_("Choose the model Moondog talks through") },
  { name: "effort", description: N_("Choose how hard the model thinks") },
  { name: "auth", description: N_("Sign in to a model or web search service") },
  { name: "endpoint", description: N_("Add a model service by its address") },
  { name: "invite", description: N_("Use an invite code for Moondog's own model") },
  { name: "web", description: N_("Look things up on public music sites") },
  { name: "service", description: N_("Choose where Moondog plays music") },
  { name: "library", description: N_("Your saved songs and playlists") },
  { name: "generation", description: process.platform === "darwin" ? N_("Let Moondog make music on this Mac") : N_("Let Moondog make music on this computer") },
  { name: "onair", description: N_("Go on air: Moondog keeps making music from your taste") },
  { name: "spotify", description: N_("Connect and control Spotify") },
  { name: "skip", description: N_("Skip to the next track") },
  { name: "stop", description: N_("Stop playback or pause Spotify") },
  { name: "reload", description: N_("Reload model settings and sign-ins") },
  { name: "remember", description: N_("Ask Moondog to remember something") },
  { name: "forget", description: N_("Forget one memory by ID") },
  { name: "resume", description: N_("Pick up a saved conversation") },
  { name: "rewind", description: N_("Edit an earlier message in place · Alt+R") },
  { name: "branch", description: N_("Go on from here in a new conversation; this one stays saved") },
  { name: "new", description: N_("Start fresh; this conversation stays saved") },
  { name: "help", description: N_("Commands and shortcuts") },
  { name: "quit", description: N_("Leave Moondog") },
];

// Parse command arguments as text only. Never evaluate shell substitutions.
export function parseTuiArguments(text) {
  const values = [];
  let value = "";
  let quote = null;
  let started = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\" && quote !== "'") {
      const next = text[index + 1];
      if (next === undefined) throw new Error("Incomplete escape in command arguments.");
      if (!quote || next === quote || next === "\\") {
        value += next;
        index += 1;
      } else {
        value += character;
      }
      started = true;
    } else if (quote) {
      if (character === quote && (quote === '"' || /^(?:\s|$)/u.test(text.slice(index + 1)))) quote = null;
      else value += character;
    } else if (!started && (character === '"' || (character === "'" && /'(?:\s|$)/u.test(text.slice(index + 1))))) {
      // A quote opens only at the start of an argument, and a single one only when an apostrophe that
      // ends a word can close it, so the apostrophe in "what's", "'til" or "don't" is text.
      quote = character;
      started = true;
    } else if (/\s/u.test(character)) {
      if (started) values.push(value);
      value = "";
      started = false;
    } else {
      value += character;
      started = true;
    }
  }
  if (quote) throw new Error("Unclosed quote in command arguments.");
  if (started) values.push(value);
  return values;
}

// A path as a listener types or drags it into the terminal: in quotes, or with its spaces escaped.
function typedPath(text) {
  const quoted = /^["']/u.test(text) ? parseTuiArguments(text) : null;
  return quoted?.length === 1 ? quoted[0] : text.replace(/\\(?=[ ()'&])/gu, "");
}

function offlineDraftHint(status, tr) {
  if (status.reason === "provider_authentication_required") return tr("Sign in with `/auth {provider}`.", { provider: status.provider ?? "openai" }).replaceAll("`", "");
  if (status.reason && status.reason !== "model_not_configured") {
    const reason = tr("I can't reach the model (`{reason}`)", { reason: status.reason });
    return `${reason}. ${tr("Type `/model` to pick another, or `/reload` to try again.")}`.replaceAll("`", "");
  }
  return tr("Your request is still here. Press Ctrl+P, then choose /model.");
}

function elapsedTime(startedAt) {
  const seconds = Math.max(0, Math.floor((performance.now() - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m${seconds % 60}s` : `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}

export async function runMoondogTui({
  application,
  runtime,
  terminal = new ProcessTerminal(),
  signalTarget = process,
  rebuildRuntime,
  runAuth,
  runEndpoint,
  runInvite,
  runSpotify,
  runProfile,
  runProfileAction,
  runWeb,
  runModelRoles,
  checkUpdates,
  runUpdate,
  lyrics,
  prepareImport,
  prepareRecentImport,
  refreshImportedData,
  openImportHelp,
  lastfm,
  providers = listPiProviders,
  models = listPiModels,
  refreshModels,
  refreshEndpoints,
  saveLanguage,
  // Hears a model chosen or a sign-in made in the window; see watchRuntimeSettings.
  watchModelSettings,
  // The one-time music service and model setup (src/core/first-run.mjs), shared with the window.
  firstRun,
  // Saves the music service that plays songs; the picker and the agent share it.
  savePlaybackService,
  // The terminal's preview player. The room shows what it plays (subscribe) and
  // gives the listener /skip and /stop.
  previewPlayer,
  // Making music on this Mac with Stable Audio 3: { status, check, save }, or nothing where the room can't play it.
  generation,
  // The replies other clients of this process are giving, which show here as they grow and can be stopped.
  replies = null,
  // For a terminal whose replies outlive it: { signal, interrupt, left(request) }. Aborting signal, or quitting, takes
  // the room off the terminal and calls left; the reply under way then ends by itself, or at once when interrupt aborts.
  leave = null,
  // A saved conversation to open instead of a new one.
  resume = null,
  // How long the home screen's record turns without a key, the pointer or the terminal's focus.
  homeRestMs = 5 * 60_000,
  cwd = process.cwd(),
  environment = process.env,
}) {
  if (providers === listPiProviders && models === listPiModels) {
    const catalog = await getPublicPiModelCatalog(environment);
    providers = () => catalog.providers();
    models = id => catalog.models(id);
    refreshModels ??= options => catalog.refresh(options);
    refreshEndpoints ??= () => catalog.readEndpoints();
  }
  // Screen text follows the listener's language and switches with /language.
  const tr = liveScreenTranslator(() => application.locale);
  // Import text follows the screen's language, so one screen is never two; Traditional Chinese keeps its own script.
  const importLocale = () => application.locale === "zh-Hant" ? "zh-Hant" : tr.locale;
  // A terminal that shares its process takes these settings over whenever its turn to draw comes.
  if (terminal.onEnter) terminal.onEnter(() => setBrandText(tr)); else setBrandText(tr);
  // A terminal can control the selected music service even without a local preview player.
  const previewControls = typeof previewPlayer?.subscribe === "function" &&
    typeof previewPlayer.skip === "function" && typeof previewPlayer.stop === "function";
  const selectedControls = typeof application.controlSelectedPlayback === "function";
  const transportControls = previewControls || selectedControls;
  // /onair needs both: the room's own player and music making here.
  const onAirControls = previewControls && typeof generation?.save === "function";
  const commands = slashCommands.filter(({ name }) => (transportControls || !["skip", "stop"].includes(name)) &&
    (name !== "generation" || typeof generation?.save === "function") && (name !== "onair" || onAirControls) &&
    (name !== "library" || application.libraryReady?.() === true));
  const localizedCommands = commands.map(({ name, description }) => ({ name, get description() { return tr.marked(description); } }));
  let activeRuntime = runtime;
  let resumed = false;
  if (resume) try { application.resumeSession(resume); resumed = true; } catch { /* It was deleted, or never held a message. */ }
  if (resumed) activeRuntime.restoreSession(); else { application.startNewSession?.("tui_start"); activeRuntime.reset(); }
  let runtimeStatus = activeRuntime.publicStatus();
  // The reply under way and the messages waiting behind it, saved with their conversation. Slash commands
  // wait in the same line, so the terminal starts each one itself.
  const room = createListenerRuntime({ application, agent: runtime, commands: true, autoStart: false, maxSessions: 1, replies });
  const waiting = () => room.waitingOf(room.sessionOf(room.slots[0]));
  // Read before the room opens, so a first launch opens on the first run rather than the sleeve.
  const firstRunAtLaunch = firstRun ? await firstRun.state({ modelReady: runtimeStatus.state === "configured" }).catch(() => null) : null;
  const sourceStatusTask = Promise.resolve().then(() => application.sourceStatus?.()).then(
    () => null,
    (error) => error,
  );
  let theme = createMoondogTheme({ environment });
  const getTheme = () => theme;
  const color = (name) => (text) => theme[name](text);
  // Status stays black and white; prism colors mark only success, caution, and failure.
  const success = color("success");
  const warning = color("warning");
  const failure = color("error");
  const dim = color("muted");
  const bold = color("bold");
  const selectListTheme = Object.fromEntries(
    Object.keys(theme.selectListTheme).map((key) => [key, (text) => theme.selectListTheme[key](text)]),
  );
  const editorTheme = { borderColor: color("line"), selectList: selectListTheme };
  const markdownTheme = Object.fromEntries(
    Object.keys(theme.markdownTheme).map((key) => [key, (text) => theme.markdownTheme[key](text)]),
  );
  const textStyle = { color: color("text") };
  const tui = new ListeningRoom(terminal, { mouse: environment.TERM !== "dumb" });
  if (theme.plain) tui.setShowHardwareCursor(true);
  const transcript = new Container();
  let homeVisible = true;
  let conversationTitle = "";
  let profileView = null;
  let importView = null;
  // The first run asks once for a music service, then a model; see openFirstRun. Its note says what
  // the last choice did, and its setup shows how to install NetEase's player when it was chosen early.
  let firstRunView = null;
  let firstRunSteps = 0;
  let firstRunNote = null;
  let firstRunSetup = null;
  let firstRunTicket = 0;
  // The skip being saved, which the room waits for before it closes.
  let firstRunSaving = null;
  let stopWatchingFirstRun = null;
  let importPage = "start";
  let importReturnHome = false;
  let preparedImport = null;
  let importReadController = null;
  let importSave = null;
  let importNeedsRefresh = false;
  let importOrigin = "file";
  let importProvider = null;
  let importFileReturn = "start";
  let importAuthController = null;
  // Reading Last.fm can take minutes, so Esc can stop it; the access state says whether a key is set.
  let lastfmAccess = null;
  let profileReturnHome = false;
  let profileSnapshot = null;
  let profileNeedsRefresh = false;
  let profileDiscoveryDraft = null;
  let savedPending = { draft: "" };
  let libraryLocation = null;
  let homeFocused = false;
  let homeSelected = 0;
  let busy = false;
  // A model chosen or a sign-in made in the window while a turn ran here; it applies once the turn ends.
  let modelChangedElsewhere = false;
  let modelAskedFor = null;
  // A reply another Moondog window or terminal is writing in this conversation: { id, response, text }.
  let elsewhere = null;
  let watchTimer = null;
  let activeSubmission = null;
  let rewindPending = false;
  let queuePaused = false;
  // The conversation whose last reply failed here. Its waiting messages stay until one ends well, as in the
  // window, so a model out of reach doesn't fail them one by one.
  let failedIn = null;
  const queueHeld = () => failedIn !== null && failedIn.session === sessionId() && waiting().length > 0;
  // A message the desktop queued with images, which were lost when it closed, stays until it is taken back.
  const imagesLost = (input) => input.missingImages.length > 0;
  const queuedLineCount = () => waiting().length === 0
    ? 0
    : Math.min(waiting().length, 4) + (waiting().length > 4 ? 1 : 0);
  // The preview now playing sits on its own line above the draft.
  let nowPlaying = null;
  // Moondog's stream as the core shows it: null, or { phase, started_at, ends_at, tracks_made }.
  let onAir = application.streamView?.() ?? null;
  // Between two of the stream's tracks nothing plays, and the line says the next one is being made.
  const dryGap = () => !nowPlaying && onAir?.phase === "waiting";
  const nowPlayingRows = () => ((nowPlaying || dryGap()) && !profileView && !importView && !firstRunView ? 1 : 0);
  // Stable Audio 3's setup as the core shows it, here or from the window; a running download has its own line too.
  let setupStatus = null;
  const downloading = () => setupStatus?.job && !setupStatus.job.error ? setupStatus.job : null;
  const downloadRows = () => (downloading() && !profileView && !importView && !firstRunView ? 1 : 0);
  // When the stream ends at the latest, as a clock time: an upper bound, so never a countdown. The clock
  // follows the screen's language, as the words around it do.
  const onAirUntil = () => {
    const ends = new Date(onAir?.ends_at);
    let time;
    try { time = new Intl.DateTimeFormat(intlLocale(tr.locale), { hour: "numeric", minute: "2-digit" }).format(ends); }
    catch { time = ends.toTimeString().slice(0, 5); }
    return tr("on air until {time}", { time });
  };
  let cancelWork = null;
  let cancellationRequested = false;
  let workStartedAt = 0;
  let indicator = null;
  let homeMotion = null;
  let lastInput = performance.now();
  let lyricController = null;
  let lyricTask = Promise.resolve();
  let homeLyric = null;
  let homeLyricSeeds = null;
  let lyricSubject = null;
  let lyricError = null;
  let motionEnabled = environment.MOONDOG_MOTION !== "off";
  let phase = 0;
  let footerText = tr("Ready.");
  let updateNotice = "";
  let exitRequest;
  const updateCheckController = new AbortController();
  let footerColor = dim;
  let localCommandController = null;
  let profileBuildStarted = false;
  let startAttempted = false;
  let cleanedUp = false;
  let resolveStopped;
  const stoppedPromise = new Promise((resolve) => { resolveStopped = resolve; });
  const editor = new ListeningEditor(tui, editorTheme, getTheme, () => ({ busy, homeVisible, homeFocused, libraryLabel: libraryLocation?.label }));
  let composingDraft = false;
  editor.onChange = (text) => { composingDraft = Boolean(text); };
  const recallBySession = new Map();
  const sessionId = () => application.ensureMemorySession?.()?.session_id ?? null;
  const storeRecall = () => {
    const id = sessionId();
    if (id) recallBySession.set(id, editor.recallEntries());
  };
  const recallFromTurns = () => {
    const turns = application.currentConversationTurns?.({ limit: 100 }) ?? application.currentSessionTurns?.({ limit: 100 }) ?? [];
    const history = [];
    for (let index = turns.length - 1; index >= 0 && history.length < 100; index -= 1) {
      const turn = turns[index];
      if (turn?.role !== "user" || typeof turn.text !== "string") continue;
      const text = turn.text.trim();
      if (!text || history.at(-1) === text) continue;
      history.push(text);
    }
    return history;
  };
  const installRecall = (id, entries) => {
    const history = editor.replaceRecall(entries);
    if (id) recallBySession.set(id, history);
  };
  const sleeve = new RecordSleeve({ terminal, getTheme, environment, getState: () => ({
    focused: homeFocused, selected: homeSelected, motionEnabled,
    editorRows: (editor.rowCount || 3) + queuedLineCount() + nowPlayingRows() + downloadRows(),
  }), getNextLyric: () => {
    try {
      homeLyric = homeLyricSeeds ? lyrics.selectHome(homeLyricSeeds) : null;
    } catch (error) {
      lyricError = sanitizeTerminalText(error.message);
    }
    return homeLyric?.text ?? null;
  } });
  const updateHomeLyrics = ({ sync = true, signal } = {}) => {
    if (!lyrics || typeof application.getLyricSeeds !== "function" || cleanedUp) return Promise.resolve();
    lyricController?.abort();
    const controller = new AbortController();
    lyricController = controller;
    const taskSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    // Serialize replacements so a profile change cannot leave an old fetch writing afterward.
    lyricTask = lyricTask.then(async () => {
      taskSignal.throwIfAborted();
      const seeds = await application.getLyricSeeds();
      taskSignal.throwIfAborted();
      homeLyricSeeds = seeds;
      if (lyricSubject !== seeds.subjectId || (homeLyric && !seeds.tracks.some((track) => lyricTrackKey(track) === homeLyric.trackKey))) {
        homeLyric = null;
        sleeve.setLyric(null);
      }
      lyricSubject = seeds.subjectId;
      const chooseCached = () => {
        if (taskSignal.aborted || cleanedUp || homeLyric) return;
        homeLyric = lyrics.selectHome(seeds);
        if (homeLyric) { sleeve.setLyric(homeLyric.text); tui.requestRender(); }
      };
      chooseCached();
      lyricError = null;
      if (sync) await lyrics.refresh(seeds, { signal: taskSignal, onUpdate: chooseCached });
    }).catch((error) => {
      if (!taskSignal.aborted) lyricError = sanitizeTerminalText(error.message);
    });
    return lyricTask;
  };
  const header = new ListeningHeader(getTheme, () => ({
    profileReady: application.profileServicesReady?.() ?? false,
    modelReady: runtimeStatus.state === "configured",
    provider: runtimeStatus.provider,
    model: runtimeStatus.model,
    effort: runtimeStatus.thinking_level,
    spotifyReady: application.spotifyReady?.() ?? false,
    place: homeVisible ? "" : conversationTitle,
  }));
  const renderHeader = () => { header.invalidate(); tui.requestRender(); };
  const synchronizeHomeMotion = () => {
    const shouldRun = startAttempted && !cleanedUp && motionEnabled && !theme.plain &&
      !busy && !profileView && !importView && !firstRunView && homeVisible && !homeFocused && !tui.hasOverlay() && !editor.getText() && sleeve.canAnimate &&
      performance.now() - lastInput < homeRestMs;
    if (!shouldRun) {
      clearInterval(homeMotion);
      homeMotion = null;
    } else if (!homeMotion) {
      homeMotion = setInterval(() => { sleeve.advance(); tui.requestRender(); }, LOGO_MOTION_INTERVAL_MS);
      homeMotion.unref?.();
    }
  };
  // A terminal left open for days draws nothing until someone is back at it.
  tui.onInput = () => {
    lastInput = performance.now();
    if (!homeMotion && homeVisible) synchronizeHomeMotion();
  };
  const conversation = new BrandSurface(transcript, getTheme);
  const transcriptPane = {
    invalidate() { conversation.invalidate(); },
    render(width) {
      const lines = conversation.render(width);
      const footerRows = terminal.rows >= 20 ? 2 : 1;
      const bodyRows = Math.max(1, terminal.rows - 2 - footerRows - queuedLineCount() - nowPlayingRows() - downloadRows() - (editor.rowCount || 3));
      while (lines.length < bodyRows) lines.push(paintBrandLine("", width, theme));
      return lines;
    },
  };
  const transcriptScroll = new ScrollView(transcriptPane, {
    follow: "end",
    primary: true,
    scrollbar: "auto",
    scrollbarStyle: (text) => getTheme().line(text),
  });
  const stage = {
    invalidate() {
      sleeve.invalidate();
      transcript.invalidate();
      profileView?.invalidate();
      importView?.invalidate();
      firstRunView?.invalidate();
    },
    render(width) {
      // Measure the draft before the sleeve asks, so one frame uses the real height.
      if (!profileView && !importView && !firstRunView) editor.rowCount = editor.render(width).length;
      const lines = firstRunView ? firstRunView.render(width) : importView ? importView.render(width)
        : profileView ? profileView.render(width)
          : homeVisible ? sleeve.render(width)
            : transcriptPane.render(width);
      synchronizeHomeMotion();
      return lines;
    },
    [LAYOUT_NODE]() {
      if (!homeVisible && !profileView && !importView && !firstRunView) return transcriptScroll[LAYOUT_NODE]();
      return undefined;
    },
  };
  const composer = new BrandSurface(editor, getTheme);
  const composerSlot = {
    invalidate() { composer.invalidate(); },
    render(width) {
      if (profileView || importView || firstRunView) return [];
      const lines = [];
      if (nowPlaying || dryGap()) {
        const { track, position, count, type } = nowPlaying ?? {};
        const prefix = `  ${theme.plain ? ">" : "♪"} `;
        // Where the terminal can't open links, the note in the conversation shows the address.
        const apple = nowPlaying && track.catalog_url && getCapabilities().hyperlinks ? hyperlink("Apple Music", track.catalog_url) : "Apple Music";
        const state = type === "loading" ? tr("loading") : type === "paused" ? tr("paused") : "";
        // Once its first track plays, a made track is the stream's, which goes on to the next with /skip.
        const onAirTrack = track?.generated && onAir && onAir.phase !== "starting";
        // A track Moondog made is its own record, kept on this Mac, with nothing to open elsewhere.
        const controls = !nowPlaying ? `  · ${onAirUntil()} · /stop`
          : onAirTrack ? `${state ? `  ${state}` : ""}  · ${onAirUntil()} · /skip · /stop`
          : track.generated ? `${state ? `  ${state}` : ""}  · /stop`
          : `  ${position}/${count}${state ? ` · ${state}` : ""}${track.local ? "" : ` · ${apple}`} · /skip · /stop`;
        const song = !nowPlaying ? tr("Cutting the next record")
          : sanitizeTerminalText(`${track.title} · ${track.generated ? tr("Made by Moondog") : track.artist_credit}`).replace(/\s+/gu, " ").trim();
        const room = width - visibleWidth(prefix) - visibleWidth(controls);
        lines.push(paintBrandLine(room >= 12
          ? theme.accent(prefix) + theme.text(truncateToWidth(song, room, "…")) + theme.faint(controls)
          : theme.accent(prefix) + theme.text(truncateToWidth(song, Math.max(1, width - visibleWidth(prefix)), "…")), width, theme));
      }
      if (downloadRows()) lines.push(paintBrandLine(downloadLine(width), width, theme));
      if (waiting().length) {
        const hidden = Math.max(0, waiting().length - 4);
        const shown = waiting().slice(-4);
        const firstNumber = waiting().length - shown.length + 1;
        if (hidden) lines.push(paintBrandLine(theme.faint(`  ${tr.n(hidden, "{count} more queued", "{count} more queued")}`), width, theme));
        shown.forEach((input, index) => {
          const number = String(firstNumber + index);
          const prefix = `  ${number}  `;
          const message = sanitizeTerminalText(input.text || input.missingImages.join(", ")).replace(/\s+/gu, " ").trim();
          const lost = imagesLost(input) ? ` · ${tr("images missing")}` : "";
          lines.push(paintBrandLine(
            theme.faint(prefix) + theme.muted(truncateToWidth(message, Math.max(1, width - visibleWidth(prefix) - visibleWidth(lost)), "…")) + theme.text(lost),
            width,
            theme,
          ));
        });
      }
      lines.push(...composer.render(width));
      return lines;
    },
  };
  const shell = new VStack();
  shell.addChild(header, { shrink: 0 });
  shell.addChild(stage, { grow: 1, shrink: 1, minSize: 1 });
  shell.addChild(composerSlot, { shrink: 0 });
  tui.passViewportKeys = () => Boolean(profileView || importView || firstRunView);
  tui.setLayoutRoot(shell);
  shell.addChild({
    invalidate() {},
    render(width) {
      const spinning = !theme.plain && busy && !tui.hasOverlay();
      // One moon mark in every frame. The prism walks its color while Moondog works.
      // The clock glyphs sat on different baselines, so the mark jumped up and down.
      const marker = theme.plain ? "." : "◎";
      const markerInk = spinning ? theme.prism[phase % theme.prism.length] : theme.faint;
      const compactHint = terminal.rows < 20 && homeVisible && !busy && !profileView && !importView && !firstRunView;
      let statusText = compactHint && homeFocused ? tr("↑ ↓ choose · enter open · esc type")
        : compactHint && editor.getText() ? tr("enter send · ctrl+p commands")
        : compactHint && footerText === tr("Ready.") ? tr("tab explore · type to talk") : footerText;
      if (importView && width < 64) {
        if (busy) statusText = footerText === tr("Reading the file. Nothing is added until you say so.") ? tr("Reading; nothing added yet.")
          : footerText === tr("History saved. Updating your profile...") ? tr("Saved; refreshing profile...") : tr("Saving history locally...");
        else if (importView.state.error) statusText = tr("See the message above.");
        else if (footerText === tr("Opened in your browser. Moondog will be here when you're back.")) statusText = tr("Guide opened in browser.");
        else statusText = importPage === "preview" ? tr("Ready; nothing added.")
          : importPage === "file" ? tr("Choose one history file.") : tr("Choose a step; Esc goes back.");
      }
      if (profileView && !importView && width < 60) {
        statusText = footerText;
        if (tui.hasOverlay()) statusText = tr("Enter chooses · Esc back");
        else if (footerText === tr("Pick a song or artist. Enter shows why it's here.")) statusText = tr("Enter actions · Tab views · Esc back");
        else if (footerText === tr("Here's the evidence. PgUp/PgDn to scroll, Enter for actions.")) statusText = tr("Evidence · PgUp/PgDn scroll · Enter");
        else if (footerText === tr("Imported. Here's your profile with everything so far.")) statusText = tr("Imported · Enter to review");
      }
      // Without room for the keys line, the first run's status says how to choose and skip.
      if (firstRunView && !busy && terminal.rows < 20) statusText = tr("↑↓ ↵ choose · esc skip setup");
      if (busy && !profileView && !importView && !tui.hasOverlay() && width >= 20) {
        const elapsed = ` · ${elapsedTime(workStartedAt)}`;
        statusText = truncateToWidth(statusText, width - 3 - visibleWidth(elapsed)) + elapsed;
      }
      if (terminal.rows < 20 && !busy && !profileView && !importView && !firstRunView && editor.isShowingAutocomplete()) {
        statusText = tr("↑↓ choose · Tab/Enter complete");
      }
      if (updateNotice && homeVisible && [tr("Ready."), tr("New conversation · /resume history")].includes(footerText) && !editor.getText() && !busy && !profileView && !importView && !firstRunView && !tui.hasOverlay() && !editor.isShowingAutocomplete()) statusText = updateNotice;
      const lines = [paintBrandLine(` ${markerInk(marker)} ${footerColor(statusText)}`, width, theme)];
      if (terminal.rows >= 20) {
        const queuedCount = waiting().length;
        const keys = firstRunView
          ? tui.hasOverlay() ? "" : busy ? tr("One moment...") : tr("↑↓ choose · enter select · esc skip setup")
          : importView
          ? width < 64 ? busy ? tr("One moment...") : importPage === "file"
            ? tr("Tab path · ↵ inspect · Esc back") : tr("↑↓ ↵ · PgUp/Dn read · Esc back")
          : busy ? tr("One moment...") : importPage === "file"
            ? tr("paste a path · tab completes · enter inspects · esc back")
            : tr("↑↓ choose · enter select · PgUp/PgDn read · esc back")
          : profileView
          ? busy ? tr("One moment...")
            : width >= 76 ? tr("type filter · ↑↓ select · enter actions · tab views · esc back") : tr("↑↓ select · enter actions · tab views · esc back")
          : tui.hasOverlay() ? tr("Enter chooses · Esc back")
          : busy ? cancellationRequested
            ? queuedCount ? tr("stopping · the queue waits") : tr("stopping")
            : queuedCount
              ? cancelWork ? tr.n(queuedCount, "{count} queued · up edits the last · ctrl+c cancel", "{count} queued · up edits the last · ctrl+c cancel")
                : elsewhere ? tr.n(queuedCount, "{count} queued · up edits the last · answering in another window", "{count} queued · up edits the last · answering in another window")
                : tr.n(queuedCount, "{count} queued · up edits the last · waiting for command", "{count} queued · up edits the last · waiting for command")
              : cancelWork ? tr("enter queues the next one · ctrl+c cancel")
                : elsewhere ? tr("enter queues the next one · answering in another window")
                : tr("enter queues the next one · waiting for command")
          : editor.isShowingAutocomplete() ? tr("↑↓ choose · tab/enter complete · esc dismiss") : homeFocused
          ? tr("↑ ↓ choose · enter open · esc type")
          : queuePaused && queuedCount ? tr("queued drafts paused · up edits the last")
          : queueHeld() ? tr("waiting messages go after the next reply")
          : homeVisible && !editor.getText()
            ? [tr("tab explore · ctrl+p commands       enter send · shift+enter newline"), tr("tab explore · ctrl+p commands")].find((text, index) => index || visibleWidth(text) <= width - 2)
            : width >= 72 ? tr("enter send · shift+enter newline · alt+r rewind") : tr("enter send · /rewind");
        lines.push(paintBrandLine(` ${theme.faint(truncateToWidth(keys, Math.max(1, width - 1), "…"))}`, width, theme));
      }
      return lines;
    },
  }, { shrink: 0 });
  editor.setAutocompleteProvider(
    new CombinedAutocompleteProvider(withCommandCompletions(localizedCommands, {
      // Service keys, such as Brave Search, have no models, so only /auth offers them.
      providers: () => [...providers(), ...serviceKeyProviders], models, authProviderIds: supportedAuthProviderIds, tr,
      generationSetup: typeof generation?.setup?.install === "function",
    }), cwd, null),
  );
  tui.setFocus(editor);

  const setBusy = (value, cancel = null) => {
    busy = value;
    cancelWork = value ? cancel : null;
    cancellationRequested = false;
    if (value) workStartedAt = performance.now();
    clearInterval(indicator);
    indicator = null;
    phase = 0;
    if (busy && !cleanedUp) {
      const animate = !theme.plain && motionEnabled;
      indicator = setInterval(() => { if (animate) phase += 1; tui.requestRender(); }, animate ? 220 : 1000);
      indicator.unref?.();
    }
    if (!cleanedUp) tui.requestRender();
    if (!value && modelChangedElsewhere) void followModel();
    if (!value && modelAskedFor) void applyModelAskedFor();
  };
  const setFooter = (text, color = dim) => {
    if (cleanedUp) return;
    footerText = sanitizeTerminalText(text);
    footerColor = color;
    tui.requestRender();
  };
  const enterConversation = () => {
    if (!homeVisible) return;
    homeVisible = false;
    homeFocused = false;
    editor.focused = true;
    tui.requestRender(true);
  };
  const addLabel = (label) => {
    transcript.addChild({
      invalidate() {},
      render: (width) => new Text(`${theme.faint(label === "Moondog" ? "◎" : "›")} ${bold(label)}`, 1, 0).render(width),
    });
  };
  const addUserMessage = (text) => {
    const title = text.replace(/\s+/gu, " ").trim();
    if (!conversationTitle && title) conversationTitle = Array.from(title).slice(0, 160).join("");
    addLabel(tr("You"));
    transcript.addChild(new Text(text, 1, 1));
  };
  // A finished local message is read from the top. Several messages added before
  // the next frame share the first anchor, once that frame has measured them.
  tui.conversationVisible = () => !homeVisible && !profileView && !importView && !firstRunView;
  tui.revealScroll = (added) => {
    transcriptScroll.scrollToEnd();
    const hiddenAbove = added - transcriptScroll.viewportHeight;
    if (hiddenAbove > 0) transcriptScroll.scrollBy(-hiddenAbove);
    tui.requestRender();
  };
  const revealMessageStart = (added) => {
    tui.pendingReveal = (tui.pendingReveal ?? 0) + added;
  };
  // A message is Markdown, or a list of Markdown parts and components such as charts.
  const addMoondogMessage = (message) => {
    enterConversation();
    const width = Math.max(1, transcriptScroll.getContentWidth(terminal.columns));
    const before = conversation.render(width).length;
    addLabel("Moondog");
    for (const part of Array.isArray(message) ? message : [message]) {
      transcript.addChild(typeof part === "string" ? new PrintedMarkdown(sanitizeTerminalText(part), 1, 1, markdownTheme, textStyle) : part);
    }
    revealMessageStart(Math.max(0, conversation.render(width).length - before));
    tui.requestRender();
  };
  // The report's seasons draw as a chart in place of their list; the heading and note stay.
  // `before` and `after` are Markdown that frames the report in the same message.
  const addTasteReport = (value, { before, after } = {}) => {
    const markdown = [before, formatLocalResult("taste", value, tr), after].filter(Boolean).join("\n\n");
    const seasons = value?.listening_behavior?.listening_seasons?.seasons ?? [];
    const heading = `\n## ${tr("Seasons")}\n`;
    const start = markdown.indexOf(heading);
    if (seasons.length < 2 || start < 0) return addMoondogMessage(markdown);
    const next = markdown.indexOf("\n## ", start + heading.length);
    const end = next < 0 ? markdown.length : next;
    const intro = markdown.slice(start, end).split("\n").filter((line) => !line.startsWith("- ")).join("\n");
    // Each Markdown part already pads a line above and below, so the chart sits one blank
    // line from its neighbours, like any other section.
    addMoondogMessage([
      (markdown.slice(0, start) + intro).trimEnd(),
      new SeasonsChart(seasons, { getTheme, tr, environment }),
      ...(end < markdown.length ? [markdown.slice(end).trimStart()] : []),
    ]);
  };
  // Each preview sits next to its song on Apple Music. The note joins the reply in progress;
  // terminals that support it show each link as clickable "Apple Music" text.
  // A song that fails to load is marked in the note, so silence is never left unexplained.
  let previewNotes = [];
  const playbackFailureLabel = reason => reason === "decoder" ? tr("couldn't play") : tr("couldn't load");
  const previewNoteText = ({ tracks, album, failed, firstPosition }) => {
    const link = (url) => `[Apple Music](${String(url).replaceAll("(", "%28").replaceAll(")", "%29")})`;
    const lines = [`${theme.plain ? "" : "♪ "}${tr("30-second previews from Apple Music")}`];
    if (album?.title) {
      lines.push([`${safeInlineText(album.title)}${album.artist_credit ? ` - ${safeInlineText(album.artist_credit)}` : ""}`,
        ...(album.catalog_url ? [link(album.catalog_url)] : [])].join(" · "));
    }
    lines.push("", ...tracks.map((track, index) => {
      const artist = track.artist_credit && track.artist_credit !== album?.artist_credit ? ` - ${safeInlineText(track.artist_credit)}` : "";
      const cause = failed.get(index);
      return `${firstPosition + index}. ${safeInlineText(track.title)}${artist} · ${link(track.catalog_url)}${cause ? ` · _${playbackFailureLabel(cause)}_` : ""}`;
    }));
    if (tracks.length && failed.size === tracks.length) lines.push("", `_${[...failed.values()].every(cause => cause === "download")
      ? tr("None of these previews could load. Check your connection, then ask again.") : tr("No tracks in this batch could play.")}_`);
    return sanitizeTerminalText(lines.join("\n"));
  };
  const addPreviewNote = ({ tracks = [], album = null, firstPosition = 1 } = {}) => {
    const previewNote = { tracks, album, firstPosition, failed: new Map() };
    previewNotes.push(previewNote);
    previewNote.markdown = new PrintedMarkdown(previewNoteText(previewNote), 1, 1, markdownTheme, textStyle);
    transcript.addChild(previewNote.markdown);
    tui.requestRender();
  };
  const markPreviewFailed = ({ position, track, reason = "download" } = {}) => {
    const previewNote = previewNotes.find(note => position >= note.firstPosition && position < note.firstPosition + note.tracks.length);
    if (!previewNote || !transcript.children.includes(previewNote.markdown)) {
      if (track?.title) transcript.addChild(new Text(sanitizeTerminalText(`${track.title} · ${playbackFailureLabel(reason)}`), 1, 1));
      return;
    }
    previewNote.failed.set(position - previewNote.firstPosition, reason);
    previewNote.markdown.setText(previewNoteText(previewNote));
  };
  const stopWatchingPreviews = previewControls ? previewPlayer.subscribe((event) => {
    if (cleanedUp) return;
    // A track Moondog made needs no preview note: the reply names it, and the host's line says where it was made.
    // Neither does a song from the listener's own files, which has no page to link to.
    if (event?.type === "queue" || event?.type === "append") {
      if (event.type === "queue") previewNotes = [];
      if (event.tracks?.length && !event.tracks.some(track => track.generated || track.local)) addPreviewNote(event);
    } else if (event?.type === "failed") {
      if (nowPlaying?.position === event.position) nowPlaying = null;
      markPreviewFailed(event);
    }
    else if (["loading", "playing", "paused"].includes(event?.type)) nowPlaying = event;
    else if (event?.type === "stopped") nowPlaying = null;
    tui.requestRender();
  }) : null;
  // The stream redraws the line above the draft as it moves on. Ending by itself, it goes dark
  // without a word; only a track that couldn't be made says so.
  const stopWatchingStream = application.subscribeStream?.(({ view, ended } = {}) => {
    if (cleanedUp) return;
    onAir = view ?? null;
    if (ended === "failed") setFooter(tr("Off air: the next record couldn't be made."), failure);
    tui.requestRender();
  }) ?? null;
  const stopWatchingLost = application.neteasePlayer?.onSongLost?.((song) => {
    if (cleanedUp) return;
    setFooter(tr("NetEase's player stopped twice, so {title} was passed over.", { title: safeInlineText(song.title) }), failure);
    tui.requestRender();
  }) ?? null;
  const transportController = new AbortController();
  let remoteControls = Promise.resolve();
  let latestControl = 0;
  const controlPlayback = (command) => {
    const request = ++latestControl;
    const stream = application.streamView?.() ?? onAir;
    const isSong = nowPlaying?.track?.generated || nowPlaying?.track?.local || previewPlayer?.wholeSongs?.() === true;
    // Cancel a pending Apple lookup before stopping the local player, including while a reply is running.
    const pendingStopped = command === "stop" && application.cancelPendingMusicPreviews?.() === true;
    const streamStopped = command === "stop" && application.stopStream?.()?.state === "stopped";
    const acted = previewControls && previewPlayer[command]();
    if (streamStopped) return setFooter(tr("Off air."));
    if (acted || pendingStopped) return setFooter(command === "skip" ? tr("Skipped.")
      : isSong ? tr("Playback stopped.") : tr("Previews stopped."));
    if (stream) return setFooter(stream.phase === "starting" ? tr("The first record is still being cut.") : tr("The next record is still being cut."));
    if (!selectedControls) return setFooter(tr("No previews are playing."));

    // Preserve the order of service writes. A later local command can still act immediately.
    const intendedService = application.playbackService;
    remoteControls = remoteControls.then(async () => {
      if (cleanedUp) return;
      if (application.playbackService !== intendedService) {
        if (request === latestControl) setFooter(tr("The playback service changed. Try again."), warning);
        return;
      }
      try {
        const result = await application.controlSelectedPlayback(command, { signal: transportController.signal });
        if (request !== latestControl || cleanedUp) return;
        const selected = result.service ?? application.playbackService;
        if (result.state === "idle" && selected === "apple_music" && previewControls && previewPlayer.wholeSongs?.() !== true) {
          return setFooter(tr("No previews are playing."));
        }
        if (result.own && result.state !== "unavailable") return setFooter(result.state === "skipped" ? tr("Skipped.") : tr("Playback stopped."));
        const service = ["spotify", "netease", "apple_music"].includes(selected) ? playbackServiceName(selected, tr) : selected;
        setFooter(tr.marked(serviceControlNotices[result.state] ?? serviceControlNotices.unavailable, { service }));
      } catch (error) {
        if (request === latestControl && !cleanedUp) setFooter(tr("That didn't work: {error}", { error: error?.message ?? String(error) }), warning);
      }
    });
  };
  // /onair goes off air at once while a stream runs, even while Moondog is answering, and says so
  // when music making is off. Otherwise it returns the request to send, in the reply's language.
  const onAirRequest = () => {
    if (application.streamView?.()) {
      application.stopStream();
      // Said even during a reply: a stream stopped while its first track is made has no line to clear.
      setFooter(tr("Off air."));
      return null;
    }
    // Music making can be turned off, here or in the window, after the room opened.
    if (!application.streamReady?.()) {
      setFooter(tr("Turn on Stable Audio 3 first: /generation on."), warning);
      return null;
    }
    return translator(application.locale)("onAir.request");
  };

  // Making music on this computer. /generation says where it stands; /generation on [folder] turns it on,
  // with the folder of Stability AI's build when it is not the usual one; /generation off turns it off.
  // Off the Mac, the build is the CPU one, and the texts say "this computer" instead of "this Mac".
  // Where the core can set Stable Audio 3 up itself (generation.setup), /generation download, use, remove
  // and cancel manage the models Moondog keeps in its own folder. The window runs the same job, so a
  // download started there shows here too.
  const home = homedir();
  const shownFolder = (folder) => sanitizeTerminalText(String(folder ?? "")).replace(home, "~");
  const setup = typeof generation?.setup?.install === "function" ? generation.setup : null;
  // A generator that doesn't name its platform is the Mac's, the only one before the CPU build.
  const onMac = () => (generation?.status?.()?.platform ?? "darwin") === "darwin";
  const unsupportedText = () => onMac() ? tr("Stable Audio 3 needs a Mac with Apple silicon, so it doesn't run here. Moondog writes its tracks as scores instead.")
    : tr("Stable Audio 3 doesn't run on this computer: it needs Windows or Linux on x64, Linux on ARM, or a Mac with Apple silicon. Moondog writes its tracks as scores instead.");
  // The two models offered, by the word the listener types; sizes are the weights in all, before the
  // setup reports its own.
  const sa3Models = {
    medium: { name: "Medium", choice: "medium", detail: N_("best sound"), total: 5_179_055_990 },
    "small-music": { name: "Small Music", choice: "small", detail: N_("faster, lighter"), total: 1_704_727_702 },
  };
  const modelArgument = (value) => value === "medium" ? "medium" : ["small", "small-music"].includes(value) ? "small-music" : null;
  const modelName = (model) => sa3Models[model]?.name ?? "Medium";
  const gigabytes = (bytes) => {
    const value = Math.max(0, Number(bytes) || 0) / 1e9;
    try { return new Intl.NumberFormat(intlLocale(tr.locale), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value); }
    catch { return value.toFixed(1); }
  };
  const modelSize = (model, status = setupStatus) => gigabytes(status?.models?.[model]?.total || sa3Models[model]?.total);
  const setupSteps = { uv: N_("getting uv"), code: N_("getting Stable Audio 3's code"), python: N_("setting up Python"),
    weights: N_("downloading the model"), verifying: N_("checking the files") };
  const jobPercent = (job) => job?.total > 0 ? Math.min(100, Math.floor(((job.received ?? 0) / job.total) * 100)) : null;
  const downloadLine = (width) => {
    const job = downloading();
    const prefix = `  ${theme.plain ? "v" : "↓"} `;
    const percent = jobPercent(job);
    const step = setupSteps[job.step] ? tr.marked(setupSteps[job.step]) : tr("getting ready");
    const text = `Stable Audio 3 ${modelName(job.model)} · ${step}${percent === null ? "" : ` ${percent}%`}`;
    const controls = "  · /generation cancel";
    const room = width - visibleWidth(prefix) - visibleWidth(controls);
    return room >= 12 ? theme.accent(prefix) + theme.text(truncateToWidth(text, room, "…")) + theme.faint(controls)
      : theme.accent(prefix) + theme.text(truncateToWidth(text, Math.max(1, width - visibleWidth(prefix)), "…"));
  };
  // One short sentence for a download that stopped on an error, by the setup's code, with the way to try again.
  const setupErrorText = (error) => {
    const code = typeof error === "string" ? error : error?.code;
    if (code === "setup_disk_full") {
      return onMac() ? tr("There isn't enough free space on this Mac for the download. Free some up, then use /generation download again.")
        : tr("There isn't enough free space on this computer for the download. Free some up, then use /generation download again.");
    }
    if (code === "setup_verification_failed") return tr("A downloaded file didn't match the one Stability AI publishes, so Moondog deleted it. Use /generation download to try again.");
    if (code === "setup_offline" || code === "setup_download_failed") return tr("The download couldn't reach its source. Check your connection, then use /generation download to try again.");
    if (code === "setup_python_failed") return tr("Stable Audio 3's Python environment couldn't be set up. Check your connection, then use /generation download to try again.");
    if (code === "setup_busy") return tr("Another Moondog window or terminal is already downloading. /generation shows how far it is.");
    const detail = sanitizeTerminalText(String(typeof error === "string" ? error : error?.message ?? code ?? "")).trim();
    return tr("The download didn't finish: {error}. Use /generation download to try again.", { error: detail || tr("unknown error") });
  };
  // The model this room asked for. The core's setup chooses what makes music once it finishes; the
  // terminal reads that choice and says how to switch when it kept another one.
  let setupStarted = null;
  const setupFinished = async (model) => {
    setupStarted = null;
    const status = await generation.check().catch(() => null);
    if (cleanedUp) return;
    const choice = sa3Models[model]?.choice ?? "medium";
    setFooter(status?.state === "ready" && status.managed && status.model === model
      ? tr("Stable Audio 3 {model} is ready. Ask for a track.", { model: modelName(model) })
      : tr("Stable Audio 3 {model} is downloaded. Use it with /generation use {choice}.", { model: modelName(model), choice }), success);
  };
  const stopWatchingSetup = setup?.subscribe?.((status) => {
    if (cleanedUp) return;
    // The first snapshot is where things stand, not a change: an old failure waits for /generation.
    const first = setupStatus === null;
    const before = setupStatus?.job ?? null;
    setupStatus = status ?? null;
    const job = setupStatus?.job ?? null;
    if (first) { tui.requestRender(); return; }
    if (job?.error && !before?.error) setFooter(setupErrorText(job.error), failure);
    else if (before && !before.error && !job) {
      if (setupStatus?.models?.[before.model]?.state === "ready") void setupFinished(before.model);
      else {
        if (setupStarted === before.model) setupStarted = null;
        setFooter(tr("Download stopped. /generation download {choice} picks it up where it left off.", { choice: sa3Models[before.model]?.choice ?? "medium" }));
      }
    }
    tui.requestRender();
  }) ?? null;
  if (setup) {
    Promise.resolve().then(() => setup.status()).then((status) => {
      if (cleanedUp || setupStatus) return;
      setupStatus = status ?? null;
      tui.requestRender();
    }, () => {});
  }
  // A fresh read for a command. The line above the draft follows subscribe alone, so a job that ends
  // while a command reads still counts as finished.
  const readSetup = async () => await setup.status();
  // What each model is: its size, whether it's here, in use, or on its way.
  const setupSummary = (status, generationStatus) => {
    const lines = Object.entries(sa3Models).map(([model, { name, detail }]) => {
      const entry = status?.models?.[model] ?? { state: "absent" };
      const job = status?.job?.model === model ? status.job : null;
      const percent = jobPercent(job);
      const state = job?.error ? tr("download stopped on an error")
        : job ? percent === null ? tr("downloading") : tr("downloading, {percent}%", { percent })
        : entry.state === "ready"
          ? generationStatus?.managed && generationStatus.model === model ? tr("installed, in use") : tr("installed")
          : entry.state === "partial" ? tr("partly downloaded") : tr("not downloaded");
      return `- Stable Audio 3 ${name} · ${tr.marked(detail)} · ${tr("{size} GB", { size: modelSize(model, status) })} · ${state}`;
    });
    const notes = [];
    if (status?.job?.error) notes.push(setupErrorText(status.job.error));
    if (generationStatus && !generationStatus.managed && generationStatus.install === "ready") {
      notes.push(tr("In use: your own install at {folder}.", { folder: shownFolder(generationStatus.path) }));
    }
    notes.push(tr("Get a model with /generation download medium or small. /generation use, remove and cancel manage them."));
    return [lines.join("\n"), ...notes].join("\n\n");
  };
  const generationMessage = (status) => {
    const folder = shownFolder(status?.path);
    const command = status?.platform === "win32" ? ".\\install.bat --download medium" : "./install.sh --download medium";
    if (status?.install === "unsupported") return unsupportedText();
    if (status?.state === "ready") {
      return onMac() ? tr("Moondog makes music on this Mac with Stable Audio 3, powered by Stability AI. Ask for a track. Stable Audio 3 runs offline, and the track stays on this Mac.")
        : tr("Moondog makes music on this computer with Stable Audio 3, powered by Stability AI. Ask for a track. Stable Audio 3 runs offline on the processor, so a track takes a little while, and it stays on this computer.");
    }
    // Moondog's own install, or nothing anywhere yet: a download sets it up.
    if (setup && status?.install !== "ready" && (status?.managed || (status?.source === "default" && status?.install === "missing"))) {
      if (status?.state === "off") {
        return onMac() ? tr("Stable Audio 3 is off on this Mac. Get it with /generation download medium, or small for a lighter model; it turns on when it's done. Until then, Moondog writes a track as a score when you ask.")
          : tr("Stable Audio 3 is off on this computer. Get it with /generation download medium, or small for a lighter, faster model; it turns on when it's done. Until then, Moondog writes a track as a score when you ask.");
      }
      const model = status?.model in sa3Models ? status.model : "medium";
      return tr("Stable Audio 3 {model} isn't downloaded yet. Get it with /generation download {choice}.", { model: modelName(model), choice: sa3Models[model].choice });
    }
    if (status?.state === "off") {
      if (!onMac()) {
        if (status.install === "ready" && status.managed) return tr("Stable Audio 3 is off on this computer, and {model} is ready; turn it on with /generation on. Until then, Moondog writes a track as a score when you ask.", { model: modelName(status.model) });
        if (status.install === "ready") return tr("Stable Audio 3 is off on this computer, and ready at {folder}; turn it on with /generation on. Until then, Moondog writes a track as a score when you ask.", { folder });
        if (status.install === "incomplete") return tr("Stable Audio 3 is off on this computer, and the one at {folder} isn't fully installed. Run {command} there, then use /generation on. Until then, Moondog writes a track as a score when you ask.", { folder, command });
        return tr("Stable Audio 3 is off on this computer, and it isn't at {folder}. Install Stability AI's CPU build (optimized/tflite) from github.com/Stability-AI/stable-audio-3, then use /generation on with its folder. Until then, Moondog writes a track as a score when you ask.", { folder });
      }
      if (status.install === "ready" && status.managed) return tr("Stable Audio 3 is off on this Mac, and {model} is ready; turn it on with /generation on. Until then, Moondog writes a track as a score when you ask.", { model: modelName(status.model) });
      if (status.install === "ready") return tr("Stable Audio 3 is off on this Mac, and ready at {folder}; turn it on with /generation on. Until then, Moondog writes a track as a score when you ask.", { folder });
      if (status.install === "incomplete") return tr("Stable Audio 3 is off on this Mac, and the one at {folder} isn't fully installed. Run {command} there, then use /generation on. Until then, Moondog writes a track as a score when you ask.", { folder, command });
      return tr("Stable Audio 3 is off on this Mac, and it isn't at {folder}. Install Stability AI's MLX build from github.com/Stability-AI/stable-audio-3, then use /generation on with its folder. Until then, Moondog writes a track as a score when you ask.", { folder });
    }
    if (status?.state === "incomplete") {
      return status.missing === "weights"
        ? tr("Stable Audio 3 at {folder} doesn't have the Medium model yet. Run {command} there, then use /generation again.", { folder, command })
        : tr("Stable Audio 3 at {folder} isn't installed yet. Run {command} there, then use /generation again.", { folder, command });
    }
    return tr("Stable Audio 3 isn't at {folder}. Use /generation on with the folder that holds its sa3 script.", { folder });
  };
  const generationFooter = (status) => setFooter(status.state === "ready" ? tr("Stable Audio 3 on.") : status.state === "off" ? tr("Stable Audio 3 off.") : tr("Stable Audio 3 isn't ready."),
    status.state === "ready" || status.state === "off" ? dim : warning);
  const setupUsage = () => tr("Use /generation download, use or remove with medium or small, or /generation cancel.");
  // /generation download, use, remove and cancel. A first download asks for the licenses with --agree;
  // a removal asks once with --yes. The download runs in the background, on its own line above the draft.
  const manageSetup = async (action, rest) => {
    const flags = rest.filter((value) => value.startsWith("--"));
    const values = rest.filter((value) => !value.startsWith("--"));
    const allowed = action === "download" ? ["--agree"] : action === "remove" ? ["--yes"] : [];
    const model = modelArgument(values[0]);
    if ((action === "cancel" ? values.length > 0 : values.length !== 1 || !model) || flags.some((flag) => !allowed.includes(flag))) {
      throw new Error(setupUsage());
    }
    const status = await readSetup();
    if (status?.supported === false) {
      addMoondogMessage(unsupportedText());
      setFooter(tr("Stable Audio 3 isn't ready."), warning);
      return;
    }
    const running = status?.job && !status.job.error ? status.job : null;
    if (action === "cancel") {
      if (!running) { setFooter(tr("No download is running.")); return; }
      await setup.cancel();
      setFooter(tr("Download stopped. /generation download {choice} picks it up where it left off.", { choice: sa3Models[running.model]?.choice ?? "medium" }));
      return;
    }
    const name = modelName(model);
    const { choice } = sa3Models[model];
    const entry = status?.models?.[model] ?? { state: "absent" };
    if (action === "download") {
      if (running) {
        setFooter(running.model === model ? tr("Stable Audio 3 {model} is already downloading.", { model: name })
          : tr("Another download is running. /generation cancel stops it."), running.model === model ? dim : warning);
        return;
      }
      if (entry.state === "ready") {
        addMoondogMessage(onMac() ? tr("Stable Audio 3 {model} is already on this Mac. Use it with /generation use {choice}.", { model: name, choice })
          : tr("Stable Audio 3 {model} is already on this computer. Use it with /generation use {choice}.", { model: name, choice }));
        setFooter(tr("Already downloaded."));
        return;
      }
      const accepted = flags.includes("--agree");
      if (!status?.licenses?.accepted && !accepted) {
        addMoondogMessage(tr("Stable Audio 3 comes under the Stability AI Community License ({license}), and its text encoder, T5Gemma, under the Gemma Terms of Use ({gemma}). Moondog downloads it only from Stability AI's official sources and checks every file.\n\nTo agree and download {model} ({size} GB): /generation download {choice} --agree", {
          license: status?.licenses?.links?.find(({ id }) => id === "stability-ai-community")?.url ?? "https://stability.ai/license",
          gemma: status?.licenses?.links?.find(({ id }) => id === "gemma-terms")?.url ?? "https://huggingface.co/stabilityai/stable-audio-3-optimized/blob/main/LICENSE_GEMMA.md",
          model: name, size: modelSize(model, status), choice,
        }));
        setFooter(tr("Waiting for your agreement."));
        return;
      }
      setupStarted = model;
      Promise.resolve().then(() => setup.install(model, { accepted })).catch((error) => {
        if (setupStarted === model) setupStarted = null;
        // A cancel ends the job too; the setup's own snapshot says so.
        if (cleanedUp || error?.code === "setup_cancelled") return;
        addMoondogMessage(setupErrorText(error));
        setFooter(tr("The download didn't finish."), failure);
      });
      addMoondogMessage(tr("Downloading Stable Audio 3 {model} ({size} GB) from Stability AI's official sources. It runs in the background; /generation cancel stops it, and a later download picks up where it left off.", {
        model: name, size: modelSize(model, status),
      }));
      setFooter(tr("Downloading Stable Audio 3 {model}.", { model: name }));
      return;
    }
    if (action === "use") {
      if (entry.state !== "ready") {
        addMoondogMessage(tr("Stable Audio 3 {model} isn't downloaded yet. Get it with /generation download {choice}.", { model: name, choice }));
        setFooter(tr("Stable Audio 3 isn't ready."), warning);
        return;
      }
      const result = await generation.save({ enabled: true, source: "managed", model });
      addMoondogMessage(generationMessage(result));
      generationFooter(result);
      return;
    }
    // remove
    if (running) {
      addMoondogMessage(tr("Wait for the download to finish, or stop it with /generation cancel, before removing a model."));
      setFooter(tr("A download is running."), warning);
      return;
    }
    if (entry.state === "absent") {
      setFooter(onMac() ? tr("Stable Audio 3 {model} isn't on this Mac.", { model: name }) : tr("Stable Audio 3 {model} isn't on this computer.", { model: name }));
      return;
    }
    if (!flags.includes("--yes")) {
      const last = Object.keys(sa3Models).every((other) => other === model || (status?.models?.[other]?.state ?? "absent") === "absent");
      const size = gigabytes(entry.bytes || entry.total || sa3Models[model].total);
      if (onMac()) {
        addMoondogMessage(last
          ? tr("Removing Stable Audio 3 {model} deletes its {size} GB from this Mac. It's the last model, so the rest of Moondog's Stable Audio 3 setup goes too. To go ahead: /generation remove {choice} --yes", { model: name, size, choice })
          : tr("Removing Stable Audio 3 {model} deletes its {size} GB from this Mac. To go ahead: /generation remove {choice} --yes", { model: name, size, choice }));
      } else {
        // The CPU build also keeps a cache beside each model it has run, about the model's own size, which goes too.
        addMoondogMessage(last
          ? tr("Removing Stable Audio 3 {model} deletes its {size} GB from this computer, and the cache it made there. It's the last model, so the rest of Moondog's Stable Audio 3 setup goes too. To go ahead: /generation remove {choice} --yes", { model: name, size, choice })
          : tr("Removing Stable Audio 3 {model} deletes its {size} GB from this computer, and the cache it made there. To go ahead: /generation remove {choice} --yes", { model: name, size, choice }));
      }
      setFooter(tr("Nothing removed yet."));
      return;
    }
    await setup.remove(model);
    await readSetup().catch(() => null);
    const after = await generation.check().catch(() => null);
    addMoondogMessage(onMac() ? tr("Removed Stable Audio 3 {model} from this Mac.", { model: name }) : tr("Removed Stable Audio 3 {model} from this computer.", { model: name }));
    setFooter(after?.state === "ready" ? tr("Removed.") : tr("Removed. Stable Audio 3 isn't ready."), after?.state === "ready" ? success : warning);
  };
  const manageGeneration = async (args) => {
    const [action, ...rest] = args;
    if (setup && ["download", "use", "remove", "cancel"].includes(action)) {
      await manageSetup(action, rest);
      return;
    }
    if ((action && !["on", "off"].includes(action)) || (action === "off" && rest.length)) {
      throw new Error(setup ? tr("Use /generation, /generation on [folder] or off, or /generation download, use or remove with medium or small.")
        : tr("Use /generation, /generation on [folder], or /generation off."));
    }
    const status = action ? await generation.save({ enabled: action === "on", ...(rest.length ? { path: rest.join(" ") } : {}) })
      : await generation.check();
    const summary = setup && !action && status?.install !== "unsupported" ? await readSetup().then((current) => setupSummary(current, status), () => null) : null;
    addMoondogMessage(summary ? `${generationMessage(status)}\n\n${summary}` : generationMessage(status));
    generationFooter(status);
  };

  const playlistServices = { spotify: "Spotify", apple_music: "Apple Music", netease: "NetEase Music", qq_music: "QQ Music" };
  const libraryPlaylistChoices = (folders, playlists) => {
    const folderById = new Map(folders.map((folder) => [folder.id, folder]));
    const locations = new Set();
    const duplicates = new Set();
    const items = playlists.map((playlist) => {
      const path = [];
      for (let folder = folderById.get(playlist.folderId); folder; folder = folderById.get(folder.parentId)) path.unshift(folder.name);
      const folder = path.join(" / ");
      const label = playlist.saved ? tr("Saved") : playlist.name;
      const service = playlistServices[playlist.origin];
      const location = JSON.stringify([label.toLowerCase(), folder.toLowerCase(), service]);
      if (locations.has(location)) duplicates.add(location);
      locations.add(location);
      return { value: playlist.id, label, folder, service, location, count: playlist.count };
    });
    return items.map(({ value, label, folder, service, location, count }) => ({
      value, label, folder, description: [duplicates.has(location) && value, folder, service, tr.n(count, "{count} song", "{count} songs")].filter(Boolean).join(" · "),
    }));
  };
  const currentPlaylistChoice = (choices) => libraryLocation?.session === sessionId()
    ? choices.find((choice) => choice.value === libraryLocation.ref) : undefined;
  const browseLibrary = async (group, query) => {
    const title = group === "albums" ? tr("Browse albums") : group === "artists" ? tr("Browse artists") : tr("Browse playlists");
    const songCount = (count) => tr.n(count, "{count} song", "{count} songs");
    let playlists;
    if (group === "playlists") {
      const tree = application.libraryView();
      const matches = matchLibraryNames(query);
      playlists = libraryPlaylistChoices(tree.folders, tree.playlists).filter((item) => matches(item.label, item.folder));
    }
    let offset = 0;
    for (;;) {
      const page = playlists ? { playlists: playlists.slice(offset, offset + 20), total: playlists.length }
        : application.findLibraryShelves(group, query, offset);
      const items = playlists ? page.playlists : page[group].map((item) => ({
        value: item.id, label: item.name, description: [item.artist, songCount(item.count)].filter(Boolean).join(" · "),
      }));
      if (!items.length) { setFooter(tr("No matching library items. Save songs or try a different search.")); return; }
      const end = offset + items.length;
      if (end < page.total) items.push({ value: "next-page", label: tr("Next page"), offset: end });
      if (offset) items.push({ value: "previous-page", label: tr("Previous page"), offset: Math.max(0, offset - 20) });
      const selected = await choose(items, undefined, page.total > 20 ? `${title} · ${offset + 1}–${end}/${page.total}` : title);
      if (!selected || cleanedUp) { setFooter(tr("Ready.")); return; }
      if (selected.offset !== undefined) { offset = selected.offset; continue; }
      const open = await application.libraryPlaylist(selected.value);
      if (!open) { setFooter(tr("Nothing matches that.")); return; }
      const label = open.saved ? tr("Saved") : [open.name, open.artist].filter(Boolean).join(" · ");
      libraryLocation = { ref: open.id, label, session: sessionId() };
      const shown = open.entries.slice(0, 20);
      const lines = shown.map((entry) => `- ${safeInlineText(entry.title)} · ${entry.kind === "made" ? tr("Made by Moondog") : safeInlineText(entry.artist_credit)}`);
      const count = shown.length < open.entries.length ? `${shown.length}/${songCount(open.entries.length)}` : songCount(open.entries.length);
      addMoondogMessage([`**${safeInlineText(label)}** · ${count}`, ...lines].join("\n"));
      setFooter(tr("Ask about this music · /library close to leave."));
      return;
    }
  };

  const refreshLinkedPlaylist = async (query) => {
    const { folders, playlists } = application.libraryView();
    const matchesName = matchLibraryNames(query);
    const matches = playlists.filter((playlist) => playlist.linked && matchesName(playlist.name));
    if (!matches.length) {
      addMoondogMessage(tr("No linked playlist matches. Use `/library import <link>` to keep a copy."));
      setFooter(tr("Ready."));
      return;
    }
    const choices = libraryPlaylistChoices(folders, matches);
    const title = tr("Choose a linked playlist");
    setFooter(title);
    const current = query ? undefined : currentPlaylistChoice(choices);
    const selected = current ?? (query && choices.length === 1 ? choices[0] : await choose(choices, undefined, title));
    if (!selected || cleanedUp) { setFooter(tr("Cancelled.")); return; }
    setFooter(tr("Reading the playlist…"));
    const preview = await application.previewPlaylistRefresh({ playlistId: selected.value }, { signal: localCommandController?.signal });
    if (cleanedUp) return;
    localCommandController?.signal.throwIfAborted();
    const name = safeInlineText(preview.playlist.name);
    const source = playlistServices[preview.provider] ?? preview.provider;
    const summary = tr("Add {added} · remove {removed}", { added: tr.number(preview.added), removed: tr.number(preview.removed) });
    const order = preview.reordered ? tr("Existing songs will change order.") : tr("Existing songs will keep their order.");
    const detailsOnly = preview.changed && !preview.added && !preview.removed && !preview.reordered;
    const scope = Number.isFinite(preview.total)
      ? tr("{service} returned {read} of {songs}.", { service: source, read: tr.number(preview.read), songs: tr.n(preview.total, "{count} song", "{count} songs") })
      : tr("{service} returned {songs} without a total.", { service: source, songs: tr.n(preview.read, "{count} song", "{count} songs") });
    const method = preview.partial
      ? tr("The source is incomplete. Only new songs will be added. Your current songs, their order, and tracks Moondog made stay.")
      : tr("The source sets its songs in this copy. Songs you added here and tracks Moondog made stay.");
    if (!preview.changed) {
      addMoondogMessage([`**${name}**`, scope, ...(preview.partial ? [method] : []), tr("No changes to apply.")].join("\n\n"));
      setFooter(tr("No changes to apply."));
      return;
    }
    setFooter(tr("Review playlist changes"));
    const confirm = await choose([
      { value: "cancel", label: tr("Keep current copy") }, { value: "apply", label: tr("Apply refresh") },
    ], "cancel", tr("Review playlist changes"), [preview.playlist.name, scope, summary, order,
      ...(detailsOnly ? [tr("Song details or playlist artwork will be updated.")] : []), method]);
    if (confirm?.value !== "apply" || cleanedUp) { setFooter(tr("Cancelled.")); return; }
    localCommandController?.signal.throwIfAborted();
    const receipt = await application.refreshPlaylistLink({ token: preview.token });
    if (cleanedUp) return;
    const updatedName = receipt.playlist?.name ?? preview.playlist.name;
    addMoondogMessage([tr("Refreshed {name}.", { name: safeInlineText(updatedName) }),
      tr("Added {added} · removed {removed}.", { added: tr.number(receipt.added), removed: tr.number(receipt.removed) }),
      ...(detailsOnly ? [tr("Updated song details or playlist artwork.")] : []),
      ...(receipt.reordered ? [tr("Existing songs were reordered.")] : [])].join(" "));
    setFooter(tr("Refreshed {name}.", { name: updatedName }), success);
  };

  const exportLibraryFiles = async (destination) => {
    let folder = destination;
    if (/^["']/u.test(folder)) {
      const parts = parseTuiArguments(folder);
      folder = parts.length === 1 ? parts[0] : "";
    }
    if (!folder) throw new Error(tr("Use /library export-files <destination folder>."));
    const fromHome = folder === "~" || folder.startsWith("~/") || folder.startsWith("~" + sep);
    const directory = resolve(fromHome ? home + folder.slice(1) : folder);
    const { folders, playlists } = application.libraryView();
    const choices = libraryPlaylistChoices(folders, playlists);
    const selected = currentPlaylistChoice(choices) ?? await choose(choices, undefined, tr("Choose a playlist to export"));
    if (!selected || cleanedUp) { setFooter(tr("Cancelled.")); return; }
    const signal = localCommandController?.signal;
    signal?.throwIfAborted();
    setFooter(tr("Writing playlist files…"));
    const result = await application.exportLibraryFiles({ playlistId: selected.value, directory, savedName: tr("Saved") }, { signal });
    if (cleanedUp) return;
    const receipt = tr("Exported {name}.", { name: safeInlineText(selected.label) });
    const counts = tr("Entries {entries} · songs with links {linked} · songs with audio {copied}", {
      entries: tr.number(result.entries), linked: tr.number(result.catalogLinked), copied: tr.number(result.audioCopied),
    });
    const unavailable = result.missingAudio || result.unlinkedSongs ? tr("Missing audio {missing} · songs without links {unlinked}", {
      missing: tr.number(result.missingAudio), unlinked: tr.number(result.unlinkedSongs),
    }) : "";
    addMoondogMessage([receipt, new Text(sanitizeTerminalText(result.directory), 1, 0), [counts, unavailable].filter(Boolean).join("\n\n")]);
    setFooter(tr("Ready."), success);
  };

  // The folders of the listener's own music files, whose songs are in the library with the rest.
  const manageMusicFolders = async (action, words) => {
    const music = application.localMusic;
    if (!music) throw new Error(tr("Your own music files can't be read here."));
    const songs = (count) => tr.n(count, "{count} song", "{count} songs");
    const list = () => music.folders().map((folder, index) => `${index + 1}. ${safeInlineText(folder.path)} · ${folder.refused ? tr("Moondog may not read it") : folder.available ? songs(folder.songs) : tr("not connected")}${
      folder.unreadable ? ` · ${tr.n(folder.unreadable, "{count} file couldn't be read", "{count} files couldn't be read")}` : ""}`);
    const allowAccess = () => tr("Allow Moondog, or the terminal it runs in, under System Settings › Privacy & Security › Files & Folders, then try again.");
    const sayWaiting = ({ waiting }) => {
      if (waiting && !cleanedUp) setFooter(process.platform === "darwin"
        ? tr("Waiting to open {folder}. macOS may be asking you to let Moondog read it.", { folder: safeInlineText(basename(waiting)) })
        : tr("Waiting to open {folder}…", { folder: safeInlineText(basename(waiting)) }));
    };
    if (action === "even-loudness") {
      if (words && !["on", "off"].includes(words)) throw new Error(tr("Use /library even-loudness on or off."));
      if (words) music.setEvenLoudness(words === "on");
      addMoondogMessage(music.status().evenLoudness ? tr("Songs of your own that are louder than the rest are turned down, when their files say how loud they are.")
        : tr("Your own songs play as loud as their files are."));
      setFooter(tr("Ready."), success);
      return;
    }
    if (action === "remove-folder") {
      const folders = music.folders();
      const items = folders.map((folder) => ({ value: folder.id, label: folder.path, description: songs(folder.songs) }));
      const chosen = folders[Number(words) - 1]?.id ?? (items.length ? (await choose(items, undefined, tr("Choose a music folder to take out")))?.value : null);
      if (!chosen || cleanedUp) { setFooter(items.length ? tr("Cancelled.") : tr("No music folders yet.")); return; }
      const { folder } = await music.removeFolder(chosen);
      if (cleanedUp) return;
      addMoondogMessage(tr("Took out {folder}. Its files are untouched.", { folder: safeInlineText(folder.path) }));
      setFooter(tr("Ready."), success);
      return;
    }
    if (action === "add-folder") {
      const folder = typedPath(words);
      if (!folder) throw new Error(tr("Use /library add-folder <folder of music files>."));
      const stop = music.subscribe(sayWaiting);
      try { await music.addFolder(folder, { cwd }); }
      catch (error) { throw error?.code === "local_music_folder_refused" ? new Error(`${tr("macOS isn't letting Moondog read that folder.")} ${allowAccess()}`) : error; }
      finally { stop(); }
    }
    if (action !== "folders") {
      const stop = music.subscribe((status) => {
        const { scanning } = status;
        sayWaiting(status);
        if (scanning?.total && !cleanedUp) setFooter(tr("Reading your music files… {read} of {total}", { read: tr.number(scanning.read), total: tr.number(scanning.total) }));
      });
      try { await music.scan(); } finally { stop(); }
      if (cleanedUp) return;
    }
    const lines = list();
    if (process.platform === "darwin" && music.folders().some((folder) => folder.refused)) lines.push("", allowAccess());
    addMoondogMessage(lines.length ? [tr("Your music folders:"), "", ...lines].join("\n") : tr("No music folders yet. Add one with `/library add-folder <folder>`."));
    setFooter(tr("Ready."), success);
  };

  // Finding those songs by how they sound: how far it is, its download, or its removal.
  const manageSound = async (choice) => {
    const sound = application.soundAnalysis;
    if (!sound) throw new Error(tr("Your own music files can't be read here."));
    if (choice && !["on", "off"].includes(choice)) throw new Error(tr("Use `/library sound on` or `/library sound off`."));
    if (choice === "off") {
      await sound.turnOff();
      if (cleanedUp) return;
      addMoondogMessage(tr("Deleted the sound model and what it learned. Your files are untouched."));
      setFooter(tr("Ready."), success);
      return;
    }
    const megabytes = (bytes) => tr("{size} MB", { size: tr.number(Math.round(bytes / 1e6)) });
    if (choice === "on" && sound.status().state === "off") {
      const showDownload = ({ state, download }) => {
        if (state === "downloading" && !cleanedUp) setFooter(tr("Downloading the sound model… {received} of {total}", { received: megabytes(download.received), total: megabytes(download.total) }));
      };
      const stop = sound.subscribe(showDownload);
      const signal = localCommandController?.signal;
      const cancel = () => void sound.cancel();
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        await sound.turnOn();
        await sound.downloaded();
      } finally { stop(); signal?.removeEventListener("abort", cancel); }
      if (cleanedUp) return;
      signal?.throwIfAborted();
    }
    const { state, download, songs, listening, error } = sound.status();
    if (error) throw new Error(error.message);
    const counts = { heard: tr.number(songs.heard), total: tr.number(songs.total) };
    addMoondogMessage(state === "off"
      ? tr("Moondog can listen to a little of each of your files, to find songs that sound alike or fit a description. It runs on this computer and uploads no audio. Turn it on with `/library sound on`, a download of {size}.", { size: megabytes(download.total) })
      : state === "downloading" ? tr("Downloading the sound model… {received} of {total}", { received: megabytes(download.received), total: megabytes(download.total) })
        : [listening ? tr("Listening to your files in the background: {heard} of {total} songs so far.", counts) : tr("Moondog has listened to {heard} of {total} songs.", counts),
          songs.undecoded ? tr("Install FFmpeg so it can hear the others.") : "", tr("Ask for one of your own songs by its mood or sound, or for songs like another.")].filter(Boolean).join(" "));
    setFooter(tr("Ready."), success);
  };

  // /library lists Saved and the listener's folders and playlists, plays one by name, or keeps the song
  // playing now, in Saved or in a playlist by name (made when there is none). The window shares this library.
  const manageLibrary = async (args) => {
    if (!application.libraryReady?.()) throw new Error(tr("The library isn't available here."));
    const [action, ...rest] = args;
    const words = rest.join(" ").trim();
    const nameOf = (playlist) => (playlist.saved ? tr("Saved") : playlist.name);
    const mixHelp = tr("Use `/library play-mix <name>` to play a playlist once with Apple Music previews and full-length Moondog tracks.");
    if (["albums", "artists", "playlists"].includes(action)) return browseLibrary(action, words);
    if (action === "close" && !words) {
      libraryLocation = null;
      setFooter(tr("Ready."));
      return;
    }
    if (action === "refresh") return refreshLinkedPlaylist(words);
    if (action === "export-files") return exportLibraryFiles(rest[0] ?? "");
    if (["folders", "add-folder", "remove-folder", "scan", "even-loudness"].includes(action)) return manageMusicFolders(action, words);
    if (action === "sound") return manageSound(words);
    if (!action) {
      const { folders, playlists } = application.libraryView();
      const count = (playlist) => tr.n(playlist.count, "{count} song", "{count} songs");
      const lines = [];
      const saved = playlists.find((playlist) => playlist.saved);
      if (saved) lines.push(`- **${nameOf(saved)}** · ${count(saved)}`);
      const walk = (parentId, depth) => {
        const nodes = [...folders.filter((folder) => folder.parentId === parentId).map((node) => ["folder", node]),
          ...playlists.filter((playlist) => !playlist.saved && playlist.folderId === parentId).map((node) => ["playlist", node])]
          .sort((a, b) => a[1].position - b[1].position);
        for (const [kind, node] of nodes) {
          const indent = "  ".repeat(depth);
          if (kind === "folder") { lines.push(`${indent}- ${node.name}/`); walk(node.id, depth + 1); }
          else lines.push(`${indent}- **${node.name}** · ${count(node)}`);
        }
      };
      walk(null, 0);
      lines.push("", tr("Type `/library ` and press Tab for more."));
      addMoondogMessage(lines.join("\n"));
      return;
    }
    if (action === "play" || action === "play-mix") {
      const mix = action === "play-mix";
      if (mix && !words) throw new Error(mixHelp);
      let playlist;
      if (mix) {
        const { folders, playlists } = application.libraryView();
        const matches = matchLibraryNames(words);
        const found = playlists.filter(item => matches(item.name, nameOf(item)));
        [playlist] = found;
        if (found.length > 1) {
          const title = tr("Choose a playlist to play");
          setFooter(title);
          const selected = await choose(libraryPlaylistChoices(folders, found), undefined, title);
          if (!selected || cleanedUp) { setFooter(tr("Cancelled.")); return; }
          playlist = found.find(item => item.id === selected.value);
        }
      } else {
        [playlist] = application.findLibraryPlaylists(words);
      }
      if (!playlist || !words) throw new Error(tr("No playlist is called “{name}”.", { name: words }));
      const played = await application.playLibrary({ playlistId: playlist.id, ...(mix ? { withAppleMusic: true } : {}) });
      const detail = [];
      if (played.failed_to_play) detail.push(tr.n(played.failed_to_play, "{count} track couldn't play.", "{count} tracks couldn't play."));
      if (played.completed) detail.push(tr.n(played.completed, "{count} track finished.", "{count} tracks finished."));
      if (played.queued) detail.push(tr.n(played.queued, "{count} track is queued.", "{count} tracks are queued."));
      if (played.not_found && (mix || played.failed_to_play !== undefined)) detail.push(tr.n(played.not_found, "{count} track was unavailable.", "{count} tracks were unavailable."));
      if (played.unreached && played.state !== "service_unreachable") detail.push(tr.n(played.unreached, "{count} song couldn't be looked up just now.", "{count} songs couldn't be looked up just now."));
      if (played.needs_service) detail.push(tr.n(played.needs_service, "{count} song needs a connected music service.", "{count} songs need a connected music service."));
      if (played.files_away) detail.push(tr.n(played.files_away, "{count} song's file isn't here right now.", "{count} songs' files aren't here right now."));
      if (played.remaining_count) detail.push(tr.n(played.remaining_count, "{count} later track is outside this queue.", "{count} later tracks are outside this queue."));
      if (played.state !== "playing") {
        const reason = played.state === "empty" ? tr("{name} has nothing in it yet.", { name: nameOf(playlist) })
          : played.state === "pending" ? tr("The player hasn't confirmed a start for {name}.", { name: nameOf(playlist) })
          : played.state === "completed" ? tr("Playback finished.")
          : played.state === "cancelled" ? tr("Cancelled.")
          : played.state === "service_unreachable" ? tr("The music service can't be reached right now. Try again in a moment.")
          : played.chosen ? tr("The song you chose couldn't be found, so nothing is playing.")
          : mix || played.state === "failed" ? tr("No tracks in this batch could play.") : tr("None of its songs could be found.");
        if (mix && played.state === "pending") detail.push(tr("Apple Music songs play as 30-second previews. Moondog's tracks play in full."));
        addMoondogMessage([reason, ...detail].join(" "));
        return;
      }
      addMoondogMessage([tr("Playing {name}.", { name: nameOf(playlist) }),
        mix ? tr("Apple Music songs play as 30-second previews. Moondog's tracks play in full.") : "",
        played.left_out_made ? tr("Moondog's tracks were left out. Use `/library play-mix <name>` to include them.") : "",
        !mix && played.not_found && played.failed_to_play === undefined ? tr("Some songs couldn't be found.") : "", ...detail].filter(Boolean).join(" "));
      setFooter(tr("Playing {name}.", { name: nameOf(playlist) }), success);
      return;
    }
    if (action === "save") {
      const target = words ? application.findLibraryPlaylists(words).find((playlist) => playlist.name.toLocaleLowerCase() === words.toLocaleLowerCase() || (playlist.saved && /^saved$/iu.test(words))) : null;
      const saved = await application.saveToLibrary({ from: "now_playing", ...(target ? { playlistId: target.id } : words ? { playlistName: words } : {}) }, { repeats: false });
      const where = saved.playlist.saved ? tr("Saved") : saved.playlist.name;
      const text = !saved.added ? tr("Already in {name}.", { name: where }) : saved.playlist.saved ? tr("Saved.") : tr("Saved to {name}.", { name: where });
      addMoondogMessage(text);
      setFooter(text, success);
      return;
    }
    // A playlist link: a copy in the library, and its songs in the listener's taste when they made it or say taste.
    if (action === "import") {
      const parts = words.split(/\s+/u);
      const choice = parts.find((word) => ["taste", "no-taste"].includes(word));
      const link = parts.filter((word) => word !== choice).join(" ").trim();
      if (!link) throw new Error(tr("Add a playlist link or file after /library import."));
      setFooter(tr("Reading the playlist…"));
      if (PLAYLIST_FILE.test(typedPath(words)) && !/^https?:/iu.test(words)) {
        const { playlist, added, on_device: here, left_out: leftOut } = await application.importPlaylistFile({ file: typedPath(words) }, { cwd });
        addMoondogMessage([tr("Imported {name}.", { name: playlist.name }), tr.n(added, "{count} song came in.", "{count} songs came in."),
          tr("From your own files: {count}.", { count: tr.number(here) }), leftOut ? tr("Songs that couldn't be recognized: {count}.", { count: tr.number(leftOut) }) : ""].filter(Boolean).join(" "));
        setFooter(tr("Imported {name}.", { name: playlist.name }), success);
        return;
      }
      const imported = await application.importPlaylistFromLink({ link, ...(choice ? { taste: choice === "taste" } : {}) });
      let counted;
      if (imported.partial && (imported.total === null || imported.total === imported.read)) {
        counted = tr("Partial playlist · {songs} available.", { songs: tr.n(imported.read, "{count} song", "{count} songs") });
      } else if (imported.total > imported.added) {
        counted = tr("{added} of {total} songs came in.", { added: imported.added, total: imported.total });
      } else counted = tr.n(imported.added, "{count} song came in.", "{count} songs came in.");
      const taste = imported.taste === "added" ? tr("It now shapes your taste.")
        : imported.taste === "failed" ? tr("It couldn't shape your taste this time.")
          : tr("It doesn't shape your taste; add taste after the link if it should.");
      addMoondogMessage(`${tr("Imported {name}.", { name: imported.playlist.name })} ${counted} ${taste}`);
      setFooter(tr("Imported {name}.", { name: imported.playlist.name }), success);
      // A playlist that shapes the taste shows the profile it now reads, as any import into the profile does.
      if (imported.taste === "added") await openProfile({ imported: true }).catch(() => {});
      return;
    }
    // A copy on Spotify: made by the first export, brought up to date by a later one. replace overwrites a copy changed there.
    if (action === "export") {
      const replace = rest.at(-1) === "replace";
      const wanted = (replace ? rest.slice(0, -1) : rest).join(" ").trim();
      const [playlist] = application.findLibraryPlaylists(wanted);
      if (!playlist || !wanted) throw new Error(tr("No playlist is called “{name}”.", { name: wanted }));
      setFooter(tr("Sending {name} to Spotify…", { name: nameOf(playlist) }));
      const sent = await application.exportLibraryPlaylist({ playlistId: playlist.id, service: "spotify", replace });
      if (sent.state === "changed_on_service") {
        addMoondogMessage(tr("{name} was changed on Spotify since the last export, so nothing was sent. Add replace after the name to overwrite it there.", { name: nameOf(playlist) }));
        return;
      }
      if (!["created", "updated"].includes(sent.state)) {
        addMoondogMessage(sent.state === "empty" ? tr("{name} has no songs to send.", { name: nameOf(playlist) }) : tr("None of its songs could be found."));
        return;
      }
      const text = sent.state === "updated" ? tr("Updated {name} on Spotify.", { name: nameOf(playlist) }) : tr("{name} is now on Spotify.", { name: nameOf(playlist) });
      addMoondogMessage([text, tr.n(sent.exported, "{count} song went over.", "{count} songs went over."),
        sent.not_found ? tr("Some songs couldn't be found.") : "",
        sent.left_out_made ? tr("Moondog's tracks stay here; Spotify can't hold them.") : "", sent.url].filter(Boolean).join(" "));
      setFooter(text, success);
      return;
    }
    throw new Error(tr("Use /library to see the available commands."));
  };

  const removeLifecycleListeners = () => {
    signalTarget.removeListener("SIGTERM", handleSigterm);
    signalTarget.removeListener("SIGHUP", handleSighup);
    signalTarget.removeListener(
      "uncaughtExceptionMonitor",
      handleUncaughtFailure,
    );
  };

  const cleanup = () => {
    if (cleanedUp) return;
    try { savePendingConversation(); } catch { /* Terminal cleanup must still run when storage is unavailable. */ }
    cleanedUp = true;
    clearTimeout(watchTimer);
    stopFollowingReplies?.();
    stopWatchingModel?.();
    stopModelSwitch?.();
    stopWatchingFirstRun?.();
    stopWatchingPreviews?.();
    stopWatchingStream?.();
    stopWatchingLost?.();
    stopWatchingSetup?.();
    clearInterval(indicator);
    indicator = null;
    clearInterval(homeMotion);
    homeMotion = null;
    localCommandController?.abort();
    transportController.abort();
    importAuthController?.abort();
    importReadController?.abort();
    lyricController?.abort();
    updateCheckController.abort();
    const importClosed = importSave
      ? importSave.catch(() => {}).then(discardPreparedImport)
      : discardPreparedImport();
    removeLifecycleListeners();
    try {
      if (startAttempted) tui.stop();
    } catch (error) {
      try {
        terminal.showCursor();
      } catch {}
      try {
        terminal.stop();
      } catch {}
      throw error;
    } finally {
      resolveStopped(importClosed);
    }
  };

  const shutdown = (request) => {
    exitRequest = request;
    // A reply still running stops with the room, and so does a track it is making.
    if (!leave) try { activeRuntime.abort(); } catch { /* Nothing was running. */ }
    cleanup();
    // The spoken line that closes Eclipse, the last thing on The Dark Side of the Moon.
    try {
      if (leave && room.slots[0].turn) terminal.write(`\n ${tr("The reply goes on. Open Moondog again to read it.")}\n`);
      terminal.write(`\n ${theme.faint("\"There is no dark side of the moon, really. Matter of fact, it's all dark.\"")}\n\n`);
    } catch {}
  };

  const terminate = (exitCode) => {
    try {
      activeRuntime.abort();
    } finally {
      signalTarget.exitCode = exitCode;
      cleanup();
    }
  };

  function handleSigterm() {
    terminate(143);
  }

  function handleSighup() {
    terminate(129);
  }

  function handleUncaughtFailure() {
    try {
      activeRuntime.abort();
    } catch {}
    try {
      cleanup();
    } catch {}
  }

  leave?.signal.addEventListener("abort", () => { if (!cleanedUp) shutdown(); }, { once: true });
  leave?.interrupt.addEventListener("abort", () => void room.close({ mode: "interrupt" }), { once: true });
  signalTarget.once("SIGTERM", handleSigterm);
  signalTarget.once("SIGHUP", handleSighup);
  signalTarget.once("uncaughtExceptionMonitor", handleUncaughtFailure);

  const choose = async (items, currentValue, title, paragraphs) => {
    if (items.length === 0) return undefined;
    return await new Promise((resolve) => {
      let overlay;
      const finish = (value) => {
        overlay.hide();
        // The first run may have closed while the menu was open, so focus goes where the room is now.
        if (firstRunView) tui.setFocus(firstRunView);
        else if (profileView) tui.setFocus(profileView);
        else { tui.setFocus(editor); editor.focused = !homeFocused; }
        tui.requestRender();
        resolve(value);
      };
      let menu;
      if (paragraphs) {
        menu = new HistoryImportView({
          tui, getTheme, getText: () => tr, getRows: () => Math.max(1, terminal.rows - 2 - (terminal.rows >= 20 ? 2 : 1)),
          onAction: ({ type }) => finish(items.find((item) => item.value === type)),
        });
        menu.setState({ page: "reviewChoice", review: { title, paragraphs, actions: items.map((item) => ({ type: item.value, label: item.label })) } });
        menu.selected = Math.max(0, items.findIndex((item) => item.value === currentValue));
      } else {
        menu = new ListeningMenu({ items, currentValue, title, getTheme, getText: () => tr, getRows: () => terminal.rows });
        menu.onSelect = (item) => finish(item);
        menu.onCancel = () => finish(undefined);
      }
      overlay = tui.showOverlay(menu, paragraphs
        ? { width: "100%", anchor: "top-center", margin: { top: 2 } }
        : { width: "86%", maxHeight: "100%", anchor: "center", margin: 1 });
    });
  };

  const closeProfile = () => {
    if (!profileView) return;
    profileView = null;
    profileSnapshot = null;
    homeVisible = profileReturnHome;
    homeFocused = false;
    tui.setFocus(editor);
    setFooter(tr("Profile closed · /taste opens it again."));
    tui.requestRender(true);
  };

  const refreshProfile = async () => {
    const snapshot = await readTasteReviewProfile(application);
    if (cleanedUp || !profileView) return;
    profileSnapshot = snapshot;
    profileView.setModel(buildTasteProfileModel(snapshot, tr));
    profileNeedsRefresh = false;
    void updateHomeLyrics();
    renderHeader();
  };

  const profileTask = async (action) => {
    if (busy || !profileView) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (!cleanedUp) setFooter(tr("That didn't work: {error}", { error: error.message }), failure);
    } finally {
      setBusy(false);
      if (!cleanedUp && profileView && !tui.hasOverlay()) tui.setFocus(profileView);
    }
  };

  const inspectProfileSubject = async (subject) => {
    if (profileNeedsRefresh) {
      await refreshProfile();
      setFooter(tr("Profile updated. Pick a song or artist."), success);
      return;
    }
    const evidenceItems = subject.evidence?.length ? subject.evidence
      : subject.evidenceId ? [{ id: subject.evidenceId, source: tr("From your profile") }] : [];
    const selected = await choose([
      ...(subject.target?.entityType === "track" && application.musicSimilarityReady?.() ? [{
        value: "discover", label: tr("Find more like this"), description: tr("Start a request from this track that you can edit"),
      }] : []),
      ...(evidenceItems.length ? [{ value: "evidence", label: tr("Why it's here"), description: tr("Where this comes from and what it can't tell me") }] : []),
      ...(typeof runProfileAction === "function" ? [
        { value: "like", label: tr("I like this"), description: subject.kind === "track" ? tr("Tell Moondog you like this track") : tr("Tell Moondog you like this artist") },
        { value: "avoid", label: tr("Keep it out"), description: subject.kind === "track" ? tr("Leave this track out of suggestions") : tr("Leave this artist out of suggestions") },
        ...(subject.correctionId ? [{ value: "retract", label: tr("Undo my choice"), description: tr("Go back to what your listening says") }] : []),
      ] : []),
      { value: "back", label: tr("Back"), description: tr("Keep looking around") },
    ], undefined, subject.label);
    if (!selected || selected.value === "back" || cleanedUp || !profileView) return;
    if (selected.value === "discover") {
      const draft = editor.getText();
      if (draft.trimStart().startsWith("/")) {
        setFooter(tr("You have a command half-typed. Finish or clear it first."), warning);
        return;
      }
      const target = subject.target;
      const text = draftWithProfileTrack(draft, profileDiscoveryDraft, target, tr("Find me 3 songs to go to from here, and tell me why each one."));
      if (!text) return;
      profileDiscoveryDraft = target;
      libraryLocation = null;
      editor.setText(text);
      profileReturnHome = false;
      closeProfile();
      enterConversation();
      setFooter(runtimeStatus.state === "configured"
        ? tr("Request ready · edit it, then press Enter.")
        : tr("Request ready · /model connects a model first."), runtimeStatus.state === "configured" ? success : warning);
      return;
    }
    if (selected.value === "evidence") {
      let evidence = evidenceItems[0];
      if (evidenceItems.length > 1) {
        const choice = await choose(evidenceItems.map((item) => ({
          value: item.id, label: item.source, description: tr("From your profile"),
        })), undefined, tr("Which evidence?"));
        if (!choice || cleanedUp) return;
        evidence = evidenceItems.find((item) => item.id === choice.value);
      }
      const explanation = await application.explainProfileEvidence({ evidenceId: evidence.id });
      if (cleanedUp || !profileView) return;
      const explanationLines = [
        tr("Why it's here"), evidence.source, "",
        explanation.basis_summary,
        "", tr("What it can't tell me"), explanation.interpretation_limit,
        ...(Number.isFinite(explanation.confidence) ? ["", tr("How sure: {percent}%", { percent: Math.round(explanation.confidence * 100) })] : []),
        "",
      ];
      // Add to the rebuilt subject's own lines; the selected subject may still show an earlier explanation.
      const model = buildTasteProfileModel(profileSnapshot, tr);
      model.subjects = model.subjects.map((item) => item.key === subject.key ? {
        ...item, detailLines: [...explanationLines, ...item.detailLines].filter((line) => typeof line === "string").map(sanitizeTerminalText),
      } : item);
      profileView.setModel(model);
      setFooter(tr("Here's the evidence. PgUp/PgDn to scroll, Enter for actions."));
      return;
    }
    const target = subject.target;
    const args = selected.value === "retract" ? ["retract", subject.correctionId]
      : ["correct", ...(target.entityType === "track"
        ? ["--track", target.label, "--by", target.artistCredit]
        : ["--artist", target.label]), `--${selected.value}`];
    setFooter(tr("Saving your choice..."));
    await runProfileAction(args);
    if (cleanedUp || !profileView) return;
    const receipt = selected.value === "retract" ? tr("Undone: {name}", { name: subject.label })
      : selected.value === "like" ? tr("Liked: {name}", { name: subject.label }) : tr("Kept out: {name}", { name: subject.label });
    const named = subject.kind === "track" ? tr("{title} by {artist}", { title: subject.label, artist: target.artistCredit }) : subject.label;
    addMoondogMessage(selected.value === "retract"
      ? tr("Done. I'll read {name} from your listening again, without your earlier choice.", { name: named })
      : selected.value === "like"
        ? tr("Noted. You like {name}.\n\nYour listening history stays as it was.", { name: named })
        : tr("Noted. I'll leave {name} out of suggestions.\n\nYour listening history stays as it was.", { name: named }));
    profileReturnHome = false;
    profileNeedsRefresh = true;
    try {
      await refreshProfile();
      setFooter(tr("{receipt}.", { receipt }), success);
    } catch (error) {
      setFooter(tr("{receipt}. The profile didn't refresh; Ctrl+R tries again.", { receipt }), warning);
    }
  };

  const openProfile = async ({ imported = false } = {}) => {
    if (application.profileServicesReady?.() === false) {
      addMoondogMessage(tr("## Is there anybody out there?\n\nNot yet. Your profile starts with your listening history.\n\nType `/import`, pick your music service, and bring in your history, your library, or a public playlist. Then come back here to see what it says about you, and tell me what I got wrong.\n\nEverything stays on this machine. You don't need a model or a Spotify sign-in."));
      setFooter(tr("No profile yet. /import brings in your history."));
      return;
    }
    if (typeof application.getProfileSummary !== "function") {
      addTasteReport(await application.runLocalCommand("taste", runtimeStatus));
      return;
    }
    const snapshot = await readTasteReviewProfile(application);
    if (cleanedUp) return;
    profileSnapshot = snapshot;
    profileNeedsRefresh = false;
    profileReturnHome = homeVisible;
    profileView = new TasteProfileView({
      model: buildTasteProfileModel(snapshot, tr), getTheme, getText: () => tr,
      getRows: () => Math.max(1, terminal.rows - 2 - (terminal.rows >= 20 ? 2 : 1)),
    });
    profileView.onSelect = (subject) => { void profileTask(() => inspectProfileSubject(subject)); };
    profileView.onClose = closeProfile;
    profileView.onRefresh = () => { void profileTask(async () => {
      await refreshProfile();
      setFooter(tr("Profile updated."), success);
    }); };
    profileView.onReport = () => {
      const snapshot = profileSnapshot;
      closeProfile();
      addTasteReport(snapshot);
      setFooter(tr("Full report above. /taste opens the profile again."));
    };
    homeFocused = false;
    tui.setFocus(profileView);
    setFooter(imported ? tr("Imported. Here's your profile with everything so far.") : tr("Pick a song or artist. Enter shows why it's here."), success);
    tui.requestRender(true);
  };

  // A model switch keeps the saved effort; the new runtime limits it to what the model supports.
  const runtimeSelection = (provider, model, effort) => ({ provider, model, ...(effort ? { effort } : {}) });
  const replaceRuntime = async (selection) => {
    if (typeof rebuildRuntime !== "function") {
      throw new Error(tr("Runtime rebuilding is unavailable in this launch mode."));
    }
    const nextRuntime = await rebuildRuntime(selection);
    const nextStatus = nextRuntime.publicStatus();
    const previousRuntime = activeRuntime;
    activeRuntime = room.slots[0].runtime = nextRuntime;
    runtimeStatus = nextStatus;
    try {
      previousRuntime.reset();
    } catch {}
    renderHeader();
    tui.requestRender(true);
    // A model that can answer now, such as one signed in from the window, may end the first run.
    void refreshFirstRun();
    return nextStatus;
  };
  // A model the listener asked the agent for in words, switched to as /model does once the reply ends.
  // The terminal stays busy while it switches, so a message queued during the reply waits for the new model.
  const applyModelAskedFor = async () => {
    const selection = modelAskedFor;
    modelAskedFor = null;
    if (!selection || cleanedUp || busy) { modelAskedFor ??= selection; return; }
    setBusy(true);
    let status = null;
    try {
      status = await replaceRuntime(runtimeSelection(selection.provider, selection.model, selection.effort ?? runtimeStatus.effort)).catch(() => null);
    } finally {
      setBusy(false);
    }
    if (status?.state === "configured") setFooter(tr("Model ready."), success);
    settleQueue();
  };
  const stopModelSwitch = application.modelSwitch?.subscribe?.(({ application: from, selection }) => {
    if (from !== application) return;
    modelAskedFor = selection;
    if (!busy) void applyModelAskedFor();
  });
  // The window saved another model, or a sign-in that lets this side answer. The terminal's own
  // choices rebuild at once, so their saves find this agent already on them.
  const followModel = async () => {
    if (cleanedUp || busy || typeof rebuildRuntime !== "function") return;
    modelChangedElsewhere = false;
    await replaceRuntime().catch(() => {});
  };
  // The window's endpoints reach /model here; an agent on an endpoint that changed is rebuilt, since its
  // address or key may have. The window's menu list and its per-conversation choices don't move this one.
  const stopWatchingModel = watchModelSettings?.((selection, changed) => {
    if (changed === "models" || changed === "roles") return;
    if (changed === "endpoints") void refreshEndpoints?.();
    const onEndpoint = changed === "endpoints" && /^(?:endpoint-|moondog$)/u.test(String(runtimeStatus.provider ?? ""));
    if (!onEndpoint && !runtimeBehindSelection(runtimeStatus, selection)) return;
    modelChangedElsewhere = true;
    void followModel();
  });

  const refreshCatalog = async (options) => {
    try { return await refreshModels(options); }
    catch (error) {
      if (options.signal?.aborted) throw options.signal.reason;
      return [{ provider: options.provider ?? "catalog", state: "failed" }];
    }
  };

  // The first run passes its own `say`, so its page tells what happened instead of the conversation.
  // A switch returns the new agent's status.
  const selectModel = async (args, { say = addMoondogMessage } = {}) => {
    if (args.length > 2) throw new Error(tr("Usage: /model [provider] [model], or /model refresh [provider]."));
    const describeRefresh = results => results.map(result => [`${result.provider}: ${result.state}`,
      result.count !== undefined ? ` (${tr.n(result.count, "{count} current model", "{count} current models")})` : "",
      result.skipped ? `; ${tr.n(result.skipped, "{count} incompatible entry skipped", "{count} incompatible entries skipped")}` : "",
      result.state === "failed" ? `; ${tr("previous catalog retained")}` : ""].join("")).join("\n");
    if (args[0]?.toLowerCase() === "refresh") {
      if (!refreshModels) throw new Error(tr("Catalog refresh is unavailable in this launch mode."));
      setFooter(tr("Refreshing public model metadata... Ctrl+C cancels."));
      const results = await refreshCatalog({ provider: args[1]?.toLowerCase(), force: true, signal: localCommandController?.signal });
      if (cleanedUp) return;
      enterConversation();
      addMoondogMessage(tr("Model choices refreshed from Pi’s public catalog (pi.dev).\n\n{results}\n\nYour selected model and conversation are unchanged.", { results: describeRefresh(results) }));
      setFooter(tr("Catalog checked. /model opens the updated choices."));
      return;
    }

    const availableProviders = providers()
      .filter((provider) => provider.modelCount > 0)
      .sort((left, right) => {
        // The one in use, then OpenAI, Anthropic, Google and xAI, as the window lists them.
        const featured = ["openai", "anthropic", "google", "xai"];
        const priority = (provider) => {
          if (provider.id === runtimeStatus.provider) return 0;
          const at = featured.indexOf(provider.id);
          return at === -1 ? featured.length + 1 : at + 1;
        };
        return (
          priority(left) - priority(right) ||
          left.name.localeCompare(right.name)
        );
      });
    let providerId = args[0]?.toLowerCase();
    let modelId = args[1];
    while (true) {
      if (providerId) {
        if (!availableProviders.some((provider) => provider.id === providerId)) {
          throw new Error(tr("Unknown Pi provider: {provider}", { provider: providerId }));
        }
      } else {
        const selectedProvider = await choose(
          availableProviders.map((provider) => ({
            value: provider.id, label: provider.id,
            description: `${provider.name} - ${tr.n(provider.modelCount, "{count} model", "{count} models")}`,
          })),
          runtimeStatus.provider,
          tr("Choose a model provider"),
        );
        if (!selectedProvider) {
          setFooter(tr("Model unchanged."));
          return;
        }
        providerId = selectedProvider.value;
      }
      let catalogNote = "";
      if (refreshModels) {
        setFooter(tr("Checking public model catalog... Ctrl+C cancels."));
        const results = await refreshCatalog({ provider: providerId, signal: localCommandController?.signal });
        if (cleanedUp) return;
        if (results.some(result => result.state === "failed")) catalogNote = tr(" (cached/bundled fallback)");
        setFooter(results.some(result => result.state === "failed") ? tr("Catalog unavailable; showing retained choices. /model refresh retries.") : tr("Choose a model. Esc goes back."));
      }
      const availableModels = models(providerId);
      if (modelId) {
        if (!availableModels.some((model) => model.id === modelId)) {
          throw new Error(tr("Unknown {provider} model: {model}", { provider: providerId, model: modelId }));
        }
      } else {
        const selectedModel = await choose(
          availableModels.map((model) => ({
            value: model.id, label: model.id,
            description: `${model.name}${model.reasoning ? tr(" - reasoning") : ""}${model.catalogNote ? ` - ${model.catalogNote}` : ""}`,
          })),
          runtimeStatus.provider === providerId ? runtimeStatus.model : undefined,
          tr("Choose a model for {provider}{note}", { provider: providerId, note: catalogNote }),
        );
        if (!selectedModel) {
          if (!args[0] && availableModels.length && !cleanedUp) {
            providerId = undefined;
            continue;
          }
          setFooter(tr("Model unchanged."));
          return;
        }
        modelId = selectedModel.value;
      }
      break;
    }

    localCommandController?.signal.throwIfAborted();
    // Saving settings and replacing a runtime is one existing switch transaction.
    // Only the preceding catalog check is cancellable; never claim an aborted
    // switch after its settings write or authentication work has begun.
    setBusy(true);
    setFooter(tr("Loading {model}...", { model: `${providerId}/${modelId}` }));
    const status = await replaceRuntime(runtimeSelection(providerId, modelId, runtimeStatus.effort));
    // Moondog's own model brings its vision and web search, as choosing it in the window does.
    const followed = await followChatModel({ provider: providerId, model: modelId }, environment).catch(() => []);
    say(
      status.state === "configured"
        ? tr("Now talking through `{model}`. This conversation and what I remember carry over.", { model: `${providerId}/${modelId}` })
        : status.reason === "provider_authentication_required"
          ? tr("Saved `{model}`, but you're not signed in yet. Run `/auth {provider}` to connect it.", { model: `${providerId}/${modelId}`, provider: providerId })
          : tr("Saved `{model}`, but I can't reach it yet (`{reason}`).", { model: `${providerId}/${modelId}`, reason: status.reason }),
    );
    if (followed.length) say(tr("Vision and web search are back on auto, where Moondog sees images and searches the web itself. `/model roles` shows them."));
    setFooter(
      status.state === "configured" ? tr("Model ready.") : tr("Model saved, not connected yet."),
      status.state === "configured" ? success : warning,
    );
    return status;
  };

  const selectEffort = async (args) => {
    if (args.length > 1) throw new Error(tr("Use /effort, or /effort <level>."));
    if (runtimeStatus.state !== "configured") throw new Error(tr("Choose a model with /model first."));
    const model = `${runtimeStatus.provider}/${runtimeStatus.model}`;
    if ((runtimeStatus.effort_levels ?? []).length < 2) throw new Error(tr("`{model}` has no effort levels to choose from.", { model }));
    // Every model that thinks is offered the same scale; a level it lacks reaches it as the nearest lighter one.
    const levels = EFFORT_SCALE;
    let effort = args[0]?.toLowerCase();
    if (effort && effort !== "default" && !EFFORT_LEVELS.includes(effort)) {
      throw new Error(tr("`{model}` supports: {levels}, or default.", { model, levels: levels.join(", ") }));
    }
    if (!effort) {
      const descriptions = {
        off: tr("No extra thinking"),
        minimal: tr("The least thinking"),
        low: tr("Quick answers"),
        medium: tr("Between speed and depth"),
        high: tr("Thinks more before answering"),
        xhigh: tr("Thinks longer; slower and costs more"),
        max: tr("Thinks the most; slowest and costs the most"),
      };
      const selected = await choose([
        { value: "default", label: "default", description: tr("Moondog's default: thinking off where the model allows it") },
        ...levels.map(level => ({ value: level, label: level, description: descriptions[level] ?? "" })),
      ], runtimeStatus.effort ?? "default", tr("Choose how hard {model} thinks", { model }));
      if (!selected) {
        setFooter(tr("Effort unchanged."));
        return;
      }
      effort = selected.value;
    }
    setBusy(true);
    const status = await replaceRuntime(runtimeSelection(runtimeStatus.provider, runtimeStatus.model,
      effort === "default" ? undefined : effort));
    addMoondogMessage(status.thinking_level
      ? tr("`{model}` now thinks at `{effort}`. This conversation carries over.", { model, effort: status.thinking_level })
      : tr("`{model}` is back to Moondog's default effort.", { model }));
    setFooter(tr("Effort saved."), success);
  };

  const authenticate = async (args, { say = addMoondogMessage } = {}) => {
    if (args.length > 1) {
      throw new Error(tr("Use /auth or /auth <provider>. Type API keys only into the hidden prompt that follows."));
    }
    if (typeof runAuth !== "function") {
      throw new Error(tr("Sign-in isn't available when Moondog is started this way."));
    }

    const availableProviders = [...providers(), ...serviceKeyProviders].filter((provider) =>
      supportedAuthProviderIds.includes(provider.id),
    );
    const serviceKey = (id) => serviceKeyProviders.find((provider) => provider.id === id);
    let providerId = args[0]?.toLowerCase() ?? runtimeStatus.provider;
    if (!providerId || !supportedAuthProviderIds.includes(providerId)) {
      if (args[0]) throw new Error(tr("I can't sign in to that provider. Type /auth to see the ones I can."));
      const selectedProvider = await choose(
        availableProviders.map((provider) => ({
          value: provider.id,
          label: provider.name,
          description: `${provider.id} - ${provider.id === "openai" ? tr("ChatGPT sign-in or API key") : serviceKey(provider.id) ? tr("Web search key") : tr("API key")}`,
        })),
        runtimeStatus.provider ?? "openai",
        tr("Sign in to a model or web search service"),
      );
      if (!selectedProvider) {
        setFooter(tr("Sign-in cancelled."));
        return;
      }
      providerId = selectedProvider.value;
    }

    // OpenAI takes a ChatGPT subscription or an API key.
    let chatgpt = false;
    if (providerId === "openai") {
      const way = await choose([
        { value: "chatgpt", label: tr("ChatGPT subscription"), description: tr("Sign in with ChatGPT in your browser") },
        { value: "key", label: tr("API key"), description: tr("Paste an OpenAI API key") },
      ], "chatgpt", tr("How do you want to use OpenAI?"));
      if (!way) {
        setFooter(tr("Sign-in cancelled."));
        return;
      }
      chatgpt = way.value === "chatgpt";
    }

    setFooter(tr("Opening {provider} sign-in...", { provider: providerId }));
    tui.stop({ preserveScreen: true });
    try {
      await runAuth(providerId, { chatgpt });
    } finally {
      if (!cleanedUp) {
        tui.start();
        // Pi may retain a queued render from before the authentication pause.
        tui.requestRender(true);
      }
    }
    if (cleanedUp) return;

    if (typeof rebuildRuntime === "function") {
      const currentSelection = runtimeStatus.provider && runtimeStatus.model
        ? runtimeSelection(runtimeStatus.provider, runtimeStatus.model, runtimeStatus.effort)
        : undefined;
      const status = await replaceRuntime(currentSelection);
      const search = application.webLookup?.("search");
      say(
        serviceKey(providerId)
          ? search
            ? tr("Saved the {service} key. Web search goes through {provider}.", { service: serviceKey(providerId).name, provider: search.name })
            : tr("Saved the {service} key, but web search still isn't ready. Run `/web status` to see why.", { service: serviceKey(providerId).name })
          : status.state === "configured"
          ? tr("Signed in. Talking through `{model}`.", { model: `${status.provider}/${status.model}` })
          : tr("Signed in. Run `/model {provider}` to pick a model.", { provider: providerId }),
      );
    } else {
      say(tr("Signed in. Restart Moondog to use it."));
    }
    setFooter(tr("Signed in."), success);
  };

  // The invite code for Moondog's own model: saved once the gateway takes it, shown, or removed.
  const manageInvite = async (args) => {
    if (typeof runInvite !== "function") throw new Error(tr("Invite codes aren't available when Moondog is started this way."));
    if (args.length > 1) throw new Error(tr("Use /invite, /invite <code>, or /invite remove."));
    const result = await runInvite(args);
    await refreshEndpoints?.();
    if (result.action === "remove") {
      addMoondogMessage(tr("Removed the invite code."));
      setFooter(tr("Invite code removed."), success);
    } else if (!result.saved) {
      addMoondogMessage(tr("No invite code is saved. Type `/invite <code>` to use yours."));
    } else if (result.action === "save") {
      addMoondogMessage(result.becameDefault ? tr("Saved. Moondog's own model now answers.")
        : tr("Saved. Type `/model moondog/moondog` to talk through Moondog's own model."));
      setFooter(tr("Invite code saved."), success);
    } else {
      addMoondogMessage(tr("An invite code is saved. Moondog's own model can answer."));
    }
  };

  // Endpoints: the list, one added on the paused terminal with its key out of sight, or one removed.
  // /model then offers their models.
  const manageEndpoints = async (args) => {
    if (typeof runEndpoint !== "function") throw new Error(tr("Endpoints aren't available when Moondog is started this way."));
    const action = args[0]?.toLowerCase() ?? "list";
    if (!["list", "add", "remove"].includes(action) || (action === "add" && args.length > 1) || (action === "list" && args.length > 1)) {
      throw new Error(tr("Use /endpoint, /endpoint add, or /endpoint remove <id>."));
    }
    if (action === "list") {
      const endpoints = await runEndpoint(["list"], { quiet: true });
      addMoondogMessage(endpoints.length
        ? endpoints.map((endpoint) => `- \`${endpoint.id}\` ${endpoint.name}`).join("\n") + `\n\n${tr("Type `/model <id>` to talk through one, or `/endpoint add` to add another.")}`
        : tr("No endpoints yet. `/endpoint add` adds any service that speaks OpenAI's or Anthropic's API, by its address."));
      setFooter(tr("Endpoints listed."));
      return;
    }
    let result;
    if (action === "add") {
      tui.stop({ preserveScreen: true });
      try {
        result = await runEndpoint(["add"]);
      } finally {
        if (!cleanedUp) {
          tui.start();
          tui.requestRender(true);
        }
      }
      if (cleanedUp) return;
    } else {
      result = await runEndpoint(["remove", ...args.slice(1)], { quiet: true });
    }
    await refreshEndpoints?.();
    if (action === "add") {
      addMoondogMessage(result.defaultModel
        ? tr("Saved {name}. `{model}` now answers. Type `/model {id}` to pick another.", { name: result.name, model: result.defaultModel, id: result.id })
        : tr("Saved {name}. Type `/model {id}` to pick one of its models.", { name: result.name, id: result.id }));
      setFooter(tr("Endpoint saved."), success);
    } else {
      addMoondogMessage(tr("Removed {name} and its key.", { name: result.name }));
      setFooter(tr("Endpoint removed."), success);
    }
  };

  const showImportedListeningProfile = async () => {
    void updateHomeLyrics();
    try {
      const profile = await application.runLocalCommand("taste", runtimeStatus);
      addTasteReport(profile, {
        before: tr("Here's everything I can read so far, including anything you imported before."),
        after: tr("Type `/taste` to open any song or artist and see why it's here. `/taste report` brings this report back."),
      });
      if (typeof application.getProfileSummary === "function") await openProfile({ imported: true });
      else setFooter(tr("Imported. /taste opens your profile."), success);
    } catch (error) {
      addMoondogMessage(
        tr("Your history was imported, but I couldn't show the profile: {error}\n\nNothing was lost. Type `/taste` to try again.", { error: error.message }),
      );
      setFooter(tr("Imported. The profile didn't open; try /taste."), warning);
    }
  };

  function discardPreparedImport() {
    const pending = preparedImport;
    preparedImport = null;
    return pending?.close?.();
  }

  const setImportPage = (page, details = {}) => {
    importPage = page;
    importView?.setState({ page, origin: importOrigin, provider: importProvider, spotify: application.spotifyStatus?.(), lastfm: lastfmAccess, ...details });
    tui.requestRender(true);
  };

  const closeImport = ({ restore = true } = {}) => {
    discardPreparedImport();
    importView = null;
    if (restore) homeVisible = importReturnHome;
    homeFocused = false;
    tui.setFocus(profileView ?? editor);
    setFooter(tr("Import closed. Nothing changed."));
    tui.requestRender(true);
  };

  // A stopped provider read can settle after the listener starts another one.
  // Release a late preview and let Escape restore the guide immediately.
  async function waitForImportPreview(reading, signal) {
    const stopped = Promise.withResolvers();
    const stop = () => stopped.reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      return await Promise.race([Promise.resolve(reading).then(async prepared => {
        if (signal.aborted) {
          await prepared?.close?.();
          signal.throwIfAborted();
        }
        return prepared;
      }), stopped.promise]);
    } finally { signal.removeEventListener("abort", stop); }
  }

  const inspectImport = async (filePath) => {
    discardPreparedImport();
    importOrigin = "file";
    const view = importView;
    view.setPath(filePath);
    const controller = new AbortController();
    importReadController = controller;
    const { signal } = controller;
    setBusy(true);
    setImportPage("working", { message: tr("Reading your file..."), cancellable: true });
    setFooter(tr("Reading the file. Nothing is added until you say so."));
    try {
      if (typeof prepareImport !== "function") throw new Error(tr("Reading files isn't available when Moondog is started this way."));
      const onProgress = ({ stage, count, total }) => {
        if (cleanedUp || importView !== view || signal.aborted) return;
        const labels = importHistoryStrings(importLocale());
        if (stage === "comparing") setImportPage("working", { message: labels.comparing, cancellable: true });
        if (stage === "files" && total) setImportPage("working", { message: `${labels.filesRead} · ${tr.number(count)}/${tr.number(total)}`, cancellable: true });
      };
      const prepared = await waitForImportPreview(prepareImport(filePath, { provider: importProvider, signal, onProgress }), signal);
      if (signal.aborted || cleanedUp || importView !== view) { await prepared.close?.(); return; }
      if (!importProvider) {
        importProvider = prepared.preview.kind === "library" ? "apple" : prepared.provider === "listenbrainz" ? "other" : ["youtube_music", "qq_music", "netease"].includes(prepared.provider) ? prepared.provider : "spotify";
        importFileReturn = { apple: "appleQuick", other: "other", youtube_music: "youtube_music", qq_music: "qq_music", netease: "netease" }[importProvider] ?? "spotifyHistory";
      }
      preparedImport = prepared;
      setImportPage("preview", { preview: prepared.preview });
      setFooter(tr("Here's what's inside. Nothing is added until you import it."), success);
    } catch (error) {
      if (!cleanedUp && importView === view && !signal.aborted) {
        setImportPage("file", { error: sanitizeTerminalText(error.message) });
        setFooter(tr("Nothing imported. Your path is still there to fix."), warning);
      }
    } finally {
      if (importReadController === controller) importReadController = null;
      setBusy(false);
      if (!cleanedUp && importView === view) {
        if (signal.aborted) { setImportPage("file"); setFooter(tr("Stopped. Nothing imported.")); }
        tui.setFocus(view);
      }
    }
  };

  const inspectRecentListening = async () => {
    discardPreparedImport();
    importOrigin = "quick";
    const view = importView;
    const controller = new AbortController();
    importReadController = controller;
    setBusy(true);
    setImportPage("working", { message: tr("Asking Spotify for your library and recent listening..."), cancellable: true });
    setFooter(tr("Reading from Spotify. Nothing is added until you say so."));
    const stages = {
      comparing: () => importHistoryStrings(importLocale()).comparing,
      saved_tracks: count => tr("Reading your Spotify library: {count} saved songs...", { count }),
      saved_albums: count => tr("Reading your Spotify library: {count} saved albums...", { count }),
      followed_artists: count => tr("Reading your Spotify library: {count} followed artists...", { count }),
      playlists: count => tr("Reading your Spotify library: {count} playlists...", { count }),
      playlist_items: count => tr("Reading your Spotify library: {count} playlist songs...", { count }),
      top_items: count => tr("Reading your Spotify library: {count} top artists and tracks...", { count }),
    };
    const onProgress = ({ stage, count }) => {
      if (cleanedUp || importView !== view || controller.signal.aborted || !stages[stage]) return;
      setImportPage("working", { message: stages[stage](tr.number(count)), cancellable: true });
    };
    try {
      if (typeof prepareRecentImport !== "function") throw new Error(tr("Recent listening isn't available when Moondog is started this way. A history ZIP still works."));
      const prepared = await waitForImportPreview(prepareRecentImport({ onProgress, signal: controller.signal }), controller.signal);
      if (cleanedUp || importView !== view || controller.signal.aborted) { await prepared.close?.(); return; }
      if (!prepared.preview.listeningEvents && !prepared.preview.library?.profileEvidence) {
        prepared.close?.();
        setImportPage("empty");
        setFooter(tr("Nothing to import yet. Try again later, or bring a ZIP."));
      } else {
        preparedImport = prepared;
        setImportPage("preview", { preview: prepared.preview });
        setFooter(tr("Here's what Spotify has. Nothing is added until you import it."), success);
      }
    } catch (error) {
      if (cleanedUp || importView !== view) return;
      if (controller.signal.aborted) {
        setImportPage("quick");
        setFooter(tr("Stopped. Nothing imported."));
        return;
      }
      const messages = {
        spotify_action_forbidden: tr("Spotify said no. Make sure this account is listed under User Management in your Spotify app, and that the app owner has Premium. A history ZIP works either way."),
        spotify_scope_insufficient: tr("Spotify needs one more permission. Choose Reconnect Spotify."),
        spotify_authentication_required: tr("Your Spotify sign-in has expired. Choose Reconnect Spotify."),
        spotify_quota_exceeded: tr("Your Spotify app has used up its quota for now. A downloaded history ZIP still works."),
        spotify_rate_limited: tr("Spotify wants us to slow down. Wait a minute and try again, or use a history ZIP."),
      };
      setImportPage("quick", { error: messages[error.code] ?? sanitizeTerminalText(error.message) });
      setFooter(tr("Nothing imported. Your profile is unchanged."));
    } finally {
      if (importReadController === controller) importReadController = null;
      setBusy(false);
      if (!cleanedUp && importView === view) tui.setFocus(view);
    }
  };

  // Last.fm is read by username, newest scrobbles first, with live counts; Esc stops it.
  const inspectLastfm = async (username) => {
    discardPreparedImport();
    importOrigin = "lastfm";
    const view = importView;
    const controller = new AbortController();
    importReadController = controller;
    setBusy(true);
    setImportPage("working", { message: tr("Asking Last.fm for your scrobbles..."), cancellable: true });
    setFooter(tr("Reading from Last.fm. Nothing is added until you say so."));
    const onProgress = ({ stage, count, total }) => {
      if (cleanedUp || importView !== view || controller.signal.aborted) return;
      if (stage === "comparing") {
        setImportPage("working", { message: importHistoryStrings(importLocale()).comparing, cancellable: true });
        return;
      }
      const message = stage === "loved"
        ? tr("Reading your loved tracks: {count}...", { count: tr.number(count) })
        : total > 0
          ? tr("Reading your scrobbles: {count} of {total}...", { count: tr.number(count), total: tr.number(total) })
          : tr("Reading your scrobbles: {count}...", { count: tr.number(count) });
      setImportPage("working", { message, cancellable: true });
    };
    try {
      if (typeof prepareImport !== "function") throw new Error(tr("Reading Last.fm isn't available when Moondog is started this way."));
      const prepared = await waitForImportPreview(prepareImport(username, { provider: "lastfm", onProgress, signal: controller.signal }), controller.signal);
      if (cleanedUp || importView !== view || controller.signal.aborted) { await prepared.close?.(); return; }
      preparedImport = prepared;
      setImportPage("preview", { preview: prepared.preview });
      setFooter(tr("Here's what Last.fm has. Nothing is added until you import it."), success);
    } catch (error) {
      if (cleanedUp || importView !== view) return;
      if (controller.signal.aborted) {
        setImportPage("lastfmUser");
        setFooter(tr("Stopped. Nothing imported."));
        return;
      }
      const access = ["lastfm_key_missing", "lastfm_key_invalid"].includes(error?.code);
      setImportPage(access ? "lastfmSetup" : "lastfmUser", { error: sanitizeTerminalText(error.message) });
      setFooter(tr("Nothing imported. Your profile is unchanged."), warning);
    } finally {
      if (importReadController === controller) importReadController = null;
      setBusy(false);
      if (!cleanedUp && importView === view) tui.setFocus(view);
    }
  };

  const configureLastfm = async (apiKey) => {
    const view = importView;
    setBusy(true);
    try {
      if (typeof lastfm?.save !== "function") throw new Error(tr("Last.fm access isn't available when Moondog is started this way."));
      lastfmAccess = await lastfm.save(apiKey);
      if (cleanedUp || importView !== view) return;
      setImportPage("lastfmUser");
      setFooter(tr("Last.fm access saved. Now type your username."), success);
    } catch (error) {
      if (cleanedUp || importView !== view) return;
      setImportPage("lastfmKey", { error: sanitizeTerminalText(error.message) });
      setFooter(tr("Nothing saved. Your key is still there to fix."), warning);
    } finally {
      setBusy(false);
      if (!cleanedUp && importView === view) tui.setFocus(view);
    }
  };

  const connectImportSpotify = async (clientId) => {
    const view = importView;
    const configuring = clientId !== undefined;
    setBusy(true);
    const controller = new AbortController();
    importAuthController = controller;
    setImportPage(configuring ? "working" : "signin", configuring ? { message: tr("Saving your Spotify app...") } : {});
    if (!configuring) setFooter(tr("Waiting for you to sign in to Spotify."));
    // Sign-in prints its authorization link; show it on the sign-in page instead of the raw terminal.
    const signinOutput = {
      write(value) {
        const url = String(value).match(/https:\/\/accounts\.spotify\.com\/\S+/u)?.[0];
        if (url && !cleanedUp && importView === view && importPage === "signin") setImportPage("signin", { url });
      },
    };
    try {
      if (typeof runSpotify !== "function") throw new Error(tr("Spotify isn't available when Moondog is started this way."));
      // One sign-in covers import and listening control, so a later connect never narrows it.
      await runSpotify(configuring ? ["configure", clientId] : ["login"], { signal: controller.signal, stderr: signinOutput });
      if (cleanedUp || importView !== view) return;
      if (typeof rebuildRuntime === "function") await replaceRuntime();
      if (cleanedUp || importView !== view) return;
      if (!configuring) {
        // A development-mode app refuses accounts missing from User Management, and every account
        // when its owner lacks Premium. Find out now, not halfway through an import.
        setImportPage("working", { message: tr("Checking your Spotify account...") });
        await runSpotify(["account"], { signal: controller.signal });
        if (cleanedUp || importView !== view) return;
      }
      setImportPage("quick", { message: configuring ? tr("App saved. Now connect Spotify.") : tr("Spotify is connected. Next, preview what Moondog will bring in.") });
      setFooter(configuring ? tr("App saved. Nothing imported yet.") : tr("Connected. Nothing imported yet."), success);
    } catch (error) {
      if (!cleanedUp && importView === view) {
        const message = controller.signal.aborted
          ? tr("Sign-in cancelled. If Spotify showed an error, check the redirect URI in your Spotify app, or choose Change Client ID.")
          : error?.code === "spotify_action_forbidden"
            ? tr("Spotify said no. Make sure this account is listed under User Management in your Spotify app, and that the app owner has Premium. A history ZIP works either way.")
            : sanitizeTerminalText(error.message);
        setImportPage(configuring ? "client" : "quick", { error: message });
        setFooter(tr("Nothing imported. Try again, or use a history ZIP."), warning);
      }
    } finally {
      importAuthController = null;
      setBusy(false);
      if (!cleanedUp && importView === view) tui.setFocus(view);
    }
  };

  const commitInspectedImport = async () => {
    if (!preparedImport) return;
    const pending = preparedImport;
    const preview = pending.preview;
    const view = importView;
    let saved = false;
    setBusy(true);
    setImportPage("working", { message: tr("Adding it to your profile...") });
    setFooter(tr("Saving your history on this machine..."));
    try {
      importSave = (async () => {
        const receipt = await pending.commit();
        await discardPreparedImport();
        return receipt;
      })();
      const receipt = await importSave;
      saved = true;
      importNeedsRefresh = receipt;
      if (cleanedUp) return;
      // Keep the durable result visible even if refreshing the runtime later fails.
      addMoondogMessage([
        preview.kind === "library" ? tr("## Your Apple Music library is in") : preview.kind === "collection" ? tr("## Your collection is in")
          : preview.library ? tr("## Your Spotify is in") : tr("## Your history is in"),
        [view?.previewSource(preview)[0] ?? preview.sourceLabel, preview.fileName].filter(Boolean).join(" · "),
        formatImportReceipt(preview, receipt, tr, importLocale()),
        tr("Everything from before is still here, including your choices. `/import` adds another source any time."),
      ].join("\n\n"));
      setImportPage("working", { message: tr("Saved. Reading it...") });
      setFooter(tr("History saved. Updating your profile..."));
      await refreshImportedData?.(importNeedsRefresh);
      if (cleanedUp) return;
      if (typeof rebuildRuntime === "function") await replaceRuntime();
      if (cleanedUp) return;
      importNeedsRefresh = false;
      importView = null;
      homeVisible = false;
      await showImportedListeningProfile();
    } catch (error) {
      if (cleanedUp) return;
      if (saved) {
        importView = null;
        homeVisible = false;
        profileView = null;
        tui.setFocus(editor);
        addMoondogMessage(tr("Your history is saved, but I couldn't update the profile: {error}\n\nNothing was lost. Try `/reload`, then `/taste`.", { error: sanitizeTerminalText(error.message) }));
        setFooter(tr("History saved. The profile needs another try."), warning);
      } else {
        setImportPage("preview", { preview, error: sanitizeTerminalText(error.message) });
        setFooter(tr("Not saved. See the message above."), warning);
      }
    } finally {
      setBusy(false);
      importSave = null;
      if (!cleanedUp) tui.setFocus(importView === view ? view : profileView ?? editor);
    }
  };

  const handleImportAction = async ({ type, path: filePath, clientId, username, apiKey } = {}) => {
    if (busy || cleanedUp || !importView) return;
    if (type === "inspect") { await inspectImport(filePath); return; }
    if (type === "commit") { await commitInspectedImport(); return; }
    if (type === "recent") { await inspectRecentListening(); return; }
    if (type === "inspectLastfm") { await inspectLastfm(username); return; }
    if (type === "configureLastfm") { await configureLastfm(apiKey); return; }
    if (type === "connectSpotify" || type === "configureSpotify") {
      await connectImportSpotify(type === "configureSpotify" ? clientId : undefined);
      return;
    }
    if (type === "close") { closeImport(); return; }
    if (type === "profile") {
      closeImport();
      await openProfile();
      return;
    }
    if (["openSpotify", "openSpotifySetup", "openAppleHelp", "openApplePrivacy", "openYouTube", "openQQ", "openNetEase", "openLastfm", "openLastfmApi"].includes(type)) {
      const destination = { openSpotify: "spotify", openSpotifySetup: "spotifySetup", openAppleHelp: "apple", openApplePrivacy: "applePrivacy", openYouTube: "youtube", openQQ: "qq", openNetEase: "netease", openLastfm: "lastfm", openLastfmApi: "lastfmApi" }[type];
      const url = IMPORT_GUIDE_URLS[destination];
      try {
        if (typeof openImportHelp !== "function") throw new Error(tr("Can't open a browser from here."));
        await openImportHelp(destination);
        setFooter(tr("Opened in your browser. Moondog will be here when you're back."));
      } catch {
        setImportPage(importPage, { error: tr("I couldn't open your browser. Here's the link: {url}", { url }) });
      }
      return;
    }
    if (type === "back") {
      if (importPage === "start") { closeImport(); return; }
      if (importPage === "preview") {
        discardPreparedImport();
        setImportPage({ quick: "quick", lastfm: "lastfmUser" }[importOrigin] ?? "file");
      } else setImportPage({ waiting: "spotifyHistory", file: importFileReturn, setup: "quick", client: "setup", empty: "quick", quick: "spotify", spotifyHistory: "spotify", appleQuick: "apple", appleHistory: "apple", youtubeQuick: "youtube_music", youtubeHistory: "youtube_music", lastfmSetup: "lastfm", lastfmUser: "lastfm", lastfmKey: "lastfmSetup" }[importPage] ?? "start");
    } else if (["start", "file", "spotify", "waiting", "other", "quick", "setup", "client", "spotifyHistory", "apple", "appleQuick", "appleHistory", "youtube_music", "youtubeQuick", "youtubeHistory", "qq_music", "netease", "lastfm", "lastfmSetup", "lastfmUser", "lastfmKey"].includes(type)) {
      discardPreparedImport();
      if (["spotify", "apple", "other", "youtube_music", "qq_music", "netease", "lastfm"].includes(type)) importProvider = type;
      if (type === "file" && !["preview", "file"].includes(importPage)) importFileReturn = importPage;
      // Whether a Last.fm key is set decides the first step, so ask each time the page opens.
      if (type === "lastfm") lastfmAccess = await lastfm?.status?.().catch(() => null) ?? null;
      if (cleanedUp || !importView) return;
      setImportPage(type);
    }
    setFooter({
      file: tr("Paste or drag in a file. Tab completes the path, Enter reads it."),
      lastfmUser: tr("Type your Last.fm username, then press Enter."),
      lastfmKey: tr("Paste the API key, then press Enter."),
    }[importPage] ?? tr("Pick a step."));
    tui.setFocus(importView);
  };

  const openImport = async (filePath) => {
    importProvider = null;
    importFileReturn = "start";
    if (!importView) {
      importReturnHome = homeVisible;
      homeFocused = false;
      importView = new HistoryImportView({
        tui, getTheme, cwd, getText: () => tr, getLocale: importLocale,
        getRows: () => Math.max(1, terminal.rows - 2 - (terminal.rows >= 20 ? 2 : 1)),
        profileReady: application.profileServicesReady?.() ?? false,
        onAction: (action) => {
          void handleImportAction(action).catch((error) => {
            if (!cleanedUp) setFooter(tr("That didn't work: {error}", { error: error.message }), failure);
          });
        },
      });
    }
    setImportPage("start");
    tui.setFocus(importView);
    setFooter(tr("Welcome to the machine. Pick your music service."));
    if (filePath) await inspectImport(filePath);
  };

  const runSpotifyCommand = async (args) => {
    if (typeof runSpotify !== "function") {
      throw new Error(tr("Spotify isn't available when Moondog is started this way."));
    }
    const action = args[0]?.toLowerCase() ?? "help";
    const leavesTui = action === "login";
    setFooter(`Spotify ${action}...`);
    if (leavesTui) tui.stop({ preserveScreen: true });
    let markdown;
    try {
      // Past the last song Spotify has of a playlist that goes on elsewhere, the next one is on the other player.
      const handed = action === "next" && args.length === 1 && await application.skipToNextRun?.();
      if (action === "previous" && application.ownFilePlays?.()) {
        throw new Error(tr("The playlist is on a file of your own, so Spotify stays quiet. /spotify next moves the playlist on."));
      }
      if (handed) markdown = tr("Skipped.");
      else markdown = await runSpotify(args);
      if (!handed && ["pause", "seek", "next", "previous", "repeat", "shuffle", "transfer", "play"].includes(action)) {
        application.followPlayer?.(action === "play" && args.length === 1 ? "resume" : action, { positionMs: Number(args[1]) });
      }
    } finally {
      if (leavesTui && !cleanedUp) {
        tui.start();
        tui.requestRender(true);
      }
    }
    if (cleanedUp) return;

    if (
      ["configure", "login", "logout", "import-history", "sync-recent", "sync-library"].includes(action) &&
      typeof rebuildRuntime === "function"
    ) {
      await replaceRuntime();
    } else {
      renderHeader();
    }
    addMoondogMessage(markdown || tr("Done."));
    if (["import-history", "sync-library"].includes(action)) {
      await showImportedListeningProfile();
      return;
    }
    setFooter(`Spotify ${action}: done.`, success);
  };

  // The music service that plays songs, chosen in the first run or with /service, as in the window.
  const neteaseState = () => application.neteasePlayer?.status?.().state ?? "unavailable";
  const serviceChoices = () => playbackServiceChoices(tr, { netease: neteaseState(), current: application.playbackService });
  const serviceSaved = (service) => (service === "spotify" && application.spotifyReady?.() !== true
    ? tr("Spotify it is. /spotify help shows how to connect your account.")
    : tr("{service} it is.", { service: playbackServiceName(service, tr) }));
  // NetEase can be saved only once ncm-cli is signed in; until then this says how to set it up.
  const saveService = async (service) => {
    if (typeof savePlaybackService !== "function") throw new Error(tr("Choosing a music service isn't available when Moondog is started this way."));
    try {
      return { saved: await savePlaybackService(service) };
    } catch (error) {
      if (service !== "netease" || !["missing", "signed_out"].includes(neteaseState())) throw error;
      return { setup: neteaseSetupCommand(neteaseState()) };
    }
  };
  const pickService = async (args) => {
    const services = playbackServiceChoices(tr, { netease: "ready" }).map((choice) => choice.value);
    let service = args[0]?.toLowerCase();
    if (args.length > 1 || (service && !services.includes(service))) throw new Error(tr("Use /service, or /service spotify, apple_music, or netease."));
    if (!service) {
      // Whether NetEase can be offered: one check, unless the core already made it.
      if (neteaseState() === "unknown") await application.neteasePlayer.check().catch(() => {});
      if (cleanedUp) return;
      service = (await choose(serviceChoices(), application.playbackService, tr("Where should I play music?")))?.value;
      if (cleanedUp) return;
    }
    if (!service) { setFooter(tr("Music service unchanged.")); return; }
    const result = await saveService(service);
    if (cleanedUp) return;
    if (result.setup) {
      addMoondogMessage(tr("NetEase Music plays through its own command line tool. Run this in another terminal, then choose it again with `/service`:\n\n```\n{command}\n```", { command: result.setup }));
      setFooter(tr("NetEase needs ncm-cli first."), warning);
      return;
    }
    setFooter(serviceSaved(result.saved), success);
  };

  // The first run, at a first launch: the music service, then the model, each skipped when already
  // done. Esc skips the rest for good; once both are done the core ends it. The window shares
  // first-run.json and playback.json, so a choice made there shows here, and the first run closes
  // when the window ends it.
  const drawFirstRun = (state) => {
    const step = state.service ? "model" : "service";
    if (step !== "service") firstRunSetup = null;
    firstRunView.setState({
      step, steps: firstRunSteps, note: firstRunNote, setup: firstRunSetup, services: serviceChoices(),
      model: { provider: runtimeStatus.provider, model: runtimeStatus.model,
        signIn: runtimeStatus.reason === "provider_authentication_required" && Boolean(runtimeStatus.provider && runtimeStatus.model) },
    });
    setFooter(step === "service" ? tr("Setup · music service") : tr("Setup · model"));
    tui.requestRender(true);
  };
  const closeFirstRun = (footer = tr("New conversation · /resume history"), color = dim) => {
    if (!firstRunView) return;
    stopWatchingFirstRun?.();
    stopWatchingFirstRun = null;
    firstRunTicket += 1;
    firstRunView = null;
    firstRunNote = null;
    firstRunSetup = null;
    homeFocused = false;
    tui.setFocus(editor);
    editor.focused = true;
    sleeve.invalidate();
    setFooter(footer, color);
    tui.requestRender(true);
  };
  // Reads where the first run stands and draws it, or closes it once it is over. A step that is
  // running reads it again when it ends.
  const refreshFirstRun = async () => {
    if (!firstRunView || cleanedUp || busy) return;
    const ticket = ++firstRunTicket;
    const state = await firstRun.state({ modelReady: runtimeStatus.state === "configured" }).catch(() => null);
    if (ticket !== firstRunTicket || !firstRunView || cleanedUp || busy || !state) return;
    if (state.needed) drawFirstRun(state);
    // Ended in the window, done or skipped there.
    else if (!state.service || !state.model) closeFirstRun();
    else closeFirstRun(state.service === "spotify" && application.spotifyReady?.() !== true
      ? tr("All set. /spotify help shows how to connect Spotify.")
      : tr("All set. Say anything, or press Tab to look around."), success);
  };
  // The view closes at once; the saved skip then reaches the window too, and a room closed right
  // after Esc still saves it.
  const skipFirstRun = () => {
    closeFirstRun(tr("Skipped. /service and /model are here when you want them."));
    firstRunSaving = firstRun.finish({ skipped: true }).catch(() => {});
  };
  const handleFirstRunAction = async ({ type, value } = {}) => {
    if (busy || cleanedUp || !firstRunView) return;
    if (type === "skip") { skipFirstRun(); return; }
    // The model step reuses /model and /auth; what they say goes on this page, not in the conversation.
    const say = (text) => { firstRunNote = { text: String(text).replaceAll("`", "") }; };
    localCommandController = type === "model" ? new AbortController() : null;
    const controller = localCommandController;
    setBusy(true, controller ? () => controller.abort() : null);
    try {
      firstRunNote = null;
      if (type === "service") {
        setFooter(tr("Saving your music service..."));
        const result = await saveService(value);
        firstRunSetup = result.setup ?? null;
        if (result.saved) firstRunNote = { text: serviceSaved(result.saved) };
      } else if (type === "auth") {
        await authenticate([], { say });
      } else if (type === "model") {
        const status = await selectModel([], { say });
        // A model that needs a sign-in goes straight to it.
        if (status?.reason === "provider_authentication_required" && status.provider && !cleanedUp) await authenticate([status.provider], { say });
      }
    } catch (error) {
      if (cleanedUp) return;
      firstRunNote = error?.code === "auth_login_cancelled" ? { text: tr("Sign-in cancelled.") }
        : controller?.signal.aborted ? { text: tr("Stopped the catalog check. Model unchanged.") }
          : { text: tr("That didn't work: {error}", { error: sanitizeTerminalText(error.message) }), tone: "error" };
    } finally {
      if (localCommandController === controller) localCommandController = null;
      setBusy(false);
    }
    await refreshFirstRun();
  };
  const openFirstRun = (state) => {
    firstRunSteps = (state.service ? 0 : 1) + (state.model ? 0 : 1);
    firstRunView = new FirstRunView({
      getTheme, getText: () => tr,
      getRows: () => Math.max(1, terminal.rows - 2 - (terminal.rows >= 20 ? 2 : 1)),
      showsRecord: () => ["auto", "braille"].includes(sleeve.artMode) && environment.TERM !== "dumb",
      onAction: (action) => {
        void handleFirstRunAction(action).catch((error) => {
          if (!cleanedUp) setFooter(tr("That didn't work: {error}", { error: error.message }), failure);
        });
      },
    });
    homeFocused = false;
    tui.setFocus(firstRunView);
    stopWatchingFirstRun = firstRun.watch(() => { void refreshFirstRun(); });
    drawFirstRun(state);
    // Whether NetEase can be offered: one check, unless the core already made it.
    if (!state.service && neteaseState() === "unknown") void application.neteasePlayer.check().then(() => refreshFirstRun(), () => {});
  };

  // The waiting messages are the runtime's; only the draft is kept here.
  const savedDraft = () => {
    const pending = application.conversationPending?.();
    if (!pending) return null;
    const { queued: _queued, ...draft } = pending;
    return draft;
  };
  // Last writer wins: words edited here replace the saved draft; an untouched editor leaves it as it is.
  function savePendingConversation(words = editor.getText()) {
    const profileSeed = profileSeedForDraft(words, profileDiscoveryDraft);
    const location = words && !words.startsWith("/") && !profileSeed && libraryLocation?.session === sessionId() ? libraryDraftLocation(libraryLocation) : null;
    const draft = location ? libraryDraftText(words, location) : words;
    const pending = { draft, ...(profileSeed ? { profileSeed } : {}), ...(location ? { libraryLocation: location } : {}) };
    if (JSON.stringify(pending) === JSON.stringify(savedPending)) return;
    application.conversationPending?.(pending);
    savedPending = pending;
  }

  // Leaving saves the draft; a conversation deleted elsewhere can still be left.
  const saveBeforeLeaving = () => { try { savePendingConversation(); } catch { /* Nothing left to save it in. */ } };

  const restorePendingConversation = ({ rewound = false } = {}) => {
    const pending = savedDraft();
    profileDiscoveryDraft = profileSeedForDraft(pending?.draft, pending?.profileSeed);
    savedPending = pending ?? { draft: "" };
    if (!pending) return;
    const location = libraryDraftLocation(pending.libraryLocation);
    if (location && hasLibraryDraftHeader(pending.draft, location)) {
      libraryLocation = { ...location, session: sessionId() };
      editor.setText(pending.draft.slice(location.label.length + 1).replace(/^\n/u, ""));
    } else {
      if (pending.draft && !rewound) libraryLocation = null;
      editor.setText(pending.draft);
    }
    // A draft merely mirrored from the store should follow the next conversation until edited here.
    composingDraft = rewound && Boolean(editor.getText());
    room.restore(room.slots[0]);
    queuePaused = waiting().length > 0;
    releaseQueue = !queuePaused;
  };
  const rewindConversation = async (args) => {
    if (args.length > 1) throw new Error(tr("Use /rewind or /rewind latest."));
    if (typeof application.conversationEntries !== 'function' || typeof application.rewindConversation !== 'function') {
      throw new Error(tr("Conversation rewind isn't available in this runtime."));
    }
    const entries = application.conversationEntries({ limit: 200 });
    if (!entries.length) { setFooter(tr("No earlier messages yet.")); return; }
    let selected = args[0] === 'latest' ? { value: entries.at(-1).entry_id } : args[0] ? { value: args[0] } : null;
    if (!selected) selected = await choose(entries.map((entry, index) => ({
      value: entry.entry_id,
      label: `${index + 1}. ${sanitizeTerminalText(entry.user_text).replace(/\s+/gu, ' ').trim()}`,
      description: `${entry.outcome} · ${entry.created_at.slice(0, 16).replace('T', ' ')}`,
    })).reverse(), entries.at(-1).entry_id, tr("Rewind to a message · it and what follows are replaced"));
    if (cleanedUp) return;
    if (!selected) { setFooter(tr("Rewind cancelled. Queued drafts stay paused.")); return; }
    storeRecall();
    saveBeforeLeaving();
    const rewound = typeof activeRuntime.rewindTo === 'function'
      ? await activeRuntime.rewindTo(selected.value)
      : application.rewindConversation(selected.value);
    if (typeof activeRuntime.rewindTo !== 'function') activeRuntime.restoreSession?.();
    profileDiscoveryDraft = null;
    const earlier = entries.find((entry) => entry.entry_id === selected.value);
    libraryLocation = earlier?.library_ref && earlier.user_text.startsWith("@")
      ? { ref: earlier.library_ref, label: earlier.user_text.split("\n", 1)[0].slice(1), session: rewound.session_id } : null;
    conversationTitle = '';
    transcript.clear();
    homeVisible = false;
    homeFocused = false;
    editor.focused = true;
    for (const turn of application.currentConversationTurns({ limit: 40 })) {
      if (turn.role === 'user') addUserMessage(sanitizeTerminalText(turn.text));
      else addMoondogMessage(turn.text);
    }
    installRecall(rewound.session_id, recallFromTurns());
    restorePendingConversation({ rewound: true });
    if (libraryLocation && editor.getText().split("\n", 1)[0] === `@${libraryLocation.label}`) {
      editor.setText(editor.getText().slice(libraryLocation.label.length + 1).trimStart());
    }
    // The watcher draws only what others add, so it must not take the removed messages for another's edit.
    markDrawn();
    addMoondogMessage(tr("Rewound to before this message. Edit it below, then send. Spotify actions and saved preferences from the replaced messages have not been undone."));
    setFooter(tr("Earlier message restored · edit before sending"), success);
    tui.requestRender(true);
  };

  // /branch: a new conversation goes on from this one as it stands, and this one stays in /resume.
  const branchConversation = async (args) => {
    if (args.length) throw new Error(tr("Use /branch on its own."));
    if (typeof application.branchConversation !== 'function') throw new Error(tr("Branching isn't available in this runtime."));
    if (!application.conversationEntries?.({ limit: 1 }).length) { setFooter(tr("Nothing to branch from yet.")); return; }
    storeRecall();
    saveBeforeLeaving();
    const branch = application.branchConversation();
    activeRuntime.restoreSession();
    installRecall(branch.session_id, recallFromTurns());
    conversationTitle = '';
    drawSavedConversation();
    restorePendingConversation();
    markDrawn();
    setFooter(tr("Branched · the original is in /resume"), success);
    tui.requestRender(true);
  };

  const resumeConversation = async (args) => {
    if (args.length > 1) throw new Error(tr("Use /resume, or /resume <conversation-id>."));
    if (typeof application.listSavedSessions !== "function" ||
        typeof application.resumeSession !== "function" ||
        typeof activeRuntime.restoreSession !== "function") {
      throw new Error(tr("Saved conversations aren't available when Moondog is started this way."));
    }
    const currentId = application.ensureMemorySession?.()?.session_id;
    let selected = args[0] ? { value: args[0] } : undefined;
    if (!selected) {
      const sessions = application.listSavedSessions({ limit: MAX_LISTED_CONVERSATIONS });
      if (!sessions.length) {
        setFooter(tr("No saved conversations yet."));
        return;
      }
      const formatTime = new Intl.DateTimeFormat(intlLocale(tr.locale), {
        year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
      });
      const items = sessions.map((session) => ({
        value: session.session_id,
        label: `${session.parent_session_id ? 'Branch · ' : ''}${sanitizeTerminalText(session.title).replace(/\s+/gu, " ").trim() || "Untitled"}`,
        description: [formatTime.format(new Date(session.updated_at)), tr.n(session.turn_count, "{count} message", "{count} messages"),
          ...(session.session_id === currentId ? [tr("open now")] : []),
          ...(session.parent_session_id && session.last_message ? [sanitizeTerminalText(session.last_message).replace(/\s+/gu, ' ').slice(0, 100)] : [])].join(" · "),
      }));
      selected = await choose(items, currentId, tr("Pick up where you left off"));
      if (cleanedUp) return;
      if (!selected) {
        setFooter(tr("Staying here."));
        return;
      }
    }
    if (selected.value === currentId) {
      setFooter(tr("You're already in that one."));
      return;
    }
    storeRecall();
    saveBeforeLeaving();
    conversationTitle = "";
    application.resumeSession(selected.value);
    if (!recallBySession.has(selected.value)) {
      recallBySession.set(selected.value, recallFromTurns());
    }
    editor.replaceRecall(recallBySession.get(selected.value));
    activeRuntime.restoreSession();
    const turns = drawSavedConversation();
    markDrawn();
    restorePendingConversation();
    const savedTitle = selected.label ? undefined
      : application.listSavedSessions({ limit: MAX_LISTED_CONVERSATIONS }).find((session) => session.session_id === selected.value)?.title;
    const title = selected.label ?? savedTitle ?? turns.find((turn) => turn.role === "user")?.text ?? tr("Saved conversation");
    const resumed = String(title).replace(/\s+/gu, " ").trim();
    if (resumed && resumed !== tr("Saved conversation")) conversationTitle = Array.from(resumed).slice(0, 160).join("");
    setFooter(tr("Back in: {title}", { title: resumed || tr("Saved conversation") }), success);
    tui.requestRender(true);
  };

  const runLocalCommand = async (command, args = []) => {
    if (command === "update") {
      if (!runUpdate) throw new Error(tr("Use moondog update from your shell for this installation."));
      const result = await runUpdate(args, { signal: localCommandController?.signal });
      if (cleanedUp) return;
      localCommandController?.signal.throwIfAborted();
      updateNotice = "";
      addMoondogMessage(result.text);
      if (result.update) shutdown({ update: result.update });
      else setFooter(tr("Update check finished."));
      return;
    }
    if (command === "lyrics") {
      if (args.length > 1 || (args[0] && args[0] !== "sync")) throw new Error(tr("Use /lyrics, or /lyrics sync."));
      if (!lyrics) throw new Error(tr("The lyric library isn't available when Moondog is started this way."));
      if (args[0] === "sync") await updateHomeLyrics({ signal: localCommandController?.signal });
      if (cleanedUp) return;
      const status = lyrics.status();
      addMoondogMessage([
        tr("## Your lyric library"), "",
        [tr.n(status.ready, "{count} song with lyrics", "{count} songs with lyrics"), tr.n(status.instrumental, "{count} instrumental", "{count} instrumentals"),
          tr("{count} looked up", { count: tr.number(status.entries) })].join(" · "),
        tr("Stored at {path}", { path: status.path }),
        `Syncing: ${status.refresh.state}`,
        ...(lyricError ? [tr("Last problem: {error}", { error: lyricError })] : []),
        ...(homeLyric ? ["", tr("On the sleeve now: {title} · {artist}", { title: homeLyric.title, artist: homeLyric.artist }), tr("Lyrics from {url}", { url: homeLyric.sourceUrl })] : []),
        "", tr("`/lyrics sync` looks up more songs from your profile. `/home` takes you back to the sleeve."),
      ].join("\n"));
      setFooter(tr("Lyric library · /home to go back."));
      return;
    }
    if (command === "taste" || (command === "profile" && !args.length)) {
      if (args.length > 1 || (args[0] && args[0] !== "report")) throw new Error(tr("Use /taste, or /taste report."));
      if (args[0] === "report") {
        addTasteReport(await application.runLocalCommand("taste", runtimeStatus));
        setFooter(tr("Full report above. /taste opens the profile."));
      } else await openProfile();
      return;
    }
    if (command === "rewind") {
      await rewindConversation(args);
      return;
    }
    if (command === "branch") {
      await branchConversation(args);
      return;
    }
    if (command === "resume") {
      await resumeConversation(args);
      return;
    }
    if (command === "web") {
      if (typeof runWeb !== "function") throw new Error(tr("Web lookups aren't available when Moondog is started this way."));
      const lookup = ["search", "read"].includes(args[0]) ? application.webLookup?.(args[0]) : null;
      if (lookup) setFooter(tr("Looking it up with {provider}... Ctrl+C cancels.", { provider: lookup.name }));
      addMoondogMessage(await runWeb(args, { signal: localCommandController.signal }));
      setFooter(tr("Done."), success);
      return;
    }
    if (command === "home") {
      if (args.length) throw new Error(tr("/home doesn't take anything after it."));
      libraryLocation = null;
      homeVisible = true;
      homeFocused = false;
      sleeve.invalidate();
      setFooter(tr("Say anything, or press Tab to look around."));
      return;
    }
    if (command === "theme") {
      if (args.length > 1 || (args[0] && !["auto", "paper", "charcoal", "terminal"].includes(args[0]))) {
        throw new Error(tr("Use /theme, or /theme paper, charcoal, terminal, or auto."));
      }
      let mode = args[0];
      if (!mode) {
        const selected = await choose([
          { value: "paper", label: "Paper", description: tr("Black ink on white paper") },
          { value: "charcoal", label: "Charcoal", description: tr("Moonlight on a black sky") },
          { value: "terminal", label: "Terminal", description: tr("Keep your terminal's colors") },
          { value: "auto", label: "Auto", description: tr("Follow MOONDOG_THEME, or guess from your terminal") },
        ], theme.mode, tr("Pick a look"));
        mode = selected?.value;
      }
      if (!mode) { setFooter(tr("Theme unchanged.")); return; }
      theme = createMoondogTheme({ mode, environment });
      transcript.invalidate();
      sleeve.invalidate();
      setFooter(theme.mode === "paper" ? tr("Paper theme, for this session.") : theme.mode === "charcoal" ? tr("Charcoal theme, for this session.") : tr("Terminal theme, for this session."));
      tui.requestRender(true);
      return;
    }
    if (command === "language") {
      const wanted = args.join(" ").trim().toLocaleLowerCase();
      const match = Object.entries(LOCALES).find(([code, value]) =>
        [code.toLocaleLowerCase(), value.name.toLocaleLowerCase(), value.nativeName.toLocaleLowerCase()].includes(wanted));
      if (wanted && !match) throw new Error(tr("Use /language, or /language {codes}.", { codes: Object.keys(LOCALES).join(", ") }));
      let locale = match?.[0];
      if (!locale) {
        const selected = await choose(Object.entries(LOCALES).map(([code, value]) => ({
          value: code, label: value.nativeName, description: value.name,
        })), application.locale, tr("Reply language"));
        locale = selected?.value;
      }
      if (!locale) { setFooter(tr("Language unchanged.")); return; }
      application.locale = locale;
      // A chosen language also becomes the conversation's, so the next short reply follows it.
      application.conversationLocale = locale;
      // A language chosen here ends one the listener asked the agent to keep.
      application.replyLanguagePin = null;
      await saveLanguage?.(locale);
      const pinned = normalizeLocale(environment.MOONDOG_LANGUAGE);
      transcript.invalidate();
      sleeve.invalidate();
      renderHeader();
      setFooter(pinned && pinned !== locale
        ? tr("{language}: replies use it unless you write in another language. MOONDOG_LANGUAGE still sets the next start.", { language: LOCALES[locale].nativeName })
        : tr("{language}: replies use it unless you write in another language.", { language: LOCALES[locale].nativeName }), success);
      return;
    }
    if (command === "art") {
      if (args.length > 1 || (args[0] && !["auto", "braille", "ascii", "off", "text"].includes(args[0]))) {
        throw new Error(tr("Use /art, or /art braille, ascii, off, or auto."));
      }
      sleeve.setArtMode(args[0] ?? (sleeve.artMode === "ascii" ? "braille" : "ascii"));
      homeVisible = true;
      setFooter(sleeve.artMode === "off" ? tr("A quiet opening, no artwork.") : sleeve.artMode === "ascii" || sleeve.artMode === "text" ? tr("ASCII artwork.") : tr("Braille artwork."));
      return;
    }
    if (command === "motion") {
      if (args.length > 1 || (args[0] && !["on", "off"].includes(args[0]))) throw new Error(tr("Use /motion, or /motion on or off."));
      motionEnabled = args[0] ? args[0] === "on" : !motionEnabled;
      setFooter(motionEnabled ? tr("Animation on.") : tr("Animation off."));
      return;
    }
    if (command === "import") {
      await openImport(args[0]);
      return;
    }
    if (command === "help") {
      if (args.length > 1 || (args[0] && args[0] !== "all")) throw new Error(tr("Use /help, or /help all."));
      addMoondogMessage(args[0] === "all" ? helpText(tr) : listeningHelp());
      setFooter(tr("Type / to browse every command."));
      return;
    }
    if (command === "model") {
      // /model roles, vision, web and audio set what other models are for; the rest pick the chat model.
      if (args[0] && Object.hasOwn(MODEL_ROLE_WORDS, args[0].toLowerCase())) {
        if (typeof runModelRoles !== "function") throw new Error(tr("Model roles aren't available when Moondog is started this way."));
        addMoondogMessage(await runModelRoles(args));
        setFooter(tr("Done."), success);
        return;
      }
      await selectModel(args);
      return;
    }
    if (command === "effort") {
      await selectEffort(args);
      return;
    }
    if (command === "auth") {
      await authenticate(args);
      return;
    }
    if (command === "endpoint") {
      await manageEndpoints(args);
      return;
    }
    if (command === "invite") {
      await manageInvite(args);
      return;
    }
    if (command === "service") {
      await pickService(args);
      return;
    }
    if (command === "generation") {
      await manageGeneration(args);
      return;
    }
    if (command === "library") {
      await manageLibrary(args);
      return;
    }
    if (command === "spotify") {
      await runSpotifyCommand(args);
      return;
    }
    if (command === "profile" && args.length > 0) {
      profileBuildStarted = false;
      if (typeof runProfile !== "function") {
        throw new Error(tr("Changing your profile isn't available when Moondog is started this way."));
      }
      addMoondogMessage(await runProfile(args, {
        signal: localCommandController?.signal,
        tr,
        onProgress: progress => {
          profileBuildStarted = true;
          setFooter(progress.model_retry
            ? tr("Retrying the model, {attempt} of {max}. Ctrl+C cancels and keeps the saved draft.", { attempt: progress.model_retry.attempt, max: progress.model_retry.maxRetries })
            : progress.phase === "check" ? tr("Checking the draft for contradictions. Ctrl+C keeps the draft.")
            : progress.phase === "revision" ? tr("Fixing what the check found. Ctrl+C keeps the draft.")
            : progress.phase === "complete" ? tr("Saving your listening profile.")
            : tr("Reading your music and writing your profile. Ctrl+C cancels."));
        },
      }));
      void updateHomeLyrics();
      if (["correct", "retract"].includes(args[0])) {
        try {
          await openProfile();
        } catch (error) {
          addMoondogMessage(tr("Your choice is saved, but I couldn't update the profile: {error}\n\nType `/taste` to try again.", { error: error.message }));
          setFooter(tr("Choice saved. The profile needs another try."), warning);
          return;
        }
      }
      setFooter(tr("Done."), success);
      return;
    }
    if (command === "reload") {
      if (importNeedsRefresh) await refreshImportedData?.(importNeedsRefresh);
      const status = await replaceRuntime();
      importNeedsRefresh = false;
      addMoondogMessage(
        status.state === "configured"
          ? tr("Reloaded `{model}`. This conversation and what I remember carry over.", { model: `${status.provider}/${status.model}` })
          : tr("Reloaded, but no model is connected (`{reason}`). Your profile still works.", { reason: status.reason }),
      );
      setFooter(tr("Reloaded."), status.state === "configured" ? success : warning);
      return;
    }
    if (command === "remember") {
      const supportedKinds = new Set([
        "fact",
        "preference",
        "constraint",
        "goal",
      ]);
      const requestedKind = args[0]?.toLowerCase();
      const kind = supportedKinds.has(requestedKind) ? requestedKind : "fact";
      const text = (kind === requestedKind ? args.slice(1) : args)
        .join(" ")
        .trim();
      if (!text) {
        throw new Error(
          tr("Tell me what to remember, like /remember preference no live albums."),
        );
      }
      const memory = application.rememberMemory({ text, kind });
      addMoondogMessage(
        memory.created
          ? tr("I'll remember that: {text}\n\nTo forget it later: `/forget {id}`", { text: memory.text, id: memory.memory_id })
          : tr("I already knew that: {text}\n\nTo forget it later: `/forget {id}`", { text: memory.text, id: memory.memory_id }),
      );
      setFooter(tr("Remembered."), success);
      return;
    }
    if (command === "forget") {
      if (args.length !== 1) throw new Error(tr("Tell me which memory, like /forget <memory-id>."));
      const result = application.forgetMemory(args[0]);
      addMoondogMessage(
        result.forgotten
          ? tr("Forgotten: `{id}`.", { id: result.memory_id })
          : tr("I don't have a memory called `{id}`.", { id: result.memory_id }),
      );
      setFooter(result.forgotten ? tr("Forgotten.") : tr("No such memory."), warning);
      return;
    }
    if (command === "new") {
      if (args.length) throw new Error(tr("/new doesn't take anything after it."));
      storeRecall();
      saveBeforeLeaving();
      application.startNewSession?.("user_new");
      drawn = { session: sessionId(), ids: new Set() };
      seenVersion = null;
      editor.setText('');
      queuePaused = false;
      installRecall(sessionId(), []);
      activeRuntime.reset();
      savedPending = { draft: "" };
      profileDiscoveryDraft = null;
      libraryLocation = null;
      conversationTitle = "";
      transcript.clear();
      homeVisible = true;
      homeFocused = false;
      sleeve.invalidate();
      setFooter(tr("A fresh start. /resume brings back the last one."), success);
      return;
    }
    let options;
    if (command === "sources") {
      const offset = Number(args[0] ?? 0);
      if (args.length > 1 || (args.length && !/^\d+$/u.test(args[0])) || !Number.isSafeInteger(offset)) {
        throw new Error(importHistoryStrings(importLocale()).usage);
      }
      options = { offset };
    }
    const result = await application.runLocalCommand(command, runtimeStatus, options);
    addMoondogMessage(formatLocalResult(command, result, tr, { sourcesCommand: "/sources", locale: importLocale() }));
    setFooter(tr("Ready."));
  };

  const openCommandPalette = async () => {
    const selected = await choose(localizedCommands.map(({ name, description }) => ({
      value: name, label: `/${name}`, description,
    })), undefined, tr("Commands"));
    if (!selected || cleanedUp) return;
    if (profileView) closeProfile();
    homeFocused = false;
    editor.focused = true;
    if (["web", "remember", "forget", "spotify", "art", "motion"].includes(selected.value)) {
      if (editor.getText()) {
        setFooter(tr("Your message is still here. Send or clear it, then use /{command}.", { command: selected.value }));
      } else {
        editor.setText(`/${selected.value} `);
        setFooter(tr("Finish the command, then press Enter."));
      }
      return;
    }
    if (selected.value === "import") {
      await openImport();
      return;
    }
    if (selected.value !== "commands") await editor.onSubmit(`/${selected.value}`);
  };

  let releaseQueue = true;
  const settleQueue = () => {
    if (busy || cleanedUp || !releaseQueue || queueHeld() || waiting().length === 0) return;
    const next = room.next(sessionId());
    if (!next) return;
    void editor.onSubmit(next.text, { fromQueue: next });
  };
  // Draws the reply under way. The model names a new conversation after its first reply; the header shows
  // that name from then on.
  let turnView = null;
  room.subscribe({}, ({ type, ...event }) => {
    turnView?.[type]?.(event);
    if (type !== "session.named" || cleanedUp || application.memorySession?.session_id !== event.named.session_id) return;
    conversationTitle = Array.from(event.named.title).slice(0, 160).join("");
    renderHeader();
  });
  const submitListeningTurn = async (rawValue, { fromQueue = null } = {}) => {
    const value = sanitizeTerminalText(rawValue).trim();
    // A command leaves the queue as it runs; it never reaches the agent.
    if (fromQueue && (!value || value.startsWith("/"))) room.finish(sessionId(), fromQueue);
    if (!value) return;

    if (value.startsWith("/")) {
      const [rawCommand = "", ...args] = value.slice(1).trim().split(/\s+/u);
      const command = rawCommand.toLowerCase();
      if (command === "quit" || command === "exit") {
        shutdown();
        return;
      }
      if (transportControls && (command === "skip" || command === "stop")) {
        controlPlayback(command);
        return;
      }
      if (!commands.some((entry) => entry.name === command)) {
        enterConversation();
        addMoondogMessage(tr("I don't know `/{command}`. Type `/help` to see what I do know.", { command }));
        return;
      }
      if (command === "commands") {
        if (args.length) { addMoondogMessage(tr("`/commands` doesn't take anything after it.")); return; }
        await openCommandPalette();
        return;
      }
      // Going on air is a request like any other, which the agent answers by starting the stream.
      if (command === "onair") {
        const request = onAirRequest();
        if (request) await submitListeningTurn(request);
        return;
      }
      try {
        if (!["home", "theme", "art", "motion", "model", "service", "resume", "rewind", "branch", "new", "taste", "profile", "import"].includes(command)) enterConversation();
        if (command !== "auth") editor.addToHistory(value);
        localCommandController = ["web", "lyrics", "model", "update", "profile"].includes(command) || (command === "library" && ["refresh", "export-files"].includes(args[0])) ? new AbortController() : null;
        const controller = localCommandController;
        setBusy(true, controller ? () => controller.abort() : null);
        setFooter(`/${command}...`);
        const argumentText = value.slice(1).trim().slice(rawCommand.length).trim();
        const parsedArgs = command === "import" ? argumentText ? [argumentText] : []
          : command === "library" && ["export-files", "add-folder", "import"].includes(args[0]) ? [args[0], argumentText.slice(args[0].length).trimStart()]
          : ["profile", "spotify", "web", "generation"].includes(command)
          ? parseTuiArguments(argumentText)
          : args;
        await runLocalCommand(command, parsedArgs);
      } catch (error) {
        if (cleanedUp) return;
        enterConversation();
        const cancelled = localCommandController?.signal.aborted;
        // Ctrl+C during a sign-in or an endpoint's questions is the listener's choice, not a failure.
        const endpointCancelled = !cancelled && error?.code === "endpoint_cancelled";
        const signInCancelled = !cancelled && ["auth_login_cancelled", "spotify_auth_aborted"].includes(error?.code);
        if (cancelled && command === "profile" && args[0] === "build" && !profileBuildStarted) {
          // Connecting to the model does not create a build. Up recalls the original request, including --force.
          addMoondogMessage(`${tr("Cancelled.")} ${tr("Press ↑ to bring your message back, then Enter to try again.")}`);
        } else {
          addMoondogMessage(signInCancelled ? tr("Sign-in cancelled.") : endpointCancelled ? tr("Cancelled.") : cancelled ? command === "library" ? tr("Cancelled.") : command === "web" ? tr("Stopped the lookup.") : command === "model" ? tr("Stopped the catalog check. Model unchanged.") : command === "update" ? tr("Stopped the update check. No update installed.") : command === "profile" ? tr("Stopped the profile build. Saved progress and your previous reading are kept. Use /profile build to continue.") : tr("Stopped the lyric sync.") : tr("That didn't work: {error}", { error: error.message }));
        }
        const stopped = cancelled || signInCancelled || endpointCancelled;
        setFooter(stopped ? tr("Cancelled.") : tr("/{command} didn't work.", { command }), stopped ? dim : failure);
      } finally {
        localCommandController = null;
        setBusy(false);
        if (!cleanedUp) tui.requestRender();
      }
      return;
    }

    const profileSeed = profileSeedForDraft(value, profileDiscoveryDraft);
    const location = libraryLocation && !profileSeed && libraryLocation.session === sessionId() ? libraryLocation : null;
    // A queued request must not replace newer words the listener is already editing.
    const holdBack = () => {
      releaseQueue = false;
      if (fromQueue && editor.getText()) room.putBack(sessionId(), fromQueue);
      else {
        editor.setText(rawValue);
        if (fromQueue) room.finish(sessionId(), fromQueue);
      }
      queuePaused = waiting().length > 0;
    };
    if (location && application.libraryLocationAvailable?.(location.ref) === false) {
      holdBack();
      setFooter(`${tr("Nothing matches that.")} · /library close`, warning);
      return;
    }
    try {
      if (runtimeStatus.state !== "configured") {
        holdBack();
        // Up brings the question back after the listener clears the editor for the hinted command.
        editor.addToHistory(value);
        savePendingConversation();
        setFooter(offlineDraftHint(runtimeStatus, tr), warning);
        return;
      }
      // Pi clears the editor before calling onSubmit. Persist an edit to a saved draft so the
      // journal can consume those exact words when the connected runtime starts this turn.
      if (!fromQueue && savedPending.draft && !editor.getText()) savePendingConversation(rawValue);
    } catch (error) {
      if (!editor.getText()) editor.setText(rawValue);
      if (fromQueue) room.putBack(sessionId(), fromQueue);
      setFooter(tr("Something went wrong: {error}", { error: sanitizeTerminalText(error.message) }), failure);
      return;
    }
    // Retain the binding for history recall, only while its exact metadata is visible.
    if (!profileSeed) profileDiscoveryDraft = null;
    const said = location ? libraryDraftText(value, location) : value;
    editor.addToHistory(value);
    addUserMessage(said);
    enterConversation();

    let running = null;
    setBusy(true, () => { if (running) room.cancel({ runId: running }); });
    // While the model thinks, the host's own line from behind the decks, a new one each time it goes back to thinking.
    const lines = hostLines(tr);
    let thoughts = Math.floor(Math.random() * lines.length);
    const thinking = () => `${lines[thoughts++ % lines.length]}...`;
    setFooter(thinking());
    transcriptScroll.scrollToEnd();
    addLabel("Moondog");
    const work = new AgentWork(getTheme, () => phase);
    transcript.addChild(work);
    const response = new PrintedMarkdown("", 1, 1, markdownTheme, textStyle);
    transcript.addChild(response);
    let streamedText = "";
    const toolCalls = new Map();
    let legacyToolId = 0;
    const updateTool = (tool, state) => {
      if (cleanedUp) return;
      const label = sanitizeTerminalText(tr.marked(typeof tool === "string" ? tool : tool?.label ?? "Music tool"))
        .replace(/\s+/gu, " ").trim() || tr("Music tool");
      // Runtime events carry call IDs; retain support for older label-only callbacks.
      const key = tool?.toolCallId ?? (state !== "running"
        ? [...toolCalls].find(([, call]) => call.state === "running" && call.label === label)?.[0]
        : undefined) ?? `label-${++legacyToolId}`;
      toolCalls.set(key, { label, state });
      work.note(key, label, state);
      if (cancellationRequested) {
        tui.requestRender();
        return;
      }
      const pending = [...toolCalls.values()].filter((call) => call.state === "running");
      if (pending.length) {
        setFooter(pending.length > 1 ? tr("{count} running · {label}", { count: pending.length, label: pending[0].label }) : `${pending[0].label}...`);
      } else {
        setFooter(state === "failed" ? tr("{label} didn't work · carrying on...", { label }) : thinking(), state === "failed" ? warning : dim);
      }
    };

    try {
      // An image path in the message goes with it, as Hermes Agent's terminal does; the words stay.
      const images = await imagesFromText(value);
      if (images.length) setFooter(tr("Looking at the attached images... Ctrl+C cancels."));
      turnView = {
        "run.started": ({ runId }) => { running = runId; },
        "run.text": ({ append, replace }) => {
          if (cleanedUp) return;
          streamedText = replace === undefined ? streamedText + sanitizeTerminalText(append) : sanitizeTerminalText(replace);
          if (replace === undefined || streamedText.trim()) work.quiet();
          response.setText(streamedText);
          tui.requestRender();
        },
        "run.retry": ({ attempt, maxRetries }) => {
          if (!cancellationRequested) setFooter(tr("Can't reach the model. Trying again ({attempt}/{max})...", { attempt, max: maxRetries }), warning);
        },
        "run.tool": ({ stage, tool }) => {
          if (stage !== "update") return updateTool(tool, stage === "start" ? "running" : tool?.isError ? "failed" : "completed");
          // Making a track says where it is, from warming up to saving it.
          const step = generationStages[tool?.stage];
          if (cleanedUp || cancellationRequested || !step) return;
          setFooter(`${sanitizeTerminalText(tr.marked(tool.label ?? "Music tool"))} · ${tr.marked(step)}...`);
        },
      };
      const { result, error } = await room.send({ sessionId: sessionId(), input: fromQueue, text: said, images,
        extras: { ...(location ? { libraryRef: location.ref } : {}), ...(profileSeed ? { profileSeed } : {}) } }).done;
      if (error) throw error;
      if (cleanedUp) return;
      failedIn = result.refusal || result.connectionFailed ? { session: sessionId() } : null;
      if (result.status === "aborted") {
        if (streamedText.length === 0 && result.text) {
          streamedText = sanitizeTerminalText(result.text);
          response.setText(streamedText);
        }
        setFooter(tr("Cancelled."));
      } else if (result.status === "interrupted") {
        // Why it stopped goes under what already happened.
        const refusal = result.refusal;
        const reason = refusal ? modelRefusals[refusal.code] ? tr.marked(modelRefusals[refusal.code]) : refusal.message
          : result.connectionFailed ? tr("The connection to the model dropped.") : "";
        response.setText([result.text, reason].filter(Boolean).map(sanitizeTerminalText).join("\n\n"));
        setFooter(tr("Response interrupted. What already happened is shown."), warning);
      } else {
        setFooter(tr("Up recalls this conversation."));
      }
    } catch (error) {
      if (cleanedUp) return;
      failedIn = { session: sessionId() };
      const connectionFailed = error.code === "model_connection_failed";
      if (!connectionFailed) noteProblem("reply", error);
      const errorText = connectionFailed
        ? `${streamedText.length > 0 || error.toolsExecuted ? tr("The connection to the model dropped.")
          : tr("Couldn't reach the model. Check your connection or proxy settings.")}\n\n${error.toolsExecuted
          ? tr("Something already ran before the connection dropped. Check what happened before you ask again.")
          : tr("Press ↑ to bring your message back, then Enter to try again.")}`
        : tr("Something went wrong: {error}", { error: sanitizeTerminalText(error.message) });
      const appendedError = connectionFailed ? errorText : [`_${errorText}_`,
        error.toolsExecuted ? tr("Part of your request may already be done, so check before you ask again.") : ""].filter(Boolean).join("\n\n");
      response.setText(
        streamedText.length > 0 ? `${streamedText}\n\n${appendedError}` : error.toolsExecuted ? appendedError : errorText,
      );
      setFooter(connectionFailed
        ? error.toolsExecuted
          ? tr("Lost the model. Check what ran before retrying.")
          : tr("Lost the model. ↑ brings your message back.")
        : tr("The model couldn't answer."), failure);
    } finally {
      turnView = null;
      // The local reply is already drawn. Other entries still belong to the transcript watcher.
      if (!cleanedUp) {
        try {
          if (activeRuntime.syncedEntryId) drawn.ids.add(activeRuntime.syncedEntryId);
          else {
            const entry = application.conversationEntries?.({ limit: 1 })?.at(-1);
            if (entry?.user_text === said) drawn.ids.add(entry.entry_id);
          }
        } catch { /* A missing journal must not leave the terminal busy. */ }
      }
      if (savedPending.libraryLocation?.ref === location?.ref && savedPending.draft.trim() === said &&
        application.conversationPending?.()?.draft === "") savedPending = { draft: "" };
      if (!cleanedUp && work.calls.length) work.settle(elapsedTime(workStartedAt));
      setBusy(false);
      if (!cleanedUp) tui.requestRender();
    }
  };
  editor.onSubmit = async (rawValue, options) => {
    const pending = sanitizeTerminalText(rawValue).trim();
    if (/^\/rewind(?:\s|$)/u.test(pending)) {
      if (rewindPending) return;
      rewindPending = true;
      releaseQueue = false;
      queuePaused = waiting().length > 0;
      let timer;
      try {
        if (busy) {
          if (!activeSubmission || !cancelWork) throw new Error(tr("Wait for this local operation to finish before rewinding."));
          cancellationRequested = true;
          cancelWork();
          setFooter(tr("Stopping the current turn before rewind..."));
          await Promise.race([activeSubmission, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(tr("The current turn is still stopping; no rewind was made. Try again after it finishes."))), 5_000);
          })]);
        }
        if (!cleanedUp) await submitListeningTurn(rawValue);
      } catch (error) { setFooter(sanitizeTerminalText(error.message), warning); }
      finally { clearTimeout(timer); rewindPending = false; }
      return;
    }
    // Enter addresses the conversation on screen. A writer may have appeared since the last poll.
    if (!busy && !rewindPending && !pending.startsWith("/")) {
      try { syncShownConversation(); } catch { /* The watcher retries if the store is busy. */ }
    }
    if (busy || rewindPending) {
      if (pending === "/quit" || pending === "/exit") {
        shutdown();
        return;
      }
      if (transportControls && (pending === "/skip" || pending === "/stop")) {
        controlPlayback(pending.slice(1));
        return;
      }
      // /onair stops a stream at once; the request to go on air waits in the queue like any message.
      const queued = onAirControls && pending === "/onair" ? onAirRequest() : pending;
      if (options?.fromQueue) room.putBack(sessionId(), options.fromQueue);
      else if (queued) {
        try {
          room.queue({ sessionId: sessionId(), text: queued, kind: queued.startsWith("/") ? "command" : "message" });
        } catch (error) {
          // A full queue, or one that can't be saved, gives the words back.
          editor.setText(queued);
          if (error?.code !== "queue_full") setFooter(tr("Something went wrong: {error}", { error: sanitizeTerminalText(error.message) }), failure);
        }
      }
      if (queued && rewindPending) queuePaused = true;
      if (!cleanedUp) tui.requestRender();
      return;
    }
    releaseQueue = !queuePaused;
    const submission = submitListeningTurn(rawValue, options);
    activeSubmission = submission;
    try { await submission; }
    finally {
      if (activeSubmission === submission) activeSubmission = null;
      if (!busy && !cleanedUp && releaseQueue) settleQueue();
    }
  };

  // The terminal and the App show the same conversation: the one either opened last. The terminal
  // follows a switch made in the App, draws what the App adds, and shows a reply the App is writing
  // as it grows, holding new messages in the queue until it ends.
  const LOOK_MS = { idle: 1_000, answering: 300 };
  let seenVersion = null;
  // The conversation on screen and the saved messages it shows.
  let drawn = { session: sessionId(), ids: new Set() };
  const savedEntries = () => application.conversationEntries?.({ limit: 500 }) ?? [];
  const markDrawn = () => {
    const reply = application.replyElsewhere?.() ?? null;
    drawn = { session: sessionId(), ids: new Set(savedEntries().map((entry) => entry.entry_id).filter((id) => id !== reply?.entry_id)) };
    seenVersion = null;
  };
  const addSavedTurns = (turns) => {
    for (const turn of turns) {
      if (turn.role === "user") addUserMessage(sanitizeTerminalText(turn.text));
      if (turn.role === "assistant") addMoondogMessage(turn.text);
    }
  };
  // Draws the saved conversation. A reply still running elsewhere is left to the watcher, which draws it live.
  const drawSavedConversation = () => {
    if (libraryLocation && libraryLocation.session !== sessionId()) libraryLocation = null;
    const reply = application.replyElsewhere?.() ?? null;
    const turns = application.currentConversationTurns?.({ limit: 40 }) ?? application.currentSessionTurns({ limit: 40 });
    const last = reply ? turns.findLastIndex((turn) => turn.role === "user") : -1;
    if (last >= 0 && turns[last].text === reply.user_text) turns.splice(last);
    profileDiscoveryDraft = null;
    transcript.clear();
    homeVisible = turns.length === 0 && !reply;
    homeFocused = false;
    editor.focused = true;
    addSavedTurns(turns);
    return turns;
  };
  const endElsewhere = () => {
    if (!elsewhere) return;
    elsewhere = null;
    setBusy(false);
    setFooter(tr("Ready."));
  };
  const followElsewhere = () => {
    const id = application.activeConversationId?.();
    if (!id || id === sessionId() || composingDraft || (elsewhere && !queuePaused && waiting().length)) return;
    storeRecall();
    savePendingConversation();
    if (!application.followActiveConversation?.()) return;
    endElsewhere();
    activeRuntime.restoreSession();
    const now = sessionId();
    installRecall(now, recallBySession.get(now) ?? recallFromTurns());
    conversationTitle = "";
    drawSavedConversation();
    restorePendingConversation();
    markDrawn();
    tui.requestRender(true);
  };
  const showElsewhere = () => {
    const reply = application.replyElsewhere?.() ?? null;
    const entries = savedEntries();
    // An edit in the App took the newest drawn message out of this conversation: draw it again as saved.
    const newest = [...drawn.ids].at(-1);
    if (newest && !entries.some((entry) => entry.entry_id === newest)) {
      endElsewhere();
      drawSavedConversation();
      markDrawn();
      tui.requestRender(true);
    }
    for (const entry of entries) {
      if (drawn.ids.has(entry.entry_id) || entry.entry_id === elsewhere?.id) continue;
      if (entry.entry_id !== reply?.entry_id) {
        drawn.ids.add(entry.entry_id);
        addSavedTurns(application.conversationEntryTurns?.(entry) ?? []);
        continue;
      }
      enterConversation();
      addUserMessage(sanitizeTerminalText(reply.user_text));
      addLabel("Moondog");
      const near = replies?.get(reply.entry_id) ?? null;
      const text = near?.live.text ?? reply.assistant_text;
      const response = new PrintedMarkdown(sanitizeTerminalText(text), 1, 1, markdownTheme, textStyle);
      transcript.addChild(response);
      transcriptScroll.scrollToEnd();
      elsewhere = { id: reply.entry_id, response, text };
      setBusy(true, near ? () => replies.cancel(reply.entry_id) : null);
      setFooter(tr("Answering in another Moondog window..."));
    }
    if (!elsewhere) return;
    if (reply?.entry_id === elsewhere.id) {
      const text = replies?.get(elsewhere.id)?.live.text ?? reply.assistant_text;
      if (text !== elsewhere.text) {
        elsewhere.text = text;
        elsewhere.response.setText(sanitizeTerminalText(text));
        tui.requestRender();
      }
      return;
    }
    // The reply ended: draw it as saved, then send what waited in the queue.
    const saved = savedEntries().find((entry) => entry.entry_id === elsewhere.id);
    const answer = saved ? (application.conversationEntryTurns?.(saved) ?? []).find((turn) => turn.role === "assistant") : null;
    elsewhere.response.setText(sanitizeTerminalText(answer?.text ?? elsewhere.text));
    drawn.ids.add(elsewhere.id);
    endElsewhere();
    if (saved?.outcome === "completed") failedIn = null;
    settleQueue();
  };
  const syncShownConversation = () => {
    const version = application.memoryStore?.dataVersion?.();
    if (version === undefined) return;
    if (drawn.session !== sessionId()) markDrawn();
    if (version !== seenVersion || elsewhere) {
      seenVersion = version;
      showElsewhere();
      // A draft only mirrored here follows the saved one, so a draft sent or cleared in another window leaves this editor too.
      if (!composingDraft && (queuePaused || !waiting().length) &&
        application.conversationPending?.()?.draft !== savedPending.draft) {
        restorePendingConversation();
        tui.requestRender();
      }
    }
  };
  const lookElsewhere = () => {
    if (typeof application.memoryStore?.dataVersion !== "function") return null;
    if ((busy && !elsewhere) || rewindPending || tui.hasOverlay() || profileView || importView || firstRunView) return LOOK_MS.idle;
    followElsewhere();
    syncShownConversation();
    return elsewhere ? LOOK_MS.answering : LOOK_MS.idle;
  };
  // One in this process is drawn as it happens, not at the next look.
  const stopFollowingReplies = replies?.subscribe(({ owner, sessionId: session }) => {
    if (cleanedUp || owner === room.slots || session !== sessionId()) return;
    try { lookElsewhere(); } catch { /* A busy or closing store; the next look tries again. */ }
  });
  const watchElsewhere = () => {
    if (cleanedUp) return;
    let wait = LOOK_MS.idle;
    try { wait = lookElsewhere(); } catch { /* A busy or closing store; the next look tries again. */ }
    if (wait === null || cleanedUp) return;
    watchTimer = setTimeout(watchElsewhere, wait);
    watchTimer.unref?.();
  };

  tui.addInputListener((data) => {
    if (tui.hasOverlay()) return undefined;
    // The first run takes every key. Ctrl+C stops a step that can stop, or leaves Moondog as
    // anywhere else; an unfinished first run asks again next time.
    if (firstRunView) {
      if (busy) {
        if (matchesKey(data, "ctrl+c") && cancelWork && !cancellationRequested) {
          cancellationRequested = true;
          setFooter(tr("Stopping..."));
          cancelWork();
        }
        return { consume: true };
      }
      if (matchesKey(data, "ctrl+c")) { shutdown(); return { consume: true }; }
      return undefined;
    }
    if (importView) {
      if (busy) {
        if (importPage === "signin" && (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))) importAuthController?.abort();
        if (importPage === "working" && (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))) {
          importReadController?.abort();
        }
        return { consume: true };
      }
      if (matchesKey(data, "ctrl+c")) {
        closeImport();
        return { consume: true };
      }
      return undefined;
    }
    if (!busy && matchesKey(data, "ctrl+p")) {
      void openCommandPalette();
      return { consume: true };
    }
    if (profileView) {
      if (busy) return { consume: true };
      if (matchesKey(data, "ctrl+c")) { closeProfile(); return { consume: true }; }
      return undefined;
    }
    if (matchesKey(data, "alt+r")) {
      void editor.onSubmit('/rewind');
      return { consume: true };
    }
    if (!busy && homeVisible && !editor.getText()) {
      if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) {
        homeFocused = !homeFocused;
        editor.focused = !homeFocused;
        tui.requestRender();
        return { consume: true };
      }
      if (homeFocused) {
        if (matchesKey(data, "up") || matchesKey(data, "down")) {
          homeSelected = (homeSelected + (matchesKey(data, "up") ? -1 : 1) + homeActions.length) % homeActions.length;
          tui.requestRender();
          return { consume: true };
        }
        if (matchesKey(data, "enter")) {
          homeFocused = false;
          editor.focused = true;
          editor.onSubmit(`/${homeActions[homeSelected].command}`);
          return { consume: true };
        }
        if (matchesKey(data, "escape")) {
          homeFocused = false;
          editor.focused = true;
          tui.requestRender();
          return { consume: true };
        }
        // Printable input and bracketed paste go untouched to the same editor.
        if (!matchesKey(data, "ctrl+c")) {
          homeFocused = false;
          editor.focused = true;
        }
      }
    }
    if ((busy || queuePaused) && !editor.isShowingAutocomplete() && matchesKey(data, "up") && !editor.getText() && waiting().length) {
      const taken = room.withdraw(waiting().at(-1));
      editor.setText(taken?.text ?? "");
      if (taken && imagesLost(taken)) setFooter(tr("This message's images were lost when Moondog closed. Add their file paths before you send it."), warning);
      tui.requestRender();
      return { consume: true };
    }
    if (!matchesKey(data, "ctrl+c")) return undefined;
    if (busy) {
      if (cancelWork) {
        if (!cancellationRequested) {
          cancellationRequested = true;
          setFooter(tr("Stopping..."));
          cancelWork();
        }
      } else {
        setFooter(tr("This can't be stopped halfway. Almost there..."));
      }
    } else {
      shutdown();
    }
    return { consume: true };
  });

  setFooter(resumed ? tr("Ready.") : tr("New conversation · /resume history"));
  void sourceStatusTask.then((error) => {
    if (cleanedUp || !error || footerText !== tr("New conversation · /resume history")) return;
    setFooter(tr("Couldn't read the music library: {error}", { error: sanitizeTerminalText(error.message) }), warning);
  });
  try {
    startAttempted = true;
    if (resumed) {
      drawSavedConversation();
      restorePendingConversation();
      markDrawn();
    }
    tui.start();
    // The first frame draws after this, so a first launch never shows the sleeve before the first run.
    if (firstRunAtLaunch?.needed) openFirstRun(firstRunAtLaunch);
    watchTimer = setTimeout(watchElsewhere, LOOK_MS.idle);
    watchTimer.unref?.();
    if (checkUpdates) void Promise.resolve().then(() => checkUpdates({ signal: updateCheckController.signal })).then(result => {
      if (cleanedUp || result?.state !== "available") return;
      updateNotice = tr("Moondog {version} available · /update", { version: result.latest });
      tui.requestRender();
    }).catch(() => {});
    void updateHomeLyrics();
    // The client may have gone while the room was opening.
    if (leave?.signal.aborted && !cleanedUp) shutdown();
    await stoppedPromise;
  } finally {
    cleanup();
    leave?.left(exitRequest);
    await lyricTask;
    await firstRunSaving;
    if (leave) await room.close({ mode: "drain" });
  }
  return exitRequest;
}
