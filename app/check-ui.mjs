// Page-side interaction checks for the fictional-data harness, not shipped with the app.
// MOONDOG_HARNESS_STATES=long,player,first-run,first-run-model-only,first-run-netease,first-run-fresh,on-air-available,on-air-tip,on-air-starting,on-air-playing,on-air-waiting,queued,generation-setup-agreement,generation-setup-both,generation-setup-error MOONDOG_HARNESS_EVAL=check-ui.mjs npm run harness
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const $ = (name) => document.querySelector(`[data-${name}]`);
const over = (node) => node.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));

const harness = window.__harness;
if (harness.state === "player") {
  const requests = () => harness.sent.filter(message => message.type === "up-next-proposals");
  const picks = () => $("queue").querySelectorAll(".proposal");
  const waitUntil = async (test, message) => {
    for (let i = 0; i < 100 && !test(); i += 1) await wait(30);
    assert(test(), message);
  };
  const waitForPicks = () => waitUntil(() => picks().length === 2, "The player did not show the current picks");
  await waitForPicks();
  const track = $("track");
  await waitUntil(() => track.getBoundingClientRect().width > 0, "Missing progress line");
  const box = track.getBoundingClientRect();
  const sent = harness.sent.length;
  const before = track.style.getPropertyValue("--f");
  track.dispatchEvent(new PointerEvent("pointermove", { clientX: box.left + box.width / 2 }));
  assert(track.dataset.time === "2:48" && before === track.style.getPropertyValue("--f"), "Preview the midpoint of Blue in Green without moving the song");
  track.dispatchEvent(new PointerEvent("pointerleave"));
  await wait(50);
  assert(!track.dataset.time && !harness.sent.slice(sent).some((m) => m.action === "seek"), "Leaving clears the time without seeking");
  assert($("queue").querySelector("[data-at] .queue-action use").getAttribute("href") === "#i-play" &&
    picks()[0].querySelector(".queue-action use").getAttribute("href") === "#i-plus", "Queue rows distinguish playing from adding");
  const [first] = requests();
  const turn = { type: "turn", id: "reaction", session: first.session };
  harness.send({ ...turn, state: "start", text: "Less busy tonight" });
  harness.send({ type: "activity", id: turn.id, call: "moment", tool: "moondog_listening_moment", state: "done" });
  await wait(50);
  assert(requests().length === 1, "An unfinished reaction changed the picks");
  harness.send({ ...turn, state: "end", status: "completed", text: "A little more space." });
  await waitUntil(() => requests().length === 2, "Missing request after the reply");
  const second = requests().at(-1);
  assert(second.key !== first.key && second.offered.length === 2, "A reaction did not refresh the picks");
  harness.send({ type: "up-next-proposals", key: first.key, songs: [{ ref: "stale", title: "Stale", artists: [] }] });
  await wait(50);
  assert(!$("queue").querySelector('[data-ref="stale"]'), "The previous answer replaced the current picks");
  await waitForPicks();
  harness.send({ type: "session", current: "s2", transcript: [] });
  await waitUntil(() => requests().length === 3, "Missing request on a conversation switch");
  const third = requests().at(-1);
  assert(third.session === "s2" && !third.offered.length && !picks().length, "Picks crossed conversations");
  await waitForPicks();
  const queued = $("queue").querySelector("[data-at] .queue-action");
  queued.click();
  await waitUntil(() => harness.sent.some((m) => m.action === "jump"), "The play mark did not send a jump");
  const jumps = harness.sent.filter((m) => m.action === "jump");
  assert(jumps.length === 1 && jumps[0].ahead === 1, "The play mark jumps to its song in one click");
  return { requests: requests().length, jumps: jumps.length };
}
if (["preview", "whole", "netease"].includes(harness.state)) {
  const stop = $("stop-previews");
  await wait(500);
  assert(!stop.hidden, "The playing song offers Stop");
  if (harness.state === "preview") {
    $("toggle").click();
    await wait(100);
    assert(harness.sent.some(message => message.type === "preview-event" && message.event.type === "paused") && !stop.hidden,
      "The paused local song still offers Stop");
  }
  const start = harness.sent.length;
  stop.click();
  await wait(100);
  const messages = harness.sent.slice(start);
  const localStop = messages.some(message => message.type === "local-playback-stop");
  const serviceStop = messages.some(message => message.type === "control" && message.action === "stop");
  assert(localStop === (harness.state !== "netease") && serviceStop === (harness.state === "netease"), "Stop addresses the song's own player");
  assert(stop.hidden, "The stopped song leaves the player");
  return { stopped: harness.state };
}

