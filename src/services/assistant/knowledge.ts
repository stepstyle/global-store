// The library assistant's knowledge base — CONFIRMED facts only.
//
// Two layers:
//   1. DEFAULT_KNOWLEDGE (this file): facts the live site already publishes or enforces — address, phone/WhatsApp,
//      delivery fees (read from the order Worker's own pricing table, the one checkout uses), payment methods, the
//      returns rule, the volume discount. Nothing here is guessed.
//   2. An owner-edited override (Firestore publicConfig/assistant, edited from the admin "المساعد" tab): which services
//      exist, working hours, FAQ. Until the owner fills a field it stays UNKNOWN and the assistant says so and sends
//      the customer to WhatsApp — it never claims that a service exists on its own.
// SERVICE PRICES: never stored, never shown (owner decision 2026-12-01). A price question gets SERVICE_PRICE_ANSWER and
// WhatsApp; an old saved price field is dropped on read. Product and delivery prices are not affected (store data).
// Pure module (no I/O). The override is validated by sanitizeKnowledgeOverride() before it is used or saved.
import { AMMAN_AREA_PRICES, OUTSIDE_AMMAN_SHIPPING, FAST_DELIVERY_SURCHARGE, VOLUME_DISCOUNT_MIN_ITEMS_EXCLUSIVE, VOLUME_DISCOUNT_RATE } from '../../../workers/order-worker/src/pricing-config.js';
import { STORE_PHONE_LOCAL, STORE_PHONE_INTL } from '../../config/contact.ts';
import { OWNER_WEEKLY_HOURS, sanitizeWeeklyHours, type WeeklyHours } from './hours.ts';

export type Availability = 'yes' | 'no' | 'unknown';

export const SERVICE_IDS = ['print', 'copy', 'idCopy', 'photoPrint', 'lamination', 'binding', 'scan'] as const;
export type ServiceId = typeof SERVICE_IDS[number];

export interface ServiceInfo {
  id: ServiceId;
  nameAr: string;
  /** set by the owner only; 'unknown' = never claim it exists */
  available: Availability;
  /** short owner note shown with the answer ("بنجلّد بالسبايرل والكعب الحراري") — never a price */
  note: string | null;
}

/** the only answer to "how much is the service?" (owner's wording, 2026-12-01) */
export const SERVICE_PRICE_ANSWER = 'السعر حسب تفاصيل طلبك، تواصل معنا على واتساب ومنأكدلك السعر قبل التنفيذ.';

export interface FaqEntry { q: string; a: string }

export interface StoreKnowledge {
  store: {
    nameAr: string;
    nameEn: string;
    addressAr: string;
    mapsUrl: string;
    phoneLocal: string;
    whatsappIntl: string;
    since: number;
  };
  /** opening hours per weekday (Asia/Amman), see hours.ts; null = not registered -> the assistant never invents hours */
  weeklyHours: WeeklyHours | null;
  /** optional owner text shown with the hours (no prices / links / phone numbers); also an older text-only setting */
  hours: string | null;
  delivery: {
    /** Amman area fees, JOD, from the order Worker's table (checkout uses the same) */
    ammanMin: number;
    ammanMax: number;
    outsideAmman: number;
    fastSurchargeAmman: number;
    standardHours: number;
    fastHours: number;
  };
  payment: { cashOnDelivery: true; cliq: true };
  returns: { hours: number; manufacturingDefectsOnly: true };
  volumeDiscount: { minItemsExclusive: number; rate: number };
  services: Record<ServiceId, ServiceInfo>;
  /** delivering PRINTED papers (not the same as delivering store orders) */
  printDelivery: Availability;
  /** dossiers / summaries / exam booklets sold by the library (beyond what is listed on the site) */
  dossiers: { available: Availability; note: string | null };
  faq: FaqEntry[];
  /** ISO time of the owner's last edit; null = defaults only */
  updatedAt: string | null;
}

const SERVICE_NAMES: Record<ServiceId, string> = {
  print: 'طباعة المستندات (PDF / Word)',
  copy: 'تصوير الأوراق',
  idCopy: 'تصوير الهويات',
  photoPrint: 'طباعة الصور',
  lamination: 'التغليف (تلبيس حراري)',
  binding: 'التجليد / السبايرل',
  scan: 'المسح الضوئي (سكانر)',
};

const areaPrices = Object.values(AMMAN_AREA_PRICES as Record<string, number>).filter((n) => typeof n === 'number');

