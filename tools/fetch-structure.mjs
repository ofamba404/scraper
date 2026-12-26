// Save the files an Awwwards / custom-built page is actually made of.
// Automatically falls back to stealth Playwright if raw fetch hits a 403/429/Cloudflare challenge.
//
// Usage: node fetch-structure.mjs <url> <destDir>
// Writes destDir/ssr.html, destDir/css/*, destDir/stylesheets.json,
// destDir/root-font.json, destDir/scripts.json, destDir/usable.md

import fs from 'fs/promises';
import path from 'path';
import { launchBrowser, createStealthContext, REALISTIC_DESKTOP_UA } from '../lib/playwright-browser.mjs';
import { GL_ARGS } from '../lib/viewports.mjs';
import { runPool } from '../lib/async-pool.mjs';

const url = process.argv[2];
const dest = process.argv[3];
if (!url || !dest) {
  console.error('Usage: node fetch-structure.mjs <url> <destDir>');
  process.exit(1);
}

function absUrl(href, base) {
  try { return new URL(href, base).href; } catch { return null; }
}

function isBotChallengeHtml(html) {
  if (!html || html.length < 100) return true;
  return /cf-browser-verification|challenges\.cloudflare\.com|turnstile|Just a moment\.\.\.|Attention Required!\s*\|\s*Cloudflare|Access Denied|Checking your browser/i.test(html);
}

