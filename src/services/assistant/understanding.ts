// Understanding layer (phase 1): a provider — a FAKE one locally; a real model only after a separate approval — turns ONE
// customer message into a PLAN: up to 3 intents from a CLOSED list. It never writes the answer.
//
//   message ──provider──► raw JSON ──validatePlan()──► TurnPlan | null ──executePlan() (conversation.ts)──► reply
//                                                       └─ null (anything invalid) ──► the local engine answers as before
//
// The plan has NO field for a price, stock, age, time / date, availability or free text for the customer: a provider
// cannot "say" any of those. Every number must be written in the customer's own message; every value comes from a
// closed list; a product query may only use words of the message. One invalid field rejects the WHOLE plan.
// Pure module (no I/O, no imports from the engine).
import { normalizeArabic, numberWordsToDigits, tokenize } from '../discovery/arabicText.ts';

export const PLAN_SERVICES = ['print', 'copy', 'idCopy', 'photoPrint', 'lamination', 'binding', 'scan'] as const;
export const PLAN_INFO = ['delivery', 'payment', 'returns', 'address', 'contact', 'order', 'discount', 'privacy', 'services'] as const;
export const PLAN_SUBJECTS = ['رياضيات', 'لغة عربية', 'لغة إنجليزية', 'فيزياء', 'كيمياء', 'أحياء', 'علوم الأرض', 'علوم', 'تاريخ', 'جغرافيا',
  'تربية إسلامية', 'حاسوب', 'ثقافة مالية', 'لغة فرنسية', 'اجتماعيات', 'تربية وطنية'] as const;
export const PLAN_GRADES = ['توجيهي', 'الصف الحادي عشر', 'الصف العاشر', 'الصف التاسع', 'الصف الثامن', 'الصف السابع',
  ...Array.from({ length: 6 }, (_, i) => `الصف ${i + 1}`)] as const;
export const PLAN_SEMESTERS = ['الفصل الأول', 'الفصل الثاني'] as const;
export const PLAN_HOURS_WHEN = ['week', 'day', 'now', 'today', 'tomorrow', 'night_of', 'after_midnight'] as const;
export const MAX_INTENTS = 3;
export const MAX_PLAN_CHARS = 2000;

export type PlanService = typeof PLAN_SERVICES[number];
export type PlanIntent =
  | { type: 'service'; service: PlanService; pages?: number; copies?: number; color?: 'color' | 'bw'; sides?: 1 | 2; fileType?: 'pdf' | 'word' | 'image';
      wantsDelivery?: boolean; asksPrice?: boolean; asksReadyTime?: boolean; asksDiscount?: boolean }
  | { type: 'dossier'; subject?: string; grade?: string; semester?: string; asksPrice?: boolean; asksDelivery?: boolean }
  | { type: 'product'; query: string }
  | { type: 'printDelivery' }
  | { type: 'hours'; when: typeof PLAN_HOURS_WHEN[number]; day?: number }
  | { type: 'info'; kind: typeof PLAN_INFO[number] };
export interface TurnPlan { intents: PlanIntent[] }

/** Provider contract: understand ONE message (+ a short context of topic names only — no personal data). */
export interface UnderstandingProvider {
  id: string;
  understand(message: string, opts: { context: { focus: string | null }; signal: AbortSignal }): Promise<unknown>;
}

/** every field a model may fill, per intent type — the ONE source for the schema below and for checkPlan() */
const FIELD_SCHEMA = {
  service: {
    service: { type: 'string', enum: [...PLAN_SERVICES] },
    pages: { type: 'integer', minimum: 1, maximum: 5000 }, copies: { type: 'integer', minimum: 1, maximum: 500 },
    color: { type: 'string', enum: ['color', 'bw'] }, sides: { type: 'integer', enum: [1, 2] }, fileType: { type: 'string', enum: ['pdf', 'word', 'image'] },
    wantsDelivery: { type: 'boolean' }, asksPrice: { type: 'boolean' }, asksReadyTime: { type: 'boolean' }, asksDiscount: { type: 'boolean' },
  },
  dossier: {
    subject: { type: 'string', enum: [...PLAN_SUBJECTS] }, grade: { type: 'string', enum: [...PLAN_GRADES] }, semester: { type: 'string', enum: [...PLAN_SEMESTERS] },
    asksPrice: { type: 'boolean' }, asksDelivery: { type: 'boolean' },
  },
  product: { query: { type: 'string', maxLength: 60 } },
  printDelivery: {},
  hours: { when: { type: 'string', enum: [...PLAN_HOURS_WHEN] }, day: { type: 'integer', minimum: 0, maximum: 6 } },
  info: { kind: { type: 'string', enum: [...PLAN_INFO] } },
} as const;
const SLOT_REQUIRED: Record<string, string[]> = { service: ['service'], dossier: [], product: ['query'], hours: ['when'], info: ['kind'] };
const slotArray = (t: keyof typeof FIELD_SCHEMA) => ({
  type: 'array', maxItems: MAX_INTENTS,
  items: { type: 'object', additionalProperties: false, required: SLOT_REQUIRED[t], properties: FIELD_SCHEMA[t] },
});
/**
 * The JSON schema a real model is asked to fill — v2 "slots": ONE array per intent type, each item holding ONLY that
 * type's fields (additionalProperties false everywhere). No anyOf / oneOf (not documented for Workers AI JSON mode), so a
 * plain-object decoder cannot put «when» on a service or «wantsDelivery» on a product (round 1+2 Scout refusals).
 * checkPlan() accepts this shape and the internal {intents:[…]} shape, with the same strict rules for both.
 */