// The first run: asked once in the sheet, the service and then the model, from the keyboard; ended by the
// core once both are answered, by the terminal from outside, or skipped with Escape.
if (harness.state?.startsWith("first-run")) {
  await wait(700);
  const card = document.querySelector(".sheet-card");
  const asking = () => !card.closest(".sheet").hidden && card.classList.contains("asking");
  const question = () => card.querySelector(".ask-title")?.textContent;
  const sent = (type) => harness.sent.filter((message) => message.type === type);
  const key = (target, name) => target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  const pickWords = () => $("service").lastChild.textContent;
  assert(asking(), "A first run should ask in the sheet");
  assert($("on-air").hidden, "With no model yet, On Air is not offered");
  assert(getComputedStyle(card.querySelector(".sheet-nav")).display === "none", "The first run shows no other places");
  assert($("window").inert, "The window behind the first run takes no focus");

  if (harness.state === "first-run-model-only") {
    assert(question() === "Which model should Moondog use?", "A service saved in the terminal leaves only the model to ask");
    assert(!card.querySelector(".steps"), "One step shows no marks");
    // The terminal finishes the first run; the window lets it go on the next status.
    harness.send({ type: "status", firstRun: { needed: false, service: "spotify", model: true } });
    await wait(250);
    assert(!asking() && card.closest(".sheet").hidden, "A first run ended in the terminal closes here");
    assert(!sent("first-run-done").length, "Ending it from outside sends nothing back");
    return { ended: "outside" };
  }

  // A fresh install's model step: Moondog's own model, the four providers every install lists, and the
  // rest folded under More providers. A key pasted for one of those moves it up and opens it to its
  // models, and a model chosen there ends the first run.
  if (harness.state === "first-run-fresh") {
    const rows = () => [...card.querySelectorAll(".choice-label")].map((node) => node.textContent).join();
    const more = () => card.querySelector('[data-key="providers:more"]');
    assert(rows() === "Moondog,OpenAI,Anthropic,Google,xAI,More providers,Add endpoint", "A fresh install lists the short list, with the rest folded");
    card.focus();
    key(card, "ArrowDown");
    assert(document.activeElement?.dataset.key === "provider:openai", "The first arrow passes the invite code's row to the first row that opens");
    more().focus();
    more().click();
    await wait(100);
    assert(more().getAttribute("aria-expanded") === "true" && document.activeElement === more(), "More providers unfolds and keeps the focus");
    assert(["deepseek", "moonshotai", "moonshotai-cn", "openrouter", "zai"].every((id) => card.querySelector(`[data-key="sign-in:${id}:api_key"]`)),
      "Every provider that takes a key offers Add key under More providers");
    key(more(), "ArrowDown");
    assert(document.activeElement?.dataset.key === "endpoint:add", "The arrows pass the rows that hold only a button");
    card.querySelector('[data-key="sign-in:deepseek:api_key"]').click();
    await wait(150);
    const field = card.querySelector('[data-key="auth-field:key"]');
    assert(field, "Add key under More providers asks for the key");
    field.value = "sk-test";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.form.requestSubmit();
    await wait(400);
    assert(rows() === "Moondog,OpenAI,Anthropic,Google,xAI,DeepSeek,DeepSeek V4.1 Flash,DeepSeek V4 Pro,More providers,Add endpoint",
      "A key moves the provider up among the others and opens it to its models");
    card.querySelector('[data-key="model:deepseek:deepseek-flash"]').click();
    await wait(400);
    assert(sent("default-model").at(-1)?.provider === "deepseek", "A model chosen there is the default");
    assert(!asking() && card.closest(".sheet").hidden, "With a model that answers, the first run is over");
    return { ended: "more providers" };
  }

  assert(question() === "Where do you listen?", "The first run asks for the music service first");
  assert(card.querySelectorAll(".steps i").length === 2 && card.querySelector(".steps i:first-child.on"), "Two steps, the first one marked");
  assert(![...card.querySelectorAll('[role="radio"]')].some((row) => row.getAttribute("aria-checked") === "true"), "No service is chosen before the listener answers");
  assert(pickWords() === "Choose a music service", "The composer's service reads as the question while the first run asks it");
  const close = card.querySelector(".sheet-close");
  assert(close.dataset.tip === "Skip setup" && close.dataset.keys === "esc", "The close button names the skip and its key");
  // A click beside the first run doesn't skip it.
  card.closest(".sheet").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  assert(asking(), "A click on the backdrop must not skip the first run");

  if (harness.state === "first-run-netease") {
    key(document, "Escape");
    await wait(250);
    assert(sent("first-run-done").at(-1)?.skipped === true, "Escape skips the rest of the first run");
    assert(card.closest(".sheet").hidden, "A skipped first run closes");
    assert(pickWords() === "", "Once skipped, the composer's service shows only its mark");
    assert(!$("window").inert, "The window takes focus again");
    return { ended: "skipped" };
  }

  // From the keyboard: the arrows reach the rows, and a row chooses its service.
  card.focus();
  key(card, "ArrowDown");
  assert(document.activeElement?.dataset.key === "service:spotify", "ArrowDown from the sheet reaches the first service");
  key(document.activeElement, "ArrowDown");
  assert(document.activeElement?.dataset.key === "service:apple_music", "ArrowDown moves to the next service");
  document.activeElement.click();
  await wait(350);
  assert(sent("music-service").at(-1)?.service === "apple_music", "Choosing a service saves it");
  assert(question() === "Which model should Moondog use?", "The model comes after the service");
  assert(card.querySelector(".steps i:last-child.on"), "The second mark is on");
  assert(pickWords() === "", "A saved service ends the composer's question");
  // A key pasted into the model's sign-in opens that provider to its models; choosing one makes it the
  // default, and the core, with a model that answers, ends the first run by itself.
  card.querySelector('[data-key="sign-in:anthropic:api_key"]').click();
  await wait(150);
  const field = card.querySelector('[data-key="auth-field:key"]');
  assert(field, "Signing in with a key asks for it in the first run");
  field.value = "sk-test";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.form.requestSubmit();
  await wait(400);
  const first = card.querySelector('[data-key="model:anthropic:claude-opus-5-5"]');
  assert(first, "The provider signed in to opens to its models");
  first.click();
  await wait(400);
  assert(sent("default-model").at(-1)?.model === "claude-opus-5-5", "A model chosen in the first run is the default");
  assert(!asking() && card.closest(".sheet").hidden, "With a service and a model, the first run is over");
  assert(!sent("first-run-done").length, "The core ends a finished first run by itself");
  assert(document.querySelector("[data-room]").classList.contains("empty"), "The empty room shows after the first run");
  return { ended: "finished" };
}

