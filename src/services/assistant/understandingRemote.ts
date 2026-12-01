// Real-model understanding provider (phase 2 TRIAL): calls the trial Worker's /ai/turn, which asks a Workers AI model
// for the SAME closed plan. Used by the local evaluation runner only — it needs a Bearer secret, so it is NOT wired into
// the website (a browser must never hold that secret). Wiring a real model into the site needs a later approval and a
// different, secret-free design.
// The message is redacted HERE before it leaves (and again inside the Worker). Whatever comes back is validated again by
// the assistant (handleMessage -> validatePlan). Any error, timeout, limit or refusal -> the local engine answers.
import { redactForModel, type UnderstandingProvider } from './understanding.ts';

export interface RemoteCallRecord {
  ok: boolean;
  code: string | null;        // DAILY_LIMIT / RATE_LIMITED / AI_TIMEOUT / AI_ERROR / HTTP_<n> / NETWORK
  planValid: boolean;
  reason: string | null;      // INVALID_PLAN / NOT_JSON when the model answer was refused
  detail: string | null;      // closed refusal code from checkPlan (e.g. CROSS_TYPE_KEY:hours.asksPrice) — never text
  droppedNulls: number;
  cached: boolean;
  usage: { prompt_tokens: number; completion_tokens: number } | null;
  workerMs: number;
  clientMs: number;
  used: number | null;
  limit: number | null;
  redactions: number;
}

const DETAIL_RE = /^[A-Z_]{3,30}(?::[A-Za-z]{2,20}(?:\.[A-Za-z]{2,20})?)?$/;

export function createRemoteUnderstandingProvider(opts: {
  endpoint: string; token: string; model: string; fetchImpl?: typeof fetch; onCall?: (r: RemoteCallRecord) => void;
}): UnderstandingProvider {
  const url = new URL(opts.endpoint);
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1') throw new Error('trial endpoint must be https');
  const doFetch = opts.fetchImpl ?? fetch;
  return {
    id: `remote:${opts.model}`,
    async understand(message, { context, signal }) {
      const { text, redactions } = redactForModel(message);
      const t0 = Date.now();
      const rec: RemoteCallRecord = { ok: false, code: null, planValid: false, reason: null, detail: null, droppedNulls: 0, cached: false, usage: null, workerMs: 0, clientMs: 0, used: null, limit: null, redactions };
      try {
        const r = await doFetch(new URL('/ai/turn', url).toString(), {
          method: 'POST', signal,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.token}` },
          body: JSON.stringify({ message: text, context: { focus: context.focus }, model: opts.model }),
        });
        const b = await r.json().catch(() => ({}));
        rec.clientMs = Date.now() - t0;
        rec.used = typeof b.used === 'number' ? b.used : null;
        rec.limit = typeof b.limit === 'number' ? b.limit : null;
        if (!r.ok || !b.ok) { rec.code = b.code ?? `HTTP_${r.status}`; opts.onCall?.(rec); throw new Error(rec.code ?? 'error'); }
        rec.ok = true; rec.planValid = Boolean(b.plan); rec.reason = b.reason ?? null;
        rec.detail = typeof b.detail === 'string' && DETAIL_RE.test(b.detail) ? b.detail : null;
        rec.droppedNulls = Number.isInteger(b.droppedNulls) ? b.droppedNulls : 0; rec.cached = Boolean(b.cached);
        rec.usage = b.usage ?? null; rec.workerMs = Number(b.ms) || 0;
        opts.onCall?.(rec);
        // a refused plan -> null -> the assistant's own validatePlan refuses it too -> local engine
        return b.plan ?? null;
      } catch (e) {
        if (!rec.code) { rec.clientMs = Date.now() - t0; rec.code = signal.aborted ? 'CLIENT_TIMEOUT' : 'NETWORK'; opts.onCall?.(rec); }
        throw e;
      }
    },
  };
}
