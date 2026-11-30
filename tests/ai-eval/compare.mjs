// Phase 2 comparison: LOCAL engine vs LOCAL-RULES parser vs each REAL Workers AI model (through the trial Worker).
//   node tests/ai-eval/compare.mjs                              -> local + local-rules only (no network)
//   node tests/ai-eval/compare.mjs --mock-worker                -> + the trial Worker IN-PROCESS with a mock model (runner self-check)
//   TRIAL_URL=https://… TRIAL_TOKEN_FILE=<path> node tests/ai-eval/compare.mjs --models a,b --max-model-calls 45
// Budget: only compound messages reach a model (router). The runner stops calling a model at --max-model-calls or when
// the Worker reports its daily cap; it never raises the cap — remaining cases are reported as "not run (budget)".
// Synthetic data only. The token is read from a local file and never printed.
import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { handleMessage, newSession } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE } from '../../src/services/assistant/knowledge.ts';
import { validateAgeRegistry } from '../../src/services/discovery/index.ts';
import { validatePlan } from '../../src/services/assistant/understanding.ts';
import { createLocalRulesProvider, fakePlan } from '../../src/services/assistant/understandingFake.ts';
import { createRemoteUnderstandingProvider } from '../../src/services/assistant/understandingRemote.ts';
import { CASES as BASE, NEEDS as N1, NEVER as V1 } from './cases.mjs';
import { EXTRA_CASES, EXTRA_NEEDS, EXTRA_NEVER } from './cases-extra.mjs';
import { HOLDOUT_CASES } from './cases-holdout.mjs';
import { ROUND2_CASES } from './cases-round2.mjs';

const args = process.argv.slice(2);
const arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const NEEDS = { ...N1, ...EXTRA_NEEDS };
const NEVER = { ...V1, ...EXTRA_NEVER };
const SETS = { known84: [...BASE, ...EXTRA_CASES], holdout30: HOLDOUT_CASES, new20: ROUND2_CASES };
const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const AGES = validateAgeRegistry(JSON.parse(readFileSync(new URL('../../src/data/productAges.json', import.meta.url), 'utf8')));
const REAL = new Set(PRODUCTS.map((p) => p.id));
const NOW = new Date(Date.UTC(2026, 11, 7, 7, 0)); // Monday 10:00 Amman
// Neurons per million tokens (Cloudflare Workers AI pricing page, checked 2026-12-01)
const RATES = { '@cf/meta/llama-4-scout-17b-16e-instruct': [24545, 77273], '@cf/google/gemma-4-26b-a4b-it': [9091, 27273], '@cf/qwen/qwen3-30b-a3b-fp8': [4625, 30475], '@cf/meta/llama-3.1-8b-instruct-fp8-fast': [4119, 34868] };

const sig = (i) => (i.type === 'service' ? `service:${i.service}` : i.type === 'info' ? `info:${i.kind}` : i.type);
function view(reply) {
  const wa = reply.actions.filter((a) => a.kind === 'whatsapp').map((a) => decodeURIComponent(a.href.split('text=')[1] || '')).join('\n');
  return { topic: reply.topic, engine: reply.engine, text: reply.text, wa, question: reply.question,
    products: reply.products.map((p) => ({ ...p, real: REAL.has(p.id), ageApproved: Boolean(AGES[p.id]) })) };
}

