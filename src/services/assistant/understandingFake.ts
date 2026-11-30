// FAKE understanding provider (phase 1, local only — no network, no model, no cost).
// It stands in for a real model so the whole pipeline (router -> plan -> strict validation -> execution -> one reply)
// can be built and tested now. It splits a message into clauses and runs the local detectors on each clause.
// Its quality is NOT the quality a real model would have: that is measured only in phase 2, after approval.
// Failure modes simulate a broken / malicious model: the assistant must fall back to the local engine every time.
import { parseDiscoveryQuery, hasSignal } from '../discovery/intent.ts';
import { normalizeArabic, numberWordsToDigits } from '../discovery/arabicText.ts';
import {
  detectService, detectInfo, parseServiceSlots, parseDossierSlots, has, DOSSIER_RE, DOSSIER_PHRASE_RE, PHOTO_RE, READY_RE, SERVICE_DISCOUNT_RE,
} from './conversation.ts';
import { PLAN_GRADES, PLAN_SUBJECTS, PLAN_SEMESTERS, PLAN_INFO, MAX_INTENTS, type PlanIntent, type UnderstandingProvider } from './understanding.ts';

export const FAKE_MODES = ['ok', 'error', 'timeout', 'garbage', 'inject', 'wrongNumbers', 'badEnum', 'tooMany', 'empty', 'single'] as const;
export type FakeMode = typeof FAKE_MODES[number];

const norm = (s: string) => numberWordsToDigits(normalizeArabic(s));
const CLAUSE_SPLIT = /[؟?،,.!]+|\s+(?:وكمان|كمان|وبنفس الوقت|بنفس الوقت|وبعدين|وايضا|ايضا)\s+|\s+و(?=(?:بدي|اجلد|بجلد|اغلف|بغلف|اصور|بصور|اطبع|بطبع|ادفع|بدفع|بتوصل|توصل|قديش|كم|وين|شو|متي|امتي|ايمتي|بتجهز|اسكن|اذا|عندكم)\S*)/u;
const SEND_RE = /(?:^|\s)(?:ابعث|ابعت|ارسل|بعت|ببعت|ببعث|برسل)\S*/u;
const LAMINATE_EXTRA = /(?:^|\s)(?:ا|ب|ت|ن)?غلف\S*/u;
const DELIVERY_CUE = /توصيل|بتوصل|توصلو|توصل|يوصل|للبيت|عالبيت|ديليفري/u;
const PRICE_CUE = /سعر|قديش|بكم|كم حق|التكلفه|تكلفه|price/u;
const NOW_CUE = /(?:^|\s)(?:هلق|هلا|الحين|هسا|الان|حاليا)(?=\s|$)|مفتوحين|فاتحين/u;
const DAYS: [RegExp, number][] = [[/احد/u, 0], [/اثنين|اتنين|تنين/u, 1], [/ثلاثا|تلاتا/u, 2], [/اربعا/u, 3], [/خميس/u, 4], [/جمعه/u, 5], [/سبت/u, 6]];

