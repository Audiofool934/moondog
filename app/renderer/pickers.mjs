// The composer's pickers, and the player's: which model answers, which service plays, and on which device.
// The two beside the send button each show a mark, with its name in the tooltip and the menu. One not chosen yet reads as the words that choose it: a model,
// without which Moondog can't answer, and while the first run still asks, the music service.
import { EFFORTS } from "./settings.mjs";
import { name, set, setIcon } from "./ui.mjs";

const SERVICE_MARKS = { spotify: "spotify", apple_music: "apple-music", netease: "netease" };
// A model shows its maker's mark: by the account it comes through, or for OpenRouter by the maker its
// model id begins with (anthropic/…, x-ai/…); a maker without a mark here shows OpenRouter's, or the model glyph.
const MAKER_MARKS = { anthropic: "claude", openai: "openai", google: "gemini", deepseek: "deepseek",
  moonshotai: "kimi", "moonshotai-cn": "kimi", xai: "grok", zai: "zai", openrouter: "openrouter", moondog: "moondog" };
const ROUTED_MARKS = { anthropic: "claude", openai: "openai", google: "gemini", deepseek: "deepseek", moonshotai: "kimi", "x-ai": "grok", "z-ai": "zai" };
// An endpoint's model shows its maker's mark when its id names one, as most do.
const NAMED_MARKS = [[/^claude/u, "claude"], [/^(?:gpt|chatgpt|o\d)/u, "openai"], [/^(?:gemini|gemma)/u, "gemini"], [/^deepseek/u, "deepseek"],
  [/^(?:kimi|moonshot)/u, "kimi"], [/^grok/u, "grok"], [/^glm/u, "zai"]];
function makerMark(model) {
  const id = String(model.model ?? "").toLowerCase();
  if (model.provider === "openrouter") return ROUTED_MARKS[id.split("/")[0]] ?? "openrouter";
  if (!String(model.provider ?? "").startsWith("endpoint-")) return MAKER_MARKS[model.provider] ?? "model";
  const [maker, rest] = id.includes("/") ? id.split("/") : [null, id];
  return ROUTED_MARKS[maker] ?? NAMED_MARKS.find(([pattern]) => pattern.test(rest))?.[1] ?? "model";
}

// A picker's pop-up: its words, or its mark when it shows only that, and the item checked in its menu.
function popUp(control, items) {
  const words = control.querySelector("span");
  const mark = control.querySelector(".icon");
  return { control, element: words?.textContent ? words : mark ?? control,
    selected: Math.max(0, items.findIndex((item) => item.checked)) };
}

