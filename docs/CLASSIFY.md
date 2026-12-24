# Classify before you build

Every project hits a wall when the agent copies a picture of a page it does not actually have. The wall is not a specific brand and not only Awwwards. It is any site whose layout, motion, or mobile rules were never saved.

Run `fetch-structure.mjs` on a reference you have not already ported. Read the `Verdict:` line in `usable.md` and do that thing. Do not promote a green Job A validate over the verdict.

| Verdict | You have | Do |
|---|---|---|
| `source` | Stylesheets or real inline CSS | Build from those files. Screenshots are for checking, not for retyping. |
| `source+runtime` | CSS, plus a canvas, Rive, or Lottie | Port the CSS. Save the runtime asset. Do not trace the picture by hand. |
| `computed-only` | Utility classes, no stylesheet | Measure at 1440 and at 390. One viewport's computed style does not contain the other breakpoint. |
| `runtime` | A canvas, Rive, or Lottie, and no CSS | Save the asset or the bundle. Do not redraw it as HTML. |
| `insufficient` | None of the above | Stop. Name the missing file. Do not invent the page from a screenshot. |

Known markers (Shopify, Webflow, Nuxt, Next, Framer, GSAP on `window`) are hints. An absent marker is not permission to guess. If the CSS is in `ref/`, use it. If a measurement you need is not in the files, fetch the file that contains it.

## Motion you have not seen

- `window.gsap` true: use the captured timelines.
- Motion attributes or a moving page, and GSAP is not on `window`: the timeline is in a bundle listed in `scripts.json`. Grep the component, then read the function. Record direction (a retract is not a draw), delay, which element the stagger is parented to, the scroll trigger’s start and end, and which class combination shows or hides. An ease and a duration are not the timeline. Note how the smooth-scroll instance is constructed, and when it stops and starts around overlays. Do not invent the rest.
- A transition library (Barba, Swup, Highway, or one that is not in this list): read its init before replacing the navigation with a fade.
- No motion library and no moving attributes: do not add one so the page feels finished.

## Two misses, then a different method

1. The first time a region is wrong, remeasure from the file named by the verdict. Do not nudge from memory.
2. The second time the same region is wrong, change method. Translating becomes a port of the source. A port that misses uses the pitfalls in [PORT.md](PORT.md), not a new handmade section.
3. If the operator pastes the missing CSS, apply it, then add that file to `ref/` so the next region does not need another paste.

## What this does not cover

A skill cannot list next year's framework. It can refuse to build when the source is not in the folder. Write the gap in `usable.md` in one line (`font metric not in any file`, `mobile menu only exists after a tap`). Then solve it from source and append one mechanical lesson with `append-learning.mjs`, as `SKILL.md` describes. Do not paper over it with a lookalike.
