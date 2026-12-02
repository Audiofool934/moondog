import assert from "node:assert/strict";
import test from "node:test";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { createPlayerNow } from "../../src/core/listening-now.mjs";

test("the in-memory room keeps quoted directions across turns and follows the local player", () => {
  const player = createPlayerNow();
  let now = Date.parse("2026-01-12T09:00:00Z");
  const app = new MoondogApplication({ now: () => now, musicPreviewPlayer: { nowPlaying: () => player.read() } });
  try {
    const typed = "I always prefer concise replies. Keep it quiet for my meeting.";
    const entry = app.beginConversationEntry(typed + " Image description: orchestral.", null, typed);
    assert.equal(app.currentListeningMoment().request, typed);
    assert.throws(() => app.changeListeningMoment({ source_text: "orchestral", likes: ["orchestral"] }), /quote/iu);
    assert.throws(() => app.changeListeningMoment({ source_text: "quiet", situation: "office" }), /quote/iu);
    assert.throws(() => app.changeListeningMoment({ source_text: "quiet", queue_action: { count: 2 } }), /direction/iu);
    app.changeListeningMoment({ source_text: typed, situation: "for my meeting", likes: ["quiet"] });
    assert.equal(app.isListeningMomentQuote("I always prefer concise replies."), false);
    assert.equal(app.isListeningMomentQuote("quiet"), true);
    app.finishConversationEntry({ status: "completed", text: "All set." });

    now += 60_000;
    app.beginConversationEntry("Another.");
    assert.equal(app.currentListeningMoment().situation, "for my meeting");
    player.queued([{ title: "River", artist_credit: "Mara Vale" }, { title: "Haze" }, { title: "Cloud" }]);
    player.observe({ type: "removed", position: 2 });
    assert.deepEqual(app.currentListeningMoment().local_player, { selected: { title: "River", artist: "Mara Vale" }, next: [{ title: "Cloud" }] });
    app.changeListeningMoment({ source_text: "Another", situation: null, likes: [] });
    app.finishConversationEntry({ status: "aborted" });
    app.beginConversationEntry("More.");
    assert.deepEqual(app.currentListeningMoment().likes, ["quiet"]);
    app.finishConversationEntry({ status: "completed", text: "Okay." });
    const source = app.ensureMemorySession().session_id;
    app.branchConversation(entry);
    app.beginConversationEntry("Again.");
    assert.equal(app.currentListeningMoment().situation, null);
    app.finishConversationEntry({ status: "completed", text: "Okay." });
    app.resumeSession(source);
    now += 3 * 60 * 60_000;
    app.beginConversationEntry("New music.");
    assert.deepEqual(app.currentListeningMoment().likes, []);
    app.finishConversationEntry({ status: "completed", text: "Okay." });
  } finally { app.close(); }
});

test("a direct answer carries a wholly temporary first request, and an explicit clear wins", () => {
  const app = new MoondogApplication();
  try {
    const first = "Quiet music for work today, no vocals this time.";
    app.beginConversationEntry(first);
    app.finishConversationEntry({ status: "completed", text: "Okay." });
    app.beginConversationEntry("Another.");
    assert.equal(app.currentListeningMoment().situation, first);
    app.finishConversationEntry({ status: "completed", text: "Okay." });
    app.beginConversationEntry("No limits this time.");
    app.changeListeningMoment({ source_text: "No limits this time.", situation: null });
    app.finishConversationEntry({ status: "completed", text: "Okay." });
    app.beginConversationEntry("Another.");
    assert.equal(app.currentListeningMoment().situation, null);
    app.finishConversationEntry({ status: "completed" });
  } finally { app.close(); }
});

test("an unfinished local turn keeps only its confirmed playback and stays in its conversation", () => {
  const app = new MoondogApplication();
  const queued = { service: "netease", action: "queued", count: 2 };
  try {
    const original = app.ensureMemorySession().session_id;
    app.beginConversationEntry("For work today.");
    app.changeListeningMoment({ source_text: "For work today.", situation: "work" });
    app.finishConversationEntry({ status: "completed" });
    const interrupted = app.beginConversationEntry("Keep it instrumental this time.");
    app.changeListeningMoment({ source_text: "instrumental", likes: ["instrumental"] });
    app.recordListeningAction(queued);
    app.finishConversationEntry({ status: "interrupted" });

    app.beginConversationEntry("Another.");
    const moment = app.currentListeningMoment();
    assert.deepEqual([moment.situation, moment.likes, moment.last_playback_action], ["work", [], queued]);
    app.recordListeningAction(null);
    app.finishConversationEntry({ status: "failed" });
    app.branchConversation(interrupted);
    app.beginConversationEntry("What was queued?");
    assert.equal(app.currentListeningMoment().last_playback_action, null);
    app.finishConversationEntry({ status: "completed" });
    app.resumeSession(original);
    app.beginConversationEntry("And here?");
    assert.deepEqual(app.currentListeningMoment().last_playback_action, queued);
    app.finishConversationEntry({ status: "completed" });
  } finally { app.close(); }
});
