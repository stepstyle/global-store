// Layered understanding: free local planner first, model only for a real gap, local plan as the model's fallback.
// Synthetic messages (not from any evaluation set); fake models only — no network.
//   node --test tests/unit/assistantLayered.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleMessage, newSession, norm, planCompleteness, messageFamilies } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE } from '../../src/services/assistant/knowledge.ts';
import { fakePlan } from '../../src/services/assistant/understandingFake.ts';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const BASE = { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, ages: {}, now: new Date(Date.UTC(2026, 11, 7, 7)), understandingTimeoutMs: 200 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const model = (behaviour) => { let n = 0; return { id: 'fake-model', get n() { return n; }, async understand(m) {
  n++;
  if (behaviour === 'timeout') { await sleep(400); return { intents: [{ type: 'printDelivery' }] }; }
  if (behaviour === 'error') throw new Error('boom');
  if (behaviour === 'invalid') return { intents: [{ type: 'service', service: 'print', price: 0.05 }] };
  return typeof behaviour === 'function' ? behaviour(m) : behaviour;
} }; };
const ask = (m, ctx) => handleMessage(newSession(), m, { ...BASE, ...ctx });
const wa = (r) => r.reply.actions.filter((a) => a.kind === 'whatsapp').map((a) => decodeURIComponent(a.href.split('text=')[1] || '')).join('\n');

const COMPLETE = 'بدي أصور الهوية نسختين وأغلف شهادة التخرج';           // idCopy(2) + lamination: fully read locally
const GAP_CLAUSE = 'بدي أطبع 10 ورقات، وبتبعتوهم على السلط؟';             // 2nd clause unreadable by the rules
const GAP_FAMILY = 'بدي سكان لشهادة الميلاد وتطبعولي ياها نسختين';         // the rules miss the printing

test('CRITERIA: complete = every named family planned AND every clause explained (testable, no model)', () => {
  assert.deepEqual(planCompleteness(fakePlan(COMPLETE), COMPLETE, norm(COMPLETE)), { complete: true, missing: [], unexplainedClauses: 0 });
  assert.deepEqual(planCompleteness(fakePlan(GAP_CLAUSE), GAP_CLAUSE, norm(GAP_CLAUSE)), { complete: false, missing: [], unexplainedClauses: 1 });
  const g = planCompleteness(fakePlan(GAP_FAMILY), GAP_FAMILY, norm(GAP_FAMILY));
  assert.equal(g.complete, false); assert.deepEqual(g.missing, ['print']);
  assert.ok(messageFamilies(norm(GAP_FAMILY)).has('scan') && messageFamilies(norm(GAP_FAMILY)).has('print'));
  // a plan existing is not enough: an EMPTY-ish / partial plan is never "complete"
  assert.equal(planCompleteness({ intents: [{ type: 'service', service: 'lamination' }] }, COMPLETE, norm(COMPLETE)).complete, false);
});

test('COMPLETE local plan: the model is never called; same answer as without any model', async () => {
  for (const b of ['ok', 'timeout', 'invalid', 'error']) {
    const m = model(b === 'ok' ? { intents: [{ type: 'service', service: 'lamination' }] } : b);
    const r = await ask(COMPLETE, { understanding: m, localPlanner: fakePlan });
    assert.equal(m.n, 0, b);
    assert.equal(r.reply.route, 'local-plan');
    assert.deepEqual(r.reply.trace, { source: 'local-plan', ai: 'not-asked', localComplete: true });
  }
  const noModel = await ask(COMPLETE, { localPlanner: fakePlan });
  const withModel = await ask(COMPLETE, { understanding: model('timeout'), localPlanner: fakePlan });
  assert.deepEqual(withModel.reply, noModel.reply);
});

test('INCOMPLETE local plan + model TIMEOUT / ERROR / INVALID -> the local plan (one call, no retry), never the old engine', async () => {
  for (const b of ['timeout', 'error', 'invalid']) {
    const m = model(b);
    const r = await ask(GAP_CLAUSE, { understanding: m, localPlanner: fakePlan });
    assert.equal(m.n, 1, `${b}: exactly one call`);
    assert.equal(r.reply.route, 'local-plan-fallback', b);
    assert.equal(r.reply.trace.source, 'local-plan');
    assert.equal(r.reply.trace.ai, b);
    assert.equal(r.reply.engine, 'understanding+local');
  }
});

test('INCOMPLETE local plan + a CORRECT model plan -> the model plan is used', async () => {
  const m = model({ intents: [{ type: 'service', service: 'print', pages: 10 }, { type: 'printDelivery' }] });
  const r = await ask(GAP_CLAUSE, { understanding: m, localPlanner: fakePlan });
  assert.equal(m.n, 1); assert.equal(r.reply.route, 'compound'); assert.equal(r.reply.trace.source, 'ai');
  const m2 = model({ service: [{ service: 'scan' }, { service: 'print', copies: 2 }], dossier: [], product: [], printDelivery: false, hours: [], info: [] });
  const r2 = await ask(GAP_FAMILY, { understanding: m2, localPlanner: fakePlan });
  assert.equal(r2.reply.trace.source, 'ai', 'the v2 slot shape is accepted');
});

test('a model plan that DROPS what the local plan reliably read is not used (local plan instead)', async () => {
  const m = model({ intents: [{ type: 'printDelivery' }] });            // valid, but loses the printing itself
  const r = await ask(GAP_CLAUSE, { understanding: m, localPlanner: fakePlan });
  assert.equal(r.reply.route, 'local-plan-fallback');
  assert.equal(r.reply.trace.ai, 'drops-local');
});

test('NOT WORSE: for every model failure mode the answer equals the no-model answer (local layer only)', async () => {
  for (const msg of [COMPLETE, GAP_CLAUSE, GAP_FAMILY, 'بدي ملخص كيمياء للعاشر، وبتجيبوه للبيت؟', 'بدي ألوان شمع وكمان قديش التوصيل لمأدبا']) {
    const local = await ask(msg, { localPlanner: fakePlan });
    for (const b of ['timeout', 'error', 'invalid']) {
      const r = await ask(msg, { understanding: model(b), localPlanner: fakePlan });
      const strip = (x) => ({ ...x.reply, trace: undefined, route: x.reply.route === 'local-plan-fallback' ? 'local-plan' : x.reply.route });
      const l = { ...local.reply, trace: undefined, route: local.reply.route === 'local-plan-fallback' ? 'local-plan' : local.reply.route };
      assert.deepEqual(strip(r), l, `${msg} / ${b}`);
    }
  }
});

test('no local planner and the model fails -> the old local engine (unchanged behaviour)', async () => {
  const r = await ask(GAP_CLAUSE, { understanding: model('timeout') });
  assert.equal(r.reply.route, undefined);
  assert.equal(r.reply.engine, 'local');
});

test('DETAILS: copies, scan vs photocopy, and WHICH document stay right; nothing unconfirmed is promised', async () => {
  const r = await ask(COMPLETE, { localPlanner: fakePlan });
  const msg = wa(r);
  assert.match(msg, /تصوير الهويات/); assert.match(msg, /التغليف/);
  assert.match(msg, /«بدي أصور الهوية نسختين وأغلف شهادة التخرج»/, 'the customer’s own words carry the document name');
  assert.doesNotMatch(r.reply.text + msg, /دينار|قرش|متوفر|جاهز(?:ه|ة)? (?:بكرا|اليوم|خلال)|ببلاش|مجان/);
  const scan = await ask('بدي أعمل سكان لهوية وكمان أغلفها', { localPlanner: fakePlan });
  assert.doesNotMatch(wa(scan), /تصوير الهويات/, 'a scan is never turned into an ID photocopy');
  // the model may not turn a scan into a photocopy either (validator contradiction rule)
  const m = model({ intents: [{ type: 'service', service: 'idCopy' }, { type: 'service', service: 'lamination' }] });
  const r3 = await ask('بدي أعمل سكان لهوية، وشي تاني كمان', { understanding: m, localPlanner: fakePlan });
  assert.notEqual(r3.reply.trace?.source, 'ai');
});

test('trace carries no text (diagnostics only)', async () => {
  const r = await ask(GAP_CLAUSE, { understanding: model('timeout'), localPlanner: fakePlan });
  assert.deepEqual(Object.keys(r.reply.trace).sort(), ['ai', 'localComplete', 'source']);
  assert.doesNotMatch(JSON.stringify(r.reply.trace), /[؀-ۿ]/);
});
