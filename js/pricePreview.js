// pricePreview.js - the one preview every way of getting a charger's price
// fills in: what would be filled, what is only shown, what to check, then
// Apply, Cancel and Undo. Nothing changes until Apply, and Undo puts the
// charger back until the user changes it again.
//
// A source (shotImport.js today) opens the panel, then shows a plan. The plan
// is rebuilt whenever the user answers something in the panel, such as which
// currency these prices are in, so what Apply fills is always what is shown.
//
// main.js owns the charger, so it passes in how to fill it and how to put it
// back: initPricePreview({ currency, currencies, apply, undo, dropUndo }).

import { $ } from "./ui.js";
import { describePlan, sessionLimits } from "./priceText.js";
import { track } from "./analytics.js";

let opts = null;
// While the panel is open: { thumbUrl, source, planFor, raw, plan, pending,
// returnFocus }. `pending` is a currency the user chose for this charger,
// written to the calculator only on Apply.
let current = null;

export function say(text, { undo = false } = {}) {
  $("shotStatusText").textContent = text;
  $("shotUndoBtn").hidden = !undo;
}

function list(id, lines) {
  $(id).replaceChildren(...lines.map((line) => {
    const li = document.createElement("li");
    li.textContent = line;
    return li;
  }));
}

// Open the panel, empty, and move to its heading so a screen reader starts
// at the top of what it will say. Returns a handle that stays current until
// the panel closes or another preview opens.
export function openPreview({ thumbUrl = null, heading, returnFocus = null }) {
  dropUndo();
  closePreview({ restoreFocus: false });
  current = { thumbUrl, source: null, planFor: null, raw: "", plan: null, pending: null, returnFocus };
  $("shotThumb").src = thumbUrl || "";
  $("shotThumb").hidden = !thumbUrl;
  $("shotHeading").textContent = heading;
  for (const id of ["shotUsed", "shotShown", "shotChecks"]) list(id, []);
  $("shotShownHead").hidden = true;
  $("shotBlocker").hidden = true;
  $("shotRaw").textContent = "";
  $("shotApplyBtn").disabled = true;
  $("shotPanel").hidden = false;
  $("shotHeading").focus();
  return current;
}

export const isCurrent = (handle) => handle !== null && handle === current;

export function closePreview({ restoreFocus = true } = {}) {
  const was = current;
  if (!was) return;
  if (was.thumbUrl) URL.revokeObjectURL(was.thumbUrl);
  current = null;
  $("shotPanel").hidden = true;
  $("shotThumb").removeAttribute("src");
  $("shotRaw").textContent = "";
  if (restoreFocus) (was.returnFocus && !was.returnFocus.hidden ? was.returnFocus : $("shotPickBtn")).focus();
}

// The parts of the charger the user has filled that this plan leaves alone.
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

const currencyNow = () => current?.pending ?? opts.currency();

// Show a source's plan: `planFor(currency)` builds it for the calculator's
// currency, or for one the user picked in the panel. Focus stays where
// openPreview put it, on the heading, so a screen reader reads the preview
// from the top and the status line says what to do next.
export function showPreview(handle, { source, planFor, raw = "" }) {
  if (!isCurrent(handle)) return;
  Object.assign(current, { source, planFor, raw });
  render();
}

function render() {
  const { source, planFor, raw } = current;
  const cur = currencyNow();
  const plan = planFor(cur);
  current.plan = plan;
  const words = describePlan(plan, cur);
  const canApply = Boolean(plan.fill) && !plan.blocked;
  if (canApply) {
    const kept = keptParts(plan.fill);
    if (kept.length) words.checks.push(`${source.kept}: ${kept.join(", ")}.`);
  }
  if (current.pending && current.pending !== opts.currency()) {
    words.checks.unshift(`Apply switches the calculator to ${current.pending}. Your gas price isn't converted, so check it after.`);
  }

  // The one thing in the way, with what fixes it: prices in another currency
  // the calculator can show get a button that shows them in it.
  const blocker = plan.blocked?.kind === "currency" && opts.currencies().includes(plan.blocked.symbol) ? plan.blocked : null;
  $("shotBlocker").hidden = !words.blocked;
  $("shotBlockerText").textContent = words.blocked ?? "";
  $("shotCurrencyBtn").hidden = !blocker;
  if (blocker) $("shotCurrencyBtn").textContent = `Use ${blocker.symbol} for this charger`;

  $("shotHeading").textContent = canApply || blocker ? source.heading : "Nothing we can fill";
  list("shotUsed", words.used);
  list("shotShown", words.shown);
  $("shotShownHead").hidden = !words.shown.length;
  list("shotChecks", words.checks);
  $("shotRawHead").textContent = source.raw;
  $("shotRaw").textContent = raw;
  $("shotApplyBtn").disabled = !canApply;
  say(canApply ? source.check : blocker ? "" : words.blocked || source.nothing);
}

function useCurrency() {
  const symbol = current?.plan?.blocked?.symbol;
  if (!symbol) return;
  current.pending = symbol;
  render();
  $(current.plan.fill && !current.plan.blocked ? "shotApplyBtn" : "shotHeading").focus();
}

function apply() {
  const plan = current?.plan;
  if (!plan?.fill || plan.blocked) return;
  const { source, pending } = current;
  opts.apply(plan.fill, {
    currency: pending && pending !== opts.currency() ? pending : undefined,
    limits: sessionLimits(plan),
  });
  track(source.track === "near" ? "near-applied" : "shot-applied");
  closePreview({ restoreFocus: false });
  say(source.filled, { undo: true });
  $("shotUndoBtn").focus();
}

function cancel() {
  closePreview();
  say("");
}

function undo() {
  opts.undo();
  track("shot-undone");
  say("Charger put back.");
  $("shotPickBtn").focus();
}

// The undo puts back the charger as it was before Apply, so it is offered only
// until the charger changes again.
export function dropUndo() {
  if ($("shotUndoBtn").hidden) return;
  opts.dropUndo();
  say("");
}

export function initPricePreview(options) {
  opts = options;
  $("shotApplyBtn").addEventListener("click", apply);
  $("shotCancelBtn").addEventListener("click", cancel);
  $("shotCurrencyBtn").addEventListener("click", useCurrency);
  $("shotUndoBtn").addEventListener("click", undo);
  $("shotPanel").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  });
  $("chargerTile").addEventListener("input", dropUndo);
  $("newChargerBtn").addEventListener("click", dropUndo);
}