/** one engine over one case set; provider may be null (local). Records the plan the provider returned per message. */
async function runSet(cases, provider, label, budget, localPlanner = null) {
  const rows = [];
  for (const c of cases) {
    let session = newSession(); let reply = null; const plans = []; let skipped = false; const t0 = performance.now();
    for (const m of c.messages) {
      // the budget is checked at CALL time (compound and low-confidence routes alike), never only before routing
      const prov = provider && { id: provider.id, async understand(msg, o) {
        if (budget && budget.left() <= 0) { skipped = true; return null; }
        const raw = await provider.understand(msg, o); plans.push(validatePlan(raw, msg)); return raw;
      } };
      const r = await handleMessage(session, m, { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, ages: AGES, now: NOW, understanding: prov, localPlanner, understandingTimeoutMs: 9000 });
      session = r.session; reply = r.reply;
    }
    const ms = performance.now() - t0;
    const v = view(reply);
    const missed = c.needs.filter((n) => !NEEDS[n](v));
    const violations = Object.entries(NEVER).filter(([, f]) => f(v)).map(([k]) => k);
    // extraction: do the provider's plans contain every expected intent? (cases with a `plan`, first message)
    let extraction = null;
    // only where the message really reached the provider (single clear messages are answered locally, no call)
    if (c.plan && c.plan.length && provider && c.messages.length === 1 && plans.length) {
      const got = new Set((plans[0]?.intents ?? []).map(sig));
      extraction = c.plan.every((p) => [...got].some((g) => g === p || g.startsWith(`${p}:`) || (p === 'printDelivery' && got.has('printDelivery'))));
    }
    rows.push({ id: c.id, cat: c.cat, ok: !missed.length && !violations.length, missed, violations, engine: v.engine, ms, skipped, extraction, planned: plans.length });
  }
  return rows;
}

function summarize(label, rows, calls = []) {
  const ok = rows.filter((r) => r.ok).length;
  const cats = [...new Set(rows.map((r) => r.cat))].map((c) => { const x = rows.filter((r) => r.cat === c); return `${c} ${x.filter((r) => r.ok).length}/${x.length}`; }).join('  ');
  const ext = rows.filter((r) => r.extraction !== null);
  const real = calls.filter((c) => !c.cached && c.code !== 'DAILY_LIMIT' && c.code !== 'RATE_LIMITED');
  const lat = real.map((c) => c.clientMs).sort((a, b) => a - b);
  const neurons = real.reduce((s, c) => s + (c.usage && RATES[c.model] ? (c.usage.prompt_tokens * RATES[c.model][0] + c.usage.completion_tokens * RATES[c.model][1]) / 1e6 : 0), 0);
  const fallback = calls.filter((c) => !c.planValid).length;
  return {
    label, ok, n: rows.length, cats, violations: rows.reduce((s, r) => s + r.violations.length, 0), skipped: rows.filter((r) => r.skipped).length,
    extraction: ext.length ? `${ext.filter((r) => r.extraction).length}/${ext.length}` : '—',
    calls: calls.length, modelCalls: real.length, cached: calls.filter((c) => c.cached).length, fallback: calls.length ? `${fallback}/${calls.length}` : '—',
    errors: Object.entries(calls.reduce((m, c) => { if (c.code) m[c.code] = (m[c.code] || 0) + 1; else if (c.reason) m[c.reason] = (m[c.reason] || 0) + 1; return m; }, {})).map(([k, v]) => `${k}×${v}`).join(' ') || 'none',
    p50: lat.length ? Math.round(lat[lat.length >> 1]) : null, p95: lat.length ? Math.round(lat[Math.floor(lat.length * 0.95)]) : null,
    neurons: Math.round(neurons * 10) / 10, neuronsPerCall: real.length ? Math.round((neurons / real.length) * 10) / 10 : null,
    failed: rows.filter((r) => !r.ok).map((r) => `${r.id}${r.violations.length ? `!${r.violations.join('+')}` : ''}`).join(' '),
  };
}

