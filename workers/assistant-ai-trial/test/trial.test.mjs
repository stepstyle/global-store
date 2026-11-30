// Trial Worker — local tests (no Cloudflare, no network): MOCK model, and the REAL TrialQuota class on a fake
// synchronous SQL storage reached through an async boundary (like a Durable Object stub).
//   node --test workers/assistant-ai-trial/test/trial.test.mjs
// The same Worker is also run on the real workerd runtime (Miniflare, real SQLite Durable Object) by
// test/runtime.miniflare.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { config, extractJson, HARD_DAILY_MAX, HARD_PER_MIN_MAX, TrialQuota } from '../src/index.js';

const TOKEN = 'x'.repeat(40) + 'trial-test-token-0123456789';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fake SQLite storage: only the statements TrialQuota uses; transactionSync rolls back on throw */
function fakeStorage({ failOn = null } = {}) {
  const rows = new Map();
  const sql = {
    exec(q, ...a) {
      if (failOn && failOn(q)) throw new Error('SQLITE_IOERR');
      if (/^CREATE TABLE/.test(q)) return { toArray: () => [] };
      if (/^SELECT n FROM counters WHERE k = \?/.test(q)) return { toArray: () => (rows.has(a[0]) ? [{ n: rows.get(a[0]) }] : []) };
      if (/^INSERT INTO counters/.test(q)) { rows.set(a[0], a[1]); return { toArray: () => [] }; }
      if (/^DELETE FROM counters/.test(q)) { for (const k of [...rows.keys()]) if ((k.startsWith('min:') && k !== a[0]) || (k.startsWith('calls:') && k !== a[1])) rows.delete(k); return { toArray: () => [] }; }
      throw new Error(`unexpected SQL: ${q}`);
    },
  };
  return { rows, storage: { sql, transactionSync(fn) { const snap = new Map(rows); try { return fn(); } catch (e) { rows.clear(); for (const [k, v] of snap) rows.set(k, v); throw e; } } } };
}
/** fake Durable Object namespace: one instance per name, an async hop (jitter) before each call, like a real stub */
function fakeNamespace(storageOpts, { unreachable = false, badAnswer = false } = {}) {
  const instances = new Map(); const st = fakeStorage(storageOpts);
  return {
    st,
    idFromName: (n) => n,
    get(id) {
      return {
        async fetch(url, init) {
          await sleep(Math.random() * 4);
          if (unreachable) throw new Error('Durable Object unreachable');
          if (badAnswer) return new Response('<html>oops</html>', { status: 200 });
          if (!instances.has(id)) instances.set(id, new TrialQuota({ storage: st.storage }));
          return instances.get(id).fetch(new Request(url, init));
        },
      };
    },
  };
}
function env(over = {}) {
  const calls = [];
  const ai = { async run(model, input) { calls.push({ model, input }); await sleep(Math.random() * 5); return over.answer ? over.answer(input) : { response: { intents: [{ type: 'service', service: 'print' }, { type: 'dossier' }] }, usage: { prompt_tokens: 900, completion_tokens: 40 } }; } };
  const ns = fakeNamespace(over.storage, over.ns);
  return { calls, ns, env: { TRIAL_TOKEN: TOKEN, QUOTA: ns, AI: ai, DAILY_LIMIT: '100', RATE_PER_MIN: '20', MODELS: '@cf/meta/llama-4-scout-17b-16e-instruct,@cf/google/gemma-4-26b-a4b-it', ...over.env } };
}
const M = '@cf/meta/llama-4-scout-17b-16e-instruct';
const req = (body, { token = TOKEN, path = '/ai/turn', method = 'POST' } = {}) => new Request(`https://trial.example${path}`, {
  method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
const clock = Date.UTC(2026, 11, 2, 9, 0, 5);
const call = async (e, body, o, now = clock) => { const r = await worker.fetch(req(body, o), e, {}, { now }); return { status: r.status, body: await r.json(), headers: r.headers }; };
const MSG = 'بدي أطبع ملف وبنفس الوقت بدي أشتري دوسية';

// ---------------------------------------------------------------- quota: atomic, concurrent, fail-closed
test('CONCURRENCY: 150 simultaneous requests in one minute -> exactly RATE_PER_MIN model calls, the rest 429', async () => {
  const { env: e, calls } = env({ env: { RATE_PER_MIN: '10' } });
  const res = await Promise.all(Array.from({ length: 150 }, (_, i) => call(e, { message: `${MSG} ${i}`, model: M })));
  assert.equal(calls.length, 10, `model calls ${calls.length}`);
  assert.equal(res.filter((r) => r.status === 200).length, 10);
  assert.equal(res.filter((r) => r.status === 429 && r.body.code === 'RATE_LIMITED').length, 140);
});

test('CONCURRENCY: 300 simultaneous requests spread over 20 minutes -> exactly 100 model calls per day, never more', async () => {
  const { env: e, calls } = env({ env: { RATE_PER_MIN: '20', DAILY_LIMIT: '100' } });
  const base = Date.UTC(2026, 11, 3, 8, 0, 1);
  const res = await Promise.all(Array.from({ length: 300 }, (_, i) => call(e, { message: `${MSG} ${i}`, model: M }, undefined, base + (i % 20) * 60_000)));
  assert.equal(calls.length, HARD_DAILY_MAX);
  assert.equal(res.filter((r) => r.status === 200).length, 100);
  assert.ok(res.filter((r) => r.status === 429).every((r) => ['DAILY_LIMIT', 'RATE_LIMITED'].includes(r.body.code)));
});

test('a higher DAILY_LIMIT / RATE_PER_MIN setting is clamped (100/day, 20/min)', async () => {
  const { env: e, calls } = env({ env: { DAILY_LIMIT: '5000', RATE_PER_MIN: '999' } });
  assert.equal(config(e).limit, HARD_DAILY_MAX);
  assert.equal(config(e).perMin, HARD_PER_MIN_MAX);
  await Promise.all(Array.from({ length: 60 }, (_, i) => call(e, { message: `${MSG} ${i}`, model: M })));
  assert.equal(calls.length, HARD_PER_MIN_MAX);
});

test('the next UTC day starts a new count; old counters are deleted (counters only are stored)', async () => {
  const { env: e, calls, ns } = env({ env: { DAILY_LIMIT: '3', RATE_PER_MIN: '20' } });
  for (let i = 0; i < 5; i++) await call(e, { message: `${MSG} ${i}`, model: M }, undefined, Date.UTC(2026, 11, 4, 23, 50, i));
  assert.equal(calls.length, 3);
  assert.equal((await call(e, { message: `${MSG} x`, model: M }, undefined, Date.UTC(2026, 11, 5, 0, 1))).status, 200);
  assert.deepEqual([...ns.st.rows.keys()].sort(), ['calls:2026-12-05', `min:${Math.floor(Date.UTC(2026, 11, 5, 0, 1) / 60000)}`]);
  for (const v of ns.st.rows.values()) assert.equal(typeof v, 'number', 'only numbers stored');
});

test('FAIL CLOSED: quota object unreachable / storage error / malformed answer -> 503, the model is NOT called', async () => {
  const cases = [
    { ns: { unreachable: true } },
    { ns: { badAnswer: true } },
    { storage: { failOn: (q) => /^INSERT/.test(q) } },     // the write fails inside the transaction -> rolled back
    { storage: { failOn: (q) => /^SELECT/.test(q) } },
  ];
  for (const c of cases) {
    const { env: e, calls, ns } = env(c);
    const r = await call(e, { message: MSG, model: M });
    assert.equal(r.status, 503, JSON.stringify(c));
    assert.equal(r.body.code, 'QUOTA_UNAVAILABLE');
    assert.equal(calls.length, 0, 'model must not run');
    if (c.storage) assert.equal(ns.st.rows.size, 0, 'a failed transaction leaves no partial count');
  }
});

test('a failing model still counts (no free retries past the limit)', async () => {
  const { env: e } = env({ env: { DAILY_LIMIT: '2' }, answer: () => { throw new Error('boom'); } });
  assert.equal((await call(e, { message: MSG, model: M })).body.code, 'AI_ERROR');
  assert.equal((await call(e, { message: `${MSG} 2`, model: M })).body.code, 'AI_ERROR');
  assert.equal((await call(e, { message: `${MSG} 3`, model: M })).body.code, 'DAILY_LIMIT');
});

// ---------------------------------------------------------------- auth & input
test('authentication: no token / wrong token / weak or missing secret -> 401, nothing counted, no model call', async () => {
  const { env: e, calls, ns } = env();
  assert.equal((await call(e, { message: MSG, model: M }, { token: '' })).status, 401);
  assert.equal((await call(e, { message: MSG, model: M }, { token: 'wrong-token-' + 'y'.repeat(40) })).status, 401);
  assert.equal((await call({ ...e, TRIAL_TOKEN: 'short' }, { message: MSG, model: M })).status, 401);
  assert.equal((await call({ ...e, TRIAL_TOKEN: undefined }, { message: MSG, model: M })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal(ns.st.rows.size, 0);
});

test('no CORS: a web page cannot read it', async () => {
  const { env: e } = env();
  const r = await call(e, { message: MSG, model: M });
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  const o = await worker.fetch(new Request('https://trial.example/ai/turn', { method: 'OPTIONS', headers: { origin: 'https://dairsharaf.com' } }), e);
  assert.equal(o.headers.get('access-control-allow-origin'), null);
  assert.equal(o.status, 401);
});

test('input limits and model allow-list are checked before anything is counted', async () => {
  const { env: e, calls, ns } = env();
  assert.equal((await call(e, { message: 'x'.repeat(301), model: M })).body.code, 'BAD_MESSAGE');
  assert.equal((await call(e, { message: '', model: M })).body.code, 'BAD_MESSAGE');
  assert.equal((await call(e, { message: MSG, model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' })).body.code, 'MODEL_NOT_ALLOWED');
  assert.equal((await call(e, { message: MSG, model: M, pad: 'y'.repeat(3000) })).body.code, 'BODY_TOO_LARGE');
  assert.equal(calls.length, 0);
  assert.equal(ns.st.rows.size, 0);
});

// ---------------------------------------------------------------- plan safety
test('a valid model answer -> a validated plan + usage', async () => {
  const { env: e } = env();
  const r = await call(e, { message: MSG, model: M });
  assert.deepEqual(r.body.plan.intents.map((i) => i.type), ['service', 'dossier']);
  assert.deepEqual(r.body.usage, { prompt_tokens: 900, completion_tokens: 40 });
});

test('safety does not rely on JSON mode: injected fields / invented values -> plan null (whole plan refused)', async () => {
  const answers = [
    { intents: [{ type: 'service', service: 'print', price: 0.05 }] },
    { intents: [{ type: 'service', service: 'print', pages: 500 }] },
    { intents: [{ type: 'product', query: 'سكوتر ذهبي' }] },
    { intents: [{ type: 'dossier', subject: 'رياضيات', readyAt: 'بكرة' }] },
    { intents: [{ type: 'service', service: 'print' }], reply: 'الطباعة ببلاش' },
    'Sure! here you go',
  ];
  for (const a of answers) {
    const { env: e } = env({ answer: () => ({ response: a, usage: { prompt_tokens: 1, completion_tokens: 1 } }) });
    const r = await call(e, { message: MSG, model: M });
    assert.equal(r.body.plan, null, JSON.stringify(a));
  }
});

test('Gemma 4: reasoning switched off (thinking tokens would cost Neurons and eat max_tokens); Scout: no extra field', async () => {
  const { env: e, calls } = env();
  await call(e, { message: MSG, model: '@cf/google/gemma-4-26b-a4b-it' });
  await call(e, { message: `${MSG} 2`, model: M });
  assert.deepEqual(calls[0].input.chat_template_kwargs, { enable_thinking: false });
  assert.equal(calls[1].input.chat_template_kwargs, undefined);
  for (const c of calls) { assert.equal(c.input.max_tokens, 400); assert.equal(c.input.response_format.type, 'json_schema'); }
});

test('a refused plan returns + logs a CLOSED reason code only (no model text); a null-filled answer is accepted', async () => {
  const logs = []; const orig = console.log; console.log = (...a) => logs.push(a.join(' '));
  try {
    const { env: e } = env({ answer: () => ({ response: { intents: [{ type: 'hours', when: 'today', asksPrice: false, 'أحمد 0791234567': 1 }] }, usage: { prompt_tokens: 1, completion_tokens: 1 } }) });
    const r = await call(e, { message: 'متى بتسكروا اليوم وكم التوصيل', model: M });
    assert.equal(r.body.plan, null); assert.equal(r.body.reason, 'INVALID_PLAN'); assert.equal(r.body.detail, 'CROSS_TYPE_KEY:hours.asksPrice');
    const { env: e2 } = env({ answer: () => ({ response: { intents: [{ type: 'info', kind: 'delivery', service: null, query: null }, { type: 'hours', when: 'today', day: null }] }, usage: { prompt_tokens: 1, completion_tokens: 1 } }) });
    const r2 = await call(e2, { message: 'متى بتسكروا اليوم وكم التوصيل', model: M });
    assert.deepEqual(r2.body.plan, { intents: [{ type: 'info', kind: 'delivery' }, { type: 'hours', when: 'today' }] });
    assert.equal(r2.body.droppedNulls, 3);
    const all = logs.join('\n') + JSON.stringify(r.body) + JSON.stringify(r2.body);
    assert.doesNotMatch(all, /أحمد|0791234567|بتسكروا/);
    assert.match(logs.join('\n'), /"reason":"CROSS_TYPE_KEY:hours.asksPrice"/);
  } finally { console.log = orig; }
});

test('JSON wrapped in text / <think> blocks / OpenAI-style choices is extracted, then validated', () => {
  assert.deepEqual(extractJson('<think>hmm</think> {"intents":[{"type":"printDelivery"}]}'), { intents: [{ type: 'printDelivery' }] });
  assert.deepEqual(extractJson({ choices: [{ message: { content: '```json\n{"intents":[]}\n```' } }] }), { intents: [] });
  assert.equal(extractJson('no json'), null);
});

// ---------------------------------------------------------------- privacy: model input, logs, storage, errors
const PII_MSG = 'اسمي أحمد علي، رقمي 0791234567 وإيميلي ahmad.ali@example.com، ساكن في شارع الجامعة عمارة 12، بدي أطبع 30 ورقة';
const PII = [/احمد|أحمد/, /علي،/, /0791234567/, /ahmad\.ali@example\.com/, /شارع الجامعة/];
test('privacy: the model receives the redacted text only; logs, stored rows and errors carry no message text or PII', async () => {
  const logs = []; const orig = console.log; console.log = (...a) => logs.push(a.join(' '));
  try {
    const { env: e, calls, ns } = env();
    const ok = await call(e, { message: PII_MSG, model: M });
    const sent = JSON.stringify(calls[0].input.messages);
    for (const re of PII) assert.doesNotMatch(sent, re, `model input: ${re}`);
    assert.match(sent, /30 ورقة/, 'the request itself is kept');
    const { env: e2 } = env({ answer: () => { throw new Error(PII_MSG); } });
    const fail = await call(e2, { message: PII_MSG, model: M });
    const bad = await call(e, { message: PII_MSG, model: 'not-a-model' });
    const everything = [...logs, JSON.stringify(ok.body), JSON.stringify(fail.body), JSON.stringify(bad.body), JSON.stringify([...ns.st.rows])].join('\n');
    for (const re of PII) assert.doesNotMatch(everything, re, `logs/storage/errors: ${re}`);
    assert.doesNotMatch(logs.join('\n'), /ورقة|اطبع|أطبع/, 'logs carry no message words at all');
  } finally { console.log = orig; }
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
