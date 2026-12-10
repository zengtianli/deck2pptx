/**
 * Reference pictures: what each slide of an HTML deck looks like in a real browser.
 *
 * The deck is driven the way a person would drive it (arrow keys, space, scrolling, its own navigation dots), and before
 * every picture the page is asked which slide is really on screen: by hit-testing points inside every slide, and by
 * checking that the slide's own characters are where they can be seen. Nothing here assumes one key press = one slide.
 *
 * This file does not use src/core on purpose: the benchmark must be able to notice a slide that core did not find.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @returns {string} path of an installed Chrome, Edge or Chromium */
export function findChrome() {
  const env = process.env.D2P_CHROME || process.env.CHROME_PATH;
  const candidates = [
    env,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ...['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].filter((k) => process.env[k]).flatMap((k) => [
      path.join(process.env[k], 'Google/Chrome/Application/chrome.exe'),
      path.join(process.env[k], 'Microsoft/Edge/Application/msedge.exe'),
    ]),
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/snap/bin/chromium', '/usr/bin/microsoft-edge',
  ];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('No Chrome, Edge or Chromium found. Set CHROME_PATH to the browser program.');
  return found;
}

/** Headless, sandboxed, throwaway profile (puppeteer's default when no userDataDir is given). */
export function launch() {
  return puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--hide-scrollbars', '--mute-audio'] });
}

