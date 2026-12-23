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