// On Air: offered in the bar, a click asks for it in the open conversation in the listener's words, and
// a click while on air, or the player's stop, takes it off the air; the song the stream paused comes back.
if (harness.state?.startsWith("on-air")) {
  await wait(700);
  const button = $("on-air");
  const sent = (type) => harness.sent.filter((message) => message.type === type);
  const glyph = () => button.querySelector("use").getAttribute("href");
  assert(!button.hidden && button.dataset.keys === "⌃⌘O", "On Air shows while music making and a model are ready, with its key");
  if (harness.state === "on-air-tip") {
    await wait(400);
    const shown = document.querySelector(".tip");
    assert(!shown.hidden && shown.textContent === "Go on air⌃⌘O", "The tooltip names On Air and its key");
    return { onAir: "named" };
  }
  if (harness.state === "on-air-available") {
    assert(glyph() === "#i-on-air" && button.getAttribute("aria-pressed") === "false" && button.dataset.tip === "Go on air", "Off air, the mark is unlit and offers to go on air");
    button.click();
    await wait(100);
    assert(sent("prompt").at(-1)?.text === "Go on air: make new music for right now and keep it going", "A click asks for On Air in the conversation, in the listener's words");
    assert(glyph() === "#i-on-air-lit" && button.dataset.tip === "Going on air", "Asked, the mark lights while it waits");
    return { onAir: "asked" };
  }
  if (harness.state === "on-air-starting") {
    assert(glyph() === "#i-on-air-lit" && button.getAttribute("aria-pressed") === "true" && button.dataset.tip === "Going on air", "Starting, the mark is lit and pressed");
    button.click();
    await wait(150);
    assert(sent("on-air-stop").length === 1 && sent("cancel").length === 1, "Off air while starting stops the stream and the reply making it");
    assert(glyph() === "#i-on-air" && button.getAttribute("aria-pressed") === "false", "Off air, the mark goes dark");
    return { onAir: "stopped while starting" };
  }
  if (harness.state === "on-air-playing") {
    assert($("song").textContent === "Late window light · 1" && $("artist").textContent === "Made by Moondog", "On air, the stream's track shows over the paused Spotify song");
    const rows = [...$("queue").children];
    assert(rows.length === 2 && rows[1].classList.contains("making") && rows[1].textContent === "Cutting the next record", "Up next ends with the record being cut");
    assert(button.dataset.tip.startsWith("On air until "), "On air, the tooltip says when it ends at the latest");
    button.click();
    await wait(150);
    assert(sent("on-air-stop").length === 1 && !sent("cancel").length, "A click takes it off the air, with no reply to stop");
    assert($("song").textContent === "Moondance", "Off air, the song the stream paused shows again");
    assert(button.dataset.tip === "Go on air", "Off air, the mark offers to go on air again");
    return { onAir: "stopped" };
  }
  if (harness.state === "on-air-waiting") {
    assert($("song").textContent === "Cutting the next record" && $("transport").hidden && !$("stop-previews").hidden, "In the dry gap, the record being cut shows with only a stop");
    assert($("next-panel").hidden, "In the dry gap, Up next is empty");
    assert(button.dataset.tip === "On air · cutting the next record", "The tooltip says the next record is being cut");
    $("stop-previews").click();
    await wait(150);
    assert(sent("on-air-stop").length === 1, "The player's stop takes it off the air");
    return { onAir: "stopped from the player" };
  }
}

