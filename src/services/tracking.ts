// src/services/tracking.ts
// Google Analytics + Meta Pixel, loaded ONLY after the visitor accepts cookies (see CookieBanner).
// Nothing here runs at page load: no script tag and no request to Google or Facebook until loadTracking() is called.
// Same IDs and the same calls the inline snippets in index.html made before (one page view on load).

import { IS_LIVE } from '../config/deployEnv.ts';
import { createMetaEvents, browserStore, type MetaCall } from './metaEvents.ts';
import { gaPageView, isPrivateRoute } from './gaPage.ts';

const GA_MEASUREMENT_ID = 'G-E4P313LDJ0';
const META_PIXEL_ID = '406363479141487';

let loaded = false;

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
    w.fbq('track', 'PageView');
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
  if (loaded || typeof window === 'undefined') return;
  loaded = true;
  const w = window as any;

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
    try { w.fbq(pv.call.cmd, pv.call.name, pv.call.params); } catch { /* nothing */ }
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
  try {
    w.fbq(call.cmd, call.name, call.params, call.eventID ? { eventID: call.eventID } : undefined);
    return 'sent';
  } catch { return 'dropped'; }
}

/** the site's single Meta commerce-events instance (metaEvents.ts: what / when / how often; this file: consent + where) */
export const metaEvents = createMetaEvents({ sink: sendMetaEvent, local: browserStore('localStorage'), session: browserStore('sessionStorage') });
