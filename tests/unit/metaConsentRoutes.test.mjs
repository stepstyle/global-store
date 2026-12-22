// Meta Pixel after the 2026-12-15 audit (fake window: nothing leaves the machine):
//  - a ViewContent made BEFORE any cookie choice is sent once after «موافق», only if the visitor is still on that product;
//  - nothing is kept after «رفض»;
//  - the Pixel's automatic PageView on address changes is off; PageViews are sent by hand, never on private routes
//    (review links with a token, order numbers);
//  - GA keeps utm_* written after the # .
//   node --test tests/unit/metaConsentRoutes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const bundle = (entry, name) => {
  const out = buildSync({ entryPoints: [fileURLToPath(new URL(`../../src/services/${entry}`, import.meta.url))], bundle: true, format: 'esm', platform: 'neutral', write: false, define: { __DEPLOY_ENV__: '"production"' } });
  const file = join(mkdtempSync(join(tmpdir(), `${name}-`)), `${name}.mjs`);
  writeFileSync(file, out.outputFiles[0].text);
  return file;
};

// fbevents.js "loads" at once (autoLoad) or when the test says so (pixelLoaded()): then fbq runs calls itself
// (callMethod) — here it records them in fbq.queue, and the address it would read at that instant (seenHref)
function fakeWindow(href, { autoLoad = true } = {}) {
  const store = new Map(); const timers = []; const pending = [];
  const seenHref = [];
  const scripts = []; const loadedSrc = new Set();
  Object.defineProperty(globalThis, 'performance', { value: { getEntriesByType: () => [...loadedSrc].map((name) => ({ name })) }, configurable: true, writable: true });
  const pixelLoaded = () => {
    for (const el of scripts) loadedSrc.add(el.src);
    const n = globalThis.window.fbq;
    n.callMethod = function () { if (arguments[0] === 'track' || arguments[0] === 'trackCustom') seenHref.push(globalThis.window.location.href); n.queue.push(arguments); };
    for (const el of pending.splice(0)) el.onload?.();
  };
  globalThis.window = {
    history: { state: { idx: 3 }, replaceState(st, _t, url) { this.state = st; globalThis.window.location.href = url; } },
    location: { href },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
  };
  globalThis.document = {
    title: 't', cookie: '',
    head: { appendChild: (el) => { if (String(el.src || '').includes('fbevents')) { scripts.push(el); pending.push(el); if (autoLoad) pixelLoaded(); } } },
    createElement: () => ({}),
    querySelectorAll: (sel) => (String(sel).includes('connect.facebook.net') ? scripts : []),
  };
  return { store, seenHref, pixelLoaded, scripts, flush: () => { while (timers.length) timers.shift()(); } };
}
// the Pixel is 'settled' (tracking.ts) once its scripts have loaded and nothing changed for 300 ms
// waits for the real state, not a fixed time (timers run late when the machine is busy); at most 5 s
const settle = async (mod) => { for (let i = 0; i < 100 && !(mod?.__pixelState?.().settled); i++) await new Promise((r) => setTimeout(r, 50)); await new Promise((r) => setTimeout(r, 20)); };
const metaCalls = () => (window.fbq?.queue || []).map((a) => Array.from(a)).filter((a) => a[0] === 'track' || a[0] === 'trackCustom').map((a) => [a[1], a[2]?.content_ids?.[0] ?? null]);

test('no choice yet on a product page -> nothing sent; «موافق» -> PageView then the kept ViewContent (once)', async () => {
  const { store } = fakeWindow('https://dairsharaf.com/?fbclid=X#/product/p-1');
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc1')).href);
  assert.equal(T.sendMetaEvent({ cmd: 'track', name: 'ViewContent', params: { content_ids: ['p-1'], value: 19, currency: 'JOD' } }), 'dropped');
  assert.equal(window.fbq, undefined, 'no Pixel before consent');
  store.set('anta_cookie_consent_v1', 'accepted');
  T.loadTracking(); await settle(T);
  assert.deepEqual(metaCalls(), [['PageView', null], ['ViewContent', 'p-1']]);
  assert.equal(window.fbq.disablePushState, true, 'automatic PageView on address changes is off');
  T.loadTracking(); await settle(T);
  assert.deepEqual(metaCalls(), [['PageView', null], ['ViewContent', 'p-1']], 'a second accept repeats nothing');
});

test('accepted after moving to another page -> the old product view is NOT sent', async () => {
  const { store } = fakeWindow('https://dairsharaf.com/#/product/p-2');
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc2')).href);
  T.sendMetaEvent({ cmd: 'track', name: 'ViewContent', params: { content_ids: ['p-2'] } });
  window.location.href = 'https://dairsharaf.com/#/cart';
  store.set('anta_cookie_consent_v1', 'accepted');
  T.loadTracking(); await settle(T);
  assert.deepEqual(metaCalls(), [['PageView', null]]);
});

test('declined -> nothing is kept, nothing loads', async () => {
  const { store } = fakeWindow('https://dairsharaf.com/#/product/p-3');
  store.set('anta_cookie_consent_v1', 'declined');
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc3')).href);
  assert.equal(T.sendMetaEvent({ cmd: 'track', name: 'ViewContent', params: { content_ids: ['p-3'] } }), 'dropped');
  T.trackRoute();
  assert.equal(window.fbq, undefined);
});