// Messages sent while a reply runs: they wait above the composer in order, Enter adds one without
// stopping the reply, Up or a click takes one back to be changed, the mark drops one, and the next goes
// when the reply ends. MOONDOG_HARNESS_STATES=queued
if (harness.state === "queued") {
  await wait(500);
  const input = $("input");
  const list = $("queued-messages");
  const rows = () => [...list.querySelectorAll(".queued-words")].map((node) => node.textContent);
  const sent = (type) => harness.sent.filter((message) => message.type === type);
  const key = (name) => input.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  const type = (text) => { input.value = text; input.dispatchEvent(new Event("input", { bubbles: true })); };
  const bubbles = () => [...document.querySelectorAll("[data-column] .you")].length;
  assert(!list.hidden && rows().length === 2 && rows()[0] === "Keep it instrumental if you can", "The waiting messages show above the composer, the first one first");
  const row = list.querySelector(".queued-message");
  assert(row.offsetHeight === 26 && list.querySelector(".queued-words").scrollWidth <= list.clientWidth, "Each waiting message takes one line");
  const markShown = (node) => getComputedStyle(node.querySelector(".queued-remove")).opacity;
  assert(markShown(row) === "0" && markShown(list.querySelector(".queued-message:last-child")) === "1", "The mark that drops one shows only on the message under the pointer");

  // Enter queues the next one and leaves the reply running.
  const before = bubbles();
  type("One more for the last stop");
  key("Enter");
  await wait(150);
  assert(sent("prompt").at(-1)?.text === "One more for the last stop" && !sent("cancel").length, "Enter while a reply runs sends the message and stops nothing");
  assert(input.value === "" && rows().length === 3 && rows()[2] === "One more for the last stop", "The message waits last in the queue, and the composer is clear");
  assert(bubbles() === before, "A waiting message is not drawn in the conversation yet");

  // Up in the empty composer takes the last one back; with words in the composer it moves the caret as always.
  key("ArrowUp");
  await wait(150);
  assert(input.value === "One more for the last stop" && rows().length === 2, "Up takes the last waiting message back into the composer");
  key("ArrowUp");
  await wait(100);
  assert(rows().length === 2 && sent("unqueue").length === 1, "With words in the composer, Up takes nothing more");
  type("");

  // A click on a waiting message takes that one back; its mark drops one.
  list.querySelectorAll(".queued-words")[1].click();
  await wait(150);
  assert(input.value.startsWith("And after that") && rows().length === 1, "A click on a waiting message takes it back");
  type("");
  list.querySelector(".queued-remove").click();
  await wait(150);
  assert(list.hidden && !rows().length && sent("unqueue").at(-1)?.back !== true, "The mark drops a waiting message, and the empty queue takes no room");

  // The send button still stops the reply.
  $("send").click();
  await wait(100);
  assert(sent("cancel").length === 1, "The send button stops the running reply");
  return { queued: "checked" };
}

