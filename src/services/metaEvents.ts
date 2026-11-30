// Meta commerce events (browser side). WHEN each event fires, and why:
//   ViewContent       a real catalogue product page is shown (once per product per page view; re-renders do not repeat)
//   AddToCart         after App.addToCart() really added a quantity (> 0, after the stock limit) — never on a refused add
//   InitiateCheckout  the checkout page is open with a non-empty cart — once per cart content (reload / re-render: no repeat)
//   OrderPlaced       CUSTOM event: the order Worker CONFIRMED it recorded the order (status 'confirmed', incl. a replay of the
//                     same order). The order still waits for the owner's approval -> it is NOT a Purchase. Once per order id
//                     EVER on this device (persistent), eventID = "order_<id>" for de-duplication with any later server event.
//   Purchase          NOT sent from the browser. A confirmed sale is known only after the owner's decision (Worker / admin),
//                     when the customer is no longer on the site: see docs/META-PURCHASE-DESIGN.md (needs the owner's policy).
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
    orderPlaced(order: { id: string; total: number; paymentMethod: string; items: readonly { productId: string; quantity: number; price: number }[] }): boolean {
      if (!ORDER_ID_RE.test(String(order?.id))) return false;
      const value = money(order.total);
      const ls = cleanLines((order.items || []).map((i) => ({ id: i.productId, quantity: i.quantity, price: i.price })));
      if (value === null || !ls.length) return false;
      let sent: string[] = [];
      try { const v = JSON.parse(local?.getItem(SENT_ORDERS_KEY) || '[]'); sent = Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { sent = []; }
      if (sent.includes(order.id)) return false;
      try { local?.setItem(SENT_ORDERS_KEY, JSON.stringify([...sent, order.id].slice(-50))); } catch { /* blocked storage: eventID still de-duplicates at Meta */ }
      emit('trackCustom', 'OrderPlaced', { content_ids: ls.map((l) => l.id), content_type: 'product', contents: ls,
        num_items: ls.reduce((n, l) => n + l.quantity, 0), value, currency: CURRENCY,
        payment_method: order.paymentMethod === 'cliq' ? 'cliq' : 'cod' }, `order_${order.id}`);
      return true;
    },
  };
}

export const browserStore = (k: 'localStorage' | 'sessionStorage'): KvStore | null => { try { return typeof window !== 'undefined' ? window[k] : null; } catch { return null; } };