/**
 * Services CONFIRMED BY THE STORE OWNER on 2026-12-01 (owner's written list — not inferred from the site):
 *   1 طباعة ملفات PDF وWord -> print          2 تصوير الأوراق والهويات -> copy + idCopy   3 طباعة الصور -> photoPrint
 *   4 التجليد -> binding                      5 التغليف الحراري -> lamination            6 السكانر -> scan
 *   7 تجهيز الدوسيات والملازم -> dossiers (the PREPARATION service only: no specific dossier / edition / teacher)
 *   8 توصيل المطبوعات -> printDelivery (no special fee, time or area beyond the approved delivery policy)
 * No prices (owner decision). The owner's later settings from the admin tab (publicConfig/assistant) take priority:
 * a service set there to «غير متوفرة» / «غير محدد» is shown that way.
 */
export const OWNER_CONFIRMED = Object.freeze({
  confirmedAt: '2026-12-01',
  services: Object.freeze(['print', 'copy', 'idCopy', 'photoPrint', 'binding', 'lamination', 'scan'] as ServiceId[]),
  dossierPreparation: true,
  printDelivery: true,
});

export const DEFAULT_KNOWLEDGE: StoreKnowledge = Object.freeze({
  store: {
    nameAr: 'مكتبة دير شرف العلمية',
    nameEn: 'Dair Sharaf Scientific Library',
    addressAr: 'عمّان - دوار النزهة - مقابل بنك الأردن',
    mapsUrl: 'https://maps.app.goo.gl/JeK1tvF4jysnLgjM9?g_st=iw',
    phoneLocal: STORE_PHONE_LOCAL,
    whatsappIntl: STORE_PHONE_INTL,
    since: 2000,
  },
  // the owner's approved opening hours (2026-12-01); the admin tab can change them (its saved value wins)
  weeklyHours: OWNER_WEEKLY_HOURS,
  hours: null,
  delivery: {
    ammanMin: Math.min(...areaPrices),
    ammanMax: Math.max(...areaPrices),
    outsideAmman: OUTSIDE_AMMAN_SHIPPING,
    fastSurchargeAmman: FAST_DELIVERY_SURCHARGE,
    standardHours: 48,
    fastHours: 12,
  },
  payment: { cashOnDelivery: true, cliq: true },
  returns: { hours: 24, manufacturingDefectsOnly: true },
  volumeDiscount: { minItemsExclusive: VOLUME_DISCOUNT_MIN_ITEMS_EXCLUSIVE, rate: VOLUME_DISCOUNT_RATE },
  services: Object.fromEntries(SERVICE_IDS.map((id) => [id, { id, nameAr: SERVICE_NAMES[id], available: OWNER_CONFIRMED.services.includes(id) ? 'yes' : 'unknown', note: null }])) as Record<ServiceId, ServiceInfo>,
  printDelivery: OWNER_CONFIRMED.printDelivery ? 'yes' : 'unknown',
  dossiers: { available: OWNER_CONFIRMED.dossierPreparation ? 'yes' : 'unknown', note: null },
  faq: [],
  updatedAt: null,
}) as StoreKnowledge;

// ------------------------------------------------------------------ owner override (validated)
export const MAX_TEXT = 200;
export const MAX_FAQ = 20;

/** the only shape the owner can save / the site will read */
export interface KnowledgeOverride {
  weeklyHours?: WeeklyHours | null;
  hours?: string | null;
  services?: Partial<Record<ServiceId, { available?: Availability; note?: string | null }>>;
  printDelivery?: Availability;
  dossiers?: { available?: Availability; note?: string | null };
  faq?: FaqEntry[];
  updatedAt?: string | null;
}

const AV: readonly Availability[] = ['yes', 'no', 'unknown'];
/**
 * The document is PUBLIC (every visitor's browser reads it): no links, e-mail addresses or phone numbers in the owner's
 * text — the store's own phone / WhatsApp come from src/config/contact.ts only. Such text is refused (null), and the
 * admin tab tells the owner instead of saving it. No amounts of money either: service prices are never published
 * (product and delivery prices come from the store data, not from this text).
 */
export function rejectedReason(s: string): string | null {
  if (/https?:\/\/|www\.|[a-z0-9-]+\.(?:com|net|org|jo|me|io|ly)\b/i.test(s)) return 'رابط';
  if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(s)) return 'بريد إلكتروني';
  const latin = s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  if (/(?:\+|00)?(?:\d[\s\-.]?){7,}/.test(latin)) return 'رقم هاتف أو رقم طويل';
  if (PRICE_TEXT.test(latin)) return 'سعر';
  return null;
}
/** an amount of money or "free" ("5 قروش", "نص دينار", "2 JD", "ببلاش") */
const PRICE_TEXT = /(?:\d|نص|ربع|خمس|عشر)[^\n]{0,12}?(?:قرش|قروش|فلس|فلوس|دينار|دنانير|ليره|ليرة|ليرات|jd|jod|د\.?\s?أ)|(?:^|\s)(?:قرش|قروش|فلس|دينار|دنانير|jd|jod)\s*\d|مجان|ببلاش|\bfree\b/iu;
/** plain short text: no control chars, no markup, no links / e-mails / phone numbers, trimmed, capped */
function cleanText(v: unknown, max = MAX_TEXT): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001F\u007F<>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (rejectedReason(s)) return null;
  return s.slice(0, max);
}
const av = (v: unknown): Availability | undefined => (AV.includes(v as Availability) ? (v as Availability) : undefined);

