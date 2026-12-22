// Meta commerce events (browser): which event, when, how many times, with which data. No network, no Pixel.
//   node --test tests/unit/metaEvents.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createHash } from "node:crypto";
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const { createMetaEvents, safeParams, CURRENCY, sha256Hex, orderEventId } = await import('../../src/services/metaEvents.ts');
const ORDER_EID = `order_${createHash('sha256').update('ORD-AB12CD-EF34GH').digest('hex')}`;

const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
const setup = (over = {}) => { const calls = []; const local = store(); const session = store(); let t = 1000;
  const ev = createMetaEvents({ sink: (c) => calls.push(c), local, session, now: () => t, ...over });
  return { ev, calls, local, session, tick: (ms) => { t += ms; } }; };
// subtotal 28, no discount, delivery 3 (total 31): OrderPlaced value = 28 (products after discounts, WITHOUT delivery)
const ORDER = { id: 'ORD-AB12CD-EF34GH', subtotal: 28, discountAmount: 0, total: 31, paymentMethod: 'cod', items: [{ productId: 'p-1795982783490-716', quantity: 1, price: 28 }] };
const PII = /0791234567|\+962|example\.com|@|شارع|عنوان|Guest|fullName|phone|email|address|street|note|token|key/i;

test('ViewContent: a real product once per view; re-renders within 2 s do not repeat; another product does', () => {
  const { ev, calls, tick } = setup();
  assert.equal(ev.viewContent({ id: 'p-1', price: 2.5 }), true);
  assert.equal(ev.viewContent({ id: 'p-1', price: 2.5 }), false, 'strict-mode / re-render');
  assert.equal(ev.viewContent({ id: 'p-2', price: 1 }), true);
  assert.equal(ev.viewContent(null), false); assert.equal(ev.viewContent({ id: '', price: 1 }), false); assert.equal(ev.viewContent({ id: 'p-3', price: Number.NaN }), false);
  assert.deepEqual(calls[0], { cmd: 'track', name: 'ViewContent', params: { content_ids: ['p-1'], content_type: 'product', value: 2.5, currency: 'JOD' } });
  assert.equal(calls.length, 2);
});

test('ViewContent: the same product viewed again later (new visit) counts again', () => {
  const { ev, calls, tick } = setup();
  ev.viewContent({ id: 'p-1', price: 2 }); tick(3000); ev.viewContent({ id: 'p-1', price: 2 });
  assert.equal(calls.length, 2);
});

test('AddToCart: only a quantity really added; value = price x quantity, JOD', () => {
  const { ev, calls } = setup();
  assert.equal(ev.addToCart({ id: 'p-1', quantity: 2, price: 1.25 }), true);
  assert.equal(ev.addToCart({ id: 'p-1', quantity: 0, price: 1.25 }), false, 'refused add (stock limit)');
  assert.equal(ev.addToCart({ id: 'p-1', quantity: -1, price: 1.25 }), false);
  assert.deepEqual(calls[0].params, { content_ids: ['p-1'], content_type: 'product', contents: [{ id: 'p-1', quantity: 2, item_price: 1.25 }], value: 2.5, currency: CURRENCY });
  assert.equal(calls.length, 1);
});

test('InitiateCheckout: once per cart content per session (reload / re-render), again when the cart changes', () => {
  const { ev, calls } = setup();
  const lines = [{ id: 'p-1', quantity: 1, price: 28 }, { id: 'p-2', quantity: 2, price: 1 }];
  assert.equal(ev.initiateCheckout(lines, 30), true);
  assert.equal(ev.initiateCheckout([...lines].reverse(), 30), false, 'same content, other order');
  assert.equal(ev.initiateCheckout(lines, 30), false, 'reload');
  assert.equal(ev.initiateCheckout([{ id: 'p-1', quantity: 2, price: 28 }], 56), true, 'cart changed');
  assert.equal(ev.initiateCheckout([], 0), false, 'empty cart');
  assert.deepEqual(calls[0].params, { content_ids: ['p-1', 'p-2'], content_type: 'product', contents: [{ id: 'p-1', quantity: 1, item_price: 28 }, { id: 'p-2', quantity: 2, item_price: 1 }], num_items: 3, value: 30, currency: 'JOD' });
});

test('OrderPlaced (custom, NOT Purchase): once per order id ever; retries / replays / reloads / other tabs do not repeat', () => {
  const { ev, calls, local } = setup();
  assert.equal(ev.orderPlaced(ORDER), true);
  for (let i = 0; i < 5; i++) assert.equal(ev.orderPlaced(ORDER), false, 'retry / replay / verify');
  // a "reload": a NEW instance reading the same persistent storage
  const again = createMetaEvents({ sink: (c) => calls.push(c), local, session: store() });
  assert.equal(again.orderPlaced(ORDER), false, 'reload of the success page / other tab');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { cmd: 'trackCustom', name: 'OrderPlaced', eventID: ORDER_EID,
    params: { content_ids: ['p-1795982783490-716'], content_type: 'product', contents: [{ id: 'p-1795982783490-716', quantity: 1, item_price: 28 }], num_items: 1, value: 28, currency: 'JOD', payment_method: 'cod' } });
  assert.ok(!calls.some((c) => c.name === 'Purchase'), 'the browser never sends Purchase');
});

