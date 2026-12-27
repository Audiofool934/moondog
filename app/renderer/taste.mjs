// The listener's taste, open in the room in the conversation's place, as a playlist opens: what Moondog's profile
// says about them, their history pressed as a record, and the reading a model wrote from it. The artists and
// tracks it rests on are the taste view in the sidebar beside it (taste-list.mjs); a row unfolded there lights
// that artist across the record here. The composer stays below.
import { importSourcePage } from "../../src/surfaces/import-source-history.mjs";
import { createPressing } from "./pressing.mjs";
import { blankRecord, make, scrollbar } from "./ui.mjs";

const KIND_LABELS = { observation: "tasteMeasured", hypothesis: "tasteInterpretation", listener_assertion: "tasteYourChoice" };
const BUILD_PHASES = { synthesis: "tasteBuildSynthesis", check: "tasteBuildCheck", revision: "tasteBuildRevision", complete: "tasteBuildComplete" };

function importHistory({ state, send }) {
  const node = make("details", "taste-imports");
  const summary = make("summary");
  const nav = make("div", "taste-import-nav");
  const previous = make("button", "button small quiet"), next = make("button", "button small quiet");
  previous.type = next.type = "button";
  const position = make("span", "taste-note");
  position.setAttribute("aria-live", "polite");
  nav.append(previous, position, next);
  const list = make("ol", "taste-import-list"), note = make("p", "taste-note");
  node.append(summary, nav, list, note);
  let current = null, language = null, expected = null;

  function show(history) {
    if (history === current && language === state.locale) return;
    current = history;
    language = state.locale;
    const page = importSourcePage(history, language);
    summary.textContent = page.title;
    position.textContent = page.position;
    nav.hidden = page.previousOffset === null && page.nextOffset === null;
    for (const [button, label, offset] of [[previous, page.previous, page.previousOffset], [next, page.next, page.nextOffset]]) {
      button.textContent = label;
      button.disabled = offset === null;
      button.onclick = () => {
        if (offset === null || expected === offset) return;
        expected = offset;
        send({ type: "taste-imports", offset });
      };
    }
    note.hidden = !page.note;
    note.textContent = page.note;
    list.replaceChildren(...page.entries.map(entry => {
      const item = make("li");
      item.append(make("strong", "", entry.title));
      for (const line of [entry.dates, entry.effects, entry.note]) {
        if (line) item.append(make("p", "taste-note", line));
      }
      return item;
    }));
  }

  return { node,
    update(first) { show(current?.offset ? current : first); },
    receive(history) {
      if (!history || expected === null || history.offset !== expected) return;
      expected = null;
      const focused = document.activeElement;
      show(history);
      if (nav.contains(focused) && (focused.disabled || !nav.contains(document.activeElement))) {
        (nav.hidden ? summary : previous.disabled ? next : previous).focus({ preventScroll: true });
      }
    },
    reset() { current = null; expected = null; node.open = false; },
  };
}

