// seo.test.mjs - what search engines and visitors need from every page on the
// site: one clear title, a working canonical, a sitemap that matches the
// pages, and no link that lands on a 404. Run with:  node --test
// Reads the shipped HTML as text, so a page added anywhere is covered.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

const REPO = new URL("../", import.meta.url);
const SITE = "https://shouldichargemycar.com";
const read = (rel) => readFileSync(new URL(rel, REPO), "utf8");

// Folders that are deployed but hold no pages, plus local-only scratch.
const SKIP_DIRS = new Set(["node_modules", "tmp", "test", "scripts", "screenshots", "icons", "data", "js", "css"]);
// Search Console's ownership file is a one-line token, not a page.
const isVerificationFile = (name) => /^google[0-9a-f]+\.html$/.test(name);

function pageFiles(dir = "") {
  const out = [];
  for (const name of readdirSync(new URL(dir || "./", REPO))) {
    const rel = dir + name;
    if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
    if (statSync(new URL(rel, REPO)).isDirectory()) out.push(...pageFiles(`${rel}/`));
    else if (name.endsWith(".html") && !isVerificationFile(name)) out.push(rel);
  }
  return out.sort();
}

// The path a page is served at: guides/x/index.html is /guides/x/.
const urlPathOf = (file) => `/${file.replace(/(^|\/)index\.html$/, "$1")}`;

