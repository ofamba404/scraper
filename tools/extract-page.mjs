// extract-page.mjs
// Standalone:  node extract-page.mjs <url> [outDir]
// Or import { extractPage } from './extract-page.mjs' and call it per URL.
import { devices } from 'playwright';
import { launchBrowser, createStealthContext } from '../lib/playwright-browser.mjs';
import { loadSiteConfig } from '../lib/load-site-config.mjs';
import { closePopups, scrollToLazyLoad, waitForPreloaderGone } from '../lib/page-prep.mjs';
import { GL_ARGS } from '../lib/viewports.mjs';
import { runPool, withRetry } from '../lib/async-pool.mjs';
import {
  unwrapProxyUrl,
  shouldCollectAsset,
  sniffAssetExt,
  classifySubfolder,
  namePrefixForSubfolder,
  isLottieJson,
  isGltfJson,
} from '../lib/asset-utils.mjs';
import { WEBGL_INTERCEPTOR_INIT_SCRIPT, saveCapturedShaders } from '../lib/webgl-interceptor.mjs';
import { shouldDownloadBundle, analyzeBundles, writeBundleAnalysis } from '../lib/bundle-analyzer.mjs';
import { unpackSourcemap } from '../lib/sourcemap-unpacker.mjs';
import {
  captureCanvases,
  captureChromeBehavior,
  captureStackingMap,
  captureTransitions,
  captureComputedVariables,
  captureInlineSvgs,
  captureMotion,
  capturePalette,
  captureSectionScreenshots,
  captureSectionStyles,
  captureTypography,
  collectComputedBackgroundUrls,
  tagExtractSections,
  writeInspoIndex,
} from '../lib/inspo-capture.mjs';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';

// Collection/product/Awwwards pages rarely reach networkidle (analytics, lazy images, WebGL loops).
const PAGE_GOTO_OPTIONS = { waitUntil: 'domcontentloaded', timeout: 120000 };
const SWEEP_TIMEOUT_MS = 120000;
const DOWNLOAD_CONCURRENCY = 6;

function withTimeout(promise, ms, label) {
  let timer;
  promise.catch(() => {});
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const SAME_SITE_MAP = { no_restriction: 'None', lax: 'Lax', strict: 'Strict', unspecified: 'Lax' };

// SCRAPE_COOKIES=<path to Cookie-Editor JSON export> scrapes as a signed-in user.
// Authenticated runs are read-only: no clicks/taps, and non-GET or logout requests are aborted.
async function loadAuthCookies() {
  const file = process.env.SCRAPE_COOKIES;
  if (!file) return null;
  const raw = JSON.parse(await fs.readFile(file, 'utf8'));
  return raw.map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path || '/',
    expires: c.session || !c.expirationDate ? -1 : Math.floor(c.expirationDate),
    httpOnly: !!c.httpOnly,
    secure: !!c.secure,
    sameSite: SAME_SITE_MAP[c.sameSite] || 'Lax',
  }));
}

async function applyAuth(context, cookies) {
  await context.addCookies(cookies);
  await context.route('**/*', (route) => {
    const req = route.request();
    const method = req.method();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) || /log-?out|sign-?out/i.test(req.url())) {
      return route.abort();
    }
    return route.continue();
  });
}

function summarize(mutations, gapMs = 100) {
  const list = Array.isArray(mutations) ? mutations : [];
  const out = [];
  let g = null;
  for (const m of list) {
    if (g && g.selector === m.selector && g.attr === m.attr && m.t - g.lastT < gapMs) {
      g.endValue = m.value;
      g.lastT = m.t;
      g.frames++;
    } else {
      if (g) out.push(g);
      g = { selector: m.selector, attr: m.attr, startValue: m.value, endValue: m.value, startT: m.t, lastT: m.t, frames: 1 };
    }
  }
  if (g) out.push(g);
  return out.map((x) => ({
    selector: x.selector,
    attr: x.attr,
    from: x.startValue,
    to: x.endValue,
    durationMs: Math.round(x.lastT - x.startT),
    likelyJsTween: x.frames > 3,
  }));
}

function extractCssAssetUrls(cssText, baseUrl) {
  const urls = [];
  if (!cssText) return urls;
  for (const match of cssText.matchAll(/url\(["']?([^"')]+)["']?\)/gi)) {
    const raw = match[1].trim();
    if (/^data:/i.test(raw)) continue;
    try {
      urls.push(unwrapProxyUrl(raw, baseUrl));
    } catch { /* skip malformed */ }
  }
  return urls;
}


/**
 * Parse @font-face declarations across all captured CSS chunks and map them
 * against downloaded font files in `assets/fonts/`.
 */
