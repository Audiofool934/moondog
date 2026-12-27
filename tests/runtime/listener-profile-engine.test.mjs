import assert from "node:assert/strict";
import test from "node:test";
import { compileListenerProfile, createListenerProfileInput, listenerProfileDossier, readListenerProfile }
  from "../../src/profile/listener-profile-build.mjs";
import { listenerProfileCandidate, searchListenerProfileEvidence, validateListenerProfileCheck }
  from "../../src/profile/listener-profile-verification.mjs";
import { formatReadingChoiceChanges, runListenerProfileCommand } from "../../src/surfaces/cli/listener-profile-command.mjs";

// The dates below are read where UTC is the listener's own time.
process.env.TZ = "UTC";

const subjectId = "11111111-1111-4111-8111-111111111111";

test("saved and explain show the current choice beside the original numbered finding", async () => {
  const old = { subject: "track", name: "Shared song", artist: "Copper Window", stance: "like" };
  const avoid = { ...old, stance: "avoid" };
  const claim = { claim_id: "first-like", kind: "listener_assertion", stance: "like", statement: "Shared song by Copper Window: explicit positive choice.",
    finding_number: 2, scope: "track", uncertainty: "The listener's choice." };
  const finding = { claim_id: "listening", kind: "observation", statement: "Copper Window led the recorded listening.", finding_number: 1,
    scope: "history", uncertainty: "Attention is measured." };
  const value = { state: "stale", sequence: 1, summary: "A historical summary.", listener_choices: { total: 1, items: [avoid] },
    choices_since_reading: { added: [avoid, { ...old, name: "Imported cut", from_import: true }], retracted: [old] },
    claims: [finding, claim], highlights: [finding], listener_assertions: [claim], total_claims: 2, offset: 0, next_offset: null,
    claim, supporting_evidence: [{ section: "listener_preferences", data: { entity_type: "track", label: old.name, artist_credit: old.artist } }],
    contradicting_evidence: [] };
  const application = { getListenerProfile: async () => value,
    tasteReviewChoices: () => [{ entity_type: "track", label: old.name, artist_credit: "Other Artist", stance: "like" },
      { entity_type: "track", label: old.name, artist_credit: old.artist, stance: "avoid" }] };
  async function rendered(...args) {
    let text = "";
    await runListenerProfileCommand({ args, application, output: { write: chunk => { text += chunk; } } });
    return text;
  }
  const saved = await rendered("saved");
  assert.match(saved, /Current choice · Keep out · Shared song by Copper Window[\s\S]*A historical summary\./u);
  assert.match(saved, /Choice removed since this reading · Like · Shared song by Copper Window/u);
  assert.match(saved, /1\. Copper Window led the recorded listening\./u);
  assert.match(saved, /2\. Shared song by Copper Window: explicit positive choice\.\n   Choice in v1/u);
  assert.doesNotMatch(saved, /Imported cut/u);
  // Even when the change list no longer contains this track, explain checks the same title and artist.
  value.choices_since_reading = { added: [], retracted: [] };
  assert.match(await rendered("explain", "2"), /Current choice · Keep out · Shared song by Copper Window\nChoice in v1/u);
  value.listener_choices = { total: 0, items: [] };
  value.choices_since_reading.retracted = [old];
  application.tasteReviewChoices = () => [];
  assert.match(await rendered("saved", "0"), /Choice removed since this reading · Like · Shared song by Copper Window\nNo active Likes or Avoids\./u);
  assert.match(await rendered("explain", "2"), /No active Likes or Avoids\.\nChoice in v1\nShared song by Copper Window/u);
  assert.deepEqual(formatReadingChoiceChanges({ ...value, newer_listening_only: true }), []);
  assert.deepEqual(formatReadingChoiceChanges({ state: "stale", choices_since_reading: {
    added: [{ subject: "artist", name: "Copper Window", stance: "avoid" }], retracted: [] } }), ["Current choice · Keep out · Copper Window"]);
});

