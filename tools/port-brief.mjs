#!/usr/bin/env node
/**
 * Write PORT-BRIEF.md from a finished scrape: the rules a port is built from.
 *
 *   node port-brief.mjs <pageDir> [--motion <motionDir>] [--ref <refDir>] [--out PORT-BRIEF.md]
 *
 * Reads only files the extract already saved; never fetches.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../lib/viewports.mjs';

const require = createRequire(import.meta.url);

/**
 * Parse @keyframes blocks accurately using PostCSS (with balanced-brace fallback
 * if postcss is not installed in the current environment).
 */
export function parseKeyframesFromCss(css) {
  const keyframes = new Map();
  if (!css) return keyframes;

  try {
    const postcss = require('postcss');
    const root = postcss.parse(css);
    root.walkAtRules(/^(?:-webkit-)?keyframes$/i, (at) => {
      const name = at.params.trim();
      const props = new Set();
      at.walkDecls((d) => props.add(d.prop));
      if (name) keyframes.set(name, [...props]);
    });
    return keyframes;
  } catch {
    // Balanced-brace fallback so multi-stop keyframes (0% {} 50% {} 100% {}) never truncate
    const re = /@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{/g;
    let m;
    while ((m = re.exec(css))) {
      const name = m[1];
      let depth = 1;
      let i = m.index + m[0].length;
      const start = i;
      while (i < css.length && depth > 0) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}') depth--;
        i++;
      }
      const body = css.slice(start, Math.max(start, i - 1));
      const props = [...new Set([...body.matchAll(/([a-z-]+)\s*:/g)].map((x) => x[1]))];
      keyframes.set(name, props);
      re.lastIndex = i;
    }
    return keyframes;
  }
}


/**
 * Detect CSS interpolation hazards where unitless `0` is used inside
 * `mask-size`, `-webkit-mask-size`, or `clip-path` keyframes/declarations
 * (which causes browsers to snap instead of smoothly interpolating to px/%/vw).
 */
export function detectCssInterpolationHazards(css) {
  const warnings = [];
  if (!css) return warnings;

  const checkBlock = (contextName, body) => {
    const maskMatches = [...body.matchAll(/(?:-webkit-)?mask-size\s*:\s*([^;}{]+)/gi)];
    const hasUnitlessZeroMask = maskMatches.some((m) => /(?:^|\s)0(?:\s|$|,)/.test(m[1].trim()));
    const hasUnitMask = maskMatches.some((m) => /\d(?:px|%|vw|vh|rem|em)(?![a-z%])/i.test(m[1]));
    if (hasUnitlessZeroMask && (hasUnitMask || contextName.startsWith('@keyframes'))) {
      warnings.push({
        context: contextName,
        property: 'mask-size',
        reason: 'Unitless `0` in mask-size breaks smooth CSS interpolation — replace with explicit matching units (e.g. `0px 0px`).',
      });
    }

    const clipMatches = [...body.matchAll(/(?:-webkit-)?clip-path\s*:\s*([^;}{]+)/gi)];
    const hasUnitlessZeroClip = clipMatches.some((m) =>
      /(?:circle|ellipse|inset)\((?:[^)]*[,\s])?0(?:[,\s)]|$)/i.test(m[1])
    );
    const hasUnitClip = clipMatches.some((m) => /\d(?:px|%|vw|vh|rem|em)(?![a-z%])/i.test(m[1]));
    if (hasUnitlessZeroClip && hasUnitClip) {
      warnings.push({
        context: contextName,
        property: 'clip-path',
        reason: 'Unitless `0` mixed with unit values in clip-path can snap instead of interpolating — use explicit units (e.g. `0px` or `0%`).',
      });
    }
  };

  const re = /@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{/gi;
  let m;
  while ((m = re.exec(css))) {
    const name = m[1];
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
    checkBlock(`@keyframes ${name}`, css.slice(start, Math.max(start, i - 1)));
    re.lastIndex = i;
  }

  return warnings;
}

