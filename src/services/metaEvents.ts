// Meta commerce events (browser side). WHEN each event fires, and why:
//   ViewContent       a real catalogue product page is shown (once per product per page view; re-renders do not repeat)
//   AddToCart         after App.addToCart() really added a quantity (> 0, after the stock limit) — never on a refused add
//   InitiateCheckout  the checkout page is open with a non-empty cart — once per cart content (reload / re-render: no repeat)
//   OrderPlaced       CUSTOM event (value = products after discounts, WITHOUT delivery — the same basis as the server's
//                     Purchase): the order Worker CONFIRMED it recorded the order (status 'confirmed', incl. a replay of the
//                     same order). The order still waits for the owner's approval -> it is NOT a Purchase. Once per order id
//                     EVER on this device (persistent), eventID = "order_" + SHA-256(order id) in hex (orderEventId below):
//                     the order number itself never reaches Meta (audit 2026-12-15); a later server event must use the
//                     SAME id (SHA-256 of the order id, lower-case hex) to be de-duplicated with this one.
//   Purchase          NEVER sent from the browser: the order Worker sends it through the Conversions API when the order is
//                     DELIVERED (workers/order-worker/src/metaPurchase.js, event_id "purchase_" + SHA-256(order id)).
// Privacy: only product ids, quantities, prices, the JOD currency, the number of items and the payment METHOD (cod / cliq)
// are ever sent. Never a name, phone, e-mail, address, note, token or tracking key. Nothing is sent without cookie consent
// (tracking.ts), and local / preview builds never reach Meta.
// PURE module (no imports): the site's instance is created in tracking.ts with the Pixel sink.

export type MetaCall = { cmd: 'track' | 'trackCustom'; name: string; params: Record<string, unknown>; eventID?: string };
export const CURRENCY = 'JOD';
const ALLOWED_PARAMS = new Set(['content_ids', 'content_type', 'contents', 'value', 'currency', 'num_items', 'payment_method']);
const ORDER_ID_RE = /^ORD-[A-Z0-9]{4,16}-[A-Z0-9]{4,16}$/;
const PRODUCT_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const SENT_ORDERS_KEY = 'meta_order_placed_v1';
const IC_KEY = 'meta_initiate_checkout_v1';

export interface KvStore { getItem(k: string): string | null; setItem(k: string, v: string): void }
export interface MetaLine { id: string; quantity: number; price: number }
type Sink = (call: MetaCall) => unknown;

const money = (n: unknown) => { const v = Number(n); return Number.isFinite(v) && v >= 0 ? Math.round(v * 1000) / 1000 : null; };
const qty = (n: unknown) => { const v = Math.floor(Number(n)); return Number.isFinite(v) && v > 0 ? v : 0; };
const cleanLines = (lines: readonly MetaLine[]) => lines
  .map((l) => ({ id: String(l?.id ?? ''), quantity: qty(l?.quantity), item_price: money(l?.price) }))
  .filter((l) => PRODUCT_ID_RE.test(l.id) && l.quantity > 0 && l.item_price !== null) as { id: string; quantity: number; item_price: number }[];

/** only whitelisted keys leave the browser (a defence if a caller ever passes more) */
export function safeParams(p: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(p).filter(([k, v]) => ALLOWED_PARAMS.has(k) && v !== undefined && v !== null));
}

