/**
 * Load-time page prep shared across extract-page, crawl-site, and companion tools.
 * Cookie / privacy dialogs, preloaders, and lazy-load scroll must never hang or navigate away.
 */

export async function closePopups(pg, { afterLoad = false, readOnly = false } = {}) {
  if (readOnly) return;

  const dismissOnce = async () => {
    await pg.evaluate(() => {
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const tryClick = (el) => {
        const target = el?.closest?.('button, a[role="button"], [role="button"]') || el;
        if (!target || !isVisible(target)) return false;
        try { target.click(); return true; } catch { return false; }
      };
      const modalRoot = (el) =>
        el?.closest?.(
          '[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="popup" i], [class*="overlay" i], [class*="dialog" i], [id*="onetrust" i], [class*="osano" i], .cookie-consent, [data-testid="geofencing-modal"], [data-section-type="geofencing"]'
        );

      const geoModal = document.querySelector('[data-testid="geofencing-modal"], [data-section-type="geofencing"]');
      if (geoModal && isVisible(geoModal)) {
        // Confirm redirects to the site root; dismiss with the close control instead.
        const closeBtn = geoModal.querySelector('button .sr-only')?.closest('button')
          || geoModal.querySelector('button[aria-label*="close" i]');
        if (closeBtn) tryClick(closeBtn);
      }

      // CCPA / "Your Privacy Choices" (Osano, OneTrust) — close the dialog, never
      // click the footer link that opens it, and never Confirm (navigates away).
      const privacyHead = [...document.querySelectorAll('h1, h2, h3, [class*="title" i]')].find((h) =>
        /your privacy choices/i.test(h.textContent || '')
      );
      if (privacyHead) {
        const dlg = modalRoot(privacyHead) || privacyHead.closest('div');
        const close = dlg?.querySelector(
          '[aria-label*="close" i], button.osano-cm-dialog__close, .osano-cm-close, .osano-cm-window__close'
        );
        if (close) tryClick(close);
      }

      const CLOSE_SELECTORS = [
        '[aria-label="Close"]', '[aria-label="close"]',
        'button[class*="close" i]',
        '[class*="modal" i] [class*="close" i]',
        '[class*="Modal" i] [class*="close" i]',
        '.osano-cm-dialog__close', '.osano-cm-window__close',
        '.close-button', '.modal-close',
        'button[data-testid*="close" i]',
        'svg[class*="close" i]',
      ];
      for (const sel of CLOSE_SELECTORS) {
        document.querySelectorAll(sel).forEach((el) => {
          if (modalRoot(el)) tryClick(el);
        });
      }

      const TEXT_MATCHES = ['accept all', 'accept', 'got it', 'i agree', 'allow all', 'ok', 'no thanks', 'no, thanks'];
      document.querySelectorAll('button, a[role="button"]').forEach((el) => {
        const root = modalRoot(el);
        if (!root) return;
        if (root.matches('[data-testid="geofencing-modal"], [data-section-type="geofencing"]')) return;
        const txt = (el.textContent || '').trim().toLowerCase();
        if (TEXT_MATCHES.includes(txt)) tryClick(el);
      });
    }).catch(() => {});

    const modalScopedSelectors = [
      '[role="dialog"] button:has-text("Accept All")',
      '[role="dialog"] button:has-text("Accept")',
      '[role="dialog"] button:has-text("I Agree")',
      '[role="dialog"] button:has-text("Got it")',
      '[aria-modal="true"] button:has-text("Accept All")',
      '[aria-modal="true"] button:has-text("Accept")',
      '[class*="modal" i]:not([data-testid="geofencing-modal"]) button:has-text("Accept All")',
      '[class*="modal" i]:not([data-testid="geofencing-modal"]) button:has-text("Accept")',
      '[class*="popup" i] button:has-text("Accept All")',
      '[class*="popup" i] button:has-text("Accept")',
      '[class*="osano" i] [aria-label*="close" i]',
      '.osano-cm-dialog__close',
      '#onetrust-accept-btn-handler',
      '.cc-btn',
      '.cookie-consent button',
    ];
    const selectors = [
      'button[aria-label="Close"]', 'button[aria-label="close"]',
      '[aria-label*="close" i]',
      '[class*="modal" i] [class*="close" i]',
      '[class*="popup" i] [class*="close" i]',
      '[class*="overlay" i] [class*="close" i]',
      '[class*="dialog" i] [class*="close" i]',
      'button[class*="dismiss" i]', '[id*="close" i]',
      '[data-testid="geofencing-modal"] button:has(.sr-only)',
      '[data-section-type="geofencing"] button:has(.sr-only)',
      'button:has-text("Allow all")', 'button:has-text("No thanks")',
      'a:has-text("No thanks")', 'button:has-text("No, thanks")',
      ...modalScopedSelectors,
    ];
    for (const frame of pg.frames()) {
      for (const sel of selectors) {
        try {
          const el = await frame.$(sel);
          if (el && await el.isVisible()) {
            await el.click({ timeout: 500 });
            await pg.waitForTimeout(300);
          }
        } catch { /* skip */ }
      }
    }
    try { await pg.keyboard.press('Escape'); } catch { /* skip */ }
    await pg.waitForTimeout(350);
  };

  if (afterLoad) {
    await pg.waitForTimeout(2000);
    await dismissOnce();
    await pg.waitForTimeout(800);
    await dismissOnce();
  } else {
    await dismissOnce();
  }
}

