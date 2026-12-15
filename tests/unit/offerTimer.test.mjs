// The offer timer's pure rules (src/services/offerTimer.ts), without a browser:
//   - the REST document is decoded strictly: anything doubtful = off (the strip never shows on bad data)
//   - the time left is the same for every clock reading in the same cycle, rolls over to 12:00:00 at the end of a cycle,
//     and stays inside 0..12 h even with a device clock before the start
//   - the read goes only to Firestore (with the public key) or to the local emulator
//   node --test tests/unit/offerTimer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const T = await import('../../src/services/offerTimer.ts');
const H = 3600 * 1000;
const START = Date.parse('2026-12-15T10:00:00.000Z');
const doc = (fields) => ({ name: 'projects/p/databases/(default)/documents/siteSettings/offerTimer', fields });
const good = { enabled: { booleanValue: true }, startedAt: { timestampValue: '2026-12-15T10:00:00.000Z' }, cycleHours: { integerValue: '12' } };

test('decode: an enabled 12-hour document -> on, with the server start time', () => {
  assert.deepEqual(T.decodeOfferTimer(doc(good)), { enabled: true, startedAtMs: START });
});

test('decode: disabled, missing, malformed or foreign data -> off', () => {
  assert.equal(T.decodeOfferTimer(doc({ ...good, enabled: { booleanValue: false } })).enabled, false);
  assert.equal(T.decodeOfferTimer(doc({ ...good, enabled: { stringValue: 'true' } })).enabled, false);
  assert.equal(T.decodeOfferTimer(doc({ ...good, cycleHours: { integerValue: '1' } })).enabled, false);
  assert.equal(T.decodeOfferTimer(doc({ ...good, startedAt: { stringValue: '2026-12-15' } })).enabled, false);
  assert.equal(T.decodeOfferTimer(doc({ ...good, startedAt: { timestampValue: 'not a date' } })).enabled, false);
  assert.equal(T.decodeOfferTimer(doc({ enabled: { booleanValue: true } })).enabled, false);
  for (const j of [null, undefined, 'x', 5, {}, { error: { code: 404 } }]) assert.deepEqual(T.decodeOfferTimer(j), T.TIMER_OFF);
});

test('cycle: 12 h at the start, counts down, rolls over to a new 12 h cycle (no write needed)', () => {
  assert.equal(T.cycleInfo(START, START).leftMs, 12 * H);
  assert.equal(T.formatLeft(T.cycleInfo(START, START).leftMs), '12:00:00');
  assert.equal(T.formatLeft(T.cycleInfo(START, START + 1000).leftMs), '11:59:59');
  assert.equal(T.formatLeft(T.cycleInfo(START, START + 12 * H - 1000).leftMs), '00:00:01');
  const roll = T.cycleInfo(START, START + 12 * H);
  assert.equal(T.formatLeft(roll.leftMs), '12:00:00');
  assert.equal(roll.cycle, 1);
  assert.equal(T.formatLeft(T.cycleInfo(START, START + 12 * H + 5000).leftMs), '11:59:55');
  // many days later: still a normal cycle, never > 12 h, never 0
  const later = T.cycleInfo(START, START + 30 * 24 * H + 7 * H + 123);
  assert.ok(later.leftMs > 0 && later.leftMs <= 12 * H);
  assert.equal(later.cycle, 60); // 30 days = 60 full cycles
});

test('cycle: the same clock -> the same time for every visitor (reload / another device)', () => {
  const now = START + 5 * H + 17 * 60 * 1000 + 3000;
  const a = T.formatLeft(T.cycleInfo(START, now).leftMs);
  const b = T.formatLeft(T.cycleInfo(START, now).leftMs);
  assert.equal(a, b);
  assert.equal(a, '06:42:57');
});

test('cycle: a device clock BEFORE the start still shows a value inside one cycle', () => {
  for (const back of [1, 1000, 3 * H, 12 * H, 13 * H + 5, 100 * H]) {
    const { leftMs } = T.cycleInfo(START, START - back);
    assert.ok(leftMs > 0 && leftMs <= 12 * H, `back ${back}: ${leftMs}`);
  }
  assert.equal(T.formatLeft(T.cycleInfo(START, START - 1000).leftMs), '00:00:01');
});

