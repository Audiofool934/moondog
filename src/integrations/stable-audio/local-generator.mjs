// Makes music on this computer with a local Stable Audio 3 install: Stability AI's optimized MLX
// build on a Mac with Apple silicon, its LiteRT CPU build on Windows and Linux (sources.mjs). The
// listener turns it on once, in Settings or with /generation; until then nothing
// runs. Each track is a WAV and a receipt in Moondog's state directory, and nothing leaves the
// machine: a run never downloads anything, and the receipt keeps no absolute path. Moondog's own
// install (setup.mjs) downloads only when the listener asks, from the pinned official sources.
import { spawn } from "node:child_process";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { unwatchFile, watchFile } from "node:fs";
import { access, appendFile, chmod, constants, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism, homedir } from "node:os";
import path from "node:path";

import { resolveMoondogStateDirectory } from "../../core/state-directory.mjs";
import { streamVariation } from "../../profile/taste-compiler.mjs";
import { resolveMoondogAuthFile } from "../../runtime/pi/persistent-credential-store.mjs";
import { readLoudness } from "./cover.mjs";
import { DEFAULT_STABLE_AUDIO_MODEL, isStableAudioModel, stableAudioMaxSeconds, stableAudioRuntime, stableAudioRuntimeModels } from "./sources.mjs";

// The weights a model needs for text to music on a runtime: the text encoder, the model and its decoder.
export const stableAudioWeights = (model = DEFAULT_STABLE_AUDIO_MODEL, runtime = "mlx") => {
  const { models, shared } = stableAudioRuntimeModels(runtime);
  return [...shared, ...models[model].weights];
};
// Medium and Small Music were trained on up to 380 seconds; very short clips come out rough.
export const GENERATION_SECONDS = Object.freeze({ min: 15, max: 380, default: 120 });
// A cold start reads about 4.8 GB of weights before the first step; a 380-second track then takes about 35
// seconds on Apple silicon. The CPU build is many times slower, so it has longer.
const generationTimeoutMs = { mlx: 10 * 60_000, tflite: 40 * 60_000 };
const stoppingGraceMs = 3_000;
const trackIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export const isGeneratedTrackId = (value) => typeof value === "string" && trackIdPattern.test(value);

/** Where Stability's own install script puts a runtime's build when it runs from ~/Developer. */
export function defaultStableAudioRoot(runtime = "mlx") {
  return path.join(homedir(), "Developer", "stable-audio-3", "optimized", runtime === "tflite" ? "tflite" : "mlx");
}

/** The Python of an install's environment: Windows keeps it in Scripts. */
export function stableAudioPython(root, platform = process.platform) {
  return platform === "win32" ? path.join(root, ".venv", "Scripts", "python.exe") : path.join(root, ".venv", "bin", "python");
}

/** The install Moondog downloads and manages itself; the MLX build is in its mlx folder. */
export function resolveStableAudioManagedRoot(environment = process.env) {
  return path.join(resolveMoondogStateDirectory(environment), "stable-audio-3");
}

// Kept next to the playback preference, apart from runtime settings.
export function resolveGenerationSettingsFile(environment = process.env) {
  return path.join(path.dirname(resolveMoondogAuthFile(environment)), "generation.json");
}

/** The generated tracks: one folder per track, named by its id. */
export function resolveGeneratedTracksDirectory(environment = process.env) {
  return path.join(resolveMoondogStateDirectory(environment), "generated");
}

/** An existing recording is available for export even on a host without a player or generation model. */
export async function retainedTrackFile(id, environment = process.env) {
  if (!isGeneratedTrackId(id)) return null;
  const file = path.join(resolveGeneratedTracksDirectory(environment), id, "track.wav");
  return await isFile(file, { minimumBytes: 45 }) ? file : null;
}

// A typed folder: absolute, or under the home folder with ~/.
function literalFolder(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return null;
  const expanded = text === "~" ? homedir() : text.startsWith("~/") ? path.join(homedir(), text.slice(2)) : text;
  return path.isAbsolute(expanded) ? path.resolve(expanded) : null;
}

export async function readSavedSettings(environment) {
  try {
    const document = JSON.parse(await readFile(resolveGenerationSettingsFile(environment), "utf8"));
    return document?.version === 1 ? document : {};
  } catch {
    return {}; // Not set up yet.
  }
}

/**
 * The listener's choice: { enabled, path, source, model, folder }. Generation is off until they
 * turn it on; MOONDOG_SA3_DIR can point at another install but never turns it on. source is
 * "managed" for Moondog's own install, "settings" or "default" for the listener's own folder
 * (folder, which Moondog only reads), or "environment". model picks the weights in either.
 * A missing or unreadable file reads as off, so an older or newer file never stops the room.
 */
export async function readGenerationSettings(environment = process.env, { platform = process.platform, arch = process.arch } = {}) {
  const saved = await readSavedSettings(environment);
  const runtime = stableAudioRuntime({ platform, arch, environment }) ?? "mlx";
  const fromEnvironment = literalFolder(environment.MOONDOG_SA3_DIR);
  const fromFile = literalFolder(saved.path);
  const managed = !fromEnvironment && saved.source === "managed";
  const folder = fromFile ?? defaultStableAudioRoot(runtime);
  let model = isStableAudioModel(saved.model) ? saved.model : DEFAULT_STABLE_AUDIO_MODEL;
  // A folder Moondog doesn't manage (MOONDOG_SA3_DIR, a typed folder, ~/Developer) runs the saved model
  // only if it has it, otherwise the first model it can run; a model chosen for Moondog's own install
  // waits until that install is chosen again. A folder that runs nothing keeps the saved model.
  if (!managed) {
    for (const name of [...new Set([model, DEFAULT_STABLE_AUDIO_MODEL, ...Object.keys(stableAudioRuntimeModels(runtime).models)])]) {
      if ((await checkStableAudioInstall(fromEnvironment ?? folder, { model: name, platform, arch, environment })).state === "ready") { model = name; break; }
    }
  }
  return {
    enabled: saved.enabled === true,
    // Moondog's own install keeps each runtime's build in a folder of its own name.
    path: fromEnvironment ?? (managed ? path.join(resolveStableAudioManagedRoot(environment), runtime) : folder),
    source: fromEnvironment ? "environment" : managed ? "managed" : fromFile ? "settings" : "default",
    model,
    folder,
  };
}

