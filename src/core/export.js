/** Write the pptx with dom-to-pptx, then add what it leaves out: slide backgrounds and East Asian typefaces. */
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import JSZip from 'jszip';
import { fail } from './browser.js';

const require = createRequire(import.meta.url);

/** dom-to-pptx's browser build, next to its main entry. */
async function bundle() {
  const main = require.resolve('dom-to-pptx');
  return fs.readFile(path.join(path.dirname(main), 'dom-to-pptx.bundle.js'), 'utf8');
}

/** Slide size in inches: 13.333 x 7.5 for 16:9, other shapes keep their proportions. */
export function pageInches({ w, h }) {
  const ratio = w / h;
  if (Math.abs(ratio - 16 / 9) < 0.01) return { width: 13.333, height: 7.5 };
  if (ratio > 16 / 9) return { width: 13.333, height: round(13.333 / ratio) };
  if (ratio >= 1) return { width: round(7.5 * ratio), height: 7.5 };
  return { width: round(10 * ratio), height: 10 };
}
const round = (n) => Math.round(n * 1000) / 1000;

/** Run dom-to-pptx in the prepared page. */
export async function runExporter(page, inches) {
  try {
    await page.evaluate(await bundle());
    const base64 = await page.evaluate(async ({ width, height }) => {
      // A slide less tall than the page would be centred on it, and headers would jump from slide to slide: keep it at the top.
      for (const root of window.__prep.roots) {
        const r = root.getBoundingClientRect();
        const tall = (r.width * height) / width;
        if (r.height < tall - 1) root.getBoundingClientRect = () => new DOMRect(r.x, r.y, r.width, tall);
      }
      const blob = await globalThis.domToPptx.exportToPptx(window.__prep.roots, {
        width, height, skipDownload: true, autoEmbedFonts: false, includePseudoElements: false,
      });
      return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result.slice(r.result.indexOf(',') + 1));
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
    }, inches);
    return Buffer.from(base64, 'base64');
  } catch (err) {
    throw fail('EXPORT_FAILED', `The PowerPoint file could not be written: ${String(err.message).split('\n')[0]}`, err);
  }
}

// ---------------------------------------------------------------------------
// After dom-to-pptx
// ---------------------------------------------------------------------------

const KANA = /[぀-ヿｦ-ﾟ]/;
const HANGUL = /[가-힣ᄀ-ᇿ]/;
const EAST_ASIAN = /[ᄀ-ᇿ⺀-鿿가-퟿豈-﫿＀-￯]/;

/** Typefaces that ship with PowerPoint. */
const FACES = {
  'zh-CN': { sans: 'Microsoft YaHei', serif: 'SimSun', kai: 'KaiTi' },
  'zh-TW': { sans: 'Microsoft JhengHei', serif: 'PMingLiU', kai: 'DFKai-SB' },
  'ja-JP': { sans: 'Yu Gothic', serif: 'Yu Mincho', kai: 'Yu Mincho' },
  'ko-KR': { sans: 'Malgun Gothic', serif: 'Batang', kai: 'Batang' },
};

/** Which East Asian language a deck is in, from its lang attribute or else from its letters. */
export function deckLanguage(lang, text) {
  const tag = String(lang).toLowerCase();
  const count = (re) => (text.match(new RegExp(re.source, 'g')) ?? []).length;
  const total = count(EAST_ASIAN);
  if (total === 0) return null;
  if (count(KANA) > total * 0.1) return 'ja-JP';
  if (count(HANGUL) > total * 0.3) return 'ko-KR';
  if (tag.startsWith('ja')) return 'ja-JP';
  if (tag.startsWith('ko')) return 'ko-KR';
  if (/^zh-(tw|hk|mo|hant)/.test(tag)) return 'zh-TW';
  return 'zh-CN';
}

/**
 * Web fonts that are not installed here would be replaced by PowerPoint with whatever it likes, often a serif face for
 * a sans design. Choose a stand-in with a similar build that every computer with Office has.
 * @param {import('puppeteer').Page} bench an empty page, where only installed fonts count
 * @param {string[]} html the frozen slides
 * @returns {Promise<Map<string, string>>} typeface -> stand-in
 */
