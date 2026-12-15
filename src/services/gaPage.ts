// Google Analytics page view for a #/route address (pure; no network). The store uses hash routes
// (https://dairsharaf.com/?utm…#/product/p-1), which GA counts as ONE page: here each route becomes its own page
// (https://dairsharaf.com/product/p-1?utm…). The landing query (utm_* / fbclid) is kept so campaigns stay attributed;
// the route's own query (search words, filters) is dropped — it can hold what a visitor typed.
// Never called before cookie consent (tracking.ts loadTracking() is the only caller).

export type GaPageView = { page_location: string; page_path: string; page_title: string };

/** private routes never reported with their id (order numbers / review links / tracking) */
const PRIVATE = [/^\/order-success\//, /^\/review\//, /^\/tracking/, /^\/my-orders/, /^\/account/, /^\/admin/, /^\/login/];
const AD_KEYS = /^(utm_(source|medium|campaign|content|term|id)|fbclid|gclid|gbraid|wbraid)$/;

/** a route the Meta Pixel must never see (its address can hold an order number or a review link's secret token) */
export function isPrivateRoute(href: string): boolean {
  let h = '';
  try { h = new URL(href).hash || ''; } catch { return false; }
  let route = h.startsWith('#/') ? h.slice(1) : '/';
  const q = route.indexOf('?');
  if (q >= 0) route = route.slice(0, q);
  return PRIVATE.some((re) => re.test(route)) || /^\/(order-success|review)$/.test(route.replace(/\/+$/, ''));
}

export function gaPageView(href: string, title = ''): GaPageView | null {
  let u: URL;
  try { u = new URL(href); } catch { return null; }
  const h = u.hash || '';
  let route = h.startsWith('#/') ? h.slice(1) : '/';
  const q = route.indexOf('?');
  if (q >= 0) route = route.slice(0, q);
  route = route.replace(/\/+$/, '') || '/';
  const priv = PRIVATE.find((re) => re.test(route));
  if (priv) route = route.split('/').slice(0, 2).join('/') || '/';
  // campaign tags written AFTER the # (https://dairsharaf.com/#/product/p-1?utm_source=…) are moved into the query GA reads;
  // only the known ad keys, never the route's other parameters (search words)
  const sp = new URLSearchParams(u.search);
  if (q >= 0) {
    new URLSearchParams(h.slice(1).slice(q + 1)).forEach((v, k) => { if (AD_KEYS.test(k) && !sp.has(k)) sp.append(k, v); });
  }
  const qs = sp.toString();
  const page_location = `${u.origin}${route}${qs ? `?${qs}` : ''}`;
  return { page_location, page_path: route, page_title: String(title || '').slice(0, 120) };
}

/** route parameters that can hold what a visitor TYPED or a secret (search words, tracking key / id, e-mail, phone) */
const TYPED_KEYS = /^(search|q|query|text|key|id|token|email|phone|name)$/i;
/**
 * The address the Meta Pixel may see for the CURRENT page (the Pixel reads the address itself, with the part after #):
 * - a private route keeps only its first part (#/order-success, #/review, #/tracking …): no order number, no review token;
 * - the route's typed / secret parameters are removed (#/shop?search=… -> #/shop); filters (category, sort, page) and the
 *   campaign tags stay, so ads remain attributed.
 * Unchanged when there is nothing to remove. Pure; tracking.ts swaps the address in only for the instant of a Pixel call.
 */
export function metaSafeHref(href: string): string {
  let u: URL;
  try { u = new URL(href); } catch { return href; }
  const h = u.hash || '';
  if (!h.startsWith('#/')) return href;
  const body = h.slice(1);
  const qi = body.indexOf('?');
  let route = qi >= 0 ? body.slice(0, qi) : body;
  const query = qi >= 0 ? body.slice(qi + 1) : '';
  const bare = route.replace(/\/+$/, '');
  if (PRIVATE.some((re) => re.test(route)) || /^\/(order-success|review)$/.test(bare)) {
    return `${u.origin}${u.pathname}${u.search}#${route.split('/').slice(0, 2).join('/') || '/'}`;
  }
  if (!query) return href;
  const kept = new URLSearchParams();
  new URLSearchParams(query).forEach((v, k) => { if (!TYPED_KEYS.test(k)) kept.append(k, v); });
  const qs = kept.toString();
  const safe = `${u.origin}${u.pathname}${u.search}#${route}${qs ? `?${qs}` : ''}`;
  return qs === query ? href : safe;
}
