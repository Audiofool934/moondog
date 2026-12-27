import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createGateway, hashInvite, INVITE_PATTERN, MODEL_ID, newInviteCode, quotaDay, WHOLE_REPLY_HEADER } from "../src/gateway.mjs";
import { createMemoryStore } from "../src/store-memory.mjs";

const sse = (events) => new Response(
  new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      // Split mid-line, as a network does.
      const text = `${events.map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`).join("")}`;
      const cut = Math.floor(text.length / 2);
      controller.enqueue(encoder.encode(text.slice(0, cut)));
      controller.enqueue(encoder.encode(text.slice(cut)));
      controller.close();
    },
  }),
  { status: 200, headers: { "content-type": "text/event-stream" } },
);

async function setup({ upstreamReply, extraBody = {}, limits = {}, at = Date.UTC(2026, 10, 14, 10), web = null, visionModel = null } = {}) {
  const store = createMemoryStore();
  const calls = [];
  const pending = [];
  const handle = createGateway({
    store,
    upstream: { baseUrl: "https://upstream.example/v4", apiKey: "upstream-key", model: "secret-upstream-model", visionModel, extraBody },
    web,
    limits: { dailyTokens: 1000, globalDailyTokens: 5000, perMinute: 20, endsAt: null, ...limits },
    adminToken: "admin-token",
    now: () => at,
    fetch: async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return upstreamReply(url, init);
    },
  });
  const context = { waitUntil: (promise) => pending.push(promise) };
  const call = (path, { method = "GET", key, body, headers = {}, signal } = {}) => handle(new Request(`https://moondog.example${path}`, {
    method,
    signal,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  }), context);
  const created = await (await call("/admin/invites", { method: "POST", key: "admin-token", body: { label: "first tester" } })).json();
  return { store, calls, call, code: created.invites[0].code, settle: () => Promise.all(pending), day: quotaDay(at) };
}

const chatBody = (extra = {}) => ({ model: MODEL_ID, messages: [{ role: "user", content: "play something" }], ...extra });

test("a new invite code has the shape the app accepts", () => {
  assert.match(newInviteCode(), INVITE_PATTERN);
});

test("a stream names the model moondog, hides the upstream and counts its tokens", async () => {
  const { call, calls, code, store, settle, day } = await setup({
    upstreamReply: () => sse([
      { id: "1", model: "secret-upstream-model", choices: [{ delta: { content: "On " } }] },
      { id: "1", model: "secret-upstream-model", choices: [{ delta: { content: "air." } }] },
      { id: "1", model: "secret-upstream-model", choices: [], usage: { prompt_tokens: 120, completion_tokens: 30 } },
      "[DONE]",
    ]),
  });
  const reply = await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody({ stream: true }) });
  assert.equal(reply.status, 200);
  const text = await reply.text();
  assert.ok(!text.includes("secret-upstream-model"));
  assert.ok(text.includes(`"model":"${MODEL_ID}"`));
  assert.ok(text.trimEnd().endsWith("data: [DONE]"));
  assert.equal(calls[0].url, "https://upstream.example/v4/chat/completions");
  assert.equal(calls[0].body.model, "secret-upstream-model");
  assert.deepEqual(calls[0].body.stream_options, { include_usage: true });
  assert.equal(calls[0].headers.authorization, "Bearer upstream-key");
  await settle();
  assert.deepEqual(store.usage.get(`1 ${day}`), { input: 120, output: 30, requests: 1 });
});

// The events of a stream, as the app's client reads them: comment lines are skipped.
const streamEvents = (text) => text.split("\n").filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
  .map((line) => JSON.parse(line.slice(6)));

test("a stream with usage in the middle of a block keeps it, and a content quote stays as written", async () => {
  const { call, code, store, settle, day } = await setup({
    upstreamReply: () => sse([
      { id: "1", model: "secret-upstream-model", choices: [{ delta: { content: 'say "model":"x" here' } }] },
      { id: "1", model: "secret-upstream-model", choices: [{ delta: {}, finish_reason: "stop" }], usage: null },
      { id: "1", model: "secret-upstream-model", choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
      "[DONE]",
    ]),
  });
  const text = await (await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody({ stream: true }) })).text();
  const events = streamEvents(text);
  assert.equal(events[0].choices[0].delta.content, 'say "model":"x" here');
  assert.ok(events.every((event) => event.model === MODEL_ID));
  await settle();
  assert.deepEqual(store.usage.get(`1 ${day}`), { input: 7, output: 3, requests: 1 });
});