async function fetchText(target) {
  const res = await fetch(target, {
    headers: {
      'user-agent': REALISTIC_DESKTOP_UA,
      accept: 'text/html,text/css,*/*',
      'accept-language': 'en-US,en;q=0.9',
    },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`${res.status} ${target}`);
  return { text: await res.text(), finalUrl: res.url };
}

function headLinks(html, base) {
  const head = html.slice(0, Math.max(0, html.toLowerCase().indexOf('</head>')));
  const links = [];
  const re = /<link\b[^>]*>/gi;
  for (const tag of head.match(re) || []) {
    const rel = /rel=["']([^"']+)["']/i.exec(tag)?.[1] || '';
    const as = /as=["']([^"']+)["']/i.exec(tag)?.[1] || '';
    const href = /href=["']([^"']+)["']/i.exec(tag)?.[1];
    const isCss = /stylesheet/i.test(rel) || (/preload/i.test(rel) && /style/i.test(as));
    if (!isCss || !href || href.startsWith('data:')) continue;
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
  const re = new RegExp(`\\b${name}\\b`, 'g');
  return (html.match(re) || []).length;
}

const destAbs = path.resolve(dest);
await fs.mkdir(path.join(destAbs, 'css'), { recursive: true });

let html = '';
let finalUrl = url;
let usedBrowserFallback = false;

try {
  const got = await fetchText(url);
  if (isBotChallengeHtml(got.text)) {
    throw new Error('Bot/WAF challenge detected in raw fetch');
  }
  html = got.text;
  finalUrl = got.finalUrl;
} catch (err) {
  console.warn(`[fetch-structure] raw fetch blocked/failed (${err.message}); falling back to stealth Playwright...`);
  usedBrowserFallback = true;
}

let rootFont = null;
let windowGsap = null;
let browser = null;
let browserCssFallback = [];

try {
  browser = await launchBrowser({ args: GL_ARGS });
  const ctx = await createStealthContext(browser);
  const tab = await ctx.newPage();

  if (usedBrowserFallback) {
    await tab.setViewportSize({ width: 1440, height: 900 });
    await tab.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await tab.waitForTimeout(3500);
    html = await tab.content();
    finalUrl = tab.url();
    browserCssFallback = await tab.evaluate(() => {
      const out = [];
      for (const s of document.styleSheets) {
        if (s.href) out.push(s.href);
      }
      return [...new Set(out)];
    }).catch(() => []);
  }

  rootFont = {};
  for (const width of [1440, 390]) {
    await tab.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    if (!(usedBrowserFallback && width === 1440)) {
      await tab.goto(finalUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
      await tab.waitForTimeout(1500);
    }
    const measured = await tab.evaluate(() => ({
      fontSize: getComputedStyle(document.documentElement).fontSize,
      gsap: Boolean(window.gsap),
    }));
    rootFont[String(width)] = measured.fontSize;
    windowGsap = measured.gsap;
  }

  // Save SSR/rendered HTML & fetch stylesheets concurrently (using browser request context if raw fetch was blocked)
  await fs.writeFile(path.join(destAbs, 'ssr.html'), html);
  const links = [...new Set([...headLinks(html, finalUrl), ...browserCssFallback])];

  const saved = await runPool(links, 6, async (href, idx) => {
    const file = `css/${String(idx + 1).padStart(2, '0')}.css`;
    try {
      let text;
      if (usedBrowserFallback) {
        const res = await tab.request.get(href, { timeout: 25000 });
        if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
        text = await res.text();
      } else {
        text = (await fetchText(href)).text;
      }
      if (text.length > 8_000_000) {
        return { href, file, error: 'over 8MB, not saved' };
      }
      await fs.writeFile(path.join(destAbs, file), text);
      return { href, file, bytes: text.length };
    } catch (e) {
      return { href, file, error: e.message };
    }
  });

  await fs.writeFile(path.join(destAbs, 'stylesheets.json'), JSON.stringify(saved, null, 2));
  await fs.writeFile(path.join(destAbs, 'root-font.json'), JSON.stringify(rootFont, null, 2));

  const scripts = scriptSrcs(html, finalUrl);
  await fs.writeFile(path.join(destAbs, 'scripts.json'), JSON.stringify(scripts, null, 2));

  const surface = {
    dataParallax: countAttr(html, 'data-parallax-speed'),
    dataSplit: countAttr(html, 'data-split'),
    canvas: (html.match(/<canvas\b/gi) || []).length,
    webgl3d: /\.(?:glb|gltf|splinecode|hdr|exr|ktx2)\b|three(?:\.min|\.module)?\.js|spline-viewer|model-viewer|@react-three/i.test(html),
    rive: /\.riv\b|@rive-app|rive\.app/i.test(html),
    lottie: /lottie|bodymovin|dotlottie/i.test(html),
    lenis: /lenis/i.test(html),
    shopify: /shopify-section|cdn\.shopify/i.test(html),
    webflow: /data-wf-|w-nav/i.test(html),
    nuxt: /__NUXT__|\/_nuxt\//i.test(html),
    next: /__NEXT_DATA__|\/_next\//i.test(html),
    framer: /data-framer|framerusercontent/i.test(html),
    utility: (html.match(/\b(?:sm:|md:|lg:|xl:|px-|py-|text-\[|gap-)/g) || []).length,
    transitionLib: /barba|swup|highway\.js|data-taxi/i.test(html),
  };

  const head = html.slice(0, Math.max(0, html.toLowerCase().indexOf('</head>')));
  const inlineBytes = [...head.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].reduce((n, m) => n + m[1].length, 0);
  const cssOk = saved.filter((s) => s.bytes > 0);
  const cssReady = cssOk.length > 0 || inlineBytes > 2000;
  const runtime = surface.rive || surface.lottie || surface.webgl3d || surface.canvas > 1;
  let verdict = 'source';
  if (!cssReady && surface.utility > 20) verdict = 'computed-only';
  else if (!cssReady && runtime) verdict = 'runtime';
  else if (!cssReady) verdict = 'insufficient';
  else if (runtime) verdict = 'source+runtime';

  const seen = Object.entries(surface).filter(([, v]) => v === true || (typeof v === 'number' && v > 0)).map(([k, v]) => `${k}=${v}`);
  const lines = [
    '# Structure pack',
    '',
    `URL: ${finalUrl}`,
    `Verdict: ${verdict}`,
    `Fetch mode: ${usedBrowserFallback ? 'stealth Playwright fallback' : 'direct HTTP'}`,
    `Stylesheets saved: ${cssOk.length} of ${saved.length}. Inline head CSS: ${inlineBytes} bytes`,
    `Root font: ${rootFont && !rootFont.error ? `1440 ${rootFont['1440']}, 390 ${rootFont['390']}` : 'not measured'}`,
    `window.gsap: ${windowGsap === null ? 'not measured' : windowGsap ? 'yes' : 'no'}`,
    `Signals: ${seen.join(', ') || 'none recognized'}`,
    '',
    'Obey the verdict. A green Job A validate does not override it. The meaning of each verdict is in the scrape-site skill, docs/CLASSIFY.md.',
    '',
  ];
  if (verdict === 'source' || verdict === 'source+runtime') {
    lines.push('Layout CSS is in this folder. Build from it. Do not redraw sections from screenshots.');
  }
  if (verdict === 'computed-only') {
    lines.push('No stylesheet. The source is computed style at 1440 and at 390. One viewport does not contain the other breakpoint.');
  }
  if (verdict === 'runtime' || verdict === 'source+runtime') {
    lines.push('Part of the page is a 3D/WebGL, canvas, Rive, or Lottie runtime. Run extract-page.mjs to capture assets/3d/, shaders/, and motion-code.md.');
  }
  if (verdict === 'insufficient') {
    lines.push('This pack does not contain the layout. Stop. Do not invent the page from a screenshot. Say which file is missing.');
  }
  if (windowGsap === false && (surface.dataParallax || surface.dataSplit || runtime || surface.next || surface.nuxt || surface.lenis)) {
    lines.push('Motion is on the page and GSAP is not on window. Run extract-page.mjs to inspect motion-code.md for bundled timelines/eases.');
  }
  if (surface.transitionLib) {
    lines.push('A page-transition library is present. Read motion-code.md before replacing navigation with a fade.');
  }
  lines.push('The operator chooses color, copy, and photographs.');
  await fs.writeFile(path.join(destAbs, 'usable.md'), lines.join('\n') + '\n');

  console.log(lines.filter(Boolean).join('\n'));
  if (verdict === 'insufficient') process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
}
