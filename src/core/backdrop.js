/** The picture behind the text of a slide: scenery PowerPoint has no words for, photographed with the content hidden. */

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** Is the whole rectangle inside the window? Then the page need not be resized for the photograph. */
async function snap(page, rect, options = {}) {
  const inside = await page.evaluate((r) => r.x - scrollX >= -0.5 && r.y - scrollY >= -0.5 &&
    r.x - scrollX + r.width <= innerWidth + 0.5 && r.y - scrollY + r.height <= innerHeight + 0.5, rect);
  const scale = Math.min(2, Math.max(1, 1920 / rect.width));
  const shot = await page.screenshot({
    type: 'png', clip: { ...rect, scale: options.scale ?? scale }, captureBeyondViewport: !inside, omitBackground: Boolean(options.transparent),
    optimizeForSpeed: true,
  });
  return Buffer.from(shot);
}

/**
 * Photograph what is behind slide `index`, which must be on screen now.
 * @param {import('puppeteer-core').Page} page the deck
 * @param {import('puppeteer-core').Page} bench an empty page to measure pixels in
 * @param {'auto'|'always'|'never'} mode
 * @returns {Promise<{color?: string, image?: Buffer, type?: 'png'|'jpeg', thumb?: string}>} a plain colour when one colour is all there is
 */
export async function takeBackdrop(page, bench, index, mode) {
  const rect = await page.evaluate((i) => window.__d2p.openBackdrop(i), index);
  let png;
  try {
    if (rect.width < 2 || rect.height < 2) return {};
    await frames(page);
    png = await snap(page, rect);
  } finally {
    await page.evaluate(() => window.__d2p.closeBackdrop());
  }
  const seen = await bench.evaluate(measure, png.toString('base64'));
  if (seen.color && mode !== 'always') return { color: seen.color };
  const jpeg = Buffer.from(seen.jpeg, 'base64');
  // Flat artwork is smaller and cleaner as PNG, photographs and gradients as JPEG.
  const image = seen.png ? Buffer.from(seen.png, 'base64') : png;
  return image.length <= Math.max(jpeg.length * 1.5, 250_000) ? { image, type: 'png', thumb: seen.thumb } : { image: jpeg, type: 'jpeg', thumb: seen.thumb };
}

/**
 * Wait, not for ever, until the background pictures and embedded pages on screen with slide `index` have come.
 * @returns {Promise<{pictures: string[], pages: string[]}>} the addresses of those that did not
 */
export async function awaitLoads(page, index) {
  const pictures = await page.evaluate((i) => window.__d2p.backgrounds(i), index);
  const list = await page.evaluateHandle((i) => window.__d2p.embedded(i), index);
  // What reveal.js should show behind this slide, but does not.
  const pages = await page.evaluate((i) => window.__d2p.unshown(i), index);
  await Promise.all([...(await list.getProperties()).values()].map(async (handle) => {
    const el = handle.asElement();
    const name = await el?.evaluate((e) => (e.getAttribute('src') ? e.src : e.dataset.src || 'a page inside the deck')).catch(() => null);
    if (name && !(await hasCome(await el.contentFrame().catch(() => null)))) pages.push(name);
  }));
  await list.dispose();
  return { pictures, pages };
}

/** Did the page inside this frame arrive? A refused or unreachable one shows the browser's own error page. */
async function hasCome(frame, limit = 8000) {
  const end = Date.now() + limit;
  while (frame && Date.now() < end) {
    const at = await Promise.race([
      frame.evaluate(() => ({ href: location.href, done: document.readyState === 'complete', status: performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0 })).catch(() => null),
      pause(1000),
    ]);
    if (at?.href.startsWith('chrome-error:') || at?.status >= 400) return false;
    if (at?.done && at.href !== 'about:blank') {
      await pause(300); // to be drawn
      return true;
    }
    await pause(100);
  }
  return false;
}

/** Photograph one element of the live deck (a chart canvas, a video frame) on a transparent page. */
export async function takeElement(page, id) {
  const rect = await page.evaluate((k) => window.__d2p.openAlone(k), id);
  try {
    if (rect.width < 2 || rect.height < 2) return null;
    await frames(page);
    return await snap(page, rect, { transparent: true });
  } finally {
    await page.evaluate(() => window.__d2p.closeBackdrop());
  }
}

/**
 * Photograph a film: the fullest of a few frames at fixed places, so that the same deck always gives the same picture.
 * A film made of steps that light up one by one shows little at its start. Null when `id` is not a film that plays.
 */
export async function takeFilm(page, id) {
  const length = await page.evaluate((k) => window.__d2p.film(k), id);
  if (!length) return null;
  let best = null;
  for (const share of [0.97, 0.8, 0.6, 0.4]) {
    if (!(await page.evaluate((k, at) => window.__d2p.seek(k, at), id, length * share))) break;
    const png = await takeElement(page, id);
    // The more there is to see, the more the picture weighs. A little more is only noise.
    if (png && (!best || png.length > best.length * 1.03)) best = png;
  }
  return best;
}

/** Runs in the bench page: is the picture one flat colour, and what would it weigh as JPEG? */
async function measure(base64) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const { data } = g.getImageData(0, 0, c.width, c.height);
  const lo = [255, 255, 255];
  const hi = [0, 0, 0];
  for (let p = 0; p < data.length; p += 4) {
    for (let k = 0; k < 3; k++) {
      const v = data[p + k];
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
  }
  const flat = [0, 1, 2].every((k) => hi[k] - lo[k] <= 3);
  const hex = (n) => n.toString(16).padStart(2, '0').toUpperCase();
  const strip = (url) => url.slice(url.indexOf(',') + 1);
  const small = document.createElement('canvas');
  small.width = 96;
  small.height = Math.max(1, Math.round((96 * c.height) / c.width));
  small.getContext('2d').drawImage(c, 0, 0, small.width, small.height);
  return {
    thumb: small.toDataURL('image/png'),
    color: flat ? [0, 1, 2].map((k) => hex(Math.round((lo[k] + hi[k]) / 2))).join('') : null,
    jpeg: strip(c.toDataURL('image/jpeg', 0.9)),
    png: strip(c.toDataURL('image/png')),
  };
}