/** `fields` holds the three buttons. `menu(items, event, anchor)` opens a native menu, and `redraw()` draws the composer again. */
export function createPickers({ fields, state, send, t, menu, settings, previews, notice, limited, redraw }) {
  // The models the menu offers, as Settings keeps them, and the default among them.
  let modelList = { models: [], default: null };
  // Claude models read as their family and version; others by the name their provider gives them.
  // A model goes by the name its provider lists it under, the same here, in Settings and in the menu.
  function prettyModel(model, provider = state.model?.provider) {
    const named = modelList.models.find((entry) => entry.provider === provider && entry.model === model)?.name;
    if (named) return named;
    const claude = String(model ?? "").match(/^claude-(opus|sonnet|haiku|fable)-(\d+)-(\d+)/u);
    return claude ? `Claude ${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}` : String(model ?? "");
  }
  const serviceName = (service) => (service === "netease" ? t()("netease") : service === "apple_music" ? "Apple Music" : "Spotify");
  const effortName = (level) => (level === "default" ? t()("effortDefault") : t()(`effort.${level}`) === `effort.${level}` ? level : t()(`effort.${level}`));
  // The level asked for, and the one the model gets when it lacks that one.
  const effortSaid = (model) => (model.thinking && model.thinking !== model.effort ? `${effortName(model.effort)} → ${effortName(model.thinking)}` : effortName(model.effort));
  const serviceAsked = () => state.firstRun?.needed === true && !state.firstRun.service;
  // Spotify is what the core falls back to. Until one is chosen or Spotify is connected, no service is named as theirs.
  const unchosen = () => !sourceWanted && Boolean(state.firstRun) && !state.firstRun.service && (state.playbackService ?? "spotify") === "spotify" && state.spotify !== "ready";
  function drawPick(button, { mark, label, words }) {
    button.classList.toggle("needed", Boolean(words));
    set(button.lastChild, "textContent", words ?? "");
    const glyph = button.querySelector("svg.icon");
    glyph.classList.toggle("fill", mark !== "model" && mark !== "speaker");
    setIcon(button, mark);
    if (words) { delete button.dataset.tip; button.setAttribute("aria-label", words); } else name(button, label);
  }
  function render() {
    const service = sourceWanted ?? state.playbackService ?? "spotify";
    const chosen = !unchosen();
    drawPick(fields.service, { mark: chosen ? SERVICE_MARKS[service] ?? "spotify" : "speaker", label: chosen ? serviceName(service) : t()("chooseService"),
      words: serviceAsked() && !sourceWanted ? t()("chooseService") : null });
    const model = state.model;
    set(fields.model, "hidden", !model);
    if (!model) return;
    const label = [prettyModel(model.model), model.effort ? effortSaid(model) : ""].filter(Boolean).join(" · ");
    drawPick(fields.model, { mark: makerMark(model), label, words: model.model ? null : t()("chooseModel") });
  }
  // Pickers open as native menus where they show. The model's button shows only its maker's mark, so
  // its menu names what answers: the models kept in Settings, flat, the one this conversation uses
  // checked, then how hard it thinks. A choice here is this conversation's; Settings sets the default.
  async function pickModel(event) {
    const model = state.model ?? {};
    const same = (entry) => entry.provider === model.provider && entry.model === model.model;
    const entries = modelList.models.filter((entry) => entry.ready || same(entry));
    if (model.model && !entries.some(same)) entries.unshift({ provider: model.provider, model: model.model, name: prettyModel(model.model) });
    // Two models of one name, such as GPT through ChatGPT and through the API, say where each comes from.
    const named = (entry) => entries.filter((other) => other.name === entry.name).length > 1 && entry.providerName ? `${entry.name} · ${entry.providerName}` : entry.name;
    const items = entries.map((entry) => ({ id: `model:${entry.provider}:${entry.model}`, label: named(entry), checked: same(entry) }));
    if (model.effortLevels?.length > 1) {
      const asked = model.effort ?? "default";
      items.push(...(items.length ? [{ type: "separator" }] : []), { id: "effort", label: `${t()("effort")} · ${model.effort ? effortSaid(model) : effortName("default")}`,
        submenu: ["default", ...EFFORTS].map((level) => ({ id: `effort:${level}`, label: effortName(level), checked: asked === level })) });
    }
    items.push(...(items.length ? [{ type: "separator" }] : []), { id: "settings", label: t()("modelSettings") });
    const chosen = await menu(items, event, popUp(fields.model, items));
    if (!chosen) return;
    if (chosen === "settings") return settings.show("model");
    if (chosen.startsWith("effort:")) return send({ type: "effort", effort: chosen.slice(7) });
    const [, provider, ...rest] = chosen.split(":");
    if (chosen.startsWith("model:")) send({ type: "model", provider, model: rest.join(":") });
  }
  // The services that can play now, and the one in use: Apple Music always, Spotify once connected and
  // NetEase once ncm-cli is signed in. Connecting or setting one up happens in Settings › Playback.
  const playableServices = (now) => ["spotify", "apple_music", "netease"].filter((service) => service === now || service === "apple_music"
    || (service === "spotify" ? state.spotify === "ready" : state.netease === "ready"));
  // The music service's menu: the services that can play, the one in use checked, then the settings.
  // A choice shows at once and the core's status confirms it; every conversation's agent follows it.
  let sourceWanted = null;
  let wantedTimer = 0;
  async function pickService(event) {
    const now = unchosen() ? null : sourceWanted ?? state.playbackService ?? "spotify";
    const items = playableServices(now).map((service) => ({ id: `service:${service}`, label: serviceName(service), checked: service === now }));
    items.push({ type: "separator" }, { id: "settings", label: t()("playbackSettings") });
    const chosen = await menu(items, event, popUp(fields.service, items));
    if (!chosen) return;
    if (chosen === "settings") settings.show("playback");
    else chooseService(chosen.slice(8));
    redraw();
  }
  // Leaving Apple Music stops its songs in the window's player, never a track Moondog made: On Air and
  // Moondog's own records are no music service's.
  const holdsSongs = () => previews.active() && !previews.state()?.generated && !previews.state()?.file;
  function chooseService(service) {
    if (!unchosen() && service === (sourceWanted ?? state.playbackService)) return;
    if (holdsSongs() && service === "spotify") previews.stop();
    sourceWanted = service;
    clearTimeout(wantedTimer);
    wantedTimer = setTimeout(() => { sourceWanted = null; redraw(); }, 10_000);
    send({ type: "music-service", service });
  }
  // Where music plays: Spotify's devices, then the service itself. The menu opens once the devices are read.
  let devicePicker = null;
  function pickDevice(event) {
    devicePicker = { event };
    if (state.playbackService === "spotify" && state.spotify === "ready") send({ type: "devices" });
    else void showDevices([]);
  }
  // It opens as the device row's pop-up, the device or service in use set on the row's words.
  async function showDevices(devices) {
    const event = devicePicker?.event;
    devicePicker = null;
    const items = [];
    if (state.playbackService === "spotify" && state.spotify === "ready") {
      items.push(...devices.map((device) => ({ id: `device:${device.ref}`, label: device.name, checked: device.active, enabled: !device.restricted })));
      if (!devices.length) items.push({ id: "none", label: t()("noDevices"), enabled: false });
      items.push({ type: "separator" });
    }
    const now = state.playbackService ?? "spotify";
    items.push(...playableServices(now).map((service) => ({ id: `service:${service}`, label: serviceName(service), checked: service === now })));
    items.push({ type: "separator" }, { id: "settings", label: t()("playbackSettings") });
    const chosen = await menu(items, event, popUp(fields.device, items));
    if (chosen === "settings") settings.show("playback");
    else if (chosen?.startsWith("device:")) send({ type: "transfer", ref: chosen.slice(7) });
    else if (chosen?.startsWith("service:") && chosen.slice(8) !== state.playbackService) {
      if (holdsSongs() && chosen === "service:spotify") previews.stop();
      send({ type: "music-service", service: chosen.slice(8) });
    }
  }
  fields.model.addEventListener("click", (event) => void pickModel(event));
  fields.service.addEventListener("click", (event) => void pickService(event));
  fields.device.addEventListener("click", (event) => pickDevice(event));
  return { render, pickModel, pickDevice,
    /** The core's answers: the models kept, the devices found, and the service it now has. */
    receive(data) {
      if (data.type === "model-list" && !data.error) { modelList = { models: data.models ?? [], default: data.default ?? null }; redraw(); }
      if (data.type === "devices" && devicePicker) {
        if (data.error) { devicePicker = null; notice(data.error === "limited" ? limited(data.resumeAt) : t()("noticeDevicesFailed")); }
        else void showDevices(data.devices ?? []);
      }
    },
    settled() { if (sourceWanted === state.playbackService) sourceWanted = null; },
  };
}
