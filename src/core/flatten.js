/**
 * Put the frozen slides into one plain page without scripts, every slide at its natural size, and solve what
 * dom-to-pptx cannot: text inside drawings, decorations made with ::before/::after, and boxes with a look PowerPoint
 * has no words for (those are photographed one by one).
 */

/**
 * @param {{html: string, w: number, h: number}[]} slides
 * @param {{fonts: string[], lang: string, base: string}} page
 */
export function composePage(slides, { fonts, lang, base }) {
  let top = 0;
  const sheets = slides.map((s) => {
    const holder = `<div class="sheet" style="position:absolute;left:0;top:${top}px;width:${s.w}px;height:${s.h}px">${s.html}</div>`;
    top += Math.ceil(s.h) + 8;
    return holder;
  });
  const attr = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return `<!doctype html><html lang="${attr(lang)}"><head><meta charset="utf-8"><base href="${attr(base)}"><title>deck2pptx</title>
<style>${fonts.join('\n').replace(/<\/style/gi, '')}</style>
<style>*,*::before,*::after{animation:none!important;transition:none!important}
*::before,*::after{content:none!important}
html,body{margin:0;background:transparent;height:${top}px}
html[data-alone] *{visibility:hidden!important}
html[data-alone] [data-lit]{opacity:1!important;overflow:visible!important;filter:none!important;clip-path:none!important;mask:none!important}
html[data-alone] [data-own]{visibility:visible!important;color:transparent!important;-webkit-text-fill-color:transparent!important;-webkit-text-stroke-color:transparent!important;text-shadow:none!important;list-style-type:none!important;opacity:1!important}
html[data-alone] [data-tree],html[data-alone] [data-tree] *{visibility:visible!important}</style>
</head><body>${sheets.join('\n')}</body></html>`;
}

