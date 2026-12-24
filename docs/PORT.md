# Job C: Port a reference into an app (near 1:1)

Use when the user wants a reference inside an existing React/Vite (or similar) app, with their brand on top. Examples: "forget adapting", "almost 1:1", or "use this Awwwards site as inspo".

On an Awwwards or custom-built site, this is also the inspo path. A screenshot extract is not enough to rebuild it, and asking the operator to paste CSS is the failure. Run `node tools/fetch-structure.mjs <url> <slug>/ref` first. Their remaining choices are color, copy, photographs, and named swaps. Do not make them reconstruct hero height, the mobile layout, or the scroll timeline.

**Do not retype the reference by hand.** Paris Faces lost weeks that way. Earlier agents rebuilt TrueKind from screenshots under new class names. The result was a 4,700-line CSS file with 94 media queries and mixed px/rem/em/vw units, and it drifted 20–60% per section. Every agent claimed "matched" without measuring. Porting the reference's own markup and CSS reproduced the layout within 0–2% in one pass.

## Pipeline

```
ref/ssr.html        curl the page (SSR HTML: real markup + inline critical CSS)
ref/*.css           every <link rel=stylesheet> in <head>, IN HEAD ORDER
port.config.json    scope, unit var, dropScopes, urlMap
port-css.mjs        -> one scoped stylesheet, 0 rem left (generated, never hand-edit)
brand layer CSS     every brand change lives here, imported after
markup              section components in the reference's class names, with this brand's copy
motion              port the reference JS plugins once (read the bundle: eases, durations, triggers)
port-gate.mjs       ref vs port, per section, 1440 + 390
```

1. **Fetch.** `curl.exe -s <url> -o ref/ssr.html`, then fetch each stylesheet in the `<head>`. Script-free SSR rendered locally should already match the live layout. If it doesn't, the layout depends on JS; find out where before porting.
2. **Root size.** Read `getComputedStyle(html).fontSize` at 1440 and 390 on the live site, e.g. TrueKind uses `0.833333vw` (12px) and `3.73333vw` (14.56px). Define `--unit` with exactly those values. Every rem becomes `calc(N * var(--unit))`. Also set `html` font-size to that measured root. Inherited font and `em` follow `html`. The unit variable does not set it.
3. **Scope ids.** Run `python port-scopes.py ref/ssr.html ref/*.css`. Every component you don't render goes into `dropScopes`: header/nav, cart, preloader, popups, logo SVG, error page. Without this, stripping `[data-v-*]` turns their rules global. Example: the preloader's `.text{font-size:18rem}` made the hero CTA text 216px.
4. **Generate.** `node port-css.mjs port.config.json`. It strips `@font-face`, keeps the **last** copy of duplicate rules, and stops reset lists (`font-size:100%`) from applying to the merged html+body wrapper.
5. **Markup.** Convert the SSR sections to components in the reference's class names and attributes (`data-split`, `reveal-*`, `data-parallax-speed`), keeping extra wrappers such as `<picture>` around a `div`. Swap in this brand's copy, links and assets. Keep icons the same pixel box.
6. **Brand layer.** This file holds colours, the accent underline, card fills, wordmark, and the image-slot ratio rules listed below. Nothing brand-specific goes in the generated file.
7. **Gate.** Run `node port-gate.mjs <ref> <port> gate/ intro,ingredients,...`. Then build paired sheets and **look at them**. Fix until the root font size is equal, there are no console errors, sliders initialise, and split-line counts match. Every section height must be within 2%, or the gap must be explained by copy length, with the markup and CSS proven identical.

## Pitfalls hit in practice (all silent)

| Symptom | Cause | Fix |
|---|---|---|
| Every `em` size slightly off; root reads 16px | Reset `html,body,div{font-size:100%}` applied to the merged wrapper | Drop the bare scope from reset lists (built into `port-css.mjs`) |
| Headings at body size | First-copy dedupe moved the reset after the typography | Keep the **last** duplicate (built in) |
| Huge text / 100%-wide SVGs | Scoped rules of unrendered components went global | `dropScopes` |
| Image behind the section, invisible | Reference uses `z-index:-1` over `<body>`; the wrapper paints its own background | `isolation: isolate` on the wrapper |
| Section 60% taller | Reference image was landscape, ours portrait (natural-ratio `<img>`) | Image-slot ratio rule: `aspect-ratio` = the reference asset's ratio + `object-fit: cover` per slot |
| Fixed frame shows the photo's own ratio | Inline `height:auto` and the file aspect-ratio beat the slot's `height:100%` | Where the media box has an aspect-ratio, the image is width and height 100% with `object-fit:cover`. `height:auto` only where the section height is the photo ratio |
| Image rects disagree, frames match | Parallax scale is on the reference image and not on offscreen port targets | Compare the media box. Apply the reference scale to every target, including offscreen, or divide it out |
| Section height matches, children sit in one pile | Offsets are a list in the bundle. CSS puts every child at the same origin | Sample child transforms after the section has entered. Equal height is not those positions |
| Gate prints no sections | `port-gate.mjs` only queried `section[id]`, and this page's sections have no ids | The gate falls back to hero, `main section`, and footer. Measure that sample at scroll 0 |
| Headings dark on a dark band | Host `h1,h2,h3{color:…}` beats inheritance | `.scope h1,.scope h2,.scope h3{color:inherit}` |
| Serif word not on its own line | Reference's layout happened to wrap; ours fit on one line | Explicit `<br />` where the design depends on the break |
| Empty duplicate underline span | GSAP SplitText `deepSlice` (3.13+) | `deepSlice: false` |
| Card row narrower | `align-items:center` column shrinks to the text; reference had long titles | `align-self: stretch` on that row |
| `overflow-x:hidden` breaks sticky | Copied from `<body>` onto a wrapper | `overflow-x: clip` |
| Mojibake (`â€"`) after an edit | PowerShell 5 `Get-Content`/`Set-Content` round-trip | Edit with the file tools or `[IO.File]::ReadAllText/WriteAllText` UTF-8 without BOM |
| Motion sample never leaves the from-value | `requestAnimationFrame` is not firing in a background tab. The live reference stalls the same way | Count frames over ~100ms before editing the tween |
| Scroll effects ignore `scrollTo` | The smooth-scroll instance owns the position | A wheel event, or `scrollTo` on that instance |
| Cursor label never follows | The listener was inside “create if missing”, and the node was already in the HTML | Bind whenever the node exists |
| `lock-scroll` does nothing | A later `overflow: unset !important` wins | A more specific lock rule after it |
| Marquee barely travels | Script overwrote the custom property the keyframes already use | Leave that property to the stylesheet |
| Hero stagger lands on the wrong letters | Characters were split per line; `nth-child` restarts inside each word | Split the way the reference’s text splitter does |

## Rights

Porting a reference's CSS and markup is for fidelity. Before launch, replace **all** of the reference's images, video and logos, and confirm font licences; commercial foundry fonts need the client's own licence. Keep a list of reference-owned assets still in the build and hand it over.