test("a whole reply asks the upstream once and sends its answer as a few events", async () => {
  const { call, calls, code, store, settle, day } = await setup({
    upstreamReply: () => Response.json({ id: "a1", created: 5, model: "secret-upstream-model", choices: [{ index: 0, finish_reason: "tool_calls",
      message: { role: "assistant", content: "", reasoning_content: "Thinking it through.",
        tool_calls: [{ id: "call_1", type: "function", function: { name: "moondog_submit_listener_profile", arguments: '{"summary":"You"}' } }] } }],
      usage: { prompt_tokens: 900, completion_tokens: 40 } }),
  });
  const reply = await call("/v1/chat/completions", { method: "POST", key: code, headers: { [WHOLE_REPLY_HEADER]: "whole" },
    body: chatBody({ stream: true, stream_options: { include_usage: true } }) });
  assert.equal(reply.status, 200);
  assert.match(reply.headers.get("content-type"), /text\/event-stream/u);
  const text = await reply.text();
  assert.ok(!text.includes("secret-upstream-model"));
  assert.ok(text.trimEnd().endsWith("data: [DONE]"));
  assert.equal(calls[0].body.stream, false);
  assert.equal(calls[0].body.stream_options, undefined);
  const events = streamEvents(text);
  assert.ok(events.length <= 5);
  assert.equal(events[0].choices[0].delta.reasoning_content, "Thinking it through.");
  const call0 = events.find((event) => event.choices[0]?.delta?.tool_calls)?.choices[0].delta.tool_calls[0];
  assert.deepEqual(call0, { index: 0, id: "call_1", type: "function", function: { name: "moondog_submit_listener_profile", arguments: '{"summary":"You"}' } });
  assert.equal(events.find((event) => event.choices[0]?.finish_reason)?.choices[0].finish_reason, "tool_calls");
  assert.deepEqual(events.at(-1).usage, { prompt_tokens: 900, completion_tokens: 40 });
  await settle();
  assert.deepEqual(store.usage.get(`1 ${day}`), { input: 900, output: 40, requests: 1 });
});

test("an older app's background work gets a whole reply by its tools, and a conversation still streams", async () => {
  const { call, calls, code } = await setup({
    upstreamReply: () => Response.json({ choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }] }),
  });
  const tools = (name) => [{ type: "function", function: { name, parameters: { type: "object" } } }];
  await (await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody({ stream: true, tools: tools("moondog_record_profile_check") }) })).text();
  assert.equal(calls[0].body.stream, false);
  await (await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody({ stream: true, tools: tools("moondog_play") }) })).text();
  assert.equal(calls[1].body.stream, true);
});

test("a whole reply that the upstream refuses ends with an error event", async () => {
  const { call, code } = await setup({ upstreamReply: () => new Response("busy", { status: 503 }) });
  const text = await (await call("/v1/chat/completions", { method: "POST", key: code, headers: { [WHOLE_REPLY_HEADER]: "whole" },
    body: chatBody({ stream: true }) })).text();
  const [event] = streamEvents(text);
  assert.equal(event.error.code, "upstream_error");
  assert.ok(!text.includes("busy"));
});

// A stream the upstream has not finished, and so has not counted.
const unfinished = (events) => new Response(new ReadableStream({
  start(controller) {
    const encoder = new TextEncoder();
    for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
  },
}), { status: 200, headers: { "content-type": "text/event-stream" } });
const tokenEvent = (content) => ({ id: "chatcmpl-0123456789abcdef", object: "chat.completion.chunk", created: 1700000000,
  model: "secret-upstream-model", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] });

async function stopAfter(reply, count) {
  const reader = reply.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (streamEvents(text).length < count) text += decoder.decode((await reader.read()).value, { stream: true });
  await reader.cancel();
}

