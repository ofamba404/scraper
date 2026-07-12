/**
 * Rewrite production URLs to local clone paths during assembly.
 * Configure PATH_MAP and BUILT_PRODUCTS via site.config.json → clone.pathMap / clone.builtProducts.
 */
import { loadSiteConfig } from './load-site-config.mjs';

function getCloneConfig() {
  const config = loadSiteConfig();
  const clone = config.clone ?? {};
  return {
    pathMap: clone.pathMap ?? { '/': 'index.html' },
    builtProducts: new Set(clone.builtProducts ?? []),
    rootPages: clone.rootPages ?? ['index.html'],
    origin: config.origin ?? null,
  };
}

/**
 * @param {string} handle
 * @param {number} depth
 * @param {Set<string>} builtProducts
 */
function localProductHref(handle, depth, builtProducts) {
  const clean = handle.replace(/\.html$/, '');
  if (!builtProducts.has(clean)) return '#';
  if (depth > 0) return `${clean}.html`;
  return `products/${clean}.html`;
}

/**
 * @param {string} html
 * @param {number} [depth]
 */
export function rewriteProductLinks(html, depth = 0) {
  const { builtProducts } = getCloneConfig();
  return html.replace(/href=(["'])\/products\/([^"'?#]+)\1/gi, (_, quote, handle) => {
    return `href=${quote}${localProductHref(handle, depth, builtProducts)}${quote}`;
  });
}

/**
 * @param {string} html
 * @param {number} [depth]
 */
export function rewriteCloneLinks(html, depth = 0) {
  const { pathMap, origin } = getCloneConfig();
  let result = html.replaceAll('href="/"', 'href="index.html"');

  for (const [livePath, localPage] of Object.entries(pathMap)) {
    if (livePath === '/') continue;
    const nestedPage = depth > 0 && !localPage.startsWith('products/') ? `../${localPage}` : localPage;
    result = result.replaceAll(`href="${livePath}"`, `href="${nestedPage}"`);
    result = result.replaceAll(`href='${livePath}'`, `href='${nestedPage}'`);
    if (origin) {
      result = result.replaceAll(`${origin}${livePath}`, nestedPage);
    }
  }

  return rewriteProductLinks(result, depth);
}

/**
 * @param {string} html
 */
export function rewriteNestedPageLinks(html) {
  const { rootPages } = getCloneConfig();
  let result = html;
  for (const page of rootPages) {
    result = result.replaceAll(`href="${page}"`, `href="../${page}"`);
    result = result.replaceAll(`href='${page}'`, `href='../${page}'`);
  }
  return result;
}

/**
 * @param {string} html
 * @param {{ depth?: number }} [options]
 */
export function prepareSectionHtml(html, options = {}) {
  const depth = options.depth ?? 0;
  const assetPrefix = depth === 0 ? 'assets/' : '../assets/';

  let result = html
    .replace(/\.\.\/\.\.\/assets\//g, assetPrefix)
    .replace(/\.\.\/assets\//g, assetPrefix);

  result = rewriteCloneLinks(result, depth);

  if (depth > 0) {
    result = rewriteNestedPageLinks(result);
  }

  return result;
}
