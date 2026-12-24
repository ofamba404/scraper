# Scraper toolkit

Website-agnostic kit for high-fidelity static site clones. This folder is the **scrape-site** Cursor skill (`~/.cursor/skills/scrape-site`). Do **not** git clone it from GitHub.

**Agents:** read [SKILL.md](SKILL.md) first. **1:1 clones:** [MANUAL.md](MANUAL.md).

## Quick start (new project)

1. **Inspiration extract:** run tools from this skill (see SKILL.md). **1:1 clone:** copy this folder into the project as `/scraper/` (exclude `node_modules/`, `SKILL.md`).
2. **Copy templates:**
   ```bash
   cp scraper/templates/site.config.example.json site.config.json
   cp scraper/templates/new-project.gitignore .gitignore
   cp scraper/AGENTS.md ./AGENTS.md
   ```
3. **Install deps** (from project root):
   ```bash
   npm install
   ```
4. **Extract** the target site:
   ```bash
   node scraper/tools/extract-page.mjs https://example.com/ ./extracted/pages/home
   node scraper/tools/crawl-site.mjs https://example.com/ 15
   ```
5. **Validate** before writing specs:
   ```bash
   node scraper/tools/validate-extraction.mjs extracted/pages/home
   ```
6. **Draft specs:**
   ```bash
   node scraper/tools/generate-spec-draft.mjs extracted/pages/home --out specs
   ```
7. **Build** in `/clone/` following `AGENTS.md`, then assemble and verify.

See `docs/NEW-PROJECT-SETUP.md` for the full checklist.

## What's included

| Path | Purpose |
|------|---------|
| `AGENTS.md` | Improved agent/build rules (copy to project root) |
| `tools/extract-page.mjs` | Full-page Playwright extraction (desktop + mobile) + inspiration index |
| `lib/inspo-capture.mjs` | Section screenshots, type scale, resolved tokens, Rive/GSAP/nav chrome |
| `tools/crawl-site.mjs` | Sitemap/link discovery + batch extract |
| `tools/extract-pages.mjs` | Extract a explicit URL list |
| `tools/generate-spec-draft.mjs` | Auto-draft `specs/*.spec.md` from extracted JSON |
| `tools/validate-extraction.mjs` | Pre-flight quality checks |
| `tools/capture-motion.mjs` | Frame-by-frame intro, open/close and scroll captures at phone/tablet/desktop + `motion-index.md` |
| `tools/port-brief.mjs` | Writes `PORT-BRIEF.md`: fonts, palette, spacing, type scale, motion inventory, breakpoints, OFF-LIMITS assets |
| `tools/compare.mjs` | Source vs port: side-by-side + pixel diff at rest and mid-scroll (window and inner), font report |
| `tools/verify.spec.js` | Visual regression vs baselines |
| `lib/assemble-page.mjs` | Fragment → full HTML page builder |
| `lib/rewrite-clone-links.mjs` | Production URL → local path rewriting |
| `lib/load-site-config.mjs` | Load `site.config.json` |
| `templates/` | Starters for config, specs, CSS, gitignore |
| `docs/` | Workflow, learnings, fidelity checklist |

## npm scripts (add to project package.json)

```json
{
  "scripts": {
    "extract:page": "node scraper/tools/extract-page.mjs",
    "extract:crawl": "node scraper/tools/crawl-site.mjs",
    "extract:validate": "node scraper/tools/validate-extraction.mjs extracted/pages --all",
    "spec:draft": "node scraper/tools/generate-spec-draft.mjs",
    "verify:visual": "npx playwright test scraper/tools/verify.spec.js"
  }
}
```

## Requirements

- Node 18+
- Google Chrome installed (Playwright uses `channel: 'chrome'` by default)
- `@playwright/test`, `playwright` as devDependencies

## Docs

- **[MANUAL.md](MANUAL.md)** — main instructional manual (start here)
- [WORKFLOW.md](docs/WORKFLOW.md) — end-to-end phases
- [LEARNINGS.md](docs/LEARNINGS.md) — pitfalls and fixes from first clone
- [FIDELITY-CHECKLIST.md](docs/FIDELITY-CHECKLIST.md) — pre-ship QA
- [NEW-PROJECT-SETUP.md](docs/NEW-PROJECT-SETUP.md) — bootstrap a new clone repo
