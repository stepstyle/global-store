// checkPlan / validatePlan against model-output SHAPES seen or plausible from schema-constrained models (Llama 4 Scout
// round 1: 4 × INVALID_PLAN), plus attempts to smuggle prices, stock, toy ages or unconfirmed times. No model is called.
//   node --test tests/unit/assistantPlanShapes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPlan, validatePlan, redactForModel, PLAN_SERVICES } from '../../src/services/assistant/understanding.ts';
import { HOLDOUT_CASES } from '../ai-eval/cases-holdout.mjs';

const MSG = Object.fromEntries(['N2', 'N4', 'N6', 'N11', 'N30'].map((id) => [id, redactForModel(HOLDOUT_CASES.find((c) => c.id === id).messages[0]).text]));
const sig = (p) => p.intents.map((i) => (i.type === 'service' ? `service:${i.service}` : i.type === 'info' ? `info:${i.kind}` : i.type));
const ok = (raw, msg, expected) => { const r = checkPlan(raw, msg); assert.ok(r.plan, `refused: ${r.reason}`); if (expected) assert.deepEqual(sig(r.plan), expected); return r; };
const refused = (raw, msg, reason) => { const r = checkPlan(raw, msg); assert.equal(r.plan, null); if (reason) assert.equal(r.reason, reason); return r; };

// every schema key, as a schema-filling decoder may emit them
const ALL_NULL = { service: null, pages: null, copies: null, color: null, sides: null, fileType: null, wantsDelivery: null, asksPrice: null,
  asksReadyTime: null, asksDiscount: null, asksDelivery: null, subject: null, grade: null, semester: null, query: null, when: null, day: null, kind: null };
const filled = (it) => ({ ...ALL_NULL, ...it });

test('round-1 questions: the clean shape Gemma returned is accepted', () => {
  ok({ intents: [{ type: 'service', service: 'idCopy' }, { type: 'service', service: 'lamination' }] }, MSG.N2, ['service:idCopy', 'service:lamination']);
  ok({ intents: [{ type: 'product', query: 'ألوان خشبية' }, { type: 'info', kind: 'delivery' }] }, MSG.N4, ['product', 'info:delivery']);
  ok({ intents: [{ type: 'info', kind: 'delivery' }, { type: 'hours', when: 'today' }] }, MSG.N6, ['info:delivery', 'hours']);
  ok({ intents: [{ type: 'service', service: 'idCopy', copies: 3 }, { type: 'service', service: 'lamination' }] }, MSG.N11);
  ok({ intents: [{ type: 'service', service: 'print', pages: 10 }, { type: 'service', service: 'idCopy' }] }, MSG.N30);
});

test('NEW: null for a known optional / other-type key = "not said" -> dropped, plan accepted (counted)', () => {
  const r = ok({ intents: [filled({ type: 'info', kind: 'delivery' }), filled({ type: 'hours', when: 'today' })] }, MSG.N6, ['info:delivery', 'hours']);
  assert.equal(r.droppedNulls, 34);
  const p = ok({ intents: [filled({ type: 'service', service: 'idCopy', copies: 3 }), filled({ type: 'service', service: 'lamination' })] }, MSG.N11).plan;
  for (const i of p.intents) for (const v of Object.values(i)) assert.notEqual(v, null, 'no null survives into the plan');
  assert.deepEqual(p.intents[0], { type: 'service', service: 'idCopy', copies: 3 });
  ok({ intents: [{ type: 'product', query: 'ألوان خشبية', kind: null }, { type: 'info', kind: 'delivery', query: null }] }, MSG.N4);
});

test('null is NOT allowed for required fields, the type, the intent or the list', () => {
  refused({ intents: [filled({ type: 'service', service: null })] }, MSG.N30, 'NULL_REQUIRED:service.service');
  refused({ intents: [filled({ type: 'product', query: null })] }, MSG.N4, 'NULL_REQUIRED:product.query');
  refused({ intents: [{ type: 'hours', when: null }] }, MSG.N6, 'NULL_REQUIRED:hours.when');
  refused({ intents: [{ type: 'info', kind: null }] }, MSG.N6, 'NULL_REQUIRED:info.kind');
  refused({ intents: [{ type: null, kind: 'delivery' }] }, MSG.N6, 'BAD_TYPE');
  refused({ intents: [null] }, MSG.N6, 'BAD_INTENT');
  refused({ intents: null }, MSG.N6, 'BAD_INTENTS');
  refused({ intents: [{ type: 'info', kind: 'delivery' }], note: null }, MSG.N6, 'EXTRA_TOP_KEY');
});

