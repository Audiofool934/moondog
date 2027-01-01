// The rooms of one server: a desktop window, an iPhone or a terminal each, on the services they share. A room draws
// for its client and answers in its own conversations. When the client leaves, the reply under way goes on
// without a player, and the room ends once it is saved.
import { EventEmitter } from "node:events";

import { createTerminalPreviewPlayer } from "../../integrations/apple-music/terminal-preview-player.mjs";
import { createRemoteTerminal } from "../../surfaces/cli/remote-terminal.mjs";
import { createRoomServices } from "../../surfaces/cli/room-services.mjs";
import { runSharedCommand } from "../../surfaces/cli/shared-commands.mjs";
import { runMoondogTui } from "../../surfaces/cli/tui.mjs";
import { createReplyDirectory } from "../reply-directory.mjs";
import { environmentFor, readClientEnvironment } from "./client-environment.mjs";
import { PHONE_HOST } from "./phone-client.mjs";
import { coded } from "./protocol.mjs";

/** A port whose other end is in the client. What arrives before the room listens waits for start(). */
function createPort(post) {
  const port = new EventEmitter();
  let waiting = [];
  port.postMessage = post;
  port.start = () => { const early = waiting; waiting = null; for (const data of early ?? []) port.emit("message", { data }); };
  port.deliver = (data) => { if (waiting) waiting.push(data); else port.emit("message", { data }); };
  return port;
}

/** Tells the client which conversation its room shows, so that it can open the same one in the next server. */
function followSession(application, send) {
  let shown = null;
  return (message) => {
    const session = application()?.memorySession?.session_id ?? null;
    if (session !== shown) send({ type: "session", id: shown = session });
    send(message);
  };
}

/**
 * services: from createListenerServices with server: true, after startRoom. window: loads { runRoom, createPlayer }
 * where this server can draw the desktop's room, or null.
 */
