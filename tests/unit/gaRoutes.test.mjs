// Google Analytics page views per route — ONLY after consent («موافق»), none before / on decline.
// A fake window/document records every gtag call and every script tag; nothing leaves the machine.
//   node --test tests/unit/gaRoutes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const timers = [];
const listeners = {};
const scripts = [];
const loc = { href: 'https://dairsharaf.com/?fbclid=AD1#/' };
globalThis.window = {
  location: loc,
  setTimeout: (fn) => { timers.push(fn); return timers.length; },
  addEventListener: (t, fn) => { (listeners[t] ||= []).push(fn); },
};
globalThis.document = {
  title: 'دير شرف',
  head: { appendChild: (el) => scripts.push(el.src) },
  createElement: () => ({}),
};
const flush = () => { while (timers.length) timers.shift()(); };
// bundled exactly like the production build (deployEnv.ts is fixed at build time: __DEPLOY_ENV__ = production)
const out = buildSync({ entryPoints: [fileURLToPath(new URL('../../src/services/tracking.ts', import.meta.url))], bundle: true, format: 'esm', platform: 'neutral', write: false, define: { __DEPLOY_ENV__: '"production"' } });
const file = join(mkdtempSync(join(tmpdir(), 'ga-routes-')), 'tracking.mjs');
writeFileSync(file, out.outputFiles[0].text);
const T = await import(pathToFileURL(file).href);
const gaEvents = () => (window.dataLayer || []).map((a) => Array.from(a)).filter((a) => a[0] === 'event' && a[1] === 'page_view');

test('before consent: route changes send NOTHING and load no script (also the state after «رفض»)', () => {
  loc.href = 'https://dairsharaf.com/?fbclid=AD1#/product/p-1';
  T.trackRoute(); flush();
  T.trackRoute(); flush();
  assert.equal(window.gtag, undefined);
  assert.equal(window.fbq, undefined);
  assert.equal(window.dataLayer, undefined);
  assert.deepEqual(scripts, []);
});

test('after «موافق»: one page view now, then one per new route; same route twice = once; private ids stripped', () => {
  loc.href = 'https://dairsharaf.com/?fbclid=AD1#/product/p-1';
  T.loadTracking();
  const cfg = window.dataLayer.map((a) => Array.from(a)).find((a) => a[0] === 'config');
  assert.deepEqual(cfg[2], { send_page_view: false }, 'GA’s automatic (first-page-only) view is off');
  assert.equal(scripts.some((s) => /googletagmanager/.test(s)), true);
  assert.equal(gaEvents().length, 1);
  assert.equal(gaEvents()[0][2].page_location, 'https://dairsharaf.com/product/p-1?fbclid=AD1');

  loc.href = 'https://dairsharaf.com/?fbclid=AD1#/cart'; T.trackRoute(); flush();
  loc.href = 'https://dairsharaf.com/?fbclid=AD1#/cart'; T.trackRoute(); flush();
  loc.href = 'https://dairsharaf.com/?fbclid=AD1#/checkout'; T.trackRoute(); flush();
  loc.href = 'https://dairsharaf.com/?fbclid=AD1#/order-success/ORD-AB12CD-EF34GH'; T.trackRoute(); flush();
  const paths = gaEvents().map((e) => e[2].page_path);
  assert.deepEqual(paths, ['/product/p-1', '/cart', '/checkout', '/order-success']);
  assert.equal(JSON.stringify(gaEvents()).includes('ORD-'), false);

  T.loadTracking(); // a second accept: nothing doubles
  assert.equal(window.dataLayer.filter((a) => a[0] === 'config').length, 1);
});
