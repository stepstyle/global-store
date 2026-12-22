// Meta «Purchase» on delivery through the Conversions API — LOCAL ONLY: the real Worker (src/index.js), the Firestore
// EMULATOR (demo- project) and a MOCK Conversions API on 127.0.0.1 (test/helpers.mjs). No real Meta request is possible
// (a local Worker refuses any META_CAPI_URL that is not loopback) and the token is a fake string.
//   firebase emulators:exec --only firestore --project demo-dairsharaf-orders --config test/firebase.json \
//     "node --test --test-concurrency=1 test/meta-purchase.test.mjs"
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  startMockServices, makeEnv, callWorker, clearDb, seedProducts, putDoc, getDecoded, productStock, PROJECT_ID, runCron, adminDb,
} from './helpers.mjs';
import { checkoutOrder, line, makeOrderId } from './fixtures.mjs';
import { makeTestSigner } from './token-signer.mjs';
import { loadConfig } from '../src/config.js';
import { encodeFields } from '../src/firestore.js';

const OWNER = 'owner-uid-0001';
const CUSTOMER = 'customer-uid-0004';
const FAKE_TOKEN = 'test-capi-token-NOT-REAL-000000000001';
const PIXEL = '123456789012345';
const FBP = 'fb.1.1734900000000.5550001112';
const FBC = 'fb.1.1734900000000.IwAR0TestClickId_abc-123';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Instagram 350.0';
let mock;
let signer;
const env = (o = {}) => makeEnv(mock.url, {
  STOCK_POLICY: 'on_delivery', STOCK_MODE: 'apply',
  META_CAPI_MODE: 'live', META_CAPI_URL: `${mock.url}/meta`, META_PIXEL_ID: PIXEL, META_CAPI_TOKEN: FAKE_TOKEN,
  META_CAPI_RETRY_BASE_MS: '0', META_CAPI_TIMEOUT_MS: '1000', META_CAPI_LEASE_MS: '1500',
  ...o,
});
const logs = [];
const origLog = console.log;

before(async () => {
  mock = await startMockServices();
  signer = await makeTestSigner('kid-meta');
  console.log = (...a) => { logs.push(a.join(' ')); };
});
after(async () => { console.log = origLog; await mock?.close(); });
beforeEach(async () => {
  mock.reset();
  logs.length = 0;
  mock.state.jwks = { keys: [signer.jwk] };
  await clearDb();
  await seedProducts();
  await putDoc('config/roles', { ownerUid: OWNER });
});

const sha = (s) => createHash('sha256').update(s).digest('hex');
const token = (uid = OWNER) => signer.idToken({ projectId: PROJECT_ID, uid });
const KEY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const newKey = () => Array.from({ length: 24 }, () => KEY_ALPHABET[Math.floor(Math.random() * 32)]).join('');
const ledger = (id) => getDecoded(`orderLedger/${id}`);
const metaCalls = () => mock.state.meta.calls;

