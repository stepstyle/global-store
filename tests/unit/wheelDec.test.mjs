// Prize wheel — the DECEMBER 2026 AD CAMPAIGN draft (owner's decisions 2026-12-03), checked with the WORKER's own
// functions (the ones a save, a spin and an order use) and the site's prize logic (what the customer is shown).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decCampaign, DEC_STARTS_AT, DEC_ENDS_AT, DEC_TERMS, DEC_TERMS_EN, worstCase, storableDraft, slotShares } from '../../src/services/wheelAdmin.ts';
import { prizeEffect, prizeText, meetsMin as siteMeetsMin, minPhrase } from '../../src/services/wheel.ts';
import { checkCampaign, campaignOpen, displaySlots, drawPrize, slotDrawable, meetsMin, budgetState, affordable, costMils, bucketOf } from '../../workers/order-worker/src/wheel.js';

const draft = decCampaign();
/** the owner's template as saved: watch / toy ON, 7 JOD a piece CONFIRMED (owner 2026-12-03) */
const filled = (over = {}) => storableDraft({ ...draft, ...over });
/** the same template with the in-kind costs NOT confirmed (the rule that still protects any in-kind gift) */
const pending = storableDraft({ ...draft, prizes: draft.prizes.map((p) => (p.budget === 'inkind' ? { ...p, unitCostJod: undefined, costConfirmed: false, active: false } : p)) });

test('9 segments in the owner\'s order, three «حظ أوفر», nothing active by itself; slot 8 = gift sold 5, cost 3; watch / toy ON at 7 JOD a piece (2 each, 28 max, own record)', () => {
  assert.deepEqual(draft.prizes.map((p) => p.id), ['ship-1', 'disc-1', 'none-1', 'none-2', 'gift-2', 'watch-1', 'toy-1', 'big-5', 'none-3']);
  assert.deepEqual(draft.prizes.map((p) => p.type), ['free_delivery', 'discount', 'none', 'none', 'gift', 'gift', 'gift', 'gift', 'none']);
  assert.equal(draft.prizes.filter((p) => p.type === 'none').length, 3);
  assert.equal(draft.active, false, 'a draft: the owner activates it');
  const big = draft.prizes.find((p) => p.id === 'big-5');
  assert.deepEqual([big.type, big.valueJod, big.unitCostJod, big.budget ?? 'cash', big.minOrderJod, big.active, !!big.typePending], ['gift', 5, 3, 'cash', 25, true, false]);
  for (const id of ['watch-1', 'toy-1']) {
    const p = draft.prizes.find((x) => x.id === id);
    assert.deepEqual([p.active, p.costConfirmed, p.unitCostJod, p.quantity, p.budget, p.minOrderJod], [true, true, 7, 2, 'inkind', 25], id);
  }
  // ONE watch segment, two products: one SKMEI + one SANDA (never more than 2 watches); the toy: no catalogue product
  assert.deepEqual(draft.prizes.find((x) => x.id === 'watch-1').options.map((o) => [o.productId, o.quantity, o.label]), [['p-1776624757568-351', 1, 'ساعة SKMEI'], ['p-1776627086803-751', 1, 'ساعة SANDA']]);
  assert.equal(draft.prizes.find((x) => x.id === 'toy-1').productId ?? null, null);
  assert.deepEqual(worstCase(draft), { cashJod: 13, inkindJod: 28 }, 'cash 13 of 15 · in-kind 2 x 7 + 2 x 7 = 28');
  const chk = checkCampaign(storableDraft(draft));
  assert.deepEqual(chk.errors, []);
  assert.ok(chk.campaign.prizes.filter((p) => p.budget === 'inkind').every((p) => p.active && costMils(p) === 7000 && bucketOf(p) === 'inkind'));
  // a watch quantity that does not match its two products is refused (never more pieces than set aside)
  const bad = storableDraft({ ...draft, prizes: draft.prizes.map((p) => (p.id === 'watch-1' ? { ...p, quantity: 3 } : p)) });
  assert.ok(checkCampaign(bad).errors.some((e) => e.includes('مجموع قطع المنتجات')));
  const dup = storableDraft({ ...draft, prizes: draft.prizes.map((p) => (p.id === 'watch-1' ? { ...p, options: [p.options[0], p.options[0]] } : p)) });
  assert.ok(checkCampaign(dup).errors.length > 0, 'the same product twice is refused');
});

