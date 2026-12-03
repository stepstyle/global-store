// LOCAL ONLY: the real Worker (src/index.js) + Firestore EMULATOR (demo- project) + mock services. Synthetic data only.
//   firebase emulators:exec --only firestore --project demo-dairsharaf-orders --config test/firebase.json \
//     "node --test --test-concurrency=1 test/wheel-dec-campaign.test.mjs"
// The owner's December 2026 ad campaign (decisions 2026-12-03):
//   - 9 segments; a CASH cap of 15 JOD (discounts, the 2-JOD gift, the 5-JOD prize, free delivery) that can never be
//     exceeded; the watch and the toy are IN-KIND gifts: not taken from the 15 JOD, but their REAL cost is recorded in
//     their own counters and their number is capped by their quantity (and a product gift by its stock)
//   - minimums are «أكثر من»: products strictly MORE than 5.00 (regular) / 25.00 JOD (watch, toy, 5-JOD prize),
//     measured on the products before the wheel prize, without delivery
//   - a cost is HELD at the win, becomes SPENT only on delivery (free delivery: the fee actually waived), and goes back
//     exactly once on cancellation / expiry
// Guests (production: no sign-in) use the phone-keyed path (src/wheel-guest.js).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { startMockServices, makeEnv, callWorker, clearDb, seedProducts, putDoc, getDecoded, count, runCron, productStock, freshIp } from './helpers.mjs';
import { checkoutOrder, makeOrderId } from './fixtures.mjs';
import { makeTestSigner } from './token-signer.mjs';
import { clearKeyCache } from '../src/auth.js';
import { guestPath } from '../src/wheel-guest.js';
import { checkCampaign, meetsMin, actualCostMils } from '../src/wheel.js';
import { PROJECT_ID } from './helpers.mjs';
import { decCampaign, storableDraft, DEC_TERMS_EN } from '../../../src/services/wheelAdmin.ts';

const OWNER = 'ownerUid00000000000000000000O1';
const CID = 'test-campaign';
const SECRET = 'test-only-wheel-phone-secret-0123456789';
const MIN = 60_000;
let mock;
let signer;
const origLog = console.log;
const WHEEL = { STOCK_POLICY: 'on_delivery', STOCK_MODE: 'apply', PRICE_CHECK_MODE: 'enforce', APPROVAL_MODE: 'off', WHEEL_MODE: 'live', WHEEL_CAMPAIGN: CID, WHEEL_PHONE_SECRET: SECRET, WHEEL_GUEST_PER_IP_DAY: '100' };
const env = (o = {}) => makeEnv(mock.url, { ...WHEEL, ...o });
const ORIGIN = { origin: 'https://dairsharaf.com' };
const token = (uid) => signer.idToken({ projectId: PROJECT_ID, uid, extra: { email: `${uid}@example.invalid`, email_verified: true, firebase: { sign_in_provider: 'google.com' } } });
const authH = async (uid) => ({ ...ORIGIN, authorization: `Bearer ${await token(uid)}` });
const newTicket = () => randomBytes(32).toString('base64url');

