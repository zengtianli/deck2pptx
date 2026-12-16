import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import JSZip from 'jszip';
import { compareText, verify } from '../src/verify.js';

// pptxgenjs comes with dom-to-pptx, so these are the same kind of files the tool produces.
const require = createRequire(createRequire(import.meta.url).resolve('dom-to-pptx'));
const PptxGenJS = require('pptxgenjs');

const PIXEL = 'image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const FULL = { x: 0, y: 0, w: 13.333, h: 7.5 };

/** Build a pptx with one callback per slide. */
async function deck(...painters) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  for (const paint of painters) await paint(pptx.addSlide(), pptx);
  return pptx.write({ outputType: 'nodebuffer' });
}

const box = (text, extra = {}) => (slide) => slide.addText(text, { x: 1, y: 1, w: 8, h: 2, ...extra });

test('invisible ink is lost on the slide, shape and table cell', async () => {
  const pptx = await deck(
    box('Paper', { color: 'FFFFFF' }),
    box('Card', { color: '123456', fill: { color: '123456' } }),
    s => s.addTable([['Cell']], { color: 'FFFFFF', fill: 'FFFFFF' }),
    box('Visible', { color: 'FFFFFF', fill: { color: '000000' } }),
  );
  const report = await verify(pptx, ['Paper', 'Card', 'Cell', 'Visible'].map(text => ({ text })));
  assert.deepEqual(report.slides.map(s => s.coverage), [0, 0, 0, 1]);
  for (const s of report.slides.slice(0, 3)) assert.match(s.warnings.join(), /matching its background/);
});

