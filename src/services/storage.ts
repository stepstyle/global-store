// src/services/storage.ts
import { Product, Order, User } from '../types';
import { db as firestore, auth, isFirebaseInitialized, firestoreLite } from './firebase';

import { hasSpecialValue } from './plainData';

import {
  collection,
  getDocs,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  getDoc,
  orderBy,
  limit,
  startAfter,
  DocumentSnapshot,
  onSnapshot,
  serverTimestamp,
  runTransaction,
  getAggregateFromServer,
  getCountFromServer,
  count,
  sum,
} from 'firebase/firestore';
import { MAX_WINDOW, NEW_ORDERS_CAP, SEARCH_LIMIT, classifyOrderSearch, isNewOrder, sortNewestFirst } from './adminOrderFeed';
import { saveProductGuarded } from './stockMerge';
import { takeEarlyCatalogue } from './catalogueEarly';
import { createProductsIfAbsent, ProductExistsError } from './csvImport';
import {
  CATALOGUE_COLLECTION, STAMP_FIELD, assembleCatalogue, buildCatalogueParts, deltaSinceMs, mergeChanged,
  newCatalogueVersion, toStoredPart, decidePublish, partsToDelete, type AssembledCatalogue,
} from './catalogueAggregate';

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  sendEmailVerification,
} from 'firebase/auth';

// Keys for LocalStorage
const KEYS = {
  PRODUCTS: 'anta_products',
  ORDERS: 'anta_orders',
  USERS: 'anta_users',
  CURRENT_USER: 'anta_current_user',
};

/**
 * ✅ Firebase readiness (supports boolean OR function export safely)
 */
const firebaseReady = (): boolean => {
  try {
    return typeof isFirebaseInitialized === 'function'
      ? !!(isFirebaseInitialized as any)()
      : !!isFirebaseInitialized;
  } catch {
    return false;
  }
};

/**
 * ✅ Remove any undefined recursively (Firestore doesn't accept undefined)
 * ✅ IMPORTANT: only deep-clean PLAIN objects (not Firestore special types like Timestamp/FieldValue)
 */
const isPlainObject = (v: any) =>
  v !== null &&
  typeof v === 'object' &&
  (v.constructor === Object || Object.getPrototypeOf(v) === Object.prototype);

const cleanForFirestore = <T,>(value: T): T => {
  if (Array.isArray(value)) {
    return value
      .map((v) => cleanForFirestore(v))
      .filter((v) => v !== undefined) as any;
  }

  // ✅ Do NOT traverse Firestore sentinel objects (serverTimestamp etc.)
  if (isPlainObject(value)) {
    const out: any = {};
    Object.keys(value as any).forEach((k) => {
      const v = (value as any)[k];
      if (v === undefined) return;
      const cleaned = cleanForFirestore(v);
      if (cleaned === undefined) return;
      out[k] = cleaned;
    });
    return out;
  }

  return value;
};

// ==============================
// ✅ Search Helpers (Prefix Search)
// ==============================

/** end range helper for prefix query */
const prefixEnd = (s: string) => s + '\uf8ff';

/**
 * normalize for index:
 * - lower case
 * - remove symbols
 * - normalize spaces
 */
export const normalizeIndex = (s: string) =>
  String(s || '')
    .toLowerCase()
    // keep letters+numbers from any language + spaces
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Ensure required fields exist on product:
 * - nameIndex: `${name} ${nameEn}` normalized
 * - createdAt: ms timestamp (number)
 * - ratingAvg: default 0
 */
const ensureProductSearchFields = (p: Product): Product => {
  const anyP: any = p as any;

  const name = String(anyP?.name ?? '').trim();
  const nameEn = String(anyP?.nameEn ?? '').trim();

  const nameIndex = normalizeIndex(`${name} ${nameEn}`);
  const createdAt =
    typeof anyP?.createdAt === 'number' && Number.isFinite(anyP.createdAt)
      ? anyP.createdAt
      : Date.now();

  const ratingAvg =
    Number.isFinite(Number(anyP?.ratingAvg))
      ? Number(anyP.ratingAvg)
      : 0;

  return {
    ...(p as any),
    nameIndex,
    createdAt,
    ratingAvg,
    // the public catalogue aggregate shows changes made after it was built from this stamp (catalogueAggregate.ts)
    [STAMP_FIELD]: Date.now(),
  } as Product;
};

// ==============================
// ✅ Public catalogue: aggregate + changes (2026-12-23, see catalogueAggregate.ts)
// ==============================

