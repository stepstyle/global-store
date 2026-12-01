// Admin-tab hours form helpers (the code that turns the 7 time rows into the saved schedule).
//   node --test tests/unit/libraryAssistantHoursForm.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_WEEKLY_HOURS, hhmmToMinutes, minutesToHHMM, weekFromTimes } from '../../src/services/assistant/hours.ts';

test('HH:MM <-> minutes', () => {
  assert.equal(hhmmToMinutes('08:00'), 480);
  assert.equal(hhmmToMinutes('00:00'), 0);
  assert.equal(hhmmToMinutes('23:59'), 1439);
  for (const bad of ['8:00', '24:00', '12:60', '', 'ab:cd', undefined]) assert.ok(Number.isNaN(hhmmToMinutes(bad)), String(bad));
  assert.equal(minutesToHHMM(1440), '00:00');
  assert.equal(minutesToHHMM(1500), '01:00');
  assert.equal(minutesToHHMM(540), '09:00');
});

test('the approved hours round-trip through the admin form unchanged (midnight and 1:00 after midnight)', () => {
  const rows = OWNER_WEEKLY_HOURS.map((d) => ({ open: minutesToHHMM(d.open), close: minutesToHHMM(d.close) }));
  assert.deepEqual(rows.map((r) => `${r.open}-${r.close}`), ['08:00-00:00', '08:00-00:00', '08:00-00:00', '08:00-00:00', '08:00-01:00', '09:00-00:00', '09:00-00:00']);
  assert.deepEqual(weekFromTimes(rows), OWNER_WEEKLY_HOURS);
});

test('a closed day, an ordinary day, and invalid rows', () => {
  const rows = OWNER_WEEKLY_HOURS.map((d) => ({ open: minutesToHHMM(d.open), close: minutesToHHMM(d.close) }));
  const fridayClosed = rows.map((r, i) => (i === 5 ? null : r));
  assert.equal(weekFromTimes(fridayClosed)[5], null);
  assert.deepEqual(weekFromTimes(rows.map((r, i) => (i === 0 ? { open: '09:00', close: '21:30' } : r)))[0], { open: 540, close: 1290 });
  assert.equal(weekFromTimes(rows.map((r, i) => (i === 0 ? { open: '9', close: '21:00' } : r))), null, 'bad time');
  assert.equal(weekFromTimes(rows.slice(0, 6)), null, 'not 7 days');
  // Thursday 12:00 -> 05:00 the next morning overlaps a Friday opening at 04:00 -> refused
  assert.equal(weekFromTimes(rows.map((r, i) => (i === 4 ? { open: '12:00', close: '05:00' } : i === 5 ? { open: '04:00', close: '23:00' } : r))), null);
  // later than 6:00 the next morning is refused too (a data error, not a real opening day)
  assert.equal(weekFromTimes(rows.map((r, i) => (i === 4 ? { open: '20:00', close: '07:00' } : r))), null);
});
