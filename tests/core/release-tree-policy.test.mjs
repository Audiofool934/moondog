import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  historyRevisions,
  scanForbiddenContent,
  validateReleasePath,
} from "../../scripts/release-tree-policy.mjs";

test("release-tree content policy allows bounded synthetic user paths", () => {
  assert.deepEqual(
    scanForbiddenContent(Buffer.from(["/Users", "synthetic", "private", "fixture.json"].join("/"))),
    [],
  );
});

test("release-tree content policy rejects a real local user path", () => {
  const content = Buffer.from(["/Users", "listener", "private", "history.zip"].join("/"));
  assert.deepEqual(scanForbiddenContent(content), ["macOS user path"]);
});

test("release-tree content policy rejects credential and private-network markers", () => {
  const privateKey = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
  const privateHost = ["192", "168", "50", "14"].join(".");
  assert.deepEqual(scanForbiddenContent(`${privateKey}\n${privateHost}`), [
    "private key",
    "private IPv4 address",
  ]);
});

test("release-tree content policy rejects provider token formats without echoing their values", () => {
  // Assemble fictional shapes at runtime so the test source contains no complete token.
  const cases = [
    [["github", "_pat_", "a".repeat(82)].join(""), "GitHub fine-grained access token"],
    [["AS", "IA", "A".repeat(16)].join(""), "AWS access key"],
    [["AK", "IA", "A".repeat(16)].join(""), "AWS access key"],
    [["AI", "za", "a".repeat(35)].join(""), "Google API key"],
    [["ya", "29.", "a".repeat(40)].join(""), "Google OAuth access token"],
  ];
  for (const [token, label] of cases) {
    const issues = scanForbiddenContent(Buffer.from(`prefix ${token} suffix`));
    assert.deepEqual(issues, [label]);
    assert.equal(issues.join(" ").includes(token), false);
  }
  assert.deepEqual(scanForbiddenContent("Configure API_KEY, auth.json or .env.example locally."), []);
});

test("release-tree path policy rejects private artifacts but permits the XML fixture", () => {
  assert.deepEqual(validateReleasePath("data/private/history.zip"), [
    "unexpected release-tree path",
    "private or generated file type",
  ]);
  assert.deepEqual(
    validateReleasePath("tests/fixtures/apple-music-library/minimal.xml"),
    [],
  );
  assert.deepEqual(validateReleasePath("CONTRIBUTING.md"), []);
  assert.deepEqual(validateReleasePath(".github/PULL_REQUEST_TEMPLATE.md"), []);
});

test("credential files remain forbidden inside otherwise permitted release folders", () => {
  for (const file of [
    "src/core/auth.json", "src/core/endpoints.json", "src/runtime/.npmrc",
    "app/.env", "app/.env.local", "site/.env.production", "app/signing.p8",
    "app/AUTH.JSON", "app/SIGNING.P8", "tests/.env.example.backup",
  ]) {
    assert.deepEqual(validateReleasePath(file), ["private or generated file type"], file);
  }
});

test("only the explicit environment example is allowed as a template", () => {
  for (const file of [".env.example", "app/.env.example", "site/.env.example"]) {
    assert.deepEqual(validateReleasePath(file), [], file);
  }
  assert.deepEqual(validateReleasePath("contracts/v1/auth.schema.json"), []);
  assert.deepEqual(validateReleasePath("src/core/endpoints.mjs"), []);
});

test("only a pull request's run leaves other branches out of the history check, and a release never does", () => {
  const every = ["HEAD", "--branches", "--tags", "--remotes"];
  for (const environment of [{}, { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" }, { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/v0.4.0" },
    { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_BASE_REF: "main" }]) assert.deepEqual(historyRevisions(environment), every);
  assert.deepEqual(historyRevisions({ GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "main" }), ["HEAD", "refs/remotes/origin/main"]);
  assert.throws(() => historyRevisions({ GITHUB_EVENT_NAME: "pull_request" }), /base branch/u);
  // The release and the push to main run the same check, and read the complete history.
  const release = source(".github/workflows/release.yml");
  assert.match(release, /tags:\n\s+- 'v\*'/u);
  assert.match(release, /fetch-depth: 0[\s\S]*?run: npm run verify:clean-source/u);
  assert.doesNotMatch(release, /GITHUB_EVENT_NAME|pull_request|RELEASE_SKIP_HISTORY/u);
  assert.match(source(".github/workflows/ci.yml"), /push:\n\s+branches:\n\s+- main/u);
});

