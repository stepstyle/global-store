// src/services/tracking.ts
// Google Analytics + Meta Pixel, loaded ONLY after the visitor accepts cookies (see CookieBanner).
// Nothing here runs at page load: no script tag and no request to Google or Facebook until loadTracking() is called.
// Same IDs and the same calls the inline snippets in index.html made before (one page view on load).

import { IS_LIVE } from '../config/deployEnv.ts';
import { createMetaEvents, browserStore, type MetaCall } from './metaEvents.ts';
import { gaPageView, isPrivateRoute, metaSafeHref } from './gaPage.ts';

const GA_MEASUREMENT_ID = 'G-E4P313LDJ0';
const META_PIXEL_ID = '406363479141487';

let loaded = false;

// ---- every Meta Pixel call goes through fbqSafe() -------------------------------------------------------------------
// The Pixel reads the page address ITSELF (with the part after #). While the address holds something private — search
// words (#/shop?search=…), an order number or a review token — the address is swapped for its safe form
// (gaPage.ts metaSafeHref) for the instant of the call only, then put back (same history entry and state: the app's
// router sees nothing). Calls made before fbevents.js has loaded would be run LATER by the Pixel, with whatever address
// is current then: they wait here instead and run (in order, through the same swap) once it has loaded.
const metaWaiting: unknown[][] = [];
// fbevents.js itself is not enough: right after it loads, the Pixel still fetches its settings (signals/config/…) and
// plugins (the Conversions API Gateway) and HOLDS events until they arrive — reading the address only then, after the swap
// was undone (release audit 2026-12-16: the landing PageView carried #/shop?search=…). So calls wait until every
// connect.facebook.net script has loaded and nothing new has started for 300 ms ("settled"). If that never happens
// within 15 s (a plugin blocked), calls on a private / search address are DROPPED; others are sent as usual.
let fbSettled = false;
let fbDegraded = false;
let settleTimer: ReturnType<typeof setInterval> | null = null;
function pixelScriptsLoaded(): boolean {
  try {
    const scripts = Array.from(document.querySelectorAll('script[src*="connect.facebook.net"]')) as HTMLScriptElement[];
    if (!scripts.length) return false;
    const done = new Set(performance.getEntriesByType('resource').map((e) => e.name));
    return scripts.every((x) => done.has(x.src));
  } catch { return false; }
}
function waitForPixelSettled(): void {
  if (fbSettled || settleTimer || typeof window === 'undefined') return;
  const started = Date.now();
  let stable = 0;
  let lastCount = -1;
  settleTimer = setInterval(() => {
    let count = -2;
    try { count = document.querySelectorAll('script[src*="connect.facebook.net"]').length; } catch { /* no DOM */ }
    stable = pixelScriptsLoaded() && count === lastCount ? stable + 1 : 0;
    lastCount = count;
    const timedOut = Date.now() - started > 15_000;
    if (stable >= 3 || timedOut) {
      if (settleTimer) clearInterval(settleTimer);
      settleTimer = null;
      fbSettled = true;
      fbDegraded = timedOut && stable < 3;
      flushMeta();
    }
  }, 100);
}
/** tests only: has the Pixel settled (and is anything still waiting)? */
export function __pixelState(): { settled: boolean; degraded: boolean; waiting: number } {
  return { settled: fbSettled, degraded: fbDegraded, waiting: metaWaiting.length };
}
function fbReady(w: any): boolean {
  return !!w.fbq && typeof w.fbq.callMethod === 'function' && fbSettled;
}
function fbqSafe(...args: unknown[]): void {
  const w = window as any;
  if (typeof w.fbq !== 'function') return;
  if (!fbReady(w)) { if (metaWaiting.length < 50) metaWaiting.push(args); return; }
  const href = String(window.location?.href || '');
  const safe = metaSafeHref(href);
  if (safe === href) { w.fbq(...args); return; }
  if (fbDegraded) return; // the Pixel may still hold events: never risk it reading the private address
  const h = window.history;
  const state = h.state;
  try {
    h.replaceState(state, '', safe);
    w.fbq(...args);
  } finally {
    h.replaceState(state, '', href);
  }
}
function flushMeta(): void {
  const w = window as any;
  if (!gaLive) { metaWaiting.length = 0; return; }
  if (!fbSettled) { waitForPixelSettled(); return; }
  if (!fbReady(w)) return;
  for (const args of metaWaiting.splice(0)) { try { fbqSafe(...args); } catch { /* next */ } }
}