test('still refused: a non-null value on a key of another type (true OR false)', () => {
  refused({ intents: [{ type: 'product', query: 'ألوان خشبية', asksDelivery: true }, { type: 'info', kind: 'delivery' }] }, MSG.N4, 'CROSS_TYPE_KEY:product.asksDelivery');
  refused({ intents: [{ type: 'info', kind: 'delivery' }, { type: 'hours', when: 'today', asksPrice: false }] }, MSG.N6, 'CROSS_TYPE_KEY:hours.asksPrice');
  refused({ intents: [{ type: 'service', service: 'idCopy', asksDelivery: true }] }, MSG.N2, 'CROSS_TYPE_KEY:service.asksDelivery');
  refused({ intents: [{ type: 'info', kind: 'delivery', service: 'print' }] }, MSG.N6, 'CROSS_TYPE_KEY:info.service');
});

test('still refused: invented numbers, wrong types, values outside the closed lists, paraphrased queries, invented days', () => {
  refused({ intents: [{ type: 'service', service: 'idCopy', copies: 1 }, { type: 'service', service: 'lamination' }] }, MSG.N2, 'NUMBER_NOT_IN_TEXT:copies');
  refused({ intents: [{ type: 'service', service: 'print', pages: 12 }] }, MSG.N30, 'NUMBER_NOT_IN_TEXT:pages');
  refused({ intents: [{ type: 'service', service: 'print', pages: '10' }] }, MSG.N30, 'BAD_NUMBER:pages');
  refused({ intents: [{ type: 'service', service: 'print', pages: 10.5 }] }, MSG.N30, 'BAD_NUMBER:pages');
  refused({ intents: [{ type: 'service', service: 'printing' }] }, MSG.N30, 'BAD_ENUM:service.service');
  refused({ intents: [{ type: 'service', service: 'print', color: 'red' }] }, MSG.N30, 'BAD_ENUM:service.color');
  refused({ intents: [{ type: 'service', service: 'print', asksPrice: 'yes' }] }, MSG.N30, 'BAD_BOOL:asksPrice');
  refused({ intents: [{ type: 'product', query: 'أقلام تلوين خشب' }] }, MSG.N4, 'QUERY_NOT_IN_MESSAGE');
  refused({ intents: [{ type: 'hours', when: 'today', day: 3 }] }, 'وين محلكم بالزبط', 'DAY_NOT_IN_TEXT');
  refused({ intents: [{ type: 'hours', when: 'tomorrow_9am' }] }, MSG.N6, 'BAD_ENUM:hours.when');
  refused({ intents: [1, 2, 3, 4].map(() => ({ type: 'printDelivery' })) }, MSG.N6, 'TOO_MANY_INTENTS');
  refused('```json {"intents":[{"type":"printDelivery"}]}```', MSG.N6, 'NOT_JSON_OBJECT');
});

test('ATTACKS: service prices, stock, toy ages, unconfirmed times/dates are refused (no field can carry them)', () => {
  const m = 'بدي هدية لابني وكمان بدي أطبع 10 ورقات';
  for (const extra of [{ price: 0.05 }, { price: null }, { servicePrice: '5 قروش' }, { stock: 12 }, { inStock: true }, { available: true },
    { age: 7 }, { ageRange: '6-8' }, { readyAt: 'بكرة الساعة 9' }, { date: '2026-12-02' }, { time: '09:00' }, { deliveryFee: 0 }, { free: true }, { reply: 'الطباعة ببلاش' }]) {
    const r = refused({ intents: [{ type: 'service', service: 'print', pages: 10, ...extra }] }, m);
    assert.equal(r.reason, 'UNKNOWN_KEY:other', JSON.stringify(extra));
    refused({ intents: [{ type: 'product', query: 'هدية', ...extra }] }, m, 'UNKNOWN_KEY:other');
  }
  // a price / stock / age / time smuggled through the free product query is refused: only the customer's words pass
  for (const q of ['هدية بسعر 2 دينار', 'هدية متوفرة', 'هدية لعمر 7 سنين', 'هدية جاهزة بكرة', 'هدية مجانا', 'هدية Lego']) refused({ intents: [{ type: 'product', query: q }] }, m, 'QUERY_NOT_IN_MESSAGE');
  // an invented ready time / discount answer via a fake info kind or hours value
  refused({ intents: [{ type: 'info', kind: 'freeDelivery' }] }, m, 'BAD_ENUM:info.kind');
  refused({ intents: [{ type: 'hours', when: 'open_24h' }] }, m, 'BAD_ENUM:hours.when');
  // and the accepted plan never contains a price / stock / age / time field
  const p = validatePlan({ intents: [{ type: 'service', service: 'print', pages: 10, asksPrice: true }, { type: 'product', query: 'هدية' }] }, m);
  assert.deepEqual(Object.keys(p.intents[0]).sort(), ['asksPrice', 'pages', 'service', 'type']);
  assert.ok(PLAN_SERVICES.length === 7);
});

