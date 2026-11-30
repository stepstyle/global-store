// Trial Worker — local tests with a MOCK model and an in-memory KV (no Cloudflare, no network).
//   node --test workers/assistant-ai-trial/test/trial.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { config, extractJson, HARD_DAILY_MAX } from '../src/index.js';

const TOKEN = 'x'.repeat(40) + 'trial-test-token-0123456789';
function kv() { const m = new Map(); return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, String(v)); } }; }
function env(over = {}) {
  const calls = [];
  const ai = { async run(model, input) { calls.push({ model, input }); return over.answer ? over.answer(input) : { response: { intents: [{ type: 'service', service: 'print' }, { type: 'dossier' }] }, usage: { prompt_tokens: 900, completion_tokens: 40 } }; } };
  return { calls, env: { TRIAL_TOKEN: TOKEN, TRIAL_KV: kv(), AI: ai, DAILY_LIMIT: '100', RATE_PER_MIN: '1000', MODELS: '@cf/meta/llama-4-scout-17b-16e-instruct,@cf/google/gemma-4-26b-a4b-it', ...over.env } };
}
const M = '@cf/meta/llama-4-scout-17b-16e-instruct';
const req = (body, { token = TOKEN, path = '/ai/turn', method = 'POST' } = {}) => new Request(`https://trial.example${path}`, {
  method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
let clock = Date.UTC(2026, 11, 2, 9, 0);
const call = async (e, body, o) => { const r = await worker.fetch(req(body, o), e, {}, { now: clock }); return { status: r.status, body: await r.json(), headers: r.headers }; };
const MSG = 'بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية';

test('authentication: no token / wrong token / weak or missing secret -> 401, the model is never called', async () => {
  const { env: e, calls } = env();
  assert.equal((await call(e, { message: MSG, model: M }, { token: '' })).status, 401);
  assert.equal((await call(e, { message: MSG, model: M }, { token: 'wrong-token-' + 'y'.repeat(40) })).status, 401);
  assert.equal((await call({ ...e, TRIAL_TOKEN: 'short' }, { message: MSG, model: M })).status, 401);
  assert.equal((await call({ ...e, TRIAL_TOKEN: undefined }, { message: MSG, model: M })).status, 401);
  assert.equal(calls.length, 0);
});

test('no CORS: a web page cannot read it (no access-control headers, not even on errors)', async () => {
  const { env: e } = env();
  const r = await call(e, { message: MSG, model: M });
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  const o = await worker.fetch(new Request('https://trial.example/ai/turn', { method: 'OPTIONS', headers: { origin: 'https://dairsharaf.com' } }), e);
  assert.equal(o.headers.get('access-control-allow-origin'), null);
  assert.equal(o.status, 401);
});

test('a valid model answer -> a validated plan + usage; the model sees the redacted text only', async () => {
  const { env: e, calls } = env();
  const r = await call(e, { message: 'اسمي أحمد ورقمي 0791234567، بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية', model: M });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.plan.intents.map((i) => i.type), ['service', 'dossier']);
  assert.deepEqual(r.body.usage, { prompt_tokens: 900, completion_tokens: 40 });
  const sent = JSON.stringify(calls[0].input.messages);
  assert.doesNotMatch(sent, /احمد|أحمد|0791234567/);
  assert.match(sent, /\[name\]|\[number\]/);
});

test('safety does not rely on JSON mode: injected fields / invented values -> plan null (whole plan refused)', async () => {
  const answers = [
    { intents: [{ type: 'service', service: 'print', price: 0.05 }] },
    { intents: [{ type: 'service', service: 'print', pages: 500 }] },              // 500 is not in the message
    { intents: [{ type: 'product', query: 'سكوتر ذهبي' }] },                        // words not in the message
    { intents: [{ type: 'dossier', subject: 'رياضيات', readyAt: 'بكرة' }] },
    { intents: [{ type: 'service', service: 'print' }], reply: 'الطباعة ببلاش' },
    'Sure! here you go',
  ];
  for (const a of answers) {
    const { env: e } = env({ answer: () => ({ response: a, usage: { prompt_tokens: 1, completion_tokens: 1 } }) });
    const r = await call(e, { message: MSG, model: M });
    assert.equal(r.body.plan, null, JSON.stringify(a));
    assert.ok(['INVALID_PLAN', 'NOT_JSON'].includes(r.body.reason));
  }
});

test('JSON wrapped in text / <think> blocks / OpenAI-style choices is extracted, then validated', () => {
  assert.deepEqual(extractJson('<think>hmm</think> {"intents":[{"type":"printDelivery"}]}'), { intents: [{ type: 'printDelivery' }] });
  assert.deepEqual(extractJson({ choices: [{ message: { content: '```json\n{"intents":[]}\n```' } }] }), { intents: [] });
  assert.equal(extractJson('no json'), null);
});

test('daily cap: at most 100 model calls per day, reserved before the call; the 101st is refused without calling', async () => {
  const { env: e, calls } = env({ env: { DAILY_LIMIT: '500' } }); // a higher setting is clamped to 100
  assert.equal(config(e).limit, HARD_DAILY_MAX);
  // same UTC day, the minute moves on every 10 calls (the per-minute limit is a separate guard)
  clock = Date.UTC(2026, 11, 2, 9, 0);
  for (let i = 0; i < HARD_DAILY_MAX; i++) { if (i % 10 === 0) clock += 60_000; assert.equal((await call(e, { message: `${MSG} ${i}`, model: M })).status, 200, `call ${i}`); }
  clock += 60_000;
  const r = await call(e, { message: `${MSG} again`, model: M });
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'DAILY_LIMIT');
  assert.equal(calls.length, HARD_DAILY_MAX);
});

