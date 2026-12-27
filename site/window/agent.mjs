import { runWindowRoom } from "../../app/window-room.mjs";

// The scene's Moondog. Each message gets the scene's next exchange: its steps run one by one, the last
// starts the songs in the Music app, and the reply is written at a reading pace. The window follows the
// steps through the agent's events and the words through the turn's callbacks, as it does in the app.
export class SceneAgent {
  constructor({ application, musicApp, clock, exchanges, model }) {
    Object.assign(this, { application, musicApp, clock, exchanges, model });
    this.turns = 0;
    this.calls = 0;
    this.waiting = [];
    const listeners = new Set();
    this.agent = { subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } };
    this.emit = (event) => { for (const listener of listeners) listener(event); };
  }

  publicStatus() {
    return { state: "configured", adapter: "moondog_scene", provider: this.model.provider, model: this.model.model, effort_levels: [] };
  }

  // Resolves when the reply now being written, or the next one, is done.
  answered() { return new Promise((resolve) => this.waiting.push(resolve)); }

  async prompt(text, callbacks = {}) {
    const exchange = this.exchanges[this.turns % this.exchanges.length];
    this.turns += 1;
    for (const step of exchange.steps) {
      const toolCallId = `scene-${(this.calls += 1)}`;
      this.emit({ type: "tool_execution_start", toolCallId, toolName: step.tool, args: step.args ?? {} });
      await this.clock.wait(step.ms);
      if (step.plays) this.musicApp.play(exchange.songs);
      this.emit({ type: "tool_execution_end", toolCallId, toolName: step.tool, isError: false });
    }
    // A word or two at a time, with the small unevenness of a model writing.
    for (const piece of exchange.reply.match(/\S+\s*/gu)) {
      callbacks.onTextDelta?.(piece);
      await this.clock.wait(26 + Math.random() * 38 + (/[.:]\s/u.test(piece) ? 90 : 0));
    }
    this.application.recordTurn(text, exchange.reply);
    for (const resolve of this.waiting.splice(0)) resolve();
    // The song the reply started shows under it with its cover, as a played song does in the app.
    return { status: "completed", text: exchange.reply,
      spotify_write_receipts: [{ action: "playback.resume", state: "accepted",
        targets: [{ title: exchange.songs[0].title, artist_credit: exchange.songs[0].artists.join(", ") }] }] };
  }

  abort() {}
  reset() {}
  restoreSession() {}
}

// Runs the app's window on the scene's core. The two talk over one message port, as in the app, and
// window-room listens the way Electron's MessagePortMain does. `access` is how the listener reaches the
// scene's one model, which is all the composer's menu offers.
export function openSceneRoom({ application, agent, access }) {
  const { model } = agent;
  const channel = new MessageChannel();
  const core = {
    on: (type, listener) => channel.port1.addEventListener(type, listener),
    removeListener: (type, listener) => channel.port1.removeEventListener(type, listener),
    postMessage: (message) => channel.port1.postMessage(message),
    start: () => channel.port1.start(),
    close: () => channel.port1.close(),
  };
  // The page keeps the port from the first "moondog-room" message; module scripts run before DOMContentLoaded.
  const announce = () => window.postMessage("moondog-room", "*", [channel.port2]);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", announce, { once: true });
  else announce();
  // Every play starts the same way: no conversations beside it, the player folded, the record open.
  try {
    localStorage.setItem("moondog.record", "open");
  } catch { /* Without storage the window keeps its defaults, which are the same. */ }
  window.moondogApp = { setLanguage(locale) { document.documentElement.lang = locale; } };

  void runWindowRoom({
    application,
    runtime: agent,
    modelSettings: {
      providers: async () => [{ id: model.provider, name: model.providerName, modelCount: 1, signedIn: true, ...access }],
      models: async (provider) => ({ provider, refresh: null, models: [{ id: model.model, name: model.modelName, effortLevels: [] }] }),
      list: async () => ({ models: [{ provider: model.provider, model: model.model, name: model.modelName, providerName: model.providerName, ready: true, reasoning: false }],
        default: { provider: model.provider, model: model.model, effort: null, reasoning: false, thinking: null } }),
    },
  }, { port: core, send: (message) => core.postMessage(message) });
}
