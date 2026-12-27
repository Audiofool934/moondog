import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { stripVTControlCharacters } from "node:util";
import { CURSOR_MARKER, TuiAltScreen, getCapabilities, getCellDimensions, setCapabilities, setCellDimensions, visibleWidth } from "@earendil-works/pi-tui";
import { createMoondogTheme } from "../../src/surfaces/cli/brand-theme.mjs";
import { RecordSleeve } from "../../src/surfaces/cli/brand-components.mjs";
import { paintLine } from "../../src/surfaces/cli/paint-line.mjs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { hostLines, parseTuiArguments, runMoondogTui } from "../../src/surfaces/cli/tui.mjs";
import { SPOTIFY_DEFAULT_SCOPES } from "../../src/integrations/spotify/authentication.mjs";
import { runProfileCommand } from "../../src/surfaces/cli/profile-command.mjs";
import { openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { openLocalMemoryStore } from "../../src/memory/local-memory-store.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { fictionalSpotifyHistoryEntries } from "../../src/demo/fictional-spotify-history.mjs";
import { countedPlaylistPage, id as applePlaylistId, longCatalogTracks, url as applePlaylistUrl } from "../fixtures/apple-playlist-page.mjs";
import { projectSpotifyExtendedStreamingHistory } from "../../src/integrations/spotify/extended-streaming-history.mjs";

// Any of the host lines the footer shows while the model thinks, with its trailing dots.
const HOST = hostLines((line) => line).map((line) => `${line}\\.\\.\\.`).join("|");

class FakeTerminal {
  constructor() {
    this.columns = 80;
    this.rows = 24;
    this.kittyProtocolActive = false;
    this.startCount = 0;
    this.stopCount = 0;
    this.hideCursorCount = 0;
    this.showCursorCount = 0;
    this.output = "";
  }

  start(onInput, onResize) {
    this.startCount += 1;
    this.onInput = onInput;
    this.onResize = onResize;
  }

  stop() {
    this.stopCount += 1;
  }

  async drainInput() {}

  write(data) {
    this.output += data;
  }

  moveBy() {}

  hideCursor() {
    this.hideCursorCount += 1;
  }

  showCursor() {
    this.showCursorCount += 1;
  }

  clearLine() {}

  clearFromCursor() {}

  clearScreen() {}

  setTitle() {}

  setProgress() {}

  send(data) {
    this.onInput(data);
  }
}

function fakeApplication() {
  return {
    async sourceStatus() {
      return { state: "missing", latest: null };
    },
  };
}

function fakeRuntime() {
  return {
    abortCount: 0,
    publicStatus() {
      return { state: "offline", reason: "model_not_configured" };
    },
    abort() {
      this.abortCount += 1;
    },
    reset() {},
  };
}

function configuredFakeRuntime(prompts) {
  return {
    ...fakeRuntime(),
    publicStatus() {
      return { state: "configured", provider: "faux", model: "faux-1" };
    },
    async prompt(text, callbacks) {
      prompts.push(text);
      callbacks.onTextDelta("Recorded listening request.");
      return { status: "completed", text: "Recorded listening request." };
    },
  };
}

async function waitForStart(terminal) {
  while (terminal.startCount === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function waitFor(predicate, timeout = 1_000) {
  // Pi schedules renders with timers, so event-loop turns are not a timeout.
  const deadline = performance.now() + timeout;
  while (!predicate()) {
    if (performance.now() >= deadline) {
      throw new Error("Timed out waiting for the TUI test condition.");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function createSavedConversationFixture(context, histories = [], { configured = true, appleCatalogPlaylistReader } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-tui-sessions-"));
  const databasePath = path.join(root, "memory.sqlite");
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  let application;
  let memoryStore;
  let running;
  context.after(async () => {
    signalTarget.emit("SIGTERM");
    await running;
    application?.close();
    await rm(root, { recursive: true, force: true });
  });
  const openApplication = async () => {
    memoryStore = await openLocalMemoryStore({ databasePath });
    application = new MoondogApplication({ memoryStore, importsRoot: path.join(root, "no-imports"), appleCatalogPlaylistReader });
  };
  await openApplication();
  const saved = histories.map(({ user, assistant }) => {
    const session = application.startNewSession("fixture_seed");
    application.recordCompletedTurn(user, assistant);
    return { ...session, title: user, turns: application.currentSessionTurns() };
  });
  application.close();
  application = null;
  await openApplication();
  const runtime = {
    ...fakeRuntime(), resetCount: 0, restoreCount: 0, loadedTurns: [], prompts: [],
    publicStatus() {
      return configured ? { state: "configured", provider: "faux", model: "faux-1" }
        : { state: "offline", reason: "model_not_configured" };
    },
    reset() { this.resetCount += 1; this.loadedTurns = []; },
    restoreSession() {
      this.restoreCount += 1;
      this.loadedTurns = application.currentSessionTurns();
    },
    async prompt(text, callbacks) {
      this.prompts.push({ text, history: structuredClone(this.loadedTurns), sessionId: application.ensureMemorySession().session_id });
      const response = `Fixture response: ${text}`;
      callbacks.onTextDelta(response);
      application.recordCompletedTurn(text, response);
      this.loadedTurns = application.currentSessionTurns();
      return { status: "completed", text: response };
    },
  };
  const outputIncludes = async (expected) => {
    for (let attempt = 0; attempt < 100 && !stripVTControlCharacters(terminal.output).includes(expected); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.ok(stripVTControlCharacters(terminal.output).includes(expected), `Expected TUI output: ${expected}`);
  };
  return {
    application, memoryStore, terminal, runtime, saved, outputIncludes, databasePath,
    async launch() {
      terminal.output = "";
      running = runMoondogTui({
        application, runtime, terminal, signalTarget,
        environment: { TERM: "xterm-256color", MOONDOG_ART: "ascii", MOONDOG_MOTION: "off" },
      });
      await outputIncludes("New conversation");
    },
    async stop() { signalTarget.emit("SIGTERM"); await running; },
    async submit(command, expected) {
      terminal.output = "";
      terminal.send(command);
      terminal.send("\r");
      await outputIncludes(expected);
    },
    async openResumeFromDraft(expected = "Pick up where you left off") {
      terminal.output = "";
      terminal.send("\x10");
      await outputIncludes("Commands");
      terminal.send("resume");
      await outputIncludes("/resume");
      terminal.output = "";
      terminal.send("\r");
      await outputIncludes(expected);
    },
  };
}

test("/library play-mix queues Apple previews and local tracks in order for one play", async (context) => {
  const fixture = await createSavedConversationFixture(context);
  const { application, terminal } = fixture;
  terminal.columns = 150;
  terminal.rows = 42;
  const library = await openLibraryStore({ databasePath: ":memory:" });
  application.libraryStore = library;
  application.setPlaybackService("netease");
  const file = path.join(path.dirname(fixture.databasePath), "glass.wav");
  await writeFile(file, Buffer.from("524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000", "hex"));
  const madeId = "0b7c6f1e-2a3d-4c5e-8f90-1a2b3c4d5e6f";
  application.localGenerator = { trackFile: async id => id === madeId ? file : null };
  application.musicCatalog = { findPreview: async ({ title, artist }) => title === "Missing song" ? null
    : { state: "resolved", track: { title, artist_credit: artist, preview_url: "https://audio-ssl.itunes.apple.com/sample.m4a",
        catalog_url: "https://music.apple.com/us/song/1234" } } };
  const queues = [];
  application.musicPreviewPlayer = { playList(tracks) { queues.push(tracks); return tracks; } };
  const servicePlays = [];
  application.neteasePlayer = { ready: () => true, nowPlaying: async () => ({ state: "stopped" }),
    play: async ({ items }) => { servicePlays.push(items); return { mode: "playing", songs: items }; } };
  const song = title => ({ title, artist: "Harbor Wrens" });
  library.savePlaylist({ name: "Night mix", entries: [song("Opening"), { kind: "made", made_id: madeId, title: "Glass" },
    song("Missing song"), { kind: "made", made_id: "1b7c6f1e-2a3d-4c5e-8f90-1a2b3c4d5e6f", title: "Missing WAV" },
    ...Array.from({ length: 48 }, (_, index) => song(`Later ${index + 1}`))] });
  await fixture.launch();
  await fixture.submit("/library", "press Tab for more");
  await fixture.submit("/library play-mix Night mix", "30-second previews");
  const text = stripVTControlCharacters(terminal.output).replace(/\s+/gu, " ");
  assert.match(text, /Moondog's tracks play in full/u);
  assert.match(text, /2 tracks were unavailable/u);
  assert.match(text, /1 later track is outside this queue/u);
  assert.deepEqual(queues[0].slice(0, 3).map(row => row.title), ["Opening", "Glass", "Later 1"]);
  assert.equal(queues[0][1].file, file);
  assert.equal(queues[0].at(-1).title, "Later 47");
  assert.equal(servicePlays.length, 0);
  assert.equal(application.playbackService, "netease");
  await fixture.submit("/library play Night mix", "Moondog's tracks were left out.");
  assert.equal(servicePlays[0][0].title, "Opening");
  assert.equal(queues.length, 1);

  const folder = library.saveFolder({ name: "Morning room" });
  library.savePlaylist({ name: "Night mix", folderId: folder.id, entries: [song("Other opening")] });
  await fixture.submit("/library play-mix Night mix", "Choose a playlist to play");
  assert.equal(queues.length, 1);
  await fixture.submit("Morning room", "Playing Night mix.");
  assert.deepEqual(queues[1].map(row => row.title), ["Other opening"]);
  const lastReceipt = stripVTControlCharacters(terminal.output).replace(/\s+/gu, " ").split("Apple Music songs play as 30-second previews.").at(-1);
  assert.match(lastReceipt, /Moondog's tracks play in full/u);
  assert.doesNotMatch(lastReceipt, /were unavailable|outside this queue/u);
});

test("the terminal sends the selected album or playlist ID, and leaving the sleeve clears it", async (context) => {
  const fixture = await createSavedConversationFixture(context);
  const { application, runtime } = fixture;
  const library = await openLibraryStore({ databasePath: ":memory:" });
  application.libraryStore = library;
  const folder = library.saveFolder({ name: "Late room" });
  library.savePlaylist({ name: "Staples", entries: [{ title: "Tin Roof", artist: "The Echo Index", album: "Passages" }] });
  const { id } = library.savePlaylist({ name: "Staples", folderId: folder.id, entries: [{ title: "Midnight Lines", artist: "Mara Vale", album: "Passages" }] });
  runtime.prompt = async (text, { libraryRef, onTextDelta }) => {
    application.beginConversationEntry(text, libraryRef);
    application.finishConversationEntry({ status: "completed", text: "Fixture response." });
    onTextDelta("Fixture response.");
    return { status: "completed", text: "Fixture response." };
  };
  await fixture.launch();
  const session = application.ensureMemorySession().session_id;
  await fixture.submit("/library albums Passages", "Browse albums");
  await fixture.submit("Mara Vale", "Ask about this music");
  await fixture.submit("What connects these?", "Fixture response.");
  let [entry] = application.conversationEntries();
  assert.equal(entry.library_ref, "album:passages|mara vale");
  assert.equal(entry.user_text, "@Passages · Mara Vale\nWhat connects these?");
  const note = application.libraryMentionNote(application.currentConversationTurns().filter((turn) => turn.role === "user"));
  assert.match(note, /Midnight Lines/u);
  assert.doesNotMatch(note, /Tin Roof/u);

  await fixture.submit("/library playlists Staples", "Browse playlists");
  await fixture.submit("Late room", "Ask about this music");
  await fixture.submit("One more?", "Fixture response.");
  entry = application.conversationEntries().at(-1);
  assert.equal(entry.library_ref, id);
  assert.equal(entry.user_text, "@Staples\nOne more?");
  assert.equal(application.ensureMemorySession().session_id, session);
  await fixture.submit("/rewind latest", "Earlier message restored");
  await fixture.submit(" Again.", "Fixture response.");
  entry = application.conversationEntries().at(-1);
  assert.equal(entry.library_ref, id);
  assert.equal(entry.user_text, "@Staples\nOne more? Again.");
  await fixture.submit("/library close", "Ready.");
  await fixture.submit("A different subject", "Fixture response.");
  entry = application.conversationEntries().at(-1);
  assert.ok(!entry.library_ref);
  assert.equal(entry.user_text, "A different subject");
});

test("each TUI launch starts an empty conversation while retaining completed SQLite history", async (context) => {
  const fixture = await createSavedConversationFixture(context, [
    { user: "Earlier synthetic listening request", assistant: "Earlier synthetic listening response" },
  ], { configured: false });
  const { application, memoryStore, runtime, terminal, saved } = fixture;
  const startSession = context.mock.method(application, "startNewSession");
  await fixture.launch();
  const firstFreshId = application.ensureMemorySession().session_id;
  assert.notEqual(firstFreshId, saved[0].session_id);
  assert.deepEqual(application.currentSessionTurns(), []);
  assert.deepEqual(memoryStore.readSessionTurns(saved[0].session_id), saved[0].turns);
  assert.equal(runtime.resetCount, 1);
  assert.equal(runtime.restoreCount, 0);
  assert.doesNotMatch(stripVTControlCharacters(terminal.output), /Earlier synthetic|Welcome back/u);
  assert.match(stripVTControlCharacters(terminal.output), /M O O N D O G/u);
  application.recordCompletedTurn("First fresh conversation", "Preserved first fresh response");
  const firstFreshTurns = application.currentSessionTurns();
  await fixture.stop();

  await fixture.launch();
  assert.notEqual(application.ensureMemorySession().session_id, firstFreshId);
  assert.deepEqual(application.currentSessionTurns(), []);
  assert.deepEqual(memoryStore.readSessionTurns(firstFreshId), firstFreshTurns);
  assert.deepEqual(memoryStore.readSessionTurns(saved[0].session_id), saved[0].turns);
  assert.equal(runtime.resetCount, 2);
  assert.deepEqual(startSession.mock.calls.map((call) => call.arguments), [["tui_start"], ["tui_start"]]);
  assert.deepEqual(new Set(application.listSavedSessions().map((session) => session.session_id)), new Set([saved[0].session_id, firstFreshId]));
  assert.doesNotMatch(stripVTControlCharacters(terminal.output), /Earlier synthetic|First fresh conversation|Welcome back/u);
});

for (const selection of ["filtered picker", "exact session ID"]) {
  test(`/resume by ${selection} restores the selected transcript and the next prompt's runtime history`, async (context) => {
    const fixture = await createSavedConversationFixture(context, [
      { user: "Amber jazz for a rainy evening", assistant: "The amber session's synthetic horn selection." },
      { user: "Cobalt songs for a morning walk", assistant: "The cobalt session's synthetic walking selection." },
    ]);
    const { application, memoryStore, runtime, terminal, saved } = fixture;
    await fixture.launch();
    if (selection === "filtered picker") {
      await fixture.submit("/resume", "Pick up where you left off");
      terminal.send("Amber");
      await fixture.outputIncludes("Amber jazz");
      terminal.output = "";
      terminal.send("\r");
      await fixture.outputIncludes("Back in:");
    } else {
      await fixture.submit(`/resume ${saved[0].session_id}`, "Back in:");
    }
    assert.equal(application.ensureMemorySession().session_id, saved[0].session_id);
    assert.equal(runtime.restoreCount, 1);
    assert.deepEqual(runtime.loadedTurns, saved[0].turns);
    assert.match(stripVTControlCharacters(terminal.output), /Amber jazz/u);
    assert.match(stripVTControlCharacters(terminal.output), /synthetic horn selection/u);
    assert.doesNotMatch(stripVTControlCharacters(terminal.output), /synthetic walking selection/u);
    assert.deepEqual(runtime.prompts, []);

    const nextRequest = "Continue with another quiet selection";
    await fixture.submit(nextRequest, `Fixture response: ${nextRequest}`);
    assert.deepEqual(runtime.prompts, [{ text: nextRequest, history: saved[0].turns, sessionId: saved[0].session_id }]);
    assert.equal(memoryStore.readSessionTurns(saved[0].session_id).length, 4);
    assert.deepEqual(memoryStore.readSessionTurns(saved[1].session_id), saved[1].turns);
    assert.equal(application.listSavedSessions().find((session) => session.session_id === saved[0].session_id).turn_count, 4);
  });
}

test("resume cancellation and an unmatched filter preserve the current conversation and input draft", async (context) => {
  const fixture = await createSavedConversationFixture(context, [
    { user: "Older synthetic playlist discussion", assistant: "A saved synthetic reply." },
  ]);
  const { application, runtime, terminal } = fixture;
  await fixture.launch();
  await fixture.submit("Current synthetic conversation", "Fixture response: Current synthetic conversation");
  const currentId = application.ensureMemorySession().session_id;
  const currentTurns = application.currentSessionTurns();
  const draft = "Finish this unchanged listening draft";
  terminal.send(draft);
  await fixture.openResumeFromDraft();
  terminal.send("no_synthetic_session_matches_this_query");
  await fixture.outputIncludes("Nothing matches");
  terminal.send("\r");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(application.ensureMemorySession().session_id, currentId);
  assert.deepEqual(application.currentSessionTurns(), currentTurns);
  assert.equal(runtime.restoreCount, 0);
  terminal.output = "";
  terminal.send("\x1b");
  await fixture.outputIncludes("Staying here.");

  await fixture.openResumeFromDraft();
  terminal.output = "";
  terminal.send("\x1b");
  await fixture.outputIncludes("Staying here.");
  assert.equal(application.ensureMemorySession().session_id, currentId);
  assert.deepEqual(application.currentSessionTurns(), currentTurns);
  assert.equal(runtime.restoreCount, 0);
  terminal.output = "";
  terminal.send("\r");
  await fixture.outputIncludes(`Fixture response: ${draft}`);
  assert.deepEqual(runtime.prompts.at(-1), { text: draft, history: currentTurns, sessionId: currentId });
});

test("/resume lists every saved conversation and names the oldest one it reopens", async (context) => {
  const fixture = await createSavedConversationFixture(context, [{ user: "First winter request", assistant: "Fixture reply." }]);
  const { application, terminal, saved } = fixture;
  const [oldest] = application.listSavedSessions();
  const rows = [...Array.from({ length: 1200 }, (_, index) => ({ ...oldest, session_id: `later-${index}`, title: `Later request ${index}` })),
    { ...oldest, title: "First winter evening" }];
  context.mock.method(application, "listSavedSessions", ({ limit = 200 } = {}) => rows.slice(0, limit));
  await fixture.launch();
  await fixture.submit("/resume", "Pick up where you left off");
  terminal.output = "";
  terminal.send("First winter");
  await fixture.outputIncludes("First winter evening");
  terminal.send("\r");
  await fixture.outputIncludes("Back in: First winter evening");
  await fixture.submit("/new", "A fresh start.");
  await fixture.submit(`/resume ${saved[0].session_id}`, "Back in: First winter evening");
});

test("/resume with no saved conversations leaves the empty session and draft intact", async (context) => {
  const fixture = await createSavedConversationFixture(context);
  const { application, runtime, terminal } = fixture;
  await fixture.launch();
  const currentId = application.ensureMemorySession().session_id;
  const draft = "A first listening request without history";
  terminal.send(draft);
  await fixture.openResumeFromDraft("No saved conversations yet.");
  assert.equal(application.ensureMemorySession().session_id, currentId);
  assert.deepEqual(application.currentSessionTurns(), []);
  assert.equal(runtime.restoreCount, 0);
  terminal.output = "";
  terminal.send("\r");
  await fixture.outputIncludes(`Fixture response: ${draft}`);
  assert.deepEqual(runtime.prompts, [{ text: draft, history: [], sessionId: currentId }]);
});

test("/new clears the resumed runtime and starts a separate conversation without deleting its history", async (context) => {
  const fixture = await createSavedConversationFixture(context, [
    { user: "A saved synthetic record discussion", assistant: "The saved record reply." },
  ]);
  const { application, memoryStore, runtime, terminal, saved } = fixture;
  await fixture.launch();
  await fixture.submit(`/resume ${saved[0].session_id}`, "Back in:");
  await fixture.submit("/new", "A fresh start.");
  const newId = application.ensureMemorySession().session_id;
  assert.notEqual(newId, saved[0].session_id);
  assert.deepEqual(application.currentSessionTurns(), []);
  assert.deepEqual(runtime.loadedTurns, []);
  assert.equal(runtime.resetCount, 2);
  assert.deepEqual(memoryStore.readSessionTurns(saved[0].session_id), saved[0].turns);
  assert.match(stripVTControlCharacters(terminal.output), /M O O N D O G/u);
  assert.doesNotMatch(stripVTControlCharacters(terminal.output), /The saved record reply/u);
  await fixture.submit("A separate new request", "Fixture response: A separate new request");
  assert.deepEqual(runtime.prompts, [{ text: "A separate new request", history: [], sessionId: newId }]);
  assert.deepEqual(new Set(application.listSavedSessions().map((session) => session.session_id)), new Set([saved[0].session_id, newId]));
});

test("/new, /resume and the next message still work after another process deletes the open conversation", async (context) => {
  const fixture = await createSavedConversationFixture(context, [
    { user: "A saved synthetic record discussion", assistant: "The saved record reply." },
  ]);
  const { application, saved } = fixture;
  const other = await openLocalMemoryStore({ databasePath: fixture.databasePath });
  context.after(() => other.close());
  // The window opens its own conversation, which closes the terminal's, then deletes it.
  const deleteElsewhere = () => {
    const id = application.ensureMemorySession().session_id;
    other.rotateSession("local:main", "app_start");
    other.deleteConversation(id);
    return id;
  };
  await fixture.launch();
  await fixture.submit("A request deleted from the window", "Fixture response: A request deleted from the window");
  const first = deleteElsewhere();
  await fixture.submit("/new", "A fresh start.");
  assert.notEqual(application.ensureMemorySession().session_id, first);

  await fixture.submit("Another request deleted from the window", "Fixture response: Another request deleted from the window");
  const second = deleteElsewhere();
  await fixture.submit(`/resume ${saved[0].session_id}`, "Back in:");
  assert.equal(application.ensureMemorySession().session_id, saved[0].session_id);

  await fixture.submit("/new", "A fresh start.");
  await fixture.submit("A request before its delete", "Fixture response: A request before its delete");
  const third = deleteElsewhere();
  await fixture.submit("A request after its delete", "Fixture response: A request after its delete");
  assert.ok(![first, second, third].includes(application.ensureMemorySession().session_id));
  assert.deepEqual(application.currentConversationTurns().map((turn) => turn.text),
    ["A request after its delete", "Fixture response: A request after its delete"]);
});

test("up and down recall lines from the open conversation only", async (context) => {
  const fixture = await createSavedConversationFixture(context, [
    { user: "Saved amber session line", assistant: "Saved amber reply." },
  ]);
  const { application, runtime, terminal, saved } = fixture;
  await fixture.launch();
  await fixture.submit("Fresh session line", "Fixture response: Fresh session line");
  const freshId = application.ensureMemorySession().session_id;
  await fixture.submit("/new", "A fresh start.");
  await fixture.submit("Second session line", "Fixture response: Second session line");
  const secondId = application.ensureMemorySession().session_id;
  await fixture.submit("/new", "A fresh start.");

  const untouched = runtime.prompts.length;
  terminal.send("\x1b[A");
  terminal.send("\r");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runtime.prompts.length, untouched);

  const recall = async (steps, expected, session) => {
    const before = runtime.prompts.length;
    for (let index = 0; index < steps; index += 1) terminal.send("\x1b[A");
    terminal.send("\r");
    const deadline = performance.now() + 1_000;
    while (runtime.prompts.length === before) {
      if (performance.now() >= deadline) {
        throw new Error(`Expected Up to recall "${expected}".`);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(runtime.prompts.at(-1).text, expected);
    assert.equal(runtime.prompts.at(-1).sessionId, session);
  };

  await fixture.submit(`/resume ${saved[0].session_id}`, "Back in:");
  const seeded = runtime.prompts.length;
  terminal.send("\x1b[A");
  terminal.send("\x1b[B");
  terminal.send("\r");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runtime.prompts.length, seeded);
  await recall(1, "Saved amber session line", saved[0].session_id);
  await fixture.submit(`/resume ${freshId}`, "Back in:");
  await recall(2, "Fresh session line", freshId);
  await fixture.submit(`/resume ${secondId}`, "Back in:");
  await recall(2, "Second session line", secondId);
});

test("structured TUI arguments preserve quoted identities and never expand shell text", () => {
  assert.deepEqual(
    parseTuiArguments('correct --track "L’été  Again" --by \'Artist Name\' --note "$(whoami); `date` $HOME" --avoid'),
    ["correct", "--track", "L’été  Again", "--by", "Artist Name", "--note", "$(whoami); `date` $HOME", "--avoid"],
  );
  assert.deepEqual(parseTuiArguments('import-history /tmp/Music\\ Archive.zip'), ["import-history", "/tmp/Music Archive.zip"]);
  assert.throws(() => parseTuiArguments('correct --track "unfinished'), /Unclosed quote/);
  assert.throws(() => parseTuiArguments("correct --track unfinished\\"), /Incomplete escape/);
});

test("an apostrophe in a TUI argument is text, not the start of a quote", () => {
  assert.deepEqual(parseTuiArguments("search what's new with Radiohead"), ["search", "what's", "new", "with", "Radiohead"]);
  assert.deepEqual(parseTuiArguments("search what's Bowie's best"), ["search", "what's", "Bowie's", "best"]);
  assert.deepEqual(parseTuiArguments("search 'til tuesday"), ["search", "'til", "tuesday"]);
  assert.deepEqual(parseTuiArguments("search 'til tuesday don't stop"), ["search", "'til", "tuesday", "don't", "stop"]);
  assert.deepEqual(parseTuiArguments("search '90s hits that aren't cheesy"), ["search", "'90s", "hits", "that", "aren't", "cheesy"]);
  assert.deepEqual(parseTuiArguments("search 'Don't Stop' --by 'Fleetwood Mac'"), ["search", "Don't Stop", "--by", "Fleetwood Mac"]);
  assert.deepEqual(parseTuiArguments("search 7\" singles"), ["search", '7"', "singles"]);
  assert.deepEqual(parseTuiArguments("--track \"don't stop\""), ["--track", "don't stop"]);
});

test("TUI shows the listening profile after each import, then supports correction and retraction without a model", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-tui-profile-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const environment = { MOONDOG_STATE_HOME: root };
  const store = await openListeningHistoryStore({ environment });
  const subjectId = store.localSubjectId({ create: true });
  const entries = fictionalSpotifyHistoryEntries();
  const projectedImport = projectSpotifyExtendedStreamingHistory({
    subjectId,
    capturedAt: "2026-09-05T00:00:00.000Z",
    archiveSha256: "b".repeat(64),
    archiveSizeBytes: entries.reduce((sum, entry) => sum + entry.data.length, 0),
    memberNames: entries.map((entry) => path.basename(entry.name)),
    records: entries.flatMap((entry) => JSON.parse(entry.data)),
  });
  const application = new MoondogApplication({
    importsRoot: path.join(root, "no-apple-imports"),
    domainServices: createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId }),
  });
  context.after(() => application.close());
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const running = runMoondogTui({
    application,
    runtime: fakeRuntime(),
    terminal,
    signalTarget,
    runSpotify: async (args) => {
      assert.deepEqual(args, ["import-history", "/tmp/Fictional Music History.zip"]);
      store.ingestImport(projectedImport);
      return "Spotify history import completed.";
    },
    runProfile: async (args) => {
      let output = "";
      await runProfileCommand({
        args, environment, commandPrefix: "/profile",
        output: { write: (value) => { output += value; } },
      });
      return output;
    },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  const waitForOutput = async (expected) => {
    for (let attempt = 0; attempt < 100 && !terminal.output.includes(expected); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(terminal.output.includes(expected), terminal.output);
    assert.doesNotMatch(terminal.output, /That didn't work/);
  };
  const pageUntil = async (expected) => {
    for (let step = 0; step < 40 && !terminal.output.includes(expected); step += 1) {
      const before = terminal.output.length;
      terminal.send("\x1b[6~");
      const painted = performance.now() + 40;
      while (terminal.output.length === before && performance.now() < painted) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
  };
  const submit = async (command, expected) => {
    terminal.output = "";
    terminal.send(command);
    terminal.send("\r");
    await waitForOutput(expected);
  };
  const leaveProfile = async (expected) => {
    terminal.output = "";
    terminal.send("\x1b");
    await waitForOutput(expected);
  };
  await submit('/spotify import-history "/tmp/Fictional Music History.zip"', "Your listening profile");
  await leaveProfile("Your listening, so far");
  assert.match(terminal.output, /everything I can read/);
  await pageUntil("Midnight Lines");
  assert.match(terminal.output, /Midnight Lines/);
  const before = await application.runLocalCommand("taste");
  await submit('/profile correct --track "Midnight Lines" --by "Mara Vale" --avoid', "Your listening profile");
  await leaveProfile("Noted. I'll keep");
  const corrected = await application.runLocalCommand("taste");
  const assertion = corrected.listener_assertions.active[0];
  assert.equal(assertion.label, "Midnight Lines");
  assert.equal(assertion.artist_credit, "Mara Vale");
  assert.ok(!corrected.listening_behavior.time_capsule_tracks.some((track) => track.title === "Midnight Lines"));
  assert.equal(corrected.coverage.effective_listening_events, before.coverage.effective_listening_events);
  assert.ok(terminal.output.includes("/profile retract"));
  await submit("/profile corrections", "What you've told me");
  await submit("/taste report", "What you told me");
  await submit(`/profile retract ${assertion.correction_id}`, "Your listening profile");
  await leaveProfile("Undone.");
  const restored = await application.runLocalCommand("taste");
  assert.equal(restored.listener_assertions.active.length, 0);
  assert.deepEqual(restored.listening_behavior.time_capsule_tracks, before.listening_behavior.time_capsule_tracks);
  await submit("/taste report", "Your listening, so far");
  await pageUntil("The years, one track each");
  assert.match(terminal.output, /The years, one track each/);
  await submit('/spotify import-history "/tmp/Fictional Music History.zip"', "Your listening profile");
  assert.equal((await application.runLocalCommand("taste")).coverage.effective_listening_events, before.coverage.effective_listening_events);
  await leaveProfile("Your listening, so far");
  terminal.send("/quit");
  terminal.send("\r");
  await running;
});

for (const failure of ["import", "profile"]) {
  test(`TUI distinguishes a failed ${failure} from a successful import awaiting profile review`, async (context) => {
    const terminal = new FakeTerminal();
    const signalTarget = new EventEmitter();
    let profileReads = 0;
    const running = runMoondogTui({
      application: {
        ...fakeApplication(),
        async runLocalCommand(command) {
          assert.equal(command, "taste");
          profileReads += 1;
          throw new Error("Projection unavailable");
        },
      },
      runtime: fakeRuntime(), terminal, signalTarget,
      async runSpotify() {
        if (failure === "import") throw new Error("Invalid history ZIP");
        return "Spotify history import completed.";
      },
    });
    context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
    await waitForStart(terminal);
    terminal.send('/spotify import-history "/tmp/Fictional Music History.zip"');
    terminal.send("\r");
    await waitFor(() => terminal.output.includes(failure === "import" ? "didn't work." : "The profile didn't open"));
    if (failure === "import") {
      assert.equal(profileReads, 0);
      assert.match(terminal.output, /Invalid history ZIP/);
      assert.doesNotMatch(terminal.output, /Your listening, so far/);
    } else {
      assert.equal(profileReads, 1);
      assert.match(terminal.output, /Spotify history import completed/);
      assert.match(terminal.output, /\/taste/);
      assert.doesNotMatch(terminal.output, /That didn't work/);
    }
    terminal.send("/quit");
    terminal.send("\r");
    await running;
  });
}

async function createGuidedImportFixture(context, options = {}) {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const prompts = [];
  let frame;
  const doRender = TuiAltScreen.prototype.doRender;
  context.mock.method(TuiAltScreen.prototype, "doRender", function () {
    doRender.call(this);
    frame = this.captureRenderState();
  });
  const calls = { paths: [], commits: 0, closes: 0, refreshes: 0, profiles: 0 };
  const profile = {
    coverage: { effective_listening_events: 2, listening_tracks: 1, listening_hours: 0.1 },
    listening_source: { providers: ["spotify"] },
  };
  const prepared = {
    preview: {
      sourceLabel: "Spotify history", fileName: "Chosen History.zip",
      listeningEvents: 2, tracks: 1, eventsWithPlayedMs: 2, profileEvidence: 0,
      earliestListeningAt: "2026-09-01T00:00:00.000Z",
      latestListeningAt: "2026-09-02T00:00:00.000Z",
      scopeNote: "Two synthetic listening events, not a complete listening history.",
      ...options.preview,
    },
    async commit() {
      calls.commits += 1;
      return options.commit ? await options.commit() : { inserted_events: 2, duplicate_events: 0 };
    },
    close() { calls.closes += 1; },
  };
  const running = runMoondogTui({
    application: {
      ...fakeApplication(),
      spotifyStatus: () => options.spotifyStatus?.() ?? { state: "ready", client_id_configured: true, scopes: { granted: [...SPOTIFY_DEFAULT_SCOPES] } },
      profileServicesReady: () => calls.commits > 0,
      async runLocalCommand(command) { assert.equal(command, "taste"); return profile; },
      async getProfileSummary() { calls.profiles += 1; return profile; },
    },
    runtime: configuredFakeRuntime(prompts), terminal, signalTarget,
    rebuildRuntime: async () => configuredFakeRuntime(prompts),
    environment: { TERM: "xterm-256color", MOONDOG_ART: "ascii", MOONDOG_MOTION: "off" },
    async prepareImport(filePath, importOptions) {
      calls.paths.push(filePath);
      calls.importOptions = importOptions;
      return options.prepareImport ? await options.prepareImport(filePath, prepared) : prepared;
    },
    prepareRecentImport: (importOptions) => options.prepareRecentImport ? options.prepareRecentImport(prepared, importOptions) : prepared,
    runSpotify: options.runSpotify,
    openImportHelp: options.openImportHelp,
    lastfm: options.lastfm,
    async refreshImportedData(receipt) {
      calls.refreshes += 1;
      calls.refreshReceipt = receipt;
      if (options.refreshError && calls.refreshes === 1) throw new Error("Fixture profile refresh unavailable");
    },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitFor(() => terminal.output.includes("New conversation"));
  const outputIncludes = (expected) => waitFor(() => stripVTControlCharacters(terminal.output).includes(expected));
  return {
    terminal, signalTarget, running, prompts, calls, prepared, outputIncludes,
    screen: () => frame.previousLines.map(stripVTControlCharacters).join("\n"),
    async submit(value, expected) {
      terminal.output = "";
      terminal.send(value);
      terminal.send("\r");
      await outputIncludes(expected);
    },
  };
}

test("Spotify quick start previews without saving, returns to quick start on cancel, and opens Profile after confirmation", async (context) => {
  const fixture = await createGuidedImportFixture(context);
  const { terminal, calls } = fixture;
  await fixture.submit("/import", "Bring your music");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Import from Spotify");
  terminal.send("\r");
  await fixture.outputIncludes("Preview my Spotify");
  terminal.send("\r");
  await fixture.outputIncludes("Review recent listening");
  assert.equal(calls.commits, 0);
  terminal.output = "";
  terminal.send("\x1b");
  await fixture.outputIncludes("Quick start with Spotify");
  assert.equal(calls.closes, 1);
  terminal.send("\r");
  await fixture.outputIncludes("Review recent listening");
  terminal.send("\r");
  await fixture.outputIncludes("Your listening profile");
  assert.equal(calls.commits, 1);
  assert.equal(calls.refreshes, 1);
  assert.equal(calls.profiles, 1);
  assert.deepEqual(fixture.prompts, []);
});

test("Escape during Spotify comparison releases one late preview and keeps the next read usable", async context => {
  const first = Promise.withResolvers();
  let firstOptions, firstClosed = 0, reads = 0;
  const fixture = await createGuidedImportFixture(context, {
    preview: { kind: "spotify-quick", source: "spotify-quick-recent", listeningEvents: 17 },
    prepareRecentImport(prepared, options) {
      if (++reads === 1) {
        firstOptions = options;
        options.onProgress({ stage: "comparing" });
        return first.promise;
      }
      return prepared;
    },
  });
  const late = { ...fixture.prepared, preview: { ...fixture.prepared.preview, listeningEvents: 93 },
    close() { firstClosed++; }, commit() { assert.fail("The cancelled preview was saved"); } };
  try {
    await fixture.submit("/import", "Bring your music");
    fixture.terminal.send("\r"); await fixture.outputIncludes("Import from Spotify");
    fixture.terminal.send("\r"); await fixture.outputIncludes("Preview my Spotify");
    fixture.terminal.send("\r"); await waitFor(() => fixture.screen().includes("Comparing with your saved music"));
    fixture.terminal.send("\x1b");
    await waitFor(() => fixture.screen().includes("Quick start with Spotify"));
    assert.equal(firstOptions.signal.aborted, true);
    assert.equal(firstClosed, 0);

    fixture.terminal.send("\r");
    await waitFor(() => fixture.screen().includes("17 recent plays"));
    firstOptions.onProgress({ stage: "saved_tracks", count: 707 });
    first.resolve(late);
    await waitFor(() => firstClosed === 1);
    assert.match(fixture.screen(), /Review your Spotify/u);
    assert.doesNotMatch(fixture.screen(), /93 recent plays|707 saved songs/u);
    assert.deepEqual([reads, fixture.calls.commits, fixture.calls.closes], [2, 0, 0]);

    fixture.terminal.send("\r"); await fixture.outputIncludes("Your listening profile");
    assert.deepEqual([fixture.calls.commits, fixture.calls.closes, firstClosed], [1, 1, 1]);
    assert.deepEqual(fixture.prompts, []);
  } finally { first.resolve(late); }
});

for (const condition of ["empty", "forbidden"]) {
  test(`Spotify quick start handles ${condition} without saving and keeps the archive route available`, async (context) => {
    const fixture = await createGuidedImportFixture(context, {
      prepareRecentImport(prepared) {
        if (condition === "forbidden") throw Object.assign(new Error("Denied"), { code: "spotify_action_forbidden" });
        return { ...prepared, preview: { ...prepared.preview, listeningEvents: 0 } };
      },
    });
    const { terminal, calls } = fixture;
    await fixture.submit("/import", "Bring your music");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Import from Spotify");
    terminal.send("\r");
    await fixture.outputIncludes("Preview my Spotify");
    terminal.send("\r");
    await fixture.outputIncludes(condition === "empty" ? "Silence from Spotify" : "Spotify said no");
    assert.equal(calls.commits, 0);
    assert.equal(calls.refreshes, 0);
    assert.match(fixture.screen(), /Add past listening history/u);
    assert.deepEqual(fixture.prompts, []);
  });
}

test("Spotify quick start previews the library with recent plays and saves both in one step", async (context) => {
  const fixture = await createGuidedImportFixture(context, {
    preview: { kind: "spotify-quick", sourceLabel: "Your Spotify library and recent plays", listeningEvents: 0,
      library: { savedTracks: 3, savedAlbums: 1, followedArtists: 2, playlists: 1, playlistTracks: 4, topArtists: 5, topTracks: 6, profileEvidence: 22, truncated: [], skippedPlaylists: 0 } },
    commit: async () => ({ inserted_events: 0, duplicate_events: 0, inserted_profile_evidence: 22 }),
  });
  await fixture.submit("/import", "Bring your music");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Import from Spotify");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Preview my Spotify");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Review your Spotify");
  assert.match(fixture.screen(), /3 saved songs · 1 saved album · 2 followed artists/u);
  assert.match(fixture.screen(), /4 songs across 1 playlist you made/u);
  assert.match(fixture.screen(), /No recent plays from Spotify right now/u);
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Your listening profile");
  assert.equal(fixture.calls.commits, 1);
  fixture.terminal.send("\x1b");
  await fixture.outputIncludes("Your Spotify is in");
  assert.match(fixture.screen(), /^ 22 saved songs, albums, follows, playlist entries, and\s+Spotify top picks/mu);
});

const lastfmPreview = {
  source: "lastfm", sourceLabel: "Last.fm", fileName: "last.fm/user/rj", kind: "history",
  listeningEvents: 450, tracks: 21, eventsWithPlayedMs: 0, lovedTracks: 2, profileEvidence: 2, truncated: false,
};

async function openLastfmGuide(fixture) {
  await fixture.submit("/import", "Bring your music");
  for (let step = 0; step < 3; step += 1) fixture.terminal.send("\x1b[B");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Import from Last.fm");
}

test("Last.fm asks for a key once, reads by username with live counts, and adds nothing until confirmed", async (context) => {
  let configured = false;
  let release;
  const saved = [];
  const fixture = await createGuidedImportFixture(context, {
    preview: lastfmPreview,
    lastfm: {
      status: async () => ({ configured, source: configured ? "settings" : null }),
      async save(apiKey) {
        if (!/^[a-f0-9]{32}$/u.test(apiKey)) throw new Error("A Last.fm API key is 32 letters and numbers.");
        saved.push(apiKey);
        configured = true;
        return { configured, source: "settings" };
      },
    },
    async prepareImport(username, prepared) {
      fixture.calls.importOptions.onProgress({ stage: "scrobbles", count: 200, total: 450 });
      await new Promise((resolve) => { release = resolve; });
      return prepared;
    },
  });
  const { terminal, calls } = fixture;
  await openLastfmGuide(fixture);
  assert.match(fixture.screen(), /Reading Last\.fm needs a free API key/u);
  terminal.send("\r");
  await fixture.outputIncludes("Copy the API key it shows");
  terminal.send("\x1b[B");
  terminal.send("\r");
  await fixture.outputIncludes("Paste your Last.fm API key");
  terminal.send("not-a-key");
  terminal.send("\r");
  await fixture.outputIncludes("32 letters and numbers");
  for (let step = 0; step < "not-a-key".length; step += 1) terminal.send("\x7f");
  terminal.send("0123456789abcdef0123456789abcdef");
  terminal.send("\r");
  await fixture.outputIncludes("Your Last.fm username");
  assert.deepEqual(saved, ["0123456789abcdef0123456789abcdef"]);

  terminal.send("rj");
  terminal.send("\r");
  await fixture.outputIncludes("Reading your scrobbles: 200 of 450");
  assert.match(fixture.screen(), /Esc cancels/u);
  assert.equal(calls.paths.at(-1), "rj");
  assert.equal(calls.importOptions.provider, "lastfm");
  assert.ok(calls.importOptions.signal instanceof AbortSignal);
  release();
  await fixture.outputIncludes("Last.fm scrobbles");
  assert.match(fixture.screen(), /450 plays · 21 tracks/u);
  assert.match(fixture.screen(), /Also 2 loved tracks/u);
  assert.match(fixture.screen(), /Last\.fm counts a play after half a song or four minutes/u);
  assert.equal(calls.commits, 0);
  terminal.send("\r");
  await fixture.outputIncludes("Your listening profile");
  assert.equal(calls.commits, 1);
  assert.deepEqual(fixture.prompts, []);
});

test("Esc stops a Last.fm read and returns to the username with nothing imported", async (context) => {
  const fixture = await createGuidedImportFixture(context, {
    preview: lastfmPreview,
    lastfm: { status: async () => ({ configured: true, source: "settings" }), save: async () => ({ configured: true }) },
    async prepareImport() {
      const { signal } = fixture.calls.importOptions;
      await new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    },
  });
  const { terminal, calls } = fixture;
  await openLastfmGuide(fixture);
  assert.match(fixture.screen(), /Enter my Last\.fm username/u);
  terminal.send("\r");
  await fixture.outputIncludes("Your Last.fm username");
  terminal.send("rj");
  terminal.send("\r");
  await fixture.outputIncludes("Esc cancels");
  terminal.send("\x1b");
  await fixture.outputIncludes("Stopped. Nothing imported.");
  assert.match(fixture.screen(), /Your Last\.fm username/u);
  assert.ok(calls.importOptions.signal.aborted);
  assert.equal(calls.commits, 0);
});

test("an older recent-plays-only sign-in is asked to reconnect for the library but can still import recent plays", async (context) => {
  const fixture = await createGuidedImportFixture(context, {
    spotifyStatus: () => ({ state: "ready", client_id_configured: true, scopes: { granted: ["user-read-recently-played"] } }),
  });
  await fixture.submit("/import", "Bring your music");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Import from Spotify");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Your Spotify sign-in only covers recent plays.");
  assert.match(fixture.screen(), /Just my recent plays/u);
});

test("Spotify quick start signs in once for import and control and resumes the guide without importing", async (context) => {
  let connected = false;
  const commands = [];
  const fixture = await createGuidedImportFixture(context, {
    spotifyStatus: () => ({ client_id_configured: true, state: connected ? "ready" : "not_authenticated", scopes: { granted: connected ? [...SPOTIFY_DEFAULT_SCOPES] : [] } }),
    async runSpotify(args) { commands.push(args); connected = true; },
  });
  await fixture.submit("/import", "Bring your music");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Import from Spotify");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Connect Spotify");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Spotify is connected.");
  // Sign-in stays inside the room, and one account read checks access right away.
  assert.deepEqual(commands, [["login"], ["account"]]);
  assert.equal(fixture.calls.commits, 0);
  assert.match(fixture.screen(), /Preview my Spotify/u);
  assert.equal(fixture.terminal.stopCount, 0);
  assert.equal(fixture.terminal.startCount, 1);
});

test("Spotify sign-in explains a mismatched app, cancels with Esc, and replaces the Client ID", async (context) => {
  const previousCapabilities = getCapabilities();
  context.after(() => setCapabilities(previousCapabilities));
  setCapabilities({ ...previousCapabilities, hyperlinks: true });
  const commands = [];
  let saved = "a".repeat(32);
  const url = "https://accounts.spotify.com/authorize?client_id=fixture";
  const fixture = await createGuidedImportFixture(context, {
    spotifyStatus: () => ({ client_id_configured: true, state: "not_authenticated" }),
    async runSpotify(args, { signal, stderr } = {}) {
      commands.push(args);
      if (args[0] === "configure") { saved = args[1]; return; }
      // Spotify shows INVALID_CLIENT in the browser and never calls back, so sign-in waits.
      stderr?.write(`Open this URL to authorize Spotify:\n${url}\n`);
      await new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("Spotify authentication was cancelled.")), { once: true }));
    },
  });
  await fixture.submit("/import", "Bring your music");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Import from Spotify");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Change Client ID");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Open the Spotify sign-in page");
  assert.match(fixture.screen(), /INVALID_CLIENT/u);
  assert.ok(fixture.terminal.output.includes(`\x1b]8;;${url}\x1b\\`), "The sign-in link should be one clickable label.");
  assert.equal(fixture.terminal.stopCount, 0);

  fixture.terminal.send("\x1b");
  await fixture.outputIncludes("Sign-in cancelled.");
  fixture.terminal.send("\x1b[B");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Enter your Spotify Client ID");
  const replacement = "b".repeat(32);
  fixture.terminal.send(`\x1b[200~${replacement}\x1b[201~`);
  fixture.terminal.send("\r");
  await fixture.outputIncludes("App saved. Now connect Spotify.");
  assert.equal(saved, replacement);
  assert.deepEqual(commands, [["login"], ["configure", replacement]]);
  assert.equal(fixture.calls.commits, 0);
});

test("Spotify sign-in reports a refused account right away instead of during import", async (context) => {
  const commands = [];
  const fixture = await createGuidedImportFixture(context, {
    spotifyStatus: () => ({ client_id_configured: true, state: "not_authenticated" }),
    async runSpotify(args) {
      commands.push(args);
      if (args[0] === "account") throw Object.assign(new Error("Spotify did not allow this action."), { code: "spotify_action_forbidden" });
    },
  });
  await fixture.submit("/import", "Bring your music");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Import from Spotify");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Connect Spotify");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("User Management");
  assert.deepEqual(commands, [["login"], ["account"]]);
  assert.equal(fixture.calls.commits, 0);
});

test("Spotify setup keeps the client ID after failure and returns to connection before any import", async (context) => {
  let configured = false;
  let failOnce = true;
  const commands = [];
  const clientId = "a".repeat(32);
  const fixture = await createGuidedImportFixture(context, {
    spotifyStatus: () => ({ client_id_configured: configured, state: "not_authenticated" }),
    async runSpotify(args) {
      commands.push(args);
      if (failOnce) { failOnce = false; throw new Error("Fixture could not save app settings."); }
      configured = true;
    },
  });
  await fixture.submit("/import", "Bring your music");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Import from Spotify");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Set up Spotify connection");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Open Spotify Dashboard");
  fixture.terminal.send("\x1b[B");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Client ID");
  fixture.terminal.send(`\x1b[200~${clientId}\x1b[201~`);
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Fixture could not save app settings.");
  assert.match(fixture.screen(), new RegExp(clientId, "u"));
  fixture.terminal.send("\r");
  await fixture.outputIncludes("App saved. Now connect Spotify.");
  assert.deepEqual(commands, [["configure", clientId], ["configure", clientId]]);
  assert.match(fixture.screen(), /Connect Spotify/u);
  assert.equal(fixture.calls.commits, 0);
  assert.equal(fixture.terminal.stopCount, 0);
  assert.deepEqual(fixture.prompts, []);
});

test("Apple selection opens its XML path, saves a library receipt, and refreshes the profile immediately", async (context) => {
  const receipt = { provider: "apple-music-library", library_tracks: 12 };
  const fixture = await createGuidedImportFixture(context, {
    preview: { kind: "library", sourceLabel: "Apple Music library", fileName: "Library.xml", tracks: 12 },
    commit: () => receipt,
  });
  const { terminal, calls } = fixture;
  await fixture.submit("/import", "Bring your music");
  terminal.send("\x1b[B");
  terminal.send("\r");
  await fixture.outputIncludes("Import from Apple Music");
  terminal.send("\r");
  await fixture.outputIncludes("Choose my Library.xml");
  terminal.send("\r");
  await fixture.outputIncludes("Choose your music file");
  assert.match(fixture.screen(), /Apple Music library XML/u);
  terminal.send("/tmp/Library.xml");
  terminal.send("\r");
  await fixture.outputIncludes("Review your Apple Music library");
  assert.match(fixture.screen(), /12 songs/u);
  assert.doesNotMatch(fixture.screen(), /2 plays|Listening time is known/u);
  assert.equal(calls.commits, 0);
  terminal.send("\r");
  await fixture.outputIncludes("Your listening profile");
  assert.deepEqual(calls.refreshReceipt, receipt);
  terminal.send("\x1b");
  await fixture.outputIncludes("Your Apple Music library is in");
  assert.match(fixture.screen(), /no plays were\s+added/u);
  assert.deepEqual(fixture.prompts, []);
});

for (const [provider, moves] of [["youtube_music", 2], ["qq_music", 4], ["netease", 5]]) {
  test(`${provider} selection passes its identity, previews a collection and opens the profile after confirmation`, async (context) => {
    const receipt = { provider, inserted_events: 0, inserted_profile_evidence: 3 };
    const fixture = await createGuidedImportFixture(context, {
      preview: { kind: "collection", sourceLabel: provider, fileName: "Selected music", tracks: 3, listeningEvents: 0, profileEvidence: 3 },
      commit: () => receipt,
    });
    await fixture.submit("/import", "Bring your music");
    for (let index = 0; index < moves; index += 1) fixture.terminal.send("\x1b[B");
    fixture.terminal.send("\r");
    await fixture.outputIncludes(provider === "youtube_music" ? "Import from YouTube Music" : "Paste a playlist share link");
    fixture.terminal.send("\r");
    if (provider === "youtube_music") {
      await fixture.outputIncludes("Choose my Takeout file");
      fixture.terminal.send("\r");
    }
    await fixture.outputIncludes(provider === "youtube_music" ? "Choose your music file" : "Paste your playlist share link");
    const input = provider === "youtube_music" ? "/tmp/music-library-songs.csv" : "https://music.163.com/playlist?id=1234";
    fixture.terminal.send(input); fixture.terminal.send("\r");
    await fixture.outputIncludes("Review this import");
    assert.match(fixture.screen(), /3 songs/u);
    assert.equal(fixture.calls.commits, 0);
    assert.equal(fixture.calls.importOptions.provider, provider);
    assert.equal(fixture.calls.importOptions.signal.aborted, false);
    assert.equal(typeof fixture.calls.importOptions.onProgress, "function");
    fixture.terminal.send("\r");
    await fixture.outputIncludes("Your listening profile");
    assert.deepEqual(fixture.calls.refreshReceipt, receipt);
    fixture.terminal.send("\x1b");
    await fixture.outputIncludes("Your collection is in");
    assert.match(fixture.screen(), /3 saved songs, follows, or\s+playlist entries/u);
    assert.deepEqual(fixture.prompts, []);
  });
}

for (const provider of ["spotify", "apple"]) {
  test(`${provider} history guide opens the correct website, preserves navigation, and exposes the URL if opening fails`, async (context) => {
    const destinations = [];
    const fixture = await createGuidedImportFixture(context, {
      async openImportHelp(destination) { destinations.push(destination); throw new Error("No browser"); },
    });
    const { terminal, calls } = fixture;
    await fixture.submit("/import", "Bring your music");
    if (provider === "apple") terminal.send("\x1b[B");
    terminal.send("\r");
    await fixture.outputIncludes(provider === "apple" ? "Import from Apple Music" : "Import from Spotify");
    terminal.send("\x1b[B");
    terminal.send("\r");
    await fixture.outputIncludes(provider === "apple" ? "Apple Music: past listening history" : "Spotify: past listening history");
    if (provider === "spotify") terminal.send("\x1b[B");
    terminal.send("\r");
    await fixture.outputIncludes("Here's the link:");
    assert.deepEqual(destinations, [provider === "apple" ? "applePrivacy" : "spotify"]);
    assert.match(fixture.screen(), provider === "apple" ? /privacy\.apple\.com/u : /spotify\.com\/account\/privacy/u);
    terminal.output = "";
    terminal.send("\x1b");
    await fixture.outputIncludes(provider === "apple" ? "Import from Apple Music" : "Import from Spotify");
    terminal.send("\x1b");
    await fixture.outputIncludes("Bring your music");
    assert.equal(calls.commits, 0);
    assert.deepEqual(fixture.prompts, []);
  });
}

test("guided import from the command palette keeps a multiline draft when cancelled", async (context) => {
  const fixture = await createGuidedImportFixture(context);
  const { terminal, calls, prompts } = fixture;
  const draft = "A quiet listening thought\nfor the train ride";
  terminal.send(`\x1b[200~${draft}\x1b[201~`);
  terminal.send("\x10");
  await fixture.outputIncludes("Commands");
  terminal.send("import");
  terminal.send("\r");
  await fixture.outputIncludes("Bring your music");
  terminal.output = "";
  terminal.send("\x1b");
  await fixture.outputIncludes("for the train ride");
  assert.match(stripVTControlCharacters(terminal.output), /M O O N D O G/u);
  assert.match(stripVTControlCharacters(terminal.output), /A quiet listening thought/u);
  assert.deepEqual(calls.paths, []);
  assert.equal(calls.commits, 0);
  terminal.send("\r");
  await fixture.outputIncludes("Recorded listening request.");
  assert.deepEqual(prompts, [draft]);
});

test("guided import inspection failure retains the editable path for a corrected retry", async (context) => {
  const fixture = await createGuidedImportFixture(context, {
    async prepareImport(filePath, prepared) {
      if (filePath.endsWith("Missing.zip")) throw new Error("Choose an existing history file.");
      return prepared;
    },
  });
  const { terminal, calls } = fixture;
  await fixture.submit("/import", "Bring your music");
  terminal.send("\r");
  await fixture.outputIncludes("Import from Spotify");
  terminal.send("\x1b[B");
  terminal.send("\r");
  await fixture.outputIncludes("Choose my Spotify ZIP");
  terminal.send("\r");
  await fixture.outputIncludes("Choose your music file");
  terminal.send("/tmp/Missing.zip");
  terminal.send("\r");
  await fixture.outputIncludes("Choose an existing history file.");
  assert.match(fixture.screen(), /\/tmp\/Missing\.zip/u);
  assert.match(fixture.screen(), /Nothing imported/u);
  assert.equal(calls.commits, 0);
  terminal.send("\x05");
  terminal.send("\x15");
  terminal.send("/tmp/Chosen History.zip");
  terminal.send("\r");
  await fixture.outputIncludes("Review this import");
  assert.deepEqual(calls.paths, ["/tmp/Missing.zip", "/tmp/Chosen History.zip"]);
  assert.equal(calls.commits, 0);
});

test("guided import preview cancellation closes the inspected handle without committing", async (context) => {
  const fixture = await createGuidedImportFixture(context);
  const { terminal, calls } = fixture;
  await fixture.submit("/import /tmp/Chosen History.zip", "Review this import");
  assert.match(stripVTControlCharacters(terminal.output), /Nothing is added until you import it/u);
  assert.match(stripVTControlCharacters(terminal.output), /2 plays · 1 track\b/u);
  terminal.output = "";
  terminal.send("\x1b");
  await fixture.outputIncludes("Choose your music file");
  assert.match(fixture.screen(), /\/tmp\/Chosen History\.zip/u);
  assert.equal(calls.closes, 1);
  terminal.send("\x1b");
  await fixture.outputIncludes("Spotify: past listening history");
  terminal.send("\x1b");
  await fixture.outputIncludes("Import from Spotify");
  terminal.send("\x1b");
  await fixture.outputIncludes("Bring your music");
  terminal.send("\x1b");
  await fixture.outputIncludes("Import closed");
  assert.equal(calls.closes, 1);
  assert.equal(calls.commits, 0);
  assert.equal(calls.refreshes, 0);
  assert.deepEqual(fixture.prompts, []);
});

for (const refreshError of [false, true]) {
  test(`guided import confirmation commits once and ${refreshError ? "retains its receipt when refresh fails" : "opens the native Profile immediately"}`, async (context) => {
    let finishCommit;
    const commit = new Promise((resolve) => { finishCommit = resolve; });
    const fixture = await createGuidedImportFixture(context, { commit: () => commit, refreshError });
    const { terminal, calls } = fixture;
    context.after(() => finishCommit({ inserted_events: 2, duplicate_events: 0 }));
    await fixture.submit("/import /tmp/Chosen History.zip", "Review this import");
    terminal.output = "";
    terminal.send("\r");
    terminal.send("\r");
    await fixture.outputIncludes("Saving your history on this machine");
    assert.equal(calls.commits, 1);
    assert.equal(calls.refreshes, 0);
    finishCommit({ inserted_events: 2, duplicate_events: 0 });
    await fixture.outputIncludes(refreshError ? "History saved. The profile needs another try" : "Your listening profile");
    assert.equal(calls.commits, 1);
    assert.equal(calls.closes, 1);
    assert.equal(calls.refreshes, 1);
    assert.equal(calls.profiles, refreshError ? 0 : 1);
    if (!refreshError) {
      assert.match(stripVTControlCharacters(terminal.output), /Imported\./u);
      terminal.output = "";
      terminal.send("\x1b");
      await fixture.outputIncludes("Your history is in");
    }
    const transcript = stripVTControlCharacters(terminal.output);
    assert.match(transcript, /2 new plays\./u);
    assert.match(transcript, /Chosen History\.zip/u);
    if (refreshError) {
      assert.ok(transcript.indexOf("2 new plays") < transcript.indexOf("Your history is saved"));
      assert.match(transcript, /\/reload.*\/taste/su);
      assert.doesNotMatch(transcript, /Not saved\. See the message/u);
      await fixture.submit("/reload", "Reloaded.");
      assert.equal(calls.refreshes, 2, "reload retries the saved import's data refresh");
      await fixture.submit("/taste", "Your listening profile");
      assert.equal(calls.commits, 1, "profile recovery must not repeat the import");
    }
    assert.deepEqual(fixture.prompts, []);
  });
}

for (const [label, receipt, expected] of [
  ["richer replacements", { inserted_events: 2, superseded_events: 2, effective_event_delta: 0 }, "The profile's play count is unchanged."],
  ["new records alongside replacements", { inserted_events: 3, superseded_events: 2, effective_event_delta: 1 }, "The profile has 1 more play."],
  ["a play already counted through another service", { inserted_events: 1, mirrored_events: 1 }, "The profile's play count is unchanged."],
  ["deferred overlap reconciliation", { inserted_events: 0, superseded_events: 1, effective_event_delta: -1, already_imported: true }, "The profile has 1 fewer play after reconciling overlaps."],
  ["new collection evidence from a known history archive", { inserted_events: 0, inserted_profile_evidence: 3, already_imported: true }, "3 saved songs, follows, or playlist entries."],
  ["an unchanged repeat", { inserted_events: 0, duplicate_events: 2, already_imported: true }, "Already up to date. There was nothing new in this one."],
]) {
  test(`guided import receipt explains ${label}`, async (context) => {
    const fixture = await createGuidedImportFixture(context, { commit: async () => receipt });
    await fixture.submit("/import /tmp/Chosen History.zip", "Review this import");
    fixture.terminal.send("\r");
    await fixture.outputIncludes("Your listening profile");
    fixture.terminal.output = "";
    fixture.terminal.send("\x1b");
    await fixture.outputIncludes("Your history is in");
    const transcript = stripVTControlCharacters(fixture.terminal.output);
    assert.ok(transcript.replace(/[│┃]/gu, "").replace(/\s+/gu, " ").includes(expected), transcript);
    if (receipt.superseded_events) {
      assert.doesNotMatch(transcript, /\d+ new plays|Already up to date/u);
      assert.match(transcript, /overlapping records?/u);
    }
    if (receipt.mirrored_events) assert.match(transcript, /already here from another service/u);
    assert.equal(fixture.calls.commits, 1);
    assert.equal(fixture.calls.profiles, 1);
    assert.deepEqual(fixture.prompts, []);
  });
}

test("guided import closes a late inspection handle after shutdown without committing or redrawing", async (context) => {
  let finishInspection;
  const inspection = new Promise((resolve) => { finishInspection = resolve; });
  const fixture = await createGuidedImportFixture(context, { prepareImport: () => inspection });
  const { terminal, calls, prepared } = fixture;
  terminal.send("/import /tmp/Chosen History.zip");
  terminal.send("\r");
  await fixture.outputIncludes("Reading the file");
  assert.equal(calls.paths.length, 1);
  fixture.signalTarget.emit("SIGTERM");
  await fixture.running;
  const stoppedOutput = terminal.output;
  finishInspection(prepared);
  await waitFor(() => calls.closes === 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(calls.commits, 0);
  assert.equal(calls.refreshes, 0);
  assert.equal(terminal.stopCount, 1);
  assert.equal(terminal.output, stoppedOutput);
});

for (const [signal, exitCode] of [
  ["SIGTERM", 143],
  ["SIGHUP", 129],
]) {
  test(`${signal} restores the TUI terminal exactly once`, async () => {
    const terminal = new FakeTerminal();
    const signalTarget = new EventEmitter();
    const runtime = fakeRuntime();
    const running = runMoondogTui({
      application: fakeApplication(),
      runtime,
      terminal,
      signalTarget,
    });

    await waitForStart(terminal);
    await waitFor(() => terminal.output.length > 0);
    const cursorShowsBeforeSignal = terminal.showCursorCount;
    signalTarget.emit(signal);
    await running;
    const stoppedOutput = terminal.output;
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(terminal.startCount, 1);
    assert.equal(terminal.stopCount, 1);
    assert.ok(terminal.hideCursorCount >= 1);
    assert.equal(terminal.showCursorCount - cursorShowsBeforeSignal, 1);
    assert.equal(terminal.output, stoppedOutput, "no rendering may resume after terminal cleanup");
    assert.equal(runtime.abortCount, 1);
    assert.equal(signalTarget.exitCode, exitCode);
    assert.equal(signalTarget.listenerCount("SIGTERM"), 0);
    assert.equal(signalTarget.listenerCount("SIGHUP"), 0);
    assert.equal(signalTarget.listenerCount("uncaughtExceptionMonitor"), 0);
  });
}

test("an uncaught failure monitor restores the TUI without swallowing the failure", async () => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const runtime = fakeRuntime();
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime,
    terminal,
    signalTarget,
  });

  await waitForStart(terminal);
  await waitFor(() => terminal.output.length > 0);
  const cursorShowsBeforeSignal = terminal.showCursorCount;
  signalTarget.emit(
    "uncaughtExceptionMonitor",
    new Error("synthetic failure"),
    "uncaughtException",
  );
  await running;
  const stoppedOutput = terminal.output;
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(terminal.stopCount, 1);
  assert.equal(terminal.showCursorCount - cursorShowsBeforeSignal, 1);
  assert.equal(terminal.output, stoppedOutput, "no rendering may resume after terminal cleanup");
  assert.equal(runtime.abortCount, 1);
  assert.equal(signalTarget.listenerCount("uncaughtException"), 0);
});

test("a startup failure still restores the terminal and removes listeners", async () => {
  class FailingTerminal extends FakeTerminal {
    start(onInput, onResize) {
      super.start(onInput, onResize);
      throw new Error("synthetic start failure");
    }
  }

  const terminal = new FailingTerminal();
  const signalTarget = new EventEmitter();

  await assert.rejects(
    runMoondogTui({
      application: fakeApplication(),
      runtime: fakeRuntime(),
      terminal,
      signalTarget,
    }),
    /synthetic start failure/,
  );

  assert.equal(terminal.startCount, 1);
  assert.equal(terminal.stopCount, 1);
  assert.equal(terminal.showCursorCount, 1);
  assert.equal(signalTarget.listenerCount("SIGTERM"), 0);
  assert.equal(signalTarget.listenerCount("SIGHUP"), 0);
  assert.equal(signalTarget.listenerCount("uncaughtExceptionMonitor"), 0);
});

test("Ctrl+C preserves streamed text and reports cancellation instead of failure", async () => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  let resolvePrompt;
  let resolveStarted;
  const started = new Promise((resolve) => {
    resolveStarted = resolve;
  });
  const runtime = {
    abortCount: 0,
    publicStatus() {
      return {
        state: "configured",
        provider: "faux",
        model: "faux-1",
      };
    },
    async prompt(_text, callbacks) {
      callbacks.onTextDelta("partial answer");
      resolveStarted();
      return await new Promise((resolve) => {
        resolvePrompt = resolve;
      });
    },
    abort() {
      this.abortCount += 1;
      resolvePrompt({ status: "aborted", text: "partial answer" });
    },
    reset() {},
  };
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime,
    terminal,
    signalTarget,
  });

  await waitForStart(terminal);
  terminal.send("hello");
  terminal.send("\r");
  await started;
  terminal.send("\u0003");
  await waitFor(() => terminal.output.includes("Cancelled."));

  assert.equal(runtime.abortCount, 1);
  assert.match(terminal.output, /partial answer/);
  assert.doesNotMatch(terminal.output, /Something went wrong|model couldn't answer/i);

  terminal.send("/quit");
  terminal.send("\r");
  await running;
  assert.equal(terminal.stopCount, 1);
});

test("TUI renders trusted capability labels for tool lifecycle events", async () => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  let replacementCallbackSeen = false;
  let resolvePromptCompleted;
  const promptCompleted = new Promise((resolve) => {
    resolvePromptCompleted = resolve;
  });
  const runtime = {
    publicStatus() {
      return {
        state: "configured",
        provider: "faux",
        model: "faux-1",
      };
    },
    async prompt(_text, callbacks) {
      assert.equal(typeof callbacks.onTextReplace, "function");
      callbacks.onToolStart({
        toolCallId: "tool-1",
        toolName: "PRIVATE_MACHINE_TOOL_NAME",
        capabilityId: "library.search",
        label: "Search your music library",
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      callbacks.onToolEnd({
        toolCallId: "tool-1",
        toolName: "PRIVATE_MACHINE_TOOL_NAME",
        capabilityId: "library.search",
        label: "Search your music library",
        isError: false,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      callbacks.onToolStart({
        toolCallId: "tool-2",
        toolName: "PRIVATE_SECOND_TOOL_NAME",
        capabilityId: "profile.explain",
        label: "Look at why it's in your profile",
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      callbacks.onToolEnd({
        toolCallId: "tool-2",
        toolName: "PRIVATE_SECOND_TOOL_NAME",
        capabilityId: "profile.explain",
        label: "Look at why it's in your profile",
        isError: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      callbacks.onTextDelta("Untrusted preview.");
      callbacks.onTextReplace("Grounded result.");
      replacementCallbackSeen = true;
      return await new Promise((resolve) => {
        setImmediate(() => {
          resolve({ status: "completed", text: "Grounded result." });
          setImmediate(resolvePromptCompleted);
        });
      });
    },
    abort() {},
    reset() {},
  };
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime,
    terminal,
    signalTarget,
  });

  await waitForStart(terminal);
  terminal.send("plan from my library");
  terminal.send("\r");
  await promptCompleted;
  await waitFor(() => stripVTControlCharacters(terminal.output).includes("1 done, 1 didn't work"));

  assert.equal(replacementCallbackSeen, true);
  assert.match(terminal.output, /Search your music library\.\.\./);
  assert.match(terminal.output, new RegExp(HOST));
  assert.match(terminal.output, /Look at why it's in your profile\.\.\./);
  assert.match(terminal.output, /Look at why it's in your profile didn't work/);
  assert.match(stripVTControlCharacters(terminal.output), /1 done, 1 didn't work/);
  assert.doesNotMatch(
    terminal.output,
    /PRIVATE_MACHINE_TOOL_NAME|PRIVATE_SECOND_TOOL_NAME/,
  );

  terminal.send("/quit");
  terminal.send("\r");
  await running;
});

test("TUI reports a model failure and accepts the next prompt", async () => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  let promptCount = 0;
  const runtime = {
    publicStatus() {
      return {
        state: "configured",
        provider: "faux",
        model: "faux-1",
      };
    },
    async prompt(_text, callbacks) {
      promptCount += 1;
      if (promptCount === 1) {
        throw new Error("Synthetic provider outage.");
      }
      callbacks.onTextDelta("Recovered response.");
      return { status: "completed", text: "Recovered response." };
    },
    abort() {},
    reset() {},
  };
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime,
    terminal,
    signalTarget,
  });

  await waitForStart(terminal);
  terminal.send("first prompt");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("The model couldn't answer."));
  assert.match(terminal.output, /Something went wrong: Synthetic provider outage/);

  terminal.send("second prompt");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Recovered response."));
  assert.equal(promptCount, 2);

  terminal.send("/quit");
  terminal.send("\r");
  await running;
});

for (const toolsExecuted of [false, true]) {
  test(`TUI makes a connection failure recoverable after tools=${toolsExecuted}`, async (context) => {
    const terminal = new FakeTerminal();
    const signalTarget = new EventEmitter();
    const prompts = [];
    let failureReady;
    const failedPrompt = new Promise((resolve) => { failureReady = resolve; });
    const runtime = {
      ...configuredFakeRuntime(prompts),
      async prompt(text, callbacks) {
        prompts.push(text);
        if (prompts.length > 1) {
          callbacks.onTextDelta("Recovered response.");
          return { status: "completed", text: "Recovered response." };
        }
        if (toolsExecuted) {
          const tool = { label: "Control Spotify playback", capabilityId: "spotify.player.control" };
          callbacks.onToolStart(tool);
          callbacks.onToolEnd(tool);
        }
        callbacks.onModelRetry?.({ attempt: 1, maxRetries: 2 });
        await new Promise((resolve) => setTimeout(resolve, 20));
        failureReady();
        throw Object.assign(new Error("Could not reach the model provider (ECONNRESET)."), {
          code: "model_connection_failed",
          toolsExecuted,
        });
      },
    };
    const running = runMoondogTui({ application: fakeApplication(), runtime, terminal, signalTarget });
    context.after(async () => {
      signalTarget.emit("SIGTERM");
      await running;
    });

    await waitForStart(terminal);
    terminal.send("Tell me about this song.");
    terminal.send("\r");
    await failedPrompt;
    const reason = toolsExecuted ? /The connection to the model\s+dropped\./u : /Couldn't reach the model\./u;
    await waitFor(() => reason.test(stripVTControlCharacters(terminal.output)));
    const output = stripVTControlCharacters(terminal.output);
    assert.match(output, /Trying again \(1\/2\)/u);
    assert.doesNotMatch(output, /ECONNRESET|Something went wrong:|The model couldn't answer/u);
    assert.equal(prompts.length, 1);
    if (toolsExecuted) {
      assert.match(output, /Check what happened/u);
      assert.doesNotMatch(output, /bring your message\s+back/u);
      terminal.send("Check the current state.");
    } else {
      assert.match(output, /bring your message\s+back/u);
      terminal.send("\u001b[A");
    }
    terminal.send("\r");
    await waitFor(() => terminal.output.includes("Recovered response."));
    assert.deepEqual(prompts, [
      "Tell me about this song.",
      toolsExecuted ? "Check the current state." : "Tell me about this song.",
    ]);
  });
}

test("TUI says a request may be partly done when the model refuses after a tool ran", async (context) => {
  for (const toolsExecuted of [false, true]) {
    const terminal = new FakeTerminal();
    const signalTarget = new EventEmitter();
    const runtime = { ...configuredFakeRuntime([]), async prompt() {
      throw Object.assign(new Error("You've used today's allowance."), { code: "moondog_daily_allowance_used", toolsExecuted });
    } };
    const running = runMoondogTui({ application: fakeApplication(), runtime, terminal, signalTarget });
    context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
    await waitForStart(terminal);
    terminal.send("Save this playlist.");
    terminal.send("\r");
    await waitFor(() => terminal.output.includes("The model couldn't answer."));
    assert.equal(/may already be done/u.test(stripVTControlCharacters(terminal.output)), toolsExecuted);
  }
});

test("TUI can select a Pi model and use the rebuilt runtime", async () => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  let selected;
  let promptCount = 0;
  const configuredRuntime = {
    publicStatus() {
      return {
        state: "configured",
        provider: selected.provider,
        model: selected.model,
      };
    },
    async prompt(_text, callbacks) {
      promptCount += 1;
      callbacks.onTextDelta("Selected model response.");
      return { status: "completed", text: "Selected model response." };
    },
    abort() {},
    reset() {},
  };
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime: fakeRuntime(),
    terminal,
    signalTarget,
    providers: () => [
      { id: "openai-codex", name: "OpenAI Codex", modelCount: 1 },
    ],
    models: () => [
      {
        id: "gpt-5.6-terra",
        name: "GPT-5.6 Terra",
        reasoning: true,
      },
    ],
    async rebuildRuntime(selection) {
      selected = selection;
      return configuredRuntime;
    },
  });

  await waitForStart(terminal);
  terminal.send("/model");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Choose a model provider"));
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Choose a model for openai-codex"));
  terminal.output = "";
  terminal.send("\x1b");
  await waitFor(() => terminal.output.includes("Choose a model provider"));
  assert.equal(selected, undefined, "returning to providers must not rebuild the runtime");
  terminal.output = "";
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Choose a model for openai-codex"));
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Model ready."));

  assert.deepEqual(selected, {
    provider: "openai-codex",
    model: "gpt-5.6-terra",
  });
  const selectedModelOutput = stripVTControlCharacters(terminal.output);
  assert.match(selectedModelOutput, /openai-codex \/ gpt-5\.6-terra/u);
  assert.match(selectedModelOutput, /Now talking through openai-codex\/gpt-5\.6-terra/u);

  terminal.send("hello selected model");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Selected model response."));
  assert.equal(promptCount, 1);

  terminal.send("/quit");
  terminal.send("\r");
  await running;
});

test("TUI can sign in to OpenAI with ChatGPT and resume with reloaded authentication", async () => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  let authCount = 0;
  let asked = null;
  const configuredRuntime = {
    publicStatus() {
      return {
        state: "configured",
        provider: "openai",
        model: "gpt-5.6-terra",
      };
    },
    abort() {},
    reset() {},
  };
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime: fakeRuntime(),
    terminal,
    signalTarget,
    async runAuth(provider, options) {
      authCount += 1;
      asked = { provider, ...options };
    },
    async rebuildRuntime() {
      return configuredRuntime;
    },
  });

  await waitForStart(terminal);
  terminal.send("/auth openai");
  terminal.send("\r");
  // OpenAI asks which way in; the ChatGPT subscription comes first.
  await waitFor(() => terminal.output.includes("How do you want to use OpenAI?"));
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Signed in."));

  assert.equal(authCount, 1);
  assert.deepEqual(asked, { provider: "openai", chatgpt: true });
  assert.equal(terminal.startCount, 2);
  assert.equal(terminal.stopCount, 1);
  assert.match(terminal.output, /openai\/gpt-5\.6-terra/u);

  terminal.send("/quit");
  terminal.send("\r");
  await running;
  assert.equal(terminal.stopCount, 2);
});

