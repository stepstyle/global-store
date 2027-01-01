// E2E_SUITE=store — LOCAL ONLY: offers & discounts, similar products, "complete your order" in the cart and checkout,
// on the REAL web app (Vite) + the REAL order Worker (on_delivery, approval off, price check ENFORCED) + emulators.
// A synthetic SHOWCASE catalogue (the site's own category pictures, made-up products and prices, marked synthetic) is
// seeded next to the standard fixtures. Phone (390x844) and desktop (1366x900); screenshots for a design review.
// E2E_CATALOG_FILE: seed THAT catalogue instead of the showcase (screenshots only; the checks adapt to the data).
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRODUCTS as FIXTURES } from '../fixtures.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SET_VAL = `const setVal = (el, v) => {
  if (!el) throw new Error('field not found');
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};`;
const STICKY = `document.querySelector('[data-testid=checkout-sticky-action]')`;
// the REQUIRED agreement box at step 3 is ticked by the customer (as a person would) before confirming; no-op elsewhere
const AGREE = "(() => { const b = document.querySelector('[data-testid=checkout-agreement-box]'); if (b && !b.checked) b.click(); return true; })();";
const OUTCOME = `(location.hash.startsWith('#/order-success/') ? 'success' : (document.querySelector('[data-testid=submit-result]')?.dataset.status || ''))`;
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844, mobile: true, dpr: 2 },
  { name: 'desktop', width: 1366, height: 900, mobile: false, dpr: 1 },
];
const img = (n) => `/images/categories/${n}.png`;
const day = (n) => new Date(Date.UTC(2026, 10, 1 + n)).toISOString();
// synthetic showcase catalogue (local emulator only)
export const SHOWCASE = {
  'sc-notebook': { name: 'دفتر جامعي 100 ورقة', nameEn: 'College notebook 100 sheets', category: 'Stationery', subCategory: 'notebooks', price: 1.5, originalPrice: 2, stock: 40, image: img('notebooks'), createdAt: day(1) },
  'sc-pens': { name: 'طقم أقلام حبر جاف 10 ألوان', nameEn: 'Ballpoint pens, 10 colours', category: 'Stationery', subCategory: 'pens-ballpoint,colors-markers', price: 0.75, stock: 100, image: img('pens'), createdAt: day(2) },
  'sc-colors': { name: 'ألوان خشبية 24 لون', nameEn: 'Coloured pencils 24', category: 'Stationery', subCategory: 'colors-markers,pencils', price: 3, originalPrice: 4, stock: 25, image: img('colors'), createdAt: day(3) },
  'sc-geometry': { name: 'علبة أدوات هندسة', nameEn: 'Geometry set', category: 'Stationery', subCategory: 'geometry-rulers', price: 2.25, stock: 30, image: img('geometry'), createdAt: day(4) },
  'sc-bag': { name: 'حقيبة مدرسية ظهر', nameEn: 'School backpack', category: 'Stationery', subCategory: 'school-bags', price: 18, originalPrice: 24, stock: 8, image: img('bags'), createdAt: day(5) },
  'sc-bundle': { name: 'بكج العودة للمدارس', nameEn: 'Back-to-school bundle', category: 'Stationery', subCategory: 'school-bags,notebooks,pens-ballpoint', price: 9, originalPrice: 12, stock: 12, image: img('bundles'), createdAt: day(6) },
  'sc-blocks': { name: 'مكعبات تركيب 120 قطعة', nameEn: 'Building blocks 120 pcs', category: 'Games', subCategory: 'all-toys,building-blocks,boys-toys', price: 11, originalPrice: 15, stock: 6, image: img('blocks'), createdAt: day(7) },
  'sc-montessori': { name: 'لوحة منتسوري خشبية', nameEn: 'Wooden Montessori board', category: 'Games', subCategory: 'all-toys,montessori', price: 14, stock: 5, image: img('montessori'), createdAt: day(8) },
  'sc-group': { name: 'لعبة جماعية للعائلة', nameEn: 'Family group game', category: 'Games', subCategory: 'all-toys,group-games', price: 8, originalPrice: 10, stock: 9, image: img('group'), createdAt: day(9) },
  'sc-girls': { name: 'مطبخ ألعاب للبنات', nameEn: 'Toy kitchen', category: 'Games', subCategory: 'all-toys,girls-toys', price: 12, originalPrice: 16, stock: 0, image: img('girls'), createdAt: day(10) },
  'sc-boys': { name: 'سيارة تركيب للأولاد', nameEn: 'Build-a-car kit', category: 'Games', subCategory: 'all-toys,boys-toys,building-blocks', price: 10, stock: 7, image: img('boys'), createdAt: day(11) },
  'sc-playmat': {
    name: 'فرشة لعب للأطفال', nameEn: 'Baby play mat', category: 'Games', subCategory: 'all-toys,baby-toys', price: 16, stock: 0, image: img('playmats'), createdAt: day(12),
    variants: [
      { id: 'pm-blue', label: 'أزرق', type: 'color', price: 16, originalPrice: 20, stock: 4, colorCode: '#3b82f6' },
      { id: 'pm-pink', label: 'زهري', type: 'color', price: 18, stock: 3, colorCode: '#ec4899' },
    ],
  },
  'sc-bike': { name: 'بسكليت أطفال 16 إنش', nameEn: 'Kids bike 16"', category: 'BabyGear', subCategory: 'bicycles', price: 45, originalPrice: 55, stock: 3, image: img('bicycles'), createdAt: day(13) },
  'sc-scooter': { name: 'سكوتر ثلاث عجلات', nameEn: 'Three-wheel scooter', category: 'BabyGear', subCategory: 'scooters', price: 25, stock: 4, image: img('scooters'), createdAt: day(14) },
  'sc-car': { name: 'سيارة ركوب كهربائية', nameEn: 'Electric ride-on car', category: 'BabyGear', subCategory: 'ride-on-cars', price: 85, stock: 2, image: img('cars'), createdAt: day(15) },
  'sc-stroller': { name: 'عربة أطفال قابلة للطي', nameEn: 'Foldable stroller', category: 'BabyGear', subCategory: 'strollers,walkers', price: 60, originalPrice: 75, stock: 2, image: img('strollers'), createdAt: day(16) },
  'sc-giftbox': { name: 'صندوق هدية مزيّن', nameEn: 'Decorated gift box', category: 'Gifts', subCategory: 'gift-boxes', price: 4, originalPrice: 5, stock: 20, image: img('gift-boxes'), createdAt: day(17) },
  'sc-wrap': { name: 'ورق تغليف هدايا', nameEn: 'Gift wrapping paper', category: 'Gifts', subCategory: 'gift-boxes,wrapping', price: 0.5, stock: 60, image: img('wrap'), createdAt: day(18) },
  'sc-party': { name: 'طقم زينة حفلات', nameEn: 'Party decoration set', category: 'Gifts', subCategory: 'party', price: 3, stock: 15, image: img('party'), createdAt: day(19) },
};

/** the same "real discount" rule as the site (independent copy: the test must not borrow the code it checks) */
const money = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v * 1000) / 1000 : null);
function expectedOffer(p) {
  const vs = Array.isArray(p.variants) ? p.variants.filter((v) => money(v.price) !== null) : [];
  let price; let orig;
  if (vs.length) {
    const inStock = vs.filter((v) => Number(v.stock) > 0);
    if (!inStock.length) return null;
    const best = inStock.reduce((a, b) => (a.price <= b.price ? a : b));
    price = money(best.price); orig = money(best.originalPrice) ?? (price === money(p.price) ? money(p.originalPrice) : null);
  } else {
    if (!(Number(p.stock) > 0)) return null;
    price = money(p.price); orig = money(p.originalPrice);
  }
  if (price === null || orig === null || orig <= price) return null;
  const percent = Math.round((1 - price / orig) * 100);
  return percent >= 1 && percent <= 95 ? { percent, save: Math.round((orig - price) * 1000) / 1000 } : null;
}

export function storeCatalogue() {
  if (process.env.E2E_CATALOG_FILE) {
    const list = JSON.parse(readFileSync(process.env.E2E_CATALOG_FILE, 'utf8'));
    return Object.fromEntries(list.map((p) => [p.id, (({ id, ...rest }) => rest)(p)]));
  }
  return SHOWCASE;
}

export async function runStoreScenarios(ctx) {
  const shots = ctx.shotsDir;
  mkdirSync(shots, { recursive: true });
  const results = [];
  const record = (id, name, ok, detail = '') => {
    results.push({ id, name, ok, ...(ok ? {} : { error: detail }) });
    console.log(`${ok ? '✔' : '✖'} ${id} ${name}${ok ? '' : `\n    ${detail}`}`);
  };
  const check = async (id, name, fn) => {
    try { const d = await fn(); record(id, name, true, d); } catch (e) { record(id, name, false, String(e?.message || e).split('\n')[0]); }
  };
  const must = (c, msg) => { if (!c) throw new Error(msg); };
  const shot = async (t, name, full = false) => {
    await sleep(600);
    const r = await t.send('Page.captureScreenshot', { format: 'jpeg', quality: 72, captureBeyondViewport: full });
    writeFileSync(join(shots, `${name}.jpg`), Buffer.from(r.data, 'base64'));
  };
  // what the site shows = the standard fixtures + the seeded catalogue (expectations computed over both)
  const catalogue = { ...FIXTURES, ...storeCatalogue() };
  const ids = Object.keys(catalogue);
  const offersExpected = ids.map((id) => ({ id, o: expectedOffer(catalogue[id]) })).filter((x) => x.o);
  const firstOffer = offersExpected.sort((a, b) => b.o.percent - a.o.percent)[0];
  const plainId = ids.find((id) => !expectedOffer(catalogue[id]) && Number(catalogue[id].stock) > 0 && !catalogue[id].variants?.length);
  const simpleOfferId = offersExpected.find((x) => !catalogue[x.id].variants?.length)?.id;
  const overflow = `Math.max(0, Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth)`;
  const errs = `(window.__stErrs || []).slice(0, 4)`;

  // ---------------------------------------------------------------- SHOP_LINKS=1: direct links to a shop page (needs a catalogue of several pages)
  // A direct link (#/shop?page=N, with or without a category / search) must show exactly the products the visitor reaches
  // with the shop's own «next» button, keep the filter in the address, survive a reload, and «next» / «previous» /
  // browser back must still work from there. Out-of-range pages still go to the last page.
  if (process.env.SHOP_LINKS) {
    const t = await ctx.openTab();
    const IDS = `JSON.stringify([...document.querySelectorAll('[data-product-id]')].map((e) => e.dataset.productId))`;
    const hashQ = `(() => { const q = new URLSearchParams(location.hash.split('?')[1] || ''); return JSON.stringify(Object.fromEntries(q)); })()`;
    const btn = (n) => `document.querySelector('button[aria-label="${n} Page"]')`;
    const open = async (q) => {
      await t.navigate(`${ctx.base}/?r=${Date.now()}#/shop${q ? `?${q}` : ''}`);
      await t.waitFor(`document.readyState === 'complete' && document.querySelectorAll('[data-product-id]').length > 0`, 40_000, `shop ${q}`);
      await sleep(1500); // debounced search + any correction of the page number would have happened by now
    };
    const stepTo = async (name, want) => {
      const before = await t.evaluate(IDS);
      await t.evaluate(`${btn(name)}.click(); true`);
      await t.waitFor(`new URLSearchParams(location.hash.split('?')[1] || '').get('page') === ${want <= 1 ? 'null' : `'${want}'`} && ${IDS} !== ${JSON.stringify(before)}`, 15_000, `${name} -> page ${want}`);
      await sleep(400);
    };
    try {
      await t.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__stErrs = []; addEventListener('error', (e) => window.__stErrs.push(String(e.message).slice(0, 160))); localStorage.setItem('language', 'ar'); localStorage.setItem('anta_cookie_consent_v1', 'declined'); localStorage.setItem('anta_wheel_popup_seen_v1', '1');` });
      const CASES = [['', 3, 'all products'], ['category=Games', 3, 'category Games'], ['category=Games', 4, 'category Games, last page'], ['category=Stationery', 2, 'category Stationery'], ['search=%D9%84%D9%84%D8%A3%D8%B7%D9%81%D8%A7%D9%84', 2, 'search «للأطفال»']];
      for (const [q, n, label] of CASES) {
        await check(`SL-${label.replace(/[^A-Za-z0-9]+/g, '-')}-p${n}`, `direct link to page ${n} (${label}): same products as «next», filter kept, reload, next / previous / back work`, async () => {
          // reference: page 1, then the shop's own «next» button n-1 times
          await open(q);
          for (let k = 2; k <= n; k++) await stepTo('Next', k);
          const want = await t.evaluate(IDS);
          // the direct link
          await open(`${q ? `${q}&` : ''}page=${n}`);
          const got = await t.evaluate(IDS); const params = JSON.parse(await t.evaluate(hashQ));
          must(params.page === String(n), `the address was changed to ${JSON.stringify(params)}`);
          for (const [k, v] of new URLSearchParams(q)) must(params[k] === v, `filter ${k} lost: ${JSON.stringify(params)}`);
          must(got === want, `different products: direct ${got.slice(0, 120)} vs next ${want.slice(0, 120)}`);
          // reload on that page
          await t.send('Page.reload', { ignoreCache: false });
          await t.waitFor(`document.readyState === 'complete' && document.querySelectorAll('[data-product-id]').length > 0`, 40_000, 'reload');
          await sleep(1500);
          must(await t.evaluate(IDS) === want, 'reload showed other products');
          must(JSON.parse(await t.evaluate(hashQ)).page === String(n), 'reload changed the page');
          // previous, then next, then the browser's back button
          await stepTo('Previous', n - 1);
          for (const [k, v] of new URLSearchParams(q)) must(JSON.parse(await t.evaluate(hashQ))[k] === v, `filter ${k} lost after «previous»`);
          await stepTo('Next', n);
          must(await t.evaluate(IDS) === want, '«next» did not come back to the same products');
          await t.evaluate('history.back(); true');
          await t.waitFor(`new URLSearchParams(location.hash.split('?')[1] || '').get('page') === ${n - 1 <= 1 ? 'null' : `'${n - 1}'`}`, 15_000, 'back');
          const errors = JSON.parse(await t.evaluate(`JSON.stringify(${errs})`));
          must(!errors.length, `page errors: ${errors.join(' | ')}`);
          await shot(t, `shop-links-${label.replace(/[^A-Za-z0-9]+/g, '-')}-p${n}`);
          return `${JSON.parse(want).length} products on page ${n}`;
        });
      }
      await check('SL-out-of-range', 'a link past the last page (page=99) goes to the last page, and category Games page=99 to its last page', async () => {
        await open('page=99');
        const last = JSON.parse(await t.evaluate(hashQ)).page;
        must(last && Number(last) > 1 && Number(last) < 99, `page=99 became ${last}`);
        await open('category=Games&page=99');
        const p = JSON.parse(await t.evaluate(hashQ));
        must(p.category === 'Games' && Number(p.page) > 1 && Number(p.page) < 99, `Games page=99 became ${JSON.stringify(p)}`);
        return `all -> ${last}, Games -> ${p.page}`;
      });
    } finally { await t.close?.(); }
    return results;
  }

  // ---------------------------------------------------------------- CARDS_AUDIT=<tag>: EVERY product card (all shop pages) + real finger tests
  // 390 px phone: every card of the seeded catalogue is opened page by page, all photos loaded, then checked one by one
  // (photo loaded, nothing on the photo, badge / heart in the top strip, price + buy button inside the card, same height
  // as its row neighbour, product share of the photo); a picture of every 4 rows for the visual review. Then real touch
  // gestures (Chrome's own finger synthesis): a sideways swipe on a photo changes the photo and never opens the product;
  // a tap opens it; an up/down swipe that starts on a photo scrolls the page.
  if (process.env.CARDS_AUDIT) {
    const tagA = process.env.CARDS_AUDIT;
    const mine = new Set(Object.keys(storeCatalogue()));
    const out = { cards: [], problems: [], touch: {} };
    const CHECK = `(async () => {
      const share = (img) => new Promise((res) => { const im = new Image(); im.crossOrigin = 'anonymous';
        im.onload = () => { try { const c = document.createElement('canvas'); c.width = 160; c.height = 160; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 160, 160); g.drawImage(im, 0, 0, 160, 160);
          const d = g.getImageData(0, 0, 160, 160).data; let x0 = 160, x1 = -1, y0 = 160, y1 = -1;
          for (let y = 0; y < 160; y++) for (let x = 0; x < 160; x++) { const k = (y * 160 + x) * 4; if (765 - d[k] - d[k + 1] - d[k + 2] > 45) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
          res(x1 < 0 ? 0 : Math.max(x1 - x0 + 1, y1 - y0 + 1) / 160); } catch { res(null); } };
        im.onerror = () => res(null); im.src = img.currentSrc || img.src; });
      const inter = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)) > 1;
      const rows = []; const out = [];
      for (const c of document.querySelectorAll('[data-product-id]')) {
        const r = c.getBoundingClientRect(); const media = c.querySelector('[data-testid=card-media]'); const mr = media?.getBoundingClientRect();
        const img = media?.querySelector('img'); const top = c.querySelector('[data-testid=card-top]');
        const p = [];
        if (!media || !mr) p.push('no photo area');
        else {
          if (Math.abs(mr.width - mr.height) > 2) p.push('photo not square ' + Math.round(mr.width) + 'x' + Math.round(mr.height));
          if (!img) p.push('no photo'); else if (!(img.complete && img.naturalWidth > 0)) p.push('photo not loaded'); else if (img.parentElement?.querySelector('[data-img-placeholder]') || getComputedStyle(img).opacity === '0') p.push('photo loaded but HIDDEN (placeholder / invisible)');
          for (const s of ['card-sale-badge', 'card-wishlist', 'card-soldout']) { const e = c.querySelector('[data-testid=' + s + ']'); if (e && inter(e.getBoundingClientRect(), mr)) p.push(s + ' on the photo'); }
          for (const b of c.querySelectorAll('button, a')) { if (media.contains(b) || b === media) continue; const br = b.getBoundingClientRect(); if (br.width && inter(br, mr)) p.push('control on the photo: ' + (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 20)); }
        }
        const price = c.querySelector('[data-testid=card-price]'); const buy = [...c.querySelectorAll('button')].find((b) => /أضف للسلة|اختر|غير متوفر|Add to cart|Select|Out of stock/.test(b.getAttribute('aria-label') || ''));
        for (const [n, e] of [['price', price], ['buy button', buy], ['top strip', top]]) { if (!e) { p.push('no ' + n); continue; } const er = e.getBoundingClientRect(); if (er.left < r.left - 1 || er.right > r.right + 1 || er.bottom > r.bottom + 1) p.push(n + ' outside the card'); }
        const title = c.querySelector('h3'); if (title && title.scrollWidth > title.clientWidth + 2) p.push('title overflows');
        const sh = img && img.complete ? await share(img) : null;
        out.push({ id: c.dataset.productId, w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top + scrollY), photo: mr ? Math.round(mr.width) : 0, share: sh == null ? null : +sh.toFixed(2), slides: c.querySelectorAll('[data-slide]').length || (img ? 1 : 0), badge: !!c.querySelector('[data-testid=card-sale-badge]'), qty: !!c.querySelector('[data-testid=card-qty]'), problems: p });
      }
      // the same height as the card next to it (same row)
      const byRow = new Map(); for (const x of out) { const k = x.top; byRow.set(k, [...(byRow.get(k) || []), x]); }
      for (const row of byRow.values()) { const hs = row.map((x) => x.h); if (Math.max(...hs) - Math.min(...hs) > 2) for (const x of row) x.problems.push('row heights ' + hs.join('/')); }
      return { cards: out, overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth), errors: (window.__stErrs || []).slice(0, 3) };
    })()`;
    const t = await ctx.openTab();
    try {
      await t.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
      await t.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }).catch(() => {});
      await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__stErrs = []; addEventListener('error', (e) => window.__stErrs.push(String(e.message).slice(0, 160))); localStorage.setItem('language', 'ar'); localStorage.setItem('anta_cookie_consent_v1', 'declined'); localStorage.setItem('anta_wheel_popup_seen_v1', '1');` });
      let page = 1; let pictures = 0;
      for (; page <= 20; page++) {
        if (page === 1) {
          await t.navigate(`${ctx.base}/?r=${Date.now()}#/shop`);
          await t.waitFor(`document.readyState === 'complete' && document.querySelectorAll('[data-product-id]').length > 0`, 40_000, 'shop page 1');
        } else {
          // the shop's own next-page button (as a visitor does)
          const first = await t.evaluate(`document.querySelector('[data-product-id]')?.dataset.productId`);
          if (await t.evaluate(`!!document.querySelector('button[aria-label="Next Page"]')?.disabled || !document.querySelector('button[aria-label="Next Page"]')`)) break;
          await t.evaluate(`document.querySelector('button[aria-label="Next Page"]').click(); true`);
          await t.waitFor(`document.querySelector('[data-product-id]')?.dataset.productId !== ${JSON.stringify(first)}`, 20_000, `shop page ${page}`);
          await t.evaluate('scrollTo(0, 0); true');
        }
        await sleep(1200);
        // down the whole page (lazy photos), then every first photo loaded
        const H = await t.evaluate(`document.documentElement.scrollHeight`);
        for (let y = 0; y < H; y += 600) { await t.evaluate(`scrollTo(0, ${y}); true`); await sleep(250); }
        await t.waitFor(`[...document.querySelectorAll('[data-testid=card-media] img')].every((i) => i.complete && i.naturalWidth > 0)`, 60_000, `photos of page ${page}`).catch(() => {});
        await sleep(800);
        const r = await t.evaluate(CHECK);
        const cards = r.cards.filter((c) => mine.has(c.id));
        out.cards.push(...cards.map((c) => ({ ...c, page })));
        for (const c of cards) for (const p of c.problems) out.problems.push(`${c.id}: ${p}`);
        if (r.overflow > 1) out.problems.push(`page ${page}: horizontal overflow ${r.overflow}`);
        for (const e of r.errors) out.problems.push(`page ${page}: error ${e}`);
        // a picture of every 4 rows of cards (8 cards), at the phone's real size
        const tops = [...new Set(r.cards.map((c) => c.top))].sort((a, b) => a - b);
        for (let i = 0; i < tops.length; i += 4) {
          const y0 = tops[i] - 6; const y1 = (tops[i + 4] ?? (Math.max(...r.cards.map((c) => c.top + c.h)) + 6)) - 4;
          // what the phone really paints: a taller phone screen (4 rows under the header), the rows scrolled under the header
          await t.send('Emulation.setDeviceMetricsOverride', { width: 390, height: Math.min(1700, y1 - y0 + 170), deviceScaleFactor: 2, mobile: true });
          await t.evaluate(`scrollTo(0, ${y0 - 160}); true`); await sleep(900);
          const s = await t.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
          await t.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
          writeFileSync(join(shots, `${tagA}-all-p${page}-${String(i / 4 + 1).padStart(2, '0')}.jpg`), Buffer.from(s.data, 'base64')); pictures++;
        }
        if (new Set(out.cards.map((c) => c.id)).size >= mine.size || !cards.length) break;
      }
      const seen = new Set(out.cards.map((c) => c.id));
      const missing = [...mine].filter((id) => !seen.has(id));
      const shares = out.cards.map((c) => c.share).filter((x) => x != null).sort((a, b) => a - b);
      const q = (f) => shares[Math.min(shares.length - 1, Math.floor(f * shares.length))];
      out.summary = { pages: page, cards: out.cards.length, catalogue: mine.size, missing, pictures, problems: out.problems.length, withBadge: out.cards.filter((c) => c.badge).length, withQty: out.cards.filter((c) => c.qty).length, multiPhoto: out.cards.filter((c) => c.slides > 1).length, share: { min: shares[0], p10: q(0.1), median: q(0.5), max: shares[shares.length - 1] }, heights: [...new Set(out.cards.map((c) => c.h))].sort((a, b) => a - b) };
      record(`CA-${tagA}-all`, `every product card (${mine.size}) on 390: photo loaded, nothing on the photo, controls inside the card, rows even`, missing.length === 0 && out.problems.length === 0, `missing ${missing.length}, problems: ${out.problems.slice(0, 12).join(' | ')}`);

      // ---- real finger gestures on a card with several photos
      for (const [vw, vh] of [[390, 844], [320, 700]]) {
        await t.send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 3, mobile: true });
        await t.navigate(`${ctx.base}/?r=${Date.now()}#/shop`);
        await t.waitFor(`!!document.querySelector('[data-testid=card-gallery]')`, 40_000, 'a card with several photos');
        await sleep(1500);
        const g = await t.evaluate(`(() => { const s = [...document.querySelectorAll('[data-testid=card-gallery]')].find((x) => x.querySelectorAll('[data-slide]').length >= 3) || document.querySelector('[data-testid=card-gallery]'); s.setAttribute('data-probe', '1'); s.scrollIntoView({ block: 'center' }); return true; })()`);
        await sleep(800);
        const at = await t.evaluate(`(() => { const s = document.querySelector('[data-probe]'); const b = s.getBoundingClientRect(); const c = s.closest('[data-product-id]');
          return { id: c.dataset.productId, x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2), w: Math.round(b.width), imgs: s.querySelectorAll('img').length, active: [...c.querySelectorAll('[data-testid=card-dots] span')].findIndex((d) => d.dataset.active), hash: location.hash, sy: Math.round(scrollY), slides: s.querySelectorAll('[data-slide]').length }; })()`);
        const state = `(() => { const c = document.querySelector('[data-product-id=${JSON.stringify(at.id)}]'); const s = c?.querySelector('[data-testid=card-gallery]'); const imgs = s ? [...s.querySelectorAll('img')] : [];
          return { hash: location.hash, active: c ? [...c.querySelectorAll('[data-testid=card-dots] span')].findIndex((d) => d.dataset.active) : -1, imgs: imgs.length, second: !!imgs[1] && imgs[1].complete && imgs[1].naturalWidth > 0, left: s ? Math.round(s.scrollLeft) : null, sy: Math.round(scrollY) }; })()`;
        // (this machine's test Chrome does not turn synthetic finger moves into scrolling — checked: touch events arrive,
        // nothing scrolls, in headless and windowed Chrome alike. So the swipe is reproduced as what it is for the page:
        // a finger DOWN on the photo (real touch event: the other photos start loading), then the browser's own sideways
        // scroll of the photo strip with its snap points — exactly what a swipe does — and the finger UP.)
        const touch = async (type) => t.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: at.x, y: at.y }] });
        const swipeTo = async (dir) => {
          await touch('touchStart');
          await t.evaluate(`(() => { const s = document.querySelector('[data-product-id=${JSON.stringify(at.id)}] [data-testid=card-gallery]'); if (!s) return false; const rtl = getComputedStyle(s).direction === 'rtl'; s.scrollBy({ left: (rtl ? -1 : 1) * ${'${dir}'} * s.clientWidth * 0.6, behavior: 'smooth' }); return true; })()`.replace('${dir}', String(dir)));
          // the finger moves sideways (a swipe, not a tap)
          for (let k = 1; k <= 6; k++) { await t.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x + dir * k * 18, y: at.y }] }); await sleep(30); }
          await sleep(300);
          await touch('touchEnd');
          await sleep(1300);
          return t.evaluate(state);
        };
        const swipes = [await swipeTo(1), await swipeTo(1)];
        const back = await swipeTo(-1);
        // an up/down move that starts on the photo: the photo strip cannot scroll up/down (it hands the move to the page)
        const vert = await t.evaluate(`(() => { const s = document.querySelector('[data-product-id=${JSON.stringify(at.id)}] [data-testid=card-gallery]'); if (!s) return { missing: true }; const cs = getComputedStyle(s); return { touchAction: cs.touchAction, overflowY: cs.overflowY, canScrollY: s.scrollHeight > s.clientHeight + 1 }; })()`);
        await shot(t, `${tagA}-touch-${vw}-after-swipes`);
        // a tap on the photo (a press and release, no move): opens the product
        const at2 = await t.evaluate(`(() => { const s = document.querySelector('[data-product-id=${JSON.stringify(at.id)}] [data-testid=card-gallery]'); s.scrollIntoView({ block: 'center' }); const b = s.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
        await sleep(600);
        await t.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at2.x, y: at2.y, button: 'left', clickCount: 1 });
        await t.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at2.x, y: at2.y, button: 'left', clickCount: 1 });
        await t.waitFor(`location.hash.startsWith('#/product/')`, 10_000, 'the tap opens the product').catch(() => {});
        const tap = await t.evaluate(`location.hash`);
        const res = { id: at.id, slides: at.slides, start: at, swipes, back, vert, tap };
        out.touch[vw] = res;
        const ok = swipes.every((s) => s.hash === at.hash) && swipes[0].active === 1 && swipes[0].second && swipes[1].active === 2 && back.active === 1 && back.hash === at.hash
          && !vert.canScrollY && vert.touchAction === 'auto' && tap === `#/product/${at.id}`;
        record(`CA-${tagA}-touch-${vw}`, `photos on a ${vw} phone: finger down + sideways strip scroll -> photo 2 then 3 (loaded on the first touch), the product never opens; back -> photo 2; the strip never scrolls up/down (the page does); a tap opens the product`, ok, JSON.stringify(res).slice(0, 900));
      }
    } finally { await t.close(); }
    writeFileSync(join(shots, `${tagA}-audit.json`), JSON.stringify(out, null, 1));
    console.log('[audit] summary', JSON.stringify(out.summary));
    console.log('[audit] touch', JSON.stringify(out.touch).slice(0, 3000));
    for (const p of out.problems.slice(0, 60)) console.log('[audit] problem', p);
    return results;
  }

  // ---------------------------------------------------------------- CARDS_PREVIEW=<tag>: product-card look (screenshots + measurements only)
  // Same pages, same products, same screen sizes for a before/after comparison. With E2E_CATALOG_FILE = a local copy of
  // the catalogue whose photos come through a local read-only proxy (the test browser reaches nothing but 127.0.0.1).
  if (process.env.CARDS_PREVIEW) {
    const tag0 = process.env.CARDS_PREVIEW;
    const PV = [
      { name: '320', width: 320, height: 700, dpr: 3, mobile: true },
      { name: '375', width: 375, height: 812, dpr: 3, mobile: true },
      { name: '390', width: 390, height: 844, dpr: 3, mobile: true },
      { name: '430', width: 430, height: 932, dpr: 3, mobile: true },
      { name: 'tablet', width: 820, height: 1180, dpr: 2, mobile: true },
      { name: 'desktop', width: 1366, height: 900, dpr: 1, mobile: false },
    ];
    const PRODUCT = process.env.CARDS_PREVIEW_PRODUCT || simpleOfferId;
    const MEASURE = `(async () => {
      const bbox = (src) => new Promise((res) => { const im = new Image(); im.crossOrigin = 'anonymous';
        im.onload = () => { try { const c = document.createElement('canvas'); const s = Math.min(1, 300 / Math.max(im.naturalWidth, im.naturalHeight)); c.width = Math.round(im.naturalWidth * s); c.height = Math.round(im.naturalHeight * s);
          const g = c.getContext('2d'); g.drawImage(im, 0, 0, c.width, c.height); const d = g.getImageData(0, 0, c.width, c.height).data; let x0 = c.width, x1 = -1, y0 = c.height, y1 = -1;
          for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) { const i = (y * c.width + x) * 4; if (d[i + 3] < 20) continue; if (d[i] > 238 && d[i + 1] > 238 && d[i + 2] > 238) continue; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
          res({ nw: im.naturalWidth, nh: im.naturalHeight, fx: x1 < 0 ? 0 : (x1 - x0 + 1) / c.width, fy: y1 < 0 ? 0 : (y1 - y0 + 1) / c.height }); } catch { res(null); } };
        im.onerror = () => res(null); im.src = src; });
      const cards = [...document.querySelectorAll('[data-product-id]')].filter((c) => c.querySelector('img')).slice(0, 6); const out = [];
      for (const c of cards) { const img = c.querySelector('img'); const cr = c.getBoundingClientRect(), ir = img.getBoundingClientRect(); const o = await bbox(img.currentSrc || img.src);
        let share = null, shareH = null; if (o) { const r = Math.min(ir.width / o.nw, ir.height / o.nh); share = +(o.nw * r * o.fx / cr.width).toFixed(2); shareH = +(o.nh * r * o.fy / ir.height).toFixed(2); }
        out.push({ id: c.dataset.productId, card: Math.round(cr.width) + 'x' + Math.round(cr.height), img: Math.round(ir.width) + 'x' + Math.round(ir.height), served: o ? o.nw + 'x' + o.nh : '?', t: ((img.currentSrc || img.src).split('/upload/')[1] || '').split('/')[0], need: Math.round(ir.width * devicePixelRatio), share, shareH }); }
      const imgs = performance.getEntriesByType('resource').filter((e) => e.initiatorType === 'img' && /9777/.test(e.name));
      return { cards: out, imgRequests: imgs.length, imgKB: Math.round(imgs.reduce((a, e) => a + (e.encodedBodySize || 0), 0) / 1024), overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth), errors: (window.__stErrs || []).slice(0, 3) };
    })()`;
    const report = {};
    for (const vp of PV) {
      const t = await ctx.openTab();
      try {
        await t.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.dpr, mobile: vp.mobile });
        if (vp.mobile) await t.send('Emulation.setTouchEmulationEnabled', { enabled: true }).catch(() => {});
        await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__stErrs = []; addEventListener('error', (e) => window.__stErrs.push(String(e.message).slice(0, 160))); localStorage.setItem('language', 'ar'); localStorage.setItem('anta_cookie_consent_v1', 'declined');` });
        const open = async (hash) => {
          await t.navigate(`${ctx.base}/?r=${Date.now()}#${hash}`);
          await t.waitFor(`document.readyState === 'complete' && document.querySelectorAll('[data-product-id] img, h1').length > 0`, 40_000, `${hash} rendered`);
          await sleep(1200);
        };
        // the store page: the first row of cards at the top of the screen, all its photos loaded
        await open('/shop');
        await t.waitFor(`document.querySelectorAll('[data-product-id] img').length >= 4`, 30_000, 'cards');
        await t.evaluate(`(() => { const c = document.querySelector('[data-product-id]'); scrollTo(0, c.getBoundingClientRect().top + scrollY - ${vp.mobile ? 76 : 120}); return true; })()`);
        await t.waitFor(`[...document.querySelectorAll('[data-product-id] img')].slice(0, 6).every((i) => i.complete && i.naturalWidth > 0)`, 30_000, 'first photos');
        await sleep(1500);
        report[vp.name] = await t.evaluate(MEASURE);
        await shot(t, `${tag0}-shop-${vp.name}`);
        // a card with several photos: swipe to the 2nd — only the 1st photo was downloaded before the swipe
        if (vp.name === '390') {
          report.swipe = await t.evaluate(`(async () => {
            const s = document.querySelector('[data-testid=card-gallery]'); if (!s) return null;
            const card = s.closest('[data-product-id]'); const before = s.querySelectorAll('img').length;
            const rtl = getComputedStyle(s).direction === 'rtl'; s.scrollTo({ left: (rtl ? -1 : 1) * s.clientWidth });
            await new Promise((r) => setTimeout(r, 2500));
            const imgs = [...s.querySelectorAll('img')]; const r2 = imgs[1]?.getBoundingClientRect(), r0 = s.getBoundingClientRect();
            return { id: card.dataset.productId, imgsBefore: before, imgsAfter: imgs.length, secondLoaded: !!imgs[1] && imgs[1].complete && imgs[1].naturalWidth > 0, secondOnScreen: !!r2 && Math.abs(r2.left - r0.left) < 30 };
          })()`);
          await shot(t, `${tag0}-swipe-390`);
        }
        // the home page: the first product row
        await open('/');
        await t.evaluate(`(() => { const c = [...document.querySelectorAll('[data-product-id]')].find((x) => x.querySelector('img')); if (c) scrollTo(0, c.getBoundingClientRect().top + scrollY - ${vp.mobile ? 76 : 120}); return true; })()`);
        await sleep(2500);
        await shot(t, `${tag0}-home-${vp.name}`);
        // the product page (main photo)
        if (PRODUCT && ['390', '320', 'desktop', 'tablet'].includes(vp.name)) {
          await open(`/product/${PRODUCT}`);
          await sleep(2000);
          await shot(t, `${tag0}-product-${vp.name}`);
        }
      } finally { await t.close(); }
    }
    writeFileSync(join(shots, `${tag0}-measure.json`), JSON.stringify(report, null, 1));
    console.log('[cards] swipe', JSON.stringify(report.swipe ?? null));
    for (const [k, v] of Object.entries(report)) {
      if (k === 'swipe') continue;
      console.log(`[cards] ${tag0} ${k}: ${v.imgRequests} photos ${v.imgKB} KB, overflow ${v.overflow}, errors ${v.errors.length}`);
      for (const c of v.cards) console.log(`[cards]   ${c.card} img ${c.img} served ${c.served} need ${c.need} product ${c.share} (h ${c.shareH}) ${c.t}`);
    }
    return [{ id: 'CARDS-PREVIEW', name: `card look captured (${tag0})`, ok: true }];
  }

  for (const vp of VIEWPORTS) {
    const t = await ctx.openTab();
    const tag = vp.name;
    try {
      await t.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.dpr, mobile: vp.mobile });
      if (vp.mobile) await t.send('Emulation.setTouchEmulationEnabled', { enabled: true }).catch(() => {});
      await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__stErrs = []; addEventListener('error', (e) => window.__stErrs.push(String(e.message).slice(0, 160))); addEventListener('unhandledrejection', (e) => window.__stErrs.push('rejection ' + String(e.reason && (e.reason.message || e.reason)).slice(0, 160))); localStorage.setItem('language', 'ar');` });
      const go = async (hash, cart = null) => {
        await t.send('Storage.clearDataForOrigin', { origin: ctx.base, storageTypes: 'local_storage' });
        // a new visit: no checkout draft of an earlier scenario in this tab (sessionStorage)
        await t.evaluate(`(() => { try { sessionStorage.clear(); } catch {} return true; })()`).catch(() => {});
        if (cart) await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.search.includes('seed=${cart.key}')) localStorage.setItem('anta_cart', ${JSON.stringify(JSON.stringify(cart.items))});` });
        await t.navigate(`${ctx.base}/?keepdraft=1&${cart ? `seed=${cart.key}&` : ''}r=${Date.now()}#${hash}`);
        await t.waitFor(`document.readyState === 'complete' && document.querySelectorAll('[data-product-id]').length > 0 || document.body.innerText.includes('سلة')`, 40_000, `${hash} rendered`);
        await sleep(1500);
      };

      // ---------------------------------------------------------------- offers page
      await check(`ST-${tag}-offers`, `offers page on ${tag}: ONLY real, buyable discounts (${offersExpected.length}), each card badge + struck price + saving; biggest discount first; filter + sort work; no overflow / error`, async () => {
        await go('/offers');
        await t.waitFor(`!!document.querySelector('[data-testid=offers-grid]')`, 20_000, 'offers grid');
        const cards = await t.evaluate(`[...document.querySelectorAll('[data-testid=offers-grid] [data-product-id]')].map((c) => ({ id: c.dataset.productId, badge: c.querySelector('[data-testid=card-sale-badge]')?.textContent || '', orig: !!c.querySelector('[data-testid=card-original-price]'), save: c.querySelector('[data-testid=card-save]')?.textContent || '' }))`);
        must(cards.length === offersExpected.length, `cards ${cards.length} != expected ${offersExpected.length}`);
        const want = new Map(offersExpected.map((x) => [x.id, x.o]));
        for (const c of cards) {
          must(want.has(c.id), `${c.id} is not a real discount`);
          must(c.badge.includes(`${want.get(c.id).percent}%`) && c.orig && c.save.includes('وفّر'), `${c.id}: badge "${c.badge}", original ${c.orig}, save "${c.save}"`);
        }
        const pcts = cards.map((c) => want.get(c.id).percent);
        must(pcts.every((p, i) => i === 0 || pcts[i - 1] >= p), `not sorted by discount: ${pcts.join(',')}`);
        await shot(t, `after-${tag}-offers`);
        await shot(t, `after-${tag}-offers-full`, true);
        // sort by price ascending
        await t.evaluate(`(() => { ${SET_VAL} setVal(document.querySelector('[data-testid=offers-sort]'), 'price-asc'); return true; })()`);
        await sleep(500);
        const prices = await t.evaluate(`[...document.querySelectorAll('[data-testid=offers-grid] [data-testid=card-price]')].map((e) => parseFloat(e.textContent.replace(/[^0-9.]/g, '')))`);
        must(prices.every((p, i) => i === 0 || prices[i - 1] <= p), `price sort: ${prices.join(',')}`);
        // a department filter: every card of that department
        const catBtn = await t.evaluate(`(() => { const b = [...document.querySelectorAll('[data-testid=offers-cat]')][1]; if (!b) return null; b.click(); return b.textContent; })()`);
        if (catBtn) {
          await sleep(500);
          const shownIds = await t.evaluate(`[...document.querySelectorAll('[data-testid=offers-grid] [data-product-id]')].map((c) => c.dataset.productId)`);
          const cats = new Set(shownIds.map((id) => catalogue[id]?.category));
          must(shownIds.length > 0 && cats.size === 1, `filter "${catBtn}" shows ${[...cats].join(',')}`);
        }
        must((await t.evaluate(overflow)) <= 1, 'horizontal overflow');
        const e = await t.evaluate(errs); must(!e.length, `page errors: ${e.join(' | ')}`);
        return '';
      });

      // ---------------------------------------------------------------- navigation entry
      await check(`ST-${tag}-nav`, `"العروض" in the navigation on ${tag} (desktop bar / phone menu) and it opens the offers page`, async () => {
        await go('/');
        if (vp.mobile) {
          await t.evaluate(`(() => { const b = [...document.querySelectorAll('header button')].find((x) => /القائمة|Menu/.test(x.getAttribute('aria-label') || '') || x.querySelector('svg.lucide-menu')); (b || document.querySelector('header button.xl\\\\:hidden'))?.click(); return true; })()`);
          await t.waitFor(`!!document.querySelector('[data-testid=mobile-nav-offers]')`, 8_000, 'phone menu with offers');
          await shot(t, `after-${tag}-menu`);
          await t.evaluate(`document.querySelector('[data-testid=mobile-nav-offers]').click(); true`);
        } else {
          await t.waitFor(`!!document.querySelector('[data-testid=nav-offers]')`, 8_000, 'nav link');
          await t.evaluate(`document.querySelector('[data-testid=nav-offers]').click(); true`);
        }
        await t.waitFor(`location.hash === '#/offers' && !!document.querySelector('[data-testid=offers-page]')`, 10_000, 'offers page');
        return '';
      });

      // ---------------------------------------------------------------- home section
      await check(`ST-${tag}-home`, `home "عروض مميزة" on ${tag}: up to 8 real offers, biggest first, link to all offers; no overflow / error`, async () => {
        await go('/');
        await t.waitFor(`!!document.querySelector('[data-testid=home-offers]')`, 20_000, 'home offers');
        const shownIds = await t.evaluate(`[...document.querySelectorAll('[data-testid=home-offers] [data-product-id]')].map((c) => c.dataset.productId)`);
        must(shownIds.length === Math.min(8, offersExpected.length), `home shows ${shownIds.length}`);
        must(shownIds.every((id) => expectedOffer(catalogue[id])), 'a non-offer on the home offers');
        await t.evaluate(`document.querySelector('[data-testid=home-offers]').scrollIntoView({ block: 'start' }); true`);
        await shot(t, `after-${tag}-home-offers`);
        await t.evaluate(`window.scrollTo(0, 0); true`);
        await shot(t, `after-${tag}-home-top`);
        must((await t.evaluate(overflow)) <= 1, 'horizontal overflow');
        const e = await t.evaluate(errs); must(!e.length, `page errors: ${e.join(' | ')}`);
        return '';
      });

      // ---------------------------------------------------------------- product page
      await check(`ST-${tag}-product`, `product page on ${tag}: a discounted product shows old price struck + "خصم %" + "وفّر"; a normal one shows NO badge; "قد يعجبك أيضًا" lists buyable related products, never itself`, async () => {
        must(simpleOfferId && plainId, 'catalogue needs one offer and one normal product');
        await go(`/product/${simpleOfferId}`);
        await t.waitFor(`!!document.querySelector('[data-testid=product-price-block]')`, 20_000, 'price block');
        const o = expectedOffer(catalogue[simpleOfferId]);
        const pb = await t.evaluate(`({ badge: document.querySelector('[data-testid=product-sale-badge]')?.textContent || '', save: document.querySelector('[data-testid=product-save]')?.textContent || '', orig: !!document.querySelector('[data-testid=product-original-price]') })`);
        must(pb.badge.includes(`${o.percent}%`) && pb.orig && pb.save.includes('وفّر'), `offer block ${JSON.stringify(pb)}`);
        await shot(t, `after-${tag}-product-offer`);
        await t.waitFor(`!!document.querySelector('[data-testid=similar-products]')`, 15_000, 'similar products');
        const sim = await t.evaluate(`[...document.querySelectorAll('[data-testid=similar-products] [data-product-id]')].map((c) => c.dataset.productId)`);
        must(sim.length > 0 && !sim.includes(simpleOfferId), `similar: ${sim.join(',')}`);
        for (const id of sim) {
          const p = catalogue[id];
          if (!p) continue; // a standard fixture
          const buyable = p.variants?.length ? p.variants.some((v) => v.stock > 0) : Number(p.stock) > 0;
          must(buyable, `${id} is not buyable`);
        }
        await t.evaluate(`document.querySelector('[data-testid=similar-products]').scrollIntoView({ block: 'start' }); true`);
        await shot(t, `after-${tag}-product-similar`);
        await go(`/product/${plainId}`);
        await t.waitFor(`!!document.querySelector('[data-testid=product-price-block]')`, 20_000, 'price block');
        must(!(await t.evaluate(`!!document.querySelector('[data-testid=product-sale-badge], [data-testid=product-original-price], [data-testid=product-save]')`)), 'a normal product shows a discount');
        must((await t.evaluate(overflow)) <= 1, 'horizontal overflow');
        return '';
      });

      // ---------------------------------------------------------------- cart
      const cartItems = [
        { id: 'sc-notebook', name: 'دفتر', price: 1.5, stock: 40, category: 'Stationery', image: '', quantity: 1 },
        // stored with an OLD variant price: the cart must show the live one
        { id: 'sc-playmat', name: 'فرشة', price: 16, stock: 0, category: 'Games', image: '', quantity: 1, selectedVariant: { id: 'pm-blue', label: 'أزرق', type: 'color', price: 19, stock: 4 } },
      ];
      if (!process.env.E2E_CATALOG_FILE) await check(`ST-${tag}-cart`, `cart on ${tag}: live prices (a stale variant price is NOT used), real discounts per line + saving note; "كمّل طلبك" = related, buyable, not in the cart; nothing added until "أضف"; adding updates the total`, async () => {
        await go('/cart', { key: `c${tag}`, items: cartItems });
        await t.waitFor(`!!document.querySelector('[data-testid=cart-suggestions]')`, 20_000, 'cart suggestions');
        const linePrices = await t.evaluate(`[...document.querySelectorAll('[data-testid=cart-line-price]')].map((e) => Number(e.dataset.price))`);
        must(linePrices.includes(16) && !linePrices.includes(19), `line prices ${linePrices.join(',')} (live 16 expected, never the stored 19)`);
        must(await t.evaluate(`!!document.querySelector('[data-testid=cart-sale-savings]')`), 'no saving note');
        const sugg = await t.evaluate(`[...document.querySelectorAll('[data-testid=cart-suggestions] [data-testid=suggestion-card]')].map((c) => c.dataset.productId)`);
        must(sugg.length > 0, 'no suggestions');
        must(!sugg.includes('sc-notebook') && !sugg.includes('sc-playmat') && !sugg.includes('sc-girls'), `bad suggestions ${sugg.join(',')}`);
        const before = await t.evaluate(`JSON.parse(localStorage.getItem('anta_cart') || '[]').length`);
        must(before === 2, `cart changed by itself (${before})`);
        await shot(t, `after-${tag}-cart`);
        await t.evaluate(`document.querySelector('[data-testid=cart-suggestions]').scrollIntoView({ block: 'center' }); true`);
        await shot(t, `after-${tag}-cart-suggestions`);
        const addId = await t.evaluate(`(() => { const b = document.querySelector('[data-testid=cart-suggestions] [data-testid=suggestion-add]'); if (!b) return null; const id = b.closest('[data-product-id]').dataset.productId; b.click(); return id; })()`);
        must(addId, 'no addable suggestion');
        await t.waitFor(`JSON.parse(localStorage.getItem('anta_cart') || '[]').some((i) => i.id === ${JSON.stringify(addId)})`, 8_000, 'added to the cart');
        await sleep(600);
        const after = await t.evaluate(`[...document.querySelectorAll('[data-testid=cart-suggestions] [data-testid=suggestion-card]')].map((c) => c.dataset.productId)`);
        must(!after.includes(addId), 'the added product is still suggested');
        must((await t.evaluate(overflow)) <= 1, 'horizontal overflow');
        const e = await t.evaluate(errs); must(!e.length, `page errors: ${e.join(' | ')}`);
        return '';
      });

      // ---------------------------------------------------------------- checkout (+ a real local guest order on the phone)
      if (!process.env.E2E_CATALOG_FILE) await check(`ST-${tag}-checkout`, `checkout on ${tag}: "قد تحتاج أيضًا" (max 3) on the first step only; adding one updates the summary${vp.mobile ? '; a guest order WITH the added product is accepted by the server (live prices = server prices), stock reserved, not deducted' : ''}`, async () => {
        await go('/checkout', { key: `k${tag}`, items: cartItems });
        await t.waitFor(`!!document.querySelector('input[placeholder="0791234567"]')`, 40_000, 'checkout form');
        await t.waitFor(`!!document.querySelector('[data-testid=checkout-suggestions]')`, 15_000, 'checkout suggestions');
        const n = await t.evaluate(`document.querySelectorAll('[data-testid=checkout-suggestions] [data-testid=suggestion-card]').length`);
        must(n >= 1 && n <= 3, `${n} suggestions`);
        await shot(t, `after-${tag}-checkout`);
        const addId = await t.evaluate(`(() => { const b = document.querySelector('[data-testid=checkout-suggestions] [data-testid=suggestion-add]'); if (!b) return null; const id = b.closest('[data-product-id]').dataset.productId; b.click(); return id; })()`);
        must(addId, 'no addable suggestion');
        await t.waitFor(`JSON.parse(localStorage.getItem('anta_cart') || '[]').length === 3`, 8_000, 'added');
        if (!vp.mobile) return '';
        await t.evaluate(`(() => { ${SET_VAL}
          setVal(document.querySelector('input[placeholder^="name@example.com"]'), 'store@example.com');
          setVal(document.querySelector('input[placeholder="الاسم الأول والأخير"]'), 'زبون فحص العروض');
          setVal(document.querySelector('input[placeholder="0791234567"]'), '0791230002');
          setVal([...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'zarqa')), 'zarqa');
          return true; })()`);
        await sleep(150);
        await t.evaluate(`(() => { ${SET_VAL} setVal(document.querySelector('input[placeholder^="اسم الشارع"]'), 'شارع العروض 1'); return true; })()`);
        await t.evaluate(`${AGREE} ${STICKY}.click(); true`);
        await t.waitFor(`document.body.innerText.includes('توصيل عادي')`, 10_000, 'step 2');
        must(!(await t.evaluate(`!!document.querySelector('[data-testid=checkout-suggestions]')`)), 'suggestions still shown after the first step');
        await t.evaluate(`${AGREE} ${STICKY}.click(); true`);
        await t.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('CliQ'))`, 10_000, 'step 3');
        await t.evaluate(`${AGREE} ${STICKY}.click(); true`);
        const out = await t.waitFor(OUTCOME, 40_000, 'order outcome');
        must(out === 'success', `order outcome ${out} (the server refused the prices?)`);
        const orderId = await t.evaluate(`decodeURIComponent(location.hash.split('/').pop() || '')`);
        const L = await ctx.get(`orderLedger/${orderId}`);
        const o = await ctx.get(`orders/${orderId}`);
        must(L?.stockPolicy === 'on_delivery' && L?.inventory === 'reserved', `ledger ${L?.stockPolicy}/${L?.inventory}`);
        must(o?.items?.length === 3 && o.items.some((i) => i.productId === addId || i.id === addId), 'the added product is not in the order');
        const pm = await ctx.get('products/sc-playmat');
        must(pm.variants.find((v) => v.id === 'pm-blue').stock === 4, 'variant stock deducted before delivery');
        const line = o.items.find((i) => (i.productId || i.id) === 'sc-playmat');
        must(Math.abs(Number(line.price) - 16) < 1e-9, `play mat charged ${line.price} (live price 16)`);
        await shot(t, `after-${tag}-order-success`);
        return `order ${orderId}`;
      });

      // ---------------------------------------------------------------- Amman delivery fees (owner's decision 2026-11-28: the
      // Worker's prices). Every other scenario uses Zarqa, which is how 7 Amman areas being refused PRICE_CHANGED went
      // unseen. Real page, real Worker (PRICE_CHECK_MODE=enforce): no fee before the area; each area / method / governorate
      // change updates the delivery AND the total; a real local order from a formerly refused area is accepted.
      if (!process.env.E2E_CATALOG_FILE) await check(`ST-${tag}-amman-delivery`, `Amman delivery on ${tag}: no "0.00" before the area; a1 1.00 / a5 1.50 / a9 2.50 / Irbid 3.00 shown and added to the total; ${vp.mobile ? 'a2 FAST 2.00 + cash on delivery' : 'a6 standard 1.50 + CliQ'}: the order is ACCEPTED by the Worker (enforce), delivery and total saved as shown`, async () => {
        await go('/checkout', { key: `m${tag}`, items: cartItems.slice(0, 1) });
        await t.waitFor(`!!document.querySelector('input[placeholder="0791234567"]')`, 40_000, 'checkout form');
        // the page's own figures, Arabic digits read as numbers
        // "‏١٫٠٠ د.أ.‏" -> 1 (the first number only: the currency's own dots are not part of it)
        const NUM = `const num = (s) => { const m = String(s || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/٫/g, '.').match(/\\d+(?:\\.\\d+)?/); return m ? Number(m[0]) : -1; };`;
        const fig = () => t.evaluate(`(() => { ${NUM} const s = document.querySelector('[data-testid=summary-shipping]'); const tot = document.querySelector('[data-testid=checkout-sticky-total]') || [...document.querySelectorAll('span,div')].find((e) => e.children.length === 0 && /^الإجمالي$/.test(e.textContent.trim()))?.parentElement?.lastElementChild; return { known: s?.dataset.known, ship: s?.dataset.known === 'yes' ? num(s.textContent) : null, shipText: s?.textContent.trim(), total: num(tot?.textContent) }; })()`);
        const pickArea = async (needle) => {
          // as a customer does: clear the field (it holds the previous area's name, which filters the list), then look
          await t.evaluate(`(() => { ${SET_VAL} const i = document.querySelector('input[placeholder^="اكتب اسم منطقتك"]'); if (i.value) setVal(i, ''); i.focus(); i.dispatchEvent(new FocusEvent('focus', { bubbles: true })); return true; })()`);
          await sleep(300);
          const got = await t.evaluate(`(() => { const c = [...document.querySelectorAll('div.cursor-pointer')].find((x) => x.innerText.includes(${JSON.stringify(needle)})); if (!c) return null; c.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); return c.innerText.trim(); })()`);
          must(got, `area "${needle}" not offered`);
          await sleep(300);
        };
        const city = (slug) => t.evaluate(`(() => { ${SET_VAL} setVal([...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'zarqa')), ${JSON.stringify(slug)}); return true; })()`);
        const sub = 1.5; // one notebook (cartItems[0]); no volume discount for one piece
        const f0 = await fig();
        must(f0.known === 'no' && f0.shipText.includes('يُحدَّد بعد اختيار المنطقة') && !/٠٫٠٠|0\.00/.test(f0.shipText), `before any governorate: "${f0.shipText}"`);
        const phone = vp.mobile ? '0791230031' : '0791230032';
        await t.evaluate(`(() => { ${SET_VAL}
          setVal(document.querySelector('input[placeholder^="name@example.com"]'), 'amman-${tag}@example.com');
          setVal(document.querySelector('input[placeholder="الاسم الأول والأخير"]'), 'زبون توصيل عمان');
          setVal(document.querySelector('input[placeholder="0791234567"]'), '${phone}');
          return true; })()`);
        await city('amman'); await sleep(300);
        const f1 = await fig();
        must(f1.known === 'no' && !/٠٫٠٠|0\.00/.test(f1.shipText), `Amman without an area: "${f1.shipText}"`);
        for (const [needle, fee] of [['النزهة', 1], ['وسط البلد', 1.5], ['الجبيهة', 2.5]]) {
          await pickArea(needle);
          const f = await fig();
          must(f.known === 'yes' && Math.abs(f.ship - fee) < 1e-9, `${needle}: delivery ${f.ship} ("${f.shipText}"), expected ${fee}`);
          if (vp.mobile) must(Math.abs(f.total - (sub + fee)) < 1e-9, `${needle}: total ${f.total}, expected ${sub + fee}`);
        }
        await city('irbid'); await sleep(300);
        const fi = await fig();
        must(fi.known === 'yes' && Math.abs(fi.ship - 3) < 1e-9, `Irbid: delivery ${fi.ship}`);
        if (vp.mobile) must(Math.abs(fi.total - (sub + 3)) < 1e-9, `Irbid: total ${fi.total}`);
        // the order: phone = a2 (was 2.00 on the page, refused) FAST; desktop = a6 (was 2.00, refused) standard
        const [needle, fee, method, payment] = vp.mobile ? ['جبل الحسين', 2, 'fast', 'cod'] : ['تلاع العلي', 1.5, 'standard', 'cliq'];
        await city('amman'); await sleep(300);
        await pickArea(needle);
        await t.evaluate(`(() => { ${SET_VAL} setVal(document.querySelector('input[placeholder^="اسم الشارع"]'), 'شارع التوصيل 7'); return true; })()`);
        await t.evaluate(`${STICKY}.click(); true`);
        await t.waitFor(`document.body.innerText.includes('توصيل عادي')`, 10_000, 'step 2');
        must(await t.evaluate(`document.body.innerText.includes('توصيل سريع')`), 'no fast option in Amman');
        if (method === 'fast') {
          await t.evaluate(`(() => { const c = [...document.querySelectorAll('button,label,div[role=radio],div.cursor-pointer')].find((x) => x.innerText && x.innerText.trim().startsWith('توصيل سريع')); c?.click(); return !!c; })()`);
          await sleep(500);
        }
        const f2 = await fig();
        must(Math.abs(f2.ship - fee) < 1e-9, `${method}: delivery ${f2.ship}, expected ${fee}`);
        await t.evaluate(`${STICKY}.click(); true`);
        await t.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('CliQ'))`, 10_000, 'step 3');
        if (payment === 'cliq') {
          await t.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes('CliQ')).click(); true`);
          await t.waitFor(`!!document.querySelector('[data-testid=cliq-details]')`, 8_000, 'CliQ details');
          await t.evaluate(`(() => { ${SET_VAL} setVal(document.querySelector('input[placeholder^="رقم مكون من أرقام"]'), 'REF5551234'); return true; })()`);
        }
        must(!(await t.evaluate(`document.body.innerText.includes('يوجد اختلاف في الأسعار')`)), 'the price-difference warning is shown');
        await shot(t, `after-${tag}-amman-${method}-${payment}`);
        await t.evaluate(`${AGREE} ${STICKY}.click(); true`);
        const out = await t.waitFor(OUTCOME, 40_000, 'order outcome');
        must(out === 'success', `order outcome "${out}" (refused by the Worker?)`);
        const orderId = await t.evaluate(`decodeURIComponent(location.hash.split('/').pop() || '')`);
        const o = await ctx.get(`orders/${orderId}`);
        const L = await ctx.get(`orderLedger/${orderId}`);
        must(o.addressMeta?.citySlug === 'amman' && o.shippingMethodId === method && o.paymentMethod === payment, `saved ${o.addressMeta?.citySlug}/${o.addressMeta?.ammanAreaId} ${o.shippingMethodId} ${o.paymentMethod}`);
        must(Math.abs(o.shippingCost - fee) < 1e-9 && Math.abs(o.total - (sub + fee)) < 1e-9, `saved delivery ${o.shippingCost} total ${o.total}`);
        must(L.priceMismatch === false && Math.abs(L.serverPricing.shipping - fee) < 1e-9 && Math.abs(L.serverPricing.total - o.total) < 1e-9, `Worker: mismatch ${L.priceMismatch}, shipping ${L.serverPricing?.shipping}, total ${L.serverPricing?.total}`);
        if (payment === 'cliq') must(o.paymentDetails?.cliqReference === 'REF5551234', 'CliQ reference not saved');
        await shot(t, `after-${tag}-amman-order-success`);
        must((await t.evaluate(errs)).length === 0, `JS errors ${JSON.stringify(await t.evaluate(errs))}`);
        return `order ${orderId} ${o.addressMeta.ammanAreaId} ${method} ${payment} delivery ${o.shippingCost}`;
      });

      // ---------------------------------------------------------------- the REQUIRED agreement box (no pre-tick, no send without it)
      if (!process.env.E2E_CATALOG_FILE) await check(`ST-${tag}-agreement`, `agreement on ${tag}: ONE box only (the required agreement), UNticked; confirm without the required one -> NOTHING sent, a clear message, the box focused; the link is the real policies page (new tab); ticked -> the order goes through`, async () => {
        await go('/checkout', { key: `a${tag}`, items: cartItems.slice(0, 1) });
        await t.waitFor(`!!document.querySelector('input[placeholder="0791234567"]')`, 40_000, 'checkout form');
        // count create-order requests leaving THIS page
        await t.evaluate(`(() => { window.__creates = 0; const f = window.fetch.bind(window); window.fetch = (u, i) => { if (/create-order/.test(String(u && u.url || u))) window.__creates++; return f(u, i); }; return true; })()`);
        const phone = vp.mobile ? '0791230011' : '0791230012';
        await t.evaluate(`(() => { ${SET_VAL}
          setVal(document.querySelector('input[placeholder^="name@example.com"]'), 'agree@example.com');
          setVal(document.querySelector('input[placeholder="الاسم الأول والأخير"]'), 'زبون فحص الموافقة');
          setVal(document.querySelector('input[placeholder="0791234567"]'), '${phone}');
          setVal([...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'zarqa')), 'zarqa');
          return true; })()`);
        await sleep(150);
        await t.evaluate(`(() => { ${SET_VAL} setVal(document.querySelector('input[placeholder^="اسم الشارع"]'), 'شارع الموافقة 1'); return true; })()`);
        await t.evaluate(`${STICKY}.click(); true`); // step 1 -> 2 WITHOUT the box (it is not on this step)
        await t.waitFor(`document.body.innerText.includes('توصيل عادي')`, 10_000, 'step 2 reached without any agreement');
        await t.evaluate(`${STICKY}.click(); true`);
        await t.waitFor(`!!document.querySelector('[data-testid=checkout-agreement-box]')`, 10_000, 'step 3 with the box');
        const boxes = await t.evaluate(`[...document.querySelectorAll('input[type=checkbox]')].filter((c) => c.offsetParent !== null).map((c) => ({ id: c.dataset.testid || c.closest('label')?.innerText.slice(0, 30), on: c.checked }))`);
        must(boxes.length === 1 && boxes[0].id === 'checkout-agreement-box' && !boxes[0].on, `exactly one UNticked box (the agreement) expected: ${JSON.stringify(boxes)}`);
        // the link: the site's real policies page, in a new tab (the checkout stays)
        const link = await t.evaluate(`(() => { const a = document.querySelector('[data-testid=checkout-policies-link]'); return a ? { href: a.getAttribute('href'), target: a.target } : null; })()`);
        must(link && link.href === '#/privacy' && link.target === '_blank', `policies link ${JSON.stringify(link)}`);
        // phones: the only primary action is the bar; desktop: the in-page button
        const btn = vp.mobile ? STICKY : `document.querySelector('[data-testid=checkout-confirm]')`;
        must(await t.evaluate(`${btn}.offsetParent !== null`), 'the confirm button for this screen is not visible');
        if (vp.mobile) must(await t.evaluate(`document.querySelector('[data-testid=checkout-confirm]').offsetParent === null`), 'two primary buttons on the phone');
        // confirm WITHOUT the box: nothing sent
        await t.evaluate(`${btn}.click(); true`);
        await t.waitFor(`!!document.querySelector('[data-testid=checkout-agreement-error]')`, 5_000, 'agreement message');
        await sleep(1_500);
        must((await t.evaluate(`window.__creates`)) === 0, 'an order was sent without the agreement');
        must(await t.evaluate(`location.hash === '#/checkout'`), 'left the checkout');
        must(await t.evaluate(`document.activeElement?.dataset?.testid === 'checkout-agreement-box'`), 'the box is not focused');
        must(/فعّل مربع الموافقة/.test(await t.evaluate(`document.querySelector('[data-testid=checkout-agreement-error]').innerText`)), 'message text');
        must((await t.evaluate(overflow)) <= 1, 'horizontal overflow');
        await shot(t, `after-${tag}-agreement-required`);
        // tick it (as the customer) -> the message goes, the order goes through ONCE
        await t.evaluate(`document.querySelector('[data-testid=checkout-agreement-box]').click(); true`);
        must(!(await t.evaluate(`!!document.querySelector('[data-testid=checkout-agreement-error]')`)), 'message stays after ticking');
        await shot(t, `after-${tag}-agreement-ticked`);
        await t.evaluate(`${btn}.click(); true`);
        const out = await t.waitFor(OUTCOME, 40_000, 'order outcome');
        must(out === 'success', `order outcome ${out}`);
        must((await t.evaluate(`window.__creates`)) === 1, 'not exactly one create request');
        const orderId = await t.evaluate(`decodeURIComponent(location.hash.split('/').pop() || '')`);
        const o = await ctx.get(`orders/${orderId}`);
        must(o?.consents?.acceptedStorePolicies === true, `agreement not recorded: ${JSON.stringify(o?.consents)}`);
        must(o?.consents?.saveInfo === false && o?.consents?.acceptedDeliveryPolicy === false, `a consent without a box recorded as given: ${JSON.stringify(o?.consents)}`);
        // the policies page itself exists and has content
        await t.evaluate(`location.hash = '#/privacy'; true`);
        await t.waitFor(`/السياسات والخصوصية/.test(document.body.innerText) && /الإرجاع والاستبدال/.test(document.body.innerText)`, 15_000, 'policies page');
        return `order ${orderId}`;
      });

      // ---------------------------------------------------------------- checkout draft: typed details survive a visit to a product
      if (!process.env.E2E_CATALOG_FILE) await check(`ST-${tag}-draft`, `checkout draft on ${tag}: details typed -> a SUGGESTED product opened ("back to checkout" shown) -> a product added there -> back: name / phone / e-mail / governorate / street restored, total RECOMPUTED; steps 1->2->3 keep it; a refresh at step 3 keeps step + details, the agreement is NOT restored; confirmed -> ONE order, the draft is gone, consents honest, stock untouched at creation`, async () => {
        await go('/checkout', { key: `d${tag}`, items: cartItems.slice(0, 1) });
        await t.waitFor(`!!document.querySelector('input[placeholder="0791234567"]')`, 40_000, 'checkout form');
        const phone = vp.mobile ? '0791230021' : '0791230022';
        const typed = { name: `زبون المسودة ${tag}`, phone, email: `draft-${tag}@example.com`, street: `شارع المسودة ${tag} 7` };
        const fields = () => t.evaluate(`({ name: document.querySelector('input[placeholder="الاسم الأول والأخير"]')?.value, phone: document.querySelector('input[placeholder="0791234567"]')?.value, email: document.querySelector('input[placeholder^="name@example.com"]')?.value, street: document.querySelector('input[placeholder^="اسم الشارع"]')?.value, city: [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'zarqa'))?.value })`);
        const sameAsTyped = (f) => f.name === typed.name && f.phone === typed.phone && f.email === typed.email && f.street === typed.street && f.city === 'zarqa';
        await t.evaluate(`(() => { ${SET_VAL}
          setVal(document.querySelector('input[placeholder^="name@example.com"]'), ${JSON.stringify(typed.email)});
          setVal(document.querySelector('input[placeholder="الاسم الأول والأخير"]'), ${JSON.stringify(typed.name)});
          setVal(document.querySelector('input[placeholder="0791234567"]'), ${JSON.stringify(typed.phone)});
          setVal([...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'zarqa')), 'zarqa');
          return true; })()`);
        await sleep(150);
        await t.evaluate(`(() => { ${SET_VAL} setVal(document.querySelector('input[placeholder^="اسم الشارع"]'), ${JSON.stringify(typed.street)}); return true; })()`);
        await sleep(300);
        await shot(t, `draft-${tag}-1-typed`);
        const totalBefore = await t.evaluate(`document.querySelector('[data-testid=checkout-sticky-total]').textContent`);
        const stored = await t.evaluate(`sessionStorage.getItem('anta_checkout_draft_v1') || ''`);
        must(stored.includes(typed.phone) && stored.includes('zarqa'), `draft not saved while typing: ${stored.slice(0, 160)}`);
        must(!/accept|consent|turnstile|token|cliqRef/i.test(stored), `the draft holds more than the details: ${stored}`);
        // a suggested product (in-app link from the checkout's "قد تحتاج أيضًا", shown on step 1)
        await t.waitFor(`!!document.querySelector('[data-testid=checkout-suggestions] a[href*="/product/"]')`, 15_000, 'checkout suggestions');
        const sugId = await t.evaluate(`(() => { const a = document.querySelector('[data-testid=checkout-suggestions] a[href*="/product/"]'); const id = a.getAttribute('href').split('/').pop(); a.click(); return id; })()`);
        await t.waitFor(`!!document.querySelector('[data-testid=product-price-block]')`, 20_000, 'product page');
        must(await t.evaluate(`!!document.querySelector('[data-testid=back-to-checkout]')`), 'no "back to checkout" on the product page');
        await shot(t, `draft-${tag}-2-product`);
        const added = await t.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /أضف للسلة/.test(x.textContent) && !x.disabled && !x.closest('[data-testid=similar-products]')); if (!b) return false; b.click(); return true; })()`);
        await sleep(1200);
        await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await sleep(400);
        await t.evaluate(`document.querySelector('[data-testid=back-to-checkout]').click(); true`);
        await t.waitFor(`!!document.querySelector('input[placeholder="0791234567"]')`, 20_000, 'back on checkout');
        await sleep(800);
        const back = await fields();
        must(sameAsTyped(back), `details lost after the product page: ${JSON.stringify(back)}`);
        const after = await t.evaluate(`({ total: document.querySelector('[data-testid=checkout-sticky-total]').textContent, items: JSON.parse(localStorage.getItem('anta_cart') || '[]').length })`);
        must(!added || (after.items === 2 && after.total !== totalBefore), `total not recomputed with the new item: ${totalBefore} -> ${after.total} (${after.items} items)`);
        await shot(t, `draft-${tag}-3-back-restored`);
        // the three steps: nothing lost
        await t.evaluate(`${STICKY}.click(); true`);
        await t.waitFor(`document.body.innerText.includes('توصيل عادي')`, 10_000, 'step 2');
        await t.evaluate(`${STICKY}.click(); true`);
        await t.waitFor(`!!document.querySelector('[data-testid=checkout-agreement-box]')`, 10_000, 'step 3');
        await t.evaluate(`document.querySelector('[data-testid=checkout-agreement-box]').click(); true`); // ticked, then a refresh
        // a refresh at step 3: same step, details kept, the agreement NOT restored (ticked again by the customer)
        await t.reload();
        await t.waitFor(`!!document.querySelector('[data-testid=checkout-sticky-total]')`, 30_000, 'checkout after refresh');
        await sleep(1000);
        const r = await t.evaluate(`({ step: document.querySelector('[data-testid=checkout-sticky-action]')?.dataset.step, box: document.querySelector('[data-testid=checkout-agreement-box]')?.checked ?? null })`);
        must(r.step === '3' && r.box === false, `after refresh: ${JSON.stringify(r)} (step 3, agreement unticked expected)`);
        await shot(t, `draft-${tag}-4-refresh-step3`);
        // confirm: ONE order with the typed details, the draft is gone
        await t.evaluate(`(() => { window.__creates = 0; const f = window.fetch.bind(window); window.fetch = (u, i) => { if (/create-order/.test(String(u && u.url || u))) window.__creates++; return f(u, i); }; return true; })()`);
        const stockBefore = (await ctx.get('products/sc-notebook'))?.stock;
        const btn = vp.mobile ? STICKY : `document.querySelector('[data-testid=checkout-confirm]')`;
        await t.evaluate(`${AGREE} ${btn}.click(); true`);
        const out = await t.waitFor(OUTCOME, 40_000, 'order outcome');
        must(out === 'success', `order outcome ${out}`);
        must((await t.evaluate(`window.__creates`)) === 1, 'not exactly one create request');
        const orderId = await t.evaluate(`decodeURIComponent(location.hash.split('/').pop() || '')`);
        must(await t.evaluate(`sessionStorage.getItem('anta_checkout_draft_v1') === null`), 'the draft was kept after the order');
        const o = await ctx.get(`orders/${orderId}`);
        must(JSON.stringify(o || {}).includes(typed.street), 'order without the typed address');
        must(o?.consents?.acceptedStorePolicies === true && o?.consents?.saveInfo === false && o?.consents?.acceptedDeliveryPolicy === false, `consents ${JSON.stringify(o?.consents)}`);
        must((await ctx.get('products/sc-notebook'))?.stock === stockBefore, 'stock changed at order creation (policy: on delivery)');
        return `order ${orderId}${added ? ` (+${sugId})` : ''}`;
      });

      // ---------------------------------------------------------------- desktop widths: the bar with the new link fits
      // the header items must not OVERLAP each other (an overlap is not an overflow: it was missed once)
      const HEADER_OVERLAP = `(() => {
        const nav = document.querySelector('[data-testid=desktop-nav]');
        if (!nav) return ['no nav'];
        const logo = document.querySelector('header a[aria-label*="الرئيسية"]');
        const search = document.querySelector('header input[type=search], header form input');
        const items = [...nav.children].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
        const box = (el) => el ? el.getBoundingClientRect() : null;
        const hit = (a, b) => a && b && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
        const out = [];
        const lr = box(logo); const sr = box(search?.closest('form') || search);
        items.forEach((r, i) => { if (hit(r, lr)) out.push('nav item ' + i + ' over the logo'); if (hit(r, sr)) out.push('nav item ' + i + ' under the search'); });
        // the logo text must not be cut
        const name = logo?.querySelector('span.truncate');
        if (name && name.scrollWidth > name.clientWidth + 1) out.push('logo name truncated');
        return out;
      })()`;
      if (!vp.mobile) for (const w of [1280, 1366, 1536]) await check(`ST-desktop-${w}`, `header at ${w} px with "العروض": visible, nothing overlaps (logo / menus / search), no overflow`, async () => {
        await t.send('Emulation.setDeviceMetricsOverride', { width: w, height: 860, deviceScaleFactor: 1, mobile: false });
        await go('/');
        must(await t.evaluate(`!!document.querySelector('[data-testid=nav-offers]') && document.querySelector('[data-testid=nav-offers]').getBoundingClientRect().width > 0`), 'link hidden');
        const ov = await t.evaluate(HEADER_OVERLAP);
        must(!ov.length, ov.join('; '));
        must((await t.evaluate(overflow)) <= 1, `horizontal overflow at ${w}`);
        await t.send('Page.captureScreenshot', { format: 'jpeg', quality: 72, clip: { x: 0, y: 0, width: w, height: 160, scale: 1 } }).then((r) => writeFileSync(join(shots, `after-desktop-${w}-header.jpg`), Buffer.from(r.data, 'base64')));
        return '';
      });
    } finally {
      await t.close();
    }
  }
  // ---------------------------------------------------------------- an ad link straight to a product page
  // The product is read on its own (services/productEarly.ts) and shown BEFORE the catalogue: here the catalogue read
  // (:runQuery) is HELD in the page on purpose. The product must be complete and buyable meanwhile; what the visitor
  // chose (colour, quantity) must survive the catalogue's arrival; an unknown id must not say "not found" too early.
  {
    const t = await ctx.openTab();
    const HOLD = `(() => { const of = window.fetch; window.__held = []; window.__heldCount = 0;
      window.fetch = function (u, o) { const url = String((u && u.url) || u);
        if (url.includes(':runQuery') && !window.__released) { window.__heldCount++; return new Promise((res, rej) => window.__held.push(() => of.call(window, u, o).then((r) => { r.clone().text().then(() => { window.__catalogueDone = (window.__catalogueDone || 0) + 1; }, () => {}); res(r); }, rej))); }
        return of.apply(window, arguments); };
      window.__releaseCatalogue = () => { window.__released = true; window.__held.splice(0).forEach((f) => f()); return true; }; })();`;
    let hookId = null;
    try {
      await t.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      hookId = (await t.send('Page.addScriptToEvaluateOnNewDocument', { source: HOLD + ` window.__stErrs = []; addEventListener('error', (e) => window.__stErrs.push(String(e.message).slice(0, 160))); localStorage.setItem('language', 'ar');` })).identifier;
      const open = async (hash) => {
        await t.send('Storage.clearDataForOrigin', { origin: ctx.base, storageTypes: 'local_storage' });
        await t.evaluate(`(() => { try { sessionStorage.clear(); } catch {} return true; })()`).catch(() => {});
        await t.navigate(`${ctx.base}/?keepdraft=1&r=${Date.now()}#${hash}`);
      };
      const AREA = `document.querySelector('[data-testid=product-price-block]')?.parentElement`;
      const BUY = `[...(${AREA}?.querySelectorAll('button') || [])].find((b) => b.querySelector('svg.lucide-shopping-cart, svg.lucide-bell'))`;
      const QTY = `(${AREA}?.querySelector('input')?.value || '')`;

      await check('ST-early-product', 'ad link straight to a product (catalogue read HELD): name, price, colours and "add to cart" shown without the catalogue; the chosen colour + quantity survive its arrival; added to the cart correctly', async () => {
        await open('/product/p-variants');
        await t.waitFor(`!!document.querySelector('[data-testid=product-price]') && window.__heldCount > 0 && !window.__released`, 30_000, 'product shown while the catalogue is held');
        const v = await t.evaluate(`({ name: document.querySelector('main h1')?.textContent?.trim(), price: document.querySelector('[data-testid=product-price]')?.textContent || '', buy: (() => { const b = ${BUY}; return b ? (b.disabled ? 'disabled' : b.querySelector('svg.lucide-bell') ? 'notify' : 'add') : 'none'; })(), similar: document.querySelectorAll('[data-testid=similar-products] [data-product-id]').length, held: window.__heldCount })`);
        must(v.name === 'قلم', `name ${v.name}`);
        must(/[3٣]/.test(v.price), `price ${v.price}`);
        must(v.buy === 'add', `buy button: ${v.buy} (the first colour has stock 5)`);
        must(v.similar === 0, 'similar products need the catalogue (still held)');
        // the visitor chooses: quantity 3 (the first colour, red, has 5)
        for (let i = 0; i < 2; i++) await t.evaluate(`[...(${AREA}.querySelectorAll('button'))].find((b) => b.querySelector('svg.lucide-plus')).click(); true`);
        await t.waitFor(`${QTY} === '3'`, 5_000, 'quantity 3');
        await shot(t, 'early-product-before-catalogue');
        // the catalogue arrives: nothing the visitor chose is reset
        await t.evaluate(`window.__releaseCatalogue()`);
        await t.waitFor(`window.__catalogueDone > 0`, 30_000, 'catalogue answer arrived');
        await sleep(1500); // the app renders with the catalogue
        must((await t.evaluate(QTY)) === '3', `quantity reset to ${await t.evaluate(QTY)} when the catalogue arrived`);
        await t.evaluate(`${BUY}.click(); true`);
        await t.waitFor(`(JSON.parse(localStorage.getItem('anta_cart') || '[]')).length > 0`, 10_000, 'added to the cart');
        const cart = await t.evaluate(`JSON.parse(localStorage.getItem('anta_cart') || '[]').map((i) => ({ id: i.id, q: i.quantity, v: i.selectedVariant && i.selectedVariant.id, price: i.selectedVariant ? i.selectedVariant.price : i.price }))`);
        must(cart.length === 1 && cart[0].id === 'p-variants' && cart[0].q === 3 && cart[0].v === 'var_red' && Number(cart[0].price) === 3, `cart ${JSON.stringify(cart)}`);
        const e = await t.evaluate(errs);
        must(!e.length, `errors: ${e.join(' | ')}`);
        return '';
      });

      await check('ST-early-unknown', 'ad link to a product that does not exist (catalogue HELD): a loading view, never "not found" too early; "not found" once the catalogue arrived', async () => {
        await open('/product/p-does-not-exist-123');
        await t.waitFor(`window.__heldCount > 0`, 30_000, 'catalogue requested');
        await sleep(2500);
        must(!(await t.evaluate(`document.body.innerText.includes('المنتج غير موجود')`)), '"not found" shown before the catalogue arrived');
        must(!(await t.evaluate(`!!document.querySelector('[data-testid=product-price]')`)), 'a product shown for an unknown id');
        await t.evaluate(`window.__releaseCatalogue()`);
        await t.waitFor(`document.body.innerText.includes('المنتج غير موجود')`, 30_000, '"not found" after the catalogue');
        return '';
      });

      await check('ST-early-other-product', 'after the ad product, the visitor opens ANOTHER product while the catalogue is still held: a loading view (no wrong product); both right once it arrives', async () => {
        await open('/product/p-simple');
        await t.waitFor(`document.querySelector('main h1')?.textContent?.trim() === 'دفتر' && !window.__released`, 30_000, 'ad product shown early');
        await t.evaluate(`location.hash = '#/product/p-empty-variants'; true`);
        await sleep(1500);
        const h = await t.evaluate(`document.querySelector('main h1')?.textContent?.trim() || ''`);
        must(h !== 'دفتر', 'the previous product is still shown for another link');
        must(!(await t.evaluate(`document.body.innerText.includes('المنتج غير موجود')`)), '"not found" before the catalogue');
        await t.evaluate(`window.__releaseCatalogue()`);
        await t.waitFor(`document.querySelector('main h1')?.textContent?.trim() === 'مسطرة'`, 30_000, 'the second product after the catalogue');
        await t.evaluate(`history.back(); true`);
        await t.waitFor(`document.querySelector('main h1')?.textContent?.trim() === 'دفتر'`, 15_000, 'back to the first one');
        return '';
      });
    } finally {
      if (hookId) await t.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: hookId }).catch(() => {});
      await t.close();
    }
  }

  console.log(`[inner] store: ${results.filter((r) => r.ok).length}/${results.length} checks passed; screenshots in ${shots}`);
  return results;
}
