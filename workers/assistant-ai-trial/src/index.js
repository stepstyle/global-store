// TRIAL Worker (phase 2, owner-approved scope): a real Workers AI model fills the SAME closed plan as phase 1.
//   POST /ai/turn   { message, context: { focus }, model }  -> { ok, plan | null, reason, usage, cached, ms, used, limit }
//   GET  /ai/status                                          -> { ok, day, used, limit }
// Server-to-server only: a Bearer secret (TRIAL_TOKEN, a Worker secret — never in a browser) is required on every
// call; there are NO CORS headers, so a web page cannot call it. Not bound to dairsharaf.com or the order Worker.
// Hard limits: at most 100 model calls per UTC day (clamped in code even if the setting says more; the call is
// RESERVED before the model runs, so errors count too), 10 per minute, 300-char messages, 2 KB bodies.
// Privacy: the message is redacted again here (emails, links, phones, long numbers, names) before the model sees it,
// and the text is never logged or stored — the cache key is a hash.
// Safety does NOT rely on JSON mode: the model's answer goes through validatePlan() (unknown field, out-of-list
// value, number not in the message, product word not in the message -> the whole plan is refused -> plan: null).
import { validatePlan, redactForModel, PLAN_JSON_SCHEMA } from '../../../src/services/assistant/understanding.ts';
import { SYSTEM_PROMPT } from './prompt.js';

export const HARD_DAILY_MAX = 100;
export const MAX_BODY = 2048;
export const MAX_MESSAGE = 300;
const CACHE_TTL = 7 * 24 * 3600;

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
  const perMin = Math.min(20, Math.max(1, Number.parseInt(env.RATE_PER_MIN ?? '10', 10) || 10));
  const timeoutMs = Math.min(8000, Math.max(500, Number.parseInt(env.AI_TIMEOUT_MS ?? '6000', 10) || 6000));
  return { models, limit, perMin, timeoutMs, ok: models.length > 0 && limit > 0 && Boolean(env.TRIAL_KV) && Boolean(env.AI && typeof env.AI.run === 'function') };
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

async function counter(env, key, ttl) { return Number((await env.TRIAL_KV.get(key)) ?? 0); }

export default {
  // deps.now: the clock (tests only)
  async fetch(request, env, ctx, deps = {}) {
    const now = typeof deps.now === 'number' ? deps.now : Date.now();
    const url = new URL(request.url);
    const cfg = config(env);
    if (!(await authorized(request, env))) return json({ ok: false, code: 'UNAUTHORIZED' }, 401);
    if (!cfg.ok) return json({ ok: false, code: 'CONFIG_ERROR' }, 500);
    const day = new Date(now).toISOString().slice(0, 10);
    const dayKey = `calls:${day}`;
    if (url.pathname === '/ai/status' && request.method === 'GET') {
      return json({ ok: true, day, used: await counter(env, dayKey), limit: cfg.limit, models: cfg.models });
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
    const cacheKey = `plan:v1:${await sha256(`${model}\n${text}`)}`;
    const hit = await env.TRIAL_KV.get(cacheKey);
    if (hit) {
      const plan = validatePlan(JSON.parse(hit), text);
      return json({ ok: true, plan, reason: plan ? null : 'INVALID_PLAN', cached: true, usage: null, ms: 0, redactions, used: await counter(env, dayKey), limit: cfg.limit });
    }
    // limits: reserve the call BEFORE running the model (a failure still counts; the cap can never be passed)
    const used = await counter(env, dayKey);
    if (used >= cfg.limit) return json({ ok: false, code: 'DAILY_LIMIT', used, limit: cfg.limit }, 429);
    const minKey = `min:${Math.floor(now / 60000)}`;
    const perMin = await counter(env, minKey);
    if (perMin >= cfg.perMin) return json({ ok: false, code: 'RATE_LIMITED' }, 429);
    await env.TRIAL_KV.put(dayKey, String(used + 1), { expirationTtl: 3 * 24 * 3600 });
    await env.TRIAL_KV.put(minKey, String(perMin + 1), { expirationTtl: 120 });

    const t0 = Date.now();
    let out;
    try {
      const run = env.AI.run(model, {
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: JSON.stringify({ message: text, focus }) }],
        max_tokens: 400,
        temperature: 0,
        response_format: { type: 'json_schema', json_schema: PLAN_JSON_SCHEMA },
      });
      out = await Promise.race([run, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), cfg.timeoutMs))]);
    } catch (e) {
      const timeout = e instanceof Error && e.message === 'timeout';
      console.log(JSON.stringify({ event: timeout ? 'ai_timeout' : 'ai_error', model, ms: Date.now() - t0 }));
      return json({ ok: false, code: timeout ? 'AI_TIMEOUT' : 'AI_ERROR', ms: Date.now() - t0, used: used + 1, limit: cfg.limit }, timeout ? 504 : 502);
    }
    const ms = Date.now() - t0;
    const usage = out && typeof out === 'object' && out.usage ? { prompt_tokens: Number(out.usage.prompt_tokens) || 0, completion_tokens: Number(out.usage.completion_tokens) || 0 } : null;
    const rawPlan = extractJson(out);
    const plan = rawPlan ? validatePlan(rawPlan, text) : null;
    if (plan) await env.TRIAL_KV.put(cacheKey, JSON.stringify(plan), { expirationTtl: CACHE_TTL });
    // counts / lengths only — never the message or the model text
    console.log(JSON.stringify({ event: plan ? 'plan_ok' : 'plan_refused', model, ms, len: text.length, redactions, usage }));
    return json({ ok: true, plan, reason: plan ? null : rawPlan ? 'INVALID_PLAN' : 'NOT_JSON', cached: false, usage, ms, redactions, used: used + 1, limit: cfg.limit });
  },
};
