// The public catalogue aggregate (src/services/catalogueAggregate.ts): build -> store -> assemble round trip, splitting,
// refusing anything odd, the "changed since" merge, and the publish decision helpers.
//   node --test tests/unit/catalogueAggregate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const A = await import('../../src/services/catalogueAggregate.ts');
const fixture = JSON.parse(readFileSync(new URL('../fixtures/catalogue-2026-12-15.rest.json', import.meta.url), 'utf8'));
const { decodePlainFields } = await import('../../src/services/productEarly.ts');
// the 139 local products (a copy of the real public catalogue, never read from production by tests)
const real = fixture.products.map((d) => ({ ...decodePlainFields(d.fields), id: d.id }));
const stored = (parts, builtAtMs = 1_766_000_000_000) => parts.map((p) => ({ ...A.toStoredPart(p), builtAtMs }));

test('round trip: the 139 local products -> stored parts -> the same list (sorted by id), in ONE part today', () => {
  assert.equal(real.length, 139);
  const parts = A.buildCatalogueParts(real, 'vtest-abcdef');
  assert.equal(parts.length, 1, 'one document = one read per visit');
  const s = stored(parts);
  assert.ok(Buffer.byteLength(s[0].json) < A.PART_MAX_BYTES);
  const back = A.assembleCatalogue(s);
  assert.equal(back.products.length, 139);
  assert.ok(A.sameProducts(back.products, real));
  assert.deepEqual(back.products.map((p) => p.id), [...real.map((p) => p.id)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.equal(back.builtAtMs, 1_766_000_000_000);
});

test('split by size into several parts; any order of parts assembles to the same list', () => {
  const parts = A.buildCatalogueParts(real, 'vtest-abcdef', 40_000);
  assert.ok(parts.length > 2);
  assert.ok(parts.every((p) => p.parts === parts.length && p.count === 139));
  const s = stored(parts).reverse();
  assert.ok(A.sameProducts(A.assembleCatalogue(s).products, real));
});

test('build refuses: a Timestamp-like object, a duplicate / missing id, a product over the limit, a bad version, too many parts', () => {
  class Ts { constructor() { this.seconds = 1; } }
  assert.equal(A.buildCatalogueParts([{ id: 'a', at: new Ts() }], 'vtest-abcdef'), null);
  assert.equal(A.buildCatalogueParts([{ id: 'a' }, { id: 'a' }], 'vtest-abcdef'), null);
  assert.equal(A.buildCatalogueParts([{ name: 'x' }], 'vtest-abcdef'), null);
  assert.equal(A.buildCatalogueParts([{ id: 'a', d: 'x'.repeat(2000) }], 'vtest-abcdef', 1000), null);
  assert.equal(A.buildCatalogueParts([{ id: 'a' }], 'bad version!'), null);
  assert.equal(A.buildCatalogueParts([{ id: 'a', n: NaN }], 'vtest-abcdef'), null);
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `p${String(i).padStart(2, '0')}`, d: 'x'.repeat(900) }));
  assert.equal(A.buildCatalogueParts(many, 'vtest-abcdef', 1000), null, `over ${A.MAX_PARTS} parts`);
});

test('assemble refuses parts that do not fit together (missing, duplicated, mixed builds, bad json, wrong count)', () => {
  const parts = stored(A.buildCatalogueParts(real, 'vtest-abcdef', 40_000));
  assert.equal(A.assembleCatalogue(parts.slice(1)), null, 'a part missing');
  assert.equal(A.assembleCatalogue([...parts.slice(0, -1), parts[0]]), null, 'a part twice');
  assert.equal(A.assembleCatalogue(parts.map((p, i) => (i ? { ...p, version: 'vother-123456' } : p))), null, 'two versions');
  assert.equal(A.assembleCatalogue(parts.map((p, i) => (i ? { ...p, builtAtMs: p.builtAtMs + 1 } : p))), null, 'two build times');
  assert.equal(A.assembleCatalogue(parts.map((p, i) => (i ? p : { ...p, json: '{' }))), null);
  assert.equal(A.assembleCatalogue(parts.map((p) => ({ ...p, count: 138 }))), null);
  assert.equal(A.assembleCatalogue(parts.map((p) => ({ ...p, builtAtMs: NaN }))), null, 'no server time');
  assert.equal(A.assembleCatalogue(parts.map((p) => ({ ...p, schema: 2 }))), null);
  assert.equal(A.assembleCatalogue([]), null);
});

