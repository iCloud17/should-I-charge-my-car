// pricePreview.js - the one preview every way of getting a charger's price
// fills in: what would be filled, what is only shown, what to check, then
// Apply, Cancel and Undo. Nothing changes until Apply, and Undo puts the
// charger back until the user changes it again.
//
// A source (shotImport.js, nearImport.js) opens the panel, then shows a plan.
// The plan is rebuilt whenever the user answers something in the panel, such
// as which currency these prices are in or how they start a charge, and again
// at Apply, so what Apply fills is always what is shown.
//
// main.js owns the charger, so it passes in how to fill it and how to put it
// back: initPricePreview({ currency, currencies, apply, undo, dropUndo }). It
// gets back reset(), for Reset everything. Every source calls it; the panel is
// set up once.

import { $ } from "./ui.js";
import { describePlan, limitAmounts, limitsFromAmounts } from "./priceText.js";
import { track } from "./analytics.js";
import { moneyText } from "./currency.js";
import { syncSheet } from "./sheet.js";

// What this preview can do. Each source imports it, so a copy cached from
// before a feature existed fails to load beside the new source, which then
// stays hidden, instead of running without the feature's questions.
// 3: the preview shows in the price sheet.
export const PREVIEW_FEATURES = 3;

let opts = null;
let api = null;

// Text a source can take before it is read as prices: a pasted station link
// is a lookup, not a price list. A page paste asks.
const takers = [];
export function takeText(fn) {
  takers.push(fn);
}
export function offerText(text) {
  return takers.some((fn) => fn(text));
}

// One way of getting a price is on screen at a time. Each source says what
// it puts away when the user turns to another (`onSwitch`), and calls
// `switchTo` first thing when the user starts on it: before it takes its
// ticket, so what the others close can't end the new one.
const sources = new Map();
export function onSwitch(name, putAway) {
  sources.set(name, putAway);
}
export function switchTo(name) {
  for (const [other, putAway] of sources) if (other !== name) putAway();
}
// The source of the price the undo would take back.
let lastSource = null;
// While the panel is open: { thumbUrl, source, planFor, describe, raw, plan,
// shownCur, pending, choices, limitAnswers, returnFocus }. `choices` are the
// user's answers to the source's questions ({ start: "account" }). `pending` is a currency the user chose
// for this charger, written to the calculator only on Apply. `limitAnswers[i]`
// is what the user said about the plan's unreadLimits[i], a minimum or maximum
// the screen shows but we couldn't read: { amount } or { skipped: true }.
let current = null;

// Every start of a lookup and every close takes a new ticket, so work that
// finishes late (a pasted screenshot, a download) can tell it was overtaken.
let ticketNow = 0;
export const takeTicket = () => ++ticketNow;
export const ticketValid = (ticket) => ticket === ticketNow;

// In the sheet while it's open (the page behind it is out of reach), else
// under the Charger buttons.
export function say(text, { undo = false } = {}) {
  const inSheet = $("priceSheet").hasAttribute("open");
  $("sheetStatusText").textContent = inSheet ? text : "";
  $("shotStatusText").textContent = inSheet ? "" : text;
  $("shotUndoBtn").hidden = inSheet || !undo;
}

function list(id, lines) {
  $(id).replaceChildren(
    ...lines.map((line) => {
      const li = document.createElement("li");
      li.textContent = line;
      return li;
    }),
  );
}

