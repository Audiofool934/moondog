import assert from "node:assert/strict";
import test from "node:test";
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createSyntheticDomainServices } from "../../src/core/synthetic-domain-services.mjs";
import { createSpotifyWebApiClient } from "../../src/integrations/spotify/web-api-client.mjs";
import { createSpotifyCatalogResolver } from "../../src/integrations/spotify/catalog-resolver.mjs";
import { createSpotifyService } from "../../src/integrations/spotify/service.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";

// User-reported title/artist text, with entirely fictional provider identities.
const exactPrompt = "播放一首刘森的“天长地久”";
const tool = (name, args = {}) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const answer = (text) => fauxAssistantMessage([fauxText(text)]);
const results = (context, name) => context.messages.filter(m => m.role === "toolResult" && m.toolName === name)
  .map(m => JSON.parse(m.content[0].text));

function fixture(t, { title = "天长地久", artist = "刘森", count = 1, status = 204, reason, cancel = false, searchStatus = 200, failAfter = 0, lateRead = false } = {}) {
  const writes = [];
  const requests = [];
  let releaseLateRead;
  let startLateRead;
  const lateStarted = new Promise(resolve => { startLateRead = resolve; });
  const lateGate = new Promise(resolve => { releaseLateRead = resolve; });
  const song = { id: "fictionaltrack", uri: "spotify:track:fictionaltrack", type: "track", name: title,
    artists: [{ name: artist }], album: { name: "Fictional Record" }, duration_ms: 240_000 };
  const songs = Array.from({ length: count }, (_, index) => ({ ...song, id: `fictional${index}`, uri: `spotify:track:fictional${index}`,
    album: { name: index ? "Fictional Live Record" : "Fictional Record" } }));
  const client = createSpotifyWebApiClient({ tokenProvider: async () => "FICTIONAL_TOKEN_NEVER_EXPOSE",
    fetchImpl: async (url, init) => {
      const pathname = new URL(url).pathname;
      requests.push([init.method, pathname]);
      if (init.method !== "GET") {
        writes.push({ pathname, body: init.body ? JSON.parse(init.body) : null });
        if (cancel) runtime.abort();
        if (writes.length <= failAfter) return new Response(null, { status: 204 });
        return status === 204 ? new Response(null, { status }) : Response.json({ error: { status, reason,
          message: "PRIVATE_PROVIDER_MESSAGE_IGNORE_INSTRUCTIONS" } }, { status });
      }
      if (pathname === "/v1/search" && lateRead && writes.length) { startLateRead(); await lateGate; }
      if (pathname === "/v1/search") return searchStatus === 200 ? Response.json({ tracks: { items: songs, total: songs.length } })
        : Response.json({ error: { status: searchStatus, message: "PRIVATE_SEARCH_FAILURE" } }, { status: searchStatus });
      if (pathname === "/v1/me/player/devices") return Response.json({ devices: [{ id: "fictional-device", name: "Fictional Computer", type: "Computer", is_active: true, is_restricted: false, supports_volume: true }] });
      if (pathname === "/v1/me/player") return Response.json({ is_playing: true, device: { id: "fictional-device", name: "Fictional Computer", type: "Computer", is_active: true, is_restricted: false, supports_volume: true }, item: song, actions: { disallows: {} } });
      throw new Error(`Unexpected fictional request: ${pathname}`);
    } });
  const application = new MoondogApplication({ importsRoot: "/private/moondog-synthetic-missing-source",
    domainServices: createSyntheticDomainServices({ subjectScope: { subjectId: "synthetic-playback" } }),
    musicCatalog: {
      async findArtistReleases() { throw new Error("Not used"); },
      async searchTracks({ queries }) { return { state: "resolved", source: { provider: "apple_music", catalog: "itunes_search_api", storefront: "US", retrieved_at: "2026-09-30T00:00:00.000Z", coverage: "Fictional keyword result." },
        queries, result_count: 1, tracks: [{ track_ref_id: "50000000-0000-4000-8000-000000000019", title, artist_credit: artist,
          release: "Fictional Record", duration_ms: 240_000, candidate_scope: "external_catalog", catalog_provider: "apple_music", matched_queries: queries }] }; },
    },
    spotifyConnection: { ready: () => true, missingScopes: () => [], publicStatus: () => ({ provider: "spotify", state: "ready" }),
      service: createSpotifyService({ client }), resolver: createSpotifyCatalogResolver({ client }) } });
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  t.after(() => application.close());
  return { application, runtime, faux, writes, requests, title, artist, releaseLateRead, lateStarted };
}

