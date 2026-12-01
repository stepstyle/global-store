// The library assistant's conversation engine (local, deterministic; no network).
//
// One customer message -> { next session, reply }. The session is a SHORT in-memory context for this chat only
// (never stored, never sent anywhere): the current topic and the details the customer already gave, so
//   "بدي هدية" -> "لبنت" -> "عمرها 3 سنين" -> "بحدود 5 دنانير"   is ONE request, and
//   "طيب عندكم تصوير؟"                                          switches to the printing service without mixing them.
//
// Topics:
//   product  — the store's discovery engine (src/services/discovery) ranks REAL products only; ages only when the owner
//              approved them; 2–4 suggestions; nothing out of stock or over budget.
//   service  — printing / photocopying / ID copies / photo printing / lamination / binding / scanning. Whether a
//              service exists and its price come ONLY from the owner's knowledge (knowledge.ts); otherwise the
//              assistant says it is not confirmed and prepares a WhatsApp message. The site never receives files.
//   dossier  — dossiers / summaries / tawjihi material: listed products first; otherwise asks the missing details and
//              prepares a WhatsApp availability question. Never says an unlisted dossier exists or promises copies.
//   info     — delivery, payment, returns, address, hours, contact, how to order (confirmed facts only).
// The assistant never creates orders, never sends messages, never asks for files on the site.
import { normalizeArabic, numberWordsToDigits } from '../discovery/arabicText.ts';
import { parseDiscoveryQuery, hasSignal, validateQuery, DiscoveryInputError } from '../discovery/intent.ts';
import { discoverWithIntent, discoverProducts } from '../discovery/index.ts';
import { buildCatalog } from '../discovery/catalog.ts';
import { formatAge } from '../discovery/ranking.ts';
import type { AgeRegistry } from '../discovery/ageRegistry.ts';
import type { IntentProvider } from '../discovery/provider.ts';
import type { DiscoveryIntent, DiscoveryResult, Recipient } from '../discovery/types.ts';
import type { ServiceId, StoreKnowledge } from './knowledge.ts';
import { SERVICE_PRICE_ANSWER } from './knowledge.ts';
import { validatePlan, redactForModel, DUAL_FOR, type PlanIntent, type TurnPlan, type UnderstandingProvider } from './understanding.ts';
import { WA_MAX_TEXT } from './whatsapp.ts';
import { ammanDay, dayLineAr, weekLinesAr, openStatus, formatTimeAr, DAY_NAMES_AR } from './hours.ts';
import { waLink, waText } from './whatsapp.ts';

// ------------------------------------------------------------------ public types
export type Topic = 'product' | 'service' | 'dossier' | 'info';
export type InfoKind = 'delivery' | 'payment' | 'returns' | 'address' | 'hours' | 'contact' | 'order' | 'discount' | 'privacy' | 'services';

export interface ShownProduct { id: string; name: string; nameEn: string; image: string; price: number; ageLabel: string | null }
export interface AssistantAction { kind: 'whatsapp' | 'link' | 'tel' | 'map'; label: string; href: string; primary?: boolean }
export interface AssistantReply {
  topic: Topic | 'greeting' | 'help' | 'multi';
  text: string;
  /** extra short lines (notes, honest limits) */
  notes: string[];
  products: ShownProduct[];
  question: { text: string; options: string[] } | null;
  actions: AssistantAction[];
  engine: 'local' | 'ai+local' | 'understanding+local';
  /** why the understanding layer was asked (evaluation / diagnostics only) */
  route?: 'compound' | 'low-confidence' | 'local-plan' | 'local-plan-fallback';
  /** which layer produced the plan and what happened to the model call (diagnostics only, no text) */
  trace?: UnderstandingTrace;
}

type Slot = 'recipient' | 'age';
interface ProductCtx {
  intent: DiscoveryIntent;
  gift: boolean;
  asked: Slot[];
}
type ServiceSlot = 'kind' | 'pages' | 'copies' | 'color' | 'sides' | 'fulfilment';
interface ServiceCtx {
  kind: ServiceId | 'giftWrap' | null;
  pages: number | null;
  copies: number | null;
  color: 'color' | 'bw' | null;
  size: string | null;
  sides: 1 | 2 | null;
  finishing: ('binding' | 'lamination')[];
  fulfilment: 'pickup' | 'delivery' | null;
  fileType: 'pdf' | 'word' | 'image' | 'paper' | null;
  asked: ServiceSlot[];
  introduced: ServiceId | 'giftWrap' | null;
  /** where the printed result should go (a governorate / city from a closed list; never a street or an address) */
  destination?: string | null;
}
type DossierSlot = 'subject' | 'grade' | 'semester';
interface DossierCtx {
  kind: string | null;
  subject: string | null;
  grade: string | null;
  branch: string | null;
  teacher: string | null;
  semester: string | null;
  asked: DossierSlot[];
  introduced: boolean;
  /** the customer asked for this dossier to be delivered (+ where, closed list) — printed-material delivery, NOT store-order fees */
  delivery?: boolean;
  destination?: string | null;
}

// ------------------------------------------------------------------ delivery destination (closed list)
// Governorates / main cities only: enough for the store to answer, never an address (a street or a neighbourhood is
// not captured — the library asks for it on WhatsApp). Matched on normalized text, with «ل / ع / عال / على / لل / ب».
const DESTINATIONS: [string, string][] = [
  ['عمان', 'عمّان'], ['اربد', 'إربد'], ['الزرقا|زرقا', 'الزرقاء'], ['الرصيفه|رصيفه', 'الرصيفة'], ['السلط|سلط', 'السلط'],
  ['مادبا|مأدبا', 'مادبا'], ['جرش', 'جرش'], ['عجلون', 'عجلون'], ['المفرق|مفرق', 'المفرق'], ['الكرك|كرك', 'الكرك'],
  ['الطفيله|طفيله', 'الطفيلة'], ['معان', 'معان'], ['العقبه|عقبه', 'العقبة'], ['الرمثا|رمثا', 'الرمثا'], ['الاغوار|الشونه', 'الأغوار'],
];
const DEST_RES: [RegExp, string][] = DESTINATIONS.map(([alt, name]) => [new RegExp(`(?:^|\\s)(?:علي\\s+|علی\\s+|على\\s+|عال|عل|لل|ل|ع|بال|ب)?(?:${alt})(?=\\s|$)`, 'u'), name]);
export function detectDestination(t: string): string | null {
  for (const [re, name] of DEST_RES) if (re.test(t)) return name;
  return null;
}
// what is left of a message once the destination and delivery / filler words are removed: empty = «just where to»
const DELIVERY_FILLER = /(?:^|\s)(?:و|طيب|طب|بس|لو سمحت|الله يخليك|بدي|بدنا|ياها|ياه|ياهم|اياها|اياه|التوصيل|توصيل|توصيلها|توصيله|يكون|تكون|هي|هو|لعند|عند|البيت|للبيت|عالبيت|بالله)(?=\s|$)/gu;
function onlyDestination(t: string): boolean {
  let rest = ` ${t} `;
  for (const [re] of DEST_RES) rest = rest.replace(re, ' ');
  return rest.replace(DELIVERY_FILLER, ' ').trim() === '';
}
// the customer explicitly means an order of PRODUCTS from the online store (then the store's delivery policy applies)
const STORE_ORDER_RE = /طلبات المتجر|طلب(?:يه|يتي)? (?:من )?(?:المتجر|الموقع)|المنتجات|مشترياتي|الاوردر|اوردر|طلبات الموقع|السله/u;
// ------------------------------------------------------------------ a bare day («الخميس», «والجمعة؟», «طيب بكرا؟»)
const BARE_DAY_FILLER = new Set(['و', 'طيب', 'طب', 'بس', 'يوم', 'ويوم', 'وال', 'عن', 'شو', 'وشو', 'ومتى', 'متى', 'متي', 'وبالنسبه', 'بالنسبه', 'ل', 'هاد', 'هذا']);
const BARE_DAYS: [RegExp, string][] = [
  [/^(?:ال)?احد$/u, 'الأحد'], [/^(?:ال)?(?:اثنين|اتنين|تنين)$/u, 'الإثنين'], [/^(?:ال)?(?:ثلاثا|تلاتا|ثلاثاء)$/u, 'الثلاثاء'],
  [/^(?:ال)?(?:اربعا|اربعاء)$/u, 'الأربعاء'], [/^(?:ال)?خميس$/u, 'الخميس'], [/^(?:ال)?جمعه$/u, 'الجمعة'], [/^(?:ال)?سبت$/u, 'السبت'],
  [/^(?:بكرا|بكره|بكرة)$/u, 'بكرا'], [/^اليوم$/u, 'اليوم'],
];
/** the day a message consists of (+ fillers only), or null */
export function bareDay(t: string): { label: string; norm: string } | null {
  const tokens = t.split(' ').filter(Boolean).map((w) => (w.length > 2 && w.startsWith('و') && !BARE_DAY_FILLER.has(w) ? w.slice(1) : w)).filter((w) => !BARE_DAY_FILLER.has(w));
  if (tokens.length !== 1) return null;
  for (const [re, label] of BARE_DAYS) if (re.test(tokens[0])) return { label: label === 'بكرا' || label === 'اليوم' ? label : `يوم ${label}`, norm: tokens[0] };
  return null;
}

/** «لإربد», «للزرقاء», «لعمّان» */
const toPlace = (name: string) => (name.startsWith('ال') ? `لل${name.slice(2)}` : `ل${name}`);

/**
 * The dossier already in the session, when the new details do not contradict it (same subject / grade / term or not
 * said). A different subject or grade = a new dossier request.
 */
function continueDossier(s: AssistantSession, slots: Partial<DossierCtx>): DossierCtx | null {
  if (!s.dossier) return null;
  // a different SUBJECT or GRADE is another dossier (never mixed into the previous one), in focus or not
  const conflict = (['subject', 'grade'] as const).some((key) => slots[key] != null && s.dossier![key] != null && s.dossier![key] !== slots[key]);
  if (conflict) return null;
  if (s.focus === 'dossier') return s.dossier;
  const same = (['kind', 'branch', 'semester', 'teacher'] as const)
    .every((key) => slots[key] == null || s.dossier![key] == null || s.dossier![key] === slots[key]);
  return same ? s.dossier : null;
}
export interface AssistantSession {
  /** the topic follow-up answers belong to (info questions do not change it) */
  focus: Topic | null;
  product: ProductCtx | null;
  service: ServiceCtx | null;
  dossier: DossierCtx | null;
  turns: number;
  /** the turn of the last opening-hours answer: a bare «الخميس» / «والجمعة؟» / «طيب بكرا؟» right after it asks for that day */
  lastHoursTurn?: number;
}
export const MAX_TURNS = 60;

export function newSession(): AssistantSession {
  return { focus: null, product: null, service: null, dossier: null, turns: 0 };
}

export interface AssistantContext {
  products: readonly unknown[];
  knowledge: StoreKnowledge;
  ages?: AgeRegistry;
  /** optional AI intent provider (products only); any failure falls back to the local engine */
  provider?: IntentProvider | null;
  /** the current instant (tests); default: now. Only used for the hours / open-now answer */
  now?: Date;
  /** optional understanding provider for COMPOUND messages (phase 1: a local fake only); any problem -> local engine */
  understanding?: UnderstandingProvider | null;
  understandingTimeoutMs?: number;
  /** layer 1: a free local planner (the rule parser) — used before the model, and as its fallback */
  localPlanner?: ((message: string) => unknown) | null;
}

export const RESULT_LIMIT = 4;
export const START_OPTIONS = Object.freeze(['بدي هدية', 'طباعة أو تصوير', 'دوسيات وتوجيهي', 'التوصيل والدفع']);

// ------------------------------------------------------------------ text helpers
export const norm = (s: string) => numberWordsToDigits(normalizeArabic(s));
export const has = (t: string, re: RegExp) => re.test(` ${t} `);
const W = (alts: string) => new RegExp(`(?:^|\\s)(?:${alts})(?=\\s|$)`, 'u');
/** a word that starts with one of the stems (Arabic prefixes و/ب/ل/ف allowed): "بنطبع" "اطبعهم" "للطباعه" */
const STEM = (alts: string) => new RegExp(`(?:^|\\s)(?:و|ف)?(?:ب|ل|لل|ال|بال)?(?:${alts})[\\p{L}]*`, 'u');
const jod = (n: number) => (Number.isInteger(n) ? `${n}` : `${n}`.replace(/(\.\d*?)0+$/, '$1'));
const dinars = (n: number) => `${jod(n)} ${n >= 3 && n <= 10 && Number.isInteger(n) ? 'دنانير' : 'دينار'}`;

// ------------------------------------------------------------------ detection
const RESET_RE = W('محادثه جديده|طلب جديد|من جديد|ابدا من جديد|نبدا من جديد|امسح المحادثه|reset|restart');
const GREET_RE = W('مرحبا|مرحبتين|هلا|اهلا|هاي|السلام عليكم|سلام عليكم|صباح الخير|مسا الخير|مساء الخير|hi|hello');
const THANKS_RE = W('شكرا|يسلمو|يسلموا|مشكور|مشكوره|يعطيك العافيه|thanks|thank you');

