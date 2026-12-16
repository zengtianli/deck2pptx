#!/usr/bin/env node
/**
 * deck2pptx command line.
 * Exit code: 0 nothing found missing, 1 written but something was lost, 2 no file was written.
 */
import fs from 'node:fs/promises';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const HELP = `Turn an HTML slide deck into an editable PowerPoint file.

  deck2pptx <deck.html | https://...> [options]

  -o, --output <file>    where to write (default: next to the deck, same name, .pptx)
      --selector <css>   what one slide is, when it is not found by itself, e.g. ".slide"
      --size <WxH>       slide size in CSS pixels, e.g. 1280x720 (default: detected)
      --backdrop <mode>  auto (default), always or never: use a picture for backgrounds
                         PowerPoint cannot draw; text stays text
      --force            replace files that already exist
      --report <file>    also write the report (.json for JSON, anything else is Markdown)
      --json             print the report as one JSON object
  -h, --help
  -v, --version

Exit code: 0 nothing found missing, 1 written but something was lost, 2 no file was written.
Needs Chrome, Edge or Chromium. Slides and words are checked, pictures and layout are not: look through the result.
`;

const OPTIONS = {
  output: { type: 'string', short: 'o' },
  selector: { type: 'string' },
  size: { type: 'string' },
  backdrop: { type: 'string' },
  force: { type: 'boolean' },
  report: { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
};

/** A problem the user can fix. Ends the run with exit code 2. */
class Stop extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const isUrl = (s) => /^https?:\/\//i.test(s);

/** Deck text ends up on the terminal; keep its control characters and escape sequences out of there. */
// eslint-disable-next-line no-control-regex
const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]+/g, ' ').trim();

/** Rounded down, so that "100%" means all of it. */
const percent = (x) => `${Math.floor(x * 1000) / 10}%`;
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function parse(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (err) {
    throw new Stop('USAGE', `${err.message.split('. ')[0]}. See deck2pptx --help`);
  }
  const { values, positionals } = parsed;
  if (values.help || values.version) return { values };

  if (positionals.length === 0) throw new Stop('USAGE', 'Which deck? Give an .html file or a web address. See deck2pptx --help');
  if (positionals.length > 1) throw new Stop('USAGE', `One deck at a time, got ${positionals.length}: ${positionals.join(', ')}`);

  let size;
  if (values.size !== undefined) {
    const m = /^(\d{2,5})x(\d{2,5})$/i.exec(values.size);
    size = m && { w: Number(m[1]), h: Number(m[2]) };
    if (!size || size.w < 100 || size.h < 100 || size.w > 8000 || size.h > 8000) {
      throw new Stop('USAGE', `--size must look like 1920x1080, got "${values.size}"`);
    }
  }
  if (values.backdrop !== undefined && !['auto', 'always', 'never'].includes(values.backdrop)) {
    throw new Stop('USAGE', `--backdrop must be auto, always or never, got "${values.backdrop}"`);
  }
  return { values, size, input: positionals[0] };
}

