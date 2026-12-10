#!/usr/bin/env node
/**
 * Benchmark: convert every HTML deck in a folder and put the result next to the real thing.
 *
 *   D2P_RENDER="<command called with in.pptx out.pdf>" node bench/run.js <dir of html decks> --out <dir> [--max-slides 8]
 *
 * Other flags: --only 01,07   --ref-only (reference pictures and sheets, no conversion)   --fresh-ref (do not reuse
 * reference pictures from an earlier run)   --timeout <seconds per deck, default 300>
 *
 * --max-slides: how many slides per deck to picture, spread evenly from first to last; 0 = all of them. At most 8 go on
 * one sheet; a deck that needs more gets <deck>-2.png and so on. The counts and the coverage always use every slide.
 *
 * Writes <out>/<deck>.png (contact sheet), <out>/<deck>.pptx, results.json, results.csv. Deck content ends up in <out>,
 * so keep <out> outside the repository. Exit code: 0 no problems, 1 at least one deck has a problem, 2 bad usage.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { contactSheets } from './sheet.js';
import { launch, photograph } from './reference.js';

const USAGE = 'node bench/run.js <dir of html decks> --out <dir> [--max-slides 8] [--only id,id] [--ref-only] [--fresh-ref] [--timeout seconds]';

/** Characters that must survive: no white space, one form for look-alikes, upper case (CSS may change the case). */
export const squeeze = (s) => (s || '').normalize('NFKC').replace(/[\s​-‏﻿]+/g, '').toUpperCase();

/** Share 0..1 of a's characters that b also has, counting repeats. */
export function charCoverage(a, b) {
  const want = [...squeeze(a)];
  if (!want.length) return 1;
  const have = new Map();
  for (const c of squeeze(b)) have.set(c, (have.get(c) || 0) + 1);
  let hit = 0;
  for (const c of want) { const n = have.get(c) || 0; if (n) { hit++; have.set(c, n - 1); } }
  return hit / want.length;
}

/** How alike two texts are (0..1, order counts): Dice over character pairs. */
export function alike(a, b) {
  const pairs = (s) => { const m = new Map(); const t = squeeze(s); for (let i = 0; i < t.length - 1; i++) { const p = t.slice(i, i + 2); m.set(p, (m.get(p) || 0) + 1); } return m; };
  const A = pairs(a), B = pairs(b);
  let both = 0, all = 0;
  for (const [p, n] of A) { both += Math.min(n, B.get(p) || 0); all += n; }
  for (const n of B.values()) all += n;
  return all ? 2 * both / all : (squeeze(a) === squeeze(b) ? 1 : 0);
}

/**
 * Pair source slides with result slides by their text, keeping the order, so that a lost or extra slide shows up as a
 * gap instead of shifting every later pair. @returns {[number|null, number|null][]} 0-based
 */
export function pairSlides(src, res) {
  const n = src.length, m = res.length;
  const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const fit = (i, j) => 0.05 + alike(src[i], res[j]) + (n === m && i === j ? 0.05 : 0);
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) score[i][j] = Math.max(score[i - 1][j], score[i][j - 1], score[i - 1][j - 1] + fit(i - 1, j - 1));
  const out = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && score[i][j] === score[i - 1][j - 1] + fit(i - 1, j - 1)) out.push([--i, --j]);
    else if (j > 0 && (i === 0 || score[i][j] === score[i][j - 1])) out.push([null, --j]);
    else out.push([--i, null]);
  }
  return out.reverse();
}

