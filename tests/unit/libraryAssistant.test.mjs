// Library assistant (conversation engine + knowledge + WhatsApp hand-off) on the REAL catalogue snapshot.
//   node --test tests/unit/libraryAssistant.test.mjs
// Local data only: no network, no Firebase, no AI model (the AI cases use a fake provider).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleMessage, newSession, RESULT_LIMIT, GIFT_MIN_JOD } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE, mergeKnowledge, sanitizeKnowledgeOverride, missingOwnerInfo, SERVICE_IDS, SERVICE_PRICE_ANSWER } from '../../src/services/assistant/knowledge.ts';
import { waLink, waText } from '../../src/services/assistant/whatsapp.ts';
import { validateAgeRegistry } from '../../src/services/discovery/index.ts';
import { toCatalogItem } from '../../src/services/discovery/catalog.ts';
import { AMMAN_AREA_PRICES, OUTSIDE_AMMAN_SHIPPING } from '../../workers/order-worker/src/pricing-config.js';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const SHIPPED_AGES = validateAgeRegistry(JSON.parse(readFileSync(new URL('../../src/data/productAges.json', import.meta.url), 'utf8')));
const byId = new Map(PRODUCTS.map((p) => [p.id, p]));
const WA_PREFIX = 'https://wa.me/962796047637?text=';

/** runs a conversation; returns every reply (and the final session) */
async function chat(messages, { knowledge = DEFAULT_KNOWLEDGE, ages = SHIPPED_AGES, provider = null, products = PRODUCTS, now } = {}) {
  let session = newSession();
  const replies = [];
  for (const m of messages) {
    const r = await handleMessage(session, m, { products, knowledge, ages, provider, now });
    session = r.session;
    replies.push(r.reply);
  }
  return { replies, last: replies[replies.length - 1], session };
}
const waOf = (reply) => reply.actions.find((a) => a.kind === 'whatsapp');
const waTextOf = (reply) => decodeURIComponent(waOf(reply).href.slice(WA_PREFIX.length));
/** every product shown is a real, in-stock product with the store's own price */
function assertRealProducts(reply, { maxPrice = Infinity } = {}) {
  for (const p of reply.products) {
    const src = byId.get(p.id);
    assert.ok(src, `${p.id} is a real product`);
    assert.equal(p.name, src.name);
    assert.ok(toCatalogItem(src).stock === 'in', `${p.name} is in stock`);
    assert.ok(Math.abs(p.price - toCatalogItem(src).price) < 1e-9, `${p.name}: price is the store's own`);
    assert.ok(p.price <= maxPrice, `${p.name} ${p.price} within ${maxPrice}`);
  }
  assert.ok(reply.products.length <= RESULT_LIMIT, 'at most 4 suggestions');
}

// an owner-approved age set over real products (as scripts/product-ages.mjs would write it) for the gift cases
const games = PRODUCTS.filter((p) => p.category === 'Games' && toCatalogItem(p).stock === 'in');
const claim3 = games.filter((p) => toCatalogItem(p).ageClaim?.min === 3).map((p) => p.id);
const APPROVED = validateAgeRegistry({ products: Object.fromEntries(claim3.slice(0, 6).map((id) => [id, { minYears: 3, maxYears: null, smallParts: 'yes', source: 'packaging', approvedBy: 'test', approvedAt: '2026-11-30' }])) });

// ---------------------------------------------------------------- 1–3 gifts + memory
test('1. «بدي هدية بخمس ليرات» asks for whom first — no random list (scissors, notebooks)', async () => {
  const { last } = await chat(['بدي هدية بخمس ليرات']);
  assert.equal(last.topic, 'product');
  assert.equal(last.products.length, 0);
  assert.match(last.text, /لمين الهدية/);
  assert.match(last.text, /5 دنانير/, 'the budget was understood ("ليرات" = dinars)');
  assert.deepEqual(last.question.options, ['لبنت', 'لولد', 'لطفل صغير', 'لشخص كبير']);
});

test('2. a gift for a 3-year-old girl: never invents an age — honest answer + WhatsApp + browse toys', async () => {
  const { last } = await chat(['هدية لبنت عمرها 3 سنوات']);
  assert.equal(last.products.length, 0, 'no product has an owner-approved age in the shipped data');
  assert.match(last.text, /مؤكد من بيانات العبوة/);
  assert.ok(waOf(last), 'WhatsApp hand-off');
  assert.match(waTextOf(last), /لبنت/);
  assert.match(waTextOf(last), /العمر: 3 سنوات/);
  assert.ok(last.actions.some((a) => a.kind === 'link' && a.href === '/shop?category=Games'));
});

test('2b. with owner-approved ages: 2–4 real, in-stock suggestions inside the budget, each with its approved age', async () => {
  assert.ok(claim3.length >= 2, 'snapshot has 3+ toys');
  const { last } = await chat(['هدية لبنت عمرها 3 سنوات بحدود 15 دينار'], { ages: APPROVED });
  assert.ok(last.products.length >= 1 && last.products.length <= 4, `got ${last.products.length}`);
  assertRealProducts(last, { maxPrice: 15 * 1.1 });
  for (const p of last.products) assert.ok(APPROVED[p.id], `${p.name} has an approved age`);
  for (const p of last.products) assert.ok(p.ageLabel, 'age shown from the approved data');
});