test("a failed first build has a dated retry message before any reading exists", async () => {
  const missing = { state: "missing" };
  const application = { getListenerProfile: async () => missing };
  const render = async () => {
    let text = "";
    await runListenerProfileCommand({ application, args: ["saved"], commandPrefix: "/profile", output: { write: line => { text += line; } } });
    return text;
  };
  assert.match(await render(), /No saved reading yet\. Use \/profile build with a connected model\./u);
  missing.last_build_failure = { at: "2020-04-15T05:00:00Z", message: "The fictional checker is offline." };
  assert.match(await render(), /2020-04-15, did not finish: The fictional checker is offline\.\nNo reading was saved\. Use \/profile build to try again\./u);
});

function input() {
  return createListenerProfileInput({ subjectId, evidenceRevision: "fictional-engine", listening: {
    context: { reference_date: "2026-08-30T00:00:00.000Z", recent_window_days: 90 },
    coverage: { effective_listening_events: 300, earliest_played_at: "2024-01-02T00:00:00.000Z", latest_played_at: "2026-08-30T00:00:00.000Z" },
    sections: {
      history_artists: Array.from({ length: 90 }, (_, index) => ({ name: `Artist ${index + 1}`, play_count: 200 - index,
        listening_minutes: 900 - index * 9, distinct_tracks: 5, evidence_id: `private-${index}`, track_ref_id: "private" })),
      recent_artists: [{ name: "Artist 60", play_count: 40, listening_minutes: 120 }, { name: "Newcomer", play_count: 12, listening_minutes: 30 }],
      followed_artists: [{ name: "Shelf Composer", source_label: "Fictional service" }, { name: "Artist 1", source_label: "Fictional service" }],
      saved_albums: [{ label: "Night Scores", artist_credit: "Shelf Composer" }],
      provider_evidence: [
        { evidence_kind: "library_track_saved", label: "Duplicate of a saved track" },
        { evidence_kind: "wrapped_artist_ranked", label: "Artist 1", rank: 1, period: "2025" },
        { evidence_kind: "top_artist_ranked", label: "Newcomer", rank: 1, period: "the last four weeks" },
        { evidence_kind: "top_artist_ranked", label: "Artist 1", rank: 2, period: "the last four weeks" },
        { evidence_kind: "top_artist_ranked", label: "Artist 1", rank: 1, period: "about the last year" },
        { evidence_kind: "top_track_ranked", label: "Fictional Hit", artist_credit: "Newcomer", rank: 3, period: "the last six months" },
      ],
      listener_preferences: [{ label: "Artist 2", entity_type: "artist", stance: "like", correction_id: "private-choice" }],
      listener_avoids: [{ label: "Import only", entity_type: "artist", evidence_id: "private-import" }],
    },
  } });
}

test("the dossier shows leaders, recent movement, curated interests beyond listening and every choice, without private identifiers", () => {
  const value = input();
  const dossier = listenerProfileDossier(value);
  assert.equal(dossier.lifetime_artists.length, 40);
  assert.equal(dossier.lifetime_artists[0].name, "Artist 1");
  assert.ok(value.evidence.has(dossier.lifetime_artists[0].ref));
  assert.equal(dossier.next_lifetime_artists.length, 40);
  assert.deepEqual(dossier.recent_artists.map(row => [row.name, row.lifetime_rank]), [["Artist 60", 60], ["Newcomer", null]]);
  assert.equal(dossier.curated_beyond_listening.length, 1);
  assert.equal(dossier.curated_beyond_listening[0].artist, "Shelf Composer");
  assert.deepEqual(dossier.curated_beyond_listening[0].signals, ["followed", "saved album Night Scores"]);
  assert.deepEqual(dossier.provider_signals.map(row => row.evidence_kind), ["wrapped_artist_ranked"]);
  // One row per name, with each period's rank, so recent and enduring standing stay comparable.
  assert.deepEqual(dossier.spotify_top.artists.map(({ label, ranks }) => [label, ranks]),
    [["Artist 1", { "the last four weeks": 2, "about the last year": 1 }], ["Newcomer", { "the last four weeks": 1 }]]);
  assert.deepEqual(dossier.spotify_top.tracks.map(({ label, artist_credit }) => [label, artist_credit]), [["Fictional Hit", "Newcomer"]]);
  assert.ok(value.evidence.has(dossier.spotify_top.artists[0].ref));
  assert.equal(dossier.explicit_choices[0].label, "Artist 2");
  assert.deepEqual(dossier.explicit_choices.map(choice => [choice.stance, choice.from_import === true]), [["like", false], ["avoid", true]]);
  assert.match(dossier.sections.history_artists.ordering, /duration/u);
  assert.doesNotMatch(JSON.stringify(dossier), /private-|track_ref_id|evidence_id|correction_id/u);
});

