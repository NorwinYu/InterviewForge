# Docs site theme notes

`srcExclude: ['**/README.md']` keeps this file out of the published site.

## Adding a diagram

Write the mermaid block, then a caption paragraph directly after it:

````md
```mermaid
flowchart LR
  A["输入"] --> B["处理"]
```

<p class="fig-cap">图 N · 一句话说明这张图回答什么问题</p>
````

Why a paragraph instead of a wrapper: VitePress only ships `tip/warning/danger/details/info`
containers, and `fig-cap` plus the `:has()` rule in `custom.css` merges the caption and the
diagram card into one element — no plugin, no extra dependency.

Rules that keep the set coherent:

- **One idea per diagram.** If it needs a legend, split it.
- **Label the edges that carry meaning.** An unlabelled arrow is a claim nobody can check.
- **Use the shared classDef palette** (`ingest` violet, `kernel` indigo, `report` amber,
  `store`/`ok` emerald, `risk` rose) instead of ad-hoc colors; the CSS retints notes, actors,
  clusters and edge labels per light/dark mode.
- **Number captions in reading order** within a page (`图 1`, `图 2`, …; English pages use
  `Figure N`). The badge and the "click to enlarge" hint are localized from `<html lang>`.
- **Prefer a screenshot when the point is the UI**, a diagram when the point is the flow.
  Screenshots live in `public/screenshots/` and must be anonymised (placeholder profile/company).

`node scripts/check-mermaid.mjs` parses every diagram in the repo — including this site — so a
syntax error fails the gate rather than showing a blank card in production.

## Where the visual tokens live

- `custom.css` — brand palette, figure/stat/path card styles, mermaid retinting, dark mode.
- `config.ts` — mermaid theme variables, diagram-type options (sequence scales to the column;
  flowcharts keep natural size and scroll), and the no-downscale rule.
- `diagram-lightbox.ts` — click/⌘-click to open a diagram full-screen; it localizes itself.

## Checking a change

```bash
cd website && npx vitepress build   # ~4.5s; catches broken links and MDX-level mistakes
cd .. && node scripts/check-mermaid.mjs
```

Restart `vitepress preview` after a rebuild: it caches `index.html`, so a stale page will 404
its own hashed assets.