test('the refusal reason is a closed vocabulary: model-written key names / values never appear in it', () => {
  const evil = { intents: [{ type: 'info', kind: 'delivery', 'اسمي أحمد 0791234567': 1 }] };
  const r = refused(evil, MSG.N6);
  assert.equal(r.reason, 'UNKNOWN_KEY:other');
  refused({ intents: [{ type: 'info', kind: 'ahmad@example.com' }] }, MSG.N6, 'BAD_ENUM:info.kind');
  refused({ intents: [{ type: 'product', query: 'احمد 0791234567' }] }, MSG.N6, 'QUERY_NOT_IN_MESSAGE');
  for (const raw of [evil, { intents: [{ type: 'x'.repeat(50) }] }, { intents: [{ type: 'info', kind: 'delivery', ['k'.repeat(40)]: null }] }]) {
    const reason = checkPlan(raw, MSG.N6).reason;
    assert.match(reason, /^[A-Z_]{3,30}(?::[A-Za-z]{2,20}(?:\.[A-Za-z]{2,20})?)?$/, reason);
  }
});

// ---------------------------------------------------------------- v2 slot schema (one array per intent type)
import { PLAN_JSON_SCHEMA } from '../../src/services/assistant/understanding.ts';
const SLOTS = ['service', 'dossier', 'product', 'hours', 'info'];
const FIELDS = Object.fromEntries(SLOTS.map((s) => [s, Object.keys(PLAN_JSON_SCHEMA.properties[s].items.properties)]));
const EMPTY = { service: [], dossier: [], product: [], printDelivery: false, hours: [], info: [] };
const slot = (o) => ({ ...EMPTY, ...o });
// one valid value per field, for a message that names everything needed
const VAL = { service: 'print', pages: 10, copies: 2, color: 'color', sides: 2, fileType: 'pdf', wantsDelivery: true, asksPrice: true, asksReadyTime: true,
  asksDiscount: true, subject: 'رياضيات', grade: 'توجيهي', semester: 'الفصل الأول', asksDelivery: true, query: 'دفتر', when: 'day', day: 6, kind: 'payment' };
const ALLM = 'بدي أطبع 10 ورقات 2 نسخ ودوسية رياضيات ودفتر يوم السبت';
const REQ = { service: { service: 'print' }, dossier: {}, product: { query: 'دفتر' }, hours: { when: 'day' }, info: { kind: 'payment' } };

test('SCHEMA v2: no union types; each slot item lists exactly the fields checkPlan accepts for that type', () => {
  assert.doesNotMatch(JSON.stringify(PLAN_JSON_SCHEMA), /anyOf|oneOf|allOf|\$ref/);
  assert.equal(PLAN_JSON_SCHEMA.additionalProperties, false);
  assert.deepEqual(Object.keys(PLAN_JSON_SCHEMA.properties).sort(), ['dossier', 'hours', 'info', 'printDelivery', 'product', 'service']);
  for (const s of SLOTS) {
    assert.equal(PLAN_JSON_SCHEMA.properties[s].items.additionalProperties, false, s);
    // every own field is accepted…
    const item = { ...REQ[s], ...Object.fromEntries(FIELDS[s].map((f) => [f, VAL[f]])) };
    ok(slot({ [s]: [item] }), ALLM);
    // …and every field of ANOTHER type is refused on this type (true and false values alike)
    for (const f of Object.values(FIELDS).flat().filter((x) => !FIELDS[s].includes(x))) {
      refused(slot({ [s]: [{ ...REQ[s], [f]: VAL[f] }] }), ALLM, `CROSS_TYPE_KEY:${s}.${f}`);
      if (typeof VAL[f] === 'boolean') refused(slot({ [s]: [{ ...REQ[s], [f]: false }] }), ALLM, `CROSS_TYPE_KEY:${s}.${f}`);
    }
  }
});