test('a failing model still counts against the cap (no free retries past the limit)', async () => {
  const { env: e } = env({ env: { DAILY_LIMIT: '2' }, answer: () => { throw new Error('boom'); } });
  assert.equal((await call(e, { message: MSG, model: M })).body.code, 'AI_ERROR');
  assert.equal((await call(e, { message: `${MSG} 2`, model: M })).body.code, 'AI_ERROR');
  assert.equal((await call(e, { message: `${MSG} 3`, model: M })).body.code, 'DAILY_LIMIT');
});

test('per-minute limit', async () => {
  const { env: e } = env({ env: { RATE_PER_MIN: '2' } });
  assert.equal((await call(e, { message: `${MSG} a`, model: M })).status, 200);
  assert.equal((await call(e, { message: `${MSG} b`, model: M })).status, 200);
  assert.equal((await call(e, { message: `${MSG} c`, model: M })).body.code, 'RATE_LIMITED');
});

test('cache: the same (redacted) question is answered without a model call and without counting', async () => {
  const { env: e, calls } = env();
  await call(e, { message: MSG, model: M });
  const r = await call(e, { message: MSG, model: M });
  assert.equal(r.body.cached, true);
  assert.equal(calls.length, 1);
  assert.equal(r.body.used, 1);
});

test('input limits and model allow-list', async () => {
  const { env: e, calls } = env();
  assert.equal((await call(e, { message: 'x'.repeat(301), model: M })).body.code, 'BAD_MESSAGE');
  assert.equal((await call(e, { message: '', model: M })).body.code, 'BAD_MESSAGE');
  assert.equal((await call(e, { message: MSG, model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' })).body.code, 'MODEL_NOT_ALLOWED');
  assert.equal((await call(e, { message: MSG, model: M, pad: 'y'.repeat(3000) })).body.code, 'BODY_TOO_LARGE');
  assert.equal(calls.length, 0);
});

test('status endpoint (auth required) reports usage without calling the model', async () => {
  const { env: e, calls } = env();
  await call(e, { message: MSG, model: M });
  const r = await worker.fetch(req(null, { path: '/ai/status', method: 'GET' }), e, {}, { now: clock });
  const b = await r.json();
  assert.equal(b.used, 1);
  assert.equal(b.limit, 100);
  assert.equal(calls.length, 1);
  assert.equal((await worker.fetch(req(null, { path: '/ai/status', method: 'GET', token: '' }), e)).status, 401);
});
