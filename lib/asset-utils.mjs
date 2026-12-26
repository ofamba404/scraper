/**
 * Asset URL filtering, proxy unwrapping, magic-byte sniffing, and subfolder routing.
 * Covers images, fonts, video, audio, Rive, Lottie, 3D/WebGL models & textures, and shaders.
 */

export const SKIP_ASSET_HOST_RE =
  /ojrq\.net|facebook\.com|connect\.facebook|doubleclick|googletagmanager|google-analytics|analytics\.|pixel\.|hotjar|attn\.tv|impactcdn|tiktok|pinterest|pinimg|clarity\.ms|segment\.io|mixpanel|amplitude|intercom|crisp\.chat|hubspot|hs-scripts|sentry\.io/i;

export const ASSET_EXT_RE =
  /\.(jpe?g|png|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mov|m4v|mp3|ogg|wav|m4a|aac|riv|wasm|lottie|glb|gltf|bin|splinecode|hdr|exr|ktx2|dds|basis|drc|obj|mtl|fbx|usdz|ply|stl|matcap|glsl|vert|frag|vs|fs|wgsl)(\?|$)/i;

export const THREE_D_EXTS = new Set([
  '.glb', '.gltf', '.bin', '.splinecode', '.hdr', '.exr', '.ktx2',
  '.dds', '.basis', '.drc', '.obj', '.mtl', '.fbx', '.usdz', '.ply', '.stl', '.matcap',
]);

export const SHADER_EXTS = new Set(['.glsl', '.vert', '.frag', '.vs', '.fs', '.wgsl']);
export const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.m4v']);
export const AUDIO_EXTS = new Set(['.mp3', '.ogg', '.wav', '.m4a', '.aac']);
export const FONT_EXTS = new Set(['.woff', '.woff2', '.ttf', '.otf', '.eot']);
export const ICON_EXTS = new Set(['.svg', '.ico']);

export function unwrapProxyUrl(rawUrl, baseUrl) {
  const u = new URL(rawUrl, baseUrl);
  if (u.pathname.includes('/_next/image') && u.searchParams.has('url')) {
    const inner = decodeURIComponent(u.searchParams.get('url'));
    return inner.startsWith('http') ? inner : new URL(inner, baseUrl).href;
  }
  return u.href;
}

