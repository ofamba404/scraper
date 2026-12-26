import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { runScrapePipeline } from '../tools/scrape.mjs';

function buildFixtureServer() {
  const originalTs = `// Original TypeScript motion controller
import gsap from "gsap";
import Lenis from "lenis";

export function initHeroMotion() {
  const lenis = new Lenis({ lerp: 0.08, smoothWheel: true });
  gsap.to(".hero-heading", {
    y: 0,
    opacity: 1,
    duration: 1.35,
    ease: "expo.out",
    scrollTrigger: { trigger: "#hero", start: "top 80%", scrub: true }
  });
}
`;

  const bundleJs = `
    (function(){
      var lenis = new Lenis({ lerp: 0.08, smoothWheel: true });
      gsap.to(".hero-heading", { y: 0, duration: 1.35, ease: "expo.out", scrollTrigger: { trigger: "#hero", start: "top 80%", scrub: true } });
      var mat = new THREE.ShaderMaterial({ fragmentShader: "precision highp float; uniform float uTime; void main(){ gl_FragColor = vec4(1.0); }" });
      // Fetch extensionless binary 3D model and Lottie JSON
      fetch("/api/asset?id=99").then(function(r){ return r.arrayBuffer(); });
      fetch("/api/anim").then(function(r){ return r.json(); });
      // Boot live WebGL2 custom shader on canvas
      var canvas = document.getElementById("gl-hero");
      if (canvas) {
        var gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
        if (gl) {
          var vs = gl.createShader(gl.VERTEX_SHADER);
          gl.shaderSource(vs, "attribute vec2 aPos; uniform vec2 uResolution; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }");
          gl.compileShader(vs);
          var fs = gl.createShader(gl.FRAGMENT_SHADER);
          gl.shaderSource(fs, "precision mediump float; uniform float uTime; uniform vec2 uResolution; void main() { gl_FragColor = vec4(0.8, 0.2, 0.4, 1.0); }");
          gl.compileShader(fs);
          var prog = gl.createProgram();
          gl.attachShader(prog, vs);
          gl.attachShader(prog, fs);
          gl.linkProgram(prog);
          gl.useProgram(prog);
          gl.getUniformLocation(prog, "uTime");
          gl.getUniformLocation(prog, "uResolution");
          gl.getAttribLocation(prog, "aPos");
        }
      }
      // Remove preloader curtain quickly
      setTimeout(function() {
        var pre = document.querySelector(".site-preloader");
        if (pre) pre.style.opacity = "0";
        if (pre) pre.style.pointerEvents = "none";
      }, 300);
    })();
    //# sourceMappingURL=app.js.map
  `;

  const sourceMap = JSON.stringify({
    version: 3,
    file: 'app.js',
    sources: ['webpack://awwwards-fixture/src/motion/hero.ts', 'webpack://awwwards-fixture/node_modules/lodash/index.js'],
    sourcesContent: [originalTs, 'export default {};'],
    mappings: '',
  });

  const css = `
    :root {
      --bg-ink: #0e0e11;
      --accent-gold: #d4af37;
      --space-section: 96px;
    }
    html { font-size: 16px; }
    body { margin: 0; background: var(--bg-ink); color: #f5f5f7; font-family: system-ui, sans-serif; }
    header { height: 72px; padding: 16px 40px; display: flex; align-items: center; justify-content: space-between; }
    section { padding: 96px 40px; min-height: 480px; }
    h1 { font-size: 64px; line-height: 1.05; letter-spacing: -0.02em; }
    @keyframes heroReveal {
      0% { transform: translateY(32px); opacity: 0; }
      50% { transform: translateY(-4px); opacity: 0.85; filter: blur(1px); }
      100% { transform: translateY(0); opacity: 1; }
    }
    @media (max-width: 768px) {
      h1 { font-size: 36px; }
    }
  `;

  const html = `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <title>Awwwards Fixture Studio</title>
      <link rel="stylesheet" href="/assets/main.css" />
    </head>
    <body>
      <div class="site-preloader" style="position:fixed;inset:0;background:#000;z-index:9999;"></div>
      <header id="site-header">
        <a href="#hero">Studio</a>
        <nav><a href="#showcase">Showcase</a><button aria-expanded="false">Menu</button></nav>
      </header>
      <main>
        <section id="hero" data-section="hero">
          <h1 class="hero-heading">Kinetic Spatial Design</h1>
          <p>WebGL shaders, bundled GSAP timelines, and Shadow DOM widgets.</p>
          <canvas id="gl-hero" width="600" height="320"></canvas>
          <shadow-badge id="badge"></shadow-badge>
        </section>
        <section id="showcase" data-section="showcase">
          <h2>Selected Works</h2>
          <p>Interactive showcase section with enough content to pass hydration checks cleanly.</p>
          <button type="button" onclick="this.classList.toggle('active')">Inspect</button>
        </section>
      </main>
      <footer id="site-footer"><p>Fixture Footer 2026</p></footer>
      <script>
        class ShadowBadge extends HTMLElement {
          constructor() {
            super();
            const root = this.attachShadow({ mode: 'open' });
            root.innerHTML = '<style>.pill{color:#d4af37;font-size:14px;font-weight:600;}</style><span class="pill">SHADOW DOM BADGE</span>';
          }
        }
        customElements.define('shadow-badge', ShadowBadge);
      </script>
      <script src="/_next/static/chunks/app.js"></script>
    </body>
  </html>`;

  // Minimal valid GLB header ('glTF' magic + version 2 + total length 20)
  const fakeGlb = Buffer.alloc(20);
  fakeGlb.write('glTF', 0, 'ascii');
  fakeGlb.writeUInt32LE(2, 4);
  fakeGlb.writeUInt32LE(20, 8);

  const fakeLottie = JSON.stringify({ v: '5.12.2', fr: 60, ip: 0, op: 90, w: 200, h: 200, layers: [] });

  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    } else if (u.pathname === '/assets/main.css') {
      res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
      res.end(css);
    } else if (u.pathname === '/_next/static/chunks/app.js') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end(bundleJs);
    } else if (u.pathname === '/_next/static/chunks/app.js.map') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(sourceMap);
    } else if (u.pathname === '/api/asset') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(fakeGlb);
    } else if (u.pathname === '/api/anim') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(fakeLottie);
    } else {
      res.writeHead(404);
      res.end('Not found');
    }
  });
}

