import { randomUUID } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { rollBack } from "../core/sqlite.mjs";
import { restoreListeningMoment } from "../core/listening-moment.mjs";

export const MOONDOG_MEMORY_SCHEMA_VERSION = 3;
export const LISTENING_MOMENT_TTL_MS = 3 * 60 * 60 * 1_000;

export function unfinishedConversationReply(partial) {
  const notice = "This turn did not finish. External actions may have occurred. Check their state before repeating them.";
  return [partial, notice].filter(Boolean).join("\n\n");
}

// How long a finished message still answers a retry of the same command.
const SESSION_INPUT_RETRY_MS = 24 * 60 * 60 * 1000;

// Who writes in a store its process owns: larger than any process ID, and never one an earlier owner left behind.
const writerId = () => 2 ** 40 + Math.floor(Math.random() * 2 ** 40);

function writerIsAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

export function resolveMoondogMemoryPath(environment = process.env) {
  const configuredState = environment.MOONDOG_STATE_HOME?.trim();
  if (configuredState) {
    if (!path.isAbsolute(configuredState)) {
      throw new TypeError("MOONDOG_STATE_HOME must be an absolute path");
    }
    return path.join(path.resolve(configuredState), "memory.sqlite");
  }

  const configuredConfig = environment.MOONDOG_CONFIG_HOME?.trim();
  if (configuredConfig) {
    if (!path.isAbsolute(configuredConfig)) {
      throw new TypeError("MOONDOG_CONFIG_HOME must be an absolute path");
    }
    return path.join(path.resolve(configuredConfig), "memory.sqlite");
  }

  const xdgState = environment.XDG_STATE_HOME?.trim();
  if (xdgState && path.isAbsolute(xdgState)) {
    return path.join(path.resolve(xdgState), "moondog", "memory.sqlite");
  }

  return path.join(homedir(), ".local", "state", "moondog", "memory.sqlite");
}

const defaultMoondogMemoryPath = resolveMoondogMemoryPath();

const memoryKinds = new Set(["fact", "preference", "constraint", "goal"]);
const memoryHorizons = new Set(["recent", "persistent"]);
const episodeKinds = new Set([
  "dialogue",
  "session_summary",
  "listening_activity",
  "situational_context",
  "explicit_assertion",
  "memory_retraction",
]);
const episodeSourceKinds = new Set([
  "turn",
  "listening_event",
  "taste_event",
  "session",
  "manual",
]);
const promotionStates = new Set(["none", "candidate", "promoted", "rejected"]);
const reflectionTriggers = new Set([
  "manual",
  "schedule",
  "session_end",
  "import",
]);
const reflectionActions = new Set([
  "candidate_memory",
  "candidate_music_profile",
  "candidate_skill",
  "ignore",
]);

const schema = `
  PRAGMA foreign_keys = ON;
  PRAGMA trusted_schema = OFF;

  CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY NOT NULL,
    route_key TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    close_reason TEXT,
    status TEXT NOT NULL CHECK (status IN ('active', 'closed'))
  ) STRICT;

  CREATE UNIQUE INDEX IF NOT EXISTS sessions_one_active_route
    ON sessions(route_key)
    WHERE status = 'active';

  CREATE TABLE IF NOT EXISTS turns (
    turn_id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 1),
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (session_id, position),
    FOREIGN KEY (session_id) REFERENCES sessions(session_id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS turns_session_position
    ON turns(session_id, position);

  -- Display/model conversation history is separate from memory and reflection.
  -- It contains no raw tool calls or reusable action authority.
  CREATE TABLE IF NOT EXISTS conversation_entries (
    entry_id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL REFERENCES sessions(session_id),
    position INTEGER NOT NULL,
    user_text TEXT NOT NULL,
    assistant_text TEXT NOT NULL DEFAULT '',
    outcome TEXT NOT NULL CHECK (outcome IN ('running', 'completed', 'aborted', 'interrupted', 'failed')),
    transient INTEGER NOT NULL DEFAULT 0 CHECK (transient IN (0, 1)),
    created_at TEXT NOT NULL,
    UNIQUE (session_id, position)
  ) STRICT;
  -- What the list of conversations needs of each message, so that it doesn't read past every reply's text.
  CREATE INDEX IF NOT EXISTS conversation_entries_listed ON conversation_entries(session_id, created_at, (assistant_text != ''));

  CREATE TABLE IF NOT EXISTS conversation_branches (
    session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(session_id),
    root_session_id TEXT NOT NULL REFERENCES sessions(session_id),
    parent_session_id TEXT REFERENCES sessions(session_id),
    source_entry_id TEXT,
    draft TEXT NOT NULL DEFAULT '',
    queued_json TEXT NOT NULL DEFAULT '[]'
  ) STRICT;
  CREATE INDEX IF NOT EXISTS conversation_branches_root ON conversation_branches(root_session_id);

  CREATE TABLE IF NOT EXISTS conversation_library_refs (
    entry_id TEXT PRIMARY KEY NOT NULL REFERENCES conversation_entries(entry_id) ON DELETE CASCADE,
    ref TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS conversation_draft_tracks (
    session_id TEXT PRIMARY KEY NOT NULL REFERENCES conversation_branches(session_id) ON DELETE CASCADE,
    subject_id TEXT NOT NULL CHECK(length(subject_id) = 36),
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 512),
    artist TEXT NOT NULL CHECK(length(artist) BETWEEN 1 AND 512)
  ) STRICT;
  -- Older clients can still edit, send or rewind a draft. Such a write clears its optional selection.
  CREATE TRIGGER IF NOT EXISTS clear_conversation_draft_track AFTER UPDATE OF draft ON conversation_branches
    BEGIN DELETE FROM conversation_draft_tracks WHERE session_id = NEW.session_id; END;

  CREATE TABLE IF NOT EXISTS conversation_draft_library (
    session_id TEXT PRIMARY KEY NOT NULL REFERENCES conversation_branches(session_id) ON DELETE CASCADE,
    ref TEXT NOT NULL CHECK(length(ref) BETWEEN 1 AND 2048),
    label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 1024)
  ) STRICT;
  -- An older client can replace the queue while writing the same draft back. Keep its Library selection.
  CREATE TRIGGER IF NOT EXISTS clear_conversation_draft_library AFTER UPDATE OF draft ON conversation_branches
    WHEN OLD.draft <> NEW.draft OR OLD.queued_json = NEW.queued_json
    BEGIN DELETE FROM conversation_draft_library WHERE session_id = NEW.session_id; END;

  -- Additive tables keep the schema version, so older cores still open this database.
  CREATE TABLE IF NOT EXISTS conversation_listening_moments (
    entry_id TEXT PRIMARY KEY NOT NULL REFERENCES conversation_entries(entry_id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    snapshot_json TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS conversation_listening_moments_expiry ON conversation_listening_moments(expires_at);

  CREATE TABLE IF NOT EXISTS conversation_folders (
    folder_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS conversation_labels (
    session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(session_id),
    title TEXT,
    pinned_at TEXT,
    folder_id TEXT REFERENCES conversation_folders(folder_id)
  ) STRICT;

  -- The process writing each running reply, so the terminal and the App answer one message at a
  -- time in the conversation they share, and a reply left by a process that died blocks nothing.
  -- No foreign key: an older core deletes conversations without knowing this table.
  CREATE TABLE IF NOT EXISTS conversation_writers (
    entry_id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    pid INTEGER NOT NULL
  ) STRICT;

  -- Messages Moondog accepted, under the ID their reply will have. One that has not begun is kept with the
  -- process holding it, so a message left by a process that ended waits here instead of being lost.
  CREATE TABLE IF NOT EXISTS session_inputs (
    run_id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL REFERENCES conversation_branches(session_id) ON DELETE CASCADE,
    command_id TEXT NOT NULL UNIQUE,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('message', 'command')),
    state TEXT NOT NULL CHECK (state IN ('queued', 'held', 'starting', 'started', 'withdrawn')),
    text TEXT NOT NULL,
    extras_json TEXT NOT NULL DEFAULT '{}',
    pid INTEGER NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS session_inputs_waiting ON session_inputs(session_id, state, position);

  CREATE TABLE IF NOT EXISTS memory_claims (
    memory_id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('fact', 'preference', 'constraint', 'goal')),
    horizon TEXT NOT NULL CHECK (horizon IN ('recent', 'persistent')),
    content TEXT NOT NULL,
    normalized_content TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'forgotten', 'superseded')),
    origin TEXT NOT NULL,
    source_session_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    supersedes_memory_id TEXT,
    recall_count INTEGER NOT NULL DEFAULT 0 CHECK (recall_count >= 0),
    last_recalled_at TEXT,
    FOREIGN KEY (source_session_id) REFERENCES sessions(session_id),
    FOREIGN KEY (supersedes_memory_id) REFERENCES memory_claims(memory_id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS memory_claims_active_recent
    ON memory_claims(status, updated_at DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS memory_claims_one_active_text
    ON memory_claims(normalized_content)
    WHERE status = 'active';

  CREATE TABLE IF NOT EXISTS episodes (
    episode_id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN (
      'dialogue',
      'session_summary',
      'listening_activity',
      'situational_context',
      'explicit_assertion',
      'memory_retraction'
    )),
    source_kind TEXT NOT NULL CHECK (source_kind IN (
      'turn',
      'listening_event',
      'taste_event',
      'session',
      'manual'
    )),
    source_id TEXT,
    summary TEXT NOT NULL,
    details_json TEXT,
    occurred_at TEXT NOT NULL,
    expires_at TEXT,
    importance INTEGER NOT NULL DEFAULT 1 CHECK (importance BETWEEN 0 AND 3),
    promotion_state TEXT NOT NULL CHECK (
      promotion_state IN ('none', 'candidate', 'promoted', 'rejected')
    ),
    status TEXT NOT NULL CHECK (status IN ('active', 'retracted')),
    created_at TEXT NOT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(session_id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS episodes_recent_active
    ON episodes(status, occurred_at DESC);

  CREATE TABLE IF NOT EXISTS claim_episode_refs (
    memory_id TEXT NOT NULL,
    episode_id TEXT NOT NULL,
    relation TEXT NOT NULL CHECK (relation IN ('supports', 'contradicts')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (memory_id, episode_id, relation),
    FOREIGN KEY (memory_id) REFERENCES memory_claims(memory_id),
    FOREIGN KEY (episode_id) REFERENCES episodes(episode_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS learned_skills (
    name TEXT PRIMARY KEY NOT NULL,
    description TEXT NOT NULL,
    instructions TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
    origin TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT
  ) STRICT;

  CREATE INDEX IF NOT EXISTS learned_skills_active
    ON learned_skills(status, name);

  CREATE TABLE IF NOT EXISTS learned_skill_revisions (
    name TEXT NOT NULL,
    revision INTEGER NOT NULL,
    description TEXT NOT NULL,
    instructions TEXT NOT NULL,
    origin TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (name, revision),
    FOREIGN KEY (name) REFERENCES learned_skills(name)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS learned_skill_episode_refs (
    name TEXT NOT NULL,
    episode_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (name, episode_id),
    FOREIGN KEY (name) REFERENCES learned_skills(name),
    FOREIGN KEY (episode_id) REFERENCES episodes(episode_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS reflection_runs (
    run_id TEXT PRIMARY KEY NOT NULL,
    trigger_kind TEXT NOT NULL CHECK (
      trigger_kind IN ('manual', 'schedule', 'session_end', 'import')
    ),
    worker_version TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    status TEXT NOT NULL CHECK (
      status IN ('started', 'completed', 'dry_run', 'failed')
    ),
    episode_ids_json TEXT NOT NULL,
    proposals_json TEXT,
    counts_json TEXT,
    error_code TEXT,
    lease_token TEXT NOT NULL,
    lease_expires_at TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT
  ) STRICT;

  CREATE UNIQUE INDEX IF NOT EXISTS reflection_runs_one_active
    ON reflection_runs(status)
    WHERE status = 'started';

  CREATE INDEX IF NOT EXISTS reflection_runs_recent
    ON reflection_runs(started_at DESC);
`;

let databaseConstructorPromise;

async function databaseConstructor() {
  databaseConstructorPromise ??= import("node:sqlite").then(
    ({ DatabaseSync }) => DatabaseSync,
  );
  return databaseConstructorPromise;
}

function isoTimestamp(clock) {
  const value = clock();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("Memory clock is invalid");
  return date.toISOString();
}

function cleanText(value, maximum, label) {
  if (typeof value !== "string") throw new TypeError(`${label} must be text`);
  const cleaned = value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "")
    .replace(/[\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (!cleaned) throw new TypeError(`${label} must not be empty`);
  return Array.from(cleaned).slice(0, maximum).join("");
}

function cleanSkillName(value) {
  const name = cleanText(value, 64, "Learned skill name");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+){0,5}$/u.test(name)) {
    throw new TypeError("Learned skill name must be a short lowercase hyphenated identifier");
  }
  return name;
}

function cleanSkillInstructions(value) {
  if (typeof value !== "string") throw new TypeError("Learned skill instructions must be text");
  const cleaned = value
    .replace(/\r\n?/gu, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "")
    .replace(/[\u202a-\u202e\u2066-\u2069]/gu, "")
    .trim();
  if (!cleaned) throw new TypeError("Learned skill instructions must not be empty");
  if (Array.from(cleaned).length > 6_000 || cleaned.split("\n").length > 120) {
    throw new TypeError("Learned skill instructions exceed their bounds");
  }
  return cleaned;
}

export function normalizeMemoryContent(value) {
  return cleanText(value, 2_000, "Memory");
}

function cleanSessionId(value) {
  if (typeof value !== "string" || !value || value.length > 128) {
    throw new TypeError("Session ID is invalid");
  }
  return value;
}

