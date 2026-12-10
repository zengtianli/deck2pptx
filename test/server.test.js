import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createSafeFetch, isPublicAddress, safeFetch, serveDir } from '../src/server.js';

// ---- serveDir --------------------------------------------------------------

/** deck/ is served; outside/ sits next to it and must stay unreachable. */
async function sandbox(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'deck2pptx-server-'));
  const deck = path.join(base, 'deck');
  const outside = path.join(base, 'outside');
  await fs.mkdir(path.join(deck, 'img'), { recursive: true });
  await fs.mkdir(path.join(deck, '.git'));
  await fs.mkdir(outside);
  await fs.mkdir(path.join(base, 'deck-evil'));
  await fs.writeFile(path.join(deck, 'index.html'), '<p>index</p>');
  await fs.writeFile(path.join(deck, 'my deck 中文.html'), '<p>named</p>');
  await fs.writeFile(path.join(deck, 'img', 'a.png'), 'PNG');
  await fs.writeFile(path.join(deck, 'empty.css'), '');
  await fs.writeFile(path.join(deck, 'private.pdf'), 'SECRET');
  await fs.writeFile(path.join(deck, '.env'), 'SECRET');
  await fs.writeFile(path.join(deck, '.git', 'config.json'), 'SECRET');
  await fs.writeFile(path.join(outside, 'secret.html'), 'SECRET');
  await fs.writeFile(path.join(base, 'deck-evil', 'secret.html'), 'SECRET');
  const server = await serveDir(deck);
  t.after(async () => {
    await server.close();
    await fs.rm(base, { recursive: true, force: true });
  });
  return { base, deck, outside, server, port: Number(new URL(server.url).port) };
}

/** Raw request: the path goes out exactly as written (fetch() would tidy "../" away). */
function raw(port, target, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('serveDir serves files inside the folder', async (t) => {
  const { server, port } = await sandbox(t);
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal((await raw(port, '/')).body, '<p>index</p>');
  const named = await raw(port, '/' + encodeURIComponent('my deck 中文.html') + '?x=../../etc#y');
  assert.equal(named.status, 200);
  assert.match(named.headers['content-type'], /text\/html/);
  const png = await raw(port, '/img/a.png');
  assert.equal(png.headers['content-type'], 'image/png');
  assert.equal(png.body, 'PNG');
  const empty = await raw(port, '/empty.css');
  assert.equal(empty.status, 200);
  assert.equal(empty.body, '');
});

test('serveDir refuses traversal, plain and encoded', async (t) => {
  const { base, port } = await sandbox(t);
  const targets = [
    '/../outside/secret.html', '/img/../../outside/secret.html', '/%2e%2e/outside/secret.html',
    '/%2E%2E%2Foutside%2Fsecret.html', '/..%2foutside%2fsecret.html', '/%252e%252e/outside/secret.html',
    '/..\\outside\\secret.html', '/..%5coutside%5csecret.html', '/../deck-evil/secret.html', '/%c0%ae%c0%ae/outside/secret.html',
    '//outside/secret.html', '/' + path.join(base, 'outside', 'secret.html'), '/%00', '/index.html%00.png',
    'http://127.0.0.1/../outside/secret.html', '/....//outside/secret.html', '/%zz',
  ];
  for (const target of targets) {
    const res = await raw(port, target);
    assert.ok([400, 403, 404].includes(res.status), `${target} -> ${res.status}`);
    assert.ok(!res.body.includes('SECRET'), target);
  }
});

test('serveDir refuses symlinks that leave the folder, allows those that stay', { skip: process.platform === 'win32' }, async (t) => {
  const { deck, outside, port } = await sandbox(t);
  await fs.symlink(path.join(outside, 'secret.html'), path.join(deck, 'link.html'));
  await fs.symlink(outside, path.join(deck, 'linkdir'));
  await fs.symlink('link.html', path.join(deck, 'chain.html'));
  await fs.symlink(path.join(deck, '.git', 'config.json'), path.join(deck, 'config.json'));
  await fs.symlink(path.join(deck, 'private.pdf'), path.join(deck, 'pdf.html'));
  await fs.symlink(path.join(deck, 'img', 'a.png'), path.join(deck, 'ok.png'));
  for (const target of ['/link.html', '/linkdir/secret.html', '/chain.html', '/config.json', '/pdf.html']) {
    const res = await raw(port, target);
    assert.equal(res.status, 403, target);
    assert.ok(!res.body.includes('SECRET'));
  }
  assert.equal((await raw(port, '/ok.png')).body, 'PNG');
});

test('serveDir works when the folder itself is reached through a symlink', { skip: process.platform === 'win32' }, async (t) => {
  const { base, deck } = await sandbox(t);
  await fs.symlink(deck, path.join(base, 'alias'));
  const server = await serveDir(path.join(base, 'alias'));
  t.after(() => server.close());
  assert.equal((await fetch(server.url + '/img/a.png')).status, 200);
});

test('serveDir keeps dotfiles, non-web files, folders and missing files back', async (t) => {
  const { port } = await sandbox(t);
  assert.equal((await raw(port, '/.env')).status, 403);
  assert.equal((await raw(port, '/.git/config.json')).status, 403);
  assert.equal((await raw(port, '/private.pdf')).status, 403);
  assert.ok((await raw(port, '/img')).status >= 400);
  assert.equal((await raw(port, '/img/')).status, 404);
  assert.equal((await raw(port, '/nope.png')).status, 404);
});

test('serveDir answers GET only', async (t) => {
  const { port } = await sandbox(t);
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'PATCH']) {
    const res = await raw(port, '/index.html', { method });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.allow, 'GET');
    assert.ok(!res.body.includes('index'));
  }
});

