import assert from "node:assert/strict";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";

test("a playlist named with @ reaches the model as it stands, and the model can change it", async (t) => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  t.after(() => libraryStore.close());
  const rain = libraryStore.savePlaylist({ name: "Rain", entries: [
    { kind: "song", title: "Loud One", artist_credit: "A" }, { kind: "song", title: "Quiet One", artist_credit: "B" }] });
  const app = new MoondogApplication({ importsRoot: "/private/moondog-synthetic-missing-source", libraryStore, playbackService: "apple_music" });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const session = (context) => getCurrentSystemMessage(context.messages)?.sections?.session ?? "";
  const seen = [];
  faux.setResponses([
    (context) => { seen.push(session(context)); return fauxAssistantMessage([fauxToolCall("moondog_collection_edit", { playlist_id: rain.id, remove: [{ title: "Loud One" }] })]); },
    () => fauxAssistantMessage([fauxText("Took it out.")]),
    (context) => { seen.push(session(context)); return fauxAssistantMessage([fauxText("One left.")]); },
    (context) => { seen.push(session(context)); return fauxAssistantMessage([fauxText("Hello.")]); },
  ]);

  await runtime.prompt("@Rain too loud, take the loudest out");
  assert.match(seen[0], /Playlist "Rain"/u);
  assert.match(seen[0], /1\. Loud One - A/u);
  assert.deepEqual(libraryStore.playlist(rain.id).entries.map((entry) => entry.title), ["Quiet One"]);

  // A later message in the conversation still has it, read again, without the song that left.
  await runtime.prompt("what's left?");
  assert.match(seen[1], /1\. Quiet One - B/u);
  assert.doesNotMatch(seen[1], /Loud One/u);

  // A new conversation starts without it.
  app.startNewSession("user_new");
  runtime.reset();
  await runtime.prompt("hello");
  assert.doesNotMatch(seen[2], /Playlist "Rain"/u);
});

test("a Library message grounds the model in the exact album across an agent restart", async (t) => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  t.after(() => libraryStore.close());
  libraryStore.savePlaylist({ name: "Evening", entries: [
    { kind: "song", title: "First Light", artist_credit: "Luna Vale", album: "Evening" },
    { kind: "song", title: "Last Train", artist_credit: "Mara Hale", album: "Evening" },
  ] });
  const album = libraryStore.collection().albums.find((item) => item.artist === "Mara Hale");
  const app = new MoondogApplication({ importsRoot: "/private/moondog-synthetic-missing-source", libraryStore });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const agent = () => new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const seen = [];
  const answer = (context) => {
    seen.push(getCurrentSystemMessage(context.messages)?.sections?.session ?? "");
    return fauxAssistantMessage([fauxText("Last Train.")]);
  };
  faux.setResponses([answer, answer]);
  await agent().prompt("@Evening · Mara Hale\nWhich song is on this record?", { libraryRef: album.id });
  await agent().prompt("Which one was that?");
  assert.equal(seen.length, 2);
  for (const note of seen) {
    assert.match(note, /Read-only album "Evening" by "Mara Hale"/u);
    assert.match(note, /1\. Last Train - Mara Hale/u);
    assert.doesNotMatch(note, /First Light|Playlist "Evening"/u);
  }

  const pages = [];
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("moondog_collection_list", { group: "albums", query: "evening" })]),
    (context) => {
      pages.push(context.messages.findLast((message) => message.role === "toolResult").details);
      return fauxAssistantMessage([fauxToolCall("moondog_collection_list", { group: "artists", query: "hále" })]);
    },
    (context) => {
      pages.push(context.messages.findLast((message) => message.role === "toolResult").details);
      return fauxAssistantMessage([fauxText("Two albums share the title.")]);
    },
  ]);
  await agent().prompt("Find these albums and the artist in my library.");
  assert.deepEqual(pages[0].albums.map((item) => item.artist).sort(), ["Luna Vale", "Mara Hale"]);
  assert.match(pages[0].display, /No records have been shown.*moondog_show_records/u);
  assert.equal(pages[1].display, undefined);
  assert.deepEqual(pages[1].artists.map((item) => item.name), ["Mara Hale"]);
});