// Open the panel, empty, and move to its heading so a screen reader starts
// at the top of what it will say. Returns a handle that stays current until
// the panel closes or another preview opens.
// `onClose` runs whenever this preview ends (Apply, Cancel, another preview,
// Reset, New charger), so a lookup still running for it can stop; `onCancel`
// is where the back arrow goes before the source has said (a list to go back to).
export function openPreview({ thumbUrl = null, heading, returnFocus = null, onClose = null, onCancel = null }) {
  dropUndo();
  closePreview({ restoreFocus: false });
  takeTicket();
  current = {
    thumbUrl,
    source: null,
    planFor: null,
    describe: describePlan,
    raw: "",
    plan: null,
    shownCur: null,
    pending: null,
    choices: {},
    limitAnswers: [],
    returnFocus,
    onClose,
    onCancel,
  };
  $("shotThumb").src = thumbUrl || "";
  $("shotThumb").hidden = !thumbUrl;
  $("shotHeading").textContent = heading;
  for (const id of ["shotUsed", "shotShown", "shotChecks"]) list(id, []);
  $("shotUsedHead").hidden = true;
  $("shotShownHead").hidden = true;
  showBlocker(null);
  $("shotChoices")?.replaceChildren();
  if ($("shotChoices")) $("shotChoices").hidden = true;
  $("shotBackBtn").hidden = !onCancel;
  $("shotBackBtn").setAttribute("aria-label", "Other chargers");
  $("shotRaw").textContent = "";
  $("shotApplyBtn").disabled = true;
  $("shotPanel").hidden = false;
  syncSheet();
  $("shotHeading").focus();
  return current;
}

export const isCurrent = (handle) => handle !== null && handle === current;

export function closePreview({ restoreFocus = true } = {}) {
  const was = current;
  if (!was) return;
  if (was.thumbUrl) URL.revokeObjectURL(was.thumbUrl);
  current = null;
  was.onClose?.();
  takeTicket();
  $("shotPanel").hidden = true;
  $("shotBackBtn").hidden = true;
  syncSheet();
  $("shotThumb").removeAttribute("src");
  $("shotRaw").textContent = "";
  if (restoreFocus) (was.returnFocus && !was.returnFocus.hidden ? was.returnFocus : $("shotPickBtn")).focus();
}

// The parts of the charger the user has filled that this plan leaves alone.
// `limits` are the ones Apply would keep (limitsFor): a minimum or maximum
// among them replaces its box under Fees.
function keptParts(fill, limits) {
  const typed = (sel) => [...document.querySelectorAll(sel)].some((el) => el.value.trim() !== "");
  const above0 = (id) => Number(String($(id)?.value ?? "").replace(",", ".")) > 0;
  const mode = document.querySelector('input[name="rateMode"]:checked')?.value;
  const energyTyped =
    mode === "flat"
      ? $("yourRate").value.trim() !== ""
      : typed(mode === "tod" ? "#touRows .tou-rate" : "#durRows .dur-rate");
  return [
    !fill.rateMode && energyTyped && "energy rate",
    fill.sessionFee === undefined && above0("sessionFee") && "service fee",
    fill.minCost === undefined && !(limits?.min > 0) && above0("minCost") && "minimum cost",
    fill.maxCost === undefined && !(limits?.max > 0) && above0("maxCost") && "maximum cost",
    !fill.timeTiers && typed("#timeFeeRows .tf-rate") && "station time",
    !fill.taxes && typed("#taxRows .tax-pct") && "taxes",
  ].filter(Boolean);
}

const currencyNow = () => current?.pending ?? opts.currency();

// The one thing in the way of Apply, and what fixes it, as a sentence and
// buttons. Each button is described by the sentence, so a screen reader that
// lands on it hears why it is there.
function showBlocker(blocker) {
  $("shotBlocker").hidden = !blocker;
  $("shotBlockerText").textContent = blocker?.text ?? "";
  $("shotBlockerActions").replaceChildren(
    ...(blocker?.actions ?? []).map(({ label, run }) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pill shot__btn";
      btn.textContent = label;
      btn.setAttribute("aria-describedby", "shotBlockerText");
      btn.addEventListener("click", run);
      return btn;
    }),
  );
  if (blocker) $("shotHeading").setAttribute("aria-describedby", "shotBlockerText");
  else $("shotHeading").removeAttribute("aria-describedby");
}

