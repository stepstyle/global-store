// src/components/ShopAssistant.tsx — «مساعد المكتبة»: the customer's library assistant (floating button + chat panel).
//
// Engine: src/services/assistant/conversation.ts — a short in-session context (never stored, never sent anywhere),
// topics: products & gifts / printing & copying services / dossiers & tawjihi / delivery, payment, address, hours.
//   - Products: the store's discovery engine ranks REAL products only (name, price, image, stock from the product data);
//     ages only when the owner approved them (src/data/productAges.json).
//   - Services, prices, hours: only what the owner confirmed (admin tab «المساعد» -> publicConfig/assistant);
//     anything unconfirmed is said plainly and handed to WhatsApp.
//   - WhatsApp buttons only OPEN WhatsApp with a prepared text; the customer sends it and attaches files there.
//     The site never receives, uploads or stores a file, and the assistant never creates orders or changes the cart.
// AI: only when this is a production build AND VITE_AI_INTENT_URL points to the store's AI intent Worker
// (workers/ai-discovery), and only to understand product requests; any failure falls back to the local engine.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Sparkles, X, Send, ArrowUpLeft, Loader2, MessageCircle, RotateCcw, Phone, MapPin, ShoppingBag } from 'lucide-react';
import { useCart } from '../App';
import { BACKEND_ENABLED, IS_LIVE } from '../config/deployEnv';
import type { UnderstandingProvider } from '../services/assistant/understanding.ts';
import { createRemoteIntentProvider } from '../services/discovery/index.ts';
import { PRODUCT_AGES } from '../services/productAges';
import { handleMessage, newSession, START_OPTIONS } from '../services/assistant/conversation.ts';
import type { AssistantReply, AssistantSession, AssistantAction } from '../services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE, type StoreKnowledge } from '../services/assistant/knowledge.ts';
import { loadAssistantKnowledge } from '../services/assistant/knowledgeSource.ts';

type Turn = { id: number; role: 'user' | 'assistant'; text: string; reply?: AssistantReply };

const AI_URL = BACKEND_ENABLED ? String(import.meta.env.VITE_AI_INTENT_URL || '').trim() : '';
let provider: ReturnType<typeof createRemoteIntentProvider> | null = null;
try { provider = AI_URL ? createRemoteIntentProvider({ endpoint: AI_URL }) : null; } catch { provider = null; }

// Understanding layer 1 for compound / unclear messages: the free rule-based LOCAL PLANNER (no network, no model, no
// cost) — ON by default in every build, production included (owner approved the assistant for the launch, 2026-12-01;
// it is the version the owner reviewed in the preview). VITE_ASSISTANT_UNDERSTANDING=off switches it off (rollback
// without a code change). No AI model is wired into the site (no understanding provider at all).
const UNDERSTANDING_MODE = String(import.meta.env.VITE_ASSISTANT_UNDERSTANDING || '').trim();
const LOCAL_PLANNER_ON = UNDERSTANDING_MODE !== 'off';
void IS_LIVE;
const understanding: UnderstandingProvider | null = null;
let localPlanner: ((message: string) => unknown) | null = null;
if (LOCAL_PLANNER_ON) {
  void import('../services/assistant/localPlanner.ts').then((m) => { localPlanner = m.planLocally; }).catch(() => { localPlanner = null; });
}

// pages where a floating button would cover the page's own primary actions (checkout, cart, login, dashboard, the
// customer's orders / tracking, the contact page — which has its own channels)
const HIDDEN_ON = /^\/(checkout|cart|login|admin|order-success|my-orders|tracking|contact)/;
// product page on PHONES: the round button sat on the quantity (+) control of the first screen
const PHONE_HIDDEN_ON = /^\/(product\/|checkout)/;
// English site: the start buttons are labelled in English and still send the Arabic request the engine understands
const START_EN: Record<string, string> = { 'بدي هدية': 'A gift', 'طباعة أو تصوير': 'Printing / copying', 'دوسيات وتوجيهي': 'Dossiers / Tawjihi', 'التوصيل والدفع': 'Delivery & payment' };
// the slim edge tab used when the round button has no free spot (px; must match the classes below)
const TAB_W = 14;
const TAB_H = 64;
const TAB_BOTTOM = 112;