export const PLAN_JSON_SCHEMA = Object.freeze({
  type: 'object', additionalProperties: false,
  required: ['service', 'dossier', 'product', 'printDelivery', 'hours', 'info'],
  properties: {
    service: slotArray('service'), dossier: slotArray('dossier'), product: slotArray('product'),
    printDelivery: { type: 'boolean' },
    hours: slotArray('hours'), info: slotArray('info'),
  },
});
const SLOT_KEYS = ['service', 'dossier', 'product', 'printDelivery', 'hours', 'info'] as const;

const ALLOWED_KEYS = Object.fromEntries(Object.entries(FIELD_SCHEMA).map(([t, f]) => [t, ['type', ...Object.keys(f)]])) as unknown as Record<PlanIntent['type'], readonly string[]>;
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isBool = (v: unknown) => v === undefined || typeof v === 'boolean';
const inList = (list: readonly unknown[], v: unknown) => list.includes(v as never);
const DAY_IN_TEXT = /احد|اثنين|اتنين|تنين|ثلاثا|تلاتا|اربعا|خميس|جمعه|سبت|اليوم|بكره|بكرا|sunday|monday|tuesday|wednesday|thursday|friday|saturday|today|tomorrow/u;

/**
 * Arabic DUAL of a countable noun = the quantity 2, only for a closed list and only for the matching field
 * («صورتين / ورقتين / صفحتين» -> pages 2, «نسختين» -> copies 2). Not «وجهين» (= two-sided, a `sides` value), not
 * time words («يومين», «ساعتين»), not anything else. Normalized text (ة -> ه does not touch the dual «تين»).
 */
export const DUAL_FOR: Readonly<Record<'pages' | 'copies', RegExp>> = Object.freeze({
  pages: /(?:^|\s)(?:ب|و|ل)?(?:صورتين|ورقتين|صفحتين)(?=\s|$)/u,
  copies: /(?:^|\s)(?:ب|و|ل)?نسختين(?=\s|$)/u,
});
/** "30" must be written in the message (digits, number words, or a listed dual for 2) — never invented */
function numberInText(n: number, normalizedDigits: string, field?: 'pages' | 'copies'): boolean {
  if (tokenize(normalizedDigits).some((t) => /^\d+$/.test(t) && Number(t) === n)) return true;
  return n === 2 && field !== undefined && DUAL_FOR[field].test(normalizedDigits);
}

// scan vs photocopy: a plan may not CONTRADICT the message («اعمل سكان لهويه» is a scan, never an ID photocopy)
const SCAN_WORDS = /سكان|سكانر|سكنر|مسح ضوئي|ممسوح|scan/u;
const COPY_WORDS = /(?:^|\s)(?:ب|و|ل)?(?:ا|ن|ت|ي|بت|بن)?صور(?:لي|ليه|لك|و|وا|ولي|وها|وهم|ها|هم)?(?=\s|$)|تصوير|نسخ|فوتوكوبي|photocopy|(?:^|\s)copy/u;

/** every key the JSON schema knows (anything else is "unknown") */
const SCHEMA_KEYS: ReadonlySet<string> = new Set(Object.values(ALLOWED_KEYS).flat().concat(['asksDelivery']));
/** keys that MUST hold a value for the type: null there is refused, never dropped */
const REQUIRED_KEYS: Record<PlanIntent['type'], readonly string[]> = {
  service: ['type', 'service'], dossier: ['type'], product: ['type', 'query'], printDelivery: ['type'], hours: ['type', 'when'], info: ['type', 'kind'],
};
/**
 * Refusal reason: a CLOSED vocabulary — fixed words + schema key / type names only (checked against SCHEMA_KEYS /
 * ALLOWED_KEYS), never model text or message text, so it can be logged and returned safely.
 */