export function buildFontsManifest(allChunks = [], assetManifest = [], fallbackBaseUrl = '') {
  const byResolvedUrl = new Map();
  for (const a of assetManifest || []) {
    if (a?.resolvedUrl && a?.localPath && !a.error) {
      byResolvedUrl.set(a.resolvedUrl, a);
    }
  }
  const entries = [];
  const seen = new Set();
  for (const chunk of allChunks || []) {
    const css = chunk?.css || '';
    const base = chunk?.base || fallbackBaseUrl;
    for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
      const body = m[1];
      const family = (/font-family\s*:\s*["']?([^;"']+)/i.exec(body) || [])[1]?.trim() || 'unknown';
      const weight = (/font-weight\s*:\s*([^;]+)/i.exec(body) || [])[1]?.trim() || '400';
      const style = (/font-style\s*:\s*([^;]+)/i.exec(body) || [])[1]?.trim() || 'normal';
      const display = (/font-display\s*:\s*([^;]+)/i.exec(body) || [])[1]?.trim() || null;
      for (const um of body.matchAll(/url\(["']?([^"')]+)["']?\)/gi)) {
        const rawUrl = um[1].trim();
        if (!rawUrl || /^data:/i.test(rawUrl)) continue;
        let resolvedUrl;
        try { resolvedUrl = unwrapProxyUrl(rawUrl, base); } catch { continue; }
        const key = `${family}|${weight}|${style}|${resolvedUrl}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const downloaded = byResolvedUrl.get(resolvedUrl);
        entries.push({
          family,
          weight,
          style,
          display,
          resolvedUrl,
          localPath: downloaded?.localPath || null,
          bytes: downloaded?.bytes || null,
        });
      }
    }
  }
  return entries;
}

function extractCssVariables(cssText) {
  const vars = {};
  if (!cssText) return vars;
  const blocks = [...cssText.matchAll(/(?::root|html|body|\[data-theme[^\]]*\])[^{]*\{([^}]+)\}/g)];
  for (const block of blocks) {
    for (const m of block[1].matchAll(/--([a-zA-Z0-9-_]+)\s*:\s*([^;]+);/g)) {
      if (!(`--${m[1]}` in vars)) vars[`--${m[1]}`] = m[2].trim();
    }
  }
  for (const prop of cssText.matchAll(/@property\s+(--[a-zA-Z0-9-_]+)\s*\{([^}]+)\}/g)) {
    const init = /initial-value\s*:\s*([^;]+)/.exec(prop[2])?.[1]?.trim();
    if (init && !(prop[1] in vars)) vars[prop[1]] = init;
  }
  return vars;
}

function slugifySection(sectionType, sectionId) {
  const base = sectionType || sectionId || 'section';
  return base.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'section';
}

async function assertExpectedPage(page, targetUrl, phase) {
  const expected = new URL(targetUrl);
  const actual = new URL(page.url());
  if (actual.pathname !== expected.pathname) {
    throw new Error(
      `Page drifted during ${phase}: expected ${expected.pathname}, got ${actual.pathname} (${page.url()})`
    );
  }
}

async function guardPage(page, targetUrl, phase, fn) {
  await assertExpectedPage(page, targetUrl, `before ${phase}`);
  await fn();
  await assertExpectedPage(page, targetUrl, `after ${phase}`);
}

async function waitForHydration(pg, {
  timeoutMs = 20000,
  sectionRootSelector = '[id^="shopify-section"]',
  sectionTypeAttribute = 'data-section-type',
  hydrationMinHtmlLength = 80,
} = {}) {
  await pg.evaluate(async ({ timeout, sectionRootSelector, sectionTypeAttribute, hydrationMinHtmlLength }) => {
    const deadline = Date.now() + timeout;
    const minLen = hydrationMinHtmlLength || 80;
    while (Date.now() < deadline) {
      const typed = sectionTypeAttribute
        ? [...document.querySelectorAll(`[${sectionTypeAttribute}]`)]
        : [];
      if (typed.length) {
        const pending = typed.filter((el) => {
          const root = el.closest(sectionRootSelector) || el;
          const html = root.innerHTML.replace(/<!--[\s\S]*?-->/g, '').trim();
          return html.length < minLen;
        });
        if (!pending.length) break;
      } else {
        const main = document.querySelector('main') || document.body;
        const html = (main?.innerHTML || '').replace(/<!--[\s\S]*?-->/g, '').trim();
        if (html.length >= minLen) break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }, { timeout: timeoutMs, sectionRootSelector, sectionTypeAttribute, hydrationMinHtmlLength });
}

async function revealHiddenUi(pg, { mobile = false, skipNavHover = false, readOnly = false } = {}) {
  if (skipNavHover || readOnly) return;

  if (mobile) {
    try {
      const toggle = await pg.$('[data-header-menu-toggle], [data-menu-toggle], [class*="menu-toggle"], [class*="hamburger"]');
      if (toggle && await toggle.isVisible()) {
        await toggle.click({ timeout: 800 });
        await pg.waitForTimeout(600);
        await pg.keyboard.press('Escape').catch(() => {});
        await pg.waitForTimeout(200);
      }
    } catch { /* skip */ }
    return;
  }

  const navLinks = await pg.$$('[data-testid^="desktop-nav-link"], nav a, header a');
  for (const el of navLinks.slice(0, 8)) {
    try {
      await el.hover({ timeout: 400 });
      await pg.waitForTimeout(120);
    } catch { /* skip */ }
  }
}

async function dispatchSwipe(cdpClient, { startX, startY, endX, endY, steps = 10, stepDelayMs = 16 }) {
  const point = (i) => ({
    x: startX + (endX - startX) * (i / steps),
    y: startY + (endY - startY) * (i / steps),
  });
  await cdpClient.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(0)] });
  for (let i = 1; i <= steps; i++) {
    await cdpClient.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(i)] });
    await new Promise((r) => setTimeout(r, stepDelayMs));
  }
  await cdpClient.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function sweepSwipeableElements(pg, cdpClient) {
  const targets = await pg.evaluate(() => {
    const sel = (el) => el.tagName + (el.classList?.length ? '.' + [...el.classList].join('.') : '');
    const isCandidate = (el) => {
      const cls = el.getAttribute('class') || '';
      if (/swiper|slick|carousel|slider|scroll-snap/i.test(cls)) return true;
      const s = getComputedStyle(el);
      return el.scrollWidth > el.clientWidth + 10 &&
        (s.overflowX === 'auto' || s.overflowX === 'scroll' || s.overflowX === 'hidden');
    };
    const accepted = [];
    for (const el of document.querySelectorAll('body *')) {
      if (accepted.length >= 15) break;
      if (!isCandidate(el)) continue;
      if (accepted.some((a) => a.contains(el))) continue;
      accepted.push(el);
    }
    return accepted
      .map((el, i) => {
        el.setAttribute('data-clone-swipe-target', String(i));
        const r = el.getBoundingClientRect();
        return { index: i, selector: sel(el), x: r.x, y: r.y, width: r.width, height: r.height };
      })
      .filter((t) => t.width > 20 && t.height > 20);
  });

  for (const t of targets) {
    const centerY = t.y + t.height / 2;
    const startX = t.x + t.width * 0.85;
    const endX = t.x + t.width * 0.15;
    try {
      await dispatchSwipe(cdpClient, { startX, startY: centerY, endX, endY: centerY });
      await pg.waitForTimeout(250);
      await dispatchSwipe(cdpClient, { startX: endX, startY: centerY, endX: startX, endY: centerY });
      await pg.waitForTimeout(250);
    } catch { /* skip */ }
  }

  if (targets.length === 0) {
    const vw = await pg.evaluate(() => window.innerWidth);
    const vh = await pg.evaluate(() => window.innerHeight);
    try {
      await dispatchSwipe(cdpClient, { startX: vw * 0.9, startY: vh * 0.4, endX: vw * 0.1, endY: vh * 0.4 });
      await pg.waitForTimeout(250);
    } catch { /* skip */ }
  }
}

async function preventNavigationDuringSweep(pg) {
  await pg.evaluate(() => {
    window.__cloneSweepNavBlock = (e) => {
      const a = e.target?.closest?.('a[href]');
      if (!a) return;
      const href = a.getAttribute('href') || '';
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.__cloneSweepTypes = ['click', 'auxclick', 'pointerdown', 'touchstart', 'touchend'];
    for (const type of window.__cloneSweepTypes) {
      document.addEventListener(type, window.__cloneSweepNavBlock, true);
    }
    window.__cloneOpen = window.open;
    window.open = () => null;
    try {
      const loc = window.location;
      window.__cloneAssign = loc.assign.bind(loc);
      window.__cloneReplace = loc.replace.bind(loc);
      loc.assign = () => {};
      loc.replace = () => {};
    } catch { /* location may be unpatchable */ }
  });
}

async function restoreNavigationAfterSweep(pg) {
  await pg.evaluate(() => {
    if (window.__cloneSweepNavBlock && window.__cloneSweepTypes) {
      for (const type of window.__cloneSweepTypes) {
        document.removeEventListener(type, window.__cloneSweepNavBlock, true);
      }
    }
    delete window.__cloneSweepNavBlock;
    delete window.__cloneSweepTypes;
    if (window.__cloneOpen) {
      window.open = window.__cloneOpen;
      delete window.__cloneOpen;
    }
    try {
      if (window.__cloneAssign) window.location.assign = window.__cloneAssign;
      if (window.__cloneReplace) window.location.replace = window.__cloneReplace;
    } catch { /* skip */ }
    delete window.__cloneAssign;
    delete window.__cloneReplace;
  }).catch(() => {});
}

async function blockOffPageNavigations(pg, stayUrl) {
  const stay = new URL(stayUrl);
  const handler = async (route) => {
    const req = route.request();
    const frame = req.frame();
    if (req.isNavigationRequest() && (!frame || frame === pg.mainFrame())) {
      let next;
      try { next = new URL(req.url()); } catch { next = null; }
      const leaves = !next
        || req.url() === 'about:blank'
        || next.pathname === 'blank'
        || next.origin !== stay.origin
        || next.pathname !== stay.pathname;
      if (leaves) {
        await route.abort('aborted');
        return;
      }
    }
    await route.continue();
  };
  await pg.route('**/*', handler);
  const onPopup = (popup) => { popup.close().catch(() => {}); };
  pg.context().on('page', onPopup);
  return async () => {
    pg.context().off('page', onPopup);
    await pg.unroute('**/*', handler).catch(() => {});
  };
}

async function tapLeavesPage(el, stayUrl) {
  return el.evaluate((node, stay) => {
    const a = node.closest?.('a[href]') || (node.tagName === 'A' ? node : null);
    if (!a) return false;
    const href = a.getAttribute('href') || '';
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return false;
    if (a.target === '_blank') return true;
    try {
      const next = new URL(a.href, stay);
      const now = new URL(stay);
      return next.origin !== now.origin || next.pathname !== now.pathname;
    } catch {
      return true;
    }
  }, stayUrl).catch(() => true);
}

const PRODUCT_INTERACTION_SCOPE =
  '[data-section-type="main-product"], [data-section-type="product-details-v2"], [data-section-type="style-panel"], [data-section-type="product-size-chart"]';

async function sweepInteractions(
  pg,
  cdpClient,
  useTap,
  { productPage = false, stayUrl = pg.url(), readOnly = false, scrollOnly = false } = {}
) {
  const unblockNav = await blockOffPageNavigations(pg, stayUrl);
  await preventNavigationDuringSweep(pg);

  try {
    await pg.evaluate(() => {
      window.__mutations = [];
      window.__waapiCalls = [];
      const sel = (el) => el.tagName + (el.classList?.length ? '.' + [...el.classList].join('.') : '');
      const obs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.type === 'attributes' && m.target.getAttribute) {
            window.__mutations.push({ t: performance.now(), selector: sel(m.target), attr: m.attributeName, value: m.target.getAttribute(m.attributeName) });
          }
        }
      });
      obs.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'], subtree: true });
      const nativeAnimate = Element.prototype.animate;
      Element.prototype.animate = function (keyframes, options) {
        window.__waapiCalls.push({ t: performance.now(), selector: sel(this), keyframes, options });
        return nativeAnimate.call(this, keyframes, options);
      };
    });

    await cdpClient.send('Animation.enable');
    const cdpAnimations = [];
    cdpClient.on('Animation.animationStarted', (a) => cdpAnimations.push({ t: Date.now(), ...a }));

    const height = await pg.evaluate(() => Math.min(document.body.scrollHeight, window.innerHeight * 14));
    for (let y = 0; y < height; y += 200) {
      await pg.evaluate((yy) => window.scrollTo(0, yy), y);
      await pg.waitForTimeout(120);
    }
    await pg.evaluate(() => window.scrollTo(0, 0));

    if (!scrollOnly) {
      const pointerMatchCount = await pg.evaluate((scope) => {
        const all = document.querySelectorAll(scope ? `${scope} *` : 'body *');
        let count = 0;
        for (let i = 0; i < all.length && count < 40; i++) {
          if (getComputedStyle(all[i]).cursor === 'pointer') {
            all[i].setAttribute('data-clone-pointer-target', String(count));
            count++;
          }
        }
        return count;
      }, productPage ? PRODUCT_INTERACTION_SCOPE : null);
      const pointerHandles = [];
      for (let i = 0; i < pointerMatchCount; i++) {
        const h = await pg.$(`[data-clone-pointer-target="${i}"]`);
        if (h) pointerHandles.push(h);
      }

      const interactionSelector = useTap
        ? (productPage
          ? `${PRODUCT_INTERACTION_SCOPE} button, ${PRODUCT_INTERACTION_SCOPE} summary, ${PRODUCT_INTERACTION_SCOPE} [role="button"]`
          : 'button, summary, [role="button"], [aria-expanded="false"], [data-header-menu-toggle], [data-menu-toggle], [class*="menu-toggle"], [class*="hamburger"]')
        : (productPage
          ? `${PRODUCT_INTERACTION_SCOPE} button, ${PRODUCT_INTERACTION_SCOPE} summary, ${PRODUCT_INTERACTION_SCOPE} [role="button"]`
          : 'a, button, [role="button"]');
      const stdHandles = await pg.$$(interactionSelector);
      const allHandles = [...stdHandles, ...pointerHandles].slice(0, productPage ? 40 : 80);

      for (const el of allHandles) {
        try {
          if (useTap && readOnly) continue;
          if (useTap && await tapLeavesPage(el, stayUrl)) continue;
          if (useTap) { await el.tap({ timeout: 500 }); } else { await el.hover({ timeout: 500 }); }
          await pg.waitForTimeout(80);
        } catch { /* skip */ }
      }

      if (useTap && !readOnly) {
        await sweepSwipeableElements(pg, cdpClient);
      }

      for (const s of readOnly ? [] : productPage
        ? ['[data-section-type="product-details-v2"] summary', '[data-section-type="main-product"] [aria-expanded="false"]']
        : ['[aria-expanded="false"]', '[class*="menu-toggle"]', '[class*="hamburger"]', 'summary']) {
        const els = await pg.$$(s);
        for (const el of els.slice(0, 5)) {
          try {
            if (useTap && await tapLeavesPage(el, stayUrl)) continue;
            await el.click({ timeout: 500 });
            await pg.waitForTimeout(200);
          } catch { /* skip */ }
        }
      }
    }

    const rawMutations = await pg.evaluate(() => window.__mutations ?? []);
    const waapiCalls = await pg.evaluate(() => window.__waapiCalls ?? []);
    await restoreNavigationAfterSweep(pg);
    return { rawMutations, waapiCalls, cdpAnimations };
  } finally {
    await unblockNav();
  }
}

async function collectDomAssetRefs(page, baseUrl) {
  return page.evaluate((origin) => {
    const refs = [];
    const sel = (el) => el.tagName.toLowerCase() + (el.classList?.length ? '.' + [...el.classList].join('.') : '');

    const add = (url, selector, source) => {
      if (!url || /^data:|^blob:/i.test(url)) return;
      refs.push({ url, selector, source });
    };

    document.querySelectorAll('img').forEach((el) => {
      add(el.currentSrc || el.src, sel(el), 'img');
      const srcset = el.getAttribute('srcset');
      if (srcset) srcset.split(',').forEach((part) => add(part.trim().split(/\s+/)[0], sel(el), 'img[srcset]'));
      add(el.getAttribute('data-src'), sel(el), 'img[data-src]');
      add(el.getAttribute('data-srcset')?.split(',')[0]?.trim().split(/\s+/)[0], sel(el), 'img[data-srcset]');
    });

    document.querySelectorAll('picture source, video source, audio source').forEach((el) => {
      add(el.src || el.getAttribute('srcset')?.split(',')[0]?.trim().split(/\s+/)[0], sel(el), 'source');
      const srcset = el.getAttribute('srcset');
      if (srcset) srcset.split(',').forEach((part) => add(part.trim().split(/\s+/)[0], sel(el), 'source[srcset]'));
    });

    document.querySelectorAll('video[src], video[poster], audio[src]').forEach((el) => {
      add(el.currentSrc || el.src, sel(el), el.tagName.toLowerCase());
      add(el.getAttribute('poster'), sel(el) + ' (poster)', 'video[poster]');
    });

    document.querySelectorAll('spline-viewer[url], model-viewer[src], lottie-player[src], dotlottie-player[src], [data-lottie-src], [data-src*=".glb"], [data-src*=".riv"]').forEach((el) => {
      add(el.getAttribute('url') || el.getAttribute('src') || el.getAttribute('data-lottie-src') || el.getAttribute('data-src'), sel(el), '3d-or-motion-el');
    });

    document.querySelectorAll('[style*="url("]').forEach((el) => {
      const m = el.getAttribute('style')?.match(/url\(["']?([^"')]+)/);
      if (m) add(m[1], sel(el), 'inline-style');
    });

    document.querySelectorAll('object[data], embed[src]').forEach((el) => {
      add(el.data || el.src, sel(el), 'object');
    });

    document.querySelectorAll('link[rel*="icon"][href], link[rel="preload"][href]').forEach((el) => {
      add(el.href, 'link[rel=' + el.rel + ']', 'link');
    });

    return refs;
  }, baseUrl);
}

async function extractSectionSnapshots(page, outDir, extraction = {}) {
  await fs.mkdir(`${outDir}/sections`, { recursive: true });
  const selector = extraction.sectionRootSelector || '[id^="shopify-section"]';
  const typeAttr = extraction.sectionTypeAttribute || 'data-section-type';
  const minLen = extraction.hydrationMinHtmlLength || 80;
  const sections = await page.evaluate(({ selector, typeAttr, minLen }) => {
    const out = [];
    const seen = new Set();
    let els = [...document.querySelectorAll(selector)];
    if (!els.length) {
      els = [...document.querySelectorAll('section, header, footer')];
    }
    if (!els.length) {
      const main = document.querySelector('main');
      els = main ? [...main.children] : [...document.body.children];
    }
    els.forEach((el, i) => {
      const key = el.id || `${el.tagName}-${i}-${el.className}`;
      if (seen.has(key)) return;
      seen.add(key);
      const typeEl = (typeAttr && el.querySelector(`[${typeAttr}]`)) || el;
      const inner = el.innerHTML.replace(/<!--[\s\S]*?-->/g, '').trim();
      const heading = el.querySelector('h1, h2, h3');
      const sectionType =
        (typeAttr && typeEl.getAttribute?.(typeAttr)) ||
        el.getAttribute('data-section') ||
        heading?.textContent?.trim()?.slice(0, 48) ||
        el.id ||
        el.tagName.toLowerCase();
      el.setAttribute('data-extract-id', String(out.length));
      out.push({
        id: el.id || `section-${i}`,
        sectionType,
        sectionId: typeEl.getAttribute?.('data-section-id') || el.id || null,
        template: typeEl.getAttribute?.('data-section-template-name') || null,
        group: [...el.classList].find((c) => c.includes('group')) || null,
        order: out.length,
        htmlLength: inner.length,
        hydrated: inner.length >= minLen,
        outerHTML: el.outerHTML,
      });
    });
    return out;
  }, { selector, typeAttr, minLen });

  const slugCounts = new Map();
  const index = [];
  for (const s of sections) {
    const base = slugifySection(s.sectionType, s.id);
    const n = (slugCounts.get(base) || 0) + 1;
    slugCounts.set(base, n);
    const filename = n === 1 ? `${base}.html` : `${base}-${n}.html`;
    await fs.writeFile(`${outDir}/sections/${filename}`, s.outerHTML);
    index.push({
      order: s.order,
      id: s.id,
      sectionType: s.sectionType,
      sectionId: s.sectionId,
      template: s.template,
      group: s.group,
      file: `sections/${filename}`,
      htmlLength: s.htmlLength,
      hydrated: s.hydrated,
    });
  }
  await fs.writeFile(`${outDir}/sections-index.json`, JSON.stringify(index, null, 2));
  return index;
}

/**
 * Download app & motion/3D JS bundles (Next.js, Nuxt, Vite, Framer, Webflow, CDNs)
 * concurrently and return their text for static motion/shader/3D URL analysis.
 */
async function downloadAndAnalyzeBundles(page, targetUrl, outDir, networkScriptUrls, capturedChunks = new Map()) {
  await fs.mkdir(`${outDir}/scripts`, { recursive: true });
  await fs.mkdir(`${outDir}/chunks`, { recursive: true });
  const origin = new URL(targetUrl).origin;

  const domScriptRefs = await page.evaluate(() => {
    const urls = new Set();
    for (const s of document.scripts) {
      if (s.src) urls.add(s.src);
    }
    for (const l of document.querySelectorAll('link[rel="modulepreload"], link[rel="preload"][as="script"]')) {
      if (l.href) urls.add(l.href);
    }
    return [...urls];
  });

  const allCandidates = [...new Set([...domScriptRefs, ...networkScriptUrls])]
    .map((u) => {
      try { return unwrapProxyUrl(u, targetUrl); } catch { return null; }
    })
    .filter((u) => u && shouldDownloadBundle(u, origin))
    .slice(0, 60);

  const usedNames = new Set();
  const bundlesForAnalysis = [];
  const sourcemapHits = [];

  const manifest = await runPool(allCandidates, DOWNLOAD_CONCURRENCY, async (resolved, idx) => {
    const u = new URL(resolved);
    let basename = path.basename(u.pathname) || `bundle-${idx}.js`;
    if (!/\.(m?js|cjs|css)$/i.test(basename)) basename += '.js';
    if (usedNames.has(basename)) {
      const hash = crypto.createHash('md5').update(resolved).digest('hex').slice(0, 5);
      const ext = path.extname(basename);
      basename = `${path.basename(basename, ext)}-${hash}${ext}`;
    }
    usedNames.add(basename);
    const localPath = `scripts/${basename}`;

    try {
      const res = await withRetry(() => page.request.get(resolved, { timeout: 25000 }));
      if (!res.ok()) {
        return { resolvedUrl: resolved, error: `HTTP ${res.status()}` };
      }
      const buf = await res.body();
      if (buf.length > 10_000_000) {
        return { resolvedUrl: resolved, error: `Skipped (>10MB: ${buf.length} bytes)` };
      }
      await fs.writeFile(`${outDir}/${localPath}`, buf);

      const text = buf.toString('utf8');
      bundlesForAnalysis.push({ localPath, resolvedUrl: resolved, text });

      // Check for public sourceMappingURL and auto-unpack original app sources
      const smMatch = text.match(/\/\/#\s*sourceMappingURL=(.+\.map)\s*$/m);
      if (smMatch) {
        try {
          const mapUrl = new URL(smMatch[1].trim(), resolved).href;
          const mapRes = await page.request.get(mapUrl, { timeout: 15000 }).catch(() => null);
          if (mapRes?.ok()) {
            const mapText = await mapRes.text().catch(() => '');
            let unpackedCount = 0;
            if (mapText && mapText.length < 15_000_000 && mapText.trimStart().startsWith('{')) {
              const mapJson = JSON.parse(mapText);
              const { unpackedFiles } = await unpackSourcemap(mapJson, mapUrl, outDir);
              unpackedCount = unpackedFiles.length;
              for (const uf of unpackedFiles) {
                bundlesForAnalysis.push({
                  localPath: uf.localPath,
                  resolvedUrl: mapUrl,
                  text: uf.text,
                });
              }
            }
            sourcemapHits.push({ script: resolved, map: mapUrl, unpackedFiles: unpackedCount });
          }
        } catch { /* skip */ }
      }

      return { localPath, resolvedUrl: resolved, bytes: buf.length };
    } catch (e) {
      return { resolvedUrl: resolved, error: e.message };
    }
  });

  // Persist lazy-loaded JS chunks captured directly from runtime network responses
  const chunksManifest = [];
  const usedChunkNames = new Set();
  for (const [chunkUrl, buf] of capturedChunks.entries()) {
    try {
      const u = new URL(chunkUrl);
      let base = path.basename(u.pathname) || 'chunk.js';
      if (!/\.(m?js|cjs)$/i.test(base)) base += '.js';
      if (usedChunkNames.has(base)) {
        const hash = crypto.createHash('md5').update(chunkUrl).digest('hex').slice(0, 5);
        const ext = path.extname(base);
        base = `${path.basename(base, ext)}-${hash}${ext}`;
      }
      usedChunkNames.add(base);
      const localPath = `chunks/${base}`;
      await fs.writeFile(`${outDir}/${localPath}`, buf);
      chunksManifest.push({ localPath, resolvedUrl: chunkUrl, bytes: buf.length });
      if (!bundlesForAnalysis.some((b) => b.resolvedUrl === chunkUrl)) {
        bundlesForAnalysis.push({ localPath, resolvedUrl: chunkUrl, text: buf.toString('utf8') });
      }
    } catch { /* skip malformed chunk */ }
  }
  await fs.writeFile(`${outDir}/chunks-manifest.json`, JSON.stringify(chunksManifest, null, 2));

  await fs.writeFile(`${outDir}/scripts-manifest.json`, JSON.stringify(manifest, null, 2));
  await fs.writeFile(`${outDir}/sourcemaps-found.json`, JSON.stringify(sourcemapHits, null, 2));

  const bundleAnalysis = analyzeBundles(bundlesForAnalysis, targetUrl);
  await writeBundleAnalysis(bundleAnalysis, outDir);

  return { manifest, sourcemapHits, bundleAnalysis };
}

async function extractPageMetadata(page, targetUrl, sectionsIndex) {
  const meta = await page.evaluate(() => ({
    title: document.title,
    lang: document.documentElement.lang || null,
    canonical: document.querySelector('link[rel="canonical"]')?.href || null,
    description: document.querySelector('meta[name="description"]')?.content || null,
    ogImage: document.querySelector('meta[property="og:image"]')?.content || null,
    inlineRootStyles: document.documentElement.getAttribute('style') || null,
  }));
  return {
    url: targetUrl,
    extractedAt: new Date().toISOString(),
    ...meta,
    sectionCount: sectionsIndex.length,
    hydratedSectionCount: sectionsIndex.filter((s) => s.hydrated).length,
    sections: sectionsIndex.map(({ order, sectionType, id, hydrated, file }) => ({ order, sectionType, id, hydrated, file })),
  };
}

async function downloadAssets(page, assetUrlMap, outDir) {
  const entries = [...assetUrlMap.entries()].filter(([resolvedUrl, meta]) =>
    shouldCollectAsset(resolvedUrl, meta.contentType || '') || meta.forceCollect
  );
  let counter = 0;

  const results = await runPool(entries, DOWNLOAD_CONCURRENCY, async ([resolvedUrl, { originalRefs, selectors, sources, contentType }]) => {
    try {
      const res = await withRetry(() => page.request.get(resolvedUrl, { timeout: 30000 }));
      if (!res.ok()) {
        return { resolvedUrl, error: `HTTP ${res.status()}`, usedIn: [...selectors], sources: [...sources] };
      }
      const resCt = res.headers()['content-type'] || contentType || '';
      const buf = await res.body();
      if (buf.length > 40_000_000) {
        return { resolvedUrl, error: `Skipped (>40MB: ${buf.length} bytes)`, usedIn: [...selectors], sources: [...sources] };
      }
      const urlExt = (path.extname(new URL(resolvedUrl).pathname).split('?')[0] || '').toLowerCase();
      const ext = sniffAssetExt(buf, urlExt, resCt);
      if (!ext) {
        return { resolvedUrl, error: 'Not a valid asset (HTML or unknown)', usedIn: [...selectors], sources: [...sources] };
      }

      const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 6);
      const subfolder = classifySubfolder(ext);
      const namePrefix = namePrefixForSubfolder(subfolder);
      const cleanName = `${namePrefix}-${counter++}-${hash}${ext}`;
      const localPath = `assets/${subfolder}/${cleanName}`;
      await fs.writeFile(`${outDir}/${localPath}`, buf);
      return {
        localPath,
        resolvedUrl,
        originalRefs: [...originalRefs],
        usedIn: [...selectors],
        sources: [...sources],
        bytes: buf.length,
      };
    } catch (e) {
      return { resolvedUrl, error: e.message, usedIn: [...selectors], sources: [...sources] };
    }
  });

  return results.filter(Boolean);
}

export async function extractPage(targetUrl, outDir = './extracted', { transitions = false } = {}) {
  const config = loadSiteConfig();
  const extraction = config.extraction || {};
  const desktopVp = extraction.desktopViewport || { width: 1440, height: 900 };
  const productPattern = extraction.productPagePathPattern
    ? new RegExp(extraction.productPagePathPattern)
    : /\/products\/[^/]+/;
  const isProductPage = productPattern.test(new URL(targetUrl).pathname);

  const assetDirs = ['images', 'fonts', 'icons', 'video', 'audio', 'rive', 'lottie', '3d', 'shaders'];
  await Promise.all([
    ...assetDirs.map((d) => fs.mkdir(`${outDir}/assets/${d}`, { recursive: true })),
    fs.mkdir(`${outDir}/videos`, { recursive: true }),
    fs.mkdir(`${outDir}/sections`, { recursive: true }),
    fs.mkdir(`${outDir}/scripts`, { recursive: true }),
    fs.mkdir(`${outDir}/shaders`, { recursive: true }),
  ]);

  const networkAssets = new Map(); // url -> { contentType, forceCollect }
  const networkScriptUrls = new Set();
  const capturedChunks = new Map(); // url -> Buffer (lazy-loaded JS chunks)
  const pageOrigin = new URL(targetUrl).origin;

  const authCookies = await loadAuthCookies();
  const readOnly = !!authCookies;

  const browser = await launchBrowser({ args: GL_ARGS });
  try {
    const wantVideo = process.env.RECORD_VIDEO === '1';
    let desktopContext = await createStealthContext(browser, {
      viewport: desktopVp,
      ...(wantVideo ? { recordVideo: { dir: `${outDir}/videos`, size: desktopVp } } : {}),
    });
    await desktopContext.addInitScript(WEBGL_INTERCEPTOR_INIT_SCRIPT);
    if (readOnly) await applyAuth(desktopContext, authCookies);

    let page;
    try {
      page = await desktopContext.newPage();
    } catch (err) {
      if (wantVideo && /ffmpeg/i.test(String(err?.message || err))) {
        console.warn('[extract-page] Playwright ffmpeg not installed; retrying without video recording.');
        await desktopContext.close().catch(() => {});
        desktopContext = await createStealthContext(browser, { viewport: desktopVp });
        await desktopContext.addInitScript(WEBGL_INTERCEPTOR_INIT_SCRIPT);
        if (readOnly) await applyAuth(desktopContext, authCookies);
        page = await desktopContext.newPage();
      } else {
        throw err;
      }
    }
    const client = await desktopContext.newCDPSession(page);

    page.on('response', async (response) => {
      try {
        const url = response.url();
        const ct = response.headers()['content-type'] || '';
        if (/javascript|ecmascript/i.test(ct) || /\.(m?js|cjs)(\?|$)/i.test(url)) {
          networkScriptUrls.add(url);
          if (response.ok() && shouldDownloadBundle(url, pageOrigin) && !capturedChunks.has(url) && capturedChunks.size < 80) {
            const cl = parseInt(response.headers()['content-length'] || '0', 10);
            if (!(cl > 5_000_000)) {
              const buf = await response.body().catch(() => null);
              if (buf && buf.length > 0 && buf.length <= 5_000_000) {
                capturedChunks.set(url, buf);
              }
            }
          }
        }
        if (shouldCollectAsset(url, ct)) {
          networkAssets.set(url, { contentType: ct, forceCollect: false });
          return;
        }
        // Inspect moderate JSON responses for Lottie or glTF payloads
        if (/application\/json/i.test(ct) && response.ok()) {
          const cl = parseInt(response.headers()['content-length'] || '0', 10);
          if (cl > 0 && cl > 5_000_000) return;
          const text = await response.text().catch(() => '');
          if (text && text.length < 5_000_000 && text.trimStart().startsWith('{')) {
            const parsed = JSON.parse(text);
            if (isLottieJson(parsed) || isGltfJson(parsed)) {
              networkAssets.set(url, { contentType: ct, forceCollect: true });
            }
          }
          return;
        }
        // Inspect extensionless binary / octet-stream responses by magic bytes (signed API 3D/Rive/font URLs)
        if ((!ct || /octet-stream|binary/i.test(ct)) && response.ok()) {
          const cl = parseInt(response.headers()['content-length'] || '0', 10);
          if (cl > 0 && cl > 25_000_000) return;
          const buf = await response.body().catch(() => null);
          if (buf && buf.length >= 4 && buf.length <= 25_000_000) {
            const magicExt = sniffAssetExt(buf, '', ct);
            if (magicExt) {
              networkAssets.set(url, { contentType: ct, forceCollect: true });
            }
          }
        }
      } catch { /* ignore response inspection errors */ }
    });

    await page.goto(targetUrl, PAGE_GOTO_OPTIONS);
    await assertExpectedPage(page, targetUrl, 'after desktop load');
    await waitForPreloaderGone(page);
    await guardPage(page, targetUrl, 'closePopups afterLoad', () => closePopups(page, { afterLoad: true, readOnly }));
    await guardPage(page, targetUrl, 'waitForHydration', () => waitForHydration(page, extraction));
    await guardPage(page, targetUrl, 'scrollToLazyLoad', () => scrollToLazyLoad(page));
    await guardPage(page, targetUrl, 'closePopups', () => closePopups(page, { readOnly }));
    await guardPage(page, targetUrl, 'revealHiddenUi', () => revealHiddenUi(page, { mobile: false, skipNavHover: isProductPage, readOnly }));
    await guardPage(page, targetUrl, 'waitForHydration post-reveal', () => waitForHydration(page, extraction));

    const sectionsIndex = await extractSectionSnapshots(page, outDir, extraction);
    await assertExpectedPage(page, targetUrl, 'after extractSectionSnapshots');
    await fs.writeFile(`${outDir}/page.html`, await page.content());

    const pageMeta = await extractPageMetadata(page, targetUrl, sectionsIndex);
    await fs.writeFile(`${outDir}/page-metadata.json`, JSON.stringify(pageMeta, null, 2));

    // Extract stylesheets (DOM + adoptedStyleSheets + cross-origin fetch)
    const cssChunks = await page.evaluate(() => {
      const chunks = [];
      const sheets = [...document.styleSheets];
      if (document.adoptedStyleSheets) sheets.push(...document.adoptedStyleSheets);
      for (const sheet of sheets) {
        try {
          chunks.push({
            base: sheet.href || window.location.href,
            css: [...sheet.cssRules].map((r) => r.cssText).join('\n'),
          });
        } catch {
          if (sheet.href) chunks.push({ base: sheet.href, css: null });
        }
      }
      return chunks;
    });
    const fetchedCss = await runPool(
      cssChunks.filter((c) => c.css === null),
      DOWNLOAD_CONCURRENCY,
      async (c) => page.request
        .get(c.base, { timeout: 20000 })
        .then(async (r) => ({ base: c.base, css: await r.text() }))
        .catch(() => ({ base: c.base, css: '' }))
    );
    const allChunks = [...cssChunks.filter((c) => c.css !== null), ...fetchedCss];
    const allCss = allChunks.map((c) => c.css).join('\n\n');
    await fs.writeFile(`${outDir}/styles.css`, allCss);

    const cssVariables = extractCssVariables(allCss);
    await fs.writeFile(`${outDir}/css-variables.json`, JSON.stringify(cssVariables, null, 2));
    const computedVars = await captureComputedVariables(page, outDir);

    // Save runtime-intercepted WebGL/WebGL2/WebGPU shaders
    const shaderIndex = await saveCapturedShaders(page, outDir);

    // Download & statically analyze JS bundles (motion timelines, 3D loaders, inline shaders, lazy 3D URLs)
    const { manifest: scriptsManifest, sourcemapHits, bundleAnalysis } =
      await downloadAndAnalyzeBundles(page, targetUrl, outDir, networkScriptUrls, capturedChunks);

    const networkAssetUrls = new Set(networkAssets.keys());
    const motion = await captureMotion(page, outDir, networkAssetUrls, bundleAnalysis, shaderIndex);
    await fs.writeFile(`${outDir}/libraries.json`, JSON.stringify({
      found: motion.libraries,
      scriptHints: motion.scriptHints,
    }, null, 2));

    // Aggregate all asset URLs: DOM + computed backgrounds + CSS + network + bundle-discovered lazy 3D URLs
    const assetUrlMap = new Map();
    const addAssetRef = (url, selector, source, extra = {}) => {
      if (!url) return;
      let resolved;
      try { resolved = unwrapProxyUrl(url, targetUrl); } catch { return; }
      if (!assetUrlMap.has(resolved)) {
        assetUrlMap.set(resolved, {
          originalRefs: new Set(),
          selectors: new Set(),
          sources: new Set(),
          contentType: extra.contentType || '',
          forceCollect: Boolean(extra.forceCollect),
        });
      }
      const entry = assetUrlMap.get(resolved);
      entry.originalRefs.add(url);
      if (selector) entry.selectors.add(selector);
      entry.sources.add(source);
      if (extra.contentType && !entry.contentType) entry.contentType = extra.contentType;
      if (extra.forceCollect) entry.forceCollect = true;
    };

    const domRefs = await collectDomAssetRefs(page, targetUrl);
    for (const { url, selector, source } of domRefs) addAssetRef(url, selector, source);

    const bgRefs = await collectComputedBackgroundUrls(page);
    for (const { url, selector } of bgRefs) addAssetRef(url, selector, 'computed-background');

    for (const { base, css } of allChunks) {
      for (const url of extractCssAssetUrls(css, base)) {
        const isFont = /\.(woff2?|ttf|otf)(\?|$)/i.test(url);
        addAssetRef(url, null, `css:${base}`, isFont ? { forceCollect: true } : {});
      }
    }

    for (const [url, meta] of networkAssets) addAssetRef(url, null, 'network', meta);

    for (const url of bundleAnalysis.discoveredAssetUrls || []) {
      addAssetRef(url, null, 'bundle-string', { forceCollect: true });
    }

    const manifest = await downloadAssets(page, assetUrlMap, outDir);
    await fs.writeFile(`${outDir}/asset-manifest.json`, JSON.stringify(manifest, null, 2));
    const fontsManifest = buildFontsManifest(allChunks, manifest, targetUrl);
    await fs.writeFile(`${outDir}/fonts-manifest.json`, JSON.stringify(fontsManifest, null, 2));

    const tokens = await page.evaluate(() => {
      const pick = (el) => {
        const s = getComputedStyle(el);
        return { color: s.color, background: s.backgroundColor, font: s.font, padding: s.padding, margin: s.margin, gap: s.gap };
      };
      return [...document.querySelectorAll('h1,h2,h3,p,button,a,nav,header,footer,section,[data-section-type]')].map((el) => ({
        tag: el.tagName,
        class: el.className,
        sectionType: el.getAttribute('data-section-type'),
        ...pick(el),
      }));
    });
    await fs.writeFile(`${outDir}/computed-tokens.json`, JSON.stringify(tokens, null, 2));

    const typography = await captureTypography(page, outDir);
    const palette = await capturePalette(page, outDir);
    await captureSectionStyles(page, outDir, sectionsIndex);
    await captureInlineSvgs(page, outDir).catch(() => []);
    await captureCanvases(page, outDir).catch(() => []);
    await captureSectionScreenshots(page, outDir, 'desktop', sectionsIndex).catch((err) => {
      console.warn('desktop section screenshots failed:', err.message);
    });
    await captureChromeBehavior(page, outDir, 'desktop').catch((err) => {
      console.warn('desktop chrome-behavior failed:', err.message);
    });
    const stackingMap = await captureStackingMap(page, outDir).catch((err) => {
      console.warn('stacking-map capture failed:', err.message);
      return { count: 0, layers: [] };
    });

    await assertExpectedPage(page, targetUrl, 'before desktop interaction sweep');
    const desktopRaw = await withTimeout(
      sweepInteractions(page, client, false, { productPage: isProductPage, stayUrl: targetUrl, readOnly }),
      SWEEP_TIMEOUT_MS, 'desktop interaction sweep',
    ).catch((err) => {
      console.warn(err.message);
      return { rawMutations: [], waapiCalls: [], cdpAnimations: [] };
    });
    await assertExpectedPage(page, targetUrl, 'after desktop interaction sweep');
    await fs.writeFile(`${outDir}/interactions-desktop.json`, JSON.stringify({
      summarizedMutations: summarize(desktopRaw.rawMutations),
      waapiCalls: desktopRaw.waapiCalls,
      cdpAnimations: desktopRaw.cdpAnimations,
      rawMutationCount: (desktopRaw.rawMutations ?? []).length,
    }, null, 2));

    await desktopContext.close();

    let transitionsIndex = null;
    if (transitions) {
      transitionsIndex = await captureTransitions(browser, targetUrl, outDir, {
        viewport: desktopVp,
        createContextFn: createStealthContext,
        waitForPreloaderFn: waitForPreloaderGone,
        gotoOptions: PAGE_GOTO_OPTIONS,
      }).catch((err) => {
        console.warn('transitions capture failed:', err.message);
        return null;
      });
    }

    // Mobile pass
    const mobileContext = await createStealthContext(browser, { ...devices['iPhone 13'] });
    if (readOnly) await applyAuth(mobileContext, authCookies);
    const mobilePage = await mobileContext.newPage();
    const mobileClient = await mobileContext.newCDPSession(mobilePage);
    await mobilePage.goto(targetUrl, PAGE_GOTO_OPTIONS);
    await assertExpectedPage(mobilePage, targetUrl, 'after mobile load');
    await waitForPreloaderGone(mobilePage);
    await guardPage(mobilePage, targetUrl, 'mobile closePopups afterLoad', () => closePopups(mobilePage, { afterLoad: true, readOnly }));
    await guardPage(mobilePage, targetUrl, 'mobile waitForHydration', () => waitForHydration(mobilePage, extraction));
    await guardPage(mobilePage, targetUrl, 'mobile scrollToLazyLoad', () => scrollToLazyLoad(mobilePage));
    await guardPage(mobilePage, targetUrl, 'mobile revealHiddenUi', () => revealHiddenUi(mobilePage, { mobile: true, skipNavHover: isProductPage, readOnly }));

    await tagExtractSections(mobilePage, extraction);
    await guardPage(mobilePage, targetUrl, 'mobile closePopups before shots', () => closePopups(mobilePage, { readOnly }));
    await captureSectionScreenshots(mobilePage, outDir, 'mobile', sectionsIndex).catch((err) => {
      console.warn('mobile section screenshots failed:', err.message);
    });
    await captureChromeBehavior(mobilePage, outDir, 'mobile').catch((err) => {
      console.warn('mobile chrome-behavior failed:', err.message);
    });

    await fs.writeFile(`${outDir}/sections-index.json`, JSON.stringify(sectionsIndex, null, 2));

    let mobileRaw = { rawMutations: [], waapiCalls: [], cdpAnimations: [] };
    try {
      await assertExpectedPage(mobilePage, targetUrl, 'before mobile interaction sweep');
      mobileRaw = await withTimeout(
        sweepInteractions(mobilePage, mobileClient, true, { productPage: isProductPage, stayUrl: targetUrl, readOnly }),
        SWEEP_TIMEOUT_MS, 'mobile interaction sweep',
      );
      await assertExpectedPage(mobilePage, targetUrl, 'after mobile interaction sweep');
    } catch (err) {
      console.warn('mobile interaction sweep drifted; reloading and falling back to scroll-only:', err.message);
      try {
        await mobilePage.goto(targetUrl, PAGE_GOTO_OPTIONS);
        await waitForPreloaderGone(mobilePage);
        mobileRaw = await withTimeout(
          sweepInteractions(mobilePage, mobileClient, true, { stayUrl: targetUrl, readOnly, scrollOnly: true }),
          SWEEP_TIMEOUT_MS, 'mobile scroll-only sweep',
        );
      } catch (inner) {
        console.warn('mobile scroll-only sweep also failed:', inner.message);
      }
    }
    await fs.writeFile(`${outDir}/interactions-mobile.json`, JSON.stringify({
      summarizedMutations: summarize(mobileRaw.rawMutations),
      waapiCalls: mobileRaw.waapiCalls,
      cdpAnimations: mobileRaw.cdpAnimations,
      rawMutationCount: (mobileRaw.rawMutations ?? []).length,
    }, null, 2));

    await mobileContext.close();

    await writeInspoIndex({
      outDir,
      pageMeta,
      sectionsIndex,
      typography,
      palette,
      motion,
      computedVarCount: computedVars?.count || 0,
      shaderIndex,
      bundleAnalysis,
      stackingMap,
      fontsManifest,
      transitionsIndex,
    });

    const emptySections = sectionsIndex.filter((s) => !s.hydrated).map((s) => s.sectionType || s.id);
    if (emptySections.length) {
      console.warn(`Warning: ${emptySections.length} section(s) still empty after hydration wait: ${emptySections.join(', ')}`);
    }

    const threeDCount = manifest.filter((a) => a.localPath?.startsWith('assets/3d/')).length;
    const lottieCount = manifest.filter((a) => a.localPath?.startsWith('assets/lottie/')).length;

    return {
      assetCount: manifest.filter((a) => a.localPath && !a.error).length,
      threeDCount,
      lottieCount,
      shaderCount: (shaderIndex?.shaderCount || 0) + (bundleAnalysis?.inlineShaders?.length || 0),
      bundledSnippetCount: bundleAnalysis?.snippets?.length || 0,
      sourcemapCount: sourcemapHits.length,
      sectionCount: sectionsIndex.length,
      hydratedSectionCount: sectionsIndex.filter((s) => s.hydrated).length,
      scriptCount: scriptsManifest.filter((s) => s.localPath).length,
      emptySections,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const rawArgs = process.argv.slice(2);
  const transitionsFlag = rawArgs.includes('--transitions');
  const posArgs = rawArgs.filter((a) => !a.startsWith('--'));
  const [targetUrl, outDirArg] = posArgs;
  if (!targetUrl) { console.error('Usage: node extract-page.mjs <url> [outDir] [--transitions]'); process.exit(1); }
  const result = await extractPage(targetUrl, outDirArg || './extracted', { transitions: transitionsFlag });
  console.log(
    `Done. ${result.assetCount} assets (${result.threeDCount} 3D, ${result.lottieCount} Lottie), ` +
    `${result.shaderCount} shader(s), ${result.scriptCount} bundle(s) (${result.bundledSnippetCount} motion snippets), ` +
    `${result.hydratedSectionCount}/${result.sectionCount} hydrated sections, ` +
    `${result.sourcemapCount} sourcemap(s). ` +
    `Index: ${outDirArg || './extracted'}/inspo-index.md`
  );
  if (result.emptySections?.length) {
    console.warn(`Still-empty sections: ${result.emptySections.join(', ')}`);
  }
}