test("/endpoint lists endpoints, and adds one on the paused terminal so /model offers it", async () => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const calls = [];
  let refreshed = 0;
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime: fakeRuntime(),
    terminal,
    signalTarget,
    async runEndpoint(args) {
      calls.push(args);
      return args[0] === "list" ? [] : { id: "endpoint-home", name: "Home server", models: ["house-model"] };
    },
    async refreshEndpoints() { refreshed += 1; },
  });

  await waitForStart(terminal);
  terminal.send("/endpoint");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("No endpoints yet"));
  terminal.send("/endpoint add");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Saved Home server"));
  assert.deepEqual(calls, [["list"], ["add"]]);
  assert.equal(refreshed, 1);
  assert.equal(terminal.stopCount, 1, "the terminal pauses for the hidden key");

  terminal.send("/quit");
  terminal.send("\r");
  await running;
});

for (const [command, code, said] of [["/auth deepseek", "auth_login_cancelled", "Sign-in cancelled."], ["/spotify login", "spotify_auth_aborted", "Sign-in cancelled."],
  ["/endpoint add", "endpoint_cancelled", "Cancelled."]]) {
  test(`${command} redraws immediately and says it was cancelled`, async (context) => {
    const terminal = new FakeTerminal();
    const signalTarget = new EventEmitter();
    let cancelLogin;
    const login = new Promise((resolve, reject) => { cancelLogin = reject; });
    const running = runMoondogTui({
      application: fakeApplication(), runtime: fakeRuntime(), terminal, signalTarget,
      runAuth: () => login,
      runSpotify: () => login,
      runEndpoint: () => login,
      environment: { TERM: "xterm-256color", MOONDOG_MOTION: "off" },
    });
    context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
    await waitFor(() => terminal.output.includes("New conversation"));
    terminal.send(command);
    terminal.send("\r");
    await waitFor(() => terminal.stopCount === 1);
    // A real login waits outside the TUI while its queued render is cancelled.
    await new Promise((resolve) => setTimeout(resolve, 30));
    terminal.output = "";
    cancelLogin(Object.assign(new Error("Fixture login was cancelled."), { code }));
    await waitFor(() => terminal.output.includes(said));
    assert.equal(terminal.startCount, 2);
    assert.match(terminal.output, /Cancelled\./u);
    assert.equal(terminal.output.includes("Sign-in cancelled."), said === "Sign-in cancelled.");
    assert.doesNotMatch(terminal.output, /didn't work/u, "a cancel the listener chose is not a failure");
    terminal.send("/help");
    terminal.send("\r");
    await waitFor(() => terminal.output.includes("Type / to browse every command"));
  });
}

test("TUI connects the selected API provider and keeps that model through authentication", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const selections = [];
  const authProviders = [];
  let connected = false;
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime: fakeRuntime(),
    terminal,
    signalTarget,
    providers: () => [{ id: "deepseek", name: "DeepSeek", modelCount: 1 }],
    models: () => [{ id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }],
    async runAuth(provider) { authProviders.push(provider); connected = true; },
    async rebuildRuntime(selection) {
      selections.push(selection);
      return {
        ...fakeRuntime(),
        publicStatus: () => ({
          state: connected ? "configured" : "offline",
          reason: connected ? undefined : "provider_authentication_required",
          provider: selection.provider,
          model: selection.model,
        }),
      };
    },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  terminal.send("/model deepseek deepseek-v4-flash");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Model saved, not connected yet."));
  assert.match(stripVTControlCharacters(terminal.output), /auth\s+deepseek/);
  terminal.send("/auth");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Signed in."));
  assert.deepEqual(authProviders, ["deepseek"]);
  assert.deepEqual(selections, [
    { provider: "deepseek", model: "deepseek-v4-flash" },
    { provider: "deepseek", model: "deepseek-v4-flash" },
  ]);
  assert.equal(terminal.stopCount, 1);
  assert.equal(terminal.startCount, 2);
});

