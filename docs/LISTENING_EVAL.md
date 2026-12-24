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

## Follow a listener for a simulated month

Use `--relationships` with a listener name such as `--only producer` or with `--all` for all ten listeners.
The following run spends model credits for five visits per listener, including arrival, departure and review calls.

```sh
node scripts/eval-listening.mjs --relationships --all --steps 8 --parallel 3 --interludes --out outputs/month
node scripts/report-listening.mjs outputs/month > outputs/month/report.md
```

The [runner](../src/evaluation/listening-relationship.mjs) samples days 1, 3, 8, 15 and 30.
Each listener remembers the earlier visits and their own reactions.
They choose their circumstances and starting player each day.
They can continue from the last state, including the queue and progress, or arrive with a different player state.
The clock advances between visits without simulating unattended playback.
Each departure includes a private reflection on whether the listener would choose this host again.
The schedule fixes the number of visits, so return intentions cannot measure retention.

The [host](../src/evaluation/listening-host.mjs) starts a fresh Pi conversation on each visit.
It reopens one temporary SQLite memory store per listener under the usual conversation and Spotify retention rules.
It receives no private biography, wishes, reactions or judgments.
The experiment runs without the background memory agent, real history imports or a real taste library.
The report records memory available before a turn.
Availability alone cannot show that a response relied on a memory.
The experimental interludes can read the same store but do not create saved turns of their own.
The runner saves each completed relationship in one JSON file and removes its temporary stores on exit.
An interrupted relationship starts again from day 1.

A separate reviewer compares events from different days without the departure ratings or other reviews.
Compare its evidence with the listener's reasons and check whether there was an opportunity for the host to learn.
If a wish stayed private, it can explain disappointment without implying an error.
The independently sampled sessions above remain useful for comparing fixed openings.

## What each role can see

1. A listener sees a private bio, prior goals, public conversation and simulated player.
   It chooses a public message, a manual action, silence or departure.
   The clock advances by the requested time before that action.
2. Only public messages go through the regular Pi agent and its Spotify tools.
   The tools use a simulated Web API.
   Independent sessions start without personal memory.
   Both modes use simulated playback and no imported history.
   The model sees the player's live state through its available tools.
3. With `--interludes`, a separate experimental host call can speak or stay silent after a wait or manual control.
   It receives public events, has no tools and cannot change playback.
   Its spoken words become part of the conversation.
   The desktop app does not run this experiment.
4. The decision reviewer sees the public timeline through the current event plus that turn's available host memory, tool and player diagnostics.
   It cannot see private goals or future events.
5. A fresh experience reviewer sees the completed public timeline and the goals recorded at each event.
   It does not see the decision reviews.
   A session ending before any host decision remains unobserved in the report.

## How to use the results

Keep [task checks](../scripts/eval-spotify-playback.mjs) and `npm test` alongside these sessions.
Verify direct requests against state changes and receipts.
Compare `beforeListener` after natural playback, `beforeHost` after listener controls and `afterHost` after the reply.
After a write attempt the report shows what would play next if left alone, or whether playback is stopped.
Check a promise to skip, play next or avoid a repeat against this projection even when the current song is right.
Later actions can change the queue before that transition happens.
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