export const PRINT_RE = STEM('اطبع|نطبع|يطبع|تطبع|طباعه|طبع|برنت|print');
export const PRINTED_RE = STEM('مطبوع');
export const COPY_RE = new RegExp(`(?:^|\\s)(?:و|ف)?(?:ب|ل|لل|ال|بال)?(?:تصوير|اصور|نصور|يصور|صورلي|فوتوكوبي|كوبي|photocopy|xerox|copy)[\\p{L}]*`, 'u');
export const ID_RE = W('هويه|الهويه|هويتي|هويات|جواز|الجواز|جواز السفر|شهاده ميلاد|دفتر عائله|بطاقه شخصيه|اوراق ثبوتيه|وثيقه|وثايق|الوثايق|وثائق|id');
export const PHOTO_RE = new RegExp(`(?:^|\\s)(?:ال|بال|و)?(?:صور|صوره|صورتين|صوري|photos?|jpg|png)(?=\\s|$)|بالجوال|من الجوال|عالجوال|عالموبايل|بالموبايل`, 'u');
// verb forms «بتغلفوا» / «بتجلدوا» (not «غلاف» / «جلد» = a cover / leather: product words)
export const LAMINATION_RE = STEM('تغليف|تلبيس|لمنيشن|laminat|تغلف|بتغلف|نغلف|بنغلف|اغلف|بغلف');
export const BINDING_RE = STEM('تجليد|اجلد|بجلد|تكعيب|سبايرل|spiral|binding|تجلد|بتجلد|نجلد|بنجلد|يجلد');
export const SCAN_RE = STEM('سكانر|سكان|scan') ;
export const SCAN2_RE = /مسح ضوئي/u;
export const SEND_FILE_RE = /(?:ابعت|ابعث|ارسل|ابعتلكم|ابعثلكم|بعتلكم|برسل|ابعت لكم)[\p{L}\s]{0,12}ملف|ملف (?:pdf|وورد|word|للطباعه)|(?:^|\s)(?:pdf|بي دي اف|وورد|word|docx?)(?=\s|$)/u;
export const GIFT_RE = W('هديه|هدايا|هديتي');
/** «نسخة عن شهادة الميلاد» / «نسختين من الهوية» = a photocopy */
export const COPY_OF_RE = /(?:^|\s)(?:نسخه|نسختين|نسخ|كوبي)\s+(?:عن|من|طبق)(?=\s|$)/u;
/** «متى بتجهزوا؟» / «قديش بياخد وقت؟» / «عالسريع»: a READY-TIME question — never answered with a time */
export const READY_RE = /(?:متي|امتي|ايمتي)\s+(?:بتجهز|بيجهز|بتخلص|بتخلصو|جاهز|بيكون جاهز|بتكون جاهز|بستلم|بقدر استلم)|قديش بياخد|كم بياخد|بياخد وقت|بتاخد وقت|قديش بدها|كم بدها|وقت التجهيز|مده التجهيز|(?:^|\s)(?:عالسريع|مستعجل|مستعجله|بسرعه)(?=\s|$)|نفس اليوم|(?:^|\s)(?:بتجهزو|بتخلصو)\S*|خلال (?:ساعه|ساعتين|يوم|\d+)/u;
export const READY_ANSWER = 'موعد التجهيز بيعتمد على حجم طلبك وتفاصيله، والمكتبة بتأكدلك الموعد على واتساب قبل التنفيذ.';
/** discount / "free" about a SERVICE: answered with the approved price sentence, nothing promised */
export const SERVICE_DISCOUNT_RE = /(?:^|\s)(?:ال)?(?:خصم|خصومات|تخفيض|تنزيل|عرض|عروض)(?=\s|$)|ارخص|ببلاش|مجان|(?:^|\s)free(?=\s|$)|discount/u;

export const DOSSIER_RE = STEM('دوسي|ملزم|ملازم|مكثف|ملخص');
// normalizeArabic turns «ئ» into «ي»: «أسئلة» reaches these patterns as «اسيله»
export const DOSSIER_PHRASE_RE = /اوراق عمل|ورق عمل|اس[يئ]له وزاره|اس[يئ]له الوزاره|اس[يئ]له سنوات|بنك اس[يئ]له|امتحانات سابقه|نماذج امتحان|بنك اسئله|كتب? (?:مدرسي|مدرسيه|المدرسه|المنهاج|الوزاره)|كتب? (?:لل)?(?:صف|توجيهي)/u;

const INFO_RES: [InfoKind, RegExp][] = [
  ['delivery', /توصيل|بتوصل|توصلو|بيوصل|يوصل|توصلي|شحن|ديليفري|delivery|لباب البيت/u],
  ['payment', /(?:^|\s)(?:ب|و)?(?:الدفع|دفع|ادفع|بدفع|تدفع|كليك|cliq|كاش|فيزا|زين كاش|تحويل)(?=\s|$)/u],
  ['returns', /ارجاع|ترجيع|استرجاع|استبدال|ابدل|بدل المنتج|ارجع المنتج|ارجعه|برجعه|برجعها|بقدر ارجع|بترجعو|ضمان|خربان|خربانه|معطل|تالف|عطل مصنعي/u],
  ['address', /وين محلكم|وين المكتبه|وين مكانكم|وينكم|وين موقعكم|عنوان|موقعكم|لوكيشن|location|كيف اوصلكم|خريطه/u],
  // not a bare «ساعات» / «ساعة»: the store sells clocks («ساعة مكتب»)
  // the VERB «بتداوم / بتداوموا / تداوموا / مداومين» (= «are you open?») contains «داوم», not the noun «دوام»
  ['hours', /دوام|(?:^|\s)و?(?:ب|بت|ت|بي|بن|ن|م)?داوم(?:و|وا|ين|ون|ي)?(?=\s|$)|ساعات الدوام|ساعات العمل|ساعات دوام|بتفتحو|فاتحين|مفتوحين|مفتوحه|بتسكرو|مسكرين|امتي بتفتح|اوقات العمل|اوقات الدوام|بتفتح|بتسكر|(?:^|\s)(?:ب|بت|ت|بي)?فتحوا?(?=\s|$)|للساعه كم|لحد اي ساعه|لاي ساعه|لايمتي|لحد ايمتي|ليله (?:ال)?(?:خميس|جمعه|سبت|احد)|opening hours|open now|working hours/u],
  ['contact', /رقمكم|رقم التلفون|رقم الهاتف|تلفون|واتس|اتصل|تواصل|ايميل|email/u],
  ['order', /كيف اطلب|طريقه الطلب|كيف بطلب|كيف بدي اطلب|اعمل طلب|كيف اشتري|طريقه الشرا/u],
  ['discount', /(?:^|\s)(?:ال)?(?:خصم|خصومات)(?=\s|$)/u],
  ['privacy', /خصوصيه|بياناتي|معلوماتي الشخصيه/u],
  ['services', /(?:^|\s)(?:ال)?خدمات(?:كم)?(?=\s|$)|شو بتقدمو|شو بتعملو|services/u],
];

export function detectInfo(t: string): InfoKind[] {
  return INFO_RES.filter(([, re]) => re.test(t)).map(([k]) => k);
}

/** which service the message names (null = none) */
export function detectService(t: string): ServiceId | 'giftWrap' | 'generic' | null {
  const print = has(t, PRINT_RE) || has(t, PRINTED_RE) || SEND_FILE_RE.test(t);
  const copy = has(t, COPY_RE) || COPY_OF_RE.test(t);
  if (has(t, LAMINATION_RE)) return GIFT_RE.test(t) ? 'giftWrap' : 'lamination';
  if (has(t, BINDING_RE)) return 'binding';
  if (has(t, SCAN_RE) || SCAN2_RE.test(t)) return 'scan';
  if ((copy || print) && ID_RE.test(t)) return 'idCopy';
  if (print && PHOTO_RE.test(t)) return 'photoPrint';
  if (copy) return 'copy';
  if (print) return 'print';
  return null;
}

// ------------------------------------------------------------------ service slots
export function parseServiceSlots(t: string, lastAsked: ServiceSlot | null): Partial<ServiceCtx> {
  const s: Partial<ServiceCtx> = {};
  const pages = /(\d+)\s*(?:ورقه|ورقات|اوراق|ورق|صفحه|صفحات|صفح|صوره|صور|pages?|sheets?)(?=\s|$)/u.exec(t);
  if (pages) s.pages = Number(pages[1]);
  const copies = /(\d+)\s*(?:نسخه|نسخ|نسخات|copies|copy)(?=\s|$)/u.exec(t);
  if (copies) s.copies = Number(copies[1]);
  else if (/نسخه (?:وحده|واحده)/u.test(t)) s.copies = 1;
  if (/صوره (?:وحده|واحده)/u.test(t)) s.pages = 1;
  else if (/(?:^|\s)نسختين(?=\s|$)/u.test(t)) s.copies = 2;
  // the Arabic dual = 2, closed list only (DUAL_FOR; «وجهين» is two-sided, not a quantity)
  if (s.pages === undefined && DUAL_FOR.pages.test(t)) s.pages = 2;
  if (s.copies === undefined && DUAL_FOR.copies.test(t)) s.copies = 2;
  const bare = /^(\d{1,4})$/.exec(t.trim());
  if (bare && lastAsked === 'pages') s.pages = Number(bare[1]);
  if (bare && lastAsked === 'copies') s.copies = Number(bare[1]);
  if (/ملون|بالالوان|الوان|كلر|كالر|colou?r/u.test(t)) s.color = 'color';
  if (/ابيض و ?اسود|اسود و ?ابيض|(?:^|\s)اسود(?=\s|$)|(?:^|\s)bw(?=\s|$)|black/u.test(t) || (lastAsked === 'color' && /(?:^|\s)عادي(?=\s|$)/u.test(t))) s.color = 'bw';
  const size = /(?:^|\s)(a[3-6])(?=\s|$)/u.exec(t);
  if (size) s.size = size[1].toUpperCase();
  if (/(?:^|\s)4\s*[x×*]\s*6(?=\s|$)/u.test(t)) s.size = '4×6';
  if (/وجهين|الوجهين|دبل|double|duplex|وجه وظهر|ظهر ووجه/u.test(t)) s.sides = 2;
  else if (/وجه واحد|وجه وحد|single/u.test(t) || (lastAsked === 'sides' && /(?:^|\s)وجه(?=\s|$)/u.test(t))) s.sides = 1;
  const fin: ('binding' | 'lamination')[] = [];
  if (has(t, BINDING_RE)) fin.push('binding');
  if (has(t, LAMINATION_RE) && !GIFT_RE.test(t)) fin.push('lamination');
  if (fin.length) s.finishing = fin;
  if (/توصيل|توصلو|وصلو|للبيت|عالبيت|ديليفري|delivery/u.test(t)) s.fulfilment = 'delivery';
  if (/استلم|استلام|باجي|بمر|بمرق|من المحل|من المكتبه|بالمحل|عالمكتبه|pickup/u.test(t)) s.fulfilment = 'pickup';
  if (/(?:^|\s)(?:pdf|بي دي اف)(?=\s|$)/u.test(t)) s.fileType = 'pdf';
  else if (/(?:^|\s)(?:وورد|word|docx?)(?=\s|$)/u.test(t)) s.fileType = 'word';
  else if (PHOTO_RE.test(t)) s.fileType = 'image';
  return s;
}

const SERVICE_PLAN: Record<ServiceId, ServiceSlot[]> = {
  print: ['pages', 'color', 'sides', 'fulfilment'],
  copy: ['pages', 'color', 'sides', 'fulfilment'],
  idCopy: ['copies', 'color', 'fulfilment'],
  photoPrint: ['pages', 'fulfilment'],
  lamination: ['pages', 'fulfilment'],
  binding: ['pages', 'fulfilment'],
  scan: ['pages'],
};
const SERVICE_Q: Record<ServiceSlot, { text: string; options: string[] }> = {
  kind: { text: 'شو الخدمة اللي بدك إياها؟', options: ['طباعة ملف', 'تصوير أوراق', 'تصوير هوية', 'طباعة صور'] },
  pages: { text: 'كم ورقة تقريبًا؟', options: ['5 ورقات', '10 ورقات', '20 ورقة', '50 ورقة', '100 ورقة'] },
  copies: { text: 'كم نسخة بدك؟', options: ['نسخة وحدة', '2 نسخ', '3 نسخ'] },
  color: { text: 'ملون ولا أبيض وأسود؟', options: ['ملون', 'أبيض وأسود'] },
  sides: { text: 'وجه واحد ولا وجهين؟', options: ['وجه واحد', 'وجهين'] },
  fulfilment: { text: 'بتستلمه من المكتبة ولا بدك توصيل؟', options: ['استلام من المكتبة', 'توصيل'] },
};
const GIFT_WRAP_NAME = 'تغليف الهدايا';
const PHOTO_COUNT_Q = { text: 'كم صورة؟', options: ['صورة وحدة', '5 صور', '10 صور', '20 صورة'] };

function serviceName(k: StoreKnowledge, kind: ServiceId | 'giftWrap'): string {
  return kind === 'giftWrap' ? GIFT_WRAP_NAME : k.services[kind].nameAr;
}

