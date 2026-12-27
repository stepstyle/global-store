// The offer timer on the PRODUCT page (under the price of a discounted product, above add-to-cart).
// Same shared state as every other strip (OfferTimerBanner.useOfferTimer: one read + one live listener for the whole
// site, the same 12-hour cycle for every visitor, hidden while the dashboard switch is off). It changes no price.
// Look chosen by the owner (2026-12-27): the compact row (low height, the buy button stays high) with the store's
// navy digit tiles, white digits and a gold clock, on a very light rose background.
import React, { useEffect, useState } from 'react';
import { AlarmClock } from 'lucide-react';
import { useCart } from '../App';
import { useOfferTimer } from './OfferTimerBanner';
import { cycleInfo, CYCLE_HOURS } from '../services/offerTimer';
import { trustedNow } from '../services/trustedClock';

const p2 = (n: number) => String(n).padStart(2, '0');

/** one digit group; the key makes ONLY the group that changed play the short slide-in */
const Digits: React.FC<{ v: string; className: string }> = ({ v, className }) => (
  <span className={`block overflow-hidden ${className}`}><span key={v} className="pot-tick">{v}</span></span>
);

const ProductOfferTimer: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { language } = useCart() as any;
  const isAR = language !== 'en';
  const timer = useOfferTimer();
  const [now, setNow] = useState(() => trustedNow());
  useEffect(() => {
    if (!timer.enabled) return undefined;
    setNow(trustedNow());
    const id = window.setInterval(() => setNow(trustedNow()), 1000);
    return () => window.clearInterval(id);
  }, [timer.enabled]);
  if (!timer.enabled || timer.startedAtMs === null) return null;

  const s = Math.max(0, Math.ceil(cycleInfo(timer.startedAtMs, now).leftMs / 1000));
  const hh = p2(Math.floor(s / 3600)), mm = p2(Math.floor((s % 3600) / 60)), ss = p2(s % 60);
  const left = `${hh}:${mm}:${ss}`;
  const title = isAR ? 'الوقت المتبقي للدورة الحالية' : 'Time left in the current cycle';
  const note = isAR
    ? `يتجدد المؤقت تلقائيًا كل ${CYCLE_HOURS} ساعة، ولا يعني انتهاء الخصومات.`
    : `Renews automatically every ${CYCLE_HOURS} hours; it does not mean the discounts end.`;
  const units: Array<[string, string]> = [
    [hh, isAR ? 'ساعة' : 'Hrs'],
    [mm, isAR ? 'دقيقة' : 'Min'],
    [ss, isAR ? 'ثانية' : 'Sec'],
  ];

  return (
    <div
      role="timer"
      aria-live="off"
      aria-label={`${title}: ${left}. ${note}`}
      data-testid="offer-timer"
      data-left={left}
      className={`relative overflow-hidden rounded-2xl bg-gradient-to-l from-rose-50 via-rose-50/60 to-white ring-1 ring-rose-100 shadow-[0_6px_18px_-12px_rgba(38,63,95,0.35)] ps-4 pe-3 py-2.5 ${className}`}
    >
      <span className="absolute inset-y-0 start-0 w-1 bg-gradient-to-b from-gold-300 to-gold-500" aria-hidden="true" />
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="grid h-7 w-7 sm:h-8 sm:w-8 shrink-0 place-items-center rounded-full bg-gold-50 ring-1 ring-gold-200" aria-hidden="true">
          <AlarmClock size={16} strokeWidth={2.2} className="text-gold-500" />
        </span>
        <div className="min-w-[7rem] flex-1 text-[13.5px] sm:text-[14.5px] font-bold text-ink-900 leading-tight">{title}</div>
        <span dir="ltr" className="flex shrink-0 items-start gap-0.5" data-testid="offer-timer-left">
          {units.map(([v, l], i) => (
            <React.Fragment key={l}>
              {i > 0 && <span className="pt-0.5 sm:pt-1 text-[14px] sm:text-[17px] font-bold text-ink-300" aria-hidden="true">:</span>}
              <span className="flex flex-col items-center">
                <Digits v={v} className="min-w-[2rem] sm:min-w-[2.6rem] rounded-lg bg-ink-900 bg-gradient-to-b from-ink-800 to-ink-950 px-1 py-1 sm:py-1.5 text-center font-heading text-[16px] sm:text-[21px] font-extrabold tabular-nums text-white leading-none shadow-[inset_0_-1px_0_rgba(255,255,255,0.08),0_3px_8px_-4px_rgba(38,63,95,0.6)]" />
                <span className="mt-0.5 text-[9.5px] sm:text-[10.5px] font-semibold text-ink-500 leading-none">{l}</span>
              </span>
            </React.Fragment>
          ))}
        </span>
      </div>
      <p className="mt-1.5 text-[11px] sm:text-[11.5px] leading-snug text-ink-500" data-testid="offer-timer-note">{note}</p>
    </div>
  );
};

export default ProductOfferTimer;