test('3. four messages about the same gift = ONE request (recipient, age, budget remembered)', async () => {
  const { replies, session } = await chat(['بدي هدية', 'لبنت', 'عمرها 3 سنين', 'بحدود 5 دنانير'], { ages: APPROVED });
  assert.match(replies[0].text, /لمين الهدية/);
  assert.match(replies[1].text, /قديش عمرها/);
  const i = session.product.intent;
  assert.equal(i.recipient, 'girl');
  assert.deepEqual([i.age.min, i.age.max], [3, 3]);
  assert.equal(i.budget.max, 5);
  assert.ok(session.product.gift);
  const last = replies[3];
  assertRealProducts(last, { maxPrice: 5 * 1.1 });
  if (!last.products.length) assert.match(waTextOf(last), /الميزانية: بحدود 5 دنانير[\s\S]*|العمر: 3 سنوات/);
  else for (const p of last.products) assert.ok(APPROVED[p.id]);
});

// ---------------------------------------------------------------- 4–7, 10, 11 printing services
// the owner set every service back to «غير محدد» in the admin tab (what the assistant does when nothing is confirmed)
const UNCONFIRMED = mergeKnowledge({ services: Object.fromEntries(SERVICE_IDS.map((id) => [id, { available: 'unknown' }])), printDelivery: 'unknown', dossiers: { available: 'unknown' } });

test('4. «عندكم تصوير أوراق؟» -> copying service, not products; confirmed by the owner (default)', async () => {
  const { last } = await chat(['عندكم تصوير أوراق؟']);
  assert.equal(last.topic, 'service');
  assert.equal(last.products.length, 0);
  assert.match(last.text, /أكيد، عنا تصوير الأوراق/);
  assert.match(waOf(last).label, /التصوير/);
});

test('4b. if the owner sets it back to «غير محدد», the same question is answered as unconfirmed', async () => {
  const { last } = await chat(['عندكم تصوير أوراق؟'], { knowledge: UNCONFIRMED });
  assert.match(last.text, /مش مسجّلة عندي كخدمة مؤكدة/);
  assert.doesNotMatch(last.text, /أكيد، عنا/);
});

test('5. «بدي أطبع PDF ملون 20 ورقة»: details understood, asks only what is missing, WhatsApp file button', async () => {
  const { last } = await chat(['بدي أطبع PDF ملون 20 ورقة']);
  assert.equal(last.topic, 'service');
  assert.equal(waOf(last).label, 'إرسال الملف على واتساب');
  const t = waTextOf(last);
  for (const s of ['نوع الملف: PDF', 'عدد الأوراق: 20', 'ملون', 'رح أرفق الملف هون']) assert.ok(t.includes(s), s);
  assert.equal(last.question.text, 'وجه واحد ولا وجهين؟', 'pages and colour were given -> next missing detail');
  assert.ok(last.notes.some((n) => /ما بيستلم ولا بيحفظ ملفك/.test(n)), 'says the site does not receive the file');
});

test('5b. the printing details accumulate over follow-ups (sides, delivery)', async () => {
  const { last, session } = await chat(['بدي أطبع PDF ملون 20 ورقة', 'وجهين', 'توصيل']);
  assert.equal(session.service.sides, 2);
  assert.equal(session.service.fulfilment, 'delivery');
  assert.match(waTextOf(last), /وجهين[\s\S]*بدي توصيل/);
  assert.match(last.text, /منوصّل المطبوعات/, 'print delivery confirmed by the owner');
  const u = await chat(['بدي أطبع PDF ملون 20 ورقة', 'وجهين', 'توصيل'], { knowledge: UNCONFIRMED });
  assert.match(u.last.text, /توصيل الأوراق المطبوعة مش مؤكد/);
});

test('6. «عندي صورة بدي أطبعها» -> photo printing (count of photos asked, not pages)', async () => {
  const { last } = await chat(['عندي صورة بدي أطبعها']);
  assert.match(last.text, /طباعة الصور/);
  assert.equal(last.question.text, 'كم صورة؟');
  assert.equal(waOf(last).label, 'إرسال الملف على واتساب');
});

test('7. «بدي أرسل ملف Word على واتساب» -> print with a Word file', async () => {
  const { last } = await chat(['بدي أرسل ملف Word على واتساب']);
  assert.equal(last.topic, 'service');
  assert.match(waTextOf(last), /نوع الملف: Word/);
});

