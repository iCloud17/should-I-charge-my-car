// shotImport.js - "Read price from a screenshot". The user picks, pastes or
// shares a screenshot of a charger's price screen (or pastes its text); it is
// read on this phone, the preview says what would be filled and what would
// only be shown, and nothing changes until Apply. Undo puts the charger back
// until the user changes it again.
//
// main.js owns the charger, so it passes in how to fill it and how to put it
// back: initShotImport({ currency, apply, undo, dropUndo }).

import { $ } from "./ui.js";
import { readPriceText, planPriceFill, describePlan } from "./priceText.js";
import { track } from "./analytics.js";

// Where the service worker leaves a screenshot shared from Android's share
// sheet. The same names are in service-worker.js.
export const SHARE_CACHE = "sicc-share";
export const SHARED_FILE = "__shared-screenshot";

let opts = null;
let current = null; // { url, plan } while the preview is open

function say(text, withUndo = false) {
  $("shotStatusText").textContent = text;
  $("shotUndoBtn").hidden = !withUndo;
}

function list(id, lines) {
  $(id).replaceChildren(...lines.map((line) => {
    const li = document.createElement("li");
    li.textContent = line;
    return li;
  }));
}

function openPanel(url) {
  closePanel();
  current = { url, plan: null };
  $("shotThumb").src = url || "";
  $("shotThumb").hidden = !url;
  $("shotHeading").textContent = "Reading\u2026";
  for (const id of ["shotUsed", "shotShown", "shotChecks"]) list(id, []);
  $("shotShownHead").hidden = true;
  $("shotRaw").textContent = "";
  $("shotApplyBtn").disabled = true;
  $("shotPanel").hidden = false;
}

function closePanel() {
  if (current?.url) URL.revokeObjectURL(current.url);
  current = null;
  $("shotPanel").hidden = true;
  $("shotThumb").removeAttribute("src");
}

// The parts of the charger the user has filled that this read leaves alone.
function keptParts(fill) {
  const typed = (sel) => [...document.querySelectorAll(sel)].some((el) => el.value.trim() !== "");
  const mode = document.querySelector('input[name="rateMode"]:checked')?.value;
  const energyTyped = mode === "flat" ? $("yourRate").value.trim() !== "" : typed(mode === "tod" ? "#touRows .tou-rate" : "#durRows .dur-rate");
  return [
    !fill.rateMode && energyTyped && "energy rate",
    fill.sessionFee === undefined && Number(String($("sessionFee").value).replace(",", ".")) > 0 && "service fee",
    !fill.timeTiers && typed("#timeFeeRows .tf-rate") && "station time",
    !fill.taxes && typed("#taxRows .tax-pct") && "taxes",
  ].filter(Boolean);
}

function showPlan(text) {
  const cur = opts.currency();
  const plan = planPriceFill(readPriceText(text), cur);
  const words = describePlan(plan, cur);
  const kept = plan.fill && !plan.blocked ? keptParts(plan.fill) : [];
  if (kept.length) words.checks.push(`Not on the screenshot, so kept as you entered: ${kept.join(", ")}.`);
  current.plan = plan;
  const canApply = Boolean(plan.fill) && !plan.blocked;
  $("shotHeading").textContent = canApply ? "From your screenshot" : "Nothing we can fill";
  list("shotUsed", words.used);
  list("shotShown", words.shown);
  $("shotShownHead").hidden = !words.shown.length;
  list("shotChecks", words.blocked ? [words.blocked, ...words.checks] : words.checks);
  $("shotRaw").textContent = text.trim() || "(no text found)";
  $("shotApplyBtn").disabled = !canApply;
  say(canApply
    ? "Check these against the screenshot, then Apply."
    : words.blocked || "We found no price we can fill. Enter it by hand.");
  if (canApply) $("shotApplyBtn").focus();
}

