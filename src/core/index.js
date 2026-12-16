/**
 * deck2pptx core: an HTML slide deck in, an editable PowerPoint file out.
 *
 *   load the deck -> find its slides -> put each on screen, photograph its backdrop, freeze it into static HTML
 *   -> lay all frozen slides out in a clean page without scripts -> dom-to-pptx -> backgrounds and typefaces
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { serveDir } from '../server.js';
import { installAgent } from './agent.js';
import { awaitLoads, takeBackdrop, takeElement, takeFilm } from './backdrop.js';
import { died, fail, launch, openPage, shut } from './browser.js';
import { installClock } from './clock.js';
import { commonSize, detectSlides } from './detect.js';
import { chooseFonts, deckLanguage, emptyPictures, finishPptx, pageInches, runExporter } from './export.js';
import { composePage, installPrep } from './flatten.js';
import { readNotes } from './notes.js';
import { walkSlides } from './walk.js';

/**
 * @typedef {object} SlideInfo
 * @property {number} index 1-based
 * @property {string} title
 * @property {string} text visible text of the source slide, whitespace-normalised
 * @property {string} notes speaker notes
 * @property {boolean} backdrop whether a picture was needed behind the text
 * @property {string[]} warnings
 */

/**
 * Turn a deck into a pptx.
 * @param {string} input path of an HTML file, or an http(s) address
 * @param {object} [opts]
 * @param {string} [opts.selector] CSS selector of the slides, when they cannot be found automatically
 * @param {{w: number, h: number}} [opts.size] window size to show the deck in, default 1920 x 1080
 * @param {'auto'|'always'|'never'} [opts.backdrop]
 * @param {string} [opts.chromePath]
 * @param {number} [opts.timeoutMs] for loading the page, default 45 s
 * @param {(progress: {stage: string, done?: number, total?: number}) => void} [opts.onProgress]
 * @returns {Promise<{pptx: Buffer, slides: SlideInfo[], size: {w: number, h: number}, warnings: string[], inferredPages: boolean,
 *   fonts: {from: string, to: string}[]}>} `fonts`: substitutions for missing fonts or cross-platform compatibility
 */
export async function convert(input, opts = {}) {
  const { selector, backdrop = 'auto', chromePath, timeoutMs = 45_000, onProgress = () => {} } = opts;
  const size = opts.size ?? { w: 1920, h: 1080 };
  const source = await openSource(input);
  const attempt = async () => {
    onProgress({ stage: 'start' });
    const browser = await launch(chromePath, /^https?:/i.test(input) ? null : new URL(source.url).host);
    try {
      const ctx = { origin: new URL(source.url).origin, cache: new Map(), css: new Map(), pages: new Map(), failed: new Set() };
      return await run({ browser, ctx, source, selector, size, backdrop, timeoutMs, onProgress });
    } finally {
      await shut(browser);
    }
  };
  try {
    // On a busy computer the browser may die half way. That is worth one more try, with a new one.
    return await attempt().catch((err) => {
      if (!died(err)) throw err;
      return attempt();
    });
  } catch (err) {
    if (/timed out|protocolTimeout/i.test(`${err.message} ${err.cause?.message}`) && !/ms exceeded/.test(err.message)) {
      throw fail('LOAD_FAILED', 'The deck keeps the browser busy without end, so it could not be read. One of its scripts may be stuck; open it in a browser to check.', err);
    }
    if (/^(NO_CHROME|NO_SLIDES|LOAD_FAILED|EXPORT_FAILED)$/.test(err.code)) throw err;
    throw fail('EXPORT_FAILED', `Something went wrong while converting: ${String(err.message).split('\n')[0]}`, err);
  } finally {
    await source.close();
  }
}