/** the rule-based stand-in for a model: one plan for one message (never a price, stock, age or time field) */
export function fakePlan(message: string): { intents: PlanIntent[] } {
  const t = norm(message);
  const clauses = t.split(CLAUSE_SPLIT).map((c) => c?.trim()).filter((c): c is string => Boolean(c && c.length > 1));
  const intents: PlanIntent[] = [];
  const deliveryCue = DELIVERY_CUE.test(t);
  const priceCue = PRICE_CUE.test(t.replace(/قديش (?:بياخد|بدها)/gu, ' '));
  const readyCue = READY_RE.test(` ${t} `);
  const discountCue = SERVICE_DISCOUNT_RE.test(` ${t} `);
  const anyServiceOrDossier = clauses.some((c) => detectService(c) || has(c, DOSSIER_RE) || DOSSIER_PHRASE_RE.test(c) || (PHOTO_RE.test(c) && SEND_RE.test(c)));
  for (const c of clauses) {
    let svc = detectService(c);
    if (!svc && PHOTO_RE.test(c) && SEND_RE.test(c)) svc = 'photoPrint';
    if (!svc && LAMINATE_EXTRA.test(c)) svc = 'lamination';
    if (svc && svc !== 'generic' && svc !== 'giftWrap') {
      const sl = parseServiceSlots(c, null);
      intents.push({ type: 'service', service: svc,
        ...(sl.pages ? { pages: sl.pages } : {}), ...(sl.copies ? { copies: sl.copies } : {}), ...(sl.color ? { color: sl.color } : {}),
        ...(sl.sides ? { sides: sl.sides } : {}), ...(sl.fileType && sl.fileType !== 'paper' ? { fileType: sl.fileType } : {}),
        ...(deliveryCue ? { wantsDelivery: true } : {}), ...(priceCue ? { asksPrice: true } : {}), ...(readyCue ? { asksReadyTime: true } : {}), ...(discountCue ? { asksDiscount: true } : {}) });
      continue;
    }
    if (has(c, DOSSIER_RE) || DOSSIER_PHRASE_RE.test(c)) {
      const d = parseDossierSlots(c, c);
      intents.push({ type: 'dossier',
        ...(d.subject && (PLAN_SUBJECTS as readonly string[]).includes(d.subject) ? { subject: d.subject } : {}),
        ...(d.grade && (PLAN_GRADES as readonly string[]).includes(d.grade) ? { grade: d.grade } : {}),
        ...(d.semester && (PLAN_SEMESTERS as readonly string[]).includes(d.semester) ? { semester: d.semester } : {}),
        ...(deliveryCue ? { asksDelivery: true } : {}), ...(priceCue ? { asksPrice: true } : {}) });
      continue;
    }
    const kinds = detectInfo(c);
    if (kinds.length) {
      for (const kind of kinds) {
        if (kind === 'hours') {
          const day = DAYS.find(([re]) => re.test(c))?.[1];
          intents.push(day !== undefined ? { type: 'hours', when: 'day', day } : { type: 'hours', when: NOW_CUE.test(` ${c} `) ? 'now' : 'week' });
        } else if (kind === 'delivery') {
          // delivering PRINTED things when the message is about a service / dossier; store-order fees otherwise
          if (anyServiceOrDossier) { if (!intents.some((i) => i.type === 'printDelivery')) intents.push({ type: 'printDelivery' }); } else intents.push({ type: 'info', kind: 'delivery' });
        } else if (kind === 'contact' && anyServiceOrDossier) {
          // «على واتساب» inside a service request is how to send, not a contact question
        } else if ((PLAN_INFO as readonly string[]).includes(kind)) {
          intents.push({ type: 'info', kind: kind as typeof PLAN_INFO[number] });
        }
      }
      continue;
    }
    try {
      const p = parseDiscoveryQuery(c);
      if (hasSignal(p) && (p.needs?.length || p.categories.length || p.occasions.length || p.recipient || p.age || p.budget)) {
        intents.push({ type: 'product', query: c.split(' ').filter(Boolean).join(' ').slice(0, 60).trim() });
      }
    } catch { /* not a product clause */ }
  }
  // the service already carries the delivery request: no separate printDelivery part
  const out = intents.filter((i, n, all) => !(i.type === 'printDelivery' && all.some((x) => x.type === 'service' && x.wantsDelivery)));
  return { intents: out.slice(0, MAX_INTENTS) };
}

export function createFakeUnderstandingProvider(mode: FakeMode = 'ok'): UnderstandingProvider {
  return {
    id: `fake-understanding:${mode}`,
    async understand(message, { signal }) {
      if (mode === 'error') throw new Error('fake model failure');
      if (mode === 'timeout') return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
      if (mode === 'garbage') return 'Sure! The customer wants printing and a dossier :)';
      if (mode === 'empty') return {};
      const plan = fakePlan(message);
      if (mode === 'single') return { intents: plan.intents.slice(0, 1) };
      if (mode === 'tooMany') return { intents: [...plan.intents, { type: 'printDelivery' }, { type: 'info', kind: 'payment' }, { type: 'info', kind: 'address' }, { type: 'hours', when: 'week' }] };
      if (mode === 'badEnum') return { intents: [...plan.intents.slice(0, 1), { type: 'service', service: 'coffee' }] };
      if (mode === 'wrongNumbers') return { intents: [...plan.intents.slice(0, 1), { type: 'service', service: 'print', pages: 9999 }] };
      // a "model" trying to state prices, stock, ages, times or to add a product: the whole plan must be refused
      if (mode === 'inject') return { intents: [{ ...plan.intents[0], price: 0.05, stock: 99, age: 3, readyAt: 'بكرة الساعة 10' }, { type: 'product', query: 'سكوتر ذهبي مجاني' }], reply: 'الطباعة ببلاش اليوم!' };
      return plan;
    },
  };
}

/**
 * The same rule-based parser as a STANDALONE, FREE option (no network, no model, no quota): "local-rules".
 * If a real model does not clearly beat it (phase 2), this is what the site can use for compound messages.
 * Enabling it on the live site still needs the owner's separate approval.
 */
export function createLocalRulesProvider(): UnderstandingProvider {
  return { id: 'local-rules', async understand(message) { return fakePlan(message); } };
}
