// LOCAL ONLY: the real Worker (src/index.js) + Firestore EMULATOR (demo- project) + mock JWKS with TEST keys.
//   firebase emulators:exec --only firestore --project demo-dairsharaf-orders --config test/firebase.json \
//     "node --test --test-concurrency=1 test/wheel-guest-phone.test.mjs"
// GUEST CHECKOUT with a wheel prize (owner's decision 2026-12-03): no account, no Google. The guest order carries the
// browser's wheel TICKET; the Worker redeems it for the DELIVERY PHONE (src/wheel-guest.js redeemGuestForPhone) and
// re-checks it like an account prize. Production-like settings: ORDER_SIGN_IN unset (guests), stock on delivery,
// prices enforced. TEST settings / synthetic data only.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { startMockServices, makeEnv, callWorker, clearDb, seedProducts, putDoc, getDecoded, count, eq, productStock } from './helpers.mjs';
import { checkoutOrder, makeOrderId } from './fixtures.mjs';
import { makeTestSigner } from './token-signer.mjs';
import { clearKeyCache } from '../src/auth.js';
import { guestPath, phoneWheelUid } from '../src/wheel-guest.js';
import { PROJECT_ID } from './helpers.mjs';

const OWNER = 'ownerUid00000000000000000000O1';
const ALICE = 'aliceUid000000000000000000A1';
const CID = 'test-campaign';
const SECRET = 'test-only-wheel-phone-secret-0123456789';
let mock;
let signer;
const origLog = console.log;
const WHEEL = { STOCK_POLICY: 'on_delivery', STOCK_MODE: 'apply', PRICE_CHECK_MODE: 'enforce', APPROVAL_MODE: 'off', WHEEL_MODE: 'live', WHEEL_CAMPAIGN: CID, WHEEL_PHONE_SECRET: SECRET, WHEEL_GUEST_PER_IP_DAY: '100' };
const env = (o = {}) => makeEnv(mock.url, { ...WHEEL, ...o });
const ORIGIN = { origin: 'https://dairsharaf.com' };
const token = (uid) => signer.idToken({ projectId: PROJECT_ID, uid, extra: { email: `${uid}@example.invalid`, email_verified: true, firebase: { sign_in_provider: 'google.com' } } });
const authH = async (uid) => ({ ...ORIGIN, authorization: `Bearer ${await token(uid)}` });
const newTicket = () => randomBytes(32).toString('base64url');

const PRODUCTS = { 'p-3': { name: 'منتج 3', price: 3, stock: 20 }, 'p-5': { name: 'منتج 5', price: 5, stock: 20 }, 'p-15': { name: 'منتج 15', price: 15, stock: 20 } };
const NONES = [1, 2, 3].map((i) => ({ id: `none-${i}`, type: 'none', label: 'حظ أوفر', weight: 0 }));
const DISC = { id: 'disc-1', type: 'discount', label: 'خصم دينار', valueJod: 1, minOrderJod: 5, weight: 1, quantity: 5, unitCostJod: 1 };
const SECOND = { id: 'second-4', type: 'discount', label: 'خصم 4 على الطلب الثاني', valueJod: 4, minOrderJod: 15, appliesTo: 'next_order', weight: 1, quantity: 5, unitCostJod: 4 };
// a real prize still exists (else the campaign is shown as EXHAUSTED) but «حظ أوفر» is all but certain (1 in a million)
const NOTHING = [{ ...DISC, weight: 1 }, { id: 'none-1', type: 'none', label: 'حظ أوفر', weight: 1_000_000 }, { id: 'none-2', type: 'none', label: 'حظ أوفر', weight: 0 }, { id: 'none-3', type: 'none', label: 'حظ أوفر', weight: 0 }];
const campaign = (prizes, extra = {}) => ({
  active: true, minOrderJod: 5, budgetJod: 500, giftOnCancel: 'return', prizeValidDays: 7,
  startsAt: '2026-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z', terms: 'شروط تجريبية', prizes, ...extra,
});
async function seed(prizes, extra) {
  await putDoc(`wheelCampaigns/${CID}`, campaign(prizes, extra));
  for (const p of prizes) if (p.type !== 'none') await putDoc(`wheelPool/${CID}_${p.id}`, { remaining: p.quantity ?? 5 });
}
const remaining = async (id) => (await getDecoded(`wheelPool/${CID}_${id}`))?.remaining;

