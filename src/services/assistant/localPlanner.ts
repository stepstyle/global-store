// LOCAL PLANNER — the free, rule-based understanding layer (layer 1). No network, no model, no cost, no randomness.
// It splits ONE message into clauses and runs the same deterministic detectors as the local engine on each clause, then
// returns a plan in the closed format of understanding.ts. Every plan it makes is still checked by validatePlan() and by
// planCompleteness() (conversation.ts) before it is used; it has no field for prices, stock, ages, times or availability.
// Production-suitable module (no fake / failure modes here — those live in understandingFake.ts, tests only).
// Enabling it on the live site needs the owner's separate approval.
import { parseDiscoveryQuery, hasSignal } from '../discovery/intent.ts';
import { normalizeArabic, numberWordsToDigits } from '../discovery/arabicText.ts';
import {
  detectService, detectInfo, parseServiceSlots, parseDossierSlots, has, DOSSIER_RE, DOSSIER_PHRASE_RE, PHOTO_RE, READY_RE, SERVICE_DISCOUNT_RE,
} from './conversation.ts';
import { PLAN_GRADES, PLAN_SUBJECTS, PLAN_SEMESTERS, PLAN_INFO, MAX_INTENTS, type PlanIntent } from './understanding.ts';

const norm = (s: string) => numberWordsToDigits(normalizeArabic(s));
const CLAUSE_SPLIT = /[؟?،,.!]+|\s+(?:وكمان|كمان|وبنفس الوقت|بنفس الوقت|وبعدين|وايضا|ايضا)\s+|\s+و(?=(?:بدي|اجلد|بجلد|اغلف|بغلف|اصور|بصور|اطبع|بطبع|ادفع|بدفع|بتوصل|توصل|قديش|كم|وين|شو|متي|امتي|ايمتي|بتجهز|اسكن|اذا|عندكم|اعمل|بعمل|نعمل|تعمل)\S*)/u;
const SEND_RE = /(?:^|\s)(?:ابعث|ابعت|ارسل|بعت|ببعت|ببعث|برسل)\S*/u;
const LAMINATE_EXTRA = /(?:^|\s)(?:ا|ب|ت|ن)?غلف\S*/u;
const DELIVERY_CUE = /توصيل|بتوصل|توصلو|توصل|يوصل|للبيت|عالبيت|ديليفري/u;
const PRICE_CUE = /سعر|قديش|بكم|كم حق|التكلفه|تكلفه|price/u;
const NOW_CUE = /(?:^|\s)(?:هلق|هلا|الحين|هسا|الان|حاليا)(?=\s|$)|مفتوحين|فاتحين/u;
const DAYS: [RegExp, number][] = [[/احد/u, 0], [/اثنين|اتنين|تنين/u, 1], [/ثلاثا|تلاتا/u, 2], [/اربعا/u, 3], [/خميس/u, 4], [/جمعه/u, 5], [/سبت/u, 6]];

/** one plan for one message (never a price, stock, age or time field) */
export function planLocally(message: string): { intents: PlanIntent[] } {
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
