import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";

import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { fictionalSpotifyHistoryEntries } from "../../src/demo/fictional-spotify-history.mjs";
import { projectSpotifyExtendedStreamingHistory } from "../../src/integrations/spotify/extended-streaming-history.mjs";
import { openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { runProfileCommand } from "../../src/surfaces/cli/profile-command.mjs";
import { runListenerProfileCommand, savedProfileActions } from "../../src/surfaces/cli/listener-profile-command.mjs";
import { runMoondogTui } from "../../src/surfaces/cli/tui.mjs";

class FakeTerminal {
  columns = 100;
  rows = 34;
  kittyProtocolActive = false;
  startCount = 0;
  stopCount = 0;
  output = "";
  rendered = [];
  renderedColumns = 0;
  renderedRows = 0;

  start(onInput, onResize) { this.startCount += 1; this.onInput = onInput; this.onResize = onResize; }
  stop() { this.stopCount += 1; }
  async drainInput() {}
  write(data) { this.output += data; }
  moveBy() {}
  hideCursor() {}
  showCursor() {}
  clearLine() {}
  clearFromCursor() {}
  clearScreen() {}
  setTitle() {}
  setProgress() {}
  send(data) { this.onInput(data); }

  resize(columns, rows) {
    this.columns = columns;
    this.rows = rows;
    this.onResize();
  }

  get text() { return stripVTControlCharacters(this.output); }
  get body() { return this.rendered.map(stripVTControlCharacters).join("\n"); }
}

async function waitFor(condition, description, terminal) {
  const deadline = Date.now() + 2_500;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`Timed out waiting for ${description}.\n${terminal?.text.slice(-2_000) ?? ""}`);
}

