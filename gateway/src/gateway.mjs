// The Moondog model's gateway: one model named "moondog", open to listeners who hold an invite
// code. The code is the bearer key. The gateway holds the upstream key and picks the upstream
// model, so neither ships in the app, and it counts each code's tokens against a daily allowance.
// It keeps no conversation: only token counts per code per day.

import { ADMIN_PAGE } from "./admin-page.mjs";
import { invitePage } from "./invite-page.mjs";

export const MODEL_ID = "moondog";
export const INVITE_PATTERN = /^md-[0-9a-hjkmnp-tv-z]{24}$/u;

const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
// The most one reply may write: what the app asks of this model.
const MAX_REPLY_TOKENS = 8192;
const MAX_LABEL = 80;
// A web search or page read costs about as much as this many model tokens, so it counts this much
// against the code's daily allowance and the day's total.
export const WEB_CALL_TOKENS = 20_000;
const WEB_TIMEOUT_MS = 30_000;
const MAX_WEB_TEXT = 200_000;
const MAX_NOTE = 1000;
// The allowance day turns at midnight in Beijing, where most of the first listeners are.
const DAY_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const quotaDay = (at) => new Date(at + DAY_OFFSET_MS).toISOString().slice(0, 10);
const secondsToNextDay = (at) => Math.ceil((DAY_MS - ((at + DAY_OFFSET_MS) % DAY_MS)) / 1000);

export async function hashInvite(code) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function newInviteCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `md-${[...bytes].map((byte) => CODE_ALPHABET[byte % 32]).join("")}`;
}

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
});

// OpenAI's error shape, so every client that speaks Chat Completions can show the message.
const refusal = (status, code, message, headers) => json(status, { error: { message, type: "moondog_gateway_error", code } }, headers);

const bearer = (request) => /^Bearer\s+(\S+)$/u.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";

async function sameSecret(given, expected) {
  if (!given || !expected) return false;
  const [a, b] = await Promise.all([hashInvite(given), hashInvite(expected)]);
  return a === b;
}

const hasImage = (messages) => messages.some((message) => Array.isArray(message?.content) &&
  message.content.some((part) => part?.type === "image_url" || part?.type === "image"));

const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const estimateTokens = (characters) => Math.ceil(characters / 3);
// What an image costs in the estimate below, whatever the size of its file.
const IMAGE_TOKENS = 1500;

/** A request's input tokens, for when the upstream reports none. An image's data is not text. */
function estimateInput(length, messages) {
  let characters = length;
  let images = 0;
  for (const message of messages) {
    for (const part of Array.isArray(message?.content) ? message.content : []) {
      if (part?.type !== "image_url") continue;
      images += 1;
      const url = part.image_url?.url;
      if (typeof url === "string" && url.startsWith("data:image/")) characters -= url.length;
    }
  }
  return estimateTokens(Math.max(characters, 0)) + images * IMAGE_TOKENS;
}

// Every field passes through but the ones that make one request cost more than its tokens show:
// extra replies, very long ones, and tools the upstream runs itself.
function withoutPaidExtras({ n: _n, web_search_options: _search, ...body }) {
  for (const field of ["max_tokens", "max_completion_tokens"]) {
    if (field in body && !(body[field] <= MAX_REPLY_TOKENS)) body[field] = MAX_REPLY_TOKENS;
  }
  if ("tools" in body) {
    const sent = Array.isArray(body.tools) ? body.tools : [null];
    const tools = sent.filter((tool) => tool?.type === "function");
    if (tools.length) body.tools = tools;
    else if (sent.length) {
      delete body.tools;
      delete body.tool_choice;
    }
  }
  return body;
}

/**
 * Passes an upstream event stream through, naming the model "moondog" in every event and reading
 * the token counts from the last one. `settle` runs once, when the stream ends or the listener
 * hangs up, with the counts the upstream reported or null when it reported none, and the number of
 * events that passed: about one token each. It does not run for a stream that ends with no part of
 * an answer in it: the upstream refused, and a refusal costs nothing.
 */