export async function chooseFonts(bench, html) {
  const wanted = new Map();
  for (const h of html) for (const [, name, sort] of h.matchAll(/(?:"|&quot;)([^"&;]+?)@@([srm])/g)) wanted.set(name, sort);
  const missing = await bench.evaluate((names) => {
    const g = document.createElement('canvas').getContext('2d');
    const width = (font) => {
      g.font = `72px ${font}`;
      return g.measureText('mmMwWLliI0Oo@Qg&17').width;
    };
    return names.filter((n) => ['monospace', 'serif'].every((f) => width(`"${n}", ${f}`) === width(f)));
  }, [...wanted.keys()]);
  const swaps = new Map();
  for (const name of missing) {
    if (SAFE.test(name)) continue;
    swap(name);
  }
  for (const name of wanted.keys()) if (APPLE.test(name)) swap(name);
  return swaps;

  function swap(name) {
    const narrow = /condensed|narrow|oswald|bebas|anton\b|league gothic|teko|fjalla|compressed/i.test(name);
    const sort = /\b(mono|code)\b/i.test(name) ? 'm' : wanted.get(name);
    swaps.set(name, { s: narrow ? 'Arial Narrow' : 'Arial', r: 'Georgia', m: 'Consolas' }[sort]);
  }
}
/** Only on Apple computers. Named in the file, another program may show a serif face in its place. */
const APPLE = /^(helvetica neue.*|helveticaneue.*|sf ?(pro|mono|compact).*|\.?sf ns.*|\.applesystem.*|menlo|monaco|pingfang.*|hiragino.*|songti.*|st(heiti|song).*|heiti.*|apple sd gothic.*)$/i;
/** Comes with Windows, macOS or Office, so it is worth naming even when it is missing here. */
const SAFE = /^(arial|arial narrow|arial black|helvetica|times|times new roman|georgia|garamond|cambria|calibri|candara|consolas|constantia|corbel|courier new|segoe ui.*|tahoma|trebuchet ms|verdana|palatino.*|book antiqua|century.*|franklin gothic.*|gill sans.*|impact|aptos.*|microsoft (yahei|jhenghei).*|simsun|simhei|kaiti|fangsong|dengxian|yu (gothic|mincho).*|meiryo.*|ms .?(gothic|mincho)|malgun gothic|batang)$/i;

const xml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const unxml = (s) => s.replace(/&(amp|lt|gt|quot|apos|#x?[\da-f]+);/gi, (m, e) =>
  ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e] ?? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));

/** Give one run or paragraph-end property block its final typefaces and language. */
function fixRun(props, text, east, swaps) {
  const cjk = EAST_ASIAN.test(text);
  let latin = null;
  let pitch = '';
  let kind = 'sans';
  for (const [, face] of props.matchAll(/typeface="([^"]*)"/g)) {
    const [, name, sort, tag] = /^(.*?)(?:@@([srm])(sans|serif|kai)?)?$/.exec(face);
    latin ??= name;
    // Says sans, roman or fixed-width, so that PowerPoint picks a like-minded face when this one is not installed.
    if (sort) pitch = ` pitchFamily="${{ s: 34, r: 18, m: 49 }[sort]}" charset="0"`;
    if (tag) kind = tag;
  }
  latin = swaps.get(latin) ?? latin;
  let out = props;
  if (latin !== null) {
    const family = east ? FACES[east][kind] : latin;
    out = out
      .replace(/<a:latin\b[^>]*\/>/, `<a:latin typeface="${latin}"${pitch}/>`)
      .replace(/<a:ea\b[^>]*\/>/, `<a:ea typeface="${family}"/>`)
      .replace(/<a:cs\b[^>]*\/>/, `<a:cs typeface="${latin}"/>`)
      .replace(/(<a:sym\b[^>]*typeface=")[^"]*/, `$1${latin}`);
  }
  if (cjk && east) {
    out = out.replace(/^(<a:(?:rPr|endParaRPr)\b[^>]*?)\s+lang="[^"]*"/, '$1').replace(/^<a:(rPr|endParaRPr)\b/, `<a:$1 lang="${east}"`);
    out = out.replace(/\s+altLang="[^"]*"/, '').replace(/^<a:(rPr|endParaRPr) lang="[^"]*"/, (m) => `${m} altLang="en-US"`);
  }
  return out;
}

