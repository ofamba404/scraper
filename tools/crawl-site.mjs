// crawl-site.mjs
// Usage:
//   node crawl-site.mjs <homepage-url> [max-pages] [--skip-existing]
//
// Discovers same-origin pages (sitemap indexes, robots.txt, hydrated link crawl)
// and runs extractPage() on each one into ./extracted/pages/<slug>/.
import { chromium } from 'playwright';
import { extractPage } from './extract-page.mjs';
// Run from project root: node scraper/tools/crawl-site.mjs <url>
import fs from 'fs/promises';
import path from 'path';

const argv = process.argv.slice(2);
const skipExisting = argv.includes('--skip-existing');
const positional = argv.filter((a) => !a.startsWith('--'));
const [homepageUrl, maxPagesArg] = positional;

if (!homepageUrl) {
  console.error('Usage: node crawl-site.mjs <homepage-url> [max-pages] [--skip-existing]');
  process.exit(1);
}
const maxPages = parseInt(maxPagesArg || '15', 10);

const SKIP_PATH_RE =
  /\/(cart|checkout|account|challenge|password|admin|apps\/|policies\/|cdn\/|api\/)/i;
const SKIP_EXT_RE = /\.(pdf|zip|jpg|jpeg|png|gif|svg|webp|woff2?|ttf|mp4|webm|xml|json)$/i;

function slugify(url) {
  const u = new URL(url);
  const raw = (u.pathname === '/' || u.pathname === '') ? 'home' : u.pathname.replace(/^\/|\/$/g, '');
  const slug = raw.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  return slug || 'home';
}

function normalizeUrl(raw, origin) {
  try {
    const u = new URL(raw, origin);
    if (u.origin !== origin) return null;
    u.hash = '';
    // Drop common tracking params
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_|^fbclid$|^gclid$/i.test(key)) u.searchParams.delete(key);
    }
    return u.href;
  } catch {
    return null;
  }
}

