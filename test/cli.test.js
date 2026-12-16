import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('uncertain pagination avoids a whole-deck promise', async t => {
  const { deck, run } = await setup(t, { warnings: ['Slidev may load only part of the deck.'] });
  const r = await run(deck);
  assert.match(r.stdout, /words matched on detected slides/);
  assert.doesNotMatch(r.stdout, /all words kept/);
});

/** A folder with a deck, and a way to run the command in it with a stand-in converter. */
async function setup(t, { slides = [{ index: 1, title: 'T', text: 'x', notes: '', backdrop: false, warnings: [] }], warnings = [], fonts = [], check, fail } = {}) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'deck2pptx-cli-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const deck = path.join(dir, 'deck.html');
  await fs.writeFile(deck, '<section class="slide">x</section>');
  const calls = [];
  const convert = async (input, opts) => {
    calls.push({ input, opts });
    if (fail) throw fail;
    return { pptx: Buffer.from('PPTX'), slides, size: { w: 1920, h: 1080 }, warnings, fonts };
  };
  const verify = async () => check ?? {
    ok: true, warnings: [],
    slides: slides.map((s) => ({ index: s.index, coverage: 1, objects: 2, pictures: 0, chars: 10, kept: 10, missing: [], warnings: [] })),
  };
  const run = async (...args) => {
    const out = { stdout: '', stderr: '' };
    const io = { stdout: { write: (s) => { out.stdout += s; } }, stderr: { write: (s) => { out.stderr += s; } }, convert, verify };
    return { code: await main(args, io), ...out };
  };
  return { dir, deck, run, calls };
}

test('font substitutions do not imply PingFang SC is missing', async t => {
  const { deck, dir, run } = await setup(t, { fonts: [{ from: 'PingFang SC', to: 'Arial' }] });
  const file = path.join(dir, 'report.md');
  const r = await run(deck, '--report', file);
  for (const text of [r.stdout, await fs.readFile(file, 'utf8')]) {
    assert.match(text, /Fonts substituted for compatibility: PingFang SC/);
    assert.doesNotMatch(text, /not on this computer/);
  }
});

test('all kept: exit 0, file next to the deck, one line', async (t) => {
  const { dir, deck, run, calls } = await setup(t, { slides: [1, 2].map((index) => ({ index, title: '', text: 'x', warnings: [] })) });
  const r = await run(deck);
  assert.equal(r.code, 0);
  assert.equal(await fs.readFile(path.join(dir, 'deck.pptx'), 'utf8'), 'PPTX');
  assert.match(r.stdout, /^Wrote .*deck\.pptx: 2 slides, all words kept\. Only slides and words were checked: look through the pictures and the layout\.\n$/);
  assert.equal(r.stderr, '');
  assert.deepEqual(calls, [{ input: deck, opts: {} }]);
});

test('options reach the converter', async (t) => {
  const { dir, deck, run, calls } = await setup(t);
  await run(deck, '-o', path.join(dir, 'b.pptx'), '--selector', '.page', '--size', '1280x720', '--backdrop', 'never');
  assert.deepEqual(calls[0].opts, { selector: '.page', size: { w: 1280, h: 720 }, backdrop: 'never' });
  await fs.access(path.join(dir, 'b.pptx'));
});

test('lost text: exit 1, file written, the slide is named', async (t) => {
  const { dir, deck, run } = await setup(t, {
    slides: [1, 2].map((index) => ({ index, title: '', text: 'x', warnings: index === 2 ? ['could not be prepared'] : [] })),
    check: {
      ok: false, warnings: [],
      slides: [
        { index: 1, coverage: 1, objects: 1, pictures: 0, chars: 10, kept: 10, missing: [], warnings: [] },
        { index: 2, coverage: 0.5, objects: 1, pictures: 0, chars: 10, kept: 5, missing: ['a'], warnings: ['only 50% of the text was kept'] },
      ],
    },
  });
  const r = await run(deck);
  assert.equal(r.code, 1);
  await fs.access(path.join(dir, 'deck.pptx'));
  assert.deepEqual(r.stdout.trim().split('\n').slice(0, 1), ['Slide 2: could not be prepared; only 50% of the text was kept']);
  assert.match(r.stdout, /2 slides, 75% of the words kept, look at slide 2\. /);
});

