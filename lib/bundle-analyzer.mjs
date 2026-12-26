/**
 * Static JS bundle & unpacked-source analyzer for Awwwards / Next.js / Nuxt / Vite / Framer sites.
 *
 * Extracts what runtime `window.*` checks miss when code is bundled:
 *   1. Bundled motion & 3D library fingerprints (GSAP, Lenis, Three.js, R3F, OGL,
 *      Spline, Pixi, Curtains, Anime.js, Framer Motion, Barba, Swup, Lottie, Rive, etc.)
 *   2. Formatted motion & 3D code snippets + structured timing/easing/scrollTrigger params
 *   3. Inline GLSL / WGSL shader string literals embedded inside JS bundles
 *   4. Lazy 3D / Lottie / Rive / media asset URLs referenced in JS strings
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { SKIP_ASSET_HOST_RE } from './asset-utils.mjs';

export const MOTION_AND_3D_CDN_RE =
  /gsap|scrolltrigger|splittext|drawsvg|morphsvg|lenis|locomotive|rive|lottie|bodymovin|swiper|embla|framer-motion|motion\.dev|three(?:\.min|\.module)?\.js|@react-three|spline|ogl|pixi|curtains|anime(?:\.min)?\.js|barba|swup|theatre|draco|basis|ktx2/i;

const APP_BUNDLE_PATH_RE =
  /\/_next\/static\/chunks\/|\/_nuxt\/|\/assets\/|\/t\/\d+\/assets\/|\/static\/js\/|\/build\/|\/dist\/|\.chunk\.js|\/sites\/|framerusercontent\.com|website-files\.com/i;

export function shouldDownloadBundle(url, pageOrigin) {
  try {
    const u = new URL(url);
    if (SKIP_ASSET_HOST_RE.test(u.hostname)) return false;
    if (!/\.(?:m?js|cjs)(\?|$)/i.test(u.pathname) && !MOTION_AND_3D_CDN_RE.test(u.href)) {
      return false;
    }
    if (MOTION_AND_3D_CDN_RE.test(u.href)) return true;
    if (u.origin === pageOrigin) return true;
    if (APP_BUNDLE_PATH_RE.test(u.href)) return true;
    return false;
  } catch {
    return false;
  }
}

const LIBRARY_FINGERPRINTS = [
  { lib: 'GSAP', re: /\b(?:gsap\.(?:to|from|fromTo|timeline|registerPlugin|matchMedia|set)|GreenSockGlobals|GSAP\s+\d)\b/ },
  { lib: 'GSAP ScrollTrigger', re: /\bScrollTrigger(?:\.create|\.register|\.refresh|\.getAll)?\b|scrollTrigger\s*:/ },
  { lib: 'GSAP SplitText', re: /\bSplitText\b/ },
  { lib: 'GSAP DrawSVG', re: /\bDrawSVGPlugin\b|drawSVG\s*:/ },
  { lib: 'GSAP MorphSVG', re: /\bMorphSVGPlugin\b|morphSVG\s*:/ },
  { lib: 'GSAP Flip', re: /\bFlip\.(?:getState|from|to|fit)\b/ },
  { lib: 'GSAP Observer', re: /\bObserver\.create\b/ },
  { lib: 'Lenis', re: /\bnew\s+\w*Lenis\b|data-lenis-prevent|lenis-smooth|smoothWheel\s*:/ },
  { lib: 'Locomotive Scroll', re: /\bLocomotiveScroll\b|data-scroll-container/ },
  { lib: 'Three.js', re: /\b(?:WebGLRenderer|ShaderMaterial|RawShaderMaterial|PerspectiveCamera|BufferGeometry|THREE\.REVISION)\b/ },
  { lib: 'React Three Fiber', re: /@react-three\/fiber|\buseFrame\b|\buseThree\b/ },
  { lib: 'Three Drei', re: /@react-three\/drei|\buseGLTF\b|\bMeshTransmissionMaterial\b/ },
  { lib: 'OGL', re: /\bnew\s+Renderer\b[\s\S]{0,120}\bnew\s+Program\b|ogl\/src/ },
  { lib: 'Spline', re: /@splinetool\/runtime|spline-viewer|\.splinecode/i },
  { lib: 'PixiJS', re: /\bPIXI\b|pixi\.js|\bApplication\b[\s\S]{0,80}\bSprite\b/ },
  { lib: 'Curtains.js', re: /\bnew\s+Curtains\b|curtainsjs/i },
  { lib: 'Theatre.js', re: /@theatre\/core|theatre\.js/i },
  { lib: 'Anime.js', re: /\banime\.(?:timeline|stagger|set)\b|animejs/i },
  { lib: 'Framer Motion / Motion', re: /\b(?:useScroll|useTransform|useSpring|AnimatePresence|whileInView|motion\.div)\b/ },
  { lib: 'Lottie', re: /\blottie(?:\.loadAnimation)?\b|bodymovin|dotlottie/i },
  { lib: 'Rive', re: /@rive-app|\bnew\s+\w*Rive\b|\.riv\b/ },
  { lib: 'Swiper', re: /\bnew\s+\w*Swiper\b|swiper-initialized/ },
  { lib: 'Embla Carousel', re: /embla-carousel|useEmblaCarousel/i },
  { lib: 'Barba.js', re: /\bbarba\.init\b|data-barba/ },
  { lib: 'Swup', re: /\bnew\s+\w*Swup\b|is-animating/ },
  { lib: 'Taxi.js', re: /@unseenco\/taxi|data-taxi/ },
  { lib: 'View Transitions API', re: /\bstartViewTransition\b/ },
  { lib: 'Matter.js', re: /\bMatter\.Engine\b/ },
  { lib: 'Rapier / Cannon Physics', re: /@dimforge\/rapier|cannon-es/i },
  { lib: 'WebGPU', re: /\brequestAdapter\b[\s\S]{0,120}\bcreateShaderModule\b/ },
];

const SNIPPET_PATTERNS = [
  { category: 'gsap', label: 'GSAP tween/timeline', re: /\b(?:gsap|[a-zA-Z_$][\w$]{0,3})\.(?:to|from|fromTo|timeline|set|matchMedia)\s*\(/g },
  { category: 'scrolltrigger', label: 'ScrollTrigger config', re: /(?:ScrollTrigger\.create\s*\(|scrollTrigger\s*:\s*\{)/g },
  { category: 'lenis', label: 'Lenis smooth scroll', re: /new\s+\w*Lenis\s*\(\s*\{/g },
  { category: 'framer-motion', label: 'Framer Motion / Motion hook', re: /\b(?:useScroll|useTransform|useSpring|whileInView)\s*[:(]/g },
  { category: 'anime', label: 'Anime.js timeline/call', re: /\banime(?:\.timeline)?\s*\(\s*\{/g },
  { category: 'transitions', label: 'Page transition', re: /\b(?:barba\.init|new\s+\w*Swup|startViewTransition)\s*\(/g },
  { category: 'three-shader', label: 'Three.js / OGL shader', re: /\bnew\s+(?:[\w$]+\.)?(?:Raw)?ShaderMaterial\s*\(|\bonBeforeCompile\s*[:=]/g },
  { category: 'three-loader', label: '3D asset loader', re: /\b(?:GLTFLoader|DRACOLoader|RGBELoader|KTX2Loader|useGLTF|loadSpline|\.load\s*\([^)]*\.(?:glb|gltf|hdr|exr|ktx2|splinecode))/gi },
  { category: 'easing', label: 'Custom easing / spring', re: /(?:cubic-bezier\([^)]+\)|ease\s*:\s*["'](?:power[1-4]|expo|circ|back|elastic|sine|quint|quart|cubic)\.(?:in|out|inOut)["']|stiffness\s*:\s*\d+[^}]{0,60}damping\s*:\s*\d+)/g },
];

const LAZY_ASSET_URL_RE =
  /["'`]((?:https?:\/\/|\/|\.\/|\.\.\/)[^"'`\s\\<>]{2,260}\.(?:glb|gltf|bin|splinecode|hdr|exr|ktx2|dds|basis|drc|obj|fbx|usdz|riv|lottie|mp4|webm|glsl|vert|frag|wgsl)(?:\?[^"'`\s\\<>]*)?)["'`]/gi;

const INLINE_SHADER_STRING_RE =
  /(["'`])((?:\\.|(?!\1)[\s\S]){40,25000}?)\1/g;

function unescapeJsString(raw) {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '')
    .replace(/\\t/g, '  ')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, '\\');
}

function isLikelyShaderText(str) {
  if (str.length < 40 || str.length > 40000) return false;
  const hasGlsl = (
    /\bvoid\s+main\s*\(\s*\)/.test(str) &&
    (/\bgl_Position\b|\bgl_FragColor\b|\bprecision\s+(?:lowp|mediump|highp)\s+float\b|\buniform\s+(?:float|vec[234]|mat[234]|sampler2D)\b|\bvarying\s+vec[234]\b|\bout\s+vec4\b/.test(str))
  );
  const hasWgsl = /@(?:vertex|fragment|compute)\b/.test(str) && /\bfn\s+\w+\s*\(/.test(str);
  return hasGlsl || hasWgsl;
}

/**
 * Extract structured motion parameters (duration, delay, ease, scrub, pin, start, end, lerp, spring)
 * from a code snippet so agents can read exact timings without parsing minified JS by eye.
 */
