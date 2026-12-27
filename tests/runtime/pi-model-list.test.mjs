import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createConfiguredRuntime } from "../../src/runtime/pi/configured-runtime.mjs";
import { addEndpoints, discoverModels, normalizeBaseUrl, readEndpoints, saveEndpoint } from "../../src/runtime/pi/custom-endpoints.mjs";
import { createPiModels } from "../../src/runtime/pi/model-catalog.mjs";
import { createModelSettings } from "../../src/runtime/pi/model-settings.mjs";
import { PersistentCredentialStore } from "../../src/runtime/pi/persistent-credential-store.mjs";
import { PublicPiModelCatalog } from "../../src/runtime/pi/public-model-catalog.mjs";
import { clampEffort, readPiRuntimeSelection, writePiRuntimeSelection } from "../../src/runtime/pi/runtime-settings.mjs";

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-model-list-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await chmod(root, 0o700);
  const environment = { MOONDOG_CONFIG_HOME: root };
  // The public catalog is never reachable here, so every list is Pi's bundled one.
  const catalog = new PublicPiModelCatalog({ environment, fetchImpl: async () => new Response("{}", { status: 503 }) });
  await catalog.ready;
  const store = new PersistentCredentialStore({ authFile: path.join(root, "auth.json") });
  await store.modify("anthropic", () => ({ type: "api_key", key: "ANTHROPIC_SENTINEL" }));
  return { root, environment, store, settings: createModelSettings({ environment, catalog }) };
}

test("the menu starts as the default, keeps the default, and adds and drops the rest", async t => {
  const { environment, settings } = await fixture(t);
  await writePiRuntimeSelection({ provider: "anthropic", model: "claude-opus-5-5", effort: "medium" }, environment);
  let list = await settings.list();
  assert.deepEqual(list.models.map(entry => entry.model), ["claude-opus-5-5"]);
  assert.deepEqual(list.default, { provider: "anthropic", model: "claude-opus-5-5", effort: "medium", reasoning: true, thinking: "medium" });

  await settings.setListed("anthropic", "claude-sonnet-5-5", true);
  await settings.setListed("openai", "gpt-5", true);
  await settings.setListed("anthropic", "claude-opus-5-5", false);
  list = await settings.list();
  assert.deepEqual(list.models.map(entry => [entry.model, entry.ready]),
    [["claude-opus-5-5", true], ["claude-sonnet-5-5", true], ["gpt-5", false]], "a model without a key stays listed, not ready");
  await settings.setListed("anthropic", "claude-sonnet-5-5", false);
  assert.deepEqual((await settings.list()).models.map(entry => entry.model), ["claude-opus-5-5", "gpt-5"]);
});

test("the menu takes the order it is given, keeps models the order leaves out, and adds none", async t => {
  const { environment, settings } = await fixture(t);
  await writePiRuntimeSelection({ provider: "anthropic", model: "claude-opus-5-5" }, environment);
  await settings.setListed("anthropic", "claude-sonnet-5-5", true);
  await settings.setListed("openai", "gpt-5", true);
  await settings.setOrder([{ provider: "openai", model: "gpt-5" }, { provider: "Anthropic", model: "claude-sonnet-5-5" }, { provider: "xai", model: "grok-9" }]);
  assert.deepEqual((await settings.list()).models.map(entry => entry.model), ["gpt-5", "claude-sonnet-5-5", "claude-opus-5-5"]);
});

test("models added at once, in one window or two, all stay in the menu", async t => {
  const { environment, settings } = await fixture(t);
  await writePiRuntimeSelection({ provider: "anthropic", model: "claude-opus-5-5" }, environment);
  const other = createModelSettings({ environment });
  await Promise.all([settings.setListed("openai", "gpt-5", true), other.setListed("anthropic", "claude-sonnet-5-5", true), settings.setListed("xai", "grok-9", true)]);
  assert.deepEqual((await settings.list()).models.map(entry => entry.model).sort(), ["claude-opus-5-5", "claude-sonnet-5-5", "gpt-5", "grok-9"]);
});

