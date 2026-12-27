import assert from "node:assert/strict";
import test from "node:test";
import { createPickers } from "../../app/renderer/pickers.mjs";

// The three buttons as far as a picker's menu needs them, and a native menu that answers what the test chooses.
function room(state, choose) {
  const button = () => ({ querySelector: () => null, addEventListener() {} });
  const sent = [], menus = [], notices = [];
  let redraws = 0;
  const pickers = createPickers({ fields: { model: button(), service: button(), device: button() }, state, send: (message) => sent.push(message),
    t: () => (key) => key, menu: async (items) => { menus.push(items); return choose(items); }, settings: { show: (section) => sent.push({ shown: section }) },
    previews: { active: () => false }, notice: (text) => notices.push(text), limited: () => "limited", redraw: () => { redraws += 1; } });
  return { pickers, sent, menus, notices, redraws: () => redraws };
}

test("the model's menu checks the one in use, tells two of one name apart, and sends the choice", async () => {
  const { pickers, sent, menus } = room({ model: { provider: "openai", model: "gpt-a", effortLevels: ["low", "high"], effort: "high" } }, () => "model:endpoint-1:org/a:free");
  pickers.receive({ type: "model-list", models: [
    { provider: "openai", model: "gpt-a", name: "GPT A", providerName: "OpenAI", ready: true },
    { provider: "chatgpt", model: "gpt-a", name: "GPT A", providerName: "ChatGPT", ready: true },
    { provider: "xai", model: "grok", name: "Grok", ready: false },
  ] });
  await pickers.pickModel(null);
  const models = menus[0].filter((item) => item.id?.startsWith("model:"));
  assert.deepEqual(models.map((item) => [item.label, item.checked]), [["GPT A · OpenAI", true], ["GPT A · ChatGPT", false]]);
  assert.equal(menus[0].find((item) => item.id === "effort").submenu.find((item) => item.checked).id, "effort:high");
  // A model's own id may hold colons.
  assert.deepEqual(sent, [{ type: "model", provider: "endpoint-1", model: "org/a:free" }]);
});

test("the device menu waits for Spotify's devices, and says so when they can't be read", async () => {
  const { pickers, sent, menus, notices } = room({ playbackService: "spotify", spotify: "ready" }, () => "device:kitchen");
  pickers.pickDevice(null);
  assert.deepEqual(sent, [{ type: "devices" }]);
  assert.equal(menus.length, 0);
  pickers.receive({ type: "devices", devices: [{ ref: "kitchen", name: "Kitchen", active: true }] });
  await Promise.resolve();
  assert.deepEqual(sent.at(-1), { type: "transfer", ref: "kitchen" });
  // Devices nobody asked for open nothing.
  pickers.receive({ type: "devices", devices: [] });
  assert.equal(menus.length, 1);
  pickers.pickDevice(null);
  pickers.receive({ type: "devices", error: "limited" });
  assert.deepEqual(notices, ["limited"]);
});