/** a checkout order sent like the site sends it: the order + (outside it) tracking-key hash + Meta consent data */
async function place({ items, payment = 'cod', consent = true, fbp = FBP, fbc = FBC, e = env(), key = newKey(), metaMatch } = {}) {
  const o = checkoutOrder({ id: makeOrderId(), items, payment });
  const mm = metaMatch !== undefined ? metaMatch : consent ? { consent: 'granted', ...(fbp ? { fbp } : {}), ...(fbc ? { fbc } : {}) } : undefined;
  const r = await callWorker(e, {
    method: 'POST', path: '/create-order',
    headers: { 'user-agent': UA, 'cf-connecting-ip': '203.0.113.7' },
    body: { order: o, trackingKeyHash: sha(`trk1:${key}`), ...(mm ? { metaMatch: mm } : {}) },
  });
  assert.equal(r.status, 200, r.text);
  return { o, key };
}
async function setStatus(orderId, status, { confirmReturn, e = env() } = {}) {
  return callWorker(e, { method: 'POST', path: `/admin/orders/${encodeURIComponent(orderId)}/status`, headers: { origin: 'https://dairsharaf.com', authorization: `Bearer ${await token()}` }, body: { status, ...(confirmReturn === undefined ? {} : { confirmReturn }) } });
}
async function deliver(orderId, e = env()) {
  const r = await setStatus(orderId, 'delivered', { e });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.result, 'changed');
  return r;
}
async function patchLedger(id, fields) {
  const fs = adminDb();
  const r = await fs.commit([{ update: { name: fs.name(`orderLedger/${id}`), fields: encodeFields(fields) }, updateMask: { fieldPaths: Object.keys(fields) } }]);
  assert.ok(r.ok, JSON.stringify(r.data));
}
/** no personal or order-identifying data anywhere in what Meta received */
function assertNoPersonalData(call, o) {
  const raw = JSON.stringify(call.body) + call.url;
  for (const s of [o.id, o.address.phone, o.address.fullName, o.address.street, o.customerEmail, o.note, '0791234567', 'Test Buyer']) {
    assert.ok(!raw.includes(s), `Meta must not receive "${s}"`);
  }
  assert.ok(!raw.includes(FAKE_TOKEN), 'the token travels in the Authorization header only, never in the URL / body');
  const ev = call.body.data[0];
  assert.deepEqual(Object.keys(ev.user_data).sort().filter((k) => !['fbp', 'fbc', 'client_ip_address', 'client_user_agent'].includes(k)), [], 'user_data allow-list');
  for (const k of ['em', 'ph', 'fn', 'ln', 'ct', 'st', 'zp', 'country', 'external_id']) assert.equal(ev.user_data[k], undefined, k);
}

// --------------------------------------------------------------------------------------------------------------------
test('P1. creation with consent: matching data kept on the ledger only; nothing is sent at creation / approval / shipping', async () => {
  const { o } = await place();
  const L = await ledger(o.id);
  assert.equal(L.metaMatch.consent, 'granted');
  assert.equal(L.metaMatch.fbp, FBP);
  assert.equal(L.metaMatch.fbc, FBC);
  assert.equal(L.metaMatch.ip, '203.0.113.7');
  assert.equal(L.metaMatch.ua, UA);
  const O = await getDecoded(`orders/${o.id}`);
  assert.equal(O.metaMatch, undefined, 'never on the order document (readable by the customer / admin)');
  assert.equal(L.metaPurchase, undefined, 'no Purchase record before delivery');
  await runCron(env());
  for (const s of ['processing', 'shipped']) {
    assert.equal((await setStatus(o.id, s)).status, 200);
    await runCron(env());
  }
  assert.equal(metaCalls().length, 0, 'no Purchase at creation, acceptance, processing or shipping');
  assert.equal((await ledger(o.id)).metaPurchase, undefined);
});

test('P2. creation WITHOUT consent (refused / no choice): { consent: none } and no matching data; malformed fbp/fbc dropped', async () => {
  const { o } = await place({ consent: false });
  assert.deepEqual((await ledger(o.id)).metaMatch, { consent: 'none' });
  const { o: o2 } = await place({ metaMatch: { consent: 'denied', fbp: FBP } });
  assert.deepEqual((await ledger(o2.id)).metaMatch, { consent: 'none' });
  const { o: o3 } = await place({ metaMatch: { consent: 'granted', fbp: 'fb.1.x.<script>', fbc: 'phone:+962791234567' } });
  const L3 = await ledger(o3.id);
  assert.equal(L3.metaMatch.consent, 'granted');
  assert.equal(L3.metaMatch.fbp, undefined);
  assert.equal(L3.metaMatch.fbc, undefined);
});

