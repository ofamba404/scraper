// verify.spec.js — npx playwright test verify.spec.js
//
// What this does, in plain terms: it takes a screenshot of a page and
// compares it pixel-by-pixel against a saved "reference" screenshot,
// flagging anything that differs by more than 2%.
//
// STEP 1 — create the reference (do this once, against the REAL site):
//   1. Temporarily set the url below to the real site's URL.
//   2. Run:  npx playwright test verify.spec.js --update-snapshots
//      This saves reference screenshots into a new
//      verify.spec.js-snapshots/ folder. No pass/fail yet — this run just
//      saves "what it should look like."
//
// STEP 2 — check your clone against it:
//   3. Change the url below to your local clone's URL (see the guide for
//      how to serve it locally).
//   4. Run:  npx playwright test verify.spec.js
//      Now it compares your clone's screenshot against the saved reference.
//
// WHERE TO LOOK AT RESULTS:
//   - Terminal output shows pass/fail per breakpoint immediately.
//   - For failures, run:  npx playwright show-report
//     Opens an HTML page in your browser with the reference image, your
//     clone's image, and a diff image (mismatched pixels highlighted red),
//     side by side.
import { test, expect } from '@playwright/test';

const breakpoints = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
];

for (const bp of breakpoints) {
  test(`homepage matches original — ${bp.name}`, async ({ page }) => {
    await page.setViewportSize(bp);
    await page.goto('http://localhost:5500'); // ← REPLACE: real site URL for step 1, your local clone's URL for step 2
    await expect(page).toHaveScreenshot(`baseline-${bp.name}.png`, {
      maxDiffPixelRatio: 0.02, // 2% tolerance for anti-aliasing/font rendering
      fullPage: true,
    });
  });
}
