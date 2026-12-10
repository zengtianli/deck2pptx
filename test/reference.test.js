/** The benchmark's own reference pictures: slide N must really be slide N, whatever the deck does to hide it. */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, photograph, pick } from '../bench/reference.js';
import { alike, charCoverage, pairSlides, squeeze, words } from '../bench/run.js';
import { fixtures } from './fixtures/expected.js';

const dir = fileURLToPath(new URL('./fixtures/', import.meta.url));
let browser;
before(async () => { browser = await launch(); });
after(async () => { await browser?.close(); });

for (const f of fixtures) {
  test(`reference pictures: ${f.file}`, { timeout: 120_000 }, async () => {
    const ref = await photograph(browser, path.join(dir, f.file));
    assert.deepEqual(ref.notes, []);
    assert.equal(ref.slides.length, f.slides.length);
    ref.slides.forEach((s, i) => {
      assert.ok(squeeze(s.text).includes(squeeze(f.slides[i].text[0])), `slide ${i + 1} reads "${s.text}"`);
      assert.ok(s.image?.length > 3000 && s.verified, `slide ${i + 1}: ${s.method}, ${s.seen} of the text in view`);
      assert.notEqual(s.method, 'isolated', `slide ${i + 1} was shown by driving the deck`);
      if (f.steps) assert.equal(s.steps, f.steps[i], `step reveals on slide ${i + 1}`);
      const ratio = s.size.width / s.size.height;
      if (f.size) assert.ok(Math.abs(ratio - f.size) < 0.02, `picture ratio ${ratio}`);
    });
  });
}

test('pick spreads evenly and keeps the first and last slide', () => {
  assert.deepEqual(pick(5, 8), [0, 1, 2, 3, 4]);
  assert.deepEqual(pick(31, 4), [0, 10, 20, 30]);
  assert.deepEqual(pick(3, 0), [0, 1, 2]);
  assert.deepEqual(pick(9, 1), [0]);
});

test('a lost slide leaves a gap instead of shifting the pairs', () => {
  const src = ['apples and pears', 'trains and boats', 'sun and moon'];
  assert.deepEqual(pairSlides(src, src), [[0, 0], [1, 1], [2, 2]]);
  assert.deepEqual(pairSlides(src, [src[0], src[2]]), [[0, 0], [1, null], [2, 1]]);
  assert.deepEqual(pairSlides(src, [src[0], 'something new', src[1], src[2]]), [[0, 0], [null, 1], [1, 2], [2, 3]]);
});

test('text measures', () => {
  assert.equal(charCoverage('Hello World', 'HELLO world'), 1);
  assert.equal(charCoverage('aab', 'ab'), 2 / 3);
  assert.equal(charCoverage('', ''), 1);
  assert.equal(charCoverage('abc', undefined), 0);
  assert.ok(alike('one two three', 'three two one') < 1);
  assert.deepEqual(words('"/a b/c" run.py \'x y\''), ['/a b/c', 'run.py', 'x y']);
});
