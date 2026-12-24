# Workflow — scrape to deployable clone

## Phase 1: Extract

**Goal:** Capture hydrated DOM, styles, assets, and interaction signals at desktop + mobile viewports.

```bash
# Single page (fastest for iterating one section)
node scraper/tools/extract-page.mjs https://example.com/ ./extracted/pages/home

# Site crawl (sitemap + link discovery)
node scraper/tools/crawl-site.mjs https://example.com/ 15

# Explicit URL batch
node scraper/tools/extract-pages.mjs https://example.com/ https://example.com/about
```

**Outputs per page** (`extracted/pages/<slug>/`):

| File | Use in Phase 3/4 |
|------|------------------|
| `inspo-index.md` | **Read first** when adapting a live site (not cloning). Maps sections → screenshots + style files. |
| `sections/*.html` | DOM structure reference |
| `sections/*.styles.json` | Computed type, color, padding, card size for that section |
| `sections-index.json` | Section inventory + hydration status + screenshot paths |
| `styles.css` | Breakpoint rules, utility classes (often huge — prefer `.styles.json`) |
| `css-variables.json` | `:root` design tokens as authored |
| `css-variables-computed.json` | **Resolved** tokens (use this for Webflow) |
| `typography.json` | Type scale grouped by family/size/weight |
| `palette.json` | Unique computed colors |
| `motion.json` | GSAP / Rive / Lenis / canvas / ScrollTriggers |
| `chrome-behavior-desktop.json` | Header at top vs scrolled (hide-on-scroll) |
| `chrome-behavior-mobile.json` | Same + hamburger overlay |
| `screenshots/` | Per-section desktop/mobile + canvas frames |
| `computed-tokens.json` | Legacy element dump (prefer typography.json) |
| `asset-manifest.json` | Which assets to copy into `/clone/assets/` |
| `interactions-desktop.json` | Hover/scroll-driven UI |
| `interactions-mobile.json` | Tap/swipe-driven UI |
| `libraries.json` | GSAP, Swiper, Motion, Rive, Lenis detection |
| `scripts/*.js` | Theme + CDN motion bundles |
| `page-metadata.json` | Title, canonical, section counts |

**Timing:** ~60–120 seconds per page (two viewport passes).

## Phase 2: Validate

Do not skip this — it catches the issues that waste the most build time later.

```bash
node scraper/tools/validate-extraction.mjs extracted/pages/home
node scraper/tools/validate-extraction.mjs extracted/pages --all
```

Fix failures by re-extracting, adjusting `site.config.json` selectors, or manually inspecting theme JS.

## Phase 3: Spec

```bash
node scraper/tools/generate-spec-draft.mjs extracted/pages/home --out specs
```

Then **manually edit** each `specs/<section>.spec.md`:

- Resolve every `<!-- CHECK: -->` marker
- Add breakpoint CSS excerpts from `styles.css`
- Document interaction differences desktop vs mobile
- List exact assets with readable names (rename hashed files when copying to clone)

Specs are the contract between extraction and implementation. Agents should not guess values not in the spec.

## Phase 4: Build

Hand-write in `/clone/`:

1. `sections/<group>/<name>.html` — semantic markup
2. `css/<group>/<name>.css` — plain CSS from spec values
3. `js/<group>/<name>.js` — behavior from interaction JSON + manual testing

Copy assets selectively:

```bash
# Example: copy one image referenced in spec
cp extracted/pages/home/assets/images/img-12-abc123.jpg clone/assets/images/hero-mobile.jpg
```

Use `scraper/starters/clone/css/global.css` as a token baseline.

## Phase 5: Assemble

Create per-page assemble scripts (see `templates/assemble-page.example.mjs`) using `scraper/lib/assemble-page.mjs`.

```bash
npm run assemble:all
```

Update `site.config.json` → `clone.pathMap` as you add pages.

## Phase 6: Verify

### Visual regression

```bash
# 1. Baseline from live site (once)
# Edit verify.spec.js URL → production
npx playwright test scraper/tools/verify.spec.js --update-snapshots

# 2. Compare clone (serve /clone/ on port 5500)
# Edit verify.spec.js URL → http://127.0.0.1:5500
npx playwright test scraper/tools/verify.spec.js
```

### Manual checks

- Mobile + desktop at 390, 768, 1440 widths
- Cart/checkout flows (if applicable)
- Filter panels, modals, carousels
- Keyboard focus and aria states

## Phase 7: Deploy

`/clone/` is self-contained. Push only that folder if you want a clean deploy repo.
