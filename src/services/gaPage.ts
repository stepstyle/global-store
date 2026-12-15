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
