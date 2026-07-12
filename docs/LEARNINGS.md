# Learnings — first clone (Allbirds)

Hard-won lessons to apply on every future clone.

## Extraction

### Hydration before snapshot
SPAs and Shopify sections mount into empty shells. `extract-page.mjs` waits until each `[data-section-type]` node has meaningful HTML (≥80 chars). If sections still show `hydrated: false`, do not spec/build from them — re-extract or read theme JS.

### Never use `networkidle`
Analytics, lazy images, and long-polling keep the network active. Use `waitUntil: 'load'` plus scroll + hydration waits.

### Popup dismissal can navigate away
Geofencing modals with a "Confirm" button may redirect to `/`. Always prefer close/dismiss controls. `assertExpectedPage()` throws if pathname drifts mid-extract.

### Product pages on mobile
Taps and swipes on PDPs often navigate to another URL or `about:blank`. Mobile interaction sweep is scroll-only for product paths. **Manually test** size selectors, accordions, and image galleries on mobile.

### Asset sniffing
Some CDN responses return HTML error pages or JS bundles with image extensions. `sniffAssetExt()` rejects HTML and unknown types. Watch `validate-extraction` warnings for `.js` files under `assets/images/`.

### Hidden UI must be revealed
Desktop: hover nav links to capture mega-menus. Mobile: open hamburger menu before snapshot. Cart drawer markup may only exist after interaction — consider dedicated probe scripts.

## Spec writing

### Auto-drafts are a starting point only
`generate-spec-draft.mjs` fills computed tokens and interaction summaries. You still need to:

- Pull `@media` rules from `styles.css`
- Map Tailwind utilities to real CSS
- Resolve `<!-- CHECK: -->` items
- Name assets human-readably

### Dual viewport is mandatory
Specs that only reference `interactions-desktop.json` produced wrong mobile layouts (filter bar overflow, gender toggle clipped). Always read both JSON files.

## Building

### Semantic classes, not utility soup
Porting `flex w-full text-xs font-medium uppercase` verbatim creates unmaintainable CSS. Translate to BEM: `.hero__eyebrow`, `.hero__title`.

### Link rewriting at assembly time
Keep production-style `href="/collections/mens"` in section fragments. `rewrite-clone-links.mjs` converts at assemble time based on `site.config.json`.

### Serve from `/clone/`
Live Server on the repo root breaks relative product links. Set `.vscode/settings.json`:

```json
{
  "liveServer.settings.root": "/clone",
  "liveServer.settings.port": 5500
}
```

### Animation library discipline
Swiper carousels and scroll-scrub hero animations need GSAP/Swiper. Simple fade-ins do not. Vendoring in `/clone/vendor/` avoids CDN dependency in production.

## Data-heavy pages

Collection grids and search need **catalog JSON** beyond DOM extraction. Pattern:

1. Probe live page or scrape grid once → `extracted/pages/*-live/`
2. Generate `clone/js/shared/*-catalog.js`
3. Fetch only images the grid uses → `clone/assets/images/`

Do not try to statically duplicate 200+ products from HTML alone.

## Cart / commerce UI

Cart drawers built in Vue often encode class names in minified render functions. When DOM snapshots are incomplete:

1. Download theme JS (`extracted/scripts/`)
2. Run layout string decoders (see site-specific scripts in parent project)
3. Build cart from decoded structure + live probing

Bot protection may block live probes — rely on extracted HTML + theme JS.

## Git / deploy

- Extracted data is large and regenerable — gitignore it
- Deploy repo should contain only `/clone/` (~180MB for Allbirds)
- Windows long paths: `git config --local core.longpaths true`
- GitHub email privacy: use `username@users.noreply.github.com`

## What to improve in tooling (future)

- [ ] Automated `@media` block extraction into specs
- [ ] Config-driven section selectors (not only Shopify)
- [ ] Generic catalog scraper from collection grid selectors
- [ ] Integrated visual verify in npm test
- [ ] Spec diff when re-extracting a page