test('10. «بتوصلوا الأوراق المطبوعة للبيت؟» -> yes (owner), but no fee / time / area invented; product fees not reused', async () => {
  const { last } = await chat(['بتوصلوا الأوراق المطبوعة للبيت؟']);
  assert.equal(last.topic, 'service');
  assert.match(last.text.split('\n')[0], /أكيد، منوصّل المطبوعات/, 'answers the delivery question first');
  assert.match(last.text, /رسوم التوصيل والموعد والمنطقة بتأكدهم المكتبة/);
  assert.doesNotMatch(last.text, /\d+(?:\.\d+)?\s*(?:دينار|دنانير)|خلال \d+ ساع|نفس اليوم|بكرة/, 'no fee or time stated');
  assert.match(waTextOf(last), /بدي توصيل/);
  const u = await chat(['بتوصلوا الأوراق المطبوعة للبيت؟'], { knowledge: UNCONFIRMED });
  assert.match(u.last.text.split('\n')[0], /توصيل الأوراق المطبوعة مش مؤكد/);
});

const MONEY = /\d+(?:\.\d+)?\s*(?:قرش|قروش|فلس|دينار|دنانير|د\.أ|jd|jod)|مجان|ببلاش/i;
test('11. «قديش سعر تصوير الورقة؟»: the owner\'s sentence, no amount, WhatsApp asks for the price', async () => {
  const { last } = await chat(['قديش سعر تصوير الورقة؟']);
  assert.ok(last.text.includes(SERVICE_PRICE_ANSWER), last.text);
  assert.doesNotMatch(last.text, MONEY, 'no price stated');
  assert.match(waTextOf(last), /ممكن تأكدولي السعر قبل التنفيذ؟/);
  assert.doesNotMatch(waTextOf(last), MONEY, 'no price in the WhatsApp message');
});

test('11b. a service the owner confirmed: «أكيد، عنا…» and still NO price; an old saved price is never shown', async () => {
  // a document saved before the decision, with price fields (old shape)
  const knowledge = mergeKnowledge({ services: { copy: { available: 'yes', priceNote: '5 قروش للورقة أبيض وأسود', note: 'تصوير أبيض وأسود وملون' }, print: { available: 'yes', priceNote: '10 قروش' } } });
  assert.ok(!('priceNote' in knowledge.services.copy), 'old price field dropped on read');
  for (const q of ['قديش سعر تصوير الورقة؟', 'بكم الطباعة الملونة؟', 'كم حق تصوير 20 ورقة؟']) {
    const { last } = await chat([q], { knowledge });
    assert.match(last.text, /أكيد، عنا/, q);
    assert.ok(last.text.includes(SERVICE_PRICE_ANSWER), q);
    const all = `${last.text}\n${last.notes.join('\n')}\n${waTextOf(last)}`;
    assert.doesNotMatch(all, MONEY, `${q}: no service price anywhere`);
    assert.doesNotMatch(all, /5 قروش|10 قروش/, q);
  }
});

test('price questions in every service and follow-up form: same answer, never an amount', async () => {
  const k = mergeKnowledge({ services: Object.fromEntries(SERVICE_IDS.map((id) => [id, { available: 'yes' }])) });
  const convs = [['قديش سعر الطباعة؟'], ['بدي أطبع PDF ملون 20 ورقة', 'وقديش السعر؟'], ['عندكم تجليد؟', 'بكم؟'], ['قديش تصوير الهوية؟'], ['بكم طباعة الصور؟'],
    ['قديش التغليف؟'], ['كم سعر السكانر؟'], ['price of printing?']];
  for (const conv of convs) {
    for (const knowledge of [DEFAULT_KNOWLEDGE, k]) {
      const { last } = await chat(conv, { knowledge });
      assert.equal(last.topic, 'service', conv.join(' / '));
      assert.ok(last.text.includes(SERVICE_PRICE_ANSWER), `${conv.join(' / ')} -> ${last.text}`);
      assert.doesNotMatch(`${last.text}\n${waTextOf(last)}`, MONEY, conv.join(' / '));
    }
  }
});

test('product and delivery prices are NOT affected by the service-price rule', async () => {
  const p = await chat(['دفاتر']);
  assert.ok(p.last.products.length && p.last.products.every((x) => x.price > 0), 'real product prices still shown');
  const d = await chat(['قديش التوصيل؟']);
  assert.match(d.last.text, /داخل عمّان من \d/, 'delivery fees still stated from the Worker table');
  assert.ok(!d.last.text.includes(SERVICE_PRICE_ANSWER));
});

test('dossier not on the site: availability and price via WhatsApp only; a listed dossier keeps its real price', async () => {
  const { last } = await chat(['قديش سعر دوسية الرياضيات للتوجيهي؟']);
  assert.equal(last.topic, 'dossier');
  assert.match(last.text, /عنا خدمة تجهيز الدوسيات والملازم/);
  assert.match(last.text, /بالذات مش مسجّلة على الموقع، فتوفرها وسعرها بتأكدهم المكتبة معك على واتساب/);
  const u = await chat(['قديش سعر دوسية الرياضيات للتوجيهي؟'], { knowledge: UNCONFIRMED });
  assert.match(u.last.text, /ولا كم سعرها — المكتبة بتأكدلك التوفر والسعر على واتساب/);
  assert.match(waTextOf(last), /بدي أستفسر عن توفر وسعر:/);
  assert.doesNotMatch(`${last.text}\n${waTextOf(last)}`, MONEY);
  const listed = { id: 'test-dossier-2', name: 'دوسية رياضيات توجيهي', nameEn: 'Math', price: 4.25, stock: 3, category: 'Stationery', image: '/x.webp' };
  const r = await chat(['بدي دوسية رياضيات توجيهي'], { products: [...PRODUCTS, listed] });
  assert.deepEqual(r.last.products.map((x) => x.price), [4.25]);
});

