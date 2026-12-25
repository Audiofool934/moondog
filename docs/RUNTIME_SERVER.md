# Moondog runtime and server

**Design proposal for review** · Baseline [0.4.0-beta.12](https://github.com/Audiofool934/moondog/tree/8b43839)

A listener asks Moondog to build a set for the evening, closes the laptop app, and opens the terminal halfway through the reply.
What should the terminal find?

It should find the same conversation, the text so far, and the same running task, with a working Cancel button.
If the laptop app was also playing the music, closing it may have removed the only available player.
The task can continue even when the sound cannot.

**Give one runtime ownership of a listener's active work.**
Clients attach to that runtime and can leave independently.
Players report what actually happened on their devices.

The first milestone is local desktop and terminal continuity.
Remote access, mobile playback, and unattended radio are later proposals.
The API names below illustrate the design and are not available commands.

## What changes

Today the two clients share code and persistent data.
The [launcher](../scripts/moondog.mjs#L1011) builds applications and agent instances for the process that invoked it.
[Electron](../app/main.mjs#L272) starts a utility process and connects the [desktop host](../app/core-process.mjs) over a message port.
The [window room](../app/window-room.mjs#L85) tracks live conversations, queues inputs, and [aborts turns on shutdown](../app/window-room.mjs#L1990).
To display a reply from another process, it [polls for database changes](../app/window-room.mjs#L179) and the [memory store](../src/memory/local-memory-store.mjs#L799) checks the writer's process ID.

This lets two processes see the same partial reply.
Only the process running the turn holds its cancellation handle.
Moving that handle and the input queue into a shared runtime gives either client the same control over the turn.

## One process, three boundaries

```text
 Desktop      TUI      CLI      Future mobile client
    |          |        |                 |
    +----------+--------+-----------------+
                   commands, queries, events
                          |
   +----------------------v----------------------+
   | Server                                      |
   | connections, identity, permissions, streams  |
   |                     |                       |
   | Runtime             v                       |
   | sessions and runs    listening and programs |
   | listener data        background jobs        |
   |                     |                       |
   | Core and adapters   v                       |
   | Pi, storage, music services, device calls   |
   +----------------------+----------------------+
                          | bidirectional connection
                          v
                Authorized device player
```

The server and runtime ship together in one local process.
The same client connection can carry both user commands and requests to a device player.

- **Runtime** decides which actions can proceed, owns live work, and commits results.
  It accepts an authenticated caller context and works in a test process without sockets, Electron, a terminal, or a configured model.
  Pi runs agent turns behind an adapter.
  Browsing the library and controlling playback remain available without a model.
- **Server** discovers and authenticates connections, checks access, negotiates protocol versions, and routes calls and subscriptions.
  It hosts the runtime and translates transport failures into connection or device state.
  The existing [model gateway](../gateway/README.md) remains a separate service with no ownership of listener sessions.
- **Client** renders domain data and owns navigation, focus, scroll position, and local editing.
  Two windows can follow different sessions.
  A shared draft uses a revision check so a stale editor cannot overwrite a newer draft.
  Submitted inputs belong to the runtime.

Keep domain rules in `src/core/` and Pi integration in `src/runtime/pi/`.
Extract execution management into `src/runtime/`, wire contracts into `src/protocol/`, transport and process management into `src/server/`, and the shared JavaScript client into `src/client/`.
A native client can implement the wire contract independently.

## What stays alive

| Object | Owner and lifetime | When the last client leaves |
| --- | --- | --- |
| Listener | Runtime, one state directory per listener environment | Profile, library, memory, and preferences persist |
| Session | Runtime, until deleted | History and pending inputs persist, idle agent instances can unload |
| Run | Session, one execution of a submitted input | Continues until completion, cancellation, failure, or interruption |
| Job | Runtime, may reference its originating session | Continues under its own cancellation and recovery rules |
| Program | Runtime, bounded by the listener's instructions | Can keep planning while its authorization remains valid |
| Playback target | Player or music service | May continue, stop, or become unobservable |
| Device | Registered identity with revocable grants | Identity persists, live capabilities expire |
| Client | One connection | Subscriptions and view state are released |

### Sessions and runs

Persist an accepted input and its command receipt in one transaction before acknowledging it.
Allow one active run per session and queue additional submissions in acceptance order.
Different sessions can run concurrently within available model and hardware capacity.
A waiting run retains its place until it resumes or terminates.

```text
queued -> running <-> waiting
             |
             +-> completed | cancelled | failed | interrupted
```

Cancel by run ID so a late click cannot cancel the following turn.
Queued inputs can be withdrawn before dispatch.
A cancellation request stops further work where possible and preserves receipts for effects that already occurred.
Closing a view only detaches its subscription.

### Jobs and radio

A run can start a job, record its ID in the conversation, and finish before the job does.
An import can resume from a checkpoint.
A music generation job can publish its result back to the originating conversation.
Cancelling the originating run does not implicitly cancel a job already handed off.
Expose that job and its own cancel action to the listener.

A future radio program would retain intent, target, recent plays, upcoming tracks, and an end condition.
For a three-hour work session, the runtime can wake on a low queue, a skip, or the end time.
The agent can choose the next set on demand without holding a model request open for three hours.
If the target disappears, keep the plan and wait for an authorized player.
Do not move sound to another device without permission.

## Playback across conversations and devices

A listener can start an album in one conversation, discuss it in another, and skip a track from a third client.
All three actions refer to the same playback target.
A conversation can request playback without owning the player.

A device has a stable identity and can have several clients.
A target identifies a specific output, such as a desktop player or a Spotify Connect speaker.
One device may expose several targets and a service may expose a target without a Moondog client on it.
Start with one selected target per listener and keep queues and control ordering per target.

| Question | Source of truth |
| --- | --- |
| What did the listener request? | Runtime command receipt |
| What should play next? | Runtime plan for the target |
| What is playing now? | Latest fresh observation from the player or service |
| How much did the listener hear? | Observed progress evaluated by the [play follower](../src/core/play-follower.mjs) |

Build on the existing [player bridge](../app/preview-player.mjs) and [listening state](../src/core/listening-now.mjs).
A device advertises supported operations for the current connection.
The server can invoke only capabilities the device has granted.
A playback grant gives no general access to local files or shell commands.

### Two races the design must handle

**A slow search finishes after a manual selection.**
The agent reads target A at control revision 42 and starts searching.
The listener selects another track, advancing the revision to 43.
Serialize commands per target and check the target identity and expected revision immediately before dispatch.
Reject the stale request with the latest state so the agent can reconsider.
Ordinary progress updates do not advance this revision.
An external player can still change after dispatch, so reconcile the outcome against its next observation.

**A phone disconnects after receiving Play.**
Record the command ID, target, and dispatch before sending the request.
Distinguish acceptance, dispatch, and observed playback.
If confirmation is lost, show the last observation as stale and the outcome as unknown.
On reconnect, request fresh state and ignore reports from the previous connection generation.
Do not count unobserved time as listening or replay the command blindly.

## Protocol and recovery

Use the same domain messages over local and remote transports.
Negotiate a protocol version and optional capabilities before opening subscriptions.
Reject incompatible versions with an actionable upgrade message.
The encoding and transport library remain open.

| Interaction | Examples |
| --- | --- |
| Query | `sessions.get`, `runs.get`, `playback.get`, `devices.list`, `jobs.list` |
| Command | `sessions.submit`, `runs.cancel`, `playback.next`, `queue.append`, `jobs.cancel` |
| Event | `run.started`, `run.text.delta`, `playback.observed`, `run.completed` |
| Device request | `music.play` addressed to a granted target, with a correlated result |

For example, the desktop submits an input.

```json
{
  "id": "req_1",
  "method": "sessions.submit",
  "params": {
    "commandId": "cmd_7",
    "sessionId": "s_2",
    "input": { "text": "Find an album for tonight." }
  }
}
```

The server acknowledges durable acceptance.

```json
{ "id": "req_1", "result": { "runId": "r_9", "status": "queued" } }
```

The request ID correlates one exchange.
The command ID survives retries across connections.
Scope deduplication to a stable authenticated caller and command ID.
Return the existing receipt for the same payload and reject reuse with different parameters.
Keep receipts through the supported retry window and require reconciliation for expired or uncertain operations.
An external service can execute a request just before the server crashes.
Local deduplication alone cannot guarantee exactly-once execution there.

### Attach, resume, and fall behind

1. Subscribe to a scope such as session `s_2`.
   Capture its snapshot and cursor together and buffer subsequent events during delivery.
2. Apply events in sequence within that scope.
   The snapshot includes the active run ID, accumulated text, pending inputs, and current status.
3. On reconnect, present the scope, server generation, and last applied sequence.
   Replay the missing suffix if it remains in the buffer.
4. On a gap, expired cursor, or server restart, replace the view with a fresh snapshot.
   Bound each subscriber's backlog and resync slow readers so they cannot stall a run.

Persist conversation entries, queued inputs, job metadata, and action receipts.
Checkpoint partial replies and resumable work.
Keep transient deltas and progress in bounded memory.
A fresh snapshot must be sufficient to render current state without replaying every token.

### Restart is different from reconnect

| Before a server crash | On recovery |
| --- | --- |
| Active model turn | Preserve checkpointed text, mark interrupted, and expose retry |
| Queued follow-up | Restore order and recheck prerequisites, hold inputs that depend on an interrupted turn |
| Checkpointed import | Resume from the last committed checkpoint |
| Paid generation or external write | Query the provider when possible, surface uncertainty before any repeat |
| Playing track | Ask the player for current state before reporting playback |

## Local first, remote by choice

On first use, a client discovers the server for the selected state directory.
Use a user-restricted Unix domain socket or Windows named pipe.
Acquire an exclusive operating system lock before opening the directory for business writes.
If two clients launch at once, the losing process connects to the owner after it becomes ready.
A stale endpoint alone is insufficient evidence that the owner is gone.

Default to on-demand startup and idle shutdown.
Active runs, jobs, programs, and playback that needs supervision keep the server alive.
An explicit server stop drains or interrupts work and records the outcome before releasing the lock.
Persistent and foreground modes support a home host and development respectively.

Remote access is opt-in.
A first implementation could use authenticated WebSockets over TLS on a private network.
Pair devices explicitly, scope and revoke grants, and recheck access on reconnect.
Keep provider credentials with the adapter that needs them.
A remote client receives authorized domain data, never a database mount or a copy of every provider token.
Choosing a remote host attaches to that host's listener environment.
It does not merge two independent libraries or provide offline multi-writer sync.

## Migration and acceptance tests

| Phase | Change | Proof before moving on |
| --- | --- | --- |
| 1 | Extract session and run ownership from the launcher and desktop host | Two in-process clients observe one run, either can cancel it after the other detaches |
| 2 | Add local server discovery, protocol, and subscriptions against isolated state | Simultaneous launches yield one writer, reconnect restores a partial reply without duplication |
| 3 | Move desktop and terminal business writes behind the same server | Quit desktop mid-turn, resume in TUI, cancel there, reopen desktop and see the same terminal outcome |
| 4 | Extract device capabilities and playback targets | A stale agent request cannot replace a manual choice, a lost acknowledgement cannot trigger a second skip |
| 5 | Add optional remote access and native mobile playback | A paired phone can play, reconnect, and report state, a revoked device cannot reconnect |
| 6 | Add durable jobs and bounded radio programs | A program survives UI exit and stops at the requested time without an open model call |

Keep existing data paths and migration fixtures.
Before enabling the shared writer on real profiles, define how to detect and exclude older direct-writing clients that do not honor the new lock.
Until that transition is safe, exercise the new server against isolated state.
Remove the cross-process polling and writer coordination only after both clients use the server.

## Questions for review

1. Is a single writer per listener directory the right compatibility boundary, and how should an older CLI behave during a desktop upgrade?
2. When a turn is interrupted, which queued follow-ups can safely proceed without a fresh listener decision?
3. Which player observations should invalidate a pending agent action, especially when playback changes outside Moondog?
4. Should the first release keep audio in the desktop client or provide a separate local player so closing the window can preserve sound?
5. What is the smallest protocol surface that proves desktop and terminal continuity before committing to a mobile API?
