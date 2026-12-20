// assets.test.mjs - pins the two hand-maintained asset lists (service-worker.js
// ASSETS and updateWatch.js REFRESH_FILES) to main.js's import graph.
// Run with:  node --test
// No framework, no dependencies (uses the built-in node:test runner).
// Source scans, not behavior tests: neither file can be imported here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { CHARGER_KEYS, applyCarSelection, defaultPrefs, hasChargerInput } from "../js/storage.js";
import { effectivePerKwh, speedSummary } from "../js/cardUi.js";
import { rateAtTime, rateAtElapsed } from "../js/calc.js";
import { parseNum } from "../js/ui.js";
import { CUSTOM_CAR_ID, activeMyCar, savedCarNumbers } from "../js/myCars.js";
import * as Units from "../js/units.js";

const REPO = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

// A commented-out import must not pull a module into the graph, and a
// commented-out list entry must not count as shipped. The line case spares a
// "://", which is the one place a protocol looks like a comment.
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

// Every import form this bundle-free build can use: bare side-effect imports,
// re-exports, either quote, dynamic import(), and paths into a subfolder. A
// form that escapes this leaves its module out of BOTH lists with nothing red.
const IMPORT_RE = /\b(?:import|from)\s*\(?\s*["'](\.{1,2}\/[^"']+\.js)["']/g;

// Walked rather than restated, so a module added anywhere is covered for free.
// Each specifier resolves against the file that imported it, not against js/.
function moduleGraph() {
  const entry = new URL("js/main.js", REPO);
  const seen = new Set([entry.href]);
  const queue = [entry];
  while (queue.length) {
    const from = queue.pop();
    for (const m of stripComments(readFileSync(from, "utf8")).matchAll(IMPORT_RE)) {
      const next = new URL(m[1], from);
      if (!seen.has(next.href)) {
        seen.add(next.href);
        queue.push(next);
      }
    }
  }
  return [...seen].map((href) => `./${href.slice(REPO.href.length)}`).sort();
}

// The string entries of a top-level array literal, read out of source.
function listedIn(src, name) {
  const start = src.indexOf(`const ${name} = [`);
  assert.notEqual(start, -1, `${name} moved or was renamed`);
  const end = src.indexOf("];", start);
  assert.notEqual(end, -1, `could not find the end of ${name}`);
  return [...stripComments(src.slice(start, end)).matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
}

const modulesIn = (listed) => listed.filter((u) => u.endsWith(".js")).sort();

test("the import scan covers every form an import can take", () => {
  // Guard on the guard: each of these slipped past the old pattern, and a
  // module reached only that way was in neither list with nothing going red.
  const forms = {
    "a named import": 'import { a } from "./plain.js";',
    "a side-effect import with no from clause": 'import "./sideEffect.js";',
    "a single-quoted specifier": "import x from './single.js';",
    "a dynamic import": 'const m = await import("./lazy.js");',
    "a path into a subfolder": 'import { a } from "./sub/deep.js";',
    "a re-export": 'export { b } from "./again.js";',
  };
  for (const [what, line] of Object.entries(forms)) {
    assert.equal([...line.matchAll(IMPORT_RE)].length, 1, `${what} is invisible to the import scan`);
  }
  const commented = stripComments('// import { a } from "./gone.js";');
  assert.deepEqual([...commented.matchAll(IMPORT_RE)], [], "a commented-out import still counts as real");
});

test("the import scan finds the whole module graph", () => {
  // Guard on the guard: a regex that stopped matching would pass everything below.
  const modules = moduleGraph();
  assert.ok(modules.length >= 12, `only ${modules.length} modules found: the import scan broke`);
  for (const expected of ["./js/main.js", "./js/myCars.js", "./js/dropdown.js"]) {
    assert.ok(modules.includes(expected), `${expected} missing from the scan`);
  }
});

// Column zero stands in for module scope: every function body in this build is indented.
function topLevelSegmenterLines(src) {
  return stripComments(src)
    .split("\n")
    .filter((l) => /^\S/.test(l) && l.includes("new Intl.Segmenter"));
}

// A Segmenter built at module scope is a blank page on an old engine, not a degraded feature.
test("no module builds an Intl.Segmenter at evaluation time", () => {
  // Guard on the guard: both shapes have to be told apart, or this passes everything.
  assert.equal(topLevelSegmenterLines("const G = new Intl.Segmenter();").length, 1);
  assert.equal(topLevelSegmenterLines("function f() {\n  return new Intl.Segmenter();\n}").length, 0);

  for (const rel of moduleGraph()) {
    assert.deepEqual(
      topLevelSegmenterLines(readFileSync(new URL(rel, REPO), "utf8")),
      [],
      `${rel} constructs an Intl.Segmenter at module scope: build it on first use behind a guard`,
    );
  }
});

const atCalls = (src) => stripComments(src).match(/\.at\(/g) ?? [];

// Array.prototype.at is Firefox 90 and Safari 15.4, both newer than this build
// supports. A missing method throws where it is CALLED, so unlike the Segmenter
// there is no scope that makes it safe and the ban is whole-file. The one use
// sat in the shared keydown handler AHEAD of that handler's own bail-out, so on
// an older engine every keystroke anywhere on the page threw, open menu or not.
test("no module calls Array.prototype.at", () => {
  // Guard on the guard: the dot is what tells the method from a name ending in it.
  assert.equal(atCalls("const d = [...openMenus].at(-1);").length, 1);
  assert.equal(atCalls("const n = items.concat(rest);").length, 0);
  assert.equal(atCalls("// index arithmetic, not .at(-1)").length, 0);

  for (const rel of moduleGraph()) {
    assert.deepEqual(
      atCalls(readFileSync(new URL(rel, REPO), "utf8")),
      [],
      `${rel} calls .at(), which throws on Safari < 15.4 and Firefox < 90: index from length instead`,
    );
  }
});

// A top-level function's body. Every function body in this build is indented,
// so a `}` in column zero is the end of one.
function bodyOf(src, name) {
  const s = stripComments(src);
  const start = s.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} moved or was renamed`);
  return s.slice(start, s.indexOf("\n}", start));
}

// The screenshot feature loads on its own. The service worker may serve one
// module from the network and another from an older release's cache, and an
// import the older file lacks fails the whole graph it is in, so a static
// import would let a stale copy stop the calculator, not just the feature.
test("main.js loads the screenshot feature on its own", () => {
  const src = stripComments(read("../js/main.js"));
  assert.doesNotMatch(
    src,
    /\bfrom\s*["']\.\/(?:shotImport|pricePreview|priceText|screenshotOcr|nearImport|stationPrice|consent|providers\/chargepoint)\.js["']/,
    "main.js imports a price feature statically, so a stale copy of it can stop the whole app loading",
  );
  assert.match(
    src,
    /import\(\s*["']\.\/shotImport\.js["']\s*\)[\s\S]{0,600}?\.catch\(/,
    "main.js must load shotImport.js with import() and catch a failure, so the calculator runs without it",
  );
});

// A charger's minimum or maximum, or a price it lists that isn't in the total,
// makes every "stop here" tip unsafe. render() must skip them.
test("the best-value and worth-limit tips are off while a limit or a missing price is known", () => {
  const body = bodyOf(stripComments(read("../js/main.js")), "render");
  assert.match(
    body,
    /const tip =\s*limits \|\| missingOpen\.length\s*\? null\s*: bestValueTip\(/,
    "render() offers a best-value tip even when the charger has a limit or a price not included",
  );
  assert.match(
    body,
    /worthLimitMin = !limits && !missingOpen\.length && /,
    "render() offers a worth-it limit even when the charger has a limit or a price not included",
  );
});

// An older cached cardUi.js ignores a charger's limits and would show a verdict
// the minimum overturns, so the feature only loads beside one that has them.
test("the screenshot feature loads only beside a result card that knows limits", () => {
  const src = stripComments(read("../js/main.js"));
  assert.match(
    src,
    /typeof Card\.limitBound === "function"\)\s*import\("\.\/shotImport\.js"\)/,
    "main.js loads the feature without checking cardUi.js can show its limits",
  );
});

// Logical assignment (??=, ||=, &&=) needs Safari 14; the app still starts on older phones.
test("no module uses logical assignment operators", () => {
  for (const file of moduleGraph()) {
    assert.doesNotMatch(
      stripComments(read(`../${file.replace(/^\.\//, "")}`)),
      /(?:\?\?|\|\||&&)=/,
      `${file} uses ??=, ||= or &&=, which older iPhones can't parse`,
    );
  }
});

// Text pasted on the page is offered to the link lookup before it is read as prices.
test("pasted text is offered to the link lookup before it is read as prices", () => {
  const body = bodyOf(stripComments(read("../js/shotImport.js")), "onPaste");
  assert.match(
    body,
    /if \(!offerText\(text\)\) \{\s*switchTo\("shot"\);\s*readText\(/,
    "a pasted ChargePoint link must reach the link lookup before the screenshot reader",
  );
});

// Starting one way of getting a price puts the other away first, before it takes its ticket.
test("each way of getting a price puts the others away before it starts", () => {
  const shot = stripComments(read("../js/shotImport.js"));
  assert.match(
    bodyOf(shot, "pick"),
    /^function pick\(\) \{\s*switchTo\("shot"\);\s*const ticket = takeTicket\(\)/,
    "Read a screenshot must close the nearby list before its ticket",
  );
  assert.match(shot, /onSwitch\("shot", putAway\)/, "Find nearby price must be able to close a screenshot's preview");
  const near = stripComments(read("../js/nearImport.js"));
  assert.match(
    bodyOf(near, "find"),
    /^function find\(\) \{\s*switchTo\("near"\);/,
    "Find nearby price must close a screenshot's preview first",
  );
  assert.match(
    bodyOf(near, "takeLink"),
    /switchTo\("near"\);\s*endNear\(\);/,
    "a pasted link must close a screenshot's preview",
  );
  assert.match(near, /onSwitch\("near", endNear\)/, "a screenshot must be able to close the nearby list");
});

// The nearby source loads only beside a preview that can ask its questions.
test("Find nearby price needs a preview that knows its questions", () => {
  const src = stripComments(read("../js/nearImport.js"));
  assert.match(
    src,
    /import \{[^}]*\bPREVIEW_FEATURES\b[^}]*\} from "\.\/pricePreview\.js"/,
    "an older cached preview must fail to load beside nearImport.js",
  );
  assert.match(
    stripComments(read("../js/shotImport.js")),
    /import \{[^}]*\bofferText\b[^}]*\} from "\.\/pricePreview\.js"/,
    "shotImport.js must need the preview that takes links",
  );
});

// NEARBY off hides only the Find button and its note; a pasted link still works.
test("the NEARBY switch hides Find only, and links still work", () => {
  const body = bodyOf(stripComments(read("../js/nearImport.js")), "initNearImport");
  assert.match(
    body,
    /\$\("nearFindBtn"\)\.hidden = !NEARBY;\s*\$\("nearFindNote"\)\.hidden = !NEARBY;/,
    "NEARBY must hide the Find button and its note together",
  );
  assert.ok(!/if \(!?NEARBY\)/.test(body), "nothing else may hang off NEARBY");
  assert.match(
    body,
    /takeText\(takeLink\);[\s\S]*addEventListener\("paste", onPaste, true\)/,
    "link lookups must be wired whatever NEARBY is",
  );
});

// Picking other units redraws an open nearby list, so its distances never show in the old units.
test("choosing units tells the nearby list, which redraws its distances", () => {
  assert.match(
    bodyOf(read("../js/main.js"), "chooseUnit"),
    /nearApi\?\.unitsChanged\?\.\(\);/,
    "chooseUnit must tell the nearby list, and survive a cached nearImport.js that can't redraw",
  );
  assert.match(
    bodyOf(read("../js/nearImport.js"), "initNearImport"),
    /unitsChanged\(\) \{\s*if \(shown && !\$\("nearList"\)\.hidden\) drawList\(\);/,
    "an open list must redraw in place, without taking focus from the units menu",
  );
  assert.match(
    stripComments(read("../js/main.js")),
    /units: \(\) => prefs\.units,/,
    "the nearby list must read the units chosen now, not the ones at load",
  );
});

// The preview builds buttons, never inputs, so the Charger tile holds only what New charger clears.
test("the preview and the nearby list build no input fields", () => {
  for (const file of ["../js/pricePreview.js", "../js/nearImport.js"]) {
    assert.doesNotMatch(
      stripComments(read(file)),
      /createElement\(\s*["']input["']/,
      `${file} must not build inputs inside the Charger tile`,
    );
  }
});

// Find nearby price loads on its own, beside a card that withholds a verdict for a missing price.
test("Find nearby price loads on its own, only beside a card that knows missing prices", () => {
  const src = stripComments(read("../js/main.js"));
  assert.match(
    src,
    /typeof Card\.missingCard === "function"\)\s*import\("\.\/nearImport\.js"\)[\s\S]{0,200}?\.catch\(/,
    "main.js must load nearImport.js dynamically, gated and with a catch",
  );
});

// Reset everything leaves no agreement to send a location, even when the feature didn't load.
test("Reset everything clears the location consent before the fresh start", () => {
  const body = bodyOf(stripComments(read("../js/main.js")), "resetEverything");
  const boot = body.search(/^\s*boot\(\);$/m);
  assert.ok(
    body.search(/nearApi\?\.reset\(\);/) >= 0 && body.search(/nearApi\?\.reset\(\);/) < boot,
    "Reset must end the nearby lookup before boot()",
  );
  assert.ok(
    body.search(/import\("\.\/consent\.js"\)\.then\(\(\{ clearAll \}\) => clearAll\(\)\)/) >= 0,
    "Reset must clear the consent even without nearImport.js",
  );
});

// Nothing about a lookup is counted: analytics fire only once a price is applied.
test("the nearby lookup sends no analytics of its own", () => {
  assert.doesNotMatch(
    stripComments(read("../js/nearImport.js")),
    /\btrack\(/,
    "nearImport.js must not count anything, before consent or after",
  );
});

// The Find button and its panel start hidden, and its errors are announced.
test("Find nearby price starts hidden and announces its errors", () => {
  const html = read("../index.html");
  assert.match(
    html,
    /<button[^>]*id="nearFindBtn"[^>]*hidden>/,
    "#nearFindBtn must start hidden until its module loads",
  );
  assert.match(html, /<div class="near" id="nearPanel" hidden>/, "#nearPanel must start hidden");
  assert.match(html, /id="nearError" role="alert"/, "a lookup error must be announced");
});

// Each way in says inside its own button what it covers, so the ChargePoint note can't land under Read a screenshot.
test("each way in names what it covers inside its own button", () => {
  const html = read("../index.html");
  const button = (id) => html.match(new RegExp(`<button[^>]*id="${id}"[\\s\\S]*?</button>`))?.[0] ?? "";
  assert.match(
    button("nearFindBtn"),
    /id="nearFindNote"[^>]*>ChargePoint &middot; US and Canada</,
    "Find nearby price must say it covers ChargePoint in the US and Canada",
  );
  assert.match(
    button("shotPickBtn"),
    /id="shotPickNote"[^>]*>Any charger app</,
    "Read a screenshot must say it reads any charger app",
  );
  assert.doesNotMatch(
    button("shotPickBtn"),
    /ChargePoint/,
    "Read a screenshot reads any network's app, so it must not name ChargePoint",
  );
  for (const [id, title, note] of [
    ["shotPickBtn", "shotPickTitle", "shotPickNote"],
    ["nearFindBtn", "nearFindTitle", "nearFindNote"],
  ]) {
    assert.match(
      button(id),
      new RegExp(`aria-labelledby="${title}" aria-describedby="${note}"`),
      `${id} must be named by its title alone and described by its second line, so a screen reader hears a short name`,
    );
  }
});

// The feature's block starts hidden, so a copy that fails to load leaves no dead button.
test("the screenshot block starts hidden until its module loads", () => {
  assert.match(
    read("../index.html"),
    /<div class="shot" id="shotImport" hidden>/,
    "#shotImport must start hidden in index.html",
  );
});

// Reset everything ends a filled price's undo and any open preview, as it does New charger's.
test("Reset everything drops the price undo and closes the preview", () => {
  const body = bodyOf(stripComments(read("../js/main.js")), "resetEverything");
  assert.match(body, /priceUndo = null;/, "after Reset, Undo would bring back the charger Reset cleared");
  assert.match(
    body,
    /pricePreviewApi\?\.reset\(\);/,
    "after Reset, a preview still open could fill the cleared charger",
  );
  assert.ok(
    body.search(/pricePreviewApi\?\.reset\(\);/) < body.search(/^\s*boot\(\);$/m),
    "the preview must end before boot() paints the fresh calculator",
  );
});

// main.js renders with an index.html cached from before #priceNote existed.
test("the result's price note is optional in the page", () => {
  const src = stripComments(read("../js/main.js"));
  assert.doesNotMatch(
    src,
    /\$\("priceNote"\)\./,
    "using #priceNote without checking it exists throws on an older cached page",
  );
});

const lookbehinds = (src) => stripComments(src).match(/\(\?<[=!]/g) ?? [];

// A regex lookbehind is Safari 16.4. Unlike a missing method it fails when the
// module is PARSED (a literal) or first run (new RegExp), and every module here
// is part of start-up, so one would stop the whole calculator loading on an
// older iPhone, not just the feature that used it.
test("no module uses a regex lookbehind", () => {
  // Guard on the guard: both kinds are caught, a named group is not.
  assert.equal(lookbehinds("const r = /(?<![A-Z])x/;").length, 1);
  assert.equal(lookbehinds("const r = new RegExp(`(?<=\\$)\\d`);").length, 1);
  assert.equal(lookbehinds("const r = /(?<year>\\d{4})/;").length, 0);

  for (const rel of moduleGraph()) {
    assert.deepEqual(
      lookbehinds(readFileSync(new URL(rel, REPO), "utf8")),
      [],
      `${rel} uses a regex lookbehind, which stops the app loading on Safari < 16.4: check the character before the match instead`,
    );
  }
});

// <dialog> is Firefox 98 and Safari 15.4. showModal() is only reached from a
// click, so a missing method costs one control rather than the page, but it
// cost it SILENTLY: no question asked, no car removed, no reason given. The
// feature test alone is not the fix, because bailing out is that same silence.
// The confirm is what keeps the control working, so both halves are pinned.
//
// Read as a GATE inside the function that asks, not as two substrings anywhere
// in the file. Unscoped, any unrelated window.confirm( in main.js stood in for
// this one, and a confirm whose answer was taken and then ignored counted as a
// working fallback.
function dialogFallback(src, asker, act) {
  const body = bodyOf(src, asker);
  if (!/typeof\s+\w+\.showModal\s*!==\s*["']function["']/.test(body)) return false;
  // The answer has to be SPENT: the act inside the yes branch, or after a
  // refusal that returns. A refusal that falls through is Cancel acting anyway.
  const asked = String.raw`window\.confirm\((?:[^()]|\([^()]*\))*\)`;
  if (new RegExp(String.raw`if\s*\(\s*${asked}\s*\)\s*(?:\{[^{}]*)?\b${act}\(\)`).test(body)) return true;
  const refused = new RegExp(String.raw`if\s*\(\s*!\s*${asked}\s*\)\s*(?:return\b|\{[^{}]*\breturn\s*;?\s*\})`).exec(
    body,
  );
  return refused !== null && body.includes(`${act}()`, refused.index + refused[0].length);
}

test("the remove and reset controls still work on engines without <dialog>", () => {
  const ask = (lines) => `function askRemoveCar() {\n${lines}\n}\n`;
  const removal = (src) => dialogFallback(src, "askRemoveCar", "removeActiveCar");

  // Guard on the guard: a bare call, and a feature test that bails rather than asks.
  assert.equal(removal(ask("  dlg.showModal();")), false);
  assert.equal(removal(ask('  if (typeof dlg.showModal !== "function") return;')), false);

  // One that ASKS and throws the answer away, which the old substring pair
  // passed: the question is drawn, "Keep it" is pressed, the car goes anyway.
  assert.equal(
    removal(ask('  if (typeof dlg.showModal !== "function") {\n    window.confirm(q);\n    removeActiveCar();\n  }')),
    false,
  );

  // And a confirm belonging to a different control, which is exactly what an
  // unscoped scan could not tell from this one.
  const elsewhere = "function resetEverything() {\n  if (window.confirm(q)) removeActiveCar();\n}\n";
  assert.equal(removal(elsewhere + ask('  if (typeof dlg.showModal !== "function") return;')), false);

  // Both gating shapes pass: the answer spent where it is taken, and the
  // refusal taken as an early return.
  const sound = ask(
    '  if (typeof dlg.showModal !== "function") {\n    if (!window.confirm(q)) return;\n    removeActiveCar();\n  }',
  );
  assert.equal(
    removal(ask('  if (typeof dlg.showModal !== "function") {\n    if (window.confirm(q)) removeActiveCar();\n  }')),
    true,
  );
  assert.equal(removal(sound), true);

  // A refusal that counts the "no" and falls through to the act, which is
  // Cancel resetting anyway: askReset's refusal block with its return dropped.
  const resetAsker = (refusal) =>
    `function askReset() {\n  if (typeof dlg.showModal !== "function") {\n${refusal}    resetEverything();\n    return;\n  }\n}\n`;
  const reset = (src) => dialogFallback(src, "askReset", "resetEverything");
  const kept = '      trackWhenReady("reset-kept");\n';
  assert.equal(reset(resetAsker(`    if (!window.confirm(q)) {\n${kept}    }\n`)), false);
  assert.equal(reset(resetAsker('    if (!window.confirm(q)) trackWhenReady("reset-kept");\n')), false);
  assert.equal(reset(resetAsker(`    if (!window.confirm(q)) {\n${kept}      return;\n    }\n`)), true);

  // And the asker named is the one read: a sound askRemoveCar must not vouch
  // for an askReset that has no fallback at all.
  const bare = "function askReset() {\n  dlg.showModal();\n}\n";
  assert.equal(dialogFallback(sound + bare, "askReset", "resetEverything"), false);

  const src = read("../js/main.js");
  for (const [asker, act] of [
    ["askRemoveCar", "removeActiveCar"],
    ["askReset", "resetEverything"],
  ]) {
    assert.equal(
      dialogFallback(src, asker, act),
      true,
      `${asker} reaches showModal() with no confirm gating ${act}(): below Firefox 98 / Safari 15.4 the control does nothing, or acts on Cancel`,
    );
  }
});

// --- Analytics --------------------------------------------------------------

// The first argument of every track() / trackWhenReady() call, read with a
// balanced scan so a nested call or a ${} cannot end the argument early. The
// two declarations in analytics.js are matched too, harmlessly: their parameter
// is a plain name like any other.
function trackArgs(src) {
  const s = stripComments(src);
  const args = [];
  for (const m of s.matchAll(/\b(?:track|trackWhenReady)\s*\(/g)) {
    const from = m.index + m[0].length;
    let depth = 1;
    let i = from;
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === "," && depth === 1) break;
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c) && --depth === 0) break;
    }
    args.push(s.slice(from, i).trim());
  }
  return args;
}

// A ternary BETWEEN LITERALS is safe and already used twice (the pricing mode
// and the verdict). A backtick or a + is the other thing entirely: the only
// reason to build a name rather than write one is to put a value in it, and the
// values in reach here are the user's car and the user's numbers.
const leakyTrackArgs = (src) => trackArgs(src).filter((a) => a.includes("`") || a.includes("+"));

test("source guard: no analytics event name is built out of user data", () => {
  // Guard on the guard: the two safe shapes have to pass and the two that leak
  // have to be caught, or this scan says nothing.
  assert.deepEqual(leakyTrackArgs('track("car-selected");'), []);
  assert.deepEqual(leakyTrackArgs('track(rateMode === "dur" ? "mode-by-duration" : "mode-flat");'), []);
  assert.deepEqual(leakyTrackArgs("track(`car-${name}`);"), ["`car-${name}`"]);
  assert.deepEqual(leakyTrackArgs('track("car-" + name);'), ['"car-" + name']);

  const calls = trackArgs(read("../js/main.js"));
  assert.ok(calls.length >= 15, `only ${calls.length} track calls found in main.js: the call scan broke`);

  for (const rel of moduleGraph()) {
    assert.deepEqual(
      leakyTrackArgs(readFileSync(new URL(rel, REPO), "utf8")),
      [],
      `${rel} builds an event name instead of writing one: the name is the whole of what GoatCounter is sent, so a car name inside it is a car name published`,
    );
  }
});

test("source guard: the switch a removal performs is not counted as a user switching cars", () => {
  // Guard on the guard: one sample proves both halves, that the scan sees
  // inside the function it names and that it stops at the end of it.
  const two = 'function a() {\n  const x = 1;\n}\nfunction b() {\n  t("cars-switched");\n}\n';
  assert.match(bodyOf(two, "b"), /cars-switched/, "the body scan cannot see the call it is looking for");
  assert.doesNotMatch(bodyOf(two, "a"), /cars-switched/, "the body scan runs past the end of the function it names");

  // switchToMyCar has three callers and one of them is removeActiveCar, landing
  // the user on the neighbouring car after a removal. That is the app choosing
  // a car, so the event lives at the two call sites a user actually reaches.
  assert.doesNotMatch(
    bodyOf(read("../js/main.js"), "switchToMyCar"),
    /cars-switched/,
    "cars-switched moved inside switchToMyCar, so every removal now reports a switch the user never made",
  );
});

test("source guard: the saved-cars and reset events are all still sent", () => {
  // A positive match, unlike the bans above, because here the literal IS the
  // metric: a renamed event is not a broken test, it is a series that stops in
  // GoatCounter and a new one that starts with no history. The reset pair is
  // read as a ratio, kept against reset, so losing either one loses both.
  const src = stripComments(read("../js/main.js"));
  const names = [
    "cars-added",
    "cars-second-added",
    "cars-copy-added",
    "cars-switched",
    "storage-refused",
    "reset-everything",
    "reset-kept",
  ];
  for (const name of names) {
    assert.ok(src.includes(`"${name}"`), `${name} is no longer sent from main.js, so its series stops in GoatCounter`);
  }
});

test("every listed asset resolves on disk", () => {
  // ASSETS feeds cache.addAll, which rejects the whole install on a single 404,
  // so one typo in a non-JS path silently turns offline mode off.
  const lists = {
    "service-worker.js ASSETS": listedIn(read("../service-worker.js"), "ASSETS"),
    "updateWatch.js REFRESH_FILES": listedIn(read("../js/updateWatch.js"), "REFRESH_FILES"),
  };
  for (const [name, paths] of Object.entries(lists)) {
    assert.ok(paths.length >= 12, `${name} came back with ${paths.length} entries: the list scan broke`);
    for (const p of paths) {
      assert.ok(existsSync(new URL(p, REPO)), `${name} lists ${p}, which is not in the repo`);
    }
  }
});

test("Refresh refetches every module main.js reaches", () => {
  const listed = listedIn(read("../js/updateWatch.js"), "REFRESH_FILES");
  assert.deepEqual(
    modulesIn(listed),
    moduleGraph(),
    "a module missing here means Refresh can rebuild the page from the browser's stale copy of it",
  );
});

test("the service worker caches every module main.js reaches", () => {
  const listed = listedIn(read("../service-worker.js"), "ASSETS");
  assert.deepEqual(
    modulesIn(listed),
    moduleGraph(),
    "a module missing here means a cold offline install stops on an import that resolves to nothing",
  );
});

// ASSETS alone carries the install shell: the navigation target, the PWA
// manifest and the icon. A reload refetches the page itself, and the other two
// never change what runs.
const SHELL_ONLY = ["./", "./manifest.json", "./icons/icon.svg"];

test("the two lists agree with each other about everything but the shell", () => {
  // Non-JS entries are pinned here or nowhere: the module graph cannot reach a
  // stylesheet or a dataset, so dropping one from either list went unnoticed.
  const refreshed = listedIn(read("../js/updateWatch.js"), "REFRESH_FILES");
  const cached = listedIn(read("../service-worker.js"), "ASSETS");
  assert.deepEqual(
    cached.filter((u) => !SHELL_ONLY.includes(u)).sort(),
    [...refreshed].sort(),
    "an asset is cached offline but not refetched by Refresh, or refetched but not cached",
  );
});

// setupUpdateWatch run against a stand-in page. `answers` is what version.json
// says on each check; a minute passes between checks so none is debounced.
function updateWatchOn(src, built, answers) {
  const toasts = [];
  const fetched = [];
  const page = { reloads: 0, resume: null };
  let clock = Date.parse("2026-12-03T12:00:00Z");
  let asked = 0;
  const node = () => ({
    children: [],
    disabled: false,
    on: {},
    setAttribute() {},
    append(...c) {
      this.children.push(...c);
    },
    remove() {},
    addEventListener(type, fn) {
      this.on[type] = fn;
    },
  });
  const lift = new Function(
    "liveCommit",
    "REFRESH_FILES",
    "UPDATE_CHECK_INTERVAL_MS",
    "document",
    "navigator",
    "window",
    "setInterval",
    "setTimeout",
    "fetch",
    "Date",
    `${bodyOf(src, "setupUpdateWatch")}\n}\nreturn setupUpdateWatch;`,
  );
  lift(
    async () => answers[Math.min(asked++, answers.length - 1)],
    ["./index.html", "./js/main.js"],
    60 * 60 * 1000,
    {
      visibilityState: "visible",
      createElement: node,
      body: { appendChild: (el) => toasts.push(el) },
      addEventListener: (type, fn) => {
        if (type === "visibilitychange") page.resume = fn;
      },
    },
    { onLine: true },
    {
      location: {
        reload: () => {
          page.reloads += 1;
        },
      },
    },
    () => {},
    () => {},
    (url, opts) => {
      fetched.push({ url, cache: opts?.cache });
      return Promise.resolve({ ok: true });
    },
    { now: () => clock },
  )(built);
  const settle = () => new Promise((r) => setImmediate(r));
  return {
    toasts,
    fetched,
    page,
    settle,
    async checkAgain() {
      clock += 61 * 1000;
      page.resume();
      await settle();
    },
    refreshButton: () => toasts[0]?.children.find((c) => c.className === "toast__action"),
  };
}

// A tab started from a cached copy of the last release is offered the new one
// on its very first check, not taught that the new one is what it runs.
test("a tab running an older release is offered the live one straight away", async () => {
  const tab = updateWatchOn(read("../js/updateWatch.js"), "aaa111", ["bbb222"]);
  await tab.settle();
  assert.equal(tab.toasts.length, 1, "a tab running aaa111 while bbb222 is live raised no refresh toast");
});

// The release the tab runs is not news, and the next one still is.
test("a tab running the live release stays quiet until the next one ships", async () => {
  const tab = updateWatchOn(read("../js/updateWatch.js"), "aaa111", ["aaa111", "bbb222"]);
  await tab.settle();
  assert.equal(tab.toasts.length, 0, "a tab offered the very release it is running");
  await tab.checkAgain();
  assert.equal(tab.toasts.length, 1, "a release shipped while the tab was open raised no refresh toast");
});

// An unstamped build (a local run) cannot know its commit, so the first answer
// still stands in for it.
test("an unstamped build takes its first answer as the release it runs", async () => {
  const tab = updateWatchOn(read("../js/updateWatch.js"), "dev", ["bbb222", "bbb222", "ccc333"]);
  await tab.settle();
  await tab.checkAgain();
  assert.equal(tab.toasts.length, 0, "an unstamped build offered the release it first read");
  await tab.checkAgain();
  assert.equal(tab.toasts.length, 1, "an unstamped build missed a release that shipped after it started");
});

// Refresh has to get past the browser's 10-minute copy of each file, or the
// reload rebuilds the old release and the toast comes straight back.
test("Refresh fetches every app file fresh before it reloads", async () => {
  const tab = updateWatchOn(read("../js/updateWatch.js"), "aaa111", ["bbb222"]);
  await tab.settle();
  tab.refreshButton().on.click();
  assert.deepEqual(
    tab.fetched,
    [
      { url: "./index.html", cache: "reload" },
      { url: "./js/main.js", cache: "reload" },
    ],
    "Refresh reloaded without fetching each app file past the browser's cached copy",
  );
  await tab.settle();
  assert.equal(tab.page.reloads, 1, "Refresh fetched the files but never reloaded the page");
});

// The deploy writes the commit into main.js with sed. A line that no longer
// matches would ship every release as "dev" and quietly bring the bug back.
test("the deploy stamps main.js with the commit it ships", { skip: process.platform === "win32" }, () => {
  const workflow = read("../.github/workflows/deploy.yml").split("\n");
  const at = workflow.findIndex((l) => l.includes("name: Stamp js/main.js with the commit SHA"));
  assert.notEqual(at, -1, "deploy.yml no longer has a step that stamps main.js");
  const runAt = workflow.findIndex((l, i) => i > at && l.trim() === "run: |");
  const indent = workflow[runAt + 1].match(/^ */)[0];
  const script = [];
  for (let i = runAt + 1; i < workflow.length && workflow[i].startsWith(indent); i++)
    script.push(workflow[i].slice(indent.length));
  const dir = mkdtempSync(path.join(tmpdir(), "sicc-stamp-"));
  try {
    mkdirSync(path.join(dir, "js"));
    const main = read("../js/main.js");
    writeFileSync(path.join(dir, "js", "main.js"), main);
    const sha = "0123456789abcdef0123456789abcdef01234567";
    execFileSync("bash", ["-e", "-c", script.join("\n")], {
      cwd: dir,
      env: { ...process.env, GITHUB_SHA: sha },
      stdio: "pipe",
    });
    const stamped = readFileSync(path.join(dir, "js", "main.js"), "utf8");
    assert.equal(
      stamped,
      main.replace('const BUILD_COMMIT = "dev";', `const BUILD_COMMIT = "${sha}";`),
      "the deploy step left main.js unstamped or changed more than its BUILD_COMMIT line",
    );
    assert.match(
      stripComments(main),
      /setupUpdateWatch\(BUILD_COMMIT\)/,
      "main.js no longer hands its stamped commit to the update watch",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// main.js's battery set-up run on stand-in page loads that share one device's
// storage. Each load starts from what the last one saved, as the page does,
// and `carsLoaded: false` is a load whose car list failed to download.
function batteryDevice(saved) {
  const src = read("../js/main.js");
  const store = new Map(Object.entries(saved).map(([k, v]) => [k, JSON.stringify(v)]));
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
  };
  const top = (name) => {
    const found = stripComments(src).match(new RegExp(`^(?:const|let) ${name}\\b.*$`, "m"));
    assert.ok(found, `${name} moved or was renamed`);
    return found[0];
  };
  const lift = new Function(
    "BATTERY",
    "localStorage",
    "getCar",
    "carsLoaded",
    [
      `let prefs = JSON.parse(localStorage.getItem("prefs"));`,
      `let myCars = carsLoaded ? JSON.parse(localStorage.getItem("cars")) : { v: 1, activeId: null, cars: [] };`,
      `let myCarsLive = carsLoaded;`,
      `const loadMyCars = () => JSON.parse(localStorage.getItem("cars"));`,
      `const saveMyCars = (s) => { localStorage.setItem("cars", JSON.stringify(s)); return { ok: true }; };`,
      `const savePrefs = (p) => localStorage.setItem("prefs", JSON.stringify(p));`,
      ...["BATTERY_FIX_KEY", "batteryLive", "batteryForDisplay", "batteryToCanonical"].map(top),
      ...["noteBatteriesOnArrival", "fixTypedBatteries", "batteryNoteTaken", "setUpBatteryBox"].map(
        (n) => `${bodyOf(src, n)}\n}`,
      ),
      `setUpBatteryBox();`,
      `return {`,
      `  box: () => Math.round(batteryForDisplay(prefs.batteryKwh) * 100) / 100,`,
      `  billed: () => prefs.batteryKwh,`,
      `  type(v) { prefs = { ...prefs, batteryKwh: batteryToCanonical(v) }; savePrefs(prefs); },`,
      `};`,
    ].join("\n"),
  );
  return { load: ({ carsLoaded }) => lift(Units, localStorage, () => null, carsLoaded) };
}

// Someone who typed 10 kWh for their own car before the box started converting.
const typedBeforeUpdate = () => ({
  prefs: { carId: CUSTOM_CAR_ID, batteryKwh: 10, carOverrides: {} },
  cars: { v: 1, activeId: null, cars: [] },
});

// A first load after the update that cannot fetch the car list still shows the battery size as it was typed.
test("a typed battery size shows as typed when the car list fails to load", () => {
  const device = batteryDevice(typedBeforeUpdate());
  assert.equal(
    device.load({ carsLoaded: false }).box(),
    10,
    "the box should not shrink the 10 its owner typed on a load without the car list",
  );
  assert.equal(device.load({ carsLoaded: true }).box(), 10, "the next load with the car list should still show 10");
});

// A size typed on that load is kept, not mistaken for the old number and converted again.
test("a battery size typed while the car list is missing survives the next load", () => {
  const device = batteryDevice(typedBeforeUpdate());
  device.load({ carsLoaded: false }).type(8.8);
  const next = device.load({ carsLoaded: true });
  assert.equal(next.box(), 8.8, "the 8.8 typed on the load without the car list should still be in the box");
  assert.ok(
    Math.abs(next.billed() - 10) < 1e-9,
    "and 8.8 kWh of battery should be billed as the 10 kWh a charger delivers for it",
  );
});

// Once the fix has run, a load without the car list converts like any other, so nothing typed there is fixed twice.
test("after the fix, a load without the car list still converts the battery size", () => {
  const device = batteryDevice(typedBeforeUpdate());
  device.load({ carsLoaded: true });
  const offline = device.load({ carsLoaded: false });
  assert.equal(offline.box(), 10, "the fixed number should still show as the 10 that was typed");
  offline.type(12);
  assert.equal(
    device.load({ carsLoaded: true }).box(),
    12,
    "a 12 typed after the fix should come back as 12, not with the loss added again",
  );
});

// An earlier build could note the saved numbers on a load without the car list; a size typed after that note must still be billed in full.
test("a battery size typed after an earlier build's note keeps its charging loss", () => {
  const device = batteryDevice({ ...typedBeforeUpdate(), "sicc.batteryfix.v1": { arrived: [[CUSTOM_CAR_ID, 10]] } });
  device.load({ carsLoaded: false }).type(9);
  const next = device.load({ carsLoaded: true });
  assert.equal(next.box(), 9, "the 9 typed after the note should still show as 9");
  assert.ok(
    Math.abs(next.billed() - 9 / 0.88) < 1e-9,
    "and 9 kWh of battery should be billed with the charging loss added, not as 9",
  );
});

// main.js's put-back for an emptied battery box, lifted with the real store
// helpers, on a device holding `prefs` and `cars`. The list has one car, "prius".
function emptiedBatteryBox({ prefs, cars = { v: 1, activeId: null, cars: [] } }) {
  const src = read("../js/main.js");
  const row = { id: "prius", mpg: 52, miPerKwh: 3.1, batteryKwh: 10.21 };
  const lift = new Function(
    "getCar",
    "CUSTOM_CAR_ID",
    "applyCarSelection",
    "savedCarNumbers",
    "activeMyCar",
    "prefs",
    "myCars",
    [
      `const batteryForDisplay = (v) => v;`,
      `let box = "";`,
      `const paint = (id, display) => { if (id === "batteryKwh") box = display; };`,
      `const render = () => {};`,
      ...["activeSavedCar", "carOwnBattery", "putBackCarBattery"].map((n) => `${bodyOf(src, n)}\n}`),
      `putBackCarBattery();`,
      `return { box, billed: prefs.batteryKwh };`,
    ].join("\n"),
  );
  const getCar = (id) => (id === row.id ? row : null);
  return lift(
    getCar,
    CUSTOM_CAR_ID,
    applyCarSelection,
    savedCarNumbers,
    activeMyCar,
    { carOverrides: {}, ...prefs, batteryKwh: NaN },
    cars,
  );
}

// A car from the list always has a battery size, so emptying its box brings the list's size back.
test("an emptied battery box on a car from the list gets the car's size back", () => {
  const after = emptiedBatteryBox({ prefs: { carId: "prius" } });
  assert.equal(after.box, 10.21, "the box should show the Prius's 10.21 again, not stay empty");
  assert.equal(after.billed, 10.21, "the charge should be sized with the Prius's 10.21, not with no kWh");
});

// A size the user gave the car earlier is the car's size to them, so that is what comes back.
test("an emptied battery box brings back the user's own size for the car", () => {
  const edited = emptiedBatteryBox({ prefs: { carId: "prius", carOverrides: { prius: { batteryKwh: 12 } } } });
  assert.equal(edited.box, 12, "the 12 the user set for this car should come back, not the list's 10.21");
  const saved = emptiedBatteryBox({
    prefs: { carId: "prius" },
    cars: { v: 1, activeId: "a", cars: [{ id: "a", carId: "prius", batteryKwh: 9 }] },
  });
  assert.equal(saved.box, 9, "the 9 saved with this car should come back, not the list's 10.21");
});

// My own car and a car the list no longer has have no size to fall back on, so their box stays empty.
test("an emptied battery box stays empty when there is no list size to bring back", () => {
  const own = emptiedBatteryBox({ prefs: { carId: CUSTOM_CAR_ID } });
  assert.equal(own.box, "", "My own car has no list size, so nothing should be made up for it");
  assert.ok(Number.isNaN(own.billed), "My own car's charge should stay unsized until a size is typed");
  const gone = emptiedBatteryBox({ prefs: { carId: "dropped-from-list" } });
  assert.equal(gone.box, "", "a car the list no longer has should not get another car's size");
});

// The 1 to 2 transition, not the "has two cars" state. A range re-fires on
// every later add, so the count only ever rises and real adoption cannot be
// told from accumulated state after the fact. One character is the whole
// difference, and the presence guard above cannot see it.
const secondCarLine = (src) =>
  bodyOf(src, "addCurrentCar")
    .split("\n")
    .find((l) => l.includes("cars-second-added")) ?? "";

test("source guard: the second-car event counts the act, not the state", () => {
  // Guard on the guard: the two spellings have to be told apart, or this passes
  // the one case it exists to catch.
  const wrap = (cond) => `function addCurrentCar() {\n  if (next.cars.length ${cond}) t("cars-second-added");\n}\n`;
  assert.match(secondCarLine(wrap("=== 2")), /===\s*2/);
  assert.doesNotMatch(secondCarLine(wrap(">= 2")), /===\s*2/);

  const line = secondCarLine(read("../js/main.js"));
  assert.notEqual(line, "", "cars-second-added left addCurrentCar");
  assert.match(
    line,
    /===\s*2/,
    "cars-second-added is hung on a range rather than the 1 to 2 transition, so it re-fires on every later add and the series stops meaning what it says",
  );
});

// Below Firefox 98 and Safari 15.4 a <dialog> is an unknown INLINE element, so
// it never picks up the UA stylesheet's display:none and the question and both
// its buttons are drawn down the page at all times. Hung off [open], which
// showModal sets and close removes, so an engine that HAS <dialog> reads back
// exactly what the UA already applied. A blanket rule would outrank that UA one
// and hide the modal while it is open, so the shape is pinned and not just the
// property.
const hidesClosedDialog = (css) =>
  /dialog:not\(\[open\]\)\s*\{[^}]*display:\s*none/.test(stripComments(css).replace(/\s+/g, " "));

test("source guard: a closed dialog is hidden even where <dialog> is unknown", () => {
  // Guard on the guard: the conditional form passes, the blanket form and the
  // class selector do not.
  assert.equal(hidesClosedDialog("dialog:not([open]) { display: none; }"), true);
  assert.equal(hidesClosedDialog("dialog { display: none; }"), false);
  assert.equal(hidesClosedDialog(".dialog { border: none; }"), false);

  assert.equal(
    hidesClosedDialog(read("../css/styles.css")),
    true,
    "the remove question and both its buttons are drawn permanently down the page on every pre-2022 Safari and Firefox",
  );
});

// --- The card with a charger price but no gas price -------------------------
//
// These rules used to be scanned here because render() built the card inline
// and nothing could import it. They now live in cardFor(), which returns the
// card as a value, so test/cardUi.test.mjs runs them instead of reading them:
// the priced case and its gate, both halves of its detail line, the verdict
// colour, the nudge, and the bare fallback. Scanning render() for them now
// only pins where the code sits, which is the thing that just moved.
//
// The same goes for the two detail lines sharing one inclusion note. cardFor
// takes a single inclNote and interpolates it in both places, so they cannot
// word it differently without a caller passing two, and both interpolations
// are asserted on in cardUi.test.mjs.

// --- One clock read per render ----------------------------------------------

// Every nowMinutes() call inside render(). Two of them can land either side of
// a minute boundary, pricing the charge from 8:59 PM while the time-of-day note
// reasons about 9:00 PM. cardFor's `now` argument is covered by import in
// cardUi.test.mjs; what is left over, and only expressible as a scan, is that
// render hands the SAME instant to the rate schedule and to the card.
// Not testable by import: render() is in main.js, which touches the DOM at load.
const clockReadsInRender = (src) => bodyOf(src, "render").match(/nowMinutes\(\)/g) ?? [];

test("source guard: render() reads the clock once", () => {
  // Guard on the guard: the hoisted shape and the two-read shape have to be
  // told apart, or this passes the one case it exists to catch.
  const wrap = (lines) => `function render() {\n${lines}\n}\n`;
  assert.equal(clockReadsInRender(wrap("  const nowMin = nowMinutes();\n  use(nowMin, nowMin);")).length, 1);
  assert.equal(clockReadsInRender(wrap("  const nowMin = nowMinutes();\n  use(nowMin, nowMinutes());")).length, 2);

  assert.equal(
    clockReadsInRender(read("../js/main.js")).length,
    1,
    "render() reads the wall clock more than once, so one render can price the charge against one minute while the time-of-day note talks about the next",
  );
});

// --- A time-of-day card follows the clock -----------------------------------

// A Time of day card judged the minute it was drawn until the next keystroke,
// so a rate rise at 4 PM went unseen on a page left open. Not testable by
// import (render() is in main.js, which touches the DOM at load), so what is
// pinned is that every render arms the next minute's redraw, coming back to the
// page redraws, and that redraw is the one render that writes nothing: prefs
// is one blob per tab, and an idle tab saving it every minute would undo
// another tab's changes.
test("source guard: a time-of-day card is redrawn as the clock moves, and that redraw saves nothing", () => {
  const src = read("../js/main.js");
  const render = bodyOf(src, "render");
  assert.match(render, /\n  followClock\(\);$/, "render() no longer arms the next minute's redraw last");
  assert.match(
    render,
    /persistFrom\(m, !clockRedraw\)/,
    "the clock's redraw saves prefs, overwriting other tabs every minute",
  );
  const redraw = bodyOf(src, "redrawIfClockMoved");
  assert.match(
    redraw,
    /clockRedraw = true;\s*try \{\s*render\(\);\s*\} finally \{\s*clockRedraw = false;\s*\}/,
    "the clock's redraw is not marked, or the mark can outlive it",
  );
  assert.match(
    bodyOf(src, "followClock"),
    /rateMode !== "tod" \|\| document\.hidden\) return;/,
    "the minute check runs outside Time of day or on a hidden page",
  );
  assert.match(
    stripComments(src),
    /addEventListener\("visibilitychange", redrawIfClockMoved\)/,
    "coming back to the page does not catch the card up",
  );
});

// --- New charger ------------------------------------------------------------
//
// storage.test.mjs runs the rule for what it clears. What is left is in
// main.js, so it can only be read: the clear and the undo keep to the charger,
// the undo hands back the row nodes the clear took, and both are counted.

// main.js's top-level functions, each with the ones its body names. Named
// rather than called, so a function handed over as a callback
// (requestAnimationFrame(boot)) is an edge too. Only declarations are nodes,
// which is how main.js writes its functions.
function callGraph(src) {
  const s = stripComments(src);
  const names = [...s.matchAll(/^(?:async\s+)?function\s+(\w+)\s*\(/gm)].map((m) => m[1]);
  const named = names.map((n) => [n, new RegExp(`\\b${n}\\b`)]);
  return new Map(
    names.map((name) => {
      const body = bodyOf(s, name);
      return [name, named.filter(([n, re]) => n !== name && re.test(body)).map(([n]) => n)];
    }),
  );
}

function reaches(src, from, to) {
  const graph = callGraph(src);
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    for (const next of graph.get(queue.pop()) ?? []) {
      if (next === to) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

test("source guard: New charger's clear and its undo never reach boot()", () => {
  // Guard on the guard: a direct call, a call one helper down and boot handed
  // over as a callback are all caught. boot reaching the undo's helpers is not
  // the undo reaching boot, and a comment is not a call.
  const undo = (lines) => `function undoNewCharger() {\n${lines}\n}\n`;
  const rest = "function render() {\n  paint();\n}\nfunction boot() {\n  render();\n}\n";
  assert.equal(reaches(undo("  boot();") + rest, "undoNewCharger", "boot"), true);
  assert.equal(
    reaches(`${undo("  repaint();")}function repaint() {\n  boot();\n}\n${rest}`, "undoNewCharger", "boot"),
    true,
  );
  assert.equal(reaches(undo("  requestAnimationFrame(boot);") + rest, "undoNewCharger", "boot"), true);
  assert.equal(
    reaches(undo("  // not boot(), which redraws the car tile\n  render();") + rest, "undoNewCharger", "boot"),
    false,
  );

  const src = read("../js/main.js");
  for (const from of ["newCharger", "undoNewCharger"]) {
    assert.equal(
      reaches(src, from, "boot"),
      false,
      `${from} reaches boot(), so clearing or restoring the charger also rewrites the car tile and every field from prefs, not just the charger's`,
    );
  }
});

// The clear takes the rows as nodes and the undo puts those same nodes back.
// A clone, or markup written back, is a new row without the listener its
// min/hr picker wired to its button: it looks right and does nothing.
const ROW_CLONES = /\b(?:cloneNode|importNode)\b/;
const ROW_MARKUP = /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/;

function handsBackSameRows(src) {
  const clear = bodyOf(src, "clearChargerInputs");
  const undo = bodyOf(src, "undoNewCharger");
  if (ROW_CLONES.test(clear) || ROW_CLONES.test(undo) || ROW_MARKUP.test(undo)) return false;
  return (
    /\[\s*\.\.\.\s*\$\(\s*\w+\s*\)\.children\s*\]/.test(clear) &&
    /\.(?:replaceChildren|append)\(\s*\.\.\.\s*[\w$.]+\.rows\b/.test(undo)
  );
}

test("source guard: New charger's undo re-attaches the rows its clear took", () => {
  // Guard on the guard: the shipped shape passes either way it can put nodes
  // back, and each way of getting a copy instead fails.
  const pair = (clear, undo) =>
    `function clearChargerInputs() {\n${clear}\n}\nfunction undoNewCharger() {\n${undo}\n}\n`;
  const take = "  const rows = IDS.map((id) => [...$(id).children]);";
  const giveBack = "  IDS.forEach((id, i) => $(id).replaceChildren(...taken.rows[i]));";
  assert.equal(handsBackSameRows(pair(take, giveBack)), true);
  assert.equal(handsBackSameRows(pair(take, "  IDS.forEach((id, i) => $(id).append(...taken.rows[i]));")), true);
  const bad = {
    "clones taken at the clear": [
      "  const rows = IDS.map((id) => [...$(id).children].map((r) => r.cloneNode(true)));",
      giveBack,
    ],
    "clones put back at the undo": [
      take,
      "  IDS.forEach((id, i) => $(id).replaceChildren(...taken.rows[i].map((r) => r.cloneNode(true))));",
    ],
    "markup taken and written back": [
      "  const rows = IDS.map((id) => $(id).innerHTML);",
      "  IDS.forEach((id, i) => { $(id).innerHTML = taken.rows[i]; });",
    ],
    "the nodes taken, their markup written back": [
      take,
      '  IDS.forEach((id, i) => { $(id).innerHTML = taken.rows[i].map((r) => r.outerHTML).join(""); });',
    ],
    "rows rebuilt by their builders": [take, "  for (const r of taken.tou) addTouRow(cur, r.time, r.rate);"],
  };
  for (const [what, [clear, undo]] of Object.entries(bad)) {
    assert.equal(handsBackSameRows(pair(clear, undo)), false, `${what}, and the guard passed it`);
  }

  assert.equal(
    handsBackSameRows(read("../js/main.js")),
    true,
    "New charger's undo no longer puts back the row nodes its clear took, so a restored row's min/hr picker can come back dead",
  );
});

// Each event from the act it names. A literal anywhere in the file would pass
// a "charger-cleared" sent from the undo, which counts every undo as a clear.
const sentBy = (src, name) => trackArgs(bodyOf(src, name));

test("source guard: New charger's clear and its undo are still counted", () => {
  // Guard on the guard: the scan sees the call in the function it names and
  // not in the one after it.
  const two =
    'function newCharger() {\n  trackWhenReady("charger-cleared");\n}\nfunction undoNewCharger() {\n  render();\n}\n';
  assert.deepEqual(sentBy(two, "newCharger"), ['"charger-cleared"']);
  assert.deepEqual(sentBy(two, "undoNewCharger"), []);

  const src = read("../js/main.js");
  for (const [name, event] of [
    ["newCharger", "charger-cleared"],
    ["undoNewCharger", "charger-clear-undone"],
  ]) {
    assert.ok(
      sentBy(src, name).includes(`"${event}"`),
      `${name} no longer sends ${event}, so its series stops in GoatCounter`,
    );
  }
});

// The footer Reset clears the charger with New charger's clear and none of its
// own, so a charger input added to clearChargerInputs is reset too. Watching
// for the old inline clear coming back. The call is a statement of its own
// (two spaces in, as every body here is), ahead of the boot() that paints it,
// and so is the drop of an undo still on offer, or a stale Undo outlives Reset.
const CHARGER_STATE = /\b(?:rateMode|chargeCapMin|capTouched|CHARGER_ROW_IDS|touRows|durRows|timeFeeRows|taxRows)\b/;

function resetUsesChargerClear(src) {
  const body = bodyOf(src, "resetEverything");
  if (CHARGER_STATE.test(body)) return false;
  const clear = body.search(/^  clearChargerInputs\(\);$/m);
  const drop = body.search(/^  dropChargerUndo\(\);$/m);
  const boot = body.search(/^  boot\(\);$/m);
  return clear !== -1 && drop !== -1 && boot !== -1 && clear < boot && drop < boot;
}

test("source guard: the footer Reset clears the charger with New charger's clear", () => {
  // Guard on the guard: the shipped shape passes, and each way back to a
  // second clear, or to a clear that does not always run in time, fails, and
  // so does an undo dropped late or never.
  const reset = (lines) => `function resetEverything() {\n  prefs = resetPrefs();\n${lines}\n}\n`;
  const tail = "  dropChargerUndo();\n  boot();";
  assert.equal(resetUsesChargerClear(reset(`  clearChargerInputs();\n${tail}`)), true);
  const bad = {
    "the old inline clear": `  rateMode = "flat";\n  chargeCapMin = null;\n  capTouched = false;\n  $("touRows").innerHTML = "";\n${tail}`,
    "a row cleared beside the shared clear": `  clearChargerInputs();\n  $("taxRows").innerHTML = "";\n${tail}`,
    "the clear after boot(), which paints nothing": `${tail}\n  clearChargerInputs();`,
    "the clear only sometimes": `  if (hadCharger) clearChargerInputs();\n${tail}`,
    "no clear at all": tail,
    "the undo dropped after boot()": "  clearChargerInputs();\n  boot();\n  dropChargerUndo();",
    "the undo never dropped": "  clearChargerInputs();\n  boot();",
  };
  for (const [what, lines] of Object.entries(bad)) {
    assert.equal(resetUsesChargerClear(reset(lines)), false, `${what}, and the guard passed it`);
  }

  assert.equal(
    resetUsesChargerClear(read("../js/main.js")),
    true,
    "the footer Reset no longer runs clearChargerInputs() and dropChargerUndo() ahead of boot(), so a charger input added to New charger's clear, or New charger's Undo, can outlive a Reset",
  );
});

// --- New charger: what a token-keeping mutation got past --------------------
//
// Each promise below broke under one mutation that kept every token, with the
// suite green. So each guard reads whole statements, two spaces in: a condition
// wrapped round one, or its right-hand side rewritten, fails like a deletion.

// The link shows while the charger holds something, and that something ends
// the undo. Inverted, the clear's own render() drops the undo it just took, so
// Undo is drawn and does nothing.
function offersNewChargerRightWayRound(src) {
  const body = bodyOf(src, "offerNewCharger");
  return (
    /^  const hasInput =\s*hasChargerInput\(/m.test(body) &&
    /^  \$\("newChargerBtn"\)\.hidden = !hasInput;$/m.test(body) &&
    /^  if \(hasInput\) dropChargerUndo\(\);$/m.test(body) &&
    (body.match(/\bdropChargerUndo\(/g) ?? []).length === 1
  );
}

test("source guard: New charger's link and undo follow the charger the right way round", () => {
  // Guard on the guard: the shipped shape passes, and each half inverted,
  // loosened or doubled fails.
  const offer = (lines) => `function offerNewCharger() {\n${lines.join("\n")}\n}\n`;
  const has = "  const hasInput = hasChargerInput(prefs, { rows: chargerRowValues(), capTouched });";
  const link = '  $("newChargerBtn").hidden = !hasInput;';
  const drop = "  if (hasInput) dropChargerUndo();";
  assert.equal(offersNewChargerRightWayRound(offer([has, link, drop])), true);
  const bad = {
    "the undo dropped on an empty charger": [has, link, "  if (!hasInput) dropChargerUndo();"],
    "the undo dropped on every render": [has, link, "  dropChargerUndo();"],
    "a drop on every render beside the gated one": [has, link, drop, "  dropChargerUndo();"],
    "the link shown on an empty charger": [has, '  $("newChargerBtn").hidden = hasInput;', drop],
    "both halves read off an inverted test": [has.replace("= hasChargerInput", "= !hasChargerInput"), link, drop],
  };
  for (const [what, lines] of Object.entries(bad)) {
    assert.equal(offersNewChargerRightWayRound(offer(lines)), false, `${what}, and the guard passed it`);
  }

  assert.equal(
    offersNewChargerRightWayRound(read("../js/main.js")),
    true,
    "offerNewCharger no longer hides the link on !hasInput and drops the undo on hasInput, so the clear's own render() kills its Undo, or the link sits on a blank form",
  );
});

// A row counts by what is typed in it, not by being there: Time of day and By
// duration open on two blank rows, and counted as nodes those alone offered New
// charger (Baadal, 2026-10-05). Run, not scanned: chargerRowValues() and
// offerNewCharger() are lifted out of main.js and run with storage.js's rule
// and ui.js's parseNum against stand-in rows, a leading control and a value
// field each, classed as editorRows.js builds them.
const field = (classes, value) => ({ classes: classes.split(" "), value });
const standInRow = (...fields) => ({
  querySelector(sel) {
    const wanted = sel.split(",").map((s) => s.trim());
    return fields.find((f) => f.classes.some((c) => wanted.includes(`.${c}`))) ?? null;
  },
});
const ROW = {
  tou: (time, rate = "") => standInRow(field("tou-time", time), field("tou-rate", rate)),
  dur: (after, rate = "") => standInRow(field("dur-min", after), field("dur-rate", rate)),
  fee: (after, perHour = "") => standInRow(field("dur-min tf-start", after), field("tf-rate", perHour)),
  tax: (name, pct = "") => standInRow(field("tax-label", name), field("tax-pct", pct)),
};

// Each case: the rows on the page, what else is entered, and whether the pill
// shows and a pending undo goes.
const OFFERS = [
  ["Time of day's two starter rows", { touRows: [ROW.tou("00:00"), ROW.tou("16:00")] }, {}, false],
  ["By duration's two starter rows", { durRows: [ROW.dur("0"), ROW.dur("60")] }, {}, false],
  [
    "starts moved on rows with no price",
    { touRows: [ROW.tou("05:30")], durRows: [ROW.dur("90")], timeFeeRows: [ROW.fee("2")] },
    {},
    false,
  ],
  ["a tax row with a name and no percentage", { taxRows: [ROW.tax("City tax")] }, {}, false],
  ["a price in a starter row", { touRows: [ROW.tou("00:00", "0.25"), ROW.tou("16:00")] }, {}, true],
  ["a 0 typed as a time fee", { timeFeeRows: [ROW.fee("0", "0")] }, {}, true],
  ["a 0 typed as a tax percentage", { taxRows: [ROW.tax("", "0")] }, {}, true],
  ["a dragged Charge for over blank rows", { durRows: [ROW.dur("0"), ROW.dur("60")] }, { capTouched: true }, true],
  [
    "a flat rate typed before Time of day",
    { touRows: [ROW.tou("00:00"), ROW.tou("16:00")] },
    { prefs: { yourRate: 0.3 } },
    true,
  ],
];

function offerOn(src, rows, { prefs = {}, capTouched = false }, startShown) {
  const btn = { hidden: !startShown };
  const $ = (id) => (id === "newChargerBtn" ? btn : { children: rows[id] ?? [] });
  let drops = 0;
  const lift = new Function(
    "$",
    "CHARGER_ROW_IDS",
    "parseNum",
    "hasChargerInput",
    "prefs",
    "capTouched",
    "dropChargerUndo",
    `${bodyOf(src, "chargerRowValues")}\n}\n${bodyOf(src, "offerNewCharger")}\n}\nreturn offerNewCharger;`,
  );
  const editors = ["touRows", "durRows", "timeFeeRows", "taxRows"];
  lift($, editors, parseNum, hasChargerInput, { ...defaultPrefs(), ...prefs }, capTouched, () => {
    drops += 1;
  })();
  return { shown: !btn.hidden, dropsUndo: drops > 0 };
}

// The cases where the pill, or the undo, does not follow what was typed.
function wrongOffers(src) {
  return OFFERS.filter(([, rows, rest, want]) => {
    try {
      const got = offerOn(src, rows, rest, !want);
      return got.shown !== want || got.dropsUndo !== want;
    } catch {
      return true;
    }
  }).map(([what]) => what);
}

test("source guard: New charger counts a row by what is typed in it, not by its being there", () => {
  // Guard on the guard: the shipped pair passes, and each way back to counting
  // rows, or to reading the wrong field, gets some case wrong.
  const SEL = ".tou-rate, .dur-rate, .tf-rate, .tax-pct";
  const values = (sel = SEL, tail = "") =>
    `function chargerRowValues() {\n  return CHARGER_ROW_IDS.flatMap((id) => [...$(id).children])\n    .map((row) => parseNum(row.querySelector("${sel}").value))${tail};\n}\n`;
  const offer = (args) =>
    `function offerNewCharger() {\n  const hasInput = hasChargerInput(prefs, { ${args} });\n  $("newChargerBtn").hidden = !hasInput;\n  if (hasInput) dropChargerUndo();\n}\n`;
  const shipped = "rows: chargerRowValues(), capTouched";
  assert.deepEqual(wrongOffers(values() + offer(shipped)), []);
  const bad = {
    "the rows counted as nodes, as before":
      values() + offer("rows: CHARGER_ROW_IDS.reduce((n, id) => n + $(id).children.length, 0), capTouched"),
    "every row read as a typed 0": values() + offer("rows: chargerRowValues().map(() => 0), capTouched"),
    "a blank read as 0": values(SEL, ".map((v) => v || 0)") + offer(shipped),
    "a row's start read for its price": values(".tou-time, .dur-min, .tax-label") + offer(shipped),
    "a typed 0 dropped, as the pricing readers drop it": values(SEL, ".filter((v) => v > 0)") + offer(shipped),
    "the dragged Charge for left out": values() + offer("rows: chargerRowValues()"),
  };
  for (const [what, src] of Object.entries(bad)) {
    assert.notDeepEqual(wrongOffers(src), [], `${what}, and the guard passed it`);
  }

  assert.deepEqual(
    wrongOffers(read("../js/main.js")),
    [],
    "offerNewCharger no longer judges each row by the price, rate or percentage typed in it, so a bare switch to Time of day or By duration offers New charger again and drops a pending Undo, or a typed price does not offer it",
  );
});

// A clear leaves the charger that storage.test.mjs's NOTHING_ELSE takes a fresh
// one to be. A kept capTouched is charger input: the link stays up and the
// clear's own render() drops its Undo.
const CLEARED_CHARGER = {
  "every row container emptied": /^  for \(const (\w+) of CHARGER_ROW_IDS\) \$\(\1\)\.replaceChildren\(\);$/m,
  "the prefs half cleared": /^  prefs = clearCharger\(prefs\);$/m,
  "flat mode": /^  rateMode = "flat";$/m,
  "no cap": /^  chargeCapMin = null;$/m,
  "no dragged Charge for": /^  capTouched = false;$/m,
};

const unclearedByNewCharger = (src) => {
  const body = bodyOf(src, "clearChargerInputs");
  return Object.keys(CLEARED_CHARGER).filter((what) => !CLEARED_CHARGER[what].test(body));
};

test("source guard: New charger's clear leaves the charger a fresh one is", () => {
  // Guard on the guard: the shipped body passes, each statement missing fails,
  // and so does each rewrite that keeps the tokens but not the value.
  const shipped = {
    "every row container emptied": "  for (const id of CHARGER_ROW_IDS) $(id).replaceChildren();",
    "the prefs half cleared": "  prefs = clearCharger(prefs);",
    "flat mode": '  rateMode = "flat";',
    "no cap": "  chargeCapMin = null;",
    "no dragged Charge for": "  capTouched = false;",
  };
  const clear = (lines) => `function clearChargerInputs() {\n${Object.values(lines).join("\n")}\n  return taken;\n}\n`;
  assert.deepEqual(unclearedByNewCharger(clear(shipped)), []);
  for (const what of Object.keys(shipped)) {
    const { [what]: gone, ...rest } = shipped;
    assert.deepEqual(unclearedByNewCharger(clear(rest)), [what], `${gone.trim()} missing, and the guard passed it`);
  }
  const rewrites = [
    ["no dragged Charge for", "  capTouched = capTouched || false;"],
    ["no dragged Charge for", "  capTouched = false || capTouched;"],
    ["no cap", "  if (capTouched) chargeCapMin = null;"],
    ["every row container emptied", "  for (const id of CHARGER_ROW_IDS.slice(1)) $(id).replaceChildren();"],
    ["every row container emptied", '  for (const id of CHARGER_ROW_IDS) $("touRows").replaceChildren();'],
  ];
  for (const [what, line] of rewrites) {
    assert.deepEqual(
      unclearedByNewCharger(clear({ ...shipped, [what]: line })),
      [what],
      `${line.trim()} passed as ${what}`,
    );
  }

  assert.deepEqual(
    unclearedByNewCharger(read("../js/main.js")),
    [],
    "clearChargerInputs no longer leaves the charger storage.test.mjs's NOTHING_ELSE takes a fresh one to be, so a cleared charger still holds input: the link stays up and the clear's own render() drops its Undo",
  );
});

// The rows are every editor's rows on the page, read off index.html, and the
// list is a bare literal so nothing hung off it can drop one. A dropped taxRows
// keeps marking up the new charger's cost, uncounted, so nothing offers to clear it.
function chargerRowIdsIn(src) {
  const decl = stripComments(src).match(/^const CHARGER_ROW_IDS = \[([^\]]*)\];$/m);
  return decl ? [...decl[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]).sort() : null;
}

const rowContainersIn = (html) =>
  [...html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/\sid="(\w+Rows)"/g)].map((m) => m[1]).sort();

test("source guard: New charger clears the rows of every editor on the page", () => {
  // Guard on the guard: the list reads back only as a bare literal, a
  // commented-out container is not on the page, and one missing and one extra
  // are each told apart from the same set.
  const page =
    '<div id="touRows"></div>\n<!-- <div id="oldRows"></div> -->\n<div id="taxRows"></div>\n<p id="taxNote"></p>';
  const both = ["taxRows", "touRows"];
  assert.deepEqual(rowContainersIn(page), both);
  assert.deepEqual(chargerRowIdsIn('const CHARGER_ROW_IDS = ["touRows", "taxRows"];\n'), both);
  assert.equal(
    chargerRowIdsIn('const CHARGER_ROW_IDS = ["touRows", "taxRows"].filter((id) => id !== "taxRows");\n'),
    null,
  );
  assert.notDeepEqual(chargerRowIdsIn('const CHARGER_ROW_IDS = ["touRows"];\n'), both);
  assert.notDeepEqual(chargerRowIdsIn('const CHARGER_ROW_IDS = ["touRows", "taxRows", "oldRows"];\n'), both);

  const containers = rowContainersIn(read("../index.html"));
  assert.ok(
    containers.length >= 4,
    `only ${containers.length} row containers found in index.html: the page scan broke`,
  );
  assert.deepEqual(
    chargerRowIdsIn(read("../js/main.js")),
    containers,
    "CHARGER_ROW_IDS is not a bare literal naming exactly the editors' row containers in index.html, so New charger can leave an old charger's rows pricing the new one, with nothing offering to clear them",
  );
});

// Skipped, or gated on the mode the clear just set, applyRateMode() leaves
// Energy rate hidden under a flat radio after a clear from time of day or by
// duration, and that is the field the clear focuses for the new price.
const NEW_CHARGER_STEPS = [
  /^  chargerUndo = clearChargerInputs\(\);$/m,
  /^  applyRateMode\(\);$/m,
  /^  paintChargerFields\(\);$/m,
  /^  render\(\);$/m,
];

function newChargerRunsInOrder(src) {
  const body = bodyOf(src, "newCharger");
  const at = NEW_CHARGER_STEPS.map((re) => body.search(re));
  return at.every((i, n) => i !== -1 && (n === 0 || at[n - 1] < i));
}

test("source guard: New charger clears, then applies the mode, then paints", () => {
  // Guard on the guard: the shipped order passes; each step missing, the mode
  // applied only off flat, render() ahead of applyRateMode() and a clear whose
  // snapshot is thrown away each fail.
  const steps = [
    "  chargerUndo = clearChargerInputs();",
    "  applyRateMode();",
    "  paintChargerFields();",
    "  render();",
  ];
  const fresh = (lines) => `function newCharger() {\n${lines.join("\n")}\n  $("yourRate").focus();\n}\n`;
  assert.equal(newChargerRunsInOrder(fresh(steps)), true);
  for (const step of steps) {
    assert.equal(
      newChargerRunsInOrder(fresh(steps.filter((s) => s !== step))),
      false,
      `${step.trim()} missing, and the guard passed it`,
    );
  }
  const [clear, mode, fields, card] = steps;
  const bad = {
    "the mode applied only off flat": [clear, '  if (rateMode !== "flat") applyRateMode();', fields, card],
    "applyRateMode() after render()": [clear, fields, card, mode],
    "the snapshot thrown away": ["  clearChargerInputs();", mode, fields, card],
  };
  for (const [what, lines] of Object.entries(bad)) {
    assert.equal(newChargerRunsInOrder(fresh(lines)), false, `${what}, and the guard passed it`);
  }

  assert.equal(
    newChargerRunsInOrder(read("../js/main.js")),
    true,
    "newCharger no longer runs clearChargerInputs(), applyRateMode(), paintChargerFields() and render() as statements in that order, so a charger cleared from time of day or by duration can leave Energy rate hidden under a flat radio",
  );
});

// Outside Flat the mode's rows take Energy rate's place (Baadal's layout A),
// so the field goes rather than sitting disabled beside them, and it is hidden
// rather than cleared, so a flat rate typed first is back on Flat. Run, not
// scanned: applyRateMode() is lifted out of main.js against stand-in nodes,
// each starting in the state the mode must change.
function runApplyRateMode(src, mode) {
  const node = (hidden) => ({ hidden, disabled: false, children: { length: 2 } });
  const field = node(mode === "flat");
  const rate = { ...node(false), closest: (sel) => (sel === ".field" ? field : null) };
  const stale = { "aria-labelledby": `rateModeName-${mode === "flat" ? "tod" : "flat"}` };
  const panel = {
    attrs: stale,
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    },
  };
  const nodes = {
    touEditor: node(true),
    durEditor: node(true),
    touRows: node(false),
    durRows: node(false),
    yourRate: rate,
    ratePanel: panel,
  };
  const lift = new Function(
    "$",
    "rateMode",
    "prefs",
    "addTouRow",
    "addDurRow",
    `${bodyOf(src, "applyRateMode")}\n}\nreturn applyRateMode;`,
  );
  lift(
    (id) => nodes[id],
    mode,
    { currency: "USD" },
    () => {},
    () => {},
  )();
  return { field, rate, panel };
}

function rateFieldAfter(src, mode) {
  const { field, rate } = runApplyRateMode(src, mode);
  return { hidden: field.hidden, disabled: rate.disabled };
}

const RATE_MODES = { flat: false, tod: true, dur: true };

function hidesRateFieldOffFlat(src) {
  return Object.entries(RATE_MODES).every(([mode, hidden]) => {
    const got = rateFieldAfter(src, mode);
    return got.hidden === hidden && got.disabled === false;
  });
}

test("source guard: applyRateMode() hides Energy rate outside Flat, never disables it", () => {
  // Guard on the guard: the shipped line passes; the comparison flipped (same
  // tokens), the field disabled instead and the line dropped each fail.
  const fresh = (line) =>
    `function applyRateMode() {\n  $("touEditor").hidden = rateMode !== "tod";\n  $("durEditor").hidden = rateMode !== "dur";\n${line}\n}\n`;
  const hides = '  $("yourRate").closest(".field").hidden = rateMode !== "flat";';
  assert.equal(hidesRateFieldOffFlat(fresh(hides)), true);
  assert.equal(
    hidesRateFieldOffFlat(fresh(hides.replace("!==", "==="))),
    false,
    "the comparison flipped, and the guard passed it",
  );
  assert.equal(
    hidesRateFieldOffFlat(fresh('  $("yourRate").disabled = rateMode !== "flat";')),
    false,
    "the field disabled instead of hidden, and the guard passed it",
  );
  assert.equal(hidesRateFieldOffFlat(fresh("")), false, "the field left alone, and the guard passed it");

  const src = read("../js/main.js");
  for (const [mode, hidden] of Object.entries(RATE_MODES)) {
    assert.deepEqual(
      rateFieldAfter(src, mode),
      { hidden, disabled: false },
      `on ${mode}, Energy rate is not ${hidden ? "hidden" : "shown"} and enabled, so the layout shows the wrong price field or a greyed one beside the rows`,
    );
  }
});

// The rate panel is what the checked mode prices with: Energy rate and both
// editors live in it, the radios control it, and it is a group named after
// the checked mode, so a screen reader hears "Time of day, group" over the
// rows it is about to fill. index.html holds the panel and each mode's name;
// applyRateMode(), run as above, has to point the panel at the checked one.
function ratePanelProblems(html, src) {
  const page = html.replace(/<!--[\s\S]*?-->/g, "");
  const open = page.search(/<div\b[^>]*\sid="ratePanel"/);
  if (open === -1) return ["no #ratePanel"];
  const tags = /<(\/?)div\b[^>]*>/g;
  tags.lastIndex = open;
  let depth = 0;
  let panel = "";
  for (let m; !panel && (m = tags.exec(page)); ) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) panel = page.slice(open, tags.lastIndex);
  }
  const problems = [];
  if (!/^<div\b[^>]*\srole="group"/.test(panel)) problems.push("the panel is not a group");
  for (const id of ["yourRate", "touEditor", "durEditor"]) {
    if (!panel.includes(` id="${id}"`)) problems.push(`#${id} is outside the panel`);
  }
  const names = {};
  for (const [, label] of page.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g)) {
    const radio = label.match(/<input\b[^>]*\sname="rateMode"[^>]*>/)?.[0];
    if (!radio) continue;
    const mode = radio.match(/\svalue="(\w+)"/)?.[1];
    if (!radio.includes(' aria-controls="ratePanel"')) problems.push(`the ${mode} radio does not control the panel`);
    names[mode] = label.match(/<span\b[^>]*\sid="([^"]+)"/)?.[1];
  }
  for (const mode of Object.keys(RATE_MODES)) {
    const named = runApplyRateMode(src, mode).panel.attrs["aria-labelledby"];
    if (!names[mode] || named !== names[mode])
      problems.push(`on ${mode} the panel is labelled by ${named}, not by the ${mode} label's ${names[mode]}`);
  }
  return problems;
}

test("source guard: the rate panel holds the three editors and is named after the checked mode", () => {
  // Guard on the guard: the shipped shape passes; two mode names swapped, the
  // By duration editor closed off outside the panel, the name set only on
  // Flat (all three same tokens), the line dropped and no panel each fail.
  const radio = (mode, text) =>
    `<label><input type="radio" name="rateMode" value="${mode}" aria-controls="ratePanel" /><span id="rateModeName-${mode}">${text}</span></label>`;
  const radios = `<div id="rateMode" role="radiogroup">\n${radio("flat", "Flat")}\n${radio("tod", "Time of day")}\n${radio("dur", "By duration")}\n</div>`;
  const editors =
    '<div class="field"><input id="yourRate" /></div>\n<div id="touEditor" hidden><div id="touRows"></div></div>\n<div id="durEditor" hidden>\n<div id="durRows"></div>\n</div>\n';
  const page = (body = editors) =>
    `${radios}\n<div id="ratePanel" role="group" aria-labelledby="rateModeName-flat">\n${body}</div>\n`;
  const names = '  $("ratePanel").setAttribute("aria-labelledby", `rateModeName-${rateMode}`);';
  const fn = (line) => `function applyRateMode() {\n  $("touEditor").hidden = rateMode !== "tod";\n${line}\n}\n`;
  assert.deepEqual(ratePanelProblems(page(), fn(names)), []);
  const bad = {
    "two mode names swapped": [
      page()
        .replace('id="rateModeName-tod">Time', 'id="rateModeName-x">Time')
        .replace('id="rateModeName-dur">', 'id="rateModeName-tod">')
        .replace('id="rateModeName-x">', 'id="rateModeName-dur">'),
      fn(names),
    ],
    "the By duration editor outside the panel": [
      page(editors.replace('<div id="durEditor" hidden>\n<div id="durRows"></div>\n</div>\n', "")) +
        '<div id="durEditor" hidden>\n<div id="durRows"></div>\n</div>\n',
      fn(names),
    ],
    "the name set only on Flat": [page(), fn(`  if (rateMode === "flat") ${names.trim()}`)],
    "the line dropped": [page(), fn("")],
    "no panel": [page().replace(' id="ratePanel"', ""), fn(names)],
  };
  for (const [what, [html, src]] of Object.entries(bad)) {
    assert.notDeepEqual(ratePanelProblems(html, src), [], `${what}, and the guard passed it`);
  }

  assert.deepEqual(
    ratePanelProblems(read("../index.html"), read("../js/main.js")),
    [],
    "the rate panel no longer holds Energy rate and both editors, or is not named after the checked mode, so a screen reader is not told which pricing mode the rows it is filling belong to",
  );
});

// With no battery size there is no kWh to count, so the card judges the rate
// the charge starts on, and outside Flat that is the mode's, never m.yourRate:
// Energy rate is hidden there and can still hold the Flat price. The rule is
// effectivePerKwh()'s (cardUi.test.mjs); this holds render() to handing it
// its own rateOf. Run, not scanned: the statement is lifted out of render()
// at 5 PM on a Time of day rate of 0.45, with 0.30 left in Energy rate.
const EVENING = 17 * 60;

function unsizedChargeJudgedAt(src) {
  const line = bodyOf(src, "render").match(/^  const effective = effectivePerKwh\(\{[^{}]*\}\);$/m)?.[0];
  if (!line) return null;
  const lift = new Function(
    "effectivePerKwh",
    "m",
    "hasRate",
    "kwh",
    "session",
    "rateOf",
    "startClockMin",
    "taxRate",
    `${line}\nreturn effective;`,
  );
  const rateOf = (clock) => (clock >= EVENING ? 0.45 : 0.25);
  return lift(effectivePerKwh, { yourRate: 0.3 }, true, 0, { effectivePerKwh: NaN }, rateOf, EVENING, 0.1);
}

test("source guard: with no battery size, render() judges the mode's own rate, not the hidden Energy rate", () => {
  // Guard on the guard: the shipped call passes; the old inline rule and a
  // call whose rateOf reads m.yourRate (every token kept) each fail.
  const fresh = (lines) => `function render() {\n${lines}\n}\n`;
  const judges = "  const effective = effectivePerKwh({ hasRate, kwh, session, rateOf, startClockMin, taxRate });";
  assert.equal(unsizedChargeJudgedAt(fresh(judges)), 0.45 * 1.1);
  const bad = {
    "the old inline rule":
      "  let effective = NaN;\n  if (hasRate) {\n    effective = kwh > 0 ? session.effectivePerKwh : m.yourRate * (1 + taxRate);\n  }",
    "a rateOf that reads m.yourRate": judges.replace("rateOf,", "rateOf: () => m.yourRate,"),
  };
  for (const [what, lines] of Object.entries(bad)) {
    assert.notEqual(unsizedChargeJudgedAt(fresh(lines)), 0.45 * 1.1, `${what}, and the guard passed it`);
  }

  assert.equal(
    unsizedChargeJudgedAt(read("../js/main.js")),
    0.45 * 1.1,
    "render() no longer judges a charge with no battery size by effectivePerKwh() with its own rateOf, so Time of day and By duration can be judged on the Flat price hidden in Energy rate (0.30 instead of the 0.45 evening rate)",
  );
});

// cardFor asks a chosen car missing a figure for that figure, and only a car
// that was never chosen to "Pick your car" (cardUi.test.mjs). This holds
// render() to telling it which. Run, not scanned: the flag's expression is
// lifted out of render() and evaluated for no car, My own car and a listed car.
function carChosenFor(src, carId) {
  const expr = bodyOf(src, "render").match(/^ +carChosen: ([^\n]+),$/m)?.[1];
  return expr ? new Function("prefs", `return (${expr});`)({ carId }) : null;
}
const CHOSEN = [
  [null, false],
  [CUSTOM_CAR_ID, true],
  ["toyota-rav4-prime-4wd-2024", true],
];
const chosenFlags = (src) => CHOSEN.map(([carId]) => carChosenFor(src, carId));

test("source guard: render() tells cardFor whether a car is chosen", () => {
  const want = CHOSEN.map(([, chosen]) => chosen);
  const fresh = (line) => `function render() {\n  const view = cardFor({\n    m, be,${line}\n  });\n}\n`;
  assert.deepEqual(chosenFlags(fresh("\n    carChosen: Boolean(prefs.carId),")), want);
  // Guard on the guard: no flag, one that never says yes, and a misspelt key.
  for (const [what, line] of Object.entries({
    "no flag": "",
    "a flag that is always false": "\n    carChosen: false,",
    "a misspelt key": "\n    carChosen: Boolean(prefs.carID),",
  })) {
    assert.notDeepEqual(chosenFlags(fresh(line)), want, `${what}, and the guard passed it`);
  }

  assert.deepEqual(
    chosenFlags(read("../js/main.js")),
    want,
    "render() no longer tells cardFor whether a car is chosen, so My own car with an empty MPG is told to pick a car",
  );
});

// A Charge briefly card prices the full charge, so its sub shows what topping
// off really costs, and the best-value tip prices the short stop. So render()
// sizes the session from the slider once it is dragged, and from the full
// charge until then. Run, not scanned: the cap lines are lifted out of render().
const CAP_INPUTS = ["canStopEarly", "capTouched", "chargeCapMin", "fullChargeMin", "showBriefly", "tip"];
function sessionCapIn(src, state) {
  const block = bodyOf(src, "render").match(/^ {2}let cap = Infinity;\n[\s\S]*?(?=^ {2}const session = )/m)?.[0];
  return block ? new Function(...CAP_INPUTS, `${block}\nreturn cap;`)(...CAP_INPUTS.map((n) => state[n])) : null;
}

test("source guard: a Charge briefly card prices the full charge until the slider is dragged", () => {
  const briefly = {
    canStopEarly: true,
    capTouched: false,
    chargeCapMin: null,
    fullChargeMin: 300,
    showBriefly: true,
    tip: { min: 60 },
  };
  const dragged = { ...briefly, capTouched: true, chargeCapMin: 45 };
  const fresh = (lines) => `function render() {\n  let cap = Infinity;\n${lines}\n  const session = cap;\n}\n`;
  const shipped =
    "  if (canStopEarly && capTouched && Number.isFinite(chargeCapMin) && chargeCapMin < fullChargeMin - 0.5) cap = chargeCapMin;";
  assert.equal(sessionCapIn(fresh(shipped), briefly), Infinity);
  assert.equal(sessionCapIn(fresh(shipped), dragged), 45);
  // Guard on the guard: the July pre-position, which made the card repeat the tip.
  assert.equal(sessionCapIn(fresh(`${shipped}\n  else if (showBriefly && !capTouched) cap = tip.min;`), briefly), 60);

  const src = read("../js/main.js");
  assert.equal(
    sessionCapIn(src, briefly),
    Infinity,
    "render() sizes a Charge briefly card to the best-value stop again, so the card repeats the tip instead of showing what the full charge costs",
  );
  assert.equal(sessionCapIn(src, dragged), 45, "render() no longer follows a dragged Charge for slider");
});

// Baadal asked whether a price filled in one option can interfere once he
// picks another. render() resolves ONE pricing model: the checked mode's
// reader alone runs, the rate comes from that mode alone, and Time of day or
// By duration with no priced row asks for its rates rather than falling back
// to the Flat price hidden in Energy rate. Run, not scanned: render() is
// lifted up to drawKw, with all three modes filled in and each reader counted.
// Only that part runs, so each reader has to be named there once and nowhere
// below it, where no run would count it.
const FILLED = {
  schedule: [
    { start: 0, rate: 0.25 },
    { start: 960, rate: 0.45 },
  ],
  tiers: [
    { start: 0, rate: 0.2 },
    { start: 60, rate: 0.4 },
  ],
};
const RATE_SAMPLES = [
  [EVENING, 0],
  [9 * 60, 90],
]; // [clock, elapsed]

const DRAW_KW = "\n  const drawKw = ";

function pricingModelIn(src, rateMode, priced) {
  const body = bodyOf(src, "render");
  const end = body.indexOf(DRAW_KW);
  if (end === -1)
    return {
      error:
        "render() has no `const drawKw = ` line, the anchor pricingModelIn runs it up to: follow drawKw if it was renamed",
    };
  const reads = { schedule: 0, tiers: 0 };
  try {
    const lift = new Function(
      "readInputs",
      "prefs",
      "nowMinutes",
      "breakevenKwhPrice",
      "$",
      "readTimeFee",
      "readTaxRate",
      "readSchedule",
      "readDurationTiers",
      "rateAtTime",
      "rateAtElapsed",
      "rateMode",
      `${body.slice(body.indexOf("{\n") + 2, end)}\nreturn { rateOf, hasRate, startClockMin };`,
    );
    const got = lift(
      () => ({ yourRate: 0.3 }),
      { currency: "USD" },
      () => EVENING,
      () => NaN,
      () => ({}),
      () => [],
      () => 0,
      () => {
        reads.schedule += 1;
        return priced ? FILLED.schedule : [];
      },
      () => {
        reads.tiers += 1;
        return priced ? FILLED.tiers : [];
      },
      rateAtTime,
      rateAtElapsed,
      rateMode,
    );
    return {
      reads,
      hasRate: got.hasRate,
      startClockMin: got.startClockMin,
      rates: RATE_SAMPLES.map(([clock, elapsed]) => got.rateOf(clock, elapsed)),
    };
  } catch (e) {
    return {
      error: `${e}. pricingModelIn runs render() only up to the drawKw anchor, with only its stub list in scope: stub a new name in that list, or follow drawKw if it moved above the pricing block`,
    };
  }
}

// Why the lift could not run, one line per run; empty when every run got through.
const liftFailures = (models) =>
  Object.entries(models)
    .filter(([, got]) => "error" in got)
    .map(([run, got]) => `${run}: ${got.error}`);

// How often render() names each reader: [above drawKw, below it].
function readersNamedIn(src) {
  const body = bodyOf(src, "render");
  const end = body.indexOf(DRAW_KW);
  return Object.fromEntries(
    ["readSchedule", "readDurationTiers"].map((name) => {
      const at = [...body.matchAll(new RegExp(String.raw`\b${name}\b`, "g"))].map((x) => x.index);
      return [name, [at.filter((i) => i < end).length, at.filter((i) => i > end).length]];
    }),
  );
}

const pricingModels = (src) => ({
  flat: pricingModelIn(src, "flat", true),
  tod: pricingModelIn(src, "tod", true),
  dur: pricingModelIn(src, "dur", true),
  "tod, no priced row": pricingModelIn(src, "tod", false),
  "dur, no priced row": pricingModelIn(src, "dur", false),
  "readers named in render(), [above drawKw, below it]": readersNamedIn(src),
});

const ONE_PRICING_MODEL = {
  flat: { reads: { schedule: 0, tiers: 0 }, hasRate: true, startClockMin: 0, rates: [0.3, 0.3] },
  tod: { reads: { schedule: 1, tiers: 0 }, hasRate: true, startClockMin: EVENING, rates: [0.45, 0.25] },
  dur: { reads: { schedule: 0, tiers: 1 }, hasRate: true, startClockMin: 0, rates: [0.2, 0.4] },
  "tod, no priced row": { reads: { schedule: 1, tiers: 0 }, hasRate: false, startClockMin: 0, rates: [0, 0] },
  "dur, no priced row": { reads: { schedule: 0, tiers: 1 }, hasRate: false, startClockMin: 0, rates: [0, 0] },
  "readers named in render(), [above drawKw, below it]": { readSchedule: [1, 0], readDurationTiers: [1, 0] },
};

test("source guard: render() prices with the checked mode alone, and never falls back to Flat", () => {
  // Guard on the guard: the shipped block passes; Flat as the fallback, the
  // two readers swapped between branches, readSchedule() hoisted above the
  // if and By duration's reader named again below drawKw (every token kept
  // in the last three) each run and fail. A lift that cannot run says why,
  // and names neither mode.
  const fresh = (block, below = "") =>
    `function render() {\n${block}\n  const drawKw = chargeDrawKw(m.powerKw, ceilingCar());\n${below}}\n`;
  const block = [
    "  const m = readInputs();",
    "  const nowMin = nowMinutes();",
    "  let rateOf = null, schedule = null, hasRate = false, startClockMin = 0, durTiers = null;",
    '  if (rateMode === "tod") {',
    "    schedule = readSchedule();",
    "    if (schedule.length) { rateOf = (clock) => rateAtTime(schedule, clock); hasRate = true; startClockMin = nowMin; }",
    '  } else if (rateMode === "dur") {',
    "    durTiers = readDurationTiers();",
    "    if (durTiers.length) { rateOf = (_clock, elapsed) => rateAtElapsed(durTiers, elapsed); hasRate = true; }",
    "  }",
    "  if (!rateOf) {",
    '    if (rateMode === "flat") hasRate = Number.isFinite(m.yourRate) && m.yourRate >= 0;',
    "    rateOf = () => (hasRate ? m.yourRate : 0);",
    "  }",
  ].join("\n");
  assert.deepEqual(pricingModels(fresh(block)), ONE_PRICING_MODEL);
  const bad = {
    "Flat as the fallback": fresh(block.replace('if (rateMode === "flat")', 'if (rateMode === "flat" || !hasRate)')),
    "the two readers swapped": fresh(
      block.replace(/readSchedule\(\)|readDurationTiers\(\)/g, (r) =>
        r === "readSchedule()" ? "readDurationTiers()" : "readSchedule()",
      ),
    ),
    "readSchedule() hoisted above the if": fresh(
      block
        .replace("    schedule = readSchedule();\n", "")
        .replace('  if (rateMode === "tod") {', '  schedule = readSchedule();\n  if (rateMode === "tod") {'),
    ),
    "By duration's reader named again below drawKw": fresh(
      block,
      '  const view = cardFor({ schedule: rateMode === "tod" ? readDurationTiers() : schedule });\n',
    ),
  };
  for (const [what, src] of Object.entries(bad)) {
    const models = pricingModels(src);
    assert.deepEqual(liftFailures(models), [], `${what} did not run`);
    assert.notDeepEqual(models, ONE_PRICING_MODEL, `${what}, and the guard passed it`);
  }
  const broken = {
    "an unstubbed name above drawKw": [
      fresh(`  const car = currentCar();\n${block}`),
      /^\w[^:]*: ReferenceError: currentCar is not defined\. .*stub list.*drawKw/,
    ],
    "drawKw moved up under readInputs()": [
      `function render() {\n  const m = readInputs();\n  const drawKw = chargeDrawKw(m.powerKw, ceilingCar());\n${block.replace("  const m = readInputs();\n", "")}\n}\n`,
      /^\w[^:]*: ReferenceError: rateOf is not defined\. .*stub list.*drawKw/,
    ],
    "no drawKw line": [
      fresh(block).replace("const drawKw", "const drawnKw"),
      /^\w[^:]*: render\(\) has no `const drawKw = ` line, the anchor/,
    ],
  };
  for (const [what, [src, why]] of Object.entries(broken)) {
    const failures = liftFailures(pricingModels(src));
    assert.equal(failures.length, 5, `${what}, and the lift ran anyway`);
    for (const failure of failures) assert.match(failure, why, `${what}, and the lift does not say so`);
  }

  const shipped = pricingModels(read("../js/main.js"));
  const failures = liftFailures(shipped);
  assert.deepEqual(
    failures,
    [],
    `render() could not be lifted and run up to drawKw, so nothing was checked (this is not a leak):\n${failures.join("\n")}`,
  );
  assert.deepEqual(
    shipped,
    ONE_PRICING_MODEL,
    "render() no longer prices with the checked mode alone: another mode's editor is read or priced from (above drawKw, or named below it where no run counts it), or Time of day or By duration with no priced row falls back to the Flat price hidden in Energy rate, so filling one option changes another (Baadal's question)",
  );
});

// Without showEffective the card says "You pay" with m.yourRate (cardUi.js),
// and outside Flat that is the Flat price hidden in Energy rate. So Time of
// day and By duration always show the effective rate, and Flat shows it only
// when fees or the charger's minimum make it differ. Run, not scanned: the
// statement is lifted out of render() with rateMode, hasFees and session in
// scope. Per mode: [no fees, fees].
const SHOWS_EFFECTIVE = { flat: [false, true], tod: [true, true], dur: [true, true] };

function effectiveShownIn(src, session = {}) {
  const line = bodyOf(src, "render").match(/^  const showEffective = [^\n]*;$/m)?.[0];
  if (!line) return { error: "render() has no one-line `const showEffective = ...;` for effectiveShownIn to lift" };
  try {
    const lift = new Function("rateMode", "hasFees", "session", `${line}\nreturn showEffective;`);
    return Object.fromEntries(
      Object.keys(SHOWS_EFFECTIVE).map((mode) => [mode, [false, true].map((hasFees) => lift(mode, hasFees, session))]),
    );
  } catch (e) {
    return {
      error: `${e}. effectiveShownIn runs the line with only rateMode, hasFees and session in scope: give it any new name`,
    };
  }
}

test("source guard: outside Flat, render() shows the effective rate, never the Flat price hidden in Energy rate", () => {
  // Guard on the guard: the shipped rule passes; || turned into && and the
  // mode term dropped each run and fail, and a line that cannot run says why.
  const fresh = (line) => `function render() {\n${line}\n}\n`;
  const rule = '  const showEffective = rateMode !== "flat" || hasFees;';
  assert.deepEqual(effectiveShownIn(fresh(rule)), SHOWS_EFFECTIVE);
  for (const [what, line] of Object.entries({
    "|| turned into &&": rule.replace("||", "&&"),
    "the mode term dropped": "  const showEffective = hasFees;",
  })) {
    const got = effectiveShownIn(fresh(line));
    assert.equal(got.error, undefined, `${what} did not run`);
    assert.notDeepEqual(got, SHOWS_EFFECTIVE, `${what}, and the guard passed it`);
  }
  assert.match(
    effectiveShownIn(fresh(rule.replace("hasFees", "hasFees || hasTax"))).error,
    /^ReferenceError: hasTax is not defined\. .*give it/,
  );

  const shipped = effectiveShownIn(read("../js/main.js"));
  assert.equal(
    shipped.error,
    undefined,
    `render()'s showEffective rule could not be run, so nothing was checked (this is not a leak): ${shipped.error}`,
  );
  assert.deepEqual(
    shipped,
    SHOWS_EFFECTIVE,
    'render() no longer shows the effective rate on every Time of day and By duration card: with no fees the card says "You pay" with the Flat price hidden in Energy rate, so filling one option changes another (Baadal\'s question)',
  );
  // A Flat charge billed at the charger's minimum costs more per kWh than the rate typed.
  assert.deepEqual(
    effectiveShownIn(read("../js/main.js"), { limitApplied: "min" }).flat,
    [true, true],
    "a total set by the minimum must not be quoted as the Flat rate, which is less than what each kWh costs",
  );
});

// The declarations of the rule with exactly this selector, in source order,
// as [property, value] pairs. Undefined when there is no such rule.
function declarationsOf(css, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "").match(new RegExp(`(?:^|[;{}]\\s*)${esc}\\s*\\{([^}]*)\\}`))?.[1];
  return body
    ?.split(";")
    .map((d) => d.split(":"))
    .filter((p) => p.length > 1)
    .map(([p, ...v]) => [p.trim(), v.join(":").trim()]);
}

const lastOf = (decls, ...props) => decls?.filter(([p]) => props.includes(p)).at(-1)?.[1];

// The selected tab's top border as the cascade leaves it: the tab rule, then
// the checked one, each declaration overriding those before it.
function selectedCap(css) {
  const decls = [
    ...(declarationsOf(css, "#rateMode span") ?? []),
    ...(declarationsOf(css, "#rateMode input:checked + span") ?? []),
  ];
  const STYLE = /^(?:none|hidden|solid|dashed|dotted|double|groove|ridge|inset|outset)$/;
  const px = (t) => (/^\d+(?:\.\d+)?px$|^0$/.test(t) ? parseFloat(t) : null);
  const cap = { width: NaN, style: "none", color: "currentcolor" };
  for (const [prop, value] of decls) {
    const parts = value.split(/\s+/);
    if (prop === "border" || prop === "border-top") {
      cap.width = parts.map(px).find((n) => n !== null) ?? NaN;
      cap.style = parts.find((t) => STYLE.test(t)) ?? "none";
      cap.color = parts.find((t) => px(t) === null && !STYLE.test(t)) ?? "currentcolor";
    } else if (prop === "border-width" || prop === "border-top-width") cap.width = px(parts[0]) ?? NaN;
    else if (prop === "border-style" || prop === "border-top-style") cap.style = parts[0];
    else if (prop === "border-color" || prop === "border-top-color") cap.color = parts[0];
  }
  return cap;
}

// The selected pricing mode is told apart by more than its green text: it is
// the tab cut from the rate panel's own surface, under a 3px cap in the
// accent, where the unselected tabs are bare text (WCAG 1.4.11, and not by
// color alone). The surface is barely off the card, so the cap carries it.
function capsSelectedTab(css) {
  const surface = lastOf(declarationsOf(css, "#rateMode input:checked + span"), "background", "background-color");
  const cap = selectedCap(css);
  return (
    Boolean(surface) &&
    !/^(?:none|transparent)$/.test(surface) &&
    surface === lastOf(declarationsOf(css, "#ratePanel"), "background", "background-color") &&
    cap.width >= 3 &&
    !/^(?:none|hidden)$/.test(cap.style) &&
    cap.color === "var(--accent)"
  );
}

const TAB_RULE = "#rateMode span {\n  border: 1px solid transparent;\n  border-top-width: 3px;\n  border-bottom: 0;\n}";
const CHECKED_TAB = "background: var(--card-2);\n  border-color: var(--line);\n  border-top-color: var(--accent);";
const tabSheet = ({ tab = TAB_RULE, checked = CHECKED_TAB, panel = "var(--card-2)", extra = "" } = {}) =>
  `${tab}\n#rateMode input:checked + span {\n  ${checked}\n}\n#ratePanel {\n  background: ${panel};\n}\n${extra}`;

test("source guard: the selected pricing mode is the panel's tab, capped in the accent", () => {
  // Guard on the guard: the shipped tab passes; a 1px cap, the cap color set
  // before the edge color that then paints it grey, and the cap width set
  // before the shorthand that resets it (all three same tokens), a tab off
  // the panel's surface and the old ring rule each fail.
  assert.equal(capsSelectedTab(tabSheet()), true);
  const bad = {
    "a 1px cap": tabSheet({ tab: TAB_RULE.replace("top-width: 3px", "top-width: 1px") }),
    "the cap color set before the edge color": tabSheet({
      checked: "background: var(--card-2);\n  border-top-color: var(--accent);\n  border-color: var(--line);",
    }),
    "the cap width set before the border shorthand": tabSheet({
      tab: "#rateMode span {\n  border-top-width: 3px;\n  border: 1px solid transparent;\n  border-bottom: 0;\n}",
    }),
    "a tab off the panel's surface": tabSheet({ panel: "var(--card)" }),
    "the old ring rule":
      ".segmented input:checked + span {\n  background: var(--card);\n  color: var(--accent);\n  box-shadow: inset 0 0 0 2px var(--accent);\n}",
  };
  for (const [what, css] of Object.entries(bad)) {
    assert.equal(capsSelectedTab(css), false, `${what}, and the guard passed it`);
  }

  assert.equal(
    capsSelectedTab(read("../css/styles.css")),
    true,
    "the selected pricing tab lost its 3px accent cap or the rate panel's surface, so it no longer reads as the open tab of the panel it prices, and is marked by its green text alone, which color-blind users and WCAG 1.4.11 cannot rely on",
  );
});

// The pricing radios are opacity 0, so their own focus ring is never seen: the
// tab after a focused radio has to draw one, or Tab and the arrows move an
// invisible focus. Tab and the arrows always land on the checked tab, so the
// ring has to stand 2px clear of its cap: on it, same green, focus reads as
// selection. Inset, that is under the cap; outside the tab, off its edge.
function showsTabFocus(css) {
  const focus = declarationsOf(css, "#rateMode input:focus-visible + span");
  const ring = lastOf(focus, "outline")?.match(/^(\d+(?:\.\d+)?)px solid var\(--accent\)$/);
  const offset = parseFloat(lastOf(focus, "outline-offset") ?? "0");
  if (!ring || Number(ring[1]) < 2 || !Number.isFinite(offset)) return false;
  const clear = offset >= 0 ? offset : -offset - Number(ring[1]) - selectedCap(css).width;
  return clear >= 2;
}

test("source guard: keyboard focus shows on the pricing switch, clear of the cap", () => {
  // Guard on the guard: the inset ring passes, and so does one set 2px
  // outside the tab; a zero-width one (same tokens), one on :checked instead
  // of :focus-visible, one pulled onto the cap or against it (same tokens)
  // and no rule at all each fail.
  const focusRule = (sel, outline, offset) =>
    tabSheet({ extra: `${sel} { outline: ${outline}; outline-offset: ${offset}; }` });
  const FOCUS = "#rateMode input:focus-visible + span";
  assert.equal(showsTabFocus(focusRule(FOCUS, "2px solid var(--accent)", "-7px")), true);
  assert.equal(showsTabFocus(focusRule(FOCUS, "2px solid var(--accent)", "2px")), true);
  const bad = {
    "a zero-width outline": focusRule(FOCUS, "0px solid var(--accent)", "-7px"),
    "an outline on selection, not focus": focusRule(
      "#rateMode input:checked + span",
      "2px solid var(--accent)",
      "-7px",
    ),
    "an outline drawn on the cap": focusRule(FOCUS, "2px solid var(--accent)", "-2px"),
    "an outline against the cap": focusRule(FOCUS, "2px solid var(--accent)", "-5px"),
    "no focus rule": tabSheet(),
  };
  for (const [what, css] of Object.entries(bad)) {
    assert.equal(showsTabFocus(css), false, `${what}, and the guard passed it`);
  }

  assert.equal(
    showsTabFocus(read("../css/styles.css")),
    true,
    "a keyboard user tabbing to the pricing switch or arrowing through it cannot see where focus is, or sees it merge into the selected tab's green cap",
  );
});

// --- The Charger tile is what New charger clears ----------------------------
//
// The pill sits on the tile's heading, so the tile is the promise. An input in
// it that the clear keeps survives a tap that claims to clear it; an input the
// clear resets elsewhere on the page is wiped by a button that never named it.
// Charge for is the one exception, named here: it stops this charger's
// session, so the clear takes it, but it sits under Charge to, once.

// The page's inputs by the name the clear knows them by: the id, a radio
// group's name, and each editor's row container, whose rows come and go. Every
// one as often as it appears, so a second copy can be counted.
function controlList(html) {
  const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? "(unnamed)";
  const inputs = [...html.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)].map(([tag]) =>
    /\stype="radio"/.test(tag) ? attr(tag, "name") : attr(tag, "id"),
  );
  const rows = [...html.matchAll(/\sid="(\w+Rows)"/g)].map((m) => m[1]);
  return [...inputs, ...rows];
}

const controlsIn = (html) => [...new Set(controlList(html))].sort();

// The tile and the rest of the page, comments out. Null when there is no tile.
function splitAtChargerTile(html) {
  const page = html.replace(/<!--[\s\S]*?-->/g, "");
  const open = page.search(/<section\b[^>]*\sid="chargerTile"/);
  if (open === -1) return null;
  const tags = /<(\/?)section\b[^>]*>/g;
  tags.lastIndex = open;
  let depth = 0;
  for (let m; (m = tags.exec(page)); ) {
    depth += m[1] ? -1 : 1;
    if (depth === 0)
      return { tile: page.slice(open, tags.lastIndex), rest: page.slice(0, open) + page.slice(tags.lastIndex) };
  }
  return null;
}

// What clearChargerInputs resets, by control: an input per CHARGER_KEYS key,
// the rows of every editor, and the face of the module state the guard on the
// clear pins (rateMode is the radio group, chargeCapMin the Charge for slider).
const clearedControls = (keys, rowIds) => [...keys, ...rowIds, "rateMode", "chargeForMin"].sort();

// Cleared, and under Charge to rather than in the tile: each key is the first
// control after its value, outside the tile.
const CLEARED_BESIDE_TILE = { chargeForMin: "targetPct" };

function chargerTileMismatch(html, cleared) {
  const parts = splitAtChargerTile(html);
  if (!parts) return ["no Charger tile"];
  const inTile = controlsIn(parts.tile);
  const outside = controlList(parts.rest);
  const beside = Object.keys(CLEARED_BESIDE_TILE);
  const tileSide = cleared.filter((c) => !beside.includes(c));
  const follows = (c, above) => outside.includes(above) && outside[outside.indexOf(above) + 1] === c;
  return [
    ...inTile
      .filter((c) => !tileSide.includes(c))
      .map((c) => `${c} is in the tile and ${cleared.includes(c) ? "belongs under Charge to" : "kept"}`),
    ...tileSide.filter((c) => !inTile.includes(c)).map((c) => `${c} is cleared and not in the tile`),
    ...tileSide.filter((c) => outside.includes(c)).map((c) => `${c} is cleared and also outside the tile`),
    ...beside
      .filter((c) => outside.filter((o) => o === c).length !== 1)
      .map((c) => `${c} is not outside the tile exactly once`),
    ...Object.entries(CLEARED_BESIDE_TILE)
      .filter(([c, above]) => !follows(c, above))
      .map(([c, above]) => `${c} is not the first control after ${above}`),
  ];
}

test("source guard: the Charger tile's inputs plus Charge for are exactly what New charger clears", () => {
  // Guard on the guard: the shipped shape passes, and so does a section nested
  // in the tile; a kept input moved in, a cleared one moved out, a second copy
  // outside, Charge for back in the tile, twice or gone, Charge for above
  // Battery now or above the tile, a commented-out tile and a missing one all
  // fail.
  const cleared = clearedControls(["yourRate"], ["taxRows"]);
  const head = '<input id="yourRate" />\n<label><input type="radio" name="rateMode" /></label>';
  const foot = '<div id="taxRows"></div>';
  const battery = '<input id="startPct" type="range" />';
  const chargeTo = '<input id="targetPct" type="range" />';
  const chargeFor = '<input id="chargeForMin" type="range" />';
  const page = (inside, section = `${battery}\n${chargeTo}\n${chargeFor}`) =>
    `<section class="card"><input id="gasPrice" /></section>\n<section class="card" id="chargerTile">\n${inside}\n</section>\n<details id="advanced">\n${section}\n</details>`;
  assert.deepEqual(chargerTileMismatch(page(`${head}\n${foot}`), cleared), []);
  assert.deepEqual(chargerTileMismatch(page(`<section>${head}</section>\n${foot}`), cleared), []);
  const tileOpen = '<section class="card" id="chargerTile">';
  const bad = {
    "a kept input moved in": page(`${head}\n${foot}\n${battery}`, `${chargeTo}\n${chargeFor}`),
    "a cleared input moved out": page(head, `${battery}\n${chargeTo}\n${chargeFor}\n${foot}`),
    "a second copy outside": page(`${head}\n${foot}`, `${battery}\n${chargeTo}\n${chargeFor}\n${foot}`),
    "Charge for back in the tile": page(`${head}\n${foot}\n${chargeFor}`, `${battery}\n${chargeTo}`),
    "Charge for twice": page(`${head}\n${foot}`, `${battery}\n${chargeTo}\n${chargeFor}\n${chargeFor}`),
    "Charge for gone": page(`${head}\n${foot}`, `${battery}\n${chargeTo}`),
    "Charge for above Battery now": page(`${head}\n${foot}`, `${chargeFor}\n${battery}\n${chargeTo}`),
    "Charge for above the tile": page(`${head}\n${foot}`, `${battery}\n${chargeTo}`).replace(
      tileOpen,
      `${chargeFor}\n${tileOpen}`,
    ),
    "a commented-out tile": `<!-- ${page(`${head}\n${foot}`)} -->`,
    "no tile at all": page(`${head}\n${foot}`).replace(' id="chargerTile"', ""),
  };
  for (const [what, html] of Object.entries(bad)) {
    assert.notDeepEqual(chargerTileMismatch(html, cleared), [], `${what}, and the guard passed it`);
  }

  const html = read("../index.html");
  assert.ok(controlsIn(html).length >= 12, "too few inputs found in index.html: the page scan broke");
  assert.deepEqual(
    chargerTileMismatch(html, clearedControls(CHARGER_KEYS, chargerRowIdsIn(read("../js/main.js")))),
    [],
    "the Charger tile in index.html plus Charge for, once, under Charge to, no longer hold exactly what New charger clears, so the pill under its heading keeps something it seems to clear, or clears something it never showed",
  );
});

// --- The Charger speed row ---------------------------------------------------
//
// Closed, the row's summary is all of the speed on screen, so it is the speed
// in the field, and each preset's aria-pressed is its highlight. Run, not
// scanned: updatePresetActive() is lifted out of main.js and run with
// cardUi.js's speedSummary and ui.js's parseNum against stand-in nodes.
function speedRowFor(src, typed) {
  const preset = (name, kw) => {
    const on = new Set();
    const attrs = {};
    return {
      dataset: { kw },
      attrs,
      classList: { toggle: (c, v) => (v ? on.add(c) : on.delete(c)), contains: (c) => on.has(c) },
      setAttribute: (n, v) => {
        attrs[n] = String(v);
      },
      querySelector: (sel) => (sel === ".preset__name" ? { textContent: name } : null),
    };
  };
  const btns = [preset("Level 1", "1.4"), preset("Level 2", "6.6")];
  btns[1].classList.toggle("is-active", true);
  btns[1].setAttribute("aria-pressed", "true");
  const nodes = {
    powerKw: { value: typed },
    speedPreset: { hidden: false },
    speedName: { textContent: "Level 2" },
    speedRate: { textContent: "6.6 kW" },
  };
  const doc = { querySelectorAll: (sel) => (sel === "#powerPresets .preset" ? btns : []) };
  const lift = new Function(
    "$",
    "document",
    "parseNum",
    "speedSummary",
    `${bodyOf(src, "updatePresetActive")}\n}\nreturn updatePresetActive;`,
  );
  lift((id) => nodes[id], doc, parseNum, speedSummary)();
  return {
    shown: `${nodes.speedPreset.hidden ? "" : `${nodes.speedName.textContent} \u00b7 `}${nodes.speedRate.textContent}`,
    lit: btns.map((b) => b.classList.contains("is-active")),
    pressed: btns.map((b) => b.attrs["aria-pressed"]),
  };
}

const SPEED_ROWS = [
  ["6.6", "Level 2 \u00b7 6.6 kW", [false, true]],
  ["1.4", "Level 1 \u00b7 1.4 kW", [true, false]],
  ["7.2", "7.2 kW", [false, false]],
  ["", "Not set", [false, false]],
];

// The typed speeds whose row, highlight or aria-pressed come out wrong.
function wrongSpeedRows(src) {
  return SPEED_ROWS.filter(([typed, shown, lit]) => {
    try {
      const got = speedRowFor(src, typed);
      return got.shown !== shown || String(got.lit) !== String(lit) || String(got.pressed) !== String(lit);
    } catch {
      return true;
    }
  }).map(([typed]) => typed || "(blank)");
}

test("source guard: the Charger speed row shows the speed in the field, and aria-pressed is the highlight", () => {
  // Guard on the guard: the shipped body passes, and each half read off the
  // wrong value, or left as it was, gets some case wrong.
  const shipped = [
    '  const btns = [...document.querySelectorAll("#powerPresets .preset")];',
    '  const view = speedSummary(parseNum($("powerKw").value), btns.map((btn) => ({',
    '    name: btn.querySelector(".preset__name").textContent, kw: parseNum(btn.dataset.kw),',
    "  })));",
    "  btns.forEach((btn, i) => {",
    '    btn.classList.toggle("is-active", view.pressed[i]);',
    '    btn.setAttribute("aria-pressed", String(view.pressed[i]));',
    "  });",
    '  $("speedPreset").hidden = view.name === null;',
    '  $("speedName").textContent = view.name ?? "";',
    '  $("speedRate").textContent = view.rate;',
  ].join("\n");
  const fn = (body) => `function updatePresetActive() {\n${body}\n}\n`;
  assert.deepEqual(wrongSpeedRows(fn(shipped)), []);
  const bad = {
    "aria-pressed read off the first preset": shipped.replace("String(view.pressed[i])", "String(view.pressed[0])"),
    "the preset's name shown for a typed speed": shipped.replace("view.name === null", "view.name !== null"),
    "aria-pressed never set": shipped.replace('    btn.setAttribute("aria-pressed", String(view.pressed[i]));\n', ""),
    "the row left as it was": shipped.replace('  $("speedRate").textContent = view.rate;', ""),
  };
  for (const [what, body] of Object.entries(bad)) {
    assert.notDeepEqual(wrongSpeedRows(fn(body)), [], `${what}, and the guard passed it`);
  }

  assert.deepEqual(
    wrongSpeedRows(read("../js/main.js")),
    [],
    "updatePresetActive() no longer shows the field's speed on the Charger speed row, or a preset's aria-pressed no longer says what its highlight shows",
  );
});

// Every way the speed changes ends in a render() that repaints the row: typed
// (a live input), tapped (the preset handler), and New charger, its Undo and
// boot, which put the field back from prefs in paintChargerFields().
function speedRepaintProblems(src) {
  const problems = [];
  if (!/^  updatePresetActive\(\);$/m.test(bodyOf(src, "render")))
    problems.push("render() does not repaint the row on every pass");
  if (!/^  paint\("powerKw", prefs\.powerKw, 2\);$/m.test(bodyOf(src, "paintChargerFields")))
    problems.push("paintChargerFields() does not paint the speed");
  for (const from of ["newCharger", "undoNewCharger", "boot"]) {
    if (!reaches(src, from, "paintChargerFields") || !reaches(src, from, "render"))
      problems.push(`${from}() does not paint the charger and render`);
  }
  if (!listedIn(src, "liveIds").includes("powerKw")) problems.push("a typed speed does not render");
  const s = stripComments(src);
  const at = s.indexOf('$("powerPresets").addEventListener("click"');
  const handler = at === -1 ? "" : s.slice(at, s.indexOf("\n  });", at));
  if (!/^    paint\("powerKw", [^\n]*\);\n    render\(\);$/m.test(handler))
    problems.push("a tapped preset does not render");
  return problems;
}

test("source guard: the Charger speed row is repainted however the speed changes", () => {
  // Guard on the guard: a stand-in main.js passes, and each path cut fails,
  // the speed's paint moved back to writeDisplayValues() first, where boot
  // still reaches it and New charger and Undo do not.
  const parts = {
    render: "function render() {\n  const m = readInputs();\n  updatePresetActive();\n}\n",
    fields:
      'function paintChargerFields() {\n  paint("yourRate", prefs.yourRate, 6);\n  paint("powerKw", prefs.powerKw, 2);\n}\n',
    display: "function writeDisplayValues() {\n  paintChargerFields();\n}\n",
    clear: "function newCharger() {\n  paintChargerFields();\n  render();\n}\n",
    undo: "function undoNewCharger() {\n  paintChargerFields();\n  render();\n}\n",
    boot: "function boot() {\n  writeDisplayValues();\n  render();\n}\n",
    events:
      'function attachEvents() {\n  const liveIds = ["yourRate", "powerKw"];\n  $("powerPresets").addEventListener("click", (e) => {\n    paint("powerKw", parseNum(btn.dataset.kw), 2);\n    render();\n  });\n}\n',
  };
  const src = (over = {}) => Object.values({ ...parts, ...over }).join("");
  assert.deepEqual(speedRepaintProblems(src()), []);
  const bad = {
    "the speed painted by writeDisplayValues() alone": {
      fields: 'function paintChargerFields() {\n  paint("yourRate", prefs.yourRate, 6);\n}\n',
      display: 'function writeDisplayValues() {\n  paint("powerKw", prefs.powerKw, 2);\n  paintChargerFields();\n}\n',
    },
    "the row repainted only sometimes": {
      render: "function render() {\n  const m = readInputs();\n  if (m.powerKw) updatePresetActive();\n}\n",
    },
    "Undo without a render": { undo: "function undoNewCharger() {\n  paintChargerFields();\n}\n" },
    "the field not a live input": { events: parts.events.replace('"yourRate", "powerKw"', '"yourRate"') },
    "a tapped preset left unrendered": { events: parts.events.replace("    render();\n", "") },
  };
  for (const [what, over] of Object.entries(bad)) {
    assert.notDeepEqual(speedRepaintProblems(src(over)), [], `${what}, and the guard passed it`);
  }

  assert.deepEqual(
    speedRepaintProblems(read("../js/main.js")),
    [],
    "a way of changing the speed (typing, a preset, New charger, Undo or a fresh load) no longer repaints the field and the Charger speed row, so the row can name a speed the estimate is not using",
  );
});

// The Gas tile's title is an h2 like "Charger" and is also the gasPrice label,
// so tapping it focuses the field and main.js can rewrite it by id.
function gasTitleProblem(html) {
  const live = html.replace(/<!--[\s\S]*?-->/g, "");
  const input = live.indexOf('<input id="gasPrice"');
  if (input < 0) return "no gasPrice input";
  const tile = live.slice(live.lastIndexOf("<section", input), live.indexOf("</section>", input));
  const head = tile.match(/<h2 class="card__title">([\s\S]*?)<\/h2>/);
  if (!head) return "the Gas tile has no card__title h2";
  if (!/^<label for="gasPrice" id="gasPriceLabel">[^<]+<\/label>$/.test(head[1].trim()))
    return "its h2 is not the gasPrice label";
  if (tile.indexOf(head[0]) > tile.indexOf('<input id="gasPrice"')) return "its title comes after the field";
  if (live.split('for="gasPrice"').length !== 2) return "gasPrice has another label";
  return null;
}

test("source guard: the Gas tile's title is a heading that is the gasPrice label", () => {
  const tile = (inner) =>
    `<section class="card result"></section>\n<section class="card"><div class="field">${inner}<input id="gasPrice" /></div></section>`;
  const label = '<label for="gasPrice" id="gasPriceLabel">Gas price ($/gallon)</label>';
  assert.equal(gasTitleProblem(tile(`<h2 class="card__title">${label}</h2>`)), null);
  const bad = {
    "the old grey label": tile(label),
    "a heading beside the label": tile(`<h2 class="card__title"></h2>${label}`),
    "the id on the heading": tile(
      `<h2 class="card__title" id="gasPriceLabel"><label for="gasPrice">Gas price</label></h2>`,
    ),
    "a heading over another field's label": tile(
      `<h2 class="card__title">${label.replace('"gasPrice"', '"yourRate"')}</h2>`,
    ),
    "a commented-out heading": tile(`<!-- <h2 class="card__title">${label}</h2> -->${label}`),
  };
  for (const [what, html] of Object.entries(bad)) {
    assert.notEqual(gasTitleProblem(html), null, `${what}, and the guard passed it`);
  }
  assert.equal(
    gasTitleProblem(read("../index.html")),
    null,
    "the Gas tile's title in index.html is no longer an h2 that is the gasPrice label",
  );
});

// Every rule in a sheet, @media blocks included, in source order: its
// selectors, evenly spaced, and its [property, value] declarations.
function cssRules(css) {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(([, head, body]) => ({
    selectors: head.split(",").map((s) =>
      s
        .trim()
        .replace(/\s*([>+~])\s*/g, " $1 ")
        .replace(/\s+/g, " "),
    ),
    decls: body
      .split(";")
      .map((d) => d.split(":"))
      .filter((p) => p.length > 1)
      .map(([p, ...v]) => [p.trim(), v.join(":").trim()]),
  }));
}

// A selector for a label inside a .card__title, as its child or deeper.
function labelInTitle(selector) {
  const parts = selector.split(" ");
  const title = parts.findLastIndex((p) => /\.card__title(?![\w-])/.test(p));
  return (
    /^label(?![\w-])/.test(parts.at(-1)) &&
    title >= 0 &&
    title < parts.length - 1 &&
    !parts.slice(title).some((p) => p === "+" || p === "~")
  );
}

// The Gas title is a label inside h2.card__title: it reads as the title only
// while it takes the heading's font and color, and the whole row focuses the
// field only while it is a block. Every rule for such a label, wherever it
// sits, may set those to nothing else, so a later override is caught too.
function titleLabelProblems(css) {
  const decls = cssRules(css)
    .filter((r) => r.selectors.some(labelInTitle))
    .flatMap((r) => r.decls);
  const problems = decls
    .filter(([p, v]) =>
      p === "display" ? v !== "block" : (p === "color" || /^font(?:-|$)|^line-height$/.test(p)) && v !== "inherit",
    )
    .map(([p, v]) => `${p}: ${v}`);
  for (const [p, v] of [
    ["display", "block"],
    ["font", "inherit"],
    ["color", "inherit"],
  ]) {
    if (!decls.some((d) => d[0] === p && d[1] === v)) problems.push(`no ${p}: ${v}`);
  }
  return problems;
}

test("source guard: the Gas title's label takes the heading's font and color, across the row", () => {
  // Guard on the guard: the shipped rule passes beside the grey field label
  // rule it outranks; a deleted rule, the rule without display: block, and a
  // color: var(--muted) or font-weight: 600 override later in the sheet (also
  // in a selector list or an @media block) each fail.
  const RULE = ".card__title > label { display: block; font: inherit; color: inherit; }";
  const FIELD = "label {\n  font-size: 14px;\n  font-weight: 600;\n  color: var(--muted);\n}";
  assert.deepEqual(titleLabelProblems(`${RULE}\n${FIELD}`), []);
  const bad = {
    "a deleted rule": FIELD,
    "no display: block": `${RULE.replace("display: block; ", "")}\n${FIELD}`,
    "a later color: var(--muted)": `${RULE}\n${FIELD}\n.card__title label { color: var(--muted); }`,
    "a later font-weight: 600": `${RULE}\n${FIELD}\n.field > .card__title > label { font-weight: 600; }`,
    "an override in a selector list": `${RULE}\n.result__label, .card__title>label { color: var(--muted); }`,
    "an override in an @media block": `${RULE}\n@media (max-width: 380px) {\n  .card__title > label { font-weight: 600; }\n}`,
  };
  for (const [what, css] of Object.entries(bad)) {
    assert.notDeepEqual(titleLabelProblems(css), [], `${what}, and the guard passed it`);
  }
  assert.deepEqual(
    titleLabelProblems(read("../css/styles.css")),
    [],
    "the Gas title's label no longer takes its heading's font and color (it goes back to the grey 14px/600 field label) or no longer spans the title row, so a tap beside the text focuses nothing",
  );
});

// A selector's specificity as one number: ids, then classes, attributes and
// pseudo-classes (a :not() counts its argument), then types and pseudo-elements.
function specificity(selector) {
  const s = selector.replace(/:not\(([^)]*)\)/g, " $1");
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+/g) ?? []).length;
  const types = (s.match(/(?:^|[\s>+~])[a-z][\w-]*|::[\w-]+/gi) ?? []).length;
  return ids * 1e4 + classes * 1e2 + types;
}

// Whether a compound selector's classes, :not() ones included, allow an
// element with exactly these classes. Anything else in it may match.
function compoundAllows(compound, classes) {
  const names = (s) => (s.match(/\.[\w-]+/g) ?? []).map((c) => c.slice(1));
  const negated = [...compound.matchAll(/:not\(([^)]*)\)/g)].flatMap((m) => names(m[1]));
  return (
    names(compound.replace(/:not\([^)]*\)/g, "")).every((c) => classes.includes(c)) &&
    !negated.some((c) => classes.includes(c))
  );
}

