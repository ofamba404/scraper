/**
 * Shared helpers for scripts/assemble-*.mjs page builders.
 */
import fs from 'fs';
import path from 'path';
import { prepareSectionHtml } from './rewrite-clone-links.mjs';
import { FAVICON_LINK } from './page-head.mjs';

const CHROME_SECTIONS = new Set(['global-banner', 'header', 'cart-drawer', 'post-atc-modal']);

const VENDOR_SCRIPTS = [
  'vendor/gsap.min.js',
  'vendor/ScrollTrigger.min.js',
  'vendor/swiper-bundle.min.js',
];

const SHARED_DEFER_SCRIPTS = [
  'js/shared/dom-utils.js',
  'js/shared/scroll-lock.js',
  'js/shared/cart.js',
  'js/layout/cart-upsells-data.js',
  'js/shared/add-to-cart.js',
];

/**
 * @param {object} ctx
 * @param {string} ctx.cloneRoot
 * @param {string} ctx.sectionsRoot
 */
export function createPageAssembler({ cloneRoot, sectionsRoot }) {
  function resolveIncludes(html, sectionDir, depth = 0) {
    return html.replace(/<!--\s*@include\s+([\w-]+)\s*-->/g, (_match, name) => {
      const localInclude = path.join(sectionDir, `${name}.html`);
      const sharedInclude = path.join(sectionsRoot, 'collections', `${name}.html`);
      const includeFile = fs.existsSync(localInclude)
        ? localInclude
        : sharedInclude;

      if (!fs.existsSync(includeFile)) {
        throw new Error(`Missing include file: ${includeFile}`);
      }

      const included = prepareSectionHtml(fs.readFileSync(includeFile, 'utf8'), { depth }).trim();
      return resolveIncludes(included, path.dirname(includeFile), depth);
    });
  }

  /**
   * @param {object} section
   * @param {number} depth
   */
  function readSection(section, depth = 0) {
    const file = path.join(sectionsRoot, section.group, `${section.name}.html`);
    if (!fs.existsSync(file)) {
      throw new Error(`Missing section file: ${file}`);
    }

    let html = prepareSectionHtml(fs.readFileSync(file, 'utf8'), { depth }).trim();
    html = resolveIncludes(html, path.dirname(file), depth);
    return html;
  }

  function cssHref(section, prefix) {
    if (section.cssPath) return `${prefix}${section.cssPath}`;
    return `${prefix}css/${section.group}/${section.name}.css`;
  }

  function jsSrc(section, prefix) {
    if (section.jsPath) return `${prefix}${section.jsPath}`;
    return `${prefix}js/${section.group}/${section.name}.js`;
  }

  /**
   * @param {object} options
   * @param {Array} options.sections
   * @param {number} [options.depth]
   * @param {string[]} [options.extraStylesheets]
   * @param {string[]} [options.leadingStylesheets]
   * @param {string[]} [options.extraDeferScripts]
   * @param {boolean} [options.includeMotionPath]
   * @param {'flat'|'main-wrap'|'product'} [options.bodyLayout]
   * @param {string[]} [options.mainExclude] — section names kept outside <main> on product pages
   */
  function buildStylesheets({
    sections,
    depth = 0,
    extraStylesheets = [],
    leadingStylesheets = [],
  }) {
    const prefix = depth > 0 ? '../' : '';
    const lines = [`    <link rel="stylesheet" href="${prefix}css/global.css" />`];
    const seen = new Set(lines);

    for (const href of [...leadingStylesheets, ...extraStylesheets]) {
      const resolved = href.startsWith('http') || href.startsWith('../') ? href : `${prefix}${href}`;
      if (seen.has(resolved)) continue;
      lines.push(`    <link rel="stylesheet" href="${resolved}" />`);
      seen.add(resolved);
    }

    for (const section of sections) {
      if (!section.css) continue;
      const href = cssHref(section, prefix);
      if (seen.has(href)) continue;
      lines.push(`    <link rel="stylesheet" href="${href}" />`);
      seen.add(href);
    }

    return lines.join('\n');
  }

  function buildScripts({
    sections,
    depth = 0,
    extraDeferScripts = [],
    includeMotionPath = false,
  }) {
    const prefix = depth > 0 ? '../' : '';
    const lines = VENDOR_SCRIPTS.map((src) => `    <script src="${prefix}${src}"></script>`);

    if (includeMotionPath) {
      lines.push(
        '    <script src="https://cdn.jsdelivr.net/npm/gsap@3.12.7/dist/MotionPathPlugin.min.js"></script>'
      );
    }

    lines.push(`    <script src="${prefix}js/shared/vendor-loader.js"></script>`);

    for (const src of [...SHARED_DEFER_SCRIPTS, ...extraDeferScripts]) {
      lines.push(`    <script src="${prefix}${src}" defer></script>`);
    }

    for (const section of sections) {
      if (section.js) {
        lines.push(`    <script src="${jsSrc(section, prefix)}" defer></script>`);
      }
    }

    return lines.join('\n');
  }

  function sectionBlock(section, depth = 0) {
    const html = readSection(section, depth);
    const label = section.name.replace(/-/g, ' ');
    return `    <!-- ${label} (from /clone/sections/${section.group}/${section.name}.html) -->\n${html}`;
  }

  function buildBody({
    sections,
    depth = 0,
    bodyLayout = 'flat',
    mainExclude = [],
  }) {
    if (bodyLayout === 'flat') {
      return sections.map((section) => sectionBlock(section, depth)).join('\n\n');
    }

    const excludeFromMain = new Set([...CHROME_SECTIONS, 'footer', ...mainExclude]);
    const chrome = sections.filter((section) => CHROME_SECTIONS.has(section.name));
    const main = sections.filter((section) => !excludeFromMain.has(section.name));
    const footer = sections.filter((section) => section.name === 'footer');

    return `${chrome.map((section) => sectionBlock(section, depth)).join('\n\n')}

    <main id="main-content">
${main.map((section) => sectionBlock(section, depth)).join('\n\n')}
    </main>

${footer.map((section) => sectionBlock(section, depth)).join('\n\n')}`;
  }

  /**
   * @param {object} config
   * @param {string} config.outFile
   * @param {string} config.title
   * @param {string} [config.bodyClass]
   * @param {string} [config.metaDescription]
   * @param {Array} config.sections
   * @param {string} [config.headExtra] — additional <head> markup (preload, etc.)
   */
  function writePage(config) {
    const depth = config.depth ?? 0;
    const prefix = depth > 0 ? '../' : '';
    const favicon = config.favicon === false ? '' : `\n${FAVICON_LINK.replace('assets/', `${prefix}assets/`)}`;
    const metaDescription = config.metaDescription
      ? `\n    <meta name="description" content="${config.metaDescription}" />`
      : '';
    const headExtra = config.headExtra ? `\n${config.headExtra}` : '';

    const html = `<!DOCTYPE html>
<html lang="en-US">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${config.title}</title>${favicon}${metaDescription}${headExtra}
    <link rel="stylesheet" href="${prefix}vendor/swiper-bundle.min.css" />
${buildStylesheets(config)}
  </head>
  <body${config.bodyClass ? ` class="${config.bodyClass}"` : ''}>
${buildBody(config)}

${buildScripts(config)}
  </body>
</html>
`;

    fs.mkdirSync(path.dirname(config.outFile), { recursive: true });
    fs.writeFileSync(config.outFile, html, 'utf8');
    console.log(`Wrote ${config.outFile} (${config.sections.length} sections)`);
  }

  return {
    readSection,
    buildStylesheets,
    buildScripts,
    buildBody,
    sectionBlock,
    writePage,
  };
}
