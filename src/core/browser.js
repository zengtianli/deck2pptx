/** Find a Chrome-family browser on this computer, start it, and open guarded pages in it. */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { safeFetch, isPublicAddress } from '../server.js';

/** An Error with the machine-readable `.code` callers can test. */
export function fail(code, message, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { code });
}

/** Where browsers usually live, best first. */
export function browserCandidates(platform = process.platform, env = process.env) {
  if (platform === 'darwin') {
    const apps = [
      'Google Chrome.app/Contents/MacOS/Google Chrome',
      'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      'Chromium.app/Contents/MacOS/Chromium',
      'Brave Browser.app/Contents/MacOS/Brave Browser',
      'Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    ];
    return ['/Applications', path.join(os.homedir(), 'Applications')].flatMap((d) => apps.map((a) => path.join(d, a)));
  }
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
    const exes = [
      'Google\\Chrome\\Application\\chrome.exe',
      'Microsoft\\Edge\\Application\\msedge.exe',
      'Chromium\\Application\\chrome.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ];
    return exes.flatMap((e) => roots.map((r) => path.win32.join(r, e)));
  }
  const names = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'];
  const dirs = [...new Set([...(env.PATH ?? '').split(':').filter(Boolean), '/usr/bin', '/usr/local/bin', '/snap/bin', '/opt/google/chrome'])];
  return names.flatMap((n) => dirs.map((d) => path.join(d, n)));
}

/** @returns {string} path of a usable browser; throws NO_CHROME */
export function findChrome(chromePath) {
  const asked = chromePath || process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
  if (asked) {
    if (fs.existsSync(asked)) {
      // On a Mac people name the app, which is a folder.
      const inside = path.join(asked, 'Contents', 'MacOS', path.basename(asked, '.app'));
      if (/\.app\/?$/.test(asked) && fs.existsSync(inside)) return inside;
      if (!fs.statSync(asked).isDirectory()) return asked;
      throw fail('NO_CHROME', `${asked} is a folder. Give the path of the browser program itself.`);
    }
    throw fail('NO_CHROME', `There is no browser at ${asked}. Check the path, or leave it out to use the installed Chrome.`);
  }
  const found = browserCandidates().find((p) => fs.existsSync(p));
  if (found) return found;
  throw fail('NO_CHROME', 'No Chrome, Edge or Chromium was found on this computer. Install Google Chrome, or set CHROME_PATH to the browser you want to use.');
}

/**
 * Start the browser without a window, in a throwaway profile, sandbox on.
 * @param {string} [chromePath]
 * @param {string|null} [deckHost] host:port a local deck is served from. To the browser that deck counts as a page from
 *   the internet, so its own protection keeps the deck's scripts away from everything else on this computer.
 */
export async function launch(chromePath, deckHost = null) {
  const first = findChrome(chromePath);
  const asked = chromePath || process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
  const tries = asked ? [first] : [...new Set(browserCandidates().filter((p) => fs.existsSync(p)))];
  const args = ['--mute-audio', '--hide-scrollbars'];
  if (deckHost) args.push(`--ip-address-space-overrides=${deckHost}=public`);
  let problem;
  for (const executablePath of tries) {
    try {
      // Over a pipe the browser also ends when this program is killed.
      return await puppeteer.launch({ executablePath, headless: true, pipe: true, protocolTimeout: 120_000, ignoreDefaultArgs: ['--disable-popup-blocking'], args });
    } catch (err) {
      problem ??= err;
    }
  }
  const said = String(problem.message);
  if (/sandbox|running as root/i.test(said)) {
    throw fail('NO_CHROME', `The browser at ${first} refused to start because its sandbox is not available here. This happens as the root user, in containers, and on Linux systems that restrict user namespaces. Run deck2pptx as an ordinary user on a normal desktop system; it does not switch the sandbox off, because a deck may hold any script.`, problem);
  }
  const lines = said.split('\n').map((l) => l.trim()).filter((l) => l && !/^(TROUBLESHOOTING|https?:|stderr:?$|at )/i.test(l));
  throw fail('NO_CHROME', `The browser at ${first} could not be started: ${lines.slice(0, 2).join(' ').slice(0, 300)}`, problem);
}

/** Close a browser for certain: one that no longer answers is killed. */
export async function shut(browser) {
  const proc = browser.process();
  let timer;
  await Promise.race([browser.close().catch(() => {}), new Promise((r) => { timer = setTimeout(r, 10_000); })]);
  clearTimeout(timer);
  // The updater Chrome may start keeps these open for minutes, and this program with them.
  for (const pipe of proc?.stdio ?? []) pipe?.destroy();
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    process.kill(-proc.pid, 'SIGKILL');
  } catch {
    proc.kill('SIGKILL');
  }
}

