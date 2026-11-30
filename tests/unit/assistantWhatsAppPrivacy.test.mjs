// Prepared WhatsApp messages keep the request details but never copy personal data from the customer's text into the
// link (phones, ID / card numbers, e-mails, addresses, names). Synthetic data only. The customer sends it themselves.
//   node --test tests/unit/assistantWhatsAppPrivacy.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleMessage, newSession, ownWordsForWhatsApp } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE } from '../../src/services/assistant/knowledge.ts';
import { planLocally } from '../../src/services/assistant/localPlanner.ts';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const CTX = { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, ages: {}, now: new Date(Date.UTC(2026, 11, 7, 7)), localPlanner: planLocally };
const PII = [/0791234567|079 123 4567|٠٧٩١٢٣٤٥٦٧/, /9981234567/, /sara\.k@example\.com/, /شارع الجامعة/, /رنا الخطيب/, /JO94CBJO/];
const links = (r) => r.reply.actions.filter((a) => a.kind === 'whatsapp').map((a) => decodeURIComponent(a.href.split('text=')[1] || ''));

test('ownWordsForWhatsApp: details kept, personal data replaced by «…»', () => {
  const s = ownWordsForWhatsApp('اسمي رنا الخطيب ورقمي 0791234567، بدي أصور الهوية نسختين وأغلف شهادة التخرج', 160);
  for (const re of PII) assert.doesNotMatch(s, re);
  assert.match(s, /نسختين/); assert.match(s, /شهادة التخرج/);
  assert.ok(ownWordsForWhatsApp('x'.repeat(400), 160).length <= 160);
});

test('every WhatsApp path (multi request, «ما فهمت», product / gift) carries no personal data', async () => {
  const messages = [
    'بدي أصور هويتي رقمها 9981234567 نسختين، وكمان أغلف شهادة التخرج',                         // multi request
    'رقمي 0791234567 وإيميلي sara.k@example.com بس بدي أسأل عن شغلة غريبة كتير',                // help fallback
    'بدي هدية لبنت عمرها 7 ورقمي ٠٧٩١٢٣٤٥٦٧',                                                   // gift
    'ساكن في شارع الجامعة، بدي أطبع 10 ورقات وكمان أجلدهم',                                     // multi + address
    'حولت على JO94CBJO0010000000000131000302 بدي أطبع ملف وكمان دوسية رياضيات',                 // IBAN
  ];
  for (const m of messages) {
    const r = await handleMessage(newSession(), m, CTX);
    const all = links(r).join('\n');
    for (const re of PII) assert.doesNotMatch(all, re, `${m} -> ${all}`);
    assert.ok(r.reply.actions.every((a) => a.kind !== 'whatsapp' || /^https:\/\/wa\.me\/\d+\?text=/.test(a.href)), 'a link only (sent by the customer)');
  }
  const multi = links(await handleMessage(newSession(), messages[0], CTX)).join('\n');
  assert.match(multi, /عندي أكثر من طلب/); assert.match(multi, /شهادة التخرج/); assert.match(multi, /نسختين/);
});
