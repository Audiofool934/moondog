import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

import { isSharedPlaylistInput, prepareHistoryImport } from "./history-import.mjs";

async function savePreparedFile({ provider, bundle }, { filePath, subjectId }) {
  const { openListeningHistoryStore } = await import("./listening-history-store.mjs");
  const environment = process.env;
  const store = await openListeningHistoryStore({ environment });
  try {
    if (provider === "apple-music-library") {
      const { persistAppleLibraryImport } = await import("./apple-library-import.mjs");
      // A different client could have claimed the listening subject since the XML was inspected.
      store.localSubjectId({ preferredSubjectId: subjectId });
      return await persistAppleLibraryImport(bundle, { environment });
    }
    const command = { args: ["import-history", filePath], subjectId, stdout: { write() {} } };
    if (provider === "listenbrainz") {
      const { runListenBrainzCommand } = await import("../surfaces/cli/listenbrainz-command.mjs");
      return await runListenBrainzCommand({ ...command, historyStore: store, historyFileImporter: () => bundle });
    }
    if (provider === "spotify") {
      const { runSpotifyCommand } = await import("../surfaces/cli/spotify-command.mjs");
      return await runSpotifyCommand({ ...command, recentActivityStore: store, historyArchiveImporter: () => bundle });
    }
    return { ...store.ingestImport(bundle), provider };
  } finally {
    store.close();
  }
}

async function runFileWorker(options) {
  function report(type, error) {
    parentPort.postMessage({ type, name: error.name, code: error.code, message: error.message });
  }
  try {
    const prepared = await prepareHistoryImport({
      ...options,
      onProgress: (progress) => parentPort.postMessage({ type: "progress", progress }),
    });
    const nextCommand = () => new Promise(resolve => parentPort.once("message", resolve));
    parentPort.postMessage({ type: "ready", provider: prepared.provider, preview: prepared.preview });
    while ((await nextCommand()) === "commit") {
      let receipt;
      try {
        receipt = await savePreparedFile(prepared, options);
      } catch (error) {
        // The surface may offer Retry, using the same inspected file after storage becomes available.
        report("save-error", error);
        continue;
      }
      parentPort.postMessage({ type: "saved", receipt });
      return;
    }
  } catch (error) {
    report("error", error);
  } finally {
    parentPort.close();
  }
}

if (!isMainThread && workerData?.localFileImport && parentPort) {
  await runFileWorker(workerData.localFileImport);
}

function previewGone() {
  return Object.assign(new Error("That preview is gone. Open it again before importing."), { code: "history_import_preview_gone" });
}

/** A local file stays in its worker from inspection until the listener saves or closes the preview. */
export async function prepareLocalFileImport({ filePath, subjectId, provider, capturedAt, onProgress, signal, environment } = {}) {
  signal?.throwIfAborted();
  if (provider === "lastfm" || isSharedPlaylistInput(filePath)) {
    throw Object.assign(new Error("Choose a downloaded local file."), { code: "history_import_path_invalid" });
  }
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { localFileImport: { filePath, subjectId, provider, capturedAt } },
    env: environment,
    execArgv: [],
  });
  let phase = "reading";
  let pending = Promise.withResolvers();
  let failure;
  let releaseAfterSave = false;
  function finish() {
    phase = "closed";
    signal?.removeEventListener("abort", abort);
  }
  function fail(error) {
    if (phase === "closed") return;
    failure = error;
    finish();
    pending.reject(error);
  }
  function discard(reason) {
    if (phase === "saving") { releaseAfterSave = true; return; }
    if (phase === "closed") return;
    fail(reason);
    void worker.terminate();
  }
  const abort = () => discard(signal.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const exited = new Promise(resolve => worker.once("exit", () => {
    fail(previewGone());
    resolve();
  }));
  worker.once("error", fail);
  worker.on("message", (message) => {
    if (phase === "closed") return;
    if (message.type === "progress" && phase === "reading") {
      try { onProgress?.(message.progress); }
      catch (error) { discard(error); }
    } else if (message.type === "ready" && phase === "reading") {
      phase = "ready";
      pending.resolve({ provider: message.provider, preview: message.preview });
    } else if (message.type === "saved" && phase === "saving") {
      finish();
      pending.resolve(message.receipt);
    } else if (message.type === "error" || message.type === "save-error") {
      const error = Object.assign(new Error(message.message), { name: message.name });
      if (message.code !== undefined) error.code = message.code;
      if (message.type === "save-error") {
        phase = "ready";
        pending.reject(error);
        if (releaseAfterSave) discard(previewGone());
      } else {
        fail(error);
      }
    }
  });

  let inspected;
  try { inspected = await pending.promise; }
  catch (error) { await exited; throw error; }
  return {
    ...inspected,
    async commit() {
      if (phase !== "ready") throw failure ?? previewGone();
      phase = "saving";
      pending = Promise.withResolvers();
      worker.postMessage("commit");
      try { return await pending.promise; }
      finally { if (phase === "closed") await exited; }
    },
    close() {
      discard(previewGone());
      return exited;
    },
  };
}