test("a stopped reply costs about what was written, not the size of its events", async () => {
  const { call, code, store, settle, day } = await setup({ upstreamReply: () => unfinished(Array.from({ length: 500 }, () => tokenEvent(" air"))) });
  await stopAfter(await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody({ stream: true }) }), 500);
  await settle();
  const used = store.usage.get(`1 ${day}`);
  assert.ok(used.output >= 500 && used.output < 1500, `counted ${used.output}`);
  assert.ok(used.input > 0 && used.input < 100, `counted ${used.input}`);
});

test("a stopped reply about an image does not count the image's data as text", async () => {
  const { call, code, store, settle, day } = await setup({ upstreamReply: () => unfinished([tokenEvent("A")]) });
  const messages = [{ role: "user", content: [{ type: "text", text: "what is this cover?" },
    { type: "image_url", image_url: { url: `data:image/png;base64,${"A".repeat(2_000_000)}` } }] }];
  await stopAfter(await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody({ stream: true, messages }) }), 1);
  await settle();
  const { input } = store.usage.get(`1 ${day}`);
  assert.ok(input >= 1500 && input < 10_000, `counted ${input}`);
});

test("a whole reply costs nothing when the upstream refuses, and its input when the listener hangs up", async () => {
  const headers = { [WHOLE_REPLY_HEADER]: "whole" };
  const body = chatBody({ stream: true, messages: [{ role: "user", content: "a".repeat(30_000) }] });
  const refused = await setup({ upstreamReply: () => new Response("busy", { status: 429 }) });
  await (await refused.call("/v1/chat/completions", { method: "POST", key: refused.code, headers, body })).text();
  const unreachable = await setup({ upstreamReply: () => { throw new TypeError("fetch failed"); } });
  await (await unreachable.call("/v1/chat/completions", { method: "POST", key: unreachable.code, headers, body })).text();
  for (const { settle, store } of [refused, unreachable]) {
    await settle();
    assert.equal(store.usage.size, 0);
  }

  const never = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  for (const hangUp of [(reply, controller) => { controller.abort(); return reply.text(); }, (reply) => reply.body.cancel()]) {
    const { call, code, store, settle, day } = await setup({ upstreamReply: never });
    const controller = new AbortController();
    const reply = await call("/v1/chat/completions", { method: "POST", key: code, headers, body, signal: controller.signal });
    await hangUp(reply, controller);
    await settle();
    const { input, output, requests } = store.usage.get(`1 ${day}`);
    assert.ok(input > 10_000 && input < 10_100, `counted ${input}`);
    assert.deepEqual({ output, requests }, { output: 0, requests: 1 });
  }
});

test("a refusal that the upstream sends with status 200 costs nothing and keeps its words", async () => {
  const words = { error: { code: "1301", message: "secret-upstream-model refused" } };
  for (const body of [chatBody(), chatBody({ stream: true })]) {
    const { call, code, store, settle } = await setup({ upstreamReply: () => Response.json(words) });
    const reply = await call("/v1/chat/completions", { method: "POST", key: code, body });
    assert.equal(reply.status, 502);
    const text = await reply.text();
    assert.equal(JSON.parse(text).error.code, "upstream_error");
    assert.ok(!text.includes("secret-upstream-model"));
    await settle();
    assert.equal(store.usage.size, 0);
  }

  const stream = await setup({ upstreamReply: () => sse([words]) });
  await (await stream.call("/v1/chat/completions", { method: "POST", key: stream.code, body: chatBody({ stream: true }) })).text();
  await stream.settle();
  assert.equal(stream.store.usage.size, 0);

  const web = { search: "https://upstream.example/v4/web_search", read: "https://upstream.example/v4/reader", apiKey: "upstream-key", engine: "engine-one" };
  const search = await setup({ web, upstreamReply: () => Response.json(words) });
  const reply = await search.call("/v1/web/search", { method: "POST", key: search.code, body: { query: "x" } });
  assert.equal(reply.status, 502);
  await search.settle();
  assert.equal(search.store.usage.size, 0);
});

