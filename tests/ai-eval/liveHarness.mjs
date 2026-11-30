// Evaluation harness for real-model rounds (and its local self-test). Fixes the round-2 runner bug: the pause between
// model calls used to run INSIDE provider.understand(), i.e. inside the assistant's understanding timeout, so slower
// valid answers were dropped to the local engine. Here:
//   - pacing happens BETWEEN turns, before handleMessage() — never inside the timed provider call;
//   - the model timeout (understandingTimeoutMs) and the pacing interval (paceMs) are separate settings;
//   - every provider call records its own duration; a case where a VALID plan came back but was not executed
//     (timeout / harness problem) is flagged `invalidRun` and is never counted as a correct answer;
//   - intent extraction and the final answer are scored separately.
// Records ids, intent signatures, codes and timings only — never message or model text.
import { handleMessage, newSession } from '../../src/services/assistant/conversation.ts';
import { validatePlan } from '../../src/services/assistant/understanding.ts';

export const sig = (i) => (i.type === 'service' ? `service:${i.service}` : i.type === 'info' ? `info:${i.kind}` : i.type);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** waits only when the previous real call started less than paceMs ago */
export function createPacer(paceMs, now = () => Date.now()) {
  let last = -Infinity; let waited = 0;
  return {
    async beforeTurn() { const gap = now() - last; if (gap < paceMs) { const w = paceMs - gap; waited += w; await sleep(w); } },
    markCall() { last = now(); },
    get waitedMs() { return waited; },
  };
}

/** budget + call log around a provider; NO waiting in here (it would count against the assistant's timeout) */
export function instrument(provider, { budget = { left: () => Infinity, spend() {} }, pacer = null } = {}) {
  const calls = [];
  return {
    calls,
    provider: provider && {
      id: provider.id,
      async understand(m, o) {
        if (budget.left() <= 0) { calls.push({ skipped: 'budget' }); return null; }
        budget.spend(); pacer?.markCall();
        const t0 = Date.now(); const rec = { startedAt: t0, ms: null, plan: null, error: null, done: null };
        calls.push(rec);
        // the call keeps running if the assistant times out: `done` lets the harness wait for it before scoring
        const run = (async () => {
          try { const raw = await provider.understand(m, o); const p = validatePlan(raw, m); rec.plan = p ? p.intents.map(sig) : null; return raw; }
          catch (e) { rec.error = (e && e.message ? String(e.message) : 'error').slice(0, 40).replace(/[^\w:-]/g, '_'); throw e; }
          finally { rec.ms = Date.now() - t0; }
        })();
        rec.done = run.then(() => {}, () => {});
        return run;
      },
    },
  };
}

/** one case through the real assistant. ctx = { products, knowledge, ages, now, understandingTimeoutMs } */
export async function runCase(c, provider, ctx, { pacer = null, budget } = {}) {
  const inst = instrument(provider, { budget, pacer });
  let session = newSession(); let reply = null; const perMessage = [];
  for (const m of c.messages) {
    if (pacer && provider) await pacer.beforeTurn();      // OUTSIDE handleMessage -> outside the timeout
    const before = inst.calls.length;
    const r = await handleMessage(session, m, { ...ctx, understanding: inst.provider });
    session = r.session; reply = r.reply;
    const call = inst.calls.length > before ? inst.calls[inst.calls.length - 1] : null;
    if (call?.done) await call.done;                       // a timed-out call may still return a (valid) plan
    const trace = r.reply.trace ?? null;
    perMessage.push({ called: Boolean(call && !call.skipped), validPlan: Boolean(call?.plan),
      executed: Boolean(r.reply.route),                    // a plan (model OR local layer) was executed
      aiUsed: trace?.source === 'ai',                      // the MODEL's plan produced the answer
      aiOutcome: trace?.ai ?? (call && !call.skipped ? 'unknown' : 'not-asked'),
      source: trace?.source ?? 'engine', route: r.reply.route ?? null,
      ms: call?.ms ?? null, timedOut: Boolean(call && call.ms !== null && call.ms >= Math.min(8000, ctx.understandingTimeoutMs)) });
  }
  // a VALID model plan that arrived but was not used because of the timeout = the run did not measure the model
  // (slow model or harness problem): never counted as a model success
  const invalidRun = perMessage.some((x) => x.validPlan && !x.aiUsed && (x.timedOut || x.aiOutcome === 'timeout' || x.aiOutcome === 'unknown'));
  const first = inst.calls[0];
  return { id: c.id, reply, perMessage, invalidRun, firstPlan: c.messages.length === 1 && first && !first.skipped ? first.plan : null, calls: inst.calls };
}

/** extraction score for a single-message case with an expected plan: { all, exact } or nulls when not applicable */
export function scoreExtraction(c, got) {
  if (!(c.plan && c.plan.length && c.messages.length === 1)) return { all: null, exact: null };
  if (!got) return { all: false, exact: false };
  const all = c.plan.every((p) => got.some((g) => g === p || g.startsWith(`${p}:`)));
  return { all, exact: all && got.length === c.plan.length };
}