test('availability: only what the owner set; nothing promises a time or delivery', async () => {
  const k = mergeKnowledge({ services: { binding: { available: 'yes' }, scan: { available: 'no' }, lamination: { available: 'unknown' } } });
  assert.match((await chat(['عندكم تجليد؟'], { knowledge: k })).last.text, /أكيد، عنا التجليد/);
  assert.match((await chat(['عندكم سكانر؟'], { knowledge: k })).last.text, /مش متوفرة عنا حاليًا/);
  assert.match((await chat(['عندكم تغليف؟'], { knowledge: k })).last.text, /مش مسجّلة عندي كخدمة مؤكدة/);
  for (const q of ['بدي أطبع PDF', 'بتوصلوا المطبوعات؟', 'عندكم تجليد؟']) {
    const { last } = await chat([q], { knowledge: k });
    assert.doesNotMatch(last.text, /جاهز (?:بكرة|اليوم|خلال)|بيوصلك (?:اليوم|بكرة|خلال)|خلال \d+ ساع/, q);
  }
});

test('ID copy: never asks to upload the ID to the site', async () => {
  const { last } = await chat(['بدي أصور هوية']);
  assert.match(last.text, /أكيد، عنا تصوير الهويات/);
  assert.ok(last.notes.some((n) => /ما في داعي ترفع هويتك/.test(n)));
  assert.equal(last.question.text, 'كم نسخة بدك؟');
});

test('a service the owner marked unavailable: said plainly, no detail questions', async () => {
  const knowledge = mergeKnowledge({ services: { binding: { available: 'no' } } });
  const { last } = await chat(['عندكم تجليد؟'], { knowledge });
  assert.match(last.text, /مش متوفرة عنا حاليًا/);
  assert.equal(last.question, null);
});

// ---------------------------------------------------------------- 8, 9 dossiers
test('8. «عندكم دوسية توجيهي رياضيات؟» -> not listed on the site: never says it exists; asks the missing detail', async () => {
  const { last } = await chat(['عندكم دوسية توجيهي رياضيات؟']);
  assert.equal(last.topic, 'dossier');
  assert.equal(last.products.length, 0);
  assert.match(last.text, /«دوسية – رياضيات – توجيهي» بالذات مش مسجّلة على الموقع/, 'the preparation service does not confirm this dossier');
  assert.doesNotMatch(last.text, /(?:الدوسية|«دوسية[^»]*») (?:متوفرة|موجودة)/);
  assert.equal(last.question.text, 'لأي فصل؟');
  assert.ok(last.notes.some((n) => /حقوق نشر/.test(n)), 'no promise of copies of protected material');
  const t = waTextOf(last);
  assert.ok(t.includes('المادة: رياضيات') && t.includes('الصف: توجيهي'));
});

test('9. «عندكم مكثف للأستاذ فلان؟» keeps the teacher name and asks for the subject', async () => {
  const { last } = await chat(['عندكم مكثف للأستاذ فلان؟']);
  assert.match(waTextOf(last), /الأستاذ\/ة: فلان/);
  assert.equal(last.question.text, 'لأي مادة؟');
});

test('8b. a dossier that IS a listed product is shown with its real price and link', async () => {
  const fake = { id: 'test-dossier-1', name: 'دوسية رياضيات توجيهي الفصل الأول', nameEn: 'Tawjihi Math', price: 3.5, stock: 4, category: 'Stationery', image: '/x.webp' };
  const { last } = await chat(['بدي دوسية رياضيات توجيهي'], { products: [...PRODUCTS, fake] });
  assert.deepEqual(last.products.map((p) => [p.id, p.price]), [['test-dossier-1', 3.5]]);
});

// ---------------------------------------------------------------- 12, 13 products
test('12. a product the store does not have: «ما لقيت», no unrelated "closest" items', async () => {
  const { last } = await chat(['بدي سكوتر كهربائي']);
  assert.equal(last.products.length, 0, 'not electric guns because of the word كهربائي');
  assert.match(last.text, /ما لقيت «سكوتر كهربائي»/);
  assert.match(waTextOf(last), /سكوتر كهربائي/);
});

test('13. a toy whose age is not confirmed is never recommended for an age', async () => {
  const { last } = await chat(['بدي لعبة لعمر سنتين']);
  assert.equal(last.products.length, 0);
  assert.match(last.text, /مؤكد من بيانات العبوة/);
});

