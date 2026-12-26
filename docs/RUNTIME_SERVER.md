# Moondog runtime and server: phases 1 to 3

**Build spec** · Phases 1 and 2 are implemented · Phase 3 is not started, and starting it is not agreed

Links to line numbers point at [0.4.0-beta.12](https://github.com/Audiofool934/moondog/tree/8b43839), the code this was written against.

A listener asks Moondog to build a set for the evening, quits the desktop app, and opens the terminal halfway through the reply.
The terminal should show the same conversation, the text so far, and the same running reply, with a Cancel that works.

This spec covers the work that makes that true on one computer.
Devices, remote access, mobile playback, durable jobs, and radio programs are in the [vision note](RUNTIME_SERVER_VISION.md), and nothing here depends on them.

## The problem in beta.12

The desktop and the terminal share code and files, but each builds its own applications and agents.

- The [launcher](https://github.com/Audiofool934/moondog/blob/8b43839/scripts/moondog.mjs#L943) builds every service inside the process that ran it, and the desktop runs that same launcher in an Electron [utility process](https://github.com/Audiofool934/moondog/blob/8b43839/app/main.mjs#L268).
- The [window room](https://github.com/Audiofool934/moondog/blob/8b43839/app/window-room.mjs#L85) owns its conversations, their agents, and the messages waiting behind a reply. Quitting [aborts running replies](https://github.com/Audiofool934/moondog/blob/8b43839/app/window-room.mjs#L1990).
- A second process sees a partial reply because the first one saves it to SQLite up to four times a second and the second one [polls](https://github.com/Audiofool934/moondog/blob/8b43839/app/window-room.mjs#L179). It cannot stop the reply.
- The terminal saves its waiting messages with the conversation. The desktop keeps its own only in memory, with their images and Library references.

## Outcome and scope

After phase 3:

1. Quitting either client leaves a running reply running.
2. Either client can cancel a reply or withdraw a waiting message, whichever client sent it.
3. A message that was accepted survives a crash and is never sent twice.
4. Only one process writes conversations and memory at a time, including against older versions.

Out of scope: playback after its player has quit, control of one client's player from another, conversations across computers, and new jobs or programs.

The terminal client ships for macOS and Linux only, through npm.
On Windows the desktop is the only client, so it keeps the runtime inside its own process and gets no server in phase 3.

## Decisions

| # | Decision | Why |
| --- | --- | --- |
| 1 | One runtime owns live sessions, runs, and waiting inputs. The clients own navigation, focus, and layout. | This is the state that has to outlive a client. |
| 2 | SQLite's own exclusive lock on `memory.sqlite` decides who the owner is. | It also shuts out older versions, and the system releases it after a crash. See [Ownership](#ownership-and-older-versions). |
| 3 | A run ends when the reply ends. There is no `waiting` state. | An approval arrives as a later message, which is its own run. |
| 4 | Pending approvals stay in memory, and hold their session and the server open for up to 30 minutes. | An old approval should not come back to life after a restart. |
| 5 | After an interruption, every waiting input is held until the listener acts. | The terminal already restores its queue paused. In the desktop, sending a new message is that act: held inputs follow once its reply ends. |
| 6 | Reconnecting always loads a fresh snapshot. There is no replay buffer. | One recovery path to build and test. |
| 7 | Players stay in the clients. | Closing the Mac window already only hides it, so its sound continues. |
| 8 | Client and server must speak the same protocol version. | npm and the desktop release from one tag, so a mismatch is short. |

## Runtime contract

[`src/runtime/listener-runtime.mjs`](../src/runtime/listener-runtime.mjs) exports `createListenerRuntime(options)`.
The table is the part a server would expose. The module also has calls for a client in the same process, such as `next` and `putBack` for the terminal's queue.
It has no knowledge of sockets, Electron, or terminals, and it runs in a test with a fake agent.
Pi stays behind `src/runtime/pi/`, and domain rules stay in `src/core/`.

| Call | Result |
| --- | --- |
| `submit({ sessionId, commandId, text, images, extras })` | `{ runId, state }` once the input is saved |
| `cancel({ runId })` | `cancelling`, or `ended`. Cancelling a finished run changes nothing. |
| `withdraw({ runId })` | The input, so the client can put it back in the composer, or null when it already began |
| `resume({ sessionId })` | Releases held inputs |
| `snapshot({ sessionId })` | The conversation, its runs, held inputs, any pending approval, and `seq` |
| `subscribe({ sessionId }, listener)` | Events numbered from that session's `seq` |
| `close({ mode })` | `drain` waits for the active runs, `interrupt` stops and saves them |

### Runs

```text
queued -> running -> completed | cancelled | failed | interrupted
   |
   +-> withdrawn
held -> queued (resume) | withdrawn
```

- A session has one active run. Other sessions run beside it, up to today's limit of four.
- The run ID is chosen at acceptance and becomes the conversation's `entry_id` when the run starts, so there is one ID from Send to history.
- `cancelled` is stored as today's `aborted` outcome.
- Cancel names a run ID. A late click cannot stop the next reply.
- Cancel stops further work. It does not undo what a tool already did, and the reply keeps its receipts.
- If a run fails, the inputs behind it wait until the listener's next reply ends, as in beta.12.
- With no client attached, the active run finishes and no waiting input starts. The next one starts when a client opens that session.

### Saved inputs

`memory.sqlite` has one more table, [`session_inputs`](../src/memory/local-memory-store.mjs).
Each row has the run ID, the session, the command ID, its position, its text and extras, the process holding it, and a state:

```text
queued | held -> starting -> started
   any of these three -> withdrawn
```

- `submit` commits the row before it answers. The same `commandId` with the same input returns the first answer. With a different input it is refused. Clients use random IDs.
- `kind` separates messages from the terminal's slash commands. The desktop has none, so it leaves those rows for the terminal.
- `extras_json` holds the Library reference, album picks, and profile seed that the desktop queue carries today.
- Image bytes stay in memory. After a crash an input that had images waits to be taken back, holds up no other input, and keeps the images' names. Both clients mark it, and say so again when it is taken back.
- A run first claims its row as `starting`. The row becomes `started` in the same transaction that creates the conversation entry, and only if it is still `starting`. Two processes cannot both send it.
- `pid` names the process holding the input, as `conversation_writers` does for replies. When that process is gone, its unsent inputs become held under the process that opens the session.
- Rows that are `started` or `withdrawn` are deleted after 24 hours, which is the retry window.
- Messages an older terminal left in `queued_json` are moved into this table, held, when a terminal opens the session.
- The schema version stays at 3, as the store already does for additive tables, so going back to beta.12 still works. That version will not show inputs saved here.

### Pending approvals

Playlist plans, playlist edits, and Spotify removals that wait for a yes live [in the application object](https://github.com/Audiofool934/moondog/blob/8b43839/src/core/moondog-application.mjs#L411).
Opening, following, or unloading a session dropped them in beta.12.
Link previews are kept there too, but opening a session does not drop them.

- One session has one application, so either client can give the approval.
- A session with a pending approval is not unloaded for 30 minutes after its last activity. An idle session without one can be unloaded at any time. When all four places hold one, the session used longest ago gives way.
- The snapshot says which kind of approval is pending, and `approval.expired` is sent when one is dropped.
- After a crash or an explicit stop, the approval is gone and the client says so. The listener asks again.

## Phase 1: one runtime inside each client

**Implemented.** There is no new process.
The listener should notice two things: the desktop's waiting messages survive a crash, and a pending approval survives opening another conversation there.

- [`createListenerServices`](../src/runtime/listener-services.mjs) builds what the launcher's `main()` built, and one `close()` ends it in the same order. It still reads this process's own environment; [Environment](#environment) covers what a server needs.
- [`createListenerRuntime`](../src/runtime/listener-runtime.mjs) has the slots, queue, prompt, and drain logic that was in the window room.
- The window room translates runtime events into its existing window messages, so the renderer did not change.
- The terminal's queue goes through the runtime. It decides itself when a queued message goes, because slash commands wait in the same queue.

Cross-process polling and `conversation_writers` stay, because two processes still exist.

[Tests](../tests/runtime/listener-runtime.test.mjs) with two in-process clients and a fake agent cover:

- Client A submits, detaches mid-reply, and client B cancels. The saved outcome is `aborted`, with the text so far.
- A cancel for a finished run does not affect the run that follows it.
- The same `commandId` sent twice makes one run.
- A crash with one active run and two waiting inputs recovers as `interrupted` with both inputs held, in order.
- An approval survives an attempt to unload its session, and either client can confirm it.

Four limits remain:

- The terminal still has one place for a conversation, so opening another one there drops a pending approval.
- After a crash the desktop does not say that a conversation's waiting messages are paused, or mark that conversation in the list. The terminal says so in the conversation.
- When an approval is dropped, neither client says so yet, as in beta.12.
- Going back to beta.12 works, but that version does not show messages saved here. They return after updating again.

Phase 1 stands on its own if phases 2 and 3 are never built.

## Phase 2: a server, on isolated state only

**Implemented**, and [checked on a Mac](#mac-checks).
The desktop and the terminal do not use it yet. That is phase 3.

| File | What it does |
| --- | --- |
| [`protocol.mjs`](../src/runtime/server/protocol.mjs) | Where client and server meet, framing, and the variables a client may send |
| [`runtime-server.mjs`](../src/runtime/server/runtime-server.mjs) | Carries requests and events between clients and one listener runtime |
| [`runtime-client.mjs`](../src/runtime/server/runtime-client.mjs) | Connects, starts a server when there is none, and recovers from a lost connection |
| [`start-server.mjs`](../src/runtime/server/start-server.mjs) | Starts the server as its own process, or through `launchd` with the Mac app |
| [`serve-command.mjs`](../src/surfaces/cli/serve-command.mjs) | `moondog serve` |

### Process

`scripts/moondog.mjs serve` starts the runtime and listens.
Clients start it on demand, detached from themselves, with its output going to `server.log` in the state directory.
Until phase 3 it refuses the default state and config directories, so it cannot touch a real profile. Set both `MOONDOG_STATE_HOME` and `MOONDOG_CONFIG_HOME` to try it.

One server serves one pair of state and config directories.
It exits 60 seconds after the last client leaves, once no run is active and no approval is pending.
`moondog serve --stop` drains it, `--stop --now` interrupts it, and `--status` describes it.
A client that is still open starts a server again after a stop, so anything that must keep it stopped has to close the clients first.

The server has no player and runs no background upkeep in this phase.

### Startup

1. The client connects to the socket. If that works, it is done.
2. Otherwise it starts a server and retries for up to 10 seconds. On a Mac, see [who starts it](#who-starts-the-server-on-a-mac).
3. The server takes ownership of `memory.sqlite`. If it cannot, it exits with code 75, and the client keeps trying the socket.
4. Only the owner removes a leftover socket file and listens.

Two clients that launch together may start two servers. One wins step 3 and both clients reach it.
If nobody can own the directory because an older Moondog is open, the client says so.

The socket is `server.sock` in the state directory, which must be mode `0700`.
Socket paths are limited to about [103 bytes on macOS and 107 on Linux](https://nodejs.org/api/net.html#identifying-paths-for-ipc-connections).
A longer path uses `/tmp/moondog-<user ID>`, named by a hash of the two directories. It is not `TMPDIR`, which can differ between a terminal and an app.
Both sides refuse a socket directory that belongs to someone else or is open to others.
The file permissions are the access check: any process running as the same user can connect, and can already read the same files.

### Protocol

One JSON object per line, in both directions.

```json
{ "id": 1, "method": "hello", "params": { "protocol": 1, "version": "0.4.0", "client": "terminal", "locale": "en", "state": "/…/state", "config": "/…/config" } }
{ "id": 2, "method": "session.submit", "params": { "commandId": "c7", "sessionId": "s2", "input": { "text": "Find an album for tonight." } } }
{ "id": 2, "result": { "runId": "r9", "state": "queued" } }
{ "event": "run.text", "sessionId": "s2", "seq": 41, "data": { "runId": "r9", "append": "Try " } }
```

| Kind | Phase 2 surface |
| --- | --- |
| Requests | `hello`, `session.open`, `session.submit`, `session.resume`, `session.close`, `run.cancel`, `run.withdraw`, `server.status`, `server.stop` |
| Events | `run.started`, `run.text`, `run.activity`, `run.retry`, `run.ended`, `inputs.changed`, `input.returned`, `session.named`, `approval.changed`, `approval.expired`, `session.resync` |

- `session.open` answers with the snapshot and subscribes in one step, so no event falls between them. Without an ID it opens the conversation last open, and with `fresh` a new one.
- A conversation does not keep its place in the server. Each request opens it again if another took the place, so a client never has to know.
- `submit` answers `running`, `queued`, `held`, or `ended`. The last two are for a command sent again.
- Text events carry either `append` or `replace`, as the window's do now.
- A client more than 1 MB behind hears nothing more until it catches up. It then gets `session.resync`, and opens the session again. A slow client never slows a run.
- Requests are limited to 64 MB, which leaves room for images.
- After a lost connection the client reconnects, opens its sessions, and sends any unanswered `submit` again with the same `commandId`. It does not repeat `run.withdraw`, whose answer carries the message.

### Versions

`hello` with a different protocol number is refused, with both versions in the answer.
The framing, `hello`, `server.status`, and `server.stop` stay the same in every protocol, so any client can replace any server.

- **Newer client, older server:** the client asks the server to drain, waits, and starts its own. If a reply is running, it says so and offers to wait or stop it.
- **Older client, newer server:** the client says which version is running and how to update.

### Environment

Today each client [passes its own environment](https://github.com/Audiofool934/moondog/blob/8b43839/app/main.mjs#L95) to its core.
With a shared server, the first client to start would decide for the other. So:

| Setting | Rule |
| --- | --- |
| State and config directories | Part of the server's identity. A different pair is a different server. |
| `PATH` | Read from the login shell by the server, as the desktop does now. |
| Reply language | Sent by each client in `hello` and used for the messages it sends, unless the listener asked for a language in words. |
| Region, terminal features | Not sent yet. Phase 3 needs them. |
| `MOONDOG_PROVIDER`, `MOONDOG_MODEL`, `MOONDOG_EFFORT` | Sent with each `submit` and used for that run only. |
| Provider keys set as environment variables | Sent with each `submit`, held in memory for that run, and never saved or logged. |
| Other `MOONDOG_*` settings | Read once at server start. `serve --status` lists their names, without values. |

The server deletes the model and key variables from its own environment before it builds anything.
A message with its own model or keys gets an agent built with them, and that agent goes when no reply needs it.
After a crash a held message no longer has them, and uses the saved model.
Web research is shared by every conversation, so in a server it uses saved sign-ins and not a key from a terminal's environment. Phase 3 has to change that or say so.

### Mac checks

Two things could have changed the plan, so they were checked early.
The check used a stand-in script, not a server, with the installed and signed 0.4.0-beta.12 app.

| Question | Result |
| --- | --- |
| Can the app's own program keep running after the app quits? | Yes. After a normal quit it ran for about 70 more seconds, until it was stopped on purpose. Its database and local connection kept working. |
| Can it still read the Music app? | Yes, under Moondog's existing permission, with no new prompt. |
| Can a server started with Node from Terminal read the Music app? | Not with Moondog's permission. macOS asks again. |
| Can the app's program read the Music app when `launchd` starts it? | Yes. |

A permission given to Terminal would probably not carry over once Terminal quits. That is inferred, not tested.

The real server was checked on 2026-12-26, on macOS 27.3.1 with Apple silicon.
It ran from an unsigned packaged app, with temporary state and a made-up model.

| Question | Result |
| --- | --- |
| Does `launchd` start the app's server? | Yes. Its parent is `launchd`. Four made-up keys in the terminal reached no file, and the job file is private. |
| Does a reply outlive its terminal? | Yes. The terminal was hung up mid-reply. The reply was saved whole, a new client read it, and the server left 60 seconds after the last client did. |
| Can the server read the Music app? | Yes, with Music stopped. Nothing was playing, so paused and playing songs were not seen. |
| Does the server survive its files being replaced? | Replies and new connections do. Reading Music does not: once the old files are deleted, macOS refuses it until the server restarts. |
| Does a newer client replace the server? | Yes, after its reply ended. The older client was then told to update. |

So the desktop has to stop the server before it installs an update.
An app replaced by hand leaves a server that says Music is not allowed until it restarts, although the permission is on.
After the server ends, its stopped `launchd` job stays until the next logout, and its job file stays in the state directory.

Not tested: Music while it is paused or playing, a Mac that never gave permission, logging out, and a signed build of the server.

### Who starts the server on a Mac

Decided on 2026-12-26. Starting through `launchd` is built and checked on a Mac. Passing Music app reads from a client is not built, because no client uses the server yet.

| Installed | What starts the server | Who reads the Music app |
| --- | --- | --- |
| The Mac app, with or without npm | The app's bundled program. The desktop starts it directly, and the terminal client starts it through `launchd`. | The server |
| npm only | The terminal client starts it with Node, as on Linux | The terminal client, which passes what it reads to the server |

It fits the rest of this spec with these rules:

- **Version.** The terminal client checks that the app speaks its protocol before starting it. Otherwise a newer terminal would drain an older server and then start the same older one again. If the app is too old, the terminal says to update it and uses the npm row until then.
- **Lifetime.** The `launchd` job runs once and is not kept alive, so the 60-second exit and `serve --stop` still work. It does not start at login.
- **Environment.** A `launchd` job does not get the terminal's variables. The client passes the state and config directories explicitly, and the rest follows the table above.
- **Ownership.** Nothing changes. The lock decides between a server from the app and one from npm.
- **Music without a reader.** In the npm row, Music app plays are not recorded once the terminal client has left. If the desktop joins a server that npm started, the desktop reads Music while it is open.
- **Updating.** A server from the app does not block `moondog update`, which looks only at its own install. The desktop update has to stop it, including when the terminal started it.

[Tests](../tests/runtime/runtime-server.test.mjs) with real server processes, temporary state, and a made-up model cover:

- Twenty simultaneous client starts give one server, and every client connects.
- Killing the server mid-reply and reconnecting shows the saved text once, marked interrupted, with waiting inputs held.
- Dropping the connection after `submit` and before its answer makes one run.
- A client that stops reading does not delay another client's text.

## Phase 3: the real profile

### Ownership and older versions

The server opens `memory.sqlite` with `PRAGMA locking_mode = EXCLUSIVE` and takes a write lock at once.
This was tried with beta.12's store on Linux with Node 22:

| Situation | Result |
| --- | --- |
| An older client is open, even idle, and the server starts | The server is refused: `database is locked` |
| The server is running and an older client starts | The older client waits 5 seconds and exits with `database is locked` |
| The server is killed with `SIGKILL` | The next owner gets the lock at once |
| A second connection in the owner's own process | Also refused |

So no lock file, process ID check, or schema change is needed to keep old and new apart, and downgrading stays possible.
Repeat the test on macOS before relying on it.

When refused, the new client says that another Moondog is open and should be closed.
An older client's message cannot be improved, so the release notes have to explain it.

The last row matters for the other stores.
The [history store](https://github.com/Audiofool934/moondog/blob/8b43839/src/profile/listening-history-store.mjs#L3741) is opened again for each import, sync, and Music app play, so it cannot be locked this way without first sharing one connection.
It does not need to be: its writers use short transactions, and older one-shot imports can keep running beside the server as they do now.

### Who writes what

| Data | Writers today | Phase 3 |
| --- | --- | --- |
| `memory.sqlite`: conversations, drafts, memory, learned skills | Both rooms, `ask`, `remember`, `forget`, `skills`, `memory reflect` | Server only |
| `library.sqlite`: Saved, playlists, folders | Both rooms | Server only |
| `listening-history.sqlite`: plays, imports, corrections, profiles | Both rooms, background upkeep, `taste --save`, `profile`, Spotify and ListenBrainz imports | The server for both rooms. One-shot commands may still write directly. |
| Apple Music projection, lyrics, and Spotify lookup cache | Imports and rooms | The server for both rooms |
| Generated tracks and Stable Audio setup | Both rooms, with their own lock | Server only |
| Sign-ins (`auth.json`) | Both rooms and `auth`, with their own lock | Unchanged |
| Settings files: models, endpoints, roles, language, music service, generation, Spotify, Last.fm | Both rooms and commands | Unchanged files. The server must notice every change, and language has no file watcher today. |
| `data reset` | One command, when nothing else is open | Stops the server first, and refuses while a run is active |
| Window size and appearance | Desktop | Unchanged |

One-shot commands that touch `memory.sqlite` use the server if it is running.
Otherwise `ask` starts it, and the short ones open the runtime in their own process, holding the same lock while they work.

Background upkeep, which syncs recent plays, reflects on finished conversations, and rebuilds the profile, runs once in the server instead of once in each client.
It does not keep the server alive.

### The size of the move

The two rooms use about 90 different members of the application object between them, 40 of them in common.
Each has to become a request, move into the client, or go away.
Because the lock is all or nothing, the clients cannot move one feature at a time on a real profile. So:

1. Move them in groups against isolated state, behind `MOONDOG_SERVER=1`: conversations, then Library, then taste and memory, then imports, then settings and generation.
2. Turn it on for real profiles in one beta, for both clients together.
3. Keep a setting for one release that runs the runtime in the client's own process, holding the same lock. The second client is then refused with an explanation.
4. After that release, remove cross-process polling, `conversation_writers`, and the `pid` column's use.

### Players

Previews, Apple Music songs, and generated tracks play in the desktop window or through the terminal's player.
The server reaches them over the client's connection, with the same calls as the [player bridge](../app/preview-player.mjs).

- A run uses the player of the client that sent it.
- If that client has left, the tool answers that no player is attached, and the reply says so. Sound never moves to another client by itself.
- Music app reads follow [who starts the server](#who-starts-the-server-on-a-mac).
- Spotify and NetEase playback do not need a client, so a run can still control them.
- Lost contact is reported as an unknown outcome. The server does not send Play again.

### Quitting and updating

- **Quit** detaches. If a reply is running, the client says it will finish in the background. Stop still stops it.
- **`moondog update`** [refuses](https://github.com/Audiofool934/moondog/blob/8b43839/src/core/application-update.mjs#L202) while another Moondog process from that install is running, which would include the server. It first asks an idle server to stop. If a reply is running, it says so and leaves it alone.
- **A desktop update** replaces the files that any server from the app runs from, even one the terminal started. The app stops that server before it installs, and waits for its exit as it does for [its core today](../app/shutdown.mjs).
- **Logging out or shutting down** interrupts the run and saves it, within the time the system allows.

**Done when** these pass on a copy of a real profile, on macOS and Linux:

- Quit the desktop mid-reply, open the terminal, cancel there, and reopen the desktop. Both show the same text and outcome.
- The same with the clients swapped.
- beta.12 and the new version refuse each other in both orders, with no lost or changed rows, and beta.12 opens the profile after the server stops.
- `moondog update` and a desktop update both work with an idle server, and neither ends a running reply without asking.
- A reply that plays a song after its client has quit says there is no player, and plays nothing elsewhere.
- Every writer in the table above has a test that runs it while the server is up.

## Owner decisions

The project owner decided these on 2026-12-26.
They settle how phases 2 and 3 work, not whether to start them. Starting phase 2 was agreed later that day.

1. **Quitting lets a running reply finish in the background.** Moondog stays alive for a short time after Quit and keeps using the model. Stop still stops the reply.
2. **Provider keys from a terminal's environment go to the server with each message.** They are held in memory for that run, and never saved or logged.
3. **The in-process fallback is kept for one release only.**
4. **When the Mac app is installed, the terminal client starts the server from the app's own program.** The app has to be recent enough to speak the terminal's protocol. See [who starts the server](#who-starts-the-server-on-a-mac).