test('P3. COD delivered: ONE Purchase, value = products after discounts WITHOUT delivery, JOD, hashed event id, no personal data', async () => {
  const { o } = await place();
  // default cart: 2 × 2.5 + 1 × 3 = 8, volume discount 10 % (3 items) = 0.8, delivery 1 -> total 8.2; Purchase value 7.2
  assert.equal(o.total, 8.2);
  await deliver(o.id);
  assert.equal(await productStock('p-simple'), 8, 'stock deducted exactly as before');
  const L = await ledger(o.id);
  assert.equal(L.metaPurchase.state, 'pending');
  assert.equal(L.metaPurchase.value, 7.2);
  assert.equal(L.metaPurchase.currency, 'JOD');
  assert.equal(L.metaPurchase.eventId, `purchase_${sha(o.id)}`);
  assert.equal(metaCalls().length, 0, 'never sent from the delivery request itself');
  const c = await runCron(env());
  assert.equal(c.meta.sent, 1);
  assert.equal(metaCalls().length, 1);
  const call = metaCalls()[0];
  assert.equal(call.pixelId, PIXEL);
  assert.equal(call.auth, `Bearer ${FAKE_TOKEN}`);
  const ev = call.body.data[0];
  assert.equal(ev.event_name, 'Purchase');
  assert.equal(ev.event_id, `purchase_${sha(o.id)}`);
  assert.equal(ev.action_source, 'website');
  assert.equal(ev.event_source_url, 'https://dairsharaf.com/');
  assert.equal(ev.custom_data.value, 7.2);
  assert.equal(ev.custom_data.currency, 'JOD');
  assert.equal(ev.custom_data.num_items, 3);
  assert.deepEqual(ev.custom_data.contents, [{ id: 'p-simple', quantity: 2, item_price: 2.5 }, { id: 'p-variants', quantity: 1, item_price: 3 }]);
  assert.deepEqual(ev.user_data, { fbp: FBP, fbc: FBC, client_ip_address: '203.0.113.7', client_user_agent: UA });
  assert.equal(call.body.test_event_code, undefined, 'live mode: no test code');
  assertNoPersonalData(call, o);
  const L2 = await ledger(o.id);
  assert.equal(L2.metaPurchase.state, 'sent');
  assert.equal(L2.metaPurchase.sent, true);
  assert.equal(L2.metaMatch.fbp, undefined, 'matching data deleted once sent');
  assert.equal(L2.metaMatch.ip, undefined);
  assert.equal(L2.metaMatch.consent, 'granted');
  // later cron runs / the same status again: nothing more
  await runCron(env());
  assert.equal((await setStatus(o.id, 'delivered')).body.result, 'unchanged');
  await runCron(env());
  assert.equal(metaCalls().length, 1, 'exactly one Purchase per order');
  assert.ok(!logs.join('\n').includes(FAKE_TOKEN), 'the token never appears in the logs');
});

test('P4. CliQ order delivered: the same single Purchase', async () => {
  const { o } = await place({ payment: 'cliq' });
  await deliver(o.id);
  await runCron(env());
  assert.equal(metaCalls().length, 1);
  assert.equal(metaCalls()[0].body.data[0].custom_data.value, 7.2);
  assertNoPersonalData(metaCalls()[0], o);
  assert.ok(!JSON.stringify(metaCalls()[0].body).includes('1234567890'), 'no CliQ reference');
});

test('P5. delivered pressed 3× at the same time + two cron runs at the same time: one record, one Purchase', async () => {
  const { o } = await place();
  const rs = await Promise.all([setStatus(o.id, 'delivered'), setStatus(o.id, 'delivered'), setStatus(o.id, 'delivered')]);
  assert.equal(rs.filter((r) => r.body?.result === 'changed').length, 1);
  await Promise.all([runCron(env()), runCron(env())]);
  await runCron(env());
  assert.equal(metaCalls().length, 1);
  assert.equal((await ledger(o.id)).metaPurchase.state, 'sent');
});

test('P6. cancelled before delivery: no Purchase ever, matching data deleted, order cannot be delivered afterwards', async () => {
  const { o } = await place();
  assert.equal((await setStatus(o.id, 'cancelled')).status, 200);
  const L = await ledger(o.id);
  assert.equal(L.metaPurchase, undefined);
  assert.equal(L.metaMatch.consent, 'granted');
  assert.equal(L.metaMatch.fbp, undefined);
  assert.equal((await setStatus(o.id, 'delivered')).status, 409);
  await runCron(env());
  assert.equal(metaCalls().length, 0);
});