export function createMetaEvents(opts: { sink: Sink; local?: KvStore | null; session?: KvStore | null; now?: () => number }) {
  const sink: Sink = opts.sink;
  const local = opts.local ?? null;
  const session = opts.session ?? null;
  const now = opts.now ?? (() => Date.now());
  let lastView: { id: string; at: number } | null = null;
  const emit = (cmd: MetaCall['cmd'], name: string, params: Record<string, unknown>, eventID?: string) =>
    sink({ cmd, name, params: safeParams(params), ...(eventID ? { eventID } : {}) });

  return {
    /** a product page with a REAL catalogue product; the same product within 2 s (re-render / strict mode) is one view */
    viewContent(product: { id: string; price: number } | null | undefined): boolean {
      if (!product || !PRODUCT_ID_RE.test(String(product.id)) || money(product.price) === null) return false;
      const t = now();
      if (lastView && lastView.id === product.id && t - lastView.at < 2000) return false;
      lastView = { id: product.id, at: t };
      emit('track', 'ViewContent', { content_ids: [product.id], content_type: 'product', value: money(product.price), currency: CURRENCY });
      return true;
    },
    /** called with the quantity REALLY added (0 = refused, e.g. out of stock -> nothing) */
    addToCart(line: MetaLine): boolean {
      const [l] = cleanLines([line]);
      if (!l) return false;
      emit('track', 'AddToCart', { content_ids: [l.id], content_type: 'product', contents: [l], value: money(l.item_price * l.quantity), currency: CURRENCY });
      return true;
    },
    /** checkout open with these lines; the same cart content is reported once per browser session */
    initiateCheckout(lines: readonly MetaLine[], subtotal: number): boolean {
      const ls = cleanLines(lines);
      if (!ls.length) return false;
      const sig = ls.map((l) => `${l.id}x${l.quantity}@${l.item_price}`).sort().join('|');
      try { if (session?.getItem(IC_KEY) === sig) return false; session?.setItem(IC_KEY, sig); } catch { /* storage blocked: still once per page */ }
      emit('track', 'InitiateCheckout', { content_ids: ls.map((l) => l.id), content_type: 'product', contents: ls,
        num_items: ls.reduce((n, l) => n + l.quantity, 0), value: money(subtotal), currency: CURRENCY });
      return true;
    },
    /**
     * The Worker confirmed it RECORDED this order (pending the owner's approval). Once per order id, ever, on this device.
     * Not a Purchase.
     */
    orderPlaced(order: { id: string; subtotal: number; discountAmount?: number; paymentMethod: string; items: readonly { productId: string; quantity: number; price: number }[] }): boolean {
      if (!ORDER_ID_RE.test(String(order?.id))) return false;
      // the products after every discount, without the delivery fee
      const value = money(Number(order.subtotal) - (Number(order.discountAmount) || 0));
      const ls = cleanLines((order.items || []).map((i) => ({ id: i.productId, quantity: i.quantity, price: i.price })));
      if (value === null || !ls.length) return false;
      let sent: string[] = [];
      try { const v = JSON.parse(local?.getItem(SENT_ORDERS_KEY) || '[]'); sent = Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { sent = []; }
      if (sent.includes(order.id)) return false;
      try { local?.setItem(SENT_ORDERS_KEY, JSON.stringify([...sent, order.id].slice(-50))); } catch { /* blocked storage: eventID still de-duplicates at Meta */ }
      emit('trackCustom', 'OrderPlaced', { content_ids: ls.map((l) => l.id), content_type: 'product', contents: ls,
        num_items: ls.reduce((n, l) => n + l.quantity, 0), value, currency: CURRENCY,
        payment_method: order.paymentMethod === 'cliq' ? 'cliq' : 'cod' }, orderEventId(order.id));
      return true;
    },
  };
}

/** SHA-256 (UTF-8 input, lower-case hex). Small synchronous implementation: the event must be sent in the same tick. */
export function sha256Hex(input: string): string {
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  const bytes = Array.from(new TextEncoder().encode(input));
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 0xff);
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const r = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  const W = new Array<number>(64);
  for (let o = 0; o < bytes.length; o += 64) {
    for (let i = 0; i < 16; i++) W[i] = (bytes[o + i * 4] << 24) | (bytes[o + i * 4 + 1] << 16) | (bytes[o + i * 4 + 2] << 8) | bytes[o + i * 4 + 3];
    for (let i = 16; i < 64; i++) {
      const s0 = r(W[i - 15], 7) ^ r(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = r(W[i - 2], 17) ^ r(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return H.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

/** the Meta event id of an order: never the order number itself */
export const orderEventId = (orderId: string) => `order_${sha256Hex(String(orderId))}`;

export const browserStore = (k: 'localStorage' | 'sessionStorage'): KvStore | null => { try { return typeof window !== 'undefined' ? window[k] : null; } catch { return null; } };
