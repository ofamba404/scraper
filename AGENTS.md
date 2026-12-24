# Site clone — agent rules

Portable playbook for high-fidelity static clones. Pair this file with `/scraper/docs/` for the full pipeline.

## Folder structure — read this first

| Folder | Role | Editable? |
|--------|------|-----------|
| `/extracted/` | Raw Playwright scrape output. Reference only — like a photo you paint from, not the canvas. | **Never edit** |
| `/specs/` | One `.spec.md` per section (Phase 3). Source of truth for colors, spacing, fonts, breakpoints, interactions. | Yes |
| `/clone/` | The deployable website. Vanilla HTML/CSS/JS. What you open in a browser and ship. | Yes |
| `/scraper/` | Reusable toolkit: extract, validate, spec drafts, assemble helpers. Website-agnostic. | Yes (improve the kit) |
| `/site.config.json` | Per-project hooks: URL map, crawl rules, section selectors, verify URLs. Copy from `scraper/templates/site.config.example.json`. | Yes |

## Pipeline (do not skip phases)

```
1. EXTRACT  →  scraper/tools/extract-page.mjs or crawl-site.mjs  →  /extracted/
2. VALIDATE →  scraper/tools/validate-extraction.mjs               →  fix gaps before building
3. SPEC     →  scraper/tools/generate-spec-draft.mjs + manual edit →  /specs/
4. BUILD    →  hand-write /clone/sections, css, js from specs
5. ASSEMBLE →  scripts/assemble-*.mjs (use scraper/lib/assemble-page.mjs)
6. VERIFY   →  scraper/tools/verify.spec.js + targeted Playwright probes
```

**Using a scrape as inspiration (not a 1:1 clone):** Homespital/Tia/Maven showed that `styles.css` + `computed-tokens.json` are not enough. Agents asked the operator to paste DevTools CSS for footers, bento cards, CTAs, nav hide-on-scroll, and Rive heroes. After extract, **read `extracted/pages/<slug>/inspo-index.md` first**. Then section screenshots, `sections/*.styles.json`, `typography.json`, `css-variables-computed.json`, `motion.json`, and `chrome-behavior-*.json`. Do not ask for a DevTools paste if those files exist.

**Higher fidelity next time:** always run validate + dual-viewport extraction before writing specs. Empty section shells and missing `interactions-mobile.json` are the top causes of wrong mobile behavior and layout drift.

## Output format (inside `/clone/` only)

- Vanilla HTML/CSS/JS. No React, Vue, Next.js, build step, or bundler.
- No Tailwind in the clone — write plain CSS using values from specs.
- **Animation libraries:** use only when hand-rolling is impractical (scroll-scrubbing, pinning, physics springs, staggered timelines). Load GSAP (+ plugins) or Motion's vanilla build (`motion` from motion.dev, **not** `framer-motion`) via `<script>` tag or vendored files in `/clone/vendor/`. No npm install in `/clone/`.
- **Simple effects:** IntersectionObserver + CSS transitions/classes. Do not reach for a library for basic reveal-on-scroll or hover.

## Mobile behavior (non-negotiable)

Compare `/extracted/interactions-desktop.json` and `/extracted/interactions-mobile.json` for each section.

If behavior differs (hover on desktop vs tap/scroll on mobile), implement **both**, gated by:

```js
window.matchMedia('(hover: hover)').matches
```

or the relevant breakpoint from the spec. Never ship desktop-only interactions and assume they degrade.

**Product pages:** mobile PDP extraction uses scroll-only sweeps (taps navigate away). Manually test tap targets on a real device or mobile emulator.

## File structure inside `/clone/`

```
clone/
  index.html              ← assembled (do not hand-edit; regenerate)
  sections/
    layout/               ← header, footer, cart, modals, global banner
    home/                 ← homepage sections
    collections/          ← collection-specific fragments
    product/              ← PDP sections
  css/
    global.css            ← resets + theme tokens from css-variables.json
    layout/  home/  collections/  product/
  js/
    shared/               ← cart, dom-utils, scroll-lock, catalogs
    layout/  home/  collections/  product/
  assets/images|icons|fonts|video/  ← copy only files the section uses
  vendor/                 ← GSAP, Swiper, etc. if needed
  data/                   ← JSON catalogs, upsells (if applicable)
```

Section fragments use `../../assets/` paths. Assemble scripts rewrite to `assets/` or `../assets/` based on page depth.

## Accuracy

- Use **exact** values from the relevant `/specs/*.spec.md` (colors, spacing, font stacks, breakpoints). Never approximate.
- Semantic class names (`.hero__title`, `.cart-drawer__line-item`). Never port hashed or generated class names (`css-1x2y3z`, Tailwind utility soup) verbatim.
- Copy assets using `localPath` from `asset-manifest.json`. Do not copy all of `/extracted/assets/` wholesale.
- When specs have `<!-- CHECK: ... -->`, resolve before marking the section done.

## Extraction fidelity checklist

Before Phase 3, confirm:

- [ ] `validate-extraction.mjs` passes (or warnings are understood)
- [ ] All sections in `sections-index.json` show `hydrated: true`
- [ ] Both `interactions-desktop.json` and `interactions-mobile.json` exist
- [ ] `inspo-index.md` exists — **read it before asking the operator for CSS**
- [ ] `css-variables-computed.json` captured resolved `:root` tokens (not Webflow UUID names)
- [ ] `typography.json` has a type scale; `motion.json` lists GSAP / Rive / Lenis if the live site uses them
- [ ] `chrome-behavior-desktop.json` shows header at top vs scrolled (hide-on-scroll)
- [ ] Section screenshots exist under `screenshots/desktop/` and `screenshots/mobile/`
- [ ] `libraries.json` lists animation libs actually used
- [ ] Popups/modals dismissed without navigation drift (check `page-metadata.json` URL)
- [ ] Theme JS in `/extracted/scripts/` inspected for behavior not visible in DOM snapshots

## Assembly & links

- Configure `site.config.json` → `clone.pathMap` and `clone.builtProducts` before assembling.
- Unbuilt product links should become `#` until that PDP exists — update the map as you add pages.
- Serve `/clone/` as the site root (Live Server) or use a root `index.html` redirect.
- After editing section fragments: `npm run assemble:all` (or per-page assemble script).

## Code quality

- Comment non-obvious logic: GSAP/Motion setup, IntersectionObserver, cart state, filter panels.
- Every file should be readable by someone unfamiliar with the project.
- Match existing naming and patterns when extending a clone.

## Common pitfalls (learned)

| Problem | Prevention |
|---------|------------|
| Empty section shells after scrape | Re-run extract; increase hydration wait; inspect theme JS |
| `networkidle` never fires | Use `waitUntil: 'load'` + scroll + hydration wait (already in extract-page) |
| Geofencing/cookie modal navigates away | Dismiss with **close** button, not "Confirm" (may redirect to `/`) |
| Mobile PDP extract navigates away | Expect scroll-only mobile sweep; manually spec tap behaviors |
| Wrong asset file type (.js saved as image) | Check `validate-extraction` warnings; re-download or rename |
| Live Server serves repo root, links break | Set `liveServer.settings.root` to `/clone` or use relative links |
| Long Windows paths fail in git | `git config --local core.longpaths true` in deploy repo |
| GitHub push blocked by email privacy | Use `username@users.noreply.github.com` as commit email |

## Deploy

The `/clone/` folder is self-contained. Copy or push it alone for deployment (see `allbirds-clone` pattern). `/extracted/`, `/specs/`, and `/scraper/` are dev-time only.