// Project rules that a check can hold, kept here in place of prose in AGENTS.md.
const root = fileURLToPath(new URL("../../", import.meta.url));
const source = relativePath => readFileSync(path.join(root, relativePath), "utf8");
function sourceFiles(folder, found = []) {
  for (const entry of readdirSync(path.join(root, folder), { withFileTypes: true })) {
    if (["node_modules", "dist", "build", "release", "generated"].includes(entry.name)) continue;
    const relativePath = `${folder}/${entry.name}`;
    if (entry.isDirectory()) sourceFiles(relativePath, found);
    else if (/\.(?:mjs|cjs|js)$/u.test(entry.name)) found.push(relativePath);
  }
  return found;
}

test("the desktop window has no accent color: every color written in its style sheets is a near-grey", () => {
  const sheets = readdirSync(path.join(root, "app/renderer")).filter(name => name.endsWith(".css"));
  assert.ok(sheets.length > 0);
  for (const sheet of sheets) {
    const css = source(`app/renderer/${sheet}`).replace(/\/\*[\s\S]*?\*\//gu, "");
    assert.doesNotMatch(css, /\b(?:hsla?|hwb|oklch|oklab|lch|lab)\(/u, `${sheet} writes a color outside hex and rgb()`);
    const colors = [];
    for (const [, hex] of css.matchAll(/#([0-9a-f]{3,8})\b/giu)) {
      const digits = hex.length <= 4 ? [...hex.slice(0, 3)].map(digit => digit + digit) : hex.slice(0, 6).match(/../gu);
      colors.push([`#${hex}`, digits.map(pair => Number.parseInt(pair, 16))]);
    }
    for (const [text, channels] of css.matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/gu).map(match => [match[0], match.slice(1, 4).map(Number)])) {
      colors.push([text, channels]);
    }
    for (const [text, channels] of colors) {
      assert.ok(Math.max(...channels) - Math.min(...channels) <= 16, `${sheet} has a chromatic color: ${text}`);
    }
  }
});

test("the project page plays the desktop app's own window and room rather than a copy", () => {
  assert.match(source("site/window/window.mjs"), /import "\.\.\/\.\.\/app\/renderer\/renderer\.mjs";/u);
  assert.match(source("site/window/host.mjs"), /import \{[^}]*\bopenSceneRoom\b[^}]*\} from "\.\/agent\.mjs";/u);
  assert.match(source("site/window/agent.mjs"), /import \{ runWindowRoom \} from "\.\.\/\.\.\/app\/window-room\.mjs";/u);
  const appModules = new Set(readdirSync(path.join(root, "app/renderer")).filter(name => name.endsWith(".mjs")));
  const copies = sourceFiles("site").filter(file => !file.startsWith("site/shims/") && appModules.has(path.basename(file)));
  assert.deepEqual(copies, [], "site/ holds a module named like one of the app's renderer modules");
});

test("no separate browser product returns: the Studio and the showcase stay removed", () => {
  for (const folder of ["studio", "showcase", "src/surfaces/web", "src/surfaces/studio"]) {
    assert.equal(existsSync(path.join(root, folder)), false, `${folder}/ is back`);
  }
});

test("Pi packages share one exact version, and only the Pi runtime and the terminal import them", () => {
  const { dependencies } = JSON.parse(source("package.json"));
  const pi = Object.entries(dependencies).filter(([name]) => name.startsWith("@earendil-works/"));
  assert.ok(pi.length > 0);
  assert.equal(new Set(pi.map(([, version]) => version)).size, 1);
  assert.match(pi[0][1], /^\d+\.\d+\.\d+$/u);
  assert.equal(pi.some(([name]) => name.endsWith("/pi-coding-agent")), false);
  const outside = [...sourceFiles("src"), ...sourceFiles("app"), ...sourceFiles("scripts")]
    .filter(file => !file.startsWith("src/runtime/pi/") && !file.startsWith("src/surfaces/cli/"))
    .filter(file => /from "@earendil-works\//u.test(source(file)));
  assert.deepEqual(outside, []);
});

test("words a listener reads hold no em dash", () => {
  for (const file of [...sourceFiles("src/i18n"), "app/strings.mjs", ...sourceFiles("src/surfaces/html")]) {
    assert.equal(source(file).includes("\u2014"), false, `${file} holds an em dash`);
  }
});

test("the README names the version in package.json", () => {
  assert.ok(source("README.md").includes(JSON.parse(source("package.json")).version));
});
