// src/App.tsx
import React, { useState, createContext, useContext, Suspense, useEffect, useCallback, useMemo, useRef } from 'react';
import { HashRouter, Routes, Route, useLocation, Navigate } from 'react-router-dom';

// Components
import Header from './components/Header';
import Footer from './components/Footer';
import CartDrawer from './components/CartDrawer';
import QuickViewModal from './components/QuickViewModal';
import CookieBanner from './components/CookieBanner';
import { rememberAdVisit } from './services/adVisit';
import InfoPage from './pages/InfoPage';
import { ToastContainer } from './components/Toast';
import { addToast, removeToast as removeQueuedToast } from './services/toastQueue';
import AdminGuard from './components/AdminGuard';

// Types & Services
import { Product, CartItem, ToastMessage, ToastType, Language, User } from './types';
import { trackPageView, trackEvent } from './services/analytics';
import { TRANSLATIONS } from './constants';
import { db as storageDb, publishPublicCatalogue, readCatalogueVersion } from './services/storage';
import { mergeChanged, DELTA_SLACK_MS } from './services/catalogueAggregate';
import { readStoredCart, browserStorage } from './services/cartStorage';
import { auth, isFirebaseInitialized } from './services/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, getDoc, getFirestore } from 'firebase/firestore';

// Lazy Load Pages
import { WHEEL_ENABLED, prefetchWheelPublic } from './services/wheel';
import { BACKEND_ENABLED } from './config/deployEnv';
import { metaEvents, trackRoute } from './services/tracking';
// an arrival from an ad (fbclid / utm…) is remembered for this tab BEFORE the router changes the address
if (typeof window !== 'undefined') rememberAdVisit();
// the catalogue read starts NOW, while React still prepares the first screen, instead of after the first render
// (storageDb.products.getAll: the public catalogue aggregate + the products changed since it was built — live prices
// and stock, see services/catalogueAggregate.ts). The app's first refreshProducts() takes this answer; the dashboard's
// refreshes ({ fresh: true }) read the full catalogue and rebuild the aggregate.
let firstCatalogue: Promise<Product[]> | null = null;
if (typeof window !== 'undefined') { firstCatalogue = storageDb.products.getAll(); firstCatalogue.catch(() => {}); }
const Account = React.lazy(() => import('./pages/Account'));
const Campaign = React.lazy(() => import('./pages/Campaign'));
// the shopping assistant (about a quarter of the old start-up script) loads AFTER the page: its button appears once the
// page has loaded and the browser is idle, so it never competes with the products and photos the visitor came for
const ShopAssistant = React.lazy(() => import('./components/ShopAssistant'));
const Home = React.lazy(() => import('./pages/Home'));
const Shop = React.lazy(() => import('./pages/Shop'));
const Offers = React.lazy(() => import('./pages/Offers'));
const Cart = React.lazy(() => import('./pages/Cart'));
const Wishlist = React.lazy(() => import('./pages/Wishlist'));
const ProductDetails = React.lazy(() => import('./pages/ProductDetails'));
const ReviewOrder = React.lazy(() => import('./pages/ReviewOrder'));
const Login = React.lazy(() => import('./pages/Login'));
const OrderTracking = React.lazy(() => import('./pages/OrderTracking'));
const AdminDashboard = React.lazy(() => import('./pages/AdminDashboard'));
const Checkout = React.lazy(() => import('./pages/Checkout'));
const OrderSuccess = React.lazy(() => import('./pages/OrderSuccess'));
const MyOrders = React.lazy(() => import('./pages/MyOrders'));
const AdminAddProduct = React.lazy(() => import('./pages/AdminAddProduct'));
// prize wheel: TEST builds only (VITE_WHEEL_MODE=test); otherwise the page is not even in the bundle's routes
const WheelPage = WHEEL_ENABLED ? React.lazy(() => import('./pages/Wheel')) : null;
// first-visit wheel popup: same condition (never in a production bundle's render tree)
const WheelPopup = WHEEL_ENABLED ? React.lazy(() => import('./components/wheel/WheelPopup')) : null;
// the wheel's campaign check starts NOW (one small GET), in parallel with the first render and the catalogue: the popup
// opens as soon as the answer is there, never waiting for its own code / the products / their photos
if (WHEEL_ENABLED && BACKEND_ENABLED && typeof window !== 'undefined') {
  prefetchWheelPublic(String(import.meta.env.VITE_WORKER_URL || ''), { fetch: (url, init) => window.fetch(url, init as RequestInit) as any });
}
// DEV ONLY — AI Product Discovery lab. import.meta.env.DEV is the constant `false` in production builds, so Vite drops
// this import (and the page chunk) from the published site.
const AiDiscoveryLab = import.meta.env.DEV ? React.lazy(() => import('./pages/dev/AiDiscoveryLab')) : null;

