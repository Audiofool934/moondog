// What the listener asks for with one click: a song from the record's tonearm, or Moondog's own channel from the On Air
// button. Both send words into the open conversation and show at once that something is coming, until it plays or a
// reply ends without it.
import { timeOfDay } from "../strings.mjs";
import { shortcuts } from "./platform.mjs";
import { name, setIcon } from "./ui.mjs";

/**
 * `state` is the window's own; `t()` gives its strings now. `submit(words)` sends a message and says whether it went,
 * after `rest()` settles the page. `settle()` stops the records answering the pointer, and `redraw()` draws what plays.
 */
export function createAsks({ state, t, send, button, reduced, nowPlaying, can, control, rest, submit, notice, streamingTurn, settle, redraw }) {
  // The tonearm plays and pauses, as on a turntable: a click lifts it off the record and the music
  // stops; another sets it down and the music plays. A pointer near it lights it in its own dots, most
  // where the pointer is, and more the closer it comes. A click anywhere else on the record folds it
  // away into the bar. Before anything is said, the record folds nowhere, so only its arm answers a click.
  // With nothing loaded on any player, a click on the arm asks Moondog for a song, as the words
  // "Play something for right now" would, in the conversation that is open. The arm goes down at once
  // and waits on the still record, cued; the record turns when the music plays. While it waits, until a
  // few seconds after a reply that starts no music, it asks nothing more, and then it lifts. A paused
  // song is still loaded, so the arm resumes it instead.
  const CUE_GRACE_MS = 4000;
  let cue = null;
  const armReady = () => {
    const now = nowPlaying();
    return now ? can(now, now.playing ? "pausing" : "resuming") : !cueing(now) && state.ready && !state.streaming;
  };
  // While it waits, the arm still keeps its clicks, so another click neither asks again nor folds the
  // record; so does an arm resting on the record On Air is cutting.
  const onArm = (target, event) => (armReady() || Boolean(cue) || Boolean(nowPlaying()?.making)) && target?.hit(event.clientX, event.clientY) === "arm";
  const nearArm = (target, event) => (armReady() ? target?.near(event.clientX, event.clientY) : target?.near(null));
  // The arm rests on the record while the music plays, whatever started or stopped it, while it waits for
  // the song it asked for, and while On Air cuts its next record; the record turns only with the music.
  // Its wait ends when the music plays, so a later pause lifts it at once.
  const armDown = (now) => cueing(now) || Boolean(now?.playing) || Boolean(now?.making);
  function setArm() {
    if (nowPlaying()) { control("toggle", "record"); return; }
    if (cueing(null) || !state.ready || state.streaming) return;
    rest();
    if (!submit(t()("armPrompt"))) return;
    if (state.model?.state === "configured") cue = { at: Date.now(), seen: false, ended: 0 };
    // The arm has nothing more to offer a click until the music plays, so it stops answering the pointer.
    settle();
    redraw();
  }
  // Whether a request still waits for what it asked for: the arm for its song, On Air for its stream.
  // It ends once `done`; a reply that ends without it, or none started within 15 seconds, ends it once
  // the grace runs out.
  function waits(ask, done) {
    clearTimeout(ask.timer);
    if (done) return false;
    if (state.streaming) ask.seen = true;
    else if (ask.seen || Date.now() - ask.at > 15_000) ask.ended ||= Date.now();
    if (ask.ended && Date.now() - ask.ended >= CUE_GRACE_MS) return false;
    // The window looks again when the wait could run out; a reply's end looks for itself.
    if (!state.streaming) ask.timer = setTimeout(redraw, (ask.ended ? ask.ended + CUE_GRACE_MS : ask.at + 15_000) - Date.now() + 20);
    return true;
  }
  // Whether the arm still waits on the record for the song it asked for.
  function cueing(now) {
    if (cue && !waits(cue, now?.playing)) cue = null;
    return Boolean(cue);
  }

  // Moondog's own channel, beside the music in the bar. A click asks for it in the open conversation, in
  // the listener's words, as the arm asks for a song; the agent starts the stream from the listener's
  // taste and the moment. Another click, its key or the menu takes it off the air, and nothing resumes. The
  // mark lights in ink, with no fill of its own, from the click on; while it waits for a record it dips
  // once every few seconds.
  const available = () => state.ready && state.generation?.state === "ready" && state.model?.state === "configured";
  // The click that asked, until the stream appears, or the grace after a reply that started none runs out.
  let ask = null;
  // The arm's cue that click set, so taking it off the air lifts the arm at once.
  let airCue = null;
  function pending() {
    if (ask && !waits(ask, Boolean(state.onAir))) ask = null;
    return Boolean(ask);
  }
  let drawn = "";
  function render() {
    const phase = state.onAir?.phase ?? (pending() ? "pending" : null);
    const waiting = phase === "pending" || phase === "starting" || phase === "waiting";
    // A running stream can always be stopped; a disabled button would get no tooltip, so it hides instead.
    const hidden = !state.onAir && !available();
    // The end is an upper bound, so it reads as a clock, never a countdown.
    const label = !phase ? t()("goOnAir") : phase === "waiting" ? t()("onAirMaking") : waiting ? t()("goingOnAir")
      : t()("onAirUntil", { time: timeOfDay(state.onAir.endsAt, state.locale, { day: false }) });
    const key = [hidden, phase, label].join("|");
    if (key !== drawn) {
      drawn = key;
      button.hidden = hidden;
      button.classList.toggle("lit", Boolean(phase));
      setIcon(button, phase ? "on-air-lit" : "on-air");
      button.setAttribute("aria-pressed", String(Boolean(state.onAir)));
      name(button, label, shortcuts.onAir);
    }
    pulse(waiting && !hidden);
  }
  // One 400 ms dip every 5 seconds, added by a timer, so nothing loops on its own; it rests while the
  // window is hidden and never runs with reduced motion.
  const PULSE_MS = 5_000;
  let pulseTimer = 0;
  function pulse(on) {
    if (on && !document.hidden && !reduced.matches) { pulseTimer ||= setInterval(() => button.classList.add("pulse"), PULSE_MS); return; }
    clearInterval(pulseTimer);
    pulseTimer = 0;
    button.classList.remove("pulse");
  }
  button.addEventListener("animationend", (event) => { if (event.animationName === "on-air-dip") button.classList.remove("pulse"); });
  document.addEventListener("visibilitychange", render);
  function toggle() {
    if (state.onAir) { stop(); return; }
    // Asked and not on air yet: the request is taken back, with the reply making it.
    if (pending()) {
      // Only the reply to the click, in the conversation it was sent in, is stopped.
      if (state.streaming && state.current === ask.session) send({ type: "cancel", session: state.current });
      forget();
      liftCue();
      redraw();
      return;
    }
    if (!available()) return;
    if (state.streaming) { notice(t()("waitForReply")); return; }
    rest();
    if (!submit(t()("onAirPrompt"))) return;
    ask = { at: Date.now(), seen: false, ended: 0, session: state.current };
    // With nothing loaded on any player, the arm goes down on the still record too: music is coming.
    if (!nowPlaying() && state.model?.state === "configured") {
      cue = airCue = { at: Date.now(), seen: false, ended: 0 };
      settle();
    }
    redraw();
  }
  // Off air. A reply still starting the stream stops with it, so its agent never takes the stop for a
  // failure to try again.
  function stop() {
    send({ type: "on-air-stop" });
    if (state.onAir?.phase === "starting" && startingHere()) send({ type: "cancel", session: state.current });
    forget();
    liftCue();
    redraw();
  }
  // Whether the reply on screen is the one starting the stream; a reply in another conversation may be.
  const startingHere = () => Boolean(streamingTurn(state.streaming)?.activity?.some((call) => call.tool === "moondog_start_stream" && call.state === "running"));
  // The click's wait is over once the stream appears or the listener takes it back, so a stream that
  // ends later never falls back to looking asked for.
  function forget() {
    if (ask) clearTimeout(ask.timer);
    ask = null;
  }
  function liftCue() {
    if (cue && cue === airCue) { clearTimeout(cue.timer); cue = null; }
    airCue = null;
  }
  button.addEventListener("click", toggle);

  return { armDown, onArm, nearArm, setArm, available, render, toggle, stop, forget,
    /** The reply to the arm's or the button's request has begun, so its end can lift the arm and the mark. */
    answered() {
      if (cue) cue.seen = true;
      if (ask) ask.seen = true;
    } };
}
