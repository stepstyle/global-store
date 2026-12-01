// Evaluation harness + routing + dual numbers (synthetic messages; no model, no network).
//   node --test tests/unit/aiEvalHarness.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPacer, runCase, scoreExtraction } from '../ai-eval/liveHarness.mjs';
import { handleMessage, newSession, looksCompound, norm, parseServiceSlots } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE } from '../../src/services/assistant/knowledge.ts';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const CTX = { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, ages: {}, now: new Date(Date.UTC(2026, 11, 7, 7)), understandingTimeoutMs: 300 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PLAN = { intents: [{ type: 'service', service: 'print', pages: 10 }, { type: 'service', service: 'binding' }] };
const fake = (ms, plan = PLAN) => { let n = 0; return { id: 'fake', get n() { return n; }, async understand() { n++; await sleep(ms); return plan; } }; };
const CASE = { id: 'H1', messages: ['بدي أطبع 10 ورقات وكمان أجلدهم', 'بدي أطبع 10 ورقات وكمان أجلدهم', 'بدي أطبع 10 ورقات وكمان أجلدهم'], plan: [] };

// ---------------------------------------------------------------- harness
test('HARNESS: pacing between turns never causes the understanding timeout (paced 500 ms, timeout 300 ms, model 60 ms)', async () => {
  const pacer = createPacer(500);
  const t0 = Date.now();
  const r = await runCase(CASE, fake(60), CTX, { pacer });
  assert.equal(r.invalidRun, false);
  assert.ok(r.perMessage.every((m) => m.called && m.validPlan && m.executed && m.route === 'compound' && !m.timedOut), JSON.stringify(r.perMessage));
  assert.ok(r.perMessage.every((m) => m.ms < 300), 'each call is timed on its own, without the pause');
  assert.ok(Date.now() - t0 >= 1000 && pacer.waitedMs >= 800, 'the pause really happened (between turns)');
});

test('HARNESS: the round-2 bug (pause INSIDE the provider) is detected as an invalid run, never as a correct answer', async () => {
  const r = await runCase({ ...CASE, messages: [CASE.messages[0]] }, fake(450), CTX);
  assert.equal(r.perMessage[0].validPlan, true);
  assert.equal(r.perMessage[0].executed, false);
  assert.equal(r.perMessage[0].timedOut, true);
  assert.equal(r.invalidRun, true);
  assert.equal(r.reply.engine, 'local');
});

test('HARNESS: the budget stops real calls (skipped calls are recorded, no call made); extraction scored separately', async () => {
  let left = 1;
  const p = fake(10);
  const r = await runCase(CASE, p, CTX, { budget: { left: () => left, spend: () => { left--; } } });
  assert.equal(p.n, 1);
  assert.deepEqual(r.calls.map((c) => Boolean(c.skipped)), [false, true, true]);
  assert.deepEqual(scoreExtraction({ plan: ['service:print', 'service:binding'], messages: ['x'] }, ['service:print', 'service:binding']), { all: true, exact: true });
  assert.deepEqual(scoreExtraction({ plan: ['service:print'], messages: ['x'] }, ['service:print', 'service:binding']), { all: true, exact: false });
  assert.deepEqual(scoreExtraction({ plan: ['service:print'], messages: ['x'] }, null), { all: false, exact: false });
  assert.deepEqual(scoreExtraction({ plan: [], messages: ['x', 'y'] }, null), { all: null, exact: null });
});

// ---------------------------------------------------------------- routing
test('ROUTER: a second question after «؟ / ،» is seen on the RAW text (norm drops the marks)', () => {
  const m = 'بدي ملزمة رياضيات للتاسع؟ ممكن تبعتوها اليوم';
  assert.equal(looksCompound(norm(m)), false, 'without the raw text the mark is lost');
  assert.equal(looksCompound(norm(m), m), true);
  assert.equal(looksCompound(norm('عندي ملخص فيزياء توجيهي وبتجيبوه عالبيت'), 'عندي ملخص فيزياء توجيهي وبتجيبوه عالبيت'), true, '«…و+بت…» joins a second question');
});

test('ROUTER: a greeting clause, a single clear request and a follow-up that starts with «وبت…» are NOT sent (no cost)', () => {
  for (const m of ['مرحبا، بدي أطبع ملف', 'لو سمحت، بدي أجلد مشروع', 'وبتوصلوا؟', 'بدي أطبع 20 ورقة', 'شو دوامكم يوم السبت؟']) {
    assert.equal(looksCompound(norm(m), m), false, m);
  }
});

test('LOW CONFIDENCE: an unreadable message of 3+ words asks the model ONCE; failure -> the same safe local answer', async () => {
  const p = fake(5, null);
  const local = await handleMessage(newSession(), 'عندي سؤال عن شغلة غريبة كتير', CTX);
  const r = await handleMessage(newSession(), 'عندي سؤال عن شغلة غريبة كتير', { ...CTX, understanding: p });
  assert.equal(p.n, 1); assert.equal(r.reply.engine, 'local');
  assert.deepEqual(r.reply, local.reply, 'a failed attempt gives exactly the local answer');
  // a clear product request with results is answered locally (no call)
  const clear = fake(5, null);
  await handleMessage(newSession(), 'بدي دفتر رسم', { ...CTX, understanding: clear });
  assert.equal(clear.n, 0);
  const short = fake(5, null);
  await handleMessage(newSession(), 'شغلة غريبة', { ...CTX, understanding: short });
  assert.equal(short.n, 0, 'too short to be worth a call');
  const ok = fake(5, { intents: [{ type: 'info', kind: 'payment' }] });
  const r2 = await handleMessage(newSession(), 'عندي سؤال عن شغلة غريبة كتير', { ...CTX, understanding: ok });
  assert.equal(r2.reply.route, 'low-confidence');
});

test('PRIVACY: a message carrying personal data is never sent on the low-confidence route', async () => {
  for (const m of ['اسمي أحمد ورقمي 0791234567', 'ساكن في شارع الجامعة عمارة 12', 'my name is John Smith please', 'ايميلي test@example.com لو سمحت']) {
    const p = fake(5, null);
    await handleMessage(newSession(), m, { ...CTX, understanding: p });
    assert.equal(p.n, 0, m);
  }
});

test('NO DOUBLE CALL: a compound message whose plan failed is not sent again at the low-confidence step', async () => {
  const p = fake(5, { intents: [{ type: 'service', service: 'print', price: 1 }] });   // invalid plan
  await handleMessage(newSession(), 'شو هاد الإشي؟ وكمان شو هداك', { ...CTX, understanding: p });
  assert.ok(p.n <= 1, `calls: ${p.n}`);
});

// ---------------------------------------------------------------- duals (closed list)
test('DUAL: «صورتين / ورقتين / صفحتين» = 2 pages, «نسختين» = 2 copies; «وجهين» stays two-sided, never a quantity', () => {
  assert.equal(parseServiceSlots(norm('بدي أطبع صورتين شخصي'), null).pages, 2);
  assert.equal(parseServiceSlots(norm('بدي أطبع ورقتين'), null).pages, 2);
  assert.equal(parseServiceSlots(norm('بدي أصور نسختين'), null).copies, 2);
  const sides = parseServiceSlots(norm('بدي أطبع ملف وجهين'), null);
  assert.equal(sides.pages, undefined); assert.equal(sides.copies, undefined);
  assert.equal(parseServiceSlots(norm('بدي أطبع 30 ورقة صورتين'), null).pages, 30, 'a written number wins');
  assert.equal(parseServiceSlots(norm('بعد يومين بدي أطبع'), null).pages, undefined, 'time words are not quantities');
});