test('dates = the Meta ad period: 4 Dec 2026 02:44 -> 10 Dec 2026 02:44, Jordan time (UTC+3)', () => {
  assert.equal(new Date(DEC_STARTS_AT).toISOString(), '2026-12-03T23:44:00.000Z');
  assert.equal(new Date(DEC_ENDS_AT).toISOString(), '2026-12-09T23:44:00.000Z');
  const c = checkCampaign({ ...filled(), active: true }).campaign;
  assert.equal(campaignOpen(c, Date.parse('2026-12-03T23:43:59Z')).code, 'CAMPAIGN_NOT_STARTED', '4 Dec 02:43:59 Amman');
  assert.equal(campaignOpen(c, Date.parse('2026-12-03T23:44:00Z')).ok, true, '4 Dec 02:44 Amman');
  assert.equal(campaignOpen(c, Date.parse('2026-12-09T23:43:59Z')).ok, true, '10 Dec 02:43:59 Amman');
  assert.equal(campaignOpen(c, Date.parse('2026-12-09T23:44:00Z')).code, 'CAMPAIGN_ENDED', '10 Dec 02:44 Amman');
});

test('(rule kept) watch / toy costs unconfirmed do NOT block the campaign: saved, but they are OFF (never drawn, shown grey «غير متاحة حاليًا» at 0%, nothing at 0)', () => {
  const raw = checkCampaign(pending);
  assert.deepEqual(raw.errors, [], 'the rest of the campaign can be saved');
  assert.equal(raw.warnings.filter((w) => w.includes('متوقفة حتى إدخال تكلفتها الفعلية')).length, 2, raw.warnings.join(' | '));
  const c = { ...raw.campaign, active: true };
  assert.equal(c.prizes.find((p) => p.id === 'watch-1').active, false);
  const pool = new Map(c.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.quantity]));
  const shown = displaySlots(c, pool, Date.parse('2026-12-05T10:00:00Z'), 'new');
  assert.deepEqual(shown.map((s) => s.id), ['ship-1', 'disc-1', 'none-1', 'none-2', 'gift-2', 'watch-1', 'toy-1', 'big-5', 'none-3'], 'the 9 segments, in place');
  for (const id of ['watch-1', 'toy-1']) { const x = shown.find((s) => s.id === id); assert.deepEqual([x.state, x.chance], ['unavailable', 0], id); }
  assert.deepEqual(shown.filter((s) => s.type !== 'none' && s.state === 'open').map((s) => s.id).sort(), ['big-5', 'disc-1', 'gift-2', 'ship-1']);
  // even if someone ticks "active" without a confirmed cost (> 0), the Worker keeps it off
  const forced = checkCampaign({ ...pending, prizes: pending.prizes.map((p) => (p.id === 'watch-1' ? { ...p, active: true, unitCostJod: 4 } : p.id === 'toy-1' ? { ...p, active: true, costConfirmed: true } : p)) }).campaign;
  assert.equal(forced.prizes.find((p) => p.id === 'watch-1').active, false, 'cost entered but not confirmed');
  assert.equal(forced.prizes.find((p) => p.id === 'toy-1').active, false, 'confirmed but cost 0');
  // cost entered + confirmed + switched on -> drawable, recorded at that cost in its own ledger
  const ok = checkCampaign(filled());
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.campaign.prizes.find((p) => p.id === 'watch-1').active, true);
});

test('slot 8 switched from a 5-JOD DISCOUNT to a GIFT sold at 5 with cost 3: 3 JOD from the 15, not 5', () => {
  const asDiscount = filled({ prizes: filled().prizes.map((p) => (p.id === 'big-5' ? { ...p, type: 'discount', unitCostJod: 5 } : p)) });
  const d = checkCampaign(asDiscount);
  assert.deepEqual(d.errors, []);
  assert.equal(costMils(d.campaign.prizes.find((p) => p.id === 'big-5')), 5000);
  assert.equal(worstCase(asDiscount).cashJod, 15);
  const g = checkCampaign(filled());
  const big = g.campaign.prizes.find((p) => p.id === 'big-5');
  assert.equal(big.type, 'gift');
  assert.equal(big.valueJod, 5, 'sale price shown to the customer');
  assert.equal(costMils(big), 3000, 'held / spent: its cost to the store');
  assert.equal(bucketOf(big), 'cash');
  assert.equal(worstCase(filled()).cashJod, 13);
  // the hold at a win: 3 JOD, from the 15
  const st = budgetState(g.campaign, { exists: true, fields: { heldMils: { integerValue: '3000' }, spentMils: { integerValue: '0' } } });
  assert.equal(st.availableMils, 12_000);
});

