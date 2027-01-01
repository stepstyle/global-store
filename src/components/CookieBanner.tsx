// src/components/CookieBanner.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as ReactRouterDOM from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { useCart } from '../App';
import { loadTracking, revokeTracking } from '../services/tracking';
import { notifyConsentWithdrawn, retryPendingWithdrawal } from '../services/metaConsent';
import { BACKEND_ENABLED } from '../config/deployEnv';

// the order Worker (Meta «Purchase» on delivery): told when the consent is withdrawn, for the orders placed on this device
const WORKER_URL = BACKEND_ENABLED ? String(import.meta.env.VITE_WORKER_URL || '') : '';
const localStore = () => { try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; } };

const { Link, useLocation } = ReactRouterDOM as any;

const COOKIE_KEY = 'anta_cookie_consent_v1';
/**
 * Pages where the bar would sit on top of the page's own bottom action (checkout "confirm order" bar on phones,
 * success page). The choice is asked on any other page; analytics stay off until the customer accepts.
 */
const HIDDEN_ON = /^\/(checkout|order-success)/;
type CookieChoice = 'accepted' | 'declined';

/** «إعدادات ملفات الارتباط» (footer, privacy page): shows the bar again so the choice can be changed at any time */
export const COOKIE_SETTINGS_EVENT = 'dairsharaf:cookie-settings';
export function openCookieSettings(): void {
  try { window.dispatchEvent(new Event(COOKIE_SETTINGS_EVENT)); } catch { /* nothing */ }
}

const safeStorage = {
  get(key: string) {
    try {
      if (typeof window === 'undefined') return null;
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      if (typeof window === 'undefined') return;
      window.localStorage.setItem(key, value);
    } catch {
      // ignore
    }
  },
};

const scrollToTopInstant = () => {
  try {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  } catch {
    // ignore
  }
};

