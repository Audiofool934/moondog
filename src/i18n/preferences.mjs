import { readFile } from "node:fs/promises";
import path from "node:path";

import { writePrivateJson } from "../core/state-directory.mjs";
import { resolveMoondogAuthFile } from "../runtime/pi/persistent-credential-store.mjs";
import { normalizeLocale, systemLocale } from "./index.mjs";

// Kept apart from runtime settings, whose strict shape older versions enforce.
export function resolveLanguagePreferenceFile(environment = process.env) {
  return path.join(path.dirname(resolveMoondogAuthFile(environment)), "language.json");
}

export async function readLanguagePreference(environment = process.env) {
  try {
    const document = JSON.parse(await readFile(resolveLanguagePreferenceFile(environment), "utf8"));
    return document?.version === 1 ? normalizeLocale(document.language) : null;
  } catch {
    // A missing or unreadable preference falls back to the system language.
    return null;
  }
}

export async function writeLanguagePreference(locale, environment = process.env) {
  const language = normalizeLocale(locale);
  if (!language) throw new Error(`Unsupported language: ${locale}`);
  await writePrivateJson(resolveLanguagePreferenceFile(environment), { version: 1, language });
  return language;
}

/** MOONDOG_LANGUAGE wins, then the saved choice, then the system language. */
export async function resolveListenerLocale(environment = process.env) {
  return normalizeLocale(environment.MOONDOG_LANGUAGE) ?? await readLanguagePreference(environment) ?? systemLocale(environment);
}

/**
 * The reply language every surface and conversation of one core shares. A change, from the
 * language picker or from the agent when the listener asks in words, is saved once and heard by
 * each surface that shows the language.
 */
export function createLanguageSelection({ save } = {}) {
  const listeners = new Set();
  return {
    async change(locale) {
      const value = normalizeLocale(locale);
      if (!value) throw new Error(`Unsupported language: ${locale}`);
      await save?.(value);
      for (const listener of listeners) {
        try { listener(value); } catch { /* A surface cannot undo a saved choice. */ }
      }
      return value;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
