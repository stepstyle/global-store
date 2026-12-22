// Meta «Purchase» through the Conversions API — sent by the SERVER, only for a DELIVERED order (owner's decision
// 2026-12-22, docs/META-PURCHASE-DESIGN.md). Cash on delivery and CliQ alike.
//
// 1. Creation (src/orders.js): the ledger gets `metaMatch`, written ONCE with the ledger:
//      { consent: 'granted', fbp?, fbc?, ip?, ua?, at }  only when the customer's browser had the cookie consent
//      { consent: 'none' }                                otherwise (refused, no choice, old site, adopted order)
//    The browser never sends a name / phone / e-mail / address for this and the Worker never adds one.
// 2. Delivery (src/fulfilment.js, in the SAME atomic commit that marks the order delivered and deducts the stock):
//      ledger.metaPurchase = { eventId, value, currency, contents, numItems, deliveredAt, state, … }
//    written only if the ledger has none yet. state:
//      'pending'      will be sent by the cron (consent granted, sending switched on, a real value)
//      'no_consent'   recorded for the store's own net sales only; NEVER sent (no consent at order time)
//      'withdrawn'    the customer withdrew the consent later (POST /orders/meta-consent); never sent
//      'off'          META_CAPI_MODE=off when it was delivered; never sent (switching on later does not send old ones)
//      'not_sendable' no priced line / value <= 0
//    value = the PRODUCTS after every discount (volume discount + wheel discount), WITHOUT delivery: server prices from
//    the ledger (serverPricing.subtotal − serverPricing.discount), never the browser's numbers. Currency JOD.
// 3. Cron (sendPendingPurchases): claims ONE pending record at a time with a versioned commit ('sending' + lease),
//    POSTs it to Meta, then records 'sent' (or 'pending' again with a later retry time, 'failed' after the last try,
//    'expired' when the delivery is older than Meta accepts). A Meta outage only delays the event: it never blocks an
//    order, a delivery or the other cron jobs. The order / stock documents are never touched here.
// 4. Return after delivery (delivered -> cancelled, confirmReturn): same commit as the restock —
//    returnedAt / returnedValue / netValue 0; a record not sent yet is never sent ('returned'); nothing is sent to Meta
//    for a return (Meta has no refund event); the store's net sales are computed from these records (purchaseSummary).
// No duplicates: one record per order (written only when absent, inside the versioned delivery commit; delivered is
// final except a return, and a returned order can never be delivered again), one sender at a time (versioned claim),
// and a fixed event_id = "purchase_" + SHA-256(order id): a retry after a lost answer is de-duplicated by Meta.
// The order number itself never reaches Meta. The access token lives only in the Worker secret META_CAPI_TOKEN and is
// never logged or returned.
import { decodeFields, encodeFields, isConflict } from './firestore.js';
import { normalizeTrackingKey, hashTrackingKey, sameHex, TRACKING_KEY_HASH_RE } from './tracking.js';
import { ORDER_ID_RE } from './validate.js';
import { log } from './http.js';

const round3 = (n) => Math.round(n * 1000) / 1000;
// _fbp: fb.<subdomain index>.<creation ms>.<random>   _fbc: fb.<subdomain index>.<creation ms>.<fbclid>
export const FBP_RE = /^fb\.[0-2]\.\d{10,16}\.\d{1,32}$/;
export const FBC_RE = /^fb\.[0-2]\.\d{10,16}\.[A-Za-z0-9_-]{8,500}$/;
const IP_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]{2,45})$/;
export const SEND_STATES = Object.freeze(['pending', 'sending']);
/** Meta refuses website events older than 7 days: a record past this is closed as 'expired' instead of sent */
const MAX_EVENT_AGE_MS = 7 * 24 * 3_600_000 - 2 * 3_600_000;