/** Did the browser or its page die under the conversion? A timeout is something else: the deck is stuck and will be again. */
export function died(err) {
  let dead = false;
  for (let e = err; e; e = e.cause) {
    if (/timed out|timeout/i.test(`${e.name} ${e.message}`)) return false;
    dead ||= /^(TargetCloseError|ConnectionClosedError)$/.test(e.name)
      || /(target|session|connection|page|browser)\b.{0,30}\b(closed|crashed|disconnected)|detached frame|frame (was|got) detached/i.test(e.message);
  }
  return dead;
}

/** Names that can only mean this computer or the local network. DNS answers are checked by safeFetch. */
function isLocalName(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host)) return !isPublicAddress(host);
  return !host.includes('.') || /\.(local|localhost|internal|lan|home|corp|arpa)\.?$/.test(host);
}

/**
 * A page for an untrusted deck. Cross-origin images and fonts are fetched by Node and answered with permissive CORS
 * headers, so they can be copied into the pptx; requests to the local network, other than the deck's own origin, are
 * refused.
 * @param {object} ctx { origin: the deck's own origin, cache: Map shared by the pages of one run, pages: Map url->html }
 */
export async function openPage(browser, ctx, viewport) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  // Show the deck as designed, whatever this computer's accessibility and theme settings are.
  await page.emulateMediaFeatures([
    { name: 'prefers-reduced-motion', value: 'no-preference' },
    { name: 'prefers-color-scheme', value: 'light' },
  ]);
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  page.on('popup', (p) => p?.close().catch(() => {}));
  // A style sheet or script that never came changes the whole deck. What a script fetches for itself it can do without.
  const lost = (req) => {
    if (req.initiator()?.type === 'script') return;
    if (ctx.failed && /^(stylesheet|script)$/.test(req.resourceType()) && /^https?:/.test(req.url())) ctx.failed.add(req.url());
  };
  page.on('requestfailed', lost);
  page.on('response', (res) => {
    if (res.status() >= 400) lost(res.request());
    if (ctx.css && res.request().resourceType() === 'stylesheet' && res.ok()) {
      ctx.css.set(res.url(), res.text().catch(() => ''));
    }
  });

  // Web sockets and new windows pass request interception by, so a deck gets none, without its scripts failing.
  await page.evaluateOnNewDocument(() => {
    const dud = class extends EventTarget {
      readyState = 3;
      send() {}
      close() {}
    };
    for (const name of ['WebSocket', 'WebTransport', 'RTCPeerConnection', 'webkitRTCPeerConnection']) {
      Object.defineProperty(window, name, { value: dud, configurable: false, writable: false });
    }
    Object.defineProperty(window, 'open', { value: () => null, configurable: false, writable: false });
  });

  const guard = { loaded: false };
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    try {
      const raw = req.url();
      if (/^(data|blob|about):/i.test(raw)) return await req.continue();
      const url = new URL(raw);
      if (!/^https?:$/.test(url.protocol)) return await req.abort('accessdenied');
      const ours = ctx.pages?.get(raw);
      if (ours !== undefined) {
        return await req.respond({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          headers: { 'Content-Security-Policy': "script-src 'none'; object-src 'none'; frame-src 'none'" },
          body: ours,
        });
      }
      const mine = url.origin === ctx.origin;
      // A deck must not walk away from its own page.
      if (guard.loaded && req.isNavigationRequest() && req.frame() === page.mainFrame()) return await req.abort('aborted');
      if (mine) return await req.continue();
      if (isLocalName(url.hostname)) return await req.abort('accessdenied');
      if (req.method() === 'GET' && ['image', 'font'].includes(req.resourceType())) {
        let hit = ctx.cache.get(raw);
        if (!hit) ctx.cache.set(raw, (hit = safeFetch(raw)));
        const { status, headers, body } = await hit;
        return await req.respond({ status, headers, body });
      }
      return await req.continue();
    } catch {
      await req.abort('failed').catch(() => {});
    }
  });
  return { page, guard };
}
