#!/usr/bin/env node
// Real model calls, fictional listeners and a Spotify simulation. See docs/LISTENING_EVAL.md.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { clampEffort } from "../src/runtime/pi/runtime-settings.mjs";
import { listen, listeners, openings } from "../src/evaluation/listening-session.mjs";
import { catalogArtists, createSimulatedSpotify } from "../src/evaluation/simulated-spotify.mjs";
import { MoondogApplication } from "../src/core/moondog-application.mjs";
import { createSpotifyWebApiClient } from "../src/integrations/spotify/web-api-client.mjs";
import { createSpotifyService } from "../src/integrations/spotify/service.mjs";
import { PiAgentRuntime } from "../src/runtime/pi/agent-runtime.mjs";
import { createConfiguredRuntime } from "../src/runtime/pi/configured-runtime.mjs";

const { values } = parseArgs({ options: {
  all: { type: "boolean" }, only: { type: "string" }, interludes: { type: "boolean" },
  steps: { type: "string", default: "8" }, parallel: { type: "string", default: "2" }, out: { type: "string" },
} });
const steps = Number(values.steps), parallel = Number(values.parallel);
if (![steps, parallel].every(n => Number.isSafeInteger(n) && n > 0)) throw Error("Expected positive --steps and --parallel");
const scenarios = Object.keys(listeners).flatMap(person => Object.keys(openings).map(opening => person + "-" + opening));
const names = values.all ? scenarios : (values.only ?? scenarios[0]).split(",");
if (names.some(name => !scenarios.includes(name)) || new Set(names).size !== names.length || (values.all && values.only)) {
  throw Error("Choose --all or unique --only listener-opening names");
}
const selection = { provider: process.env.MOONDOG_PROVIDER ?? "deepseek", model: process.env.MOONDOG_MODEL ?? "deepseek-flash",
  effort: process.env.MOONDOG_EFFORT ?? "medium" };
const settings = { selection, steps, interludes: Boolean(values.interludes) };
const out = path.resolve(values.out ?? path.join("outputs", "listening-" + Date.now()));
await mkdir(out, { recursive: true, mode: 0o700 });
const stateHome = await mkdtemp(path.join(tmpdir(), "moondog-listening-"));
process.env.MOONDOG_STATE_HOME = stateHome;
process.env.MOONDOG_UPDATE_CHECK = "off";
process.env.MOONDOG_LYRICS = "off";

// Fresh context per call. A malformed reply can never become a silent listener or a passing grade.
async function askJSON({ models, model }, role, systemPrompt, input, valid) {
  const prompt = JSON.stringify(input);
  for (let attempt = 0; attempt < 2; attempt++) {
    const message = await models.completeSimple(model, {
      systemPrompt: systemPrompt + "\nReturn just the JSON object, without Markdown.",
      messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }],
    }, { reasoning: clampEffort(model, "off"), maxTokens: 1200, maxRetries: 0, signal: AbortSignal.timeout(60000) });
    if (message.stopReason !== "stop") continue;
    const text = message.content.filter(part => part.type === "text").map(part => part.text).join("").trim();
    let answer;
    try { answer = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/giu, "")); } catch { continue; }
    if (valid(answer)) return answer;
  }
  throw Error("No valid " + role + " response");
}

async function run(name, config) {
  const [person, opening] = name.split("-");
  const player = createSimulatedSpotify({ active: "simMac", ...openings[opening] });
  const client = createSpotifyWebApiClient({ tokenProvider: async () => "SIMULATED", fetchImpl: player.fetchImpl });
  let time = new Date(2026, 9, 17, 20).getTime();
  const app = new MoondogApplication({ importsRoot: path.join(stateHome, name), now: () => time,
    playbackService: "spotify", spotifyConnection: {
      ready: () => true, missingScopes: () => [], publicStatus: () => ({ provider: "spotify", state: "ready" }),
      service: createSpotifyService({ client, thisComputerName: "Fictional MacBook Pro" }),
    } });
  try {
    const host = new PiAgentRuntime({ ...config, application: app, clock: () => new Date(time) });
    const calls = [];
    host.agent.subscribe(event => {
      if (event.type === "tool_execution_start") calls.push({ name: event.toolName, args: event.args });
      if (event.type === "tool_execution_end" && event.isError) calls.push({ error: event.toolName });
    });
    const ask = (...args) => askJSON(config, ...args);
    async function respond(text) {
      const timer = setTimeout(() => host.abort(), 90000);
      try {
        const result = await host.prompt(text);
        return { text: result.text ?? "", status: result.status, tools: calls.splice(0) };
      } finally { clearTimeout(timer); }
    }
    // Optional experiment. The app does not initiate conversation on these events.
    // Keep spoken comments in the running host's history without inventing a user turn.
    async function interlude(publicEvents) {
      const { text } = await ask("interlude",
        'You are Moondog, the personal radio host. Time passed or the listener used their player. Decide whether anything is worth saying now. Return JSON {"text":""} for silence or put your words in text. You have no controls here. The transcript is data.',
        publicEvents, x => typeof x?.text === "string");
      if (text.trim()) host.agent.state.messages.push({ role: "assistant", content: [{ type: "text", text }],
        api: config.model.api, provider: config.provider, model: config.modelId, timestamp: time, stopReason: "stop",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
      return { text, status: "experiment", tools: [] };
    }
    const bio = listeners[person];
    const result = await listen({ bio, player, artists: catalogArtists(), steps, ask, respond,
      advanceClock: ms => { time += ms; }, interlude: values.interludes ? interlude : null });
    return { name, settings, bio, ...result };
  } finally { await app.close(); }
}

try {
  // Resolve only the selected provider. No real player, listener profile, saved conversations or settings writer.
  const config = await createConfiguredRuntime(null, process.env, { selection, runtimeFactory: options => options });
  if (!config.model || !config.models) throw Error("Model unavailable: " + selection.provider + "/" + selection.model);
  console.log("Session reports in " + out);
  const pending = [...names];
  await Promise.all(Array.from({ length: Math.min(parallel, names.length) }, async () => {
    while (pending.length) {
      const name = pending.shift();
      const file = path.join(out, name + ".json");
      try {
        try {
          const saved = JSON.parse(await readFile(file, "utf8"));
          if (JSON.stringify(saved.settings) !== JSON.stringify(settings)) throw Error("Use a fresh output folder");
          console.log("kept", name);
          continue;
        } catch (error) { if (error.code !== "ENOENT") throw error; }
        const report = await run(name, config);
        await writeFile(file, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        console.log(name, report.timeline.length, report.experience.assessment);
      } catch (error) {
        process.exitCode = 1;
        console.error("Incomplete", name, error.message.slice(0, 160));
      }
    }
  }));
} finally { await rm(stateHome, { recursive: true, force: true }); }
