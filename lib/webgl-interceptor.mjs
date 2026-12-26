/**
 * Runtime WebGL / WebGL2 / WebGPU shader, uniform, and context interceptor.
 *
 * Injected via context.addInitScript() before page scripts run so even inline
 * Three.js ShaderMaterial, OGL, Curtains, Pixi, and WebGPU WGSL shaders that
 * never cross the network as .glsl/.wgsl files are captured cleanly.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const WEBGL_INTERCEPTOR_INIT_SCRIPT = `(() => {
  if (window.__webglCapture) return;
  const state = {
    contexts: [],
    shaders: [],
    programs: [],
    uniforms: new Set(),
    attributes: new Set(),
  };
  window.__webglCapture = {
    getState: () => ({
      contexts: state.contexts.slice(0, 32),
      shaders: state.shaders.slice(0, 200),
      programs: state.programs.slice(0, 80),
      uniforms: [...state.uniforms].slice(0, 300),
      attributes: [...state.attributes].slice(0, 120),
    }),
  };

  // Track canvas getContext calls (webgl, webgl2, webgpu, 2d)
  try {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      try {
        if (/webgl|webgpu|experimental-webgl/i.test(String(type))) {
          state.contexts.push({
            type: String(type),
            id: this.id || null,
            className: String(this.className || '').slice(0, 120),
            width: this.width,
            height: this.height,
            attrs: attrs && typeof attrs === 'object' ? { ...attrs } : null,
          });
        }
      } catch {}
      return origGetContext.apply(this, arguments);
    };
  } catch {}

  const shaderTypes = new WeakMap();
  const shaderMeta = new WeakMap();

  function hookWebGLProto(Proto, apiName) {
    if (!Proto) return;
    try {
      const origCreateShader = Proto.createShader;
      Proto.createShader = function (type) {
        const shader = origCreateShader.apply(this, arguments);
        try {
          if (shader) {
            const stage = type === this.VERTEX_SHADER ? 'vertex'
              : type === this.FRAGMENT_SHADER ? 'fragment' : 'unknown';
            shaderTypes.set(shader, stage);
          }
        } catch {}
        return shader;
      };
    } catch {}

    try {
      const origShaderSource = Proto.shaderSource;
      Proto.shaderSource = function (shader, source) {
        try {
          const src = String(source || '');
          const stage = shaderTypes.get(shader) ||
            (/\bgl_Position\b/.test(src) ? 'vertex' : /\bgl_FragColor\b|\bout\s+vec4\b/.test(src) ? 'fragment' : 'unknown');
          const entry = {
            api: apiName,
            stage,
            source: src,
            lines: src.split('\\n').length,
          };
          shaderMeta.set(shader, entry);
          if (state.shaders.length < 250) state.shaders.push(entry);
        } catch {}
        return origShaderSource.apply(this, arguments);
      };
    } catch {}

    try {
      const origGetUniform = Proto.getUniformLocation;
      Proto.getUniformLocation = function (program, name) {
        try {
          if (typeof name === 'string' && state.uniforms.size < 400) state.uniforms.add(name);
        } catch {}
        return origGetUniform.apply(this, arguments);
      };
    } catch {}

    try {
      const origGetAttrib = Proto.getAttribLocation;
      Proto.getAttribLocation = function (program, name) {
        try {
          if (typeof name === 'string' && state.attributes.size < 200) state.attributes.add(name);
        } catch {}
        return origGetAttrib.apply(this, arguments);
      };
    } catch {}
  }

  hookWebGLProto(typeof WebGLRenderingContext !== 'undefined' ? WebGLRenderingContext.prototype : null, 'webgl');
  hookWebGLProto(typeof WebGL2RenderingContext !== 'undefined' ? WebGL2RenderingContext.prototype : null, 'webgl2');

  // WebGPU WGSL interception
  try {
    if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype?.createShaderModule) {
      const origCreateModule = GPUDevice.prototype.createShaderModule;
      GPUDevice.prototype.createShaderModule = function (descriptor) {
        try {
          const code = descriptor?.code ? String(descriptor.code) : '';
          if (code && state.shaders.length < 250) {
            state.shaders.push({
              api: 'webgpu',
              stage: 'wgsl',
              label: descriptor?.label || null,
              source: code,
              lines: code.split('\\n').length,
            });
          }
        } catch {}
        return origCreateModule.apply(this, arguments);
      };
    }
  } catch {}
})();`;

const STOCK_THREE_RE = /#define\s+(?:STANDARD|PHYSICAL|PHONG|LAMBERT|TOON|MATCAP|DEPTH_PACKING)\b|three\.js\s+r\d+/i;

/**
 * Classify whether a captured shader looks custom vs stock Three.js boilerplate.
 */
export function isCustomShader(source) {
  if (!source || source.length < 24) return false;
  if (STOCK_THREE_RE.test(source) && source.length > 6000) return false;
  return true;
}

/**
 * Extract uniform declarations from GLSL / WGSL source text.
 */
export function parseShaderUniforms(source) {
  if (!source) return [];
  const out = new Set();
  for (const m of source.matchAll(/\buniform\s+[\w]+\s+([\w]+)(?:\s*\[\s*\d+\s*\])?\s*;/g)) {
    out.add(m[1]);
  }
  for (const m of source.matchAll(/@group\(\d+\)\s*@binding\(\d+\)\s*var(?:<uniform>)?\s+([\w]+)/g)) {
    out.add(m[1]);
  }
  return [...out];
}

/**
 * Deduplicate and persist captured runtime WebGL/WebGPU shaders to `<outDir>/shaders/`.
 */
export async function saveCapturedShaders(page, outDir) {
  const captured = await page.evaluate(() => {
    try {
      return window.__webglCapture?.getState?.() || null;
    } catch {
      return null;
    }
  }).catch(() => null);

  const dir = path.join(outDir, 'shaders');
  await fs.mkdir(dir, { recursive: true });

  const rawShaders = captured?.shaders || [];
  const seenHashes = new Set();
  const saved = [];
  let idx = 0;

  for (const sh of rawShaders) {
    const src = (sh.source || '').trim();
    if (!src) continue;
    const hash = crypto.createHash('sha1').update(src).digest('hex').slice(0, 8);
    if (seenHashes.has(hash)) continue;
    seenHashes.add(hash);

    const ext = sh.stage === 'vertex' ? '.vert'
      : sh.stage === 'fragment' ? '.frag'
      : sh.stage === 'wgsl' ? '.wgsl'
      : '.glsl';
    const custom = isCustomShader(src);
    const kindTag = custom ? 'custom' : 'stock';
    const filename = `${String(idx++).padStart(2, '0')}-${sh.api}-${kindTag}-${hash}${ext}`;
    await fs.writeFile(path.join(dir, filename), src + '\n');

    saved.push({
      file: `shaders/${filename}`,
      api: sh.api,
      stage: sh.stage,
      label: sh.label || null,
      custom,
      lines: sh.lines || src.split('\n').length,
      bytes: Buffer.byteLength(src, 'utf8'),
      uniforms: parseShaderUniforms(src),
    });
  }

  const index = {
    contexts: captured?.contexts || [],
    runtimeUniforms: captured?.uniforms || [],
    runtimeAttributes: captured?.attributes || [],
    shaderCount: saved.length,
    customShaderCount: saved.filter((s) => s.custom).length,
    shaders: saved,
  };

  await fs.writeFile(path.join(dir, 'shaders-index.json'), JSON.stringify(index, null, 2));
  return index;
}
