# HTML deck benchmark · 2026-12-16

[Inputs and selectors](decks.json) · [Per-deck counts and warnings](results.json) · [Runner](replay.js)

Run from the repository root with Node 22.12+ and Chrome installed. This run used Node 26.15 on macOS.
The scripts open third-party decks in a headless browser and load network assets. Review the sources before running them.

```sh
npm ci
node bench/replay.js --samples
node bench/replay.js
```

The first command after installation runs the 14 local HTML samples. The full run also downloads public HTML
at the listed Git commits, verifies the SHA-256 of each file, and inserts the recorded base URL for relative assets.
Remote images, fonts and scripts can change. The two runs write out/samples.json and out/results.json respectively.
Use --summarize to recheck existing output files without converting again. Run npm test for offline regression cases.

## Public inputs

28 public HTML files produced 336 pages. The list includes short examples and templates. Page counts are
regression expectations recorded from the converter. They do not independently establish that every source
page was found. In particular, h09 was split into five screens by height. One further template (h10) returned
NO_SLIDES and is recorded separately. Inputs without a verifiable source revision are excluded.

The lowest per-deck text score was 99.941% (19). We sum matched characters across pages and divide by the
source character count, using the same normalisation and matching as [verify](../src/verify.js).
This measures text in the file. The checker discounts transparent runs and some solid foreground/background
matches. It cannot judge readability over pictures, overlap, font substitution or the appearance of a formula.
In results.json, review lists page numbers with warnings and warnings counts deck-level warnings.

## Additional samples

The 14 [local samples](samples/) produced 77 pages. d06 lost outlined text, d11 contains rasterised equations,
and x03 uses icon fonts. Each of those scored below 99.9%. The runner checks the ink on gradient titles, table
header fills, automatic wrapping in d05 and picture objects in d11.

For 12 of the samples we also ran dom-to-pptx 2.1.3 with the selectors in the manifest, for example

```sh
node node_modules/dom-to-pptx/bin/cli-exporter.js bench/samples/d01-claude-tailwind-nav.html -s .slide -o out/d01.pptx
node src/cli.js bench/samples/d01-claude-tailwind-nav.html -o out/d01-checked.pptx
```

| Input | Selector | Upstream pages | Empty | deck2pptx pages | Empty |
|---|---|---:|---:|---:|---:|
| d01 | .slide | 7 | 6 | 7 | 0 |
| d02 | section | 5 | 0 | 5 | 0 |
| d03 | .slide | 6 | 5 | 6 | 0 |
| d04 | section | 11 | 10 | 10 | 0 |
| d05 | .slide | 6 | 0 | 6 | 0 |
| d06 | .slide | 5 | 4 | 5 | 0 |
| d07 | .slide | 5 | 4 | 5 | 0 |
| d08 | section | 6 | 0 | 6 | 0 |
| d09 | .slide | 5 | 0 | 5 | 0 |
| d10 | .slide | 5 | 0 | 5 | 0 |
| d11 | .slide | 5 | 0 | 5 | 0 |
| x02 | section | 4 | 2 | 4 | 0 |
| Total | | 70 | 31 | 69 | 0 |

Empty means the slide XML contains no shape, picture, graphic frame, connector or image reference.
A nonempty page can still render poorly. On d04, section includes a parent containing vertical slides.
Selectors and deck-specific preparation can change the outcome. Six of these decks had no empty pages in either run.
