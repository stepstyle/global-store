// The PUBLIC CATALOGUE AGGREGATE — the whole product list in a few documents instead of one read per product.
//
// Why (2026-12-23): every page load read the full `products` collection = 139 billed reads per visit (plus 14 for the
// wheel). With the free plan's 50,000 reads a day that is ~300 visits; on 2026-12-23 the quota ran out and the live
// store showed no products for hours. Now a visit reads:
//   1. `publicCatalogue/part-N` (1 read per part; one part holds ~600 KB, the 139 products fit in one), and
//   2. the products CHANGED since that aggregate was built: `products where catUpdatedAtMs > builtAt - 5 min`
//      (1 read when nothing changed, else one per changed product) — merged over the aggregate.
// So the list is exactly as fresh as the old full read (every product write stamps `catUpdatedAtMs` in the SAME commit:
// the order Worker centrally in Firestore.commit, the dashboard in storage.ts), and nothing stale is ever shown for a
// product that changed. The order itself is still checked by the Worker against the live product documents.
//
// Who builds it: the ADMIN's browser (it reads the full catalogue anyway): when the dashboard opens and after every
// product save / delete / import / order status change / review decision. `builtAt` is a SERVER timestamp (never a
// device clock). Rules: read for everyone, write for admins only (firebase/firestore.rules.offer-timer).
// Missing / invalid / unreadable aggregate -> the old full read (nothing breaks before the first build).

import type { Product } from '../types';

export const CATALOGUE_COLLECTION = 'publicCatalogue';
export const CATALOGUE_SCHEMA = 1;
/** stored bytes per part, far under Firestore's 1 MiB document limit (JSON size is an over-estimate of stored size) */
export const PART_MAX_BYTES = 600_000;
export const MAX_PARTS = 20;
/** every product write sets this (ms since epoch) in the same commit */
export const STAMP_FIELD = 'catUpdatedAtMs';
/** writes up to 5 minutes before the build are read again (a write racing the build, small clock differences) */
export const DELTA_SLACK_MS = 5 * 60_000;

export type CataloguePart = { schema: number; version: string; part: number; parts: number; count: number; products: Product[] };
/** what is STORED: the products as ONE JSON string field (`json`). A string is never indexed past its first 1,500
 *  bytes, so a big product can never make the write fail on index-entry limits (an array of maps would be indexed
 *  element by element); decoding is one JSON.parse. */
export type StoredPart = { schema: number; version: string; part: number; parts: number; count: number; json: string };
export const toStoredPart = (p: CataloguePart): StoredPart => ({ schema: p.schema, version: p.version, part: p.part, parts: p.parts, count: p.count, json: JSON.stringify(p.products) });
export type AssembledCatalogue = { products: Product[]; version: string; builtAtMs: number };

const utf8Bytes = (s: string): number => {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c <= 0xdbff ? (i++, 4) : 3;
  }
  return n;
};

/** plain data only (what the REST decoder and the SDK give identically): no Timestamp / reference / class instance */
export function isPlainValue(v: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v));
  if (Array.isArray(v)) return v.every((x) => isPlainValue(x, depth + 1));
  if (typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(v as object).every((x) => x === undefined || isPlainValue(x, depth + 1));
  }
  return false;
}

/** the parts to store (deterministic: products sorted by id); null when a product is not plain data or too big */
export function buildCatalogueParts(products: Product[], version: string, maxBytes = PART_MAX_BYTES): CataloguePart[] | null {
  if (!Array.isArray(products) || !/^[A-Za-z0-9_-]{6,64}$/.test(version)) return null;
  const ids = new Set<string>();
  for (const p of products) {
    if (!p || typeof p.id !== 'string' || !p.id || ids.has(p.id) || !isPlainValue(p)) return null;
    ids.add(p.id);
  }
  const sorted = [...products].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const groups: Product[][] = [[]];
  let size = 0;
  for (const p of sorted) {
    const b = utf8Bytes(JSON.stringify(p));
    if (b > maxBytes) return null;
    if (size + b > maxBytes && groups[groups.length - 1].length) { groups.push([]); size = 0; }
    groups[groups.length - 1].push(p);
    size += b;
  }
  if (groups.length > MAX_PARTS) return null;
  return groups.map((g, i) => ({ schema: CATALOGUE_SCHEMA, version, part: i, parts: groups.length, count: sorted.length, products: g }));
}

/** the parts as read (any order) -> the product list; null when anything does not fit together */
export function assembleCatalogue(parts: Array<Partial<CataloguePart> & { json?: unknown; builtAtMs?: number }>): AssembledCatalogue | null {
  if (!Array.isArray(parts) || !parts.length) return null;
  const first = parts[0];
  const n = first?.parts;
  if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > MAX_PARTS || parts.length !== n) return null;
  const builtAtMs = Number(first.builtAtMs);
  if (!Number.isFinite(builtAtMs) || builtAtMs <= 0) return null;
  const byPart = new Map<number, Product[]>();
  for (const p of parts) {
    if (!p || p.schema !== CATALOGUE_SCHEMA || p.version !== first.version || p.parts !== n || p.count !== first.count) return null;
    if (Number(p.builtAtMs) !== builtAtMs) return null;
    if (!Number.isInteger(p.part) || (p.part as number) < 0 || (p.part as number) >= (n as number) || byPart.has(p.part as number)) return null;
    let list: unknown = p.products;
    if (list === undefined && typeof p.json === 'string') { try { list = JSON.parse(p.json); } catch { return null; } }
    if (!Array.isArray(list) || !isPlainValue(list)) return null;
    byPart.set(p.part as number, list as Product[]);
  }
  const products: Product[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < (n as number); i++) {
    for (const pr of byPart.get(i) || []) {
      if (!pr || typeof pr.id !== 'string' || seen.has(pr.id)) return null;
      seen.add(pr.id);
      products.push(pr);
    }
  }
  if (products.length !== first.count) return null;
  return { products, version: String(first.version), builtAtMs };
}

/** the "changed since the build" query bound */
export const deltaSinceMs = (builtAtMs: number): number => Math.max(0, builtAtMs - DELTA_SLACK_MS);

/** the aggregate with the changed products put over it (same id = replaced, a new id = added); order kept */
export function mergeChanged(base: Product[], changed: Product[]): Product[] {
  if (!changed.length) return base;
  const byId = new Map(changed.map((p) => [p.id, p]));
  const out = base.map((p) => byId.get(p.id) ?? p);
  const known = new Set(base.map((p) => p.id));
  for (const p of changed) if (!known.has(p.id)) out.push(p);
  return out;
}

/** same product list (id set + plain data)? The dashboard only rewrites the aggregate when it differs */
export function sameProducts(a: Product[], b: Product[]): boolean {
  if (a.length !== b.length) return false;
  const m = new Map(a.map((p) => [p.id, JSON.stringify(sortKeys(p))]));
  return b.every((p) => m.get(p.id) === JSON.stringify(sortKeys(p)));
}
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v as object).filter((k) => (v as any)[k] !== undefined).sort().map((k) => [k, sortKeys((v as any)[k])]));
  return v;
}

/** a random build id */
export function newCatalogueVersion(): string {
  const c = (globalThis as any).crypto;
  if (c?.randomUUID) return `v${Date.now().toString(36)}-${c.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  return `v${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}
