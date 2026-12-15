'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const { isRenderableImage, firstRenderableImage, _cache } = require('../src/lib/image_check');

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await fn(base); } finally { await new Promise((resolve) => server.close(resolve)); }
}

test('image PNG servie en HEAD → affichable', async () => {
  _cache.clear();
  await withServer((req, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(); }, async (base) => {
    assert.equal(await isRenderableImage(base + '/a.png'), true);
  });
});

test('HEAD refusé (405) → repli GET avec Range (206)', async () => {
  _cache.clear();
  const methods = [];
  await withServer((req, res) => {
    methods.push(req.method + ':' + (req.headers.range || ''));
    if (req.method === 'HEAD') { res.writeHead(405); return res.end(); }
    res.writeHead(206, { 'content-type': 'image/webp' }); res.end('x');
  }, async (base) => {
    assert.equal(await isRenderableImage(base + '/b'), true);
  });
  assert.deepEqual(methods, ['HEAD:', 'GET:bytes=0-0']);
});

test('404, SVG servi, HTML d\'erreur CDN → refusés', async () => {
  _cache.clear();
  await withServer((req, res) => {
    if (req.url === '/404') { res.writeHead(404, { 'content-type': 'image/png' }); return res.end(); }
    if (req.url === '/svg') { res.writeHead(200, { 'content-type': 'image/svg+xml' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>');
  }, async (base) => {
    for (const p of ['/404', '/svg', '/html']) assert.equal(await isRenderableImage(base + p), false, p);
  });
});

test('erreur réseau transitoire : non mise en cache, réessayée au prochain appel', async () => {
  _cache.clear();
  let fail = true;
  await withServer((req, res) => {
    if (fail) { req.socket.destroy(); return; }
    res.writeHead(200, { 'content-type': 'image/jpeg' }); res.end();
  }, async (base) => {
    const url = base + '/flaky.jpg';
    assert.equal(await isRenderableImage(url, { timeout: 2000 }), false);
    assert.equal(_cache.has(url), false, 'échec transitoire non mémorisé');
    fail = false;
    assert.equal(await isRenderableImage(url, { timeout: 2000 }), true);
    assert.equal(_cache.get(url), true);
  });
});

test('firstRenderableImage : ordre conservé, doublons et invalides ignorés', async () => {
  _cache.clear();
  const hits = [];
  await withServer((req, res) => {
    hits.push(req.url);
    const t = req.url.startsWith('/ok') ? 'image/gif' : 'text/plain';
    res.writeHead(200, { 'content-type': t }); res.end();
  }, async (base) => {
    const got = await firstRenderableImage([null, '', 'ftp://x', base + '/x.svg', base + '/no', base + '/no', base + '/ok1', base + '/ok2']);
    assert.equal(got, base + '/ok1');
  });
  assert.ok(!hits.includes('/ok2'), 's\'arrête à la première image valide');
  assert.ok(!hits.includes('/x.svg'), 'extension SVG rejetée sans requête');
});