test('P7. return AFTER the Purchase was sent: recorded internally (net 0), nothing new sent, never re-delivered', async () => {
  const { o } = await place();
  await deliver(o.id);
  await runCron(env());
  assert.equal(metaCalls().length, 1);
  const r = await setStatus(o.id, 'cancelled', { confirmReturn: true });
  assert.equal(r.status, 200, r.text);
  const L = await ledger(o.id);
  assert.equal(L.metaPurchase.state, 'sent');
  assert.equal(L.metaPurchase.returnedValue, 7.2);
  assert.equal(L.metaPurchase.netValue, 0);
  assert.ok(L.metaPurchase.returnedAt instanceof Date);
  assert.equal((await setStatus(o.id, 'delivered')).status, 409, 'a returned order is never delivered (or sent) again');
  await runCron(env());
  assert.equal(metaCalls().length, 1, 'no second Purchase for the same order');
});

test('P8. return BEFORE the cron sent it: never sent', async () => {
  const { o } = await place();
  await deliver(o.id);
  assert.equal((await setStatus(o.id, 'cancelled', { confirmReturn: true })).status, 200);
  const L = await ledger(o.id);
  assert.equal(L.metaPurchase.state, 'returned');
  assert.equal(L.metaMatch.fbp, undefined);
  await runCron(env());
  assert.equal(metaCalls().length, 0);
});

test('P9. no consent at order time: delivery recorded for the store\'s figures only, NEVER sent (the server does not override)', async () => {
  const { o } = await place({ consent: false });
  await deliver(o.id);
  assert.equal((await ledger(o.id)).metaPurchase.state, 'no_consent');
  await runCron(env());
  await runCron(env());
  assert.equal(metaCalls().length, 0);
});

test('P10. consent withdrawn later (tracking key): before delivery -> never sent; after delivery, before the cron -> never sent; wrong key -> unchanged, same answer', async () => {
  const a = await place();
  const b = await place();
  const c = await place();
  // c: a wrong key and an unknown order get the SAME answer and change nothing
  const wrong = await callWorker(env(), { method: 'POST', path: '/orders/meta-consent', body: { withdraw: [{ id: c.o.id, key: newKey() }, { id: makeOrderId(), key: newKey() }] } });
  assert.equal(wrong.status, 200);
  assert.deepEqual(wrong.body, { ok: true });
  assert.equal((await ledger(c.o.id)).metaMatch.fbp, FBP);
  // a: withdrawn before delivery
  const w = await callWorker(env(), { method: 'POST', path: '/orders/meta-consent', body: { withdraw: [{ id: a.o.id, key: a.key }] } });
  assert.deepEqual(w.body, { ok: true });
  const La = await ledger(a.o.id);
  assert.equal(La.metaMatch.consent, 'withdrawn');
  assert.equal(La.metaMatch.fbp, undefined);
  await deliver(a.o.id);
  assert.equal((await ledger(a.o.id)).metaPurchase.state, 'withdrawn');
  // b: delivered, withdrawn before the cron ran
  await deliver(b.o.id);
  await callWorker(env(), { method: 'POST', path: '/orders/meta-consent', body: { withdraw: [{ id: b.o.id, key: b.key.toLowerCase() }] } });
  assert.equal((await ledger(b.o.id)).metaPurchase.state, 'withdrawn');
  await deliver(c.o.id);
  await runCron(env());
  await runCron(env());
  assert.equal(metaCalls().length, 1, 'only c (consent kept) is sent');
  assert.equal(metaCalls()[0].body.data[0].event_id, `purchase_${sha(c.o.id)}`);
});

