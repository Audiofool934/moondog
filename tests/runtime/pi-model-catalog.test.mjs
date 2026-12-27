import assert from "node:assert/strict";
import test from "node:test";

import {
  listPiModels,
  listPiProviders,
} from "../../src/runtime/pi/model-catalog.mjs";

test("model picker catalog exposes Pi's full built-in provider set", () => {
  const providers = listPiProviders();

  assert.ok(providers.length > 7);
  // Pi's older Codex route is not offered; ChatGPT signs in through openai.
  assert.equal(providers.some((provider) => provider.id === "openai-codex"), false);
  assert.ok(
    providers.some(
      (provider) =>
        provider.id === "github-copilot" && provider.modelCount > 0,
    ),
  );
  assert.deepEqual(Object.keys(providers[0]).sort(), [
    "id",
    "modelCount",
    "name",
  ]);
  for (const id of [
    "anthropic",
    "deepseek",
    "moonshotai",
    "moonshotai-cn",
    "openai",
    "xai",
    "zai",
  ]) {
    assert.ok(
      providers.some((provider) => provider.id === id && provider.modelCount > 0),
    );
  }
  assert.equal(
    providers.find((provider) => provider.id === "zai").name,
    "Z.AI (GLM API)",
  );
  for (const [id, family] of [
    ["moonshotai", "Kimi"],
    ["moonshotai-cn", "Kimi"],
  ]) {
    assert.ok(providers.find((provider) => provider.id === id).name.includes(family));
  }
  for (const [id, name] of [["anthropic", "Anthropic"], ["openai", "OpenAI"], ["xai", "xAI"]]) {
    assert.equal(providers.find((provider) => provider.id === id).name, name);
  }
});

test("model picker catalog returns normalized Pi model metadata", () => {
  const models = listPiModels("openai");
  assert.ok(models.length > 0);
  for (const model of models) {
    assert.deepEqual(Object.keys(model).sort(), ["contextWindow", "id", "name", "reasoning"]);
    assert.ok(model.id && model.name && model.contextWindow > 0, model.id);
    assert.equal(typeof model.reasoning, "boolean", model.id);
  }
  assert.ok(models.some((model) => model.name !== model.id), "a name is more than the ID");
  assert.deepEqual(listPiModels("not-a-pi-provider"), []);
});
