// src/components/ProductCard.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ReactRouterDOM from 'react-router-dom';
import { Star, ShoppingCart, Heart, Eye, Minus, Plus, PlaySquare, Palette, ChevronLeft, ChevronRight } from 'lucide-react';
import { Product } from '../types';
import { useCart } from '../App';
import LazyImage from './LazyImage';
import { availableStock, displayPrice, saleInfo, hasPriceRange, formatJod } from '../services/priceDisplay';

const { Link, useNavigate } = ReactRouterDOM as any;

interface ProductCardProps {
  product: Product;
  onAddToCart: ((product: Product) => void) | ((product: Product, qty: number) => void);
  onToggleWishlist: (product: Product) => void;
  onQuickView?: (product: Product) => void;
  isLiked: boolean;
  priority?: boolean;
  disableLift?: boolean;
}

// 🧮 دالة مساعدة لحساب التقييمات
const resolveRating = (p: Product) => {
  const anyP = p as any;
  const avgRaw = anyP.ratingAvg ?? anyP.avgRating ?? p.rating ?? 0;
  const countRaw = anyP.ratingCount ?? anyP.reviewCount ?? p.reviews ?? 0;
  const avg = Number(avgRaw);
  const count = Number(countRaw);
  return {
    avg: Number.isFinite(avg) ? Math.max(0, Math.min(5, avg)) : 0,
    count: Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0,
  };
};

// ⭐ دالة رسم النجوم
const renderStars = (avg: number) => {
  const full = Math.floor(avg);
  const hasHalf = avg - full >= 0.5;
  return (
    <div className="flex items-center gap-0.5 text-yellow-400 drop-shadow-sm" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => {
        const isFull = i < full;
        const isHalf = i === full && hasHalf;
        return (
          <Star
            key={i}
            size={12}
            className={isFull || isHalf ? 'text-yellow-400' : 'text-slate-200'}
            fill={isFull ? 'currentColor' : isHalf ? 'currentColor' : 'none'}
            style={isHalf ? { opacity: 0.6 } : undefined}
          />
        );
      })}
    </div>
  );
};

const normalizeImg = (raw: any) => {
  if (!raw) return '';
  const s = String(raw).trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || s.startsWith('data:') || s.startsWith('blob:')) return s;
  if (s.startsWith('/')) return s;
  return `/${s.replace(/^\.?\//, '')}`;
};

const clampInt = (v: any, min: number, max: number) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.floor(n)));
};

// the photos a card can swipe through (the first = the main photo), at most MAX_SLIDES, no duplicates
const MAX_SLIDES = 5;
const resolveGallery = (p: Product): string[] => {
  const anyP = p as any;
  const list = [...(Array.isArray(anyP.images) ? anyP.images : []), anyP.image, p.image].map(normalizeImg).filter(Boolean);
  return [...new Set(list)].slice(0, MAX_SLIDES);
};

// card photo sizes = the PHOTO's width (~88 % of the card): ~44 % of a phone screen (2 columns), ~25 % of a tablet
// (3 columns), ~250 px on a computer. The browser picks the copy for the screen's pixel density: a 390 px phone at 3x
// -> the 640 px copy (sharp), a computer -> the 300 px copy (no larger file than its photo needs)
const CARD_WIDTHS = [240, 300, 360, 480, 640, 800];
const CARD_SIZES = '(min-width: 1024px) 250px, (min-width: 768px) 25vw, 44vw';

/** the dashboard's manual zoom / position for this product (anything but the default 100 % / centre) */
export const manualFrame = (p: Product): React.CSSProperties | null => {
  const pos = (p as any).imagePosition;
  if (!pos) return null;
  const zoom = Number(pos.zoom ?? 1), x = Number(pos.x ?? 50), y = Number(pos.y ?? 50);
  if (zoom === 1 && x === 50 && y === 50) return null;
  return { objectPosition: `${x}% ${y}%`, transform: `scale(${zoom || 1})`, transformOrigin: 'center' };
};

