import { sanitizeSourcePath, shouldUnpackSource, unpackSourcemap } from '../lib/sourcemap-unpacker.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sniffAssetExt,
  classifySubfolder,
  shouldCollectAsset,
  unwrapProxyUrl,
} from '../lib/asset-utils.mjs';
import {
  shouldDownloadBundle,
  analyzeBundles,
} from '../lib/bundle-analyzer.mjs';
import {
  isCustomShader,
  parseShaderUniforms,
} from '../lib/webgl-interceptor.mjs';
import { runPool, withRetry } from '../lib/async-pool.mjs';
import { parseArgs, pickViewports } from '../lib/viewports.mjs';
import { parseKeyframesFromCss, formatMotionLibs, detectCssInterpolationHazards } from '../tools/port-brief.mjs';

test('sniffAssetExt distinguishes WOFF1 vs WOFF2 and rejects HTML error pages', () => {
  assert.equal(sniffAssetExt(Buffer.from('wOFF\x00\x01\x00\x00'), '.woff'), '.woff');
  assert.equal(sniffAssetExt(Buffer.from('wOF2\x00\x01\x00\x00'), '.woff2'), '.woff2');
  assert.equal(sniffAssetExt(Buffer.from('<!DOCTYPE html><html>404</html>'), '.woff2'), null);
  assert.equal(sniffAssetExt(Buffer.from('<html>Error</html>'), '.png'), null);
});

test('sniffAssetExt detects 3D/WebGL binary, HDR/EXR, KTX2, Rive, WASM, Lottie JSON, and glTF JSON', () => {
  assert.equal(sniffAssetExt(Buffer.from('glTF\x02\x00\x00\x00'), '.glb'), '.glb');
  assert.equal(sniffAssetExt(Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]), '.ktx2'), '.ktx2');
  assert.equal(sniffAssetExt(Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n'), '.hdr'), '.hdr');
  assert.equal(sniffAssetExt(Buffer.from([0x76, 0x2f, 0x31, 0x01, 0x02, 0x00]), '.exr'), '.exr');
  assert.equal(sniffAssetExt(Buffer.from('DRACO\x02\x02'), '.drc'), '.drc');
  assert.equal(sniffAssetExt(Buffer.from('RIVE\x07\x00'), '.riv'), '.riv');
  assert.equal(sniffAssetExt(Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00]), '.wasm'), '.wasm');

  const lottieBuf = Buffer.from(JSON.stringify({ v: '5.9.6', fr: 60, ip: 0, op: 120, layers: [] }));
  assert.equal(sniffAssetExt(lottieBuf, '.json', 'application/json'), '.lottie.json');

  const gltfBuf = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [0] }] }));
  assert.equal(sniffAssetExt(gltfBuf, '.gltf', 'model/gltf+json'), '.gltf');
});

test('classifySubfolder routes 3D, shaders, Lottie, audio, and fonts accurately', () => {
  assert.equal(classifySubfolder('.glb'), '3d');
  assert.equal(classifySubfolder('.splinecode'), '3d');
  assert.equal(classifySubfolder('.hdr'), '3d');
  assert.equal(classifySubfolder('.ktx2'), '3d');
  assert.equal(classifySubfolder('.frag'), 'shaders');
  assert.equal(classifySubfolder('.wgsl'), 'shaders');
  assert.equal(classifySubfolder('.lottie'), 'lottie');
  assert.equal(classifySubfolder('.lottie.json'), 'lottie');
  assert.equal(classifySubfolder('.mp3'), 'audio');
  assert.equal(classifySubfolder('.woff'), 'fonts');
  assert.equal(classifySubfolder('.riv'), 'rive');
});

