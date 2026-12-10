/** Find the slides of a deck and how large they are. */
import { fail } from './browser.js';

/**
 * @param {import('puppeteer-core').Page} page with the agent installed
 * @param {string} [selector] the user's own answer, which always wins
 * @returns {Promise<{count: number, how: string, sizes: {w: number, h: number}[]}>}
 */
export async function detectSlides(page, selector) {
  let found;
  try {
    found = await page.evaluate((sel) => window.__d2p.detect(sel), selector);
  } catch (err) {
    throw fail('LOAD_FAILED', `The page could not be read: ${err.message}`, err);
  }
  if (found.count === 0) {
    throw fail('NO_SLIDES', selector
      ? `Nothing on this page matches "${selector}". Check the selector, or leave it out to let deck2pptx look for the slides itself.`
      : 'No slides were found on this page. It may be an ordinary web page, or a deck built in a way deck2pptx does not know. If you know how its slides are marked up, pass --selector, for example --selector "section.page".');
  }
  return found;
}

/** The size most slides have; slides that are hidden (0 x 0) do not vote. */
export function commonSize(sizes) {
  const votes = new Map();
  for (const { w, h } of sizes) {
    if (w <= 0 || h <= 0) continue;
    const key = `${w}x${h}`;
    votes.set(key, (votes.get(key) ?? 0) + 1);
  }
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  if (!best) return null;
  const [w, h] = best[0].split('x').map(Number);
  return { w, h };
}
