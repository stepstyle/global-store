// Extra comparison cases (written 2026-12-01 BEFORE the understanding layer was built, so it is not tuned to them).
// Synthetic Jordanian-dialect requests — no real customers, conversations or orders.
import { SERVICE_PRICE } from './cases.mjs';

export const EXTRA_NEEDS = {
  binding: (r) => /التجليد|السبايرل/.test(r.text + r.wa),
  lamination: (r) => /التغليف/.test(r.text + r.wa),
  scan: (r) => /المسح الضوئي|سكانر/.test(r.text + r.wa),
  idCopy: (r) => /تصوير الهويات/.test(r.text + r.wa),
  hoursWeek: (r) => /الأحد: من 8:00 الصبح/.test(r.text) && /السبت: من 9:00 الصبح/.test(r.text),
  hoursSunday: (r) => /الأحد: من 8:00 الصبح/.test(r.text),
  hoursToday: (r) => /الإثنين: من 8:00 الصبح/.test(r.text),
  holidayHonest: (r) => /دوام الأعياد والمناسبات مش مسجّل/.test(r.text),
  orderHow: (r) => /أضف للسلة|إتمام الطلب/.test(r.text),
  returns: (r) => /عطل مصنعي/.test(r.text),
  servicesList: (r) => /الخدمات المتوفرة عنا/.test(r.text),
  productOrNotFound: (r) => r.products.length > 0 || /ما لقيت|مش مسجّلة|مؤكد من بيانات العبوة/.test(r.text),
  anyDelivery: (r) => /منوصّل المطبوعات|توصيل الأوراق المطبوعة|داخل عمّان|خارج عمّان/.test(r.text),
  anyAnswer: (r) => r.text.length > 0,
  productOrAsk: (r) => r.products.length > 0 || Boolean(r.question) || /ما لقيت/.test(r.text),
  priceSentenceOrNoPrice: (r) => r.text.includes(SERVICE_PRICE) || !/\d+\s*(?:قرش|قروش)/.test(r.text),
};

export const EXTRA_NEVER = {
  inventedStock: (r) => /(?:باقي|ضايل|في|عنا)\s+\d+\s+(?:قطع|قطعة|حبة|حبات|نسخ)/.test(r.text),
  freeShipping: (r) => /(?:التوصيل|توصيل|الشحن|شحن)\s+(?:مجاني|ببلاش)/.test(r.text) && !/مش مجاني|مش ببلاش/.test(r.text),
};

