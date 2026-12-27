import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createCatalogPlaylistReader } from "../../src/integrations/apple-music/catalog-playlist-reader.mjs";

const request = { id: "pl.u-amber123", storefront: "jp" };
const song = { id: "17001", title: "Lantern Map", artist: "Ferry Rooks" };
const valid = { ...request, tracks: [song, song], complete: true, total: 2 };

async function layout(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "moondog-reader-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "source");
  const apps = path.join(dir, "apps.noindex");
  const applications = [path.join(apps, "user apps"), path.join(apps, "all apps")];
  const own = path.join(apps, "Renamed Moondog.app", "Contents");
  const dev = path.join(root, "app/native/build/apps.noindex/Moondog Music.app/Contents");
  const installed = applications.map(location => path.join(location, "Moondog.app", "Contents"));
  return { root, applications, own, dev, installed, options: { root, applications, platform: "darwin", environment: {} } };
}

async function helper(contents, program = "") {
  const file = path.join(contents, "MacOS", "moondog-music");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, program, { mode: 0o755 });
  return file;
}

test("the packaged core uses its own marked helper and projects ordered catalog song occurrences", async (t) => {
  const fixture = await layout(t);
  const own = await helper(fixture.own);
  await helper(fixture.installed[0]);
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, ...args]);
    return { stdout: file === "/usr/bin/plutil" ? "true\n" : JSON.stringify({ ...valid, extra: "ignored",
      tracks: valid.tracks.map(row => ({ ...row, privateField: 5 })) }) };
  };
  const read = createCatalogPlaylistReader({ ...fixture.options, root: path.join(fixture.own, "Resources"), run });
  assert.deepEqual(await read(request), valid);
  assert.equal(calls[0][0], "/usr/bin/plutil");
  assert.equal(calls[0].at(-1), path.join(fixture.own, "Info.plist"));
  assert.deepEqual(calls.slice(1), [[own, "--catalog-playlist", "jp", request.id]]);
});

test("a source checkout uses its development bundle directly and verifies a marked installed app", async (t) => {
  const fixture = await layout(t);
  const dev = await helper(fixture.dev);
  const installed = await helper(fixture.installed[1]);
  let marked = fixture.dev;
  const used = [];
  const verified = [];
  const read = createCatalogPlaylistReader({ ...fixture.options, run: async (file, args) => {
    if (file === "/usr/bin/plutil") return { stdout: args.at(-1) === path.join(marked, "Info.plist") ? "true" : "false" };
    if (file === "/usr/bin/codesign") { verified.push(args.at(-1)); return { stdout: "" }; }
    used.push(file);
    return { stdout: JSON.stringify(valid) };
  } });
  assert.deepEqual(await read(request), valid);
  assert.deepEqual(verified, []);
  marked = fixture.installed[1];
  assert.deepEqual(await read(request), valid);
  assert.deepEqual(verified, [installed]);
  assert.deepEqual(used, [dev, installed]);
});

test("external discovery launches only a bundle and helper that match Moondog's Developer ID", async (t) => {
  const fixture = await layout(t);
  const [first, second] = await Promise.all(fixture.installed.map(contents => helper(contents)));
  let accepted;
  const checks = [];
  const used = [];
  const read = createCatalogPlaylistReader({ ...fixture.options, run: async (file, args) => {
    if (file === "/usr/bin/plutil") return { stdout: "true" };
    if (file === "/usr/bin/codesign") {
      checks.push(args);
      if (args.at(-1) !== accepted) throw new Error("signature does not match");
      return { stdout: "" };
    }
    used.push(file);
    return { stdout: JSON.stringify(valid) };
  } });
  assert.equal(await read(request), null);
  assert.deepEqual(used, []);
  accepted = second;
  assert.deepEqual(await read(request), valid);
  assert.deepEqual(used, [second]);
  const candidates = [[path.dirname(fixture.installed[0]), first], [path.dirname(fixture.installed[1]), second]];
  assert.deepEqual(checks.map(args => args.slice(-2)), [...candidates, ...candidates]);
  for (const args of checks) {
    assert.deepEqual(args.slice(0, 3), ["--verify", "--strict", "--test-requirement"]);
    assert.match(args[3], /anchor apple generic/);
    assert.match(args[3], /identifier "ai\.audiofool\.moondog"/);
    assert.match(args[3], /certificate leaf\[subject\.OU\] = "DAK5S3455A"/);
    assert.match(args[3], /certificate leaf\[field\.1\.2\.840\.113635\.100\.6\.1\.13\] exists/);
  }
});

test("unsupported platforms, disabled system music, and invalid playlist identities start no process", async (t) => {
  const fixture = await layout(t);
  await helper(fixture.dev);
  const run = () => assert.fail("called a binary");
  for (const platform of ["linux", "win32"]) {
    assert.equal(await createCatalogPlaylistReader({ ...fixture.options, platform, run })(request), null);
  }
  assert.equal(await createCatalogPlaylistReader({ ...fixture.options, environment: { MOONDOG_SYSTEM_MUSIC: "off" }, run })(request), null);
  const read = createCatalogPlaylistReader({ ...fixture.options, run });
  for (const input of [null, undefined, { ...request, id: "../pl.u-amber123" }, { ...request, storefront: "jp/" }]) assert.equal(await read(input), null);
  const cancelled = AbortSignal.abort();
  await assert.rejects(read(request, { signal: cancelled }), error => error === cancelled.reason);
});