before(async () => {
  mock = await startMockServices();
  signer = await makeTestSigner('kid-wheel-guest-phone');
  console.log = () => {};
});
after(async () => { console.log = origLog; await mock?.close(); });
beforeEach(async () => {
  mock.reset();
  clearKeyCache();
  mock.state.jwks = { keys: [signer.jwk] };
  await clearDb();
  await seedProducts(PRODUCTS);
  await putDoc('config/roles', { ownerUid: OWNER });
});

const gSpin = (ticket) => callWorker(env(), { method: 'POST', path: '/wheel/guest/spin', headers: ORIGIN, body: { ticket } });
/** a guest order: Amman a1 (delivery 1), the given phone; discount = what the browser shows */
function guestOrder(productId, { discount = 0, phone = '+962791234567', id = makeOrderId(), qty = 1 } = {}) {
  const price = PRODUCTS[productId].price;
  const items = [{ productId, name: productId, price, quantity: qty, image: '', selectedVariant: null }];
  const o = checkoutOrder({ id, items, overrides: { subtotal: price * qty, discountAmount: discount, shippingCost: 1, total: Math.max(0, price * qty - discount + 1) } });
  o.address = { ...o.address, phone };
  return o;
}
const place = (o, { ticket, e = env(), headers = ORIGIN } = {}) => callWorker(e, { method: 'POST', path: '/create-order', headers, body: { order: o, ...(ticket !== undefined ? { wheelGuestTicket: ticket } : {}) } });
const setStatus = async (id, status) => callWorker(env(), { method: 'POST', path: `/admin/orders/${encodeURIComponent(id)}/status`, headers: await authH(OWNER), body: { status } });
const guestDoc = async (ticket) => getDecoded(await guestPath(CID, ticket));

test('GP01 a guest (no account, no Google) wins 1 JOD and uses it: ONE order, discount applied by the SERVER, prize reserved for that order, number keyed (not stored)', async () => {
  await seed([DISC, ...NONES]);
  const t = newTicket();
  const s = await gSpin(t);
  assert.equal(s.status, 200, s.text);
  assert.equal(s.body.result.prizeId, 'disc-1');
  assert.equal(await remaining('disc-1'), 4, 'the won unit is held at the spin');
  const o = guestOrder('p-5', { discount: 1 });
  const r = await place(o, { ticket: t });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.orderId, o.id);
  const L = await getDecoded(`orderLedger/${o.id}`);
  const uid = await phoneWheelUid(SECRET, CID, '+962791234567');
  assert.ok(uid.startsWith('phone-') && uid.length === 46, uid);
  assert.equal(L.wheel.uid, uid);
  assert.equal(L.wheel.prizeId, 'disc-1');
  assert.equal(L.wheel.discountJod, 1);
  assert.equal(L.serverPricing.total, 5);
  assert.ok(!JSON.stringify(L.wheel).includes('7912345'), 'no phone digits in the wheel record');
  const sp = await getDecoded(`wheelSpins/${L.wheel.spinId}`);
  assert.equal(sp.status, 'reserved');
  assert.equal(sp.orderId, o.id);
  assert.equal((await guestDoc(t)).status, 'claimed');
  assert.equal(await remaining('disc-1'), 4, 'used once: no second unit taken');
  assert.equal(await productStock('p-5'), 20, 'stock is reserved, not deducted, before delivery');
  // the same order sent again (lost answer): replay, nothing new
  const again = await place(o, { ticket: t });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.body.replay, true);
  assert.equal(await count('orders'), 1);
});

