#!/usr/bin/env node
/**
 * Source vs port visual compare. Run before showing a port to the user.
 *
 *   node compare.mjs <sourceUrl> <portUrl> <outDir> [--pages "/|/,/works|/works"]
 *        [--viewports phone-390,phone-384,phone-360,tablet-820,desktop-1440] [--wait 3500]
 *        [--mask-media] [--selectors "h1,h2,p,nav a,button"] [--threshold 1] [--verbose]
 *
 * By default stdout and the top of report.md are a short summary plus a FLAGGED
 * list of frames whose pixel diff exceeds --threshold (percent, default 1).
 * All side/diff/source/port PNGs stay on disk. Use --verbose to print every frame.
 *
 * States per viewport and page: rest, window mid-scroll (50%), and inner mid-scroll
 * (largest overflow container at 50%; window.scrollTo never moves these).
 * Writes <state>.side.png (source | port | diff), <state>.diff.png, report.md, report.json.
 * --mask-media hides img/video/canvas/background images to compare layout when the
 * port uses different artwork (it should).
 */
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { launchBrowser } from '../lib/playwright-browser.mjs';
import { pickViewports, contextOptions, GL_ARGS, parseArgs, findScrollersInPage } from '../lib/viewports.mjs';

const { pos, opt } = parseArgs(process.argv.slice(2));
const [srcUrl, portUrl, outArg] = pos;
if (!srcUrl || !portUrl || !outArg) {
  console.error('Usage: node compare.mjs <sourceUrl> <portUrl> <outDir> [--pages "/|/"] [--viewports ...] [--mask-media] [--threshold 1] [--verbose]');
  process.exit(1);
}
const outDir = path.resolve(outArg);
fs.mkdirSync(outDir, { recursive: true });
const waitMs = +(opt.wait || 3500);
const threshold = opt.threshold === true || opt.threshold == null || opt.threshold === '' ? 1 : Number(opt.threshold);
if (Number.isNaN(threshold)) {
  console.error('Invalid --threshold (expected a number, percent of pixels that differ)');
  process.exit(1);
}
const verbose = !!opt.verbose;
const pages = (opt.pages && opt.pages !== true ? opt.pages : '|').split(',').map((p) => {
  const [a, b] = p.split('|'); return [a || '', b ?? a ?? ''];
});
const selectors = (opt.selectors && opt.selectors !== true ? opt.selectors : 'body,h1,h2,h3,p,nav a,header a,button,footer,li').split(',').map((s) => s.trim());
const MASK = 'img,video,canvas,picture,svg image{visibility:hidden!important}*{background-image:none!important}';
const FREEZE = '*{caret-color:transparent!important}';
const join = (base, p) => (p ? new URL(p, base).href : base);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'home';

async function open(browser, vp, url) {
  const ctx = await browser.newContext(contextOptions(vp));
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  await page.waitForTimeout(waitMs);
  await page.addStyleTag({ content: FREEZE + (opt['mask-media'] ? MASK : '') }).catch(() => {});
  return { ctx, page };
}