function serviceSummary(s: ServiceCtx, k: StoreKnowledge): string[] {
  const d: string[] = [];
  if (s.kind) d.push(`الخدمة: ${serviceName(k, s.kind)}`);
  if (s.fileType) d.push(`نوع الملف: ${{ pdf: 'PDF', word: 'Word', image: 'صور', paper: 'أوراق' }[s.fileType]}`);
  if (s.pages) d.push(`${s.kind === 'photoPrint' ? 'عدد الصور' : 'عدد الأوراق'}: ${s.pages}`);
  if (s.copies) d.push(`عدد النسخ: ${s.copies}`);
  if (s.color) d.push(s.color === 'color' ? 'ملون' : 'أبيض وأسود');
  if (s.size) d.push(`الحجم: ${s.size}`);
  if (s.sides) d.push(s.sides === 2 ? 'وجهين' : 'وجه واحد');
  if (s.kind === 'lamination' || s.kind === 'binding') {
    const other = s.finishing.filter((f) => f !== s.kind);
    if (other.length) d.push(`وكمان: ${other.map((f) => k.services[f].nameAr).join('، ')}`);
  } else if (s.finishing.length) d.push(s.finishing.map((f) => (f === 'binding' ? 'مع تجليد' : 'مع تغليف')).join('، '));
  if (s.fulfilment) d.push(s.fulfilment === 'delivery' ? (s.destination ? `بدي توصيل ${toPlace(s.destination)}` : 'بدي توصيل') : 'استلام من المكتبة');
  return d;
}

// ------------------------------------------------------------------ dossier slots
const SUBJECTS: [RegExp, string][] = [
  [/رياضيات|رياضه? ?يات|ماث|math/u, 'رياضيات'], [/(?:^|\s)(?:ال)?عربي(?=\s|$)|لغه عربيه|اللغه العربيه/u, 'لغة عربية'],
  [/انجليزي|انكليزي|english|اللغه الانجليزيه/u, 'لغة إنجليزية'], [/فيزيا/u, 'فيزياء'], [/كيميا/u, 'كيمياء'], [/احيا|بيولوجي/u, 'أحياء'],
  [/علوم الارض|جيولوجيا/u, 'علوم الأرض'], [/(?:^|\s)(?:ال)?علوم(?=\s|$)/u, 'علوم'], [/تاريخ/u, 'تاريخ'], [/جغرافيا/u, 'جغرافيا'],
  [/تربيه اسلاميه|(?:^|\s)(?:ال)?دين(?=\s|$)|اسلاميه/u, 'تربية إسلامية'], [/حاسوب|كمبيوتر/u, 'حاسوب'], [/ثقافه ماليه/u, 'ثقافة مالية'],
  [/فرنسي/u, 'لغة فرنسية'], [/اجتماعيات/u, 'اجتماعيات'], [/تربيه وطنيه|(?:^|\s)(?:ال)?وطنيه(?=\s|$)/u, 'تربية وطنية'],
];
const GRADE_WORDS: [RegExp, string][] = [
  [/توجيهي|ثاني ثانوي|الثاني الثانوي/u, 'توجيهي'], [/حادي عشر|اول ثانوي|الاول الثانوي/u, 'الصف الحادي عشر'],
  [/(?:^|\s)(?:ال|لل)?عاشر(?=\s|$)/u, 'الصف العاشر'], [/(?:^|\s)(?:ال|لل)?تاسع(?=\s|$)/u, 'الصف التاسع'], [/(?:^|\s)(?:ال|لل)?(?:ثامن|تامن)(?=\s|$)/u, 'الصف الثامن'],
  [/(?:^|\s)(?:ال|لل)?سابع(?=\s|$)/u, 'الصف السابع'],
];
const BRANCH_RE = /(?:^|\s)(?:ال)?(علمي|ادبي|صناعي|زراعي|فندقي|تجاري|صحي)(?=\s|$)/u;
const BRANCH_AR: Record<string, string> = { علمي: 'علمي', ادبي: 'أدبي', صناعي: 'صناعي', زراعي: 'زراعي', فندقي: 'فندقي', تجاري: 'تجاري', صحي: 'صحي' };
const SEM_RE = /(?:الفصل|فصل)\s+(?:ال)?(اول|ثاني|تاني)/u;
const TEACHER_RE = /(?:^|\s)(?:ل|لل)?(?:الأستاذة|الاستاذة|الأستاذ|الاستاذ|أستاذة|استاذة|أستاذ|استاذ|المعلمة|المعلم|مستر|مس|الدكتور|دكتور)\s+([^\s؟?!.,،]+(?:\s+[^\s؟?!.,،]+)?)/u;
const TEACHER_STOP = /^(?:عندكم|عندك|في|بدي|لل?صف|صف|توجيهي|الفصل|فصل|رياضيات|عربي|انجليزي|فيزياء|كيمياء|احياء|علوم|مادة|ماده|تبع|للتوجيهي)$/u;

export function parseDossierSlots(raw: string, t: string): Partial<DossierCtx> {
  const d: Partial<DossierCtx> = {};
  const kind = /دوسي/u.test(t) ? 'دوسية' : /ملزم|ملازم/u.test(t) ? 'ملزمة' : /مكثف/u.test(t) ? 'مكثف' : /ملخص/u.test(t) ? 'ملخص'
    : /اوراق عمل|ورق عمل/u.test(t) ? 'أوراق عمل' : /اس[يئ]له|امتحانات|نماذج/u.test(t) ? 'أسئلة وامتحانات' : /كتب|كتاب/u.test(t) ? 'كتب' : null;
  if (kind) d.kind = kind;
  for (const [re, s] of SUBJECTS) if (re.test(t)) { d.subject = s; break; }
  for (const [re, g] of GRADE_WORDS) if (re.test(t)) { d.grade = g; break; }
  const gnum = /(?:الصف|صف|للصف)\s+(\d{1,2})(?=\s|$)/u.exec(t);
  if (!d.grade && gnum && +gnum[1] >= 1 && +gnum[1] <= 12) d.grade = +gnum[1] === 12 ? 'توجيهي' : `الصف ${gnum[1]}`;
  const b = BRANCH_RE.exec(t); if (b) d.branch = BRANCH_AR[b[1]];
  const sem = SEM_RE.exec(t); if (sem) d.semester = sem[1] === 'اول' ? 'الفصل الأول' : 'الفصل الثاني';
  const tm = TEACHER_RE.exec(raw.replace(/[؟?!]/g, ' '));
  if (tm) {
    const words = tm[1].split(/\s+/).filter(Boolean);
    while (words.length && TEACHER_STOP.test(normalizeArabic(words[words.length - 1]))) words.pop();
    if (words.length && !TEACHER_STOP.test(normalizeArabic(words[0]))) d.teacher = words.join(' ').slice(0, 40);
  }
  return d;
}

const DOSSIER_Q: Record<DossierSlot, { text: string; options: string[] }> = {
  subject: { text: 'لأي مادة؟', options: ['رياضيات', 'عربي', 'إنجليزي', 'فيزياء', 'كيمياء', 'أحياء'] },
  grade: { text: 'لأي صف؟', options: ['توجيهي', 'الصف الحادي عشر', 'الصف العاشر', 'الصف التاسع'] },
  semester: { text: 'لأي فصل؟', options: ['الفصل الأول', 'الفصل الثاني'] },
};

// ------------------------------------------------------------------ product helpers
const ADULT_RE = W('شخص كبير|لشخص كبير|كبير|كبيره|لكبير|امي|ابوي|ماما|بابا|زوجي|زوجتي|صاحبي|صاحبتي|صديقي|صديقتي|لصاحبي|لصاحبتي|لصديقي|لصديقتي|معلمتي|استاذي|لمعلمتي|لاستاذي|زميلي|زميلتي');
const KID_REC: readonly Recipient[] = ['child', 'girl', 'boy', 'baby'];
const GIFT_OCCASIONS = new Set(['gift', 'birthday', 'success', 'eid']);
const typeOf = (i: DiscoveryIntent) => (i.needs ?? []).map((n) => n.key).sort().join('|') || i.categories.slice().sort().join('|');
const hasType = (i: DiscoveryIntent) => Boolean((i.needs?.length ?? 0) || i.categories.length || i.subCategories.length);

function mergeProduct(prev: DiscoveryIntent | null, cur: DiscoveryIntent): DiscoveryIntent {
  if (!prev) return cur;
  const typeChanged = hasType(cur) && hasType(prev) && typeOf(cur) !== typeOf(prev);
  if (typeChanged) return cur;
  const take = hasType(cur) ? cur : prev;
  const u = <T,>(a: readonly T[], b: readonly T[]) => [...new Set([...a, ...b])];
  return {
    ...prev,
    query: `${prev.query} ${cur.query}`.slice(-300),
    normalized: `${prev.normalized} ${cur.normalized}`.slice(-300),
    budget: cur.budget ?? prev.budget,
    age: cur.age ?? prev.age,
    recipient: cur.recipient ?? prev.recipient,
    occasions: u(prev.occasions, cur.occasions),
    categories: take.categories,
    subCategories: take.subCategories,
    needs: take.needs,
    termWords: take.termWords,
    keywords: hasType(cur) ? cur.keywords : u(prev.keywords, cur.keywords),
    educational: prev.educational || cur.educational,
    wantsOffers: prev.wantsOffers || cur.wantsOffers,
    excludeCategories: u(prev.excludeCategories, cur.excludeCategories),
    excludeSubCategories: u(prev.excludeSubCategories, cur.excludeSubCategories),
    provenance: { ...prev.provenance, ...cur.provenance },
    warnings: cur.warnings,
  };
}

const toShown = (r: DiscoveryResult): ShownProduct => ({ id: r.id, name: r.name, nameEn: r.nameEn, image: r.image, price: r.price, ageLabel: r.ageLabel });
const RECIPIENT_AR: Record<Recipient, string> = { boy: 'لولد', girl: 'لبنت', child: 'لطفل', baby: 'لرضيع', teen: 'لمراهق', adult: 'لشخص كبير' };

function productWaDetails(i: DiscoveryIntent, gift: boolean): string[] {
  const d: string[] = [];
  if (gift) d.push('هدية');
  if (i.recipient) d.push(RECIPIENT_AR[i.recipient]);
  if (i.age) d.push(`العمر: ${formatAge(i.age.min, i.age.max)}`);
  if (i.budget?.max != null) d.push(`الميزانية: ${i.budget.maxExclusive ? 'أقل من' : 'بحدود'} ${dinars(i.budget.max)}`);
  if (i.needs?.length) d.push(`النوع: ${i.needs.map((n) => n.label).join('، ')}`);
  return d;
}

// ------------------------------------------------------------------ reply builders
const reply = (r: Partial<AssistantReply> & Pick<AssistantReply, 'topic' | 'text'>): AssistantReply =>
  ({ notes: [], products: [], question: null, actions: [], engine: 'local', ...r });

/**
 * The customer's own words for a prepared WhatsApp message, WITHOUT personal data: phone / ID / card numbers, IBAN,
 * e-mails, links, addresses and names (redactForModel) become «…». Best effort (pattern based) — the customer still sees
 * the whole message in WhatsApp and decides to send it; nothing is sent automatically.
 */