const PRODUCTS = {
  'p-5': { name: 'منتج 5', price: 5, stock: 20 },
  'p-501': { name: 'منتج 5.01', price: 5.01, stock: 20 },
  'p-25': { name: 'منتج 25', price: 25, stock: 20 },
  'p-2501': { name: 'منتج 25.01', price: 25.01, stock: 20 },
  'p-watch': { name: 'ساعة', price: 9, stock: 1 },
  'p-toy-out': { name: 'لعبة نفدت', price: 7, stock: 0 },
};
// the December campaign as the dashboard template builds it (src/services/wheelAdmin.ts decCampaign) — owner's final
// decision: slot 8 = a GIFT sold at 5 JOD, cost 3 JOD (from the 15); watch / toy costs here are EXAMPLE figures, confirmed
// the two watches of the December watch segment (catalogue ids); SKMEI has colours (one sold out), SANDA none
const SKMEI = 'p-1776624757568-351';
const SANDA = 'p-1776627086803-751';
const WATCHES = {
  [SKMEI]: { name: 'ساعة SKMEI', price: 12, stock: 5, variants: [{ id: 'var-green', type: 'color', label: '', price: 12, stock: 0 }, { id: 'var-black', type: 'color', label: '', price: 12, stock: 3 }] },
  [SANDA]: { name: 'ساعة SANDA', price: 10, stock: 1 },
};
const SLOTS = {
  ship: { id: 'ship-1', type: 'free_delivery', label: 'توصيل مجاني', valueJod: 3, unitCostJod: 3, minOrderJod: 5, quantity: 2, weight: 0 },
  disc: { id: 'disc-1', type: 'discount', label: 'خصم دينار', valueJod: 1, unitCostJod: 1, minOrderJod: 5, quantity: 2, weight: 0 },
  gift2: { id: 'gift-2', type: 'gift', label: 'هدية بقيمة دينارين', valueJod: 2, unitCostJod: 2, minOrderJod: 5, quantity: 1, weight: 0 },
  watch: { id: 'watch-1', type: 'gift', label: 'هدية ساعة', valueJod: 0, unitCostJod: 4, minOrderJod: 25, quantity: 2, weight: 0, budget: 'inkind', costConfirmed: true },
  toy: { id: 'toy-1', type: 'gift', label: 'هدية لعبة', valueJod: 0, unitCostJod: 3, minOrderJod: 25, quantity: 2, weight: 0, budget: 'inkind', costConfirmed: true },
  big5: { id: 'big-5', type: 'gift', label: 'هدية بقيمة 5 دنانير', valueJod: 5, unitCostJod: 3, minOrderJod: 25, quantity: 1, weight: 0 },
};
const NONES = [1, 2, 3].map((i) => ({ id: `none-${i}`, type: 'none', label: 'حظ أوفر', weight: 0 }));
/** the 9 segments; `win` = the ONE slot drawn for sure (weight 1, every other 0); none = only «حظ أوفر» */
function nine(win, over = {}) {
  const s = (k) => ({ ...SLOTS[k], ...(over[k] || {}), weight: k === win ? 1 : 0 });
  const n = NONES.map((x) => ({ ...x, weight: win === 'none' ? 1 : 0 }));
  return [s('ship'), s('disc'), n[0], n[1], s('gift2'), s('watch'), s('toy'), s('big5'), n[2]];
}
const campaign = (prizes, extra = {}) => ({
  active: true, minOrderJod: 5, minOrderRule: 'gt', budgetJod: 15, budgetStartJod: 15, budgetPer100Jod: 0, giftOnCancel: 'return', prizeValidDays: 7,
  startsAt: '2026-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z', terms: 'شروط تجريبية', prizes, ...extra,
});
async function seed(prizes, extra) {
  await putDoc(`wheelCampaigns/${CID}`, campaign(prizes, extra));
  for (const p of prizes) if (p.type !== 'none') await putDoc(`wheelPool/${CID}_${p.id}`, { remaining: p.quantity });
}
const remaining = async (id) => (await getDecoded(`wheelPool/${CID}_${id}`))?.remaining;
const budget = async () => { const b = await getDecoded(`wheelBudget/${CID}`); return { held: b?.heldMils ?? 0, spent: b?.spentMils ?? 0, ikHeld: b?.inkindHeldMils ?? 0, ikSpent: b?.inkindSpentMils ?? 0 }; };

