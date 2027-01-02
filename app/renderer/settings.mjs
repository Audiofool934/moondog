// Settings: one sheet over the window, the places on the left and the open one on the right. Every
// change goes to the core, which saves it where the terminal reads it. A choice shows at once and
// the core's next status confirms it, so nothing waits on a rebuild to look chosen.
import { appIconSvg, iconShape } from "../../src/surfaces/brand/app-icon.mjs";
import { COVER_LIGHT, CUSTOM_START, THEMES } from "../themes.mjs";
import { wearTheme } from "./theme.mjs";
import { languageTag, timeOfDay } from "../strings.mjs";
import { icon, make, name, scrollbar, setIcon } from "./ui.mjs";
import { importHistoryStrings } from "../../src/i18n/import-history.mjs";
import { SCRATCH_MS, scratchMark } from "./mark.mjs";
import { isMac, platform, shortcuts } from "./platform.mjs";
import { motion } from "./music-motion.mjs";
import { chooseMusicFolder, folderRead } from "./library-parts.mjs";

const SECTIONS = ["general", "appearance", "visuals", "model", "playback", "library", "memory", "phone", "about"];
// The thinking levels offered for every model that thinks; the core gives each model the nearest it has.
export const EFFORTS = Object.freeze(["off", "low", "medium", "high", "xhigh", "max"]);
const ICONS = { general: "globe", appearance: "appearance", visuals: "hills", model: "model", playback: "speaker", library: "import", memory: "memory", phone: "phone", about: "info" };
// Spotify names device types in English; the icon says the kind, so no word is needed.
const DEVICE_ICONS = { computer: "laptop", smartphone: "phone", tablet: "phone", tv: "tv" };
// The chosen app icon's ring on the icon's 1024 canvas: at the 64 px the sheet draws it, a 1.5 px line
// 3 px clear of the tile (412).
const RING = 472;
const REDIRECT_URI = "http://127.0.0.1:43821/callback";
const SPOTIFY_DASHBOARD = "https://developer.spotify.com/dashboard";
// NetEase plays through its own command line tool, installed and signed in from Terminal (app/README.md).
const NETEASE_SETUP = isMac ? "npm install -g @music163/ncm-cli && brew install mpv && ncm-cli login"
  : "npm install -g @music163/ncm-cli\nncm-cli login";
// What NetEase's row says until ncm-cli is ready.
const NETEASE_STATES = { missing: "neteaseMissing", signed_out: "neteaseSignedOut", unavailable: "neteaseUnavailable", unknown: "checking" };
// What the Stable Audio 3 row says under its name, by what the core found at its folder.
const GENERATION_STATES = { missing: "generationNotFound", incomplete: "generationIncomplete", unsupported: "generationUnsupported", unknown: "checking" };
// The two models Moondog downloads, best sound first. The sizes, the shared text encoder included,
// stand in until the core reports its own.
const GENERATION_MODELS = [
  { id: "medium", name: "Medium", detail: "generationBestSound", bytes: 5_179_055_990 },
  { id: "small-music", name: "Small Music", detail: "generationLighter", bytes: 1_704_727_702 },
];
const STABILITY_LICENSE = "https://stability.ai/license";
const GEMMA_TERMS = "https://huggingface.co/stabilityai/stable-audio-3-optimized/blob/main/LICENSE_GEMMA.md";
// A download that stopped, by the setup's error code: the sentence that says why. Anything else reads as a plain stop.
const SETUP_ERRORS = { setup_disk_full: "generationNoSpace", setup_verification_failed: "generationBadFile", setup_offline: "generationOffline",
  setup_busy: "generationBusy", setup_unsupported: "generationUnsupported" };
// Off the Mac, Stable Audio 3 runs on the processor, and these texts say "this computer" (the key's Pc twin).
const MACHINE_TEXTS = new Set(["generationNotFound", "generationUnsupported", "generationNote", "generationRemoveAsk", "generationNoSpace",
  "generationNotInstalled", "generationNoWeights"]);
const machineText = (key) => !isMac && MACHINE_TEXTS.has(key) ? `${key}Pc` : key;
// What Stability's own folder runs to get Medium: install.bat on Windows.
const INSTALL_COMMAND = platform === "win32" ? ".\\install.bat --download medium" : "./install.sh --download medium";
const LASTFM_KEY_PAGE = "https://www.last.fm/api/account/create";
const TAILSCALE = "https://tailscale.com/download/mac";
const PHONE_APP = "https://github.com/Audiofool934/moondog/blob/main/mobile/README.md";
// Why the iPhone can't reach this Mac (app/phone.mjs).
const PHONE_PROBLEMS = { tailscale: "phoneTailscale", busy: "phoneBusy", older: "phoneOlder" };
const SITE = "https://moondog.audiofool.ai";
// The core's error codes the listener can act on. Anything else reads as a plain failure; the raw
// message goes to the console only.
const SIGN_IN_ERRORS = { connect_while_answering: "waitForReply", sign_in_busy: "signInBusy" };
const IMPORT_ERRORS = {
  import_while_answering: "waitForReply",
  youtube_music_library_csv_columns: "importCsvColumns",
  history_import_zip_unsupported: "importZipUnknown",
  history_import_zip_ambiguous: "importZipMixed",
  history_import_zip_unreadable: "importZipUnreadable",
  history_import_zip_changed: "importZipChanged",
  history_import_json_unsupported: "importJsonUnsupported",
  history_import_too_long: "importTooLong",
};
const LASTFM_ACCESS = new Set(["lastfm_key_missing", "lastfm_key_invalid"]);
// Notices about a settings action, shown in the sheet when the renderer passes them on: where they
// show, what they say, and which shown-at-once choice they take back.
const NOTICES = { model_unknown: ["model", "noticeModelUnknown", "model"], transfer_failed: ["playback", "noticeTransferFailed"],
  "sign-out": [null, "noticeFailed", "spotify"], "music-service": ["playback", "noticeFailed", "service"], language: ["general", "noticeFailed", "locale"],
  model: ["model", "noticeFailed", "model"], effort: ["model", "noticeFailed", "effort"], "default-model": ["model", "noticeFailed"],
  "default-effort": ["model", "noticeFailed"], "list-model": ["model", "noticeFailed"], "order-models": ["model", "noticeFailed"], "endpoint-remove": ["model", "noticeFailed"],
  "model-role": ["model", "noticeFailed"],
  generation: ["playback", "noticeFailed", "generation"], "generation-check": ["playback", "noticeFailed"], "generation-cancel": ["playback", "noticeFailed"],
  local_music_folder_missing: ["music-folders", "noticeMusicFolderMissing"], local_music_folder_too_wide: ["music-folders", "noticeMusicFolderWide"],
  local_music_folder_closed: ["music-folders", "noticeMusicFolderClosed"], local_music_folder_refused: ["music-folders", "noticeMusicFolderRefused"],
  "generation-remove": ["playback", "noticeFailed", "generation"], "generation-model": ["playback", "noticeFailed"] };
// The endpoint errors the listener can fix in the form; any other reads as a plain failure.
const ENDPOINT_ERRORS = { endpoint_url_invalid: "endpointUrlInvalid", endpoint_models_unavailable: "endpointModelsUnavailable",
  endpoint_models_missing: "endpointModelsUnavailable", endpoint_name_invalid: "endpointNameInvalid" };
// The row that unfolds the providers without a key yet. It opens as a provider's row does, one at a
// time, and no provider's ID has a colon.
const MORE_PROVIDERS = "providers:more";
// Why an invite code for Moondog's own model was not taken.
const INVITE_ERRORS ={ invite_invalid: "inviteInvalid", invite_revoked: "inviteRevoked", invite_unreachable: "inviteUnreachable", beta_ended: "moondogBetaEnded" };
// Window keys on the left, player keys on the right.
const SHORTCUTS = [[shortcuts.new, "newConversation"], [shortcuts.settings, "settings"], [shortcuts.stop, "stopReply"], ["/", "commands"], [shortcuts.sidebar, "conversations"],
  [shortcuts.library, "library"], [shortcuts.taste, "taste"],
  [shortcuts.player, "player"], [shortcuts.record, "record"], [shortcuts.play, "playPause"], [shortcuts.next, "nextSong"], [shortcuts.previous, "previousSong"], [shortcuts.onAir, "onAir"],
  [shortcuts.zoomIn, "zoomIn"], [shortcuts.zoomOut, "zoomOut"], [shortcuts.zoomNone, "zoomNone"]];
const warn = (what, message) => { if (message) console.warn(`[moondog] ${what}: ${message}`); };

// Each control carries a key, so the focus comes back to it when the section redraws. A button
// without its own action submits the form it sits in, so a click and Enter do the same thing.
function button(label, className, onClick, key) {
  const node = make("button", className, label);
  node.type = onClick ? "button" : "submit";
  node.dataset.key = key ?? `button:${className}:${label}`;
  if (onClick) node.addEventListener("click", onClick);
  return node;
}
function link(text, href) {
  const node = make("a", "link", text);
  node.href = href;
  node.target = "_blank";
  node.rel = "noreferrer";
  node.dataset.key = `link:${href}`;
  node.append(icon("external"));
  return node;
}