export function ownWordsForWhatsApp(raw: string, max: number): string {
  const t = redactForModel(raw).text.replace(/\[(?:email|link|number|id|name|address)\]/g, '…').replace(/(?:…\s*){2,}/g, '… ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function wa(k: StoreKnowledge, label: string, subject: string, details: string[] = [], footer: string | null = null, primary = true): AssistantAction {
  return { kind: 'whatsapp', label, href: waLink(k.store.whatsappIntl, waText(subject, details, footer)), primary };
}

// ------------------------------------------------------------------ opening hours
const DAY_WORDS: [RegExp, number][] = [
  [/(?:^|\s)(?:ال|يوم ال|يوم )?احد(?=\s|$)/u, 0], [/(?:^|\s)(?:ال|يوم ال|يوم )?(?:اثنين|اتنين|تنين|اثنين)(?=\s|$)/u, 1], [/(?:^|\s)(?:ال|يوم ال|يوم )?(?:ثلاثا|تلاتا|ثلاثاء)(?=\s|$)/u, 2],
  [/(?:^|\s)(?:ال|يوم ال|يوم )?(?:اربعا|اربعاء)(?=\s|$)/u, 3], [/(?:^|\s)(?:ال|يوم ال|يوم )?خميس(?=\s|$)/u, 4], [/(?:^|\s)(?:ال|يوم ال|يوم )?جمعه(?=\s|$)/u, 5],
  [/(?:^|\s)(?:ال|يوم ال|يوم )?سبت(?=\s|$)/u, 6],
];
const NOW_RE = /(?:^|\s)(?:هلق|هلا|الحين|هسا|هسه|الان|now|حاليا)(?=\s|$)|مفتوحين|مفتوحه|فاتحين|بعدكم فاتحين|open now/u;
const TODAY_RE = /(?:^|\s)اليوم(?=\s|$)|today/u;
const TOMORROW_RE = /(?:^|\s)(?:بكره|بكرا|tomorrow)(?=\s|$)/u;
const HOLIDAY_RE = /عيد|اعياد|رمضان|عطله|عطل|مناسبه|مناسبات|holiday/u;
const NIGHT_OF_RE = /(?:^|\s)ليله\s+((?:ال)?(?:احد|اثنين|اتنين|ثلاثا|ثلاثاء|اربعا|اربعاء|خميس|جمعه|سبت))(?=\s|$)/u;
const AFTER_MIDNIGHT_RE = /بعد منتصف الليل|بعد نص الليل|بعد ال?12 بالليل|(?:^|\s)(?:ال|ب)?فجر(?=\s|$)/u;

/**
 * Hours answer: the asked day(s) or the whole week, + "open now" in Amman time when it can be computed reliably.
 * No holiday hours are known: asked about a holiday, the assistant says so and sends to WhatsApp.
 */
function hoursLines(k: StoreKnowledge, t: string, now: Date, actions: AssistantAction[]): string[] {
  const call = () => actions.push({ kind: 'tel', label: `اتصال ${k.store.phoneLocal}`, href: `tel:+${k.store.whatsappIntl}` });
  const week = k.weeklyHours;
  if (!week) {
    if (k.hours) return [`ساعات الدوام: ${k.hours}.`];
    call();
    return ['ساعات الدوام مش مسجّلة عندي، فما بقدر أأكدها. اتصل أو ابعتلنا واتساب قبل ما تيجي.'];
  }
  const out: string[] = [];
  const today = ammanDay(now);
  // «ليلة الجمعة» = the night between Thursday and Friday -> Thursday's (late) hours
  const night = NIGHT_OF_RE.exec(` ${t} `);
  if (night) {
    const d = DAY_WORDS.find(([re]) => re.test(` ${night[1]} `))?.[1];
    if (d !== undefined) {
      const eve = (d + 6) % 7;
      out.push(`ليلة ${DAY_NAMES_AR[d]} يعني مسا ${DAY_NAMES_AR[eve]}: ${week[eve] ? dayLineAr(week, eve).replace(`${DAY_NAMES_AR[eve]}: `, '') : 'مسكّرين'}.`);
      return out;
    }
  }
  const named = DAY_WORDS.filter(([re]) => re.test(` ${t} `)).map(([, d]) => d);
  // «الجمعة بعد منتصف الليل»: two possible nights — say both, from the approved schedule, and let the customer pick
  if (AFTER_MIDNIGHT_RE.test(` ${t} `) && named.length === 1) {
    const d = named[0], prev = (d + 6) % 7, next = (d + 1) % 7;
    const spill = (x: number) => { const w = week[x]; return w && w.close > 24 * 60 ? `فاتحين لحد ${formatTimeAr(w.close)}` : 'مسكّرين (الدوام بيخلص 12:00 منتصف الليل)'; };
    out.push(`قصدك أي ليلة؟\n• ليلة ${DAY_NAMES_AR[prev]} على ${DAY_NAMES_AR[d]} (فجر ${DAY_NAMES_AR[d]}): ${spill(prev)}.\n• ليلة ${DAY_NAMES_AR[d]} على ${DAY_NAMES_AR[next]} (فجر ${DAY_NAMES_AR[next]}): ${spill(d)}.`);
    return out;
  }
  const days = named;
  if (TODAY_RE.test(` ${t} `) && today !== null) days.push(today);
  if (TOMORROW_RE.test(` ${t} `) && today !== null) days.push((today + 1) % 7);
  const asked = [...new Set(days)];
  const nowAsked = NOW_RE.test(` ${t} `);
  const holiday = HOLIDAY_RE.test(t);
  // "open now": only with a reliable Amman clock, never for a holiday question (holiday hours are not known)
  const st = holiday ? null : openStatus(week, now);
  const status = st && (st.open
    ? `حسب الدوام العادي وساعة جهازك (توقيت الأردن): المكتبة مفتوحة هلّق لحد ${st.untilAr}.`
    : `حسب الدوام العادي وساعة جهازك (توقيت الأردن): المكتبة مسكّرة هلّق${st.nextAr ? `، وبتفتح ${st.nextAr}` : ''}.`);
  if (asked.length) {
    for (const d of asked) out.push(week[d] ? `أكيد، ${dayLineAr(week, d)}.` : `${DAY_NAMES_AR[d]} مسكّرين.`);
    if (nowAsked && status) out.push(status);
  } else if (nowAsked && status && today !== null) {
    out.push(status, `دوام اليوم: ${dayLineAr(week, today)}.`);
  } else {
    out.push(`ساعات الدوام (بتوقيت الأردن):\n${weekLinesAr(week).join('\n')}`);
    if (status) out.push(status);
  }
  if (holiday) out.push('دوام الأعياد والمناسبات مش مسجّل عندي، فالأفضل تتأكد من المكتبة على واتساب أو بالاتصال.');
  if (k.hours) out.push(k.hours);
  if (holiday) call();
  return out;
}

function infoReply(kinds: InfoKind[], k: StoreKnowledge, opts: { text?: string; now?: Date } = {}): AssistantReply {
  const lines: string[] = [];
  const actions: AssistantAction[] = [];
  const d = k.delivery;
  for (const kind of kinds) {
    if (kind === 'delivery') {
      lines.push(`منوصّل طلبات المتجر لكل محافظات الأردن: داخل عمّان من ${dinars(d.ammanMin)} لـ ${dinars(d.ammanMax)} حسب المنطقة، وخارج عمّان ${dinars(d.outsideAmman)}. التوصيل العادي خلال ${d.standardHours} ساعة، وفي عمّان في توصيل سريع خلال ${d.fastHours} ساعة (+${dinars(d.fastSurchargeAmman)}) حيث يتوفر. الرسوم الدقيقة بتطلعلك بصفحة إتمام الطلب.`);
      actions.push(wa(k, 'استفسار عن التوصيل', 'بدي أستفسر عن التوصيل لمنطقتي.', [], null, false));
    }
    if (kind === 'payment') lines.push('الدفع نقدًا عند الاستلام، أو تحويل CliQ (تفاصيله بتطلع بصفحة إتمام الطلب). الطلب ما بيعتبر مدفوع إلا لما توصل الحوالة للمكتبة.');
    if (kind === 'returns') lines.push(`الإرجاع أو الاستبدال خلال ${k.returns.hours} ساعة في حال وجود عطل مصنعي فقط، بشرط يكون المنتج وتغليفه الأصلي بحالة سليمة.`);
    if (kind === 'address') { lines.push(`عنواننا: ${k.store.addressAr}.`); actions.push({ kind: 'map', label: 'افتح الموقع على الخريطة', href: k.store.mapsUrl }); }
    if (kind === 'hours') lines.push(...hoursLines(k, opts.text ?? '', opts.now ?? new Date(), actions));
    if (kind === 'contact') { lines.push(`رقم المكتبة للاتصال والواتساب: ${k.store.phoneLocal}.`); actions.push({ kind: 'tel', label: `اتصال ${k.store.phoneLocal}`, href: `tel:+${k.store.whatsappIntl}` }); }
    if (kind === 'order') { lines.push('الطلب من الموقع: افتح المنتج ← «أضف للسلة» ← «إتمام الطلب»، وبتعبّي عنوانك وطريقة الدفع. أنا بس بساعدك تختار؛ ما بعمل طلبات ولا بغيّر سلتك.'); actions.push({ kind: 'link', label: 'تسوّق الآن', href: '/shop' }); }
    if (kind === 'discount') { lines.push(`في خصم ${Math.round(k.volumeDiscount.rate * 100)}% لما يكون بطلبك أكثر من ${k.volumeDiscount.minItemsExclusive} قطع، وبينحسب تلقائي بصفحة إتمام الطلب. والعروض الحالية بصفحة العروض.`); actions.push({ kind: 'link', label: 'العروض', href: '/shop?filter=Offers' }); }
    if (kind === 'privacy') lines.push('بياناتك بتنستخدم بس لإتمام الطلب وتوصيله. وأنا كمساعد ما بحفظ محادثتك؛ بتنمسح لما تسكّر الصفحة.');
    if (kind === 'services') {
      // only what the owner marked available (defaults = the owner's confirmed list; the admin tab can change it)
      const yes = Object.values(k.services).filter((s) => s.available === 'yes').map((s) => s.nameAr);
      if (k.dossiers.available === 'yes') yes.push('تجهيز الدوسيات والملازم');
      if (k.printDelivery === 'yes') yes.push('توصيل المطبوعات');
      if (yes.length) {
        lines.push(`الخدمات المتوفرة عنا:\n${yes.map((n) => `• ${n}`).join('\n')}\nاحكيلي شو بدك وبجهزلك رسالة واتساب فيها التفاصيل. ${SERVICE_PRICE_ANSWER}`);
        actions.push(wa(k, 'استفسار على واتساب', 'بدي أستفسر عن خدمات المكتبة.', [], null, false));
      } else {
        lines.push('الخدمات مش مسجّلة عندي كخدمات مؤكدة هلّق؛ المكتبة بتأكدلك على واتساب.');
        actions.push(wa(k, 'استفسار على واتساب', 'بدي أستفسر عن خدمات المكتبة.', []));
      }
    }
  }
  return reply({ topic: 'info', text: lines.join('\n'), actions: dedupe(actions) });
}

function dedupe(a: AssistantAction[]): AssistantAction[] {
  const seen = new Set<string>();
  return a.filter((x) => (seen.has(x.label) ? false : (seen.add(x.label), true)));
}

function serviceReply(s: ServiceCtx, k: StoreKnowledge, opts: { deliveryAsked: boolean; priceAsked: boolean; readyAsked?: boolean; discountAsked?: boolean }): AssistantReply {
  if (!s.kind) {
    return reply({ topic: 'service', text: 'أكيد بساعدك. شو بدك بالزبط؟', question: SERVICE_Q.kind,
      actions: [wa(k, 'استفسار على واتساب', 'بدي أستفسر عن خدمات الطباعة والتصوير.', [], null, false)] });
  }
  const name = serviceName(k, s.kind);
  const info = s.kind === 'giftWrap' ? { available: 'unknown' as const, note: null } : k.services[s.kind];
  const lines: string[] = [];
  const notes: string[] = [];
  const first = s.introduced !== s.kind;
  if (first || opts.priceAsked) {
    if (info.available === 'yes') lines.push(`أكيد، عنا ${name}.`);
    else if (info.available === 'no') lines.push(`للأسف خدمة «${name}» مش متوفرة عنا حاليًا.`);
    else lines.push(`خدمة «${name}» مش مسجّلة عندي كخدمة مؤكدة، فما بقدر أأكدلك توفرها — المكتبة بتأكدلك على واتساب.`);
    if (info.available === 'yes' && info.note) notes.push(info.note);
    // "عندكم تغليف أو تجليد؟": answer the second finishing service too
    if (s.kind === 'lamination' || s.kind === 'binding') {
      for (const f of s.finishing.filter((x) => x !== s.kind)) {
        const o = k.services[f];
        lines.push(o.available === 'yes' ? `وعنا كمان ${o.nameAr}.` : o.available === 'no' ? `أما ${o.nameAr} فمش متوفرة حاليًا.` : `و«${o.nameAr}» كمان مش مؤكدة عندي — بتسألها بنفس رسالة الواتساب.`);
      }
    }
  }
  // service prices are never stated (owner decision): a price question always gets the same answer + WhatsApp
  if ((opts.priceAsked || opts.discountAsked) && info.available !== 'no') lines.push(SERVICE_PRICE_ANSWER);
  // a discount / "free" question: no discount is promised and nothing is free unless the library says so
  if (opts.discountAsked && info.available !== 'no') lines.push('وأي خصم أو عرض على الخدمات بتأكده المكتبة معك قبل التنفيذ.');
  // ready time: never a time or a day from the assistant
  if (opts.readyAsked && info.available !== 'no') lines.push(READY_ANSWER);
  if (opts.deliveryAsked || s.fulfilment === 'delivery') {
    const push = (x: string) => (opts.deliveryAsked && first ? lines.unshift(x) : lines.push(x));
    // available (owner), but no own fee / time / area is assumed: the library confirms them on WhatsApp
    if (k.printDelivery === 'yes') push(printDeliveryLine(k));
    else if (k.printDelivery === 'no') push('توصيل الأوراق المطبوعة مش متاح حاليًا؛ بتقدر تستلمها من المكتبة.');
    else push('توصيل الأوراق المطبوعة مش مؤكد عندي؛ المكتبة بتحكيلك إذا ممكن وكم الرسوم. (رسوم التوصيل المكتوبة بالموقع هي لطلبات المنتجات.)');
  }
  const summary = serviceSummary(s, k);
  if (!first && summary.length) lines.push(`تمام 👍 لحد هلّق: ${summary.filter((x) => !x.startsWith('الخدمة')).join('، ')}.`);
  let question: AssistantReply['question'] = null;
  if (info.available !== 'no' && s.kind !== 'giftWrap') {
    const next = SERVICE_PLAN[s.kind].find((slot) => s[slot as keyof ServiceCtx] == null && !s.asked.includes(slot));
    if (next) question = next === 'pages' && s.kind === 'photoPrint' ? PHOTO_COUNT_Q : SERVICE_Q[next];
  }
  // a service the owner marked unavailable: no "send your file" invitation, only a plain question
  const fileKinds = (s.kind === 'print' || s.kind === 'photoPrint') && info.available !== 'no';
  if (fileKinds && first) notes.push('الموقع ما بيستلم ولا بيحفظ ملفك؛ بترفقه إنت على واتساب.');
  if (s.kind === 'idCopy' && first) notes.push('ما في داعي ترفع هويتك أو وثائقك عالموقع. الأفضل تجيب الأصل عالمكتبة، أو تبعتها على واتساب إذا إنت مرتاح.');
  if (s.kind === 'copy' && first) notes.push('تصوير الأوراق بيكون من الأصل بالمكتبة؛ وإذا عندك نسخة إلكترونية بتقدر تبعتها على واتساب كطباعة.');
  if (first) notes.push('التنفيذ والموعد والتوصيل بيتأكدوا لما ترد عليك المكتبة.');
  const label = fileKinds ? 'إرسال الملف على واتساب' : info.available !== 'no' && (s.kind === 'copy' || s.kind === 'idCopy') ? 'استفسار عن التصوير على واتساب' : 'استفسار على واتساب';
  const subject = fileKinds ? `بدي ${name}، ورح أرفق الملف هون.` : `بدي أستفسر عن ${name}.`;
  // the prepared message asks for the price; it never contains one
  const actions = [wa(k, label, subject, summary.filter((x) => !x.startsWith('الخدمة')), info.available === 'no' ? null : 'ممكن تأكدولي السعر قبل التنفيذ؟')];
  return reply({ topic: 'service', text: lines.join('\n') || 'تمام 👍', notes, question, actions });
}

function dossierReply(d: DossierCtx, ctx: AssistantContext): AssistantReply {
  const k = ctx.knowledge;
  const found = findDossierProducts(d, ctx.products);
  const what = [d.kind ?? 'دوسية', d.subject, d.grade, d.branch ? `فرع ${d.branch}` : null, d.semester, d.teacher ? `الأستاذ/ة ${d.teacher}` : null].filter(Boolean).join(' – ');
  const details = [d.kind ? `النوع: ${d.kind}` : null, d.subject ? `المادة: ${d.subject}` : null, d.grade ? `الصف: ${d.grade}` : null, d.branch ? `الفرع: ${d.branch}` : null,
    d.semester ? `الفصل: ${d.semester}` : null, d.teacher ? `الأستاذ/ة: ${d.teacher}` : null,
    d.delivery ? (d.destination ? `بدي توصيل ${toPlace(d.destination)}` : 'بدي توصيل') : null].filter((x): x is string => Boolean(x));
  const notes = d.introduced ? [] : ['بنبيع بس المواد اللي المكتبة مخوّلة تبيعها؛ ما منقدر نوعد بنسخ مواد محمية بحقوق نشر.'];
  if (found.length) {
    return reply({ topic: 'dossier', text: `هاي اللي لقيته على الموقع ويطابق «${what}»:`, products: found, notes,
      actions: [wa(k, 'استفسار عن توفر دوسية', 'بدي أستفسر عن توفر:', details, null, false)] });
  }
  // not a product on the site: no availability of THIS dossier and no price from the assistant — WhatsApp asks for both.
  // The owner confirmed the PREPARATION service only; that never means a given dossier / edition / teacher exists.
  const asked = d.kind || d.subject || d.grade || d.teacher;
  const lines: string[] = [];
  const next = (['subject', 'grade', 'semester'] as DossierSlot[]).find((s) => !d[s] && !d.asked.includes(s));
  const UNCONFIRMED = 'بالذات مش مسجّلة على الموقع، فتوفرها وسعرها بتأكدهم المكتبة معك على واتساب';
  if (k.dossiers.available === 'yes') {
    if (!d.introduced) {
      // first answer: the service + the reservation, once
      lines.push(asked
        ? `أكيد، عنا خدمة تجهيز الدوسيات والملازم. بس «${what}» ${UNCONFIRMED}.`
        : 'أكيد، عنا خدمة تجهيز الدوسيات والملازم. توفر أي دوسية معيّنة وسعرها بتأكدهم المكتبة معك على واتساب.');
      if (k.dossiers.note) lines.push(k.dossiers.note);
    } else if (next) {
      // a follow-up detail: just confirm what was understood (the question card asks the next detail)
      lines.push(`تمام، «${what}».`);
    } else {
      // the last detail: the reservation again (this is what the WhatsApp message asks), then the message is ready
      lines.push(`تمام، «${what}» ${UNCONFIRMED}. جهّزتلك الرسالة.`);
    }
  } else if (k.dossiers.available === 'no') {
    lines.push(`تجهيز الدوسيات والملازم مش متوفر عنا حاليًا، و«${what}» مش مسجّلة على الموقع. بتقدر تسأل المكتبة على واتساب.`);
  } else {
    lines.push(`ما عندي «${what}» مسجّلة على الموقع هلّق، فما بقدر أحكيلك إنها موجودة ولا كم سعرها — المكتبة بتأكدلك التوفر والسعر على واتساب.`);
  }
  return reply({ topic: 'dossier', text: lines.join('\n'), notes, question: next ? DOSSIER_Q[next] : null,
    actions: [wa(k, 'استفسار عن توفر دوسية', 'بدي أستفسر عن توفر وسعر:', details.length ? details : ['دوسيات / ملازم'])] });
}

const DOSSIER_NAME_RE = /دوسي|ملزم|ملازم|مكثف|ملخص|اوراق عمل|اسئله وزاره|امتحانات/u;
function findDossierProducts(d: DossierCtx, products: readonly unknown[]): ShownProduct[] {
  const out: ShownProduct[] = [];
  for (const p of products as Record<string, unknown>[]) {
    if (!p || typeof p !== 'object') continue;
    const text = norm(`${p.name ?? ''} ${p.nameEn ?? ''} ${p.description ?? ''}`);
    const name = norm(`${p.name ?? ''}`);
    if (!DOSSIER_NAME_RE.test(name)) continue;
    if (d.subject && !SUBJECTS.some(([re, s]) => s === d.subject && re.test(text))) continue;
    if (d.grade && !GRADE_WORDS.some(([re, g]) => g === d.grade && re.test(text))) continue;
    const price = Number(p.price); const stock = Number(p.stock);
    if (!(price > 0) || !(stock > 0)) continue;
    out.push({ id: String(p.id), name: String(p.name), nameEn: String(p.nameEn ?? ''), image: String(p.image ?? ''), price, ageLabel: null });
    if (out.length >= RESULT_LIMIT) break;
  }
  return out;
}

/**
 * The discovery lexicon still speaks an older taxonomy («رسم» -> ArtSupplies, «شنطة» -> Bags). The live store files
 * those products under Stationery (colors-markers, drawing-books, clay-dough, school-bags, lunch-bags). When a
 * requested category does NOT exist in the current catalogue, it is mapped to the store's own sub-categories.
 * Data-driven: once the store has that category, nothing is mapped. Product data is never changed.
 */
const TAXONOMY_MAP: Record<string, { category: string; subs: string[] }> = {
  'ArtSupplies/*': { category: 'Stationery', subs: ['colors-markers', 'drawing-books', 'clay-dough'] },
  'ArtSupplies/colors': { category: 'Stationery', subs: ['colors-markers'] },
  'ArtSupplies/brushes': { category: 'Stationery', subs: ['colors-markers', 'drawing-books'] },
  'ArtSupplies/canvas': { category: 'Stationery', subs: ['drawing-books'] },
  'ArtSupplies/craft': { category: 'Stationery', subs: ['clay-dough'] },
  'Bags/*': { category: 'Stationery', subs: ['school-bags', 'lunch-bags'] },
  'Bags/school': { category: 'Stationery', subs: ['school-bags'] },
  'Bags/backpack': { category: 'Stationery', subs: ['school-bags'] },
  'Bags/lunch': { category: 'Stationery', subs: ['lunch-bags'] },
};
export function alignTaxonomy(i: DiscoveryIntent, products: readonly unknown[]): DiscoveryIntent {
  const present = new Set((products as { category?: string; categories?: string[] }[]).flatMap((p) => [p?.category, ...(p?.categories ?? [])]).filter(Boolean) as string[]);
  const missing = (c: string) => !present.has(c);
  if (!i.categories.some(missing) && !(i.needs ?? []).some((n) => missing(n.category))) return i;
  const mapKey = (cat: string, sub: string | null) => TAXONOMY_MAP[`${cat}/${sub ?? '*'}`] ?? TAXONOMY_MAP[`${cat}/*`];
  const needs = (i.needs ?? []).map((n) => {
    if (!missing(n.category)) return n;
    const m = n.subs.length ? n.subs.map((s) => mapKey(n.category, s)).find(Boolean) : mapKey(n.category, null);
    return m ? { ...n, category: m.category as typeof n.category, subs: [...m.subs], key: `${m.category}/${m.subs.join('|')}`, specific: true } : n;
  });
  const categories = [...new Set(i.categories.map((c) => (missing(c) ? mapKey(c, null)?.category ?? c : c)))] as typeof i.categories;
  const subCategories = [...new Set(i.subCategories.flatMap((cs) => {
    const [c, s] = cs.split('/');
    if (!missing(c)) return [cs];
    const m = mapKey(c, s ?? null);
    return m ? m.subs.map((x) => `${m.category}/${x}`) : [cs];
  }))];
  return { ...i, needs, categories, subCategories };
}

async function productReply(pc: ProductCtx, ctx: AssistantContext, rawText: string, fresh: boolean): Promise<AssistantReply> {
  const k = ctx.knowledge;
  const i = pc.intent;
  const kid = i.recipient ? KID_REC.includes(i.recipient) : false;
  // a gift with nobody / no type: ask for whom (budget alone is not enough to suggest something sensible)
  if (pc.gift && !i.recipient && !i.age && !hasType(i) && !i.keywords.length && !pc.asked.includes('recipient')) {
    pc.asked.push('recipient');
    return reply({ topic: 'product', text: `حلو! ${i.budget?.max != null ? `ميزانيتك ${i.budget.maxExclusive ? 'أقل من' : 'بحدود'} ${dinars(i.budget.max)}. ` : ''}لمين الهدية؟`,
      question: { text: 'لمين الهدية؟', options: ['لبنت', 'لولد', 'لطفل صغير', 'لشخص كبير'] } });
  }
  // a child with no age: ask (age decides what is safe and suitable)
  if (kid && i.recipient !== 'baby' && !i.age && (pc.gift || i.categories.includes('Games') || !hasType(i)) && !pc.asked.includes('age')) {
    pc.asked.push('age');
    const who = i.recipient === 'girl' ? 'عمرها' : 'عمره';
    return reply({ topic: 'product', text: `تمام. قديش ${who}؟`, question: { text: `قديش ${who}؟`, options: ['عمر سنة', 'عمر سنتين', '3 سنين', '4-5 سنين', '6-8 سنين', '9-12 سنة'] } });
  }
  let resp;
  let engine: AssistantReply['engine'] = 'local';
  if (fresh && ctx.provider) {
    resp = await discoverProducts(rawText, ctx.products, { provider: ctx.provider, limit: RESULT_LIMIT + 4, ages: ctx.ages });
    if (resp.engine === 'ai+local') engine = 'ai+local';
    if (resp.intent) pc.intent = resp.intent;
  } else {
    resp = discoverWithIntent(alignTaxonomy(i, ctx.products), ctx.products, { limit: RESULT_LIMIT + 4, ages: ctx.ages });
  }
  let results = resp.results;
  // free words only ("سكوتر كهربائي"): every word must be in the product's own text — no unrelated "closest" items
  const intent = resp.intent ?? i;
  if (!hasType(intent) && intent.keywords.length && !intent.aiHints?.categories.length) {
    const { items } = buildCatalog(ctx.products, ctx.ages ?? {});
    const byId = new Map(items.map((x) => [x.id, x]));
    results = results.filter((r) => { const it = byId.get(r.id); return it && intent.keywords.every((w) => it.textWords.has(w) || it.nameWords.has(w)); });
  }
  results = pickForCustomer(results, intent, pc.gift);
  const waDetails = productWaDetails(intent, pc.gift);
  if (results.length) {
    const actions: AssistantAction[] = [{ kind: 'link', label: 'تسوّق الآن', href: shopHref(intent) }];
    if (resp.suggestWhatsApp) actions.push(wa(k, 'اسأل المكتبة على واتساب', 'بدي مساعدة باختيار:', waDetails.length ? waDetails : [ownWordsForWhatsApp(rawText, 200)], null, false));
    const prefix = pc.gift && i.recipient ? `هدايا ${RECIPIENT_AR[i.recipient]}: ` : '';
    return reply({ topic: 'product', text: `${prefix}${resp.message}`, products: results.map(toShown), question: resp.clarification ? { text: resp.clarification.question, options: resp.clarification.options } : null, actions, engine,
      notes: pc.gift && !i.budget ? ['إذا عندك ميزانية معيّنة احكيلي وبضبطلك الاقتراحات.'] : [] });
  }
  // nothing confirmed
  let text = resp.message;
  if (resp.clarification) {
    // the engine had suggestions but none passed the customer filters (e.g. no gift-like item): never say
    // «هاي كم اقتراح» with nothing shown
    if (resp.status === 'ok') text = `ما لقيت إشي مناسب كهدية${intent.budget?.max != null ? ` ضمن ${dinars(intent.budget.max)}` : ''} من المتوفر هلّق. احكيلي شو نوع الهدية اللي ببالك وبدوّرلك:`;
    return reply({ topic: 'product', text, question: { text: resp.clarification.question, options: resp.clarification.options }, engine,
      actions: [wa(k, 'اسأل المكتبة على واتساب', 'بدي اقتراح هدية:', waDetails.length ? waDetails : [ownWordsForWhatsApp(rawText, 120)], null, false)] });
  }
  if (intent.age && (kid || intent.categories.includes('Games') || pc.gift)) {
    text = `ما عندي لسا لعبة أو هدية عمرها المناسب مؤكد من بيانات العبوة لعمر ${formatAge(intent.age.min, intent.age.max)}${intent.budget?.max != null ? ` وضمن ${dinars(intent.budget.max)}` : ''}، وما بحب أخمّن بموضوع يخص الأمان. المكتبة بتقترح عليك من المحل.`;
  } else if (!hasType(intent) && intent.keywords.length) {
    text = `ما لقيت «${askedThing(rawText)}» بين منتجات الموقع المتوفرة هلّق.`;
  }
  const actions: AssistantAction[] = [wa(k, 'اسأل المكتبة على واتساب', pc.gift ? 'بدي اقتراح هدية:' : 'بدي أستفسر عن توفر:', waDetails.length ? waDetails : [ownWordsForWhatsApp(rawText, 120)])];
  if (intent.age || pc.gift) actions.push({ kind: 'link', label: 'تصفّح الألعاب', href: '/shop?category=Games' });
  return reply({ topic: 'product', text, actions, engine });
}

/** the asked thing without the polite lead words ("بدي", "عندكم") */
function askedThing(raw: string): string {
  return raw.replace(/[؟?!.]+/g, ' ').trim().replace(/^(?:(?:انا|طيب|لو سمحت|ممكن|هل|بدي|بدنا|عندكم|في عندكم|فيه|بتبيعو|بتبيعوا|موجود|متوفر)\s+)+/u, '').trim().slice(0, 60);
}

/** gift floor: a "gift" is not a 0.25 eraser. Under a budget, at least 30 % of it; without a budget, at least 1.5 JOD */
export const GIFT_MIN_SHARE = 0.3;
export const GIFT_MIN_JOD = 1.5;
const GIFT_CATS = new Set(['Gifts', 'Games', 'BabyGear', 'ArtSupplies', 'EducationalCards', 'Bags']);

/**
 * 2–4 suggestions the customer can act on:
 *   - several asked types ("دفاتر وألوان"): taken in turn from each type, so one type never fills the list
 *   - a gift: no cheap consumables (price floor), gift-type categories first, then closest to the budget
 * Only re-orders / drops the engine's confirmed results — never adds a product.
 */
function pickForCustomer(results: DiscoveryResult[], i: DiscoveryIntent, gift: boolean): DiscoveryResult[] {
  let list = results;
  if (gift && !hasType(i)) {
    const max = i.budget?.max ?? null;
    const floor = max != null ? Math.max(0.5, max * GIFT_MIN_SHARE) : GIFT_MIN_JOD;
    // only cheap consumables left (glue, an eraser): that is not a gift — say so honestly instead
    list = list.filter((r) => r.price >= floor);
    const target = max ?? 0;
    list = [...list].sort((a, b) => (Number(GIFT_CATS.has(b.category)) - Number(GIFT_CATS.has(a.category)))
      || (max != null ? Math.abs(target - a.price) - Math.abs(target - b.price) : b.price - a.price));
  }
  const needs = [...new Set(list.map((r) => r.forNeed).filter(Boolean))];
  if (needs.length > 1) {
    const queues = needs.map((n) => list.filter((r) => r.forNeed === n));
    const out: DiscoveryResult[] = [];
    for (let k = 0; out.length < RESULT_LIMIT && queues.some((q) => q.length > k); k++) for (const q of queues) if (q[k] && out.length < RESULT_LIMIT) out.push(q[k]);
    return out;
  }
  return list.slice(0, RESULT_LIMIT);
}

function shopHref(i: DiscoveryIntent): string {
  const c = i.needs?.[0]?.category ?? i.categories[0];
  return c ? `/shop?category=${encodeURIComponent(c)}` : '/shop';
}

/** printed-material delivery (owner setting): available / not available / not confirmed — never a fee, time or area */
export function printDeliveryLine(k: StoreKnowledge): string {
  if (k.printDelivery === 'yes') return 'أكيد، منوصّل المطبوعات 👍 رسوم التوصيل والموعد والمنطقة بتأكدهم المكتبة قبل التنفيذ.';
  if (k.printDelivery === 'no') return 'توصيل الأوراق المطبوعة مش متاح حاليًا؛ بتقدر تستلمها من المكتبة.';
  return 'توصيل الأوراق المطبوعة مش مؤكد عندي؛ المكتبة بتحكيلك إذا ممكن وكم الرسوم. (رسوم التوصيل المكتوبة بالموقع هي لطلبات المنتجات.)';
}

// ------------------------------------------------------------------ compound messages (phase 1: understanding layer)
const BUY_RE = /(?:^|\s)(?:اشتري|بشتري|نشتري|اشتريت|اطلب|بطلب|بدي اطلب)(?=\s|$)/u;
const JOINER_RE = /(?:^|\s)(?:وكمان|كمان|وبنفس الوقت|بنفس الوقت|واذا|وبعدين|وايضا|ايضا)(?=\s|$)|[؟?،,]\s*\S/u;

/**
 * Should a compound-capable provider be asked? Only when the message carries 2+ different requests (or a joiner and
 * one): a clear single request never costs a provider call (a real model is paid per call beyond the free quota).
 */
// a second question/clause: «…؟ وبتوصلوها» / «…، وكمان…». norm() drops ؟ and ،, so this is read on the RAW text.
// A leading greeting / politeness clause («مرحبا، …», «لو سمحت، …») is not a second request.
const GREETING_CLAUSE_RE = /^(?:مرحبا|مرحبتين|اهلين|أهلين|اهلا|أهلا|هاي|السلام عليكم|سلام|صباح الخير|مساء الخير|لو سمحت|لو سمحتي|يعطيك العافيه|يعطيك العافية|عفوا|عفواً|hi|hello)\s*$/iu;
function rawClauses(raw: string): number {
  return raw.split(/[؟?،,؛;\n]+/u).map((c) => c.trim()).filter((c) => c && !GREETING_CLAUSE_RE.test(c)).length;
}
// «و» + a 2nd-person verb starts a second question in Jordanian speech: «…كيمياء وبتبعتوها», «…وتعملولي». Only AFTER
// other words: a message that STARTS with it («وبتوصلوا؟») is a follow-up to the topic in focus, not a second request.
const VERB_JOIN_RE = /\S\s+وب?ت[^\s]{3,}/u;

export function looksCompound(t: string, raw?: string): boolean {
  const T = ` ${t} `;
  const serviceHit = has(t, PRINT_RE) || has(t, PRINTED_RE) || SEND_FILE_RE.test(t) || has(t, COPY_RE) || COPY_OF_RE.test(t)
    || has(t, LAMINATION_RE) || has(t, BINDING_RE) || has(t, SCAN_RE) || SCAN2_RE.test(t);
  const dossierHit = has(t, DOSSIER_RE) || DOSSIER_PHRASE_RE.test(t);
  // in a dossier request, subject words («رياضيات», «انجليزي») are also product words (cards): not a second request
  let productHit = GIFT_RE.test(T) || (!dossierHit && BUY_RE.test(T));
  if (!productHit && !serviceHit && !dossierHit) { try { const p = parseDiscoveryQuery(t); productHit = Boolean(p.needs?.length || p.categories.length); } catch { /* not a product */ } }
  const signals = [
    has(t, PRINT_RE) || has(t, PRINTED_RE) || SEND_FILE_RE.test(t), has(t, COPY_RE) || COPY_OF_RE.test(t),
    has(t, LAMINATION_RE), has(t, BINDING_RE), has(t, SCAN_RE) || SCAN2_RE.test(t),
    has(t, DOSSIER_RE) || DOSSIER_PHRASE_RE.test(t), productHit,
  ].filter(Boolean).length + detectInfo(t).length;
  const joined = JOINER_RE.test(t) || VERB_JOIN_RE.test(t) || (raw !== undefined && rawClauses(raw) >= 2);
  return signals >= 2 || (joined && signals >= 1);
}

/** a message the local engine could not read at all, long enough to be a real request (one model call at most) */
const LOW_CONFIDENCE_MIN_WORDS = 3;
/**
 * Worth ONE low-confidence model call: 3+ words and NO personal data at all. A message carrying a name / phone / e-mail
 * / address / ID («اسمي … ورقمي …») is never sent on this route — even redacted, it is mostly the customer's details.
 */
function lowConfidenceWorthAsking(raw: string, t: string): boolean {
  if (t.split(' ').filter(Boolean).length < LOW_CONFIDENCE_MIN_WORDS) return false;
  return redactForModel(raw).redactions === 0;
}

// ------------------------------------------------------------------ layered understanding
// Layer 1: the free LOCAL planner (ctx.localPlanner, the rule parser) — its plan is used WITHOUT any model call when it
//          is COMPLETE (planCompleteness below: every request family the message names is in the plan, and every clause
//          of the message is explained by at least one family).
// Layer 2: the model (ctx.understanding) — only for a real gap (no local plan, or an incomplete one). Its plan is used
//          only when valid AND it keeps every family the local plan already covered (an AI answer may add or refine,
//          never drop what was reliably understood).
// Fallback: model timeout / error / invalid / dropped -> the local plan if there is one (no second model call), else
//          null -> the old local engine. So trying the model never makes the answer worse than the local plan.
export type Family = ServiceId | 'dossier' | 'product' | InfoKind;

/** request families the message itself names (deterministic regexes of the local engine) */
export function messageFamilies(t: string): Set<Family> {
  const f = new Set<Family>();
  const T = ` ${t} `;
  if (has(t, PRINT_RE) || has(t, PRINTED_RE) || SEND_FILE_RE.test(t)) f.add('print');
  if (has(t, COPY_RE) || COPY_OF_RE.test(t)) f.add('copy');
  if (has(t, LAMINATION_RE) && !GIFT_RE.test(t)) f.add('lamination');
  if (has(t, BINDING_RE)) f.add('binding');
  if (has(t, SCAN_RE) || SCAN2_RE.test(t)) f.add('scan');
  const dossier = has(t, DOSSIER_RE) || DOSSIER_PHRASE_RE.test(t);
  if (dossier) f.add('dossier');
  if (GIFT_RE.test(T) || (!dossier && BUY_RE.test(T))) f.add('product');
  for (const k of detectInfo(t)) f.add(k);
  return f;
}

/** families a plan covers (print ⊇ photoPrint, copy ⊇ idCopy; delivery flags count as delivery) */
export function planFamilies(plan: TurnPlan): Set<Family> {
  const f = new Set<Family>();
  for (const i of plan.intents) {
    if (i.type === 'service') {
      f.add(i.service === 'photoPrint' ? 'print' : i.service === 'idCopy' ? 'copy' : i.service);
      if (i.wantsDelivery) f.add('delivery');
      if (i.asksDiscount) f.add('discount');
    } else if (i.type === 'dossier') { f.add('dossier'); if (i.asksDelivery) f.add('delivery'); }
    else if (i.type === 'product') f.add('product');
    else if (i.type === 'printDelivery') f.add('delivery');
    else if (i.type === 'hours') f.add('hours');
    else f.add(i.kind);
  }
  return f;
}

/**
 * COMPLETE = (1) every family the message names is in the plan, and (2) every non-greeting clause of the raw message
 * names at least one family (a clause the rules cannot read = a possible request the local plan does not know about).
 */
export function planCompleteness(plan: TurnPlan, raw: string, t: string): { complete: boolean; missing: Family[]; unexplainedClauses: number } {
  const covered = planFamilies(plan);
  const missing = [...messageFamilies(t)].filter((x) => !covered.has(x));
  const clauses = raw.split(/[؟?،,؛;\n]+|\s(?=(?:وكمان|كمان|وبعدين|وبنفس الوقت|وايضا|وأيضا)\s)/u).map((c) => c.trim()).filter((c) => c && !GREETING_CLAUSE_RE.test(c));
  const unexplainedClauses = clauses.filter((c) => messageFamilies(norm(c)).size === 0).length;
  return { complete: missing.length === 0 && unexplainedClauses === 0, missing, unexplainedClauses };
}

type AiOutcome = 'used' | 'timeout' | 'error' | 'invalid' | 'drops-local' | 'not-asked';
export interface UnderstandingTrace { source: 'ai' | 'local-plan' | 'none'; ai: AiOutcome; localComplete: boolean | null }

/** ask the model once: plan | null with the outcome; only the message and the topic NAME are shared */
async function askModel(session: AssistantSession, raw: string, ctx: AssistantContext): Promise<{ plan: TurnPlan | null; outcome: AiOutcome }> {
  const provider = ctx.understanding;
  if (!provider) return { plan: null, outcome: 'not-asked' };
  const ac = new AbortController();
  const ms = Math.max(100, Math.min(8000, ctx.understandingTimeoutMs ?? 2500));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let answer: unknown;
  try {
    answer = await Promise.race([
      provider.understand(raw, { context: { focus: session.focus }, signal: ac.signal }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { ac.abort(); reject(new Error('timeout')); }, ms); }),
    ]);
  } catch (e) {
    return { plan: null, outcome: e instanceof Error && e.message === 'timeout' ? 'timeout' : 'error' };
  } finally {
    if (timer) clearTimeout(timer);
  }
  const plan = validatePlan(answer, raw);
  return plan ? { plan, outcome: 'used' } : { plan: null, outcome: 'invalid' };
}

