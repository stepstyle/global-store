// src/pages/ProductDetails.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import {
  Star, ShoppingCart, Heart, Share2, Truck, RefreshCw, Bell, X, Trash2,
  EyeOff, Eye, MessageSquare, Minus, Plus, Shield, Play, Volume2, VolumeX, ImageOff, Loader2, CheckCircle2, MessageCircle
} from 'lucide-react';
import { STORE_PHONE_INTL } from '../config/contact';
import { IS_LIVE } from '../config/deployEnv';

import Button from '../components/Button';
import ProductCard from '../components/ProductCard';
import { useCart } from '../App';
import { Product, ReviewDoc, AppUser, ProductVariant } from '../types';
import SEO from '../components/SEO';
import { ProductDetailSkeleton } from '../components/Skeleton';
import { reviewsApi } from '../services/reviews';
import { saleInfo, formatJod } from '../services/priceDisplay';
import { similarProducts } from '../services/recommendations';
import { earlyProduct, samePlainData } from '../services/productEarly';
import { isPublicVerified } from '../services/verifiedReviews';
import { StarsRow } from '../components/reviews/ReviewParts';
import { metaEvents } from '../services/tracking';
import { cloudinaryTransform, cloudinarySquare } from '../components/LazyImage';
import { deliveryFeeLine } from '../services/deliveryFee';
import ProductOfferTimer from '../components/ProductOfferTimer';
// the reviews tab (form, list, admin moderation) is loaded only when it is opened: nothing added to the first paint
const ProductReviews = React.lazy(() => import('../components/reviews/ProductReviews'));

const safeStr = (v: any) => String(v ?? '').trim();

const isVideoUrl = (url: string) => {
  if (!url) return false;
  const s = String(url).toLowerCase();
  return (
    s.includes('/video/upload/') ||
    s.includes('.mp4') ||
    s.includes('.mov') ||
    s.includes('.webm') ||
    s.includes('.m3u8')
  );
};

const optimizeVideoUrl = (url: string) => {
  if (!url) return '';
  if (url.includes('cloudinary.com') && url.includes('/upload/') && !url.includes('/f_')) {
    return url.replace('/upload/', '/upload/f_mp4,q_auto/');
  }
  return url;
};

const normalizeImages = (p: Product | null): string[] => {
  if (!p) return [];
  const rawList: any[] = [];
  if (Array.isArray(p.images)) rawList.push(...p.images);
  if ((p as any).image) rawList.push((p as any).image);

  return Array.from(
    new Set(
      rawList
        .map(safeStr)
        .filter((u) => u && !isVideoUrl(u))
    )
  );
};

const formatDate = (r: ReviewDoc) => {
  const anyR = r as any;
  if (anyR.createdAt?.toDate) {
    try {
      return anyR.createdAt.toDate().toISOString().slice(0, 10);
    } catch {}
  }
  if (anyR.createdAtMs) return new Date(anyR.createdAtMs).toISOString().slice(0, 10);
  return '';
};

const avgRating = (items: ReviewDoc[]) => {
  if (!items.length) return 0;
  const sum = items.reduce((a, b) => a + Number((b as any).rating || 0), 0);
  return Math.round((sum / items.length) * 10) / 10;
};

const formatMoneyJOD = (value: any) => {
  const n = Number(value);
  const unit = typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'JOD' : 'د.أ';
  if (!Number.isFinite(n)) return `0.00 ${unit}`;
  return `${n.toFixed(2)} ${unit}`;
};

const clampInt = (v: any, min: number, max: number) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.floor(n)));
};

// 🚀 دالة الوصف الذكية (Smart Parser)
const renderRichText = (raw: string) => {
  const text = safeStr(raw);
  if (!text) return null;

  const autoFormattedText = text.replace(/(✅|✔️|🛠️|🧩|🚀|🌈|🔒|🎲|✨|💡|📌|🎯|- |\* |• )/g, '\n$1');
  const lines = autoFormattedText.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);

  return (
    <div className="grid grid-cols-1 gap-3 py-2">
      {lines.map((line, idx) => {
        const isBullet = /^(-|\*|•|✅|✔️|✨|🚀|🌈|🔒|🛠️|🧩|🎲|💡|📌|🎯)/.test(line);
        if (isBullet) {
          return (
            <div 
              key={idx} 
              className="flex items-start gap-4 p-4 md:p-5 bg-white rounded-2xl border border-slate-100 shadow-[0_4px_20px_-5px_rgba(0,0,0,0.04)] hover:border-yellow-400/40 hover:shadow-md transition-all duration-300"
            >
              <div className="shrink-0 mt-0.5">
                <CheckCircle2 size={22} className="text-emerald-500" />
              </div>
              <p className="text-slate-700 leading-relaxed text-[15px] font-bold">
                {line}
              </p>
            </div>
          );
        }
        return (
          <p key={idx} className="text-slate-600 leading-[2] text-[15px] font-semibold px-2 py-1">
            {line}
          </p>
        );
      })}
    </div>
  );
};