export function extractStructuredParams(code) {
  const params = {};
  const numField = (key, re) => {
    const m = re.exec(code);
    if (m) params[key] = Number(m[1]);
  };
  const strField = (key, re) => {
    const m = re.exec(code);
    if (m) params[key] = m[1];
  };
  numField('duration', /\bduration\s*:\s*([\d.]+)/);
  numField('delay', /\bdelay\s*:\s*([\d.]+)/);
  numField('stagger', /\bstagger\s*:\s*([\d.]+)/);
  numField('lerp', /\blerp\s*:\s*([\d.]+)/);
  numField('stiffness', /\bstiffness\s*:\s*([\d.]+)/);
  numField('damping', /\bdamping\s*:\s*([\d.]+)/);
  strField('ease', /\bease(?:ing)?\s*:\s*["']([^"']+)["']/);
  strField('start', /\bstart\s*:\s*["']([^"']+)["']/);
  strField('end', /\bend\s*:\s*["']([^"']+)["']/);
  strField('trigger', /\btrigger\s*:\s*["']([^"']+)["']/);
  const scrubM = /\bscrub\s*:\s*(true|false|[\d.]+)/.exec(code);
  if (scrubM) params.scrub = scrubM[1] === 'true' ? true : scrubM[1] === 'false' ? false : Number(scrubM[1]);
  const pinM = /\bpin\s*:\s*(true|false|["'][^"']+["'])/.exec(code);
  if (pinM) params.pin = pinM[1] === 'true' ? true : pinM[1] === 'false' ? false : pinM[1].slice(1, -1);
  return Object.keys(params).length ? params : null;
}

