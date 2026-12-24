// Save the files an Awwwards / custom-built page is actually made of.
// Job A screenshots are not that. TrueKind validated with no stylesheets and no GSAP on window.
//
// Usage: node fetch-structure.mjs <url> <destDir>
// Writes destDir/ssr.html, destDir/css/*, destDir/stylesheets.json,
// destDir/root-font.json, destDir/scripts.json, destDir/usable.md

import fs from "fs/promises";
import path from "path";
import { launchBrowser } from "../lib/playwright-browser.mjs";

const url = process.argv[2];
const dest = process.argv[3];
if (!url || !dest) {
  console.error("Usage: node fetch-structure.mjs <url> <destDir>");
  process.exit(1);
}

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function absUrl(href, base) {
  try { return new URL(href, base).href; } catch { return null; }
}

async function fetchText(target) {
  const res = await fetch(target, { headers: { "user-agent": UA, accept: "text/html,text/css,*/*" }, redirect: "follow" });
  if (!res.ok) throw new Error(`${res.status} ${target}`);
  return { text: await res.text(), finalUrl: res.url };
}

function headLinks(html, base) {
  const head = html.slice(0, Math.max(0, html.toLowerCase().indexOf("</head>")));
  const links = [];
  const re = /<link\b[^>]*>/gi;
  for (const tag of head.match(re) || []) {
    const rel = /rel=["']([^"']+)["']/i.exec(tag)?.[1] || "";
    const as = /as=["']([^"']+)["']/i.exec(tag)?.[1] || "";
    const href = /href=["']([^"']+)["']/i.exec(tag)?.[1];
    const isCss = /stylesheet/i.test(rel) || (/preload/i.test(rel) && /style/i.test(as));
    if (!isCss || !href || href.startsWith("data:")) continue;
    const resolved = absUrl(href, base);
    if (resolved) links.push(resolved);
  }
  return [...new Set(links)];
}

function scriptSrcs(html, base) {
  const srcs = [];
  const re = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const resolved = absUrl(m[1], base);
    if (resolved) srcs.push(resolved);
  }
  return [...new Set(srcs)];
}

function countAttr(html, name) {
  const re = new RegExp(`\\b${name}\\b`, "g");
  return (html.match(re) || []).length;
}

const destAbs = path.resolve(dest);
await fs.mkdir(path.join(destAbs, "css"), { recursive: true });

const page = await fetchText(url);
const html = page.text;
await fs.writeFile(path.join(destAbs, "ssr.html"), html);

const links = headLinks(html, page.finalUrl);
const saved = [];
let i = 0;
for (const href of links) {
  i += 1;
  const file = `css/${String(i).padStart(2, "0")}.css`;
  try {
    const got = await fetchText(href);
    if (got.text.length > 8_000_000) {
      saved.push({ href, file, error: "over 8MB, not saved" });
      continue;
    }
    await fs.writeFile(path.join(destAbs, file), got.text);
    saved.push({ href, file, bytes: got.text.length });
  } catch (e) {
    saved.push({ href, file, error: e.message });
  }
}
await fs.writeFile(path.join(destAbs, "stylesheets.json"), JSON.stringify(saved, null, 2));

const scripts = scriptSrcs(html, page.finalUrl);
await fs.writeFile(path.join(destAbs, "scripts.json"), JSON.stringify(scripts, null, 2));