/**
 * The card's photo stage: a white square, the product centred with an even margin so it fills ~88 % of it, never cut
 * (object-contain; the resized copy only trims the photo's EMPTY white margin, then pads it back to a square).
 * A product framed by hand in the dashboard (zoom / position) keeps exactly that framing on its own copy.
 * Several photos -> a swipe (native scroll-snap, no library) with small dots; arrows on a computer (hover).
 * Downloads: only the FIRST photo comes with the page. A mouse pointing at the card fetches the 2nd photo only; a
 * touch, a swipe or an arrow fetches the rest — a list of 30 cards costs no extra photo.
 */
const CardGallery: React.FC<{
  images: string[];
  alt: string;
  priority: boolean;
  square: 'pad' | 'fill' | undefined;
  frame: React.CSSProperties | null;
  dimmed: boolean;
  L: (ar: string, en: string) => string;
}> = ({ images, alt, priority, square, frame, dimmed, L }) => {
  // how many photos may be downloaded: 1 (page load) -> 2 (mouse over) -> all (touch / swipe / arrow)
  const [ready, setReady] = useState(1);
  const [index, setIndex] = useState(0);
  const scroller = useRef<HTMLDivElement | null>(null);
  const raf = useRef(0);
  const many = images.length > 1;
  const armAll = useCallback(() => setReady(MAX_SLIDES), []);
  const onPointerEnter = useCallback((e: React.PointerEvent) => setReady((n) => Math.max(n, e.pointerType === 'mouse' ? 2 : MAX_SLIDES)), []);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const onScroll = useCallback(() => {
    setReady(MAX_SLIDES);
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const el = scroller.current;
      if (!el || !el.clientWidth) return;
      setIndex(Math.min(images.length - 1, Math.round(Math.abs(el.scrollLeft) / el.clientWidth)));
    });
  }, [images.length]);

  const step = useCallback((dir: 1 | -1) => (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    setReady(MAX_SLIDES);
    const el = scroller.current;
    if (!el) return;
    const next = (index + dir + images.length) % images.length;
    const rtl = getComputedStyle(el).direction === 'rtl';
    el.scrollTo({ left: (rtl ? -1 : 1) * next * el.clientWidth, behavior: 'smooth' });
  }, [index, images.length]);

  // several photos: a little more room at the bottom for the dots (they never sit on the photo's own caption)
  const pad = square === 'fill' ? '' : many ? 'px-[6%] pt-[4%] pb-[9%]' : 'p-[6%]';
  const photo = (src: string, i: number) => (
    // the manual frame is applied exactly as before (on the photo's wrapper, like the old card did)
    <div className="w-full h-full" style={frame || undefined}>
      <LazyImage
        src={src}
        alt={i === 0 ? alt : `${alt} (${i + 1})`}
        containerClassName="w-full h-full"
        className={`w-full h-full pointer-events-none ${square === 'fill' ? 'object-cover' : 'object-contain'} ${i === 0 && !frame ? 'transition-transform duration-700 ease-out [@media(hover:hover)]:group-hover:scale-[1.03]' : ''} ${dimmed ? 'opacity-60' : ''}`}
        loading={i === 0 && priority ? 'eager' : 'lazy'}
        eager={i > 0}
        fetchPriority={i === 0 && priority ? 'high' : i === 0 ? 'auto' : 'low'}
        cloudinarySize={480}
        responsiveWidths={CARD_WIDTHS}
        sizes={CARD_SIZES}
        square={square}
        placeholderClassName={i === 0 ? 'img-shimmer' : 'bg-white'}
        aspectRatioHint="1 / 1"
      />
    </div>
  );

  if (!images.length) {
    return (
      <div className="aspect-square w-full flex items-center justify-center text-ink-300 text-sm font-bold">{L('لا توجد صورة', 'No Image')}</div>
    );
  }
  if (!many) return <div className={`relative aspect-square w-full overflow-hidden ${pad}`}>{photo(images[0], 0)}</div>;

  return (
    <div className="relative aspect-square w-full" onPointerEnter={onPointerEnter} onTouchStart={armAll} onFocus={armAll}>
      <div
        ref={scroller}
        onScroll={onScroll}
        className="flex h-full w-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-testid="card-gallery"
      >
        {images.map((src, i) => (
          <div key={src} className={`relative h-full w-full shrink-0 snap-center snap-always overflow-hidden ${pad}`} data-slide={i}>
            {i < ready ? photo(src, i) : null}
          </div>
        ))}
      </div>
      {/* which photo: small dots, out of the product's way */}
      <div className="pointer-events-none absolute inset-x-0 bottom-[2.5%] flex justify-center gap-1" aria-hidden="true" data-testid="card-dots">
        {images.map((src, i) => (
          <span key={src} className={`h-1.5 rounded-full transition-all duration-300 ${i === index ? 'w-3.5 bg-ink-900/70' : 'w-1.5 bg-ink-900/20'}`} data-active={i === index ? '1' : undefined} />
        ))}
      </div>
      {/* computer: arrows on hover (a phone swipes) */}
      <button type="button" onClick={step(-1)} aria-label={L('الصورة السابقة', 'Previous photo')} className="hidden [@media(hover:hover)]:group-hover:flex absolute top-1/2 -translate-y-1/2 start-1.5 z-10 w-7 h-7 items-center justify-center rounded-full bg-white/90 text-ink-700 ring-1 ring-ink-900/10 shadow-sm hover:text-ink-900">
        <ChevronRight size={16} strokeWidth={2.4} className="ltr:rotate-180" />
      </button>
      <button type="button" onClick={step(1)} aria-label={L('الصورة التالية', 'Next photo')} className="hidden [@media(hover:hover)]:group-hover:flex absolute top-1/2 -translate-y-1/2 end-1.5 z-10 w-7 h-7 items-center justify-center rounded-full bg-white/90 text-ink-700 ring-1 ring-ink-900/10 shadow-sm hover:text-ink-900">
        <ChevronLeft size={16} strokeWidth={2.4} className="ltr:rotate-180" />
      </button>
    </div>
  );
};

