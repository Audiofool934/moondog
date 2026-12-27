// The replies running in one process, for the windows and terminals that did not start them. Each client
// answers through its own runtime; here the others can follow a reply as it grows, and stop it.
export function createReplyDirectory() {
  const running = new Map();
  const listeners = new Set();
  function tell(event) {
    for (const listener of [...listeners]) {
      // One client's failure must not end another's reply.
      try { listener(event); } catch (error) { process.emitWarning(error instanceof Error ? error : String(error)); }
    }
  }
  return {
    /** owner tells a client its own replies from the others'. live is the reply as its own client draws it: { user, text, activity }. Returns report(type, data) and end(). */
    add({ runId, sessionId, live, owner, cancel }) {
      running.set(runId, { runId, sessionId, live, cancel });
      tell({ type: "run.started", sessionId, runId, owner });
      return {
        report: (type, data) => tell({ type, sessionId, runId, owner, ...data }),
        end() { running.delete(runId); tell({ type: "run.ended", sessionId, runId, owner }); },
      };
    },
    get: (runId) => running.get(runId) ?? null,
    sessions: () => [...new Set([...running.values()].map((reply) => reply.sessionId))],
    /** False when it already ended. */
    cancel(runId) {
      const reply = running.get(runId);
      reply?.cancel();
      return Boolean(reply);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
