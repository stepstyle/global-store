// The offer timer strip (services/offerTimer.ts). In the page flow — never fixed / floating — so it can never cover a
// product photo, the buy button / mobile buy bar or the cookie bar. Hidden while the timer is off, unknown or loading.
// The words say what it is: a PERIODIC 12-hour cycle; it does not announce the end of a discount.
//
// How fresh it is (one shared state for every strip on the page):
// - first: ONE plain GET (Firestore REST) — the strip can show at once;
// - then: a LIVE listener on that one document (Firestore SDK, already loaded by the site), so switching on / off in the
//   dashboard reaches pages that are already open within seconds. Cost: one document read when it starts + one per
//   switch. Paused while the tab is hidden (no open connection in the background), resumed when it comes back; stopped
//   30 s after the last strip leaves the screen. If the live connection fails: the plain GET every 10 minutes, as before.
// - the countdown uses the reference clock (services/trustedClock.ts): a phone with a wrong clock shows the same time.
import React, { useEffect, useState } from 'react';
import { Clock3 } from 'lucide-react';
import { doc, onSnapshot } from 'firebase/firestore';
import { useCart } from '../App';
import { restReadTarget, getFirestoreDb } from '../services/firebase';
import { fetchOfferTimerRead, decodeSnapshotData, cycleInfo, formatLeft, TIMER_OFF, CYCLE_HOURS, type OfferTimerState } from '../services/offerTimer';
import { syncClock, trustedNow } from '../services/trustedClock';

let current: OfferTimerState | null = null;
let lastRead = 0;
let inflight: Promise<void> | null = null;
let unsubscribe: (() => void) | null = null;
let live = false; // the listener has delivered at least one server snapshot
// the rules allow reading the document (a plain read answered 200 / 404): the ONLY case a live listener is opened —
// a listener the rules refuse breaks the SDK's shared connection (see offerTimer.ts fetchOfferTimerRead)
let readable = false;
let stopTimer: number | undefined;
const listeners = new Set<(s: OfferTimerState) => void>();
const REFRESH_MS = 10 * 60 * 1000;
const STOP_AFTER_MS = 30_000;

function publish(s: OfferTimerState): void {
  current = s;
  listeners.forEach((l) => l(s));
}
function restRead(force = false): Promise<void> {
  if (inflight) return inflight;
  if (!force && Date.now() - lastRead < 60_000 && current) return Promise.resolve();
  inflight = fetchOfferTimerRead(restReadTarget())
    .then(({ state, readable: ok }) => { lastRead = Date.now(); readable = ok; if (!live) publish(state); })
    .finally(() => { inflight = null; });
  return inflight;
}
function stopLive(): void {
  if (unsubscribe) { try { unsubscribe(); } catch { /* already stopped */ } }
  unsubscribe = null;
  live = false;
}
function startLive(): void {
  if (unsubscribe || !readable || typeof document === 'undefined' || document.visibilityState === 'hidden') return;
  const db = getFirestoreDb();
  if (!db) return;
  try {
    unsubscribe = onSnapshot(
      doc(db, 'siteSettings', 'offerTimer'),
      (snap) => {
        if (snap.metadata.fromCache) return; // only the server's answer (no offline cache is kept by this site)
        live = true;
        publish(snap.exists() ? decodeSnapshotData(snap.data()) : TIMER_OFF);
      },
      () => { stopLive(); readable = false; void restRead(true); }, // refused / failed: no new listener until a read says the rules allow it
    );
  } catch { unsubscribe = null; }
}
function start(): void {
  window.clearTimeout(stopTimer);
  void syncClock();
  void restRead().then(() => { if (listeners.size) startLive(); });
}
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!listeners.size) return;
    if (document.visibilityState === 'hidden') { stopLive(); return; }
    void syncClock();
    void restRead().then(() => { if (listeners.size && document.visibilityState !== 'hidden') startLive(); });
  });
  // fallback only: while the live listener is not working
  window.setInterval(() => { if (listeners.size && !live) void restRead(true).then(() => { if (listeners.size) startLive(); }); }, REFRESH_MS);
}
export function useOfferTimer(): OfferTimerState {
  const [s, setS] = useState<OfferTimerState>(current ?? TIMER_OFF);
  useEffect(() => {
    listeners.add(setS);
    if (current) setS(current);
    start();
    return () => {
      listeners.delete(setS);
      if (!listeners.size) { window.clearTimeout(stopTimer); stopTimer = window.setTimeout(() => { if (!listeners.size) stopLive(); }, STOP_AFTER_MS); }
    };
  }, []);
  return s;
}

const OfferTimerBanner: React.FC<{ className?: string; tone?: 'light' | 'dark' }> = ({ className = '', tone = 'light' }) => {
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