/** layer 1 local plan -> layer 2 model (only for a gap) -> local plan fallback; null = the old local engine answers */
async function understandTurn(session: AssistantSession, raw: string, t: string, ctx: AssistantContext, aiRoute: 'compound' | 'low-confidence'):
  Promise<{ session: AssistantSession; reply: AssistantReply } | null> {
  let local: TurnPlan | null = null;
  if (ctx.localPlanner) { try { local = validatePlan(ctx.localPlanner(raw), raw); } catch { local = null; } }
  const comp = local ? planCompleteness(local, raw, t) : null;
  const run = async (plan: TurnPlan, route: NonNullable<AssistantReply['route']>, trace: UnderstandingTrace) => {
    try {
      const done = await executePlan(structuredCloneSafe(session), plan, raw, t, ctx);
      return done ? { session: done.session, reply: { ...done.reply, route, trace } } : null;
    } catch { return null; }
  };
  if (local && comp!.complete) {
    const done = await run(local, 'local-plan', { source: 'local-plan', ai: 'not-asked', localComplete: true });
    if (done) return done;
  }
  let outcome: AiOutcome = 'not-asked';
  if (ctx.understanding) {
    const ai = await askModel(session, raw, ctx);
    outcome = ai.outcome;
    if (ai.plan) {
      const keeps = !local || [...planFamilies(local)].filter((x) => messageFamilies(t).has(x)).every((x) => planFamilies(ai.plan!).has(x));
      if (keeps) {
        const done = await run(ai.plan, aiRoute, { source: 'ai', ai: 'used', localComplete: comp ? comp.complete : null });
        if (done) return done;
      } else outcome = 'drops-local';
    }
  }
  if (local) return run(local, 'local-plan-fallback', { source: 'local-plan', ai: outcome, localComplete: comp!.complete });
  return null;
}

