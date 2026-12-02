# Learned practices

Status: the first slice is implemented and shares one local store with conversation memory.
It gives Moondog a bounded self-improvement loop without giving it permission to change its source, tools, permissions, or the listener's profile.

## What it is

A learned practice is a short procedural note for Moondog.
It is not a fact about the listener, a taste claim, or a new capability.

The first kind of practice is a requested working habit, such as:

- the order of an answer;
- a rule for the first candidates in an open request;
- a repeatable way of handling a named kind of request.

Listener facts, preferences, constraints, and goals remain durable memory.
Music taste remains the evidence-backed profile and explicit `TasteEvent` choices.
A learned practice never overrides any of them.

## How a practice is learned

1. A completed exchange becomes a short dialogue episode that holds the listener's own text.
2. The existing background Memory Agent reviews a bounded batch while the room is open.
3. It may propose a `candidate_skill` with a name, description, instructions, confidence, evidence episode IDs, and an exact `source_quote`.
4. The host activates a practice only when all of these hold:
   - the proposal is marked explicit;
   - confidence is at least `0.9`;
   - the source quote appears exactly in one supplied episode;
   - the quote is at least four characters;
   - no supplied evidence is time-bounded or expired;
   - the same name is not archived.
5. Skill, evidence links, and episode checkpoints commit in one SQLite transaction in `memory.sqlite`.

An inferred proposal, a low-confidence proposal, or a quote the host cannot find remains a reviewable candidate.
It does not reach a future prompt.

Every activated revision is kept in `learned_skill_revisions`.
An update to the same practice increments its revision.
An archived name cannot be recreated by a later reflection, so the listener's archive decision holds.

## How a practice is used

A new agent reads at most 24 active practices as an index of names and descriptions.
The full instructions load only when the model calls `moondog_skill` for one name.

This is progressive disclosure, not automatic semantic recall.
The model decides from the index description whether the practice applies.
The prompt states that practices are subordinate to current listener choices, evidence and privacy rules, safety, and tool permissions.

A newly learned practice appears in the next agent or conversation.
A running agent keeps the index it started with, which preserves prompt caching and avoids changing its instructions mid-turn.

## Inspection and control

```bash
moondog skills list
moondog skills show <name>
moondog skills archive <name>
moondog skills restore <name>
```

`--json` is available on each command.

The active count also appears in memory status.
Archiving is non-destructive: the practice and its revision history stay in the local database with `status = archived`.
Restoring makes the practice active again without changing its revision or evidence.

If the only evidence conversation is deleted or rewound, the host removes the evidence links.
A practice left with no evidence is archived automatically.
A practice with other remaining evidence stays active.

## Limits

- This is not code self-modification.
  The Memory Agent has one structured submission tool and no file, shell, network, profile-write, playback, or external-action tool.
- Practices cannot grant capabilities or widen permissions.
- The index has no embeddings.
  A badly written description can make a relevant practice easy to miss.
- There is no curator or automatic consolidation yet.
  Near-duplicate names are discouraged in the agent instructions but not deterministically merged.
- One model review is evidence, not proof.
  The exact quote and explicit-only gate reduce unsafe learning; they do not make the resulting procedure always correct.
- Deleting the only evidence does not erase an archived practice.
  Use local data reset or a future explicit skill deletion control for that.

## Code

- Store, validation, revisions, archive, and transaction: `src/memory/local-memory-store.mjs`
- Background reflection: `src/memory/reflection-worker.mjs`
- Structured Memory Agent: `src/runtime/pi/memory-agent-runtime.mjs`
- Index and on-demand read tool: `src/runtime/pi/agent-runtime.mjs`
- CLI inspection: `scripts/moondog.mjs`
- Tests: `tests/core/local-memory-store.test.mjs`, `tests/core/memory-reflection-worker.test.mjs`, `tests/runtime/pi-memory-agent-runtime.test.mjs`, `tests/runtime/pi-agent-runtime.test.mjs`, `tests/runtime/pi-rewind.test.mjs`
