// Prize wheel — the DECEMBER 2026 AD CAMPAIGN draft (owner's decisions 2026-12-03), checked with the WORKER's own
// functions (the ones a save, a spin and an order use) and the site's prize logic (what the customer is shown).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decCampaign, DEC_PLAN, DEC_STARTS_AT, DEC_ENDS_AT, worstCase, storableDraft, slotShares } from '../../src/services/wheelAdmin.ts';
import { prizeEffect, prizeText, meetsMin as siteMeetsMin, minPhrase } from '../../src/services/wheel.ts';
import { checkCampaign, campaignOpen, displaySlots, meetsMin, budgetState, affordable, costMils, bucketOf } from '../../workers/order-worker/src/wheel.js';

const draft = decCampaign();
/** the draft once the owner confirmed the watch / toy costs (EXAMPLE figures, never defaults) and switched them on */
const filled = (over = {}) => storableDraft({
  ...draft,
  prizes: draft.prizes.map((p) => (p.id === 'watch-1' ? { ...p, unitCostJod: 4, costConfirmed: true, active: true } : p.id === 'toy-1' ? { ...p, unitCostJod: 3, costConfirmed: true, active: true } : p)),
  ...over,
});

test('9 segments in the owner\'s order, three «حظ أوفر», nothing active by itself; slot 8 = gift sold 5, cost 3', () => {
  assert.deepEqual(draft.prizes.map((p) => p.id), ['ship-1', 'disc-1', 'none-1', 'none-2', 'gift-2', 'watch-1', 'toy-1', 'big-5', 'none-3']);
  assert.deepEqual(draft.prizes.map((p) => p.type), ['free_delivery', 'discount', 'none', 'none', 'gift', 'gift', 'gift', 'gift', 'none']);
  assert.equal(draft.prizes.filter((p) => p.type === 'none').length, 3);
  assert.equal(draft.active, false, 'a draft: the owner activates it');
  const big = draft.prizes.find((p) => p.id === 'big-5');
  assert.deepEqual([big.type, big.valueJod, big.unitCostJod, big.budget ?? 'cash', big.minOrderJod, big.active, !!big.typePending], ['gift', 5, 3, 'cash', 25, true, false]);
  for (const id of ['watch-1', 'toy-1']) {
    const p = draft.prizes.find((x) => x.id === id);
    assert.equal(p.active, false, id + ' off until its cost is confirmed');
    assert.equal(p.costConfirmed, false);
    assert.ok(!(p.unitCostJod > 0), id + ': no assumed cost');
  }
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

test('watch / toy costs unconfirmed do NOT block the campaign: saved, but they are OFF (never drawn, never shown, nothing at 0)', () => {
  const raw = checkCampaign(storableDraft(draft));
  assert.deepEqual(raw.errors, [], 'the rest of the campaign can be saved');
  assert.equal(raw.warnings.filter((w) => w.includes('متوقفة حتى إدخال تكلفتها الفعلية')).length, 2, raw.warnings.join(' | '));
  const c = { ...raw.campaign, active: true };
  assert.equal(c.prizes.find((p) => p.id === 'watch-1').active, false);
  const pool = new Map(c.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.quantity]));
  const shown = displaySlots(c, pool, Date.parse('2026-12-05T10:00:00Z'), 'new');
  assert.ok(!shown.some((s) => s.id === 'watch-1' || s.id === 'toy-1'), 'not shown as winnable');
  assert.deepEqual(shown.filter((s) => s.type !== 'none').map((s) => s.id).sort(), ['big-5', 'disc-1', 'gift-2', 'ship-1']);
  // even if someone ticks "active" without a confirmed cost (> 0), the Worker keeps it off
  const forced = checkCampaign(storableDraft({ ...draft, prizes: draft.prizes.map((p) => (p.id === 'watch-1' ? { ...p, active: true, unitCostJod: 4 } : p.id === 'toy-1' ? { ...p, active: true, costConfirmed: true } : p)) })).campaign;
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
  assert.deepEqual(worstCase(filled()), { cashJod: 13, inkindJod: 14 });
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

test('chances from the server weights: 4.8% to win something, cheap prizes most likely, big ones rare; the wheel shows only what can be won', () => {
  assert.equal(DEC_PLAN.reduce((s, x) => s + x.perMille, 0), 1000);
  const c = checkCampaign({ ...filled(), active: true }).campaign;
  const pool = new Map(c.prizes.filter((p) => p.type !== 'none').map((p) => [p.id, p.quantity]));
  const at = Date.parse('2026-12-05T10:00:00Z');
  const shown = displaySlots(c, pool, at, 'new');
  const chance = Object.fromEntries(shown.map((s) => [s.id, s.chance]));
  assert.equal(chance['disc-1'], 0.02);
  assert.equal(chance['gift-2'], 0.012);
  assert.equal(chance['ship-1'], 0.006);
  assert.equal(chance['watch-1'], 0.004);
  assert.equal(chance['big-5'], 0.002);
  const win = shown.filter((s) => s.type !== 'none').reduce((s, x) => s + x.chance, 0);
  assert.ok(Math.abs(win - 0.048) < 1e-9, String(win));
  // the dashboard's share (same weights) agrees
  assert.ok(Math.abs(slotShares(filled(), 'new')['disc-1'] - 0.02) < 1e-9);
  // the 5-JOD prize gone: it is no longer shown as winnable
  pool.set('big-5', 0);
  assert.ok(!displaySlots(c, pool, at, 'new').some((s) => s.id === 'big-5'));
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