function listeningMomentJson(moment) {
  if (moment == null) return null;
  const { situation = null, likes = [], avoids = [], queue_action: queue = null } = moment;
  const quotes = (items) => Array.isArray(items) && items.every((text) => typeof text === "string" && text.trim());
  if (typeof moment !== "object" || Array.isArray(moment) || (situation !== null && typeof situation !== "string") || !quotes(likes) || !quotes(avoids)) {
    throw new TypeError("Listening moment is invalid");
  }
  let action = null;
  if (queue !== null) {
    const { service, action: verb, count } = queue;
    if (!["spotify", "apple_music", "netease", "moondog"].includes(service) || !["queued", "started"].includes(verb) || !Number.isSafeInteger(count) || count < 1) {
      throw new TypeError("Listening moment queue action is invalid");
    }
    action = { service, action: verb, count };
  }
  const context = situation?.trim() ? situation : null;
  return context || likes.length || avoids.length || action ? JSON.stringify({ situation: context, likes, avoids, queue_action: action }) : null;
}

// A partial patch: a missing key keeps its value, and a null or empty title clears it.
// The in-memory conversations reuse this, so both paths accept the same input.
export function normalizeConversationLabel(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch) ||
      Object.keys(patch).some((key) => !["title", "pinned", "folderId"].includes(key))) {
    throw new TypeError("Conversation label is invalid");
  }
  const label = {};
  if (patch.title !== undefined) {
    label.title = patch.title === null || (typeof patch.title === "string" && !patch.title.trim())
      ? null : cleanText(patch.title, 160, "Conversation title");
  }
  if (patch.pinned !== undefined) {
    if (typeof patch.pinned !== "boolean") throw new TypeError("Conversation pin is invalid");
    label.pinned = patch.pinned;
  }
  if (patch.folderId !== undefined) {
    label.folderId = patch.folderId === null ? null : cleanText(patch.folderId, 128, "Folder ID");
  }
  return label;
}

// The first message stands in for a conversation's name until it has one. A long one is cut, at a space when
// that keeps most of it, so the list never shows a whole paragraph. Text without spaces is cut where it stands.
export function shortConversationTitle(text, limit = 60) {
  const flat = String(text ?? "").replace(/\s+/gu, " ").trim();
  const characters = Array.from(flat);
  if (characters.length <= limit) return flat;
  const cut = characters.slice(0, limit - 1).join("");
  const space = cut.lastIndexOf(" ");
  const head = space >= cut.length * 0.6 ? cut.slice(0, space) : cut;
  return `${head.replace(/[\s.,;:!?\-…、。，；：！？]+$/u, "")}…`;
}

export function normalizeConversationFolder({ folderId, name, position } = {}) {
  if (position !== undefined && (!Number.isSafeInteger(position) || position < 0)) {
    throw new TypeError("Folder position is invalid");
  }
  return {
    folderId: folderId === undefined || folderId === null ? null : cleanText(folderId, 128, "Folder ID"),
    name: cleanText(name, 80, "Folder name"),
    position,
  };
}

function cleanKind(value) {
  const kind = value ?? "fact";
  if (!memoryKinds.has(kind)) throw new TypeError("Memory kind is invalid");
  return kind;
}

function cleanHorizon(value) {
  const horizon = value ?? "persistent";
  if (!memoryHorizons.has(horizon)) {
    throw new TypeError("Memory horizon is invalid");
  }
  return horizon;
}

function cleanEpisodeKind(value) {
  if (!episodeKinds.has(value)) throw new TypeError("Episode kind is invalid");
  return value;
}

function cleanEpisodeSourceKind(value) {
  if (!episodeSourceKinds.has(value)) {
    throw new TypeError("Episode source kind is invalid");
  }
  return value;
}

function cleanOptionalText(value, maximum, label) {
  if (value === undefined || value === null || value === "") return null;
  return cleanText(value, maximum, label);
}

function cleanTimestamp(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError(`${label} is invalid`);
  return date.toISOString();
}

function cleanImportance(value = 1) {
  const importance = Number(value);
  if (!Number.isInteger(importance) || importance < 0 || importance > 3) {
    throw new TypeError("Episode importance is invalid");
  }
  return importance;
}

function cleanPromotionState(value = "none") {
  if (!promotionStates.has(value)) {
    throw new TypeError("Episode promotion state is invalid");
  }
  return value;
}

function cleanReflectionTrigger(value = "manual") {
  if (!reflectionTriggers.has(value)) {
    throw new TypeError("Memory reflection trigger is invalid");
  }
  return value;
}

function cleanConfidence(value) {
  const confidence = Number(value);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new TypeError("Memory reflection confidence is invalid");
  }
  return confidence;
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  const actual = Object.keys(value).sort().join(",");
  if (actual !== [...expected].sort().join(",")) {
    throw new TypeError(`${label} has an unsupported shape`);
  }
}

function cleanEpisodeIds(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 24) {
    throw new TypeError("Memory reflection episode IDs are invalid");
  }
  const ids = value.map((episodeId) =>
    cleanText(episodeId, 128, "Memory reflection episode ID"),
  );
  if (new Set(ids).size !== ids.length) {
    throw new TypeError("Memory reflection episode IDs must be unique");
  }
  return ids;
}

function normalizeReflectionProposal(value) {
  if (!reflectionActions.has(value?.action)) {
    throw new TypeError("Memory reflection action is invalid");
  }
  if (value.action === "candidate_memory") {
    exactKeys(
      value,
      [
        "action",
        "assertion_mode",
        "confidence",
        "episode_ids",
        "kind",
        "rationale",
        "statement",
      ],
      "Memory proposal",
    );
    if (!new Set(["explicit", "inferred"]).has(value.assertion_mode)) {
      throw new TypeError("Memory proposal assertion mode is invalid");
    }
    return {
      action: value.action,
      assertion_mode: value.assertion_mode,
      confidence: cleanConfidence(value.confidence),
      episode_ids: cleanEpisodeIds(value.episode_ids),
      kind: cleanKind(value.kind),
      rationale: cleanText(value.rationale, 500, "Memory proposal rationale"),
      statement: cleanText(value.statement, 1_000, "Memory proposal statement"),
    };
  }
  if (value.action === "candidate_music_profile") {
    exactKeys(
      value,
      [
        "action",
        "confidence",
        "dimension",
        "direction",
        "episode_ids",
        "rationale",
        "value",
      ],
      "Music profile proposal",
    );
    if (!new Set(["positive", "negative", "contextual"]).has(value.direction)) {
      throw new TypeError("Music profile proposal direction is invalid");
    }
    return {
      action: value.action,
      confidence: cleanConfidence(value.confidence),
      dimension: cleanText(value.dimension, 128, "Music profile dimension"),
      direction: value.direction,
      episode_ids: cleanEpisodeIds(value.episode_ids),
      rationale: cleanText(
        value.rationale,
        500,
        "Music profile proposal rationale",
      ),
      value: cleanText(value.value, 1_000, "Music profile value"),
    };
  }
  if (value.action === "candidate_skill") {
    exactKeys(
      value,
      [
        "action",
        "assertion_mode",
        "confidence",
        "description",
        "episode_ids",
        "instructions",
        "name",
        "rationale",
        "source_quote",
      ],
      "Learned skill proposal",
    );
    if (!new Set(["explicit", "inferred"]).has(value.assertion_mode)) {
      throw new TypeError("Learned skill proposal assertion mode is invalid");
    }
    return {
      action: value.action,
      assertion_mode: value.assertion_mode,
      confidence: cleanConfidence(value.confidence),
      description: cleanText(value.description, 240, "Learned skill description"),
      episode_ids: cleanEpisodeIds(value.episode_ids),
      instructions: cleanSkillInstructions(value.instructions),
      name: cleanSkillName(value.name),
      rationale: cleanText(value.rationale, 500, "Learned skill proposal rationale"),
      source_quote: cleanText(value.source_quote, 2_000, "Learned skill source quote"),
    };
  }
  exactKeys(value, ["action", "episode_ids", "reason"], "Ignore proposal");
  return {
    action: value.action,
    episode_ids: cleanEpisodeIds(value.episode_ids),
    reason: cleanText(value.reason, 500, "Ignore proposal reason"),
  };
}

function normalizeReflectionProposals(value, expectedEpisodeIds) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 24) {
    throw new TypeError("Memory reflection proposals are invalid");
  }
  const proposals = value.map(normalizeReflectionProposal);
  const covered = proposals.flatMap((proposal) => proposal.episode_ids);
  if (new Set(covered).size !== covered.length) {
    throw new TypeError("Each episode must appear in one reflection proposal");
  }
  const expected = [...expectedEpisodeIds].sort();
  const actual = [...covered].sort();
  if (
    actual.length !== expected.length ||
    actual.some((episodeId, index) => episodeId !== expected[index])
  ) {
    throw new TypeError("Reflection proposals must cover the exact episode batch");
  }
  return proposals;
}

function cleanDetailsJson(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Episode details must be an object");
  }
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, "utf8") > 8_000) {
    throw new TypeError("Episode details are too large");
  }
  return serialized;
}