test("TUI offers API providers before any model is selected", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const authProviders = [];
  const running = runMoondogTui({
    application: fakeApplication(), runtime: fakeRuntime(), terminal,
    signalTarget,
    providers: () => [{ id: "moonshotai", name: "Moonshot AI (Kimi)", modelCount: 1 }],
    async runAuth(provider) { authProviders.push(provider); },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  terminal.send("/auth"); terminal.send("\r");
  await waitFor(() => stripVTControlCharacters(terminal.output).includes("Sign in to a model or web search service"));
  assert.match(stripVTControlCharacters(terminal.output), /Moonshot AI \(Kimi\)/);
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Signed in."));
  assert.deepEqual(authProviders, ["moonshotai"]);
});

test("TUI can authorize Spotify and reload Spotify agent tools", async () => {
  const terminal = new FakeTerminal();
  // In a conversation, only a window this wide has room for Spotify in the header.
  terminal.columns = 120;
  const signalTarget = new EventEmitter();
  const calls = [];
  let spotifyReady = false;
  const application = {
    async sourceStatus() {
      return { state: "missing", latest: null };
    },
    spotifyReady() {
      return spotifyReady;
    },
    spotifyStatus() {
      return {
        provider: "spotify",
        state: spotifyReady ? "ready" : "not_authenticated",
      };
    },
  };
  const configuredRuntime = {
    publicStatus() {
      return {
        state: "configured",
        provider: "openai-codex",
        model: "gpt-5.6-terra",
        external_effects: spotifyReady ? "spotify_control" : "disabled",
      };
    },
    abort() {},
    reset() {},
  };
  const running = runMoondogTui({
    application,
    runtime: fakeRuntime(),
    terminal,
    signalTarget,
    async runSpotify(args) {
      calls.push(args);
      spotifyReady = true;
      return "Spotify authorization: stored";
    },
    async rebuildRuntime() {
      return configuredRuntime;
    },
  });

  await waitForStart(terminal);
  terminal.send("/spotify login client_id_12345678");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Spotify login: done."));

  assert.deepEqual(calls, [["login", "client_id_12345678"]]);
  assert.equal(terminal.startCount, 2);
  assert.equal(terminal.stopCount, 1);
  assert.match(terminal.output, /Spotify connected/u);
  assert.equal(configuredRuntime.publicStatus().external_effects, "spotify_control");

  terminal.send("/quit");
  terminal.send("\r");
  await running;
});

test("TUI web commands work without a model and Ctrl+C cancels only the local request", async (context) => {
  const terminal = new FakeTerminal();
  const runtime = fakeRuntime();
  let received;
  let webSignal;
  const running = runMoondogTui({
    application: fakeApplication(), runtime, terminal, signalTarget: new EventEmitter(),
    runWeb: async (args, { signal }) => {
      received = args;
      if (args[0] === "status") return "Codex web research: configured.";
      webSignal = signal;
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("Web research cancelled.")), { once: true }));
    },
  });
  await waitForStart(terminal);
  context.after(async () => { terminal.send("\u0003"); terminal.send("\u0003"); });
  terminal.send('/web search "Artist interview"');
  terminal.send("\r");
  await waitFor(() => webSignal !== undefined);
  assert.deepEqual(received, ["search", "Artist interview"]);
  terminal.send("\u0003");
  await waitFor(() => terminal.output.includes("Stopped the lookup."));
  assert.equal(webSignal.aborted, true);
  assert.equal(runtime.abortCount, 0);
  terminal.send('/web status');
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Codex web research: configured."));
  terminal.send('/quit');
  terminal.send("\r");
  await running;
  assert.equal(terminal.stopCount, 1);
});