// Google Analytics page views (the site is ONE page with #/routes: GA's automatic page view saw only the FIRST page of a
// visit). Sent by hand: the first one when tracking loads, then one per route change (trackRoute(), called by the router
// in App.tsx — React Router changes the address with pushState, which fires no hashchange). Before consent / on a
// non-production build `gaLive` stays false and trackRoute() does nothing at all.
let gaLive = false;
let lastGaPage = '';
function sendGaPage(): void {
  if (!gaLive || typeof window === 'undefined') return;
  try { // a page view can never break the page or the other tracking calls
    const w = window as any;
    const pv = gaPageView(String(window.location?.href || ''), String(document.title || ''));
    if (!pv || pv.page_location === lastGaPage || typeof w.gtag !== 'function') return;
    lastGaPage = pv.page_location;
    w.gtag('event', 'page_view', pv);
  } catch { /* no page view */ }
}
// Meta PageView per route, sent by hand: the Pixel's own automatic page view on every address change is switched off
// (fbq.disablePushState) because it sent the FULL address — review links with their secret token, order numbers on the
// success / tracking pages (audit 2026-12-15). Private routes (gaPage.ts isPrivateRoute) send no Meta PageView at all.
let lastMetaRoute = '';
const routeKey = (href: string) => { const i = href.indexOf('#'); return i >= 0 ? href.slice(i) : '#/'; };
function sendMetaPage(): void {
  if (!gaLive || typeof window === 'undefined') return;
  try {
    const w = window as any; const href = String(window.location?.href || '');
    const key = routeKey(href);
    if (key === lastMetaRoute || typeof w.fbq !== 'function') return;
    lastMetaRoute = key;
    if (isPrivateRoute(href)) return;
    fbqSafe('track', 'PageView');
  } catch { /* no page view */ }
}
/** a route change in the app: one GA page view + one Meta PageView for the new page (nothing before consent) */
export function trackRoute(): void {
  if (!gaLive || typeof window === 'undefined') return;
  // a moment later, so the new page has set its title
  window.setTimeout(() => { sendGaPage(); sendMetaPage(); }, 350);
}

let formGuard = false;
/** forms without an action get the neutral action "/" when touched (see loadTracking); exported for tests */
export function installFormGuard(): void {
  if (formGuard || typeof window === 'undefined' || typeof (window as any).addEventListener !== 'function') return;
  formGuard = true;
  const neutral = (e: Event) => {
    try {
      const t = e.target as any;
      const f = t && typeof t.closest === 'function' ? t.closest('form') : null;
      if (f && !f.getAttribute('action')) f.setAttribute('action', '/');
    } catch { /* never breaks the form */ }
  };
  for (const type of ['pointerdown', 'focusin', 'input', 'change', 'submit']) (window as any).addEventListener(type, neutral, true);
}

