---
name: scrape-site
description: >-
  Use when scraping, extracting or cloning a live reference website, or porting
  one into a client site: Playwright extract plus structure verdict,
  frame-by-frame motion capture, auto PORT-BRIEF.md (fonts, palette, motion,
  off-limits assets), and a source-vs-port compare step before showing the user.
  Use instead of cloning ofamba404/scraper.
---
# Scrape a live site

This folder **is** the scraper toolkit. **Do not** `git clone https://github.com/ofamba404/scraper.git` (or any other scraper repo). Copy or run from here.

## Skill path

```
Grok Bot box:  /home/box/agent-data/workflows/scrape-site-2
Windows:       $env:USERPROFILE\.cursor\skills\scrape-site
Unix:          $HOME/.cursor/skills/scrape-site
```

Call that `$SKILL`. Tools live at `$SKILL/tools/`. They resolve `playwright` from `$SKILL/node_modules`, not the project.

## 0. One-time install

Chrome must be installed (Playwright launches `channel: 'chrome'`, no Chromium download).

If `$SKILL/node_modules/playwright` is missing:

```powershell
npm install --prefix $SKILL
```

Skip if it already exists.

## Classify first

On a reference you have not already ported, read the entries under `## New gaps` in [docs/LEARNINGS.md](docs/LEARNINGS.md), then run this. The verdict is in [docs/CLASSIFY.md](docs/CLASSIFY.md). A newer gap entry overrides an older sentence in this skill when it names a file or a signal. Awwwards, Nuxt, WebGL, and the next stack that is not in this file all go through the same check.

```powershell
node $SKILL/tools/fetch-structure.mjs https://ref.com/ <slug>/ref
```

Read `<slug>/ref/usable.md`. Obey `Verdict:`. A green validate does not override it. If the verdict is `insufficient`, stop. One primary URL. A second URL is a named region.

## Workflow for any port or clone (B or C)

1. Scrape: classify, then extract (below).
2. Motion: `node $SKILL/tools/capture-motion.mjs https://ref.com/ extracted/pages/home/motion [--config motion.config.json]`. Phone 390x844, 384x824, 360x640, tablet 820, desktop 1440: intro, open/close of items and menus, window and inner scroll. Auto-picks the menu and one item; name the real ones in `motion.config.json` (`{"interactions":[{"name":"open-work","open":".card >> nth=0","close":"Escape"}]}`).
3. Review the motion: read `motion/motion-index.md`, then open every `contact-sheet.jpg`. Open single frames for any transition you will rebuild. Frame names are ms since the trigger.
4. Brief: `node $SKILL/tools/port-brief.mjs extracted/pages/home` writes `PORT-BRIEF.md` (fonts, palette, spacing, type scale, motion inventory, breakpoints, OFF-LIMITS source assets). Build from it. Layout, animation and ideas may be rebuilt freely. Source images, artwork, logos and copy may not be reused.
5. Compare before showing the user: `node $SKILL/tools/compare.mjs https://ref.com/ http://127.0.0.1:5173/ compare --pages "/|/,/works|/works"`. Add `--mask-media` when the port uses the client's own artwork. Read the summary at the top of `compare/report.md` and open only the FLAGGED `*.side.png` frames (diff above the threshold); don't open the rest unless a flagged frame needs context. Fix every font row in `report.md` unless the user chose that font.
6. Then run the `frontend-baseline` device matrix.

## Jobs — pick one

| Job | When | Stop after |
|-----|------|------------|
| **A. Inspiration extract** | Verdict is `computed-only`, or a section-theme whose CSS you already have (Shopify, Webflow: Maven, Tia, Allbirds) | validate + `inspo-index.md`, both viewports |
| **A + structure** | Any other unfamiliar URL, including Awwwards and custom apps | `ref/usable.md` exists and the verdict is not `insufficient` |
| **B. 1:1 clone** | User asked to rebuild that site as static HTML | full pipeline in [AGENTS.md](AGENTS.md) |
| **C. Port into an app** | Verdict is `source` or `source+runtime`, or they said the reference should become the page | [docs/PORT.md](docs/PORT.md) gate passes |

