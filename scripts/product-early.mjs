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

export function productEarlyScript({ deployEnv, ids }) {
  if (deployEnv !== 'production' || !ids) return '';
  const { apiKey, projectId } = ids;
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(apiKey) || !/^[a-z0-9-]{1,64}$/.test(projectId)) return '';
  const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/products/`;
  return '<script>try{(function(){'
    + `var m=/^#\\/product\\/([^/?#]+)(?:[/?].*)?$/.exec(location.hash||'');if(!m)return;var id;try{id=decodeURIComponent(m[1])}catch(e){return}`
    + `if(!/^${ID_SRC}$/.test(id))return;`
    + `window.__productEarly={id:id,projectId:${JSON.stringify(projectId)},r:fetch(${JSON.stringify(base)}+id+${JSON.stringify(`?key=${apiKey}`)},{credentials:'omit',cache:'no-store'})`
    + `.then(function(r){return r.status===200?r.json():null}).catch(function(){return null})}`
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
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/products?pageSize=300&key=${apiKey}`;
  return '<script>try{(function(){'
    + `if(/^#\\/product\\//.test(location.hash||''))return;`
    + `window.__catalogueEarly={projectId:${JSON.stringify(projectId)},r:fetch(${JSON.stringify(url)},{credentials:'omit',cache:'no-store'})`
    + `.then(function(r){return r.status===200?r.json():null}).catch(function(){return null})}`
    + '})()}catch(e){}</script>';
}
