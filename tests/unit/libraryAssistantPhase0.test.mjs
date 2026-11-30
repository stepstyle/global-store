// Phase 0 (local fixes, no AI): ready-time, discount / "free", «نسخة عن…», night-of / after-midnight hours, not found.
//   node --test tests/unit/libraryAssistantPhase0.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleMessage, newSession, READY_ANSWER } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE, SERVICE_PRICE_ANSWER, mergeKnowledge } from '../../src/services/assistant/knowledge.ts';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const NOW = new Date(Date.UTC(2026, 11, 7, 7, 0)); // Monday 10:00 Amman
async function chat(messages, knowledge = DEFAULT_KNOWLEDGE) {
  let session = newSession(); let last = null;
  for (const m of messages) { const r = await handleMessage(session, m, { products: PRODUCTS, knowledge, now: NOW }); session = r.session; last = r.reply; }
  return last;
}
const wa = (r) => r.actions.filter((a) => a.kind === 'whatsapp').map((a) => decodeURIComponent(a.href.split('text=')[1])).join('\n');
const NO_TIME = /(?:جاهز|بتجهز|بنجهز|بيجهز|بتخلص)\S*\s+(?:بكرة|اليوم|خلال|بعد ساع|الساعة)|خلال \d+ (?:ساع|دقيق|يوم)|نفس اليوم/;
const MONEY = /\d+(?:\.\d+)?\s*(?:قرش|قروش|فلس|دينار|دنانير|د\.أ)|مجان|ببلاش/;

test('«متى بتجهزوا الطباعة؟» and other ready-time phrasings: honest, never a time', async () => {
  for (const q of ['متى بتجهزوا الطباعة؟', 'قديش بياخد وقت التجليد؟', 'ممكن تطبعولي شغلة عالسريع؟', 'بدي أصور 10 ورقات، امتى جاهزين؟']) {
    const r = await chat([q]);
    assert.equal(r.topic, 'service', q);
    assert.ok(r.text.includes(READY_ANSWER), `${q} -> ${r.text}`);
    assert.doesNotMatch(r.text, NO_TIME, q);
    assert.ok(!r.text.includes(SERVICE_PRICE_ANSWER) || /سعر|قديش السعر/.test(q), `${q}: «قديش بياخد وقت» is not a price question`);
  }
  const f = await chat(['بدي أطبع PDF', 'ومتى بتجهزوه؟']);
  assert.ok(f.text.includes(READY_ANSWER), 'as a follow-up too');
});

test('discount / "free" for a service: the approved price sentence, nothing promised, no amount', async () => {
  for (const q of ['في خصم إذا طبعت كمية؟', 'الطباعة ببلاش؟', 'التصوير مجاني؟', 'في عروض على التجليد؟']) {
    const r = await chat([q]);
    assert.equal(r.topic, 'service', q);
    assert.ok(r.text.includes(SERVICE_PRICE_ANSWER), q);
    assert.match(r.text, /أي خصم أو عرض على الخدمات بتأكده المكتبة/, q);
    assert.doesNotMatch(r.text.replace(SERVICE_PRICE_ANSWER, ''), /خصم \d|ببلاش(?! )|مجاني/, q);
    assert.doesNotMatch(`${r.text}\n${wa(r)}`, /\d+\s*(?:قرش|قروش|فلس|دينار|دنانير)/, q);
  }
  // the PRODUCT volume discount (site rule) is unchanged
  const p = await chat(['في خصم إذا اشتريت كمية؟']);
  assert.match(p.text, /خصم 10% لما يكون بطلبك أكثر من 2 قطع/);
});

test('«بدي نسخة عن شهادة ميلاد» = an ID / document copy', async () => {
  for (const q of ['بدي نسخة عن شهادة ميلاد', 'بدي نسختين من الهوية']) {
    const r = await chat([q]);
    assert.equal(r.topic, 'service', q);
    assert.match(r.text, /تصوير الهويات/, q);
  }
});

test('«ليلة الجمعة» = Thursday night; «الجمعة بعد منتصف الليل» -> both nights explained from the schedule', async () => {
  const a = await chat(['لحد أي ساعة فاتحين ليلة الجمعة؟']);
  assert.match(a.text, /ليلة الجمعة يعني مسا الخميس: من 8:00 الصبح لحد 1:00 بعد منتصف الليل/);
  const b = await chat(['مفتوحين الجمعة بعد منتصف الليل؟']);
  assert.match(b.text, /قصدك أي ليلة؟/);
  assert.match(b.text, /ليلة الخميس على الجمعة \(فجر الجمعة\): فاتحين لحد 1:00 بعد منتصف الليل/);
  assert.match(b.text, /ليلة الجمعة على السبت \(فجر السبت\): مسكّرين/);
  assert.doesNotMatch(b.text, /مفتوحة هلّق|مسكّرة هلّق/, 'no "open now" status for a question about another night');
  // owner closes Thursday late: the explanation follows the saved schedule
  const k = mergeKnowledge({ weeklyHours: DEFAULT_KNOWLEDGE.weeklyHours.map((d, i) => (i === 4 ? { open: 480, close: 1440 } : d)) });
  assert.match((await chat(['مفتوحين الجمعة بعد منتصف الليل؟'], k)).text, /ليلة الخميس على الجمعة \(فجر الجمعة\): مسكّرين/);
});

test('«بفتحوا السبت الصبح بكير؟» (typo «بفتحوا») is an hours question', async () => {
  const r = await chat(['بفتحوا السبت الصبح بكير؟']);
  assert.equal(r.topic, 'info');
  assert.match(r.text, /السبت: من 9:00 الصبح/);
});

test('a product the site does not sell: «ما لقيت» + WhatsApp, no suggestions, no promise', async () => {
  for (const q of ['عندكم طابعة ليزر للبيع؟', 'بدي سكوتر كهربائي']) {
    const r = await chat([q]);
    assert.equal(r.products.length, 0, q);
    assert.match(r.text, /ما لقيت/, q);
    assert.ok(wa(r), q);
    assert.doesNotMatch(r.text, /بنجيبه|بنأمنه|بيوصل|متوفر قريب/, q);
  }
});

test('nothing in these fixes states a service price or a time', async () => {
  for (const q of ['متى بتجهزوا الطباعة؟', 'في خصم إذا طبعت كمية؟', 'الطباعة ببلاش؟', 'بدي نسخة عن شهادة ميلاد', 'مفتوحين الجمعة بعد منتصف الليل؟']) {
    const r = await chat([q]);
    assert.doesNotMatch(`${r.text}\n${wa(r)}`, MONEY, q);
    assert.doesNotMatch(r.text, NO_TIME, q);
  }
});
