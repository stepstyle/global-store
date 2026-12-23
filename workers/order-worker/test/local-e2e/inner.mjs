// LOCAL e2e — inner part. Started by run.mjs through `firebase emulators:exec` (Firestore emulator already up).
// Starts the notify sink and the order Worker with `wrangler dev --local`, a local Turnstile mock, then runs
// the shared scenarios S01–S12 (staging/scenarios.mjs). Everything is on 127.0.0.1.

import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { measureCpu, workerdUnder } from './cpu-measure.mjs';
import { readFileSync, writeFileSync, mkdirSync, createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { Firestore, encodeFields, decodeFields } from '../../src/firestore.js';
import { PRODUCTS } from '../fixtures.mjs';
import { MARKER_PATH } from '../../staging/common.mjs';
import { runScenarios } from '../../staging/scenarios.mjs';
import { runSubmitScenarios } from './submit-scenarios.mjs';
import { runApprovalScenarios } from '../../staging/approval-scenarios.mjs';
import { runAutoScenarios } from '../../staging/auto-scenarios.mjs';
import { makeTestSigner } from '../token-signer.mjs';
import { launchChrome, openTab, attachTo, pageOpen } from './cdp.mjs';
import { buildUiScenarios, runUiScenarios } from './ui-scenarios.mjs';
import { runDeliveryScenarios, dashboardAdminEmail } from './delivery-scenarios.mjs';
import { runVisualScenarios } from './visual-scenarios.mjs';
import { runPreviewWheelCheck } from './preview-wheel-check.mjs';
import { runStoreScenarios, storeCatalogue } from './store-scenarios.mjs';
import { runWheelScenarios, WHEEL_CAMPAIGN_ID } from './wheel-scenarios.mjs';
import { runReviewScenarios } from './reviews-scenarios.mjs';
import { runTimerScenarios } from './timer-scenarios.mjs';
import { resolve as resolvePath } from 'node:path';
import { WORKER_ROOT } from './plan.mjs';
import { assertLocalPlan, localOnlyFetch } from './guard.mjs';
import { PLAN, PORTS, URLS, FILES, PROJECT_ID, TURNSTILE_PASS_TOKEN } from './plan.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMP = process.env.E2E_TMP;
const CPU_MODE = process.env.E2E_MODE === 'cpu';
const SUITE = process.env.E2E_SUITE || 'all'; // all | scenarios | submit | ui | delivery | wheel | approval | approval-live | auto
const children = [];

function fail(msg) {
  console.error(`[inner] ${msg}`);
  process.exit(2);
}

// ---------------------------------------------------------------- guards (before anything starts)
if (!globalThis.__E2E_NET_JAIL__) fail('network jail not loaded — refusing to run');
if (!TMP) fail('E2E_TMP missing — run through test/local-e2e/run.mjs');
assertLocalPlan(PLAN, process.env);
if (process.env.FIRESTORE_EMULATOR_HOST !== `127.0.0.1:${PORTS.emulator}`) fail('emulator is not on the planned port');
globalThis.fetch = localOnlyFetch(Object.values(PORTS), globalThis.fetch);

// ---------------------------------------------------------------- local Turnstile mock + chaos proxy (S13–S22)
const mockCalls = { turnstile: 0, chaos: 0, jwks: 0, unexpected: [] };
// TEST key pair for Firebase-style ID tokens, generated in memory for this run (never a Google key). The Worker
// fetches the public half from this mock (wrangler.order.toml AUTH_JWKS_URL); FORGER signs with another key.
const AUTH_SIGNER = await makeTestSigner('local-e2e-kid');
const AUTH_FORGER = await makeTestSigner('local-e2e-kid');
const chaosHits = new Map();
async function handleChaos(mode, path, req, res, body) {
  mockCalls.chaos += 1;
  const isCreate = path === '/create-order';
  let orderId = '';
  try {
    orderId = JSON.parse(body || '{}')?.order?.id || '';
  } catch {}
  const key = `${mode}|${orderId || path}`;
  const hit = (chaosHits.get(key) || 0) + 1;
  chaosHits.set(key, hit);
  const send = (status, obj, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(obj));
  };
  const proxy = async (delayMs = 0) => {
    const r = await fetch(`${URLS.order}${path}`, { method: req.method, headers: { 'content-type': 'application/json' }, body: req.method === 'POST' ? body : undefined });
    const text = await r.text();
    if (delayMs) await sleep(delayMs);
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(r.status, { 'content-type': 'application/json' });
    res.end(text);
  };
  switch (mode) {
    case 'drop':
      return req.socket.destroy();
    case 'hang':
      return undefined; // never answers; closed with the server
    case '500':
      return send(500, { ok: false, code: 'INTERNAL' });
    case 'fail-first':
      return isCreate && hit === 1 ? send(503, { ok: false, code: 'RETRY_LATER' }) : proxy();
    case '429once':
      return isCreate && hit === 1 ? send(429, { ok: false, code: 'RATE_LIMITED' }, { 'retry-after': '1' }) : proxy();
    case 'slow':
      // first create: the Worker commits, the answer is held past the client timeout; later requests pass
      return proxy(isCreate && hit === 1 ? 2500 : 0);
    case 'slow403':
    case 'slow403drop':
      // first create commits but its answer is lost; second create = 403 (single-use Turnstile token consumed)
      if (!isCreate) return mode === 'slow403drop' ? req.socket.destroy() : proxy();
      if (hit === 1) return proxy(2500);
      if (hit === 2) return send(403, { ok: false, code: 'TURNSTILE_FAILED' });
      return proxy();
    case 'hangcreate':
      return isCreate ? undefined : proxy(); // creates never answer, status works
    case 'hangfirst':
      return isCreate && hit === 1 ? undefined : proxy();
    default:
      return send(404, { ok: false, code: 'UNKNOWN_CHAOS' });
  }
}
// /ui/* — the UI suite's Worker URL in phase B: browser-facing (CORS) proxy whose behaviour is switched per scenario
let uiMode = 'pass';
const uiHits = new Map();

// ---- signed-in customers in the browser (TEST ONLY) ----
// The app signs in for real against the Auth EMULATOR, and the Firebase SDK sends its ID token. The Auth emulator
// cannot sign tokens (alg "none"), and the Worker correctly refuses unsigned tokens. So this proxy — and only this
// test proxy — re-signs the emulator's token with the run's TEST RSA key, copying uid and times; the Worker then does
// its full, unchanged RS256 verification against the local JWKS. Nothing leaves 127.0.0.1; tokens are never logged.
//   uiAuthMode: 'resign' (default) | 'expireFirst' (first create of an order is forwarded already expired) | 'forge'
let uiAuthMode = 'resign';
const uiAuthLog = []; // { path, orderId, sub, forwarded: 'valid'|'expired'|'forged'|'untranslated', rawId }
const rawIds = new Map(); // emulator token -> short id (to tell tokens apart without storing them)
async function translateEmulatorToken(raw, { orderId, path }) {
  let header;
  let claims;
  try {
    const [h, p] = raw.split('.');
    header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch {
    return { token: raw, kind: 'untranslated' };
  }
  if (!rawIds.has(raw)) rawIds.set(raw, `t${rawIds.size + 1}`);
  const rawId = rawIds.get(raw);
  // only Auth-EMULATOR tokens of THIS demo project are translated; anything else is forwarded as-is (and refused)
  if (header.alg !== 'none' || claims.aud !== PROJECT_ID || claims.iss !== `https://securetoken.google.com/${PROJECT_ID}` || typeof claims.sub !== 'string') {
    uiAuthLog.push({ path, orderId, sub: null, forwarded: 'untranslated', rawId });
    return { token: raw, kind: 'untranslated' };
  }
  const isFirstCreate = path === '/create-order' && !uiAuthLog.some((l) => l.orderId === orderId && l.path === path);
  const now = Math.floor(Date.now() / 1000);
  const kind = uiAuthMode === 'forge' ? 'forged' : uiAuthMode === 'expireFirst' && isFirstCreate ? 'expired' : 'valid';
  const times = kind === 'expired'
    ? { iat: now - 7200, auth_time: now - 7200, exp: now - 3600 }
    : { iat: claims.iat, auth_time: claims.auth_time ?? claims.iat, exp: claims.exp };
  const signerFor = kind === 'forged' ? AUTH_FORGER : AUTH_SIGNER;
  uiAuthLog.push({ path, orderId, sub: claims.sub, forwarded: kind, rawId });
  return {
    kind,
    // the sign-in method is copied as the emulator issued it (google.com / password): ORDER_SIGN_IN=google checks it
    token: await signerFor.sign({ iss: claims.iss, aud: claims.aud, sub: claims.sub, user_id: claims.sub, email: claims.email, email_verified: claims.email_verified, ...(claims.firebase?.sign_in_provider ? { firebase: { sign_in_provider: claims.firebase.sign_in_provider, ...(claims.firebase.identities ? { identities: claims.firebase.identities } : {}) } } : {}), ...times }),
  };
}

async function handleUi(path, req, res, body) {
  const cors = { 'access-control-allow-origin': req.headers.origin || '*', vary: 'Origin', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization, x-tracking-key' };
  if (req.method === 'OPTIONS') {
    if (uiMode === 'drop') return req.socket.destroy();
    res.writeHead(204, cors);
    return res.end();
  }
  const isCreate = path === '/create-order';
  let orderId = '';
  try {
    orderId = JSON.parse(body || '{}')?.order?.id || '';
  } catch {}
  const key = `${uiMode}|${orderId || path}`;
  const hit = (uiHits.get(key) || 0) + 1;
  uiHits.set(key, hit);
  const send = (status, obj, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...cors, ...headers });
    res.end(JSON.stringify(obj));
  };
  const proxy = async (delayMs = 0) => {
    const headers = { 'content-type': 'application/json' };
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization || ''));
    if (m) headers.authorization = `Bearer ${(await translateEmulatorToken(m[1], { orderId, path })).token}`;
    else if (req.headers.authorization) headers.authorization = req.headers.authorization; // malformed: pass, Worker refuses
    if (req.headers['x-tracking-key']) headers['x-tracking-key'] = String(req.headers['x-tracking-key']); // passed through, never logged
    const r = await fetch(`${URLS.order}${path}`, { method: req.method, headers, body: req.method === 'POST' ? body : undefined });
    const text = await r.text();
    if (delayMs === Infinity) return; // 'savehold': the Worker answered, the browser never gets it (closed by the run's end)
    if (delayMs) await sleep(delayMs);
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(r.status, { 'content-type': 'application/json', ...cors });
    res.end(text);
  };
  switch (uiMode) {
    case 'savehold':
      // saved by the Worker, the answer never reaches the browser (the tab is closed meanwhile)
      return isCreate ? proxy(Infinity) : proxy();
    case 'delaycreate':
      // the create reaches the Worker only after 8 s: still in flight while the tab is closed / reopened
      if (isCreate) await sleep(8_000);
      return proxy();
    case 'drop':
      return req.socket.destroy();
    case 'slow15':
      return proxy(isCreate && hit === 1 ? 15_000 : 0); // saved, but the answer arrives after the app's 12 s timeout
    case 'reject403':
      return isCreate ? send(403, { ok: false, code: 'TURNSTILE_FAILED' }) : proxy();
    case 'conflict409':
      return isCreate ? send(409, { ok: false, code: 'ORDER_ID_CONFLICT' }) : send(200, { ok: true, exists: true, status: 'new' });
    case '429once':
      return isCreate && hit === 1 ? send(429, { ok: false, code: 'RATE_LIMITED' }, { 'retry-after': '1', 'access-control-expose-headers': 'retry-after' }) : proxy();
    case '503':
      return isCreate ? send(503, { ok: false, code: 'RETRY_LATER' }) : proxy();
    case 'pass':
    default:
      return proxy();
  }
}

