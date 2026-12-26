// What the local server and its clients share: where they meet, what they say first, and how a message
// is framed. Anyone who can reach the socket can use the listener's account, so both sides check that
// its directory is the listener's alone.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { chmod, lstat, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { resolveMoondogStateDirectory } from "../../core/state-directory.mjs";
import { resolveMoondogAuthFile } from "../pi/persistent-credential-store.mjs";

// A terminal reads this line in the installed Mac app before it starts that app's server, so keep its form.
export const SERVER_PROTOCOL = 1;
// One request, with its images.
export const MAX_LINE_BYTES = 64 * 1024 * 1024;
// macOS allows 103 bytes and Linux 107.
const MAX_SOCKET_PATH = 103;

// The model and keys a client may send with a message. They belong to the terminal they were set in, so
// the server never takes its own.
export const RUN_VARIABLES = Object.freeze(["MOONDOG_PROVIDER", "MOONDOG_MODEL", "MOONDOG_EFFORT",
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_FEDERATION_RULE_ID", "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_SERVICE_ACCOUNT_ID", "ANTHROPIC_IDENTITY_TOKEN_FILE", "ANTHROPIC_WORKSPACE_ID",
  "BRAVE_SEARCH_API_KEY", "DEEPSEEK_API_KEY", "GEMINI_API_KEY", "MOONSHOT_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "XAI_API_KEY", "ZAI_API_KEY"]);

// The exit code of a server that found the state directory in use.
export const MEMORY_IN_USE_EXIT = 75;

export const coded = (code, message, details) => Object.assign(new Error(message), { code }, details);

/** The run variables set in an environment, or null when there are none. */
export function runEnvironment(environment = process.env) {
  const set = RUN_VARIABLES.filter((name) => environment[name]?.trim()).map((name) => [name, environment[name]]);
  return set.length ? Object.fromEntries(set) : null;
}

const real = (directory) => {
  try { return realpathSync(directory); } catch { return path.resolve(directory); }
};

/** One pair of state and config directories has one server. */
export function serverPaths(environment = process.env) {
  const state = real(resolveMoondogStateDirectory(environment));
  const config = real(path.dirname(resolveMoondogAuthFile(environment)));
  let socketDirectory = state;
  let socket = path.join(state, "server.sock");
  if (Buffer.byteLength(socket) > MAX_SOCKET_PATH) {
    // Not TMPDIR, which can differ between a terminal and an app.
    socketDirectory = path.join("/tmp", `moondog-${os.userInfo().uid}`);
    socket = path.join(socketDirectory, `${createHash("sha256").update(`${state}\0${config}`).digest("hex").slice(0, 24)}.sock`);
  }
  return { state, config, socketDirectory, socket, log: path.join(state, "server.log") };
}

/** Until the clients move to the server, it leaves the listener's real profile alone. */
export function assertIsolated(environment = process.env) {
  const { state, config } = serverPaths(environment);
  const { XDG_STATE_HOME, XDG_CONFIG_HOME } = environment;
  for (const defaults of [serverPaths({}), serverPaths({ XDG_STATE_HOME, XDG_CONFIG_HOME })]) {
    if ([defaults.state, defaults.config].some((directory) => directory === state || directory === config)) {
      throw coded("server_default_profile", "The Moondog server is not ready for your own profile yet. Set MOONDOG_STATE_HOME and MOONDOG_CONFIG_HOME to other directories to try it.");
    }
  }
}

/** Refuses a socket directory that someone else owns or can open. */
export async function secureDirectory(directory, { create = false } = {}) {
  if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
  const found = await lstat(directory);
  if (!found.isDirectory() || found.uid !== process.getuid()) throw coded("server_directory_unsafe", `${directory} must be a directory that belongs to you.`);
  if (found.mode & 0o077) {
    if (!create) throw coded("server_directory_unsafe", `${directory} must be open to you alone.`);
    await chmod(directory, 0o700);
  }
}

/** Calls onMessage with each JSON line that arrives, and onError once when the other side breaks the rules. */
export function readMessages(socket, { onMessage, onError, maximum = MAX_LINE_BYTES }) {
  let parts = [];
  let size = 0;
  let broken = false;
  const fail = (error) => { broken = true; parts = []; onError(error); };
  socket.on("data", (chunk) => {
    let from = 0;
    while (!broken) {
      const end = chunk.indexOf(10, from);
      const part = chunk.subarray(from, end === -1 ? undefined : end);
      size += part.length;
      if (size > maximum) return fail(coded("message_too_large", "This message is too large for the Moondog server."));
      parts.push(part);
      if (end === -1) return;
      const line = Buffer.concat(parts).toString("utf8");
      parts = [];
      size = 0;
      from = end + 1;
      let message;
      try { message = JSON.parse(line); } catch { /* Refused below. */ }
      if (!message || typeof message !== "object" || Array.isArray(message)) return fail(coded("invalid_request", "The Moondog server and its client exchange one JSON object per line."));
      onMessage(message);
    }
  });
}

export const writeMessage = (socket, message) => socket.write(`${JSON.stringify(message)}\n`);
