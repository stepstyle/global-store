#!/usr/bin/env bash
# Stop the test shield and its emulator (ports 9443-9446, 8098, 9176, 9177 9179). Windows (Git Bash) and Linux.
for port in 9443 9444 9445 9446 8098 9176 9177 9179; do
  if command -v netstat > /dev/null && netstat -ano 2>/dev/null | grep -qE "LISTENING|LISTEN"; then
    for pid in $(netstat -ano | grep -E "[:.]$port .*LISTEN" | awk '{print $NF}' | sort -u); do taskkill //PID "$pid" //F > /dev/null 2>&1 || kill "$pid" 2>/dev/null || true; done
  fi
done
echo "[test-shield] stopped"
