import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { rollBack, storageProblem } from "../../src/core/sqlite.mjs";

test("a full disk is what the listener hears about, and the transaction it ended does not get in the way", () => {
  const database = new DatabaseSync(":memory:");
  database.exec("CREATE TABLE plays (title TEXT); PRAGMA max_page_count = 3");
  database.exec("BEGIN IMMEDIATE");
  let full = null;
  try { database.prepare("INSERT INTO plays VALUES (?)").run("x".repeat(100_000)); } catch (error) { full = error; rollBack(database); }
  assert.match(storageProblem(full), /disk is full/u);
  database.exec("BEGIN IMMEDIATE");
  database.exec("INSERT INTO plays VALUES ('kept out')");
  rollBack(database);
  assert.equal(database.prepare("SELECT count(*) AS plays FROM plays").get().plays, 0);
  database.close();
});

test("an error that is not about files keeps its own words", () => {
  assert.match(storageProblem(Object.assign(new Error("denied"), { code: "EACCES", path: "/fictional/state" })), /\/fictional\/state/u);
  assert.equal(storageProblem(Object.assign(new Error("denied"), { code: "EACCES" })), null);
  assert.equal(storageProblem(new Error("Saved conversation not found.")), null);
});