/** the full `products` collection — the dashboard's read, and the visitor's fallback (unchanged old read) */
async function readAllProducts(): Promise<Product[]> {
  // the fast path: ONE REST request (Firestore Lite, see firebase.ts). Any problem (chunk not loaded, network, a special
  // Firestore value the full SDK must keep, e.g. a Timestamp an admin save would write back) -> the full-SDK read
  try {
    const lite = await firestoreLite();
    if (lite) {
      const snap = await lite.m.getDocs(lite.m.collection(lite.db, 'products'));
      const list = snap.docs.map((d) => ({ ...(d.data() as any), id: d.id } as Product));
      if (!list.some(hasSpecialValue)) return list;
    }
  } catch (e) {
    if (import.meta.env.DEV) console.warn('catalogue: Lite read failed, using the full SDK', e);
  }
  try {
    const snapshot = await getDocs(collection(firestore, 'products'));
    if (snapshot.empty) return [];
    return snapshot.docs.map((d) => ({ ...(d.data() as any), id: d.id } as Product));
  } catch (e) {
    console.error(e);
    return [];
  }
}

const partsFromSnapshot = (docs: Array<{ id: string; data: () => any }>) => docs.map((d) => {
  const x = d.data() || {};
  const { builtAt, ...rest } = x;
  return { ...rest, builtAtMs: builtAt && typeof builtAt.toMillis === 'function' ? builtAt.toMillis() : NaN };
});

/** the aggregate with Lite (when the early GET did not bring it) */
async function readAggregate(): Promise<AssembledCatalogue | null> {
  const lite = await firestoreLite();
  if (!lite) return null;
  const snap = await lite.m.getDocs(lite.m.collection(lite.db, CATALOGUE_COLLECTION));
  return assembleCatalogue(partsFromSnapshot(snap.docs as any) as any);
}

/** the products written since the aggregate was built (1 read when none); throws when they cannot be read */
async function readChangedSince(sinceMs: number): Promise<Product[]> {
  const lite = await firestoreLite();
  if (!lite) throw new Error('catalogue: no Firestore');
  const q = lite.m.query(lite.m.collection(lite.db, 'products'), lite.m.where(STAMP_FIELD, '>', sinceMs));
  const snap = await lite.m.getDocs(q);
  const list = snap.docs.map((d) => ({ ...(d.data() as any), id: d.id } as Product));
  if (list.some(hasSpecialValue)) throw new Error('catalogue: special value in a changed product');
  return list;
}

/**
 * What a visitor sees: the aggregate (early GET, else Lite) + the products changed since it was built. If the aggregate
 * is missing / invalid, or the changes cannot be read, the full catalogue is read as before — a possibly stale list is
 * never shown.
 */
async function readPublicCatalogue(): Promise<Product[]> {
  const early = takeEarlyCatalogue();
  let agg: AssembledCatalogue | null = early ? await early.catch(() => null) : null;
  if (!agg) agg = await readAggregate().catch(() => null);
  if (agg) {
    try {
      return mergeChanged(agg.products, await readChangedSince(deltaSinceMs(agg.builtAtMs)));
    } catch (e) {
      if (import.meta.env.DEV) console.warn('catalogue: changes not readable, reading everything', e);
    }
  }
  return readAllProducts();
}

// one read per page load for every caller (catalogue, assistant…): the same answer for 60 s; the dashboard's own
// reads (getAllFresh) always read again and replace it
let publicMemo: { at: number; p: Promise<Product[]> } | null = null;
const PUBLIC_MEMO_MS = 60_000;

/** what a publish did, and the aggregate version stored afterwards ('newer' = another admin session published since
 *  the list was read: nothing overwritten, read again and retry) */
export type PublishResult = { result: 'written' | 'same' | 'newer' | 'skipped'; version: string | null };

/** DASHBOARD ONLY: the stored aggregate's version (1 read), taken BEFORE the full list is read (publish guard) */
export async function readCatalogueVersion(): Promise<string | null | undefined> {
  if (!firebaseReady()) return undefined;
  try {
    const d = await getDoc(doc(firestore, CATALOGUE_COLLECTION, 'part-0'));
    return d.exists() ? String((d.data() as any)?.version ?? '') || null : null;
  } catch {
    return undefined; // unknown -> the publish runs without the guard (as before)
  }
}

/**
 * DASHBOARD ONLY (admin signed in): write the aggregate from the FRESH full catalogue when it differs, or when products
 * were stamped after it was built (moves the "changed since" bound forward).
 * ONE TRANSACTION + VERSION CHECK (2026-12-24): the stored parts are read and written in the same transaction, and the
 * build is written only if the stored version is still the one seen BEFORE the list was read (opts.baseVersion, from
 * readCatalogueVersion). Two admin sessions (tabs / devices) can therefore never put an older list over a newer one:
 * the later one gets 'newer' and reads again. No device clock is involved. Readers see the old or the new aggregate,
 * never a mix. 'skipped' = not plain data / too big / not allowed / failed (opts.strict: thrown instead).
 */