/** Default output: next to a local deck; in the current folder for a web address. */
function defaultOutput(input) {
  if (!isUrl(input)) {
    const { dir, name } = path.parse(input);
    return path.join(dir, `${name}.pptx`);
  }
  const { pathname, hostname } = new URL(input);
  let last = pathname.split('/').filter(Boolean).pop() ?? '';
  try { last = decodeURIComponent(last); } catch { /* keep it as it is */ }
  // eslint-disable-next-line no-control-regex
  const tidy = (s) => clean(s).replace(/[<>:"/\\|?*[\]]/g, '-').replace(/^[.\s]+/, '');
  // File names end at 255 bytes, and a character can take four.
  const name = [...tidy(last.replace(/\.x?html?$/i, ''))].slice(0, 60).join('');
  return `${name && name !== 'index' ? name : tidy(hostname)}.pptx`;
}

const exists = (file) => fs.lstat(file).then(() => true, () => false);
const realpath = (file) => fs.realpath(file).catch(() => path.resolve(file));

/** Find every reason not to start before spending a minute in the browser. */
async function plan({ input, values }) {
  if (isUrl(input)) {
    if (!URL.canParse(input)) throw new Stop('USAGE', `Not a web address: ${input}`);
  } else {
    if (/^[a-z][a-z\d+.-]+:\/\//i.test(input)) throw new Stop('USAGE', `Only files and http(s) addresses work, got ${input}`);
    const stat = await fs.stat(input).catch(() => null);
    if (!stat) throw new Stop('NOT_FOUND', `No such file: ${input}`);
    if (!stat.isFile()) throw new Stop('USAGE', `${input} is a folder. Give the .html file inside it`);
    if (!/\.x?html?$/i.test(input)) throw new Stop('USAGE', `${input} is not an .html file`);
  }

  const output = values.output ?? defaultOutput(input);
  if (!/\.pptx$/i.test(output)) throw new Stop('USAGE', `The output name must end in .pptx, got ${output}`);
  const targets = values.report === undefined ? [output] : [output, values.report];
  if (values.report !== undefined && path.resolve(values.report) === path.resolve(output)) {
    throw new Stop('USAGE', '--report and --output are the same file');
  }
  for (const file of targets) {
    if (!isUrl(input) && (await realpath(file)) === (await realpath(input))) throw new Stop('USAGE', `That would overwrite the deck: ${file}`);
    if (!values.force && (await exists(file))) throw new Stop('EXISTS', `${file} already exists. Use --force to replace it`);
    const dir = path.dirname(file);
    if (!(await fs.stat(dir).catch(() => null))?.isDirectory()) throw new Stop('NOT_FOUND', `No such folder: ${dir}`);
  }
  return output;
}

/** All or nothing: when it fails, what was there before is still there and no half a file is. */
async function write(file, data, force) {
  const old = force ? await fs.stat(file).catch(() => null) : null;
  let temp;
  try {
    if (old?.isFile()) {
      const real = await fs.realpath(file);
      const name = path.join(path.dirname(real), `.deck2pptx-${process.pid}-${Date.now()}.tmp`);
      await fs.access(real, fs.constants.W_OK);
      await writeNew(name, data, old.mode & 0o777);
      temp = name;
      await fs.rename(temp, real);
    } else if (old) {
      await fs.writeFile(file, data); // a device or a pipe
    } else {
      await writeNew(force ? await realpath(file) : file, data);
    }
  } catch (err) {
    if (temp) await fs.rm(temp, { force: true }).catch(() => {});
    if (err.code === 'EEXIST') throw new Stop('EXISTS', `${file} already exists. Use --force to replace it`);
    if (err.code === 'EBUSY' || err.code === 'EPERM') throw new Stop('WRITE_FAILED', `Cannot write ${file}. If it is open in PowerPoint, close it there first`);
    throw new Stop('WRITE_FAILED', `Cannot write ${file}: ${err.message}`);
  }
}

/** Create a file that must not exist yet; take it away again when it cannot be finished. */
async function writeNew(file, data, mode = 0o666) {
  const handle = await fs.open(file, 'wx', mode);
  try {
    await handle.writeFile(data);
    await handle.close();
  } catch (err) {
    await handle.close().catch(() => {});
    await fs.rm(file, { force: true }).catch(() => {});
    throw err;
  }
}

/** Put what the conversion said and what the check found into one report. */
function buildReport({ input, output, result, checked, seconds }) {
  const slides = result.slides.map((source, i) => {
    const c = checked.slides[i] ?? { coverage: 0, objects: 0, pictures: 0, chars: 0, kept: 0, missing: [], warnings: ['not checked'] };
    return {
      index: source.index ?? i + 1,
      title: source.title ?? '',
      coverage: c.coverage,
      chars: c.chars,
      kept: c.kept,
      objects: c.objects,
      pictures: c.pictures,
      backdrop: !!source.backdrop,
      missing: c.missing,
      warnings: [...new Set([...(source.warnings ?? []), ...c.warnings])],
    };
  });
  const warnings = [...new Set([...(result.warnings ?? []), ...checked.warnings])];
  const chars = slides.reduce((n, s) => n + s.chars, 0);
  const kept = slides.reduce((n, s) => n + s.kept, 0);
  return {
    ok: checked.ok && warnings.length === 0 && slides.every((s) => s.warnings.length === 0),
    input,
    output,
    size: result.size,
    seconds: Math.round(seconds * 10) / 10,
    textKept: chars ? kept / chars : 1,
    inferredPages: Boolean(result.inferredPages),
    chars,
    checked: ['slides', 'words'],
    needsALook: ['pictures', 'layout'],
    fonts: result.fonts ?? [],
    slides,
    warnings,
  };
}

const fontNote = (report) => report.fonts.map((f) => `${clean(f.from)} (${clean(f.to)} instead)`).join(', ');
const problemSlides = (report) => report.slides.filter((s) => s.warnings.length);

function summary(report) {
  const bad = problemSlides(report).map((s) => s.index);
  const matched = report.ok && !report.inferredPages ? 'all words kept' : 'words matched on detected slides';
  const bits = [count(report.slides.length, 'slide'), report.chars === 0 ? 'no words found to check' : report.textKept === 1 ? matched : `${percent(report.textKept)} of the words kept`];
  if (bad.length) bits.push(`look at ${bad.length === 1 ? 'slide' : 'slides'} ${bad.join(', ')}`);
  else if (report.warnings.length) bits.push('see the warning above');
  return `Wrote ${report.output}: ${bits.join(', ')}. Only slides and words were checked: look through the pictures and the layout.`;
}

/** One line per problem, then the summary. */
function toText(report) {
  const lines = report.warnings.map((w) => `Warning: ${clean(w)}`);
  for (const s of problemSlides(report)) lines.push(`Slide ${s.index}: ${s.warnings.map(clean).join('; ')}`);
  if (report.slides.length === 1) lines.push('Only one slide was found. If the deck has more, name them with --selector.');
  if (report.fonts.length) lines.push(`Fonts substituted for compatibility: ${fontNote(report)}.`);
  lines.push(clean(summary(report)));
  return lines.join('\n') + '\n';
}

function toMarkdown(report) {
  const cell = (s) => clean(s).replace(/[\\|<>`*_[\]]/g, '\\$&');
  const rows = report.slides.map((s) => `| ${s.index} | ${cell(s.title)} | ${percent(s.coverage)} | ${s.objects} | ${s.backdrop ? 'yes' : ''} | ${s.warnings.map(cell).join('; ')} |`);
  return [
    '# deck2pptx report', '',
    cell(summary(report)), '',
    ...report.warnings.map((w) => `- Warning: ${cell(w)}`), ...(report.warnings.length ? [''] : []),
    ...(report.fonts.length ? [`Fonts substituted for compatibility: ${cell(fontNote(report))}.`, ''] : []),
    '| Slide | Title | Words kept | Objects | Picture background | Problems |', '|---|---|---|---|---|---|', ...rows, '',
    'Slides and words were checked by reading the PowerPoint file back. Pictures and layout need a look.', '',
  ].join('\n');
}

/**
 * @param {string[]} argv
 * @param {object} [io] for tests
 * @returns {Promise<number>} exit code
 */
export async function main(argv, { stdout = process.stdout, stderr = process.stderr, convert, verify } = {}) {
  const json = argv.includes('--json');
  let clearProgress = () => {};
  try {
    const { values, size, input } = parse(argv);
    if (values.help) {
      stdout.write(HELP);
      return 0;
    }
    if (values.version) {
      const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
      stdout.write(`${pkg.version}\n`);
      return 0;
    }
    const output = await plan({ input, values });
    if (!convert) useOwnTempFolder();

    // Loaded late: --help and typing mistakes answer at once.
    convert ??= (await import('./core/index.js')).convert;
    verify ??= (await import('./verify.js')).verify;

    const started = performance.now();
    const options = { selector: values.selector, size, backdrop: values.backdrop };
    for (const key of Object.keys(options)) if (options[key] === undefined) delete options[key];
    if (stderr.isTTY && !json) {
      clearProgress = () => stderr.write('\r\x1b[K');
      options.onProgress = (p) => {
        const text = STAGES[p?.stage] ?? 'Working';
        const part = p?.total > 1 ? ` (${Math.min(p.done + 1, p.total)}/${p.total})` : '';
        stderr.write(`\r\x1b[K${text}${part} ...`);
      };
    }
    const result = await convert(isUrl(input) ? input : await realpath(input), options);
    clearProgress();

    await write(output, result.pptx, values.force);

    let checked;
    try {
      checked = await verify(result.pptx, result.slides);
    } catch (err) {
      checked = { ok: false, slides: [], warnings: [`The result could not be checked: ${err.message}`] };
    }
    const report = buildReport({ input, output, result, checked, seconds: (performance.now() - started) / 1000 });

    if (values.report !== undefined) {
      const body = /\.json$/i.test(values.report) ? JSON.stringify(report, null, 2) + '\n' : toMarkdown(report);
      try {
        await write(values.report, body, values.force);
      } catch (err) {
        report.ok = false;
        report.warnings.push(`The report was not written. ${err.message}`);
      }
    }
    stdout.write(json ? JSON.stringify(report) + '\n' : toText(report));
    return report.ok ? 0 : 1;
  } catch (err) {
    clearProgress();
    const message = stopped ? 'Stopped before it was finished' : clean(err?.message ?? err);
    if (json) stdout.write(JSON.stringify({ ok: false, error: { code: stopped ? 'STOPPED' : err?.code ?? 'FAILED', message } }) + '\n');
    else stderr.write(`deck2pptx: ${message}\n`);
    if (process.env.DECK2PPTX_DEBUG && err?.stack) stderr.write(err.stack + '\n');
    return 2;
  }
}

const STAGES = {
  start: 'Starting the browser', load: 'Opening the deck', read: 'Reading slides', draw: 'Drawing pictures', write: 'Writing PowerPoint',
};

/** The browser's throwaway profile goes in here, so that it is gone afterwards even when Ctrl-C cut everything short. */
function useOwnTempFolder() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'deck2pptx-'));
  for (const name of ['TMPDIR', 'TMP', 'TEMP']) process.env[name] = dir; // what os.tmpdir() reads
  process.on('exit', () => {
    // A browser that was just killed may need a moment to let go of its files.
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* left to the system */ }
  });
}

let stopped = false;

/** Started as a command (also through the link npm puts in node_modules/.bin), not imported? */
function isEntry() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntry()) {
  // The browser library closes the browser on these; give it a moment.
  for (const signal of ['SIGTERM', 'SIGHUP']) {
    process.once(signal, () => {
      stopped = true;
      setTimeout(() => process.exit(2), 5000).unref();
    });
  }
  // A reader that went away (| head) is no reason to crash.
  process.stdout.on('error', (err) => { if (err.code !== 'EPIPE') throw err; });
  process.exitCode = await main(process.argv.slice(2));
  // Output is flushed as the event loop drains; do not let a forgotten handle keep the terminal busy.
  setTimeout(() => process.exit(), 3000).unref();
}