test("the host finds the listener's own files by name and plays the ones it picks", async t => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const own = (title, id) => ({ title, artist_credit: "Mara Vale", album: "Glass Highway", refs: { local_id: `${id}2345678-1234-4234-8234-123456789abc` } });
  libraryStore.saveSourceLibrary("local", [own("Midnight Lines", 1), own("Last Tram", 2)], { name: "Local music" });
  const played = [];
  const app = new MoondogApplication({ libraryStore, localMusic: { has: () => true } });
  app.playLibrary = async (request) => { played.push(request); return { state: "playing", player: "moondog", playlist: { id: null, name: "Last Tram - Mara Vale" }, playing: 1, not_found: 0 }; };
  t.after(() => app.close());
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  let found, page;
  const details = (context) => context.messages.findLast((message) => message.role === "toolResult").details;
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("moondog_collection_list", { group: "songs", query: "mara tram" })]),
    (context) => { found = details(context); return fauxAssistantMessage([fauxToolCall("moondog_collection_list", { playlist_id: "library:local" })]); },
    (context) => { page = details(context); return fauxAssistantMessage([fauxToolCall("moondog_collection_play", { song_ids: [found.songs[0].id, "s2"] })]); },
    () => fauxAssistantMessage([fauxText("Last Tram, from your own files.")]),
  ]);
  await runtime.prompt("Play Last Tram from my local files.");
  assert.deepEqual(found.songs, [{ id: "s1", title: "Last Tram", artist: "Mara Vale", on_device: true, album: "Glass Highway" }]);
  assert.deepEqual(page.playlist.entries.map((entry) => [entry.id, entry.title]), [["s2", "Midnight Lines"], ["s1", "Last Tram"]]);
  const idOf = (title) => libraryStore.playlist("library:local").entries.find((entry) => entry.title === title).id;
  assert.deepEqual(played[0].songIds, [idOf("Last Tram"), idOf("Midnight Lines")]);
});

test("the host lists every song in the library without a query, a page at a time", async t => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const song = (number) => ({ kind: "song", title: `Song ${number}`, artist_credit: "Mara Vale", album: "Glass Highway" });
  const all = Array.from({ length: 60 }, (_, index) => song(index + 1));
  libraryStore.savePlaylist({ name: "Morning", entries: all.slice(0, 40) });
  libraryStore.savePlaylist({ name: "Evening", entries: all.slice(30) });
  const app = new MoondogApplication({ libraryStore });
  t.after(() => app.close());
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const pages = [];
  const list = (args) => fauxAssistantMessage([fauxToolCall("moondog_collection_list", { group: "songs", ...args })]);
  const keep = (context) => pages.push(context.messages.at(-1).details);
  faux.setResponses([
    () => list({}),
    (context) => { keep(context); return list({ query: " ", offset: 50 }); },
    (context) => { keep(context); return list({ offset: 60 }); },
    (context) => { keep(context); return fauxAssistantMessage([fauxText("Sixty songs.")]); },
  ]);
  await runtime.prompt("List the songs in my library.");
  assert.deepEqual(pages.map((page) => [page.songs.length, page.offset, page.total]), [[50, 0, 60], [10, 50, 60], [0, 60, 60]]);
  assert.deepEqual(new Set(pages.flatMap((page) => page.songs.map((each) => each.title))), new Set(all.map((each) => each.title)));
  assert.equal(new Set(pages.flatMap((page) => page.songs.map((each) => each.id))).size, 60);
});

test("the host finds the listener's own files by sound, and plays them by the same short ids", async t => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const own = (title, id) => ({ title, artist_credit: "Mara Vale", album: "Glass Highway", refs: { local_id: `${id}2345678-1234-4234-8234-123456789abc` } });
  libraryStore.saveSourceLibrary("local", [own("Midnight Lines", 1), own("Last Tram", 2)], { name: "Local music" });
  const [first, second] = [1, 2].map((id) => own("", id).refs.local_id);
  const asked = [];
  const soundAnalysis = { ready: () => true, status: () => ({ songs: { heard: 2, total: 3 }, listening: true }),
    describe: async (text) => { asked.push(text); return [{ id: second, score: 0.3 }]; }, similar: (id) => { asked.push(id); return [{ id: first, score: 0.9 }]; } };
  const played = [];
  const app = new MoondogApplication({ libraryStore, localMusic: { has: () => true, libraryId: "library:local" }, soundAnalysis });
  app.playLibrary = async (request) => { played.push(request); return { state: "playing", player: "moondog", playlist: { id: null, name: "Last Tram - Mara Vale" }, playing: 1, not_found: 0 }; };
  t.after(() => app.close());
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  let found, like;
  const details = (context) => context.messages.findLast((message) => message.role === "toolResult").details;
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("moondog_collection_sound", { description: "slow solo piano" })]),
    (context) => { found = details(context); return fauxAssistantMessage([fauxToolCall("moondog_collection_sound", { like_song_id: "s1" })]); },
    (context) => { like = details(context); return fauxAssistantMessage([fauxToolCall("moondog_collection_play", { song_ids: ["s1", "s2"] })]); },
    () => fauxAssistantMessage([fauxText("Two of your own.")]),
  ]);
  await runtime.prompt("从我的本地音乐里放点安静的钢琴");
  assert.deepEqual(asked, ["slow solo piano", second]);
  assert.deepEqual(found, { songs: [{ id: "s1", title: "Last Tram", artist: "Mara Vale", on_device: true, album: "Glass Highway" }], heard: 2, total: 3, listening: true, small_library: true });
  assert.deepEqual(like.songs.map((song) => [song.id, song.title]), [["s2", "Midnight Lines"]]);
  const idOf = (title) => libraryStore.playlist("library:local").entries.find((entry) => entry.title === title).id;
  assert.deepEqual(played[0].songIds, [idOf("Last Tram"), idOf("Midnight Lines")]);
});

