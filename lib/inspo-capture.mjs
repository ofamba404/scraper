/**
 * Inspiration-layer capture for sites we are adapting, not cloning 1:1.
 *
 * Writes compact, greppable design-system, Shadow-DOM-aware typography/palette,
 * section measurements, chrome behavior, motion, and 3D/shader indexes so agents
 * never need manual DevTools pastes.
 */
import fs from 'fs/promises';
import path from 'path';

const TRANSPARENT = /^(transparent|rgba?\(\s*0,\s*0,\s*0,\s*0\s*\))$/i;

function guessRole(section) {
  const id = `${section.id || ''} ${section.sectionType || ''} ${section.file || ''}`.toLowerCase();
  if (/\bheader\b|banner|nav/.test(id) && /header|nav|banner/.test(id)) return 'header';
  if (/\bfooter\b/.test(id)) return 'footer';
  if (/\bhero\b|above.the.fold/.test(id)) return 'hero';
  if (/bento|why |card grid/.test(id)) return 'bento';
  if (/service|program|offer/.test(id)) return 'services';
  if (/how .+ work|steps/.test(id)) return 'how-it-works';
  if (/team|provider|clinician/.test(id)) return 'team';
  if (/faq|question/.test(id)) return 'faq';
  if (/cta|book|contact/.test(id)) return 'cta';
  if (/parallax|large image|full.?bleed/.test(id)) return 'media';
  if (section.order === 0) return 'header-or-hero';
  if (section.order === 1) return 'hero-or-intro';
  return 'section';
}