test('a warning from the converter alone is enough for exit 1', async (t) => {
  const { deck, run } = await setup(t, { warnings: ['2 pictures did not load'] });
  const r = await run(deck);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /^Warning: 2 pictures did not load\n/);
});

test('--json prints one object, for success and for failure', async (t) => {
  const { deck, run } = await setup(t);
  const good = await run(deck, '--json');
  const report = JSON.parse(good.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.textKept, 1);
  assert.equal(report.slides[0].coverage, 1);
  const again = await run(deck, '--json');
  assert.equal(again.code, 2);
  assert.equal(JSON.parse(again.stdout).error.code, 'EXISTS');
});

test('a converter error: exit 2, nothing written, message shown', async (t) => {
  const { dir, deck, run } = await setup(t, { fail: Object.assign(new Error('Install Chrome first'), { code: 'NO_CHROME' }) });
  const r = await run(deck);
  assert.equal(r.code, 2);
  assert.equal(r.stderr, 'deck2pptx: Install Chrome first\n');
  assert.deepEqual(await fs.readdir(dir), ['deck.html']);
  assert.equal(JSON.parse((await run(deck, '--json')).stdout).error.code, 'NO_CHROME');
});

test('an existing file is safe without --force, and the browser is not even started', async (t) => {
  const { dir, deck, run, calls } = await setup(t);
  const out = path.join(dir, 'deck.pptx');
  await fs.writeFile(out, 'MINE');
  const r = await run(deck);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /already exists/);
  assert.equal(calls.length, 0);
  assert.equal(await fs.readFile(out, 'utf8'), 'MINE');
  assert.equal((await run(deck, '--force')).code, 0);
  assert.equal(await fs.readFile(out, 'utf8'), 'PPTX');
});

test('the report file follows the same rule, and has two formats', async (t) => {
  const { dir, deck, run } = await setup(t, { slides: [{ index: 1, title: 'a | <b>', text: 'x', warnings: [] }] });
  const md = path.join(dir, 'r.md');
  await run(deck, '--report', md);
  assert.match(await fs.readFile(md, 'utf8'), /\| 1 \| a \\\| \\<b\\> \| 100% \|/);
  assert.equal((await run(deck, '-o', path.join(dir, '2.pptx'), '--report', md)).code, 2);
  const js = path.join(dir, 'r.json');
  await run(deck, '--force', '--report', js);
  assert.equal(JSON.parse(await fs.readFile(js, 'utf8')).ok, true);
});

test('the deck is never overwritten, whatever the flags', async (t) => {
  const { dir, deck, run } = await setup(t);
  const before = await fs.readFile(deck, 'utf8');
  assert.equal((await run(deck, '-o', deck, '--force')).code, 2);
  assert.equal((await run(deck, '--report', deck, '--force')).code, 2);
  if (process.platform !== 'win32') {
    await fs.symlink(deck, path.join(dir, 'alias.pptx'));
    assert.equal((await run(deck, '-o', path.join(dir, 'alias.pptx'), '--force')).code, 2);
  }
  assert.equal(await fs.readFile(deck, 'utf8'), before);
});

test('mistakes are caught before anything starts', async (t) => {
  const { dir, deck, run, calls } = await setup(t);
  await fs.writeFile(path.join(dir, 'a.pdf'), '');
  for (const args of [
    [], [deck, deck], ['nope.html'], [dir], [path.join(dir, 'a.pdf')], ['file:///etc/passwd'], ['https://'], [deck, '--size', 'big'],
    [deck, '--size', '5x5'], [deck, '--backdrop', 'maybe'], [deck, '--nonsense'], [deck, '-o', path.join(dir, 'x.ppt')],
    [deck, '-o', path.join(dir, 'no', 'x.pptx')], [deck, '-o'],
  ]) {
    const r = await run(...args);
    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.stderr, /^deck2pptx: .+\n$/);
  }
  assert.equal(calls.length, 0);
});

