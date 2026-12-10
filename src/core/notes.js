/** Speaker notes, wherever decks keep them. */

/**
 * @param {import('puppeteer-core').Page} page with the agent installed and the slides detected
 * @returns {Promise<string[]>} one entry per slide, '' when there are none
 */
export function readNotes(page) {
  return page.evaluate(() => {
    const slides = window.__d2p.slides;
    const clean = (t) => String(t ?? '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();

    // One list for the whole deck: a JSON script tag, or a global variable.
    const flat = (v) => {
      if (v == null) return '';
      if (typeof v === 'string') return v;
      if (Array.isArray(v)) return v.map(flat).filter(Boolean).join('\n');
      if (typeof v === 'object') {
        return ['notes', 'note', 'text', 'content', 'script', 'talk', 'transition'].map((k) => flat(v[k])).filter(Boolean).join('\n');
      }
      return '';
    };
    let list = null;
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      if (!/notes/i.test(s.id + s.className)) continue;
      try {
        list = JSON.parse(s.textContent);
      } catch { /* not JSON */ }
    }
    for (const name of ['__SPEAKER_NOTES__', 'SPEAKER_NOTES', 'speakerNotes', 'slideNotes', 'SLIDE_NOTES']) {
      list ??= window[name] && typeof window[name] === 'object' ? window[name] : null;
    }
    const fromList = (i) => {
      if (!list) return '';
      const own = [slides[i].id, slides[i].dataset.id, slides[i].dataset.slideId, slides[i].dataset.slide].filter(Boolean);
      if (Array.isArray(list)) {
        const byId = list.find((n) => n && typeof n === 'object' && own.includes(String(n.id ?? n.slide ?? '')));
        return flat(byId ?? list[i]);
      }
      const key = own.find((k) => k in list) ?? [String(i + 1), String(i)].find((k) => k in list && !('0' in list && k === String(i + 1)));
      return key ? flat(list[key]) : '';
    };

    const NOTES = 'aside.notes, .speaker-notes, .speaker-note, .speakernotes, .presenter-notes, [data-pptx-notes], template.notes, script[type="text/notes"], .notes, .note';
    return slides.map((s, i) => {
      const out = [];
      for (const key of ['notes', 'note', 'speakerNotes', 'speakerNote', 'presenterNotes']) if (s.dataset[key]) out.push(s.dataset[key]);
      if (s !== document.body || slides.length === 1) {
        for (const e of s.querySelectorAll(NOTES)) {
          const named = /speaker|presenter/i.test(e.className) || e.hasAttribute('data-pptx-notes') || /^(ASIDE|TEMPLATE|SCRIPT)$/.test(e.tagName);
          // A class called "note" may just as well be a visible remark on the slide.
          const hidden = /^(TEMPLATE|SCRIPT)$/.test(e.tagName) || getComputedStyle(e).display === 'none' || e.hidden;
          if (named || hidden) out.push(e.tagName === 'TEMPLATE' ? e.content.textContent : e.textContent);
        }
      }
      if (!out.some((t) => t.trim())) out.push(fromList(i));
      return [...new Set(out.map(clean).filter(Boolean))].join('\n\n');
    });
  });
}
