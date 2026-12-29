// What the clients of one server share.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import test from "node:test";

import { openLocalMemoryStore } from "../../src/memory/local-memory-store.mjs";
import { saveEndpoint } from "../../src/runtime/pi/custom-endpoints.mjs";
import { desktop, launcher, posix, profile, terminal, until } from "../fixtures/server-rooms.mjs";

// A command run as its own process would have the Mac app start its server, when one is installed. That leaves
// a job behind in launchd, so the command takes itself to be on Linux, as the fixture's servers do.
const withoutMacApp = 'data:text/javascript,Object.defineProperty(process,"platform",{value:"linux"})';

test("eight clients that start together share one server", posix, async (t) => {
  const found = await profile(t);
  await Promise.all(Array.from({ length: 8 }, () => found.client().command({ options: { command: "status", rest: [] }, environment: {} }, { start: true })));
  const rooms = await Promise.all(Array.from({ length: 5 }, () => found.client().openRoom({ kind: "terminal", environment: {}, cwd: "/", columns: 80, rows: 24 }, { onMessage() {} })));
  assert.equal((await found.status()).rooms, 5);
  for (const room of rooms) room.close();
  await until(async () => (await found.status()).rooms === 0, "rooms without a reply end with their client");
});

test("a terminal and the desktop show one reply as it grows, and either can stop it", posix, async (t) => {
  const found = await profile(t);
  const window = desktop(found);
  await window.saw(({ type }) => type === "ready");
  const one = terminal(found);
  await one.ready();
  await one.ask("Something quiet");
  const reply = await until(() => found.model.open[0]);
  reply.say("Half of ");
  await until(() => window.text() === "Half of ");
  reply.say("it");
  await until(() => window.text() === "Half of it");
  await one.shows("Half of it");
  window.page().send({ type: "cancel" });
  await one.shows("Cancelled.");

  await one.ask("Something loud");
  (await until(() => found.model.open[1])).say("Louder");
  await until(() => window.text() === "Louder");
  one.view.type("\x03");
  await window.saw(({ type, live, transcript }) => type === "session" && !live && JSON.stringify(transcript).includes("Louder"));
  one.view.type("\x03");
  assert.deepEqual(await one.ended, { request: undefined, exitCode: 0 });
  assert.equal(one.view.stops, 1);
  window.core.postMessage({ type: "quit" });
  assert.deepEqual((await once(window.core, "exit"))[0], 0);
});

test("the iPhone and the desktop share one server, and each keeps its own music service", posix, async (t) => {
  const found = await profile(t);
  const window = desktop(found);
  await window.saw(({ type }) => type === "ready");
  const phone = desktop(found, { kind: "phone" });
  const ready = await phone.saw(({ type }) => type === "ready");
  assert.equal((await found.status()).rooms, 2);
  const service = (page) => page.page().seen.findLast(({ playbackService }) => playbackService)?.playbackService;
  assert.equal(ready.playbackService, "apple_music");
  assert.equal(service(window), "spotify");
  // A choice made on the computer is the computer's.
  for (const chosen of ["apple_music", "spotify"]) {
    window.page().send({ type: "music-service", service: chosen });
    await until(() => service(window) === chosen);
  }
  assert.equal(service(phone), "apple_music");
  // A request from the phone is answered as one from the phone, and the desktop's isn't.
  phone.page().send({ type: "prompt", text: "Something quiet" });
  const first = await until(() => found.model.open[0]);
  first.say("On your phone.");
  await until(() => phone.text() === "On your phone.");
  assert.match(first.body, /Moondog iPhone app/u);
  // The desktop opens the same conversation and sees the reply grow.
  const { id } = await until(() => window.page().seen.findLast(({ type }) => type === "sessions")?.sessions?.[0]);
  window.page().send({ type: "open", id });
  await window.saw(({ type, current }) => type === "session" && current === id);
  first.say(" Now.");
  await until(() => window.text().endsWith("On your phone. Now."));
  first.end();
  window.page().send({ type: "new" });
  window.page().send({ type: "prompt", text: "Something loud" });
  const second = await until(() => found.model.open[1]);
  assert.doesNotMatch(second.body, /Moondog iPhone app/u);
  second.end();
  // The desktop quits, and the phone goes on.
  window.core.postMessage({ type: "quit" });
  await once(window.core, "exit");
  phone.page().send({ type: "prompt", text: "And another" });
  (await until(() => found.model.open[2])).end();
});

