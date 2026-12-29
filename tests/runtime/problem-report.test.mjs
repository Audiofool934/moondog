import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { errorForLog, keepProblems, noteProblem, readProblems, recentProblems } from "../../src/core/recent-problems.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";
import { createModelFetch } from "../../src/runtime/pi/model-transport.mjs";
import { createProblemReport, problemsFile, serverWasCutOff } from "../../src/runtime/problem-report.mjs";
import { serverPaths } from "../../src/runtime/server/protocol.mjs";
import { formatLocalResult, problemReportText } from "../../src/surfaces/cli/format-output.mjs";

const home = path.join(os.tmpdir(), "mara-vale-fictional");
const environment = { HOME: home, MOONDOG_STATE_HOME: path.join(home, "state"), MOONDOG_CONFIG_HOME: path.join(home, "config"), MOONDOG_API_KEY: "sk-fictional-secret" };

test("a report has codes and states, and nothing that names the listener, their music or their keys", async () => {
  const fetch = createModelFetch({ provider: "openai", wait: async () => {}, fetchImpl: async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`connect ${home} Harbour Lights sk-fictional-secret`), { code: "ECONNRESET" }) });
  } });
  await assert.rejects(fetch("https://example.invalid/v1", { method: "POST", body: "{}" }), { code: "model_connection_failed" });
  await createModelFetch({ provider: "openai", fetchImpl: async () => new Response("Harbour Lights", { status: 401 }) })("https://example.invalid/v1", { method: "POST", body: "{}" });
  noteProblem("tool", Object.assign(new Error("Harbour Lights was not found"), { code: "library_not_ready" }));
  noteProblem("tool", Object.assign(new Error("again"), { code: "library_not_ready" }));
  noteProblem("tool", Object.assign(new Error("x"), { code: "Harbour Lights / Mara Vale" }));
  noteProblem("tool", Object.assign(new Error("stopped"), { name: "AbortError" }));
  assert.deepEqual(recentProblems().map(({ area, code, count }) => [area, code, count]),
    [["tool", "Error", 1], ["tool", "library_not_ready", 2], ["model", "HTTP_401", 1], ["model", "ECONNRESET", 1]]);

  const report = createProblemReport({ server: true, environment, home, started: 0 })({ runtime: { state: "configured", provider: "endpoint-maras-server", model: "maras-model" }, playbackService: "spotify" }, 120_000);
  const text = problemReportText({ ...report, log: report.log ?? "~/state/server.log" });
  for (const said of ["Server: running, this process open for 2 min", "Model: custom", "Music service: spotify", "tool: library_not_ready (2 times)", "model: ECONNRESET"]) assert.ok(text.includes(said), said);
  assert.doesNotMatch(text, /mara|vale|Harbour|sk-|secret/iu);
  if (process.platform !== "win32") assert.equal(report.log, "~/state/server.log");
  assert.match(formatLocalResult("doctor", { ok: true, checks: [], report }), /If something goes wrong[\s\S]*Moondog \d/u);
});

test("a state folder outside the home folder is not spelled out", { skip: process.platform === "win32" }, () => {
  const elsewhere = createProblemReport({ environment: { ...environment, MOONDOG_STATE_HOME: "/srv/mara-vale" }, home })({ runtime: null });
  assert.doesNotMatch(elsewhere.log, /mara|srv/u);
  assert.match(elsewhere.log, /^server\.log/u);
  assert.equal(elsewhere.model, "none");
});

test("only the latest twenty problems are kept", () => {
  for (let index = 0; index < 30; index += 1) noteProblem("tool", `fictional_${index}`);
  assert.equal(recentProblems().length, 20);
  assert.equal(recentProblems()[0].code, "fictional_29");
});

test("an error in the log says what kind it was and where, and quotes nothing", () => {
  const folder = path.join(os.homedir(), "private");
  const error = Object.assign(new SyntaxError("Unexpected token in \"play Harbour Lights\n    at the pier (/tmp/Harbour Lights.txt:1:2)\nkey sk-fictional-secret\""), { code: "bad_reply" });
  error.stack += `\n    at read (${folder}/read.mjs:4:5)\n    at async file://${folder}/room.mjs:6:7`;
  const text = errorForLog(error);
  assert.match(text, /^SyntaxError bad_reply\n {4}at .*problem-report\.test\.mjs:\d+:\d+/u);
  assert.ok(text.includes("at read (~"));
  assert.doesNotMatch(text, /Harbour|pier|sk-|token/u);
  assert.ok(!text.includes(os.homedir()));
  try { JSON.parse("Harbour Lights"); } catch (parse) { assert.doesNotMatch(errorForLog(parse), /Harbour/u); }
  assert.equal(errorForLog("Harbour Lights"), "Error unknown");
  assert.equal(errorForLog(null), "Error unknown");
});