/** Text of every slide of a pptx, in show order, read straight from the XML. */
export async function pptxTexts(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const read = (p) => zip.file(p)?.async('string') ?? '';
  const rels = new Map([...(await read('ppt/_rels/presentation.xml.rels')).matchAll(/<Relationship\b[^>]*>/g)]
    .map(([r]) => [/\bId="([^"]+)"/.exec(r)?.[1], /\bTarget="([^"]+)"/.exec(r)?.[1]]));
  const list = /<p:sldIdLst>([\s\S]*?)<\/p:sldIdLst>/.exec(await read('ppt/presentation.xml'))?.[1] ?? '';
  const unescape = (s) => s.replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const texts = [];
  for (const [, id] of list.matchAll(/r:id="([^"]+)"/g)) {
    const xml = await read(path.posix.join('ppt', (rels.get(id) ?? '').replace(/^\/ppt\//, '')));
    texts.push(unescape([...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((x) => x[1]).join(' ')));
  }
  return texts;
}

/** Split a command line into words; double or single quotes keep spaces. */
export const words = (s) => [...s.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);

function run(cmd, args, timeoutMs = 180_000) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error(`${path.basename(cmd)} took more than ${timeoutMs / 1000} s`)); }, timeoutMs);
    p.stdout.resume();
    p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} exit ${code}: ${err.trim().split('\n').pop()}`)); });
  });
}

/** Render a pptx to one JPEG per slide. @returns {Promise<Buffer[]>} */
async function renderPptx(pptx, dir) {
  const cmd = words(process.env.D2P_RENDER || '');
  if (!cmd.length) throw new Error('D2P_RENDER is not set');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = `r${Date.now()}`; // a fresh name, so pictures of an earlier run can never be taken for this one
  const pdf = path.join(dir, `${stamp}.pdf`);
  await run(cmd[0], [...cmd.slice(1), pptx, pdf]);
  await run('pdftoppm', ['-jpeg', '-jpegopt', 'quality=88', '-scale-to-x', '1280', '-scale-to-y', '-1', pdf, path.join(dir, stamp)]);
  return fs.readdirSync(dir).filter((f) => f.startsWith(`${stamp}-`) && f.endsWith('.jpg'))
    .sort((a, b) => parseInt(a.slice(stamp.length + 1), 10) - parseInt(b.slice(stamp.length + 1), 10))
    .map((f) => fs.readFileSync(path.join(dir, f)));
}

/** Reference pictures, reused from an earlier run when the deck and the photographing code are unchanged. */
async function reference(browser, file, dir, opts) {
  const me = fs.readFileSync(fileURLToPath(new URL('./reference.js', import.meta.url)));
  const key = crypto.createHash('sha256').update(fs.readFileSync(file)).update(me).update(JSON.stringify([opts.maxSlides, opts.size])).digest('hex').slice(0, 16);
  const index = path.join(dir, `${key}.json`);
  if (!opts.fresh && fs.existsSync(index)) {
    const saved = JSON.parse(fs.readFileSync(index, 'utf8'));
    saved.slides.forEach((s) => { s.image = s.file ? fs.readFileSync(path.join(dir, s.file)) : null; });
    return saved;
  }
  const ref = await photograph(browser, file, opts);
  fs.mkdirSync(dir, { recursive: true });
  for (const s of ref.slides) if (s.image) { s.file = `${key}-${s.index}.jpg`; fs.writeFileSync(path.join(dir, s.file), s.image); }
  fs.writeFileSync(index, JSON.stringify({ ...ref, slides: ref.slides.map(({ image, ...s }) => s) }, null, 1));
  return ref;
}

const withTimeout = (p, ms, what) => {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what} took more than ${Math.round(ms / 1000)} s`)), ms); })]).finally(() => clearTimeout(t));
};
const say = (e) => `${e.code ? `${e.code}: ` : ''}${String(e.message ?? e).split('\n')[0]}`;
const pct = (x) => `${(Math.floor(x * 1000) / 10).toFixed(1)}%`;