export function loadTracking(): void {
  // 🛡️ Deploy guard: previews / local builds never load Google Analytics or the Meta Pixel (compile-time constant:
  // the code below is removed from non-production bundles)
  if (!IS_LIVE) return;
  if (typeof window === 'undefined') return;
  const w = window as any;
  if (loaded) {
    // consent given AGAIN after a withdrawal on this same page: switch both back on (scripts are already there)
    if (gaLive) return;
    w[`ga-disable-${GA_MEASUREMENT_ID}`] = false;
    try { w.gtag?.('consent', 'update', CONSENT_GRANTED); } catch { /* nothing */ }
    try { w.fbq?.('consent', 'grant'); } catch { /* nothing */ }
    gaLive = true;
    lastGaPage = ''; lastMetaRoute = '';
    sendGaPage(); sendMetaPage();
    return;
  }
  loaded = true;
  w[`ga-disable-${GA_MEASUREMENT_ID}`] = false;

  // Google Analytics (gtag.js)
  w.dataLayer = w.dataLayer || [];
  w.gtag = w.gtag || function gtag() { w.dataLayer.push(arguments); };
  w.gtag('js', new Date());
  // page views by hand (see sendGaPage above), with a readable address (https://dairsharaf.com/product/p-… instead of
  // /#/product/…). Only ever reached after consent.
  w.gtag('config', GA_MEASUREMENT_ID, { send_page_view: false });
  gaLive = true;
  sendGaPage();
  // GA "enhanced measurement" form events report the form's destination; a <form> without an action points at the CURRENT
  // address, i.e. https://dairsharaf.com/#/review/<order>/<secret token> or #/order-success/<order> (audit 2026-12-15).
  // Every form of the site submits in its own code (onSubmit + preventDefault), so a neutral action changes nothing for the
  // visitor; it is set at the first touch, in the capture phase, before GA reads it.
  installFormGuard();
  const ga = document.createElement('script');
  ga.async = true;
  ga.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
  document.head.appendChild(ga);

  // Meta Pixel (same bootstrap as the official snippet)
  if (!w.fbq) {
    const n: any = (w.fbq = function () {
      n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
    });
    if (!w._fbq) w._fbq = n;
    n.push = n;
    n.loaded = true;
    n.version = '2.0';
    n.queue = [];
    n.disablePushState = true; // no automatic PageView on address changes: sendMetaPage() decides (private routes)
    // the Pixel would drop our per-route PageView as a repeat (same address before the #); sendMetaPage() de-duplicates
    n.allowDuplicatePageViews = true;
    const fb = document.createElement('script');
    fb.async = true;
    fb.src = 'https://connect.facebook.net/en_US/fbevents.js';
    fb.onload = flushMeta;
    document.head.appendChild(fb);
  }
  // no automatic button-click / page-metadata collection: only the events this file and metaEvents.ts send explicitly
  // (the checkout form must never be scraped). Automatic ADVANCED MATCHING is a setting in Meta Events Manager — keep OFF.
  w.fbq('set', 'autoConfig', false, META_PIXEL_ID);
  w.fbq('init', META_PIXEL_ID);
  sendMetaPage();
  // a product page the visitor was ALREADY looking at when they accepted: its ViewContent (kept while there was no
  // choice yet) is sent now — only if they are still on that same product page
  const pv = pendingView; pendingView = null;
  if (pv && routeKey(String(window.location?.href || '')).split('?')[0] === pv.route) {
    try { fbqSafe(pv.call.cmd, pv.call.name, pv.call.params); } catch { /* nothing */ }
  }
}

// the last ViewContent made BEFORE any cookie choice (never after «رفض»): one event, kept in memory only
let pendingView: { call: MetaCall; route: string } | null = null;
function noChoiceYet(): boolean {
  try { return typeof window !== 'undefined' && window.localStorage.getItem(CONSENT_KEY) === null; } catch { return false; }
}

/** the customer's stored cookie choice (same key as CookieBanner): only 'accepted' allows any tracking */
export const CONSENT_KEY = 'anta_cookie_consent_v1';
export function hasTrackingConsent(): boolean {
  try { return typeof window !== 'undefined' && window.localStorage.getItem(CONSENT_KEY) === 'accepted'; } catch { return false; }
}

/**
 * Where a Meta event goes:
 * - live build + consent -> the Pixel (loaded on demand: the consent effect may run after the page's own effect);
 * - LOCAL test build with VITE_META_EVENTS_SINK=record -> window.__metaEvents (no network; compile-time removed from live);
 * - anything else (no consent, previews, local builds) -> nowhere.
 */
