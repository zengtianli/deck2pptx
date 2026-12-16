# deck2pptx

[English](README.md)

把 HTML 演示稿（比如 AI 做的）转成可以编辑的 PowerPoint 文件，再把文件读回来，核对已找到的页面和文字。图片和版面要你自己看一遍。

    npx deck2pptx deck.html

转换本身由 [dom-to-pptx](https://github.com/atharva9167j/dom-to-pptx) 完成（作者 Atharva Dharmendra Jagtap 及贡献者，MIT 许可），它负责把网页元素变成 PowerPoint 对象。deck2pptx 做的是前后的事：识别页面（包括翻到才显示的页），处理 PowerPoint 画不出来的背景，最后核对结果。

![左：浏览器里的原稿；右：同一页在 PowerPoint 里](docs/before-after.png)

右边的字是文字，卡片是形状，表格是表格，星空是垫在底下的一张图。原稿在 [examples/starlight.html](examples/starlight.html)。

在 [28 份公开稿、336 页的基准](bench/RESULTS.md)里，每份稿子至少有 99.9% 的原文字符能在 PPTX 里作为文字找到。这个比例只衡量文字是否写进文件，不能说明文字一定看得见、版面一定正确。另测的 14 份试稿有几份低于这个比例，公式转图的影响尤其明显。

## 用法

需要 Node.js 22.12 以上，以及 Chrome、Edge 或 Chromium。不会另外下载浏览器。装在不常见的位置时，设环境变量 `CHROME_PATH`。

    npx deck2pptx deck.html                         # 在原稿旁边生成 deck.pptx
    npx deck2pptx https://example.com/deck -o out.pptx
    npx deck2pptx deck.html --selector ".page"      # 找不到页时，指明哪个元素是一页

| 选项 | |
|---|---|
| `-o, --output <文件>` | 写到哪里。 |
| `--selector <css>` | 自动找不到页时，指明哪个元素是一页。 |
| `--size <宽x高>` | 页面尺寸（CSS 像素），如 `1280x720`。默认自动识别。 |
| `--backdrop auto\|always\|never` | PowerPoint 画不出来的背景改用图片。`auto` 只在需要时用。 |
| `--force` | 覆盖已有文件。不加就不覆盖。 |
| `--report <文件>` | 另存一份报告，`.json` 或 Markdown。 |
| `--json` | 以 JSON 输出报告。 |

退出码：`0` 已找到的页面里没发现问题；`1` 已生成，但有内容丢失（报告写明是哪几页）；`2` 没有生成文件。

想让编程助手来用，把 [skill/SKILL.md](skill/SKILL.md) 给它。

## 哪些还能编辑

| 原稿里 | PowerPoint 里 |
|---|---|
| 文字 | 文字 |
| 色块、边框、圆角、纯色、简单渐变 | 形状 |
| 图片 | 图片 |
| canvas、WebGL、视频背景，多层或径向渐变 | 垫在页面底下的一张图片，上面的文字仍是文字 |
| 用 canvas 画的图表和图形 | 图片 |
| 动画、逐步出现 | 不保留，每页按最终状态转换 |

## 为什么不用别的工具？

手里只有提纲时，可以直接让模型生成 PPTX。deck2pptx 适合已有 HTML 稿、还要交一份可编辑文件的情况。有 Marp 源稿可以先试 Marp CLI 的 `--pptx-editable`。Slidev 建议用自带的 `slidev export --format pptx`。

dom-to-pptx 自带命令行，选对选择器也能转出不少稿子。[同一组 12 份试稿](bench/RESULTS.md)给它指定选择器后，输出的 70 页里有 31 页空白，主要出现在隐藏非当前页的稿子里。deck2pptx 自动识别出 69 页，没有空白页。相差的一页来自 reveal.js 的父级章节，前者的选择器也选中了它。

## 局限

- 只在 macOS 上测过。Windows、Linux 和 WPS 都没测过。
- 暂不支持 Slidev。演示页面可能只加载当前页附近的几页。
- 渐变字取实色。KaTeX 公式转为图片，混排时可能连同所在段落或列表一起转图，报告会把图里的文字计作缺失。表格单元格里的公式仍是文字，读起来可能是碎的。
- 能匹配到原文段落的多行正文框会自动换行。标题、列表、代码、手动换行和未匹配的文本框可能保留固定行。大幅加字仍可能压住其他内容。
- 核对的是页数和文字（含备注）。没加载出来的图片会报告，但图片和版面对不对没有核对，发出去之前自己翻一遍。
- 打开文件的电脑上没装原稿的网络字体时会换成别的字体，换行可能不同。
- 明明有很多页却只找到一页时，用 `--selector` 指明。
- 转换时会运行原稿自带的脚本，用的是带沙箱的无界面浏览器和空白配置。原稿只能读取它所在文件夹（含子文件夹）里的网页类文件（页面、数据、样式、脚本、图片、字体、音视频），读不到磁盘上的其他文件，但可以联网，也就可能把这些文件发出去。不信任的稿子先单独放一个文件夹，并且只转换你愿意在浏览器里打开的稿子。

## 更新记录

见 [CHANGELOG.md](CHANGELOG.md#中文)。

## 许可

MIT。dom-to-pptx 为 MIT 许可，© Atharva Dharmendra Jagtap 及贡献者。
