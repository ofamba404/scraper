#!/usr/bin/env node
/**
 * Frame-by-frame motion capture of a live page (CDP screencast, every painted frame).
 *
 *   node capture-motion.mjs <url> <outDir> [--viewports phone-390,phone-384,phone-360,tablet-820,desktop-1440]
 *        [--config motion.config.json] [--intro-ms 4500] [--settle-ms 2500] [--max-auto 2]
 *
 * Per viewport: intro (from first commit), each interaction (open, inner scroll, close),
 * window scroll, and inner scroll containers. Writes frames, a contact sheet per capture
 * (needs ffmpeg), stills at 0/25/50/75/100% scroll, and motion-index.{json,md}.
 *
 * motion.config.json (optional; without it, menus [aria-expanded] and the first clickable
 * item in main are tried):
 *   { "interactions": [ { "name": "open-work", "open": ".card >> nth=0", "close": "Escape" } ],
 *     "scrollContainers": [".detail-body"] }
 * close may be a selector, "Escape", or "back".
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { launchBrowser } from '../lib/playwright-browser.mjs';
import { pickViewports, contextOptions, GL_ARGS, parseArgs, findScrollersInPage } from '../lib/viewports.mjs';
import { MOTION_SAMPLER } from '../lib/motion-sampler.mjs';

const { pos, opt } = parseArgs(process.argv.slice(2));
const [url, outArg] = pos;
if (!url || !outArg) {
  console.error('Usage: node capture-motion.mjs <url> <outDir> [--viewports ...] [--config motion.config.json] [--intro-ms 4500]');
  process.exit(1);
}
const outDir = path.resolve(outArg);
const introMs = +(opt['intro-ms'] || 4500);
const settleMs = +(opt['settle-ms'] || 2500);
const maxAuto = +(opt['max-auto'] || 2);
const config = opt.config ? JSON.parse(fs.readFileSync(opt.config, 'utf8')) : {};
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
fs.mkdirSync(outDir, { recursive: true });

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';

function contactSheet(dir, frames) {
  if (!hasFfmpeg || frames.length < 2) return null;
  const n = Math.min(12, frames.length);
  const pick = Array.from({ length: n }, (_, i) => frames[Math.round((i * (frames.length - 1)) / (n - 1))]);
  const tmp = fs.mkdtempSync(path.join(dir, '.sheet-'));
  pick.forEach((f, i) => fs.copyFileSync(path.join(dir, f), path.join(tmp, `${String(i).padStart(2, '0')}.jpg`)));
  const out = path.join(dir, 'contact-sheet.jpg');
  try {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(tmp, '%02d.jpg'),
      '-vf', `scale=320:-2,tile=${Math.min(6, n)}x${Math.ceil(n / 6)}:padding=4:color=white`, '-frames:v', '1', out]);
  } catch { return null; } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return out;
}

async function runViewport(browser, vpName, vp) {
  const vpDir = path.join(outDir, vpName);
  fs.rmSync(vpDir, { recursive: true, force: true });
  fs.mkdirSync(vpDir, { recursive: true });
  const ctx = await browser.newContext(contextOptions(vp));
  await ctx.addInitScript(MOTION_SAMPLER);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const captures = [];
  let seg = null; // { name, dir, t0, frames: [] }

  cdp.on('Page.screencastFrame', async (f) => {
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
    if (!seg) return;
    const ms = Math.max(0, Math.round(f.metadata.timestamp * 1000 - seg.t0));
    const name = `f${String(ms).padStart(6, '0')}.jpg`;
    fs.writeFileSync(path.join(seg.dir, name), Buffer.from(f.data, 'base64'));
    seg.frames.push(name);
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, everyNthFrame: 1, maxWidth: vp.width, maxHeight: vp.height });

  const begin = async (name, kind) => {
    const dir = path.join(vpDir, slug(name));
    fs.mkdirSync(dir, { recursive: true });
    seg = { name, kind, dir, t0: Date.now(), frames: [] };
    await page.evaluate((n) => window.__motionMark && window.__motionMark(n), name).catch(() => {});
  };
  const end = async (extra = {}) => {
    if (!seg) return;
    const s = seg; seg = null;
    const frames = [...new Set(s.frames)].sort();
    captures.push({ name: s.name, kind: s.kind, dir: path.relative(outDir, s.dir), frames: frames.length,
      firstMs: frames.length ? parseInt(frames[0].slice(1)) : null, lastMs: frames.length ? parseInt(frames.at(-1).slice(1)) : null,
      sheet: (() => { const c = contactSheet(s.dir, frames); return c ? path.relative(outDir, c) : null; })(), ...extra });
  };

  // 1. Intro from first commit (t0 = navigation start).
  seg = { name: 'intro', kind: 'intro', dir: path.join(vpDir, 'intro'), t0: Date.now(), frames: [] };
  fs.mkdirSync(seg.dir, { recursive: true });
  await page.goto(url, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForTimeout(introMs);
  await end();
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(vpDir, 'rest.png') });
  const startUrl = page.url();

  // Inner scroll helper: wheel over the container (real input), stills at fractions via scrollTop.
  async function captureInner(label, sel, nth = 0) {
    const loc = page.locator(sel).nth(nth);
    if (!(await loc.count())) return;
    await begin(`${label}-inner-${sel}`, 'scroll-inner');
    const box = await loc.boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, vp.height / 2));
      for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, vp.height * 0.4); await page.waitForTimeout(140); }
    }
    await page.waitForTimeout(600);
    await end({ selector: sel });
    const stills = [];
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      await loc.evaluate((el, p) => { el.scrollTop = (el.scrollHeight - el.clientHeight) * p; }, p).catch(() => {});
      await page.waitForTimeout(350);
      const f = path.join(vpDir, `${slug(label)}-inner-${Math.round(p * 100)}.png`);
      await page.screenshot({ path: f }); stills.push(path.relative(outDir, f));
    }
    captures.at(-1).stills = stills;
    await loc.evaluate((el) => { el.scrollTop = 0; }).catch(() => {});
  }

  // 2. Interactions (config or auto).
  let interactions = config.interactions || [];
  if (!interactions.length) {
    interactions = await page.evaluate((max) => {
      const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        return r.width > 8 && r.height > 8 && r.bottom > 0 && r.top < innerHeight && cs.visibility !== 'hidden' && cs.pointerEvents !== 'none'; };
      const sel = (el) => { const all = [...document.querySelectorAll(el.tagName)]; return `${el.tagName.toLowerCase()} >> nth=${all.indexOf(el)}`; };
      const out = [];
      const menus = [...document.querySelectorAll('button[aria-expanded], [aria-haspopup="true"], button[aria-controls], [class*="menu-toggle" i], [class*="hamburger" i]')].filter(vis);
      menus.slice(0, 1).forEach((el) => out.push({ name: 'menu-' + (el.getAttribute('aria-label') || el.textContent || 'toggle').trim().slice(0, 20), open: sel(el), close: 'toggle' }));
      const items = [...document.querySelectorAll('main [role="button"], main button, main a[href], [data-open], [data-work], main [tabindex="0"]')]
        .filter(vis).filter((el) => !(el.href && new URL(el.href, location.href).origin !== location.origin) && !out.some((o) => o.open === sel(el)));
      items.slice(0, Math.max(0, max - out.length)).forEach((el, i) => out.push({ name: `item-${i}-` + (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 20), open: sel(el), close: 'auto' }));
      return out;
    }, maxAuto).catch(() => []);
  }
  for (const it of interactions) {
    try {
      const loc = page.locator(it.open).first();
      if (!(await loc.count())) { captures.push({ name: it.name, kind: 'interaction', skipped: `not found: ${it.open}` }); continue; }
      await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      await begin(`${it.name}-open`, 'interaction-open');
      await (vp.hasTouch ? loc.tap({ timeout: 3000 }) : loc.click({ timeout: 3000 })).catch(() => loc.click({ force: true, timeout: 3000 }));
      await page.waitForTimeout(it.waitMs || settleMs);
      await end({ trigger: `${vp.hasTouch ? 'tap' : 'click'} ${it.open}`, urlAfter: page.url() });
      await page.screenshot({ path: path.join(vpDir, `${slug(it.name)}-opened.png`) });
      // Inner scrollers inside the opened state (e.g. a detail panel with a sticky image).
      const scrollers = (await page.evaluate(findScrollersInPage).catch(() => [])).slice(0, 1);
      for (const s of scrollers) await captureInner(it.name, s.sel, s.nth);
      await begin(`${it.name}-close`, 'interaction-close');
      const close = it.close || 'auto';
      if (close === 'Escape') await page.keyboard.press('Escape');
      else if (close === 'back') await page.goBack().catch(() => {});
      else if (close === 'toggle') await loc.click({ force: true, timeout: 3000 }).catch(() => {});
      else if (close !== 'auto') await page.locator(close).first().click({ timeout: 5000 });
      else {
        const btn = page.locator('[aria-label*="close" i]:visible, button:has-text("Close"):visible, [class*="close" i]:visible').first();
        if (await btn.count()) await btn.click({ timeout: 3000 }).catch(() => page.keyboard.press('Escape'));
        else if (page.url() !== startUrl) await page.goBack().catch(() => {});
        else await page.keyboard.press('Escape');
      }
      await page.waitForTimeout(it.waitMs || settleMs);
      await end({ trigger: `close: ${close}` });
      if (page.url() !== startUrl) { await page.goto(startUrl, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500); }
    } catch (e) {
      await end({ error: String(e.message || e).slice(0, 160) });
    }
  }

  // 3. Window scroll: real wheel input (scroll-linked motion), then stills at fractions.
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(400);
  await begin('scroll-window', 'scroll-window');
  await page.mouse.move(vp.width / 2, vp.height / 2);
  for (let i = 0; i < 14; i++) { await page.mouse.wheel(0, vp.height * 0.45); await page.waitForTimeout(140); }
  await page.waitForTimeout(600);
  await end();
  const stills = [];
  for (const p of [0, 0.25, 0.5, 0.75, 1]) {
    await page.evaluate((p) => { const s = document.scrollingElement; s.scrollTop = (s.scrollHeight - innerHeight) * p; }, p);
    await page.waitForTimeout(400);
    const f = path.join(vpDir, `scroll-${Math.round(p * 100)}.png`);
    await page.screenshot({ path: f }); stills.push(path.relative(outDir, f));
  }
  captures.at(-1).stills = stills;
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(400);

  // 4. Inner scroll containers on the resting page (window.scrollTo does not move these).
  const found = await page.evaluate(findScrollersInPage).catch(() => []);
  const inner = (config.scrollContainers || []).map((sel) => ({ sel, nth: 0 })).concat(found.slice(0, 2));
  for (const s of inner) await captureInner('page', s.sel, s.nth);

  const animations = await page.evaluate(() => window.__motionLog || []).catch(() => []);
  await cdp.send('Page.stopScreencast').catch(() => {});
  await ctx.close();
  return { viewport: vpName, ...vp, captures, animations };
}

const browser = await launchBrowser({ args: GL_ARGS });
const results = [];
for (const [name, vp] of pickViewports(opt.viewports)) {
  const t = Date.now();
  try { results.push(await runViewport(browser, name, vp)); }
  catch (e) { results.push({ viewport: name, error: String(e.message || e) }); }
  console.log(`[motion] ${name}: ${((Date.now() - t) / 1000).toFixed(1)}s`);
}
await browser.close();

// Dedupe animations per viewport into an inventory: segment + target + name.
for (const r of results) {
  const map = new Map();
  for (const a of r.animations || []) {
    const k = [a.segment, a.target, a.pseudo, a.name, a.durationMs, a.easing].join('|');
    const cur = map.get(k);
    if (cur) cur.count++; else map.set(k, { ...a, count: 1 });
  }
  r.inventory = [...map.values()];
  delete r.animations;
}
const index = { url, capturedAt: new Date().toISOString(), note: 'Frame file names are ms since the trigger. Inventory lists WAAPI/CSS animations and transitions seen; JS/rAF motion shows only in frames.', viewports: results };
fs.writeFileSync(path.join(outDir, 'motion-index.json'), JSON.stringify(index, null, 2));

const md = [`# Motion index`, '', `Source: ${url}`, `Captured: ${index.capturedAt}`, '', index.note, ''];
for (const r of results) {
  md.push(`## ${r.viewport}${r.width ? ` (${r.width}x${r.height})` : ''}`, '');
  if (r.error) { md.push(`Error: ${r.error}`, ''); continue; }
  md.push('| Capture | Kind | Frames | Span ms | Contact sheet | Notes |', '|---|---|---|---|---|---|');
  for (const c of r.captures) {
    md.push(`| ${c.name} | ${c.kind} | ${c.frames ?? 0} | ${c.firstMs ?? ''}–${c.lastMs ?? ''} | ${c.sheet ? `\`${c.sheet}\`` : (c.dir ? `\`${c.dir}/\`` : '')} | ${[c.trigger, c.skipped, c.error, c.stills ? `stills: ${c.stills.length}` : ''].filter(Boolean).join('; ')} |`);
  }
  const inv = r.inventory.filter((a) => a.durationMs && a.durationMs !== 'auto');
  if (inv.length) {
    md.push('', '| Segment | Target | Kind | Name / property | Duration | Delay | Easing | Animates |', '|---|---|---|---|---|---|---|---|');
    for (const a of inv.slice(0, 60)) md.push(`| ${a.segment} | \`${a.target}${a.pseudo}\` | ${a.kind} | ${a.name} | ${a.durationMs}ms | ${a.delayMs}ms | ${a.easing} | ${(a.props || []).join(', ')} |`);
    if (inv.length > 60) md.push('', `…${inv.length - 60} more in motion-index.json`);
  }
  md.push('');
}
fs.writeFileSync(path.join(outDir, 'motion-index.md'), md.join('\n'));
console.log(`[motion] wrote ${path.join(outDir, 'motion-index.md')}`);
