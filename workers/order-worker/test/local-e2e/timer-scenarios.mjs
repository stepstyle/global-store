// E2E_SUITE=timer — LOCAL ONLY: the offer timer (siteSettings/offerTimer) on the REAL web app (Vite) + the Firestore and
// Auth emulators with firebase/firestore.rules.offer-timer. Nothing here talks to production.
//   - off by default (no document): nothing shown
//   - a customer has no switch and the rules refuse a customer's / a guest's write
//   - the admin switches it on in the dashboard: the start = server time; every visitor sees the same clock
//   - reload, ANOTHER DEVICE (a second browser with its own profile), the end of a cycle (rollover without a reload)
//   - switch off -> gone everywhere; switch on again -> a NEW 12-hour cycle
//   - phone layout: in the page flow (never fixed), covers no product image / button, not the cookie bar, not on the
//     product page (buy bar untouched), no horizontal overflow
//   - prices, discounts and every other document (wheel included) unchanged; the wording is "periodic", no "ends" claim
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = 3600 * 1000;
const CYCLE = 12 * H;
const SET_VAL = `const setVal = (el, v) => {
  if (!el) throw new Error('field not found');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};`;
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const DESKTOP = { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false };
const TIMER = `document.querySelector('[data-testid=offer-timer]')`;
const LEFT = `(${TIMER}?.dataset.left || '')`;
const secs = (hms) => { const m = /^(\d\d):(\d\d):(\d\d)$/.exec(hms || ''); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : NaN; };
/** what the clock must show at `now` (independent copy of the rule: the test must not borrow the code it checks) */
const expectedLeft = (startMs, now) => { const into = (((now - startMs) % CYCLE) + CYCLE) % CYCLE; return Math.ceil((CYCLE - into) / 1000); };
const ms = (v) => (v instanceof Date ? v.getTime() : typeof v === 'string' ? Date.parse(v) : NaN);
// words that would announce a real discount ending (must never appear in the strip)
const FORBIDDEN = ['ينتهي العرض', 'ينتهي الخصم', 'آخر فرصة', 'تنتهي العروض', 'ينتهي التخفيض', 'ends soon', 'last chance', 'offer ends'];
const PRICES = `[...document.querySelectorAll('[data-testid=card-price],[data-testid=card-original-price],[data-testid=card-sale-badge]')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim())`;