test("personal home lyrics load without waiting for network, survive redraws, and stop fetching on exit", async (context) => {
  const terminal = new FakeTerminal();
  terminal.columns = 120;
  const signalTarget = new EventEmitter();
  const track = { title: "Fixture song", artist: "Fixture artist" };
  let selections = 0;
  let aborted = false;
  let ready = false;
  let makeAvailable;
  const line = "A small fixture room with a blue ceiling";
  const application = { ...fakeApplication(), async getLyricSeeds() { return { subjectId: "fixture", tracks: [track] }; } };
  const { lyricTrackKey } = await import("../../src/core/lyric-profile.mjs");
  const lyrics = {
    selectHome() { selections++; return ready ? { text: line, trackKey: lyricTrackKey(track) } : null; },
    async refresh(seeds, { signal, onUpdate }) {
      await new Promise((resolve) => {
        makeAvailable = () => { ready = true; onUpdate(); };
        signal.addEventListener("abort", () => { aborted = true; resolve(); }, { once: true });
      });
    },
  };
  const running = runMoondogTui({ application, runtime: fakeRuntime(), terminal, signalTarget, lyrics });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  await waitFor(() => makeAvailable);
  assert.equal(ready, false, "the terminal starts while the fetch is still pending");
  makeAvailable();
  await waitFor(() => terminal.output.includes(line));
  const count = selections;
  terminal.send("/home");
  terminal.send("\r");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(selections, count, "returning home must not pick another lyric");
  signalTarget.emit("SIGTERM");
  await running;
  assert.equal(aborted, true);
  assert.equal(terminal.stopCount, 1);
});