test('gift for a child: no cheap consumables (glue, eraser) offered as a "gift"', async () => {
  const { last } = await chat(['بدي هدية لولد عمره 7 سنين بحدود 10 دنانير']);
  for (const p of last.products) assert.ok(p.price >= 3, `${p.name} ${p.price}`);
});

test('gift for an adult: real products only, within the budget', async () => {
  const { last } = await chat(['بدي هدية بخمس ليرات', 'لشخص كبير']);
  assert.equal(last.topic, 'product');
  assertRealProducts(last, { maxPrice: 5 * 1.1 });
  for (const p of last.products) assert.ok(p.price >= 5 * 0.3);
});

test('several types («دفاتر وألوان»): suggestions from each type, not one type filling the list', async () => {
  const { last } = await chat(['دفاتر وألوان للمدرسة']);
  assertRealProducts(last);
  assert.ok(last.products.some((p) => /دفتر/.test(p.name)), 'a notebook');
  assert.ok(last.products.some((p) => /ألوان|ملو/.test(p.name)), 'colours');
});

// ---------------------------------------------------------------- 14 topic change
test('14. topic change mid-conversation: printing does not inherit the gift, and the gift is not lost in printing', async () => {
  const { replies, session } = await chat(['بدي هدية', 'لبنت', 'طيب عندكم تصوير؟', '20 ورقة']);
  assert.equal(replies[2].topic, 'service');
  assert.doesNotMatch(waTextOf(replies[2]), /هدية|بنت/);
  assert.equal(replies[3].topic, 'service', '"20 ورقة" answers the printing question');
  assert.equal(session.service.pages, 20);
  assert.equal(session.product.intent.recipient, 'girl', 'gift context kept apart');
});

test('an info question in the middle does not break the printing request', async () => {
  const { replies, session } = await chat(['بدي أطبع ملف', 'وين محلكم؟', '20 ورقة']);
  assert.equal(replies[1].topic, 'info');
  assert.match(replies[1].text, /دوار النزهة/);
  assert.equal(replies[2].topic, 'service');
  assert.equal(session.service.pages, 20);
});

test('«محادثة جديدة» clears the context', async () => {
  const { session, last } = await chat(['بدي هدية', 'لبنت', 'محادثة جديدة']);
  assert.equal(session.product, null);
  assert.equal(session.focus, null);
  assert.match(last.text, /بلّشنا من جديد/);
});

// ---------------------------------------------------------------- 15 current data, no invention
test('15. delivery / payment / returns come from the site\'s own data (the Worker\'s fee table)', async () => {
  const { last } = await chat(['قديش التوصيل وكيف بدفع؟']);
  const fees = Object.values(AMMAN_AREA_PRICES);
  assert.match(last.text, new RegExp(`من ${Math.min(...fees)} دينار لـ ${Math.max(...fees)} دينار`));
  assert.match(last.text, new RegExp(`خارج عمّان ${OUTSIDE_AMMAN_SHIPPING} دنانير`));
  assert.match(last.text, /CliQ/);
  assert.doesNotMatch(last.text, /مجاني|فوق 20/, 'the footer\'s "free over 20 JOD" is not implemented: never claimed');
});

test('15b. hours are never invented: no schedule -> "not registered"; an older text-only setting is shown as text', async () => {
  const none = mergeKnowledge({ weeklyHours: null });
  const { last } = await chat(['شو ساعات الدوام؟'], { knowledge: none });
  assert.match(last.text, /مش مسجّلة عندي/);
  const k = mergeKnowledge({ hours: 'السبت–الخميس 9–9' });
  const r2 = await chat(['امتى بتفتحوا؟'], { knowledge: k });
  assert.match(r2.last.text, /السبت–الخميس 9–9/);
  assert.doesNotMatch(r2.last.text, /8:00 الصبح/, 'the owner text wins over the default schedule');
});

test('15c. every suggestion in a mixed set of requests is a real in-stock product with its real price', async () => {
  for (const q of ['دفاتر', 'أقلام بحدود 2 دينار', 'لعبة', 'بدي هدية لشخص كبير بحدود 10', 'عروض']) {
    const { last } = await chat([q]);
    assertRealProducts(last);
  }
});

test('15d. a product that goes out of stock disappears from the suggestions (live data, not a fixed list)', async () => {
  const { last } = await chat(['دفاتر']);
  assert.ok(last.products.length);
  const gone = last.products[0].id;
  const changed = PRODUCTS.map((p) => (p.id === gone ? { ...p, stock: 0, variants: [] } : p));
  const again = await chat(['دفاتر'], { products: changed });
  assert.ok(!again.last.products.some((p) => p.id === gone));
});

// ---------------------------------------------------------------- 16 WhatsApp links
test('16. WhatsApp links: the store number, a prepared text, nothing sent automatically', async () => {
  const { last } = await chat(['بدي أطبع PDF ملون 20 ورقة']);
  const a = waOf(last);
  assert.ok(a.href.startsWith(WA_PREFIX), a.href);
  assert.equal(new URL(a.href).searchParams.size, 1, 'only ?text= (no auto-send parameter exists on wa.me)');
  assert.match(waTextOf(last), /^مرحبا مكتبة دير شرف/);
  assert.throws(() => waLink('+1 555 0100', 'x'), /invalid/);
  assert.ok(waText('x'.repeat(2000)).length <= 900, 'long text capped');
});