export function formatMotionLibs(libraries = []) {
  return (libraries || [])
    .map((l) => {
      if (typeof l === 'string') return l;
      const name = l?.lib || l?.name || 'unknown';
      const extra = [l?.version && l.version !== 'unknown' ? l.version : null, l?.source === 'bundle' ? 'bundled' : null]
        .filter(Boolean)
        .join(', ');
      return extra ? `${name} (${extra})` : name;
    })
    .filter(Boolean);
}

export function buildPortBrief({ pageDir, motionDir, refDir, out }) {
  const J = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const T = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  const count = (arr) => { const m = new Map(); for (const x of arr) m.set(x, (m.get(x) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };

  const meta = J(path.join(pageDir, 'page-metadata.json'), {});
  const typo = J(path.join(pageDir, 'typography.json'), { scale: [] });
  const palette = J(path.join(pageDir, 'palette.json'), { colors: [] });
  const vars = J(path.join(pageDir, 'css-variables-computed.json'), {});
  const assets = J(path.join(pageDir, 'asset-manifest.json'), []);
  const motionJson = J(path.join(pageDir, 'motion.json'), {});
  const motionCode = J(path.join(pageDir, 'motion-code.json'), null);
  const shaderIdx = J(path.join(pageDir, 'shaders', 'shaders-index.json'), null);
  const stackingMap = J(path.join(pageDir, 'stacking-map.json'), null);
  const fontsManifest = J(path.join(pageDir, 'fonts-manifest.json'), []);
  const motionIdx = J(path.join(motionDir, 'motion-index.json'));
  const refCss = fs.existsSync(path.join(refDir, 'css'))
    ? fs.readdirSync(path.join(refDir, 'css')).filter((f) => f.endsWith('.css')).map((f) => T(path.join(refDir, 'css', f))).join('\n')
    : '';
  const css = T(path.join(pageDir, 'styles.css')) + '\n' + refCss;
  const usable = T(path.join(refDir, 'usable.md'));
  const verdict = (/Verdict:\s*\**\s*([^\n*]+)/.exec(usable) || [])[1];

  // Fonts: families + weights in use, @font-face sources.
  const famWeights = new Map();
  for (const s of typo.scale || []) {
    const f = s.fontFamily.split(',')[0].replace(/["']/g, '').trim();
    if (!famWeights.has(f)) famWeights.set(f, new Map());
    famWeights.get(f).set(s.fontWeight, (famWeights.get(f).get(s.fontWeight) || 0) + s.count);
  }
  const faces = new Map();
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const b = m[1];
    const fam = (/font-family:\s*["']?([^;"']+)/.exec(b) || [])[1]?.trim();
    if (!fam) continue;
    const w = (/font-weight:\s*([^;]+)/.exec(b) || [])[1]?.trim() || '';
    const st = (/font-style:\s*([^;]+)/.exec(b) || [])[1]?.trim() || '';
    const src = (/url\(["']?([^"')]+)/.exec(b) || [])[1] || '';
    if (!faces.has(fam)) faces.set(fam, { weights: new Set(), styles: new Set(), srcs: new Set() });
    const e = faces.get(fam);
    if (w) e.weights.add(w);
    if (st) e.styles.add(st);
    if (src) e.srcs.add(src.split('/').slice(0, -1).join('/') + '/' || src);
  }
  const fontVars = Object.entries(vars).filter(([k, v]) => /font|sans|serif|mono|display/i.test(k) && !/size|weight/i.test(k) && /[a-z]/i.test(v));
  const fontFiles = assets.filter((a) => /\/fonts\//.test(a.localPath) || /\.(woff2?|ttf|otf)(\?|$)/i.test(a.resolvedUrl || ''));

  // Spacing: padding/margin/gap px values from section measurements.
  const space = [];
  const sectionsDir = path.join(pageDir, 'sections');
  for (const f of fs.existsSync(sectionsDir) ? fs.readdirSync(sectionsDir).filter((x) => x.endsWith('.styles.json')) : []) {
    for (const n of J(path.join(sectionsDir, f), { nodes: [] }).nodes || []) {
      for (const k of ['padding', 'margin', 'gap']) {
        for (const v of String(n.styles?.[k] || '').split(/\s+/)) {
          const px = parseFloat(v);
          if (v.endsWith('px') && px > 0) space.push(Math.round(px));
        }
      }
    }
  }
  const spaceVars = Object.entries(vars).filter(([k]) => /space|gap|edge|gutter|pad|margin|radius|size|unit|max|width/i.test(k) && !/font/i.test(k));

  // Breakpoints.
  const media = count([...css.matchAll(/@media\s*([^{]+)\{/g)].map((m) => m[1].trim().replace(/\s+/g, ' ').replace(/\s*:\s*/g, ': ').replace(/\)\s*and\s*\(/g, ') and (')));
  const widths = [...new Set(media.flatMap(([q]) => [...q.matchAll(/(min|max)-width:\s*([\d.]+)(px|em|rem)/g)].map((m) => `${m[2]}${m[3]}`)))]
    .sort((a, b) => parseFloat(a) - parseFloat(b));

  // Motion inventory (accurate multi-stop @keyframes via PostCSS / balanced brace parser).
  const keyframes = parseKeyframesFromCss(css);
  const inv = [];
  for (const v of motionIdx?.viewports || []) {
    for (const a of v.inventory || []) {
      if (!a.durationMs || a.durationMs === 'auto') continue;
      inv.push({ ...a, vp: v.viewport });
    }
  }
  const invMerged = new Map();
  for (const a of inv) {
    const k = [a.segment, a.target + a.pseudo, a.name, a.durationMs, a.delayMs, a.easing].join('|');
    const e = invMerged.get(k) || { ...a, vps: new Set() };
    e.vps.add(a.vp);
    invMerged.set(k, e);
  }

  // Assets that belong to the source.
  const kind = (a) => {
    const p = a.localPath || '';
    if (!p || /\/fonts\//.test(p)) return null;
    if (/\/3d\//.test(p) || /\.(glb|gltf|bin|splinecode|hdr|exr|ktx2|dds|basis|drc|obj|fbx|usdz)/i.test(p)) return '3D models / HDRIs / textures';
    if (/\/shaders\//.test(p) || /\.(glsl|vert|frag|wgsl)/i.test(p)) return 'Shader files (reference technique only)';
    if (/\/lottie\//.test(p) || /\.lottie(\.json)?$/i.test(p)) return 'Lottie animations';
    if (/\/rive\//.test(p) || /\.riv$/i.test(p)) return 'Rive / animation files';
    if (/\/audio\//.test(p) || /\.(mp3|ogg|wav|m4a)/i.test(p)) return 'Audio / sound effects';
    if (/logo|wordmark|brand/i.test(p + (a.resolvedUrl || ''))) return 'Logos / brand marks';
    if (/\/icons\//.test(p)) return 'Icons / favicons';
    if (/\/video\//.test(p) || /\.(mp4|webm|mov)/i.test(p)) return 'Video';
    if (/\/images\//.test(p) || /\.(png|jpe?g|webp|avif|gif|svg)/i.test(p)) return 'Images / artwork';
    return 'Other';
  };
  const groups = new Map();
  for (const a of assets) {
    const k = kind(a);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a);
  }
  const canvasShots = fs.existsSync(path.join(pageDir, 'screenshots/canvas'))
    ? fs.readdirSync(path.join(pageDir, 'screenshots/canvas')).length
    : 0;

  const md = [];
  md.push(`# PORT BRIEF`, '', `Source: ${meta.url || '?'} · extracted ${meta.extractedAt || '?'}${verdict ? ` · structure verdict: **${verdict.trim()}**` : ''}`, '');
  md.push('## Rules', '',
    '- **Rebuild freely:** layout, grid, spacing, type scale, interaction ideas, shader techniques, and animations (timing, easing, choreography). Match them from the measurements, `motion-code.md`, and motion captures below.',
    '- **OFF-LIMITS to reuse:** every source asset listed under *Source assets* (images, artwork, photos, 3D models, HDRIs, video, audio, logos, icons, Rive/Lottie files, and copy). Use the client\'s own artwork, models, photos, logo, and words.',
    '- **Fonts:** use the same families only from their official source (Google Fonts, Fontsource, or a licence the client owns). Never hotlink or copy the source\'s font files.',
    `- Build from this brief, review \`${path.relative(path.dirname(out), motionDir)}/motion-index.md\` frames and \`motion-code.md\`, then run \`compare.mjs\` before showing anyone.`, '');

  md.push('## Fonts', '', '| Family | Weights in use (×count) | @font-face weights / styles | Served from (source) |', '|---|---|---|---|');
  const fams = new Set([...famWeights.keys(), ...faces.keys()]);
  for (const f of fams) {
    const w = famWeights.get(f);
    const fc = faces.get(f);
    md.push(`| ${f} | ${w ? [...w].map(([k, c]) => `${k}×${c}`).join(', ') : '—'} | ${fc ? [...fc.weights].join(', ') + (fc.styles.size ? ` · ${[...fc.styles].join('/')}` : '') : '—'} | ${fc ? [...fc.srcs].slice(0, 2).map((s) => `\`${s}\``).join(' ') : 'system / not self-hosted'} |`);
  }
  if (fontVars.length) md.push('', 'Font tokens: ' + fontVars.map(([k, v]) => `\`${k}: ${v}\``).join(' · '));
  const downloadedFonts = (fontsManifest || []).filter((f) => f.localPath);
  md.push('', `${fontFiles.length} font file(s) in the extract (${downloadedFonts.length} mapped in \`fonts-manifest.json\` under \`assets/fonts/\`), for reference / offline preview parity.`, '');

  md.push('## Colour palette', '', '| Colour | Uses | Roles |', '|---|---|---|');
  for (const c of (palette.colors || []).slice(0, 16)) md.push(`| \`${c.value}\` | ${c.count} | ${Object.entries(c.roles || {}).map(([k, v]) => `${k} ${v}`).join(', ')} |`);
  const colourVars = Object.entries(vars).filter(([, v]) => /^(#|rgb|hsl|oklch|color\()/i.test(String(v).trim()));
  if (colourVars.length) md.push('', 'Colour tokens: ' + colourVars.map(([k, v]) => `\`${k}: ${v}\``).join(' · '));
  md.push('');

  md.push('## Type scale', '', '| Size | Weight | Line height | Letter spacing | Family | Uses | Sample |', '|---|---|---|---|---|---|---|');
  for (const s of (typo.scale || []).slice(0, 14)) md.push(`| ${s.fontSize} | ${s.fontWeight} | ${s.lineHeight} | ${s.letterSpacing} | ${s.fontFamily.split(',')[0]} | ${s.count} | ${String(s.sample || '').slice(0, 28).replace(/\|/g, '/')} |`);
  md.push('', `Full scale: \`typography.json\`. Per-element measurements: \`sections/*.styles.json\`.`, '');

  md.push('## Spacing', '', 'Most-used px values (padding / margin / gap, desktop extract): ' + (count(space).slice(0, 14).map(([v, c]) => `${v}px×${c}`).join(', ') || 'none measured'), '');
  if (spaceVars.length) md.push('Layout tokens: ' + spaceVars.slice(0, 20).map(([k, v]) => `\`${k}: ${v}\``).join(' · '), '');

  md.push('## Breakpoints', '', widths.length ? `Widths: ${widths.join(', ')}` : 'No width media queries found.', '');
  for (const [q, c] of media.slice(0, 14)) md.push(`- \`@media ${q}\` ×${c}`);
  md.push('', 'Test at every width above ±1px as well as the phone sizes 360x640, 384x824, 390x844.', '');

  md.push('## Motion & 3D inventory', '');
  const formattedLibs = formatMotionLibs(motionJson.libraries);
  if (formattedLibs.length || motionJson.scrollTriggers?.length) {
    md.push(`Libraries: ${formattedLibs.join(', ') || 'none'} · ScrollTriggers: ${(motionJson.scrollTriggers || []).length}`, '');
  }
  if (motionCode?.snippetCount) {
    md.push(`Bundled motion/3D code: **${motionCode.snippetCount}** snippet(s) extracted across ${motionCode.bundlesScanned} JS bundle(s) — read \`motion-code.md\` for exact GSAP/Lenis/Three/Spline parameters.`, '');
  }
  if (shaderIdx?.shaderCount) {
    md.push(`WebGL/WebGPU shaders: **${shaderIdx.shaderCount}** captured (${shaderIdx.customShaderCount} custom) across ${shaderIdx.contexts?.length ?? 0} context(s) — see \`shaders/shaders-index.json\`.`, '');
    if (shaderIdx.runtimeUniforms?.length) {
      md.push(`Active shader uniforms: ${shaderIdx.runtimeUniforms.slice(0, 24).map((u) => `\`${u}\``).join(', ')}`, '');
    }
  }
  if (invMerged.size) {
    md.push('Observed while capturing (trigger = capture segment; "load" = intro).', '', '| Trigger | Element | Type | Name / property | Duration | Delay | Easing | What moves | Viewports |', '|---|---|---|---|---|---|---|---|---|');
    for (const a of [...invMerged.values()].slice(0, 70)) {
      md.push(`| ${a.segment} | \`${a.target}${a.pseudo}\` | ${a.kind.replace('CSS', 'css-').toLowerCase()} | ${a.name} | ${a.durationMs}ms | ${a.delayMs}ms | \`${a.easing}\` | ${(a.props?.length ? a.props : keyframes.get(a.name) || []).join(', ')} | ${[...a.vps].join(', ')} |`);
    }
    md.push('', 'Motion driven by JS/rAF (GSAP, canvas, scroll handlers) is in `motion-code.md` and the frame contact sheets in the motion index.');
  } else {
    md.push(`No motion capture found at \`${motionDir}\`. Run \`capture-motion.mjs\` and re-run this script.`);
  }
  if (keyframes.size) {
    md.push('', 'CSS @keyframes in the source:');
    for (const [k, p] of keyframes) md.push(`- \`${k}\`: ${p.join(', ')}`);
  }
  const cssHazards = detectCssInterpolationHazards(css);
  if (cssHazards.length) {
    md.push('', '### CSS Unit-Interpolation Warnings', '');
    for (const h of cssHazards) {
      md.push(`- **${h.context}** (\`${h.property}\`): ${h.reason}`);
    }
  }
  if (stackingMap?.layers?.length) {
    md.push('', '## Stacking & Z-Index Map', '', '| Selector | Position | z-index | Parent Stacking Context |', '|---|---|---|---|');
    for (const l of stackingMap.layers.slice(0, 20)) {
      md.push(`| \`${l.selector}\` | ${l.position} | ${l.zIndex} | \`${l.parentStackingContext?.selector || 'html'}\` (z: ${l.parentStackingContext?.zIndex ?? 'auto'}) |`);
    }
    md.push('', 'Full list: `stacking-map.json`.');
  }
  md.push('');

  md.push('## Source assets: OFF-LIMITS', '', 'These belong to the source site. Do not copy, hotlink, trace or re-crop them into the port. Their sizes and placement can guide the layout only.', '');
  for (const [k, list] of groups) {
    md.push(`### ${k} (${list.length})`, '');
    for (const a of list.slice(0, 25)) md.push(`- OFF-LIMITS \`${a.localPath}\` ← ${a.resolvedUrl || ''}`);
    if (list.length > 25) md.push(`- …${list.length - 25} more in \`asset-manifest.json\``);
    md.push('');
  }
  if (canvasShots) md.push(`Canvas / WebGL renders: ${canvasShots} screenshot(s) in \`screenshots/canvas/\`. Their imagery is OFF-LIMITS too; the technique may be rebuilt.`, '');
  md.push('Copy text (headings, bios, captions) is also the source\'s own. Use the client\'s words.', '');

  const content = md.join('\n');
  fs.writeFileSync(out, content);
  return content;
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  const pageDir = pos[0] && path.resolve(pos[0]);
  if (!pageDir || !fs.existsSync(pageDir)) {
    console.error('Usage: node port-brief.mjs <extracted/pages/page> [--motion dir] [--ref dir] [--out file]');
    process.exit(1);
  }
  const motionDir = path.resolve(opt.motion || path.join(pageDir, 'motion'));
  const refDir = path.resolve(opt.ref || 'ref');
  const out = path.resolve(opt.out || 'PORT-BRIEF.md');
  buildPortBrief({ pageDir, motionDir, refDir, out });
  console.log(`[port-brief] wrote ${out}`);
}
