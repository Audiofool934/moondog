# The listening loop

Design date: 2026-10-25.
Status: the design behind Moondog's agent harness, with the first slice shipped and the next slices named.

Most music assistants keep one picture of the listener: a profile, a chat memory, or a list of top artists.
Moondog keeps six things, and it does not let one turn into another.
Each has its own writer, its own lifetime, and its own level of trust.
The agent reads all six on every turn, and the host enforces the ones that must hold.

This document records the design, the research behind it, and the limits of each part.
It complements the [listener profile harness research](LISTENER_PROFILE_HARNESS_RESEARCH.md), which covers how the reading is built, and the [runtime architecture](ADR_0001_AGENT_RUNTIME_AND_CLI.md), which covers how the pieces run.

## Six layers

| Layer | What it holds | Who writes it | How long it lasts | How the agent may use it |
| --- | --- | --- | --- | --- |
| The reading | Enduring taste: threads, scenes, smaller interests, curated music | The profile builder, from the evidence | Until the next revision | As taste up to its listening date, never as a current mood |
| Movement | How each artist's place in the listening changed across the years | Code, from play timestamps | Recomputed with the evidence | As an observation of plays, never as liking or dislike |
| Recent attention | Stored plays in the last four weeks and Spotify's ranking as of its read date | Imports, the recent-play sync, Spotify's short-term top artists | A ranking expires 28 days after its read | Use the source that covers the period the listener asks about |
| Choices | Like and Avoid for artists and tracks | Only the listener, in the profile or in their own words in chat | Until the listener changes it | Always visible to the model; Avoid is enforced by code on every play path |
| The moment | The current request, situation, temporary likes and avoids, local time and playback context | Listener quotes, the host clock, playback receipts and the local player | One conversation, with a three-hour idle limit on saved directions | To carry a listening direction into a follow-up |
| Moondog's suggestions | What Moondog itself chose and queued or played, and which of those the listener later chose again | The host, from accepted receipts only, leaving out songs the listener named | Kept with the listening history | As outcome evidence; never counted as the listener's own attention |

The line between layers is the point of the design.
A play that Moondog started is not the listener's attention.
A faded interest is not a dislike.
A late-night request is not a lasting preference.
A choice the listener states is not an inference, and an inference never becomes a choice.

## Why each layer exists

### Choices must be restated and enforced, not described

