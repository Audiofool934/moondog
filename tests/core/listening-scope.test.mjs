import assert from "node:assert/strict";
import test from "node:test";
import { isSessionOnlyQuote, listenerWordsForMemory, sessionOnlyWords } from "../../src/core/listening-scope.mjs";

test("a shortened quote keeps the scope of its listening direction", () => {
  for (const [message, quote] of [
    ["Quiet music for work today, no vocals this time.", "no vocals"],
    ["Skip Mara Vale for this session.", "Mara Vale"],
    ["For this session, skip Mara Vale.", "skip Mara Vale"],
    ["No vocals, just for now.", "No vocals"],
    ["Skip this, not tonight.", "Skip this"],
    ["For now keep it quiet.", "keep it quiet"],
    ["Please don't play Mara Vale this time.", "don't play Mara Vale"],
    ["I don't want vocals tonight.", "want vocals"],
    ["今天想听安静的，这次别放人声。", "别放人声"],
    ["這次先跳過紙月。", "紙月"],
    ["Por ahora, sin voces.", "sin voces"],
    ["今回だけ、ボーカルなしで。", "ボーカル"],
  ]) {
    assert.equal(isSessionOnlyQuote(message, quote), true, message);
    assert.equal(listenerWordsForMemory(message), "", message);
  }
});

test("a separate lasting part of the same turn remains available", () => {
  const message = "Skip Mara Vale for this session, but I always like Blue Vellum. I collect records.";
  assert.equal(isSessionOnlyQuote(message, "Skip Mara Vale"), true);
  assert.equal(isSessionOnlyQuote(message, "I always like Blue Vellum"), false);
  assert.equal(isSessionOnlyQuote(message, message), true);
  assert.equal(listenerWordsForMemory(message), "I always like Blue Vellum. I collect records.");
  assert.equal(listenerWordsForMemory("今晚不要放人声，但我一直喜欢纸月。"), "我一直喜欢纸月。");
  assert.equal(listenerWordsForMemory("Put on Mara Vale tonight, I love Blue Vellum."), "I love Blue Vellum.");
  assert.equal(listenerWordsForMemory("I collect records and I want quiet music today."), "I collect records");
  assert.equal(listenerWordsForMemory("Skip Mara this time and always play Paper Tide."), "always play Paper Tide.");
  assert.equal(listenerWordsForMemory("I generally like Mara Vale and no vocals today."), "I generally like Mara Vale");
  const repeated = "I always love Mara Vale. Skip Mara Vale for this session.";
  assert.equal(listenerWordsForMemory(repeated, ["Mara Vale"]), "I always love Mara Vale.");
  assert.equal(isSessionOnlyQuote(repeated, "I always love Mara Vale"), false);
  assert.equal(isSessionOnlyQuote(repeated, "Skip Mara Vale"), true);
});

test("the host may mark a situational quote in the listener's language", () => {
  const message = "I collect records. Estoy en el tren, sin voces.";
  assert.equal(listenerWordsForMemory(message, ["Estoy en el tren", "sin voces"]), "I collect records.");
  assert.equal(listenerWordsForMemory(message, [message, "Estoy en el tren", "sin voces"]), "I collect records.");
  assert.equal(listenerWordsForMemory(message, ["", "words the listener did not say"]), message);
});

test("dated facts, recurring habits and song titles remain available", () => {
  for (const message of [
    "I heard Mara Vale today.",
    "Today I bought a guitar.",
    "I usually listen to Blue Vellum while I work.",
    "I love “This Time” by Mara Vale.",
    "I love Today by Mara Vale.",
    "I like the record called This Time.",
    "I love Tonight.",
    "I love the album I heard today.",
    "我喜欢今天发行的专辑。",
    "我喜欢《今天》。",
    "今天我买了把吉他。",
    "今天，记住我一直喜欢纸月。",
  ]) {
    assert.equal(isSessionOnlyQuote(message, message), false, message);
    assert.equal(listenerWordsForMemory(message), message, message);
  }
});

test("a taste stated now or a choice for good is not a session direction", () => {
  for (const message of [
    "I like Radiohead now",
    "I do not like Drake now",
    "I love Radiohead today",
    "我现在喜欢周杰伦",
    "I like Bon Iver now, remember that",
    "I do not want to hear Taylor Swift right now or ever again",
    "Never play Mara Vale tonight or any other night.",
    "以后不要放纸月了，今晚也不要。",
  ]) {
    assert.equal(isSessionOnlyQuote(message, message), false, message);
    assert.equal(listenerWordsForMemory(message), message, message);
  }
  for (const [message, words] of [
    ["no vocals for now", ["for now"]],
    ["skip Drake tonight", ["tonight"]],
    ["play something quiet this time", ["this time"]],
    ["Play something quiet today", ["today"]],
    ["I love this song right now", ["right now"]],
  ]) assert.deepEqual(sessionOnlyWords(message, message), words, message);
});
