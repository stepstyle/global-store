// The PUBLIC CATALOGUE AGGREGATE as ONE plain GET (src/services/catalogueEarly.ts + the index.html script in
// scripts/product-early.mjs): same address everywhere (`publicCatalogue`, never the whole `products` collection),
// decoded exactly like the SDK, anything odd -> null (storage.ts then reads with Lite / the full catalogue), taken over
// once from index.html for the same project only, never in a sandbox / local-test build.
//   node --test tests/unit/catalogueEarly.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const C = await import('../../src/services/catalogueEarly.ts');
const { catalogueEarlyScript, productEarlyScript, publicFirebaseIds } = await import('../../scripts/product-early.mjs');
const cloud = { kind: 'cloud', projectId: 'antastore1-82b50', apiKey: 'AIzaSyTESTkey_0123456789abcdef' };
const emu = { kind: 'emulator', projectId: 'antastore1-82b50', host: '127.0.0.1', port: 8080 };
const BUILT = '2026-12-23T10:00:00.123Z';
const partDoc = (n, products, extra = {}) => ({
  name: `projects/antastore1-82b50/databases/(default)/documents/publicCatalogue/part-${n}`,
  fields: {
    schema: { integerValue: '1' }, version: { stringValue: 'vtest-abcdef' }, part: { integerValue: String(n) },
    parts: { integerValue: String(extra.parts ?? 1) }, count: { integerValue: String(extra.count ?? products.length) },
    json: { stringValue: JSON.stringify(products) }, builtAt: { timestampValue: extra.builtAt ?? BUILT },
  },
});
const answer = (products, extra) => ({ documents: [partDoc(0, products, extra)] });
beforeEach(() => C.__resetEarlyCatalogue());

test('address: the aggregate collection (never all products), one page of 20 parts; the emulator only on this machine', () => {
  assert.equal(C.catalogueListUrl(cloud), 'https://firestore.googleapis.com/v1/projects/antastore1-82b50/databases/(default)/documents/publicCatalogue?pageSize=20&key=AIzaSyTESTkey_0123456789abcdef');
  assert.equal(C.catalogueListUrl(emu), 'http://127.0.0.1:8080/v1/projects/antastore1-82b50/databases/(default)/documents/publicCatalogue?pageSize=20');
  assert.ok(!/documents\/products/.test(C.catalogueListUrl(cloud)), 'no per-product billed list');
  assert.equal(C.catalogueListUrl({ ...cloud, apiKey: 'x"<' }), null);
  assert.equal(C.catalogueListUrl({ ...cloud, projectId: 'Bad/Project' }), null);
  assert.equal(C.catalogueListUrl({ ...emu, host: 'evil.example' }), null);
  assert.equal(C.catalogueListUrl(null), null);
});

test('decoded: the products of every part in order, the version and the SERVER build time in ms', () => {
  const p1 = { id: 'p-1', name: 'قلم', price: 1.5, stock: 7, images: ['https://x/a.jpg'], variant: { size: 'L' }, note: null };
  const p2 = { id: 'p-2', name: 'دفتر' };
  assert.deepEqual(C.decodeCatalogue(answer([p1, p2])), { products: [p1, p2], version: 'vtest-abcdef', builtAtMs: Date.parse(BUILT) });
  // two parts, listed in any order
  const two = { documents: [partDoc(1, [p2], { parts: 2, count: 2 }), partDoc(0, [p1], { parts: 2, count: 2 })] };
  assert.deepEqual(C.decodeCatalogue(two).products, [p1, p2]);
  assert.equal(C.decodeCatalogue({}), null, 'no aggregate yet -> null (the full read runs)');
});

