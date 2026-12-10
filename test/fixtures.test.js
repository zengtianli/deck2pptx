/**
 * Every fixture keeps every slide and its text, in order, on the right slide. Needs an installed Chrome, Edge or Chromium.
 * The expectations are in fixtures/expected.js. The pptx is read straight from its XML, without help from src/.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { convert } from '../src/core/index.js';
import { verify } from '../src/verify.js';
import { charCoverage, squeeze } from '../bench/run.js';
import { launch, photograph } from '../bench/reference.js';
import { fixtures } from './fixtures/expected.js';

const dir = fileURLToPath(new URL('./fixtures/', import.meta.url));
const CJK = /[぀-ヿ㐀-鿿가-힯]/;
const LATIN_ONLY = /^(inter|georgia|arial|helvetica|verdana|times new roman|trebuchet ms|calibri|serif|sans-serif)$/i;

let browser;
before(async () => { browser = await launch(); });
after(async () => { await browser?.close(); });

const decode = (s) => s.replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const attr = (tag, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
const textOf = (xml) => decode([...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(' '));

/** The parts of a pptx these tests look at. */
async function open(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const read = async (p) => (zip.file(p) ? zip.file(p).async('string') : '');
  const relsOf = async (p) => new Map([...(await read(path.posix.join(path.posix.dirname(p), '_rels', `${path.posix.basename(p)}.rels`))).matchAll(/<Relationship\b[^>]*>/g)]
    .map(([r]) => [attr(r, 'Id'), path.posix.join(path.posix.dirname(p), attr(r, 'Target')).replace(/^.*\/ppt\//, 'ppt/')]));
  const main = await read('ppt/presentation.xml');
  const [, cx, cy] = /<p:sldSz[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(main).map(Number);
  const rels = await relsOf('ppt/presentation.xml');
  const slides = [];
  for (const [, id] of main.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)) {
    const file = rels.get(id);
    const xml = await read(file);
    const own = await relsOf(file);
    const pictures = [];
    for (const [pic] of xml.matchAll(/<p:pic>[\s\S]*?<\/p:pic>/g)) {
      const off = /<a:off[^>]*>/.exec(pic)?.[0], ext = /<a:ext [^>]*\bcx=[^>]*>/.exec(pic)?.[0], target = own.get(attr(/<a:blip\b[^>]*>/.exec(pic)?.[0] ?? '', 'r:embed'));
      if (off && ext && target) pictures.push({ x: attr(off, 'x') / cx, y: attr(off, 'y') / cy, w: attr(ext, 'cx') / cx, h: attr(ext, 'cy') / cy, target });
    }
    const bg = /<p:bg>[\s\S]*?<\/p:bg>/.exec(xml)?.[0] ?? '';
    const bgBlip = own.get(attr(/<a:blip\b[^>]*>/.exec(bg)?.[0] ?? '', 'r:embed'));
    if (bgBlip) pictures.unshift({ x: 0, y: 0, w: 1, h: 1, target: bgBlip });
    const notesFile = [...own.values()].find((t) => /notesSlide/.test(t));
    slides.push({ xml, pictures, text: textOf(xml), notes: notesFile ? textOf(await read(notesFile)) : '' });
  }
  return { zip, ratio: cx / cy, cx, cy, slides };
}

/** Read colours from a picture, in the browser: at points (shares of width and height), and how much of it is yellow. */
async function look(bytes, points = []) {
  const type = bytes[0] === 0xff ? 'jpeg' : bytes[0] === 0x3c ? 'svg+xml' : 'png';
  const page = await browser.newPage();
  try {
    return await page.evaluate(async (url, pts) => {
      const img = new Image(); img.src = url; await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let yellow = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && d[i] > 225 && d[i + 1] > 225 && d[i + 2] < 70) yellow++;
      return { yellow, share: (yellow * 4) / d.length, colors: pts.map(([x, y]) => [...d.slice((Math.min(c.height - 1, Math.floor(y * c.height)) * c.width + Math.min(c.width - 1, Math.floor(x * c.width))) * 4).slice(0, 4)]) };
    }, `data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`, points);
  } finally { await page.close(); }
}

for (const f of fixtures) {
  describe(f.file, () => {
    let out, deck;
    before(async () => {
      out = await convert(path.join(dir, f.file), { timeoutMs: 120_000 });
      deck = await open(out.pptx);
    }, { timeout: 180_000 });

    test('every slide is there, once, in order', () => {
      assert.equal(deck.slides.length, f.slides.length, 'slides in the pptx');
      assert.equal(out.slides.length, f.slides.length, 'slides reported by convert()');
      assert.deepEqual(out.slides.map((s) => s.index), f.slides.map((_, i) => i + 1));
      f.slides.forEach((s, i) => {
        const marker = squeeze(s.text[0]);
        assert.ok(squeeze(out.slides[i].text).includes(marker), `convert() reports "${s.text[0]}" on slide ${i + 1}`);
        deck.slides.forEach((d, k) => assert.equal(squeeze(d.text).includes(marker), k === i, `"${s.text[0]}" on slide ${k + 1}`));
      });
    });

    test('at least 97% of the text is real text', () => {
      f.slides.forEach((s, i) => {
        const c = charCoverage(s.text.join(' '), deck.slides[i]?.text);
        assert.ok(c >= 0.97, `slide ${i + 1}: ${Math.round(c * 1000) / 10}%, got "${deck.slides[i]?.text}"`);
      });
    });

    test('verify() agrees', async () => {
      const v = await verify(out.pptx, out.slides);
      assert.equal(v.slides.length, f.slides.length);
      v.slides.forEach((s) => assert.ok(s.coverage >= 0.97, `slide ${s.index}: ${s.coverage}`));
    });

    test('nothing that is not part of a slide got in', () => {
      f.slides.forEach((s, i) => {
        const want = squeeze(s.text.join('')).length, got = squeeze(deck.slides[i].text).length;
        assert.ok(got <= want * 1.15 + 4, `slide ${i + 1} has ${got} characters, expected about ${want}: "${deck.slides[i].text}"`);
      });
      for (const a of f.absent ?? []) deck.slides.forEach((d, k) => assert.ok(!squeeze(d.text).includes(squeeze(a)), `"${a}" on slide ${k + 1}`));
    });

    test('page size, and everything inside the page', () => {
      const want = f.size ?? 16 / 9;
      assert.ok(Math.abs(deck.ratio - want) < 0.02, `ratio ${deck.ratio.toFixed(3)}, expected ${want.toFixed(3)}`);
      if (!f.size) assert.ok(Math.abs(deck.cx / 914400 - 13.333) < 0.01, `13.333 inches wide, got ${deck.cx / 914400}`);
      deck.slides.forEach((d, k) => {
        for (const [shape] of d.xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)) {
          const text = textOf(shape), off = /<a:off[^>]*>/.exec(shape)?.[0];
          if (!text.trim() || !off) continue;
          const x = attr(off, 'x') / deck.cx, y = attr(off, 'y') / deck.cy;
          assert.ok(x > -0.05 && x < 1 && y > -0.05 && y < 1, `"${text}" on slide ${k + 1} is at ${x.toFixed(2)}, ${y.toFixed(2)}`);
        }
      });
    });

    if (f.headingPt) test('type size is scaled with the page', () => {
      f.slides.forEach((s, i) => {
        const run = [...deck.slides[i].xml.matchAll(/<a:r>[\s\S]*?<\/a:r>/g)].map((m) => m[0]).find((r) => squeeze(s.text[0]).startsWith(squeeze(textOf(r)).slice(0, 4)));
        const pt = attr(/<a:rPr[^>]*>/.exec(run)?.[0] ?? '', 'sz') / 100;
        assert.ok(Math.abs(pt - f.headingPt) / f.headingPt < 0.06, `slide ${i + 1}: ${pt} pt, expected ${f.headingPt}`);
      });
    });

    if (f.slides.some((s) => s.lang)) test('East Asian text names a font that has the characters', () => {
      f.slides.forEach((s, i) => {
        const runs = [...deck.slides[i].xml.matchAll(/<a:r>[\s\S]*?<\/a:r>/g)].map((m) => m[0]).filter((r) => CJK.test(textOf(r)));
        assert.ok(runs.length, `slide ${i + 1} has East Asian runs`);
        for (const r of runs) {
          const ea = attr(/<a:ea\b[^>]*>/.exec(r)?.[0] ?? '', 'typeface');
          assert.ok(ea && !LATIN_ONLY.test(ea), `"${textOf(r)}" has East Asian font ${ea}`);
          const lang = attr(/<a:rPr[^>]*>/.exec(r)?.[0] ?? '', 'lang');
          assert.ok(lang?.toLowerCase().startsWith(s.lang), `"${textOf(r)}" has language ${lang}, expected ${s.lang}`);
        }
      });
    });

    if (f.slides.some((s) => s.notes)) test('speaker notes', () => {
      f.slides.forEach((s, i) => {
        for (const n of s.notes) assert.ok(squeeze(deck.slides[i].notes).includes(squeeze(n)), `slide ${i + 1} notes: "${deck.slides[i].notes}", expected "${n}"`);
        // no slide may carry another slide's notes
        for (const n of f.slides.flatMap((o, k) => (k === i ? [] : o.notes))) assert.ok(!squeeze(deck.slides[i].notes).includes(squeeze(n)), `"${n}" on slide ${i + 1}`);
      });
    });

    const shapeWith = (i, text) => {
      const [shape] = [...deck.slides[i].xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)].map((m) => m[0]).filter((x) => squeeze(textOf(x)).includes(squeeze(text)));
      assert.ok(shape, `"${text}" on slide ${i + 1}`);
      return shape;
    };
    if (f.slides.some((s) => s.at)) test('things stand where they end up', () => {
      f.slides.forEach((s, i) => {
        for (const [text, [x, y]] of Object.entries(s.at ?? {})) {
          const off = /<a:off[^>]*>/.exec(shapeWith(i, text))[0];
          const got = [attr(off, 'x') / deck.cx, attr(off, 'y') / deck.cy];
          [x, y].forEach((v, k) => assert.ok(v === null || Math.abs(got[k] - v) < 0.004, `"${text}" is at ${got}, expected ${x}, ${y}`));
        }
      });
    });
    if (f.slides.some((s) => s.faces)) test('typefaces', () => {
      f.slides.forEach((s, i) => {
        for (const [text, [latin, east]] of Object.entries(s.faces ?? {})) {
          const run = /<a:rPr[\s\S]*?<\/a:rPr>/.exec(shapeWith(i, text))[0];
          const face = (slot) => attr(new RegExp(`<a:${slot}\\b[^>]*>`).exec(run)?.[0] ?? '', 'typeface');
          if (latin) assert.equal(face('latin'), latin, text);
          if (east) assert.equal(face('ea'), east, text);
        }
      });
    });
    if (f.slides.some((s) => s.nowrap)) test('a list keeps its lines', () => {
      f.slides.forEach((s, i) => { for (const t of s.nowrap ?? []) assert.match(shapeWith(i, t), /wrap="none"/, t); });
    });
    if (f.slides.some((s) => s.yellow)) test('a film is pictured at its fullest', async () => {
      for (const [i, s] of f.slides.entries()) {
        if (!s.yellow) continue;
        const shots = await Promise.all(deck.slides[i].pictures.map(async (p) => look(await deck.zip.file(p.target).async('nodebuffer'))));
        const share = Math.max(0, ...shots.map((x) => x.share));
        assert.ok(share >= s.yellow, `slide ${i + 1}: ${share} of the picture is yellow, expected ${s.yellow}`);
      }
    });

    if (f.slides.some((s) => s.backdrop !== undefined)) test('a picture is used exactly where it is needed', () => {
      f.slides.forEach((s, i) => { if (s.backdrop !== undefined) assert.equal(Boolean(out.slides[i].backdrop), s.backdrop, `slide ${i + 1}`); });
    });

    if (f.slides.some((s) => s.colors)) test('pictures show what the browser shows, without text', { timeout: 120_000 }, async () => {
      const ref = await photograph(browser, path.join(dir, f.file));
      for (const [i, s] of f.slides.entries()) {
        if (!s.colors) continue;
        assert.ok(ref.slides[i].verified, `reference picture of slide ${i + 1}`);
        const seen = await look(ref.slides[i].image, s.colors);
        assert.ok(seen.yellow > 200, 'the yellow text is in the reference picture'); // proves the check below can fail
        for (const p of deck.slides[i].pictures) assert.equal((await look(await deck.zip.file(p.target).async('nodebuffer'))).yellow, 0, `text painted into a picture on slide ${i + 1}`);
        for (const [k, [x, y]] of s.colors.entries()) {
          const pic = deck.slides[i].pictures.findLast((p) => x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h);
          assert.ok(pic, `slide ${i + 1} has a picture at ${x}, ${y}`);
          const [c] = (await look(await deck.zip.file(pic.target).async('nodebuffer'), [[(x - pic.x) / pic.w, (y - pic.y) / pic.h]])).colors;
          const far = Math.max(...[0, 1, 2].map((n) => Math.abs(c[n] - seen.colors[k][n])));
          assert.ok(far < 45, `slide ${i + 1} at ${x}, ${y}: colour ${c}, in the browser ${seen.colors[k]}`);
        }
      }
    });
  });
}
