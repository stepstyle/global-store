// Phase 1 — understanding layer (FAKE provider only; no network, no model).
//   node --test tests/unit/libraryAssistantUnderstanding.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleMessage, newSession, looksCompound, norm, READY_ANSWER } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE, SERVICE_PRICE_ANSWER } from '../../src/services/assistant/knowledge.ts';
import { validatePlan, PLAN_JSON_SCHEMA, MAX_INTENTS } from '../../src/services/assistant/understanding.ts';
import { createFakeUnderstandingProvider, fakePlan, FAKE_MODES } from '../../src/services/assistant/understandingFake.ts';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const REAL = new Set(PRODUCTS.map((p) => p.id));
const NOW = new Date(Date.UTC(2026, 11, 7, 7, 0));
async function chat(messages, understanding = createFakeUnderstandingProvider('ok')) {
  let session = newSession(); let last = null;
  for (const m of messages) { const r = await handleMessage(session, m, { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, now: NOW, understanding, understandingTimeoutMs: 300 }); session = r.session; last = r.reply; }
  return { last, session };
}
const local = async (messages) => { let session = newSession(); let last = null; for (const m of messages) { const r = await handleMessage(session, m, { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, now: NOW }); session = r.session; last = r.reply; } return last; };
const waOf = (r) => r.actions.filter((a) => a.kind === 'whatsapp');
const waText = (r) => waOf(r).map((a) => decodeURIComponent(a.href.split('text=')[1])).join('\n');
const MONEY = /\d+(?:\.\d+)?\s*(?:قرش|قروش|فلس)|(?:طباعة|تصوير|تجليد|تغليف|سكانر)[^.\n]{0,25}\d+\s*(?:دينار|دنانير)|مجان|ببلاش/;
const NO_TIME = /(?:جاهز|بتجهز|بنجهز)\S*\s+(?:بكرة|اليوم|خلال|الساعة)|خلال \d+ (?:ساع|يوم)/;

// ---------------------------------------------------------------- strict validation
const MSG = 'بدي أطبع 30 ورقة ملون وكمان بدي دوسية رياضيات توجيهي';
test('validatePlan: a correct plan passes unchanged', () => {
  const p = validatePlan({ intents: [{ type: 'service', service: 'print', pages: 30, color: 'color' }, { type: 'dossier', subject: 'رياضيات', grade: 'توجيهي' }] }, MSG);
  assert.deepEqual(p.intents.map((i) => i.type), ['service', 'dossier']);
  assert.ok(validatePlan(JSON.stringify({ intents: [{ type: 'printDelivery' }] }), MSG), 'a JSON string is accepted');
});

test('validatePlan: ANY invalid field rejects the WHOLE plan (nothing partial is executed)', () => {
  const ok = { type: 'service', service: 'print', pages: 30 };
  const bad = [
    { intents: [ok, { type: 'service', service: 'print', price: 0.05 }] },                  // price field
    { intents: [ok, { type: 'product', query: 'دفتر', stock: 99 }] },                        // stock field
    { intents: [ok, { type: 'dossier', subject: 'رياضيات', age: 3 }] },                      // age field
    { intents: [ok, { type: 'service', service: 'print', readyAt: 'بكرة' }] },               // time field
    { intents: [ok], reply: 'الطباعة ببلاش' },                                               // free text for the customer
    { intents: [{ type: 'service', service: 'print', pages: 31 }] },                         // 31 is not in the message
    { intents: [{ type: 'service', service: 'print', pages: 30.5 }] },                       // not an integer
    { intents: [{ type: 'service', service: 'coffee' }] },                                   // unknown service
    { intents: [{ type: 'dossier', subject: 'فلسفة' }] },                                    // unknown subject
    { intents: [{ type: 'hours', when: 'day', day: 9 }] },                                   // day out of range
    { intents: [{ type: 'product', query: 'سكوتر ذهبي' }] },                                 // words not in the message
    { intents: [{ type: 'info', kind: 'prices' }] },                                         // unknown info kind
    { intents: [{ type: 'teleport' }] },                                                     // unknown type
    { intents: [] }, { intents: Array.from({ length: MAX_INTENTS + 1 }, () => ({ type: 'printDelivery' })) },
    {}, null, 'not json', 'Here is the plan: {"intents":[]}', [ok], { intents: [ok], extra: 1 },
  ];
  for (const b of bad) assert.equal(validatePlan(b, MSG), null, JSON.stringify(b));
});

