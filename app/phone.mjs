// Settings › iPhone: whether this Mac takes the Moondog iPhone app, kept beside the window's place. While it is on
// and the app runs, the phone's host (mobile/host/phone-host.mjs) listens on this Mac's Tailscale address and opens
// the phone's room in the shared server. What keeps it from that, such as Tailscale being off, is tried again by
// itself, because the listener may be away with the phone when it goes.
import { readFileSync, writeFileSync } from "node:fs";

const RETRY_MS = 20_000;
const LONGEST_RETRY_MS = 5 * 60_000;
// What the page can say about why the phone can't reach this Mac. Anything else reads as a plain failure.
const PROBLEMS = { tailscale_unavailable: "tailscale", phone_port_in_use: "busy", phones_unsupported: "older", memory_in_use: "older" };

/**
 * file: where the choice is kept. open({ onConnected }): from phone-host.mjs; resolves once the phone can connect.
 * renewKey(): replaces the pairing key.
 * onChange(state): { on, phase: "off" | "starting" | "ready" | "problem", problem, link, code, connected, paired }.
 */
export function createPhone({ file, open, renewKey, onChange = () => {}, retryMs = RETRY_MS }) {
  let saved = { on: false, paired: false };
  try {
    const read = JSON.parse(readFileSync(file, "utf8"));
    saved = { on: read?.on === true, paired: read?.paired === true };
  } catch { /* Off until the listener turns it on. */ }
  // The app starts it once its window is there, and lets go of it before an update.
  let awake = false;
  let host = null;
  let connected = false;
  let timer = null;
  let wait = retryMs;
  let work = Promise.resolve();
  const nothing = { phase: "off", problem: null, link: null, code: null, connected: false };
  let now = nothing;
  const state = () => ({ ...saved, ...now });
  const show = (next) => { now = { ...nothing, ...next }; onChange(state()); };
  const save = (next) => {
    saved = { ...saved, ...next };
    try { writeFileSync(file, JSON.stringify(saved)); } catch { /* The choice holds until Moondog quits. */ }
  };
  const wanted = () => awake && saved.on;
  const showHost = () => show({ phase: "ready", link: host.link, code: host.code, connected });
  function failed(error) {
    if (!wanted()) return;
    if (error) process.stderr.write(`iPhone: ${error.message}\n`);
    show({ phase: "problem", problem: PROBLEMS[error?.code] ?? "failed" });
    clearTimeout(timer);
    timer = setTimeout(settle, wait);
    timer.unref?.();
    wait = Math.min(wait * 2, LONGEST_RETRY_MS);
  }
  // One step at a time, so turning it off and on again never meets its own open port.
  function settle() {
    clearTimeout(timer);
    work = work.then(async () => {
      if (!wanted()) {
        const last = host;
        host = null;
        await last?.close();
        return;
      }
      if (host) return;
      try {
        connected = false;
        const mine = await open({ onConnected(next) {
          connected = next;
          if (next && !saved.paired) save({ paired: true });
          if (host && wanted()) showHost();
        } });
        host = mine;
        wait = retryMs;
        if (wanted()) showHost();
        void mine.ended.then(async (error) => {
          if (host !== mine) return;
          host = null;
          // Its port is free before the next try.
          work = work.then(() => mine.close());
          failed(error);
        });
      } catch (error) { failed(error); }
    });
    return work;
  }
  return {
    state,
    set(on) {
      if (on !== saved.on) save({ on });
      return this.retry();
    },
    /** Tries again at once. */
    retry() {
      wait = retryMs;
      if (host && wanted()) showHost();
      else show({ phase: wanted() ? "starting" : "off" });
      void settle();
      return state();
    },
    /** A new pairing code. The old one stops working at once, and a phone paired with it is let go. */
    async renew() {
      await renewKey();
      save({ paired: false });
      if (wanted()) show({ phase: "starting" });
      work = work.then(async () => {
        const last = host;
        host = null;
        await last?.close();
      });
      await settle();
      return state();
    },
    start() { awake = true; if (saved.on) this.retry(); },
    async stop() { awake = false; show({ phase: "off" }); await settle(); },
  };
}
