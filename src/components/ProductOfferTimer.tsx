// The offer timer on the PRODUCT page (under the price of a discounted product, above add-to-cart).
// Same shared state as every other strip (OfferTimerBanner.useOfferTimer: one read + one live listener for the whole
// site, the same 12-hour cycle for every visitor, hidden while the dashboard switch is off). It changes no price.
// Three looks for the owner to choose from (preview only): 'a' rose cards, 'b' navy tiles, 'c' compact row.
import React, { useEffect, useState } from 'react';
import { Clock3, Timer, AlarmClock } from 'lucide-react';
import { useCart } from '../App';
import { useOfferTimer } from './OfferTimerBanner';
import { cycleInfo, CYCLE_HOURS } from '../services/offerTimer';
import { trustedNow } from '../services/trustedClock';

export type OfferTimerDesign = 'a' | 'b' | 'c';

const p2 = (n: number) => String(n).padStart(2, '0');

/** one digit group; the key makes ONLY the group that changed play the short slide-in */
const Digits: React.FC<{ v: string; className: string }> = ({ v, className }) => (
  <span className={`block overflow-hidden ${className}`}><span key={v} className="pot-tick">{v}</span></span>
);

const ProductOfferTimer: React.FC<{ design?: OfferTimerDesign; className?: string }> = ({ design = 'a', className = '' }) => {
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
    [hh, isAR ? 'ساعة' : 'Hours'],
    [mm, isAR ? 'دقيقة' : 'Min'],
    [ss, isAR ? 'ثانية' : 'Sec'],
  ];
  const common = {
    role: 'timer' as const,
    'aria-live': 'off' as const,
    'aria-label': isAR ? `${title}: ${left}. ${note}` : `${title}: ${left}. ${note}`,
    'data-testid': 'offer-timer',
    'data-left': left,
    'data-design': design,
  };

  // ---------------------------------------------------------------- A: rose cards (white digit cards on a soft rose card)
  if (design === 'a') {
    return (
      <div {...common} className={`rounded-2xl bg-gradient-to-br from-rose-50 via-white to-rose-50/70 ring-1 ring-rose-100 shadow-[0_6px_18px_-10px_rgba(225,29,72,0.35)] px-3.5 py-3 sm:px-4 ${className}`}>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-rose-600 text-white shadow-sm" aria-hidden="true"><Clock3 size={17} strokeWidth={2.4} /></span>
          <span className="flex-1 min-w-[9rem] text-[14px] sm:text-[15px] font-bold text-rose-800 leading-tight">{title}</span>
          <span dir="ltr" className="flex items-start gap-1" data-testid="offer-timer-left">
            {units.map(([v, l], i) => (
              <React.Fragment key={l}>
                {i > 0 && <span className="pt-1.5 text-[16px] font-bold text-rose-300" aria-hidden="true">:</span>}
                <span className="flex flex-col items-center">
                  <Digits v={v} className="min-w-[2.6rem] rounded-xl bg-white ring-1 ring-rose-100 shadow-sm px-1.5 py-1 text-center font-heading text-[20px] sm:text-[22px] font-extrabold tabular-nums text-rose-700 leading-none" />
                  <span className="mt-1 text-[10.5px] font-semibold text-rose-500/90">{l}</span>
                </span>
              </React.Fragment>
            ))}
          </span>
        </div>
        <p className="mt-2 text-[11.5px] sm:text-[12px] leading-snug text-ink-500" data-testid="offer-timer-note">{note}</p>
      </div>
    );
  }

  // ---------------------------------------------------------------- B: navy tiles (the store's ink navy + gold accent)
  if (design === 'b') {
    return (
      <div {...common} className={`rounded-2xl bg-gradient-to-l from-rose-50 to-paper-50 ring-1 ring-rose-100/80 shadow-[0_8px_20px_-12px_rgba(38,63,95,0.35)] px-3.5 py-3 sm:px-4 ${className}`}>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-[9.5rem] flex-1">
            <div className="flex items-center gap-1.5 text-[14px] sm:text-[15px] font-bold text-ink-900 leading-tight">
              <Timer size={17} strokeWidth={2.4} className="text-gold-500 shrink-0" aria-hidden="true" />
              <span>{title}</span>
            </div>
          </div>
          <span dir="ltr" className="flex shrink-0 items-start gap-1.5" data-testid="offer-timer-left">
            {units.map(([v, l]) => (
              <span key={l} className="flex flex-col items-center">
                <Digits v={v} className="min-w-[2.75rem] rounded-xl bg-ink-900 bg-gradient-to-b from-ink-800 to-ink-950 px-1.5 py-1.5 text-center font-heading text-[20px] sm:text-[22px] font-extrabold tabular-nums text-white leading-none shadow-[inset_0_-1px_0_rgba(255,255,255,0.08),0_3px_8px_-3px_rgba(38,63,95,0.6)]" />
                <span className="mt-1 text-[10.5px] font-semibold text-ink-500">{l}</span>
              </span>
            ))}
          </span>
        </div>
        <p className="mt-2 border-t border-rose-100 pt-1.5 text-[11.5px] sm:text-[12px] leading-snug text-ink-500" data-testid="offer-timer-note">{note}</p>
      </div>
    );
  }

  // ---------------------------------------------------------------- C: compact row (the lowest: the buy button stays high)
  return (
    <div {...common} className={`relative overflow-hidden rounded-2xl bg-gradient-to-l from-rose-100/70 via-rose-50 to-white ring-1 ring-rose-200/70 shadow-sm ps-4 pe-3 py-2.5 ${className}`}>
      <span className="absolute inset-y-0 start-0 w-1 bg-gradient-to-b from-rose-500 to-rose-600" aria-hidden="true" />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <AlarmClock size={22} strokeWidth={2.2} className="shrink-0 text-rose-600" aria-hidden="true" />
        <div className="min-w-[7rem] flex-1 text-[13.5px] sm:text-[14.5px] font-bold text-rose-800 leading-tight">{title}</div>
        <span dir="ltr" className="flex shrink-0 items-start gap-0.5 rounded-xl bg-white/90 ring-1 ring-rose-100 px-2 py-1" data-testid="offer-timer-left">
          {units.map(([v, l], i) => (
            <React.Fragment key={l}>
              {i > 0 && <span className="text-[17px] font-bold text-rose-300 leading-[1.35]" aria-hidden="true">:</span>}
              <span className="flex flex-col items-center px-0.5">
                <Digits v={v} className="font-heading text-[19px] sm:text-[20px] font-extrabold tabular-nums text-rose-700 leading-tight" />
                <span className="text-[9.5px] font-semibold text-rose-500/90 leading-none">{l}</span>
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