/** One deck, start to finish. */
async function bench(browser, file, out, o) {
  const deck = path.basename(file).replace(/\.html?$/i, '');
  const work = path.join(out, 'work', deck);
  const problems = [];
  const t0 = Date.now();

  let ref = { slides: [], picked: [], notes: [] };
  try { ref = await reference(browser, file, path.join(out, 'ref', deck), { maxSlides: o.maxSlides, fresh: o.freshRef, log: (s) => process.stderr.write(`   ${deck} ${s}\n`) }); } catch (e) { problems.push(`reference: ${say(e)}`); }
  for (const s of ref.slides) {
    if (s.method === 'failed') problems.push(`reference: slide ${s.index} could not be shown`);
    else if (s.image && !s.verified) problems.push(`reference: slide ${s.index} not certain (${s.method}, ${pct(s.seen)} of its text in view${s.foreign ? `, ${s.foreign} characters of other slides` : ''})`);
  }
  if (ref.longPage) problems.push('not a deck: one long page, only its first screen is pictured');
  ref.notes.forEach((n) => problems.push(`reference: ${n}`));
  const refSeconds = (Date.now() - t0) / 1000;

  let seconds = null, coverage = null, result = null, images = [], texts = [], checked = null;
  if (!o.refOnly) {
    const t1 = Date.now();
    try {
      const { convert } = await import('../src/core/index.js');
      result = await withTimeout(convert(file, { timeoutMs: o.timeoutMs }), o.timeoutMs, 'conversion');
      seconds = (Date.now() - t1) / 1000;
      const pptx = path.join(out, `${deck}.pptx`);
      fs.writeFileSync(pptx, result.pptx);
      texts = await pptxTexts(result.pptx);
      try {
        const { verify } = await import('../src/verify.js');
        checked = await verify(result.pptx, result.slides);
        checked.slides.forEach((s) => { if (s.coverage < 0.97) problems.push(`slide ${s.index}: verify says ${pct(s.coverage)} of the text`); });
      } catch (e) { problems.push(`verify: ${say(e)}`); }
      try {
        images = await renderPptx(pptx, work);
        if (images.length !== texts.length) problems.push(`rendered ${images.length} pages of ${texts.length}`);
      } catch (e) { problems.push(`render: ${say(e)}`); }
    } catch (e) { seconds ??= (Date.now() - t1) / 1000; problems.push(`convert: ${say(e)}`); }
  }

  // pair and judge: against the text seen in the browser, not against what the converter says it saw
  const pairs = result && ref.longPage ? texts.map((_, j) => [j ? null : 0, j]) : result ? pairSlides(ref.slides.map((s) => s.text), texts) : ref.slides.map((_, i) => [i, null]);
  const rows = pairs.map(([i, j]) => ({ source: i === null ? null : i + 1, result: j === null ? null : j + 1, coverage: i !== null && j !== null ? charCoverage(ref.slides[i].text, texts[j]) : null, alike: i !== null && j !== null ? alike(ref.slides[i].text, texts[j]) : null, problems: [] }));
  if (result && ref.longPage) {
    coverage = Math.floor(charCoverage(ref.slides[0].text, texts.join(' ')) * 1000) / 1000;
    if (coverage < 0.97) problems.push(`${pct(coverage)} of the page's text`);
  } else if (result) {
    let have = 0, want = 0;
    for (const r of rows) {
      if (r.source === null) { r.problems.push('not in the source'); problems.push(`result slide ${r.result} matches no source slide`); continue; }
      const chars = squeeze(ref.slides[r.source - 1].text).length;
      want += chars;
      if (r.result === null) { r.problems.push('missing'); problems.push(`slide ${r.source} missing from the result`); continue; }
      have += chars * r.coverage;
      if (r.coverage < 0.97) { r.problems.push(`text ${pct(r.coverage)}`); problems.push(`slide ${r.source}: ${pct(r.coverage)} of the text`); }
      if (chars > 20 && r.alike < 0.4) { r.problems.push('different text?'); problems.push(`slide ${r.source}: the result slide under it reads differently`); }
    }
    coverage = want ? Math.floor(have / want * 1000) / 1000 : 1;
  }

  // contact sheet
  const shown = rows.filter((r) => r.source === null || ref.picked.includes(r.source));
  const cells = shown.map((r) => {
    const s = r.source === null ? null : ref.slides[r.source - 1];
    return {
      label: r.source === null ? `+${r.result}` : r.result === null || r.result === r.source ? `${r.source}` : `${r.source} (result ${r.result})`,
      ref: s?.image ?? null,
      refNote: !s ? (ref.longPage ? 'further down the page' : 'no such slide in the source') : !s.image ? 'could not be shown' : s.verified ? '' : `not certain: ${s.method}, ${pct(s.seen)} text`,
      result: r.result === null ? null : images[r.result - 1] ?? null,
      resultNote: !result ? 'not converted' : r.result === null ? 'missing' : images[r.result - 1] ? '' : 'not rendered',
      problem: r.problems.join(', '),
    };
  });
  const sheets = [];
  let k = 0;
  const made = await contactSheets(browser, deck, `${ref.slides.length} slides${result ? ` · ${texts.length} in pptx · text ${pct(coverage)}` : ''}`, cells, { results: !o.refOnly });
  made.forEach((s, n) => {
    const name = path.join(out, `${deck}${n ? `-${n + 1}` : ''}.png`);
    fs.writeFileSync(name, s.png);
    sheets.push(name);
    s.diffs.forEach((d) => {
      const r = shown[k++];
      if (!d || !r) return;
      Object.assign(r, d);
      if (d.flat) problems.push(`slide ${r.source}: result is one flat colour`);
      if (d.bands >= 0.1) problems.push(`slide ${r.source}: black band over ${pct(d.bands)} of the height`);
      if (d.faded > 0.3) problems.push(`slide ${r.source}: ${pct(d.faded)} of what is on the slide is faint or gone in the rendering`);
      if (d.differ > 0.4) problems.push(`slide ${r.source}: looks different (${pct(d.differ)} of the picture)`);
    });
  });

  return {
    deck, slides: ref.slides.length, coverage, problems, seconds: seconds === null ? null : Math.round(seconds * 10) / 10,
    resultSlides: result ? texts.length : null, refSeconds: Math.round(refSeconds * 10) / 10, size: result?.size, warnings: result?.warnings,
    backdrops: result?.slides.filter((s) => s.backdrop).map((s) => s.index),
    reference: ref.slides.filter((s) => s.image || s.method === 'failed').map(({ index, method, steps, seen, cut, foreign, verified, size }) => ({ index, method, steps, seen, cut, foreign, verified, size })),
    rows, verify: checked?.slides, sheets,
  };
}

