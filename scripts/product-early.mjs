// The product of an ad / shared link (#/product/<id>), asked for by index.html itself, while the app's script is still
// downloading (measured on a slow phone: the app's own request could only start ~3 s after the click and then queued
// behind the fonts; the document is ~3–7 KB). The app takes this answer over ONCE (src/services/productEarly.ts), checks
// it the same way, and falls back to its own request when it is missing, failed, or for another project.
//
// Production builds only (the store's public Firebase project + its public web API key, the same values the published
// script carries); never in a sandbox / local-test build. A plain GET, no credentials = no CORS preflight.
// Exactly the same id rule and address as productEarly.ts (unit-tested together: tests/unit/productEarly.test.mjs).

const ID_SRC = '[A-Za-z0-9_-]{1,128}';

/** the public identifiers in src/services/firebase.ts ("Option B" inline config), read like scripts/check-guard.mjs */
export function publicFirebaseIds(firebaseSource) {
  const src = String(firebaseSource || '');
  const at = src.indexOf('Option B');
  if (at < 0) return null;
  const block = src.slice(at);
  const pick = (k) => (block.match(new RegExp(`\\b${k}\\s*:\\s*['"]([^'"]+)['"]`)) || [])[1] || '';
  const apiKey = pick('apiKey');
  const projectId = pick('projectId');
  return /^[A-Za-z0-9_-]{10,100}$/.test(apiKey) && /^[a-z0-9-]{1,64}$/.test(projectId) ? { apiKey, projectId } : null;
}

// SPEED (LCP): the product's MAIN PHOTO, preloaded as soon as the early document above arrives — before the app's script
// has even run. It must be EXACTLY the address the page then shows (src/pages/ProductDetails.tsx: the first option's
// photo, else the first non-video photo; StableProductImage: Cloudinary c_limit copies 480/720/960/1200 w, WebP when the
// browser can encode it (LazyImage.tsx detectWebPSupport), sizes «(min-width: 1024px) 560px, 92vw»), otherwise the
// browser would download a second, unused copy. Anything else (not Cloudinary, already transformed, a video, odd data)
// -> nothing is preloaded and the page loads its photo as before. ES5 on purpose: its source is inlined in index.html.
// Unit-tested against the page's own rule: tests/unit/productEarly.test.mjs.
export function earlyMainPhoto(json, webp) {
  var f = json && json.fields;
  if (!f || typeof f !== 'object') return null;
  var str = function (v) { return v && typeof v.stringValue === 'string' ? v.stringValue : ''; };
  var isVideo = function (u) { var x = u.toLowerCase(); return x.indexOf('/video/upload/') >= 0 || x.indexOf('.mp4') >= 0 || x.indexOf('.mov') >= 0 || x.indexOf('.webm') >= 0 || x.indexOf('.m3u8') >= 0; };
  var url = '';
  var vs = f.variants && f.variants.arrayValue && f.variants.arrayValue.values;
  var v0 = vs && vs[0] && vs[0].mapValue && vs[0].mapValue.fields;
  if (v0) url = str(v0.image);
  if (!url) {
    var list = (f.images && f.images.arrayValue && f.images.arrayValue.values) || [];
    var all = [];
    for (var i = 0; i < list.length; i++) all.push(str(list[i]).trim());
    all.push(str(f.image).trim());
    for (var j = 0; j < all.length; j++) if (all[j] && !isVideo(all[j])) { url = all[j]; break; }
  }
  if (!url || url.indexOf('res.cloudinary.com') < 0 || url.indexOf('/upload/') < 0) return null;
  var parts = url.split('/upload/');
  var base = parts[0]; var rest = parts[1];
  if (!base || !rest) return null;
  var first = rest.split('/')[0] || '';
  if (first.indexOf(',') >= 0 || /^(c_|w_|h_|q_|f_|dpr_|ar_|g_|b_|e_)/.test(first.trim())) return null;
  var at = function (w) { return base + '/upload/' + (webp ? 'f_webp' : 'f_jpg') + ',q_auto:good,dpr_auto,w_' + w + ',c_limit/' + rest; };
  return { href: at(960), srcset: [480, 720, 960, 1200].map(function (w) { return at(w) + ' ' + w + 'w'; }).join(', '), sizes: '(min-width: 1024px) 560px, 92vw' };
}

export function productEarlyScript({ deployEnv, ids }) {
  if (deployEnv !== 'production' || !ids) return '';
  const { apiKey, projectId } = ids;
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(apiKey) || !/^[a-z0-9-]{1,64}$/.test(projectId)) return '';
  const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/products/`;
  // the photo preload: the same function as earlyMainPhoto (its own source), WebP checked the same way as LazyImage.tsx
  const PRELOAD = `var p=(${earlyMainPhoto.toString()})(j,(function(){try{var c=document.createElement('canvas');return !!c.getContext&&c.toDataURL('image/webp').indexOf('data:image/webp')===0}catch(e){return false}})());`
    + `if(p){var l=document.createElement('link');l.rel='preload';l.as='image';l.href=p.href;l.setAttribute('imagesrcset',p.srcset);l.setAttribute('imagesizes',p.sizes);l.setAttribute('fetchpriority','high');document.head.appendChild(l)}`;
  return '<script>try{(function(){'
    + `var m=/^#\\/product\\/([^/?#]+)(?:[/?].*)?$/.exec(location.hash||'');if(!m)return;var id;try{id=decodeURIComponent(m[1])}catch(e){return}`
    + `if(!/^${ID_SRC}$/.test(id))return;`
    + `window.__productEarly={id:id,projectId:${JSON.stringify(projectId)},r:fetch(${JSON.stringify(base)}+id+${JSON.stringify(`?key=${apiKey}`)},{credentials:'omit',cache:'no-store'})`
    + `.then(function(r){return r.status===200?r.json():null}).then(function(j){try{${PRELOAD}}catch(e){}return j}).catch(function(){return null})}`
    + '})()}catch(e){}</script>';
}

