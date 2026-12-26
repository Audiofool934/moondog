import { randomUUID } from "node:crypto";
import { rollBack } from "../core/sqlite.mjs";
import { profileDigest } from "./listener-profile-build.mjs";

const isAbort = (error) => error?.name === "AbortError" || error?.code === "ABORT_ERR";
const abandonedBefore = () => new Date(Date.now() - 24 * 3_600_000).toISOString();

// listener_profile_partitions holds page findings from builds before
// listener-synthesis/4. New builds no longer write it; it stays so existing
// databases open unchanged.
export const listenerProfileSchema = `
  CREATE TABLE IF NOT EXISTS listener_profile_builds (
    build_id TEXT PRIMARY KEY NOT NULL, subject_id TEXT NOT NULL,
    input_digest TEXT NOT NULL, model_key TEXT NOT NULL,
    lease_token TEXT NOT NULL, state TEXT NOT NULL, record_json TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS listener_profile_build_input
    ON listener_profile_builds(subject_id, input_digest, model_key);
  CREATE TABLE IF NOT EXISTS listener_profile_partitions (
    build_id TEXT NOT NULL, partition_id TEXT NOT NULL,
    review_json TEXT NOT NULL,
    PRIMARY KEY (build_id, partition_id),
    FOREIGN KEY (build_id) REFERENCES listener_profile_builds(build_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS listener_profile_partition_cache ON listener_profile_partitions(partition_id);
  CREATE TABLE IF NOT EXISTS listener_profile_revisions (
    revision_id TEXT PRIMARY KEY NOT NULL, subject_id TEXT NOT NULL,
    sequence INTEGER NOT NULL, input_digest TEXT NOT NULL, record_json TEXT NOT NULL,
    UNIQUE (subject_id, sequence)
  ) STRICT;
`;

export class ListenerProfileStore {
  constructor(database, subjectId) {
    this.database = database;
    this.subjectId = subjectId;
  }

  current() {
    const row = this.database.prepare(`SELECT record_json FROM listener_profile_revisions
      WHERE subject_id = ? ORDER BY sequence DESC LIMIT 1`).get(this.subjectId);
    return row ? JSON.parse(row.record_json) : null;
  }

  revision(id) {
    const row = this.database.prepare(`SELECT record_json FROM listener_profile_revisions
      WHERE subject_id = ? AND revision_id = ?`).get(this.subjectId, id);
    return row ? JSON.parse(row.record_json) : null;
  }

  /** When a build last started or resumed, whether the listener asked for it or not. */
  lastAttemptAt() {
    return this.database.prepare(`SELECT MAX(COALESCE(json_extract(record_json, '$.attempted_at'),
      json_extract(record_json, '$.started_at'))) AS attempted_at
      FROM listener_profile_builds WHERE subject_id = ?`).get(this.subjectId)?.attempted_at ?? null;
  }

  /** A stopped rebuild of the current reading. A newer attempt supersedes an older draft. */
  interruptedRebuild(inputDigest, parentRevisionId) {
    const row = this.database.prepare(`SELECT state, record_json FROM listener_profile_builds
      WHERE subject_id = ? AND input_digest = ? AND json_extract(record_json, '$.parent_revision_id') = ?
      ORDER BY rowid DESC LIMIT 1`).get(this.subjectId, inputDigest, parentRevisionId);
    if (!row) return null;
    const build = JSON.parse(row.record_json);
    const attemptedAt = build.attempted_at ?? build.started_at;
    if (row.state !== "interrupted" && !(row.state === "building" && attemptedAt < abandonedBefore())) return null;
    // Older builds kept the time of the error. New ones identify its attempt even on the same clock tick.
    const failed = row.state === "interrupted" && build.failure && (build.failed_lease
      ? build.failed_lease === build.lease_token : build.failure.at >= attemptedAt);
    return { build_id: build.build_id, model: build.model, ...(failed ? { failure: build.failure } : {}) };
  }

