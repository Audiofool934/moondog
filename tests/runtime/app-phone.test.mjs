import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

import { desktopConfig, desktopTarget } from "../../app/pack-config.mjs";
import { createPhone } from "../../app/phone.mjs";
import { openPhoneHost, pairingKey, renewPairingKey } from "../../mobile/host/phone-host.mjs";
import { posix, profile, until } from "../fixtures/server-rooms.mjs";

async function phoneWith(t, open, options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "moondog-phone-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "iphone.json");
  const make = () => createPhone({ file, open, retryMs: 5, ...options });
  return { file, make, phone: make() };
}
function fakeHosts() {
  const hosts = [];
  const open = async ({ onConnected }) => {
    const ended = Promise.withResolvers();
    const host = { link: "moondog://pair?host=100.64.0.1&key=x", code: ["10", "01"], ended: ended.promise, end: ended.resolve, onConnected, closed: 0,
      async close() { host.closed += 1; } };
    hosts.push(host);
    return host;
  };
  return { hosts, open };
}

test("the iPhone's way in is closed until the listener opens it, and the choice is kept", async (t) => {
  const { hosts, open } = fakeHosts();
  const { phone, make } = await phoneWith(t, open);
  phone.start();
  assert.equal(phone.state().phase, "off");
  assert.equal(hosts.length, 0);
  assert.equal(phone.set(true).phase, "starting");
  await until(() => phone.state().phase === "ready");
  assert.deepEqual(phone.state().code, ["10", "01"]);
  assert.equal(phone.state().paired, false);
  hosts[0].onConnected(true);
  assert.deepEqual([phone.state().connected, phone.state().paired], [true, true]);
  // An update lets go of it, and the next start opens it again.
  await phone.stop();
  assert.equal(hosts[0].closed, 1);
  const next = make();
  next.start();
  await until(() => next.state().phase === "ready");
  assert.deepEqual([next.state().connected, next.state().paired], [false, true]);
  const off = next.set(false);
  assert.deepEqual([off.phase, off.link, off.code], ["off", null, null]);
  await until(() => hosts[1].closed === 1);
  assert.equal(make().state().on, false);
});

test("turned off and on again at once, one host stays and its code shows", async (t) => {
  const { hosts, open } = fakeHosts();
  const { phone } = await phoneWith(t, open);
  phone.start();
  phone.set(true);
  await until(() => phone.state().phase === "ready");
  phone.set(false);
  phone.set(true);
  await until(() => phone.state().phase === "ready");
  await phone.stop();
  assert.equal(hosts.reduce((count, host) => count + host.closed, 0), hosts.length);
});

test("what keeps the phone away is said, and tried again by itself", async (t) => {
  const { hosts, open } = fakeHosts();
  const said = [];
  let refusals = 2;
  const { phone } = await phoneWith(t, async (options) => {
    if (refusals-- > 0) throw Object.assign(new Error("No Tailscale"), { code: "tailscale_unavailable" });
    return open(options);
  }, { onChange: ({ phase, problem }) => said.push(problem ?? phase) });
  phone.start();
  phone.set(true);
  await until(() => phone.state().phase === "ready");
  assert.deepEqual(said, ["starting", "tailscale", "tailscale", "ready"]);
  // The room ending is the same: the old port is let go of first.
  hosts[0].end(Object.assign(new Error("Gone"), { code: "server_unavailable" }));
  await until(() => hosts.length === 2 && phone.state().phase === "ready");
  assert.equal(hosts[0].closed, 1);
  await phone.stop();
});

test("a new code lets go of the phone that had the old one, and a key that can't be replaced changes nothing", async (t) => {
  const { hosts, open } = fakeHosts();
  let fails = true;
  const { phone } = await phoneWith(t, open, { renewKey: async () => { if (fails) throw new Error("Disk full"); } });
  phone.start();
  phone.set(true);
  await until(() => phone.state().phase === "ready");
  hosts[0].onConnected(true);
  await assert.rejects(phone.renew(), /Disk full/u);
  assert.deepEqual([phone.state().connected, hosts[0].closed], [true, 0]);
  fails = false;
  const next = await phone.renew();
  assert.deepEqual([next.phase, next.connected, next.paired, hosts.length, hosts[0].closed], ["ready", false, false, 2, 1]);
  await phone.stop();
});

test("the app's host pairs a phone with the shared server, by its key alone", posix, async (t) => {
  const { environment } = await profile(t);
  Object.assign(environment, { MOONDOG_PHONE_HOST: "127.0.0.1" });
  const { version } = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  const seen = [];
  const options = { version, environment, listenPort: 0, drawCode: async (link) => [link], onConnected: (connected) => seen.push(connected) };
  const host = await openPhoneHost(options);
  const key = await pairingKey(environment);
  assert.equal(host.link, `moondog://pair?host=127.0.0.1&key=${key}`);
  assert.deepEqual(host.code, [host.link]);
  const connect = (token) => new WebSocket(`ws://127.0.0.1:${host.address.port}/room`, { headers: { authorization: `Bearer ${token}` } });
  const stranger = connect("k".repeat(32));
  const refused = await new Promise((resolve) => stranger.once("error", resolve));
  assert.match(refused.message, /401/u);
  const phone = connect(key);
  const ready = await new Promise((resolve, reject) => {
    phone.once("error", reject);
    phone.on("message", (raw) => { const message = JSON.parse(String(raw)); if (message.type === "ready") resolve(message); });
  });
  assert.ok(Array.isArray(ready.sessions));
  assert.deepEqual(seen, [true]);
  // A second host on the same address, such as the one in Terminal, is told apart from any other failure.
  await assert.rejects(openPhoneHost({ ...options, listenPort: host.address.port }), { code: "phone_port_in_use" });
  // After a new key, closing ends the phone's connection and the old key is refused.
  await renewPairingKey(environment);
  const dropped = new Promise((resolve) => { phone.once("close", resolve); });
  await host.close();
  await dropped;
  const again = await openPhoneHost(options);
  t.after(() => again.close());
  assert.notEqual(again.link, host.link);
  const old = new WebSocket(`ws://127.0.0.1:${again.address.port}/room`, { headers: { authorization: `Bearer ${key}` } });
  assert.match((await new Promise((resolve) => { old.once("error", resolve); })).message, /401/u);
  const paired = new WebSocket(`ws://127.0.0.1:${again.address.port}/room`, { headers: { authorization: `Bearer ${await pairingKey(environment)}` } });
  await until(() => seen.length === 2);
  paired.close();
  await until(() => seen.at(-1) === false);
});

test("the Mac app carries every file the iPhone's host loads, and the other apps none", async () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const resources = (platform, arch) => desktopConfig({ root, version: "0.4.0", buildNumber: "1", output: "/fixture/out", target: desktopTarget(platform, arch) })
    .extraResources.find(({ to }) => to === "mobile/host");
  assert.equal(resources("linux", "x64"), undefined);
  const { from, filter } = resources("darwin", "arm64");
  const waiting = ["phone-host.mjs"];
  const loaded = new Set();
  for (const file of waiting) {
    if (loaded.has(file)) continue;
    loaded.add(file);
    const source = await readFile(path.join(from, file), "utf8");
    for (const [, name] of source.matchAll(/from\s+'\.\/([^']+)'/gu)) waiting.push(name);
    for (const [, name] of source.matchAll(/from\s+'(\.\.\/[^']+)'/gu)) await access(path.join(from, name));
  }
  assert.deepEqual([...loaded].sort(), [...filter].sort());
});