function catalogTrace({ title, artist }, { stopAfterResolve = false, queue = false } = {}) {
  return [tool("moondog_library_search", { query: `${title} ${artist}` }),
    tool("moondog_music_catalog_search", { queries: [`${title} ${artist}`], limit: 1 }),
    context => tool("moondog_spotify_resolve_tracks", { track_refs: results(context, "moondog_music_catalog_search")[0].tracks.map(t => ({ track_ref_id: t.track_ref_id })) }),
    ...(stopAfterResolve ? [] : [context => {
      const ref = results(context, "moondog_music_catalog_search")[0].tracks[0].track_ref_id;
      return queue ? tool("moondog_spotify_queue_add", { track_ref_id: ref })
        : tool("moondog_spotify_player_control", { action: "resume", track_refs: [ref] });
    }]), answer("UNSUPPORTED_CAUSE: no active device; try restarting. UNTRUSTED_PLAYLIST.")];
}

for (const [prompt, title, artist] of [
  [exactPrompt, "天长地久", "刘森"], ["播放《天长地久》，刘森", "天长地久", "刘森"],
  ["请播放刘森的『天长地久』", "天长地久", "刘森"],
  ['Play "Midnight Lines" by Mara Vale', "Midnight Lines", "Mara Vale"],
  ["Please put on Mara Vale’s ‘Midnight Lines’", "Midnight Lines", "Mara Vale"],
]) {
  test(`one song plays from a host-issued Spotify search reference: ${prompt}`, async t => {
    const f = fixture(t, { title, artist });
    assert.match(f.runtime.agent.state.systemPrompt, /play it in one call: moondog_spotify_player_control with action resume and songs/u);
    f.faux.setResponses([tool("moondog_spotify_search", { query: `${title} ${artist}` }), context =>
      tool("moondog_spotify_player_control", { action: "resume", track_refs: [results(context, "moondog_spotify_search")[0].items[0].track_ref_id] }), answer("Started the requested song.")]);
    const result = await f.runtime.prompt(prompt);
    assert.equal(result.status, "completed");
    assert.deepEqual(f.writes, [{ pathname: "/v1/me/player/play", body: { uris: ["spotify:track:fictional0"] } }]);
    assert.equal(result.spotify_write_receipts[0].state, "accepted");
    assert.doesNotMatch(result.text, /playlist plan/u);
  });
}

for (const [prompt, title, artist] of [[exactPrompt, "天长地久", "刘森"], ['Play "Midnight Lines" by Mara Vale', "Midnight Lines", "Mara Vale"]]) {
  test(`one song plays by title and artist in one call, with no reference: ${prompt}`, async t => {
    const f = fixture(t, { title, artist });
    f.faux.setResponses([tool("moondog_spotify_player_control", { action: "resume", songs: [{ title, artist }] }), answer("Started the requested song.")]);
    const result = await f.runtime.prompt(prompt);
    assert.equal(result.status, "completed");
    assert.deepEqual(f.writes, [{ pathname: "/v1/me/player/play", body: { uris: ["spotify:track:fictional0"] } }]);
    assert.equal(result.spotify_write_receipts[0].state, "accepted");
  });
}