// What stands between this plan and Apply, first things first: prices in
// another currency, then each minimum or maximum we couldn't read, one at a
// time.
function blockerFor(plan, words) {
  const b = plan.blocked;
  if (b?.kind === "currency" && opts.currencies().includes(b.symbol)) {
    return {
      text: words.blocked,
      actions: [{ label: `Use ${b.symbol} for this charger`, run: () => answer({ pending: b.symbol }) }],
    };
  }
  if (b) return { text: words.blocked, actions: [] };
  // A question the price depends on ("How do you start a charge here?"): its
  // options are the fix, so focus goes to them.
  const open = (plan.choices ?? []).find((c) => !current.choices[c.id]);
  if (open) return { text: `${open.label} The price depends on it.`, actions: [], choice: open.id };
  const unread = plan.unreadLimits ?? [];
  const i = unread.findIndex((_, n) => !current.limitAnswers[n]);
  if (i < 0 || !plan.fill) return null;
  const u = unread[i];
  const floor = u.kind === "floor";
  const what = floor ? "minimum" : "maximum";
  const cur = currencyNow();
  // A guess is offered only where it fits the other limits: a minimum above
  // the maximum, or a maximum below the minimum, is a misread too, and one
  // beside another of its kind (read, or answered) would compete with it.
  const known = amountsSaid(plan, i);
  const fits = (n) =>
    Number.isFinite(n) &&
    n > 0 &&
    !known[u.kind].length &&
    (floor ? !known.cap.some((max) => n > max) : !known.floor.some((min) => n < min));
  const guess = fits(u.guess) ? u.guess : null;
  const said = (change) => () => answer({ limitAnswers: Object.assign([...current.limitAnswers], { [i]: change }) });
  return {
    text:
      guess !== null
        ? `The screenshot shows a ${what} we couldn't read ("${u.line}"). Is it ${moneyText(cur, guess)}? A ${floor ? "short charge costs at least" : "long charge costs at most"} the ${what}.`
        : `The screenshot shows a ${what} we couldn't read ("${u.line}"). Apply without it, and the result will say a ${floor ? "short charge may cost more" : "long charge may cost less"}.`,
    actions: [
      ...(guess !== null ? [{ label: `It's ${moneyText(cur, guess)}`, run: said({ amount: guess }) }] : []),
      { label: "Apply without it", run: said({ skipped: true }) },
    ],
  };
}

// Every limit amount known so far: the ones read, plus what the user said
// about the ones we couldn't read (only those before `upTo`, when asking
// about that one). { floor: [...], cap: [...], skipped: [kinds] }.
function amountsSaid(plan, upTo = Infinity) {
  const read = limitAmounts(plan);
  const known = { floor: [...read.floor], cap: [...read.cap], skipped: [] };
  (plan.unreadLimits ?? []).forEach((u, n) => {
    if (n >= upTo) return;
    const said = current.limitAnswers[n];
    if (said?.amount > 0) known[u.kind].push(said.amount);
    else if (said?.skipped) known.skipped.push(u.kind);
  });
  return known;
}

// The limits the result keeps after Apply, checked as a set: one of a kind
// is kept; two of a kind, or a minimum above the maximum, are kept as
// neither and, like a skipped one, the result asks about them.
function limitsFor(plan) {
  const known = amountsSaid(plan);
  const { min, max, unsure } = limitsFromAmounts(known);
  const kinds = [...new Set([...known.skipped, ...unsure])];
  if (min === null && max === null && !kinds.length) return null;
  return { min, max, ...(kinds.length ? { unread: kinds } : {}) };
}

// Show a source's plan: `planFor(currency)` builds it for the calculator's
// currency, or for one the user picked in the panel. Focus stays on the
// heading, where openPreview put it, unless something stands in the way of
// Apply: then it moves to what fixes it, which says why.
export function showPreview(handle, { source, planFor, describe = describePlan, raw = "", choices = {} }) {
  if (!isCurrent(handle)) return;
  Object.assign(current, { source, planFor, describe, raw, choices: { ...choices } });
  render();
  focusNext();
}