// the main photo: a Cloudinary copy RESIZED to the screen (srcset) instead of the full original (up to 1000 px and
// 60–135 KB for a ~350 px box on a phone). A resized copy that fails -> the original once -> "unavailable".
const MAIN_WIDTHS = [480, 720, 960, 1200];
// square='pad': the photo's empty margin trimmed and the product centred on a white square (resized copy only)
const StableProductImage = ({ src, alt, className = '', style, square }: { src: string; alt: string; className?: string; style?: React.CSSProperties; square?: 'pad' }) => {
  const [failed, setFailed] = useState(false);
  const [raw, setRaw] = useState(false);
  useEffect(() => { setFailed(false); setRaw(false); }, [src]);
  const resized = !raw && String(src || '').includes('res.cloudinary.com') && String(src || '').includes('/upload/');
  const sized = (w: number) => (square ? cloudinarySquare(src, w, square) : cloudinaryTransform(src, w, undefined, 'limit'));
  const srcSet = resized ? MAIN_WIDTHS.map((w) => `${sized(w)} ${w}w`).join(', ') : undefined;
  if (!src || failed) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-slate-50 text-slate-300">
        <ImageOff size={34} />
        <span className="mt-2 text-sm font-semibold">Image unavailable</span>
      </div>
    );
  }
  return (
    <img
      src={resized ? sized(960) : src}
      srcSet={srcSet}
      sizes={resized ? '(min-width: 1024px) 560px, 92vw' : undefined}
      alt={alt}
      loading="eager"
      // the product's main photo is what the visitor came for: fetched before the thumbnails / similar products
      fetchPriority="high"
      decoding="async"
      onError={() => (resized ? setRaw(true) : setFailed(true))}
      className={`w-full h-full object-contain bg-white ${className}`}
      style={style}
    />
  );
};

const NativeVideoPlayer = ({ src, poster }: { src: string; poster: string }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);

  const togglePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const v = videoRef.current;
    if (!v) return;

    if (v.paused) {
      const playPromise = v.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => setIsPlaying(true))
          .catch((err) => {
            console.warn("Video play blocked safely:", err);
            setIsPlaying(false);
          });
      }
    } else {
      v.pause();
      setIsPlaying(false);
    }
  };

  if (!src) return <div className="w-full h-full flex items-center justify-center bg-slate-100">Video unavailable</div>;

  return (
    <div 
      className="relative w-full h-full bg-black flex items-center justify-center cursor-pointer overflow-hidden rounded-[2rem]"
      onClick={togglePlay}
    >
      <video
        ref={videoRef}
        poster={poster}
        className="w-full h-full object-contain"
        playsInline
        preload="metadata"
        muted={isMuted}
        loop
      >
        <source src={src} type="video/mp4" />
        <source src={src} />
      </video>

      {!isPlaying && (
        <div className="absolute inset-0 bg-black/30 backdrop-blur-[2px] flex items-center justify-center z-10">
          <div className="w-16 h-16 bg-white/95 rounded-full flex items-center justify-center shadow-2xl">
            <Play size={34} className="text-slate-900 fill-current ms-1" />
          </div>
        </div>
      )}

      {isPlaying && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            setIsMuted(!isMuted);
          }}
          className="absolute bottom-4 end-4 z-20 p-3 bg-black/60 backdrop-blur-md rounded-full text-white border border-white/20 shadow-xl"
        >
          {isMuted ? <VolumeX size={20} /> : <Volume2 size={20} />}
        </button>
      )}
    </div>
  );
};

