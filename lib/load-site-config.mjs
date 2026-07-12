/**
 * Load site.config.json from the project root (parent of /scraper/).
 * Falls back to scraper/lib/default-site-config.json.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_CONFIG_PATH = path.join(__dirname, 'default-site-config.json');

/**
 * @param {string} [projectRoot] — directory containing site.config.json
 * @returns {object}
 */
export function loadSiteConfig(projectRoot = process.cwd()) {
  const customPath = path.join(projectRoot, 'site.config.json');
  const raw = fs.existsSync(customPath)
    ? fs.readFileSync(customPath, 'utf8')
    : fs.readFileSync(DEFAULT_CONFIG_PATH, 'utf8');

  const config = JSON.parse(raw);
  if (config.$schema) delete config.$schema;
  return config;
}

/**
 * Merge crawl skip patterns into a single RegExp for path matching.
 * @param {object} config
 */
export function buildSkipPathRe(config) {
  const patterns = config?.crawl?.skipPathPatterns ?? [];
  if (!patterns.length) return null;
  const body = patterns.map((p) => p.replace(/^\//, '')).join('|');
  return new RegExp(`/(?:${body})`, 'i');
}