function render() {
  const { source, planFor, raw } = current;
  const cur = currencyNow();
  const plan = planFor(cur, { choices: current.choices });
  current.plan = plan;
  current.shownCur = cur;
  // Once the user has said what an unread limit is, or to go without it,
  // "check the screenshot" for it is no longer news.
  const answered = (plan.unreadLimits ?? []).filter((_, n) => current.limitAnswers[n]).map((u) => u.line);
  const words = current.describe(
    answered.length
      ? { ...plan, shown: plan.shown.filter((s) => !(s.kind === "unread" && answered.includes(s.item.line))) }
      : plan,
    cur,
  );
  if (plan.fill && !plan.blocked) {
    const kept = keptParts(plan.fill, limitsFor(plan));
    if (kept.length) words.checks.push(`${source.kept}: ${kept.join(", ")}.`);
  }
  if (current.pending && current.pending !== opts.currency()) {
    words.checks.unshift(
      `Apply switches the calculator to ${current.pending}. Your gas price isn't converted, so check it after.`,
    );
  }
  (plan.unreadLimits ?? []).forEach((u, n) => {
    const said = current.limitAnswers[n];
    const what = u.kind === "cap" ? "maximum" : "minimum";
    if (said?.amount > 0)
      words.used.push(
        `${u.kind === "cap" ? "Maximum" : "Minimum"}: ${moneyText(cur, said.amount)} per session (as you said)`,
      );
    else if (said?.skipped) words.checks.push(`The ${what} we couldn't read is left out. The result will say so.`);
  });

  const blocker = blockerFor(plan, words);
  showBlocker(blocker);
  renderChoices(plan, blocker);
  $("shotBackBtn").hidden = !source.back;
  $("shotBackBtn").setAttribute("aria-label", source.back?.label ?? "");
  const canApply = Boolean(plan.fill) && !plan.blocked && !blocker;
  const asking = plan.choices?.length > 0 && !plan.blocked;
  $("shotHeading").textContent =
    canApply || (blocker && plan.fill !== null) || plan.blocked?.kind === "currency" || asking
      ? source.heading
      : "Nothing we can fill";
  list("shotUsed", words.used);
  $("shotUsedHead").hidden = !words.used.length;
  list("shotShown", words.shown);
  $("shotShownHead").hidden = !words.shown.length;
  list("shotChecks", words.checks);
  $("shotRawHead").textContent = source.raw;
  $("shotRaw").textContent = raw;
  // A looked-up price has no text of its own to show.
  $("shotRaw").closest("details").hidden = !raw;
  $("shotApplyBtn").disabled = !canApply;
  // A screenshot or pasted text gave a price that can be applied.
  if (canApply && source.track !== "near") track("shot-ready");
  // A blocker with buttons is read with the button that gets focus; one with
  // none (two currencies) has only the status line to say it.
  say(
    canApply
      ? source.check
      : blocker
        ? blocker.actions.length || blocker.choice
          ? ""
          : blocker.text
        : words.blocked || source.nothing,
  );
}

// A source's questions as radio groups of buttons (the Charger tile holds no
// inputs but the ones New charger clears). The checked option, or the first,
// is the one Tab reaches; the arrow keys move and choose, as in a radio group.
function renderChoices(plan, blocker) {
  const box = $("shotChoices");
  if (!box) return;
  const choices = plan.choices ?? [];
  box.replaceChildren(
    ...choices.map((choice) => {
      const group = document.createElement("div");
      group.className = "shot__choice";
      group.setAttribute("role", "radiogroup");
      const head = document.createElement("p");
      head.className = "shot__sub";
      head.id = `shotChoice-${choice.id}`;
      head.textContent = choice.label;
      group.setAttribute("aria-labelledby", head.id);
      const value = current.choices[choice.id] ?? null;
      const radios = choice.options.map((option, i) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pill shot__btn shot__radio";
        btn.setAttribute("role", "radio");
        btn.setAttribute("aria-checked", String(value === option.id));
        btn.dataset.choice = choice.id;
        btn.dataset.option = option.id;
        btn.tabIndex = value === option.id || (value === null && i === 0) ? 0 : -1;
        if (blocker?.choice === choice.id) btn.setAttribute("aria-describedby", "shotBlockerText");
        btn.textContent = option.label;
        btn.addEventListener("click", () => choose(choice.id, option.id));
        return btn;
      });
      group.addEventListener("keydown", (event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const at = radios.indexOf(document.activeElement);
        const next = radios[(at + step + radios.length) % radios.length];
        choose(next.dataset.choice, next.dataset.option);
      });
      group.append(head, ...radios);
      return group;
    }),
  );
  // Asked once the currency fits: one question at a time (G3).
  box.hidden = !choices.length || Boolean(plan.blocked);
}