function fixText(slideXml, east, swaps) {
  return slideXml
    .replace(/(<a:r>\s*)(<a:rPr\b(?:[^>]*\/>|[\s\S]*?<\/a:rPr>))(\s*<a:t(?:\s[^>]*)?>)([\s\S]*?)(<\/a:t>)/g,
      (m, a, props, b, text, c) => a + fixRun(props, unxml(text), east, swaps) + b + text + c)
    // Anything left over (line breaks, paragraph ends, bullets) only loses the made-up name.
    .replace(/typeface="([^"]*?)@@[srm](?:sans|serif|kai)?"/g, (m, name) => `typeface="${swaps.get(name) ?? name}"`);
}

/** A text box with a filled shape needs no highlighter behind its letters as well. */
function dropDoubledHighlights(slideXml) {
  return slideXml.replace(/<p:sp>[\s\S]*?<\/p:sp>/g, (sp) => {
    const shape = /<p:spPr>[\s\S]*?<\/p:spPr>/.exec(sp)?.[0] ?? '';
    const fill = /<\/a:prstGeom>\s*<a:solidFill>\s*<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(shape)?.[1];
    return fill ? sp.replace(new RegExp(`<a:highlight>\\s*<a:srgbClr val="${fill}"[\\s\\S]*?</a:highlight>`, 'gi'), '') : sp;
  });
}

/**
 * Lines set tighter than their letters are tall: a browser takes the missing room off above and below, presentation
 * programs take it all off the top, and big numbers rise into what is above them. Move such a box down again.
 */
