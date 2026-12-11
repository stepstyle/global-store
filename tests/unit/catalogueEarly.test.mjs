// The catalogue as ONE plain GET (src/services/catalogueEarly.ts + the index.html script in scripts/product-early.mjs):
// same address everywhere, decoded exactly like the SDK, anything odd -> null (the usual Lite / SDK read runs), taken
// over once from index.html for the same project only, never in a sandbox / local-test build.
//   node --test tests/unit/catalogueEarly.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const C = await import('../../src/services/catalogueEarly.ts');
const { catalogueEarlyScript, productEarlyScript, publicFirebaseIds } = await import('../../scripts/product-early.mjs');
const cloud = { kind: 'cloud', projectId: 'antastore1-82b50', apiKey: 'AIzaSyTESTkey_0123456789abcdef' };
const emu = { kind: 'emulator', projectId: 'antastore1-82b50', host: '127.0.0.1', port: 8080 };
const doc = (id, fields) => ({ name: `projects/antastore1-82b50/databases/(default)/documents/products/${id}`, fields });
beforeEach(() => C.__resetEarlyCatalogue());

test('address: a plain REST list of products, one page of 300; the emulator only on this machine; nothing odd', () => {
  assert.equal(C.catalogueListUrl(cloud), 'https://firestore.googleapis.com/v1/projects/antastore1-82b50/databases/(default)/documents/products?pageSize=300&key=AIzaSyTESTkey_0123456789abcdef');
  assert.equal(C.catalogueListUrl(emu), 'http://127.0.0.1:8080/v1/projects/antastore1-82b50/databases/(default)/documents/products?pageSize=300');
  assert.equal(C.catalogueListUrl({ ...cloud, apiKey: 'x"<' }), null);
  assert.equal(C.catalogueListUrl({ ...cloud, projectId: 'Bad/Project' }), null);
  assert.equal(C.catalogueListUrl({ ...emu, host: 'evil.example' }), null);
  assert.equal(C.catalogueListUrl(null), null);
});

test('decoded like the SDK ({...data, id}, plain values only), in the answer order; empty collection = []', () => {
  const list = C.decodeCatalogue({ documents: [
    doc('p-1', { name: { stringValue: 'قلم' }, price: { doubleValue: 1.5 }, stock: { integerValue: '7' }, isNew: { booleanValue: true }, images: { arrayValue: { values: [{ stringValue: 'https://x/a.jpg' }] } }, colors: { arrayValue: {} }, variant: { mapValue: { fields: { size: { stringValue: 'L' } } } }, note: { nullValue: null } }),
    doc('p-2', { name: { stringValue: 'دفتر' } }),
  ] });
  assert.deepEqual(list, [
    { name: 'قلم', price: 1.5, stock: 7, isNew: true, images: ['https://x/a.jpg'], colors: [], variant: { size: 'L' }, note: null, id: 'p-1' },
    { name: 'دفتر', id: 'p-2' },
  ]);
  assert.deepEqual(C.decodeCatalogue({}), [], 'no product at all: the same empty list as the SDK');
});

test('anything not plain or not complete -> null, and the usual read runs', () => {
  const ok = doc('p-1', { name: { stringValue: 'x' } });
  for (const bad of [
    null, [], 'x', { documents: 'x' },
    { documents: [ok], nextPageToken: 'more' },                                       // more than one page
    { documents: [doc('p-2', { createdAt: { timestampValue: '2026-01-01T00:00:00Z' } })] }, // a Timestamp
    { documents: [doc('p-2', { ref: { referenceValue: 'projects/x' } })] },
    { documents: [doc('p-2', { big: { integerValue: '9007199254740993' } })] },          // not exact as a JS number
    { documents: [ok, { name: 'projects/x/databases/(default)/documents/orders/o-1', fields: {} }] }, // another collection
    { documents: [ok, { name: 'projects/x/databases/(default)/documents/products/a b', fields: {} }] }, // odd id
    { documents: [ok, { fields: {} }] },
  ]) assert.equal(C.decodeCatalogue(bad), null, JSON.stringify(bad).slice(0, 80));
});