const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

async function main(argv) {
  const o = { dir: null, out: null, maxSlides: 8, only: null, refOnly: false, freshRef: false, timeoutMs: 300_000 };
  const a = [...argv];
  const number = (s) => { const n = Number(s); if (!Number.isInteger(n) || n < 0) throw new Error(`not a whole number: ${s}`); return n; };
  try {
    while (a.length) {
      const x = a.shift();
      const value = () => { if (!a.length) throw new Error(`${x} needs a value`); return a.shift(); };
      if (x === '--out') o.out = path.resolve(value());
      else if (x === '--max-slides') o.maxSlides = number(value());
      else if (x === '--only') o.only = new Set(value().split(','));
      else if (x === '--timeout') o.timeoutMs = number(value()) * 1000;
      else if (x === '--ref-only') o.refOnly = true;
      else if (x === '--fresh-ref') o.freshRef = true;
      else if (x.startsWith('-')) throw new Error(`unknown option ${x}`);
      else if (!o.dir) o.dir = path.resolve(x);
      else throw new Error(`unexpected ${x}`);
    }
    if (!o.dir || !o.out) throw new Error('a folder of decks and --out are needed');
    if (!fs.existsSync(o.dir)) throw new Error(`no such folder: ${o.dir}`);
  } catch (e) { console.error(`${e.message}\n${USAGE}`); return 2; }

  const files = fs.readdirSync(o.dir).filter((f) => /\.html?$/i.test(f)).sort()
    .filter((f) => !o.only || o.only.has(f.replace(/\.html?$/i, ''))).map((f) => path.join(o.dir, f));
  if (!files.length) { console.error(`no .html decks in ${o.dir}`); return 2; }
  if (!o.refOnly && !process.env.D2P_RENDER) console.error('D2P_RENDER is not set: the result row of the sheets will be empty.');
  fs.mkdirSync(o.out, { recursive: true });

  const all = [];
  let browser = await launch();
  try {
    for (const f of files) {
      if (!browser.connected) browser = await launch();
      let r;
      try { r = await bench(browser, f, o.out, o); } catch (e) { r = { deck: path.basename(f).replace(/\.html?$/i, ''), slides: null, coverage: null, problems: [say(e)], seconds: null, sheets: [] }; }
      all.push(r);
      console.log(`${r.deck}  slides ${r.slides}${r.resultSlides !== undefined && r.resultSlides !== null ? ` -> ${r.resultSlides}` : ''}  text ${r.coverage === null ? '-' : pct(r.coverage)}  ${r.seconds ?? '-'} s  ${r.problems.length ? `${r.problems.length} problem(s): ${r.problems.slice(0, 3).join('; ')}` : 'ok'}`);
      fs.writeFileSync(path.join(o.out, 'results.json'), JSON.stringify(all, null, 1));
      fs.writeFileSync(path.join(o.out, 'results.csv'), ['deck,slides,coverage,problems,seconds', ...all.map((x) => [x.deck, x.slides, x.coverage, x.problems.join('; '), x.seconds].map(csvCell).join(','))].join('\n') + '\n');
    }
  } finally { await browser.close().catch(() => {}); }
  const bad = all.filter((r) => r.problems.length).length;
  console.log(`${all.length} decks, ${all.length - bad} without problems. ${path.join(o.out, 'results.json')}`);
  return bad ? 1 : 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });
}
