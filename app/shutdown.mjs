// Every installer must wait for the old core to exit before it can start a new one.
// Reuse the same shutdown for a menu quit and an update arriving during that quit.
// An import that is still being saved extends the wait, but never past importLimitMs, so a hung save cannot keep the app open.
export function createCoreShutdown({ getCore, stopMusic, timeoutMs = 5000, importLimitMs = 60_000 }) {
  let pending;
  return function shutdown() {
    if (pending) return pending;
    stopMusic();
    const running = getCore();
    if (!running) return Promise.resolve();
    pending = new Promise((resolve, reject) => {
      let timer, killTimer;
      let settled = false;
      const importDeadline = Date.now() + importLimitMs;
      const done = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(killTimer);
        running.removeListener("exit", exited);
        running.removeListener("message", progress);
        if (error) reject(error); else resolve();
      };
      const exited = () => done();
      const progress = (message) => {
        if (message?.type === "finishing-import" && !killTimer && Date.now() < importDeadline) {
          clearTimeout(timer);
          timer = setTimeout(stopStalledCore, timeoutMs);
        }
      };
      const stopStalledCore = () => {
        // The existing quit path bounds a stalled core. Still wait for its exit;
        // an installer must never run alongside the process we asked to stop.
        try {
          if (running.kill() === false) return done(new Error("The previous core could not be stopped."));
          if (!settled) killTimer = setTimeout(() => done(new Error("The previous core has not exited.")), timeoutMs);
        } catch (error) { done(error); }
      };
      timer = setTimeout(stopStalledCore, timeoutMs);
      running.on("message", progress);
      running.once("exit", exited);
      try { running.postMessage({ type: "quit" }); } catch (error) { done(error); }
    }).catch((error) => { pending = null; throw error; });
    return pending;
  };
}