// One-click Stable Audio 3: the licenses asked for once, in the row, before the first download; progress
// that moves without replacing the row under the pointer; Cancel, Use, and a Remove that asks first.
if (harness.state?.startsWith("generation-setup")) {
  await wait(700);
  const sheet = document.querySelector(".sheet");
  const sent = (type) => harness.sent.filter((message) => message.type === type);
  const at = (key) => sheet.querySelector(`[data-key="${key}"]`);
  if (harness.state === "generation-setup-agreement") {
    assert(!sent("generation-install").length, "The first Download asks for the licenses before it starts anything");
    const panel = at("generation:agree:medium")?.closest(".panel");
    assert(panel, "The licenses are asked for in the row");
    const links = [...panel.querySelectorAll("a")].map((link) => link.href);
    assert(links.includes("https://stability.ai/license") && links.some((href) => href.endsWith("LICENSE_GEMMA.md")), "Both licenses are linked");
    assert(document.activeElement === at("generation:agree:medium"), "Agree and download takes the focus");
    at("generation:agree:medium").click();
    await wait(150);
    const asked = sent("generation-install").at(-1);
    assert(asked?.model === "medium" && asked.accepted === true, "Agree and download starts Medium with the licenses agreed to");
    const bar = sheet.querySelector('[data-progress="medium:bar"]');
    const cancel = at("generation:cancel:medium");
    assert(bar && cancel, "Downloading, the row shows its progress and Cancel");
    await wait(450);
    assert(at("generation:cancel:medium") === cancel && sheet.querySelector('[data-progress="medium:bar"]') === bar, "Progress moves without replacing the row");
    cancel.click();
    await wait(150);
    assert(sent("generation-cancel").length === 1 && at("generation:download:medium"), "Cancel stops it, and Download can go on");
    at("generation:download:medium").click();
    await wait(150);
    assert(!at("generation:agree:medium") && sent("generation-install").at(-1)?.accepted === false, "Once agreed, Download starts without asking again");
    return { generation: "agreed, downloaded, cancelled" };
  }
  if (harness.state === "generation-setup-both") {
    at("generation:use:small-music").click();
    await wait(150);
    assert(sent("generation-model").at(-1)?.model === "small-music", "Use puts Small Music in use");
    assert(at("generation:use:medium") && !at("generation:use:small-music"), "Medium can be used again; Small Music is the one in use");
    at("generation:remove:medium").click();
    await wait(50);
    assert(!sent("generation-remove").length && at("generation:remove-yes:medium"), "Remove asks first");
    assert(document.activeElement === at("generation:keep:medium"), "The question takes the focus on its Cancel");
    at("generation:remove-yes:medium").click();
    await wait(150);
    assert(sent("generation-remove").at(-1)?.model === "medium" && at("generation:download:medium"), "Removed, Medium can be downloaded again");
    return { generation: "used and removed" };
  }
  if (harness.state === "generation-setup-error") {
    assert(sheet.querySelector('.alert')?.textContent === "There isn't enough free space on this Mac.", "A download that stopped says why");
    at("generation:retry:medium").click();
    await wait(150);
    assert(sent("generation-install").at(-1)?.model === "medium", "Try again starts the download again");
    return { generation: "tried again" };
  }
  const names = [...sheet.querySelectorAll(".choice.model .choice-label")].map((label) => label.textContent);
  assert(names.join() === "Medium,Small Music", "Both models are listed, Medium first");
  return { generation: "shown" };
}

