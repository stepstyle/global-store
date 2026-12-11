// The whole catalogue read as ONE plain GET (Firestore REST "list documents"), started when the app starts — or already
// by index.html in a production build (scripts/product-early.mjs) — instead of the Firestore Lite query.
//
// Why: measured from Jordan (December 2026), EVERY request to firestore.googleapis.com waits ~2.7 s before its first byte
// (curl, no throttling: a 4.7 KB document as much as the catalogue). The Lite query is a POST with custom headers, so
// the browser first sends a CORS preflight (OPTIONS) and waits for it too: two waits (~5.4 s) before the products, and
// the request could only start after the app's script had run. A plain GET without credentials needs no preflight
// (one wait), and index.html can send it while the app's script still downloads.
//
// Same data as before: the same public collection (rules: products `allow read: if true`), same project, live prices
// and stock (no cache). The answer is used ONLY when every document is plain data the SDK would give identically
// (services/productEarly.ts decoder) and it fits in one page; anything else (a Timestamp, an odd id, more than one page,
// a network / rules error) -> null, and the usual Lite / SDK read runs exactly as before.

import type { Product } from '../types';
import { decodeProductDocument, type EarlyReadTarget } from './productEarly.ts';

/** one page is the whole catalogue (139 documents in December 2026); a bigger catalogue uses the usual read */
export const CATALOGUE_PAGE_SIZE = 300;
const NAME_RE = /\/documents\/products\/([A-Za-z0-9_-]{1,128})$/;

/** where: Firestore REST list of `products` (cloud: public web key; the local emulator only for tests) */
export function catalogueListUrl(t: EarlyReadTarget): string | null {
  if (!t || !/^[a-z0-9-]{1,64}$/.test(t.projectId)) return null;
  const path = `/v1/projects/${t.projectId}/databases/(default)/documents/products?pageSize=${CATALOGUE_PAGE_SIZE}`;
  if (t.kind === 'cloud') return /^[A-Za-z0-9_-]{10,100}$/.test(t.apiKey) ? `https://firestore.googleapis.com${path}&key=${t.apiKey}` : null;
  if (!/^(127\.0\.0\.1|localhost)$/.test(t.host) || !Number.isInteger(t.port)) return null;
  return `http://${t.host}:${t.port}${path}`;
}

/** the REST answer -> the same list the catalogue read builds ([{...data, id}]), or null when anything is not plain */
export function decodeCatalogue(json: any): Product[] | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  if (json.nextPageToken) return null; // more than one page: the usual read (one query, every product)
  const docs = json.documents === undefined ? [] : json.documents; // an empty collection answers {}
  if (!Array.isArray(docs)) return null;
  const out: Product[] = [];
  for (const d of docs) {
    const m = d && typeof d.name === 'string' ? NAME_RE.exec(d.name) : null;
    if (!m) return null;
    const p = decodeProductDocument(d, m[1]);
    if (!p) return null;
    out.push(p);
  }
  return out;
}

let early: Promise<Product[] | null> | null = null;
let started = false;

/** start the read (once per page load). A read already started by index.html for the SAME project is taken over. */
export function startEarlyCatalogue(target: EarlyReadTarget | null, deps: { fetch?: typeof fetch; win?: unknown } = {}): void {
  if (started || !target) return;
  const url = catalogueListUrl(target);
  const f = deps.fetch || (typeof fetch === 'function' ? fetch : null);
  if (!url || !f) return;
  started = true;
  const w = (deps.win !== undefined ? deps.win : typeof window !== 'undefined' ? window : null) as any;
  const handed = w && w.__catalogueEarly && typeof w.__catalogueEarly === 'object' ? w.__catalogueEarly : null;
  if (w) { try { delete w.__catalogueEarly; } catch { w.__catalogueEarly = undefined; } }
  // (an admin's localStorage project override = this app reads elsewhere -> its own request; the emulator never takes it)
  const fromPage = handed && target.kind === 'cloud' && handed.projectId === target.projectId
    && handed.r && typeof handed.r.then === 'function' ? (handed.r as Promise<unknown>) : null;
  early = (async () => {
    if (fromPage) {
      const json = await fromPage.catch(() => null);
      const list = json ? decodeCatalogue(json) : null;
      if (list) return list;
      // the page's request failed or brought something odd: the app asks once itself
    }
    try {
      const r = await f(url, { method: 'GET', credentials: 'omit', cache: 'no-store' });
      if (!r || r.status !== 200) return null;
      return decodeCatalogue(await r.json());
    } catch {
      return null;
    }
  })();
}

/** the early answer, ONCE (the app's first catalogue read); later reads (admin saves…) always read again */
export function takeEarlyCatalogue(): Promise<Product[] | null> | null {
  const p = early;
  early = null;
  return p;
}

/** test helper */
export function __resetEarlyCatalogue(): void { early = null; started = false; }