test('route PageViews by hand: one per new route, none on private routes (review token / order number)', async () => {
  const { store, flush } = fakeWindow('https://dairsharaf.com/#/review/ORD-AB12CD-EF34GH/SECRETTOKEN123');
  store.set('anta_cookie_consent_v1', 'accepted');
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc4')).href);
  T.loadTracking(); await settle(T);
  assert.deepEqual(metaCalls(), [], 'landing on a review link: no Meta PageView');
  const go = (h) => { window.location.href = `https://dairsharaf.com/${h}`; T.trackRoute(); flush(); };
  go('#/shop'); go('#/shop'); go('#/product/p-9'); go('#/order-success/ORD-AB12CD-EF34GH'); go('#/tracking?id=ORD-AB12CD-EF34GH'); go('#/checkout');
  assert.deepEqual(metaCalls().map((c) => c[0]), ['PageView', 'PageView', 'PageView'], 'shop, product, checkout only');
});

test('GA page_location keeps utm_* / fbclid written after the # (and only those keys)', async () => {
  fakeWindow('https://dairsharaf.com/');
  const G = await import(pathToFileURL(bundle('gaPage.ts', 'gp')).href);
  assert.equal(G.gaPageView('https://dairsharaf.com/#/product/p-1?utm_source=facebook&utm_campaign=c1&fbclid=F&q=secret').page_location,
    'https://dairsharaf.com/product/p-1?utm_source=facebook&utm_campaign=c1&fbclid=F');
  assert.equal(G.gaPageView('https://dairsharaf.com/?utm_source=a#/product/p-1?utm_source=b').page_location, 'https://dairsharaf.com/product/p-1?utm_source=a', 'the real query wins');
  assert.equal(G.gaPageView('https://dairsharaf.com/?fbclid=AD1#/cart').page_location, 'https://dairsharaf.com/cart?fbclid=AD1');
  assert.equal(G.isPrivateRoute('https://dairsharaf.com/#/review/ORD-1/TOKEN'), true);
  assert.equal(G.isPrivateRoute('https://dairsharaf.com/#/product/p-1'), false);
});

test('form guard: a touched <form> without an action gets "/" (GA form_destination never carries #/review/…); an existing action is kept', async () => {
  fakeWindow('https://dairsharaf.com/#/review/ORD-AB12CD-EF34GH/SECRETTOKEN123');
  const handlers = {};
  window.addEventListener = (type, fn, capture) => { assert.equal(capture, true, 'capture phase: before GA reads the form'); (handlers[type] ||= []).push(fn); };
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc5')).href);
  T.installFormGuard(); T.installFormGuard();
  assert.deepEqual(Object.keys(handlers).sort(), ['change', 'focusin', 'input', 'pointerdown', 'submit']);
  assert.equal(handlers.focusin.length, 1, 'installed once');
  const mkForm = (action) => { const attrs = action ? { action } : {}; return { attrs, getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; } }; };
  const bare = mkForm(null), withAction = mkForm('/search');
  handlers.focusin[0]({ target: { closest: () => bare } });
  handlers.input[0]({ target: { closest: () => withAction } });
  handlers.pointerdown[0]({ target: null });
  handlers.submit[0]({ target: { closest: () => { throw new Error('odd node'); } } });
  assert.equal(bare.attrs.action, '/');
  assert.equal(withAction.attrs.action, '/search');
});

test('search words never reach the Pixel: the address is swapped for the instant of the call, then put back', async () => {
  const { store, seenHref } = fakeWindow('https://dairsharaf.com/?fbclid=F1#/shop?search=%D8%AF%D9%81%D8%AA%D8%B1&category=Stationery');
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc7')).href);
  store.set('anta_cookie_consent_v1', 'accepted');
  T.loadTracking(); await settle(T);
  T.sendMetaEvent({ cmd: 'track', name: 'AddToCart', params: { content_ids: ['p-9'], value: 2, currency: 'JOD' } });
  assert.deepEqual(metaCalls(), [['PageView', null], ['AddToCart', 'p-9']]);
  assert.ok(seenHref.length >= 2);
  for (const h of seenHref) {
    assert.equal(h, 'https://dairsharaf.com/?fbclid=F1#/shop?category=Stationery', 'search removed, filter + fbclid kept');
  }
  assert.equal(window.location.href, 'https://dairsharaf.com/?fbclid=F1#/shop?search=%D8%AF%D9%81%D8%AA%D8%B1&category=Stationery', 'address put back');
  assert.deepEqual(window.history.state, { idx: 3 }, 'router state untouched');
});