before(async () => {
  mock = await startMockServices();
  signer = await makeTestSigner('kid-wheel-dec');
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

const gSpin = (ticket, ip) => callWorker(env(), { method: 'POST', path: '/wheel/guest/spin', headers: { ...ORIGIN, ...(ip ? { 'cf-connecting-ip': ip } : {}) }, body: { ticket } });
const pub = () => callWorker(env(), { method: 'GET', path: '/wheel/public', headers: ORIGIN });
/** a guest order: Amman a1 (delivery 1 JOD), the given phone; discount / shipping = what the browser shows */
function guestOrder(productId, { discount = 0, ship = 1, phone = '+962791234567', id = makeOrderId(), qty = 1 } = {}) {
  const price = PRODUCTS[productId].price;
  const sub = Math.round(price * qty * 1000) / 1000;
  const items = [{ productId, name: productId, price, quantity: qty, image: '', selectedVariant: null }];
  const o = checkoutOrder({ id, items, overrides: { subtotal: sub, discountAmount: discount, shippingCost: ship, total: Math.round(Math.max(0, sub - discount + ship) * 1000) / 1000 } });
  o.address = { ...o.address, phone };
  return o;
}
const place = (o, ticket) => callWorker(env(), { method: 'POST', path: '/create-order', headers: ORIGIN, body: { order: o, ...(ticket !== undefined ? { wheelGuestTicket: ticket } : {}) } });
const setStatus = async (id, status) => callWorker(env(), { method: 'POST', path: `/admin/orders/${encodeURIComponent(id)}/status`, headers: await authH(OWNER), body: { status } });
async function ageGuest(ticket, minutes = 61) {
  const p = await guestPath(CID, ticket);
  const { __raw, ...d } = await getDecoded(p);
  const past = new Date(Date.now() - minutes * MIN);
  for (const f of ['expiresAt', 'holdExpiry']) if (d[f] instanceof Date) d[f] = past;
  await putDoc(p, d);
}
async function ageSpin(spinId, minutes = 61) {
  const p = `wheelSpins/${spinId}`;
  const { __raw, ...d } = await getDecoded(p);
  const past = new Date(Date.now() - minutes * MIN);
  for (const f of ['expiresAt', 'issuedExpiry']) if (d[f] instanceof Date) d[f] = past;
  await putDoc(p, d);
}

// ---------------------------------------------------------------------------------------------------------------- rules
test('DC01 the campaign check: 9 segments valid; cash prizes must fit in 15 JOD; in-kind gifts are outside it, OFF until their REAL cost is confirmed (never 0, never blocking the rest); in-kind only for gifts; unknown rule refused', () => {
  const ok = checkCampaign(campaign(nine('none')));
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.campaign.prizes.length, 9);
  assert.equal(ok.campaign.minOrderRule, 'gt');
  assert.equal(ok.campaign.prizes.filter((p) => p.type === 'none').length, 3);
  // cash: 2x3 + 2x1 + 1x2 + 1x3 (slot 8 gift at its cost) = 13 (fits); the in-kind 2x4 + 2x3 = 14 are NOT in the 15 — reported
  assert.ok(ok.warnings.some((w) => w.includes('الهدايا العينية') && w.includes('14')), ok.warnings.join(' | '));
  // slot 8 as a 5-JOD DISCOUNT costs 5 -> 15 (still fits); three more 1-JOD units -> 16, over the cap
  assert.deepEqual(checkCampaign(campaign(nine('none', { big5: { type: 'discount', unitCostJod: 5 } }))).errors, []);
  const over = checkCampaign(campaign(nine('none', { disc: { quantity: 5 } })));
  assert.ok(over.errors.some((e) => e.includes('يتجاوز الميزانية')), over.errors.join(' | '));
  // the SAME watch counted as cash -> over the cap (its cost is real either way)
  const cashWatch = checkCampaign(campaign(nine('none', { watch: { budget: 'cash' } })));
  assert.ok(cashWatch.errors.some((e) => e.includes('يتجاوز الميزانية')));
  // in-kind with cost 0, or not confirmed -> saved but OFF (never drawn, so never recorded as free); the rest is valid
  for (const toy of [{ unitCostJod: 0 }, { costConfirmed: false }]) {
    const r = checkCampaign(campaign(nine('none', { toy })));
    assert.deepEqual(r.errors, [], JSON.stringify(toy));
    assert.equal(r.campaign.prizes.find((p) => p.id === 'toy-1').active, false, JSON.stringify(toy));
    assert.ok(r.warnings.some((w) => w.includes('متوقفة حتى إدخال تكلفتها الفعلية')));
  }
  // in-kind on a discount -> refused
  const bad = checkCampaign(campaign(nine('none', { disc: { budget: 'inkind' } })));
  assert.ok(bad.errors.some((e) => e.includes('للهدايا فقط')));
  assert.ok(checkCampaign(campaign(nine('none'), { minOrderRule: 'more' })).errors.some((e) => e.includes('طريقة احتساب')));
  // older campaigns without the field keep «5 فأكثر»
  assert.equal(checkCampaign(campaign(nine('none'), { minOrderRule: undefined })).campaign.minOrderRule, 'gte');
});

test('DC02 «أكثر من» to the thousandth: 5.000 is not more than 5; 5.001 is; 25.000 / 25.010; floats never round across the line', () => {
  assert.equal(meetsMin(5, 5, 'gt'), false);
  assert.equal(meetsMin(4.999, 5, 'gt'), false);
  assert.equal(meetsMin(5.001, 5, 'gt'), true);
  assert.equal(meetsMin(5.01, 5, 'gt'), true);
  assert.equal(meetsMin(25, 25, 'gt'), false);
  assert.equal(meetsMin(25.01, 25, 'gt'), true);
  assert.equal(meetsMin(0.1 + 0.2 + 4.7, 5, 'gt'), false, '0.1+0.2+4.7 = 5.000000000000001 in floats: still NOT more than 5');
  assert.equal(meetsMin(5, 5, 'gte'), true);
  assert.equal(meetsMin(5, 5), true, 'default (older campaigns): 5 or more');
  assert.equal(meetsMin(NaN, 5, 'gt'), false);
  // the real cost at delivery: never more than held
  assert.equal(actualCostMils({ prizeType: 'free_delivery', costMils: 3000 }, { shippingWaivedJod: 1 }), 1000);
  assert.equal(actualCostMils({ prizeType: 'free_delivery', costMils: 3000 }, { shippingWaivedJod: 9 }), 3000);
  assert.equal(actualCostMils({ prizeType: 'discount', costMils: 1000 }, { discountJod: 1 }), 1000);
  assert.equal(actualCostMils({ prizeType: 'gift', costMils: 4000 }, {}), 4000);
});

// ------------------------------------------------------------------------------------------------ every segment, limits
test('DC03 1-JOD discount: products of EXACTLY 5.00 -> WHEEL_MIN_ORDER (nothing written, prize kept); 5.01 -> one order, the server takes 1 JOD; 1 JOD held at the win, spent once on delivery', async () => {
  await seed(nine('disc'));
  const t = newTicket();
  const s = await gSpin(t);
  assert.equal(s.status, 200, s.text);
  assert.equal(s.body.result.prizeId, 'disc-1');
  assert.equal(s.body.result.minOrderRule, 'gt', 'the browser is told «أكثر من»');
  assert.deepEqual(await budget(), { held: 1000, spent: 0, ikHeld: 0, ikSpent: 0 });
  const low = await place(guestOrder('p-5', { discount: 1 }), t);
  assert.equal(low.status, 422, low.text);
  assert.equal(low.body.code, 'WHEEL_MIN_ORDER');
  assert.equal(low.body.minOrderJod, 5);
  assert.equal(await count('orders'), 0);
  const o = guestOrder('p-501', { discount: 1 });
  const r = await place(o, t);
  assert.equal(r.status, 200, r.text);
  const L = await getDecoded(`orderLedger/${o.id}`);
  assert.equal(L.wheel.discountJod, 1);
  assert.equal(L.serverPricing.total, 5.01);
  assert.equal((await setStatus(o.id, 'delivered')).status, 200);
  assert.deepEqual(await budget(), { held: 0, spent: 1000, ikHeld: 0, ikSpent: 0 });
  // delivered again (double click / retry): never counted twice
  await setStatus(o.id, 'delivered');
  assert.deepEqual(await budget(), { held: 0, spent: 1000, ikHeld: 0, ikSpent: 0 });
  assert.equal((await getDecoded(`wheelSpins/${L.wheel.spinId}`)).status, 'consumed');
});

test('DC04 free delivery: HELD at its cap (3 JOD — the fee is not known at the win), SETTLED at the fee actually waived (Amman a1 = 1 JOD) on delivery: 2 JOD back in the budget', async () => {
  await seed(nine('ship'));
  const t = newTicket();
  assert.equal((await gSpin(t)).body.result.prizeId, 'ship-1');
  assert.equal((await budget()).held, 3000);
  // below / at the minimum: refused
  assert.equal((await place(guestOrder('p-5', { ship: 0 }), t)).body.code, 'WHEEL_MIN_ORDER');
  const o = guestOrder('p-501', { ship: 0 });
  const r = await place(o, t);
  assert.equal(r.status, 200, r.text);
  const L = await getDecoded(`orderLedger/${o.id}`);
  assert.equal(L.wheel.shippingWaivedJod, 1);
  assert.equal(L.serverPricing.shipping, 0);
  assert.equal((await budget()).held, 3000, 'still held at the cap while the order is open');
  await setStatus(o.id, 'delivered');
  assert.deepEqual(await budget(), { held: 0, spent: 1000, ikHeld: 0, ikSpent: 0 });
  // the browser claiming free delivery WITHOUT the prize is refused by the price check (nothing free by itself)
  const fake = await place(guestOrder('p-501', { ship: 0, phone: '+962781112233' }));
  assert.equal(fake.status, 422, fake.text);
  assert.equal(fake.body.code, 'PRICE_CHANGED');
});

test('DC05 the 2-JOD gift and the 5-JOD GIFT (sold 5, cost 3; 25.01 needed): gift lines added at 0; the big one refused at 25.00, given at 25.01; held 2 + 3 (not 5) from the 15, spent at delivery', async () => {
  await seed(nine('gift2'));
  const t = newTicket();
  assert.equal((await gSpin(t)).body.result.prizeId, 'gift-2');
  const o = guestOrder('p-501');
  const r = await place(o, t);
  assert.equal(r.status, 200, r.text);
  const order = await getDecoded(`orders/${o.id}`);
  assert.ok(order.items.some((i) => i.gift === true && i.price === 0), 'the gift travels as a free line');
  assert.deepEqual(await budget(), { held: 2000, spent: 0, ikHeld: 0, ikSpent: 0 });
  // the 5-JOD prize, another browser and number
  await putDoc(`wheelCampaigns/${CID}`, campaign(nine('big5')));
  const t2 = newTicket();
  assert.equal((await gSpin(t2)).body.result.prizeId, 'big-5');
  assert.deepEqual(await budget(), { held: 5000, spent: 0, ikHeld: 0, ikSpent: 0 }, '3 JOD held for slot 8, not 5');
  const at25 = await place(guestOrder('p-25', { phone: '+962781112233' }), t2);
  assert.equal(at25.body.code, 'WHEEL_MIN_ORDER', at25.text);
  assert.equal(at25.body.minOrderJod, 25);
  const o2 = guestOrder('p-2501', { phone: '+962781112233' });
  const ok = await place(o2, t2);
  assert.equal(ok.status, 200, ok.text);
  const big = await getDecoded(`orders/${o2.id}`);
  assert.equal(big.total, 26.01, 'nothing taken off the price: a gift line, not a discount');
  assert.ok(big.items.some((i) => i.gift === true && i.price === 0));
  assert.equal((await setStatus(o.id, 'delivered')).status, 200);
  assert.equal((await setStatus(o2.id, 'delivered')).status, 200);
  assert.deepEqual(await budget(), { held: 0, spent: 5000, ikHeld: 0, ikSpent: 0 }, 'spent 2 + 3 = 5 of the 15');
});

test('DC06 watch / toy = IN-KIND: refused at 25.00, given at 25.01; NOT taken from the 15 JOD — their real cost goes to the separate record (held at the win, spent on delivery); the cash budget is untouched', async () => {
  await seed(nine('watch'));
  const t = newTicket();
  assert.equal((await gSpin(t)).body.result.prizeId, 'watch-1');
  assert.deepEqual(await budget(), { held: 0, spent: 0, ikHeld: 4000, ikSpent: 0 });
  assert.equal(await remaining('watch-1'), 1);
  assert.equal((await place(guestOrder('p-25'), t)).body.code, 'WHEEL_MIN_ORDER');
  const o = guestOrder('p-2501');
  assert.equal((await place(o, t)).status, 200);
  await setStatus(o.id, 'delivered');
  assert.deepEqual(await budget(), { held: 0, spent: 0, ikHeld: 0, ikSpent: 4000 });
  // the toy, a second browser / number: its own record line, cash still 0
  await putDoc(`wheelCampaigns/${CID}`, campaign(nine('toy')));
  const t2 = newTicket();
  assert.equal((await gSpin(t2)).body.result.prizeId, 'toy-1');
  assert.deepEqual(await budget(), { held: 0, spent: 0, ikHeld: 3000, ikSpent: 4000 });
});

// ------------------------------------------------------------------------------------------ no order, cancel, expiry
test('DC07 a win with NO order: after 60 minutes the hold goes back exactly ONCE (cron twice), the pool unit too; the ticket can no longer be used', async () => {
  await seed(nine('ship'));
  const t = newTicket();
  await gSpin(t);
  assert.equal((await budget()).held, 3000);
  assert.equal(await remaining('ship-1'), 1);
  await ageGuest(t);
  await runCron(env());
  await runCron(env());
  assert.deepEqual(await budget(), { held: 0, spent: 0, ikHeld: 0, ikSpent: 0 });
  assert.equal(await remaining('ship-1'), 2);
  const late = await place(guestOrder('p-501', { ship: 0 }), t);
  assert.equal(late.status, 422, late.text);
  assert.equal(await count('orders'), 0);
});

test('DC08 cancelled before delivery: the prize comes back (still valid), the cost stays HELD (not spent); when its hour ends it is released once; the in-kind record likewise', async () => {
  await seed(nine('watch'));
  const t = newTicket();
  await gSpin(t);
  const o = guestOrder('p-2501');
  assert.equal((await place(o, t)).status, 200);
  const spinId = (await getDecoded(`orderLedger/${o.id}`)).wheel.spinId;
  assert.equal((await setStatus(o.id, 'cancelled')).status, 200);
  assert.equal((await getDecoded(`wheelSpins/${spinId}`)).status, 'issued');
  assert.deepEqual(await budget(), { held: 0, spent: 0, ikHeld: 4000, ikSpent: 0 });
  await setStatus(o.id, 'cancelled');
  assert.deepEqual(await budget(), { held: 0, spent: 0, ikHeld: 4000, ikSpent: 0 }, 'a repeated cancellation changes nothing');
  await ageSpin(spinId);
  assert.equal((await runCron(env())).wheel.expired, 1);
  assert.equal((await runCron(env())).wheel.expired, 0);
  assert.deepEqual(await budget(), { held: 0, spent: 0, ikHeld: 0, ikSpent: 0 });
  assert.equal(await remaining('watch-1'), 2);
  assert.equal(await productStock('p-2501'), 20, 'a cancelled order never touched the stock');
});

// ------------------------------------------------------------------------------------- exhaustion and concurrency
test('DC09 cash cap spent: no cash prize can be drawn (shown «نفدت», 0%); the in-kind gifts still can be (their own limit); then they are «نفدت» too — the 9 segments stay', async () => {
  // every prize weight 1, every «حظ أوفر» 0: only what the budget / pools allow can come out
  await seed(nine('-').map((p) => (p.type === 'none' ? p : { ...p, weight: 1 })));
  await putDoc(`wheelBudget/${CID}`, { campaignId: CID, deliveredOrders: 0, heldMils: 0, spentMils: 15000, inkindHeldMils: 0, inkindSpentMils: 0 });
  const p = await pub();
  assert.equal(p.status, 200, p.text);
  const ids = p.body.slots.filter((s) => s.state === 'open').map((s) => s.id);
  assert.equal(p.body.slots.length, 9, 'the 9 segments stay');
  assert.deepEqual(ids.filter((id) => !id.startsWith('none')).sort(), ['toy-1', 'watch-1'], ids.join(','));
  assert.ok(p.body.slots.filter((s) => ['ship-1', 'disc-1', 'gift-2', 'big-5'].includes(s.id)).every((s) => s.state === 'sold_out' && s.chance === 0));
  assert.equal(ids.filter((id) => id.startsWith('none')).length, 3);
  const won = [];
  for (let i = 0; i < 4; i++) won.push((await gSpin(newTicket(), freshIp())).body.result.prizeId);
  assert.ok(won.every((id) => id === 'watch-1' || id === 'toy-1'), won.join(','));
  assert.equal((await budget()).held, 0, 'not one cash mil held');
  assert.equal((await budget()).ikHeld, 14000);
  // all 4 in-kind units gone: nothing left to win
  const after = await pub();
  assert.deepEqual(after.body.slots.filter((s) => s.state === 'open').map((s) => s.type), ['none', 'none', 'none']);
  assert.equal(after.body.slots.length, 9);
  assert.ok(after.body.slots.filter((s) => s.type !== 'none').every((s) => s.state === 'sold_out' && s.chance === 0));
  assert.equal((await gSpin(newTicket(), freshIp())).body.result.prizeId, 'none');
});

test('DC10 concurrent spins can NEVER hold more than the cash left: 3 JOD left, 12 parallel guests on 1-JOD prizes -> exactly 3 wins, 3000 held', async () => {
  await seed(nine('disc', { disc: { quantity: 15 }, ship: { quantity: 0 }, gift2: { quantity: 0 }, big5: { quantity: 0 } }));
  await putDoc(`wheelBudget/${CID}`, { campaignId: CID, deliveredOrders: 0, heldMils: 0, spentMils: 12000, inkindHeldMils: 0, inkindSpentMils: 0 });
  const res = await Promise.all(Array.from({ length: 12 }, () => gSpin(newTicket(), freshIp())));
  const ok = res.filter((r) => r.status === 200);
  const wins = ok.filter((r) => r.body.result.prizeId === 'disc-1').length;
  assert.equal(wins, 3, res.map((r) => `${r.status}:${r.body?.result?.prizeId || r.body?.code}`).join(','));
  assert.equal((await budget()).held, 3000);
  assert.equal(await remaining('disc-1'), 12);
});

test('DC11 the same ticket: a refresh / retry never draws again; two orders racing on one prize -> ONE uses it; the other is refused or sent without it', async () => {
  await seed(nine('disc'));
  const t = newTicket();
  const a = await gSpin(t);
  const b = await gSpin(t);
  assert.equal(b.body.repeated, true);
  assert.equal(b.body.result.prizeId, a.body.result.prizeId);
  assert.equal(await remaining('disc-1'), 1, 'one unit for one ticket');
  const o1 = guestOrder('p-501', { discount: 1 });
  const o2 = guestOrder('p-501', { discount: 1 });
  const [r1, r2] = await Promise.all([place(o1, t), place(o2, t)]);
  const codes = [r1, r2].map((r) => (r.status === 200 ? 'ok' : r.body.code)).sort();
  assert.equal(codes.filter((c) => c === 'ok').length, 1, codes.join(','));
  assert.equal(await count('orders'), 1);
  assert.equal((await budget()).held, 1000, 'held once');
});

test('DC12 a product gift is only drawn while the product has stock (stock - open reservations); none in stock -> «نفدت», 0%, not drawn', async () => {
  await seed(nine('-', { toy: { productId: 'p-toy-out' }, watch: { productId: 'p-watch' } }).map((p) => (['toy-1', 'watch-1'].includes(p.id) ? { ...p, weight: 1 } : p)));
  const sl = (await pub()).body.slots;
  const ids = sl.filter((s) => s.state === 'open').map((s) => s.id);
  assert.ok(ids.includes('watch-1'), ids.join(','));
  assert.ok(!ids.includes('toy-1'), 'the toy product has no stock: not winnable');
  assert.deepEqual(((s) => [s.state, s.chance])(sl.find((s) => s.id === 'toy-1')), ['sold_out', 0]);
  const t = newTicket();
  assert.equal((await gSpin(t)).body.result.prizeId, 'watch-1');
  // the only watch is reserved by the winner's order: the next visitor cannot win a second one
  assert.equal((await place(guestOrder('p-2501'), t)).status, 200);
  const after = (await pub()).body.slots.filter((s) => s.state === 'open').map((s) => s.id);
  assert.ok(!after.includes('watch-1'), after.join(','));
  assert.ok(String((await gSpin(newTicket(), freshIp())).body.result.prizeId).startsWith('none'));
});

test('DC13 an order with a prize still notifies Telegram once and reserves stock like any order; a plain order is unchanged', async () => {
  await seed(nine('disc'));
  const t = newTicket();
  await gSpin(t);
  const o = guestOrder('p-501', { discount: 1 });
  assert.equal((await place(o, t)).status, 200);
  const tg = mock.state.calls.filter((c) => c.channel === 'telegram' && c.orderId === o.id);
  assert.equal(tg.length, 1, JSON.stringify(mock.state.calls.map((c) => c.channel)));
  assert.equal(await productStock('p-501'), 20);
  assert.equal((await getDecoded('stockReservations/p-501')).product, 1);
  const plain = guestOrder('p-5', { phone: '+962781112233' });
  const pr = await place(plain);
  assert.equal(pr.status, 200, pr.text);
  assert.equal((await getDecoded(`orderLedger/${plain.id}`)).serverPricing.total, 6);
  await setStatus(o.id, 'delivered');
  assert.equal(await productStock('p-501'), 19, 'deducted once, on delivery');
});

test('DC14 the dashboard template SAVED through the admin endpoint: watch / toy ON (7 JOD a piece, own record), the watch counters created (1 SKMEI + 1 SANDA), 15% fixed on the server over the six prizes, English terms public, 9 segments, nothing active before its date', async () => {
  await seedProducts(WATCHES);
  const draft = { ...storableDraft(decCampaign()), active: true, startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z' };
  const save = await callWorker(env(), { method: 'POST', path: '/admin/wheel/campaign', headers: await authH(OWNER), body: { campaign: draft, baseUpdateTime: null } });
  assert.equal(save.status, 200, save.text);
  const stored = await getDecoded(`wheelCampaigns/${CID}`);
  assert.equal(stored.winPerMille, 150);
  assert.equal(stored.termsEn, DEC_TERMS_EN);
  assert.deepEqual(stored.prizes.filter((p) => p.id === 'watch-1' || p.id === 'toy-1').map((p) => [p.active, p.unitCostJod, p.budget, p.quantity, p.minOrderJod]), [[true, 7, 'inkind', 2, 25], [true, 7, 'inkind', 2, 25]]);
  assert.deepEqual(stored.prizes.find((p) => p.id === 'watch-1').options.map((o) => [o.productId, o.quantity]), [[SKMEI, 1], [SANDA, 1]]);
  // the counters: 2 watches = 1 SKMEI + 1 SANDA; 2 toys
  assert.deepEqual([await remaining('watch-1'), await remaining(`watch-1@${SKMEI}`), await remaining(`watch-1@${SANDA}`), await remaining('toy-1')], [2, 1, 1, 2]);
  const adm = await callWorker(env(), { path: '/admin/wheel', headers: await authH(OWNER) });
  assert.equal(adm.body.pool[`watch-1@${SKMEI}`], 1, 'the dashboard shows each watch left');
  const p1 = await pub();
  assert.equal(p1.body.campaign, 'open');
  assert.equal(p1.body.termsEn, DEC_TERMS_EN);
  const win = (b) => b.slots.filter((x) => x.type !== 'none').reduce((t, x) => t + x.chance, 0);
  assert.ok(Math.abs(win(p1.body) - 0.15) < 0.002, String(win(p1.body)));
  assert.deepEqual(p1.body.slots.filter((x) => x.type !== 'none' && x.state === 'open').map((x) => x.id).sort(), ['big-5', 'disc-1', 'gift-2', 'ship-1', 'toy-1', 'watch-1']);
  assert.deepEqual(p1.body.slots.map((x) => x.id), ['ship-1', 'disc-1', 'none-1', 'none-2', 'gift-2', 'watch-1', 'toy-1', 'big-5', 'none-3'], 'the 9 segments in place');
  assert.deepEqual(p1.body.slots.filter((x) => x.id === 'watch-1' || x.id === 'toy-1').map((x) => [x.state, x.chance]), [['open', 0.01], ['open', 0.01]]);
  assert.equal(p1.body.slots.filter((x) => x.type === 'none').length, 3);
  for (const x of p1.body.slots) assert.ok(!('unitCostJod' in x) && !('budget' in x) && !('options' in x), 'no store cost / internal product list in the public answer');
  // saved with its real dates (4 Dec 02:44 Amman): closed before, nothing to spin
  const real = await callWorker(env(), { method: 'POST', path: '/admin/wheel/campaign', headers: await authH(OWNER), body: { campaign: { ...storableDraft(decCampaign()), active: true }, baseUpdateTime: (await getDecoded(`wheelCampaigns/${CID}`)).__raw.updateTime } });
  assert.equal(real.status, 200, real.text);
  assert.deepEqual([await remaining('watch-1'), await remaining(`watch-1@${SKMEI}`), await remaining(`watch-1@${SANDA}`)], [2, 1, 1], 'saving again never adds watches');
  const p3 = await pub();
  const before4 = Date.now() < Date.parse('2026-12-03T23:44:00Z');
  if (before4) { assert.equal(p3.body.campaign, 'CAMPAIGN_NOT_STARTED'); assert.equal(p3.body.slots.length, 0); }
  const t = newTicket();
  const sp = await gSpin(t);
  if (before4) assert.notEqual(sp.status, 200, 'no spin before the campaign starts');
});

test('DC15 «لفة ترحيبية واحدة خلال الحملة»: with spinPerOrder=false a DELIVERED qualifying order of an account earns NO extra spin (only the welcome one); the default (other campaigns) still earns one; /wheel/public says which', async () => {
  const ALICE = 'aliceUid000000000000000000A1';
  const accountOrder = (uid) => {
    const o = guestOrder('p-501'); o.userId = uid; return o;
  };
  const deliverIt = async (id) => { for (const s of ['processing', 'shipped', 'delivered']) assert.equal((await setStatus(id, s)).status, 200, s); };
  const state = async (uid) => (await callWorker(env(), { path: '/wheel/state', headers: await authH(uid) })).body;
  for (const [extra, expectSpins, expectFlag] of [[{ spinPerOrder: false }, 1, false], [{}, 2, true]]) {
    await clearDb(); await seedProducts(PRODUCTS); await putDoc('config/roles', { ownerUid: OWNER });
    await seed(nine('none'), extra);
    assert.equal((await pub()).body.spinPerOrder, expectFlag, 'public answer carries the setting');
    assert.equal((await state(ALICE)).chancesLeft, 1, 'the welcome spin');
    const o = accountOrder(ALICE);
    const r = await callWorker(env(), { method: 'POST', path: '/create-order', headers: await authH(ALICE), body: { order: o } });
    assert.equal(r.status, 200, r.text);
    await deliverIt(o.id);
    const st = await state(ALICE);
    assert.equal(st.spinPerOrder, expectFlag);
    assert.equal(st.chancesLeft, expectSpins, expectFlag ? 'default: +1 per delivered qualifying order' : 'December: still only the welcome spin');
    assert.equal(!!(await getDecoded(`wheelGrants/${o.id}`)), expectFlag, 'grant record only when the campaign gives per-order spins');
  }
});

test('DC16 ONE watch segment, two products (1 SKMEI + 1 SANDA, 7 JOD each): a win takes a piece of a product that still has one AND stock (a colour in stock), recorded on the prize and the order; never a third watch, never the same piece twice; a piece back (expiry) can be won again; no stock = never given', async () => {
  await seedProducts(WATCHES);
  await seed(nine('watch', { watch: { unitCostJod: 7, options: [{ productId: SKMEI, quantity: 1, label: 'ساعة SKMEI' }, { productId: SANDA, quantity: 1, label: 'ساعة SANDA' }] } }));
  await putDoc(`wheelPool/${CID}_watch-1@${SKMEI}`, { remaining: 1 });
  await putDoc(`wheelPool/${CID}_watch-1@${SANDA}`, { remaining: 1 });
  const left = async () => [await remaining('watch-1'), await remaining(`watch-1@${SKMEI}`), await remaining(`watch-1@${SANDA}`)];
  const ticket = async (t) => getDecoded(await guestPath(CID, t));
  const t1 = newTicket(); const t2 = newTicket();
  assert.equal((await gSpin(t1)).body.result.prizeId, 'watch-1');
  assert.equal((await gSpin(t2)).body.result.prizeId, 'watch-1');
  const g1 = await ticket(t1); const g2 = await ticket(t2);
  assert.deepEqual([g1.giftOption, g2.giftOption].sort(), [SKMEI, SANDA].sort(), 'one of EACH watch, never the same piece twice');
  for (const g of [g1, g2]) { assert.equal(g.productId, g.giftOption); assert.match(g.label, /^هدية ساعة — ساعة (SKMEI|SANDA)$/); }
  const sk = g1.productId === SKMEI ? g1 : g2;
  assert.equal(sk.variantId, 'var-black', 'the SKMEI colour that HAS stock (green has none)');
  assert.equal((sk === g1 ? g2 : g1).variantId, null);
  assert.deepEqual(await budget(), { held: 0, spent: 0, ikHeld: 14000, ikSpent: 0 }, '2 x 7 JOD in the in-kind record; the cash budget untouched');
  assert.deepEqual(await left(), [0, 0, 0]);
  // a third visitor: no watch left -> never a third one; the segment says «نفدت»
  assert.notEqual((await gSpin(newTicket())).body.result?.prizeId, 'watch-1');
  assert.equal((await pub()).body.slots.find((x) => x.id === 'watch-1').state, 'sold_out');
  // the order: its gift line is the watch (and colour) WON, at 0, reserved like any line; the order records it
  const tSk = sk === g1 ? t1 : t2; const tSa = sk === g1 ? t2 : t1;
  const o = guestOrder('p-2501', { phone: '+962791110001' });
  const po = await place(o, tSk);
  assert.equal(po.status, 200, po.text);
  const ord = await getDecoded(`orders/${o.id}`);
  assert.deepEqual([ord.wheelGift.productId, ord.wheelGift.variantId], [SKMEI, 'var-black']);
  assert.ok(ord.items.some((it) => it.productId === SKMEI && it.price === 0), 'free gift line of the watch won');
  assert.equal((await getDecoded(`stockReservations/${SKMEI}`))?.variants?.['var-black'], 1, 'its colour reserved');
  // the other prize never used: its hour ends -> its piece goes back to ITS watch, once (cron twice), cost released
  await ageGuest(tSa);
  await runCron(env());
  await runCron(env());
  assert.deepEqual(await left(), [1, 0, 1]);
  assert.equal((await budget()).ikHeld, 7000);
  // won again: it can only be the SANDA (the SKMEI piece is given)
  const t4 = newTicket();
  assert.equal((await gSpin(t4)).body.result.prizeId, 'watch-1');
  assert.equal((await ticket(t4)).giftOption, SANDA);
  assert.deepEqual(await left(), [0, 0, 0]);
  // stock decides too: back again, but the SANDA product has NO stock -> «نفدت», never given
  await ageGuest(t4);
  await runCron(env());
  assert.deepEqual(await left(), [1, 0, 1]);
  await seedProducts({ ...WATCHES, [SANDA]: { ...WATCHES[SANDA], stock: 0 } });
  assert.equal((await pub()).body.slots.find((x) => x.id === 'watch-1').state, 'sold_out', 'a piece left but no stock: «نفدت»');
  assert.notEqual((await gSpin(newTicket())).body.result?.prizeId, 'watch-1');
  assert.deepEqual(await left(), [1, 0, 1], 'nothing taken');
});
