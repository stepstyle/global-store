// The admin dashboard's order feed (src/services/adminOrderFeed.ts): search classification (number / phone / e-mail),
// Jordanian phone forms, newest-first order, totals formula (same as the old in-browser sum).
//   node --test tests/unit/adminOrderFeed.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const F = await import('../../src/services/adminOrderFeed.ts');

test('window sizes: a small live window, pages of the same size, a hard cap', () => {
  assert.equal(F.RECENT_WINDOW, 50);
  assert.equal(F.OLDER_PAGE, 50);
  assert.ok(F.MAX_WINDOW >= 500 && F.MAX_WINDOW <= 1000);
  assert.ok(F.NEW_ORDERS_CAP >= 100);
});

test('phone search: every stored form of a Jordanian mobile, Arabic digits too', () => {
  for (const typed of ['0791234567', '+962791234567', '962791234567', '00962791234567', '791234567', '079 123 4567', '٠٧٩١٢٣٤٥٦٧']) {
    const v = F.phoneVariants(typed);
    assert.ok(v.includes('0791234567'), typed);
    assert.ok(v.includes('+962791234567'), typed);
    assert.ok(v.length <= 30);
  }
  assert.deepEqual(F.phoneVariants('12'), []);
});

test('search kinds: order number, phone, e-mail, nothing', () => {
  assert.deepEqual(F.classifyOrderSearch(''), { kind: 'none' });
  assert.deepEqual(F.classifyOrderSearch('  '), { kind: 'none' });
  assert.deepEqual(F.classifyOrderSearch('ord-T00007'), { kind: 'id', ids: ['ord-T00007', 'ORD-T00007'] });
  assert.deepEqual(F.classifyOrderSearch('#ORD-1'), { kind: 'id', ids: ['ORD-1'] });
  assert.equal(F.classifyOrderSearch('0791234567').kind, 'phone');
  assert.equal(F.classifyOrderSearch('+962 79 123 4567').kind, 'phone');
  assert.deepEqual(F.classifyOrderSearch('Buyer@Example.com'), { kind: 'email', email: 'buyer@example.com' });
  assert.deepEqual(F.classifyOrderSearch('a@b'), { kind: 'none' });
  assert.deepEqual(F.classifyOrderSearch('أحمد محمد'), { kind: 'none' }, 'a name = the loaded orders only');
});

test('newest first: Timestamp / ms / ISO / createdAtMs, ties by id', () => {
  const ts = (ms) => ({ toMillis: () => ms });
  const list = [{ id: 'b', createdAt: ts(1000) }, { id: 'a', createdAt: 3000 }, { id: 'c', createdAt: '1970-01-01T00:00:02.000Z' }, { id: 'd', createdAtMs: 2000 }, { id: 'e', createdAt: { seconds: 4 } }];
  assert.deepEqual(F.sortNewestFirst(list).map((o) => o.id), ['e', 'a', 'c', 'd', 'b']);
  assert.ok(F.isNewOrder({ status: 'New' }) && !F.isNewOrder({ status: 'processing' }) && !F.isNewOrder({}));
});

test('totals: same formulas as the old in-browser sum (sum of total, rounded average)', () => {
  assert.deepEqual(F.statsFrom({ count: 400, sales: 11491.95 }, 3), { sales: 11491.95, orders: 400, users: 3, avg: 29 });
  assert.deepEqual(F.statsFrom({ count: 0, sales: null }, 0), { sales: 0, orders: 0, users: 0, avg: 0 });
});

test('the dashboard never listens to the whole orders collection any more', () => {
  const dash = readFileSync(new URL('../../src/pages/AdminDashboard.tsx', import.meta.url), 'utf8');
  assert.ok(!/subscribeAll|orders\.getAll\(/.test(dash), 'no all-orders read in the dashboard');
  assert.match(dash, /db\.orders\.subscribeRecent\(orderWindow/);
  assert.match(dash, /db\.orders\.subscribeNew\(/);
  assert.match(dash, /db\.orders\.stats\(\)/);
  const storage = readFileSync(new URL('../../src/services/storage.ts', import.meta.url), 'utf8');
  assert.match(storage, /orderBy\('createdAt', 'desc'\), limit\(n\)/);
  assert.match(storage, /getAggregateFromServer\(col, \{ count: count\(\), sales: sum\('total'\) \}\)/);
  const reviews = readFileSync(new URL('../../src/components/reviews/AdminReviewsPanel.tsx', import.meta.url), 'utf8');
  assert.ok(!/limit\(200\)/.test(reviews) && /REVIEWS_PAGE = 50/.test(reviews));
});
