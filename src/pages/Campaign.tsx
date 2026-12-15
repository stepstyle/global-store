// The campaign page (#/campaign): ONLY the products of the current ad (src/config/campaign.ts), in the ad's order, as
// normal product cards (live name, photo, price, stock; "add to cart" on the card). A landing page for the ad that
// shows exactly what the visitor saw — no search needed. No invented countdowns or "few left" claims.
import React, { useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Gift, Truck, Wallet, ArrowLeft, ArrowRight } from 'lucide-react';
import { useCart } from '../App';
import SEO from '../components/SEO';
import OfferTimerBanner from '../components/OfferTimerBanner';
import ProductCard from '../components/ProductCard';
import { ProductSkeletonGrid } from '../components/Skeleton';
import { CAMPAIGN, campaignProducts } from '../config/campaign';

const Campaign: React.FC = () => {
  const { products, addToCart, toggleWishlist, wishlist, openQuickView, language } = useCart() as any;
  const isRtl = (language ?? 'ar') === 'ar';
  const L = useCallback((ar: string, en: string) => (isRtl ? ar : en), [isRtl]);
  const items = useMemo(() => campaignProducts(Array.isArray(products) ? products : []), [products]);
  // the catalogue arrives a moment after the page (it is never empty once loaded): until then, placeholders — never
  // "not available" for a visitor who just tapped the ad
  const catalogueLoaded = Array.isArray(products) && products.length > 0;

  return (
    <div className="bg-paper min-h-screen" data-testid="campaign-page">
      <SEO title={L(CAMPAIGN.titleAr, CAMPAIGN.titleEn)} description={L(CAMPAIGN.subtitleAr, CAMPAIGN.subtitleEn)} type="website" />
      <section className="relative overflow-hidden bg-ink-900 text-white">
        <div className="absolute inset-0 bg-ink-glow" aria-hidden />
        <div className="ds-container relative py-5 sm:py-10">
          <h1 className="font-heading font-bold text-[24px] sm:text-[40px] leading-tight flex items-center gap-2">
            <Gift size={26} className="text-gold-300 shrink-0" /> {L(CAMPAIGN.titleAr, CAMPAIGN.titleEn)}
          </h1>
          <p className="mt-1.5 text-[14px] sm:text-[16px] text-ink-100/85 max-w-2xl leading-7">{L(CAMPAIGN.subtitleAr, CAMPAIGN.subtitleEn)}</p>
          <div className="mt-3 flex flex-wrap gap-2 text-[12.5px] font-bold">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 ring-1 ring-white/15 px-3 py-1.5"><Truck size={14} /> {L('توصيل لكل المحافظات', 'Delivery across Jordan')}</span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 ring-1 ring-white/15 px-3 py-1.5"><Wallet size={14} /> {L('الدفع عند الاستلام', 'Cash on delivery')}</span>
          </div>
          <OfferTimerBanner tone="dark" className="mt-3 max-w-2xl" />
        </div>
      </section>

      <div className="ds-container py-5 sm:py-10">
        {!catalogueLoaded ? (
          <ProductSkeletonGrid count={6} />
        ) : items.length ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-5" data-testid="campaign-grid">
            {items.map((p: any, i: number) => (
              <ProductCard key={p.id} product={p} onAddToCart={addToCart} onToggleWishlist={toggleWishlist} onQuickView={openQuickView} isLiked={wishlist.has(p.id)} priority={i < 4} />
            ))}
          </div>
        ) : (
          <div className="text-center py-16 text-ink-500 font-bold" data-testid="campaign-empty">{L('منتجات الإعلان غير متوفرة حاليًا.', 'The advertised products are not available right now.')}</div>
        )}
        <div className="mt-8 text-center">
          <Link to="/shop" className="ds-btn-gold inline-flex">{L('تصفّح كل المنتجات', 'Browse all products')} {isRtl ? <ArrowLeft size={18} /> : <ArrowRight size={18} />}</Link>
        </div>
      </div>
    </div>
  );
};

export default Campaign;