/** every intent answered by the existing deterministic code; one reply, one combined WhatsApp message */
async function executePlan(s: AssistantSession, plan: TurnPlan, raw: string, t: string, ctx: AssistantContext): Promise<{ session: AssistantSession; reply: AssistantReply } | null> {
  const k = ctx.knowledge;
  const parts: AssistantReply[] = [];
  const services = plan.intents.filter((i): i is Extract<PlanIntent, { type: 'service' }> => i.type === 'service');
  const dossierAsksDelivery = plan.intents.some((i) => i.type === 'dossier' && i.asksDelivery);
  for (const i of plan.intents) {
    if (i.type === 'service') {
      const sc: ServiceCtx = { kind: i.service, pages: i.pages ?? null, copies: i.copies ?? null, color: i.color ?? null, size: null, sides: i.sides ?? null,
        finishing: [], fulfilment: i.wantsDelivery ? 'delivery' : null, fileType: i.fileType ?? null, asked: [], introduced: null,
        destination: i.wantsDelivery ? detectDestination(t) : null };
      const r = serviceReply(sc, k, { deliveryAsked: Boolean(i.wantsDelivery), priceAsked: Boolean(i.asksPrice), readyAsked: Boolean(i.asksReadyTime), discountAsked: Boolean(i.asksDiscount) });
      sc.introduced = sc.kind; markAsked(sc, r);
      s.service = sc; s.focus = 'service';
      parts.push(r);
    } else if (i.type === 'dossier') {
      const slots: Partial<DossierCtx> = { ...stripUndef(parseDossierSlots(raw, t)), ...(i.subject ? { subject: i.subject } : {}), ...(i.grade ? { grade: i.grade } : {}), ...(i.semester ? { semester: i.semester } : {}) };
      // «طيب والدوسية بتوصلوها لإربد؟» after another topic: the SAME dossier (its subject / grade / term are kept)
      const d: DossierCtx = continueDossier(s, slots) ?? { kind: null, subject: null, grade: null, branch: null, teacher: null, semester: null, asked: [], introduced: false };
      Object.assign(d, slots);
      let r = dossierReply(d, ctx);
      if (i.asksDelivery) {
        // delivery belongs to THIS dossier (kept in the session, so a later «التوصيل لإربد» continues it); the prepared
        // WhatsApp message carries it; fees / time / area are for the library to confirm
        d.delivery = true; d.destination = detectDestination(t) ?? d.destination ?? null;
        r = dossierReply(d, ctx);
        r = { ...r, text: `${r.text}\n${printDeliveryLine(k)}` };
      }
      d.introduced = true; if (r.question) d.asked.push((Object.keys(DOSSIER_Q) as DossierSlot[]).find((x) => DOSSIER_Q[x] === r.question) ?? 'subject');
      s.dossier = d; s.focus = 'dossier';
      parts.push(r);
    } else if (i.type === 'product') {
      let parsed: DiscoveryIntent;
      try { parsed = parseDiscoveryQuery(i.query); } catch { continue; }
      if (!hasSignal(parsed)) continue;
      const gift = GIFT_RE.test(` ${norm(i.query)} `) || parsed.occasions.some((o) => GIFT_OCCASIONS.has(o));
      const pc: ProductCtx = { intent: parsed, gift, asked: [] };
      // the product part never calls the (separate) product AI: the plan already understood the request
      parts.push(await productReply(pc, { ...ctx, provider: null }, i.query, false));
      s.product = pc; s.focus = 'product';
    } else if (i.type === 'printDelivery') {
      if (!services.some((x) => x.wantsDelivery) && !dossierAsksDelivery) parts.push(reply({ topic: 'service', text: printDeliveryLine(k) }));
      // the delivery belongs to the printed request of this message: remember it for the follow-ups («التوصيل لإربد»)
      const dest = detectDestination(t);
      if (s.focus === 'dossier' && s.dossier) { s.dossier.delivery = true; s.dossier.destination = dest ?? s.dossier.destination ?? null; }
      if (s.focus === 'service' && s.service) { s.service.fulfilment = 'delivery'; s.service.destination = dest ?? s.service.destination ?? null; }
    } else if (i.type === 'hours') {
      parts.push(infoReply(['hours'], k, { text: t, now: ctx.now }));
      s.lastHoursTurn = s.turns;
    } else if (i.type === 'info') {
      parts.push(infoReply([i.kind], k, { text: t, now: ctx.now }));
    }
  }
  if (!parts.length) return null;
  if (parts.length === 1) {
    // one part (e.g. a dossier that also asked for delivery): its own reply, marked as understood by the plan
    return { session: s, reply: { ...parts[0], engine: 'understanding+local' } };
  }
  const wa = parts.flatMap((p) => p.actions.filter((a) => a.kind === 'whatsapp'));
  const other = dedupe(parts.flatMap((p) => p.actions.filter((a) => a.kind !== 'whatsapp')));
  let actions: AssistantAction[] = other;
  if (wa.length === 1) actions = [wa[0], ...other];
  else if (wa.length > 1) {
    // one prepared message for the whole request (the customer still sends it, and attaches any file, in WhatsApp)
    const GREETING = 'مرحبا مكتبة دير شرف 👋';
    const bodies = wa.map((a) => decodeURIComponent(a.href.split('text=')[1] ?? '').split('\n').filter((l) => l && l !== GREETING).join('\n'));
    const uniq = [...new Set(bodies)];
    // the customer's own words keep the details a plan has no field for («أغلف شهادة التخرج» = WHICH document);
    // the customer sees and sends this message themselves
    const ownLine = `طلبي كما كتبته: «${ownWordsForWhatsApp(raw, 160)}»`;
    let text = [GREETING, 'عندي أكثر من طلب:', ...uniq.map((b, n) => `${n + 1}) ${b}`), ownLine].join('\n');
    if (text.length > WA_MAX_TEXT) text = `${text.slice(0, WA_MAX_TEXT - 1)}…`;
    const label = wa.some((a) => a.label === 'إرسال الملف على واتساب') ? 'إرسال الملف على واتساب' : 'استفسار على واتساب';
    actions = [{ kind: 'whatsapp', label, href: waLink(k.store.whatsappIntl, text), primary: true }, ...other];
  }
  // one question is shown (the first part's): a «tell me one more detail» line of ANOTHER part would point at a
  // question the customer cannot see — drop it there (that part's detail is asked on the next turn)
  const asking = parts.find((p) => p.question);
  const ASK_MORE = 'احكيلي كمان تفصيلة عشان أجهزلك رسالة الاستفسار:';
  const lines = parts.flatMap((p) => (p === asking ? p.text : p.text.split('\n').filter((l) => l !== ASK_MORE).join('\n')).split('\n'))
    .map((l) => l.trim()).filter(Boolean);
  // «أكيد، عنا طباعة المستندات.» + «أكيد، عنا التجليد.» -> «أكيد، عنا طباعة المستندات والتجليد.» (one line, no repetition)
  const AKID = /^أكيد، عنا (.+)\.$/u;
  const akid = lines.map((l) => AKID.exec(l)?.[1] ?? null);
  const names = akid.filter((x): x is string => Boolean(x));
  const merged = names.length > 1
    ? lines.flatMap((l, n) => (akid[n] === null ? [l] : n === akid.findIndex((x) => x !== null) ? [`أكيد، عنا ${names.slice(0, -1).join('، ')} و${names[names.length - 1]}.`] : []))
    : lines;
  const texts = [...new Set(merged)];
  return {
    session: s,
    reply: reply({
      topic: 'multi',
      text: texts.join('\n'),
      notes: [...new Set(parts.flatMap((p) => p.notes))].slice(0, 4),
      products: parts.flatMap((p) => p.products).slice(0, RESULT_LIMIT),
      question: asking?.question ?? null,
      actions,
      engine: 'understanding+local',
    }),
  };
}

