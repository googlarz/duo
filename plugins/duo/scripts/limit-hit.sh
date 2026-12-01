#!/usr/bin/env bash
# StopFailure(rate_limit) hook: records that a usage limit was hit in ~/.claude/duo-limit-hit.json.
# Never fails: always exits 0.
input=$(cat 2>/dev/null) || input=""
out="${HOME}/.claude/duo-limit-hit.json"
now=$(date +%s)
{
  if command -v jq >/dev/null 2>&1; then
    json=$(printf '%s' "$input" | jq -nc --argjson now "$now" '
      (try input catch null) as $d
      | (if ($d | type) == "object" then $d.session_id else null end) as $s
      | {at: $now, session_id: (if ($s | type) == "string" then $s else "" end)}' 2>/dev/null) \
      || json=""
    [ -n "$json" ] || json=$(printf '{"at":%s,"session_id":""}' "$now")
  elif command -v python3 >/dev/null 2>&1; then
    json=$(printf '%s' "$input" | python3 -c '
import json, sys
try:
    d = json.JSONDecoder().raw_decode(sys.stdin.read().lstrip())[0]
except Exception:
    d = None
s = d.get("session_id") if isinstance(d, dict) else None
print(json.dumps({"at": int(sys.argv[1]), "session_id": s if isinstance(s, str) else ""}, separators=(",", ":")))' "$now" 2>/dev/null)
    [ -n "$json" ] || json=$(printf '{"at":%s,"session_id":""}' "$now")
  else
    json=$(printf '{"at":%s,"session_id":""}' "$now")
  fi
  if [ -n "$json" ]; then
    mkdir -p "$(dirname "$out")"
    tmp=$(mktemp "${out}.XXXXXX") && printf '%s\n' "$json" >"$tmp" && mv -f "$tmp" "$out" || rm -f "$tmp"
  fi
} >/dev/null 2>&1
exit 0
