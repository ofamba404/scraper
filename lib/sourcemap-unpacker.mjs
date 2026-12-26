/**
 * Unpack public JS/CSS sourcemaps (.map) into readable original source files
 * under <outDir>/sourcemaps/, skipping node_modules bloat.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_FILES = 60;
const MAX_TOTAL_BYTES = 4_000_000;

export function sanitizeSourcePath(rawSource, index) {
  let clean = String(rawSource || `source-${index}.js`)
    .replace(/^[a-z0-9+.-]+:\/\/[^/]*/i, '') // strip webpack://app/, file://, etc.
    .replace(/^\/+/, '')
    .replace(/\?.*$/, '');

  // Normalize segments and prevent path traversal
  const parts = clean
    .split(/[\\/]+/)
    .filter((p) => p && p !== '.' && p !== '..')
    .map((p) => p.replace(/[^a-zA-Z0-9._-]/g, '_'));

  if (!parts.length) return `source-${index}.js`;
  return parts.join('/');
}

export function shouldUnpackSource(rawSource) {
  const s = String(rawSource || '');
  if (!s) return false;
  if (/node_modules[\\/]/i.test(s)) return false;
  if (/webpack\/runtime|webpack\/bootstrap/i.test(s)) return false;
  return true;
}

/**
 * Parse a sourcemap JSON object and write original app sources to `<outDir>/sourcemaps/`.
 *
 * @param {object} mapJson
 * @param {string} mapUrl
 * @param {string} outDir
 * @returns {Promise<{ unpackedFiles: Array<{ localPath: string, originalSource: string, text: string, bytes: number }> }>}
 */
export async function unpackSourcemap(mapJson, mapUrl, outDir) {
  if (!mapJson || !Array.isArray(mapJson.sources) || !Array.isArray(mapJson.sourcesContent)) {
    return { unpackedFiles: [] };
  }

  const baseDir = path.join(outDir, 'sourcemaps');
  await fs.mkdir(baseDir, { recursive: true });

  const unpackedFiles = [];
  let totalBytes = 0;

  for (let i = 0; i < mapJson.sources.length; i++) {
    if (unpackedFiles.length >= MAX_FILES || totalBytes >= MAX_TOTAL_BYTES) break;
    const rawSource = mapJson.sources[i];
    const content = mapJson.sourcesContent[i];
    if (typeof content !== 'string' || !content.trim()) continue;
    if (!shouldUnpackSource(rawSource)) continue;

    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > 500_000 || totalBytes + bytes > MAX_TOTAL_BYTES) continue;

    const relClean = sanitizeSourcePath(rawSource, i);
    const fullPath = path.join(baseDir, relClean);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content);

    totalBytes += bytes;
    unpackedFiles.push({
      localPath: `sourcemaps/${relClean}`,
      originalSource: rawSource,
      mapUrl,
      text: content,
      bytes,
    });
  }

  return { unpackedFiles };
}
