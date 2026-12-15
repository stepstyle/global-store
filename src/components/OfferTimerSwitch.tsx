// Offer timer switch (siteSettings/offerTimer) for the admin dashboard. Only store admins can write it (Firestore rules:
// firebase/firestore.rules.offer-timer); everyone can read it, so the storefront shows the same clock to every visitor.
// Switching ON stores the SERVER's time (serverTimestamp) as the start of a new 12-hour cycle; switching OFF hides the
// timer and keeps the old start untouched. Nothing here changes prices, discounts or the wheel.
import React, { useEffect, useState } from 'react';
import { doc, onSnapshot, setDoc, serverTimestamp, Timestamp } from 'firebase/firestore';
import { getFirestoreDb, getFirebaseAuth, restReadTarget } from '../services/firebase';
import { CYCLE_HOURS, cycleInfo, formatLeft, fetchOfferTimerRead } from '../services/offerTimer';
import { syncClock, trustedNow } from '../services/trustedClock';
import { useCart } from '../App';
import { checkIsAdmin } from './AdminGuard';

type State = { loading: boolean; enabled: boolean; startedAtMs: number | null; error: string | null; saving: boolean; unavailable?: boolean };

// shown to store admins only (config/roles owner or admins/{uid}, the same sources as the rules)
const OfferTimerSwitch: React.FC = () => {
  const { user } = useCart() as any;
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setAdmin(false);
    if (user?.id) checkIsAdmin(user.id, user.role).then((ok) => { if (!cancelled) setAdmin(ok); });
    return () => { cancelled = true; };
  }, [user?.id, user?.role]);
  return admin ? <OfferTimerControl /> : null;
};

const OfferTimerControl: React.FC = () => {
  const [s, setS] = useState<State>({ loading: true, enabled: false, startedAtMs: null, error: null, saving: false });
  const [now, setNow] = useState(() => trustedNow());

  useEffect(() => {
    const db = getFirestoreDb();
    if (!db) {
      setS((p) => ({ ...p, loading: false, error: 'قاعدة البيانات غير متصلة' }));
      return undefined;
    }
    // a live listener ONLY when the rules allow reading the document (plain read 200 / 404): a listener the rules refuse
    // (rules deployed without the offer-timer block) breaks the SDK's shared connection — and the live orders list with it
    let cancelled = false;
    let unsub: (() => void) | null = null;
    void fetchOfferTimerRead(restReadTarget()).then(({ readable }) => {
      if (cancelled) return;
      if (!readable) {
        setS((p) => ({ ...p, loading: false, unavailable: true, error: 'الإعداد غير متاح: قواعد Firestore الخاصة بالمؤقت لم تُنشر بعد (أو لا يوجد اتصال).' }));
        return;
      }
      unsub = onSnapshot(
        doc(db, 'siteSettings', 'offerTimer'),
        (snap) => {
          const d = snap.exists() ? snap.data() : null;
          // a pending local write has no server time yet: keep showing "…" until the server's value arrives
          const ts = d?.startedAt instanceof Timestamp ? d.startedAt.toMillis() : null;
          setS((p) => ({ ...p, loading: false, error: null, enabled: d?.enabled === true, startedAtMs: ts }));
        },
        () => setS((p) => ({ ...p, loading: false, error: 'تعذّرت قراءة الإعداد' })),
      );
    });
    return () => { cancelled = true; if (unsub) unsub(); };
  }, []);

  useEffect(() => {
    if (!s.enabled) return undefined;
    void syncClock();
    const id = window.setInterval(() => setNow(trustedNow()), 1000);
    return () => window.clearInterval(id);
  }, [s.enabled]);

  const toggle = async () => {
    const db = getFirestoreDb();
    const uid = getFirebaseAuth()?.currentUser?.uid;
    if (!db || !uid || s.saving || s.loading || s.unavailable) return;
    const next = !s.enabled;
    if (next && !window.confirm(`تشغيل مؤقت العروض؟ تبدأ دورة جديدة مدتها ${CYCLE_HOURS} ساعة الآن، وتظهر لكل الزوار وتتجدد تلقائيًا.`)) return;
    setS((p) => ({ ...p, saving: true, error: null }));
    try {
      // ON: a new cycle from the SERVER's clock. OFF: the same start is written back unchanged (the rules require it).
      const startedAt = next ? serverTimestamp() : s.startedAtMs !== null ? Timestamp.fromMillis(s.startedAtMs) : serverTimestamp();
      await setDoc(doc(db, 'siteSettings', 'offerTimer'), { enabled: next, startedAt, cycleHours: CYCLE_HOURS, updatedAt: serverTimestamp(), updatedBy: uid });
    } catch {
      setS((p) => ({ ...p, error: 'تعذّر الحفظ (صلاحية المشرف مطلوبة)' }));
    } finally {
      setS((p) => ({ ...p, saving: false }));
    }
  };

  const left = s.enabled && s.startedAtMs !== null ? formatLeft(cycleInfo(s.startedAtMs, now).leftMs) : null;

  return (
    <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm" dir="rtl" data-testid="admin-offer-timer">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-bold text-slate-800">⏱️ مؤقت العروض</h3>
          <p className="text-sm text-slate-500">
            دورة مدتها {CYCLE_HOURS} ساعة تظهر لكل الزوار بنفس الوقت وتتجدد تلقائيًا. الإيقاف يخفيه من الموقع، وإعادة التشغيل تبدأ دورة جديدة.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={s.enabled}
          disabled={s.loading || s.saving || !!s.unavailable}
          onClick={toggle}
          data-testid="admin-offer-timer-toggle"
          className={`rounded-xl px-4 py-2 font-bold text-white transition-colors disabled:opacity-50 ${s.enabled ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-slate-400 hover:bg-slate-500'}`}
        >
          {s.loading || s.saving ? '…' : s.enabled ? 'مُفعّل — اضغط للإيقاف' : 'متوقف — اضغط للتشغيل'}
        </button>
      </div>
      {left && (
        <p className="mt-2 text-sm text-slate-600" data-testid="admin-offer-timer-left">
          الدورة الحالية تتجدد بعد <bdi dir="ltr" className="font-bold tabular-nums">{left}</bdi>
        </p>
      )}
      <p className="mt-2 text-xs text-slate-500">لا يغيّر الأسعار ولا الخصومات ولا الدولاب؛ هو مؤقت عرض فقط.</p>
      {s.error && <p className="mt-2 text-sm font-bold text-red-600">{s.error}</p>}
    </div>
  );
};

export default OfferTimerSwitch;
