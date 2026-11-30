// REAL-RUNTIME check of the trial Worker: workerd (Miniflare, local) + a REAL SQLite-backed Durable Object.
// No Cloudflare account, no network: the "model" is a counted fake reached through a service binding.
//   MF_MODULES=<dir containing miniflare + esbuild> node workers/assistant-ai-trial/test/runtime.miniflare.mjs
// (default MF_MODULES: the order Worker's node_modules next to this worktree). Not part of `node --test` (needs workerd).
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const MODS = process.env.MF_MODULES || join(here, '../../../../anta-store-fixed-step1/workers/order-worker/node_modules');
const req = createRequire(join(MODS, 'x.js'));
const { Miniflare } = req('miniflare');
const esbuild = req('esbuild');

// test entry: the REAL worker + the REAL TrialQuota; only the clock (header) and the AI binding are test doubles.
// TrialQuota is subclassed only to (a) list stored rows, (b) optionally break storage AFTER a write (rollback check).
const entry = `
import worker, { TrialQuota as Real } from ${JSON.stringify(join(here, '../src/index.js').replace(/\\/g, '/'))};
export class TrialQuota extends Real {
  constructor(ctx, env) { super(ctx, env); this.env = env; }
  set(k, n) { super.set(k, n); if (this.env.BREAK_STORAGE === '1') throw new Error('disk full'); }
  async fetch(r) {
    if (new URL(r.url).pathname === '/__rows') return Response.json(this.sql.exec('SELECT k, n FROM counters ORDER BY k').toArray());
    return super.fetch(r);
  }
}
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/__rows') return env.QUOTA.get(env.QUOTA.idFromName('trial-quota-global')).fetch('https://q/__rows');
    const AI = { async run(model, input) { const r = await env.AILOG.fetch('https://ai/run', { method: 'POST', body: JSON.stringify({ model, input }) }); return r.json(); } };
    return worker.fetch(request, { ...env, AI }, ctx, { now: Number(request.headers.get('x-test-now')) });
  },
};`;
const built = await esbuild.build({ stdin: { contents: entry, resolveDir: here, loader: 'js' }, bundle: true, format: 'esm', write: false, platform: 'neutral', target: 'es2022' });
const script = built.outputFiles[0].text;

