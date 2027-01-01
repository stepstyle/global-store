// Product display (feat/product-cards-pro): the source rules that keep every product whole and the store pages reachable.
// No network, no browser.   node --test tests/unit/productCards.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('square photos: a STRICT trim (3%), a white pad, the stored photo never changed; the clear CHOSCH pouch is never trimmed', () => {
  const l = src('src/components/LazyImage.tsx');
  assert.match(l, /'e_trim:3\/'\}c_pad,ar_1:1,b_white/);
  assert.doesNotMatch(l, /e_trim:10/);
  assert.match(l, /'fzfafs6okloepqrtkien', \/\/ CHOSCH Happy Bear pens/);
  assert.match(l, /replace\(\/\\\.\[a-z0-9\]\+\$\/i, ''\)/, 'the public id is read without its extension');
  // a photo loaded before React listened is read from the element (never left hidden under the placeholder)
  assert.match(l, /if \(!isLoaded && im && im\.complete && im\.naturalWidth > 0\) setIsLoaded\(true\);/);
});

test('cards: manual image frames from the dashboard are kept (no trim), the quantity stays, nothing sits on the photo', () => {
  const c = src('src/components/ProductCard.tsx');
  assert.match(c, /const square: 'pad' \| 'fill' \| undefined = product\.imageFit === 'cover' \? 'fill' : frame \? undefined : 'pad';/);
  assert.match(c, /data-testid="card-qty"/);
  assert.match(c, /data-testid="card-top"/);
});

test('shop: a direct link to page N waits for the catalogue before correcting the page', () => {
  const s = src('src/pages/Shop.tsx');
  assert.match(s, /if \(isLoading \|\| !products\?\.length\) return;\n    if \(currentPage > totalPages\) \{/);
});

test('floating buttons never sit on a product card', () => {
  assert.match(src('src/components/ShopAssistant.tsx'), /const INTERACTIVE = '\[data-product-id\], button/);
  assert.match(src('src/components/wheel/WheelPopup.tsx'), /const BLOCK = '\[data-product-id\], button/);
});
