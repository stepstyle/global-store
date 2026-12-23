// publicCatalogue/{part} under firebase/firestore.rules.offer-timer — EMULATOR ONLY (demo- project).
//   firebase emulators:exec --only firestore --project demo-dairsharaf-rules --config firebase.json "node --test public-catalogue.test.mjs"
// What must hold (src/services/catalogueAggregate.ts):
//   - everyone (guest included) can READ and LIST the aggregate (one read per part instead of one per product)
//   - only an admin writes it; a customer or a guest never can (they could otherwise show any price to everyone)
//   - exactly the 7 known fields, schema 1, json a string, builtAt == the SERVER time of the write
//   - part ids are part-0 … part-99 only
//   - visitors can still run the delta query products where catUpdatedAtMs > x
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, collection, getDoc, getDocs, setDoc, deleteDoc, query, where, serverTimestamp, Timestamp } from 'firebase/firestore';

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
const P = (db, id = 'part-0') => doc(db, 'publicCatalogue', id);
const part = (extra = {}) => ({ schema: 1, version: 'vtest-abcdef', part: 0, parts: 1, count: 1, json: '[{"id":"p1","price":4}]', builtAt: serverTimestamp(), ...extra });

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
    await setDoc(doc(db, 'products', 'p1'), { name: 'x', price: 4, catUpdatedAtMs: 1000 });
    await setDoc(doc(db, 'products', 'p2'), { name: 'y', price: 5, catUpdatedAtMs: 5000 });
    await setDoc(P(db), { ...part(), builtAt: Timestamp.fromDate(new Date('2026-12-23T00:00:00Z')) });
  });
});

test('read: guest, customer and admin can get and list the aggregate', async () => {
  for (const who of ['guest', 'alice', 'admin']) {
    await assertSucceeds(getDoc(P(as[who]())));
    await assertSucceeds(getDocs(collection(as[who](), 'publicCatalogue')));
  }
});

test('read: a guest can run the "changed since" delta query on products', async () => {
  const snap = await assertSucceeds(getDocs(query(collection(as.guest(), 'products'), where('catUpdatedAtMs', '>', 2000))));
  if (snap.size !== 1 || snap.docs[0].id !== 'p2') throw new Error(`delta query returned ${snap.size}`);
});

test('write: owner and admin can write a valid part with the server time', async () => {
  await assertSucceeds(setDoc(P(as.owner()), part()));
  await assertSucceeds(setDoc(P(as.admin(), 'part-1'), part({ part: 1, parts: 2 })));
  await assertSucceeds(deleteDoc(P(as.admin(), 'part-1')));
});

test('write: a customer and a guest can never write or delete it', async () => {
  await assertFails(setDoc(P(as.alice()), part()));
  await assertFails(setDoc(P(as.guest()), part()));
  await assertFails(setDoc(P(as.alice(), 'part-5'), part({ part: 5 })));
  await assertFails(deleteDoc(P(as.alice())));
  await assertFails(deleteDoc(P(as.guest())));
});

test('write: an admin cannot pick its own builtAt, add fields, use another id or a wrong shape', async () => {
  await assertFails(setDoc(P(as.admin()), part({ builtAt: Timestamp.fromDate(new Date('2030-01-01T00:00:00Z')) })));
  await assertFails(setDoc(P(as.admin()), part({ extra: 1 })));
  await assertFails(setDoc(P(as.admin()), part({ schema: 2 })));
  await assertFails(setDoc(P(as.admin()), part({ json: [{ id: 'p1' }] })));
  await assertFails(setDoc(P(as.admin()), part({ part: '0' })));
  await assertFails(setDoc(P(as.admin(), 'anything'), part()));
  await assertFails(setDoc(P(as.admin(), 'part-100'), part()));
});

test('the block opens nothing else: other collections keep their rules', async () => {
  await assertFails(setDoc(doc(as.alice(), 'products', 'p1'), { name: 'hack', price: 0 }));
  await assertFails(setDoc(doc(as.guest(), 'publicCatalogueX', 'part-0'), part()));
});