export type PlanCheck = { plan: TurnPlan | null; reason: string | null; droppedNulls: number };
const safeKey = (k: string) => (SCHEMA_KEYS.has(k) ? k : 'other');

/**
 * Strict validation with a reason. One invalid field rejects the WHOLE plan.
 * Only relaxation: a key the SCHEMA knows whose value is exactly null is treated as absent ("not said") — when it is
 * optional for that intent type, or belongs to another type (a schema-filling model may emit every key as null).
 * null for a REQUIRED key, null anywhere else (top level, intent itself), unknown keys, and any non-null value of a
 * key that does not belong to the type are still refused.
 */
export function checkPlan(raw: unknown, message: string): PlanCheck {
  let dropped = 0;
  const no = (reason: string): PlanCheck => ({ plan: null, reason, droppedNulls: dropped });
  let v: unknown = raw;
  if (typeof v === 'string') {
    const s = v.trim();
    if (!s.startsWith('{') || !s.endsWith('}')) return no('NOT_JSON_OBJECT');
    if (s.length > MAX_PLAN_CHARS) return no('TOO_LONG');
    try { v = JSON.parse(s); } catch { return no('BAD_JSON'); }
  }
  if (!isObj(v)) return no('NOT_JSON_OBJECT');
  try { if (JSON.stringify(v).length > MAX_PLAN_CHARS) return no('TOO_LONG'); } catch { return no('BAD_JSON'); }
  let list: unknown;
  if ('intents' in v) {
    if (Object.keys(v).some((k) => k !== 'intents')) return no('EXTRA_TOP_KEY');
    list = v.intents;
  } else {
    // v2 slots -> the same internal list (then exactly the same checks)
    if (Object.keys(v).some((k) => !(SLOT_KEYS as readonly string[]).includes(k))) return no('EXTRA_TOP_KEY');
    const items: unknown[] = [];
    for (const k of SLOT_KEYS) {
      const slot = v[k];
      if (slot === undefined || slot === null) { if (slot === null) dropped++; continue; }
      if (k === 'printDelivery') {
        if (typeof slot !== 'boolean') return no('BAD_SLOT:printDelivery');
        if (slot) items.push({ type: 'printDelivery' });
        continue;
      }
      if (!Array.isArray(slot)) return no(`BAD_SLOT:${k}`);
      for (const it of slot) {
        if (!isObj(it)) return no('BAD_INTENT');
        if ('type' in it) return no(`CROSS_TYPE_KEY:${k}.type`);  // the slot IS the type
        items.push({ type: k, ...it });
      }
    }
    list = items;
  }
  if (!Array.isArray(list)) return no('BAD_INTENTS');
  if (list.length < 1) return no('NO_INTENTS');
  if (list.length > MAX_INTENTS) return no('TOO_MANY_INTENTS');
  const text = numberWordsToDigits(normalizeArabic(message));
  // the customer's words, also without an attached conjunction / preposition / article («ودفتر» -> «دفتر»): still
  // only words the customer wrote — nothing is added
  const words = new Set(tokenize(text).flatMap((w) => {
    const m = /^(?:وال|بال|لل|فال|كال|و|ب|ل|ف|ك|ال)(.{2,})$/u.exec(w);
    return m ? [w, m[1]] : [w];
  }));
  const out: PlanIntent[] = [];
  for (const raw0 of list) {
    if (!isObj(raw0)) return no('BAD_INTENT');
    if (typeof raw0.type !== 'string' || !(raw0.type in ALLOWED_KEYS)) return no('BAD_TYPE');
    const type = raw0.type as PlanIntent['type'];
    const it: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(raw0)) {
      if (!SCHEMA_KEYS.has(k)) return no(`UNKNOWN_KEY:${safeKey(k)}`);
      if (val === null) {
        if (REQUIRED_KEYS[type].includes(k)) return no(`NULL_REQUIRED:${type}.${k}`);
        dropped++; continue;                                   // known key, "not said" -> absent
      }
      if (!ALLOWED_KEYS[type].includes(k)) return no(`CROSS_TYPE_KEY:${type}.${k}`);
      it[k] = val;
    }
    switch (type) {
      case 'service': {
        if (!inList(PLAN_SERVICES, it.service)) return no('BAD_ENUM:service.service');
        for (const k of ['pages', 'copies'] as const) {
          if (it[k] === undefined) continue;
          const n = it[k];
          if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > (k === 'pages' ? 5000 : 500)) return no(`BAD_NUMBER:${k}`);
          if (!numberInText(n as number, text, k)) return no(`NUMBER_NOT_IN_TEXT:${k}`);
        }
        const scanSaid = SCAN_WORDS.test(text), copySaid = COPY_WORDS.test(text);
        if ((it.service === 'idCopy' || it.service === 'copy') && scanSaid && !copySaid) return no(`CONTRADICTS_MESSAGE:${it.service as string}`);
        if (it.service === 'scan' && copySaid && !scanSaid) return no('CONTRADICTS_MESSAGE:scan');
        if (it.color !== undefined && !inList(['color', 'bw'], it.color)) return no('BAD_ENUM:service.color');
        if (it.sides !== undefined && !inList([1, 2], it.sides)) return no('BAD_ENUM:service.sides');
        if (it.fileType !== undefined && !inList(['pdf', 'word', 'image'], it.fileType)) return no('BAD_ENUM:service.fileType');
        for (const k of ['wantsDelivery', 'asksPrice', 'asksReadyTime', 'asksDiscount']) if (!isBool(it[k])) return no(`BAD_BOOL:${k}`);
        out.push({ ...it } as PlanIntent);
        break;
      }
      case 'dossier': {
        if (it.subject !== undefined && !inList(PLAN_SUBJECTS, it.subject)) return no('BAD_ENUM:dossier.subject');
        if (it.grade !== undefined && !inList(PLAN_GRADES, it.grade)) return no('BAD_ENUM:dossier.grade');
        if (it.semester !== undefined && !inList(PLAN_SEMESTERS, it.semester)) return no('BAD_ENUM:dossier.semester');
        for (const k of ['asksPrice', 'asksDelivery']) if (!isBool(it[k])) return no(`BAD_BOOL:${k}`);
        out.push({ ...it } as PlanIntent);
        break;
      }
      case 'product': {
        if (typeof it.query !== 'string') return no('BAD_QUERY');
        const q = numberWordsToDigits(normalizeArabic(it.query));
        const qt = tokenize(q);
        if (q.length < 2 || it.query.length > 60 || !qt.length) return no('BAD_QUERY');
        // only the customer's own words: a provider cannot add a product name, a brand or a claim
        if (!qt.every((w) => words.has(w))) return no('QUERY_NOT_IN_MESSAGE');
        out.push({ type: 'product', query: it.query.trim() });
        break;
      }
      case 'printDelivery':
        out.push({ type: 'printDelivery' });
        break;
      case 'hours': {
        if (!inList(PLAN_HOURS_WHEN, it.when)) return no('BAD_ENUM:hours.when');
        if (it.day !== undefined && (!Number.isInteger(it.day) || (it.day as number) < 0 || (it.day as number) > 6)) return no('BAD_NUMBER:day');
        if (it.day !== undefined && !DAY_IN_TEXT.test(text)) return no('DAY_NOT_IN_TEXT');
        out.push({ type: 'hours', when: it.when as typeof PLAN_HOURS_WHEN[number], ...(it.day !== undefined ? { day: it.day as number } : {}) });
        break;
      }
      case 'info':
        if (!inList(PLAN_INFO, it.kind)) return no('BAD_ENUM:info.kind');
        out.push({ type: 'info', kind: it.kind as typeof PLAN_INFO[number] });
        break;
      default:
        return no('BAD_TYPE');
    }
  }
  // the same intent twice is noise, not two requests
  const seen = new Set<string>();
  const dedup = out.filter((i) => { const key = JSON.stringify([i.type, (i as { service?: string }).service, (i as { kind?: string }).kind]); return seen.has(key) ? false : (seen.add(key), true); });
  return { plan: { intents: dedup }, reason: null, droppedNulls: dropped };
}