test('anything not plain, not complete or not fitting together -> null, and the usual read runs', () => {
  const ok = partDoc(0, [{ id: 'a' }]);
  const withField = (d, k, v) => ({ ...d, fields: { ...d.fields, [k]: v } });
  for (const bad of [
    null, [], 'x', { documents: 'x' },
    { documents: [ok], nextPageToken: 'more' },                                                    // more than one page
    { documents: [withField(ok, 'builtAt', { stringValue: BUILT })] },                             // not a server timestamp
    { documents: [withField(ok, 'schema', { integerValue: '2' })] },                               // unknown schema
    { documents: [withField(ok, 'ref', { referenceValue: 'projects/x' })] },                       // special value
    { documents: [withField(ok, 'json', { stringValue: '{not json' })] },
    { documents: [withField(ok, 'json', { stringValue: '[{"id":"a"},{"id":"a"}]' })] },          // duplicate id
    { documents: [withField(ok, 'count', { integerValue: '5' })] },                                // count mismatch
    { documents: [partDoc(0, [{ id: 'a' }], { parts: 2 })] },                                      // a part missing
    { documents: [partDoc(0, [{ id: 'a' }], { parts: 2, count: 2 }), partDoc(1, [{ id: 'b' }], { parts: 2, count: 2, builtAt: '2026-12-23T11:00:00Z' })] }, // two builds mixed
    { documents: [{ ...ok, name: 'projects/x/databases/(default)/documents/products/part-0' }] }, // another collection
    { documents: [{ ...ok, name: 'projects/x/databases/(default)/documents/publicCatalogue/part-1' }] }, // name != part
    { documents: [{ fields: ok.fields }] },
  ]) assert.equal(C.decodeCatalogue(bad), null, JSON.stringify(bad).slice(0, 100));
});

test('started once; the answer is taken ONCE (the first catalogue read); errors -> null', async () => {
  let n = 0; const f = async (url, init) => { n++; assert.equal(init.method, 'GET'); assert.equal(init.credentials, 'omit'); assert.equal(init.cache, 'no-store'); assert.ok(!init.headers, 'no custom header = no CORS preflight'); return { status: 200, json: async () => answer([{ id: 'p-1', name: 'a' }]) }; };
  C.startEarlyCatalogue(cloud, { fetch: f, win: {} }); C.startEarlyCatalogue(cloud, { fetch: f, win: {} });
  assert.equal(n, 1, 'one request per page load');
  assert.deepEqual((await C.takeEarlyCatalogue()).products, [{ id: 'p-1', name: 'a' }]);
  assert.equal(C.takeEarlyCatalogue(), null, 'later reads (admin saves…) always read again');
  for (const fail of [async () => ({ status: 403, json: async () => ({}) }), async () => { throw new Error('offline'); }, async () => ({ status: 200, json: async () => { throw new Error('bad json'); } })]) {
    C.__resetEarlyCatalogue(); C.startEarlyCatalogue(cloud, { fetch: fail, win: {} });
    assert.equal(await C.takeEarlyCatalogue(), null);
  }
  C.__resetEarlyCatalogue(); C.startEarlyCatalogue(null, { fetch: f, win: {} }); assert.equal(C.takeEarlyCatalogue(), null, 'no target (mock / sandbox) -> nothing');
});

test('handover from index.html: an answer from the page is used as it is (even "no aggregate yet") — never a second billed read', async () => {
  const appFetch = () => { let n = 0; return { get n() { return n; }, fetch: async () => { n++; return { status: 200, json: async () => answer([{ id: 'p-1', name: 'app' }]) }; } }; };
  let f = appFetch(); const win = { __catalogueEarly: { projectId: cloud.projectId, r: Promise.resolve(answer([{ id: 'p-1', name: 'page' }])) } };
  C.startEarlyCatalogue(cloud, { fetch: f.fetch, win });
  assert.equal((await C.takeEarlyCatalogue()).products[0].name, 'page'); assert.equal(f.n, 0); assert.equal(win.__catalogueEarly, undefined, 'taken once');
  // the page got an answer but there is no (valid) aggregate: null, and NO second request (storage.ts reads with Lite)
  for (const json of [{}, { documents: [{ name: 'x', fields: {} }] }]) {
    C.__resetEarlyCatalogue(); f = appFetch();
    C.startEarlyCatalogue(cloud, { fetch: f.fetch, win: { __catalogueEarly: { projectId: cloud.projectId, r: Promise.resolve(json) } } });
    assert.equal(await C.takeEarlyCatalogue(), null); assert.equal(f.n, 0);
  }
  // another project / the page's request failed / not a promise -> the app asks once itself
  for (const handed of [
    { projectId: 'another-project', r: Promise.resolve(answer([{ id: 'p-1', name: 'page' }])) },
    { projectId: cloud.projectId, r: Promise.resolve(null) },
    { projectId: cloud.projectId, r: Promise.reject(new Error('x')) },
    { projectId: cloud.projectId, r: 'not a promise' },
  ]) {
    C.__resetEarlyCatalogue(); f = appFetch();
    C.startEarlyCatalogue(cloud, { fetch: f.fetch, win: { __catalogueEarly: handed } });
    assert.equal((await C.takeEarlyCatalogue()).products[0].name, 'app'); assert.equal(f.n, 1);
  }
  C.__resetEarlyCatalogue(); f = appFetch();
  C.startEarlyCatalogue(emu, { fetch: f.fetch, win: { __catalogueEarly: { projectId: emu.projectId, r: Promise.resolve(answer([{ id: 'p-1', name: 'page' }])) } } });
  assert.equal((await C.takeEarlyCatalogue()).products[0].name, 'app', 'the emulator (local tests) never takes a page answer');
});