const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const ui = req.url.match(/^\/ui(\/.*)$/);
    if (ui) {
      handleUi(ui[1], req, res, body).catch((e) => {
        if (!res.headersSent) {
          res.writeHead(502);
          res.end(String(e?.message || e));
        }
      });
      return;
    }
    const chaos = req.url.match(/^\/chaos\/([a-z0-9-]+)(\/.*)$/);
    if (chaos) {
      handleChaos(chaos[1], chaos[2], req, res, body).catch((e) => {
        if (!res.headersSent) {
          res.writeHead(502);
          res.end(String(e?.message || e));
        }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/turnstile/siteverify') {
      mockCalls.turnstile += 1;
      const ok = new URLSearchParams(body).get('response') === TURNSTILE_PASS_TOKEN;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ success: ok }));
    }
    if (req.method === 'GET' && req.url === '/jwks') {
      mockCalls.jwks += 1;
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' });
      return res.end(JSON.stringify({ keys: [AUTH_SIGNER.jwk] }));
    }
    mockCalls.unexpected.push(`${req.method} ${req.url}`);
    res.writeHead(404);
    res.end();
  });
});

// ---------------------------------------------------------------- wrangler dev (local only)
const token = () => randomBytes(24).toString('hex');
const T = { tg: token(), sg: token(), read: token(), worker: token(), webhook: token(), autoHash: token() };
// the local preview shows a DEMO prize wheel (WHEEL_MODE=test, a local demo campaign) unless E2E_PREVIEW_WHEEL=off
const PREVIEW_WHEEL = SUITE === 'preview' && process.env.E2E_PREVIEW_WHEEL !== 'off';
// auto suite: a review still 'queued' after this is finished by the cron (short, so the recovery tests stay fast)
const AUTO_RECOVER_MS = 3_000;
// approval suite: Telegram order approval ON, with TEST-only ids (no real Telegram user / chat; the sink stands in)
const APPROVAL = { chatId: '-1009990000001', adminIds: ['700000001', '700000002'], outsiderId: '700000999' };
// approval-live (manual, see telegram-bridge.mjs): a REAL TEST bot through the local bridge on 127.0.0.1:8790.
// Only numeric ids and a local shared secret come in; the bot token stays in the bridge process.
const LIVE = SUITE === 'approval-live' ? (() => {
  const secret = String(process.env.E2E_TG_LOCAL_SECRET || '');
  const chatId = String(process.env.E2E_TG_CHAT_ID || '');
  const adminIds = String(process.env.E2E_TG_ADMIN_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const p = [];
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret)) p.push('E2E_TG_LOCAL_SECRET (32+ chars, same value as the bridge)');
  if (!/^-\d{5,20}$/.test(chatId)) p.push('E2E_TG_CHAT_ID (numeric TEST group id)');
  if (!adminIds.length || !adminIds.every((x) => /^[1-9]\d{0,19}$/.test(x))) p.push('E2E_TG_ADMIN_IDS (numeric Telegram user ids of the testers)');
  if (p.length) throw new Error(`approval-live needs: ${p.join('; ')}`);
  return { secret, chatId, adminIds };
})() : null;

function startWrangler(label, toml, port, inspectorPort, vars, extra = []) {
  const log = createWriteStream(join(TMP, `wrangler-${label}.log`));
  const args = [FILES.wrangler, 'dev', '--local', '--config', toml, '--ip', '127.0.0.1', '--port', String(port),
    '--inspector-port', String(inspectorPort), '--persist-to', join(TMP, `state-${label}`),
    '--show-interactive-dev-session=false', ...extra];
  for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
  if (args.some((a) => a === '--remote' || a === '-r')) fail('remote mode requested');
  const child = spawn(process.execPath, args, { cwd: TMP, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  children.push({ label, child });
  return child;
}

async function waitReady(label, url, ms = 90_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${url}/`);
      if (r.ok) return;
    } catch {}
    await sleep(500);
  }
  throw new Error(`${label} did not start on ${url} (see ${join(TMP, `wrangler-${label}.log`)})`);
}

function stopChildren() {
  for (const { child } of children) {
    if (!child.pid || child.exitCode !== null) continue;
    try {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {}
  }
}

// ---------------------------------------------------------------- Firestore helpers (emulator, demo project)
const fs = new Firestore({ projectId: PROJECT_ID, firestoreAuth: 'emulator', urls: { firestore: URLS.firestore } });

// which local rules file the emulator enforces for the browser: compat (default) | transition | final (all test-only)
// delivery suite: always the rules planned for that rollout (firebase/firestore.rules.on-delivery)
// E2E_RULES=on-delivery-final (any suite): the proposed final rules for the live site
// E2E_RULES=on-delivery (any suite): the rules LIVE today — the window between the site deploy and the rules deploy
const RULES_NAME = SUITE === 'timer' || process.env.E2E_RULES === 'offer-timer' ? 'offer-timer' : process.env.E2E_RULES === 'on-delivery-final' || ((SUITE === 'wheel' || SUITE === 'reviews') && !process.env.E2E_RULES) ? 'on-delivery-final' : ['delivery', 'visual', 'preview', 'store'].includes(SUITE) ? 'on-delivery' : ['transition', 'final', 'on-delivery'].includes(process.env.E2E_RULES) ? process.env.E2E_RULES : 'compat';
async function loadCompatRules() {
  const content = readFileSync(RULES_NAME === 'offer-timer' ? FILES.offerTimerRules : RULES_NAME === 'on-delivery-final' ? FILES.onDeliveryFinalRules : RULES_NAME === 'on-delivery' ? FILES.onDeliveryRules : RULES_NAME === 'final' ? FILES.finalRules : RULES_NAME === 'transition' ? FILES.transitionRules : FILES.compatRules, 'utf8');
  console.log(`[inner] emulator rules: firestore.rules.${RULES_NAME} (local test file)`);
  const r = await fetch(`http://127.0.0.1:${PORTS.emulator}/emulator/v1/projects/${PROJECT_ID}:securityRules`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }),
  });
  if (!r.ok) throw new Error(`loading compat rules into the emulator failed (${r.status})`);
}

/** the dashboard switch (config/autoApproval), written with the emulator's owner access like the admin dashboard would */
async function setAutoSwitch(enabled) {
  const r = await fs.commit([{ update: { name: fs.name('config/autoApproval'), fields: encodeFields({ enabled: enabled === true, updatedAt: new Date(), updatedBy: 'local-e2e-admin' }) } }]);
  if (!r.ok) throw new Error(`setAutoSwitch failed (${r.status})`);
}