/** Runs in the export page. Defines window.__prep. */
export function installPrep() {
  const P = (window.__prep = {});
  const sheets = [...document.querySelectorAll('.sheet')];
  P.roots = sheets.map((s) => s.firstElementChild);
  const css = (e) => getComputedStyle(e);

  P.ready = async (ms) => {
    const images = [...document.images].map((i) => i.decode().catch(() => {}));
    const pause = new Promise((r) => setTimeout(r, ms));
    void document.body.offsetHeight;
    await Promise.race([Promise.all([document.fonts.ready, ...images]), pause]);
    await Promise.race([document.fonts.ready, pause]);
  };

  /** Place an element inside `parent` so that it covers the given screen rectangle. */
  const place = (el, parent, before, rect) => {
    el.style.position = 'absolute';
    el.style.margin = '0';
    el.style.left = '0px';
    el.style.top = '0px';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.style.width = `${rect.width}px`;
    el.style.height = `${rect.height}px`;
    parent.insertBefore(el, before);
    const at = el.getBoundingClientRect();
    el.style.left = `${rect.left - at.left}px`;
    el.style.top = `${rect.top - at.top}px`;
  };

  const ownText = (e) => [...e.childNodes].some((c) => c.nodeType === 3 && c.data.trim());

  /** A positioned ::before/::after on a paragraph would stop that paragraph from being one text box: move it next door. */
  P.liftPseudos = () => {
    for (const p of document.querySelectorAll('[data-pseudo]')) {
      const host = p.parentElement;
      if (!host || P.roots.includes(host) || !host.parentElement || !ownText(host)) continue;
      if (/^(TD|TH|TR)$/.test(host.tagName) || /^(UL|OL|TR|TABLE|TBODY)$/.test(host.parentElement.tagName)) continue;
      const box = host.parentElement;
      if (ownText(box)) continue;
      const rect = p.getBoundingClientRect();
      // What it has from its host goes with it.
      const look = css(p);
      for (const k of ['color', 'font-size', 'font-weight', 'font-style', 'font-family', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'white-space']) p.style.setProperty(k, look.getPropertyValue(k));
      const z = css(host).zIndex;
      const cs = css(p);
      const rot = cs.transform;
      const w = p.offsetWidth;
      const h = p.offsetHeight;
      const under = p.dataset.pseudo === 'before' || parseInt(cs.zIndex, 10) < 0;
      if (rot !== 'none' && !/^matrix\(1, 0, 0, 1,/.test(rot)) {
        // Keep the turn: place the unturned box around the same centre.
        const m = new DOMMatrix(rot);
        p.style.transform = `matrix(${m.a},${m.b},${m.c},${m.d},0,0)`;
        p.style.transformOrigin = '50% 50%';
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        place(p, box, under ? host : host.nextSibling, new DOMRect(cx - w / 2, cy - h / 2, w, h));
        const at = p.getBoundingClientRect();
        p.style.left = `${parseFloat(p.style.left) + cx - at.left - at.width / 2}px`;
        p.style.top = `${parseFloat(p.style.top) + cy - at.top - at.height / 2}px`;
      } else {
        p.style.transform = 'none';
        place(p, box, under ? host : host.nextSibling, rect);
      }
      p.style.boxSizing = 'border-box';
      if (z !== 'auto') p.style.zIndex = z;
      else if (parseInt(cs.zIndex, 10) < 0) p.style.zIndex = 'auto';
    }
  };

  /** Words inside a drawing become ordinary text on top of it. */
  P.liftSvgText = () => {
    for (const svg of document.querySelectorAll('svg')) {
      if (svg.parentElement?.closest('svg')) continue;
      const walker = document.createTreeWalker(svg, NodeFilter.SHOW_TEXT);
      const found = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.data.trim() && !n.parentElement.closest('defs,symbol,style,title,desc,clipPath,mask,pattern,marker')) found.push(n);
      }
      const made = [];
      for (const n of found) {
        const e = n.parentElement;
        const cs = css(e);
        const range = document.createRange();
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        if (r.width < 1 || r.height < 1 || cs.visibility === 'hidden') continue;
        const inSvg = e instanceof SVGElement;
        const m = inSvg ? e.getScreenCTM?.() : (e.closest('foreignObject')?.getScreenCTM?.() ?? null);
        const scale = m ? Math.hypot(m.a, m.b) || 1 : 1;
        const angle = m ? Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI) : 0;
        const size = parseFloat(cs.fontSize) * scale;
        const div = document.createElement('div');
        div.textContent = n.data.replace(/\s+/g, ' ').trim();
        const fill = inSvg ? cs.fill : cs.color;
        let o = parseFloat(cs.fillOpacity || 1);
        for (let p = e; p && p !== svg.parentElement; p = p.parentElement) o *= parseFloat(css(p).opacity);
        const align = !inSvg ? cs.textAlign : cs.textAnchor === 'middle' ? 'center' : cs.textAnchor === 'end' ? 'right' : 'left';
        const list = cs.fontFamily;
        div.style.cssText = `font-size:${size}px;font-weight:${cs.fontWeight};font-style:${cs.fontStyle};color:${/^rgb|^#|^color|^okl/.test(fill) ? fill : cs.color};
          letter-spacing:${cs.letterSpacing === 'normal' ? 'normal' : `${parseFloat(cs.letterSpacing) * scale}px`};text-align:${align};line-height:normal;
          white-space:${inSvg || r.height < size * 1.9 ? 'nowrap' : 'normal'};opacity:${o};text-transform:${cs.textTransform};box-sizing:border-box;min-width:0`;
        div.style.fontFamily = list.includes('@@') ? list : fontPair(list, n.data);
        made.push([n, div, r, angle, size, e]);
      }
      const inner = svg.parentElement;
      const shell = inner?.classList.contains('d2p-svg') ? inner : svg;
      const host = shell.parentElement;
      for (const [n, div, r, angle, size, e] of made) {
        if (Math.abs(angle) > 1 && e.getBBox) {
          const b = e.getBBox();
          const k = size / (parseFloat(css(e).fontSize) || size);
          const w = b.width * k;
          const h = b.height * k;
          const c = [r.left + r.width / 2, r.top + r.height / 2];
          place(div, host, shell.nextSibling, new DOMRect(c[0] - w / 2, c[1] - h / 2, w, h));
          div.style.transform = `rotate(${angle}deg)`;
        } else place(div, host, shell.nextSibling, r);
        if (shell !== svg && css(shell).zIndex !== 'auto') div.style.zIndex = css(shell).zIndex;
        div.style.lineHeight = `${parseFloat(div.style.height)}px`;
        n.data = '';
      }
      for (const f of svg.querySelectorAll('foreignObject')) f.remove();
      if (made.length && !svg.querySelector('path,rect,circle,ellipse,line,polyline,polygon,image,use')) svg.style.display = 'none'; // it was all words
      if (host && css(host).display === 'inline' && made.length) host.style.display = 'inline-block';
    }
  };
  const CJK = /[ᄀ-ᇿ⺀-鿿가-퟿豈-﫿＀-￯]/;
  const fontPair = (list, text) => {
    const first = (list.match(/"[^"]*"|'[^']*'|[^,]+/) || ['Arial'])[0].trim().replace(/^["']|["']$/g, '');
    const serif = /serif/i.test(list.replace(/sans-serif/gi, ''));
    const mono = /mono/i.test(list);
    const latin = /^(system-ui|-apple-system|blinkmacsystemfont|ui-.*|sans-serif|inherit)$/i.test(first) ? 'Arial' : /^serif$/i.test(first) ? 'Georgia' : /^monospace$/i.test(first) ? 'Consolas' : first;
    return `"${latin}@@${mono ? 'm' : serif ? 'r' : 's'}${CJK.test(text) ? (serif ? 'serif' : 'sans') : ''}", ${list}`;
  };

  // ---- colours ---------------------------------------------------------------------------------------------------
  const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const memo = new Map();
  /** Any CSS colour as [r, g, b, alpha]. */
  const rgba = (c) => {
    if (memo.has(c)) return memo.get(c);
    let out;
    const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(c);
    if (m) out = [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
    else {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = c;
      pen.fillRect(0, 0, 1, 1);
      const d = pen.getImageData(0, 0, 1, 1).data;
      out = [d[0], d[1], d[2], d[3] / 255];
    }
    memo.set(c, out);
    return out;
  };
  const toCss = (c) => `rgba(${c.slice(0, 3).map((v) => Math.round(v)).join(', ')}, ${Math.round(c[3] * 1000) / 1000})`;
  const over = (top, under) => {
    const a = top[3] + under[3] * (1 - top[3]);
    return a === 0 ? [0, 0, 0, 0] : [0, 1, 2].map((k) => (top[k] * top[3] + under[k] * under[3] * (1 - top[3])) / a).concat(a);
  };

  /**
   * See-through text and highlights become the solid colour a viewer sees, and the opacity of a box is handed down to
   * what is in it: dom-to-pptx drops some of it, and several programs draw transparent text badly.
   * @param {({color?: string, thumb?: string})[]} papers what lies at the very bottom of each slide
   */
  P.flattenAlpha = async (papers) => {
    for (const [i, root] of P.roots.entries()) {
      const paper = papers[i];
      let thumb = null;
      if (paper?.thumb) {
        const bmp = new Image();
        bmp.src = paper.thumb;
        await bmp.decode().catch(() => {});
        if (bmp.naturalWidth) {
          const c = new OffscreenCanvas(bmp.naturalWidth, bmp.naturalHeight);
          thumb = c.getContext('2d', { willReadFrequently: true });
          thumb.drawImage(bmp, 0, 0);
        }
      }
      const box = root.getBoundingClientRect();
      const bottom = (r) => {
        if (paper?.color) return rgba(`#${paper.color}`);
        if (!thumb) return null;
        const { width: W, height: H } = thumb.canvas;
        const x = Math.min(W - 1, Math.max(0, Math.floor(((r.left - box.left) / box.width) * W)));
        const y = Math.min(H - 1, Math.max(0, Math.floor(((r.top - box.top) / box.height) * H)));
        const w = Math.min(W - x, Math.max(1, Math.round((r.width / box.width) * W)));
        const h = Math.min(H - y, Math.max(1, Math.round((r.height / box.height) * H)));
        const d = thumb.getImageData(x, y, w, h).data;
        const sum = [0, 0, 0];
        for (let p = 0; p < d.length; p += 4) for (let k = 0; k < 3; k++) sum[k] += d[p + k];
        return sum.map((v) => (v * 4) / d.length).concat(1);
      };
      /** @param {number[][]} stack colours behind, nearest first */
      const solid = (c, stack, r) => {
        let mix = c;
        for (const s of stack) {
          if (mix[3] > 0.996) break;
          mix = over(mix, s);
        }
        if (mix[3] < 0.996) {
          const b = bottom(r);
          if (b) mix = over(mix, b);
        }
        return mix;
      };
      const visit = (e, fade, stack) => {
        const cs = css(e);
        if (cs.display === 'none') return;
        const f = fade * parseFloat(cs.opacity);
        const tag = e.tagName.toLowerCase();
        if (tag === 'svg' || tag === 'img') {
          if (f < 1) e.style.opacity = String(f);
          return;
        }
        if (f < 1) {
          e.style.opacity = '1';
          for (const p of ['backgroundColor', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor']) {
            const c = rgba(cs[p]);
            if (c[3] > 0) e.style[p] = toCss([c[0], c[1], c[2], c[3] * f]);
          }
        }
        const bg = rgba(css(e).backgroundColor);
        const behind = bg[3] > 0 ? [bg, ...stack] : stack;
        if (ownText(e)) {
          const c = rgba(cs.color);
          const r = e.getBoundingClientRect();
          if (c[3] * f > 0.02 && c[3] * f < 0.996) {
            const mix = solid([c[0], c[1], c[2], c[3] * f], behind, r);
            if (mix[3] > 0.996) e.style.color = toCss(mix);
          }
          if (cs.display === 'inline' && bg[3] > 0 && bg[3] < 0.996) {
            const mix = solid(bg, stack, r);
            e.style.backgroundColor = mix[3] > 0.6 ? toCss([mix[0], mix[1], mix[2], 1]) : 'transparent';
          }
        }
        if (cs.display === 'inline' && cs.backgroundImage !== 'none') {
          // A marker stroke behind some words: PowerPoint's highlighter is as close as it gets.
          e.style.backgroundImage = 'none';
        }
        for (const c of [...e.children]) visit(c, f, behind);
      };
      visit(root, 1, []);
    }
  };

  // ---- text ------------------------------------------------------------------------------------------------------
  /** Words that stand loose among other boxes get a box of their own. */
  P.wrapLooseText = () => {
    const inlineSafe = (n) => {
      if (n.nodeType === 3) return true;
      if (n.nodeType !== 1) return false;
      if (n.tagName === 'BR') return true;
      return css(n).display === 'inline' && !n.querySelector('img,svg') && !/^(IMG|SVG)$/i.test(n.tagName) && [...n.children].every(inlineSafe);
    };
    for (const root of P.roots) {
      for (const e of [root, ...root.querySelectorAll('*')]) {
        if (e.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !ownText(e) || /^(TABLE|TR|UL|OL)$/.test(e.tagName)) continue;
        const cs = css(e);
        const boxy = /flex|grid/.test(cs.display);
        const kids = [...e.childNodes].filter((n) => n.nodeType === 1 || (n.nodeType === 3 && n.data.trim()));
        if (kids.length === 1 || (!boxy && kids.every(inlineSafe))) continue; // one box already
        const floats = (n) => n.nodeType === 1 && /absolute|fixed/.test(css(n).position);
        if (!boxy && !/inline/.test(cs.display) && [...e.childNodes].every((n) => inlineSafe(n) || floats(n) || /^(block|flex|grid|table|list-item)$/.test(css(n).display))) {
          // Runs of words between blocks are what CSS calls anonymous blocks; make them real.
          let run = null;
          for (const n of [...e.childNodes]) {
            if (n.nodeType === 1 && floats(n)) continue;
            if (inlineSafe(n)) {
              if (!run) {
                run = document.createElement('div');
                run.style.cssText = 'margin:0;padding:0;border:0;background:none';
                e.insertBefore(run, n);
              }
              run.append(n);
            } else run = null;
          }
          for (const d of [...e.children]) if (!d.textContent.trim() && d.style.cssText.startsWith('margin: 0px; padding: 0px') && !d.children.length) d.remove();
        } else {
          for (const n of [...e.childNodes]) {
            if (n.nodeType !== 3 || !n.data.trim()) continue;
            const span = document.createElement('span');
            e.insertBefore(span, n);
            span.append(n);
          }
        }
      }
    }
  };

  /** dom-to-pptx trims the ends of every inline element: move the space of "<b>one </b>two" out between the two. */
  P.keepSpaces = () => {
    for (const e of document.querySelectorAll('.sheet span,.sheet b,.sheet strong,.sheet em,.sheet i,.sheet a,.sheet small,.sheet mark,.sheet code,.sheet u,.sheet sup,.sheet sub')) {
      if (css(e).display !== 'inline' || /pre/.test(css(e).whiteSpace) || !e.textContent.trim()) continue;
      const last = e.lastChild;
      const first = e.firstChild;
      if (last.nodeType === 3 && /\s$/.test(last.data) && e.nextSibling) e.after(' ');
      if (first.nodeType === 3 && /^\s/.test(first.data) && e.previousSibling) e.before(' ');
    }
    // A gap made by a margin between two words is lost as well; a space is the nearest thing.
    for (const e of document.querySelectorAll('.sheet span,.sheet b,.sheet strong,.sheet em,.sheet i,.sheet small,.sheet code')) {
      const prev = e.previousSibling;
      if (!prev || css(e).display !== 'inline' || !e.textContent.trim() || /\s$/.test(prev.textContent) || /^\s/.test(e.textContent) || !prev.textContent.trim()) continue;
      if (prev.nodeType === 1 && css(prev).display !== 'inline') continue;
      const gap = parseFloat(css(e).marginLeft) + (prev.nodeType === 1 ? parseFloat(css(prev).marginRight) : 0);
      const space = parseFloat(css(e.parentElement).fontSize) * 0.25;
      if (gap < space * 0.6) continue;
      e.style.marginLeft = `${parseFloat(css(e).marginLeft) - Math.min(gap, space)}px`;
      e.before(' ');
    }
    // After a line break it trims the next words it meets directly, which may be in mid-line: give it nothing to trim.
    for (const br of document.querySelectorAll('.sheet br')) if (br.nextSibling?.nodeType === 1 && !/pre/.test(css(br.parentElement).whiteSpace)) br.after(' ');
  };

  /** A box that now takes more lines than it did in the deck, by a hair, gets that hair. */
  P.holdLines = () => {
    const lines = (n) => {
      const range = document.createRange();
      const rects = [];
      const walker = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        if (t.parentElement.closest('[data-made]')) continue; // was ::before or ::after, which the deck's count leaves out
        range.selectNodeContents(t);
        rects.push(...[...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0));
      }
      let count = 0;
      let end = -Infinity;
      for (const r of rects.sort((a, b) => a.top + a.bottom - b.top - b.bottom)) {
        if ((r.top + r.bottom) / 2 < end) continue;
        count++;
        end = r.bottom - r.height * 0.1;
      }
      return count;
    };
    for (const e of document.querySelectorAll('[data-lines]')) {
      const want = Number(e.dataset.lines);
      if (!want || lines(e) <= want) continue;
      if (want === 1) {
        e.style.textWrapMode = 'nowrap';
        if (lines(e) === 1) continue;
        e.style.textWrapMode = '';
      }
      const [width, margin, left] = [e.style.width, e.style.marginRight, e.style.marginLeft];
      const was = css(e);
      const [w, m, l] = [parseFloat(was.width), parseFloat(was.marginRight), parseFloat(was.marginLeft)];
      const centred = was.textAlign === 'center';
      let done = false;
      for (const more of [0.5, 1, 2, 4, 8, w * 0.02, w * 0.04, w * 0.06]) {
        e.style.width = `${w + more}px`;
        e.style.marginRight = `${m - (centred ? more / 2 : more)}px`;
        if (centred) e.style.marginLeft = `${l - more / 2}px`;
        if ((done = lines(e) <= want)) break;
      }
      if (!done) [e.style.width, e.style.marginRight, e.style.marginLeft] = [width, margin, left];
    }
  };

  /** A box that centres its words by grid: dom-to-pptx only understands flex. */
  P.gridToFlex = () => {
    for (const e of document.querySelectorAll('.sheet *')) {
      if (!ownText(e) || e.children.length) continue;
      const cs = css(e);
      if (!/grid/.test(cs.display)) continue;
      const [justify, align] = [cs.justifyItems + cs.justifyContent, cs.alignItems + cs.alignContent];
      e.style.display = cs.display.replace('grid', 'flex');
      if (/center/.test(justify)) e.style.justifyContent = 'center';
      if (/center/.test(align)) e.style.alignItems = 'center';
    }
  };

  /** Labels and buttons: words in the middle of their box stay there even when the typeface is another one. */
  P.centreLabels = () => {
    for (const e of document.querySelectorAll('.sheet div, .sheet span, .sheet a, .sheet p, .sheet b, .sheet strong, .sheet em')) {
      if (!ownText(e)) continue;
      const cs = css(e);
      if (!/^(block|inline-block)$/.test(cs.display)) continue;
      const [top, bottom] = [parseFloat(cs.paddingTop), parseFloat(cs.paddingBottom)];
      if (top + bottom === 0 || Math.abs(top - bottom) > 3) continue;
      const before = e.getBoundingClientRect();
      const words = document.createRange();
      words.selectNodeContents(e);
      if (before.height - top - bottom > words.getBoundingClientRect().height * 1.4) continue; // room to spare: not a label
      e.style.verticalAlign = 'middle';
      const after = e.getBoundingClientRect();
      if (Math.abs(after.top - before.top) > 0.3 || Math.abs(after.left - before.left) > 0.3) {
        if (cs.position !== 'static') e.style.verticalAlign = '';
        else {
          e.style.position = 'relative';
          e.style.top = `${before.top - after.top}px`;
          e.style.left = `${before.left - after.left}px`;
        }
      }
    }
  };

  /** A small unit set high beside a large number: PowerPoint would shrink it and drop it, so it gets a box of its own. */
  P.liftRaised = () => {
    for (const e of document.querySelectorAll('.sheet span,.sheet sup,.sheet small,.sheet b,.sheet em,.sheet i')) {
      const cs = css(e);
      const host = e.parentElement;
      if (cs.display !== 'inline' || e.children.length || !ownText(e) || !ownText(host) || !/^(super|-?[\d.]+(px|%))$/.test(cs.verticalAlign) || parseFloat(cs.verticalAlign) === 0) continue;
      const hs = css(host);
      const size = parseFloat(hs.fontSize);
      // Beside large words only: a footnote mark in running text is best left to PowerPoint.
      if (!/^(block|inline-block|flow-root|list-item)$/.test(hs.display) || size < 48 || parseFloat(cs.fontSize) > size * 0.75 || host.dataset.lines > 1 || P.roots.includes(host)) continue;
      const words = [...host.childNodes].filter((n) => n.textContent.trim());
      if (words[0] !== e && words.at(-1) !== e) continue;
      const rest = document.createRange();
      if (words[0] === e) rest.setStartAfter(e);
      else rest.setStart(host, 0);
      if (words[0] === e) rest.setEnd(host, host.childNodes.length);
      else rest.setEndBefore(e);
      const at = host.getBoundingClientRect();
      const left = rest.getBoundingClientRect().left - at.left - parseFloat(hs.borderLeftWidth);
      const rect = e.getBoundingClientRect();
      const look = Object.fromEntries(['color', 'font-size', 'font-weight', 'font-style', 'font-family', 'letter-spacing', 'text-transform', 'opacity'].map((k) => [k, cs.getPropertyValue(k)]));
      const div = document.createElement('div');
      div.textContent = e.textContent.trim();
      e.remove();
      for (const [k, v] of Object.entries(look)) div.style.setProperty(k, v);
      Object.assign(div.style, { whiteSpace: 'nowrap', lineHeight: 'normal', padding: '0', minWidth: '0' });
      Object.assign(host.style, { boxSizing: 'border-box', width: `${at.width}px`, height: `${at.height}px`, textAlign: 'left', paddingLeft: `${left}px`, paddingRight: '0', whiteSpace: 'nowrap' });
      place(div, host.parentElement, host.nextSibling, rect);
      if (hs.zIndex !== 'auto') div.style.zIndex = hs.zIndex;
    }
  };

  /** Where the cells of a table share their borders, only one of two that meet is drawn: the wider, or else the upper. */
  P.mergeBorders = () => {
    for (const table of document.querySelectorAll('.sheet table')) {
      if (css(table).borderCollapse !== 'collapse') continue;
      const rows = [...table.querySelectorAll('tr')].filter((r) => r.closest('table') === table);
      for (let k = 1; k < rows.length; k++) {
        const [above, below] = [rows[k - 1], rows[k]].map((r) => [...r.children]);
        if (above.length !== below.length) continue;
        const wide = (e, side) => (css(e)[`border${side}Style`] === 'none' ? 0 : parseFloat(css(e)[`border${side}Width`]));
        for (const [n, cell] of below.entries()) {
          const top = Math.max(wide(cell, 'Top'), wide(rows[k], 'Top'));
          const bottom = Math.max(wide(above[n], 'Bottom'), wide(rows[k - 1], 'Bottom'));
          if (!top || !bottom) continue;
          if (top > bottom) above[n].style.borderBottomWidth = '0px';
          else cell.style.borderTopWidth = '0px';
        }
        const all = (side, r) => wide(r, side) > 0;
        if (all('Top', rows[k]) && below.every((c, n) => wide(above[n], 'Bottom') >= wide(rows[k], 'Top'))) rows[k].style.borderTopWidth = '0px';
      }
    }
  };

  /** Emphasis by a stronger weight among lighter words of the same block: PowerPoint only knows regular and bold. */
  P.emphasise = () => {
    const runs = new Map(); // block -> the elements in it that hold its words
    for (const e of document.querySelectorAll('.sheet *')) {
      if (e.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !ownText(e)) continue;
      let block = e;
      while (css(block).display === 'inline') block = block.parentElement;
      runs.set(block, [...(runs.get(block) ?? []), e]);
    }
    for (const [block, parts] of runs) {
      const weights = parts.map((e) => parseInt(css(e).fontWeight, 10));
      const lightest = Math.min(...weights);
      parts.forEach((e, k) => {
        const w = weights[k];
        // Regular words around a thin one are not emphasis; regular words among thin ones are.
        if (w < 600 && w - lightest >= 200 && (w >= 500 || e !== block)) e.style.fontWeight = '700';
      });
    }
  };

  /** PowerPoint has one line height per paragraph, taken from its last words: give all words of a box the same one. */
  P.evenLines = () => {
    for (const e of document.querySelectorAll('.sheet *')) {
      if (e.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !e.children.length || !e.textContent.trim()) continue;
      const cs = css(e);
      if (cs.display === 'inline') continue;
      const parts = [...e.querySelectorAll('span,b,strong,em,i,a,small,mark,code,kbd,u,s,del,sub,sup')].filter((c) => c.textContent.trim());
      // A line of its own inside inline words still ends up in the same paragraph.
      const inner = parts.filter((c) => css(c).display === 'inline' || (css(c).display === 'block' && css(c.parentElement).display === 'inline' && css(c).position === 'static'));
      if (!inner.length || !inner.every((c) => { for (let p = c.parentElement; p !== e; p = p.parentElement) if (css(p).display !== 'inline') return false; return true; })) continue;
      const all = [e, ...inner]; // the box's own line height is the least a line can have
      const px = (c) => (css(c).lineHeight === 'normal' ? parseFloat(css(c).fontSize) * 1.2 : parseFloat(css(c).lineHeight));
      const highest = Math.max(...all.map(px));
      if (all.every((c) => Math.abs(px(c) - highest) < 0.5)) continue;
      for (const c of [e, ...inner]) c.style.lineHeight = `${highest}px`;
    }
  };

  /** Real bullet lists: space between items must be a margin, the only kind dom-to-pptx reads. */
  P.tidyLists = () => {
    for (const ul of document.querySelectorAll('ul,ol')) {
      const items = [...ul.children].filter((c) => c.tagName === 'LI');
      if (items.length < 2 || items.length !== ul.children.length) continue;
      const rects = items.map((c) => c.getBoundingClientRect());
      if (rects.some((r, k) => k && (r.top < rects[k - 1].bottom - 1 || Math.abs(r.left - rects[0].left) > 2))) continue;
      const pad = items.map((c) => [parseFloat(css(c).paddingTop), parseFloat(css(c).paddingBottom)]);
      const fixed = rects.map((r) => ({ w: r.width, h: r.height }));
      if (/flex|grid/.test(css(ul).display)) ul.style.display = 'block';
      ul.style.gap = '0';
      items.forEach((c, k) => {
        c.style.display = 'list-item';
        c.style.boxSizing = 'border-box';
        c.style.width = `${fixed[k].w}px`;
        c.style.height = `${fixed[k].h - pad[k][0] - pad[k][1]}px`;
        c.style.paddingTop = '0';
        c.style.paddingBottom = '0';
        c.style.marginTop = '0';
        const gap = k + 1 < items.length ? rects[k + 1].top - rects[k].bottom + pad[k][1] + pad[k + 1][0] : 0;
        c.style.marginBottom = `${Math.max(0, gap)}px`;
      });
      ul.style.paddingTop = `${parseFloat(css(ul).paddingTop) + pad[0][0]}px`;
      // dom-to-pptx hangs the bullet 20 pt (26.7 px) left of the words; make room for it so that no line breaks early.
      const hang = 26.7;
      const left = parseFloat(css(ul).paddingLeft);
      ul.style.paddingLeft = `${Math.max(0, left - hang)}px`;
      if (left < hang) ul.style.width = `${parseFloat(css(ul).width) + (hang - left)}px`;
      const single = items.every((c) => {
        const range = document.createRange();
        range.selectNodeContents(c);
        return range.getBoundingClientRect().height < 1.8 * Math.max(...[c, ...c.querySelectorAll('*')].map((x) => parseFloat(css(x).fontSize) * 1.2));
      });
      if (single) ul.style.whiteSpace = 'nowrap';
      else {
        // A stand-in typeface is often a little wider: without some slack a line more would push the list into what follows.
        const room = P.roots.find((r) => r.contains(ul)).getBoundingClientRect().right - ul.getBoundingClientRect().right;
        const slack = Math.max(0, Math.min(room, ul.getBoundingClientRect().width * 0.04));
        ul.style.width = `${parseFloat(css(ul).width) + slack}px`;
        ul.style.marginRight = `${parseFloat(css(ul).marginRight) - slack}px`;
      }
    }
  };

  /**
   * A line along one side of a box is a thin shape, not a picture of the whole box; invisible borders become padding.
   */
  P.tidyBorders = () => {
    const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
    for (const root of P.roots) {
      for (const e of [root, ...root.querySelectorAll('*')]) {
        if (e.namespaceURI !== 'http://www.w3.org/1999/xhtml' || /^(TABLE|THEAD|TBODY|TFOOT|TR|TD|TH|IMG|BR|UL|OL|LI)$/.test(e.tagName)) continue;
        const cs = css(e);
        if (cs.display === 'inline') continue;
        const sides = SIDES.map((s) => ({ s, w: parseFloat(cs[`border${s}Width`]), c: cs[`border${s}Color`], st: cs[`border${s}Style`] }));
        if (sides.every((x) => x.w === 0)) continue;
        const drop = (x) => {
          e.style[`padding${x.s}`] = `${parseFloat(css(e)[`padding${x.s}`]) + x.w}px`;
          e.style[`border${x.s}Width`] = '0px';
          x.gone = true;
        };
        const seen = (x) => x.w > 0 && rgba(x.c)[3] > 0;
        for (const x of sides) if (x.w > 0 && !seen(x)) drop(x);
        const live = sides.filter(seen);
        if (!live.length) continue;
        const same = live.length === 4 && live.every((x) => x.w === live[0].w && x.c === live[0].c && x.st === live[0].st);
        const round = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].some((k) => parseFloat(cs[`border${k}Radius`]) > 0);
        const box = e === root ? null : e.parentElement;
        if (same || (round && live.length > 1) || !live.every((x) => x.st === 'solid') || !box || ownText(box) || /^(UL|OL|TR)$/.test(box.tagName)) continue;
        const r = e.getBoundingClientRect();
        if (cs.transform !== 'none' && !/^matrix\(1, 0, 0, 1,/.test(cs.transform)) continue;
        for (const x of live) {
          const line = document.createElement('div');
          line.style.cssText = `box-sizing:border-box;min-width:0;min-height:0;padding:0;background:${x.c}`;
          const rect = x.s === 'Top' ? new DOMRect(r.left, r.top, r.width, x.w) : x.s === 'Bottom' ? new DOMRect(r.left, r.bottom - x.w, r.width, x.w)
            : x.s === 'Left' ? new DOMRect(r.left, r.top, x.w, r.height) : new DOMRect(r.right - x.w, r.top, x.w, r.height);
          drop(x);
          place(line, box, e.nextSibling, rect);
          if (cs.zIndex !== 'auto') line.style.zIndex = cs.zIndex;
        }
      }
    }
  };

  const gradients = (v) => (v.match(/gradient\(/g) || []).length;
  const none = (v) => !v || v === 'none';
  const ICON_FONT = /icon|awesome|material symbols|glyph|bi-|remix/i;

  /** Which elements must be photographed, and how: 'own' = only the box itself, 'tree' = with everything in it. */
  P.list = () => {
    const todo = [];
    P.targets = [];
    const add = (e, kind, slide) => {
      let r = e.getBoundingClientRect();
      let pad = 0;
      if (kind === 'own' || css(e).boxShadow !== 'none') {
        for (const s of css(e).boxShadow.matchAll(/(-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px (-?[\d.]+)px(?! inset)/g)) {
          pad = Math.max(pad, Math.max(Math.abs(+s[1]), Math.abs(+s[2])) + +s[3] + Math.max(0, +s[4]));
        }
      }
      const blur = /blur\(([\d.]+)px/.exec(css(e).filter);
      if (blur) pad = Math.max(pad, 2.5 * Number(blur[1]));
      const drop = /drop-shadow\(.*?([\d.]+)px ([\d.]+)px ([\d.]+)px\)/.exec(css(e).filter);
      if (drop) pad = Math.max(pad, Math.max(+drop[1], +drop[2]) + 2 * +drop[3]);
      pad = Math.min(pad, 200);
      const box = P.roots[slide].getBoundingClientRect();
      const left = Math.max(box.left, Math.round(r.left - pad));
      const top = Math.max(box.top, Math.round(r.top - pad));
      const right = Math.min(box.right, Math.max(left + 1, Math.round(r.right + pad)));
      const bottom = Math.min(box.bottom, Math.max(top + 1, Math.round(r.bottom + pad)));
      if (right - left < 1 || bottom - top < 1) return;
      const id = P.targets.push(e) - 1;
      todo.push({ id, kind, slide, x: left + scrollX, y: top + scrollY, width: right - left, height: bottom - top });
    };

    const visit = (e, slide) => {
      const cs = css(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return;
      const tag = e.tagName.toLowerCase();
      const words = e.textContent.trim();
      const r = e.getBoundingClientRect();
      if (/^(table|td|th|tr|tbody|thead)$/.test(tag)) return; // native tables keep their own paint
      const paint = cs.backgroundImage !== 'none' || !/rgba\(.*, 0\)|transparent/.test(cs.backgroundColor);
      if (words && e.children.length === 0 && ownText(e)) {
        const glyphs = /^[-\s]+$/.test(words) || (ICON_FONT.test(cs.fontFamily.replace(/"[^"]*@@[^"]*"/, (m) => m)) && words.length < 40 && !/\s/.test(words));
        if (glyphs) return add(e, 'tree', slide);
      }
      if (tag === 'div' && e.className === 'd2p-svg') {
        if (cs.transform !== 'none' && !/^matrix\((-?[\d.]+), 0, 0, (-?[\d.]+),/.test(cs.transform)) return add(e, 'tree', slide);
      }
      if (tag === 'svg') {
        if (e.querySelector('filter,mask,image,pattern,style,use') || /url\(/.test(cs.filter) || cs.filter !== 'none' || !none(cs.maskImage) || cs.clipPath !== 'none') return add(e, 'tree', slide);
        return;
      }
      if (tag === 'img') {
        const vector = /^data:image\/svg|\.svg([?#]|$)/i.test(e.src);
        if (vector || !none(cs.maskImage) || cs.clipPath !== 'none' || (cs.transform !== 'none' && turned(cs.transform) === 'odd')) add(e, 'tree', slide);
        return;
      }
      const inline = cs.display === 'inline';
      const border = ['Top', 'Right', 'Bottom', 'Left'].map((s) => parseFloat(cs[`border${s}Width`]));
      const radii = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map((s) => cs[`border${s}Radius`]);
      if (!words && !inline) {
        const odd =
          (cs.filter !== 'none' && (paint || e.children.length)) || (cs.clipPath !== 'none' && (paint || e.children.length)) ||
          (!none(cs.maskImage) && paint) || (cs.transform !== 'none' && turned(cs.transform) === 'odd' && paint) ||
          (e.children.length === 0 && paint && new Set(radii).size > 1) ||
          (e.children.length === 0 && e.clientWidth === 0 && e.clientHeight === 0 && border.filter((b) => b > 0).length >= 2);
        if (odd && r.width * r.height > 4) return add(e, 'tree', slide);
      }
      const bg = cs.backgroundImage;
      if (bg !== 'none' && !inline) {
        const layers = bg.split(/,(?![^(]*\))/).length;
        const tiles = /url\(/.test(bg) && !/no-repeat/.test(cs.backgroundRepeat) && !/cover|contain|100%/.test(cs.backgroundSize);
        if (gradients(bg) || layers > 1 || tiles) {
          if (!words && !e.querySelector('img,svg')) return add(e, 'tree', slide);
          add(e, 'own', slide);
        }
      } else if (!none(cs.borderImageSource) && !inline) add(e, 'own', slide);
      for (const c of e.children) visit(c, slide);
    };
    P.roots.forEach((root, i) => {
      const cs = css(root);
      if (cs.backgroundImage !== 'none') add(root, 'own', i);
      for (const c of root.children) visit(c, i);
    });
    return todo;
  };
  const turned = (t) => {
    const m = new DOMMatrix(t);
    if (!m.is2D) return 'odd';
    const skew = m.a * m.c + m.b * m.d;
    return Math.abs(skew) > 0.01 ? 'odd' : '';
  };

  P.light = (id, kind, y) => {
    scrollTo(0, y);
    const e = P.targets[id];
    e.setAttribute(kind === 'own' ? 'data-own' : 'data-tree', '');
    for (let p = kind === 'own' ? e.parentElement : e.parentElement; p && p !== document.body; p = p.parentElement) p.setAttribute('data-lit', '');
    document.documentElement.setAttribute('data-alone', '');
    return scrollY;
  };
  P.dark = () => {
    document.documentElement.removeAttribute('data-alone');
    for (const e of document.querySelectorAll('[data-own],[data-tree],[data-lit]')) for (const a of ['data-own', 'data-tree', 'data-lit']) e.removeAttribute(a);
  };
  /** Swap the photographed element, or its box, for the picture. */
  P.swap = async (id, kind, rect, src) => {
    const e = P.targets[id];
    const img = document.createElement('img');
    img.src = src;
    await img.decode().catch(() => {});
    img.style.cssText = 'display:block;max-width:none;max-height:none;border:0;padding:0;opacity:1';
    const at = new DOMRect(rect.x - scrollX, rect.y - scrollY, rect.width, rect.height);
    const z = css(e).zIndex;
    const isRoot = P.roots.includes(e);
    if (isRoot) place(img, e, e.firstChild, at);
    else place(img, e.parentElement, e, at);
    if (z !== 'auto' && !isRoot) img.style.zIndex = z;
    if (kind === 'tree') {
      e.style.visibility = 'hidden';
      e.replaceChildren();
    } else {
      e.style.background = 'none';
      e.style.boxShadow = 'none';
      e.style.borderColor = 'transparent';
      e.style.borderImageSource = 'none';
    }
  };
}