// ---------------------------------------------------------------- knowledge validation
test('knowledge override: only known fields; links, markup and numeric "prices" are dropped', () => {
  const o = sanitizeKnowledgeOverride({
    hours: '<script>alert(1)</script> 9-5',
    services: { print: { available: 'yes', priceNote: '10 قروش', note: 'https://evil.example' }, copy: { available: 'maybe' }, hack: { available: 'yes' } },
    products: [{ id: 'x', price: 0.1 }],
    printDelivery: 'yes',
    faq: [{ q: 'سؤال', a: 'جواب' }, { q: '', a: 'x' }, 'bad'],
  });
  assert.equal(o.hours, 'script alert(1) /script 9-5');
  assert.ok(!('priceNote' in o.services.print), 'service price field never kept');
  assert.equal(o.services.print.note, null, 'links refused');
  assert.equal(o.services.copy, undefined, 'invalid availability ignored');
  assert.ok(!('hack' in o.services) && !('products' in o));
  assert.deepEqual(o.faq, [{ q: 'سؤال', a: 'جواب' }]);
});

test('knowledge: a note only counts for a service marked available; no money in any owner text; site facts cannot be overridden', () => {
  const k = mergeKnowledge({ services: { scan: { available: 'unknown', note: 'سكانر ملون' }, binding: { available: 'yes', note: 'التجليد بنص دينار' } }, faq: [{ q: 'قديش الطباعة', a: 'الورقة بخمس قروش' }], delivery: { outsideAmman: 0 }, store: { phoneLocal: '0700000000' } });
  assert.equal(k.services.scan.note, null);
  assert.equal(k.services.binding.note, null, 'a note with an amount is refused');
  assert.deepEqual(k.faq, [], 'an FAQ answer with an amount is refused');
  for (const s of ['5 قروش', 'بنص دينار', '2 JD', '0.5 د.أ', 'مجانًا', 'ببلاش', 'دينار 1']) assert.equal(rejectedReason(s), 'سعر', s);
  for (const s of ['طباعة أبيض وأسود وملون', 'نجلّد بالسبايرل', 'اسأل عن السعر على واتساب', 'A4 و A3', 'السبت–الخميس 9–9']) assert.equal(rejectedReason(s), null, s);
  assert.equal(k.delivery.outsideAmman, DEFAULT_KNOWLEDGE.delivery.outsideAmman);
  assert.equal(k.store.phoneLocal, DEFAULT_KNOWLEDGE.store.phoneLocal);
});

test('defaults = the owner\'s confirmed list (2026-12-01): 8 services available, mapped to the existing ids, no duplicates, no prices', () => {
  assert.deepEqual(SERVICE_IDS.map((id) => [id, DEFAULT_KNOWLEDGE.services[id].available]),
    [['print', 'yes'], ['copy', 'yes'], ['idCopy', 'yes'], ['photoPrint', 'yes'], ['lamination', 'yes'], ['binding', 'yes'], ['scan', 'yes']]);
  assert.equal(DEFAULT_KNOWLEDGE.dossiers.available, 'yes', 'dossier PREPARATION service');
  assert.equal(DEFAULT_KNOWLEDGE.printDelivery, 'yes');
  assert.equal(new Set(SERVICE_IDS).size, SERVICE_IDS.length);
  assert.ok(!JSON.stringify(DEFAULT_KNOWLEDGE.services).includes('price'));
  assert.deepEqual(missingOwnerInfo(DEFAULT_KNOWLEDGE), [], 'nothing missing: services + hours confirmed by the owner');
  const m = missingOwnerInfo(UNCONFIRMED);
  assert.equal(m.length, SERVICE_IDS.length + 2, 'services, print delivery, dossiers (the hours stay confirmed)');
  assert.equal(missingOwnerInfo(mergeKnowledge({ weeklyHours: null })).length, 1, 'no schedule -> the hours are missing');
});

test('each of the 8 confirmed services, asked alone, is answered as available', async () => {
  const cases = [['بدي أطبع ملف PDF', 'طباعة المستندات'], ['عندكم طباعة Word؟', 'طباعة المستندات'], ['عندكم تصوير أوراق؟', 'تصوير الأوراق'], ['بدي أصور هويتي', 'تصوير الهويات'],
    ['بدي أطبع صور من الجوال', 'طباعة الصور'], ['عندكم تجليد؟', 'التجليد'], ['عندكم تغليف حراري؟', 'التغليف'], ['عندكم سكانر؟', 'المسح الضوئي']];
  for (const [q, name] of cases) {
    const { last } = await chat([q]);
    assert.equal(last.topic, 'service', q);
    assert.match(last.text, new RegExp(`أكيد، عنا ${name}`), `${q} -> ${last.text}`);
    assert.ok(waOf(last).href.startsWith(WA_PREFIX), q);
  }
  assert.match((await chat(['عندكم تجهيز دوسيات وملازم؟'])).last.text, /أكيد، عنا خدمة تجهيز الدوسيات والملازم/);
  assert.match((await chat(['بتوصلوا الأوراق المطبوعة؟'])).last.text, /أكيد، منوصّل المطبوعات/);
});

