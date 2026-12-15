// Offer timer: a REPEATING 12-hour cycle, the same for every visitor (siteSettings/offerTimer in Firestore).
//
// - The admin switches it on/off in the dashboard (OfferTimerSwitch). Switching on stores the SERVER's time as the start
//   of the cycle (Firestore rules: startedAt == request.time); switching off hides it; switching on again starts a NEW
//   cycle from that moment.
// - Visitors never write anything: the time left is computed here from that one start time, so reloading the page,
//   opening it on another device or waiting for the end of a cycle all give the same clock (the next cycle simply
//   follows — nothing is stored when a cycle ends).
// - The text says it is a periodic timer; it never claims a discount ends (prices do not change with it).
// PURE module (no React, no Firebase SDK). First read = one plain GET (Firestore REST, public read, no CORS preflight);
// then the strip listens live (OfferTimerBanner), so switching on / off reaches open pages within seconds.

import type { EarlyReadTarget } from './productEarly.ts';

export const OFFER_TIMER_DOC = 'siteSettings/offerTimer';
export const CYCLE_HOURS = 12;
export const CYCLE_MS = CYCLE_HOURS * 3600 * 1000;

export type OfferTimerState = { enabled: boolean; startedAtMs: number | null };
export const TIMER_OFF: OfferTimerState = { enabled: false, startedAtMs: null };

/** the Firestore REST document -> state; anything unexpected = off (the banner never shows on doubtful data) */
export function decodeOfferTimer(json: any): OfferTimerState {
  const f = json && typeof json === 'object' ? json.fields : null;
  if (!f) return TIMER_OFF;
  const enabled = f.enabled?.booleanValue === true;
  const ts = typeof f.startedAt?.timestampValue === 'string' ? Date.parse(f.startedAt.timestampValue) : NaN;
  const hours = Number(f.cycleHours?.integerValue ?? f.cycleHours?.doubleValue);
  if (!enabled || !Number.isFinite(ts) || hours !== CYCLE_HOURS) return { enabled: false, startedAtMs: Number.isFinite(ts) ? ts : null };
  return { enabled: true, startedAtMs: ts };
}

/** the same rule for a live SDK snapshot's data (startedAt = a Firestore Timestamp: anything with toMillis()) */
export function decodeSnapshotData(d: any): OfferTimerState {
  if (!d || typeof d !== 'object') return TIMER_OFF;
  const raw = d.startedAt && typeof d.startedAt.toMillis === 'function' ? d.startedAt.toMillis() : NaN;
  const ts = typeof raw === 'number' && Number.isFinite(raw) ? raw : NaN;
  if (d.enabled !== true || !Number.isFinite(ts) || d.cycleHours !== CYCLE_HOURS) return { enabled: false, startedAtMs: Number.isFinite(ts) ? ts : null };
  return { enabled: true, startedAtMs: ts };
}

/**
 * Time left in the CURRENT cycle (ms, 1..CYCLE_MS) and the cycle number, for a clock reading `nowMs`.
 * A device clock BEFORE the start (wrong clock) still gives a value inside one cycle (never negative, never > 12 h).
 */
export function cycleInfo(startedAtMs: number, nowMs: number): { leftMs: number; cycle: number } {
  const elapsed = nowMs - startedAtMs;
  const into = ((elapsed % CYCLE_MS) + CYCLE_MS) % CYCLE_MS;
  return { leftMs: CYCLE_MS - into, cycle: Math.floor(elapsed / CYCLE_MS) };
}

/** hh:mm:ss (Latin digits, as the prices on the site) */
export function formatLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

/** where the document is read (same project / target as the catalogue's plain GET) */
export function offerTimerUrl(t: EarlyReadTarget | null): string | null {
  if (!t || !/^[a-z0-9-]{1,64}$/.test(t.projectId)) return null;
  const path = `/v1/projects/${t.projectId}/databases/(default)/documents/${OFFER_TIMER_DOC}`;
  if (t.kind === 'cloud') return /^[A-Za-z0-9_-]{10,100}$/.test(t.apiKey) ? `https://firestore.googleapis.com${path}?key=${t.apiKey}` : null;
  if (!/^(127\.0\.0\.1|localhost)$/.test(t.host) || !Number.isInteger(t.port)) return null;
  return `http://${t.host}:${t.port}${path}`;
}

/**
 * One read, plus whether the RULES allow reading this document (`readable`): 200 (document) or 404 (allowed, never
 * switched on) = readable; 403 (rules without the offer-timer block), a network error or no target = not known.
 * A live listener must only be opened when readable === true: a listener the rules refuse breaks the Firestore SDK's
 * shared connection (SDK 12 "INTERNAL ASSERTION FAILED: Unexpected state (ca9)") and with it the dashboard's live orders.
 */
export async function fetchOfferTimerRead(t: EarlyReadTarget | null, f: typeof fetch = fetch): Promise<{ state: OfferTimerState; readable: boolean }> {
  const url = offerTimerUrl(t);
  if (!url) return { state: TIMER_OFF, readable: false };
  try {
    const r = await f(url, { cache: 'no-store' });
    if (r.status === 404) return { state: TIMER_OFF, readable: true };
    if (!r.ok) return { state: TIMER_OFF, readable: false };
    return { state: decodeOfferTimer(await r.json()), readable: true };
  } catch { return { state: TIMER_OFF, readable: false }; }
}

/** one read; a missing document (never switched on), a network or rules error -> off */
export async function fetchOfferTimer(t: EarlyReadTarget | null, f: typeof fetch = fetch): Promise<OfferTimerState> {
  return (await fetchOfferTimerRead(t, f)).state;
}
