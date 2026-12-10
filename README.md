# deck2pptx

[中文](README.zh-CN.md)

Turns an HTML slide deck, such as one made by an AI assistant, into a PowerPoint file you can edit. Then it reads the
file back and checks that every slide and its words are there. Pictures and layout need a look from you.

    npx github:zengtianli/deck2pptx deck.html

The conversion itself is done by [dom-to-pptx](https://github.com/atharva9167j/dom-to-pptx) by Atharva Dharmendra Jagtap
and contributors (MIT), which turns web page elements into PowerPoint objects. deck2pptx adds the steps around it: it
finds every slide, including those the deck hides until you navigate to them, prepares backgrounds PowerPoint cannot
draw, and checks the result.

![Left: an HTML deck in Chrome. Right: the same slides in PowerPoint.](docs/before-after.png)

On the right, the words are text, the cards are shapes and the table is a table; the night sky is one picture behind
them. The deck is [examples/starlight.html](examples/starlight.html).

Tried on 26 HTML decks from public GitHub repositories, 324 slides in all: every slide came through, and at least 99.9% of
the words in each deck. Pictures and layout are close, not identical.

## Use

Needs Node.js 20 or newer, and Chrome, Edge or Chromium. No browser is downloaded. If yours is in an
unusual place, set `CHROME_PATH`.

    npx github:zengtianli/deck2pptx deck.html                         # writes deck.pptx next to the deck
    npx github:zengtianli/deck2pptx https://example.com/deck -o out.pptx
    npx github:zengtianli/deck2pptx deck.html --selector ".page"      # if the slides are not found

| Option | |
|---|---|
| `-o, --output <file>` | Where to write. |
| `--selector <css>` | What one slide is, when it is not found by itself. |
| `--size <WxH>` | Slide size in CSS pixels, e.g. `1280x720`. Detected by default. |
| `--backdrop auto\|always\|never` | Use a picture for backgrounds PowerPoint cannot draw. `auto` does it only where needed. |
| `--force` | Replace files that already exist. Without it nothing is overwritten. |
| `--report <file>` | Also write the report, `.json` or Markdown. |
| `--json` | Print the report as JSON. |

Exit code: `0` every slide and its words are there and no other problem was found, `1` written but something was lost (the report names the slides), `2` no file was written.

To let a coding agent use it, give it [skill/SKILL.md](skill/SKILL.md).

## What stays editable

| In the deck | In PowerPoint |
|---|---|
| Text | Text |
| Boxes, borders, rounded corners, plain colours, simple gradients | Shapes |
| Images | Pictures |
| Canvas, WebGL or video backgrounds, layered or radial gradients | One picture behind the slide; the text on top stays text |
| Charts and drawings made with canvas | Pictures |
| Animations, step-by-step reveals | Not kept; every slide is converted in its final state |

## Limits

- Tried on macOS only so far. It is written to run on Windows and Linux too; reports are welcome.
- The check covers slides and words, speaker notes included. A picture that did not load is reported, but whether pictures
  and layout look right is not checked. Page through the result before you send it.
- A web font that is not installed on the computer opening the file is replaced, and lines may wrap differently.
- If only one slide is found in a deck that has more, use `--selector`.
- The deck's own scripts run while it is converted, in a sandboxed headless browser with an empty profile. The deck can
  load web files (pages, data, styles, scripts, images, fonts, media) from its own folder and below, and nothing else on
  your disk. It can use the network, so it could send those files somewhere. Put a deck you do not trust in a folder of its
  own, and convert only decks you would also open in your browser.

## Licence

MIT. dom-to-pptx is MIT, © Atharva Dharmendra Jagtap and contributors.
