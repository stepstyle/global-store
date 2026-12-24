// Home-page speed fixes (audit-2026-12-09/SPEED-REPORT.md): the measured causes, locked in as source rules (the
// components need a browser; the browser measurements are in audit-2026-12-09/speed/).
//   node --test tests/unit/speedFixes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const src = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('photos: a placeholder whose photo is not asked for yet does not animate; first-screen photos show without a fade', () => {
  const l = src('src/components/LazyImage.tsx');
  assert.match(l, /\$\{placeholderClassName\}\$\{inView \? '' : ' img-shimmer-idle'\}/, 'still placeholder below the fold');
  assert.match(l, /derivedEager \? 'opacity-100' : `transition-opacity duration-500 ease-out \$\{isLoaded \? 'opacity-100' : 'opacity-0'\}`/, 'eager = visible at once');
  const css = src('src/index.css');
  assert.match(css, /\.img-shimmer\.img-shimmer-idle::after \{ animation: none; display: none; \}/);
  assert.ok(css.indexOf('.img-shimmer.img-shimmer-idle::after') > css.indexOf('@keyframes img-shimmer'));
});

test('assistant button: no endless check timer; a few checks after a page change, a tap, a scroll or a resize', () => {
  const a = src('src/components/ShopAssistant.tsx');
  assert.doesNotMatch(a, /setInterval\(onMove/);
  assert.match(a, /\[400, 1200, 2500, 5000, 9000\]\.map\(\(ms\) => window\.setTimeout\(onMove, ms\)\)/);
  assert.match(a, /window\.addEventListener\('click', onTap, \{ passive: true, capture: true \}\)/);
  assert.match(a, /window\.addEventListener\('scroll', onMove, \{ passive: true \}\)/);
  assert.match(a, /timers\.forEach\(\(x\) => window\.clearTimeout\(x\)\)/, 'every timer is cleared');
});

test('fonts: served by the site (same Google files, OFL), no third-party stylesheet, never inlined, same display rule', () => {
  const html = src('index.html');
  assert.doesNotMatch(html, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
  const main = src('src/main.tsx');
  assert.ok(main.indexOf("import './fonts.css';") > 0 && main.indexOf("import './fonts.css';") < main.indexOf("import './index.css';"));
  const css = src('src/fonts.css');
  const faces = [...css.matchAll(/@font-face \{([^}]+)\}/g)].map((m) => m[1]);
  assert.equal(faces.length, 32);
  const fams = new Set();
  for (const f of faces) {
    assert.match(f, /font-display: swap;/);
    assert.match(f, /unicode-range: /);
    const fam = /font-family: '([^']+)'/.exec(f)[1]; fams.add(fam);
    const file = /url\(\.\/assets\/fonts\/([\w-]+\.woff2)\) format\('woff2'\)/.exec(f)[1];
    const p = new URL(`../../src/assets/fonts/${file}`, import.meta.url);
    assert.ok(existsSync(p), file);
    assert.equal(readFileSync(p).subarray(0, 4).toString('latin1'), 'wOF2', file);
  }
  assert.deepEqual([...fams].sort(), ['IBM Plex Sans Arabic', 'Readex Pro']);
  for (const w of ['400', '500', '600', '700']) assert.ok(faces.some((f) => f.includes(`font-weight: ${w};`) && f.includes('IBM Plex Sans Arabic') && f.includes('arabic-')), `Plex ${w} arabic`);
  assert.ok(existsSync(new URL('../../public/fonts/OFL.txt', import.meta.url)), 'the font licence ships with the site');
  assert.match(src('vite.config.ts'), /assetsInlineLimit: \(file: string\) => \(file\.endsWith\('\.woff2'\) \? false : undefined\)/);
});