/** Rewrite one part of a finished pptx. */
async function edit(pptx, part, change) {
  const zip = await JSZip.loadAsync(pptx);
  if (change) zip.file(part, change(await zip.file(part).async('string')));
  else zip.remove(part);
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('full coverage, in English and Chinese', async () => {
  const pptx = await deck(box('Quarterly review & <outlook>'), (s) => {
    s.addText([{ text: '星空' }, { text: '模型', options: { bold: true } }, { text: '  验证' }], { x: 1, y: 1, w: 5, h: 1 });
    s.addText('2026', { x: 1, y: 3, w: 5, h: 1 });
  });
  const res = await verify(pptx, [
    { index: 1, text: 'Quarterly review & <outlook>' },
    { index: 2, text: '2026 星空模型验证' },
  ]);
  assert.deepEqual(res.warnings, []);
  assert.deepEqual(res.slides.map((s) => s.coverage), [1, 1]);
  assert.deepEqual(res.slides.map((s) => s.objects), [1, 2]);
  assert.deepEqual(res.slides.flatMap((s) => s.warnings), []);
  assert.equal(res.ok, true);
});

test('a blank slide is reported', async () => {
  const pptx = await deck(box('One'), () => {}, box('Three'));
  const res = await verify(pptx, [{ text: 'One' }, { text: 'Two' }, { text: 'Three' }]);
  assert.equal(res.ok, false);
  assert.deepEqual(res.slides.map((s) => s.coverage), [1, 0, 1]);
  assert.equal(res.slides[1].index, 2);
  assert.match(res.slides[1].warnings.join(), /blank/);
  assert.equal(res.slides[0].warnings.length + res.slides[2].warnings.length, 0);
});

test('a slide holding only a background is blank, even when the source had no text', async () => {
  const pptx = await deck(
    (s) => { s.background = { color: '223344' }; },
    (s, p) => s.addShape(p.ShapeType.rect, { ...FULL, fill: { color: '808080' } }),
    (s) => s.addText('', { x: 1, y: 1, w: 1, h: 1 }),
  );
  const res = await verify(pptx, [{ text: '' }, { text: '' }, { text: '' }]);
  for (const s of res.slides) assert.match(s.warnings.join(), /blank/, `slide ${s.index}`);
  assert.equal(res.ok, false);
});

test('a slide that is only a picture or a drawing is not blank when the source had no text', async () => {
  const pptx = await deck(
    (s) => s.addImage({ data: PIXEL, ...FULL }),
    (s, p) => s.addShape(p.ShapeType.rect, { x: 1, y: 1, w: 2, h: 2, fill: { color: '808080' } }),
    (s) => s.addTable([['a']], { x: 1, y: 1, w: 4 }),
    (s) => { s.background = { data: PIXEL }; },
  );
  const res = await verify(pptx, [{ text: '' }, { text: '' }, { text: 'a' }, { text: '' }]);
  assert.deepEqual(res.slides.flatMap((s) => s.warnings), []);
  assert.equal(res.ok, true);
  assert.equal(res.slides[0].pictures, 1);
});

test('text that became part of a picture is lost text', async () => {
  const pptx = await deck((s) => s.addImage({ data: PIXEL, ...FULL, altText: 'The whole story' }));
  const res = await verify(pptx, [{ text: 'The whole story' }]);
  assert.equal(res.slides[0].coverage, 0);
  assert.match(res.slides[0].warnings.join(), /none of the text.*The whole story/);
  assert.equal(res.ok, false);
});

test('missing slides are reported, at the end and in the package', async () => {
  const pptx = await deck(box('One'), box('Two'));
  const short = await verify(pptx, [{ text: 'One' }, { text: 'Two' }, { text: 'Three' }, { text: '' }]);
  assert.equal(short.ok, false);
  assert.deepEqual(short.slides.map((s) => s.coverage), [1, 1, 0, 0]);
  for (const s of short.slides.slice(2)) assert.match(s.warnings.join(), /missing/);

  const gone = await verify(await edit(pptx, 'ppt/slides/slide2.xml'), [{ text: 'One' }, { text: 'Two' }]);
  assert.match(gone.slides[1].warnings.join(), /missing/);
  assert.equal(gone.ok, false);
});

test('a slide dropped in the middle does not pass', async () => {
  const pptx = await deck(box('Alpha apples'), box('Charlie cherries'));
  const res = await verify(pptx, [{ text: 'Alpha apples' }, { text: 'Bravo bananas' }, { text: 'Charlie cherries' }]);
  assert.equal(res.ok, false);
  assert.ok(res.slides[1].coverage < 0.5);
  assert.match(res.slides[2].warnings.join(), /missing/);
});

test('extra slides are reported', async () => {
  const res = await verify(await deck(box('One'), box('Two')), [{ text: 'One' }]);
  assert.equal(res.ok, false);
  assert.match(res.warnings.join(), /has 2 slides, the deck has 1/);
});

test('slide order comes from the presentation, not from file names', async () => {
  const pptx = await edit(await deck(box('First'), box('Second')), 'ppt/presentation.xml', (xml) => {
    const ids = xml.match(/<p:sldId [^>]*>/g);
    assert.equal(ids.length, 2);
    return xml.replace(ids.join(''), ids.reverse().join(''));
  });
  const res = await verify(pptx, [{ text: 'Second' }, { text: 'First' }]);
  assert.equal(res.ok, true);
});

test('partly lost text gives the share and an example', async () => {
  const res = await verify(await deck(box('Kept sentence here.')), [{ text: 'Kept sentence here. Lost paragraph below.' }]);
  const [slide] = res.slides;
  assert.equal(res.ok, false);
  assert.ok(slide.coverage > 0.45 && slide.coverage < 0.55, String(slide.coverage));
  assert.match(slide.warnings.join(), /% of the text was kept.*Lost paragraph below/);
  assert.deepEqual(slide.missing, ['Lost paragraph below.']);
});

test('one missing word in a long slide is still a loss', async () => {
  const text = Array.from({ length: 60 }, (_, i) => `sentence${i}`).join(' ');
  const pptx = await deck(box(text));
  const res = await verify(pptx, [{ text: `${text} unseen` }]);
  assert.ok(res.slides[0].coverage > 0.97 && res.slides[0].coverage < 1);
  assert.match(res.slides[0].warnings.join(), /"unseen"/);
  assert.equal(res.ok, false);
});

test('text outside the slide or fully transparent does not count', async () => {
  const pptx = await deck(
    (s) => { box('Here')(s); s.addText('Far away', { x: 20, y: 1, w: 3, h: 1 }); },
    box('Ghost', { color: 'FF0000', transparency: 100 }),
  );
  const res = await verify(pptx, [{ text: 'Here Far away' }, { text: 'Ghost' }]);
  assert.ok(res.slides[0].coverage < 0.6);
  assert.match(res.slides[0].warnings.join(), /outside the slide/);
  assert.equal(res.slides[1].coverage, 0);
  assert.equal(res.ok, false);
});

test('speaker notes', async () => {
  const pptx = await deck((s) => { box('One')(s); s.addNotes('Say hello first'); }, box('Two'));
  const res = await verify(pptx, [{ text: 'One', notes: 'Say hello first' }, { text: 'Two', notes: 'Do not forget' }]);
  assert.deepEqual(res.slides[0].warnings, []);
  assert.match(res.slides[1].warnings.join(), /notes/);
  // Text that is only in the notes is not on the slide.
  const only = await verify(await deck((s) => { box('One')(s); s.addNotes('Body text'); }), [{ text: 'One Body text' }]);
  assert.ok(only.slides[0].coverage < 0.5);
});

test('a picture whose file is gone, and damaged slide XML', async () => {
  const pptx = await deck((s) => { box('Pic')(s); s.addImage({ data: PIXEL, x: 1, y: 4, w: 1, h: 1 }); });
  const zip = await JSZip.loadAsync(pptx);
  const media = Object.keys(zip.files).find((f) => /^ppt\/media\/.*\.png$/.test(f));
  const broken = await verify(await edit(pptx, media), [{ text: 'Pic' }]);
  assert.match(broken.slides[0].warnings.join(), /1 picture cannot be shown/);

  for (const change of [(x) => x.replace('</p:spTree>', ''), (x) => x.replace('Pic', 'P\u0001ic'), (x) => x.replace('Pic', 'a < b')]) {
    const res = await verify(await edit(pptx, 'ppt/slides/slide1.xml', change), [{ text: 'Pic' }]);
    assert.match(res.slides[0].warnings.join(), /damaged/);
    assert.equal(res.ok, false);
  }
});

test('a file that is not a pptx, and an empty list of slides, never pass', async () => {
  for (const bytes of [Buffer.from('not a zip'), Buffer.alloc(0), await new JSZip().file('a.txt', 'x').generateAsync({ type: 'nodebuffer' })]) {
    const res = await verify(bytes, [{ text: 'One' }]);
    assert.equal(res.ok, false);
    assert.match(res.warnings.join(), /could not be read back/);
    assert.equal(res.slides[0].coverage, 0);
  }
  assert.equal((await verify(await deck(box('One')), [])).ok, false);
});

test('compareText', () => {
  const share = (a, b) => { const r = compareText(a, b); return r.kept / r.chars; };
  assert.equal(share('Hello World', 'WORLD\nhello'), 1); // order and case
  assert.equal(share('H e l l o', 'Hello'), 1);
  assert.equal(share('Hello', 'H\ne\nl\nl\no'), 1); // one box per letter
  assert.equal(share('共享模型验证结果', '模型验证结果\n共享'), 1); // split over two boxes
  assert.equal(share('ﬁne ①', 'fine 1'), 1); // compatibility forms
  assert.equal(share('no no no', 'no'), 2 / 6); // repeats are counted
  assert.ok(share('completely different words', 'zxqj vvkp bbnn mmlk') < 0.1);
  assert.ok(share('今天的结论非常重要', '昨日会议记录如下所示') < 0.2);
  assert.equal(compareText('', 'anything').chars, 0);
});

test('compareText stays quick on a wall of text', () => {
  const source = Array.from({ length: 4000 }, (_, i) => `word${(i * 7919) % 4001}`).join(' ');
  const target = source.split(' ').reverse().join('\n');
  const start = performance.now();
  const { kept, chars } = compareText(source, target);
  assert.equal(kept, chars);
  assert.ok(performance.now() - start < 5000);
});

test('XML that PowerPoint would refuse is reported', async () => {
  const good = await deck(box('Hello'));
  const part = 'ppt/slides/slide1.xml';
  for (const change of [
    (x) => x.replace('Hello', 'Hello & more'),
    (x) => x.replace('Hello', 'Hello&#x1;'),
    (x) => x.replace('<p:sp>', '<p:sp a="1" a="2">'),
    (x) => x.replace('Hello', '</a:t></a:r><a:r><a:rPr><a:hlinkClick r:id="rIdNowhere"/></a:rPr><a:t>Hello'),
  ]) {
    const res = await verify(await edit(good, part, change), [{ text: 'Hello' }]);
    assert.equal(res.ok, false);
    assert.match(res.slides[0].warnings.join(), /damaged/);
  }
});