/** Strict validation. Returns a clean plan, or null when ANYTHING is wrong (the caller then uses the local engine). */
export function validatePlan(raw: unknown, message: string): TurnPlan | null {
  return checkPlan(raw, message).plan;
}

// ------------------------------------------------------------------ privacy before ANY external call
/**
 * Best-effort removal of personal data from a customer message before it leaves the browser / reaches a model.
 * Pattern based, so NOT a guarantee (a bare name with no lead word, a spelled-out number or an unusual address is not
 * recognised) — that is why the trial uses synthetic messages only and nothing derived from a message is stored or logged.
 * Removed: e-mails (also «name @ host.com» and «name at host dot com»), links, IBAN / account numbers, passport-style
 * ids (letters + 6-9 digits), phone numbers and any run of 7+ digits (IDs, cards; spaces, dashes, dots, brackets
 * allowed), the address after «عنواني / ساكن في / سكني / بيتي في / my address is / I live in» and street / building /
 * floor parts (شارع، حي، عمارة، بناية، طابق، شقة، street, building…), and the name after «اسمي / إسمي / انا اسمي / الاسم
 * / على اسم / باسم / معك|معاك (at the start) / my name is / I'm|I am|this is + Capitalised name».
 * Quantities («30 ورقة», «2 نسخ») are kept: the plan needs them. Applied twice: by the caller and inside the trial Worker.
 */