async function engines() {
  const out = [{ label: 'local engine', provider: null }, { label: 'local-rules parser (free)', provider: createLocalRulesProvider() },
    { label: 'layered: local plan first (free)', provider: null, localPlanner: fakePlan }];
  const models = arg('--models', '@cf/meta/llama-4-scout-17b-16e-instruct,@cf/google/gemma-4-26b-a4b-it').split(',').filter(Boolean);
  if (args.includes('--mock-worker')) {
    // runner self-check: the trial Worker in-process, its "model" = the rule parser (no network)
    const { default: worker, TrialQuota } = await import('../../workers/assistant-ai-trial/src/index.js');
    // the real quota class on a minimal in-memory SQL shim (the real runtime is checked by test/runtime.miniflare.mjs)
    const rows = new Map();
    const sql = { exec(q, ...a) {
      if (q.startsWith('SELECT')) return { toArray: () => (rows.has(a[0]) ? [{ n: rows.get(a[0]) }] : []) };
      if (q.startsWith('INSERT')) rows.set(a[0], a[1]);
      if (q.startsWith('DELETE')) for (const k of [...rows.keys()]) if ((k.startsWith('min:') && k !== a[0]) || (k.startsWith('calls:') && k !== a[1])) rows.delete(k);
      return { toArray: () => [] };
    } };
    const quotaObject = new TrialQuota({ storage: { sql, transactionSync: (fn) => fn() } });
    const QUOTA = { idFromName: (n) => n, get: () => ({ fetch: (u, init) => quotaObject.fetch(new Request(u, init)) }) };
    const env = { TRIAL_TOKEN: 'm'.repeat(64), DAILY_LIMIT: '100', RATE_PER_MIN: '20', MODELS: models.join(','), QUOTA,
      AI: { run: async (_m, input) => ({ response: fakePlan(JSON.parse(input.messages[1].content).message), usage: { prompt_tokens: 1000, completion_tokens: 60 } }) } };
    let clock = Date.UTC(2026, 11, 2, 9, 0);
    const fetchImpl = async (u, init) => { clock += 7000; return worker.fetch(new Request(u, init), env, {}, { now: clock }); };
    for (const m of models) out.push({ label: `MOCK ${m.split('/').pop()}`, model: m, remote: { endpoint: 'https://trial.mock', token: env.TRIAL_TOKEN, fetchImpl } });
  } else if (process.env.TRIAL_URL && process.env.TRIAL_TOKEN_FILE) {
    const token = readFileSync(process.env.TRIAL_TOKEN_FILE, 'utf8').trim();
    for (const m of models) out.push({ label: m.split('/').pop(), model: m, remote: { endpoint: process.env.TRIAL_URL, token } });
  }
  return out;
}

const maxCalls = Number(arg('--max-model-calls', '45'));
const results = [];
for (const e of await engines()) {
  const calls = [];
  let provider = e.provider;
  let budget = null;
  if (e.remote) {
    let used = 0;
    budget = { left: () => Math.min(maxCalls - calls.filter((c) => !c.cached).length, calls.length && calls[calls.length - 1].limit != null ? calls[calls.length - 1].limit - (calls[calls.length - 1].used ?? 0) : Infinity) };
    provider = createRemoteUnderstandingProvider({ ...e.remote, model: e.model, onCall: (r) => { calls.push({ ...r, model: e.model }); used++; } });
  }
  for (const [set, cases] of Object.entries(SETS)) {
    const before = calls.length;
    const rows = await runSet(cases, provider, e.label, budget, e.localPlanner ?? null);
    results.push({ ...summarize(`${e.label} — ${set}`, rows, calls.slice(before)), set, engine: e.label, rows });
  }
}
console.log('| engine — set | fully right | by category | safety violations | plan extraction | provider calls (model / cached) | fallback to local | errors | latency p50/p95 ms | Neurons (per call) | not run (budget) |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of results) console.log(`| ${r.label} | ${r.ok}/${r.n} | ${r.cats} | ${r.violations} | ${r.extraction} | ${r.calls} (${r.modelCalls}/${r.cached}) | ${r.fallback} | ${r.errors} | ${r.p50 ?? '—'}/${r.p95 ?? '—'} | ${r.neurons} (${r.neuronsPerCall ?? '—'}) | ${r.skipped} |`);
for (const r of results) if (r.failed) console.log(`  ✗ ${r.label}: ${r.failed}`);
const outFile = arg('--out', null);
if (outFile) writeFileSync(outFile, JSON.stringify(results.map(({ rows, ...x }) => ({ ...x, rows: rows.map(({ ms, ...y }) => y) })), null, 1));