test('formatLeft: hh:mm:ss, never negative', () => {
  assert.equal(T.formatLeft(0), '00:00:00');
  assert.equal(T.formatLeft(-5000), '00:00:00');
  assert.equal(T.formatLeft(999), '00:00:01');
  assert.equal(T.formatLeft(3 * H + 4 * 60 * 1000 + 5000), '03:04:05');
});

test('url: cloud with the public key, the emulator on localhost only, nothing else', () => {
  assert.equal(
    T.offerTimerUrl({ kind: 'cloud', projectId: 'antastore1-82b50', apiKey: 'AIzaSyABCDEFGHIJKLMNOP_qrstu' }),
    'https://firestore.googleapis.com/v1/projects/antastore1-82b50/databases/(default)/documents/siteSettings/offerTimer?key=AIzaSyABCDEFGHIJKLMNOP_qrstu',
  );
  assert.equal(
    T.offerTimerUrl({ kind: 'emulator', projectId: 'demo-x', host: '127.0.0.1', port: 8080 }),
    'http://127.0.0.1:8080/v1/projects/demo-x/databases/(default)/documents/siteSettings/offerTimer',
  );
  assert.equal(T.offerTimerUrl(null), null);
  assert.equal(T.offerTimerUrl({ kind: 'emulator', projectId: 'demo-x', host: 'evil.example', port: 8080 }), null);
  assert.equal(T.offerTimerUrl({ kind: 'cloud', projectId: '../x', apiKey: 'AIzaSyABCDEFGHIJKLMNOP_qrstu' }), null);
  assert.equal(T.offerTimerUrl({ kind: 'cloud', projectId: 'p', apiKey: 'k&x=1' }), null);
});

test('fetch: ok -> decoded; 403 / 404 / network error / bad JSON -> off; no-store', async () => {
  const t = { kind: 'emulator', projectId: 'demo-x', host: '127.0.0.1', port: 8080 };
  let seen;
  const ok = async (url, init) => { seen = { url, init }; return { ok: true, json: async () => doc(good) }; };
  assert.deepEqual(await T.fetchOfferTimer(t, ok), { enabled: true, startedAtMs: START });
  assert.equal(seen.init.cache, 'no-store');
  assert.deepEqual(await T.fetchOfferTimer(t, async () => ({ ok: false, status: 403 })), T.TIMER_OFF);
  assert.deepEqual(await T.fetchOfferTimer(t, async () => { throw new Error('offline'); }), T.TIMER_OFF);
  assert.deepEqual(await T.fetchOfferTimer(t, async () => ({ ok: true, json: async () => { throw new SyntaxError('x'); } })), T.TIMER_OFF);
  let called = false;
  assert.deepEqual(await T.fetchOfferTimer(null, async () => { called = true; }), T.TIMER_OFF);
  assert.equal(called, false);
});

test('readable: 200 / 404 = the rules allow a live listener; 403, network error, bad JSON, no target = NOT (no listener)', async () => {
  const t = { kind: 'emulator', projectId: 'demo-x', host: '127.0.0.1', port: 8080 };
  assert.deepEqual(await T.fetchOfferTimerRead(t, async () => ({ ok: true, status: 200, json: async () => doc(good) })), { state: { enabled: true, startedAtMs: START }, readable: true });
  assert.deepEqual(await T.fetchOfferTimerRead(t, async () => ({ ok: false, status: 404 })), { state: T.TIMER_OFF, readable: true });
  assert.deepEqual(await T.fetchOfferTimerRead(t, async () => ({ ok: false, status: 403 })), { state: T.TIMER_OFF, readable: false });
  assert.deepEqual(await T.fetchOfferTimerRead(t, async () => { throw new Error('offline'); }), { state: T.TIMER_OFF, readable: false });
  assert.deepEqual(await T.fetchOfferTimerRead(t, async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } })), { state: T.TIMER_OFF, readable: false });
  assert.deepEqual(await T.fetchOfferTimerRead(null, async () => ({ ok: true })), { state: T.TIMER_OFF, readable: false });
});
