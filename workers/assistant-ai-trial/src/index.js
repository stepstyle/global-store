// TRIAL Worker (phase 2, owner-approved scope): a real Workers AI model fills the SAME closed plan as phase 1.
//   POST /ai/turn   { message, context: { focus }, model }  -> { ok, plan | null, reason, usage, ms, used, limit }
//   GET  /ai/status                                          -> { ok, day, used, limit, models }
// Server-to-server only: a Bearer secret (TRIAL_TOKEN, a Worker secret — never in a browser) is required on every
// call; there are NO CORS headers, so a web page cannot call it. Not bound to dairsharaf.com or the order Worker.
//
// QUOTA (why not KV): Workers KV is eventually consistent and has no atomic increment — a get-then-put counter loses
// updates under concurrency (measured: 150 concurrent requests -> 150 model calls, counter = 2). The quota is
// therefore kept in ONE SQLite-backed Durable Object (free plan: SQLite backend only, errors instead of charges past
// the free limits): read + increment happen inside a single synchronous transaction (transactionSync), so no two
// requests can interleave. The call is reserved BEFORE the model runs (a failed call still counts). Any quota error
// (Durable Object unreachable, storage failure, bad answer) FAILS CLOSED: the model is not called.
// Hard limits: at most 100 model calls per UTC day (clamped in code), at most 20/min (default 10), 300-char
// messages, 2 KB bodies.
// Privacy: the message is redacted again here before the model sees it. Nothing derived from a message is stored
// (no cache) or logged — logs carry event codes, lengths and token counts only; errors never echo input.
// Safety does NOT rely on JSON mode: the model's answer goes through checkPlan() (= validatePlan + a closed reason code).
import { checkPlan, redactForModel, PLAN_JSON_SCHEMA } from '../../../src/services/assistant/understanding.ts';
import { SYSTEM_PROMPT } from './prompt.js';

