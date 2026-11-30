// Admin tab «المساعد»: the owner confirms what the library assistant may say about services, prices and hours.
// Saved to Firestore publicConfig/assistant (validated with sanitizeKnowledgeOverride before saving; the rules allow
// the write for the store owner only and the read for everyone — see firebase/assistant-knowledge.rules.md).
// Nothing here touches products, stock, prices of products, orders, the Worker or shipping.
// Store facts the site already enforces (address, phone, delivery fees, payment, returns) are shown read-only.
import React, { useEffect, useMemo, useState } from 'react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { getFirestoreDb } from '../services/firebase';
import { DEFAULT_KNOWLEDGE, SERVICE_IDS, mergeKnowledge, missingOwnerInfo, sanitizeKnowledgeOverride, rejectedReason, MAX_TEXT, MAX_FAQ, type Availability, type KnowledgeOverride, type ServiceId } from '../services/assistant/knowledge.ts';
import { KNOWLEDGE_COLLECTION, KNOWLEDGE_DOC, invalidateAssistantKnowledge } from '../services/assistant/knowledgeSource.ts';
import { DAY_NAMES_AR, formatTimeAr, hhmmToMinutes, minutesToHHMM, weekFromTimes, type WeeklyHours } from '../services/assistant/hours.ts';

/** one weekday row in the form: times as "HH:MM"; a closing time earlier than (or equal to) the opening = after midnight */
type DayRow = { closed: boolean; open: string; close: string };
const toMin = hhmmToMinutes;
function rowsFromWeek(w: WeeklyHours | null): DayRow[] {
  return Array.from({ length: 7 }, (_, i) => { const d = w?.[i]; return d ? { closed: false, open: minutesToHHMM(d.open), close: minutesToHHMM(d.close) } : { closed: !!w, open: '09:00', close: '21:00' }; });
}
/** rows -> a validated schedule (hours.ts weekFromTimes, unit-tested); null when any open day has an invalid time */
function weekFromRows(rows: DayRow[]): WeeklyHours | null {
  return weekFromTimes(rows.map((r) => (r.closed ? null : { open: r.open, close: r.close })));
}

type Svc = { available: Availability; note: string };
type Form = { week: DayRow[]; hours: string; services: Record<ServiceId, Svc>; printDelivery: Availability; dossiers: { available: Availability; note: string }; faq: { q: string; a: string }[] };

const AV_LABEL: Record<Availability, string> = { yes: 'متوفرة', no: 'غير متوفرة', unknown: 'غير محدد (المساعد يحيل لواتساب)' };

function toForm(o: KnowledgeOverride): Form {
  const k = mergeKnowledge(o);
  return {
    week: rowsFromWeek(k.weeklyHours),
    hours: k.hours ?? '',
    services: Object.fromEntries(SERVICE_IDS.map((id) => [id, { available: k.services[id].available, note: k.services[id].note ?? '' }])) as Record<ServiceId, Svc>,
    printDelivery: k.printDelivery,
    dossiers: { available: k.dossiers.available, note: k.dossiers.note ?? '' },
    faq: k.faq.map((f) => ({ ...f })),
  };
}

function toOverride(f: Form): KnowledgeOverride {
  return sanitizeKnowledgeOverride({
    weeklyHours: weekFromRows(f.week),
    hours: f.hours,
    services: Object.fromEntries(SERVICE_IDS.map((id) => [id, { available: f.services[id].available, note: f.services[id].note }])),
    printDelivery: f.printDelivery,
    dossiers: f.dossiers,
    faq: f.faq,
    updatedAt: new Date().toISOString(),
  });
}

const AvSelect: React.FC<{ value: Availability; onChange: (v: Availability) => void; testid?: string }> = ({ value, onChange, testid }) => (
  <select value={value} onChange={(e) => onChange(e.target.value as Availability)} className="rounded-xl border border-slate-200 px-3 py-2 text-sm bg-white" data-testid={testid}>
    {(['unknown', 'yes', 'no'] as Availability[]).map((a) => <option key={a} value={a}>{AV_LABEL[a]}</option>)}
  </select>
);