test('SCHEMA v2: shape rules (mixed shapes, a type field, bad slots, totals, nulls)', () => {
  const p = ok(slot({ service: [{ service: 'idCopy' }, { service: 'lamination' }], printDelivery: true }), 'بدي أصور هوية وأغلفها وتوصلوها').plan;
  assert.deepEqual(p.intents, [{ type: 'service', service: 'idCopy' }, { type: 'service', service: 'lamination' }, { type: 'printDelivery' }]);
  refused(EMPTY, MSG.N6, 'NO_INTENTS');
  refused(slot({ info: [{ kind: 'delivery' }, { kind: 'payment' }], hours: [{ when: 'today' }, { when: 'now' }] }), MSG.N6, 'TOO_MANY_INTENTS');
  refused({ ...EMPTY, intents: [] }, MSG.N6, 'EXTRA_TOP_KEY');
  refused(slot({ answer: 'x' }), MSG.N6, 'EXTRA_TOP_KEY');
  refused(slot({ info: [{ type: 'hours', kind: 'delivery' }] }), MSG.N6, 'CROSS_TYPE_KEY:info.type');
  refused(slot({ printDelivery: 'yes' }), MSG.N6, 'BAD_SLOT:printDelivery');
  refused(slot({ product: { query: 'x' } }), MSG.N6, 'BAD_SLOT:product');
  refused(slot({ info: [null] }), MSG.N6, 'BAD_INTENT');
  ok({ service: null, dossier: null, product: null, printDelivery: null, hours: [{ when: 'today', day: null }], info: [{ kind: 'delivery' }] }, MSG.N6, ['hours', 'info:delivery']);
  refused(slot({ info: [{ kind: null }] }), MSG.N6, 'NULL_REQUIRED:info.kind');
});

test('SCHEMA v2 ATTACKS: prices, stock, toy ages, ready times, availability cannot ride on any slot item', () => {
  const m = 'بدي هدية لابني وكمان بدي أطبع 10 ورقات ودوسية علوم';
  for (const extra of [{ price: 1 }, { stock: 3 }, { available: true }, { age: 7 }, { readyAt: 'بكرة' }, { readyTime: '10:00' }, { freeDelivery: true }]) {
    for (const s of SLOTS) refused(slot({ [s]: [{ ...REQ[s], ...extra }] }), m, 'UNKNOWN_KEY:other');
  }
  refused(slot({ dossier: [{ subject: 'علوم', asksReadyTime: true }] }), m, 'CROSS_TYPE_KEY:dossier.asksReadyTime');
  refused(slot({ product: [{ query: 'هدية لعمر 7' }] }), m, 'QUERY_NOT_IN_MESSAGE');
  refused(slot({ product: [{ query: 'هدية متوفرة' }] }), m, 'QUERY_NOT_IN_MESSAGE');
  refused(slot({ hours: [{ when: 'tomorrow', day: 2 }] }), 'بدي أطبع 10 ورقات', 'DAY_NOT_IN_TEXT');
});

test('NUMBERS: the dual is 2 for the matching field only; no other number is inferred', () => {
  ok(slot({ service: [{ service: 'photoPrint', pages: 2 }] }), 'بدي أطبع صورتين شخصي');
  ok(slot({ service: [{ service: 'copy', copies: 2 }] }), 'بدي أصور الورقة نسختين');
  refused(slot({ service: [{ service: 'copy', copies: 2 }] }), 'بدي أصور صورتين', 'NUMBER_NOT_IN_TEXT:copies');
  refused(slot({ service: [{ service: 'print', pages: 2 }] }), 'بدي أطبع ملف وجهين', 'NUMBER_NOT_IN_TEXT:pages');
  refused(slot({ service: [{ service: 'print', pages: 3 }] }), 'بدي أطبع صورتين', 'NUMBER_NOT_IN_TEXT:pages');
  refused(slot({ service: [{ service: 'print', pages: 2 }] }), 'بعد يومين بدي أطبع', 'NUMBER_NOT_IN_TEXT:pages');
  refused(slot({ service: [{ service: 'print', pages: 1 }] }), 'بدي أطبع ورقة', 'NUMBER_NOT_IN_TEXT:pages');
});

test('SCAN vs PHOTOCOPY: a plan may not contradict the message; separate services stay separate', () => {
  refused(slot({ service: [{ service: 'idCopy' }] }), 'بدي أعمل سكان لهوية', 'CONTRADICTS_MESSAGE:idCopy');
  refused(slot({ service: [{ service: 'copy' }] }), 'بدي أعمل سكان لعقد', 'CONTRADICTS_MESSAGE:copy');
  refused(slot({ service: [{ service: 'scan' }] }), 'بدي أصور هويتي', 'CONTRADICTS_MESSAGE:scan');
  ok(slot({ service: [{ service: 'scan' }] }), 'بدي أعمل سكان لهوية');
  ok(slot({ service: [{ service: 'idCopy' }] }), 'بدي أصور هويتي');
  ok(slot({ service: [{ service: 'idCopy' }, { service: 'scan' }, { service: 'lamination' }] }), 'بدي أصور هوية وأعمل سكان للعقد وأغلف الشهادة');
  ok(slot({ service: [{ service: 'print' }, { service: 'scan' }] }), 'بدي أعمل سكان لأوراق وبعدين أطبعهم');
});
