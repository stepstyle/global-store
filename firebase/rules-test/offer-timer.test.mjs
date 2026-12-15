// siteSettings/offerTimer under firebase/firestore.rules.offer-timer — EMULATOR ONLY (demo- project).
//   firebase emulators:exec --only firestore --project demo-dairsharaf-rules --config firebase.json "node --test offer-timer.test.mjs"
// What must hold:
//   - everyone (guest included) can READ it: the storefront shows the same clock to every visitor
//   - only an admin (config/roles owner or admins/{uid}) can write it; a customer or a guest never can
//   - the start of a cycle is the SERVER's time (request.time): a client cannot pick its own start
//   - switching OFF keeps the start; switching ON again starts a new cycle from the server's time
//   - exactly the 5 known fields, cycleHours == 12, updatedBy == the writer; delete is never allowed
//   - the other site settings and products are not opened by this block
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp, Timestamp } from 'firebase/firestore';

const PROJECT_ID = 'demo-dairsharaf-rules';
const host = process.env.FIRESTORE_EMULATOR_HOST || '';
if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Refusing: FIRESTORE_EMULATOR_HOST must be a local emulator');
if (!PROJECT_ID.startsWith('demo-')) throw new Error('Refusing: demo- project only');
const [eh, ep] = host.split(':');
const RULES = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../firestore.rules.offer-timer'), 'utf8');

const OWNER = 'owner-uid';
const ADMIN = 'admin-uid';
const ALICE = 'alice-uid';
let env;
const as = {
  guest: () => env.unauthenticatedContext().firestore(),
  owner: () => env.authenticatedContext(OWNER, { email: 'owner@example.com', email_verified: true }).firestore(),
  admin: () => env.authenticatedContext(ADMIN, { email: 'admin@example.com', email_verified: true }).firestore(),
  alice: () => env.authenticatedContext(ALICE, { email: 'alice@example.com', email_verified: true }).firestore(),
};
const T = (db) => doc(db, 'siteSettings', 'offerTimer');
const OLD = Timestamp.fromDate(new Date('2026-12-01T00:00:00Z'));
const on = (uid, extra = {}) => ({ enabled: true, startedAt: serverTimestamp(), cycleHours: 12, updatedAt: serverTimestamp(), updatedBy: uid, ...extra });
const seed = (data) => env.withSecurityRulesDisabled((c) => setDoc(T(c.firestore()), data));

before(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { host: eh, port: Number(ep), rules: RULES } });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore();
    await setDoc(doc(db, 'config', 'roles'), { ownerUid: OWNER });
    await setDoc(doc(db, 'admins', ADMIN), { email: 'admin@example.com' });
    await setDoc(doc(db, 'users', ALICE), { id: ALICE, role: 'customer' });
    await setDoc(doc(db, 'siteSettings', 'wheel'), { enabled: true });
    await setDoc(doc(db, 'products', 'p1'), { name: 'x', price: 4 });
  });
});

test('read: a guest, a customer and an admin can read the timer (also before it exists)', async () => {
  await assertSucceeds(getDoc(T(as.guest())));
  await seed({ enabled: true, startedAt: OLD, cycleHours: 12, updatedAt: OLD, updatedBy: OWNER });
  await assertSucceeds(getDoc(T(as.guest())));
  await assertSucceeds(getDoc(T(as.alice())));
  await assertSucceeds(getDoc(T(as.admin())));
});

test('write: a guest or a customer can never create, switch, or change it', async () => {
  await assertFails(setDoc(T(as.guest()), on('x')));
  await assertFails(setDoc(T(as.alice()), on(ALICE)));
  await seed({ enabled: true, startedAt: OLD, cycleHours: 12, updatedAt: OLD, updatedBy: OWNER });
  await assertFails(setDoc(T(as.alice()), { ...on(ALICE), enabled: false, startedAt: OLD }));
  await assertFails(updateDoc(T(as.alice()), { enabled: false }));
  await assertFails(setDoc(T(as.guest()), { ...on('x'), enabled: false, startedAt: OLD }));
});

test('create: the owner and an admin can switch it on with the SERVER time as the start', async () => {
  await assertSucceeds(setDoc(T(as.owner()), on(OWNER)));
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    await setDoc(doc(c.firestore(), 'config', 'roles'), { ownerUid: OWNER });
    await setDoc(doc(c.firestore(), 'admins', ADMIN), { email: 'admin@example.com' });
  });
  await assertSucceeds(setDoc(T(as.admin()), on(ADMIN)));
});