test("the idle home rotates cached lyrics without another fetch and freezes selection while typing", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const track = { title: "Fixture song", artist: "Fixture artist" };
  const { lyricTrackKey } = await import("../../src/core/lyric-profile.mjs");
  const lines = ["Blue test room", "Quiet test window", "New test morning"];
  let selections = 0;
  let refreshes = 0;
  context.mock.timers.enable({ apis: ["setInterval"] });
  const render = context.mock.method(RecordSleeve.prototype, "render");
  const running = runMoondogTui({
    application: { ...fakeApplication(), async getLyricSeeds() { return { subjectId: "one", tracks: [track] }; } },
    runtime: fakeRuntime(), terminal, signalTarget,
    environment: { TERM: "xterm-256color", MOONDOG_MOTION: "on" },
    lyrics: {
      selectHome() { return { text: lines[selections++ % lines.length], trackKey: lyricTrackKey(track) }; },
      async refresh() { refreshes++; },
    },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  await waitFor(() => terminal.output.includes(lines[0]));
  const advanceToLine = async (line) => {
    // Advance animation time explicitly, letting Pi paint each group of frames.
    // A busy CI worker must not have to squeeze a whole passage into one second.
    for (let step = 0; step < 40 && !terminal.output.includes(line); step++) {
      context.mock.timers.tick(125 * 4);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(terminal.output.includes(line), "the next cached lyric must visibly enter the viewport");
  };
  await advanceToLine(lines[1]);
  await advanceToLine(lines[2]);
  assert.equal(refreshes, 1, "each new line uses the cache without another network refresh");
  terminal.send("A listening draft");
  await new Promise((resolve) => setTimeout(resolve, 30));
  const count = selections;
  const renders = render.mock.callCount();
  context.mock.timers.tick(30_000);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(selections, count);
  assert.equal(render.mock.callCount(), renders);
});

test("record sleeve wraps original-language lyrics without overflowing narrow terminals", () => {
  const environment = { TERM: "xterm-256color", MOONDOG_MOTION: "off" };
  const theme = createMoondogTheme({ environment });
  const terminal = new FakeTerminal();
  // A tall, narrow terminal stacks the record above the copy, which keeps room for the note.
  terminal.rows = 40;
  const sleeve = new RecordSleeve({ terminal, environment, getTheme: () => theme });
  const line = "这是一段用于检查终端换行的原创测试文字，保留中文标点。";
  sleeve.setLyric(line);
  const rendered = sleeve.render(52);
  assert.ok(rendered.every((row) => visibleWidth(row) === 52));
  const text = stripVTControlCharacters(rendered.join("\n"));
  for (const character of line) assert.ok(text.includes(character));
});

test("home lyrics scroll left, loop intact, and clip wide graphemes without shifting other content", () => {
  const environment = { TERM: "xterm-256color", MOONDOG_ART: "off" };
  const theme = createMoondogTheme({ environment });
  const terminal = new FakeTerminal();
  terminal.rows = 24;
  let motionEnabled = true;
  const sleeve = new RecordSleeve({ terminal, environment, getTheme: () => theme, getState: () => ({ motionEnabled }), getNextLyric: () => line });
  const line = "夜色里 e\u0301 👩🏽‍🚀 音乐慢慢经过，沿着窗边继续向前。";
  sleeve.setLyric(line);
  const frame = () => sleeve.render(32).map(stripVTControlCharacters);
  const opening = frame();
  const lyricRow = opening.findIndex((row) => row.includes("夜色里"));
  assert.ok(lyricRow >= 0);
  for (let tick = 0; tick < 12; tick++) sleeve.advance();
  assert.deepEqual(frame(), opening, "the opening gives the reader a short pause");
  sleeve.advance();
  assert.ok(frame()[lyricRow].startsWith("  夜色里"), "the opening quote moves off the left edge first");
  sleeve.advance();
  assert.ok(frame()[lyricRow].startsWith("   色里"), "a clipped wide character leaves its remaining cell empty");
  const frames = [frame()];
  for (let tick = 0; tick < 130; tick++) {
    sleeve.advance();
    frames.push(frame());
  }
  for (const rows of frames) {
    assert.ok(rows.every((row) => visibleWidth(row) === 32));
    assert.deepEqual(rows.filter((_, index) => index !== lyricRow), opening.filter((_, index) => index !== lyricRow));
  }
  const passage = frames.map((rows) => rows[lyricRow]).join("\n");
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line)) {
    assert.ok(passage.includes(segment), `the complete grapheme ${segment} must pass through the viewport`);
  }
  assert.ok(frames.some((rows) => rows[lyricRow] === opening[lyricRow]), "the complete line loops without rerolling");
  motionEnabled = false;
  const still = frame();
  for (let tick = 0; tick < 20; tick++) sleeve.advance();
  assert.deepEqual(frame(), still, "motion off restores static wrapped lyrics");
  for (const character of line) assert.ok(still.join("\n").includes(character));
});

test("the next lyric waits until the current line exits, enters from the right, and fallback notes also rotate", () => {
  const environment = { TERM: "xterm-256color", MOONDOG_ART: "off" };
  const terminal = new FakeTerminal();
  const theme = createMoondogTheme({ environment });
  let calls = 0;
  const sleeve = new RecordSleeve({ terminal, environment, getTheme: () => theme,
    getNextLyric: () => { calls++; return "Another fixture line"; },
  });
  sleeve.setLyric("First fixture line");
  const frame = () => sleeve.render(40).map(stripVTControlCharacters);
  frame();
  for (let tick = 0; tick < 12 + visibleWidth('"First fixture line"') + 7; tick++) { sleeve.advance(); frame(); }
  assert.equal(calls, 0, "the current line finishes and leaves a gap before selection");
  sleeve.advance();
  assert.equal(calls, 1);
  assert.equal(sleeve.sleeveNote, "Another fixture line");
  assert.equal(sleeve.lyricPosition, 38, "the next line starts beyond the right edge");
  frame();
  sleeve.advance();
  assert.ok(frame().some((row) => row.endsWith('"')), "the opening quote enters from the right");
  assert.equal(calls, 1, "redraws do not select additional lines");

  const fallback = new RecordSleeve({ terminal, environment, getTheme: () => theme, random: () => 0 });
  const initial = fallback.sleeveNote;
  for (let tick = 0; tick < 100; tick++) { fallback.render(40); fallback.advance(); }
  assert.notEqual(fallback.sleeveNote, initial, "an empty lyric library still rotates the default pool");
});