export async function publishPublicCatalogue(fresh: Product[], opts: { baseVersion?: string | null; strict?: boolean; changed?: Product[] } = {}): Promise<PublishResult> {
  const skipped = (why: string): PublishResult => {
    if (opts.strict) throw new Error(`catalogue: ${why}`);
    return { result: 'skipped', version: null };
  };
  if (!firebaseReady() || !Array.isArray(fresh)) return skipped('Firebase not ready');
  try {
    const parts = buildCatalogueParts(fresh, newCatalogueVersion());
    if (!parts) return skipped('the aggregate cannot be built from this list');
    // the ids stored now (also parts left over from an older, bigger build): listed first, then read in the transaction
    const listed = (await getDocs(collection(firestore, CATALOGUE_COLLECTION))).docs.map((d) => d.id);
    const ids = [...new Set(['part-0', ...listed, ...parts.map((p) => `part-${p.part}`)])];
    const out = await runTransaction(firestore, async (tx): Promise<PublishResult> => {
      const snaps = [];
      for (const id of ids) snaps.push(await tx.get(doc(firestore, CATALOGUE_COLLECTION, id)));
      const present = snaps.filter((x) => x.exists());
      const p0 = present.find((x) => x.id === 'part-0');
      const storedVersion = p0 ? String((p0.data() as any)?.version ?? '') || null : null;
      const cur = assembleCatalogue(partsFromSnapshot(present as any) as any);
      const decision = decidePublish(cur, storedVersion, fresh, opts.baseVersion, opts.changed);
      if (decision !== 'write') return { result: decision, version: storedVersion };
      for (const p of parts) tx.set(doc(firestore, CATALOGUE_COLLECTION, `part-${p.part}`), { ...toStoredPart(p), builtAt: serverTimestamp() } as any);
      for (const n of partsToDelete(present.map((x) => x.id), parts.length)) tx.delete(doc(firestore, CATALOGUE_COLLECTION, `part-${n}`));
      return { result: 'written', version: parts[0].version };
    });
    if (out.result === 'written') publicMemo = null;
    return out;
  } catch (e) {
    if (opts.strict) throw e;
    console.warn('catalogue: the public aggregate was not written', e);
    return { result: 'skipped', version: null };
  }
}

/**
 * DASHBOARD ONLY: delete a product so that visitors never keep seeing it. The "changed since" query cannot see a
 * deleted document, so the aggregate is rewritten WITHOUT the product FIRST (strict: any failure stops here and the
 * product is NOT deleted — the admin sees an error and can retry), and only then the document is deleted. Another
 * session publishing in between -> read again (up to 3 tries). If the document delete fails after that, the product
 * still exists but is missing from the aggregate until the next build (the dashboard's next open). A deleted product
 * is never sold: the order Worker refuses an unknown product.
 */
export async function deleteProductEverywhere(id: string): Promise<Product[]> {
  let without: Product[] = [];
  for (let attempt = 1; ; attempt++) {
    const baseVersion = await readCatalogueVersion();
    const all = await readAllProducts();
    without = all.filter((p) => p.id !== id);
    if (without.length === all.length) break; // already gone
    const r = await publishPublicCatalogue(without, { baseVersion, strict: true });
    if (r.result !== 'newer') break;
    if (attempt >= 3) throw new Error('catalogue: other admin sessions keep changing the catalogue — try again');
  }
  await deleteDoc(doc(firestore, 'products', id));
  publicMemo = { at: Date.now(), p: Promise.resolve(without) };
  return without;
}

/**
 * ✅ Local fallback only (when Firebase isn't available)
 */
// The catalogue WITHOUT Firebase (isolated Vercel previews) = a read-only snapshot of the store's REAL public catalogue
// (/catalog-snapshot.json, exported with public reads only). Generated demo products are never shown: if the snapshot
// cannot be loaded, the products call fails and the site says so instead of inventing products.
const CATALOG_SNAPSHOT_URL = '/catalog-snapshot.json';
const CATALOG_SOURCE_KEY = 'anta_catalog_source';
let snapshotLoad: Promise<void> | null = null;
export class CatalogUnavailableError extends Error {
  constructor() { super('catalog snapshot unavailable'); this.name = 'CatalogUnavailableError'; }
}
const ensureLocalCatalog = (): Promise<void> => {
  if (!snapshotLoad) {
    snapshotLoad = (async () => {
      const r = await fetch(CATALOG_SNAPSHOT_URL, { cache: 'no-cache' });
      if (!r.ok) throw new CatalogUnavailableError();
      const data = await r.json();
      if (!Array.isArray(data?.products) || !data.products.length) throw new CatalogUnavailableError();
      const marker = `snapshot:${data.exportedAt || ''}:${data.products.length}`;
      // replaces anything older in this browser (e.g. demo products cached by an earlier preview)
      if (localStorage.getItem(CATALOG_SOURCE_KEY) !== marker) {
        localStorage.setItem(KEYS.PRODUCTS, JSON.stringify(data.products));
        localStorage.setItem(CATALOG_SOURCE_KEY, marker);
      }
    })().catch((e) => {
      snapshotLoad = null; // a later call may retry
      throw e instanceof CatalogUnavailableError ? e : new CatalogUnavailableError();
    });
  }
  return snapshotLoad;
};