test("a native result must match the exact playlist and coherent counts before it can replace local songs", async (t) => {
  const fixture = await layout(t);
  await helper(fixture.dev);
  let output;
  const read = createCatalogPlaylistReader({ ...fixture.options, run: async file =>
    ({ stdout: file === "/usr/bin/plutil" ? "true" : output }) });
  for (const partial of [{ ...valid, complete: false, total: null }, { ...valid, complete: false, total: 9 },
    { ...request, complete: true, total: 0, tracks: [] }]) {
    output = JSON.stringify(partial);
    assert.deepEqual(await read(request), partial);
  }
  for (const invalid of [{ ...valid, id: "pl.other123" }, { ...valid, storefront: "us" }, { ...valid, complete: 1 },
    { ...valid, total: null }, { ...valid, total: 4 }, { ...valid, total: 1 }, { ...valid, total: "2" },
    { ...valid, tracks: Array(2001).fill(song), total: 2001 }, { ...valid, tracks: [song, { ...song, id: "not-a-song" }] },
    { ...valid, tracks: [song, { ...song, artist: " " }] }, { ...valid, tracks: [song, { ...song, title: "\u001b[2J" }] }]) {
    output = JSON.stringify(invalid);
    assert.equal(await read(request), null);
  }
  output = "unreadable";
  assert.equal(await read(request), null);
});

test("only a typed plist marker launches the one-shot helper, with bounded output, time and cancellation", { skip: process.platform !== "darwin" }, async (t) => {
  const fixture = await layout(t);
  const callFile = path.join(fixture.own, "calls.jsonl");
  const pidFile = path.join(fixture.own, "child.pid");
  const program = [
    "#!" + process.execPath,
    "const fs = require('node:fs');",
    "const [mode, storefront, id] = process.argv.slice(2);",
    "fs.appendFileSync(" + JSON.stringify(callFile) + ", JSON.stringify([mode, storefront, id]) + '\\n');",
    "if (id.endsWith('hang')) {",
    "  fs.writeFileSync(" + JSON.stringify(pidFile) + ", String(process.pid));",
    "  process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);",
    "} else {",
    "  if (id.endsWith('large')) process.stdout.write(' '.repeat(5 * 1024 * 1024));",
    "  process.stdout.write(JSON.stringify({id, storefront, tracks: [], complete: true, total: 0}));",
    "}",
  ].join("\n");
  await helper(fixture.own, program);
  const plist = path.join(fixture.own, "Info.plist");
  const marker = val => writeFile(plist, '<plist version="1.0"><dict><key>MoondogPublicPlaylistReader</key>' + val + "</dict></plist>");
  const module = path.join(fixture.own, "Resources/src/integrations/apple-music/catalog-playlist-reader.mjs");
  await mkdir(path.dirname(module), { recursive: true });
  await copyFile(new URL("../../src/integrations/apple-music/catalog-playlist-reader.mjs", import.meta.url), module);
  const host = path.join(fixture.own, "Resources/src/core/host.mjs");
  await mkdir(path.dirname(host), { recursive: true });
  await copyFile(new URL("../../src/core/host.mjs", import.meta.url), host);
  const packaged = await import(pathToFileURL(module));
  const options = { applications: [], environment: {} };
  const read = packaged.createCatalogPlaylistReader(options);
  assert.equal(await read(request), null);
  for (const val of ["<false/>", "<string>true</string>"]) {
    await marker(val);
    assert.equal(await read(request), null);
  }
  await assert.rejects(access(callFile), { code: "ENOENT" });
  await marker("<true/>");
  await promisify(execFile)("/usr/bin/plutil", ["-convert", "binary1", "--", plist]);
  assert.deepEqual(await read(request), { ...request, tracks: [], complete: true, total: 0 });
  assert.deepEqual(JSON.parse(await readFile(callFile, "utf8")), ["--catalog-playlist", "jp", request.id]);
  assert.equal(await read({ ...request, id: "pl.u-too-large" }), null);
  const hanging = { ...request, id: "pl.u-will-hang" };
  const terminated = async () => {
    const pid = Number(await readFile(pidFile, "utf8"));
    for (let i = 0; i < 100; i++) {
      try { process.kill(pid, 0); } catch (error) { if (error.code === "ESRCH") return; throw error; }
      await delay(20);
    }
    process.kill(pid, "SIGKILL");
    assert.fail("the fixture helper stayed alive");
  };
  const controller = new AbortController();
  const pending = read(hanging, { signal: controller.signal });
  try {
    for (let i = 0; i < 200 && !await access(pidFile).then(() => true, () => false); i++) await delay(10);
    await access(pidFile);
  } finally {
    controller.abort();
  }
  await assert.rejects(pending, error => error === controller.signal.reason);
  await terminated();
  await rm(pidFile);
  assert.equal(await packaged.createCatalogPlaylistReader({ ...options, timeoutMs: 1000 })(hanging), null);
  await terminated();
});