export function shouldCollectAsset(url, contentType = '') {
  try {
    const u = new URL(url);
    if (SKIP_ASSET_HOST_RE.test(u.hostname)) return false;
    if (ASSET_EXT_RE.test(u.pathname)) return true;
    if (/\/cdn\/shop\/(files|products|t\/)/i.test(u.pathname)) return true;
    if (/\.riv(\?|$)/i.test(u.href) || /cdn\.rive\.app/i.test(u.hostname)) return true;
    if (/prod\.spline\.design|spline\.design\/.*\.splinecode/i.test(u.href)) return true;
    if (/lottie|bodymovin/i.test(u.pathname) && /\.json(\?|$)/i.test(u.pathname)) return true;
    if (contentType && /^(image|font|video|audio|model)\//i.test(contentType)) return true;
    if (contentType && /gltf|rive|wasm|ktx2|octet-stream/i.test(contentType) && ASSET_EXT_RE.test(u.href)) return true;
    return false;
  } catch {
    return false;
  }
}

export function isLottieJson(obj) {
  return Boolean(
    obj &&
    typeof obj === 'object' &&
    typeof obj.v === 'string' &&
    typeof obj.fr === 'number' &&
    typeof obj.ip === 'number' &&
    typeof obj.op === 'number' &&
    Array.isArray(obj.layers)
  );
}

export function isGltfJson(obj) {
  return Boolean(
    obj &&
    typeof obj === 'object' &&
    obj.asset &&
    typeof obj.asset.version === 'string' &&
    (Array.isArray(obj.scenes) || Array.isArray(obj.nodes) || Array.isArray(obj.meshes))
  );
}

/**
 * Sniff real file extension from magic bytes, rejecting HTML error pages.
 * Fixes WOFF1 vs WOFF2 detection and supports 3D/WebGL, shaders, audio, video, and Lottie/glTF JSON.
 */
export function sniffAssetExt(buf, urlExt = '', contentType = '') {
  if (!buf?.length) return null;
  const extLower = (urlExt || '').toLowerCase();

  // Reject HTML error pages disguised as assets.
  const headText = buf.slice(0, 64).toString('utf8').trimStart();
  const headLower = headText.toLowerCase();
  if (
    headLower.startsWith('<!doctype') ||
    headLower.startsWith('<html') ||
    (headLower.startsWith('<!--') && !headLower.includes('<svg'))
  ) {
    return null;
  }

  // Fonts: distinguish WOFF1 ('wOFF') vs WOFF2 ('wOF2'), OTF ('OTTO'), TTF.
  if (buf.length >= 4) {
    const sig4 = buf.slice(0, 4).toString('ascii');
    if (sig4 === 'wOF2') return '.woff2';
    if (sig4 === 'wOFF') return '.woff';
    if (sig4 === 'OTTO') return '.otf';
    if (buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00 && extLower === '.ttf') return '.ttf';
    if (sig4 === 'true' && extLower === '.ttf') return '.ttf';

    // 3D / WebGL binary formats
    if (sig4 === 'glTF') return '.glb';
    if (sig4 === 'DDS ') return '.dds';
    if (sig4 === 'RIVE') return '.riv';
    if (buf[0] === 0x00 && buf[1] === 0x61 && buf[2] === 0x73 && buf[3] === 0x6d) return '.wasm';
    if (buf[0] === 0x76 && buf[1] === 0x2f && buf[2] === 0x31 && buf[3] === 0x01) return '.exr';
    if (buf.length >= 5 && buf.slice(0, 5).toString('ascii') === 'DRACO') return '.drc';
    if (
      buf.length >= 12 &&
      buf[0] === 0xab && buf[1] === 0x4b && buf[2] === 0x54 && buf[3] === 0x58 &&
      buf[4] === 0x20 && buf[5] === 0x32 && buf[6] === 0x30 && buf[7] === 0xbb
    ) {
      return '.ktx2';
    }
    if (headText.startsWith('#?RADIANCE') || headText.startsWith('#?RGBE')) return '.hdr';
    if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
      if (extLower === '.lottie') return '.lottie';
      if (extLower === '.usdz') return '.usdz';
    }

    // Images
    if (buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
    if (sig4 === 'GIF8') return '.gif';
    if (buf.length >= 12 && sig4 === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return '.webp';
    if (buf.length >= 12 && sig4 === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WAVE') return '.wav';
    if (buf.length >= 12 && buf.slice(4, 8).toString('ascii') === 'ftyp') {
      const brand = buf.slice(8, 12).toString('ascii');
      if (brand === 'avif' || brand === 'avis') return '.avif';
      if (brand === 'M4A ' || extLower === '.m4a') return '.m4a';
      if (extLower === '.mov') return '.mov';
      return '.mp4';
    }

    // Video / Audio
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return '.webm';
    if (sig4 === 'OggS') return '.ogg';
    if (buf.slice(0, 3).toString('ascii') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && extLower === '.mp3')) {
      return '.mp3';
    }
  }

  // SVG
  if (headLower.startsWith('<?xml') || headLower.startsWith('<svg')) return '.svg';

  // JSON: inspect for glTF or Lottie
  if (headText.startsWith('{') && (extLower === '.json' || extLower === '.gltf' || /json/i.test(contentType))) {
    try {
      const parsed = JSON.parse(buf.toString('utf8'));
      if (isGltfJson(parsed)) return '.gltf';
      if (isLottieJson(parsed)) return '.lottie.json';
    } catch { /* fall through */ }
  }

  // Known text/binary 3D & shader extensions
  if (THREE_D_EXTS.has(extLower) || SHADER_EXTS.has(extLower)) return extLower;
  if (extLower && extLower !== '.bin' && ASSET_EXT_RE.test(`x${extLower}`)) return extLower;

  // Allow raw .bin only when explicitly .bin (glTF buffer) and not text/html
  if (extLower === '.bin' && !/text\/html/i.test(contentType)) return '.bin';

  return null;
}

export function classifySubfolder(ext) {
  const e = (ext || '').toLowerCase();
  if (e === '.lottie' || e === '.lottie.json') return 'lottie';
  if (THREE_D_EXTS.has(e)) return '3d';
  if (SHADER_EXTS.has(e)) return 'shaders';
  if (ICON_EXTS.has(e)) return 'icons';
  if (VIDEO_EXTS.has(e)) return 'video';
  if (AUDIO_EXTS.has(e)) return 'audio';
  if (FONT_EXTS.has(e)) return 'fonts';
  if (e === '.riv' || e === '.wasm') return 'rive';
  return 'images';
}

export function namePrefixForSubfolder(subfolder) {
  switch (subfolder) {
    case 'icons': return 'icon';
    case 'video': return 'video';
    case 'audio': return 'audio';
    case 'fonts': return 'font';
    case 'rive': return 'rive';
    case 'lottie': return 'lottie';
    case '3d': return 'model';
    case 'shaders': return 'shader';
    default: return 'img';
  }
}