async function readImage(blob) {
  if (!blob) return;
  dropUndo();
  openPanel(URL.createObjectURL(blob));
  const mine = current;
  say("Reading the screenshot on this phone\u2026");
  try {
    const { readImageText } = await import("./screenshotOcr.js");
    const text = await readImageText(blob, (progress, stage) => {
      if (current !== mine) return;
      say(stage === "reading"
        ? `Reading the screenshot\u2026 ${Math.round(progress * 100)}%`
        : "Getting the reader ready. The first time, this downloads about 7 MB.");
    });
    if (current !== mine) return; // cancelled while it was being read
    track("shot-read");
    showPlan(text);
  } catch {
    if (current !== mine) return;
    track("shot-failed");
    closePanel();
    say("Couldn't read this screenshot. Enter the price by hand.");
  }
}

function readText(text) {
  dropUndo();
  openPanel(null);
  track("shot-text");
  showPlan(text);
}

async function pasteFromClipboard() {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (type) return readImage(await item.getType(type));
    }
    for (const item of items) {
      if (item.types.includes("text/plain")) return readText(await (await item.getType("text/plain")).text());
    }
    say("Nothing to paste. Copy a screenshot or the price text first.");
  } catch {
    say("Couldn't paste. Use Read price from a screenshot instead.");
  }
}

// A screenshot pasted anywhere is read. Text is read only when it was not
// pasted into a field, where it is the user's own typing.
function onPaste(event) {
  const files = [...(event.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
  if (files.length) {
    event.preventDefault();
    readImage(files[0]);
    return;
  }
  if (event.target?.closest?.("input, textarea, [contenteditable]")) return;
  const text = event.clipboardData?.getData("text/plain");
  if (text && /\d/.test(text)) {
    event.preventDefault();
    readText(text);
  }
}

function apply() {
  if (!current?.plan?.fill || current.plan.blocked) return;
  opts.apply(current.plan.fill);
  track("shot-applied");
  closePanel();
  say("Filled from the screenshot.", true);
  $("shotUndoBtn").focus();
}

function undo() {
  opts.undo();
  track("shot-undone");
  say("Charger put back.");
  $("shotPickBtn").focus();
}

// The undo puts back the charger as it was before Apply, so it is offered only
// until the charger changes again.
function dropUndo() {
  if ($("shotUndoBtn").hidden) return;
  opts.dropUndo();
  say("");
}

// A screenshot shared from Android's share sheet: the service worker kept it
// and opened the app with ?shared=screenshot.
async function pickUpShared() {
  const url = new URL(location.href);
  const shared = url.searchParams.get("shared");
  if (!shared) return;
  url.searchParams.delete("shared");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  if (shared !== "screenshot" || !self.caches) {
    say("Only a screenshot can be shared here.");
    return;
  }
  try {
    const cache = await caches.open(SHARE_CACHE);
    const key = new URL(SHARED_FILE, document.baseURI).href;
    const res = await cache.match(key);
    await cache.delete(key);
    if (res) await readImage(await res.blob());
    else say("The shared screenshot didn't arrive. Use Read price from a screenshot.");
  } catch {
    say("The shared screenshot didn't arrive. Use Read price from a screenshot.");
  }
}

export function initShotImport(options) {
  if (!$("shotImport") || !$("shotFile")) return; // an older cached page without this feature
  opts = options;
  $("shotPickBtn").addEventListener("click", () => $("shotFile").click());
  $("shotFile").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) readImage(file);
  });
  if (typeof navigator.clipboard?.read === "function") {
    $("shotPasteBtn").hidden = false;
    $("shotPasteBtn").addEventListener("click", pasteFromClipboard);
  }
  document.addEventListener("paste", onPaste);
  $("shotApplyBtn").addEventListener("click", apply);
  $("shotCancelBtn").addEventListener("click", () => {
    closePanel();
    say("");
    $("shotPickBtn").focus();
  });
  $("shotUndoBtn").addEventListener("click", undo);
  $("chargerTile").addEventListener("input", dropUndo);
  $("newChargerBtn").addEventListener("click", dropUndo);
  pickUpShared();
}
