import assert from "node:assert/strict";
import test from "node:test";

import { formatImportReceipt, sanitizeTerminalText } from "../../src/surfaces/cli/format-output.mjs";

test("terminal sanitizer removes escape and bidi control sequences", () => {
  const source = "safe\u001b[2J\u202ehidden\u202c\nnext";
  const sanitized = sanitizeTerminalText(source);

  assert.equal(sanitized, "safe[2Jhidden\nnext");
  assert.equal(sanitized.includes("\u001b"), false);
  assert.equal(sanitized.includes("\u202e"), false);
});

test("a richer history import separates duplicates, replacements, net plays and UTC coverage", () => {
  const result = formatImportReceipt({}, {
    inserted_events: 2, duplicate_events: 2, superseded_events: 1, effective_event_delta: 1,
    earliest_occurred_at: "2019-01-12T00:15:00+09:00", latest_occurred_at: "2026-06-25T23:30:00-07:00",
    imported_at: "2026-12-01T23:30:00-08:00",
  });
  assert.equal(result, [
    "Saved 2 new listening records. The profile has 1 more play. Skipped 2 duplicate records.",
    "Reconciled 1 overlapping record, keeping the more detailed listening evidence.",
    "Listening from 2019-01-11 to 2026-06-26 (UTC). Imported on 2026-12-02 (UTC).",
  ].join("\n\n"));
});

test("checking the same file again names the duplicates, original import and new check", () => {
  const result = formatImportReceipt({ earliestListeningAt: "2022-11-30T23:00:00Z", latestListeningAt: "2022-11-30T23:50:00Z" }, {
    already_imported: true, duplicate_events: 1, first_imported_at: "2025-01-02T00:10:00Z", imported_at: "2026-12-01T08:00:00Z",
  });
  assert.equal(result, [
    "Already up to date. There was nothing new in this one. Skipped 1 duplicate record.",
    "Listening on 2022-11-30 (UTC). First import recorded on 2025-01-02 (UTC). Checked on 2026-12-01 (UTC).",
  ].join("\n\n"));
});

test("collection snapshots and a receipt with no listening bounds do not acquire a listening date", () => {
  const preview = { capturedAt: "2018-01-01T00:00:00Z", earliestListeningAt: "2018-01-01T00:00:00Z", latestListeningAt: "2018-01-02T00:00:00Z" };
  const library = formatImportReceipt({ ...preview, kind: "library" }, { library_tracks: 1, imported_at: "2026-12-01T12:00:00Z" });
  assert.equal(library, "Saved 1 song from your library. A library shows what you keep, not when you played it, so no plays were added.\n\nImported on 2026-12-01 (UTC).");
  assert.doesNotMatch(formatImportReceipt({ ...preview, kind: "collection" }, { inserted_profile_evidence: 1 }), /2018|UTC/u);
  assert.doesNotMatch(formatImportReceipt(preview, { earliest_occurred_at: null, latest_occurred_at: null, inserted_events: 1 }), /2018|UTC/u);
});
