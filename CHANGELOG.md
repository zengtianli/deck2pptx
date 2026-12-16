# Changelog

[中文在下面](#中文)

## 0.2.0 (2026-12-17)

Fixed:

- Gradient text, such as Tailwind's `bg-clip-text text-transparent`, was written as fully transparent text and could
  not be seen in PowerPoint. It now uses the first colour of the gradient.
- A background colour on a table header or row (`<thead>`, `<tr>`) now reaches its cells, so white header text is no
  longer white on white. A see-through row colour is mixed with the plain colour behind the table; when that colour
  cannot be told (a picture, a gradient or a separate layer is behind it), the cell is left clear, as in 0.1.0.
- Body text that runs over several lines now wraps inside its box, and shrinks if it has to, instead of keeping the
  browser's line breaks. Adding words no longer pushes it off the slide. Headings, lists, code and explicit line breaks
  keep their lines.
- Marp: one slide is one page. Before, a slide with a background image became several pages, some of them blank. Split
  backgrounds (`![bg left]`, `![bg right:40%]`) and the page numbers on those slides are kept, also with
  `--backdrop never`.
- KaTeX formulas become pictures instead of broken vertical text. Inside table cells they stay text.
- The check counts text that cannot be seen (fully transparent, or the same colour as what is behind it) as lost. When
  the slides were found by guessing, the summary no longer says "all words kept".
- One copy of puppeteer-core instead of two. In this repository `npm audit` reports 0 vulnerabilities. Installing the
  package still reports 4 high, all from image-size under dom-to-pptx → pptxgenjs.
- The benchmark can be rerun: [bench/](bench/RESULTS.md) has the deck list with commits and SHA-256, a replay script,
  the result for each deck and 14 stress-test decks.

Changed:

- Needs Node.js 22.12 or newer (was 20), because of puppeteer-core 25.

Still not supported or not tested:

- Slidev is not supported. A running Slidev deck may load only a few slides; the report says so. Use
  `slidev export --format pptx`.
- Formulas are pictures, not editable equations. Their words count as missing in the report, so a deck with formulas
  exits with code 1.
- Windows, Linux and WPS have not been tested. The changes in this release were checked with LibreOffice and macOS
  Quick Look, not in PowerPoint.
- A box whose text is taller than the box itself may be shrunk a lot when it is opened.

## 0.1.0 (2026-12-10)

First release.

---

## 中文

### 0.2.0（2026-12-17）

修好的：

- 渐变字（比如 Tailwind 的 `bg-clip-text text-transparent`）以前写成全透明的字，在 PowerPoint 里看不见。现在取渐变的第一个颜色。
- 表头、表格行（`<thead>`、`<tr>`）上的底色现在会传到单元格，表头不再是白底白字。半透明的行色先和表格后面的纯色叠好再写进去；后面是图片、渐变或另一个图层、判断不出颜色时，单元格留空不填，和 0.1.0 一样。
- 跨几行的正文现在在框里自动换行，放不下时缩小字号，不再照搬浏览器里的折行。加字不会冲出页面。标题、列表、代码和手动换行保留原来的行。
- Marp：一张幻灯片就是一页。以前带背景图的页会拆成几页，有的是空白页。分栏背景（`![bg left]`、`![bg right:40%]`）和这些页上的页码都保留，加 `--backdrop never` 时也一样。
- KaTeX 公式转成图片，不再碎成竖排的字。表格单元格里的公式仍是文字。
- 核对时把看不见的字（全透明，或和后面同色）算作丢失。页面是推断出来的时候，摘要不再说 all words kept。
- puppeteer-core 只留一份。本仓库里 `npm audit` 是 0 个漏洞；从 npm 安装时仍报 4 个 high，都来自 dom-to-pptx → pptxgenjs 下面的 image-size。
- 基准可以复跑：[bench/](bench/RESULTS.md) 里有带提交号和 SHA-256 的稿子清单、复跑脚本、每份结果，以及 14 份压力试稿。

改了的：

- 需要 Node.js 22.12 以上（以前是 20），因为 puppeteer-core 25 要求。

还不支持、没测过的：

- 不支持 Slidev。正在放映的 Slidev 稿可能只加载了几页，报告会提示；请用 `slidev export --format pptx`。
- 公式只能是图片，不是可编辑的公式。报告把图里的字算作缺失，所以有公式的稿子退出码是 1。
- 没在 Windows、Linux、WPS 上测过。这一版的改动用 LibreOffice 和 macOS 快速查看核对过，没有在 PowerPoint 里打开核对。
- 字比框还高的文本框，打开时可能被缩得很小。

### 0.1.0（2026-12-10）

第一版。