function tightLines(slideXml) {
  return slideXml.replace(/<p:sp>[\s\S]*?<\/p:sp>/g, (sp) => {
    const points = [...sp.matchAll(/<a:spcPts val="(\d+)"/g)].map((m) => Number(m[1]) / 100);
    const size = Math.max(0, ...[...sp.matchAll(/<a:rPr\b[^>]*\bsz="(\d+)"/g)].map((m) => Number(m[1]) / 100));
    if (!points.length || !size || !/<a:t>[^<]/.test(sp)) return sp;
    const down = Math.round((0.45 * size - 0.4 * points[0]) * 12700);
    if (points[0] >= size * 1.05 || down <= 0 || /<a:xfrm[^>]*\brot="-?[1-9]/.test(sp)) return sp;
    const shape = /<p:spPr>[\s\S]*?<\/p:spPr>/.exec(sp)?.[0] ?? '';
    if (/<\/a:prstGeom>\s*<a:noFill\/>\s*<a:ln\s*\/>/.test(shape)) return sp.replace(/(<a:off x="-?\d+" y=")(-?\d+)/, (m, a, y) => a + (Number(y) + down));
    return sp.replace(/(<a:bodyPr\b[^>]*\btIns=")(\d+)/, (m, a, t) => a + (Number(t) + down));
  });
}

/** Table cells: hand the padding on the far side of the words to the words, as a stand-in typeface may be wider. */
function roomyCells(slideXml) {
  return slideXml.replace(/<a:tc\b[\s\S]*?<\/a:tc>/g, (cell) => {
    const align = /<a:pPr\b[^>]*\balgn="(\w+)"/.exec(cell)?.[1] ?? 'l';
    const trim = (xmlText, side, share) => xmlText.replace(new RegExp(`(<a:tcPr\\b[^>]*\\b${side}=")(\\d+)`), (m, a, v) => a + Math.round(Number(v) * share));
    if (align === 'r') return trim(cell, 'marL', 0);
    if (align === 'ctr') return trim(trim(cell, 'marL', 0.2), 'marR', 0.2);
    return trim(cell, 'marR', 0);
  });
}

/**
 * Slides that hold a picture with nothing on it.
 * @param {import('puppeteer').Page} bench any page
 * @param {Buffer} pptx
 * @returns {Promise<Set<number>>} 0-based
 */
export async function emptyPictures(bench, pptx) {
  const zip = await JSZip.loadAsync(pptx);
  const out = new Set();
  const known = new Map();
  for (let i = 0; zip.file(`ppt/slides/slide${i + 1}.xml`); i++) {
    const rels = (await zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`)?.async('string')) ?? '';
    for (const [, name] of rels.matchAll(/Target="\.\.\/media\/([^"]+\.png)"/g)) {
      if (!known.has(name)) {
        const data = await zip.file(`ppt/media/${name}`)?.async('nodebuffer');
        // Nothing at all packs very small.
        known.set(name, Boolean(data) && data.length < 60_000 && await bench.evaluate(async (src) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          if (img.naturalWidth < 12 || img.naturalHeight < 12) return false;
          const c = new OffscreenCanvas(Math.min(1600, img.naturalWidth), Math.min(1600, img.naturalHeight));
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0, c.width, c.height);
          const d = g.getImageData(0, 0, c.width, c.height).data;
          for (let p = 3; p < d.length; p += 4) if (d[p] > 2) return false;
          return true;
        }, `data:image/png;base64,${data.toString('base64')}`));
      }
      if (known.get(name)) out.add(i);
    }
  }
  return out;
}

const REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

/**
 * @param {Buffer} pptx from dom-to-pptx
 * @param {{color?: string, image?: Buffer, type?: string}[]} backdrops one per slide
 * @param {(string|null)[]} east the East Asian language of each slide, if any
 * @param {Map<string, string>} swaps typefaces to replace
 * @param {string} [title] of the deck
 */
export async function finishPptx(pptx, backdrops, east, swaps = new Map(), title = '', prose = []) {
  const zip = await JSZip.loadAsync(pptx);
  for (let i = 0; i < backdrops.length; i++) {
    const name = `ppt/slides/slide${i + 1}.xml`;
    const file = zip.file(name);
    if (!file) throw fail('EXPORT_FAILED', `Slide ${i + 1} is missing from the PowerPoint file that was produced.`);
    // "No wrap" and "grow the box with the text" contradict each other in some programs.
    let body = tightLines(roomyCells(dropDoubledHighlights(fixText(await file.async('string'), east[i], swaps)))).replace(/(<a:bodyPr\b[^>]*wrap="none"[^>]*>)<a:spAutoFit\/>/g, '$1');

    const key = (t) => t.replace(/\s/g, '').toUpperCase();
    const flowing = new Set((prose[i] ?? []).map(key));
    if (flowing.size) body = body.replace(/<p:sp>[\s\S]*?<\/p:sp>/g, (shape) => {
      if (!shape.includes('<a:br')) return shape;
      const text = [...shape.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => unxml(m[1])).join('');
      if (!flowing.has(key(text))) return shape;
      // A wider fallback font can add a line that overlaps the next box.
      return shape.replace('wrap="none"', 'wrap="square"')
        .replace(/(<a:bodyPr\b[^>]*?)\/>/, '$1><a:normAutofit/></a:bodyPr>')
        .replace(/<a:br\s*\/>/g, '');
    });

    const { color, image, type } = backdrops[i] ?? {};
    let bg = '';
    if (image) {
      const ext = type === 'jpeg' ? 'jpeg' : 'png';
      const media = `d2p-backdrop-${i + 1}.${ext}`;
      zip.file(`ppt/media/${media}`, image);
      const relsName = `ppt/slides/_rels/slide${i + 1}.xml.rels`;
      const rels = await zip.file(relsName).async('string');
      zip.file(relsName, rels.replace('</Relationships>', `<Relationship Id="rIdBackdrop" Type="${REL_IMAGE}" Target="../media/${media}"/></Relationships>`));
      bg = '<p:bg><p:bgPr><a:blipFill dpi="0" rotWithShape="1"><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rIdBackdrop"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>';
    } else if (color) {
      bg = `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${xml(color)}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`;
    }
    if (bg) body = body.replace(/<p:bg>[\s\S]*?<\/p:bg>/, '').replace(/<p:cSld\b[^>]*>/, (m) => m + bg);
    zip.file(name, body);
  }

  const core = await zip.file('docProps/core.xml')?.async('string');
  if (core) {
    zip.file('docProps/core.xml', core.replace(/<dc:title>[^<]*/, () => `<dc:title>${xml(title.replace(/[\x00-\x1f]/g, ' '))}`)
      .replace(/(<(dc:subject|dc:creator|cp:lastModifiedBy)>)PptxGenJS[^<]*/g, '$1'));
  }
  const app = await zip.file('docProps/app.xml')?.async('string');
  if (app) zip.file('docProps/app.xml', app.replace(/<Company>PptxGenJS<\/Company>/, '<Company></Company>'));

  // Both picture types must be declared.
  const types = await zip.file('[Content_Types].xml').async('string');
  const missing = ['png', 'jpeg'].filter((x) => !new RegExp(`Extension="${x}"`, 'i').test(types));
  if (missing.length) {
    zip.file('[Content_Types].xml', types.replace(/<Types\b[^>]*>/, (m) => m + missing.map((x) => `<Default Extension="${x}" ContentType="image/${x}"/>`).join('')));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