/** Runs inside the page. Everything it needs is in here. */
function pageTools() {
  const tools = {};
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE']);
  const vis = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true });

  /** Find the slides. Deliberately simple and separate from src/core/detect.js. */
  tools.find = (selector) => {
    const W = innerWidth, H = innerHeight;
    const hidden = (e) => { const r = e.getBoundingClientRect(); return r.width < 2 || r.height < 2; };
    const big = (e) => { const r = e.getBoundingClientRect(); return r.width * r.height > 0.3 * W * H && r.width / r.height > 0.9; };
    const slideLike = (els) => els.filter((e) => hidden(e) || big(e)).length >= els.length * 0.6;
    const outer = (els) => els.filter((e) => !els.some((o) => o !== e && o.contains(e)));
    const get = (s) => outer([...document.querySelectorAll(s)].filter((e) => !e.closest('nav,[hidden] template')));
    let slides = [];
    if (selector) slides = get(selector);
    const known = ['.reveal .slides section:not(:has(> section))', 'deck-stage > section', 'svg[data-marpit-svg]', '.swiper-slide',
      '.slide', '[data-slide]', '.step', 'main > section', 'body > section', 'section'];
    for (const s of known) {
      if (slides.length) break;
      const els = get(s);
      if (els.length >= 2 && slideLike(els)) slides = els;
    }
    if (!slides.length) { // any group of three or more same-tag brothers that each fill the screen or are hidden
      let best = [];
      for (const p of document.querySelectorAll('body, body *')) {
        const groups = {};
        for (const c of p.children) if (!SKIP.has(c.tagName)) (groups[c.tagName] ||= []).push(c);
        for (const g of Object.values(groups)) {
          if (g.length >= 2 && g.length > best.length && g.some(big) && g.every((e) => (hidden(e) && e.textContent.trim()) || big(e))) best = g;
        }
      }
      slides = best;
    }
    if (!slides.length) slides = [document.body];
    tools.slides = slides;
    return slides.length;
  };

  /** Run fn with pointer-events on everywhere, so that hit-testing sees what the eye sees. */
  const withHits = (fn) => {
    const st = document.createElement('style');
    st.textContent = '*,*::before,*::after{pointer-events:auto!important}';
    document.documentElement.append(st);
    try { return fn(); } finally { st.remove(); }
  };
  const owner = (chain) => {
    for (const e of chain) {
      const i = tools.slides.findIndex((s) => s.contains(e));
      if (i >= 0 && vis(e)) return i;
    }
    return -1;
  };
  const onViewport = (r) => ({ l: Math.max(0, r.left), t: Math.max(0, r.top), r: Math.min(innerWidth, r.right), b: Math.min(innerHeight, r.bottom) });

  /** Which slide is on screen now: {index, score 0..1, rect, sig}. */
  tools.state = () => withHits(() => {
    let best = { index: -1, score: 0, rect: null };
    tools.slides.forEach((s, i) => {
      if (!vis(s)) return;
      const R = s.getBoundingClientRect();
      const v = onViewport(R);
      if (v.r - v.l < 4 || v.b - v.t < 4) return;
      const shown = (v.r - v.l) * (v.b - v.t) / Math.min(R.width * R.height, innerWidth * innerHeight);
      let hit = 0; const N = 6;
      for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {
        const chain = document.elementsFromPoint(v.l + (v.r - v.l) * (a + 0.5) / N, v.t + (v.b - v.t) * (b + 0.5) / N);
        if (owner(chain) === i) hit++;
      }
      const score = shown * hit / (N * N);
      if (score > best.score + 1e-6) best = { index: i, score, rect: [R.left, R.top, R.width, R.height].map(Math.round) };
    });
    const s = tools.slides[best.index];
    // what a step reveal would change: classes, the hidden attribute, whether and how strongly elements can be seen
    const endless = new Set(document.getAnimations().filter((x) => x.effect?.getComputedTiming().endTime === Infinity).map((x) => x.effect.target));
    best.sig = s ? [...s.querySelectorAll('*')].map((e) => (e.getAttribute('class') || '') + (e.hidden ? '!' : '') + (vis(e) && !endless.has(e) ? (+getComputedStyle(e).opacity).toFixed(1) : '')).join('|') : '';
    return best;
  });

  /** How much of slide i's own text will be in its picture, and whether another slide's text will be too. */
  tools.text = (index) => withHits(() => {
    const view = tools.clip(index);
    const res = { own: 0, ownSeen: 0, ownCut: 0, foreignSeen: 0, text: '' };
    tools.slides.forEach((s, i) => {
      if (i !== index && !vis(s)) return;
      const cache = new Map();
      const gone = (e) => { // display:none between the text and its slide: not meant to be seen
        if (!e || e === s || !s.contains(e)) return false;
        if (cache.has(e)) return cache.get(e);
        const g = SKIP.has(e.tagName) || getComputedStyle(e).display === 'none' || gone(e.parentElement);
        cache.set(e, g); return g;
      };
      const cut = (e, x, y) => { // the deck itself cuts this point off: it lies outside a clipping box
        for (; e && s.contains(e); e = e.parentElement) {
          const q = e.getBoundingClientRect();
          if (getComputedStyle(e).overflow !== 'visible' && (x < q.left || x > q.right || y < q.top || y > q.bottom)) return true;
        }
        return false;
      };
      const alpha = (e) => { let a = 1; for (; e; e = e.parentElement) a *= +getComputedStyle(e).opacity; return a; };
      const walker = document.createTreeWalker(s, NodeFilter.SHOW_TEXT);
      for (let n; (n = walker.nextNode());) {
        const t = n.data.replace(/\s+/g, '');
        const p = n.parentElement;
        if (!t || !p || gone(p)) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
        let seen = 0, off = 0;
        if (rects.length && getComputedStyle(p).visibility === 'visible' && alpha(p) > 0.1) {
          for (const r of rects) {
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (i === index && cut(p, x, y)) { off++; continue; }
            if (x < view.x || y < view.y || x >= view.x + view.width || y >= view.y + view.height) continue;
            const chain = document.elementsFromPoint(x, y);
            if (chain.includes(p) && owner(chain) === i) seen++;
          }
        }
        const ok = rects.length > 0 && seen >= rects.length / 2;
        if (i === index) {
          res.own += t.length; res.text += n.data + ' ';
          if (ok) res.ownSeen += t.length;
          else if (rects.length && seen + off >= rects.length / 2) res.ownCut += t.length;
        } else if (ok) res.foreignSeen += t.length;
      }
    });
    res.text = res.text.replace(/\s+/g, ' ').trim();
    return res;
  });

  /** Finite animations and transitions that are still running. */
  tools.moving = () => document.getAnimations().filter((a) => {
    if (a.playState !== 'running' || !a.effect) return false;
    const t = a.effect.getComputedTiming();
    return Number.isFinite(t.endTime) && t.endTime < 8000;
  }).length;

  /** Where to cut the picture: the slide's own box when it has a slide's proportions, else the whole window. */
  tools.clip = (i) => {
    const r = tools.slides[i].getBoundingClientRect();
    const v = onViewport(r);
    const w = v.r - v.l, h = v.b - v.t;
    const full = { x: 0, y: 0, width: innerWidth, height: innerHeight };
    if (tools.slides[i] === document.body || w < 200 || h / w < 0.4 || h / w > 0.84) return full;
    return { x: Math.round(v.l), y: Math.round(v.t), width: Math.round(w), height: Math.round(h) };
  };

  tools.scrollTo = (i) => tools.slides[i].scrollIntoView({ behavior: 'instant', block: 'start', inline: 'start' });

  /** Click the i-th of a row of exactly as many small buttons as there are slides. */
  tools.dot = (i) => {
    const n = tools.slides.length;
    for (const p of document.querySelectorAll('body *')) {
      if (p.children.length !== n || tools.slides.some((s) => s.contains(p) || p.contains(s))) continue;
      const c = [...p.children];
      if (c.every((e) => /^(BUTTON|A|LI|SPAN|DIV|I)$/.test(e.tagName) && e.getBoundingClientRect().width < 200)) {
        (c[i].matches('li') ? c[i].querySelector('a,button') || c[i] : c[i]).click();
        return true;
      }
    }
    return false;
  };

  /** Last resort: show slide i by force. */
  tools.isolate = (i) => {
    const set = (e, o) => { for (const k in o) e.style.setProperty(k, o[k], 'important'); };
    const target = tools.slides[i];
    const marks = ['active', 'visible', 'current', 'is-active', 'show', 'in', 'present', 'on', 'shown', 'is-visible', 'revealed'];
    for (const m of marks) if (tools.slides.some((s) => s.classList.contains(m))) target.classList.add(m);
    tools.slides.forEach((s) => { if (s !== target && !s.contains(target) && !target.contains(s)) set(s, { display: 'none' }); });
    for (let p = target.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      set(p, { transform: 'none', opacity: '1', visibility: 'visible' });
      if (getComputedStyle(p).display === 'none') set(p, { display: 'block' });
    }
    target.hidden = false;
    set(target, { position: 'fixed', left: '0', top: '0', margin: '0', width: innerWidth + 'px', height: innerHeight + 'px', transform: 'none', opacity: '1', visibility: 'visible' });
    if (getComputedStyle(target).display === 'none') set(target, { display: 'flex' });
    for (const e of target.querySelectorAll('*')) {
      const c = getComputedStyle(e);
      if (c.opacity === '0' && e.textContent.trim()) set(e, { opacity: '1', transform: 'none' });
      if (c.visibility === 'hidden') set(e, { visibility: 'visible' });
    }
  };
  window.__d2pRef = tools;
}