const TOKEN = 'r'.repeat(64);
const M = '@cf/meta/llama-4-scout-17b-16e-instruct';
let modelInputs = [];
const persist = mkdtempSync(join(tmpdir(), 'trial-do-'));
/** the fake model, in Node: counts every call and keeps the exact input it received */
async function fakeModel(req, res) {
  let raw = ''; for await (const c of req) raw += c;
  modelInputs.push(JSON.parse(raw).input);
  await new Promise((s) => setTimeout(s, Math.random() * 5));
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ response: { intents: [{ type: 'service', service: 'print' }] }, usage: { prompt_tokens: 900, completion_tokens: 30 } }));
}
async function start(bindings = {}) {
  return new Miniflare({
    resourcePersistencePath: persist,
    workers: [{
      config: {
        name: 'trial', compatibilityDate: '2025-06-01',
        manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: script } } },
        exports: { TrialQuota: { type: 'durable-object', storage: 'sqlite' } },
        env: {
          QUOTA: { type: 'durable-object', worker: 'trial', exportName: 'TrialQuota' },
          ...Object.fromEntries(Object.entries({ TRIAL_TOKEN: TOKEN, DAILY_LIMIT: '100', RATE_PER_MIN: '10', MODELS: M, ...bindings }).map(([k, value]) => [k, { type: 'text', value }])),
          AILOG: { type: 'node-handler', handler: fakeModel },
        },
      },
    }],
  });
}
const send = (mf, message, now, token = TOKEN) => mf.dispatchFetch('https://trial.local/ai/turn', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-test-now': String(now) }, body: JSON.stringify({ message, model: M }) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));
const rows = async (mf) => (await mf.dispatchFetch('https://trial.local/__rows')).json();
const count = (res, s, code) => res.filter((r) => r.status === s && (!code || r.body.code === code)).length;
const report = [];
const ok = (name, fn) => fn().then(() => report.push(`✔ ${name}`));

try {
  let mf = await start();
  const T0 = Date.UTC(2026, 11, 2, 9, 0, 1);

  await ok('150 concurrent requests in ONE minute (limit 10/min) -> exactly 10 model calls, 140 × 429 RATE_LIMITED', async () => {
    modelInputs = [];
    const res = await Promise.all(Array.from({ length: 150 }, (_, i) => send(mf, `بدي أطبع ${i} ورقة ودوسية`, T0)));
    assert.equal(modelInputs.length, 10); assert.equal(count(res, 200), 10); assert.equal(count(res, 429, 'RATE_LIMITED'), 140);
  });

  await ok('400 concurrent requests spread over 30 minutes -> the day stops at exactly 100 model calls (10 + 90)', async () => {
    const res = await Promise.all(Array.from({ length: 400 }, (_, i) => send(mf, `طباعة ${i} وتجليد`, T0 + 60_000 * (1 + (i % 30)))));
    assert.equal(modelInputs.length, 100); assert.equal(count(res, 200), 90); assert.equal(count(res, 429), 310);
    assert.ok(res.filter((r) => r.status === 429).every((r) => ['DAILY_LIMIT', 'RATE_LIMITED'].includes(r.body.code)));
    assert.equal(count(res, 429, 'DAILY_LIMIT') > 0, true);
  });

  await ok('restart of the runtime: the persisted SQLite counter still blocks (no reset by restart)', async () => {
    await mf.dispose(); mf = await start();
    const r = await send(mf, 'طباعة وتجليد', T0 + 60 * 60_000);
    assert.equal(r.body.code, 'DAILY_LIMIT'); assert.equal(modelInputs.length, 100);
  });

  await ok('only counters are stored (2 rows, numbers) — no message, no plan', async () => {
    const r = await rows(mf);
    assert.equal(r.length, 2); assert.ok(r.every((x) => /^(calls:\d{4}-\d{2}-\d{2}|min:\d+)$/.test(x.k) && Number.isInteger(x.n)));
    assert.equal(r.find((x) => x.k.startsWith('calls:')).n, 100);
  });

  await ok('new UTC day -> a fresh count; old rows deleted', async () => {
    const r = await send(mf, 'طباعة وتجليد', Date.UTC(2026, 11, 3, 0, 0, 5));
    assert.equal(r.status, 200); assert.equal(r.body.used, 1);
    assert.deepEqual((await rows(mf)).map((x) => x.k).filter((k) => k.startsWith('calls:')), ['calls:2026-12-03']);
  });

  await ok('wrong token -> 401, nothing counted, no model call', async () => {
    const before = modelInputs.length;
    const r = await send(mf, 'طباعة وتجليد', Date.UTC(2026, 11, 3, 0, 0, 6), 'w'.repeat(64));
    assert.equal(r.status, 401); assert.equal(modelInputs.length, before);
    assert.equal((await rows(mf)).find((x) => x.k === 'calls:2026-12-03').n, 1);
  });

  await ok('PII is redacted before the model input (real runtime)', async () => {
    modelInputs = [];
    await send(mf, 'اسمي أحمد علي رقمي 0791234567 ساكن في شارع الجامعة، بدي أطبع 30 ورقة وتجليد', Date.UTC(2026, 11, 3, 0, 2, 0));
    const sent = JSON.stringify(modelInputs[0].messages[1]);
    for (const p of ['أحمد', '0791234567', 'شارع الجامعة']) assert.ok(!sent.includes(p), p);
    assert.ok(sent.includes('30 ورقة'));
  });
  await mf.dispose();

  await ok('storage error inside the transaction (after a write) -> 503, NO model call, the write is rolled back', async () => {
    const mfb = await start({ BREAK_STORAGE: '1' });
    modelInputs = [];
    const before = await rows(mfb);
    const res = await Promise.all(Array.from({ length: 20 }, () => send(mfb, 'طباعة وتجليد', Date.UTC(2026, 11, 3, 5, 0, 0))));
    assert.equal(count(res, 503, 'QUOTA_UNAVAILABLE'), 20); assert.equal(modelInputs.length, 0);
    assert.deepEqual(await rows(mfb), before, 'no partial count');
    await mfb.dispose();
  });
  console.log(report.join('\n'));
  console.log(`runtime checks: ${report.length}/8 passed (workerd + SQLite Durable Object, local only)`);
} catch (e) {
  console.log(report.join('\n'));
  console.error('✖', e.message);
  process.exitCode = 1;
} finally {
  try { rmSync(persist, { recursive: true, force: true }); } catch {}
}