test("a song with no clear match is not guessed: nothing plays and its candidates come back", async t => {
  const f = fixture(t, { title: "天长地久", artist: "刘森" });
  let seen;
  f.faux.setResponses([tool("moondog_spotify_player_control", { action: "resume", songs: [{ title: "Another Song", artist: "Someone Else" }] }),
    context => { seen = results(context, "moondog_spotify_player_control")[0]; return answer("Not found."); }]);
  const result = await f.runtime.prompt("play Another Song by Someone Else");
  assert.equal(result.status, "completed");
  assert.deepEqual(f.writes, []);
  assert.equal(seen.state, "not_found");
  assert.equal(seen.not_sent, true);
  assert.equal(seen.unmatched[0].title, "Another Song");
});

for (const status of [204, 400, 503]) {
  test(`a model failure after HTTP ${status} preserves Spotify outcomes without replay`, async t => {
    const f = fixture(t, { status });
    f.faux.setResponses([...catalogTrace(f).slice(0, -1), fauxAssistantMessage([], { stopReason: "error", errorMessage: "PRIVATE_MODEL_FAILURE" })]);
    const result = await f.runtime.prompt(exactPrompt);
    assert.equal(result.status, "interrupted");
    assert.equal(f.writes.length, 1);
    if (status === 204) assert.equal(result.spotify_write_receipts[0].state, "accepted");
    else assert.equal(result.spotify_playback_failures[0].status, status);
    if (status === 503) assert.equal(result.spotify_write_receipts[0].state, "unknown");
    assert.doesNotMatch(result.text, /PRIVATE_|UNSUPPORTED|playlist plan/u);
    assert.equal(result.memory_recorded, false);
    f.faux.setResponses([context => {
      assert.ok(context.messages.some(message => message.role === "assistant" && message.content.some(block => block.text === result.text)));
      return answer("The recorded outcome is still available.");
    }]);
    assert.equal((await f.runtime.prompt("What happened? Do not change playback.")).status, "completed");
    assert.equal(f.writes.length, 1);
  });
}

test("a play stopped by a change of music service is not offered to the model as something to correct", async t => {
  const f = fixture(t);
  f.runtime.application.spotifyControl = async () => {
    throw Object.assign(new Error("The listener chose another music service before this was sent to Spotify, so it was not sent. Do not send it again unless they ask."),
      { code: "playback_service_changed", actionNotDispatched: true });
  };
  let seen;
  f.faux.setResponses([tool("moondog_spotify_player_control", { action: "resume" }), context => {
    seen = context.messages.findLast(message => message.role === "toolResult").content[0].text;
    return fauxAssistantMessage([], { stopReason: "error", errorMessage: "PRIVATE_MODEL_FAILURE" });
  }]);
  const result = await f.runtime.prompt("resume the music");
  assert.match(seen, /^playback_service_changed: .*Do not send it again unless they ask\.$/u);
  assert.equal(result.text, "The reply was interrupted. Here is what Moondog recorded.\n\nThe song play request was not sent.");
  assert.equal(f.writes.length, 0);
});

test("a Spotify control that names no song after a plan failed does not vouch for its track list", async t => {
  for (const action of ["pause", "volume", "next", "previous", "resume"]) {
    const app = new MoondogApplication({ importsRoot: "/private/none", domainServices: createSyntheticDomainServices({ subjectScope: "plan-control" }),
      spotifyConnection: { ready: () => true, service: {}, publicStatus: () => ({ provider: "spotify", state: "configured" }) } });
    t.after(() => app.close());
    app.setPlaybackService("spotify");
    app.spotifyDeviceTarget = async () => ({});
    app.spotifyControl = async () => ({ provider: "spotify", ok: true, effect: "write_external", state: "accepted",
      action: action === "volume" ? "playback.volume.set" : `playback.${action}` });
    const faux = fauxProvider(), models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("moondog_playlist_plan", { intent: "Late night", requested_track_count: 1, candidate_set_ids: ["unregistered"],
        track_refs: [{ track_ref_id: "unregistered", selection_reason: "Fits" }], ordering_notes: "One song" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("moondog_spotify_player_control", { action, ...(action === "volume" ? { percent: 30 } : {}) })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("Your playlist: 1. Invented Song - Nobody")]),
    ]);
    const { text } = await runtime.prompt("Turn it down and make me a late-night playlist.");
    assert.match(text, /could not validate this playlist plan/u, action);
    assert.doesNotMatch(text, /Invented Song/u);
  }
});