/**
 * @typedef {object} RefSlide
 * @property {number} index 1-based
 * @property {Buffer|null} image JPEG, or null when the slide was not asked for or could not be shown
 * @property {string} method how it was brought on screen: start, key ArrowRight, key Space, scroll, dot, hash, isolated (forced)
 * @property {number} steps step reveals that were played before the picture
 * @property {number} seen share 0..1 of the slide's own characters that are visible in the picture
 * @property {number} cut share of its characters that the deck itself cuts off, for example with overflow:hidden
 * @property {number} foreign characters of other slides visible at the same time
 * @property {boolean} verified the picture really shows this slide
 * @property {string} text the slide's own text
 * @property {{width:number,height:number}} [size]
 */

/** Evenly spread choice of `max` slides out of n (0-based), always with the first and the last. */
export function pick(n, max) {
  if (!max || n <= max) return Array.from({ length: n }, (_, i) => i);
  if (max === 1) return [0];
  return [...new Set(Array.from({ length: max }, (_, k) => Math.round(k * (n - 1) / (max - 1))))];
}

/**
 * Photograph the slides of one deck.
 * @param {import('puppeteer-core').Browser} browser
 * @param {string} input file path or URL
 * @param {{maxSlides?: number, selector?: string, size?: {w:number,h:number}, deadlineMs?: number, log?: (s:string)=>void}} [opts]
 * @returns {Promise<{slides: RefSlide[], picked: number[], longPage: boolean, notes: string[]}>}
 */