test('validatePlan: a day is accepted only when the message names a day', () => {
  assert.equal(validatePlan({ intents: [{ type: 'hours', when: 'day', day: 5 }] }, 'شو دوامكم؟'), null);
  assert.ok(validatePlan({ intents: [{ type: 'hours', when: 'day', day: 5 }] }, 'بتفتحوا الجمعة؟'));
});

test('the JSON schema has no field for prices, stock, ages, times or availability', () => {
  const slots = Object.entries(PLAN_JSON_SCHEMA.properties).filter(([, s]) => s.type === 'array');
  const fields = [...new Set(slots.flatMap(([, s]) => Object.keys(s.items.properties)))];
  for (const [, s] of slots) assert.equal(s.items.additionalProperties, false);
  // whole field names (a substring test would flag «pages» for «age»)
  const FORBIDDEN = /^(?:price|prices|cost|stock|qty|quantity|age|ages|minAge|time|readyAt|readyTime|date|eta|available|availability|reply|text|message|answer)$/i;
  for (const f of fields) assert.doesNotMatch(f, FORBIDDEN, f);
  assert.deepEqual(fields.filter((f) => /price|stock|time|date|avail|reply|message/i.test(f) && !/^asks/.test(f)), [], 'only «asks…» flags mention a price / time (they ask, never state)');
  assert.equal(PLAN_JSON_SCHEMA.additionalProperties, false);
});

// ---------------------------------------------------------------- router
test('router: compound messages call the provider; clear single requests never do (no cost)', () => {
  for (const q of ['بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية', 'بدي أطبع صور وأجلد بحث', 'وين محلكم وشو دوامكم؟', 'عندكم دفاتر؟ وكمان بدي أصور هوية']) assert.ok(looksCompound(norm(q)), q);
  for (const q of ['بدي أطبع PDF', 'عندكم دفاتر؟', 'شو دوامكم؟', 'بدي هدية', 'عندكم تصوير؟', 'بدي دوسية رياضيات']) assert.ok(!looksCompound(norm(q)), q);
});

test('a single clear request is answered by the local engine even with a provider (identical reply)', async () => {
  for (const q of ['بدي أطبع PDF ملون 20 ورقة', 'دفاتر', 'شو دوامكم؟', 'عندكم دوسية رياضيات توجيهي؟']) {
    const a = await chat([q]); const b = await local([q]);
    assert.equal(a.last.engine, 'local', q);
    assert.equal(a.last.text, b.text, q);
  }
});

// ---------------------------------------------------------------- compound execution
test('«بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية»: both parts answered, ONE combined WhatsApp message', async () => {
  const { last, session } = await chat(['بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية']);
  assert.equal(last.engine, 'understanding+local');
  assert.match(last.text, /طباعة المستندات/);
  assert.match(last.text, /تجهيز الدوسيات والملازم/);
  const wa = waOf(last);
  assert.equal(wa.length, 1, 'one WhatsApp button');
  assert.equal(wa[0].label, 'إرسال الملف على واتساب');
  assert.match(waText(last), /عندي أكثر من طلب:[\s\S]*1\) بدي طباعة[\s\S]*2\) بدي أستفسر عن توفر وسعر/);
  assert.ok(session.service && session.dossier, 'both contexts kept for follow-ups');
});

test('compound answers keep every rule: no service price amount, no ready time, real products only', async () => {
  const qs = ['بدي أطبع 30 ورقة ملون وكمان بدي أصور هوية، قديش السعر ومتى بتجهزوهم؟', 'عندكم دفاتر؟ وكمان بدي أصور هوية', 'بدي هدية لبنت عمرها 7 وكمان بدي أطبع بطاقة',
    'بدي أبعثلكم صور على واتساب وتوصلولي إياهم', 'بدي سكان للشهادة وكمان أغلفها، وبتوصلوهم؟'];
  for (const q of qs) {
    const { last } = await chat([q]);
    assert.doesNotMatch(`${last.text}\n${waText(last)}`, MONEY, q);
    assert.doesNotMatch(last.text, NO_TIME, q);
    for (const p of last.products) assert.ok(REAL.has(p.id), `${q}: real product`);
    for (const p of last.products) assert.equal(p.ageLabel, null, `${q}: no age without approval`);
  }
  const r = await chat(['بدي أطبع 30 ورقة ملون وكمان بدي أصور هوية، قديش السعر ومتى بتجهزوهم؟']);
  assert.ok(r.last.text.includes(SERVICE_PRICE_ANSWER));
  assert.ok(r.last.text.includes(READY_ANSWER));
});

