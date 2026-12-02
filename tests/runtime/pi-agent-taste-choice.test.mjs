import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

import { createListeningProfileDomainServices } from "../../src/core/listening-profile-domain-services.mjs";
import { MoondogApplication } from "../../src/core/moondog-application.mjs";
import { openLocalMemoryStore } from "../../src/memory/local-memory-store.mjs";
import { openListeningHistoryStore } from "../../src/profile/listening-history-store.mjs";
import { PiAgentRuntime } from "../../src/runtime/pi/agent-runtime.mjs";

const subjectId = "11111111-1111-4111-8111-111111111111";

async function fixture(t, { musicPreviewPlayer, musicCatalog } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "moondog-taste-choice-"));
  const clients = [];
  t.after(async () => {
    for (const { application, store } of clients) { await application.close(); store.close(); }
    await rm(root, { recursive: true, force: true });
  });
  async function open(sessionId) {
    const store = await openListeningHistoryStore({ databasePath: path.join(root, "history.sqlite") });
    const memoryStore = await openLocalMemoryStore({ databasePath: path.join(root, "memory.sqlite") });
    const domainServices = createListeningProfileDomainServices({ listeningHistoryStore: store, subjectId });
    const application = new MoondogApplication({ domainServices, memoryStore, importsRoot: path.join(root, "no-imports"),
      playbackService: "apple_music", musicPreviewPlayer, musicCatalog });
    if (sessionId) application.resumeSession(sessionId); else application.startNewSession();
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const runtime = new PiAgentRuntime({ application, models, model: faux.getModel(), provider: "faux", modelId: "faux-1" });
    const client = { store, domainServices, application, faux, runtime };
    clients.push(client);
    return client;
  }
  return { ...await open(), open };
}

const choose = (parameters) => fauxAssistantMessage([fauxToolCall("moondog_taste_choice", parameters)], { stopReason: "toolUse" });
const readPlaying = () => fauxAssistantMessage([fauxToolCall("moondog_listening_now", {})], { stopReason: "toolUse" });
const playerView = (title, artist_credit) => ({ state: "playing", count: 1, position: 1, song: { title, artist_credit }, next: [] });
const toolResult = (context) => context.messages.findLast((message) => message.role === "toolResult" && message.toolName === "moondog_taste_choice");
const duet = { title: "Fictional Duet", artist_credit: "Future feat. Drake" };

test("a choice the listener states in chat is saved at once, kept out of play, and receipted", async (t) => {
  const { store, domainServices, faux, runtime } = await fixture(t);
  faux.setResponses([
    (context) => {
      assert.match(JSON.stringify(context), /the host confirms it in its own line/u);
      return choose({ subject: "artist", artist: "Drake", stance: "avoid", source_text: "never play Drake again" });
    },
    (context) => {
      assert.deepEqual(JSON.parse(toolResult(context).content[0].text), { state: "active", stance: "avoid", subject: "artist", name: "Drake" });
      return fauxAssistantMessage([fauxText("Got it.")]);
    },
  ]);
  const saved = await runtime.prompt("Please never play Drake again.");
  assert.equal(saved.text, "Got it.\n\nSaved: I'll keep Drake out of what I play and suggest. Tell me any time to change it.");
  assert.equal(domainServices.filterDiscoveryTracks([duet]).length, 0, "the Avoid applies on the next play");

  faux.setResponses([
    choose({ subject: "artist", artist: "Drake", stance: "retract", source_text: "Drake is fine again" }),
    fauxAssistantMessage([fauxText("Done.")]),
  ]);
  const undone = await runtime.prompt("Actually, Drake is fine again.");
  assert.match(undone.text, /Undone: your earlier choice about Drake\.$/u);
  assert.equal(domainServices.filterDiscoveryTracks([duet]).length, 1);
  assert.equal(store.listListenerCorrections({ subjectId }).length, 0);
});