export async function photograph(browser, input, opts = {}) {
  const { maxSlides = 0, selector, size = { w: 1920, h: 1080 }, deadlineMs = 240_000, log = () => {} } = opts;
  const stopAt = Date.now() + deadlineMs;
  const late = () => Date.now() > stopAt;
  const notes = [];
  const { url, close } = await address(input);
  const context = await browser.createBrowserContext(); // fresh storage: some decks remember the last slide
  let page;
  let count = 0;
  let longPage = false;
  let hashForm = null; // how this deck numbers its slides in the address, once known

  async function load(hash = '') {
    if (page) await page.close().catch(() => {});
    page = await context.newPage();
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    await page.setViewport({ width: size.w, height: size.h });
    // an ordinary visitor, whatever this computer's own settings are: decks drop their animated backgrounds otherwise
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }, { name: 'prefers-color-scheme', value: 'light' }]);
    await page.evaluateOnNewDocument(pageTools);
    // always begin at the beginning: some decks keep the last slide in storage
    await page.evaluateOnNewDocument(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* not allowed here */ } });
    await page.goto(url + hash, { waitUntil: 'load', timeout: 45_000 }).catch((e) => notes.push(`load: ${e.message.split('\n')[0]}`));
    await page.evaluate(() => Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 8000))]).then(() => 0));
    await sleep(1200);
    if (!(await page.evaluate(() => Boolean(window.__d2pRef)))) await page.evaluate(pageTools);
    const n = await page.evaluate((s) => window.__d2pRef.find(s), selector);
    if (count && n !== count) notes.push(`slide count changed between loads: ${count}, then ${n}`);
    count = n;
  }
  const state = () => page.evaluate(() => window.__d2pRef.state());
  const same = (a, b) => a.index === b.index && String(a.rect) === String(b.rect) && a.sig === b.sig;

  /** Wait for the slide on screen to change (or not) and come to rest. */
  async function settle(before, maxMs = 1500) {
    const t0 = Date.now();
    let last = await state();
    for (;;) {
      await sleep(120);
      const now = await state();
      const t = Date.now() - t0;
      const changed = !before || !same(now, before);
      if (same(now, last) && (changed ? t > 250 : t > maxMs)) return now;
      if (t > maxMs + 3000) return now;
      last = now;
    }
  }

  /** Wait until nothing has changed for a while. */
  async function rest(last) {
    const t0 = Date.now();
    for (let quiet = 0; quiet < 4 && Date.now() - t0 < 6000;) {
      await sleep(200);
      const now = await state();
      quiet = same(now, last) && !(await page.evaluate(() => window.__d2pRef.moving())) ? quiet + 1 : 0;
      last = now;
    }
    return last;
  }

  /** @type {Map<number, RefSlide>} */
  const shots = new Map();
  const tries = new Map();
  // shown twice and still not certain: a third picture would look the same
  const good = (s) => s && (s.verified || tries.get(s.index - 1) >= 2);

  /** Wait for entrance animations to end, check the text, take the picture. */
  async function shoot(i, method, steps = 0) {
    const t0 = Date.now();
    let prev = -1, stable = 0, info;
    for (;;) {
      const moving = await page.evaluate(() => window.__d2pRef.moving());
      info = await page.evaluate((k) => window.__d2pRef.text(k), i);
      const t = Date.now() - t0;
      stable = info.ownSeen === prev && !moving ? stable + 1 : 0;
      prev = info.ownSeen;
      const whole = info.ownSeen + info.ownCut >= info.own * 0.97;
      if ((t > 700 && stable >= 2 && whole) || (t > 1600 && stable >= 5) || t > 6000) break;
      await sleep(200);
    }
    const st = await state();
    const clip = await page.evaluate((k) => window.__d2pRef.clip(k), i);
    // puppeteer counts a clip from the top of the document, the page tools count from the top of the window
    const [sx, sy] = await page.evaluate(() => [scrollX, scrollY]);
    const image = Buffer.from(await page.screenshot({ clip: { ...clip, x: clip.x + sx, y: clip.y + sy }, type: 'jpeg', quality: 88, captureBeyondViewport: false }));
    const after = await state(); // a deck on autoplay may have moved on meanwhile
    const seen = info.own ? info.ownSeen / info.own : 1;
    const cut = info.own ? info.ownCut / info.own : 0;
    const verified = longPage || (count === 1 || (st.index === i && after.index === i)) && seen + cut >= 0.9 && seen > 0.3 && info.foreignSeen <= Math.max(4, info.own * 0.05);
    const shot = { index: i + 1, image, method, steps, seen: Math.round(seen * 1000) / 1000, cut: Math.round(cut * 1000) / 1000, foreign: info.foreignSeen, verified, text: info.text, size: { width: clip.width, height: clip.height } };
    const old = shots.get(i);
    if (!old || verified || (!old.verified && shot.seen > old.seen)) shots.set(i, shot);
    if (st.index === i) tries.set(i, (tries.get(i) ?? 0) + 1);
    log(`slide ${i + 1}/${count} ${method}${steps ? ` +${steps} steps` : ''} seen ${Math.round(seen * 100)}%${cut ? `, ${Math.round(cut * 100)}% cut off by the deck itself` : ''}${verified ? '' : ' NOT VERIFIED'}`);
  }

  try {
    await load();
    const wanted = new Set(pick(count, maxSlides));
    const missing = () => [...wanted].filter((i) => !good(shots.get(i)));

    // an ordinary long web page, with no slides in it: only its first screen can be pictured
    longPage = await page.evaluate(() => window.__d2pRef.slides[0] === document.body && document.documentElement.scrollHeight > innerHeight * 1.3);
    if (count === 1) {
      await shoot(0, 'start');
    } else {
      let first = true;
      for (const key of ['ArrowRight', 'Space', 'window ArrowRight', 'ArrowDown', 'PageDown']) {
        if (!missing().length || late()) break;
        if (!first) await load();
        first = false;
        await walk(key);
      }
      for (const how of ['scroll', 'dot', 'hash', 'isolated']) {
        if (!missing().length || late()) break;
        await load();
        let failures = 0;
        for (const i of missing()) {
          if (late() || failures >= 2) break; // this way does not work on this deck
          if (how === 'isolated') { if (shots.get(i)?.seen >= 0.9) continue; await load(); }
          if (await jump(how, i)) await shoot(i, how); else failures++;
        }
      }
    }

    /** Press one key again and again, taking a picture of every slide that comes to rest on screen. */
    async function walk(key) {
      const visited = new Set();
      let st = await settle(null);
      const take = async (steps) => { if (wanted.has(st.index) && (steps || !good(shots.get(st.index)))) await shoot(st.index, visited.size === 1 ? 'start' : `key ${key}`, steps); };
      if (st.index >= 0) { visited.add(st.index); await take(0); st = await rest(await state()); }
      for (let idle = 0, steps = 0; idle < 3 && !late();) {
        // "window X": sent to window only. Some decks listen on both window and document, and skip every other slide.
        if (key.startsWith('window ')) await page.evaluate((k) => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, cancelable: true })); }, key.slice(7));
        else await page.keyboard.press(key);
        let now = await settle(st);
        // something moved inside the slide: let it finish, so that an animation played again does not pass for a step
        if (now.index === st.index && now.sig !== st.sig) now = await rest(now);
        if (now.index !== st.index) {
          if (visited.has(now.index) || now.index < 0) { if (now.index < 0) notes.push(`key ${key}: no slide on screen after slide ${st.index + 1}`); break; }
          st = now; steps = 0; idle = 0;
          if (!missing().length) break;
          visited.add(st.index);
          await take(0);
          if (wanted.has(st.index)) st = await rest(await state());
        } else if (now.sig !== st.sig && steps < 40) {
          st = now; steps++; idle = 0;
          await take(steps);
          st = await rest(await state());
        } else {
          st = now; idle++;
        }
      }
    }

    /** Try to bring slide i on screen some other way. */
    async function jump(how, i) {
      if (how === 'isolated') {
        await page.evaluate((k) => window.__d2pRef.isolate(k), i);
        await sleep(600);
        return true;
      }
      if (how === 'hash') {
        const forms = ['#/', '#', '#slide-', '#slide'].flatMap((f) => [[f, 0], [f, 1]]);
        for (const form of hashForm ? [hashForm] : forms) {
          const h = form[0] + (i + form[1]);
          await page.evaluate((x) => { location.hash = x; }, h);
          if ((await settle(null, 600)).index === i) { hashForm = form; return true; }
          await load(h); // some decks read it only once, while loading
          if ((await state()).index === i) { hashForm = form; return true; }
        }
        return false;
      }
      const before = await state();
      const did = await page.evaluate((h, k) => (h === 'scroll' ? (window.__d2pRef.scrollTo(k), true) : window.__d2pRef.dot(k)), how, i);
      return did && (await settle(before.index === i ? null : before, 900)).index === i;
    }

    // slides nobody managed to show still get a row, with the text read from the page
    const slides = [];
    for (let i = 0; i < count; i++) {
      slides.push(shots.get(i) ?? { index: i + 1, image: null, method: wanted.has(i) ? 'failed' : 'not asked', steps: 0, seen: 0, cut: 0, foreign: 0, verified: false,
        text: await page.evaluate((k) => window.__d2pRef.text(k).text, i) });
    }
    if (late()) notes.push(`stopped after ${Math.round(deadlineMs / 1000)} s`);
    return { slides, picked: [...wanted].map((i) => i + 1), longPage, notes };
  } finally {
    await context.close().catch(() => {});
    await close();
  }
}

/** Serve a local deck through src/server.js, so that it runs as it does in the tool. */
async function address(input) {
  if (/^https?:/i.test(input)) return { url: input, close: async () => {} };
  const file = path.resolve(input);
  let serveDir;
  try { ({ serveDir } = await import('../src/server.js')); } catch { /* not built yet */ }
  if (!serveDir) return { url: pathToFileURL(file).href, close: async () => {} };
  const s = await serveDir(path.dirname(file));
  return { url: new URL(encodeURIComponent(path.basename(file)), s.url.endsWith('/') ? s.url : s.url + '/').href, close: () => s.close() };
}