  /** Resume an unfinished build for the same input and model, or start a new one. */
  begin(input, model, { force = false, resumeBuildId } = {}) {
    const modelKey = profileDigest(model);
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.#releaseAbandoned();
      const parent = this.current()?.revision_id ?? null;
      const existing = force ? null : this.database.prepare(`SELECT record_json FROM listener_profile_builds
        WHERE subject_id = ? AND input_digest = ? AND model_key = ? AND state <> 'complete'
        ORDER BY rowid DESC LIMIT 1`).get(this.subjectId, input.input_digest, modelKey);
      const saved = existing ? JSON.parse(existing.record_json) : null;
      // A checkpoint written against an older current reading cannot replace the newer one.
      const resumable = saved?.parent_revision_id === parent ? saved : null;
      // A second client may have resumed, replaced or published the draft while the model connected.
      if (resumeBuildId && (resumable?.build_id !== resumeBuildId ||
          this.interruptedRebuild(input.input_digest, parent)?.build_id !== resumeBuildId)) {
        this.database.exec("COMMIT");
        return null;
      }
      const build = resumable ?? {
        build_id: randomUUID(), input_digest: input.input_digest, model,
        parent_revision_id: parent, started_at: new Date().toISOString(),
      };
      build.lease_token = randomUUID();
      build.attempted_at = new Date().toISOString();
      this.database.prepare(`INSERT INTO listener_profile_builds
        (build_id, subject_id, input_digest, model_key, lease_token, state, record_json)
        VALUES (?, ?, ?, ?, ?, 'building', ?) ON CONFLICT(build_id) DO UPDATE
        SET lease_token = excluded.lease_token, state = 'building', record_json = excluded.record_json`)
        .run(build.build_id, this.subjectId, input.input_digest, modelKey, build.lease_token, JSON.stringify(build));
      this.database.exec("COMMIT");
      return { ...build, resumed: Boolean(resumable) };
    } catch (error) { rollBack(this.database); throw error; }
  }

  #assertLease(build) {
    const row = this.database.prepare(`SELECT lease_token, state FROM listener_profile_builds
      WHERE subject_id = ? AND build_id = ?`).get(this.subjectId, build.build_id);
    if (row?.lease_token !== build.lease_token || row.state !== "building") {
      throw new Error("Another profile build has taken over; continue from its saved progress");
    }
  }

  checkpointFinalization(build, finalization) {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(build);
      const row = this.database.prepare("SELECT record_json FROM listener_profile_builds WHERE build_id = ?")
        .get(build.build_id);
      const record = { ...JSON.parse(row.record_json), finalization };
      this.database.prepare("UPDATE listener_profile_builds SET record_json = ? WHERE build_id = ?")
        .run(JSON.stringify(record), build.build_id);
      this.database.exec("COMMIT");
    } catch (error) { rollBack(this.database); throw error; }
  }

  // The reason stays with the build, so the taste page and /taste can say why a reading stopped updating.
  interrupt(build, error = null) {
    const failure = error && !isAbort(error) ? {
      at: new Date().toISOString(),
      code: typeof error.code === "string" ? error.code.slice(0, 64) : null,
      // The first paragraph names the cause; the rest is the terminal's advice to retry.
      message: String(error.message ?? error).split("\n\n")[0].slice(0, 300),
    } : null;
    this.database.prepare(`UPDATE listener_profile_builds SET state = 'interrupted',
      record_json = CASE WHEN ? IS NULL THEN record_json ELSE json_set(record_json, '$.failure', json(?), '$.failed_lease', lease_token) END
      WHERE subject_id = ? AND build_id = ? AND lease_token = ? AND state = 'building'`)
      .run(failure && JSON.stringify(failure), failure && JSON.stringify(failure), this.subjectId, build.build_id, build.lease_token);
  }

  /** The latest build that failed after the current reading was saved, or null. */
  lastFailure() {
    const builtAt = this.current()?.built_at ?? "";
    const row = this.database.prepare(`SELECT json_extract(record_json, '$.failure') AS failure,
      json_extract(record_json, '$.model') AS model
      FROM listener_profile_builds WHERE subject_id = ? AND state = 'interrupted'
        AND json_extract(record_json, '$.failure.at') > ?
      ORDER BY json_extract(record_json, '$.failure.at') DESC LIMIT 1`).get(this.subjectId, builtAt);
    return row?.failure ? { ...JSON.parse(row.failure), model: row.model ? JSON.parse(row.model) : null } : null;
  }

  // A build whose process ended without a word (a quit, a crash) keeps its lease forever; a day later
  // nothing holds it, so it reads as interrupted.
  #releaseAbandoned() {
    this.database.prepare(`UPDATE listener_profile_builds SET state = 'interrupted'
      WHERE subject_id = ? AND state = 'building'
        AND COALESCE(json_extract(record_json, '$.attempted_at'), json_extract(record_json, '$.started_at')) < ?`)
      .run(this.subjectId, abandonedBefore());
  }

  complete(build, profile, assertCurrentInput = () => {}) {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(build);
      assertCurrentInput();
      const previous = this.current();
      if ((previous?.revision_id ?? null) !== build.parent_revision_id) {
        throw new Error("The current profile changed during this build; start again from the new version");
      }
      const revision = {
        ...profile, revision_id: randomUUID(), sequence: (previous?.sequence ?? 0) + 1,
        parent_revision_id: previous?.revision_id ?? null, built_at: new Date().toISOString(), model: build.model,
      };
      this.database.prepare(`INSERT INTO listener_profile_revisions
        (revision_id, subject_id, sequence, input_digest, record_json) VALUES (?, ?, ?, ?, ?)`)
        .run(revision.revision_id, this.subjectId, revision.sequence, revision.input_digest, JSON.stringify(revision));
      this.database.prepare("UPDATE listener_profile_builds SET state = 'complete' WHERE build_id = ?").run(build.build_id);
      this.database.exec("COMMIT");
      return revision;
    } catch (error) { rollBack(this.database); throw error; }
  }
}
