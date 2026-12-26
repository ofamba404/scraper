// Port gate: website-agnostic reference vs port check, per section, at 1440 + 390.
// Measures section heights, root font-size, optional custom frame probes, sliders,
// split lines, console errors, and paired screenshots of each section.
//
// Usage:
//   node port-gate.mjs <refUrl> <portUrl> <outDir> [ids=hero,about,...] [rootSel=body] [--probes probes.json]
//
// Optional probes.json: { "card": ".my-card-media", "slide": ".gallery-slide" }
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchBrowser, createStealthContext } from '../lib/playwright-browser.mjs';
import { GL_ARGS, parseArgs } from '../lib/viewports.mjs';
import { closePopups, waitForPreloaderGone } from '../lib/page-prep.mjs';

const { pos, opt } = parseArgs(process.argv.slice(2));
const [REF, PORT, outArg, idsArg, rootSel = 'body'] = pos;
if (!REF || !PORT || !outArg) {
  console.error('usage: node port-gate.mjs <refUrl> <portUrl> <outDir> [ids] [rootSel] [--probes probes.json]');
  process.exit(1);
}
const probes = opt.probes ? JSON.parse(readFileSync(path.resolve(opt.probes), 'utf8')) : {};
const out = path.resolve(outArg);
mkdirSync(out, { recursive: true });

const browser = await launchBrowser({ args: GL_ARGS });
const report = {};
try {
  for (const [vk, vp] of [['d', { width: 1440, height: 900 }], ['m', { width: 390, height: 844 }]]) {
    for (const [site, url] of [['ref', REF], ['port', PORT]]) {
      const ctx = await createStealthContext(browser, {
        viewport: vp,
        isMobile: vk === 'm',
        hasTouch: vk === 'm',
      });
      const page = await ctx.newPage();
      const errors = [];
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
      page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));

      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
      await waitForPreloaderGone(page);
      await closePopups(page, { afterLoad: true });
      await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
      await page.waitForTimeout(1500);

      const total = await page.evaluate(() => Math.min(document.documentElement.scrollHeight, window.innerHeight * 14));
      for (let y = 0; y < total; y += Math.round(vp.height * 0.6)) {
        await page.evaluate((yy) => window.scrollTo(0, yy), y);
        await page.waitForTimeout(200);
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(400);

      const m = await page.evaluate(({ rootSel, probes }) => {
        const box = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { h: Math.round(r.height), w: Math.round(r.width), top: Math.round(r.top + scrollY) };
        };
        const stem = (el, i) => {
          if (el.id) return el.id;
          const attr = el.getAttribute('data-section') || el.getAttribute('data-section-type');
          if (attr) return attr + (i ? `-${i}` : '');
          const cls = [...el.classList].find((c) => c.includes('-module') || c.includes('section'));
          const name = cls ? cls.split(/[-_]module/)[0] : el.tagName.toLowerCase();
          return name + (i ? `-${i}` : '');
        };
        const idd = [...document.querySelectorAll('section[id]')];
        const nodes = idd.length >= 2
          ? [...idd, ...document.querySelectorAll('footer')]
          : [...document.querySelectorAll('header, main > section, main > article, section, footer')];
        const sections = {};
        const used = {};
        for (const el of nodes) {
          if (/cookie|consent|modal/i.test(String(el.className || ''))) continue;
          const b = box(el);
          if (!b || b.h < 20) continue;
          let id = stem(el, 0);
          if (sections[id]) {
            used[id] = (used[id] || 1) + 1;
            id = stem(el, used[id]);
          }
          sections[id] = b;
        }
        const frames = {};
        for (const [k, sel] of Object.entries(probes || {})) {
          frames[k] = box(document.querySelector(sel));
        }
        return {
          html: getComputedStyle(document.documentElement).fontSize,
          root: getComputedStyle(document.querySelector(rootSel) || document.documentElement).fontSize,
          total: document.documentElement.scrollHeight,
          sections,
          frames,
          swipers: document.querySelectorAll('.swiper-initialized').length,
          lines: document.querySelectorAll('.masking-text, .line, .split-line').length,
          canvases: document.querySelectorAll('canvas').length,
        };
      }, { rootSel, probes });

      report[`${site}-${vk}`] = { ...m, errors };
      const ids = idsArg ? idsArg.split(',') : Object.keys(m.sections);
      for (const id of ids) {
        const s = m.sections[id];
        if (!s) continue;
        await page.evaluate((y) => window.scrollTo(0, y), Math.max(0, s.top - 60));
        await page.waitForTimeout(1000);
        await page.screenshot({ path: path.join(out, `${site}-${vk}-${id}.png`) });
      }
      await ctx.close();
    }
  }
} finally {
  await browser.close().catch(() => {});
}

writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));

for (const vk of ['d', 'm']) {
  const a = report[`ref-${vk}`];
  const b = report[`port-${vk}`];
  const htmlGap = a.html !== b.html ? '  << html' : '';
  console.log(`\n== ${vk === 'd' ? 1440 : 390}  html ref ${a.html} port ${b.html}${htmlGap}  root ref ${a.root} port ${b.root}  total ref ${a.total} port ${b.total}`);
  for (const key of Object.keys(probes)) {
    const x = a.frames?.[key];
    const y = b.frames?.[key];
    if (!x && !y) continue;
    const dw = x && y && x.w ? (((y.w - x.w) / x.w) * 100).toFixed(1) : '-';
    const dh = x && y && x.h ? (((y.h - x.h) / x.h) * 100).toFixed(1) : '-';
    console.log(`${key.padEnd(14)} ref ${x ? `${x.w}x${x.h}` : '-'}  port ${y ? `${y.w}x${y.h}` : '-'}  w ${dw}%  h ${dh}%${Math.abs(+dw) > 2 || Math.abs(+dh) > 2 ? '  <<' : ''}`);
  }
  const ids = idsArg ? idsArg.split(',') : Object.keys(a.sections);
  for (const id of ids) {
    const x = a.sections[id]?.h;
    const y = b.sections[id]?.h;
    const d = x && y ? (((y - x) / x) * 100).toFixed(1) : '-';
    console.log(`${id.padEnd(14)} ref ${String(x ?? '-').padStart(5)}  port ${String(y ?? '-').padStart(5)}  ${d}%${Math.abs(+d) > 2 ? '  <<' : ''}`);
  }
  console.log(`swipers ref ${a.swipers} port ${b.swipers} | split lines ref ${a.lines} port ${b.lines} | canvases ref ${a.canvases} port ${b.canvases} | port errors ${JSON.stringify(b.errors)}`);
}