test('index.html script: production only, the SAME address as the app, not on a product link (the product goes first)', () => {
  const ids = publicFirebaseIds(readFileSync(new URL('../../src/services/firebase.ts', import.meta.url), 'utf8'));
  assert.ok(ids);
  for (const env of ['sandbox', 'local-test']) assert.equal(catalogueEarlyScript({ deployEnv: env, ids }), '', env);
  assert.equal(catalogueEarlyScript({ deployEnv: 'production', ids: null }), '');
  assert.equal(catalogueEarlyScript({ deployEnv: 'production', ids: { apiKey: 'x"</script>', projectId: 'p' } }), '');
  const t = { apiKey: 'AIzaSyTESTkey_0123456789abcdef', projectId: 'antastore1-82b50' };
  const html = catalogueEarlyScript({ deployEnv: 'production', ids: t });
  assert.ok(!/POST|headers|credentials:'include'/.test(html), 'a plain GET without credentials');
  assert.ok(!/documents\/products/.test(html), 'the page never lists all products');
  const body = html.replace(/^<script>/, '').replace(/<\/script>$/, '');
  for (const [hash, wants] of [['', true], ['#/', true], ['#/campaign', true], ['#/shop?q=x', true], ['#/product/p-1', false], ['#/product/p-1?fbclid=1', false]]) {
    const win = {}; let url = null;
    new Function('window', 'location', 'fetch', body)(win, { hash }, (u) => { url = u; return Promise.resolve({ status: 200, json: async () => ({}) }); });
    assert.equal(!!win.__catalogueEarly, wants, hash);
    if (wants) { assert.equal(url, C.catalogueListUrl({ kind: 'cloud', ...t }), 'same address as the app'); assert.equal(win.__catalogueEarly.projectId, t.projectId); }
    else assert.equal(url, null, hash);
  }
  const vite = readFileSync(new URL('../../vite.config.ts', import.meta.url), 'utf8');
  assert.match(vite, /productEarlyScript\(\{ deployEnv, ids: earlyIds \}\) \+ catalogueEarlyScript\(\{ deployEnv, ids: earlyIds \}\)/);
  assert.match(vite, /const earlyIds = isLive \?/);
  assert.equal(typeof productEarlyScript, 'function');
});

test('the app: firebase.ts starts it; storage takes the early aggregate first, then Lite aggregate, then changes, else ALL', () => {
  const fb = readFileSync(new URL('../../src/services/firebase.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(fb, /startEarlyProduct\(early, window\.location\.hash\);/);
  assert.match(fb, /if \(!landingProductId\(window\.location\.hash\)\) startEarlyCatalogue\(early\);/, 'not on a product link (the product goes first)');
  const st = readFileSync(new URL('../../src/services/storage.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const fn = st.slice(st.indexOf('async function readPublicCatalogue('), st.indexOf('let publicMemo'));
  const order = ['takeEarlyCatalogue()', 'readAggregate()', 'readChangedSince(deltaSinceMs(agg.builtAtMs))', 'return readAllProducts();'].map((s) => fn.indexOf(s));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), `order ${order}`);
  assert.match(st, /lite\.m\.where\(STAMP_FIELD, '>', sinceMs\)/, 'changes = products stamped after the build');
  assert.match(st, /if \(list\.some\(hasSpecialValue\)\) throw/, 'a changed product the REST/Lite copy cannot hold exactly -> full read');
  // every dashboard product write is stamped (the Worker stamps its own in Firestore.commit)
  assert.match(st, /\[STAMP_FIELD\]: Date\.now\(\)/);
  const w = readFileSync(new URL('../../workers/order-worker/src/firestore.js', import.meta.url), 'utf8');
  assert.match(w, /writes: stampProductWrites\(writes, this\.root\)/);
});
