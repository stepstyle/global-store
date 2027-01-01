// Conversion fixes after the December ad (audit-2026-12-09): ad arrival, campaign products, GA page address, and the
// source rules that keep the buy path calm (wheel, buy bar, cookie bar, optional e-mail, deferred assistant).
// No network, no browser.   node --test tests/unit/conversionFixes.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const A = await import('../../src/services/adVisit.ts');
const C = await import('../../src/config/campaign.ts');
const G = await import('../../src/services/gaPage.ts');
const src = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const kv = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
beforeEach(() => A.__resetAdVisitMemory());

// ---------- ad arrival ----------
test('ad arrival: Meta / Google / TikTok click ids and utm tags, in the query or after the #route', () => {
  for (const href of [
    'https://dairsharaf.com/?fbclid=IwAR0abc',
    'https://dairsharaf.com/?utm_source=facebook&utm_medium=paid',
    'https://dairsharaf.com/#/product/p-1?fbclid=x',
    'https://dairsharaf.com/?gclid=1#/campaign',
    'https://dairsharaf.com/?ttclid=9',
    'https://dairsharaf.com/?gbraid=a', 'https://dairsharaf.com/?wbraid=b', 'https://dairsharaf.com/?utm_campaign=dec',
  ]) assert.equal(A.isAdLanding(href), true, href);
  for (const href of ['https://dairsharaf.com/', 'https://dairsharaf.com/#/shop?q=lego', 'https://dairsharaf.com/?fbclid=', 'https://dairsharaf.com/?ref=x', 'not a url', ''])
    assert.equal(A.isAdLanding(href), false, href);
});

test('ad arrival is remembered for the tab: later pages without the tag keep it; a normal tab is not an ad visit', () => {
  const s = kv();
  assert.equal(A.rememberAdVisit('https://dairsharaf.com/?fbclid=abc', s), true);
  assert.equal(s.m.get(A.AD_VISIT_KEY), '1', 'only the value "1" is stored');
  A.__resetAdVisitMemory();
  assert.equal(A.rememberAdVisit('https://dairsharaf.com/#/product/p-1', s), true, 'same tab, next page');
  A.__resetAdVisitMemory();
  assert.equal(A.rememberAdVisit('https://dairsharaf.com/#/product/p-1', kv()), false, 'a new tab without a tag');
});

test('ad arrival with storage refused (private mode / in-app browser): still true for this page load, never throws', () => {
  const bad = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(A.rememberAdVisit('https://dairsharaf.com/?fbclid=1', bad), true);
  assert.equal(A.isAdVisit(), true);
  A.__resetAdVisitMemory();
  assert.equal(A.rememberAdVisit('https://dairsharaf.com/', null), false);
  assert.equal(A.isAdVisit(), false);
});

// ---------- campaign ----------
test('campaign: exactly the 10 ad products, unique ids, in the ad order', () => {
  assert.equal(C.CAMPAIGN.productIds.length, 10);
  assert.equal(new Set(C.CAMPAIGN.productIds).size, 10);
  for (const id of C.CAMPAIGN.productIds) assert.match(id, /^p-\d{13}-\d+$/);
  assert.equal(C.CAMPAIGN_PATH, '/campaign');
});

test('campaignProducts: ad order, missing / removed products skipped, bad catalogue = empty', () => {
  const cat = [{ id: 'b', n: 2 }, { id: 'x', n: 0 }, { id: 'a', n: 1 }];
  assert.deepEqual(C.campaignProducts(cat, ['a', 'gone', 'b']).map((p) => p.n), [1, 2]);
  assert.deepEqual(C.campaignProducts(null, ['a']), []);
  assert.deepEqual(C.campaignProducts(undefined), []);
  assert.deepEqual(C.campaignProducts(cat, []), []);
});