// ------------------------------------------------------------------ main entry
export async function handleMessage(session: AssistantSession, rawInput: string, ctx: AssistantContext): Promise<{ session: AssistantSession; reply: AssistantReply }> {
  let raw: string;
  try { raw = validateQuery(rawInput); } catch (e) {
    const msg = e instanceof DiscoveryInputError ? e.message : 'ما فهمت عليك.';
    return { session, reply: reply({ topic: 'help', text: msg }) };
  }
  const s: AssistantSession = structuredCloneSafe(session);
  s.turns += 1;
  if (s.turns > MAX_TURNS) {
    return { session: newSession(), reply: reply({ topic: 'help', text: 'المحادثة طوّلت؛ بلّشت محادثة جديدة. شو بتحب؟', question: { text: 'شو بتحب؟', options: [...START_OPTIONS] } }) };
  }
  const t = norm(raw);
  const k = ctx.knowledge;

  if (RESET_RE.test(` ${t} `)) {
    return { session: newSession(), reply: reply({ topic: 'help', text: 'تمام، بلّشنا من جديد. كيف بقدر أساعدك؟', question: { text: 'شو بتحب؟', options: [...START_OPTIONS] } }) };
  }

  // a message that is ONLY a day («الخميس», «والجمعة؟», «طيب بكرا؟», «يوم السبت»): right after an opening-hours answer it
  // asks for that day's hours; otherwise one clarifying question — never a product search. A product NAME with a day in
  // it («مفكرة الخميس») is not a bare day and is searched as before.
  {
    const day = bareDay(t);
    if (day) {
      if (s.lastHoursTurn !== undefined && s.turns - s.lastHoursTurn <= 2) {
        s.lastHoursTurn = s.turns;
        return { session: s, reply: infoReply(['hours'], k, { text: `دوام ${day.norm}`, now: ctx.now }) };
      }
      return { session: s, reply: reply({ topic: 'info', text: `بتسأل عن دوام المكتبة ${day.label}؟ وإذا بتدور على منتج، اكتبلي اسمه.`,
        question: { text: 'شو بتقصد؟', options: [`دوام ${day.label}`, 'الدوام كامل'] } }) };
    }
  }

  // 0) a compound message and an understanding provider: plan -> strict validation -> the same answer code.
  //    Any provider error, timeout, invalid / single-intent plan -> the local engine below answers as before.
  let understandingTried = false;
  if ((ctx.understanding || ctx.localPlanner) && looksCompound(t, raw)) {
    understandingTried = true;
    const done = await understandTurn(s, raw, t, ctx, 'compound');
    if (done) return done;
  }

  // 0a) an explicit question about delivering STORE ORDERS (products): the store's approved delivery policy, as is
  if (STORE_ORDER_RE.test(t) && detectInfo(t).includes('delivery')) return { session: s, reply: infoReply(['delivery'], k, { text: t, now: ctx.now }) };

  // 0b) DELIVERY FOLLOW-UP of the printed request in focus (a dossier or a printing / copying / scanning / binding
  //     service): «التوصيل لإربد», «عالزرقاء», «وقديش التوصيل؟», «بتوصلوها؟». It continues THAT request (its details +
  //     the destination go into its WhatsApp message) and never uses the store's product-delivery fees or times. Only an
  //     explicit store / products order («توصيل طلبات المتجر») switches to the store policy.
  {
    const fams = messageFamilies(t);
    const dest = detectDestination(t);
    const deliveryOnly = fams.has('delivery') && [...fams].every((f) => f === 'delivery' || f === 'discount');
    const bareDestination = dest !== null && fams.size === 0 && onlyDestination(t);
    if ((deliveryOnly || bareDestination) && !STORE_ORDER_RE.test(t)) {
      if (s.focus === 'dossier' && s.dossier) {
        const d = s.dossier;
        d.delivery = true; d.destination = dest ?? d.destination ?? null;
        const r = dossierReply({ ...d, introduced: true }, ctx);
        const what = r.text.match(/«[^»]+»/)?.[0];
        const where = d.destination ? ` ${toPlace(d.destination)}` : '';
        const text = k.printDelivery === 'yes' && what ? `${printDeliveryLine(k)}\nضفت التوصيل${where} لرسالة ${what} على واتساب.` : `${printDeliveryLine(k)}\n${r.text}`;
        if (r.question) d.asked.push((Object.keys(DOSSIER_Q) as DossierSlot[]).find((x) => DOSSIER_Q[x] === r.question) ?? 'subject');
        return { session: s, reply: { ...r, text } };
      }
      if (s.focus === 'service' && s.service && s.service.kind !== 'giftWrap') {
        s.service.fulfilment = 'delivery'; s.service.destination = dest ?? s.service.destination ?? null;
        const r = serviceReply(s.service, k, { deliveryAsked: true, priceAsked: false });
        markAsked(s.service, r);
        return { session: s, reply: r };
      }
    }
  }

  // 1) dossiers / school material
  const dossierWords = has(t, DOSSIER_RE) || DOSSIER_PHRASE_RE.test(t) || /^دوسيات وتوجيهي$/.test(t);
  if (dossierWords) {
    const slots = stripUndef(parseDossierSlots(raw, t));
    // back to the dossier after another topic: the same dossier, unless the message names a different one
    const d: DossierCtx = continueDossier(s, slots) ?? { kind: null, subject: null, grade: null, branch: null, teacher: null, semester: null, asked: [], introduced: false };
    Object.assign(d, slots);
    if (detectInfo(t).includes('delivery') && !STORE_ORDER_RE.test(t)) { d.delivery = true; d.destination = detectDestination(t) ?? d.destination ?? null; }
    let r = dossierReply(d, ctx);
    if (d.delivery && detectInfo(t).includes('delivery')) r = { ...r, text: `${r.text}\n${printDeliveryLine(k)}` };
    d.introduced = true; if (r.question) d.asked.push((Object.keys(DOSSIER_Q) as DossierSlot[]).find((x) => DOSSIER_Q[x] === r.question) ?? 'subject');
    s.dossier = d; s.focus = 'dossier';
    return { session: s, reply: r };
  }

  // 2) services (printing, copying…)
  const svc = detectService(t) ?? (/^طباعه او تصوير$/.test(t) ? 'generic' : null);
  const info = detectInfo(t);
  const readyAsked = READY_RE.test(` ${t} `);
  const discountAsked = SERVICE_DISCOUNT_RE.test(` ${t} `);
  // «قديش بياخد وقت» is a ready-time question, not a price one
  const priceAsked = /سعر|قديش|بكم|كم حق|كم بتاخذو|التكلفه|تكلفه|price/u.test(t.replace(/قديش (?:بياخد|بدها)|كم (?:بياخد|بدها)/gu, ' '));
  if (svc) {
    const prev = s.service;
    const kind = svc === 'generic' ? (prev?.kind ?? null) : svc;
    const sameKind = prev && (prev.kind === kind || svc === 'generic');
    const sc: ServiceCtx = sameKind && prev ? prev : { kind: null, pages: null, copies: null, color: null, size: null, sides: null, finishing: [], fulfilment: null, fileType: null, asked: [], introduced: null };
    sc.kind = kind;
    Object.assign(sc, stripUndef(parseServiceSlots(t, null)));
    if (info.includes('delivery') && !STORE_ORDER_RE.test(t)) { sc.fulfilment = 'delivery'; sc.destination = detectDestination(t) ?? sc.destination ?? null; }
    if (kind === 'print' || kind === 'photoPrint') sc.finishing = sc.finishing.filter(Boolean);
    const r = serviceReply(sc, k, { deliveryAsked: info.includes('delivery'), priceAsked, readyAsked, discountAsked });
    sc.introduced = sc.kind; markAsked(sc, r);
    s.service = sc; s.focus = 'service';
    return { session: s, reply: r };
  }

  // 3) follow-up answers for the topic in focus
  if (s.focus === 'service' && s.service) {
    const last = s.service.asked[s.service.asked.length - 1] ?? null;
    const slots = stripUndef(parseServiceSlots(t, last));
    const fromQuestion = /^(?:طباعه ملف|تصوير اوراق|تصوير هويه|طباعه صور)$/.test(t);
    if (Object.keys(slots).length || fromQuestion) {
      Object.assign(s.service, slots);
      const r = serviceReply(s.service, k, { deliveryAsked: slots.fulfilment === 'delivery', priceAsked, readyAsked, discountAsked });
      markAsked(s.service, r);
      return { session: s, reply: r };
    }
    if ((priceAsked || readyAsked || discountAsked) && !info.length) {
      return { session: s, reply: serviceReply(s.service, k, { deliveryAsked: false, priceAsked, readyAsked, discountAsked }) };
    }
  }
  if (s.focus === 'dossier' && s.dossier) {
    const slots = stripUndef(parseDossierSlots(raw, t));
    if (Object.keys(slots).length) {
      Object.assign(s.dossier, slots);
      const r = dossierReply(s.dossier, ctx);
      if (r.question) s.dossier.asked.push((Object.keys(DOSSIER_Q) as DossierSlot[]).find((x) => DOSSIER_Q[x] === r.question) ?? 'subject');
      return { session: s, reply: r };
    }
  }

  // 4) store information
  if (/^التوصيل والدفع$/.test(t)) return { session: s, reply: infoReply(['delivery', 'payment'], k) };
  if (info.length) {
    // "بتوصلوا الأوراق المطبوعة؟" while talking about printing -> the printing answer
    if (info.includes('delivery') && s.focus === 'service' && s.service) {
      s.service.fulfilment = 'delivery';
      return { session: s, reply: serviceReply(s.service, k, { deliveryAsked: true, priceAsked: false }) };
    }
    // "…وبتوصلوا؟" right after a dossier question: delivering the dossier (printed material), not store-order fees
    if (info.includes('delivery') && s.focus === 'dossier' && s.dossier) {
      // the delivery line + a short confirmation of the dossier (not the whole dossier answer again); the prepared
      // WhatsApp message now also asks for delivery
      const r = dossierReply({ ...s.dossier, introduced: true }, ctx);
      const withDelivery = (a: AssistantAction): AssistantAction => (a.kind === 'whatsapp'
        ? { ...a, href: waLink(k.store.whatsappIntl, `${decodeURIComponent(a.href.split('text=')[1] ?? '')}\n- بدي توصيل`) } : a);
      const what = r.text.match(/«[^»]+»/)?.[0];
      const text = k.printDelivery === 'yes' && what ? `${printDeliveryLine(k)}\nضفت التوصيل لرسالة ${what} على واتساب.` : `${printDeliveryLine(k)}\n${r.text}`;
      return { session: s, reply: { ...r, text, actions: r.actions.map(withDelivery) } };
    }
    if (info.includes('hours')) s.lastHoursTurn = s.turns;
    return { session: s, reply: infoReply(info, k, { text: t, now: ctx.now }) };
  }
  const faq = matchFaq(t, k);
  if (faq) return { session: s, reply: reply({ topic: 'info', text: faq }) };

  // 5) products / gifts
  let parsed: DiscoveryIntent | null = null;
  try { parsed = parseDiscoveryQuery(raw); } catch { parsed = null; }
  if (parsed && !parsed.recipient && ADULT_RE.test(` ${t} `)) {
    // the person words ("شخص كبير", "صاحبي") are the recipient, not product words to search for
    const keywords = parsed.keywords.filter((w) => !ADULT_RE.test(` ${w} `) && !/^(?:شخص|لشخص|كبير|كبيره)$/u.test(w));
    parsed = { ...parsed, recipient: 'adult', keywords, provenance: { ...parsed.provenance, recipient: 'stated' } };
  }
  if (parsed && /^لطفل صغير$/.test(t)) parsed = { ...parsed, recipient: 'child' };
  const greet = GREET_RE.test(` ${t} `);
  const thanks = THANKS_RE.test(` ${t} `);
  if (parsed && hasSignal(parsed) && !(greet && !parsed.keywords.filter((w) => !GREET_RE.test(` ${w} `)).length && !hasType(parsed) && !parsed.budget && !parsed.age && !parsed.recipient)) {
    const gift = GIFT_RE.test(` ${t} `) || parsed.occasions.some((o) => GIFT_OCCASIONS.has(o));
    // continue the current request only with a DETAIL (for whom, age, budget, a describing word) — or a type for a
    // gift that had none ("بدي هدية" -> "لعبة"). A new gift / a different type starts a new request.
    const prev = s.focus === 'product' ? s.product : null;
    const continuing = Boolean(prev) && (
      (!hasType(parsed) && !gift)
      || (gift && prev!.gift && !hasType(parsed))
      || (hasType(parsed) && !gift && prev!.gift && !hasType(prev!.intent))
      || (hasType(parsed) && hasType(prev!.intent) && typeOf(parsed) === typeOf(prev!.intent) && !gift)
    );
    const pc: ProductCtx = continuing && s.product
      ? { intent: mergeProduct(s.product.intent, parsed), gift: s.product.gift || gift, asked: s.product.asked }
      : { intent: parsed, gift, asked: [] };
    const beforeProduct = structuredCloneSafe(s);
    s.product = pc; s.focus = 'product';
    const r = await productReply(pc, ctx, raw, !continuing);
    // LOW CONFIDENCE: free words only (no product type, not a gift), nothing found, a new request — the local reading
    // is a guess. One understanding attempt; failure -> this same safe local «not found» answer.
    if ((ctx.understanding || ctx.localPlanner) && !understandingTried && !continuing && !gift && !hasType(parsed) && r.products.length === 0
      && lowConfidenceWorthAsking(raw, t)) {
      understandingTried = true;
      const done = await understandTurn(beforeProduct, raw, t, ctx, 'low-confidence');
      if (done) return done;
    }
    return { session: s, reply: r };
  }
  if (thanks) return { session: s, reply: reply({ topic: 'greeting', text: 'العفو، تحت أمرك 🌷 إذا بدك إشي ثاني احكيلي.' }) };
  if (greet) return { session: s, reply: reply({ topic: 'greeting', text: `أهلا وسهلا بمكتبة دير شرف العلمية 🌷 كيف بقدر أساعدك؟`, question: { text: 'شو بتحب؟', options: [...START_OPTIONS] } }) };
  // LOW CONFIDENCE: the local engine read nothing it can answer. One understanding attempt (never twice per message);
  // a failed / invalid / timed-out plan -> the same safe «ما فهمت» answer below.
  if ((ctx.understanding || ctx.localPlanner) && !understandingTried && lowConfidenceWorthAsking(raw, t)) {
    const done = await understandTurn(s, raw, t, ctx, 'low-confidence');
    if (done) return done;
  }
  return { session: s, reply: reply({ topic: 'help', text: 'ما فهمت عليك منيح. بتقدر تسألني عن منتج أو هدية، أو طباعة وتصوير، أو دوسيات، أو التوصيل والدفع.',
    question: { text: 'شو بتحب؟', options: [...START_OPTIONS] }, actions: [wa(k, 'احكي مع المكتبة على واتساب', 'عندي سؤال:', [ownWordsForWhatsApp(raw, 200)], null, false)] }) };
}

function matchFaq(t: string, k: StoreKnowledge): string | null {
  for (const f of k.faq) {
    const q = norm(f.q).split(' ').filter((w) => w.length >= 3);
    if (q.length && q.filter((w) => t.includes(w)).length >= Math.max(2, Math.ceil(q.length * 0.6))) return f.a;
  }
  return null;
}

function markAsked(sc: ServiceCtx, r: AssistantReply): void {
  if (!r.question) return;
  const slot = r.question === PHOTO_COUNT_Q ? 'pages' : (Object.keys(SERVICE_Q) as ServiceSlot[]).find((x) => SERVICE_Q[x] === r.question);
  if (slot && !sc.asked.includes(slot)) sc.asked.push(slot);
}

function stripUndef<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as Partial<T>;
}

function structuredCloneSafe<T>(o: T): T {
  return JSON.parse(JSON.stringify(o)) as T;
}
