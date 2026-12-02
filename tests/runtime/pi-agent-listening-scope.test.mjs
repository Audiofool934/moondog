import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { openLocalMemoryStore } from "../../src/memory/local-memory-store.mjs";
import { openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";

const subjectId = "11111111-1111-4111-8111-111111111111";
const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const reply = (text) => fauxAssistantMessage([fauxText(text)]);
const remember = (text, source_text) => call("moondog_memory_remember", { kind: "preference", text, source_text });
const choice = (artist, stance, source_text) => call("moondog_taste_choice", { subject: "artist", artist, stance, source_text });

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-scoped-listen-"));
  let application;
  t.after(async () => { application?.close(); await rm(root, { force: true, recursive: true }); });
  const history = await openListeningHistoryStore({ databasePath: path.join(root, "history.sqlite") });
  const memoryStore = await openLocalMemoryStore({ databasePath: path.join(root, "memory.sqlite") });
  const domainServices = createListeningProfileDomainServices({ listeningHistoryStore: history, subjectId });
  application = new MoondogApplication({ memoryStore, domainServices, importsRoot: path.join(root, "empty") });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  return { runtime, faux, memoryStore, choices: () => history.listListenerCorrections({ subjectId }).map(row => [row.label, row.stance]) };
}

function afterTool(expected, next) {
  return (context) => {
    const result = context.messages.findLast(message => message.role === "toolResult");
    assert.equal(result.isError, Boolean(expected), result.content[0].text);
    if (expected) assert.match(result.content[0].text, expected);
    return next;
  };
}

test("session-only directions cannot become a durable memory or Avoid, even with a shortened or missing quote", async (t) => {
  const { runtime, faux, memoryStore, choices } = await fixture(t);
  const message = "Quiet music for work today, no vocals this time. Skip Mara Vale for this session. I prefer short answers. I always like Blue Vellum.";
  faux.setResponses([
    remember("No vocals", "no vocals"),
    afterTool(/memory_session_only.*current listening session/u, remember("Dislikes singing")),
    afterTool(/memory_session_only/u, choice("Mara Vale", "avoid", "Skip Mara Vale")),
    afterTool(/taste_choice_session_only.*current listening session/u, remember("short answers", "I prefer short answers")),
    afterTool(null, choice("Blue Vellum", "like", "I always like Blue Vellum")),
    afterTool(null, reply("A quiet instrumental for work.")),
  ]);
  const result = await runtime.prompt(message);
  assert.equal(result.status, "completed");
  assert.match(result.text, /A quiet instrumental for work/u);
  assert.deepEqual(choices(), [["Blue Vellum", "like"]]);
  const saved = memoryStore.listMemories();
  assert.deepEqual(saved.map(row => row.text), ["I prefer short answers"]);

  faux.setResponses([call("moondog_memory_forget", { memory_id: saved[0].memory_id }), afterTool(null, reply("Forgotten."))]);
  await runtime.prompt("Forget my preference for short answers.");
  assert.deepEqual(memoryStore.listMemories(), []);
});

test("Chinese temporary Avoids and host-marked listening words stay in the conversation", async (t) => {
  const { runtime, faux, memoryStore, choices } = await fixture(t);
  const message = "这次别放纸月。我在给小孩读书。";
  faux.setResponses([
    choice("纸月", "avoid", "别放纸月"),
    afterTool(/taste_choice_session_only/u, call("moondog_listening_moment", { source_text: "我在给小孩读书", situation: "我在给小孩读书" })),
    afterTool(null, remember("读书", "给小孩读书")),
    afterTool(/memory_session_only/u, reply("给你放轻一点的。")),
  ]);
  assert.equal((await runtime.prompt(message)).status, "completed");
  assert.deepEqual(choices(), []);
  assert.deepEqual(memoryStore.listMemories(), []);

  const artist = "Paper Tide";
  faux.setResponses([
    call("moondog_listening_moment", { source_text: "Skip Paper Tide", avoids: ["Skip Paper Tide"] }),
    afterTool(null, choice(artist, "avoid", "Skip Paper Tide")),
    afterTool(/taste_choice_session_only/u, reply("Something different next.")),
  ]);
  await runtime.prompt("Skip Paper Tide.");
  assert.deepEqual(choices(), []);
});

test("a temporary skip and an explicit lasting Like can name the same artist", async (t) => {
  const { runtime, faux, choices } = await fixture(t);
  const artist = "Mara Vale";
  const message = "I always love Mara Vale. Skip Mara Vale for this session.";
  faux.setResponses([
    call("moondog_listening_moment", { source_text: "Skip Mara Vale for this session", avoids: [artist] }),
    afterTool(null, choice(artist, "avoid", "Skip Mara Vale")),
    afterTool(/taste_choice_session_only/u, choice(artist, "like", "I always love Mara Vale")),
    afterTool(null, reply("A different artist for now.")),
  ]);
  assert.equal((await runtime.prompt(message)).status, "completed");
  assert.deepEqual(choices(), [[artist, "like"]]);
});

test("a taste stated now is saved, and a session refusal names its words and the next tool", async (t) => {
  const { runtime, faux, memoryStore, choices } = await fixture(t);
  faux.setResponses([
    choice("Radiohead", "like", "I like Radiohead now"),
    afterTool(null, choice("Drake", "avoid", "skip Drake tonight")),
    afterTool(/taste_choice_session_only.*"tonight".*moondog_listening_moment/u, remember("Likes Radiohead", "I like Radiohead now")),
    afterTool(null, reply("Noted.")),
  ]);
  assert.equal((await runtime.prompt("I like Radiohead now, but skip Drake tonight.")).status, "completed");
  assert.deepEqual(choices(), [["Radiohead", "like"]]);
  assert.deepEqual(memoryStore.listMemories().map(row => row.text), ["I like Radiohead now"]);
});
