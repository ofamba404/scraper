---
name: scrape-site
description: >-
  Self-standing website & Awwwards dissection toolkit. Give an agent any URL
  and run one command to extract structure, 1440x900 + mobile screenshots,
  design tokens, typography, palette, 3D/WebGL assets (.glb/.gltf/.splinecode/.hdr/.ktx2),
  runtime WebGL/WebGPU shaders, bundled motion code (GSAP/Lenis/Three/Spline/Framer),
  unpacked public sourcemaps, and a build-ready PORT-BRIEF.md with OFF-LIMITS asset tracking.
---
# Scrape a Live Website (Self-Standing Skill)

This skill folder is completely self-contained. All tools live in `tools/` relative to this skill directory and resolve dependencies from this skill's own `node_modules/`.

## 0. One-time setup (skip if `node_modules/playwright` already exists)

Requires Node 20+ and Google Chrome installed (Playwright uses system Chrome via `channel: 'chrome'`, so no Chromium download is needed).

```bash
npm install --prefix "<path-to-this-skill>"
```

## 1. One-command scrape (default for any URL)

Run this single command from your workspace. Replace `<SKILL>` with the directory containing this `SKILL.md`:

```bash
node "<SKILL>/tools/scrape.mjs" https://target-site.com/ ./scraped/target-site
```

Add `--motion` for frame-by-frame CDP screencast captures and WAAPI/CSS timing tables, and `--transitions` for mid-load (`0.5s`/`1.5s`) plus hero-exit (`0.5vh–1.5vh` in `10% vh` steps) transition captures:

```bash
node "<SKILL>/tools/scrape.mjs" https://target-site.com/ ./scraped/target-site --motion --transitions
```

What `scrape.mjs` runs automatically:
1. `fetch-structure.mjs` → `ref/` (stack verdict, head stylesheets, root font sizes at 1440 & 390; auto-falls back to stealth Playwright if raw HTTP hits 403/429/Cloudflare).
2. `extract-page.mjs` → `home/` (1440×900 desktop + iPhone 13 mobile, Shadow DOM + preloader handling, concurrent asset downloads including 3D/Lottie/Rive/audio, runtime WebGL/WebGL2/WebGPU shader & uniform capture, static JS bundle motion/3D analysis, and auto-unpacked public sourcemaps).
3. `capture-motion.mjs` (when `--motion` is passed) → `home/motion/`.
4. `validate-extraction.mjs` → pre-flight quality report.
5. `port-brief.mjs` → `PORT-BRIEF.md` (fonts, palette, type scale, spacing, breakpoints, motion/3D inventory, and `OFF-LIMITS` source assets).

## 2. What to read after scraping (never ask the user for DevTools pastes)

Start with **`PORT-BRIEF.md`** and **`home/inspo-index.md`**, then inspect only the files you need:

| File | What it gives you |
|------|-------------------|
| `PORT-BRIEF.md` | Build rules, fonts, palette, spacing, breakpoints, motion/3D summary, `OFF-LIMITS` assets |
| `ref/usable.md` | Structure verdict (`source`, `source+runtime`, `computed-only`, `runtime`, `insufficient`) |
| `home/inspo-index.md` | Section map linking each section's HTML, `.styles.json`, and desktop/mobile screenshots |
| `home/sections/*.styles.json` | Exact computed typography, colors, padding, grid/flex, and bounding boxes |
| `home/css-variables-computed.json` | Resolved CSS custom properties (`:root`, `html`, `body`, `[data-theme]`) |
| `home/typography.json` / `palette.json` | Frequency-ranked type scale and color palette (Shadow-DOM aware) |
| `home/motion-code.md` / `motion-code.json` | Extracted bundled GSAP/ScrollTrigger/Lenis/Three/Spline/Framer/Barba snippets + structured timing params |
| `home/shaders/shaders-index.json` + `home/shaders/*.vert/.frag/.wgsl` | Captured runtime WebGL/WebGL2/WebGPU shaders, bundle-extracted shaders, and active uniforms |
| `home/sourcemaps/` | Unpacked original readable `.ts`/`.tsx`/`.js`/`.glsl` files when public `.map` files exist |
| `home/assets/3d/`, `assets/lottie/`, `assets/rive/`, `assets/audio/` | Downloaded `.glb/.gltf/.splinecode/.hdr/.exr/.ktx2`, Lottie JSON/dotLottie, Rive, and audio files |
| `home/chrome-behavior-*.json` | Sticky/hide-on-scroll header transitions and mobile menu behavior |
| `home/stacking-map.json` | All `fixed`/`sticky`/`z-index > 0` nodes with parent stacking context, `z-index`, `background`, and `clip-path` |
| `home/chunks/` + `chunks-manifest.json` | Lazy-loaded JS chunks captured live across load and full scroll via `page.on('response')` |
| `home/fonts-manifest.json` + `assets/fonts/` | Auto-downloaded `@font-face` `.woff2` files mapped to family, weight, and style |
| `home/transitions/` | Mid-load (`0.5s`/`1.5s`) and hero-exit (`0.5vh–1.5vh`) screenshots (when `--transitions` is passed) |
| `home/motion/motion-index.md` | Frame-by-frame contact sheets and WAAPI/CSS transition timings (when `--motion` was used) |

## 3. Hard rules

- **Rebuild freely:** layout, grid, spacing, type scale, shader techniques, and animation choreography/timings.
- **OFF-LIMITS to reuse:** every source image, photo, 3D model, HDRI, logo, icon, video, audio, Rive/Lottie file, and copy text listed in `PORT-BRIEF.md`. Use the client's own assets and words.
- **Fonts:** load matching families only from official sources (Google Fonts, Fontsource, or licensed files) — never copy or hotlink the source's font files.
- **Never edit `scraped/` or `extracted/`.** Treat extracts as read-only evidence.

## 4. Optional standalone tools

- **Multi-page crawl:** `node "<SKILL>/tools/crawl-site.mjs" https://target-site.com/ 15 [--skip-existing]`
- **Scope reference CSS into an app:** `node "<SKILL>/tools/port-css.mjs" port.config.json` (uses PostCSS to scope selectors and convert `rem` → `calc(N * var(--unit))`)
- **Visual diff source vs. port:** `node "<SKILL>/tools/compare.mjs" https://ref.com/ http://127.0.0.1:5173/ ./compare --mask-media`
- **Per-section height & font gate:** `node "<SKILL>/tools/port-gate.mjs" https://ref.com/ http://127.0.0.1:5173/ ./gate [--probes probes.json]`
- **Authenticated read-only scrape:** `SCRAPE_COOKIES=./cookies.json node "<SKILL>/tools/scrape.mjs" https://target-site.com/`
- **Hard Cloudflare / WAF or proxy:** prefix with `HEADLESS=0` and/or `PROXY_URL=http://user:pass@host:port`
- **Run toolkit self-tests:** `npm test --prefix "<SKILL>"`