/**
 * Wait for fullscreen Awwwards preloaders / splash curtains to disappear so
 * first-screen and section screenshots capture the real hero instead of a black loader.
 */
export async function waitForPreloaderGone(pg, { timeoutMs = 8000 } = {}) {
  await pg.evaluate(async (timeout) => {
    const deadline = Date.now() + timeout;
    const isBlockingPreloader = () => {
      const candidates = document.querySelectorAll(
        '[class*="preloader" i], [id*="preloader" i], [class*="page-loader" i], [class*="site-loader" i], [data-preloader], [class*="splash-screen" i]'
      );
      for (const el of candidates) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.08 || cs.pointerEvents === 'none') {
          continue;
        }
        const r = el.getBoundingClientRect();
        if (r.width >= window.innerWidth * 0.85 && r.height >= window.innerHeight * 0.85) {
          return true;
        }
      }
      return false;
    };

    while (Date.now() < deadline && isBlockingPreloader()) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }, timeoutMs).catch(() => {});
}

/**
 * Scroll enough to hydrate lazy sections.
 * Hard-caps BOTH the MutationObserver settle wait (so continuous tickers/marquees/rAF loops
 * can never hang) and the scroll distance/duration (so infinite-scroll pages cannot hang).
 */
export async function scrollToLazyLoad(pg, { maxSettleMs = 4000, maxScrollMs = 18000 } = {}) {
  await pg.evaluate((maxMs) => new Promise((resolve) => {
    let settleTimer;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(settleTimer);
      clearTimeout(hardTimer);
      obs.disconnect();
      resolve();
    };
    const obs = new MutationObserver(() => {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(done, 800);
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true });
    settleTimer = setTimeout(done, 800);
    const hardTimer = setTimeout(done, maxMs);
  }), maxSettleMs);

  await pg.evaluate((maxMs) => new Promise((resolve) => {
    let total = 0;
    const step = Math.max(400, Math.round(window.innerHeight * 0.85));
    const cap = Math.min(document.body.scrollHeight, window.innerHeight * 14);
    const started = Date.now();
    const timer = setInterval(() => {
      window.scrollBy(0, step);
      total += step;
      if (total >= cap || Date.now() - started > maxMs) {
        clearInterval(timer);
        window.scrollTo(0, 0);
        resolve();
      }
    }, 120);
  }), maxScrollMs);
  await pg.waitForTimeout(500);
}
