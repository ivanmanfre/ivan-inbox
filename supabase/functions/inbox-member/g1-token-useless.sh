#!/usr/bin/env bash
# G1: a member token is useless everywhere but the member gateway.
# Mints a fresh random opaque token in the gateway's format (32 random bytes, base64url, no padding) and sends it
# as `Authorization: Bearer` with the project's public anon apikey to legacy surfaces. Every call must answer
# 401/403 with zero rows. These are denied reads/calls: they change nothing.
# Reads VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY from the repo's .env.local (never printed).
# Prints "G1 PASS 0 rows, all 401/403" or the failing line, and exits non-zero on the first unexpected answer.
set -uo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
env_file="${G1_ENV_FILE:-$root/.env.local}"
url=$(grep -E '^VITE_SUPABASE_URL=' "$env_file" | head -1 | cut -d= -f2- | tr -d '"'"'"' \r')
anon=$(grep -E '^VITE_SUPABASE_ANON_KEY=' "$env_file" | head -1 | cut -d= -f2- | tr -d '"'"'"' \r')
if [ -z "$url" ] || [ -z "$anon" ]; then echo "G1 FAIL missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY"; exit 2; fi
url="${url%/}"

token=$(openssl rand 32 | base64 | tr '+/' '-_' | tr -d '=\n')
if ! [[ "$token" =~ ^[A-Za-z0-9_-]{43}$ ]]; then echo "G1 FAIL could not mint a token"; exit 2; fi
rand_uuid=$(uuidgen | tr 'A-Z' 'a-z')
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

# probe <label> <method> <path> [json-body]
probe() {
  local label="$1" method="$2" path="$3" body="${4:-}"
  local args=(-s -o "$tmp" -w '%{http_code}' --max-time 30 -X "$method" "$url$path"
              -H "apikey: $anon" -H "Authorization: Bearer $token" -H 'Content-Type: application/json')
  [ -n "$body" ] && args+=(--data "$body")
  local code
  code=$(curl "${args[@]}")
  local rows
  rows=$(python3 -c 'import json,sys
try: v=json.load(open(sys.argv[1]))
except Exception: v=None
print(len(v) if isinstance(v,list) else 0)' "$tmp")
  if [[ "$code" != "401" && "$code" != "403" ]] || [ "$rows" != "0" ]; then
    echo "G1 FAIL $label -> HTTP $code rows=$rows body=$(head -c 500 "$tmp")"
    exit 1
  fi
  echo "ok   $label -> HTTP $code rows=0 body=$(head -c 160 "$tmp" | tr '\n' ' ')"
}

probe "rest outreach_messages select" GET  "/rest/v1/outreach_messages?select=id&limit=1"
probe "rpc anna_lane_status"          POST "/rest/v1/rpc/anna_lane_status" '{}'
probe "rpc anna_approve_reply"        POST "/rest/v1/rpc/anna_approve_reply" "{\"p_message_id\":\"$rand_uuid\",\"p_text\":\"\"}"
probe "rpc operator_outreach_seats"   POST "/rest/v1/rpc/operator_outreach_seats" '{}'
probe "fn inbox-claude"               POST "/functions/v1/inbox-claude" '{}'

echo "G1 PASS 0 rows, all 401/403"