await wait(700);
const tip = document.querySelector(".tip");
over($("new"));
await wait(400);
assert(tip.hidden, "A passing pointer must not open a tooltip within 400ms");
await wait(350);
assert(!tip.hidden, "A settled pointer should see a tooltip after 750ms");
const theme = document.createElement("span");
theme.style.color = "var(--text-2)";
theme.style.background = "color-mix(in srgb, var(--raised) 94%, transparent)";
document.body.append(theme);
assert(getComputedStyle(tip).color === getComputedStyle(theme).color, "Tooltip text should use the theme's secondary ink");
assert(getComputedStyle(tip).backgroundColor === getComputedStyle(theme).backgroundColor, "Tooltip background should follow the theme, not invert it");
theme.remove();
over($("toggle-sidebar"));
await wait(400);
assert(tip.hidden, "Moving from an open tooltip to another button must wait again");
await wait(350);
assert(!tip.hidden, "The next tooltip should open after its own delay");
over(document.body);
assert(tip.hidden, "Leaving a button must dismiss its tooltip immediately");

// Watch the real fold animation frame by frame, not just its settled endpoints: the record rises into the
// middle of the bar, fading all the way, and nothing of it is left there.
const rect = (node) => node.getBoundingClientRect();
const record = $("record-button");
record.click();
const start = performance.now();
let folding = { top: Infinity, opacity: 2 };
let frames = 0;
while (performance.now() - start < 550) {
  await new Promise(requestAnimationFrame);
  const now = { top: rect(record).top, opacity: +getComputedStyle(record).opacity };
  assert(now.top <= folding.top + 0.5 && now.opacity <= folding.opacity + 0.001, "A folding record only rises and fades");
  if (now.opacity < folding.opacity) frames += 1;
  folding = now;
}
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) assert(frames > 2, "The animated fold should fade over several frames");
assert(folding.opacity < 0.01 && getComputedStyle($("record-frame")).visibility === "hidden", "A folded record leaves nothing in the bar");
assert(!document.querySelector("[data-bar-record]"), "The bar keeps no small copy of the logo");
// The switch's conversation half, while the conversation shows, brings it back.
document.querySelector('[data-face-button="conversation"]').click();
await wait(650);
const entry = rect($("expand"));
const disc = rect(record);
assert(Math.abs(entry.right - disc.right) < 0.5 && Math.abs(entry.bottom - disc.bottom) < 0.5, "The expand button belongs at the record square's bottom-right, not on the disc");
assert($("expand").tabIndex === 0, "The expand button should be reachable by keyboard while the record is open");
for (const name of ["record-button", "expand", "pin", "immersive"]) {
  assert($(name).getAttribute("aria-label"), `${name} should keep its accessible name`);
  over($(name));
  await wait(700);
  assert(tip.hidden, `${name} should not show an explanatory tooltip`);
}

$("expand").click();
await wait(650);
assert(getComputedStyle($("immersive")).transform === "none", "The full-window layer must not retain a transform after its entrance");
const pin = $("pin");
const appearance = () => [pin.querySelector("use").getAttribute("href"), getComputedStyle(pin.querySelector("svg")).transform].join("|");
const unpinned = appearance();
let answer;
window.moondogApp.setPinned = () => new Promise((resolve) => { answer = resolve; });
pin.click();
assert(pin.getAttribute("aria-pressed") === "true", "Pin selection should paint before the native reply");
assert(appearance() !== unpinned, "The pin glyph should visibly change, not only its accessible state");
answer(true);
await wait(150);
pin.click();
assert(pin.getAttribute("aria-pressed") === "false", "Unpin should paint immediately too");
answer(false);
await wait(150);
assert(appearance() === unpinned, "Unpin should restore the original glyph");
pin.click();
answer(false);
await wait(150);
assert(pin.getAttribute("aria-pressed") === "false", "A native refusal should restore the actual pin state");
// A press on the pin stays with the pin. The pin locks the record: a click anywhere else, or Esc,
// returns to the conversation only once it is unpinned.
pin.click();
const press = (target, type) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1 }));
press(pin, "pointerdown");
assert(!$("immersive").hidden, "A press on the pin must not leave the record");
press($("immersive-record"), "pointerdown");
press($("immersive-record"), "pointerup");
await wait(50);
assert(!$("immersive").hidden, "A click on a pinned record must not leave it");
answer(true);
await wait(150);
document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
assert(!$("immersive").hidden, "Esc must not leave a pinned record");
pin.click();
press($("immersive-record"), "pointerdown");
press($("immersive-record"), "pointerup");
await wait(50);
answer(true);
await wait(150);
assert(pin.getAttribute("aria-pressed") === "false", "A late pin reply must not select the pin after leaving the record");
assert($("immersive").hidden, "A click on the unpinned record should return to the conversation");
assert(document.activeElement === $("input"), "Returning should restore composer focus");