test('End-to-end scrape.mjs captures WebGL2 shaders, extensionless GLB, Lottie, Shadow DOM, bundled motion, sourcemaps, and 1440x900 desktop shot', { timeout: 120000 }, async () => {
  const server = buildFixtureServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/`;
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'scraper-e2e-'));

  try {
    const { refDir, pageDir, briefPath } = await runScrapePipeline([baseUrl, tmpOut]);

    // 1. Structure pack
    assert.ok(fs.existsSync(path.join(refDir, 'usable.md')), 'ref/usable.md should exist');

    // 2. Runtime WebGL2 shaders + uniforms
    const shaderIdx = JSON.parse(fs.readFileSync(path.join(pageDir, 'shaders', 'shaders-index.json'), 'utf8'));
    assert.ok(shaderIdx.shaderCount >= 2, `Expected >=2 runtime WebGL shaders, got ${shaderIdx.shaderCount}`);
    assert.ok(shaderIdx.runtimeUniforms.includes('uTime'), 'Should capture uTime uniform');
    assert.ok(shaderIdx.runtimeUniforms.includes('uResolution'), 'Should capture uResolution uniform');

    // 3. Extensionless octet-stream GLB + Lottie JSON
    const threeDFiles = fs.readdirSync(path.join(pageDir, 'assets', '3d'));
    assert.ok(threeDFiles.some((f) => f.endsWith('.glb')), `Expected .glb in assets/3d, got: ${threeDFiles.join(', ')}`);
    const lottieFiles = fs.readdirSync(path.join(pageDir, 'assets', 'lottie'));
    assert.ok(lottieFiles.some((f) => f.endsWith('.lottie.json')), `Expected .lottie.json in assets/lottie, got: ${lottieFiles.join(', ')}`);

    // 4. Unpacked public sourcemap (app TS unpacked, node_modules skipped)
    const unpackedTs = path.join(pageDir, 'sourcemaps', 'src', 'motion', 'hero.ts');
    assert.ok(fs.existsSync(unpackedTs), 'Expected unpacked src/motion/hero.ts from public sourcemap');
    assert.ok(!fs.existsSync(path.join(pageDir, 'sourcemaps', 'node_modules')), 'Should skip node_modules when unpacking sourcemaps');

    // 5. Bundled motion code & structured params
    const motionCode = JSON.parse(fs.readFileSync(path.join(pageDir, 'motion-code.json'), 'utf8'));
    const libs = motionCode.libraries.map((l) => l.lib);
    assert.ok(libs.includes('GSAP') && libs.includes('Lenis') && libs.includes('Three.js'), `Expected GSAP/Lenis/Three.js, got: ${libs.join(', ')}`);
    assert.ok(motionCode.snippets.some((s) => s.params?.duration === 1.35 && s.params?.ease === 'expo.out'), 'Should extract structured duration=1.35 and ease=expo.out');

    // 6. Shadow DOM typography capture
    const typo = JSON.parse(fs.readFileSync(path.join(pageDir, 'typography.json'), 'utf8'));
    assert.ok(typo.scale.some((t) => t.sample.includes('SHADOW DOM BADGE')), 'Should capture text inside open Shadow DOM');

    // 7. Desktop screenshot is 1440x900 (not Playwright default 1280x720)
    const shotPath = path.join(pageDir, 'screenshots', 'desktop', '00-first-screen.png');
    assert.ok(fs.existsSync(shotPath), 'Desktop first-screen screenshot should exist');
    const shot = PNG.sync.read(fs.readFileSync(shotPath));
    assert.equal(shot.width, 1440, `Expected desktop width 1440, got ${shot.width}`);
    assert.equal(shot.height, 900, `Expected desktop height 900, got ${shot.height}`);

    // 8. PORT-BRIEF.md formatting & multi-stop @keyframes
    const brief = fs.readFileSync(briefPath, 'utf8');
    assert.ok(!brief.includes('[object Object]'), 'PORT-BRIEF.md must never contain [object Object]');
    assert.ok(brief.includes('heroReveal') && brief.includes('filter'), 'PORT-BRIEF.md should include all multi-stop @keyframes properties');
    assert.ok(brief.includes('3D models / HDRIs / textures'), 'PORT-BRIEF.md should list 3D assets as OFF-LIMITS');
  } finally {
    server.close();
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});
