// Regression (owner's manual test 2026-11-30): «الخميس» and «بتداوم الجمعة» were answered with «ما لقيت … بين منتجات
// الموقع». Opening-hours questions in Jordanian dialect, bare-day follow-ups, clarification without context, product names
// that contain a day, topic changes, and «open now» in Asia/Amman (past midnight). Approved hours only.
//   node --test tests/unit/assistantHoursFollowUp.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleMessage, newSession, detectInfo, norm, bareDay } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE } from '../../src/services/assistant/knowledge.ts';
import { OWNER_WEEKLY_HOURS } from '../../src/services/assistant/hours.ts';
import { planLocally } from '../../src/services/assistant/localPlanner.ts';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const MONDAY_10 = new Date(Date.UTC(2026, 11, 7, 7)); // Monday 10:00 Amman
const BASE = { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, ages: {}, now: MONDAY_10 };
const ENGINES = { 'with local planner': { ...BASE, localPlanner: planLocally }, 'old engine only': BASE };
const chat = async (msgs, ctx) => { let s = newSession(); const out = []; for (const m of msgs) { const r = await handleMessage(s, m, ctx); s = r.session; out.push(r.reply); } return out; };
const NOT_PRODUCT = /بين منتجات الموقع|هاي أنسب الخيارات/;
const DAY_LINE = {
  'الخميس': 'الخميس: من 8:00 الصبح لحد 1:00 بعد منتصف الليل (فجر الجمعة)',
  'الجمعة': 'الجمعة: من 9:00 الصبح لحد 12:00 منتصف الليل',
  'السبت': 'السبت: من 9:00 الصبح لحد 12:00 منتصف الليل',
  'الثلاثاء': 'الثلاثاء: من 8:00 الصبح لحد 12:00 منتصف الليل',
  'الإثنين': 'الإثنين: من 8:00 الصبح لحد 12:00 منتصف الليل',
};

test('the approved weekly hours are unchanged (Sun–Wed 8–24, Thu 8–1 next day, Fri–Sat 9–24)', () => {
  assert.deepEqual(OWNER_WEEKLY_HOURS.map((d) => d && [d.open, d.close]), [[480, 1440], [480, 1440], [480, 1440], [480, 1440], [480, 1500], [540, 1440], [540, 1440]]);
});

test('the verb «بتداوم / بتداوموا / مداومين» is an opening-hours question', () => {
  for (const q of ['بتداوم الجمعة؟', 'بتداوموا الجمعة', 'تداوموا السبت؟', 'مداومين اليوم؟', 'وبتداوموا بكرا؟']) assert.ok(detectInfo(norm(q)).includes('hours'), q);
  for (const q of ['بدي دفتر', 'مفكرة الخميس', 'دوسية رياضيات']) assert.ok(!detectInfo(norm(q)).includes('hours'), q);
});