test('calls made before fbevents.js has loaded wait, then run in order with a SAFE address (never the later page\'s private one)', async () => {
  const { store, seenHref, pixelLoaded } = fakeWindow('https://dairsharaf.com/#/shop?search=secret', { autoLoad: false });
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc8')).href);
  store.set('anta_cookie_consent_v1', 'accepted');
  T.loadTracking(); await settle(T);
  T.sendMetaEvent({ cmd: 'track', name: 'AddToCart', params: { content_ids: ['p-1'], value: 1, currency: 'JOD' } });
  assert.deepEqual(metaCalls(), [], 'nothing handed to the Pixel before it has loaded');
  window.location.href = 'https://dairsharaf.com/#/order-success/ORD-123-SECRET';
  pixelLoaded(); await settle(T);
  assert.deepEqual(metaCalls(), [['PageView', null], ['AddToCart', 'p-1']]);
  for (const h of seenHref) assert.ok(!/secret|ORD-123/i.test(h), h);
});

test('consent withdrawn: nothing more to GA or Meta (also nothing waiting), cookies deleted; consent again -> back on', async () => {
  const { store, flush } = fakeWindow('https://dairsharaf.com/#/product/p-1');
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc9')).href);
  store.set('anta_cookie_consent_v1', 'accepted');
  const gaCalls = () => (window.dataLayer || []).map((a) => Array.from(a));
  T.loadTracking(); await settle(T);
  const before = metaCalls().length;
  const fbqCalls = [];
  const realFbq = window.fbq;
  window.fbq = function () { fbqCalls.push(Array.from(arguments)); return realFbq.apply(this, arguments); };
  Object.assign(window.fbq, realFbq);
  document.cookie = '_ga=GA1.1.1; _ga_E4P313LDJ0=GS1; _fbp=fb.1.2; other=keep';
  const set = [];
  let jar = document.cookie;
  Object.defineProperty(document, 'cookie', { get: () => jar, set: (v) => { set.push(v); }, configurable: true });
  window.location.hostname = 'www.dairsharaf.com';
  store.set('anta_cookie_consent_v1', 'declined');
  assert.equal(T.revokeTracking(), true, 'scripts were loaded on this page: the banner reloads it');
  assert.equal(window['ga-disable-G-E4P313LDJ0'], true, 'GA switched off for the property');
  assert.ok(gaCalls().some((a) => a[0] === 'consent' && a[1] === 'update' && a[2].analytics_storage === 'denied'));
  assert.ok(fbqCalls.some((a) => a[0] === 'consent' && a[1] === 'revoke'));
  for (const n of ['_ga', '_ga_E4P313LDJ0', '_fbp']) {
    assert.ok(set.some((v) => v.startsWith(n + '=;') && /domain=\.dairsharaf\.com/.test(v)), n + ' deleted on .dairsharaf.com');
  }
  assert.ok(!set.some((v) => v.startsWith('other=')), 'other cookies kept');
  // after the withdrawal: no route PageView, no commerce event
  window.location.href = 'https://dairsharaf.com/#/product/p-2';
  T.trackRoute(); flush();
  assert.equal(T.sendMetaEvent({ cmd: 'track', name: 'AddToCart', params: { content_ids: ['p-2'], value: 1, currency: 'JOD' } }), 'dropped');
  assert.equal(metaCalls().length, before, 'nothing new to Meta');
  const gaPv = gaCalls().filter((a) => a[0] === 'event' && a[1] === 'page_view').length;
  // consent again on the same page -> GA flag off, consent granted, one PageView for this page
  store.set('anta_cookie_consent_v1', 'accepted');
  T.loadTracking(); await settle(T);
  assert.equal(window['ga-disable-G-E4P313LDJ0'], false);
  assert.ok(fbqCalls.some((a) => a[0] === 'consent' && a[1] === 'grant'));
  assert.equal(gaCalls().filter((a) => a[0] === 'event' && a[1] === 'page_view').length, gaPv + 1);
  assert.equal(metaCalls().length, before + 1);
});

test('a Pixel plugin that never loads (not settled in 15 s): calls on a search / private address are DROPPED, normal ones sent', async () => {
  const { store, seenHref, pixelLoaded, scripts } = fakeWindow('https://dairsharaf.com/#/shop?search=secretword', { autoLoad: false });
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc10')).href);
  store.set('anta_cookie_consent_v1', 'accepted');
  T.loadTracking();
  // fbevents.js loads, but the plugin it adds never finishes (no performance entry for it)
  pixelLoaded();
  scripts.push({ src: 'https://connect.facebook.net/signals/plugins/openbridge3.js' }); // added by fbevents, never finishes
  await new Promise((r) => setTimeout(r, 15_600));
  const before = metaCalls().length;
  assert.equal(before, 0, 'the PageView made on the search address was dropped, not sent');
  T.sendMetaEvent({ cmd: 'track', name: 'AddToCart', params: { content_ids: ['p-1'], value: 1, currency: 'JOD' } });
  assert.deepEqual(metaCalls(), [], 'nothing sent while the address holds search words');
  window.location.href = 'https://dairsharaf.com/#/product/p-2';
  T.sendMetaEvent({ cmd: 'track', name: 'AddToCart', params: { content_ids: ['p-2'], value: 1, currency: 'JOD' } });
  assert.deepEqual(metaCalls(), [['AddToCart', 'p-2']]);
  for (const h of seenHref) assert.ok(!h.includes('secretword'), h);
});
