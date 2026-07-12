// Extract a fixed URL list into ./extracted/pages/<slug>/ and update index.json.
// Usage (from project root):
//   node scraper/tools/extract-pages.mjs https://example.com/ https://example.com/about
import { extractPage } from './extract-page.mjs';
import fs from 'fs/promises';
import path from 'path';

const argvPages = process.argv.slice(2).filter((a) => !a.startsWith('--'));

if (!argvPages.length) {
  console.error('Usage: node scraper/tools/extract-pages.mjs <url> [url2 ...]');
  console.error('Add URLs to site.config.json or pass them on the command line.');
  process.exit(1);
}

function slugify(url) {
  const u = new URL(url);
  const raw = (u.pathname === '/' || u.pathname === '') ? 'home' : u.pathname.replace(/^\/|\/$/g, '');
  const slug = raw.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  return slug || 'home';
}

const indexPath = './extracted/pages/index.json';
let index = [];
try {
  index = JSON.parse(await fs.readFile(indexPath, 'utf8'));
} catch {
  /* start fresh */
}

for (const url of argvPages) {
  const slug = slugify(url);
  const outDir = `./extracted/pages/${slug}`;
  console.log(`→ ${url}`);
  console.log(`  → ${outDir}`);

  try {
    const result = await extractPage(url, outDir);
    const entry = { url, slug, outDir, ...result, extractedAt: new Date().toISOString() };
    const idx = index.findIndex((e) => e.slug === slug);
    if (idx >= 0) index[idx] = entry;
    else index.push(entry);
    console.log(`  ✓ ${result.assetCount} assets, ${result.hydratedSectionCount}/${result.sectionCount} sections hydrated\n`);
  } catch (e) {
    console.warn(`  ✗ Failed: ${e.message}\n`);
    const entry = { url, slug, error: e.message, extractedAt: new Date().toISOString() };
    const idx = index.findIndex((e) => e.slug === slug);
    if (idx >= 0) index[idx] = entry;
    else index.push(entry);
  }

  await fs.mkdir('./extracted/pages', { recursive: true });
  await fs.writeFile(indexPath, JSON.stringify(index, null, 2));
  await new Promise((r) => setTimeout(r, 1500));
}

console.log(`Done. ${index.length} page(s) in ${indexPath}`);