async function createTasteFixture(context, { imported = true, configured = false, discoveryReady = false, profileRuntimeFactory } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-tui-taste-loop-"));
  const environment = {
    MOONDOG_STATE_HOME: path.join(root, "state"),
    MOONDOG_CONFIG_HOME: path.join(root, "config"),
    MOONDOG_ART: "ascii",
    MOONDOG_MOTION: "off",
    TERM: "xterm-256color",
  };
  const terminal = new FakeTerminal();
  const signalTarget = new EventEmitter();
  let store;
  let application;
  let running;
  context.after(async () => {
    try {
      signalTarget.emit("SIGTERM");
      await running;
    } finally {
      if (application) application.close();
      else store?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  store = await openListeningHistoryStore({ environment });
  const subjectId = store.localSubjectId({ create: true });
  const entries = fictionalSpotifyHistoryEntries();
  const projectedImport = projectSpotifyExtendedStreamingHistory({
    subjectId,
    capturedAt: "2026-09-05T00:00:00.000Z",
    archiveSha256: "c".repeat(64),
    archiveSizeBytes: entries.reduce((sum, entry) => sum + entry.data.length, 0),
    memberNames: entries.map((entry) => path.basename(entry.name)),
    records: entries.flatMap((entry) => JSON.parse(entry.data)),
  });
  if (imported) store.ingestImport(projectedImport);
  application = new MoondogApplication({
    importsRoot: path.join(root, "no-apple-imports"),
    domainServices: createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId }),
  });
  const profileActions = [];
  const spotifyActions = [];
  const prompts = [];
  const promptOptions = [];
  if (discoveryReady) context.mock.method(application, "musicSimilarityReady", () => true);
  const runtime = {
    publicStatus() {
      return configured
        ? { state: "configured", provider: "faux", model: "faux-1" }
        : { state: "offline", reason: "model_not_configured" };
    },
    abort() {},
    reset() {},
    restoreSession() {},
    async prompt(value, options) {
      prompts.push(value);
      promptOptions.push(options);
      if (!discoveryReady) throw new Error("The local taste loop must not prompt a model.");
      options.onTextDelta("Discovery request received.");
      return { status: "completed" };
    },
  };

  // Observe the visible screen, so UI assertions cannot pass on a line that has scrolled away.
  const doRender = TuiAltScreen.prototype.doRender;
  context.mock.method(TuiAltScreen.prototype, "doRender", function () {
    doRender.call(this);
    terminal.rendered = [...(this.previousScreen ?? [])];
    terminal.renderedColumns = this.previousScreenWidth;
    terminal.renderedRows = this.previousScreenHeight;
  });

  const waitBody = async (text) => waitFor(() => terminal.body.includes(text), `visible ${text}`, terminal);
  const waitOutput = async (text) => waitFor(() => terminal.text.includes(text), text, terminal);
  const fixture = {
    application, runtime, terminal, profileActions, spotifyActions, prompts, promptOptions, store, subjectId,
    waitBody, waitOutput,
    async summary() { return application.getProfileSummary({ maxItems: 10 }); },
    async persistedCorrections({ includeInactive = false } = {}) {
      const inspection = await openListeningHistoryStore({ environment });
      try {
        return inspection.listListenerCorrections({ subjectId, includeInactive });
      } finally {
        inspection.close();
      }
    },
    async launch() {
      running = runMoondogTui({
        application, runtime, terminal, signalTarget, environment,
        async runSpotify(args) {
          spotifyActions.push([...args]);
          assert.deepEqual(args, ["import-history", "/tmp/Fictional Music History.zip"]);
          store.ingestImport(projectedImport);
          return "Spotify history import completed.";
        },
        async runProfile(args, controls) {
          let output = "";
          const command = savedProfileActions.has(args[0]) ? runListenerProfileCommand : runProfileCommand;
          await command({
            application, ...controls, runtimeFactory: profileRuntimeFactory,
            args, environment, commandPrefix: "/profile",
            output: { write(value) { output += value; } },
          });
          return output;
        },
        async runProfileAction(args) {
          const result = await runProfileCommand({
            args, environment, commandPrefix: "/profile",
            output: { write() {} },
          });
          profileActions.push({ args: [...args], result });
          return result;
        },
      });
      await waitBody("New conversation");
    },
    async submit(command, expected) {
      terminal.output = "";
      terminal.send(command);
      terminal.send("\r");
      await waitOutput(expected);
      assert.doesNotMatch(terminal.text, /That didn't work/u);
    },
    async openFromDraft() {
      terminal.output = "";
      terminal.send("\x10");
      await waitOutput("Commands");
      terminal.send("taste");
      await waitOutput("/taste");
      terminal.send("\r");
      await waitBody("Pick a song or artist");
    },
    async chooseAction(label, expected) {
      terminal.output = "";
      terminal.send("\r");
      await waitOutput(label);
      terminal.send(label);
      terminal.output = "";
      terminal.send("\r");
      await waitOutput(expected);
    },
    async resize(columns, rows) {
      terminal.resize(columns, rows);
      await waitFor(() => terminal.renderedColumns === columns && terminal.renderedRows === rows,
        `profile resized to ${columns}x${rows}`, terminal);
      assert.ok(terminal.rendered.length <= rows, `${terminal.rendered.length} rendered rows exceed ${rows}`);
      for (const line of terminal.rendered) assert.ok(visibleWidth(line) <= columns);
    },
    async leaveProfile(expected) {
      terminal.output = "";
      terminal.send("\x1b");
      const deadline = performance.now() + 1000;
      let previous = "";
      while (!terminal.body.includes(expected)) {
        assert.ok(performance.now() < deadline, `visible ${expected}`);
        if (terminal.body === previous && terminal.body) terminal.send("\x1b[5~");
        previous = terminal.body;
        await new Promise((resolve) => setTimeout(resolve, 8));
      }
      assert.ok(!terminal.body.includes("Your listening profile"));
    },
  };
  return fixture;
}

test("Your choices finds an older Like and undoes it while the song remains in listening history", async context => {
  const fixture = await createTasteFixture(context);
  const { store, subjectId, terminal } = fixture;
  const old = store.recordListenerCorrection({ subjectId, entityType: "track", label: "Midnight Lines",
    artistCredit: "Mara Vale", stance: "like", occurredAt: "2020-08-01T12:00:00Z" });
  for (let day = 10; day <= 21; day++) store.recordListenerCorrection({ subjectId, entityType: "artist",
    label: `Fictional Band ${day}`, stance: "like", occurredAt: `2020-08-${day}T12:00:00Z` });
  await fixture.launch();
  await fixture.submit("/taste", "Your listening profile");
  for (let i = 0; i < 3; i++) terminal.send("\t");
  await fixture.waitBody("1/13");
  terminal.send("Midnight Lines");
  await fixture.waitBody("You like this");
  await fixture.chooseAction("Undo my choice", "Undone:");
  assert.deepEqual(fixture.profileActions[0].args, ["retract", old.correction_id]);
  assert.equal((await fixture.persistedCorrections()).length, 12);
  await fixture.waitBody("Nothing matches that.");
  terminal.send("\t");
  await fixture.waitBody("Midnight Lines");
  assert.doesNotMatch(terminal.body, /You like this/u);
});

test("native taste track Avoid persists, remains selectable after refresh, and retracts the exact correction", async (context) => {
  const fixture = await createTasteFixture(context);
  const { terminal, profileActions } = fixture;
  const before = await fixture.summary();
  await fixture.launch();
  await fixture.submit("/taste", "Your listening profile");
  terminal.send("Midnight Lines");
  await fixture.waitBody("Midnight Lines");
  await fixture.chooseAction("Keep it out", "Kept out:");

  assert.deepEqual(profileActions[0].args, ["correct", "--track", "Midnight Lines", "--by", "Mara Vale", "--avoid"]);
  const [assertion] = await fixture.persistedCorrections();
  assert.equal(assertion.entity_type, "track");
  assert.equal(assertion.label, "Midnight Lines");
  assert.equal(assertion.artist_credit, "Mara Vale");
  assert.equal(assertion.stance, "avoid");
  const corrected = await fixture.summary();
  assert.equal(corrected.coverage.effective_listening_events, before.coverage.effective_listening_events);
  assert.ok(!corrected.listening_behavior.time_capsule_tracks.some((track) => track.title === "Midnight Lines"));

  await fixture.resize(80, 24);
  await fixture.waitBody("Midnight Lines");
  await fixture.chooseAction("Undo my choice", "Undone:");
  assert.deepEqual(profileActions[1].args, ["retract", assertion.correction_id]);
  assert.deepEqual(await fixture.persistedCorrections(), []);
  const history = await fixture.persistedCorrections({ includeInactive: true });
  assert.equal(history[0].correction_id, assertion.correction_id);
  assert.equal(history[0].state, "retracted");
  const restored = await fixture.summary();
  assert.deepEqual(restored.listening_behavior.time_capsule_tracks, before.listening_behavior.time_capsule_tracks);
  assert.deepEqual(fixture.prompts, []);
});

test("typing the exact track Like action saves the choice when discovery is also available", async (context) => {
  const fixture = await createTasteFixture(context, { discoveryReady: true });
  await fixture.launch();
  await fixture.submit("/taste", "Your listening profile");
  fixture.terminal.send("Midnight Lines");
  await fixture.waitBody("Midnight Lines");
  await fixture.chooseAction("I like this", "Liked:");
  const [choice] = await fixture.persistedCorrections();
  assert.equal(choice.label, "Midnight Lines");
  assert.equal(choice.stance, "like");
  assert.deepEqual(fixture.prompts, []);
});

test("profile discovery keeps an editable draft, survives palette navigation, and sends the exact selected track once", async (context) => {
  const fixture = await createTasteFixture(context, { configured: true, discoveryReady: true });
  const { terminal } = fixture;
  await fixture.launch();
  const draft = 'Keep "this" request: a quiet evening.';
  terminal.send(draft);
  await fixture.waitBody(draft);
  await fixture.openFromDraft();
  terminal.send("Midnight Lines");
  await fixture.waitBody("Midnight Lines");
  await fixture.chooseAction("Find more like this", "Request ready · edit");
  await fixture.waitBody('Artist: "Mara Vale"');
  assert.match(terminal.body, /Keep "this" request: a quiet evening\./u);
  assert.match(terminal.body, /Track: "Midnight Lines"/u);
  assert.ok(!terminal.body.includes("Your listening profile"));
  assert.deepEqual(fixture.prompts, []);
  assert.deepEqual(await fixture.persistedCorrections(), []);

  await fixture.resize(44, 14);
  await fixture.resize(100, 34);
  await fixture.openFromDraft();
  terminal.send("Midnight Lines");
  await fixture.waitBody("Midnight Lines");
  await fixture.chooseAction("Find more like this", "Request ready · edit");
  assert.equal(terminal.body.split('Track: "Midnight Lines"').length - 1, 1);
  terminal.output = "";
  terminal.send("\x10");
  await fixture.waitOutput("Commands");
  terminal.send("\x1b");
  await fixture.waitBody('Artist: "Mara Vale"');
  terminal.send("\x1b[A");
  terminal.send("\x1b[A");
  terminal.send("\x1b[A");
  terminal.send("\x05");
  terminal.send(" Prefer acoustic songs.");
  await fixture.waitBody("Prefer acoustic songs.");
  terminal.send("\r");
  await fixture.waitBody("Discovery request received.");
  assert.deepEqual(fixture.prompts, [`${draft} Prefer acoustic songs.\n\nTrack: "Midnight Lines"\nArtist: "Mara Vale"`]);
  assert.deepEqual(fixture.promptOptions[0].profileSeed, {
    entityType: "track", label: "Midnight Lines", artistCredit: "Mara Vale",
  });
  terminal.send("Make the next three brighter.");
  terminal.send("\r");
  await waitFor(() => fixture.prompts.length === 2, "follow-up prompt", terminal);
  assert.equal(fixture.promptOptions[1].profileSeed, undefined);
});

test("resuming a discovery request keeps the selected track and preserves an older plain-text draft", async t => {
  const fixture = await createTasteFixture(t, { configured: true, discoveryReady: true });
  await fixture.launch();
  const { application, terminal } = fixture;
  const sessionId = application.ensureMemorySession().session_id;
  await fixture.submit("/taste", "Your listening profile");
  terminal.send("Midnight Lines");
  await fixture.waitBody("Midnight Lines");
  await fixture.chooseAction("Find more like this", "Request ready · edit");
  terminal.send("\x10");
  await fixture.waitOutput("Commands");
  terminal.send("/new");
  await fixture.waitOutput("/new");
  terminal.send("\r");
  await fixture.waitBody("A fresh start");
  await fixture.submit(`/resume ${sessionId}`, "Back in:");
  await fixture.waitBody('Artist: "Mara Vale"');
  terminal.send("\r");
  await fixture.waitBody("Discovery request received.");
  assert.deepEqual(fixture.promptOptions[0].profileSeed, {
    entityType: "track", label: "Midnight Lines", artistCredit: "Mara Vale",
  });

  const legacy = application.startNewSession();
  application.conversationPending({ draft: fixture.prompts[0], queued: [] });
  application.resumeSession(sessionId);
  await fixture.submit(`/resume ${legacy.session_id}`, "Back in:");
  await fixture.waitBody('Artist: "Mara Vale"');
  terminal.send("\r");
  await waitFor(() => fixture.promptOptions.length === 2, "old-format text sent", terminal);
  assert.equal(fixture.promptOptions[1].profileSeed, undefined);
});

test("editing a discovery track removes the original host handoff", async (context) => {
  const fixture = await createTasteFixture(context, { configured: true, discoveryReady: true });
  const { terminal } = fixture;
  await fixture.launch();
  await fixture.submit("/taste", "Your listening profile");
  terminal.send("Midnight Lines");
  await fixture.waitBody("Midnight Lines");
  await fixture.chooseAction("Find more like this", "Request ready · edit");
  await fixture.waitBody("Find me 3 songs");
  terminal.send("\x05");
  terminal.send("\x15");
  terminal.send('Artist: "Aster Field"');
  terminal.send("\r");
  await fixture.waitBody("Discovery request received.");
  assert.match(fixture.prompts[0], /Artist: "Aster Field"/u);
  assert.equal(fixture.promptOptions[0].profileSeed, undefined);
});

test("offline discovery keeps its request until a model is connected", async (context) => {
  const fixture = await createTasteFixture(context, { discoveryReady: true });
  const { terminal } = fixture;
  await fixture.launch();
  await fixture.submit("/taste", "Your listening profile");
  terminal.send("Midnight Lines");
  await fixture.waitBody("Midnight Lines");
  await fixture.chooseAction("Find more like this", "Request ready · /model");
  await fixture.waitBody('Track: "Midnight Lines"');
  terminal.send("\r");
  await fixture.waitBody("Your request is still here");
  assert.match(terminal.body, /Find me 3 songs/u);
  assert.match(terminal.body, /Artist: "Mara Vale"/u);
  assert.deepEqual(fixture.prompts, []);
});

test("recalling a discovery request after connection failure retains the visible selected track", async (context) => {
  const fixture = await createTasteFixture(context, { configured: true, discoveryReady: true });
  const { terminal } = fixture;
  const prompt = fixture.runtime.prompt.bind(fixture.runtime);
  let failed = false;
  context.mock.method(fixture.runtime, "prompt", async (value, options) => {
    if (!failed) {
      failed = true;
      throw Object.assign(new Error("Connection interrupted."), { code: "model_connection_failed", toolsExecuted: false });
    }
    return prompt(value, options);
  });
  await fixture.launch();
  await fixture.submit("/taste", "Your listening profile");
  terminal.send("Midnight Lines");
  await fixture.waitBody("Midnight Lines");
  await fixture.chooseAction("Find more like this", "Request ready · edit");
  terminal.send("\r");
  await fixture.waitBody("Couldn't reach the model.");
  terminal.send("\x1b[A");
  await fixture.waitBody('Track: "Midnight Lines"');
  terminal.send("\r");
  await fixture.waitBody("Discovery request received.");
  assert.deepEqual(fixture.promptOptions[0].profileSeed, {
    entityType: "track", label: "Midnight Lines", artistCredit: "Mara Vale",
  });
});

test("artist Like uses artist semantics and restores the exact draft after profile navigation and resize", async (context) => {
  const fixture = await createTasteFixture(context, { configured: true });
  const { terminal, profileActions } = fixture;
  await fixture.launch();
  const draft = 'Keep "this" listening draft intact.';
  terminal.send(draft);
  await fixture.waitBody(draft);
  await fixture.openFromDraft();
  terminal.send("\t");
  terminal.send("\t");
  terminal.send("Mara Vale");
  await fixture.waitBody("Mara Vale");
  terminal.output = "";
  terminal.send("\x10");
  await fixture.waitOutput("Commands");
  terminal.send("\x1b");
  await fixture.waitBody("Your listening profile");
  assert.match(terminal.body, /Mara Vale/u);
  await fixture.resize(44, 14);
  await fixture.resize(100, 34);
  await fixture.chooseAction("I like this", "Liked:");
  assert.deepEqual(profileActions[0].args, ["correct", "--artist", "Mara Vale", "--like"]);
  const [assertion] = await fixture.persistedCorrections();
  assert.equal(assertion.entity_type, "artist");
  assert.equal(assertion.label, "Mara Vale");
  assert.equal(assertion.stance, "like");
  await fixture.leaveProfile(draft);
  assert.match(terminal.body, /Noted\. You like/u);
  assert.deepEqual(fixture.prompts, []);
});

test("a saved choice survives refresh failure and retry does not write it twice", async (context) => {
  const fixture = await createTasteFixture(context);
  await fixture.launch();
  await fixture.submit("/taste", "Your listening profile");
  fixture.terminal.send("Midnight Lines");
  await fixture.waitBody("Midnight Lines");
  const getSummary = fixture.application.getProfileSummary.bind(fixture.application);
  let failRefresh = true;
  context.mock.method(fixture.application, "getProfileSummary", async (input) => {
    if (failRefresh) { failRefresh = false; throw new Error("Temporary profile read failure"); }
    return getSummary(input);
  });
  await fixture.chooseAction("Keep it out", "didn't refresh");
  assert.equal((await fixture.persistedCorrections())[0].stance, "avoid");
  fixture.terminal.output = "";
  fixture.terminal.send("\r");
  await fixture.waitOutput("Profile updated. Pick a song or artist");
  await fixture.waitBody("You asked me to keep this out");
  assert.equal(fixture.profileActions.length, 1);
  assert.deepEqual(fixture.prompts, []);
});

test("opening Why it's here again replaces the earlier explanation above the subject's own lines", async (context) => {
  const fixture = await createTasteFixture(context);
  const { terminal } = fixture;
  // The right-hand column of the profile, where the selected subject's lines show.
  const detail = () => terminal.body.split("\n").filter((line) => line.includes(" │ "))
    .map((line) => line.split(" │ ")[1].trimEnd()).join("\n").trim();
  await fixture.launch();
  await fixture.submit("/taste", "Your listening profile");
  terminal.send("Blue Hour Index");
  await waitFor(() => detail().startsWith("Blue Hour Index\n"), "the selected track", terminal);
  const own = detail().split("\n\n").slice(1).join("\n\n");
  for (const source of ["Most played", "Lately"]) {
    await fixture.chooseAction("Why it's here", "Which evidence?");
    terminal.send(source);
    terminal.send("\r");
    await waitFor(() => !terminal.body.includes("Which evidence?") && detail().includes(`Why it's here\n${source}`),
      `the ${source} explanation`, terminal);
  }
  const shown = detail();
  assert.equal(shown.split("Why it's here").length - 1, 1, shown);
  assert.ok(shown.endsWith(`\n\n${own}`), shown);
  assert.deepEqual(fixture.profileActions, []);
});

test("escaping profile actions returns to browsing, then home with the draft; taste report remains available", async (context) => {
  const fixture = await createTasteFixture(context);
  const { terminal } = fixture;
  await fixture.launch();
  const draft = "A draft for later listening";
  terminal.send(draft);
  await fixture.waitBody(draft);
  await fixture.openFromDraft();
  terminal.send("Midnight Lines");
  await fixture.waitBody("Midnight Lines");
  terminal.output = "";
  terminal.send("\r");
  await fixture.waitOutput("Why it's here");
  terminal.send("\x1b");
  await new Promise((resolve) => setImmediate(resolve));
  await fixture.waitBody("Your listening profile");
  terminal.send("\x1b[B");
  terminal.send("\x1b[A");
  await fixture.leaveProfile(draft);
  assert.match(terminal.body, /Import your music/u);
  assert.deepEqual(fixture.profileActions, []);
  assert.deepEqual(await fixture.persistedCorrections(), []);
  terminal.send("\x05");
  terminal.send("\x15");
  await fixture.submit("/taste report", "Your listening, so far");
  for (let step = 0; step < 40 && !terminal.text.includes("The years, one track each"); step += 1) {
    const before = terminal.output.length;
    terminal.send("\x1b[6~");
    const painted = performance.now() + 40;
    while (terminal.output.length === before && performance.now() < painted) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  assert.match(terminal.text, /The years, one track each/u);
  assert.deepEqual(fixture.prompts, []);
});

test("a completed history import opens the cumulative native profile and preserves the receipt and report", async (context) => {
  const fixture = await createTasteFixture(context, { imported: false });
  const { terminal } = fixture;
  await fixture.launch();
  await fixture.submit('/spotify import-history "/tmp/Fictional Music History.zip"', "Your listening profile");
  await fixture.waitBody("Imported. Here");
  assert.match(terminal.body, /Midnight Lines/u);
  const firstImport = await fixture.summary();
  assert.ok(firstImport.coverage.effective_listening_events > 0);
  await fixture.leaveProfile("Spotify history import completed.");
  assert.match(terminal.body, /Your listening, so far/u);
  for (let step = 0; step < 40 && !terminal.text.includes("The years, one track each"); step += 1) {
    const before = terminal.output.length;
    terminal.send("\x1b[6~");
    const painted = performance.now() + 40;
    while (terminal.output.length === before && performance.now() < painted) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  assert.match(terminal.text, /The years, one track each/u);
  await fixture.submit('/spotify import-history "/tmp/Fictional Music History.zip"', "Your listening profile");
  const repeatedImport = await fixture.summary();
  assert.equal(repeatedImport.coverage.effective_listening_events, firstImport.coverage.effective_listening_events);
  assert.equal(fixture.spotifyActions.length, 2);
  assert.deepEqual(fixture.prompts, []);
});


test("TUI builds a saved reading, exposes its evidence, and cancels with a recoverable checkpoint", async t => {
  let cancel = false;
  let release;
  let sessions = 0;
  const fixture = await createTasteFixture(t, { profileRuntimeFactory: async () => ({
    publicStatus: () => ({ state: "configured", provider: "faux", model: "faux-1", worker_version: "1" }),
    abort() { release?.(); },
    async investigate(session) {
      sessions++;
      if (sessions === 2) {
        session.modelRetry({ attempt: 1, maxRetries: 2 });
        await new Promise(resolve => { release = resolve; });
        session.modelRetry(null);
      }
      if (session.phase === "check") {
        if (cancel) { await new Promise(resolve => { release = resolve; }); return; }
        session.record({ candidate_id: session.candidate.candidate_id, verdict: "pass", issues: [] });
        return;
      }
      const entry = session.search({}).items[0];
      session.submit({ summary: "A saved reading of fictional listening.", insights: [{
        kind: "observation", statement: "Retained listening provides evidence of attention.",
        scope: entry.section, uncertainty: "It does not establish liking.",
        supporting_refs: [entry.reference_id], contradicting_refs: [],
      }] });
    },
  }) });
  await fixture.launch();
  fixture.terminal.send("/profile build");
  fixture.terminal.send("\r");
  await waitFor(() => sessions === 2, "automatic continuation into the check", fixture.terminal);
  await fixture.waitBody("Retrying the model, 1 of 2.");
  assert.doesNotMatch(fixture.terminal.body, /Done\.|Saved your new listening profile/u);
  release();
  await fixture.waitOutput("Saved your new listening profile.");
  assert.equal(sessions, 2);
  assert.doesNotMatch(fixture.terminal.text, /Use \/profile build to continue/u);
  await fixture.submit("/profile saved", "A saved reading of fictional listening.");
  await fixture.submit("/profile explain 1", "Supporting evidence:");
  cancel = true;
  fixture.terminal.output = "";
  fixture.terminal.send("/profile build --force");
  fixture.terminal.send("\r");
  await waitFor(() => sessions === 4, "check of the second saved draft", fixture.terminal);
  await fixture.waitBody("Checking the draft for contradictions.");
  fixture.terminal.send("\x03");
  await fixture.waitOutput("Stopped the profile build.");
  assert.match(fixture.terminal.text, /Saved progress and your previous reading are kept/u);
  assert.equal((await fixture.application.getListenerProfile()).sequence, 1);
  await fixture.submit("/profile saved", "A saved reading of fictional listening.");
});

test("stopping before a profile build starts recalls the exact forced request for a retry", async t => {
  const connecting = Promise.withResolvers(), release = Promise.withResolvers();
  let attempts = 0;
  const fixture = await createTasteFixture(t, { profileRuntimeFactory: async () => {
    const attempt = ++attempts;
    if (attempt === 2) { connecting.resolve(); await release.promise; }
    return {
      publicStatus: () => ({ state: "configured", provider: "faux", model: "faux-1", worker_version: "1" }),
      async investigate(session) {
        if (session.phase === "check") return session.record({ candidate_id: session.candidate.candidate_id, verdict: "pass", issues: [] });
        const entry = session.search({}).items[0];
        return session.submit({ summary: `Fictional reading from request ${attempt}.`, insights: [{
          kind: "observation", statement: "A recording appears in the import.", scope: entry.section,
          uncertainty: "Its significance is unknown.", supporting_refs: [entry.reference_id], contradicting_refs: [],
        }] });
      },
    };
  } });
  await fixture.launch();
  await fixture.submit("/profile build", "Saved your new listening profile.");
  fixture.terminal.send("/profile build --force");
  fixture.terminal.send("\r");
  await connecting.promise;
  fixture.terminal.output = "";
  fixture.terminal.send("\x03");
  release.resolve();
  await fixture.waitOutput("Press ↑ to bring your message back");
  assert.doesNotMatch(fixture.terminal.text, /Saved progress|to continue/u);
  assert.equal((await fixture.application.getListenerProfile()).sequence, 1);
  fixture.terminal.output = "";
  fixture.terminal.send("\x1b[A");
  fixture.terminal.send("\r");
  await fixture.waitOutput("Saved your new listening profile.");
  const reading = await fixture.application.getListenerProfile();
  assert.equal(reading.sequence, 2);
  assert.equal(reading.summary, "Fictional reading from request 3.");
});