test('P11. Meta DOWN: orders and deliveries work, notifications unaffected; retried later; one Purchase after recovery', async () => {
  mock.state.meta.failAlways = true;
  const { o } = await place();
  assert.equal(mock.sent('telegram'), 1, 'order notification sent as usual');
  await deliver(o.id);
  assert.equal(await productStock('p-simple'), 8);
  const r1 = await runCron(env());
  assert.equal(r1.meta.retry, 1);
  let L = await ledger(o.id);
  assert.equal(L.metaPurchase.state, 'pending');
  assert.equal(L.metaPurchase.attempts, 1);
  assert.equal(L.metaPurchase.lastError.http, 500);
  assert.equal(L.metaMatch.fbp, FBP, 'kept while it may still be sent');
  // a new order and a delivery during the outage still work
  const { o: o2 } = await place();
  await deliver(o2.id);
  await runCron(env());
  mock.state.meta.failAlways = false;
  await runCron(env());
  await runCron(env());
  const ok = metaCalls().filter((c) => c.outcome === 'ok');
  assert.equal(ok.length, 2, 'each order sent once after recovery');
  assert.deepEqual(new Set(ok.map((c) => c.body.data[0].event_id)), new Set([`purchase_${sha(o.id)}`, `purchase_${sha(o2.id)}`]));
  L = await ledger(o.id);
  assert.equal(L.metaPurchase.state, 'sent');
});

test('P12. Meta keeps failing: closed as failed after META_CAPI_MAX_ATTEMPTS (no endless retries), data deleted', async () => {
  mock.state.meta.failAlways = true;
  mock.state.meta.failStatus = 400;
  const e = env({ META_CAPI_MAX_ATTEMPTS: '3' });
  const { o } = await place({ e });
  await deliver(o.id, e);
  for (let i = 0; i < 5; i++) await runCron(e);
  const L = await ledger(o.id);
  assert.equal(L.metaPurchase.state, 'failed');
  assert.equal(L.metaPurchase.attempts, 3);
  assert.equal(metaCalls().length, 3);
  assert.equal(L.metaMatch.fbp, undefined);
});

test('P13. no answer (timeout) and an answer lost after Meta received it: retried with the SAME event_id (Meta de-duplicates)', async () => {
  mock.state.meta.hang = 1;
  const { o } = await place();
  await deliver(o.id);
  const r1 = await runCron(env());
  assert.equal(r1.meta.retry, 1);
  assert.equal((await ledger(o.id)).metaPurchase.lastError.code, 'TIMEOUT');
  mock.state.meta.acceptButLose = 1;
  await runCron(env());
  await runCron(env());
  const ids = metaCalls().map((c) => c.body.data[0].event_id);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 1, 'one event id for every attempt');
  assert.equal((await ledger(o.id)).metaPurchase.state, 'sent');
});

test('P14. a sender that stopped mid-send (lease expired) is taken over; a fresh lease is not', async () => {
  const { o } = await place();
  await deliver(o.id);
  const L = await ledger(o.id);
  await patchLedger(o.id, { metaPurchase: { ...L.metaPurchase, state: 'sending', attempts: 1, leaseUntil: new Date(Date.now() + 60_000) } });
  await runCron(env());
  assert.equal(metaCalls().length, 0, 'lease still held');
  await patchLedger(o.id, { metaPurchase: { ...L.metaPurchase, state: 'sending', attempts: 1, leaseUntil: new Date(Date.now() - 1) } });
  await runCron(env());
  assert.equal(metaCalls().length, 1);
  assert.equal((await ledger(o.id)).metaPurchase.attempts, 2);
});

test('P15. older than Meta accepts (7 days): closed as expired, never sent', async () => {
  const { o } = await place();
  await deliver(o.id);
  const L = await ledger(o.id);
  await patchLedger(o.id, { metaPurchase: { ...L.metaPurchase, deliveredAt: new Date(Date.now() - 7 * 24 * 3_600_000) } });
  await runCron(env());
  assert.equal(metaCalls().length, 0);
  assert.equal((await ledger(o.id)).metaPurchase.state, 'expired');
});