export function createSettings({ state, send, t, appleMusic = null, visuals = null, onHide = null, onMotion = null }) {
  const say = (key, params) => t()(key, params);
  const sheet = make("div", "sheet");
  sheet.hidden = true;
  const card = make("div", "sheet-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.tabIndex = -1;
  const nav = make("nav", "sheet-nav");
  const body = make("div", "sheet-body frame");
  const scroller = make("div", "sheet-scroll");
  body.append(scroller);
  const close = make("button", "tool sheet-close");
  close.type = "button";
  close.dataset.key = "close";
  close.append(icon("close"));
  close.addEventListener("click", () => (asking ? asking.skip() : hide()));
  card.append(nav, body, close);
  sheet.append(card);
  document.body.append(sheet);
  scrollbar(scroller);
  // A click beside the first run doesn't skip it; only the close button or Escape does.
  sheet.addEventListener("mousedown", (event) => { if (event.target === sheet && !asking) hide(); });
  const windowNode = document.querySelector("[data-window]");

  // The places are built once and only their state changes, so a message from the core never
  // replaces the row under the pointer.
  const tabs = new Map();
  // The window's look belongs to the Mac app, so a window without it, such as the project page's, leaves it out.
  const sections = SECTIONS.filter((id) => (id !== "appearance" || window.moondogApp?.setAppearance) && (id !== "visuals" || visuals)
    && (id !== "phone" || (isMac && window.moondogApp?.phone)));
  for (const id of sections) {
    const tab = make("button", "sheet-tab");
    tab.type = "button";
    tab.dataset.key = `nav:${id}`;
    const label = make("span");
    tab.append(icon(ICONS[id]), label);
    tab.addEventListener("click", () => go(id));
    nav.append(tab);
    tabs.set(id, { tab, label });
  }

  let section = "general";
  let isOpen = false;
  let closing = 0;
  // The first run (first-run.mjs) asks in this sheet: one place at a time, with no others beside it,
  // and the close button skips the rest. { step, at, of, answer, skip } while it asks.
  let asking = null;
  let openedFor = null;
  let content = null;
  let copiedTimer = 0;
  // What the core told this sheet; the sheet asks again each time a section opens.
  const data = { providers: null, providersError: null, folderTaken: null, folderName: null, models: new Map(), modelsFailed: new Set(), expanded: undefined, signingOut: new Set(),
    list: null, listError: false, toggles: new Map(), order: null, dragging: false, listPending: new Map(), endpoint: null, invite: { busy: false, error: null },
    roles: null, rolesError: false, rolePending: new Map(), expandedRole: null,
    devices: null, devicesError: false, devicesLoading: false, memories: null, auth: null, error: null, importing: null, version: null, appearance: null, copied: null, focus: null, phaseOffset: null,
    lastfm: { username: "", needsKey: false, keyError: false, savingKey: false },
    drafts: { remember: "", lastfm: "", lastfmKey: "", spotifyClientId: "", endpointName: "", endpointUrl: "", endpointKey: "", endpointModels: "", inviteCode: "", generationPath: "" } };

  // A choice stands until the core's next status, which always brings a new model object and says
  // what really happened.
  const pending = new Map();
  const expect = (kind, value) => pending.set(kind, { value, status: state.model });
  function expected(kind, actual) {
    const entry = pending.get(kind);
    if (entry && entry.status === state.model) return entry.value;
    pending.delete(kind);
    return actual;
  }

  // Settings opened while the first run asks takes the sheet; the first run comes back when it closes.
  // `why` is a line over the section for a sheet that opened in the way of something else.
  function show(name = section, { why = null } = {}) {
    asking = null;
    openedFor = why;
    open(name);
  }
  // The first run's step, or nothing to let it go. A step already in view is only redrawn, since
  // opening asks the core again and the core answers with a status that asks again.
  function ask(flow) {
    if (!flow) { if (asking) hide(); return; }
    const same = asking && isOpen && asking.step === flow.step;
    asking = flow;
    if (same) render(); else open(flow.step);
  }
  // While the sheet is open, the window behind it takes no focus or clicks.
  function open(name) {
    const next = sections.includes(name) ? name : "general";
    const wasOpen = isOpen;
    const moved = next !== section;
    if (moved) { data.error = null; data.report = null; scroller.scrollTop = 0; }
    section = next;
    clearTimeout(closing);
    delete sheet.dataset.state;
    sheet.hidden = false;
    if (!wasOpen) {
      content = null;
      // Each opening starts with the providers and the music service in use folded. An endpoint still
      // being saved keeps its form.
      data.expanded = undefined;
      data.servicePanel = undefined;
      data.neteaseCheck = null;
      data.generationCheck = null;
      data.agreeing = null;
      data.removing = null;
      data.phoneCode = false;
      if (!data.endpoint?.busy) data.endpoint = null;
    }
    isOpen = true;
    if (windowNode) windowNode.inert = true;
    refresh();
    render({ entering: wasOpen && moved });
    // A sign-in that waits for an answer takes the focus; otherwise the sheet itself does, so the
    // arrow keys move between places and Tab reaches the first one.
    requestAnimationFrame(() => {
      const waiting = card.querySelector('[data-key^="auth-field:"]');
      if (waiting || !card.contains(document.activeElement)) (waiting ?? card).focus({ preventScroll: true });
    });
  }
  function hide() {
    if (!isOpen) return;
    isOpen = false;
    asking = null;
    openedFor = null;
    if (windowNode) windowNode.inert = false;
    sheet.dataset.state = "closing";
    // The first run's shape stays until the sheet has faded, so it never turns into Settings on the way out.
    closing = setTimeout(() => { sheet.hidden = true; delete sheet.dataset.state; card.classList.remove("asking"); }, 120);
    visuals?.leave();
    document.querySelector("[data-input]")?.focus();
    onHide?.();
  }
  function go(name) {
    if (asking || name === section || !sections.includes(name)) return;
    section = name;
    data.error = null;
    scroller.scrollTop = 0;
    refresh();
    render({ entering: true });
  }
  function refresh() {
    // The status and the memories come back for every section.
    send({ type: "settings" });
    if (section === "model") { send({ type: "models" }); send({ type: "model-list" }); send({ type: "model-roles" }); }
    if (section === "playback") {
      // Spotify's devices are asked for only while Spotify is the service in use.
      if (state.spotify === "ready" && (state.playbackService ?? "spotify") === "spotify") {
        data.devicesLoading = true;
        send({ type: "devices" });
      }
      // Whether Apple Music can play whole songs here can change outside the window, so Playback asks again.
      void appleMusic?.check().then(() => render());
    }
    if (section === "about" && !data.version) void window.moondogApp?.version?.().then((version) => { data.version = version; render(); });
    if (section === "about") void window.moondogApp?.updateChannel?.().then((channel) => { data.updates = channel; render(); }, () => {});
    if (section === "phone") void window.moondogApp.phone().then(takePhone);
    if (section === "appearance") {
      void window.moondogApp?.appearance?.().then((value) => { data.appearance = value; render(); });
      void motion.available().then((value) => { data.hearsMusic = value === true; render(); });
    }
  }

  document.addEventListener("keydown", (event) => {
    if (!isOpen) return;
    // A sign-in waiting for an answer keeps the sheet, so a stray Escape cannot lose it. In the first
    // run, Escape skips the rest of it.
    if (event.key === "Escape") {
      if (!data.auth?.prompt) { event.preventDefault(); if (asking) asking.skip(); else hide(); }
      return;
    }
    const target = event.target;
    const step = { ArrowDown: 1, ArrowUp: -1, ArrowRight: 1, ArrowLeft: -1 }[event.key];
    // ⌥↑ and ⌥↓ move a model in the menu's order; the focus goes with it.
    const order = event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")
      && target.classList?.contains("choice-main") && target.closest(".menu-order") ? target.closest(".choice").dataset.order : undefined;
    if (order !== undefined) {
      event.preventDefault();
      const from = Number(order);
      reorder(menuModels(), from, from + step);
      return;
    }
    if (!step || event.metaKey || event.altKey || event.ctrlKey) return;
    const vertical = event.key === "ArrowDown" || event.key === "ArrowUp";
    // The arrows move between the rows that can be chosen. A row with only words and a button of its
    // own, such as a provider under More providers, is passed over; Tab reaches its button.
    const chosen = () => [...scroller.querySelectorAll("button.choice-main:not(:disabled)")];
    // The first run has one place, so the arrows go from the sheet straight to its rows.
    if (vertical && target === card && asking) {
      const rows = chosen();
      const next = step > 0 ? rows[0] : rows.at(-1);
      if (next) { event.preventDefault(); next.focus(); }
    } else if (vertical && (target === card || target.closest?.(".sheet-nav"))) {
      event.preventDefault();
      const next = sections[Math.max(0, Math.min(sections.length - 1, sections.indexOf(section) + step))];
      go(next);
      tabs.get(next).tab.focus();
    } else if (vertical && target.classList?.contains("choice-main")) {
      const rows = chosen();
      const next = rows[rows.indexOf(target) + step];
      if (next) { event.preventDefault(); next.focus(); }
    } else if (!vertical && target.parentElement?.getAttribute("role") === "radiogroup") {
      // Choices side by side, the segments and the app icons, move left and right.
      const options = [...target.parentElement.children];
      const next = options[options.indexOf(target) + step];
      if (!next) return;
      event.preventDefault();
      // The click redraws the section, so the focus goes to the redrawn choice.
      const key = next.dataset.key;
      next.click();
      card.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
    }
  });

  // Small parts.
  const group = (title, ...children) => {
    const node = make("section", "group");
    if (title) node.append(make("h3", "group-title", title));
    node.append(...children.filter(Boolean));
    return node;
  };
  const note = (text) => make("p", "note", text);
  // The first run's question takes the place of the group's title; a mark for each of its steps
  // follows, the one on screen darker.
  const question = (key) => make("h2", "ask-title", say(key));
  const steps = () => {
    if (asking.of < 2) return null;
    const marks = make("div", "steps");
    marks.setAttribute("aria-hidden", "true");
    for (let at = 0; at < asking.of; at += 1) marks.append(make("i", at === asking.at ? "on" : ""));
    return marks;
  };
  // The folder chosen a step ago: the notice about it is in the composer, which the first run hides.
  const folderTaken = () => {
    if (!data.folderTaken) return null;
    const line = note(data.folderTaken);
    line.classList.add("ask-taken");
    line.setAttribute("role", "status");
    return line;
  };
  // Something still on its way shows the working mark, never the word "Loading".
  const waiting = () => {
    const line = make("p", "note waiting");
    line.setAttribute("aria-label", say("loading"));
    line.append(scratchMark());
    return line;
  };
  // An error inside the sheet is announced, since the notice behind it is covered while the sheet is open.
  const alertLine = (text) => {
    const node = make("p", "alert");
    node.setAttribute("role", "alert");
    node.append(icon("info"), make("span", "", text));
    return node;
  };
  const failure = (key, params) => alertLine(say(key, params));
  const sectionError = () => (data.error && (!data.error.section || data.error.section === section) ? failure(data.error.key) : null);
  // A redraw rebuilds the open section. These fields keep what the listener is typing.
  function keptField(key, placeholder, secret = false) {
    const field = make("input", "text-field");
    field.type = secret ? "password" : "text";
    field.dataset.key = `field:${key}`;
    field.spellcheck = false;
    field.autocomplete = "off";
    field.placeholder = placeholder;
    field.setAttribute("aria-label", placeholder);
    field.value = data.drafts[key] ?? "";
    field.addEventListener("input", () => { data.drafts[key] = field.value; });
    return field;
  }
  // A field and its button on one row. The button waits until there is something to send.
  function inlineForm({ key, placeholder, action, primary = false, secret = false, onSubmit, after = [] }) {
    const form = make("form", "inline");
    const field = keptField(key, placeholder, secret);
    const submit = button(action, primary ? "button primary small" : "button small", null, `submit:${key}`);
    const sync = () => { submit.disabled = !field.value.trim(); };
    field.addEventListener("input", sync);
    sync();
    form.append(field, submit, ...after);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = field.value.trim();
      if (value) onSubmit(value, field, sync);
    });
    return form;
  }
  function choice({ label, detail, chosen, expanded, action, onChoose, trailing, disabled, key, lead, role = "radio", check = true }) {
    const item = make("div", `choice${disabled ? " off" : ""}`);
    const main = make("button", "choice-main");
    main.type = "button";
    main.dataset.key = key ?? `choice:${label}`;
    main.disabled = Boolean(disabled);
    // A row that opens a list says so; a row that picks one of several says whether it is the one.
    if (expanded !== undefined) main.setAttribute("aria-expanded", String(expanded));
    else if (!action) { main.setAttribute("role", role); main.setAttribute("aria-checked", String(Boolean(chosen))); }
    if (onChoose && !disabled) main.addEventListener("click", onChoose);
    if (lead) main.append(lead);
    const words = make("span", "choice-words");
    words.append(make("span", "choice-label", label));
    if (detail) words.append(make("span", "choice-detail", detail));
    main.append(words);
    // A row that does something rather than choosing something points the way it goes.
    if (action && !chosen) main.append(icon("chevron", "icon go"));
    item.append(main);
    if (trailing) item.append(trailing);
    // The check keeps one column down the right edge, after any button the row carries.
    if (chosen && check) (trailing ? item : main).append(icon("check", "icon check"));
    return item;
  }
  const choices = (rows, className = "choices") => {
    const list = make("div", className);
    list.append(...rows);
    return list;
  };
  // A value to paste elsewhere, with a button that copies it and says so for a moment.
  function copyChip(text, key, className = "chip", label = "") {
    const chip = make("div", className);
    if (label) { chip.setAttribute("role", "group"); chip.setAttribute("aria-label", label); }
    const value = make("code", "", text);
    const copy = make("button", "tool");
    copy.type = "button";
    copy.dataset.key = `copy:${key}`;
    const done = data.copied === key;
    copy.append(icon(done ? "check" : "copy"));
    name(copy, say(done ? "copied" : "copy"));
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
      } catch (error) {
        // Without the clipboard, the value is selected so ⌘C copies it.
        warn("copy", error?.message);
        getSelection()?.selectAllChildren(value);
        return;
      }
      data.copied = key;
      setIcon(copy, "check");
      name(copy, say("copied"));
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        data.copied = null;
        const shown = card.querySelector(`[data-key="copy:${CSS.escape(key)}"]`);
        if (shown) { setIcon(shown, "copy"); name(shown, say("copy")); }
      }, 1400);
    });
    chip.append(value, copy);
    return chip;
  }

  // Language: the list, the current one checked.
  function general() {
    const locales = state.locales ?? [];
    if (!locales.length) return [waiting()];
    const current = expected("locale", state.locale);
    // Each language under its own name, with its name in the window's language beneath when they differ.
    let names = null;
    try { names = new Intl.DisplayNames([languageTag(state.locale)], { type: "language", languageDisplay: "standard" }); } catch { /* The English names stand in. */ }
    const local = (entry) => { const said = names?.of(languageTag(entry.code)) ?? entry.name; return said === entry.nativeName ? null : said; };
    return [sectionError(), choices(locales.map((entry) => choice({ label: entry.nativeName, detail: local(entry),
      chosen: entry.code === current, key: `locale:${entry.code}`,
      onChoose: () => { expect("locale", entry.code); send({ type: "language", locale: entry.code }); render(); } })))].filter(Boolean);
  }

  // Appearance: the window's light, dark or the system's, and the icon the Dock shows. The app keeps
  // them, not the core, since they belong to this Mac's window rather than to the terminal.
  function appearance() {
    if (!data.appearance) return [waiting()];
    const choose = (next) => {
      data.appearance = { ...data.appearance, ...next };
      render();
      wearTheme(data.appearance);
      window.moondogApp.setAppearance(next).then((saved) => { data.appearance = saved; wearTheme(saved); if (next.motion !== undefined) onMotion?.(saved.motion); render(); },
        () => { data.error = { section: "appearance", key: "noticeFailed" }; render(); });
    };
    // A theme shows itself: its ground with two lines of its ink. System is half day and half night, and the
    // listener's own theme shows the two colours they chose. The name is in the tooltip.
    const themes = make("div", "theme-choices");
    themes.setAttribute("role", "radiogroup");
    themes.setAttribute("aria-label", say("theme"));
    const labels = { system: "themeSystem", light: "themeLight", dark: "themeDark", custom: "themeCustom" };
    const own = data.appearance.custom ?? CUSTOM_START;
    for (const { id, ground, ink } of THEMES) {
      const chosen = data.appearance.theme === id;
      const option = button("", "theme-choice", () => { if (!chosen) choose(id === "custom" ? { theme: id, custom: own } : { theme: id }); }, `theme:${id}`);
      option.setAttribute("role", "radio");
      option.setAttribute("aria-checked", String(chosen));
      option.tabIndex = chosen ? 0 : -1;
      name(option, say(labels[id] ?? `theme${id[0].toUpperCase()}${id.slice(1)}`));
      const shown = id === "custom" ? own : { ground, ink };
      if (id === "system") option.classList.add("both");
      else { option.style.setProperty("--theme-ground", shown.ground); option.style.setProperty("--theme-ink", shown.ink); }
      option.append(make("span", "theme-lines"));
      themes.append(option);
    }
    // The listener's own theme is two colours; everything else in the window is mixed from them.
    const wells = make("div", "theme-wells");
    if (data.appearance.theme === "custom") {
      for (const [part, label] of [["ground", "themeGround"], ["ink", "themeInk"]]) {
        const well = make("label", "theme-well");
        const input = document.createElement("input");
        input.type = "color"; input.value = own[part]; input.dataset.key = `theme-${part}`;
        // The window follows while the colour is being picked, and the choice is kept when the picker closes.
        input.addEventListener("input", () => { data.appearance = { ...data.appearance, custom: { ...own, ...data.appearance.custom, [part]: input.value } }; wearTheme(data.appearance); });
        input.addEventListener("change", () => choose({ theme: "custom", custom: { ...own, ...data.appearance.custom, [part]: input.value } }));
        well.append(input, make("span", "", say(label)));
        wells.append(well);
      }
    }
    // How strongly the playing cover lights the window, from not at all to more than Moondog shows by default.
    const covers = make("div", "segments");
    covers.setAttribute("role", "radiogroup");
    covers.setAttribute("aria-label", say("coverLight"));
    for (const level of Object.keys(COVER_LIGHT)) {
      const chosen = (data.appearance.cover ?? "normal") === level;
      const segment = button(say(`coverLight.${level}`), "segment", () => { if (!chosen) choose({ cover: level }); }, `cover:${level}`);
      segment.setAttribute("role", "radio");
      segment.setAttribute("aria-checked", String(chosen));
      segment.tabIndex = chosen ? 0 : -1;
      covers.append(segment);
    }
    // Each icon shows itself, drawn from the logo, and says its name in the tooltip. A hairline inside
    // the tile keeps the dark one's shape on a dark sheet; a ring of the same shape marks the chosen one.
    const icons = make("div", "icon-choices");
    icons.setAttribute("role", "radiogroup");
    icons.setAttribute("aria-label", say("appIcon"));
    for (const [kind, label] of [["light", "themeLight"], ["dark", "themeDark"]]) {
      const chosen = data.appearance.icon === kind;
      const id = `settings-icon-${kind}`;
      const option = button("", "icon-choice", () => { if (!chosen) choose({ icon: kind }); }, `icon:${kind}`);
      option.setAttribute("role", "radio");
      option.setAttribute("aria-checked", String(chosen));
      option.tabIndex = chosen ? 0 : -1;
      name(option, say(label));
      option.innerHTML = appIconSvg({ dark: kind === "dark", id })
        + `<svg class="icon-marks" viewBox="0 0 1024 1024"><clipPath id="${id}-inside"><path d="${iconShape()}"/></clipPath>`
        + `<path class="icon-edge" d="${iconShape()}" clip-path="url(#${id}-inside)"/><path class="icon-ring" d="${iconShape(RING)}"/></svg>`;
      icons.append(option);
    }
    return [sectionError(), group(say("theme"), themes, data.appearance.theme === "custom" ? wells : null), group(say("coverLight"), covers), motionGroup(choose),
      isMac ? group(say("appIcon"), icons) : null].filter(Boolean);
  }

  // iPhone: whether this Mac takes the iPhone app, and the code that pairs it. Like the window's look, the app keeps
  // it, not the core. A phone that connects puts the code away, and the button brings it back for another.
  function takePhone(next) {
    if (next.connected && !data.phone?.connected) data.phoneCode = false;
    data.phone = next;
    render();
  }
  window.moondogApp?.onPhone?.(takePhone);
  function phonePage() {
    const phone = data.phone;
    if (!phone) return [waiting()];
    const segments = make("div", "segments");
    segments.setAttribute("role", "radiogroup");
    segments.setAttribute("aria-label", say("phoneConnect"));
    for (const on of [false, true]) {
      const chosen = phone.on === on;
      const segment = button(say(on ? "motion.on" : "motion.off"), "segment", () => {
        if (chosen) return;
        data.phoneCode = false;
        void window.moondogApp.setPhone(on).then(takePhone);
      }, `phone:${on ? "on" : "off"}`);
      segment.setAttribute("role", "radio");
      segment.setAttribute("aria-checked", String(chosen));
      segment.tabIndex = chosen ? 0 : -1;
      segments.append(segment);
    }
    const about = make("p", "phone-about");
    about.append(link(say("phoneAbout"), PHONE_APP));
    const parts = [sectionError(), group(say("phoneConnect"), segments, note(say("phoneNote")), about)].filter(Boolean);
    if (phone.phase === "starting") parts.push(group(null, waiting()));
    if (phone.phase === "problem") {
      const row = phoneActions(button(say("tryAgain"), "button small", () => void window.moondogApp.retryPhone().then(takePhone), "phone-retry"));
      if (phone.problem === "tailscale") row.append(link(say("phoneGetTailscale"), TAILSCALE));
      parts.push(group(null, failure(PHONE_PROBLEMS[phone.problem] ?? "phoneFailed"), row));
    }
    if (phone.phase === "ready") {
      const status = note(say(phone.connected ? "phoneConnected" : "phoneWaiting"));
      status.setAttribute("role", "status");
      if (phone.paired && !data.phoneCode) {
        parts.push(group(null, status, phoneActions(button(say("phoneShowCode"), "button small", () => { data.phoneCode = true; render(); }, "phone-show"), renewCode())));
      } else {
        const pair = make("div", "phone-pair");
        const code = phone.code && pairingCode(phone.code);
        const words = make("div", "stack");
        const copied = data.copied === "phone-link";
        words.append(note(say(code ? "phoneScan" : "phoneLinkOnly")), note(say("phoneSecret")), phoneActions(button(say(copied ? "copied" : "phoneCopy"), "button small", async () => {
          try { await navigator.clipboard.writeText(phone.link); } catch (error) { warn("copy", error?.message); return; }
          data.copied = "phone-link";
          clearTimeout(copiedTimer);
          copiedTimer = setTimeout(() => { data.copied = null; render(); }, 1600);
          render();
        }, "phone-copy"), renewCode()), status);
        pair.append(...[code, words].filter(Boolean));
        parts.push(group(say("phonePair"), pair));
      }
    }
    return parts;
  }
  // For a code someone else has seen. A phone paired with it has to pair again, so it asks first.
  const renewCode = () => button(say("phoneRenew"), "button quiet small", async () => {
    const confirmed = await window.moondogApp.confirm({ message: say("phoneRenewQuestion"), detail: say("phoneRenewDetail"), confirm: say("phoneRenew"), cancel: say("cancel") });
    if (!confirmed) return;
    data.error = null;
    try { takePhone(await window.moondogApp.renewPhone()); } catch (error) {
      warn("iPhone", error?.message);
      data.error = { section: "phone", key: "noticeFailed" };
      render();
    }
  }, "phone-renew");
  const phoneActions = (...actions) => { const row = make("div", "phone-actions"); row.append(...actions); return row; };
  // Black on white in every theme, with the quiet margin scanners need.
  function pairingCode(rows) {
    const margin = 3, side = rows.length + margin * 2;
    const path = rows.flatMap((row, y) => [...row.matchAll(/1+/gu)].map(({ index, 0: run }) => `M${index + margin} ${y + margin}h${run.length}v1h-${run.length}z`)).join("");
    const box = make("div", "phone-code");
    box.setAttribute("role", "img");
    box.setAttribute("aria-label", say("phonePair"));
    box.innerHTML = `<svg viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges"><path d="${path}"/></svg>`;
    return box;
  }

  // Visuals: everything the full window can show. A picture is a button that puts it there; its tick keeps it in the
  // window's corner. Adjusting happens in the full window, over the picture itself.
  function visualsPage() {
    const grid = make("div", "visuals");
    for (const visual of visuals.list.all()) {
      const words = visuals.title(visual), chosen = visuals.view() === visual.id, ticked = visuals.list.ticked(visual.id);
      const tile = make("div", "visual");
      const pick = button("", "visual-pick", () => { visuals.choose(visual.id); render(); }, `visual:${visual.id}`);
      pick.setAttribute("aria-label", words);
      pick.setAttribute("aria-pressed", String(chosen));
      const picture = visuals.picture(visual);
      if (picture) { const image = make("img"); image.alt = ""; image.src = picture; pick.append(image); }
      else if (picture === "") pick.append(icon(visual.kind));
      const row = make("div", "visual-row");
      const adjust = button("", "tool", () => { hide(); visuals.adjust(visual.id); }, `visual-adjust:${visual.id}`);
      adjust.append(icon("adjust"));
      name(adjust, say("visualAdjust"));
      adjust.setAttribute("aria-label", `${say("visualAdjust")}: ${words}`);
      const tick = button("", "visual-tick", () => {
        const refused = visuals.list.tick(visual.id);
        data.error = refused ? { section: "visuals", key: refused === "full" ? "visualsFull" : "visualsLast" } : null;
        render();
      }, `visual-tick:${visual.id}`);
      tick.setAttribute("role", "checkbox");
      tick.setAttribute("aria-checked", String(ticked));
      tick.setAttribute("aria-label", say("visualInCorner", { name: words }));
      if (ticked) tick.append(icon("check"));
      row.append(make("span", "visual-name", words), adjust, tick);
      tile.append(pick, row);
      grid.append(tile);
    }
    return [sectionError(), group(say("section.visuals"), note(say("visualsNote")), grid)].filter(Boolean);
  }

  // Moving with the music: off until the listener turns it on, since it asks macOS to let Moondog hear
  // the music playing. Offered only where the Mac can, and while something in the window moves with it.
  function motionGroup(choose) {
    if (!data.hearsMusic || !motion.drawn) return null;
    const segments = make("div", "segments");
    segments.setAttribute("role", "radiogroup");
    segments.setAttribute("aria-label", say("motion"));
    for (const on of [false, true]) {
      const chosen = (data.appearance.motion === true) === on;
      const segment = button(say(on ? "motion.on" : "motion.off"), "segment", () => { if (!chosen) choose({ motion: on }); }, `motion:${on ? "on" : "off"}`);
      segment.setAttribute("role", "radio");
      segment.setAttribute("aria-checked", String(chosen));
      segment.tabIndex = chosen ? 0 : -1;
      segments.append(segment);
    }
    return group(say("motion"), segments, note(say("motionNote")));
  }

  function signInPanel() {
    const auth = data.auth;
    const panel = make("div", "auth");
    const head = make("div", "auth-head");
    head.append(make("p", "auth-title", say("signingIn", { provider: auth.providerName ?? auth.provider })),
      button(say("cancel"), "button quiet small", () => { send({ type: "sign-in-cancel" }); data.auth = null; render(); }, "auth:cancel"));
    panel.append(head);
    // The provider's own words, when it sends any, say more than a generic line.
    const line = auth.info ?? (auth.status ? say(auth.status) : null);
    if (line) panel.append(make("p", "auth-line", line));
    if (auth.code) panel.append(copyChip(auth.code, "device-code", "chip code"));
    if (auth.url) panel.append(link(say("openSignInPage"), auth.url));
    const prompt = auth.prompt;
    if (prompt?.kind === "select") {
      panel.append(make("p", "auth-line", prompt.message), choices((prompt.options ?? []).map((option) => choice({ label: option.label, detail: option.description,
        action: true, key: `auth-option:${option.id}`,
        onChoose: () => { send({ type: "auth-answer", id: prompt.id, value: option.id }); auth.prompt = null; auth.status = "checking"; auth.info = null; render(); } }))));
    } else if (prompt) {
      const form = make("form", "inline");
      const field = make("input", "text-field");
      field.type = prompt.kind === "secret" ? "password" : "text";
      field.placeholder = prompt.placeholder ?? "";
      field.autocomplete = "off";
      field.spellcheck = false;
      field.setAttribute("aria-label", prompt.message ?? "");
      field.dataset.key = `auth-field:${prompt.id}`;
      // A redraw keeps what was typed; the answer itself goes to the core only.
      field.value = prompt.draft ?? "";
      field.addEventListener("input", () => { prompt.draft = field.value; });
      form.append(field, button(say("continue"), "button primary small", null, `auth-submit:${prompt.id}`));
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        send({ type: "auth-answer", id: prompt.id, value: field.value });
        field.value = "";
        prompt.draft = "";
        auth.prompt = null;
        auth.status = "checking";
        auth.info = null;
        render();
      });
      if (prompt.message) panel.append(make("p", "auth-line", prompt.message));
      panel.append(form);
      if (!prompt.focused) {
        prompt.focused = true;
        requestAnimationFrame(() => field.focus());
      }
    }
    return panel;
  }

  // Model: the models the menu offers, the default among them and how hard it thinks, then where
  // models come from: OpenAI by a ChatGPT subscription or an API key, Anthropic, Google and xAI by key,
  // the other providers that take a key under More providers until one has a key, and any other
  // service as an endpoint by its address. A sign-in, or an endpoint being edited,
  // takes the whole place while it runs.
  const sameModel = (left, right) => Boolean(left && right) && left.provider === right.provider && left.model === right.model;
  const modelKey = (entry) => `${entry.provider}:${entry.model}`;
  // Under a model's name: where it comes from, and whether that can answer. Moondog's own model
  // has its provider's name, which is not said twice.
  const modelDetail = (entry) => [entry.providerName === (entry.name ?? entry.model) ? null : entry.providerName, entry.ready === false ? say("notConnected") : null]
    .filter(Boolean).join(" · ") || null;
  // A default or a thinking level stands until the core sends the list again.
  const expectList = (kind, value) => data.listPending.set(kind, value);
  const listExpected = (kind, actual) => (data.listPending.has(kind) ? data.listPending.get(kind) : actual);
  const effortLabel = (level) => (level === "default" ? say("effortDefault") : say(`effort.${level}`));
  function model() {
    if (data.auth && data.auth.provider !== "spotify") return [group(null, signInPanel())];
    if (data.endpoint) return [group(say(data.endpoint.id ? "editEndpoint" : "addEndpoint"), endpointForm())];
    const saved = data.list?.default ?? null;
    const chosen = listExpected("default", saved && { provider: saved.provider, model: saved.model });
    // The first run asks for a model over the same providers; a model chosen there is the default.
    if (asking) return [question("firstRunModel"), folderTaken(), sectionError(), group(null, providerList(chosen)), steps()].filter(Boolean);
    const parts = [openedFor && state.model?.state !== "configured" ? note(say(openedFor)) : null, sectionError(), group(say("models"), menuList(chosen))];
    if (saved?.reasoning && sameModel(chosen, saved)) parts.push(group(say("effort"), efforts(saved)));
    parts.push(group(say("modelRoles"), rolesList()));
    parts.push(group(say("providers"), providerList(chosen)));
    return parts.filter(Boolean);
  }
  // Auxiliary models, after Hermes Agent's. The menu above is the chat model;
  // here vision and web search each open to auto and their choices, and audio holds its place.
  const roleChoice = (role) => (data.rolePending.has(role.id) ? data.rolePending.get(role.id) : role.choice);
  const sameRoleChoice = (left, right) => (left?.service !== undefined ? left.service === right?.service : sameModel(left, right));
  function rolesList() {
    if (!data.roles) return waiting();
    if (data.rolesError) return failure("noticeFailed");
    const rows = [];
    for (const role of data.roles.filter((entry) => entry.id !== "chat")) {
      if (role.state !== "enabled") {
        rows.push(choice({ label: say(`role.${role.id}`), detail: say("roleLater"), disabled: true, key: `role:${role.id}`, lead: icon("chevron", "icon disclose"), expanded: false }));
        continue;
      }
      const expanded = data.expandedRole === role.id;
      rows.push(choice({ label: say(`role.${role.id}`), detail: roleDetail(role), expanded, key: `role:${role.id}`, lead: icon("chevron", "icon disclose"),
        onChoose: () => { data.expandedRole = expanded ? null : role.id; render(); } }));
      if (expanded) rows.push(choices(roleOptions(role), "choices inner"));
    }
    return choices(rows);
  }
  // Auto names what it uses now, so the row says what will happen without opening it. The Auto
  // option under it names only the model or service, since its label already says Auto.
  function autoTarget(role) {
    if (role.kind === "service") return role.services?.find((service) => service.provider === role.search && service.ready)?.name ?? null;
    return role.auto?.name ?? null;
  }
  function autoDetail(role) {
    const name = autoTarget(role);
    return name ? say("roleAutoUses", { name }) : say(role.kind === "service" ? "roleWebNone" : "roleVisionNone");
  }
  function roleDetail(role) {
    const chosen = roleChoice(role);
    if (!chosen) return autoDetail(role);
    if (role.kind === "service") {
      const service = role.services?.find((entry) => entry.id === chosen.service);
      return service ? (service.ready ? service.name : `${service.name} · ${say("notSetUp")}`) : chosen.service;
    }
    const from = chosen.providerName ?? chosen.provider;
    return from === (chosen.name ?? chosen.model) ? from : `${chosen.name ?? chosen.model} · ${from}`;
  }
  function chooseRole(role, value) {
    data.rolePending.set(role.id, value);
    send({ type: "model-role", role: role.id, choice: value ?? null });
    render();
  }
  function roleOptions(role) {
    const chosen = roleChoice(role);
    const rows = [choice({ label: say("roleAuto"), detail: autoTarget(role) ?? autoDetail(role), chosen: !chosen, key: `role:${role.id}:auto`,
      onChoose: chosen ? () => chooseRole(role, null) : null })];
    if (role.kind === "service") {
      for (const service of role.services ?? []) {
        const value = { service: service.id };
        const isChosen = sameRoleChoice(value, chosen);
        rows.push(choice({ label: service.name, detail: !service.ready ? say("notSetUp") : service.read ? null : say("searchOnly"),
          chosen: isChosen, disabled: !service.ready && !isChosen, key: `role:${role.id}:${service.id}`,
          onChoose: isChosen ? null : () => chooseRole(role, value) }));
      }
      return rows;
    }
    // A model for a role comes from the menu above, among the ones that take its input.
    const fits = (data.list?.models ?? []).filter((entry) => entry.vision === true);
    for (const entry of fits) {
      const value = { provider: entry.provider, model: entry.model, name: entry.name, providerName: entry.providerName };
      const isChosen = sameRoleChoice(value, chosen);
      rows.push(choice({ label: entry.name ?? entry.model, detail: modelDetail(entry),
        chosen: isChosen, disabled: entry.ready === false && !isChosen, key: `role:${role.id}:${modelKey(entry)}`,
        onChoose: isChosen ? null : () => chooseRole(role, value) }));
    }
    if (!fits.length) rows.push(note(say("roleVisionAdd")));
    return rows;
  }
  // The menu's models as they will be once the core confirms what was just ticked.
  function menuModels() {
    const shown = (data.list?.models ?? []).filter((entry) => data.toggles.get(modelKey(entry))?.listed !== false);
    for (const { entry, listed } of data.toggles.values()) if (listed && !shown.some((kept) => sameModel(kept, entry))) shown.push(entry);
    if (!data.order) return shown;
    // The order the listener just dragged to, until the core sends the list back in it.
    const rank = (entry) => { const at = data.order.indexOf(modelKey(entry)); return at < 0 ? Infinity : at; };
    return shown.sort((left, right) => rank(left) - rank(right));
  }
  const isListed = (entry) => data.toggles.get(modelKey(entry))?.listed ?? (data.list?.models ?? []).some((kept) => sameModel(kept, entry));
  function toggle(entry, listed) {
    data.toggles.set(modelKey(entry), { entry, listed });
    send({ type: "list-model", provider: entry.provider, model: entry.model, listed });
    render();
  }
  // A row makes its model the default; the default says so, and the others can leave the menu.
  function menuList(chosen) {
    if (!data.list) return waiting();
    if (data.listError) return failure("noticeFailed");
    const models = menuModels();
    if (!models.length) return note(say("noModels"));
    return sortable(choices(models.map((entry) => {
      const isDefault = sameModel(entry, chosen);
      let trailing = make("span", "choice-tag", say("default"));
      if (!isDefault) {
        trailing = make("button", "tool choice-remove");
        trailing.type = "button";
        trailing.dataset.key = `unlist:${modelKey(entry)}`;
        trailing.append(icon("close"));
        name(trailing, say("removeFromMenu"));
        trailing.addEventListener("click", () => toggle(entry, false));
      }
      return choice({ label: entry.name ?? entry.model, detail: modelDetail(entry),
        chosen: isDefault, check: false, disabled: entry.ready === false && !isDefault, trailing, key: `menu:${modelKey(entry)}`,
        onChoose: isDefault ? null : () => chooseDefault(entry) });
    })), models);
  }
  // The menu offers its models in this order, so a row dragged up or down, or moved with ⌥↑ and ⌥↓,
  // takes its new place at once and the core keeps it.
  function reorder(models, from, to) {
    if (from === to || to < 0 || to >= models.length) return false;
    const next = [...models];
    next.splice(to, 0, ...next.splice(from, 1));
    data.order = next.map(modelKey);
    send({ type: "order-models", models: next.map(({ provider, model }) => ({ provider, model })) });
    render();
    return true;
  }
  // A row follows the pointer once it has moved a few pixels, and the rows it passes make room.
  // A press that does not move stays a click.
  function sortable(list, models) {
    if (models.length < 2) return list;
    list.classList.add("menu-order");
    const rows = [...list.children];
    rows.forEach((row, index) => {
      row.dataset.order = String(index);
      row.querySelector(".choice-main")?.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
      row.addEventListener("pointerdown", (down) => {
        if (down.button !== 0 || down.target.closest(".choice-remove")) return;
        const boxes = rows.map((each) => each.getBoundingClientRect());
        const box = boxes[index];
        const room = box.height + Math.max(0, (boxes[1]?.top ?? box.bottom) - boxes[0].bottom);
        let moving = false;
        let to = index;
        const move = (event) => {
          const travel = event.clientY - down.clientY;
          if (!moving) {
            if (Math.abs(travel) < 4) return;
            moving = true;
            data.dragging = true;
            list.classList.add("sorting");
            row.classList.add("lifted");
          }
          const offset = Math.max(boxes[0].top - box.top, Math.min(boxes.at(-1).bottom - box.bottom, travel));
          row.style.transform = `translateY(${offset}px)`;
          // A row gives up its place once the dragged row covers its middle. Half a row's travel is then a move,
          // and the last place takes a row as the first does: the dragged row stops at the list's edge, where its
          // own middle never passes the end row's.
          const top = box.top + offset;
          to = boxes.filter((other, at) => {
            const middle = other.top + other.height / 2;
            return at < index ? middle <= top : at > index && middle < top + box.height;
          }).length;
          rows.forEach((other, at) => {
            if (at === index) return;
            const shift = at > index && at <= to ? -room : at < index && at >= to ? room : 0;
            other.style.transform = shift ? `translateY(${shift}px)` : "";
          });
        };
        const end = (event) => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", end);
          window.removeEventListener("pointercancel", end);
          if (!moving) return;
          // The click that ends a drag does not also make the row the default.
          const swallow = (click) => { click.stopPropagation(); click.preventDefault(); };
          window.addEventListener("click", swallow, { capture: true, once: true });
          setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 300);
          data.dragging = false;
          for (const each of rows) each.style.transform = "";
          list.classList.remove("sorting");
          row.classList.remove("lifted");
          if (event.type === "pointercancel" || !reorder(models, index, to)) render();
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
      });
    });
    return list;
  }
  function chooseDefault(entry) {
    expectList("default", { provider: entry.provider, model: entry.model });
    send({ type: "default-model", provider: entry.provider, model: entry.model });
    render();
  }
  // The same scale for every model that thinks. A level the default model lacks shows the one it gets.
  function efforts(saved) {
    const asked = saved.effort ?? "default";
    const chosen = listExpected("effort", asked);
    const track = make("div", "segments");
    track.setAttribute("role", "radiogroup");
    track.setAttribute("aria-label", say("effort"));
    for (const level of ["default", ...EFFORTS]) {
      const gets = level === chosen && chosen === asked && saved.thinking && saved.thinking !== level ? saved.thinking : null;
      const segment = button(gets ? `${effortLabel(level)} → ${effortLabel(gets)}` : effortLabel(level), "segment", () => {
        if (chosen === level) return;
        expectList("effort", level);
        send({ type: "default-effort", effort: level });
        render();
      }, `effort:${level}`);
      segment.setAttribute("role", "radio");
      segment.setAttribute("aria-checked", String(chosen === level));
      // One stop for the group; the arrow keys move inside it.
      segment.tabIndex = chosen === level ? 0 : -1;
      track.append(segment);
    }
    return track;
  }
  // Where models come from. OpenAI is one row with its two ways in; every provider opens to its
  // models, each ticked when the menu offers it. The providers the core marks more, which take a key
  // and have none yet, wait folded under one row, so the list stays short; a key moves one up.
  function providerList(chosen) {
    if (!data.providers) return waiting();
    if (data.providersError) {
      // The store's own words say what is wrong with it, such as a folder that others can read.
      const stack = make("div", "stack");
      stack.append(failure("noProviders"), note(data.providersError),
        button(say("checkAgain"), "button small", () => { data.providers = null; data.providersError = null; send({ type: "models" }); render(); }, "providers:check"));
      return stack;
    }
    const usable = data.providers.filter((provider) => provider.signedIn === true || provider.signIn !== "environment_only");
    const more = usable.filter((provider) => provider.more === true);
    const rows = [];
    for (const provider of usable.filter((entry) => !more.includes(entry))) {
      const expanded = data.expanded === provider.id;
      // OpenAI opens to its two ways in, a ChatGPT subscription or an API key, over its models.
      if (provider.chatgpt) {
        rows.push(choice({ label: provider.name, detail: provider.signedIn ? say(provider.method === "oauth" ? "chatgpt" : "apiKey") : null, expanded,
          key: `provider:${provider.id}`, lead: icon("chevron", "icon disclose"), onChoose: () => { data.expanded = expanded ? null : provider.id; render(); } }));
        if (expanded) {
          const ways = ["oauth", "api_key"].map((method) => way({ label: say(method === "oauth" ? "chatgpt" : "apiKey"),
            detail: provider.method === method ? accessDetail(provider) : null, trailing: access(provider, method) }));
          rows.push(choices([...ways, ...(provider.signedIn ? [modelList(provider, chosen)] : [])], "choices inner"));
        }
        continue;
      }
      // Moondog's own model takes an invite code, asked for in its row until one is saved.
      if (provider.signIn === "invite" && !provider.signedIn) {
        rows.push(way({ label: provider.name, trailing: inviteForm(), indent: true }));
        if (data.invite.error) rows.push(failure(data.invite.error));
        continue;
      }
      rows.push(choice({ label: provider.name, detail: provider.endpoint ? host(provider.endpoint.baseUrl) : accessDetail(provider), expanded,
        trailing: access(provider), key: `provider:${provider.id}`, lead: icon("chevron", "icon disclose"),
        onChoose: () => { data.expanded = expanded ? null : provider.id; render(); } }));
      if (expanded) rows.push(modelList(provider, chosen));
    }
    if (more.length) {
      const expanded = data.expanded === MORE_PROVIDERS;
      rows.push(choice({ label: say("moreProviders"), expanded, key: MORE_PROVIDERS, lead: icon("chevron", "icon disclose"),
        onChoose: () => { data.expanded = expanded ? null : MORE_PROVIDERS; render(); } }));
      if (expanded) rows.push(choices(more.map((provider) => way({ label: provider.name, trailing: access(provider) })), "choices inner"));
    }
    rows.push(choice({ label: say("addEndpoint"), action: true, key: "endpoint:add", lead: icon("plus", "icon lead"), onChoose: () => editEndpoint(null) }));
    return choices(rows);
  }
  function inviteForm() {
    const form = inlineForm({ key: "inviteCode", placeholder: say("inviteCode"), action: say("useInvite"), onSubmit: (value) => {
      data.invite = { busy: true, error: null };
      send({ type: "invite-save", code: value });
      render();
    } });
    if (data.invite.busy) for (const control of form.querySelectorAll("input, button")) control.disabled = true;
    return form;
  }
  // A way in under its provider: words and what can be done about it, with nothing to choose.
  // indent leaves the room a row's chevron takes, so its words line up with the rows that open.
  function way({ label, detail, trailing, indent = false }) {
    const item = make("div", "choice static");
    const words = make("span", "choice-words");
    words.append(make("span", "choice-label", label));
    if (detail) words.append(make("span", "choice-detail", detail));
    const main = make("div", "choice-main");
    if (indent) {
      const room = icon("chevron", "icon disclose");
      room.style.visibility = "hidden";
      main.append(room);
    }
    main.append(words);
    item.append(main);
    if (trailing) item.append(trailing);
    return item;
  }
  const host = (address) => { try { return new URL(address).host; } catch { return address; } };
  // A key from the environment can't be removed here; it says where it comes from instead.
  const accessDetail = (provider) => (provider.signedIn && provider.source !== "saved" && provider.signIn !== "endpoint" ? say("signedIn") : null);
  // What each row can do about its way in: sign in or out of ChatGPT, add or remove a key, edit an endpoint.
  // OpenAI keeps one of its two at a time, so signing in one way replaces the other.
  function access(provider, method = provider.signIn) {
    if (provider.signIn === "endpoint") return button(say("editMessage"), "button quiet small", () => editEndpoint(provider), `endpoint:edit:${provider.id}`);
    if (provider.signIn === "invite") return button(say("removeInvite"), "button quiet small", () => send({ type: "invite-remove" }), "invite:remove");
    const oauth = method === "oauth";
    if (provider.signedIn && (!provider.chatgpt || provider.method === method)) {
      if (provider.source !== "saved") return null;
      const node = button(say(oauth ? "signOut" : "removeKey"), "button quiet small", () => {
        data.signingOut.add(provider.id);
        send({ type: "sign-out", provider: provider.id });
        render();
      }, `sign-out:${provider.id}:${method}`);
      node.disabled = data.signingOut.has(provider.id);
      return node;
    }
    const node = button(say(oauth ? "signIn" : "addKey"), "button small", () => {
      data.error = null;
      data.auth = { provider: provider.id, providerName: oauth ? "ChatGPT" : provider.name, status: null, info: null };
      send({ type: "sign-in", provider: provider.id, method });
      render();
    }, `sign-in:${provider.id}:${method}`);
    // One sign-in at a time; the core would refuse a second.
    node.disabled = Boolean(data.auth);
    return node;
  }
  // Each provider's models are asked for once; the renderer asks for the signed-in ones on its own.
  const requested = new Set();
  function wantModels(provider) {
    if (provider.signedIn !== true || data.models.has(provider.id) || requested.has(provider.id)) return;
    requested.add(provider.id);
    send({ type: "provider-models", provider: provider.id });
  }
  function modelList(provider, chosen) {
    wantModels(provider);
    const models = data.models.get(provider.id);
    const retry = () => { data.modelsFailed.delete(provider.id); requested.delete(provider.id); wantModels(provider); render(); };
    const inner = provider.signedIn !== true ? [note(say("addKeyFirst"))]
      : data.modelsFailed.has(provider.id) ? [failure("noticeFailed"), button(say("tryAgain"), "button quiet small", retry, `retry:${provider.id}`)]
        : !models ? [waiting()]
          : models.map((model) => {
            const entry = { provider: provider.id, model: model.id, name: model.name ?? model.id, providerName: provider.name, ready: true };
            const isDefault = sameModel(entry, chosen);
            const listed = isDefault || isListed(entry);
            // In the first run a model row picks the one Moondog answers with; otherwise it ticks the menu.
            if (asking) return choice({ label: entry.name, chosen: isDefault, key: `model:${modelKey(entry)}`, onChoose: isDefault ? null : () => chooseDefault(entry) });
            return choice({ label: entry.name, detail: isDefault ? say("default") : null, chosen: listed, role: "checkbox", key: `model:${modelKey(entry)}`,
              onChoose: isDefault ? null : () => toggle(entry, !listed) });
          });
    return choices(inner, "choices inner");
  }
  // An endpoint: a name, its address, the format it speaks, a key if it takes one, and its model IDs,
  // which the endpoint is asked for when left empty.
  function editEndpoint(provider) {
    data.error = null;
    data.endpoint = { id: provider?.id ?? null, format: provider?.endpoint?.format ?? "openai", keySaved: provider?.endpoint?.keySaved === true, busy: false, error: null };
    Object.assign(data.drafts, { endpointName: provider?.name ?? "", endpointUrl: provider?.endpoint?.baseUrl ?? "", endpointKey: "",
      endpointModels: provider?.endpoint?.models?.join(", ") ?? "" });
    data.focus = "field:endpointName";
    render();
  }
  function endpointForm() {
    const shown = data.endpoint;
    const form = make("form", "endpoint");
    const field = (key, label, placeholder, secret = false) => {
      const row = make("label", "entry");
      row.append(make("span", "entry-label", label), keptField(key, placeholder, secret));
      return row;
    };
    const formats = make("div", "segments");
    formats.setAttribute("role", "radiogroup");
    formats.setAttribute("aria-label", say("endpointFormat"));
    for (const [format, label] of [["openai", "OpenAI"], ["anthropic", "Anthropic"]]) {
      const segment = button(label, "segment", () => { shown.format = format; render(); }, `endpoint-format:${format}`);
      segment.setAttribute("role", "radio");
      segment.setAttribute("aria-checked", String(shown.format === format));
      segment.tabIndex = shown.format === format ? 0 : -1;
      formats.append(segment);
    }
    const formatRow = make("div", "entry");
    formatRow.append(make("span", "entry-label", say("endpointFormat")), formats);
    const save = button(say("save"), "button primary small", null, "endpoint:save");
    const sync = () => { save.disabled = shown.busy || !data.drafts.endpointName.trim() || !data.drafts.endpointUrl.trim(); };
    const actions = make("div", "actions");
    actions.append(save, button(say("cancel"), "button quiet small", () => { data.endpoint = null; render(); }, "endpoint:cancel"));
    if (shown.id) {
      const remove = button(say("removeEndpoint"), "button quiet small end", () => {
        send({ type: "endpoint-remove", id: shown.id });
        data.models.delete(shown.id);
        data.endpoint = null;
        data.expanded = null;
        render();
      }, "endpoint:remove");
      remove.disabled = shown.busy;
      actions.append(remove);
    }
    // As the import's mark does, this one keeps the offset it started with, so a redraw keeps it moving.
    if (shown.busy) actions.append(scratchMark(shown.offset));
    form.append(field("endpointName", say("endpointName"), "DeepSeek"), field("endpointUrl", say("endpointUrl"), "https://api.deepseek.com"), formatRow,
      field("endpointKey", say("endpointKey"), say(shown.keySaved ? "keyKept" : "keyOptional"), true),
      field("endpointModels", say("endpointModels"), say("modelsAsk")));
    if (shown.error) form.append(failure(shown.error));
    form.append(actions);
    form.addEventListener("input", sync);
    sync();
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (save.disabled) return;
      shown.busy = true;
      shown.offset = Math.round(performance.now() % SCRATCH_MS);
      shown.error = null;
      send({ type: "endpoint-save", endpoint: { ...(shown.id ? { id: shown.id } : {}), name: data.drafts.endpointName.trim(), baseUrl: data.drafts.endpointUrl.trim(),
        format: shown.format, key: data.drafts.endpointKey.trim(), models: data.drafts.endpointModels } });
      render();
    });
    return form;
  }

  // Playback: one row per music service, its state under its name and the one in use checked. A click
  // on a row unfolds what the service has: its setup, or its own controls, such as Spotify's devices.
  // One row is open at a time, and the service in use starts open. At a row's right, while the pointer
  // is on it, a service that can play has a switch that uses it, and one that can't yet has Set up.
  // Other sources of music get groups of their own beside this one.
  function playback() {
    if (asking) return firstRunServices();
    const service = expected("service", state.playbackService ?? "spotify");
    const spotifyReady = expected("spotify", state.spotify) === "ready";
    const neteaseReady = state.netease === "ready";
    // Whole Apple Music songs need the listener's permission once; until then, and without it, previews play.
    const whole = appleMusic?.status();
    const canAllowWhole = isMac && whole?.authorization === "notDetermined" && whole.reason !== "developerTokenRequestFailed";
    const rows = [
      { id: "spotify", label: "Spotify", detail: say(spotifyReady ? "connected" : "notConnected"), playable: spotifyReady },
      { id: "apple_music", label: "Apple Music", detail: say(whole?.canPlay ? "fullSongs" : "appleMusicNote"), playable: true, empty: !canAllowWhole },
      { id: "netease", label: say("netease"), detail: say(neteaseReady ? "signedIn" : NETEASE_STATES[state.netease] ?? "checking"), playable: neteaseReady },
    ];
    const actions = (...buttons) => {
      const line = make("div", "actions");
      line.append(...buttons.filter(Boolean));
      return line;
    };
    const inside = {
      spotify: () => (data.auth?.provider === "spotify" ? [signInPanel()]
        : !spotifyReady ? [data.auth ? note(say("signInBusy")) : connectSpotify()]
          : [service === "spotify" ? devices() : null, actions(button(say("disconnect"), "button quiet small", () => {
            expect("spotify", "unavailable");
            send({ type: "sign-out", provider: "spotify" });
            render();
          }, "spotify:disconnect"))]),
      apple_music: () => [actions(button(say("allowFullSongs"), "button small", () => {
        void appleMusic.check("authorize").then(() => render());
      }, "apple-music:allow"))],
      // NetEase's searches send NetEase a short summary of the request, which its row says before it is used.
      netease: () => (neteaseReady ? [note(say("neteaseNote"))] : [setUpNetease()]),
    };
    const open = data.servicePanel !== undefined ? data.servicePanel : data.auth?.provider === "spotify" ? "spotify" : service;
    const list = [];
    for (const row of rows) {
      const expanded = !row.empty && open === row.id;
      let trailing = null;
      if (row.playable && row.id !== service) {
        trailing = make("button", "tool reveal");
        trailing.type = "button";
        trailing.dataset.key = `use:${row.id}`;
        trailing.append(icon("switch"));
        name(trailing, say("useService", { service: row.label }));
        trailing.addEventListener("click", () => {
          expect("service", row.id);
          send({ type: "music-service", service: row.id });
          // Spotify's devices are read afresh once it is in use.
          if (row.id === "spotify") data.devices = null;
          render();
        });
      } else if (!row.playable) {
        trailing = button(say("setUp"), "button small reveal", () => { data.servicePanel = row.id; render(); }, `set-up:${row.id}`);
      }
      list.push(choice({ label: row.label, detail: row.detail, chosen: service === row.id, key: `service:${row.id}`, trailing,
        ...(row.empty ? {} : { expanded, onChoose: () => { data.servicePanel = expanded ? null : row.id; render(); } }) }));
      if (!expanded) continue;
      const panel = make("div", "panel");
      panel.append(...inside[row.id]().filter(Boolean));
      list.push(panel);
    }
    return [group(say("musicService"), sectionError(), choices(list)), ownMusic(), musicGeneration()].filter(Boolean);
  }
  // How the listener's own files play. A computer without a folder of them shows no group.
  function ownMusic() {
    if (!data.musicFolders?.folders.length) return null;
    const even = data.musicFolders.evenLoudness !== false;
    const change = () => {
      data.musicFolders.evenLoudness = !even;
      send({ type: "music-loudness", even: !even });
      render();
    };
    return group(say("localMusic"), choices([choice({ label: say("evenLoudness"), detail: say("evenLoudnessNote"), chosen: even, key: "loudness:even",
      trailing: button(say(even ? "turnOff" : "turnOn"), "button small reveal", change, "loudness:switch"), onChoose: change })]));
  }
  // Music generation sits beside the music services, not among them: what Moondog makes plays in its
  // own player whatever service is in use. One row, Stable Audio 3, on this Mac; at its right, while
  // the pointer is on it, Turn on or Turn off once an install is ready, and Set up unfolds the models
  // until then. Unfolded, it lists the two models Moondog downloads, each with what can be done about
  // it at its right, and below them a folder of the listener's own. A host without local generation
  // shows no group.
  function musicGeneration() {
    const status = state.generation;
    if (!status) return null;
    const setup = data.setup ?? status.setup ?? null;
    const enabled = expected("generation", status.enabled === true);
    const ready = status.install === "ready";
    const job = setup?.job && !setup.job.error ? setup.job : null;
    const own = ownFolder(status);
    const anyModel = GENERATION_MODELS.some((model) => setup?.models?.[model.id]?.state === "ready");
    const detail = job ? jobWords(job, setup)
      : enabled && ready ? say("generationOn") : ready ? say("generationOff")
        : setup?.supported !== false && status.install !== "unsupported" && !own ? say("generationNotDownloaded")
          : say(machineText(GENERATION_STATES[status.install] ?? "checking"));
    const expanded = data.generationPanel === true;
    let trailing;
    // Turning it on or off is not a choice between services, so it says so in words rather than the switch.
    if (ready) {
      trailing = button(say(enabled ? "turnOff" : "turnOn"), "button small reveal", () => {
        expect("generation", !enabled);
        send({ type: "generation", enabled: !enabled });
        render();
      }, "generation:switch");
    } else if (status.install !== "unsupported" && !expanded) {
      trailing = button(say("setUp"), "button small reveal", () => { data.generationPanel = true; render(); }, "set-up:generation");
    }
    const rows = [choice({ label: "Stable Audio 3", detail, chosen: enabled && ready, key: "generation:stable-audio", trailing, expanded,
      onChoose: () => { data.generationPanel = !expanded; render(); } })];
    if (job) rows[0].querySelector(".choice-detail").dataset.progress = "generation:words";
    if (expanded) {
      // What it is, said once, until a model is on this Mac.
      const list = !anyModel && !own ? [note(say(machineText("generationNote")))] : [];
      if (setup?.supported !== false && status.install !== "unsupported") {
        for (const model of GENERATION_MODELS) list.push(...modelRows(model, status, setup, job));
      }
      list.push(...ownFolderRows(status, own, ready));
      rows.push(choices(list, "choices inner"));
    }
    return group(say("musicGeneration"), choices(rows));
  }
  // A folder of the listener's own: one Moondog only reads, named by MOONDOG_SA3_DIR or saved here. The
  // default folder counts once something is there.
  const ownFolder = (status) => status.source === "environment" || status.source === "settings"
    || (status.source !== "managed" && status.install === "ready");
  // Sizes as macOS gives them, in gigabytes of 10^9 bytes.
  const size = (bytes) => new Intl.NumberFormat(languageTag(state.locale), { style: "unit", unit: "gigabyte", maximumFractionDigits: 1 }).format(bytes / 1e9);
  const percent = (fraction) => new Intl.NumberFormat(languageTag(state.locale), { style: "percent" }).format(Math.min(0.99, Math.floor(fraction * 100) / 100));
  // How much of a model's weights are on this Mac, the shared text encoder included; null before its
  // weights start. The steps before them (uv, the code, Python) are short and read as setting up.
  const fractionOf = (job, setup) => {
    const found = setup?.models?.[job.model];
    return job.step === "weights" && found?.total > 0 ? Math.min(1, (found.bytes ?? 0) / found.total) : null;
  };
  // A running job in words: downloading with how far, or the step it is on.
  function jobWords(job, setup) {
    if (job.step === "verifying") return say("generationVerifying");
    const fraction = fractionOf(job, setup);
    return fraction === null ? say("generationSettingUp") : `${say("generationDownloading")} · ${percent(fraction)}`;
  }
  // A model's row: its name, what it is for and its size, and how far a download is. The one in use is
  // checked. At its right, while the pointer is on it: Download, Cancel, the switch that uses it, and Remove.
  function modelRows(model, status, setup, job) {
    const found = setup?.models?.[model.id] ?? { state: "absent" };
    const total = found.total || model.bytes;
    const running = job?.model === model.id;
    const failed = setup?.job?.error && setup.job.model === model.id ? setup.job.error : data.generationError?.model === model.id ? data.generationError.code : null;
    const inUse = found.state === "ready" && status.source === "managed" && status.model === model.id;
    const removing = data.removing === model.id && found.state !== "absent" && !running;
    const agreeing = data.agreeing === model.id && !running && found.state !== "ready";
    const item = make("div", "choice model");
    const main = make("div", "choice-main");
    const words = make("span", "choice-words");
    words.append(make("span", "choice-label", model.name));
    const line = running ? jobWords(job, setup)
      : removing ? say(machineText("generationRemoveAsk"), { size: size(found.bytes || total) })
        : found.state === "partial" && found.bytes ? `${say("generationPaused")} · ${percent(found.bytes / total)}`
          : `${say(model.detail)} · ${size(total)}`;
    const shown = make("span", "choice-detail", line);
    if (running) shown.dataset.progress = `${model.id}:words`;
    words.append(shown);
    // A thin line under the words while it downloads.
    const fraction = running ? fractionOf(job, setup) : null;
    if (fraction !== null) {
      const meter = make("span", "meter");
      meter.setAttribute("role", "progressbar");
      meter.setAttribute("aria-label", model.name);
      const fill = make("i");
      fill.style.transform = `scaleX(${fraction.toFixed(3)})`;
      fill.dataset.progress = `${model.id}:bar`;
      meter.append(fill);
      words.append(meter);
    }
    main.append(words);
    item.append(main);
    const actions = make("span", "row-actions");
    const download = () => {
      data.generationError = null;
      if (!setup?.licenses?.accepted) { data.agreeing = model.id; data.focus = `generation:agree:${model.id}`; render(); return; }
      data.installing = model.id;
      send({ type: "generation-install", model: model.id, accepted: false });
      render();
    };
    if (removing) {
      actions.classList.add("asking");
      actions.append(button(say("cancel"), "button quiet small", () => { data.removing = null; render(); }, `generation:keep:${model.id}`),
        button(say("remove"), "button primary small", () => {
          data.removing = null;
          if (status.source === "managed" && status.model === model.id) expect("generation", false);
          send({ type: "generation-remove", model: model.id });
          render();
        }, `generation:remove-yes:${model.id}`));
    } else if (running) {
      actions.append(button(say("cancel"), "button quiet small reveal", () => { send({ type: "generation-cancel" }); }, `generation:cancel:${model.id}`));
    } else if (found.state === "ready") {
      if (!inUse) {
        const use = make("button", "tool reveal");
        use.type = "button";
        use.dataset.key = `generation:use:${model.id}`;
        use.append(icon("switch"));
        name(use, say("useService", { service: model.name }));
        use.addEventListener("click", () => { send({ type: "generation-model", model: model.id }); });
        actions.append(use);
      }
      actions.append(button(say("remove"), "button quiet small reveal", () => { data.removing = model.id; data.focus = `generation:keep:${model.id}`; render(); },
        `generation:remove:${model.id}`));
    } else if (!agreeing) {
      // Another job holds the one download at a time; this row waits for it.
      const node = button(say("download"), "button small reveal", download, `generation:download:${model.id}`);
      node.disabled = Boolean(job);
      if (found.state === "partial") actions.append(button(say("remove"), "button quiet small reveal", () => { data.removing = model.id; data.focus = `generation:keep:${model.id}`; render(); },
        `generation:remove:${model.id}`));
      actions.append(node);
    }
    if (actions.childElementCount) item.append(actions);
    if (inUse) item.append(icon("check", "icon check"));
    const rows = [item];
    // The first download asks for the two licenses once, in the row, with links to read them.
    if (agreeing) {
      const panel = make("div", "panel");
      const text = say("generationLicense");
      const words = make("p", "note");
      const parts = text.split(/(\{stability\}|\{gemma\})/u);
      for (const part of parts) {
        if (part === "{stability}" || part === "{gemma}") {
          const [label, href] = part === "{stability}" ? ["Stability AI Community License", STABILITY_LICENSE] : ["Gemma Terms of Use", GEMMA_TERMS];
          const anchor = make("a", "", label);
          anchor.href = href;
          anchor.target = "_blank";
          anchor.rel = "noreferrer";
          words.append(anchor);
        } else if (part) words.append(part);
      }
      const line = make("div", "actions");
      line.append(button(say("agreeAndDownload"), "button primary small", () => {
        data.agreeing = null;
        data.generationError = null;
        data.installing = model.id;
        send({ type: "generation-install", model: model.id, accepted: true });
        render();
      }, `generation:agree:${model.id}`), button(say("cancel"), "button quiet small", () => { data.agreeing = null; render(); }, `generation:disagree:${model.id}`));
      panel.append(words, line);
      rows.push(panel);
    }
    // A download that stopped says why in one sentence, with the way to go on.
    if (failed && !running) {
      const panel = make("div", "panel");
      panel.append(failure(machineText(SETUP_ERRORS[failed?.code ?? failed] ?? "generationFailed")),
        button(say("tryAgain"), "button small", download, `generation:retry:${model.id}`));
      rows.push(panel);
    }
    return rows;
  }
  // The listener's own folder, for an install made outside Moondog: its path once there is one, checked
  // while it is in use. A click unfolds the folder field and a check; Moondog never removes it.
  function ownFolderRows(status, own, ready) {
    const inUse = own && ready;
    const expanded = data.folderPanel === true;
    const rows = [choice({ label: say("generationOwnFolder"), detail: own && status.path ? status.path : say("generationOwnFolderNote"),
      chosen: inUse, expanded, key: "generation:folder", onChoose: () => { data.folderPanel = !expanded; render(); } })];
    if (!expanded) return rows;
    const checking = data.generationCheck === "checking";
    const again = button(say(checking ? "checking" : "checkAgain"), "button small", () => {
      data.generationCheck = "checking";
      send({ type: "generation-check" });
      render();
    }, "generation:check");
    again.disabled = checking;
    const why = data.generationCheck !== "done" || ready ? null
      : failure(machineText(status.install === "incomplete" ? (status.missing === "weights" ? "generationNoWeights" : "generationNotInstalled") : "generationNotThere"),
        { command: INSTALL_COMMAND });
    const stack = make("div", "stack");
    stack.append(inlineForm({ key: "generationPath", placeholder: own && status.path ? status.path : say("generationFolder"), action: say("save"),
      onSubmit: (value) => {
        data.generationCheck = "checking";
        data.drafts.generationPath = "";
        send({ type: "generation", path: value });
        render();
      } }), again, ...(why ? [why] : []));
    const panel = make("div", "panel");
    panel.append(stack);
    rows.push(panel);
    return rows;
  }
  // The first run asks before any service is saved, so none is checked, and choosing the one in use
  // saves it too. Each service leads with its own mark, the one the composer shows beside send once it
  // is chosen, and a click chooses it and moves on instead of unfolding it. Spotify can be chosen
  // before it is connected; NetEase is offered only once it is ready, since the core refuses it until
  // then. Spotify's account and NetEase's setup wait for Settings.
  function firstRunServices() {
    const whole = appleMusic?.status();
    const pick = (service) => () => { send({ type: "music-service", service }); asking.answer("playback"); };
    const services = choices([
      choice({ label: "Spotify", detail: say(expected("spotify", state.spotify) === "ready" ? "connected" : "notConnected"),
        key: "service:spotify", lead: icon("spotify", "icon fill mark"), onChoose: pick("spotify") }),
      choice({ label: "Apple Music", detail: say(whole?.canPlay ? "fullSongs" : "appleMusicNote"),
        key: "service:apple_music", lead: icon("apple-music", "icon fill mark"), onChoose: pick("apple_music") }),
      ...(state.netease === "ready" ? [choice({ label: say("netease"), detail: say("neteaseNote"),
        key: "service:netease", lead: icon("netease", "icon fill mark"), onChoose: pick("netease") })] : []),
      // A listener whose music is all in files needs no service: a folder answers the question too.
      ...(window.moondogApp?.chooseFolder ? [choice({ label: say("addMusicFolder"), detail: say("addMusicFolderNote"),
        key: "service:own", lead: icon("folder", "icon mark"), onChoose: () => {
          const { answer } = asking;
          void chooseMusicFolder({ send, title: say("addMusicFolder") }).then((chosen) => { if (chosen) answer("playback", { own: true }); });
        } })] : []),
    ]);
    return [question("firstRunService"), sectionError(), services, steps()].filter(Boolean);
  }
  // NetEase is set up in Terminal with its own tool, then checked again here. A check that still
  // doesn't find it ready says why, so the listener sees that it ran.
  function setUpNetease() {
    const signIn = state.netease === "signed_out";
    const checking = data.neteaseCheck === "checking";
    const again = button(say(checking ? "checking" : "checkAgain"), "button small", () => {
      data.neteaseCheck = "checking";
      send({ type: "netease-check" });
      render();
    }, "netease:check");
    again.disabled = checking;
    const why = data.neteaseCheck !== "done" ? null
      : state.netease === "unavailable" && state.neteaseMessage ? alertLine(state.neteaseMessage)
        : failure(signIn ? "neteaseSignedOut" : "neteaseNotFound");
    const stack = make("div", "stack");
    stack.append(note(say(signIn ? "neteaseSignIn" : "neteaseSetup")),
      ...(!isMac && !signIn ? [link(say("installMpv"), "https://mpv.io/installation/")] : []),
      copyChip(signIn ? "ncm-cli login" : NETEASE_SETUP, "netease", "chip", say("netease")),
      again, ...(why ? [why] : []));
    return stack;
  }
  function connectSpotify() {
    const start = (clientId) => {
      data.error = null;
      data.drafts.spotifyClientId = "";
      data.auth = { provider: "spotify", providerName: "Spotify", status: "openingBrowser", info: null };
      send({ type: "sign-in", provider: "spotify", ...(clientId ? { clientId } : {}) });
      render();
    };
    const stack = make("div", "stack");
    if (state.spotifyAccount?.clientId) {
      stack.append(button(say("connectSpotify"), "button primary", () => start(null), "spotify:connect"));
      return stack;
    }
    // Spotify wants each listener's own app. The note links to where it is made.
    const text = say("spotifyNeedsApp");
    const words = make("p", "note");
    const at = text.indexOf("developer.spotify.com");
    if (at < 0) words.textContent = text;
    else {
      const site = make("a", "", "developer.spotify.com");
      site.href = SPOTIFY_DASHBOARD;
      site.target = "_blank";
      site.rel = "noreferrer";
      words.append(text.slice(0, at), site, text.slice(at + "developer.spotify.com".length));
    }
    stack.append(words, copyChip(REDIRECT_URI, "redirect", "chip", say("redirectUri")),
      inlineForm({ key: "spotifyClientId", placeholder: say("spotifyClientId"), action: say("connectSpotify"), primary: true, onSubmit: (clientId) => start(clientId) }));
    return stack;
  }
  // Spotify's devices, in its row while it is the service in use. Unread ones are asked for once.
  function devices() {
    if (!data.devices && !data.devicesLoading) {
      data.devicesLoading = true;
      send({ type: "devices" });
    }
    const head = make("div", "group-head");
    const again = make("button", "tool");
    again.type = "button";
    again.dataset.key = "devices:refresh";
    again.append(icon("refresh"));
    name(again, say("refresh"));
    again.addEventListener("click", () => { data.devicesLoading = true; send({ type: "devices" }); render(); });
    head.append(make("h4", "group-title", say("devices")), again);
    const list = !data.devices ? waiting()
      : data.devicesLimitedUntil ? failure("spotifyLimited", { time: timeOfDay(data.devicesLimitedUntil, state.locale) })
        : data.devicesError ? failure("noticeDevicesFailed")
        : !data.devices.length ? note(say("noDevices"))
          : choices(data.devices.map((device) => choice({ label: device.name, chosen: device.active, disabled: device.restricted,
            key: `device:${device.ref}`, lead: icon(DEVICE_ICONS[String(device.type).toLowerCase()] ?? "speaker", "icon kind"),
            onChoose: () => {
              if (device.active) return;
              send({ type: "transfer", ref: device.ref });
              // Spotify reports the new device late, so the check moves now.
              data.devices = data.devices.map((entry) => ({ ...entry, active: entry.ref === device.ref }));
              render();
            } })));
    const part = make("div", "part");
    part.append(head, list);
    return part;
  }

  // Import: two ways in, then Last.fm by name. The core reads first and saves only what is added.
  function importLine(job) {
    if (job.stage === "saving") return say("importSaving");
    if (job.step === "comparing") return importHistoryStrings(state.locale).comparing;
    if (job.step === "files" && job.total > 0) {
      const number = new Intl.NumberFormat(state.locale).format;
      return `${importHistoryStrings(state.locale).filesRead} · ${number(job.count)}/${number(job.total)}`;
    }
    return job.count ? say("importReadingCount", { count: Number(job.count).toLocaleString(state.locale) }) : say("importReading");
  }
  let stoppedImport = null;
  function cancelImport(job) {
    if (data.importing?.request !== job.request) return;
    stoppedImport = job.request;
    send({ type: "import-cancel", request: job.request });
    data.importing = null;
    render();
  }
  // The listener's own Apple Music library: the Mac app's helper reads it, and the room keeps it as a collection of
  // its own. Permission is asked for once, here, when Moondog does not have it yet.
  async function readAppleLibrary() {
    const bridge = window.moondogApp?.appleMusic;
    if (!bridge || data.appleLibrary?.stage === "reading") return;
    data.appleLibrary = { stage: "reading" };
    render();
    let answer = await bridge({ type: "library" });
    if (answer?.error === "notAuthorized") {
      await appleMusic?.check?.("authorize");
      answer = await bridge({ type: "library" });
    }
    if (!Array.isArray(answer?.songs)) data.appleLibrary = { stage: "error", allow: answer?.error === "notAuthorized" };
    else send({ type: "import-apple-library", songs: answer.songs, complete: answer.complete === true });
    render();
  }
  function appleLibraryChoice() {
    const job = data.appleLibrary;
    const number = new Intl.NumberFormat(state.locale).format;
    const detail = job?.stage === "reading" ? say("appleLibraryReading")
      : job?.stage === "done" ? say("appleLibraryDone", { songs: number(job.result.songs), albums: number(job.result.albums) })
        : job?.stage === "error" ? say(job.allow ? "appleLibraryAllow" : "appleLibraryFailed") : say("appleLibraryNote");
    return choice({ label: say("appleLibrary"), detail, action: true, disabled: job?.stage === "reading", key: "import:apple-library", onChoose: readAppleLibrary });
  }
  // The listener's folders of music, each with what reading it found.
  function musicFolders() {
    if (!window.moondogApp?.chooseFolder || !data.musicFolders) return null;
    const number = new Intl.NumberFormat(state.locale).format;
    const { folders, scanning, waiting } = data.musicFolders;
    const nameOf = (folder) => folder.split(/[\\/]/u).filter(Boolean).at(-1) ?? folder;
    const waitingFor = (folder) => say(isMac ? "musicFolderAsking" : "musicFolderWaiting", { name: nameOf(folder) });
    const rows = folders.map((folder) => {
      const reading = scanning?.folder === folder.path;
      const songs = folder.songs === 1 ? say("oneEntry") : say("entries", { count: number(folder.songs) });
      const detail = waiting === folder.path ? waitingFor(waiting)
        : reading ? say("musicFolderReading", { read: number(scanning.read), total: number(scanning.total) })
        : folder.refused ? say(isMac ? "noticeMusicFolderRefused" : "noticeMusicFolderClosed")
        : !folder.available ? say("musicFolderAway")
          : folder.unreadable ? `${songs} · ${say("musicFolderUnreadable", { count: number(folder.unreadable) })}` : songs;
      const name = nameOf(folder.path);
      const item = make("div", "memory");
      const words = make("span", "choice-words");
      words.append(make("span", "choice-label", name), make("span", "choice-detail", detail));
      words.title = folder.path;
      item.append(words, button(say("musicFolderRemove"), "button quiet small", async () => {
        const confirmed = await window.moondogApp?.confirm?.({ message: say("musicFolderRemoveQuestion", { name }), detail: say("musicFolderRemoveDetail"),
          confirm: say("musicFolderRemove"), cancel: say("cancel") });
        if (confirmed) send({ type: "music-folder-remove", id: folder.id });
      }, `music-folder:${folder.id}`));
      return item;
    });
    if (waiting && !folders.some((folder) => folder.path === waiting)) rows.push(note(waitingFor(waiting)));
    rows.push(choice({ label: say("addMusicFolder"), detail: say("addMusicFolderNote"), action: true, key: "import:music-folder",
      onChoose: () => { data.error = null; chooseMusicFolder({ send, title: say("addMusicFolder") }); } }));
    // Said here, beside the folders, since the top of the section can be out of sight.
    if (data.error?.section === "music-folders") rows.push(failure(data.error.key));
    if (data.sound && folders.length) rows.push(...soundRows(data.sound));
    return group(say("localMusic"), choices(rows));
  }
  // Finding those songs by their sound: what it is and its size first, then its download, then how many songs it has
  // listened to. Remove deletes the model and what it learned.
  function soundRows(sound) {
    const number = new Intl.NumberFormat(state.locale).format;
    const { received, total } = sound.download;
    const megabytes = new Intl.NumberFormat(languageTag(state.locale), { style: "unit", unit: "megabyte", maximumFractionDigits: 0 }).format(total / 1e6);
    const downloading = sound.state === "downloading";
    const removing = data.soundRemoving === true && sound.state === "ready";
    const { heard, total: songs, failed, undecoded } = sound.songs;
    const heardWords = [say(sound.listening ? "soundListening" : "soundHeard", { heard: number(heard), total: number(songs) }),
      failed ? say(undecoded ? "soundNeedsFfmpeg" : "musicFolderUnreadable", { count: number(undecoded || failed) }) : ""].filter(Boolean).join(" · ");
    const line = downloading ? `${say("generationDownloading")} · ${percent(received / total)}`
      : removing ? say("soundRemoveAsk") : sound.state === "ready" ? heardWords : say("soundSearchNote", { size: megabytes });
    const item = make("div", "choice model");
    const main = make("div", "choice-main");
    const words = make("span", "choice-words");
    const shown = make("span", "choice-detail", line);
    if (!removing) shown.dataset.progress = "sound:words";
    words.append(make("span", "choice-label", say("soundSearch")), shown);
    if (downloading) {
      const meter = make("span", "meter");
      meter.setAttribute("role", "progressbar");
      meter.setAttribute("aria-label", say("soundSearch"));
      const fill = make("i");
      fill.style.transform = `scaleX(${Math.min(1, received / total).toFixed(3)})`;
      fill.dataset.progress = "sound:bar";
      meter.append(fill);
      words.append(meter);
    }
    main.append(words);
    const actions = make("span", "row-actions");
    const turnOn = () => { data.soundError = null; send({ type: "sound-on" }); render(); };
    if (removing) {
      actions.classList.add("asking");
      actions.append(button(say("cancel"), "button quiet small", () => { data.soundRemoving = false; render(); }, "sound:keep"),
        button(say("remove"), "button primary small", () => { data.soundRemoving = false; send({ type: "sound-off" }); render(); }, "sound:remove-yes"));
    } else if (downloading) actions.append(button(say("cancel"), "button quiet small reveal", () => send({ type: "sound-cancel" }), "sound:cancel"));
    else if (sound.state === "ready") actions.append(button(say("remove"), "button quiet small reveal", () => { data.soundRemoving = true; data.focus = "sound:keep"; render(); }, "sound:remove"));
    else actions.append(button(say("download"), "button small", turnOn, "sound:download"));
    item.append(main, actions);
    const error = data.soundError ?? sound.error?.code;
    if (!error || downloading) return [item];
    const panel = make("div", "panel");
    panel.append(failure(say(machineText({ setup_disk_full: "generationNoSpace", setup_offline: "generationOffline", setup_busy: "generationBusy" }[error] ?? "soundFailed"))));
    return [item, panel];
  }
  function library() {
    const job = data.importing;
    if (job && ["reading", "progress", "saving"].includes(job.stage)) {
      // The import's mark keeps the offset it started with, so a redraw draws the same mark and keeps the one already moving.
      data.phaseOffset ??= Math.round(performance.now() % SCRATCH_MS);
      const line = make("div", "working");
      const words = make("span", "", importLine(job));
      words.dataset.progressText = "";
      line.append(scratchMark(data.phaseOffset), words);
      if (job.stage !== "saving") line.append(button(say("stop"), "button quiet small", () => cancelImport(job), "import:stop"));
      return [line];
    }
    data.phaseOffset = null;
    if (job?.stage === "preview") return preview(job);
    const parts = [];
    // A missing Last.fm key is not a failure to report: the key field that replaces the username says what to do.
    if (job?.stage === "error" && job.code !== "lastfm_key_missing") parts.push(failure(IMPORT_ERRORS[job.code] ?? "importFailed"));
    const spotifyReady = state.spotify === "ready";
    parts.push(choices([
      choice({ label: say("importSpotifyQuick"), detail: say(spotifyReady ? "importSpotifyQuickNote" : "connectSpotifyFirst"), action: true,
        disabled: !spotifyReady, key: "import:spotify", onChoose: () => send({ type: "import-spotify" }) }),
      choice({ label: say("importFile"), detail: say("importFileNote"), action: true, key: "import:file", onChoose: async () => {
        const path = await window.moondogApp?.chooseFile?.({ title: say("importFile"), filterName: say("musicHistoryFiles") });
        if (path) send({ type: "import-file", path });
      } }),
      isMac && window.moondogApp?.appleMusic ? appleLibraryChoice() : null,
    ].filter(Boolean)));
    parts.push(data.lastfm.needsKey ? lastfmKey() : inlineForm({ key: "lastfm", placeholder: say("lastfmUsername"), action: say("continue"),
      onSubmit: (username) => { data.lastfm.username = username; send({ type: "import-lastfm", username }); } }));
    const folders = musicFolders();
    if (folders) parts.push(folders);
    return parts;
  }
  // Reading Last.fm needs an API key on this computer. Once it is saved, the same username is read again.
  function lastfmKey() {
    const stack = make("div", "stack");
    if (data.lastfm.keyError) stack.append(failure("noticeFailed"));
    const form = inlineForm({ key: "lastfmKey", placeholder: say("lastfmKey"), action: say("save"), after: [link("last.fm/api", LASTFM_KEY_PAGE)],
      onSubmit: (key) => { data.lastfm.savingKey = true; data.lastfm.keyError = false; send({ type: "lastfm-key", key }); render(); } });
    if (data.lastfm.savingKey) form.querySelector("button").disabled = true;
    stack.append(form);
    return stack;
  }
  function preview(job) {
    // The words come from the core, written as the terminal writes them.
    const { title, paragraphs = [], empty, showEmptyDetails } = job.preview ?? {};
    const parts = [make("h3", "preview-title", title ?? say("importHistory"))];
    if (empty && !showEmptyDetails) parts.push(make("p", "facts-empty", say("importEmpty")));
    else {
      const facts = make("ul", "facts");
      for (const paragraph of paragraphs) if (paragraph) facts.append(make("li", "", paragraph));
      parts.push(facts);
    }
    const actions = make("div", "actions");
    if (!empty) actions.append(button(say("addToProfile"), "button primary", () => send({ type: "import-commit", request: job.request }), "import:commit"));
    actions.append(button(say("cancel"), "button quiet", () => cancelImport(job), "import:back"));
    if (job.error) parts.push(failure(job.error));
    parts.push(actions);
    return parts;
  }

  // Memory: what Moondog keeps about the listener, and a way to add or forget a line.
  function memory() {
    const form = inlineForm({ key: "remember", placeholder: say("rememberPlaceholder"), action: say("remember"),
      onSubmit: (text, field, sync) => {
        send({ type: "remember", text });
        data.drafts.remember = "";
        field.value = "";
        sync();
        field.focus();
      } });
    const list = !data.memories ? waiting()
      : !data.memories.length ? note(say("noMemories"))
        : choices(data.memories.map((entry) => {
          const item = make("div", "memory");
          item.append(make("p", "", entry.text), button(say("forget"), "button quiet small", () => {
            // The line goes at once; the core's list follows. The focus moves to the next line's Forget.
            const at = data.memories.findIndex((other) => other.id === entry.id);
            const next = data.memories[at + 1] ?? data.memories[at - 1];
            data.memories = data.memories.filter((other) => other.id !== entry.id);
            send({ type: "forget", id: entry.id });
            render();
            card.querySelector(`[data-key="${CSS.escape(next ? `forget:${next.id}` : "field:remember")}"]`)?.focus();
          }, `forget:${entry.id}`));
          return item;
        }), "choices memories");
    return [group(null, form), group(null, list)];
  }

  function about() {
    const title = make("p", "about-name", "Moondog");
    if (data.version) title.append(make("span", "", ` ${data.version}`));
    const keys = make("dl", "keys");
    keys.style.gridTemplateRows = `repeat(${Math.ceil(SHORTCUTS.length / 2)}, auto)`;
    for (const [combo, label] of SHORTCUTS) {
      const pair = make("div", "key");
      const term = make("dt");
      term.append(make("kbd", "", combo));
      pair.append(term, make("dd", "", say(label)));
      keys.append(pair);
    }
    return [group(null, title, link(SITE.replace("https://", ""), SITE)), updatesGroup(), reportGroup(), group(say("shortcuts"), keys)].filter(Boolean);
  }

  // What a problem report needs, shown whole before anything is copied.
  function reportGroup() {
    if (!data.report) return group(say("reportProblem"), button(say("makeReport"), "button small", async () => {
      // Only the app knows of its graphics process; the room writes the rest.
      data.graphics = await Promise.resolve(window.moondogApp?.graphicsReport?.()).catch(() => null);
      send({ type: "problem-report" });
    }, "make-report"));
    const text = make("pre", "report", data.report);
    text.tabIndex = 0;
    text.setAttribute("aria-label", say("reportProblem"));
    const copy = button(say(data.copied === "report" ? "copied" : "copyReport"), "button small", async () => {
      try { await navigator.clipboard.writeText(data.report); } catch (error) {
        warn("copy", error?.message);
        getSelection()?.selectAllChildren(text);
        return;
      }
      data.copied = "report";
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => { data.copied = null; render(); }, 1600);
      render();
    }, "copy-report");
    return group(say("reportProblem"), note(say("reportNote")), text, copy);
  }

  // Updates: stable or beta, and a check that answers here. The window's update button and the
  // checks every six hours follow the same choice. Only a packaged app updates.
  function updatesGroup() {
    if (!data.updates?.enabled) return null;
    const pick = (beta) => {
      data.updates = { ...data.updates, beta };
      data.updateCheck = null;
      render();
      window.moondogApp.setUpdateChannel(beta).then((saved) => { data.updates = saved; render(); },
        () => { data.error = { section: "about", key: "noticeFailed" }; render(); });
    };
    const channels = make("div", "segments");
    channels.setAttribute("role", "radiogroup");
    channels.setAttribute("aria-label", say("updates"));
    for (const [beta, label] of [[false, "updateStable"], [true, "updateBeta"]]) {
      const chosen = data.updates.beta === beta;
      const segment = button(say(label), "segment", () => { if (!chosen) pick(beta); }, `update-channel:${beta ? "beta" : "stable"}`);
      segment.setAttribute("role", "radio");
      segment.setAttribute("aria-checked", String(chosen));
      segment.tabIndex = chosen ? 0 : -1;
      channels.append(segment);
    }
    const check = async () => {
      data.updateCheck = { phase: "checking" };
      render();
      let result = "failed";
      try { result = await window.moondogApp.checkUpdate(); } catch { /* Said as a failed check. */ }
      const offered = result === "available" ? await window.moondogApp.updateState?.().catch(() => null) : null;
      data.updateCheck = { phase: result, version: offered?.version ?? null };
      render();
    };
    const checking = data.updateCheck?.phase === "checking";
    const action = button(say(checking ? "checkingUpdates" : "checkUpdates"), "button small", checking ? () => {} : check, "update-check");
    action.disabled = checking;
    const result = data.updateCheck;
    const line = !result || checking ? null
      : result.phase === "current" ? note(say("updateCurrent", { version: data.version ?? "" }))
        : result.phase === "available" ? null : note(say("updateFailed"));
    const install = result?.phase === "available" && result.version
      ? button(say("updateAvailable", { version: result.version }), "button primary small", () => window.moondogApp.installUpdate(), "update-install") : null;
    const row = make("div", "update-check");
    row.append(...[action, install, line].filter(Boolean));
    return group(say("updates"), channels, note(say("updateBetaNote")), row);
  }

  function render({ entering = false } = {}) {
    if (!isOpen) return;
    // A row being dragged keeps its nodes; the drop draws whatever came meanwhile.
    if (data.dragging) return;
    // The first run has no places to go to; its close button skips the rest and says so.
    card.classList.toggle("asking", Boolean(asking));
    card.setAttribute("aria-label", say(asking ? (asking.step === "model" ? "firstRunModel" : "firstRunService") : "settings"));
    if (asking) name(close, say("skipSetup"), "esc");
    else { close.setAttribute("aria-label", say("close")); delete close.dataset.tip; delete close.dataset.keys; }
    for (const [id, { tab, label }] of tabs) {
      label.textContent = say(`section.${id}`);
      tab.classList.toggle("on", id === section);
      tab.setAttribute("aria-current", String(id === section));
    }
    const active = document.activeElement;
    const focused = card.contains(active) ? active.dataset.key : null;
    const wanted = data.focus;
    data.focus = null;
    const fresh = make("div", `sheet-section${entering ? " entering" : ""}`);
    fresh.dataset.section = section;
    const views = { general, appearance, visuals: visualsPage, model, playback, library, memory, phone: phonePage, about };
    fresh.append(...views[section]());
    // The core often repeats itself. An unchanged section keeps its nodes, so the row under the
    // pointer and the field being typed in are never replaced. Passing states, such as the refresh
    // turning, are set on both before they are compared, so they alone never cause a redraw.
    for (const root of [content, fresh]) root?.querySelector('[data-key="devices:refresh"]')?.classList.toggle("spinning", data.devicesLoading);
    // A download's progress moves several times a second. The shown section takes the new words and
    // length in place, so the row and the Cancel under the pointer stay.
    if (content?.isConnected) for (const node of fresh.querySelectorAll("[data-progress]")) {
      const old = content.querySelector(`[data-progress="${CSS.escape(node.dataset.progress)}"]`);
      if (!old) continue;
      old.textContent = node.textContent;
      if (node.hasAttribute("style")) old.setAttribute("style", node.getAttribute("style")); else old.removeAttribute("style");
    }
    if (!entering && content?.dataset.section === section && content.isConnected && content.innerHTML === fresh.innerHTML) return;
    if (content?.isConnected) content.replaceWith(fresh); else scroller.replaceChildren(fresh);
    content = fresh;
    // A field that takes the place of the one being typed in takes its focus too.
    const handoff = wanted && card.querySelector(`[data-key="${CSS.escape(wanted)}"]`);
    if (handoff && (!focused || !card.querySelector(`[data-key="${CSS.escape(focused)}"]`))) { handoff.focus({ preventScroll: true }); return; }
    if (!focused) return;
    // A key shared by several controls is not restored, so the focus never lands on another item's button.
    const matches = card.querySelectorAll(`[data-key="${CSS.escape(focused)}"]`);
    if (matches.length === 1 && !matches[0].disabled) matches[0].focus({ preventScroll: true });
    else if (!card.contains(document.activeElement)) tabs.get(section).tab.focus({ preventScroll: true });
  }

  // Reading progress changes many times a second; only its words change.
  function patchProgress() {
    const words = scroller.querySelector("[data-progress-text]");
    if (!words || section !== "library") return false;
    words.textContent = importLine(data.importing);
    return true;
  }

  // Messages from the core that this sheet draws.
  function receive(message) {
    if (message.type === "music-folder-waiting") data.folderTaken = say(isMac ? "musicFolderAsking" : "musicFolderWaiting", { name: message.name });
    if (message.type === "music-folder-added") { data.folderTaken = say("musicFolderAdded", { name: message.name }); data.folderName = message.name; }
    if (message.type === "models") {
      data.providers = message.providers ?? [];
      data.providersError = message.error || null;
      data.signingOut.clear();
      warn("providers", message.error);
    }
    if (message.type === "provider-models") { data.models.set(message.provider, message.models ?? []); data.modelsFailed.delete(message.provider); }
    if (message.type === "model-list") {
      data.list = { models: message.models ?? [], default: message.default ?? null };
      data.listError = Boolean(message.error);
      data.toggles.clear();
      data.order = null;
      data.listPending.clear();
      warn("model list", message.error);
    }
    if (message.type === "model-roles") {
      data.roles = message.roles ?? [];
      data.rolesError = Boolean(message.error);
      data.rolePending.clear();
      warn("model roles", message.error);
    }
    // A saved endpoint opens to its models; a refused one keeps the form with what to fix.
    if (message.type === "endpoint") {
      if (message.state === "saved") {
        data.endpoint = null;
        if (message.id) { data.models.delete(message.id); requested.delete(message.id); data.expanded = message.id; }
      } else if (data.endpoint) {
        data.endpoint.busy = false;
        data.endpoint.error = ENDPOINT_ERRORS[message.code] ?? "endpointFailed";
        warn("endpoint", message.message);
      }
    }
    // A saved code opens Moondog's own model; a refused one keeps the field with the reason.
    if (message.type === "invite") {
      if (message.state === "saved") {
        data.invite = { busy: false, error: null };
        data.drafts.inviteCode = "";
        data.models.delete("moondog");
        requested.delete("moondog");
        data.expanded = "moondog";
      } else {
        data.invite = { busy: false, error: INVITE_ERRORS[message.code] ?? "inviteFailed" };
        warn("invite", message.message);
      }
    }
    if (message.type === "devices") {
      data.devices = message.devices ?? [];
      data.devicesError = Boolean(message.error);
      data.devicesLimitedUntil = message.error === "limited" ? message.resumeAt : null;
      data.devicesLoading = false;
      warn("devices", message.error);
    }
    if (message.type === "problem-report") data.report = [message.text, data.graphics].filter(Boolean).join("\n");
    if (message.type === "memories") data.memories = message.memories ?? [];
    if (message.type === "music-folders") {
      data.musicFolders = { folders: message.folders, scanning: message.scanning, waiting: message.waiting, evenLoudness: message.evenLoudness };
      const read = data.folderTaken && folderRead(message, data.folderName, say, state.locale);
      if (read) data.folderTaken = read;
    }
    if (message.type === "sound-analysis") {
      data.sound = message.sound;
      if (data.sound.state !== "ready") data.soundRemoving = false;
      if (data.sound.state !== "off") data.soundError = null;
    }
    if (message.type === "netease-checked") data.neteaseCheck = "done";
    if (message.type === "apple-library") data.appleLibrary = message.stage === "done" ? { stage: "done", result: message.result } : { stage: "error" };
    if (message.type === "generation-checked") data.generationCheck = "done";
    // A refused download says why under its model; one that runs clears it.
    if (message.type === "generation-setup") {
      data.setup = message.setup ?? null;
      if (data.setup?.job) data.generationError = null;
    }

    if (message.type === "auth-prompt" && data.auth) {
      data.auth.prompt = { id: message.id, kind: message.kind, message: message.message, placeholder: message.placeholder, options: message.options };
    }
    if (message.type === "auth-prompt-closed" && data.auth?.prompt?.id === message.id) data.auth.prompt = null;
    if (message.type === "auth-event" && data.auth) {
      if (message.kind === "auth_url") {
        data.auth.url = message.url;
        if (!message.opened) window.open(message.url, "_blank");
        data.auth.status = "finishInBrowser";
        data.auth.info = null;
      }
      if (message.kind === "device_code") { data.auth.code = message.userCode; data.auth.url = message.url; data.auth.status = "enterCode"; data.auth.info = null; }
      if (message.kind === "info" || message.kind === "progress") data.auth.info = message.message || null;
    }
    // A refused second sign-in leaves the running one on screen; any other end clears its own panel.
    if (message.type === "sign-in" && message.code !== "sign_in_busy") {
      if (!data.auth || data.auth.provider === message.provider) data.auth = null;
      const where = message.provider === "spotify" ? "playback" : "model";
      data.error = message.state === "error" ? { section: where, key: SIGN_IN_ERRORS[message.code] ?? "signInFailed" } : null;
      if (message.state === "error") warn("sign-in", message.message);
      // Spotify reads as connected while the core rebuilds with it.
      if (message.provider === "spotify" && message.state === "done") { expect("spotify", "ready"); data.devices = null; }
      // A provider just signed in to opens to its models, so its first model is one click away.
      if (message.provider !== "spotify" && message.state === "done") { data.expanded = message.provider; data.models.delete(message.provider); requested.delete(message.provider); }
      send({ type: "models" });
    }
    if (message.type === "import") {
      const stage = message.stage;
      if (stage === "reading") stoppedImport = null;
      else if (message.request !== undefined && message.request === stoppedImport) return;
      const shown = data.importing;
      if (stage === "progress") {
        data.importing = { ...shown, ...message };
        if (isOpen && patchProgress()) return;
      } else if (stage === "cancelled") data.importing = null;
      else if (stage === "saving") data.importing = { stage, preview: shown?.preview, request: shown?.request };
      else if (stage === "error") {
        warn("import", message.message);
        if (LASTFM_ACCESS.has(message.code)) { data.lastfm.needsKey = true; data.lastfm.savingKey = false; data.focus = "field:lastfmKey"; }
        // A failed save keeps its preview, so the listener can add it again once the reply ends.
        data.importing = shown?.preview ? { stage: "preview", preview: shown.preview, request: shown.request, error: IMPORT_ERRORS[message.code] ?? "importFailed" } : { ...message };
      } else if (stage === "lastfm-key-saved") {
        data.lastfm = { ...data.lastfm, needsKey: false, savingKey: false, keyError: false };
        data.drafts.lastfmKey = "";
        if (data.lastfm.username) send({ type: "import-lastfm", username: data.lastfm.username });
      } else if (stage !== "refresh-failed") data.importing = { ...message };
      // The profile it built is posted in the conversation, so the sheet steps aside to show it.
      if (stage === "done") {
        data.importing = null;
        data.drafts.lastfm = "";
        data.lastfm.username = "";
        hide();
        return;
      }
      // A file dropped on the window, or an import started elsewhere, brings the sheet to Import.
      if ((stage === "preview" || stage === "reading") && (!isOpen || section !== "library")) {
        if (isOpen && !asking) go("library"); else show("library");
        return;
      }
    }
    if (message.type === "notice") {
      if (message.code === "lastfm-key") { data.lastfm.savingKey = false; data.lastfm.keyError = true; }
      else if (message.code === "sound-analysis") { data.soundError = message.error || "sound_failed"; warn("sound analysis", message.message); }
      else if (message.code === "generation-install") {
        // Licenses agreed to on another Mac's copy of the folder, or since forgotten, are asked for again.
        if (message.error === "setup_license_required") data.agreeing = data.installing;
        else data.generationError = { model: data.installing, code: message.error || "" };
        warn("generation", message.message);
      } else if (message.code === "provider-models") { for (const id of requested) if (!data.models.has(id)) data.modelsFailed.add(id); }
      else if (NOTICES[message.code]) {
        const [where, key, kind] = NOTICES[message.code];
        data.error = { section: where, key };
        // The choice that failed shows as it really is again.
        if (kind) pending.delete(kind);
        if (message.code === "sign-out") data.signingOut.clear();
        if (message.code === "generation" || message.code === "generation-check") data.generationCheck = null;
        if (message.code === "list-model") data.toggles.clear();
        if (message.code === "order-models") data.order = null;
        if (message.code === "default-model") data.listPending.delete("default");
        if (message.code === "default-effort") data.listPending.delete("effort");
      } else return;
    }
    render();
  }

  // An invite link opened the app. The code goes to the core, and the model section shows what came
  // of it; the first run already shows that section when it asks for a model.
  function useInvite(code) {
    data.invite = { busy: true, error: null };
    send({ type: "invite-save", code });
    if (asking) render();
    else show("model");
  }
  return { show, ask, hide, render, receive, useInvite, get open() { return isOpen; }, get asking() { return Boolean(asking); } };
}
