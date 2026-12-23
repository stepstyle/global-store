// The PUBLIC CATALOGUE AGGREGATE (services/catalogueAggregate.ts) read as ONE plain GET (Firestore REST "list
// documents" of `publicCatalogue`), started when the app starts — or already by index.html in a production build
// (scripts/product-early.mjs) — instead of a Firestore Lite query.
//
// Why a plain GET: measured from Jordan (December 2026), every request to firestore.googleapis.com waits ~2.7 s before
// its first byte; a Lite query is a POST with custom headers (a CORS preflight first: two waits). A plain GET without
// credentials needs no preflight, and index.html can send it while the app's script still downloads.
//
// Why the aggregate (2026-12-23): the old early read listed the whole `products` collection = 139 billed reads per
// page load. The aggregate is 1 read per part (one part today). The products changed since it was built are read right
// after (storage.ts) and merged, so what the visitor sees is as fresh as before.
//
// Used ONLY when every part is plain data the SDK would give identically and the parts fit together
// (catalogueAggregate.ts assembleCatalogue); anything else (no aggregate yet, a Timestamp in a product, a missing part,
// a network / rules error) -> null, and storage.ts reads the aggregate with Lite, then the full catalogue as before.

import { decodePlainFields, type EarlyReadTarget } from './productEarly.ts';
import { CATALOGUE_COLLECTION, MAX_PARTS, assembleCatalogue, type AssembledCatalogue } from './catalogueAggregate.ts';

const NAME_RE = new RegExp(`/documents/${CATALOGUE_COLLECTION}/part-(\\d{1,2})$`);

/** where: Firestore REST list of `publicCatalogue` (cloud: public web key; the local emulator only for tests) */
export function catalogueListUrl(t: EarlyReadTarget): string | null {
  if (!t || !/^[a-z0-9-]{1,64}$/.test(t.projectId)) return null;
  const path = `/v1/projects/${t.projectId}/databases/(default)/documents/${CATALOGUE_COLLECTION}?pageSize=${MAX_PARTS}`;
  if (t.kind === 'cloud') return /^[A-Za-z0-9_-]{10,100}$/.test(t.apiKey) ? `https://firestore.googleapis.com${path}&key=${t.apiKey}` : null;
  if (!/^(127\.0\.0\.1|localhost)$/.test(t.host) || !Number.isInteger(t.port)) return null;
  return `http://${t.host}:${t.port}${path}`;
}

/** builtAt: the server timestamp the dashboard wrote (RFC 3339) -> ms; anything else -> NaN */
function timestampMs(v: any): number {
  if (!v || typeof v !== 'object' || typeof v.timestampValue !== 'string') return NaN;
  const ms = Date.parse(v.timestampValue);
  return Number.isFinite(ms) ? ms : NaN;
}

/** the REST answer -> the assembled aggregate, or null when anything is missing / not plain / does not fit together */
export function decodeCatalogue(json: any): AssembledCatalogue | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  if (json.nextPageToken) return null;
  const docs = json.documents === undefined ? [] : json.documents; // no aggregate yet answers {}
  if (!Array.isArray(docs) || !docs.length) return null;
  const parts = [];
  for (const d of docs) {
    const m = d && typeof d.name === 'string' ? NAME_RE.exec(d.name) : null;
    if (!m || !d.fields || typeof d.fields !== 'object') return null;
    const { builtAt, ...rest } = d.fields;
    const data = decodePlainFields(rest);
    if (!data || Number(data.part) !== Number(m[1])) return null;
    parts.push({ ...data, builtAtMs: timestampMs(builtAt) });
  }
  return assembleCatalogue(parts as any);
}

let early: Promise<AssembledCatalogue | null> | null = null;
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
      // an answer came (the aggregate, or none yet): use it as it is — asking again would only cost another read
      if (json) return decodeCatalogue(json);
      // the page's request failed: the app asks once itself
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
export function takeEarlyCatalogue(): Promise<AssembledCatalogue | null> | null {
  const p = early;
  early = null;
  return p;
}

/** test helper */
export function __resetEarlyCatalogue(): void { early = null; started = false; }