const ProductDetails: React.FC = () => {
  const params = useParams();
  const id = String((params as any)?.id ?? '');
  const location = useLocation();

  const {
    products,
    addToCart,
    toggleWishlist,
    wishlist,
    openQuickView,
    t,
    getProductTitle,
    isLoading,
    user,
    showToast,
    language,
    isCartOpen
  } = useCart();

  const isAR = language === 'ar';
  const tr = (ar: string, en: string) => (isAR ? ar : en);

  const tt = (key: string, fallbackAr: string, fallbackEn: string) => {
    try {
      const out = t(key as any);
      if (!out || String(out) === key) return tr(fallbackAr, fallbackEn);
      return String(out);
    } catch {
      return tr(fallbackAr, fallbackEn);
    }
  };

  const viewer = user as unknown as AppUser | null;
  const isAdmin = viewer?.role === 'admin';

  const catalogueProduct = useMemo(() => products?.find((p) => p.id === id) || null, [products, id]);

  // the product of an ad / shared link, read on its own (services/productEarly.ts): shown while the catalogue is
  // still on its way. When the catalogue brings the SAME data, the early object is kept, so nothing the visitor chose
  // (colour, quantity, photo) is reset; if the data changed meanwhile, the catalogue's (newer) copy is shown.
  const catalogueEmpty = !products || products.length === 0;
  const [early, setEarly] = useState<Product | null>(null);
  useEffect(() => {
    if (!catalogueEmpty || (early && early.id === id)) return;
    const pending = earlyProduct(id);
    if (!pending) return;
    let alive = true;
    void pending.then((p) => { if (alive && p && p.id === id) setEarly(p); });
    return () => { alive = false; };
  }, [id, catalogueEmpty, early]);
  const product = useMemo(() => {
    const e = early && early.id === id ? early : null;
    if (catalogueProduct) return e && samePlainData(e, catalogueProduct) ? e : catalogueProduct;
    return catalogueEmpty ? e : null;
  }, [catalogueProduct, early, id, catalogueEmpty]);

  // Meta ViewContent: a REAL catalogue product is on screen (once per product view; metaEvents ignores re-renders)
  useEffect(() => {
    // value = the price this page shows first (the first variant's, which the order Worker charges), not the product-level
    // field: the two can differ in the catalogue (December 2026: squishy shown 4, product field 3)
    if (product && product.id === id) metaEvents.viewContent({ id: product.id, price: Number(product.variants?.[0]?.price ?? product.price) });
  }, [product?.id, id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [activeTab, setActiveTab] = useState<'desc' | 'reviews'>('desc');
  const [qty, setQty] = useState<number>(1);
  // phones / tablets: the fixed buy bar only while the page's OWN buy controls (options, price, quantity, «أضف للسلة»)
  // are off screen — it never covers the options (colours / sizes) or the quantity it repeats
  const buySectionRef = useRef<HTMLDivElement | null>(null);
  const [buySectionOnScreen, setBuySectionOnScreen] = useState(true);
  useEffect(() => {
    const el = buySectionRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setBuySectionOnScreen(false); return undefined; }
    const io = new IntersectionObserver(([e]) => setBuySectionOnScreen(!!e?.isIntersecting), { threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, [product?.id]);
  const [showNotifyModal, setShowNotifyModal] = useState(false);
  const [notifyEmail, setNotifyEmail] = useState('');
  // the photo / video the visitor is looking at, with the product it belongs to (pid): a choice made on another product
  // is never shown here (see shownMedia below)
  const [activeMedia, setActiveMediaState] = useState<{ type: 'image' | 'video'; url: string; pid?: string } | null>(null);

  const [reviews, setReviews] = useState<ReviewDoc[]>([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);

  const tabsRef = useRef<HTMLDivElement | null>(null);

  const [selectedVariant, setSelectedVariant] = useState<ProductVariant | null>(null);

  useEffect(() => {
    if (product?.variants && product.variants.length > 0) {
      setSelectedVariant(product.variants[0]);
    } else {
      setSelectedVariant(null);
    }
    setQty(1);
  }, [product]);

  const scrollToTabs = useCallback(() => {
    tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const productTitle = useMemo(() => (product ? getProductTitle(product) : ''), [product, getProductTitle]);

  const displayDesc = useMemo(() => {
    if (!product) return '';
    if (!isAR && (product as any).descriptionEn) {
      return (product as any).descriptionEn;
    }
    return product.description || '';
  }, [product, isAR]);

  useEffect(() => {
    const sp = new URLSearchParams(location.search);
    if (sp.get('tab') === 'reviews') {
      setActiveTab('reviews');
      setTimeout(() => scrollToTabs(), 50);
    }
  }, [location.search, scrollToTabs]);

  const stock = useMemo(() => {
    if (selectedVariant) return Math.max(0, Number(selectedVariant.stock ?? 0));
    return Math.max(0, Number(product?.stock ?? 0));
  }, [product?.stock, selectedVariant]);
  
  const isInStock = stock > 0;

  // 🚀 التعديل الأهم: لوجيك السعر والسعر الأصلي (معدل)
  const displayPrice = selectedVariant?.price ?? product?.price ?? 0;
  
  const variantOrig = Number(selectedVariant?.originalPrice);
  const productOrig = Number(product?.originalPrice);
  
  // a strike-through price only from REAL data for THIS price: the variant's own original price, or the product's
  // original price when the shown price IS the product price (never another price's original: no invented discount)
  const origForThisPrice = !isNaN(variantOrig) && variantOrig > 0 ? variantOrig : Number(displayPrice) === Number(product?.price) ? productOrig : NaN;
  const pdSale = saleInfo(displayPrice, origForThisPrice);
  const displayOriginalPrice: number | undefined = pdSale.onSale ? pdSale.original : undefined;

  // 🚀 السحر يبدأ هنا: تغيير الصورة بذكاء حسب الخيار!
  const allImages = useMemo(() => normalizeImages(product), [product]);
  const heroPoster = allImages[0] || '';

  const allMedia = useMemo(() => {
    const media: Array<{ type: 'image' | 'video'; url: string }> = [];
    allImages.forEach((img) => { media.push({ type: 'image', url: img }); });
    if ((product as any)?.videoUrl) {
      media.push({ type: 'video', url: optimizeVideoUrl((product as any).videoUrl) });
    }
    return media;
  }, [allImages, (product as any)?.videoUrl]);

  const setActiveMedia = useCallback((m: { type: 'image' | 'video'; url: string } | null) => setActiveMediaState(m ? { ...m, pid: product?.id } : null), [product?.id]);
  // تحديث الميديا الفعالة لتكون صورة الخيار (إذا وجدت) أو الصورة الأولى
  useEffect(() => {
    if (selectedVariant && selectedVariant.image) {
      setActiveMedia({ type: 'image', url: selectedVariant.image });
      return;
    }
    if (!allMedia.length) { setActiveMedia(null); return; }
    const firstImage = allMedia.find((m) => m.type === 'image');
    setActiveMedia(firstImage || allMedia[0]);
  }, [product?.id, allMedia, selectedVariant]); // eslint-disable-line react-hooks/exhaustive-deps
  // SPEED (LCP): the photo shown before anything is chosen — the first option's photo, else the first photo: the SAME rule
  // as the effect above, but computed in the SAME render as the product, so the main photo no longer waits for the
  // effects (option, then photo) to run first. scripts/product-early.mjs preloads exactly this photo.
  const defaultMedia = useMemo<{ type: 'image' | 'video'; url: string } | null>(() => {
    const v0 = product?.variants?.[0] as any;
    if (v0 && typeof v0.image === 'string' && v0.image) return { type: 'image', url: v0.image };
    return allMedia.find((m) => m.type === 'image') || allMedia[0] || null;
  }, [product?.variants, allMedia]);
  const shownMedia = activeMedia && activeMedia.pid === product?.id ? activeMedia : defaultMedia;

  // 🚀 إعدادات عرض الصورة
  const imgFit = product?.imageFit === 'cover' ? 'object-cover' : 'object-contain';
  const imgStyle = product?.imagePosition ? {
    objectPosition: `${product.imagePosition.x}% ${product.imagePosition.y}%`,
    transform: `scale(${product.imagePosition.zoom || 1})`,
    transformOrigin: 'center'
  } : {};
  // the dashboard's manual zoom / position: that photo keeps exactly its framing (no automatic trim)
  const hasManualFrame = !!product?.imagePosition && ((product.imagePosition.zoom ?? 1) !== 1 || (product.imagePosition.x ?? 50) !== 50 || (product.imagePosition.y ?? 50) !== 50);

  const refreshReviews = useCallback(async () => {
    if (!id) return;
    setReviewsLoading(true);
    try {
      setReviews(await reviewsApi.listByProduct(id, viewer));
    } catch {
      console.error("Error fetching reviews");
    } finally {
      setReviewsLoading(false);
    }
  }, [id, viewer]);

  useEffect(() => {
    const timer = window.setTimeout(() => { refreshReviews(); }, 250);
    return () => window.clearTimeout(timer);
  }, [refreshReviews]);

  // the figures every visitor sees: published reviews of a VERIFIED purchase only (the admin sees the same numbers)
  const publicReviews = useMemo(() => reviews.filter(isPublicVerified), [reviews]);
  const aggregate = useMemo(() => ({
    avg: avgRating(publicReviews),
    count: publicReviews.length
  }), [publicReviews]);

  const isLiked = useMemo(() => (product ? wishlist.has(product.id) : false), [wishlist, product]);

  // "similar products": shared category / sub-categories / tags (rarer tags count more), buyable only, never this
  // product (services/recommendations.ts); computed from the products already loaded, no extra request
  const relatedProducts = useMemo(() => similarProducts(product, products, 8), [products, product]);

  const addToCartWithQty = useCallback(
    (p: Product, q: number) => {
      const st = Math.max(0, Number(selectedVariant ? selectedVariant.stock : p?.stock ?? 0));
      if (st <= 0) return;
      const safeQ = clampInt(q, 1, st);
      const fnAny = addToCart as any;
      if (typeof fnAny === 'function') {
        // App.addToCart() shows the single result toast itself (success, or the stock-limit error)
        fnAny({ ...p, selectedVariant }, safeQ);
      }
    },
    [addToCart, showToast, language, selectedVariant]
  );

  const incQty = useCallback(() => { if (isInStock) setQty((q) => clampInt(q + 1, 1, stock)); }, [isInStock, stock]);
  const decQty = useCallback(() => { if (isInStock) setQty((q) => clampInt(q - 1, 1, stock)); }, [isInStock, stock]);
  const onChangeQty = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    if (raw === '') { setQty(1); return; }
    setQty(clampInt(raw, 1, stock > 0 ? stock : 1));
  }, [stock]);

  const handleNotifySubmit = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    if (!safeStr(notifyEmail)) return;
    showToast(tt('notifySaved', 'تم تسجيل التنبيه بنجاح', 'Notification saved'), 'success');
    setTimeout(() => { setShowNotifyModal(false); setNotifyEmail(''); }, 1200);
  }, [notifyEmail, showToast, language]);

  const handleShare = useCallback(async () => {
    try {
      const url = window.location.href;
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        showToast(tt('linkCopied', 'تم نسخ رابط المنتج', 'Link copied'), 'success');
      }
    } catch {
      showToast(tt('copyFailed', 'فشل نسخ الرابط', 'Failed to copy link'), 'error');
    }
  }, [showToast, language]);

  // the stars at the top open the reviews tab (writing a review: services/verifiedReviews.ts, checked by the Worker)
  const handleTopStarClick = () => {
    setActiveTab('reviews');
    setTimeout(() => scrollToTabs(), 50);
  };

  // the skeleton until THIS product is known (its own early read, or the catalogue); "not found" only once the
  // catalogue has arrived
  if (!product && (isLoading || catalogueEmpty)) return <ProductDetailSkeleton />;

  if (!product) {
    return (
      <div className="text-center py-32 text-xl font-black text-slate-400 flex flex-col items-center gap-4">
        <X size={48} />
        المنتج غير موجود أو تم حذفه
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50/50 pt-4 pb-28 lg:py-12 relative">
      <SEO title={productTitle} description={displayDesc} image={heroPoster || ''} type="product" />

      {/* opened from a suggestion in checkout: one tap back (the details typed there are kept, services/checkoutDraft.ts) */}
      {(location.state as any)?.from === 'checkout' && (
        <div className="max-w-7xl mx-auto px-4 mb-3 lg:mb-5">
          <Link to="/checkout" data-testid="back-to-checkout" className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-ink-900 px-5 text-[14px] font-black text-white shadow-soft hover:bg-ink-800">
            <span aria-hidden="true">{isAR ? '→' : '←'}</span>{tr('العودة لإتمام الطلب — بياناتك محفوظة', 'Back to checkout — your details are kept')}
          </Link>
        </div>
      )}

      {showNotifyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={() => setShowNotifyModal(false)} />
          <div className="relative bg-white rounded-3xl p-8 w-full max-w-md animate-in zoom-in-95 shadow-2xl">
            <button onClick={() => setShowNotifyModal(false)} className="absolute top-4 right-4 text-slate-400 hover:text-red-500">
              <X />
            </button>
            <div className="w-14 h-14 bg-slate-100 text-slate-900 rounded-2xl flex items-center justify-center mb-5">
              <Bell size={28} />
            </div>
            <h3 className="text-2xl font-extrabold mb-2 text-slate-900">{tt('notifyMe', 'أعلمني عند التوفر', 'Notify Me')}</h3>
            <p className="text-slate-500 mb-6 text-sm leading-relaxed">{tt('notifyMeMsg', 'سجل بريدك وسنعلمك فور توفر المنتج.', 'Enter your email.')}</p>
            <form onSubmit={handleNotifySubmit}>
              <input type="email" required value={notifyEmail} onChange={(e) => setNotifyEmail(e.target.value)} placeholder="email@example.com" className="w-full px-4 py-3 rounded-xl border border-slate-200 mb-4 outline-none focus:ring-2 focus:ring-slate-900" />
              <Button type="submit" className="w-full bg-slate-900 text-white hover:bg-yellow-400 hover:text-slate-900 font-extrabold py-3 rounded-xl">
                {tt('confirmSubscribe', 'تأكيد الاشتراك', 'Confirm')}
              </Button>
            </form>
          </div>
        </div>
      )}

      <div className="container mx-auto px-4 lg:px-8 max-w-7xl">
        <div className="bg-white rounded-[2rem] shadow-sm border border-slate-100 overflow-hidden mb-8 lg:mb-12">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-0 lg:gap-4">
            <div className="p-4 sm:p-6 lg:p-10 flex flex-col lg:flex-row gap-4">
              {allMedia.length > 1 && (
                <div className="order-2 ltr:lg:order-1 rtl:lg:order-2 w-full lg:w-20">
                  <div className="flex lg:flex-col gap-3 overflow-x-auto lg:overflow-y-auto lg:max-h-[500px] scrollbar-hide pb-2">
                    {allMedia.map((media, idx) => (
                      <button key={idx} onClick={() => setActiveMedia(media)} className={`shrink-0 w-16 h-16 lg:w-20 lg:h-20 rounded-2xl overflow-hidden border-2 transition-all ${shownMedia?.url === media.url ? 'border-slate-900 shadow-md scale-95' : 'border-slate-100 hover:border-slate-300'}`}>
                        {media.type === 'video' ? (
                          <div className="w-full h-full bg-slate-900 flex items-center justify-center relative">
                            {heroPoster && <img loading="lazy" decoding="async" src={heroPoster} alt="v-thumb" className="w-full h-full object-cover opacity-50" />}
                            <div className="absolute inset-0 flex items-center justify-center">
                              <div className="w-8 h-8 bg-white/30 backdrop-blur-md rounded-full flex items-center justify-center border border-white/50">
                                <Play size={14} className="text-white fill-current ms-0.5" />
                              </div>
                            </div>
                          </div>
                        ) : (
                          <img loading="lazy" decoding="async" src={cloudinaryTransform(media.url, 200, undefined, 'limit')} alt={`thumb-${idx}`} className="w-full h-full object-cover" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              
              <div className="relative w-full order-1 ltr:lg:order-2 rtl:lg:order-1">
                {/* the product on a white square (no grey frame): an even ~4 % margin, the photo never cut or stretched */}
                <div className={`relative group rounded-3xl overflow-hidden bg-white aspect-square flex items-center justify-center ring-1 ring-ink-900/[0.06] ${product?.imageFit === 'cover' || shownMedia?.type === 'video' ? '' : 'p-[4%]'}`}>
                  {shownMedia?.type === 'video' ? (
                    <NativeVideoPlayer src={shownMedia.url} poster={heroPoster} />
                  ) : shownMedia?.url ? (
                    // 🚀 تطبيق الإعدادات الخاصة بالعرض
                    <div className="w-full h-full relative overflow-hidden" style={imgStyle}>
                      <StableProductImage src={shownMedia.url} alt={productTitle} className={`${imgFit} bg-transparent p-0 w-full h-full`} square={product?.imageFit === 'cover' || hasManualFrame ? undefined : 'pad'} />
                    </div>
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-slate-50 text-slate-400 font-semibold">{isAR ? 'لا توجد صورة' : 'No media available'}</div>
                  )}
                  <button onClick={() => toggleWishlist(product)} className="absolute top-4 end-4 p-3 bg-white/90 backdrop-blur-md rounded-full shadow-md text-slate-300 hover:text-red-500 z-30">
                    <Heart size={24} className={isLiked ? 'text-red-500' : ''} fill={isLiked ? 'currentColor' : 'none'} />
                  </button>
                </div>
              </div>
            </div>

            <div className="p-6 lg:p-10 flex flex-col justify-center">
              <div className="flex items-center justify-between mb-4">
                <span className="bg-gold-50 text-gold-700 ring-1 ring-gold-200 px-4 py-1.5 rounded-full text-xs font-bold">{language === 'ar' ? ({ Games: 'ألعاب', Stationery: 'قرطاسية', BabyGear: 'مستلزمات وركوب', Gifts: 'هدايا', Offers: 'عروض' } as Record<string, string>)[String(product.category)] || product.category : product.category}</span>
                <button onClick={handleShare} className="text-slate-400 hover:text-slate-900 transition-colors bg-white border border-slate-100 shadow-sm p-2 rounded-full">
                  <Share2 size={16} />
                </button>
              </div>
              <h1 className="text-2xl sm:text-3xl lg:text-4xl font-black text-slate-900 leading-tight">{productTitle}</h1>
              <button type="button" onClick={handleTopStarClick} className="flex items-center gap-2 mt-4 rounded-lg text-start hover:opacity-90" data-testid="product-rating-summary" aria-label={aggregate.count > 0 ? (isAR ? `التقييم ${aggregate.avg.toFixed(1)} من 5 — ${aggregate.count} تقييم موثّق` : `Rated ${aggregate.avg.toFixed(1)} of 5 — ${aggregate.count} verified reviews`) : (isAR ? 'التقييمات' : 'Reviews')}>
                <StarsRow value={aggregate.avg} size={18} />
                {aggregate.count > 0 ? (
                  <span className="text-[14px] font-bold text-ink-700"><span className="tabular-nums">{aggregate.avg.toFixed(1)}</span> · {isAR ? `${aggregate.count} ${aggregate.count === 1 ? 'تقييم موثّق' : aggregate.count === 2 ? 'تقييمان موثّقان' : 'تقييمات موثّقة'}` : `${aggregate.count} verified`}</span>
                ) : (
                  <span className="text-[14px] font-semibold text-ink-500">{isAR ? 'لا تقييمات بعد' : 'No reviews yet'}</span>
                )}
              </button>
              
              <div className="mt-8" ref={buySectionRef} data-testid="product-buy-section">

                {/* 🚀 السحر في الأزرار والخلايا والألوان المدمجة */}
                {product.variants && product.variants.length > 0 && (
                  <div className="mb-6 animate-in fade-in slide-in-from-bottom-2 duration-500">
                    <h3 className="text-sm font-bold text-slate-700 mb-3 uppercase tracking-wider">
                      {isAR ? 'الخيارات المتاحة:' : 'Available Options:'}
                    </h3>
                    <div className="flex flex-wrap gap-3">
                      {product.variants.map((variant) => {
                        const isSelected = selectedVariant?.id === variant.id;
                        const isColor = variant.type === 'color';
                        const outOfStock = variant.stock <= 0;
                        const hasName = variant.label && variant.label.trim() !== '';

                        return (
                          <button
                            key={variant.id}
                            disabled={outOfStock}
                            onClick={() => { setSelectedVariant(variant); setQty(1); }}
                            className={`
                              relative flex items-center justify-center gap-2 rounded-xl font-bold text-sm transition-all overflow-hidden border-2
                              ${!hasName && isColor ? 'p-1.5 rounded-full' : 'px-4 py-2.5'}
                              ${isSelected ? 'border-slate-900 bg-slate-900 text-white shadow-md scale-[1.02]' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-400'}
                              ${outOfStock ? 'opacity-50 cursor-not-allowed border-slate-100 bg-slate-50' : 'cursor-pointer'}
                            `}
                            title={outOfStock ? tr('غير متوفر', 'Out of stock') : variant.label}
                          >
                            {/* 🚀 دائرة اللون، وإذا كانت مدمجة تظهر مقسومة نصفين! */}
                            {isColor && variant.colorCode && (
                              <span 
                                className={`rounded-full border border-black/10 shadow-inner ${!hasName ? 'w-8 h-8' : 'w-5 h-5'}`} 
                                style={{ 
                                  background: variant.colorCode2 
                                    ? `linear-gradient(135deg, ${variant.colorCode} 50%, ${variant.colorCode2} 50%)`
                                    : variant.colorCode 
                                }}
                              />
                            )}
                            
                            {/* إظهار الاسم فقط إذا كان موجوداً */}
                            {hasName && <span>{variant.label}</span>}
                            
                            {/* خط أحمر في حال نفاد المخزون */}
                            {outOfStock && (
                              <span className="absolute inset-0 flex items-center justify-center bg-white/40">
                                <span className="w-full h-px bg-red-400 absolute rotate-12" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2 mb-6" data-testid="product-price-block">
                  {/* السعر — a real discount only (an original price above THIS price, entered by the admin) */}
                  <span className={`font-heading text-4xl font-bold ${pdSale.onSale ? 'text-rose-700' : 'text-ink-900'}`} data-testid="product-price">{formatMoneyJOD(displayPrice)}</span>
                  {displayOriginalPrice && <span className="text-lg font-bold text-slate-400 line-through" data-testid="product-original-price">{formatMoneyJOD(displayOriginalPrice)}</span>}
                  {pdSale.onSale && (
                    <span className="inline-flex items-center gap-2 self-center">
                      <span className="rounded-full bg-rose-600 text-white text-[12px] font-bold px-2.5 py-1" data-testid="product-sale-badge">{language === 'ar' ? <>خصم <bdi dir="ltr">{pdSale.percent}%</bdi></> : `${pdSale.percent}% off`}</span>
                      <span className="rounded-full bg-rose-50 text-rose-700 ring-1 ring-rose-100 text-[12px] font-bold px-2.5 py-1 tabular-nums" data-testid="product-save">{language === 'ar' ? `وفّر ${formatJod(pdSale.save)} د.أ` : `Save ${formatJod(pdSale.save)} JOD`}</span>
                    </span>
                  )}
                </div>
                {/* the shared offers timer (one state for the whole site, same 12 h cycle): only under a REAL discount,
                    hidden while the dashboard switch is off; changes no price */}
                {pdSale.onSale && <ProductOfferTimer className="-mt-2 mb-6" />}
                <div className="flex flex-col sm:flex-row gap-4">
                  <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-2xl p-1.5 w-full sm:w-36 shadow-inner">
                    <button onClick={decQty} className="p-3 text-slate-600 hover:bg-white rounded-xl transition-all shadow-sm" disabled={qty <= 1}><Minus size={20} /></button>
                    <input value={qty} onChange={onChangeQty} className="w-10 text-center font-black text-slate-900 text-lg outline-none bg-transparent" />
                    <button onClick={incQty} className="p-3 text-slate-600 hover:bg-white rounded-xl transition-all shadow-sm" disabled={qty >= stock}><Plus size={20} /></button>
                  </div>
                  <Button onClick={() => isInStock ? addToCartWithQty(product, qty) : setShowNotifyModal(true)} className={`flex-1 flex items-center justify-center gap-2 py-4 sm:py-5 rounded-2xl text-lg font-bold transition-all shadow-lg ${isInStock ? 'bg-ink-900 text-white hover:bg-gold-500' : 'bg-paper-200 text-ink-400'}`}>
                    {isInStock ? <><ShoppingCart size={22} /> {tt('addToCart', 'أضف للسلة', 'Add to Cart')}</> : <><Bell size={22} /> {tt('notifyMe', 'أعلمني عند التوفر', 'Notify Me')}</>}
                  </Button>
                </div>
                {/* WhatsApp question about THIS product (opens WhatsApp only: no order, no cart or stock change) */}
                <a
                  data-testid="product-whatsapp"
                  href={`https://wa.me/${STORE_PHONE_INTL}?text=${encodeURIComponent([
                    'مرحباً مكتبة دير شرف 👋',
                    'أرغب بالاستفسار عن هذا المنتج:',
                    `*${productTitle}*`,
                    ...(selectedVariant?.label && selectedVariant.label !== '.' ? [`الخيار المحدد: ${selectedVariant.label}`] : []),
                    // the live site always links to the canonical domain; previews / local copies link to themselves
                    IS_LIVE ? `https://dairsharaf.com/#/product/${encodeURIComponent(String(product.id))}` : typeof window !== 'undefined' ? window.location.href : '',
                  ].filter(Boolean).join('\n'))}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-3 inline-flex w-full sm:w-auto self-start items-center justify-center gap-2 rounded-full border border-emerald-600/30 bg-emerald-50 px-5 py-2.5 text-[14px] font-bold text-emerald-800 hover:bg-emerald-100 transition"
                >
                  <MessageCircle size={17} /> {language === 'ar' ? 'استفسر عبر واتساب' : 'Ask on WhatsApp'}
                </a>
              </div>
              <div className="mt-8 grid grid-cols-1 sm:grid-cols-3 gap-3 border-t border-paper-300 pt-6">
                <div className="flex items-start gap-3 p-3 bg-paper-100 rounded-xl text-sm font-semibold text-ink-700" data-testid="pd-delivery-fee"><Truck size={20} className="text-gold-600 shrink-0" /> <span>{language === 'ar' ? 'توصيل لكل المحافظات' : 'Delivery across Jordan'}<span className="block mt-0.5 text-[12px] font-medium text-ink-500">{deliveryFeeLine(language === 'ar')}</span></span></div>
                <div className="flex items-center gap-3 p-3 bg-paper-100 rounded-xl text-sm font-semibold text-ink-700"><Shield size={20} className="text-gold-600" /> {language === 'ar' ? 'الدفع عند الاستلام أو CliQ' : 'Cash on delivery or CliQ'}</div>
                <div className="flex items-center gap-3 p-3 bg-paper-100 rounded-xl text-sm font-semibold text-ink-700"><RefreshCw size={20} className="text-gold-600" /> {language === 'ar' ? 'استبدال العطل المصنعي خلال 24 ساعة' : 'Factory defects: 24h exchange'}</div>
              </div>
            </div>
          </div>
        </div>

        <div ref={tabsRef} className="bg-white rounded-3xl p-6 lg:p-10 border border-slate-100 shadow-sm mb-12 scroll-mt-24">
          <div className="flex gap-8 border-b border-slate-100 mb-8 overflow-x-auto scrollbar-hide">
            <button onClick={() => setActiveTab('desc')} className={`pb-4 font-extrabold text-lg relative transition-all whitespace-nowrap ${activeTab === 'desc' ? 'text-slate-900' : 'text-slate-400 hover:text-slate-600'}`}>{tt('descAndDetails', 'الوصف والتفاصيل', 'Description & Details')}{activeTab === 'desc' && <div className="absolute bottom-0 left-0 w-full h-1 bg-yellow-400 rounded-t-full" />}</button>
            <button onClick={() => setActiveTab('reviews')} className={`pb-4 font-extrabold text-lg relative transition-all whitespace-nowrap ${activeTab === 'reviews' ? 'text-slate-900' : 'text-slate-400 hover:text-slate-600'}`}>{tt('reviews', 'التقييمات', 'Reviews')} ({aggregate.count}){activeTab === 'reviews' && <div className="absolute bottom-0 left-0 w-full h-1 bg-yellow-400 rounded-t-full" />}</button>
          </div>

          <div className="min-h-[250px] animate-in fade-in duration-300">
            {activeTab === 'desc' ? (
              <div className="max-w-4xl">{renderRichText(displayDesc)}</div>
            ) : (
              <React.Suspense fallback={<div className="py-10 text-center text-ink-400 font-bold">{isAR ? 'جارٍ تحميل التقييمات…' : 'Loading reviews…'}</div>}>
                <ProductReviews productId={product.id} viewer={viewer} isAdmin={isAdmin} reviews={reviews} loading={reviewsLoading} onChanged={refreshReviews} showToast={showToast as any} isAR={isAR} />
              </React.Suspense>
            )}
          </div>
        </div>

        {relatedProducts.length > 0 && (
          <div className="mb-12">
            <h2 className="font-heading text-2xl font-bold mb-1 text-ink-900 flex items-center gap-2"><span className="w-1.5 h-6 bg-gold-400 rounded-full inline-block"></span>{language === 'ar' ? 'قد يعجبك أيضًا' : 'You may also like'}</h2>
            <p className="text-sm text-ink-500 mb-6">{language === 'ar' ? 'منتجات متوفرة من نفس القسم والاهتمامات' : 'In-stock products from the same department and interests'}</p>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-5" data-testid="similar-products">
              {relatedProducts.map((p) => (
                <ProductCard key={p.id} product={p} onAddToCart={addToCart} onToggleWishlist={toggleWishlist} onQuickView={openQuickView} isLiked={wishlist.has(p.id)} />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* phones / tablets: price + «أضف للسلة» always on screen (the main button sits below the photo); the cookie bar
          and the assistant button move ABOVE this bar (index.css), so nothing covers the price or the button. Gone while the
          cart drawer is open (its own checkout button sits at the bottom) and below every dialog layer (z-[45]) */}
      {!isCartOpen && !showNotifyModal && <MobileBuyBar
        away={buySectionOnScreen}
        price={formatMoneyJOD(displayPrice)}
        originalPrice={displayOriginalPrice ? formatMoneyJOD(displayOriginalPrice) : ''}
        onSale={!!pdSale.onSale}
        inStock={isInStock}
        isAR={isAR}
        onAdd={() => (isInStock ? addToCartWithQty(product, qty) : setShowNotifyModal(true))}
      />}
    </div>
  );
};

const MobileBuyBar = ({ price, originalPrice, onSale, inStock, isAR, onAdd, away = false }: { price: string; originalPrice: string; onSale: boolean; inStock: boolean; isAR: boolean; onAdd: () => void; away?: boolean }) => {
  useEffect(() => {
    if (away) return undefined;
    const h = document.documentElement;
    h.setAttribute('data-product-bar', '');
    return () => h.removeAttribute('data-product-bar');
  }, [away]);
  return (
    <div data-testid="product-buy-bar" data-away={away ? '1' : '0'} aria-hidden={away || undefined} inert={away} className={`lg:hidden fixed inset-x-0 bottom-0 z-[45] transition-[transform,opacity] duration-200 ${away ? 'translate-y-full opacity-0 pointer-events-none' : 'translate-y-0 opacity-100'} bg-white/95 backdrop-blur border-t border-slate-200 shadow-[0_-6px_20px_rgba(15,23,42,0.08)] px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]`}>
      <div className="mx-auto flex max-w-xl items-center gap-3">
        <div className="min-w-0 shrink-0">
          <div data-testid="product-buy-bar-price" className={`font-heading text-[22px] font-bold leading-tight tabular-nums ${onSale ? 'text-rose-700' : 'text-ink-900'}`}>{price}</div>
          {originalPrice && <div className="text-[12px] font-bold text-slate-400 line-through tabular-nums">{originalPrice}</div>}
        </div>
        <button
          type="button" onClick={onAdd} data-testid="product-buy-bar-add"
          className={`flex-1 h-12 rounded-2xl text-[16px] font-bold flex items-center justify-center gap-2 transition ${inStock ? 'bg-ink-900 text-white active:bg-gold-500' : 'bg-paper-200 text-ink-500'}`}
        >
          {inStock ? (isAR ? 'أضف للسلة' : 'Add to cart') : (isAR ? 'أعلمني عند التوفر' : 'Notify me')}
        </button>
      </div>
    </div>
  );
};

export default ProductDetails;