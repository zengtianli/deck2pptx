import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { convert } from '../src/core/index.js';

async function render(t, html, opts) {
  const dir = await mkdtemp(join(tmpdir(), 'd2p-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'index.html');
  await writeFile(file, '<meta charset="utf-8">' + html);
  const data = await convert(file, opts);
  const zip = await JSZip.loadAsync(data.pptx);
  return { ...data, zip, xml: await zip.file('ppt/slides/slide1.xml').async('string') };
}

test('gradient ink, row fills, prose reflow and KaTeX pictures', async t => {
  const { xml } = await render(t, '<style>.slide{width:960px;height:540px} p{width:220px;font:20px Arial}</style>' +
    '<section class="slide"><h1 style="background:linear-gradient(#123abc,#fff);background-clip:text;color:transparent">Title</h1>' +
    '<table style="color:white"><thead style="background:#173456"><tr><th>Head</th></tr></thead>' +
    '<tbody><tr style="background:#234567"><td>Row</td></tr></tbody></table>' +
    '<p>Words that continue on the next line in the browser and in the exported file.</p>' +
    '<p>First<br>Second</p><span class="katex-display" style="display:block"><span class="katex">Equation</span></span></section>');
  assert.match(xml, /val="123ABC"/i);
  for (const hex of ['173456', '234567']) assert.ok(xml.split('<a:tc>').slice(1).some(c => c.split('</a:tc>')[0].includes(hex)));
  const shapes = xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g);
  const body = shapes.find(s => s.includes('Words'));
  assert.match(body, /wrap="square"/);
  assert.match(body, /<a:normAutofit\/>/);
  assert.doesNotMatch(body, /<a:br/);
  assert.match(shapes.find(s => s.includes('First')), /First.*<a:p>.*Second/);
  assert.match(xml, /<p:pic>/);
  assert.doesNotMatch(xml, /Equation/);
});

test('Marp counts SVGs, including layered slides', async t => {
  const { slides } = await render(t, ['One', 'Two'].map(word =>
    '<svg data-marpit-svg width="800" height="450">' + ['background', 'content', 'pseudo'].map(layer =>
      '<foreignObject width="800" height="450"><section style="width:800px;height:450px" data-marpit-advanced-background="' +
      layer + '">' + (layer === 'content' ? word : '') + '</section></foreignObject>').join('') + '</svg>').join(''));
  assert.deepEqual(slides.map(s => s.text.trim()), ['One', 'Two']);
});

test('formulas in table cells stay words, see-through rows are mixed with the page', async t => {
  const { xml } = await render(t, '<style>.slide{width:960px;height:540px;background:#0f172a;color:#e2e8f0;font:20px Arial}' +
    'td{padding:6px}</style><section class="slide"><table><tbody>' +
    '<tr style="background:rgba(255,255,255,0.06)"><td>Zebra</td><td><p>Cell <span class="katex">beta</span></p></td></tr>' +
    '</tbody></table></section>');
  const cells = xml.split('<a:tc>').slice(1).map(c => c.split('</a:tc>')[0]);
  assert.match(cells[1], /Cell/);
  assert.match(cells[1], /beta/);
  for (const cell of cells) {
    const fill = /<a:tcPr[\s\S]*?<a:solidFill><a:srgbClr val="(\w{6})"/.exec(cell)?.[1];
    assert.ok(fill, 'the row colour reaches the cell');
    // Laid on the dark page, not on white: the light words stay readable.
    for (const at of [0, 2, 4]) assert.ok(parseInt(fill.slice(at, at + 2), 16) < 0x40, fill);
  }
});

test('Marp split background, its page number and a formula inside the drawing', async t => {
  const layer = (kind, attrs, body) => `<foreignObject ${attrs}><section data-marpit-advanced-background="${kind}" ` +
    `data-marpit-pagination="2" style="width:100%;height:100%;position:relative;box-sizing:border-box;padding:40px">${body}</section></foreignObject>`;
  const { slides, xml, zip } = await render(t, '<style>body{margin:0;font:28px Arial}' +
    'section[data-marpit-advanced-background="pseudo"]::after{content:attr(data-marpit-pagination);position:absolute;right:30px;bottom:20px}</style>' +
    '<svg data-marpit-svg viewBox="0 0 1280 720" width="640" height="360">' +
    layer('background', 'width="1280" height="720"', '<figure style="margin:0;position:absolute;left:0;top:0;width:40%;height:100%;background:#c03"></figure>') +
    layer('content', 'x="40%" width="60%" height="720"', '<h2>Split</h2><p>Mass <span class="katex">E=mc2</span> here</p>') +
    layer('pseudo', 'width="1280" height="720"', '') + '</svg>');
  assert.equal(slides.length, 1);
  assert.ok(slides[0].backdrop, 'the picture beside the words is behind them');
  assert.match(xml, /<a:t>2<\/a:t>/);
  assert.match(xml, /<p:pic>/);
  assert.deepEqual(slides[0].warnings.filter(w => /empty/.test(w)), []);
  const width = Number(/<p:sldSz cx="(\d+)"/.exec(await zip.file('ppt/presentation.xml').async('string'))[1]);
  const title = xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g).find(s => s.includes('Split'));
  assert.ok(Number(/<a:off x="(\d+)"/.exec(title)[1]) > width * 0.4, 'the words stay on the right');
});

