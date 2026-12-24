# Site Clone Instructional Manual

A step-by-step guide for cloning any website into a high-fidelity static HTML/CSS/JS replica using this toolkit.

**Who this is for:** You, starting a new clone project from scratch.

**What you get at the end:** A folder called `/clone/` that runs in any browser, looks and behaves like the original, and can be deployed on its own (GitHub Pages, Netlify, etc.).

---

## Table of contents

1. [How this works (big picture)](#1-how-this-works-big-picture)
2. [What you need installed](#2-what-you-need-installed)
3. [Project folder layout](#3-project-folder-layout)
4. [First-time setup](#4-first-time-setup)
5. [Phase 1 — Extract the live site](#5-phase-1--extract-the-live-site)
6. [Phase 2 — Validate extraction quality](#6-phase-2--validate-extraction-quality)
7. [Phase 3 — Write specs](#7-phase-3--write-specs)
8. [Phase 4 — Build the clone](#8-phase-4--build-the-clone)
9. [Phase 5 — Assemble pages](#9-phase-5--assemble-pages)
10. [Phase 6 — Verify fidelity](#10-phase-6--verify-fidelity)
11. [Phase 7 — Deploy](#11-phase-7--deploy)
12. [Command reference](#12-command-reference)
13. [Understanding extracted files](#13-understanding-extracted-files)
14. [Troubleshooting](#14-troubleshooting)
15. [Tips for higher fidelity](#15-tips-for-higher-fidelity)
16. [Related docs](#16-related-docs)

---

## 1. How this works (big picture)

You are **not** downloading the site and republishing it. You are running a structured rebuild:

```
Live website
    ↓  Playwright scrapes (Phase 1)
/extracted/          ← reference photos (read-only, never edit)
    ↓  You + tools write specs (Phase 3)
/specs/              ← build instructions (colors, spacing, interactions)
    ↓  You hand-build sections (Phase 4)
/clone/              ← the actual website you ship
```

If you are **adapting** a site (Homespital ← Tia/Maven) rather than cloning it, stop after Phase 1 and work from `extracted/pages/<slug>/inspo-index.md`. That file exists so nobody has to paste DevTools CSS into chat.

**Why three folders?**

| Folder | Analogy |
|--------|---------|
| `extracted/` | Reference photos of the original |
| `specs/` | Written measurements and notes from those photos |
| `clone/` | Your painting — built from the notes, not traced blindly |

Skipping validation or mobile extraction is the main reason clones look wrong on phones. This manual builds in checks to prevent that.

---

## 2. What you need installed

| Requirement | Notes |
|-------------|-------|
| **Node.js 18+** | `node --version` |
| **Google Chrome** | Playwright uses your installed Chrome (not a separate Chromium download) |
| **npm** | Comes with Node |
| **Cursor or VS Code** | Optional but recommended; use Live Server extension |

Install toolkit dependencies from your **project root** (not inside `/scraper/` alone):

```powershell
npm install
```

Your `package.json` should include:

```json
{
  "type": "module",
  "devDependencies": {
    "@playwright/test": "^1.61.1",
    "playwright": "^1.61.1",
    "pixelmatch": "^7.2.0",
    "pngjs": "^7.0.0"
  }
}
```

---

## 3. Project folder layout

After setup, your project should look like this:

```text
my-site-clone/
├── scraper/              ← this toolkit (copy from scrape-site skill)
│   ├── MANUAL.md         ← you are here
│   ├── AGENTS.md         ← rules for AI assistants building /clone/
│   ├── tools/            ← extract, validate, spec draft, verify
│   ├── lib/              ← assemble helpers, link rewriter
│   ├── templates/        ← config and starter files
│   └── docs/             ← deeper reference material
├── extracted/            ← scrape output (gitignored, regenerable)
├── specs/                ← one .spec.md per section
├── clone/                ← THE website you build and deploy
├── scripts/              ← assemble-*.mjs per page (you create these)
├── site.config.json      ← per-site settings (URLs, selectors)
├── AGENTS.md             ← copy from scraper/AGENTS.md
└── package.json
```

**Golden rules:**

- **Never edit** anything in `/extracted/`.
- **Always build** in `/clone/` using values from `/specs/`.
- **Only copy assets** from `extracted/` that a section actually uses.

---

## 4. First-time setup

### Step 4.1 — Start a new project

Copy this skill into the clone project as `/scraper/` (exclude `node_modules/` and `SKILL.md`):

```powershell
$skill = "$env:USERPROFILE\.cursor\skills\scrape-site"
Copy-Item -Recurse $skill C:\Users\Admin\Desktop\Projects\my-next-clone\scraper
Remove-Item C:\Users\Admin\Desktop\Projects\my-next-clone\scraper\SKILL.md
Remove-Item -Recurse -ErrorAction SilentlyContinue C:\Users\Admin\Desktop\Projects\my-next-clone\scraper\node_modules
```

### Step 4.2 — Copy templates

Run from your **new project root**:

```powershell
Copy-Item scraper\templates\site.config.example.json site.config.json
Copy-Item scraper\templates\new-project.gitignore .gitignore
Copy-Item scraper\AGENTS.md AGENTS.md
New-Item -ItemType Directory -Force .vscode
Copy-Item scraper\templates\vscode-settings.json .vscode\settings.json
```

### Step 4.3 — Edit `site.config.json`

Open `site.config.json` and set at minimum:

```json
{
  "siteName": "my-next-clone",
  "origin": "https://www.example.com"
}
```

Add more as you discover the site structure (see [Section 9](#9-phase-5--assemble-pages) for `clone.pathMap`).

### Step 4.4 — Scaffold `/clone/`

```powershell
New-Item -ItemType Directory -Force clone\sections\layout, clone\sections\home, clone\css\layout, clone\css\home, clone\js\shared, clone\js\layout, clone\assets\images, clone\assets\icons, clone\vendor
Copy-Item scraper\starters\clone\css\global.css clone\css\global.css
```

### Step 4.5 — Add npm scripts (optional but convenient)

Add to `package.json`:

```json
"scripts": {
  "extract:page": "node scraper/tools/extract-page.mjs",
  "extract:crawl": "node scraper/tools/crawl-site.mjs",
  "extract:validate": "node scraper/tools/validate-extraction.mjs extracted/pages --all",
  "spec:draft": "node scraper/tools/generate-spec-draft.mjs",
  "verify:visual": "npx playwright test scraper/tools/verify.spec.js"
}
```

---

## 5. Phase 1 — Extract the live site

Extraction opens the real site in Chrome (desktop + mobile), waits for JavaScript to finish loading, snapshots each section, downloads assets, and records interaction data.

### Single page (start here)

```powershell
node scraper/tools/extract-page.mjs https://www.example.com/ ./extracted/pages/home
```

Replace the URL and output path as needed. Examples:

```powershell
node scraper/tools/extract-page.mjs https://www.example.com/collections/mens ./extracted/pages/collections-mens
node scraper/tools/extract-page.mjs https://www.example.com/products/some-shoe ./extracted/pages/products-some-shoe
```

**Expect 60–120 seconds per page.** Do not interrupt it.

### Multiple pages (crawl)

Discovers URLs from sitemap + links, then extracts each:

```powershell
node scraper/tools/crawl-site.mjs https://www.example.com/ 15
```

- `15` = max pages to extract
- Add `--skip-existing` to resume without re-scraping done pages

### Specific URL list

```powershell
node scraper/tools/extract-pages.mjs `
  https://www.example.com/ `
  https://www.example.com/search `
  https://www.example.com/collections/mens
```

### What to extract first (recommended order)

1. Homepage
2. One collection page
3. One product page
4. Search (if applicable)
5. Remaining pages via crawl

Extract fewer pages first, validate, build, then expand.

---

## 6. Phase 2 — Validate extraction quality

**Do this before writing specs or building.** It saves hours of rework.

```powershell
# One page
node scraper/tools/validate-extraction.mjs extracted/pages/home

# All pages in extracted/pages/
node scraper/tools/validate-extraction.mjs extracted/pages --all
```

### Reading the output

| Symbol | Meaning |
|--------|---------|
| `✓ looks good` | Safe to proceed |
| `⚠ warning` | Proceed with caution; note the issue |
| `✗ error` | Fix before building |

### Common validation failures

| Error | What to do |
|-------|------------|
| Unhydrated section(s) | Re-run extract; if still empty, inspect `extracted/scripts/` theme JS |
| Missing `interactions-mobile.json` | Re-run extract; check for navigation drift mid-scrape |
| Missing `asset-manifest.json` | Extract failed partway — re-run |
| 0 mutations on interactive page | Page may be static, or popups blocked the sweep |

**Do not proceed to Phase 3 until errors are resolved or consciously accepted.**

---

## 7. Phase 3 — Write specs

Specs are the contract between extraction and implementation. Every color, font size, spacing value, and interaction behavior should be written down here.

### Step 7.1 — Auto-draft specs

```powershell
node scraper/tools/generate-spec-draft.mjs extracted/pages/home --out specs
```

This creates one `specs/<section-name>.spec.md` per section plus `specs/_page-overview.spec.md`.

**Auto-drafts are a starting point only.** They pull computed styles and interaction summaries from JSON. You must still edit them by hand.

### Step 7.2 — Manually complete each spec

Open each file in `/specs/` and:

1. **Resolve every `<!-- CHECK: -->` marker** — no guessing in Phase 4
2. **Add breakpoint CSS** — copy relevant `@media` blocks from `extracted/.../styles.css`
3. **Document desktop vs mobile interactions** — read both:
   - `interactions-desktop.json`
   - `interactions-mobile.json`
4. **List assets with readable names** — e.g. `clone/assets/images/hero-mobile.jpg` not `img-47-abc123.jpg`
5. **Note data attributes** that hint at behavior (`data-autoplay-delay`, etc.)

Use `scraper/templates/section.spec.md.template` as a format guide.

### Spec quality bar

A spec is ready when another person (or an AI agent) could build the section **without opening the live site**.

---

## 8. Phase 4 — Build the clone

You hand-write vanilla HTML, CSS, and JS in `/clone/`. No React, no Tailwind, no bundler.

### Per-section workflow

For each spec (e.g. `hero.spec.md`):

**1. HTML fragment** — `clone/sections/home/hero.html`

- Semantic class names: `.hero__title`, `.hero__cta`
- Never copy hashed classes (`css-1x2y3z`) or Tailwind utility strings verbatim
- Use `../../assets/` paths for images (assemble scripts fix these later)

**2. CSS** — `clone/css/home/hero.css`

- Exact values from the spec
- Plain CSS only
- Include `@media` rules from the spec

**3. JavaScript** (if needed) — `clone/js/home/hero.js`

- Simple reveals: `IntersectionObserver` + CSS class toggle
- Complex animations (scroll-scrub, pinning): GSAP via `/clone/vendor/`
- Gate hover behavior:

```js
const canHover = window.matchMedia('(hover: hover)').matches;
```

**4. Copy assets**

Find the file in `extracted/.../asset-manifest.json`, copy to `clone/assets/` with a readable name:

```powershell
Copy-Item extracted\pages\home\assets\images\img-12-abc123.jpg clone\assets\images\hero-mobile.jpg
```

**5. Update `clone/css/global.css`**

Paste `:root` tokens from `extracted/.../css-variables.json` after your first extract.

### Build order (recommended)

1. `global.css` tokens
2. Layout chrome: global banner → header → footer
3. Homepage sections top to bottom
4. Collection pages
5. Product pages
6. Cart drawer / modals last (most complex)

### Animation libraries

Check `extracted/.../libraries.json` after extract:

| Library detected | Action |
|------------------|--------|
| GSAP / ScrollTrigger | Copy to `clone/vendor/` from your previous project or CDN |
| Swiper | Copy `swiper-bundle.min.js` + `.css` to `clone/vendor/` |
| None | Use CSS transitions + IntersectionObserver |

---

## 9. Phase 5 — Assemble pages

Section fragments are stitched into full HTML pages by assemble scripts.

### Create an assemble script

Copy the template:

```powershell
Copy-Item scraper\templates\assemble-page.example.mjs scripts\assemble-home.mjs
```

Edit `scripts/assemble-home.mjs`:

- List your sections in order
- Set page title and output path (`clone/index.html`)

Run it:

```powershell
node scripts/assemble-home.mjs
```

**Never hand-edit assembled files** (`clone/index.html`, etc.). Edit fragments, then re-run assemble.

### Link rewriting

Section HTML can keep production-style links (`href="/collections/mens"`). At assemble time, `scraper/lib/rewrite-clone-links.mjs` converts them using `site.config.json`:

```json
"clone": {
  "pathMap": {
    "/collections/mens": "mens.html",
    "/search": "search.html"
  },
  "builtProducts": ["some-product-handle"]
}
```

Update `pathMap` and `builtProducts` every time you add a new page.

### Preview locally

**Important:** Serve from `/clone/`, not the project root.

With Live Server (`.vscode/settings.json` already points to `/clone`):

1. Right-click `clone/index.html` → **Open with Live Server**
2. Open `http://127.0.0.1:5500`

Or use a static server:

```powershell
npx --yes serve clone -p 5500
```

---

## 10. Phase 6 — Verify fidelity

### Visual regression (automated)

**Step 1 — Capture baselines from the live site (once per page):**

1. Edit `scraper/tools/verify.spec.js` — set URL to the **live site**
2. Run:

```powershell
npx playwright test scraper/tools/verify.spec.js --update-snapshots
```

**Step 2 — Compare your clone:**

1. Serve `/clone/` at `http://127.0.0.1:5500`
2. Edit `verify.spec.js` — set URL to **localhost**
3. Run:

```powershell
npx playwright test scraper/tools/verify.spec.js
```

Failures open a report:

```powershell
npx playwright show-report
```

Tolerance is 2% pixel difference (anti-aliasing / font rendering).

### Manual checklist

Use `scraper/docs/FIDELITY-CHECKLIST.md`. At minimum, check:

- [ ] 390px width (mobile)
- [ ] 768px width (tablet)
- [ ] 1440px width (desktop)
- [ ] Hover states on desktop
- [ ] Tap / swipe on mobile
- [ ] No horizontal overflow on mobile
- [ ] Cart / modals open and close correctly

---

## 11. Phase 7 — Deploy

`/clone/` is self-contained. It does not need `/extracted/`, `/specs/`, or `/scraper/` at runtime.

### Deploy-only repo (recommended)

```powershell
robocopy clone C:\Users\Admin\Desktop\Projects\my-site-deploy /E
cd C:\Users\Admin\Desktop\Projects\my-site-deploy
git init
git add .
git commit -m "Initial deployable clone"
```

Push to GitHub and enable Pages, or deploy to Netlify by pointing at the folder.

### GitHub notes (Windows)

- Long asset filenames: `git config --local core.longpaths true`
- Email privacy block on push: use `yourusername@users.noreply.github.com` as git email

---

## 12. Command reference

All commands run from **project root**.

| Task | Command |
|------|---------|
| Extract one page | `node scraper/tools/extract-page.mjs <url> ./extracted/pages/<slug>` |
| Crawl site | `node scraper/tools/crawl-site.mjs <url> <max-pages>` |
| Extract URL list | `node scraper/tools/extract-pages.mjs <url1> <url2> ...` |
| Validate one page | `node scraper/tools/validate-extraction.mjs extracted/pages/<slug>` |
| Validate all | `node scraper/tools/validate-extraction.mjs extracted/pages --all` |
| Draft specs | `node scraper/tools/generate-spec-draft.mjs extracted/pages/<slug> --out specs` |
| Assemble page | `node scripts/assemble-<page>.mjs` |
| Visual verify | `npx playwright test scraper/tools/verify.spec.js` |
| Update baselines | `npx playwright test scraper/tools/verify.spec.js --update-snapshots` |
| Serve clone | `npx --yes serve clone -p 5500` |

---

## 13. Understanding extracted files

Each `extracted/pages/<slug>/` folder contains:

| File | What it is | When you use it |
|------|------------|-----------------|
| `inspo-index.md` | Section map + where to look | **Read first** when adapting a live site |
| `sections/*.html` | Snapshot of each page section | DOM structure reference |
| `sections/*.styles.json` | Computed type/color/padding/size | Measurements without DevTools paste |
| `sections-index.json` | Section list + hydration + screenshots | Know what to spec; catch empty shells |
| `screenshots/` | Per-section desktop/mobile PNGs | Visual compare without browsing live |
| `styles.css` | All CSS rules from the page | Breakpoints (often huge — prefer styles.json) |
| `css-variables.json` | `:root` custom properties as authored | Token names |
| `css-variables-computed.json` | Resolved `:root` values | Webflow / nested vars |
| `typography.json` | Type scale grouped | Match live font size/weight |
| `motion.json` | GSAP, Rive, Lenis, canvas | Heroes and scroll animation |
| `chrome-behavior-*.json` | Nav at top vs scrolled | Hide-on-scroll / hamburger |
| `computed-tokens.json` | Legacy element dump | Prefer typography.json |
| `asset-manifest.json` | Downloaded files + where they're used | Selective asset copying |
| `interactions-desktop.json` | Hover/scroll UI changes | Desktop behavior |
| `interactions-mobile.json` | Tap/swipe UI changes | Mobile behavior |
| `libraries.json` | GSAP, Swiper, Rive, Lenis | Decide if you need vendor libs |
| `scripts/*.js` | Theme + CDN motion bundles | Decode behavior not visible in HTML |
| `page-metadata.json` | Title, URL, section counts | Sanity check extract succeeded |

---

## 14. Troubleshooting

### Extraction

| Problem | Fix |
|---------|-----|
| Extract hangs | Normal for 60–120s; wait. Do not use `networkidle`. |
| "Page drifted during..." | A popup navigated away — re-run; dismiss modals manually on site first to learn which buttons to avoid |
| Empty section shells | Re-extract; inspect theme JS in `extracted/scripts/` |
| Product page mobile extract incomplete | Off-page taps are skipped; remaining in-page taps should stay on URL; test leftover controls by hand |

### Building

| Problem | Fix |
|---------|-----|
| Links 404 locally | Update `site.config.json` `pathMap`; re-assemble |
| Images broken | Check asset path depth (`assets/` vs `../assets/`); re-assemble |
| Layout wrong on mobile only | Read `interactions-mobile.json`; check spec; add `matchMedia` gates |
| Live Server shows wrong page | Ensure `liveServer.settings.root` is `/clone` |

### Git / deploy

| Problem | Fix |
|---------|-----|
| `Filename too long` on Windows | `git config --local core.longpaths true` |
| GitHub push rejected (email) | Amend commit with `username@users.noreply.github.com` |
| `gh` not found in terminal | Restart terminal after install, or use full path: `& "C:\Program Files\GitHub CLI\gh.exe"` |

---

## 15. Tips for higher fidelity

1. **Validate before every build session** — catches stale or incomplete extracts.
2. **Extract desktop + mobile always** — built into `extract-page.mjs`; do not disable.
3. **Spec before you code** — 10 minutes in specs saves an hour of CSS debugging.
4. **One section at a time** — assemble and compare after each, not at the end.
5. **Rename assets when copying** — `hero-mobile.jpg` not `img-47-abc123.jpg`.
6. **Semantic CSS** — future you will thank present you.
7. **Collection grids need catalog data** — DOM alone is not enough for 50+ products; scrape grid data separately.
8. **Cart drawers are hard** — budget extra time; use theme JS + live probing.
9. **Keep dev repo separate from deploy repo** — only ship `/clone/`.
10. **Re-read `scraper/docs/LEARNINGS.md`** before starting each new site — it lists every mistake from the first clone.

---

## 16. Related docs

| Doc | Use when |
|-----|----------|
| [AGENTS.md](AGENTS.md) | Giving rules to Cursor/AI agents building `/clone/` |
| [docs/WORKFLOW.md](docs/WORKFLOW.md) | Quick phase overview |
| [docs/LEARNINGS.md](docs/LEARNINGS.md) | Pitfalls from the Allbirds clone |
| [docs/FIDELITY-CHECKLIST.md](docs/FIDELITY-CHECKLIST.md) | Pre-ship QA |
| [docs/NEW-PROJECT-SETUP.md](docs/NEW-PROJECT-SETUP.md) | Bootstrap checklist |
| [README.md](README.md) | Toolkit inventory |

---

## Quick-start cheat sheet

```powershell
# 1. Setup (once)
Copy-Item scraper\templates\site.config.example.json site.config.json
npm install

# 2. Extract homepage
node scraper/tools/extract-page.mjs https://www.example.com/ ./extracted/pages/home

# 3. Validate
node scraper/tools/validate-extraction.mjs extracted/pages/home

# 4. Draft specs
node scraper/tools/generate-spec-draft.mjs extracted/pages/home --out specs

# 5. Build sections in /clone/ (manual — follow specs)

# 6. Assemble
node scripts/assemble-home.mjs

# 7. Preview
npx --yes serve clone -p 5500
```

That is the full loop. Repeat extract → validate → spec → build → assemble for each page until the clone is complete.
