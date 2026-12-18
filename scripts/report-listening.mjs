#!/usr/bin/env node
// Offline review index. Retain every intervention in the source report, including silence.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { listeners, openings } from "../src/evaluation/listening-session.mjs";

const folder = process.argv[2];
if (!folder) throw Error("Pass a listening evaluation output folder");
const available = new Set(await readdir(folder));
const reports = [];
const relationships = [];
for (const person of Object.keys(listeners)) {
  const source = person + ".json";
  if (available.has(source)) {
    const record = JSON.parse(await readFile(path.join(folder, source), "utf8"));
    relationships.push(record);
    for (const session of record.sessions) {
      reports.push({ ...session, settings: record.settings, name: person + " day " + session.day, source });
    }
  }
  for (const opening of Object.keys(openings)) {
    const file = person + "-" + opening + ".json";
    if (available.has(file)) reports.push({ ...JSON.parse(await readFile(path.join(folder, file), "utf8")), source: file });
  }
}
if (!reports.length) throw Error("No session reports");
const { settings } = reports[0];
if (!reports.every(r => JSON.stringify(r.settings) === JSON.stringify(settings))) throw Error("Mixed run settings");
const events = reports.flatMap(r => r.timeline);
const actions = reports.flatMap(r => r.diagnostics);
const messages = actions.filter(a => a.status !== "experiment");
const experiments = events.filter(e => e.action !== "say" && e.reply !== undefined);
const withDecisions = reports.filter(r => r.decisions.length);
const count = (list, fn) => list.filter(fn).length;
// A state change can merit inspection even when both models liked the outcome.
// These are observations. A requested replay, for example, should reset progress.
const observations = [];
const transitions = [];
for (const r of reports) {
  for (const { event, status, tools, writes, unsupported, projection } of r.diagnostics) {
    const { beforeHost: before, afterHost: after } = r.timeline[event - 1];
    const link = `[${r.name} #${event}](./${r.source})`;
    if (projection !== undefined) {
      const current = after.song?.title ?? "(empty)";
      const next = projection?.nextIfUnchanged?.title ?? "(end)";
      const request = r.timeline[event - 1].text;
      const outcome = projection ? `${current} → ${next} in ${projection.remainingMs / 1000}s` : "Not playing";
      transitions.push(`- ${link} · ${quote(request)} · ${quote(outcome)}`);
    }
    if (before.playing && after.playing && before.song && after.song &&
        before.song.title === after.song.title && before.song.artist === after.song.artist &&
        after.progressMs < before.progressMs) {
      observations.push(`- ${link} · Same song label, progress moved from ${before.progressMs} ms to ${after.progressMs} ms.`);
    }
    if (unsupported.length) observations.push(`- ${link} · The simulator lacked a requested route.`);
    const errors = tools.filter(tool => tool.error);
    if (errors.length) observations.push(`- ${link} · Tool errors during the turn (${errors.map(tool => quote(tool.error)).join(", ")}). Check for recovery.`);
    if (status !== "completed" && status !== "experiment") observations.push(`- ${link} · Incomplete turn with ${writes.length} write attempts.`);
  }
}
function quote(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/[\[\]*_`|\\]/gu, "\\$&").replace(/\s+/gu, " ");
}
const lines = [
  "# Listening sessions", "",
  `${reports.length} sessions with ${quote(settings.selection.provider)}/${quote(settings.selection.model)}. Each had up to ${settings.steps} listener events.`,
  "All players and listeners were simulated. No model heard audio. Each role used a separate context on the same model.",
  "", "## What happened", "",
  `- ${events.length} listener events included ${messages.length} messages across ${count(reports, r => r.timeline.some(e => e.action === "say"))} sessions.`,
  `- ${count(messages, a => a.status !== "completed")} host turns did not complete. The simulator recorded ${messages.flatMap(a => a.writes).length} write attempts and ${messages.flatMap(a => a.unsupported).length} unsupported routes.`,
  `- ${experiments.length} experimental opportunities to speak included ${count(experiments, e => e.reply.trim())} comments and ${count(experiments, e => !e.reply.trim())} silences.`,
  `- ${count(reports, r => r.ended === "listener")} sessions ended when the listener left. The rest reached the step limit.`,
  ...relationships.length ? ["", "## Returning listeners", "",
    "Visits were scheduled. Return intentions are simulated self-reports. An independent reviewer compared visits without seeing those ratings.",
    ...relationships.flatMap(({ name, sessions, review }) => [
      "", `### [${name}](./${name}.json)`, "",
      ...sessions.map(s => {
        const turns = s.diagnostics.filter(d => d.status !== "experiment" && d.availableMemory?.recent_sessions.length);
        return `- Day ${s.day} · ${s.opening} · ${turns.length} ${turns.length === 1 ? "message" : "messages"} with prior conversations available · return ${s.reflection.return} · ${quote(s.reflection.reason)}`;
      }), "",
      `Review (${review.assessment}, ${review.references.map(r => "day " + r.day + " #" + r.event).join(", ")}) · ${quote(review.evidence)}`,
    ])] : [],
  ...transitions.length ? ["", "## Next transition if left alone", "",
    "These predictions follow the simulated queue immediately after each write attempt. Later actions can change them.", "", ...transitions] : [],
  "", "## Player observations", "", ...(observations.length ? observations : ["No rewinds, missing routes or incomplete turns detected."]),
  "", "## Reading the reviews", "",
  "The decision reviewer saw the public timeline through that event and diagnostics. The experience reviewer also saw the listener's private goals.",
  "Flags are leads for review. One issue can affect several later decisions. Sessions with no host decision have no rating here.",
  "", "| Session | Messages | Flagged replies | Flagged experiments | Experience |", "|---|---:|---|---|---|",
];
for (const r of reports) {
  const flagged = r.decisions.filter(d => d.assessment === "concern");
  const flaggedAt = isReply => flagged.filter(d => (r.timeline[d.event - 1].action === "say") === isReply)
    .map(d => "#" + d.event).join(", ") || "-";
  lines.push(`| [${r.name}](./${r.source}) | ${count(r.timeline, e => e.action === "say")} | ${flaggedAt(true)} | ${flaggedAt(false)} | ${r.decisions.length ? r.experience.assessment : "unobserved"} |`);
}
lines.push("", "## Evidence to check", "");
for (const r of withDecisions) {
  const concerns = r.decisions.filter(d => d.assessment !== "sound");
  if (!concerns.length && r.experience.assessment === "met") continue;
  lines.push(`### [${r.name}](./${r.source})`, "", `Experience at #${r.experience.event} (${r.experience.assessment}) · ${quote(r.experience.evidence)}`, "");
  for (const d of concerns) {
    const e = r.timeline[d.event - 1];
    lines.push(`**#${d.event} · ${e.action} · ${d.assessment}**`, "",
      `> ${quote(e.text ?? e.action)}`, "", `> ${e.reply.trim() ? quote(e.reply) : "(silence)"}`, "", quote(d.evidence), "");
  }
}
console.log(lines.join("\n"));
