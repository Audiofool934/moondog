import assert from "node:assert/strict";
import test from "node:test";
import {
  createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, getCurrentSystemPrompt, getCurrentTools,
} from "@earendil-works/pi-ai";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createSyntheticDomainServices } from "../../src/core/synthetic-domain-services.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";

async function fixture(t, { service, spotify, candidates = false, netease = true }) {
  const application = new MoondogApplication({
    importsRoot: "/private/moondog-synthetic-missing-source",
    playbackService: service,
    libraryStore: await openLibraryStore({ databasePath: ":memory:" }),
    spotifyConnection: spotify ? { ready: () => true, service: {}, publicStatus: () => ({ state: "configured" }) } : null,
    musicCatalog: { findArtistReleases() {}, findPreview() {}, searchTracks() {} },
    musicPreviewPlayer: { play() {} },
    neteasePlayer: { ready: () => netease },
    ...(candidates ? {
      domainServices: createSyntheticDomainServices({ subjectScope: "service-rules" }),
      musicSimilarity: { discoverSimilarTracks() {} },
    } : {}),
  });
  t.after(() => application.close());
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  return { application, runtime, faux };
}

const done = () => fauxAssistantMessage([fauxText("Ready.")]);
const switchTo = service => fauxAssistantMessage([fauxToolCall("moondog_playback_service", { service })], { stopReason: "toolUse" });

function checkRequest(context, { service, spotify, candidates }) {
  const tools = getCurrentTools(context.messages);
  const names = new Set(tools.map(tool => tool.name));
  const prompt = getCurrentSystemPrompt(context.messages);
  assert.match(prompt, /Leave playback, the queue and preferences alone/u);
  assert.match(prompt, /queue it and let this song finish/u);
  assert.doesNotMatch(prompt, /When you recommend songs here, pass them to/u);
  // A registered discovery tool can itself name a playback tool that vanished in a service change.
  for (const text of [prompt, ...tools.map(tool => tool.description)]) {
    for (const [name] of text.matchAll(/\bmoondog_(?:(?:spotify|netease)_[a-z_]+|music_preview)\b/gu)) {
      assert.ok(names.has(name), `${service} gives instructions for unavailable ${name}`);
    }
  }
  const active = { spotify: "moondog_spotify_player_control", netease: "moondog_netease_play", apple_music: "moondog_music_preview" };
  for (const [which, name] of Object.entries(active)) {
    assert.equal(names.has(name), which === service, name);
    assert.equal(prompt.includes(name), which === service, name);
  }
  assert.equal(names.has("moondog_spotify_library_save"), spotify);
  assert.equal(prompt.includes("moondog_spotify_library_save"), spotify);
  assert.equal(prompt.includes("moondog_spotify_playlist_edit_apply"), spotify);
  assert.equal(names.has("moondog_music_catalog_search"), candidates);
  assert.equal(names.has("moondog_music_artist_similarity"), candidates);
  assert.equal(names.has("moondog_playlist_plan"), candidates);
  if (candidates) {
    assert.ok(names.has("moondog_playlist_save"));
    assert.match(prompt, /moondog_playlist_save with pending_plan set to true/u);
    assert.match(prompt, /Validate external candidate sets with moondog_playlist_plan/iu);
    assert.match(tools.find(tool => tool.name === "moondog_music_artist_similarity").description, /selected service's playback workflow/u);
  }
  if (service === "apple_music") {
    assert.match(prompt, /mode queue for an addition behind what is playing or paused/u);
    assert.match(tools.find(tool => tool.name === active.apple_music).description, /queued_in_order/u);
  }
}

test("the provider sees the new service rules with its tools in the same reply and after a picker change", async t => {
  const { application, runtime, faux } = await fixture(t, { service: "spotify", spotify: true, candidates: true });
  const check = (context, service) => checkRequest(context, { service, spotify: true, candidates: true });
  faux.setResponses([
    context => { check(context, "spotify"); return switchTo("apple_music"); },
    context => { check(context, "apple_music"); return switchTo("netease"); },
    context => { check(context, "netease"); return done(); },
  ]);
  assert.equal((await runtime.prompt("Switch to Apple Music and then NetEase.")).status, "completed");
  await application.selectPlaybackService("spotify");
  faux.setResponses([context => { check(context, "spotify"); return done(); }]);
  assert.equal((await runtime.prompt("Which service is selected?")).status, "completed");
});

test("disconnected and unconfigured services add only the rules their effective player can use", async t => {
  for (const [chosen, spotify, effective, netease = true] of [
    ["apple_music", false, "apple_music"], ["netease", false, "netease"],
    ["spotify", false, "apple_music"], ["spotify", true, "spotify"], ["netease", false, null, false],
  ]) {
    await t.test(`${chosen}, Spotify ${spotify ? "connected" : "disconnected"}, ${effective ?? "no player"}`, async t => {
      const { runtime, faux } = await fixture(t, { service: chosen, spotify, netease });
      faux.setResponses([context => { checkRequest(context, { service: effective, spotify, candidates: false }); return done(); }]);
      assert.equal((await runtime.prompt("What can play here?")).status, "completed");
    });
  }
});
