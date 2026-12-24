# Learnings — first clone (Allbirds)

Hard-won lessons to apply on every future clone.

## Extraction

### Hydration before snapshot
SPAs and Shopify sections mount into empty shells. `extract-page.mjs` waits until each `[data-section-type]` node has meaningful HTML (≥80 chars). If sections still show `hydrated: false`, do not spec/build from them — re-extract or read theme JS.

### Never use `networkidle`
Analytics, lazy images, and long-polling keep the network active. `extract-page.mjs` uses `waitUntil: 'domcontentloaded'` plus scroll and hydration waits. A `load` wait hung on pages that never fire it.

### Popup dismissal can navigate away
Geofencing modals with a "Confirm" button may redirect to `/`. Always prefer close/dismiss controls. `assertExpectedPage()` throws if pathname drifts mid-extract.

### Product / collection pages on mobile
Native `tap()` on product cards and nav `<a>` bypasses JS `preventDefault` and can unload the page to `about:blank`. The sweep now skips off-page links, aborts main-frame navigations, and taps in-page controls (buttons, summaries, hamburger, accordions). If a page still drifts, it falls back to scroll-only.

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

- [x] Config-driven section selectors (not only Shopify) — `site.config.json` `extraction.sectionRootSelector`
- [x] Agent-readable inspiration index (Homespital: Tia + Maven)
- [x] Resolved CSS variables (Webflow UUID / deleted-token dumps)
- [x] Type scale + per-section computed styles so operators do not paste DevTools CSS
- [x] Section screenshots desktop + mobile
- [x] Rive / Lenis / GSAP ScrollTrigger / canvas / inline SVG capture
- [x] Nav hide-on-scroll + hamburger chrome probes
- [x] Download CDN motion scripts, not only Shopify `/assets/`
- [ ] Automated `@media` block extraction into specs
- [ ] Generic catalog scraper from collection grid selectors
- [ ] Integrated visual verify in npm test
- [ ] Spec diff when re-extracting a page

## Homespital — inspiration scrape (Tia + Maven)

This toolkit started as an Allbirds **clone** pipeline. Homespital used it as an **inspiration** pipeline. That mismatch is why the operator had to keep pasting live-site CSS.

| What the operator had to do by hand | Why the old extract failed | What the kit does now |
|---|---|---|
| Paste 60–800KB DevTools `<style>` for Tia footer, Maven bento, CTA, programs carousel | `styles.css` is 0.3–2.4MB of hashed/Webflow CSS; agents could not find the component | `inspo-index.md` + `sections/*.styles.json` with computed type/color/padding/card size |
| “Use live Maven typography everywhere” | `computed-tokens.json` dumps 166 `font` shorthands with no scale | `typography.json` grouped by family/size/weight/line-height |
| “Observe the bento properly” / visual compare | No per-section screenshots; agent guessed from HTML | `screenshots/desktop/` and `screenshots/mobile/` |
| Paste CSS for the large image after bento (parallax) | Background images from *computed* `background-image` were not collected | `collectComputedBackgroundUrls` + section shots |
| Scrape Maven hero SVG/Rive paths; play `.riv` as video | `libraries.json` missed Rive/Lenis; `.riv` not an asset type; theme scripts skipped CDNs | `motion.json`, `.riv` downloads, canvas screenshots, inline SVG dumps, GSAP ScrollTrigger list |
| “Find how Maven did their nav” (hide-on-scroll, hamburger) | Interaction mutations are a raw dump, not chrome states | `chrome-behavior-desktop.json` / `chrome-behavior-mobile.json` |
| Webflow DevTools copy with `<deleted\|variable-uuid>` | `:root` regex kept nested `var(--x)` names, not computed values | `css-variables-computed.json` from `getComputedStyle(documentElement)` |
| Tia CSS modules (`emailCapture-module--container--hash`) | Class exists in HTML but not indexed to footer measurements | Section search table in `inspo-index.md` + node `className` in `.styles.json` |
| Empty `scripts-manifest.json` on Tia/Maven | Downloader only kept same-origin Shopify `/assets/` | Also downloads GSAP / SplitText / Lenis / Rive / Swiper from CDNs |

**Agent rule after a re-extract:** open `inspo-index.md` first. Do not ask the operator to paste markup.

## Paris Faces — Awwwards / custom-built sites

The Homespital rows above fixed Webflow and Shopify. They did not survive a Nuxt commerce site (TrueKind) or the same class of Awwwards page.

What happened: Job A exited 0 (sections, assets, an index). `captureMotion` only sees `window.gsap`, and the script downloader only keeps Shopify `/assets/` paths plus CDN urls with `gsap` in the name. A Nuxt bundle is `/_nuxt/*.js` and does not put GSAP on `window`, so the report said no motion libraries. The stylesheets were not saved either. Agents then redrew the page from screenshots. The operator pasted the computed CSS and the mobile DOM and said the tool was too blunt to copy a site like that.

`sections/*.styles.json` is the computed style of whatever viewport was open. It is not the mobile stylesheet. Hydrated section HTML already has split-text wrappers and inline transforms, so it is a bad file to retype.

What to do instead: `tools/fetch-structure.mjs` writes `ref/ssr.html`, every head stylesheet in order, and the root font size at 1440 and 390. Port from that. If `usable.md` says GSAP is not on window, grep `scripts.json` for the real timeline. Do not invent eases. A green Job A validate is not a usable extract for this class of site.

## New gaps

Read these before classifying. An entry here overrides an older sentence above when it names a file or a signal. Append with `tools/append-learning.mjs`. One block per new mechanical failure. Client taste does not belong here.

### 2026-10-22 — gate prints no sections
Missing: port-gate.mjs only queried section[id], and a CSS-module homepage has none
Fix: The gate now falls back to the hero, main sections, and the footer, and it records those boxes at scroll 0 after images have loaded.
Next: If the report lists only a footer, the selector missed the page. Do not call that a match.

### 2026-10-22 — root stayed 16px while the unit variable was 10px
Missing: html font-size set to the measured root. PORT.md said the host html size never matters once rem is converted
Fix: Inherited font and em still follow html. The procedure now sets html font-size to the measured root as well as the unit variable.
Next: Compare getComputedStyle(documentElement).fontSize at 1440 and 390. The unit variable is not that number.

### 2026-10-22 — fixed frame shows the photo ratio, or children share one origin
Missing: a media-box compare, and a child-transform sample after enter
Fix: Inline height auto beat the slot. Parallax scale made image rects look like a size miss. Cloud offsets lived in a bundle angle list while the section height matched.
Next: Compare the media box, not a scaled img. If several children share one CSS origin, sample their transforms. Equal section height is not those positions.

### 2026-10-22 — Next homepage animates but usable.md never mentions GSAP
Missing: the motion warning only fired for data-parallax, data-split, canvas, Rive, or Lottie in the HTML
Fix: fetch-structure now writes the grep-the-bundles line when Next or Nuxt is present and window.gsap is false
Next: If Signals include next or nuxt and window.gsap is no, open the chunks in scripts.json before trusting motion.json