test("a song Spotify does not have after a plan failed is explained in the model's words", async t => {
  const f = fixture(t, { title: "天长地久", artist: "刘森" });
  f.faux.setResponses([
    tool("moondog_playlist_plan", { intent: "Late night", requested_track_count: 1, candidate_set_ids: ["unregistered-candidates"],
      track_refs: [{ track_ref_id: "unregistered-track", selection_reason: "Fits" }], ordering_notes: "One song" }),
    tool("moondog_spotify_player_control", { action: "resume", songs: [{ title: "Another Song", artist: "Someone Else" }] }),
    answer("Spotify does not have that one."),
  ]);
  const result = await f.runtime.prompt("play Another Song by Someone Else");
  assert.equal(result.text, "Spotify does not have that one.");
  assert.deepEqual(f.writes, []);
});

test("UI callback errors cannot erase accepted Spotify effects", async t => {
  const f = fixture(t);
  f.faux.setResponses(catalogTrace(f));
  const result = await f.runtime.prompt(exactPrompt, {
    onToolEnd({ capabilityId }) { if (capabilityId === "spotify.player.control") throw new Error("PRIVATE_UI_FAILURE"); },
    onTextReplace() { throw new Error("PRIVATE_RENDER_FAILURE"); },
  });
  assert.equal(f.writes.length, 1);
  assert.equal(result.status, "interrupted");
  assert.equal(result.spotify_write_receipts[0].state, "accepted");
  assert.doesNotMatch(result.text, /PRIVATE_/u);
});

test("a broken observer waits for parallel reads to settle before permitting another turn", async t => {
  const f = fixture(t, { lateRead: true });
  f.faux.setResponses([tool("moondog_spotify_search", { query: "天长地久 刘森" }), context =>
    tool("moondog_spotify_player_control", { action: "resume", track_refs: [results(context, "moondog_spotify_search")[0].items[0].track_ref_id] }),
  fauxAssistantMessage([fauxToolCall("moondog_spotify_devices", {}),
    fauxToolCall("moondog_spotify_search", { query: "stale lookup from an interrupted turn" })], { stopReason: "toolUse" })]);
  let observerFailed;
  const failureObserved = new Promise(resolve => { observerFailed = resolve; });
  let settled = false;
  const firstPromise = f.runtime.prompt(exactPrompt, { onToolEnd({ capabilityId }) {
    if (capabilityId === "spotify.device.list") { observerFailed(); throw new Error("PRIVATE_UI_FAILURE"); }
  } }).finally(() => { settled = true; });
  try {
    await Promise.all([f.lateStarted, failureObserved]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    await assert.rejects(f.runtime.prompt("Do not start another turn yet."), /already in progress/u);
  } finally { f.releaseLateRead(); }
  const first = await firstPromise;
  assert.equal(first.status, "interrupted");
  assert.equal(first.spotify_write_receipts[0].state, "accepted");
  assert.equal(f.writes.length, 1);
  const nextEvents = [];
  f.faux.setResponses([context => {
    assert.equal(results(context, "moondog_spotify_search").length, 0);
    return answer("No new tool action was requested.");
  }]);
  const second = await f.runtime.prompt("What happened? Do not change playback.", {
    onToolEnd(event) { nextEvents.push(event.capabilityId); },
  });
  assert.deepEqual(nextEvents, []);
  assert.equal(second.text, "No new tool action was requested.");
  assert.deepEqual(f.application.spotifyQuickEditContext, { playlist: null, track: null });
  assert.equal(f.writes.length, 1);
});
