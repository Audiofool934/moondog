// The listening room in this terminal while its application runs in the server. Keys go there, and what the
// room draws comes back. If the server goes away, the terminal is put back in order and the room opens again.
import { ProcessTerminal } from "@earendil-works/pi-tui";

import { coded } from "../../runtime/server/protocol.mjs";

// Undoes what a room may have set, for one that could not do it itself: a held frame, the mouse, no wrapping,
// colour notices, the alternate screen and a hidden cursor.
const RESTORE = ["\x1b[?2026l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?7h\x1b[?2031l", "\x1b[?1049l\x1b[?25h"];
// A server that keeps ending is not started for ever.
const RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;
// Another client takes at least this long to bring the next server, so the listener is told why it is quiet.
const NOTICE_MS = 10_000;

/**
 * client: from createRoomClient. environment: what the server may know of this terminal. updater: this
 * installation's own. Resolves with { request, exitCode } when the room ends.
 */
export async function runTerminalClient({ client, environment, cwd = process.cwd(), checkUpdates, runUpdate, terminal = new ProcessTerminal(),
  stdin = process.stdin, stdout = process.stdout, signalTarget = process }) {
  let channel = null;
  let drawing = false;
  let listening = false;
  // The conversation the room shows, for opening it again after its server ended.
  let resume = null;
  const calls = new Map();
  const handlers = { checkUpdates: (_params, options) => checkUpdates(options), runUpdate: ({ args }, options) => runUpdate(args, options) };
  const send = (message) => channel?.send(message);
  const size = () => ({ columns: terminal.columns, rows: terminal.rows });
  const streamInput = (data) => send({ type: "stream-input", data: String(data) });
  function listen(on) {
    if (on === listening) return;
    listening = on;
    if (on) { stdin.setEncoding("utf8"); stdin.on("data", streamInput); stdin.resume(); }
    else { stdin.off("data", streamInput); if (!drawing) stdin.pause(); }
  }
  function reset() {
    for (const controller of calls.values()) controller.abort();
    calls.clear();
    listen(false);
    if (!drawing) return void stdin.setRawMode?.(false);
    drawing = false;
    stdout.write(RESTORE[0]);
    terminal.stop();
    stdout.write(RESTORE[1]);
  }
  async function answer({ id, name, params }) {
    const controller = new AbortController();
    calls.set(id, controller);
    try {
      const result = await handlers[name](params ?? {}, { signal: controller.signal, onProgress: (text) => send({ type: "call-progress", id, text }) });
      send({ type: "answer", id, result: result ?? null });
    } catch (error) { send({ type: "answer", id, error: { message: String(error?.message ?? error), code: error?.code ?? null } }); }
    finally { calls.delete(id); }
  }
  const receive = {
    write: ({ data }) => stdout.write(data),
    start() {
      drawing = true;
      listen(false);
      terminal.start((data) => send({ type: "input", data, kitty: terminal.kittyProtocolActive }), () => send({ type: "resize", ...size() }));
    },
    stop() { drawing = false; terminal.stop(); },
    raw: ({ on }) => stdin.setRawMode?.(on),
    listen: ({ on }) => listen(on),
    session: ({ id }) => { resume = id; },
    title: ({ title }) => terminal.setTitle(title),
    progress: ({ active }) => terminal.setProgress(active),
    "program-status": ({ status }) => terminal.setProgramStatus(status),
    call: (message) => void answer(message),
    "call-abort": ({ id }) => calls.get(id)?.abort(),
  };

  const signals = { SIGTERM: 143, SIGHUP: 129 };
  const leaving = Promise.withResolvers();
  const onSignal = Object.fromEntries(Object.entries(signals).map(([name, exitCode]) => [name, () => leaving.resolve({ exitCode })]));
  for (const [name, listener] of Object.entries(onSignal)) signalTarget.once(name, listener);
  const restarts = [];
  let startAfter = 0;
  try {
    for (;;) {
      const ended = Promise.withResolvers();
      channel = await client.openRoom({ kind: "terminal", environment, cwd, ...size(), resume }, {
        onMessage: (message) => { if (message.type === "exit") ended.resolve(message); else receive[message.type]?.(message); },
        onLost: () => ended.resolve({ lost: true }),
        startAfter,
      });
      const end = await Promise.race([ended.promise, leaving.promise]);
      const mine = channel;
      if (end.lost || end.restart !== undefined) {
        reset();
        startAfter = end.restart ?? 0;
        if (startAfter >= NOTICE_MS) stdout.write("Moondog is updating. This conversation opens again when it is done.\r\n");
        restarts.push(Date.now());
        if (restarts.filter((at) => Date.now() - at < RESTART_WINDOW_MS).length > RESTARTS) throw coded("server_unavailable", "The Moondog server keeps stopping. Its log is server.log in the state directory.");
        continue;
      }
      if (end.error) throw new Error(end.error);
      // Leaving on a signal: the room hears that this client is gone, and its reply goes on.
      if (end.exitCode !== undefined && !end.type) reset();
      channel = null;
      mine.close();
      return { request: end.request, exitCode: end.exitCode ?? 0 };
    }
  } catch (error) { reset(); throw error; }
  finally { for (const [name, listener] of Object.entries(onSignal)) signalTarget.off(name, listener); }
}
