/**
 * Generate draft spec files from extracted page data.
 * Speeds up Phase 3 by pre-filling colors, typography, spacing, assets, and interactions.
 *
 * Usage (from project root):
 *   node scraper/tools/generate-spec-draft.mjs extracted/pages/home
 *   node scraper/tools/generate-spec-draft.mjs extracted/pages/home --out specs
 */
import fs from 'fs/promises';
import path from 'path';

const [, , extractDirArg, ...rest] = process.argv;
const outFlag = rest.indexOf('--out');
const outRoot = outFlag >= 0 ? rest[outFlag + 1] : 'specs';

if (!extractDirArg) {
  console.error('Usage: node scraper/tools/generate-spec-draft.mjs <extract-dir> [--out specs]');
  process.exit(1);
}

const extractDir = path.resolve(extractDirArg);

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(path.join(extractDir, file), 'utf8'));
  } catch {
    return null;
  }
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function sectionTokens(tokens, sectionType) {
  return (tokens ?? []).filter((t) => t.sectionType === sectionType);
}

function formatInteractions(interactions, sectionType) {
  if (!interactions?.summarizedMutations?.length) {
    return '> <!-- CHECK: no interaction data — re-run extract-page.mjs or inspect theme JS -->\n';
  }

  const hits = interactions.summarizedMutations.filter((m) =>
    sectionType ? m.selector?.includes(sectionType) : true
  );

  if (!hits.length) {
    return '> Desktop/mobile sweeps captured globally; filter mutations manually for this section.\n';
  }

  return hits.slice(0, 12).map((m) =>
    `- \`${m.selector}\` ${m.attr}: \`${m.from}\` → \`${m.to}\` (${m.durationMs}ms${m.likelyJsTween ? ', likely JS tween' : ''})`
  ).join('\n') + '\n';
}

function assetsForSection(manifest, sectionFile) {
  if (!manifest?.length || !sectionFile) return [];
  const base = path.basename(sectionFile, '.html');
  return manifest
    .filter((a) => a.localPath && !a.error)
    .filter((a) => a.usedIn?.some((u) => u.includes(base)) || a.sources?.some((s) => s.includes(base)))
    .map((a) => `- \`${a.localPath}\` (${a.bytes ?? '?'} bytes)`);
}

async function buildSectionSpec(section, tokens, manifest, desktopIx, mobileIx) {
  const type = section.sectionType || path.basename(section.file, '.html');
  const title = type;
  const sectionTokensList = sectionTokens(tokens, section.sectionType);

  const colors = unique(sectionTokensList.flatMap((t) => [t.color, t.background].filter((c) => c && c !== 'rgba(0, 0, 0, 0)')));
  const typography = unique(sectionTokensList.map((t) => t.font).filter(Boolean));
  const spacing = sectionTokensList.slice(0, 8).map((t) =>
    `- \`${t.class || t.tag}\`: padding \`${t.padding}\`, margin \`${t.margin}\`, gap \`${t.gap}\``
  );

  const assets = assetsForSection(manifest, section.file);
  const hydrationNote = section.hydrated
    ? ''
    : '\n> **WARNING:** Section shell was empty after hydration wait. Re-extract or inspect theme JS before building.\n';

  const shot = section.screenshotDesktop ? `\n- Desktop screenshot: \`${section.screenshotDesktop}\`` : '';
  const styles = section.stylesFile || (section.file ? section.file.replace(/\.html$/i, '.styles.json') : null);
  const stylesLine = styles ? `\n- Computed styles: \`${styles}\`` : '';

  return `# ${title}

## DOM anchor
- Section ID: \`${section.id ?? 'unknown'}\`
- data-section-type: \`${section.sectionType ?? 'unknown'}\`
- Source file: \`${section.file}\`${shot}${stylesLine}${hydrationNote}

## Colors
### Text / foreground (computed)
${colors.length ? colors.map((c) => `- \`${c}\``).join('\n') : '- <!-- CHECK: no computed colors captured -->'}

