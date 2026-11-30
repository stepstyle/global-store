// Library assistant — opening hours (owner-approved 2026-12-01, Asia/Amman).
//   node --test tests/unit/libraryAssistantHours.test.mjs
// Local data only; the current instant is injected (ctx.now), so the results do not depend on the machine clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleMessage, newSession } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE, mergeKnowledge, missingOwnerInfo, SERVICE_PRICE_ANSWER } from '../../src/services/assistant/knowledge.ts';
import { OWNER_WEEKLY_HOURS, openStatus, ammanClock, formatTimeAr, sanitizeWeeklyHours, dayLineAr } from '../../src/services/assistant/hours.ts';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
async function chat(messages, { knowledge = DEFAULT_KNOWLEDGE, now } = {}) {
  let session = newSession(); let last = null;
  for (const m of messages) { const r = await handleMessage(session, m, { products: PRODUCTS, knowledge, now }); session = r.session; last = r.reply; }
  return { last };
}
const MONEY = /\d+(?:\.\d+)?\s*(?:قرش|قروش|فلس|دينار|دنانير|د\.أ|jd|jod)|مجان|ببلاش/i;

// 2026-12-06 is a Sunday. Jordan = UTC+3 all year (no DST since 2022): these are Amman wall-clock instants.
const AMMAN = (dayOffset, hhmm) => new Date(Date.UTC(2026, 11, 6 + dayOffset, Number(hhmm.slice(0, 2)) - 3, Number(hhmm.slice(3))));
const DAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const EXPECTED_DAY = [
  'الأحد: من 8:00 الصبح لحد 12:00 منتصف الليل', 'الإثنين: من 8:00 الصبح لحد 12:00 منتصف الليل', 'الثلاثاء: من 8:00 الصبح لحد 12:00 منتصف الليل',
  'الأربعاء: من 8:00 الصبح لحد 12:00 منتصف الليل', 'الخميس: من 8:00 الصبح لحد 1:00 بعد منتصف الليل (فجر الجمعة)',
  'الجمعة: من 9:00 الصبح لحد 12:00 منتصف الليل', 'السبت: من 9:00 الصبح لحد 12:00 منتصف الليل',
];

test('the approved schedule is the default; Thursday runs to 1:00 at dawn on Friday; nothing is missing any more', () => {
  assert.deepEqual(DEFAULT_KNOWLEDGE.weeklyHours, OWNER_WEEKLY_HOURS);
  assert.deepEqual(DAYS.map((_, i) => dayLineAr(OWNER_WEEKLY_HOURS, i)), EXPECTED_DAY);
  assert.equal(OWNER_WEEKLY_HOURS[4].close, 25 * 60);
  assert.deepEqual(missingOwnerInfo(DEFAULT_KNOWLEDGE), []);
  assert.equal(AMMAN(0, '10:00').toISOString(), '2026-12-06T07:00:00.000Z', 'test clock = Amman UTC+3');
});

test('«بتفتحوا <day>؟» for all 7 days gives exactly that day', async () => {
  const asks = ['بتفتحوا الأحد؟', 'بتفتحوا يوم الاثنين؟', 'بتفتحوا الثلاثاء؟', 'بتفتحوا الأربعاء؟', 'بتفتحوا الخميس؟', 'بتفتحوا الجمعة؟', 'بتفتحوا السبت؟'];
  for (let i = 0; i < 7; i++) {
    const { last } = await chat([asks[i]], { now: AMMAN(0, '10:00') });
    assert.equal(last.topic, 'info', asks[i]);
    assert.ok(last.text.includes(EXPECTED_DAY[i]), `${asks[i]} -> ${last.text}`);
    for (let j = 0; j < 7; j++) if (j !== i) assert.ok(!last.text.includes(EXPECTED_DAY[j]), `${asks[i]}: only the asked day`);
  }
});

test('«متى بتفتحوا؟» / «شو ساعات دوامكم؟» list the whole week; «اليوم» / «بكرة» use the AMMAN day', async () => {
  for (const q of ['متى بتفتحوا؟', 'شو ساعات دوامكم؟', 'شو أوقات الدوام؟']) {
    const { last } = await chat([q], { now: AMMAN(0, '10:00') });
    for (const line of EXPECTED_DAY) assert.ok(last.text.includes(line), `${q}: ${line}`);
  }
  assert.ok((await chat(['بتفتحوا اليوم؟'], { now: AMMAN(4, '23:30') })).last.text.includes(EXPECTED_DAY[4]));
  assert.ok((await chat(['بتفتحوا بكرة؟'], { now: AMMAN(4, '23:30') })).last.text.includes(EXPECTED_DAY[5]));
  // 00:30 Saturday in Amman is still Friday 21:30 UTC: the day must come from Amman time, not UTC
  assert.ok((await chat(['بتفتحوا اليوم؟'], { now: AMMAN(6, '00:30') })).last.text.includes(EXPECTED_DAY[6]));
});

