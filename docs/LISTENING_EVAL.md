# Listening sessions

Start with what the listener wants and what the player actually does.
The same words can support several good responses.
A listener who wanted to hear something different can still have received a reasonable reply given what they said.

## Run a session

Use the Node version and dependencies in the [README](../README.md).
These runs spend model credits.
The default is one fictional listener and one opening, using DeepSeek Flash with medium host effort.
Set `MOONDOG_PROVIDER`, `MOONDOG_MODEL` and `MOONDOG_EFFORT` to select another configured model.
All roles share that model with separate message histories.
The listener and reviewers use its lowest supported reasoning setting.

```sh
node scripts/eval-listening.mjs --only producer-album --out outputs/one
node scripts/report-listening.mjs outputs/one > outputs/one/report.md
```

The full run pairs each of ten listeners with each of five openings.
The names, private bios and initial queues live in [listening-session.mjs](../src/evaluation/listening-session.mjs).
Use a fresh folder for every code or model change.
The runner keeps completed files when resuming the same run.
The offline report reads existing files without using model credits.

```sh
node scripts/eval-listening.mjs --all --steps 8 --parallel 3 --interludes --out outputs/round
node scripts/report-listening.mjs outputs/round > outputs/round/report.md
```

The step limit bounds the cost of a run.
The listener can leave earlier.
Record the commit alongside the run before comparing revisions.
Compare the same openings and inspect the actual trajectory of each run, since listeners can take different actions.

## What each role can see

1. A listener sees a private bio, prior goals, public conversation and simulated player.
   It chooses a public message, a manual action, silence or departure.
   The clock advances by the requested time before that action.
2. Only public messages go through the regular Pi agent and its Spotify tools.
   The tools use a simulated Web API.
   The application has no imported history, personal memory or real player.
   The model sees the player's live state through its available tools.
3. With `--interludes`, a separate experimental host call can speak or stay silent after a wait or manual control.
   It receives public events, has no tools and cannot change playback.
   Its spoken words become part of the conversation.
   The desktop app does not run this experiment.
4. The decision reviewer sees only the public timeline through the current event plus that turn's tool and player diagnostics.
   It cannot see private goals or future events.
5. A fresh experience reviewer sees the completed public timeline and the goals recorded at each event.
   It does not see the decision reviews.
   A session ending before any host decision remains unobserved in the report.

## How to use the results

Keep [task checks](../scripts/eval-spotify-playback.mjs) and `npm test` alongside these sessions.
Verify direct requests against state changes and receipts.
Check jumps in playback, unsuccessful writes, unsupported simulator routes and what the host told the listener.
A rewind can be exactly what someone asked for.
A successful write can still be the wrong action.

Read the transcript before accepting a reviewer flag.
Compare the decision and the outcome separately.
The reviewer can misattribute a listener action to the host or flag one early error repeatedly.
Treat disagreements as material for human review.
The report has no target novelty, speaking frequency, preferred tool sequence or overall pass score.

The catalog is small, durations and service behavior are simulated, and no role receives audio.
The runner cannot establish whether a record sounds good or whether a real person was satisfied.
The listener can spend a whole session without sending a message.
Record how many sessions actually exercised the production agent.
Keep private reports under ignored `outputs/` and use fictional fixtures for regression tests.