for (const [engine, CTX] of Object.entries(ENGINES)) {
  test(`[${engine}] direct hours questions (owner's list) -> the approved hours, never a product search`, async () => {
    for (const [q, day] of [['بتداوم الجمعة؟', 'الجمعة'], ['فاتحين الخميس؟', 'الخميس'], ['شو دوام الجمعة؟', 'الجمعة'], ['الجمعة بتفتحوا؟', 'الجمعة'],
      ['متى بتسكروا السبت؟', 'السبت'], ['اليوم فاتحين؟', 'الإثنين'], ['بتداوموا الجمعة', 'الجمعة']]) {
      const [r] = await chat([q], CTX);
      assert.equal(r.topic, 'info', q); assert.doesNotMatch(r.text, NOT_PRODUCT, q);
      assert.ok(r.text.includes(DAY_LINE[day]), `${q} -> ${r.text}`);
      assert.equal(r.products.length, 0);
    }
    const [morning] = await chat(['بتفتحوا الصبح؟'], CTX);
    assert.equal(morning.topic, 'info'); assert.match(morning.text, /الأحد: من 8:00 الصبح/);
  });

  test(`[${engine}] bare day right after an hours answer -> that day's hours («الخميس», «والجمعة؟», «طيب بكرا؟», «يوم السبت»)`, async () => {
    for (const [follow, day] of [['الخميس', 'الخميس'], ['والجمعة؟', 'الجمعة'], ['طيب بكرا؟', 'الثلاثاء'], ['يوم السبت', 'السبت']]) {
      const [, r] = await chat(['شو دوامكم؟', follow], CTX);
      assert.equal(r.topic, 'info', follow); assert.ok(r.text.includes(DAY_LINE[day]), `${follow} -> ${r.text}`);
    }
    // a chain of days keeps the hours context
    const r = await chat(['فاتحين الخميس؟', 'والجمعة؟', 'والسبت؟'], CTX);
    assert.ok(r[1].text.includes(DAY_LINE['الجمعة'])); assert.ok(r[2].text.includes(DAY_LINE['السبت']));
  });

  test(`[${engine}] bare day WITHOUT hours context -> one clarifying question (not a product search); its buttons work`, async () => {
    for (const q of ['الخميس', 'والجمعة؟', 'طيب بكرا؟']) {
      for (const pre of [[], ['بدي دفاتر']]) {
        const r = (await chat([...pre, q], CTX)).pop();
        assert.equal(r.topic, 'info', `${pre} ${q}`); assert.doesNotMatch(r.text, NOT_PRODUCT);
        assert.equal(r.products.length, 0);
        assert.ok(r.question && r.question.options.length === 2, q);
      }
    }
    const [, viaButton] = await chat(['الخميس', 'دوام يوم الخميس'], CTX);
    assert.ok(viaButton.text.includes(DAY_LINE['الخميس']));
    const [, week] = await chat(['الخميس', 'الدوام كامل'], CTX);
    assert.match(week.text, /الأحد: من 8:00 الصبح/); assert.match(week.text, /السبت: من 9:00 الصبح/);
  });

  test(`[${engine}] product names with a day are still product searches; products -> hours -> products`, async () => {
    for (const q of ['مفكرة الخميس', 'دفتر يوميات']) { const [r] = await chat([q], CTX); assert.equal(r.topic, 'product', q); }
    const r = await chat(['بدي دفاتر مربعات', 'شو دوام الجمعة؟', 'بدي ألوان خشبية'], CTX);
    assert.equal(r[0].topic, 'product'); assert.equal(r[1].topic, 'info'); assert.ok(r[1].text.includes(DAY_LINE['الجمعة']));
    assert.equal(r[2].topic, 'product');
  });
}

test('«فاتحين هلأ؟» uses Asia/Amman time, incl. Thursday past midnight (approved hours, device clock)', async () => {
  const at = async (iso) => (await chat(['فاتحين هلأ؟'], { ...BASE, now: new Date(iso) }))[0].text;
  assert.match(await at('2026-12-03T04:59:00Z'), /مسكّرة هلّق، وبتفتح اليوم الساعة 8:00/);   // Thu 07:59
  assert.match(await at('2026-12-03T21:30:00Z'), /مفتوحة هلّق لحد 1:00 بعد منتصف الليل/);   // Fri 00:30 = Thursday's shift
  assert.match(await at('2026-12-03T22:00:00Z'), /مسكّرة هلّق، وبتفتح اليوم الساعة 9:00/);   // Fri 01:00
  assert.match(await at('2026-12-04T06:00:00Z'), /مفتوحة هلّق لحد 12:00 منتصف الليل/);       // Fri 09:00
  assert.match(await at('2026-12-05T21:10:00Z'), /مسكّرة هلّق، وبتفتح اليوم الساعة 8:00/);   // Sun 00:10
});

test('bareDay: only day words (+ و / طيب / يوم); anything else is not a bare day', () => {
  assert.equal(bareDay(norm('الخميس'))?.label, 'يوم الخميس');
  assert.equal(bareDay(norm('والجمعة؟'))?.label, 'يوم الجمعة');
  assert.equal(bareDay(norm('طيب بكرا؟'))?.label, 'بكرا');
  for (const q of ['مفكرة الخميس', 'دفتر الجمعة', 'بدي دفاتر', 'وين محلكم']) assert.equal(bareDay(norm(q)), null, q);
});