// ---------- GA page address ----------
test('gaPageView: each #/route is its own page; the landing utm/fbclid query is kept; the route query is dropped', () => {
  assert.deepEqual(G.gaPageView('https://dairsharaf.com/?utm_source=fb&fbclid=1#/product/p-1', 'لعبة'), {
    page_location: 'https://dairsharaf.com/product/p-1?utm_source=fb&fbclid=1', page_path: '/product/p-1', page_title: 'لعبة' });
  assert.equal(G.gaPageView('https://dairsharaf.com/').page_path, '/');
  assert.equal(G.gaPageView('https://dairsharaf.com/#/').page_path, '/');
  assert.equal(G.gaPageView('https://dairsharaf.com/#/shop?q=اسم+طفل&cat=1').page_location, 'https://dairsharaf.com/shop', 'typed search words never sent');
  assert.equal(G.gaPageView('https://dairsharaf.com/#/campaign/').page_path, '/campaign');
  assert.equal(G.gaPageView('nope'), null);
  assert.equal(G.gaPageView('https://dairsharaf.com/', 'x'.repeat(300)).page_title.length, 120);
});

test('gaPageView: private pages never carry an order number / review link / tracking id', () => {
  const cases = {
    '#/order-success/ORD-AB12CD-EF34GH': '/order-success',
    '#/review/ORD-1/tok123': '/review',
    '#/tracking?code=ORD-1&phone=0790000000': '/tracking',
    '#/my-orders/ORD-1': '/my-orders',
    '#/account/orders': '/account',
    '#/admin/orders/ORD-1': '/admin',
    '#/login?next=/checkout': '/login',
  };
  for (const [h, want] of Object.entries(cases)) {
    const pv = G.gaPageView(`https://dairsharaf.com/${h}`);
    assert.equal(pv.page_path, want, h);
    assert.doesNotMatch(pv.page_location, /ORD-|tok|079|code=|phone=/, h);
  }
});

// ---------- source rules (the components need a browser; these lock the decisions in) ----------
test('wheel: the popup never opens by itself for an ad visitor; the button, prizes and timings are untouched', () => {
  const w = src('src/components/wheel/WheelPopup.tsx');
  assert.match(w, /const fromAd = useMemo\(\(\) => isAdVisit\(\), \[\]\);/);
  assert.match(w, /if \(!available \|\| !pub \|\| open \|\| quiet \|\| fromAd\) return undefined;/);
  assert.match(w, /data-testid="wheel-fab"/, 'the floating button stays');
  assert.doesNotMatch(w, /fromAd[^\n]*FAB_HIDDEN|FAB_HIDDEN[^\n]*fromAd/, 'the button is shown on the same pages as for everyone');
  const app = src('src/App.tsx');
  assert.match(app, /\nif \(typeof window !== 'undefined'\) rememberAdVisit\(\);\n/, 'remembered at start-up, before the router moves');
});