function choose(choiceId, optionId) {
  if (!current) return;
  current.choices = { ...current.choices, [choiceId]: optionId };
  render();
  $("shotChoices").querySelector(`[data-choice="${choiceId}"][data-option="${optionId}"]`)?.focus();
}

function focusNext() {
  const action =
    $("shotBlockerActions").querySelector("button") ??
    $("shotChoices")?.querySelector('[aria-describedby="shotBlockerText"][tabindex="0"]');
  (action ?? $("shotHeading")).focus();
}

function answer(change) {
  if (!current) return;
  Object.assign(current, change);
  render();
  focusNext();
}

function apply() {
  const plan = current?.plan;
  if (!plan?.fill || plan.blocked || !$("shotBlocker").hidden) return;
  // The currency may have changed since the plan was shown (the picker in the
  // header): plan again, and if anything moved, show it before applying.
  const fresh = current.planFor(currencyNow(), { choices: current.choices });
  if (
    currencyNow() !== current.shownCur ||
    JSON.stringify([fresh.fill, fresh.blocked]) !== JSON.stringify([plan.fill, plan.blocked])
  ) {
    render();
    say("The prices changed with the currency. Check them, then Apply.");
    focusNext();
    return;
  }
  const { source, pending, choices } = current;
  opts.apply(plan.fill, {
    currency: pending && pending !== opts.currency() ? pending : undefined,
    limits: limitsFor(plan),
    missing: plan.missing ?? [],
  });
  if (source.track === "near") track("near-applied");
  else track("shot-applied");
  source.applied?.(choices);
  lastSource = source;
  closePreview({ restoreFocus: false });
  say(source.filled, { undo: true });
  $("shotUndoBtn").focus();
}

// Back to the list a charger was picked from, before the preview closes, so
// the sheet stays open between the two.
function goBack() {
  const back = current?.source?.back?.run ?? current?.onCancel;
  if (!back) return;
  back();
  closePreview({ restoreFocus: false });
  say("");
}

// The sheet's close button, Escape and Back: whatever it shows goes, from
// every source, and the dialog puts focus back on what opened it.
function dismiss() {
  closePreview({ restoreFocus: false });
  switchTo("");
  say("");
  syncSheet();
}

function undo() {
  opts.undo();
  if (lastSource?.track === "near") track("near-undone");
  else track("shot-undone");
  say("Charger put back.");
  (lastSource?.home?.() ?? $("shotPickBtn")).focus();
}

// The undo puts back the charger as it was before Apply, so it is offered only
// until the charger changes again. A status line other than the undo's stays.
export function dropUndo() {
  opts.dropUndo();
  if (!$("shotUndoBtn").hidden) say("");
}

// Reset everything and New charger end whatever is open: the preview, a
// lookup still running, and the undo.
function endAll() {
  closePreview({ restoreFocus: false });
  takeTicket();
  dropUndo();
  say("");
}

export function initPricePreview(options) {
  if (api) return api;
  opts = options;
  $("shotApplyBtn").addEventListener("click", apply);
  $("shotBackBtn").addEventListener("click", goBack);
  $("shotUndoBtn").addEventListener("click", undo);
  $("priceSheetClose").addEventListener("click", dismiss);
  // Escape and the phone's Back gesture step back like the back arrow, and
  // close the sheet when there's no step to go back to. The browser may make
  // a repeated one uncancelable, and then the sheet closes whatever we do.
  $("priceSheet").addEventListener("cancel", (event) => {
    event.preventDefault();
    if (event.cancelable && !$("shotBackBtn").hidden) goBack();
    else dismiss();
  });
  // The charger changing in any way ends the undo: typing, a rate mode, a
  // speed preset, a row added or removed, or the Charge for slider.
  $("chargerTile").addEventListener("input", dropUndo);
  $("chargerTile").addEventListener("click", (event) => {
    if (event.target.closest?.(".preset, .tou-add, .tou-del")) dropUndo();
  });
  $("chargeForMin")?.addEventListener("input", dropUndo);
  $("newChargerBtn").addEventListener("click", endAll);
  api = { reset: endAll };
  return api;
}