/** A deck on disk is served on the loopback interface, so that its own files load; an address is used as it is. */
async function openSource(input) {
  if (/^https?:\/\//i.test(input)) return { url: input, close: async () => {} };
  if (/^[a-z][a-z\d+.-]+:\/\//i.test(input)) throw fail('LOAD_FAILED', `Only files and http(s) addresses can be opened, not ${input}`);
  const file = path.resolve(input);
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    throw fail('LOAD_FAILED', `There is no file at ${file}`);
  }
  if (!stat.isFile()) throw fail('LOAD_FAILED', `${file} is a folder. Give the HTML file of the deck, for example ${path.join(file, 'index.html')}`);
  if (!/\.x?html?$/i.test(file)) throw fail('LOAD_FAILED', `${path.basename(file)} is not an HTML file`);
  const server = await serveDir(path.dirname(file));
  return { url: `${server.url}/${encodeURIComponent(path.basename(file))}`, close: () => server.close() };
}

async function run({ browser, ctx, source, selector, size, backdrop, timeoutMs, onProgress }) {
  const warnings = [];
  let { page, guard, found } = await load(size);
  const fixed = commonSize(found.sizes);
  // A deck drawn larger than the window, or upright, needs a window of its own size.
  if (fixed && (fixed.w > size.w + 2 || (fixed.h > size.h + 2 && fixed.w / fixed.h < 1.2)) && fixed.w <= 4096 && fixed.h <= 4096) {
    await page.close();
    size = fixed;
    ({ page, guard, found } = await load(size));
  }

  async function load(view) {
    const opened = await openPage(browser, ctx, { width: view.w, height: view.h, deviceScaleFactor: 1 });
    await opened.page.evaluateOnNewDocument(installClock);
    onProgress({ stage: 'load' });
    try {
      const res = await opened.page.goto(source.url, { waitUntil: 'load', timeout: timeoutMs });
      if (res && !res.ok() && res.status() !== 304) throw new Error(`the server answered ${res.status()}`);
    } catch (err) {
      throw fail('LOAD_FAILED', `The deck could not be opened: ${String(err.message).split('\n')[0]}`, err);
    }
    opened.guard.loaded = true;
    await opened.page.waitForNetworkIdle({ idleTime: 400, timeout: 10_000 }).catch(() => {});
    await opened.page.evaluate(() => {
      for (const i of document.images) i.loading = 'eager';
      return Promise.race([
        Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode().catch(() => {}))]),
        new Promise((r) => setTimeout(r, 8000)),
      ]);
    });
    await opened.page.evaluate(installAgent);
    return { ...opened, found: await detectSlides(opened.page, selector) };
  }

  const bench = await browser.newPage();
  const total = found.count;
  const slides = Array.from({ length: total }, () => null);
  const backdrops = Array.from({ length: total }, () => ({}));
  const pictures = new Map();

  await page.bringToFront();
  const forced = await walkSlides(page, total, async (i) => {
    onProgress({ stage: 'read', done: slides.filter(Boolean).length, total });
    await page.evaluate((k) => window.__d2p.reveal(k), i);
    const lost = await awaitLoads(page, i);
    if (backdrop !== 'never' && !slides[i]) backdrops[i] = await takeBackdrop(page, bench, i, backdrop);
    const frozen = await page.evaluate((k, bake) => window.__d2p.freeze(k, { bake }), i, backdrop !== 'never');
    for (const id of frozen.shots) {
      const png = await takeFilm(page, id).then((film) => film ?? takeElement(page, id)).catch(() => null);
      if (png) pictures.set(id, `data:image/png;base64,${png.toString('base64')}`);
    }
    frozen.html = frozen.html.replace(/data-d2p-shot="(\d+)"/g, (m, id) => (pictures.has(Number(id)) ? `src="${pictures.get(Number(id))}"` : ''));
    frozen.broken = [...new Set([...frozen.broken, ...lost.pictures])];
    frozen.lostPages = lost.pages;
    slides[i] = frozen;
  });
  const notes = await readNotes(page).catch(() => []);

  // One clean page with every slide on it. Same origin as the deck, so its pictures and fonts still load.
  const fonts = await page.evaluate(() => window.__d2p.fontFaces());
  for (const [href, body] of ctx.css) fonts.push(...fontFacesIn(await body, href));
  const lang = slides[0].lang;
  const address = new URL('/__deck2pptx__.html', source.url).href;
  ctx.pages.set(address, composePage(slides, { fonts: [...new Set(fonts)], lang, base: source.url }));
  await page.close();

  const deck = commonSize(slides) ?? size;
  const view = { w: Math.min(Math.ceil(deck.w), 4096), h: Math.min(Math.ceil(deck.h), 4096) };
  const { page: sheet } = await openPage(browser, ctx, { width: view.w, height: view.h, deviceScaleFactor: Math.max(1.5, Math.min(2, 2880 / view.w)) });
  await sheet.goto(address, { waitUntil: 'load', timeout: timeoutMs });
  await sheet.evaluate(installPrep);
  await sheet.evaluate(() => window.__prep.ready(12_000));
  await sheet.evaluate((paper) => {
    window.__prep.liftPseudos();
    window.__prep.liftSvgText();
    window.__prep.holdLines();
    window.__prep.liftRaised();
    window.__prep.keepSpaces();
    window.__prep.wrapLooseText();
    window.__prep.tidyLists();
    window.__prep.gridToFlex();
    window.__prep.centreLabels();
    window.__prep.mergeBorders();
    window.__prep.evenLines();
    window.__prep.emphasise();
    return window.__prep.flattenAlpha(paper);
  }, backdrops.map(({ color, thumb }) => ({ color, thumb })));

  const todo = await sheet.evaluate(() => window.__prep.list());
  for (const [n, t] of todo.entries()) {
    onProgress({ stage: 'draw', done: n, total: todo.length });
    await sheet.evaluate((id, kind, y) => window.__prep.light(id, kind, y), t.id, t.kind, Math.max(0, t.y - 4));
    let png;
    try {
      png = await sheet.screenshot({
        type: 'png', clip: { x: t.x, y: t.y, width: t.width, height: t.height }, omitBackground: true, captureBeyondViewport: t.height + 8 > view.h, optimizeForSpeed: true,
      });
    } finally {
      await sheet.evaluate(() => window.__prep.dark());
    }
    await sheet.evaluate((id, kind, rect, src) => window.__prep.swap(id, kind, rect, src), t.id, t.kind, t, `data:image/png;base64,${Buffer.from(png).toString('base64')}`);
  }

  await sheet.evaluate(() => window.__prep.tidyBorders());
  onProgress({ stage: 'write' });
  await sheet.bringToFront();
  for (const [i, text] of notes.entries()) {
    if (text) {
      await sheet.evaluate((k, t) => {
        const d = document.createElement('div');
        d.hidden = true;
        d.style.display = 'none';
        d.setAttribute('data-pptx-notes', '');
        d.textContent = t;
        window.__prep.roots[k].append(d);
      }, i, text);
    }
  }
  // Preserve literal breaks, list items and preformatted code.
  const prose = await sheet.evaluate(() => window.__prep.roots.map((root) =>
    [...root.querySelectorAll('[data-lines]')].filter((e) =>
      e.dataset.lines > 1 && !e.closest('pre,code,li,table,h1,h2,h3,h4,h5,h6') &&
      !e.querySelector('br,pre,code,img') && getComputedStyle(e).whiteSpace === 'normal')
      .map((e) => e.innerText)));
  const raw = await runExporter(sheet, pageInches(deck));
  const main = deckLanguage(lang, slides.map((s) => s.text).join(' '));
  const east = slides.map((s) => deckLanguage(s.lang, s.text) ?? main);
  const swaps = await chooseFonts(bench, slides.map((s) => s.html));
  const pptx = await finishPptx(raw, backdrops, east, swaps, slides[0].title, prose);
  const empty = await emptyPictures(bench, pptx).catch(() => new Set());

  if (ctx.failed.size) {
    const names = [...ctx.failed].map((u) => nameOfFile(u, source.url));
    warnings.push(`The deck could not load ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}, so it may not look as designed. Files must be in the deck's own folder or on the web.`);
  }
  if (found.doubt === 'slidev') warnings.push('Slidev may load only part of the deck. Use Slidev export for the full deck.');
  if (found.doubt === 'cut') warnings.push(`This page has no slides that deck2pptx knows, so it was cut into ${total} by height. If it is a deck, name its slides with --selector.`);
  if (found.doubt === 'hidden') warnings.push('Only one slide was found, but the page holds a lot of hidden text. If it has more slides, name them with --selector.');
  // A slide forced onto the screen is only doubtful when there is scenery behind it, which may belong to another slide.
  const doubtful = forced.filter((i) => backdrops[i].image);
  if (doubtful.length && total > 1) {
    warnings.push(`Could not page through the deck to slide ${doubtful.map((i) => i + 1).join(', ')}, so the picture behind ${doubtful.length > 1 ? 'those slides' : 'that slide'} may be the wrong one.`);
  }
  return {
    pptx,
    size: deck,
    inferredPages: Boolean(found.doubt || (!selector && !['Marp', 'reveal.js'].includes(found.how))),
    fonts: [...swaps].map(([from, to]) => ({ from, to })),
    warnings,
    slides: slides.map((s, i) => ({
      index: i + 1,
      title: s.title,
      text: s.text,
      notes: notes[i] ?? '',
      backdrop: Boolean(backdrops[i].image),
      warnings: [...(s.cut ? ['The deck cuts off or scrolls some text on this slide. PowerPoint cannot, so it is shown in full and may cover something.'] : []), ...(empty.has(i) ? ['A drawing came out empty, so something may be missing.'] : []), ...s.broken.map((b) => `A picture did not load: ${nameOfFile(b, source.url)}`), ...s.lostPages.map((p) => `An embedded page did not load: ${nameOfFile(p, source.url)}`)],
    })),
  };
}

/** An address as the owner of the deck knows it. */
function nameOfFile(address, deck) {
  try {
    const u = new URL(address);
    return u.origin === new URL(deck).origin ? decodeURIComponent(u.pathname.slice(1)) : address;
  } catch {
    return address;
  }
}

/** The @font-face rules of a style sheet the page itself may not read (Google Fonts and the like). */
function fontFacesIn(css, href) {
  return (css.match(/@font-face\s*{[^}]*}/gi) ?? []).map((rule) => rule.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (m, q, u) => {
    try {
      return `url("${new URL(u, href).href}")`;
    } catch {
      return m;
    }
  }));
}