test("only the listener's records become choices, and every finding cites known evidence", () => {
  const value = input();
  const ref = [...value.evidence.keys()][0];
  const finding = { kind: "hypothesis", statement: "A fictional reading.", scope: "Lifetime listening.",
    uncertainty: "A fixture.", supporting_refs: [ref], contradicting_refs: [] };
  const profile = compileListenerProfile(value, { summary: "A fictional summary.", insights: [finding] });
  assert.deepEqual(profile.claims.map(claim => [claim.kind, claim.stance]), [
    ["hypothesis", undefined], ["observation", "avoid"], ["listener_assertion", "like"],
  ]);
  assert.deepEqual(profile.highlight_claim_ids, [profile.claims[0].claim_id]);
  assert.throws(() => compileListenerProfile(value, { summary: "Empty.", insights: [] }), /one to twelve/u);
  assert.throws(() => compileListenerProfile(value, { summary: "Invented.", insights: [{ ...finding, kind: "listener_assertion" }] }), /Only the listener/u);
  assert.throws(() => compileListenerProfile(value, { summary: "Unknown.", insights: [{ ...finding, supporting_refs: ["ev_unknown"] }] }), /unknown IDs/u);
});

test("the check judges one exact candidate with a verdict and at most six material issues", () => {
  const value = input();
  const ref = [...value.evidence.keys()][0];
  const candidate = listenerProfileCandidate(value, compileListenerProfile(value, { summary: "A fictional summary.", insights: [
    { kind: "observation", statement: "Artist 1 leads.", scope: "Lifetime.", uncertainty: "A fixture.", supporting_refs: [ref], contradicting_refs: [] },
  ] }));
  const claimId = candidate.insights[0].claim_id;
  const issue = { target: claimId, problem: "Wrong leader.", correction: "Name the measured leader." };
  assert.equal(validateListenerProfileCheck(candidate, { candidate_id: candidate.candidate_id, verdict: "pass", issues: [] }).verdict, "pass");
  assert.deepEqual(validateListenerProfileCheck(candidate, { candidate_id: candidate.candidate_id, verdict: "revise", issues: [issue] }).issues, [issue]);
  for (const [check, message] of [
    [{ candidate_id: "other", verdict: "pass", issues: [] }, /current profile candidate/u],
    [{ candidate_id: candidate.candidate_id, verdict: "revise", issues: [] }, /at least one material issue/u],
    [{ candidate_id: candidate.candidate_id, verdict: "pass", issues: [issue] }, /lists no issues/u],
    [{ candidate_id: candidate.candidate_id, verdict: "revise", issues: [{ ...issue, target: "coverage" }] }, /must be "summary" or a claim_id/u],
    [{ candidate_id: candidate.candidate_id, verdict: "revise", issues: Array(7).fill(issue) }, /at most 6/u],
    [{ candidate_id: candidate.candidate_id, verdict: "maybe", issues: [] }, /pass or revise/u],
  ]) assert.throws(() => validateListenerProfileCheck(candidate, check), message);
});

test("the model receives collection ordering before it can infer chronology from row position", () => {
  const value = createListenerProfileInput({ subjectId, evidenceRevision: "fictional",
    listening: { sections: { saved_tracks: [{ label: "More played", listening_minutes: 50 },
      { label: "Less played", listening_minutes: 1 }] } } });
  const description = value.manifest.sections.find(section => section.section === "saved_tracks");
  assert.match(description.ordering ?? "", /listening.*descending/iu);
  assert.match(description.limitations ?? "", /not.*(save|add|chronolog)/iu);
});

