/**
 * Init script: logs every Web Animation / CSS animation / CSS transition seen
 * (sampled each frame), tagged with the current segment set by __motionMark().
 * rAF/GSAP-driven motion that does not use WAAPI will not appear: use the frames.
 */
export const MOTION_SAMPLER = `(() => {
  if (window.__motionLog) return;
  const log = []; const seen = new WeakSet(); let seg = 'load'; let t0 = performance.now();
  window.__motionLog = log;
  window.__motionMark = (name) => { seg = name; t0 = performance.now(); };
  const selOf = (el) => {
    if (!el || !el.tagName) return '?';
    let s = el.tagName.toLowerCase();
    if (el.id) return s + '#' + el.id;
    if (el.classList && el.classList.length) s += '.' + [...el.classList].slice(0, 2).join('.');
    return s;
  };
  const tick = () => {
    try {
      for (const a of document.getAnimations()) {
        if (seen.has(a)) continue; seen.add(a);
        const eff = a.effect; const t = eff && eff.getTiming ? eff.getTiming() : {};
        let props = []; let kfEasing = '';
        try { const kf = eff.getKeyframes(); kfEasing = (kf[0] && kf[0].easing) || ''; props = [...new Set(kf.flatMap((k) => Object.keys(k)).filter((k) => !['offset','computedOffset','easing','composite'].includes(k)))]; } catch {}
        const kind = a.constructor && a.constructor.name;
        log.push({ segment: seg, atMs: Math.round(performance.now() - t0), kind,
          name: a.animationName || a.transitionProperty || a.id || '',
          target: selOf(eff && eff.target), pseudo: (eff && eff.pseudoElement) || '',
          durationMs: typeof t.duration === 'number' ? Math.round(t.duration) : t.duration,
          delayMs: Math.round(t.delay || 0), easing: (t.easing === 'linear' && kfEasing) ? kfEasing : t.easing, iterations: t.iterations, direction: t.direction,
          props: props.length ? props : (a.transitionProperty ? [a.transitionProperty] : []) });
        if (log.length > 4000) log.splice(0, 1000);
      }
    } catch {}
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;
