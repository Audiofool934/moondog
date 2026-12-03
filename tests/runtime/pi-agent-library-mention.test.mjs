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
  assert.deepEqual(pages[1].artists.map((item) => item.name), ["Mara Hale"]);
});