test("a fully timed recent window keeps its own ranking when most history has no duration", () => {
  const artists = [{ name: "Long form", play_count: 1, listening_minutes: 30 },
    { name: "Short excerpts", play_count: 3, listening_minutes: 2 }];
  const input = createListenerProfileInput({ subjectId, evidenceRevision: "fictional", listening: {
    rankingWindows: { lifetime: { plays: 104, timed: 4 }, recent: { plays: 4, timed: 4 } },
    sections: { history_artists: [...artists, { name: "Older records", play_count: 100 }], recent_artists: artists },
  } });
  const dossier = listenerProfileDossier(input);
  assert.deepEqual(dossier.lifetime_artists.map(row => row.name), ["Older records", "Short excerpts", "Long form"]);
  assert.deepEqual(dossier.recent_artists.map(row => [row.name, row.listening_minutes]), [["Long form", 30], ["Short excerpts", 2]]);
  assert.match(dossier.sections.recent_artists.ordering, /duration/u);
});

test("an artist's playlist tracks beyond the first catalog page count toward the collection sample", () => {
  const tracks = Array.from({ length: 307 }, (_, i) => ({
    label: `Fictional piece ${i}`, artist_credit: i < 300 ? `Guest ${i}` : "Late listing",
  }));
  const input = createListenerProfileInput({ subjectId, evidenceRevision: "fictional", listening: { sections: { playlist_tracks: tracks } } });
  const [group] = listenerProfileDossier(input).curated_beyond_listening;
  assert.deepEqual([group.artist, group.playlist_tracks, group.refs.length], ["Late listing", 7, 4]);
  assert.ok(group.refs.every(ref => input.evidence.get(ref).data.artist_credit === group.artist));
});

test("a measure the sources never recorded reaches the model as unknown, not zero", () => {
  // Listening rows come from the projection, which leaves out what no play recorded.
  const history = (timed, { artists, year }) => createListenerProfileInput({ subjectId, evidenceRevision: "fictional", listening: {
    coverage: { effective_listening_events: 1000, events_with_played_duration: timed, ...(timed ? { listening_hours: 10 } : {}) },
    sections: { history_artists: artists, history_years: [{ year: 2020, event_count: 1000, ...year }] } } });
  const rows = value => [...value.evidence.values()].filter(entry => entry.section === "history_artists").map(entry => entry.data);
  const named = (value, references) => [...references].map(ref => value.evidence.get(ref).data.name ?? value.evidence.get(ref).data.year);

  // Last.fm records no durations or skips: rank by plays, and say why those measures are missing.
  const scrobbles = history(0, {
    artists: [{ name: "Long tracks", play_count: 100 }, { name: "Most played", play_count: 900 }],
    year: { top_artist: { name: "Most played", play_count: 900 } },
  });
  assert.deepEqual(rows(scrobbles).map(row => row.name), ["Most played", "Long tracks"]);
  assert.doesNotMatch(JSON.stringify([...scrobbles.evidence.values()]), /listening_minutes|explicit_skips|engaged_play_count/u);
  assert.equal(scrobbles.manifest.coverage.listening_hours, undefined);
  assert.match(scrobbles.manifest.limitations.join(" "), /listening time is unknown, not zero/u);
  assert.match(scrobbles.manifest.limitations.join(" "), /says nothing about approval/u);
  assert.match(listenerProfileDossier(scrobbles).sections.history_artists.ordering, /by plays/u);
  // Their prose explanations leave those measures out too, so no row needs marking.
  assert.equal(scrobbles.unrecorded.size, 0);

  // Durations from only some sources can't compare artists, so minutes leave and the note gives the share.
  const mixed = history(400, {
    artists: [{ name: "Long tracks", play_count: 100, engaged_play_count: 100, explicit_skips: 0, listening_minutes: 600 },
      { name: "Most played", play_count: 900, engaged_play_count: 880, explicit_skips: 20 }],
    year: { top_artist: { name: "Long tracks", play_count: 100, listening_minutes: 600 } },
  });
  assert.deepEqual(rows(mixed).map(row => row.name), ["Most played", "Long tracks"]);
  assert.doesNotMatch(JSON.stringify([...mixed.evidence.values()]), /listening_minutes/u);
  assert.equal(mixed.manifest.coverage.listening_hours, 10);
  assert.match(mixed.manifest.limitations.join(" "), /known for only 400 of 1000 plays/u);
  assert.doesNotMatch(mixed.manifest.limitations.join(" "), /approval/u);
  // Their prose explanations still state the recorded minutes the build left out.
  assert.deepEqual(named(mixed, mixed.unrecorded).sort(), [2020, "Long tracks"].sort());

  // A fully timed history keeps its minutes and its ranking by listening time.
  const timed = history(1000, {
    artists: [{ name: "Long tracks", play_count: 100, engaged_play_count: 100, explicit_skips: 0, listening_minutes: 600 },
      { name: "Most played", play_count: 900, engaged_play_count: 880, explicit_skips: 20, listening_minutes: 0 }],
    year: { listening_minutes: 600, top_artist: { name: "Long tracks", play_count: 100, listening_minutes: 600 } },
  });
  assert.deepEqual(rows(timed).map(row => [row.name, row.listening_minutes]), [["Long tracks", 600], ["Most played", 0]]);
  assert.doesNotMatch(timed.manifest.limitations.join(" "), /listening time/iu);

  // An Apple artist none of whose tracks carry a play count has unknown plays, not zero plays.
  const library = createListenerProfileInput({ subjectId, evidenceRevision: "fictional", apple: { sections: { apple_artists: [
    { name: "Counted", library_tracks: 3, play_count: 0, tracks_with_play_count: 3 },
    { name: "Uncounted", library_tracks: 9, play_count: 0, tracks_with_play_count: 0 }] } } });
  assert.deepEqual([...library.evidence.values()].map(entry => [entry.data.name, entry.data.play_count]),
    [["Counted", 0], ["Uncounted", undefined]]);
  assert.deepEqual([...library.unrecorded].map(ref => library.evidence.get(ref).data.name), ["Uncounted"]);
});

