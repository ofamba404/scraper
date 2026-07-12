# Fidelity checklist

Use before calling a page or section "done."

## Extraction quality

- [ ] `validate-extraction.mjs` reports no errors
- [ ] All sections `hydrated: true` in `sections-index.json`
- [ ] `interactions-desktop.json` and `interactions-mobile.json` present
- [ ] `rawMutationCount > 0` for interactive pages (or documented why zero)
- [ ] `css-variables.json` has font/color/spacing tokens used on site
- [ ] `libraries.json` matches animation approach in clone
- [ ] No navigation drift during extract (`page-metadata.json` URL matches target)

## Spec completeness

- [ ] No unresolved `<!-- CHECK: -->` markers
- [ ] Colors/fonts/spacing cite computed values, not guesses
- [ ] Breakpoints documented with CSS excerpts
- [ ] Desktop vs mobile interactions described separately
- [ ] Assets listed with final `/clone/assets/` filenames

## Implementation

- [ ] Semantic BEM class names throughout
- [ ] `global.css` tokens match `css-variables.json`
- [ ] Hover behaviors gated with `matchMedia('(hover: hover)')`
- [ ] Only required assets copied (not entire `extracted/assets/`)
- [ ] Vendor libs loaded only where needed
- [ ] Comments on non-obvious animation/state logic

## Assembly & routing

- [ ] `site.config.json` pathMap covers all built pages
- [ ] `builtProducts` updated for each PDP
- [ ] Nested pages (`products/`) use correct `../` asset paths
- [ ] `npm run assemble:*` run after fragment edits

## Visual & interaction QA

- [ ] 390px — mobile layout, tap targets, no horizontal overflow
- [ ] 768px — tablet breakpoints
- [ ] 1440px — desktop layout, hover states
- [ ] Carousels swipe on mobile, arrow/hover on desktop
- [ ] Modals/drawers: focus trap, scroll lock, escape to close
- [ ] `verify.spec.js` within 2% pixel diff (or diff explained)

## Deploy readiness

- [ ] `/clone/` opens standalone with static server
- [ ] No references to `/extracted/`, `/specs/`, or `/scraper/` at runtime
- [ ] Favicon and meta tags set
- [ ] 404 links documented or stubbed intentionally (`#`)