test("record sleeve uses terminal characters and fits the opening at every supported terminal size", () => {
  const previous = getCapabilities();
  const environment = { TERM: "xterm-256color", COLORTERM: "truecolor" };
  const theme = createMoondogTheme({ mode: "paper", environment });
  const terminal = new FakeTerminal();
  try {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
    const sleeve = new RecordSleeve({ terminal, getTheme: () => theme, environment });
    assert.match(sleeve.render(80).join("\n"), /[\u2801-\u28ff]/u, "the default opening uses Braille art");
    for (const mode of ["auto", "braille", "ascii", "text", "off"]) {
      sleeve.setArtMode(mode);
      for (const [columns, rows] of [[120, 40], [116, 35], [100, 38], [80, 24], [40, 18], [32, 12]]) {
        terminal.columns = columns;
        terminal.rows = rows;
        const lines = sleeve.render(columns);
        const rendered = lines.join("\n");
        const chromeRows = rows >= 20 ? 7 : 6;
        assert.equal(lines.length + chromeRows, rows, `${mode} ${columns}x${rows} opening must fill the viewport with input and footer at the bottom`);
        for (const line of lines) {
          assert.equal(typeof line, "string");
          assert.ok(visibleWidth(line) <= columns, `${mode} ${columns}x${rows} line must fit the terminal`);
        }
        assert.doesNotMatch(rendered, /\x1b_G|\x1b\]1337;File|\x1bP[\d;?]*q|\[Image:/u);
        if (["ascii", "text", "off"].includes(mode)) {
          assert.doesNotMatch(rendered, /[\u2800-\u28ff]/u, `${mode} must not contain Braille`);
        }
        if (columns >= 80 && mode !== "off") {
          assert.match(stripVTControlCharacters(rendered), ["ascii", "text"].includes(mode) ? /[._/\\|()#*+=:-]{3}/u : /[\u2801-\u28ff]/u);
        }
      }
    }
    assert.equal(terminal.output, "", "character art must not write an image or deletion payload directly to the terminal");
  } finally { setCapabilities(previous); }
});

test("the record stays round when the terminal reports taller cells", () => {
  const previous = getCellDimensions();
  const environment = { TERM: "xterm-256color", COLORTERM: "truecolor", MOONDOG_MOTION: "off" };
  const theme = createMoondogTheme({ mode: "charcoal", environment });
  const terminal = new FakeTerminal();
  terminal.rows = 34;
  const sleeve = new RecordSleeve({ terminal, getTheme: () => theme, environment });
  const inkedRows = () => sleeve.render(100).filter((row) => /[\u2801-\u28ff]/u.test(row)).length;
  try {
    setCellDimensions({ widthPx: 9, heightPx: 18 });
    const square = inkedRows();
    // Pi invalidates the tree when the cell-size reply arrives; the sleeve redraws from it.
    setCellDimensions({ widthPx: 9, heightPx: 20 });
    sleeve.invalidate();
    assert.ok(inkedRows() < square, "taller cells need fewer rows for the same round record");
  } finally { setCellDimensions(previous); }
});

test("the actual home viewport stays filled through resize and multiline draft reflow", async (context) => {
  const terminal = new FakeTerminal();
  terminal.columns = 116;
  terminal.rows = 35;
  const signalTarget = new EventEmitter();
  const prompts = [];
  const frames = [];
  const doRender = TuiAltScreen.prototype.doRender;
  context.mock.method(TuiAltScreen.prototype, "doRender", function () {
    doRender.call(this);
    frames.push(this.captureRenderState());
  });
  const running = runMoondogTui({
    application: fakeApplication(), runtime: configuredFakeRuntime(prompts), terminal, signalTarget,
    environment: { TERM: "xterm-256color", COLORTERM: "truecolor", MOONDOG_ART: "braille", MOONDOG_MOTION: "off" },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  const nextFrame = async (action = () => {}) => {
    const before = frames.length;
    action();
    for (let attempt = 0; attempt < 50 && frames.length === before; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.ok(frames.length > before, "the terminal must render the changed viewport");
    return frames.at(-1);
  };
  const assertViewport = (frame, hasDraft = false) => {
    assert.equal(frame.previousWidth, terminal.columns);
    assert.equal(frame.previousHeight, terminal.rows);
    assert.equal(frame.previousLines.length, terminal.rows, "home must paint every viewport row");
    assert.equal(frame.previousViewportTop, 0, "home keeps the header on the fixed screen");
    const lines = frame.previousLines.map(stripVTControlCharacters);
    assert.match(lines[0], /^ MOONDOG/u);
    assert.match(lines[terminal.columns >= 72 ? 0 : 1], /faux-1/u);
    assert.match(lines.at(-1), hasDraft ? /enter send|commands/u : /tab explore|\/resume history/u);
    assert.ok(lines.some((line) => line.includes(" YOU ")), "the input border must remain visible");
    const footerRows = terminal.rows >= 20 ? 2 : 1;
    assert.ok(frame.hardwareCursorRow >= 2 && frame.hardwareCursorRow < terminal.rows - footerRows, "the draft cursor must remain above the footer");
    for (const line of frame.previousLines) assert.equal(visibleWidth(line), terminal.columns);
  };
  const resize = (columns, rows) => nextFrame(() => {
    terminal.columns = columns;
    terminal.rows = rows;
    terminal.onResize();
  });

  await waitForStart(terminal);
  const firstFrame = frames.length ? frames.at(-1) : await nextFrame();
  assertViewport(firstFrame);
  assertViewport(await resize(40, 18));
  const draft = "First listening thought\nA second thought about quiet music and slow rhythms";
  assertViewport(await nextFrame(() => terminal.send(`\x1b[200~${draft}\x1b[201~`)), true);
  assertViewport(await resize(32, 12), true);
  const expanded = await resize(120, 40);
  assertViewport(expanded, true);
  const expandedText = expanded.previousLines.map(stripVTControlCharacters).join("\n");
  for (const line of draft.split("\n")) assert.ok(expandedText.includes(line), "the complete draft must survive resize and reflow");
  assert.deepEqual(prompts, []);
  terminal.send("\r");
  await waitFor(() => prompts.length === 1);
  assert.deepEqual(prompts, [draft]);
});

for (const environment of [{ TERM: "xterm-256color", NO_COLOR: "" }, { TERM: "dumb" }]) {
  test(`record sleeve retains monochrome character art with ${environment.TERM === "dumb" ? "TERM=dumb" : "NO_COLOR"}`, () => {
    const theme = createMoondogTheme({ environment });
    const terminal = new FakeTerminal();
    const sleeve = new RecordSleeve({ terminal, getTheme: () => theme, environment });
    const rendered = sleeve.render(terminal.columns).join("\n");
    assert.doesNotMatch(rendered, /\x1b\[[\d;]*m|\x1b_G|\x1b\]1337;File|\x1bP[\d;?]*q|\[Image:/u);
    if (environment.TERM === "dumb") {
      assert.doesNotMatch(rendered, /[\u2800-\u28ff]/u);
      assert.match(rendered, /[._/\\|()#*+=:-]{3}/u);
    } else {
      assert.match(rendered, /[\u2801-\u28ff]/u, "NO_COLOR must retain the drawing without color");
    }
  });
}

test("plain terminal styling preserves Pi's cursor marker", () => {
  const theme = createMoondogTheme({ environment: { NO_COLOR: "" } });
  const line = paintLine(` ${CURSOR_MARKER}\x1b[7m \x1b[0m`, 40, theme);
  assert.ok(line.includes(CURSOR_MARKER));
  assert.equal(visibleWidth(line), 40);
  assert.doesNotMatch(line, /\x1b\[[\d;]*m/u);
});

test("home, appearance controls, and the import guide never call a model or discard conversation", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  let modelCalls = 0;
  const runtime = { ...fakeRuntime(), async prompt() { modelCalls += 1; } };
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime, terminal, signalTarget,
    environment: { TERM: "xterm-256color", COLORTERM: "truecolor", MOONDOG_ART: "text", MOONDOG_MOTION: "off" },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  const submit = async (command, expected) => {
    terminal.output = "";
    terminal.send(command);
    terminal.send("\r");
    for (let attempt = 0; attempt < 100 && !terminal.output.includes(expected); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(terminal.output.includes(expected), terminal.output);
  };
  await submit("/help", "Your profile works without a model.");
  await submit("/home", "M O O N D O G");
  await submit("/theme paper", "Paper theme,");
  await submit("/theme charcoal", "Charcoal theme,");
  await submit("/import", "Bring your music");
  assert.match(terminal.output, /Apple Music/u);
  assert.doesNotMatch(terminal.output, /spotify import-history/u);
  terminal.output = "";
  terminal.send("\x1b");
  await waitFor(() => terminal.output.includes("M O O N D O G"));
  await submit("/theme nonexistent", "Use /theme");
  assert.match(terminal.output, /Your profile works without a model/u);
  assert.equal(modelCalls, 0);
});

test("/language switches and saves the reply language without a model call", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const saved = [];
  const application = { ...fakeApplication(), locale: "en" };
  const running = runMoondogTui({
    application, runtime: fakeRuntime(), terminal, signalTarget, saveLanguage: async locale => { saved.push(locale); },
    environment: { TERM: "xterm-256color", MOONDOG_ART: "text", MOONDOG_MOTION: "off" },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  terminal.output = "";
  terminal.send("/language español");
  terminal.send("\r");
  await waitFor(() => stripVTControlCharacters(terminal.output).includes("Español: las respuestas lo usan"));
  assert.equal(application.locale, "es");
  assert.deepEqual(saved, ["es"]);
  terminal.output = "";
  terminal.send("/language klingon");
  terminal.send("\r");
  await waitFor(() => stripVTControlCharacters(terminal.output).includes("Usa /language"));
  assert.equal(application.locale, "es");
});

test("a reply that breaks after something happened says what happened and why it stopped", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const receipt = "The reply was interrupted.\n\n- Wind of Change";
  let frame;
  const doRender = TuiAltScreen.prototype.doRender;
  context.mock.method(TuiAltScreen.prototype, "doRender", function () {
    doRender.call(this);
    frame = this.captureRenderState();
  });
  const screen = () => frame?.previousLines.map(stripVTControlCharacters).join(" ").replace(/\s+/gu, " ") ?? "";
  let result;
  const running = runMoondogTui({
    application: { ...fakeApplication(), locale: "en" }, terminal, signalTarget,
    runtime: { ...configuredFakeRuntime([]), prompt: async () => ({ status: "interrupted", text: receipt, ...result }) },
    environment: { TERM: "xterm-256color", MOONDOG_ART: "ascii", MOONDOG_MOTION: "off", MOONDOG_LANGUAGE: "en" },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  const breaks = async (value, expected) => {
    result = value;
    terminal.send("play it");
    terminal.send("\r");
    await waitFor(() => screen().includes(expected));
    for (const words of ["Wind of Change", "Response interrupted. What already happened is shown."]) assert.ok(screen().includes(words), words);
  };
  await breaks({ refusal: { code: "moondog_daily_allowance_used", message: "raw words" } }, "You've used today's Moondog allowance.");
  await breaks({ refusal: { code: "moondog_new_reason", message: "A reason with no words here yet." } }, "A reason with no words here yet.");
  await breaks({ connectionFailed: true }, "The connection to the model dropped.");
});

test("a reply whose connection breaks keeps its words in the terminal, and holds what waits until one ends well", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  let frame;
  const doRender = TuiAltScreen.prototype.doRender;
  context.mock.method(TuiAltScreen.prototype, "doRender", function () {
    doRender.call(this);
    frame = this.captureRenderState();
  });
  const screen = () => frame?.previousLines.map(stripVTControlCharacters).join(" ").replace(/\s+/gu, " ") ?? "";
  const prompts = [];
  const cut = Promise.withResolvers();
  const running = runMoondogTui({
    application: { ...fakeApplication(), locale: "en" }, terminal, signalTarget,
    runtime: { ...configuredFakeRuntime(prompts), async prompt(text, callbacks) {
      prompts.push(text);
      if (prompts.length > 1) { callbacks.onTextDelta(`Heard: ${text}`); return { status: "completed", text: `Heard: ${text}` }; }
      callbacks.onTextDelta("Two candidates so far.");
      await cut.promise;
      throw Object.assign(new Error("DeepSeek could not complete the model request (ECONNRESET). Check your connection or proxy settings."), { code: "model_connection_failed" });
    } },
    environment: { TERM: "xterm-256color", MOONDOG_ART: "ascii", MOONDOG_MOTION: "off", MOONDOG_LANGUAGE: "en" },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  const say = (text) => { terminal.send(text); terminal.send("\r"); };
  say("What now?");
  await waitFor(() => screen().includes("Two candidates so far."));
  say("And after that?");
  await waitFor(() => screen().includes("1 queued"));
  cut.resolve();
  await waitFor(() => screen().includes("waiting messages go after the next reply"));
  for (const words of ["Two candidates so far.", "The connection to the model dropped.", "And after that?"]) assert.ok(screen().includes(words), words);
  assert.ok(!screen().includes("ECONNRESET"));
  assert.deepEqual(prompts, ["What now?"]);
  terminal.send("\u001b[A");
  terminal.send("\r");
  await waitFor(() => prompts.length === 3);
  assert.deepEqual(prompts, ["What now?", "What now?", "And after that?"]);
});

test("the listening room switches its own screen text with /language, including wide Chinese text", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  let frame;
  const doRender = TuiAltScreen.prototype.doRender;
  context.mock.method(TuiAltScreen.prototype, "doRender", function () {
    doRender.call(this);
    frame = this.captureRenderState();
  });
  const application = { ...fakeApplication(), locale: "en" };
  const running = runMoondogTui({
    application, runtime: fakeRuntime(), terminal, signalTarget, saveLanguage: async () => {},
    environment: { TERM: "xterm-256color", MOONDOG_ART: "text", MOONDOG_MOTION: "off" },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  const screen = () => frame?.previousLines.map(stripVTControlCharacters).join("\n") ?? "";
  const show = async (input, expected) => {
    terminal.send(input);
    terminal.send("\r");
    await waitFor(() => screen().includes(expected)).catch(error => { console.log(`SCREEN for ${input}:\n${screen()}`); throw error; });
  };
  await show("/language es", "las respuestas lo usan");
  await show("/home", "Perfil de escucha");
  assert.match(screen(), /tu sala de escucha/u);
  await show("/import", "Trae tu música");
  assert.match(screen(), /Otras fuentes/u);
  terminal.send("\x1b");
  await show("/language zh", "回复都会使用它");
  await show("/import", "带上你的音乐");
  terminal.send("\x1b");
  await show("/home", "聆听资料");
  await show("/language ja", "返事はこの言語になります");
  await show("/home", "リスニングプロフィール");
  assert.ok(frame.previousLines.every(line => visibleWidth(line) <= terminal.columns), screen());
  await show("/language pt", "as respostas usam este idioma");
  await show("/import", "Traga sua música");
  // Every painted row still fits the terminal, even with double-width characters.
  assert.ok(frame.previousLines.every(line => visibleWidth(line) <= terminal.columns), screen());
  assert.equal(application.locale, "pt");
});

test("Tab focuses home actions and Down then Enter opens the import guide without a model call", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const prompts = [];
  let imports = 0;
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime: configuredFakeRuntime(prompts), terminal, signalTarget,
    environment: { TERM: "xterm-256color", MOONDOG_ART: "ascii", MOONDOG_MOTION: "off" },
    async runSpotify() { imports += 1; },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  await waitFor(() => terminal.output.includes("M O O N D O G"));
  terminal.output = "";
  terminal.send("\t");
  terminal.send("\x1b[B");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("Bring your music"));
  assert.match(terminal.output, /Apple Music/u);
  assert.doesNotMatch(terminal.output, /spotify import-history/u);
  assert.deepEqual(prompts, []);
  assert.equal(imports, 0, "choosing Import must not import before a file is inspected and confirmed");
  terminal.output = "";
  terminal.send("\x1b");
  await waitFor(() => terminal.output.includes("M O O N D O G"));
});

test("Esc returns from home actions to the editor and the next request reaches the model intact", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const prompts = [];
  const running = runMoondogTui({
    application: fakeApplication(),
    runtime: configuredFakeRuntime(prompts), terminal, signalTarget,
    environment: { TERM: "xterm-256color", MOONDOG_ART: "ascii", MOONDOG_MOTION: "off" },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  await waitFor(() => terminal.output.includes("M O O N D O G"));
  terminal.send("\t");
  terminal.send("\x1b[B");
  terminal.send("\x1b");
  await new Promise((resolve) => setImmediate(resolve));
  const request = "Find something quiet from my listening history";
  for (const character of request) terminal.send(character);
  terminal.send("\r");
  await waitFor(() => prompts.length === 1);
  assert.deepEqual(prompts, [request]);
  assert.doesNotMatch(terminal.output, /Paste the ZIP path between the quotes|Local command failed/u);
});

test("Ctrl+P filters Commands and Esc preserves the complete input draft for submission", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const prompts = [];
  let localCommands = 0;
  const running = runMoondogTui({
    application: {
      ...fakeApplication(),
      async runLocalCommand() { localCommands += 1; return {}; },
    },
    runtime: configuredFakeRuntime(prompts), terminal, signalTarget,
    environment: { TERM: "xterm-256color", MOONDOG_ART: "ascii", MOONDOG_MOTION: "off" },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  await waitForStart(terminal);
  await waitFor(() => terminal.output.includes("M O O N D O G"));
  const draft = "Build a quiet playlist, then explain each selection";
  for (const character of draft) terminal.send(character);
  terminal.send("\x10");
  await waitFor(() => /Commands/u.test(terminal.output));
  terminal.output = "";
  terminal.send("taste");
  await waitFor(() => /taste/iu.test(terminal.output));
  assert.deepEqual(prompts, []);
  assert.equal(localCommands, 0, "filtering must not invoke the selected command");
  terminal.send("\x1b");
  await new Promise((resolve) => setImmediate(resolve));
  terminal.send("\r");
  await waitFor(() => prompts.length === 1);
  assert.deepEqual(prompts, [draft], "the palette search must neither replace nor append to the original draft");
  assert.equal(localCommands, 0, "cancelling the palette must not execute /taste");
});

test("home artwork and lyrics animate, pause during interaction, and stop with motion off or exit", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const render = context.mock.method(RecordSleeve.prototype, "render");
  const running = runMoondogTui({
    application: fakeApplication(), runtime: fakeRuntime(), terminal, signalTarget,
    environment: {
      TERM: "xterm-256color", COLORTERM: "truecolor",
      MOONDOG_ART: "braille", MOONDOG_MOTION: "on",
    },
  });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const expectMotion = async (label) => {
    await delay(25);
    terminal.output = "";
    // A busy machine can hold a frame back, so wait for two that differ rather than for a set time.
    const frames = () => new Set(terminal.output.match(/\x1b\[\?2026h[\s\S]*?\x1b\[\?2026l/gu) ?? []);
    await waitFor(() => frames().size >= 2, 10_000).catch(() => {});
    assert.ok(frames().size >= 2, `${label}: the idle homepage must display successive animation frames that visibly differ`);
  };
  const expectStill = async (label) => {
    await delay(25);
    const outputBefore = terminal.output;
    const rendersBefore = render.mock.callCount();
    await delay(180);
    assert.equal(terminal.output, outputBefore, `${label}: the terminal must remain visually still`);
    assert.equal(render.mock.callCount(), rendersBefore, `${label}: the artwork must not redraw in the background`);
  };
  const submit = async (command) => {
    terminal.send(command);
    terminal.send("\r");
    await new Promise((resolve) => setImmediate(resolve));
  };

  await waitForStart(terminal);
  await waitFor(() => terminal.output.length > 0);
  await expectMotion("empty homepage");

  terminal.send("A quiet listening draft");
  await expectStill("nonempty draft");
  terminal.send("\x15");
  terminal.send("\t");
  await expectStill("home action navigation");
  terminal.send("\x1b");
  await new Promise((resolve) => setImmediate(resolve));
  terminal.send("\x10");
  await expectStill("Commands palette");
  terminal.send("\x1b");
  await new Promise((resolve) => setImmediate(resolve));

  await submit("/motion off");
  await expectStill("motion off");
  await submit("/motion on");
  await expectMotion("motion restored");
  await submit("/art off");
  await delay(1500); // Include the initial reading pause before checking lyric-only movement.
  await expectMotion("lyrics with art off");
  await submit("/help");
  await expectStill("conversation");

  await submit("/quit");
  await running;
  await expectStill("after exit");
  assert.equal(terminal.stopCount, 1);
});

test("the home record rests when nobody is at the terminal, and turns again when someone is", async (context) => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const running = runMoondogTui({ application: fakeApplication(), runtime: fakeRuntime(), terminal, signalTarget, homeRestMs: 600,
    environment: { TERM: "xterm-256color", COLORTERM: "truecolor", MOONDOG_ART: "braille", MOONDOG_MOTION: "on" } });
  context.after(async () => { signalTarget.emit("SIGTERM"); await running; });
  const rests = async () => {
    for (const deadline = performance.now() + 10_000; ;) {
      const drawn = terminal.output;
      await new Promise((resolve) => { setTimeout(resolve, 400); });
      if (drawn === terminal.output) return;
      assert.ok(performance.now() < deadline, "the record must come to rest");
    }
  };
  await waitForStart(terminal);
  await waitFor(() => terminal.output.length > 0);
  await rests();
  terminal.output = "";
  // The terminal says that it has the focus again.
  terminal.send("\x1b[I");
  await waitFor(() => new Set(terminal.output.match(/\x1b\[\?2026h[\s\S]*?\x1b\[\?2026l/gu) ?? []).size >= 2, 10_000);
  await rests();
});

test('Alt+R rewinds in place before a selected message and sends only after editing, and /branch keeps an original', async context => {
  const f = await createSavedConversationFixture(context);
  await f.launch();
  await f.submit('First rewind request', 'Fixture response: First rewind request');
  await f.submit('Second rewind request', 'Fixture response: Second rewind request');
  const originalId = f.application.ensureMemorySession().session_id;
  f.terminal.send('Unsent draft');
  f.terminal.send('\x1br');
  await f.outputIncludes('Rewind to a message');
  f.terminal.output = '';
  f.terminal.send('\r');
  await f.outputIncludes('Earlier message restored');
  assert.equal(f.application.ensureMemorySession().session_id, originalId);
  assert.equal(f.application.conversationPending().draft, 'Second rewind request');
  assert.equal(f.application.conversationEntries().length, 1);
  assert.equal(f.runtime.prompts.length, 2);
  assert.match(stripVTControlCharacters(f.terminal.output), /Spotify actions and\s+saved preferences/u);
  f.terminal.send('\x15');
  await f.submit('Edited second request', 'Fixture response: Edited second request');
  assert.equal(f.runtime.prompts.at(-1).text, 'Edited second request');
  assert.deepEqual(f.application.conversationEntries().map(entry => entry.user_text), ['First rewind request', 'Edited second request']);
  await f.submit('/branch', 'Branched');
  const branchId = f.application.ensureMemorySession().session_id;
  assert.notEqual(branchId, originalId);
  assert.deepEqual(f.application.conversationEntries().map(entry => entry.user_text), ['First rewind request', 'Edited second request']);
  assert.equal(f.application.listSavedSessions().find(session => session.session_id === branchId).parent_session_id, originalId);
  await f.submit(`/resume ${originalId}`, 'Back in:');
  assert.equal(f.application.conversationEntries().length, 2);
  assert.equal(f.runtime.prompts.length, 3);
});

test('rewind picker cancellation preserves a multiline draft and never calls the model', async context => {
  const f = await createSavedConversationFixture(context);
  await f.launch();
  await f.submit('Completed before cancellation', 'Fixture response: Completed before cancellation');
  const originalId = f.application.ensureMemorySession().session_id;
  const draft = 'Unsent first line\nUnsent second line';
  f.terminal.send(`\x1b[200~${draft}\x1b[201~`);
  f.terminal.send('\x1br');
  await f.outputIncludes('Rewind to a message');
  f.terminal.output = '';
  f.terminal.send('\x1b');
  await f.outputIncludes('Rewind cancelled');
  assert.equal(f.application.ensureMemorySession().session_id, originalId);
  assert.equal(f.runtime.prompts.length, 1);
  f.terminal.send('\r');
  await waitFor(() => f.runtime.prompts.length === 2);
  assert.equal(f.runtime.prompts[1].text, draft);
});

test('/rewind latest restores an editable first message across narrow and wide resizes', async context => {
  const f = await createSavedConversationFixture(context);
  await f.launch();
  await f.submit('First message to edit', 'Fixture response: First message to edit');
  await f.submit('/rewind latest', 'Earlier message restored');
  assert.deepEqual(f.application.conversationEntries(), []);
  assert.equal(f.application.conversationPending().draft, 'First message to edit');
  for (const [columns, rows] of [[42, 26], [120, 38]]) {
    f.terminal.columns = columns; f.terminal.rows = rows; f.terminal.onResize();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.match(stripVTControlCharacters(f.terminal.output), /First message to edit/u);
  }
  assert.equal(f.runtime.prompts.length, 1);
});

test('rewinding an active turn waits for cancellation and keeps queued drafts paused without replay', async context => {
  const f = await createSavedConversationFixture(context);
  await f.launch();
  const ordinaryPrompt = f.runtime.prompt.bind(f.runtime);
  const stopped = Promise.withResolvers();
  f.runtime.abort = () => { f.runtime.abortCount += 1; stopped.resolve(); };
  f.runtime.prompt = async (text, callbacks) => {
    if (text !== 'Slow fictional request') return ordinaryPrompt(text, callbacks);
    f.application.beginConversationEntry(text);
    await stopped.promise;
    f.application.finishConversationEntry({ status: 'aborted', text: 'Cancelled fictional work.' });
    return { status: 'aborted', text: 'Cancelled fictional work.' };
  };
  f.terminal.send('Slow fictional request'); f.terminal.send('\r');
  await waitFor(() => Boolean(f.application.conversationEntry));
  const originalId = f.application.ensureMemorySession().session_id;
  f.terminal.send('Queued fictional request'); f.terminal.send('\r');
  f.terminal.send('/rewind'); f.terminal.send('\r');
  await f.outputIncludes('Rewind to a message');
  f.terminal.output = ''; f.terminal.send('\r');
  await f.outputIncludes('Earlier message restored');
  assert.equal(f.runtime.abortCount, 1);
  assert.equal(f.runtime.prompts.length, 0);
  assert.equal(f.application.ensureMemorySession().session_id, originalId);
  assert.deepEqual(f.application.conversationEntries(), []);
  assert.deepEqual(f.application.conversationPending(), { draft: 'Slow fictional request', queued: ['Queued fictional request'] });
  f.terminal.send('\x15');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f.runtime.prompts.length, 0);
  await f.submit('/new', 'A fresh start.');
  await f.stop();
  await f.launch();
  await f.submit('/resume', 'Pick up where you left off');
  f.terminal.send('Queued fictional'); f.terminal.send('\r');
  await f.outputIncludes('queued drafts paused · up edits the last');
  assert.equal(f.application.ensureMemorySession().session_id, originalId);
  assert.equal(f.runtime.prompts.length, 0);
  f.terminal.send('\x1b[A');
  f.terminal.send('\r');
  await waitFor(() => f.runtime.prompts.length === 1);
  assert.equal(f.runtime.prompts[0].text, 'Queued fictional request');
});

test('a draft queued during rewind cancellation stays paused even if the picker is dismissed', async context => {
  const f = await createSavedConversationFixture(context);
  await f.launch();
  const ordinaryPrompt = f.runtime.prompt.bind(f.runtime);
  const stopped = Promise.withResolvers();
  f.runtime.abort = () => { setTimeout(() => stopped.resolve(), 30); };
  f.runtime.prompt = async (text, callbacks) => {
    if (text !== 'Slow cancellation fixture') return ordinaryPrompt(text, callbacks);
    f.application.beginConversationEntry(text);
    await stopped.promise;
    f.application.finishConversationEntry({ status: 'aborted', text: 'Cancelled.' });
    return { status: 'aborted', text: 'Cancelled.' };
  };
  f.terminal.send('Slow cancellation fixture'); f.terminal.send('\r');
  await waitFor(() => Boolean(f.application.conversationEntry));
  f.terminal.send('/rewind'); f.terminal.send('\r');
  f.terminal.send('Late queued draft'); f.terminal.send('\r');
  await f.outputIncludes('Rewind to a message');
  f.terminal.send('\x1b');
  await f.outputIncludes('Rewind cancelled');
  await f.submit('A new explicit request', 'Fixture response: A new explicit request');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(f.runtime.prompts.map(prompt => prompt.text), ['A new explicit request']);
});

for (const mode of ["updated", "failed", "throws"]) {
  test(`catalog refresh ${mode} preserves the selected model and conversation`, async () => {
    const terminal = new FakeTerminal(); const signalTarget = new EventEmitter();
    let rebuilds = 0; let resetCount = 0; const requests = [];
    const runtime = { ...fakeRuntime(), reset() { resetCount++; }, publicStatus() {
      return { state: "configured", provider: "deepseek", model: "deepseek-v4-flash" };
    } };
    const running = runMoondogTui({ application: fakeApplication(), runtime, terminal, signalTarget,
      providers: () => [{ id: "deepseek", name: "DeepSeek", modelCount: 2 }],
      models: () => [{ id: "deepseek-flash", name: "DeepSeek V4.1 Flash" }, { id: "deepseek-v4-flash", name: "DeepSeek V4.1 Flash (legacy alias)" }],
      rebuildRuntime() { rebuilds++; return runtime; },
      async refreshModels(options) {
        requests.push(options);
        if (mode === "throws") throw new Error("PRIVATE_REFRESH_DIAGNOSTIC");
        return [{ provider: "deepseek", state: mode, count: 2 }];
      },
    });
    try {
      await waitForStart(terminal);
      terminal.send("/model refresh deepseek"); terminal.send("\r");
      await waitFor(() => terminal.output.includes("Catalog checked."));
      assert.equal(rebuilds, 0); assert.equal(resetCount, 1);
      assert.equal(requests[0].provider, "deepseek"); assert.equal(requests[0].force, true);
      const output = stripVTControlCharacters(terminal.output);
      assert.match(output, /Your selected model and conversation are unchanged/u);
      assert.match(output, /deepseek-v4-flash/u);
      assert.doesNotMatch(output, /PRIVATE_REFRESH_DIAGNOSTIC/u);
      if (mode !== "updated") assert.match(output, /previous catalog retained/u);
    } finally { signalTarget.emit("SIGTERM"); await running; }
  });
}

test("catalog refresh cancellation leaves the current runtime usable", async () => {
  const terminal = new FakeTerminal(); const signalTarget = new EventEmitter(); const prompts = [];
  let requestedSignal; let rebuilds = 0;
  const running = runMoondogTui({ application: fakeApplication(), runtime: configuredFakeRuntime(prompts), terminal, signalTarget,
    providers: () => [{ id: "deepseek", name: "DeepSeek", modelCount: 1 }],
    models: () => [{ id: "deepseek-flash", name: "DeepSeek V4.1 Flash" }],
    rebuildRuntime() { rebuilds++; },
    refreshModels({ signal }) { requestedSignal = signal; return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })); },
  });
  try {
    await waitForStart(terminal);
    terminal.send("/model refresh deepseek"); terminal.send("\r");
    await waitFor(() => requestedSignal); terminal.send("\x03");
    await waitFor(() => terminal.output.includes("Stopped the catalog check."));
    assert.equal(requestedSignal.aborted, true); assert.equal(rebuilds, 0);
    terminal.send("Keep the current model"); terminal.send("\r");
    await waitFor(() => prompts.length === 1);
    assert.equal(prompts[0], "Keep the current model");
  } finally { signalTarget.emit("SIGTERM"); await running; }
});

test("a top-level refresh failure still opens the model picker with usable cached choices", async () => {
  const terminal = new FakeTerminal(); const signalTarget = new EventEmitter(); let selected;
  const runtime = { ...fakeRuntime(), publicStatus: () => ({ state: "configured", provider: "deepseek", model: "deepseek-v4-flash" }) };
  const running = runMoondogTui({ application: fakeApplication(), runtime, terminal, signalTarget,
    providers: () => [{ id: "deepseek", name: "DeepSeek", modelCount: 2 }],
    models: () => [{ id: "deepseek-flash", name: "DeepSeek V4.1 Flash" }, { id: "deepseek-v4-flash", name: "DeepSeek V4.1 Flash (legacy alias)" }],
    async refreshModels() { throw new Error("PRIVATE_FAILURE"); },
    async rebuildRuntime(value) { selected = value; return runtime; },
  });
  try {
    await waitForStart(terminal);
    terminal.send("/model deepseek"); terminal.send("\r");
    await waitFor(() => terminal.output.includes("cached/bundled fallback"));
    assert.equal(selected, undefined);
    const output = stripVTControlCharacters(terminal.output);
    assert.match(output, /DeepSeek V4.1 Flash/u); assert.doesNotMatch(output, /PRIVATE_FAILURE/u);
    // Enter keeps the highlighted saved legacy ID; refreshing never switches it.
    terminal.send("\r");
    await waitFor(() => selected !== undefined);
    assert.deepEqual(selected, { provider: "deepseek", model: "deepseek-v4-flash" });
  } finally { signalTarget.emit("SIGTERM"); await running; }
});

test("Ctrl+C during the model-switch commit never claims that the switch was cancelled", async () => {
  const terminal = new FakeTerminal(); const signalTarget = new EventEmitter();
  let release; const gate = new Promise(resolve => { release = resolve; });
  let switched = false; let started = false;
  const running = runMoondogTui({ application: fakeApplication(), runtime: fakeRuntime(), terminal, signalTarget,
    providers: () => [{ id: "deepseek", name: "DeepSeek", modelCount: 1 }],
    models: () => [{ id: "deepseek-flash", name: "DeepSeek V4.1 Flash" }],
    async refreshModels() { return [{ provider: "deepseek", state: "cached" }]; },
    async rebuildRuntime() { started = true; await gate; switched = true;
      return { ...fakeRuntime(), publicStatus: () => ({ state: "configured", provider: "deepseek", model: "deepseek-flash" }) };
    },
  });
  try {
    await waitForStart(terminal);
    terminal.send("/model deepseek deepseek-flash"); terminal.send("\r");
    await waitFor(() => started); terminal.send("\x03");
    await waitFor(() => terminal.output.includes("This can't be stopped halfway."));
    assert.doesNotMatch(stripVTControlCharacters(terminal.output), /Stopping\.\.\.|Stopped the catalog check|Cancelled\./u);
    release(); await waitFor(() => terminal.output.includes("Model ready."));
    assert.equal(switched, true);
  } finally { release(); signalTarget.emit("SIGTERM"); await running; }
});

test("update check remains in the room and a late startup notice cannot replace a typed draft", async () => {
  const terminal = new FakeTerminal(), signalTarget = new EventEmitter();
  let notify; const check = new Promise(resolve => { notify = resolve; });
  const running = runMoondogTui({ application: fakeApplication(), runtime: fakeRuntime(), terminal, signalTarget,
    providers: () => [], models: () => [], checkUpdates: () => check,
    runUpdate: async args => { assert.deepEqual(args, ["--check"]); return { text: "Fixture release is current." }; },
  });
  try {
    await waitForStart(terminal); terminal.send("my unfinished listening request");
    notify({ state: "available", latest: "0.2.0" });
    await waitFor(() => terminal.output.includes("my unfinished listening request"));
    assert.equal(terminal.stopCount, 0);
    terminal.send("\x15"); terminal.send("/update --check"); terminal.send("\r");
    await waitFor(() => terminal.output.includes("Fixture release is current."));
    assert.equal(terminal.stopCount, 0);
  } finally { signalTarget.emit("SIGTERM"); await running; }
});

test("queued update waits for current listening work, saves later drafts and restores terminal before returning", async () => {
  const terminal = new FakeTerminal(), signalTarget = new EventEmitter();
  let started = false, release, updateCalls = 0;
  const saved = new Map();
  const gate = new Promise(resolve => { release = resolve; });
  const runtime = { ...fakeRuntime(), publicStatus: () => ({ state: "configured", provider: "fixture", model: "fixture" }),
    async prompt() { started = true; await gate; return { status: "completed", text: "Listening work completed." }; } };
  const running = runMoondogTui({ application: { ...fakeApplication(), 
      acceptInput: ({ runId, text }) => { saved.set(runId, { text, state: "queued" }); return { runId, state: "queued", duplicate: false }; },
      moveInput: (runId, state) => { saved.get(runId).state = state; return true; } }, runtime, terminal, signalTarget,
    providers: () => [], models: () => [],
    runUpdate: async () => { updateCalls++; assert.ok(started); return { text: "Closing before install.", update: { channel: "beta" } }; },
  });
  try {
    await waitForStart(terminal); terminal.send("play a song"); terminal.send("\r"); await waitFor(() => started);
    terminal.send("/update --channel beta"); terminal.send("\r");
    terminal.send("another request to keep"); terminal.send("\r");
    assert.equal(updateCalls, 0); release();
    assert.deepEqual(await running, { update: { channel: "beta" } });
    assert.equal(updateCalls, 1); assert.equal(terminal.stopCount, 1);
    assert.deepEqual([...saved.values()].filter(({ state }) => state === "queued").map(({ text }) => text), ["another request to keep"]);
    assert.equal(signalTarget.listenerCount("SIGTERM"), 0);
  } finally { release(); signalTarget.emit("SIGTERM"); await running; }
});

test("a message the desktop queued with images it lost says so in the terminal, and when Up takes it back", async (context) => {
  const fixture = await createSavedConversationFixture(context, [{ user: "Something for the walk", assistant: "A slow one." }]);
  const { runtime, terminal } = fixture;
  // The desktop is another process, which has ended.
  const desktop = await openLocalMemoryStore({ databasePath: fixture.databasePath, processId: spawnSync(process.execPath, ["-e", ""]).pid });
  for (const [runId, text, extras] of [["a", "Then something slower", {}], ["b", "What is this sleeve", { imageNames: ["sleeve.png"] }]]) {
    desktop.acceptSessionInput({ runId, commandId: runId, sessionId: fixture.saved[0].session_id, text, extras });
  }
  desktop.close();
  await fixture.launch();
  await fixture.submit("/resume", "Pick up where you left off");
  terminal.output = "";
  terminal.send("\r");
  await fixture.outputIncludes("What is this sleeve · images missing");
  terminal.send("\x1b[A");
  await fixture.outputIncludes("images were lost when Moondog closed");
  assert.deepEqual(runtime.prompts, []);
});

test("cancelling an update check does not exit the room or dispatch installation", async () => {
  const terminal = new FakeTerminal(), signalTarget = new EventEmitter(); let started = false;
  const running = runMoondogTui({ application: fakeApplication(), runtime: fakeRuntime(), terminal, signalTarget,
    providers: () => [], models: () => [],
    runUpdate: async (_, { signal }) => { started = true; await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })); },
  });
  try {
    await waitForStart(terminal); terminal.send("/update"); terminal.send("\r"); await waitFor(() => started);
    terminal.send("\x03"); await waitFor(() => terminal.output.includes("Stopped the update check."));
    assert.equal(terminal.stopCount, 0);
  } finally { signalTarget.emit("SIGTERM"); await running; }
});

test("a late terminal cell-size reply redraws the room instead of crashing", async (context) => {
  const fixture = await createSavedConversationFixture(context);
  const { terminal } = fixture;
  const previousCells = getCellDimensions();
  context.after(() => setCellDimensions(previousCells));
  await fixture.launch();
  // Some terminals answer the cell-size query only after the first frame.
  terminal.output = "";
  terminal.send("\x1b[6;20;10t");
  await fixture.submit("After the cell-size reply", "Fixture response: After the cell-size reply");
});

test("the terminal follows the conversation the App opened and shows the App's reply as it grows", async (context) => {
  const fixture = await createSavedConversationFixture(context);
  const { application, terminal, runtime } = fixture;
  // The App is another process on the same memory store.
  const app = await openLocalMemoryStore({ databasePath: fixture.databasePath, processId: process.ppid });
  context.after(() => app.close());
  const shows = async (expected) => {
    const deadline = performance.now() + 3_000;
    while (!stripVTControlCharacters(terminal.output).includes(expected)) {
      if (performance.now() >= deadline) assert.fail(`Expected TUI output: ${expected}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  await fixture.launch();
  const restores = runtime.restoreCount;

  const shown = app.rotateSession("local:main", "user_new");
  const entry = app.beginConversationEntry(shown.session_id, "Play something calm");
  app.showConversationProgress(shown.session_id, entry, "Here is a calm");
  await shows("Here is a calm");
  await shows("Answering in another Moondog window");
  assert.equal(application.ensureMemorySession().session_id, shown.session_id);
  assert.equal(runtime.restoreCount, restores + 1);

  // A message typed meanwhile waits for the App's reply, then goes to the same conversation.
  terminal.send("And louder");
  terminal.send("\r");
  await shows("answering in another window");
  assert.deepEqual(runtime.prompts, []);
  terminal.output = "";
  app.finishConversationEntry(shown.session_id, entry, { text: "Here is a calm set.", status: "completed" });
  await shows("Here is a calm set.");
  await shows("Fixture response: And louder");
  assert.equal(runtime.prompts[0].sessionId, shown.session_id);

  // An edit in the App replaces the first message in place; the terminal draws the conversation again.
  terminal.output = "";
  app.rewindConversation(shown.session_id, entry);
  const edited = app.beginConversationEntry(shown.session_id, "Play something bright");
  app.finishConversationEntry(shown.session_id, edited, { text: "Here is a bright set.", status: "completed" });
  await shows("Here is a bright set.");
  assert.doesNotMatch(stripVTControlCharacters(terminal.output), /And louder|calm set/u);
  assert.equal(application.ensureMemorySession().session_id, shown.session_id);
});

test("a draft stays with its conversation through Send while unedited mirrored drafts follow the active chat", async context => {
  const f = await createSavedConversationFixture(context);
  const other = await openLocalMemoryStore({ databasePath: f.databasePath, processId: process.ppid });
  context.after(() => other.close());
  const shown = text => waitFor(() => stripVTControlCharacters(f.terminal.output).includes(text), 3_000);
  await f.launch();
  const original = f.application.ensureMemorySession().session_id;
  await f.submit("Amber music for work", "Fixture response: Amber music for work");
  f.terminal.send("For the Amber set, ");
  const next = other.rotateSession("local:main", "user_new").session_id;
  other.conversationPending(next, { draft: "An untouched parade draft" });

  // A new turn in the original chat proves the watcher looked after the switch.
  const note = other.beginConversationEntry(original, "Is there a clarinet?");
  other.finishConversationEntry(original, note, { text: "Yes, after the piano.", status: "completed" });
  await shown("Yes, after the piano.");
  assert.equal(f.application.ensureMemorySession().session_id, original);
  await f.submit("keep the voices low.", "Fixture response: For the Amber set, keep the voices low.");
  assert.equal(other.readConversationEntries(original).at(-1).user_text, "For the Amber set, keep the voices low.");
  assert.deepEqual(other.readConversationEntries(next), []);
  await shown("An untouched parade draft");

  other.resumeSession(original);
  await waitFor(() => f.application.ensureMemorySession().session_id === original, 3_000);
  assert.equal(other.conversationPending(next).draft, "An untouched parade draft");
});

test("a mirrored draft sent from the other window leaves the terminal editor", async context => {
  const f = await createSavedConversationFixture(context);
  const other = await openLocalMemoryStore({ databasePath: f.databasePath, processId: process.ppid });
  context.after(() => other.close());
  const shown = text => waitFor(() => stripVTControlCharacters(f.terminal.output).includes(text), 3_000);
  await f.launch();
  const next = other.rotateSession("local:main", "user_new").session_id;
  other.conversationPending(next, { draft: "A harbor song at dusk" });
  await shown("A harbor song at dusk");
  other.conversationPending(next, { draft: "" });
  const sent = other.beginConversationEntry(next, "A harbor song at dusk");
  other.finishConversationEntry(next, sent, { text: "Here is a harbor song.", status: "completed" });
  await shown("Here is a harbor song.");
  f.terminal.send("\r");
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(f.runtime.prompts, []);
  assert.equal(other.readConversationEntries(next).length, 1);
});

test("a local command cannot hide a fast outside reply and Enter waits for a writer before the next poll", async context => {
  const f = await createSavedConversationFixture(context);
  const other = await openLocalMemoryStore({ databasePath: f.databasePath, processId: process.ppid });
  context.after(() => other.close());
  await f.launch();
  const id = f.application.ensureMemorySession().session_id;
  const first = other.beginConversationEntry(id, "A fictional piece with celesta");
  other.finishConversationEntry(id, first, { text: "The celesta comes in first.", status: "completed" });
  await f.submit("/theme charcoal", "Charcoal theme");
  await waitFor(() => stripVTControlCharacters(f.terminal.output).includes("The celesta comes in first."), 3_000);

  const second = other.beginConversationEntry(id, "A second piece with a violin");
  f.terminal.send("Then something quieter."); f.terminal.send("\r");
  await f.outputIncludes("answering in another window");
  assert.deepEqual(f.runtime.prompts, []);
  other.finishConversationEntry(id, second, { text: "The violin plays softly.", status: "completed" });
  await waitFor(() => other.readConversationEntries(id).length === 3, 3_000);
  assert.deepEqual(f.runtime.prompts.map(prompt => [prompt.sessionId, prompt.text]), [[id, "Then something quieter."]]);
});

test("a model saved in the App gives the terminal's agent that model, and the same one again changes nothing", async () => {
  const terminal = new FakeTerminal(); const signalTarget = new EventEmitter(); const prompts = [];
  let saved = null; let rebuilds = 0; let unwatched = false;
  const running = runMoondogTui({ application: fakeApplication(), runtime: fakeRuntime(), terminal, signalTarget,
    rebuildRuntime: async () => { rebuilds++; return configuredFakeRuntime(prompts); },
    watchModelSettings: (listener) => { saved = listener; return () => { unwatched = true; }; },
  });
  try {
    await waitForStart(terminal);
    saved({ provider: "faux", model: "faux-1" });
    await waitFor(() => rebuilds === 1);
    terminal.send("Play something calm"); terminal.send("\r");
    await waitFor(() => prompts.length === 1);
    saved({ provider: "faux", model: "faux-1" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(rebuilds, 1, "a token refresh on the same model keeps the agent");
  } finally { signalTarget.emit("SIGTERM"); await running; }
  assert.equal(unwatched, true);
});

test("a model asked for in words takes over after the reply, before a message queued during it", async () => {
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  const { createModelSwitch } = await import("../../src/runtime/pi/model-switch.mjs");
  const modelSwitch = createModelSwitch({ list: async () => ({ models: [] }) });
  const application = { ...fakeApplication(), modelSwitch };
  const seen = [];
  let finishFirst;
  const firstHeld = new Promise((resolve) => { finishFirst = resolve; });
  const oldRuntime = {
    ...fakeRuntime(),
    publicStatus: () => ({ state: "configured", provider: "deepseek", model: "deepseek-flash" }),
    async prompt(text, callbacks) {
      seen.push(`old: ${text}`);
      if (text === "switch to pro") {
        modelSwitch.request(application, { provider: "deepseek", model: "deepseek-v4-pro" });
        await firstHeld;
      }
      callbacks.onTextDelta("ok");
      return { status: "completed", text: "ok" };
    },
  };
  let releaseRebuild;
  const rebuildHeld = new Promise((resolve) => { releaseRebuild = resolve; });
  const newRuntime = {
    ...fakeRuntime(),
    publicStatus: () => ({ state: "configured", provider: "deepseek", model: "deepseek-v4-pro" }),
    async prompt(text, callbacks) { seen.push(`new: ${text}`); callbacks.onTextDelta("ok"); return { status: "completed", text: "ok" }; },
  };
  let rebuilt;
  const running = runMoondogTui({ application, runtime: oldRuntime, terminal, signalTarget,
    async rebuildRuntime(selection) { rebuilt = selection; await rebuildHeld; return newRuntime; } });
  await waitForStart(terminal);
  terminal.send("switch to pro"); terminal.send("\r");
  await waitFor(() => seen.length === 1);
  terminal.send("and now this"); terminal.send("\r");
  finishFirst();
  await waitFor(() => rebuilt !== undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(seen, ["old: switch to pro"], "the queued message waits for the new model");
  releaseRebuild();
  await waitFor(() => seen.length === 2);
  assert.deepEqual(seen, ["old: switch to pro", "new: and now this"]);
  assert.deepEqual(rebuilt, { provider: "deepseek", model: "deepseek-v4-pro" });
  terminal.send("/quit"); terminal.send("\r");
  await running;
});

test("playlist file export uses the open copy or a cancellable picker and keeps the destination intact", async (context) => {
  const fixture = await createSavedConversationFixture(context, [], { configured: false });
  const { application, terminal } = fixture;
  const library = await openLibraryStore({ databasePath: ":memory:" });
  application.libraryStore = library;
  const late = library.saveFolder({ name: "Late room" });
  library.savePlaylist({ name: "Staples" });
  const copy = library.savePlaylist({ name: "Staples", folderId: late.id,
    entries: [{ title: "Midnight Lines", artist: "Mara Vale", album: "Passages" }] });
  const destination = path.resolve("Fictional  O'Brien");
  const written = path.join(destination, "Moondog - Sleeve [1]");
  // Keep the receipt path on one terminal row regardless of the checkout location.
  terminal.columns = Math.max(terminal.columns, written.length + 12);
  const calls = [];
  application.exportLibraryFiles = async (request, { signal }) => {
    assert.ok(signal instanceof AbortSignal);
    calls.push(request);
    return { directory: written, entries: 4, catalogLinked: 1, audioCopied: 1, missingAudio: 1, unlinkedSongs: 1 };
  };
  await fixture.launch();
  await fixture.submit("/library export-files", "Use /library export-files");
  await fixture.submit("/library export-files Fictional  O'Brien", "Choose a playlist to export");
  await fixture.outputIncludes("Late room");
  terminal.send("\x1b");
  await fixture.outputIncludes("Cancelled.");
  assert.deepEqual(calls, []);

  await fixture.submit("/library playlists Staples", "Browse playlists");
  await fixture.submit("Late room", "Ask about this music");
  await fixture.submit(`/library export-files "Fictional  O'Brien"`, "Exported Staples.");
  await fixture.outputIncludes(written);
  await fixture.outputIncludes("Entries 4 · songs with links 1 · songs with audio 1");
  await fixture.outputIncludes("Missing audio 1 · songs without links 1");
  assert.deepEqual(calls, [{ playlistId: copy.id, directory: destination, savedName: "Saved" }]);

  await fixture.submit("/library albums Passages", "Browse albums");
  await fixture.submit("Mara Vale", "Ask about this music");
  await fixture.submit("/library export-files Fictional  O'Brien", "Choose a playlist to export");
  await fixture.submit("Saved", "Exported Saved.");
  assert.deepEqual(calls.at(-1), { playlistId: "saved", directory: destination, savedName: "Saved" });
  await fixture.submit("/library playlists Saved", "Browse playlists");
  await fixture.submit("Saved", "Ask about this music");
  let aborted = false;
  application.exportLibraryFiles = (request, { signal }) => new Promise((resolve, reject) => {
    assert.equal(request.playlistId, "saved");
    signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true });
  });
  await fixture.submit("/library export-files Fictional  O'Brien", "Writing playlist files…");
  terminal.send("\x03");
  await fixture.outputIncludes("Cancelled.");
  assert.equal(aborted, true);
  assert.deepEqual(fixture.runtime.prompts, []);
});

test("the first playlist import tells the terminal listener when only the available songs came in", async (context) => {
  const fixture = await createSavedConversationFixture(context, [], { configured: false });
  fixture.application.libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  let html;
  context.mock.method(globalThis, "fetch", async (link) => {
    assert.equal(link, applePlaylistUrl);
    return new Response(html);
  });
  await fixture.launch();
  for (const [read, total, continued, receipt] of [
    [300, 300, true, "Partial playlist · 300 songs available."],
    [2, 5, true, "2 of 5 songs came in."],
    [2, 2, false, "2 songs came in."],
  ]) {
    html = countedPlaylistPage(read, total, continued);
    await fixture.submit(`/library import ${applePlaylistUrl} no-taste`, receipt);
  }
  assert.deepEqual(fixture.runtime.prompts, []);
});

test("a terminal listener confirms the complete Apple playlist before replacing the local song order", async (context) => {
  const tracks = longCatalogTracks();
  const calls = [];
  const fixture = await createSavedConversationFixture(context, [], { configured: false,
    async appleCatalogPlaylistReader({ id, storefront }, { signal }) {
      calls.push([id, storefront, signal instanceof AbortSignal]);
      return { id, storefront, tracks, total: tracks.length, complete: true };
    },
  });
  const library = await openLibraryStore({ databasePath: ":memory:" });
  fixture.application.libraryStore = library;
  let html = countedPlaylistPage(2, 2, false);
  context.mock.method(globalThis, "fetch", async (link) => {
    assert.equal(link, applePlaylistUrl);
    return new Response(html);
  });
  await fixture.launch();
  await fixture.submit(`/library import ${applePlaylistUrl} no-taste`, "2 songs came in.");
  assert.deepEqual(calls, []);
  const { id } = library.view().playlists.find(item => item.name === "Fixture");
  const [one, two] = library.playlist(id).entries;
  library.moveEntries(id, [two.id], one.id);
  library.addEntries(id, [{ title: "Only in this copy", artist: "The Fixtures" }]);
  const original = library.playlist(id).entries;
  html = countedPlaylistPage(300, 300, true);
  await fixture.submit("/library refresh Fixture", "Review playlist changes");
  await fixture.outputIncludes("316 of 316 songs");
  // The song the listener added here stays.
  await fixture.outputIncludes("Add 314 · remove 0");
  await fixture.outputIncludes("Existing songs will change order.");
  assert.deepEqual(library.playlist(id).entries, original);
  fixture.terminal.send("\x1b");
  await fixture.outputIncludes("Cancelled.");
  assert.deepEqual(library.playlist(id).entries, original);
  await fixture.submit("/library refresh Fixture", "Review playlist changes");
  fixture.terminal.send("\x1b[B");
  fixture.terminal.send("\r");
  await fixture.outputIncludes("Refreshed Fixture.");
  assert.deepEqual(calls, [[applePlaylistId, "us", true], [applePlaylistId, "us", true]]);
  const entries = library.playlist(id).entries;
  assert.equal(entries[2].title, "Only in this copy");
  assert.deepEqual(entries.filter(entry => entry.refs.apple_music_id).map(entry => entry.refs.apple_music_id), tracks.map(track => track.id));
  assert.deepEqual(entries.slice(0, 2).map(entry => entry.id), [one.id, two.id]);
  assert.notEqual(entries[299].id, entries[300].id);
  await fixture.submit(`/library import ${applePlaylistUrl} no-taste`, "316 songs came in.");
  const copy = library.view().playlists.find(item => item.name === "Fixture" && item.id !== id);
  assert.deepEqual(library.playlist(copy.id).entries.map(row => row.refs.apple_music_id), tracks.map(track => track.id));
  assert.deepEqual(fixture.runtime.prompts, []);
});

test("linked playlist refresh disambiguates a copy, reviews its scope, and applies only after confirmation", async (context) => {
  const fixture = await createSavedConversationFixture(context, [], { configured: false });
  const { application, terminal } = fixture;
  const copies = [{ id: "one", folderId: null }, { id: "two", folderId: "late" }].map((copy) =>
    ({ ...copy, name: "Night drive", count: 3, linked: true, origin: "spotify" }));
  application.libraryReady = () => true;
  application.libraryView = () => ({ folders: [{ id: "late", name: "Late room", parentId: null }],
    playlists: [...copies, { id: "local", name: "Local songs", linked: false }] });
  const versions = [];
  const applied = [];
  let partial = false;
  let detailsOnly = false;
  application.previewPlaylistRefresh = async ({ playlistId }) => {
    versions.push(playlistId);
    return { token: `preview-${versions.length}`, playlist: { id: playlistId, name: "Night drive" }, provider: "spotify",
      read: 2, total: partial ? null : 2, partial, added: detailsOnly ? 0 : 1, removed: partial || detailsOnly ? 0 : 1,
      reordered: !partial && !detailsOnly, changed: true };
  };
  application.refreshPlaylistLink = ({ token }) => { applied.push(token); return { added: 1, removed: partial ? 0 : 1, reordered: !partial }; };
  await fixture.launch();
  await fixture.submit("/library refresh Local songs", "No linked playlist matches");
  assert.deepEqual(versions, []);
  await fixture.submit("/library refresh", "Choose a linked playlist");
  await fixture.submit("Late room", "Review playlist changes");
  await fixture.outputIncludes("Add 1 · remove 1");
  await fixture.outputIncludes("Existing songs will change order.");
  assert.deepEqual(versions, ["two"]);
  terminal.send("\x1b");
  await fixture.outputIncludes("Cancelled.");
  assert.deepEqual(applied, []);

  partial = true;
  await fixture.submit("/library refresh Night drive", "Choose a linked playlist");
  await fixture.submit("Late room", "Review playlist changes");
  await fixture.outputIncludes("without a total.");
  await fixture.outputIncludes("Only new songs will be added.");
  await fixture.outputIncludes("Add 1 · remove 0");
  terminal.send("\x1b[B");
  terminal.send("\r");
  await fixture.outputIncludes("Refreshed Night drive.");
  assert.deepEqual(applied, ["preview-2"]);
  partial = false;
  detailsOnly = true;
  await fixture.submit("/library refresh Night drive", "Choose a linked playlist");
  await fixture.submit("Late room", "Review playlist changes");
  await fixture.outputIncludes("Song details or playlist artwork will be updated.");
  terminal.send("\r");
  await fixture.outputIncludes("Cancelled.");
  assert.deepEqual(applied, ["preview-2"]);
});

test("the native sources command pages without a model and rejects an invalid offset", async (context) => {
  const terminal = new FakeTerminal(), offsets = [];
  terminal.columns = 120;
  terminal.rows = 72;
  const application = {
    ...fakeApplication(),
    async runLocalCommand(command, _runtime, { offset }) {
      assert.equal(command, "sources");
      offsets.push(offset);
      const items = [{ kind: "collection", sourceFormat: "apple-music-library", trackCount: offset ? 4 : 9 }];
      return { source: {}, profile: {}, memory: {}, importSourceHistory: { total: 13, items, offset, nextOffset: offset ? null : 12 } };
    },
  };
  const running = runMoondogTui({ application, runtime: fakeRuntime(), terminal, signalTarget: new EventEmitter() });
  await waitForStart(terminal);
  context.after(async () => { if (!terminal.stopCount) { terminal.send("/quit"); terminal.send("\r"); await running; } });
  terminal.send("/sources"); terminal.send("\r");
  await waitFor(() => terminal.output.includes("/sources 12"));
  terminal.send("/sources 12"); terminal.send("\r");
  await waitFor(() => stripVTControlCharacters(terminal.output).includes("Songs in library 4"));
  terminal.send("/sources -1"); terminal.send("\r");
  await waitFor(() => terminal.output.includes("nonnegative whole number"));
  assert.deepEqual(offsets, [0, 12]);
  terminal.send("/quit"); terminal.send("\r");
  await running;
});

for (const [locale, heading, songs] of [["ko", "Import history", "Songs in library"], ["zh-Hant", "匯入紀錄", "資料庫歌曲數"]]) {
  test(`import history follows the ${locale} screen language`, async () => {
    const terminal = new FakeTerminal();
    const items = [{ kind: "collection", sourceFormat: "apple-music-library", trackCount: 3 }];
    const application = { ...fakeApplication(), locale,
      async runLocalCommand() { return { source: {}, profile: {}, memory: {}, importSourceHistory: { total: 1, items, offset: 0, nextOffset: null } }; } };
    const running = runMoondogTui({ application, runtime: fakeRuntime(), terminal, signalTarget: new EventEmitter() });
    await waitForStart(terminal);
    terminal.send("/sources"); terminal.send("\r");
    await waitFor(() => stripVTControlCharacters(terminal.output).includes(`${songs} 3`));
    assert.ok(stripVTControlCharacters(terminal.output).includes(heading));
    terminal.send("/quit"); terminal.send("\r");
    await running;
  });
}

for (const [key, staleResult] of [["\x1b", "resolve"], ["\x03", "reject"]]) {
  test(`local file input recovers immediately and ignores a retired ${staleResult} after ${key === "\x1b" ? "Esc" : "Ctrl+C"}`, async context => {
    const first = Promise.withResolvers(); let count = 0, staleCloses = 0;
    const fixture = await createGuidedImportFixture(context, { prepareImport(_, prepared) {
      if (++count === 1) return first.promise;
      return { ...prepared, preview: { ...prepared.preview, fileName: "B.zip" } };
    } });
    const { terminal, calls } = fixture;
    await fixture.submit("/import /tmp/A.zip", "Reading the file");
    const controls = calls.importOptions;
    controls.onProgress({ stage: "files", count: 1, total: 3 });
    await fixture.outputIncludes("ZIP files read · 1/3");
    terminal.send(key); await fixture.outputIncludes("Stopped. Nothing imported.");
    assert.equal(controls.signal.aborted, true);
    terminal.send("\x15"); terminal.send("/tmp/B.zip"); terminal.send("\r");
    await fixture.outputIncludes("B.zip");
    await waitFor(() => fixture.screen().includes("Review this import"));
    controls.onProgress({ stage: "files", count: 3, total: 3 });
    if (staleResult === "resolve") first.resolve({ ...fixture.prepared, close() { staleCloses++; } });
    else first.reject(new Error("retired file error"));
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.match(fixture.screen(), /Review this import/u);
    assert.doesNotMatch(fixture.screen(), /retired file error|3\/3|A\.zip/u);
    assert.equal(staleCloses, staleResult === "resolve" ? 1 : 0);
    assert.equal(calls.commits, 0);
    terminal.send("\r"); await fixture.outputIncludes("Your listening profile");
    assert.deepEqual(calls.paths, ["/tmp/A.zip", "/tmp/B.zip"]);
    assert.equal(calls.commits, 1);
  });
}

test("terminal shutdown waits for a confirmed import and its handle to close", async context => {
  const saving = Promise.withResolvers(), closing = Promise.withResolvers(); let returned = false, closes = 0;
  const fixture = await createGuidedImportFixture(context, { commit: () => saving.promise,
    prepareImport(_, prepared) { return { ...prepared, close() { closes++; return closing.promise; } }; } });
  try {
    await fixture.submit("/import /tmp/B.zip", "Review this import");
    fixture.terminal.send("\r"); await waitFor(() => fixture.calls.commits === 1);
    fixture.signalTarget.emit("SIGTERM");
    const stopped = fixture.running.then(() => { returned = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([closes, returned], [0, false]);
    saving.resolve({ inserted_events: 1 }); await waitFor(() => closes === 1);
    assert.equal(returned, false);
    closing.resolve(); await stopped;
  } finally { saving.resolve({ inserted_events: 1 }); closing.resolve(); }
});

test("a Library draft survives terminal restart with the exact sleeve picked on either client", async context => {
  const fixture = await createSavedConversationFixture(context);
  const { application, runtime, terminal } = fixture;
  const library = await openLibraryStore({ databasePath: ":memory:" });
  application.libraryStore = library;
  library.savePlaylist({ name: "Staples", entries: [{ title: "Tin Roof", artist: "The Echo Index" }] });
  const folder = library.saveFolder({ name: "Late room" });
  const { id } = library.savePlaylist({ name: "Staples", folderId: folder.id, entries: [{ title: "Midnight Lines", artist: "Mara Vale" }] });
  const calls = [];
  runtime.prompt = async (text, { libraryRef, onTextDelta }) => {
    calls.push({ text, libraryRef });
    application.beginConversationEntry(text, libraryRef);
    application.finishConversationEntry({ status: "completed", text: "Fixture response." });
    onTextDelta("Fixture response.");
    return { status: "completed", text: "Fixture response." };
  };
  await fixture.launch();
  const session = application.ensureMemorySession().session_id;
  await fixture.submit("/library playlists Staples", "Browse playlists");
  await fixture.submit("Late room", "Ask about this music");
  terminal.send("What connects these tracks?");
  await fixture.outputIncludes("What connects these tracks?");
  await fixture.stop();
  const location = { ref: id, label: "Staples" };
  const draft = "@Staples\nWhat connects these tracks?";
  assert.deepEqual(application.conversationPending(), { draft, queued: [], libraryLocation: location });
  await fixture.launch();
  await fixture.submit(`/resume ${session}`, "Back in:");
  await fixture.submit("", "Fixture response.");
  assert.deepEqual(calls, [{ text: draft, libraryRef: id }]);
  terminal.send("Try one more");
  await fixture.outputIncludes("Try one more");
  await fixture.stop();
  assert.deepEqual(application.conversationPending(), { draft: "@Staples\nTry one more", queued: [], libraryLocation: location });
});

test("a first offline question stays in Up recall after the listener clears the editor", async context => {
  const f = await createSavedConversationFixture(context, [], { configured: false });
  await f.launch();
  await f.submit("Something for a rainy walk", "Your request is still here");
  f.terminal.send("\x15");
  f.terminal.output = "";
  f.terminal.send("\x1b[A");
  await f.outputIncludes("Something for a rainy walk");
});

test("a first offline request stays editable through model setup, a new conversation and a full restart", async context => {
  const f = await createSavedConversationFixture(context, [], { configured: false });
  const { application, memoryStore, runtime, terminal } = f;
  const words = "What should I play on the train home?\nKeep the chorus quiet.";
  async function command(name, expected) {
    terminal.output = "";
    terminal.send("\x10"); await f.outputIncludes("Commands");
    terminal.send(`/${name}`); await f.outputIncludes(`/${name}`);
    terminal.output = ""; terminal.send("\r"); await f.outputIncludes(expected);
  }
  await f.launch();
  const id = application.ensureMemorySession().session_id;
  await f.submit(`\x1b[200~${words}\x1b[201~`, "Your request is still here");
  assert.deepEqual(application.conversationPending(), { draft: words, queued: [] });
  terminal.send("\r");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(application.conversationPending(), { draft: words, queued: [] });
  assert.deepEqual(application.conversationEntries(), []);
  await command("model", "Choose a model provider");
  terminal.send("\x1b"); await f.outputIncludes("Model unchanged.");
  assert.equal(application.conversationPending().draft, words);
  await command("new", "A fresh start.");
  assert.notEqual(application.ensureMemorySession().session_id, id);
  await f.submit("/resume", "Pick up where you left off");
  terminal.send("train home"); terminal.send("\r"); await f.outputIncludes("Back in:");
  assert.equal(application.ensureMemorySession().session_id, id);
  assert.deepEqual(application.conversationPending(), { draft: words, queued: [] });
  await f.stop();
  assert.deepEqual(memoryStore.conversationPending(id), { draft: words, queued: [] });
  assert.equal(runtime.prompts.length, 0);
  runtime.publicStatus = () => ({ state: "configured", provider: "faux", model: "faux-1" });
  await f.launch(); await f.submit(`/resume ${id}`, "Back in:");
  await f.submit(" Some piano, please.", "Fixture response:");
  assert.deepEqual(runtime.prompts.map(call => call.text), [words + " Some piano, please."]);
  assert.deepEqual(application.conversationPending(), { draft: "", queued: [] });
  assert.equal(application.conversationEntries().length, 1);
});

test("quitting saves the terminal's edited draft over the saved one and keeps the queue", async context => {
  const f = await createSavedConversationFixture(context, [], { configured: false });
  const other = await openLocalMemoryStore({ databasePath: f.databasePath });
  context.after(() => other.close());
  await f.launch();
  const id = f.application.ensureMemorySession().session_id;
  const local = "A cello duet for the evening train.";
  const queued = ["Keep this later request paused."];
  other.conversationPending(id, { draft: "Soft horns for a harbor crossing.", queued });
  f.terminal.send(local);
  f.terminal.send("\x03");
  await waitFor(() => f.terminal.stopCount === 1);
  assert.deepEqual(other.conversationPending(id), { draft: local, queued });
});

test("leaving with an untouched editor keeps another window's Library draft and queue", async context => {
  const f = await createSavedConversationFixture(context);
  const other = await openLocalMemoryStore({ databasePath: f.databasePath });
  context.after(() => other.close());
  await f.launch();
  const id = f.application.ensureMemorySession().session_id;
  const libraryLocation = { ref: "8a88d425-72ae-41b0-aaef-432d959847aa", label: "Harbor" };
  const remote = { draft: "@Harbor\nWhich song comes next?", libraryLocation, queued: ["Unplayed request"] };
  other.conversationPending(id, remote);
  f.terminal.send("\x10"); await f.outputIncludes("Commands");
  f.terminal.send("/new"); f.terminal.send("\r");
  await f.outputIncludes("A fresh start.");
  assert.notEqual(f.application.ensureMemorySession().session_id, id);
  assert.deepEqual(other.conversationPending(id), remote);
  await f.submit(`/resume ${id}`, "Back in:");
  assert.deepEqual(f.application.conversationPending(), remote);
  assert.deepEqual(f.runtime.prompts, []);
});

test("saving or closing an offline terminal keeps another client's queue and the last edited draft", async context => {
  const f = await createSavedConversationFixture(context, [], { configured: false });
  const other = await openLocalMemoryStore({ databasePath: f.databasePath });
  context.after(() => other.close());
  await f.launch();
  const id = f.application.ensureMemorySession().session_id;
  const words = "Play something quiet.", queued = ["A later request from the window"];
  await f.submit(words, "Your request is still here");
  other.conversationPending(id, { draft: words, queued });
  f.terminal.send(" For the train."); f.terminal.send("\r");
  await waitFor(() => other.conversationPending(id).draft === words + " For the train.");
  assert.deepEqual(other.conversationPending(id).queued, queued);
  other.conversationPending(id, { draft: "Words from the window" });
  f.terminal.send(" A later terminal edit."); await f.outputIncludes("later terminal edit");
  await f.stop();
  assert.deepEqual(other.conversationPending(id), { draft: words + " For the train. A later terminal edit.", queued });
});

test("a playlist that goes between players hears of each /spotify command that moves the player", async () => {
  const terminal = new FakeTerminal();
  const calls = [];
  let last = false;
  const application = Object.assign(fakeApplication(), {
    followPlayer: (action, { positionMs }) => calls.push(["follow", action, ...(action === "seek" ? [positionMs] : [])]),
    skipToNextRun: async () => last,
  });
  const running = runMoondogTui({ application, runtime: fakeRuntime(), terminal, signalTarget: new EventEmitter(),
    async runSpotify(args) { calls.push(args); return "Sent."; } });
  await waitForStart(terminal);
  const say = async (command, count) => {
    terminal.send(command);
    terminal.send("\r");
    await waitFor(() => calls.length === count);
  };
  await say("/spotify pause", 2);
  await say("/spotify seek 1000", 4);
  await say("/spotify play", 6);
  await say("/spotify play spotify:track:Two", 8);
  await say("/spotify now", 9);
  await say("/spotify next", 11);
  // Handed over, the song that plays now is not one the press moved the service to.
  last = true;
  let handed = 0;
  application.skipToNextRun = async () => { handed += 1; return last; };
  terminal.send("/spotify next");
  terminal.send("\r");
  await waitFor(() => handed === 1);
  // Going back on Spotify would play over the listener's file.
  application.ownFilePlays = () => true;
  terminal.send("/spotify previous");
  terminal.send("\r");
  await waitFor(() => terminal.output.includes("on a file of your own"));
  await say("/spotify now", 12);
  assert.deepEqual(calls, [["pause"], ["follow", "pause"], ["seek", "1000"], ["follow", "seek", 1000], ["play"], ["follow", "resume"],
    ["play", "spotify:track:Two"], ["follow", "play"], ["now"], ["next"], ["follow", "next"], ["now"]]);
  terminal.send("/quit");
  terminal.send("\r");
  await running;
});
