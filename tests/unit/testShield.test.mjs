// The test shield (tools/test-shield): local tests can never read or write the production Firestore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createMeter, restReads, createFrameDecoder, channelRequestMessages } from '../../tools/test-shield/meter.mjs';
import { createShield, startShield, ensureCert, FIRESTORE_HOST } from '../../tools/test-shield/shield.mjs';
import { chromeHostRules, assertShielded, webkitProxy, requireShield, BLOCKED_BACKENDS } from '../../tools/test-shield/guard.mjs';
import { fixtureDocs, encodeValue, DEFAULT_FIXTURE } from '../../tools/test-shield/seed.mjs';
import { readFileSync } from 'node:fs';

const HERE = dirname(fileURLToPath(import.meta.url));
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const close = (srv) => new Promise((r) => srv.close(() => r()));

// ---------------------------------------------------------------- meter (what Firestore would bill)
test('meter: document GET = 1 read, also a missing document; list / runQuery = docs returned, at least 1', () => {
  assert.equal(restReads('GET', '/v1/projects/p/databases/(default)/documents/products/a?key=k', 200, '', '{}').reads, 1);
  assert.equal(restReads('GET', '/v1/projects/p/databases/(default)/documents/products/a', 404, '', '{}').reads, 1);
  assert.equal(restReads('GET', '/v1/projects/p/databases/(default)/documents/products?pageSize=300', 200, '', JSON.stringify({ documents: [{}, {}, {}] })).reads, 3);
  assert.equal(restReads('GET', '/v1/projects/p/databases/(default)/documents/products?pageSize=300', 200, '', '{}').reads, 1);
  assert.equal(restReads('POST', '/v1/projects/p/databases/(default)/documents:runQuery', 200, JSON.stringify({ structuredQuery: { from: [{ collectionId: 'reviews' }] } }), JSON.stringify([{ readTime: 'x' }])).reads, 1);
  assert.equal(restReads('POST', '/v1/projects/p/databases/(default)/documents:runQuery', 200, '{}', JSON.stringify([{ document: {} }, { document: {} }])).reads, 2);
  assert.equal(restReads('POST', '/v1/projects/p/databases/(default)/documents:batchGet', 200, '{}', JSON.stringify([{ found: {} }, { missing: 'x' }])).reads, 2);
  assert.equal(restReads('POST', '/v1/projects/p/databases/(default)/documents:commit', 200, JSON.stringify({ writes: [{}, {}] }), '{}').writes, 2);
  assert.equal(restReads('GET', '/v1/projects/p/databases/(default)/documents/products', 403, '', '{}'), null);
});

test('meter: WebChannel listener = 1 read per delivered document; a target CURRENT with no document = 1 read', () => {
  const m = createMeter();
  m.channelRequest('/Listen/channel?VER=8', 'count=1&ofs=0&req0___data__=' + encodeURIComponent(JSON.stringify({ addTarget: { targetId: 2, documents: { documents: ['projects/p/databases/(default)/documents/offerTimer/config'] } } })));
  m.channelRequest('/Listen/channel?VER=8', 'count=1&ofs=1&req0___data__=' + encodeURIComponent(JSON.stringify({ addTarget: { targetId: 4, query: { structuredQuery: { from: [{ collectionId: 'reviews' }] } } } })));
  const feed = createFrameDecoder((f) => m.channelFrames('/Listen/channel?TYPE=xmlhttp', f));
  const frame = (o) => { const s = JSON.stringify(o); return `${s.length}\n${s}`; };
  feed(frame([[0, ['c', 'SID1', '', 8]]]));
  const doc = { documentChange: { document: { name: 'projects/p/databases/(default)/documents/reviews/r1', fields: { t: { stringValue: 'نص' } } }, targetIds: [4] } };
  const all = frame([[1, [doc]], [2, [{ targetChange: { targetChangeType: 'CURRENT', targetIds: [2, 4] } }]]]);
  feed(all.slice(0, 7)); feed(all.slice(7)); // split across chunks
  assert.deepEqual(m.state().reads, 2); // 1 review + the empty offerTimer target
  feed(frame([[3, [{ targetChange: { targetChangeType: 'CURRENT', targetIds: [2, 4] } }]]]));
  assert.equal(m.state().reads, 2, 'a target is charged once');
});

test('meter: Write channel requests count writes; request messages are parsed from the form body', () => {
  const m = createMeter();
  const body = 'count=1&ofs=0&req0___data__=' + encodeURIComponent(JSON.stringify({ writes: [{ update: { name: 'x/orders/1' } }, { delete: 'x/y' }] }));
  assert.equal(channelRequestMessages(body).length, 1);
  m.channelRequest('/Write/channel?SID=S', body);
  assert.equal(m.state().writes, 2);
});