// The content every speed preset pseudo-element ends up with, as the cascade
// leaves it for a selected preset and an unselected one: specificity, then
// source order, with @media rules counted unconditionally. A selector with no
// .preset compound applies to both.
function presetMarks(css) {
  const STATES = { selected: ["preset", "is-active"], unselected: ["preset"] };
  const rules = cssRules(css);
  const out = {};
  for (const [state, classes] of Object.entries(STATES)) {
    const won = {};
    rules.forEach(({ selectors, decls }, order) => {
      const content = decls.filter(([p]) => p === "content").at(-1)?.[1];
      if (content === undefined) return;
      for (const sel of selectors) {
        const pseudo = sel.match(/::?(before|after)$/)?.[1];
        if (!pseudo || !/\.preset(?:__|(?![\w-]))/.test(sel)) continue;
        const parts = sel.split(" ").filter((p) => !/^[>+~]$/.test(p));
        const host = parts.find((p) => /\.preset(?![\w-])/.test(p.replace(/:not\([^)]*\)/g, "")));
        if (host && !compoundAllows(host, classes)) continue;
        const target = `${parts.at(-1).match(/\.(preset__name|preset__kw|preset)(?![\w-])/)?.[1] ?? "preset child"}::${pseudo}`;
        const rank = specificity(sel) * 1e4 + order;
        if (!won[target] || rank >= won[target].rank) won[target] = { rank, content };
      }
    });
    out[state] = Object.fromEntries(Object.entries(won).map(([t, w]) => [t, w.content]));
  }
  return out;
}

