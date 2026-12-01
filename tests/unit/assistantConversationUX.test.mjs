// Conversation UX (owner's manual review 2026-11-30): short follow-ups, context kept, no repetition, no unconfirmed
// claims. Synthetic messages; the catalogue snapshot as product data.
//   node --test tests/unit/assistantConversationUX.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleMessage, newSession } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE } from '../../src/services/assistant/knowledge.ts';
import { planLocally } from '../../src/services/assistant/localPlanner.ts';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const REAL = new Set(PRODUCTS.map((p) => p.id));
const CTX = { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, ages: {}, now: new Date(Date.UTC(2026, 11, 7, 7)), localPlanner: planLocally };
const chat = async (msgs, ctx = CTX) => { let s = newSession(); const out = []; for (const m of msgs) { const r = await handleMessage(s, m, ctx); s = r.session; out.push(r.reply); } return { replies: out, session: s }; };
const wa = (r) => r.actions.filter((a) => a.kind === 'whatsapp').map((a) => decodeURIComponent(a.href.split('text=')[1] || '')).join('\n');
const UNCONFIRMED_CLAIM = /متوفر(?:ه|ة)? (?:عنا|حاليا)|موجود(?:ه|ة)? بالمخزن|جاهز(?:ه|ة)? (?:بكرا|بكرة|اليوم|خلال)|ببلاش|مجان|\d+(?:[.,]\d+)?\s*(?:قرش|فلس)/;

test('GIFT thread «بدي هدية» -> «لولد» -> «عمره سنتين»: remembers boy + 2 years; no unapproved age, no stock claim', async () => {
  const { replies, session } = await chat(['بدي هدية', 'لولد', 'عمره سنتين']);
  assert.equal(replies[0].question?.text, 'لمين الهدية؟');
  assert.equal(replies[1].question?.text, 'قديش عمره؟');
  assert.equal(session.product.intent.recipient, 'boy');
  assert.deepEqual([session.product.intent.age.min, session.product.intent.age.max], [2, 2]);
  assert.equal(session.product.gift, true);
  const last = replies[2];
  assert.equal(last.products.length, 0, 'no toy without an approved age');
  assert.match(last.text, /سنتين/);
  assert.doesNotMatch(last.text, UNCONFIRMED_CLAIM);
  // with an APPROVED age, only real catalogue items can appear — and an age label comes from the registry only
  const toy = PRODUCTS.find((p) => /لعب|toy/i.test(`${p.name ?? ''} ${p.category ?? ''} ${p.mainCategory ?? ''}`)) ?? PRODUCTS[0];
  const ages = { [toy.id]: { min: 2, max: 4, source: 'test-approved' } };
  const withAges = await chat(['بدي هدية', 'لولد', 'عمره سنتين'], { ...CTX, ages });
  for (const p of withAges.replies[2].products) assert.ok(REAL.has(p.id), p.id);
});

test('DOSSIER thread math -> توجيهي -> الفصل الأول -> delivery: context kept, short follow-ups, reservation kept, no repetition', async () => {
  const { replies } = await chat(['بدي دوسية', 'رياضيات', 'توجيهي', 'الفصل الأول', 'وبتوصلوها؟']);
  assert.match(replies[0].text, /بالذات مش مسجّلة على الموقع، فتوفرها وسعرها بتأكدهم المكتبة/);
  assert.equal(replies[1].text, 'تمام، «دوسية – رياضيات».');
  assert.equal(replies[2].text, 'تمام، «دوسية – رياضيات – توجيهي».');
  assert.match(replies[3].text, /«دوسية – رياضيات – توجيهي – الفصل الأول» بالذات مش مسجّلة على الموقع، فتوفرها وسعرها بتأكدهم المكتبة/);
  const d = replies[4];
  assert.match(d.text, /^أكيد، منوصّل المطبوعات/);
  assert.doesNotMatch(d.text, /عنا خدمة تجهيز الدوسيات/, 'the dossier answer is not repeated');
  assert.ok(d.text.length < 160, `short (${d.text.length})`);
  assert.match(wa(d), /المادة: رياضيات[\s\S]*الصف: توجيهي[\s\S]*الفصل: الفصل الأول[\s\S]*بدي توصيل/);
  for (const r of replies) assert.doesNotMatch(r.text, UNCONFIRMED_CLAIM);
  for (const r of replies) assert.doesNotMatch(r.text, /احكيلي كمان تفصيلة/, 'the question card asks; no extra sentence');
});

test('COMPOUND answer: one line «أكيد، عنا X وY», no empty line, both requests in WhatsApp', async () => {
  const { replies } = await chat(['بدي أطبع 14 صفحة ملون وكمان أجلدهم سبايرل']);
  const r = replies[0];
  assert.equal(r.text, 'أكيد، عنا طباعة المستندات (PDF / Word) والتجليد / السبايرل.');
  assert.doesNotMatch(r.text, /\n\s*\n/);
  assert.match(wa(r), /14[\s\S]*التجليد/);
  const three = (await chat(['بدي أصور هوية وكمان أغلف شهادة وأعمل سكان لعقد'])).replies[0];
  assert.equal((three.text.match(/أكيد، عنا/g) || []).length, 1);
  assert.match(three.text, /تصوير الهويات/); assert.match(three.text, /التغليف/); assert.match(three.text, /المسح|سكان/);
});

test('notes are short and the service price is never stated', async () => {
  const { replies } = await chat(['بدي أطبع ملف PDF', 'قديش سعر الطباعة؟']);
  for (const n of replies[0].notes) assert.ok(n.length <= 70, n);
  assert.doesNotMatch(replies[1].text, /\d+(?:[.,]\d+)?\s*(?:قرش|فلس|دينار)/);
});