const AssistantKnowledgeAdmin: React.FC = () => {
  const [form, setForm] = useState<Form>(() => toForm({}));
  const [state, setState] = useState<{ kind: 'loading' | 'ready' | 'saving' | 'saved' | 'error'; msg?: string }>({ kind: 'loading' });
  const preview = useMemo(() => mergeKnowledge(toOverride(form)), [form]);
  const missing = missingOwnerInfo(preview);

  useEffect(() => {
    const db = getFirestoreDb();
    if (!db) { setState({ kind: 'ready', msg: 'نسخة اختبار بدون قاعدة بيانات: تقدر تجرّب النموذج، والحفظ معطّل.' }); return; }
    getDoc(doc(db, KNOWLEDGE_COLLECTION, KNOWLEDGE_DOC))
      .then((s) => { setForm(toForm(s.exists() ? sanitizeKnowledgeOverride(s.data()) : {})); setState({ kind: 'ready' }); })
      .catch(() => setState({ kind: 'ready', msg: 'تعذّرت قراءة الإعدادات المحفوظة (قد تكون صلاحيات القراءة غير مفعّلة بعد). يظهر الافتراضي.' }));
  }, []);

  const save = async () => {
    const db = getFirestoreDb();
    if (!db) { setState({ kind: 'error', msg: 'الحفظ غير متاح في نسخة الاختبار.' }); return; }
    // the document is public: refuse (do not silently drop) text with a link, e-mail or phone number
    if (!weekFromRows(form.week)) { setState({ kind: 'error', msg: 'لم يُحفظ: راجع ساعات الدوام (وقت غير صحيح، أو يوم يسكّر بعد منتصف الليل بعد موعد فتح اليوم التالي).' }); return; }
    const texts: [string, string][] = [['ملاحظة الدوام', form.hours], ['ملاحظة الدوسيات', form.dossiers.note],
      ...SERVICE_IDS.flatMap((id) => [[`ملاحظة ${d.services[id].nameAr}`, form.services[id].note]] as [string, string][]),
      ...form.faq.flatMap((f, i) => [[`السؤال ${i + 1}`, f.q], [`الجواب ${i + 1}`, f.a]] as [string, string][])];
    const bad = texts.map(([label, v]) => [label, v.trim() ? rejectedReason(v) : null]).filter(([, r]) => r) as [string, string][];
    if (bad.length) {
      setState({ kind: 'error', msg: `لم يُحفظ: هذه المعلومات تظهر للزبائن، فاحذف منها ${bad.map(([l, r]) => `${r} (${l})`).join('، ')}. رقم المكتبة يُعرض تلقائيًا.` });
      return;
    }
    setState({ kind: 'saving' });
    try {
      await setDoc(doc(db, KNOWLEDGE_COLLECTION, KNOWLEDGE_DOC), toOverride(form));
      invalidateAssistantKnowledge();
      setState({ kind: 'saved', msg: 'تم الحفظ. المساعد يستخدم المعلومات الجديدة عند فتحه.' });
    } catch {
      setState({ kind: 'error', msg: 'فشل الحفظ: الحفظ مسموح لصاحب المتجر فقط (وتحتاج قواعد Firestore الخاصة بالمساعد).' });
    }
  };

  const setSvc = (id: ServiceId, patch: Partial<Svc>) => setForm((f) => ({ ...f, services: { ...f.services, [id]: { ...f.services[id], ...patch } } }));
  const d = DEFAULT_KNOWLEDGE;

  return (
    <div className="space-y-6" data-testid="assistant-admin" dir="rtl">
      <div className="bg-white rounded-2xl border border-slate-100 p-5">
        <h2 className="font-bold text-lg text-slate-800">معلومات مساعد المكتبة</h2>
        <p className="text-sm text-slate-500 mt-1 leading-7">المساعد يقول للزبون فقط ما تؤكده هنا. أي خدمة «غير محددة» يقول عنها إنها غير مؤكدة ويجهّز للزبون رسالة واتساب. أسعار الخدمات لا تُكتب هنا: عند السؤال عن السعر يحيل المساعد الزبون إلى واتساب. لا تكتب أسعارًا أو روابط أو أرقام هواتف.</p>
        {state.msg && <p className={`text-sm mt-3 ${state.kind === 'error' ? 'text-red-600' : 'text-slate-600'}`} data-testid="assistant-admin-status">{state.msg}</p>}
        {missing.length > 0 && (
          <div className="mt-4 rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">
            <div className="font-bold mb-1">معلومات ناقصة ({missing.length}):</div>
            <ul className="list-disc ps-5 space-y-0.5">{missing.map((m) => <li key={m}>{m}</li>)}</ul>
          </div>
        )}
      </div>

      <div className="bg-white rounded-2xl border border-slate-100 p-5 space-y-3">
        <h3 className="font-bold text-slate-800">ساعات الدوام (توقيت الأردن)</h3>
        <p className="text-xs text-slate-500">إذا كان وقت الإغلاق أصغر من وقت الفتح يعني بعد منتصف الليل (مثل الخميس لـ 01:00 فجر الجمعة).</p>
        <div className="space-y-2" data-testid="assistant-admin-week">
          {form.week.map((row, i) => {
            const set = (p: Partial<DayRow>) => setForm((f) => ({ ...f, week: f.week.map((x, j) => (j === i ? { ...x, ...p } : x)) }));
            const o = toMin(row.open), c = toMin(row.close);
            const preview = row.closed ? 'مسكّرين' : Number.isFinite(o) && Number.isFinite(c) ? `من ${formatTimeAr(o)} لحد ${formatTimeAr(c <= o ? c + 1440 : c)}${c <= o ? ' (بعد منتصف الليل)' : ''}` : '—';
            return (
              <div key={i} className="grid grid-cols-[80px_auto_1fr_1fr] sm:grid-cols-[90px_auto_130px_130px_1fr] gap-2 items-center text-sm" data-testid={`assistant-admin-day-${i}`}>
                <span className="font-semibold text-slate-700">{DAY_NAMES_AR[i]}</span>
                <label className="flex items-center gap-1 text-slate-600"><input type="checkbox" checked={row.closed} onChange={(e) => set({ closed: e.target.checked })} /> مسكّر</label>
                <input type="time" value={row.open} disabled={row.closed} onChange={(e) => set({ open: e.target.value })} className="rounded-xl border border-slate-200 px-2 py-1.5 disabled:bg-slate-50" aria-label={`فتح ${DAY_NAMES_AR[i]}`} />
                <input type="time" value={row.close} disabled={row.closed} onChange={(e) => set({ close: e.target.value })} className="rounded-xl border border-slate-200 px-2 py-1.5 disabled:bg-slate-50" aria-label={`إغلاق ${DAY_NAMES_AR[i]}`} />
                <span className="col-span-4 sm:col-span-1 text-xs text-slate-500">{preview}</span>
              </div>
            );
          })}
        </div>
        <input value={form.hours} maxLength={MAX_TEXT} onChange={(e) => setForm((f) => ({ ...f, hours: e.target.value }))} placeholder="ملاحظة عن الدوام (اختياري)" className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" data-testid="assistant-admin-hours" />
      </div>

      <div className="bg-white rounded-2xl border border-slate-100 p-5 space-y-4">
        <h3 className="font-bold text-slate-800">الخدمات</h3>
        {SERVICE_IDS.map((id) => (
          <div key={id} className="grid gap-2 sm:grid-cols-[220px_1fr] items-center border-b border-slate-50 pb-3">
            <div>
              <div className="text-sm font-semibold text-slate-700">{d.services[id].nameAr}</div>
              <AvSelect value={form.services[id].available} onChange={(v) => setSvc(id, { available: v })} testid={`assistant-admin-svc-${id}`} />
            </div>
            <input value={form.services[id].note} maxLength={MAX_TEXT} disabled={form.services[id].available !== 'yes'} onChange={(e) => setSvc(id, { note: e.target.value })} placeholder="ملاحظة للزبون (اختياري، بدون أسعار) مثل: طباعة أبيض وأسود وملون" className="rounded-xl border border-slate-200 px-3 py-2 text-sm disabled:bg-slate-50" data-testid={`assistant-admin-note-${id}`} />
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-semibold text-slate-700">توصيل الأوراق المطبوعة:</span>
          <AvSelect value={form.printDelivery} onChange={(v) => setForm((f) => ({ ...f, printDelivery: v }))} />
        </div>
        <div className="grid gap-2 sm:grid-cols-[220px_1fr] items-center">
          <div><div className="text-sm font-semibold text-slate-700">دوسيات / ملازم / مكثفات</div><AvSelect value={form.dossiers.available} onChange={(v) => setForm((f) => ({ ...f, dossiers: { ...f.dossiers, available: v } }))} /></div>
          <input value={form.dossiers.note} maxLength={MAX_TEXT} onChange={(e) => setForm((f) => ({ ...f, dossiers: { ...f.dossiers, note: e.target.value } }))} placeholder="ملاحظة للزبون (اختياري) مثل: الدوسيات تتوفر قبل بداية كل فصل" className="rounded-xl border border-slate-200 px-3 py-2 text-sm" />
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-100 p-5 space-y-3">
        <h3 className="font-bold text-slate-800">أسئلة متكررة ({form.faq.length}/{MAX_FAQ})</h3>
        {form.faq.map((f, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
            <input value={f.q} maxLength={120} onChange={(e) => setForm((x) => ({ ...x, faq: x.faq.map((y, j) => (j === i ? { ...y, q: e.target.value } : y)) }))} placeholder="السؤال" className="rounded-xl border border-slate-200 px-3 py-2 text-sm" />
            <input value={f.a} maxLength={400} onChange={(e) => setForm((x) => ({ ...x, faq: x.faq.map((y, j) => (j === i ? { ...y, a: e.target.value } : y)) }))} placeholder="الجواب" className="rounded-xl border border-slate-200 px-3 py-2 text-sm" />
            <button type="button" onClick={() => setForm((x) => ({ ...x, faq: x.faq.filter((_, j) => j !== i) }))} className="text-sm text-red-600 px-3">حذف</button>
          </div>
        ))}
        {form.faq.length < MAX_FAQ && <button type="button" onClick={() => setForm((x) => ({ ...x, faq: [...x.faq, { q: '', a: '' }] }))} className="text-sm font-semibold text-secondary-DEFAULT">+ إضافة سؤال</button>}
      </div>

      <div className="bg-white rounded-2xl border border-slate-100 p-5 text-sm text-slate-600 leading-7">
        <h3 className="font-bold text-slate-800 mb-1">معلومات ثابتة من الموقع (للقراءة فقط)</h3>
        <div>العنوان: {d.store.addressAr} — الهاتف/واتساب: {d.store.phoneLocal}</div>
        <div>التوصيل: عمّان {d.delivery.ammanMin}–{d.delivery.ammanMax} د.أ حسب المنطقة، خارج عمّان {d.delivery.outsideAmman} د.أ، السريع +{d.delivery.fastSurchargeAmman} د.أ (من جدول أسعار الطلبات)</div>
        <div>الدفع: نقدًا عند الاستلام أو CliQ — الإرجاع: خلال {d.returns.hours} ساعة للعطل المصنعي فقط</div>
      </div>

      <div className="flex items-center gap-3">
        <button type="button" onClick={save} disabled={state.kind === 'saving' || state.kind === 'loading' || !getFirestoreDb()} className="rounded-xl bg-slate-900 text-white px-6 py-3 font-bold disabled:opacity-40" data-testid="assistant-admin-save">
          {state.kind === 'saving' ? 'جارٍ الحفظ…' : 'حفظ معلومات المساعد'}
        </button>
      </div>
    </div>
  );
};

export default AssistantKnowledgeAdmin;