const ORDER_NOTE_KEY = 'anta_order_note_v1';
const ORDER_NOTE_MAX_CHARS = 600;

// =========================================================
// ✅ Global Scroll Restoration
// =========================================================
const ScrollToTop: React.FC = () => {
  const { pathname, search } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [pathname, search]);
  // one Google Analytics page view per page (does nothing before cookie consent / outside production)
  useEffect(() => { trackRoute(); }, [pathname]);
  return null;
};

// =========================================================
// ✅ Context Definition
// =========================================================
interface CartContextType {
  products: Product[];
  /** fresh: DASHBOARD ONLY — the full catalogue (never the aggregate), then the public aggregate rebuilt from it;
   *  changedOnly (with fresh): only the products written since the last read, merged over the list held (stock moves) */
  refreshProducts: (opts?: { fresh?: boolean; changedOnly?: boolean; retry?: number }) => Promise<void>;
  addProducts: (newProducts: Product[]) => Promise<void>;
  /** CSV import: creates only NEW ids; existing products are never changed (csvImport.ts) */
  importNewProducts: (newProducts: Product[]) => Promise<{ added: string[]; existing: string[] }>;
  deleteProduct: (id: string) => Promise<void>;
  /** baseline = the product as the editor was opened with (protects stock changed meanwhile, see stockMerge.ts) */
  updateProduct: (p: Product, baseline?: Product | null) => Promise<void>;
  cart: CartItem[];
  wishlist: Set<string>;
  addToCart: (product: Product, quantity?: number) => Promise<void>;
  // 🚀 تم تحديث الدالة لتستقبل cartItemId بدلاً من productId فقط
  updateCartItemQuantity: (cartItemId: string, nextQty: number) => Promise<void>;
  removeFromCart: (cartItemId: string) => void;
  clearCart: () => void;
  toggleWishlist: (product: Product) => void;
  cartCount: number;
  wishlistCount: number;
  isCartOpen: boolean;
  setIsCartOpen: (isOpen: boolean) => void;
  openQuickView: (product: Product) => void;
  showToast: (message: string, type: ToastType) => void;
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: keyof typeof TRANSLATIONS['en'], params?: Record<string, string | number>) => string;
  getProductTitle: (product: Product) => string;
  user: User | null;
  login: (u: User) => void;
  logout: () => void;
  orderNote: string;
  setOrderNote: (note: string) => void;
  clearOrderNote: () => void;
  isLoading: boolean;
}

const CartContext = createContext<CartContextType | undefined>(undefined);
export const useCart = () => {
  const context = useContext(CartContext);
  if (!context) throw new Error('useCart must be used within a CartProvider');
  return context;
};

// =========================================================
// 🚀 Helper: Generate a unique ID for Cart Items based on variants
// =========================================================
const generateCartItemId = (product: Product, selectedVariant?: any) => {
  if (selectedVariant && selectedVariant.id) {
    return `${product.id}_${selectedVariant.id}`;
  }
  return product.id;
};

// =========================================================
// ✅ Main App Component
// =========================================================
/** true once the page has loaded and the browser had an idle moment (at the latest 4 s after load) */
function useAfterLoadIdle(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let done = false; let t: number | undefined; let idle: number | undefined;
    const go = () => { if (!done) { done = true; setReady(true); } };
    const afterLoad = () => {
      const w = window as any;
      if (typeof w.requestIdleCallback === 'function') idle = w.requestIdleCallback(go, { timeout: 4000 });
      else t = window.setTimeout(go, 1200);
    };
    if (document.readyState === 'complete') afterLoad(); else window.addEventListener('load', afterLoad, { once: true });
    return () => { done = true; window.removeEventListener('load', afterLoad); if (t) window.clearTimeout(t); if (idle && (window as any).cancelIdleCallback) (window as any).cancelIdleCallback(idle); };
  }, []);
  return ready;
}