test("an endpoint keeps its key private, never sends it to a new address, and joins the catalog", async t => {
  const { root, environment, settings } = await fixture(t);
  await writePiRuntimeSelection({ provider: "anthropic", model: "claude-opus-5-5" }, environment);
  const saved = await settings.saveEndpoint({ name: "Gateway", format: "openai", baseUrl: "https://gateway.example/v1/chat/completions",
    key: " sk-GATEWAY-SENTINEL ", models: "deepseek-flash, house-model" });
  assert.equal(saved.id, "endpoint-gateway");
  assert.equal(saved.baseUrl, "https://gateway.example/v1");
  assert.equal(saved.keySaved, true);
  assert.equal(JSON.stringify(saved).includes("SENTINEL"), false);
  assert.equal((await stat(path.join(root, "endpoints.json"))).mode & 0o777, 0o600);
  // auth.json keeps only the providers older Moondogs know.
  assert.equal((await readFile(path.join(root, "auth.json"), "utf8")).includes("GATEWAY"), false);

  // Typed model IDs go straight into the menu.
  const list = await settings.list();
  assert.deepEqual(list.models.map(entry => `${entry.provider}/${entry.model}`),
    ["anthropic/claude-opus-5-5", "endpoint-gateway/deepseek-flash", "endpoint-gateway/house-model"]);
  const providers = await settings.providers();
  // An endpoint follows the providers on show; only the ones folded under More providers come after it.
  const row = providers.filter(provider => !provider.more).at(-1);
  assert.equal(row.id, "endpoint-gateway");
  assert.equal(row.signIn, "endpoint");
  assert.equal(JSON.stringify(providers).includes("SENTINEL"), false);

  // A model Pi knows keeps its name and thinking levels; an unknown one is plain text.
  const { models } = await settings.models("endpoint-gateway");
  assert.deepEqual(models.map(entry => [entry.id, entry.name, entry.reasoning]),
    [["deepseek-flash", "DeepSeek V4.1 Flash", true], ["house-model", "house-model", false]]);

  // Same address, blank key: the key stays. A new address needs the key again.
  await settings.saveEndpoint({ id: saved.id, name: "Gateway", format: "openai", baseUrl: "https://gateway.example/v1", key: "", models: "house-model" });
  assert.equal((await readEndpoints(environment))[0].key, "sk-GATEWAY-SENTINEL");
  await settings.saveEndpoint({ id: saved.id, name: "Gateway", format: "openai", baseUrl: "https://other.example/v1", key: "", models: "house-model" });
  assert.equal((await readEndpoints(environment))[0].key, undefined);

  await settings.removeEndpoint(saved.id);
  assert.deepEqual(await readEndpoints(environment), []);
  assert.deepEqual((await settings.list()).models.map(entry => entry.provider), ["anthropic"]);
});

test("an endpoint's address is normalized and checked, and its models can be discovered", async t => {
  assert.equal(normalizeBaseUrl("https://api.example.com/v1/", "openai"), "https://api.example.com/v1");
  assert.equal(normalizeBaseUrl("https://api.example.com/anthropic/v1/messages", "anthropic"), "https://api.example.com/anthropic");
  assert.equal(normalizeBaseUrl("http://localhost:11434/v1", "openai"), "http://localhost:11434/v1");
  for (const bad of ["http://example.com/v1", "https://someone@example.com", "https://example.com/v1?key=1", "not a url"]) {
    assert.throws(() => normalizeBaseUrl(bad, "openai"), { code: "endpoint_url_invalid" }, bad);
  }

  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers, redirect: init.redirect });
    return Response.json({ data: [{ id: "model-a" }, { id: "model-b" }] });
  };
  assert.deepEqual(await discoverModels({ format: "openai", baseUrl: "https://api.example.com/v1", key: "k" }, { fetchImpl }), ["model-a", "model-b"]);
  assert.equal(seen[0].url, "https://api.example.com/v1/models");
  assert.equal(seen[0].headers.Authorization, "Bearer k");
  assert.equal(seen[0].redirect, "error");
  await discoverModels({ format: "anthropic", baseUrl: "https://api.example.com", key: "k" }, { fetchImpl });
  assert.match(seen[1].url, /^https:\/\/api\.example\.com\/v1\/models/u);
  assert.equal(seen[1].headers["x-api-key"], "k");

  const failing = async () => new Response("nope", { status: 401 });
  await assert.rejects(discoverModels({ format: "openai", baseUrl: "https://api.example.com/v1" }, { fetchImpl: failing }), { code: "endpoint_models_unavailable" });

  // Without typed IDs, saving asks the endpoint.
  const root = await mkdtemp(path.join(tmpdir(), "moondog-endpoint-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const saved = await saveEndpoint({ name: "Local", baseUrl: "http://127.0.0.1:1234/v1" }, { MOONDOG_CONFIG_HOME: root },
    { discover: async () => ["local-a"] });
  assert.deepEqual(saved.endpoint.models, ["local-a"]);
  assert.equal(saved.typedModels, false);
});

