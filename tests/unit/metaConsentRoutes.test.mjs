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

function fakeWindow(href) {
  const store = new Map(); const timers = [];
  globalThis.window = {
    location: { href },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
  };
  globalThis.document = { title: 't', head: { appendChild: () => {} }, createElement: () => ({}) };
  return { store, flush: () => { while (timers.length) timers.shift()(); } };
}
const metaCalls = () => (window.fbq?.queue || []).map((a) => Array.from(a)).filter((a) => a[0] === 'track' || a[0] === 'trackCustom').map((a) => [a[1], a[2]?.content_ids?.[0] ?? null]);

test('no choice yet on a product page -> nothing sent; «موافق» -> PageView then the kept ViewContent (once)', async () => {
  const { store } = fakeWindow('https://dairsharaf.com/?fbclid=X#/product/p-1');
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc1')).href);
  assert.equal(T.sendMetaEvent({ cmd: 'track', name: 'ViewContent', params: { content_ids: ['p-1'], value: 19, currency: 'JOD' } }), 'dropped');
  assert.equal(window.fbq, undefined, 'no Pixel before consent');
  store.set('anta_cookie_consent_v1', 'accepted');
  T.loadTracking();
  assert.deepEqual(metaCalls(), [['PageView', null], ['ViewContent', 'p-1']]);
  assert.equal(window.fbq.disablePushState, true, 'automatic PageView on address changes is off');
  T.loadTracking();
  assert.deepEqual(metaCalls(), [['PageView', null], ['ViewContent', 'p-1']], 'a second accept repeats nothing');
});

test('accepted after moving to another page -> the old product view is NOT sent', async () => {
  const { store } = fakeWindow('https://dairsharaf.com/#/product/p-2');
  const T = await import(pathToFileURL(bundle('tracking.ts', 'mc2')).href);
  T.sendMetaEvent({ cmd: 'track', name: 'ViewContent', params: { content_ids: ['p-2'] } });
  window.location.href = 'https://dairsharaf.com/#/cart';
  store.set('anta_cookie_consent_v1', 'accepted');
  T.loadTracking();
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
  T.loadTracking();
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
