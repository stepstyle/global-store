// Firestore read savings (2026-12-23, free-plan quota): no network, a counting fake Firestore.
//   1. stampProductWrites: every product write made by the Worker carries catUpdatedAtMs (the site reads "products
//      changed since the public aggregate" by it) — in the SAME commit, field mask included, nothing else touched.
//   2. /wheel/public memory cache: one read set per 10 minutes per instance, never past a campaign / segment start or
//      end, dropped by a spin or a campaign save, errors never kept.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stampProductWrites, CATALOGUE_STAMP_FIELD, encodeFields } from '../../src/firestore.js';
import { wheelPublicCached, clearWheelPublicCache, WHEEL_PUBLIC_TTL_MS } from '../../src/wheel.js';
import { CAMPAIGN } from './wheel.test.mjs';

const ROOT = 'projects/p/databases/(default)/documents';

test('stamp: product updates get catUpdatedAtMs (fields + mask); other docs, deletes, transforms untouched; input not modified', () => {
  const writes = [
    { update: { name: `${ROOT}/products/p1`, fields: { stock: { integerValue: '3' } } }, updateMask: { fieldPaths: ['stock'] }, currentDocument: { updateTime: 't' } },
    { update: { name: `${ROOT}/products/p2`, fields: { name: { stringValue: 'x' } } } },
    { update: { name: `${ROOT}/orders/o1`, fields: {} } },
    { update: { name: `${ROOT}/products/p1/reviews/r1`, fields: {} } },
    { delete: `${ROOT}/products/p3` },
    { transform: { document: `${ROOT}/products/p1`, fieldTransforms: [] } },
  ];
  const copy = JSON.parse(JSON.stringify(writes));
  const out = stampProductWrites(writes, ROOT, 1234);
  assert.deepEqual(writes, copy, 'the caller\'s writes are not modified');
  assert.deepEqual(out[0].update.fields[CATALOGUE_STAMP_FIELD], { integerValue: '1234' });
  assert.deepEqual(out[0].updateMask.fieldPaths, ['stock', CATALOGUE_STAMP_FIELD]);
  assert.deepEqual(out[0].currentDocument, { updateTime: 't' }, 'precondition kept');
  assert.deepEqual(out[1].update.fields[CATALOGUE_STAMP_FIELD], { integerValue: '1234' });
  assert.equal(out[1].updateMask, undefined, 'a full write stays a full write');
  for (const i of [2, 3, 4, 5]) assert.deepEqual(out[i], writes[i]);
  assert.deepEqual(stampProductWrites([out[0]], ROOT, 99)[0].updateMask.fieldPaths, ['stock', CATALOGUE_STAMP_FIELD], 'no duplicate mask path');
});