test("a reply outlives the window and the terminal that asked for it", posix, async (t) => {
  const found = await profile(t);
  const one = terminal(found);
  await one.ready();
  await one.ask("A long answer");
  const reply = await until(() => found.model.open[0]);
  reply.say("The start");
  await one.shows("The start");
  one.signals.emit("SIGHUP");
  assert.equal((await one.ended).exitCode, 129);
  const quitter = terminal(found);
  await quitter.ready();
  await quitter.ask("A third one");
  const third = await until(() => found.model.open[1]);
  third.say("The third.");
  await quitter.ask("/quit");
  await quitter.shows("The reply goes on.");
  assert.equal((await quitter.ended).exitCode, 0);
  const window = desktop(found);
  await window.saw(({ type }) => type === "ready");
  window.page().send({ type: "prompt", text: "Another long answer" });
  const other = await until(() => found.model.open[2]);
  other.say("And this");
  await until(() => window.text() === "And this");
  window.core.postMessage({ type: "quit" });
  await once(window.core, "exit");
  assert.equal((await found.status()).running, 3);
  reply.say(" and the end");
  reply.end();
  other.end();
  third.end();
  await until(async () => (await found.status()).rooms === 0);
  found.run("serve", "--stop");
  assert.deepEqual((await found.entries()).map(({ outcome, assistant_text: text }) => [outcome, text]).sort(), [["completed", "And this"], ["completed", "The start and the end"], ["completed", "The third."]]);
});

test("each terminal keeps its own colours, model and keys", posix, async (t) => {
  const found = await profile(t);
  const plain = terminal(found);
  await plain.ready();
  const { endpoint } = await saveEndpoint({ name: "Other", baseUrl: found.model.url, key: "fictional-other", models: "fictional-2" }, found.environment);
  const colourful = terminal(found, { environment: { TERM: "xterm-256color", COLORTERM: "truecolor", MOONDOG_PROVIDER: endpoint.id, MOONDOG_MODEL: "fictional-2" } });
  let raw = "";
  const { write } = colourful.view.stdout;
  colourful.view.stdout.write = (data) => { raw += data; return write(data); };
  let plainRaw = "";
  const plainWrite = plain.view.stdout.write;
  plain.view.stdout.write = (data) => { plainRaw += data; return plainWrite(data); };
  await colourful.ready();
  await colourful.shows("fictional-2");
  await plain.ask("From the plain one");
  (await until(() => found.model.open[0])).end();
  await colourful.ask("From the other");
  const second = await until(() => found.model.open[1]);
  assert.deepEqual(found.model.open.map(({ authorization }) => authorization), ["Bearer fictional", "Bearer fictional-other"]);
  second.end();
  assert.match(raw, /\x1b\[38;2;/u);
  assert.doesNotMatch(plainRaw, /\x1b\[(?:38|48);/u);
});

test("a command is answered by the running server, and by its own process when there is none", posix, async (t) => {
  const found = await profile(t);
  assert.match(found.run("remember", "no live albums").stdout, /^Remembered/u);
  assert.equal(await found.status(), null, "a command that needs no reply starts no server");
  const one = terminal(found);
  await one.ready();
  assert.match(found.run("memory").stdout, /no live albums/u);
  assert.equal(JSON.parse(found.run("status", "--json").stdout) !== null, true);
  const forgotten = found.run("forget", "one", "two");
  assert.deepEqual([forgotten.status, /Usage: moondog forget/u.test(forgotten.stderr)], [1, true]);
  assert.match(found.run("serve", "--stop", "--now").stdout, /^The Moondog server has stopped/u);
  assert.equal(await found.status(), null);
  assert.match(found.run("serve", "--stop", "--now").stdout, /^No Moondog server is running here/u);
});

test("an open Moondog of another version and the server refuse each other, and a second server says why it ended", posix, async (t) => {
  const found = await profile(t);
  const databasePath = path.join(found.paths.state, "memory.sqlite");
  const older = await openLocalMemoryStore({ databasePath });
  const status = { options: { command: "status", rest: [] }, environment: {} };
  const since = Date.now();
  await assert.rejects(found.client().command(status, { start: true }), { code: "memory_in_use" });
  assert.ok(Date.now() - since < 9_000, "a Moondog without a server is not waited for");
  // A question is then answered without a server.
  const asking = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", withoutMacApp, launcher, "ask", "Which records?"], { env: found.environment, stdio: ["ignore", "pipe", "inherit"] });
  let answer = "";
  asking.stdout.on("data", (chunk) => { answer += chunk; });
  const asked = await until(() => found.model.open.at(-1), "the question arrives");
  asked.say("Quiet ones.");
  asked.end();
  assert.deepEqual(await once(asking, "exit"), [0, null]);
  assert.match(answer, /Quiet ones\./u);
  older.close();
  await found.client().command(status, { start: true });
  const second = spawn(process.execPath, [launcher, "serve"], { env: found.environment, stdio: ["ignore", "ignore", "pipe"] });
  let words = "";
  second.stderr.on("data", (chunk) => { words += chunk; });
  assert.deepEqual(await once(second, "exit"), [76, null], "another server has the memory");
  assert.match(words, /Another Moondog is using this state directory/u);
});
