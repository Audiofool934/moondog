# Moondog runtime and server: phases 1 to 3

**Build spec** · Phases 1 to 3 are implemented · `MOONDOG_SERVER=off` turns the server off for one release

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
| 4 | Pending approvals stay in memory for up to 30 minutes, and end when their window or terminal closes. | An old approval should not come back to life after a restart. |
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
This section describes the server as phase 3 left it.

| File | What it does |
| --- | --- |
| [`protocol.mjs`](../src/runtime/server/protocol.mjs) | Where client and server meet, framing, and the variables a client may send |
| [`client-environment.mjs`](../src/runtime/server/client-environment.mjs) | What a client's environment gives its own room |
| [`runtime-server.mjs`](../src/runtime/server/runtime-server.mjs) | Carries messages between clients and their rooms, and decides when to leave |
| [`room-host.mjs`](../src/runtime/server/room-host.mjs) | Runs a desktop window's, an iPhone's or a terminal's room for a client |
| [`phone-client.mjs`](../src/runtime/server/phone-client.mjs) | What the iPhone's room says of itself: its songs play on the phone, through Apple Music |
| [`runtime-client.mjs`](../src/runtime/server/runtime-client.mjs) | Connects, starts a server when there is none, and recovers from a lost connection |
| [`start-server.mjs`](../src/runtime/server/start-server.mjs) | Starts the server as its own process, or through `launchd` with the Mac app |
| [`serve-command.mjs`](../src/surfaces/cli/serve-command.mjs) | `moondog serve` |

### Process

`scripts/moondog.mjs serve` starts the runtime and listens.
Clients start it on demand, detached from themselves, with its output going to `server.log` in the state directory.
The log names an error by its kind, its code and where it happened, never by its message, which could quote a conversation or a song.
On Linux it first closes the window's sockets and storage, which Electron passes on to what it starts. Otherwise the app could not open again beside its own server.