// A model that reasons streams one event per token, thousands in a long answer. The Worker has
// little CPU for each request, so events are rewritten as text, a block of lines at a time, and
// only an event that carries usage is parsed. In JSON text an unescaped quote only ever delimits
// a key or a string, so this pattern cannot match inside the content of a message.
const MODEL_FIELD = /"model"\s*:\s*"(?:[^"\\]|\\.)*"/gu;
const USAGE_FIELD = /"usage"\s*:\s*\{/u;

export function relayEventStream(body, settle) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  let usage = null;
  let events = 0;
  let answered = false;
  let settled = false;
  const finish = (ended = false) => {
    if (settled) return;
    settled = true;
    if (ended && !answered && !usage) return;
    settle(usage, events);
  };
  const rewrite = (block) => {
    // A block starts at the start of a line.
    if (block.startsWith("data:")) events += 1;
    for (let at = block.indexOf("\ndata:"); at >= 0; at = block.indexOf("\ndata:", at + 6)) events += 1;
    answered ||= block.includes('"choices"');
    if (USAGE_FIELD.test(block)) {
      for (const line of block.split("\n")) {
        if (!line.startsWith("data:") || !USAGE_FIELD.test(line)) continue;
        try { usage = JSON.parse(line.slice(5)).usage ?? usage; } catch { /* Not an event; pass it on as it is. */ }
      }
    }
    return block.replace(MODEL_FIELD, `"model":"${MODEL_ID}"`);
  };
  return new ReadableStream({
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            pending += decoder.decode();
            if (pending) controller.enqueue(encoder.encode(rewrite(pending)));
            controller.close();
            finish(true);
            return;
          }
          pending += decoder.decode(value, { stream: true });
          const end = pending.lastIndexOf("\n");
          if (end >= 0) {
            const block = pending.slice(0, end + 1);
            pending = pending.slice(end + 1);
            controller.enqueue(encoder.encode(rewrite(block)));
            return;
          }
        }
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      finish();
      await reader.cancel(reason).catch(() => {});
    },
  });
}

// Work that runs out of sight, such as rebuilding a listener's reading, asks for the whole reply:
// the upstream answers once, and the gateway sends that answer as a few events of the stream the
// app expects. Relaying a long answer token by token can use up the Worker's CPU and cut the
// stream; this way the Worker only waits. A comment line every few seconds keeps the connection
// open while the upstream thinks.
export const WHOLE_REPLY_HEADER = "x-moondog-delivery";
const KEEP_ALIVE_MS = 10_000;
// Apps before the header send the same work; its tools name it.
const BACKGROUND_TOOLS = new Set(["moondog_submit_listener_profile", "moondog_record_profile_check", "moondog_submit_memory_reflection"]);
const backgroundWork = (body) => Array.isArray(body.tools) &&
  body.tools.some((tool) => BACKGROUND_TOOLS.has(tool?.function?.name ?? tool?.name));

/** The events of a stream that carries one finished Chat Completions answer. */
export function completionEvents(completion) {
  const base = { id: completion?.id ?? "moondog", object: "chat.completion.chunk", created: completion?.created ?? 0, model: MODEL_ID };
  const choice = completion?.choices?.[0] ?? {};
  const { content, tool_calls: calls, role: _role, ...rest } = choice.message ?? {};
  const delta = (value) => ({ ...base, choices: [{ index: 0, delta: value }] });
  const events = [];
  const reasoning = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null && value !== undefined && value !== ""));
  events.push(delta({ role: "assistant", ...reasoning }));
  if (typeof content === "string" && content) events.push(delta({ content }));
  if (Array.isArray(calls) && calls.length) {
    events.push(delta({ tool_calls: calls.map((call, index) => ({ index, id: call.id, type: "function",
      function: { name: call.function?.name ?? "", arguments: call.function?.arguments ?? "" } })) }));
  }
  events.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason ?? "stop" }] });
  if (completion?.usage) events.push({ ...base, choices: [], usage: completion.usage });
  return events;
}