test("undo in chat finds an older track choice by its title and artist beyond the recent choices", async (t) => {
  const { store, domainServices, faux, runtime } = await fixture(t);
  const title = "Night Ferry";
  const original = { title, artist_credit: "Rain Parade" };
  const namesake = { title, artist_credit: "North Room" };
  for (const song of [original, namesake]) {
    store.recordListenerCorrection({ subjectId, entityType: "track", label: title,
      artistCredit: song.artist_credit, stance: "avoid", occurredAt: "2025-01-01T00:00:00.000Z" });
  }
  for (let i = 0; i < 100; i++) {
    store.recordListenerCorrection({ subjectId, entityType: "artist", label: `Other artist ${i}`,
      stance: "like", occurredAt: "2025-02-01T00:00:00.000Z" });
  }
  assert.deepEqual(domainServices.filterDiscoveryTracks([original, namesake]), []);
  const request = "Night Ferry by Rain Parade is fine again";
  const undo = () => choose({ subject: "track", artist: original.artist_credit, title, stance: "retract", source_text: request });
  for (const state of ["retracted", "not_found"]) {
    faux.setResponses([undo(), (context) => {
      assert.equal(JSON.parse(toolResult(context).content[0].text).state, state);
      return fauxAssistantMessage([fauxText("Okay.")]);
    }]);
    await runtime.prompt(request);
    assert.deepEqual(domainServices.filterDiscoveryTracks([original, namesake]), [original]);
    assert.equal(store.countActiveListenerCorrections({ subjectId }), 101);
  }
});

test("a choice the listener did not state, or a bare name, is refused and nothing is saved", async (t) => {
  const { store, faux, runtime } = await fixture(t);
  faux.setResponses([
    choose({ subject: "artist", artist: "Nick Drake", stance: "like", source_text: "I love Nick Drake" }),
    (context) => {
      const result = toolResult(context);
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /taste_choice_quote_required/u);
      return choose({ subject: "track", artist: "Nick Drake", stance: "like", source_text: "Pink Moon" });
    },
    (context) => {
      assert.match(toolResult(context).content[0].text, /taste_choice_title_required/u);
      // The listener's words, but only the name: no choice is stated.
      return choose({ subject: "track", artist: "Nick Drake", title: "Pink Moon", stance: "like", source_text: "Pink Moon" });
    },
    (context) => {
      assert.match(toolResult(context).content[0].text, /taste_choice_statement_required/u);
      return fauxAssistantMessage([fauxText("Here is something close to Pink Moon.")]);
    },
  ]);
  const reply = await runtime.prompt("Play something like Pink Moon.");
  assert.equal(reply.text, "Here is something close to Pink Moon.");
  assert.equal(store.listListenerCorrections({ subjectId }).length, 0);
});

const refusal = (context) => toolResult(context).content[0].text;

test("a choice is bound to the listener's words: one word, an unrelated quote or a fourth choice saves nothing", async (t) => {
  const { store, faux, runtime } = await fixture(t);
  // Each of these quotes is in the message, but none states a choice about the artist.
  faux.setResponses([
    choose({ subject: "artist", artist: "Radiohead", stance: "avoid", source_text: "e" }),
    (context) => {
      assert.match(refusal(context), /taste_choice_quote_too_short/u);
      return choose({ subject: "artist", artist: "Nick Drake", stance: "avoid", source_text: "like" });
    },
    (context) => {
      assert.match(refusal(context), /taste_choice_quote_too_short/u);
      return choose({ subject: "artist", artist: "Bjork", stance: "avoid", source_text: "Play" });
    },
    (context) => {
      assert.match(refusal(context), /taste_choice_quote_too_short/u);
      return choose({ subject: "artist", artist: "Bjork", stance: "avoid", source_text: "Play something like" });
    },
    (context) => {
      assert.match(refusal(context), /taste_choice_quote_unbound/u);
      return choose({ subject: "artist", artist: "Bjork", stance: "retract", source_text: "Play something like" });
    },
    (context) => {
      assert.match(refusal(context), /taste_choice_quote_unbound/u);
      return fauxAssistantMessage([fauxText("Here is something close to Pink Moon.")]);
    },
  ]);
  assert.equal((await runtime.prompt("Play something like Pink Moon.")).text, "Here is something close to Pink Moon.");
  assert.equal(store.listListenerCorrections({ subjectId }).length, 0);

  const message = "I love Nick Drake, Vashti Bunyan, Linda Perhacs and Bert Jansch";
  faux.setResponses([
    choose({ subject: "artist", artist: "Nick Drake", stance: "like", source_text: "I love Nick Drake" }),
    choose({ subject: "artist", artist: "Vashti Bunyan", stance: "like", source_text: message }),
    choose({ subject: "artist", artist: "Linda Perhacs", stance: "like", source_text: message }),
    choose({ subject: "artist", artist: "Bert Jansch", stance: "like", source_text: message }),
    (context) => {
      assert.match(refusal(context), /taste_choice_turn_limit/u);
      return fauxAssistantMessage([fauxText("Saved three of them.")]);
    },
  ]);
  await runtime.prompt(message);
  assert.deepEqual(store.listListenerCorrections({ subjectId }).map((record) => record.label).sort(),
    ["Linda Perhacs", "Nick Drake", "Vashti Bunyan"]);
});