test('budget: cash cap 15 JOD available from the start, never more; cash quantities x cost = exactly 15; watch / toy outside it', () => {
  const c = checkCampaign(filled()).campaign;
  assert.equal(c.budgetJod, 15);
  assert.equal(budgetState(c, { exists: false }).availableMils, 15_000);
  const later = { exists: true, fields: { deliveredOrders: { integerValue: '9999' }, heldMils: { integerValue: '0' }, spentMils: { integerValue: '0' } } };
  assert.equal(budgetState(c, later).allowanceMils, 15_000, 'no growth with orders, no renewal');
  assert.deepEqual(worstCase(filled()), { cashJod: 13, inkindJod: 28 });
  assert.equal(c.prizes.find((p) => p.id === 'watch-1').budget, 'inkind');
  assert.equal(c.prizes.find((p) => p.id === 'big-5').budget, 'cash');
  // with the cash all used, only the in-kind gifts can still be won
  const pool = new Map(c.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.quantity]));
  const spent = { exists: true, fields: { heldMils: { integerValue: '0' }, spentMils: { integerValue: '15000' } } };
  const left = affordable(c, pool, budgetState(c, spent));
  assert.deepEqual([...left].filter(([, n]) => n > 0).map(([id]) => id).sort(), ['toy-1', 'watch-1']);
});

test('minimums «أكثر من»: regular > 5, watch / toy / 5-JOD prize > 25', () => {
  const c = checkCampaign(filled()).campaign;
  assert.equal(c.minOrderRule, 'gt');
  const min = Object.fromEntries(c.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.minOrderJod]));
  assert.deepEqual(min, { 'ship-1': 5, 'disc-1': 5, 'gift-2': 5, 'watch-1': 25, 'toy-1': 25, 'big-5': 25 });
  for (const [s, m, want] of [[5, 5, false], [5.01, 5, true], [25, 25, false], [25.01, 25, true], [4.99, 5, false]]) {
    assert.equal(meetsMin(s, m, 'gt'), want, `worker ${s} vs ${m}`);
    assert.equal(siteMeetsMin(s, m, 'gt'), want, `site ${s} vs ${m}`);
  }
});

/** the EXACT distribution of the Worker's own draw: every value of rand in [0, total) once */
function exactDraw(c, pool, at, tier = 'new') {
  const total = c.prizes.filter((p) => slotDrawable(p, pool, at, tier)).reduce((s, p) => s + p.weights[tier], 0);
  const n = {};
  for (let i = 0; i < total; i++) { const id = drawPrize(c, pool, () => i, at, tier); n[id] = (n[id] || 0) + 1; }
  const share = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, v / total]));
  const win = Object.entries(share).filter(([k]) => !k.startsWith('none')).reduce((s, [, v]) => s + v, 0);
  return { share, win };
}
const near = (a, b, eps = 0.0005) => Math.abs(a - b) <= eps;