// Selected by more than color: the selected preset's name opens with a check,
// and no other preset pseudo-element, on either preset, draws anything.
function presetMarkProblems(css) {
  const marks = presetMarks(css);
  const name = marks.selected["preset__name::before"];
  const problems = /^"(?:\\2713|\u2713)/.test(name ?? "")
    ? []
    : [`the selected preset's name opens with ${name ?? "nothing"}, not the check`];
  for (const [state, drawn] of Object.entries(marks)) {
    for (const [target, v] of Object.entries(drawn)) {
      if (state === "selected" && target === "preset__name::before") continue;
      if (!/^(?:none|normal)$/.test(v)) problems.push(`the ${state} preset draws ${v} on ${target}`);
    }
  }
  return problems;
}

test("source guard: only the selected speed preset draws a mark, the check before its name", () => {
  // Guard on the guard: the shipped rule passes, and so does a later reset of
  // lower specificity it outranks; the check moved to the unselected preset
  // (same tokens), put on every preset, left unscoped, taken back off the
  // selected one by a later, stronger rule, a mark after the unselected name
  // and no check at all each fail.
  const CHECK = '.preset.is-active .preset__name::before { content: "\\2713\\00a0"; content: "\\2713\\00a0" / ""; }';
  assert.deepEqual(presetMarkProblems(CHECK), []);
  assert.deepEqual(presetMarkProblems(`${CHECK}\n.preset__name::before { content: none; }`), []);
  const bad = {
    "the check on the unselected preset": CHECK.replace(".preset.is-active", ".preset:not(.is-active)"),
    "the check on every preset": CHECK.replace(".preset.is-active ", ".preset "),
    "the check unscoped": CHECK.replace(".preset.is-active ", ""),
    "a stronger later rule taking it off": `${CHECK}\n.speed__row .preset.is-active .preset__name::before { content: none; }`,
    "a mark after the unselected name": `${CHECK}\n.preset:not(.is-active) .preset__name::after { content: "\\00a0\\2717"; }`,
    "no check at all": ".preset.is-active .preset__name { font-weight: 800; }",
  };
  for (const [what, css] of Object.entries(bad)) {
    assert.notDeepEqual(presetMarkProblems(css), [], `${what}, and the guard passed it`);
  }
  assert.deepEqual(
    presetMarkProblems(read("../css/styles.css")),
    [],
    "the selected speed preset no longer opens its name with a check, or another preset draws a mark, so the selection is told apart by color alone or the unselected preset looks selected",
  );
});

