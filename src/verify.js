/**
 * Read a finished .pptx back and compare it with the source slides.
 *
 * This checks content: every slide is there, its text is real text, pictures exist, nothing is blank. It cannot see
 * what the slide looks like.
 */
import JSZip from 'jszip';

/** Below this share of kept characters a slide has lost text. Above it, it has only if whole words are gone. */
export const MIN_COVERAGE = 0.97;

// ---------------------------------------------------------------------------
// XML: just enough to walk a slide
// ---------------------------------------------------------------------------

/** @typedef {{name: string, attrs: Record<string, string>, children: Node[], text: string}} Node */

const TOKEN = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|(<)/g;
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const decode = (s) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
  if (name) return ENTITIES[name] ?? all;
  const code = hex ? parseInt(hex, 16) : Number(dec);
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

/** Parse XML into a tree. Throws when it is not well formed. @returns {Node} */
function parseXml(xml) {
  // eslint-disable-next-line no-control-regex
  if (/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(xml) || /&#(?:x0*(?:[0-8bcef]|1[\da-f])|0*(?:[0-8]|1[124-9]|2\d|3[01]));/i.test(xml)) throw new Error('control character');
  if (/&(?!(?:#x[\da-f]+|#\d+|lt|gt|amp|quot|apos);)/i.test(xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ''))) throw new Error('stray "&"');
  const top = { name: '', attrs: {}, children: [], text: '' };
  const stack = [top];
  for (const m of xml.matchAll(TOKEN)) {
    const here = stack[stack.length - 1];
    const [, cdata, close, name, rawAttrs, selfClose, text, stray] = m;
    if (stray) throw new Error('stray "<"');
    if (cdata !== undefined) here.text += cdata;
    else if (text !== undefined) here.text += decode(text);
    else if (name && close) {
      if (here.name !== name) throw new Error(`</${name}> closes <${here.name}>`);
      stack.pop();
    } else if (name) {
      const attrs = Object.create(null);
      for (const [, key, dq, sq] of rawAttrs.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        if (key in attrs) throw new Error(`${key} is given twice in <${name}>`);
        attrs[key] = decode(dq ?? sq);
      }
      const node = { name, attrs, children: [], text: '' };
      here.children.push(node);
      if (!selfClose) stack.push(node);
    }
  }
  if (stack.length !== 1) throw new Error(`<${stack[stack.length - 1].name}> is never closed`);
  return top;
}

const child = (node, name) => node?.children.find((c) => c.name === name);

/** Every descendant, depth first. mc:Fallback repeats its sibling mc:Choice for old readers, so it is skipped. */
function* walk(node) {
  for (const c of node.children) {
    if (c.name === 'mc:Fallback') continue;
    yield c;
    yield* walk(c);
  }
}

const find = (node, name) => {
  for (const n of walk(node)) if (n.name === name) return n;
  return undefined;
};

// ---------------------------------------------------------------------------
// Package
// ---------------------------------------------------------------------------

/** Resolve a relationship target against the part that holds it. */
function resolvePart(from, target) {
  if (target.startsWith('/')) return target.slice(1);
  const out = from.split('/').slice(0, -1);
  for (const p of target.split('/')) {
    if (p === '..') out.pop();
    else if (p && p !== '.') out.push(p);
  }
  return out.join('/');
}

/** Relationships of a part: id -> { type, part, external }. */
async function relsOf(zip, part) {
  const cut = part.lastIndexOf('/') + 1;
  const file = zip.file(`${part.slice(0, cut)}_rels/${part.slice(cut)}.rels`);
  const rels = new Map();
  if (!file) return rels;
  for (const n of walk(parseXml(await file.async('string')))) {
    if (n.name !== 'Relationship') continue;
    const external = n.attrs.TargetMode === 'External';
    rels.set(n.attrs.Id, {
      type: (n.attrs.Type ?? '').split('/').pop(), external, part: external ? null : resolvePart(part, n.attrs.Target ?? ''),
    });
  }
  return rels;
}

// ---------------------------------------------------------------------------
// One slide
// ---------------------------------------------------------------------------

const FILLS = new Set(['a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill']);
const hasFill = (node) => !!node?.children.some((c) => FILLS.has(c.name));

/** Is this run painted with a fully transparent colour? */
function isTransparent(run) {
  const fill = child(child(run, 'a:rPr'), 'a:solidFill');
  const alpha = fill && find(fill, 'a:alpha');
  return !!alpha && Number(alpha.attrs.val) < 5000; // thousandths of a percent
}

// Unknown pixels (pictures, gradients and theme colours) cannot prove a match.
function background(props, behind) {
  const fill = child(props, 'a:solidFill');
  if (!fill) return hasFill(props) ? null : behind;
  const alpha = find(fill, 'a:alpha');
  if (alpha && Number(alpha.attrs.val) === 0) return behind;
  if (alpha && Number(alpha.attrs.val) !== 100000) return null;
  return child(fill, 'a:srgbClr')?.attrs.val?.toUpperCase() ?? null;
}

/** All text a reader of this object can see. */
function visibleText(node, paper, result) {
  let text = '';
  function visit(n, bg) {
    if (n.name === 'mc:Fallback') return;
    if (n.name === 'a:tc') bg = background(child(n, 'a:tcPr'), bg);
    if (n.name === 'a:r' || n.name === 'a:fld') {
      const words = child(n, 'a:t')?.text ?? '';
      const props = child(n, 'a:rPr');
      const ink = child(child(props, 'a:solidFill'), 'a:srgbClr')?.attrs.val?.toUpperCase();
      const highlight = child(child(props, 'a:highlight'), 'a:srgbClr')?.attrs.val?.toUpperCase();
      if (isTransparent(n) || (ink && ink === (highlight ?? bg))) {
        if (result && words.trim()) result.invisible += words;
      } else text += words;
      return;
    }
    if (n.name === 'a:br' || n.name === 'a:p') text += '\n';
    for (const c of n.children) visit(c, bg);
  }
  visit(node, paper);
  return text;
}

/** Position of an object as fractions of the slide, or null when it has none. */
function boxOf(obj, size) {
  const xfrm = child(child(obj, 'p:spPr'), 'a:xfrm') ?? child(obj, 'p:xfrm') ?? child(child(obj, 'p:grpSpPr'), 'a:xfrm');
  const off = child(xfrm, 'a:off')?.attrs;
  const ext = child(xfrm, 'a:ext')?.attrs;
  if (!off || !ext || !size) return null;
  return { x: off.x / size.w, y: off.y / size.h, w: ext.cx / size.w, h: ext.cy / size.h };
}

const isOff = (b) => !!b && (b.x >= 1 || b.y >= 1 || b.x + b.w < 0 || b.y + b.h < 0);
const isFull = (b) => !!b && b.x <= 0.02 && b.y <= 0.02 && b.x + b.w >= 0.98 && b.y + b.h >= 0.98;

const OBJECTS = new Set(['p:sp', 'p:pic', 'p:graphicFrame', 'p:cxnSp']);

/** @returns {{text: string, objects: number, pictures: number, visible: number, offText: string, missingPictures: number}} */
function readSlide(tree, rels, zip, size) {
  const spTree = find(tree, 'p:spTree');
  const out = { text: '', objects: 0, pictures: 0, visible: 0, offText: '', missingPictures: 0 };
  if (!spTree) return out;

  out.invisible = '';
  const paper = background(find(tree, 'p:bgPr'), 'FFFFFF');
  const layers = [];
  for (const top of spTree.children) {
    const leaves = OBJECTS.has(top.name) ? [top] : [...walk(top)].filter((n) => OBJECTS.has(n.name));
    if (leaves.length === 0) continue;
    const off = isOff(boxOf(top, size));
    for (const obj of leaves) {
      out.objects++;
      const box = boxOf(obj, size);
      const props = child(obj, 'p:spPr');
      let bg = paper;
      if (box) {
        for (const b of layers) {
          if (b.x <= box.x && b.y <= box.y && b.x + b.w >= box.x + box.w && b.y + b.h >= box.y + box.h) bg = b.color;
        }
      }
      const color = background(props, bg);
      const text = visibleText(obj, color, out);
      if (box && (hasFill(props) || obj.name === 'p:pic')) layers.push({ ...box, color: obj.name === 'p:pic' ? null : color });
      if (obj.name === 'p:pic') out.pictures++;
      if (off) {
        out.offText += text;
        continue;
      }
      out.text += text + '\n';
      const spPr = child(obj, 'p:spPr');
      const painted = hasFill(spPr) || hasFill(child(spPr, 'a:ln')) || !!child(obj, 'p:style');
      // A plain sheet of colour over the whole slide is a background, not content.
      const content = text.trim() !== '' || ['p:pic', 'p:graphicFrame'].includes(obj.name)
        || find(spPr ?? obj, 'a:blip') || (painted && !(top === obj && isFull(boxOf(obj, size))));
      if (content) out.visible++;
    }
  }
  if (find(child(child(tree, 'p:sld'), 'p:cSld') ?? tree, 'p:bg') && find(find(tree, 'p:bg'), 'a:blip')) out.visible++;

  for (const n of walk(tree)) {
    if (n.name !== 'a:blip') continue;
    const rel = rels.get(n.attrs['r:embed'] ?? n.attrs['r:link']);
    if (!rel || (!rel.external && !zip.file(rel.part))) out.missingPictures++;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Text coverage
// ---------------------------------------------------------------------------

const normalise = (s) => s.normalize('NFKC').toLowerCase().replace(/[\u00ad\u200b-\u200f\u2060\ufe0e\ufe0f\ufeff]/g, '');
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
const USED = '\0';

/**
 * How much of `source` is present in `target`? Order between pieces does not matter (shapes are written in painting
 * order), but each character of the target can account for only one character of the source.
 *
 * Words are matched longest first. A word that is not there in one piece (a line wrapped inside it, or it was split
 * over two text boxes) may be matched in parts of at least 3 letters, or 2 Chinese, Japanese or Korean characters.
 * @returns {{chars: number, kept: number, missing: string[]}}
 */
export function compareText(source, target) {
  const words = normalise(source).split(/\s+/).filter(Boolean);
  const original = source.split(/\s+/).filter(Boolean);
  const keptPer = new Array(words.length).fill(0);
  let pool = normalise(target).replace(/[\s\0]+/g, '');

  const take = (piece) => {
    const at = pool.indexOf(piece);
    if (at < 0) return false;
    pool = pool.slice(0, at) + USED.repeat(piece.length) + pool.slice(at + piece.length);
    return true;
  };

  const order = words.map((_, i) => i).sort((a, b) => words[b].length - words[a].length);
  const leftovers = order.filter((i) => {
    if (!take(words[i])) return true;
    keptPer[i] = words[i].length;
    return false;
  });

  for (const i of leftovers) {
    const word = words[i];
    const min = CJK.test(word) ? 2 : 3;
    for (let pos = 0; pos < word.length;) {
      // Longest prefix still in the pool. If k characters are there so are k-1, so bisect.
      let lo = 0;
      let hi = word.length - pos;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (pool.includes(word.slice(pos, pos + mid))) lo = mid;
        else hi = mid - 1;
      }
      const tail = keptPer[i] > 0 && pos + lo === word.length; // "th" + "e": the last bit of a word mostly found
      if (lo >= min || (lo > 0 && tail)) {
        take(word.slice(pos, pos + lo));
        keptPer[i] += lo;
        pos += lo;
      } else {
        pos++;
      }
    }
  }

  // Runs of neighbouring words that are mostly gone, for the report.
  const missing = [];
  let run = [];
  for (let i = 0; i <= words.length; i++) {
    if (i < words.length && keptPer[i] < words[i].length / 2) run.push(original.length === words.length ? original[i] : words[i]);
    else if (run.length) {
      missing.push(run.join(' '));
      run = [];
    }
  }
  return {
    chars: words.reduce((n, w) => n + w.length, 0),
    kept: keptPer.reduce((n, k) => n + k, 0),
    missing: missing.sort((a, b) => b.length - a.length),
  };
}

const shorten = (s, n = 60) => ([...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s);
const percent = (x) => `${Math.floor(x * 1000) / 10}%`;

// ---------------------------------------------------------------------------
// verify
// ---------------------------------------------------------------------------

/**
 * @typedef {object} SlideCheck
 * @property {number} index 1-based
 * @property {number} coverage 0..1, share of the source characters found as real text on this slide
 * @property {number} objects how many PowerPoint objects the slide holds, pictures included
 * @property {number} pictures how many of them are pictures
 * @property {number} chars source characters, spaces not counted
 * @property {number} kept how many of those were found
 * @property {string[]} missing the longest pieces of text that were not found
 * @property {string[]} warnings
 */

/**
 * @param {Buffer|Uint8Array} pptx
 * @param {{index?: number, text?: string, notes?: string}[]} slides source slides, in order
 * @returns {Promise<{ok: boolean, slides: SlideCheck[], warnings: string[]}>} ok is true only when nothing is wrong
 */
export async function verify(pptx, slides) {
  const warnings = [];
  const unreadable = (why) => ({
    ok: false,
    slides: slides.map((s, i) => check(s, i, null, [])),
    warnings: [`The PowerPoint file could not be read back: ${why}`],
  });

  let zip;
  let parts;
  let size = null;
  try {
    zip = await JSZip.loadAsync(pptx);
    const main = 'ppt/presentation.xml';
    const tree = parseXml(await zip.file(main).async('string'));
    const rels = await relsOf(zip, main);
    const sz = find(tree, 'p:sldSz')?.attrs;
    if (sz) size = { w: Number(sz.cx), h: Number(sz.cy) };
    const list = find(tree, 'p:sldIdLst')?.children ?? [];
    parts = list.map((n) => rels.get(n.attrs['r:id'])?.part ?? null);
  } catch (err) {
    return unreadable(zip ? 'it has no valid presentation inside' : err.message.split(/[.(]/)[0]);
  }

  if (slides.length === 0) warnings.push('No source slides were given, so nothing could be checked.');
  if (parts.length > slides.length && slides.length > 0) {
    warnings.push(`The PowerPoint file has ${parts.length} slides, the deck has ${slides.length}.`);
  }

  const checked = [];
  for (let i = 0; i < slides.length; i++) {
    const problems = [];
    let found = null;
    const part = parts[i];
    if (i >= parts.length) problems.push('missing: this slide is not in the PowerPoint file');
    else if (!part || !zip.file(part)) problems.push('missing: the PowerPoint file lists this slide but does not contain it');
    else {
      try {
        const rels = await relsOf(zip, part);
        const tree = parseXml(await zip.file(part).async('string'));
        for (const n of walk(tree)) {
          for (const key of ['r:id', 'r:embed', 'r:link']) {
            if (n.attrs[key] && !rels.has(n.attrs[key]) && n.name !== 'a:blip') throw new Error(`<${n.name}> points at nothing`);
          }
        }
        found = readSlide(tree, rels, zip, size);
        found.notes = '';
        for (const rel of rels.values()) {
          if (rel.type === 'notesSlide' && zip.file(rel.part)) found.notes += visibleText(parseXml(await zip.file(rel.part).async('string')));
        }
      } catch (err) {
        problems.push(`damaged: PowerPoint may refuse or repair this slide (${err.message})`);
      }
    }
    checked.push(check(slides[i], i, found, problems));
  }

  return {
    ok: warnings.length === 0 && checked.length > 0 && checked.every((s) => s.warnings.length === 0),
    slides: checked,
    warnings,
  };
}

/** Judge one slide. `found` is null when there is no slide to look at. @returns {SlideCheck} */
function check(source, i, found, warnings) {
  const { chars, kept, missing } = compareText(source.text ?? '', found?.text ?? '');
  const coverage = chars ? kept / chars : found ? 1 : 0;

  if (found) {
    const blank = found.visible === 0;
    if (blank) warnings.push('blank: there is nothing on this slide');
    else if (chars && (coverage < MIN_COVERAGE || missing.length)) {
      const what = kept === 0 ? 'none of the text was kept as text' : `${percent(coverage)} of the text was kept as text`;
      warnings.push(missing.length ? `${what}, missing for example: "${shorten(missing[0])}"` : what);
    }
    if (found.invisible) warnings.push(`transparent text or text matching its background: "${shorten(found.invisible)}"`);
    if (found.offText.trim()) warnings.push(`text outside the slide edge: "${shorten(found.offText.trim().replace(/\s+/g, ' '))}"`);
    if (found.missingPictures) warnings.push(`${found.missingPictures} picture${found.missingPictures > 1 ? 's' : ''} cannot be shown`);
    if (source.notes?.trim()) {
      const notes = compareText(source.notes, found.notes);
      if (notes.kept / notes.chars < MIN_COVERAGE) warnings.push('speaker notes were not kept');
    }
  }
  return {
    index: source.index ?? i + 1,
    coverage,
    objects: found?.objects ?? 0,
    pictures: found?.pictures ?? 0,
    chars,
    kept,
    missing: missing.slice(0, 5).map((s) => shorten(s)),
    warnings,
  };
}