// `record` runs at most once: with the answer's counts, or with none when the listener hangs up and
// that stops the upstream, because it may have read the request by then. An answer that comes anyway
// counts as usual. A refusal costs nothing. `keepAlive` holds the Worker until the cost is known.
function wholeReplyStream(answer, record, signal, keepAlive) {
  const encoder = new TextEncoder();
  const hungUp = new AbortController();
  const stop = AbortSignal.any([signal, hungUp.signal].filter(Boolean));
  const recorded = Promise.withResolvers();
  let timer = null;
  let settled = false;
  const settle = (...counts) => {
    if (settled) return;
    settled = true;
    if (counts.length) record(...counts);
    recorded.resolve();
  };
  return new ReadableStream({
    async start(controller) {
      const send = (text) => controller.enqueue(encoder.encode(text));
      timer = setInterval(() => send(": thinking\n\n"), KEEP_ALIVE_MS);
      send(": thinking\n\n");
      let events;
      try {
        const reply = await answer(stop);
        const text = reply.ok ? await reply.text() : (await reply.body?.cancel().catch(() => {}), null);
        let completion = null;
        try { completion = text === null ? null : JSON.parse(text); } catch { completion = null; }
        if (completion?.choices?.length || completion?.usage) settle(completion.usage, estimateTokens(text.length));
        else settle();
        events = completion?.choices?.length ? completionEvents(completion)
          : [{ error: { message: "The Moondog model couldn't answer this request. Try again in a moment.", type: "moondog_gateway_error",
            code: reply.status === 429 ? "upstream_busy" : "upstream_error" } }];
      } catch {
        if (stop.aborted) settle(null, 0);
        else settle();
        events = [{ error: { message: "The Moondog model didn't answer. Try again in a moment.", type: "moondog_gateway_error", code: "upstream_unreachable" } }];
      } finally {
        clearInterval(timer);
      }
      if (hungUp.signal.aborted) return;
      send(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`);
      controller.close();
    },
    cancel() {
      clearInterval(timer);
      keepAlive?.(recorded.promise);
      hungUp.abort();
    },
  });
}

const page = (html) => new Response(html, {
  headers: {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex",
  },
});
const adminPage = () => page(ADMIN_PAGE);

/**
 * @param {object} options
 * @param {object} options.store invites and daily token counts; see store-d1.mjs
 * @param {object} options.upstream { baseUrl, apiKey, model, visionModel, extraBody }
 * @param {object} [options.web] { search, read, apiKey, engine }: the web service's addresses, or null
 * @param {object} options.limits { dailyTokens, globalDailyTokens, perMinute, endsAt }
 * @param {string} options.adminToken the owner's key for /admin
 */
export function createGateway({ store, upstream, web = null, limits, adminToken, fetch = globalThis.fetch, now = Date.now }) {
  async function admit(request) {
    const code = bearer(request);
    if (!INVITE_PATTERN.test(code)) return { refused: refusal(401, "invite_invalid", "This invite code isn't one Moondog knows. Check it and enter it again.") };
    const at = now();
    const day = quotaDay(at);
    const { invite, used, totalUsed } = await store.lookup(await hashInvite(code), day);
    if (!invite) return { refused: refusal(401, "invite_invalid", "This invite code isn't one Moondog knows. Check it and enter it again.") };
    if (invite.status !== "active") return { refused: refusal(401, "invite_revoked", "This invite code is no longer active.") };
    const endsAt = invite.expiresAt ?? limits.endsAt;
    if (endsAt && at >= endsAt) return { refused: refusal(403, "beta_ended", "The Moondog model's test period has ended. Thank you for listening.") };
    const dailyTokens = invite.dailyTokenLimit ?? limits.dailyTokens;
    return { invite, day, at, used, totalUsed, dailyTokens };
  }

  const allowance = ({ invite, used, dailyTokens, at }) => ({
    label: invite.label,
    model: MODEL_ID,
    daily_tokens: dailyTokens,
    used_today: used,
    resets_in_seconds: secondsToNextDay(at),
  });

  // A code that may make one more request now: known, active, within today's allowance and the
  // minute's limit. The model and the web share these.
  async function allow(request) {
    const admitted = await admit(request);
    if (admitted.refused) return admitted;
    const { invite, at, used, totalUsed, dailyTokens } = admitted;
    const wait = String(secondsToNextDay(at));
    if (used >= dailyTokens) {
      return { refused: refusal(429, "daily_allowance_used", "You've used today's Moondog allowance. It starts again at midnight, Beijing time.", { "retry-after": wait }) };
    }
    if (totalUsed >= limits.globalDailyTokens) {
      return { refused: refusal(429, "beta_capacity_reached", "The Moondog model is at today's limit for all testers. It starts again at midnight, Beijing time.", { "retry-after": wait }) };
    }
    // The store counts this request in the clock minute it falls in, and answers with the count.
    const minute = Math.floor(at / 60_000);
    if (limits.perMinute && (await store.countRequest(invite.id, minute)) > limits.perMinute) {
      return { refused: refusal(429, "rate_limited", "Too many requests in a minute. Wait a moment and try again.", { "retry-after": String(60 - Math.floor((at % 60_000) / 1000)) }) };
    }
    return admitted;
  }

  async function chat(request, context) {
    const admitted = await allow(request);
    if (admitted.refused) return admitted.refused;
    const { invite, day } = admitted;

    const raw = await request.text();
    if (raw.length > MAX_REQUEST_BYTES) return refusal(413, "request_too_large", "This request is too large for the Moondog model.");
    let body;
    try { body = JSON.parse(raw); } catch { body = null; }
    if (!body || typeof body !== "object" || !Array.isArray(body.messages)) {
      return refusal(400, "request_invalid", "The request must be a Chat Completions body with messages.");
    }
    const streaming = body.stream === true;
    // A request with an image goes to the vision model when the owner set one apart.
    const model = upstream.visionModel && hasImage(body.messages) ? upstream.visionModel : upstream.model;
    const whole = streaming && (request.headers.get(WHOLE_REPLY_HEADER) === "whole" || backgroundWork(body));
    const forwarded = { ...withoutPaidExtras(body), ...upstream.extraBody, model, ...(whole ? { stream: false } : {}) };
    if (streaming && !whole) forwarded.stream_options = { ...body.stream_options, include_usage: true };
    else delete forwarded.stream_options;

    const estimatedInput = estimateInput(raw.length, body.messages);
    const record = (usage, estimatedOutput) => {
      const input = count(usage?.prompt_tokens) || estimatedInput;
      const output = count(usage?.completion_tokens) || estimatedOutput;
      context?.waitUntil?.(store.addUsage(invite.id, day, { input, output }).catch(() => {}));
    };

    if (whole) {
      const answer = (signal) => fetch(`${upstream.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${upstream.apiKey}` },
        body: JSON.stringify(forwarded),
        signal,
      });
      return new Response(wholeReplyStream(answer, record, request.signal, (promise) => context?.waitUntil?.(promise)), {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
      });
    }

    let reply;
    try {
      reply = await fetch(`${upstream.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${upstream.apiKey}` },
        body: JSON.stringify(forwarded),
        signal: request.signal,
      });
    } catch {
      return refusal(502, "upstream_unreachable", "The Moondog model didn't answer. Try again in a moment.");
    }

    if (!reply.ok) {
      // The upstream's own words can name the upstream; the status alone tells the app what to do.
      await reply.body?.cancel().catch(() => {});
      const status = reply.status === 429 || reply.status >= 500 ? reply.status : 502;
      const headers = reply.headers.get("retry-after") ? { "retry-after": reply.headers.get("retry-after") } : {};
      return refusal(status, "upstream_error", "The Moondog model couldn't answer this request. Try again in a moment.", headers);
    }
    // An upstream can refuse a stream with status 200 and one JSON object. That is read below.
    const events = !/^application\/json\b/iu.test(reply.headers.get("content-type") ?? "");
    if (streaming && reply.body && events) {
      return new Response(relayEventStream(reply.body, record), {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
      });
    }
    const text = await reply.text();
    let completion;
    try { completion = JSON.parse(text); } catch { completion = null; }
    // Neither an answer nor a count: a refusal, whose words can name the upstream.
    if (!completion?.choices?.length && !completion?.usage) return refusal(502, "upstream_error", "The Moondog model couldn't answer this request. Try again in a moment.");
    record(completion.usage, estimateTokens(text.length));
    if (typeof completion.model === "string") completion.model = MODEL_ID;
    return json(200, completion);
  }

  // Moondog's own web search and page reading, for the app's web search role. The answer has the
  // app's shape, whatever the service behind it answers.
  async function webCall(operation, request, context) {
    if (!web?.[operation]) return refusal(503, "web_unavailable", "Moondog's web search isn't set up on this gateway.");
    const admitted = await allow(request);
    if (admitted.refused) return admitted.refused;
    const input = await request.json().catch(() => null);
    const query = typeof input?.query === "string" ? input.query.trim().slice(0, 400) : "";
    const target = typeof input?.url === "string" ? input.url.trim() : "";
    if (operation === "search" ? !query : !/^https?:\/\/[^\s]{1,2040}$/u.test(target)) {
      return refusal(400, "request_invalid", operation === "search" ? "Send a query." : "Send a public http or https URL.");
    }
    const body = operation === "search"
      ? { search_engine: web.engine, search_query: query, count: Math.min(Math.max(count(input.count) || 10, 1), 10) }
      : { url: target, return_format: "markdown", retain_images: false, timeout: 20 };
    let reply;
    try {
      reply = await fetch(web[operation], {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${web.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(WEB_TIMEOUT_MS)].filter(Boolean)),
      });
    } catch {
      return refusal(502, "web_unreachable", "Moondog's web search didn't answer. Try again in a moment.");
    }
    const data = await reply.json().catch(() => null);
    // A page the service could not read is an answer, not a fault, and costs nothing.
    if (operation === "read" && (!reply.ok || typeof data?.reader_result?.content !== "string")) {
      if (reply.status === 429 || reply.status >= 500) return refusal(502, "web_failed", "Moondog's web search couldn't answer. Try again in a moment.");
      return json(200, { status: "unavailable" });
    }
    if (!reply.ok || !data || data.error) return refusal(502, "web_failed", "Moondog's web search couldn't answer. Try again in a moment.");
    context?.waitUntil?.(store.addUsage(admitted.invite.id, admitted.day, { input: WEB_CALL_TOKENS, output: 0 }).catch(() => {}));
    if (operation === "read") {
      const page = data.reader_result;
      return json(200, { status: "found", title: typeof page.title === "string" ? page.title.slice(0, 300) : "", content: page.content.slice(0, MAX_WEB_TEXT) });
    }
    const results = (Array.isArray(data.search_result) ? data.search_result : []).slice(0, 10).map((item) => ({
      title: String(item?.title ?? "").slice(0, 300),
      url: String(item?.link ?? ""),
      snippet: String(item?.content ?? "").slice(0, 1500),
      published_at: typeof item?.publish_date === "string" && item.publish_date ? item.publish_date.slice(0, 100) : null,
    })).filter((item) => item.title && /^https?:\/\//u.test(item.url));
    return json(200, { results });
  }

  async function admin(request, url) {
    if (!(await sameSecret(bearer(request), adminToken))) return refusal(401, "admin_unauthorized", "Not allowed.");
    const [, , resource, id, action] = url.pathname.split("/");
    if (resource !== "invites") return refusal(404, "not_found", "Not found.");
    if (request.method === "GET" && !id) {
      return json(200, { day: quotaDay(now()), daily_tokens: limits.dailyTokens, invites: await store.listInvites(quotaDay(now())) });
    }
    if (request.method === "POST" && !id) {
      const input = await request.json().catch(() => ({}));
      const labels = Array.isArray(input.labels) ? input.labels : [input.label];
      const note = typeof input.note === "string" ? input.note.trim().slice(0, MAX_NOTE) : "";
      const created = [];
      for (const label of labels.slice(0, 200)) {
        const code = newInviteCode();
        const stored = await store.createInvite({
          hash: await hashInvite(code),
          label: String(label ?? "").slice(0, MAX_LABEL),
          dailyTokenLimit: count(input.daily_tokens) || null,
          expiresAt: count(input.expires_at) || null,
          note,
          createdAt: now(),
        });
        // The code is shown here once; only its hash is kept.
        created.push({ id: stored, label: String(label ?? "").slice(0, MAX_LABEL), code });
      }
      return json(201, { invites: created });
    }
    if (request.method === "PATCH" && /^\d+$/u.test(id ?? "") && !action) {
      const input = await request.json().catch(() => ({}));
      const changes = {};
      if (typeof input.label === "string") changes.label = input.label.trim().slice(0, MAX_LABEL);
      if (typeof input.note === "string") changes.note = input.note.trim().slice(0, MAX_NOTE);
      if (!("label" in changes) && !("note" in changes)) return refusal(400, "request_invalid", "Send a label or a note.");
      const changed = await store.editInvite(Number(id), changes);
      return changed ? json(200, { id: Number(id), ...changes }) : refusal(404, "not_found", "No such invite.");
    }
    if (request.method === "POST" && id && (action === "revoke" || action === "restore")) {
      const changed = await store.setStatus(Number(id), action === "revoke" ? "revoked" : "active");
      return changed ? json(200, { id: Number(id), status: action === "revoke" ? "revoked" : "active" }) : refusal(404, "not_found", "No such invite.");
    }
    return refusal(404, "not_found", "Not found.");
  }

  return async function handle(request, context) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname.replace(/\/+$/u, "") || "/"}`;
    try {
      if (route === "POST /v1/chat/completions") return await chat(request, context);
      if (route === "POST /v1/web/search") return await webCall("search", request, context);
      if (route === "POST /v1/web/read") return await webCall("read", request, context);
      if (route === "GET /v1/models") {
        const admitted = await admit(request);
        return admitted.refused ?? json(200, { object: "list", data: [{ id: MODEL_ID, object: "model", owned_by: "moondog" }] });
      }
      if (route === "GET /v1/invite") {
        const admitted = await admit(request);
        return admitted.refused ?? json(200, allowance(admitted));
      }
      // The owner's page. It holds no data: it asks /admin/invites with the key the owner types.
      if (route === "GET /admin") return adminPage();
      // An invite link opened in a browser: a page that hands the code to the app.
      if (route.startsWith("GET /invite/")) {
        const code = route.slice("GET /invite/".length).toLowerCase();
        return INVITE_PATTERN.test(code) ? page(invitePage(code)) : refusal(404, "not_found", "Not found.");
      }
      if (url.pathname.startsWith("/admin/")) return await admin(request, url);
      if (route === "GET /") return json(200, { service: "moondog-model", model: MODEL_ID });
      return refusal(404, "not_found", "Not found.");
    } catch {
      return refusal(500, "gateway_error", "The Moondog model's gateway failed. Try again in a moment.");
    }
  };
}
