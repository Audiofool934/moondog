// One small question to the conversation's own model, such as a name for a record: no tools, no retries and
// the lightest thinking the model has, because thinking adds nothing to a short answer.
import { clampThinkingLevel } from "@earendil-works/pi-ai";

import { clippedText } from "../../core/values.mjs";

/** The reasoning option that turns a model's thinking off, or down to its lightest level when it can't be off. */
export function lightestReasoning(model) {
  const lightest = clampThinkingLevel(model, "off");
  return lightest !== "off" ? { reasoning: lightest } : {};
}

export const excerpt = (text, limit) => clippedText(String(text ?? ""), limit);

export const replyText = (message) =>
  (message.content ?? []).filter((block) => block.type === "text").map((block) => block.text).join("");

/** The model's answer as text, or null when there is no model to ask or it gave no answer. */
export async function askOnce({ models, model, systemPrompt, lines, maxTokens, signal, options = {} }) {
  if (typeof models?.completeSimple !== "function" || !model) return null;
  const message = await models.completeSimple(model, {
    systemPrompt,
    messages: [{ role: "user", content: lines.filter(Boolean).join("\n"), timestamp: Date.now() }],
  }, { maxTokens, maxRetries: 0, signal, ...options, ...lightestReasoning(model) });
  if (!message || message.stopReason === "error" || message.stopReason === "aborted") return null;
  return replyText(message);
}