export async function runTimerScenarios(ctx) {
  mkdirSync(ctx.shotsDir, { recursive: true });
  const results = [];
  const record = (id, name, ok, detail = '') => {
    results.push({ id, name, ok, ...(ok ? {} : { error: detail }) });
    console.log(`${ok ? '✔' : '✖'} ${id} ${name}${ok ? '' : `\n    ${detail}`}`);
  };
  const check = async (id, name, fn) => {
    try { await fn(); record(id, name, true); } catch (e) { record(id, name, false, String(e?.message || e).split('\n')[0]); }
  };
  const must = (c, msg) => { if (!c) throw new Error(msg); };
  const shot = async (t, name, full = false) => {
    await sleep(500);
    const r = await t.send('Page.captureScreenshot', { format: 'jpeg', quality: 75, captureBeyondViewport: full });
    writeFileSync(join(ctx.shotsDir, `${name}.jpg`), Buffer.from(r.data, 'base64'));
  };
  const prep = async (t, vp) => {
    await t.send('Emulation.setDeviceMetricsOverride', vp);
    if (vp.mobile) await t.send('Emulation.setTouchEmulationEnabled', { enabled: true }).catch(() => {});
    await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__tmErrs = []; addEventListener('error', (e) => window.__tmErrs.push(String(e.message).slice(0, 160))); addEventListener('unhandledrejection', (e) => window.__tmErrs.push('rejection ' + String(e.reason && (e.reason.message || e.reason)).slice(0, 160))); if (!localStorage.getItem('language')) localStorage.setItem('language', 'ar');` });
  };
  const visit = async (t, hash) => {
    await t.navigate(`${ctx.base}/?nocart=1&r=${Date.now()}#${hash}`);
    // the catalogue is on screen (the strip sits next to the offers; give its one GET time to land)
    await t.waitFor(`document.querySelectorAll('[data-testid=card-price]').length > 0 || !!document.querySelector('[data-testid=campaign-grid],[data-testid=campaign-empty]') || location.hash.startsWith('#/product/')`, 30_000, `page ${hash}`);
    await sleep(1500);
  };
  const timerDoc = async () => ctx.get('siteSettings/offerTimer');
  const errs = async (t) => t.evaluate(`(window.__tmErrs || []).filter((e) => !/ResizeObserver/.test(e)).slice(0, 4)`);
  const signIn = async (t, email, password) => {
    await t.send('Storage.clearDataForOrigin', { origin: ctx.base, storageTypes: 'indexeddb' });
    await t.navigate(`${ctx.base}/?nocart=1&r=${Date.now()}#/login`);
    await t.waitFor(`(() => { const f = document.querySelector('input[type=password]')?.form; return !!f && !!f.querySelector('input[type=email]') && !f.querySelector('button[type=submit]')?.disabled; })()`, 30_000, 'login form');
    await t.evaluate(`(() => { ${SET_VAL}
      setVal(document.querySelector('input[type=password]')?.form.querySelector('input[type=email]'), ${JSON.stringify(email)});
      setVal(document.querySelector('input[type=password]'), ${JSON.stringify(password)});
      return true; })()`);
    await sleep(150);
    await t.evaluate(`document.querySelector('input[type=password]')?.form.requestSubmit(); true`);
    await t.waitFor(`location.hash === '#/' || location.hash === '' || location.hash === '#/admin' || location.hash === '#/account'`, 30_000, 'redirect after sign-in');
  };
  const openAdminOrders = async (t) => {
    await t.evaluate(`if (location.hash !== '#/admin') location.hash = '#/admin'; true`);
    await t.waitFor(`document.body.innerText.includes('إدارة الطلبات')`, 30_000, 'dashboard');
    await t.evaluate(`[...document.querySelectorAll('h1 + div button')][2].click(); true`);
  };
  const toggleTo = async (t, on) => {
    const SW = `document.querySelector('[data-testid=admin-offer-timer-toggle]')`;
    await t.waitFor(`!!${SW} && !${SW}.disabled`, 20_000, 'switch ready');
    must((await t.evaluate(`${SW}.getAttribute('aria-checked')`)) === String(!on), `switch not ${on ? 'off' : 'on'} before the click`);
    await t.evaluate(`window.__confirmed = 0; window.confirm = () => { window.__confirmed++; return true; }; ${SW}.click(); true`);
    await t.waitFor(`${SW}.getAttribute('aria-checked') === '${on}' && !${SW}.disabled`, 20_000, `switch ${on ? 'on' : 'off'}`);
    await sleep(800);
    return t.evaluate('window.__confirmed');
  };

  // ---------------------------------------------------------------- TIMER_PREVIEW=1: the product-page timer look (screenshots only)
  if (process.env.TIMER_PREVIEW) {
    const admin0 = await ctx.openTab();
    await prep(admin0, DESKTOP);
    await signIn(admin0, ctx.admin.email, ctx.admin.password);
    await openAdminOrders(admin0);
    await admin0.waitFor(`!!document.querySelector('[data-testid=admin-offer-timer]')`, 20_000, 'switch card');
    await toggleTo(admin0, true);
    const IGUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 337.0.0.0.0 (iPhone12,8; iOS 17_5; ar_JO; ar; scale=2.00; 750x1334; 0)';
    const views = [['phone', PHONE, null], ['small-phone-instagram', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true }, IGUA], ['desktop', DESKTOP, null]];
    for (const [vname, vp, ua] of views) {
      const t = await ctx.openTab2();
      await prep(t, vp);
      if (ua) await t.send('Emulation.setUserAgentOverride', { userAgent: ua });
      // a still picture: the 0.28 s digit slide is frozen so no digit is caught half-way (the page itself is unchanged)
      await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      for (const d of ['final']) {
        await t.navigate(`${ctx.base}/?nocart=1&r=${Date.now()}#/`);
        await t.evaluate(`localStorage.setItem('cookie_consent_v1', 'rejected'); true`);
        await visit(t, '/product/sc-bag');
        await t.waitFor(`!!document.querySelector('[data-testid=offer-timer]')`, 15_000, 'timer');
        await t.evaluate(`document.querySelector('[data-testid=wheel-popup] button[aria-label="إغلاق"]')?.click(); document.querySelector('[data-testid=cookie-bar] button')?.click(); true`);
        await sleep(400);
        // the price at the top of the screen: is the add-to-cart button still on the first screen?
        const M = await t.evaluate(`(() => { const pb = document.querySelector('[data-testid=product-price-block]'); scrollTo(0, pb.getBoundingClientRect().top + scrollY - ${vp.mobile ? 160 : 190});
          const tm = document.querySelector('[data-testid=offer-timer]').getBoundingClientRect();
          const add = [...document.querySelectorAll('button')].find((b) => /أضف للسلة/.test(b.textContent) && !b.closest('[data-testid=product-buy-bar]')).getBoundingClientRect();
          return { h: Math.round(tm.height), w: Math.round(tm.width), addBottom: Math.round(add.bottom), vh: innerHeight, overflow: document.documentElement.scrollWidth - innerWidth }; })()`);
        console.log(`[preview] ${vname} design ${d}: timer ${M.w}x${M.h}px, add-to-cart bottom ${M.addBottom}/${M.vh}px, overflow ${M.overflow}px`);
        // digit order on screen, left to right (must read hh : mm : ss like a clock)
        const O = await t.evaluate(`(() => { const box = document.querySelector('[data-testid=offer-timer-left]');
          const parts = [...box.querySelectorAll('.pot-tick')].map((e) => ({ v: e.textContent, x: Math.round(e.getBoundingClientRect().left) })).sort((a, b) => a.x - b.x).map((p) => p.v);
          return { dirAttr: box.getAttribute('dir'), dir: getComputedStyle(box).direction, order: parts.join(':'), left: document.querySelector('[data-testid=offer-timer]').dataset.left }; })()`);
        console.log(`[preview] ${vname} digit order ${JSON.stringify(O)}`);
        await sleep(1300);
        await shot(t, `design-${d}-${vname}`);
      }
      await t.close();
    }
    await admin0.close();
    return [{ id: 'PREVIEW', name: 'timer look captured', ok: true }];
  }

  const before = await ctx.dumpAll();
  const admin = await ctx.openTab();
  const visitor = await ctx.openTab();
  const device2 = await ctx.openTab2();
  await prep(admin, DESKTOP);
  await prep(visitor, PHONE);
  await prep(device2, DESKTOP);
  let offersPricesBefore = null;
  let liveOffMs = NaN; let liveOnMs = NaN;
  let startAt = NaN;

  // ---------------------------------------------------------------- TM01 off by default
  await check('TM01', 'no document yet: no timer on the home, offers or campaign page; nothing written by visiting', async () => {
    must((await timerDoc()) === null, 'document exists before the test');
    for (const h of ['/', '/offers', '/campaign']) {
      await visit(visitor, h);
      must(!(await visitor.evaluate(`!!${TIMER}`)), `timer shown on ${h}`);
    }
    offersPricesBefore = await visitor.evaluate(`(location.hash = '#/offers', new Promise((r) => setTimeout(() => r(${PRICES}), 1500)))`);
    must(offersPricesBefore.length > 0, 'no prices on the offers page');
    must((await timerDoc()) === null, 'a visit created the document');
  });

  // ---------------------------------------------------------------- TM02 a customer cannot switch it
  await check('TM02', 'a customer: no switch in the dashboard page; the rules refuse a customer\'s and a guest\'s write', async () => {
    const c = await ctx.customer();
    const t = await ctx.openTab();
    try {
      await prep(t, DESKTOP);
      await signIn(t, c.email, c.password);
      await t.evaluate(`location.hash = '#/admin'; true`);
      await sleep(5000);
      must(!(await t.evaluate(`!!document.querySelector('[data-testid=admin-offer-timer]')`)), 'the customer sees the switch');
      const fields = { enabled: { booleanValue: true }, startedAt: { timestampValue: new Date().toISOString() }, cycleHours: { integerValue: '12' }, updatedAt: { timestampValue: new Date().toISOString() }, updatedBy: { stringValue: c.uid } };
      const sc = await ctx.writeAs(c.idToken, 'siteSettings/offerTimer', fields);
      const sg = await ctx.writeAs('', 'siteSettings/offerTimer', { ...fields, updatedBy: { stringValue: 'guest' } });
      must([401, 403].includes(sc), `customer write status ${sc}`);
      must([401, 403].includes(sg), `guest write status ${sg}`);
      must((await timerDoc()) === null, 'the document was written');
      await t.send('Storage.clearDataForOrigin', { origin: ctx.base, storageTypes: 'indexeddb' });
    } finally { await t.close(); }
  });

  // ---------------------------------------------------------------- TM03 the admin switches it on
  await check('TM03', 'admin switches ON (with a confirmation): enabled, start = server time now, 12 h, updatedBy = admin', async () => {
    await signIn(admin, ctx.admin.email, ctx.admin.password);
    await openAdminOrders(admin);
    await admin.waitFor(`!!document.querySelector('[data-testid=admin-offer-timer]')`, 20_000, 'switch card');
    await shot(admin, 'admin-01-switch-off');
    const t0 = Date.now();
    const confirmed = await toggleTo(admin, true);
    must(confirmed === 1, `confirmation asked ${confirmed} times`);
    const d = await timerDoc();
    startAt = ms(d?.startedAt);
    must(d?.enabled === true && d.cycleHours === 12 && d.updatedBy === ctx.ownerUid, `doc ${JSON.stringify(d)}`);
    must(Math.abs(startAt - t0) < 15_000, `start ${new Date(startAt).toISOString()} vs now ${new Date(t0).toISOString()}`);
    const adminLeft = await admin.evaluate(`document.querySelector('[data-testid=admin-offer-timer-left] bdi')?.textContent || ''`);
    must(secs(adminLeft) >= 12 * 3600 - 30, `admin shows ${adminLeft}`);
    await shot(admin, 'admin-02-switch-on');
  });

  // ---------------------------------------------------------------- TM04 a visitor sees it
  await check('TM04', 'visitor (phone): the strip shows the same clock as the server start; periodic wording, no "ends" claim', async () => {
    await visit(visitor, '/');
    await visitor.waitFor(`!!${TIMER}`, 15_000, 'timer on home');
    const left = secs(await visitor.evaluate(LEFT));
    const exp = expectedLeft(startAt, Date.now());
    must(Math.abs(left - exp) <= 2, `left ${left}s vs expected ${exp}s`);
    const text = await visitor.evaluate(`${TIMER}.innerText + ' ' + ${TIMER}.getAttribute('aria-label')`);
    must(text.includes('دورة العروض تتجدد بعد') && text.includes('مؤقت دوري يتجدد تلقائيًا كل 12 ساعة') && text.includes('ولا يعني انتهاء الخصومات'), `text: ${text}`);
    const bad = FORBIDDEN.filter((w) => text.toLowerCase().includes(w.toLowerCase()));
    must(!bad.length, `forbidden wording: ${bad.join(', ')}`);
    must(!(await errs(visitor)).length, `errors: ${(await errs(visitor)).join(' | ')}`);
    await visitor.evaluate(`${TIMER}.scrollIntoView({ block: 'center' }); true`);
    await shot(visitor, 'phone-01-home-timer');
  });

  // ---------------------------------------------------------------- TM05 reload
  await check('TM05', 'reload: the clock continues (not reset to 12:00:00)', async () => {
    await sleep(3000);
    await visitor.reload();
    await visitor.waitFor(`!!${TIMER}`, 20_000, 'timer after reload');
    const left = secs(await visitor.evaluate(LEFT));
    const exp = expectedLeft(startAt, Date.now());
    must(Math.abs(left - exp) <= 2, `after reload ${left}s vs expected ${exp}s`);
    must(left < 12 * 3600 - 2, `reset to ${left}s`);
  });

  // ---------------------------------------------------------------- TM06 another device
  await check('TM06', 'another device (second browser, own profile, desktop): the same time as the phone (±2 s)', async () => {
    await visit(device2, '/offers');
    await device2.waitFor(`!!${TIMER}`, 15_000, 'timer on device 2');
    const [a, b] = await Promise.all([device2.evaluate(LEFT), visitor.evaluate(LEFT)]);
    must(Math.abs(secs(a) - secs(b)) <= 2, `device2 ${a} vs phone ${b}`);
    must(Math.abs(secs(a) - expectedLeft(startAt, Date.now())) <= 2, `device2 ${a} vs expected`);
    await shot(device2, 'desktop-01-offers-timer');
    await visit(device2, '/');
    await device2.waitFor(`!!${TIMER}`, 15_000, 'timer on device 2 home');
    await device2.evaluate(`${TIMER}.scrollIntoView({ block: 'center' }); true`);
    await shot(device2, 'desktop-02-home-timer');
  });

  // ---------------------------------------------------------------- TM07 offers + campaign pages, prices unchanged
  await check('TM07', 'offers and campaign pages show it (dark strip); every offer price / badge exactly as before', async () => {
    await visit(visitor, '/offers');
    await visitor.waitFor(`!!${TIMER}`, 15_000, 'timer on offers');
    const after = await visitor.evaluate(PRICES);
    must(JSON.stringify(after) === JSON.stringify(offersPricesBefore), `prices changed: ${JSON.stringify(offersPricesBefore).slice(0, 120)} -> ${JSON.stringify(after).slice(0, 120)}`);
    await shot(visitor, 'phone-02-offers-timer');
    await visit(visitor, '/campaign');
    await visitor.waitFor(`!!${TIMER}`, 15_000, 'timer on campaign');
    await shot(visitor, 'phone-03-campaign-timer');
  });

  // ---------------------------------------------------------------- TM08 end of a cycle
  let rolledStart = NaN;
  await check('TM08', 'end of a cycle: 00:00:0x -> a new 12:00:00 cycle on the open page, no reload, no write', async () => {
    rolledStart = Date.now() - CYCLE + 6000;
    await ctx.put('siteSettings/offerTimer', { enabled: true, startedAt: new Date(rolledStart), cycleHours: 12, updatedAt: new Date(), updatedBy: ctx.ownerUid });
    await visit(visitor, '/');
    await visitor.waitFor(`!!${TIMER}`, 15_000, 'timer');
    const near = secs(await visitor.evaluate(LEFT));
    must(near >= 0 && near <= 6, `near the end: ${near}s`);
    await visitor.evaluate(`${TIMER}.scrollIntoView({ block: 'center' }); true`);
    await shot(visitor, 'phone-04-cycle-ending');
    const docBefore = JSON.stringify(await timerDoc());
    await visitor.waitFor(`(() => { const s = ${LEFT}; return s >= '11:59:50'; })()`, 15_000, 'rollover');
    const rolled = secs(await visitor.evaluate(LEFT));
    must(rolled >= 12 * 3600 - 10 && rolled <= 12 * 3600, `after rollover ${rolled}s`);
    must(JSON.stringify(await timerDoc()) === docBefore, 'something was written at the end of the cycle');
    await shot(visitor, 'phone-05-new-cycle');
  });

  // ---------------------------------------------------------------- TM09 switch off
  await check('TM09', 'admin switches OFF: the strip disappears LIVE (no reload) on the open phone and other-device pages; start kept', async () => {
    // both visitors are looking at the strip when the admin switches off
    await visit(visitor, '/');
    await visitor.waitFor(`!!${TIMER}`, 15_000, 'timer before off (phone)');
    await visit(device2, '/offers');
    await device2.waitFor(`!!${TIMER}`, 15_000, 'timer before off (device 2)');
    await visitor.evaluate('window.__noReload = 1; true');
    await device2.evaluate('window.__noReload = 1; true');
    const tOff = Date.now();
    const confirmed = await toggleTo(admin, false);
    await visitor.waitFor(`!${TIMER}`, 15_000, 'phone: strip gone without reload');
    await device2.waitFor(`!${TIMER}`, 15_000, 'device 2: strip gone without reload');
    liveOffMs = Date.now() - tOff;
    must((await visitor.evaluate('window.__noReload')) === 1 && (await device2.evaluate('window.__noReload')) === 1, 'a page was reloaded');
    must(confirmed === 0, 'a confirmation was asked to switch off');
    const d = await timerDoc();
    must(d?.enabled === false, `doc ${JSON.stringify(d)}`);
    must(ms(d.startedAt) === rolledStart, `start changed on switch off: ${d.startedAt}`);
    for (const [t, h] of [[visitor, '/'], [visitor, '/offers'], [visitor, '/campaign'], [device2, '/']]) {
      await visit(t, h);
      must(!(await t.evaluate(`!!${TIMER}`)), `still shown on ${h}`);
    }
    await shot(admin, 'admin-03-switch-off-again');
    await shot(visitor, 'phone-06-timer-off');
  });

  // ---------------------------------------------------------------- TM10 switch on again
  await check('TM10', 'admin switches ON again: a NEW cycle (~12:00:00) appears LIVE on the open pages of both devices', async () => {
    await visit(visitor, '/');
    await visit(device2, '/offers');
    must(!(await visitor.evaluate(`!!${TIMER}`)) && !(await device2.evaluate(`!!${TIMER}`)), 'shown while off');
    await visitor.evaluate('window.__noReload = 1; true');
    await device2.evaluate('window.__noReload = 1; true');
    const t0 = Date.now();
    await toggleTo(admin, true);
    const d = await timerDoc();
    startAt = ms(d?.startedAt);
    must(d?.enabled === true && startAt > rolledStart && Math.abs(startAt - t0) < 15_000, `doc ${JSON.stringify(d)}`);
    await visitor.waitFor(`!!${TIMER}`, 15_000, 'phone: strip back without reload');
    await device2.waitFor(`!!${TIMER}`, 15_000, 'device 2: strip back without reload');
    liveOnMs = Date.now() - t0;
    must((await visitor.evaluate('window.__noReload')) === 1 && (await device2.evaluate('window.__noReload')) === 1, 'a page was reloaded');
    const [a, b] = await Promise.all([visitor.evaluate(LEFT), device2.evaluate(LEFT)]);
    must(secs(a) >= 12 * 3600 - 40 && Math.abs(secs(a) - secs(b)) <= 2, `phone ${a}, device2 ${b}`);
  });

  // ---------------------------------------------------------------- TM11 phone layout
  await check('TM11', 'phone layout: in the page flow, overlaps no image / button / link, not the cookie bar, no overflow; on the product page only under a real discount, between the price and the add-to-cart button', async () => {
    const LAYOUT = `(() => {
      const t = ${TIMER};
      if (!t) return { missing: true };
      const fixedUp = []; for (let e = t; e && e !== document.body; e = e.parentElement) { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'sticky') fixedUp.push(e.tagName + '.' + p); }
      const r = t.getBoundingClientRect();
      const hits = [...document.querySelectorAll('img, button, a, input, [data-testid=card-price]')].filter((e) => !t.contains(e) && !e.contains(t) && !e.closest('[data-testid=cookie-bar]') && getComputedStyle(e).visibility !== 'hidden').map((e) => ({ e, q: e.getBoundingClientRect() }))
        .filter(({ q }) => q.width > 2 && q.height > 2 && Math.min(r.right, q.right) - Math.max(r.left, q.left) > 1 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 1)
        .map(({ e }) => e.tagName + (e.getAttribute('data-testid') ? '[' + e.getAttribute('data-testid') + ']' : ''));
      const overflow = Math.max(0, Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth);
      return { fixedUp, hits, overflow, w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth };
    })()`;
    for (const h of ['/', '/offers', '/campaign']) {
      await visit(visitor, h);
      await visitor.waitFor(`!!${TIMER}`, 15_000, `timer on ${h}`);
      const L = await visitor.evaluate(LAYOUT);
      must(!L.fixedUp.length, `${h}: fixed/sticky ${L.fixedUp.join(',')}`);
      must(!L.hits.length, `${h}: overlaps ${L.hits.join(', ')}`);
      must(L.overflow <= 1, `${h}: horizontal overflow ${L.overflow}px`);
      must(L.w <= L.vw && L.h < 140, `${h}: size ${L.w}x${L.h}`);
      // the cookie bar (visible: no choice made in this profile) stays on top and fully readable
      await visitor.evaluate(`${TIMER}.scrollIntoView({ block: 'end' }); true`);
      await sleep(300);
      const cookie = await visitor.evaluate(`(() => { const c = document.querySelector('[data-testid=cookie-bar]'); if (!c) return 'none'; const q = c.getBoundingClientRect(); const pts = [[q.left + q.width / 2, q.top + q.height / 2], [q.left + 20, q.top + 12], [q.right - 20, q.bottom - 12]]; return pts.every(([x, y]) => { const e = document.elementFromPoint(x, y); return !e || !${TIMER}.contains(e); }) ? 'ok' : 'covered'; })()`);
      must(cookie !== 'covered', `${h}: the timer covers the cookie bar`);
      if (h === '/') {
        must(cookie === 'ok', 'cookie bar not shown on the first visit of this profile (test precondition)');
        await shot(visitor, 'phone-07-timer-with-cookie-bar');
      }
    }
    // the product page: the strip only under a REAL discount, right below the price block and above the add-to-cart
    // button; the mobile buy bar stays clickable; ONE plain GET of the timer document per page load
    for (const [t, tag] of [[visitor, 'phone'], [device2, 'desktop']]) {
      await visit(t, `/product/sc-bag`); // a seeded showcase product on offer (store-scenarios SHOWCASE: 18 instead of 24)
      await t.waitFor(`!!document.querySelector('[data-testid=product-price-block]')`, 20_000, `${tag}: product page`);
      await t.waitFor(`!!${TIMER}`, 15_000, `${tag}: timer on the discounted product`);
      await t.evaluate(`${TIMER}.scrollIntoView({ block: 'center' }); true`);
      await sleep(400);
      const P = await t.evaluate(`(() => {
        const tm = ${TIMER}, pb = document.querySelector('[data-testid=product-price-block]');
        const add = [...document.querySelectorAll('main button, button')].find((b) => /أضف للسلة|Add to Cart/.test(b.textContent) && !b.closest('[data-testid=product-buy-bar]'));
        const r = tm.getBoundingClientRect(), p = pb.getBoundingClientRect(), a = add ? add.getBoundingClientRect() : null;
        const hits = [...document.querySelectorAll('img, button, a, input')].filter((e) => !tm.contains(e) && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[data-testid=product-buy-bar]')).map((e) => ({ e, q: e.getBoundingClientRect() }))
          .filter(({ q }) => q.width > 2 && q.height > 2 && Math.min(r.right, q.right) - Math.max(r.left, q.left) > 1 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 1).map(({ e }) => e.tagName);
        const fixedUp = []; for (let e = tm; e && e !== document.body; e = e.parentElement) { const s = getComputedStyle(e).position; if (s === 'fixed' || s === 'sticky') fixedUp.push(e.tagName); }
        return { afterPrice: r.top >= p.bottom - 1, beforeAdd: !!a && r.bottom <= a.top + 1, gapPrice: Math.round(r.top - p.bottom), gapAdd: a ? Math.round(a.top - r.bottom) : null,
          domOrder: !!(pb.compareDocumentPosition(tm) & Node.DOCUMENT_POSITION_FOLLOWING) && !!add && !!(tm.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING),
          hits, fixedUp, overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth), w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth,
          price: document.querySelector('[data-testid=product-price]')?.textContent.trim(), orig: document.querySelector('[data-testid=product-original-price]')?.textContent.trim(),
          gets: performance.getEntriesByType('resource').filter((e) => /siteSettings\\/offerTimer/.test(e.name)).length };
      })()`);
      must(P.afterPrice && P.beforeAdd && P.domOrder, `${tag}: not between the price and the add-to-cart button ${JSON.stringify(P)}`);
      must(!P.hits.length && !P.fixedUp.length && P.overflow <= 1 && P.w <= P.vw && P.h < 140, `${tag}: layout ${JSON.stringify(P)}`);
      must(/18/.test(P.price) && /24/.test(P.orig), `${tag}: price changed ${P.price} / ${P.orig}`);
      must(P.gets <= 1, `${tag}: ${P.gets} plain reads of the timer document on one page load`);
      if (tag === 'phone') {
        // the page's own buy controls are on screen here: the fixed bar steps away (never over the options / quantity)
        await sleep(400);
        must(await t.evaluate(`document.querySelector('[data-testid=product-buy-bar]')?.dataset.away === '1'`), 'buy bar shown over the page\'s own buy controls');
        // scrolled past them: the bar is back, clickable, not covered
        await t.evaluate(`scrollTo(0, document.documentElement.scrollHeight); true`);
        await t.waitFor(`document.querySelector('[data-testid=product-buy-bar]')?.dataset.away === '0'`, 5_000, 'buy bar back below the buy controls');
        await sleep(400);
        const top = await t.evaluate(`(() => { const b = document.querySelector('[data-testid=product-buy-bar-add]').getBoundingClientRect(); const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!e && !!e.closest('[data-testid=product-buy-bar]'); })()`);
        must(top, 'buy button covered');
        await t.evaluate(`scrollTo(0, 0); true`);
      }
      await shot(t, `${tag}-08-product-discount-timer`);
      // a product WITHOUT a discount: no strip
      await visit(t, `/product/sc-geometry`);
      await t.waitFor(`!!document.querySelector('[data-testid=product-price-block]')`, 20_000, `${tag}: product without discount`);
      await sleep(1500);
      must(!(await t.evaluate(`!!${TIMER}`)), `${tag}: timer on a product without a discount`);
      must(!(await t.evaluate(`!!document.querySelector('[data-testid=product-original-price]')`)), `${tag}: sc-geometry shows a discount`);
      if (tag === 'phone') await shot(t, 'phone-08b-product-no-discount-no-timer');
    }
  });

  // ---------------------------------------------------------------- TM15 product page in Instagram / Facebook, live switch off
  const IG_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 337.0.0.0.0 (iPhone14,5; iOS 17_5; ar_JO; ar; scale=3.00; 1170x2532; 0)';
  const FB_UA = 'Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.165 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/470.0.0.40.79;]';

  // ---------------------------------------------------------------- TM12 English
  await check('TM12', 'English: the same periodic wording, no "ends" claim', async () => {
    await device2.evaluate(`localStorage.setItem('language', 'en'); true`);
    await visit(device2, '/offers');
    await device2.waitFor(`!!${TIMER}`, 15_000, 'timer (en)');
    const text = await device2.evaluate(`${TIMER}.innerText`);
    must(/Offers cycle renews in/.test(text) && /periodic timer that restarts every 12 hours; it does not mean the listed discounts end/.test(text), `text: ${text}`);
    const bad = FORBIDDEN.filter((w) => text.toLowerCase().includes(w.toLowerCase()));
    must(!bad.length, `forbidden wording: ${bad.join(', ')}`);
    await shot(device2, 'desktop-03-offers-en');
    await device2.evaluate(`localStorage.setItem('language', 'ar'); true`);
  });

  // ---------------------------------------------------------------- TM14 a phone with a WRONG clock
  await check('TM14', 'a device whose clock is 3 hours AHEAD shows the same time as everybody (site Date header reference)', async () => {
    const t = await ctx.openTab2();
    try {
      await prep(t, PHONE);
      await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const OFF = 3 * 3600e3; const R = Date; const now = () => R.now() + OFF;
        class D extends R { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } }
        window.Date = D; })();` });
      await visit(t, '/');
      const skew = await t.evaluate('Date.now()') - Date.now();
      must(Math.abs(skew - 3 * 3600e3) < 5000, `clock not shifted in the page (${skew} ms)`);
      await t.waitFor(`!!${TIMER}`, 15_000, 'timer (wrong clock)');
      await sleep(2500); // the reference answer lands right after the first paint
      await visit(visitor, '/'); // the normal phone back on a page with the strip
      await visitor.waitFor(`!!${TIMER}`, 15_000, 'timer (normal phone)');
      const [w, p] = await Promise.all([t.evaluate(LEFT), visitor.evaluate(LEFT)]);
      const exp = expectedLeft(startAt, Date.now());
      must(Math.abs(secs(w) - exp) <= 2, `wrong-clock phone ${w} vs expected ${exp}s`);
      must(Math.abs(secs(w) - secs(p)) <= 2, `wrong-clock phone ${w} vs normal phone ${p}`);
      await t.evaluate(`${TIMER}.scrollIntoView({ block: 'center' }); true`);
      await shot(t, 'phone-09-wrong-clock-corrected');
    } finally { await t.close(); }
  });

  await check('TM15', 'product page in Instagram (iPhone) and Facebook (Android) in-app browsers: strip under the price; admin switch OFF removes it LIVE', async () => {
    const tabs = [];
    try {
      for (const [ua, tag] of [[IG_UA, 'instagram'], [FB_UA, 'facebook']]) {
        const t = await ctx.openTab2();
        tabs.push(t);
        await prep(t, PHONE);
        await t.send('Emulation.setUserAgentOverride', { userAgent: ua });
        await visit(t, '/product/sc-bag');
        must((await t.evaluate('navigator.userAgent')).includes(tag === 'instagram' ? 'Instagram' : 'FB_IAB'), `${tag}: UA not applied`);
        await t.waitFor(`!!${TIMER}`, 15_000, `${tag}: timer on the discounted product`);
        const ok = await t.evaluate(`(() => { const r = ${TIMER}.getBoundingClientRect(), p = document.querySelector('[data-testid=product-price-block]').getBoundingClientRect(); return r.top >= p.bottom - 1 && r.width <= innerWidth && document.documentElement.scrollWidth - innerWidth <= 1; })()`);
        must(ok, `${tag}: placement / overflow`);
        await t.evaluate(`${TIMER}.scrollIntoView({ block: 'center' }); window.__noReload = 1; true`);
        await shot(t, `phone-10-product-${tag}`);
      }
      const confirmed = await toggleTo(admin, false);
      must(confirmed === 0, 'a confirmation was asked to switch off');
      for (const t of tabs) await t.waitFor(`!${TIMER}`, 15_000, 'product page: strip gone without reload');
      for (const t of tabs) {
        must((await t.evaluate('window.__noReload')) === 1, 'a product page was reloaded');
        must(/18/.test(await t.evaluate(`document.querySelector('[data-testid=product-price]').textContent`)), 'price changed after switch off');
        const e = await errs(t); must(!e.length, `page errors: ${e.join(' | ')}`);
      }
      await shot(tabs[0], 'phone-11-product-timer-off');
      must((await timerDoc())?.enabled === false, 'document not off');
    } finally { for (const t of tabs) await t.close().catch(() => {}); }
  });

  // ---------------------------------------------------------------- TM13 nothing else changed
  await check('TM13', 'every other document unchanged (products, prices, discounts, wheel, roles); only siteSettings/offerTimer + the test customer', async () => {
    const after = await ctx.dumpAll();
    const changed = []; const aggregate = [];
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (k === 'siteSettings/offerTimer') continue;
      if (!(k in before) && k.startsWith('users/') && after[k].includes('زبون اختبار')) continue; // the TM02 customer
      if (/^publicCatalogue\/part-\d+$/.test(k)) { aggregate.push(k); continue; } // checked below: an exact copy of products
      if (before[k] !== after[k]) changed.push(k);
    }
    // the admin's dashboard rebuilt the PUBLIC CATALOGUE AGGREGATE (2026-12-23): allowed only as an exact copy of the
    // (unchanged) products — same ids, same data
    if (aggregate.length) {
      const { decodePlainFields } = await import('../../../../src/services/productEarly.ts');
      const { sameProducts } = await import('../../../../src/services/catalogueAggregate.ts');
      const inAgg = aggregate.flatMap((k) => JSON.parse(JSON.parse(after[k]).json.stringValue));
      const live = Object.keys(after).filter((k) => /^products\/[^/]+$/.test(k)).map((k) => ({ ...decodePlainFields(JSON.parse(after[k])), id: k.slice(9) }));
      if (!sameProducts(inAgg, live)) changed.push(`${aggregate.join(',')} (NOT an exact copy of products)`);
    }
    must(!changed.length, `changed: ${changed.slice(0, 8).join(', ')}`);
    for (const t of [admin, visitor, device2]) { const e = await errs(t); must(!e.length, `page errors: ${e.join(' | ')}`); }
  });

  for (const t of [admin, visitor, device2]) await t.close().catch(() => {});
  console.log(`[timer] live update: off reached both open pages in ${liveOffMs} ms, on in ${liveOnMs} ms (incl. the admin's save)`);
  return results;
}
