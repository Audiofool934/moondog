import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { listAgentCapabilityDescriptors } from "../../src/core/capability-catalog.mjs";
import { openLibraryStore } from "../../src/core/library-store.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";
import { createConfiguredRuntime } from "../../src/runtime/pi/configured-runtime.mjs";
import { chooseNextSongs } from "../../src/runtime/pi/next-songs.mjs";
import { ProfileBuildRuntime } from "../../src/runtime/pi/profile-build-runtime.mjs";
import { createPiModels } from "../../src/runtime/pi/model-catalog.mjs";
import { createModelFetch } from "../../src/runtime/pi/model-transport.mjs";
import { addMoondogModel } from "../../src/runtime/pi/moondog-model.mjs";

const provider = "deepseek";
const modelId = "deepseek-v4-flash";
const endpoint = "https://api.deepseek.com/chat/completions";
const fixtureKey = "synthetic-transport-fixture";

function networkFailure(code = "ECONNRESET") {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error("PRIVATE_CAUSE_SENTINEL https://example.invalid/private?secret=SENTINEL"), {
      code,
      headers: { authorization: "Bearer PRIVATE_HEADER_SENTINEL" },
    }),
  });
}

function completionChunk(delta, finishReason = null) {
  return {
    id: "chatcmpl_transport_fixture",
    object: "chat.completion.chunk",
    model: modelId,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

function eventText(event) {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function textResponse(text = "The synthetic model connection recovered.") {
  return new Response([
    completionChunk({ content: text }),
    completionChunk({}, "stop"),
  ].map(eventText).join(""), { headers: { "content-type": "text/event-stream" } });
}

function spotifyNextResponse() {
  return new Response([
    completionChunk({ tool_calls: [{
      index: 0,
      id: "call_spotify_next",
      type: "function",
      function: { name: "moondog_spotify_player_control", arguments: '{"action":"next"}' },
    }] }),
    completionChunk({}, "tool_calls"),
  ].map(eventText).join(""), { headers: { "content-type": "text/event-stream" } });
}

test("Moondog gets a long album selection whole and streams the introduction without replaying tools", async t => {
  const models = addMoondogModel(createPiModels(), { code: fixtureKey }, {});
  const libraryStore = await openLibraryStore({ databasePath: ":memory:" });
  const application = new MoondogApplication({ libraryStore });
  t.after(() => application.close());
  libraryStore.savePlaylist({ name: "Homeward", entries: [{ kind: "song", title: "Ferry", artist_credit: "Mara Vale", album: "Low Tide" }] });
  const [album] = libraryStore.collection().albums;
  const shown = [];
  application.onRecordsPointed(ids => shown.push(ids));
  const delivery = [];
  const runtime = new PiAgentRuntime({ application, models, provider: "moondog", modelId: "moondog", model: models.getModel("moondog", "moondog"),
    modelFetch: async (input, init) => {
      const request = new Request(input, init);
      delivery.push(request.headers.get("x-moondog-delivery"));
      if (delivery.length > 2) return textResponse("Listen for the bass on Ferry.");
      const [name, args] = delivery.length === 1 ? ["moondog_collection_list", { group: "albums" }] : ["moondog_show_records", { albums: [album.id] }];
      const call = { index: 0, id: "call_" + name, type: "function", function: { name, arguments: JSON.stringify(args) } };
      return new Response([completionChunk({ tool_calls: [call] }), completionChunk({}, "tool_calls")].map(eventText).join(""),
        { headers: { "content-type": "text/event-stream" } });
    } });
  const reply = await runtime.prompt("Show me one of my albums.");
  assert.equal(reply.status, "completed");
  assert.deepEqual(shown, [[album.id]]);
  assert.deepEqual(delivery, [null, "whole", null]);
});

function applicationFixture({ spotify = false } = {}) {
  const writes = [];
  return {
    writes,
    memoryStatus: () => ({ state: "not_persistent" }),
    sourceStatus: async () => ({ state: "missing", latest: null }),
    profileStatus: async () => ({ state: "not_materialized" }),
    replyProfile: async () => ({ state: "not_materialized" }),
    spotifyReady: () => spotify,
    agentCapabilityDescriptors: () => spotify
      ? listAgentCapabilityDescriptors({ spotifyReady: true }).filter((item) => item.capability_id === "spotify.player.control")
      : [],
    beginPrompt() {},
    endPrompt() {},
    async spotifyControl(input) {
      writes.push(input);
      return {
        provider: "spotify", ok: true, effect: "write_external",
        action: "playback.next", state: "accepted",
      };
    },
  };
}

function runtimeFixture(fetch, { spotify = false, wait, profile = false } = {}) {
  const models = createPiModels({
    credentials: { read: async () => ({ type: "api_key", key: fixtureKey }) },
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  const application = applicationFixture({ spotify });
  const requests = [];
  const waits = [];
  const Runtime = profile ? ProfileBuildRuntime : PiAgentRuntime;
  const runtime = new Runtime({
    application, models, provider, modelId,
    model: models.getModel(provider, modelId),
    modelFetch: async (input, init) => {
      const request = new Request(input, init);
      assert.equal(request.url, endpoint);
      assert.equal(request.method, "POST");
      assert.equal(request.headers.get("authorization"), `Bearer ${fixtureKey}`);
      const body = await request.json();
      requests.push(body);
      return fetch({ request, body, count: requests.length });
    },
    modelRetryDelay: wait ?? (async (milliseconds, signal) => {
      signal?.throwIfAborted();
      waits.push(milliseconds);
    }),
  });
  return { runtime, requests, waits, writes: application.writes };
}

test("Moondog sends the supported effort and keeps completed history ahead of the changing clock", async () => {
  const models = addMoondogModel(createPiModels(), { code: fixtureKey }, {});
  const requests = [];
  const traces = [];
  const create = effort => createConfiguredRuntime(applicationFixture(), {}, {
    selection: { provider: "moondog", model: "moondog", effort }, modelsFactory: () => models,
    toolTrace: { record: row => traces.push(row) },
    runtimeFactory: config => new PiAgentRuntime({ ...config,
      clock: () => new Date(2026, 0, 3, 9 + requests.length),
      modelFetch: async (input, init) => {
        requests.push(await new Request(input, init).json());
        const usage = { prompt_tokens: 1200, prompt_tokens_details: { cached_tokens: requests.length === 1 ? 0 : 1024 },
          completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 30 } };
        return new Response([completionChunk({ reasoning_content: "PRIVATE_REASON" }), completionChunk({ content: "The ferry." }),
          completionChunk({}, "stop"), { choices: [], usage }].map(eventText).join(""), { headers: { "content-type": "text/event-stream" } });
      },
    }),
  });
  const runtime = await create();
  assert.equal(runtime.publicStatus().thinking_level, "low");
  assert.equal(runtime.publicStatus().effort, undefined, "the default is not a saved choice");
  for (const prompt of ["Good morning.", "One more.", "Another."]) await runtime.prompt(prompt);
  for (const effort of ["off", "medium", "high", "max"]) await (await create(effort)).prompt("Good evening.");
  assert.deepEqual(requests.map(r => r.reasoning_effort), ["low", "low", "low", "low", "low", "high", "max"]);
  const [, second, third] = requests;
  assert.deepEqual(second.messages.slice(0, 3), third.messages.slice(0, 3));
  assert.deepEqual(second.messages.map(m => m.role), ["system", "user", "assistant", "user", "user"]);
  assert.match(JSON.stringify(second.messages[1]), /Good morning/u);
  assert.match(JSON.stringify(second.messages.at(-2).content), /Trusted Moondog product context/u);
  assert.notDeepEqual(second.messages.at(-2), third.messages.at(-2));
  assert.equal(traces.length, requests.length);
  assert.equal(traces[0].cachedTokens, 0);
  const { firstTextMs, elapsedMs, ...counts } = traces[1];
  assert.ok(Number.isInteger(firstTextMs) && firstTextMs >= 0 && firstTextMs <= elapsedMs);
  assert.deepEqual(counts, { source: "moondog", task: "chat", firstToolMs: null,
    promptTokens: 1200, cachedTokens: 1024, completionTokens: 50, reasoningTokens: 30 });
});

test("Up next keeps the profile first, limits reasoning and distinguishes unreported cache reads from zero", async () => {
  const catalog = addMoondogModel(createPiModels(), { code: fixtureKey }, {});
  const requests = [], traces = [];
  const fetch = async (input, init) => {
    requests.push(await new Request(input, init).json());
    const content = JSON.stringify([{ title: "Night", artist: "Ferry" }]);
    return new Response([completionChunk({ content }), completionChunk({}, "stop"),
      { choices: [], usage: { prompt_tokens: 550, completion_tokens: 20 } }].map(eventText).join(""),
      { headers: { "content-type": "text/event-stream" } });
  };
  const models = { completeSimple: (model, context, options) => catalog.completeSimple(model, context, { ...options, fetch }) };
  for (const title of ["River", "High Hill"]) {
    const songs = await chooseNextSongs({ models, model: catalog.getModel("moondog", "moondog"),
      context: { profile: "A warm bass", playing: { title } }, toolTrace: { record: row => traces.push(row) } });
    assert.deepEqual(songs, [{ title: "Night", artist: "Ferry" }]);
  }
  const [a, b] = requests;
  assert.equal(a.max_tokens, 400);
  assert.equal(a.max_completion_tokens, undefined);
  assert.equal(a.reasoning_effort, "low");
  const prefix = request => JSON.stringify(request.messages).split("<playing>")[0];
  assert.match(prefix(a), /A warm bass/u);
  assert.equal(prefix(a), prefix(b));
  assert.equal(traces[0].task, "up_next");
  assert.equal(traces[0].cachedTokens, null);
  assert.equal(traces[0].reasoningTokens, null);
});

function profileToolResponse(name, args) {
  return new Response([
    completionChunk({ tool_calls: [{ index: 0, id: `call_${name}`, type: "function",
      function: { name, arguments: JSON.stringify(args) } }] }),
    completionChunk({}, "tool_calls"),
  ].map(eventText).join(""), { headers: { "content-type": "text/event-stream" } });
}

function profileSession() {
  const state = { searches: 0, submissions: 0, checks: 0, retries: [] };
  const entry = { reference_id: "ev_fixture", section: "history_tracks", data: { label: "Synthetic track" } };
  const session = {
    state, phase: "synthesis", dossier: { lifetime_tracks: [{ ref: "ev_fixture", label: "Synthetic track" }] },
    candidate: null, check: null,
    progress: () => ({ phase: session.phase }),
    search(args) {
      assert.equal(args.query, "Synthetic");
      state.searches++;
      return { total: 1, offset: 0, items: [entry], next_offset: null };
    },
    evidence: () => entry,
    submit() {
      assert.equal(state.searches, 1);
      assert.equal(state.submissions++, 0, "the checkpoint must not be repeated");
      session.candidate = { candidate_id: "candidate_fixture", summary: "A synthetic saved profile.", insights: [], cited_evidence: [] };
      return { state: "draft_saved", next: "check" };
    },
    record(value) {
      assert.equal(value.candidate_id, "candidate_fixture");
      state.checks++;
      return { verdict: value.verdict, issues: 0 };
    },
    modelRetry(value) { state.retries.push(value); },
  };
  return session;
}

function profileCheckpointResponse(count) {
  if (count === 1) return profileToolResponse("moondog_search_profile_evidence", { query: "Synthetic" });
  if (count === 2) return profileToolResponse("moondog_submit_listener_profile", {
    summary: "A synthetic saved profile.", insights: [{ kind: "observation", statement: "A retained synthetic track.",
      scope: "Synthetic fixture", uncertainty: "Presence is not liking.", supporting_refs: ["ev_fixture"], contradicting_refs: [] }],
  });
  return profileToolResponse("moondog_record_profile_check", { candidate_id: "candidate_fixture", verdict: "pass", issues: [] });
}

test("profile worker retries a rejected DeepSeek request without replaying saved tools", async () => {
  const session = profileSession();
  const fixture = runtimeFixture(({ count }) => {
    if (count === 3 || count === 4) throw networkFailure();
    return profileCheckpointResponse(count);
  }, { profile: true });
  await fixture.runtime.investigate(session);
  session.phase = "check";
  await fixture.runtime.investigate(session);
  assert.equal(fixture.requests.length, 5);
  assert.deepEqual(fixture.requests[2], fixture.requests[3]);
  assert.deepEqual(fixture.requests[3], fixture.requests[4]);
  assert.deepEqual(fixture.waits, [250, 500]);
  assert.deepEqual(session.state, { searches: 1, submissions: 1, checks: 1,
    retries: [{ attempt: 1, maxRetries: 2 }, { attempt: 2, maxRetries: 2 }, null] });
  assert.equal(fixture.runtime.activeAgent, null);
});

test("profile worker reports safe provider errors after bounded retries or terminal HTTP responses", async () => {
  const session = profileSession();
  const fixture = runtimeFixture(({ count }) => {
    if (count < 3) return profileCheckpointResponse(count);
    throw networkFailure("UND_ERR_CONNECT_TIMEOUT");
  }, { profile: true });
  await fixture.runtime.investigate(session);
  session.phase = "check";
  await assert.rejects(fixture.runtime.investigate(session), error => {
    assertSafeConnectionError(error, { code: "UND_ERR_CONNECT_TIMEOUT" });
    assert.match(error.message, /saved draft are kept/u);
    return true;
  });
  assert.equal(fixture.requests.length, 5);
  assert.equal(session.state.submissions, 1);
  assert.equal(session.state.checks, 0);
  assert.equal(fixture.runtime.activeAgent, null);

  // 401 and a quota 429 are final at once; an overloaded 503 is sent again three times first.
  for (const [status, message, expected, requests, waits] of [
    [401, "Incorrect API key provided: PRIVATE_KEY_SENTINEL", /auth login deepseek/u, 1, []],
    [429, "insufficient_quota", /429.*insufficient_quota/u, 1, []],
    [503, "Service unavailable", /503.*Service unavailable/u, 4, [1000, 2000, 4000]],
  ]) {
    const terminal = runtimeFixture(() => new Response(JSON.stringify({ error: { message } }), {
      status, headers: { "content-type": "application/json" },
    }), { profile: true });
    await assert.rejects(terminal.runtime.investigate(profileSession()), error => {
      assert.match(error.message, expected);
      assert.match(error.message, /saved draft are kept/u);
      assert.doesNotMatch(error.message, /PRIVATE_KEY_SENTINEL/u);
      return true;
    });
    assert.equal(terminal.requests.length, requests);
    assert.deepEqual(terminal.waits, waits);
    assert.equal(terminal.runtime.activeAgent, null);
  }
});

test("a conversation's refused key carries a code each surface can explain, and other failures do not", async () => {
  for (const [status, message, code] of [
    [401, "Incorrect API key provided: PRIVATE_KEY_SENTINEL", "model_sign_in_refused"],
    [401, "Not allowed", "model_sign_in_refused"],
    [429, "insufficient_quota", undefined],
    [429, "This API key is over its limit", undefined],
  ]) {
    const fixture = runtimeFixture(() => new Response(JSON.stringify({ error: { message } }), {
      status, headers: { "content-type": "application/json" },
    }));
    await assert.rejects(fixture.runtime.prompt("Hello"), error => {
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message, /PRIVATE_KEY_SENTINEL/u);
      return true;
    });
  }
});

test("profile worker cancellation during connection backoff preserves the checkpoint without another request", async () => {
  const started = Promise.withResolvers();
  const session = profileSession();
  const fixture = runtimeFixture(({ count }) => {
    if (count < 3) return profileCheckpointResponse(count);
    throw networkFailure();
  }, { profile: true, wait: (milliseconds, signal) => {
    started.resolve();
    return delay(milliseconds, undefined, { signal });
  } });
  await fixture.runtime.investigate(session);
  session.phase = "check";
  const completion = fixture.runtime.investigate(session);
  await started.promise;
  fixture.runtime.abort();
  await completion;
  assert.equal(fixture.requests.length, 3);
  assert.deepEqual(session.state, { searches: 1, submissions: 1, checks: 0, retries: [{ attempt: 1, maxRetries: 2 }] });
  assert.equal(fixture.runtime.activeAgent, null);
});

function assertSafeConnectionError(error, { toolsExecuted = false, code = "ECONNRESET" } = {}) {
  assert.equal(error.code, "model_connection_failed");
  assert.equal(error.toolsExecuted, toolsExecuted);
  assert.match(error.message, /DeepSeek could not complete the model request/u);
  if (code) assert.ok(error.message.includes(`(${code})`));
  assert.doesNotMatch(error.message, /PRIVATE_|https?:\/\/|Bearer|SENTINEL/u);
  return true;
}

// These fixtures exercise Pi's actual HTTP adapter and agent tool loop.
// Every request is intercepted locally and carries only a synthetic key.
test("Pi retries a rejected model HTTP request twice and streams the recovered answer", async () => {
  const retryEvents = [];
  const deltas = [];
  const fixture = runtimeFixture(({ count }) => {
    if (count < 3) throw networkFailure();
    return textResponse();
  });
  const result = await fixture.runtime.prompt("Explain this synthetic music fixture.", {
    onModelRetry: (event) => retryEvents.push(event),
    onTextDelta: (delta) => deltas.push(delta),
  });
  assert.equal(result.status, "completed");
  assert.equal(deltas.join(""), result.text);
  assert.equal(fixture.requests.length, 3);
  assert.deepEqual(fixture.requests[1], fixture.requests[0]);
  assert.deepEqual(fixture.requests[2], fixture.requests[0]);
  assert.deepEqual(fixture.waits, [250, 500]);
  assert.deepEqual(retryEvents, [{ attempt: 1, maxRetries: 2 }, { attempt: 2, maxRetries: 2 }]);
  assert.equal(fixture.runtime.agent.state.messages.filter(message => message.role !== "system").length, 2);
});

test("Pi exposes a safe final connection error after exhaustion and accepts another prompt", async () => {
  const original = networkFailure("UND_ERR_CONNECT_TIMEOUT");
  let recovered = false;
  const fixture = runtimeFixture(() => {
    if (!recovered) throw original;
    return textResponse();
  });
  await assert.rejects(fixture.runtime.prompt("First synthetic prompt."), (error) => {
    assertSafeConnectionError(error, { code: "UND_ERR_CONNECT_TIMEOUT" });
    assert.equal(error.cause.cause, original, "the original cause remains internal");
    assert.doesNotMatch(JSON.stringify(error), /PRIVATE_|Bearer|SENTINEL/u);
    return true;
  });
  assert.equal(fixture.requests.length, 3);
  assert.deepEqual(fixture.runtime.agent.state.messages.filter(message => message.role !== "system"), []);
  recovered = true;
  assert.equal((await fixture.runtime.prompt("Second synthetic prompt.")).status, "completed");
  assert.equal(fixture.requests.length, 4);
});

test("aborting model backoff cancels the turn without another fetch", async () => {
  const delayStarted = Promise.withResolvers();
  const fixture = runtimeFixture(() => { throw networkFailure(); }, {
    wait: (milliseconds, signal) => {
      delayStarted.resolve();
      return delay(milliseconds, undefined, { signal });
    },
  });
  const retries = [];
  const completion = fixture.runtime.prompt("Cancel this synthetic prompt.", {
    onModelRetry: (event) => retries.push(event),
  });
  await delayStarted.promise;
  fixture.runtime.abort();
  const result = await completion;
  assert.equal(result.status, "aborted");
  assert.equal(fixture.requests.length, 1);
  assert.deepEqual(retries, [{ attempt: 1, maxRetries: 2 }]);
  assert.deepEqual(fixture.runtime.agent.state.messages.filter(message => message.role !== "system"), []);
});

test("Pi does not retry HTTP authentication, permission, or quota responses", async () => {
  for (const status of [401, 403, 429]) {
    const retryEvents = [];
    const fixture = runtimeFixture(() => new Response(JSON.stringify({
      error: { message: status === 429 ? "insufficient_quota" : "Incorrect API key provided: PRIVATE_KEY_SENTINEL" },
    }), { status, headers: { "content-type": "application/json" } }));
    await assert.rejects(fixture.runtime.prompt("This response is terminal.", {
      onModelRetry: (event) => retryEvents.push(event),
    }), (error) => {
      assert.notEqual(error.code, "model_connection_failed");
      assert.doesNotMatch(error.message, /PRIVATE_KEY_SENTINEL/u);
      return true;
    });
    assert.equal(fixture.requests.length, 1, `HTTP ${status} must not be retried`);
    assert.deepEqual(retryEvents, []);
    assert.deepEqual(fixture.waits, []);
  }
});

test("a model HTTP retry after Spotify next keeps its receipt and executes the action once", async () => {
  const fixture = runtimeFixture(({ count, body }) => {
    if (count === 1) return spotifyNextResponse();
    const receipt = body.messages.find((message) => message.role === "tool");
    assert.equal(JSON.parse(receipt.content).action, "playback.next");
    if (count === 2) throw networkFailure();
    return textResponse("Spotify skipped once.");
  }, { spotify: true });
  const toolEnds = [];
  const result = await fixture.runtime.prompt("Skip to the next Spotify track once.", {
    onToolEnd: (tool) => toolEnds.push(tool),
  });
  assert.equal(result.text, "Spotify skipped once.");
  assert.equal(fixture.requests.length, 3);
  assert.deepEqual(fixture.requests[2], fixture.requests[1]);
  assert.deepEqual(fixture.writes, [{ action: "next" }]);
  assert.equal(toolEnds.length, 1);
  assert.equal(toolEnds[0].isError, false);
});

test("exhaustion after Spotify next returns its accepted receipt without repeating the action", async () => {
  const fixture = runtimeFixture(({ count }) => {
    if (count === 1) return spotifyNextResponse();
    throw networkFailure();
  }, { spotify: true });
  const result = await fixture.runtime.prompt("Skip one track.");
  assert.equal(result.status, "interrupted");
  assert.deepEqual(result.spotify_write_receipts, [{
    provider: "spotify", ok: true, effect: "write_external",
    action: "playback.next", state: "accepted",
  }]);
  assert.match(result.text, /Spotify accepted the next-track request/u);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|Bearer|SENTINEL/u);
  assert.equal(result.memory_recorded, false);
  assert.equal(fixture.requests.length, 4);
  assert.deepEqual(fixture.writes, [{ action: "next" }]);
});

test("a failure after the model response starts never replays its body or partial text", async () => {
  let responseController;
  const fixture = runtimeFixture(() => new Response(new ReadableStream({
    start(controller) {
      responseController = controller;
      controller.enqueue(new TextEncoder().encode(eventText(completionChunk({ content: "Partial synthetic answer." }))));
    },
  }), { headers: { "content-type": "text/event-stream" } }));
  const deltas = [];
  await assert.rejects(fixture.runtime.prompt("Start a synthetic stream.", {
    onTextDelta(delta) {
      deltas.push(delta);
      responseController.error(new TypeError("terminated"));
    },
  }), (error) =>
    assertSafeConnectionError(error, { code: null }),
  );
  assert.equal(fixture.requests.length, 1);
  assert.deepEqual(deltas, ["Partial synthetic answer."]);
  assert.deepEqual(fixture.waits, []);
  assert.deepEqual(fixture.runtime.agent.state.messages.filter(message => message.role !== "system"), []);
});

test("model fetch declines retries for caller-owned Request bodies and streaming bodies", async () => {
  for (const input of [
    new Request(endpoint, { method: "POST", body: "synthetic request" }),
    endpoint,
  ]) {
    let count = 0;
    const retries = [];
    const fetch = createModelFetch({
      provider,
      fetchImpl: async (request) => {
        count += 1;
        if (request instanceof Request) await request.text();
        throw networkFailure();
      },
      onRetry: (event) => retries.push(event),
    });
    const init = typeof input === "string"
      ? { method: "POST", body: new ReadableStream({ start(controller) { controller.close(); } }), duplex: "half" }
      : undefined;
    await assert.rejects(fetch(input, init), /could not complete the model request/u);
    assert.equal(count, 1);
    assert.deepEqual(retries, []);
  }
});

test("malformed, authentication, and certificate fetch errors are never retried", async () => {
  for (const cause of [
    new TypeError("Failed to parse URL from malformed request"),
    Object.assign(networkFailure(), { code: "ERR_INVALID_URL" }),
    Object.assign(new Error("Incorrect API key"), { status: 401 }),
    networkFailure("CERT_HAS_EXPIRED"),
  ]) {
    let count = 0;
    const retries = [];
    const fetch = createModelFetch({
      provider,
      fetchImpl: async () => { count += 1; throw cause; },
      onRetry: (event) => retries.push(event),
    });
    await assert.rejects(fetch(endpoint, { method: "POST", body: "{}" }));
    assert.equal(count, 1);
    assert.deepEqual(retries, []);
  }
});

test("an overloaded provider is asked again, and a request it then answers completes the turn", async () => {
  const retryEvents = [];
  const fixture = runtimeFixture(({ count }) => count < 3
    ? new Response(JSON.stringify({ error: { message: "Service is too busy." } }), { status: 503, headers: { "content-type": "application/json" } })
    : textResponse("Answered after the provider recovered."));
  const result = await fixture.runtime.prompt("Answer once the provider recovers.", { onModelRetry: (event) => retryEvents.push(event) });
  assert.equal(result.status, "completed");
  assert.equal(result.text, "Answered after the provider recovered.");
  assert.equal(fixture.requests.length, 3);
  assert.deepEqual(fixture.waits, [1000, 2000]);
  assert.deepEqual(retryEvents.map((event) => event.status), [503, 503]);
});

test("a 429 is asked again only when the provider asks for a short wait", async () => {
  const fixture = runtimeFixture(({ count }) => count < 2
    ? new Response(JSON.stringify({ error: { message: "Rate limited." } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "2" } })
    : textResponse("Answered after the short wait."));
  const result = await fixture.runtime.prompt("Answer after a short wait.");
  assert.equal(result.text, "Answered after the short wait.");
  assert.deepEqual(fixture.waits, [2000]);
});

test("a reply that breaks off is asked again before its first byte, and ends as a lost connection after it", async () => {
  const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
  // One that sends its headers and nothing else, then one that breaks within the words.
  const breaking = (...texts) => {
    const parts = texts.map((text) => new TextEncoder().encode(text));
    return new Response(new ReadableStream({ pull(controller) { if (parts.length) controller.enqueue(parts.shift()); else controller.error(new TypeError("terminated", { cause: reset })); } },
      { highWaterMark: 0 }), { headers: { "content-type": "text/event-stream" } });
  };
  const early = runtimeFixture(({ count }) => count === 1 ? breaking() : textResponse("The ferry."));
  const retries = [];
  const whole = await early.runtime.prompt("A question", { onModelRetry: (retry) => retries.push(retry) });
  assert.equal(whole.text, "The ferry.");
  assert.deepEqual([early.requests.length, retries.length], [2, 1]);

  const late = runtimeFixture(() => breaking(eventText(completionChunk({ content: "Try the " }))));
  let shown = "";
  await assert.rejects(late.runtime.prompt("A question", { onTextDelta: (delta) => { shown += delta; } }), { code: "model_connection_failed" });
  assert.deepEqual([shown, late.requests.length], ["Try the ", 1]);
});

test("a connection that died while the computer slept is given up, and asked again when no answer had begun", async (t) => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  // The first two requests are never finished, as when the other end is gone: one before its answer, one within it.
  let asked = 0;
  const server = createServer((request, response) => {
    asked += 1;
    if (asked === 1) return;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("half");
    if (asked > 2) response.end(" and whole");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const watchers = new Set();
  const wake = () => { for (const watcher of [...watchers]) watcher(); };
  const ask = createModelFetch({ provider: "openai", wakeSilenceMs: 60, wait: async () => {},
    watch: (onWake) => { watchers.add(onWake); return () => watchers.delete(onWake); } });
  const url = `http://127.0.0.1:${server.address().port}/`;

  const first = ask(url, { method: "POST", body: "{}" });
  while (asked < 1) await delay(5);
  await delay(120);
  assert.equal(asked, 1, "silence without a wake is left alone");
  wake();
  const response = await first;
  assert.equal(asked, 2);
  assert.equal(response.url, url);
  const reader = response.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "half");
  const rest = reader.read();
  wake();
  await assert.rejects(rest, { code: "model_connection_failed" });
  assert.equal(watchers.size, 0);

  const third = await ask(url, { method: "POST", body: "{}" });
  wake();
  assert.equal(await third.text(), "half and whole");
  await delay(100);
  assert.equal(watchers.size, 0, "a finished reply is no longer watched");

  const stop = new AbortController();
  await ask(url, { method: "POST", body: "{}", signal: stop.signal });
  assert.equal(watchers.size, 1);
  stop.abort();
  assert.equal(watchers.size, 0, "nor is a stopped one whose reader is dropped");
});