test('15% to win, FIXED on the server over the prizes switched ON: watch / toy off -> the other four share 15%; on -> option B exactly; every tier', () => {
  const at = Date.parse('2026-12-05T10:00:00Z');
  // (rule kept) watch / toy cost not confirmed -> off
  const off = checkCampaign({ ...pending, active: true }).campaign;
  assert.equal(off.winPerMille, 150);
  const pool = new Map(off.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.quantity]));
  for (const tier of ['new', 'returning', 'loyal']) {
    const d = exactDraw(off, pool, at, tier);
    assert.ok(near(d.win, 0.15), `${tier}: ${d.win}`);
    assert.ok(!('watch-1' in d.share) && !('toy-1' in d.share), 'never drawn while off');
  }
  const d0 = exactDraw(off, pool, at);
  // relative order kept (option B ratios 25 : 60 : 40 : 5): cheap prizes most likely, the 5-JOD gift rare
  assert.ok(near(d0.share['disc-1'], 0.15 * 60 / 130) && near(d0.share['ship-1'], 0.15 * 25 / 130) && near(d0.share['gift-2'], 0.15 * 40 / 130) && near(d0.share['big-5'], 0.15 * 5 / 130), JSON.stringify(d0.share));
  // the wheel tells the same chances it draws
  const shown = Object.fromEntries(displaySlots(off, pool, at, 'new').map((x) => [x.id, x.chance]));
  for (const id of ['disc-1', 'ship-1', 'gift-2', 'big-5']) assert.ok(near(shown[id], d0.share[id], 0.001), id);
  // costs confirmed + switched on -> still 15%, split 2.5 / 6 / 4 / 1 / 1 / 0.5
  const on = checkCampaign({ ...filled(), active: true }).campaign;
  const d1 = exactDraw(on, new Map(on.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.quantity])), at);
  assert.ok(near(d1.win, 0.15), String(d1.win));
  assert.deepEqual(Object.fromEntries(Object.entries(d1.share).filter(([k]) => !k.startsWith('none')).map(([k, v]) => [k, Math.round(v * 1000) / 10])), { 'ship-1': 2.5, 'disc-1': 6, 'gift-2': 4, 'watch-1': 1, 'toy-1': 1, 'big-5': 0.5 });
  // the dashboard shows what the server draws (same rule, same numbers)
  const dash = slotShares(pending, 'new');
  for (const id of ['disc-1', 'ship-1', 'gift-2', 'big-5']) assert.ok(near(dash[id], d0.share[id], 0.001), 'dashboard ' + id);
  assert.equal(dash['watch-1'], 0);
  // a SOLD-OUT prize keeps counting (owner's choice): the real chance only goes DOWN, the rare prizes stay rare
  pool.set('disc-1', 0);
  const d2 = exactDraw(off, pool, at);
  assert.ok(near(d2.win, 70 / (70 + 737), 0.001) && d2.win < 0.15, String(d2.win));
  assert.ok(near(d2.share['big-5'] / d0.share['big-5'], 867 / 807, 0.01));
  const soldOut = displaySlots(off, pool, at, 'new');
  assert.equal(soldOut.length, 9, 'still 9 segments');
  assert.deepEqual(((x) => [x.state, x.chance])(soldOut.find((x) => x.id === 'disc-1')), ['sold_out', 0], 'a sold-out prize: «نفدت», 0%, never drawn');
  assert.ok(!('disc-1' in d2.share));
  // the fixed chance cannot be mixed with the legacy «no prize» weight; out of range refused
  assert.ok(checkCampaign({ ...storableDraft(draft), noPrizeWeight: 5 }).errors.length > 0);
  // the owner's template as saved (watch / toy ON): 15% exactly, every tier; the dashboard shows the same
  const tpl = checkCampaign({ ...storableDraft(draft), active: true }).campaign;
  const tp = new Map(tpl.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.quantity]));
  for (const tier of ['new', 'returning', 'loyal']) assert.ok(near(exactDraw(tpl, tp, at, tier).win, 0.15), tier);
  const dashOn = slotShares(storableDraft(draft), 'new');
  assert.ok(near(dashOn['watch-1'], 0.01, 0.001) && near(dashOn['toy-1'], 0.01, 0.001), JSON.stringify(dashOn));
  assert.ok(checkCampaign({ ...storableDraft(draft), winPerMille: 1000 }).errors.length > 0);
});

test('terms: Arabic + English say the same rules as the Worker (dates, one per phone, > 5 / > 25, 60 minutes, no cash, delivery, limited); no store cost shown', () => {
  const c = checkCampaign(storableDraft(draft)).campaign;
  assert.equal(c.terms, DEC_TERMS);
  assert.equal(c.termsEn, DEC_TERMS_EN);
  for (const re of [/4 ديسمبر 2026 الساعة 02:44/, /10 ديسمبر 2026 الساعة 02:44/, /لفة ترحيبية واحدة/, /لكل رقم هاتف/, /أكثر من 5 د\.أ/, /أكثر من 25 د\.أ/, /60 دقيقة/, /لا تُجمع جائزتان/, /نقدًا/, /تسليم الطلب/, /الكميات محدودة/]) assert.match(DEC_TERMS, re);
  for (const re of [/4 December 2026, 02:44/, /10 December 2026, 02:44/, /One welcome spin/, /per phone number/, /more than 5 JOD/, /more than 25 JOD/, /60 minutes/, /cannot be combined/, /cash/, /delivered/, /limited/]) assert.match(DEC_TERMS_EN, re);
  // the rules the Worker enforces match the text
  assert.equal(c.minOrderRule, 'gt');
  assert.equal(c.openGiftsPerPhone, 1);
  assert.deepEqual(c.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.minOrderJod]), [['ship-1', 5], ['disc-1', 5], ['gift-2', 5], ['watch-1', 25], ['toy-1', 25], ['big-5', 25]]);
  // nothing about the store's cost reaches a customer: the terms, the labels and the public slots carry no cost
  for (const t of [DEC_TERMS, DEC_TERMS_EN]) assert.doesNotMatch(t, /تكلف|cost/i);
  assert.ok(!c.prizes.some((p) => /تكلف|3 د/.test(p.label)));
  const pub = displaySlots({ ...c, active: true }, new Map(c.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.quantity])), Date.parse('2026-12-05T10:00:00Z'), 'new');
  for (const x of pub) assert.ok(!('unitCostJod' in x) && !('costMils' in x) && !('budget' in x), x.id);
  assert.equal(pub.find((x) => x.id === 'big-5').valueJod, 5, 'the customer sees the sale value 5, never the cost 3');
});