/**
 * Saves what the listener changed: enabled; path, their own folder, which also switches to it;
 * source "managed" or "settings" to switch between Moondog's install and their folder; model.
 * A model chosen without a folder or a source switches to Moondog's install, which holds it.
 * Older Moondogs read the same version 1 file and see only enabled and path.
 */
export async function writeGenerationSettings({ enabled, path: folder, source, model } = {}, environment = process.env, { platform = process.platform, arch = process.arch } = {}) {
  // The file's own view: a folder MOONDOG_SA3_DIR pins in this process is never written into it.
  const current = await readGenerationSettings({ ...environment, MOONDOG_SA3_DIR: "" }, { platform, arch });
  const saved = await readSavedSettings(environment);
  const typed = folder === undefined ? undefined : literalFolder(folder);
  if (folder !== undefined && folder !== null && !typed) {
    throw Object.assign(new Error("Give the Stable Audio 3 folder as a full path, or one starting with ~/."), { code: "generation_path_invalid" });
  }
  if (model !== undefined && !isStableAudioModel(model)) {
    throw Object.assign(new Error("Choose medium or small-music."), { code: "generation_model_invalid" });
  }
  const savedFolder = typed ?? literalFolder(saved.path);
  const managed = typed ? false
    : source === "managed" ? true
      : source === "settings" ? false
        : model !== undefined ? true
          : saved.source === "managed";
  // Switching to the listener's own folder without a model keeps the model only if that folder has it;
  // otherwise the first model it can run, so a working install is never checked for weights it lacks.
  let chosen = model ?? current.model;
  if (model === undefined && !managed && (typed || source === "settings")) {
    const folderRoot = savedFolder ?? current.folder;
    const candidates = [current.model, DEFAULT_STABLE_AUDIO_MODEL, ...Object.keys(stableAudioRuntimeModels(stableAudioRuntime({ platform, arch, environment })).models)];
    // A folder that runs nothing yet gets Medium, the model the install steps Moondog shows download.
    chosen = DEFAULT_STABLE_AUDIO_MODEL;
    for (const name of [...new Set(candidates)]) {
      if ((await checkStableAudioInstall(folderRoot, { model: name, platform, arch, environment })).state === "ready") { chosen = name; break; }
    }
  }
  const document = {
    version: 1,
    enabled: enabled === undefined ? current.enabled : enabled === true,
    ...(savedFolder ? { path: savedFolder } : {}),
    ...(managed ? { source: "managed" } : {}),
    model: chosen,
  };
  const file = resolveGenerationSettingsFile(environment);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  return readGenerationSettings(environment, { platform, arch });
}

