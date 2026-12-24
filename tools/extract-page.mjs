// extract-page.mjs
// Standalone:  node extract-page.mjs <url> [outDir]
// Or import { extractPage } from './extract-page.mjs' and call it per URL.
import { devices } from 'playwright';
import { launchBrowser } from '../lib/playwright-browser.mjs';
import { loadSiteConfig } from '../lib/load-site-config.mjs';
import {
  captureCanvases,
  captureChromeBehavior,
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

// Hosts that look like assets in the DOM but are tracking pixels / beacons.
const SKIP_ASSET_HOST_RE =
  /ojrq\.net|facebook\.com|doubleclick|googletagmanager|google-analytics|analytics\.|pixel\.|hotjar|attn\.tv|impactcdn|tiktok|pinterest|pinimg/i;

const ASSET_EXT_RE = /\.(jpe?g|png|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mov|riv|wasm)(\?|$)/i;

const MOTION_SCRIPT_RE = /gsap|scrolltrigger|splittext|drawsvg|lenis|rive|lottie|swiper|framer-motion|motion\.dev/i;

// Collection/product pages rarely reach networkidle (analytics, lazy images).
// domcontentloaded + hydration/scroll passes is enough; Squarespace/etc often never fire `load`.
const PAGE_GOTO_OPTIONS = { waitUntil: 'domcontentloaded', timeout: 120000 };

const SWEEP_TIMEOUT_MS = 120000;

function withTimeout(promise, ms, label) {
  let timer;
  promise.catch(() => {});
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms); }),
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

function unwrapProxyUrl(rawUrl, baseUrl) {
  const u = new URL(rawUrl, baseUrl);
  if (u.pathname.includes('/_next/image') && u.searchParams.has('url')) {
    const inner = decodeURIComponent(u.searchParams.get('url'));
    return inner.startsWith('http') ? inner : new URL(inner, baseUrl).href;
  }
  // Shopify / CDN image proxies — keep the resolved CDN URL as-is.
  return u.href;
}