test('checkout: «أكثر من 5» — exactly 5.00 is below (nothing missing in money, but not enough); 5.01 applies; the text says «أكثر من»', () => {
  const p = { type: 'discount', valueJod: 1, minOrderJod: 5, minOrderRule: 'gt', appliesTo: 'this_order', status: 'issued', expiresAt: null };
  const cart = (subtotal) => ({ subtotal, volumeDiscount: 0, shippingCost: 1, previousDelivered: null });
  assert.deepEqual(prizeEffect(p, cart(5)), { state: 'below_min', minOrderJod: 5, missingJod: 0, rule: 'gt' });
  assert.deepEqual(prizeEffect(p, cart(3.5)), { state: 'below_min', minOrderJod: 5, missingJod: 1.5, rule: 'gt' });
  assert.equal(prizeEffect(p, cart(5.01)).state, 'applies');
  assert.equal(prizeEffect({ ...p, minOrderRule: 'gte' }, cart(5)).state, 'applies', 'older campaigns: 5 is enough');
  assert.match(prizeText(p, true), /أكثر من 5 د\.أ/);
  assert.equal(minPhrase(25, 'gt', true), 'أكثر من 25 د.أ');
  assert.equal(minPhrase(5, 'gte', true), '5 د.أ فأكثر');
  const big = { ...p, valueJod: 5, minOrderJod: 25 };
  assert.equal(prizeEffect(big, cart(25)).state, 'below_min');
  assert.equal(prizeEffect(big, cart(25.01)).state, 'applies');
});

test('9 segments always, in their place: grey ones are NEVER drawn (exact, every rand), the pointer can only land on an open one; nothing left -> 0% for every prize, no 15% shown', () => {
  const at = Date.parse('2026-12-05T10:00:00Z');
  const c = checkCampaign({ ...pending, active: true }).campaign;
  const pool = new Map(c.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.quantity]));
  pool.set('gift-2', 0);
  const shown = displaySlots(c, pool, at, 'new');
  assert.deepEqual(shown.map((x) => x.id), ['ship-1', 'disc-1', 'none-1', 'none-2', 'gift-2', 'watch-1', 'toy-1', 'big-5', 'none-3']);
  const open = new Set(shown.filter((x) => x.state === 'open').map((x) => x.id));
  const d = exactDraw(c, pool, at);
  for (const id of Object.keys(d.share)) assert.ok(open.has(id), `drawn ${id} must be an open segment`);
  for (const x of shown) if (x.state !== 'open') assert.equal(x.chance, 0, x.id);
  // the chances shown add up to 100% (no equal-size illusion: the list carries the real ones)
  assert.ok(Math.abs(shown.reduce((t, x) => t + x.chance, 0) - 1) < 0.005);
  // every prize gone or off: nothing can be won -> every prize 0%, «حظ أوفر» 100% (never a misleading 15%)
  for (const id of ['ship-1', 'disc-1', 'big-5']) pool.set(id, 0);
  const none = displaySlots(c, pool, at, 'new');
  assert.equal(none.length, 9);
  assert.ok(none.filter((x) => x.type !== 'none').every((x) => x.state !== 'open' && x.chance === 0));
  assert.ok(Math.abs(none.filter((x) => x.type === 'none').reduce((t, x) => t + x.chance, 0) - 1) < 0.005);
  assert.equal(exactDraw(c, pool, at).win, 0);
});

test('December = ONE welcome spin during the campaign: the template turns off the per-order spin, the Worker keeps it off; other campaigns unchanged', () => {
  const c = decCampaign();
  assert.equal(c.spinPerOrder, false, 'template: no extra spin per delivered order');
  const chk = checkCampaign(storableDraft(c));
  assert.deepEqual(chk.errors, []);
  assert.equal(chk.campaign.spinPerOrder, false, 'Worker: the setting is kept');
  assert.equal(chk.campaign.freeFirstChance, true, 'the welcome spin stays');
  const { spinPerOrder: _s, ...old } = storableDraft(c);
  assert.equal(checkCampaign(old).campaign.spinPerOrder, true, 'a campaign without the setting: unchanged (one spin per delivered order)');
  // the December terms say the same thing: one welcome spin per visitor — never «a new spin with every order»
  assert.match(DEC_TERMS, /لفة ترحيبية واحدة لكل زائر/);
  assert.match(DEC_TERMS_EN, /One welcome spin per visitor/);
  for (const t of [DEC_TERMS, DEC_TERMS_EN]) assert.doesNotMatch(t, /مع كل طلب|every (new )?(qualifying )?order/i);
});
