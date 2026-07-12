// extract-page.mjs
// Standalone:  node extract-page.mjs <url> [outDir]
// Or import { extractPage } from './extract-page.mjs' and call it per URL.
import { devices } from 'playwright';
import { launchBrowser } from '../lib/playwright-browser.mjs';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';

// Hosts that look like assets in the DOM but are tracking pixels / beacons.
const SKIP_ASSET_HOST_RE =
  /ojrq\.net|facebook\.com|doubleclick|googletagmanager|google-analytics|analytics\.|pixel\.|hotjar|attn\.tv|impactcdn|tiktok|pinterest|pinimg/i;

const ASSET_EXT_RE = /\.(jpe?g|png|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mov)(\?|$)/i;

// Collection/product pages rarely reach networkidle (analytics, lazy images).
// load + hydration/scroll passes is enough for a faithful snapshot.
const PAGE_GOTO_OPTIONS = { waitUntil: 'load', timeout: 120000 };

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

async function closePopups(pg, { afterLoad = false } = {}) {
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

      const TEXT_MATCHES = ['confirm', 'accept', 'got it', 'i agree', 'continue', 'ok'];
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

async function waitForHydration(pg, { timeoutMs = 20000 } = {}) {
  // Vue/React sections often mount into empty Shopify section shells. Wait until
  // every data-section-type node has meaningful inner HTML, or timeout.
  await pg.evaluate(async (timeout) => {
    const deadline = Date.now() + timeout;
    const isEmptyShell = (el) => {
      const root = el.closest('[id^="shopify-section"]') || el;
      const html = root.innerHTML.replace(/<!--[\s\S]*?-->/g, '').trim();
      return html.length < 80;
    };
    while (Date.now() < deadline) {
      const sections = [...document.querySelectorAll('[data-section-type]')];
      const pending = sections.filter(isEmptyShell);
      if (!pending.length) break;
      await new Promise((r) => setTimeout(r, 400));
    }
  }, timeoutMs);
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
      if (a && !a.getAttribute('href')?.startsWith('#')) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('click', window.__cloneSweepNavBlock, true);
    document.addEventListener('touchend', window.__cloneSweepNavBlock, true);
  });
}

async function restoreNavigationAfterSweep(pg) {
  await pg.evaluate(() => {
    if (window.__cloneSweepNavBlock) {
      document.removeEventListener('click', window.__cloneSweepNavBlock, true);
      document.removeEventListener('touchend', window.__cloneSweepNavBlock, true);
      delete window.__cloneSweepNavBlock;
    }
  });
}

const PRODUCT_INTERACTION_SCOPE =
  '[data-section-type="main-product"], [data-section-type="product-details-v2"], [data-section-type="style-panel"], [data-section-type="product-size-chart"]';

async function sweepInteractions(pg, cdpClient, useTap, { productPage = false } = {}) {
  await preventNavigationDuringSweep(pg);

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

  // Product PDPs on mobile: link taps and CDP swipes often navigate away (including
  // to about:blank). Scroll-only still captures lazy-load and scroll-driven UI.
  if (productPage && useTap) {
    const rawMutations = await pg.evaluate(() => window.__mutations ?? []);
    const waapiCalls = await pg.evaluate(() => window.__waapiCalls ?? []);
    await restoreNavigationAfterSweep(pg);
    return { rawMutations, waapiCalls, cdpAnimations };
  }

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
  const interactionSelector = productPage
    ? `${PRODUCT_INTERACTION_SCOPE} button, ${PRODUCT_INTERACTION_SCOPE} summary, ${PRODUCT_INTERACTION_SCOPE} [role="button"]`
    : 'a, button, [role="button"]';
  const stdHandles = await pg.$$(interactionSelector);
  const allHandles = [...stdHandles, ...pointerHandles].slice(0, productPage ? 40 : 80);

  for (const el of allHandles) {
    try {
      if (useTap) { await el.tap({ timeout: 500 }); } else { await el.hover({ timeout: 500 }); }
      await pg.waitForTimeout(80);
    } catch { /* skip */ }
  }

  if (useTap) {
    await sweepSwipeableElements(pg, cdpClient);
  }

  for (const s of productPage
    ? ['[data-section-type="product-details-v2"] summary', '[data-section-type="main-product"] [aria-expanded="false"]']
    : ['[aria-expanded="false"]', '[class*="menu-toggle"]', '[class*="hamburger"]', 'summary']) {
    const els = await pg.$$(s);
    for (const el of els.slice(0, 5)) {
      try { await el.click({ timeout: 500 }); await pg.waitForTimeout(200); } catch { /* skip */ }
    }
  }

  const rawMutations = await pg.evaluate(() => window.__mutations ?? []);
  const waapiCalls = await pg.evaluate(() => window.__waapiCalls ?? []);
  await restoreNavigationAfterSweep(pg);
  return { rawMutations, waapiCalls, cdpAnimations };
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

    document.querySelectorAll('link[rel*="icon"][href], link[rel="preload"][as="image"][href]').forEach((el) => {
      add(el.href, 'link[rel=' + el.rel + ']', 'link');
    });

    return refs;
  }, baseUrl);
}