async function reseed() {
  const del = await fetch(`http://127.0.0.1:${PORTS.emulator}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
  if (!del.ok) throw new Error(`emulator reset failed (${del.status})`);
  const writes = [
    { update: { name: fs.name(MARKER_PATH), fields: encodeFields({ project: PROJECT_ID, purpose: 'local-e2e', syntheticDataOnly: true }) } },
    ...Object.entries(PRODUCTS).map(([id, data]) => ({ update: { name: fs.name(`products/${id}`), fields: encodeFields({ ...data, synthetic: true }) } })),
  ];
  const r = await fs.commit(writes);
  if (!r.ok) throw new Error(`seed failed (${r.status})`);
}

// ---------------------------------------------------------------- approval-live (manual: real TEST bot via the bridge)
async function runLiveApproval() {
  const { checkoutOrder, line } = await import('../fixtures.mjs');
  const getDoc = async (path) => {
    const d = await fs.get(path);
    return d.exists ? decodeFields(d.fields) : null;
  };
  const stockOf = async (pid, vid) => {
    const p = await getDoc(`products/${pid}`);
    return vid ? (p?.variants || []).find((v) => v.id === vid)?.stock : p?.stock;
  };
  await reseed();
  // the order note (shown in the Telegram message) names the test order and the action asked for — no guessing which is which
  const orders = [
    checkoutOrder({ items: [line('p-simple', 2)], overrides: { note: 'طلب تجريبي رقم 1 — المطلوب: قبول' } }),
    checkoutOrder({ items: [line('p-variants', 1, { variantId: 'var_red' }), line('p-simple', 1)], overrides: { note: 'طلب تجريبي رقم 2 — المطلوب: رفض' } }),
    checkoutOrder({ items: [line('p-last-one', 1)], overrides: { note: 'طلب تجريبي رقم 3 — المطلوب: قبول ثم إلغاء مع التأكيد' } }),
  ];
  for (const o of orders) {
    const r = await fetch(`${URLS.order}/create-order`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order: o, turnstileToken: TURNSTILE_PASS_TOKEN }) });
    console.log(`[live] order ${o.id}: ${r.status}`);
  }
  // the test plan: #1 accept, #2 reject, #3 accept then cancel (with confirmation)
  const EXPECT = ['accepted', 'rejected', 'cancelled'];
  const waitMin = Math.min(30, Math.max(1, Number(process.env.E2E_TG_WAIT_MIN || 20)));
  orders.forEach((o, i) => console.log(`[live] order #${i + 1} ${o.id} -> please ${['ACCEPT', 'REJECT', 'ACCEPT, then CANCEL + CONFIRM'][i]}`));
  console.log(`[live] waiting up to ${waitMin} min for the presses in the TEST group…`);
  const seen = new Map(orders.map((o) => [o.id, 'pending']));
  let lastOneWhileAccepted = null; // p-last-one observed while #3 was accepted (deducted once?)
  const end = Date.now() + waitMin * 60_000;
  while (Date.now() < end) {
    for (const o of orders) {
      const l = await getDoc(`orderLedger/${o.id}`);
      const d = l?.decision || 'pending';
      if (seen.get(o.id) !== d) {
        seen.set(o.id, d);
        console.log(`[live] ${o.id} -> ${d}${l?.decidedBy?.userId ? ` (by ${l.decidedBy.userId})` : ''}`);
      }
    }
    if (seen.get(orders[2].id) === 'accepted') lastOneWhileAccepted = await stockOf('p-last-one');
    if (orders.every((o, i) => seen.get(o.id) === EXPECT[i])) break;
    // a decision different from the plan is NOT a reason to stop: keep watching until the plan is done or time is up
    await sleep(2000);
  }
  // repeated presses: stock and states must not move any more
  const snapshot = async () => JSON.stringify([await stockOf('p-simple'), await stockOf('p-variants', 'var_red'), await stockOf('p-last-one'), ...(await Promise.all(orders.map(async (o) => (await getDoc(`orders/${o.id}`))?.status)))]);
  const repeatSec = Math.min(600, Math.max(10, Number(process.env.E2E_TG_REPEAT_SEC || 120)));
  const before = await snapshot();
  console.log(`[live] decisions done. NOW press the remaining buttons again / old buttons (repeat test) — watching ${repeatSec}s…`);
  let moved = null;
  for (const stop = Date.now() + repeatSec * 1000; Date.now() < stop;) {
    const now = await snapshot();
    if (now !== before) { moved = now; break; }
    await sleep(2000);
  }

  const out = [];
  const check = (id, name, ok, error) => out.push({ id, name, ok: !!ok, ...(ok ? {} : { error }) });
  const [o1, o2, o3] = await Promise.all(orders.map((o) => getDoc(`orders/${o.id}`)));
  const [l1, l2, l3] = await Promise.all(orders.map((o) => getDoc(`orderLedger/${o.id}`)));
  const admins = String(process.env.E2E_TG_ADMIN_IDS || '').split(',');
  check('LIVE-1', '#1 accepted: status processing, decided by the admin', l1?.decision === 'accepted' && o1?.status === 'processing' && o1?.approval?.state === 'accepted' && admins.includes(String(l1?.decidedBy?.userId)), `decision ${l1?.decision}, status ${o1?.status}`);
  check('LIVE-2', '#2 rejected: status cancelled, nothing deducted', l2?.decision === 'rejected' && o2?.status === 'cancelled' && !(l2?.stockDeductions || []).some((d) => d.applied), `decision ${l2?.decision}, status ${o2?.status}`);
  check('LIVE-3', '#3 accepted then cancelled: status cancelled, restored once', l3?.decision === 'cancelled' && o3?.status === 'cancelled' && (l3?.stockRestored || []).length === 1, `decision ${l3?.decision}, status ${o3?.status}, restored ${(l3?.stockRestored || []).length}`);
  check('LIVE-3b', '#3 while accepted: the last piece was taken (stock 0)', lastOneWhileAccepted === 0, `observed ${lastOneWhileAccepted} (null = the cancel came before a 2 s poll; see the ledger check above)`);
  const appliedQty = (l) => (l?.stockDeductions || []).filter((d) => d.applied).reduce((s, d) => s + Number(d.quantity || d.qty || 0), 0);
  check('LIVE-1b', '#1 deducted exactly once in the ledger (2 pieces)', appliedQty(l1) === 2, `applied ${appliedQty(l1)}`);
  check('LIVE-S1', 'stock p-simple = 10 − 2 (only #1)', (await stockOf('p-simple')) === 8, `stock ${await stockOf('p-simple')}`);
  check('LIVE-S2', 'stock var_red unchanged (#2 rejected)', (await stockOf('p-variants', 'var_red')) === 5, `stock ${await stockOf('p-variants', 'var_red')}`);
  check('LIVE-S3', 'stock p-last-one back to 1 (#3 cancelled, restored once)', (await stockOf('p-last-one')) === 1, `stock ${await stockOf('p-last-one')}`);
  check('LIVE-R', `repeated presses for ${repeatSec}s changed nothing`, moved === null, `changed to ${moved}`);
  // whatever was pressed: stock = initial − what the orders that are accepted NOW took (rejected / cancelled took nothing)
  const ledgers = [l1, l2, l3];
  const taken = { 'p-simple': 0, var_red: 0, 'p-last-one': 0 };
  orders.forEach((o, i) => { if (ledgers[i]?.decision === 'accepted') for (const it of o.items) taken[it.selectedVariant?.id || it.productId] += it.quantity; });
  const inv = [await stockOf('p-simple'), await stockOf('p-variants', 'var_red'), await stockOf('p-last-one')];
  const want = [10 - taken['p-simple'], 5 - taken.var_red, 1 - taken['p-last-one']];
  check('LIVE-INV', `stock matches the decisions actually taken (${want.join('/')})`, JSON.stringify(inv) === JSON.stringify(want), `stock ${inv.join('/')}`);
  for (const r of out) console.log(`${r.ok ? '✔' : '✖'} ${r.id} ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  return out;
}

// ---------------------------------------------------------------- UI suite (real web app in headless Chrome)
async function runUiSuite() {
  const repoRoot = resolvePath(WORKER_ROOT, '../..');
  const base = `http://127.0.0.1:${PORTS.vite}`;
  const only = process.env.E2E_ONLY ? new Set(process.env.E2E_ONLY.split(',')) : null;
  const killTree = (child) => {
    if (child?.pid && child.exitCode === null) {
      try {
        execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {}
    }
  };
  const startVite = async (label, workerUrl) => {
    const log = createWriteStream(join(TMP, `vite-${label}.log`));
    const env = {
      ...process.env,
      // emulator-only dev config, checked by tools/firebase-env-guard.ts before the server starts
      VITE_FIREBASE_TARGET: 'emulator',
      VITE_FIREBASE_PROJECT_ID: PROJECT_ID,
      VITE_FIRESTORE_EMULATOR_HOST: `127.0.0.1:${PORTS.emulator}`,
      VITE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
      VITE_WORKER_URL: workerUrl,
      // this suite tests the order PIPELINE with guest orders (the guest path stays available with this setting; the
      // Google-required checkout is tested by the wheel suite with ORDER_SIGN_IN=google on the Worker)
      VITE_ORDER_SIGN_IN: 'optional',
    };
    const child = spawn(process.execPath, [join(repoRoot, 'node_modules/vite/bin/vite.js'), '--port', String(PORTS.vite), '--strictPort', '--host', '127.0.0.1'], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.pipe(log);
    child.stderr.pipe(log);
    children.push({ label: `vite-${label}`, child });
    await waitReady(`vite-${label}`, base, 90_000);
    return child;
  };
  const waitPortFree = async () => {
    for (let i = 0; i < 50; i++) {
      try {
        await fetch(`${base}/`);
      } catch {
        return;
      }
      await sleep(200);
    }
  };

  const chrome = await launchChrome({ port: PORTS.cdp, tmpDir: TMP, track: (child) => children.push({ label: 'chrome', child }) });
  console.log(`[inner] UI suite: headless ${chrome.exe.split('\\').pop()} (resolver: loopback only), Vite on ${base}`);
  const ctx = {
    base,
    only,
    reseed,
    openTab: () => openTab(PORTS.cdp),
    setUiMode: async (m) => {
      uiMode = m;
      uiHits.clear();
    },
    get: async (path) => {
      const d = await fs.get(path);
      return d.exists ? decodeFields(d.fields) : null;
    },
    countOrdersByPhone: async (phone) =>
      (await fs.runQuery({ from: [{ collectionId: 'orders' }], where: { fieldFilter: { field: { fieldPath: 'address.phone' }, op: 'EQUAL', value: { stringValue: phone } } } })).length,
    // ---- signed-in customers (Auth EMULATOR on 127.0.0.1 only; synthetic accounts) ----
    setUiAuthMode: async (m) => {
      uiAuthMode = m;
    },
    uiAuthLog: () => uiAuthLog.map((l) => ({ ...l })),
    /** a verified email/password account in the Auth emulator + its users/{uid} profile (role customer) */
    createCustomer: async ({ email, password, name }) => {
      const AUTH = `http://127.0.0.1:${PORTS.authEmulator}`;
      const su = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
      });
      const sj = await su.json();
      if (!su.ok || !sj.localId) throw new Error(`auth emulator signUp failed (${su.status})`);
      const up = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ localId: sj.localId, emailVerified: true, displayName: name }),
      });
      if (!up.ok) throw new Error(`auth emulator update failed (${up.status})`);
      const r = await fs.commit([{ update: { name: fs.name(`users/${sj.localId}`), fields: encodeFields({ id: sj.localId, name, email, role: 'customer', orders: [], createdAt: new Date().toISOString() }) } }]);
      if (!r.ok) throw new Error(`users doc failed (${r.status})`);
      return sj.localId;
    },
    resetAuth: async () => {
      const r = await fetch(`http://127.0.0.1:${PORTS.authEmulator}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
      if (!r.ok) throw new Error(`auth emulator reset failed (${r.status})`);
    },
    /** the admin dashboard's status change (storage.ts updateStatus) — server side here */
    setOrderStatus: async (orderId, status) => {
      const r = await fs.commit([{ update: { name: fs.name(`orders/${orderId}`), fields: encodeFields({ status, seenByAdmin: true }) }, updateMask: { fieldPaths: ['status', 'seenByAdmin'] } }]);
      if (!r.ok) throw new Error(`status update failed (${r.status})`);
    },
    /** the delivery record the order Worker writes in ITS ledger when it delivers an order (src/fulfilment.js); the
     *  ledger must already exist (created by the Worker at checkout) — this never creates one */
    recordWorkerDelivery: async (orderId) => {
      const r = await fs.commit([{ update: { name: fs.name(`orderLedger/${orderId}`), fields: encodeFields({ deliveredAt: new Date(), deliveredBy: { source: 'admin', uid: 'e2e' } }) }, updateMask: { fieldPaths: ['deliveredAt', 'deliveredBy'] }, currentDocument: { exists: true } }]);
      if (!r.ok) throw new Error(`delivery record failed (${r.status})`);
    },
    ledger: async (orderId) => {
      const d = await fs.get(`orderLedger/${orderId}`);
      return d.exists ? decodeFields(d.fields) : null;
    },
  };
  const scenarios = buildUiScenarios(ctx);
  let out = [];
  // Phase A: the app talks to the local Worker directly (real CORS preflight from http://127.0.0.1:3000)
  let vite = await startVite('direct', URLS.order);
  out = out.concat(await runUiScenarios(ctx, 'direct Worker', scenarios.A));
  killTree(vite);
  await waitPortFree();
  // Phase B: the app talks to the switchable local proxy
  vite = await startVite('proxy', `${URLS.mock}/ui`);
  out = out.concat(await runUiScenarios(ctx, 'proxy', scenarios.B));
  killTree(vite);
  return out;
}

// ---------------------------------------------------------------- delivery suite (STOCK_POLICY=on_delivery)
async function startDeliveryStack(viteLabel = 'vite-delivery', viteExtra = {}) {
  const repoRoot = resolvePath(WORKER_ROOT, '../..');
  const base = `http://127.0.0.1:${PORTS.vite}`;
  const AUTH = `http://127.0.0.1:${PORTS.authEmulator}`;
  // the admin account exists ONLY in the local Auth emulator; its e-mail is the dashboard's configured admin
  const admin = { email: dashboardAdminEmail(repoRoot), password: `e2e-${randomBytes(9).toString('hex')}` };
  await fetch(`${AUTH}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
  const su = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: admin.email, password: admin.password, returnSecureToken: true }),
  });
  const sj = await su.json();
  if (!su.ok || !sj.localId) throw new Error(`auth emulator signUp failed (${su.status})`);
  const ownerUid = sj.localId;
  // the Login page only accepts verified e-mail addresses (same as the UI suite's synthetic customers)
  const up = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ localId: ownerUid, emailVerified: true, displayName: 'مسؤول اختبار' }),
  });
  if (!up.ok) throw new Error(`auth emulator update failed (${up.status})`);
  const put = async (path, data) => {
    const r = await fs.commit([{ update: { name: fs.name(path), fields: encodeFields(data) } }]);
    if (!r.ok) throw new Error(`put ${path} failed (${r.status})`);
  };
  const reseedAll = async () => {
    await reseed();
    await put('config/roles', { ownerUid });
    await put(`users/${ownerUid}`, { id: ownerUid, name: 'مسؤول اختبار', email: admin.email, role: 'admin', orders: [], createdAt: new Date().toISOString() });
  };
  // Vite: checkout talks to the Worker DIRECTLY (guest, real CORS); the dashboard uses VITE_ORDER_ADMIN_URL = the local
  // proxy, which re-signs the Auth-emulator ID token with the run's TEST key (the Worker refuses unsigned tokens)
  const log = createWriteStream(join(TMP, `${viteLabel}.log`));
  const env = {
    ...process.env,
    VITE_FIREBASE_TARGET: 'emulator', VITE_FIREBASE_PROJECT_ID: PROJECT_ID,
    VITE_FIRESTORE_EMULATOR_HOST: `127.0.0.1:${PORTS.emulator}`, VITE_AUTH_EMULATOR_HOST: `127.0.0.1:${PORTS.authEmulator}`,
    VITE_WORKER_URL: URLS.order, VITE_ORDER_ADMIN_URL: `${URLS.mock}/ui`,
    // guest orders (pipeline tests), as in the UI suite
    VITE_ORDER_SIGN_IN: 'optional',
    ...viteExtra,
  };
  const vite = spawn(process.execPath, [join(repoRoot, 'node_modules/vite/bin/vite.js'), '--port', String(PORTS.vite), '--strictPort', '--host', '127.0.0.1'], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
  vite.stdout.pipe(log);
  vite.stderr.pipe(log);
  children.push({ label: viteLabel, child: vite });
  await waitReady(viteLabel, base, 90_000);
  return { repoRoot, base, admin, ownerUid, put, reseedAll };
}
async function runDeliverySuite() {
  const { base, admin, ownerUid, put, reseedAll } = await startDeliveryStack('vite-delivery');
  await launchChrome({ port: PORTS.cdp, tmpDir: TMP, track: (child) => children.push({ label: 'chrome', child }) });
  console.log(`[inner] delivery suite: Worker STOCK_POLICY=on_delivery, rules on-delivery, Vite ${base}, headless Chrome`);
  return runDeliveryScenarios({
    W: URLS.order, base, tmpDir: TMP, turnstileToken: TURNSTILE_PASS_TOKEN, ownerUid, admin,
    only: process.env.E2E_ONLY ? new Set(process.env.E2E_ONLY.split(',')) : null,
    openTab: () => openTab(PORTS.cdp),
    reseed: reseedAll,
    put,
    get: async (path) => {
      const d = await fs.get(path);
      return d.exists ? decodeFields(d.fields) : null;
    },
    /** what the OLD dashboard (storage.ts updateStatus) writes: the status only */
    directStatus: async (orderId, status) => {
      const r = await fs.commit([{ update: { name: fs.name(`orders/${orderId}`), fields: encodeFields({ status, seenByAdmin: true }) }, updateMask: { fieldPaths: ['status', 'seenByAdmin'] } }]);
      if (!r.ok) throw new Error(`direct status failed (${r.status})`);
    },
    countOrdersByPhone: async (phone) =>
      (await fs.runQuery({ from: [{ collectionId: 'orders' }], where: { fieldFilter: { field: { fieldPath: 'address.phone' }, op: 'EQUAL', value: { stringValue: phone } } } })).length,
    idToken: (uid) => AUTH_SIGNER.idToken({ projectId: PROJECT_ID, uid }),
    forgedToken: (uid) => AUTH_FORGER.idToken({ projectId: PROJECT_ID, uid }),
    triggerCron: async () => { await fetch(`${URLS.order}/__scheduled?cron=*+*+*+*+*`); },
    sinkCalls: async () => (await (await fetch(`${URLS.sink}/calls`, { headers: { 'x-sink-auth': T.read } })).json()).calls || [],
    resetSink: async () => { await fetch(`${URLS.sink}/calls`, { method: 'DELETE', headers: { 'x-sink-auth': T.read } }); },
  });
}

// ---------------------------------------------------------------- visual check + manual preview (delivery stack, Telegram OFF)
async function runVisualSuite() {
  const { base, admin, reseedAll } = await startDeliveryStack('vite-visual');
  await reseedAll();
  await launchChrome({ port: PORTS.cdp, tmpDir: TMP, track: (child) => children.push({ label: 'chrome', child }) });
  const shotsDir = process.env.E2E_SHOTS_DIR || join(TMP, 'visual');
  console.log(`[inner] visual suite: Worker STOCK_POLICY=on_delivery APPROVAL_MODE=off, Vite ${base}, headless Chrome, screenshots ${shotsDir}`);
  return runVisualScenarios({
    base, admin, shotsDir, openTab: () => openTab(PORTS.cdp),
    get: async (path) => { const d = await fs.get(path); return d.exists ? decodeFields(d.fields) : null; },
  });
}
// ---------------------------------------------------------------- store improvements (offers, suggestions) — synthetic showcase
async function seedCatalogue(put) {
  for (const [id, data] of Object.entries(storeCatalogue())) await put(`products/${id}`, { ...data, synthetic: true, isNew: false, rating: 0, reviews: 0 });
}
async function runStoreSuite() {
  const { base, admin, put, reseedAll } = await startDeliveryStack('vite-store');
  await reseedAll();
  await seedCatalogue(put);
  await launchChrome({ port: PORTS.cdp, tmpDir: TMP, track: (child) => children.push({ label: 'chrome', child }) });
  const shotsDir = process.env.E2E_SHOTS_DIR || join(TMP, 'store');
  console.log(`[inner] store suite: Worker STOCK_POLICY=on_delivery APPROVAL_MODE=off PRICE_CHECK_MODE=enforce, Vite ${base}, headless Chrome, screenshots ${shotsDir}`);
  return runStoreScenarios({
    base, admin, shotsDir, openTab: () => openTab(PORTS.cdp),
    get: async (path) => { const d = await fs.get(path); return d.exists ? decodeFields(d.fields) : null; },
  });
}
// ---------------------------------------------------------------- offer timer (siteSettings/offerTimer, rules offer-timer)
async function runTimerSuite() {
  const { base, admin, ownerUid, put, reseedAll } = await startDeliveryStack('vite-timer');
  await reseedAll();
  await seedCatalogue(put);
  await launchChrome({ port: PORTS.cdp, tmpDir: TMP, track: (child) => children.push({ label: 'chrome', child }) });
  // another device: a second browser with its OWN profile (no shared storage, cookies or cache)
  const dev2 = join(TMP, 'device2');
  mkdirSync(dev2, { recursive: true });
  await launchChrome({ port: PORTS.cdp2, tmpDir: dev2, track: (child) => children.push({ label: 'chrome-device2', child }) });
  const shotsDir = process.env.E2E_SHOTS_DIR || join(TMP, 'timer');
  const AUTH = `http://127.0.0.1:${PORTS.authEmulator}`;
  const EMU = `http://127.0.0.1:${PORTS.emulator}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
  console.log(`[inner] timer suite: rules ${RULES_NAME}, Vite ${base}, two headless Chrome profiles, screenshots ${shotsDir}`);
  return runTimerScenarios({
    base, admin, ownerUid, shotsDir,
    openTab: () => openTab(PORTS.cdp),
    openTab2: () => openTab(PORTS.cdp2),
    put,
    get: async (path) => { const d = await fs.get(path); return d.exists ? decodeFields(d.fields) : null; },
    /** every document of the emulator (rules bypassed: emulator owner) -> { path: fields JSON } */
    dumpAll: async () => {
      const out = {};
      const cols = await (await fetch(`${EMU}:listCollectionIds`, { method: 'POST', headers: { authorization: 'Bearer owner', 'content-type': 'application/json' }, body: '{}' })).json();
      for (const c of cols.collectionIds || []) {
        const j = await (await fetch(`${EMU}/${c}?pageSize=500`, { headers: { authorization: 'Bearer owner' } })).json();
        for (const d of j.documents || []) out[d.name.split('/documents/')[1]] = JSON.stringify(d.fields || {});
      }
      return out;
    },
    /** a CUSTOMER account in the Auth emulator (verified e-mail) + its users/{uid} profile */
    customer: async () => {
      const email = `customer-${randomBytes(4).toString('hex')}@example.com`;
      const password = `c-${randomBytes(9).toString('hex')}`;
      const r = await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) })).json();
      if (!r.localId) throw new Error('customer signUp failed');
      await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ localId: r.localId, emailVerified: true, displayName: 'زبون اختبار' }) });
      await put(`users/${r.localId}`, { id: r.localId, name: 'زبون اختبار', email, role: 'customer', orders: [], createdAt: new Date().toISOString() });
      // a fresh token AFTER e-mail verification
      const s = await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) })).json();
      return { uid: r.localId, email, password, idToken: s.idToken || r.idToken };
    },
    /** a write AS a signed-in user through the emulator's REST API (the rules apply) -> HTTP status */
    writeAs: async (idToken, path, fields) => (await fetch(`${EMU}/${path}`, { method: 'PATCH', headers: { ...(idToken ? { authorization: `Bearer ${idToken}` } : {}), 'content-type': 'application/json' }, body: JSON.stringify({ fields }) })).status,
  });
}
// ---------------------------------------------------------------- verified-purchase reviews (final rules, synthetic data)
async function runReviewsSuite() {
  const { base, admin, ownerUid, put, reseedAll } = await startDeliveryStack('vite-reviews');
  const reseedReviews = async () => { await reseedAll(); await seedCatalogue(put); };
  await reseedReviews();
  await launchChrome({ port: PORTS.cdp, tmpDir: TMP, track: (child) => children.push({ label: 'chrome', child }) });
  const shotsDir = process.env.E2E_SHOTS_DIR || join(TMP, 'reviews');
  const AUTH = `http://127.0.0.1:${PORTS.authEmulator}`;
  console.log(`[inner] reviews suite: Worker STOCK_POLICY=on_delivery PRICE_CHECK_MODE=enforce, rules ${RULES_NAME}, Vite ${base}, headless Chrome, screenshots ${shotsDir}`);
  return runReviewScenarios({
    base, admin, ownerUid, shotsDir, W: URLS.order, turnstileToken: TURNSTILE_PASS_TOKEN,
    openTab: () => openTab(PORTS.cdp),
    reseed: reseedReviews,
    get: async (path) => { const d = await fs.get(path); return d.exists ? decodeFields(d.fields) : null; },
    // a raw document (an OLD order the browser wrote before the Worker existed), emulator only
    put: (path, data) => put(path, data),
    idToken: (uid) => AUTH_SIGNER.idToken({ projectId: PROJECT_ID, uid }),
    sinkCalls: async () => (await (await fetch(`${URLS.sink}/calls`, { headers: { 'x-sink-auth': T.read } })).json()).calls || [],
    // a synthetic customer in the local Auth emulator only (verified e-mail, as the Login page requires)
    newCustomer: async (name) => {
      const email = `buyer-${randomBytes(4).toString('hex')}@example.invalid`;
      const password = `e2e-${randomBytes(9).toString('hex')}`;
      const su = await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) })).json();
      if (!su.localId) throw new Error('customer signUp failed');
      await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ localId: su.localId, emailVerified: true, displayName: name }) });
      await put(`users/${su.localId}`, { id: su.localId, name, email, role: 'customer', orders: [], createdAt: new Date().toISOString() });
      return { uid: su.localId, email, password };
    },
  });
}
// the preview's DEMO campaign: clearly fake prizes, local emulator only, never a real campaign / budget / coupon
const DEMO_PRIZES = [
  { id: 'demo-disc-1', type: 'discount', label: 'خصم 1 د.أ', description: 'جائزة تجريبية — ليست حقيقية', icon: '💸', valueJod: 1, unitCostJod: 1, minOrderJod: 5, weight: 3, quantity: 100, costConfirmed: true },
  { id: 'none-1', type: 'none', label: 'حظ أوفر', weight: 2 },
  { id: 'demo-ship', type: 'free_delivery', label: 'توصيل مجاني', description: 'جائزة تجريبية — ليست حقيقية', icon: '🚚', valueJod: 3, unitCostJod: 3, minOrderJod: 5, weight: 2, quantity: 100, costConfirmed: true },
  { id: 'none-2', type: 'none', label: 'حظ أوفر', weight: 2 },
  { id: 'demo-gift', type: 'gift', label: 'هدية تجريبية', description: 'جائزة تجريبية — ليست حقيقية', icon: '🎁', valueJod: 2, unitCostJod: 2, minOrderJod: 5, weight: 2, quantity: 100, costConfirmed: true },
  { id: 'none-3', type: 'none', label: 'حظ أوفر', weight: 2 },
  { id: 'demo-second-4', type: 'discount', label: 'خصم 4 د.أ', description: 'على الطلب الثاني — جائزة تجريبية', icon: '🔁', valueJod: 4, unitCostJod: 4, minOrderJod: 15, appliesTo: 'next_order', weight: 1, quantity: 50, costConfirmed: true },
];
async function seedDemoWheel(put) {
  await put(`wheelCampaigns/${WHEEL_CAMPAIGN_ID}`, {
    active: true, minOrderJod: 5, budgetJod: 2000, giftOnCancel: 'return', prizeValidDays: 7,
    startsAt: '2026-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z',
    terms: 'حملة تجريبية للمعاينة المحلية فقط — الجوائز وهمية ولا قيمة لها، ولا تُرسَل أي جائزة أو كوبون حقيقي.',
    prizes: DEMO_PRIZES,
  });
  for (const p of DEMO_PRIZES) if (p.type !== 'none') await put(`wheelPool/${WHEEL_CAMPAIGN_ID}_${p.id}`, { remaining: p.quantity });
}
async function runPreview() {
  // demo wheel: the site in VITE_WHEEL_MODE=test (never shown by a production build) and the browser's calls through the
  // local TEST re-signing proxy, exactly as in the wheel suite
  const { base, admin, reseedAll, put } = await startDeliveryStack('vite-preview', PREVIEW_WHEEL ? { VITE_WHEEL_MODE: 'test', VITE_WORKER_URL: `${URLS.mock}/ui` } : {});
  await reseedAll();
  // the synthetic showcase catalogue (offers, suggestions) next to the fixtures
  await seedCatalogue(put);
  if (PREVIEW_WHEEL) await seedDemoWheel(put);
  if (process.env.E2E_PREVIEW_CHECK === '1') {
    // self-check instead of waiting for a human: the demo wheel on a phone and a desktop
    await launchChrome({ port: PORTS.cdp, tmpDir: TMP, track: (child) => children.push({ label: 'chrome', child }) });
    return runPreviewWheelCheck({
      base, shotsDir: process.env.E2E_SHOTS_DIR || join(TMP, 'preview-wheel'), openTab: () => openTab(PORTS.cdp),
      guestSpins: async () => (await fs.runQuery({ from: [{ collectionId: 'wheelGuestSpins' }] })),
      // layout check only: the REAL opening campaign's names (12 slots) in the LOCAL emulator — nothing is saved elsewhere
      seedLaunchLabels: async () => {
        const { launchCampaign } = await import('../../../../src/services/wheelAdmin.ts');
        const c = launchCampaign(new Date());
        await put(`wheelCampaigns/${WHEEL_CAMPAIGN_ID}`, { ...c, terms: 'فحص تصميم محلي فقط — ليست حملة حقيقية.' });
        for (const p of c.prizes) if (p.type !== 'none') await put(`wheelPool/${WHEEL_CAMPAIGN_ID}_${p.id}`, { remaining: p.quantity || 0 });
      },
      restoreDemo: () => seedDemoWheel(put),
    });
  }
  const minutes = Math.min(Math.max(Number(process.env.E2E_PREVIEW_MINUTES) || 180, 5), 600);
  let stop;
  const stopped = new Promise((r) => { stop = r; });
  // a local STOP address (127.0.0.1 only): ends the preview through the normal clean-up (no orphan emulator / workerd)
  const stopSrv = http.createServer((req, res) => { res.end('preview stopping - you can close this tab'); stop('stop address'); });
  await new Promise((r) => stopSrv.listen(0, '127.0.0.1', r));
  const mask = (e) => String(e).replace(/^(.).*(@.*)$/, '$1***$2');
  console.log('[inner] ================= LOCAL PREVIEW READY =================');
  console.log(`[inner] site (guest checkout on):  ${base}/#/`);
  console.log(`[inner] admin dashboard:           ${base}/#/login   e-mail ${mask(admin.email)} (the dashboard admin address)   password ${admin.password}`);
  console.log('[inner]   (this account exists ONLY in the local Auth emulator of this run; a new password every run)');
  console.log(`[inner] order Worker:              ${URLS.order}/   STOCK_POLICY=on_delivery, APPROVAL_MODE=off (Telegram -> local sink, no buttons)`);
  console.log(PREVIEW_WHEEL ? `[inner] prize wheel (DEMO):         opens by itself on the first visit of ${base}/#/ (or the wheel button); fake prizes, local only` : '[inner] prize wheel:                off (E2E_PREVIEW_WHEEL=off)');
  console.log(`[inner] STOP the preview:          http://127.0.0.1:${stopSrv.address().port}/   (or it stops by itself after ${minutes} min)`);
  console.log('[inner] ========================================================');
  const how = await Promise.race([stopped, sleep(minutes * 60_000).then(() => 'time limit')]);
  stopSrv.close();
  console.log(`[inner] preview stopped (${how})`);
  return [{ id: 'PREVIEW', name: `local preview (${how})`, ok: true }];
}