const isFile = async (file, { executable = false, minimumBytes = 0 } = {}) => {
  try {
    // stat follows the install's symlinks into the Hugging Face cache, so a cleared cache reads as missing.
    const info = await stat(file);
    if (!info.isFile() || info.size < minimumBytes) return false;
    if (executable) await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether an install can make music now with a model, without running it: "ready", "unsupported"
 * (no Stability AI build runs on this machine, as on an Intel Mac), "missing" (no install at the folder)
 * or "incomplete" (no Python environment or not that model's weights, which Moondog's setup or
 * Stability's install script fetches). The runtime decides the layout: MLX on Apple silicon, LiteRT elsewhere.
 */
export async function checkStableAudioInstall(root, { model = DEFAULT_STABLE_AUDIO_MODEL, platform = process.platform, arch = process.arch, environment = process.env } = {}) {
  const runtime = stableAudioRuntime({ platform, arch, environment });
  if (!runtime) return { state: "unsupported" };
  if (!root || !path.isAbsolute(root)) return { state: "missing" };
  const { script, weightsFolder } = stableAudioRuntimeModels(runtime);
  if (!(await isFile(path.join(root, "scripts", script)))) return { state: "missing" };
  if (!(await isFile(stableAudioPython(root, platform), { executable: platform !== "win32" }))) return { state: "incomplete", missing: "environment" };
  for (const weight of stableAudioWeights(isStableAudioModel(model) ? model : DEFAULT_STABLE_AUDIO_MODEL, runtime)) {
    if (!(await isFile(path.join(root, ...weightsFolder, weight), { minimumBytes: 1024 }))) return { state: "incomplete", missing: "weights" };
  }
  return { state: "ready" };
}

// A made track the listener left within this many seconds was skipped; later, stopped.
const SKIP_SECONDS = 30;
const OUTCOMES = Object.freeze(["completed", "skipped", "stopped", "replayed"]);

// The stage lines each script always prints, which are the only progress a pipe receives: five in the
// MLX build, three in the CPU build (text encoder, the model's eight steps, then the decoder and the WAV).
const STAGES = new Map([["1/5", "reading"], ["2/5", "reading"], ["3/5", "composing"], ["4/5", "decoding"], ["5/5", "writing"],
  ["1/3", "reading"], ["2/3", "composing"], ["3/3", "decoding"]]);
// The CPU build's last line has no peak RAM.
const doneLine = /done\s+([\d.]+)s\s+wall\s+\S+\s+([\d.]+)s\s+audio(?:.*?peak\s+RAM\s+([\d.]+)\s+(MB|GB))?/u;
// The CPU build's threads: Stability's default of eight, or fewer on a smaller machine.
const cpuThreads = () => Math.max(1, Math.min(8, availableParallelism()));

const generationError = (code, message) => Object.assign(new Error(message), { code });

// Reads a WAV header, so a receipt states what was written and a truncated file never plays.
async function wavInfo(file) {
  const handle = await open(file, "r");
  try {
    const header = Buffer.alloc(44);
    const { bytesRead } = await handle.read(header, 0, 44, 0);
    const size = (await handle.stat()).size;
    if (bytesRead < 44 || header.toString("ascii", 0, 4) !== "RIFF" || header.toString("ascii", 8, 12) !== "WAVE") return null;
    const channels = header.readUInt16LE(22);
    const sampleRate = header.readUInt32LE(24);
    const bitDepth = header.readUInt16LE(34);
    const bytesPerSecond = sampleRate * channels * (bitDepth / 8);
    if (!channels || !sampleRate || !bytesPerSecond) return null;
    return { sample_rate: sampleRate, channels, bit_depth: bitDepth, size_bytes: size,
      duration_seconds: Math.round(((size - 44) / bytesPerSecond) * 100) / 100 };
  } finally {
    await handle.close();
  }
}

const capitalized = (value) => value.replace(/(^|[\s/-])(\p{L})/gu, (_, edge, letter) => `${edge}${letter.toUpperCase()}`);
const sentence = (value) => value ? value[0].toUpperCase() + value.slice(1) : value;

/**
 * Stable Audio 3's prompt for a compiled taste, in the tag form Stability's own prompt assistant
 * writes: instrumental first, then genres, instruments, and the sound in plain words, then the
 * tempo. The length is not prompt text; it goes to the model as its own setting.
 */
export function stableAudioPrompt({ descriptors = [], bpm = null } = {}) {
  const terms = (facet) => descriptors.filter((descriptor) => descriptor.facet === facet).map((descriptor) => descriptor.term);
  const tags = ["TrackType: Music", "VocalType: Instrumental", ...terms("genre").map((genre) => `Genre: ${capitalized(genre)}`)];
  const instruments = terms("instrument");
  if (instruments.length) tags.push(`Instruments: ${instruments.map(capitalized).join(", ")}`);
  const sound = [...terms("texture"), ...terms("rhythm"), ...terms("mood")];
  return [tags.join(", "), sound.length ? sentence(sound.join(", ")) : null, Number.isInteger(bpm) ? `${bpm} BPM` : null]
    .filter(Boolean).join(". ").concat(".");
}

/**
 * The one generator a room shares. status() is cached so the agent can ask on every tool call;
 * check() reads the settings and the install again. One track is made at a time.
 */
export function createLocalGenerator({
  environment = process.env,
  platform = process.platform,
  arch = process.arch,
  spawnImpl = spawn,
  now = () => new Date(),
  // Whether the listener's library holds a made track: a stream never drops the audio of one they kept.
  keeps = () => false,
  // Plays a score into a WAV (src/integrations/score), loaded only when a track is written as one.
  renderScore = async (score, file, options) => (await import("../score/render-score.mjs")).renderScore(score, file, options),
} = {}) {
  // The build that makes the music here: "mlx" on Apple silicon's GPU, "tflite" on a CPU, null where none runs.
  const runtime = stableAudioRuntime({ platform, arch, environment });
  // The surfaces say "this Mac" or "this computer" by platform.
  let current = { state: "unknown", enabled: false, install: "unknown", path: null, source: null, model: DEFAULT_STABLE_AUDIO_MODEL, managed: false, runtime, platform };
  let running = null;
  // The tracks made here, newest last, with what happened each time they played: the loop back
  // from listening reads them. Each track's outcomes.jsonl keeps them; the receipt never changes.
  const made = new Map();
  // The made track playing now in this room's player: { id, heardMs, since }, since null while paused.
  let playing = null;
  // Outcome writes still on their way, which a closing room waits for.
  const writing = new Set();
  let checking = null;
  const listeners = new Set();
  const tracksDirectory = () => resolveGeneratedTracksDirectory(environment);

  const publish = (next) => {
    const changed = JSON.stringify(next) !== JSON.stringify(current);
    current = next;
    if (changed) for (const listener of listeners) {
      try { listener(structuredClone(current)); } catch { /* A surface's redraw cannot undo the check. */ }
    }
    return structuredClone(current);
  };

  const check = () => {
    checking ??= (async () => {
      try {
        const settings = await readGenerationSettings(environment, { platform, arch });
        const install = await checkStableAudioInstall(settings.path, { model: settings.model, platform, arch, environment });
        return publish({
          state: !settings.enabled ? "off" : install.state,
          enabled: settings.enabled,
          install: install.state,
          ...(install.missing ? { missing: install.missing } : {}),
          path: settings.path,
          source: settings.source,
          model: settings.model,
          managed: settings.source === "managed",
          runtime,
          platform,
        });
      } finally {
        checking = null;
      }
    })();
    return checking;
  };

  // Folders a crashed run left behind. The terminal and the window each make tracks here, so a
  // folder whose process still runs is that surface's track in the making and stays.
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error?.code === "EPERM";
    }
  };
  const sweep = async () => {
    const folder = tracksDirectory();
    let names = [];
    try { names = await readdir(folder); } catch { return; }
    await Promise.all(names.map((name) => [name, Number(/^\.[0-9a-f-]{36}\.tmp-(\d+)-/u.exec(name)?.[1])])
      .filter(([, pid]) => Number.isInteger(pid) && pid > 0 && pid !== process.pid && !alive(pid))
      .map(([name]) => rm(path.join(folder, name), { recursive: true, force: true })));
  };

  const stopped = () => Object.assign(new Error("Making the track was stopped."), { name: "AbortError", code: "generation_stopped" });
  const run = ({ root, model, prompt, seconds, seed, out }, { signal, onProgress }) => new Promise((resolve, reject) => {
    // A stop that came while the install was checked starts nothing.
    if (signal?.aborted) return reject(stopped());
    // The Python script itself, not Stability's ./sa3 wrapper: the wrapper wants uv on PATH and a
    // terminal, and its exec would leave a shell between this process and the one to stop.
    const spec = stableAudioRuntimeModels(runtime).models[model];
    const args = runtime === "tflite"
      // The CPU build's precisions are named too, so the files Moondog downloaded are the ones it loads.
      ? ["scripts/sa3_tflite.py", "--prompt", prompt, "--dit", spec.dit, "--decoder", spec.decoder,
        "--dit-precision", spec.precision, "--decoder-precision", spec.precision,
        "--seconds", String(seconds), "--seed", String(seed), "--steps", "8", "--threads", String(cpuThreads()), "--out", out]
      : ["scripts/sa3_mlx.py", "--prompt", prompt, "--dit", spec.dit, "--decoder", spec.decoder,
        "--seconds", String(seconds), "--seed", String(seed), "--steps", "8", "--out", out];
    const child = spawnImpl(stableAudioPython(root, platform), args, {
      cwd: root,
      // Every choice is passed, so the script never waits on stdin for a missing one.
      stdio: ["ignore", "pipe", "pipe"],
      // Unbuffered, so stage lines arrive as they happen; offline, so missing weights fail instead of downloading.
      env: { ...environment, PYTHONUNBUFFERED: "1", HF_HUB_OFFLINE: "1" },
      // No console window flashes up on Windows while the track is made.
      windowsHide: true,
    });
    let output = "";
    let measured = null;
    let settled = false;
    let stopping = null;
    // Why a run was stopped, reported once its process has really exited, so the slot stays taken until then.
    let stopReason = null;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (error) reject(error);
      else resolve(value);
    };
    const kill = (reason) => {
      if (settled || stopReason) return;
      stopReason = reason;
      clearTimeout(timer);
      child.kill("SIGTERM");
      // The script handles only Ctrl-C, so a run that ignores the request is ended.
      stopping = setTimeout(() => child.kill("SIGKILL"), stoppingGraceMs);
    };
    const stop = () => kill(stopped());
    const timer = setTimeout(() => kill(generationError("generation_timed_out", "Stable Audio 3 took too long, so the track was stopped.")), generationTimeoutMs[runtime] ?? generationTimeoutMs.mlx);
    signal?.addEventListener("abort", stop, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const lines = output.split("\n");
      output = lines.pop();
      for (const line of lines) {
        const stage = /\[(\d\/\d)\]/u.exec(line)?.[1];
        if (stage && STAGES.has(stage)) onProgress?.({ stage: STAGES.get(stage) });
        const done = doneLine.exec(line);
        if (done) {
          const peak = done[3] === undefined ? null : Number(done[3]) * (done[4] === "GB" ? 1024 : 1);
          measured = { wall_seconds: Number(done[1]), audio_seconds: Number(done[2]), ...(peak === null ? {} : { peak_memory_mb: Math.round(peak) }) };
        }
      }
    });
    // Its errors can carry the output path and tracebacks; only the exit code is reported.
    child.stderr.resume();
    child.once("error", () => finish(stopReason ?? generationError("generation_failed", "Stable Audio 3 could not be started.")));
    child.once("exit", (code) => {
      clearTimeout(stopping);
      if (stopReason) finish(stopReason);
      else if (code === 0) finish(null, measured);
      else finish(generationError("generation_failed", "Stable Audio 3 stopped without making the track."));
    });
  });

  const remember = (receipt, outcomes = [], audioKept = true) => {
    if (!isGeneratedTrackId(receipt?.generated_track_id)) return;
    made.set(receipt.generated_track_id, {
      id: receipt.generated_track_id,
      title: String(receipt.title ?? ""),
      made_at: receipt.created_at,
      seconds: receipt.audio?.duration_seconds ?? receipt.generator?.seconds ?? null,
      sound: (Array.isArray(receipt.shaped_by) ? receipt.shaped_by : []).map((entry) => entry?.term).filter((term) => typeof term === "string").slice(0, 8),
      // A track written as a score: its key, tempo and the sounds that play it.
      ...(receipt.generator?.adapter === "dawn-score" ? { written_as_score: receipt.generator.score ?? {} } : {}),
      ...(receipt.stream ? { stream: true } : {}),
      // A stream keeps only its newest tracks' audio; the agent must not offer the rest again.
      ...(audioKept ? {} : { audio_kept: false }),
      outcomes,
    });
  };
  // Appends one outcome to the track's own file, so the terminal and the window add to one record.
  const recordOutcome = async (id, outcome) => {
    if (!isGeneratedTrackId(id) || !OUTCOMES.includes(outcome?.outcome)) return;
    const entry = { ...outcome, at: now().toISOString() };
    made.get(id)?.outcomes.push(entry);
    try {
      await appendFile(path.join(tracksDirectory(), id, "outcomes.jsonl"), `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
    } catch { /* The track was removed; its outcome goes with it. */ }
  };
  const close = (finished) => {
    if (!playing) return;
    const heard = Math.round((playing.heardMs + (playing.since === null ? 0 : Date.now() - playing.since)) / 1000);
    const { id } = playing;
    playing = null;
    const write = recordOutcome(id, { outcome: finished ? "completed" : heard < SKIP_SECONDS ? "skipped" : "stopped", heard_seconds: heard });
    writing.add(write);
    void write.finally(() => writing.delete(write));
  };

  return {
    status: () => structuredClone(current),
    /**
     * Reads the tracks made here, with their outcomes, from their folders. The terminal and the
     * window each keep a generator on one folder, so each reply reads it again and sees the other's.
     */
    async load() {
      let names = [];
      try { names = await readdir(tracksDirectory()); } catch { names = []; }
      made.clear();
      for (const name of names.filter(isGeneratedTrackId)) {
        try {
          const receipt = JSON.parse(await readFile(path.join(tracksDirectory(), name, "receipt.json"), "utf8"));
          const outcomes = (await readFile(path.join(tracksDirectory(), name, "outcomes.jsonl"), "utf8").catch(() => ""))
            .split("\n").filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
          const audioKept = await stat(path.join(tracksDirectory(), name, "track.wav")).then(() => true, () => false);
          remember(receipt, outcomes, audioKept);
        } catch { /* A folder without a readable receipt is not a track. */ }
      }
    },
    /**
     * The newest made tracks and how each landed, for the agent: what Moondog made, never the
     * listener's taste. Each outcome counts plays that ran to the end, were skipped within 30
     * seconds, were stopped later, or that the listener asked for again by name. Moondog's own
     * replays are counted apart, so its picks never read as the listener's.
     */
    recentTracks(limit = 5) {
      const listeners = (entry) => entry.outcome !== "replayed" || entry.by === "listener";
      return [...made.values()].sort((left, right) => String(right.made_at).localeCompare(String(left.made_at))).slice(0, limit)
        .map(({ outcomes, ...track }) => {
          const theirs = outcomes.filter(listeners);
          const counts = Object.fromEntries(OUTCOMES.map((kind) => [kind === "replayed" ? "asked_for_again" : kind, theirs.filter((entry) => entry.outcome === kind).length]));
          return { ...track, outcomes: { ...counts, replayed_by_moondog: outcomes.length - theirs.length },
            ...(theirs.length ? { last_outcome: theirs.at(-1).outcome === "replayed" ? "asked_for_again" : theirs.at(-1).outcome } : {}) };
        });
    },
    /** What a room's player reports. A made track that plays to its end was completed; one that stops or gives way was skipped or stopped. */
    observe(event) {
      const track = event?.track;
      if (event?.type === "playing" && track?.generated === true && isGeneratedTrackId(track.id)) {
        if (playing?.id !== track.id) {
          close(false);
          playing = { id: track.id, heardMs: 0, since: Date.now() };
        } else if (playing.since === null) playing.since = Date.now();
      } else if (event?.type === "playing" && playing && track && track.generated !== true) {
        // A song from the catalog after a made track in a library playlist: the made track's play ended there.
        close(false);
      } else if (event?.type === "paused" && playing && playing.since !== null) {
        playing.heardMs += Date.now() - playing.since;
        playing.since = null;
      } else if (event?.type === "finished" && playing && (!track?.id || track.id === playing.id)) {
        close(true);
      } else if (event?.type === "failed" && playing && (!track?.id || track.id === playing.id)) {
        // A track the player could not play says nothing about the listener.
        playing = null;
      } else if (event?.type === "stopped" || (event?.type === "queue" && !(event.tracks ?? []).some((entry) => entry?.id === playing?.id))) {
        close(false);
      }
    },
    /** Waits for the outcomes still being written, as a room does before it closes. */
    flush: () => Promise.allSettled([...writing]),
    // A replay of the track playing now starts it over; that is not a skip.
    // A stream keeps only its newest tracks' audio; the receipt and outcomes of the rest stay. A track in the
    // listener's library keeps its audio, and a library that can't be read keeps it too.
    async removeAudio(id) {
      if (!isGeneratedTrackId(id)) return;
      try { if (keeps(id)) return; } catch { return; }
      await rm(path.join(tracksDirectory(), id, "track.wav"), { force: true }).catch(() => {});
      const entry = made.get(id);
      if (entry) entry.audio_kept = false;
    },
    restart(id) {
      if (playing?.id === id) playing = null;
    },
    // A play Moondog cut off as it began, as a stream past its time limit does, says nothing about the
    // listener. Without an id, whatever made track plays now, as when a stream's first track replaces it.
    discard(id) {
      if (playing && (id === undefined || playing.id === id)) playing = null;
    },
    recordReplay(id, by) {
      this.restart(id);
      return recordOutcome(id, { outcome: "replayed", by: by === "listener" ? "listener" : "moondog" });
    },
    ready: () => current.state === "ready",
    busy: () => running !== null,
    check,
    async save(settings) {
      await writeGenerationSettings(settings, environment, { platform, arch });
      return check();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // The terminal and the window each run a generator on one settings file. A change saved on one
    // side is checked again on the other; listeners hear it through subscribe.
    watch({ interval = 2000 } = {}) {
      const file = resolveGenerationSettingsFile(environment);
      const listener = () => { void check().catch(() => {}); };
      watchFile(file, { interval, persistent: false }, listener);
      return () => unwatchFile(file, listener);
    },
    sweep,
    /** The WAV of one generated track, or null when there is none. */
    trackFile: (id) => retainedTrackFile(id, environment),
    async receipt(id) {
      if (!isGeneratedTrackId(id)) return null;
      try {
        return JSON.parse(await readFile(path.join(tracksDirectory(), id, "receipt.json"), "utf8"));
      } catch {
        return null;
      }
    },
    /**
     * Makes one track and keeps it with its receipt. receipt holds what the host knows about why
     * the track sounds as it does; the generator adds what it ran and what it wrote.
     * Returns { id, title, seconds, seed, prompt, elapsed_ms, measured }.
     */
    async generate({ prompt, seconds = GENERATION_SECONDS.default, seed = randomInt(0, 2 ** 31 - 1), title, receipt = {} }, { signal, onProgress } = {}) {
      if (running) throw generationError("generation_busy", "Moondog is already making a track. Wait for it to finish.");
      if (!Number.isInteger(seconds) || seconds < GENERATION_SECONDS.min || seconds > GENERATION_SECONDS.max) {
        throw generationError("generation_seconds_invalid", `A track can be ${GENERATION_SECONDS.min} to ${GENERATION_SECONDS.max} seconds long.`);
      }
      if (typeof prompt !== "string" || !prompt.trim()) throw generationError("generation_prompt_empty", "Nothing was made: the prompt is empty.");
      // The slot is taken before anything waits, so two requests at once never both run.
      const id = randomUUID();
      running = { id };
      const folder = tracksDirectory();
      const temporary = path.join(folder, `.${id}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
      const started = Date.now();
      try {
        const status = await check();
        if (status.state !== "ready") throw generationError("generation_not_ready", "Local generation is not ready. The listener can turn it on in Settings or with /generation.");
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await chmod(folder, 0o700);
        await mkdir(temporary, { mode: 0o700 });
        const wav = path.join(temporary, "track.wav");
        onProgress?.({ stage: "starting" });
        const model = isStableAudioModel(status.model) ? status.model : DEFAULT_STABLE_AUDIO_MODEL;
        // The CPU build's small model stops at two minutes, so a longer track is made as long as it can be.
        const length = Math.min(seconds, stableAudioMaxSeconds(runtime, model));
        const measured = await run({ root: status.path, model, prompt, seconds: length, seed, out: wav }, { signal, onProgress });
        const audio = await wavInfo(wav).catch(() => null);
        if (!audio || audio.duration_seconds <= 0) throw generationError("generation_failed", "Stable Audio 3 finished but wrote no playable track.");
        await chmod(wav, 0o600);
        // How loud it runs from start to end, which its cover draws (cover.mjs); kept after a stream drops the audio.
        const loudness = await readLoudness(wav).catch(() => null);
        const elapsed = Date.now() - started;
        const spec = stableAudioRuntimeModels(runtime).models[model];
        const document = {
          receipt_version: "moondog-generated-track/1",
          generated_track_id: id,
          moondog_id: `moondog:generated:${id}`,
          created_at: now().toISOString(),
          title,
          ...receipt,
          generator: {
            adapter: "stable-audio-3", adapter_version: 1, model: spec.receipt, decoder: spec.decoder,
            // Receipts without a runtime were made by the MLX build, the only one before.
            ...(runtime === "tflite" ? { runtime: "tflite", precision: spec.precision } : {}),
            prompt, seconds: length, seed, steps: 8, cfg: 1, elapsed_ms: elapsed, ...(measured ? { measured } : {}),
            license: "Stability AI Community License; outputs belong to the listener",
          },
          audio: { file: "track.wav", ...audio, ...(loudness ? { loudness } : {}) },
        };
        await writeFile(path.join(temporary, "receipt.json"), `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
        await rename(temporary, path.join(folder, id));
        remember(document);
        return { id, title, seconds: length, seed, prompt, elapsed_ms: elapsed, duration_seconds: audio.duration_seconds, ...(measured ? { measured } : {}) };
      } catch (error) {
        await rm(temporary, { recursive: true, force: true }).catch(() => {});
        throw error;
      } finally {
        running = null;
      }
    },
    /**
     * Keeps a track written as a score (src/integrations/score): score is what the renderer plays,
     * sheet what the agent wrote, summary its key, tempo and sounds. The track gets the same folder,
     * receipt and outcomes as one Stable Audio 3 made, so replay, the library and the cover treat it
     * alike. It needs no install, so it does not ask whether Stable Audio 3 is on or ready.
     * Returns { id, title, seconds, prompt, elapsed_ms, duration_seconds }.
     */
    async compose({ score, sheet, summary = {}, prompt, title, receipt = {} }, { signal, onProgress } = {}) {
      if (running) throw generationError("generation_busy", "Moondog is already making a track. Wait for it to finish.");
      if (!score || typeof score !== "object") throw generationError("generation_prompt_empty", "Nothing was made: there is no score.");
      const id = randomUUID();
      running = { id };
      const folder = tracksDirectory();
      const temporary = path.join(folder, `.${id}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
      const started = Date.now();
      try {
        if (signal?.aborted) throw stopped();
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await chmod(folder, 0o700);
        await mkdir(temporary, { mode: 0o700 });
        const wav = path.join(temporary, "track.wav");
        onProgress?.({ stage: "composing" });
        const rendered = await renderScore(score, wav, { signal });
        const audio = await wavInfo(wav).catch(() => null);
        if (!audio || audio.duration_seconds <= 0) throw generationError("generation_failed", "The score was rendered but wrote no playable track.");
        await chmod(wav, 0o600);
        onProgress?.({ stage: "writing" });
        const loudness = await readLoudness(wav).catch(() => null);
        const elapsed = Date.now() - started;
        const document = {
          receipt_version: "moondog-generated-track/1",
          generated_track_id: id,
          moondog_id: `moondog:generated:${id}`,
          created_at: now().toISOString(),
          title,
          ...receipt,
          generator: {
            adapter: "dawn-score", adapter_version: 1, renderer: "DAWN SDK offline renderer",
            // The sheet is the track: Moondog can render it again or change a bar of it later.
            prompt, score: summary, sheet, seconds: Math.round(audio.duration_seconds), elapsed_ms: elapsed,
            ...(rendered?.clipped ? { clipped_samples: rendered.clipped } : {}),
            license: "Written by Moondog and rendered with the DAWN SDK (MIT License); outputs belong to the listener",
          },
          audio: { file: "track.wav", ...audio, ...(loudness ? { loudness } : {}) },
        };
        await writeFile(path.join(temporary, "receipt.json"), `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
        await rename(temporary, path.join(folder, id));
        remember(document);
        return { id, title, seconds: document.generator.seconds, prompt, elapsed_ms: elapsed, duration_seconds: audio.duration_seconds };
      } catch (error) {
        await rm(temporary, { recursive: true, force: true }).catch(() => {});
        throw error;
      } finally {
        running = null;
      }
    },
  };
}

// Moondog's atmosphere stream (docs/MUSIC_DECENTRALIZATION.md): from one compiled taste, a track at a
// time, each made while the last one plays and queued behind it, so a skip moves straight on. Each
// track features a different few of the taste's sounds; one the listener skips within 30 seconds
// steers the stream away from what it featured, and a track played through counts for little in the
// background. Stopping the player, other music, or the time limit ends it. One stream per room, on
// the room's one generator; only its newest tracks keep their audio, and every receipt stays.
const STREAM_SKIP_MS = 30_000;
// How long a later track waits for its own name before it takes a numbered one.
const NAMING_TIMEOUT_MS = 10_000;
export function createAtmosphereStream({ generator, player, now = Date.now, keepAudio = 3 }) {
  let stream = null;
  // What the surfaces see (view()) and hear (subscribe): the phase, and the end with its reason.
  const listeners = new Set();
  let shown = "null";
  // Events wait their turn, so a listener that stops the stream from inside one never reorders them.
  const events = [];
  let delivering = false;
  const deliver = (event) => {
    events.push(event);
    if (delivering) return;
    delivering = true;
    try {
      while (events.length) {
        const next = events.shift();
        for (const listener of [...listeners]) {
          try { listener(structuredClone(next)); } catch { /* A surface's redraw cannot stop the stream. */ }
        }
      }
    } finally {
      delivering = false;
    }
  };
  const viewOf = (current) => current ? {
    // Nothing of it plays yet; it waits in the dry gap for its next track; it makes the next behind one loaded; or it only plays.
    phase: !current.current ? "starting" : current.waiting ? "waiting" : current.making ? "making" : "playing",
    started_at: new Date(current.startedAt).toISOString(), ends_at: new Date(current.endsAt).toISOString(), tracks_made: current.made.length,
  } : null;
  // Called after anything that may change the view; only a real change reaches the listeners.
  const changed = () => {
    const view = viewOf(stream);
    const key = JSON.stringify(view);
    if (key === shown) return;
    shown = key;
    deliver({ view, ended: null });
  };
  // The tracks of a stream that gave way to Moondog's next one, while the player may still hold one of
  // them; a listener's stop before the new stream's first track plays stops them too.
  let heldOver = null;
  const end = (reason) => {
    const ending = stream;
    if (!ending) return null;
    stream = null;
    ending.controller.abort();
    ending.ended = reason;
    heldOver = reason === "replaced" && (ending.current || heldOver)
      ? new Set([...(heldOver ?? []), ...ending.made.map((made) => made.id)]) : null;
    shown = "null";
    deliver({ view: null, ended: reason });
    return ending;
  };
  const trackFor = (ending, position) => {
    const variation = streamVariation(ending.compiled, position, ending.leaveOut);
    // The first track carries the stream's own name; a later one is named as it is made (nameFor), or numbered.
    return { variation, prompt: stableAudioPrompt(variation), title: position === 0 ? ending.title : `${ending.title} · ${position + 1}`,
      receipt: { ...ending.receipt, shaped_by: variation.descriptors, ...(variation.bpm ? { bpm: variation.bpm } : {}),
        stream: { name: ending.title, started_at: new Date(ending.startedAt).toISOString(), position: position + 1, featured: variation.featured } } };
  };
  // A name of its own for a later track, asked of the stream's namer within a few seconds. One that
  // fails, is slow, or repeats a name this stream gave keeps the numbered name.
  const nameFor = async (ending, variation, numbered) => {
    if (typeof ending.nameTrack !== "function") return numbered;
    const timeout = AbortSignal.timeout(NAMING_TIMEOUT_MS);
    try {
      const name = await Promise.race([
        ending.nameTrack({
          stream: ending.title, featured: variation.featured,
          sound: variation.descriptors.map((descriptor) => descriptor.term).filter((term) => !variation.featured.includes(term)),
          ...(variation.bpm ? { bpm: variation.bpm } : {}), earlier: [...ending.names],
        }, { signal: AbortSignal.any([timeout, ending.controller.signal]) }),
        new Promise((resolve) => { timeout.addEventListener("abort", () => resolve(null), { once: true }); }),
      ]);
      const text = typeof name === "string" ? name.trim() : "";
      return text && !ending.names.some((earlier) => earlier.toLocaleLowerCase() === text.toLocaleLowerCase()) ? text : numbered;
    } catch {
      return numbered;
    }
  };
  // The tracks that started playing keep their audio, the newest few; the rest keep their receipts.
  const prune = (current) => {
    const played = current.made.filter((made) => made.started);
    for (const made of played.slice(0, Math.max(0, played.length - keepAudio))) {
      if (!made.pruned) { made.pruned = true; void generator.removeAudio?.(made.id); }
    }
  };
  // How long the track playing now was heard, pauses left out, as its outcome counts it.
  const heard = (playing) => playing.heardMs + (playing.since === null ? 0 : now() - playing.since);
  // Another track fits when it would end within the time limit, after what is left of the one playing now.
  const fits = (current) => {
    const playing = current.current;
    const left = playing && !playing.finished ? Math.max(0, (playing.seconds ?? current.seconds) * 1000 - heard(playing)) : 0;
    return now() + left + current.seconds * 1000 <= current.endsAt;
  };
  // The track playing now was left early: within 30 seconds, what it featured stays out from now on.
  const leftEarly = (current) => {
    const before = current.current;
    if (!before || before.finished || before.steered || heard(before) >= STREAM_SKIP_MS) return;
    before.steered = true;
    for (const term of current.made.find((made) => made.id === before.id)?.featured ?? []) current.leaveOut.add(term);
  };
  // Past the time limit a queued track never starts, even after a long pause; the player stops
  // before it, and the stream ends.
  const expired = (current) => now() >= current.endsAt;
  const endInTime = () => {
    end("time");
    player.stop?.();
  };
  // Nothing is queued after the track that just ended: the next plays once made, or the stream ends.
  const ranDry = (current) => {
    if (current.making || fits(current)) {
      current.waiting = true;
      void makeNext();
    } else end("time");
  };
  const makeNext = async () => {
    const current = stream;
    if (!current || current.making || current.next || !fits(current)) return;
    current.making = true;
    changed();
    try {
      const { prompt, title: numbered, receipt, variation } = trackFor(current, current.made.length);
      const title = await nameFor(current, variation, numbered);
      if (stream !== current) return;
      current.names.push(title);
      const made = await generator.generate({ prompt, seconds: current.seconds, title, receipt }, { signal: current.controller.signal });
      if (stream !== current) return;
      const file = await generator.trackFile(made.id);
      if (stream !== current) return;
      // A queue that ran dry waits for this track; past the time limit it does not start.
      if (current.waiting && expired(current)) { end("time"); return; }
      current.made.push({ id: made.id, featured: variation.featured, started: false, seconds: made.duration_seconds });
      current.next = made.id;
      // Made, so what the player reports from here on sees the stream as only playing.
      current.making = false;
      const track = { id: made.id, title: made.title, seconds: made.duration_seconds, file };
      // A queue that ran dry while this was made starts again with it.
      if (current.waiting) { current.waiting = false; player.playGenerated(track); } else player.enqueueGenerated(track);
      current.onTrack?.(made);
    } catch (error) {
      // A run stopped with the stream is not a failure; anything else ends the stream.
      if (stream === current && error?.code !== "generation_stopped") end("failed");
    } finally {
      current.making = false;
      changed();
    }
  };
  // What the room's player reports moves the stream along or ends it.
  const move = (event) => {
    const current = stream;
    // Until its first track plays, what the player reports is about the music before it.
    if (!current || !current.current) return;
    const track = event?.track;
    const ours = (id) => current.made.some((made) => made.id === id);
    // A queue or a song that is not one of the stream's tracks is other music, which ends the stream.
    if (event?.type === "queue" || event?.type === "playing") {
      const items = Array.isArray(event.tracks) ? event.tracks : track ? [track] : [];
      if (items.some((item) => !item?.generated || (item.id && !ours(item.id)))) { end("other_music"); return; }
    }
    // The terminal can stop an expired track while it loads, before launching the audio player.
    if (event?.type === "loading" && track?.id && track.id === current.next && expired(current)) {
      endInTime();
      return;
    }
    const isCurrent = track?.id && track.id === current.current.id;
    if (event?.type === "playing" && track?.id && track.id === current.next) {
      // The window may already have moved on to it when the time limit had passed. The generator
      // has begun counting it, and Moondog's own stop must not read as the listener's skip.
      if (expired(current)) { generator.discard?.(track.id); endInTime(); return; }
      leftEarly(current);
      const made = current.made.find((entry) => entry.id === track.id);
      current.current = { id: track.id, heardMs: 0, since: now(), finished: false, seconds: made?.seconds };
      if (made) made.started = true;
      current.next = null;
      current.waiting = false;
      prune(current);
      void makeNext();
    } else if (event?.type === "paused" && isCurrent && current.current.since !== null) {
      current.current.heardMs += now() - current.current.since;
      current.current.since = null;
    } else if (event?.type === "playing" && isCurrent && current.current.since === null) {
      current.current.since = now();
    } else if (event?.type === "skipped" && isCurrent) {
      // A skip past the end of the queue moves on to the next track once it is made.
      leftEarly(current);
      current.current.finished = true;
      if (!current.next) ranDry(current);
      else if (expired(current)) endInTime();
    } else if ((event?.type === "finished" || event?.type === "failed") && isCurrent) {
      // A track that could not play says nothing about the listener; it is passed over like one that ended.
      current.current.finished = true;
      if (!current.next) ranDry(current);
      else if (expired(current)) endInTime();
    } else if (event?.type === "stopped" && !current.waiting && !current.starting) {
      end("stopped");
    }
  };
  return {
    active: () => stream !== null,
    status() {
      if (!stream) return null;
      // Fixed times, so the agent's context changes only when the stream does.
      return { tracks_made: stream.made.length, started_at: new Date(stream.startedAt).toISOString(),
        ends_at: new Date(stream.endsAt).toISOString(), steering_away_from: [...stream.leaveOut] };
    },
    /** For the surfaces: { phase, started_at, ends_at, tracks_made }, or null when no stream runs. */
    view: () => viewOf(stream),
    /** Hears { view, ended } once for each change: the start, each phase, each track made, and the end with its reason. */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /**
     * Starts a stream from a compiled taste and plays its first track; the next is made at once.
     * beforePlay runs once the first track exists, so other music pauses only when there is one to
     * play. Returns the first track. A stream already running gives way to the new one, and its track
     * plays on until the first new one takes over, so nothing goes silent while that is made.
     */
    async start({ compiled, title, seconds, minutes, receipt = {} }, { signal, onProgress, onTrack, beforePlay, nameTrack } = {}) {
      end("replaced");
      const current = { compiled, title, seconds, receipt, onTrack, startedAt: now(), endsAt: now() + minutes * 60_000,
        made: [], names: [title], nameTrack, leaveOut: new Set(), current: null, next: null, waiting: false, making: true, controller: new AbortController() };
      stream = current;
      changed();
      const stopped = () => Object.assign(new Error("The stream was stopped before it began."), { code: "generation_stopped" });
      try {
        const { prompt, title: first, receipt: firstReceipt, variation } = trackFor(current, 0);
        const made = await generator.generate({ prompt, seconds, title: first, receipt: firstReceipt },
          { signal: signal ? AbortSignal.any([signal, current.controller.signal]) : current.controller.signal, onProgress });
        const file = await generator.trackFile(made.id);
        // A stream replaced, or a reply stopped, while the first track was made plays nothing.
        if (stream !== current || signal?.aborted) throw stopped();
        await beforePlay?.();
        if (stream !== current || signal?.aborted) throw stopped();
        current.made.push({ id: made.id, featured: variation.featured, started: true, seconds: made.duration_seconds });
        current.current = { id: made.id, heardMs: 0, since: now(), finished: false, seconds: made.duration_seconds };
        current.making = false;
        // The made track it replaces, a single one or the last stream's, was cut off by Moondog, not
        // left by the listener: counted as a skip, it would steer later tracks away from its sound.
        generator.discard?.();
        // Whatever was playing stops for the first track; that stop is not the listener's.
        current.starting = true;
        try { player.playGenerated({ id: made.id, title: made.title, seconds: made.duration_seconds, file }); } finally { current.starting = false; }
        heldOver = null;
        onTrack?.(made);
        void makeNext();
        changed();
        return { made, prompt, variation };
      } catch (error) {
        // A reply stopped while the first track was made is the listener's own stop, not a failure.
        if (stream === current) end(error?.code === "generation_stopped" ? "asked" : "failed");
        // Why it ended tells the listener turning it off apart from a stop of the reply.
        if (error?.code === "generation_stopped" && error.ended === undefined) error.ended = current.ended ?? null;
        throw error;
      }
    },
    stop(reason = "asked") {
      const held = heldOver;
      const ending = end(reason);
      // Before its first track plays, the player still holds the music from before the stream, which
      // stays, unless that is the track of the stream it replaced. A stream replaced by Moondog's next
      // track or stream plays on until that one takes over.
      if (ending && reason !== "replaced" && (ending.current || held)) player.stop?.();
      return ending ? { tracks_made: ending.made.length } : null;
    },
    /** What the room's player reports, which moves the stream along or ends it. */
    observe(event) {
      // Other music, or a stop, means the player no longer holds the replaced stream's tracks.
      if (heldOver) {
        const items = Array.isArray(event?.tracks) ? event.tracks : event?.track ? [event.track] : [];
        if (event?.type === "stopped" || ((event?.type === "queue" || event?.type === "playing") && items.some((item) => !heldOver.has(item?.id)))) heldOver = null;
      }
      move(event);
      changed();
    },
  };
}
