/** Contact sheets: an HTML page with the reference row above the result row, photographed with the same browser. */

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const src = (buf) => `data:image/jpeg;base64,${buf.toString('base64')}`;

/**
 * @typedef {object} Cell
 * @property {string} label e.g. "3"
 * @property {Buffer|null} ref
 * @property {string} [refNote] shown in red when the reference is missing or not certain
 * @property {Buffer|null} result
 * @property {string} [resultNote]
 * @property {string} [problem] shown in red under the pair
 */

/**
 * @param {import('puppeteer-core').Browser} browser
 * @param {string} deck
 * @param {string} subtitle
 * @param {Cell[]} cells
 * @param {{perSheet?: number, columns?: number, thumb?: number, results?: boolean}} [opts]
 * @returns {Promise<{png: Buffer, diffs: (object|null)[]}[]>} one entry per sheet; diffs has one entry per cell
 */
export async function contactSheets(browser, deck, subtitle, cells, opts = {}) {
  const { perSheet = 8, columns = 4, thumb = 400, results = true } = opts;
  const sheets = [];
  const total = Math.max(1, Math.ceil(cells.length / perSheet));
  const page = await browser.newPage();
  try {
    for (let s = 0; s < total; s++) {
      const part = cells.slice(s * perSheet, (s + 1) * perSheet);
      const cols = Math.min(columns, Math.max(1, part.length));
      const pic = (buf, note, cls) => (buf
        ? `<div class="pic ${cls}"><img class="${cls}" src="${src(buf)}">${note ? `<b>${esc(note)}</b>` : ''}</div>`
        : `<div class="pic none ${cls}">${esc(note || 'none')}</div>`);
      const groups = [];
      for (let k = 0; k < part.length; k += cols) {
        const row = part.slice(k, k + cols);
        groups.push(`<div class="side">${results ? '<span>HTML</span><span>PPTX</span>' : '<span>HTML</span>'}</div>`
          + row.map((c) => `<div class="cell"><div class="n">${esc(c.label)}</div>${pic(c.ref, c.refNote, 'ref')}${results ? pic(c.result, c.resultNote, 'res') : ''}<div class="p">${esc(c.problem || '')}</div></div>`).join('')
          + '<div></div>'.repeat(cols - row.length));
      }
      const width = 72 + cols * (thumb + 12) + 12;
      await page.setViewport({ width, height: 600 });
      await page.setContent(`<!doctype html><meta charset="utf-8"><style>
        *{box-sizing:border-box}body{margin:0;background:#8d96a3;font:13px/1.3 -apple-system,"Segoe UI",sans-serif;display:flex;color:#111}
        .margin{width:44px;background:#1c2733;color:#fff;writing-mode:vertical-rl;transform:rotate(180deg);text-align:right;padding:12px 8px;display:flex;gap:18px;align-items:center;justify-content:flex-end;white-space:nowrap;overflow:hidden}
        .margin b{font-size:24px}.margin span{font-size:13px;opacity:.85}
        .grid{display:grid;grid-template-columns:28px repeat(${cols},${thumb}px);gap:12px 12px;padding:10px 12px 8px 0}
        .side{display:flex;flex-direction:column;padding-top:22px}.side span{flex:1;writing-mode:vertical-rl;transform:rotate(180deg);text-align:center;font-weight:700;letter-spacing:.1em}
        .n{font-size:16px;font-weight:700;height:22px}.pic{position:relative;width:${thumb}px;margin-bottom:4px;line-height:0}.pic img{width:${thumb}px;height:auto;display:block}
        .pic.none{height:${Math.round(thumb * 9 / 16)}px;background:repeating-linear-gradient(45deg,#f4c7c7 0 10px,#f9dede 10px 20px);display:flex;align-items:center;justify-content:center;line-height:1.3;color:#900;font-weight:700;text-align:center;padding:10px}
        .pic b{position:absolute;left:0;bottom:0;background:#b00020;color:#fff;line-height:1.3;padding:2px 6px;font-size:13px}
        .p{color:#7a0000;font-weight:700;background:#ffe3e3;padding:0 4px}.p:empty{display:none}</style>
        <div class="margin"><b>${esc(deck)}</b><span>${esc(subtitle)}${total > 1 ? ` · sheet ${s + 1}/${total}` : ''}</span></div><div class="grid">${groups.join('')}</div>`, { waitUntil: 'load' });
      await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))).then(() => 0));
      const diffs = await page.evaluate(comparePictures);
      const height = await page.evaluate(() => document.querySelector('.grid').scrollHeight);
      await page.setViewport({ width, height });
      sheets.push({ png: Buffer.from(await page.screenshot({ type: 'png' })), diffs });
    }
  } finally { await page.close().catch(() => {}); }
  return sheets;
}

/**
 * Runs inside the sheet page: rough numbers about each pair, to say where to look first.
 * differ: share of a 32x18 grid whose colour is far off. flat: the result is one colour while the reference is not.
 * bands: share of the grid's rows that are near-black from side to side in the result but clearly lighter in the reference.
 * faded: of the inner 14x7 squares of a 16x9 grid that hold something in the reference, the share that is nearly empty in the result: text too
 * faint to read, a picture that did not load, an animation caught before its end.
 */
function comparePictures() {
  const W = 32, H = 18;
  const grid = (img) => {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, W, H);
    return g.getImageData(0, 0, W, H).data;
  };
  const detail = (img) => { // how much light varies inside each square
    const c = document.createElement('canvas'); c.width = 320; c.height = 180;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, 320, 180);
    const d = g.getImageData(0, 0, 320, 180).data, out = [];
    for (let cy = 1; cy < 8; cy++) for (let cx = 1; cx < 15; cx++) { // the edges belong to navigation buttons and progress bars
      let n = 0, sum = 0, sq = 0;
      for (let y = cy * 20; y < cy * 20 + 20; y++) for (let x = cx * 20; x < cx * 20 + 20; x++) { const i = (y * 320 + x) * 4; const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; n++; sum += l; sq += l * l; }
      out.push(Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2)));
    }
    return out;
  };
  const spread = (d) => { let s = 0; for (let k = 0; k < 3; k++) { let lo = 255, hi = 0; for (let i = k; i < d.length; i += 4) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); } s = Math.max(s, hi - lo); } return s; };
  const darkRow = (d, y) => { for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (d[i] + d[i + 1] + d[i + 2] > 60) return false; } return true; };
  const rowLight = (d, y) => { let s = 0; for (let x = 0; x < W; x++) for (let k = 0; k < 3; k++) s += d[(y * W + x) * 4 + k]; return s / (W * 3); };
  return [...document.querySelectorAll('.cell')].map((cell) => {
    const a = cell.querySelector('img.ref'), b = cell.querySelector('img.res');
    if (!a || !b) return null;
    const A = grid(a), B = grid(b);
    let far = 0, band = 0;
    for (let i = 0; i < A.length; i += 4) if (Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]) > 120) far++;
    for (let y = 0; y < H; y++) if (darkRow(B, y) && rowLight(A, y) > 60) band++;
    const a2 = detail(a), b2 = detail(b);
    let busy = 0, gone = 0;
    a2.forEach((v, i) => { if (v > 10) { busy++; if (b2[i] < v * 0.4) gone++; } });
    return { faded: +(busy ? gone / busy : 0).toFixed(3), differ: +(far / (W * H)).toFixed(3), flat: spread(B) < 6 && spread(A) >= 24, bands: +(band / H).toFixed(3) };
  });
}