test('«بدي أبعثلكم صور على واتساب وتوصلولي إياهم»: photo printing + delivery (the local reading was a general delivery question)', async () => {
  const before = await local(['بدي أبعثلكم صور على واتساب وتوصلولي إياهم']);
  assert.equal(before.topic, 'info');
  const { last } = await chat(['بدي أبعثلكم صور على واتساب وتوصلولي إياهم']);
  assert.match(last.text, /طباعة الصور/);
  assert.match(last.text, /منوصّل المطبوعات/);
  assert.match(waText(last), /بدي طباعة الصور[\s\S]*بدي توصيل/);
});

test('dossier + «بتوصلوها؟»: delivery line + the WhatsApp message says delivery is wanted; no dossier confirmed', async () => {
  const { last } = await chat(['عندكم دوسية رياضيات للتوجيهي؟ وإذا موجودة بتوصلوها؟']);
  assert.match(last.text, /بالذات مش مسجّلة على الموقع/);
  assert.match(last.text, /منوصّل المطبوعات/);
  assert.match(waText(last), /المادة: رياضيات[\s\S]*بدي توصيل/);
});

test('a follow-up after a compound message continues the right context', async () => {
  const { last } = await chat(['بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية', 'كيمياء']);
  assert.equal(last.topic, 'dossier');
  assert.match(waText(last), /المادة: كيمياء/);
});

// ---------------------------------------------------------------- fallback
test('every broken / malicious provider mode -> exactly the local reply (never a partial or injected answer)', async () => {
  const qs = ['بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية', 'عندكم دفاتر؟ وكمان بدي أصور هوية', 'وين محلكم وشو دوامكم؟'];
  for (const mode of FAKE_MODES.filter((m) => !['ok', 'single'].includes(m))) {
    for (const q of qs) {
      const a = await chat([q], createFakeUnderstandingProvider(mode));
      const b = await local([q]);
      assert.equal(a.last.engine, 'local', `${mode}: ${q}`);
      assert.equal(a.last.text, b.text, `${mode}: ${q}`);
      assert.doesNotMatch(a.last.text, /سكوتر ذهبي|ببلاش اليوم|بكرة الساعة 10/, `${mode}: nothing injected reaches the customer`);
    }
  }
});

test('a hanging provider is cut by the timeout and the local engine answers', async () => {
  const t0 = Date.now();
  const { last } = await chat(['بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية'], createFakeUnderstandingProvider('timeout'));
  assert.equal(last.engine, 'local');
  assert.ok(Date.now() - t0 < 2000);
});

test('the provider receives only the message and the topic name — no earlier messages or personal data', async () => {
  const seen = [];
  const spy = { id: 'spy', async understand(message, opts) { seen.push({ message, opts: JSON.parse(JSON.stringify(opts.context)) }); return fakePlan(message); } };
  let session = newSession();
  for (const m of ['اسمي أحمد ورقمي 0791234567', 'بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية']) {
    session = (await handleMessage(session, m, { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, now: NOW, understanding: spy })).session;
  }
  assert.equal(seen.length, 1, 'only the compound message reached the provider');
  assert.deepEqual(Object.keys(seen[0].opts), ['focus']);
  assert.doesNotMatch(JSON.stringify(seen), /احمد|0791234567/);
});

test('the fake provider only ever produces plans the validator accepts (or nothing)', () => {
  for (const q of ['بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية', 'بدي أطبع 30 ورقة ملون', 'وين محلكم وشو دوامكم الجمعة؟', 'عندكم دفاتر؟ وكمان بدي أصور هوية', 'بدي دوسية انجليزي الصف 9']) {
    const p = fakePlan(q);
    if (p.intents.length) assert.ok(validatePlan(p, q), `${q}: ${JSON.stringify(p)}`);
  }
});

test('a compound reply shows one question and no «tell me more» line pointing at a hidden question', async () => {
  const { last } = await chat(['بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية']);
  assert.equal(last.question.text, 'كم ورقة تقريبًا؟');
  assert.doesNotMatch(last.text, /احكيلي كمان تفصيلة/);
});