const surface = {
  dataParallax: countAttr(html, "data-parallax-speed"),
  dataSplit: countAttr(html, "data-split"),
  canvas: (html.match(/<canvas\b/gi) || []).length,
  rive: /\.riv\b|@rive-app|rive\.app/i.test(html),
  lottie: /lottie|bodymovin/i.test(html),
  shopify: /shopify-section|cdn\.shopify/i.test(html),
  webflow: /data-wf-|w-nav/i.test(html),
  nuxt: /__NUXT__|\/_nuxt\//i.test(html),
  next: /__NEXT_DATA__|\/_next\//i.test(html),
  framer: /data-framer|framerusercontent/i.test(html),
  utility: (html.match(/\b(?:sm:|md:|lg:|xl:|px-|py-|text-\[|gap-)/g) || []).length,
  transitionLib: /barba|swup|highway\.js/i.test(html),
};

let rootFont = null;
let windowGsap = null;
let browser = null;
try {
  browser = await launchBrowser();
  const ctx = await browser.newContext({ userAgent: UA });
  const tab = await ctx.newPage();
  rootFont = {};
  for (const width of [1440, 390]) {
    await tab.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await tab.goto(page.finalUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
    await tab.waitForTimeout(1500);
    const measured = await tab.evaluate(() => ({
      fontSize: getComputedStyle(document.documentElement).fontSize,
      gsap: Boolean(window.gsap),
    }));
    rootFont[String(width)] = measured.fontSize;
    windowGsap = measured.gsap;
  }
} catch (e) {
  rootFont = { error: e.message };
} finally {
  if (browser) await browser.close();
}

await fs.writeFile(path.join(destAbs, "root-font.json"), JSON.stringify(rootFont, null, 2));

const head = html.slice(0, Math.max(0, html.toLowerCase().indexOf("</head>")));
const inlineBytes = [...head.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].reduce((n, m) => n + m[1].length, 0);
const cssOk = saved.filter((s) => s.bytes > 0);
const cssReady = cssOk.length > 0 || inlineBytes > 2000;
const runtime = surface.rive || surface.lottie || surface.canvas > 2;
let verdict = "source";
if (!cssReady && surface.utility > 20) verdict = "computed-only";
else if (!cssReady && runtime) verdict = "runtime";
else if (!cssReady) verdict = "insufficient";
else if (runtime) verdict = "source+runtime";

const seen = Object.entries(surface).filter(([, v]) => v === true || (typeof v === "number" && v > 0)).map(([k, v]) => `${k}=${v}`);
const lines = [
  "# Structure pack",
  "",
  `URL: ${page.finalUrl}`,
  `Verdict: ${verdict}`,
  `Stylesheets saved: ${cssOk.length} of ${saved.length}. Inline head CSS: ${inlineBytes} bytes`,
  `Root font: ${rootFont && !rootFont.error ? `1440 ${rootFont["1440"]}, 390 ${rootFont["390"]}` : "not measured"}`,
  `window.gsap: ${windowGsap === null ? "not measured" : windowGsap ? "yes" : "no"}`,
  `Signals: ${seen.join(", ") || "none recognized"}`,
  "",
  "Obey the verdict. A green Job A validate does not override it. The meaning of each verdict is in the scrape-site skill, docs/CLASSIFY.md.",
  "",
];
if (verdict === "source" || verdict === "source+runtime") {
  lines.push("Layout CSS is in this folder. Build from it. Do not redraw sections from screenshots.");
}
if (verdict === "computed-only") {
  lines.push("No stylesheet. The source is computed style at 1440 and at 390. One viewport does not contain the other breakpoint.");
}
if (verdict === "runtime" || verdict === "source+runtime") {
  lines.push("Part of the page is a canvas, Rive, or Lottie runtime. Save that asset. Do not trace it by hand.");
}
if (verdict === "insufficient") {
  lines.push("This pack does not contain the layout. Stop. Do not invent the page from a screenshot. Say which file is missing.");
}
if (windowGsap === false && (surface.dataParallax || surface.dataSplit || runtime || surface.next || surface.nuxt)) {
  lines.push("Motion is on the page and GSAP is not on window. Grep the bundles in scripts.json for the timeline. Do not invent durations or eases.");
}
if (surface.transitionLib) {
  lines.push("A page-transition library is present. Read it before replacing the navigation with a fade.");
}
if (!seen.length && verdict === "source") {
  lines.push("No known stack marker. The CSS is still the source. If a later measurement is missing from these files, fetch that file. Do not guess a new framework's behavior.");
}
lines.push("The operator chooses color, copy, and photographs.");
await fs.writeFile(path.join(destAbs, "usable.md"), lines.join("\n") + "\n");

console.log(lines.filter(Boolean).join("\n"));
if (verdict === "insufficient") process.exit(1);