const initLocalData = () => {
  // no generated demo products / orders any more (they looked like the store's catalogue)
  if (!localStorage.getItem(CATALOG_SOURCE_KEY)) localStorage.removeItem(KEYS.PRODUCTS);
  if (!localStorage.getItem(KEYS.ORDERS)) {
    localStorage.setItem(KEYS.ORDERS, JSON.stringify([]));
  }
  if (!localStorage.getItem(KEYS.USERS)) {
    const defaultAdmin: User = {
      id: 'admin-1',
      name: 'Admin User',
      email: 'admin@antastore.com',
      role: 'admin',
      password: 'admin',
      orders: [],
    };
    localStorage.setItem(KEYS.USERS, JSON.stringify([defaultAdmin]));
  }
};

initLocalData();

// ==============================
// ✅ Types for listing products
// ==============================

export type ProductListSort = 'newest' | 'price-asc' | 'price-desc' | 'rating';

export type ProductListArgs = {
  q?: string;
  category?: string;
  subcategory?: string;
  priceMax?: number;
  minRating?: number;
  sort?: ProductListSort;
  pageSize?: number;
  cursor?: DocumentSnapshot | null;
};

export type ProductListResult = {
  items: Product[];
  nextCursor: DocumentSnapshot | null;
};

/**
 * ✅ DB Service
 * - Firebase ON: Firestore
 * - Firebase OFF: LocalStorage + MOCK
 */