test('create: a start time chosen by the client (past or future) is refused', async () => {
  await assertFails(setDoc(T(as.owner()), on(OWNER, { startedAt: OLD })));
  await assertFails(setDoc(T(as.owner()), on(OWNER, { startedAt: Timestamp.fromMillis(Date.now() + 3600e3) })));
  await assertFails(setDoc(T(as.owner()), on(OWNER, { updatedAt: OLD })));
});

test('shape: extra / missing fields, another cycle length, wrong types or another updatedBy are refused', async () => {
  await assertFails(setDoc(T(as.owner()), on(OWNER, { discount: 50 })));
  await assertFails(setDoc(T(as.owner()), on(OWNER, { price: 1 })));
  const { updatedBy, ...noBy } = on(OWNER);
  await assertFails(setDoc(T(as.owner()), noBy));
  await assertFails(setDoc(T(as.owner()), on(OWNER, { cycleHours: 1 })));
  await assertFails(setDoc(T(as.owner()), on(OWNER, { cycleHours: 24 })));
  await assertFails(setDoc(T(as.owner()), on(OWNER, { enabled: 'true' })));
  await assertFails(setDoc(T(as.owner()), on(OWNER, { updatedBy: ADMIN })));
  await assertFails(setDoc(T(as.owner()), on(OWNER, { startedAt: '2026-12-15T10:00:00Z' })));
});

test('switch OFF: allowed only when the start stays the same', async () => {
  await seed({ enabled: true, startedAt: OLD, cycleHours: 12, updatedAt: OLD, updatedBy: OWNER });
  await assertFails(setDoc(T(as.admin()), on(ADMIN, { enabled: false })));
  await assertFails(setDoc(T(as.admin()), on(ADMIN, { enabled: false, startedAt: Timestamp.fromMillis(OLD.toMillis() + 1000) })));
  await assertSucceeds(setDoc(T(as.admin()), on(ADMIN, { enabled: false, startedAt: OLD })));
});

test('switch ON again: a NEW cycle from the server time; keeping the old start or a client time is refused', async () => {
  await seed({ enabled: false, startedAt: OLD, cycleHours: 12, updatedAt: OLD, updatedBy: OWNER });
  await assertFails(setDoc(T(as.owner()), on(OWNER, { startedAt: OLD })));
  await assertFails(setDoc(T(as.owner()), on(OWNER, { startedAt: Timestamp.fromMillis(Date.now()) })));
  await assertSucceeds(setDoc(T(as.owner()), on(OWNER)));
  let s;
  await env.withSecurityRulesDisabled(async (c) => { s = await getDoc(T(c.firestore())); });
  if (!(s.data().startedAt.toMillis() > OLD.toMillis())) throw new Error('start did not move to the server time');
});

test('while ON: the running cycle cannot be restarted or moved (no fake "reset" of the clock)', async () => {
  await seed({ enabled: true, startedAt: OLD, cycleHours: 12, updatedAt: OLD, updatedBy: OWNER });
  await assertFails(setDoc(T(as.owner()), on(OWNER)));
  await assertFails(setDoc(T(as.owner()), on(OWNER, { startedAt: Timestamp.fromMillis(OLD.toMillis() - 3600e3) })));
  await assertSucceeds(setDoc(T(as.owner()), on(OWNER, { startedAt: OLD }))); // same state re-saved = allowed
});

test('delete is never allowed, not even for the owner', async () => {
  await seed({ enabled: true, startedAt: OLD, cycleHours: 12, updatedAt: OLD, updatedBy: OWNER });
  await assertFails(deleteDoc(T(as.owner())));
  await assertFails(deleteDoc(T(as.admin())));
  await assertFails(deleteDoc(T(as.guest())));
});

test('the block opens nothing else: other site settings and products stay as before for a customer', async () => {
  await assertFails(setDoc(doc(as.alice(), 'siteSettings', 'wheel'), { enabled: false }));
  await assertFails(setDoc(doc(as.alice(), 'siteSettings', 'offerTimer2'), on(ALICE)));
  await assertFails(updateDoc(doc(as.alice(), 'products', 'p1'), { price: 1 }));
  await assertFails(setDoc(doc(as.guest(), 'siteSettings', 'wheel'), { enabled: false }));
});