const withoutComments = (html) => html.replace(/<!--[\s\S]*?-->/g, "");
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`, "i"))?.[1];
const tags = (html, name) =>
  [...withoutComments(html).matchAll(new RegExp(`<${name}\\b[^>]*>`, "gi"))].map((m) => m[0]);
const metaContent = (html, key, value) => {
  const tag = tags(html, "meta").find((t) => attr(t, key) === value);
  return tag ? attr(tag, "content") : undefined;
};
const canonicalOf = (html) => attr(tags(html, "link").find((t) => attr(t, "rel") === "canonical") ?? "", "href");
const isNoindex = (html) => /noindex/i.test(metaContent(html, "name", "robots") ?? "");
const headingLevels = (html) => [...withoutComments(html).matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]));

// Every same-site URL a page asks the browser to follow or fetch.
function internalRefs(html) {
  const refs = [];
  for (const name of ["a", "link", "script", "img", "source"]) {
    for (const t of tags(html, name)) {
      for (const a of ["href", "src"]) if (attr(t, a)) refs.push(attr(t, a));
      const srcset = attr(t, "srcset");
      if (srcset) refs.push(...srcset.split(",").map((s) => s.trim().split(/\s+/)[0]));
    }
  }
  const ogImage = metaContent(html, "property", "og:image");
  if (ogImage) refs.push(ogImage);
  return refs.filter((r) => !/^(mailto:|tel:|data:|javascript:|#)/i.test(r));
}

// The repo file a URL path is served from, or null for a directory link that
// would cost a redirect hop because it has no trailing slash.
function fileFor(pathname) {
  const path = decodeURIComponent(pathname);
  if (path.endsWith("/")) return `${path.slice(1)}index.html`;
  const last = path.split("/").pop();
  return last.includes(".") ? path.slice(1) : null;
}

const pages = pageFiles();
const indexable = pages.filter((p) => !isNoindex(read(p)));

const sitemapLocs = () => [...read("sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());

// Guard on the guard: if the walk misses the home page, every test below passes over nothing.
test("the page scan finds the home page", () => {
  assert.ok(pages.includes("index.html"), `the page walk found ${pages.join(", ") || "nothing"} and no home page`);
});

// A page with no title, two H1s, or a skipped heading level reads as a muddle to a crawler and a screen reader alike.
test("every page has one title, one description, one H1, and headings that never skip a level", () => {
  for (const file of pages) {
    const html = read(file);
    assert.match(html, /<title>[^<\s][^<]*<\/title>/, `${file} has no <title>, so search results show the bare URL`);
    assert.ok(
      (metaContent(html, "name", "description") ?? "").trim().length > 0,
      `${file} has no meta description, so Google writes its own snippet`,
    );
    const levels = headingLevels(html);
    assert.equal(
      levels.filter((l) => l === 1).length,
      1,
      `${file} should have exactly one <h1>, found ${levels.filter((l) => l === 1).length}`,
    );
    assert.equal(levels[0], 1, `${file} opens with an <h${levels[0]}> before its <h1>`);
    levels.forEach((level, i) => {
      if (i > 0)
        assert.ok(
          level <= levels[i - 1] + 1,
          `${file} jumps from <h${levels[i - 1]}> to <h${level}>, skipping a level`,
        );
    });
  }
});

// Two pages sharing a title or description compete with each other in results.
test("no two indexable pages share a title or a description", () => {
  const seen = { title: new Map(), description: new Map() };
  for (const file of indexable) {
    const html = read(file);
    const values = {
      title: html.match(/<title>([^<]*)<\/title>/)?.[1],
      description: metaContent(html, "name", "description"),
    };
    for (const [kind, value] of Object.entries(values)) {
      assert.ok(!seen[kind].has(value), `${file} repeats the ${kind} of ${seen[kind].get(value)}`);
      seen[kind].set(value, file);
    }
  }
});

// The canonical is the URL Google indexes, so it has to be the page's own clean address on the live domain.
test("every indexable page names its own address as canonical", () => {
  for (const file of indexable) {
    const expected = SITE + urlPathOf(file);
    assert.equal(canonicalOf(read(file)), expected, `${file} should be canonical at ${expected}`);
  }
});

// The sitemap is how Google finds pages nobody has linked to yet, so it must list them all and nothing else.
test("the sitemap lists exactly the indexable pages", () => {
  const listed = sitemapLocs();
  const expected = indexable.map((file) => SITE + urlPathOf(file));
  assert.deepEqual([...listed].sort(), [...expected].sort(), "the sitemap and the indexable pages on disk disagree");
  assert.equal(new Set(listed).size, listed.length, "the sitemap lists a page twice");
});

// A broken link or asset costs a visitor a 404 and costs a crawler a dead end.
test("every internal link and asset on every page resolves to a file", () => {
  for (const file of pages) {
    const html = read(file);
    for (const ref of internalRefs(html)) {
      const url = new URL(ref, SITE + urlPathOf(file));
      if (url.origin !== SITE) continue;
      const target = fileFor(url.pathname);
      assert.ok(target, `${file} links to ${ref}, a folder without its trailing slash, which costs a redirect`);
      assert.ok(existsSync(new URL(target, REPO)), `${file} links to ${ref}, but ${target} is not in the repo`);
    }
  }
});

// GitHub Pages serves 404.html at whatever URL was missing, so a relative link on it breaks one folder down.
test("the 404 page stays out of results and its links work from any depth", () => {
  const html = read("404.html");
  assert.ok(isNoindex(html), "the 404 page should be noindex so it never shows up in results");
  for (const ref of internalRefs(html)) {
    assert.ok(
      /^(https?:)?\/\//.test(ref) || ref.startsWith("/"),
      `404.html uses the relative link ${ref}, which breaks under /guides/missing/`,
    );
  }
});

// Alt text is what image search and screen readers read, and a declared size stops the image shifting the layout as it loads.
test("every image has alt text and a declared size", () => {
  for (const file of pages) {
    for (const img of tags(read(file), "img")) {
      assert.ok((attr(img, "alt") ?? "").trim().length > 0, `${file} has an image with no alt text: ${img}`);
      assert.ok(
        attr(img, "width") && attr(img, "height"),
        `${file} has an image with no width and height, which shifts the layout: ${img}`,
      );
    }
  }
});

// Structured data that fails to parse is ignored without a word, so a stray comma silently drops it.
test("every structured data block parses as JSON", () => {
  for (const file of pages) {
    const blocks = [...read(file).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    for (const [, json] of blocks) {
      assert.doesNotThrow(() => JSON.parse(json), `${file} has a structured data block that is not valid JSON`);
    }
  }
});

// A page edited without its dates tells Google and readers it hasn't changed, and one date changed alone contradicts the rest.
test("a page's dates agree everywhere it gives one", () => {
  for (const file of indexable) {
    const html = read(file);
    const modified = html.match(/"dateModified": "([^"]+)"/)?.[1];
    if (!modified) continue;
    const entry = read("sitemap.xml")
      .split("<url>")
      .find((u) => u.includes(`<loc>${SITE + urlPathOf(file)}</loc>`));
    assert.equal(
      entry?.match(/<lastmod>([^<]+)</)?.[1],
      modified,
      `the sitemap's lastmod for ${file} is not its dateModified`,
    );
    const shown = [
      metaContent(html, "property", "article:modified_time"),
      attr(tags(html, "time")[0] ?? "", "datetime"),
    ];
    for (const date of shown.filter(Boolean)) {
      assert.equal(date, modified, `${file} says ${date} in one place and ${modified} in its structured data`);
    }
  }
});

// A car link the calculator can't look up lands on "Pick your car", after the guide promised that car.
test("every car linked from a guide is in the calculator's list, in a year its row names", () => {
  const cars = new Map(JSON.parse(read("data/phevs.json")).cars.map((c) => [c.id, c]));
  let links = 0;
  for (const file of pages) {
    for (const [, id, label] of read(file).matchAll(/<a href="[^"]*#car=([^"]*)">([^<]*)</g)) {
      links++;
      const car = cars.get(id);
      assert.ok(car, `${file} links ${label} to ${id}, which isn't in the car list`);
      const name = `${car.make} ${car.model.split(" ")[0]}`;
      assert.ok(label.startsWith(name), `${file} links ${label} to a ${name}`);
      assert.ok(label.includes(car.year), `${file} links ${label} to the ${car.year} model`);
    }
    assert.doesNotMatch(
      read(file),
      /<th scope="row">(?!<a href="[^"]*#car=)[^\n]*\(20\d\d/,
      `${file} names a car that opens nothing`,
    );
  }
  assert.ok(links > 0, "no guide links to a car, so nothing was checked");
});