async function extractSectionSnapshots(page, outDir) {
  await fs.mkdir(`${outDir}/sections`, { recursive: true });
  const sections = await page.evaluate(() => {
    const out = [];
    const seen = new Set();
    for (const el of document.querySelectorAll('[id^="shopify-section"]')) {
      if (seen.has(el.id)) continue;
      seen.add(el.id);
      const typeEl = el.querySelector('[data-section-type]') || el;
      const inner = el.innerHTML.replace(/<!--[\s\S]*?-->/g, '').trim();
      out.push({
        id: el.id,
        sectionType: typeEl.getAttribute('data-section-type'),
        sectionId: typeEl.getAttribute('data-section-id'),
        template: typeEl.getAttribute('data-section-template-name'),
        group: [...el.classList].find((c) => c.includes('group')) || null,
        order: out.length,
        htmlLength: inner.length,
        hydrated: inner.length >= 80,
        outerHTML: el.outerHTML,
      });
    }
    return out;
  });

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
    if (!sameOrigin) continue;
    // Skip Shopify platform bundles — focus on theme /assets/ files useful for clone behavior.
    if (!/\/assets\/|\/t\/\d+\/assets\//i.test(resolved)) continue;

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
      const subfolder = ext === '.svg' || ext === '.ico' ? 'icons' : ['.mp4', '.webm', '.mov'].includes(ext) ? 'video' : ext.match(/woff|ttf|otf|eot/) ? 'fonts' : 'images';
      const namePrefix = subfolder === 'icons' ? 'icon' : subfolder === 'video' ? 'video' : subfolder === 'fonts' ? 'font' : 'img';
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
  const isProductPage = /\/products\/[^/]+/.test(new URL(targetUrl).pathname);
  await fs.mkdir(`${outDir}/assets/images`, { recursive: true });
  await fs.mkdir(`${outDir}/assets/fonts`, { recursive: true });
  await fs.mkdir(`${outDir}/assets/icons`, { recursive: true });
  await fs.mkdir(`${outDir}/assets/video`, { recursive: true });
  await fs.mkdir(`${outDir}/videos`, { recursive: true });
  await fs.mkdir(`${outDir}/sections`, { recursive: true });
  await fs.mkdir(`${outDir}/scripts`, { recursive: true });

  const networkAssetUrls = new Set();

  const browser = await launchBrowser();
  try {
    const desktopContext = await browser.newContext({ recordVideo: { dir: `${outDir}/videos` } });
    const page = await desktopContext.newPage();
    const client = await desktopContext.newCDPSession(page);

    page.on('response', (response) => {
      const url = response.url();
      const ct = response.headers()['content-type'] || '';
      if (shouldCollectAsset(url) || /image\/|font\/|video\//i.test(ct)) {
        networkAssetUrls.add(url);
      }
    });

    await page.goto(targetUrl, PAGE_GOTO_OPTIONS);
    await assertExpectedPage(page, targetUrl, 'after desktop load');
    await guardPage(page, targetUrl, 'closePopups afterLoad', () => closePopups(page, { afterLoad: true }));
    await guardPage(page, targetUrl, 'waitForHydration', () => waitForHydration(page));
    await guardPage(page, targetUrl, 'scrollToLazyLoad', () => scrollToLazyLoad(page));
    await guardPage(page, targetUrl, 'closePopups', () => closePopups(page));
    await guardPage(page, targetUrl, 'revealHiddenUi', () => revealHiddenUi(page, { mobile: false, skipNavHover: isProductPage }));
    await guardPage(page, targetUrl, 'waitForHydration post-reveal', () => waitForHydration(page));

    const sectionsIndex = await extractSectionSnapshots(page, outDir);
    await assertExpectedPage(page, targetUrl, 'after extractSectionSnapshots');
    await fs.writeFile(`${outDir}/page.html`, await page.content());

    const pageMeta = await extractPageMetadata(page, targetUrl, sectionsIndex);
    await fs.writeFile(`${outDir}/page-metadata.json`, JSON.stringify(pageMeta, null, 2));

    const cssChunks = await page.evaluate(() => {
      const chunks = [];
      for (const sheet of document.styleSheets) {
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

    const scriptsManifest = await downloadThemeAssets(page, targetUrl, outDir);

    const libraries = await page.evaluate(() => {
      const found = [];
      if (window.gsap) found.push({ lib: 'GSAP', version: window.gsap.version || 'unknown' });
      if (window.ScrollTrigger) found.push({ lib: 'GSAP ScrollTrigger' });
      if (window.Swiper) found.push({ lib: 'Swiper', version: window.Swiper?.version || 'unknown' });
      if (window.Motion) found.push({ lib: 'Motion (motion.dev)' });
      if (document.querySelector('[data-aos]')) found.push({ lib: 'AOS (data-aos attributes present)' });
      if (document.querySelector('.wow')) found.push({ lib: 'WOW.js (.wow class present)' });
      const scriptSrcs = [...document.scripts].map((s) => s.src).filter(Boolean);
      const hints = scriptSrcs.filter((s) => /gsap|framer|motion|aos\.js|scrollmagic|lottie|swiper/i.test(s));
      return { found, scriptHints: hints };
    });
    await fs.writeFile(`${outDir}/libraries.json`, JSON.stringify(libraries, null, 2));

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

    await assertExpectedPage(page, targetUrl, 'before desktop interaction sweep');
    const desktopRaw = await sweepInteractions(page, client, false, { productPage: isProductPage });
    await assertExpectedPage(page, targetUrl, 'after desktop interaction sweep');
    await fs.writeFile(`${outDir}/interactions-desktop.json`, JSON.stringify({
      summarizedMutations: summarize(desktopRaw.rawMutations),
      waapiCalls: desktopRaw.waapiCalls,
      cdpAnimations: desktopRaw.cdpAnimations,
      rawMutationCount: (desktopRaw.rawMutations ?? []).length,
    }, null, 2));

    await desktopContext.close();

    const mobileContext = await browser.newContext({ ...devices['iPhone 13'] });
    const mobilePage = await mobileContext.newPage();
    const mobileClient = await mobileContext.newCDPSession(mobilePage);
    await mobilePage.goto(targetUrl, PAGE_GOTO_OPTIONS);
    await assertExpectedPage(mobilePage, targetUrl, 'after mobile load');
    await guardPage(mobilePage, targetUrl, 'mobile closePopups afterLoad', () => closePopups(mobilePage, { afterLoad: true }));
    await guardPage(mobilePage, targetUrl, 'mobile waitForHydration', () => waitForHydration(mobilePage));
    await guardPage(mobilePage, targetUrl, 'mobile scrollToLazyLoad', () => scrollToLazyLoad(mobilePage));
    await guardPage(mobilePage, targetUrl, 'mobile revealHiddenUi', () => revealHiddenUi(mobilePage, { mobile: true, skipNavHover: isProductPage }));

    await assertExpectedPage(mobilePage, targetUrl, 'before mobile interaction sweep');
    const mobileRaw = await sweepInteractions(mobilePage, mobileClient, true, { productPage: isProductPage });
    await assertExpectedPage(mobilePage, targetUrl, 'after mobile interaction sweep');
    await fs.writeFile(`${outDir}/interactions-mobile.json`, JSON.stringify({
      summarizedMutations: summarize(mobileRaw.rawMutations),
      waapiCalls: mobileRaw.waapiCalls,
      cdpAnimations: mobileRaw.cdpAnimations,
      rawMutationCount: (mobileRaw.rawMutations ?? []).length,
    }, null, 2));

    await mobileContext.close();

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
    `${result.sourcemapCount} sourcemap(s). Desktop + mobile interaction sweeps saved.`
  );
  if (result.emptySections?.length) {
    console.warn(`Still-empty sections: ${result.emptySections.join(', ')}`);
  }
}