test("evidence search reaches rows beyond the dossier and values beyond the first continuation", () => {
  const value = createListenerProfileInput({ subjectId, evidenceRevision: "long-field", listening: { sections: {
    playlist_tracks: Array.from({ length: 40 }, (_, index) => ({ label: `Song ${index}`,
      playlist_names: Array.from({ length: 25 }, (_, number) => `Collection ${number}`),
      provider_handle: "PRIVATE_NOT_SEARCHABLE" })),
  } } });
  const page = searchListenerProfileEvidence(value, { query: "collection 24" });
  assert.equal(page.total, 40);
  assert.equal(page.items.length, 12);
  assert.equal(page.next_offset, 12);
  assert.equal(page.items[0].continuations.playlist_names.next_offset, 12);
  assert.equal(searchListenerProfileEvidence(value, { query: "collection 24", offset: 36 }).next_offset, null);
  assert.equal(searchListenerProfileEvidence(value, { query: "PRIVATE_NOT_SEARCHABLE" }).total, 0);
  assert.equal(searchListenerProfileEvidence(value, { query: "Song 39" }).items[0].data.label, "Song 39");
});

test("an older saved reading stays readable and is marked for an update", async () => {
  const claims = [{ claim_id: "first", kind: "observation", statement: "A page note from an earlier engine.", scope: "Fixture",
    uncertainty: "Old.", supporting_refs: [], contradicting_refs: [] },
  { claim_id: "important", kind: "observation", statement: "An earlier highlight.", scope: "Fixture",
    uncertainty: "Old.", supporting_refs: [], contradicting_refs: [] }];
  const revision = { revision_id: "legacy", sequence: 1, input_digest: "fixture-input", synthesis_version: "listener-synthesis/3",
    built_at: "2026-10-04T00:00:00Z", summary: "An earlier reading.", verification: { state: "passed" },
    claims, highlight_claim_ids: ["important"], coverage: { reviewed_partitions: 2, digest_partitions: 2 } };
  const application = { getListenerProfile: async args => readListenerProfile({
    input: { input_digest: revision.input_digest }, store: { current: () => revision, revision: () => revision },
  }, args) };
  let output = "";
  await runListenerProfileCommand({ application, args: ["saved"], output: { write: text => { output += text; } } });
  assert.match(output, /Evidence, choices or analysis changed/u);
  assert.match(output, /2\. An earlier highlight\./u);
  assert.doesNotMatch(output, /A page note from an earlier engine/u);
  assert.match(output, /All 2 findings: moondog profile saved 0/u);
});
