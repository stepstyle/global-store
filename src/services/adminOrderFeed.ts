// ADMIN DASHBOARD — how the orders are read (2026-12-24).
//
// Before: every opening of the dashboard listened to the WHOLE `orders` collection (1 billed read per order, again on
// every reconnect), and the totals were added up in the browser. With 400 orders that was 400 reads per opening and it
// grows with every order. Now:
//   - the LATEST orders only, live (RECENT_WINDOW, newest first); "load older orders" widens the window by one page;
//   - the orders still marked "new", live (a small set: the badge, the "new order" toast) — exact at any time;
//   - the totals (number of orders, sum of `total`) from Firestore aggregation queries: 1 read per 1,000 orders,
//     instead of reading every order;
//   - an OLD order is found by its number, the customer's phone or e-mail (an exact query, a few reads), live too.
// Nothing here writes: accepting / status changes / stock / Telegram stay exactly as they were (Worker + rules).

/** the latest orders listened to when the dashboard opens, and the size of one "load older orders" page */
export const RECENT_WINDOW = 50;
export const OLDER_PAGE = 50;
/** at most this many orders are listened to at once (load more stops there; search finds anything older) */
export const MAX_WINDOW = 1000;
/** at most this many "new" orders are listened to (a backlog larger than that still shows the exact count) */
export const NEW_ORDERS_CAP = 200;
/** results of one search */
export const SEARCH_LIMIT = 50;

export type OrderSearch =
  | { kind: 'id'; ids: string[] }
  | { kind: 'phone'; phones: string[] }
  | { kind: 'email'; email: string }
  | { kind: 'none' };

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;
const toLatinDigits = (s: string): string => s.replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) & 0xf));

/** the phone as customers type it in Jordan -> every form it may be stored in (Firestore `in` takes up to 30) */
export function phoneVariants(raw: string): string[] {
  const digits = toLatinDigits(String(raw || '')).replace(/[^\d]/g, '');
  let local = '';
  if (/^009627\d{8}$/.test(digits)) local = '0' + digits.slice(5);
  else if (/^9627\d{8}$/.test(digits)) local = '0' + digits.slice(3);
  else if (/^07\d{8}$/.test(digits)) local = digits;
  else if (/^7\d{8}$/.test(digits)) local = '0' + digits;
  if (!local) return digits.length >= 6 && digits.length <= 15 ? [digits, String(raw).trim()].filter((v, i, a) => v && a.indexOf(v) === i) : [];
  const nine = local.slice(1);
  const out = [local, `+962${nine}`, `962${nine}`, `00962${nine}`, nine, `+962 ${nine}`, `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`, String(raw).trim()];
  return out.filter((v, i, a) => v && a.indexOf(v) === i).slice(0, 30);
}

/** what the admin typed in the order search box -> the exact query to run */
export function classifyOrderSearch(term: string): OrderSearch {
  const t = toLatinDigits(String(term || '').trim());
  if (!t) return { kind: 'none' };
  if (t.includes('@')) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? { kind: 'email', email: t.toLowerCase() } : { kind: 'none' };
  const compact = t.replace(/[\s()-]/g, '');
  if (/^\+?\d{6,15}$/.test(compact)) {
    const phones = phoneVariants(t);
    return phones.length ? { kind: 'phone', phones } : { kind: 'none' };
  }
  const id = t.replace(/^#/, '');
  if (/^[A-Za-z0-9_-]{3,80}$/.test(id)) return { kind: 'id', ids: [...new Set([id, id.toUpperCase()])] };
  return { kind: 'none' };
}

/** newest first (createdAt Timestamp / ms / ISO string, else createdAtMs), then by id — a stable order */
export function orderTimeMs(o: any): number {
  const v = o?.createdAt;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && Number.isFinite(Date.parse(v))) return Date.parse(v);
  if (v && typeof v.toMillis === 'function') return v.toMillis();
  if (v && typeof v.seconds === 'number') return v.seconds * 1000;
  const ms = Number(o?.createdAtMs);
  return Number.isFinite(ms) ? ms : 0;
}
export function sortNewestFirst<T extends { id?: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => orderTimeMs(b) - orderTimeMs(a) || String(a.id || '').localeCompare(String(b.id || '')));
}

/** the orders whose status is "new" (lower-case, as the dashboard always compared) */
export const isNewOrder = (o: any): boolean => String(o?.status || '').toLowerCase() === 'new';

/** the dashboard's 4 numbers from the aggregation answer (same formulas as before: sum of `total`, rounded average) */
export function statsFrom(agg: { count: number; sales: number | null }, users: number): { sales: number; orders: number; users: number; avg: number } {
  const orders = Math.max(0, Number(agg.count) || 0);
  const sales = Number(agg.sales) || 0;
  return { sales, orders, users, avg: orders > 0 ? Math.round(sales / orders) : 0 };
}
