/** Faults found by looking at results, one check each. Needs an installed browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { convert } from '../src/core/index.js';

test('pictures stay where their style puts them, at the size it gives them', { timeout: 90_000 }, async () => {
  const { pptx, slides, size } = await convert(fileURLToPath(new URL('./fixtures/placed-pictures.html', import.meta.url)));
  assert.deepEqual(size, { w: 1920, h: 1080 });
  assert.deepEqual(slides.flatMap((s) => s.warnings), [], 'no drawing came out empty');
  const zip = await JSZip.loadAsync(pptx);
  const cx = Number(/<p:sldSz[^>]*\bcx="(\d+)"/.exec(await zip.file('ppt/presentation.xml').async('string'))[1]);
  const xml = await Promise.all([1, 2].map((n) => zip.file(`ppt/slides/slide${n}.xml`).async('string')));
  const boxes = (x, tag) => [...x.matchAll(new RegExp(`<p:${tag}>[\\s\\S]*?</p:${tag}>`, 'g'))].map(([p]) => {
    const [, x0, y0, w, h] = /<a:off x="(-?\d+)" y="(-?\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"/.exec(p).map(Number);
    return [x0, y0, w, h].map((v) => Math.round((v / cx) * 1920));
  });
  const near = (list, want) => list.some((b) => b.every((v, k) => Math.abs(v - want[k]) <= 3));
  const first = boxes(xml[0], 'pic');
  for (const want of [[1620, 600, 200, 120], [880, 460, 160, 160]]) assert.ok(near(first, want), `${want} in ${JSON.stringify(first)}`);
  assert.ok(first.some(([, , w, h]) => Math.abs(w - 240) < 3 && Math.abs(h - 100) < 3), JSON.stringify(first));
  const sign = boxes(xml[1], 'pic');
  assert.ok(sign.some(([, , w, h]) => Math.abs(w - 56) < 3 && Math.abs(h - 42) < 3), `the sign is 56 x 42: ${JSON.stringify(sign)}`);
  assert.ok(near(boxes(xml[1], 'sp'), [0, 80, 1920, 4]), 'the rule spans the slide');
  const words = [...xml[1].matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join('');
  assert.match(words, /twice a day, always\./);
});

test('late background pictures and embedded pages are waited for, and those that never come are named', { timeout: 90_000 }, async (t) => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="32" height="64" fill="#c00"/><rect x="32" width="32" height="64" fill="#00c"/></svg>';
  const deck = `<!doctype html><style>body{margin:0}section{display:none;position:absolute;inset:0;background-size:cover}section.on{display:block}h1{margin:40px}iframe{border:0}</style>
    <section class="slide on"><h1>First</h1></section>
    <section class="slide" style="background-image:url(late.svg)"><h1>Late</h1></section>
    <section class="slide" style="background-image:url(gone.svg)"><h1>Gone</h1></section>
    <section class="slide"><h1>Frames</h1><iframe src="page.html" width="400" height="300"></iframe><iframe src="none.html" width="400" height="300"></iframe></section>
    <section class="slide"><h1>Last</h1></section>
    <script>const all=[...document.querySelectorAll('section')];let n=0;addEventListener('keydown',(e)=>{const d=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0;n=Math.max(0,Math.min(all.length-1,n+d));all.forEach((s,i)=>s.classList.toggle('on',i===n))})</script>`;
  const answers = { '/': [0, 'text/html', deck], '/late.svg': [2500, 'image/svg+xml', svg], '/page.html': [1500, 'text/html', '<body style="background:#0a0">Page'] };
  const server = http.createServer((req, res) => {
    const [wait, type, body] = answers[req.url] ?? [0, 'text/plain', null];
    setTimeout(() => res.writeHead(body === null ? 404 : 200, { 'content-type': type }).end(body ?? 'no'), wait);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { slides, pptx } = await convert(`http://127.0.0.1:${server.address().port}/`);
  assert.deepEqual(slides.map((s) => s.backdrop), [false, true, false, false, false]);
  assert.deepEqual(slides.map((s) => s.warnings), [[], [], ['A picture did not load: gone.svg'], ['An embedded page did not load: none.html'], []]);
  const rels = await (await JSZip.loadAsync(pptx)).file('ppt/slides/_rels/slide4.xml.rels').async('string');
  assert.match(rels, /image/, 'the embedded page that came is there as a picture');
});

test('a grid centres what it holds, and a short slide starts at the top of its page', { timeout: 90_000 }, async () => {
  const { pptx, size } = await convert(fileURLToPath(new URL('./fixtures/grid-stack.html', import.meta.url)));
  assert.deepEqual(size, { w: 1280, h: 720 });
  const zip = await JSZip.loadAsync(pptx);
  const cx = Number(/<p:sldSz[^>]*\bcx="(\d+)"/.exec(await zip.file('ppt/presentation.xml').async('string'))[1]);
  const boxes = async (n) => [...(await zip.file(`ppt/slides/slide${n}.xml`).async('string')).matchAll(/<a:off x="(-?\d+)" y="(-?\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"/g)]
    .map(([, ...v]) => v.map((k) => Math.round((Number(k) / cx) * 1280)));
  const has = (list, want) => assert.ok(list.some((b) => b.every((v, k) => Math.abs(v - want[k]) <= 3)), `${want} in ${JSON.stringify(list)}`);
  const first = await boxes(1);
  for (const want of [[440, 160, 400, 400], [540, 260, 200, 200], [590, 310, 100, 100]]) has(first, want);
  for (const n of [1, 2, 3]) has(await boxes(n), [40, 0, 1200, 48]);
});

test('mixed weights stay apart, a heavy typeface bolds its own letters only, code shown in steps is shown at once', { timeout: 90_000 }, async () => {
  const { pptx, slides } = await convert(fileURLToPath(new URL('./fixtures/weights-code.html', import.meta.url)));
  assert.equal(slides.length, 2);
  const zip = await JSZip.loadAsync(pptx);
  const xml = await Promise.all([1, 2].map((n) => zip.file(`ppt/slides/slide${n}.xml`).async('string')));
  const runs = (x) => [...x.matchAll(/<a:r>([\s\S]*?)<\/a:r>/g)].map(([, r]) => ({ t: /<a:t>([^<]*)/.exec(r)?.[1] ?? '', b: /<a:rPr[^>]*\bb="1"/.test(r), alpha: /<a:alpha/.test(r), size: Number(/\bsz="(\d+)"/.exec(r)?.[1]) }));
  const bold = runs(xml[0]).filter((r) => r.b).map((r) => r.t).join('|');
  for (const want of ['a clear end', 'loud words', 'handoff', 'Only letters']) assert.match(bold, new RegExp(want));
  assert.doesNotMatch(bold, /plain|Quiet|calm|[\u4e00-\u9fff]/);
  const code = runs(xml[1]).filter((r) => /line\d+\(\)/.test(r.t));
  assert.equal(code.length, 24, 'every line once');
  assert.ok(code.every((r) => !r.alpha), 'no line is dimmed');
  const size = /<p:sldSz[^>]*\bcy="(\d+)"/.exec(await zip.file('ppt/presentation.xml').async('string'))[1];
  assert.ok(code[0].size * 127 * 24 < (size * 300) / 1080, `24 lines of ${code[0].size} fit in the box`);
  assert.deepEqual(slides[1].warnings, []);
});