const ProductCard: React.FC<ProductCardProps> = ({
  product,
  onAddToCart,
  onToggleWishlist,
  onQuickView,
  isLiked,
  priority = false,
  disableLift = false,
}) => {
  const { t, getProductTitle, language } = useCart();
  const navigate = useNavigate();
  
  // 🌍 دالة مساعدة لتبسيط الترجمة
  const L = useCallback((ar: string, en: string) => (language === 'ar' ? ar : en), [language]);

  const rating = useMemo(() => resolveRating(product), [product]);
  const gallery = useMemo(() => resolveGallery(product), [product]);
  const productTitle = useMemo(() => getProductTitle(product), [getProductTitle, product]);
  const productLink = useMemo(() => `/product/${product.id}`, [product.id]);
  // what can really be bought: the variants' stock for a variant product (the product-level number can be stale)
  const stock = useMemo(() => availableStock(product as any), [product]);
  // the price shown = the cheapest in-stock variant (or the product price); a sale only with a REAL higher original price
  const shown = useMemo(() => displayPrice(product as any), [product]);
  const sale = useMemo(() => saleInfo(shown.price, shown.originalPrice), [shown]);
  const fromPrice = useMemo(() => hasPriceRange(product as any), [product]);
  const isInStock = stock > 0;

  const badge = useMemo(() => {
    if (sale.onSale) return t('sale');
    if ((product as any).isNew) return t('new');
    return '';
  }, [product, t, sale]);

  const categoryLabel = useMemo(() => String(product.category ?? '').trim(), [product.category]);

  const [qty, setQty] = useState<number>(1);
  useEffect(() => {
    const max = stock > 0 ? stock : 1;
    setQty((q) => clampInt(q, 1, max));
  }, [product.id, stock]);

  const incQty = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    if (!isInStock) return;
    setQty((q) => clampInt(q + 1, 1, stock));
  }, [isInStock, stock]);

  const decQty = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    if (!isInStock) return;
    setQty((q) => clampInt(q - 1, 1, stock));
  }, [isInStock, stock]);

  const onChangeQty = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const max = stock > 0 ? stock : 1;
    setQty(clampInt(raw, 1, max));
  }, [stock]);

  const onClickWishlist = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    onToggleWishlist(product);
  }, [onToggleWishlist, product]);

  const onClickQuickView = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    onQuickView?.(product);
  }, [onQuickView, product]);

  const onClickReviews = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    navigate(`${productLink}?tab=reviews`);
  }, [navigate, productLink]);

  // 🚀 منع الإضافة المباشرة إذا كان المنتج له خيارات متعددة لتوجيه الزبون لصفحة المنتج
  const hasVariants = product.variants && product.variants.length > 0;

  const onClickCart = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    
    if (!isInStock) return;

    if (hasVariants) {
      // توجيه لصفحة المنتج لاختيار اللون/الحجم
      navigate(productLink);
      return;
    }

    const safeQty = clampInt(qty, 1, stock);
    const fnAny = onAddToCart as any;
    if (typeof fnAny === 'function') {
      try {
        if (fnAny.length >= 2) {
          fnAny(product, safeQty);
          return;
        }
      } catch {}
    }
    for (let i = 0; i < safeQty; i++) (onAddToCart as (p: Product) => void)(product);
  }, [isInStock, onAddToCart, product, qty, stock, hasVariants, navigate, productLink]);

  // the product photo on a SQUARE white stage. 'pad' = the photo's empty white margin trimmed and the product centred
  // (every card frames its product the same way, never cut, never stretched); 'cover' products keep their crop.
  // A product framed by hand in the dashboard (zoom / position) keeps that framing and its own untrimmed photo.
  const frame = useMemo(() => manualFrame(product), [product]);
  const square: 'pad' | 'fill' | undefined = product.imageFit === 'cover' ? 'fill' : frame ? undefined : 'pad';

  const CATEGORY_AR: Record<string, string> = { Games: 'ألعاب', Stationery: 'قرطاسية', BabyGear: 'مستلزمات وركوب', Gifts: 'هدايا', Offers: 'عروض' };
  const categoryText = language === 'ar' ? CATEGORY_AR[categoryLabel] || categoryLabel : categoryLabel;
  const discountPct = sale.onSale ? sale.percent : 0;

  return (
    <div
      className={[
        'group relative flex flex-col h-full bg-white rounded-2xl',
        'ring-1 ring-ink-900/[0.07] shadow-[0_1px_3px_rgba(38,63,95,0.06)]',
        'transition-shadow duration-300 hover:shadow-lift hover:ring-gold-300/60',
        disableLift ? 'overflow-visible' : 'overflow-hidden',
      ].join(' ')}
      data-product-id={product.id}
    >
      {/* the card's top strip: discount / video / sold-out on one side, the wishlist on the other — ABOVE the photo,
          so they never cover the product or the writing printed on its photo */}
      <div className="flex h-9 sm:h-10 items-center justify-between gap-1.5 ps-2 pe-1.5 sm:ps-2.5 sm:pe-2" data-testid="card-top">
        <div className="flex min-w-0 items-center gap-1">
          {!isInStock ? (
            <span className="rounded-full bg-ink-900 text-white text-[10.5px] sm:text-[11px] font-bold leading-none px-2 py-1" data-testid="card-soldout">{L('نفدت الكمية', 'Sold out')}</span>
          ) : null}
          {discountPct > 0 ? (
            <span className="rounded-full bg-rose-600 text-white text-[10.5px] sm:text-[11px] font-bold leading-none px-2 py-1" data-testid="card-sale-badge">{language === 'ar' ? <>خصم <bdi dir="ltr">{discountPct}%</bdi></> : `${discountPct}% off`}</span>
          ) : badge && isInStock ? (
            <span className="rounded-full bg-ink-900 text-gold-200 text-[10.5px] sm:text-[11px] font-bold leading-none px-2 py-1">{badge}</span>
          ) : null}
          {product.videoUrl && (
            <span className="inline-flex items-center gap-1 rounded-full bg-royal-50 text-royal-700 text-[10px] font-bold leading-none px-1.5 py-1" aria-label={L('فيديو', 'Video')}>
              <PlaySquare size={11} /> <span className="hidden sm:inline">{L('فيديو', 'Video')}</span>
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onQuickView && (
            <button
              onClick={onClickQuickView}
              className="hidden sm:flex w-8 h-8 rounded-full items-center justify-center text-ink-400 hover:text-ink-900 hover:bg-paper-100 opacity-0 group-hover:opacity-100 transition-opacity duration-300"
              aria-label={L('عرض سريع', 'Quick view')}
              type="button"
            >
              <Eye size={16} strokeWidth={2.2} />
            </button>
          )}
          <button
            onClick={onClickWishlist}
            className={`relative w-8 h-8 rounded-full flex items-center justify-center transition-colors duration-300 after:absolute after:-inset-1.5 after:content-[''] ${isLiked ? 'bg-ink-900 text-gold-300' : 'text-ink-400 hover:text-ink-900 hover:bg-paper-100'}`}
            aria-label={isLiked ? L('إزالة من المفضلة', 'Remove from wishlist') : L('إضافة للمفضلة', 'Add to wishlist')}
            type="button"
            data-testid="card-wishlist"
          >
            <Heart size={17} fill={isLiked ? 'currentColor' : 'none'} strokeWidth={2.2} />
          </button>
        </div>
      </div>

      {/* the product, as large as the card allows: a white square, edge to edge, nothing on top of it */}
      <Link to={productLink} className="block relative overflow-hidden bg-white" aria-label={productTitle} data-testid="card-media">
        <CardGallery
          images={gallery}
          alt={productTitle}
          priority={priority}
          square={square}
          frame={frame}
          dimmed={!isInStock}
          L={L}
        />
      </Link>

      {/* details: compact — the photo is the hero of the card */}
      <div className="flex flex-col flex-1 border-t border-ink-900/[0.05] px-2.5 sm:px-4 pt-2 sm:pt-3 pb-2.5 sm:pb-4">
        <div className={`${rating.count > 0 ? 'flex' : 'hidden sm:flex'} items-center justify-between gap-2 mb-1`}>
          <span className="hidden sm:inline text-[11px] font-semibold text-gold-600 truncate" title={categoryLabel}>{categoryText}</span>
          {rating.count > 0 && (
            <button type="button" onClick={onClickReviews} className="flex items-center gap-1 text-[11px] font-semibold text-ink-400 hover:text-ink-900" aria-label={L(`التقييم ${rating.avg.toFixed(1)} من 5 — ${rating.count} تقييم موثّق`, `Rated ${rating.avg.toFixed(1)} of 5 — ${rating.count} verified reviews`)} data-testid="card-rating">
              <Star size={12} className="text-gold-400" fill="currentColor" />
              <span className="tabular-nums">{rating.avg.toFixed(1)}</span>
              <span className="tabular-nums text-ink-300">({rating.count})</span>
            </button>
          )}
        </div>

        <Link to={productLink} className="block mb-1.5">
          <h3 className="font-heading font-semibold text-ink-900 text-[13px] sm:text-[15px] leading-snug line-clamp-2 min-h-[2.75em] group-hover:text-royal-700 transition-colors">{productTitle}</h3>
        </Link>

        {hasVariants && (
          <div className="mb-1.5 inline-flex items-center gap-1 text-[10.5px] sm:text-[11px] font-semibold text-royal-600">
            <Palette size={12} /> {L('ألوان أو مقاسات متعددة', 'Several options')}
          </div>
        )}

        <div className="mt-auto">
          <div className="flex items-end justify-between gap-1.5">
            <div className="flex min-w-0 flex-col leading-none">
              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                <span className={`font-heading font-bold text-[17px] sm:text-[20px] tabular-nums ${sale.onSale ? 'text-rose-700' : 'text-ink-900'}`} data-testid="card-price">
                  {fromPrice && <span className="text-[10.5px] font-semibold text-ink-400 me-1">{L('من', 'from')}</span>}
                  {formatJod(shown.price ?? product.price)}
                  <span className="text-[10.5px] sm:text-[11px] font-semibold text-gold-600 ms-0.5">{L('د.أ', 'JOD')}</span>
                </span>
                {sale.onSale && (
                  <span className="text-[11px] sm:text-[12px] text-ink-300 font-semibold line-through tabular-nums" data-testid="card-original-price">{formatJod(sale.original)} {L('د.أ', 'JOD')}</span>
                )}
              </div>
              {sale.onSale && (
                <span className="mt-1 inline-flex w-fit rounded-full bg-rose-50 text-rose-700 ring-1 ring-rose-100 px-1.5 py-0.5 text-[10px] sm:text-[10.5px] font-bold tabular-nums" data-testid="card-save">{L(`وفّر ${formatJod(sale.save)} د.أ`, `Save ${formatJod(sale.save)} JOD`)}</span>
              )}
            </div>

            <button
              onClick={onClickCart}
              disabled={!isInStock}
              className={`shrink-0 inline-flex items-center justify-center gap-1.5 h-9 sm:h-10 rounded-full text-[12.5px] sm:text-[13px] font-bold transition-all duration-300 active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed ${hasVariants ? 'px-3 bg-paper-200 text-ink-900 hover:bg-gold-100' : 'w-9 sm:w-auto sm:px-4 bg-ink-900 text-white hover:bg-gold-500'}`}
              aria-label={isInStock ? (hasVariants ? L('اختر', 'Select') : L('أضف للسلة', 'Add to cart')) : L('غير متوفر', 'Out of stock')}
              type="button"
            >
              {hasVariants ? (
                <span>{L('اختر', 'Choose')}</span>
              ) : (
                <>
                  <ShoppingCart size={16} strokeWidth={2.2} />
                  <span className="hidden sm:inline">{L('أضف', 'Add')}</span>
                </>
              )}
            </button>
          </div>

          {/* the quantity: kept on every screen (a slimmer row on phones) + the honest stock line */}
          {!hasVariants && isInStock && (
            <div className="mt-2 sm:mt-3 flex items-center justify-between gap-1.5" data-testid="card-qty">
              <div className="flex items-center rounded-full bg-paper-100 ring-1 ring-ink-900/[0.06] p-0.5">
                <button type="button" onClick={decQty} disabled={qty <= 1} className="w-6 h-6 sm:w-7 sm:h-7 rounded-full flex items-center justify-center text-ink-500 hover:bg-white disabled:opacity-30" aria-label={L('تقليل الكمية', 'Decrease quantity')}>
                  <Minus size={12} strokeWidth={2.6} />
                </button>
                <input value={String(qty)} onChange={onChangeQty} inputMode="numeric" pattern="[0-9]*" className="w-6 sm:w-7 text-center bg-transparent text-[12.5px] sm:text-[13px] font-bold tabular-nums focus:outline-none text-ink-900 !border-0 !shadow-none" aria-label={L('الكمية', 'Quantity')} />
                <button type="button" onClick={incQty} disabled={qty >= stock} className="w-6 h-6 sm:w-7 sm:h-7 rounded-full flex items-center justify-center text-ink-500 hover:bg-white disabled:opacity-30" aria-label={L('زيادة الكمية', 'Increase quantity')}>
                  <Plus size={12} strokeWidth={2.6} />
                </button>
              </div>
              <span className="truncate text-[10.5px] sm:text-[11px] font-semibold text-emerald-700">{stock <= 5 ? L(`باقي ${stock} فقط`, `Only ${stock} left`) : L('متوفر', 'In stock')}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ProductCard;