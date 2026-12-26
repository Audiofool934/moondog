import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { errorForLog, noteProblem, recentProblems } from "../../src/core/recent-problems.mjs";
import { createModelFetch } from "../../src/runtime/pi/model-transport.mjs";
import { createProblemReport } from "../../src/runtime/problem-report.mjs";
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
