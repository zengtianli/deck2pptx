/**
 * Everything that runs inside the deck's own page, as one self-contained function.
 * It finds the slides, says which one is on screen, reads each slide into plain static HTML ("freezing" it), and hides
 * the content of a slide so that only what is behind the text is left to photograph.
 */
/* global document, window, getComputedStyle, innerWidth, innerHeight, scrollX, scrollY */
export function installAgent() {
  if (window.__d2p) return;
  const A = (window.__d2p = { slides: [], baked: new Map(), own: new Map() });
  // The real time: the deck's own clock can be wound forward.
  const clock = window.__d2pClock;
  const now = clock.now;

  // ---- small helpers -------------------------------------------------------------------------------------------
  const up = (n) => n.assignedSlot || n.parentElement || (n.getRootNode() instanceof ShadowRoot ? n.getRootNode().host : null);
  /** Child nodes as rendered: through shadow roots and slots. */
  const kids = (n) => {
    if (n.shadowRoot) return [...n.shadowRoot.childNodes];
    if (n.tagName === 'SLOT') {
      const a = n.assignedNodes();
      if (a.length) return a;
    }
    return [...n.childNodes];
  };
  const elems = (n) => kids(n).filter((c) => c.nodeType === 1);
  const all = (n, out = []) => {
    for (const c of elems(n)) {
      out.push(c);
      all(c, out);
    }
    return out;
  };
  const within = (n, root) => {
    for (let p = n; p; p = up(p)) if (p === root) return true;
    return false;
  };
  const SKIP = /^(script|style|template|noscript|link|meta|title|base|head|audio|source|track|param|datalist)$/i;
  const nameOf = (e) => `${e.id || ''} ${e.getAttribute?.('class') || ''}`;
  const clsHas = (e, re) => re.test(nameOf(e));
  const NOTE = /(^|[\s_-])(speaker-?notes?|presenter-?notes?|notes?)($|[\s_-])/i;
  const UI = /(^|[\s_-])(nav|navigation|navbar|dots?|pager|pagination|progress|progressbar|controls?|toolbar|hints?|counter|overview|presenter|menu|toggle|sidebar|help|tooltip|popover|modal|dialog|shortcut|edit|editor)($|[\s_-])/i;
  const own = (e) => [...e.childNodes].some((c) => c.nodeType === 3 && c.data.trim());
  const isNote = (e) =>
    (e.tagName === 'ASIDE' && clsHas(e, NOTE)) ||
    e.hasAttribute('data-pptx-notes') ||
    /(^|[\s_-])(speaker|presenter)-?notes?($|[\s_-])/i.test(nameOf(e)) ||
    (clsHas(e, NOTE) && getComputedStyle(e).display === 'none');
  const strContent = (c) => {
    const m = /^(["'])([\s\S]*?)\1/.exec(c || '');
    return m ? m[2] : '';
  };
  const pseudoText = (e, which) => {
    const cs = getComputedStyle(e, which);
    if (cs.display === 'none' || cs.content === 'none' || cs.content === 'normal') return '';
    return /counter/.test(cs.content) ? 'x' : strContent(cs.content).trim();
  };
  /** Does this subtree show words? */
  const hasText = (e) => {
    const cs = getComputedStyle(e);
    if (SKIP.test(e.tagName) || cs.display === 'none') return false;
    if (own(e) || /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || pseudoText(e, '::before') || pseudoText(e, '::after')) return true;
    return elems(e).some(hasText);
  };

  let lastMutation = now();
  new MutationObserver(() => (lastMutation = now())).observe(document, {
    subtree: true, childList: true, attributes: true, characterData: true,
  });

  // ---- finding the slides --------------------------------------------------------------------------------------
  const outermost = (els) => {
    const set = new Set(els);
    return els.filter((e) => {
      for (let p = up(e); p; p = up(p)) if (set.has(p)) return false;
      return true;
    });
  };
  const innermost = (els) => els.filter((e) => !els.some((o) => o !== e && e.contains(o)));
  const query = (sel) => {
    try {
      return [...document.querySelectorAll(sel)];
    } catch {
      return [];
    }
  };
  const PATTERNS = [
    ['deck-stage > *'],
    ['.slide'],
    ['.swiper-wrapper > .swiper-slide:not(.swiper-slide-duplicate)'],
    ['.ppt-slide, .pptx-slide, .deck-slide, .slide-page, .slide-item, .slide-container, .presentation-slide'],
    ['[data-slide]'],
    ['[data-slide-index], [data-slide-id], [data-slide-number]'],
    ['section[id^="slide"], div[id^="slide-"], div[id^="slide_"], article[id^="slide"]'],
    ['#impress .step'],
    ['.page'],
    ['#deck > *, .deck > *'],
    ['#slides > *, .slides > *'],
    ['#stage > *, .stage > *'],
    ['main > section'],
    ['body > section'],
    ['section'],
    ['article'],
  ];
  const NOT_SLIDE = /^(script|style|template|noscript|link|header|footer|nav|canvas|aside|button|svg|img|video|br|hr)$/i;

  /** Judge a set of elements: do they look like the slides of one deck? */
  const looksLikeDeck = (els) => {
    if (!els.length) return false;
    const seen = els.map((e) => [e.offsetWidth || 0, e.offsetHeight || 0]).filter(([w, h]) => w > 0 && h > 0);
    if (!seen.length) return false;
    const big = seen.filter(([w, h]) => {
      const ratio = w / h;
      return (w >= innerWidth * 0.6 && h >= innerHeight * 0.6) || (ratio > 1.2 && ratio < 2.4 && w >= 600) || (ratio > 0.5 && ratio <= 1.2 && w >= 600 && h >= 600);
    });
    return big.length / seen.length >= 0.8;
  };

  /** A parent whose children are all about one screen large. */
  const genericGroup = () => {
    let best = [];
    for (const parent of [document.body, ...document.body.querySelectorAll('*')]) {
      const c = [...parent.children].filter((e) => !NOT_SLIDE.test(e.tagName));
      if (c.length <= best.length || c.length < 2) continue;
      const shown = c.filter((e) => e.offsetWidth > 0);
      const good = shown.filter((e) => e.offsetWidth >= innerWidth * 0.9 && e.offsetHeight >= innerHeight * 0.85 && e.offsetHeight <= innerHeight * 1.3);
      if (good.length && good.length === shown.length) best = c;
    }
    return best;
  };

  /** An ordinary long page: cut it into screens, between blocks and never through one. */
  const cutPage = () => {
    const blocks = (e) => {
      const rows = [];
      for (const c of e.children) {
        if (SKIP.test(c.tagName) || /absolute|fixed/.test(getComputedStyle(c).position)) continue;
        const r = c.getBoundingClientRect();
        if (r.height < 1 || r.width < 1) continue;
        const top = r.top + scrollY;
        const bottom = r.bottom + scrollY;
        const row = rows.find((x) => top < x.bottom - 1 && bottom > x.top + 1);
        if (row) {
          row.top = Math.min(row.top, top);
          row.bottom = Math.max(row.bottom, bottom);
          row.only = null;
        } else rows.push({ top, bottom, only: c });
      }
      return rows.flatMap((row) => (row.only && row.bottom - row.top > innerHeight * 0.6 && row.only.children.length && !own(row.only) ? blocks(row.only) : [row]));
    };
    const list = blocks(document.body).sort((a, b) => a.top - b.top);
    const pages = [];
    let page = null;
    let end = 0;
    for (const b of list) {
      if (!page || b.bottom - page.top > innerHeight) {
        const gap = page ? Math.min(40, Math.max(0, (b.top - end) / 2)) : Math.min(60, b.top);
        page = { top: b.top - gap, bottom: 0 };
        pages.push(page);
      }
      end = b.bottom;
      page.bottom = Math.min(Math.max(b.bottom + 8, page.top + 1), page.top + innerHeight);
    }
    return pages;
  };

  A.detect = (selector) => {
    let found = [];
    let how = '';
    A.frame = null;
    A.pages = null;
    A.doubt = '';
    if (selector) {
      found = outermost(query(selector));
      how = selector;
    } else {
      let single = null;
      const reveal = document.querySelector('.reveal > .slides');
      const marp = query('svg[data-marpit-svg]');
      if (marp.length) {
        // Background and pagination are separate foreignObjects on the same slide.
        found = marp.map((svg) => svg.querySelector('section[data-marpit-advanced-background="content"]')
          ?? svg.querySelector('foreignObject > section') ?? svg);
        // The words sit in one layer, which a split background makes narrower: the slide is the whole drawing.
        A.frame = { marp: true };
        how = 'Marp';
      } else if (reveal && reveal.querySelector('section')) {
        // reveal.js: a section is only as tall as its words; the slide is the window it is shown in.
        A.frame = { window: reveal.parentElement, stage: reveal };
        found = innermost(query('.reveal > .slides section'));
        how = 'reveal.js';
      }
      for (const [sel, pick = outermost] of found.length ? [] : PATTERNS) {
        const els = pick(query(sel)).filter((e) => !NOT_SLIDE.test(e.tagName));
        if (!looksLikeDeck(els)) continue;
        if (els.length >= 2) {
          found = els;
          how = sel;
          break;
        }
        single ??= { els, sel };
      }
      if (!found.length) {
        found = genericGroup();
        how = 'screen-sized blocks';
      }
      if (found.length < 2 && single && /slide/.test(single.sel)) {
        found = single.els;
        how = single.sel;
      }
      // A deck without slides still has its buttons and key hints.
      const inControls = (e) => {
        for (let p = e; p; p = up(p)) if (/^(BUTTON|NAV)$/.test(p.tagName) || /^(toolbar|navigation|button)$/.test(p.getAttribute('role') || '') || clsHas(p, UI)) return true;
        return false;
      };
      const worded = [...document.body.querySelectorAll('*')].filter((e) => !SKIP.test(e.tagName) && own(e) && e.checkVisibility());
      const onlyControls = !own(document.body) && worded.length > 0 && worded.every(inControls) && !query('img,svg').some((e) => e.checkVisibility() && !inControls(e));
      if (!found.length && !onlyControls && (document.body.innerText.trim() || query('img,svg,canvas,video').length)) {
        const h = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
        if (h <= innerHeight * 1.25) {
          found = [document.body];
          how = 'whole page';
          const hidden = [...document.body.querySelectorAll('body *')].filter((e) => !SKIP.test(e.tagName) && own(e) && !e.checkVisibility()).map((e) => e.textContent.trim()).join(' ');
          if (hidden.length > 200 && hidden.length > document.body.innerText.length * 0.5) A.doubt = 'hidden';
        } else {
          A.pages = cutPage();
          if (A.pages.length > 60) A.pages = null;
          else {
            found = A.pages.map(() => document.body);
            how = 'long page';
            A.doubt = 'cut';
            document.documentElement.style.setProperty('padding-bottom', '100vh', 'important');
          }
        }
      }
    }
    A.slides = found;
    if (document.querySelector('#slidev-app,.slidev-layout,.slidev-page')) A.doubt = 'slidev';
    return { count: found.length, how, doubt: A.doubt, sizes: found.map((e) => A.sizeOf(e)) };
  };
  const marpSvg = (s) => s.closest('svg[data-marpit-svg]') ?? s;
  /** A Marp slide as drawn: its size in the drawing's own units, and where the drawing puts it on screen. */
  const marpView = (s) => {
    const svg = marpSvg(s);
    const r = svg.getBoundingClientRect();
    const vb = svg.viewBox?.baseVal;
    const m = svg.getScreenCTM?.();
    // Letterboxed into a larger box: only the matrix knows where the slide itself is.
    if (!vb?.width || !vb?.height || !m?.a || !m?.d) return { w: r.width, h: r.height, zoom: 1, box: r };
    return { w: vb.width, h: vb.height, zoom: m.a, box: new DOMRect(m.e + vb.x * m.a, m.f + vb.y * m.d, vb.width * m.a, vb.height * m.d) };
  };
  /** How much larger than designed the reveal.js stage is drawn. */
  const zoom = (s) => A.frame.marp ? marpView(s).zoom : A.frame.stage.getBoundingClientRect().width / (A.frame.stage.offsetWidth || 1) || 1;
  const frameBox = (s) => {
    if (A.frame.marp) return marpView(s).box;
    const r = A.frame.window.getBoundingClientRect();
    const left = Math.max(0, r.left);
    const top = Math.max(0, r.top);
    return new DOMRect(left, top, Math.min(innerWidth, r.right) - left, Math.min(innerHeight, r.bottom) - top);
  };
  A.sizeOf = (e) => A.frame?.marp ? { w: Math.round(marpView(e).w), h: Math.round(marpView(e).h) } :
    A.frame ? { w: Math.round(frameBox(e).width / zoom(e)), h: Math.round(frameBox(e).height / zoom(e)) } : (e === document.body ? { w: innerWidth, h: innerHeight } : { w: e.offsetWidth || 0, h: e.offsetHeight || 0 });

  // ---- which slide is on screen --------------------------------------------------------------------------------
  const shown = (e) => {
    if (!e.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: false })) return 0;
    let o = 1;
    for (let p = e; p; p = up(p)) o *= parseFloat(getComputedStyle(p).opacity);
    return o;
  };
  /** 0..1: how much of slide i is really visible in the window. */
  A.visibility = (i) => {
    const e = A.slides[i];
    if (!e) return 0;
    if (e === document.body) return 1;
    const o = shown(e);
    if (o < 0.4) return 0;
    const r = e.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    const whole = Math.min(r.width, innerWidth) * Math.min(r.height, innerHeight);
    return whole > 0 ? (w * h) / whole : 0;
  };
  A.current = () => {
    const list = A.slides.map((_, i) => [i, A.visibility(i)]).filter(([, v]) => v > 0.5);
    if (list.length < 2) return list.length ? list[0][0] : -1;
    // Several at the same place: the one painted on top wins.
    const st = document.createElement('style');
    st.textContent = '*{pointer-events:auto!important}';
    document.head.append(st);
    const votes = new Map();
    for (const [fx, fy] of [[0.5, 0.5], [0.1, 0.5], [0.9, 0.5], [0.5, 0.15], [0.5, 0.85], [0.25, 0.3], [0.75, 0.7]]) {
      for (const hit of document.elementsFromPoint(innerWidth * fx, innerHeight * fy)) {
        const i = A.slides.findIndex((s) => within(hit, s));
        if (i >= 0) {
          votes.set(i, (votes.get(i) || 0) + 1);
          break;
        }
      }
    }
    st.remove();
    const best = [...votes].sort((a, b) => b[1] - a[1])[0];
    return best ? best[0] : list.sort((a, b) => b[1] - a[1])[0][0];
  };

  /** Wait until every entrance has come to its end (see clock.js) and the page has stopped changing. */
  A.settle = async ({ quiet = 200, max = 2500, min = 0 } = {}) => {
    const t0 = now();
    await clock.advance();
    let still = 0;
    let last = '';
    for (;;) {
      const places = A.slides.map((s) => {
        const r = s.getBoundingClientRect();
        return `${Math.round(r.x)},${Math.round(r.y)}`;
      }).join(' ');
      still = places === last ? still + 1 : 0;
      last = places;
      const running = clock.finish();
      const t = now() - t0;
      // A page that changes for ever (a ticking clock, a drawing loop) is not waited for.
      if (t >= max || (t >= min && !running && still >= 2 && (now() - lastMutation >= quiet || t >= min + 1000))) return;
      await clock.sleep(40);
    }
  };

  /** Can every slide be reached by scrolling? */
  A.scrolls = () => {
    if (A.pages) return true;
    const vis = A.slides.filter((e) => e.offsetWidth > 0 && shown(e) > 0.4);
    if (A.slides.length < 2 || vis.length < A.slides.length) return false;
    const a = A.slides[0].getBoundingClientRect();
    const b = A.slides[1].getBoundingClientRect();
    if (Math.abs(a.left - b.left) < 5 && Math.abs(a.top - b.top) < 5) return false;
    for (let p = up(A.slides[0]); p; p = up(p)) {
      const cs = getComputedStyle(p);
      const doc = p === document.documentElement || p === document.body;
      if (!doc && cs.position === 'fixed' && !/(auto|scroll)/.test(cs.overflowX + cs.overflowY)) return false;
      const y = /(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 10;
      const x = /(auto|scroll)/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 10;
      if (x || y) return true;
    }
    const root = getComputedStyle(document.documentElement);
    const body = getComputedStyle(document.body);
    const locked = /(hidden|clip)/.test(root.overflowY) || (root.overflowY === 'visible' && /(hidden|clip)/.test(body.overflowY));
    return !locked && document.documentElement.scrollHeight > innerHeight + 10;
  };
  A.scrollTo = (i) => {
    if (A.pages) {
      window.scrollTo({ top: A.pages[i].top, behavior: 'instant' });
      return;
    }
    const e = A.slides[i];
    const r = e.getBoundingClientRect();
    e.scrollIntoView({ behavior: 'instant', block: r.height < innerHeight * 0.95 ? 'center' : 'start', inline: 'start' });
  };
  /** A cheap fingerprint of what a slide shows, to notice a step being revealed. */
  A.fingerprint = (i) => {
    let h = 0;
    const s = A.slides[i];
    for (const e of [s, ...all(s)]) {
      const st = e.style;
      const t = `${e.getAttribute('class') || ''}|${e.hasAttribute('hidden')}|${own(e) ? e.textContent : ''}|${st ? `${st.opacity}${st.display}${st.visibility}` : ''}`;
      for (let k = 0; k < t.length; k++) h = (Math.imul(h, 31) + t.charCodeAt(k)) | 0;
    }
    return h;
  };

  /** Press the navigation dot (or thumbnail, or menu entry) of slide i, when there is one per slide. */
  A.pressDot = (i) => {
    const n = A.slides.length;
    for (const parent of document.querySelectorAll('body *')) {
      if (parent.childElementCount !== n || A.slides.some((s) => within(parent, s) || parent.contains(s))) continue;
      const dot = parent.children[i];
      const target = dot.matches('button,a,[role=button],[onclick]') ? dot : dot.querySelector('button,a,[role=button],[onclick]') || dot;
      const href = target.getAttribute('href');
      if (href && !href.startsWith('#')) continue;
      target.click();
      return true;
    }
    return false;
  };

  // ---- showing a slide that cannot be reached -------------------------------------------------------------------
  let forced = [];
  const force = (e, props) => {
    forced.push([e, e.getAttribute('style'), e.getAttribute('class')]);
    for (const [k, v] of Object.entries(props)) e.style.setProperty(k, v, 'important');
  };
  A.unforce = () => {
    for (const [e, style, cls] of forced.reverse()) {
      if (style === null) e.removeAttribute('style');
      else e.setAttribute('style', style);
      if (cls === null) e.removeAttribute('class');
      else e.setAttribute('class', cls);
    }
    forced = [];
  };
  const MARKS = ['active', 'is-active', 'current', 'is-current', 'present', 'visible', 'is-visible', 'show', 'shown', 'in', 'in-view', 'on', 'revealed', 'selected'];
  /** Force slide i onto the screen: the way out when the deck offers no navigation we understand. */
  A.isolate = (i) => {
    const s = A.slides[i];
    const marks = new Set();
    for (const o of A.slides) for (const m of MARKS) if (o !== s && o.classList.contains(m)) marks.add(m);
    for (const o of A.slides) {
      if (o === s) continue;
      force(o, { visibility: 'hidden', 'z-index': '-1', opacity: '0' });
      for (const m of MARKS) o.classList.remove(m);
    }
    for (let p = up(s); p && p !== document.documentElement; p = up(p)) {
      const cs = getComputedStyle(p);
      const props = A.frame && !A.frame.marp ? { opacity: '1', visibility: 'visible' } : { transform: 'none', translate: 'none', opacity: '1', visibility: 'visible', overflow: 'visible' };
      if (cs.display === 'none') props.display = 'block';
      force(p, props);
    }
    s.removeAttribute('hidden');
    const ref = A.slides.map((o) => [o, A.sizeOf(o)]).find(([, z]) => z.w > 0);
    force(s, { transform: 'none', translate: 'none', opacity: '1', visibility: 'visible' });
    for (const m of marks) s.classList.add(m);
    if (getComputedStyle(s).display === 'none') {
      const d = ref && ref[0] !== s ? getComputedStyle(ref[0]).display : 'block';
      s.style.setProperty('display', d === 'none' ? 'block' : d, 'important');
    }
    s.style.setProperty('z-index', '1', 'important');
    let r = s.getBoundingClientRect();
    if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) {
      const { w, h } = A.frame?.marp ? { w: s.offsetWidth, h: s.offsetHeight } : A.sizeOf(s);
      for (const [k, v] of Object.entries({ position: 'fixed', left: '0', top: '0', right: 'auto', bottom: 'auto', margin: '0', width: `${w}px`, height: `${h}px` })) {
        s.style.setProperty(k, v, 'important');
      }
      r = s.getBoundingClientRect();
    }
  };

  /** Finish entrance animations and step reveals on slide i: what is still see-through becomes visible. */
  A.reveal = (i) => {
    A.now = i;
    const s = A.slides[i];
    // reveal.js shows code a few lines at a time: copies on top of the code, each with all other lines dimmed.
    for (const code of s.querySelectorAll('pre > code[data-line-numbers]:not(.fragment)')) {
      const copies = [...code.parentElement.children].filter((c) => c !== code && c.matches('code.fragment[data-line-numbers]'));
      for (const c of copies) c.remove();
      if (copies.length) code.classList.remove('has-highlights');
      // What it would scroll to has to fit in.
      for (let k = 0; k < 5 && code.scrollHeight > code.clientHeight + 1 && /auto|scroll|hidden/.test(getComputedStyle(code).overflowY); k++) {
        const { fontSize, lineHeight } = getComputedStyle(code);
        const by = Math.max(0.5, (code.clientHeight / code.scrollHeight) * 0.99);
        // Both, as a line height handed down in pixels does not follow the letters.
        code.style.setProperty('transition', 'none', 'important');
        code.style.setProperty('font-size', `${parseFloat(fontSize) * by}px`, 'important');
        if (lineHeight !== 'normal') code.style.setProperty('line-height', `${parseFloat(lineHeight) * by}px`, 'important');
      }
    }
    for (const a of document.getAnimations()) {
      const end = a.effect?.getComputedTiming?.().endTime;
      if (typeof end === 'number' && !isFinite(end) && a.effect.target && within(a.effect.target, s)) a.cancel();
    }
    const STEP = /(^|[\s_-])(fragment|step|build|reveal|stagger|animate|anim|appear)($|[\s_-])/i;
    const HIDDEN_ON_PURPOSE = /(^|[\s_-])(tooltip|popover|modal|dialog|sr-only|visually-hidden|hint|menu)($|[\s_-])/i;
    for (const e of all(s)) {
      if (SKIP.test(e.tagName) || isNote(e) || clsHas(e, HIDDEN_ON_PURPOSE)) continue;
      let cs = getComputedStyle(e);
      if (cs.display === 'none') {
        if (clsHas(e, STEP) || e.hasAttribute('data-step') || e.hasAttribute('data-fragment')) {
          e.removeAttribute('hidden');
          e.style.setProperty('display', 'block', 'important');
          cs = getComputedStyle(e);
        } else continue;
      }
      const content = () => e.textContent.trim() || /^(img|svg|canvas|video)$/i.test(e.tagName) || e.querySelector('img,svg,canvas') || cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none';
      const set = (k, v) => e.style.setProperty(k, v, 'important');
      if (parseFloat(cs.opacity) < 0.02 && content()) {
        set('transition', 'none');
        set('animation', 'none');
        set('opacity', '1');
        if (/^matrix\(1, 0, 0, 1,/.test(cs.transform) || /^matrix\((0?\.\d+|1\.\d+), 0, 0, (0?\.\d+|1\.\d+),/.test(cs.transform)) {
          // An entrance offset, unless the layout itself depends on it (centring by translate(-50%, -50%)).
          const m = cs.transform.match(/-?[\d.]+/g).map(Number);
          if (Math.abs(m[4]) < e.offsetWidth * 0.45 || Math.abs(m[5]) < e.offsetHeight * 0.45) set('transform', 'none');
        }
        if (/blur/.test(cs.filter)) set('filter', 'none');
        if (cs.visibility === 'hidden') set('visibility', 'visible');
      } else if (cs.visibility === 'hidden' && e.textContent.trim() && getComputedStyle(up(e)).visibility !== 'hidden') {
        set('visibility', 'visible');
      }
      if (/^inset\(/.test(cs.clipPath) && /100%/.test(cs.clipPath)) set('clip-path', 'none');
    }
  };

  // ---- the picture behind the text ------------------------------------------------------------------------------
  const rectIn = (r, box) => {
    const w = Math.max(0, Math.min(r.right, box.right) - Math.max(r.left, box.left));
    const h = Math.max(0, Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top));
    return (w * h) / Math.max(1, box.width * box.height);
  };
  const boxOf = (s) => A.pages ? new DOMRect(0, A.pages[A.now].top - scrollY, innerWidth, innerHeight) : A.frame ? frameBox(s) : (s === document.body ? new DOMRect(0, 0, innerWidth, innerHeight) : s.getBoundingClientRect());

  /** Sort the parts of a slide into "belongs to the backdrop" and "is content". */
  const planBackdrop = (s) => {
    const box = boxOf(s);
    const baked = new Set();
    const ownPaint = new Set([s]);
    const visit = (e, covered) => {
      for (const c of elems(e)) {
        if (SKIP.test(c.tagName)) continue;
        const cs = getComputedStyle(c);
        if (cs.display === 'none' || (cs.visibility === 'hidden' && !elems(c).length)) continue;
        const frac = rectIn(c.getBoundingClientRect(), box);
        const text = hasText(c);
        const layer = cs.position === 'absolute' || cs.position === 'fixed';
        const solid = !/rgba\(.*, 0?(\.\d+)?\)$|transparent/.test(cs.backgroundColor);
        if (!text) {
          const fancy =
            /blur/.test(cs.filter) || cs.mixBlendMode !== 'normal' ||
            (/(radial|conic|repeating)-/.test(cs.backgroundImage) && frac > 0.02) ||
            (/^(CANVAS|VIDEO)$/.test(c.tagName) && frac > 0.4);
          if (frac >= 0.8 || (layer && fancy && !covered)) {
            baked.add(c);
            continue;
          }
          visit(c, covered || solid);
        } else {
          const big = frac >= 0.9;
          if (big) ownPaint.add(c);
          visit(c, covered || (solid && !big));
        }
      }
    };
    visit(s, false);
    return { baked, ownPaint };
  };

  /** The elements that are on screen together with slide i: its own, and the scenery around it. */
  const onScreen = (i) => {
    A.now = i;
    const s = A.slides[i];
    const box = boxOf(s);
    return [document.documentElement, ...all(document.documentElement)].filter((e) => {
      if (SKIP.test(e.tagName) || A.slides.some((o) => o !== s && within(e, o))) return false;
      const r = e.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || shown(e) < 0.02) return false;
      if ((within(e, s) || (A.frame?.marp && within(e, marpSvg(s)))) && !A.pages) return true;
      const part = rectIn(r, box);
      return part > 0 && (A.pages || part >= 0.5 || getComputedStyle(e).pointerEvents === 'none');
    });
  };
  const loads = new Map();
  /** Has this picture come? Asked once per address, with a limit. */
  const load = (src) => {
    if (!loads.has(src)) {
      const img = new Image();
      const come = new Promise((done) => {
        img.onload = () => img.decode().catch(() => {}).then(() => clock.sleep(100)).then(() => done(true));
        img.onerror = () => done(false);
      });
      img.src = src;
      loads.set(src, Promise.race([come, clock.sleep(6000).then(() => false)]).then((ok) => ({ ok, img })));
    }
    return loads.get(src);
  };
  /** Wait for the background pictures on screen with slide i. Returns the addresses of those that did not come. */
  A.backgrounds = async (i) => {
    const want = new Map();
    for (const e of onScreen(i)) {
      for (const which of [null, '::before', '::after']) {
        const cs = getComputedStyle(e, which);
        if (which && cs.content === 'none') continue;
        for (const v of [cs.backgroundImage, cs.borderImageSource, cs.maskImage]) {
          // Of an image-set only one is used, and it does not say which.
          for (const [, src] of (v ?? '').matchAll(/url\("((?:[^"\\]|\\.)*)"\)/g)) {
            const at = src.replace(/\\(.)/g, '$1');
            if (!at || at.startsWith('#') || at.split('#')[0] === location.href.split('#')[0]) continue;
            want.set(at, want.get(at) || !/image-set/.test(v));
          }
        }
      }
    }
    const come = await Promise.all([...want.keys()].map(load));
    return [...want].filter(([, matters], k) => matters && !come[k].ok).map(([src]) => src.slice(0, 120));
  };
  /** The page reveal.js was told to show behind slide i, when it is not on screen. */
  A.unshown = (i) => {
    const src = window.Reveal && A.slides[i].dataset.backgroundIframe;
    return src && !A.embedded(i).some((e) => [e.getAttribute('src'), e.dataset.src].includes(src)) ? [src] : [];
  };
  /** The embedded pages on screen with slide i, with their addresses. */
  A.embedded = (i) => onScreen(i).filter((e) => e.tagName === 'IFRAME' && (e.hasAttribute('srcdoc') || e.getAttribute('src') || e.dataset.src));

  let shot = null;
  /** Hide everything except the backdrop of slide i. Returns the rectangle to photograph. */
  A.openBackdrop = (i) => {
    A.now = i;
    const s = A.slides[i];
    const { baked, ownPaint } = planBackdrop(s);
    A.baked.set(i, baked);
    A.own.set(i, ownPaint);
    const marked = [];
    const mark = (e, name) => {
      e.setAttribute(name, '');
      marked.push([e, name]);
    };
    const hideAll = (e) => {
      mark(e, 'data-d2p-x');
      for (const d of all(e)) mark(d, 'data-d2p-x');
    };
    const inside = (e) => {
      for (const c of elems(e)) {
        if (baked.has(c)) {
          // Its parents are hidden, and that is inherited.
          if (getComputedStyle(c).visibility !== 'hidden') mark(c, 'data-d2p-bake');
          continue;
        }
        if (ownPaint.has(c)) keep(c);
        else mark(c, 'data-d2p-x');
        inside(c);
      }
    };
    const keep = (e) => {
      mark(e, 'data-d2p-own');
      if (pseudoText(e, '::before')) mark(e, 'data-d2p-nb');
      if (pseudoText(e, '::after')) mark(e, 'data-d2p-na');
    };
    keep(s);
    inside(s);
    // Everything that is not the slide: keep scenery, hide navigation and the other slides.
    const box = boxOf(s);
    const outside = (e) => {
      for (const c of elems(e)) {
        if (c === s || SKIP.test(c.tagName)) continue;
        // Marp's sibling background may contain an accessible figure caption.
        if (c.parentElement === s.closest('svg[data-marpit-svg]') &&
            c.querySelector('section[data-marpit-advanced-background="background"]')) continue;
        if (within(s, c)) {
          if (own(c)) mark(c, 'data-d2p-own');
          outside(c);
          continue;
        }
        const cs = getComputedStyle(c);
        if (cs.display === 'none') continue;
        const other = A.slides.some((o) => o === c || c.contains(o));
        const large = rectIn(c.getBoundingClientRect(), box) >= 0.5;
        const scenery = !other && !hasText(c) && !c.querySelector('button,a,input,select') && !/^(A|BUTTON|INPUT|NAV)$/.test(c.tagName) &&
          (large || ((/^(CANVAS|VIDEO)$/.test(c.tagName) || cs.pointerEvents === 'none') && !clsHas(c, UI)));
        if (!scenery) hideAll(c);
      }
    };
    if (s !== document.body) outside(document.documentElement);
    shot = { marked, style: document.createElement('style') };
    shot.style.textContent = `
      *,*::before,*::after{transition:none!important;caret-color:transparent!important}
      [data-d2p-x],[data-d2p-x]::before,[data-d2p-x]::after,[data-d2p-nb]::before,[data-d2p-na]::after{visibility:hidden!important}
      [data-d2p-own],[data-d2p-bake]{visibility:visible!important}
      [data-d2p-own]{-webkit-text-fill-color:transparent!important;text-decoration-color:transparent!important;-webkit-text-stroke-color:transparent!important;text-shadow:none!important}`;
    document.head.append(shot.style);
    return { x: box.left + scrollX, y: box.top + scrollY, width: box.width, height: box.height };
  };
  A.closeBackdrop = () => {
    if (!shot) return;
    for (const [e, name] of shot.marked) e.removeAttribute(name);
    // Let everything reappear while transitions are still off, or the deck would fade it in again.
    void document.body.offsetHeight;
    for (const [e] of shot.marked) void getComputedStyle(e).visibility;
    shot.style.remove();
    shot = null;
  };
  /** Show one element alone on a transparent page, to photograph it. */
  A.openAlone = (id) => {
    const e = A.shots[id];
    shot = { marked: [], style: document.createElement('style') };
    if (e.tagName === 'VIDEO') e.controls = false;
    e.setAttribute('data-d2p-alone', '');
    shot.marked.push([e, 'data-d2p-alone']);
    // Chrome paints nothing of the HTML inside a hidden drawing (Marp slides are drawings), even what is visible.
    for (let p = e.parentElement; p; p = p.parentElement) {
      if (!(p instanceof SVGElement)) continue;
      p.setAttribute('data-d2p-carry', '');
      shot.marked.push([p, 'data-d2p-carry']);
    }
    shot.style.textContent = `*,*::before,*::after{visibility:hidden!important;transition:none!important}html,body{background:transparent!important}
      [data-d2p-carry]{visibility:visible!important}
      [data-d2p-alone],[data-d2p-alone] *{visibility:visible!important}`;
    document.head.append(shot.style);
    const r = e.getBoundingClientRect();
    return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };
  };

  /** Is picture `id` a film that plays by itself? Then stop it; where it happens to be depends on the second we look. */
  A.film = (id) => {
    const v = A.shots[id];
    if (v?.tagName !== 'VIDEO' || !isFinite(v.duration) || (v.paused && v.currentTime === 0)) return 0;
    v.pause();
    return v.duration;
  };
  /** Wind a film to `at` seconds. Returns false when it will not go there. */
  A.seek = async (id, at) => {
    const v = A.shots[id];
    const done = new Promise((r) => v.addEventListener('seeked', r, { once: true }));
    v.currentTime = at;
    await Promise.race([done, clock.sleep(1500)]);
    return !v.seeking && Math.abs(v.currentTime - at) < 0.5;
  };

  // ---- freezing a slide into static HTML ------------------------------------------------------------------------
  const INHERITED = `color font-family font-size font-weight font-style font-stretch font-variant font-feature-settings font-variation-settings
    font-kerning letter-spacing word-spacing line-height text-align text-align-last text-indent text-transform text-shadow white-space-collapse
    text-wrap-mode text-wrap-style word-break overflow-wrap hyphens line-break writing-mode text-orientation direction list-style-type
    list-style-position list-style-image visibility border-collapse border-spacing caption-side tab-size -webkit-text-fill-color
    -webkit-text-stroke-width -webkit-text-stroke-color quotes`.split(/\s+/);
  const BOX = `display position top right bottom left float clear z-index width height margin-top margin-right margin-bottom margin-left
    padding-top padding-right padding-bottom padding-left border-top-width border-right-width border-bottom-width border-left-width
    border-top-style border-right-style border-bottom-style border-left-style border-top-color border-right-color border-bottom-color
    border-left-color border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius box-sizing
    overflow-x overflow-y opacity background-color background-image background-size background-position background-repeat background-clip
    background-origin background-blend-mode box-shadow text-decoration-line text-decoration-style text-decoration-color text-overflow
    unicode-bidi vertical-align flex-direction flex-wrap align-items align-content align-self justify-content justify-items justify-self order
    column-gap row-gap grid-template-columns grid-template-rows grid-auto-flow grid-auto-columns grid-auto-rows grid-column-start
    grid-column-end grid-row-start grid-row-end column-count column-width column-rule-width column-rule-style column-rule-color table-layout
    transform transform-origin translate rotate scale perspective transform-style filter backdrop-filter mix-blend-mode isolation mask-image
    mask-size mask-position mask-repeat clip-path object-fit object-position -webkit-line-clamp -webkit-box-orient border-image-source
    border-image-slice border-image-width border-image-repeat`.split(/\s+/);
  const SVG_PROPS = `fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin
    stroke-miterlimit opacity color font-family font-size font-weight font-style letter-spacing text-anchor dominant-baseline visibility display
    stop-color stop-opacity paint-order vector-effect transform transform-origin transform-box filter mask clip-path clip-rule marker-start
    marker-mid marker-end mix-blend-mode`.split(/\s+/);
  // Tags dom-to-pptx treats in a special way keep their name; all others become div or span.
  const KEEP_TAG = /^(div|span|p|h[1-6]|blockquote|pre|ul|ol|li|table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col|br|img|a|b|strong|em|i|small|mark|code|del|s|strike|sup|sub|kbd|u)$/;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  let base = null;
  const defaults = () => {
    if (base) return base;
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:-9px;top:-9px;width:1px;height:1px;border:0;visibility:hidden';
    document.documentElement.append(f);
    const doc = f.contentDocument;
    const read = (e) => {
      const cs = f.contentWindow.getComputedStyle(e);
      return Object.fromEntries([...BOX, ...INHERITED].map((p) => [p, cs.getPropertyValue(p)]));
    };
    const div = doc.body.appendChild(doc.createElement('div'));
    base = read(div);
    f.remove();
    return base;
  };

  /** Values of CSS counters, since getComputedStyle only gives back "counter(x)". */
  const counterValue = (node, which) => {
    const stack = {};
    const apply = (cs) => {
      const pairs = (v) => [...(v || '').matchAll(/([\w-]+)\s+(-?\d+)/g)];
      for (const [, n, v] of pairs(cs.counterReset)) stack[n] = Number(v);
      for (const [, n, v] of pairs(cs.counterIncrement)) stack[n] = (stack[n] || 0) + Number(v);
      for (const [, n, v] of pairs(cs.counterSet)) stack[n] = Number(v);
    };
    const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
    for (let e = w.currentNode; e; e = w.nextNode()) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' && e !== node) continue;
      apply(cs);
      if (e === node) {
        if (which === '::after') {
          const b = getComputedStyle(e, '::before');
          if (b.content !== 'none') apply(b);
        }
        apply(getComputedStyle(e, which));
        break;
      }
      const b = getComputedStyle(e, '::before');
      if (b.content !== 'none' && b.content !== 'normal') apply(b);
    }
    return stack;
  };
  const roman = (n) => [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]
    .reduce((s, [v, c]) => { while (n >= v) { s += c; n -= v; } return s; }, '');
  const contentOf = (node, which, content) => {
    let stack;
    let text = '';
    let image = null;
    const main = content.split(/ \/ (?=["'])/)[0]; // the part after "/" is alternative text
    for (const m of main.matchAll(/"((?:[^"\\]|\\.)*)"|counters?\(([^)]*)\)|url\("([^"]*)"\)|(open-quote|close-quote)/g)) {
      if (m[1] !== undefined) text += m[1].replace(/\\(.)/g, '$1');
      else if (m[2] !== undefined) {
        stack ??= counterValue(node, which);
        const [name, ...rest] = m[2].split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
        const style = rest[rest.length - 1] || 'decimal';
        const v = stack[name] || 0;
        text += style === 'decimal-leading-zero' ? String(v).padStart(2, '0')
          : /upper-(alpha|latin)/.test(style) ? String.fromCharCode(64 + v)
          : /lower-(alpha|latin)/.test(style) ? String.fromCharCode(96 + v)
          : style === 'upper-roman' ? roman(v) : style === 'lower-roman' ? roman(v).toLowerCase() : String(v);
      } else if (m[3] !== undefined) image = m[3];
      else {
        // "auto" means the quotation marks of the language; "none" means no marks at all.
        const q = getComputedStyle(node, which).quotes;
        const marks = [...q.matchAll(/"([^"]*)"/g)].map((x) => x[1]);
        if (q !== 'none') text += m[4] === 'open-quote' ? marks[0] ?? '\u201c' : marks[1] ?? '\u201d';
      }
    }
    return { text, image };
  };

  const firstStop = (img) => {
    const colors = (img.match(/rgba?\([^)]*\)|#[0-9a-f]{3,8}|(?:oklch|oklab|lab|lch|color)\([^)]*\)/gi) || []).filter((c) => !/rgba\(.*, 0\)$/.test(c));
    return colors[0] || null;
  };
  const CJK = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7ff\uf900-\ufaff\uff00-\uffef]/;
  const GENERIC = /^(system-ui|-apple-system|blinkmacsystemfont|sans-serif|serif|monospace|ui-sans-serif|ui-serif|ui-monospace|ui-rounded|cursive|fantasy|inherit|math|emoji)$/i;
  const CJK_FONT = /(noto (sans|serif) (sc|tc|hk|jp|kr|cjk)|source han|pingfang|hiragino|yahei|jhenghei|simsun|simhei|songti|heiti|stsong|kaiti|stkaiti|fangsong|dengxian|lxgw|wenkai|yu (gothic|mincho)|meiryo|malgun|apple sd gothic|batang|zcool|ma shan|smiley|alibaba)/i;
  /**
   * The first font in the list is the one dom-to-pptx writes into the file, for every script. Put a made-up name in
   * front that carries more: "Latin@@" + s, r or m (sans, roman, mono) + the kind of East Asian face, if the text needs
   * one. The browser skips the unknown name; export.js takes it apart.
   */
  const KINDS = [
    ['m', /mono|consolas|courier|menlo|monaco|typewriter|\bcode\b/],
    ['s', /sans|gothic|grotesk|grotesque|arial|helvetica|inter\b|roboto|verdana|tahoma|segoe|calibri|system-ui|-apple-system|yahei|jhenghei|heiti|simhei|pingfang|hei\b|meiryo|malgun/],
    ['r', /serif|song|simsun|mingliu|ming\b|mincho|batang|myungjo|georgia|times|playfair|garamond|bodoni|didot|baskerville|roman|cambria|palatino|merriweather|lora\b|fraunces|kai/],
  ];
  const CAN = new Map();
  /** Is this typeface installed, or loaded by the deck? A missing one is as wide as whatever stands in for it. */
  const there = (name) => {
    if (!CAN.has(name)) {
      const g = new OffscreenCanvas(1, 1).getContext('2d');
      const width = (font) => {
        g.font = `72px ${font}`;
        return g.measureText('mmMwWLliI0Oo@Qg&17').width;
      };
      CAN.set(name, ['monospace', 'serif'].some((f) => width(`${JSON.stringify(name)}, ${f}`) !== width(f)));
    }
    return CAN.get(name);
  };
  const generic = (f) => ({ serif: 'r', 'ui-serif': 'r', monospace: 'm', 'ui-monospace': 'm' })[f.toLowerCase()] ?? (/^(ui-)?sans-serif$/i.test(f) ? 's' : null);
  const known = (f) => KINDS.find(([, re]) => re.test(f.toLowerCase()))?.[0] ?? null;
  /** Sans (s), roman (r) or fixed-width (m): as the browser does, the first in the list that is there decides. */
  const kindOf = (list) => {
    for (const f of list) {
      const k = generic(f) ?? (GENERIC.test(f) ? (/^(system-ui|-apple|blink|ui-rounded)/i.test(f) ? 's' : null) : there(f) ? known(f) : null);
      if (k) return k;
    }
    return list.map(known).find(Boolean) ?? 's';
  };
  /** The same for East Asian letters, which most of the typefaces in a list do not have. */
  const eastKind = (list) => {
    const f = list.find((x) => CJK_FONT.test(x) || /^(ui-)?(sans-serif|serif)$/i.test(x));
    return f ? (generic(f) ?? known(f) ?? 's') : kindOf(list);
  };
  const fontList = (A.fontList = (cs, text) => {
    const list = cs.fontFamily.match(/"[^"]*"|'[^']*'|[^,]+/g).map((f) => f.trim().replace(/^["']|["']$/g, ''));
    const flat = list.join(',').toLowerCase();
    const kind = kindOf(list);
    const real = list.filter((f) => !GENERIC.test(f));
    // "Whatever this computer uses" comes first: another computer uses another, so name none of them.
    const latin = (/^(system-ui|-apple-system|blinkmacsystemfont|ui-)/i.test(list[0]) && { m: 'Consolas', r: 'Georgia', s: 'Arial' }[kind]) || real.find((f) => !CJK_FONT.test(f) && there(f)) || real.find((f) => !CJK_FONT.test(f)) || real[0] || { m: 'Consolas', r: 'Georgia', s: 'Arial' }[kind];
    const kai = /kai/.test(flat);
    const ea = !CJK.test(text) ? '' : kai ? 'kai' : eastKind(list) === 'r' ? 'serif' : 'sans';
    const name = /["\\<>&@]/.test(latin) ? 'Arial' : latin;
    return `"${name}@@${kind}${ea}", ${cs.fontFamily}`;
  });

  /** Inline the look of one element (or pseudo-element) as a style attribute. */
  const styleText = (cs, parentCs, plain, opts = {}) => {
    const d = defaults();
    const out = [];
    // A picture has a size of its own even among words.
    const inline = cs.display === 'inline' && !opts.replaced;
    for (const p of BOX) {
      const v = cs.getPropertyValue(p);
      if (v === '') continue;
      if ((p === 'width' || p === 'height') && inline) continue;
      if (plain && v === d[p] && p !== 'display') continue;
      const side = /^border-(\w+)-(color|style)$/.exec(p);
      if (side && cs.getPropertyValue(`border-${side[1]}-width`) === '0px') continue;
      if ((p === 'text-decoration-color' || p === 'text-decoration-style') && cs.textDecorationLine === 'none') continue;
      if (/^column-rule/.test(p) && cs.columnCount === 'auto') continue;
      if (p === 'transform-origin' && cs.transform === 'none' && cs.rotate === 'none' && cs.scale === 'none') continue;
      out.push(`${p}:${v}`);
    }
    for (const p of INHERITED) {
      const v = cs.getPropertyValue(p);
      if (v === '') continue;
      if (plain && parentCs && v === parentCs.getPropertyValue(p)) continue;
      out.push(`${p}:${v}`);
    }
    if (!inline) {
      // Sizes are final: nothing may shrink, grow or wrap differently. The hair of extra width undoes rounding.
      out.push('min-width:0', 'min-height:0', 'max-width:none', 'max-height:none', 'flex:0 0 auto', 'aspect-ratio:auto');
      if (opts.text && /px$/.test(cs.width)) out.push(`width:${parseFloat(cs.width) + 0.08}px`);
    }
    return out.join(';');
  };

  const paintsNothing = (cs) =>
    cs.backgroundImage === 'none' && /rgba\(.*, 0\)|transparent/.test(cs.backgroundColor) && cs.boxShadow === 'none' &&
    ['Top', 'Right', 'Bottom', 'Left'].every((x) => parseFloat(cs[`border${x}Width`]) === 0 || /rgba\(.*, 0\)|transparent/.test(cs[`border${x}Color`]));

  A.shots = [];
  let idSeq = 0;
  /** 0..1, for any colour Chrome writes out: rgb(), rgba(), and the newer forms with "/ alpha". */
  const alphaOf = (c) => {
    const m = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(c) ?? /\/\s*([\d.]+)(%?)\s*\)$/.exec(c);
    return m ? parseFloat(m[1]) / (m[2] ? 100 : 1) : c === 'transparent' ? 0 : 1;
  };
  let mixer = null;
  /**
   * A see-through row colour as it looks over what is behind the table. PowerPoint would lay it on white instead, as
   * the page colour is in the backdrop. Null when what is behind is not one plain colour of the slide itself, and the
   * cell is then left clear, as before.
   */
  const paints = (cs) => cs.backgroundImage !== 'none' || alphaOf(cs.backgroundColor) > 0;
  const layer = (cs) => /absolute|fixed/.test(cs.position) && paints(cs);
  const overTable = (color, row, root) => {
    const layers = [color];
    for (let p = row.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.backgroundImage !== 'none') return null;
      const a = alphaOf(cs.backgroundColor);
      if (a > 0) layers.unshift(cs.backgroundColor);
      // Something drawn over this colour and under the table: what is behind the row cannot be told from here.
      if (['::before', '::after'].some((w) => { const ps = getComputedStyle(p, w); return ps.content !== 'none' && layer(ps); })) return null;
      if (a === 1) {
        mixer ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        mixer.clearRect(0, 0, 1, 1);
        for (const l of layers) {
          mixer.fillStyle = l;
          mixer.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = mixer.getImageData(0, 0, 1, 1).data;
        return `rgb(${r}, ${g}, ${b})`;
      }
      for (let b = p.previousElementSibling; b; b = b.previousElementSibling) if (layer(getComputedStyle(b))) return null;
      // Past the slide the colour may come from a layer beside it (reveal.js backgrounds, Marp background layers).
      if (p === root) return null;
    }
    return null;
  };

  /** Gradient-filled and stroke-only text: give it a colour that PowerPoint can show. */
  const fixInk = (el, e, cs) => {
    const fill = cs.webkitTextFillColor;
    if (fill === cs.color && !/rgba\(.*, 0\)/.test(fill)) return;
    if (!/rgba\(.*, 0\)|transparent/.test(fill)) {
      el.style.color = fill;
      return;
    }
    for (let p = e; p; p = up(p)) {
      const pc = getComputedStyle(p);
      if (/text/.test(pc.webkitBackgroundClip || pc.backgroundClip) && pc.backgroundImage !== 'none') {
        el.style.color = firstStop(pc.backgroundImage) || cs.color;
        break;
      }
    }
    el.style.webkitTextFillColor = 'currentcolor';
  };

  const freezePseudo = (e, which, parentCs) => {
    const cs = getComputedStyle(e, which);
    if (cs.content === 'none' || cs.content === 'normal' || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.02) return null;
    const { text, image } = contentOf(e, which, cs.content);
    const w = parseFloat(cs.width) || 0;
    const h = parseFloat(cs.height) || 0;
    const flow = !/absolute|fixed/.test(cs.position);
    const border = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth) + parseFloat(cs.borderBottomWidth);
    if (!text.trim() && !image && (paintsNothing(cs) || (w === 0 && h === 0 && border === 0)) && !(flow && w > 0 && h > 0)) return null;
    const span = document.createElement(cs.display === 'inline' ? 'span' : 'div');
    span.setAttribute('style', styleText(cs, parentCs, true, { text: !!text }));
    span.dataset.made = '';
    if (text) {
      span.style.fontFamily = fontList(cs, text);
      span.textContent = text;
      fixInk(span, e, cs);
    }
    if (/absolute|fixed/.test(cs.position)) span.dataset.pseudo = which === '::before' ? 'before' : 'after';
    if (image) {
      const img = document.createElement('img');
      img.src = image;
      img.style.cssText = 'display:block;max-width:100%';
      span.append(img);
    }
    return span;
  };

  const freezeSvg = (n, top) => {
    if (SKIP.test(n.tagName) && n.tagName !== 'title') return null;
    if (/^(title|desc|metadata|animate|animateTransform|animateMotion|set)$/.test(n.tagName)) return null;
    const cs = getComputedStyle(n);
    if (cs.display === 'none' && !/^(defs|symbol|linearGradient|radialGradient|clipPath|mask|marker|pattern|filter|stop)$/.test(n.tagName) && !n.closest('defs,symbol')) return null;
    if (n.tagName === 'foreignObject') {
      // HTML inside a drawing: keep it only as a carrier of text; export.js lifts the text out.
      const f = n.cloneNode(false);
      for (const c of kids(n)) {
        const k = freeze(c, null, {});
        if (k) f.append(k);
      }
      return f;
    }
    let el;
    if (n.tagName === 'use') {
      const ref = (n.getAttribute('href') || n.getAttribute('xlink:href') || '').replace(/^.*#/, '');
      const target = ref && document.getElementById(ref);
      el = document.createElementNS(SVG_NS, 'g');
      for (const a of n.attributes) if (!/href|^x$|^y$|^width$|^height$/.test(a.name)) el.setAttribute(a.name, a.value);
      const x = n.getAttribute('x') || 0;
      const y = n.getAttribute('y') || 0;
      if (x || y) el.setAttribute('transform', `${n.getAttribute('transform') || ''} translate(${parseFloat(x) || 0} ${parseFloat(y) || 0})`);
      if (target && !target.contains(n)) {
        let holder = el;
        if (target.tagName === 'symbol') {
          holder = document.createElementNS(SVG_NS, 'svg');
          if (target.getAttribute('viewBox')) holder.setAttribute('viewBox', target.getAttribute('viewBox'));
          holder.setAttribute('width', n.getAttribute('width') || '100%');
          holder.setAttribute('height', n.getAttribute('height') || '100%');
          el.append(holder);
          for (const c of target.childNodes) if (c.nodeType === 1) holder.append(c.cloneNode(true));
        } else holder.append(target.cloneNode(true));
      }
    } else el = n.cloneNode(false);
    for (const a of [...el.attributes]) if (/^on|^data-|^class$|^style$/i.test(a.name)) el.removeAttribute(a.name);
    const parent = n.parentElement && !top ? getComputedStyle(n.parentElement) : null;
    const out = [];
    for (const p of SVG_PROPS) {
      const v = cs.getPropertyValue(p);
      if (v === '' || v === 'none' && /^(transform|filter|mask|clip-path|marker)/.test(p)) continue;
      if (top && /^(transform|display|opacity|filter|mix-blend|clip-path|mask)/.test(p)) continue;
      if (/^(stop)/.test(p) && n.tagName !== 'stop') continue;
      if (parent && /^(fill|stroke|color|font|letter|text-anchor|visibility)/.test(p) && parent.getPropertyValue(p) === v && !el.hasAttribute(p)) continue;
      if (/^(opacity|stroke-opacity|fill-opacity)$/.test(p) && v === '1') continue;
      out.push(`${p}:${p.startsWith('url') ? v : v.replace(/url\("[^"]*#([^"]+)"\)/g, 'url(#$1)')}`);
    }
    if (n.tagName !== 'use' || out.length) el.setAttribute('style', out.join(';'));
    if (n.tagName !== 'use') {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) el.append(c.data);
        else if (c.nodeType === 1) {
          const k = freezeSvg(c, false);
          if (k) el.append(k);
        }
      }
    }
    return el;
  };

  /** The sides where `margin: auto` pushes a grid item to its place. Chrome reports these as 0px, unlike all other automatic margins. */
  const autoMargins = (n, cs) => {
    let host = n.parentElement;
    while (host && getComputedStyle(host).display === 'contents') host = host.parentElement;
    if (!host || !/grid$/.test(getComputedStyle(host).display) || /absolute|fixed/.test(cs.position)) return [];
    const map = n.computedStyleMap();
    return ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'].filter((k) => String(map.get(k)) === 'auto');
  };

  /**
   * The exporter copies a drawing, with its style, into a picture of its own. Anything that moves the drawing on the
   * page would move it inside that picture, or right out of it: that goes to a box around the drawing.
   */
  const standAlone = (el, cs, autos) => {
    const px = (k) => parseFloat(cs[k]) || 0;
    const margins = autos.length || ['Top', 'Right', 'Bottom', 'Left'].some((k) => px(`margin${k}`));
    const moved = cs.position !== 'static' || margins || cs.transform !== 'none' || cs.translate !== 'none' || cs.rotate !== 'none' || cs.scale !== 'none' || cs.opacity !== '1';
    if (!moved || !/px$/.test(cs.width)) return el;
    const box = document.createElement('div');
    box.className = 'd2p-svg';
    const edge = (a, b) => (cs.boxSizing === 'border-box' ? 0 : px(`padding${a}`) + px(`padding${b}`) + px(`border${a}Width`) + px(`border${b}Width`));
    const size = { width: px('width') + edge('Left', 'Right'), height: px('height') + edge('Top', 'Bottom') };
    const set = (e, k, v) => e.style.setProperty(k, v);
    for (const k of ['position', 'top', 'right', 'bottom', 'left', 'float', 'z-index', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'transform', 'transform-origin',
      'translate', 'rotate', 'scale', 'opacity', 'mix-blend-mode', 'align-self', 'justify-self', 'order', 'vertical-align', 'grid-column-start', 'grid-column-end', 'grid-row-start', 'grid-row-end', 'visibility']) {
      set(box, k, cs.getPropertyValue(k));
    }
    for (const k of autos) set(box, k, 'auto');
    if (cs.position === 'fixed') set(box, 'position', 'absolute');
    if (cs.position === 'sticky') set(box, 'position', 'relative');
    for (const [k, v] of Object.entries({ display: cs.display === 'inline' || cs.display === 'inline-block' ? 'inline-block' : 'block', 'box-sizing': 'border-box', width: `${size.width}px`, height: `${size.height}px`, flex: '0 0 auto', 'min-width': '0', 'min-height': '0', 'line-height': '0' })) set(box, k, v);
    for (const [k, v] of Object.entries({ display: 'block', position: 'static', inset: 'auto', margin: '0', transform: 'none', translate: 'none', rotate: 'none', scale: 'none', opacity: '1', 'mix-blend-mode': 'normal', float: 'none', 'z-index': 'auto' })) set(el, k, v);
    box.append(el);
    return box;
  };

  /** How many lines do the words of this box take? */
  const linesIn = (n) => {
    const range = document.createRange();
    const rects = [];
    const walker = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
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

  /**
   * Asks for a regular weight, but the deck only loaded heavy ones, so heavy is what is seen: which letters is that?
   * Chinese, Japanese and Korean ones often come from the next typeface in the list.
   * @returns {null | ((letter: string) => boolean)}
   */
  const heavy = (cs) => {
    if (parseInt(cs.fontWeight, 10) >= 600) return null;
    for (const f of cs.fontFamily.match(/"[^"]*"|'[^']*'|[^,]+/g).map((x) => x.trim().replace(/^["']|["']$/g, ''))) {
      const faces = [...document.fonts].filter((x) => x.status === 'loaded' && x.family.replace(/^["']|["']$/g, '').toLowerCase() === f.toLowerCase());
      if (faces.length) {
        if (!faces.every((x) => Number(x.weight.replace('normal', '400').replace('bold', '700').split(' ')[0]) >= 600)) return null;
        const ranges = faces.flatMap((x) => x.unicodeRange.split(',').map((r) => {
          const [from, to] = r.trim().replace(/^U\+/i, '').split('-');
          return [parseInt(from.replace(/\?/g, '0'), 16), parseInt((to ?? from).replace(/\?/g, 'F'), 16)];
        }));
        // A face that says it has every letter there is rarely has the East Asian ones.
        return (c) => ranges.some(([from, to]) => c.codePointAt(0) >= from && c.codePointAt(0) <= to && !(CJK.test(c) && to >= 0x10ffff && !CJK_FONT.test(f)));
      }
      if (GENERIC.test(f) || there(f)) return null;
    }
    return null;
  };
  const LETTER = /[\p{L}\p{N}]/u;
  const drawnBy = (draws, t) => [...t].every((c) => !(LETTER.test(c) || CJK.test(c)) || draws(c));
  /** The same words, with those that the heavy typeface draws in bold. */
  const boldPart = (t, draws, parentCs) => {
    const out = document.createElement('span');
    for (const c of t) {
      const last = out.lastChild;
      // Spaces and signs go along with the letters before them.
      const bold = LETTER.test(c) || CJK.test(c) ? draws(c) : last?.nodeType === 1;
      if (last && (last.nodeType === 1) === bold) last.textContent += c;
      else if (bold) {
        const b = document.createElement('span');
        b.style.fontWeight = '700';
        b.append(c);
        out.append(b);
      } else out.append(document.createTextNode(c));
    }
    out.normalize();
    if (!out.children.length) return document.createTextNode(t);
    if (/flex|grid/.test(parentCs.display)) return out;
    const frag = document.createDocumentFragment();
    frag.append(...out.childNodes);
    return frag;
  };

  const freeze = (n, parentCs, ctx) => {
    if (n.nodeType === 3) {
      const draws = parentCs && n.data.trim() ? heavy(parentCs) : null;
      return draws && !drawnBy(draws, n.parentNode.textContent) ? boldPart(n.data, draws, parentCs) : document.createTextNode(n.data);
    }
    if (n.nodeType !== 1 || SKIP.test(n.tagName) || n.hasAttribute('data-d2p-x')) return null;
    if (n.tagName === 'BR') return document.createElement('br');
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || (n !== ctx.root && isNote(n))) return null;
    if (cs.display === 'contents' && n !== ctx.root) {
      const frag = document.createDocumentFragment();
      for (const c of kids(n)) {
        const k = freeze(c, parentCs, ctx);
        if (k) frag.append(k);
      }
      return frag;
    }
    if (A.pages && n !== ctx.root) {
      if (cs.position === 'fixed') return null;
      const r = n.getBoundingClientRect();
      const page = A.pages[A.now];
      if (cs.display !== 'inline' && r.height > 0 && (r.bottom + scrollY <= page.top + 1 || r.top + scrollY >= page.bottom - 1)) {
        // On another page: leave only the room it takes.
        if (cs.position === 'absolute' || /^table-/.test(cs.display)) return null;
        const gap = document.createElement('div');
        gap.setAttribute('style', `${styleText(cs, parentCs, true)};visibility:hidden;background:none;border-color:transparent;box-shadow:none`);
        return gap;
      }
    }
    const isBaked = ctx.baked?.has(n);
    if (isBaked && /absolute|fixed/.test(cs.position)) return null;
    let tag = n.tagName.toLowerCase();

    if (tag === 'svg' && !isBaked) {
      const el = freezeSvg(n, true);
      el.setAttribute('style', `${el.getAttribute('style')};${styleText(cs, parentCs, false, { replaced: true })}`);
      return standAlone(el, cs, autoMargins(n, cs));
    }
    // Inline images disappear inside dom-to-pptx text runs. Capture the enclosing
    // paragraph or list as a unit, including its spacing and punctuation.
    // Not in a table: dom-to-pptx writes only the words of a cell, so a picture there would be lost.
    const formula = !n.closest('td,th') && (n.matches('.katex-display,.katex') || (n !== ctx.root &&
      (n.matches('ol,ul,p') && n.querySelector('.katex') ||
       n.matches('div,span') && n.querySelector(':scope > .katex'))));
    const picture = formula || /^(canvas|video|iframe|object|embed)$/.test(tag);
    const noBullets = /^(ul|ol)$/.test(tag) && (cs.listStyleType === 'none' || [...n.children].some((c) => c.tagName === 'LI' && getComputedStyle(c).listStyleType === 'none'));
    if (noBullets) (ctx.flatLists ??= new Set()).add(n);
    if (picture) tag = 'img';
    else if (noBullets || (tag === 'li' && ctx.flatLists?.has(n.parentElement))) tag = 'div';
    else if (!KEEP_TAG.test(tag) || isBaked) tag = cs.display === 'inline' ? 'span' : 'div';
    if (/^(del|s|strike|sup|sub)$/.test(tag) && /pre/.test(cs.whiteSpace)) tag = 'span'; // dom-to-pptx trips over these
    const el = document.createElement(tag);
    const plain = tag === 'div' || tag === 'span';
    const text = own(n);
    el.setAttribute('style', styleText(cs, n === ctx.root ? null : parentCs, plain && n !== ctx.root, { text, replaced: tag === 'img' }));
    if (n !== ctx.root) for (const k of autoMargins(n, cs)) el.style.setProperty(k, 'auto');
    if (text && !/^inline|contents/.test(cs.display)) el.dataset.lines = linesIn(n);
    if (isBaked) {
      // In the flow, so it leaves its space behind.
      el.style.visibility = 'hidden';
      return el;
    }
    const ownPaint = ctx.own?.has(n);
    if (ownPaint) {
      el.style.background = 'none';
      el.style.boxShadow = 'none';
      el.style.borderColor = 'transparent';
      el.style.borderImageSource = 'none';
      el.style.backdropFilter = 'none';
      el.style.clipPath = 'none';
      el.style.maskImage = 'none';
    }
    if (cs.position === 'fixed') el.style.position = 'absolute';
    if (cs.position === 'sticky') el.style.position = 'relative';
    if (text) {
      el.style.fontFamily = fontList(cs, n.textContent);
      if (cs.webkitTextFillColor !== cs.color || /rgba\(.*, 0\)/.test(cs.color)) fixInk(el, n, cs);
      const draws = heavy(cs);
      if ((draws && LETTER.test(n.textContent) && drawnBy(draws, n.textContent)) || (/^H[3-6]$/.test(n.tagName) && cs.fontWeight === '500')) el.style.fontWeight = '700';
    }
    if (/text/.test(cs.webkitBackgroundClip || cs.backgroundClip)) el.style.background = 'none';

    if (/^(td|th)$/.test(tag) && cs.backgroundColor === 'rgba(0, 0, 0, 0)') {
      for (let row = n.parentElement; row && /^(TR|THEAD|TBODY|TFOOT)$/.test(row.tagName); row = row.parentElement) {
        const color = getComputedStyle(row).backgroundColor;
        if (color !== 'rgba(0, 0, 0, 0)') {
          const fill = alphaOf(color) < 1 ? overTable(color, row, ctx.root) : color;
          if (fill) el.style.backgroundColor = fill;
          break;
        }
      }
    }
    if (formula) {
      el.style.padding = '0';
      el.style.border = 'none';
      el.style.background = 'none';
      el.style.width = n.offsetWidth + 'px';
      el.style.height = n.offsetHeight + 'px';
    }
    if (picture) {
      let src = null;
      if (tag === 'img' && n.tagName === 'CANVAS') {
        // A WebGL canvas usually reads back empty; those are photographed instead.
        try {
          if (n.getContext('2d')) src = n.toDataURL();
        } catch { /* tainted */ }
      }
      if (src) el.src = src;
      else {
        const id = idSeq++;
        A.shots[id] = n;
        el.setAttribute('data-d2p-shot', id);
      }
      return el;
    }
    if (tag === 'img') {
      let src = n.currentSrc || n.src || '';
      if (/^blob:/.test(src)) {
        try {
          const c = document.createElement('canvas');
          c.width = n.naturalWidth;
          c.height = n.naturalHeight;
          c.getContext('2d').drawImage(n, 0, 0);
          src = c.toDataURL();
        } catch { /* keep the blob address */ }
      }
      if (src) el.src = src;
      if (src && n.complete && !n.naturalWidth) ctx.broken?.push(src.slice(0, 120));
      return el;
    }
    if (tag === 'a') {
      try {
        const u = new URL(n.getAttribute('href') || '', document.baseURI);
        const here = new URL(document.baseURI);
        if (/^(https?|mailto):$/.test(u.protocol) && u.origin + u.pathname !== here.origin + here.pathname && !/^127\.0\.0\.1$/.test(u.hostname)) el.setAttribute('href', u.href);
      } catch { /* not an address */ }
    }
    if (/^(td|th)$/.test(tag)) for (const a of ['colspan', 'rowspan']) if (n.hasAttribute(a)) el.setAttribute(a, n.getAttribute(a));
    if (/^(INPUT|TEXTAREA)$/.test(n.tagName)) {
      el.textContent = n.value || n.placeholder || '';
      return el;
    }
    const pseudo = (which) => {
      if (ownPaint && !pseudoText(n, which)) return;
      const p = freezePseudo(n, which, cs);
      if (p) el.append(p);
    };
    pseudo('::before');
    for (const c of kids(n)) {
      const k = freeze(c, cs, ctx);
      if (k) el.append(k);
    }
    pseudo('::after');
    return el;
  };

  /** The words on a slide, as a reader would see them. */
  const textOf = (s) => {
    const out = [];
    const box = boxOf(s);
    const clips = A.pages || /hidden|clip/.test(getComputedStyle(s).overflowX + getComputedStyle(s).overflowY);
    const range = document.createRange();
    const visit = (n) => {
      if (n.nodeType === 3) {
        const p = n.parentElement || up(n);
        const cs = getComputedStyle(p);
        if (clips && n.data.trim()) {
          // Beyond the edge of the slide nobody can read it.
          range.selectNodeContents(n);
          const r = range.getBoundingClientRect();
          if (A.pages && (r.top >= box.top + A.pages[A.now].bottom - A.pages[A.now].top - 1 || r.bottom <= box.top + 1)) return;
          if (r.width > 0 && (r.top >= box.bottom || r.left >= box.right || r.bottom <= box.top || r.right <= box.left)) return;
        }
        if (cs.visibility === 'hidden' || !n.data.trim()) {
          if (n.data) out.push(' ');
          return;
        }
        const t = n.data;
        out.push(cs.textTransform === 'uppercase' ? t.toUpperCase() : cs.textTransform === 'lowercase' ? t.toLowerCase() : t);
        return;
      }
      if (n.nodeType !== 1 || SKIP.test(n.tagName) || isNote(n)) return;
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || parseFloat(cs.opacity) < 0.02) return;
      const block = !/^inline|contents/.test(cs.display) || n.tagName === 'BR';
      if (block) out.push(' ');
      const pseudo = (w) => {
        const pc = getComputedStyle(n, w);
        if (pc.content !== 'none' && pc.content !== 'normal' && pc.display !== 'none') out.push(contentOf(n, w, pc.content).text);
      };
      pseudo('::before');
      if (/^(INPUT|TEXTAREA)$/.test(n.tagName)) out.push(n.value || n.placeholder || '');
      else for (const c of kids(n)) visit(c);
      pseudo('::after');
      if (block) out.push(' ');
    };
    visit(s);
    return out.join('').replace(/[\ue000-\uf8ff]/g, '').replace(/\s+/g, ' ').trim();
  };
  /** Words the deck cuts off or scrolls out of sight; PowerPoint cannot cut words off, so there they show. */
  const cutOff = (s) => {
    const range = document.createRange();
    const walker = document.createTreeWalker(s, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.data.trim() || !t.parentElement.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || isNote(t.parentElement)) continue;
      range.selectNodeContents(t);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      for (let p = t.parentElement; p && p !== s; p = up(p)) {
        const cs = getComputedStyle(p);
        if (cs.display === 'inline' || !/hidden|clip|auto|scroll/.test(cs.overflowY)) continue;
        const b = p.getBoundingClientRect();
        if (b.width > 2 && b.height > 2 && rects.some((r) => r.bottom > b.bottom + r.height * 0.4 || r.top < b.top - r.height * 0.4)) return true;
      }
    }
    return false;
  };

  const titleOf = (s, text) => {
    const pick = ['h1', 'h2', 'h3', '[class*="title" i]', '[class*="headline" i]'];
    for (const p of pick) {
      for (const e of s.querySelectorAll(p)) {
        if (shown(e) < 0.1 || isNote(e)) continue;
        if (A.pages && (e.getBoundingClientRect().top < boxOf(s).top - 1 || e.getBoundingClientRect().top > boxOf(s).bottom)) continue;
        const t = textOf(e);
        if (t) return t.slice(0, 120);
      }
    }
    return text.slice(0, 60);
  };

  /**
   * Slide i as static HTML, with every style written out.
   * @returns {{html, text, title, w, h, broken, shots: number[]}}
   */
  A.freeze = (i, { bake = true } = {}) => {
    CAN.clear(); // a typeface may have arrived since
    A.now = i;
    const s = A.slides[i];
    const size = A.sizeOf(s);
    // A slide that scrolls inside itself is taken whole; export shrinks it to fit.
    if (/auto|scroll/.test(getComputedStyle(s).overflowY) && s !== document.body && s.scrollHeight > size.h * 1.02) size.h = s.scrollHeight;
    const ctx = { root: s, baked: bake ? A.baked.get(i) : null, own: bake ? A.own.get(i) : null, broken: [] };
    const el = freeze(s, null, ctx);
    let root = el;
    const inFrame = {};
    if (A.pages) {
      const r = s.getBoundingClientRect();
      Object.assign(inFrame, { left: `${r.left}px`, top: `${r.top + scrollY - A.pages[i].top}px`, width: `${r.width}px`, height: `${r.height}px`, overflow: 'visible' });
      root = document.createElement('div');
      root.setAttribute('style', `position:absolute;left:0;top:0;width:${size.w}px;height:${size.h}px;overflow:hidden;z-index:0`);
      root.append(el);
    }
    if (A.frame) {
      const r = s.getBoundingClientRect();
      const box = frameBox(s);
      Object.assign(inFrame, { left: `${(r.left - box.left) / zoom(s)}px`, top: `${(r.top - box.top) / zoom(s)}px`, width: `${s.offsetWidth}px`, height: `${s.offsetHeight}px`, overflow: 'visible' });
      root = document.createElement('div');
      root.setAttribute('style', `position:absolute;left:0;top:0;width:${size.w}px;height:${size.h}px;overflow:hidden;z-index:0`);
      root.append(el);
      const part = (kind) => A.frame.marp && marpSvg(s).querySelector(`section[data-marpit-advanced-background="${kind}"]`);
      const lay = (from, extra) => {
        const copy = freeze(from, null, { root: from, broken: ctx.broken });
        const lr = from.getBoundingClientRect();
        const place = { position: 'absolute', 'box-sizing': 'border-box', left: `${(lr.left - box.left) / zoom(s)}px`, top: `${(lr.top - box.top) / zoom(s)}px`,
          right: 'auto', bottom: 'auto', margin: '0', width: `${from.offsetWidth}px`, height: `${from.offsetHeight}px`, transform: 'none', ...extra };
        for (const [k, v] of Object.entries(place)) copy.style.setProperty(k, v);
        return copy;
      };
      // Marp draws the page number of a slide with a background image in a layer of its own.
      const marks = part('pseudo');
      // Only when it has words: otherwise it stays in the backdrop (see openBackdrop) and is not drawn twice.
      if (marks && (pseudoText(marks, '::before') || pseudoText(marks, '::after'))) {
        const copy = lay(marks, { background: 'none', 'z-index': '1' });
        if (copy.childNodes.length) root.append(copy);
      }
      // Its background pictures are a layer too. With no backdrop photograph they would be lost: keep them as pictures.
      const behind = !bake && part('background');
      if (behind) root.prepend(lay(behind, { 'z-index': '0' }));
    }
    const set = {
      position: 'absolute', 'box-sizing': 'border-box', left: '0', top: '0', right: 'auto', bottom: 'auto', margin: '0', width: `${size.w}px`, height: `${size.h}px`,
      'min-height': '0', transform: 'none', translate: 'none', scale: 'none', rotate: 'none', opacity: '1', visibility: 'visible',
      overflow: 'hidden', 'z-index': '0', float: 'none', ...inFrame,
    };
    for (const [k, v] of Object.entries(set)) el.style.setProperty(k, v);
    el.style.setProperty('clip-path', 'none');
    if (el.style.display === 'none') el.style.display = 'block';
    const text = textOf(s);
    return {
      html: root.outerHTML, text, title: titleOf(s, text), w: size.w, h: size.h, broken: ctx.broken, cut: cutOff(s),
      shots: [...el.querySelectorAll('[data-d2p-shot]')].map((x) => Number(x.getAttribute('data-d2p-shot'))),
      lang: s.closest('[lang]')?.lang || document.documentElement.lang || '',
    };
  };

  /** Web fonts and their addresses, from the style sheets the page may read. */
  A.fontFaces = () => {
    const out = [];
    const read = (sheet) => {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch {
        return;
      }
      for (const r of rules) {
        if (r instanceof CSSFontFaceRule) {
          const from = sheet.href || document.baseURI;
          out.push(r.cssText.replace(/url\((["']?)([^"')]+)\1\)/g, (m, q, u) => {
            try {
              return `url("${new URL(u, from).href}")`;
            } catch {
              return m;
            }
          }));
        } else if (r.styleSheet) read(r.styleSheet);
        else if (r.cssRules) read({ cssRules: r.cssRules, href: sheet.href });
      }
    };
    for (const s of [...document.styleSheets, ...document.adoptedStyleSheets]) read(s);
    return out;
  };
}