test("a choice about what is playing can point at it in the listener's words", async (t) => {
  let song = playerView("Night Ferry", "Mira Vale");
  const { domainServices, faux, runtime } = await fixture(t, { musicPreviewPlayer: { nowPlaying: () => song } });
  faux.setResponses([
    readPlaying(),
    choose({ subject: "track", artist: "Mira Vale", title: "Night Ferry", stance: "avoid", source_text: "never play this again" }),
    (context) => {
      assert.equal(toolResult(context).isError, false, refusal(context));
      return fauxAssistantMessage([fauxText("Okay.")]);
    },
  ]);
  const reply = await runtime.prompt("Ugh, never play this again.");
  assert.match(reply.text, /Saved: I'll keep "Night Ferry" by Mira Vale out/u);
  assert.equal(domainServices.filterDiscoveryTracks([{ title: "Night Ferry", artist_credit: "Mira Vale" }]).length, 0);

  song = playerView("晴天", "周杰伦");
  faux.setResponses([
    readPlaying(), choose({ subject: "artist", artist: "周杰伦", stance: "like", source_text: "我很喜欢这个歌手" }),
    (context) => {
      assert.equal(toolResult(context).isError, false, refusal(context));
      return fauxAssistantMessage([fauxText("好的。")]);
    },
  ]);
  assert.match((await runtime.prompt("我很喜欢这个歌手")).text, /周杰伦/u);
});

test("a reopened room binds a pointing choice to the observed recording and leaves another room's song alone", async (t) => {
  let now = null;
  const other = await fixture(t, { musicPreviewPlayer: { nowPlaying: () => now } });
  const reply = () => fauxAssistantMessage([fauxText("Okay.")]);
  const crown = { subject: "track", title: "Paper Crown", artist: "Lantern Club" };
  const skiff = { subject: "track", title: "Copper Skiff", artist: "Harbor Bell" };
  const ask = async (client, text, steps, options) => {
    client.faux.setResponses([...steps, reply()]);
    const result = await client.runtime.prompt(text, options);
    assert.equal(result.status, "completed", result.text);
    return result.text;
  };
  await ask(other, "Tell me about Paper Crown by Lantern Club.", []);
  const original = await other.open();
  await ask(original, "Copper Skiff by Harbor Bell", []);
  const session = original.application.ensureMemorySession().session_id;
  const reopened = await other.open(session);
  const statement = "Never play this song again.";
  const avoid = target => choose({ ...target, stance: "avoid", source_text: statement });
  const refusedThen = next => context => {
    assert.equal(toolResult(context).isError, true);
    assert.match(refusal(context), /taste_choice_quote_unbound/u);
    return next;
  };
  // With no active playback, only the listener's single named target in the saved turn applies.
  const previous = await ask(reopened, statement, [avoid(crown), refusedThen(avoid(skiff))]);
  assert.match(previous, /Saved:.*Copper Skiff.*Harbor Bell/u);

  // The current player now has a different performer of the same title.
  now = playerView("Copper Skiff", "East Channel");
  const review = await other.open(session);
  const take = { ...skiff, artist: "East Channel" };
  const result = await ask(review, statement, [readPlaying(), context => {
    const observed = JSON.parse(context.messages.findLast(message => message.toolName === "moondog_listening_now").content[0].text);
    assert.deepEqual(observed.sources[0].song, { title: take.title, artists: [take.artist] });
    return avoid(crown);
  }, refusedThen(avoid(skiff)), refusedThen(avoid({ subject: "artist", artist: take.artist })), refusedThen(avoid(take))]);
  assert.match(result, /Saved:.*Copper Skiff.*East Channel/u);

  const checked = await other.open(session);
  const stored = () => checked.store.listListenerCorrections({ subjectId }).map(row => [row.label, row.artist_credit, row.stance]).sort();
  assert.deepEqual(stored(), [[skiff.title, take.artist, "avoid"], [skiff.title, skiff.artist, "avoid"]]);
  const stated = "I like Paper Crown by Lantern Club.";
  await ask(checked, stated, [readPlaying(), choose({ ...crown, stance: "like", source_text: stated })]);
  const final = await other.open(session);
  assert.ok(final.store.listListenerCorrections({ subjectId }).some(row => row.label === crown.title && row.artist_credit === crown.artist && row.stance === "like"));
});

test("bare this keeps an Avoid on the recording, and a personal pronoun can still name its artist", async t => {
  const { application, faux, runtime, open } = await fixture(t, { musicPreviewPlayer: { nowPlaying: () => playerView("Copper Skiff", "Harbor Bell") } });
  const artist = { subject: "artist", artist: "Harbor Bell" };
  const track = { subject: "track", artist: "Harbor Bell", title: "Copper Skiff" };
  const reply = () => fauxAssistantMessage([fauxText("Okay.")]);
  for (const source_text of ["Never play this again.", "Never play this one again."]) {
    faux.setResponses([readPlaying(), choose({ ...artist, stance: "avoid", source_text }), context => {
      assert.match(refusal(context), /taste_choice_quote_unbound/u);
      return choose({ ...track, stance: "avoid", source_text });
    }, reply()]);
    assert.match((await runtime.prompt(source_text)).text, /Saved:.*Copper Skiff.*Harbor Bell/u);
  }
  const reopened = await open(application.ensureMemorySession().session_id);
  assert.deepEqual(reopened.store.listListenerCorrections({ subjectId }).map(row => [row.entity_type, row.label, row.stance]),
    [["track", track.title, "avoid"]]);
  for (const source_text of ["I love this artist’s song Copper Skiff by Harbor Bell.", "I love this artist’s Copper Skiff by Harbor Bell."]) {
    reopened.faux.setResponses([choose({ ...track, stance: "like", source_text }), reply()]);
    assert.match((await reopened.runtime.prompt(source_text)).text, /Saved:.*Copper Skiff.*Harbor Bell/u);
  }
  const source_text = "Never play him again.";
  reopened.faux.setResponses([readPlaying(), choose({ ...artist, stance: "avoid", source_text }), reply()]);
  assert.match((await reopened.runtime.prompt(source_text)).text, /Saved: I'll keep Harbor Bell out/u);
});

test("an ambiguous previous turn needs a name, while a track selected in Taste identifies this song", async (t) => {
  const { faux, runtime, store } = await fixture(t);
  const reply = () => fauxAssistantMessage([fauxText("Okay.")]);
  const source_text = "I love this song.";
  const choice = choose({ subject: "track", title: "Distant Glass", artist: "Window Trio", stance: "like", source_text });
  faux.setResponses([reply()]);
  await runtime.prompt("Distant Glass by Window Trio or Paper Crown by Lantern Club?");
  faux.setResponses([choice, context => { assert.match(refusal(context), /taste_choice_quote_unbound/u); return reply(); }]);
  await runtime.prompt(source_text);
  assert.deepEqual(store.listListenerCorrections({ subjectId }), []);
  faux.setResponses([choice, reply()]);
  const selected = await runtime.prompt(source_text, { profileSeed: { entityType: "track", label: "Distant Glass", artistCredit: "Window Trio" } });
  assert.match(selected.text, /Saved:.*Distant Glass.*Window Trio/u);
});

test("a pointing follow-up can use one accepted pick but cannot choose between two", async t => {
  const { faux, runtime, store } = await fixture(t, {
    musicPreviewPlayer: { nowPlaying: () => null, play: songs => ({ started: songs[0], queued: songs.slice(1), failed: [] }) },
    musicCatalog: { findArtistReleases() {}, async findPreview({ title, artist }) {
      return { state: "resolved", track: { title, artist_credit: artist, preview_url: "https://audio-ssl.itunes.apple.com/fixture.m4a" } };
    } },
  });
  const one = { title: "River Line", artist: "Cedar Trio" }, two = { title: "Clear Sound", artist: "Low Hill" };
  const reply = () => fauxAssistantMessage([fauxText("Okay.")]);
  const chooseMusic = tracks => fauxAssistantMessage([fauxToolCall("moondog_music_preview", { tracks })], { stopReason: "toolUse" });
  const source_text = "I love that song.";
  for (const tracks of [[one, two], [one]]) {
    faux.setResponses([chooseMusic(tracks), reply()]);
    await runtime.prompt("Pick something for me.");
    faux.setResponses([choose({ subject: "track", ...one, stance: "like", source_text }), context => {
      assert.equal(toolResult(context).isError, tracks.length > 1, refusal(context));
      return reply();
    }]);
    await runtime.prompt(source_text);
    assert.equal(store.listListenerCorrections({ subjectId }).length, Number(tracks.length === 1));
  }
});

test("a choice saved in a cancelled or interrupted turn keeps its line", async (t) => {
  const { faux, runtime } = await fixture(t);
  faux.setResponses([
    choose({ subject: "artist", artist: "Drake", stance: "avoid", source_text: "never play Drake again" }),
    () => { runtime.abort(); return fauxAssistantMessage([fauxText("Also putting on")]); },
  ]);
  const cancelled = await runtime.prompt("never play Drake again, and put on something else");
  assert.equal(cancelled.status, "aborted");
  assert.match(cancelled.text, /Saved: I'll keep Drake out of what I play and suggest\./u);

  faux.setResponses([
    choose({ subject: "artist", artist: "Mira Vale", stance: "like", source_text: "I love Mira Vale" }),
    fauxAssistantMessage([], { stopReason: "error", errorMessage: "PRIVATE_MODEL_FAILURE" }),
  ]);
  const interrupted = await runtime.prompt("I love Mira Vale");
  assert.equal(interrupted.status, "interrupted");
  assert.match(interrupted.text, /Saved: you like Mira Vale\./u);
  assert.doesNotMatch(interrupted.text, /Spotify/u);
  assert.doesNotMatch(interrupted.text, /PRIVATE_/u);
});

test("the application hears the listener's two messages before this one", async (t) => {
  const { faux, runtime } = await fixture(t);
  const application = runtime.application;
  const seen = [];
  const beginPrompt = application.beginPrompt.bind(application);
  application.beginPrompt = (input) => { seen.push(input.recentTexts); return beginPrompt(input); };
  for (const text of ["Tell me about Pink Moon by Nick Drake", "Is it sad?", "How long is it?", "Play it"]) {
    faux.setResponses([fauxAssistantMessage([fauxText("Sure.")])]);
    await runtime.prompt(text);
  }
  assert.deepEqual(seen.at(-1), ["Is it sad?", "How long is it?"]);
  assert.deepEqual(seen[0], []);
});

// One pointing quote per supported language, near and far, plus pronouns.
const POINTING = {
  en: ["never play him again", "I can't stand those guys", "skip that one forever", "I love her voice"],
  zh: ["那首歌别再放了", ["我不想再听那个歌手了", "artist"], "那些歌都别放了"],
  "zh-Hant": ["這首歌別再放了", ["我很喜歡這個歌手", "artist"], ["那個歌手別再放了", "artist"]],
  ja: ["あの曲はもう流さないで", "それはもう流さないで", "あれは好きじゃない"],
  ko: ["그 노래 다시는 틀지 마", "그거 다시는 틀지 마", "저거 정말 좋아"],
  de: ["Spiel das nie wieder", "Den will ich nie wieder hören", "ich mag ihn nicht"],
  es: ["No pongas eso nunca más", ["No me gusta ese artista", "artist"], "no la pongas más"],
  fr: ["je n'aime pas cela du tout", "ne mets plus celle-ci", "ne le mets plus jamais"],
  it: ["Non mettere mai più quella canzone", "quello non lo voglio più"],
  pt: ["não toque aquilo de novo", ["aquele artista não, por favor", "artist"]],
};

test("a choice can point at what is playing in every supported language", async (t) => {
  const { faux, runtime } = await fixture(t, { musicPreviewPlayer: { nowPlaying: () => playerView("Night Ferry", "Mira Vale") } });
  for (const [locale, quotes] of Object.entries(POINTING)) {
    for (const example of quotes) {
      const [quote, subject] = Array.isArray(example) ? example : [example, "track"];
      faux.setResponses([
        readPlaying(),
        choose({ subject, artist: "Mira Vale", ...(subject === "track" ? { title: "Night Ferry" } : {}), stance: "avoid", source_text: quote }),
        (context) => {
          assert.equal(toolResult(context).isError, false, `${locale}: ${quote}: ${refusal(context)}`);
          return fauxAssistantMessage([fauxText("Okay.")]);
        },
      ]);
      await runtime.prompt(quote);
    }
  }
});

test("a Latin name inside CJK text, or a band named without its article, binds the quote; an unrelated one does not", async (t) => {
  const { store, faux, runtime } = await fixture(t);
  for (const [artist, quote] of [["Mira Vale", "我不想再听Mira Vale了"], ["Mira Vale", "Mira Valeはもう聴きたくない"],
    ["Mira Vale", "Mira Vale는 이제 그만 틀어줘"], ["The Lanterns", "no more Lanterns please"]]) {
    faux.setResponses([
      choose({ subject: "artist", artist, stance: "avoid", source_text: quote }),
      (context) => {
        assert.equal(toolResult(context).isError, false, `${quote}: ${refusal(context)}`);
        return fauxAssistantMessage([fauxText("Okay.")]);
      },
    ]);
    await runtime.prompt(quote);
  }
  // An article is not a pointing word: these quotes name neither the artist nor what is playing.
  for (const quote of ["play something mellow tonight", "je n'aime pas le jazz", "Ich mag die Musik am Abend nicht",
    "no me gusta la salsa", "non mi piace la musica lenta"]) {
    faux.setResponses([
      choose({ subject: "artist", artist: "Bert Fictional", stance: "avoid", source_text: quote }),
      (context) => {
        assert.match(refusal(context), /taste_choice_quote_unbound/u, quote);
        return fauxAssistantMessage([fauxText("Here is something else.")]);
      },
    ]);
    await runtime.prompt(quote);
  }
  assert.deepEqual(store.listListenerCorrections({ subjectId }).map((record) => record.label).sort(), ["Mira Vale", "The Lanterns"]);
});

test("a pointing choice matches one credited artist or a title without its edition, and a named title needs no playback", async (t) => {
  let song = playerView("Money Trees", "Kendrick Lamar, SZA");
  const { store, faux, runtime } = await fixture(t, { musicPreviewPlayer: { nowPlaying: () => song } });
  const saved = (context) => {
    assert.equal(toolResult(context).isError, false, refusal(context));
    return fauxAssistantMessage([fauxText("Okay.")]);
  };
  faux.setResponses([readPlaying(),
    choose({ subject: "artist", artist: "Kendrick Lamar", stance: "avoid", source_text: "Never play this artist again" }), saved]);
  await runtime.prompt("Never play this artist again.");

  song = playerView("Pink Moon - 2000 Remaster", "Nick Drake");
  faux.setResponses([readPlaying(),
    choose({ subject: "track", artist: "Nick Drake", title: "Pink Moon (Remastered)", stance: "like", source_text: "I love this song" }), saved]);
  await runtime.prompt("I love this song.");

  song = playerView("Harvest Moon", "Neil Young");
  faux.setResponses([readPlaying(),
    choose({ subject: "track", artist: "Nick Drake", title: "Pink Moon", stance: "avoid", source_text: "Skip this song from here on" }),
    (context) => {
      assert.match(refusal(context), /taste_choice_quote_unbound.*"Harvest Moon" by Neil Young/u);
      return choose({ subject: "track", artist: "Nick Drake", title: "Pink Moon", stance: "avoid", source_text: "never play Pink Moon again" });
    }, saved]);
  await runtime.prompt("Skip this song from here on, and never play Pink Moon again.");
  assert.deepEqual(store.listListenerCorrections({ subjectId }).map(row => [row.label, row.stance]).sort(),
    [["Kendrick Lamar", "avoid"], ["Pink Moon (Remastered)", "like"], ["Pink Moon", "avoid"]]);
});