async function sha256Hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** the Purchase event id: never the order number itself (the browser's OrderPlaced uses "order_" + the same hash) */
export const purchaseEventId = async (orderId) => `purchase_${await sha256Hex(orderId)}`;

/**
 * What the creation stores for matching (ledger.metaMatch). `raw` is the browser's { consent, fbp, fbc } sent NEXT to
 * the order (never part of it). Anything but an explicit consent = { consent: 'none' } and nothing else is kept.
 */
export function metaMatchFor(raw, { ip, ua, at = new Date() } = {}) {
  if (!raw || typeof raw !== 'object' || raw.consent !== 'granted') return { consent: 'none' };
  const out = { consent: 'granted', at };
  if (typeof raw.fbp === 'string' && FBP_RE.test(raw.fbp)) out.fbp = raw.fbp;
  if (typeof raw.fbc === 'string' && FBC_RE.test(raw.fbc)) out.fbc = raw.fbc;
  if (typeof ip === 'string' && IP_RE.test(ip)) out.ip = ip;
  if (typeof ua === 'string' && ua.length >= 8) out.ua = ua.slice(0, 400);
  return out;
}
/** the matching data removed, the consent decision kept (after sending, a return, a cancellation, a withdrawal) */
export const purgedMatch = (m, at, extra = {}) => ({ consent: m?.consent === 'granted' || m?.consent === 'withdrawn' ? m.consent : 'none', purgedAt: at, ...extra });
const hasMatchData = (m) => !!m && ['fbp', 'fbc', 'ip', 'ua'].some((k) => m[k] !== undefined && m[k] !== null);

/**
 * Ledger fields for a delivery (called inside changeOrderStatus' commit). {} when the ledger already has a record.
 * L = decoded ledger (stockPolicy on_delivery / on_acceptance: it carries orderLines + serverPricing).
 */
export async function deliveryFields(orderId, L, at, cfg) {
  if (L.metaPurchase) return {};
  const lines = (Array.isArray(L.orderLines) ? L.orderLines : []).filter((l) => l && l.gift !== true && Number(l.quantity) > 0 && Number(l.unitPrice) > 0);
  const sp = L.serverPricing || {};
  const value = round3(Math.max(0, Number(sp.subtotal) - Number(sp.discount || 0)));
  const consent = L.metaMatch?.consent === 'granted' ? 'granted' : L.metaMatch?.consent === 'withdrawn' ? 'withdrawn' : 'none';
  let state;
  if (!lines.length || !Number.isFinite(value) || !(value > 0)) state = 'not_sendable';
  else if (consent === 'withdrawn') state = 'withdrawn';
  else if (consent !== 'granted') state = 'no_consent';
  else if (cfg.metaCapi.mode === 'off') state = 'off';
  else state = 'pending';
  const record = {
    eventId: await purchaseEventId(orderId),
    value: Number.isFinite(value) ? value : 0,
    currency: cfg.currency,
    contents: lines.map((l) => ({ id: String(l.productId), quantity: Number(l.quantity), item_price: round3(Number(l.unitPrice)) })),
    numItems: lines.reduce((n, l) => n + Number(l.quantity), 0),
    deliveredAt: at,
    state,
    attempts: 0,
    nextAt: at,
    // the store's own accounting (every delivered order, sent to Meta or not)
    returnedValue: 0,
    netValue: Number.isFinite(value) ? value : 0,
  };
  // only a record that may still be sent keeps the matching data
  const fields = { metaPurchase: record };
  if (state !== 'pending' && hasMatchData(L.metaMatch)) fields.metaMatch = purgedMatch(L.metaMatch, at);
  return fields;
}

/** Ledger fields for a confirmed RETURN (delivered -> cancelled). Nothing is sent to Meta. */
export function returnFields(L, at) {
  const mp = L.metaPurchase;
  if (!mp) return {};
  const notSentYet = SEND_STATES.includes(mp.state);
  return {
    metaPurchase: { ...mp, ...(notSentYet ? { state: 'returned', leaseUntil: null } : {}), returnedAt: at, returnedValue: Number(mp.value) || 0, netValue: 0 },
    ...(hasMatchData(L.metaMatch) ? { metaMatch: purgedMatch(L.metaMatch, at) } : {}),
  };
}

/** Ledger fields for a cancellation BEFORE delivery: no Purchase will ever exist; the matching data is dropped. */
export const cancelFields = (L, at) => (hasMatchData(L.metaMatch) ? { metaMatch: purgedMatch(L.metaMatch, at) } : {});

// --------------------------------------------------------------------------------------------------------------------
// Sending (cron)
// --------------------------------------------------------------------------------------------------------------------
function ledgerWrite(fs, orderId, updateTime, fields) {
  return {
    update: { name: fs.name(`orderLedger/${orderId}`), fields: encodeFields(fields) },
    updateMask: { fieldPaths: Object.keys(fields) },
    currentDocument: { updateTime },
  };
}

/** The Conversions API event (allow-list). user_data only from a consented order; never a name / phone / address. */
export function capiEvent(mp, match, cfg) {
  const user = {};
  if (match?.consent === 'granted') {
    if (match.fbp) user.fbp = match.fbp;
    if (match.fbc) user.fbc = match.fbc;
    if (match.ip) user.client_ip_address = match.ip;
    if (match.ua) user.client_user_agent = match.ua;
  }
  const at = mp.deliveredAt instanceof Date ? mp.deliveredAt : new Date(mp.deliveredAt);
  return {
    event_name: 'Purchase',
    event_time: Math.floor(at.getTime() / 1000),
    event_id: mp.eventId,
    action_source: 'website',
    event_source_url: cfg.metaCapi.eventSourceUrl,
    user_data: user,
    custom_data: {
      value: mp.value,
      currency: mp.currency,
      content_type: 'product',
      content_ids: mp.contents.map((c) => c.id),
      contents: mp.contents.map((c) => ({ id: c.id, quantity: c.quantity, item_price: c.item_price })),
      num_items: mp.numItems,
    },
  };
}

async function postToMeta(cfg, event) {
  const m = cfg.metaCapi;
  const url = `${m.url.replace(/\/+$/, '')}/${m.graphVersion}/${m.pixelId}/events`;
  const body = { data: [event], ...(m.mode === 'test' && m.testEventCode ? { test_event_code: m.testEventCode } : {}) };
  try {
    const res = await fetch(url, {
      method: 'POST',
      // the token travels in the Authorization header only (never in the URL, never logged)
      headers: { 'content-type': 'application/json', authorization: `Bearer ${m.token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(m.sendTimeoutMs),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && Number(data?.events_received) >= 1) return { ok: true, traceId: typeof data?.fbtrace_id === 'string' ? data.fbtrace_id.slice(0, 64) : null };
    return { ok: false, http: res.status, code: data?.error?.code ?? null, subcode: data?.error?.error_subcode ?? null };
  } catch (e) {
    return { ok: false, http: 0, code: e?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK' };
  }
}

const retryDelayMs = (cfg, attempts) => Math.min(cfg.metaCapi.retryBaseMs * 2 ** Math.max(0, attempts - 1), 12 * 3_600_000);

/**
 * Cron: send due Purchase records (at most metaCapi.perRun per run). Returns a small report (no personal data).
 * Every write is a versioned ledger commit: a status change / return / withdrawal in between makes it fail, and the
 * record is looked at again on the next run.
 */
export async function sendPendingPurchases(fs, cfg, { now = () => Date.now() } = {}) {
  const m = cfg.metaCapi;
  if (m.mode === 'off') return { enabled: false };
  const docs = await fs.runQuery({
    from: [{ collectionId: 'orderLedger' }],
    where: { fieldFilter: { field: { fieldPath: 'metaPurchase.state' }, op: 'IN', value: { arrayValue: { values: SEND_STATES.map((s) => ({ stringValue: s })) } } } },
    limit: 50,
  });
  const t0 = now();
  const due = docs
    .map((d) => ({ d, L: decodeFields(d.fields), id: d.name.split('/').pop() }))
    .filter(({ L }) => {
      const mp = L.metaPurchase;
      if (mp.state === 'pending') return new Date(mp.nextAt).getTime() <= t0;
      return new Date(mp.leaseUntil || 0).getTime() <= t0; // 'sending' whose sender stopped: due again
    })
    .sort((a, b) => new Date(a.L.metaPurchase.nextAt) - new Date(b.L.metaPurchase.nextAt));
  const report = { enabled: true, mode: m.mode, due: due.length, sent: 0, retry: 0, failed: 0, expired: 0, skipped: 0 };
  for (const { d, L, id } of due.slice(0, m.perRun)) {
    const mp = L.metaPurchase;
    const at = new Date(now());
    // too old for Meta: closed, never sent
    if (at.getTime() - new Date(mp.deliveredAt).getTime() > MAX_EVENT_AGE_MS) {
      const r = await fs.commit([ledgerWrite(fs, id, d.updateTime, { metaPurchase: { ...mp, state: 'expired', leaseUntil: null, closedAt: at }, metaMatch: purgedMatch(L.metaMatch, at) })]);
      if (r.ok) report.expired += 1; else report.skipped += 1;
      log('meta.purchase_expired', { orderId: id, committed: r.ok });
      continue;
    }
    // claim: versioned; a second cron / a return / a withdrawal in between wins and this one skips
    const attempts = (Number(mp.attempts) || 0) + 1;
    const claimed = { ...mp, state: 'sending', attempts, lastAttemptAt: at, leaseUntil: new Date(at.getTime() + m.leaseMs) };
    const claim = await fs.commit([ledgerWrite(fs, id, d.updateTime, { metaPurchase: claimed })]);
    if (!claim.ok) {
      report.skipped += 1;
      log('meta.purchase_claim_skipped', { orderId: id, conflict: isConflict(claim) });
      continue;
    }
    const claimVersion = claim.data?.writeResults?.[0]?.updateTime;
    const res = await postToMeta(cfg, capiEvent(mp, L.metaMatch, cfg));
    log('meta.purchase_attempt', { orderId: id, attempt: attempts, ok: res.ok, http: res.http ?? 200, code: res.code ?? null, mode: m.mode });
    // record the outcome on the CURRENT record (a return / withdrawal may have landed while the request was in flight)
    for (let i = 0; i < 4; i++) {
      const cur = i === 0 && claimVersion ? { L: { ...L, metaPurchase: claimed }, updateTime: claimVersion } : await (async () => {
        const doc = await fs.get(`orderLedger/${id}`);
        return doc.exists ? { L: decodeFields(doc.fields), updateTime: doc.updateTime } : null;
      })();
      if (!cur?.L?.metaPurchase) break;
      const c = cur.L.metaPurchase;
      const closedMeanwhile = c.state !== 'sending'; // returned / withdrawn while the request was in flight
      let next;
      if (res.ok) {
        next = { ...c, ...(closedMeanwhile ? {} : { state: 'sent' }), sent: true, sentAt: new Date(now()), leaseUntil: null, ...(res.traceId ? { traceId: res.traceId } : {}), lastError: null };
      } else if (closedMeanwhile) {
        next = { ...c, lastError: { http: res.http, code: res.code } };
      } else if (attempts >= m.maxAttempts) {
        next = { ...c, state: 'failed', leaseUntil: null, closedAt: new Date(now()), lastError: { http: res.http, code: res.code, subcode: res.subcode ?? null } };
      } else {
        next = { ...c, state: 'pending', leaseUntil: null, nextAt: new Date(now() + retryDelayMs(cfg, attempts)), lastError: { http: res.http, code: res.code, subcode: res.subcode ?? null } };
      }
      const terminal = ['sent', 'failed', 'returned', 'withdrawn'].includes(next.state);
      const fields = { metaPurchase: next, ...(terminal && hasMatchData(cur.L.metaMatch) ? { metaMatch: purgedMatch(cur.L.metaMatch, new Date(now())) } : {}) };
      const w = await fs.commit([ledgerWrite(fs, id, cur.updateTime, fields)]);
      if (w.ok) {
        if (res.ok) report.sent += 1;
        else if (next.state === 'failed') report.failed += 1;
        else report.retry += 1;
        break;
      }
      if (!isConflict(w)) break; // the lease expires and the next run retries (same event_id: Meta de-duplicates)
    }
  }
  return report;
}

// --------------------------------------------------------------------------------------------------------------------
// Consent withdrawn after the order (POST /orders/meta-consent)
// --------------------------------------------------------------------------------------------------------------------
/**
 * The customer withdrew the cookie consent on a device that placed orders. For every listed order whose tracking key
 * matches (the key proves the order was placed on this device) the consent becomes 'withdrawn': its matching data is
 * deleted and a Purchase not sent yet is never sent. The answer never says which orders exist.
 * @param list [{ id, key }] (max 30)
 */
export async function withdrawMetaConsent(fs, list) {
  const items = (Array.isArray(list) ? list : []).slice(0, 30)
    .map((x) => ({ id: String(x?.id || ''), key: normalizeTrackingKey(x?.key) }))
    .filter((x) => ORDER_ID_RE.test(x.id) && x.key);
  const uniq = [...new Map(items.map((x) => [x.id, x])).values()];
  if (!uniq.length) return { status: 200, body: { ok: true } };
  const docs = await fs.batchGet(uniq.map((x) => `orderLedger/${x.id}`));
  let changed = 0;
  for (let i = 0; i < uniq.length; i++) {
    let doc = docs[i];
    const hash = await hashTrackingKey(uniq[i].key);
    for (let attempt = 0; attempt < 3 && doc?.exists; attempt++) {
      const stored = doc.fields?.trackingKeyHash?.stringValue || '';
      if (!TRACKING_KEY_HASH_RE.test(stored) || !sameHex(hash, stored)) break;
      const L = decodeFields(doc.fields);
      if (L.metaMatch?.consent !== 'granted') break; // never granted / already withdrawn: nothing to do
      const at = new Date();
      const mp = L.metaPurchase;
      const fields = {
        metaMatch: purgedMatch({ consent: 'withdrawn' }, at, { withdrawnAt: at }),
        ...(mp && SEND_STATES.includes(mp.state) ? { metaPurchase: { ...mp, state: 'withdrawn', leaseUntil: null, closedAt: at } } : {}),
      };
      const r = await fs.commit([ledgerWrite(fs, uniq[i].id, doc.updateTime, fields)]);
      if (r.ok) { changed += 1; break; }
      if (!isConflict(r)) break;
      doc = await fs.get(`orderLedger/${uniq[i].id}`);
    }
  }
  log('meta.consent_withdrawn', { orders: uniq.length, changed });
  return { status: 200, body: { ok: true } };
}

// --------------------------------------------------------------------------------------------------------------------
// The store's own figures (admin): delivered / returned / net, and what Meta received
// --------------------------------------------------------------------------------------------------------------------
export async function purchaseSummary(fs, { from, to } = {}) {
  const filters = [];
  if (from) filters.push({ fieldFilter: { field: { fieldPath: 'metaPurchase.deliveredAt' }, op: 'GREATER_THAN_OR_EQUAL', value: { timestampValue: from.toISOString() } } });
  if (to) filters.push({ fieldFilter: { field: { fieldPath: 'metaPurchase.deliveredAt' }, op: 'LESS_THAN', value: { timestampValue: to.toISOString() } } });
  if (!filters.length) filters.push({ fieldFilter: { field: { fieldPath: 'metaPurchase.deliveredAt' }, op: 'GREATER_THAN', value: { timestampValue: new Date(0).toISOString() } } });
  const docs = await fs.runQuery({
    from: [{ collectionId: 'orderLedger' }],
    where: filters.length === 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } },
    limit: 2000,
  });
  const s = { delivered: 0, deliveredValue: 0, returned: 0, returnedValue: 0, netValue: 0, byState: {}, sentToMeta: 0, sentValue: 0, currency: null, truncated: docs.length >= 2000 };
  for (const d of docs) {
    const mp = decodeFields(d.fields).metaPurchase;
    if (!mp) continue;
    s.currency = s.currency || mp.currency || null;
    s.delivered += 1;
    s.deliveredValue = round3(s.deliveredValue + (Number(mp.value) || 0));
    if (mp.returnedAt) { s.returned += 1; s.returnedValue = round3(s.returnedValue + (Number(mp.returnedValue) || 0)); }
    s.netValue = round3(s.netValue + (Number(mp.netValue) || 0));
    s.byState[mp.state] = (s.byState[mp.state] || 0) + 1;
    if (mp.sent === true) { s.sentToMeta += 1; s.sentValue = round3(s.sentValue + (Number(mp.value) || 0)); }
  }
  return s;
}
