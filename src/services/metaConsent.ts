// Meta «Purchase» on delivery (server side, workers/order-worker/src/metaPurchase.js) — what the BROWSER contributes:
//
// 1. metaMatchForOrder(): sent NEXT TO the order (never inside it, never part of its payload hash) ONLY when the visitor
//    accepted the cookies: { consent: 'granted', fbp?, fbc? } — the Pixel's own first-party cookies, nothing else.
//    No consent (refused / no choice yet) -> null -> the Worker records { consent: 'none' } and never sends a Purchase.
//    Never a name, phone, e-mail or address.
// 2. notifyConsentWithdrawn(): consent withdrawn («رفض» after «موافق») -> the orders placed on THIS device (their
//    tracking keys, the same ones the order-tracking page uses) are reported to the Worker, which deletes their
//    matching data and never sends a Purchase for them. A failed call is kept as «pending» and retried on the next
//    page load (retryPendingWithdrawal), so a withdrawal is never lost.
// PURE helpers (storage / fetch injected) so they are unit-tested without a browser.
// standalone on purpose (loaded with the cookie bar on every page): the same storage key / key format as checkoutFlow.ts
export const TRACKING_KEYS_STORAGE = 'anta_tracking_keys';
const TRACKING_KEY_RE = /^[0-9A-HJKMNP-TV-Z]{24}$/;

export type MetaMatch = { consent: 'granted'; fbp?: string; fbc?: string };
export const WITHDRAW_PENDING_KEY = 'meta_consent_withdraw_pending_v1';
const FBP_RE = /^fb\.[0-2]\.\d{10,16}\.\d{1,32}$/;
const FBC_RE = /^fb\.[0-2]\.\d{10,16}\.[A-Za-z0-9_-]{8,500}$/;
const ORDER_RE = /^ORD-[A-Z0-9]{4,16}-[A-Z0-9]{4,16}$/;

type Kv = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem?(k: string): void };

function cookieValue(cookie: string, name: string): string | null {
  for (const part of String(cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

/** the matching data for an order, or null without cookie consent (nothing at all is sent then) */
export function metaMatchForOrder(consented: boolean, cookie: string): MetaMatch | null {
  if (!consented) return null;
  const fbp = cookieValue(cookie, '_fbp');
  const fbc = cookieValue(cookie, '_fbc');
  return { consent: 'granted', ...(fbp && FBP_RE.test(fbp) ? { fbp } : {}), ...(fbc && FBC_RE.test(fbc) ? { fbc } : {}) };
}

/** every order confirmed on this device (any account: the cookie choice belongs to the device), max 30 */
export function ordersOnThisDevice(storage: Kv | null | undefined): { id: string; key: string }[] {
  try {
    const v = JSON.parse(storage?.getItem(TRACKING_KEYS_STORAGE) || '[]');
    if (!Array.isArray(v)) return [];
    return v.filter((x) => x && ORDER_RE.test(x.o) && typeof x.k === 'string' && TRACKING_KEY_RE.test(x.k)).slice(0, 30).map((x) => ({ id: x.o, key: x.k }));
  } catch {
    return [];
  }
}

/**
 * Tells the Worker that the consent was withdrawn for this device's orders. true = done (or nothing to report).
 * The «pending» mark is set BEFORE the call and removed only after a 200, so a reload / network loss retries it.
 */
export async function notifyConsentWithdrawn(deps: { workerUrl: string; storage: Kv | null | undefined; fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<boolean> {
  const { storage } = deps;
  const orders = ordersOnThisDevice(storage);
  if (!orders.length) { try { storage?.removeItem?.(WITHDRAW_PENDING_KEY); } catch { /* nothing */ } return true; }
  const base = String(deps.workerUrl || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) return false;
  try { storage?.setItem(WITHDRAW_PENDING_KEY, '1'); } catch { /* nothing */ }
  const f = deps.fetchImpl ?? (globalThis.fetch?.bind(globalThis) as typeof fetch | undefined);
  if (!f) return false;
  try {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), deps.timeoutMs ?? 2500) : null;
    const res = await f(`${base}/orders/meta-consent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ withdraw: orders }),
      keepalive: true,
      ...(ctl ? { signal: ctl.signal } : {}),
    }).finally(() => { if (t) clearTimeout(t); });
    if (!res.ok) return false;
    try { storage?.removeItem?.(WITHDRAW_PENDING_KEY); } catch { /* nothing */ }
    return true;
  } catch {
    return false;
  }
}

/** next page load: a withdrawal that could not be delivered is sent again (only while the choice is still «declined») */
export function retryPendingWithdrawal(deps: { workerUrl: string; storage: Kv | null | undefined; choice: string | null; fetchImpl?: typeof fetch }): Promise<boolean> | null {
  let pending = false;
  try { pending = deps.storage?.getItem(WITHDRAW_PENDING_KEY) === '1'; } catch { pending = false; }
  if (!pending) return null;
  if (deps.choice !== 'declined') { try { deps.storage?.removeItem?.(WITHDRAW_PENDING_KEY); } catch { /* nothing */ } return null; }
  return notifyConsentWithdrawn(deps);
}
