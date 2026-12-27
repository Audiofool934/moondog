// The window's side of the listening room. It drives the same application and agent the
// terminal uses, with messages from the window instead of keystrokes: a turn streams back
// as text and activity, and Spotify's player state arrives whenever it may have changed.
// Several conversations can answer at once, each in its own slot; settings, sign-in,
// devices and imports go through the same services the terminal uses.
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { LOCALES, normalizeLocale, screenTranslator } from "../src/i18n/index.mjs";
import { formatImportReceipt, formatLocalResult, problemReportText } from "../src/surfaces/cli/format-output.mjs";
import { HistoryImportView } from "../src/surfaces/cli/history-import-view.mjs";
import { formatReadingChoiceChanges } from "../src/surfaces/cli/listener-profile-command.mjs";
import { listenerDay } from "../src/surfaces/import-source-history.mjs";
import { buildTasteProfileModel, readTasteReviewProfile } from "../src/surfaces/cli/taste-profile-model.mjs";
import { setAppleMusicStorefront } from "../src/integrations/apple-music/storefront.mjs";
import { within } from "../src/core/host.mjs";
import { createPlayFollower } from "../src/core/play-follower.mjs";
import { createKeepRecordings, rememberKeepSong } from "./keep-recordings.mjs";
import { profileSeedForDraft } from "../src/core/profile-discovery-draft.mjs";
import { hasLibraryDraftHeader, libraryDraftLocation } from "../src/core/library-draft.mjs";
import { mirrorsSource } from "../src/core/library-names.mjs";
import { shortConversationTitle } from "../src/memory/local-memory-store.mjs";
import { createListenerRuntime } from "../src/runtime/listener-runtime.mjs";
import { runtimeBehindSelection } from "../src/runtime/pi/runtime-selection.mjs";
import { noteProblem } from "../src/core/recent-problems.mjs";

// Every Spotify read counts against the listener's app quota, and a used-up quota blocks player reads
// for hours. The window's clock runs on its own between reads, so a showing window reads just after
// the song should end, and otherwise only often enough to notice a change made elsewhere, such as a
// pause on the phone. Up next is read when the song changes, after a tool or control, or this often.
const PLAYER_POLL_MS = { showing: 30_000, hidden: 60_000 };
const SONG_END_SLACK_MS = 1_500;
const QUEUE_READ_MS = 120_000;
// NetEase is read through ncm-cli on this Mac and costs no quota, and so is the Music app.
const NETEASE_POLL_MS = 5_000;
const MUSIC_APP_POLL_MS = 5_000;
// After a press on the player, the window keeps the player pressed this long, even if another one
// plays meanwhile, so a second press acts on the same music.
const CONTROL_HOLD_MS = 30_000;
// A song that stops this close to its end ended, rather than being paused.
const ENDED_WITHIN_MS = 5_000;
// Coming back to the window reads Spotify once, at most this often, to show a change made elsewhere.
const FOCUS_READ_MS = 10_000;
// How often a showing window looks for what the terminal or another window changed, and how often
// while one of them answers in the conversation shown here.
const LOOK_MS = { idle: 2_000, answering: 300 };
// Tools whose results can change what Spotify or the Music app is playing, or what comes next.
const PLAYER_TOOLS = /^moondog_(?:spotify_(?:player_control|queue_add|queue_batch|queue_similar|device_transfer)|music_app_control)$/u;
// At most this many conversations hold an agent at once; idle ones are reused first.
const MAX_SLOTS = 4;
// How much of a reopened conversation the window draws, and how many conversations its list holds.
const TRANSCRIPT_ENTRIES = 200;
const SESSION_LIMIT = 5_000;

const coverOf = (item) => (typeof item?.image === "string" ? item.image : null);
// Spotify pads the queue of a one-song play with that same song, and lists a repeated song once per
// repeat; up next shows what actually comes next, each song once in a row.
export function upNext(queue, current) {
  const uri = (item) => (typeof item?.uri === "string" ? item.uri : null);
  return queue.filter((item, index) => !uri(item) || (uri(item) !== uri(current) && uri(item) !== uri(queue[index - 1])));
}

// Up next shows this many songs, and `further` says how many wait after them where the whole queue is known. Spotify lists
// 20 at most, filled up with songs of its own choosing, and the Music app a part of its playlist, so theirs is left out.
const UP_NEXT_SHOWN = 8;
const further = (total) => (total > UP_NEXT_SHOWN ? { further: total - UP_NEXT_SHOWN } : {});
const upNextAhead = (queue, current) => {
  const shown = new Set(upNext(queue, current));
  return queue.flatMap((entry, at) => (shown.has(entry) ? [{ entry, ahead: at + 1 }] : []));
};

// A song's page in Spotify, where the listener can save it or add it to a playlist.
const spotifyLink = (uri) => {
  const [, kind, id] = String(uri ?? "").match(/^spotify:(track|episode):([A-Za-z0-9]+)$/u) ?? [];
  return kind ? `https://open.spotify.com/${kind}/${id}` : null;
};
const trackOf = (item) => item && {
  title: item.name ?? "",
  link: spotifyLink(item.uri),
  artists: item.artists ?? (item.publisher ? [item.publisher] : []),
  album: item.album ?? null,
  image: coverOf(item),
  durationMs: Number.isInteger(item.duration_ms) ? item.duration_ms : null,
};
const errorText = (error) => String(error?.message ?? error ?? "").slice(0, 400);
// On Air, Moondog's own channel: null, or its stream's phase, when it started, when it ends at the
// latest, and how many tracks it made.
const onAirOf = (view) => (view ? { phase: view.phase, startedAt: view.started_at, endsAt: view.ends_at, tracks: view.tracks_made } : null);