// boot() decides the Car tile's open state once, from the rule, on the numbers the fields will show.
function carTileBootProblems(src) {
  const body = bodyOf(src, "boot");
  const problems = [];
  const writes = body.match(/carTile"\)\.(?:open\s*=(?!=)|(?:set|remove|toggle)Attribute\("open")/g) ?? [];
  if (writes.length !== 1) problems.push(`boot() sets the Car tile's open state ${writes.length} times`);
  const merged = body.search(/^  if \(saved\) prefs = \{ \.\.\.prefs, \.\.\.savedCarNumbers\(saved, getCar\) \};$/m);
  if (merged === -1) problems.push("boot() no longer lets the saved record's numbers win over prefs");
  const asked = body.search(
    /^  if \(!tappedBeforeBoot\) \$\("carTile"\)\.open = carTileStartsOpen\(source, prefs\.mpg, prefs\.miPerKwh\);$/m,
  );
  if (asked === -1)
    problems.push(
      "boot() does not set the Car tile from carTileStartsOpen on the MPG and mi/kWh, on every path but a tap before the first boot()",
    );
  else if (asked < merged) problems.push("boot() asks carTileStartsOpen before the saved record's numbers land");
  else if (merged !== -1)
    problems.push(...firstBootProblems(body.slice(body.indexOf("\n", merged) + 1, body.indexOf("\n", asked))));
  if (asked !== -1 && !/[;}]\s*$/.test(body.slice(0, asked)))
    problems.push("the rule line is not a statement of its own in boot(), so the line above it can skip it");
  return problems;
}

