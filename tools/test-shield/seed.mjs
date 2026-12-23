// Seed the LOCAL Firestore emulator with production-like data (the public catalogue fixture) — never a cloud project.
//   node tools/test-shield/seed.mjs --emulator 127.0.0.1:8098 [--project antastore1-82b50] [--fixture tests/fixtures/catalogue-2026-12-15.rest.json] [--aggregate]
// --aggregate: also writes the PUBLIC CATALOGUE AGGREGATE (publicCatalogue/part-N) with the site's own build code
// (src/services/catalogueAggregate.ts) and a server-time builtAt — what the dashboard writes after a product save.
// The production build of the site reads project "antastore1-82b50"; behind the test shield that name only ever
// reaches the emulator, which keeps its data apart per project id. A demo-* project serves emulator builds.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FIXTURE = join(HERE, '..', '..', 'tests', 'fixtures', 'catalogue-2026-12-15.rest.json');

/** a plain JS value -> Firestore REST value */
export function encodeValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: v.length ? { values: v.map(encodeValue) } : {} };
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encodeValue(x)])) } };
  return { stringValue: String(v) };
}

/** fixture -> [{id, fields}] (REST fixture as is; a plain {products:[...]} snapshot encoded) */
export function fixtureDocs(json) {
  const list = Array.isArray(json?.products) ? json.products : [];
  return list.map((p) => (p && p.fields && typeof p.id === 'string')
    ? { id: p.id, fields: p.fields }
    : { id: String(p.id), fields: encodeValue(p).mapValue.fields });
}

export async function seed({ emulator, project = 'antastore1-82b50', fixture = DEFAULT_FIXTURE, collection = 'products', extraDocs = [], aggregate = false }) {
  if (!/^127\.0\.0\.1:\d{2,5}$/.test(String(emulator))) throw new Error('seed: --emulator must be 127.0.0.1:<port> — never a cloud Firestore');
  const docs = fixtureDocs(JSON.parse(readFileSync(fixture, 'utf8')));
  const base = `http://${emulator}/v1/projects/${project}/databases/(default)/documents`;
  // fresh state: the emulator's own "delete everything" for this project (never exists in the cloud API)
  await fetch(`http://${emulator}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
  const writes = [
    ...docs.map((d) => ({ update: { name: `projects/${project}/databases/(default)/documents/${collection}/${d.id}`, fields: d.fields } })),
    ...extraDocs.map((d) => ({ update: { name: `projects/${project}/databases/(default)/documents/${d.path}`, fields: encodeValue(d.data).mapValue.fields } })),
  ];
  for (let i = 0; i < writes.length; i += 200) {
    const r = await fetch(`${base}:commit`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ writes: writes.slice(i, i + 200) }) });
    if (!r.ok) throw new Error(`seed: commit failed ${r.status} ${await r.text()}`);
  }
  let parts = 0;
  if (aggregate) parts = await seedAggregate({ emulator, project, docs });
  return { project, products: docs.length, extra: extraDocs.length, parts };
}

/** publicCatalogue/part-N from the seeded products, built by the site's own code; builtAt = the emulator's REQUEST_TIME */
export async function seedAggregate({ emulator, project, docs }) {
  if (!/^127\.0\.0\.1:\d{2,5}$/.test(String(emulator))) throw new Error('seed: emulator only');
  const A = await import('../../src/services/catalogueAggregate.ts');
  const { decodePlainFields } = await import('../../src/services/productEarly.ts');
  const products = docs.map((d) => ({ ...decodePlainFields(d.fields), id: d.id }));
  const built = A.buildCatalogueParts(products, A.newCatalogueVersion());
  if (!built) throw new Error('seed: the aggregate could not be built from this fixture');
  const root = `projects/${project}/databases/(default)/documents`;
  const writes = built.map((p) => ({
    update: { name: `${root}/${A.CATALOGUE_COLLECTION}/part-${p.part}`, fields: encodeValue(A.toStoredPart(p)).mapValue.fields },
    updateTransforms: [{ fieldPath: 'builtAt', setToServerValue: 'REQUEST_TIME' }],
  }));
  const r = await fetch(`http://${emulator}/v1/${root}:commit`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ writes }) });
  if (!r.ok) throw new Error(`seed: aggregate commit failed ${r.status} ${await r.text()}`);
  return built.length;
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('tools/test-shield/seed.mjs')) {
  const a = process.argv.slice(2); const get = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; };
  seed({ emulator: get('--emulator', ''), project: get('--project', 'antastore1-82b50'), fixture: get('--fixture', DEFAULT_FIXTURE), aggregate: a.includes('--aggregate') })
    .then((r) => console.log(`[seed] ${r.products} products${r.parts ? ` + aggregate (${r.parts} part)` : ''} -> emulator project ${r.project}`))
    .catch((e) => { console.error(String(e.message || e)); process.exit(3); });
}
