// The model as the rest of Moondog uses it: sound(samples) and words(text) each answer with a vector of length one.
// Its thread starts with the first question and ends after a quiet minute, which gives its memory back.
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

const QUIET_MS = 60_000;
// A quarter of the computer at most, so music and everything else keep their room.
const threadsHere = () => Math.max(1, Math.min(4, Math.floor(availableParallelism() / 4)));

/** folder holds the model's files and runtime the runtime's, both already checked. */
export function createSoundEngine({ model, folder, runtime, threads = threadsHere(), quietMs = QUIET_MS }) {
  let worker = null;
  let quiet = null;
  let next = 0;
  const waiting = new Map();

  const stop = async (error = new Error("The sound model was stopped.")) => {
    clearTimeout(quiet);
    const ending = worker;
    worker = null;
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
    await ending?.terminate();
  };
  const rest = () => {
    clearTimeout(quiet);
    if (waiting.size) return;
    // A question keeps Moondog open until it is answered; a model waiting for one does not.
    worker?.unref();
    quiet = setTimeout(() => void stop(), quietMs);
    quiet.unref?.();
  };
  const start = () => {
    const started = new Worker(new URL("./engine-worker.mjs", import.meta.url), {
      workerData: { folder, runtime, graphs: model.graphs.href, sampleRate: model.sampleRate, threads }, stdout: true, stderr: true });
    started.on("message", ({ id, vector, error }) => {
      const asked = waiting.get(id);
      waiting.delete(id);
      if (error) asked?.reject(new Error(error)); else asked?.resolve(vector);
      rest();
    });
    const failed = (error) => { if (worker === started) void stop(error); };
    started.on("error", failed);
    started.on("exit", () => failed(new Error("The sound model stopped.")));
    return started;
  };
  const ask = (kind, given, transfer = []) => new Promise((resolve, reject) => {
    clearTimeout(quiet);
    worker ??= start();
    worker.ref();
    const id = next += 1;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, kind, ...given }, transfer);
  });
  return {
    sound: (samples) => ask("sound", { samples }, [samples.buffer]),
    words: (text) => ask("words", { text }),
    close: () => stop(),
  };
}