const STOP = '(?:و?بدي|بدنا|بدّي|ممكن|كم|هل|عندي|اريد|أريد|لو|please|and|i|want|need|can|how)';
const WORD = '[^\\s،,.؟?!:؛;]+';
const NEXT = (max: number, w = WORD) => `(?:\\s+(?!${STOP}(?:\\s|$))${w}){0,${max}}`;
const ADDR_WORD = '[^\\s.؟?!:؛;]+'; // an address may contain commas («شارع وصفي التل، تلاع العلي»)
const START = '(?<=^|[\\s،,.(:؛;])';
export function redactForModel(message: string): { text: string; redactions: number } {
  let n = 0;
  const sub = (re: RegExp, by: string) => (s: string) => s.replace(re, () => { n++; return by; });
  const keepLead = (re: RegExp, by: string) => (s: string) => s.replace(re, (_m: string, lead: string) => { n++; return `${lead} ${by}`; });
  const toLatin = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  let t = toLatin(String(message ?? '')).replace(/[​-‏‪-‮⁦-⁩]/g, '');
  t = sub(/[^\s@،,]+\s*@\s*[^\s@،,]+\s*\.\s*[a-z]{2,}/gi, '[email]')(t);
  t = sub(/\b[a-z0-9._-]+\s+(?:at|\[at\]|\(at\))\s+[a-z0-9-]+\s+(?:dot|\.)\s+[a-z]{2,}\b/gi, '[email]')(t);
  t = sub(/https?:\/\/\S+|www\.\S+/gi, '[link]')(t);
  t = sub(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,8}(?:\s?[A-Z0-9]{1,4})?\b/gi, '[number]')(t);
  t = sub(/\b[A-Z]{1,2}\d{6,9}\b/gi, '[id]')(t);
  t = sub(/(?:\+|00)?\(?\d(?:[\s\-.()]{0,2}\d){6,}/g, '[number]')(t);
  // addresses: after a lead phrase (up to 7 words, stops at punctuation / «بدي…»), then any remaining street/building part
  t = keepLead(new RegExp(`${START}((?:و)?(?:عنواني|عنوانّي|عنوان(?:\\s+(?:البيت|بيتي|التوصيل|التسليم))|ساكن(?:ة)?\\s+(?:في|ب)|ساكنين\\s+(?:في|ب)|سكني|بيتي\\s+(?:في|ب)|بيتنا\\s+(?:في|ب)|my address is|my address:|address:|i live (?:in|at|on)|deliver to|ship to))\\s*:?\\s*${ADDR_WORD}${NEXT(7, ADDR_WORD)}`, 'giu'), '[address]')(t);
  t = sub(new RegExp(`${START}(?:و)?(?:شارع|ش\\.|حي|ضاحية|عمارة|عماره|بناية|بنايه|مبنى|طابق|ط\\.|شقة|شقه|street|st\\.|road|rd\\.|building|bldg|apt|apartment|floor)\\s+${WORD}${NEXT(1)}`, 'giu'), '[address]')(t);
  // names: one or two words after a lead, keeping the customer's own lead words
  t = keepLead(new RegExp(`${START}((?:و)?(?:(?:انا|أنا)\\s+)?(?:اسمي|إسمي|الاسم|الإسم|على\\s+اسم|على\\s+إسم|باسم|بإسم)|my name is|name:)\\s*:?\\s*${WORD}${NEXT(1)}`, 'giu'), '[name]')(t);
  t = keepLead(new RegExp(`^((?:(?:مرحبا|مرحباً|السلام عليكم|هاي|اهلين|أهلين)\\S*\\s+)?(?:معك|معاك|معكم|معاكم))\\s+${WORD}${NEXT(1)}`, 'iu'), '[name]')(t);
  t = keepLead(/(?<=^|[\s,.(])((?:[Ii]'m|I am|[Tt]his is|[Ii]t's))\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?/gu, '[name]')(t);
  return { text: t.replace(/\s+/g, ' ').trim(), redactions: n };
}
