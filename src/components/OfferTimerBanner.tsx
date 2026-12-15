// The offer timer strip (services/offerTimer.ts). In the page flow — never fixed / floating — so it can never cover a
// product photo, the buy button / mobile buy bar or the cookie bar. Hidden while the timer is off, unknown or loading.
// The words say what it is: a PERIODIC 12-hour cycle; it does not announce the end of a discount.
import React, { useEffect, useState } from 'react';
import { Clock3 } from 'lucide-react';
import { useCart } from '../App';
import { restReadTarget } from '../services/firebase';
import { fetchOfferTimer, cycleInfo, formatLeft, TIMER_OFF, CYCLE_HOURS, type OfferTimerState } from '../services/offerTimer';

// ---- one shared read for the whole page (several strips = one GET), refreshed when the tab comes back and every 10 min
let current: OfferTimerState | null = null;
let lastRead = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<(s: OfferTimerState) => void>();
const REFRESH_MS = 10 * 60 * 1000;
function refresh(force = false): void {
  if (inflight || (!force && Date.now() - lastRead < 60_000 && current)) return;
  inflight = fetchOfferTimer(restReadTarget())
    .then((s) => { current = s; lastRead = Date.now(); listeners.forEach((l) => l(s)); })
    .finally(() => { inflight = null; });
}
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && listeners.size) refresh(); });
  window.setInterval(() => { if (listeners.size) refresh(true); }, REFRESH_MS);
}
function useOfferTimer(): OfferTimerState {
  const [s, setS] = useState<OfferTimerState>(current ?? TIMER_OFF);
  useEffect(() => {
    listeners.add(setS);
    if (current) setS(current);
    refresh();
    return () => { listeners.delete(setS); };
  }, []);
  return s;
}

const OfferTimerBanner: React.FC<{ className?: string; tone?: 'light' | 'dark' }> = ({ className = '', tone = 'light' }) => {
  const { language } = useCart() as any;
  const isAR = language !== 'en';
  const timer = useOfferTimer();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!timer.enabled) return undefined;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [timer.enabled]);

  if (!timer.enabled || timer.startedAtMs === null) return null;
  const { leftMs } = cycleInfo(timer.startedAtMs, now);
  const left = formatLeft(leftMs);
  const dark = tone === 'dark';

  return (
    <div
      role="timer"
      aria-live="off"
      aria-label={isAR ? `مؤقت دوري للعروض يتجدد كل ${CYCLE_HOURS} ساعة، الدورة التالية بعد ${left}` : `Periodic offers timer, renews every ${CYCLE_HOURS} hours; next cycle in ${left}`}
      data-testid="offer-timer"
      data-left={left}
      className={[
        'flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl px-3.5 py-2.5 sm:px-4',
        dark ? 'bg-white/10 ring-1 ring-white/15 text-white' : 'bg-white ring-1 ring-rose-100 text-ink-900 shadow-sm',
        className,
      ].join(' ')}
    >
      <span className={`inline-flex items-center gap-1.5 text-[13px] sm:text-[14px] font-bold ${dark ? 'text-white' : 'text-rose-700'}`}>
        <Clock3 size={16} strokeWidth={2.5} aria-hidden="true" />
        {isAR ? 'دورة العروض تتجدد بعد' : 'Offers cycle renews in'}
      </span>
      <bdi dir="ltr" className={`font-heading font-bold tabular-nums text-[17px] sm:text-[19px] tracking-wide ${dark ? 'text-white' : 'text-ink-900'}`} data-testid="offer-timer-left">
        {left}
      </bdi>
      <span className={`basis-full sm:basis-auto text-[11.5px] sm:text-[12px] leading-snug ${dark ? 'text-white/70' : 'text-ink-500'}`} data-testid="offer-timer-note">
        {isAR
          ? `مؤقت دوري يتجدد تلقائيًا كل ${CYCLE_HOURS} ساعة، ولا يعني انتهاء الخصومات المعروضة.`
          : `A periodic timer that restarts every ${CYCLE_HOURS} hours; it does not mean the listed discounts end.`}
      </span>
    </div>
  );
};

export default OfferTimerBanner;
