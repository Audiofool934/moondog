# Moondog beyond one computer

**Vision note** · Not scheduled, and not a specification

The [build spec](RUNTIME_SERVER.md) gives one local runtime ownership of a listener's conversations.
This note keeps the ideas that could follow it: playback across devices, remote access, and radio programs that outlive a conversation.
The spec does not depend on any of them.
The names below illustrate the ideas and are not available commands.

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

## Jobs and radio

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

## Remote access

Remote access would be opt-in.
A first version could use authenticated WebSockets over TLS on a private network.
Pair devices explicitly, scope and revoke grants, and recheck access on reconnect.
Keep provider credentials with the adapter that needs them.
A remote client receives authorized domain data, never a database mount or a copy of every provider token.
Choosing a remote host attaches to that host's listener environment.
It does not merge two independent libraries or provide offline multi-writer sync.

The local protocol relies on file permissions for access, so remote access needs its own identity and permission checks before anything listens on a network.

## Possible order

| Step | Change | Proof |
| --- | --- | --- |
| 4 | Device capabilities and playback targets | A stale agent request cannot replace a manual choice, and a lost acknowledgement cannot trigger a second skip |
| 5 | Optional remote access and native mobile playback | A paired phone can play, reconnect, and report state, and a revoked device cannot reconnect |
| 6 | Durable jobs and bounded radio programs | A program survives the client's exit and stops at the requested time without an open model call |

Each step needs its own spec, written after the local server has been used on real profiles.

## Open questions

- Which player observations should invalidate a pending agent action? A change of track, target, or service, and a pause or stop that Moondog did not cause, are the likely set. Progress and volume are not.
- Would a separate local player be worth building, so that sound survives quitting the desktop app?
