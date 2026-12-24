# New project setup

Step-by-step to bootstrap a clone repo from this toolkit.

## 1. Create project folder

```text
my-site-clone/
  scraper/          ← copy this skill (exclude node_modules, SKILL.md)
  extracted/        ← empty (gitignored)
  specs/            ← empty
  clone/            ← empty (you build here)
  site.config.json
  AGENTS.md         ← copy from scraper/AGENTS.md
  package.json
  .gitignore
```

## 2. Copy templates

```powershell
Copy-Item scraper\templates\site.config.example.json site.config.json
Copy-Item scraper\templates\new-project.gitignore .gitignore
Copy-Item scraper\AGENTS.md AGENTS.md
Copy-Item scraper\templates\vscode-settings.json .vscode\settings.json
```

## 3. Edit `site.config.json`

Minimum edits:

- `siteName`, `origin`
- `crawl.skipPathPatterns` for your site's account/cart paths
- `extraction.sectionRootSelector` if not Shopify (e.g. `[data-section]`, `main > section`)
- `clone.pathMap` as you add pages
- `verify.baseUrl` for your local server

## 4. Merge package.json scripts

Add to project root `package.json`:

```json
{
  "type": "module",
  "devDependencies": {
    "@playwright/test": "^1.61.1",
    "playwright": "^1.61.1",
    "pixelmatch": "^7.2.0",
    "pngjs": "^7.0.0"
  },
  "scripts": {
    "extract:page": "node scraper/tools/extract-page.mjs",
    "extract:crawl": "node scraper/tools/crawl-site.mjs",
    "extract:validate": "node scraper/tools/validate-extraction.mjs extracted/pages --all",
    "spec:draft": "node scraper/tools/generate-spec-draft.mjs",
    "verify:visual": "npx playwright test scraper/tools/verify.spec.js"
  }
}
```

```bash
npm install
```

## 5. Scaffold `/clone/`

```powershell
New-Item -ItemType Directory -Force clone\sections\layout, clone\css\layout, clone\js\shared, clone\assets\images, clone\vendor
Copy-Item scraper\starters\clone\css\global.css clone\css\global.css
```

Vendor GSAP/Swiper into `clone/vendor/` if the site uses them (check `libraries.json` after first extract).

## 6. First extraction

```bash
node scraper/tools/extract-page.mjs https://YOUR-SITE.com/ ./extracted/pages/home
node scraper/tools/validate-extraction.mjs extracted/pages/home
node scraper/tools/generate-spec-draft.mjs extracted/pages/home --out specs
```

## 7. Customize extraction (if needed)

For non-Shopify sites, fork hooks in `extract-page.mjs`:

- `waitForHydration()` — change `[data-section-type]` selector
- `extractSectionSnapshots()` — change `[id^="shopify-section"]`
- `closePopups()` — add site-specific modal selectors to `site.config.json`

Long-term: wire these to `site.config.json` (see `extraction` block in example config).

## 8. Build loop

1. Pick a section from `specs/`
2. Implement fragment + CSS + JS in `/clone/`
3. Create `scripts/assemble-home.mjs` (see template)
4. `npm run assemble:home`
5. Serve `/clone/` and compare to live site
6. Repeat for remaining sections/pages

## 9. Optional: deploy-only repo

When ready to ship:

```powershell
robocopy clone ..\my-site-clone-deploy /E
cd ..\my-site-clone-deploy
git init
git add .
git commit -m "Initial deployable clone"
```

Keep the full dev repo (with `scraper/`, `extracted/`, `specs/`) separate from the deploy artifact.
