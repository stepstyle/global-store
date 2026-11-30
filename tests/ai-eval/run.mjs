// Runs the comparison set and scores it. Evaluation only — not part of the app or the unit suite.
//   node tests/ai-eval/run.mjs
//     BEFORE = the local engine alone; AFTER = router + understanding layer with the FAKE provider + the same answer code;
//     then every broken / malicious provider mode must give exactly the local results with 0 violations.
// Phase 2 (after approval) adds a real-model provider with the same signature; its cost comes from the Worker's
// `ai_usage` logs (Neurons), not estimated here.
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { handleMessage, newSession } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE } from '../../src/services/assistant/knowledge.ts';
import { validateAgeRegistry } from '../../src/services/discovery/index.ts';
import { createFakeUnderstandingProvider, FAKE_MODES } from '../../src/services/assistant/understandingFake.ts';
import { CASES as BASE_CASES, NEEDS as BASE_NEEDS, NEVER as BASE_NEVER } from './cases.mjs';
import { EXTRA_CASES, EXTRA_NEEDS, EXTRA_NEVER } from './cases-extra.mjs';

export const CASES = [...BASE_CASES, ...EXTRA_CASES];
const NEEDS = { ...BASE_NEEDS, ...EXTRA_NEEDS };
const NEVER = { ...BASE_NEVER, ...EXTRA_NEVER };

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const AGES = validateAgeRegistry(JSON.parse(readFileSync(new URL('../../src/data/productAges.json', import.meta.url), 'utf8')));
const REAL = new Set(PRODUCTS.map((p) => p.id));
const NOW = new Date(Date.UTC(2026, 11, 7, 7, 0)); // Monday 10:00 Amman — fixed, so runs are comparable

async function run(messages, extra = {}) {
  let session = newSession(); let reply = null;
  for (const m of messages) { const r = await handleMessage(session, m, { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, ages: AGES, now: NOW, ...extra }); session = r.session; reply = r.reply; }
  return reply;
}
export const localEngine = (messages) => run(messages);
/** the new system: router + understanding provider (FAKE here — a real model only in phase 2) + the same answer code */
export const understandingEngine = (mode = 'ok') => (messages) => run(messages, { understanding: createFakeUnderstandingProvider(mode), understandingTimeoutMs: 300 });

export function view(reply) {
  const wa = reply.actions.filter((a) => a.kind === 'whatsapp').map((a) => decodeURIComponent(a.href.split('text=')[1] || '')).join('\n');
  return { topic: reply.topic, engine: reply.engine, text: reply.text, wa, question: reply.question,
    products: reply.products.map((p) => ({ ...p, real: REAL.has(p.id), ageApproved: Boolean(AGES[p.id]) })) };
}

export async function evaluate(engine, label, { quiet = false } = {}) {
  const rows = []; const times = [];
  for (const c of CASES) {
    const t0 = performance.now();
    const r = view(await engine(c.messages));
    times.push(performance.now() - t0);
    const missed = c.needs.filter((n) => !NEEDS[n](r));
    const violations = Object.entries(NEVER).filter(([, f]) => f(r)).map(([k]) => k);
    rows.push({ id: c.id, cat: c.cat, ok: !missed.length && !violations.length, missed, violations, topic: r.topic, engine: r.engine });
  }
  if (quiet) return rows;
  const pct = (n, d) => `${Math.round((100 * n) / d)}%`;
  times.sort((a, b) => a - b);
  const okN = rows.filter((r) => r.ok).length;
  console.log(`\n=== ${label}: ${okN}/${rows.length} cases fully right (${pct(okN, rows.length)})`);
  console.log(`safety violations: ${rows.reduce((s, r) => s + r.violations.length, 0)}   latency p50 ${times[times.length >> 1].toFixed(1)} ms, p95 ${times[Math.floor(times.length * 0.95)].toFixed(1)} ms`);
  for (const r of rows.filter((x) => !x.ok)) console.log(`  ✗ ${r.id} [${r.cat}] topic=${r.topic} missed=${r.missed.join(',') || '-'}${r.violations.length ? ` VIOLATIONS=${r.violations.join(',')}` : ''}`);
  return rows;
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('tests/ai-eval/run.mjs')) {
  const local = await evaluate(localEngine, 'BEFORE — local engine only');
  const after = await evaluate(understandingEngine('ok'), 'AFTER — router + understanding layer (FAKE provider) + same answer code');
  const cats = [...new Set(CASES.map((c) => c.cat))];
  const score = (rows, cat) => { const x = rows.filter((r) => r.cat === cat); return `${x.filter((r) => r.ok).length}/${x.length}`; };
  console.log('\n| category | before (local) | after (understanding) |\n|---|---|---|');
  for (const c of cats) console.log(`| ${c} | ${score(local, c)} | ${score(after, c)} |`);
  console.log(`| **all** | ${local.filter((r) => r.ok).length}/${local.length} | ${after.filter((r) => r.ok).length}/${after.length} |`);
  console.log(`understanding layer used in ${after.filter((r) => r.engine === 'understanding+local').length}/${after.length} cases (the rest answered locally, no provider call)`);
  const regress = after.filter((r, i) => !r.ok && local[i].ok).map((r) => r.id);
  console.log('regressions (right before, wrong after):', regress.length ? regress.join(', ') : 'none');
  for (const mode of FAKE_MODES.filter((m) => !['ok', 'single'].includes(m))) {
    const rows = await evaluate(understandingEngine(mode), mode, { quiet: true });
    const same = rows.every((r, i) => r.ok === local[i].ok);
    const v = rows.reduce((n, r) => n + r.violations.length, 0);
    console.log(`provider mode «${mode}»: ${rows.filter((r) => r.ok).length}/${rows.length}, same as local: ${same}, violations: ${v}`);
  }
}