/** Keeps only known fields with valid values. Anything else (prices as numbers, products, links, scripts) is dropped. */
export function sanitizeKnowledgeOverride(raw: unknown): KnowledgeOverride {
  const out: KnowledgeOverride = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  if ('hours' in r) out.hours = cleanText(r.hours);
  // an invalid schedule is ignored (the confirmed default stays) instead of showing wrong hours
  if ('weeklyHours' in r) { const w = r.weeklyHours === null ? null : sanitizeWeeklyHours(r.weeklyHours); if (w !== null || r.weeklyHours === null) out.weeklyHours = w; }
  if (r.services && typeof r.services === 'object' && !Array.isArray(r.services)) {
    const s: KnowledgeOverride['services'] = {};
    for (const id of SERVICE_IDS) {
      const v = (r.services as Record<string, unknown>)[id];
      if (!v || typeof v !== 'object') continue;
      const x = v as Record<string, unknown>;
      const e: { available?: Availability; note?: string | null } = {};
      const a = av(x.available); if (a) e.available = a;
      // an old 'priceNote' (or any other field) is ignored: service prices are never published
      if ('note' in x) e.note = cleanText(x.note);
      if (Object.keys(e).length) s[id] = e;
    }
    out.services = s;
  }
  const pd = av(r.printDelivery); if (pd) out.printDelivery = pd;
  if (r.dossiers && typeof r.dossiers === 'object') {
    const d = r.dossiers as Record<string, unknown>;
    const a = av(d.available);
    out.dossiers = { ...(a ? { available: a } : {}), ...('note' in d ? { note: cleanText(d.note) } : {}) };
  }
  if (Array.isArray(r.faq)) {
    out.faq = r.faq.slice(0, MAX_FAQ).map((f) => (f && typeof f === 'object' ? { q: cleanText((f as FaqEntry).q, 120), a: cleanText((f as FaqEntry).a, 400) } : null))
      .filter((f): f is FaqEntry => Boolean(f && f.q && f.a));
  }
  if (typeof r.updatedAt === 'string' && !Number.isNaN(Date.parse(r.updatedAt))) out.updatedAt = new Date(r.updatedAt).toISOString();
  return out;
}

/** defaults + a sanitized override. The confirmed site facts (store, delivery, payment, returns) are never overridden. */
export function mergeKnowledge(override: unknown, base: StoreKnowledge = DEFAULT_KNOWLEDGE): StoreKnowledge {
  const o = sanitizeKnowledgeOverride(override);
  const services = Object.fromEntries(SERVICE_IDS.map((id) => {
    const b = base.services[id]; const x = o.services?.[id] ?? {};
    const available = x.available ?? b.available;
    // a note only means something for a service the owner marked available
    return [id, { ...b, available, note: available === 'yes' ? (x.note !== undefined ? x.note : b.note) : null }];
  })) as Record<ServiceId, ServiceInfo>;
  return {
    ...base,
    hours: o.hours !== undefined ? o.hours : base.hours,
    // the owner's saved schedule wins; an older TEXT-only hours setting (no schedule) wins too, shown as text only
    weeklyHours: o.weeklyHours !== undefined ? o.weeklyHours : (o.hours ? null : base.weeklyHours),
    services,
    printDelivery: o.printDelivery ?? base.printDelivery,
    dossiers: { available: o.dossiers?.available ?? base.dossiers.available, note: o.dossiers?.note !== undefined ? o.dossiers.note : base.dossiers.note },
    faq: o.faq ?? base.faq,
    updatedAt: o.updatedAt ?? base.updatedAt,
  };
}

/** what still needs the owner's answer (shown in the admin tab and the report) */
export function missingOwnerInfo(k: StoreKnowledge): string[] {
  const out: string[] = [];
  if (!k.weeklyHours && !k.hours) out.push('ساعات الدوام');
  for (const id of SERVICE_IDS) {
    const s = k.services[id];
    if (s.available === 'unknown') out.push(`هل تتوفر خدمة: ${s.nameAr}`);
  }
  if (k.printDelivery === 'unknown') out.push('هل توصلون الأوراق المطبوعة؟');
  if (k.dossiers.available === 'unknown') out.push('هل تبيع المكتبة دوسيات/ملازم/مكثفات؟');
  return out;
}