test('shouldCollectAsset and unwrapProxyUrl handle 3D URLs, Spline, Next.js images, and skip trackers', () => {
  assert.equal(shouldCollectAsset('https://cdn.example.com/scene.glb'), true);
  assert.equal(shouldCollectAsset('https://prod.spline.design/abc123/scene.splinecode'), true);
  assert.equal(shouldCollectAsset('https://cdn.example.com/env.hdr'), true);
  assert.equal(shouldCollectAsset('https://cdn.example.com/shader.wgsl'), true);
  assert.equal(shouldCollectAsset('https://www.googletagmanager.com/gtag/js?id=1'), false);
  assert.equal(
    unwrapProxyUrl('/_next/image?url=%2Fhero.webp&w=1200&q=75', 'https://example.com'),
    'https://example.com/hero.webp'
  );
});

test('bundle-analyzer extracts bundled libraries, motion snippets, inline GLSL/WGSL shaders, and lazy 3D URLs', () => {
  assert.equal(shouldDownloadBundle('https://example.com/_next/static/chunks/app-123.js', 'https://example.com'), true);
  assert.equal(shouldDownloadBundle('https://www.google-analytics.com/analytics.js', 'https://example.com'), false);

  const sampleJs = `
    import * as THREE from "three";
    const lenis = new Lenis({ lerp: 0.08, smoothWheel: true });
    gsap.to(".hero-title", { y: 0, duration: 1.2, ease: "expo.out", scrollTrigger: { trigger: ".hero", start: "top 80%", scrub: true } });
    const modelUrl = "/models/hero-sculpture.glb";
    const envUrl = "https://cdn.example.com/studio.hdr";
    const frag = "precision highp float;\\nuniform float uTime;\\nuniform vec2 uResolution;\\nvoid main() { gl_FragColor = vec4(1.0, uTime, 0.0, 1.0); }";
    const mat = new THREE.ShaderMaterial({ fragmentShader: frag });
  `;

  const result = analyzeBundles(
    [{ localPath: 'scripts/app.js', resolvedUrl: 'https://example.com/_next/static/chunks/app.js', text: sampleJs }],
    'https://example.com/'
  );

  const libNames = result.libraries.map((l) => l.lib);
  assert.ok(libNames.includes('GSAP'));
  assert.ok(libNames.includes('GSAP ScrollTrigger'));
  assert.ok(libNames.includes('Lenis'));
  assert.ok(libNames.includes('Three.js'));

  assert.ok(result.snippets.some((s) => s.category === 'gsap'));
  assert.ok(result.snippets.some((s) => s.category === 'lenis'));
  assert.ok(result.snippets.some((s) => s.category === 'three-shader'));

  assert.equal(result.inlineShaders.length, 1);
  assert.equal(result.inlineShaders[0].stage, 'fragment');
  assert.ok(result.inlineShaders[0].source.includes('uniform float uTime;'));

  assert.ok(result.discoveredAssetUrls.includes('https://example.com/models/hero-sculpture.glb'));
  assert.ok(result.discoveredAssetUrls.includes('https://cdn.example.com/studio.hdr'));
});

test('webgl-interceptor distinguishes custom shaders and parses GLSL + WGSL uniforms', () => {
  const customFrag = 'precision highp float;\nuniform float uTime;\nuniform sampler2D uTex;\nvoid main() { gl_FragColor = vec4(1.0); }';
  assert.equal(isCustomShader(customFrag), true);
  assert.deepEqual(parseShaderUniforms(customFrag), ['uTime', 'uTex']);

  const wgsl = '@group(0) @binding(0) var<uniform> params : Params;\n@fragment fn main() -> @location(0) vec4<f32> { return vec4(1.0); }';
  assert.deepEqual(parseShaderUniforms(wgsl), ['params']);

  const hugeStock = '#define STANDARD\n' + 'float x = 1.0;\n'.repeat(600);
  assert.equal(isCustomShader(hugeStock), false);
});

