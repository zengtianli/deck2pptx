// Run from the repository root. Network access is required even for some local fixtures.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import JSZip from 'jszip';

const decks = JSON.parse(await readFile('bench/decks.json'));
const results = [];
const cached = process.argv.includes('--summarize');
const samples = process.argv.includes('--samples');
const run = (...args) => {
  const p = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 240000 });
  if (p.error || p.status === null) throw p.error ?? new Error(p.signal);
  return p;
};

async function inspect(file, id = '') {
  const zip = await JSZip.loadAsync(await readFile(file));
  const pages = await Promise.all(zip.file(/^ppt\/slides\/slide\d+\.xml$/).map(f => f.async('string')));
  const blank = pages.filter(xml => !/<p:(?:sp|pic|graphicFrame|cxnSp)\b|<a:blip\b/.test(xml)).length;
  const slide = n => zip.file('ppt/slides/slide' + n + '.xml').async('string');
  const sample = id.split('-')[0];
  if (sample === 'd01') assert.match(await slide(1), /val="6366F1"/i);
  if (sample === 'd07') assert.match(await slide(5), /val="A5B4FC"/i);
  if (sample === 'd01' || sample === 'x01') {
    const header = (await slide(sample === 'd01' ? 5 : 2)).split('<a:tc>')[1].split('</a:tc>')[0];
    assert.ok(header.includes(sample === 'd01' ? '1E293B' : '1E3A8A'));
  }
  if (sample === 'd05') {
    const body = (await slide(2)).match(/<p:sp>[\s\S]*?<\/p:sp>/g).find(s => s.includes('截至'));
    assert.match(body, /wrap="square"/);
    assert.match(body, /<a:normAutofit/);
    assert.doesNotMatch(body, /<a:br/);
  }
  if (sample === 'd11') for (const n of [2, 3]) {
    const xml = await slide(n);
    assert.match(xml, /<p:pic>/);
    assert.doesNotMatch(xml, /KaTeX_/);
  }
  return { pages: pages.length, blank };
}

for (const d of decks) {
  if (samples && d.repo) continue;
  const dest = 'out/final/' + d.id;
  const upstream = 'out/up/' + d.id + '.pptx';
  if (!cached) {
    await mkdir('out/final', { recursive: true });
    let input = 'bench/samples/' + d.id + '.html';
    if (d.repo) {
      const url = 'https://raw.githubusercontent.com/' + d.repo + '/' + d.commit + '/' + d.path;
      const response = await fetch(url);
      assert.ok(response.ok, url);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(createHash('sha256').update(bytes).digest('hex'), d.sha256, url);
      input = 'out/inputs/' + d.id + '/index.html';
      await mkdir('out/inputs/' + d.id, { recursive: true });
      await writeFile(input, bytes.toString().replace(/<head\b[^>]*>/i, '$&<base href="' + d.base + '">'));
    }
    const p = run('src/cli.js', input, '-o', dest + '.pptx', '--json', '--force');
    assert.ok(p.status <= 1 || !d.pages, p.stderr || p.stdout);
    await writeFile(dest + '.json', p.stdout);
    if (d.selector) {
      await mkdir('out/up', { recursive: true });
      const u = run('node_modules/dom-to-pptx/bin/cli-exporter.js', input, '-s', d.selector, '-o', upstream);
      assert.equal(u.status, 0, u.stderr);
    }
  }
  const j = JSON.parse(await readFile(dest + '.json'));
  const row = { id: d.id };
  if (!d.pages) {
    assert.equal(j.error?.code, 'NO_SLIDES');
    row.error = j.error.code;
  } else {
    Object.assign(row, await inspect(dest + '.pptx', d.id));
    assert.equal(row.pages, d.pages, d.id);
    assert.equal(row.blank, 0, d.id);
    row.kept = j.slides.reduce((n, s) => n + s.kept, 0);
    row.chars = j.chars;
    row.percent = +(100 * j.textKept).toFixed(3);
    row.review = j.slides.filter(s => s.warnings.length).map(s => s.index);
    row.warnings = j.warnings.length;
    if (d.selector) row.upstream = await inspect(upstream);
  }
  console.log(row.id, row.pages, row.percent, row.upstream ?? '');
  results.push(row);
}
await writeFile(samples ? 'out/samples.json' : 'out/results.json', JSON.stringify(results, null, 2) + '\n');
