// shotImport.js - "Read price from a screenshot". The user picks or pastes a
// screenshot of a charger's price screen, or pastes its text (for example
// copied with iPhone Live Text). It is read on this phone and shown in the
// price preview (pricePreview.js); nothing changes until Apply.
//
// main.js loads this module on its own, after start-up, and calls
// initShotImport({ currency, currencies, apply, undo, dropUndo }); the block
// stays hidden until then, so a copy that fails to load leaves no dead button.

import { $ } from "./ui.js";
import { readPriceText, planPriceFill } from "./priceText.js";
import { initPricePreview, openPreview, isCurrent, closePreview, showPreview, say, takeTicket, ticketValid, offerText } from "./pricePreview.js";
import { track } from "./analytics.js";

// How the preview speaks about a screenshot.
const SCREENSHOT = {
  heading: "From your screenshot",
  check: "Check these against the screenshot, then Apply.",
  nothing: "We found no price we can fill. Enter it by hand.",
  filled: "Filled from the screenshot.",
  kept: "Not on the screenshot, so kept as you entered",
  raw: "Text we read",
  track: "shot",
};

const NEEDS_DOWNLOAD = "The screenshot reader needs a one-time download, and you're offline. Paste the price text instead, or type it from the charger's screen.";

// Offline, and the reader has never been downloaded: say so before the user
// picks a screenshot that cannot be read.
async function readerUnavailable() {
  if (navigator.onLine !== false) return false;
  try {
    const { readerCached } = await import("./screenshotOcr.js");
    return !(await readerCached());
  } catch {
    return true;
  }
}

async function pick() {
  const ticket = takeTicket();
  if (await readerUnavailable()) {
    if (ticketValid(ticket)) say(NEEDS_DOWNLOAD);
    return;
  }
  if (ticketValid(ticket)) $("shotFile").click();
}

function planFrom(read) {
  return (currency) => planPriceFill(read, currency);
}

async function readImage(blob, returnFocus) {
  if (!blob) return;
  const handle = openPreview({ thumbUrl: URL.createObjectURL(blob), heading: "Reading\u2026", returnFocus });
  say("Reading the screenshot on this phone\u2026");
  try {
    const { readImageText, readerCached } = await import("./screenshotOcr.js");
    const text = await readImageText(blob, (progress, stage) => {
      if (!isCurrent(handle)) return;
      say(stage === "reading"
        ? `Reading the screenshot\u2026 ${Math.round(progress * 100)}%`
        : "Getting the reader ready. The first time, this downloads about 7 MB.");
    });
    if (!isCurrent(handle)) return; // cancelled while it was being read
    track("shot-read");
    const read = readPriceText(text);
    if (read.tooLong) {
      closePreview();
      say("This screenshot has too much text to be a charger's price. Crop it to the price, or enter the price by hand.");
      return;
    }
    showPreview(handle, { source: SCREENSHOT, planFor: planFrom(read), raw: text.trim() || "(no text found)" });
    offerKeepReader(readerCached);
  } catch {
    if (!isCurrent(handle)) return;
    track("shot-failed");
    closePreview();
    say(navigator.onLine === false ? NEEDS_DOWNLOAD : "Couldn't read this screenshot. Enter the price by hand.");
  }
}

// The reader's files are normally kept for offline use the first time they
// load. Where they weren't (the offline helper wasn't running yet), offer to
// keep them, so the next garage with no signal still works.
async function offerKeepReader(readerCached) {
  try {
    $("shotKeepBtn").hidden = await readerCached();
  } catch {
    $("shotKeepBtn").hidden = true;
  }
}

async function keepReader() {
  const btn = $("shotKeepBtn");
  btn.disabled = true;
  try {
    const { keepReaderOffline } = await import("./screenshotOcr.js");
    await keepReaderOffline();
    btn.hidden = true;
    // Keep an undo that is still on offer: this is about the reader, not the charger.
    say("The screenshot reader now works offline.", { undo: !$("shotUndoBtn").hidden });
  } catch {
    say("Couldn't keep the reader for offline use. Try again on a better connection.", { undo: !$("shotUndoBtn").hidden });
  } finally {
    btn.disabled = false;
  }
}

function readText(text, returnFocus) {
  const read = readPriceText(text);
  if (read.tooLong) {
    closePreview();
    say("That's too much text to be a charger's price. Copy just the price part, or enter the price by hand.");
    return;
  }
  const handle = openPreview({ heading: SCREENSHOT.heading, returnFocus });
  track("shot-text");
  showPreview(handle, { source: SCREENSHOT, planFor: planFrom(read), raw: text.trim() || "(no text found)" });
}

// Each await may be overtaken by a newer paste, a Cancel or a New charger;
// the ticket says so, and the older paste then does nothing.
async function pasteFromClipboard() {
  const from = $("shotPasteBtn");
  const ticket = takeTicket();
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (type) {
        const blob = await item.getType(type);
        const unavailable = await readerUnavailable();
        if (!ticketValid(ticket)) return;
        return unavailable ? say(NEEDS_DOWNLOAD) : readImage(blob, from);
      }
    }
    for (const item of items) {
      if (item.types.includes("text/plain")) {
        const text = await (await item.getType("text/plain")).text();
        // A charger's link is a lookup (nearImport.js), not prices to read.
        if (ticketValid(ticket) && !offerText(text)) readText(text, from);
        return;
      }
    }
    if (ticketValid(ticket)) say("Nothing to paste. Copy a screenshot or the price text first.");
  } catch {
    if (ticketValid(ticket)) say("Couldn't paste. Use Read price from a screenshot instead.");
  }
}

// A screenshot or price text pasted on the page is read, unless it was pasted
// into a field or a dialog, where it is the user's own typing.
async function onPaste(event) {
  if (event.target?.closest?.("input, textarea, select, [contenteditable], dialog")) return;
  const files = [...(event.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
  if (files.length) {
    event.preventDefault();
    const ticket = takeTicket();
    const unavailable = await readerUnavailable();
    if (!ticketValid(ticket)) return;
    if (unavailable) say(NEEDS_DOWNLOAD);
    else readImage(files[0], $("shotPickBtn"));
    return;
  }
  const text = event.clipboardData?.getData("text/plain");
  if (text && /\d/.test(text)) {
    event.preventDefault();
    if (!offerText(text)) readText(text, $("shotPickBtn"));
  }
}

// Returns { reset } for Reset everything, or null on an older cached page
// without this feature.
export function initShotImport(options) {
  if (!$("shotImport") || !$("shotFile") || !$("shotBlockerActions")) return null;
  const api = initPricePreview(options);
  $("shotPickBtn").addEventListener("click", pick);
  $("shotFile").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) readImage(file, $("shotPickBtn"));
  });
  if (typeof navigator.clipboard?.read === "function") {
    $("shotPasteBtn").hidden = false;
    $("shotPasteBtn").addEventListener("click", pasteFromClipboard);
  }
  $("shotKeepBtn").addEventListener("click", keepReader);
  document.addEventListener("paste", onPaste);
  $("shotPickBtn").hidden = false;
  $("shotImport").hidden = false;
  return api;
}