// ---------------------------------------------------------------- guard (browser side)
test('guard: Chrome resolves Firestore / Cloudinary to the shield and every other store backend to NOT FOUND', () => {
  const r = chromeHostRules({ host: '127.0.0.1', tls: 9443, extra: ['MAP dairsharaf.com:443 127.0.0.1:8443'] });
  assert.match(r, /^MAP dairsharaf\.com:443 127\.0\.0\.1:8443, /);
  assert.match(r, /MAP firestore\.googleapis\.com:443 127\.0\.0\.1:9443/);
  assert.match(r, /MAP res\.cloudinary\.com:443 127\.0\.0\.1:9443/);
  for (const h of ['identitytoolkit.googleapis.com', 'securetoken.googleapis.com', '*.firebaseio.com', '*.workers.dev', 'api.telegram.org', 'graph.facebook.com']) {
    assert.ok(r.includes(`MAP ${h} ~NOTFOUND`), h);
  }
  assert.ok(BLOCKED_BACKENDS.length >= 10);
});

test('guard: a Firestore / Cloudinary answer without the shield header, or from a non-local address, stops the run', () => {
  assert.doesNotThrow(() => assertShielded('https://firestore.googleapis.com/v1/x', { 'x-prod-shield': 'emulator' }, '127.0.0.1'));
  assert.doesNotThrow(() => assertShielded('https://res.cloudinary.com/a.jpg', { 'X-Prod-Shield': 'cache' }, '172.20.160.1'));
  assert.throws(() => assertShielded('https://firestore.googleapis.com/v1/x', {}, '142.250.1.1'), /WITHOUT the local shield/);
  assert.throws(() => assertShielded('https://firestore.googleapis.com/v1/x', { 'x-prod-shield': 'emulator' }, '142.250.1.1'), /not the local shield/);
  // the order Worker: a tool's own fake has no remote address; a real answer does
  assert.doesNotThrow(() => assertShielded('https://anta-order-v2.x.workers.dev/wheel/public', {}, ''));
  assert.throws(() => assertShielded('https://anta-order-v2.x.workers.dev/wheel/public', {}, '104.21.1.1'), /PRODUCTION CONTACT/);
  assert.throws(() => assertShielded('https://identitytoolkit.googleapis.com/v1/accounts', {}, '142.250.1.1'), /PRODUCTION CONTACT/);
  assert.doesNotThrow(() => assertShielded('https://fonts.gstatic.com/x.woff2', {}, '142.250.1.1'), 'third-party static files are not store backends');
});

test('guard: WebKit gets the shield as its ONLY proxy; backends can never be put on the bypass list', () => {
  const p = webkitProxy({ bypass: ['dairsharaf.com', 'firestore.googleapis.com', 'res.cloudinary.com', 'x.workers.dev', 'identitytoolkit.googleapis.com', 'fonts.gstatic.com'] });
  assert.match(p.server, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(p.bypass, 'dairsharaf.com,fonts.gstatic.com');
});

test('guard: no shield running -> the tool is refused before any browser starts', async () => {
  const prev = process.env.SHIELD_CTL_PORT;
  const tmp = http.createServer(); const free = await listen(tmp); await close(tmp); // a port, then closed: nothing listens
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `import { requireShield } from ${JSON.stringify(new URL('../../tools/test-shield/guard.mjs', import.meta.url).href)}; await requireShield();`],
    { env: { ...process.env, SHIELD_CTL_PORT: String(free) }, encoding: 'utf8', timeout: 20000 });
  assert.equal(child.status, 3, child.stderr);
  assert.match(child.stderr, /REFUSED: the test shield is not running/);
  if (prev) process.env.SHIELD_CTL_PORT = prev;
});

