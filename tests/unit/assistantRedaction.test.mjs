// redactForModel — Arabic + English personal-data removal before any model call. Best effort, pattern based:
// the LIMITATIONS test documents what it does NOT catch (why the trial uses synthetic messages only).
//   node --test tests/unit/assistantRedaction.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactForModel } from '../../src/services/assistant/understanding.ts';

const R = (s) => redactForModel(s).text;
const gone = (msg, pii, keep = []) => {
  const out = R(msg);
  for (const p of pii) assert.ok(!out.includes(p), `«${p}» still in: ${out}`);
  for (const k of keep) assert.ok(out.includes(k), `«${k}» lost: ${out}`);
  return out;
};

test('phones: Jordanian / international / spaced / dashed / bracketed / Arabic-Indic digits', () => {
  for (const [m, p] of [
    ['رقمي 0791234567 بدي أطبع', '0791234567'],
    ['اتصل على +962 79 123 4567', '123 4567'],
    ['00962791234567 هاد رقمي', '00962791234567'],
    ['رقمي 079-123-4567', '123-4567'],
    ['call me on (079) 123 4567 please', '123 4567'],
    ['رقمي ٠٧٩١٢٣٤٥٦٧', '٠٧٩١٢٣٤٥٦٧'],
    ['رقمي ۰۷۹۱۲۳۴۵۶۷', '۰۷۹۱۲۳۴۵۶۷'],
    ['077.123.4567', '4567'],
  ]) { const out = gone(m, [p]); assert.match(out, /\[number\]/, m); }
});

test('IDs / cards / IBAN / passport-style numbers', () => {
  gone('رقمي الوطني 9981234567 بدي صورة هوية', ['9981234567'], ['صورة هوية']);
  gone('card 4111 1111 1111 1111', ['4111']);
  gone('حولت على JO94CBJO0010000000000131000302', ['JO94CBJO']);
  gone('IBAN JO94 CBJO 0010 0000 0000 0131 0003 02 thanks', ['CBJO', '0131']);
  gone('passport N1234567 copy please', ['N1234567'], ['copy']);
  gone('جواز سفري رقمه P12345678', ['P12345678']);
});

test('e-mails: normal, with spaces around @ / dot, spelled "at … dot"', () => {
  gone('إيميلي ahmad.ali@example.com', ['ahmad.ali', 'example.com']);
  gone('ابعتلي على sara_99 @ gmail . com', ['sara_99', 'gmail']);
  gone('my email is omar.k at hotmail dot com', ['omar.k', 'hotmail']);
  gone('MAIL: Lina.H@Uni.Edu.JO', ['Lina.H', 'Uni.Edu']);
});

test('addresses: Arabic and English lead phrases + street / building parts; the request words stay', () => {
  gone('ساكن في شارع الجامعة عمارة 12، بدي أطبع 30 ورقة', ['شارع الجامعة', 'عمارة 12'], ['30 ورقة', 'أطبع']);
  gone('عنواني الجبيهة قرب دوار المدينة الرياضية بدي دوسية', ['الجبيهة', 'دوار المدينة'], ['دوسية']);
  gone('وعنواني: تلاع العلي، شارع وصفي التل', ['تلاع العلي', 'وصفي التل']);
  gone('بيتي في خلدا حي الصديق طابق 3 شقة 7', ['خلدا', 'الصديق', 'طابق 3', 'شقة 7']);
  gone('ساكنة ب ماركا الشمالية وبدي ملزمة', ['ماركا'], ['ملزمة']);
  gone('my address is 12 Rainbow Street, Jabal Amman and I want 2 copies', ['Rainbow', 'Jabal Amman'], ['2 copies']);
  gone('I live in Sweifieh near the mall', ['Sweifieh']);
  gone('deliver to building 7 floor 2', ['building 7', 'floor 2']);
});

test('names: «اسمي/انا اسمي/الاسم/على اسم/باسم/معك», English my name is / I\'m / this is', () => {
  gone('اسمي أحمد علي، بدي أطبع', ['أحمد', 'علي'], ['أطبع']);
  gone('انا اسمي محمد وبدي دوسية رياضيات', ['محمد'], ['دوسية رياضيات']);
  gone('إسمي سارة الخطيب', ['سارة', 'الخطيب']);
  gone('الاسم: ليلى حسن', ['ليلى', 'حسن']);
  gone('الطلب على اسم خالد يوسف', ['خالد', 'يوسف']);
  gone('احجزلي باسم رنا', ['رنا']);
  gone('مرحبا معك عمر، كم سعر التجليد', ['عمر'], ['التجليد']);
  gone('معاك أبو أحمد بدي أصور هوية', ['أبو', 'أحمد'], ['هوية']);
  gone('my name is John Smith and I need prints', ['John', 'Smith'], ['prints']);
  gone("Hi, I'm Sarah Jones, can I print 10 pages?", ['Sarah', 'Jones'], ['10 pages']);
  gone('this is Omar, do you have notebooks', ['Omar'], ['notebooks']);
});

test('a full mixed message: everything personal removed, the plan-relevant part kept', () => {
  const out = gone('مرحبا معك أحمد، رقمي ٠٧٩٥٥٥١٢٣٤ و إيميلي a.b@c.jo، عنواني شفا بدران شارع الأمير حمزة، بدي أطبع 30 ورقة ملون وكمان دوسية رياضيات توجيهي',
    ['أحمد', '0795551234', '٠٧٩٥٥٥١٢٣٤', 'a.b@c.jo', 'شفا بدران', 'الأمير حمزة'], ['30 ورقة ملون', 'دوسية رياضيات توجيهي']);
  assert.equal(R(out), out, 'redacting twice (browser + Worker) changes nothing more');
});

test('no false positives on normal shop questions (quantities, grades, prices, store address questions)', () => {
  for (const m of [
    'بدي أطبع 30 ورقة ملون وجهين', 'كم سعر تصوير 2 نسخ', 'دوسية رياضيات الصف 10 الفصل الأول', 'وين عنوانكم؟',
    'what is your address', 'how much for 100 pages', 'بدي ألوان خشب 12 لون', 'متى بتفتحوا يوم الجمعة',
    'هل في توصيل للطباعة', 'I want to bind 3 books', 'بدي شنطة مدرسية للصف 3',
  ]) { const r = redactForModel(m); assert.equal(r.redactions, 0, `${m} -> ${r.text}`); }
});

test('LIMITATIONS (documented, not hidden): pattern-based removal is NOT complete', () => {
  // a bare name with no lead word, a spelled-out phone number and a free-text place are not recognised.
  // Hence: synthetic messages only in the trial, and nothing from a message is logged or stored.
  assert.ok(R('أحمد هون، بدي أطبع').includes('أحمد'));
  assert.ok(R('رقمي صفر سبعة تسعة واحد اثنين ثلاثة').includes('سبعة'));
  assert.ok(R('أنا قريب من مسجد الكالوتي').includes('الكالوتي'));
});