function fonts(page) {
  return page.evaluate((sels) => {
    const out = {};
    for (const s of sels) {
      const el = [...document.querySelectorAll(s)].find((e) => { const r = e.getBoundingClientRect(); return r.width && r.height && (e.textContent || '').trim(); });
      if (!el) { out[s] = null; continue; }
      const cs = getComputedStyle(el);
      out[s] = { family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), stack: cs.fontFamily, weight: cs.fontWeight, size: cs.fontSize, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing, sample: el.textContent.trim().slice(0, 30) };
    }
    const loaded = document.fonts ? [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family.replace(/["']/g, '')} ${f.weight}`) : [];
    return { elements: out, loaded: [...new Set(loaded)] };
  }, selectors).catch(() => ({ elements: {}, loaded: [] }));
}

async function setState(page, state) {
  if (state === 'rest') { await page.evaluate(() => scrollTo(0, 0)); return 'top'; }
  if (state === 'mid-window') {
    return page.evaluate(() => { const s = document.scrollingElement; const max = s.scrollHeight - innerHeight; s.scrollTop = max / 2; return max > 0 ? `scrollTop ${Math.round(max / 2)}/${max}` : 'window does not scroll'; });
  }
  const sc = (await page.evaluate(findScrollersInPage, 0.15).catch(() => []))[0];
  if (!sc) return 'no inner scroller';
  await page.locator(sc.sel).nth(sc.nth).evaluate((el) => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2; });
  return `${sc.sel} at 50%`;
}

const readPng = (f) => PNG.sync.read(fs.readFileSync(f));
function pad(img, w, h) {
  const o = new PNG({ width: w, height: h }); o.data.fill(255);
  PNG.bitblt(img, o, 0, 0, img.width, img.height, 0, 0); return o;
}
function diffAndSide(aFile, bFile, base) {
  const a0 = readPng(aFile), b0 = readPng(bFile);
  const w = Math.max(a0.width, b0.width), h = Math.max(a0.height, b0.height);
  const a = pad(a0, w, h), b = pad(b0, w, h), d = new PNG({ width: w, height: h });
  const n = pixelmatch(a.data, b.data, d.data, w, h, { threshold: 0.1, alpha: 0.3 });
  fs.writeFileSync(`${base}.diff.png`, PNG.sync.write(d));
  const gap = 12, side = new PNG({ width: w * 3 + gap * 2, height: h }); side.data.fill(255);
  [a, b, d].forEach((img, i) => PNG.bitblt(img, side, 0, 0, w, h, i * (w + gap), 0));
  fs.writeFileSync(`${base}.side.png`, PNG.sync.write(side));
  return +(100 * n / (w * h)).toFixed(2);
}

const browser = await launchBrowser({ args: GL_ARGS });
const rows = [];
const fontRows = [];
for (const [vpName, vp] of pickViewports(opt.viewports)) {
  for (const [sp, pp] of pages) {
    const tag = `${vpName}-${slug(sp)}`;
    const [S, P] = await Promise.all([open(browser, vp, join(srcUrl, sp)), open(browser, vp, join(portUrl, pp))]);
    const [fs1, fs2] = await Promise.all([fonts(S.page), fonts(P.page)]);
    for (const sel of selectors) {
      const x = fs1.elements[sel], y = fs2.elements[sel];
      if (!x && !y) continue;
      const diffs = !x || !y ? ['missing on one side'] : ['family', 'weight', 'size', 'lineHeight', 'letterSpacing'].filter((k) => x[k] !== y[k]);
      if (diffs.length) fontRows.push({ viewport: vpName, page: sp || '/', selector: sel, differs: diffs.join(', '), source: x, port: y });
    }
    for (const state of ['rest', 'mid-window', 'mid-inner']) {
      const [ns, np] = await Promise.all([setState(S.page, state), setState(P.page, state)]);
      if (state === 'mid-inner' && ns === 'no inner scroller' && np === 'no inner scroller') continue;
      await Promise.all([S.page.waitForTimeout(500), P.page.waitForTimeout(500)]);
      const base = path.join(outDir, `${tag}-${state}`);
      await Promise.all([S.page.screenshot({ path: `${base}.source.png` }), P.page.screenshot({ path: `${base}.port.png` })]);
      const pct = diffAndSide(`${base}.source.png`, `${base}.port.png`, base);
      const flagged = pct > threshold;
      rows.push({ viewport: vpName, page: sp || '/', state, diffPct: pct, source: ns, port: np, side: path.relative(outDir, `${base}.side.png`), flagged });
      if (verbose || flagged) console.log(`[compare] ${tag} ${state}: ${pct}% differ${flagged ? '  FLAGGED' : ''}`);
    }
    rows.push({ fonts: true, viewport: vpName, page: sp || '/', sourceLoaded: fs1.loaded, portLoaded: fs2.loaded });
    await Promise.all([S.ctx.close(), P.ctx.close()]);
  }
}
await browser.close();

const shots = rows.filter((r) => !r.fonts);
const flagged = shots.filter((r) => r.flagged);
const result = flagged.length ? 'FAIL' : 'PASS';
const summary = [
  '# Compare report',
  '',
  `**${result}** — ${flagged.length} of ${shots.length} frame(s) flagged (diff > ${threshold}%). ${fontRows.length} font difference(s).`,
  `Source: ${srcUrl}`,
  `Port: ${portUrl}`,
  `Run: ${new Date().toISOString()}${opt['mask-media'] ? ' · media masked' : ''} · threshold ${threshold}%`,
  '',
  '## FLAGGED',
  '',
];
if (!flagged.length) summary.push('None.');
else {
  summary.push('| Viewport | Page | State | Diff % | Side-by-side |', '|---|---|---|---|---|');
  for (const r of flagged) summary.push(`| ${r.viewport} | ${r.page} | ${r.state} | ${r.diffPct} | \`${r.side}\` |`);
}
summary.push('', 'Read this summary and open only the FLAGGED `*.side.png` frames. All source/port/diff/side PNGs remain on disk and in report.json. The % is a pointer, not a visual pass mark.', '');
const md = [...summary,
  '## Fonts (computed, first visible element per selector)', ''];
if (!fontRows.length) md.push('No differences.');
else {
  md.push('| Viewport | Page | Selector | Differs | Source | Port |', '|---|---|---|---|---|---|');
  const f = (v) => (v ? `${v.family} ${v.weight} ${v.size}/${v.lineHeight} ls ${v.letterSpacing}` : '—');
  for (const r of fontRows) md.push(`| ${r.viewport} | ${r.page} | \`${r.selector}\` | ${r.differs} | ${f(r.source)} | ${f(r.port)} |`);
}
const lf = rows.find((r) => r.fonts);
if (lf) md.push('', `Loaded webfonts (source): ${lf.sourceLoaded.join(', ') || 'none'}`, '', `Loaded webfonts (port): ${lf.portLoaded.join(', ') || 'none'}`,
  '', 'A family in the computed stack that is not in the loaded list is rendering in a fallback.');
fs.writeFileSync(path.join(outDir, 'report.md'), md.join('\n') + '\n');
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ srcUrl, portUrl, threshold, result, flagged, shots, fonts: fontRows, loaded: rows.filter((r) => r.fonts) }, null, 2));
console.log(summary.join('\n'));
if (verbose) {
  console.log('\n## All frames');
  for (const r of shots) console.log(`  ${r.viewport} ${r.page} ${r.state}: ${r.diffPct}%  ${r.side}`);
}
console.log(`[compare] wrote ${path.join(outDir, 'report.md')} (${shots.length} frames on disk)`);
