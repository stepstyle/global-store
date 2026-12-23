// Guard for every LOCAL browser / speed / WebKit test tool: nothing may reach the store's production backends.
//
//   import { requireShield, chromeHostRules, webkitProxy, assertShielded, finishShield } from '<repo>/tools/test-shield/guard.mjs';
//   await requireShield();                 // stops the tool (exit 3) unless the shield + a SEEDED emulator are up
//   chrome: --host-resolver-rules=${chromeHostRules({ extra: ['MAP dairsharaf.com:443 127.0.0.1:8443'] })}
//   webkit: browser = webkit.launch({ proxy: webkitProxy() }) ; context ignoreHTTPSErrors
//   on every response: assertShielded(url, headers)   // throws ProductionContactError if a backend answer is not local
//   at the end: const v = await finishShield();        // violations recorded by the shield -> the tool must FAIL
//
// Layers (each alone stops a production read):
//   1. the tool's own Node process is jailed to loopback (the e2e net-jail): no fetch / socket / DNS to the internet;
//   2. the test browser resolves firestore.googleapis.com / res.cloudinary.com to the shield, and every OTHER store
//      backend (Firebase Auth, Installations, Realtime DB, the order Worker, Telegram, Meta Graph) to "not found";
//      WebKit (no resolver flag) gets the shield as its only proxy: anything not allowed is refused there;
//   3. every Firestore / Cloudinary answer must carry the shield's header, else the run stops at once;
//   4. the shield forwards ONLY to an emulator on 127.0.0.1 and refuses to start without one that holds products.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SHIELD_HEADER = 'x-prod-shield';
export const SHIELD = {
  host: process.env.SHIELD_HOST || '127.0.0.1', // where the TEST BROWSER reaches the shield (WSL: the Windows host IP)
  tls: Number(process.env.SHIELD_TLS_PORT || 9443),
  proxy: Number(process.env.SHIELD_PROXY_PORT || 9444),
  ctl: Number(process.env.SHIELD_CTL_PORT || 9445),
};
/** store backends a test browser must never resolve (mapped to "not found") */
export const BLOCKED_BACKENDS = [
  'firebase.googleapis.com', 'firebaseinstallations.googleapis.com', 'identitytoolkit.googleapis.com', 'securetoken.googleapis.com',
  'firebasestorage.googleapis.com', 'firestore.googleapis.com.', '*.firebaseio.com', '*.firebasedatabase.app', '*.firebaseapp.com',
  '*.workers.dev', 'api.telegram.org', 'graph.facebook.com', 'apis.google.com', 'www.googleapis.com',
];
export const SHIELDED_HOSTS = ['firestore.googleapis.com', 'res.cloudinary.com'];

export class ProductionContactError extends Error {
  constructor(msg) { super(`PRODUCTION CONTACT REFUSED: ${msg}`); this.name = 'ProductionContactError'; this.code = 'PROD_CONTACT'; }
}

let jailed = false;
/** jail THIS Node process to loopback (the e2e net-jail): a tool can never fetch a production URL itself */
export function jailProcess() {
  if (jailed) return;
  const require = createRequire(import.meta.url);
  const jail = require(join(HERE, '..', '..', 'workers', 'order-worker', 'test', 'local-e2e', 'net-jail.cjs'));
  jail.install();
  jailed = true;
}

/** the shield must be up, its emulator up and seeded; otherwise the tool stops BEFORE any browser starts */
export async function requireShield({ exit = true } = {}) {
  let h = null;
  try {
    const r = await fetch(`http://127.0.0.1:${SHIELD.ctl}/health`, { signal: AbortSignal.timeout(5000) });
    h = await r.json();
  } catch (e) { h = { shield: false, error: String(e?.message || e) }; }
  const ok = !!(h && h.shield && h.up && h.products > 0);
  if (!ok) {
    const msg = `[test-shield] REFUSED: ${!h?.shield ? 'the test shield is not running' : !h.up ? `the Firestore emulator is not available (${h.error || 'down'})` : 'the emulator holds no products (seed it)'} — no test runs against production.`;
    if (exit) { console.error(msg); process.exit(3); }
    throw new ProductionContactError(msg);
  }
  await fetch(`http://127.0.0.1:${SHIELD.ctl}/violations/reset`, { method: 'POST' });
  jailProcess();
  return h;
}

/** Chrome --host-resolver-rules value: shielded hosts -> the shield, other store backends -> not found */
export function chromeHostRules({ extra = [], host = SHIELD.host, tls = SHIELD.tls } = {}) {
  const rules = [...extra];
  for (const h of SHIELDED_HOSTS) rules.push(`MAP ${h}:443 ${host}:${tls}`);
  for (const h of BLOCKED_BACKENDS) rules.push(`MAP ${h} ~NOTFOUND`);
  return rules.join(', ');
}

/** Playwright WebKit proxy: the shield is the ONLY way out; bypass only the hosts the tool fulfils itself */
export function webkitProxy({ bypass = [] } = {}) {
  const b = bypass.filter((h) => !SHIELDED_HOSTS.includes(h) && !/googleapis|firebase|workers\.dev|telegram/.test(h));
  return { server: `http://127.0.0.1:${SHIELD.proxy}`, bypass: b.join(',') };
}

const LOCAL_IP_RE = /^(127\.\d+\.\d+\.\d+|::1|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/; // loopback, or the WSL host
/**
 * every answer from a store backend must be LOCAL:
 *  - Firestore / Cloudinary: from the shield (its header) at a local address;
 *  - other store backends (order Worker, Auth…): only a tool's own fake (answered inside the browser: no remote address).
 * remoteIp: the address the browser actually talked to ('' / undefined = answered by the tool itself, never the network)
 */
export function assertShielded(url, headers, remoteIp) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return; }
  const ip = String(remoteIp || '').replace(/^\[|\]$/g, '');
  if (!SHIELDED_HOSTS.includes(host)) {
    const backend = BLOCKED_BACKENDS.some((b) => (b.startsWith('*.') ? host.endsWith(b.slice(1)) : host === b));
    if (backend && ip) throw new ProductionContactError(`${host} answered from the network ${ip} (${url.slice(0, 120)})`);
    return;
  }
  const h = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  if (!h[SHIELD_HEADER]) throw new ProductionContactError(`${host} answered WITHOUT the local shield (${url.slice(0, 120)})`);
  if (ip && !LOCAL_IP_RE.test(ip)) throw new ProductionContactError(`${host} answered from ${ip}, not the local shield`);
}

/** read the meter (reads / writes the app made against the emulator) */
export async function readMeter({ reset = false } = {}) {
  const m = await (await fetch(`http://127.0.0.1:${SHIELD.ctl}/meter`)).json();
  if (reset) await fetch(`http://127.0.0.1:${SHIELD.ctl}/meter/reset`, { method: 'POST' });
  return m;
}
export async function resetMeter() { await fetch(`http://127.0.0.1:${SHIELD.ctl}/meter/reset`, { method: 'POST' }); }

/** violations the shield recorded during the run (unexpected hosts, cache misses, emulator down) */
export async function finishShield() {
  const v = await (await fetch(`http://127.0.0.1:${SHIELD.ctl}/violations`)).json();
  return v;
}