test('fonts: the three Arabic files of the first screen are preloaded (same files as the CSS), so the hero does not jump at the font swap', () => {
  const html = src('index.html');
  const pre = [...html.matchAll(/<link rel="preload" href="\/src\/assets\/fonts\/([\w-]+\.woff2)" as="font" type="font\/woff2" crossorigin \/>/g)].map((m) => m[1]);
  assert.deepEqual(pre, ['readex-pro-arabic-var.woff2', 'ibm-plex-sans-arabic-arabic-700.woff2', 'ibm-plex-sans-arabic-arabic-400.woff2']);
  const css = src('src/fonts.css');
  for (const f of pre) assert.ok(css.includes(`url(./assets/fonts/${f})`), `${f} is the file the CSS uses (one download, not two)`);
  assert.equal((html.match(/rel="preload"/g) || []).length, 3, 'nothing else preloaded');
});

test('fonts: the preloads become one script that asks for them on every page EXCEPT a product link (measured: there they only delayed the product)', async () => {
  const { fontPreloadsNotOnProduct } = await import('../../scripts/product-early.mjs');
  const page = (hrefs) => `<html><head>\r\n${hrefs.map((h) => `    <link rel="preload" href="${h}" as="font" type="font/woff2" crossorigin />\r\n`).join('')}  </head><body></body></html>`;
  for (const hrefs of [['/assets/a-X1.woff2', '/assets/b-Y2.woff2'], ['__VITE_ASSET__CyUPrXWZ__', '__VITE_ASSET__Bi9XhNZK__']]) {
    const out = fontPreloadsNotOnProduct(page(hrefs));
    assert.doesNotMatch(out, /<link rel="preload"/, 'no static tag left');
    const body = /<script>([^<]+)<\/script>/.exec(out)[1];
    for (const [hash, n] of [['', 2], ['#/', 2], ['#/campaign?fbclid=1', 2], ['#/shop', 2], ['#/product/p-1', 0], ['#/product/p-1?fbclid=1', 0]]) {
      const added = [];
      const document = { createElement: () => ({}), head: { appendChild: (l) => added.push(l) } };
      new Function('document', 'location', body)(document, { hash });
      assert.equal(added.length, n, hash);
      for (const l of added) { assert.equal(l.rel, 'preload'); assert.equal(l.as, 'font'); assert.equal(l.type, 'font/woff2'); assert.equal(l.crossOrigin, 'anonymous'); }
      if (n) assert.deepEqual(added.map((l) => l.href), hrefs);
    }
  }
  const odd = page(['https://evil.example/x.woff2']);
  assert.equal(fontPreloadsNotOnProduct(odd), odd, 'anything unexpected: the page is left as it is');
  assert.equal(fontPreloadsNotOnProduct('<head></head>'), '<head></head>');
  assert.match(src('vite.config.ts'), /transformIndexHtml: \{ order: 'post', handler: \(html\) => fontPreloadsNotOnProduct\(html\) \}/);
  assert.match(src('vite.config.ts'), /wheelEarlyHtml\(\),\n      fontPreloadHtml\(\),/);
});

test('catalogue: asked for when the app starts (not after the first render), taken once, then read normally', () => {
  const app = src('src/App.tsx');
  assert.match(app, /if \(typeof window !== 'undefined'\) \{ firstCatalogue = storageDb\.products\.getAll\(\); firstCatalogue\.catch\(\(\) => \{\}\); \}/);
  assert.match(app, /const early = fresh \? null : firstCatalogue;\n      if \(!fresh\) firstCatalogue = null;\n[^\n]*\n      const baseVersion = fresh \? await readCatalogueVersion\(\) : undefined;\n      const startedAt = Date\.now\(\);\n      const data = await \(early \?\? \(fresh \? storageDb\.products\.getAllFresh\(\) : storageDb\.products\.getAll\(\)\)\);/);
  // 2026-12-23: the dashboard's reads are always fresh (the full collection) and rebuild the visitors' aggregate;
  // 2026-12-24: with the aggregate version read BEFORE the full list (never written over a newer build)
  assert.match(app, /if \(fresh && data && data\.length\) void publishFrom\(adminListRef\.current!\.list, baseVersion, opts\?\.retry \?\? 0\);/);
  assert.match(app, /return publishPublicCatalogue\(list, \{ baseVersion, changed \}\)/);
});