One server serves one pair of state and config directories.
It exits 60 seconds after the last client leaves, once no room is left. A room whose client left stays until its reply ends.
`moondog serve --stop` lets running replies end, `--stop --now` interrupts them, and `--status` describes the server.
Either one closes the windows and terminals that are open.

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
{ "id": 1, "method": "hello", "params": { "protocol": 2, "version": "0.4.0", "client": "terminal", "state": "/…/state", "config": "/…/config" } }
{ "id": 2, "method": "room.open", "params": { "kind": "terminal", "cwd": "/…", "columns": 100, "rows": 30, "environment": { "TERM": "xterm-256color" }, "resume": null } }
{ "room": { "type": "input", "data": "h" } }
{ "room": { "type": "write", "data": "…" } }
```

| Message | What it is |
| --- | --- |
| `hello`, `server.status`, `server.stop` | The same in every protocol |
| `room.open` | Opens this connection's one room. `resume` is the conversation to show instead of a new one. |
| `command.run` | Runs a one-shot command and answers with its output and exit code |
| `room`, from the client | For a terminal: keys and size. For the desktop: what the page sends, and `quit` or `focus` from the app. |
| `room`, from the server | For a terminal: what to draw. For the desktop: what the page receives. `session` names the conversation shown, and `exit` ends the room. |

- Nothing is replayed. A client whose connection is lost opens its room again, and the room draws the saved conversation.
- A client more than 64 MB behind has stopped reading. It is disconnected, and opens its room again when it is back. A slow client never slows a reply.
- One message is limited to 64 MB, which leaves room for images.
- The desktop needs a server of its own version, because what passes between the page and its room is not a protocol. A terminal needs only the same protocol number.

### Versions

`hello` with a different protocol number is refused, with both versions in the answer.
The framing, `hello`, `server.status`, and `server.stop` stay the same in every protocol, so any client can replace any server.

- **Newer client, older server:** the client asks the server to drain, waits, and starts its own. If a reply is running, it says so and offers to wait or stop it.
- **Older client, newer server:** the client says which version is running and how to update.
- **An iPhone's host, any server:** it uses the server that is there, whatever its version, and never replaces it. A server that doesn't answer `hello` with `phones: true` is too old for it.
- **A server that is ending:** a client that arrives meanwhile says what it waits for. After a minute it has the replies stopped and saved, because one whose model never answers would keep Moondog closed.
- **A server that does not answer** and uses no processor time for 15 seconds has stopped. The client ends that process, after checking that it is a Moondog server, and starts another. One that is busy, such as with saving a very large import, is waited for, up to 5 minutes. The terminal and the window both say what they wait for.

A room that drains takes no new messages.
The desktop puts such a message back in the composer, with its pictures and its place in the Library, and they are still there in the next server.

### Environment

Today each client [passes its own environment](https://github.com/Audiofool934/moondog/blob/8b43839/app/main.mjs#L95) to its core.
With a shared server, the first client to start would decide for the other. So:

| Setting | Rule |
| --- | --- |
| State and config directories | Part of the server's identity. A different pair is a different server. |
| `PATH` | Read from the login shell by the server, as the desktop does now. |
| Language, terminal features | Sent with the room, and used for that room only. |
| `MOONDOG_PROVIDER`, `MOONDOG_MODEL`, `MOONDOG_EFFORT` | Sent with the room, and used for that room only. |
| Provider and web search keys set as environment variables | Sent with the room, held in memory while it is open, and never saved or logged. |
| Other `MOONDOG_*` settings | Sent with the room. What all rooms share, such as Stable Audio's folder, follows the settings the server started with. `serve --status` lists their names, without values. |
| Region | The desktop reads it from the Mac, and it then applies to every room. |

The server deletes the model and key variables from its own environment before it builds anything.
The terminal library keeps its settings for the whole process, so each terminal's room puts its own in place before it draws or reads a key.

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
An app replaced by hand used to leave a server that said Music was not allowed, although the permission was on. Such a server now hands over to a new one.
After the server ends, its stopped `launchd` job stays until the next logout, and its job file stays in the state directory.

The two clients on the server were checked the same day, with the same kind of app:

| Question | Result |
| --- | --- |
| Do both clients share a reply? | Yes. It grew in both, at most one word apart, and each could stop the other's. |
| Does quitting leave the reply running? | Yes. The app was gone in about a second and the reply was saved whole. |
| Do they come back after the server is killed? | Yes, three times out of three, in 1.4 to 4.9 seconds, with the text once and nothing asked again. |
| Do previews and local files play? | Yes, a preview in the app, and a local song in the app and in the terminal. |
| Does an app replaced by hand mid-reply hand over? | Yes. The reply arrived whole, and both clients went on in a new server. Music could be read before and after, so the run could not show the hand-over curing a refusal. |
| Does the server read a protected folder, such as Downloads? | macOS asks in Moondog's name. The app kept answering while the question waited. |

Not tested: Music while it is paused or playing, a Mac that never gave permission, logging out, a real update install, and a signed build of the server.

### Who starts the server on a Mac

Decided on 2026-12-26. Starting through `launchd` is built and checked on a Mac.
The plan also had the terminal pass its Music app reads to a server that npm started. That was dropped: such a server asks macOS for permission as the terminal did before, so nothing is worse, and the Mac app is the way to keep it.

| Installed | What starts the server | Who reads the Music app |
| --- | --- | --- |
| The Mac app, with or without npm | The app's bundled program. The desktop starts it directly, and the terminal client starts it through `launchd`. | The server |
| npm only | The terminal client starts it with Node, as on Linux | The server, with the permission macOS asks for in the terminal's name |

It fits the rest of this spec with these rules:

- **Version.** The terminal client checks that the app speaks its protocol before starting it. Otherwise a newer terminal would drain an older server and then start the same older one again. If the app is too old, the terminal says to update it and uses the npm row until then.
- **Without a desktop login**, such as over SSH, `launchd` can't take the job. The terminal then starts the server with Node.
- **Lifetime.** The `launchd` job runs once and is not kept alive, so the 60-second exit and `serve --stop` still work. It does not start at login.
- **Environment.** A `launchd` job does not get the terminal's variables. The client passes the state and config directories explicitly, and the rest follows the table above.
- **Ownership.** Nothing changes. The lock decides between a server from the app and one from npm.
- **Updating.** A server from the app does not block `moondog update`, which looks only at its own install. The desktop update has to stop it, including when the terminal started it.

[Tests](../tests/runtime/runtime-server.test.mjs) cover the connection, starting, replacing, and leaving.

## Phase 3: the real profile

**Implemented** for macOS and Linux, and on by default.
For one release, `MOONDOG_SERVER=off` keeps a terminal or the desktop on its own, as before.
Windows does not use the server yet.

### The rooms move, not the calls

The plan was to turn each of about 90 members of the application object into a request.
Instead the rooms themselves run in the server, unchanged, and the clients only draw:

- The desktop's page already spoke to its room over a message port. Those messages now cross the socket, through [`server-core.mjs`](../app/server-core.mjs).
- The terminal's room draws on [a terminal that is somewhere else](../src/surfaces/cli/remote-terminal.mjs), and [the client](../src/surfaces/cli/terminal-client.mjs) owns the real one, as `tmux` does.

So there is one version of each feature, new ones work in both modes, and the fallback is the same room in the client's own process.
A terminal also opens faster, because it loads almost nothing itself.

An error that nothing in the server waits for, such as an answer that comes after its room closed, goes to the log and ends nobody's room.
Fifty of them in ten seconds end the server, and the clients open their rooms in the next one.

Each room keeps its own conversations, agents, player, and view of the memory store.
A [directory of running replies](../src/runtime/reply-directory.mjs) lets a room follow a reply another one asked for, word by word, and stop it.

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
It works the same on macOS.

When an older Moondog is open, a new client runs without the server beside it, as before.
With `MOONDOG_SERVER=off`, a client first stops a server that nobody uses. One in use stays, and the client says so and ends.
A client also runs that way when no server starts, so a fault in the server never leaves the listener without Moondog.
This cannot open the memory twice, because the lock still refuses whichever comes second.
Under `launchd`, the client reads from `launchctl print` whether the server found the memory in use.
A server writes its process ID to `server.pid` as soon as it has the memory.
One that is refused looks there, so its exit code says whether to wait for another server (76) or to open beside an older Moondog (75).
When the server is running, an older client is refused. Its message cannot be improved, so the release notes have to explain it.

A beta.12 profile was moved to the server and back: every row was unchanged, new ones were added, and beta.12 opened it afterwards.

The last row matters for the other stores.
The [history store](https://github.com/Audiofool934/moondog/blob/8b43839/src/profile/listening-history-store.mjs#L3741) is opened again for each import, sync, and Music app play, so it cannot be locked this way without first sharing one connection.
It does not need to be: its writers use short transactions, and older one-shot imports can keep running beside the server as they do now.

### Who writes what

| Data | Writers today | With the server |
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
Otherwise `ask` starts it, and the short ones open the memory in their own process, as before.

Background upkeep, which syncs recent plays, reflects on finished conversations, and rebuilds the profile, runs once in the server instead of once in each client.
It does not keep the server alive.

### Players

Previews, Apple Music songs, and generated tracks play in the desktop window or through the terminal's player.
The desktop's are reached over the client's connection, by the same [player bridge](../app/preview-player.mjs). The terminal's player is a program the server starts for that room.

- A run uses the player of the client that sent it.
- When that client leaves, its music stops, and the tools that need a player are no longer ready. Sound never moves to another client by itself.
- Music app reads follow [who starts the server](#who-starts-the-server-on-a-mac).
- Spotify and NetEase playback do not need a client, so a run can still control them.

### Quitting and updating

- **Quit** lets go of the room. A running reply goes on, and the terminal says so. Another window or terminal can stop it.
- **`moondog update`** [refuses](https://github.com/Audiofool934/moondog/blob/8b43839/src/core/application-update.mjs#L202) while another Moondog process from that install is running, which would include the server. It first asks an idle server to stop, and so does `data reset`. One with a client or a reply is left alone, and the update is refused as before.
- **A desktop update** replaces the files that any server from the app runs from, even one the terminal started. The app interrupts and stops that server before it installs. A reply this cuts off is saved with a note that it did not finish. Open terminals wait up to 45 seconds for the new one.
- **Files replaced any other way**, such as an app dragged over the old one. The server sees that its own launcher is another file. When a client comes or goes and no reply, command, music, taste build, or music setup would be cut off, it hands its clients to the next server.
- **The socket is cleaned away**, as macOS does with old files in `/tmp`. The server looks every 4 seconds and makes another. Its clients stay connected.
- **The state directory is deleted or put back from a copy** while the server runs. The server hands its clients to a new one on the files that are there now.
- **Logging out or shutting down** interrupts the run and saves it, within the time the system allows.
- **A crash of the server** takes the rooms with it. The clients start another one and open the same conversation, with the saved text marked interrupted. The desktop's page loads again, so its music stops. Pictures not sent yet stay in its composer.

Tests of [shared rooms](../tests/runtime/server-rooms.test.mjs) and of [restarts](../tests/runtime/server-rooms-restart.test.mjs) run real servers with both kinds of client, temporary state, and a made-up model:

- A reply asked for in the terminal grows in the desktop at the same time, and either stops it.
- A reply outlives the terminal and the window that asked for it, and is saved whole.
- Killing the server mid-reply brings both clients back to the same conversation, with the text once and nothing asked again.
- Two terminals with different colours, models, and keys keep their own.
- A one-shot command gives the same answer with and without a server.

Still to do:

- Try a real update install and a signed build on a Mac. On Linux, an AppImage was updated from a local feed while a terminal's reply ran: the terminal came back to its conversation in the new version's server, with the text saved and marked unfinished.
- One release after it became the default, remove the fallback, cross-process polling, and `conversation_writers`.

## Owner decisions

The project owner decided these on 2026-12-26.
They settle how phases 2 and 3 work, not whether to start them. Starting phase 2 was agreed later that day.

1. **Quitting lets a running reply finish in the background.** Moondog stays alive for a short time after Quit and keeps using the model. Stop still stops the reply.
2. **Provider keys from a terminal's environment go to the server with each message.** They are held in memory for that run, and never saved or logged. Phase 3 sends them once, when the terminal opens, and holds them in memory until it closes.
3. **The in-process fallback is kept for one release only.**
4. **When the Mac app is installed, the terminal client starts the server from the app's own program.** The app has to be recent enough to speak the terminal's protocol. See [who starts the server](#who-starts-the-server-on-a-mac).