test("sound search reaches an open conversation as soon as it is turned on, and leaves it when turned off", async t => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  libraryStore.saveSourceLibrary("local", [{ title: "Last Tram", artist_credit: "Mara Vale", refs: { local_id: "12345678-1234-4234-8234-123456789abc" } }], { name: "Local music" });
  let on = false;
  const asked = [];
  const soundAnalysis = { ready: () => on, status: () => ({ songs: { heard: 1, total: 1 }, listening: false }), describe: async (text) => { asked.push(text); return []; } };
  const app = new MoondogApplication({ libraryStore, localMusic: { has: () => true, libraryId: "library:local" }, soundAnalysis });
  t.after(() => app.close());
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const offered = () => runtime.agent.state.tools.some((tool) => tool.name === "moondog_collection_sound");
  const search = () => fauxAssistantMessage([fauxToolCall("moondog_collection_sound", { description: "slow solo piano" })]);
  const done = () => fauxAssistantMessage([fauxText("Done.")]);

  faux.setResponses([done]);
  await runtime.prompt("Hello.");
  assert.equal(offered(), false);

  on = true;
  faux.setResponses([search, done]);
  await runtime.prompt("Something calm from my files.");
  assert.equal(offered(), true);
  assert.deepEqual(asked, ["slow solo piano"]);

  // Turned off while a reply runs: the call is refused, and the next one is not offered it.
  let refused;
  faux.setResponses([() => { on = false; return search(); }, (context) => { refused = context.messages.findLast((message) => message.role === "toolResult"); return done(); }]);
  await runtime.prompt("And another.");
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /no longer available/u);
  assert.equal(asked.length, 1);
  assert.equal(offered(), false);
});

test("visible record picks can deliver their introduction with the selection, using ids local to that turn", async t => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  libraryStore.savePlaylist({ name: "Dusk", entries: ["Evening", "Morning"].map(album =>
    ({ kind: "song", title: "A " + album, artist_credit: "Mara Vale", album })) });
  const [first, second] = libraryStore.collection().albums;
  const app = new MoondogApplication({ libraryStore });
  t.after(() => app.close());
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const seen = [], displayed = [];
  const off = app.onRecordsPointed(ids => displayed.push(ids));
  const link = "The last guitar note becomes the first bass note.";
  const list = query => fauxAssistantMessage([fauxToolCall("moondog_collection_list", { group: "albums", query })]);
  const show = (albums, connection = link) => fauxAssistantMessage([fauxToolCall("moondog_show_records", { albums, connection })]);
  const collect = (context, result) => {
    seen.push(context.messages.at(-1).details.albums);
    return result;
  };
  faux.setResponses([list(first.name), context => collect(context, list(second.name)),
    context => collect(context, show(["2", "1"]))]);
  const chunks = [];
  const result = await runtime.prompt("Show me two records and the connection.", { onTextDelta: text => chunks.push(text) });
  assert.deepEqual(seen.map(page => page.map(album => album.id)), [["1"], ["2"]]);
  assert.deepEqual(displayed, [[second.id, first.id]]);
  assert.equal(result.text, link);
  assert.equal(chunks.join(""), link);
  assert.equal(runtime.agent.state.messages.at(-1).content[0].text, link);

  // The second id is gone after the turn. A partial display needs a follow-up.
  const fallback = () => fauxAssistantMessage([fauxText("Only Evening is here.")]);
  faux.setResponses([list(first.name), show(["1", "2"]), fallback]);
  assert.equal((await runtime.prompt("Show them again.")).text, "Only Evening is here.");
  assert.deepEqual(displayed.at(-1), [first.id]);
  const detail = () => fauxAssistantMessage([fauxText("This record is Evening.")]);
  faux.setResponses([list(first.name), show(["1"], "A long reply. ".repeat(20)), detail]);
  assert.equal((await runtime.prompt("Tell me more.")).text, "This record is Evening.");
  faux.setResponses([list(first.name), fauxAssistantMessage([fauxToolCall("moondog_source_status", {})]), show(["1"]), detail]);
  assert.equal((await runtime.prompt("Check my source and show a record.")).text, "This record is Evening.");
  off();
  faux.setResponses([list(first.name), show(["1"]), detail]);
  assert.equal((await runtime.prompt("Which record?")).text, "This record is Evening.");
});

