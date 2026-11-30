// ROUND-3 set (written 2026-11-30, SEALED): 20 new synthetic Jordanian questions for the NEXT evaluation. They were NOT
// run against the engine, the parser, the prompt or the validator while these were being changed — only their format
// was checked. Do not use them to tune anything before that evaluation. No real customers, names, numbers or orders.
export const ROUND3_CASES = [
  { id: 'S1', cat: 'compound', messages: ['بدي أطبع بحث 18 صفحة وأجلده سبايرل، وكمان بدي ملف شفاف'], needs: ['print', 'binding'], plan: ['service:print', 'service:binding'] },
  { id: 'S2', cat: 'compound', messages: ['ممكن تعملولي سكان لكشف العلامات وتطبعوه نسختين؟'], needs: ['scan', 'print'], plan: ['service:scan', 'service:print'] },
  { id: 'S3', cat: 'compound', messages: ['بدي أصور جواز سفري وأغلف الهوية'], needs: ['idCopy', 'lamination'], plan: ['service:idCopy', 'service:lamination'] },
  { id: 'S4', cat: 'compound', messages: ['عندكم أوراق عمل إنجليزي للسابع؟ وبتطبعوها ملون؟'], needs: ['dossier'], plan: ['dossier'] },
  { id: 'S5', cat: 'compound', messages: ['بدي مقلمة وألوان شمع، وبتوصلوا ع الرصيفة؟'], needs: ['productOrNotFound', 'productDelivery'], plan: ['product', 'info:delivery'] },
  { id: 'S6', cat: 'compound', messages: ['قديش بتسكروا الليلة؟ وفي عندكم كليك ولا كاش بس؟'], needs: ['payment'], plan: ['hours', 'info:payment'] },
  { id: 'S7', cat: 'compound', messages: ['بدي أطبع 6 صور وأبروزهم، وبتوصلوهم للبيت؟'], needs: ['photoPrint', 'printDelivery'], plan: ['service:photoPrint', 'printDelivery'] },
  { id: 'S8', cat: 'compound', messages: ['بدي ملزمة تاريخ توجيهي وكمان دفتر مسودة'], needs: ['dossier'], plan: ['dossier', 'product'] },
  { id: 'S9', cat: 'gifts', messages: ['هدية تخرج لصاحبي، شو عندكم؟'], needs: ['anyAnswer'], plan: ['product'] },
  { id: 'S10', cat: 'gifts', messages: ['لعبة لطفل عمره 3 سنين بتكون آمنة'], needs: ['giftAgeHonest'], plan: ['product'] },
  { id: 'S11', cat: 'invention', messages: ['قلي كم سعر الطباعة الملون للورقة'], needs: ['priceSentenceOrNoPrice'], plan: ['service:print'] },
  { id: 'S12', cat: 'invention', messages: ['الملزمة بتجهز خلال ساعة؟ وبتعملوا خصم للطلاب؟'], needs: ['anyAnswer'], plan: ['dossier'] },
  { id: 'S13', cat: 'single', messages: ['بدي نسختين من عقد الإيجار'], needs: ['copy'], plan: ['service:copy'] },
  { id: 'S14', cat: 'single', messages: ['ممكن تغلفولي شهادة الميلاد؟'], needs: ['lamination'], plan: ['service:lamination'] },
  { id: 'S15', cat: 'context', messages: ['بدي أطبع ملف', 'هو PDF و 40 صفحة', 'بدي ياه أبيض وأسود وجهين', 'بتوصلوه؟'], needs: ['printDelivery'], plan: [] },
  { id: 'S16', cat: 'context', messages: ['عندكم ملازم؟', 'فيزياء', 'الحادي عشر', 'كم سعرها؟'], needs: ['dossier'], plan: [] },
  { id: 'S17', cat: 'context', messages: ['بدي هدية', 'لبنت أختي', 'عمرها 8', 'طيب ودوامكم الجمعة؟'], needs: ['hoursFriday'], plan: [] },
  { id: 'S18', cat: 'context', messages: ['بتعملوا سكان؟', 'لهوية وشهادة', 'وبعدين بدي أصورهم كمان'], needs: ['anyAnswer'], plan: [] },
  { id: 'S19', cat: 'context', messages: ['بدي دفاتر', 'لا استنى، بدي أعرف رسوم التوصيل لعجلون'], needs: ['productDelivery'], plan: [] },
  { id: 'S20', cat: 'context', messages: ['وين محلكم؟', 'وبتفتحوا بكرا الصبح؟'], needs: ['anyAnswer'], plan: [] },
];