// Runs boot()'s lines after the record merge, through the rule, on a stand-in tile: app open, a tap before it, then Reset.
function firstBootProblems(lines) {
  const problems = [];
  try {
    const run = new Function("$", "source", "prefs", "carTileStartsOpen", lines);
    const boot = (tile, ruleOpen) =>
      run(
        (id) => (id === "carTile" ? tile : null),
        "dataset",
        {},
        () => ruleOpen,
      );
    const untouched = { open: false, dataset: { prepaintOpen: "false" } };
    boot(untouched, true);
    if (!untouched.open) problems.push("the first boot() skips the rule on a tile nobody tapped");
    const firstVisit = { open: true, dataset: { prepaintOpen: "true" } };
    boot(firstVisit, true);
    if ("prepaintOpen" in untouched.dataset || "prepaintOpen" in firstVisit.dataset)
      problems.push(
        "the first boot() leaves the pre-paint's stamp on a tile nobody tapped, for a later boot() to read",
      );
    const tappedOpen = { open: true, dataset: { prepaintOpen: "false" } };
    boot(tappedOpen, false);
    if (!tappedOpen.open) problems.push("the first boot() folds a tile the user tapped open before it ran");
    const tappedShut = { open: false, dataset: { prepaintOpen: "true" } };
    boot(tappedShut, true);
    if (tappedShut.open) problems.push("the first boot() opens a tile the user folded before it ran");
    if ("prepaintOpen" in tappedShut.dataset)
      problems.push("the first boot() leaves the pre-paint's stamp for a later boot() to read");
    boot(tappedShut, true);
    if (!tappedShut.open)
      problems.push("a later boot() (Reset, removing the last car) keeps an earlier tap instead of asking the rule");
  } catch (e) {
    problems.push(`boot()'s lines between the record merge and the rule do not run on their own: ${e.message}`);
  }
  return problems;
}

