// What clients keep when their server is killed, freezes or restarts.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { askServer, stopServer } from "../../src/runtime/server/runtime-client.mjs";
import { desktop, posix, profile, terminal, until } from "../fixtures/server-rooms.mjs";

test("after the server is killed mid-reply both clients come back to the conversation, with the saved text once", posix, async (t) => {
  const found = await profile(t);
  const window = desktop(found);
  await window.saw(({ type }) => type === "ready");
  const one = terminal(found);
  await one.ready();
  await one.ask("Tell me about the first record");
  (await until(() => found.model.open[0])).say("The first half.");
  await until(() => window.text() === "The first half.");
  // The reply is saved up to four times a second.
  await new Promise((resolve) => { setTimeout(resolve, 600); });
  one.view.clear();
  process.kill((await found.status()).pid, "SIGKILL");
  await until(() => window.pages.length === 2 && one.view.starts === 2, "both open again");
  assert.equal(window.page().again, true);
  const ready = await window.saw(({ type }) => type === "ready");
  assert.equal(JSON.stringify(ready.transcript).split("The first half.").length, 2);
  await one.shows("The first half.");
  assert.equal((await found.status()).rooms, 2);
  assert.equal(found.model.open.length, 1, "nothing is asked again");
  assert.match(found.run("doctor").stdout, /Server: running, this process open for \d+ min\n[\s\S]*server: ended_without_closing/u);
  assert.ok(!(await readFile(found.paths.log, "utf8")).includes("The first half"), "the log holds no conversation");
  // It goes on in the same conversation.
  await one.ask("And the second half?");
  const next = await until(() => found.model.open[1]);
  next.say("The second half.");
  next.end();
  await window.saw(({ type, transcript }) => type === "session" && JSON.stringify(transcript).includes("The second half."));
  // An update stops the server the same way, and the reply it cut off says so.
  await one.ask("And the cover?");
  (await until(() => found.model.open.find(({ prompt }) => prompt.includes("And the cover?")))).say("A blue");
  await until(() => window.text().endsWith("A blue"));
  one.view.clear();
  assert.equal(await stopServer(found.paths, { now: true, restart: 200 }), "stopped");
  await until(() => window.pages.length === 3 && one.view.starts === 3, "both open again after the update");
  assert.match(JSON.stringify((await window.saw(({ type }) => type === "ready")).transcript), /A blue\\n\\nThis turn did not finish/u);
  await one.shows("This turn did not finish");
});

test("a terminal whose server froze goes on in the one that replaced it", posix, async (t) => {
  const found = await profile(t);
  const one = terminal(found);
  await one.ready();
  await one.ask("Name a label");
  const first = await until(() => found.model.open[0]);
  first.say("A fictional one.");
  first.end();
  await one.shows("A fictional one.");
  const { pid } = await found.status();
  process.kill(pid, "SIGSTOP");
  one.view.clear();
  const { exitCode } = await found.client({ silentMs: 500 }).command({ options: { command: "status", rest: [] }, environment: {} }, { start: true });
  assert.equal(exitCode, 0);
  await until(() => one.view.starts === 2, "the terminal opens again");
  await one.shows("A fictional one.");
  assert.notEqual((await found.status()).pid, pid);
  await one.ask("And another");
  const second = await until(() => found.model.open.find(({ prompt }) => prompt.includes("And another")));
  second.say("A second one.");
  second.end();
  await one.shows("A second one.");
});

test("a message sent to a window whose server is about to restart comes back, with its picture and place", posix, async (t) => {
  const found = await profile(t);
  const window = desktop(found);
  const { current: session } = await window.saw(({ type }) => type === "ready");
  window.page().send({ type: "prompt", session, text: "Tell me about the first record" });
  const reply = await until(() => found.model.open[0]);
  reply.say("It opens");
  await until(() => window.text() === "It opens");
  // Another conversation, whose reply has ended.
  window.page().send({ type: "new" });
  const { current: other } = await window.saw(({ type, current }) => type === "session" && current !== session);
  window.page().send({ type: "prompt", session: other, text: "Name a label" });
  const short = await until(() => found.model.open[1]);
  short.say("A fictional one.");
  short.end();
  const { entry } = await window.saw(({ type, state, session: at }) => type === "turn" && state === "end" && at === other);
  assert.ok(entry);
  await askServer(found.paths, "server.stop", { restart: 0 });
  await until(async () => (await found.status()).stopping);
  // An edit would take the message and its reply out before the new words are refused.
  window.page().send({ type: "edit", entry, text: "Name two labels" });
  await window.saw(({ code }) => code === "rewind_busy");
  window.page().send({ type: "open", id: session });
  await window.saw(({ type, current }, index, seen) => type === "session" && current === session && seen.findIndex(({ code }) => code === "rewind_busy") < index);
  const image = { data: "iVBORw0KGgo=", mimeType: "image/png", name: "cover.png" };
  window.page().send({ type: "prompt", session, text: "And this cover?", key: "with-picture", images: [image] });
  window.page().send({ type: "prompt", session, text: "@Saved\nWhich of these?", key: "with-place", libraryRef: "library:saved" });
  await window.saw(({ key }) => key === "with-place");
  assert.deepEqual(window.page().seen.filter(({ code }) => code === "message_busy"), [
    { type: "notice", code: "message_busy", text: "And this cover?", session, key: "with-picture" },
    { type: "notice", code: "message_busy", text: "@Saved\nWhich of these?", session, key: "with-place", libraryRef: "library:saved" },
  ]);
  // The page puts the words in the composer, whose draft is still saved.
  window.page().send({ type: "draft", session, text: "And this cover?", edit: 1 });
  // Its answer comes after the draft is saved.
  window.page().send({ type: "unqueue", session, id: "none" });
  await window.saw(({ type }, index, seen) => type === "queued" && seen.findIndex(({ key }) => key === "with-place") < index);
  reply.say(" quietly.");
  reply.end();
  await until(() => window.pages.length === 2, "the window opens again");
  const ready = await window.saw(({ type }) => type === "ready");
  assert.equal(ready.current, session);
  assert.equal(ready.pending.draft, "And this cover?");
  assert.match(JSON.stringify(ready.transcript), /It opens quietly\./u);
  assert.ok(!found.model.open.some(({ prompt }) => /cover|Which of these|two labels/u.test(prompt)), "none of them was asked");
  window.core.postMessage({ type: "quit" });
  found.run("serve", "--stop");
  assert.deepEqual((await found.entries()).map(({ user_text: text }) => text).sort(), ["Name a label", "Tell me about the first record"]);
});
