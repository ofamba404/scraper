/**
 * Launch Playwright with zero-config cross-platform browser discovery and
 * anti-detection hardening (stealth init script, realistic UA, optional proxy).
 *
 * Discovery order:
 *   1. PLAYWRIGHT_EXECUTABLE_PATH (if set)
 *   2. PLAYWRIGHT_CHANNEL || 'chrome' (system Chrome via Playwright channel)
 *   3. Common system Chrome / Chromium binaries (/usr/bin/google-chrome, /usr/bin/chromium, macOS, Windows)
 *   4. Playwright's bundled Chromium (if installed)
 *
 * Overrides:
 *   PLAYWRIGHT_CHANNEL=chromium  — force a specific Playwright channel
 *   PLAYWRIGHT_EXECUTABLE_PATH   — force an explicit browser binary path
 *   HEADLESS=0                   — launch headed (useful for hard Cloudflare/Turnstile sites)
 *   STEALTH=0                    — disable stealth init script
 *   PROXY_URL=http://user:pass@host:port — route browser traffic through a proxy
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

export const REALISTIC_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

export const STEALTH_INIT_SCRIPT = `(() => {
  try {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  } catch {}
  try {
    if (!window.chrome) window.chrome = { runtime: {} };
  } catch {}
  try {
    Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
  } catch {}
  try {
    const origQuery = window.navigator.permissions?.query;
    if (origQuery) {
      window.navigator.permissions.query = (params) =>
        params?.name === 'notifications'
          ? Promise.resolve({ state: Notification.permission })
          : origQuery.call(window.navigator.permissions, params);
    }
  } catch {}
})();`;

const SYSTEM_BROWSER_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

function findSystemBrowser() {
  for (const p of SYSTEM_BROWSER_CANDIDATES) {
    try {
      if (fs.existsSync(p)) return p;
    } catch { /* skip */ }
  }
  return null;
}

export async function launchBrowser(options = {}) {
  const headless = process.env.HEADLESS === '0' ? false : (options.headless ?? true);
  const stealthEnabled = process.env.STEALTH !== '0';

  const baseArgs = [
    ...(stealthEnabled ? ['--disable-blink-features=AutomationControlled'] : []),
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
    ...(options.args || []),
  ];

  const proxy = options.proxy || (process.env.PROXY_URL ? { server: process.env.PROXY_URL } : undefined);
  const shared = {
    ...options,
    headless,
    args: [...new Set(baseArgs)],
    ...(proxy ? { proxy } : {}),
  };

  if (process.env.PLAYWRIGHT_EXECUTABLE_PATH) {
    return chromium.launch({ ...shared, executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH });
  }

  const channel = process.env.PLAYWRIGHT_CHANNEL || 'chrome';
  try {
    return await chromium.launch({ ...shared, channel });
  } catch (err) {
    const msg = String(err?.message || err);
    if (!/not found|doesn't exist|executable/i.test(msg)) throw err;

    const systemBin = findSystemBrowser();
    if (systemBin) {
      return chromium.launch({ ...shared, executablePath: systemBin });
    }
    return chromium.launch(shared);
  }
}

/**
 * Create a browser context with stealth script and clean User-Agent applied.
 */
export async function createStealthContext(browser, options = {}) {
  const stealthEnabled = process.env.STEALTH !== '0';
  const ctx = await browser.newContext({
    userAgent: options.userAgent || (options.isMobile ? undefined : REALISTIC_DESKTOP_UA),
    locale: options.locale || 'en-US',
    ...options,
  });
  if (stealthEnabled) {
    await ctx.addInitScript(STEALTH_INIT_SCRIPT);
  }
  return ctx;
}
