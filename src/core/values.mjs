import { createHash } from "node:crypto";

/** A JSON-style object: not an array, and not an instance of a class. */
export function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Orders by code unit, so a sort never depends on the computer's locale. */
export function lexicalCompare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Cuts by code point, so an emoji or a rare character is never split. */
export function clippedText(value, maximum = 512) {
  return Array.from(value).slice(0, maximum).join("");
}

/** One SHA-256 over several parts, separated so that "ab", "c" and "a", "bc" differ. */
export function hashParts(...parts) {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(String(part)).update("\0");
  return hash.digest("hex");
}

/** A name or title as other catalogs may write it: no case, quotes or punctuation. */
export function normalizeForMatch(value) {
  return String(value)
    .normalize("NFKC")
    .toLocaleLowerCase("und")
    .replace(/["'‘’“”`]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