test("the first model a listener adds becomes the default, and never replaces one", async t => {
  const { environment, settings } = await fixture(t);
  const add = (name, models) => settings.saveEndpoint({ name, format: "openai", baseUrl: `https://${name.toLowerCase()}.example/v1`, key: "k", models });
  const first = await add("First", "house-model, other-model");
  assert.equal(first.defaultModel, "house-model");
  assert.deepEqual(await readPiRuntimeSelection(environment), { provider: "endpoint-first", model: "house-model" });
  // A second endpoint, a model added to the menu and an edited endpoint all leave it.
  assert.equal("defaultModel" in await add("Second", "second-model"), false);
  await settings.setListed("anthropic", "claude-opus-5-5", true);
  assert.equal((await readPiRuntimeSelection(environment)).model, "house-model");
  // So does one whose endpoint is gone: the listener chose it.
  await settings.removeEndpoint(first.id);
  assert.equal("defaultModel" in await add("Third", "third-model"), false);
  assert.equal((await readPiRuntimeSelection(environment)).provider, "endpoint-first");
});

test("with no default, a model added to the menu becomes it once it can answer, and unreadable settings stay", async t => {
  const { root, environment, settings } = await fixture(t);
  await settings.setListed("google", "gemini-3-pro", true);
  assert.equal(await readPiRuntimeSelection(environment), undefined, "no key for it is saved");
  await settings.setListed("anthropic", "claude-opus-5-5", true);
  assert.deepEqual(await readPiRuntimeSelection(environment), { provider: "anthropic", model: "claude-opus-5-5" });

  const file = path.join(root, "settings.json");
  await writeFile(file, "{ broken", { mode: 0o600 });
  await settings.saveEndpoint({ name: "Gateway", format: "openai", baseUrl: "https://gateway.example/v1", key: "k", models: "house-model" }).catch(() => {});
  assert.equal(await readFile(file, "utf8"), "{ broken");
});

test("a discovered local serving window follows only its model and address", async t => {
  const { environment } = await fixture(t);
  const baseUrl = "http://127.0.0.1:1234/v1";
  const data = [
    { id: "deepseek-flash", max_model_len: 8192, context_length: 32768 },
    { id: "local-a", context_length: 8000 },
    { id: "local-b", context_length: -1, max_tokens: 512, meta: { n_ctx_train: 4096 } },
  ];
  const discover = (input, options) => discoverModels(input, { ...options, fetchImpl: async () => Response.json({ data }) });
  const { endpoint } = await saveEndpoint({ name: "Mac", baseUrl }, environment, { discover });
  const stored = (await readEndpoints(environment))[0];
  assert.deepEqual(stored.contextWindows, { "deepseek-flash": 8192, "local-a": 8000 });
  const models = addEndpoints(createPiModels(), [stored]);
  assert.equal(models.getModel(endpoint.id, "deepseek-flash").contextWindow, 8192);
  assert.equal(models.getModel(endpoint.id, "local-a").contextWindow, 8000);
  assert.equal(models.getModel(endpoint.id, "local-a").contextWindowKnown, true);
  assert.equal(models.getModel(endpoint.id, "local-b").contextWindow, 128000);
  assert.equal(models.getModel(endpoint.id, "local-b").contextWindowKnown, false);
  const retained = await saveEndpoint({ id: endpoint.id, name: "Renamed", baseUrl, models: ["local-a", "typed-only"] }, environment);
  assert.deepEqual(retained.endpoint.contextWindows, { "local-a": 8000 });
  const moved = await saveEndpoint({ id: endpoint.id, name: "Moved", baseUrl: "http://localhost:4321/v1", models: ["local-a"] }, environment);
  assert.equal(moved.endpoint.contextWindows, undefined);
});

test("every thinking level reaches a model as the nearest one it has, never more", async () => {
  const models = createPiModels();
  const flash = models.getModel("deepseek", "deepseek-flash");
  const opus = models.getModel("anthropic", "claude-opus-5-5");
  const grok = models.getModel("xai", "grok-4.7");
  assert.equal(clampEffort(flash, "medium"), "low");
  assert.equal(clampEffort(flash, "xhigh"), "high");
  assert.equal(clampEffort(opus, "xhigh"), "xhigh");
  // Off on a model that always thinks is its lightest level.
  assert.equal(clampEffort(opus, "off"), "low");
  assert.equal(clampEffort(grok, "max"), "xhigh");
  const pro = models.getModel("deepseek", "deepseek-v4-pro");
  assert.equal(clampEffort(pro, "low"), "high", "with nothing lighter, the lightest it has");
});

test("a conversation's runtime asks for the clamped level and reports both", async t => {
  const { environment } = await fixture(t);
  const runtime = await createConfiguredRuntime({}, environment, {
    selection: { provider: "anthropic", model: "claude-opus-5-5", effort: "off" },
    runtimeFactory: configuration => ({ configuration }),
  });
  assert.equal(runtime.configuration.effort, "off");
  assert.equal(runtime.configuration.thinkingLevel, "low");
});
