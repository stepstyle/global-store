// The offer timer's reference clock (src/services/trustedClock.ts) and the live snapshot decoding (offerTimer.ts):
//   - the server's Date header (1 s resolution) + half the round trip; a slow / bad answer is ignored
//   - a device clock within 2 s is kept (it is the more precise one); a wrong one is corrected
//   - one HEAD to the site itself, at most once a minute, never throws
//   node --test tests/unit/trustedClock.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const C = await import('../../src/services/trustedClock.ts');
const T = await import('../../src/services/offerTimer.ts');
beforeEach(() => C.__resetClock());

test('offset from a Date header: middle of the server second + half the round trip', () => {
  const server = Date.parse('Tue, 15 Dec 2026 17:43:07 GMT');
  // device 3 h behind; request took 200 ms
  const sent = server - 3 * 3600e3;
  const got = sent + 200;
  const o = C.clockOffsetFromDate('Tue, 15 Dec 2026 17:43:07 GMT', sent, got);
  assert.equal(o, server + 500 + 100 - got);
  assert.ok(Math.abs(o - 3 * 3600e3) < 1000);
});

test('unusable answers are ignored (no header, bad date, negative or > 10 s round trip)', () => {
  assert.equal(C.clockOffsetFromDate(null, 0, 10), null);
  assert.equal(C.clockOffsetFromDate('', 0, 10), null);
  assert.equal(C.clockOffsetFromDate('not a date', 0, 10), null);
  assert.equal(C.clockOffsetFromDate('Tue, 15 Dec 2026 17:43:07 GMT', 100, 50), null);
  assert.equal(C.clockOffsetFromDate('Tue, 15 Dec 2026 17:43:07 GMT', 0, 10_001), null);
});

test('a correct device clock is kept (|offset| <= 2 s); a wrong one is corrected', () => {
  assert.equal(C.effectiveOffset(null), 0);
  assert.equal(C.effectiveOffset(900), 0);
  assert.equal(C.effectiveOffset(-2000), 0);
  assert.equal(C.effectiveOffset(2001), 2001);
  assert.equal(C.effectiveOffset(-3 * 3600e3), -3 * 3600e3);
});

test('syncClock: one HEAD to the same origin (no cookies, no cache), applies the correction, once a minute', async () => {
  const calls = [];
  const ahead = 5 * 60e3; // the device is 5 minutes AHEAD of the server
  const f = async (url, init) => {
    calls.push({ url, init });
    return { headers: { get: (k) => (k.toLowerCase() === 'date' ? new Date(Date.now() - ahead).toUTCString() : null) } };
  };
  await C.syncClock(f, 'https://dairsharaf.com');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/dairsharaf\.com\/\?_clock=\d+$/);
  assert.deepEqual(calls[0].init, { method: 'HEAD', cache: 'no-store', credentials: 'omit' });
  assert.ok(Math.abs(C.clockOffset() + ahead) < 1600, `offset ${C.clockOffset()}`);
  assert.ok(Math.abs(C.trustedNow() - (Date.now() - ahead)) < 1600);
  await C.syncClock(f, 'https://dairsharaf.com');
  assert.equal(calls.length, 1, 'not again within a minute');
});

test('syncClock: network error / no origin -> device clock, never throws', async () => {
  await C.syncClock(async () => { throw new Error('offline'); }, 'https://dairsharaf.com');
  assert.equal(C.clockOffset(), 0);
  C.__resetClock();
  let called = false;
  await C.syncClock(async () => { called = true; }, 'file://x');
  assert.equal(called, false);
});

test('the countdown with a WRONG device clock = the countdown with the right one, once corrected', () => {
  const start = Date.parse('2026-12-15T10:00:00Z');
  const realNow = start + 4 * 3600e3 + 1234;
  const deviceNow = realNow + 3 * 3600e3; // phone 3 h ahead
  const corrected = deviceNow + C.effectiveOffset(-3 * 3600e3);
  assert.equal(T.formatLeft(T.cycleInfo(start, corrected).leftMs), T.formatLeft(T.cycleInfo(start, realNow).leftMs));
  assert.notEqual(T.formatLeft(T.cycleInfo(start, deviceNow).leftMs), T.formatLeft(T.cycleInfo(start, realNow).leftMs));
});

test('live snapshot data: the same strict rule as the REST read', () => {
  const ts = (ms) => ({ toMillis: () => ms });
  const S = Date.parse('2026-12-15T10:00:00Z');
  assert.deepEqual(T.decodeSnapshotData({ enabled: true, startedAt: ts(S), cycleHours: 12 }), { enabled: true, startedAtMs: S });
  assert.deepEqual(T.decodeSnapshotData({ enabled: false, startedAt: ts(S), cycleHours: 12 }), { enabled: false, startedAtMs: S });
  assert.equal(T.decodeSnapshotData({ enabled: true, startedAt: ts(S), cycleHours: 6 }).enabled, false);
  assert.equal(T.decodeSnapshotData({ enabled: 'true', startedAt: ts(S), cycleHours: 12 }).enabled, false);
  assert.equal(T.decodeSnapshotData({ enabled: true, startedAt: null, cycleHours: 12 }).enabled, false); // pending server time
  assert.equal(T.decodeSnapshotData({ enabled: true, startedAt: '2026-12-15', cycleHours: 12 }).enabled, false);
  for (const d of [null, undefined, 5, 'x']) assert.deepEqual(T.decodeSnapshotData(d), T.TIMER_OFF);
});
