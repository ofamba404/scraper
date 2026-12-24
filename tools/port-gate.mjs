// Port gate: reference vs port, per section, 1440 + 390. Heights, root font-size, sliders, split lines,
// console errors, and paired screenshots of each section.
// Usage: node port-gate.mjs <refUrl> <portUrl> <outDir> [ids=intro,ingredients,...] [rootSel=.tk-page]
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const [REF, PORT, outArg, idsArg, rootSel = ".tk-page"] = process.argv.slice(2);
if (!REF || !PORT || !outArg) {
  console.error("usage: node port-gate.mjs <refUrl> <portUrl> <outDir> [ids] [rootSel]");
  process.exit(1);
}
const out = path.resolve(outArg);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });
const report = {};
for (const [vk, vp] of [["d", { width: 1440, height: 900 }], ["m", { width: 390, height: 844 }]]) {
  for (const [site, url] of [["ref", REF], ["port", PORT]]) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vk === "m", hasTouch: vk === "m" });
    const page = await ctx.newPage();
    const errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 200)));
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    await page.goto(url, { waitUntil: "networkidle", timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(6000);
    const total = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < total; y += Math.round(vp.height * 0.6)) {
      await page.evaluate((y) => window.scrollTo(0, y), y);
      await page.waitForTimeout(250);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(400);
    const cloudSample = await page.evaluate(async () => {
      const section = document.querySelector("[class*='ImagesCloud'][class*='__section']");
      const clouds = [...document.querySelectorAll("[class*='ImagesCloud'][class*='__expander']")];
      if (!section || !clouds.length) return null;
      const top = section.getBoundingClientRect().top + scrollY;
      window.scrollTo(0, Math.max(0, top - 40));
      await new Promise((r) => setTimeout(r, 2500));
      const transforms = new Set(clouds.map((el) => getComputedStyle(el).transform));
      window.scrollTo(0, 0);
      return { n: clouds.length, transforms: transforms.size };
    });
    const m = await page.evaluate((rootSel) => {
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { h: Math.round(r.height), w: Math.round(r.width), top: Math.round(r.top + scrollY) };
      };
      const stem = (el, i) => {
        if (el.id) return el.id;
        const cls = [...el.classList].find((c) => c.includes("-module-scss-module__"));
        const name = cls ? cls.split("-module")[0] : el.tagName.toLowerCase();
        return name + (i ? "-" + i : "");
      };
      const idd = [...document.querySelectorAll("section[id]")];
      const nodes = idd.length >= 2
        ? [...idd, ...document.querySelectorAll("footer")]
        : [...document.querySelectorAll("[class*='Hero-module'][class*='__hero'], main section, footer")];
      const sections = {};
      const used = {};
      for (const el of nodes) {
        if (String(el.className).includes("Cookie")) continue;
        let id = stem(el, 0);
        if (sections[id]) {
          used[id] = (used[id] || 1) + 1;
          id = stem(el, used[id]);
        }
        sections[id] = box(el);
      }
      const card = document.querySelector("[class*='ActionCard'][class*='__media']");
      const slide = document.querySelector("[class*='SectionLargeGallery'][class*='__slide']");
      return {
        html: getComputedStyle(document.documentElement).fontSize,
        root: getComputedStyle(document.querySelector(rootSel) || document.documentElement).fontSize,
        total: document.documentElement.scrollHeight,
        sections,
        frames: {
          card: box(card),
          slide: box(slide),
          cloud: null,
        },
        swipers: document.querySelectorAll(".swiper-initialized").length,
        lines: document.querySelectorAll(".masking-text, .line").length,
      };
    }, rootSel);
    m.frames.cloud = cloudSample;
    report[`${site}-${vk}`] = { ...m, errors };
    const ids = idsArg ? idsArg.split(",") : Object.keys(m.sections);
    for (const id of ids) {
      const s = m.sections[id];
      if (!s) continue;
      await page.evaluate((y) => window.scrollTo(0, y), Math.max(0, s.top - 60));
      await page.waitForTimeout(1800);
      await page.screenshot({ path: path.join(out, `${site}-${vk}-${id}.png`) });
    }
    await ctx.close();
  }
}
await browser.close();
writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 1));

for (const vk of ["d", "m"]) {
  const a = report[`ref-${vk}`], b = report[`port-${vk}`];
  const htmlGap = a.html !== b.html ? "  << html" : "";
  console.log(`\n== ${vk === "d" ? 1440 : 390}  html ref ${a.html} port ${b.html}${htmlGap}  root ref ${a.root} port ${b.root}  total ref ${a.total} port ${b.total}`);
  for (const key of ["card", "slide"]) {
    const x = a.frames?.[key], y = b.frames?.[key];
    if (!x && !y) continue;
    const dw = x && y ? (((y.w - x.w) / x.w) * 100).toFixed(1) : "-";
    const dh = x && y ? (((y.h - x.h) / x.h) * 100).toFixed(1) : "-";
    console.log(`${key.padEnd(14)} ref ${x ? x.w + "x" + x.h : "-"}  port ${y ? y.w + "x" + y.h : "-"}  w ${dw}%  h ${dh}%${Math.abs(+dw) > 2 || Math.abs(+dh) > 2 ? "  <<" : ""}`);
  }
  const ca = a.frames?.cloud, cb = b.frames?.cloud;
  if (ca || cb) {
    const stacked = ca && cb && ca.n > 1 && cb.transforms < ca.transforms;
    console.log(`${"cloud".padEnd(14)} ref ${ca ? ca.n + " / " + ca.transforms + " transforms" : "-"}  port ${cb ? cb.n + " / " + cb.transforms + " transforms" : "-"}${stacked ? "  << stacked" : ""}`);
  }
  const ids = idsArg ? idsArg.split(",") : Object.keys(a.sections);
  for (const id of ids) {
    const x = a.sections[id]?.h, y = b.sections[id]?.h;
    const d = x && y ? (((y - x) / x) * 100).toFixed(1) : "-";
    console.log(`${id.padEnd(14)} ref ${String(x ?? "-").padStart(5)}  port ${String(y ?? "-").padStart(5)}  ${d}%${Math.abs(+d) > 2 ? "  <<" : ""}`);
  }
  console.log(`swipers ref ${a.swipers} port ${b.swipers} | split lines ref ${a.lines} port ${b.lines} | port errors ${JSON.stringify(b.errors)}`);
}
