// TEST SHIELD — the only network a local browser / speed / WebKit test may reach for the store's backends.
//
// Why: on 2026-12-23 local browser and speed checks ran a production build whose Firestore reads went to the REAL
// project; together with real visitors the free daily read quota ran out and the live store showed no products for
// hours. From now on a test browser never resolves a production backend:
//   - firestore.googleapis.com -> THIS server (TLS, self-signed) -> the LOCAL Firestore emulator (127.0.0.1 only).
//     Every answer carries "x-prod-shield: emulator"; tools refuse any Firestore answer without it (guard.mjs).
//   - res.cloudinary.com       -> a local disk cache (fill once with SHIELD_CLOUDINARY_FILL=1, then fully offline).
//   - any other host asked of this server (or of its CONNECT proxy) -> refused and recorded as a violation.
//   - production-only backends (Firebase Auth, the order Worker, Telegram, Meta Graph…) are mapped to "not found" in
//     the test browser itself (guard.mjs chromeArgs) — they never get a connection at all.
// The emulator must be up and seeded BEFORE the shield starts (it refuses to start otherwise); the shield never talks
// to a non-loopback Firestore.
//
// It also meters every Firestore read / write that passes (meter.mjs) — the local consumption audit uses it.
//
//   node tools/test-shield/shield.mjs --emulator 127.0.0.1:8098 [--listen 127.0.0.1,172.20.160.1]
//        [--tls 9443] [--proxy 9444] [--ctl 9445] [--http 9446] [--cache <dir>]
// Control (127.0.0.1 only): GET /health · GET /meter · POST /meter/reset · GET /violations · POST /violations/reset

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { createMeter, createFrameDecoder } from './meter.mjs';

export const SHIELD_HEADER = 'x-prod-shield';
export const FIRESTORE_HOST = 'firestore.googleapis.com';
export const CLOUDINARY_HOST = 'res.cloudinary.com';
export const TLS_HOSTS = new Set([FIRESTORE_HOST, CLOUDINARY_HOST]);
const LOOPBACK_RE = /^127\.0\.0\.1:(\d{2,5})$/;

export function parseArgs(argv) {
  const o = { emulator: '', listen: ['127.0.0.1'], tls: 9443, proxy: 9444, ctl: 9445, http: 9446, cache: join(tmpdir(), 'test-shield-cloudinary') };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]; const v = argv[i + 1];
    if (k === '--emulator') { o.emulator = v; i++; }
    else if (k === '--listen') { o.listen = String(v).split(',').map((s) => s.trim()).filter(Boolean); i++; }
    else if (['--tls', '--proxy', '--ctl', '--http'].includes(k)) { o[k.slice(2)] = Number(v); i++; }
    else if (k === '--cache') { o.cache = v; i++; }
  }
  return o;
}