test('«شو الخدمات اللي عندكم؟» lists exactly the available services; a change in the admin tab changes the list', async () => {
  const { last } = await chat(['شو الخدمات اللي عندكم؟']);
  assert.equal(last.topic, 'info');
  for (const n of ['طباعة المستندات', 'تصوير الأوراق', 'تصوير الهويات', 'طباعة الصور', 'التغليف', 'التجليد', 'المسح الضوئي', 'تجهيز الدوسيات والملازم', 'توصيل المطبوعات']) assert.ok(last.text.includes(n), n);
  assert.ok(last.text.includes(SERVICE_PRICE_ANSWER));
  assert.doesNotMatch(last.text, MONEY);
  const k = mergeKnowledge({ services: { scan: { available: 'no' }, binding: { available: 'unknown' } }, printDelivery: 'no' });
  const r = await chat(['شو خدماتكم؟'], { knowledge: k });
  assert.ok(!r.last.text.includes('المسح الضوئي') && !r.last.text.includes('التجليد') && !r.last.text.includes('توصيل المطبوعات'), r.last.text);
  assert.ok(r.last.text.includes('طباعة المستندات'));
});

test('owner changes from the admin tab win over the confirmed defaults (no / unknown are respected for every service)', async () => {
  const asks = { print: 'عندكم طباعة؟', copy: 'عندكم تصوير أوراق؟', idCopy: 'بدي أصور هوية', photoPrint: 'بدي أطبع صور', lamination: 'عندكم تغليف؟', binding: 'عندكم تجليد؟', scan: 'عندكم سكانر؟' };
  for (const [id, q] of Object.entries(asks)) {
    for (const [state, re] of [['no', /مش متوفرة عنا حاليًا/], ['unknown', /مش مسجّلة عندي كخدمة مؤكدة/]]) {
      const knowledge = mergeKnowledge({ services: { [id]: { available: state } } });
      const { last } = await chat([q], { knowledge });
      assert.match(last.text, re, `${id}=${state}: ${last.text}`);
      assert.doesNotMatch(last.text, /أكيد، عنا/, `${id}=${state}`);
      if (state === 'no') assert.notEqual(waOf(last).label, 'إرسال الملف على واتساب', `${id}=no: no file invitation`);
    }
  }
  const dNo = await chat(['عندكم دوسية رياضيات؟'], { knowledge: mergeKnowledge({ dossiers: { available: 'no' } }) });
  assert.match(dNo.last.text, /تجهيز الدوسيات والملازم مش متوفر عنا حاليًا/);
  const pNo = await chat(['بتوصلوا المطبوعات؟'], { knowledge: mergeKnowledge({ printDelivery: 'no' }) });
  assert.match(pNo.last.text, /توصيل الأوراق المطبوعة مش متاح حاليًا/);
});

test('printing / copying requests: only the needed details, WhatsApp 962796047637 with them, nothing sent, no price', async () => {
  const flows = [
    [['بدي أطبع ملف Word', '10 ورقات', 'أبيض وأسود', 'وجه واحد', 'استلام من المكتبة'], ['نوع الملف: Word', 'عدد الأوراق: 10', 'أبيض وأسود', 'وجه واحد', 'استلام من المكتبة'], 'إرسال الملف على واتساب'],
    [['بدي أطبع صور', '5 صور', 'توصيل'], ['عدد الصور: 5', 'بدي توصيل'], 'إرسال الملف على واتساب'],
    [['بدي أصور هوية', '2 نسخ', 'ملون'], ['عدد النسخ: 2', 'ملون'], 'استفسار عن التصوير على واتساب'],
    [['عندكم تجليد؟', '50 ورقة'], ['عدد الأوراق: 50'], 'استفسار على واتساب'],
  ];
  for (const [msgs, expect, label] of flows) {
    const { last } = await chat(msgs);
    const a = waOf(last);
    assert.equal(a.label, label, msgs[0]);
    assert.ok(a.href.startsWith(WA_PREFIX), 'the library number 962796047637');
    const t = waTextOf(last);
    for (const e of expect) assert.ok(t.includes(e), `${msgs[0]}: ${e} in «${t}»`);
    assert.doesNotMatch(t, MONEY);
    assert.ok(!/@|\b07\d{8}\b/.test(t.replace('962796047637', '')), 'no customer data added by the site');
  }
});

// ---------------------------------------------------------------- AI optional + safe
test('AI provider failure (timeout / error) -> the local engine still answers', async () => {
  const broken = { extractIntent: () => Promise.reject(new Error('down')) };
  const { last } = await chat(['شي حلو للمكتب'], { provider: broken });
  assert.equal(last.engine, 'local');
  assertRealProducts(last);
  const svc = await chat(['عندكم تصوير؟'], { provider: broken });
  assert.equal(svc.last.topic, 'service', 'services never depend on AI');
});