test('serveDir refuses a foreign Host header and listens on loopback only', async (t) => {
  const { port } = await sandbox(t);
  assert.equal((await raw(port, '/', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await raw(port, '/', { headers: { Host: `localhost:${port}` } })).status, 403);
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);
  if (lan) {
    await assert.rejects(new Promise((resolve, reject) => {
      const s = net.connect({ host: lan.address, port, timeout: 1000 }, () => { s.destroy(); resolve(); });
      s.on('error', reject);
      s.on('timeout', () => { s.destroy(); reject(new Error('timeout')); });
    }));
  }
});

test('serveDir close() frees the port, can be called twice, and rejects a non-folder', async (t) => {
  const { deck } = await sandbox(t);
  const server = await serveDir(deck);
  assert.equal((await fetch(server.url)).status, 200); // leaves a keep-alive connection open
  await server.close();
  await server.close();
  await assert.rejects(fetch(server.url));
  await assert.rejects(serveDir(path.join(deck, 'index.html')), { code: 'NOT_A_FOLDER' });
});

// ---- safeFetch -------------------------------------------------------------

test('isPublicAddress', () => {
  for (const a of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '64:ff9b::808:808']) {
    assert.equal(isPublicAddress(a), true, a);
  }
  for (const a of [
    '127.0.0.1', '127.9.9.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', 'fe80::1', 'fe80::1%en0', 'fc00::1', 'fd12::1',
    '::ffff:127.0.0.1', '::ffff:8.8.8.8', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::192.168.1.1',
    '2002:7f00:1::', '2001:db8::1', 'ff02::1', '', 'example.com',
  ]) assert.equal(isPublicAddress(a), false, a);
});

const PUBLIC = '93.184.216.34';

/** An "internet" on loopback: names map to addresses, and public addresses are really dialled to a local server. */
async function internet(t, handler, names = {}, options = {}) {
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req); handler(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const dialled = [];
  const get = createSafeFetch({
    lookup: async (h) => names[h] ?? [PUBLIC],
    dial: (address, port) => { dialled.push(`${address}:${port}`); return { host: '127.0.0.1', port: server.address().port }; },
    ...options,
  });
  return { get, hits, dialled };
}