test('product page: a fixed buy bar (price + «أضف للسلة») on phones; the cookie bar and assistant sit above it', () => {
  const p = src('src/pages/ProductDetails.tsx');
  for (const id of ['product-buy-bar', 'product-buy-bar-price', 'product-buy-bar-add']) assert.match(p, new RegExp(`data-testid="${id}"`));
  assert.match(p, /أضف للسلة/);
  assert.match(p, /addToCartWithQty\(product, qty\)/, 'the same add-to-cart as the page button (same stock checks)');
  assert.match(p, /\{!isCartOpen && !showNotifyModal && <MobileBuyBar/, 'never over the cart drawer (its checkout button) or the notify dialog');
  assert.match(p, /lg:hidden fixed inset-x-0 bottom-0 z-\[45\]/, 'below every dialog layer (drawer 60, quick view 70, dialogs 50)');
  const css = src('src/index.css');
  // the first cookie ask is IN the page (never floats); reopened from the footer it docks ABOVE the buy bar
  const block = css.slice(css.indexOf('@media (max-width: 1023.98px) {'));
  assert.match(block, /html\[data-product-bar\] \[data-testid="cookie-bar"\]\[data-placement="docked"\] \{ bottom: 4\.75rem; \}/);
  assert.match(block, /html\[data-product-bar\] \[data-testid="assistant-open"\] \{ bottom: 5\.5rem; \}/, 'assistant above the buy bar');
  const cb = src('src/components/CookieBanner.tsx');
  assert.match(cb, /: 'relative z-\[40\] px-3 pt-3 pointer-events-none md:px-6 lg:mx-auto lg:max-w-3xl',/, 'first ask: in the page on every screen');
  assert.match(cb, /data-placement=\{reopened \? 'docked' : 'in-page'\}/);
  // the buy bar hides while the page's own options / quantity / «أضف للسلة» are on screen (never over the colours)
  assert.match(p, /away=\{buySectionOnScreen\}/);
});

test('cookie bar: asked at once, same two choices; tracking still loads ONLY on «موافق»', () => {
  const c = src('src/components/CookieBanner.tsx');
  // asked at once: part of the FIRST render when no choice is saved (never inserted later = no layout shift)
  assert.match(c, /useState\(\(\) => \{ const c = safeStorage\.get\(COOKIE_KEY\); return c !== 'accepted' && c !== 'declined'; \}\)/);
  assert.doesNotMatch(c, /setShow\(true\), 0\)/);
  assert.match(c, /data-testid="cookie-bar"/);
  assert.match(c, /if \(choice === 'accepted'\) loadTracking\(\);/);
  assert.equal((c.match(/loadTracking\(\)/g) || []).length >= 1, true);
});

test('checkout: e-mail optional for guests (still validated when typed); nothing else of step 1 relaxed', () => {
  const k = src('src/pages/Checkout.tsx');
  assert.doesNotMatch(k, /البريد الإلكتروني مطلوب للضيوف|Email is required for guests/);
  assert.match(k, /if \(currentEmail && \(!emailRegex\.test\(currentEmail\)/, 'a typed address must still be valid');
  assert.match(k, /data-testid="email-optional"/);
});

test('speed: the assistant and the account page are no longer in the start-up script', () => {
  const app = src('src/App.tsx');
  assert.doesNotMatch(app, /^import ShopAssistant from/m);
  assert.doesNotMatch(app, /^import Account from/m);
  assert.match(app, /const ShopAssistant = React\.lazy\(\(\) => import\('\.\/components\/ShopAssistant'\)\);/);
  assert.match(app, /\{assistantReady && <Suspense fallback=\{null\}><ShopAssistant \/><\/Suspense>\}/);
  assert.match(app, /<Route path="\/campaign" element=\{<Campaign \/>\} \/>/);
});

test('speed: home category photos are small WebP files (each under 40 KB) that exist', () => {
  const home = src('src/pages/Home.tsx');
  const files = [...home.matchAll(/\/images\/categories\/([\w-]+\.webp)/g)].map((m) => m[1]);
  assert.equal(files.length >= 5, true, files.join());
  for (const f of new Set(files)) {
    const size = statSync(new URL(`../../public/images/categories/${f}`, import.meta.url)).size;
    assert.equal(size < 40 * 1024, true, `${f} ${size}`);
    const head = readFileSync(new URL(`../../public/images/categories/${f}`, import.meta.url)).subarray(0, 12).toString('latin1');
    assert.equal(head.slice(0, 4) + head.slice(8, 12), 'RIFFWEBP', f);
  }
});

test('speed: the product photo is a resized Cloudinary copy with a srcset, falling back to the original once', () => {
  const p = src('src/pages/ProductDetails.tsx');
  assert.match(p, /MAIN_WIDTHS = \[480, 720, 960, 1200\]/);
  assert.match(p, /cloudinaryTransform\(media\.url, 200, undefined, 'limit'\)/, 'thumbnails');
});