function prettifySnippet(raw) {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/;\s*/g, ';\n')
    .replace(/\{\s*/g, '{\n  ')
    .replace(/\s*\}/g, '\n}')
    .trim();
}

function extractContextSlice(text, index, before = 40, after = 240) {
  const start = Math.max(0, index - before);
  const end = Math.min(text.length, index + after);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

/**
 * Analyze downloaded JS bundle texts (and any unpacked sourcemap app files).
 *
 * @param {Array<{ localPath: string, resolvedUrl: string, text: string }>} bundles
 * @param {string} baseUrl
 */
export function analyzeBundles(bundles, baseUrl) {
  const detectedLibs = new Map();
  const snippets = [];
  const seenSnippetKeys = new Set();
  const inlineShaders = [];
  const seenShaderHashes = new Set();
  const discoveredAssetUrls = new Set();

  for (const b of bundles) {
    const text = b.text || '';
    if (!text) continue;
    const sourceLabel = b.localPath || b.resolvedUrl || 'bundle.js';

    for (const fp of LIBRARY_FINGERPRINTS) {
      if (fp.re.test(text)) {
        const prev = detectedLibs.get(fp.lib) || { lib: fp.lib, files: new Set() };
        prev.files.add(sourceLabel);
        detectedLibs.set(fp.lib, prev);
      }
    }

    for (const pat of SNIPPET_PATTERNS) {
      pat.re.lastIndex = 0;
      let hitsInFile = 0;
      let m;
      while ((m = pat.re.exec(text)) && hitsInFile < 12 && snippets.length < 180) {
        const code = extractContextSlice(text, m.index, 30, 230);
        const key = `${pat.category}|${code.slice(0, 90)}`;
        if (!seenSnippetKeys.has(key)) {
          seenSnippetKeys.add(key);
          snippets.push({
            category: pat.category,
            label: pat.label,
            file: sourceLabel,
            offset: m.index,
            params: extractStructuredParams(code),
            code,
          });
          hitsInFile++;
        }
      }
    }

    LAZY_ASSET_URL_RE.lastIndex = 0;
    let um;
    while ((um = LAZY_ASSET_URL_RE.exec(text))) {
      const raw = um[1];
      if (raw.includes('${') || raw.includes('\\u')) continue;
      try {
        const resolved = new URL(raw, b.resolvedUrl || baseUrl).href;
        if (!SKIP_ASSET_HOST_RE.test(new URL(resolved).hostname)) {
          discoveredAssetUrls.add(resolved);
        }
      } catch { /* skip malformed */ }
    }

    if (text.length <= 3_000_000 && /void\s+main\s*\(|@(?:vertex|fragment)\b/.test(text)) {
      INLINE_SHADER_STRING_RE.lastIndex = 0;
      let sm;
      while ((sm = INLINE_SHADER_STRING_RE.exec(text)) && inlineShaders.length < 40) {
        const unescaped = unescapeJsString(sm[2]).trim();
        if (!isLikelyShaderText(unescaped)) continue;
        const hash = crypto.createHash('sha1').update(unescaped).digest('hex').slice(0, 8);
        if (seenShaderHashes.has(hash)) continue;
        seenShaderHashes.add(hash);
        const stage = /@(?:vertex|fragment|compute)\b/.test(unescaped) ? 'wgsl'
          : /\bgl_Position\b/.test(unescaped) ? 'vertex'
          : /\bgl_FragColor\b|\bout\s+vec4\b/.test(unescaped) ? 'fragment'
          : 'glsl';
        inlineShaders.push({
          hash,
          stage,
          sourceFile: sourceLabel,
          lines: unescaped.split('\n').length,
          source: unescaped,
        });
      }
    }
  }

  return {
    bundlesScanned: bundles.length,
    libraries: [...detectedLibs.values()].map((l) => ({
      lib: l.lib,
      source: 'bundle',
      files: [...l.files],
    })),
    snippets,
    inlineShaders,
    discoveredAssetUrls: [...discoveredAssetUrls],
  };
}

/**
 * Write `motion-code.json`, `motion-code.md`, and any bundle-extracted inline shaders.
 */
export async function writeBundleAnalysis(analysis, outDir) {
  await fs.writeFile(`${outDir}/motion-code.json`, JSON.stringify({
    bundlesScanned: analysis.bundlesScanned,
    libraries: analysis.libraries,
    snippetCount: analysis.snippets.length,
    snippets: analysis.snippets,
    discoveredAssetUrls: analysis.discoveredAssetUrls,
    inlineShaderCount: analysis.inlineShaders.length,
  }, null, 2));

  const shaderFiles = [];
  if (analysis.inlineShaders.length) {
    const dir = path.join(outDir, 'shaders');
    await fs.mkdir(dir, { recursive: true });
    for (let i = 0; i < analysis.inlineShaders.length; i++) {
      const sh = analysis.inlineShaders[i];
      const ext = sh.stage === 'vertex' ? '.vert'
        : sh.stage === 'fragment' ? '.frag'
        : sh.stage === 'wgsl' ? '.wgsl'
        : '.glsl';
      const file = `bundle-${String(i).padStart(2, '0')}-${sh.hash}${ext}`;
      await fs.writeFile(path.join(dir, file), sh.source + '\n');
      shaderFiles.push(`shaders/${file}`);
    }
  }

  const md = [
    '# Bundled Motion & 3D Code Extract',
    '',
    `Sources scanned: **${analysis.bundlesScanned}**`,
    `Detected libraries (bundled): ${analysis.libraries.map((l) => `**${l.lib}**`).join(', ') || 'none'}`,
    `Inline shaders extracted from JS: ${shaderFiles.length}`,
    `Lazy 3D/media URLs found in bundles: ${analysis.discoveredAssetUrls.length}`,
    '',
  ];

  const byCat = new Map();
  for (const s of analysis.snippets) {
    if (!byCat.has(s.category)) byCat.set(s.category, []);
    byCat.get(s.category).push(s);
  }

  for (const [cat, items] of byCat) {
    md.push(`## ${cat} (${items.length})`, '');
    for (const item of items.slice(0, 20)) {
      const paramStr = item.params
        ? ' · ' + Object.entries(item.params).map(([k, v]) => `\`${k}=${v}\``).join(' ')
        : '';
      md.push(`- \`${item.file}\` (${item.label})${paramStr}:`);
      md.push('```js');
      md.push(prettifySnippet(item.code));
      md.push('```');
    }
    if (items.length > 20) md.push(`- …${items.length - 20} more in \`motion-code.json\``);
    md.push('');
  }

  if (analysis.discoveredAssetUrls.length) {
    md.push('## Lazy 3D / Media URLs Found in Bundles', '');
    for (const u of analysis.discoveredAssetUrls.slice(0, 40)) {
      md.push(`- \`${u}\``);
    }
    md.push('');
  }

  await fs.writeFile(`${outDir}/motion-code.md`, md.join('\n'));
  return { shaderFiles };
}
