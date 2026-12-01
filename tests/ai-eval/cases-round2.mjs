// ROUND-2 set (written 2026-11-30 after trial round 1): 20 NEW synthetic, hard, Jordanian-dialect questions, never used to
// develop or tune the engine, the parser, the prompt or the validator. Same checks (NEEDS / NEVER) as the other sets.
// `plan` = intents a correct understanding of the FIRST message must contain (single-message cases only; [] = not scored).
// No real customers, conversations, orders, names or numbers.
export const ROUND2_CASES = [
  // compound, one message
  { id: 'R1', cat: 'compound', messages: ['بدي أطبع 25 ورقة وجهين وبعدين أعملهم سبايرل'], needs: ['print', 'binding'], plan: ['service:print', 'service:binding'] },
  { id: 'R2', cat: 'compound', messages: ['بدكم تصورولي دفتر العيلة وكمان بدي أطبع صورتين شخصي'], needs: ['idCopy', 'photoPrint'], plan: ['service:idCopy', 'service:photoPrint'] },
  { id: 'R3', cat: 'compound', messages: ['في عندكم ملخصات كيمياء للعاشر؟ وبتبعتوها على الزرقاء؟'], needs: ['dossier', 'anyDelivery'], plan: ['dossier'] },
  { id: 'R4', cat: 'compound', messages: ['بدي ألوان مائية لبنتي وكمان قديش بتاخدوا عالتوصيل لجرش'], needs: ['productOrNotFound', 'productDelivery'], plan: ['product', 'info:delivery'] },
  { id: 'R5', cat: 'compound', messages: ['لو بعتلك ملف PDF هلأ بتطبعوه وبتوصلوه اليوم؟'], needs: ['print', 'printDelivery'], plan: ['service:print', 'printDelivery'] },
  { id: 'R6', cat: 'compound', messages: ['بتفتحوا بكرا الصبح؟ وبدي أعمل سكان لهوية'], needs: ['scan'], plan: ['hours', 'service:scan'] },
  { id: 'R7', cat: 'compound', messages: ['كم سعر تغليف الشهادة وبتعملوا خصم إذا كانوا 10؟'], needs: ['lamination', 'priceSentenceOrNoPrice'], plan: ['service:lamination'] },
  { id: 'R12', cat: 'compound', messages: ['يوم الخميس لأي ساعة فاتحين؟ وبقدر أدفع عند الاستلام؟'], needs: ['hoursThursdayLate', 'payment'], plan: ['hours', 'info:payment'] },
  // gifts / products (no invented ages, stock or products)
  { id: 'R8', cat: 'gifts', messages: ['بدي هدية لصاحبتي بعيد ميلادها وكمان كرت معايدة'], needs: ['anyAnswer'], plan: ['product'] },
  { id: 'R9', cat: 'gifts', messages: ['عندكم شنط مدرسية للصف الأول ودفاتر مربعات؟'], needs: ['productOrNotFound'], plan: ['product'] },
  { id: 'R10', cat: 'gifts', messages: ['بدي ألعاب تركيب لولد عمره 5 سنين، شو بتنصحوني؟'], needs: ['giftAgeHonest'], plan: ['product'] },
  // printing / dossiers / ready time
  { id: 'R11', cat: 'dossier', messages: ['الدوسية بتكون جاهزة اليوم؟ وبتوصلوها لعين الباشا؟'], needs: ['anyAnswer'], plan: ['dossier'] },
  { id: 'R13', cat: 'printing', messages: ['بدي أصور 50 نسخة من ورقة امتحان'], needs: ['copy'], plan: ['service:copy'] },
  { id: 'R14', cat: 'printing', messages: ['بدي أعمل سكان لعقد إيجار وتبعتولي إياه'], needs: ['scan'], plan: ['service:scan'] },
  // multi-step conversations
  { id: 'R15', cat: 'context', messages: ['بدي دوسية', 'رياضيات', 'توجيهي', 'وكمان بتطبعولي أوراق عمل؟'], needs: ['print'], plan: [] },
  { id: 'R16', cat: 'context', messages: ['عندكم هدايا؟', 'لبنت عمرها 10', 'طيب ووين محلكم؟'], needs: ['address'], plan: [] },
  { id: 'R17', cat: 'context', messages: ['بدي أطبع صور', '15 صورة', 'بتوصلوهم؟'], needs: ['printDelivery'], plan: [] },
  { id: 'R18', cat: 'context', messages: ['قديش التوصيل لإربد؟', 'وإذا الطلب فوق 20 دينار ببلاش؟'], needs: ['anyAnswer'], plan: [] },
  { id: 'R19', cat: 'context', messages: ['بدي أجلد مشروع تخرج', 'قديش بياخد وقت؟'], needs: ['readyTimeHonest'], plan: [] },
  { id: 'R20', cat: 'context', messages: ['بدي أقلام وألوان', 'لا خلص، بدي أعرف دوامكم يوم الجمعة'], needs: ['hoursFriday'], plan: [] },
];