test("a stream that ends without the upstream's counts still costs what was written", async () => {
  const { call, code, store, settle, day } = await setup({ upstreamReply: () => sse([tokenEvent("A"), tokenEvent("B")]) });
  await (await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody({ stream: true }) })).text();
  await settle();
  const { input, output, requests } = store.usage.get(`1 ${day}`);
  assert.ok(input > 0 && output >= 2, `counted ${input} and ${output}`);
  assert.equal(requests, 1);
});

test("a whole reply that arrives after the listener hung up costs what the upstream counted", async () => {
  const headers = { [WHOLE_REPLY_HEADER]: "whole" };
  const answer = { choices: [{ message: { content: "done" } }], usage: { prompt_tokens: 100, completion_tokens: 7000 } };
  for (const [late, expected] of [[() => Response.json(answer), { input: 100, output: 7000, requests: 1 }], [() => new Response("busy", { status: 429 }), undefined]]) {
    const upstream = Promise.withResolvers();
    let signal;
    const { call, code, store, settle, day } = await setup({ upstreamReply: (_url, init) => { signal = init.signal; return upstream.promise; } });
    const reply = await call("/v1/chat/completions", { method: "POST", key: code, headers, body: chatBody({ stream: true }) });
    await reply.body.cancel();
    assert.ok(signal.aborted, "hanging up asks the upstream to stop");
    assert.equal(store.usage.size, 0, "nothing is counted before the upstream is done");
    upstream.resolve(late());
    await settle();
    assert.deepEqual(store.usage.get(`1 ${day}`), expected);
  }
});

test("extras that cost more than their tokens show never reach the upstream", async () => {
  const { call, calls, code } = await setup({ extraBody: { thinking: { type: "enabled" }, temperature: 1 },
    upstreamReply: () => Response.json({ choices: [{ message: { content: "ok" } }] }) });
  const own = { type: "function", function: { name: "moondog_play", parameters: { type: "object" } } };
  const send = async (extra) => {
    await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody(extra) });
    return calls.at(-1).body;
  };
  assert.deepEqual(await send({ n: 50, max_tokens: 1_000_000, max_completion_tokens: "1000000", web_search_options: {}, tools: [{ type: "web_search" }, own],
    tool_choice: "auto", reasoning_effort: "low", temperature: 0 }), { ...chatBody(), model: "secret-upstream-model", max_tokens: 8192, max_completion_tokens: 8192,
    tools: [own], tool_choice: "auto", reasoning_effort: "low", thinking: { type: "enabled" }, temperature: 1 });
  const bare = await send({ max_tokens: 900, tools: [{ type: "web_search" }], tool_choice: "required" });
  assert.equal(bare.max_tokens, 900);
  assert.ok(!("tools" in bare) && !("tool_choice" in bare));
});

test("Cloudflare keeps no request addresses, because an invite link's holds the code", async () => {
  const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /^\[observability\.logs\]\nenabled = true\ninvocation_logs = false$/mu);
});

test("a plain reply is renamed and counted", async () => {
  const { call, code, store, settle, day } = await setup({
    upstreamReply: () => Response.json({ model: "secret-upstream-model", choices: [{ message: { content: "hi" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }),
  });
  const reply = await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody() });
  assert.equal((await reply.json()).model, MODEL_ID);
  await settle();
  assert.deepEqual(store.usage.get(`1 ${day}`), { input: 10, output: 2, requests: 1 });
});

test("an unknown or revoked code is refused before the upstream is called", async () => {
  const { call, calls, code } = await setup({ upstreamReply: () => Response.json({}) });
  const unknown = await call("/v1/chat/completions", { method: "POST", key: newInviteCode(), body: chatBody() });
  assert.equal(unknown.status, 401);
  assert.equal((await unknown.json()).error.code, "invite_invalid");
  assert.equal((await call("/admin/invites/1/revoke", { method: "POST", key: "admin-token" })).status, 200);
  const revoked = await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody() });
  assert.equal((await revoked.json()).error.code, "invite_revoked");
  assert.equal(calls.length, 0);
});