test('guard: the tool process itself is jailed — a direct fetch to the production Firestore is blocked before any packet', () => {
  const guard = new URL('../../tools/test-shield/guard.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `import { jailProcess } from ${JSON.stringify(guard)}; jailProcess();
    try { await fetch('https://firestore.googleapis.com/v1/projects/antastore1-82b50/databases/(default)/documents/products'); console.log('REACHED'); }
    catch (e) { console.log('BLOCKED', String(e.cause?.code || e.code || e.message)); }`], { encoding: 'utf8', timeout: 20000 });
  assert.match(child.stdout, /BLOCKED/, child.stdout + child.stderr);
  assert.doesNotMatch(child.stdout, /REACHED/);
});

// ---------------------------------------------------------------- shield (server side)
test('shield: refuses any emulator address that is not 127.0.0.1 (never a cloud Firestore)', () => {
  for (const e of ['firestore.googleapis.com:443', '10.0.0.5:8080', 'localhost:8080', '']) assert.throws(() => createShield({ emulator: e }), /127\.0\.0\.1/);
});

test('shield: refuses to start when the emulator is down or holds no products', async () => {
  const tmp = http.createServer(); const port = await listen(tmp); await close(tmp); // a port nothing listens on
  await assert.rejects(startShield({ emulator: `127.0.0.1:${port}`, listen: ['127.0.0.1'], tls: 0, proxy: 0, ctl: 0, http: 0 }), /not available/);
  const empty = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(req.url === '/' ? 'Ok' : '{}'); });
  const ep = await listen(empty);
  await assert.rejects(startShield({ emulator: `127.0.0.1:${ep}`, listen: ['127.0.0.1'], tls: 0, proxy: 0, ctl: 0, http: 0 }), /no products/);
  await close(empty);
});

test('shield: Firestore over TLS -> the local emulator only (header + meter); unknown hosts and CONNECT targets refused', async () => {
  const seen = [];
  const emu = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url.includes('/documents/products?')) return res.end(JSON.stringify({ documents: [{ name: 'a' }, { name: 'b' }] }));
    res.end('{}');
  });
  const emuPort = await listen(emu);
  const s = createShield({ emulator: `127.0.0.1:${emuPort}`, cache: join(HERE, '.no-cache') });
  const tls = https.createServer(ensureCert(), s.tlsHandler); const tlsPort = await listen(tls);
  const proxy = http.createServer(); proxy.on('connect', s.onConnect(tlsPort)); const proxyPort = await listen(proxy);
  const get = (host, path) => new Promise((ok, bad) => {
    const r = https.request({ host: '127.0.0.1', port: tlsPort, servername: host, path, headers: { host }, rejectUnauthorized: false }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', bad); r.end();
  });
  const a = await get(FIRESTORE_HOST, '/v1/projects/antastore1-82b50/databases/(default)/documents/products?pageSize=300&key=K');
  assert.equal(a.status, 200);
  assert.equal(a.headers['x-prod-shield'], 'emulator');
  assert.equal(s.meter.state().reads, 2);
  assert.deepEqual(seen, ['GET /v1/projects/antastore1-82b50/databases/(default)/documents/products?pageSize=300&key=K']);
  const evil = await get('identitytoolkit.googleapis.com', '/v1/accounts:lookup');
  assert.equal(evil.status, 421);
  assert.equal(s.violations[0].kind, 'unexpected-host');
  const connect = (target) => new Promise((ok) => {
    const sock = net.connect(proxyPort, '127.0.0.1', () => sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    sock.once('data', (d) => { ok(String(d).split('\r\n')[0]); sock.destroy(); });
  });
  assert.match(await connect('securetoken.googleapis.com:443'), /403/);
  assert.match(await connect('firestore.googleapis.com:80'), /403/);
  assert.match(await connect('firestore.googleapis.com:443'), /200 Connection Established/);
  assert.ok(s.violations.some((v) => v.kind === 'proxy-refused'));
  await Promise.all([close(tls), close(proxy), close(emu)]);
});

test('shield: a photo missing from the local cache is NOT fetched from Cloudinary unless filling was switched on', async () => {
  const s = createShield({ emulator: '127.0.0.1:10', cache: join(HERE, '.no-cache-' + Date.now()) });
  const prev = process.env.SHIELD_CLOUDINARY_FILL; process.env.SHIELD_CLOUDINARY_FILL = '0';
  const res = { code: 0, headers: null, writeHead(c, h) { this.code = c; this.headers = h; }, end() {} };
  await new Promise((r) => { s.tlsHandler({ method: 'GET', url: '/x/image/upload/a.jpg', headers: { host: 'res.cloudinary.com' } }, { ...res, end() { res.code = this.code; r(); } }); });
  assert.equal(res.code, 404);
  assert.equal(s.violations[0].kind, 'cloudinary-cache-miss');
  assert.equal(s.fills.length, 0);
  process.env.SHIELD_CLOUDINARY_FILL = prev;
});

// ---------------------------------------------------------------- seed data
test('seed: the fixture is the public catalogue (139 products incl. the 4 ad products), encoded as Firestore values', () => {
  const docs = fixtureDocs(JSON.parse(readFileSync(DEFAULT_FIXTURE, 'utf8')));
  assert.equal(docs.length, 139);
  for (const id of ['p-1785176944966-597', 'p-1789312431399-268', 'p-1773712578243-60', 'p-1785176194455-978']) assert.ok(docs.some((d) => d.id === id), id);
  assert.deepEqual(encodeValue({ a: 1, b: 1.5, c: 'x', d: [true], e: null }), { mapValue: { fields: { a: { integerValue: '1' }, b: { doubleValue: 1.5 }, c: { stringValue: 'x' }, d: { arrayValue: { values: [{ booleanValue: true }] } }, e: { nullValue: null } } } });
});