export const db = {
  products: {
    /** what visitors see: the public aggregate + the products changed since (see readPublicCatalogue) */
    getAll: async (): Promise<Product[]> => {
      if (firebaseReady()) {
        if (!publicMemo || Date.now() - publicMemo.at > PUBLIC_MEMO_MS) {
          const p = readPublicCatalogue();
          publicMemo = { at: Date.now(), p };
          p.catch(() => { if (publicMemo?.p === p) publicMemo = null; });
        }
        return publicMemo.p;
      }

      await ensureLocalCatalog();
      return JSON.parse(localStorage.getItem(KEYS.PRODUCTS) || '[]');
    },

    /** the dashboard's read: the full `products` collection, always fresh (never the aggregate) */
    getAllFresh: async (): Promise<Product[]> => {
      if (firebaseReady()) {
        const list = await readAllProducts();
        publicMemo = { at: Date.now(), p: Promise.resolve(list) };
        return list;
      }
      await ensureLocalCatalog();
      return JSON.parse(localStorage.getItem(KEYS.PRODUCTS) || '[]');
    },

    /**
     * DASHBOARD ONLY: the FULL documents of the products written since sinceMs (every product write stamps
     * catUpdatedAtMs in the same commit). After an order's stock moved (delivered / returned, by the Worker) the
     * dashboard merges these over the list it already holds instead of reading the whole catalogue again.
     */
    getChangedFresh: async (sinceMs: number): Promise<Product[]> => {
      if (!firebaseReady()) return [];
      const snap = await getDocs(query(collection(firestore, 'products'), where(STAMP_FIELD, '>', Math.max(0, sinceMs))));
      return snap.docs.map((d) => ({ ...(d.data() as any), id: d.id } as Product));
    },

    list: async (args: ProductListArgs): Promise<ProductListResult> => {
      const {
        q = '',
        category = '',
        subcategory = '',
        priceMax,
        minRating,
        sort = 'newest',
        pageSize = 20,
        cursor = null,
      } = args || {};

      if (!firebaseReady()) {
        await ensureLocalCatalog();
        const all = JSON.parse(localStorage.getItem(KEYS.PRODUCTS) || '[]') as any[];
        const qNorm = normalizeIndex(q);

        let result = all;

        if (qNorm) {
          result = result.filter((p) => {
            const idx = normalizeIndex(`${p?.name ?? ''} ${p?.nameEn ?? ''}`);
            return idx.startsWith(qNorm);
          });
        }

        if (category) result = result.filter((p) => String(p?.category) === String(category));
        if (subcategory) result = result.filter((p) => String(p?.subcategory) === String(subcategory));

        if (typeof priceMax === 'number' && Number.isFinite(priceMax)) {
          result = result.filter((p) => Number(p?.price || 0) <= priceMax);
        }

        if (typeof minRating === 'number' && minRating > 0) {
          result = result.filter((p) => Number(p?.ratingAvg || 0) >= minRating);
        }

        const sorted = [...result];
        if (sort === 'price-asc') sorted.sort((a, b) => Number(a?.price || 0) - Number(b?.price || 0));
        else if (sort === 'price-desc') sorted.sort((a, b) => Number(b?.price || 0) - Number(a?.price || 0));
        else if (sort === 'rating') sorted.sort((a, b) => Number(b?.ratingAvg || 0) - Number(a?.ratingAvg || 0));
        else sorted.sort((a, b) => Number(b?.createdAt || 0) - Number(a?.createdAt || 0));

        return { items: sorted.slice(0, pageSize), nextCursor: null };
      }

      const colRef = collection(firestore, 'products');

      const qNorm = normalizeIndex(q);
      const constraints: any[] = [];

      if (category) constraints.push(where('category', '==', category));
      if (subcategory) constraints.push(where('subcategory', '==', subcategory));

      if (typeof priceMax === 'number' && Number.isFinite(priceMax)) {
        constraints.push(where('price', '<=', priceMax));
      }

      if (typeof minRating === 'number' && minRating > 0) {
        constraints.push(where('ratingAvg', '>=', minRating));
      }

      if (qNorm) {
        constraints.push(where('nameIndex', '>=', qNorm));
        constraints.push(where('nameIndex', '<=', prefixEnd(qNorm)));
        constraints.push(orderBy('nameIndex', 'asc'));
      } else {
        if (sort === 'price-asc') constraints.push(orderBy('price', 'asc'));
        else if (sort === 'price-desc') constraints.push(orderBy('price', 'desc'));
        else if (sort === 'rating') constraints.push(orderBy('ratingAvg', 'desc'));
        else constraints.push(orderBy('createdAt', 'desc'));
      }

      constraints.push(limit(Math.max(1, Math.min(60, Math.floor(pageSize)))));

      let qRef = query(colRef, ...constraints);
      if (cursor) qRef = query(colRef, ...constraints, startAfter(cursor));

      const snap = await getDocs(qRef);

      const items = snap.docs.map((d) => ({ ...(d.data() as any), id: d.id } as Product));
      const nextCursor =
        snap.docs.length === Math.max(1, Math.min(60, Math.floor(pageSize)))
          ? snap.docs[snap.docs.length - 1]
          : null;

      return { items, nextCursor };
    },

    getById: async (id: string): Promise<Product | undefined> => {
      if (firebaseReady()) {
        const docRef = doc(firestore, 'products', id);
        const docSnap = await getDoc(docRef);
        return docSnap.exists() ? ({ ...(docSnap.data() as any), id: docSnap.id } as Product) : undefined;
      }

      await ensureLocalCatalog();
      const products = JSON.parse(localStorage.getItem(KEYS.PRODUCTS) || '[]');
      return products.find((p: Product) => p.id === id);
    },

    // (no browser-side stock deduction exists: the order Worker deducts stock only when an order is delivered)

    /**
     * Create products whose id does not exist yet; an existing product is NEVER overwritten (its stock, colours /
     * sizes, ratings stay as they are). Returns the ids added and the ids that already existed (csvImport.ts).
     */
    addNewOnly: async (newProducts: Product[]): Promise<{ added: string[]; existing: string[] }> => {
      const enriched = newProducts.map(ensureProductSearchFields);
      if (firebaseReady()) {
        return createProductsIfAbsent({ runTransaction: runTransaction as any, doc: doc as any }, firestore, enriched as any[], (p) => cleanForFirestore(p));
      }
      const products = JSON.parse(localStorage.getItem(KEYS.PRODUCTS) || '[]');
      const ids = new Set(products.map((p: Product) => String(p.id)));
      const fresh = enriched.filter((p) => !ids.has(String(p.id)));
      localStorage.setItem(KEYS.PRODUCTS, JSON.stringify([...products, ...fresh]));
      return { added: fresh.map((p) => String(p.id)), existing: enriched.filter((p) => ids.has(String(p.id))).map((p) => String(p.id)) };
    },

    /** "Add product": create-only as well — an id that already exists is refused (ProductExistsError), never overwritten */
    add: async (newProducts: Product[]): Promise<Product[]> => {
      const r = await db.products.addNewOnly(newProducts);
      if (r.existing.length) throw new ProductExistsError(r.existing);
      return newProducts.map(ensureProductSearchFields);
    },

    delete: async (id: string): Promise<Product[]> => {
      if (firebaseReady()) return deleteProductEverywhere(id);

      const products = JSON.parse(localStorage.getItem(KEYS.PRODUCTS) || '[]');
      const updated = products.filter((p: Product) => p.id !== id);
      localStorage.setItem(KEYS.PRODUCTS, JSON.stringify(updated));
      return updated;
    },

    /**
     * @param baseline the product as the editor was OPENED with. Stock numbers the admin did not touch keep their
     *                 CURRENT Firestore value (a delivery deducted meanwhile is never undone); a stock the admin changed
     *                 while Firestore also changed it -> StaleStockError, nothing saved (stockMerge.ts). Read + write in
     *                 one Firestore transaction (retried by the SDK if the product changes in between).
     */
    update: async (updatedProduct: Product, baseline?: Product | null): Promise<Product[]> => {
      if (firebaseReady()) {
        const enriched = ensureProductSearchFields(updatedProduct);
        await saveProductGuarded({ runTransaction: runTransaction as any, doc: doc as any }, firestore, enriched as any, baseline as any, cleanForFirestore);
        return db.products.getAllFresh();
      }

      const products = JSON.parse(localStorage.getItem(KEYS.PRODUCTS) || '[]');
      const index = products.findIndex((p: Product) => p.id === updatedProduct.id);
      if (index !== -1) {
        products[index] = ensureProductSearchFields(updatedProduct);
        localStorage.setItem(KEYS.PRODUCTS, JSON.stringify(products));
      }
      return products;
    },
  },

    orders: {
    /**
     * ✅ Admin (2026-12-24, services/adminOrderFeed.ts): the LATEST `size` orders only, live (newest first).
     * cb(list, full) — full = the window is full (older orders exist / may exist: "load older orders").
     */
    subscribeRecent: (size: number, cb: (orders: Order[], full: boolean) => void, onError?: (error: any) => void) => {
      const n = Math.max(1, Math.min(MAX_WINDOW, Math.floor(size)));
      if (firebaseReady()) {
        const qRef = query(collection(firestore, 'orders'), orderBy('createdAt', 'desc'), limit(n));
        return onSnapshot(qRef, (snap) => cb(snap.docs.map((d) => ({ ...(d.data() as any), id: d.id } as Order)), snap.size >= n), (error) => {
          console.error('db.orders.subscribeRecent failed:', error);
          onError?.(error);
        });
      }
      const all = sortNewestFirst<Order>(JSON.parse(localStorage.getItem(KEYS.ORDERS) || '[]'));
      cb(all.slice(0, n), all.length > n);
      return () => {};
    },

    /** ✅ Admin: the orders still marked "new", live (the badge + the "new order" toast); capped, the count stays exact */
    subscribeNew: (cb: (orders: Order[]) => void, onError?: (error: any) => void) => {
      if (firebaseReady()) {
        const qRef = query(collection(firestore, 'orders'), where('status', 'in', ['new', 'New', 'NEW']), limit(NEW_ORDERS_CAP));
        return onSnapshot(qRef, (snap) => cb(snap.docs.map((d) => ({ ...(d.data() as any), id: d.id } as Order))), (error) => {
          console.error('db.orders.subscribeNew failed:', error);
          onError?.(error);
        });
      }
      cb(JSON.parse(localStorage.getItem(KEYS.ORDERS) || '[]').filter(isNewOrder));
      return () => {};
    },

    /**
     * ✅ Admin: the totals WITHOUT reading the orders — Firestore aggregation (count + sum of `total`): billed 1 read per
     * 1,000 orders. newCount = the exact number of "new" orders (the live "new" list is capped).
     */
    stats: async (): Promise<{ count: number; sales: number; newCount: number }> => {
      if (firebaseReady()) {
        const col = collection(firestore, 'orders');
        const [all, fresh] = await Promise.all([
          getAggregateFromServer(col, { count: count(), sales: sum('total') }),
          getCountFromServer(query(col, where('status', 'in', ['new', 'New', 'NEW']))),
        ]);
        return { count: all.data().count, sales: Number(all.data().sales) || 0, newCount: fresh.data().count };
      }
      const list = JSON.parse(localStorage.getItem(KEYS.ORDERS) || '[]');
      return { count: list.length, sales: list.reduce((s: number, o: any) => s + (Number(o.total) || 0), 0), newCount: list.filter(isNewOrder).length };
    },

    /**
     * ✅ Admin: find ANY order (also one far older than the window) by its number, the customer's phone or e-mail —
     * exact queries (a few reads), live like the list. cb(null) = nothing to search for (show the normal list).
     */
    subscribeSearch: (term: string, cb: (orders: Order[] | null) => void, onError?: (error: any) => void) => {
      const s = classifyOrderSearch(term);
      if (s.kind === 'none') { cb(null); return () => {}; }
      if (!firebaseReady()) {
        const all: any[] = JSON.parse(localStorage.getItem(KEYS.ORDERS) || '[]');
        cb(all.filter((o) => (s.kind === 'id' && s.ids.includes(String(o.id))) || (s.kind === 'phone' && s.phones.includes(String(o.address?.phone || ''))) || (s.kind === 'email' && String(o.customerEmail || '').toLowerCase() === s.email)));
        return () => {};
      }
      const fail = (error: any) => { console.error('db.orders.subscribeSearch failed:', error); onError?.(error); };
      if (s.kind === 'id') {
        const found = new Map<string, Order | null>();
        const unsubs = s.ids.map((id) => onSnapshot(doc(firestore, 'orders', id), (d) => {
          found.set(id, d.exists() ? ({ ...(d.data() as any), id: d.id } as Order) : null);
          if (found.size === s.ids.length) cb([...new Map([...found.values()].filter(Boolean).map((o) => [o!.id, o!])).values()]);
        }, fail));
        return () => unsubs.forEach((u) => u());
      }
      const qRef = s.kind === 'phone'
        ? query(collection(firestore, 'orders'), where('address.phone', 'in', s.phones), limit(SEARCH_LIMIT))
        : query(collection(firestore, 'orders'), where('customerEmail', 'in', [s.email, term.trim()].filter((v, i, a) => a.indexOf(v) === i)), limit(SEARCH_LIMIT));
      return onSnapshot(qRef, (snap) => cb(sortNewestFirst(snap.docs.map((d) => ({ ...(d.data() as any), id: d.id } as Order)))), fail);
    },

    /**
     * ✅ Realtime subscription (Admin)
     */
   subscribeAll: (
  cb: (orders: Order[]) => void,
  onError?: (error: any) => void
) => {
  if (firebaseReady()) {
    const qRef = query(collection(firestore, 'orders'), orderBy('createdAt', 'desc'));

    return onSnapshot(
      qRef,
      (snap) => {
        const items = snap.docs.map(
          (d) => ({ ...(d.data() as any), id: d.id } as Order)
        );
        cb(items);
      },
      (error) => {
        console.error('db.orders.subscribeAll failed:', error);
        onError?.(error);
      }
    );
  }

  cb(JSON.parse(localStorage.getItem(KEYS.ORDERS) || '[]'));
  return () => {};
},
    getAll: async (): Promise<Order[]> => {
      if (firebaseReady()) {
        const qRef = query(collection(firestore, 'orders'), orderBy('createdAt', 'desc'));
        const snapshot = await getDocs(qRef);
        return snapshot.docs.map((d) => ({ ...(d.data() as any), id: d.id } as Order));
      }

      return new Promise((resolve) => {
        setTimeout(() => resolve(JSON.parse(localStorage.getItem(KEYS.ORDERS) || '[]')), 300);
      });
    },

    getByUserId: async (userId: string): Promise<Order[]> => {
      if (firebaseReady()) {
        const qRef = query(collection(firestore, 'orders'), where('userId', '==', userId), orderBy('createdAt', 'desc'));
        const snapshot = await getDocs(qRef);
        return snapshot.docs.map((d) => ({ ...(d.data() as any), id: d.id } as Order));
      }

      const orders = JSON.parse(localStorage.getItem(KEYS.ORDERS) || '[]');
      return orders.filter((o: Order) => o.userId === userId);
    },

    getById: async (id: string): Promise<Order | undefined> => {
      if (firebaseReady()) {
        const docRef = doc(firestore, 'orders', id);
        const docSnap = await getDoc(docRef);
        return docSnap.exists() ? ({ ...(docSnap.data() as any), id: docSnap.id } as Order) : undefined;
      }

      const orders = JSON.parse(localStorage.getItem(KEYS.ORDERS) || '[]');
      return orders.find((o: Order) => o.id === id);
    },

    hasPurchasedProduct: async (userId: string, productId: string, allowedStatuses: any[] = ['processing', 'shipped', 'delivered']): Promise<boolean> => {
      const uid = String(userId || '').trim();
      const pid = String(productId || '').trim();

      if (!uid || !pid) return false;
      if (uid === 'guest') return false;

      const orders = await db.orders.getByUserId(uid);

      return orders.some((o: any) => {
        if (!allowedStatuses.includes(o.status)) return false;
        const items = Array.isArray(o.items) ? o.items : [];
        return items.some((it: any) => it?.productId === pid);
      });
    },

    /**
     * ✅ Create order (GLOBAL SAFE):
     * - status: "new"
     * - seenByAdmin: false
     * - createdAt/updatedAt: serverTimestamp() ALWAYS in Firebase mode
     */
    create: async (order: Order): Promise<Order> => {
  const anyOrder: any = order as any;

  const base: any = {
    ...anyOrder,
    status: String(anyOrder?.status || 'new').toLowerCase(),
    seenByAdmin: typeof anyOrder?.seenByAdmin === 'boolean' ? anyOrder.seenByAdmin : false,
  };

  if (firebaseReady()) {
    const payload = cleanForFirestore({
      ...base,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    try {
      await setDoc(doc(firestore, 'orders', anyOrder.id), payload as any);
      return order;
    } catch (error) {
      console.error('db.orders.create failed:', error, {
        orderId: anyOrder?.id,
      });
      throw error;
    }
  }

  const orders = JSON.parse(localStorage.getItem(KEYS.ORDERS) || '[]');
  orders.unshift({
    ...base,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  localStorage.setItem(KEYS.ORDERS, JSON.stringify(orders));
  // no stock change here: the store deducts stock only when an order is DELIVERED (order Worker, STOCK_POLICY=on_delivery)

  return new Promise((resolve) => setTimeout(() => resolve(order), 800));
},

    /**
     * ✅ Update status + updatedAt + seenByAdmin
     */
    updateStatus: async (id: string, status: any): Promise<Order[]> => {
      const nextStatus = String(status || '').toLowerCase();

      if (firebaseReady()) {
        await updateDoc(doc(firestore, 'orders', id), {
          status: nextStatus,
          seenByAdmin: true,
          updatedAt: serverTimestamp(),
        } as any);

        return db.orders.getAll();
      }

      const orders = JSON.parse(localStorage.getItem(KEYS.ORDERS) || '[]');
      const index = orders.findIndex((o: any) => o.id === id);
      if (index !== -1) {
        orders[index].status = nextStatus;
        orders[index].seenByAdmin = true;
        orders[index].updatedAt = new Date().toISOString();
        localStorage.setItem(KEYS.ORDERS, JSON.stringify(orders));
      }
      return orders;
    },
  },

  users: {
    login: async (email: string, password: string): Promise<User | null> => {
      if (firebaseReady()) {
        try {
          const userCredential = await signInWithEmailAndPassword(auth, email, password);
          const uid = userCredential.user.uid;

          const docRef = doc(firestore, 'users', uid);
          const docSnap = await getDoc(docRef);

          if (docSnap.exists()) {
            const userData = docSnap.data() as any;
            const user: User = {
              id: uid,
              name: userData.name || userCredential.user.displayName || 'User',
              email: userCredential.user.email || '',
              role: userData.role || 'customer',
              orders: userData.orders || [],
            };
            return user;
          }

          return {
            id: uid,
            name: userCredential.user.displayName || 'User',
            email: userCredential.user.email || '',
            role: 'customer',
            orders: [],
          };
        } catch (error) {
          console.error('Login Error:', error);
          throw error;
        }
      }

      const users: User[] = JSON.parse(localStorage.getItem(KEYS.USERS) || '[]');
      const user = users.find((u) => u.email === email && u.password === password);
      if (user) {
        localStorage.setItem(KEYS.CURRENT_USER, JSON.stringify(user));
        return new Promise((resolve) => setTimeout(() => resolve(user), 500));
      }
      throw new Error('Invalid email or password (Mock)');
    },

    register: async (user: User): Promise<User> => {
      if (firebaseReady()) {
        try {
          // 1. إنشاء الحساب في فايربيس
          const userCredential = await createUserWithEmailAndPassword(
            auth,
            user.email,
            user.password || '123456'
          );
          const uid = userCredential.user.uid;

          // 2. تحديث الاسم
          await updateProfile(userCredential.user, { displayName: user.name });

          // 🚀 3. الإضافة العالمية: إرسال الإيميل فوراً بعد نجاح الإنشاء
          try {
            await sendEmailVerification(userCredential.user);
            console.log("✅ Verification email sent successfully!");
          } catch (emailErr) {
            console.error("⚠️ Failed to send verification email:", emailErr);
            // لا نوقف عملية التسجيل إذا فشل الإيميل، لكن نسجل الخطأ
          }

          // 4. حفظ بيانات المستخدم في قاعدة البيانات (Firestore)
          const firestoreUser: any = cleanForFirestore({
            id: uid,
            name: user.name,
            email: user.email,
            role: user.role || 'customer',
            orders: [],
            createdAt: new Date().toISOString(),
          });

          await setDoc(doc(firestore, 'users', uid), firestoreUser);

          return { ...user, id: uid };
        } catch (error) {
          console.error('Registration Error:', error);
          throw error;
        }
      }

      // --- Fallback (Mock) ---
      const users: User[] = JSON.parse(localStorage.getItem(KEYS.USERS) || '[]');
      const existing = users.find((u) => u.email === user.email);
      if (existing) throw new Error('Email already exists (Mock)');

      users.push(user);
      localStorage.setItem(KEYS.USERS, JSON.stringify(users));
      localStorage.setItem(KEYS.CURRENT_USER, JSON.stringify(user));
      return new Promise((resolve) => setTimeout(() => resolve(user), 500));
    },

    getCurrent: (): User | null => {
      const stored = localStorage.getItem(KEYS.CURRENT_USER);
      return stored ? JSON.parse(stored) : null;
    },

    logout: async () => {
      localStorage.removeItem(KEYS.CURRENT_USER);
      if (firebaseReady()) {
        await signOut(auth);
      }
    },
  },
};