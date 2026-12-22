// Meta «Purchase» on delivery — the browser's part (src/services/metaConsent.ts): what travels with an order, and the
// withdrawal of the cookie consent. No network (fetch injected), no Pixel.
//   node --test tests/unit/metaConsent.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { metaMatchForOrder, ordersOnThisDevice, notifyConsentWithdrawn, retryPendingWithdrawal, WITHDRAW_PENDING_KEY, TRACKING_KEYS_STORAGE } = await import('../../src/services/metaConsent.ts');

const store = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const FBP = 'fb.1.1734900000000.5550001112';
const FBC = 'fb.1.1734900000000.IwAR0TestClickId_abc';
const KEY_A = 'ABCDEFGHJKMNPQRSTVWXYZ01';
const KEY_B = '0123456789ABCDEFGHJKMNPQ';
const keys = (list) => ({ [TRACKING_KEYS_STORAGE]: JSON.stringify(list) });

test('metaMatchForOrder: nothing at all without consent; with consent only the Pixel cookies (valid format)', () => {
  assert.equal(metaMatchForOrder(false, `_fbp=${FBP}; _fbc=${FBC}`), null);
  assert.deepEqual(metaMatchForOrder(true, `a=1; _fbp=${FBP}; _fbc=${FBC}; _ga=GA1.1.1.1`), { consent: 'granted', fbp: FBP, fbc: FBC });
  assert.deepEqual(metaMatchForOrder(true, ''), { consent: 'granted' }, 'consent but no Pixel cookie yet');
  assert.deepEqual(metaMatchForOrder(true, '_fbp=<script>; _fbc=phone:0791234567'), { consent: 'granted' }, 'malformed values are dropped');
});

test('ordersOnThisDevice: every account\'s orders on this device, valid entries only, max 30', () => {
  const s = store(keys([{ o: 'ORD-AAAA11-BBBB22', k: KEY_A, w: 'guest' }, { o: 'ORD-CCCC11-DDDD22', k: KEY_B, w: 'uid-1' }, { o: 'bad', k: KEY_A }, { o: 'ORD-EEEE11-FFFF22', k: 'short' }]));
  assert.deepEqual(ordersOnThisDevice(s), [{ id: 'ORD-AAAA11-BBBB22', key: KEY_A }, { id: 'ORD-CCCC11-DDDD22', key: KEY_B }]);
  assert.deepEqual(ordersOnThisDevice(store({ [TRACKING_KEYS_STORAGE]: '{not json' })), []);
  assert.deepEqual(ordersOnThisDevice(null), []);
});

test('notifyConsentWithdrawn: one POST with the orders and their keys; «pending» cleared only after a 200', async () => {
  const s = store(keys([{ o: 'ORD-AAAA11-BBBB22', k: KEY_A, w: 'guest' }]));
  const calls = [];
  const ok = await notifyConsentWithdrawn({ workerUrl: 'https://worker.example/', storage: s, fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; } });
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://worker.example/orders/meta-consent');
  assert.deepEqual(JSON.parse(calls[0].init.body), { withdraw: [{ id: 'ORD-AAAA11-BBBB22', key: KEY_A }] });
  assert.equal(s.getItem(WITHDRAW_PENDING_KEY), null);
});

test('notifyConsentWithdrawn: Worker down / offline -> kept «pending» and retried on the next page load while still declined', async () => {
  const s = store(keys([{ o: 'ORD-AAAA11-BBBB22', k: KEY_A }]));
  assert.equal(await notifyConsentWithdrawn({ workerUrl: 'https://worker.example', storage: s, fetchImpl: async () => { throw new TypeError('offline'); } }), false);
  assert.equal(s.getItem(WITHDRAW_PENDING_KEY), '1');
  assert.equal(await notifyConsentWithdrawn({ workerUrl: 'https://worker.example', storage: s, fetchImpl: async () => ({ ok: false, status: 503 }) }), false);
  assert.equal(s.getItem(WITHDRAW_PENDING_KEY), '1');
  let n = 0;
  const r = retryPendingWithdrawal({ workerUrl: 'https://worker.example', storage: s, choice: 'declined', fetchImpl: async () => { n++; return { ok: true, status: 200 }; } });
  assert.equal(await r, true);
  assert.equal(n, 1);
  assert.equal(s.getItem(WITHDRAW_PENDING_KEY), null);
  assert.equal(retryPendingWithdrawal({ workerUrl: 'https://worker.example', storage: s, choice: 'declined', fetchImpl: async () => { n++; return { ok: true }; } }), null, 'nothing pending -> no call');
  assert.equal(n, 1);
});

test('retryPendingWithdrawal: the visitor accepted again meanwhile -> nothing sent, mark dropped', () => {
  const s = store({ ...keys([{ o: 'ORD-AAAA11-BBBB22', k: KEY_A }]), [WITHDRAW_PENDING_KEY]: '1' });
  let n = 0;
  assert.equal(retryPendingWithdrawal({ workerUrl: 'https://worker.example', storage: s, choice: 'accepted', fetchImpl: async () => { n++; return { ok: true }; } }), null);
  assert.equal(n, 0);
  assert.equal(s.getItem(WITHDRAW_PENDING_KEY), null);
});

test('notifyConsentWithdrawn: no order on this device -> no request at all', async () => {
  let n = 0;
  assert.equal(await notifyConsentWithdrawn({ workerUrl: 'https://worker.example', storage: store(), fetchImpl: async () => { n++; return { ok: true }; } }), true);
  assert.equal(n, 0);
});
