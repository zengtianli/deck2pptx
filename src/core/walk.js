/** Bring every slide of a live deck onto the screen, one after the other, and say which one is really there. */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {import('puppeteer-core').Page} page
 * @param {number} count
 * @param {(index: number, how: string) => Promise<void>} visit called once or more per slide while it is on screen;
 *   more than once when the slide reveals its content step by step, so the last call sees the most
 * @returns {Promise<number[]>} slides that could not be reached by navigating and were forced onto the screen
 */
export async function walkSlides(page, count, visit) {
  const agent = (fn, ...args) => page.evaluate(fn, ...args);
  const settle = (o) => agent((opts) => window.__d2p.settle(opts), o);
  const current = () => agent(() => window.__d2p.current());
  const seen = new Set();

  await settle({ min: 300, max: 4000 });

  if (count === 1) {
    await visit(0, 'only');
    return [];
  }

  if (await agent(() => window.__d2p.scrolls())) {
    for (let i = 0; i < count; i++) {
      await agent((k) => window.__d2p.scrollTo(k), i);
      await settle({ min: 150, max: 2500 });
      if ((await agent((k) => window.__d2p.visibility(k), i)) < 0.6) continue;
      seen.add(i);
      await visit(i, 'scroll');
    }
  } else if (await agent(() => typeof window.Reveal?.slide === 'function' && typeof window.Reveal?.getIndices === 'function')) {
    for (let i = 0; i < count; i++) {
      // The deck's own script may fail; a slide it does not bring up is forced onto the screen below.
      await agent((k) => {
        try {
          const s = window.__d2p.slides[k];
          const { h, v } = window.Reveal.getIndices(s);
          window.Reveal.slide(h, v ?? 0, 1e4);
        } catch { /* see above */ }
      }, i);
      await settle({ min: 250, max: 3000 });
      // A slide of placed parts only has no height of its own, so it cannot be seen; the deck knows it is there.
      if ((await current()) !== i && !(await agent((k) => {
        const e = window.__d2p.slides[k];
        return !e.offsetHeight && window.Reveal.getCurrentSlide?.() === e;
      }, i))) continue;
      seen.add(i);
      await visit(i, 'reveal');
    }
  } else {
    await byKeyboard();
    if (seen.size > 1 && seen.size < count) await byEvent();
  }

  const left = [];
  for (let i = 0; i < count; i++) {
    if (seen.has(i)) continue;
    if (await agent((k) => window.__d2p.pressDot(k), i)) {
      await settle({ min: 900, max: 3000 });
      if ((await current()) === i) {
        seen.add(i);
        await visit(i, 'dot');
        continue;
      }
    }
    left.push(i);
    await agent((k) => window.__d2p.isolate(k), i);
    await settle({ min: 150, max: 2000 });
    await visit(i, 'forced');
    await agent(() => window.__d2p.unforce());
  }
  return left;

  /**
   * A deck that listens for the same key twice (on the window and on the document) jumps over slides. An event given to
   * the window alone is heard once, so on the way back those slides come up by themselves, page numbers and all.
   */
  async function byEvent() {
    let cur = await current();
    const back = cur >= count / 2;
    for (let n = 0, dead = 0; n < count + 4 && dead < 2 && seen.size < count; n++) {
      await agent((key, keyCode) => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true }));
      }, back ? 'ArrowLeft' : 'ArrowRight', back ? 37 : 39);
      await settle({ min: 200, max: 2500 });
      const next = await current();
      dead = next === cur ? dead + 1 : 0;
      cur = next;
      if (cur < 0 || seen.has(cur)) continue;
      seen.add(cur);
      await visit(cur, 'keys');
    }
  }

  async function byKeyboard() {
    // In reveal.js-like decks the arrow skips the slides of a column; the space bar visits them all.
    const keys = (await agent(() => Boolean(window.__d2p.frame))) ? ['Space', 'ArrowRight', 'ArrowDown', 'PageDown'] : ['ArrowRight', 'PageDown', 'ArrowDown', 'Space'];
    let cur = await current();
    if (cur > 0) {
      await page.keyboard.press('Home');
      await settle({ min: 300, max: 2500 });
      const at = await current();
      if (at === cur) await agent(() => scrollTo(0, 0));
      cur = at >= 0 ? at : cur;
    }
    let key = 0;
    let dead = 0; // presses in a row that changed nothing
    let worked = false; // the present key has moved the deck before
    let steps = 0;
    let stepDeck = false; // has any slide revealed content in steps?
    const limit = count * 12 + 40;
    for (let presses = 0; presses < limit; presses++) {
      if (cur >= 0 && !(dead > 0 && seen.has(cur))) {
        seen.add(cur);
        await visit(cur, 'keys');
      }
      // Once everything has been on screen, one more press only matters in a deck that reveals content in steps.
      if (seen.size === count && cur === count - 1 && !stepDeck) break;
      const print = cur >= 0 ? await agent((i) => window.__d2p.fingerprint(i), cur) : null;
      await agent(() => document.activeElement?.blur?.());
      await page.keyboard.press(keys[key]);
      let next = cur;
      for (let t = 0; t < 1200; t += 60) {
        await sleep(60);
        next = await current();
        if (next !== cur && next >= 0) break;
        // A step was revealed on the same slide: no need to wait out a page turn.
        if (stepDeck && t >= 180 && cur >= 0 && (await agent((i) => window.__d2p.fingerprint(i), cur)) !== print) break;
      }
      await settle({ min: 200, max: 2500 });
      const stable = await current();
      if (stable >= 0) next = stable;

      if (next !== cur && next >= 0) {
        if (seen.has(next)) break; // back at the start
        cur = next;
        dead = 0;
        steps = 0;
        worked = true;
        continue;
      }
      const changed = cur >= 0 && (await agent((i) => window.__d2p.fingerprint(i), cur)) !== print;
      if (changed && steps < 25) {
        stepDeck = true;
        steps++;
        dead = 0;
        worked = true;
        continue;
      }
      dead++;
      if (dead >= (worked && cur < count - 1 ? 3 : 2)) {
        if (worked && cur === count - 1) break;
        key++;
        dead = 0;
        if (key >= keys.length) break;
      }
    }
  }
}