## Typography (computed)
${typography.length ? typography.map((f) => `- \`${f}\``).join('\n') : '- <!-- CHECK: no typography tokens captured -->'}

## Spacing
### Computed (from computed-tokens.json)
${spacing.length ? spacing.join('\n') : '- <!-- CHECK: no spacing tokens captured -->'}

## Assets
${assets.length ? assets.join('\n') : '- <!-- CHECK: map assets from asset-manifest.json manually -->'}

## Interactions
### Desktop (from interactions-desktop.json)
${formatInteractions(desktopIx, section.sectionType)}

### Mobile (from interactions-mobile.json)
${formatInteractions(mobileIx, section.sectionType)}

## Build notes
- Replace hashed/Tailwind class names with semantic BEM classes in /clone/.
- Copy only assets listed above into /clone/assets/ — do not copy all of /extracted/assets/.
- Compare desktop vs mobile interactions; gate hover-only behavior with \`matchMedia('(hover: hover)')\`.
`;
}

const sectionsIndex = await readJson('sections-index.json');
const tokens = await readJson('computed-tokens.json');
const manifest = await readJson('asset-manifest.json');
const desktopIx = await readJson('interactions-desktop.json');
const mobileIx = await readJson('interactions-mobile.json');
const cssVars = await readJson('css-variables.json');

if (!sectionsIndex?.length) {
  console.error(`No sections-index.json in ${extractDir}`);
  process.exit(1);
}

await fs.mkdir(outRoot, { recursive: true });

for (const section of sectionsIndex) {
  const name = (section.sectionType || path.basename(section.file, '.html')).replace(/[^a-z0-9-]+/gi, '-');
  const outFile = path.join(outRoot, `${name}.spec.md`);
  const body = await buildSectionSpec(section, tokens, manifest, desktopIx, mobileIx);
  await fs.writeFile(outFile, body, 'utf8');
  console.log(`Wrote ${outFile}`);
}

// Page-level index spec
const meta = await readJson('page-metadata.json');
const pageSpec = `# ${meta?.title ?? 'page'} — overview

## Source
- URL: \`${meta?.url ?? 'unknown'}\`
- Extracted: \`${meta?.extractedAt ?? 'unknown'}\`
- Sections: ${meta?.hydratedSectionCount ?? '?'}/${meta?.sectionCount ?? '?'} hydrated

## CSS variables (:root)
Prefer \`css-variables-computed.json\` (resolved) over raw stylesheet names — Webflow DevTools copies include deleted UUID suffixes that are not usable.
${cssVars ? Object.entries(cssVars).slice(0, 40).map(([k, v]) => `- \`${k}\`: ${v}`).join('\n') : '- <!-- CHECK: css-variables.json missing -->'}

## Inspiration index
- Read \`inspo-index.md\` before asking the operator to paste CSS.
- Type scale: \`typography.json\`
- Nav hide-on-scroll: \`chrome-behavior-desktop.json\` / \`chrome-behavior-mobile.json\`
- Rive / GSAP / canvas: \`motion.json\`

## Section specs generated
${sectionsIndex.map((s) => `- [${s.sectionType ?? s.file}](./${(s.sectionType || path.basename(s.file, '.html')).replace(/[^a-z0-9-]+/gi, '-')}.spec.md)`).join('\n')}

## Fidelity checklist
- [ ] All sections hydrated (no empty shells)
- [ ] Desktop + mobile interactions captured
- [ ] Assets copied selectively into /clone/assets/
- [ ] Hover vs tap behaviors documented per section
- [ ] Visual verify baselines captured at 390 / 768 / 1440 widths
`;

await fs.writeFile(path.join(outRoot, '_page-overview.spec.md'), pageSpec, 'utf8');
console.log(`Wrote ${path.join(outRoot, '_page-overview.spec.md')}`);
