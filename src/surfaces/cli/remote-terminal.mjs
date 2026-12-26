// The terminal of a client in another process, as the listening room in the server sees it. The client owns
// the real one: it reads the keys, knows the size, and writes what arrives here (terminal-client.mjs).
import { Readable, Writable } from "node:stream";

import { getCapabilities, resetCapabilitiesCache, setCapabilities, setKittyProtocolActive } from "@earendil-works/pi-tui";

import { terminalVariables } from "../../runtime/server/client-environment.mjs";

// The terminal whose settings the process holds now. Drawing and reading keys never pause halfway, so each
// takes the settings over before it begins and nothing has to give them back.
let current = null;

/** send(message) reaches the client. environment: the client's own. */
export function createRemoteTerminal({ send, environment, columns = 80, rows = 24 }) {
  const variables = terminalVariables(environment);
  let capabilities = null;
  let kitty = false;
  let onInput = null;
  let onResize = null;
  let entered = () => {};
  const write = (data) => { if (data) send({ type: "write", data }); };

  function within(work) {
    if (current !== terminal) {
      if (current) current.keepCapabilities();
      current = terminal;
      for (const name of Object.keys(terminalVariables(process.env))) if (!(name in variables)) delete process.env[name];
      Object.assign(process.env, variables);
      if (capabilities) setCapabilities(capabilities); else resetCapabilitiesCache();
      setKittyProtocolActive(kitty);
      entered();
    }
    return work();
  }

  // Sign-in asks its questions on plain streams while the room is paused.
  const input = new Readable({ read() {} });
  Object.assign(input, { isTTY: true, isRaw: false, setRawMode(on) { input.isRaw = on; send({ type: "raw", on }); return input; } });
  input.on("resume", () => send({ type: "listen", on: true }));
  input.on("pause", () => send({ type: "listen", on: false }));
  const output = new Writable({ decodeStrings: false, write(chunk, _encoding, done) { write(String(chunk)); done(); } });
  Object.defineProperties(output, { isTTY: { value: true }, columns: { get: () => columns }, rows: { get: () => rows } });

  const terminal = {
    within,
    keepCapabilities() { capabilities = getCapabilities(); },
    /** Runs whenever this terminal takes over from another one. */
    onEnter(listener) { entered = listener; if (current === terminal) entered(); },
    streams: { input, output },
    get columns() { return columns; },
    get rows() { return rows; },
    get kittyProtocolActive() { return kitty; },
    start(input_, resize) { onInput = input_; onResize = resize; send({ type: "start" }); },
    stop() { onInput = null; onResize = null; send({ type: "stop" }); },
    async drainInput() {},
    write,
    moveBy(lines) { if (lines) write(lines > 0 ? `\x1b[${lines}B` : `\x1b[${-lines}A`); },
    hideCursor: () => write("\x1b[?25l"),
    showCursor: () => write("\x1b[?25h"),
    clearLine: () => write("\x1b[K"),
    clearFromCursor: () => write("\x1b[J"),
    clearScreen: () => write("\x1b[2J\x1b[H"),
    setTitle: (title) => send({ type: "title", title }),
    setProgress: (active) => send({ type: "progress", active }),
    setProgramStatus: (status) => send({ type: "program-status", status }),
    /** What the client sends. */
    receive(message) {
      if (message.type === "input") {
        if (kitty !== (message.kitty === true)) {
          kitty = message.kitty === true;
          if (current === terminal) setKittyProtocolActive(kitty);
        }
        const deliver = onInput;
        if (deliver) within(() => deliver(String(message.data)));
      } else if (message.type === "stream-input") input.push(String(message.data));
      else if (message.type === "resize") {
        ({ columns, rows } = message);
        output.emit("resize");
        if (onResize) within(onResize);
      }
    },
    /** The client is gone. */
    release() { onInput = null; onResize = null; input.push(null); if (current === terminal) current = null; },
  };
  return terminal;
}