In PrefEval, models followed a stated preference less than 10% of the time after about 10 turns.
A plain reminder of the preference raised one model from 13% to 99%, which beat self-critique and chain-of-thought ([PrefEval, ICLR 2025](https://arxiv.org/abs/2502.09597)).
Ramos and colleagues found that editing a natural-language profile to add a preference changed recommendations, but editing it to negate one barely moved them ([Ramos et al., 2024](https://arxiv.org/abs/2402.05810)).

Moondog includes the 30 newest active choices and the total in each turn, even immediately after a correction.
The host can look up an older choice by artist or by song title and artist.
Before playback, the host checks every active Avoid against each song's title and credited artists, including collaborations such as "A feat. B".
A listener who says "never play this again" in chat can make that choice in their own words; the host checks that the words are the listener's before it records anything.
The quote must name the artist or the title, or point to what is playing or was just named, near or far, in each supported language ("this", "that", "him", "这首", "那首", "この", "あの", "그거", "spiel das", "eso", "quella"), and one message saves at most three choices.
Articles that double as pronouns (das, la, le, lo) count only in pointing phrases such as "spiel das" or "no lo pongas", so "je n'aime pas le jazz" binds nothing.
A Latin name written straight into Chinese, Japanese or Korean text counts, as in "我不想再听Coldplay了", because a change of script ends a word, and a band can be named without its leading article.
When the gate blocks a play, the tool refuses it, and the agent tells the listener that they asked to keep it out and offers to lift the Avoid.
A saved plan is checked again when it plays, queues or is saved, and it reads each credit as the candidate check did, so "Earth, Wind & Fire" stays one artist.
A plan song avoided since the plan is left out and named under the reply, and the rest goes through; only a plan with nothing left is refused.

### Movement is the part of taste that a ranking hides

A lifetime ranking shows an artist who fell from 500 plays a year to 8 as an artist near the top.
That was the remaining known gap in the first-build quality target.
The per-artist yearly counts were already computed and then dropped.

Moondog now keeps a short yearly series for each leading artist, the first and last play, a recency-weighted activation, and a deterministic label: rising, steady, fading, returning, burst, or unknown.
The activation is ACT-R's base-level learning equation: the log of the sum over plays of age to the power -0.5.
In studies of Last.fm histories, it was the strongest single predictor of what a person plays again ([Reiter-Haas et al., 2021](https://arxiv.org/abs/2108.02138)).
It is measured from the date of the latest stored play, not from today, so an old archive does not read as one long fade.
Sparse years and aggregate library play counts give unknown, not a guess.

The labels describe plays.
They do not say why the listening changed, and they never stand for liking or dislike.

### The agent must not learn its own picks as the listener's taste

Plays that Moondog queues come back through the recent-play sync, and later through a Spotify export, as ordinary plays.
Without a mark, a heavy week of agent queues becomes "recent movement", and after enough plays it can reach the enduring reading.
OpenClaw's memory design states the general rule: a fact recalled one hundred times stays one fact ([OpenClaw memory architecture](https://docs.openclaw.ai/concepts/memory-architecture)).

Moondog keeps a ledger of what it started, written only from accepted receipts.
A song is Moondog's only when Moondog chose it.
A song the listener named in their current message or the two before it is their own choice, and it never enters the ledger.
Named means that one message names the title together with one of the song's credited artists ("play Pink Moon by Nick Drake", "放周杰伦的晴天"), or puts the title in quotes, including 「」, 『』 and 《》.
When the listener says "play that song again", the host can identify their choice by reading the playing recording in that turn and matching its ID to the accepted replay.
If the host made that track, the replay adds one to the number of times the listener asked for it again.
The rule applies song by song on every service and every path, queue batches included, so the songs a listener dictated stay theirs and Moondog's fill-ins stay Moondog's.
A mood word that happens to be a title ("a rainy day", "home", "安静") names nothing.
Saving a playlist keeps its songs in suggestion history.
Only a queue or playback request can account for a play, skip or completion.
When the playback origin is unknown, the profile attributes a play to Moondog if it matches one of those requests by track, ISRC, title and artist, or release, from one minute before the suggestion to six hours after it.
Spotify records a play when it ends, so the minute before only absorbs clock skew.
The match runs when the profile is computed, so the stored history is never rewritten and a later export is handled the same way.
A play of the same song after that window counts as the listener's own choice, and the ledger shows that suggestion as adopted.
The Music.app watcher observes a player separate from Moondog's own Apple Music queue.
Its plays count toward the listener's history even inside the six-hour window.
When a watched play began after the suggestion, it can mark adoption immediately.
Adoption is outcome evidence, not proof of liking, and it does not enter the reading as taste.
A track Moondog made on this Mac goes in the same ledger with the service moondog, the action generated.play and its own id, with no artist and no song key, so it can never claim a play of a real song.

The ledger also lets the agent see what it already suggested.
Language models repeat themselves across sessions: one study measured an effective diversity of about 0.2 to 0.3 across five samples for strong general models ([WeMusic-Agent, 2025](https://arxiv.org/abs/2512.16108)).

### Curation is a mix, and the listener should see it

Most listening is repetition.
In a Spotify experiment with 15 million users, moving a session from no discovery to about 10% discovery kept satisfaction, while much more cost it ("Algorithmic balancing of familiarity, similarity and discovery in music recommendations", Spotify, CIKM 2021).
People also tend to pick familiar music more than their stated wish for novelty predicts, more so when busy.
Studies of calibrated recommendation found that people seldom notice a balanced list unless the system says so.

So the host classifies each queued or planned song from the listener's own plays: one they know well, one back after a while, one they have heard before, a new song from an artist they know, or new to them.
It writes the blend in one plain line under the receipt, for example "The mix: 4 you know well, 2 back after a while, 6 new to you."
The line appears under Spotify queues and plans, and under Apple Music and NetEase plays of more than one song.
Imported listening history groups versions of the same song, including remasters.
A confirmed full play of a host pick also counts as heard, even before a history import.
The host matches the recording by provider ID or ISRC where possible and otherwise uses its full title and primary artist.
It leaves completed recordings out of a request for unheard music and can include them on an ordinary request.
A queued song, a saved song, and a preview alone supply no evidence of a full listen.
The host's completed plays add no weight to the listener's own artist or song rankings.
The model still chooses the songs; the host makes the blend visible and true.

### The moment shapes a request without becoming taste

A listener can ask for quiet music for work and follow up with “another” in the terminal or the desktop app.
Both clients read the current conversation's listening directions, in the listener's own words.
The local day and hour can shape an open request.
A completed turn keeps the directions for three hours from when the listener spoke.
If a reply stops partway, the provisional directions from that turn fall away.
Playback already acknowledged by the player keeps its receipt for the same three-hour window.
Reopening the conversation on either client recovers the unexpired moment and receipt.
Opening a new conversation or branch starts a fresh moment, and rewinding restores the earlier turn's unexpired directions.
The listener can still read the original exchange in the conversation history.

The host reports the last confirmed playback action as a service, an action and a track count.
The local player also supplies its current selection and the next ten songs.
A question about a remote queue needs a fresh read from that service.

### The context is engineered for attention and cost

The trusted context goes in front of the history on every model request, including each step of a tool loop.
If it changes between steps, a provider's prompt cache cannot reuse the history after it ([Manus, context engineering](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)).
A millisecond timestamp in that context changed it on every step.
The context is now byte-stable within a turn unless the state really changed, the clock changes at most once an hour, and recalled conversation turns are clipped instead of carrying replies of up to 20,000 characters.

The runtime also builds the playback instructions from the tools available for this request.
When the listener switches services during a reply, the next model request gets the new tools and their instructions together.
A connected Spotify account still offers its library and playlist tools when another service plays the music.
An Apple Music or NetEase session with no Spotify connection omits the Spotify instructions.
Apple Music appends a conversational queue request after the existing selection, including when it is paused.
An idle local player starts the selection.
The desktop confirms the addition before the host reports which recordings entered the queue.

## What the layers cannot know

The dark side of the moon applies to every layer.

- The reading and the movement see stored plays, saves, and choices; they cannot see why a person listened or what the music meant.
- Recent attention covers only the sources that were imported or connected; a gap in the records is unknown, not silence.
- Music app plays are kept only while the room is open on this Mac; Apple Music on a phone, or a Mac while Moondog is closed, leaves no record.
- Spotify's own four-week ranking of top artists includes plays Moondog started; the ledger cannot take them out, so only the stored plays count Moondog's plays apart.
- Movement labels describe yearly plays as of the latest stored listening, which can be long before today; the movement note carries that date, and recent attention says what is happening now.
- Moondog's suggestions are matched by track identity and time; a song that the listener chose themselves outside Moondog, inside the window, can be counted as Moondog's, and the code records how each match was made.
- A title alone with no artist and no quotes ("play Pink Moon") is not a name, so that song counts as Moondog's pick; requiring the artist or quotes is what keeps mood words from claiming Moondog's picks for the listener.
- The mix line counts plays, not love; from stored plays, "you know well" means at least three of the listener's own plays, one of them within a year of the latest, and that is the most it claims.
- In Apple Music sessions, "you know well" can also come from a library play count of three or more; that count has no dates and can include plays Moondog started, so it makes no claim about recency.
- On Spotify, an album or a playlist context, and a single song that Moondog starts inside its album, go on to play songs that the Avoid gate never sees; the gate checks only the songs Moondog sends and the album's own artists.
- A Like or Avoid from chat is saved when the agent records it, so it stays in force when the listener cancels the turn; a cancelled or interrupted turn still shows the host's line.
- The clock is the host's local time; it does not know where the listener is.

## What shipped on 2026-10-25

- The saved reading and every active choice stay in the agent's context after a correction, with the choices made since the reading listed apart and marked as winning.
- One Avoid gate checks every song Moondog sends: Spotify songs, queue adds, plan plays and playlist writes, Apple Music previews and songs, NetEase, similar-artist queues, and external candidate sets. It matches each credited artist, and a blocked play returns a refusal the agent explains. A plan leaves out a song avoided since it was made, names it, and sends the rest. Songs that a Spotify album or playlist context goes on to play are not checked.
- The agent can record a Like or an Avoid from the listener's own words in chat, with an exact-quote check that the quote names the artist or title, also inside Chinese, Japanese or Korean text and without a band's article, or points to what is playing or was just named in any supported language, at most three a message. The profile, the gate, and the context see it at once, and the host confirms it in its own line.
- Apple Music candidate sets from storefronts other than the United States are accepted.
- Artist rows carry first play, a yearly series, activation, and a trajectory label; the builder gets a movement section, the checker treats a faded interest called current as a material problem, and saved readings rebuild once.
- The agent can explore artists by trajectory and sees a compact movement view in the profile summary, with its reference date.
- A suggestions ledger records accepted queues, plays, and playlist writes of songs Moondog chose, on every service; a song the listener named by title and artist, or by a quoted title, in the current or two previous messages stays theirs, song by song, queue batches included. Moondog-started plays are counted apart from the listener's own attention, and adopted suggestions are marked.
- Discovery results say when a song was suggested before, queue batches skip a remaster of a song already queued, and Spotify queue and plan receipts and Apple Music and NetEase plays of more than one song carry a one-line mix.
- The trusted context is stable within a turn, has a listener clock, clips recalled turns, keeps saved facts in view, and recalls memories by whole words.
- The system prompt has a short curation craft section: start from an anchor the listener knows, shape an open set as a mix, let movement guide the choice, give a reason for each pick in a plan and name one or two highlights in a queue, and offer fewer songs in a queue or an open pick when the candidates do not fit. A playlist with a stated size keeps its size, or the agent asks before planning fewer.

The exact behavior and its tests are in the commits that introduced it.

### Evidence

A live run on 2026-10-25 used DeepSeek Flash on a fictional listener with ten years of history and planted traits.
The fresh build named the steady core, a faded former favourite, a returning artist, a one-year burst, and a rising artist.
It kept the plays Moondog started apart from the listener's own and named the two adoptions among them.
It invented no preferences.
One fictional listener and one model is not proof of stable quality.

## Next slices

These are the next steps in order of leverage.

1. **Playback evaluations.** Cover each service-specific incident with a playback scenario before simplifying its remaining instructions.
2. **Outcome signals.**
   The desktop follows Moondog's picks on Spotify and full-song Apple Music.
   Spotify and the Mac Music app report a playhead intermittently.
   Moondog compares that progress with elapsed time and the next recording's starting position to recognize a natural end between reads.
   A seek near the end or closing the room early cannot establish a completion.
   For a Spotify pick, the matching request must precede the observed play, and each suggestion can count once.
   If Spotify reports a different recording ID or leaves two queued copies indistinguishable, the outcome stays unknown.
   The terminal and desktop both use the NetEase player's existing local state reads to follow the exact queue entry Moondog suggested.
   For NetEase and full-song Apple Music, a verified end counts as a completion.
   Moving to another song after at least two seconds and before 30 seconds of measured playback counts as a skip.
   Moving on later counts as a partial listen.
   For NetEase, stopping playback or switching music services leaves the outcome unknown.
   Pausing, seeking and playing a preview do not establish a full-song outcome.
   The listener's own Music app plays go into their listening history, and tracks Moondog makes have their own player records. [Music decentralization](MUSIC_DECENTRALIZATION.md)
   Terminal Spotify reads happen on request.
3. **An open descriptor layer.** MusicBrainz artist tags cover about 92% of popular artists, and Wikidata links almost all MusicBrainz genres to a CC0 parent-genre and origin graph. Release-group dates give the era of the music, apart from the year it was played. Each descriptor needs its coverage, level, and license, and lookups of a listener's history need opt-in.
4. **A taste eval.** Fictional listeners with planted traits (an enduring core, a faded love, a saved but unplayed tail, a recent burst, Avoids on collaborations, agent-started plays) and deterministic checks on what the model receives, then one binary judge per material failure, calibrated by the owner.

## Owner decisions

- **Listening conversations and memory.** Decided on 2026-11-29: the narrower line. A Spotify read still marks the conversation as transient, but memory now keeps the listener's own words and a host line with counts of what Moondog sent to Spotify in place of each reply. The replies and Spotify's metadata stay out of memory, recall and reflection. Spotify's developer policy forbids ingesting Spotify content, which its terms define to include metadata, into an AI model ([Spotify Developer Policy](https://developer.spotify.com/policy)).
- **Spotify-verified tracks as playlist candidates.** This would remove a lossy detour through Apple and ListenBrainz search for Spotify playlists, but it puts more Spotify metadata in the model's context. It waits for the same decision.