test('deck text cannot send escape sequences to the terminal', async (t) => {
  const { deck, run } = await setup(t, { slides: [{ index: 1, title: '', text: '', warnings: ['bad \x1b[2J\x1b]0;hi\x07 \u202etext'] }] });
  const r = await run(deck);
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(r.stdout, /[\x00-\x09\x0b-\x1f\x7f\u202e]/);
});

test('runs as a command, also through a link', { skip: process.platform === 'win32' }, async (t) => {
  const { dir } = await setup(t);
  const link = path.join(dir, 'deck2pptx');
  await fs.symlink(CLI, link);
  for (const file of [CLI, link]) {
    const version = spawnSync(process.execPath, [file, '--version'], { encoding: 'utf8' });
    assert.equal(version.status, 0);
    assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/);
  }
  const help = spawnSync(CLI, ['--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--selector/);
  assert.equal(spawnSync(CLI, [], { encoding: 'utf8' }).status, 2);
});

test('a link to a deck is opened where the deck really is, the result goes next to the link', { skip: process.platform === 'win32' }, async (t) => {
  const { dir, deck, run, calls } = await setup(t);
  await fs.mkdir(path.join(dir, 'other'));
  const link = path.join(dir, 'other', 'link.html');
  await fs.symlink(deck, link);
  assert.equal((await run(link)).code, 0);
  assert.equal(calls[0].input, deck);
  await fs.access(path.join(dir, 'other', 'link.pptx'));
});

test('--force replaces through a link and leaves nothing else behind', { skip: process.platform === 'win32' }, async (t) => {
  const { dir, deck, run } = await setup(t);
  const real = path.join(dir, 'real.pptx');
  await fs.writeFile(real, 'OLD');
  await fs.symlink(real, path.join(dir, 'alias.pptx'));
  assert.equal((await run(deck, '-o', path.join(dir, 'alias.pptx'), '--force')).code, 0);
  assert.equal(await fs.readFile(real, 'utf8'), 'PPTX');
  assert.ok((await fs.lstat(path.join(dir, 'alias.pptx'))).isSymbolicLink());
  assert.deepEqual((await fs.readdir(dir)).sort(), ['alias.pptx', 'deck.html', 'real.pptx']);
});

test('a write-protected file stays as it was', { skip: process.platform === 'win32' || process.getuid() === 0 }, async (t) => {
  const { dir, deck, run } = await setup(t);
  const out = path.join(dir, 'deck.pptx');
  await fs.writeFile(out, 'OLD', { mode: 0o444 });
  assert.equal((await run(deck, '--force')).code, 2);
  assert.equal(await fs.readFile(out, 'utf8'), 'OLD');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['deck.html', 'deck.pptx']);
});

test('a report that cannot be written shows in the JSON too', { skip: process.platform === 'win32' || process.getuid() === 0 }, async (t) => {
  const { dir, deck, run } = await setup(t);
  await fs.mkdir(path.join(dir, 'locked'), { mode: 0o555 });
  const r = await run(deck, '--json', '--report', path.join(dir, 'locked', 'r.md'));
  assert.equal(r.code, 1);
  const report = JSON.parse(r.stdout);
  assert.equal(report.ok, false);
  assert.match(report.warnings.join(), /report was not written/);
});

test('"all words kept" is not said of a deck in which no text was found', async (t) => {
  const { deck, run } = await setup(t, {
    check: { ok: true, warnings: [], slides: [{ index: 1, coverage: 1, objects: 1, pictures: 1, chars: 0, kept: 0, missing: [], warnings: [] }] },
  });
  const r = await run(deck);
  assert.doesNotMatch(r.stdout, /all words kept/);
  assert.match(r.stdout, /no words found/);
});

test('a name made from a web address is a possible file name', async (t) => {
  const { dir, run } = await setup(t);
  const here = process.cwd();
  process.chdir(dir);
  t.after(() => process.chdir(here));
  assert.equal((await run(`https://example.com/${encodeURIComponent('长'.repeat(300))}.html`)).code, 0);
  assert.equal((await run('http://[2606:4700::1]/')).code, 0);
  for (const f of (await fs.readdir(dir)).filter((x) => x.endsWith('.pptx'))) assert.doesNotMatch(f, /[:[\]]/);
});