test('a see-through row over a dark layer beside the table is left clear', async t => {
  const { xml } = await render(t, '<style>body{margin:0;background:#fff}.slide{position:relative;width:960px;height:540px;font:20px Arial}' +
    '.bg{position:absolute;inset:0;background:#0f172a}.content{position:relative;padding:40px;color:#e2e8f0}td{padding:6px}</style>' +
    '<section class="slide"><div class="bg"></div><div class="content"><table><tbody>' +
    '<tr style="background:rgba(255,255,255,0.08)"><td>Layered</td><td>11</td></tr></tbody></table></div></section>');
  const cells = xml.split('<a:tc>').slice(1).map(c => c.split('</a:tc>')[0]);
  assert.equal(cells.length, 2);
  for (const cell of cells) {
    const own = (/<a:tcPr[\s\S]*?<\/a:tcPr>/.exec(cell)?.[0] ?? '').replace(/<a:ln[LRTB][\s\S]*?<\/a:ln[LRTB]>/g, '');
    // The dark colour is not on an ancestor: mixing with the white body would hide the light words.
    assert.ok(!/<a:solidFill><a:srgbClr val="\w{6}"\/>/.test(own), own);
  }
});

test('Marp background pictures are kept when no backdrop is photographed', async t => {
  const dot = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#c03"/></svg>');
  const layer = (kind, attrs, body) => `<foreignObject ${attrs}><section data-marpit-advanced-background="${kind}" ` +
    `style="width:100%;height:100%;position:relative;box-sizing:border-box;padding:40px">${body}</section></foreignObject>`;
  const { slides, xml } = await render(t, '<style>body{margin:0;font:28px Arial}</style>' +
    '<svg data-marpit-svg viewBox="0 0 1280 720" width="640" height="360">' +
    layer('background', 'width="1280" height="720"', `<figure style="margin:0;position:absolute;left:0;top:0;width:40%;height:100%;background:url(${dot}) center/cover"></figure>`) +
    layer('content', 'x="40%" width="60%" height="720"', '<h2>Split</h2>') +
    layer('pseudo', 'width="1280" height="720"', '') + '</svg>', { backdrop: 'never' });
  assert.equal(slides.length, 1);
  assert.equal(slides[0].backdrop, false);
  assert.match(xml, /<p:pic>/);
  assert.match(xml, /Split/);
});

test('one browser dependency and a reproducible benchmark inventory', async () => {
  const read = async f => JSON.parse(await readFile(new URL('../' + f, import.meta.url)));
  const pkg = await read('package.json');
  assert.match(pkg.dependencies.puppeteer, /^npm:puppeteer-core@25/);
  assert.ok(!pkg.dependencies['puppeteer-core']);
  const manifest = await read('bench/decks.json');
  const results = await read('bench/results.json');
  const samples = manifest.filter(d => !d.repo);
  assert.deepEqual(samples.map(d => d.id + '.html'), (await readdir(new URL('../bench/samples/', import.meta.url))).filter(f => f.endsWith('.html')).sort());
  for (const d of manifest.filter(d => d.repo)) {
    assert.match(d.commit, /^[a-f0-9]{40}$/);
    assert.match(d.sha256, /^[a-f0-9]{64}$/);
  }
  const publicDecks = manifest.filter(d => d.repo && d.pages);
  const sum = (rows, key) => rows.reduce((a, r) => a + r[key], 0);
  assert.deepEqual([publicDecks.length, sum(publicDecks, 'pages'), samples.length, sum(samples, 'pages')], [28, 336, 14, 77]);
  assert.deepEqual(results.map(r => r.id), manifest.map(d => d.id));
  const upstream = results.filter(r => r.upstream).map(r => r.upstream);
  assert.deepEqual([upstream.length, sum(upstream, 'pages'), sum(upstream, 'blank')], [12, 70, 31]);
  for (const name of ['README.md', 'README.zh-CN.md']) {
    const doc = await readFile(new URL('../' + name, import.meta.url), 'utf8');
    for (const term of ['336', '99.9%', '31', '70', 'WPS', 'Windows', 'Slidev', '--pptx-editable', 'KaTeX', 'bench/RESULTS.md']) assert.ok(doc.includes(term), term);
  }
});