function compactFont(s) {
  const family = (s.fontFamily || '').split(',')[0].replace(/['"]/g, '').trim();
  return {
    fontFamily: family,
    fontSize: s.fontSize,
    fontWeight: s.fontWeight,
    lineHeight: s.lineHeight,
    letterSpacing: s.letterSpacing,
  };
}

export async function tagExtractSections(page, extraction = {}) {
  const selector = extraction.sectionRootSelector || '[id^="shopify-section"]';
  return page.evaluate((sel) => {
    let els = [...document.querySelectorAll(sel)];
    if (!els.length) els = [...document.querySelectorAll('section, header, footer')];
    if (!els.length) {
      const main = document.querySelector('main');
      els = main ? [...main.children] : [...document.body.children];
    }
    const seen = new Set();
    let order = 0;
    els.forEach((el, i) => {
      const key = el.id || `${el.tagName}-${i}-${el.className}`;
      if (seen.has(key)) return;
      seen.add(key);
      el.setAttribute('data-extract-id', String(order++));
    });
    return order;
  }, selector);
}

export async function captureComputedVariables(page, outDir) {
  const computed = await page.evaluate(() => {
    const vars = {};
    const collect = (el) => {
      if (!el) return;
      const styles = getComputedStyle(el);
      for (let i = 0; i < styles.length; i++) {
        const name = styles[i];
        if (name.startsWith('--') && !(name in vars)) {
          const val = styles.getPropertyValue(name).trim();
          if (val) vars[name] = val;
        }
      }
    };
    collect(document.documentElement);
    collect(document.body);
    for (const themed of document.querySelectorAll('[data-theme], [data-color-scheme]')) {
      collect(themed);
    }
    const inline = document.documentElement.getAttribute('style') || '';
    return { vars, inlineRootStyle: inline || null, count: Object.keys(vars).length };
  });
  await fs.writeFile(
    `${outDir}/css-variables-computed.json`,
    JSON.stringify(computed.vars, null, 2),
  );
  return computed;
}

export async function captureTypography(page, outDir) {
  const scale = await page.evaluate(() => {
    const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK']);
    const counts = new Map();
    const walk = (el) => {
      if (!el || skip.has(el.tagName)) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      const text = (el.childNodes && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
        ? el.textContent.trim().slice(0, 80)
        : '';
      if (text) {
        const family = cs.fontFamily.split(',')[0].replace(/['"]/g, '').trim();
        const key = [family, cs.fontSize, cs.fontWeight, cs.lineHeight, cs.letterSpacing].join('|');
        const prev = counts.get(key) || {
          fontFamily: family,
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
          lineHeight: cs.lineHeight,
          letterSpacing: cs.letterSpacing,
          count: 0,
          tags: {},
          sample: text,
        };
        prev.count += 1;
        prev.tags[el.tagName.toLowerCase()] = (prev.tags[el.tagName.toLowerCase()] || 0) + 1;
        if (!prev.sample) prev.sample = text;
        counts.set(key, prev);
      }
      if (el.shadowRoot) {
        for (const child of el.shadowRoot.children || []) walk(child);
      }
      for (const child of el.children || []) walk(child);
    };
    walk(document.body);
    return [...counts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 48);
  });
  await fs.writeFile(`${outDir}/typography.json`, JSON.stringify({ scale }, null, 2));
  return scale;
}

export async function capturePalette(page, outDir) {
  const palette = await page.evaluate((transparentSrc) => {
    const transparentRe = new RegExp(transparentSrc, 'i');
    const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT']);
    const colors = new Map();
    const add = (value, role) => {
      if (!value || transparentRe.test(value)) return;
      const prev = colors.get(value) || { value, count: 0, roles: {} };
      prev.count += 1;
      prev.roles[role] = (prev.roles[role] || 0) + 1;
      colors.set(value, prev);
    };
    const walk = (el) => {
      if (!el || skip.has(el.tagName)) return;
      const cs = getComputedStyle(el);
      add(cs.color, 'color');
      add(cs.backgroundColor, 'background');
      add(cs.borderTopColor, 'border');
      if (el.shadowRoot) {
        for (const child of el.shadowRoot.children || []) walk(child);
      }
      for (const child of el.children || []) walk(child);
    };
    walk(document.body);
    return [...colors.values()].sort((a, b) => b.count - a.count).slice(0, 40);
  }, TRANSPARENT.source);
  await fs.writeFile(`${outDir}/palette.json`, JSON.stringify({ colors: palette }, null, 2));
  return palette;
}

export async function captureMotion(page, outDir, networkUrls = [], bundleAnalysis = null, shaderIndex = null) {
  const motion = await page.evaluate(() => {
    const scriptSrcs = [...document.scripts].map((s) => s.src).filter(Boolean);
    const libraries = [];
    const seen = new Set();
    const push = (lib, extra = {}) => {
      if (seen.has(lib)) return;
      seen.add(lib);
      libraries.push({ lib, source: 'runtime', ...extra });
    };

    if (window.gsap) push('GSAP', { version: window.gsap.version || 'unknown' });
    if (window.ScrollTrigger || window.gsap?.plugins?.ScrollTrigger) push('GSAP ScrollTrigger');
    if (window.SplitText || window.gsap?.plugins?.SplitText) push('GSAP SplitText');
    if (window.DrawSVGPlugin || window.gsap?.plugins?.DrawSVGPlugin) push('GSAP DrawSVG');
    if (window.Swiper) push('Swiper', { version: window.Swiper.version || 'unknown' });
    if (window.Motion) push('Motion (motion.dev)');
    if (window.Lenis || window.lenis || scriptSrcs.some((s) => /lenis/i.test(s))) push('Lenis');
    if (window.LocomotiveScroll || document.querySelector('[data-scroll-container]')) push('Locomotive Scroll');
    if (window.THREE || scriptSrcs.some((s) => /three(\.min|\.module)?\.js/i.test(s))) {
      push('Three.js', { version: window.THREE?.REVISION ? `r${window.THREE.REVISION}` : 'unknown' });
    }
    if (window.PIXI || scriptSrcs.some((s) => /pixi/i.test(s))) push('PixiJS', { version: window.PIXI?.VERSION || 'unknown' });
    if (window.anime || scriptSrcs.some((s) => /anime(\.min)?\.js/i.test(s))) push('Anime.js');
    if (window.barba || document.querySelector('[data-barba]')) push('Barba.js');
    if (window.Swup || scriptSrcs.some((s) => /swup/i.test(s))) push('Swup');
    if (window.Curtains || scriptSrcs.some((s) => /curtains/i.test(s))) push('Curtains.js');
    if (document.querySelector('spline-viewer') || scriptSrcs.some((s) => /spline/i.test(s))) push('Spline');
    const riveGlobal = window.rive || window.Rive;
    if (riveGlobal || scriptSrcs.some((s) => /rive/i.test(s)) || document.querySelector('[src*=".riv"], canvas[data-rive], [class*="rive" i]')) {
      push('Rive');
    }
    if (window.lottie || scriptSrcs.some((s) => /lottie|bodymovin/i.test(s)) || document.querySelector('[data-lottie], .lottie, lottie-player, dotlottie-player')) {
      push('Lottie');
    }
    if (document.querySelector('[data-aos]')) push('AOS');

    let scrollTriggers = [];
    try {
      const ST = window.ScrollTrigger;
      if (ST?.getAll) {
        scrollTriggers = ST.getAll().slice(0, 40).map((t) => ({
          id: t.vars?.id || t.trigger?.id || null,
          trigger: t.trigger ? `${t.trigger.tagName}${t.trigger.id ? '#' + t.trigger.id : ''}${t.trigger.className ? '.' + String(t.trigger.className).trim().split(/\s+/).slice(0, 3).join('.') : ''}` : null,
          start: t.vars?.start ?? null,
          end: t.vars?.end ?? null,
          scrub: t.vars?.scrub ?? false,
          pin: Boolean(t.vars?.pin),
          toggleClass: t.vars?.toggleClass || null,
        }));
      }
    } catch { /* ignore */ }

    // Collect canvases including those inside open Shadow DOM (e.g. <spline-viewer>)
    const allCanvases = [];
    const findCanvases = (root) => {
      if (!root) return;
      for (const el of root.querySelectorAll('canvas')) allCanvases.push(el);
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) findCanvases(el.shadowRoot);
      }
    };
    findCanvases(document);

    const canvases = allCanvases.map((el, i) => {
      try { el.setAttribute('data-extract-canvas', String(i)); } catch {}
      const r = el.getBoundingClientRect();
      return {
        index: i,
        selector: el.id ? `#${el.id}` : `canvas[data-extract-canvas="${i}"]`,
        width: el.width,
        height: el.height,
        cssWidth: Math.round(r.width),
        cssHeight: Math.round(r.height),
        className: String(el.className || ''),
        inShadowDom: el.getRootNode() !== document,
      };
    });

    const svgs = [...document.querySelectorAll('svg')].slice(0, 60).map((el, i) => {
      el.setAttribute('data-extract-svg', String(i));
      const r = el.getBoundingClientRect();
      return {
        index: i,
        id: el.id || null,
        viewBox: el.getAttribute('viewBox'),
        pathCount: el.querySelectorAll('path').length,
        width: Math.round(r.width),
        height: Math.round(r.height),
        className: String(el.className?.baseVal || el.getAttribute('class') || ''),
      };
    });

    const keyframes = [];
    try {
      for (const sheet of document.styleSheets) {
        let rules;
        try { rules = [...sheet.cssRules]; } catch { continue; }
        for (const rule of rules) {
          if (rule.type === CSSRule.KEYFRAMES_RULE) keyframes.push(rule.name);
        }
      }
    } catch { /* ignore */ }

    return {
      libraries,
      scriptHints: scriptSrcs.filter((s) => /gsap|framer|motion|aos|scrollmagic|lottie|swiper|lenis|rive|splittext|three|spline|ogl|pixi|curtains|anime|barba|swup|theatre/i.test(s)),
      scrollTriggers,
      canvases,
      inlineSvgs: svgs,
      cssKeyframeNames: [...new Set(keyframes)].slice(0, 80),
    };
  });

  // Merge bundled libraries detected statically (crucial for Next.js/Nuxt/Vite/Framer)
  if (bundleAnalysis?.libraries?.length) {
    const existing = new Set(motion.libraries.map((l) => l.lib));
    for (const bl of bundleAnalysis.libraries) {
      if (!existing.has(bl.lib)) {
        motion.libraries.push(bl);
        existing.add(bl.lib);
      }
    }
  }

  const net = [...networkUrls];
  motion.riveNetworkUrls = net.filter((u) => /\.riv(\?|$)/i.test(u) || (/rive/i.test(u) && /\.(riv|wasm)(\?|$)/i.test(u)));
  motion.threeDNetworkUrls = net.filter((u) => /\.(glb|gltf|bin|splinecode|hdr|exr|ktx2|dds|basis|drc|obj|fbx|usdz|glsl|vert|frag|wgsl)(\?|$)/i.test(u));
  motion.lottieNetworkUrls = net.filter((u) => /\.lottie(\?|$)/i.test(u) || (/lottie|bodymovin/i.test(u) && /\.json(\?|$)/i.test(u)));
  motion.shaderCount = shaderIndex?.shaderCount ?? 0;
  motion.customShaderCount = shaderIndex?.customShaderCount ?? 0;
  motion.webglContexts = shaderIndex?.contexts ?? [];
  motion.bundledSnippetCount = bundleAnalysis?.snippets?.length ?? 0;

  await fs.writeFile(`${outDir}/motion.json`, JSON.stringify(motion, null, 2));
  return motion;
}

export async function captureSectionStyles(page, outDir, sectionsIndex) {
  await fs.mkdir(`${outDir}/sections`, { recursive: true });
  const payload = await page.evaluate((sectionCount) => {
    const pick = (el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const bgImage = s.backgroundImage && s.backgroundImage !== 'none' ? s.backgroundImage : null;
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        className: String(el.className?.baseVal || el.className || '').slice(0, 240),
        text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        box: {
          x: Math.round(r.x),
          y: Math.round(r.y),
          w: Math.round(r.width),
          h: Math.round(r.height),
        },
        styles: {
          display: s.display,
          flexDirection: s.flexDirection,
          flexWrap: s.flexWrap,
          justifyContent: s.justifyContent,
          alignItems: s.alignItems,
          gridTemplateColumns: s.gridTemplateColumns,
          gap: s.gap,
          padding: s.padding,
          margin: s.margin,
          fontFamily: s.fontFamily.split(',')[0].replace(/['"]/g, '').trim(),
          fontSize: s.fontSize,
          fontWeight: s.fontWeight,
          lineHeight: s.lineHeight,
          letterSpacing: s.letterSpacing,
          textTransform: s.textTransform,
          color: s.color,
          backgroundColor: s.backgroundColor,
          backgroundImage: bgImage,
          backgroundSize: bgImage ? s.backgroundSize : undefined,
          objectFit: s.objectFit !== 'fill' ? s.objectFit : undefined,
          borderRadius: s.borderRadius,
          border: s.border,
          boxShadow: s.boxShadow !== 'none' ? s.boxShadow : undefined,
          position: s.position,
          top: s.position !== 'static' ? s.top : undefined,
          zIndex: s.zIndex !== 'auto' ? s.zIndex : undefined,
          overflow: s.overflow,
          transform: s.transform !== 'none' ? s.transform : undefined,
          opacity: s.opacity,
        },
      };
    };

    const interesting = (el) => {
      const tag = el.tagName;
      if (/^(H1|H2|H3|H4|BUTTON|A|NAV|HEADER|FOOTER|FORM|ARTICLE|IMG|VIDEO|CANVAS|SVG|PICTURE|SPLINE-VIEWER)$/.test(tag)) return true;
      const cls = String(el.className || '');
      return /card|bento|hero|cta|btn|nav|footer|header|stack|grain|swiper|slide|program|step|halo|dot|ring/i.test(cls);
    };

    const out = [];
    for (let i = 0; i < sectionCount; i++) {
      const root = document.querySelector(`[data-extract-id="${i}"]`);
      if (!root) {
        out.push({ extractId: i, missing: true, nodes: [] });
        continue;
      }
      const nodes = [pick(root)];
      const kids = [...root.querySelectorAll('*')];
      for (const el of kids) {
        if (nodes.length >= 36) break;
        if (!interesting(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 && r.height < 2) continue;
        nodes.push(pick(el));
      }
      out.push({
        extractId: i,
        heading: (root.querySelector('h1,h2,h3')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
        nodes,
      });
    }
    return out;
  }, sectionsIndex.length);

  for (const block of payload) {
    const section = sectionsIndex[block.extractId];
    if (!section) continue;
    const stylesFile = section.file.replace(/\.html$/i, '.styles.json');
    await fs.writeFile(`${outDir}/${stylesFile}`, JSON.stringify(block, null, 2));
    section.stylesFile = stylesFile;
    section.heading = block.heading || section.sectionType;
    section.nodeCount = block.nodes?.length || 0;
  }
  return payload;
}

export async function captureSectionScreenshots(page, outDir, viewportName, sectionsIndex) {
  const dir = path.join(outDir, 'screenshots', viewportName);
  await fs.mkdir(dir, { recursive: true });
  const results = [];
  for (const section of sectionsIndex) {
    const id = String(section.order);
    const handle = await page.$(`[data-extract-id="${id}"]`);
    if (!handle) {
      results.push({ order: section.order, error: 'not in DOM' });
      continue;
    }
    const slug = (section.file || `section-${id}`).replace(/^sections\//, '').replace(/\.html$/i, '');
    const file = `${String(section.order).padStart(2, '0')}-${slug}.png`;
    try {
      await handle.scrollIntoViewIfNeeded();
      await page.waitForTimeout(80);
      const box = await handle.boundingBox();
      const shotPath = path.join(dir, file);
      if (box && box.height > 4200) {
        await page.screenshot({
          path: shotPath,
          animations: 'disabled',
          clip: {
            x: Math.max(0, box.x),
            y: Math.max(0, box.y),
            width: Math.max(1, box.width),
            height: 4200,
          },
        });
      } else {
        await handle.screenshot({
          path: shotPath,
          animations: 'disabled',
          timeout: 8000,
        });
      }
      const rel = `screenshots/${viewportName}/${file}`;
      section[`screenshot${viewportName[0].toUpperCase()}${viewportName.slice(1)}`] = rel;
      results.push({ order: section.order, file: rel });
    } catch (err) {
      results.push({ order: section.order, error: err.message });
    }
  }
  try {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);
    await page.screenshot({
      path: path.join(dir, '00-first-screen.png'),
      animations: 'disabled',
    });
  } catch { /* skip */ }
  return results;
}

export async function captureChromeBehavior(page, outDir, viewportName) {
  const snapshot = async (label) => page.evaluate((name) => {
    const el = document.querySelector('header, [role="banner"], nav');
    if (!el) return { label: name, missing: true };
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      label: name,
      selector: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}`,
      className: String(el.className || '').slice(0, 240),
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      position: s.position,
      top: s.top,
      transform: s.transform,
      opacity: s.opacity,
      backgroundColor: s.backgroundColor,
      backdropFilter: s.backdropFilter || s.webkitBackdropFilter || null,
      height: s.height,
      zIndex: s.zIndex,
    };
  }, label);

  const atTop = await snapshot('atTop');
  await page.evaluate(() => window.scrollTo(0, 900));
  await page.waitForTimeout(450);
  const scrolledDown = await snapshot('scrolledDown');
  await page.evaluate(() => window.scrollTo(0, 400));
  await page.waitForTimeout(350);
  const scrolledUp = await snapshot('scrolledUp');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);

  let menu = null;
  if (viewportName === 'mobile') {
    try {
      const toggle = page.locator('[data-header-menu-toggle], [data-menu-toggle], [class*="menu-toggle"], [class*="hamburger"], button[aria-label*="menu" i]').first();
      if (await toggle.count()) {
        await toggle.click({ timeout: 800 });
        await page.waitForTimeout(500);
        menu = await page.evaluate(() => {
          const overlay = document.querySelector('[class*="menu" i][class*="open" i], [aria-expanded="true"], nav[data-open], [class*="drawer" i], [class*="overlay" i]');
          const el = overlay || document.querySelector('header nav, nav');
          if (!el) return { opened: true, overlay: false };
          const s = getComputedStyle(el);
          return {
            opened: true,
            overlay: true,
            className: String(el.className || '').slice(0, 240),
            display: s.display,
            transform: s.transform,
            opacity: s.opacity,
            position: s.position,
            height: s.height,
          };
        });
        await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(200);
      }
    } catch {
      menu = { opened: false, error: 'toggle failed' };
    }
  }

  const result = { viewport: viewportName, header: { atTop, scrolledDown, scrolledUp }, menu };
  await fs.writeFile(`${outDir}/chrome-behavior-${viewportName}.json`, JSON.stringify(result, null, 2));
  return result;
}

export async function captureInlineSvgs(page, outDir) {
  const dir = path.join(outDir, 'assets', 'icons');
  await fs.mkdir(dir, { recursive: true });
  const svgs = await page.evaluate(() =>
    [...document.querySelectorAll('[data-extract-svg]')].slice(0, 40).map((el) => ({
      index: el.getAttribute('data-extract-svg'),
      markup: el.outerHTML,
    }))
  );
  const written = [];
  for (const svg of svgs) {
    if (!svg.markup || svg.markup.length < 80) continue;
    const file = `inline-${svg.index}.svg`;
    await fs.writeFile(path.join(dir, file), svg.markup);
    written.push(`assets/icons/${file}`);
  }
  return written;
}

export async function captureCanvases(page, outDir) {
  const dir = path.join(outDir, 'screenshots', 'canvas');
  await fs.mkdir(dir, { recursive: true });
  const count = await page.locator('canvas[data-extract-canvas]').count();
  const written = [];
  for (let i = 0; i < count; i++) {
    const handle = page.locator(`canvas[data-extract-canvas="${i}"]`);
    try {
      const file = `canvas-${i}.png`;
      await handle.screenshot({ path: path.join(dir, file), animations: 'disabled', timeout: 5000 });
      written.push(`screenshots/canvas/${file}`);
    } catch { /* skip empty/offscreen canvas */ }
  }
  return written;
}

export async function collectComputedBackgroundUrls(page) {
  return page.evaluate(() => {
    const urls = [];
    const walk = (el) => {
      if (!el) return;
      const bg = getComputedStyle(el).backgroundImage;
      if (bg && bg !== 'none') {
        const local = /url\(["']?([^"')]+)["']?\)/gi;
        let m;
        while ((m = local.exec(bg))) {
          urls.push({
            url: m[1],
            selector: el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).trim().split(/\s+/).slice(0, 2).join('.') : ''),
          });
        }
      }
      if (el.shadowRoot) {
        for (const child of el.shadowRoot.children || []) walk(child);
      }
      for (const child of el.children || []) walk(child);
    };
    walk(document.body);
    return urls;
  });
}


export async function captureStackingMap(page, outDir) {
  const layers = await page.evaluate(() => {
    const sel = (el) => {
      if (!el || el.nodeType !== 1) return null;
      const id = el.id ? `#${el.id}` : '';
      const cls = el.classList?.length ? '.' + [...el.classList].slice(0, 3).join('.') : '';
      return `${el.tagName.toLowerCase()}${id}${cls}`;
    };
    const isStackingContext = (cs) => {
      if (cs.position !== 'static' && cs.zIndex !== 'auto') return true;
      if (parseFloat(cs.opacity) < 1) return true;
      if (cs.transform && cs.transform !== 'none') return true;
      if (cs.filter && cs.filter !== 'none') return true;
      if (cs.backdropFilter && cs.backdropFilter !== 'none') return true;
      if (cs.clipPath && cs.clipPath !== 'none') return true;
      if (cs.isolation === 'isolate') return true;
      if (cs.mixBlendMode && cs.mixBlendMode !== 'normal') return true;
      if (cs.contain && /layout|paint|strict|content/.test(cs.contain)) return true;
      return false;
    };
    const findParentContext = (el) => {
      let cur = el.parentElement;
      while (cur && cur !== document.documentElement) {
        const pcs = getComputedStyle(cur);
        if (isStackingContext(pcs)) {
          return { selector: sel(cur), position: pcs.position, zIndex: pcs.zIndex };
        }
        cur = cur.parentElement;
      }
      return { selector: 'html', position: 'static', zIndex: 'auto' };
    };

    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none') continue;
      const pos = cs.position;
      const zNum = cs.zIndex === 'auto' ? null : parseInt(cs.zIndex, 10);
      if (pos !== 'fixed' && pos !== 'sticky' && !(zNum !== null && zNum > 0)) continue;
      const r = el.getBoundingClientRect();
      out.push({
        selector: sel(el),
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        position: pos,
        zIndex: zNum !== null ? zNum : cs.zIndex,
        opacity: cs.opacity,
        background: cs.backgroundColor,
        clipPath: cs.clipPath !== 'none' ? cs.clipPath : null,
        mixBlendMode: cs.mixBlendMode !== 'normal' ? cs.mixBlendMode : null,
        pointerEvents: cs.pointerEvents,
        createsStackingContext: isStackingContext(cs),
        parentStackingContext: findParentContext(el),
        rect: {
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
        },
      });
    }
    out.sort((a, b) => {
      const za = typeof a.zIndex === 'number' ? a.zIndex : -1;
      const zb = typeof b.zIndex === 'number' ? b.zIndex : -1;
      return zb - za;
    });
    return out.slice(0, 120);
  });

  const payload = { count: layers.length, layers };
  await fs.writeFile(`${outDir}/stacking-map.json`, JSON.stringify(payload, null, 2));
  return payload;
}

export async function captureTransitions(browser, targetUrl, outDir, {
  viewport = { width: 1440, height: 900 },
  createContextFn,
  waitForPreloaderFn,
  gotoOptions = { waitUntil: 'domcontentloaded', timeout: 120000 },
} = {}) {
  const transDir = path.join(outDir, 'transitions');
  await fs.mkdir(transDir, { recursive: true });
  const ctx = createContextFn
    ? await createContextFn(browser, { viewport })
    : await browser.newContext({ viewport });
  const frames = [];
  try {
    const pg = await ctx.newPage();
    await pg.goto(targetUrl, gotoOptions);

    // Mid-load captures (0.5s and 1.5s)
    for (const ms of [500, 1500]) {
      await pg.waitForTimeout(ms === 500 ? 500 : 1000);
      const file = `transitions/load-${ms}ms.png`;
      await pg.screenshot({ path: path.join(outDir, file) });
      frames.push({ phase: 'load', delayMs: ms, file });
    }

    if (waitForPreloaderFn) {
      await waitForPreloaderFn(pg).catch(() => {});
    } else {
      await pg.waitForTimeout(1500);
    }

    // Hero-exit scroll captures in 10% vh steps from 0.5vh to 1.5vh
    const vh = await pg.evaluate(() => window.innerHeight || 900);
    for (let pct = 50; pct <= 150; pct += 10) {
      const y = Math.round((pct / 100) * vh);
      await pg.evaluate((yy) => window.scrollTo(0, yy), y);
      await pg.waitForTimeout(220);
      const label = String(pct).padStart(3, '0');
      const file = `transitions/scroll-${label}vh.png`;
      await pg.screenshot({ path: path.join(outDir, file) });
      frames.push({ phase: 'hero-exit', vhPercent: pct, scrollY: y, file });
    }
  } finally {
    await ctx.close().catch(() => {});
  }

  const index = { url: targetUrl, viewport, frameCount: frames.length, frames };
  await fs.writeFile(path.join(transDir, 'transitions-index.json'), JSON.stringify(index, null, 2));
  return index;
}

export async function writeInspoIndex({
  outDir,
  pageMeta,
  sectionsIndex,
  typography,
  palette,
  motion,
  computedVarCount,
  shaderIndex = null,
  bundleAnalysis = null,
  stackingMap = null,
  fontsManifest = null,
  transitionsIndex = null,
}) {
  const sections = sectionsIndex.map((s) => ({
    order: s.order,
    role: guessRole(s),
    heading: s.heading || s.sectionType,
    id: s.id,
    file: s.file,
    stylesFile: s.stylesFile || s.file.replace(/\.html$/i, '.styles.json'),
    screenshotDesktop: s.screenshotDesktop || null,
    screenshotMobile: s.screenshotMobile || null,
    htmlLength: s.htmlLength,
    hydrated: s.hydrated,
  }));

  const index = {
    url: pageMeta?.url,
    title: pageMeta?.title,
    extractedAt: pageMeta?.extractedAt,
    howToUse: [
      'Read this file and inspo-index.md first.',
      'Open the section screenshot, then sections/*.styles.json for measurements.',
      'Use css-variables-computed.json (resolved values), not DevTools copies of Webflow tokens.',
      'Use typography.json for the type scale; do not guess sizes from styles.css.',
      'Use motion.json + motion-code.md for bundled GSAP/Lenis/Three/Spline timelines and easings.',
      'Use shaders/shaders-index.json + assets/3d/ for WebGL/WebGPU shaders and 3D models.',
      'Use chrome-behavior-*.json for nav hide-on-scroll and hamburger.',
      'Never ask the operator to paste DevTools CSS if these files exist.',
    ],
    sections,
    typeScalePreview: (typography || []).slice(0, 12),
    palettePreview: (palette || []).slice(0, 12),
    motionLibraries: motion?.libraries || [],
    riveNetworkUrls: motion?.riveNetworkUrls || [],
    threeDNetworkUrls: motion?.threeDNetworkUrls || [],
    lottieNetworkUrls: motion?.lottieNetworkUrls || [],
    shaderCount: shaderIndex?.shaderCount ?? 0,
    customShaderCount: shaderIndex?.customShaderCount ?? 0,
    bundledSnippetCount: bundleAnalysis?.snippets?.length ?? 0,
    computedVarCount: computedVarCount || 0,
    stackingLayerCount: stackingMap?.count ?? 0,
    fontFaceCount: fontsManifest?.length ?? 0,
    transitionFrameCount: transitionsIndex?.frameCount ?? 0,
  };
  await fs.writeFile(`${outDir}/inspo-index.json`, JSON.stringify(index, null, 2));

  const md = [
    `# Inspiration index`,
    '',
    pageMeta?.url ? `Source: \`${pageMeta.url}\`` : '',
    pageMeta?.title ? `Title: ${pageMeta.title}` : '',
    '',
    '**Agent rule:** use this extract as the source of truth. Do not ask the operator to paste DevTools CSS, HTML, or computed styles.',
    '',
    '## Where to look',
    '',
    '| Need | File |',
    '|---|---|',
    '| Section screenshot | `screenshots/desktop/*.png` / `screenshots/mobile/*.png` |',
    '| Measurements (type, color, padding, card size) | `sections/*.styles.json` |',
    '| Type scale | `typography.json` |',
    '| Palette | `palette.json` |',
    '| Resolved CSS variables | `css-variables-computed.json` |',
    '| Bundled motion & 3D code (GSAP/Lenis/Three/Spline) | `motion-code.md`, `motion-code.json` |',
    '| WebGL / WebGPU shaders & uniforms | `shaders/shaders-index.json`, `shaders/*.vert/.frag/.wgsl` |',
    '| 3D models / HDRI / KTX2 / Spline / Lottie / Rive | `assets/3d/`, `assets/lottie/`, `assets/rive/` |',
    '| Motion summary & canvas shots | `motion.json`, `screenshots/canvas/` |',
    '| Nav hide-on-scroll / hamburger | `chrome-behavior-desktop.json`, `chrome-behavior-mobile.json` |',
    '| Stacking & z-index layers | `stacking-map.json` |',
    '| `@font-face` manifest & local `.woff2` | `fonts-manifest.json`, `assets/fonts/` |',
    '| Mid-load & hero-exit transitions (`--transitions`) | `transitions/transitions-index.json`, `transitions/*.png` |',
    '| Hashed class → section | table below, then the matching `.html` |',
    '',
    '## Sections',
    '',
    '| # | Role | Heading | HTML | Styles | Desktop shot |',
    '|---|---|---|---|---|---|',
    ...sections.map((s) =>
      `| ${s.order} | ${s.role} | ${String(s.heading || '').replace(/\|/g, ' ')} | \`${s.file}\` | \`${s.stylesFile}\` | ${s.screenshotDesktop ? `\`${s.screenshotDesktop}\`` : '—'} |`
    ),
    '',
    '## Type scale (most used)',
    '',
    ...(typography || []).slice(0, 16).map((t) =>
      `- **${t.fontSize} / ${t.fontWeight}** ${t.fontFamily} · lh ${t.lineHeight} · ×${t.count} · e.g. “${(t.sample || '').replace(/\|/g, ' ')}”`
    ),
    '',
    '## Motion & 3D',
    '',
    `- Libraries: ${(motion?.libraries || []).map((l) => `${l.lib}${l.source === 'bundle' ? ' (bundled)' : ''}`).join(', ') || 'none detected'}`,
    `- Bundled motion/3D snippets: ${bundleAnalysis?.snippets?.length ?? 0} (\`motion-code.md\`)`,
    `- ScrollTriggers: ${motion?.scrollTriggers?.length ?? 0}`,
    `- Canvases: ${motion?.canvases?.length ?? 0} (WebGL/WebGPU contexts: ${shaderIndex?.contexts?.length ?? 0})`,
    `- Captured shaders: ${shaderIndex?.shaderCount ?? 0} (${shaderIndex?.customShaderCount ?? 0} custom) (\`shaders/shaders-index.json\`)`,
    `- 3D asset URLs: ${(motion?.threeDNetworkUrls || []).length} · Lottie URLs: ${(motion?.lottieNetworkUrls || []).length} · Rive URLs: ${(motion?.riveNetworkUrls || []).length}`,
    `- Inline SVGs: ${motion?.inlineSvgs?.length ?? 0}`,
    '',
  ].filter((line) => line !== undefined);

  await fs.writeFile(`${outDir}/inspo-index.md`, md.join('\n'));
  return index;
}

export { guessRole, compactFont };