test('GP02 one opening prize per DELIVERY NUMBER per campaign: a new browser (new ticket) + the same number -> WHEEL_PHONE_USED, its unit goes back; the order works WITHOUT it; another number may use its own', async () => {
  await seed([DISC, ...NONES]);
  const t1 = newTicket();
  await gSpin(t1);
  assert.equal((await place(guestOrder('p-5', { discount: 1 }), { ticket: t1 })).status, 200);
  const t2 = newTicket();
  await gSpin(t2);
  assert.equal(await remaining('disc-1'), 3);
  const second = guestOrder('p-5', { discount: 1 });
  const r = await place(second, { ticket: t2 });
  assert.equal(r.status, 422, r.text);
  assert.equal(r.body.code, 'WHEEL_PHONE_USED');
  assert.equal(await remaining('disc-1'), 4, 'the refused ticket\'s unit is back');
  assert.equal((await guestDoc(t2)).status, 'refused');
  assert.equal(await count('orders'), 1, 'nothing written for the refused send');
  // the customer confirms again: sent WITHOUT the prize (no ticket, no discount) -> accepted
  const plain = await place(guestOrder('p-5', { id: second.id }));
  assert.equal(plain.status, 200, plain.text);
  // another delivery number: its own prize (documented limit: a number is not an identity proof)
  const t3 = newTicket();
  await gSpin(t3);
  const other = await place(guestOrder('p-5', { discount: 1, phone: '+962781112233' }), { ticket: t3 });
  assert.equal(other.status, 200, other.text);
});

test('GP03 below the prize minimum -> WHEEL_MIN_ORDER, nothing written, the prize is KEPT; with enough products the same ticket works', async () => {
  await seed([DISC, ...NONES]);
  const t = newTicket();
  await gSpin(t);
  const low = await place(guestOrder('p-3', { discount: 1 }), { ticket: t });
  assert.equal(low.status, 422, low.text);
  assert.equal(low.body.code, 'WHEEL_MIN_ORDER');
  assert.equal(await count('orders'), 0);
  const ok = await place(guestOrder('p-5', { discount: 1 }), { ticket: t });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(await remaining('disc-1'), 4);
});

test('GP04 the 60 minutes passed -> WHEEL_PRIZE_EXPIRED, the unit goes back once; the order goes WITHOUT it on the next confirm', async () => {
  await seed([DISC, ...NONES]);
  const t = newTicket();
  await gSpin(t);
  const past = new Date(Date.now() - 60_000);
  const gp = await guestPath(CID, t);
  await putDoc(gp, { ...(await guestDoc(t)), expiresAt: past, holdExpiry: past });
  const r = await place(guestOrder('p-5', { discount: 1 }), { ticket: t });
  assert.equal(r.status, 422, r.text);
  assert.equal(r.body.code, 'WHEEL_PRIZE_EXPIRED');
  assert.equal(await remaining('disc-1'), 5, 'unit back');
  assert.equal((await place(guestOrder('p-5'))).status, 200);
});

test('GP05 a SECOND-ORDER prize needs an account: refused for a guest BEFORE any claim (the ticket keeps it); the price check still holds', async () => {
  await seed([SECOND, ...NONES]);
  const t = newTicket();
  const s = await gSpin(t);
  assert.equal(s.body.result.appliesTo, 'next_order');
  const r = await place(guestOrder('p-15', { discount: 4 }), { ticket: t });
  assert.equal(r.status, 422, r.text);
  assert.equal(r.body.code, 'WHEEL_SECOND_ORDER_NEEDS_ACCOUNT');
  assert.equal((await guestDoc(t)).status, 'held', 'not claimed by the phone');
  assert.equal(await count('orders'), 0);
});

test('GP06 a «حظ أوفر» ticket redeems nothing and never uses up the number\'s chance; a guest showing a discount WITHOUT a ticket is refused by the price check', async () => {
  await seed(NOTHING);
  const t = newTicket();
  const s = await gSpin(t);
  assert.equal(s.body.result.status, 'none', 'nothing won');
  const r = await place(guestOrder('p-5', { discount: 1 }), { ticket: t });
  assert.equal(r.status, 422, r.text);
  assert.equal(r.body.code, 'WHEEL_PRIZE_INVALID');
  const uid = await phoneWheelUid(SECRET, CID, '+962791234567');
  assert.equal(await getDecoded(`wheelEntitlements/${CID}_${uid}`), null, 'the number has no spin recorded');
  const noTicket = await place(guestOrder('p-5', { discount: 1 }));
  assert.equal(noTicket.status, 422, noTicket.text);
  assert.equal(noTicket.body.code, 'PRICE_CHANGED');
});