test("the host gets exact ordered matches and knows when to name them in the terminal", async (t) => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  t.after(() => libraryStore.close());
  libraryStore.savePlaylist({ name: "After dark", entries: [
    { kind: "song", title: "The River", artist_credit: "Luna Vale", album: "Evening" },
    { kind: "song", title: "The Station", artist_credit: "Mara Hale", album: "Evening" },
    ...["A Path", "Still", "Out of Sight"].map(title => ({ kind: "song", title, artist_credit: "Mara Hale", album: "Evening" })),
  ] });
  const [first, second] = libraryStore.collection().albums;
  assert.ok(!("saved_songs" in first) && !("saved_songs" in second));
  const ids = [second.id, "album:gone", second.id, first.id];
  const app = new MoondogApplication({ libraryStore });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const agent = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const results = [];
  const show = () => fauxAssistantMessage([fauxToolCall("moondog_show_records", { albums: ids })]);
  const answer = (context) => {
    results.push(context.messages.findLast((message) => message.role === "toolResult").details);
    return fauxAssistantMessage([fauxText("Two evening records.")]);
  };
  faux.setResponses([show, answer, show, answer]);
  await agent.prompt("What are the two records called Evening?");
  const events = [];
  const off = app.onRecordsPointed((matched) => events.push(matched));
  await agent.prompt("Show me again.");
  const shown = [second, first].map(({ name, artist }) => ({ name, artist,
    saved_songs: artist === "Mara Hale" ? ["The Station", "A Path", "Still"] : ["The River"] }));
  assert.deepEqual(results, [{ window: false, shown, missing: 1 }, { window: true, shown, missing: 1 }]);
  assert.deepEqual(app.pointAtRecords([]), { window: true, shown: [], missing: 0 });
  off();
  assert.equal(app.pointAtRecords(ids).window, false);
  assert.deepEqual(events, [[second.id, first.id], []]);
});

test("a Library pick supplies verified records for one turn and cannot start playback", async t => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  libraryStore.savePlaylist({ name: "Time", entries: ["Evening", "Morning", "Noon"].map(album =>
    ({ kind: "song", title: "A " + album, artist_credit: "Mara Vale", album })) });
  const [first, second, third] = libraryStore.collection().albums;
  const app = new MoondogApplication({ libraryStore });
  t.after(() => app.close());
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const displayed = [], sessions = [];
  app.onRecordsPointed(ids => displayed.push(ids));
  const options = { libraryRef: "library", albumCandidates: [second.id, "album:gone", first.id, second.id] };
  const show = albums => fauxAssistantMessage([fauxToolCall("moondog_show_records", { albums, connection: "One quiet guitar." })]);
  const session = context => getCurrentSystemMessage(context.messages)?.sections?.session ?? "";
  faux.setResponses([context => { sessions.push(session(context)); return show(["2"]); }]);
  const reply = await runtime.prompt("@Library\nPick something for me", options);
  assert.equal(reply.text, "One quiet guitar.");
  assert.match(sessions[0], /"id":"1","name":"Morning".*A Morning.*"id":"2","name":"Evening"/u);
  assert.doesNotMatch(sessions[0], /album:gone|Noon|artwork_url/u);
  assert.deepEqual(displayed, [[first.id]]);

  const list = () => fauxAssistantMessage([fauxToolCall("moondog_collection_list", { group: "albums", query: "Noon" })]);
  faux.setResponses([list, () => show(["3", "1"])]);
  await runtime.prompt("@Library\nAnother direction", options);
  assert.deepEqual(displayed.at(-1), [third.id, second.id]);

  const filtered = app.libraryAlbumCandidates("search:morning", [first.id, second.id]);
  assert.deepEqual(filtered.candidates.map(item => item.id), [second.id]);
  assert.deepEqual(app.findLibraryShelves("albums", "", 0, filtered.scope).albums.map(item => item.id), [second.id]);
  const redraw = app.libraryAlbumCandidates("library", [first.id, second.id], [first.id]);
  assert.deepEqual(redraw.candidates.map(item => item.id), [second.id]);
  assert.deepEqual(app.findLibraryShelves("albums", "", 0, redraw.scope).albums.map(item => item.id), [second.id, third.id]);
  const selection = "albums:" + JSON.stringify([first.id]);
  assert.equal(app.libraryAlbumCandidates(selection, [first.id], [first.id]).candidates.length, 1);
  let rejected;
  faux.setResponses([
    () => show([second.id]),
    context => { rejected = context.messages.at(-1); return show(["1"]); },
    () => fauxAssistantMessage([fauxText("Just Evening.")]),
  ]);
  await runtime.prompt("@Evening\nPick something", { ...options, libraryRef: selection });
  assert.match(JSON.stringify(rejected.content), /search or selection/u);
  assert.deepEqual(displayed.slice(2), [[first.id]]);

  let played = false, refusal;
  app.playLibrary = async () => { played = true; };
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("moondog_collection_play", { playlist_id: first.id })]),
    context => { refusal = context.messages.at(-1); return fauxAssistantMessage([fauxText("Just a suggestion.")]); },
  ]);
  await runtime.prompt("@Library\nPick something", options);
  assert.equal(played, false);
  assert.match(JSON.stringify(refusal.content), /recommendations only/u);

  faux.setResponses([context => { sessions.push(session(context)); return list(); }, () => show(["1"])]);
  await runtime.prompt("Show Noon.");
  assert.doesNotMatch(sessions[1], /random sample|A Morning/u);
  assert.deepEqual(displayed.at(-1), [third.id]);
});

