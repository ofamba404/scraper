/**
 * Validate extraction output quality before starting Phase 3/4.
 *
 * Usage:
 *   node scraper/tools/validate-extraction.mjs extracted/pages/home
 *   node scraper/tools/validate-extraction.mjs extracted/pages --all
 */
import fs from 'fs/promises';
import path from 'path';

const [, , targetArg, ...rest] = process.argv;
const checkAll = rest.includes('--all');

if (!targetArg) {
  console.error('Usage: node scraper/tools/validate-extraction.mjs <extract-dir> [--all]');
  process.exit(1);
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function validateDir(dir) {
  const issues = [];
  const warnings = [];

  const sections = await readJson(path.join(dir, 'sections-index.json'));
  const desktop = await readJson(path.join(dir, 'interactions-desktop.json'));
  const mobile = await readJson(path.join(dir, 'interactions-mobile.json'));
  const manifest = await readJson(path.join(dir, 'asset-manifest.json'));
  const meta = await readJson(path.join(dir, 'page-metadata.json'));
  const inspo = await readJson(path.join(dir, 'inspo-index.json'));
  const typography = await readJson(path.join(dir, 'typography.json'));
  const computedVars = await readJson(path.join(dir, 'css-variables-computed.json'));
  const motion = await readJson(path.join(dir, 'motion.json'));
  const motionCode = await readJson(path.join(dir, 'motion-code.json'));
  const shaders = await readJson(path.join(dir, 'shaders', 'shaders-index.json'));

  if (!sections) issues.push('Missing sections-index.json');
  if (!desktop) issues.push('Missing interactions-desktop.json');
  if (!mobile) warnings.push('Missing interactions-mobile.json — mobile behavior will be guesswork');
  if (!manifest) issues.push('Missing asset-manifest.json');
  if (!inspo) warnings.push('Missing inspo-index.json — agents will guess and may ask for DevTools CSS pastes');
  if (!typography) warnings.push('Missing typography.json — type scale will be guesswork');
  if (!computedVars) warnings.push('Missing css-variables-computed.json — Webflow/CSS-module tokens will not be resolved');
  if (motion && !(motion.libraries || []).length) {
    warnings.push('motion.json detected no animation/3D libraries — confirm the page is static or re-extract');
  }

  const empty = (sections ?? []).filter((s) => s.hydrated === false);
  if (empty.length) {
    issues.push(`${empty.length} unhydrated section(s): ${empty.map((s) => s.sectionType || s.file).join(', ')}`);
  }

  const assetErrors = (manifest ?? []).filter((a) => a.error);
  if (assetErrors.length) {
    warnings.push(`${assetErrors.length} asset download error(s) in asset-manifest.json`);
  }

  const jsSavedAsImages = (manifest ?? []).filter((a) => a.localPath?.endsWith('.js'));
  if (jsSavedAsImages.length) {
    warnings.push(`${jsSavedAsImages.length} file(s) saved under assets/ with .js extension — verify content-type sniffing`);
  }

  if (desktop && desktop.rawMutationCount === 0) {
    warnings.push('Desktop interaction sweep recorded 0 mutations — page may be static or sweep was blocked');
  }

  if (mobile && mobile.rawMutationCount === 0) {
    warnings.push('Mobile interaction sweep recorded 0 mutations');
  }

  const okAssets = (manifest ?? []).filter((a) => a.localPath && !a.error);
  const threeDAssets = okAssets.filter((a) => a.localPath.startsWith('assets/3d/')).length;
  const lottieAssets = okAssets.filter((a) => a.localPath.startsWith('assets/lottie/')).length;

  return {
    dir,
    url: meta?.url ?? path.basename(dir),
    issues,
    warnings,
    stats: {
      sections: sections?.length ?? 0,
      hydrated: sections?.filter((s) => s.hydrated).length ?? 0,
      assets: okAssets.length,
      threeDAssets,
      lottieAssets,
      shaders: (shaders?.shaderCount ?? 0) + (motionCode?.inlineShaderCount ?? 0),
      bundledSnippets: motionCode?.snippetCount ?? 0,
      desktopMutations: desktop?.rawMutationCount ?? 0,
      mobileMutations: mobile?.rawMutationCount ?? 0,
      typeStyles: typography?.scale?.length ?? 0,
      motionLibs: motion?.libraries?.length ?? 0,
    },
  };
}

async function listPageDirs(root) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const dirs = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const full = path.join(root, e.name);
    try {
      await fs.access(path.join(full, 'sections-index.json'));
      dirs.push(full);
    } catch {
      /* not a page extract */
    }
  }
  return dirs;
}

const target = path.resolve(targetArg);
let dirs = [target];

if (checkAll) {
  dirs = await listPageDirs(target);
}

let exitCode = 0;

for (const dir of dirs) {
  const result = await validateDir(dir);
  console.log(`\n=== ${result.url} ===`);
  console.log(`  sections: ${result.stats.hydrated}/${result.stats.sections} hydrated`);
  console.log(`  assets: ${result.stats.assets} (3D: ${result.stats.threeDAssets}, Lottie: ${result.stats.lottieAssets})`);
  console.log(`  motion & 3D: ${result.stats.motionLibs} lib(s), ${result.stats.bundledSnippets} bundled snippet(s), ${result.stats.shaders} shader(s)`);
  console.log(`  mutations: desktop ${result.stats.desktopMutations}, mobile ${result.stats.mobileMutations}`);

  for (const issue of result.issues) {
    console.log(`  ✗ ${issue}`);
    exitCode = 1;
  }
  for (const warning of result.warnings) {
    console.log(`  ⚠ ${warning}`);
  }
  if (!result.issues.length && !result.warnings.length) {
    console.log('  ✓ looks good');
  }
}

process.exit(exitCode);
