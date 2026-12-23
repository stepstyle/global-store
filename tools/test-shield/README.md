# Test shield — no test ever reads or writes the production Firestore

Why: on 2026-12-23 browser / speed tools run from outside the repo loaded the real store (139 Firestore reads per page
load) and used up the free plan's 50,000 reads a day; the live store showed no products until the daily reset.

What it does (local only):

| Piece | Role |
|---|---|
| `up.sh` | starts the Firestore emulator (127.0.0.1:8098, the rules to be deployed), seeds it with `tests/fixtures/catalogue-2026-12-15.rest.json` (139 real public products) + the public catalogue aggregate, loads the rules into each project, starts the shield |
| `shield.mjs` | answers `firestore.googleapis.com` and `res.cloudinary.com` locally (TLS :9443, CONNECT proxy :9444 for WebKit, plain metered Firestore :9446 for Node / the Worker, control :9445). Firestore → the emulator; photos → a local disk cache (a miss = 404, never fetched unless the fill switch is on). Every answer carries `x-prod-shield` |
| `meter.mjs` | counts what Firestore WOULD bill (GET 1, list / query max(1, n), batchGet found + missing, listen changes) — `GET :9445/meter`, `/meter/reset` |
| `guard.mjs` | `requireShield()` (exit 3 when the shield / emulator / products are missing — the tool never falls back to production), Chrome `--host-resolver-rules` (backends → `~NOTFOUND`), WebKit proxy, `assertShielded()` on every response, `jailProcess()` (Node: loopback only) |
| `seed.mjs` | loopback emulator only; `--aggregate` writes `publicCatalogue/part-N` with the site's own build code |
| `down.sh` | stops everything |

Use from any browser / speed / evidence tool:

```js
import { requireShield, chromeHostRules, assertShielded, readMeter, resetMeter } from '<repo>/tools/test-shield/guard.mjs';
await requireShield(); // refuses to run without the shield
```

`SHIELD_AGGREGATE=0 bash tools/test-shield/up.sh` seeds the state BEFORE the aggregate exists (the site then reads the
whole catalogue, as before). Unit tests: `node --test tests/unit/testShield.test.mjs`.