test('open now: exact Amman boundaries, including after midnight (Thursday -> Friday)', () => {
  const cases = [
    [0, '07:59', false, /اليوم الساعة 8:00 الصبح/], [0, '08:00', true, /12:00 منتصف الليل/], [0, '23:59', true, null],
    [1, '00:00', false, /اليوم الساعة 8:00 الصبح/],
    [4, '07:59', false, /اليوم الساعة 8:00 الصبح/], [4, '23:30', true, /1:00 بعد منتصف الليل \(فجر الجمعة\)/],
    [5, '00:00', true, /تكملة دوام الخميس/], [5, '00:59', true, /تكملة دوام الخميس/],
    [5, '01:00', false, /اليوم الساعة 9:00 الصبح/], [5, '08:59', false, null], [5, '09:00', true, null],
    [6, '00:30', false, /اليوم الساعة 9:00 الصبح/], [6, '08:30', false, /اليوم الساعة 9:00 الصبح/], [6, '23:59', true, null],
    [7, '00:30', false, /اليوم الساعة 8:00 الصبح/],
  ];
  for (const [d, t, open, re] of cases) {
    const st = openStatus(OWNER_WEEKLY_HOURS, AMMAN(d, t));
    assert.equal(st.open, open, `${DAYS[d % 7]} ${t}`);
    if (re) assert.match(open ? st.untilAr : st.nextAr, re, `${DAYS[d % 7]} ${t}`);
  }
});

test('«مفتوحين هلق؟»: status from the device clock in Amman time + today\'s hours', async () => {
  const a = await chat(['مفتوحين هلق؟'], { now: AMMAN(5, '00:30') });
  assert.match(a.last.text, /حسب الدوام العادي وساعة جهازك \(توقيت الأردن\): المكتبة مفتوحة هلّق لحد 1:00 بعد منتصف الليل \(تكملة دوام الخميس\)/);
  assert.ok(a.last.text.includes(`دوام اليوم: ${EXPECTED_DAY[5]}`));
  const b = await chat(['بعدكم فاتحين؟'], { now: AMMAN(5, '01:30') });
  assert.match(b.last.text, /مسكّرة هلّق، وبتفتح اليوم الساعة 9:00 الصبح/);
});

test('no open/closed status when the time cannot be computed reliably', async () => {
  assert.equal(ammanClock(new Date(NaN)), null);
  assert.equal(openStatus(OWNER_WEEKLY_HOURS, new Date(NaN)), null);
  const { last } = await chat(['مفتوحين هلق؟'], { now: new Date(NaN) });
  assert.doesNotMatch(last.text, /مفتوحة هلّق|مسكّرة هلّق/);
  assert.ok(last.text.includes(EXPECTED_DAY[4]), 'the hours are still given');
});

test('no holiday hours are assumed (no status, a plain note + call)', async () => {
  const { last } = await chat(['شو دوامكم بالعيد؟'], { now: AMMAN(0, '10:00') });
  assert.match(last.text, /دوام الأعياد والمناسبات مش مسجّل عندي/);
  assert.doesNotMatch(last.text, /مفتوحة هلّق|مسكّرة هلّق/);
  assert.ok(last.actions.some((a) => a.kind === 'tel'));
});

test('every time has an unambiguous period word (12-hour clock, no AM/PM mix-up)', () => {
  const expect = { 0: '12:00 منتصف الليل', 60: '1:00 بعد منتصف الليل', 480: '8:00 الصبح', 540: '9:00 الصبح', 720: '12:00 الظهر', 780: '1:00 الظهر',
    960: '4:00 العصر', 1140: '7:00 المسا', 1410: '11:30 المسا', 1440: '12:00 منتصف الليل', 1500: '1:00 بعد منتصف الليل' };
  for (const [m, s] of Object.entries(expect)) assert.equal(formatTimeAr(Number(m)), s, m);
});

test('the owner\'s saved schedule (admin tab) wins; invalid schedules are ignored', async () => {
  const custom = OWNER_WEEKLY_HOURS.map((d, i) => (i === 5 ? null : d));
  const k = mergeKnowledge({ weeklyHours: custom });
  assert.match((await chat(['بتفتحوا الجمعة؟'], { knowledge: k })).last.text, /الجمعة مسكّرين/);
  assert.equal(openStatus(k.weeklyHours, AMMAN(5, '00:30')).open, true, 'Thursday still runs to 1:00');
  assert.equal(openStatus(k.weeklyHours, AMMAN(5, '10:00')).nextAr, 'بكرة الساعة 9:00 الصبح');
  const bads = [[1, 2], OWNER_WEEKLY_HOURS.map(() => ({ open: 600, close: 500 })), OWNER_WEEKLY_HOURS.map(() => ({ open: '8', close: 20 })),
    OWNER_WEEKLY_HOURS.map((d, i) => (i === 4 ? { open: 480, close: 24 * 60 + 600 } : d))];
  for (const bad of bads) {
    assert.equal(sanitizeWeeklyHours(bad), null);
    assert.deepEqual(mergeKnowledge({ weeklyHours: bad }).weeklyHours, OWNER_WEEKLY_HOURS, 'invalid -> the approved default stays');
  }
});

test('hours do not hijack other topics; the 8 services stay available and service prices stay hidden', async () => {
  assert.equal((await chat(['بدي ساعة مكتب'])).last.topic, 'product', 'a desk clock is a product');
  const s = await chat(['قديش سعر الطباعة؟']);
  assert.match(s.last.text, /أكيد، عنا طباعة المستندات/);
  assert.ok(s.last.text.includes(SERVICE_PRICE_ANSWER));
  assert.doesNotMatch(s.last.text, MONEY);
  for (const id of ['print', 'copy', 'idCopy', 'photoPrint', 'lamination', 'binding', 'scan']) assert.equal(DEFAULT_KNOWLEDGE.services[id].available, 'yes');
  assert.equal(DEFAULT_KNOWLEDGE.dossiers.available, 'yes');
  assert.equal(DEFAULT_KNOWLEDGE.printDelivery, 'yes');
});