test('stamp: Firestore.commit is the only Worker commit path and always stamps', () => {
  const src = readFileSync(new URL('../../src/firestore.js', import.meta.url), 'utf8');
  assert.match(src, /writes: stampProductWrites\(writes, this\.root\)/);
  const all = ['index.js', 'wheel.js', 'inventory.js', 'notify.js'].map((f) => { try { return readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf8'); } catch { return ''; } }).join('\n');
  assert.ok(!/:commit[`'"]/.test(all), 'no direct REST commit outside the client');
});

// ---- wheel public cache ----------------------------------------------------------------------------------------------
const cfg = { wheelMode: 'test', wheelCampaignId: 'c-test', prizeHoldMinutes: 30 };
function fakeFs(campaign) {
  const fs = {
    reads: 0,
    async get(path) { fs.reads++; return path.startsWith('wheelCampaigns/') && campaign ? { exists: true, fields: encodeFields(campaign) } : { exists: false }; },
    async batchGet(paths) { fs.reads += paths.length; return paths.map(() => ({ exists: false })); },
    async runQuery() { fs.reads++; return []; },
  };
  return fs;
}
beforeEach(() => clearWheelPublicCache());

test('wheel cache: the second visitor inside 10 minutes reads nothing; after 10 minutes it reads again', async () => {
  const fs = fakeFs(CAMPAIGN);
  const t0 = Date.parse('2026-06-01T00:00:00Z');
  const a = await wheelPublicCached(fs, cfg, { now: t0 });
  assert.equal(a.status, 200); assert.equal(a.cached, false); assert.equal(a.body.campaign, 'open');
  const n = fs.reads; assert.ok(n >= 1);
  const b = await wheelPublicCached(fs, cfg, { now: t0 + WHEEL_PUBLIC_TTL_MS - 1 });
  assert.equal(b.cached, true); assert.deepEqual(b.body, a.body); assert.equal(fs.reads, n, 'no read');
  const c = await wheelPublicCached(fs, cfg, { now: t0 + WHEEL_PUBLIC_TTL_MS });
  assert.equal(c.cached, false); assert.ok(fs.reads > n);
  assert.ok(!('nextChangeAt' in c.body), 'the internal expiry never reaches the visitor');
});

test('wheel cache: never kept past the campaign end (or start) — the visitor sees "ended" on time', async () => {
  const endsAt = '2026-06-01T00:05:00Z';
  const fs = fakeFs({ ...CAMPAIGN, endsAt });
  const t0 = Date.parse('2026-06-01T00:00:00Z');
  assert.equal((await wheelPublicCached(fs, cfg, { now: t0 })).body.campaign, 'open');
  assert.equal((await wheelPublicCached(fs, cfg, { now: Date.parse(endsAt) - 1 })).cached, true);
  const after = await wheelPublicCached(fs, cfg, { now: Date.parse(endsAt) });
  assert.equal(after.cached, false); assert.equal(after.body.campaign, 'CAMPAIGN_ENDED');
  clearWheelPublicCache();
  const fs2 = fakeFs({ ...CAMPAIGN, startsAt: '2026-06-01T00:03:00Z' });
  assert.equal((await wheelPublicCached(fs2, cfg, { now: t0 })).body.campaign, 'CAMPAIGN_NOT_STARTED');
  const open = await wheelPublicCached(fs2, cfg, { now: Date.parse('2026-06-01T00:03:00Z') });
  assert.equal(open.cached, false); assert.equal(open.body.campaign, 'open');
});

test('wheel cache: cleared by a spin / save; another campaign id or mode is not served from it; errors not kept', async () => {
  const fs = fakeFs(CAMPAIGN);
  const t0 = Date.parse('2026-06-01T00:00:00Z');
  await wheelPublicCached(fs, cfg, { now: t0 });
  clearWheelPublicCache();
  assert.equal((await wheelPublicCached(fs, cfg, { now: t0 + 1 })).cached, false);
  assert.equal((await wheelPublicCached(fs, { ...cfg, wheelCampaignId: 'other' }, { now: t0 + 2 })).cached, false);
  const off = await wheelPublicCached(fs, { ...cfg, wheelMode: 'off' }, { now: t0 + 3 });
  assert.equal(off.status, 404); assert.equal(off.cached, false);
  const failing = { get: async () => { throw new Error('quota'); }, batchGet: async () => [], runQuery: async () => [] };
  clearWheelPublicCache();
  await assert.rejects(wheelPublicCached(failing, cfg, { now: t0 }));
  assert.equal((await wheelPublicCached(fs, cfg, { now: t0 + 4 })).cached, false, 'a failure is never cached');
});

test('wheel cache: wired into the routes — /wheel/public served from it; spins and campaign saves clear it', () => {
  const idx = readFileSync(new URL('../../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /const r = await wheelPublicCached\(fs, cfg\);/);
  assert.ok(!/await wheelPublic\(fs, cfg\)/.test(idx), 'no uncached call left');
  assert.match(idx, /adminWheelSave\(fs, cfg, body, who\.uid\);\r?\n\s+clearWheelPublicCache\(\);/);
  assert.match(idx, /guestSpin\(fs, cfg, body\.ticket, ip\); clearWheelPublicCache\(\);/);
  assert.match(idx, /spinWheel\(fs, cfg, who\.uid, \{ email: who\.email \}\);\r?\n\s+clearWheelPublicCache\(\);/);
});

test('wheel cache: a commit of THIS instance to products / wheelPool / wheelCampaigns drops it; other writes do not', async () => {
  const { Firestore } = await import('../../src/firestore.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
  try {
    const db = new Firestore({ projectId: 'p', firestoreAuth: 'emulator', urls: { firestore: 'http://127.0.0.1:1/v1' } });
    const fs = fakeFs(CAMPAIGN); const t0 = Date.parse('2026-06-01T00:00:00Z');
    await wheelPublicCached(fs, cfg, { now: t0 });
    await db.commit([{ update: { name: db.name('orders/o1'), fields: {} } }]);
    assert.equal((await wheelPublicCached(fs, cfg, { now: t0 + 1 })).cached, true, 'an order document alone changes nothing shown');
    for (const path of ['wheelPool/c-test_a', 'products/p1', 'wheelCampaigns/c-test']) {
      await db.commit([{ update: { name: db.name(path), fields: {} } }]);
      assert.equal((await wheelPublicCached(fs, cfg, { now: t0 + 2 })).cached, false, path);
      assert.equal((await wheelPublicCached(fs, cfg, { now: t0 + 3 })).cached, true, `${path}: kept again afterwards`);
    }
    await db.commit([{ delete: db.name('wheelPool/c-test_a') }]);
    assert.equal((await wheelPublicCached(fs, cfg, { now: t0 + 4 })).cached, false, 'a delete counts too');
  } finally { globalThis.fetch = realFetch; }
});

test('wheel cache setting: WHEEL_PUBLIC_CACHE_MS=0 = no memory copy; default and maximum 10 minutes', async () => {
  const fs = fakeFs(CAMPAIGN); const t0 = Date.parse('2026-06-01T00:00:00Z');
  await wheelPublicCached(fs, { ...cfg, wheelPublicCacheMs: 0 }, { now: t0 });
  assert.equal((await wheelPublicCached(fs, { ...cfg, wheelPublicCacheMs: 0 }, { now: t0 + 1 })).cached, false);
  clearWheelPublicCache();
  await wheelPublicCached(fs, { ...cfg, wheelPublicCacheMs: 99 * 60_000 }, { now: t0 });
  assert.equal((await wheelPublicCached(fs, { ...cfg, wheelPublicCacheMs: 99 * 60_000 }, { now: t0 + WHEEL_PUBLIC_TTL_MS })).cached, false, 'capped at 10 min');
  const { loadConfig } = await import('../../src/config.js');
  const src = readFileSync(new URL('../../src/config.js', import.meta.url), 'utf8');
  assert.match(src, /wheelCacheRaw === '' \? 600_000/);
  assert.equal(typeof loadConfig, 'function');
});
