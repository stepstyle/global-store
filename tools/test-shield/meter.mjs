// Firestore READ / WRITE meter for local tests (pure logic, no I/O). The test shield (shield.mjs) feeds it every request
// and response that passes between the app and the LOCAL Firestore emulator; it counts what Firestore would bill:
//   - a document GET = 1 read (also when the document does not exist)
//   - a list / runQuery = 1 read per document returned, at least 1 (an empty result is billed 1)
//   - batchGet = 1 read per requested document (found or missing)
//   - runAggregationQuery (count) = 1 read (up to 1000 index entries)
//   - a listener (WebChannel Listen) = 1 read per document delivered (initial results AND later changes); a target that
//     becomes CURRENT without any document = 1 read
//   - commit / Write channel = 1 write per write in the request
// Assumption kept explicit in the report: no 30-minute listener resume / offline-cache effects (tests are short).

export function createMeter() {
  const m = { reads: 0, writes: 0, byKind: {}, byPath: {}, events: [] };
  const sessions = new Map(); // WebChannel session (SID) -> Map(targetId -> {docs, charged, label})
  const pendingTargets = []; // addTarget sent before the server named the session
  let lastSid = null; // the backchannel names its session (SID); a frame without it belongs to the last one
  const add = (kind, path, reads, writes = 0) => {
    if (!reads && !writes) return;
    m.reads += reads; m.writes += writes;
    m.byKind[kind] = (m.byKind[kind] || 0) + reads + writes;
    const key = collectionOf(path);
    m.byPath[key] = (m.byPath[key] || 0) + reads;
    if (m.events.length < 5000) m.events.push({ kind, path: key, reads, writes });
  };
  const target = (sid, id) => {
    if (!sessions.has(sid)) sessions.set(sid, new Map());
    const s = sessions.get(sid);
    if (!s.has(id)) s.set(id, { docs: 0, charged: false, label: 'listen' });
    return s.get(id);
  };
  return {
    state: () => ({ reads: m.reads, writes: m.writes, byKind: { ...m.byKind }, byCollection: { ...m.byPath } }),
    events: () => m.events.slice(),
    reset() { m.reads = 0; m.writes = 0; m.byKind = {}; m.byPath = {}; m.events = []; sessions.clear(); pendingTargets.length = 0; lastSid = null; },
    /** a finished REST exchange */
    rest(method, url, status, reqBody, resBody) {
      const r = restReads(method, url, status, reqBody, resBody);
      if (r) add(r.kind, r.path, r.reads, r.writes);
      return r;
    },
    /** a WebChannel Listen / Write POST (form body with reqN___data__ JSON) */
    channelRequest(url, body) {
      const sid = new URL(url, 'http://x').searchParams.get('SID');
      for (const msg of channelRequestMessages(body)) {
        if (msg.addTarget && Number.isInteger(msg.addTarget.targetId)) {
          const label = msg.addTarget.documents ? (msg.addTarget.documents.documents || [])[0] : msg.addTarget.query?.structuredQuery?.from?.[0]?.collectionId;
          if (sid) { const t = target(sid, msg.addTarget.targetId); t.label = String(label || 'listen'); }
          else pendingTargets.push({ id: msg.addTarget.targetId, label: String(label || 'listen') });
        }
        if (Array.isArray(msg.writes)) add('write-channel', String(msg.writes[0]?.update?.name || msg.writes[0]?.delete || 'write'), 0, msg.writes.length);
      }
    },
    /** one decoded WebChannel frame payload (the array [[n, [msg]], ...]) from a Listen response */
    channelFrames(url, frames) {
      let sid = new URL(url, 'http://x').searchParams.get('SID') || lastSid;
      for (const f of frames) {
        if (!Array.isArray(f) || !Array.isArray(f[1])) continue;
        const inner = f[1];
        if (inner[0] === 'c' && typeof inner[1] === 'string') {
          sid = inner[1]; lastSid = sid;
          for (const p of pendingTargets.splice(0)) { const t = target(sid, p.id); t.label = p.label; }
          continue;
        }
        for (const msg of inner) {
          if (!msg || typeof msg !== 'object' || !sid) continue;
          if (msg.documentChange && msg.documentChange.document) {
            const ids = msg.documentChange.targetIds || [];
            for (const id of ids) target(sid, id).docs++;
            add('listen-doc', msg.documentChange.document.name || 'doc', 1);
          }
          if (msg.targetChange && msg.targetChange.targetChangeType === 'CURRENT') {
            const s = sessions.get(sid) || new Map();
            const ids = (msg.targetChange.targetIds && msg.targetChange.targetIds.length) ? msg.targetChange.targetIds : [...s.keys()];
            for (const id of ids) {
              const t = target(sid, id);
              if (!t.charged && t.docs === 0) add('listen-empty', t.label, 1);
              t.charged = true;
            }
          }
          if (msg.targetChange && msg.targetChange.targetChangeType === 'REMOVE') {
            for (const id of msg.targetChange.targetIds || []) sessions.get(sid)?.delete(id);
          }
        }
      }
    },
  };
}