const CookieBanner: React.FC = () => {
  const { t, language } = useCart() as any;
  const { pathname } = useLocation();
  // no choice saved yet = the notice is part of the FIRST render (no later insertion that would push the page down:
  // it sits in the page under the header, so appearing after the first paint was a layout shift of ~0.1 on phones)
  const [show, setShow] = useState(() => { const c = safeStorage.get(COOKIE_KEY); return c !== 'accepted' && c !== 'declined'; });
  // opened from «إعدادات ملفات الارتباط»: shown on any page, with the current choice
  const [reopened, setReopened] = useState<CookieChoice | null>(null);
  const visible = show && (reopened !== null || !HIDDEN_ON.test(pathname || ''));

  const prefersReducedMotion = useMemo(() => {
    try {
      if (typeof window === 'undefined') return false;
      return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    } catch {
      return false;
    }
  }, []);

  const accept = useCallback(() => {
    safeStorage.set(COOKIE_KEY, 'accepted');
    setShow(false);
    setReopened(null);
    loadTracking(); // analytics start only now, after consent (or again, after a withdrawal)
  }, []);

  const decline = useCallback(() => {
    const before = safeStorage.get(COOKIE_KEY);
    safeStorage.set(COOKIE_KEY, 'declined');
    setShow(false);
    setReopened(null);
    // consent WITHDRAWN: stop everything at once and delete the measurement cookies; if GA / the Pixel were already
    // running on this page, reload it (the choice is saved above) so none of their code stays in memory
    if (before === 'accepted') {
      const hadScripts = revokeTracking();
      // the Worker forgets the matching data of this device's orders and never sends their Purchase (bounded wait;
      // a failure is retried on the next page load). The cart and the checkout draft are untouched.
      const told = WORKER_URL ? notifyConsentWithdrawn({ workerUrl: WORKER_URL, storage: localStore() }).catch(() => false) : Promise.resolve(true);
      if (hadScripts) void told.finally(() => { try { window.location.reload(); } catch { /* nothing */ } });
    }
  }, []);

  useEffect(() => {
    const open = () => {
      const c = safeStorage.get(COOKIE_KEY);
      setReopened(c === 'accepted' ? 'accepted' : 'declined');
      setShow(true);
    };
    window.addEventListener(COOKIE_SETTINGS_EVENT, open);
    return () => window.removeEventListener(COOKIE_SETTINGS_EVENT, open);
  }, []);

  useEffect(() => {
    const choice = safeStorage.get(COOKIE_KEY) as CookieChoice | null;
    // a withdrawal the Worker did not receive last time (offline, page closed): sent again now
    if (WORKER_URL) void retryPendingWithdrawal({ workerUrl: WORKER_URL, storage: localStore(), choice })?.catch(() => false);
    // Accepted on an earlier visit → load analytics. Declined or no choice yet → nothing is loaded.
    // No choice yet: asked AT ONCE, from the first render (see useState above); nothing loads before «موافق».
    if (choice === 'accepted') loadTracking();
  }, []);

  // only while the bar is actually on screen (never a silent "decline" from Escape on the checkout page)
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      // reopened from the settings link: Escape only closes (never a silent change of an existing choice)
      if (e.key === 'Escape') { if (reopened) { setShow(false); setReopened(null); } else decline(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, decline, reopened]);

  // lets other bottom-docked controls (the shopping assistant button) move above the bar while it is DOCKED at the
  // bottom (reopened from the footer link); the first ask sits in the page and needs nobody to move
  const docked = visible && !!reopened;
  useEffect(() => {
    if (!docked) return;
    document.documentElement.setAttribute('data-cookie-bar', '');
    return () => document.documentElement.removeAttribute('data-cookie-bar');
  }, [docked]);

  if (!visible) return null;

  // Compact bar docked to the bottom edge: one short line + two buttons, so it never covers the page content
  // (the previous card covered about half of a phone screen). Same storage key and same accept/decline behaviour.
  return (
    <div
      role="region"
      data-testid="cookie-bar"
      aria-label={language === 'ar' ? 'ملفات تعريف الارتباط' : 'Cookies'}
      aria-live="polite"
      data-placement={reopened ? 'docked' : 'in-page'}
      className={[
        reopened
          // reopened from the footer link (the visitor asked for it, wherever they are): docked to the bottom, as before
          ? 'fixed inset-x-0 bottom-0 z-[100] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pointer-events-none md:inset-x-auto md:start-6 md:bottom-6 md:px-0 md:pb-0 md:max-w-lg'
          // first ask: IN the page under the header, same card, on every screen size — it pushes the page down and
          // never covers a product, a filter or a button (the floating card covered the shop filters on desktop)
          : 'relative z-[40] px-3 pt-3 pointer-events-none md:px-6 lg:mx-auto lg:max-w-3xl',
        prefersReducedMotion ? '' : 'animate-in fade-in slide-in-from-bottom-4 duration-500 ease-out',
      ].join(' ')}
    >
      <div className="pointer-events-auto flex items-center gap-2.5 rounded-2xl bg-ink/95 backdrop-blur-md text-white shadow-xl shadow-black/25 border border-white/10 ps-3.5 pe-2 py-2">
        <ShieldCheck size={18} strokeWidth={2.5} className="shrink-0 text-secondary-light" aria-hidden="true" />
        <p className="flex-1 min-w-0 text-[12.5px] leading-snug text-slate-200">
          {language === 'ar'
            ? 'نستخدم ملفات الارتباط للإحصاءات والإعلانات فقط إذا وافقت. يمكنك الرفض والتسوق والطلب كالمعتاد.'
            : 'Cookies for statistics and ads only with your consent. You can decline and still order.'}{' '}
          {reopened && (
            <span className="font-bold text-white" data-testid="cookie-current">
              {language === 'ar'
                ? `اختيارك الحالي: ${reopened === 'accepted' ? 'موافق' : 'رفض'}.`
                : `Your current choice: ${reopened === 'accepted' ? 'accepted' : 'declined'}.`}{' '}
            </span>
          )}
          <Link
            to="/privacy"
            onClick={scrollToTopInstant}
            className="text-secondary-light font-bold underline-offset-2 hover:underline"
          >
            {t('privacyPolicy')}
          </Link>
        </p>
        <button
          type="button"
          onClick={decline}
          data-testid="cookie-decline"
          // as easy to see and to press as «موافق» (same height, a visible outline, white text): refusing is a real choice
          className="shrink-0 h-10 px-3.5 rounded-xl text-[13px] font-extrabold text-white border border-white/50 hover:bg-white/10 transition-colors"
        >
          {t('decline')}
        </button>
        <button
          type="button"
          onClick={accept}
          data-testid="cookie-accept"
          className="shrink-0 h-10 px-4 rounded-xl text-[13px] font-extrabold bg-primary-DEFAULT text-ink hover:bg-primary-dark transition-colors"
        >
          {t('agree')}
        </button>
      </div>
    </div>
  );
};

export default CookieBanner;