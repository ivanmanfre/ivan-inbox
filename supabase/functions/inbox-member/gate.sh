#!/usr/bin/env bash
# G2 gate for the member gateway: runs the Deno tests and counts the negative cases.
# Prints "G2 PASS routes=<n> negative=<m>" and exits 0 only when every test passed, every route of the
# contract has its four NEG cases, and the route count matches handler.ts ROUTES. Exits non-zero otherwise.
# The tests need no network and no permissions: they run against an injected data layer (fake_data.ts).
# It also checks that index.ts never pulls in dev_server.ts or fake_data.ts (deno info may fetch npm metadata).
set -uo pipefail
cd "$(dirname "$0")"

out=$(NO_COLOR=1 deno test --no-prompt gateway_test.ts 2>&1)
rc=$?
printf '%s\n' "$out" | grep -E '^(ok|FAILED) \|' || true
if [ $rc -ne 0 ] || printf '%s\n' "$out" | grep -qE '\.\.\. FAILED'; then
  printf '%s\n' "$out" | grep -E '\.\.\. FAILED|assertion failed' | head -40
  echo "G2 FAIL tests failed"
  exit 1
fi

expected=$(NO_COLOR=1 deno eval 'import { ROUTES } from "./handler.ts"; console.log(ROUTES.length)')
neg_lines=$(printf '%s\n' "$out" | grep -E '^NEG route=[a-z-]+ case=[a-z_]+ \.\.\. ok')
negative=$(printf '%s\n' "$neg_lines" | grep -c . || true)
routes=$(printf '%s\n' "$neg_lines" | grep -oE '^NEG route=[a-z-]+' | sort -u | grep -c . || true)

short=$(printf '%s\n' "$neg_lines" | grep -oE '^NEG route=[a-z-]+' | sort | uniq -c | awk '$1 != 4 {print $2}')
if [ "$routes" != "$expected" ] || [ "$negative" != "$((expected * 4))" ] || [ -n "$short" ]; then
  echo "G2 FAIL routes=$routes (expected $expected) negative=$negative (expected $((expected * 4))) ${short:+short: $short}"
  exit 1
fi
# The local dev server and the in-memory data layer must never be in the deployed function's import graph.
graph=$(DENO_NO_PACKAGE_JSON=1 deno info --node-modules-dir=none --json index.ts 2>/dev/null)
if [ -z "$graph" ] || ! printf '%s' "$graph" | grep -q 'inbox-member/handler.ts'; then
  echo "G2 FAIL could not read the index.ts import graph"
  exit 1
fi
if printf '%s' "$graph" | grep -qE 'inbox-member/(dev_server|fake_data)\.ts'; then
  echo "G2 FAIL index.ts imports dev_server.ts or fake_data.ts"
  exit 1
fi
echo "G2 PASS routes=$routes negative=$negative dev_server_isolated=yes"
