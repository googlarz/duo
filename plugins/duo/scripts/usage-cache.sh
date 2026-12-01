#!/usr/bin/env bash
# duo-helper-version: 2
# Statusline helper: caches subscription rate-limit usage to ~/.claude/duo-usage.json.
# Usage: usage-cache.sh ['next statusline command' | cmd arg ...]   (reads Claude Code statusline JSON on stdin)
# One argument is run through bash -c (pipes, quotes, VAR=1 prefix keep working); several are exec'd as argv.
# Caching never fails the statusline; with a chained command, its stdout, stderr and exit status pass through.
input=$(cat 2>/dev/null) || input=""
out="${HOME}/.claude/duo-usage.json"
now=$(date +%s)
text=""

# Both parsers read only the first JSON document and keep only finite numbers.
extract() {
  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$input" | jq -nc --argjson now "$now" '
      def finite: type == "number" and . >= -1.7976931348623157e308 and . <= 1.7976931348623157e308;
      (input | .rate_limits // {}) as $r
      | [ "five_hour", "seven_day" ] as $k
      | reduce $k[] as $w ({};
          if ($r[$w] | type) == "object" and ($r[$w].used_percentage | finite)
          then .[$w] = ({used_percentage: $r[$w].used_percentage}
                        + ($r[$w].resets_at as $t
                           | if ($t | finite) or ($t | type) == "string" then {resets_at: $t} else {} end))
          else . end)
      | if length > 0 then {updated_at: $now} + . else empty end' 2>/dev/null
  elif command -v python3 >/dev/null 2>&1; then
    printf '%s' "$input" | python3 -c '
import json, sys, time
def finite(v):
    m = sys.float_info.max
    return type(v) in (int, float) and -m <= v <= m
try:
    d = json.JSONDecoder().raw_decode(sys.stdin.read().lstrip())[0]
    r = (d or {}).get("rate_limits") or {}
    o = {}
    for w in ("five_hour", "seven_day"):
        v = r.get(w)
        if isinstance(v, dict) and finite(v.get("used_percentage")):
            o[w] = {"used_percentage": v["used_percentage"]}
            t = v.get("resets_at")
            if finite(t) or isinstance(t, str):
                o[w]["resets_at"] = t
    if o:
        o = dict(updated_at=int(time.time()), **o)
        print(json.dumps(o, separators=(",", ":")))
except Exception:
    pass' 2>/dev/null
  fi
}

# remove the temp file if killed while writing
tmp=""
trap '[ -n "$tmp" ] && rm -f "$tmp" 2>/dev/null' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

{
  json=$(extract)
  if [ -n "$json" ]; then
    mkdir -p "$(dirname "$out")" 2>/dev/null
    tmp=$(mktemp "${out}.XXXXXX" 2>/dev/null) &&
      printf '%s\n' "$json" >"$tmp" && mv -f "$tmp" "$out" || rm -f "$tmp" 2>/dev/null
    if command -v jq >/dev/null 2>&1; then
      text=$(printf '%s' "$json" | jq -r '[ (if .five_hour then "5h \(.five_hour.used_percentage | floor)%" else empty end),
        (if .seven_day then "7d \(.seven_day.used_percentage | floor)%" else empty end) ] | join(" · ")' 2>/dev/null)
    else
      text=$(printf '%s' "$json" | python3 -c '
import json, math, sys
o = json.load(sys.stdin)
print(" · ".join("%s %d%%" % (l, math.floor(o[k]["used_percentage"])) for k, l in (("five_hour","5h"),("seven_day","7d")) if k in o))' 2>/dev/null)
    fi
  fi
} 2>/dev/null
# back to default signal handling, so a chained command can be interrupted as before
trap - EXIT HUP INT TERM

if [ "$#" -eq 1 ] && [ -x "$1" ] && [ -f "$1" ]; then
  printf '%s' "$input" | "$1"
  exit $?
elif [ "$#" -eq 1 ]; then
  printf '%s' "$input" | bash -c "$1"
  exit $?
elif [ "$#" -gt 1 ]; then
  printf '%s' "$input" | "$@"
  exit $?
else
  [ -n "$text" ] && printf '%s\n' "$text"
fi
exit 0