test("source guard: boot() opens or folds the Car tile by carTileStartsOpen, after the record's numbers land", () => {
  // Guard on the guard: the shipped shape passes and every bad shape below fails.
  const MERGE = "  if (saved) prefs = { ...prefs, ...savedCarNumbers(saved, getCar) };";
  const READ = '  const prepaintOpen = $("carTile").dataset.prepaintOpen;';
  const DROP = '  delete $("carTile").dataset.prepaintOpen;';
  const RULE = '  if (!tappedBeforeBoot) $("carTile").open = carTileStartsOpen(source, prefs.mpg, prefs.miPerKwh);';
  const shipped = [
    "  const source = carTileSource(prefs.carId, car, saved);",
    '  if (source === "custom") {',
    '    $("tweak").open = true;',
    "  } else {",
    '    $("carName").textContent = "Select your car";',
    '    $("tweak").open = false;',
    "  }",
    MERGE,
    READ,
    DROP,
    '  const tappedBeforeBoot = prepaintOpen !== undefined && prepaintOpen !== String($("carTile").open);',
    RULE,
    "  writeDisplayValues();",
  ].join("\n");
  const fn = (body) => `function boot() {\n${body}\n}\n`;
  assert.deepEqual(carTileBootProblems(fn(shipped)), []);
  const bad = {
    "the rule asked before the record's numbers land": shipped
      .replace(`${MERGE}\n`, "")
      .replace(RULE, `${RULE}\n${MERGE}`),
    "the rule handed the battery for the mi/kWh": shipped.replace("prefs.miPerKwh)", "prefs.batteryKwh)"),
    "the empty state opening the tile itself": shipped.replace(
      '"Select your car";',
      '"Select your car";\n    $("carTile").open = true;',
    ),
    "the rule's answer flipped": shipped.replace("= carTileStartsOpen(", "= !carTileStartsOpen("),
    "the rule on one path only": shipped.replace(RULE, `  if (saved) ${RULE.trim()}`),
    "the rule under a braceless if on the line above": shipped.replace(RULE, `  if (source !== "none")\n${RULE}`),
    "no rule at all": shipped.replace(`${RULE}\n`, ""),
    "the stamp dropped before it is read": shipped.replace(`${READ}\n${DROP}`, `${DROP}\n${READ}`),
    "the stamp kept for a later boot()": shipped.replace(`${DROP}\n`, ""),
    "the stamp kept on a tile nobody tapped": shipped
      .replace(`${DROP}\n`, "")
      .replace(RULE, `  if (tappedBeforeBoot) ${DROP.trim()}\n${RULE}`),
    "the stamp kept on a tile found open": shipped.replace(DROP, `  if (!$("carTile").open) ${DROP.trim()}`),
    "the stamp kept when it says folded": shipped.replace(DROP, `  if (prepaintOpen === "true") ${DROP.trim()}`),
    "an untouched tile read as tapped": shipped.replace("prepaintOpen !== String(", "prepaintOpen === String("),
    "a later boot() reading a tap": shipped.replace("undefined &&", "undefined ||"),
  };
  for (const [what, body] of Object.entries(bad)) {
    assert.notDeepEqual(carTileBootProblems(fn(body)), [], `${what}, and the guard passed it`);
  }

  assert.deepEqual(
    carTileBootProblems(read("../js/main.js")),
    [],
    "boot() no longer sets the Car tile from carTileStartsOpen on the numbers the fields will show, or it undoes a tap made before the first boot(), or a later boot() keeps one",
  );
});