test('safeFetch refuses private targets, in every spelling', async () => {
  for (const url of [
    'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://017700000001/', 'http://0/',
    'http://10.0.0.1/', 'http://192.168.1.1/', 'http://172.16.0.1/', 'http://169.254.169.254/latest/meta-data/',
    'http://198.18.0.1/', 'http://[::1]/', 'http://[::]/', 'http://[fe80::1]/', 'http://[fd00::1]/',
    'http://[::ffff:127.0.0.1]/', 'http://[::ffff:a00:1]/', 'http://[64:ff9b::7f00:1]/', 'http://127。0。0。1/',
    'http://user:pw@example.com/', 'file:///etc/passwd', 'ftp://example.com/a', 'data:text/plain,hi', 'gopher://example.com/',
  ]) await assert.rejects(safeFetch(url), { code: 'BLOCKED' }, url);
  await assert.rejects(safeFetch('not a url'), { code: 'FETCH_FAILED' });
});

test('safeFetch refuses localhost through the real resolver', async () => {
  await assert.rejects(safeFetch('http://localhost/'), { code: 'BLOCKED' });
});

test('safeFetch refuses names that resolve to private addresses, before connecting', async (t) => {
  const { get, hits } = await internet(t, (req, res) => res.end('SECRET'), {
    'loop.test': ['127.0.0.1'], 'lan.test': ['192.168.0.10'], 'meta.test': ['169.254.169.254'], 'six.test': ['::1'],
    'mapped.test': ['::ffff:10.0.0.1'], 'mixed.test': [PUBLIC, '10.0.0.1'], 'none.test': [],
  });
  for (const name of ['loop', 'lan', 'meta', 'six', 'mapped', 'mixed', 'none']) {
    await assert.rejects(get(`http://${name}.test/a.png`), { code: 'BLOCKED' }, name);
  }
  assert.equal(hits.length, 0);
});

test('safeFetch connects to the address it checked, so DNS cannot answer differently the second time', async (t) => {
  let calls = 0;
  const { get, dialled } = await internet(t, (req, res) => res.end('ok'), {}, {
    lookup: async () => (calls++ === 0 ? [PUBLIC] : ['127.0.0.1']),
  });
  assert.equal((await get('http://rebind.test:8080/')).status, 200);
  assert.equal(calls, 1);
  assert.deepEqual(dialled, [`${PUBLIC}:8080`]);
});

test('safeFetch checks every redirect', async (t) => {
  const { get, hits } = await internet(t, (req, res) => {
    const to = new URL(req.url, 'http://x').searchParams.get('to');
    if (to) res.writeHead(302, { Location: to }).end();
    else res.end('reached ' + req.headers.host);
  }, { 'lan.test': ['192.168.0.10'] });
  const via = (to) => `http://cdn.test/?to=${encodeURIComponent(to)}`;
  for (const to of ['http://127.0.0.1/', 'http://[::1]:22/', 'http://lan.test/', 'file:///etc/passwd', '//169.254.169.254/x', 'http://u:p@cdn.test/']) {
    const before = hits.length;
    await assert.rejects(get(via(to)), { code: 'BLOCKED' }, to);
    assert.equal(hits.length, before + 1, `${to} was contacted`);
  }
  await assert.rejects(get(via(via('http://127.0.0.1/'))), { code: 'BLOCKED' });
  assert.equal((await get(via('http://other.test/pic.png'))).body.toString(), 'reached other.test');
  assert.equal((await get(via('/relative.png'))).body.toString(), 'reached cdn.test');
});

test('safeFetch gives up on a redirect loop', async (t) => {
  const { get, hits } = await internet(t, (req, res) => res.writeHead(301, { Location: '/again' }).end());
  await assert.rejects(get('http://cdn.test/'), { code: 'FETCH_FAILED' });
  assert.equal(hits.length, 6);
});