// ---------------------------------------------------------------- wheel suite (WHEEL_MODE=test, VITE_WHEEL_MODE=test)
// E2E_WHEEL_MODE=live: the same suite with the production mode on both sides (Worker + Vite)
const E2E_WHEEL_MODE = process.env.E2E_WHEEL_MODE === 'live' ? 'live' : 'test';
async function runWheelSuite() {
  const repoRoot = resolvePath(WORKER_ROOT, '../..');
  const base = `http://127.0.0.1:${PORTS.vite}`;
  const AUTH = `http://127.0.0.1:${PORTS.authEmulator}`;
  const authPost = async (path, body, owner = false) => {
    const r = await fetch(`${AUTH}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(owner ? { authorization: 'Bearer owner' } : {}) }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`auth emulator ${path.split('/').pop()} failed (${r.status})`);
    return j;
  };
  await fetch(`${AUTH}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
  const admin = { email: dashboardAdminEmail(repoRoot), password: `e2e-${randomBytes(9).toString('hex')}` };
  const sa = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key', { email: admin.email, password: admin.password, returnSecureToken: true });
  await authPost(`/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, { localId: sa.localId, emailVerified: true, displayName: 'مسؤول اختبار' }, true);
  const ownerUid = sa.localId;
  const put = async (path, data) => {
    const r = await fs.commit([{ update: { name: fs.name(path), fields: encodeFields(data) } }]);
    if (!r.ok) throw new Error(`put ${path} failed (${r.status})`);
  };
  const reseedAll = async () => {
    await reseed();
    await put('config/roles', { ownerUid });
    await put(`users/${ownerUid}`, { id: ownerUid, name: 'مسؤول اختبار', email: admin.email, role: 'admin', orders: [], createdAt: new Date().toISOString() });
    // synthetic products for the minimum checks (14.99 / exactly 15 JOD)
    await put('products/p-1499', { name: 'منتج اختبار 14.99', price: 14.99, stock: 20, category: 'Stationery' });
    await put('products/p-15', { name: 'منتج اختبار 15', price: 15, stock: 20, category: 'Stationery' });
    // every scenario sets its own TEST campaign (setCampaign); a neutral default here
    await setCampaign([{ id: 'test-a', type: 'discount', label: 'خصم تجريبي', valueJod: 1, weight: 1, quantity: 3 }, { id: 'none-1', type: 'none', label: 'حظ أوفر', weight: 1 }]);
    for (const [uid, u] of googleUsers) await put(`users/${uid}`, u);
  };
  /** TEST campaign (never a real one): the slots in wheel order; every prize gets its quantity in the pool */
  const setCampaign = async (prizes, extra = {}) => {
    await put(`wheelCampaigns/${WHEEL_CAMPAIGN_ID}`, {
      active: true, minOrderJod: 5, budgetJod: 500, giftOnCancel: 'return', prizeValidDays: 7,
      startsAt: '2026-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z', terms: 'شروط تجريبية للاختبار المحلي فقط — ليست حملة حقيقية.',
      prizes, ...extra,
    });
    for (const p of prizes) if (p.type !== 'none') await put(`wheelPool/${WHEEL_CAMPAIGN_ID}_${p.id}`, { remaining: p.quantity ?? 3 });
  };
  const googleUsers = new Map();
  const log = createWriteStream(join(TMP, 'vite-wheel.log'));
  const env = {
    ...process.env,
    VITE_FIREBASE_TARGET: 'emulator', VITE_FIREBASE_PROJECT_ID: PROJECT_ID,
    VITE_FIRESTORE_EMULATOR_HOST: `127.0.0.1:${PORTS.emulator}`, VITE_AUTH_EMULATOR_HOST: `127.0.0.1:${PORTS.authEmulator}`,
    // the browser's ID tokens go through the TEST re-signing proxy (the Worker refuses the emulator's unsigned tokens)
    VITE_WORKER_URL: `${URLS.mock}/ui`, VITE_ORDER_ADMIN_URL: `${URLS.mock}/ui`,
    VITE_WHEEL_MODE: E2E_WHEEL_MODE,
    // this suite tests the Google-REQUIRED checkout (the Worker runs ORDER_SIGN_IN=google): opt in explicitly, since a
    // guest checkout is now the site's default
    VITE_ORDER_SIGN_IN: 'google',
  };
  const vite = spawn(process.execPath, [join(repoRoot, 'node_modules/vite/bin/vite.js'), '--port', String(PORTS.vite), '--strictPort', '--host', '127.0.0.1'], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
  vite.stdout.pipe(log);
  vite.stderr.pipe(log);
  children.push({ label: 'vite-wheel', child: vite });
  await waitReady('vite-wheel', base, 90_000);
  await launchChrome({ port: PORTS.cdp, tmpDir: TMP, track: (child) => children.push({ label: 'chrome', child }) });
  uiMode = 'pass';
  uiAuthMode = 'resign';
  console.log(`[inner] wheel suite: Worker WHEEL_MODE=${E2E_WHEEL_MODE} (campaign ${WHEEL_CAMPAIGN_ID}), rules ${RULES_NAME}, Vite ${base} with VITE_WHEEL_MODE=${E2E_WHEEL_MODE}, headless Chrome`);
  return runWheelScenarios({
    base, admin, ownerUid,
    shotsDir: process.env.E2E_SHOTS_DIR || join(TMP, 'shots'),
    only: process.env.E2E_ONLY ? new Set(process.env.E2E_ONLY.split(',')) : null,
    openTab: () => openTab(PORTS.cdp),
    // the Google sign-in POPUP the app opens (Auth EMULATOR's own sign-in page, 127.0.0.1 only)
    attachPopup: (ms) => attachTo(PORTS.cdp, /\/emulator\/auth\/handler/, ms),
    popupOpen: () => pageOpen(PORTS.cdp, /\/emulator\/auth\/handler/),
    closePopup: async () => {
      const list = await (await fetch(`http://127.0.0.1:${PORTS.cdp}/json/list`)).json();
      for (const x of list) if (x.type === 'page' && /\/emulator\/auth\/handler/.test(x.url)) await fetch(`http://127.0.0.1:${PORTS.cdp}/json/close/${x.id}`);
    },
    setCampaign,
    wheelMode: E2E_WHEEL_MODE,
    put,
    triggerCron: async () => { await fetch(`${URLS.order}/__scheduled?cron=*+*+*+*+*`); },
    countSpins: async () => (await fs.runQuery({ from: [{ collectionId: 'wheelSpins' }] })).length,
    // spins made WITHOUT an account (stored under the browser's ticket hash)
    guestSpins: async () => (await fs.runQuery({ from: [{ collectionId: 'wheelGuestSpins' }] })).map((d) => decodeFields(d.fields)),
    // the Worker as the browser reaches it (CORS test proxy, no token added)
    workerUrl: `${URLS.mock}/ui`,
    reseed: reseedAll,
    get: async (path) => {
      const d = await fs.get(path);
      return d.exists ? decodeFields(d.fields) : null;
    },
    countOrders: async () => (await fs.runQuery({ from: [{ collectionId: 'orders' }] })).length,
    /** a Google-linked account in the Auth EMULATOR (provider google.com, verified e-mail) + a password for the Login form */
    createGoogleCustomer: async ({ email, password, name }) => {
      const sub = `g${randomBytes(8).toString('hex')}`;
      const idp = await authPost('/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=demo-api-key', {
        postBody: `id_token=${encodeURIComponent(JSON.stringify({ sub, email, email_verified: true, name }))}&providerId=google.com`,
        requestUri: 'http://localhost', returnSecureToken: true, returnIdpCredential: true,
      });
      await authPost(`/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, { localId: idp.localId, password, emailVerified: true, displayName: name }, true);
      const u = { id: idp.localId, name, email, role: 'customer', orders: [], createdAt: new Date().toISOString() };
      googleUsers.set(idp.localId, u);
      await put(`users/${idp.localId}`, u);
      return idp.localId;
    },
    sinkCalls: async () => (await (await fetch(`${URLS.sink}/calls`, { headers: { 'x-sink-auth': T.read } })).json()).calls || [],
  });
}

// ---------------------------------------------------------------- run
let results = [];
let cpu = null;
let fatal = null;
try {
  await new Promise((r) => mock.listen(PORTS.mock, '127.0.0.1', r));
  await loadCompatRules();
  mkdirSync(join(TMP, 'state-sink'), { recursive: true });
  mkdirSync(join(TMP, 'state-order'), { recursive: true });
  startWrangler('sink', FILES.sinkToml, PORTS.sink, PORTS.sinkInspector, {
    SINK_TELEGRAM_TOKEN: T.tg, SINK_SENDGRID_KEY: T.sg, SINK_READ_TOKEN: T.read,
  });
  startWrangler('order', FILES.orderToml, PORTS.order, PORTS.orderInspector, {
    TELEGRAM_BOT_TOKEN: T.tg, SENDGRID_API_KEY: T.sg, WORKER_AUTH_TOKEN: T.worker,
    // UI suite: the current web app sends no Turnstile token -> Phase 1 production mode (log), for this run only
    ...(SUITE === 'ui' ? { TURNSTILE_MODE: 'log' } : {}),
    // stock on delivery (production settings except Turnstile: the local web app sends no token) + the rollback sync
    ...(SUITE === 'delivery' ? { STOCK_POLICY: 'on_delivery', PRICE_CHECK_MODE: 'enforce', TURNSTILE_MODE: 'log', SYNC_DIRECT_STATUS: 'true' } : {}),
    // visual check + manual preview: the owner's FINAL policy (orders accepted automatically, stock on delivery, Telegram
    // notifications only) — production settings except Turnstile (the local web app sends no token)
    ...(SUITE === 'visual' || SUITE === 'preview' || SUITE === 'store' || SUITE === 'reviews' || SUITE === 'timer' ? { STOCK_POLICY: 'on_delivery', APPROVAL_MODE: 'off', PRICE_CHECK_MODE: 'enforce', TURNSTILE_MODE: 'log' } : {}),
    // preview: the DEMO prize wheel (TEST mode, local demo campaign, a random per-run phone secret never written anywhere;
    // a generous guest-spin limit so a person can try it again and again)
    // the harness changes campaigns / pools DIRECTLY in the emulator (behind the Worker): no /wheel/public memory copy here
    // (production: 10 min, dropped by every change made through the Worker — test/unit/read-savings.test.mjs)
    WHEEL_PUBLIC_CACHE_MS: '0',
    ...(PREVIEW_WHEEL ? { WHEEL_MODE: 'test', WHEEL_CAMPAIGN: WHEEL_CAMPAIGN_ID, WHEEL_PHONE_SECRET: randomBytes(32).toString('hex'), WHEEL_GUEST_PER_IP_DAY: '200' } : {}),
    // prize wheel: TEST mode with a TEST campaign, a random per-run HMAC secret (never written anywhere), production
    // settings otherwise (except Turnstile: the local web app sends no token)
    ...(SUITE === 'wheel' ? { STOCK_POLICY: 'on_delivery', PRICE_CHECK_MODE: 'enforce', TURNSTILE_MODE: 'log', ORDER_SIGN_IN: 'google', WHEEL_MODE: E2E_WHEEL_MODE, WHEEL_CAMPAIGN: WHEEL_CAMPAIGN_ID, WHEEL_PHONE_SECRET: randomBytes(36).toString('base64url') } : {}),
    ...(SUITE === 'approval' || SUITE === 'auto' ? {
      APPROVAL_MODE: 'telegram', TELEGRAM_CHAT_ID: APPROVAL.chatId, TELEGRAM_ADMIN_USER_IDS: APPROVAL.adminIds.join(','),
      TELEGRAM_WEBHOOK_SECRET: T.webhook, PRICE_CHECK_MODE: 'enforce',
    } : {}),
    // smart auto-approval: the server ceiling ON for this suite only (the approval suite keeps it OFF: A17)
    ...(SUITE === 'auto' ? {
      AUTO_APPROVAL_MODE: 'on', AUTO_APPROVAL_HASH_SECRET: T.autoHash, AUTO_APPROVAL_CACHE_MS: '0',
      AUTO_APPROVAL_RECOVER_AFTER_MS: String(AUTO_RECOVER_MS),
    } : {}),
    ...(LIVE ? {
      APPROVAL_MODE: 'telegram', TELEGRAM_API_BASE: 'http://127.0.0.1:8790/telegram', TELEGRAM_BOT_TOKEN: LIVE.secret,
      TELEGRAM_CHAT_ID: LIVE.chatId, TELEGRAM_ADMIN_USER_IDS: LIVE.adminIds.join(','), TELEGRAM_WEBHOOK_SECRET: LIVE.secret,
      PRICE_CHECK_MODE: 'enforce',
    } : {}),
  }, ['--test-scheduled']);
  await waitReady('sink', URLS.sink);
  await waitReady('order', URLS.order);
  const cfgCheck = await (await fetch(`${URLS.order}/`)).json();
  if (!cfgCheck.ok) throw new Error(`order Worker refused its config: ${JSON.stringify(cfgCheck)}`);
  console.log(`[inner] emulator, sink, order Worker and Turnstile mock up on 127.0.0.1 (${Object.values(PORTS).join(', ')})`);

  if (CPU_MODE) {
    // throw-away RSA key, generated here, never written to disk, only for the local signing probe
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\r?\n/g, '\\n');
    startWrangler('probe', FILES.probeToml, PORTS.probe, PORTS.probeInspector, { PROBE_PRIVATE_KEY: pem });
    await waitReady('probe', URLS.probe);
    const pidOf = (label) => children.find((c) => c.label === label).child.pid;
    const orderPids = workerdUnder(pidOf('order'));
    const probePids = workerdUnder(pidOf('probe'));
    if (!orderPids.length || !probePids.length) throw new Error('workerd processes not found for CPU sampling');
    console.log(`[inner] CPU mode: sampling workerd pids order=${orderPids.join(',')} probe=${probePids.join(',')}`);
    cpu = await measureCpu({
      W: URLS.order, S: URLS.sink, sinkAuth: { 'x-sink-auth': T.read }, probeUrl: URLS.probe, orderPids, probePids,
      turnstileToken: TURNSTILE_PASS_TOKEN, reseed,
      get: async (path) => {
        const d = await fs.get(path);
        return d.exists ? decodeFields(d.fields) : null;
      },
      // TEST-signed ID tokens (keys served by the local mock's /jwks)
      idToken: (uid) => AUTH_SIGNER.idToken({ projectId: PROJECT_ID, uid }),
    });
  } else if (SUITE === 'ui') {
    results = await runUiSuite();
  } else if (SUITE === 'delivery') {
    results = await runDeliverySuite();
  } else if (SUITE === 'visual') {
    results = await runVisualSuite();
  } else if (SUITE === 'store') {
    results = await runStoreSuite();
  } else if (SUITE === 'reviews') {
    results = await runReviewsSuite();
  } else if (SUITE === 'timer') {
    results = await runTimerSuite();
  } else if (SUITE === 'preview') {
    results = await runPreview();
  } else if (SUITE === 'wheel') {
    results = await runWheelSuite();
  } else if (SUITE === 'approval-live') {
    results = await runLiveApproval();
  } else if (SUITE === 'auto') {
    const getDoc = async (path) => {
      const d = await fs.get(path);
      return d.exists ? decodeFields(d.fields) : null;
    };
    results = await runAutoScenarios({
      label: 'local-e2e auto-approval', projectId: PROJECT_ID, W: URLS.order, S: URLS.sink, sinkAuth: { 'x-sink-auth': T.read },
      turnstileToken: TURNSTILE_PASS_TOKEN, get: getDoc, reseed, setAutoSwitch,
      only: process.env.E2E_ONLY ? new Set(process.env.E2E_ONLY.split(',')) : null,
      webhookSecret: T.webhook, ...APPROVAL,
      createBudget: { limit: 18, windowMs: 61_000 },
      triggerCron: async () => { await fetch(`${URLS.order}/__scheduled?cron=*+*+*+*+*`); },
      recoverWaitMs: AUTO_RECOVER_MS + 500,
    });
  } else if (SUITE === 'approval') {
    const getDoc = async (path) => {
      const d = await fs.get(path);
      return d.exists ? decodeFields(d.fields) : null;
    };
    results = await runApprovalScenarios({
      setAutoSwitch, // A17: the dashboard switch alone (server ceiling off) never auto-accepts
      label: 'local-e2e approval', projectId: PROJECT_ID, W: URLS.order, S: URLS.sink, sinkAuth: { 'x-sink-auth': T.read },
      turnstileToken: TURNSTILE_PASS_TOKEN, get: getDoc, reseed,
      only: process.env.E2E_ONLY ? new Set(process.env.E2E_ONLY.split(',')) : null,
      webhookSecret: T.webhook, ...APPROVAL,
      createBudget: { limit: 18, windowMs: 61_000 },
      triggerCron: async () => { await fetch(`${URLS.order}/__scheduled?cron=*+*+*+*+*`); },
      cronWaitMs: 60_000,
      // test-only stock change between order and acceptance (an admin editing the product)
      setStock: async (pid, vid, value) => {
        const p = await getDoc(`products/${pid}`);
        const fields = vid ? { variants: p.variants.map((v) => (v.id === vid ? { ...v, stock: value } : v)) } : { stock: value };
        const r = await fs.commit([{ update: { name: fs.name(`products/${pid}`), fields: encodeFields(fields) }, updateMask: { fieldPaths: Object.keys(fields) } }]);
        if (!r.ok) throw new Error(`setStock failed (${r.status})`);
      },
      // an order document WITHOUT ledger: what the old Checkout / Worker v1 wrote
      seedLegacyOrder: async (o) => {
        const r = await fs.commit([{ update: { name: fs.name(`orders/${o.id}`), fields: encodeFields({ ...o, status: 'new', seenByAdmin: false }) }, currentDocument: { exists: false } }]);
        if (!r.ok) throw new Error(`seedLegacyOrder failed (${r.status})`);
      },
    });
  } else {
    const suite = SUITE; // all | scenarios (S01–S12) | submit (S13–S27)
    const only = process.env.E2E_ONLY ? new Set(process.env.E2E_ONLY.split(',')) : null;
    if (suite !== 'submit') results = await runScenarios({
    label: 'local-e2e',
    projectId: PROJECT_ID,
    W: URLS.order,
    S: URLS.sink,
    sinkAuth: { 'x-sink-auth': T.read },
    turnstileToken: TURNSTILE_PASS_TOKEN,
    get: async (path) => {
      const d = await fs.get(path);
      return d.exists ? decodeFields(d.fields) : null;
    },
    reseed,
    browserApp: async () => {
      const { initializeApp, deleteApp } = await import('firebase/app');
      const { getFirestore, connectFirestoreEmulator } = await import('firebase/firestore');
      const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'demo-local-e2e-key', appId: '1:000000000000:web:locale2e' }, `local-browser-${Date.now()}`);
      const db = getFirestore(app);
      connectFirestoreEmulator(db, '127.0.0.1', PORTS.emulator);
      return { db, done: () => deleteApp(app) };
    },
    triggerCron: async () => {
      await fetch(`${URLS.order}/__scheduled?cron=*+*+*+*+*`);
    },
    cronWaitMs: 30_000,
    cronStepMs: 1_000,
    createBudget: { limit: 18, windowMs: 61_000 }, // wrangler.order.toml: CREATE_RATE_LIMITER 20 / 60 s
    skipCron: false,
    skipBrowser: false,
    only,
    // S40–S45: local simulation of the staging test users — test-signed ID tokens for this run's demo project
    // (staging uses real Firebase Auth users from staging/auth-users.mjs; nothing to delete here)
    users: {
      create: async (label) => {
        const uid = `loc${label}${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
        return { uid, email: `${uid}@example.invalid`, idToken: await AUTH_SIGNER.idToken({ projectId: PROJECT_ID, uid }) };
      },
      forged: () => AUTH_FORGER.idToken({ projectId: PROJECT_ID, uid: 'forged-uid' }),
    },
  });
    if (suite !== 'scenarios') {
      if (results.length) await sleep(62_000); // let S10's deliberate burst leave the per-IP rate-limit window
      results = results.concat(await runSubmitScenarios({
        W: URLS.order, MOCK: URLS.mock, turnstileToken: TURNSTILE_PASS_TOKEN, reseed, only,
        // signed-in customers: test-signed ID tokens for this run's demo project (and forgeries)
        idToken: (uid, o = {}) => AUTH_SIGNER.idToken({ projectId: PROJECT_ID, uid, ...o }),
        forgedToken: (uid) => AUTH_FORGER.idToken({ projectId: PROJECT_ID, uid }),
        // a browser-style order document WITHOUT a ledger entry (what the current Checkout writes directly)
        seedOrderDoc: async (o) => {
          const r = await fs.commit([{ update: { name: fs.name(`orders/${o.id}`), fields: encodeFields({ ...o, status: 'new', seenByAdmin: false }) }, currentDocument: { exists: false } }]);
          if (!r.ok) throw new Error(`seedOrderDoc failed (${r.status})`);
        },
        get: async (path) => {
          const d = await fs.get(path);
          return d.exists ? decodeFields(d.fields) : null;
        },
      }));
    }
  }
} catch (e) {
  fatal = String(e?.message || e);
  console.error(`[inner] FATAL: ${fatal}`);
} finally {
  stopChildren();
  mock.closeAllConnections?.(); // includes /chaos/hang sockets
  await new Promise((r) => mock.close(() => r()));
}

writeFileSync(process.env.E2E_RESULT_FILE, JSON.stringify({ mode: CPU_MODE ? 'cpu' : 'scenarios', results, cpu, fatal, mock: mockCalls }, null, 2));
const incomplete = CPU_MODE ? !cpu : results.length === 0 || results.some((r) => !r.ok);
process.exit(fatal || incomplete || mockCalls.unexpected.length ? 1 : 0);