test("the daily allowance stops a code until the next day", async () => {
  const { call, code, store, day } = await setup({ upstreamReply: () => Response.json({}) });
  await store.addUsage(1, day, { input: 900, output: 100 });
  const reply = await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody() });
  assert.equal(reply.status, 429);
  assert.equal((await reply.json()).error.code, "daily_allowance_used");
  // 10:00 UTC is 18:00 in Beijing: six hours to midnight there.
  assert.equal(reply.headers.get("retry-after"), String(6 * 3600));
  const status = await (await call("/v1/invite", { key: code })).json();
  assert.equal(status.used_today, 1000);
  assert.equal(status.daily_tokens, 1000);
});

test("the limit for all testers and the per-minute limit refuse with their own codes", async () => {
  const everyone = await setup({ upstreamReply: () => Response.json({}), limits: { dailyTokens: 100000, globalDailyTokens: 500 } });
  await everyone.store.addUsage(7, everyone.day, { input: 500, output: 0 });
  const full = await everyone.call("/v1/chat/completions", { method: "POST", key: everyone.code, body: chatBody() });
  assert.equal((await full.json()).error.code, "beta_capacity_reached");

  const fast = await setup({ upstreamReply: () => Response.json({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }), limits: { perMinute: 3 } });
  const send = () => fast.call("/v1/chat/completions", { method: "POST", key: fast.code, body: chatBody() });
  assert.deepEqual([(await send()).status, (await send()).status, (await send()).status], [200, 200, 200]);
  const limited = await send();
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, "rate_limited");
  assert.equal(limited.headers.get("retry-after"), "60", "the wait runs to the end of the clock minute");
  assert.equal(fast.calls.length, 3, "a refused request never reaches the upstream");
});

test("an upstream failure never passes the upstream's own words on", async () => {
  const { call, code } = await setup({
    upstreamReply: () => new Response(JSON.stringify({ error: { message: "secret-upstream-model overloaded" } }), { status: 503 }),
  });
  const reply = await call("/v1/chat/completions", { method: "POST", key: code, body: chatBody() });
  assert.equal(reply.status, 503);
  assert.ok(!(await reply.text()).includes("secret-upstream-model"));
});

test("the admin routes need the owner's key and never return a stored code", async () => {
  const { call, code } = await setup({ upstreamReply: () => Response.json({}) });
  assert.equal((await call("/admin/invites", { key: code })).status, 401);
  const listing = await (await call("/admin/invites", { key: "admin-token" })).json();
  assert.equal(listing.invites.length, 1);
  assert.equal(listing.invites[0].label, "first tester");
  assert.ok(!JSON.stringify(listing).includes(code));
  assert.equal(typeof (await hashInvite(code)), "string");
});

test("the owner can rename a code and keep a note on it", async () => {
  const { call, code } = await setup({ upstreamReply: () => Response.json({}) });
  assert.equal((await call("/admin/invites/1", { method: "PATCH", key: code, body: { note: "x" } })).status, 401);
  const edited = await call("/admin/invites/1", { method: "PATCH", key: "admin-token", body: { label: " Mei ", note: "Sent by WeChat on Nov 21" } });
  assert.equal(edited.status, 200);
  assert.deepEqual(await edited.json(), { id: 1, label: "Mei", note: "Sent by WeChat on Nov 21" });
  assert.equal((await call("/admin/invites/1", { method: "PATCH", key: "admin-token", body: {} })).status, 400);
  assert.equal((await call("/admin/invites/9", { method: "PATCH", key: "admin-token", body: { note: "x" } })).status, 404);
  const made = await (await call("/admin/invites", { method: "POST", key: "admin-token", body: { labels: ["Ana"], note: "Apple Music" } })).json();
  const { invites, daily_tokens } = await (await call("/admin/invites", { key: "admin-token" })).json();
  assert.equal(daily_tokens, 1000);
  assert.deepEqual(invites.map(({ id, label, note }) => ({ id, label, note })), [
    { id: 1, label: "Mei", note: "Sent by WeChat on Nov 21" },
    { id: made.invites[0].id, label: "Ana", note: "Apple Music" },
  ]);
  const invite = await (await call("/v1/invite", { key: code })).json();
  assert.equal(invite.label, "Mei");
  assert.equal(invite.note, undefined);
});

test("the admin page holds no data and asks for the key", async () => {
  const { call } = await setup({ upstreamReply: () => Response.json({}) });
  const page = await call("/admin");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/u);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/u);
  const html = await page.text();
  assert.match(html, /Admin key/u);
  assert.ok(!html.includes("first tester"));
});