test('started once; the answer is taken ONCE (the first catalogue read); errors -> null', async () => {
  let n = 0; const f = async (url, init) => { n++; assert.equal(init.method, 'GET'); assert.equal(init.credentials, 'omit'); assert.equal(init.cache, 'no-store'); assert.ok(!init.headers, 'no custom header = no CORS preflight'); return { status: 200, json: async () => ({ documents: [doc('p-1', { name: { stringValue: 'a' } })] }) }; };
  C.startEarlyCatalogue(cloud, { fetch: f, win: {} }); C.startEarlyCatalogue(cloud, { fetch: f, win: {} });
  assert.equal(n, 1, 'one request per page load');
  assert.deepEqual(await C.takeEarlyCatalogue(), [{ name: 'a', id: 'p-1' }]);
  assert.equal(C.takeEarlyCatalogue(), null, 'later reads (admin saves…) always read again');
  for (const fail of [async () => ({ status: 403, json: async () => ({}) }), async () => { throw new Error('offline'); }, async () => ({ status: 200, json: async () => { throw new Error('bad json'); } })]) {
    C.__resetEarlyCatalogue(); C.startEarlyCatalogue(cloud, { fetch: fail, win: {} });
    assert.equal(await C.takeEarlyCatalogue(), null);
  }
  C.__resetEarlyCatalogue(); C.startEarlyCatalogue(null, { fetch: f, win: {} }); assert.equal(C.takeEarlyCatalogue(), null, 'no target (mock / sandbox) -> nothing');
});

test('handover from index.html: same project -> no second request; another project / failed / odd -> the app asks itself; never on the emulator', async () => {
  const page = { documents: [doc('p-1', { name: { stringValue: 'page' } })] };
  const appFetch = () => { let n = 0; return { get n() { return n; }, fetch: async () => { n++; return { status: 200, json: async () => ({ documents: [doc('p-1', { name: { stringValue: 'app' } })] }) }; } }; };
  let f = appFetch(); const win = { __catalogueEarly: { projectId: cloud.projectId, r: Promise.resolve(page) } };
  C.startEarlyCatalogue(cloud, { fetch: f.fetch, win });
  assert.equal((await C.takeEarlyCatalogue())[0].name, 'page'); assert.equal(f.n, 0); assert.equal(win.__catalogueEarly, undefined, 'taken once');
  for (const handed of [
    { projectId: 'another-project', r: Promise.resolve(page) },               // an admin's project override
    { projectId: cloud.projectId, r: Promise.resolve(null) },                // the page's request failed
    { projectId: cloud.projectId, r: Promise.reject(new Error('x')) },
    { projectId: cloud.projectId, r: Promise.resolve({ documents: [doc('p-1', { t: { timestampValue: 'z' } })] }) },
    { projectId: cloud.projectId, r: 'not a promise' },
  ]) {
    C.__resetEarlyCatalogue(); f = appFetch();
    C.startEarlyCatalogue(cloud, { fetch: f.fetch, win: { __catalogueEarly: handed } });
    assert.equal((await C.takeEarlyCatalogue())[0].name, 'app'); assert.equal(f.n, 1);
  }
  C.__resetEarlyCatalogue(); f = appFetch();
  C.startEarlyCatalogue(emu, { fetch: f.fetch, win: { __catalogueEarly: { projectId: emu.projectId, r: Promise.resolve(page) } } });
  assert.equal((await C.takeEarlyCatalogue())[0].name, 'app', 'the emulator (local tests) never takes a page answer');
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
  const body = html.replace(/^<script>/, '').replace(/<\/script>$/, '');
  for (const [hash, wants] of [['', true], ['#/', true], ['#/campaign', true], ['#/shop?q=x', true], ['#/product/p-1', false], ['#/product/p-1?fbclid=1', false]]) {
    const win = {}; let url = null;
    new Function('window', 'location', 'fetch', body)(win, { hash }, (u) => { url = u; return Promise.resolve({ status: 200, json: async () => ({}) }); });
    assert.equal(!!win.__catalogueEarly, wants, hash);
    if (wants) { assert.equal(url, C.catalogueListUrl({ kind: 'cloud', ...t }), 'same address as the app'); assert.equal(win.__catalogueEarly.projectId, t.projectId); }
    else assert.equal(url, null, hash);
  }
  // both scripts are injected together by vite.config.ts, production only
  const vite = readFileSync(new URL('../../vite.config.ts', import.meta.url), 'utf8');
  assert.match(vite, /productEarlyScript\(\{ deployEnv, ids: earlyIds \}\) \+ catalogueEarlyScript\(\{ deployEnv, ids: earlyIds \}\)/);
  assert.match(vite, /const earlyIds = isLive \?/);
  assert.equal(typeof productEarlyScript, 'function');
});

test('the app: firebase.ts starts it with the same target as the product read; storage takes it first, then Lite / SDK', () => {
  const fb = readFileSync(new URL('../../src/services/firebase.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(fb, /startEarlyProduct\(early, window\.location\.hash\);/);
  assert.match(fb, /if \(!landingProductId\(window\.location\.hash\)\) startEarlyCatalogue\(early\);/, 'not on a product link (the product goes first)');
  const st = readFileSync(new URL('../../src/services/storage.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const a = st.indexOf('const early = takeEarlyCatalogue();'); const b = st.indexOf('const lite = await firestoreLite();');
  assert.ok(a > 0 && b > a, 'early answer first, the Lite read after it (unchanged)');
});