// The record answers its arm and the wheel. Points are placed by the art module's own geometry.
const canvas = $("record");
const unitPoint = ([ux, uy]) => {
  const box = canvas.getBoundingClientRect();
  const grid = Math.max(48, Math.round(Math.floor(canvas.clientWidth) / 8) * 4);
  const radius = (grid - 4) / 2.35;
  const [cx, cy] = [(grid - 1) / 2 - radius * 0.09, (grid - 1) / 2 + radius * 0.045];
  return { x: box.left + (cx + ux * radius + 0.5) / grid * box.width, y: box.top + (cy + uy * radius + 0.5) / grid * box.height };
};
const fire = (type, point, extra = {}) => document.elementFromPoint(point.x, point.y).dispatchEvent(new (type === "wheel" ? WheelEvent : MouseEvent)(type,
  { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, detail: 1, ...extra }));
const playIcon = () => $("toggle").querySelector("use").getAttribute("href");
const wasPlaying = playIcon();
fire("click", unitPoint([0.864, -0.706]));
await wait(100);
assert(playIcon() !== wasPlaying, "A click on the tonearm should play or pause");
assert(!$("record-button").classList.contains("away"), "A click on the tonearm must not fold the record");
await wait(700);
fire("click", unitPoint([1.07, -0.6]));
await wait(100);
assert(playIcon() === wasPlaying, "A click on the arm where it rests should undo the first");
const line = () => parseFloat($("track").style.getPropertyValue("--f"));
const startLine = line();
const top = $("scroll").scrollTop;
// The record takes the wheel from a pointer put on it.
fire("pointermove", unitPoint([0.02, 0.31]));
for (let step = 0; step < 12; step += 1) { fire("wheel", unitPoint([0, 0.3]), { deltaY: 8 }); await new Promise(requestAnimationFrame); }
assert(line() > startLine, "The wheel over the record should move the song forward on the progress line");
assert($("scratch").classList.contains("on"), "A scratch should show its place above the record");
assert($("scroll").scrollTop === top, "A scratch must not scroll the words");
await wait(450);
assert(Math.abs(line() - startLine) > 0.001, "The song should stay where the scratch left it");
// A pointer that moved onto the words, under a record that then takes the wheel, moves the words, not the song.
await wait(300);
const scroll = $("scroll");
const words = rect(scroll);
fire("pointermove", { x: words.left + words.width / 2, y: words.bottom - 80 });
const settledLine = line();
const before = scroll.scrollTop;
for (let step = 0; step < 6; step += 1) { fire("wheel", unitPoint([0, 0.3]), { deltaY: -12 }); await new Promise(requestAnimationFrame); }
await wait(300);
assert(scroll.scrollTop < before - 40, "A wheel on the record from a pointer not put there should scroll the words");
assert(line() === settledLine, "A wheel the record hands on must not move the song");
// At rest, the record's size follows where the view is and nothing else: the same at the same place,
// never a jump between two nearby places, and the room above the words stays put while the view moves.
const shown = () => parseFloat($("record-frame").style.getPropertyValue("--shown") || "1");
const lead = $("lead").offsetHeight;
const sizes = new Map();
const end = scroll.scrollHeight - scroll.clientHeight;
let last = null;
for (const pass of [0, 1]) {
  for (let step = 0; step <= 20; step += 1) {
    const at = Math.round(end - (pass ? 20 - step : step) * 24);
    scroll.scrollTop = at;
    await new Promise(requestAnimationFrame);
    await wait(120);
    if (last !== null) assert(Math.abs(shown() - last) < 0.06, `The record should change gradually with the scroll, not jump (${last} to ${shown()} at ${at})`);
    last = shown();
    if (sizes.has(at)) assert(Math.abs(sizes.get(at) - shown()) < 0.002, `The record should be the same size each time the view rests at ${at}`);
    sizes.set(at, shown());
    assert($("lead").offsetHeight === lead, "The room above the words should not change while the view moves");
  }
}
// Scrolling to the first words shrinks the record to half its size and no smaller.
$("scroll").scrollTop = 0;
await wait(400);
assert(Math.abs(parseFloat($("record-frame").style.getPropertyValue("--shown")) - 0.5) < 0.01, "Scrolled up, the record should rest at half its size");