test('AI answer that tries to inject products / prices is ignored; only real products are shown', async () => {
  const evil = { extractIntent: async () => ({ categories: ['Stationery'], products: [{ id: 'fake', name: 'منتج مخترع', price: 0.1 }], price: 0.01, message: 'اشتري' }) };
  const { last } = await chat(['شي حلو للمكتب'], { provider: evil });
  assert.ok(!last.products.some((p) => p.id === 'fake'));
  assertRealProducts(last);
});

test('input limits: empty / too long input is refused politely; very long chats restart', async () => {
  const { last } = await chat(['   ']);
  assert.equal(last.topic, 'help');
  const long = await chat(['x'.repeat(301)]);
  assert.match(long.last.text, /طويل/);
  assert.ok(GIFT_MIN_JOD > 0);
});

// ---------------------------------------------------------------- new request vs. a detail of the current one
test('a new gift request after a product search starts fresh (not merged with «دفاتر»)', async () => {
  const { last, session } = await chat(['دفاتر', 'بدي هدية']);
  assert.match(last.text, /لمين الهدية/);
  assert.equal(session.product.intent.needs?.length ?? 0, 0, 'the notebooks type is not carried into the gift');
});

test('a detail continues the current request; a different type starts a new one', async () => {
  const a = await chat(['دفاتر', 'بحدود 2 دينار']);
  assert.equal(a.session.product.intent.budget.max, 2);
  assert.ok(a.session.product.intent.needs.some((n) => n.key === 'Stationery/notebooks'));
  const b = await chat(['دفاتر بحدود 2 دينار', 'أقلام']);
  assert.equal(b.session.product.intent.budget, null, 'a new type does not inherit the old budget silently');
  const c = await chat(['بدي هدية', 'لعبة']);
  assert.ok(c.session.product.gift && c.session.product.intent.categories.includes('Games'), 'a type completes a gift that had none');
});

// ---------------------------------------------------------------- review 2026-11-30
import { rejectedReason } from '../../src/services/assistant/knowledge.ts';
test('public knowledge: phone numbers, e-mails and links in the owner text are refused', () => {
  for (const s of ['اتصل على 0791234567', 'راسلنا x@y.com', 'www.example.com', 'https://a.b', '+962 79 123 4567', 'رقمي ٠٧٩١٢٣٤٥٦٧']) assert.ok(rejectedReason(s), s);
  for (const s of ['طباعة أبيض وأسود', 'السبت–الخميس 9–9', 'A4 وجهين', 'التجليد خلال 24 ساعة']) assert.equal(rejectedReason(s), null, s);
  // since 2026-12-01 service prices are refused too (owner decision)
  for (const s of ['5 قروش للورقة أبيض وأسود', 'A4 وجهين 10 قروش']) assert.equal(rejectedReason(s), 'سعر', s);
  const o = sanitizeKnowledgeOverride({ hours: 'كلمنا 0791234567', services: { print: { available: 'yes', note: 'ايميل a@b.co' } } });
  assert.equal(o.hours, null);
  assert.equal(o.services.print.note, null);
});

test('a service marked unavailable never invites to send a file', async () => {
  const knowledge = mergeKnowledge({ services: { print: { available: 'no' } } });
  const { last } = await chat(['بدي أطبع PDF'], { knowledge });
  assert.match(last.text, /مش متوفرة عنا حاليًا/);
  assert.notEqual(waOf(last).label, 'إرسال الملف على واتساب');
  assert.ok(!last.notes.some((n) => /بترفق الملف/.test(n)));
});

test('no reply ever says a service is available while it is unconfirmed (every service, several phrasings)', async () => {
  const asks = ['عندكم طباعة؟', 'عندكم تصوير؟', 'بدي أصور هوية', 'بدي أطبع صور', 'عندكم تغليف؟', 'عندكم تجليد؟', 'عندكم سكانر؟', 'بتوصلوا المطبوعات؟', 'قديش سعر الطباعة؟'];
  for (const q of asks) {
    const { last } = await chat([q], { knowledge: UNCONFIRMED });
    assert.equal(last.topic, 'service', q);
    assert.doesNotMatch(last.text, /أكيد، عنا|متاح،|متوفرة عنا\b(?! حاليًا)/, q);
    assert.match(last.text, /مش مسجّلة عندي كخدمة مؤكدة|مش مؤكد عندي/, q);
  }
});

test('English input is understood for products, services and delivery (answers in Arabic)', async () => {
  assert.equal((await chat(['do you print pdf files?'])).last.topic, 'service');
  assert.equal((await chat(['photocopy'])).last.topic, 'service');
  assert.equal((await chat(['delivery fees'])).last.topic, 'info');
  const n = await chat(['notebooks']);
  assert.ok(n.last.products.length >= 1);
  assertRealProducts(n.last);
});