export function runWindowRoom(services, { port, hostPort = null, send, quit = null, interrupt = null, focus = null, resume = null }) {
  const { application: base, rebuildRuntime, saveRuntimeSelection, toolTrace = null, openConversation, modelSettings, saveLanguage, savePlaybackService,
    prepareImport, prepareRecentImport, refreshImportedData, lastfm, runSpotify, watchModelSettings, firstRun, generation, replies = null } = services;
  // The conversations, their agents and the messages waiting behind a reply. Slot 0 is the core's own
  // application and agent. The core closes every conversation after the room ends.
  const runtime = createListenerRuntime({ application: base, agent: services.runtime, openConversation, rebuildAgent: rebuildRuntime, maxSessions: MAX_SLOTS, replies,
    selectionOf: (session) => picks.get(session) ?? null, gate: () => saving, beforeStart });
  const { slots, sessionOf, slotFor, settle } = runtime;
  let current = slots[0];
  let visible = true;
  let pollTimer = null;
  let polling = null;
  let closed = false;

  const busy = () => slots.some((slot) => slot.turn);
  // Only stable session IDs cross the bridge for an unsent photo. A deletion
  // in another client can then release the corresponding window-local draft.
  const photoSessions = new Set();
  // The window gets each waiting message's words and its images' names; the runtime keeps the images. The
  // window knows a message by the key it sent it with.
  const queuedShown = (session) => runtime.snapshot({ sessionId: session }).waiting
    .map(({ commandId, text, images, imagesLost }) => ({ id: commandId, text, images, ...(imagesLost ? { imagesLost } : {}) }));
  const sendQueued = (session) => send({ type: "queued", session, items: queuedShown(session) });
  const sessions = () => (base.listSavedSessions?.({ limit: SESSION_LIMIT }) ?? []).map((session) => ({
    id: session.session_id, title: String(session.title ?? "").replace(/\s+/gu, " ").trim(),
    updatedAt: session.updated_at ?? session.started_at, branch: Boolean(session.parent_session_id),
    pinned: Boolean(session.pinned_at), folderId: session.folder_id ?? null, customTitle: session.custom_title === true,
  }));
  // A conversation on its first reply has nothing saved yet, so the list shows it from the live turn.
  const listed = (saved = sessions()) => {
    const ids = new Set(saved.map((session) => session.id));
    const fresh = slots.filter((slot) => slot.live && !ids.has(sessionOf(slot))).map((slot) => ({ id: sessionOf(slot),
      title: shortConversationTitle(slot.live.user), updatedAt: new Date().toISOString(), branch: false, pinned: false, folderId: null, customTitle: false }));
    return [...saved.filter((session) => session.pinned), ...fresh, ...saved.filter((session) => !session.pinned)];
  };
  const folders = () => (base.listConversationFolders?.() ?? []).map((folder) => ({ id: folder.folder_id ?? folder.id, name: folder.name, position: folder.position ?? 0 }));
  // The saved list and folders the window last got, so a look that finds nothing new sends nothing.
  let shown = null;
  let draftListTimer = null;
  // Also those another client of this process answers.
  const runningSessions = () => [...new Set([...slots.filter((slot) => slot.turn).map(sessionOf), ...replies?.sessions() ?? []])];
  const sendSessions = () => {
    const saved = sessions();
    const folderList = folders();
    shown = JSON.stringify([saved, folderList]);
    send({ type: "sessions", sessions: listed(saved), folders: folderList, current: sessionOf(current),
      running: runningSessions() });
  };
  // The last save of a draft wins, from the window or the terminal. The window numbers its saves, and
  // a draft sent to it carries the last number the room had, so a draft saved elsewhere cannot replace
  // words the window typed after it. Only the selected row supplies a new seed.
  let drawnComposer = null;
  let windowEdit = 0;
  const compactDraft = (pending) => pending?.draft ? { draft: pending.draft, ...(pending.profileSeed ? { profileSeed: pending.profileSeed } : {}),
    ...(pending.libraryLocation ? { libraryLocation: pending.libraryLocation } : {}) } : null;
  const composerOf = (slot) => compactDraft(slot.application.conversationPending?.());
  function observeComposer(session, pending) {
    const next = JSON.stringify([session, pending]);
    const changed = next !== drawnComposer;
    drawnComposer = next;
    return changed;
  }
  function saveDraft(data) {
    if (Number.isSafeInteger(data.edit)) windowEdit = data.edit;
    if (!data.session || data.session !== sessionOf(current) || typeof data.text !== "string" || data.text.length > 8_000) return;
    const application = current.application;
    const pending = application.conversationPending?.();
    if (!pending) return;
    const location = libraryDraftLocation(data.libraryLocation);
    const profileSeed = !location && profileSeedForDraft(data.text, data.profileSeed ?? pending.profileSeed);
    observeComposer(data.session, compactDraft(application.conversationPending({ draft: data.text,
      ...(profileSeed ? { profileSeed } : {}), ...(location ? { libraryLocation: location } : {}) })));
    // Draft-only conversations use their first words in the sidebar. Update the list after typing settles.
    clearTimeout(draftListTimer);
    draftListTimer = setTimeout(() => { if (!closed) sendSessions(); }, 200);
    draftListTimer.unref?.();
  }
  // The terminal and the window show the same conversation: the one either opened last. Both save to the
  // same memory store. While the window shows, SQLite's data version says whether another connection
  // committed since the last look.
  let seen = null;
  let sessionsTimer = null;
  // A reply the terminal or another window is writing in the conversation shown here: { session, live }.
  let remote = null;
  // The saved transcript the window last got, so a look that finds nothing new sends nothing.
  let drawn = null;
  function lookForChanges() {
    lookForLibrary();
    try {
      follow();
      const version = base.memoryStore?.dataVersion?.();
      const changed = version !== undefined && version !== seen;
      if (changed) {
        seen = version;
        const session = sessionOf(current), pending = composerOf(current);
        if (observeComposer(session, pending)) send({ type: "composer-draft", session, pending, edit: windowEdit });
        const deleted = [...photoSessions].filter(id => base.memoryStore?.sessionExists?.(id) === false);
        if (deleted.length) {
          for (const id of deleted) photoSessions.delete(id);
          send({ type: "sessions-deleted", ids: deleted });
        }
        if (JSON.stringify([sessions(), folders()]) !== shown) sendSessions();
      }
      // A writer that exits abruptly leaves its last partial reply in SQLite.
      if (changed || remote) showReplyElsewhere();
      runtime.checkElsewhere((id) => base.memoryStore?.sessionExists?.(id) !== false);
    } catch { /* A busy or closing store; the next look tries again. */ }
  }
  const scheduleSessions = () => {
    clearTimeout(sessionsTimer);
    if (closed || (!visible && !runtime.blocked.size)) return;
    sessionsTimer = setTimeout(() => { lookForChanges(); scheduleSessions(); }, remote || runtime.blocked.size ? LOOK_MS.answering : LOOK_MS.idle);
  };
  // Moves the window to the conversation the terminal or another window opened. A slot that holds it shows
  // it; otherwise an idle slot takes it over. With every slot answering, the next look tries again.
  function follow() {
    const id = base.activeConversationId?.();
    if (!id || id === sessionOf(current)) return;
    let slot = slotFor(id);
    if (!slot) {
      slot = runtime.freeSlot(current);
      // A new one is opened when the idle ones are kept: for a waiting message, or for something to approve.
      if (!slot && (runtime.blocked.size || slots.some((candidate) => !candidate.turn)) && !runtime.opening.has(id)) void runtime.allocate(id)?.catch(() => {});
      if (!slot) return;
      runtime.leave(slot);
      if (!slot.application.followActiveConversation?.()) return;
      slot.runtime.restoreSession?.();
      void settle(slot).then(() => { if (slot === current) sendStatus(); }, () => {});
    }
    current = slot;
    remote = null;
    runtime.restore(slot);
    sendSession(slot);
    sendSessions();
    sendStatus();
  }
  // Draws a reply that runs elsewhere as it grows, and the saved conversation once it ends.
  function showReplyElsewhere() {
    const slot = current;
    if (slot.turn) return;
    const session = sessionOf(slot);
    const reply = slot.application.replyElsewhere?.() ?? null;
    // One in this process is followed as it happens, ahead of what is saved.
    const near = reply && replies?.get(reply.entry_id)?.live;
    if (reply && remote?.session === session && remote.live.id === reply.entry_id) {
      if (!near && reply.assistant_text !== remote.live.text) {
        remote.live.text = reply.assistant_text;
        send({ type: "text", session, id: reply.entry_id, replace: reply.assistant_text });
      }
      return;
    }
    const ended = remote !== null;
    remote = reply ? { session, live: { id: reply.entry_id, user: reply.user_text, text: near?.text ?? reply.assistant_text, activity: structuredClone(near?.activity ?? []) } } : null;
    if (reply || ended || JSON.stringify([session, transcript(slot)]) !== drawn) sendSession(slot);
  }

  // Another client of this process: its reply shows here word by word, and what waited for it goes once it ends.
  const unfollowReplies = replies?.subscribe(({ type, sessionId: session, runId: id, owner, append, replace, ...step }) => {
    if (closed || owner === slots) return;
    if (type === "run.started" || type === "run.ended") {
      lookForChanges();
      return sendSessions();
    }
    if (session !== sessionOf(current)) return;
    // The first word finds it; that look already draws the word.
    if (remote?.live.id !== id) return showReplyElsewhere();
    if (type === "run.text") {
      remote.live.text = replace ?? remote.live.text + append;
      send({ type: "text", session, id, ...(replace === undefined ? { delta: append } : { replace }) });
    } else if (type === "run.activity") {
      const known = remote.live.activity.find((entry) => entry.call === step.call);
      if (known) known.state = step.state; else remote.live.activity.push({ ...step });
      send({ type: "activity", session, id, ...step });
    }
  });

  // A running turn is kept live in its slot; the saved entry for it is still "running", so the
  // transcript leaves it out and the window draws the live version instead. A reply running in the
  // terminal is drawn the same way.
  const liveOf = (slot) => slot.live ?? (slot === current && remote?.session === sessionOf(slot) ? remote.live : null);
  // A reply's record sleeves can be reopened after switching chats. Keep only local album ids,
  // for at most four windows of transcript, and nothing on disk.
  const recordsByEntry = new Map();
  // Each message carries the saved entry it belongs to, so the window can edit a message in place or
  // branch from a reply.
  function transcript(slot) {
    const { application } = slot;
    const saved = typeof application.conversationEntries === "function" && typeof application.conversationEntryTurns === "function"
      ? application.conversationEntries({ limit: TRANSCRIPT_ENTRIES }).flatMap((entry) => application.conversationEntryTurns(entry)
        .map((turn) => ({ ...turn, entry: entry.entry_id }))).slice(-2 * TRANSCRIPT_ENTRIES)
      : application.currentConversationTurns?.({ limit: 2 * TRANSCRIPT_ENTRIES }) ?? [];
    const turns = saved.filter((entry) => entry.role === "user" || entry.role === "assistant")
      .map((entry) => ({ role: entry.role, text: entry.text, ...(entry.libraryRef ? { libraryRef: entry.libraryRef } : {}), ...(entry.entry ? { entry: entry.entry } : {}),
        ...(entry.role === "assistant" && recordsByEntry.has(entry.entry) ? { records: recordsByEntry.get(entry.entry) } : {}) }));
    const live = liveOf(slot);
    if (live) {
      const last = turns.findLastIndex((entry) => entry.role === "user");
      if (last >= 0 && turns[last].text === live.user) turns.splice(last);
    }
    return turns;
  }
  const sendSession = (slot) => {
    const turns = transcript(slot);
    if (slot === current) drawn = JSON.stringify([sessionOf(slot), turns]);
    const live = liveOf(slot);
    const session = sessionOf(slot), pending = composerOf(slot);
    if (slot === current) observeComposer(session, pending);
    send({ type: "session", current: session, pending, edit: windowEdit, transcript: turns, live: live ? structuredClone(live) : null, queued: queuedShown(session) });
  };

  // A model chosen while the shown conversation answers applies when its reply ends; the window shows it already.
  function modelOf(slot) {
    const running = slot.runtime.publicStatus?.() ?? {};
    const chosen = slot.stale ? slot.stale.selection ?? defaults : null;
    const same = chosen?.provider === running.provider && chosen?.model === running.model;
    return chosen ? { ...running, state: "configured", provider: chosen.provider, model: chosen.model, effort: chosen.effort ?? null,
      thinking_level: null, effort_levels: same ? running.effort_levels : [] } : running;
  }
  function status() {
    const model = modelOf(current);
    const spotify = base.spotifyStatus?.() ?? {};
    return {
      locale: base.locale,
      locales: Object.entries(LOCALES).map(([code, value]) => ({ code, name: value.name, nativeName: value.nativeName })),
      // own: this conversation answers with a model chosen for it rather than the default.
      model: { state: model.state ?? "offline", provider: model.provider ?? null, model: model.model ?? null,
        effort: model.effort ?? null, thinking: model.thinking_level ?? null, effortLevels: model.effort_levels ?? [], reason: model.reason ?? null,
        own: picks.has(sessionOf(current)) },
      spotify: base.spotifyReady?.() === true ? "ready" : "unavailable",
      spotifyAccount: { state: spotify.state ?? "unavailable", clientId: spotify.client_id_configured === true },
      playbackService: base.playbackService ?? "spotify",
      // NetEase Cloud Music is offered once ncm-cli is installed and signed in; a failed check says why.
      netease: base.neteasePlayer?.status?.().state ?? "unavailable",
      neteaseMessage: base.neteasePlayer?.status?.().message ?? null,
      // Making music on this Mac: whether it is on, what the core found at its folder, and that folder.
      generation: generationStatus(),
      memory: base.memoryStatus?.().state ?? "unavailable",
      // { needed, service, model } once read, null before; see refreshFirstRun.
      firstRun: firstRunState,
      onAir: onAirOf(base.streamView?.() ?? null),
    };
  }
  // source: where the install comes from, "managed" for the one Moondog downloaded; model: the one in use.
  // setup: the downloads, as the core's setup last reported them, or null before its first report.
  function generationStatus() {
    const found = generation?.status?.();
    return found ? { state: found.state, enabled: found.enabled === true, install: found.install, missing: found.missing ?? null, path: found.path ?? null,
      source: found.source ?? null, model: found.model ?? null, managed: found.managed === true, setup: setupShown } : null;
  }
  const sendStatus = () => {
    // What a room started can end after it closed, and in the server an error then would end every room.
    if (closed) return;
    send({ type: "status", ...status() });
    // Until the first run is over, any change of model or music service may end it.
    if (firstRun && firstRunState?.needed !== false) void refreshFirstRun();
  };

  // Stable Audio 3's downloads, shared with the terminal: what is installed and the one job that may run.
  // A job this window started that ends well puts its model in use, unless another install already is.
  const setup = generation?.setup ?? null;
  let setupShown = null;
  let startedHere = null;
  function setupChanged(next) {
    if (closed || !next) return;
    const before = setupShown?.job;
    setupShown = next;
    send({ type: "generation-setup", setup: next });
    if (!before || before.error || next.job) return;
    startedHere = null;
    // The core's setup already chose what makes music once the download ended; the window only reads it.
    void (async () => {
      await generation.check();
      sendStatus();
    })().catch(() => {});
  }
  const readSetup = () => Promise.resolve().then(() => setup?.status()).then(setupChanged, () => {});

  // The one-time music service and model setup. The window asks while `needed`; the terminal shares
  // first-run.json, so finishing or skipping on either side ends it on both. Once over it stays over.
  let firstRunState = null;
  async function refreshFirstRun() {
    if (!firstRun || closed) return;
    const next = await firstRun.state({ modelReady: modelOf(current).state === "configured" }).catch(() => null);
    if (!next || closed || JSON.stringify(next) === JSON.stringify(firstRunState)) return;
    firstRunState = next;
    sendStatus();
  }

  // A model chosen or a sign-in made in the terminal. An agent behind it is rebuilt from the saved
  // settings; one answering is rebuilt when its turn ends, as it would be for a choice made here.
  // A conversation with a model of its own keeps it; one on an endpoint that changed gets a new agent,
  // since its address or key may have. The menu's list and the default show in Settings either way.
  async function followModel(selection, changed = "settings") {
    if (closed) return;
    defaults = selection ?? null;
    // An invite code for Moondog's own model changes as an endpoint's key does.
    const onEndpoint = (slot) => changed === "endpoints" && /^(?:endpoint-|moondog$)/u.test(String(slot.runtime.publicStatus?.().provider ?? ""));
    const behind = slots.filter((slot) => !slot.stale && (onEndpoint(slot) ||
      (!picks.has(sessionOf(slot)) && runtimeBehindSelection(slot.runtime.publicStatus?.(), selection))));
    for (const slot of behind) {
      const wanted = picks.get(sessionOf(slot)) ?? null;
      await runtime.select(slot, wanted);
    }
    if (behind.length) sendStatus();
    if (behind.length || changed !== "settings") await sendModels();
    await sendList();
    // A new chat model changes what vision on auto means; a key or a role changes web search.
    await sendRoles();
  }

  // On Air. The stream's last change, so a read that began before it is not taken for news about it.
  let onAirChangedAt = 0;
  // Whether each player the window reads was playing at its last read that counted.
  const heardPlaying = { musicApp: false, spotify: false, netease: false };
  // While on air, music that starts anywhere Moondog can see ends the stream, so two things never play
  // at once on this Mac. Only a change from not playing to playing counts, and only from a read that
  // began after the stream's last change: an older read can still see the music the stream just paused,
  // and the next read decides instead. Until the stream's first track plays, the music before it plays
  // on. Without a stream, music started in the Music app still stops Moondog's own player.
  // Spotify reports a pause late, as the window's pressed toggle allows for, so a read that began just
  // after a change can still see the music the stream paused.
  const SETTLE_MS = 2_000;
  function heard(source, playing, startedAt) {
    const before = heardPlaying[source];
    const stream = base.streamView?.() ?? null;
    if (playing && !before && stream && startedAt < onAirChangedAt + SETTLE_MS) return;
    heardPlaying[source] = playing;
    if (!playing || before) return;
    const onAir = stream !== null && stream.phase !== "starting";
    if (!onAir && source !== "musicApp") return;
    if (onAir) base.atmosphereStream?.stop?.("other_music");
    base.musicPreviewPlayer?.stop?.();
  }

  // Player
  // The shared NetEase player follows its queue. Spotify's active device is sampled here.
  const spotifyPicks = createPlayFollower({ record: (play) => base.noteSuggestionOutcome?.({ service: "spotify", ...play,
    providerTrackId: play.song.id, title: play.song.title, artists: play.song.artists, ended_at: play.ended_at }) });
  const keepRecordings = createKeepRecordings();
  // While a mixed playlist waits for a service to find its next song, that song is shown and not the service's last one.
  function readStarting() {
    const song = base.startingSong?.();
    return song ? { type: "player", spotify: base.spotifyReady?.() === true ? "ready" : "unavailable",
      now: { ...song, link: null, durationMs: null, ...(base.playbackService === "netease" ? { service: "netease" } : {}), keepRef: null, canQueue: false, playing: false, progressMs: 0,
        device: null, deviceType: "computer", repeat: "off", shuffle: false, disallows: [], observedAt: Date.now() }, next: [] } : null;
  }
  async function readNetease() {
    const spotify = base.spotifyReady?.() === true ? "ready" : "unavailable";
    if (base.neteaseReady?.() !== true) return { type: "player", spotify, now: null, next: [] };
    const startedAt = Date.now();
    const now = await base.neteasePlayer.nowPlaying();
    heard("netease", now.state === "playing", startedAt);
    const track = (song) => ({ title: song.title, link: null, artists: song.artists, album: song.album, image: song.image, durationMs: song.duration_ms });
    const recording = now.song?.original_id ?? now.song?.id;
    return { type: "player", spotify,
      now: now.song ? { ...track(now.song), service: "netease", keepRef: rememberKeepSong(keepRecordings, now.song, "netease_id", recording),
        canQueue: Boolean(now.song.id), playing: now.state === "playing", progressMs: now.position_ms,
        device: null, deviceType: "computer", repeat: "off", shuffle: false, disallows: [], observedAt: Date.now() } : null,
      next: now.next.slice(0, UP_NEXT_SHOWN).map((song, at) => ({ ...track(song), ahead: at + 1 })), ...further(now.next.length) };
  }
  // While Spotify has asked Moondog to wait, the window reads nothing from it and says until when.
  let spotifyLimitedUntil = 0;
  const limited = () => ({ type: "player", spotify: "limited", resumeAt: spotifyLimitedUntil, now: null, next: [] });
  const noteLimit = (error) => {
    if (error?.code !== "spotify_quota_exceeded") return false;
    spotifyLimitedUntil = Date.now() + (error.retryAfterSeconds ?? 60) * 1000;
    return true;
  };
  let queueRead = { uri: null, at: 0, queue: null };
  let queueStale = true;
  let playingNow = false;
  // The chosen service's player: Spotify's active device, or NetEase.
  async function readChosen() {
    // A read that was on its way when the wait began still names the last song.
    return readStarting() ?? await readService().then((read) => readStarting() ?? read);
  }
  async function readService() {
    if (base.playbackService === "netease") return readNetease();
    const service = base.spotifyConnection?.service;
    if (base.spotifyReady?.() !== true || !service) return { type: "player", spotify: "unavailable", now: null, next: [] };
    if (spotifyLimitedUntil > Date.now()) return limited();
    let player;
    const startedAt = Date.now();
    try {
      player = await service.currentPlayer();
    } catch (error) {
      if (noteLimit(error)) return limited();
      throw error;
    }
    const observedAt = Date.now();
    spotifyLimitedUntil = 0;
    const item = player?.state === "available" ? player.item : null;
    playingNow = player?.is_playing === true && Boolean(item);
    // Spotify on another device, such as a phone, plays nothing on this Mac.
    heard("spotify", playingNow && base.spotifyOnThisMac?.(player.device) === true, startedAt);
    if (item && (queueStale || item.uri !== queueRead.uri || !within(queueRead.at, QUEUE_READ_MS))) {
      queueStale = false;
      queueRead = { uri: item.uri, at: Date.now(), queue: await service.queue?.().catch(() => null) };
    }
    const queue = item ? queueRead.queue : null;
    notePlayer(player, item);
    spotifyPicks.observe(item ? { state: player.is_playing === true ? "playing" : "paused", position_ms: player.progress_ms,
      song: { id: item.uri ?? null, title: item.name ?? "", artists: item.artists ?? [], album: item.album ?? null, duration_ms: item.duration_ms } }
      : { state: "stopped" }, observedAt);
    const song = trackOf(item);
    const uri = /^spotify:track:[a-z0-9]+$/iu.test(item?.uri ?? "") ? item.uri : null;
    return { type: "player", spotify: "ready",
      now: item ? { ...song, keepRef: rememberKeepSong(keepRecordings, song, "spotify_uri", uri, item.isrc), playing: player.is_playing === true, progressMs: player.progress_ms ?? 0,
        canQueue: Boolean(player.device?.id && player.device.is_active !== false && !player.device.is_restricted),
        device: player.device?.name ?? null, deviceType: player.device?.type ?? null, repeat: player.repeat_state ?? "off", shuffle: player.shuffle_state === true,
        // What Spotify won't do right now, such as skip on a free account, so the window can say so before a press fails.
        disallows: player.disallowed_actions ?? [], observedAt: Date.now() } : null,
      // Each with how many skips reach it, counting the repeats of the playing song that the list leaves out.
      next: upNextAhead(queue?.queue ?? [], item).slice(0, UP_NEXT_SHOWN).map(({ entry, ahead }) => ({ ...trackOf(entry), ahead })) };
  }
  // The Music app on this Mac, which the listener plays themselves. A new song reads its cover and,
  // without shuffle, the songs after it in its playlist.
  let musicAppRunning = false;
  let musicAppSong = { id: null, image: null, next: [] };
  async function readMusicApp() {
    const player = base.musicApp;
    if (player?.available !== true) return null;
    const startedAt = Date.now();
    const now = await player.nowPlaying().catch(() => null);
    musicAppRunning = Boolean(now) && now.state !== "not_running";
    // Music the listener starts in the Music app stops Moondog's own player, so one thing plays at a time.
    heard("musicApp", now?.state === "playing", startedAt);
    if (!now?.song) return null;
    const id = `${now.song.id ?? now.song.title}\n${now.playlist?.id ?? ""}\n${now.shuffle}`;
    if (id !== musicAppSong.id) {
      const [full, image] = await Promise.all([player.nowPlaying({ tracks: true }).catch(() => null), player.cover(now.song)]);
      const playlist = full?.playlist;
      const next = !now.shuffle && playlist?.tracks && playlist.position ? playlist.tracks.slice(playlist.position - playlist.first_position + 1, playlist.position - playlist.first_position + 9) : [];
      const shown = musicAppSong = { id, image, next };
      // The songs after it get their covers one at a time in the background; the next read shows them.
      void (async () => {
        for (const song of next) {
          if (closed || musicAppSong !== shown) return;
          song.image = await player.cover(song).catch(() => null);
        }
      })();
    }
    const track = (song) => ({ title: song.title, link: null, artists: song.artists, album: song.album, image: song.image ?? null, durationMs: song.duration_ms });
    const song = { ...track(now.song), image: musicAppSong.image };
    const persistentId = typeof now.song.id === "string" && /^[0-9a-f]{16}$/iu.test(now.song.id) ? now.song.id.toUpperCase() : null;
    return {
      now: { ...song, keepRef: rememberKeepSong(keepRecordings, song, "music_app_persistent_id", persistentId), service: "apple_music", playing: now.state === "playing", progressMs: now.position_ms,
        device: "Apple Music", deviceType: "computer", repeat: now.repeat, shuffle: now.shuffle, disallows: [], observedAt: Date.now() },
      next: musicAppSong.next.slice(0, UP_NEXT_SHOWN).map((song, at) => ({ ...track(song), ahead: at + 1 })),
    };
  }
  // What the window shows: a song that plays wins over a paused one; between the two players, the
  // chosen service's first, and the Music app first when Apple Music is the chosen service.
  // A press on the player keeps the player pressed shown for a while (CONTROL_HOLD_MS).
  // Spotify is read only when its own time comes; the Music app on every pass.
  let chosenLast = null;
  let chosenReadAt = 0;
  let shownSource = null;
  let hold = { source: null, at: 0 };
  async function readPlayer({ chosen = true } = {}) {
    const music = await readMusicApp();
    let own = chosenLast;
    if (chosen || !own) {
      try {
        own = chosenLast = await readChosen();
        chosenReadAt = Date.now();
      } catch (error) {
        if (!music) throw error;
      }
    }
    const musicFirst = base.playbackService === "apple_music";
    const rank = (now, first) => (now?.playing ? 0 : now ? 2 : 4) + (first ? 0 : 1);
    const holding = within(hold.at, CONTROL_HOLD_MS);
    const showMusic = Boolean(music) && (holding && hold.source === "apple_music" ? true
      : holding && hold.source === "chosen" && own?.now ? false
        : rank(music.now, musicFirst) < rank(own?.now, !musicFirst));
    shownSource = showMusic ? "apple_music" : "chosen";
    return showMusic ? { type: "player", spotify: own?.spotify ?? "unavailable", ...(own?.resumeAt ? { resumeAt: own.resumeAt } : {}), ...music } : own;
  }
  // The local trace keeps each change between playing and stopped, with the song, position and device,
  // so a pause nobody asked for can be told apart from the end of a song or another device.
  let last = null;
  function notePlayer(player, item) {
    const playing = player?.state === "available" && player.is_playing === true;
    const now = Date.now();
    if (last && playing !== last.playing) {
      const expected = last.progressMs === null ? null : last.progressMs + (last.playing ? now - last.at : 0);
      toolTrace?.record({ source: "player", state: playing ? "playing" : "stopped", title: item?.name ?? null, uri: item?.uri ?? null,
        progressMs: player?.progress_ms ?? null, durationMs: item?.duration_ms ?? null, previousProgressMs: last.progressMs,
        msSinceLastRead: now - last.at, device: player?.device?.name ?? null, repeat: player?.repeat_state ?? null,
        context: player?.context?.type ?? null,
        ended: !playing && expected !== null && Number.isInteger(last.durationMs) && expected >= last.durationMs - ENDED_WITHIN_MS });
    }
    last = { playing, at: now, progressMs: player?.progress_ms ?? null, durationMs: item?.duration_ms ?? null };
  }
  // A playlist that goes between Moondog's player and a service: what the other one plays afterwards belongs to Up
  // next too. A service at the end of its part lists songs of its own choosing, which will not play.
  function withSongsAfter(read) {
    const after = base.songsAfter?.();
    if (!after) return read;
    const own = !after.local && read.now?.service !== "apple_music";
    const next = own ? (read.next ?? []).slice(0, after.left) : read.next;
    const past = after.songs.length - UP_NEXT_SHOWN;
    // Its part is `left` songs long, so what waits past the ones shown is known for any service.
    return { ...read, ...(own ? { next, further: after.left - next.length } : {}), after: after.songs.slice(0, UP_NEXT_SHOWN), ...(past > 0 ? { afterFurther: past } : {}) };
  }
  // One read at a time; a request while one runs reads again right after it.
  let again = false;
  // A refresh after something that can change up next (a tool, a control) reads the queue too.
  async function refreshPlayer({ queue = false, chosen = true } = {}) {
    if (closed) return;
    if (queue) queueStale = true;
    if (polling) { again = true; return polling; }
    polling = readPlayer({ chosen: chosen || queue }).then((read) => send(withSongsAfter(read)), (error) => send({ type: "player", spotify: "error", message: errorText(error), now: null, next: [] }))
      .finally(() => {
        polling = null;
        // Each read sets the next one, so a skip, a pause or a new song moves the time of that read.
        if (again) { again = false; void refreshPlayer(); } else schedulePlayer();
      });
    return polling;
  }
  const schedulePlayer = () => {
    clearTimeout(pollTimer);
    if (closed) return;
    // Spotify waits as long as it asked. A showing window reads again when the playing song should
    // have ended, if that comes before the next regular read.
    const now = Date.now();
    const netease = base.playbackService === "netease";
    const songLeftMs = playingNow && last?.durationMs ? last.durationMs - (last.progressMs ?? 0) - (now - last.at) : Infinity;
    // A clock that was set back leaves the last read still to come.
    const readAt = Math.min(chosenReadAt, now);
    const chosenDue = netease ? readAt + (visible ? NETEASE_POLL_MS : PLAYER_POLL_MS.hidden)
      : spotifyLimitedUntil > now ? spotifyLimitedUntil + 1000
        : !visible ? readAt + PLAYER_POLL_MS.hidden
          : Math.max(now + 1_000, Math.min(readAt + PLAYER_POLL_MS.showing, now + songLeftMs + SONG_END_SLACK_MS));
    // While the Music app runs, it is read more often than Spotify; it is local and costs no quota.
    const musicDue = musicAppRunning ? now + (visible ? MUSIC_APP_POLL_MS : PLAYER_POLL_MS.hidden) : Infinity;
    pollTimer = setTimeout(() => void refreshPlayer({ chosen: Date.now() >= chosenDue - 500 }), Math.max(0, Math.min(chosenDue, musicDue) - now));
  };

  // Transport presses reach the player one at a time, in the order pressed: a skip sent while a seek is still
  // on its way could otherwise land first and move the wrong song.
  let controlLine = Promise.resolve();
  async function control(action, via, positionMs, ahead) {
    // The buttons act on the player the window shows.
    const musicApp = shownSource === "apple_music";
    const netease = !musicApp && base.playbackService === "netease";
    const service = musicApp ? base.musicApp : netease ? base.neteasePlayer : base.spotifyConnection?.service;
    const ready = musicApp || (netease ? base.neteaseReady?.() === true : base.spotifyReady?.() === true);
    if (!service || !ready || !["pause", "resume", "next", "previous", "seek", "jump", "remove", "stop"].includes(action)) return;
    // A song in Up next, counted from the next one: Spotify and the Music app reach it skip by skip, NetEase at once;
    // only NetEase's queue, which Moondog keeps, can take one out.
    if ((action === "jump" || action === "remove") && !(Number.isInteger(ahead) && ahead >= 1 && ahead <= 20)) return;
    if (action === "remove" && !netease) return;
    // Only NetEase's player, which Moondog runs, stops; Spotify and the Music app pause instead.
    if (action === "stop" && !netease) return;
    toolTrace?.record({ source: "window", tool: "player_control", state: "start", args: { action, via: via ?? "button" } });
    hold = { source: shownSource, at: Date.now() };
    let handed = false;
    const act = async () => {
      // Pressed as a mixed playlist left the service, or while it is asked for the next song: the list goes on by itself.
      if (!musicApp && ["next", "previous", "seek", "jump", "resume"].includes(action) && base.passingPlayers?.()) { handed = true; return; }
      // The list is on a file in another window or terminal. Going back or ahead in the service's own songs would play over it.
      if (!musicApp && (action === "previous" || action === "jump") && base.ownFilePlays?.()) { handed = true; return; }
      if (action === "resume" && (musicApp || netease)) await base.quietOtherPlayers?.(musicApp ? "music_app" : "netease");
      // A seek is a click on the song's progress; the rest are the transport buttons and the menu.
      if (action === "seek") await service.seek({ positionMs: Math.max(0, Math.round(Number(positionMs) || 0)) });
      else if (action === "remove") service.remove({ ahead });
      else if (action === "jump" && netease) await service.jump({ ahead });
      else if (action === "jump") for (let skip = 0; skip < ahead; skip += 1) await service.next({});
      else if (action === "next" && !musicApp && await base.skipToNextRun?.()) handed = true;
      else if (action === "resume" && !musicApp && !netease) await service.resume({}, { onPlaybackStarted: base.spotifyPlaybackStarted });
      else await service[action]({});
    };
    const done = controlLine.then(act);
    controlLine = done.catch(() => {});
    try {
      await done;
      if (!musicApp && !handed) base.followPlayer?.(action, { positionMs: Math.max(0, Math.round(Number(positionMs) || 0)) });
    } catch (error) {
      if (noteLimit(error)) { send(limited()); schedulePlayer(); return; }
      send({ type: "player-error", action, message: errorText(error) });
    }
    // Spotify takes a moment to report a skip.
    await refreshPlayer({ chosen: !musicApp });
    setTimeout(() => void refreshPlayer({ chosen: !musicApp }), 900);
  }

  // Up next's picks: the window asks once for each song and queue it shows running low (key), and only while the
  // player is open; a newer ask replaces one still on its way. Each pick is queued by the conversation that found it.
  let proposing = null;
  const proposalOwners = new Map();
  const songOf = (track) => (track && typeof track.title === "string" && track.title.trim()
    ? { title: track.title.slice(0, 200), artists: (Array.isArray(track.artists) ? track.artists : []).filter((name) => typeof name === "string").slice(0, 6) } : null);
  const songsOf = (tracks, limit) => (Array.isArray(tracks) ? tracks : []).slice(0, limit).map(songOf).filter(Boolean);
  async function proposeUpNext(data) {
    const slot = current;
    const session = sessionOf(slot);
    if (data.session && data.session !== session) return;
    const key = String(data.key ?? "").slice(0, 2000);
    const where = ["moondog", "spotify", "netease"].includes(data.where) ? data.where : null;
    if (!key || !where || (proposing?.key === key && proposing.session === session)) return;
    proposing?.controller.abort();
    const controller = new AbortController();
    proposing = { key, session, controller };
    let songs = [];
    try {
      songs = await slot.runtime.proposeNextSongs?.({ playing: songOf(data.playing), next: songsOf(data.next, 10), offered: songsOf(data.offered, 20), where },
        { signal: controller.signal }) ?? [];
    } catch { songs = []; }
    if (controller.signal.aborted || closed || slot !== current || sessionOf(current) !== session) return;
    for (const song of songs) proposalOwners.set(song.ref, { application: slot.application, session });
    while (proposalOwners.size > 30) proposalOwners.delete(proposalOwners.keys().next().value);
    send({ type: "up-next-proposals", session, key, songs });
  }
  async function queueProposal(ref) {
    const owner = proposalOwners.get(ref);
    proposalOwners.delete(ref);
    if (!owner || owner.application !== current.application || owner.session !== sessionOf(current)) {
      return send({ type: "up-next-queued", ref, state: "gone" });
    }
    toolTrace?.record({ source: "window", tool: "up_next_queue", state: "start", args: {} });
    let queued = false;
    try {
      const receipt = await owner.application.queueUpNextProposal(ref);
      queued = receipt.state === "queued";
      send({ type: "up-next-queued", ref, state: receipt.state });
    } catch (error) {
      if (noteLimit(error)) { send(limited()); schedulePlayer(); return; }
      send({ type: "up-next-queued", ref, state: "failed", message: errorText(error) });
    }
    await refreshPlayer({ queue: queued });
    setTimeout(() => void refreshPlayer({ queue: queued }), 900);
  }

  // Devices keep their Spotify ids here; the window sees only a reference.
  let listedDevices = new Map();
  async function devices() {
    const service = base.spotifyConnection?.service;
    if (!service || base.spotifyReady?.() !== true) return send({ type: "devices", devices: [] });
    if (spotifyLimitedUntil > Date.now()) return send({ type: "devices", devices: [], error: "limited", resumeAt: spotifyLimitedUntil });
    let listed;
    try {
      listed = (await service.devices()).devices ?? [];
    } catch (error) {
      // Devices and the player share Spotify's quota, so a limit on one rests the other too.
      if (noteLimit(error)) { send(limited()); schedulePlayer(); return send({ type: "devices", devices: [], error: "limited", resumeAt: spotifyLimitedUntil }); }
      return send({ type: "devices", devices: [], error: errorText(error) });
    }
    listedDevices = new Map(listed.map((device, index) => [String(index), device]));
    send({ type: "devices", devices: listed.map((device, index) => ({ ref: String(index), name: device.name, type: device.type ?? "unknown",
      active: device.is_active === true, restricted: device.is_restricted === true })) });
  }
  async function transfer(ref) {
    const service = base.spotifyConnection?.service;
    const device = listedDevices.get(String(ref));
    if (!service || !device?.id) return;
    toolTrace?.record({ source: "window", tool: "device_transfer", state: "start", args: { ref } });
    try {
      await service.transfer({ deviceId: device.id }, { onPlaybackStarted: base.spotifyPlaybackStarted });
    } catch (error) {
      send({ type: "notice", code: "transfer_failed", message: errorText(error) });
      await devices();
      await refreshPlayer();
      return;
    }
    // Spotify reports the new device late. An immediate list still marks the old one, and would
    // replace the check the window already moved. Read the list with the delayed player refresh.
    await refreshPlayer();
    setTimeout(() => { void refreshPlayer(); void devices(); }, 1200);
  }

  // Conversations
  async function openSession(id) {
    if (id && sessionOf(current) === id) return sendSession(current);
    const existing = id ? slotFor(id) : null;
    // The terminal follows the conversation the window shows, even one still answering in its slot.
    existing?.application.claimActiveConversation?.();
    const slot = existing ?? await runtime.open(id, current);
    if (!slot) return send({ type: "notice", code: "too_many_running" });
    current = slot;
    if (remote?.session !== sessionOf(slot)) remote = null;
    runtime.restore(slot);
    sendSession(slot);
    sendSessions();
    sendStatus();
  }

  // A message the window gets back for its composer, because it can't wait or be sent here, or the room is closing.
  const giveBack = (session, { commandId, text, images, extras: { profileSeed, libraryRef } }) => send({ type: "notice", code: "message_busy", text, session,
    ...(images.length ? { key: commandId } : {}), ...(profileSeed ? { key: commandId, profileSeed } : {}), ...(libraryRef ? { key: commandId, libraryRef } : {}) });
  // A message about a Library location goes only while that location exists. origin is the draft it came from.
  function originGone(slot, { commandId, context }, { waited = false } = {}) {
    if (!context?.origin || slot.application.libraryLocationAvailable(context.origin.libraryLocation.ref)) return false;
    if (waited) slot.application.conversationPending(context.origin, { expectedDraft: "", expectedLibraryRef: null });
    send({ type: "library-draft-unavailable", key: commandId, session: sessionOf(slot), gone: true, pending: composerOf(slot) });
    return true;
  }
  // The message is already accepted here, so a draft that can't be cleared must not make it look refused.
  const takeDraft = (slot, { context }) => {
    if (!context?.origin) return;
    try { slot.application.conversationPending({ draft: "" }, { expectedDraft: context.origin.draft, expectedLibraryRef: context.origin.libraryLocation.ref }); }
    catch { /* The words stay as a draft too. */ }
  };
  function beforeStart(slot, input, { waited }) {
    if (originGone(slot, input, { waited })) return false;
    if (!waited) takeDraft(slot, input);
    return true;
  }

  // Images come as {data, mimeType, name}; the agent checks them and routes them to a model that sees.
  // `key` is the window's name for the message, its id if it has to wait.
  async function prompt(text, images = [], { slot = current, key = null, libraryRef = null, albumCandidates, previousAlbums, profileSeed = null, origin = null } = {}) {
    if (typeof text !== "string" || (!text.trim() && !images.length)) return;
    const session = sessionOf(slot);
    const location = typeof libraryRef === "string" && libraryRef.length <= 2048 && text.startsWith("@") ? { libraryRef } : {};
    const picks = location.libraryRef && Array.isArray(albumCandidates) && albumCandidates.length
      ? { albumCandidates: albumCandidates.slice(0, 20), previousAlbums: Array.isArray(previousAlbums) ? previousAlbums.slice(0, 60) : [] } : {};
    const input = { commandId: key ?? randomUUID(), text, images, extras: { ...location, ...picks, ...(profileSeed ? { profileSeed } : {}) },
      context: origin ? { origin } : null };
    let sent;
    try {
      // A message sent while one answers here, in the terminal, or while an earlier one waits to start, waits its turn.
      if (runtime.mustWait(slot) && originGone(slot, input)) return;
      sent = runtime.submit({ sessionId: session, ...input });
    } catch (error) {
      if (error?.code !== "queue_full" && error?.code !== "session_not_open") throw error;
      return giveBack(session, input);
    }
    if (sent.state === "queued") {
      if (runtime.blocked.has(session)) scheduleSessions();
      takeDraft(slot, input);
    }
    await sent.done;
  }
  // What the runtime reports, as the window's messages.
  const pointed = new Map();
  const turnKeys = ({ commandId, images, extras }, waited) => ({ ...(images.length ? { key: commandId } : {}),
    ...(extras.libraryRef ? { key: commandId, libraryRef: extras.libraryRef } : {}), ...(waited ? { queued: commandId } : {}) });
  // Once a tool has started, asking again could do the same thing twice.
  const ran = (error, live) => error?.toolsExecuted === true || live.activity.length > 0 ? { toolsExecuted: true } : {};
  const reports = {
    "inputs.changed": ({ session }) => sendQueued(session),
    "run.gated": () => { if (saving) send({ type: "notice", code: "waiting_for_import" }); },
    "input.returned": ({ session, input }) => giveBack(session, input),
    "run.started": ({ session, runId: id, input, slot, waited }) => {
      // Conversations have their own applications. A background answer keeps its picks with
      // that reply, without moving the wall in the conversation the listener is looking at.
      pointed.set(id, slot.application.onRecordsPointed?.((ids) => {
        if (closed || slot.live?.id !== id) return false;
        slot.live.records = ids;
        if (slot !== current) return false;
        send({ type: "library-point", session, id, ids });
        return true;
      }));
      send({ type: "turn", session, id, state: "start", text: input.text, ...turnKeys(input, waited) });
      sendSessions();
    },
    "run.activity": ({ session, runId: id, call, tool, args, state }) => {
      send({ type: "activity", session, id, call, tool, ...(args ? { args } : {}), state });
      if (state !== "running" && PLAYER_TOOLS.test(tool)) void refreshPlayer({ queue: true });
    },
    "run.text": ({ session, runId: id, append, replace }) => send({ type: "text", session, id, ...(replace === undefined ? { delta: append } : { replace }) }),
    "run.retry": ({ session, runId: id, attempt, maxRetries }) => send({ type: "retry", session, id, attempt, maxRetries }),
    // The model names a new conversation after its first reply. This process saved the name, so the
    // look for another process's changes would not notice it.
    "session.named": () => { if (!closed) sendSessions(); },
    "run.ended": ({ session, runId: id, slot, live, result, error }) => {
      const entry = latestEntry(slot);
      if (error) {
        send({ type: "turn", session, id, state: "error", message: errorText(error), code: typeof error?.code === "string" ? error.code : null,
          connection: error?.code === "model_connection_failed", ...ran(error, live), entry });
      } else {
        if (entry && live.records?.length && result.status !== "aborted") {
          recordsByEntry.set(entry, live.records);
          if (recordsByEntry.size > MAX_SLOTS * TRANSCRIPT_ENTRIES) recordsByEntry.delete(recordsByEntry.keys().next().value);
        }
        // Music started and the model then failed: the text names the music, and the reason goes beside it.
        const { refusal = null, connectionFailed = false } = result;
        send({ type: "turn", session, id, state: "end", status: result.status, text: result.text ?? "", entry, ...ran(null, live),
          ...(refusal ? { code: refusal.code, message: refusal.message } : {}), ...(connectionFailed ? { connection: true } : {}),
          receipts: (result.spotify_write_receipts ?? []).map((receipt) => ({ action: receipt.action, state: receipt.state,
            targets: receipt.targets ?? [], device: receipt.device?.name ?? null })) });
      }
      pointed.get(id)?.();
      pointed.delete(id);
      // The window already drew this reply from the turn's own messages.
      if (slot === current) { try { drawn = JSON.stringify([session, transcript(slot)]); } catch { /* The next look redraws. */ } }
    },
    "run.settled": ({ slot }) => {
      if (slot === current) sendStatus();
      sendSessions();
      void refreshPlayer();
    },
  };
  runtime.subscribe({}, ({ type, sessionId: session, ...event }) => reports[type]?.({ session, ...event }));

  // Models. The default, saved in settings.json, is what the terminal uses and every new conversation
  // starts with. A model chosen in the window's menu is that conversation's alone, kept by its id here
  // and in conversation-models.json, so the conversation keeps it across launches.
  const picks = new Map();
  const keep = (session, selection) => {
    if (selection) picks.set(session, selection); else if (!picks.delete(session)) return;
    void modelSettings?.setConversationModel?.(session, selection).catch(() => {});
  };
  const forgetWhere = (test) => { for (const [session, chosen] of [...picks]) if (test(chosen)) keep(session, null); };
  let defaults = null;
  const sameSelection = (left, right) => (left?.provider ?? null) === (right?.provider ?? null) && (left?.model ?? null) === (right?.model ?? null) &&
    (left?.effort ?? null) === (right?.effort ?? null);
  // Every agent again, after a sign-in, an import or a new default: each with its conversation's model.
  // One that answers is rebuilt when its reply ends.
  async function rebuildAll() {
    if (typeof rebuildRuntime !== "function") return;
    for (const slot of slots) {
      const wanted = picks.get(sessionOf(slot)) ?? null;
      await runtime.select(slot, wanted);
    }
    sendStatus();
  }
  // The shown conversation's own model. Choosing exactly the default gives it back to the default.
  async function pick(selection, slot = current) {
    const session = sessionOf(slot);
    const own = defaults && sameSelection(selection, defaults) ? null : selection;
    keep(session, own);
    await runtime.select(slot, own);
    sendStatus();
  }
  // A new default is saved first, so a reply that ends meanwhile, the terminal and a new conversation
  // all find it. Conversations without a model of their own follow it.
  async function setDefault(selection) {
    const switched = !defaults || !sameSelection({ provider: defaults.provider, model: defaults.model }, { provider: selection.provider, model: selection.model });
    await saveRuntimeSelection?.(selection);
    defaults = selection;
    // A new model, not a new thinking level, brings its roles: Moondog's own sees and searches.
    if (switched) await modelSettings?.followChat?.(selection).catch(() => {});
    await modelSettings?.setListed?.(selection.provider, selection.model, true).catch(() => {});
    forgetWhere((chosen) => sameSelection(chosen, selection));
    await rebuildAll();
    await sendList();
    await sendRoles();
  }
  async function sendList() {
    if (!modelSettings?.list) return;
    try {
      const list = await modelSettings.list();
      defaults = list.default ? { provider: list.default.provider, model: list.default.model, ...(list.default.effort ? { effort: list.default.effort } : {}) } : null;
      send({ type: "model-list", models: list.models, default: list.default });
    } catch (error) {
      send({ type: "model-list", models: [], default: null, error: errorText(error) });
    }
  }
  // A model the catalog lists; anything else is refused before it is saved or built.
  async function known(provider, model) {
    const listed = (await modelSettings?.models(provider))?.models ?? [];
    return listed.some((entry) => entry.id === model);
  }
  const effortOf = (data) => (data.effort && data.effort !== "default" ? { effort: String(data.effort) } : {});

  // Several conversations can go at once, from a selection in the sidebar. Each one that can go does;
  // the first refusal is the one the window shows.
  async function deleteSessions(ids) {
    let refusal = null;
    const deleted = [];
    let shown = false;
    for (const id of ids) {
      const holder = slotFor(id);
      if (holder?.turn) { refusal ??= { code: "delete_running" }; continue; }
      // The core refuses a delete while its own turn runs, so an idle slot does it: the one holding the
      // conversation, which then moves to a new one, or any other.
      const doer = (holder && !holder.waiting ? holder : null) ?? slots.find((slot) => !slot.turn && !slot.waiting) ?? null;
      try {
        if (doer) {
          const result = doer.application.deleteSavedSession(id);
          if (result?.started_new_session) { doer.runtime.reset?.(); void settle(doer).catch(() => {}); }
          // A slot in the background moved to a new conversation; the shown one stays the one both show.
          if (result?.started_new_session && doer !== current) current.application.claimActiveConversation?.();
        } else if (base.memoryStore) {
          // Every agent is answering and none holds this conversation, so the store deletes it directly.
          base.memoryStore.deleteConversation(id, { routeKey: base.memoryRouteKey });
        } else slots[0].application.deleteSavedSession(id);
        photoSessions.delete(id);
        deleted.push(id);
      } catch (error) {
        refusal ??= { code: /another Moondog/u.test(errorText(error)) ? "delete_open_elsewhere" : "delete_failed", message: errorText(error) };
      }
      if (holder === current) shown = true;
    }
    for (const id of ids) if (!slotFor(id)) { keep(id, null); runtime.forget(id); }
    if (refusal) send({ type: "notice", ...refusal });
    if (deleted.length) send({ type: "sessions-deleted", ids: deleted });
    if (shown) sendSession(current);
    sendSessions();
  }
  // One label for one conversation or a selection of them; a refusal for one leaves the others labelled.
  function labelSessions(ids, patch) {
    let failure = null;
    for (const id of ids) {
      try { base.labelSavedSession?.(id, patch); } catch (error) { failure ??= error; }
    }
    sendSessions();
    if (failure) throw failure;
  }

  // Model and sign-in
  let signIn = null;
  const prompts = new Map();
  async function sendModels() {
    if (!modelSettings) return send({ type: "models", providers: [] });
    // The running provider comes first, as in the terminal's /model. A credential folder with unsafe
    // permissions refuses the whole list; its fixed message says what to fix.
    try {
      send({ type: "models", providers: await modelSettings.providers({ current: current.runtime.publicStatus?.().provider ?? undefined }) });
    } catch (error) {
      send({ type: "models", providers: [], error: errorText(error) });
    }
  }
  // What each model is for. Web search lists its services with whether each is set up.
  async function sendRoles() {
    if (!modelSettings?.roles) return send({ type: "model-roles", roles: [] });
    try {
      const web = await base.webResearch?.services?.().catch(() => null) ?? null;
      send({ type: "model-roles", roles: await modelSettings.roles({ web }) });
    } catch (error) {
      send({ type: "model-roles", roles: [], error: errorText(error) });
    }
  }
  async function setRole(data) {
    const choice = data.choice === null || data.choice === "auto" || data.choice === undefined ? null
      : data.choice.service !== undefined ? { service: String(data.choice.service) }
        : { provider: String(data.choice.provider ?? ""), model: String(data.choice.model ?? "") };
    try {
      await modelSettings?.setRole?.(String(data.role ?? ""), choice);
    } catch (error) {
      send({ type: "notice", code: "model-role", message: errorText(error) });
    }
    // The web search service takes effect at once; every conversation shares one web research.
    if (data.role === "web_search") await base.webResearch?.refresh?.().catch(() => {});
    await sendRoles();
  }
  async function sendProviderModels(provider, force = false) {
    if (!modelSettings) return;
    const result = await modelSettings.models(provider, { force });
    send({ type: "provider-models", provider, models: result.models ?? result, refresh: result.refresh ?? null });
  }
  // One sign-in at a time; each clears only its own when it ends.
  async function startSignIn(provider, method) {
    if (!modelSettings) return;
    if (signIn) return send({ type: "sign-in", provider, state: "error", code: "sign_in_busy" });
    const controller = new AbortController();
    signIn = { provider, controller };
    const interaction = {
      signal: controller.signal,
      prompt: (request) => new Promise((resolve, reject) => {
        const id = randomUUID();
        prompts.set(id, { resolve, reject });
        request.signal?.addEventListener("abort", () => { prompts.delete(id); send({ type: "auth-prompt-closed", id }); reject(request.signal.reason); }, { once: true });
        send({ type: "auth-prompt", id, provider, kind: request.type, message: request.message, placeholder: request.placeholder ?? null,
          options: request.type === "select" ? request.options.map((option) => ({ id: option.id, label: option.label, description: option.description ?? null })) : null });
      }),
      notify: (event) => {
        if (event.type === "auth_url" && /^https:\/\//u.test(event.url)) send({ type: "auth-event", provider, kind: "auth_url", url: event.url, message: event.instructions ?? null });
        else if (event.type === "device_code") send({ type: "auth-event", provider, kind: "device_code", userCode: event.userCode, url: event.verificationUri });
        else if (event.type === "info" || event.type === "progress") send({ type: "auth-event", provider, kind: event.type, message: event.message });
      },
    };
    try {
      await modelSettings.signIn(provider, interaction, { method });
      send({ type: "sign-in", provider, state: "done" });
      // The saved selection now has a key to use; each agent is rebuilt from it, as /auth does.
      await rebuildAll();
      await sendList();
    } catch (error) {
      send({ type: "sign-in", provider, state: controller.signal.aborted ? "cancelled" : "error", message: errorText(error) });
    } finally {
      for (const pending of prompts.values()) pending.reject(new Error("closed"));
      prompts.clear();
      if (signIn?.controller === controller) signIn = null;
      await sendModels().catch(() => {});
    }
  }

  // Spotify sign-in prints its address on stderr, as in a terminal; the window opens it.
  async function connectSpotify(clientId) {
    if (typeof runSpotify !== "function") return;
    // Connecting replaces every conversation's Spotify reads, so it waits for running replies.
    if (busy()) return send({ type: "sign-in", provider: "spotify", state: "error", code: "connect_while_answering" });
    if (signIn) return send({ type: "sign-in", provider: "spotify", state: "error", code: "sign_in_busy" });
    const controller = new AbortController();
    signIn = { provider: "spotify", controller };
    const sink = { write: (text) => {
      // The sign-in opens the browser itself; the window shows the address in case it did not.
      const url = String(text).match(/https:\/\/accounts\.spotify\.com\/[^\s"'<>]+/u)?.[0];
      if (url) send({ type: "auth-event", provider: "spotify", kind: "auth_url", url, opened: true });
    } };
    try {
      if (clientId) await runSpotify(["configure", clientId], { signal: controller.signal, stderr: sink });
      await runSpotify(["login"], { signal: controller.signal, stderr: sink });
      send({ type: "sign-in", provider: "spotify", state: "done" });
    } catch (error) {
      send({ type: "sign-in", provider: "spotify", state: controller.signal.aborted ? "cancelled" : "error", message: errorText(error) });
    } finally {
      if (signIn?.controller === controller) signIn = null;
      await rebuildAll().catch(() => {});
      await refreshPlayer();
    }
  }

  // Import: one prepared import at a time, nothing saved until the listener adds it. While one is
  // saved, `saving` holds new replies back, because the profile under every agent is replaced.
  let importing = null;
  let importSequence = 0;
  let saving = null;
  let writingImport = null;
  const closeImport = async () => {
    const job = importing;
    importing = null;
    job?.controller.abort();
    try { await job?.prepared?.close?.(); } catch { /* Already closed. */ }
  };
  // The terminal's import view writes the preview's words; the window shows the same ones, in the listener's language.
  const previewOf = (prepared, kind) => {
    const preview = prepared.preview ?? {};
    const view = new HistoryImportView({ tui: { requestRender() {} }, getTheme: () => ({}), getRows: () => 40,
      getLocale: () => base.locale, getText: () => screenTranslator(base.locale) });
    view.setState({ page: "preview", preview, origin: kind === "spotify" ? "quick" : kind });
    const { title, notice, paragraphs } = view.pageContent();
    const empty = !preview.listeningEvents && !preview.tracks && !preview.profileEvidence && !preview.library ||
      preview.impact?.status === "legacy-unclassified";
    const showEmptyDetails = empty && (preview.source === "spotify-extended" || preview.excludedNonMusic > 0 || preview.skippedRecords > 0);
    return { title, notice, paragraphs, empty, ...(showEmptyDetails ? { showEmptyDetails } : {}) };
  };
  async function prepare(kind, value) {
    if (closed || saving || (importing?.working && kind !== "file")) return;
    closeImport();
    const job = { request: ++importSequence, working: true, controller: new AbortController(), prepared: null };
    importing = job;
    send({ type: "import", stage: "reading", kind, request: job.request });
    const onProgress = (event) => {
      if (importing === job && !job.prepared) send({ type: "import", stage: "progress", request: job.request,
        count: event?.count ?? null, total: event?.total ?? null, step: event?.stage ?? null });
    };
    try {
      const options = { onProgress, signal: job.controller.signal };
      const prepared = kind === "spotify" ? await prepareRecentImport(options)
        : await prepareImport(value, kind === "lastfm" ? { ...options, provider: "lastfm" } : options);
      if (importing !== job) { prepared?.close?.(); return; }
      job.prepared = prepared;
      job.working = false;
      send({ type: "import", stage: "preview", request: job.request, preview: previewOf(prepared, kind) });
    } catch (error) {
      if (importing !== job) return;
      closeImport();
      send({ type: "import", stage: "error", request: job.request, code: error?.code ?? null, message: errorText(error) });
    }
  }
  async function commitImport(request) {
    if (!importing?.prepared || importing.working || (request !== undefined && request !== importing.request)) return;
    if (busy()) return send({ type: "import", stage: "error", code: "import_while_answering" });
    importing.working = true;
    send({ type: "import", stage: "saving" });
    const saved = Promise.withResolvers();
    saving = saved.promise;
    const priorBuild = cancelTasteBuild();
    try {
      const prepared = importing.prepared;
      const preview = prepared.preview ?? {};
      writingImport = (async () => {
        const receipt = await prepared.commit();
        await closeImport();
        return receipt;
      })();
      const receipt = await writingImport;
      writingImport = null;
      if (closed) return;
      const tr = screenTranslator(base.locale);
      const summary = formatImportReceipt(preview, receipt, tr, base.locale);
      let report = null;
      try {
        await priorBuild;
        if (closed) return;
        await refreshImportedData?.(receipt);
        if (closed) return;
        await rebuildAll();
        if (closed) return;
        if (base.profileServicesReady?.()) report = formatLocalResult("taste", await base.runLocalCommand("taste", current.runtime.publicStatus?.()), tr);
      } catch (error) {
        if (closed) return;
        send({ type: "import", stage: "refresh-failed", message: errorText(error) });
      }
      if (closed) return;
      send({ type: "import", stage: "done", receipt: { plays: receipt.inserted_events ?? null, duplicates: receipt.duplicate_events ?? null,
        tracks: receipt.library_tracks ?? null, evidence: receipt.inserted_profile_evidence ?? null, already: receipt.already_imported === true } });
      send({ type: "local", source: "import", session: sessionOf(current), markdown: [summary, report].filter(Boolean).join("\n\n") });
    } catch (error) {
      if (closed) return;
      if (importing) importing.working = false;
      send({ type: "import", stage: "error", code: error?.code ?? null, message: errorText(error) });
    } finally {
      writingImport = null;
      saving = null;
      saved.resolve();
    }
  }

  async function setLanguage(code) {
    const locale = normalizeLocale(code);
    if (!locale) return;
    // A language chosen in the picker ends one the listener asked the agent to keep.
    for (const slot of slots) { slot.application.locale = locale; slot.application.conversationLocale = locale; slot.application.replyLanguagePin = null; }
    await saveLanguage?.(locale);
    sendStatus();
  }
  async function setMusicService(service) {
    if (!["spotify", "apple_music", "netease"].includes(service) || typeof savePlaybackService !== "function") return;
    // The picker and the agent publish the same saved change, without replacing a running agent.
    await savePlaybackService(service);
    playbackChanged();
    // The first run's answer may be the service already in use, which playbackChanged doesn't hear.
    if (firstRunState?.needed) void refreshFirstRun();
  }
  // The entry a turn just saved, so its message in the window can be edited without a redraw.
  function latestEntry(slot) {
    try { return slot.application.conversationEntries?.({ limit: 1 }).at(-1)?.entry_id ?? null; } catch { return null; }
  }
  // Edit, from the window: as /rewind in the terminal, the message and everything after it leave this
  // conversation, and the changed words go in its place as a new message. The window already shows them.
  async function edit(entryId, text, libraryRef) {
    const slot = current;
    if (!entryId || !text.trim()) return;
    // A closing room sends nothing more, so the message must not leave the conversation either.
    if (closed || slot.turn || slot.waiting || slot.application.replyElsewhere?.()) {
      send({ type: "notice", code: "rewind_busy" });
      return sendSession(slot);
    }
    // A rewind puts the old message back as the draft, but the window sends the changed words itself,
    // so the composer's own draft stays.
    const draft = composerOf(slot) ?? { draft: "" };
    try {
      if (typeof slot.runtime.rewindTo === "function") await slot.runtime.rewindTo(entryId);
      else { slot.application.rewindConversation(entryId); slot.runtime.restoreSession?.(); }
      slot.application.conversationPending?.(draft);
    } catch (error) {
      send({ type: "notice", code: "rewind_failed", message: errorText(error) });
      return sendSession(slot);
    }
    await prompt(text, [], { libraryRef });
  }
  // Branch, from a reply: a new conversation goes on from it with everything up to it, and the original
  // stays among the conversations. The terminal follows, as it does a conversation opened here.
  function branch(entryId) {
    const slot = current;
    if (!entryId) return;
    if (slot.turn || slot.waiting || slot.application.replyElsewhere?.()) return send({ type: "notice", code: "rewind_busy" });
    try {
      slot.application.branchConversation(entryId);
      slot.runtime.restoreSession?.();
    } catch (error) {
      return send({ type: "notice", code: "rewind_failed", message: errorText(error) });
    }
    sendSession(slot);
    sendSessions();
    sendStatus();
    send({ type: "branched", session: sessionOf(slot) });
  }
  function problemReport() {
    send({ type: "problem-report", text: problemReportText(base.problemReport(current.runtime.publicStatus?.() ?? null)) });
  }
  function memories() {
    const summary = base.memorySummary?.({ limit: 100 });
    send({ type: "memories", state: summary?.state ?? "unavailable", memories: (summary?.memories ?? []).map((memory) => ({
      id: memory.memory_id, text: memory.text, kind: memory.kind, updatedAt: memory.updated_at })) });
  }

  // The listener's taste, for the taste page: the profile the terminal's /taste shows, built from the same
  // view model, so the two say the same thing in the same words. The saved reading comes beside it. The window
  // asks again each time the page opens and after anything that can change it: a reply, an import, a choice.
  let tasteSequence = 0;
  let tasteShown = false;
  let buildState = { state: "idle" };
  let activeBuild = null;
  let playlistTasteImport = null;

  function cancelTasteBuild() {
    activeBuild?.controller.abort();
    return activeBuild?.settled;
  }

  async function buildTaste({ resumeBuildId } = {}) {
    if (closed || activeBuild) return;
    const controller = new AbortController();
    const done = Promise.withResolvers();
    activeBuild = { controller, settled: done.promise };
    const update = (state) => {
      buildState = state;
      if (!closed) send({ type: "taste-build-state", ...state });
    };
    update({ state: "running" });
    try {
      // A confirmed import replaces the store used for checkpoints.
      await Promise.all([saving, playlistTasteImport]);
      controller.signal.throwIfAborted();
      const result = base.profileBuildReady?.() === true ? await base.buildListenerProfile({
        signal: controller.signal,
        ...(resumeBuildId ? { resumeBuildId } : {}),
        onProgress({ phase, model_retry: retry }) {
          if (activeBuild?.controller !== controller || controller.signal.aborted || buildState.state !== "running") return;
          update({ state: "running", phase, ...(retry ? { retry: { attempt: retry.attempt, max: retry.maxRetries } } : {}) });
        },
      }) : { state: "no_evidence" };
      buildState = result.state === "no_evidence" ? { state: "error", reason: "no_evidence" } : { state: "idle" };
    } catch (error) {
      buildState = controller.signal.aborted ? { state: "cancelled", ...(!buildState.phase && !resumeBuildId ? { beforeStart: true } : {}) }
        : { state: "error", error: errorText(error),
        ...(error?.code === "profile_model_required" ? { reason: "model_required" }
          : error?.code === "profile_resume_model_changed" ? { reason: "resume_model_changed" } : {}) };
    } finally {
      // A newer Taste request can deliver the final state itself. A failed read still ends the job.
      let publish = true;
      try {
        if (!closed) publish = await taste();
      } finally {
        activeBuild = null;
        done.resolve();
        if (publish) update(buildState);
      }
    }
  }

  async function taste() {
    const sequence = ++tasteSequence;
    const show = (page) => {
      if (closed || sequence !== tasteSequence) return false;
      send({ type: "taste", ...page, build: buildState });
      tasteShown ||= page.state === "ready";
      return true;
    };
    const tr = screenTranslator(base.locale);
    const empty = [tr("Nothing to look at yet."), tr("Import your history or library and it will show up here.")];
    const importSourceHistory = await base.importSourceHistory?.();
    if (base.profileServicesReady?.() !== true) return show({ state: "empty", lines: empty, importSourceHistory });
    // A long history takes a while to read. Until a first full page, the saved reading is shown meanwhile.
    if (!tasteShown && await base.listeningReadSoon?.() === false) {
      show({ state: "reading", lines: [], reading: await savedReading(tr, { unchecked: true }), importSourceHistory });
    }
    await base.readListeningAhead?.();
    // The overview's saved-reading line names terminal commands, so the page draws the reading itself.
    const { listener_model: _saved, ...profile } = (await readTasteReviewProfile(base)) ?? {};
    const model = buildTasteProfileModel(profile, tr);
    return show({ state: model.subjects.length || model.summaryLines.length ? "ready" : "empty",
      overview: model.summaryLines, lines: empty, reading: await savedReading(tr), importSourceHistory,
      subjects: model.subjects.map(({ key, label, subtitle, kind, stance, correctionId, detailLines, evidence, target }) =>
        ({ key, label, subtitle, kind, stance: stance ?? null, chosen: Boolean(correctionId), correctionId, details: detailLines, evidence, target })),
      canChoose: base.tasteChoicesReady?.() === true,
      // The record: the listener's own plays a day at a time, and each year's song, as /taste picks it.
      history: await base.listeningDays?.() ?? null,
      recent: base.recentAttention?.()?.stored_plays ?? null,
      songs: (profile.listening_behavior?.time_capsule_tracks ?? []).filter((track) => Number.isSafeInteger(track?.capsule_year))
        .map((track) => ({ year: track.capsule_year, title: track.label ?? "", artist: track.artist_credit ?? "" })),
      // The request "Find more like this" starts in the composer, in the core's language as the terminal's.
      ask: tr("Find me 3 songs to go to from here, and tell me why each one.") });
  }
  // The reading a connected model wrote with /profile build: its summary and the findings /profile saved shows.
  async function savedReading(tr, input = { includeBuildStatus: true }) {
    if (base.profileBuildReady?.() !== true) return null;
    const value = await base.getListenerProfile?.(input);
    const resumeBuildId = value?.resumable_build?.build_id;
    const failure = value?.resumable_build?.failure ?? value?.last_build_failure;
    const lastFailure = failure?.at ? { failedOn: listenerDay(failure.at), failureReason: failure.message } : {};
    if (!value || value.state === "missing") return { state: "missing", ...lastFailure };
    const findings = [...new Map([...(value.highlights ?? []), ...(value.listener_assertions ?? [])]
      .map((claim) => [claim.claim_id, claim])).values()].sort((a, b) => a.finding_number - b.finding_number);
    return { state: value.state === "stale" && value.newer_listening_only ? "current_through" : value.state,
      version: value.sequence ?? null, builtAt: listenerDay(value.built_at), summary: value.summary ?? "",
      listeningThrough: listenerDay(value.coverage?.coverage?.latest_played_at), ...lastFailure,
      choiceChanges: formatReadingChoiceChanges(value, tr),
      ...(resumeBuildId ? { resumeBuildId } : {}),
      findings: findings.map((claim) => ({ number: claim.finding_number, statement: claim.statement, kind: claim.kind, scope: claim.scope ?? "" })) };
  }
  // A Like, an Avoid or its undoing, saved as /profile correct saves it, so the agent, the Avoid check and the
  // terminal see it at once. The page then gets the profile again with the choice in it.
  async function tasteChoice(data) {
    const stance = ["like", "avoid", "retract"].includes(data.stance) ? data.stance : null;
    const target = data.target ?? {};
    if (!stance || !["artist", "track"].includes(target.entityType)) return;
    if (stance === "retract" && data.correctionId) base.retractTasteReviewChoice(data.correctionId);
    else base.recordTasteChoice({ entityType: target.entityType, label: String(target.label ?? ""),
      ...(target.entityType === "track" ? { artistCredit: String(target.artistCredit ?? "") } : {}), stance });
    send({ type: "taste-saved", key: data.key ?? null, stance });
    await taste();
  }
  // Why an artist or track is in the profile, and what that evidence can't say, as the terminal's "Why it's here".
  async function tasteWhy(data) {
    const evidenceId = String(data.evidenceId ?? "");
    const explanation = await base.explainProfileEvidence({ evidenceId });
    send({ type: "taste-why", key: data.key ?? null, evidenceId, basis: explanation?.basis_summary ?? "",
      limit: explanation?.interpretation_limit ?? "", confidence: Number.isFinite(explanation?.confidence) ? explanation.confidence : null });
  }
  // The whole report, in the conversation, as after an import.
  async function tasteReport() {
    if (base.profileServicesReady?.() !== true) return;
    const tr = screenTranslator(base.locale);
    const report = formatLocalResult("taste", await base.runLocalCommand("taste", current.runtime.publicStatus?.()), tr);
    send({ type: "local", session: sessionOf(current), markdown: report });
  }

  // The listener's library: its tree for the sidebar, and the one playlist the room shows. The terminal's
  // writes reach it through the data version, the agent's and this window's through the store's own listener.
  const library = base.libraryStore ?? null;
  let libraryShown = null;
  let collectionShown = null;
  let playlistOpen = null;
  let playlistShown = null;
  let playlistRead = 0;
  let albumView = null;
  let albumLookup = null;
  let libraryTimer = null;
  let libraryPlay = null;
  // Tells one state of a playlist from another. A very long one is gone through in parts, so nothing waits for it.
  async function markOf(playlist) {
    const { entries = [], ...rest } = playlist ?? {};
    const hash = createHash("sha256").update(JSON.stringify(playlist && rest));
    for (let at = 0; at < entries.length; at += 2_000) {
      if (at) await nextTurn();
      hash.update(JSON.stringify(entries.slice(at, at + 2_000)));
    }
    return hash.digest("hex");
  }
  async function sendPlaylist(force = false) {
    const id = playlistOpen;
    if (!library || !id) return;
    const read = ++playlistRead;
    const playlist = await base.libraryPlaylist(id);
    const mark = await markOf(playlist);
    // Another playlist opened, or this one was read again meanwhile; that read answers for it.
    if (closed || id !== playlistOpen || read !== playlistRead) return;
    if (!force && mark === playlistShown) return;
    playlistShown = mark;
    albumLookup?.abort();
    albumView = null;
    send({ type: "library-playlist", id, playlist });
    if (playlist?.collection !== "album" || !base.libraryAlbumDetail) return;
    const lookup = new AbortController();
    albumLookup = lookup;
    void base.libraryAlbumDetail(playlist, { signal: lookup.signal }).then(detail => {
      if (!detail || closed || lookup.signal.aborted || id !== playlistOpen) return;
      albumView = detail;
      send({ type: "library-playlist", id, playlist: detail });
    }).catch(() => {}); // Offline or unavailable: keep the library's own tracks.
  }
  async function sendLibrary(force = false) {
    if (!library || closed) return;
    const view = { ...base.libraryView(), savedRecordings: [...(library.savedKeys?.() ?? [])] };
    const text = JSON.stringify(view);
    if (force || text !== libraryShown) {
      libraryShown = text;
      send({ type: "library", ...view });
    }
    // A large library takes a moment to read through, and the open playlist needn't wait for that.
    try { await sendPlaylist(force); } finally { await sendCollection(force); }
  }
  // The face's albums, artists and made tracks, read across every playlist; a found cover changes them too.
  async function sendCollection(force) {
    const collection = await base.libraryCollection?.() ?? null;
    if (closed) return;
    // An unchanged library gives the same collection, and a change to a name or an order leaves its text alone.
    const same = collection === collectionShown || Boolean(collectionShown) && JSON.stringify(collection) === JSON.stringify(collectionShown);
    if (collection && (force || !same)) send({ type: "library-collection", ...collection });
    collectionShown = collection;
  }
  const librarySoon = () => {
    clearTimeout(libraryTimer);
    libraryTimer = setTimeout(() => { void sendLibrary().catch(() => {}); }, 40);
  };
  let handedTimer = null;
  const unsubscribeSongsAfter = base.onSongsAfter?.(() => {
    if (closed) return;
    void refreshPlayer({ queue: true });
    // Spotify takes a moment to report the song it was just handed.
    clearTimeout(handedTimer);
    handedTimer = setTimeout(() => void refreshPlayer({ queue: true }), 900);
  }) ?? null;
  const unsubscribeLost = base.neteasePlayer?.onSongLost?.((song) => {
    if (!closed) send({ type: "song-lost", title: song.title });
  }) ?? null;
  const unsubscribeLibrary = library?.subscribe?.(librarySoon) ?? null;
  let librarySeen = null;
  function lookForLibrary() {
    try {
      const version = library?.dataVersion?.();
      if (version === undefined || version === librarySeen) return;
      const first = librarySeen === null;
      librarySeen = version;
      if (!first) librarySoon();
    } catch { /* A busy or closing store; the next look tries again. */ }
  }
  // The listener's folders of music and how far reading them has come. A scan reports often, so the window hears a few times a second.
  const localMusic = base.localMusic ?? null;
  let foldersTimer = null;
  // A drive that comes or goes changes which songs of the open playlist are here, not the library itself.
  let foldersHere = null;
  const sendMusicFolders = () => {
    if (!localMusic || closed) return;
    const status = localMusic.status();
    send({ type: "music-folders", ...status });
    const here = status.folders.filter((folder) => folder.available).map((folder) => folder.id).join();
    if (foldersHere !== null && here !== foldersHere) void sendPlaylist().catch(() => {});
    foldersHere = here;
  };
  const unsubscribeFolders = localMusic?.subscribe(() => {
    foldersTimer ??= setTimeout(() => { foldersTimer = null; sendMusicFolders(); }, 250);
  }) ?? null;
  // Finding those songs by their sound: off, downloading its model, or how many songs it has listened to.
  const soundAnalysis = base.soundAnalysis ?? null;
  const sendSound = () => { if (soundAnalysis && !closed) send({ type: "sound-analysis", sound: soundAnalysis.status() }); };
  const unsubscribeSound = soundAnalysis?.subscribe(sendSound) ?? null;
  const libraryNotice = (error, action) => send({ type: "notice",
    code: action === "library-refresh" && error?.code === "playlist_preview_gone" ? "playlist_refresh_stale" : error?.code ?? "library_failed",
    message: errorText(error) });
  const libraryHandlers = {
    "library-open": async (data) => {
      albumLookup?.abort();
      albumView = null;
      playlistOpen = data.id ? String(data.id) : null;
      playlistShown = null;
      void base.refreshLibraryCovers?.().catch(() => {});
      if (playlistOpen) await sendPlaylist(true);
    },
    // The library face's search: songs and made tracks across every playlist, read as a collection of its own.
    "library-search": async (data) => {
      const query = String(data.query ?? "").replace(/\s+/gu, " ").trim().slice(0, 200);
      const found = query ? await base.libraryPlaylist(`search:${query}`) : null;
      send({ type: "library-found", query, entries: found?.entries ?? [] });
    },
    "library-folder-save": (data) => library.saveFolder({ ...(data.id ? { id: String(data.id) } : {}), ...(typeof data.name === "string" ? { name: data.name } : {}),
      ...(data.parentId !== undefined ? { parentId: data.parentId } : {}), ...(data.beforeId !== undefined ? { beforeId: data.beforeId } : {}) }),
    "library-folder-delete": (data) => library.deleteFolder(String(data.id ?? "")),
    "library-playlist-save": (data) => {
      const saved = library.savePlaylist({ ...(data.id ? { id: String(data.id) } : {}), ...(typeof data.name === "string" ? { name: data.name } : {}),
        ...(data.folderId !== undefined ? { folderId: data.folderId } : {}), ...(data.beforeId !== undefined ? { beforeId: data.beforeId } : {}) });
      // A playlist made here opens, so its name can be given and songs dropped on it.
      if (!data.id) send({ type: "library-made", id: saved.id });
    },
    // The open playlist's next read finds it gone and closes it in the window.
    "library-playlist-delete": async (data) => {
      const id = String(data.id ?? "");
      // The collection of local music is read from its folders, so it goes when they do.
      if (id === localMusic?.libraryId && localMusic.folders().length) await localMusic.removeAll();
      else library.deletePlaylist(id);
    },
    "music-folders": () => sendMusicFolders(),
    "music-folder-add": async (data) => {
      if (!localMusic) throw Object.assign(new Error("Local music isn't available."), { code: "library_not_ready" });
      // The listener may have left Settings, where a folder slow to open is shown as waiting.
      let told = false;
      const stop = localMusic.subscribe(({ waiting }) => {
        if (waiting && !told) { told = true; send({ type: "music-folder-waiting", name: path.basename(waiting) }); }
      });
      const { folder } = await localMusic.addFolder(String(data.path ?? "")).finally(stop);
      send({ type: "music-folder-added", name: path.basename(folder.path) });
    },
    "music-folder-remove": async (data) => { await localMusic?.removeFolder(String(data.id ?? "")); },
    // A refusal is told in the row that asked; a download that fails later says so in its status.
    "sound-on": async () => {
      try { await soundAnalysis?.turnOn(); } catch (error) { send({ type: "notice", code: "sound-analysis", error: String(error?.code ?? ""), message: errorText(error) }); }
    },
    "sound-cancel": async () => { await soundAnalysis?.cancel(); },
    "sound-off": async () => {
      try { await soundAnalysis?.turnOff(); } catch (error) { send({ type: "notice", code: "sound-analysis", error: String(error?.code ?? ""), message: errorText(error) }); }
    },
    "music-loudness": (data) => localMusic?.setEvenLoudness(data.even === true),
    "playlist-file-import": async (data) => {
      const imported = await base.importPlaylistFile({ file: String(data.path ?? ""), ...(data.folderId ? { folderId: String(data.folderId) } : {}) });
      if (!closed) send({ type: "library-imported", ...imported });
    },
    "library-entries-remove": (data) => library.removeEntries(String(data.playlistId ?? ""), idsOf(data)),
    "library-entries-move": (data) => library.moveEntries(String(data.playlistId ?? ""), idsOf(data), data.beforeId ? String(data.beforeId) : null),
    // Entries dragged from one playlist onto another are copied there, as songs are in a music app.
    "library-entries-copy": async (data) => {
      const from = String(data.fromPlaylistId ?? "");
      const source = albumView?.id === from ? albumView : library.playlist(from) ?? await base.libraryPlaylist(from);
      const wanted = new Set(idsOf(data));
      const entries = (source?.entries ?? []).filter((entry) => wanted.has(entry.id)).map((entry) => (entry.kind === "made"
        ? { kind: "made", id: entry.made_id, title: entry.title } : { ...entry, refs: entry.refs }));
      if (!entries.length) return;
      const name = typeof data.playlistName === "string" ? data.playlistName.trim() : "";
      if (name) {
        send({ type: "library-made", id: library.savePlaylist({ name, entries }).id, unnamed: true });
        return;
      }
      const playlistId = String(data.playlistId ?? "");
      if (mirrorsSource(playlistId)) return;
      const { added, already } = library.addEntries(playlistId, entries, { addedBy: "listener", repeats: data.again === true });
      send({ type: "library-copied", added, already, request: { fromPlaylistId: from, ids: [...wanted], playlistId } });
    },
    // The listener's own save: the song or made track playing now, into Saved or a playlist.
    "library-save": async (data) => {
      try {
        const entry = keepRecordings.get(data.selection) ?? base.musicPreviewPlayer?.recordingForKeep?.(data.selection);
        const wholeQueue = data.from === "queue" && data.selection == null;
        if (!entry && !wholeQueue) return libraryNotice({ code: "library_recording_gone" });
        const saved = await base.saveToLibrary({ from: wholeQueue ? "queue" : "now_playing",
          ...(entry?.kind === "made" ? { madeTrackId: entry.id } : {}),
          ...(data.playlistId ? { playlistId: String(data.playlistId) } : {}),
          ...(typeof data.playlistName === "string" && data.playlistName.trim() ? { playlistName: data.playlistName } : {})
        }, { by: "listener", repeats: data.again === true, ...(entry?.kind === "song" ? { observedSong: entry } : {}) });
        send({ type: "library-saved", playlist: saved.playlist, added: saved.added, already: saved.already,
          ...(entry ? { selection: data.selection } : {}) });
      } catch (error) { libraryNotice(error); }
    },
    // A pasted playlist link: read first, so the window can ask before anything is kept.
    "library-import-preview": async (data) => {
      const preview = await base.previewPlaylistLink({ link: String(data.link ?? "") });
      send({ type: "library-import-preview", ...preview, folderId: data.folderId ?? null });
    },
    "library-import": async (data) => {
      const importLink = () => base.importPlaylistLink({ token: String(data.token ?? ""), taste: data.taste === true,
        ...(data.folderId ? { folderId: String(data.folderId) } : {}) });
      // A playlist added to Taste also replaces the checkpoint store.
      const work = data.taste === true ? Promise.all([playlistTasteImport, cancelTasteBuild()]).then(importLink) : importLink();
      if (data.taste === true) playlistTasteImport = work.then(() => {}, () => {});
      const imported = await work;
      if (closed) return;
      send({ type: "library-imported", ...imported });
    },
    "library-refresh-preview": async (data) => {
      send({ type: "library-refresh-reading" });
      const preview = await base.previewPlaylistRefresh({ playlistId: String(data.playlistId ?? "") });
      send({ type: "library-refresh-preview", ...preview });
    },
    "library-refresh": async (data) => {
      const refreshed = await base.refreshPlaylistLink({ token: String(data.token ?? "") });
      await sendLibrary();
      send({ type: "library-refreshed", ...refreshed });
    },
    // The playlist stays in the library; Spotify gets a copy, or the copy an earlier export made is brought up to date.
    "library-export": async (data) => {
      try {
        const sent = await base.exportLibraryPlaylist({ playlistId: String(data.playlistId ?? ""), service: "spotify", replace: data.replace === true });
        send({ type: "library-exported", ...sent, playlist: { ...sent.playlist, ...(sent.playlist?.id === "saved" ? { saved: true } : {}) } });
      } catch (error) { libraryNotice(error); }
    },
    "library-queue": async (data) => {
      const result = await base.queueLibraryEntry({ playlistId: String(data.playlistId ?? ""), entryId: String(data.entryId ?? ""), where: data.where });
      send({ type: "library-queued", ...result });
      if (result.state === "queued") await refreshPlayer({ queue: true });
    },
    "library-play": async (data) => {
      if (closed) return;
      libraryPlay?.abort();
      const request = new AbortController();
      libraryPlay = request;
      try {
        const mode = data.withAppleMusic === true ? { withAppleMusic: true } : {};
        const detail = data.catalogId && albumView?.id === data.playlistId && albumView.catalogId === data.catalogId ? albumView : null;
        if (data.catalogId && !detail) return libraryNotice({ code: "library_recording_gone" });
        const played = await base.playLibrary({ playlistId: String(data.playlistId ?? ""), ...(data.entryId ? { entryId: String(data.entryId) } : {}),
          shuffle: data.shuffle === true, ...mode }, { signal: request.signal, albumView: detail });
        if (request.signal.aborted) return;
        send({ type: "library-played", ...played, ...mode });
        await refreshPlayer({ queue: true });
      } catch (error) {
        if (!request.signal.aborted) libraryNotice(error);
      } finally {
        if (libraryPlay === request) libraryPlay = null;
      }
    },
  };

  // A refused library edit says why in the store's own words, so the window can name it.
  for (const [type, handle] of Object.entries(libraryHandlers)) {
    libraryHandlers[type] = async (data) => {
      if (!library) return libraryNotice({ code: "library_not_ready" });
      try { await handle(data); } catch (error) { libraryNotice(error, type); }
    };
  }

  const idsOf = (data) => (Array.isArray(data.ids) ? data.ids : [data.id ?? ""]).map(String);
  const handlers = {
    ...libraryHandlers,
    "library-play-cancel": () => libraryPlay?.abort(),
    "local-playback-stop": () => {
      libraryPlay?.abort();
      base.cancelPendingMusicPreviews?.();
      // A replacement queue may already be on its way to the window that stopped the previous song.
      base.musicPreviewPlayer?.stop?.();
    },
    prompt: async (data) => {
      const text = String(data.text ?? "");
      if (data.session && data.session !== sessionOf(current)) {
        const gone = base.memoryStore?.sessionExists?.(data.session) === false;
        // The words go back as the draft of the conversation they were written in, where the sidebar finds them.
        if (data.recovery && text && !gone && base.memoryStore?.conversationPending) {
          const draft = typeof data.recovery.draft === "string" ? data.recovery.draft : text;
          const location = libraryDraftLocation(data.recovery.libraryLocation);
          if (draft.length <= 8_000) {
            base.memoryStore.conversationPending(data.session, { draft, ...(location && hasLibraryDraftHeader(draft, location) ? { libraryLocation: location } : {}) });
            sendSessions();
          }
        }
        send({ type: "notice", code: "message_session_changed", session: data.session, key: data.key, text, ...(gone ? { gone: true } : {}) });
        return;
      }
      const pending = (data.tasteDraft === true || data.libraryDraft === true) && data.session ? composerOf(current) : null;
      const profileSeed = pending?.draft.trim() === text ? profileSeedForDraft(text, pending.profileSeed) : null;
      if (data.libraryDraft && (!pending?.libraryLocation || pending.libraryLocation.ref !== data.libraryRef || pending.draft.trim() !== text)) {
        send({ type: "library-draft-unavailable", key: data.key, session: sessionOf(current), pending });
        return;
      }
      return prompt(text, Array.isArray(data.images) ? data.images.slice(0, 8) : [], {
        key: typeof data.key === "string" && data.key ? data.key.slice(0, 64) : null, libraryRef: data.libraryRef, albumCandidates: data.albumCandidates, previousAlbums: data.previousAlbums, profileSeed, origin: data.libraryDraft ? pending : null,
      });
    },
    draft: saveDraft,
    "photo-draft": (data) => {
      if (data.kept === false) photoSessions.delete(data.session);
      else if (data.kept === true && typeof data.session === "string" && (data.session === sessionOf(current) || base.memoryStore?.sessionExists?.(data.session))) {
        photoSessions.add(data.session);
      }
    },
    // A waiting message leaves the queue: dropped, or taken back into the composer. One that started
    // meanwhile stays sent, and the window draws the queue as it is.
    unqueue: (data) => {
      const session = sessionOf(current);
      if (data.session && data.session !== session) return;
      const waiting = runtime.waitingOf(session).find((item) => item.commandId === String(data.id ?? ""));
      const taken = waiting && runtime.withdraw(waiting);
      if (!taken) sendQueued(session);
      if (taken && data.back === true) send({ type: "unqueued", session, id: taken.commandId, text: taken.text,
        ...(taken.missingImages.length ? { imagesLost: true } : {}),
        ...(taken.extras.profileSeed ? { profileSeed: taken.extras.profileSeed } : {}), ...(taken.extras.libraryRef ? { libraryRef: taken.extras.libraryRef } : {}) });
    },
    // The window may have moved on to another conversation since the listener pressed Stop.
    cancel: ({ session = sessionOf(current) }) => {
      const turn = slots.find((slot) => sessionOf(slot) === session)?.turn;
      if (turn) runtime.cancel({ runId: turn.id }); else if (remote?.session === session) replies?.cancel(remote.live.id);
    },
    new: () => openSession(null),
    open: (data) => openSession(String(data.id ?? "")),
    edit: (data) => edit(String(data.entry ?? ""), String(data.text ?? ""), data.libraryRef),
    branch: (data) => branch(String(data.entry ?? "")),
    control: (data) => control(String(data.action ?? ""), data.via, data.positionMs, data.ahead),
    "up-next-proposals": (data) => proposeUpNext(data),
    "up-next-queue": (data) => queueProposal(String(data.ref ?? "")),
    // Off air: the stream stops and nothing resumes; the song it paused shows again, paused, from a fresh read.
    "on-air-stop": async () => {
      const stopped = (current.application.stopStream ? current.application : base).stopStream?.();
      // A stream that ended already had the players read again, from its change.
      if (stopped?.state !== "stopped") await refreshPlayer();
    },
    storefront: (data) => { setAppleMusicStorefront(data.code); },
    visible: (data) => {
      visible = data.visible !== false;
      if (visible) { void refreshPlayer(); lookForChanges(); }
      schedulePlayer();
      scheduleSessions();
    },
    // Conversations: rename, pin, file, delete, and folders. A selection sends its ids together.
    label: (data) => labelSessions(idsOf(data), data.patch ?? {}),
    delete: (data) => deleteSessions(idsOf(data)),
    "folder-save": (data) => { const folder = base.saveConversationFolder?.({ folderId: data.id ?? undefined, name: String(data.name ?? "").trim() });
      if (folder && data.moveSessions?.length) labelSessions(data.moveSessions.map(String), { folderId: folder.folder_id ?? folder.id });
      else sendSessions(); },
    "folder-delete": (data) => { base.deleteConversationFolder?.(String(data.id)); sendSessions(); },
    // Settings
    settings: () => { sendStatus(); memories(); },
    models: () => sendModels(),
    "provider-models": (data) => sendProviderModels(String(data.provider ?? ""), data.force === true),
    // The menu's choices are this conversation's: a model keeps the thinking level the conversation had.
    model: async (data) => {
      const provider = String(data.provider ?? "");
      const model = String(data.model ?? "");
      if (!(await known(provider, model))) return send({ type: "notice", code: "model_unknown" });
      const effort = (picks.get(sessionOf(current)) ?? defaults)?.effort;
      const chosen = { provider, model, ...(effort ? { effort } : {}) };
      // The first model ever picked is the default too, or every new conversation would ask again.
      if (!defaults && (await modelSettings?.current?.().catch(() => undefined)) === null) {
        await setDefault(chosen);
        // This conversation may still hold a model picked for it alone.
        if (!picks.has(sessionOf(current))) return;
      }
      await pick(chosen);
    },
    effort: async (data) => {
      const model = picks.get(sessionOf(current)) ?? defaults ?? current.runtime.publicStatus?.() ?? {};
      if (!model.provider || !model.model) return;
      await pick({ provider: model.provider, model: model.model, ...effortOf(data) });
    },
    // Settings' choices: the default, the thinking level it asks for, and which models the menu offers.
    "model-list": () => sendList(),
    // What each model is for: vision and web search, with audio's place kept for later.
    "model-roles": () => sendRoles(),
    "model-role": (data) => setRole(data),
    "default-model": async (data) => {
      const provider = String(data.provider ?? "");
      const model = String(data.model ?? "");
      if (!(await known(provider, model))) return send({ type: "notice", code: "model_unknown" });
      await setDefault({ provider, model, ...(defaults?.effort ? { effort: defaults.effort } : {}) });
    },
    "default-effort": async (data) => {
      const model = defaults ?? await modelSettings?.current?.();
      if (!model?.provider || !model.model) return;
      await setDefault({ provider: model.provider, model: model.model, ...effortOf(data) });
    },
    "list-model": async (data) => {
      await modelSettings?.setListed?.(String(data.provider ?? ""), String(data.model ?? ""), data.listed === true);
      const before = defaults;
      await sendList();
      // The first model added became the default, so conversations without one get it.
      if (!before && defaults) await rebuildAll();
    },
    "order-models": async (data) => {
      await modelSettings?.setOrder?.(Array.isArray(data.models) ? data.models.slice(0, 40) : []);
      await sendList();
    },
    "endpoint-save": async (data) => {
      let endpoint;
      try {
        endpoint = await modelSettings?.saveEndpoint?.(data.endpoint ?? {});
        send({ type: "endpoint", state: "saved", id: endpoint?.id ?? null });
      } catch (error) {
        return send({ type: "endpoint", state: "error", code: error?.code ?? null, message: errorText(error) });
      }
      // With no default yet, the endpoint's first model became it.
      if (endpoint?.defaultModel) defaults = { provider: endpoint.id, model: endpoint.defaultModel };
      // An edited endpoint may have a new address or key, so its conversations get new agents.
      await rebuildAll();
      if (endpoint?.defaultModel) await refreshFirstRun();
      await sendModels();
      await sendList();
    },
    // An invite code for Moondog's own model. The core checks it with the gateway before it saves it.
    "invite-save": async (data) => {
      let saved;
      try {
        saved = await modelSettings?.saveInvite?.(String(data.code ?? ""));
        send({ type: "invite", state: "saved" });
      } catch (error) {
        return send({ type: "invite", state: "error", code: error?.code ?? null, message: errorText(error) });
      }
      // With no model that could answer, Moondog's own became the default.
      if (saved?.becameDefault) defaults = { provider: "moondog", model: "moondog" };
      await rebuildAll();
      await refreshFirstRun();
      await sendModels();
      await sendList();
    },
    "invite-remove": async () => {
      await modelSettings?.removeInvite?.();
      forgetWhere((chosen) => chosen.provider === "moondog");
      await rebuildAll();
      await sendModels();
      await sendList();
    },
    "endpoint-remove": async (data) => {
      const id = String(data.id ?? "");
      await modelSettings?.removeEndpoint?.(id);
      forgetWhere((chosen) => chosen.provider === id);
      await rebuildAll();
      await sendModels();
      await sendList();
    },
    "sign-in": (data) => (data.provider === "spotify" ? connectSpotify(data.clientId ? String(data.clientId) : null) : startSignIn(String(data.provider ?? ""), data.method === "oauth" ? "oauth" : "api_key")),
    "sign-in-cancel": () => signIn?.controller.abort(),
    "auth-answer": (data) => { const pending = prompts.get(String(data.id)); prompts.delete(String(data.id)); pending?.resolve(String(data.value ?? "")); },
    "sign-out": async (data) => {
      if (data.provider === "spotify") await runSpotify?.(["logout"], { stderr: { write() {} } });
      else {
        await modelSettings?.signOut?.(String(data.provider ?? ""));
        // A conversation on a model that can no longer answer goes back to the default.
        forgetWhere((chosen) => chosen.provider === data.provider);
      }
      await rebuildAll();
      await sendModels();
      await sendList();
      await refreshPlayer();
    },
    // The listener skipped the rest of the first run, or finished its last step.
    "first-run-done": async (data) => { await firstRun?.finish({ skipped: data.skipped === true }); await refreshFirstRun(); },
    language: (data) => setLanguage(String(data.locale ?? "")),
    "music-service": (data) => setMusicService(String(data.service ?? "")),
    // The listener turns music making on or off, or points it at another Stable Audio 3 folder.
    generation: async (data) => {
      // A folder saved alone leaves on or off as saved, so a change made in the terminal meanwhile stands.
      await generation.save({ ...(typeof data.enabled === "boolean" ? { enabled: data.enabled } : {}), ...(typeof data.path === "string" ? { path: data.path } : {}) });
      sendStatus();
      send({ type: "generation-checked" });
    },
    // After ./install.sh runs in Terminal, the window asks again instead of waiting for the next launch.
    "generation-check": async () => {
      await generation?.check?.();
      sendStatus();
      send({ type: "generation-checked" });
    },
    // Stable Audio 3 downloaded on the listener's click: the first time with the licenses agreed to in
    // the window. The job runs on after this answers; its progress arrives as generation-setup.
    "generation-install": async (data) => {
      const model = String(data.model ?? "");
      startedHere = model;
      const job = Promise.resolve().then(() => setup.install(model, { accepted: data.accepted === true }));
      // A refusal comes at once and reads as a notice; a job that fails later says so in its status.
      job.catch((error) => {
        if (startedHere === model) startedHere = null;
        if (closed || setupShown?.job?.error || /cancel|abort/iu.test(String(error?.code ?? error?.name ?? ""))) return;
        send({ type: "notice", code: "generation-install", error: String(error?.code ?? ""), message: errorText(error) });
      });
      await readSetup();
    },
    // Downloaded files stay, so a later Download goes on where this one stopped.
    "generation-cancel": async () => {
      startedHere = null;
      await setup.cancel();
      await readSetup();
    },
    "generation-remove": async (data) => {
      await setup.remove(String(data.model ?? ""));
      await readSetup();
      await generation.check();
      sendStatus();
    },
    // An installed model put in use, which also moves music making to the install Moondog manages.
    "generation-model": async (data) => {
      const model = String(data.model ?? "");
      // A model removed meanwhile, here or in the terminal, is never put in use; on or off stays as saved.
      if ((await setup?.status?.())?.models?.[model]?.state === "ready") await generation.save({ source: "managed", model });
      await readSetup();
      sendStatus();
    },
    // After ncm-cli is set up in Terminal, the window asks again instead of waiting for the next launch.
    "netease-check": async () => {
      await base.neteasePlayer?.check?.();
      sendStatus();
      send({ type: "netease-checked" });
    },
    devices: () => devices(),
    transfer: (data) => transfer(data.ref),
    memories: () => memories(),
    "problem-report": () => problemReport(),
    remember: (data) => { const text = String(data.text ?? "").trim(); if (text) base.rememberMemory?.({ text, kind: "fact" }); memories(); },
    forget: (data) => { base.forgetMemory?.(String(data.id ?? "")); memories(); },
    taste: () => taste(),
    "taste-build": data => buildTaste(data),
    "taste-build-cancel": () => cancelTasteBuild(),
    "taste-imports": async ({ offset }) => send({ type: "taste-imports", importSourceHistory: await base.importSourceHistory({ offset }) }),
    "taste-choice": (data) => tasteChoice(data),
    "taste-why": (data) => tasteWhy(data),
    "taste-report": () => tasteReport(),
    "import-file": (data) => prepare("file", String(data.path ?? "")),
    "import-lastfm": (data) => prepare("lastfm", String(data.username ?? "").trim()),
    "import-spotify": () => prepare("spotify"),
    "import-cancel": ({ request }) => {
      if (saving || !importing || (request !== undefined && request !== importing.request)) return;
      const cancelled = importing.request;
      closeImport();
      send({ type: "import", stage: "cancelled", request: cancelled });
    },
    "import-commit": ({ request }) => commitImport(request),
    // The listener's Apple Music library, as the Mac app's helper read it: a collection of its own in the library.
    "import-apple-library": (data) => {
      try { send({ type: "apple-library", stage: "done", result: base.importAppleMusicLibrary({ songs: data.songs, complete: data.complete }) }); }
      catch (error) { send({ type: "apple-library", stage: "error", code: error?.code ?? null }); }
    },
    "lastfm-key": async (data) => { await lastfm?.save?.(String(data.key ?? "").trim()); send({ type: "import", stage: "lastfm-key-saved" }); },
  };

  // A service chosen in the picker, by an agent or in the terminal. Each agent picks up its new
  // tools before its next model request, so none is rebuilt; the window shows the choice now.
  let shownPlaybackService = base.playbackService;
  function playbackChanged() {
    if (closed || base.playbackService === shownPlaybackService) return;
    shownPlaybackService = base.playbackService;
    // Only the chosen service is read, so what the others did since is unknown: playing at the next read is news.
    heardPlaying.spotify = false;
    heardPlaying.netease = false;
    sendStatus();
    void refreshPlayer({ queue: true });
    schedulePlayer();
  }
  const unsubscribePlayback = base.onPlaybackServiceChange?.(playbackChanged);
  // A model the listener asked a conversation's agent for in words: that conversation's own pick, as
  // in the menu, taking over when its reply ends.
  const unsubscribeModelSwitch = base.modelSwitch?.subscribe?.(({ application, selection }) => {
    const slot = slots.find((candidate) => candidate.application === application);
    if (slot) void pick({ ...selection, ...(defaults?.effort && !selection.effort ? { effort: defaults.effort } : {}) }, slot).catch(() => {});
  });
  // A language the agent set when the listener asked in words: every conversation and the window follow it.
  const unsubscribeLanguage = base.languageSelection?.subscribe?.((locale) => {
    for (const slot of slots) { slot.application.locale = locale; slot.application.conversationLocale = locale; }
    sendStatus();
  });
  // Music making turned on or off in the terminal reaches Settings here.
  const unwatchGeneration = generation?.subscribe?.(() => { if (!closed) sendStatus(); });
  // A download started here or in the terminal shows its progress here as it goes.
  const unwatchSetup = setup?.subscribe?.(setupChanged);
  void readSetup();
  const unwatchModel = watchModelSettings?.((selection, changed) => { void followModel(selection, changed).catch(() => {}); });
  const unwatchFirstRun = firstRun?.watch(() => { void refreshFirstRun(); });
  // Each change of the stream reaches the window as it happens. Once it ends, or a track ends its dry gap,
  // the players are read again, so the song the stream paused shows as it is now.
  let onAirPhase = null;
  const unsubscribeStream = base.subscribeStream?.(({ view, ended }) => {
    if (closed) return;
    onAirChangedAt = Date.now();
    const before = onAirPhase;
    onAirPhase = view?.phase ?? null;
    // The first track just paused the music before it, so playing at a later read is news.
    if (before === "starting" && view && view.phase !== "starting") Object.assign(heardPlaying, { musicApp: false, spotify: false, netease: false });
    send({ type: "on-air", onAir: onAirOf(view), ended: ended ?? null });
    if (!view || (before === "waiting" && view.phase !== "waiting")) void refreshPlayer({ queue: true });
  });

  return new Promise((resolve) => {
    const exports = new Set();
    const exportStop = new AbortController();
    // Only the main process can select a folder with the native picker.
    function hostRequest({ data }) {
      if (data?.type !== "library-export-files" || closed) return;
      const { playlistId, directory, savedName } = data;
      const work = (async () => {
        try {
          const result = await base.exportLibraryFiles({ playlistId, directory, savedName }, { signal: exportStop.signal });
          if (!closed) hostPort.postMessage({ type: "library-export-files-result", ...result });
        } catch (error) {
          if (!closed) hostPort.postMessage({ type: "library-export-files-result", error: errorText(error) });
        }
      })();
      exports.add(work);
      void work.finally(() => exports.delete(work));
    }
    hostPort?.on("message", hostRequest);
    // Quitting stops running replies and lets them settle, so each is saved as interrupted with what it
    // did; the core then closes every conversation. The app asks through `quit`.
    let stopping = null;
    const stop = () => stopping ??= (async () => {
      closed = true;
      proposing?.controller.abort();
      albumLookup?.abort();
      const endingBuild = cancelTasteBuild();
      libraryPlay?.abort();
      hostPort?.off("message", hostRequest);
      exportStop.abort();
      unfollowReplies?.();
      unsubscribePlayback?.();
      unsubscribeLanguage?.();
      unsubscribeModelSwitch?.();
      unwatchGeneration?.();
      unwatchSetup?.();
      unwatchModel?.();
      unwatchFirstRun?.();
      unsubscribeStream?.();
      unsubscribeLibrary?.();
      unsubscribeFolders?.();
      unsubscribeSound?.();
      unsubscribeSongsAfter?.();
      unsubscribeLost?.();
      clearTimeout(handedTimer);
      clearTimeout(foldersTimer);
      clearTimeout(libraryTimer);
      clearTimeout(pollTimer);
      clearTimeout(sessionsTimer);
      clearTimeout(draftListTimer);
      // A window that only leaves lets its replies end, and nobody waits for it.
      const leaving = quit?.reason === "leave";
      const settling = runtime.close({ mode: leaving && !interrupt?.aborted ? "drain" : "interrupt" });
      interrupt?.addEventListener("abort", () => void runtime.close({ mode: "interrupt" }), { once: true });
      signIn?.controller.abort();
      if (writingImport) {
        const finishing = () => hostPort?.postMessage?.({ type: "finishing-import" });
        finishing();
        const timer = setInterval(finishing, 1000);
        try { await writingImport; } catch { /* The save handler reports the failure. */ } finally { clearInterval(timer); }
      }
      await closeImport();
      await Promise.all([endingBuild, playlistTasteImport]);
      await (leaving ? settling : Promise.race([settling, new Promise((done) => setTimeout(done, 2000))]));
      await Promise.allSettled(exports);
      resolve({});
    })();
    // A quit that came while the core was still starting has already happened.
    if (quit?.aborted) void stop();
    else quit?.addEventListener("abort", () => void stop(), { once: true });
    let focusReadAt = -Infinity;
    focus?.addEventListener("focus", () => {
      if (within(focusReadAt, FOCUS_READ_MS)) return;
      focusReadAt = Date.now();
      void refreshPlayer();
    });
    port.on("message", async ({ data }) => {
      if (!data?.type) return;
      try {
        if (data.type === "quit") return void await stop();
        await handlers[data.type]?.(data);
      } catch (error) {
        noteProblem(data.type, error);
        // A message that could not be saved, as on a full disk, goes back to the composer whole.
        const { session, key, text, images, libraryRef, profileSeed } = data;
        send({ type: "notice", code: data.type, message: errorText(error), ...(data.type === "prompt" && session ? { session, text,
          ...(key && (images?.length || libraryRef || profileSeed) ? { key } : {}), ...(libraryRef ? { libraryRef } : {}), ...(profileSeed ? { profileSeed } : {}) } : {}) });
      }
    });
    port.start();
    // Whether the pickers can offer NetEase: one check at launch, unless the core already made it.
    if (base.neteasePlayer?.status?.().state === "unknown") void base.neteasePlayer.check().then(sendStatus, () => {});
    // The default, for showing a choice that waits on a reply, and the models conversations were given
    // before; the window asks for the whole list itself.
    void modelSettings?.current?.().then((selection) => { defaults ??= selection ?? null; }, () => {});
    void modelSettings?.conversationModels?.().then((saved) => {
      for (const [session, selection] of Object.entries(saved ?? {})) if (!picks.has(session)) picks.set(session, selection);
      // A conversation opened before this, as after the server ended, was built on the default.
      if (!picks.has(sessionOf(slots[0]))) return;
      return settle(slots[0]).then(sendStatus);
    }).catch(() => {});
    // Each launch opens a new conversation, as the terminal does; earlier ones wait in the sidebar.
    // One whose server ended opens the conversation it had.
    let resumed = false;
    if (resume) try { base.resumeSession(resume); resumed = true; } catch { /* It was deleted, or never held a message. */ }
    if (resumed) slots[0].runtime.restoreSession?.(); else { base.startNewSession?.("app_start"); slots[0].runtime.reset?.(); }
    const saved = sessions();
    const folderList = folders();
    shown = JSON.stringify([saved, folderList]);
    drawn = JSON.stringify([sessionOf(current), transcript(current)]);
    const session = sessionOf(current), pending = composerOf(current);
    observeComposer(session, pending);
    send({ type: "ready", ...status(), sessions: saved, folders: folderList, current: session, pending, running: runningSessions(), transcript: transcript(current) });
    if (resumed || replies) lookForChanges();
    if (resumed) sendSession(current);
    lookForLibrary();
    void sendLibrary(true).catch(() => {});
    sendMusicFolders();
    sendSound();
    void base.refreshLibraryCovers?.().catch(() => {});
    void refreshFirstRun();
    void refreshPlayer();
    schedulePlayer();
    scheduleSessions();
  });
}
