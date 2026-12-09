// A visit that ARRIVED from an ad (Meta / Google / TikTok click ids, or a utm-tagged link).
// Decided once, from the address the visitor landed on, and remembered for this browser TAB only (sessionStorage):
// moving between pages keeps it, a new tab / a later visit starts again. Nothing is sent anywhere and nothing personal is
// stored (only the value "1"); it is NOT a tracking signal and works the same with or without cookie consent.
// Used to keep the page calm for ad visitors (no wheel popup on top of the product they came for) and to show the
// advertised products first on the home page.

export const AD_VISIT_KEY = 'ad_visit_v1';
const AD_PARAMS = ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'utm_source', 'utm_medium', 'utm_campaign'];

type KV = { getItem(k: string): string | null; setItem(k: string, v: string): void };

/** the query parameters of the landing address: the normal query AND a query written after the #route */
export function landingParams(href: string): URLSearchParams {
  const out = new URLSearchParams();
  try {
    const u = new URL(href);
    u.searchParams.forEach((v, k) => out.append(k, v));
    const h = u.hash || '';
    const q = h.indexOf('?');
    if (q >= 0) new URLSearchParams(h.slice(q + 1)).forEach((v, k) => out.append(k, v));
  } catch { /* not a URL: no parameters */ }
  return out;
}

/** does this landing address carry an ad click id / campaign tag? */
export function isAdLanding(href: string): boolean {
  const p = landingParams(href);
  return AD_PARAMS.some((k) => (p.get(k) || '').trim() !== '');
}

let memo: boolean | null = null;
const tabStore = (): KV | null => { try { return typeof window !== 'undefined' ? window.sessionStorage : null; } catch { return null; } };

/**
 * Call once when the app starts (before any route change). Remembers an ad arrival for this tab.
 * Storage refused (private mode, some in-app browsers): still true for this page load.
 */
export function rememberAdVisit(href: string = typeof window !== 'undefined' ? window.location.href : '', store: KV | null = tabStore()): boolean {
  let stored = false;
  try { stored = store?.getItem(AD_VISIT_KEY) === '1'; } catch { stored = false; }
  const now = isAdLanding(href);
  if (now && !stored) { try { store?.setItem(AD_VISIT_KEY, '1'); } catch { /* memory only */ } }
  memo = now || stored;
  return memo;
}

/** did this tab arrive from an ad? (rememberAdVisit() is called at start-up; read again here if it was not) */
export function isAdVisit(): boolean {
  if (memo === null) return rememberAdVisit();
  return memo;
}

/** tests only */
export function __resetAdVisitMemory() { memo = null; }