test('changes since the build: same id replaced in place, a new product added, nothing else touched', () => {
  const base = [{ id: 'a', price: 1 }, { id: 'b', price: 2 }];
  assert.equal(A.mergeChanged(base, []), base);
  assert.deepEqual(A.mergeChanged(base, [{ id: 'b', price: 3, stock: 0 }, { id: 'c', price: 9 }]), [{ id: 'a', price: 1 }, { id: 'b', price: 3, stock: 0 }, { id: 'c', price: 9 }]);
  assert.equal(A.deltaSinceMs(10 * 60_000), 5 * 60_000, '5 minutes of slack before the build');
  assert.equal(A.deltaSinceMs(1000), 0);
});

test('publish decision: same list (any key order) = nothing written; a price / stock / new product = written', () => {
  const a = [{ id: 'a', price: 1, tags: ['x'] }, { id: 'b', stock: 2 }];
  assert.ok(A.sameProducts(a, [{ stock: 2, id: 'b' }, { tags: ['x'], price: 1, id: 'a' }]));
  assert.ok(!A.sameProducts(a, [{ id: 'a', price: 1.5, tags: ['x'] }, { id: 'b', stock: 2 }]));
  assert.ok(!A.sameProducts(a, [{ id: 'a', price: 1, tags: ['x'] }, { id: 'b', stock: 1 }]));
  assert.ok(!A.sameProducts(a, [...a, { id: 'c' }]));
  assert.match(A.newCatalogueVersion(), /^[A-Za-z0-9_-]{6,64}$/);
  assert.notEqual(A.newCatalogueVersion(), A.newCatalogueVersion());
});