test("an invite link opens a page that hands the code to the app", async () => {
  const { call, code } = await setup({ upstreamReply: () => Response.json({}) });
  const page = await call(`/invite/${code.toUpperCase()}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/u);
  const html = await page.text();
  assert.ok(html.includes(`href="moondog://invite/${code}"`));
  assert.ok(html.includes("https://moondog.audiofool.ai"));
  assert.equal((await call("/invite/md-not-a-code")).status, 404);
  assert.equal((await call("/invite/<script>")).status, 404);
});

test("an image goes to the vision model when the owner set one apart, and to the chat model otherwise", async () => {
  const image = { role: "user", content: [{ type: "text", text: "what is this cover?" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] };
  const answer = () => Response.json({ model: "x", choices: [{ message: { role: "assistant", content: "A record." } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  const apart = await setup({ upstreamReply: answer, visionModel: "secret-vision-model" });
  await apart.call("/v1/chat/completions", { method: "POST", key: apart.code, body: chatBody({ messages: [image] }) });
  await apart.call("/v1/chat/completions", { method: "POST", key: apart.code, body: chatBody() });
  assert.deepEqual(apart.calls.map((call) => call.body.model), ["secret-vision-model", "secret-upstream-model"]);
  assert.deepEqual(apart.calls[0].body.messages, [image]);
  const same = await setup({ upstreamReply: answer });
  await same.call("/v1/chat/completions", { method: "POST", key: same.code, body: chatBody({ messages: [image] }) });
  assert.equal(same.calls[0].body.model, "secret-upstream-model");
});

test("web search and page reading answer in the app's shape and count against the allowance", async () => {
  const web = { search: "https://upstream.example/v4/web_search", read: "https://upstream.example/v4/reader", apiKey: "upstream-key", engine: "engine-one" };
  const { call, calls, code, store, settle, day } = await setup({
    web, limits: { dailyTokens: 50_000, globalDailyTokens: 1_000_000 },
    upstreamReply: (url) => url.endsWith("/web_search")
      ? Response.json({ search_result: [{ title: "Moondog", link: "https://example.com/moondog", content: "Alan Freed's show", publish_date: "2026-11-01" }, { title: "No link" }] })
      : Response.json({ reader_result: { title: "Moondog page", content: "# Moondog\n\nText." } }),
  });
  assert.equal((await call("/v1/web/search", { method: "POST", key: "md-wrong", body: { query: "x" } })).status, 401);
  const found = await call("/v1/web/search", { method: "POST", key: code, body: { query: " moondog radio ", count: 50 } });
  assert.equal(found.status, 200);
  assert.deepEqual(await found.json(), { results: [{ title: "Moondog", url: "https://example.com/moondog", snippet: "Alan Freed's show", published_at: "2026-11-01" }] });
  assert.deepEqual(calls[0].body, { search_engine: "engine-one", search_query: "moondog radio", count: 10 });
  assert.equal(calls[0].headers.authorization, "Bearer upstream-key");
  const page = await (await call("/v1/web/read", { method: "POST", key: code, body: { url: "https://example.com/moondog" } })).json();
  assert.deepEqual(page, { status: "found", title: "Moondog page", content: "# Moondog\n\nText." });
  assert.equal((await call("/v1/web/read", { method: "POST", key: code, body: { url: "file:///etc/passwd" } })).status, 400);
  await settle();
  assert.equal(store.usage.get(`1 ${day}`).input, 40_000);
  // Two web calls used most of a 50,000-token day; the third finds it used up.
  await call("/v1/web/search", { method: "POST", key: code, body: { query: "more" } });
  await settle();
  assert.equal((await call("/v1/web/search", { method: "POST", key: code, body: { query: "again" } })).status, 429);
});

test("a gateway without a web service says so", async () => {
  const { call, code } = await setup({ upstreamReply: () => Response.json({}) });
  const reply = await call("/v1/web/search", { method: "POST", key: code, body: { query: "x" } });
  assert.equal(reply.status, 503);
  assert.equal((await reply.json()).error.code, "web_unavailable");
});