test('port-brief formatMotionLibs and multi-stop parseKeyframesFromCss work accurately', () => {
  const formatted = formatMotionLibs([
    { lib: 'GSAP', version: '3.12.5', source: 'runtime' },
    { lib: 'Three.js', source: 'bundle' },
  ]);
  assert.deepEqual(formatted, ['GSAP (3.12.5)', 'Three.js (bundled)']);

  const css = `
    @keyframes floatUp {
      0% { transform: translateY(20px); opacity: 0; }
      50% { transform: translateY(-4px); opacity: 0.9; filter: blur(2px); }
      100% { transform: translateY(0); opacity: 1; }
    }
  `;
  const kf = parseKeyframesFromCss(css);
  assert.ok(kf.has('floatUp'));
  assert.ok(kf.get('floatUp').includes('transform'));
  assert.ok(kf.get('floatUp').includes('opacity'));
  assert.ok(kf.get('floatUp').includes('filter'));
});

test('async-pool enforces bounded concurrency, preserves order, and retries transient errors', async () => {
  let active = 0;
  let peak = 0;
  const out = await runPool([1, 2, 3, 4, 5, 6], 2, async (n) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 15));
    active--;
    return n * 10;
  });
  assert.equal(peak, 2);
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60]);

  let tries = 0;
  const val = await withRetry(async () => {
    tries++;
    if (tries < 2) throw new Error('HTTP 503 Service Unavailable');
    return 'ok';
  }, { retries: 2, baseDelayMs: 10 });
  assert.equal(val, 'ok');
  assert.equal(tries, 2);
});

test('viewports parseArgs and pickViewports support named and custom WxHm specs', () => {
  const { pos, opt } = parseArgs(['https://a.com', './out', '--viewports', 'desktop-1440,412x915m', '--mask-media']);
  assert.deepEqual(pos, ['https://a.com', './out']);
  assert.equal(opt['mask-media'], true);
  const vps = pickViewports(opt.viewports);
  assert.equal(vps.length, 2);
  assert.deepEqual(vps[1][1], { width: 412, height: 915, isMobile: true, hasTouch: true });
});

test('sourcemap-unpacker sanitizes paths, skips node_modules, and unpacks original app sources', async () => {
  assert.equal(sanitizeSourcePath('webpack://my-app/../../src/motion/hero.ts?v=1', 0), 'src/motion/hero.ts');
  assert.equal(shouldUnpackSource('webpack://my-app/node_modules/gsap/index.js'), false);
  assert.equal(shouldUnpackSource('webpack://my-app/src/motion/hero.ts'), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-test-'));
  try {
    const map = {
      version: 3,
      sources: ['webpack://app/src/hero.ts', 'webpack://app/node_modules/x/index.js'],
      sourcesContent: ['export const ease = "expo.out";', 'module.exports = {};'],
    };
    const { unpackedFiles } = await unpackSourcemap(map, 'https://example.com/app.js.map', tmpDir);
    assert.equal(unpackedFiles.length, 1);
    assert.equal(unpackedFiles[0].localPath, 'sourcemaps/src/hero.ts');
    assert.ok(fs.existsSync(path.join(tmpDir, 'sourcemaps', 'src', 'hero.ts')));
    assert.ok(!fs.existsSync(path.join(tmpDir, 'sourcemaps', 'node_modules')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('detectCssInterpolationHazards flags unitless 0 in mask-size and clip-path keyframes', () => {
  const badCss = `
    @keyframes apertureOpen {
      0% { mask-size: 0; -webkit-mask-size: 0; }
      100% { mask-size: 3200px 3200px; -webkit-mask-size: 3200px 3200px; }
    }
    @keyframes revealClip {
      0% { clip-path: circle(0 at 50% 50%); }
      100% { clip-path: circle(120% at 50% 50%); }
    }
    @keyframes cleanAperture {
      0% { mask-size: 0px 0px; }
      100% { mask-size: 3200px 3200px; }
    }
  `;
  const hazards = detectCssInterpolationHazards(badCss);
  assert.equal(hazards.length, 2);
  assert.equal(hazards[0].context, '@keyframes apertureOpen');
  assert.equal(hazards[0].property, 'mask-size');
  assert.equal(hazards[1].context, '@keyframes revealClip');
  assert.equal(hazards[1].property, 'clip-path');
});