test('P16. META_CAPI_MODE=off: recorded for the store\'s figures, never sent (not even after switching on later)', async () => {
  const off = env({ META_CAPI_MODE: 'off' });
  const { o } = await place({ e: off });
  await deliver(o.id, off);
  assert.equal((await ledger(o.id)).metaPurchase.state, 'off');
  const r = await runCron(off);
  assert.deepEqual(r.meta, { enabled: false });
  await runCron(env());
  assert.equal(metaCalls().length, 0);
});

test('P17. test mode: test_event_code attached', async () => {
  const t = env({ META_CAPI_MODE: 'test', META_TEST_EVENT_CODE: 'TEST12345' });
  const { o } = await place({ e: t });
  await deliver(o.id, t);
  await runCron(t);
  assert.equal(metaCalls()[0].body.test_event_code, 'TEST12345');
});

test('P18. a single item: no volume discount, and the delivery fee is never part of the value', async () => {
  const { o } = await place({ items: [line('p-simple', 1)] });
  await deliver(o.id);
  const mp = (await ledger(o.id)).metaPurchase;
  assert.equal(mp.value, 2.5, 'one item: no volume discount, no delivery');
  assert.equal(mp.numItems, 1);
});

test('P19. admin figures: delivered, returned, net and what Meta received (admin only)', async () => {
  const a = await place();
  const b = await place({ consent: false });
  const c = await place();
  for (const x of [a, b, c]) await deliver(x.o.id);
  await runCron(env());
  assert.equal((await setStatus(c.o.id, 'cancelled', { confirmReturn: true })).status, 200);
  const anon = await callWorker(env(), { method: 'GET', path: '/admin/meta/purchases' });
  assert.equal(anon.status, 401);
  const cust = await callWorker(env(), { method: 'GET', path: '/admin/meta/purchases', headers: { authorization: `Bearer ${await token(CUSTOMER)}` } });
  assert.equal(cust.status, 403);
  const r = await callWorker(env(), { method: 'GET', path: '/admin/meta/purchases', headers: { authorization: `Bearer ${await token()}` } });
  assert.equal(r.status, 200, r.text);
  const s = r.body.summary;
  assert.equal(s.delivered, 3);
  assert.equal(s.deliveredValue, 21.6);
  assert.equal(s.returned, 1);
  assert.equal(s.returnedValue, 7.2);
  assert.equal(s.netValue, 14.4);
  assert.equal(s.sentToMeta, 2);
  assert.equal(s.byState.no_consent, 1);
  assert.equal(s.currency, 'JOD');
});

test('P20. config guards: loopback only locally, graph.facebook.com only in production, staging off, token + test code required', () => {
  const base = makeEnv('http://127.0.0.1:9', {});
  const errs = (o) => loadConfig({ ...base, ...o }).errors.join(' | ');
  assert.match(errs({ META_CAPI_MODE: 'live', META_PIXEL_ID: PIXEL, META_CAPI_TOKEN: FAKE_TOKEN, META_CAPI_URL: 'https://graph.facebook.com' }), /local requires META_CAPI_URL/);
  assert.match(errs({ META_CAPI_MODE: 'live', META_PIXEL_ID: PIXEL, META_CAPI_URL: 'http://127.0.0.1:9/meta' }), /META_CAPI_TOKEN/);
  assert.match(errs({ META_CAPI_MODE: 'live', META_PIXEL_ID: 'abc', META_CAPI_TOKEN: FAKE_TOKEN, META_CAPI_URL: 'http://127.0.0.1:9/meta' }), /META_PIXEL_ID/);
  assert.match(errs({ META_CAPI_MODE: 'test', META_PIXEL_ID: PIXEL, META_CAPI_TOKEN: FAKE_TOKEN, META_CAPI_URL: 'http://127.0.0.1:9/meta' }), /META_TEST_EVENT_CODE/);
  assert.match(errs({ META_CAPI_MODE: 'sometimes' }), /META_CAPI_MODE must be/);
  assert.equal(loadConfig(base).metaCapi.mode, 'off', 'off by default');
  assert.equal(errs({}), '');
});