test('the index.html address and the app address use the same collection and page size', () => {
  const s = readFileSync(new URL('../../scripts/product-early.mjs', import.meta.url), 'utf8');
  assert.ok(s.includes(`documents/${A.CATALOGUE_COLLECTION}?pageSize=${A.MAX_PARTS}&key=`));
  const rules = readFileSync(new URL('../../firebase/firestore.rules.offer-timer', import.meta.url), 'utf8');
  assert.match(rules, /match \/publicCatalogue\/\{part\} \{\s+allow read: if true;\s+allow create, update: if isAdmin\(\)/);
});

// ---- 2026-12-24: early split, total cap, private fields, publish under concurrency ----------------------------------

test('split EARLY: a part stays under half of the 1 MiB document limit; the total stays under the 10 MiB request limit', () => {
  assert.ok(A.PART_MAX_BYTES <= 0.5 * 1048576, 'part <= 50 % of 1 MiB');
  assert.ok(A.MAX_TOTAL_BYTES <= 8 * 1048576 && A.MAX_TOTAL_BYTES <= A.PART_MAX_BYTES * A.MAX_PARTS);
  const parts = A.buildCatalogueParts(real, 'vtest-abcdef');
  const bytes = Buffer.byteLength(A.toStoredPart(parts[0]).json);
  assert.ok(bytes > 400_000 && bytes < A.PART_MAX_BYTES, `today's 139 products = ${bytes} bytes`);
  // a list over the total cap is not built (visitors keep the full read: nothing breaks)
  const big = Array.from({ length: 20 }, (_, i) => ({ id: `big${String(i).padStart(2, '0')}`, d: 'x'.repeat(450_000) }));
  assert.equal(A.buildCatalogueParts(big, 'vtest-abcdef'), null);
});

test('private / internal fields never reach the aggregate or the "changed since" merge', () => {
  const p = { id: 'a', name: 'دفتر', price: 1, draftKey: '001_x', costPrice: 0.4, purchasePrice: 0.3, supplier: 'S', adminNote: 'n', internalCode: 'i', marginPct: 9 };
  const v = A.publicProductView(p);
  assert.deepEqual(v, { id: 'a', name: 'دفتر', price: 1 });
  assert.equal(A.publicProductView({ id: 'b', price: 2 }).price, 2);
  const parts = A.buildCatalogueParts([p], 'vtest-abcdef');
  assert.deepEqual(JSON.parse(A.toStoredPart(parts[0]).json), [{ id: 'a', name: 'دفتر', price: 1 }]);
  assert.deepEqual(A.mergeChanged([{ id: 'a', price: 1 }], [p]), [{ id: 'a', name: 'دفتر', price: 1 }]);
  // the dashboard merges the FULL documents (identity view)
  assert.equal(A.mergeChanged([{ id: 'a', price: 1 }], [p], (x) => x)[0].draftKey, '001_x');
  // a private field alone never makes the stored list look different
  assert.ok(A.sameProducts([{ id: 'a', price: 1 }], [{ id: 'a', price: 1, draftKey: 'k' }]));
  // the real catalogue: only `draftKey` (8 products) is internal; nothing else is dropped
  const dropped = new Set(real.flatMap((x) => Object.keys(x).filter((k) => A.PRIVATE_FIELD_RE.test(k))));
  assert.deepEqual([...dropped], ['draftKey']);
});

test('publish under concurrency (version check, no clocks): an older read never overwrites a newer build', () => {
  const T = 1_766_000_000_000;
  const list = [{ id: 'a', price: 1, catUpdatedAtMs: T - 3_600_000 }];
  const cur = { products: list, version: 'v1-abcdef', builtAtMs: T };
  // B read its list while v0 was stored; A has since published v1 -> B's (different) list is NOT written
  assert.equal(A.decidePublish(cur, 'v1-abcdef', [{ id: 'a', price: 2 }], 'v0-abcdef'), 'newer');
  // ... and when B's list is exactly what A published, there is nothing to do
  assert.equal(A.decidePublish(cur, 'v1-abcdef', list, 'v0-abcdef'), 'same');
  // the version B saw is still stored -> written (whatever the clocks say)
  assert.equal(A.decidePublish(cur, 'v1-abcdef', [{ id: 'a', price: 2 }], 'v1-abcdef'), 'write');
  // same products, nothing stamped after the build -> nothing written
  assert.equal(A.decidePublish(cur, 'v1-abcdef', list, 'v1-abcdef'), 'same');
  // same products but one stamped after the build (moves the "changed since" bound forward) -> written
  assert.equal(A.decidePublish(cur, 'v1-abcdef', [{ id: 'a', price: 1, catUpdatedAtMs: T + 1000 }], 'v1-abcdef'), 'write');
  // no aggregate when the list was read, none now -> written; one appeared meanwhile -> 'newer'
  assert.equal(A.decidePublish(null, null, list, null), 'write');
  assert.equal(A.decidePublish(cur, 'v1-abcdef', [{ id: 'a', price: 2 }], null), 'newer');
  // a BROKEN stored build (cannot be assembled) with the version seen before -> repaired
  assert.equal(A.decidePublish(null, 'v1-abcdef', list, 'v1-abcdef'), 'write');
  // version unknown (could not be read) -> no guard (the old behaviour)
  assert.equal(A.decidePublish(cur, 'v1-abcdef', [{ id: 'a', price: 2 }], undefined), 'write');
  // parts removed when the new build has fewer
  assert.deepEqual(A.partsToDelete(['part-0', 'part-1', 'part-2', 'part-10'], 1), [1, 2, 10]);
  assert.deepEqual(A.partsToDelete(['part-0'], 2), []);
});

test('two dashboards: a stock move is written over the OTHER device\'s build only when both agree on everything else', () => {
  const T = 1_766_000_000_000;
  const base = [{ id: 'a', price: 1, stock: 5 }, { id: 'b', price: 2, stock: 1 }];
  const cur = { products: base, version: 'v2-other1', builtAtMs: T }; // the other device rebuilt (same products)
  const changed = [{ id: 'a', price: 1, stock: 4, catUpdatedAtMs: T + 5000 }];
  const merged = A.mergeChanged(base, changed, (x) => x);
  // this device's version is older, but stored build + the changed product == its list -> written (no full read)
  assert.equal(A.decidePublish(cur, 'v2-other1', merged, 'v1-mine01', changed), 'write');
  // the other device DELETED 'b': stored build lacks it, this list still has it -> refused (full read, never brought back)
  const curDel = { products: [base[0]], version: 'v3-other2', builtAtMs: T };
  assert.equal(A.decidePublish(curDel, 'v3-other2', merged, 'v1-mine01', changed), 'newer');
  // without the changed list (a full refresh path) the old rule stays
  assert.equal(A.decidePublish(cur, 'v2-other1', merged, 'v1-mine01'), 'newer');
});
