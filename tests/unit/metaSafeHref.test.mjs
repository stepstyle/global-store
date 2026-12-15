// The address the Meta Pixel may see (src/services/gaPage.ts metaSafeHref):
//   - search words / tracking keys / ids typed in the route query are removed; filters and campaign tags are kept
//   - private routes keep only their first part (no order number, no review token)
//   - an address with nothing private is returned unchanged (same string)
//   node --test tests/unit/metaSafeHref.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const G = await import('../../src/services/gaPage.ts');
const O = 'https://dairsharaf.com/';

test('search words are removed, filters / paging / sort and campaign tags stay', () => {
  assert.equal(G.metaSafeHref(`${O}#/shop?search=%D8%AF%D9%81%D8%AA%D8%B1`), `${O}#/shop`);
  assert.equal(G.metaSafeHref(`${O}#/shop?search=x&category=Games&sub=girls-toys&page=2`), `${O}#/shop?category=Games&sub=girls-toys&page=2`);
  assert.equal(G.metaSafeHref(`${O}?fbclid=AbC&utm_source=ig#/shop?q=ahmad&utm_campaign=c1`), `${O}?fbclid=AbC&utm_source=ig#/shop?utm_campaign=c1`);
  for (const k of ['search', 'q', 'query', 'text', 'key', 'id', 'token', 'email', 'phone', 'name', 'SEARCH']) {
    assert.equal(G.metaSafeHref(`${O}#/offers?${k}=secret&sort=price`), `${O}#/offers?sort=price`, k);
  }
});

test('private routes: only the first part', () => {
  assert.equal(G.metaSafeHref(`${O}#/order-success/ORD-ABC123-XYZ`), `${O}#/order-success`);
  assert.equal(G.metaSafeHref(`${O}#/review/ORD-1/tok_secret`), `${O}#/review`);
  assert.equal(G.metaSafeHref(`${O}#/tracking?id=ORD-1&key=k123`), `${O}#/tracking`);
  assert.equal(G.metaSafeHref(`${O}?fbclid=F#/my-orders`), `${O}?fbclid=F#/my-orders`);
  assert.equal(G.metaSafeHref(`${O}#/admin/product/edit?id=p1`), `${O}#/admin`);
});

test('nothing private -> the very same string', () => {
  for (const h of [`${O}#/`, `${O}#/product/p-1`, `${O}?fbclid=X#/product/p-1?utm_source=fb`, `${O}#/shop?category=Games`, O, 'not a url', `${O}#section`]) {
    assert.equal(G.metaSafeHref(h), h, h);
  }
});
