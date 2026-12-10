# deck2pptx

[English](README.md)

把 HTML 演示稿（比如 AI 做的）转成可以编辑的 PowerPoint 文件，再把文件读回来，核对页数和文字齐不齐。图片和版面要你自己看一遍。

    npx github:zengtianli/deck2pptx deck.html

转换本身由 [dom-to-pptx](https://github.com/atharva9167j/dom-to-pptx) 完成（作者 Atharva Dharmendra Jagtap 及贡献者，MIT 许可），它负责把网页元素变成 PowerPoint 对象。deck2pptx 做的是前后的事：找齐每一页（包括翻到才显示的页），处理 PowerPoint 画不出来的背景，最后核对结果。

![左：浏览器里的原稿；右：同一页在 PowerPoint 里](docs/before-after.png)

右边的字是文字，卡片是形状，表格是表格，星空是垫在底下的一张图。原稿在 [examples/starlight.html](examples/starlight.html)。

拿 GitHub 上公开的 26 份 HTML 演示稿试过，共 324 页：一页没少，每份的文字保住 99.9% 以上。图片和版面很接近，但不完全一样。

## 用法

需要 Node.js 20 以上，以及 Chrome、Edge 或 Chromium。不会另外下载浏览器。装在不常见的位置时，设环境变量 `CHROME_PATH`。

    npx github:zengtianli/deck2pptx deck.html                         # 在原稿旁边生成 deck.pptx
    npx github:zengtianli/deck2pptx https://example.com/deck -o out.pptx
    npx github:zengtianli/deck2pptx deck.html --selector ".page"      # 找不到页时，指明哪个元素是一页

| 选项 | |
|---|---|
| `-o, --output <文件>` | 写到哪里。 |
| `--selector <css>` | 自动找不到页时，指明哪个元素是一页。 |
| `--size <宽x高>` | 页面尺寸（CSS 像素），如 `1280x720`。默认自动识别。 |
| `--backdrop auto\|always\|never` | PowerPoint 画不出来的背景改用图片。`auto` 只在需要时用。 |
| `--force` | 覆盖已有文件。不加就不覆盖。 |
| `--report <文件>` | 另存一份报告，`.json` 或 Markdown。 |
| `--json` | 以 JSON 输出报告。 |

退出码：`0` 页和文字都在，也没发现别的问题；`1` 已生成，但有内容丢失（报告写明是哪几页）；`2` 没有生成文件。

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

## 局限

- 目前只在 macOS 上试过。代码也照顾了 Windows 和 Linux，欢迎反馈。
- 核对的是页数和文字（含备注）。没加载出来的图片会报告，但图片和版面对不对没有核对，发出去之前自己翻一遍。
- 打开文件的电脑上没装原稿的网络字体时会换成别的字体，换行可能不同。
- 明明有很多页却只找到一页时，用 `--selector` 指明。
- 转换时会运行原稿自带的脚本，用的是带沙箱的无界面浏览器和空白配置。原稿只能读取它所在文件夹（含子文件夹）里的网页类文件（页面、数据、样式、脚本、图片、字体、音视频），读不到磁盘上的其他文件，但可以联网，也就可能把这些文件发出去。不信任的稿子先单独放一个文件夹，并且只转换你愿意在浏览器里打开的稿子。

## 许可

MIT。dom-to-pptx 为 MIT 许可，© Atharva Dharmendra Jagtap 及贡献者。