function shouldCrawl(url) {
  try {
    const u = new URL(url);
    if (SKIP_PATH_RE.test(u.pathname)) return false;
    if (SKIP_EXT_RE.test(u.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

function scoreUrl(url) {
  const p = new URL(url).pathname;
  if (p === '/' || p === '') return 0;
  if (/^\/collections\//i.test(p)) return 10;
  if (/^\/products\//i.test(p)) return 20;
  if (/^\/pages\//i.test(p)) return 30;
  if (/^\/blogs?\//i.test(p)) return 40;
  return 50;
}

async function fetchText(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) return null;
  return res.text();
}

async function parseSitemapUrls(sitemapUrl, origin, seen = new Set()) {
  if (seen.has(sitemapUrl)) return [];
  seen.add(sitemapUrl);

  const xml = await fetchText(sitemapUrl);
  if (!xml) return [];

  const locs = [...xml.matchAll(/<loc>\s*(.*?)\s*<\/loc>/gi)].map((m) => m[1].trim());
  const childSitemaps = locs.filter((u) => /sitemap.*\.xml$/i.test(u));
  const pageUrls = locs.filter((u) => !/sitemap.*\.xml$/i.test(u));

  const nested = [];
  for (const child of childSitemaps) {
    nested.push(...await parseSitemapUrls(child, origin, seen));
  }

  return [...pageUrls, ...nested]
    .map((u) => normalizeUrl(u, origin))
    .filter((u) => u && shouldCrawl(u));
}

async function discoverFromRobots(origin) {
  const robots = await fetchText(`${origin}/robots.txt`);
  if (!robots) return { robotsText: null, sitemapUrls: [] };
  const sitemapUrls = [...robots.matchAll(/^sitemap:\s*(.+)$/gim)].map((m) => m[1].trim());
  return { robotsText: robots, sitemapUrls };
}

async function discoverFromHydratedLinks(startUrl) {
  const origin = new URL(startUrl).origin;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(startUrl, { waitUntil: 'networkidle', timeout: 90000 });

    // Dismiss geofencing / cookie modals so nav links are reachable
    await page.evaluate(() => {
      const geoModal = document.querySelector('[data-testid="geofencing-modal"], [data-section-type="geofencing"]');
      if (geoModal) {
        for (const btn of geoModal.querySelectorAll('button')) {
          const txt = (btn.textContent || '').trim().toLowerCase();
          if (txt === 'confirm' || txt === 'continue') btn.click();
        }
      }
    });
    await page.waitForTimeout(1500);

    const links = await page.evaluate((origin) => {
      const urls = new Set();
      for (const a of document.querySelectorAll('a[href]')) {
        try {
          const u = new URL(a.href, origin);
          if (u.origin === origin) urls.add(u.href.split('#')[0]);
        } catch { /* skip */ }
      }
      return [...urls];
    }, origin);

    return links.map((u) => normalizeUrl(u, origin)).filter((u) => u && shouldCrawl(u));
  } finally {
    await browser.close().catch(() => {});
  }
}

async function discoverUrls(startUrl) {
  const origin = new URL(startUrl).origin;
  const found = new Set([normalizeUrl(startUrl, origin)]);

  const { robotsText, sitemapUrls: robotsSitemaps } = await discoverFromRobots(origin);
  if (robotsText) {
    console.log('--- robots.txt (first 500 chars) ---');
    console.log(robotsText.slice(0, 500));
    console.log('---');
  }

  const sitemapCandidates = [
    ...robotsSitemaps,
    `${origin}/sitemap.xml`,
    `${origin}/sitemap_index.xml`,
  ];

  for (const sm of [...new Set(sitemapCandidates)]) {
    try {
      const urls = await parseSitemapUrls(sm, origin);
      if (urls.length) {
        console.log(`Sitemap ${sm}: ${urls.length} URL(s)`);
        urls.forEach((u) => found.add(u));
      }
    } catch { /* try next */ }
  }

  if (found.size <= 1) {
    console.log('No sitemap URLs — falling back to hydrated link crawl from homepage…');
    const links = await discoverFromHydratedLinks(startUrl);
    links.forEach((u) => found.add(u));
  }

  const sorted = [...found]
    .filter(Boolean)
    .sort((a, b) => scoreUrl(a) - scoreUrl(b) || a.localeCompare(b));

  return sorted;
}

async function loadExistingIndex(indexPath) {
  try {
    const raw = await fs.readFile(indexPath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

const discovered = await discoverUrls(homepageUrl);
const indexPath = './extracted/pages/index.json';
const existingIndex = skipExisting ? await loadExistingIndex(indexPath) : [];
const existingSlugs = new Set(existingIndex.filter((e) => !e.error).map((e) => e.slug));

let urls = discovered;
if (skipExisting) {
  urls = discovered.filter((u) => !existingSlugs.has(slugify(u)));
}

urls = urls.slice(0, maxPages);

console.log(`Found ${discovered.length} crawlable URL(s) on ${new URL(homepageUrl).origin}`);
console.log(`Processing ${urls.length} (cap: ${maxPages}${skipExisting ? ', skipping existing' : ''}).`);
console.log('Each page takes ~60–120s (desktop + mobile passes). Let it run.\n');

const index = skipExisting ? [...existingIndex] : [];

for (const url of urls) {
  const slug = slugify(url);
  const outDir = `./extracted/pages/${slug}`;
  console.log(`→ ${url}`);
  console.log(`  → ${outDir}`);

  if (skipExisting && existingSlugs.has(slug)) {
    console.log('  (skipped — already in index.json)\n');
    continue;
  }

  try {
    const result = await extractPage(url, outDir);
    const entry = { url, slug, outDir, ...result, extractedAt: new Date().toISOString() };
    const existingIdx = index.findIndex((e) => e.slug === slug);
    if (existingIdx >= 0) index[existingIdx] = entry;
    else index.push(entry);

    if (result.emptySections?.length) {
      console.warn(`  ⚠ ${result.emptySections.length} empty section(s): ${result.emptySections.join(', ')}`);
    }
    console.log(`  ✓ ${result.assetCount} assets, ${result.hydratedSectionCount}/${result.sectionCount} sections hydrated\n`);
  } catch (e) {
    console.warn(`  ✗ Failed: ${e.message}\n`);
    const entry = { url, slug, error: e.message, extractedAt: new Date().toISOString() };
    const existingIdx = index.findIndex((e) => e.slug === slug);
    if (existingIdx >= 0) index[existingIdx] = entry;
    else index.push(entry);
  }

  await fs.mkdir('./extracted/pages', { recursive: true });
  await fs.writeFile(indexPath, JSON.stringify(index, null, 2));
  await new Promise((r) => setTimeout(r, 1500));
}

console.log(`\nDone. ${index.length} page(s) in extracted/pages/index.json`);