function publicMemory(row) {
  return {
    memory_id: row.memory_id,
    kind: row.kind,
    horizon: row.horizon,
    text: row.content,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function publicEpisode(row) {
  return {
    episode_id: row.episode_id,
    kind: row.kind,
    summary: row.summary,
    occurred_at: row.occurred_at,
    expires_at: row.expires_at,
    importance: row.importance,
    promotion_state: row.promotion_state,
  };
}

function reflectionEpisode(row) {
  return {
    episode_id: row.episode_id,
    session_id: row.session_id,
    kind: row.kind,
    source_kind: row.source_kind,
    summary: row.summary,
    occurred_at: row.occurred_at,
    expires_at: row.expires_at,
    importance: row.importance,
  };
}

function publicReflectionRun(row) {
  if (!row) return null;
  const counts = row.counts_json ? JSON.parse(row.counts_json) : null;
  return {
    run_id: row.run_id,
    trigger: row.trigger_kind,
    worker_version: row.worker_version,
    provider: row.provider,
    model: row.model,
    status: row.status,
    episode_count: JSON.parse(row.episode_ids_json).length,
    ...(counts ? { counts } : {}),
    ...(row.error_code ? { error_code: row.error_code } : {}),
    started_at: row.started_at,
    completed_at: row.completed_at,
  };
}

function normalized(value) {
  return value.normalize("NFKC").toLocaleLowerCase("en-US");
}

// Memories the listener saved themselves: with remember, /remember or the desktop app, or by
// asking Moondog in conversation, where the host checks the words against their message.
const listenerSavedOrigins = ["explicit_user", "agent_from_explicit_user_statement"];

// Text cut to `maximum` characters, ending in an ellipsis when it was cut.
function clipped(value, maximum) {
  const characters = Array.from(value);
  return characters.length > maximum ? `${characters.slice(0, maximum).join("").trimEnd()}…` : value;
}

// Common English words that would recall unrelated memories on their own.
const stopwords = new Set(`about after again all also am an and any are as at be been but by can could
  did do does don for from get had has have he her here him his how if in into is it its just let like
  me more most my no not now of on one or our out please really she so some than that the their them
  then there these they this those to too up us very was we were what when where which who why will
  with would you your`.split(/\s+/u));
const cjkScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const cjkScripts = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
// A word without a plural "s", so "record" and "records" find each other.
const singular = (word) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);

// Search terms in a query: Han bigrams, and whole words elsewhere. No query gives null, which
// matches everything; a query of only common words gives no terms, which matches nothing.
function queryTerms(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = normalized(value);
  const segments = text.match(/\p{Script=Han}+|[\p{L}\p{N}]+/gu) ?? [];
  const terms = [];
  for (const segment of segments) {
    if (/^\p{Script=Han}+$/u.test(segment)) {
      const characters = Array.from(segment);
      if (characters.length === 1) terms.push(characters[0]);
      for (let index = 0; index < characters.length - 1; index += 1) {
        terms.push(`${characters[index]}${characters[index + 1]}`);
      }
    } else if (Array.from(segment).length >= 2 && !stopwords.has(segment)) {
      terms.push(cjkScript.test(segment) ? segment : singular(segment));
    }
  }
  return [...new Set(terms)].slice(0, 24);
}

// CJK terms match inside the text, since those scripts do not space words; other terms match
// whole words only, plural or not, so "me" no longer recalls "named".
function relevanceScore(memory, terms) {
  if (!terms?.length) return 0;
  const content = normalized(memory.content);
  const words = new Set((content.replace(cjkScripts, " ").match(/[\p{L}\p{N}]+/gu) ?? []).map(singular));
  return terms.reduce(
    (score, term) => score + ((cjkScript.test(term) ? content.includes(term) : words.has(term)) ? term.length : 0),
    0,
  );
}

class LocalMemoryStore {
  #database;
  #clock;
  #closed = false;
  #processId;
  #writerIsAlive;
  // What the views of one owned database share: who is open, and whose writes came last. Null without views.
  #shared = null;
  // Where a store nobody shares keeps its last list of conversations; views keep theirs in #shared.
  #alone = {};
  #ownChanges = 0;
  #owner = false;

  constructor(database, { clock = () => new Date(), processId = process.pid, shared = null } = {}) {
    this.#database = database;
    this.#clock = clock;
    this.#processId = processId;
    this.#shared = shared;
    shared?.writers.add(processId);
    // No other process can be writing while this one owns the file, whatever a reused process ID says.
    this.#writerIsAlive = shared ? (id) => shared.writers.has(id) : writerIsAlive;
  }

  #assertOpen() {
    if (this.#closed || this.#shared?.open === false) throw new Error("Memory store is closed");
    if (this.#shared && this.#shared.last !== this) this.#countChanges();
  }

  #totalChanges() {
    return this.#database.prepare("SELECT total_changes() AS n").get().n;
  }

  // Every method runs to its end before another view's can begin, so what changed since the last count is
  // the last view's own.
  #countChanges() {
    const shared = this.#shared;
    const total = this.#totalChanges();
    const made = total - shared.counted;
    shared.counted = total;
    shared.changes += made;
    shared.last.#ownChanges += made;
    shared.last = this;
  }

  /** Lets this store be shared through view(). Its connection holds the file, so no other process writes to it. */
  own() {
    this.#processId = writerId();
    this.#owner = true;
    this.#shared = { open: true, writers: new Set([this.#processId]), changes: 0, counted: this.#totalChanges(), last: this };
    this.#writerIsAlive = (id) => this.#shared.writers.has(id);
    return this;
  }

  /**
   * The same store for one client among several in the process that owns it. To each other, views are what
   * separate processes are: one's running reply is "elsewhere" for the rest, and only the others' writes
   * move its dataVersion(). Closing a view leaves the store open.
   */
  view() {
    this.#assertOpen();
    if (!this.#shared) throw new Error("Only a store that owns its file has views");
    return new LocalMemoryStore(this.#database, { clock: this.#clock, processId: writerId(), shared: this.#shared });
  }

  // The reply another running Moondog process is writing in this conversation, if any.
  #replyElsewhere(sessionId) {
    const row = this.#database.prepare(`SELECT e.entry_id, e.user_text, e.assistant_text, w.pid
      FROM conversation_entries e JOIN conversation_writers w ON w.entry_id = e.entry_id
      WHERE e.session_id = ? AND e.outcome = 'running' AND w.pid != ?`).all(sessionId, this.#processId)
      .find((candidate) => this.#writerIsAlive(candidate.pid));
    return row ? { entry_id: row.entry_id, user_text: row.user_text, assistant_text: row.assistant_text } : null;
  }

  #insertEpisode({
    episodeId = randomUUID(),
    sessionId,
    kind,
    sourceKind,
    sourceId,
    summary,
    details,
    occurredAt,
    expiresAt,
    importance = 1,
    promotionState = "none",
    timestamp = isoTimestamp(this.#clock),
  }) {
    const occurred =
      cleanTimestamp(occurredAt, "Episode occurrence") ?? timestamp;
    const expires = cleanTimestamp(expiresAt, "Episode expiration");
    const cleanedEpisodeId = cleanText(episodeId, 128, "Episode ID");
    if (expires && expires <= occurred) {
      throw new TypeError("Episode expiration must follow its occurrence");
    }
    this.#database
      .prepare(`
        INSERT INTO episodes(
          episode_id,
          session_id,
          kind,
          source_kind,
          source_id,
          summary,
          details_json,
          occurred_at,
          expires_at,
          importance,
          promotion_state,
          status,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
      `)
      .run(
        cleanedEpisodeId,
        sessionId ?? null,
        cleanEpisodeKind(kind),
        cleanEpisodeSourceKind(sourceKind),
        cleanOptionalText(sourceId, 128, "Episode source ID"),
        cleanText(summary, 2_000, "Episode summary"),
        cleanDetailsJson(details),
        occurred,
        expires,
        cleanImportance(importance),
        cleanPromotionState(promotionState),
        timestamp,
      );
    return this.#database
      .prepare("SELECT * FROM episodes WHERE episode_id = ?")
      .get(cleanedEpisodeId);
  }

  #applyPreparedRemember(mutation, { sourceId, timestamp }) {
    const episode = this.#insertEpisode({
      episodeId: mutation.episodeId,
      sessionId: mutation.sourceSessionId,
      kind: "explicit_assertion",
      sourceKind: sourceId ? "turn" : "manual",
      sourceId,
      summary: mutation.content,
      importance: 3,
      promotionState: "promoted",
      timestamp,
    });
    const inserted = this.#database
      .prepare(`
        INSERT OR IGNORE INTO memory_claims(
          memory_id,
          kind,
          horizon,
          content,
          normalized_content,
          status,
          origin,
          source_session_id,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
      `)
      .run(
        mutation.memoryId,
        mutation.kind,
        mutation.horizon,
        mutation.content,
        mutation.normalizedContent,
        mutation.origin,
        mutation.sourceSessionId,
        timestamp,
        timestamp,
      );
    // Saving again what the memory agent drew from talk makes it the listener's own.
    if (inserted.changes === 0 && listenerSavedOrigins.includes(mutation.origin)) {
      this.#database
        .prepare(`
          UPDATE memory_claims SET origin = ?
          WHERE status = 'active' AND normalized_content = ?
            AND origin NOT IN (${listenerSavedOrigins.map(() => "?").join(", ")})
        `)
        .run(mutation.origin, mutation.normalizedContent, ...listenerSavedOrigins);
    }
    const row = this.#database
      .prepare(`
        SELECT *
        FROM memory_claims
        WHERE status = 'active' AND normalized_content = ?
      `)
      .get(mutation.normalizedContent);
    this.#database
      .prepare(`
        INSERT OR IGNORE INTO claim_episode_refs(
          memory_id, episode_id, relation, created_at
        ) VALUES (?, ?, 'supports', ?)
      `)
      .run(row.memory_id, episode.episode_id, timestamp);
    return {
      ...publicMemory(row),
      created: inserted.changes === 1,
      evidence_episode_ids: [episode.episode_id],
    };
  }

  #applyPreparedForget(mutation, { sourceId, timestamp }) {
    const row = this.#database
      .prepare(`
        SELECT * FROM memory_claims
        WHERE memory_id = ? AND status = 'active'
      `)
      .get(mutation.memoryId);
    if (!row) return { forgotten: false, memory_id: mutation.memoryId };
    const episode = this.#insertEpisode({
      episodeId: mutation.episodeId,
      sessionId: mutation.sourceSessionId,
      kind: "memory_retraction",
      sourceKind: sourceId ? "turn" : "manual",
      sourceId,
      summary: "The user retracted a stored memory.",
      importance: 3,
      promotionState: "promoted",
      timestamp,
    });
    const result = this.#database
      .prepare(`
        UPDATE memory_claims
        SET status = 'forgotten', updated_at = ?
        WHERE memory_id = ? AND status = 'active'
      `)
      .run(timestamp, mutation.memoryId);
    this.#database
      .prepare(`
        INSERT OR IGNORE INTO claim_episode_refs(
          memory_id, episode_id, relation, created_at
        ) VALUES (?, ?, 'contradicts', ?)
      `)
      .run(mutation.memoryId, episode.episode_id, timestamp);
    return {
      forgotten: result.changes === 1,
      memory_id: mutation.memoryId,
      evidence_episode_ids: [episode.episode_id],
    };
  }

  #applyReflectionMemoryProposal(proposal, timestamp) {
    const normalizedContent = normalized(proposal.statement);
    const timeBoundedEvidence = this.#database
      .prepare(`
        SELECT episode_id
        FROM episodes
        WHERE episode_id IN (${proposal.episode_ids.map(() => "?").join(", ")})
          AND expires_at IS NOT NULL
        LIMIT 1
      `)
      .get(...proposal.episode_ids);
    if (timeBoundedEvidence) {
      return {
        memory_id: null,
        created: false,
        blocked_by_conflict: false,
        blocked_by_expiry: true,
        blocked_by_retraction: false,
      };
    }
    const existing = this.#database
      .prepare(`
        SELECT *
        FROM memory_claims
        WHERE status = 'active' AND normalized_content = ?
      `)
      .get(normalizedContent);
    if (
      existing &&
      (existing.kind !== proposal.kind || existing.horizon !== "persistent")
    ) {
      return {
        memory_id: existing.memory_id,
        created: false,
        blocked_by_conflict: true,
        blocked_by_expiry: false,
        blocked_by_retraction: false,
      };
    }
    let row = existing;
    let created = false;
    if (!row) {
      const priorRetraction = this.#database
        .prepare(`
          SELECT memory_id
          FROM memory_claims
          WHERE normalized_content = ?
            AND status IN ('forgotten', 'superseded')
          ORDER BY updated_at DESC, memory_id ASC
          LIMIT 1
        `)
        .get(normalizedContent);
      if (priorRetraction) {
        return {
          memory_id: priorRetraction.memory_id,
          created: false,
          blocked_by_conflict: false,
          blocked_by_expiry: false,
          blocked_by_retraction: true,
        };
      }
      const sourceSessions = this.#database
        .prepare(`
          SELECT DISTINCT session_id
          FROM episodes
          WHERE episode_id IN (${proposal.episode_ids.map(() => "?").join(", ")})
            AND session_id IS NOT NULL
        `)
        .all(...proposal.episode_ids);
      const sourceSessionId =
        sourceSessions.length === 1 ? sourceSessions[0].session_id : null;
      const memoryId = randomUUID();
      this.#database
        .prepare(`
          INSERT INTO memory_claims(
            memory_id,
            kind,
            horizon,
            content,
            normalized_content,
            status,
            origin,
            source_session_id,
            created_at,
            updated_at
          ) VALUES (?, ?, 'persistent', ?, ?, 'active', ?, ?, ?, ?)
        `)
        .run(
          memoryId,
          proposal.kind,
          proposal.statement,
          normalizedContent,
          "memory_agent_explicit",
          sourceSessionId,
          timestamp,
          timestamp,
        );
      row = this.#database
        .prepare("SELECT * FROM memory_claims WHERE memory_id = ?")
        .get(memoryId);
      created = true;
    }
    const link = this.#database.prepare(`
      INSERT OR IGNORE INTO claim_episode_refs(
        memory_id, episode_id, relation, created_at
      ) VALUES (?, ?, 'supports', ?)
    `);
    for (const episodeId of proposal.episode_ids) {
      link.run(row.memory_id, episodeId, timestamp);
    }
    return {
      memory_id: row.memory_id,
      created,
      blocked_by_conflict: false,
      blocked_by_expiry: false,
      blocked_by_retraction: false,
    };
  }

  listLearnedSkills({ includeArchived = false, limit = 64 } = {}) {
    this.#assertOpen();
    const boundedLimit = Math.max(1, Math.min(Math.trunc(Number(limit)) || 64, 64));
    return this.#database.prepare(`
      SELECT name, description, origin, revision, created_at, updated_at
      FROM learned_skills
      WHERE status = 'active' OR ? = 1
      ORDER BY name ASC
      LIMIT ?
    `).all(includeArchived ? 1 : 0, boundedLimit).map((row) => ({ ...row }));
  }

  readLearnedSkill(name, { includeArchived = false } = {}) {
    this.#assertOpen();
    const cleanedName = cleanSkillName(name);
    const row = this.#database.prepare(`
      SELECT * FROM learned_skills
      WHERE name = ? AND (status = 'active' OR ? = 1)
    `).get(cleanedName, includeArchived ? 1 : 0);
    if (!row) throw new Error(`Learned skill not found: ${cleanedName}`);
    const evidence = this.#database.prepare(`
      SELECT episode_id FROM learned_skill_episode_refs
      WHERE name = ? ORDER BY episode_id ASC
    `).all(cleanedName).map((entry) => entry.episode_id);
    return {
      name: row.name,
      description: row.description,
      instructions: row.instructions,
      status: row.status,
      origin: row.origin,
      revision: row.revision,
      created_at: row.created_at,
      updated_at: row.updated_at,
      archived_at: row.archived_at,
      evidence_episode_ids: evidence,
    };
  }

  readLearnedSkillRevision(name, revision) {
    this.#assertOpen();
    const cleanedName = cleanSkillName(name);
    if (!Number.isSafeInteger(revision) || revision < 1) {
      throw new TypeError("Learned skill revision is invalid");
    }
    const row = this.#database.prepare(`
      SELECT name, revision, description, instructions, origin, created_at
      FROM learned_skill_revisions WHERE name = ? AND revision = ?
    `).get(cleanedName, revision);
    if (!row) throw new Error(`Learned skill revision not found: ${cleanedName}@${revision}`);
    return { ...row };
  }

  archiveLearnedSkill(name) {
    this.#assertOpen();
    const cleanedName = cleanSkillName(name);
    const archivedAt = isoTimestamp(this.#clock);
    const result = this.#database.prepare(`
      UPDATE learned_skills
      SET status = 'archived', archived_at = ?, updated_at = ?
      WHERE name = ? AND status = 'active'
    `).run(archivedAt, archivedAt, cleanedName);
    if (result.changes !== 1) {
      const archived = this.#database.prepare(
        "SELECT status FROM learned_skills WHERE name = ?",
      ).get(cleanedName);
      if (archived?.status !== "archived") throw new Error(`Learned skill not found: ${cleanedName}`);
    }
    return this.readLearnedSkill(cleanedName, { includeArchived: true });
  }

  restoreLearnedSkill(name) {
    this.#assertOpen();
    const cleanedName = cleanSkillName(name);
    const restoredAt = isoTimestamp(this.#clock);
    const result = this.#database.prepare(`
      UPDATE learned_skills
      SET status = 'active', archived_at = NULL, updated_at = ?
      WHERE name = ? AND status = 'archived'
    `).run(restoredAt, cleanedName);
    if (result.changes !== 1) {
      const current = this.#database.prepare(
        "SELECT status FROM learned_skills WHERE name = ?",
      ).get(cleanedName);
      if (current?.status !== "active") throw new Error(`Learned skill not found: ${cleanedName}`);
    }
    return this.readLearnedSkill(cleanedName);
  }

  #applyReflectionSkillProposal(proposal, timestamp) {
    const timeBoundedEvidence = this.#database
      .prepare(`
        SELECT episode_id FROM episodes
        WHERE episode_id IN (${proposal.episode_ids.map(() => "?").join(", ")})
          AND expires_at IS NOT NULL LIMIT 1
      `)
      .get(...proposal.episode_ids);
    if (timeBoundedEvidence) return { blocked: true, reason: "expiry" };
    if (Array.from(proposal.source_quote).length < 4) {
      return { blocked: true, reason: "source_quote" };
    }
    const exactQuote = this.#database
      .prepare(`
        SELECT episode_id FROM episodes
        WHERE episode_id IN (${proposal.episode_ids.map(() => "?").join(", ")})
          AND instr(summary, ?) > 0 LIMIT 1
      `)
      .get(...proposal.episode_ids, proposal.source_quote);
    if (!exactQuote) return { blocked: true, reason: "source_quote" };

    const existing = this.#database
      .prepare("SELECT * FROM learned_skills WHERE name = ?")
      .get(proposal.name);
    if (existing?.status === "archived") return { blocked: true, reason: "archived" };
    const created = !existing;
    const changed = created || existing.description !== proposal.description ||
      existing.instructions !== proposal.instructions;
    const revision = created ? 1 : changed ? existing.revision + 1 : existing.revision;
    if (created) {
      this.#database.prepare(`
        INSERT INTO learned_skills(
          name, description, instructions, status, origin, revision, created_at, updated_at
        ) VALUES (?, ?, ?, 'active', 'memory_agent_explicit', 1, ?, ?)
      `).run(proposal.name, proposal.description, proposal.instructions, timestamp, timestamp);
    } else if (changed) {
      this.#database.prepare(`
        UPDATE learned_skills
        SET description = ?, instructions = ?, revision = ?, updated_at = ?
        WHERE name = ? AND status = 'active'
      `).run(proposal.description, proposal.instructions, revision, timestamp, proposal.name);
    }
    if (changed) {
      this.#database.prepare(`
        INSERT INTO learned_skill_revisions(
          name, revision, description, instructions, origin, created_at
        ) VALUES (?, ?, ?, ?, 'memory_agent_explicit', ?)
      `).run(proposal.name, revision, proposal.description, proposal.instructions, timestamp);
    }
    const link = this.#database.prepare(`
      INSERT OR IGNORE INTO learned_skill_episode_refs(name, episode_id, created_at)
      VALUES (?, ?, ?)
    `);
    for (const episodeId of proposal.episode_ids) link.run(proposal.name, episodeId, timestamp);
    return {
      blocked: false,
      created,
      changed,
      skill: this.readLearnedSkill(proposal.name),
    };
  }

  startSession({ routeKey = "local:main" } = {}) {
    this.#assertOpen();
    const sessionId = randomUUID();
    const startedAt = isoTimestamp(this.#clock);
    const route = cleanText(routeKey, 128, "Session route");
    this.#database
      .prepare(`
        INSERT INTO sessions(session_id, route_key, started_at, status)
        VALUES (?, ?, ?, 'active')
      `)
      .run(sessionId, route, startedAt);
    return { session_id: sessionId, route_key: route, started_at: startedAt };
  }

  resumeOrStartSession(routeKey = "local:main") {
    this.#assertOpen();
    const route = cleanText(routeKey, 128, "Session route");
    const existing = this.#database
      .prepare(`
        SELECT session_id, route_key, started_at
        FROM sessions
        WHERE route_key = ? AND status = 'active'
      `)
      .get(route);
    return existing ?? this.startSession({ routeKey: route });
  }

  // The conversation opened last on the route, by this process or another. The terminal and
  // the App both show this one.
  activeSession(routeKey = "local:main") {
    this.#assertOpen();
    const route = cleanText(routeKey, 128, "Session route");
    const row = this.#database.prepare("SELECT session_id, route_key, started_at FROM sessions WHERE route_key = ? AND status = 'active'")
      .get(route);
    return row ? { ...row } : null;
  }

  replyElsewhere(sessionId) {
    this.#assertOpen();
    return this.#replyElsewhere(sessionId);
  }

  latestConversationEntryId(sessionId) {
    this.#assertOpen();
    return this.#database.prepare("SELECT entry_id FROM conversation_entries WHERE session_id = ? ORDER BY position DESC LIMIT 1")
      .get(sessionId)?.entry_id ?? null;
  }

  listSessions({ routeKey = "local:main", limit = 200 } = {}) {
    this.#assertOpen();
    const route = cleanText(routeKey, 128, "Session route");
    const requestedLimit = Number(limit);
    const bounded = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(Math.trunc(requestedLimit), 5_000))
      : 200;
    // Every window asks again after each change, so the answer is kept until something is written.
    const holder = this.#shared ?? this.#alone;
    const key = JSON.stringify([route, bounded, this.#database.prepare("PRAGMA data_version").get().data_version, this.#totalChanges()]);
    if (holder.listed?.key !== key) holder.listed = { key, rows: this.#readSessions(route, bounded) };
    return holder.listed.rows.map(row => ({ ...row }));
  }

  #readSessions(route, bounded) {
    return this.#database.prepare(`
      SELECT s.session_id, s.started_at,
        MAX(s.started_at, COALESCE((SELECT MAX(created_at) FROM conversation_entries WHERE session_id = s.session_id),
          (SELECT MAX(created_at) FROM turns WHERE session_id = s.session_id), s.started_at)) AS updated_at,
        CASE WHEN EXISTS (SELECT 1 FROM conversation_entries WHERE session_id = s.session_id)
          THEN (SELECT SUM(1 + (assistant_text != '')) FROM conversation_entries WHERE session_id = s.session_id)
          ELSE (SELECT COUNT(*) FROM turns WHERE session_id = s.session_id) END AS turn_count,
        l.title AS label_title,
        COALESCE((SELECT user_text FROM conversation_entries WHERE session_id = s.session_id ORDER BY position LIMIT 1),
          (SELECT content FROM turns WHERE session_id = s.session_id AND role = 'user' ORDER BY position LIMIT 1),
          picked.title || ' · ' || picked.artist, NULLIF(b.draft, ''), json_extract(b.queued_json, '$[0]'),
            (SELECT text FROM session_inputs WHERE session_id = s.session_id AND state IN ('queued', 'held') ORDER BY position LIMIT 1), '') AS first_text,
        l.title IS NOT NULL AS custom_title, l.pinned_at, l.folder_id,
        b.parent_session_id,
        CASE WHEN b.parent_session_id IS NOT NULL AND l.title IS NULL THEN
          (SELECT title FROM conversation_labels WHERE session_id = b.root_session_id) END AS lineage_label,
        CASE WHEN b.parent_session_id IS NOT NULL AND l.title IS NULL THEN COALESCE(
          (SELECT user_text FROM conversation_entries WHERE session_id = b.root_session_id ORDER BY position LIMIT 1),
          (SELECT content FROM turns WHERE session_id = b.root_session_id AND role = 'user' ORDER BY position LIMIT 1)) END AS lineage_first,
        CASE WHEN b.parent_session_id IS NOT NULL AND l.title IS NULL THEN (SELECT COUNT(*) FROM conversation_branches r
          JOIN sessions rs ON rs.session_id = r.session_id WHERE r.root_session_id = b.root_session_id
            AND (rs.started_at < s.started_at OR (rs.started_at = s.started_at AND rs.rowid <= s.rowid))) END AS lineage_number,
        COALESCE(NULLIF(b.draft, ''), (SELECT user_text FROM conversation_entries WHERE session_id = s.session_id ORDER BY position DESC LIMIT 1), '') AS last_message
      FROM sessions s LEFT JOIN conversation_branches b ON b.session_id = s.session_id
        LEFT JOIN conversation_draft_tracks picked ON picked.session_id = s.session_id
        LEFT JOIN conversation_labels l ON l.session_id = s.session_id
      WHERE s.route_key = ? AND (
        EXISTS (SELECT 1 FROM conversation_entries WHERE session_id = s.session_id) OR
        EXISTS (SELECT 1 FROM turns WHERE session_id = s.session_id) OR b.draft != '' OR json_array_length(b.queued_json) > 0 OR
          EXISTS (SELECT 1 FROM session_inputs WHERE session_id = s.session_id AND state IN ('queued', 'held')))
      ORDER BY l.pinned_at IS NULL, updated_at DESC, s.started_at DESC, s.rowid DESC LIMIT ?
    `).all(route, bounded).map(row => {
      // An unnamed conversation shows its first message, cut short.
      const title = row.label_title ?? shortConversationTitle(row.first_text);
      // A branch starts with its parent's first message, so an unnamed one would share its parent's title.
      // It shows its lineage's title and its place in that lineage instead, "Late night #2"; a name the
      // listener gives it replaces both.
      const lineage = row.lineage_label || shortConversationTitle(row.lineage_first) || title;
      return {
        session_id: row.session_id, started_at: row.started_at, updated_at: row.updated_at,
        turn_count: row.turn_count, title: row.lineage_number ? `${lineage} #${row.lineage_number}` : title,
        custom_title: row.custom_title === 1, pinned_at: row.pinned_at ?? null, folder_id: row.folder_id ?? null,
        ...(row.parent_session_id ? { parent_session_id: row.parent_session_id, last_message: row.last_message } : {}),
      };
    });
  }

  // The first message and reply of a conversation the model may name: one with no name, no parent and
  // exactly one finished reply. Null for any other, so each conversation is named at most once.
  untitledConversationStart(sessionId, { routeKey = "local:main" } = {}) {
    this.#assertOpen();
    const id = cleanSessionId(sessionId);
    const route = cleanText(routeKey, 128, "Session route");
    const row = this.#database.prepare(`SELECT
        (SELECT title FROM conversation_labels WHERE session_id = s.session_id) AS title,
        (SELECT parent_session_id FROM conversation_branches WHERE session_id = s.session_id) AS parent_session_id,
        (SELECT COUNT(*) FROM conversation_entries WHERE session_id = s.session_id AND outcome = 'completed' AND assistant_text != '') AS replies
      FROM sessions s WHERE s.session_id = ? AND s.route_key = ?`).get(id, route);
    if (!row || row.title !== null || row.parent_session_id || row.replies !== 1) return null;
    const entry = this.#database.prepare(`SELECT user_text, assistant_text FROM conversation_entries
      WHERE session_id = ? AND outcome = 'completed' AND assistant_text != '' LIMIT 1`).get(id);
    return { user: entry.user_text, assistant: entry.assistant_text };
  }

  sessionExists(sessionId) {
    this.#assertOpen();
    return Boolean(this.#database.prepare("SELECT 1 FROM sessions WHERE session_id = ?").get(sessionId));
  }

  // With ifUntitled, a conversation that already has a name keeps it and this returns null: the model's
  // name never replaces one the listener gave, even one given while the model was choosing.
  labelConversation(sessionId, patch, { routeKey = "local:main", ifUntitled = false } = {}) {
    this.#assertOpen();
    const id = cleanSessionId(sessionId);
    const route = cleanText(routeKey, 128, "Session route");
    const label = normalizeConversationLabel(patch);
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      if (!this.#database.prepare("SELECT 1 FROM sessions WHERE session_id = ? AND route_key = ?").get(id, route)) {
        throw new Error("Saved conversation not found for this route.");
      }
      if (label.folderId && !this.#database.prepare("SELECT 1 FROM conversation_folders WHERE folder_id = ?").get(label.folderId)) {
        throw new Error("Conversation folder not found.");
      }
      const current = this.#database.prepare("SELECT title, pinned_at, folder_id FROM conversation_labels WHERE session_id = ?").get(id);
      if (ifUntitled && (current?.title ?? null) !== null) {
        this.#database.exec("COMMIT");
        return null;
      }
      const next = {
        title: label.title !== undefined ? label.title : current?.title ?? null,
        // Pinning again keeps the first pin time.
        pinned_at: label.pinned === undefined ? current?.pinned_at ?? null
          : label.pinned ? current?.pinned_at ?? isoTimestamp(this.#clock) : null,
        folder_id: label.folderId !== undefined ? label.folderId : current?.folder_id ?? null,
      };
      if (next.title === null && next.pinned_at === null && next.folder_id === null) {
        this.#database.prepare("DELETE FROM conversation_labels WHERE session_id = ?").run(id);
      } else {
        this.#database.prepare(`INSERT INTO conversation_labels(session_id, title, pinned_at, folder_id) VALUES (?, ?, ?, ?)
          ON CONFLICT(session_id) DO UPDATE SET title = excluded.title, pinned_at = excluded.pinned_at, folder_id = excluded.folder_id`)
          .run(id, next.title, next.pinned_at, next.folder_id);
      }
      this.#database.exec("COMMIT");
      return { session_id: id, ...next };
    } catch (error) { rollBack(this.#database); throw error; }
  }

  listConversationFolders() {
    this.#assertOpen();
    return this.#database.prepare(`SELECT folder_id, name, position, created_at FROM conversation_folders
      ORDER BY position, created_at, folder_id`).all().map(row => ({ ...row }));
  }

  // Without a folder ID this creates a folder; with one it renames or moves that folder.
  saveConversationFolder(folder) {
    this.#assertOpen();
    const { folderId, name, position } = normalizeConversationFolder(folder);
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      let id = folderId;
      if (id) {
        const changed = this.#database.prepare("UPDATE conversation_folders SET name = ?, position = COALESCE(?, position) WHERE folder_id = ?")
          .run(name, position ?? null, id);
        if (changed.changes !== 1) throw new Error("Conversation folder not found.");
      } else {
        id = randomUUID();
        const last = this.#database.prepare("SELECT MAX(position) AS position FROM conversation_folders").get().position;
        this.#database.prepare("INSERT INTO conversation_folders(folder_id, name, position, created_at) VALUES (?, ?, ?, ?)")
          .run(id, name, position ?? (last === null ? 0 : last + 1), isoTimestamp(this.#clock));
      }
      const row = this.#database.prepare("SELECT folder_id, name, position, created_at FROM conversation_folders WHERE folder_id = ?").get(id);
      this.#database.exec("COMMIT");
      return { ...row };
    } catch (error) { rollBack(this.#database); throw error; }
  }

  // Deleting a folder keeps its conversations; they return to the unfiled list.
  deleteConversationFolder(folderId) {
    this.#assertOpen();
    const id = cleanText(folderId, 128, "Folder ID");
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const unfiled = this.#database.prepare("UPDATE conversation_labels SET folder_id = NULL WHERE folder_id = ?").run(id).changes;
      this.#database.prepare("DELETE FROM conversation_labels WHERE title IS NULL AND pinned_at IS NULL AND folder_id IS NULL").run();
      const deleted = this.#database.prepare("DELETE FROM conversation_folders WHERE folder_id = ?").run(id).changes === 1;
      this.#database.exec("COMMIT");
      return { deleted, folder_id: id, unfiled };
    } catch (error) { rollBack(this.#database); throw error; }
  }

  #archiveSkillsWithoutRemainingEvidence(episodePredicate, values, timestamp) {
    const episodeSet = `SELECT episode_id FROM episodes WHERE ${episodePredicate}`;
    const affected = this.#database.prepare(`
      SELECT DISTINCT name FROM learned_skill_episode_refs
      WHERE episode_id IN (${episodeSet})
    `).all(...values);
    const remains = this.#database.prepare(`
      SELECT 1 FROM learned_skill_episode_refs
      WHERE name = ? AND episode_id NOT IN (${episodeSet})
      LIMIT 1
    `);
    for (const { name } of affected) {
      if (remains.get(name, ...values)) continue;
      this.#database.prepare(`
        UPDATE learned_skills
        SET status = 'archived', archived_at = ?, updated_at = ?
        WHERE name = ? AND status = 'active'
      `).run(timestamp, timestamp, name);
    }
    this.#database.prepare(`
      DELETE FROM learned_skill_episode_refs WHERE episode_id IN (${episodeSet})
    `).run(...values);
  }

  // Removes one conversation and its transcript but keeps durable memories, so a
  // preference stated in it still holds. Its branches stay, re-parented and re-rooted.
  deleteConversation(sessionId, { routeKey = "local:main" } = {}) {
    this.#assertOpen();
    const id = cleanSessionId(sessionId);
    const route = cleanText(routeKey, 128, "Session route");
    const run = (sql, ...values) => this.#database.prepare(sql).run(...values).changes;
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const session = this.#database.prepare("SELECT status FROM sessions WHERE session_id = ? AND route_key = ?").get(id, route);
      if (!session) throw new Error("Saved conversation not found for this route.");
      // The terminal and the App both show the active one, and a reply may still run in another one.
      if (session.status === "active" || this.#replyElsewhere(id)) throw new Error("This conversation is open in another Moondog window or terminal.");
      // Foreign keys are checked at once, so every reference to the session goes before its row.
      const parent = this.#database.prepare("SELECT parent_session_id FROM conversation_branches WHERE session_id = ?").get(id)?.parent_session_id ?? null;
      const reparented = run("UPDATE conversation_branches SET parent_session_id = ? WHERE parent_session_id = ?", parent, id);
      const heir = this.#database.prepare(`SELECT b.session_id FROM conversation_branches b JOIN sessions s ON s.session_id = b.session_id
        WHERE b.root_session_id = ? AND b.session_id != ? ORDER BY s.started_at, s.rowid LIMIT 1`).get(id, id)?.session_id;
      if (heir) run("UPDATE conversation_branches SET root_session_id = ? WHERE root_session_id = ? AND session_id != ?", heir, id, id);
      // Dialogue episodes hold the raw user text. With no session they would be recalled
      // in every conversation, so they go; explicit memories and retractions stay.
      this.#archiveSkillsWithoutRemainingEvidence(
        "session_id = ? AND kind = 'dialogue'",
        [id],
        isoTimestamp(this.#clock),
      );
      run(`DELETE FROM claim_episode_refs WHERE episode_id IN
        (SELECT episode_id FROM episodes WHERE session_id = ? AND kind = 'dialogue')`, id);
      run("DELETE FROM episodes WHERE session_id = ? AND kind = 'dialogue'", id);
      run("UPDATE episodes SET session_id = NULL WHERE session_id = ?", id);
      run("UPDATE memory_claims SET source_session_id = NULL WHERE source_session_id = ?", id);
      for (const table of ["conversation_labels", "conversation_writers", "conversation_entries", "turns", "conversation_branches", "sessions"]) {
        run(`DELETE FROM ${table} WHERE session_id = ?`, id);
      }
      this.#database.exec("COMMIT");
      return { deleted: true, session_id: id, reparented };
    } catch (error) { rollBack(this.#database); throw error; }
  }

  resumeSession(sessionId, { routeKey = "local:main" } = {}) {
    this.#assertOpen();
    cleanSessionId(sessionId);
    const route = cleanText(routeKey, 128, "Session route");
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const session = this.#database
        .prepare(`
          SELECT session_id, route_key, started_at, status
          FROM sessions
          WHERE session_id = ? AND route_key = ?
        `)
        .get(sessionId, route);
      if (!session) throw new Error("Saved conversation not found for this route.");
      if (session.status !== "active") {
        const timestamp = isoTimestamp(this.#clock);
        this.#database
          .prepare(`
            UPDATE sessions
            SET ended_at = ?, close_reason = 'resume_session', status = 'closed'
            WHERE route_key = ? AND status = 'active'
          `)
          .run(timestamp, route);
        this.#database
          .prepare(`
            UPDATE sessions
            SET ended_at = NULL, close_reason = NULL, status = 'active'
            WHERE session_id = ? AND route_key = ?
          `)
          .run(sessionId, route);
      }
      this.#database.exec("COMMIT");
      return {
        session_id: session.session_id,
        route_key: session.route_key,
        started_at: session.started_at,
      };
    } catch (error) {
      rollBack(this.#database);
      throw error;
    }
  }

  rotateSession(routeKey = "local:main", reason = "new_session") {
    this.#assertOpen();
    const route = cleanText(routeKey, 128, "Session route");
    const closeReason = cleanText(reason, 64, "Session close reason");
    const timestamp = isoTimestamp(this.#clock);
    const sessionId = randomUUID();
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.#database
        .prepare(`
          UPDATE sessions
          SET ended_at = ?, close_reason = ?, status = 'closed'
          WHERE route_key = ? AND status = 'active'
        `)
        .run(timestamp, closeReason, route);
      this.#database
        .prepare(`
          INSERT INTO sessions(session_id, route_key, started_at, status)
          VALUES (?, ?, ?, 'active')
        `)
        .run(sessionId, route, timestamp);
      this.#database.exec("COMMIT");
      return {
        session_id: sessionId,
        route_key: route,
        started_at: timestamp,
      };
    } catch (error) {
      rollBack(this.#database);
      throw error;
    }
  }

  closeSession(sessionId, reason = "closed") {
    this.#assertOpen();
    const endedAt = isoTimestamp(this.#clock);
    const result = this.#database
      .prepare(`
        UPDATE sessions
        SET ended_at = ?, close_reason = ?, status = 'closed'
        WHERE session_id = ? AND status = 'active'
      `)
      .run(endedAt, cleanText(reason, 64, "Session close reason"), sessionId);
    return { closed: result.changes === 1, ended_at: endedAt };
  }

  appendCompletedTurn(sessionId, { user, assistant }) {
    return this.commitCompletedPrompt(sessionId, { user, assistant });
  }

  // turnId names the user turn; the application passes the conversation entry's own id, so an
  // edit can find this exchange in the prompt log.
  commitCompletedPrompt(
    sessionId,
    { user, assistant, memoryMutations = [], turnId = randomUUID() },
  ) {
    this.#assertOpen();
    const userText = cleanText(user, 8_000, "User turn");
    const assistantText = cleanText(assistant, 20_000, "Assistant turn");
    const createdAt = isoTimestamp(this.#clock);
    const insert = this.#database.prepare(`
      INSERT INTO turns(turn_id, session_id, position, role, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const current = this.#database
        .prepare(`
          SELECT COALESCE(MAX(position), 0) AS position
          FROM turns
          WHERE session_id = ?
        `)
        .get(sessionId);
      const userTurnId = cleanText(turnId, 128, "User turn ID");
      insert.run(
        userTurnId,
        sessionId,
        current.position + 1,
        "user",
        userText,
        createdAt,
      );
      insert.run(
        randomUUID(),
        sessionId,
        current.position + 2,
        "assistant",
        assistantText,
        createdAt,
      );
      this.#insertEpisode({
        sessionId,
        kind: "dialogue",
        sourceKind: "turn",
        sourceId: userTurnId,
        summary: userText,
        occurredAt: createdAt,
        importance: 1,
        promotionState: "none",
        timestamp: createdAt,
      });
      const memoryResults = [];
      for (const mutation of memoryMutations) {
        if (mutation?.type === "remember") {
          memoryResults.push(
            this.#applyPreparedRemember(mutation, {
              sourceId: userTurnId,
              timestamp: createdAt,
            }),
          );
        } else if (mutation?.type === "forget") {
          memoryResults.push(
            this.#applyPreparedForget(mutation, {
              sourceId: userTurnId,
              timestamp: createdAt,
            }),
          );
        } else {
          throw new TypeError("Memory mutation is invalid");
        }
      }
      this.#database.exec("COMMIT");
      return {
        recorded: true,
        turns: 2,
        episodes: 1 + memoryResults.length,
        memory_results: memoryResults,
      };
    } catch (error) {
      rollBack(this.#database);
      throw error;
    }
  }

  commitMemoryMutations(memoryMutations) {
    this.#assertOpen();
    const timestamp = isoTimestamp(this.#clock);
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const results = memoryMutations.map((mutation) => {
        if (mutation?.type === "remember") return this.#applyPreparedRemember(mutation, { timestamp });
        if (mutation?.type === "forget") return this.#applyPreparedForget(mutation, { timestamp });
        throw new TypeError("Memory mutation is invalid");
      });
      this.#database.exec("COMMIT");
      return results;
    } catch (error) {
      rollBack(this.#database);
      throw error;
    }
  }

  readSessionTurns(sessionId, { limit = 40 } = {}) {
    this.#assertOpen();
    const bounded = Math.max(1, Math.min(Number(limit) || 40, 100));
    return this.#database
      .prepare(`
        SELECT role, content, created_at
        FROM turns
        WHERE session_id = ?
        ORDER BY position DESC
        LIMIT ?
      `)
      .all(sessionId, bounded)
      .reverse()
      .map((turn) => ({
        role: turn.role,
        text: turn.content,
        created_at: turn.created_at,
      }));
  }

  #ensureConversation(sessionId) {
    const exists = this.#database.prepare("SELECT 1 FROM conversation_branches WHERE session_id = ?").get(sessionId);
    if (exists) {
      // A process can exit after saving part of its answer. Preserve the last text and any
      // confirmed playback action. All callers hold a transaction while recovering the entry.
      const writers = this.#database.prepare(`SELECT e.entry_id, e.assistant_text, w.pid FROM conversation_writers w
        JOIN conversation_entries e USING (entry_id) WHERE w.session_id = ? AND w.pid != ? AND e.outcome = 'running'`).all(sessionId, this.#processId);
      for (const { entry_id, assistant_text, pid } of writers) {
        if (this.#writerIsAlive(pid)) continue;
        this.#database.prepare("UPDATE conversation_entries SET outcome = 'interrupted', assistant_text = ? WHERE entry_id = ?")
          .run(unfinishedConversationReply(assistant_text), entry_id);
        this.#database.prepare("DELETE FROM conversation_writers WHERE entry_id = ?").run(entry_id);
      }
      return;
    }
    this.#database.prepare(`INSERT INTO conversation_branches(session_id, root_session_id) VALUES (?, ?)`).run(sessionId, sessionId);
    // Import only an old session's rendered text, never tool messages or plans.
    const legacy = this.#database.prepare("SELECT * FROM turns WHERE session_id = ? ORDER BY position").all(sessionId);
    const insert = this.#database.prepare(`INSERT INTO conversation_entries
      (entry_id, session_id, position, user_text, assistant_text, outcome, transient, created_at)
      VALUES (?, ?, ?, ?, ?, 'completed', 0, ?)`);
    for (let index = 0, position = 1; index < legacy.length; index += 1) {
      const user = legacy[index];
      if (user.role !== 'user') continue;
      const assistant = legacy[index + 1]?.role === 'assistant' ? legacy[++index].content : '';
      insert.run(user.turn_id, sessionId, position++, user.content, assistant, user.created_at);
    }
  }

  // Accepts a message once per command ID. The same command again returns the first acceptance.
  acceptSessionInput({ runId, sessionId, commandId, text, kind = "message", extras = {} }) {
    this.#assertOpen();
    // Images can go without words.
    if (typeof text !== "string" || (!text.trim() && !extras.imageNames?.length) || text.length > 8_000) throw new TypeError("Conversation input is invalid");
    const extrasJson = JSON.stringify(extras);
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const now = this.#clock();
      // Finished rows only answer a retry, and nothing retries after a day.
      this.#database.prepare("DELETE FROM session_inputs WHERE state IN ('started', 'withdrawn') AND created_at <= ?")
        .run(new Date(now.getTime() - SESSION_INPUT_RETRY_MS).toISOString());
      const earlier = this.#database.prepare("SELECT * FROM session_inputs WHERE command_id = ?").get(commandId);
      if (earlier && (earlier.session_id !== sessionId || earlier.text !== text || earlier.kind !== kind || earlier.extras_json !== extrasJson)) {
        throw Object.assign(new Error("This command ID was already used for another message."), { code: "command_reused" });
      }
      if (!earlier) {
        this.#ensureConversation(sessionId);
        this.#insertSessionInput({ runId, sessionId, commandId, text, kind, extrasJson, state: "queued" });
      }
      this.#database.exec("COMMIT");
      return earlier ? { runId: earlier.run_id, state: earlier.state, duplicate: true } : { runId, state: "queued", duplicate: false };
    } catch (error) { rollBack(this.#database); throw error; }
  }

  #insertSessionInput({ runId, sessionId, commandId, text, kind, extrasJson = "{}", state }) {
    this.#database.prepare(`INSERT INTO session_inputs(run_id, session_id, command_id, position, kind, state, text, extras_json, pid, created_at)
      VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM session_inputs WHERE session_id = ?), ?, ?, ?, ?, ?, ?)`)
      .run(runId, sessionId, commandId, sessionId, kind, state, text, extrasJson, this.#processId, isoTimestamp(this.#clock));
  }

  // The messages waiting in a conversation that this process may send, oldest first. Those left by a process
  // that ended become this one's, held. Another live process keeps its own. The desktop has no slash commands,
  // so with commands: false they stay for the terminal, as do messages an older terminal saved with the draft.
  takeOverSessionInputs(sessionId, { commands = true } = {}) {
    this.#assertOpen();
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.#ensureConversation(sessionId);
      const kinds = commands ? ["message", "command"] : ["message"];
      const left = this.#database.prepare(`SELECT run_id, pid FROM session_inputs WHERE session_id = ? AND pid != ?
        AND state IN ('queued', 'held', 'starting') AND kind IN (${kinds.map(() => "?").join(", ")})`).all(sessionId, this.#processId, ...kinds);
      const adopt = this.#database.prepare("UPDATE session_inputs SET pid = ?, state = 'held' WHERE run_id = ?");
      for (const { run_id, pid } of left) if (!this.#writerIsAlive(pid)) adopt.run(this.#processId, run_id);
      if (commands) {
        const saved = this.#database.prepare("SELECT queued_json FROM conversation_branches WHERE session_id = ?").get(sessionId).queued_json;
        for (const text of JSON.parse(saved)) {
          if (!text) continue;
          this.#insertSessionInput({ runId: randomUUID(), sessionId, commandId: randomUUID(), text, kind: text.startsWith("/") ? "command" : "message", state: "held" });
        }
        if (saved !== "[]") this.#database.prepare("UPDATE conversation_branches SET queued_json = '[]' WHERE session_id = ?").run(sessionId);
      }
      const rows = this.#database.prepare(`SELECT run_id, command_id, kind, state, text, extras_json FROM session_inputs WHERE session_id = ? AND pid = ?
        AND state IN ('queued', 'held') AND kind IN (${kinds.map(() => "?").join(", ")}) ORDER BY position`).all(sessionId, this.#processId, ...kinds);
      this.#database.exec("COMMIT");
      return rows.map((row) => ({ runId: row.run_id, commandId: row.command_id, kind: row.kind, held: row.state === "held", text: row.text, extras: JSON.parse(row.extras_json) }));
    } catch (error) { rollBack(this.#database); throw error; }
  }

  // Moves this process's message on: "starting" before its agent runs, "queued" when it goes back to the
  // queue, "withdrawn" when it will not be sent. False when it already began or is another process's.
  moveSessionInput(runId, state) {
    this.#assertOpen();
    const from = { starting: ["queued", "held"], queued: ["starting"], withdrawn: ["queued", "held", "starting"] }[state];
    if (!from) throw new TypeError("Conversation input state is invalid");
    return this.#database.prepare(`UPDATE session_inputs SET state = ? WHERE run_id = ? AND pid = ? AND state IN (${from.map(() => "?").join(", ")})`)
      .run(state, runId, this.#processId, ...from).changes === 1;
  }

  // With a runId, the accepted message and its entry change together and share that ID.
  beginConversationEntry(sessionId, user, libraryRef = null, listenerText = user, runId = null) {
    this.#assertOpen();
    if (typeof user !== 'string' || !user.trim() || user.length > 8_000) throw new TypeError("Conversation input is invalid");
    const text = user;
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.#ensureConversation(sessionId);
      if (this.#replyElsewhere(sessionId)) {
        throw Object.assign(new Error("Moondog is answering in this conversation in another window or terminal."), { code: "conversation_busy" });
      }
      const position = this.#database.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS n FROM conversation_entries WHERE session_id = ?").get(sessionId).n;
      if (runId && this.#database.prepare("UPDATE session_inputs SET state = 'started' WHERE run_id = ? AND session_id = ? AND pid = ? AND state = 'starting'")
        .run(runId, sessionId, this.#processId).changes !== 1) {
        throw Object.assign(new Error("This message was already sent or taken back."), { code: "input_not_waiting" });
      }
      const entryId = runId ?? randomUUID();
      this.#database.prepare(`INSERT INTO conversation_entries(entry_id, session_id, position, user_text, outcome, created_at)
        VALUES (?, ?, ?, ?, 'running', ?)`).run(entryId, sessionId, position, text, isoTimestamp(this.#clock));
      if (libraryRef) this.#database.prepare("INSERT INTO conversation_library_refs(entry_id, ref) VALUES (?, ?)").run(entryId, libraryRef);
      this.#database.prepare("INSERT INTO conversation_writers(entry_id, session_id, pid) VALUES (?, ?, ?)").run(entryId, sessionId, this.#processId);
      // Another client can be composing a new request while this one sends a queued turn.
      this.#database.prepare(`UPDATE conversation_branches SET draft = '' WHERE session_id = ? AND draft = ?
        AND NOT EXISTS (SELECT 1 FROM conversation_draft_library WHERE session_id = ? AND ref IS NOT ?)`)
        .run(sessionId, listenerText, sessionId, libraryRef ?? null);
      this.#database.exec("COMMIT");
      return entryId;
    } catch (error) { rollBack(this.#database); throw error; }
  }

  #saveListeningMoment(sessionId, entryId, status, snapshot, now) {
    // Anchor expiry to when the listener spoke, even if playback or the reply took a long time.
    const oldest = new Date(Date.parse(now) - LISTENING_MOMENT_TTL_MS).toISOString();
    this.#database.prepare(`INSERT INTO conversation_listening_moments(entry_id, expires_at, snapshot_json)
      SELECT entry_id, strftime('%Y-%m-%dT%H:%M:%fZ', created_at, ?), ? FROM conversation_entries
      WHERE session_id = ? AND entry_id = ? AND outcome = ? AND created_at > ?
      ON CONFLICT(entry_id) DO UPDATE SET snapshot_json = excluded.snapshot_json`)
      .run(`+${LISTENING_MOMENT_TTL_MS / 1000} seconds`, snapshot, sessionId, entryId, status, oldest);
  }

  recordListeningAction(sessionId, entryId, action) {
    this.#assertOpen();
    const snapshot = listeningMomentJson({ queue_action: action });
    if (snapshot) this.#saveListeningMoment(sessionId, entryId, "running", snapshot, isoTimestamp(this.#clock));
  }

  finishConversationEntry(sessionId, entryId, { text = '', status = 'failed', transient = false, listeningMoment, confirmedAction } = {}) {
    this.#assertOpen();
    if (!['completed', 'aborted', 'interrupted', 'failed'].includes(status) || typeof text !== 'string' || text.length > 40_000) {
      throw new TypeError("Conversation outcome is invalid");
    }
    const snapshot = listeningMomentJson(status === "completed" ? listeningMoment : confirmedAction && { queue_action: confirmedAction });
    const now = isoTimestamp(this.#clock);
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const update = this.#database.prepare(`UPDATE conversation_entries SET assistant_text = ?, outcome = ?, transient = ?
        WHERE session_id = ? AND entry_id = ? AND outcome = 'running'`).run(text, status, transient ? 1 : 0, sessionId, entryId);
      if (!update.changes) throw new Error("Conversation turn is no longer active");
      this.#database.prepare("DELETE FROM conversation_writers WHERE entry_id = ?").run(entryId);
      this.#database.prepare("DELETE FROM conversation_listening_moments WHERE expires_at <= ?").run(now);
      if (snapshot) this.#saveListeningMoment(sessionId, entryId, status, snapshot, now);
      else if (status === "completed") this.#database.prepare("DELETE FROM conversation_listening_moments WHERE entry_id = ?").run(entryId);
      this.#database.exec("COMMIT");
    } catch (error) { rollBack(this.#database); throw error; }
  }

  readListeningMoment(sessionId, now = this.#clock()) {
    this.#assertOpen();
    const at = cleanTimestamp(now, "Listening moment time");
    if (!at) return null;
    // A completed entry with no snapshot is a clear, including a completion from an older core.
    const entries = this.#database.prepare(`SELECT e.outcome, m.expires_at, m.snapshot_json FROM conversation_entries e
      LEFT JOIN conversation_listening_moments m USING (entry_id)
      WHERE e.session_id = ? AND (e.outcome = 'completed' OR m.entry_id IS NOT NULL)
      ORDER BY e.position DESC`).iterate(cleanSessionId(sessionId));
    let expired = false;
    const moment = restoreListeningMoment(entries, row => {
      if (!row.snapshot_json) return null;
      if (row.expires_at > at) return JSON.parse(row.snapshot_json);
      expired = true;
      return null;
    });
    // A caller may check another time. Prune only what has expired on the store's own clock.
    if (expired) this.#database.prepare("DELETE FROM conversation_listening_moments WHERE expires_at <= ?").run(isoTimestamp(this.#clock));
    return moment;
  }

  // The reply so far, so another Moondog window or terminal can show it while it grows.
  showConversationProgress(sessionId, entryId, text) {
    this.#assertOpen();
    if (typeof text !== 'string') throw new TypeError("Conversation progress is invalid");
    this.#database.prepare(`UPDATE conversation_entries SET assistant_text = ?
      WHERE session_id = ? AND entry_id = ? AND outcome = 'running'`).run(text.slice(0, 40_000), sessionId, entryId);
  }

  readConversationEntries(sessionId, { limit = 200 } = {}) {
    this.#assertOpen();
    this.#database.exec("BEGIN IMMEDIATE");
    try { this.#ensureConversation(sessionId); this.#database.exec("COMMIT"); }
    catch (error) { rollBack(this.#database); throw error; }
    const bounded = Math.max(1, Math.min(Math.trunc(Number(limit)) || 200, 500));
    return this.#database.prepare(`SELECT entry_id, user_text, assistant_text, outcome, transient, created_at, ref
      FROM conversation_entries LEFT JOIN conversation_library_refs USING (entry_id)
      WHERE session_id = ? ORDER BY position DESC LIMIT ?`).all(sessionId, bounded).reverse()
      .map(({ ref, ...row }) => ({ ...row, ...(ref ? { library_ref: ref } : {}), transient: row.transient === 1 }));
  }

  conversationPending(sessionId, pending, { expectedDraft, expectedLibraryRef } = {}) {
    this.#assertOpen();
    if (pending !== undefined && (typeof pending?.draft !== 'string' || pending.draft.length > 8_000 ||
        (pending.queued !== undefined && (!Array.isArray(pending.queued) || pending.queued.length > 30 ||
          pending.queued.some(text => typeof text !== 'string' || text.length > 8_000))))) throw new TypeError("Conversation draft is invalid");
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.#ensureConversation(sessionId);
      if (pending !== undefined) {
        const { changes } = this.#database.prepare(`UPDATE conversation_branches SET draft = ?, queued_json = COALESCE(?, queued_json)
          WHERE session_id = ? AND (? IS NULL OR draft = ?) AND
            (? = 0 OR (SELECT ref FROM conversation_draft_library WHERE session_id = ?) IS ?)`)
          .run(pending.draft, pending.queued === undefined ? null : JSON.stringify(pending.queued), sessionId, expectedDraft ?? null, expectedDraft ?? null,
            Number(expectedLibraryRef !== undefined), sessionId, expectedLibraryRef ?? null);
        if (changes && pending.profileSeed) {
          const { subjectId, label, artistCredit } = pending.profileSeed;
          this.#database.prepare("INSERT INTO conversation_draft_tracks(session_id, subject_id, title, artist) VALUES (?, ?, ?, ?)")
            .run(sessionId, subjectId, label, artistCredit);
        }
        if (changes && pending.libraryLocation) {
          this.#database.prepare(`INSERT INTO conversation_draft_library(session_id, ref, label) VALUES (?, ?, ?)
            ON CONFLICT(session_id) DO UPDATE SET ref = excluded.ref, label = excluded.label`)
            .run(sessionId, pending.libraryLocation.ref, pending.libraryLocation.label);
        }
      }
      const row = this.#database.prepare(`SELECT b.draft, b.queued_json, t.subject_id, t.title, t.artist, l.ref, l.label
        FROM conversation_branches b LEFT JOIN conversation_draft_tracks t USING(session_id)
        LEFT JOIN conversation_draft_library l USING(session_id) WHERE b.session_id = ?`).get(sessionId);
      const waiting = this.#database.prepare("SELECT text FROM session_inputs WHERE session_id = ? AND state IN ('queued', 'held') ORDER BY position").all(sessionId);
      this.#database.exec("COMMIT");
      return { draft: row.draft, queued: [...waiting.map(({ text }) => text), ...JSON.parse(row.queued_json)],
        ...(row.ref ? { libraryLocation: { ref: row.ref, label: row.label } } : {}),
        ...(row.subject_id ? { profileSeed: { subjectId: row.subject_id, entityType: "track", label: row.title, artistCredit: row.artist } } : {}) };
    } catch (error) { rollBack(this.#database); throw error; }
  }

  // Edit, in place: the selected message and everything after it leave the conversation, and the
  // message comes back as the draft to change and send again. A branch is how an original is kept.
  // Saved preferences stay, as Spotify actions stay done.
  rewindConversation(sessionId, entryId) {
    this.#assertOpen();
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.#ensureConversation(sessionId);
      if (this.#replyElsewhere(sessionId)) {
        throw Object.assign(new Error("Moondog is answering in this conversation in another window or terminal."), { code: "conversation_busy" });
      }
      const selected = this.#database.prepare("SELECT * FROM conversation_entries WHERE session_id = ? AND entry_id = ?").get(sessionId, entryId);
      if (!selected) throw new Error("The selected turn is no longer available");
      // The prompt log holds the same exchanges for recall, so they leave it too, with their dialogue
      // episodes. A logged message carries its entry's id; one logged before that is found by its time.
      const first = this.#database.prepare(`SELECT MIN(position) AS position FROM turns WHERE session_id = ? AND role = 'user' AND (
          turn_id IN (SELECT entry_id FROM conversation_entries WHERE session_id = ? AND position >= ?)
          OR (created_at >= ? AND turn_id NOT IN (SELECT entry_id FROM conversation_entries WHERE session_id = ? AND position < ?)))`)
        .get(sessionId, sessionId, selected.position, selected.created_at, sessionId, selected.position).position;
      if (first !== null) {
        const replaced = "SELECT turn_id FROM turns WHERE session_id = ? AND role = 'user' AND position >= ?";
        const dialogue = `SELECT episode_id FROM episodes WHERE kind = 'dialogue' AND source_kind = 'turn' AND source_id IN (${replaced})`;
        this.#archiveSkillsWithoutRemainingEvidence(
          `kind = 'dialogue' AND source_kind = 'turn' AND source_id IN (${replaced})`,
          [sessionId, first],
          isoTimestamp(this.#clock),
        );
        this.#database.prepare(`DELETE FROM claim_episode_refs WHERE episode_id IN (${dialogue})`).run(sessionId, first);
        this.#database.prepare(`DELETE FROM episodes WHERE episode_id IN (${dialogue})`).run(sessionId, first);
        this.#database.prepare("DELETE FROM turns WHERE session_id = ? AND position >= ?").run(sessionId, first);
      }
      this.#database.prepare(`DELETE FROM conversation_writers WHERE entry_id IN
        (SELECT entry_id FROM conversation_entries WHERE session_id = ? AND position >= ?)`).run(sessionId, selected.position);
      this.#database.prepare("DELETE FROM conversation_entries WHERE session_id = ? AND position >= ?").run(sessionId, selected.position);
      this.#database.prepare("UPDATE conversation_branches SET draft = ? WHERE session_id = ?").run(selected.user_text, sessionId);
      this.#database.exec("COMMIT");
      return { session_id: sessionId, draft: selected.user_text };
    } catch (error) { rollBack(this.#database); throw error; }
  }

  // Branch: a new conversation that goes on from a reply, with a copy of everything up to it. The
  // original stays as it is, and the branch becomes the one both the terminal and the App show.
  branchConversation(sessionId, entryId, { routeKey = 'local:main' } = {}) {
    this.#assertOpen();
    const route = cleanText(routeKey, 128, "Session route");
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      // Another window or terminal may have opened a conversation since this one; the branch still
      // becomes the one both show.
      const original = this.#database.prepare("SELECT * FROM sessions WHERE session_id = ? AND route_key = ?").get(sessionId, route);
      if (!original) throw new Error("The selected conversation is no longer available");
      this.#ensureConversation(sessionId);
      const selected = this.#database.prepare("SELECT * FROM conversation_entries WHERE session_id = ? AND entry_id = ?").get(sessionId, entryId);
      if (!selected) throw new Error("The selected turn is no longer available");
      if (selected.outcome === 'running' && this.#database.prepare("SELECT 1 FROM conversation_writers WHERE entry_id = ?").get(entryId)) {
        throw new Error("Wait for the reply to finish before branching");
      }
      const root = this.#database.prepare("SELECT root_session_id FROM conversation_branches WHERE session_id = ?").get(sessionId).root_session_id;
      const createdAt = isoTimestamp(this.#clock);
      const nextId = randomUUID();
      this.#database.prepare("UPDATE sessions SET status = 'closed', ended_at = ?, close_reason = 'branch' WHERE route_key = ? AND status = 'active'").run(createdAt, route);
      this.#database.prepare("INSERT INTO sessions(session_id, route_key, started_at, status) VALUES (?, ?, ?, 'active')").run(nextId, route, createdAt);
      this.#database.prepare(`INSERT INTO conversation_branches(session_id, root_session_id, parent_session_id, source_entry_id)
        VALUES (?, ?, ?, ?)`).run(nextId, root, sessionId, entryId);
      const prefix = this.#database.prepare(`SELECT e.*, r.ref FROM conversation_entries e LEFT JOIN conversation_library_refs r USING (entry_id)
        WHERE session_id = ? AND position <= ? ORDER BY position`).all(sessionId, selected.position);
      const insert = this.#database.prepare(`INSERT INTO conversation_entries
        (entry_id, session_id, position, user_text, assistant_text, outcome, transient, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      const keepRef = this.#database.prepare("INSERT INTO conversation_library_refs(entry_id, ref) VALUES (?, ?)");
      for (const row of prefix) {
        const id = randomUUID();
        // Older journals can have partial replies without a writer ID. Only snapshot their saved
        // text: an older client may still finish its own original, but cannot finish this copy.
        const partial = row.outcome === "running";
        insert.run(id, nextId, row.position, row.user_text, partial ? unfinishedConversationReply(row.assistant_text) : row.assistant_text,
          partial ? "interrupted" : row.outcome, row.transient, row.created_at);
        if (row.ref) keepRef.run(id, row.ref);
      }
      this.#database.exec("COMMIT");
      return { session_id: nextId, route_key: route, started_at: createdAt, parent_session_id: sessionId };
    } catch (error) { rollBack(this.#database); throw error; }
  }

  prepareRemember({
    text,
    kind = "fact",
    horizon = "persistent",
    origin = "explicit_user",
    sourceSessionId,
  }) {
    this.#assertOpen();
    const content = normalizeMemoryContent(text);
    const normalizedContent = normalized(content);
    const existing = this.#database
      .prepare(`
        SELECT *
        FROM memory_claims
        WHERE status = 'active' AND normalized_content = ?
      `)
      .get(normalizedContent);
    const timestamp = isoTimestamp(this.#clock);
    const memoryId = existing?.memory_id ?? randomUUID();
    const cleanedKind = cleanKind(kind);
    const cleanedHorizon = cleanHorizon(horizon);
    const mutation = Object.freeze({
      type: "remember",
      memoryId,
      episodeId: randomUUID(),
      kind: cleanedKind,
      horizon: cleanedHorizon,
      content,
      normalizedContent,
      origin: cleanText(origin, 64, "Memory origin"),
      sourceSessionId: sourceSessionId ?? null,
    });
    const result = existing
      ? { ...publicMemory(existing), created: false }
      : {
          memory_id: memoryId,
          kind: cleanedKind,
          horizon: cleanedHorizon,
          text: content,
          created_at: timestamp,
          updated_at: timestamp,
          created: true,
        };
    return { mutation, result };
  }

  prepareForget(memoryId, { sourceSessionId } = {}) {
    this.#assertOpen();
    const cleanedId = cleanText(memoryId, 128, "Memory ID");
    const existing = this.#database
      .prepare(`
        SELECT memory_id FROM memory_claims
        WHERE memory_id = ? AND status = 'active'
      `)
      .get(cleanedId);
    return {
      mutation: existing
        ? Object.freeze({
            type: "forget",
            memoryId: cleanedId,
            episodeId: randomUUID(),
            sourceSessionId: sourceSessionId ?? null,
          })
        : null,
      result: { forgotten: existing !== undefined, memory_id: cleanedId },
    };
  }

  remember(input) {
    this.#assertOpen();
    const prepared = this.prepareRemember(input);
    const timestamp = isoTimestamp(this.#clock);
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const result = this.#applyPreparedRemember(prepared.mutation, {
        timestamp,
      });
      this.#database.exec("COMMIT");
      return result;
    } catch (error) {
      rollBack(this.#database);
      throw error;
    }
  }

  forget(memoryId, options = {}) {
    this.#assertOpen();
    const prepared = this.prepareForget(memoryId, options);
    if (!prepared.mutation) return prepared.result;
    const timestamp = isoTimestamp(this.#clock);
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const result = this.#applyPreparedForget(prepared.mutation, {
        timestamp,
      });
      this.#database.exec("COMMIT");
      return result;
    } catch (error) {
      rollBack(this.#database);
      throw error;
    }
  }

  recordEpisode(input) {
    this.#assertOpen();
    const timestamp = isoTimestamp(this.#clock);
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.#insertEpisode({ ...input, timestamp });
      this.#database.exec("COMMIT");
      return publicEpisode(row);
    } catch (error) {
      rollBack(this.#database);
      throw error;
    }
  }

  pendingReflectionEpisodes({ limit = 24, now = this.#clock() } = {}) {
    this.#assertOpen();
    const bounded = Math.max(1, Math.min(Number(limit) || 24, 24));
    const nowTimestamp = cleanTimestamp(now, "Memory reflection time");
    return this.#database
      .prepare(`
        SELECT *
        FROM episodes
        WHERE status = 'active'
          AND promotion_state = 'none'
          AND (expires_at IS NULL OR expires_at > ?)
        ORDER BY occurred_at ASC, episode_id ASC
        LIMIT ?
      `)
      .all(nowTimestamp, bounded)
      .map(reflectionEpisode);
  }

  beginReflection({
    trigger = "manual",
    workerVersion = "memory-agent/1",
    provider,
    model,
    limit = 24,
    leaseMs = 10 * 60 * 1_000,
  }) {
    this.#assertOpen();
    const triggerKind = cleanReflectionTrigger(trigger);
    const cleanedWorkerVersion = cleanText(
      workerVersion,
      64,
      "Memory worker version",
    );
    const cleanedProvider = cleanText(provider, 128, "Memory worker provider");
    const cleanedModel = cleanText(model, 256, "Memory worker model");
    const boundedLimit = Math.max(1, Math.min(Number(limit) || 24, 24));
    const boundedLeaseMs = Math.max(
      30_000,
      Math.min(Number(leaseMs) || 10 * 60 * 1_000, 60 * 60 * 1_000),
    );
    const startedAt = isoTimestamp(this.#clock);
    const leaseExpiresAt = new Date(
      Date.parse(startedAt) + boundedLeaseMs,
    ).toISOString();

    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const active = this.#database
        .prepare(`
          SELECT *
          FROM reflection_runs
          WHERE status = 'started'
          LIMIT 1
        `)
        .get();
      if (active && active.lease_expires_at > startedAt) {
        this.#database.exec("COMMIT");
        return { state: "busy", active_run: publicReflectionRun(active) };
      }
      if (active) {
        this.#database
          .prepare(`
            UPDATE reflection_runs
            SET status = 'failed', error_code = 'lease_expired', completed_at = ?
            WHERE run_id = ? AND status = 'started'
          `)
          .run(startedAt, active.run_id);
      }
      const episodes = this.#database
        .prepare(`
          SELECT *
          FROM episodes
          WHERE status = 'active'
            AND promotion_state = 'none'
            AND (expires_at IS NULL OR expires_at > ?)
          ORDER BY occurred_at ASC, episode_id ASC
          LIMIT ?
        `)
        .all(startedAt, boundedLimit);
      if (episodes.length === 0) {
        this.#database.exec("COMMIT");
        return { state: "no_work", episodes: [] };
      }
      const runId = randomUUID();
      const leaseToken = randomUUID();
      this.#database
        .prepare(`
          INSERT INTO reflection_runs(
            run_id,
            trigger_kind,
            worker_version,
            provider,
            model,
            status,
            episode_ids_json,
            lease_token,
            lease_expires_at,
            started_at
          ) VALUES (?, ?, ?, ?, ?, 'started', ?, ?, ?, ?)
        `)
        .run(
          runId,
          triggerKind,
          cleanedWorkerVersion,
          cleanedProvider,
          cleanedModel,
          JSON.stringify(episodes.map((episode) => episode.episode_id)),
          leaseToken,
          leaseExpiresAt,
          startedAt,
        );
      this.#database.exec("COMMIT");
      return {
        state: "started",
        run_id: runId,
        lease_token: leaseToken,
        episodes: episodes.map(reflectionEpisode),
        active_memories: this.listMemories({ limit: 12 }),
        active_skills: this.listLearnedSkills({ limit: 24 }).map((skill) => ({
          name: skill.name,
          description: skill.description,
        })),
      };
    } catch (error) {
      rollBack(this.#database);
      throw error;
    }
  }

  completeReflection({
    runId,
    leaseToken,
    proposals,
    dryRun = false,
  }) {
    this.#assertOpen();
    const cleanedRunId = cleanText(runId, 128, "Memory reflection run ID");
    const cleanedLeaseToken = cleanText(
      leaseToken,
      128,
      "Memory reflection lease token",
    );
    const snapshot = this.#database
      .prepare(`
        SELECT *
        FROM reflection_runs
        WHERE run_id = ? AND status = 'started' AND lease_token = ?
      `)
      .get(cleanedRunId, cleanedLeaseToken);
    if (!snapshot) throw new Error("Memory reflection run is not active");
    const episodeIds = JSON.parse(snapshot.episode_ids_json);
    const normalizedProposals = normalizeReflectionProposals(
      proposals,
      episodeIds,
    );
    const completedAt = isoTimestamp(this.#clock);
    const learnedSkills = [];
    const counts = {
      proposals: normalizedProposals.length,
      promoted_memories: 0,
      created_memories: 0,
      promoted_skills: 0,
      created_skills: 0,
      candidate_episodes: 0,
      ignored_episodes: 0,
    };

    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const active = this.#database
        .prepare(`
          SELECT run_id
          FROM reflection_runs
          WHERE run_id = ?
            AND status = 'started'
            AND lease_token = ?
            AND lease_expires_at > ?
        `)
        .get(cleanedRunId, cleanedLeaseToken, completedAt);
      if (!active) throw new Error("Memory reflection lease was lost");
      const eligibleEpisodes = this.#database
        .prepare(`
          SELECT COUNT(*) AS count
          FROM episodes
          WHERE episode_id IN (${episodeIds.map(() => "?").join(", ")})
            AND status = 'active'
            AND promotion_state = 'none'
            AND (expires_at IS NULL OR expires_at > ?)
        `)
        .get(...episodeIds, completedAt).count;
      if (eligibleEpisodes !== episodeIds.length) {
        throw new Error("Memory reflection episode checkpoint expired or changed");
      }
      if (dryRun) this.#database.exec("SAVEPOINT reflection_preview");
      const updateEpisode = this.#database.prepare(`
        UPDATE episodes
        SET promotion_state = ?
        WHERE episode_id = ? AND status = 'active' AND promotion_state = 'none'
      `);
      for (const proposal of normalizedProposals) {
        let nextState = "candidate";
        if (proposal.action === "ignore") {
          nextState = "rejected";
          counts.ignored_episodes += proposal.episode_ids.length;
        } else if (
          proposal.action === "candidate_skill" &&
          proposal.assertion_mode === "explicit" &&
          proposal.confidence >= 0.9
        ) {
          const learned = this.#applyReflectionSkillProposal(proposal, completedAt);
          if (learned.blocked) {
            nextState = "candidate";
            counts.candidate_episodes += proposal.episode_ids.length;
          } else {
            nextState = "promoted";
            counts.promoted_skills += 1;
            if (learned.created) counts.created_skills += 1;
            learnedSkills.push(learned.skill);
          }
        } else if (
          proposal.action === "candidate_memory" &&
          proposal.assertion_mode === "explicit" &&
          proposal.confidence >= 0.9
        ) {
          const promoted = this.#applyReflectionMemoryProposal(
            proposal,
            completedAt,
          );
          if (
            promoted.blocked_by_conflict ||
            promoted.blocked_by_expiry ||
            promoted.blocked_by_retraction
          ) {
            nextState = "candidate";
            counts.candidate_episodes += proposal.episode_ids.length;
          } else {
            nextState = "promoted";
            counts.promoted_memories += 1;
            if (promoted.created) counts.created_memories += 1;
          }
        } else {
          counts.candidate_episodes += proposal.episode_ids.length;
        }
        for (const episodeId of proposal.episode_ids) {
          const result = updateEpisode.run(nextState, episodeId);
          if (result.changes !== 1) {
            throw new Error("Memory reflection episode checkpoint changed");
          }
        }
      }
      if (dryRun) {
        this.#database.exec("ROLLBACK TO reflection_preview");
        this.#database.exec("RELEASE reflection_preview");
      }
      this.#database
        .prepare(`
          UPDATE reflection_runs
          SET status = ?, proposals_json = ?, counts_json = ?, completed_at = ?
          WHERE run_id = ? AND status = 'started' AND lease_token = ?
        `)
        .run(
          dryRun ? "dry_run" : "completed",
          JSON.stringify(normalizedProposals),
          JSON.stringify(counts),
          completedAt,
          cleanedRunId,
          cleanedLeaseToken,
        );
      this.#database.exec("COMMIT");
      return {
        state: dryRun ? "dry_run" : "completed",
        run_id: cleanedRunId,
        counts,
        proposals: normalizedProposals,
        learned_skills: learnedSkills,
      };
    } catch (error) {
      rollBack(this.#database);
      throw error;
    }
  }

  failReflection(runId, leaseToken, errorCode = "reflection_failed") {
    this.#assertOpen();
    const cleanedRunId = cleanText(runId, 128, "Memory reflection run ID");
    const cleanedLeaseToken = cleanText(
      leaseToken,
      128,
      "Memory reflection lease token",
    );
    const cleanedErrorCode = /^[a-z0-9_]{1,64}$/u.test(errorCode)
      ? errorCode
      : "reflection_failed";
    const completedAt = isoTimestamp(this.#clock);
    const result = this.#database
      .prepare(`
        UPDATE reflection_runs
        SET status = 'failed', error_code = ?, completed_at = ?
        WHERE run_id = ? AND status = 'started' AND lease_token = ?
      `)
      .run(
        cleanedErrorCode,
        completedAt,
        cleanedRunId,
        cleanedLeaseToken,
      );
    return { failed: result.changes === 1, run_id: cleanedRunId };
  }

  reflectionStatus({ now = this.#clock() } = {}) {
    this.#assertOpen();
    const nowTimestamp = cleanTimestamp(now, "Memory reflection status time");
    const pending = this.#database
      .prepare(`
        SELECT COUNT(*) AS count
        FROM episodes
        WHERE status = 'active'
          AND promotion_state = 'none'
          AND (expires_at IS NULL OR expires_at > ?)
      `)
      .get(nowTimestamp).count;
    const candidates = this.#database
      .prepare(`
        SELECT COUNT(*) AS count
        FROM episodes
        WHERE status = 'active' AND promotion_state = 'candidate'
      `)
      .get().count;
    const latest = this.#database
      .prepare(`
        SELECT *
        FROM reflection_runs
        ORDER BY started_at DESC, run_id DESC
        LIMIT 1
      `)
      .get();
    const state =
      latest?.status === "started"
        ? latest.lease_expires_at > nowTimestamp
          ? "running"
          : "stale"
        : latest?.status === "failed"
          ? "degraded"
          : "ready";
    return {
      state,
      pending_episodes: pending,
      candidate_episodes: candidates,
      last_run: publicReflectionRun(latest),
    };
  }

  listMemories({ limit = 12, query } = {}) {
    this.#assertOpen();
    const bounded = Math.max(1, Math.min(Number(limit) || 12, 50));
    const rows = this.#database
      .prepare(`
        SELECT *
        FROM memory_claims
        WHERE status = 'active'
        ORDER BY updated_at DESC, memory_id ASC
        LIMIT 256
      `)
      .all();
    const terms = queryTerms(query);
    const ranked = rows
      .map((row) => ({ row, score: relevanceScore(row, terms) }))
      .filter(({ score }) => terms === null || score > 0)
      .sort(
        (left, right) =>
          right.score - left.score ||
          right.row.updated_at.localeCompare(left.row.updated_at),
      );
    const evidence = this.#database.prepare(`
      SELECT episode_id
      FROM claim_episode_refs
      WHERE memory_id = ?
      ORDER BY created_at DESC
      LIMIT 8
    `);
    return ranked.slice(0, bounded).map(({ row }) => ({
      ...publicMemory(row),
      evidence_episode_ids: evidence
        .all(row.memory_id)
        .map((reference) => reference.episode_id),
    }));
  }

  recentEpisodes({
    query,
    excludeSessionId,
    includeCurrentSession = false,
    limit = 12,
    now = this.#clock(),
  } = {}) {
    this.#assertOpen();
    const bounded = Math.max(1, Math.min(Number(limit) || 12, 50));
    const nowTimestamp = cleanTimestamp(now, "Episode recall time");
    const rows = this.#database
      .prepare(`
        SELECT *
        FROM episodes
        WHERE status = 'active'
          AND (expires_at IS NULL OR expires_at > ?)
          AND (session_id IS NULL OR (session_id = ? AND ? = 1) OR COALESCE((SELECT root_session_id FROM conversation_branches b WHERE b.session_id = episodes.session_id), session_id)
            != COALESCE((SELECT root_session_id FROM conversation_branches WHERE session_id = ?), ?, ''))
        ORDER BY occurred_at DESC, episode_id ASC
        LIMIT 256
      `)
      .all(nowTimestamp, excludeSessionId ?? null, includeCurrentSession ? 1 : 0, excludeSessionId ?? null, excludeSessionId ?? null);
    const terms = queryTerms(query);
    return rows
      .map((row) => ({
        row,
        score: relevanceScore({ content: row.summary }, terms),
      }))
      .filter(
        ({ score }) => terms === null || score > 0,
      )
      .sort(
        (left, right) =>
          right.score - left.score ||
          right.row.importance - left.row.importance ||
          right.row.occurred_at.localeCompare(left.row.occurred_at),
      )
      .slice(0, bounded)
      .map(({ row }) => publicEpisode(row));
  }

  recentSessions({ excludeSessionId, limit = 2, turnsPerSession = 4 } = {}) {
    this.#assertOpen();
    const boundedSessions = Math.max(1, Math.min(Number(limit) || 2, 5));
    const boundedTurns = Math.max(
      1,
      Math.min(Number(turnsPerSession) || 4, 10),
    );
    const sessions = this.#database
      .prepare(`
        SELECT s.session_id, s.started_at, s.ended_at
        FROM sessions s
        WHERE COALESCE((SELECT root_session_id FROM conversation_branches b WHERE b.session_id = s.session_id), s.session_id)
          != COALESCE((SELECT root_session_id FROM conversation_branches WHERE session_id = ?), ?, '')
          AND EXISTS (SELECT 1 FROM turns t WHERE t.session_id = s.session_id)
        ORDER BY COALESCE(s.ended_at, s.started_at) DESC
        LIMIT ?
      `)
      .all(excludeSessionId ?? null, excludeSessionId ?? null, boundedSessions);
    const readTurns = this.#database.prepare(`
      SELECT role, content, created_at
      FROM turns
      WHERE session_id = ?
      ORDER BY position DESC
      LIMIT ?
    `);
    return sessions.map((session) => ({
      session_id: session.session_id,
      started_at: session.started_at,
      ended_at: session.ended_at,
      turns: readTurns
        .all(session.session_id, boundedTurns)
        .reverse()
        .map((turn) => ({
          role: turn.role,
          text: turn.content,
          created_at: turn.created_at,
        })),
    }));
  }

  // What the agent reads on every model request, so it is kept short: no ids it cannot use,
  // and earlier turns clipped.
  context({ query, currentSessionId } = {}) {
    this.#assertOpen();
    // Facts the memory agent drew from conversations come back only when a request is about
    // them. A fact the listener saved themselves is something they want kept in mind, so it
    // stays in view, in slots of its own so saved notes never push out a preference or a rule.
    const latest = (filter, ...values) => this.#database.prepare(`SELECT * FROM memory_claims
      WHERE status = 'active' AND ${filter} ORDER BY updated_at DESC, memory_id ASC LIMIT ?`).all(...values);
    const durableMemories = [
      ...latest("kind != 'fact'", 6),
      ...latest(`kind = 'fact' AND origin IN (${listenerSavedOrigins.map(() => "?").join(", ")})`, ...listenerSavedOrigins, 4),
    ].map(publicMemory);
    const durableIds = new Set(
      durableMemories.map((memory) => memory.memory_id),
    );
    const memory = ({ memory_id, kind, horizon, text, created_at }) => ({ memory_id, kind, horizon, text, created_at });
    return {
      durable_memories: durableMemories.map(memory),
      relevant_memories: this.listMemories({ limit: 8, query })
        .filter((candidate) => !durableIds.has(candidate.memory_id))
        .map(memory),
      recent_episodes: this.recentEpisodes({
        query,
        excludeSessionId: currentSessionId,
        limit: 10,
      }).map((episode) => ({
        kind: episode.kind,
        summary: clipped(episode.summary, 400),
        occurred_at: episode.occurred_at,
        ...(episode.expires_at ? { expires_at: episode.expires_at } : {}),
      })),
      recent_sessions: this.recentSessions({
        excludeSessionId: currentSessionId,
        limit: 2,
        turnsPerSession: 6,
      }).map((session) => ({
        started_at: session.started_at,
        ended_at: session.ended_at,
        turns: session.turns.map((turn) => ({
          ...turn,
          text: clipped(turn.text, turn.role === "assistant" ? 600 : 400),
        })),
      })),
    };
  }

  status() {
    this.#assertOpen();
    const sessions = this.#database
      .prepare("SELECT COUNT(*) AS count FROM sessions")
      .get().count;
    const turns = this.#database
      .prepare("SELECT COUNT(*) AS count FROM turns")
      .get().count;
    const memories = this.#database
      .prepare(
        "SELECT COUNT(*) AS count FROM memory_claims WHERE status = 'active'",
      )
      .get().count;
    const episodes = this.#database
      .prepare(
        "SELECT COUNT(*) AS count FROM episodes WHERE status = 'active'",
      )
      .get().count;
    return {
      state: "ready",
      sessions,
      turns,
      episodes,
      active_memories: memories,
    };
  }

  // SQLite's count of commits made by other connections, such as another Moondog window or terminal.
  // It changes when they write; this connection's own writes leave it alone. A view counts the other views'.
  dataVersion() {
    this.#assertOpen();
    if (this.#shared) return this.#shared.changes - this.#ownChanges;
    return this.#database.prepare("PRAGMA data_version").get().data_version;
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#shared) {
      this.#shared.writers.delete(this.#processId);
      if (!this.#owner) return;
      this.#shared.open = false;
    }
    this.#database.close();
  }
}

export async function openLocalMemoryStore({
  databasePath = defaultMoondogMemoryPath,
  clock,
  processId,
  // Owns the file until it closes or its process ends: every other connection is refused, whatever its version.
  exclusive = false,
} = {}) {
  const parent = path.dirname(path.resolve(databasePath));
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(parent, 0o700);

  const DatabaseSync = await databaseConstructor();
  const database = new DatabaseSync(path.resolve(databasePath));
  try {
    // An owner that is refused hears so at once.
    database.exec(`PRAGMA busy_timeout = ${exclusive ? 0 : 5000}`);
    if (exclusive) database.exec("PRAGMA locking_mode = EXCLUSIVE");
    database.exec("PRAGMA journal_mode = WAL");
    // Exclusive mode keeps the first write lock, so take one now.
    if (exclusive) database.exec("BEGIN IMMEDIATE; COMMIT");
    database.exec("PRAGMA foreign_keys = ON");
    database.exec("PRAGMA trusted_schema = OFF");
    const currentVersion = database.prepare("PRAGMA user_version").get()
      .user_version;
    if (![0, 1, 2, MOONDOG_MEMORY_SCHEMA_VERSION].includes(currentVersion)) {
      throw new Error("Memory database schema is incompatible");
    }
    database.exec(schema);
    if (currentVersion < MOONDOG_MEMORY_SCHEMA_VERSION) {
      database.exec(`PRAGMA user_version = ${MOONDOG_MEMORY_SCHEMA_VERSION}`);
    }
    if (process.platform !== "win32") {
      await chmod(path.resolve(databasePath), 0o600);
    }
    const store = new LocalMemoryStore(database, { clock, processId });
    return exclusive ? store.own() : store;
  } catch (error) {
    database.close();
    // SQLITE_BUSY and SQLITE_LOCKED, with any extended code.
    if ([5, 6].includes(error?.errcode & 0xff)) {
      throw Object.assign(new Error("Another Moondog is using this state directory."), { code: "memory_in_use" });
    }
    throw error;
  }
}
