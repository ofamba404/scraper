/**
 * Example assemble script — copy to scripts/assemble-home.mjs and customize.
 *
 * Usage: node scripts/assemble-home.mjs
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { createPageAssembler } from '../scraper/lib/assemble-page.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.join(__dirname, '..');
const cloneRoot = path.join(projectRoot, 'clone');
const sectionsRoot = path.join(cloneRoot, 'sections');

const { writePage } = createPageAssembler({ cloneRoot, sectionsRoot });

const sections = [
  { group: 'layout', name: 'global-banner', css: true, js: true },
  { group: 'layout', name: 'header', css: true, js: true },
  { group: 'home', name: 'hero', css: true, js: true },
  { group: 'home', name: 'category-row', css: true, js: true },
  { group: 'layout', name: 'footer', css: true, js: true },
];

writePage({
  outFile: path.join(cloneRoot, 'index.html'),
  title: 'Home — My Site Clone',
  metaDescription: 'Static clone homepage',
  sections,
  bodyLayout: 'main-wrap',
});