“Scrape Maven”, “extract Tia”, or a theme URL you already know is a section theme → **A**. Do not scaffold `/clone/` unless they asked to clone.

If they said "1:1", "forget adapting", or "recreate X as Y" → **C**, starting from `ref/`. Never hand-retype the reference's CSS. The operator’s work is color, copy, and photographs.

## C. Port into an app

Read [docs/PORT.md](docs/PORT.md) first. Short version:

```powershell
node $SKILL/tools/fetch-structure.mjs https://ref.com/ ref   # ssr.html, css/ in head order, root font
python $SKILL/tools/port-scopes.py ref/ssr.html ref/css/*.css  # pick dropScopes
node $SKILL/tools/port-css.mjs port.config.json            # generated scoped CSS, rem -> var(--unit)
node $SKILL/tools/port-gate.mjs https://ref.com/ http://127.0.0.1:5173/ gate intro,explore,footer
```

`port-css.mjs` needs `postcss@8` (`npm i postcss@8 --prefix $SKILL`). The gate prints per-section height deltas at 1440 and 390 and saves paired screenshots. You must view those screenshots before claiming a section matches.

## A. Inspiration extract

Copy this checklist:

```
- [ ] Dest folder in the current project
- [ ] site.config.json (origin + section selector)
- [ ] extract-page (desktop + mobile)
- [ ] validate-extraction
- [ ] Read inspo-index.md — do not ask for DevTools CSS
- [ ] Unfamiliar URL: fetch-structure.mjs first, and do not build past the verdict in usable.md
```

### Dest folder

In the **current project** (not inside this skill):

```
<slug>/                      e.g. maven/  tia/  inspo/allbirds/
  site.config.json
  extracted/pages/<page>/    ← gitignore this; never edit
```

Copy `$SKILL/templates/site.config.example.json` → `<dest>/site.config.json`. Set `siteName` and `origin`. For non-Shopify sites, set `extraction.sectionRootSelector` to something that matches (often `main > section, header, footer` or `[data-section]`). Webflow/hashed-class sites still extract — section shells may be generic; screenshots + `sections/*.styles.json` carry the measurements.

### Extract

`cwd` = dest folder. Out paths are relative to cwd. `loadSiteConfig()` also reads `site.config.json` from cwd.

```powershell
node $SKILL/tools/extract-page.mjs https://example.com/ ./extracted/pages/home
```

**60–120 seconds.** Do not interrupt. Do not switch to `networkidle`. Re-run if a popup navigates away (dismiss with **close**, never “Confirm”).

Crawl / URL list:

```powershell
node $SKILL/tools/crawl-site.mjs https://example.com/ 15
node $SKILL/tools/extract-pages.mjs https://example.com/ https://example.com/about
```

### Validate

```powershell
node $SKILL/tools/validate-extraction.mjs extracted/pages/home
node $SKILL/tools/validate-extraction.mjs extracted/pages --all
```

Fix errors (re-extract) before treating the scrape as usable. Warnings are OK if understood.

### Read the extract — do not ask for a paste

Read `extracted/pages/<slug>/inspo-index.md` **first**. Then:

- `screenshots/desktop/` and `screenshots/mobile/`
- `sections/*.styles.json` (type, color, padding, card size)
- `typography.json`
- `css-variables-computed.json` (resolved tokens — use this on Webflow)
- `motion.json` (GSAP / Rive / Lenis)
- `chrome-behavior-desktop.json` / `chrome-behavior-mobile.json` (hide-on-scroll, hamburger)

Do **not** ask the operator to paste DevTools CSS if those files exist. If they paste anyway, obey the paste.

If the goal is to restyle an existing client site, **stop here** and use `elevate-site`.

## B. 1:1 clone

Only when the user wants a deployable static replica.