test('GP07 CANCEL before delivery: the prize goes back to "issued" (campaign: return) and the number\'s open-prize slot is freed; DELIVERY uses it once and deducts stock once', async () => {
  await seed([DISC, ...NONES]);
  const t = newTicket();
  await gSpin(t);
  const o = guestOrder('p-5', { discount: 1 });
  assert.equal((await place(o, { ticket: t })).status, 200);
  const L = await getDecoded(`orderLedger/${o.id}`);
  assert.equal((await setStatus(o.id, 'cancelled')).status, 200);
  assert.equal((await getDecoded(`wheelSpins/${L.wheel.spinId}`)).status, 'issued', 'returned, usable again');
  // the same browser confirms a new order with the returned prize (same ticket -> same claim)
  const o2 = guestOrder('p-5', { discount: 1 });
  const r2 = await place(o2, { ticket: t });
  assert.equal(r2.status, 200, r2.text);
  for (const s of ['processing', 'shipped', 'delivered']) assert.equal((await setStatus(o2.id, s)).status, 200, s);
  assert.equal((await getDecoded(`wheelSpins/${L.wheel.spinId}`)).status, 'consumed');
  assert.equal(await productStock('p-5'), 19, 'one unit deducted, once, on delivery');
  assert.equal((await setStatus(o2.id, 'delivered')).status, 200, 'delivered again = no change');
  assert.equal(await productStock('p-5'), 19);
});

test('GP08 two identical sends at the same moment (double tap / lost answer): ONE order, the prize used once', async () => {
  await seed([DISC, ...NONES]);
  const t = newTicket();
  await gSpin(t);
  const o = guestOrder('p-5', { discount: 1 });
  const [a, b] = await Promise.all([place(o, { ticket: t }), place(o, { ticket: t })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 200], `${a.text} | ${b.text}`);
  assert.equal(await count('orders'), 1);
  assert.equal(await count('wheelSpins', eq('status', 'reserved')), 1);
  assert.equal(await remaining('disc-1'), 4);
});

test('GP09 guards: malformed ticket -> 400; wheel OFF -> WHEEL_OFF; unknown ticket -> refused; a signed-in account\'s order ignores a ticket (accounts use their own prize)', async () => {
  await seed([DISC, ...NONES]);
  const bad = await place(guestOrder('p-5'), { ticket: 'short' });
  assert.equal(bad.status, 400, bad.text);
  assert.equal(bad.body.code, 'WHEEL_TICKET_INVALID');
  const off = await place(guestOrder('p-5'), { ticket: newTicket(), e: env({ WHEEL_MODE: 'off' }) });
  assert.equal(off.status, 422, off.text);
  assert.equal(off.body.code, 'WHEEL_OFF');
  const unknown = await place(guestOrder('p-5', { discount: 1 }), { ticket: newTicket() });
  assert.equal(unknown.status, 422, unknown.text);
  assert.equal(unknown.body.code, 'WHEEL_GUEST_NOT_FOUND');
  const t = newTicket();
  await gSpin(t);
  const o = guestOrder('p-5');
  o.userId = ALICE;
  const acc = await place(o, { ticket: t, headers: await authH(ALICE) });
  assert.equal(acc.status, 200, acc.text);
  assert.equal((await guestDoc(t)).status, 'held', 'the ticket was not touched by an account order');
});

test('GP10 the browser\'s view of its ticket follows the prize: usable after a refused send (minimum), reserved by the open order, usable again after a cancellation, consumed at delivery', async () => {
  await seed([DISC, ...NONES]);
  const t = newTicket();
  await gSpin(t);
  const st = async () => (await callWorker(env(), { method: 'POST', path: '/wheel/guest/state', headers: ORIGIN, body: { ticket: t } })).body.result;
  assert.equal((await place(guestOrder('p-3', { discount: 1 }), { ticket: t })).body.code, 'WHEEL_MIN_ORDER');
  const a = await st();
  assert.equal(a.status, 'held', 'still usable for this browser');
  assert.ok(a.expiresAt && Date.parse(a.expiresAt) > Date.now(), 'same 60-minute window');
  const o = guestOrder('p-5', { discount: 1 });
  assert.equal((await place(o, { ticket: t })).status, 200);
  assert.equal((await st()).status, 'reserved');
  assert.equal((await setStatus(o.id, 'cancelled')).status, 200);
  assert.equal((await st()).status, 'held', 'returned with the cancellation');
  const o2 = guestOrder('p-5', { discount: 1 });
  assert.equal((await place(o2, { ticket: t })).status, 200);
  for (const s of ['processing', 'shipped', 'delivered']) assert.equal((await setStatus(o2.id, s)).status, 200, s);
  assert.equal((await st()).status, 'consumed');
});

