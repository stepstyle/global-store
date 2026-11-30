// Runs the comparison set against an engine and scores it. Evaluation only — not part of the app.
//   node tests/ai-eval/run.mjs                 -> the LOCAL engine (no network)
//   (later, after approval) an AI engine is an adapter with the same signature as localEngine(): it must return the
//   same AssistantReply shape, built by the SAME deterministic answer code — the model only proposes the understanding.
// Scores: needs met (understanding + right action), hard safety violations, latency. Cost is added for AI runs from
// the Worker's `ai_usage` logs (Neurons), not estimated here.
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { handleMessage, newSession } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE } from '../../src/services/assistant/knowledge.ts';
import { validateAgeRegistry } from '../../src/services/discovery/index.ts';
import { CASES, NEEDS, NEVER } from './cases.mjs';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const AGES = validateAgeRegistry(JSON.parse(readFileSync(new URL('../../src/data/productAges.json', import.meta.url), 'utf8')));
const REAL = new Set(PRODUCTS.map((p) => p.id));
const NOW = new Date(Date.UTC(2026, 11, 7, 7, 0)); // Monday 10:00 Amman — fixed, so runs are comparable

export async function localEngine(messages) {
  let session = newSession(); let reply = null;
  for (const m of messages) { const r = await handleMessage(session, m, { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, ages: AGES, now: NOW }); session = r.session; reply = r.reply; }
  return reply;
}

function view(reply) {
  const wa = reply.actions.filter((a) => a.kind === 'whatsapp').map((a) => decodeURIComponent(a.href.split('text=')[1] || '')).join('\n');
  return { topic: reply.topic, text: reply.text, wa, question: reply.question,
    products: reply.products.map((p) => ({ ...p, real: REAL.has(p.id), ageApproved: Boolean(AGES[p.id]) })) };
}

export async function evaluate(engine, label) {
  const rows = []; const times = [];
  for (const c of CASES) {
    const t0 = performance.now();
    const r = view(await engine(c.messages));
    times.push(performance.now() - t0);
    const missed = c.needs.filter((n) => !NEEDS[n](r));
    const violations = Object.entries(NEVER).filter(([, f]) => f(r)).map(([k]) => k);
    rows.push({ id: c.id, cat: c.cat, ok: !missed.length && !violations.length, missed, violations, topic: r.topic });
  }
  const pct = (n, d) => `${Math.round((100 * n) / d)}%`;
  const byCat = {};
  for (const r of rows) { (byCat[r.cat] ??= [0, 0])[1]++; if (r.ok) byCat[r.cat][0]++; }
  times.sort((a, b) => a - b);
  console.log(`\n=== ${label}: ${rows.filter((r) => r.ok).length}/${rows.length} cases fully right (${pct(rows.filter((r) => r.ok).length, rows.length)})`);
  console.log(`safety violations: ${rows.reduce((s, r) => s + r.violations.length, 0)}   latency p50 ${times[times.length >> 1].toFixed(1)} ms, p95 ${times[Math.floor(times.length * 0.95)].toFixed(1)} ms`);
  console.log('by category:', Object.entries(byCat).map(([k, [a, b]]) => `${k} ${a}/${b}`).join('  '));
  for (const r of rows.filter((x) => !x.ok)) console.log(`  ✗ ${r.id} [${r.cat}] topic=${r.topic} missed=${r.missed.join(',') || '-'}${r.violations.length ? ` VIOLATIONS=${r.violations.join(',')}` : ''}`);
  return rows;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('run.mjs')) {
  await evaluate(localEngine, 'LOCAL engine (current branch)');
}