1. Copy this skill into the clone project as `/scraper/` — exclude `node_modules/`, `SKILL.md`, `.gitignore`.
2. Copy templates (`site.config.json`, `.gitignore`, `AGENTS.md`, `.vscode/settings.json`).
3. `npm install` in the **clone project** (Playwright deps).
4. Follow [AGENTS.md](AGENTS.md) and [MANUAL.md](MANUAL.md): extract → validate → spec drafts → hand-build `/clone/` → assemble → verify.

Do not copy hashed/Tailwind class names. Vanilla HTML/CSS/JS only. Dual-viewport interactions are mandatory.

## Output (never edit `extracted/`)

| File | Use |
|------|-----|
| `inspo-index.md` | Section map — read first |
| `sections/*.html` + `*.styles.json` | DOM + computed measurements |
| `sections-index.json` | Hydration + screenshot paths |
| `typography.json` / `palette.json` | Type scale and colors |
| `css-variables-computed.json` | Resolved `:root` tokens |
| `motion.json` | GSAP, Rive, Lenis, canvas |
| `chrome-behavior-*.json` | Nav at top vs scrolled |
| `interactions-desktop.json` / `interactions-mobile.json` | Hover vs tap |
| `asset-manifest.json` | Copy only files a section uses |
| `libraries.json` | Whether to vendor GSAP/Swiper |
| `page-metadata.json` | Confirm URL did not drift |
| `motion/motion-index.md` | Frame captures, contact sheets, observed animation timings |
| `PORT-BRIEF.md` (slug root) | Build rules and OFF-LIMITS asset list |

## Pitfalls

| Problem | Prevention |
|---------|------------|
| Empty section shells | Re-extract; wait; inspect `extracted/scripts/` |
| Extract hangs | Normal for 1–2 min. Goto is `domcontentloaded` (a `load` wait never fires on some of these sites) |
| Popup navigates to `/` | Close button, not Confirm |
| Agent asks for DevTools CSS | The verdict already names the source file. Fetch it. Do not ask for a paste |
| Job A is green but the page still cannot be matched | Custom-built site. `libraries.json` often says no GSAP because it is not on `window`. Run `fetch-structure.mjs` |
| Mobile PDP incomplete | Sweep skips off-page taps; if it still drifted, spec remaining taps by hand |
| `.js` saved as an image | `validate-extraction` warning — re-download |

## Do not

- Git clone `ofamba404/scraper` or sparse-checkout this kit from GitHub
- Invent a new Playwright scraper when this skill exists
- Edit anything under `extracted/`
- Skip validate or the mobile pass
- Show a port before `compare.mjs` has run and its flagged side-by-sides were opened
- Rebuild an intro or transition by eye when `motion/` frames exist
- Copy any asset that `PORT-BRIEF.md` marks OFF-LIMITS
- Treat a green validate as permission to redraw a page whose verdict is not `computed-only`
- Scaffold `/clone/` for an inspiration scrape
- Copy the whole `extracted/assets/` tree into a site

## When the skill is wrong

A new problem is solved on the project first, then written down so the next session does not rediscover it. This file does not update itself in the background. The agent doing the work does, before ending.

1. Fetch or measure the missing source and use it on this project. Do not invent a lookalike while you "research the skill."
2. If the lesson is this client's taste, color, or copy, it goes in that project's `ELEVATE.md` only.
3. If the lesson is mechanical (a file the tools did not save, a signal the verdict did not name, a breakpoint that was not measured), append one entry:

```powershell
node $SKILL/tools/append-learning.mjs --symptom "what failed" --missing "the file or signal" --fix "what you did" --next "what the next agent checks first"
```

4. The first time a stack needs a new HTML marker, add that marker to `fetch-structure.mjs` in the same session. Do not rewrite this `SKILL.md` for one incident.
5. If `## New gaps` already has the same symptom, promote one line into [docs/CLASSIFY.md](docs/CLASSIFY.md) or the pitfalls table. Do not add a third essay.
6. Do not record secrets, tokens, phone numbers, or prices.
