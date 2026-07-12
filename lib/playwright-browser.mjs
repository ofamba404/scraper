/**
 * Launch Playwright using the user's installed Chrome by default.
 * Avoids downloading Playwright's bundled Chromium.
 *
 * Override: set PLAYWRIGHT_CHANNEL=chromium and PLAYWRIGHT_BROWSERS_PATH if needed.
 */
import { chromium } from 'playwright';

export async function launchBrowser(options = {}) {
  const channel = process.env.PLAYWRIGHT_CHANNEL || 'chrome';
  return chromium.launch({ channel, ...options });
}