export function createRoomHost({ services, lyrics, window = null }) {
  const replies = createReplyDirectory();

  async function openTerminal({ environment: sent, cwd, columns, rows, resume }, post) {
    let client = null;
    const send = followSession(() => client?.application, post);
    const environment = environmentFor(sent);
    const terminal = createRemoteTerminal({ send, environment: sent, columns, rows });
    client = await services.openClient({ environment, previewPlayer: await createTerminalPreviewPlayer({ environment }) });
    const leave = new AbortController();
    const interrupt = new AbortController();
    const signals = new EventEmitter();
    // The client's own installation is the one to update, so it answers for it.
    const calls = new Map();
    let sequence = 0;
    const call = (name, params, { signal, onProgress } = {}) => new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const id = ++sequence;
      const abort = () => { calls.delete(id); send({ type: "call-abort", id }); reject(signal.reason); };
      signal?.addEventListener("abort", abort, { once: true });
      calls.set(id, { onProgress, settle: ({ result, error }) => {
        signal?.removeEventListener("abort", abort);
        calls.delete(id);
        if (error) reject(coded(error.code, error.message)); else resolve(result);
      } });
      send({ type: "call", id, name, params });
    });
    let restart = null;
    let left = false;
    // The terminal is free as soon as the room is off it; a reply may go on behind.
    const release = (request, error) => {
      if (left) return;
      left = true;
      for (const { settle } of [...calls.values()]) settle({ error: { code: "client_left", message: "This terminal has closed." } });
      send({ type: "exit", ...(restart === null ? {} : { restart }), ...(request ? { request } : {}), ...(signals.exitCode ? { exitCode: signals.exitCode } : {}), ...(error ? { error: error.message } : {}) });
      terminal.release();
      client.detach();
    };
    const ended = (async () => {
      try {
        const runtime = await client.createAgent();
        const request = await runMoondogTui({
          ...createRoomServices({ services: client, runtime, lyrics, host: { terminal, terminalStreams: terminal.streams } }),
          checkUpdates: (options) => call("checkUpdates", {}, options), runUpdate: (args, options) => call("runUpdate", { args }, options),
          replies, leave: { signal: leave.signal, interrupt: interrupt.signal, left: release }, signalTarget: signals, cwd, environment, resume,
        });
        release(request);
      } catch (error) { release(undefined, error); throw error; }
      finally { await client.close(); }
    })();
    return {
      receive(message) {
        if (message?.type === "answer") calls.get(message.id)?.settle(message);
        else if (message?.type === "call-progress") calls.get(message.id)?.onProgress?.(message.text);
        else terminal.receive(message);
      },
      leave(again = null) { restart ??= again; leave.abort(); },
      interrupt(again = null) { restart ??= again; interrupt.abort(); signals.emit("SIGTERM"); },
      ended,
    };
  }

  async function openWindow({ kind, environment: sent, resume }, post) {
    const phone = kind === "phone";
    let shown = null;
    // The page is told which conversation it shows, and the client keeps it for the next server.
    const send = (message) => {
      const session = message.port?.type === "ready" || message.port?.type === "session" ? message.port.current : shown;
      if (session !== shown) post({ type: "session", id: shown = session });
      post(message);
    };
    if (!window) throw coded("windows_unsupported", "This Moondog server can't draw the desktop's window.");
    const port = createPort((data) => send({ port: data }));
    const hostPort = createPort((data) => send({ host: data }));
    hostPort.start();
    const focus = new EventTarget();
    const quit = new AbortController();
    const interrupt = new AbortController();
    // The store follows the region of the listener's Mac, which only the app can read.
    if (sent.MOONDOG_SYSTEM_REGION) process.env.MOONDOG_SYSTEM_REGION = sent.MOONDOG_SYSTEM_REGION;
    const { runRoom, createPlayer } = await window();
    const previewPlayer = createPlayer(port);
    const client = await services.openClient({ environment: environmentFor(sent), previewPlayer, host: { ...(phone ? PHONE_HOST : {}), musicPreviewPlayer: previewPlayer } });
    let restart = null;
    const exit = (error) => send({ host: { type: "exit", ...(restart === null ? {} : { restart }), ...(error ? { error: error.message } : {}) } });
    const ended = (async () => {
      try {
        const runtime = await client.createAgent();
        await runRoom({ ...createRoomServices({ services: client, runtime, lyrics, host: {} }), replies },
          { port, hostPort: phone ? null : hostPort, send: (message) => port.postMessage(message), quit: quit.signal, interrupt: interrupt.signal, focus, resume });
        exit();
      } catch (error) { exit(error); throw error; }
      finally { await client.close(); }
    })();
    const end = (reason, again) => {
      restart ??= again ?? null;
      if (quit.signal.aborted) return;
      if (reason === "leave") client.detach();
      quit.abort(reason);
    };
    return {
      receive(message) {
        if (message?.port) port.deliver(message.port);
        else if (message?.host?.type === "focus") focus.dispatchEvent(new Event("focus"));
        else if (message?.host?.type === "quit") end("quit");
        else if (message?.host) hostPort.deliver(message.host);
      },
      leave: (again) => end("leave", again),
      interrupt: (again) => { interrupt.abort(); end("quit", again); },
      ended,
    };
  }

  return {
    replies,
    openRoom(params, { send, client }) {
      const { environment, cwd, columns, rows } = params;
      const sent = readClientEnvironment(environment);
      if (params.kind !== client || (client === "terminal" && (typeof cwd !== "string" || ![columns, rows].every((size) => Number.isSafeInteger(size) && size > 0)))) {
        throw coded("invalid_request", "This room can't be opened.");
      }
      return client === "terminal" ? openTerminal({ ...params, environment: sent }, send) : openWindow({ ...params, environment: sent }, send);
    },
    /** One of shared-commands.mjs, as the launcher read it. Its words come back instead of going to an output. */
    async runCommand({ options, environment }) {
      const client = await services.openClient({ environment: environmentFor(readClientEnvironment(environment)) });
      let output = "";
      try {
        const exitCode = await runSharedCommand({ options, services: client, stdout: { write: (words) => { output += words; } } });
        return { output, exitCode };
      } finally { await client.close(); }
    },
  };
}