const ActionButton: React.FC<{ a: AssistantAction; onNavigate: () => void }> = ({ a, onNavigate }) => {
  const base = 'inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-[13.5px] font-bold transition';
  if (a.kind === 'link') {
    return <Link to={a.href} onClick={onNavigate} className={`${base} bg-ink-900 text-white hover:bg-ink-800`} data-testid="assistant-action-link"><ShoppingBag size={16} /> {a.label}</Link>;
  }
  if (a.kind === 'whatsapp') {
    return (
      <a href={a.href} target="_blank" rel="noopener noreferrer" data-testid="assistant-whatsapp"
        className={`${base} ${a.primary === false ? 'bg-white text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-50' : 'bg-emerald-600 text-white hover:bg-emerald-700'}`}>
        <MessageCircle size={17} /> {a.label}
      </a>
    );
  }
  const Icon = a.kind === 'tel' ? Phone : MapPin;
  return <a href={a.href} target={a.kind === 'map' ? '_blank' : undefined} rel="noopener noreferrer" className={`${base} bg-white text-ink-800 ring-1 ring-ink-900/10 hover:bg-paper-100`} data-testid={`assistant-action-${a.kind}`}><Icon size={16} /> {a.label}</a>;
};

const ShopAssistant: React.FC = () => {
  const { products, language, isCartOpen } = useCart() as any;
  const { pathname } = useLocation();
  const isAr = (language ?? 'ar') === 'ar';
  const L = (ar: string, en: string) => (isAr ? ar : en);
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [knowledge, setKnowledge] = useState<StoreKnowledge>(DEFAULT_KNOWLEDGE);
  const session = useRef<AssistantSession>(newSession());
  const seq = useRef(0);
  const endRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // phones: the on-screen keyboard shrinks the VISUAL viewport only (iOS Safari, Chrome Android) — the panel follows it
  // so the input box stays above the keyboard
  const [vv, setVv] = useState<{ bottom: number; height: number } | null>(null);
  const list = useMemo(() => (Array.isArray(products) ? products : []), [products]);
  const launcherRef = useRef<HTMLButtonElement>(null);
  // the closed button never sits on one of the page's own controls (a product card's «أضف للسلة», a link…):
  // on scroll / resize it checks what is under it and moves up a step; with no free spot it becomes a slim tab at the
  // screen edge (in the page margin), and hides only if even that tab would cover something
  const [lift, setLift] = useState<{ y: number; mode: 'button' | 'tab' | 'hidden' }>({ y: 0, mode: 'button' });
  const buttonBox = useRef<{ left: number; right: number; top: number; height: number } | null>(null);
  useEffect(() => {
    if (open) return;
    let frame = 0;
    // a product card counts too (its photo, price, buy button): the launcher never sits on a product
    const INTERACTIVE = '[data-product-id], button, a, input, select, textarea, [role="button"], label';
    const check = () => {
      frame = 0;
      const el = launcherRef.current;
      // (a position:fixed element has no offsetParent: visibility is checked with its boxes instead)
      if (!el || !el.getClientRects().length) return;
      // the button's home position is measured only while it sits there (no transform, no running transition):
      // measuring it while it moves gave a wrong base and made it jump back and forth
      if (lift.mode === 'button' && lift.y === 0 && !el.getAnimations?.().length) { const r = el.getBoundingClientRect(); buttonBox.current = { left: r.left, right: r.right, top: r.top, height: r.height }; }
      const b = buttonBox.current;
      if (!b) return;
      // another fixed layer (cookie banner, a bottom bar…): the launcher would be hidden under it or sit on it
      const inOverlay = (n: Element | null) => {
        for (let e = n; e && e !== document.body; e = e.parentElement) {
          const p = getComputedStyle(e).position;
          if (p === 'fixed' || p === 'sticky') return true;
        }
        return false;
      };
      const covers = (left: number, right: number, top: number, bottom: number) => {
        const pts: [number, number][] = [[left + 3, top + 3], [right - 3, top + 3], [left + 3, bottom - 3], [right - 3, bottom - 3], [(left + right) / 2, (top + bottom) / 2]];
        return pts.some(([x, y]) => {
          const stack = document.elementsFromPoint(x, y).filter((n) => !el.contains(n) && !n.closest('[data-testid="assistant-panel"]'));
          return stack.some((n) => n.closest(INTERACTIVE)) || inOverlay(stack[0] ?? null);
        });
      };
      const y = [0, 64, 128, 192].find((dy) => !covers(b.left, b.right, b.top - dy, b.top - dy + b.height));
      let next: typeof lift;
      if (y !== undefined) next = { y, mode: 'button' };
      else {
        const rtl = getComputedStyle(document.documentElement).direction === 'rtl';
        const w = window.innerWidth, h = window.innerHeight;
        const [l, r] = rtl ? [0, TAB_W] : [w - TAB_W, w];
        next = covers(l, r, h - TAB_BOTTOM - TAB_H, h - TAB_BOTTOM) ? { y: 0, mode: 'hidden' } : { y: 0, mode: 'tab' };
      }
      if (next.y !== lift.y || next.mode !== lift.mode) setLift(next);
    };
    // a plain timer (not requestAnimationFrame: WebKit can stop firing frames, which froze the check for good)
    const onMove = () => { if (!frame) frame = window.setTimeout(check, 60); };
    onMove();
    window.addEventListener('scroll', onMove, { passive: true });
    // a new viewport: measure the round button again
    const onResize = () => { if (lift.mode !== 'button') setLift({ y: 0, mode: 'button' }); else onMove(); };
    window.addEventListener('resize', onResize);
    // content that loads in under a still button: checked a few times after each page change and after each tap (a
    // drawer, a bar, a dialog), then it rests. (An endless 1.5 s check cost the most JavaScript time of the whole home
    // page on a throttled phone: each check hit-tests up to 20 points, and every hit test forces a layout.)
    const timers = [400, 1200, 2500, 5000, 9000].map((ms) => window.setTimeout(onMove, ms));
    let tapTimer = 0;
    const onTap = () => { window.clearTimeout(tapTimer); tapTimer = window.setTimeout(onMove, 450); };
    window.addEventListener('click', onTap, { passive: true, capture: true });
    return () => { window.removeEventListener('scroll', onMove); window.removeEventListener('resize', onResize); window.removeEventListener('click', onTap, { capture: true } as any); timers.forEach((x) => window.clearTimeout(x)); window.clearTimeout(tapTimer); if (frame) window.clearTimeout(frame); };
  }, [open, lift, pathname]);

  // the owner's confirmed services / hours: read once, when the panel is first opened
  useEffect(() => {
    if (!open) return;
    let alive = true;
    loadAssistantKnowledge().then((k) => { if (alive) setKnowledge(k); }).catch(() => {});
    return () => { alive = false; };
  }, [open]);
  // after each turn: show the customer's last message and the START of the answer (a long answer is read from its top);
  // a short answer simply ends at the bottom. Only the chat list scrolls — never the page behind the panel.
  useEffect(() => {
    const sc = scrollerRef.current;
    if (!sc) return;
    const users = sc.querySelectorAll<HTMLElement>('[data-turn="user"]');
    const lastUser = users[users.length - 1];
    const maxTop = sc.scrollHeight - sc.clientHeight;
    const top = busy || !lastUser ? maxTop : Math.min(maxTop, Math.max(0, lastUser.offsetTop - 8));
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    sc.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' });
  }, [turns, busy, open]);
  useEffect(() => {
    if (!open) { setVv(null); return; }
    const v = window.visualViewport;
    if (!v) return;
    const on = () => {
      if (window.innerWidth >= 640) { setVv(null); return; }
      const bottom = Math.max(0, Math.round(window.innerHeight - v.height - v.offsetTop));
      setVv(bottom > 40 ? { bottom, height: Math.round(v.height) } : null);
    };
    on();
    v.addEventListener('resize', on); v.addEventListener('scroll', on);
    return () => { v.removeEventListener('resize', on); v.removeEventListener('scroll', on); };
  }, [open]);
  // Escape closes the panel (keyboard / accessibility)
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const ask = useCallback(async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    setInput('');
    setTurns((t) => [...t, { id: ++seq.current, role: 'user', text: q }]);
    setBusy(true);
    try {
      const { session: next, reply } = await handleMessage(session.current, q, { products: list, knowledge, ages: PRODUCT_AGES, provider, understanding, localPlanner });
      session.current = next;
      setTurns((t) => [...t, { id: ++seq.current, role: 'assistant', text: reply.text, reply }]);
    } catch {
      setTurns((t) => [...t, { id: ++seq.current, role: 'assistant', text: 'صار خلل بسيط. جرّب مرة ثانية أو احكي معنا على واتساب.' }]);
    } finally {
      setBusy(false);
    }
  }, [busy, list, knowledge]);

  const restart = useCallback(() => {
    session.current = newSession();
    setTurns([]);
    setInput('');
    inputRef.current?.focus();
  }, []);

  if (isCartOpen || HIDDEN_ON.test(pathname)) return null;
  const close = () => setOpen(false);
  const lastId = turns.length ? turns[turns.length - 1].id : -1;
  // ONE WhatsApp button at a time: on the most recent answer that has one (in a thread it carries all the details);
  // other buttons (links) only on the latest answer; a note is shown the first time only
  const lastWaId = [...turns].reverse().find((t) => t.reply?.actions.some((a) => a.kind === 'whatsapp'))?.id ?? -1;
  const firstNoteAt = new Map<string, number>();
  for (const t of turns) for (const n of t.reply?.notes ?? []) if (!firstNoteAt.has(n)) firstNoteAt.set(n, t.id);

  return (
    <>
      {!open && (
        <button
          ref={launcherRef}
          type="button"
          data-testid="assistant-open"
          data-lift={lift.y}
          data-mode={lift.mode}
          data-hidden={lift.mode === 'hidden' ? '1' : '0'}
          onClick={() => setOpen(true)}
          style={lift.mode === 'button' ? { transform: `translateY(-${lift.y}px)` } : { width: TAB_W, height: TAB_H, bottom: TAB_BOTTOM }}
          // phones: a compact round button; it moves up / turns into an edge tab instead of covering the page's own buttons
          className={`fixed z-[90] ${PHONE_HIDDEN_ON.test(pathname) ? 'hidden sm:inline-flex' : 'inline-flex'} ${lift.mode === 'hidden' ? 'opacity-0 pointer-events-none' : 'opacity-100'} ${lift.mode === 'button'
            ? 'bottom-5 end-4 sm:end-6 items-center gap-2 rounded-full bg-ink-900 text-white p-2.5 sm:ps-3.5 sm:pe-4 sm:py-3 ring-1 ring-gold-300/40 hover:bg-ink-800'
            : 'end-0 items-center justify-center rounded-s-xl bg-gold-400 hover:bg-gold-500 p-0'} shadow-lift transition-[transform,opacity,background-color] duration-200`}
          aria-label={isAr ? 'مساعد المكتبة' : 'Library assistant'}
          title={isAr ? 'مساعد المكتبة' : 'Library assistant'}
        >
          {lift.mode === 'button' ? (
            <>
              <span className="w-7 h-7 rounded-full bg-gold-400 text-ink-900 flex items-center justify-center"><Sparkles size={15} /></span>
              <span className="hidden sm:inline text-[13.5px] font-bold">{isAr ? 'مساعد المكتبة' : 'Assistant'}</span>
            </>
          ) : <span className="block w-1 h-8 rounded-full bg-ink-900/60" aria-hidden="true" />}
        </button>
      )}

      {open && (
        <div className="fixed z-[105] inset-x-0 bottom-0 sm:inset-x-auto sm:end-6 sm:bottom-6 sm:w-[410px] sm:max-w-[calc(100vw-3rem)]" role="dialog" aria-label={L('مساعد المكتبة', 'Library assistant')} data-testid="assistant-panel" dir={isAr ? 'rtl' : 'ltr'} lang={isAr ? 'ar' : 'en'}
          style={vv ? { bottom: vv.bottom } : undefined}>
          {/* desktop: 24px from the bottom -> the height leaves 3rem, so the header never goes above the screen (zoom 200%) */}
          <div className="flex flex-col h-[82dvh] sm:h-[640px] max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-3rem)] bg-paper rounded-t-[1.75rem] sm:rounded-[1.75rem] shadow-lift ring-1 ring-ink-900/10 overflow-hidden"
            style={vv ? { maxHeight: vv.height - 8 } : undefined}>
            <div className="flex items-center gap-3 bg-ink-900 text-white px-4 py-3.5">
              <span className="w-9 h-9 rounded-2xl bg-gold-400 text-ink-900 flex items-center justify-center shrink-0"><Sparkles size={18} /></span>
              <div className="flex-1 min-w-0">
                <div className="font-heading font-bold text-[15.5px] truncate">{L('مساعد المكتبة', 'Library assistant')}</div>
                <div className="text-[11.5px] text-ink-100/80 truncate" data-testid="assistant-engine">{provider ? L('بمساعدة الذكاء الاصطناعي — من بيانات المكتبة فقط', 'AI-assisted — store data only') : L('مكتبة دير شرف العلمية — معلومات مؤكدة فقط', 'Dair Sharaf Library — confirmed information only')}</div>
              </div>
              {turns.length > 0 && (
                <button type="button" onClick={restart} className="h-9 rounded-full hover:bg-white/10 flex items-center gap-1.5 px-2.5 text-[12px] font-semibold" data-testid="assistant-restart" aria-label={L('محادثة جديدة', 'New chat')}>
                  <RotateCcw size={15} /> <span className="hidden min-[400px]:inline">{L('محادثة جديدة', 'New chat')}</span>
                </button>
              )}
              <button type="button" onClick={close} className="w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center" aria-label={L('إغلاق', 'Close')}><X size={19} /></button>
            </div>

            {/* the scrollbar keeps a gutter on BOTH sides: with a classic (desktop) scrollbar the content stays centred instead
                of being pushed against one edge; phones use overlay scrollbars (no change) */}
            <div ref={scrollerRef} className="relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 py-4 space-y-3 [scrollbar-gutter:stable_both-edges] [scrollbar-width:thin]" aria-live="polite">
              {!isAr && (
                // English site: the assistant's answers are in Arabic (said plainly, not hidden); products show their English names
                <div className="rounded-2xl bg-gold-50 ring-1 ring-gold-200 px-4 py-3 text-[13.5px] leading-6 text-ink-800" data-testid="assistant-english-note">
                  The assistant currently replies in <b>Arabic</b>. You can type in English (for example “notebooks”, “print a PDF”, “delivery fees”); product names, prices and links are shown as on the site. For help in English, message us on WhatsApp.
                </div>
              )}
              <div className="rounded-2xl bg-white ring-1 ring-ink-900/[0.06] px-4 py-3 text-[14.5px] leading-7 text-ink-800" dir="rtl" lang="ar">
                أهلا وسهلا! أنا مساعد المكتبة. بساعدك تلاقي منتج أو هدية من الموقع، وبجهزلك رسالة واتساب للاستفسار عن الطباعة والتصوير والدوسيات، وبجاوبك عن التوصيل والدفع.
                {/* the privacy notice: once, here (it used to be a fixed footer under the input, taking chat space) */}
                <div className="mt-2 text-[12px] leading-5 text-ink-500" data-testid="assistant-privacy">
                  🔒 {L('المساعد ما بينشئ طلبات وما بيستلم ملفات، والمحادثة ما بتنحفظ. أزرار واتساب بتفتح رسالة جاهزة وإنت اللي بتبعتها.', 'The assistant never places orders or receives files, and the chat is not saved. WhatsApp buttons open a prepared message that you send yourself.')}
                </div>
                <div className="flex flex-wrap gap-1.5 mt-3">
                  {START_OPTIONS.map((s) => (
                    <button key={s} type="button" onClick={() => ask(s)} disabled={busy} className="rounded-full bg-paper-100 ring-1 ring-ink-900/[0.08] px-3 py-1.5 text-[13px] font-semibold text-ink-800 hover:bg-gold-50 disabled:opacity-50" data-testid="assistant-start">{isAr ? s : `${START_EN[s] ?? s}`}</button>
                  ))}
                </div>
              </div>

              {turns.map((t) => t.role === 'user' ? (
                <div key={t.id} className="flex justify-start min-w-0" data-turn="user"><div className="max-w-[85%] min-w-0 rounded-2xl rounded-ss-md bg-ink-900 text-white px-3.5 py-2.5 text-[14.5px] whitespace-pre-line [overflow-wrap:anywhere]" dir="auto" data-testid="assistant-user">{t.text}</div></div>
              ) : (
                <div key={t.id} className="space-y-2 min-w-0" data-testid="assistant-answer" data-turn="assistant" data-topic={t.reply?.topic} dir="rtl" lang="ar">
                  <div className="rounded-2xl bg-white ring-1 ring-ink-900/[0.06] px-3.5 py-2.5 text-[14.5px] leading-7 text-ink-800 whitespace-pre-line [overflow-wrap:anywhere]">{t.text}</div>
                  {t.reply?.products.length ? (
                    <div className="grid gap-2">
                      {t.reply.products.map((r) => (
                        <Link key={r.id} to={`/product/${r.id}`} onClick={close} className="flex items-center gap-3 rounded-2xl bg-white ring-1 ring-ink-900/[0.06] p-2 pe-3 hover:ring-gold-300 transition" data-testid="assistant-result">
                          <span className="w-16 h-16 rounded-xl bg-paper-100 shrink-0 overflow-hidden flex items-center justify-center">{r.image ? <img src={r.image} alt="" className="w-full h-full object-contain mix-blend-multiply" loading="lazy" /> : null}</span>
                          <span className="flex-1 min-w-0">
                            <span className="block text-[13.5px] font-semibold text-ink-900 line-clamp-2 leading-snug">{isAr ? r.name : r.nameEn || r.name}</span>
                            {r.ageLabel && <span className="block text-[11.5px] text-gold-700 font-semibold mt-0.5" data-testid="assistant-result-age">العمر: {r.ageLabel}</span>}
                            <span className="block text-[11.5px] text-ink-400 mt-0.5">{L('عرض المنتج', 'View product')}</span>
                          </span>
                          <span className="text-end shrink-0">
                            <span className="block font-heading font-bold text-ink-900 text-[15px] tabular-nums" data-testid="assistant-result-price">{r.price} <span className="text-[10.5px] text-gold-600">{L('د.أ', 'JOD')}</span></span>
                            <ArrowUpLeft size={15} className="text-ink-300 ms-auto mt-1" />
                          </span>
                        </Link>
                      ))}
                    </div>
                  ) : null}
                  {t.reply?.notes.some((n) => firstNoteAt.get(n) === t.id) ? (
                    <ul className="text-[12.5px] leading-6 text-ink-500 space-y-1 px-1" data-testid="assistant-notes">
                      {t.reply.notes.filter((n) => firstNoteAt.get(n) === t.id).map((n) => <li key={n}>• {n}</li>)}
                    </ul>
                  ) : null}
                  {t.reply?.question && t.id === lastId && (
                    <div className="rounded-2xl bg-gold-50 ring-1 ring-gold-200 px-3.5 py-2.5" data-testid="assistant-question">
                      <div className="text-[13.5px] font-semibold text-ink-900 mb-2">{t.reply.question.text}</div>
                      <div className="flex flex-wrap gap-1.5">
                        {t.reply.question.options.map((o) => (
                          <button key={o} type="button" onClick={() => ask(o)} disabled={busy} className="rounded-full bg-white ring-1 ring-gold-200 px-3 py-1.5 text-[13px] font-semibold text-ink-800 hover:bg-gold-100 disabled:opacity-50" data-testid="assistant-option">{o}</button>
                        ))}
                      </div>
                    </div>
                  )}
                  {(() => {
                    const shown = (t.reply?.actions ?? []).filter((a) => (a.kind === 'whatsapp' ? t.id === lastWaId : t.id === lastId));
                    return shown.length ? (
                      <div className="flex flex-wrap gap-2 min-w-0">
                        {shown.map((a) => <ActionButton key={a.label} a={a} onNavigate={close} />)}
                      </div>
                    ) : null;
                  })()}
                </div>
              ))}
              {busy && <div className="flex items-center gap-2 text-[13px] text-ink-500 px-1"><Loader2 size={15} className="animate-spin" /> {L('لحظة…', 'One moment…')}</div>}
              <div ref={endRef} />
            </div>

            <form onSubmit={(e) => { e.preventDefault(); ask(input); }} className="border-t border-ink-900/[0.08] bg-white p-2.5 flex items-center gap-2">
              <input
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                maxLength={300}
                placeholder={L('اكتب سؤالك… مثلًا: بدي أطبع PDF ملون', 'Type your question… e.g. notebooks, print a PDF')}
                // empty: the site's direction (an "auto" empty field showed the Arabic placeholder in reverse order);
                // typed text: its own direction (Arabic or English)
                dir={input ? 'auto' : isAr ? 'rtl' : 'ltr'}
                enterKeyHint="send"
                className="flex-1 min-w-0 rounded-full bg-paper-100 px-4 py-3 text-[16px] sm:text-[14px] text-ink-900 placeholder:text-ink-300 !border-0"
                aria-label={L('اكتب سؤالك', 'Your question')}
                data-testid="assistant-input"
              />
              <button type="submit" disabled={busy || !input.trim()} className="w-11 h-11 rounded-full bg-gold-500 text-white flex items-center justify-center disabled:opacity-40 hover:bg-gold-600" aria-label={L('إرسال', 'Send')}>
                <Send size={17} className={isAr ? 'rotate-180' : ''} />
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
};

export default ShopAssistant;
