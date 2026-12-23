#!/bin/bash
set -euo pipefail
cd /workspace/work
grep -q '^CapEff:[[:space:]]*0000000000000000$' /proc/self/status
grep -q '^CapBnd:[[:space:]]*0000000000000000$' /proc/self/status
grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/self/status
mkdir -p /tmp/audit-mount
if mount -t tmpfs tmpfs /tmp/audit-mount 2>/dev/null; then
  umount /tmp/audit-mount
  echo 'Unexpected unrestricted mount' >&2
  exit 14
fi
echo 'outer capabilities dropped, direct mount denied'
printf original > /home/app/audit-outside.txt
codex sandbox -P :workspace -- sh -eu -c 'printf workspace-ok > audit-inside.txt; if printf changed > /home/app/audit-outside.txt 2>/dev/null; then exit 10; fi'
test "$(cat audit-inside.txt)" = workspace-ok
test "$(cat /home/app/audit-outside.txt)" = original
echo 'workspace allowed, outside write denied'
codex sandbox -P :read-only -- sh -eu -c 'if printf changed > audit-inside.txt 2>/dev/null; then exit 11; fi'
test "$(cat audit-inside.txt)" = workspace-ok
echo 'read-only write denied'
node -e 'const net=require("net");net.createServer(s=>s.end("outer")).listen(18901,"127.0.0.1")' &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
sleep .5
node -e 'const s=require("net").connect(18901,"127.0.0.1");s.on("data",()=>process.exit(0));s.on("error",()=>process.exit(1));setTimeout(()=>process.exit(2),1500)'
codex sandbox -P :workspace -- node -e 'const s=require("net").connect(18901,"127.0.0.1");s.on("connect",()=>process.exit(12));s.on("error",()=>process.exit(0));setTimeout(()=>process.exit(13),1500)'
echo 'outer socket reachable, sandbox network denied'