const App: React.FC = () => {
  const assistantReady = useAfterLoadIdle();
  const [products, setProducts] = useState<Product[]>([]);
  const [catalogError, setCatalogError] = useState(false);
  // initialised from storage synchronously: the save effect below can never overwrite a saved cart with []
  const [cart, setCart] = useState<CartItem[]>(() => readStoredCart<CartItem>(browserStorage()));
  // the cart as last rendered (for measuring what an add REALLY added, see addToCart)
  const cartRef = useRef<CartItem[]>(cart);
  useEffect(() => { cartRef.current = cart; }, [cart]);
  const [wishlist, setWishlist] = useState<Set<string>>(new Set());
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [quickViewProduct, setQuickViewProduct] = useState<Product | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [orderNote, setOrderNoteState] = useState('');
  const [language, setLanguageState] = useState<Language>('ar');

  const isRtl = language === 'ar';

  // --- Helpers ---
  // queue rules in services/toastQueue.ts: unique ids, an identical visible message is not repeated (StrictMode /
  // double clicks), at most 3 at a time
  const showToast = useCallback((message: string, type: ToastType) => {
    setToasts((prev) => addToast(prev, message, type));
  }, []);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => removeQueuedToast(prev, id));
  }, []);

  const t = useCallback((key: any, params?: any) => {
    let text = TRANSLATIONS[language][key] || key;
    if (params) {
      Object.entries(params).forEach(([k, v]) => { text = text.replace(`{${k}}`, String(v)); });
    }
    return text;
  }, [language]);

  const getProductTitle = useCallback((product: Product) => 
    language === 'ar' ? product.name : (product.nameEn || product.name), [language]
  );

  // --- Core Actions (Enterprise Cart Logic) ---
  // DASHBOARD: the full list held (fresh reads only), the aggregate version it is based on (publish guard, see
  // storage.publishPublicCatalogue), and when it was last brought up to date
  const adminListRef = useRef<{ list: Product[]; version: string | null | undefined; syncedAt: number } | null>(null);
  const changedRunRef = useRef({ busy: false, again: false });
  const refreshRef = useRef<((opts?: { fresh?: boolean; changedOnly?: boolean; retry?: number }) => Promise<void>) | null>(null);
  // rebuild the visitors' aggregate from a list; another admin session published since it was read -> read again once
  const publishFrom = useCallback((list: Product[], baseVersion: string | null | undefined, retry: number, changed?: Product[]): Promise<void> => {
    return publishPublicCatalogue(list, { baseVersion, changed }).then((r) => {
      const held = adminListRef.current;
      if ((r.result === 'written' || r.result === 'same') && held && held.list === list) adminListRef.current = { ...held, version: r.version };
      else if (r.result === 'newer' && retry < 1) void refreshRef.current?.({ fresh: true, retry: retry + 1 });
    }).catch(() => {});
  }, []);
  const refreshProducts = useCallback(async (opts?: { fresh?: boolean; changedOnly?: boolean; retry?: number }) => {
    try {
      const fresh = opts?.fresh === true;
      const held = adminListRef.current;
      if (fresh && opts?.changedOnly && held) {
        // a stock move (delivered / returned): the Worker stamped those products in the same commit -> read only them.
        // One run at a time (moves arriving meanwhile -> one more run after it), so two runs never race each other.
        const run = changedRunRef.current;
        if (run.busy) { run.again = true; return; }
        run.busy = true;
        try {
          const startedAt = Date.now();
          const changed = await storageDb.products.getChangedFresh(held.syncedAt - DELTA_SLACK_MS);
          const merged = mergeChanged(held.list, changed, (p) => p);
          adminListRef.current = { ...held, list: merged, syncedAt: startedAt };
          setProducts(merged);
          setCatalogError(false);
          if (changed.length) await publishFrom(merged, held.version, opts?.retry ?? 0, changed);
        } finally {
          run.busy = false;
          if (run.again) { run.again = false; void refreshRef.current?.({ fresh: true, changedOnly: true }); }
        }
        return;
      }
      const early = fresh ? null : firstCatalogue;
      if (!fresh) firstCatalogue = null;
      // the aggregate version BEFORE the full read: the publish below never overwrites a newer build
      const baseVersion = fresh ? await readCatalogueVersion() : undefined;
      const startedAt = Date.now();
      const data = await (early ?? (fresh ? storageDb.products.getAllFresh() : storageDb.products.getAll()));
      setProducts(data || []);
      setCatalogError(false);
      if (fresh) adminListRef.current = { list: data || [], version: baseVersion, syncedAt: startedAt };
      // the admin just changed products / stock (or opened the dashboard): visitors' aggregate rebuilt from this list
      if (fresh && data && data.length) void publishFrom(adminListRef.current!.list, baseVersion, opts?.retry ?? 0);
    } catch (e) {
      console.error(e);
      // never replaced by demo products: the visitor is told the catalogue could not be loaded
      setCatalogError(true);
    }
  }, [publishFrom]);
  refreshRef.current = refreshProducts;

  const addProducts = useCallback(async (newProducts: Product[]) => {
    try {
      await storageDb.products.add(newProducts);
      await refreshProducts({ fresh: true });
    } catch (e) {
      console.error('Error adding product:', e);
      throw e;
    }
  }, [refreshProducts]);

  const importNewProducts = useCallback(async (newProducts: Product[]) => {
    try {
      const r = await storageDb.products.addNewOnly(newProducts);
      await refreshProducts({ fresh: true });
      return r;
    } catch (e) {
      console.error('Error importing products:', e);
      throw e;
    }
  }, [refreshProducts]);

  const deleteProduct = useCallback(async (id: string) => {
    try {
      await storageDb.products.delete(id);
      await refreshProducts({ fresh: true });
    } catch (e) {
      console.error('Error deleting product:', e);
      throw e;
    }
  }, [refreshProducts]);

  const updateProduct = useCallback(async (p: Product, baseline?: Product | null) => {
    try {
      await storageDb.products.update(p, baseline);
      await refreshProducts({ fresh: true });
    } catch (e) {
      console.error('Error updating product:', e);
      throw e;
    }
  }, [refreshProducts]);

  // 🚀 التعديل الجوهري لحل مشكلة دمج الألوان/الأحجام في السلة
  const addToCart = useCallback(async (product: Product, quantity: number = 1) => {
    const requestedQty = Math.max(1, Math.round(quantity));
    const variant = (product as any).selectedVariant;
    const cartItemId = generateCartItemId(product, variant);

    // Meta AddToCart: the quantity REALLY added, computed with the same stock rule as below on the cart as it is now
    // (outside the state updater, which React may run later or twice) — 0 (refused / at the stock limit) sends nothing
    {
      const current = cartRef.current.find((i) => generateCartItemId(i, i.selectedVariant) === cartItemId)?.quantity ?? 0;
      const stockLimit = variant && variant.stock !== undefined ? variant.stock : product.stock;
      const added = stockLimit !== undefined && current + requestedQty > stockLimit ? Math.max(0, stockLimit - current) : requestedQty;
      if (added > 0) {
        metaEvents.addToCart({ id: String(product.id), quantity: added, price: Number(variant?.price ?? product.price) });
        // a second click before React re-renders must see this addition
        cartRef.current = current
          ? cartRef.current.map((i) => (generateCartItemId(i, i.selectedVariant) === cartItemId ? { ...i, quantity: current + added } : i))
          : [...cartRef.current, { ...(product as any), quantity: added }];
      }
    }

    setCart((prev) => {
      // نبحث في السلة باستخدام الـ cartItemId بدلاً من product.id العادي
      const existingItem = prev.find(i => generateCartItemId(i, i.selectedVariant) === cartItemId);
      const currentCartQty = existingItem ? existingItem.quantity : 0;
      const targetQty = currentCartQty + requestedQty;

      // 🛡️ Enterprise Feature: Stock Limit Validation
      const availableStock = variant && variant.stock !== undefined ? variant.stock : product.stock;
      
      if (availableStock !== undefined && targetQty > availableStock) {
        showToast(
          isRtl ? 'عذراً، لقد بلغت الحد الأقصى للمخزون المتوفر من هذا الخيار.' : 'Maximum available stock reached for this option.',
          'error'
        );
        // Add only the remaining available stock if any
        if (currentCartQty < availableStock) {
          if (!existingItem) {
            return [...prev, { ...product, quantity: availableStock }];
          }
          return prev.map(i => generateCartItemId(i, i.selectedVariant) === cartItemId ? { ...i, quantity: availableStock } : i);
        }
        return prev;
      }

      showToast(
        isRtl ? 'تمت إضافة المنتج إلى السلة بنجاح.' : 'Product added to cart successfully.',
        'success'
      );
      setIsCartOpen(true);

      if (existingItem) {
        return prev.map(i => generateCartItemId(i, i.selectedVariant) === cartItemId ? { ...i, quantity: targetQty } : i);
      }
      return [...prev, { ...product, quantity: requestedQty }];
    });
  }, [isRtl, showToast]);

  const updateCartItemQuantity = useCallback(async (cartItemId: string, n: number) => {
    const nextQty = Math.max(1, Math.round(n));

    setCart(prev => prev.map(item => {
      // نستخدم الـ cartItemId الذكي للتحديث
      if (generateCartItemId(item, item.selectedVariant) === cartItemId || item.id === cartItemId) {
        const availableStock = item.selectedVariant && item.selectedVariant.stock !== undefined ? item.selectedVariant.stock : item.stock;
        
        // 🛡️ Enterprise Feature: Prevent updates exceeding stock
        if (availableStock !== undefined && nextQty > availableStock) {
          showToast(
            isRtl ? 'الكمية المطلوبة تتجاوز المخزون المتاح حالياً من هذا الخيار.' : 'Requested quantity exceeds available stock.',
            'error'
          );
          return { ...item, quantity: availableStock };
        }
        return { ...item, quantity: nextQty };
      }
      return item;
    }));
  }, [isRtl, showToast]);

  const removeFromCart = useCallback((cartItemId: string) => {
    setCart(prev => prev.filter(i => generateCartItemId(i, i.selectedVariant) !== cartItemId && i.id !== cartItemId));
    showToast(
      isRtl ? 'تم إزالة المنتج من السلة.' : 'Item removed from your cart.',
      'info'
    );
  }, [isRtl, showToast]);

  const toggleWishlist = useCallback((p: Product) => {
    setWishlist(prev => {
      const next = new Set(prev);
      if (next.has(p.id)) {
        next.delete(p.id); 
        showToast(isRtl ? 'تم إزالة المنتج من قائمة المفضلة.' : 'Removed from your wishlist.', 'info');
      } else {
        next.add(p.id); 
        showToast(isRtl ? 'تم إضافة المنتج إلى قائمة المفضلة.' : 'Added to your wishlist.', 'success');
      }
      return next;
    });
  }, [isRtl, showToast]);

  // --- Effects & Initialization ---
  useEffect(() => {
    const savedLang = localStorage.getItem('language') as Language;
    if (savedLang) setLanguageState(savedLang);

    refreshProducts();

    const sw = localStorage.getItem('anta_wishlist');
    if (sw) {
      try { setWishlist(new Set(JSON.parse(sw))); } catch {}
    }

    const sn = localStorage.getItem(ORDER_NOTE_KEY);
    if (sn) setOrderNoteState(sn);

    if (!auth) {
      setUser(storageDb.users.getCurrent());
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        const docSnap = await getDoc(doc(getFirestore(), 'users', fbUser.uid));
        const d = docSnap.data();

        setUser({
          id: fbUser.uid,
          name: d?.name || fbUser.displayName || 'User',
          email: fbUser.email || '',
          role: d?.role || 'customer',
          orders: d?.orders || []
        });
      } else {
        setUser(storageDb.users.getCurrent());
      }
    });

    return () => unsubscribe();
  }, [refreshProducts]);

  useEffect(() => {
    localStorage.setItem('anta_cart', JSON.stringify(cart));
  }, [cart]);

  useEffect(() => {
    localStorage.setItem('anta_wishlist', JSON.stringify(Array.from(wishlist)));
  }, [wishlist]);

  useEffect(() => {
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = language;
  }, [language]);

  const cartCount = useMemo(() => cart.reduce((a, c) => a + c.quantity, 0), [cart]);

  return (
    <CartContext.Provider value={{
      products, refreshProducts, cart, wishlist, addToCart, updateCartItemQuantity,
      removeFromCart, clearCart: () => setCart([]), toggleWishlist, cartCount,
      wishlistCount: wishlist.size, isCartOpen, setIsCartOpen, openQuickView: (p) => setQuickViewProduct(p),
      showToast, language, setLanguage: (l) => { setLanguageState(l); localStorage.setItem('language', l); },
      t, getProductTitle, user, login: setUser,logout: () => { void storageDb.users.logout().catch(console.error); },
      orderNote, setOrderNote: (n) => { setOrderNoteState(n); localStorage.setItem(ORDER_NOTE_KEY, n); },
      clearOrderNote: () => { setOrderNoteState(''); localStorage.removeItem(ORDER_NOTE_KEY); },
      isLoading, 
      addProducts,
      importNewProducts,
      deleteProduct,
      updateProduct 
    }}>
      <HashRouter>
        <ScrollToTop />
        <div className={`flex flex-col min-h-screen bg-paper ${language === 'ar' ? 'font-ar' : 'font-en'}`}>
          <Header />
          <CartDrawer />
          <QuickViewModal product={quickViewProduct} isOpen={!!quickViewProduct} onClose={() => setQuickViewProduct(null)} />
          <CookieBanner />
          {WheelPopup && <Suspense fallback={null}><WheelPopup /></Suspense>}
          {assistantReady && <Suspense fallback={null}><ShopAssistant /></Suspense>}
          {/* Toast System (restored: removed by mistake in 1bf3d27, so every showToast was invisible) */}
          <ToastContainer toasts={toasts} onClose={removeToast} closeLabel={language === 'ar' ? 'إغلاق' : 'Close'} />

          {catalogError && (
            <div role="alert" data-testid="catalog-error" className="bg-rose-50 border-b border-rose-200 text-rose-800 text-center text-[14px] font-semibold px-4 py-3">
              {language === 'ar' ? 'تعذّر تحميل منتجات المكتبة الآن. أعد تحميل الصفحة بعد قليل.' : 'The store’s products could not be loaded. Please reload the page shortly.'}
              <button type="button" onClick={() => refreshProducts()} className="ms-3 underline font-bold">{language === 'ar' ? 'إعادة المحاولة' : 'Retry'}</button>
            </div>
          )}
          <main className="flex-grow">
            <Suspense fallback={<div className="min-h-screen flex items-center justify-center"><div className="w-10 h-10 border-4 border-t-blue-600 rounded-full animate-spin" /></div>}>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/product/:id" element={<ProductDetails />} />
                <Route path="/admin" element={<AdminDashboard />} />
                <Route path="/admin" element={<AdminDashboard />} />
<Route path="/admin/product/new" element={<AdminAddProduct />} />
<Route path="/admin/product/edit" element={<AdminAddProduct />} />
                <Route path="/account" element={<Account />} />
                <Route path="/shop" element={<Shop />} />
                <Route path="/offers" element={<Offers />} />
                <Route path="/campaign" element={<Campaign />} />
                <Route path="/cart" element={<Cart />} />
                <Route path="/wishlist" element={<Wishlist />} />
                <Route path="/login" element={<Login />} />
                <Route path="/tracking" element={<OrderTracking />} />
                <Route path="/checkout" element={<Checkout />} />
                <Route path="/order-success/:id" element={<OrderSuccess />} />
                <Route path="/my-orders" element={<MyOrders />} />
                <Route path="/review/:orderId" element={<ReviewOrder />} />
                <Route path="/review/:orderId/:token" element={<ReviewOrder />} />
                <Route path="/about" element={<InfoPage />} />
                <Route path="/contact" element={<InfoPage />} />
                <Route path="/privacy" element={<InfoPage />} />
                {/* 🛡️ AdminGuard used here properly */}
                <Route path="/admin-secure" element={<AdminGuard><AdminDashboard /></AdminGuard>} />
                {WheelPage && <Route path="/wheel" element={<WheelPage />} />}
                {AiDiscoveryLab && <Route path="/dev/ai-discovery" element={<AiDiscoveryLab />} />}
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </main>
          <Footer />
        </div>
      </HashRouter>
    </CartContext.Provider>
  );
};

export default App;