/** "projects/p/databases/(default)/documents/products/x" -> "products" (top-level collection, for the summary) */
export function collectionOf(path) {
  const s = String(path || '');
  const m = /\/documents\/([^/?:]+)/.exec(s) || /^([A-Za-z0-9_-]+)$/.exec(s);
  return m ? m[1] : s.slice(0, 40);
}

/** reads / writes of one REST exchange, or null when it is not a billed Firestore data call */
export function restReads(method, url, status, reqBody, resBody) {
  const u = new URL(url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  const i = p.indexOf('/documents');
  if (i < 0) return null;
  const rest = p.slice(i + '/documents'.length); // "", "/products", "/products/x", ":runQuery", "/products/x:runQuery"
  const parse = (t) => { try { return typeof t === 'string' ? JSON.parse(t) : t; } catch { return null; } };
  const op = (/:([A-Za-z]+)$/.exec(rest) || [])[1];
  if (method === 'POST' && op === 'commit') {
    const b = parse(reqBody); return { kind: 'commit', path: p, reads: 0, writes: Array.isArray(b?.writes) ? b.writes.length : 1 };
  }
  if (method === 'POST' && op === 'batchWrite') {
    const b = parse(reqBody); return { kind: 'batchWrite', path: p, reads: 0, writes: Array.isArray(b?.writes) ? b.writes.length : 1 };
  }
  if (status !== 200 && !(status === 404 && method === 'GET')) return null;
  if (method === 'POST' && op === 'runQuery') {
    const b = parse(resBody); const n = Array.isArray(b) ? b.filter((x) => x && x.document).length : 0;
    const from = parse(reqBody)?.structuredQuery?.from?.[0]?.collectionId;
    return { kind: 'runQuery', path: from ? `/documents/${from}` : p, reads: Math.max(1, n) };
  }
  if (method === 'POST' && op === 'runAggregationQuery') return { kind: 'aggregation', path: p, reads: 1 };
  if (method === 'POST' && op === 'batchGet') {
    const b = parse(resBody); const n = Array.isArray(b) ? b.filter((x) => x && (x.found || x.missing)).length : 0;
    const first = parse(reqBody)?.documents?.[0] || p;
    return { kind: 'batchGet', path: first, reads: Math.max(1, n) };
  }
  if (method === 'GET' && !op) {
    const segs = rest.split('/').filter(Boolean);
    if (segs.length % 2 === 0 && segs.length > 0) return { kind: 'get', path: p, reads: 1 };
    if (segs.length % 2 === 1) {
      const b = parse(resBody); const n = Array.isArray(b?.documents) ? b.documents.length : 0;
      return { kind: 'list', path: p, reads: Math.max(1, n) };
    }
  }
  return null;
}

/** the JSON messages inside a WebChannel POST body (form encoded: count=N&ofs=K&req0___data__=<json>&...) */
export function channelRequestMessages(body) {
  const out = [];
  if (typeof body !== 'string' || !body) return out;
  let params;
  try { params = new URLSearchParams(body); } catch { return out; }
  for (const [k, v] of params) {
    if (!/^req\d+___data__$/.test(k)) continue;
    try { out.push(JSON.parse(v)); } catch {}
  }
  return out;
}

/** incremental WebChannel frame decoder: "<length>\n<json>" repeated; length in UTF-16 units of the JSON text */
export function createFrameDecoder(onFrame) {
  let buf = '';
  return (text) => {
    buf += text;
    for (;;) {
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const head = buf.slice(0, nl).trim();
      if (!/^\d+$/.test(head)) { buf = ''; return; } // not a framed stream (e.g. plain JSON): ignore
      const len = Number(head);
      if (buf.length < nl + 1 + len) return;
      const body = buf.slice(nl + 1, nl + 1 + len);
      buf = buf.slice(nl + 1 + len);
      try { onFrame(JSON.parse(body)); } catch {}
    }
  };
}