test("each Library pick carries only its own albums, and later messages carry none", async t => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  libraryStore.savePlaylist({ name: "Time", entries: ["Evening", "Morning", "Noon"].map(album =>
    ({ kind: "song", title: "A " + album, artist_credit: "Mara Vale", album })) });
  const app = new MoondogApplication({ libraryStore });
  t.after(() => app.close());
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const requests = [];
  const say = context => { requests.push(context.messages); return fauxAssistantMessage([fauxText("Try this one.")]); };
  const albums = ["Evening", "Morning", "Noon"];
  for (const name of albums) {
    faux.setResponses([say]);
    const album = libraryStore.collection().albums.find(item => item.name === name);
    await runtime.prompt("Pick something for me", { libraryRef: "library", albumCandidates: [album.id] });
  }
  faux.setResponses([say]);
  await runtime.prompt("Thanks.");
  const offered = requests.map(messages => albums.filter(name =>
    JSON.stringify(messages.filter(message => message.role === "system")).includes("A " + name)));
  assert.deepEqual(offered, [["Evening"], ["Morning"], ["Noon"], []]);
  assert.equal(requests.at(-1).filter(message => message.role === "system").length, 1);
});

test("a follow-up has the songs kept across playlists and can read a whole album by either id", async t => {
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const entries = ["One", "Two", "Three", "Four"].map(title => ({
    kind: "song", title, artist_credit: "Vale", album: "Side A",
  }));
  libraryStore.savePlaylist({ name: "Morning", entries: entries.slice(0, 2) });
  libraryStore.savePlaylist({ name: "Evening", entries: entries.slice(2) });
  const app = new MoondogApplication({ libraryStore });
  t.after(() => app.close());
  const [record] = libraryStore.collection().albums;
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const read = args => fauxAssistantMessage([fauxToolCall("moondog_collection_list", args)]);
  const pages = [];
  let session;
  faux.setResponses([
    context => {
      session = getCurrentSystemMessage(context.messages).sections.session;
      return read({ playlist_id: record.id });
    },
    context => { pages.push(context.messages.at(-1).details); return read({ group: "albums" }); },
    context => read({ playlist_id: context.messages.at(-1).details.albums[0].id }),
    context => { pages.push(context.messages.at(-1).details); return fauxAssistantMessage([fauxText("Four songs.")]); },
  ]);
  await runtime.prompt("@Moondog’s picks\nWhich songs did I keep?", { libraryRef: "albums:" + JSON.stringify([record.id]) });
  assert.match(session, /Saved songs \(4 total\).*read the rest.*playlist_id/u);
  for (const page of pages) {
    assert.equal(page.playlist.collection, "album");
    assert.equal(page.playlist.id, record.id);
    assert.equal("origin" in page.playlist, false);
    assert.deepEqual(page.playlist.entries.map(entry => entry.title).sort(), entries.map(entry => entry.title).sort());
  }
});
