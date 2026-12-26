// The models that can listen to the listener's own songs, and exactly what each one downloads. Every file is pinned
// to a release or a revision and checked against its sha256 (verified-download.mjs). Nothing here is fetched until
// the listener turns the analysis on.
//
// A model is a folder of graphs beside this file (scripts/export-sound-model.py writes them) and its maker's own
// weights, cut into the parts the graphs name. Another model needs an entry here and, if it reads sound or words
// another way, its own `prepare` in features.mjs and tokenizer.mjs. What a model heard is kept under its id and
// version, so changing either makes songs be listened to again and never mixes two models' vectors.

const RUNTIME = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
const CLAP2 = "https://huggingface.co/laion/clap2-xxs-audioxl-s1B/resolve/2557ac6ae340055f69cf6c2213899a123817d776/";

/** ONNX Runtime's WebAssembly build (MIT, Microsoft): one build for every computer, with nothing to compile or sign. */
export const SOUND_RUNTIME = Object.freeze({
  version: "1.31.1",
  files: Object.freeze([
    Object.freeze({ name: "ort.wasm.min.mjs", url: `${RUNTIME}ort.wasm.min.mjs`, size: 53_725, sha256: "c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234" }),
    Object.freeze({ name: "ort-wasm-simd-threaded.mjs", url: `${RUNTIME}ort-wasm-simd-threaded.mjs`, size: 24_738, sha256: "30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3" }),
    Object.freeze({ name: "ort-wasm-simd-threaded.wasm", url: `${RUNTIME}ort-wasm-simd-threaded.wasm`, size: 14_848_852, sha256: "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d" }),
  ]),
});

export const SOUND_MODELS = Object.freeze({
  "clap2-xxs": Object.freeze({
    id: "clap2-xxs",
    // Goes up when the same weights would give a song another vector, such as with other excerpts.
    version: "1",
    name: "CLAP2-XXS",
    maker: "LAION",
    license: Object.freeze({ name: "Apache 2.0", url: "https://huggingface.co/laion/clap2-xxs-audioxl-s1B" }),
    // Its words were learned from English captions.
    englishOnly: true,
    dimensions: 224,
    sampleRate: 32_000,
    excerptSeconds: 10,
    // Where in a song its excerpts are centered. In a test on 544 songs, three found clearly more than one or two, and
    // this smallest CLAP2 found about as much as CLAP2-S, which is four times the size (docs/SOUND_ANALYSIS.md).
    excerpts: Object.freeze([0.2, 0.5, 0.8]),
    graphs: new URL("./clap2-xxs/", import.meta.url),
    files: Object.freeze([
      Object.freeze({ name: "r50k_base.tiktoken", url: `${CLAP2}open_clip_tiktoken/r50k_base.tiktoken`, size: 835_554, sha256: "306cd27f03c1a714eca7108e03d66b7dc042abe8c258b44c199a7ed9838dd930" }),
      // Cut into its two parts once checked, so the part for words is not in memory while songs are listened to.
      Object.freeze({ name: "open_clip_model.safetensors", url: `${CLAP2}open_clip_model.safetensors`, size: 109_200_100, sha256: "6d431770e34c278dbfdebc227da16729a406a2e667a75c9899f926794017176a",
        parts: Object.freeze([Object.freeze({ name: "audio.weights", from: 27_936, to: 33_057_568 }), Object.freeze({ name: "text.weights", from: 33_057_572, to: 109_200_100 })]) }),
    ]),
  }),
});
export const DEFAULT_SOUND_MODEL = "clap2-xxs";

/** Everything a model downloads, in bytes. */
export const soundDownloadBytes = (model, runtime = SOUND_RUNTIME) => [...runtime.files, ...model.files].reduce((sum, file) => sum + file.size, 0);
