/**
 * Two guarded doors between an untrusted deck and the rest of the machine:
 *
 *   serveDir   a loopback web server that hands out web files from one folder only
 *   safeFetch  a server-side GET that refuses to reach private networks
 */
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';

/** An Error with a machine-readable `.code`. */
function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

// ---------------------------------------------------------------------------
// serveDir
// ---------------------------------------------------------------------------

/**
 * The only file types a deck may load. A deck's scripts run on this origin and can also reach the internet, so
 * anything that is not a web asset (documents, archives, keys, dotfiles) stays unreadable even inside the folder.
 */
const MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', xhtml: 'application/xhtml+xml',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  map: 'application/json', json: 'application/json', wasm: 'application/wasm',
  md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg',
  glsl: 'text/plain; charset=utf-8', vert: 'text/plain; charset=utf-8', frag: 'text/plain; charset=utf-8',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', hdr: 'application/octet-stream', bin: 'application/octet-stream',
};

/** Is `file` strictly inside `root`? Both must already be real paths. */
function isInside(root, file) {
  const rel = path.relative(root, file);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/**
 * Turn a raw request target into an absolute path inside `root`, or null when it must be refused.
 * @param {string} root real path of the served folder
 * @param {string} target request line target, e.g. "/img/a.png?v=1"
 */
function resolveTarget(root, target) {
  if (!target.startsWith('/')) return null;
  let pathname = target.split(/[?#]/, 1)[0];
  try {
    pathname = decodeURIComponent(pathname); // once: a double-encoded "%252e" stays a literal, harmless file name
  } catch {
    return null;
  }
  if (/[\0\\]/.test(pathname)) return null;
  if (process.platform === 'win32' && pathname.includes(':')) return null; // drive letters, alternate data streams
  const parts = pathname.split('/').filter(Boolean);
  if (parts.some((p) => p.startsWith('.'))) return null; // "..", "." and dotfiles
  if (parts.length === 0 || pathname.endsWith('/')) parts.push('index.html');
  return path.join(root, ...parts);
}

/**
 * Serve one folder, read-only, on 127.0.0.1 and a random port.
 * @param {string} dir
 * @returns {Promise<{url: string, close: () => Promise<void>}>} `url` has no trailing slash
 */
export async function serveDir(dir) {
  const root = await fs.realpath(dir);
  if (!(await fs.stat(root)).isDirectory()) throw fail('NOT_A_FOLDER', `Not a folder: ${dir}`);
  let host = '';

  const server = http.createServer(async (req, res) => {
    const refuse = (status, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'text/plain', Connection: 'close', ...headers });
      res.end(http.STATUS_CODES[status]);
    };
    let handle;
    try {
      // A page that re-points its own DNS name at 127.0.0.1 still sends its own name here.
      if (req.headers.host !== host) return refuse(403);
      if (req.method !== 'GET') return refuse(405, { Allow: 'GET' });

      const wanted = resolveTarget(root, req.url);
      if (!wanted) return refuse(403);
      const real = await fs.realpath(wanted); // follows every symlink on the way
      const type = MIME[path.extname(real).slice(1).toLowerCase()];
      const hidden = path.relative(root, real).split(path.sep).some((p) => p.startsWith('.'));
      if (!isInside(root, real) || hidden || !type) return refuse(403);
      if (!(await fs.stat(real)).isFile()) return refuse(404); // before open(): opening a FIFO would hang

      handle = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const { size } = await handle.stat();
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': size,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        // Requests made by workers pass the browser's request interception by, and this page counts as local, so a
        // worker could reach every service on this computer.
        'Content-Security-Policy': "worker-src 'none'; sandbox allow-scripts allow-same-origin allow-forms",
      });
      const stream = handle.createReadStream({ end: Math.max(size - 1, 0) });
      handle = undefined; // the stream closes it now
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (err) {
      await handle?.close().catch(() => {});
      if (res.headersSent) res.destroy();
      else refuse(['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(err.code) ? 404 : 403);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  host = `127.0.0.1:${server.address().port}`;

  let closing;
  return {
    url: `http://${host}`,
    close: () => (closing ??= new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    })),
  };
}

// ---------------------------------------------------------------------------
// safeFetch
// ---------------------------------------------------------------------------

const MAX_REDIRECTS = 5;
const MAX_BYTES = 32 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

const PRIVATE_V4 = new net.BlockList();
for (const [addr, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ['168.63.129.16', 32], // looks public, but is the host of an Azure machine
]) PRIVATE_V4.addSubnet(addr, bits, 'ipv4');

const PUBLIC_V6 = new net.BlockList();
PUBLIC_V6.addSubnet('2000::', 3, 'ipv6');
const SPECIAL_V6 = new net.BlockList();
for (const [addr, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  SPECIAL_V6.addSubnet(addr, bits, 'ipv6');
}
const NAT64 = new net.BlockList();
NAT64.addSubnet('64:ff9b::', 96, 'ipv6');

const FAKE_IP = new net.BlockList();
FAKE_IP.addSubnet('198.18.0.0', 15, 'ipv4');

/** The IPv4 address in the last 32 bits of an IPv6 address. */
function lastV4(v6) {
  const tail = new URL(`http://[${v6}]/`).hostname.slice(1, -1).split(':').slice(-2); // canonical hex form
  const [hi, lo] = tail.map((h) => parseInt(h || '0', 16));
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

/** True only for addresses on the public internet. */
export function isPublicAddress(address) {
  if (net.isIPv4(address)) return !PRIVATE_V4.check(address, 'ipv4');
  if (!net.isIPv6(address) || address.includes('%')) return false;
  if (NAT64.check(address, 'ipv6')) return isPublicAddress(lastV4(address));
  return PUBLIC_V6.check(address, 'ipv6') && !SPECIAL_V6.check(address, 'ipv6');
}

/** Is this one of the computer's own addresses, or (IPv6, where home networks use public addresses) next door? */
function isOwnAddress(address, interfaces = os.networkInterfaces()) {
  const family = net.isIPv4(address) ? 'ipv4' : 'ipv6';
  const own = new net.BlockList();
  for (const i of Object.values(interfaces).flat()) {
    if (i.family.toLowerCase() !== family) continue;
    own.addSubnet(i.address.split('%')[0], family === 'ipv4' ? 32 : Math.max(64, Number(i.cidr?.split('/')[1]) || 128), family);
  }
  return own.check(address, family);
}

/**
 * Resolve a host and insist that every address it has is public.
 * @returns {Promise<string>} the address to connect to; connecting to it directly leaves no room for a second,
 *   different DNS answer
 */
async function resolvePublic({ hostname, port }, lookup) {
  const literal = hostname.replace(/^\[|\]$/g, '');
  const blocked = () => fail('BLOCKED', `Refused: ${hostname} is not on the public internet`);
  if (net.isIP(literal)) {
    if (!isPublicAddress(literal) || isOwnAddress(literal)) throw blocked();
    return literal;
  }
  const found = await lookup(hostname);
  // Proxy tools (Clash, Surge, sing-box ...) answer every DNS query with a placeholder in 198.18.0.0/15 and route the
  // connection by name. That range is never a real host, so it is accepted as a DNS answer, not as a literal. Where the
  // name really leads cannot be seen from here, so only the ordinary web ports are: no poking at services in odd places.
  const ok = (a) => (isPublicAddress(a) && !isOwnAddress(a)) || (net.isIPv4(a) && FAKE_IP.check(a, 'ipv4') && ['', '80', '443'].includes(port));
  if (found.length === 0 || !found.every(ok)) throw blocked();
  return found[0];
}

const DECODERS = {
  gzip: zlib.createGunzip, 'x-gzip': zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress,
};

/** One GET, no redirect handling. Resolves with the response once headers are in. */
function request(url, address, dial, signal) {
  const secure = url.protocol === 'https:';
  const name = url.hostname.replace(/^\[|\]$/g, '');
  return new Promise((resolve, reject) => {
    (secure ? https : http).get({
      ...dial(address, Number(url.port) || (secure ? 443 : 80)),
      path: url.pathname + url.search,
      servername: secure && !net.isIP(name) ? name : undefined,
      agent: false,
      signal,
      // The full list: no cookies, no referrer, nothing copied from the page.
      headers: {
        Host: url.host,
        'User-Agent': 'Mozilla/5.0 (compatible; deck2pptx)',
        Accept: 'image/png,image/jpeg,image/webp,image/svg+xml,image/*;q=0.9,font/*,*/*;q=0.5',
        'Accept-Encoding': 'identity',
      },
    }, resolve).on('error', reject);
  });
}

/** Read a (possibly compressed) body, giving up past `maxBytes` of decoded data. */
async function readBody(res, maxBytes) {
  const encoding = (res.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  let stream = res;
  if (DECODERS[encoding]) {
    stream = DECODERS[encoding]();
    res.on('error', (err) => stream.destroy(err));
    res.pipe(stream);
  } else if (encoding !== 'identity' && encoding !== '') {
    throw fail('FETCH_FAILED', `Unsupported content encoding: ${encoding}`);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > maxBytes) throw fail('TOO_LARGE', `Larger than ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Build a safeFetch. The options exist for tests; the exported `safeFetch` uses the defaults.
 * @param {object} [o]
 * @param {(host: string) => Promise<string[]>} [o.lookup] DNS
 * @param {(address: string, port: number) => {host: string, port: number}} [o.dial] where to really connect, applied
 *   after the address has been checked
 * @param {number} [o.maxBytes]
 * @param {number} [o.timeoutMs] for the whole fetch, redirects included
 */
export function createSafeFetch({
  lookup = async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address),
  dial = (host, port) => ({ host, port }),
  maxBytes = MAX_BYTES,
  timeoutMs = TIMEOUT_MS,
} = {}) {
  /**
   * GET a public http(s) URL. Every redirect is checked again from scratch.
   * Rejects with .code BLOCKED, TOO_LARGE, TIMEOUT or FETCH_FAILED.
   * @param {string} input
   * @returns {Promise<{status: number, headers: Record<string, string>, body: Buffer}>} headers are ready to hand to
   *   the page: content type and permissive CORS, nothing else (so no Set-Cookie)
   */
  return async function safeFetch(input) {
    let timer;
    const abort = new AbortController();
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(fail('TIMEOUT', `No complete answer within ${timeoutMs} ms`));
      }, timeoutMs);
    });

    const run = async () => {
      let url = new URL(input);
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          throw fail('BLOCKED', `Refused: ${url.protocol} is not http or https`);
        }
        if (url.username || url.password) throw fail('BLOCKED', 'Refused: the address contains a user name or password');
        const address = await resolvePublic(url, lookup);
        if (abort.signal.aborted) throw fail('TIMEOUT', 'Timed out');
        const res = await request(url, address, dial, abort.signal);
        try {
          const location = res.headers.location;
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && location) {
            url = new URL(location, url);
            continue;
          }
          const body = await readBody(res, maxBytes);
          return {
            status: res.statusCode,
            headers: {
              'content-type': res.headers['content-type'] ?? 'application/octet-stream',
              'access-control-allow-origin': '*',
              'cross-origin-resource-policy': 'cross-origin',
            },
            body,
          };
        } finally {
          res.destroy();
        }
      }
      throw fail('FETCH_FAILED', `More than ${MAX_REDIRECTS} redirects`);
    };

    try {
      return await Promise.race([run(), timeout]);
    } catch (err) {
      if (['BLOCKED', 'TOO_LARGE', 'TIMEOUT', 'FETCH_FAILED'].includes(err.code)) throw err;
      throw fail('FETCH_FAILED', `Could not fetch: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** @type {(url: string) => Promise<{status: number, headers: Record<string, string>, body: Buffer}>} */
export const safeFetch = createSafeFetch();
