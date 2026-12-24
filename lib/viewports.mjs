/** Shared viewports for capture-motion and compare. */
export const VIEWPORTS = {
  'phone-390': { width: 390, height: 844, isMobile: true, hasTouch: true },
  'phone-384': { width: 384, height: 824, isMobile: true, hasTouch: true },
  'phone-360': { width: 360, height: 640, isMobile: true, hasTouch: true },
  'tablet-820': { width: 820, height: 1180, isMobile: true, hasTouch: true },
  'desktop-1440': { width: 1440, height: 900, isMobile: false, hasTouch: false },
};

export function pickViewports(list) {
  const names = list ? list.split(',').map((s) => s.trim()).filter(Boolean) : Object.keys(VIEWPORTS);
  return names.map((n) => {
    const m = /^(\d+)x(\d+)(m?)$/.exec(n); // custom: 412x915m (m = mobile)
    if (m) return [n, { width: +m[1], height: +m[2], isMobile: !!m[3], hasTouch: !!m[3] }];
    if (!VIEWPORTS[n]) throw new Error(`Unknown viewport ${n}. Known: ${Object.keys(VIEWPORTS).join(', ')} or WxH[m]`);
    return [n, VIEWPORTS[n]];
  });
}

export function contextOptions(vp) {
  const { width, height, isMobile, hasTouch } = vp;
  return { viewport: { width, height }, isMobile, hasTouch, deviceScaleFactor: 1 };
}

/** WebGL-safe launch args (swiftshader) so canvas/three.js sites render headless. */
export const GL_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

/** Minimal argv parser: positional + --key value / --flag. */
export function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) opt[k] = true;
      else { opt[k] = v; i++; }
    } else pos.push(a);
  }
  return { pos, opt };
}

/** In-page: find scrollable inner containers (not the document scroller). */
export function findScrollersInPage(minRatio = 0.25) {
  const out = [];
  const vw = innerWidth, vh = innerHeight;
  const root = document.scrollingElement;
  for (const el of document.querySelectorAll('body *')) {
    if (el === root) continue;
    const cs = getComputedStyle(el);
    if (!/(auto|scroll|overlay)/.test(cs.overflowY)) continue;
    if (el.scrollHeight - el.clientHeight < 80) continue;
    const r = el.getBoundingClientRect();
    if (r.width * r.height < vw * vh * minRatio || r.bottom <= 0 || r.top >= vh || cs.visibility === 'hidden') continue;
    let sel = el.tagName.toLowerCase();
    if (el.id) sel += `#${CSS.escape(el.id)}`;
    else if (el.classList.length) sel += '.' + [...el.classList].slice(0, 2).map((c) => CSS.escape(c)).join('.');
    const all = [...document.querySelectorAll(sel)];
    out.push({ sel, nth: all.indexOf(el), area: r.width * r.height, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
      cx: r.left + r.width / 2, cy: r.top + r.height / 2 });
  }
  return out.sort((a, b) => b.area - a.area);
}