export function createTaste({ root, state, send, t, onClose, onChooseModel, onImport, onPoster }) {
  const say = (key, params) => t()(key, params);
  const scroller = make("div", "taste-scroll");
  const column = make("div", "taste-column");
  scroller.append(column);
  root.append(scroller);
  scrollbar(scroller, { inset: 50 });
  // The record of the listener's history, built once so its needle and range stay while the page redraws.
  const pressing = createPressing({ t, locale: () => state.locale, onPoster });
  const imports = importHistory({ state, send });
  const waiting = make("div", "taste-empty taste-waiting");
  const readingHeading = make("h2", "taste-heading");
  readingHeading.tabIndex = -1;
  const controls = make("div");
  const status = make("p", "taste-note"), disclosure = make("p", "taste-note");
  status.id = "taste-build-status";
  status.setAttribute("role", "status");
  disclosure.id = "taste-build-disclosure";
  const actions = make("div", "taste-actions");
  const choose = make("button", "button small quiet"), buildButton = make("button", "button small quiet");
  choose.type = buildButton.type = "button";
  choose.dataset.key = "taste:choose-model";
  choose.addEventListener("click", onChooseModel);
  buildButton.addEventListener("click", () => {
    if (state.tasteBuild?.state === "running") return send({ type: "taste-build-cancel" });
    const resumeBuildId = page()?.reading?.resumeBuildId;
    send({ type: "taste-build", ...(resumeBuildId ? { resumeBuildId } : {}) });
  });
  actions.append(choose, buildButton);
  controls.append(status, disclosure, actions);
  let pressed = null;
  let pinned = null;
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented && !root.closest("[inert]")) { event.preventDefault(); onClose(); }
  });
  const page = () => state.tasteData ?? null;

  function updateBuild() {
    const build = state.tasteBuild ?? {};
    const reading = page()?.reading;
    const readingState = reading?.state;
    const running = build.state === "running";
    const needsModel = build.state === "error" && build.reason === "model_required";
    let message = "", action = "";
    if (running) {
      message = say(BUILD_PHASES[build.phase] ?? "tasteBuildStarting");
      if (build.retry) message += " " + say("tasteBuildRetrying", build.retry);
      action = "tasteBuildCancel";
    } else if (build.state === "cancelled") {
      message = say(build.beforeStart ? "stopped" : "tasteBuildCancelled");
      action = build.beforeStart ? "tasteBuildRetry" : "tasteBuildResume";
    } else if (build.state === "error") {
      if (build.reason !== "no_evidence") {
        message = needsModel ? say("tasteBuildModelRequired") : [say("tasteBuildError"), build.error].filter(Boolean).join(" ");
        action = "tasteBuildRetry";
      }
    } else if (reading?.failedOn) {
      message = [say("tasteReadingFailed", { date: reading.failedOn }), reading.failureReason].filter(Boolean).join(" ");
      action = "tasteBuildRetry";
    } else if (reading?.resumeBuildId) action = "tasteBuildResume";
    else if (readingState === "missing") action = "tasteBuildStart";
    else if (readingState === "stale" || readingState === "current_through") action = "tasteBuildUpdate";

    const focused = document.activeElement;
    if (status.textContent !== message) status.textContent = message;
    disclosure.textContent = say("tasteBuildDisclosure");
    disclosure.hidden = !action || running;
    choose.textContent = say("tasteBuildChooseModel");
    choose.hidden = !needsModel && build.reason !== "resume_model_changed";
    buildButton.dataset.key = running ? "taste:build-cancel" : "taste:build";
    buildButton.textContent = action ? say(action) : "";
    buildButton.hidden = !action;
    buildButton.setAttribute("aria-describedby", [message && status.id, !disclosure.hidden && disclosure.id].filter(Boolean).join(" "));
    controls.hidden = !message && !action;
    if (controls.contains(focused) && (focused.hidden || controls.hidden)) focusReadingAction();
  }

  function focusReadingAction() {
    (controls.hidden || buildButton.hidden ? readingHeading : buildButton).focus({ preventScroll: true });
  }

  function head(data) {
    const node = make("header", "taste-head");
    const title = make("div", "taste-title");
    title.append(make("h1", "taste-name", say("tasteTitle")));
    if (data?.state === "ready") {
      const report = make("button", "button small quiet", say("tasteReport"));
      report.type = "button";
      report.dataset.key = "taste:report";
      report.addEventListener("click", () => send({ type: "taste-report" }));
      title.append(report);
    }
    node.append(title);
    // The overview reads as one line of facts under the title, wrapping where the room is narrow.
    const lines = data?.state === "ready" ? data.overview ?? [] : [];
    if (lines.length) node.append(make("p", "taste-overview", lines.join(" · ")));
    return node;
  }

  function reading(value) {
    if (!value && (!state.tasteBuild || state.tasteBuild.state === "idle" || state.tasteBuild.reason === "no_evidence")) return null;
    const node = make("section", "taste-reading");
    readingHeading.textContent = say("tasteReading");
    node.append(readingHeading);
    if (!value || value.state === "missing") {
      if (value) node.append(make("p", "taste-note", say("tasteReadingMissing")));
      node.append(controls);
      return node;
    }
    const built = { version: value.version ?? "", date: value.builtAt ?? "", through: value.listeningThrough ?? "" };
    const dateLabel = value.state === "stale" ? "tasteReadingStale"
      : value.state === "current_through" && value.listeningThrough ? "tasteReadingThrough" : "tasteReadingBuilt";
    node.append(make("p", "taste-note", say(dateLabel, built)));
    for (const line of value.choiceChanges ?? []) node.append(make("p", "taste-note", line));
    if (value.summary) node.append(make("p", "taste-summary", value.summary));
    if (value.findings?.length) {
      const list = make("ol", "taste-findings");
      for (const finding of value.findings) {
        const item = make("li");
        item.value = finding.number;
        // A finding that names an artist on the record lights that artist there.
        item.addEventListener("mouseenter", () => pressing.focusFrom(finding.statement));
        item.addEventListener("mouseleave", () => pressing.pin(pinned));
        item.append(make("p", "", finding.statement));
        const kind = value.state === "stale" && finding.kind === "listener_assertion" ? "tasteVersionedChoice" : KIND_LABELS[finding.kind];
        const meta = [kind ? say(kind, built) : "", finding.scope].filter(Boolean).join(" · ");
        if (meta) item.append(make("span", "", meta));
        list.append(item);
      }
      node.append(list);
    }
    node.append(controls);
    return node;
  }

  function render() {
    root.hidden = !state.taste;
    if (!state.taste) return;
    const data = page();
    // The record is the same node across redraws; a control in it keeps the focus it had.
    const active = document.activeElement;
    let held = pressing.node.contains(active) || imports.node.contains(active) || controls.contains(active) || active === readingHeading ? active : null;
    const reportFocused = active?.dataset.key === "taste:report";
    const nodes = [head(data)];
    if (data?.importSourceHistory) { imports.update(data.importSourceHistory); nodes.push(imports.node); }
    if (!data || data.state === "reading") {
      // A long history takes a few seconds to read. A record being cut stands where theirs will.
      if (!waiting.firstChild) waiting.append(blankRecord({ cutting: true }), make("p", ""));
      waiting.lastChild.textContent = say("loading");
      nodes.push(waiting);
    }
    else if (data.state !== "ready") {
      if ((!data.importSourceHistory?.total && !data.importSourceHistory?.collectionState) || state.tasteBuild?.reason === "no_evidence") {
        const empty = make("div", "taste-empty");
        empty.append(blankRecord());
        for (const line of data.lines ?? []) empty.append(make("p", "", line));
        const bring = make("button", "button", say("importHistory"));
        bring.type = "button";
        bring.addEventListener("click", onImport);
        empty.append(bring);
        nodes.push(empty);
      }
    } else {
      if (pressed !== data) { pressed = data; pressing.update(data, data.subjects); pressing.pin(pinned); } else pressing.language();
      // The record drew its notes again and gave the focus to the same artist's new row.
      if (pressing.node.contains(document.activeElement)) held = document.activeElement;
      if (data.history) nodes.push(pressing.node);
    }
    const saved = reading(data?.reading);
    if (saved) nodes.push(saved);
    updateBuild();
    const top = scroller.scrollTop;
    column.replaceChildren(...nodes);
    scroller.scrollTop = top;
    if (held?.isConnected) {
      if (controls.contains(held) && (controls.hidden || held.hidden)) focusReadingAction();
      else held.focus({ preventScroll: true });
    } else if (reportFocused) column.querySelector('[data-key="taste:report"]')?.focus({ preventScroll: true });
  }

  return {
    render,
    buildChanged() {
      if (!state.taste) return;
      if (controls.isConnected && state.tasteBuild?.reason !== "no_evidence") updateBuild();
      else render();
    },
    importPage: imports.receive,
    // The artist a row unfolded in the taste view stands for, lit across the record until it folds.
    pin(name) { pinned = name ?? null; pressing.pin(pinned); },
    reset() { scroller.scrollTop = 0; pressing.reset(); imports.reset(); pressed = null; },
  };
}