function shouldCollectAsset(url) {
  try {
    const u = new URL(url);
    if (SKIP_ASSET_HOST_RE.test(u.hostname)) return false;
    if (ASSET_EXT_RE.test(u.pathname)) return true;
    // Shopify theme assets and shop files often omit extensions in path checks
    if (/\/cdn\/shop\/(files|products|t\/)/i.test(u.pathname)) return true;
    if (/\.riv(\?|$)/i.test(u.href) || /\/cdn\.rive\.app\//i.test(u.href)) return true;
    return false;
  } catch {
    return false;
  }
}

function sniffAssetExt(buf, urlExt) {
  if (!buf?.length) return null;
  // Reject HTML error pages saved as fonts/images.
  const head = buf.slice(0, 32).toString('utf8').toLowerCase();
  if (head.includes('<!doctype') || head.includes('<html') || head.startsWith('<!--')) return null;
  if (buf.length >= 4 && buf[0] === 0x77 && buf[1] === 0x4f && buf[2] === 0x46) return '.woff2';
  if (buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.length >= 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return '.webp';
  if (buf.slice(0, 5).toString() === '<?xml' || buf.slice(0, 4).toString().trimStart().startsWith('<svg')) return '.svg';
  if (urlExt && urlExt !== '.bin') return urlExt;
  return null;
}

function summarize(mutations, gapMs = 100) {
  const list = Array.isArray(mutations) ? mutations : [];
  const out = [];
  let g = null;
  for (const m of list) {
    if (g && g.selector === m.selector && g.attr === m.attr && m.t - g.lastT < gapMs) {
      g.endValue = m.value; g.lastT = m.t; g.frames++;
    } else {
      if (g) out.push(g);
      g = { selector: m.selector, attr: m.attr, startValue: m.value, endValue: m.value, startT: m.t, lastT: m.t, frames: 1 };
    }
  }
  if (g) out.push(g);
  return out.map((x) => ({
    selector: x.selector, attr: x.attr, from: x.startValue, to: x.endValue,
    durationMs: Math.round(x.lastT - x.startT), likelyJsTween: x.frames > 3,
  }));
}

function parseSrcset(srcset, baseUrl) {
  if (!srcset) return [];
  return srcset
    .split(',')
    .map((part) => part.trim().split(/\s+/)[0])
    .filter(Boolean)
    .map((u) => unwrapProxyUrl(u, baseUrl));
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

function extractCssVariables(cssText) {
  const vars = {};
  if (!cssText) return vars;
  const rootBlocks = [...cssText.matchAll(/:root[^{]*\{([^}]+)\}/g)];
  for (const block of rootBlocks) {
    for (const m of block[1].matchAll(/--([a-zA-Z0-9-_]+)\s*:\s*([^;]+);/g)) {
      vars[`--${m[1]}`] = m[2].trim();
    }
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

let READ_ONLY = false;

async function closePopups(pg, { afterLoad = false } = {}) {
  if (READ_ONLY) return;
  const dismissOnce = async () => {
    await pg.evaluate(() => {
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const tryClick = (el) => {
        const target = el?.closest?.('button, a[role="button"], [role="button"]') || el;
        if (!target || !isVisible(target)) return false;
        try { target.click(); return true; } catch { return false; }
      };
      const modalRoot = (el) =>
        el?.closest?.(
          '[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="popup" i], [class*="overlay" i], [class*="dialog" i], [id*="onetrust" i], .cookie-consent, [data-testid="geofencing-modal"], [data-section-type="geofencing"]'
        );

      const geoModal = document.querySelector('[data-testid="geofencing-modal"], [data-section-type="geofencing"]');
      if (geoModal && isVisible(geoModal)) {
        // Confirm redirects to the site root; dismiss with the close control instead.
        const closeBtn = geoModal.querySelector('button .sr-only')?.closest('button')
          || geoModal.querySelector('button[aria-label*="close" i]');
        if (closeBtn) tryClick(closeBtn);
      }

      const CLOSE_SELECTORS = [
        '[aria-label="Close"]', '[aria-label="close"]',
        'button[class*="close" i]',
        '[class*="modal" i] [class*="close" i]',
        '[class*="Modal" i] [class*="close" i]',
        '.close-button', '.modal-close',
        'button[data-testid*="close" i]',
        'svg[class*="close" i]',
      ];
      for (const sel of CLOSE_SELECTORS) {
        document.querySelectorAll(sel).forEach((el) => {
          if (modalRoot(el)) tryClick(el);
        });
      }

      const TEXT_MATCHES = ['confirm', 'accept', 'got it', 'i agree', 'continue', 'ok', 'no thanks', 'no, thanks'];
      document.querySelectorAll('button, a[role="button"]').forEach((el) => {
        const root = modalRoot(el);
        if (!root) return;
        if (root.matches('[data-testid="geofencing-modal"], [data-section-type="geofencing"]')) return;
        const txt = (el.textContent || '').trim().toLowerCase();
        if (TEXT_MATCHES.includes(txt)) tryClick(el);
      });
    });

    const modalScopedSelectors = [
      '[role="dialog"] button:has-text("Accept All")',
      '[role="dialog"] button:has-text("Accept")',
      '[role="dialog"] button:has-text("I Agree")',
      '[role="dialog"] button:has-text("Got it")',
      '[aria-modal="true"] button:has-text("Accept All")',
      '[aria-modal="true"] button:has-text("Accept")',
      '[class*="modal" i]:not([data-testid="geofencing-modal"]) button:has-text("Accept All")',
      '[class*="modal" i]:not([data-testid="geofencing-modal"]) button:has-text("Accept")',
      '[class*="popup" i] button:has-text("Accept All")',
      '[class*="popup" i] button:has-text("Accept")',
      '#onetrust-accept-btn-handler',
      '.cc-btn',
      '.cookie-consent button',
    ];
    const selectors = [
      'button[aria-label="Close"]', 'button[aria-label="close"]',
      '[aria-label*="close" i]',
      '[class*="modal" i] [class*="close" i]',
      '[class*="popup" i] [class*="close" i]',
      '[class*="overlay" i] [class*="close" i]',
      '[class*="dialog" i] [class*="close" i]',
      'button[class*="dismiss" i]', '[id*="close" i]',
      '[data-testid="geofencing-modal"] button:has(.sr-only)',
      '[data-section-type="geofencing"] button:has(.sr-only)',
      'button:has-text("Allow all")', 'button:has-text("No thanks")',
      'a:has-text("No thanks")', 'button:has-text("No, thanks")',
      ...modalScopedSelectors,
    ];
    for (const frame of pg.frames()) {
      for (const sel of selectors) {
        try {
          const el = await frame.$(sel);
          if (el && await el.isVisible()) {
            await el.click({ timeout: 500 });
            await pg.waitForTimeout(300);
          }
        } catch { /* skip */ }
      }
    }
    try { await pg.keyboard.press('Escape'); } catch { /* skip */ }
    await pg.waitForTimeout(400);
  };

  if (afterLoad) {
    await pg.waitForTimeout(2500);
    await dismissOnce();
    await pg.waitForTimeout(1000);
    await dismissOnce();
  } else {
    await dismissOnce();
  }
}

async function waitForHydration(pg, {
  timeoutMs = 20000,
  sectionRootSelector = '[id^="shopify-section"]',
  sectionTypeAttribute = 'data-section-type',
  hydrationMinHtmlLength = 80,
} = {}) {
  // Wait until typed section shells (Shopify) or main content (generic sites)
  // have meaningful inner HTML, or timeout.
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

async function scrollToLazyLoad(pg) {
  await pg.evaluate(() => new Promise((resolve) => {
    let timer;
    const done = () => { obs.disconnect(); resolve(); };
    const obs = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, 800); });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true });
    timer = setTimeout(done, 800);
  }));

  await pg.evaluate(() => new Promise((resolve) => {
    let total = 0; const step = 400;
    const timer = setInterval(() => {
      window.scrollBy(0, step); total += step;
      if (total >= document.body.scrollHeight) { clearInterval(timer); window.scrollTo(0, 0); resolve(); }
    }, 120);
  }));
  await pg.waitForTimeout(500);
}

async function revealHiddenUi(pg, { mobile = false, skipNavHover = false } = {}) {
  // Surfaces markup that only appears after hover / menu open — critical for
  // nav submenus, cart drawer shells, and accordion content.
  if (skipNavHover) return;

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

async function sweepInteractions(pg, cdpClient, useTap, { productPage = false, stayUrl = pg.url(), readOnly = false } = {}) {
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

    const height = await pg.evaluate(() => document.body.scrollHeight);
    for (let y = 0; y < height; y += 200) {
      await pg.evaluate((yy) => window.scrollTo(0, yy), y);
      await pg.waitForTimeout(150);
    }
    await pg.evaluate(() => window.scrollTo(0, 0));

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
    // Mobile: never tap off-page <a> (product cards / nav). Those native taps
    // bypass JS preventDefault and unload the page to about:blank.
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
      if (!url || /^data:/i.test(url)) return;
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

    document.querySelectorAll('video[src], video[poster]').forEach((el) => {
      add(el.currentSrc || el.src, sel(el), 'video');
      add(el.getAttribute('poster'), sel(el) + ' (poster)', 'video[poster]');
    });

    document.querySelectorAll('[style*="url("]').forEach((el) => {
      const m = el.getAttribute('style')?.match(/url\(["']?([^"')]+)/);
      if (m) add(m[1], sel(el), 'inline-style');
    });

    document.querySelectorAll('object[data], embed[src]').forEach((el) => {
      add(el.data || el.src, sel(el), 'object');
    });

    document.querySelectorAll('link[rel*="icon"][href], link[rel="preload"][as="image"][href]').forEach((el) => {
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

async function downloadThemeAssets(page, targetUrl, outDir) {
  await fs.mkdir(`${outDir}/scripts`, { recursive: true });
  const origin = new URL(targetUrl).origin;
  const refs = await page.evaluate(() => {
    const urls = new Set();
    for (const s of document.scripts) {
      if (s.src) urls.add(s.src);
    }
    for (const l of document.querySelectorAll('link[rel="modulepreload"], link[rel="stylesheet"]')) {
      if (l.href) urls.add(l.href);
    }
    return [...urls];
  });

  const manifest = [];
  for (const raw of refs) {
    const resolved = unwrapProxyUrl(raw, targetUrl);
    let sameOrigin = false;
    try {
      sameOrigin = new URL(resolved).origin === origin;
    } catch { /* skip */ }
    const isThemeAsset = /\/assets\/|\/t\/\d+\/assets\//i.test(resolved);
    const isMotionLib = MOTION_SCRIPT_RE.test(resolved);
    if (!sameOrigin && !isMotionLib) continue;
    if (sameOrigin && !isThemeAsset && !isMotionLib) continue;

    const basename = path.basename(new URL(resolved).pathname) || 'asset';
    const localPath = `scripts/${basename}`;
    try {
      const res = await page.request.get(resolved);
      if (!res.ok()) {
        manifest.push({ resolvedUrl: resolved, error: `HTTP ${res.status()}` });
        continue;
      }
      const buf = await res.body();
      await fs.writeFile(`${outDir}/${localPath}`, buf);
      manifest.push({ localPath, resolvedUrl: resolved, bytes: buf.length });
    } catch (e) {
      manifest.push({ resolvedUrl: resolved, error: e.message });
    }
  }
  await fs.writeFile(`${outDir}/scripts-manifest.json`, JSON.stringify(manifest, null, 2));
  return manifest;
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
  const manifest = [];
  let counter = 0;

  for (const [resolvedUrl, { originalRefs, selectors, sources }] of assetUrlMap) {
    if (!shouldCollectAsset(resolvedUrl)) continue;
    try {
      const res = await page.request.get(resolvedUrl);
      if (!res.ok()) {
        manifest.push({ resolvedUrl, error: `HTTP ${res.status()}`, usedIn: [...selectors], sources: [...sources] });
        continue;
      }
      const buf = await res.body();
      const urlExt = (path.extname(new URL(resolvedUrl).pathname).split('?')[0] || '').toLowerCase();
      const ext = sniffAssetExt(buf, urlExt);
      if (!ext) {
        manifest.push({ resolvedUrl, error: 'Not a valid asset (HTML or unknown)', usedIn: [...selectors], sources: [...sources] });
        continue;
      }

      const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 6);
      const subfolder = ext === '.svg' || ext === '.ico' ? 'icons'
        : ['.mp4', '.webm', '.mov'].includes(ext) ? 'video'
        : ext.match(/woff|ttf|otf|eot/) ? 'fonts'
        : ext === '.riv' || ext === '.wasm' ? 'rive'
        : 'images';
      const namePrefix = subfolder === 'icons' ? 'icon'
        : subfolder === 'video' ? 'video'
        : subfolder === 'fonts' ? 'font'
        : subfolder === 'rive' ? 'rive'
        : 'img';
      const cleanName = `${namePrefix}-${counter++}-${hash}${ext}`;
      await fs.writeFile(`${outDir}/assets/${subfolder}/${cleanName}`, buf);
      manifest.push({
        localPath: `assets/${subfolder}/${cleanName}`,
        resolvedUrl,
        originalRefs: [...originalRefs],
        usedIn: [...selectors],
        sources: [...sources],
        bytes: buf.length,
      });
    } catch (e) {
      manifest.push({ resolvedUrl, error: e.message, usedIn: [...selectors], sources: [...sources] });
    }
  }
  return manifest;
}

export async function extractPage(targetUrl, outDir = './extracted') {
  const config = loadSiteConfig();
  const extraction = config.extraction || {};
  const productPattern = extraction.productPagePathPattern
    ? new RegExp(extraction.productPagePathPattern)
    : /\/products\/[^/]+/;
  const isProductPage = productPattern.test(new URL(targetUrl).pathname);
  await fs.mkdir(`${outDir}/assets/images`, { recursive: true });
  await fs.mkdir(`${outDir}/assets/fonts`, { recursive: true });
  await fs.mkdir(`${outDir}/assets/icons`, { recursive: true });
  await fs.mkdir(`${outDir}/assets/video`, { recursive: true });
  await fs.mkdir(`${outDir}/assets/rive`, { recursive: true });
  await fs.mkdir(`${outDir}/videos`, { recursive: true });
  await fs.mkdir(`${outDir}/sections`, { recursive: true });
  await fs.mkdir(`${outDir}/scripts`, { recursive: true });

  const networkAssetUrls = new Set();

  const authCookies = await loadAuthCookies();
  const readOnly = !!authCookies;
  READ_ONLY = readOnly;

  const browser = await launchBrowser();
  try {
    const desktopContext = await browser.newContext({ recordVideo: { dir: `${outDir}/videos` } });
    if (readOnly) await applyAuth(desktopContext, authCookies);
    const page = await desktopContext.newPage();
    const client = await desktopContext.newCDPSession(page);

    page.on('response', (response) => {
      const url = response.url();
      const ct = response.headers()['content-type'] || '';
      if (shouldCollectAsset(url) || /image\/|font\/|video\//i.test(ct) || /\.riv(\?|$)/i.test(url) || /rive/i.test(ct)) {
        networkAssetUrls.add(url);
      }
    });

    await page.goto(targetUrl, PAGE_GOTO_OPTIONS);
    await assertExpectedPage(page, targetUrl, 'after desktop load');
    await guardPage(page, targetUrl, 'closePopups afterLoad', () => closePopups(page, { afterLoad: true }));
    await guardPage(page, targetUrl, 'waitForHydration', () => waitForHydration(page, extraction));
    await guardPage(page, targetUrl, 'scrollToLazyLoad', () => scrollToLazyLoad(page));
    await guardPage(page, targetUrl, 'closePopups', () => closePopups(page));
    await guardPage(page, targetUrl, 'revealHiddenUi', () => revealHiddenUi(page, { mobile: false, skipNavHover: isProductPage }));
    await guardPage(page, targetUrl, 'waitForHydration post-reveal', () => waitForHydration(page, extraction));

    const sectionsIndex = await extractSectionSnapshots(page, outDir, extraction);
    await assertExpectedPage(page, targetUrl, 'after extractSectionSnapshots');
    await fs.writeFile(`${outDir}/page.html`, await page.content());

    const pageMeta = await extractPageMetadata(page, targetUrl, sectionsIndex);
    await fs.writeFile(`${outDir}/page-metadata.json`, JSON.stringify(pageMeta, null, 2));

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
    const fetched = await Promise.all(
      cssChunks
        .filter((c) => c.css === null)
        .map((c) =>
          page.request
            .get(c.base)
            .then(async (r) => ({ base: c.base, css: await r.text() }))
            .catch(() => ({ base: c.base, css: '' }))
        )
    );
    const allChunks = [...cssChunks.filter((c) => c.css !== null), ...fetched];
    const allCss = allChunks.map((c) => c.css).join('\n\n');
    await fs.writeFile(`${outDir}/styles.css`, allCss);

    const cssVariables = extractCssVariables(allCss);
    await fs.writeFile(`${outDir}/css-variables.json`, JSON.stringify(cssVariables, null, 2));
    const computedVars = await captureComputedVariables(page, outDir);

    const scriptsManifest = await downloadThemeAssets(page, targetUrl, outDir);

    const motion = await captureMotion(page, outDir, networkAssetUrls);
    await fs.writeFile(`${outDir}/libraries.json`, JSON.stringify({
      found: motion.libraries,
      scriptHints: motion.scriptHints,
    }, null, 2));

    const scriptSrcsForMaps = await page.evaluate(() => [...document.scripts].map((s) => s.src).filter(Boolean));
    const sourcemapHits = [];
    for (const src of scriptSrcsForMaps) {
      try {
        const text = await (await page.request.get(src)).text();
        const match = text.match(/\/\/# sourceMappingURL=(.+\.map)\s*$/m);
        if (match) {
          const mapUrl = new URL(match[1], src).href;
          const mapRes = await page.request.get(mapUrl).catch(() => null);
          if (mapRes?.ok()) sourcemapHits.push({ script: src, map: mapUrl });
        }
      } catch { /* skip */ }
    }
    await fs.writeFile(`${outDir}/sourcemaps-found.json`, JSON.stringify(sourcemapHits, null, 2));

    const assetUrlMap = new Map();
    const addAssetRef = (url, selector, source) => {
      if (!url) return;
      const resolved = unwrapProxyUrl(url, targetUrl);
      if (!assetUrlMap.has(resolved)) {
        assetUrlMap.set(resolved, { originalRefs: new Set(), selectors: new Set(), sources: new Set() });
      }
      const entry = assetUrlMap.get(resolved);
      entry.originalRefs.add(url);
      if (selector) entry.selectors.add(selector);
      entry.sources.add(source);
    };

    const domRefs = await collectDomAssetRefs(page, targetUrl);
    for (const { url, selector, source } of domRefs) addAssetRef(url, selector, source);

    const bgRefs = await collectComputedBackgroundUrls(page);
    for (const { url, selector } of bgRefs) addAssetRef(url, selector, 'computed-background');

    for (const { base, css } of allChunks) {
      for (const url of extractCssAssetUrls(css, base)) addAssetRef(url, null, `css:${base}`);
    }

    for (const url of networkAssetUrls) addAssetRef(url, null, 'network');

    const manifest = await downloadAssets(page, assetUrlMap, outDir);
    await fs.writeFile(`${outDir}/asset-manifest.json`, JSON.stringify(manifest, null, 2));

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

    const mobileContext = await browser.newContext({ ...devices['iPhone 13'] });
    if (readOnly) await applyAuth(mobileContext, authCookies);
    const mobilePage = await mobileContext.newPage();
    const mobileClient = await mobileContext.newCDPSession(mobilePage);
    await mobilePage.goto(targetUrl, PAGE_GOTO_OPTIONS);
    await assertExpectedPage(mobilePage, targetUrl, 'after mobile load');
    await guardPage(mobilePage, targetUrl, 'mobile closePopups afterLoad', () => closePopups(mobilePage, { afterLoad: true }));
    await guardPage(mobilePage, targetUrl, 'mobile waitForHydration', () => waitForHydration(mobilePage, extraction));
    await guardPage(mobilePage, targetUrl, 'mobile scrollToLazyLoad', () => scrollToLazyLoad(mobilePage));
    await guardPage(mobilePage, targetUrl, 'mobile revealHiddenUi', () => revealHiddenUi(mobilePage, { mobile: true, skipNavHover: isProductPage }));

    await tagExtractSections(mobilePage, extraction);
    await guardPage(mobilePage, targetUrl, 'mobile closePopups before shots', () => closePopups(mobilePage));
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
      console.warn('mobile interaction sweep drifted; falling back to scroll-only:', err.message);
      try {
        mobileRaw = await withTimeout(
          sweepInteractions(mobilePage, mobileClient, true, { productPage: true, stayUrl: targetUrl, readOnly }),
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
    });

    const emptySections = sectionsIndex.filter((s) => !s.hydrated).map((s) => s.sectionType || s.id);
    if (emptySections.length) {
      console.warn(`Warning: ${emptySections.length} section(s) still empty after hydration wait: ${emptySections.join(', ')}`);
    }

    return {
      assetCount: manifest.length,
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
  const [, , targetUrl, outDirArg] = process.argv;
  if (!targetUrl) { console.error('Usage: node extract-page.mjs <url> [outDir]'); process.exit(1); }
  const result = await extractPage(targetUrl, outDirArg || './extracted');
  console.log(
    `Done. ${result.assetCount} assets, ${result.scriptCount} theme scripts, ` +
    `${result.hydratedSectionCount}/${result.sectionCount} hydrated sections, ` +
    `${result.sourcemapCount} sourcemap(s). Desktop + mobile interaction sweeps saved. ` +
    `Inspiration index: ${outDirArg || './extracted'}/inspo-index.md`
  );
  if (result.emptySections?.length) {
    console.warn(`Still-empty sections: ${result.emptySections.join(', ')}`);
  }
}
