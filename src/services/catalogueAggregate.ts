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
/** stored bytes per part: split EARLY, at under half of Firestore's 1 MiB document limit (2026-12-24: the 139 real
 *  products = 488 KB = 46.6 % of 1 MiB; ~3.5 KB per product -> a 2nd part from ~140-145 products). A part can never
 *  approach the limit: a rebuild re-splits the whole list. */
export const PART_MAX_BYTES = 500_000;
export const MAX_PARTS = 20;
/** all parts are written in ONE transaction: far under Firestore's 10 MiB request limit (~2,280 products at 3.5 KB);
 *  above it the aggregate is not built and visitors keep the full read (nothing breaks, it only costs more reads) */
export const MAX_TOTAL_BYTES = 8_000_000;
/** fields that never go into the public aggregate even if a product document carries them: internal / admin / cost
 *  data (none exists in the catalogue today; `draftKey` is the import tool's internal key). NOTE: the `products`
 *  collection itself is readable by everyone (rules), so private data must never be stored on a product at all. */
export const PRIVATE_FIELD_RE = /^(draftKey|cost|costPrice|purchase|purchasePrice|buyPrice|wholesale|supplier|margin|profit|admin|internal|private|secret|notes?Admin)/i;
/** the public view of a product: the same object without private / internal top-level fields */
export function publicProductView<T extends Record<string, any>>(p: T): T {
  if (!p || typeof p !== 'object') return p;
  let out: any = null;
  for (const k of Object.keys(p)) {
    if (PRIVATE_FIELD_RE.test(k)) { if (!out) out = { ...p }; delete out[k]; }
  }
  return (out ?? p) as T;
}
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
  const sorted = products.map(publicProductView).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const groups: Product[][] = [[]];
  let size = 0;
  let total = 0;
  for (const p of sorted) {
    const b = utf8Bytes(JSON.stringify(p));
    if (b > maxBytes) return null;
    total += b;
    if (total > MAX_TOTAL_BYTES) return null;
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

/** the aggregate with the changed products put over it (same id = replaced, a new id = added); order kept. Visitors get
 *  the public view; the dashboard passes the identity (it edits the full documents) */
export function mergeChanged(base: Product[], changed: Product[], view: (p: Product) => Product = publicProductView): Product[] {
  if (!changed.length) return base;
  const byId = new Map(changed.map((p) => [p.id, view(p)]));
  const out = base.map((p) => byId.get(p.id) ?? p);
  const known = new Set(base.map((p) => p.id));
  for (const p of changed) if (!known.has(p.id)) out.push(view(p));
  return out;
}

/** same product list (id set + plain data, public view)? The dashboard only rewrites the aggregate when it differs */
export function sameProducts(a: Product[], b: Product[]): boolean {
  if (a.length !== b.length) return false;
  const m = new Map(a.map((p) => [p.id, JSON.stringify(sortKeys(publicProductView(p)))]));
  return b.every((p) => m.get(p.id) === JSON.stringify(sortKeys(publicProductView(p))));
}

export type PublishDecision = 'same' | 'newer' | 'write';
/**
 * What a publish does, decided INSIDE the transaction from the aggregate as it is stored now (optimistic concurrency,
 * no clocks involved):
 *   - baseVersion = the stored build's version seen BEFORE the full list was read (null: there was none; undefined:
 *     not known -> no guard). storedVersion = the version stored now (part-0's, even if the build is broken).
 *   - 'newer': another admin tab / device published since this list was read -> never overwritten by this (possibly
 *     older) list. Safe for visitors: every product write after that build is in the "changed since" query. The
 *     caller reads again and retries once.
 *   - 'same' : the stored build already has exactly these products and no product was stamped after it was built
 *   - 'write': otherwise (also: a broken / missing aggregate is always repaired)
 * changed (a stock move: the products re-read since the list was last brought up to date): when the stored build is a
 * different version but the stored build + exactly these products == this list, the two devices agree on everything
 * else (nothing deleted / changed elsewhere) -> written without reading the full list again.
 */
export function decidePublish(cur: AssembledCatalogue | null, storedVersion: string | null, fresh: Product[], baseVersion?: string | null, changed?: Product[]): PublishDecision {
  if (baseVersion !== undefined && storedVersion !== baseVersion) {
    if (cur && sameProducts(cur.products, fresh)) return 'same';
    const agrees = !!cur && !!changed && changed.length > 0 && sameProducts(mergeChanged(cur.products, changed), fresh);
    if (!agrees) return 'newer';
  }
  const newest = fresh.reduce((m, p) => Math.max(m, Number((p as any)[STAMP_FIELD]) || 0), 0);
  if (cur && sameProducts(cur.products, fresh) && newest <= cur.builtAtMs - DELTA_SLACK_MS) return 'same';
  return 'write';
}

/** the part numbers a publish removes: every stored part the new build does not have */
export function partsToDelete(storedIds: string[], newParts: number): number[] {
  const out: number[] = [];
  for (const id of storedIds) {
    const n = Number((/^part-(\d+)$/.exec(id) || [])[1]);
    if (Number.isInteger(n) && n >= newParts) out.push(n);
  }
  return out.sort((a, b) => a - b);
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