test('OrderPlaced value: products after the volume discount, delivery NOT included (3 × 19 = 57 − 5.7 = 51.3; total with delivery 54.3)', () => {
  const { ev, calls } = setup();
  assert.equal(ev.orderPlaced({ id: 'ORD-VOLU01-TEST01', subtotal: 57, discountAmount: 5.7, total: 54.3, paymentMethod: 'cod', items: [{ productId: 'p-1', quantity: 3, price: 19 }] }), true);
  assert.equal(calls[0].params.value, 51.3);
  // a missing discount counts as none (never NaN)
  assert.equal(ev.orderPlaced({ id: 'ORD-VOLU02-TEST01', subtotal: 19, paymentMethod: 'cod', items: [{ productId: 'p-1', quantity: 1, price: 19 }] }), true);
  assert.equal(calls[1].params.value, 19);
});

test('OrderPlaced: CliQ and cash on delivery both reported with the payment METHOD only', () => {
  const { ev, calls } = setup();
  ev.orderPlaced({ ...ORDER, id: 'ORD-CLIQ01-TEST01', paymentMethod: 'cliq' });
  ev.orderPlaced({ ...ORDER, id: 'ORD-CODD01-TEST01', paymentMethod: 'cod' });
  assert.deepEqual(calls.map((c) => c.params.payment_method), ['cliq', 'cod']);
});

test('OrderPlaced: nothing for an invalid / failed order (bad id, no total, no items)', () => {
  const { ev, calls } = setup();
  for (const o of [{ ...ORDER, id: '' }, { ...ORDER, id: 'not-an-order' }, { ...ORDER, id: 'ORD-AAAA11-BBBB22', subtotal: Number.NaN }, { ...ORDER, id: 'ORD-AAAA11-BBBB33', items: [] }]) assert.equal(ev.orderPlaced(o), false);
  assert.equal(calls.length, 0);
});

test('PRIVACY: only whitelisted fields leave; customer data passed by mistake is dropped', () => {
  const p = safeParams({ value: 1, currency: 'JOD', phone: '0791234567', email: 'a@example.com', address: 'شارع', fullName: 'x', note: 'n', token: 't', trackingKey: 'k', content_ids: ['p-1'] });
  assert.deepEqual(Object.keys(p).sort(), ['content_ids', 'currency', 'value']);
  const { ev, calls } = setup();
  ev.orderPlaced({ ...ORDER, address: { phone: '0791234567' }, customerEmail: 'a@example.com', note: 'شارع', items: [{ productId: 'p-1', quantity: 1, price: 2, name: 'Guest' }] });
  assert.doesNotMatch(JSON.stringify(calls), PII);
});

test('blocked storage: still one OrderPlaced per page; the eventID lets Meta de-duplicate across pages', () => {
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const calls = []; const ev = createMetaEvents({ sink: (c) => calls.push(c), local: broken, session: broken });
  assert.equal(ev.orderPlaced(ORDER), true);
  assert.equal(calls[0].eventID, ORDER_EID);
});

// tracking.ts imports deployEnv.ts (a class with a parameter property): run it in a child Node with full TS transform
const runTracking = (deployEnv, sinkFlag, consent) => {
  const src = fileURLToPath(new URL('../../src/services/tracking.ts', import.meta.url)).replace(/\\/g, '/');
  const code = `globalThis.__DEPLOY_ENV__=${JSON.stringify(deployEnv)};const st=new Map();${consent ? `st.set('anta_cookie_consent_v1',${JSON.stringify(consent)});` : ''}
    let pixel=0;globalThis.window={localStorage:{getItem:(k)=>st.has(k)?st.get(k):null,setItem:(k,v)=>st.set(k,v)},fbq:()=>{pixel++;}};
    globalThis.document={createElement:()=>({}),head:{appendChild(){}}};
    const t=await import('file:///${src}');
    const r=t.sendMetaEvent({cmd:'track',name:'ViewContent',params:{value:1}});
    console.log(JSON.stringify({r,pixel,recorded:(window.__metaEvents||[]).length}));`;
  const out = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env } });
  if (!out.stdout.trim()) throw new Error(`child failed: ${out.stderr.slice(0, 300)}`);
  return JSON.parse(out.stdout.trim().split(/\r?\n/).pop());
};

test('CONSENT + BUILD: local / preview builds never reach the Pixel; without consent nothing at all', () => {
  assert.deepEqual(runTracking('sandbox', null, null), { r: 'dropped', pixel: 0, recorded: 0 });
  assert.deepEqual(runTracking('sandbox', null, 'accepted'), { r: 'dropped', pixel: 0, recorded: 0 }, 'accepted, but a non-live build');
  assert.deepEqual(runTracking('local-test', null, 'accepted'), { r: 'dropped', pixel: 0, recorded: 0 });
  // live build: only with consent
  assert.deepEqual(runTracking('production', null, null), { r: 'dropped', pixel: 0, recorded: 0 }, 'no choice yet');
  assert.deepEqual(runTracking('production', null, 'declined'), { r: 'dropped', pixel: 0, recorded: 0 }, 'declined');
  const live = runTracking('production', null, 'accepted');
  assert.equal(live.r, 'sent'); assert.ok(live.pixel >= 1);
});

test('OrderPlaced event id = "order_" + SHA-256 of the order id: the order number never reaches Meta', () => {
  for (const x of ['', 'abc', 'ORD-AB12CD-EF34GH', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(64), 'z'.repeat(200), 'عربي ORD-1'])
    assert.equal(sha256Hex(x), createHash('sha256').update(x, 'utf8').digest('hex'), JSON.stringify(x.slice(0, 12)));
  assert.equal(orderEventId('ORD-AB12CD-EF34GH'), ORDER_EID);
  const { ev, calls } = setup();
  ev.orderPlaced(ORDER);
  assert.equal(JSON.stringify(calls).includes('AB12CD'), false);
});
