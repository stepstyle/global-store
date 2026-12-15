// A reference clock for the offer timer: a phone whose clock is wrong must still show the same countdown as everybody.
//
// The reference is the site's OWN server: the `Date` header of a same-origin HEAD request (readable without CORS; on
// Vercel it is the edge's current time even for a cached page — checked 2026-12-15 against the live site). Precision is
// one second (the header has no milliseconds), so the device clock is kept unless it is off by more than 2 seconds:
// a correct (network-synced) phone stays exact, a wrong one is corrected to within about a second.
// One tiny request per page load (no body), again at most once a minute when the tab comes back. Any failure = the
// device clock, as before.

export const SKEW_THRESHOLD_MS = 2000;
const RESYNC_MS = 60_000;

/**
 * The offset to add to Date.now() from one request: the server's second is taken at its middle (+500 ms) and moved
 * forward by half the round trip. null = unusable (no header, a bad date, a negative or slow round trip).
 */
export function clockOffsetFromDate(dateHeader: string | null | undefined, sentAt: number, receivedAt: number): number | null {
  const server = dateHeader ? Date.parse(dateHeader) : NaN;
  const rtt = receivedAt - sentAt;
  if (!Number.isFinite(server) || !Number.isFinite(rtt) || rtt < 0 || rtt > 10_000) return null;
  return server + 500 + rtt / 2 - receivedAt;
}

/** the offset actually used: 0 while the device clock is close enough (it is the more precise one) */
export function effectiveOffset(raw: number | null): number {
  return raw !== null && Math.abs(raw) > SKEW_THRESHOLD_MS ? Math.round(raw) : 0;
}

let offset = 0;
let lastSync = 0;
let inflight: Promise<void> | null = null;

/** Date.now() corrected by the reference clock */
export function trustedNow(): number {
  return Date.now() + offset;
}
/** for tests / the report: the correction in use (ms) */
export function clockOffset(): number {
  return offset;
}

/** one HEAD request to the site itself (at most once a minute); never throws */
export function syncClock(f: typeof fetch = typeof fetch === 'function' ? fetch : (undefined as any), origin?: string): Promise<void> {
  if (inflight) return inflight;
  if (lastSync && Date.now() - lastSync < RESYNC_MS) return Promise.resolve();
  const o = origin ?? (typeof location !== 'undefined' ? location.origin : '');
  if (!f || !/^https?:\/\//.test(o)) return Promise.resolve();
  lastSync = Date.now();
  const sentAt = Date.now();
  inflight = f(`${o}/?_clock=${sentAt}`, { method: 'HEAD', cache: 'no-store', credentials: 'omit' })
    .then((r) => { offset = effectiveOffset(clockOffsetFromDate(r.headers.get('date'), sentAt, Date.now())); })
    .catch(() => { /* keep the device clock */ })
    .finally(() => { inflight = null; });
  return inflight;
}

/** tests only */
export function __resetClock(): void {
  offset = 0; lastSync = 0; inflight = null;
}