/** a self-signed certificate for the two shielded host names (generated once per machine, outside the repo) */
export function ensureCert(dir = join(tmpdir(), 'test-shield-cert')) {
  const key = join(dir, 'key.pem'); const cert = join(dir, 'cert.pem');
  if (!existsSync(key) || !existsSync(cert)) {
    mkdirSync(dir, { recursive: true });
    const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '365',
      '-subj', '/CN=local-test-shield', '-addext', `subjectAltName=DNS:${FIRESTORE_HOST},DNS:${CLOUDINARY_HOST}`], { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
    if (r.status !== 0) throw new Error(`test-shield: cannot create the local certificate (openssl): ${r.stderr || r.error}`);
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

/** is the emulator up, and how many products does it hold (direct, NOT metered) */
export async function emulatorStatus(emulator, projectId = 'antastore1-82b50') {
  if (!LOOPBACK_RE.test(emulator)) return { up: false, products: 0, error: 'emulator must be 127.0.0.1:<port>' };
  try {
    const root = await fetch(`http://${emulator}/`, { signal: AbortSignal.timeout(3000) });
    if (!root.ok) return { up: false, products: 0, error: `emulator answered ${root.status}` };
    const r = await fetch(`http://${emulator}/v1/projects/${projectId}/databases/(default)/documents/products?pageSize=1000&mask.fieldPaths=id`, { headers: { authorization: 'Bearer owner' }, signal: AbortSignal.timeout(5000) });
    const j = r.ok ? await r.json() : {};
    return { up: true, products: Array.isArray(j.documents) ? j.documents.length : 0 };
  } catch (e) {
    return { up: false, products: 0, error: String(e?.message || e) };
  }
}

export function createShield(opts) {
  if (!LOOPBACK_RE.test(String(opts.emulator || ''))) throw new Error('test-shield: --emulator must be 127.0.0.1:<port> (never a cloud Firestore)');
  const [emuHost, emuPort] = opts.emulator.split(':');
  const meter = createMeter();
  const violations = [];
  const fills = [];
  const violation = (kind, detail) => { violations.push({ at: new Date().toISOString(), kind, detail: String(detail).slice(0, 300) }); };

  /** forward one request to the emulator, streaming the answer back, metering on the way */
  function toEmulator(req, res, bodyBuf) {
    const url = req.url;
    const isListen = /\/google\.firestore\.v1\.Firestore\/Listen\/channel/.test(url);
    const isWriteCh = /\/google\.firestore\.v1\.Firestore\/Write\/channel/.test(url);
    const reqText = bodyBuf.length ? bodyBuf.toString('utf8') : '';
    if ((isListen || isWriteCh) && req.method === 'POST') meter.channelRequest(url, reqText);
    const headers = { ...req.headers, host: `${emuHost}:${emuPort}` };
    delete headers['accept-encoding']; // plain answers: the meter reads them
    const up = http.request({ host: emuHost, port: Number(emuPort), method: req.method, path: url, headers }, (ur) => {
      const h = { ...ur.headers, [SHIELD_HEADER]: 'emulator' };
      const aceh = String(h['access-control-expose-headers'] || '');
      h['access-control-expose-headers'] = aceh ? `${aceh}, ${SHIELD_HEADER}` : SHIELD_HEADER;
      res.writeHead(ur.statusCode || 502, h);
      const dec = new StringDecoder('utf8');
      const frames = isListen ? createFrameDecoder((f) => meter.channelFrames(url, Array.isArray(f) ? f : [])) : null;
      const chunks = []; let size = 0;
      ur.on('data', (c) => {
        res.write(c);
        if (frames) frames(dec.write(c));
        else if (size < 20e6) { chunks.push(c); size += c.length; }
      });
      ur.on('end', () => {
        res.end();
        if (!isListen && !isWriteCh) meter.rest(req.method, url, ur.statusCode || 0, reqText, Buffer.concat(chunks).toString('utf8'));
      });
    });
    up.on('error', (e) => { violation('emulator-unreachable', e.message); if (!res.headersSent) res.writeHead(503, { [SHIELD_HEADER]: 'emulator-down' }); res.end(); });
    up.end(bodyBuf);
  }

  async function cloudinary(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { violation('cloudinary-non-get', `${req.method} ${req.url}`); res.writeHead(405); return res.end(); }
    const key = createHash('sha256').update(req.url).digest('hex').slice(0, 40);
    const bin = join(opts.cache, `${key}.bin`); const meta = join(opts.cache, `${key}.json`);
    if (!existsSync(bin)) {
      if (process.env.SHIELD_CLOUDINARY_FILL !== '1') { violation('cloudinary-cache-miss', req.url); res.writeHead(404, { [SHIELD_HEADER]: 'cache-miss', 'access-control-allow-origin': '*', 'access-control-expose-headers': SHIELD_HEADER }); return res.end(); }
      try {
        const r = await fetch(`https://${CLOUDINARY_HOST}${req.url}`, { headers: { accept: req.headers.accept || '*/*' } });
        const buf = Buffer.from(await r.arrayBuffer());
        mkdirSync(opts.cache, { recursive: true });
        writeFileSync(bin, buf); writeFileSync(meta, JSON.stringify({ status: r.status, type: r.headers.get('content-type') || 'application/octet-stream', url: req.url }));
        fills.push(req.url);
      } catch (e) { violation('cloudinary-fill-failed', `${req.url} ${e.message}`); res.writeHead(502); return res.end(); }
    }
    const m = JSON.parse(readFileSync(meta, 'utf8'));
    const body = readFileSync(bin);
    res.writeHead(m.status, { 'content-type': m.type, 'content-length': body.length, 'cache-control': 'public, max-age=31536000', 'access-control-allow-origin': '*', 'timing-allow-origin': '*', 'access-control-expose-headers': SHIELD_HEADER, [SHIELD_HEADER]: 'cache' });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  function tlsHandler(req, res) {
    const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    if (host === FIRESTORE_HOST) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => toEmulator(req, res, Buffer.concat(chunks)));
      return;
    }
    if (host === CLOUDINARY_HOST) return void cloudinary(req, res);
    violation('unexpected-host', `${req.method} ${host}${req.url}`);
    res.writeHead(421, { [SHIELD_HEADER]: 'refused' }); res.end('test-shield: host not allowed');
  }

  function plainFirestore(req, res) { // Node clients (the local Worker): plain HTTP, any Host — always the emulator
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => toEmulator(req, res, Buffer.concat(chunks)));
  }

  function onConnect(tlsPort) {
    return (req, sock) => {
      const [host, port] = String(req.url || '').split(':');
      if (!TLS_HOSTS.has(String(host).toLowerCase()) || port !== '443') {
        violation('proxy-refused', req.url);
        sock.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      const up = net.connect(tlsPort, '127.0.0.1', () => { sock.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.pipe(sock); sock.pipe(up); });
      up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
    };
  }

  function ctlHandler(req, res) {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET' && req.url === '/health') return void emulatorStatus(opts.emulator).then((s) => send(s.up ? 200 : 503, { shield: true, emulator: opts.emulator, ...s }));
    if (req.method === 'GET' && req.url === '/meter') return send(200, meter.state());
    if (req.method === 'GET' && req.url === '/meter/events') return send(200, meter.events());
    if (req.method === 'POST' && req.url === '/meter/reset') { meter.reset(); return send(200, { ok: true }); }
    if (req.method === 'GET' && req.url === '/violations') return send(200, { violations, cloudinaryFills: fills.length });
    // one-time image cache fill (photos only, GET): explicit, off by default, reported in the run
    if (req.method === 'POST' && (req.url === '/fill/on' || req.url === '/fill/off')) { process.env.SHIELD_CLOUDINARY_FILL = req.url === '/fill/on' ? '1' : '0'; return send(200, { fill: process.env.SHIELD_CLOUDINARY_FILL === '1', fills: fills.length }); }
    if (req.method === 'POST' && req.url === '/violations/reset') { violations.length = 0; fills.length = 0; return send(200, { ok: true }); }
    send(404, { error: 'unknown' });
  }

  return { meter, violations, fills, tlsHandler, plainFirestore, onConnect, ctlHandler };
}

export async function startShield(opts) {
  const st = await emulatorStatus(opts.emulator);
  if (!st.up) throw new Error(`test-shield: the Firestore emulator ${opts.emulator} is not available (${st.error || 'down'}) — tests refused`);
  if (!st.products) throw new Error(`test-shield: the emulator ${opts.emulator} has no products — seed it first (tools/test-shield/seed.mjs)`);
  const s = createShield(opts);
  const servers = [];
  const listen = (srv, port, host) => new Promise((ok, bad) => { srv.once('error', bad); srv.listen(port, host, () => { servers.push(srv); ok(); }); });
  const tls = ensureCert();
  for (const host of opts.listen) {
    await listen(https.createServer(tls, s.tlsHandler), opts.tls, host);
    const proxy = http.createServer((req, res) => { s.violations.push({ at: new Date().toISOString(), kind: 'proxy-plain-http', detail: `${req.method} ${req.url}` }); res.writeHead(403); res.end(); });
    proxy.on('connect', s.onConnect(opts.tls));
    await listen(proxy, opts.proxy, host);
  }
  await listen(http.createServer(s.ctlHandler), opts.ctl, '127.0.0.1');
  await listen(http.createServer(s.plainFirestore), opts.http, '127.0.0.1');
  return { ...s, products: st.products, close: () => Promise.all(servers.map((x) => new Promise((r) => x.close(() => r())))) };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/').replace(/^\//, '')}` || process.argv[1]?.endsWith('shield.mjs')) {
  const o = parseArgs(process.argv.slice(2));
  startShield(o).then((s) => {
    console.log(`[test-shield] up: firestore+cloudinary TLS ${o.listen.join(',')}:${o.tls} · CONNECT proxy :${o.proxy} · ctl 127.0.0.1:${o.ctl} · plain Firestore 127.0.0.1:${o.http} -> emulator ${o.emulator} (${s.products} products)`);
  }).catch((e) => { console.error(String(e.message || e)); process.exit(3); });
}