// The FONT PRELOADS of index.html (the three Arabic files of the first screen), asked for only when the page is NOT a
// product link: on the home / campaign / shop pages the hero headline and buttons wrapped onto extra lines in the wider
// fallback font and everything below jumped ~100 px at the font swap (CLS ~0.2); on a product link nothing jumps (CLS
// ~0.01) and the 88 KB only delayed the product and its "add to cart" (~0.2 s, measured). Runs on the FINAL html (Vite's
// hashed /assets/ addresses — in a build the hook sees Vite's __VITE_ASSET__…__ placeholders, which Vite turns into
// those addresses everywhere in the page afterwards): the <link> tags become one inline script adding the same tags.
const FONT_PRELOAD_RE = /[ \t]*<link rel="preload" href="([^"<>]+)" as="font" type="font\/woff2" crossorigin \/>\r?\n?/g;
export function fontPreloadsNotOnProduct(html) {
  const urls = [];
  const out = html.replace(FONT_PRELOAD_RE, (m, u) => { urls.push(u); return ''; });
  if (!urls.length || urls.some((u) => !/^(\/[\w./-]+\.woff2|__VITE_ASSET__[\w$]+__)$/.test(u))) return html;
  const script = '<script>try{(function(){'
    + `if(/^#\\/product\\//.test(location.hash||''))return;`
    + `${JSON.stringify(urls)}.forEach(function(u){var l=document.createElement('link');l.rel='preload';l.as='font';l.type='font/woff2';l.crossOrigin='anonymous';l.href=u;document.head.appendChild(l)})`
    + '})()}catch(e){}</script>';
  return out.replace('</head>', `    ${script}\n  </head>`);
}

// The CATALOGUE, asked for by index.html too (src/services/catalogueEarly.ts takes it over once): every Firestore request
// from Jordan waits ~2.7 s before its first byte, so it is sent while the app's script still downloads. A plain GET, no
// credentials = no CORS preflight. Not on a product link: there the product's own document and photo go first (the app
// asks for the catalogue itself a moment later, the same way). Production builds only, like the product read above.
export function catalogueEarlyScript({ deployEnv, ids }) {
  if (deployEnv !== 'production' || !ids) return '';
  const { apiKey, projectId } = ids;
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(apiKey) || !/^[a-z0-9-]{1,64}$/.test(projectId)) return '';
  // the PUBLIC CATALOGUE AGGREGATE (src/services/catalogueAggregate.ts: collection + MAX_PARTS; tests check they match):
  // 1 read per part instead of one per product (2026-12-23)
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/publicCatalogue?pageSize=20&key=${apiKey}`;
  return '<script>try{(function(){'
    + `if(/^#\\/product\\//.test(location.hash||''))return;`
    + `window.__catalogueEarly={projectId:${JSON.stringify(projectId)},r:fetch(${JSON.stringify(url)},{credentials:'omit',cache:'no-store'})`
    + `.then(function(r){return r.status===200?r.json():null}).catch(function(){return null})}`
    + '})()}catch(e){}</script>';
}

// SPEED: the PRODUCT PAGE's code (src/App.tsx loads it lazily) — on a product link its chunk and the chunks it imports
// are asked for from the page's first lines (modulepreload), instead of only after the main script has run (measured: a
// chain of requests starting ~1 s after the main script arrived). Same files the app loads anyway; other pages: nothing.
// `bundle` = Vite's output bundle (transformIndexHtml, build only); the entry chunk itself is never listed again.
export function productChunkPreloads(bundle, pageRe = /src[\\/]pages[\\/]ProductDetails\.tsx$/) {
  if (!bundle) return '';
  const chunks = Object.values(bundle).filter((c) => c && c.type === 'chunk');
  const page = chunks.find((c) => c.facadeModuleId && pageRe.test(c.facadeModuleId));
  if (!page) return '';
  const byName = new Map(chunks.map((c) => [c.fileName, c]));
  const files = []; const seen = new Set();
  const walk = (c) => {
    if (!c || seen.has(c.fileName) || c.isEntry) return;
    seen.add(c.fileName); files.push(c.fileName);
    for (const i of c.imports || []) walk(byName.get(i));
  };
  walk(page);
  if (!files.length || files.some((u) => !/^assets\/[\w.-]+\.js$/.test(u))) return '';
  return '<script>try{(function(){'
    + `if(!/^#\\/product\\//.test(location.hash||''))return;`
    + `${JSON.stringify(files.map((u) => '/' + u))}.forEach(function(u){var l=document.createElement('link');l.rel='modulepreload';l.href=u;document.head.appendChild(l)})`
    + '})()}catch(e){}</script>';
}
