/**
 * The deck's clock, which can be wound forward. Runs in the page before any script of the deck.
 *
 * Entrance animations run from CSS, from element.animate(), or from a script that counts frames or sets timers. The
 * first two can be told to finish; the third only ends when its time has passed. So instead of waiting for it, time is
 * moved: performance.now(), Date, animation frames and short timers all jump ahead together, in small steps, as if that
 * many seconds had gone by. Long timers (a deck that turns its own pages every few seconds) keep real time.
 */
/* global window, document */
export function installClock() {
  if (window.__d2pClock) return;
  const LONG = 4000;
  const realNow = performance.now.bind(performance);
  const realDate = Date;
  const dateNow = Date.now.bind(Date);
  const raf = window.requestAnimationFrame.bind(window);
  const caf = window.cancelAnimationFrame.bind(window);
  const [setT, clearT, setI, clearI] = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].map((k) => window[k].bind(window));
  let ahead = 0;
  const now = () => realNow() + ahead;

  performance.now = now;
  const date = new Proxy(realDate, {
    construct: (t, args, target) => Reflect.construct(t, args.length ? args : [dateNow() + ahead], target === date ? t : target),
    apply: () => new realDate(dateNow() + ahead).toString(),
    get: (t, k) => (k === 'now' ? () => Math.round(dateNow() + ahead) : Reflect.get(t, k)),
  });
  window.Date = date;

  const frames = new Set();
  window.requestAnimationFrame = (fn) => {
    const id = raf((t) => {
      frames.delete(id);
      fn(t + ahead);
    });
    frames.add(id);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    frames.delete(id);
    caf(id);
  };

  const timers = new Map();
  const call = (t) => t.fn.apply(window, t.args);
  window.setTimeout = (fn, ms, ...args) => {
    const wait = Math.max(0, Number(ms) || 0);
    if (typeof fn !== 'function' || wait >= LONG) return setT(fn, ms, ...args);
    const t = { fn, args, due: now() + wait, every: 0 };
    const id = setT(() => {
      timers.delete(id);
      call(t);
    }, wait);
    timers.set(id, t);
    return id;
  };
  window.setInterval = (fn, ms, ...args) => {
    const wait = Math.max(4, Number(ms) || 0);
    if (typeof fn !== 'function' || wait >= LONG) return setI(fn, ms, ...args);
    const t = { fn, args, due: now() + wait, every: wait };
    const id = setI(() => {
      t.due = now() + wait;
      call(t);
    }, wait);
    timers.set(id, t);
    return id;
  };
  window.clearTimeout = window.clearInterval = (id) => {
    timers.delete(id);
    clearT(id);
    clearI(id);
  };

  /** Call the timers whose time has come, in the order they are due. */
  const ring = () => {
    for (let n = 0; n < 200; n++) {
      let first = null;
      for (const [id, t] of timers) if (t.due <= now() && (!first || t.due < first[1].due)) first = [id, t];
      if (!first) return;
      const [id, t] = first;
      if (t.every) t.due = Math.max(t.due + t.every, now() - 5 * t.every);
      else {
        timers.delete(id);
        clearT(id);
      }
      try {
        call(t);
      } catch (err) {
        setT(() => { throw err; });
      }
    }
  };

  /** Skip animations to their end. Endless ones are left alone. Returns how many were running. */
  const finish = () => {
    let running = 0;
    for (const a of document.getAnimations()) {
      const end = a.effect?.getComputedTiming?.().endTime;
      if (a.playState === 'finished' || a.playState === 'idle' || typeof end !== 'number' || !isFinite(end)) continue;
      running++;
      try {
        a.finish();
      } catch { /* not finishable */ }
    }
    return running;
  };

  /**
   * Let `most` milliseconds of the deck's time go by, as fast as it can draw; less when nothing is waiting to happen.
   * @param {{least?: number, most?: number, limit?: number}} [o] limit: real milliseconds, for a deck that draws slowly
   */
  const advance = async ({ least = 600, most = 4000, limit = 2500 } = {}) => {
    const start = realNow();
    const stop = now() + most;
    const enough = now() + least;
    let last = realNow();
    let idle = 0;
    while (now() < stop) {
      await new Promise((r) => {
        const id = setT(r, 150);
        raf(() => { clearT(id); r(); });
      });
      const took = realNow() - last;
      last = realNow();
      // Slow to draw, or late: take bigger steps. Not too big, as some libraries ignore a jump of half a second.
      ahead += took > 40 || realNow() - start > limit ? 300 : 100;
      ring();
      const running = finish();
      await new Promise((r) => setT(r, 0)); // what those timers and endings set off, in turn, may wait for something new
      const busy = running || frames.size || [...timers.values()].some((t) => !t.every);
      idle = busy ? 0 : idle + 1;
      if (now() >= enough && idle >= 2) break;
    }
    finish();
  };

  window.__d2pClock = { advance, finish, now: realNow, sleep: (ms) => new Promise((r) => setT(r, ms)) };
}
