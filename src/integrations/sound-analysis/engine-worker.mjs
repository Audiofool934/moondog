// Runs a sound model on a thread of its own, so nothing else in Moondog waits for it. It loads the part for sound or
// the part for words when first asked, and lives as long as the engine keeps it (engine.mjs).
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import { soundPatches } from "./features.mjs";
import { createTokenizer } from "./tokenizer.mjs";

const { folder, runtime, graphs, sampleRate, threads } = workerData;

// ONNX Runtime's web build fetches its own module and imports it as a blob, which Node can't do. Here it is a file
// beside it, imported as it is. Nothing on this thread reaches the network.
globalThis.fetch = async (address) => {
  if (new URL(String(address)).protocol !== "file:") throw new Error("The sound model reads only files on this computer.");
  return { blob: async () => String(address) };
};
URL.createObjectURL = (address) => address;
URL.revokeObjectURL = () => {};

const ort = await import(pathToFileURL(path.join(runtime, "ort.wasm.min.mjs")).href);
ort.env.wasm.numThreads = threads;
ort.env.wasm.wasmBinary = await readFile(path.join(runtime, "ort-wasm-simd-threaded.wasm"));

const sessions = new Map();
const session = (part) => {
  if (!sessions.has(part)) {
    sessions.set(part, (async () => ort.InferenceSession.create(await readFile(new URL(`${part}.onnx`, graphs)), {
      executionProviders: ["wasm"], externalData: [{ path: `${part}.weights`, data: await readFile(path.join(folder, `${part}.weights`)) }],
    }))());
  }
  return sessions.get(part);
};
let tokenizer = null;

const answers = {
  async sound({ samples }) {
    const { patches, shape } = soundPatches(samples, sampleRate);
    const { vector } = await (await session("audio")).run({ patches: new ort.Tensor("float32", patches, shape) });
    return Float32Array.from(vector.data);
  },
  async words({ text }) {
    tokenizer ??= createTokenizer(await readFile(path.join(folder, "r50k_base.tiktoken"), "latin1"));
    const tokens = tokenizer(text);
    const { vector } = await (await session("text")).run({ tokens: new ort.Tensor("int64", BigInt64Array.from(tokens, BigInt), [1, tokens.length]) });
    return Float32Array.from(vector.data);
  },
};
// One at a time: the runtime can't run two at once.
let turn = Promise.resolve();
parentPort.on("message", ({ id, kind, ...given }) => {
  turn = turn.then(() => answers[kind](given)).then((vector) => parentPort.postMessage({ id, vector }),
    (error) => parentPort.postMessage({ id, error: String(error?.message ?? error).slice(0, 300) }));
});