test("a tool call the model filled in wrongly is counted, without what it said", async (t) => {
  const app = new MoondogApplication({ importsRoot: "/moondog-fictional-missing-source" });
  t.after(() => app.close());
  const faux = fauxProvider(), models = createModels();
  models.setProvider(faux.provider);
  const runtime = new PiAgentRuntime({ application: app, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
  const wrong = (name, input) => fauxAssistantMessage([fauxToolCall(name, input)], { stopReason: "toolUse" });
  const [tool] = runtime.agent.state.tools.filter(({ parameters }) => parameters.required?.length);
  faux.setResponses([wrong(tool.name, { harbour_lights: 1 }), wrong(tool.name, { harbour_lights: 2 }), wrong("harbour_lights", {}), fauxAssistantMessage([fauxText("Sorry.")])]);
  await runtime.prompt("Hello.");
  assert.deepEqual(recentProblems().slice(0, 2).map(({ area, code, count }) => [area, code, count]), [["tool", "tool_unknown", 1], ["tool", "arguments_invalid", 2]]);
});

// The last test: from here on this process keeps its problems.
test("the last errors are there after Moondog has closed", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "moondog-problems-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const place = { HOME: root, MOONDOG_STATE_HOME: root, MOONDOG_CONFIG_HOME: root };
  const file = problemsFile(place);
  const report = (now = Date.now()) => createProblemReport({ environment: place, home: root })({ runtime: null }, now);
  assert.equal(report().running_minutes, null);
  // Another process had them, and was killed.
  spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { keepProblems, noteProblem } from ${JSON.stringify(new URL("../../src/core/recent-problems.mjs", import.meta.url).href)};
    noteProblem("tool", "before_opening");
    keepProblems(${JSON.stringify(file)});
    noteProblem("model", Object.assign(new Error("Harbour Lights"), { code: "ECONNRESET" }));
    process.kill(process.pid, "SIGKILL");
  `]);
  if (process.platform !== "win32") {
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal(report().server, "not_running");
    await writeFile(path.join(root, "server.pid"), "99999999");
    assert.match(problemReportText(report(Date.now() + 5 * 3_600_000)), /Server: not running, and the last one ended without closing\n[\s\S]* {2}5 hours ago, model: ECONNRESET\n {2}5 hours ago, tool: before_opening\n/u);
  }
  assert.deepEqual(report().problems.slice(0, 2).map(({ code }) => code), ["ECONNRESET", "before_opening"]);
  // Two in one millisecond keep their order, the later one first.
  const at = Date.now() + 1000;
  await writeFile(file, JSON.stringify([{ at, area: "tool", code: "earlier", count: 1 }, { at, area: "tool", code: "later", count: 1 }]));
  assert.deepEqual(report().problems.slice(0, 2).map(({ code }) => code), ["later", "earlier"]);
  // The next one goes on from there, and a file that makes no sense counts as empty.
  keepProblems(file);
  noteProblem("tool", "after_opening");
  assert.equal(readProblems(file).at(-1).code, "after_opening");
  assert.ok(readProblems(file).length <= 20);
  assert.equal(report().running_minutes >= 0, true);
  await writeFile(file, JSON.stringify([{ area: "tool", code: "Harbour Lights", at: 1, count: 1 }, { at: 1, count: 1 }, null, 7]));
  assert.deepEqual(readProblems(file), []);
});

test("a server that is still closing is not taken for one that was cut off", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "moondog-cut-off-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const place = { MOONDOG_STATE_HOME: root, MOONDOG_CONFIG_HOME: root };
  assert.equal(serverWasCutOff(place), false);
  await writeFile(serverPaths(place).owner, String(process.pid));
  assert.equal(serverWasCutOff(place), false);
  await writeFile(serverPaths(place).owner, String(spawnSync(process.execPath, ["--version"]).pid));
  assert.equal(serverWasCutOff(place), true);
});
