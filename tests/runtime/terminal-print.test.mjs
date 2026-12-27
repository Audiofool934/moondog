import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { ListeningMenu, PrintedMarkdown } from "../../src/surfaces/cli/brand-components.mjs";
import { createMoondogTheme } from "../../src/surfaces/cli/brand-theme.mjs";
import { FirstRunView } from "../../src/surfaces/cli/first-run-view.mjs";
import { formatLocalResult } from "../../src/surfaces/cli/format-output.mjs";

const paper = createMoondogTheme({ mode: "paper", environment: { COLORTERM: "truecolor" } });
const printed = (text, width = 60) => new PrintedMarkdown(text, 0, 0, paper.markdownTheme).render(width)
  .map((line) => stripVTControlCharacters(line).trimEnd());

test("a reply's table has a rule under its heads and no boxes, and lines up with Chinese names", () => {
  assert.deepEqual(printed("| Song | Length |\n|---|---|\n| 一生所爱 | 4:33 |\n| Blue in Green | 5:37 |"), [
    "Song            Length",
    "─────────────   ──────",
    "一生所爱        4:33",
    "Blue in Green   5:37",
  ]);
});

test("table rows that wrap stay apart, and a table too narrow to draw stays as written", () => {
  const table = "| Song | Why |\n|---|---|\n| One | a reason long enough to need two lines |\n| Two | short |";
  const lines = printed(table, 34);
  assert.ok(lines.every((line) => visibleWidth(line) <= 34 && !/[│┌├└]/u.test(line)));
  assert.equal(lines[lines.findIndex((line) => line.startsWith("Two")) - 1], "");
  assert.match(printed(table, 4).join(""), /\|/u);
});

test("headings, lists and quoted text show none of Markdown's own marks", () => {
  const lines = printed("### Why these\n\n- one\n\n1. first\n\n```\nMoondog 1.0\n```");
  assert.deepEqual(lines.filter(Boolean), ["Why these", "· one", "1. first", "────────────", "  Moondog 1.0", "────────────"]);
});

test("a caution is never yellow on white, and a terminal's own colors still print small text lighter", () => {
  const warning = (mode, environment) => createMoondogTheme({ mode, environment }).warning("careful");
  assert.equal(warning("paper", { TERM: "xterm" }), "\x1b[1mcareful\x1b[22m");
  assert.equal(warning("terminal", { TERM: "xterm-256color", COLORFGBG: "0;15" }), "\x1b[1mcareful\x1b[22m");
  assert.equal(warning("terminal", { TERM: "xterm-256color" }), "\x1b[1mcareful\x1b[22m");
  assert.equal(warning("charcoal", { TERM: "xterm" }), "\x1b[33mcareful\x1b[39m");
  assert.equal(warning("paper", { TERM: "xterm", NO_COLOR: "1" }), "careful");
  assert.equal(createMoondogTheme({ mode: "terminal", environment: { TERM: "xterm" } }).faint("keys"), "\x1b[2mkeys\x1b[22m");
});

test("small text reads at 4.5 to 1 on paper and charcoal", () => {
  const luminance = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, channel) => sum + value * [0.2126, 0.7152, 0.0722][channel], 0);
  for (const mode of ["paper", "charcoal"]) {
    const { palette } = createMoondogTheme({ mode, environment: { COLORTERM: "truecolor" } });
    for (const ink of ["muted", "faint"]) {
      const [low, high] = [luminance(palette[ink]), luminance(palette.background)].sort((a, b) => a - b);
      assert.ok((high + 0.05) / (low + 0.05) >= 4.5, `${ink} on ${mode}`);
    }
  }
});

test("a menu's long description ends in an ellipsis", () => {
  const menu = new ListeningMenu({
    title: "Pick", getTheme: () => paper, getRows: () => 24,
    items: [{ value: "a", label: "First", description: "A description that is much too long for the row it has to share" },
      { value: "b", label: "Second", description: "很长很长的说明，长到这一行怎么也放不下，所以要用省略号结束" }, { value: "c", label: "Third", description: "Short" }],
  });
  const lines = menu.render(60).map(stripVTControlCharacters);
  assert.ok(lines.every((line) => visibleWidth(line) === 60));
  assert.match(lines.find((line) => line.includes("First")), /… {2,4}│$/u);
  assert.match(lines.find((line) => line.includes("Second")), /… {2,4}│$/u);
  assert.match(lines.find((line) => line.includes("Third")), /Short /u);
});

test("the first run shows the record beside its questions only where there is room", () => {
  let showsRecord = true;
  let rows = 34;
  const view = new FirstRunView({ getTheme: () => paper, getRows: () => rows, showsRecord: () => showsRecord });
  view.setState({ services: [{ value: "spotify", label: "Spotify", description: "Whole songs" }] });
  const art = (width) => {
    const lines = view.render(width).map(stripVTControlCharacters);
    assert.equal(lines.length, rows);
    assert.ok(lines.every((line) => visibleWidth(line) === width));
    assert.match(lines.join("\n"), /◉ Spotify/u);
    return /[⠁-⣿]/u.test(lines.join(""));
  };
  for (const width of [112, 130, 200]) assert.equal(art(width), true, `${width} columns`);
  assert.equal(art(111), false);
  showsRecord = false;
  assert.equal(art(130), false);
  showsRecord = true;
  rows = 23;
  assert.equal(art(130), false);
});

test("the checkup doesn't say the same state twice", () => {
  const text = formatLocalResult("doctor", { checks: [
    { id: "model_runtime", ok: false, optional_for_local_commands: true, actual: "offline" },
    { id: "node", ok: true, actual: "22.24.0" },
    { id: "web_search", ok: false, optional_for_local_commands: true, actual: "codex_not_found" },
  ] });
  assert.match(text, /: not set up \(optional\)$/mu);
  assert.match(text, /: ok · 22\.24\.0$/mu);
  assert.match(text, /: not set up \(optional\) · codex not found$/mu);
});
