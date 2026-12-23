#!/usr/bin/env bash
# Start the LOCAL test backend for browser / speed / WebKit tools: Firestore emulator (127.0.0.1:8098, the rules to be
# deployed) -> seeded with the public catalogue fixture -> the test shield (tools/test-shield/shield.mjs).
# firebase-tools runs inside the e2e network jail (no internet for its Node process). Stop: tools/test-shield/down.sh
#   SHIELD_LISTEN=127.0.0.1,172.20.160.1 bash tools/test-shield/up.sh      (add the WSL-facing address for Linux Chrome)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
LOG="${SHIELD_LOG_DIR:-${TMPDIR:-/tmp}/test-shield}"; mkdir -p "$LOG"
JAIL="$ROOT/workers/order-worker/test/local-e2e/net-jail.cjs"
# emulator config generated here (firebase-tools wants the rules inside its project folder): the rules to be deployed
CFG="$LOG/fbcfg"; mkdir -p "$CFG"; cp "$ROOT/firebase/firestore.rules.offer-timer" "$CFG/firestore.rules"
cat > "$CFG/firebase.json" <<'JSON'
{
  "firestore": { "rules": "firestore.rules" },
  "emulators": {
    "singleProjectMode": false,
    "firestore": { "host": "127.0.0.1", "port": 8098, "websocketPort": 9179 },
    "hub": { "host": "127.0.0.1", "port": 9176 },
    "logging": { "host": "127.0.0.1", "port": 9177 },
    "ui": { "enabled": false }
  }
}
JSON
if ! curl -s -m 2 http://127.0.0.1:8098/ > /dev/null; then
  (cd "$CFG" && NODE_OPTIONS="--require=$JAIL" E2E_JAIL_LOG="$LOG/jail.log" firebase emulators:start --only firestore --project demo-test-shield --config firebase.json < /dev/null > "$LOG/emulator.log" 2>&1 &)
  for i in $(seq 1 90); do curl -s -m 2 http://127.0.0.1:8098/ > /dev/null && break; sleep 1; done
fi
curl -s -m 2 http://127.0.0.1:8098/ > /dev/null || { echo "[test-shield] emulator did not start (see $LOG/emulator.log)"; exit 3; }
# the public catalogue aggregate too (what the dashboard writes after deploy); SHIELD_AGGREGATE=0 = the state before it
AGG=$([ "${SHIELD_AGGREGATE:-1}" = "0" ] || echo --aggregate)
node "$HERE/seed.mjs" --emulator 127.0.0.1:8098 --project antastore1-82b50 $AGG
node "$HERE/seed.mjs" --emulator 127.0.0.1:8098 --project demo-dairsharaf-dev $AGG
# the rules to be deployed, loaded into EACH project explicitly (the emulator's file watch only updates its own project)
for P in antastore1-82b50 demo-dairsharaf-dev; do
  node -e "fetch('http://127.0.0.1:8098/emulator/v1/projects/'+process.argv[1]+':securityRules',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({rules:{files:[{name:'firestore.rules',content:require('fs').readFileSync(process.argv[2],'utf8')}]}})}).then(r=>{if(!r.ok)process.exit(3)})" "$P" "$CFG/firestore.rules" || { echo "[test-shield] rules not loaded for $P"; exit 3; }
done
if ! curl -s -m 2 http://127.0.0.1:9445/health > /dev/null; then
  (node "$HERE/shield.mjs" --emulator 127.0.0.1:8098 --listen "${SHIELD_LISTEN:-127.0.0.1}" > "$LOG/shield.log" 2>&1 &)
  for i in $(seq 1 30); do curl -s -m 2 http://127.0.0.1:9445/health > /dev/null && break; sleep 0.5; done
fi
curl -s http://127.0.0.1:9445/health; echo