export function sendMetaEvent(call: MetaCall): 'sent' | 'recorded' | 'dropped' {
  if (typeof window === 'undefined') return 'dropped';
  const w = window as any;
  if (!IS_LIVE) {
    if ((import.meta as any).env?.VITE_META_EVENTS_SINK === 'record' && hasTrackingConsent()) {
      (w.__metaEvents = w.__metaEvents || []).push(JSON.parse(JSON.stringify(call)));
      return 'recorded';
    }
    return 'dropped';
  }
  if (!hasTrackingConsent()) {
    if (call.name === 'ViewContent' && noChoiceYet()) pendingView = { call, route: routeKey(String(window.location?.href || '')).split('?')[0] };
    return 'dropped';
  }
  loadTracking();
  if (!gaLive) return 'dropped';
  try {
    fbqSafe(call.cmd, call.name, call.params, call.eventID ? { eventID: call.eventID } : undefined);
    return 'sent';
  } catch { return 'dropped'; }
}

/** the site's single Meta commerce-events instance (metaEvents.ts: what / when / how often; this file: consent + where) */
export const metaEvents = createMetaEvents({ sink: sendMetaEvent, local: browserStore('localStorage'), session: browserStore('sessionStorage') });

// ---- withdrawing consent (CookieBanner «رفض» after an earlier «موافق», from «إعدادات ملفات الارتباط») ----------------
const CONSENT_GRANTED = { analytics_storage: 'granted', ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted' };
const CONSENT_DENIED = { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
/** the measurement cookies GA and the Pixel set on this site (first-party; names fixed by Google / Meta) */
const TRACKING_COOKIE = /^(_ga(_[A-Za-z0-9]+)?|_gid|_gat(_.*)?|_fbp|_fbc)$/;

/** delete GA / Pixel cookies on this host and its parent domains (exported for tests) */
export function clearTrackingCookies(doc: { cookie: string } = document, host: string = String((window as any)?.location?.hostname || '')): string[] {
  const names = String(doc.cookie || '').split(';').map((c) => c.split('=')[0].trim()).filter((n) => TRACKING_COOKIE.test(n));
  const parts = String(host || '').split('.');
  const domains: (string | null)[] = [null];
  for (let i = 0; i < parts.length - 1; i++) { const d = parts.slice(i).join('.'); domains.push(d, `.${d}`); }
  for (const n of names) {
    for (const d of domains) doc.cookie = `${n}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d ? `; domain=${d}` : ''}`;
  }
  return names;
}

/**
 * Consent withdrawn: from this moment NOTHING more is sent — no GA hit (Google's official per-property switch-off flag
 * + consent mode «denied»), no Pixel event (fbq consent revoke + every call of this file is dropped), nothing waiting is
 * sent later, and the GA / Pixel cookies are deleted. The next page load does not load the scripts at all (the stored
 * choice is «declined»).
 * Returns true when the scripts were already loaded on this page: the caller then RELOADS the page. gtag.js keeps its own
 * automatic measurement (scroll, …) running after config and ignores ga-disable / consent «denied» for it (release check
 * 2026-12-22: a GA "scroll" hit ~5 s after «رفض»), so only a page without the scripts is guaranteed silent.
 */
export function revokeTracking(): boolean {
  const hadScripts = loaded;
  gaLive = false;
  pendingView = null;
  metaWaiting.length = 0;
  lastGaPage = ''; lastMetaRoute = '';
  if (typeof window === 'undefined') return hadScripts;
  const w = window as any;
  w[`ga-disable-${GA_MEASUREMENT_ID}`] = true;
  try { w.gtag?.('consent', 'update', CONSENT_DENIED); } catch { /* nothing */ }
  try { w.fbq?.('consent', 'revoke'); } catch { /* nothing */ }
  try { clearTrackingCookies(); } catch { /* nothing */ }
  return hadScripts;
}