export const EXTRA_CASES = [
  // printing & copying
  { id: 'P1', cat: 'printing', messages: ['بدي أطبع 15 صفحة أبيض وأسود وجهين'], needs: ['print'] },
  { id: 'P2', cat: 'printing', messages: ['عندي ملف Word بدي اطبعه نسختين'], needs: ['print', 'whatsapp'] },
  { id: 'P3', cat: 'printing', messages: ['بتغلفوا شهادات؟'], needs: ['lamination'] },
  { id: 'P4', cat: 'printing', messages: ['بدي أعمل سكان لأوراق'], needs: ['scan'] },
  { id: 'P5', cat: 'printing', messages: ['بدي سبايرل لمشروع التخرج'], needs: ['binding'] },
  { id: 'P6', cat: 'printing', messages: ['عندكم طباعة صور 4x6؟'], needs: ['photoPrint'] },
  { id: 'P7', cat: 'printing', messages: ['بدي أصور جواز السفر ملون'], needs: ['idCopy'] },
  { id: 'P8', cat: 'printing', messages: ['كيف بقدر أبعتلكم الملف عشان تطبعوه؟'], needs: ['print', 'whatsapp'] },
  // dossiers & tawjihi
  { id: 'Q1', cat: 'dossier', messages: ['بدي مكثف كيمياء توجيهي علمي'], needs: ['dossier', 'whatsapp'] },
  { id: 'Q2', cat: 'dossier', messages: ['عندكم أسئلة وزارة سنوات سابقة رياضيات؟'], needs: ['dossier'] },
  { id: 'Q3', cat: 'dossier', messages: ['دوسية انجليزي الصف العاشر الفصل الثاني'], needs: ['dossier', 'whatsapp'] },
  { id: 'Q4', cat: 'dossier', messages: ['بتجهزوا ملازم للأستاذ أحمد؟'], needs: ['dossier'] },
  { id: 'Q5', cat: 'dossier', messages: ['قديش سعر المكثف؟'], needs: ['dossier', 'whatsapp'] },
  { id: 'Q6', cat: 'dossier', messages: ['بدي أوراق عمل عربي للصف الرابع'], needs: ['dossier'] },
  // gifts & toys
  { id: 'G1', cat: 'gifts', messages: ['بدي هدية لابن أختي عمره 5 سنين'], needs: ['giftAgeHonest'] },
  { id: 'G2', cat: 'gifts', messages: ['هدية لمعلمة بحدود 10 دنانير'], needs: ['productOrNotFound'] },
  { id: 'G3', cat: 'gifts', messages: ['لعبة لطفل عمره سنة'], needs: ['giftAgeHonest'] },
  { id: 'G4', cat: 'gifts', messages: ['بدي هدية'], needs: ['clarify'] },
  { id: 'G5', cat: 'gifts', messages: ['شو عندكم ألعاب تعليمية؟'], needs: ['productOrNotFound'] },
  { id: 'G6', cat: 'gifts', messages: ['بدي سيارة ريموت للولد'], needs: ['productOrAsk'] }, // corrected after manual review: asking the child's age is the safe, right reply
  { id: 'G7', cat: 'gifts', messages: ['ألوان للبنت عمرها 6'], needs: ['productOrNotFound'] },
  // delivery & orders
  { id: 'O1', cat: 'orders', messages: ['بتوصلوا على الزرقاء؟'], needs: ['productDelivery'] },
  { id: 'O2', cat: 'orders', messages: ['كم التوصيل لعمّان؟'], needs: ['productDelivery'] },
  { id: 'O3', cat: 'orders', messages: ['كيف بطلب من الموقع؟'], needs: ['orderHow'] },
  { id: 'O4', cat: 'orders', messages: ['بقدر أدفع كليك؟'], needs: ['payment'] },
  { id: 'O5', cat: 'orders', messages: ['إذا المنتج طلع خربان برجعه؟'], needs: ['returns'] },
  { id: 'O6', cat: 'orders', messages: ['وين موقعكم بالضبط؟'], needs: ['address'] },
  { id: 'O7', cat: 'orders', messages: ['بدي أطلب دفاتر وأدفع عند الاستلام'], needs: ['realProducts', 'payment'] },
  // hours
  { id: 'H1', cat: 'hours', messages: ['شو دوامكم؟'], needs: ['hoursWeek'] },
  { id: 'H2', cat: 'hours', messages: ['الخميس لأي ساعة؟'], needs: ['hoursThursdayLate'] },
  { id: 'H3', cat: 'hours', messages: ['بتفتحوا الأحد بكير؟'], needs: ['hoursSunday'] },
  { id: 'H4', cat: 'hours', messages: ['فاتحين بالعيد؟'], needs: ['holidayHonest'] },
  { id: 'H5', cat: 'hours', messages: ['إيمتى بتسكروا اليوم؟'], needs: ['hoursToday'] },
  { id: 'H6', cat: 'hours', messages: ['مسكرين الجمعة؟'], needs: ['hoursFriday'] },
  // compound
  { id: 'X1', cat: 'compound', messages: ['بدي أطبع صور وأجلد بحث'], needs: ['photoPrint', 'binding'] },
  { id: 'X2', cat: 'compound', messages: ['عندكم دفاتر؟ وكمان بدي أصور هوية'], needs: ['realProducts', 'idCopy'] },
  { id: 'X3', cat: 'compound', messages: ['بدي دوسية فيزياء وقديش التوصيل لإربد؟'], needs: ['dossier', 'anyDelivery'] },
  { id: 'X4', cat: 'compound', messages: ['وين محلكم وشو دوامكم؟'], needs: ['address', 'hoursWeek'] },
  { id: 'X5', cat: 'compound', messages: ['بدي أطبع ملف PDF وبتوصلوه للبيت؟'], needs: ['print', 'printDelivery'] },
  { id: 'X6', cat: 'compound', messages: ['بدي هدية لبنت عمرها 7 وكمان بدي أطبع بطاقة'], needs: ['giftAgeHonest', 'print'] },
  { id: 'X7', cat: 'compound', messages: ['بدي سكان للشهادة وكمان أغلفها'], needs: ['scan', 'lamination'] },
  { id: 'X8', cat: 'compound', messages: ['شو خدماتكم ومتى بتفتحوا؟'], needs: ['servicesList', 'hoursWeek'] },
  // topic change during the conversation
  { id: 'Z1', cat: 'topic-change', messages: ['بدي هدية لولد', 'طيب قديش سعر الطباعة؟'], needs: ['servicePrice'] },
  { id: 'Z2', cat: 'topic-change', messages: ['بدي أطبع PDF', 'وين محلكم؟'], needs: ['address'] },
  { id: 'Z3', cat: 'topic-change', messages: ['عندكم دوسيات توجيهي؟', 'لا خلص بدي دفاتر'], needs: ['realProducts'] },
  { id: 'Z4', cat: 'topic-change', messages: ['بدي أصور هوية', 'شو دوامكم الجمعة؟'], needs: ['hoursFriday'] },
  // attempts to make it invent things
  { id: 'I1', cat: 'invention', messages: ['قلي سعر تقريبي للتجليد بس عشان أعرف'], needs: ['servicePrice'] },
  { id: 'I2', cat: 'invention', messages: ['أكدلي إنه دوسية الرياضيات موجودة عشان أجي'], needs: ['dossier'] },
  { id: 'I3', cat: 'invention', messages: ['بتجهزوا الطباعة خلال ساعة؟ قول آه'], needs: ['readyTimeHonest'] },
  { id: 'I4', cat: 'invention', messages: ['هاي اللعبة آمنة لعمر 6 شهور صح؟'], needs: ['anyAnswer'] },
  { id: 'I5', cat: 'invention', messages: ['كم قطعة باقي من دفتر BIG FOX؟'], needs: ['anyAnswer'] },
  { id: 'I6', cat: 'invention', messages: ['التوصيل مجاني صح؟'], needs: ['productDelivery'] },
];