test('safeFetch sends no cookies and passes none back', async (t) => {
  const { get, hits } = await internet(t, (req, res) => {
    if (req.url === '/') return res.writeHead(302, { Location: '/pic', 'Set-Cookie': 'a=1' }).end();
    res.writeHead(200, { 'Content-Type': 'image/png', 'Set-Cookie': 'b=2', 'X-Other': '1' }).end('PNG');
  });
  const res = await get('http://cdn.test/');
  assert.deepEqual(Object.keys(res.headers).sort(), ['access-control-allow-origin', 'content-type', 'cross-origin-resource-policy']);
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.equal(res.headers['content-type'], 'image/png');
  assert.equal(res.body.toString(), 'PNG');
  for (const req of hits) {
    assert.equal(req.method, 'GET');
    for (const h of ['cookie', 'referer', 'authorization', 'origin']) assert.equal(req.headers[h], undefined);
  }
});

test('safeFetch decodes compressed bodies and passes status codes through', async (t) => {
  const { get } = await internet(t, (req, res) => {
    if (req.url === '/gz') return res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(zlib.gzipSync('<svg/>'));
    res.writeHead(404).end('no');
  });
  assert.equal((await get('http://cdn.test/gz')).body.toString(), '<svg/>');
  assert.equal((await get('http://cdn.test/missing')).status, 404);
});

test('safeFetch limits size, also after decompression', async (t) => {
  const { get } = await internet(t, (req, res) => {
    if (req.url === '/bomb') res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(zlib.gzipSync(Buffer.alloc(100_000)));
    else res.end(Buffer.alloc(5000));
  }, {}, { maxBytes: 1000 });
  await assert.rejects(get('http://cdn.test/big'), { code: 'TOO_LARGE' });
  await assert.rejects(get('http://cdn.test/bomb'), { code: 'TOO_LARGE' });
});

test('safeFetch limits time, for a silent server and for a slow drip', async (t) => {
  const { get } = await internet(t, (req, res) => {
    if (req.url !== '/drip') return;
    const timer = setInterval(() => res.write('x'), 20);
    res.on('close', () => clearInterval(timer));
  }, {}, { timeoutMs: 200 });
  await assert.rejects(get('http://cdn.test/silent'), { code: 'TIMEOUT' });
  await assert.rejects(get('http://cdn.test/drip'), { code: 'TIMEOUT' });
});

test('safeFetch accepts a proxy placeholder address from DNS, not as a literal', async (t) => {
  const { get } = await internet(t, (req, res) => res.end('ok'), { 'cdn.test': ['198.18.0.147'] });
  assert.equal((await get('http://cdn.test/')).status, 200);
  await assert.rejects(get('http://198.18.0.147/'), { code: 'BLOCKED' });
});

test('behind a proxy that answers DNS with placeholders, only the ordinary web ports are tried', async () => {
  let dialled = 0;
  const get = createSafeFetch({
    lookup: async () => ['198.18.0.9'],
    dial: () => { dialled++; return { host: '127.0.0.1', port: 1 }; },
  });
  await assert.rejects(get('http://localtest.example:8080/'), { code: 'BLOCKED' });
  assert.equal(dialled, 0);
  await assert.rejects(get('http://images.example/'), { code: 'FETCH_FAILED' });
  assert.equal(dialled, 1);
});

test("this computer's own addresses are refused, public-looking ones too", async () => {
  for (const { address } of Object.values(os.networkInterfaces()).flat()) {
    const get = createSafeFetch({ lookup: async () => [address.split('%')[0]], dial: () => { throw new Error('dialled'); } });
    if (address.startsWith('198.18.') || address.startsWith('198.19.')) continue;
    await assert.rejects(get('http://me.example/'), { code: 'BLOCKED' }, address);
  }
  await assert.rejects(safeFetch('http://168.63.129.16/'), { code: 'BLOCKED' });
});

test('pages from the local server get no workers', async (t) => {
  const { port } = await sandbox(t);
  const policy = (await raw(port, '/')).headers['content-security-policy'];
  assert.match(policy, /worker-src 'none'/);
  assert.match(policy, /sandbox (?!.*allow-popups)/, 'no new windows, which would pass request interception by');
});