export const HARD_DAILY_MAX = 100;
export const HARD_PER_MIN_MAX = 20;
export const MAX_BODY = 2048;
export const MAX_MESSAGE = 300;
const QUOTA_OBJECT = 'trial-quota-global';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const enc = new TextEncoder();
async function sha256(s) { const d = await crypto.subtle.digest('SHA-256', enc.encode(s)); return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''); }
/** constant-time comparison of the Bearer token with the secret (both hashed first: equal lengths) */
async function authorized(request, env) {
  const secret = String(env.TRIAL_TOKEN || '');
  if (secret.length < 32) return false; // no / weak secret configured -> refuse everything
  const h = request.headers.get('authorization') || '';
  const got = h.startsWith('Bearer ') ? h.slice(7) : '';
  const [a, b] = await Promise.all([sha256(got), sha256(secret)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0 && got.length > 0;
}

export function config(env) {
  const models = String(env.MODELS || '').split(',').map((s) => s.trim()).filter((m) => /^@cf\/[a-z0-9._/-]{3,80}$/i.test(m));
  const limit = Math.min(HARD_DAILY_MAX, Math.max(0, Number.parseInt(env.DAILY_LIMIT ?? '0', 10) || 0));
  const perMin = Math.min(HARD_PER_MIN_MAX, Math.max(1, Number.parseInt(env.RATE_PER_MIN ?? '10', 10) || 10));
  const timeoutMs = Math.min(8000, Math.max(500, Number.parseInt(env.AI_TIMEOUT_MS ?? '6000', 10) || 6000));
  return { models, limit, perMin, timeoutMs, ok: models.length > 0 && limit > 0 && Boolean(env.QUOTA && typeof env.QUOTA.idFromName === 'function') && Boolean(env.AI && typeof env.AI.run === 'function') };
}

/** model output -> raw object: JSON mode may still return text, <think> blocks or wrappers */
export function extractJson(out) {
  if (out && typeof out === 'object' && !Array.isArray(out)) {
    const choice = Array.isArray(out.choices) ? out.choices[0]?.message?.content : undefined;
    const raw = choice !== undefined ? choice : 'response' in out ? out.response : out;
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw !== 'string') return null;
    return extractJson(raw);
  }
  if (typeof out !== 'string') return null;
  const s = out.replace(/<think>[\s\S]*?<\/think>/g, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

// ------------------------------------------------------------------ the quota Durable Object (SQLite backend)
/**
 * One global instance. Counters only (no message, no plan). reserve() is ONE synchronous transaction: read the day and
 * minute counters, refuse at the limit, otherwise increment both — no await inside, so concurrent requests are
 * serialised and the limit cannot be passed.
 */
export class TrialQuota {
  constructor(ctx) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, n INTEGER NOT NULL)');
  }
  get(k) {
    const rows = this.sql.exec('SELECT n FROM counters WHERE k = ?', k).toArray();
    return rows.length ? Number(rows[0].n) : 0;
  }
  set(k, n) { this.sql.exec('INSERT INTO counters (k, n) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET n = excluded.n', k, n); }
  reserveSync({ dayKey, minKey, dailyLimit, perMin }) {
    return this.ctx.storage.transactionSync(() => {
      const day = this.get(dayKey);
      if (day >= dailyLimit) return { ok: false, code: 'DAILY_LIMIT', used: day };
      const min = this.get(minKey);
      if (min >= perMin) return { ok: false, code: 'RATE_LIMITED', used: day };
      this.set(dayKey, day + 1);
      this.set(minKey, min + 1);
      // old counters are useless: keep the table tiny
      this.sql.exec("DELETE FROM counters WHERE (k LIKE 'min:%' AND k != ?) OR (k LIKE 'calls:%' AND k != ?)", minKey, dayKey);
      return { ok: true, used: day + 1 };
    });
  }
  async fetch(request) {
    try {
      const url = new URL(request.url);
      const body = request.method === 'POST' ? await request.json() : {};
      const lim = (v, max) => Math.min(max, Math.max(0, Number.parseInt(v, 10) || 0));
      if (url.pathname === '/reserve') {
        const dayKey = String(body.dayKey || ''), minKey = String(body.minKey || '');
        if (!/^calls:\d{4}-\d{2}-\d{2}$/.test(dayKey) || !/^min:\d+$/.test(minKey)) return json({ ok: false, code: 'BAD_QUOTA_REQUEST' }, 400);
        return json(this.reserveSync({ dayKey, minKey, dailyLimit: lim(body.dailyLimit, HARD_DAILY_MAX), perMin: lim(body.perMin, HARD_PER_MIN_MAX) }));
      }
      if (url.pathname === '/usage') return json({ ok: true, used: this.get(String(body.dayKey || '')) });
      return json({ ok: false, code: 'NOT_FOUND' }, 404);
    } catch {
      return json({ ok: false, code: 'QUOTA_STORAGE_ERROR' }, 500);
    }
  }
}

/**
 * Per-model input options, only fields the model's published schema accepts (checked with `wrangler ai models schema`,
 * 2026-12-01). Gemma 4 reasons by default (chat_template_kwargs.enable_thinking = true): thinking tokens are billed as
 * output and can use up max_tokens before the JSON — switched off. Llama 4 Scout has no such field.
 */
export function modelOptions(model) {
  if (model.startsWith('@cf/google/gemma-4')) return { chat_template_kwargs: { enable_thinking: false } };
  return {};
}

/** ask the quota object; ANY problem -> { ok: false } (fail closed: no model call) */
async function quota(env, path, payload) {
  try {
    const stub = env.QUOTA.get(env.QUOTA.idFromName(QUOTA_OBJECT));
    const r = await stub.fetch(`https://quota${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const b = await r.json();
    if (!r.ok || typeof b !== 'object' || b === null || typeof b.ok !== 'boolean') return { ok: false, code: 'QUOTA_UNAVAILABLE' };
    return b;
  } catch {
    return { ok: false, code: 'QUOTA_UNAVAILABLE' };
  }
}

export default {
  // deps.now: the clock (local tests only — not reachable from a request)
  async fetch(request, env, ctx, deps = {}) {
    try {
      return await handle(request, env, typeof deps.now === 'number' ? deps.now : Date.now());
    } catch {
      // never echo input or internals
      return json({ ok: false, code: 'INTERNAL' }, 500);
    }
  },
};

async function handle(request, env, now) {
  const url = new URL(request.url);
  const cfg = config(env);
  if (!(await authorized(request, env))) return json({ ok: false, code: 'UNAUTHORIZED' }, 401);
  if (!cfg.ok) return json({ ok: false, code: 'CONFIG_ERROR' }, 500);
  const dayKey = `calls:${new Date(now).toISOString().slice(0, 10)}`;
  if (url.pathname === '/ai/status' && request.method === 'GET') {
    const u = await quota(env, '/usage', { dayKey });
    return u.ok ? json({ ok: true, day: dayKey.slice(6), used: u.used, limit: cfg.limit, models: cfg.models }) : json({ ok: false, code: u.code }, 503);
  }
  if (url.pathname !== '/ai/turn') return json({ ok: false, code: 'NOT_FOUND' }, 404);
  if (request.method !== 'POST') return json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return json({ ok: false, code: 'JSON_REQUIRED' }, 415);
  const raw = await request.text();
  if (enc.encode(raw).length > MAX_BODY) return json({ ok: false, code: 'BODY_TOO_LARGE' }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ ok: false, code: 'BAD_JSON' }, 400); }
  const message = typeof body?.message === 'string' ? body.message.trim() : '';
  if (!message || message.length > MAX_MESSAGE) return json({ ok: false, code: 'BAD_MESSAGE' }, 400);
  const model = typeof body?.model === 'string' ? body.model : '';
  if (!cfg.models.includes(model)) return json({ ok: false, code: 'MODEL_NOT_ALLOWED' }, 400);
  const focus = ['product', 'service', 'dossier', 'info', null].includes(body?.context?.focus ?? null) ? (body?.context?.focus ?? null) : null;
  const { text, redactions } = redactForModel(message);

  // reserve BEFORE the model runs; refused or unavailable -> no model call
  const q = await quota(env, '/reserve', { dayKey, minKey: `min:${Math.floor(now / 60000)}`, dailyLimit: cfg.limit, perMin: cfg.perMin });
  if (!q.ok) {
    const status = q.code === 'DAILY_LIMIT' || q.code === 'RATE_LIMITED' ? 429 : 503;
    return json({ ok: false, code: q.code ?? 'QUOTA_UNAVAILABLE', used: q.used ?? null, limit: cfg.limit }, status);
  }

  const t0 = Date.now();
  let out;
  try {
    const run = env.AI.run(model, {
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: JSON.stringify({ message: text, focus }) }],
      max_tokens: 400,
      temperature: 0,
      response_format: { type: 'json_schema', json_schema: PLAN_JSON_SCHEMA },
      ...modelOptions(model),
    });
    out = await Promise.race([run, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), cfg.timeoutMs))]);
  } catch (e) {
    const timeout = e instanceof Error && e.message === 'timeout';
    console.log(JSON.stringify({ event: timeout ? 'ai_timeout' : 'ai_error', model, ms: Date.now() - t0 }));
    return json({ ok: false, code: timeout ? 'AI_TIMEOUT' : 'AI_ERROR', ms: Date.now() - t0, used: q.used, limit: cfg.limit }, timeout ? 504 : 502);
  }
  const ms = Date.now() - t0;
  const usage = out && typeof out === 'object' && out.usage ? { prompt_tokens: Number(out.usage.prompt_tokens) || 0, completion_tokens: Number(out.usage.completion_tokens) || 0 } : null;
  const rawPlan = extractJson(out);
  const check = rawPlan ? checkPlan(rawPlan, text) : { plan: null, reason: 'NOT_JSON', droppedNulls: 0 };
  const plan = check.plan;
  // reason = closed vocabulary (fixed words + schema key names), never model or message text
  const reason = plan ? null : check.reason;
  // counts / lengths only — never the message, the model text or the plan
  console.log(JSON.stringify({ event: plan ? 'plan_ok' : 'plan_refused', model, ms, len: text.length, redactions, usage, reason, droppedNulls: check.droppedNulls }));
  return json({ ok: true, plan, reason: plan ? null : rawPlan ? 'INVALID_PLAN' : 'NOT_JSON', detail: reason, droppedNulls: check.droppedNulls, cached: false, usage, ms, redactions, used: q.used, limit: cfg.limit });
}
