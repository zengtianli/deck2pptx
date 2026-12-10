---
name: deck2pptx
description: Convert an HTML slide deck (a local .html file or a web address) into an editable PowerPoint .pptx, with a report on whether slides and words were kept. Use when someone wants an HTML deck, including one you just made, as PowerPoint or PPTX. Not for ordinary web pages, for PDF output, or for editing an existing .pptx.
---

# HTML deck to PowerPoint

Needs Node.js 20+ and an installed Chrome, Edge or Chromium.

## Run

```sh
npx github:zengtianli/deck2pptx deck.html -o deck.pptx --json
```

It prints one JSON object on stdout. It never replaces an existing file without `--force`; ask before adding that.

## Read the report before you say it worked

The exit code decides what you may claim:

- `0`: every slide and its words are there. Say just that: pictures and layout were not checked and need a look.
- `1`: the file was written but something was lost. Read `warnings` and each entry of `slides` with a non-empty
  `warnings`, and tell the user which slides and what is missing. Do not call it done without saying so.
- `2`: no file was written. `error.message` says why.

Also check that `slides.length` is the number of slides the deck really has. If it is smaller, the slides were not
found: look in the HTML for the element that is one slide and run again with `--selector`.

`coverage` is the share of a slide's text that is real, editable text in the result. `missing` lists text that is not.
`fonts` lists typefaces this computer does not have and what replaced them.
`backdrop: true` means the slide's background became a picture; its text did not.

The report cannot see whether pictures and layout are right, and `ok: true` does not say so. If you can render the .pptx to images, look at every slide; if not, tell the user that
pictures and layout were not checked.

## When something is wrong

| Report says | Try |
|---|---|
| fewer slides than the deck has, or `NO_SLIDES` | `--selector "<css of one slide>"` |
| wrong proportions | `--size 1280x720` (the deck's own size) |
| a background is missing or wrong | `--backdrop always` |
| a background should be shapes, not a picture | `--backdrop never` |
| text missing on a slide | if you made the deck, put the text in plain HTML instead of canvas, SVG or an image, then convert again |
| `NO_CHROME` | ask the user to install Chrome, Edge or Chromium |

The deck's scripts run during conversion. They can read the web files next to the deck and use the network. Do not convert a
deck from a source the user does not trust without asking, and put it in a folder of its own first.
