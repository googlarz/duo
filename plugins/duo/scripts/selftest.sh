#!/usr/bin/env bash
# Offline selftest for the usage helpers. Uses a throwaway HOME; touches nothing real.
set -u
here=$(cd "$(dirname "$0")" && pwd)
H=$(mktemp -d); trap 'rm -rf "$H"' EXIT
mkdir -p "$H/.claude"
fail=0
ok()  { printf 'ok   %s\n' "$1"; }
bad() { printf 'FAIL %s\n' "$1"; fail=1; }
chk() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

in='{"rate_limits":{"five_hour":{"used_percentage":42.7,"resets_at":2000000000},"seven_day":{"used_percentage":18}}}'
out=$(printf '%s' "$in" | HOME=$H "$here/usage-cache.sh"); rc=$?
chk "usage-cache exits 0"            '[ $rc -eq 0 ]'
chk "usage-cache prints 5h/7d"       '[ "$out" = "5h 42% · 7d 18%" ]'
chk "usage file written"             '[ -s "$H/.claude/duo-usage.json" ]'
chk "usage file has five_hour"       'grep -q "\"five_hour\"" "$H/.claude/duo-usage.json"'
chk "usage file has updated_at"      'grep -q "updated_at" "$H/.claude/duo-usage.json"'

rm -f "$H/.claude/duo-usage.json"
printf '%s' '{}' | HOME=$H "$here/usage-cache.sh" >/dev/null; rc=$?
chk "no rate_limits: exits 0"        '[ $rc -eq 0 ]'
chk "no rate_limits: no file"        '[ ! -e "$H/.claude/duo-usage.json" ]'

printf '%s' 'not json' | HOME=$H "$here/usage-cache.sh" >/dev/null; rc=$?
chk "garbage input: exits 0"         '[ $rc -eq 0 ]'

chain=$(printf '%s' "$in" | HOME=$H "$here/usage-cache.sh" cat)
chk "chaining forwards stdin"        '[ "$chain" = "$in" ]'
mkdir -p "$H/my scripts"; printf '#!/bin/sh\ncat\n' >"$H/my scripts/sl.sh"; chmod +x "$H/my scripts/sl.sh"
chain=$(printf '%s' "$in" | HOME=$H "$here/usage-cache.sh" "$H/my scripts/sl.sh")
chk "chain: executable path with space" '[ "$chain" = "$in" ]'
if command -v jq >/dev/null 2>&1; then
  chain=$(printf '%s' '{"model":{"display_name":"Opus"}}' | HOME=$H "$here/usage-cache.sh" 'FOO=1 jq -r ".model.display_name" | head -c 40')
  chk "chain: quoted env+pipe form"    '[ "$chain" = "Opus" ]'
else
  echo "skip chain: quoted env+pipe form (no jq)"
fi
err=$(printf '%s' "$in" | HOME=$H "$here/usage-cache.sh" no-such-cmd-xyz 2>&1 >/dev/null); rc=$?
chk "chain: missing command is 127"  '[ $rc -eq 127 ]'
chk "chain: missing command error shown" '[ -n "$err" ]'

printf '%s' '{"session_id":"abc"}' | HOME=$H "$here/limit-hit.sh"; rc=$?
chk "limit-hit exits 0"              '[ $rc -eq 0 ]'
chk "limit marker has session_id"    'grep -q "abc" "$H/.claude/duo-limit-hit.json"'
chk "limit marker has at"            'grep -q "\"at\"" "$H/.claude/duo-limit-hit.json"'

printf '%s' 'garbage' | HOME=$H "$here/limit-hit.sh"; rc=$?
chk "limit-hit garbage: exits 0"     '[ $rc -eq 0 ]'
# the oldest shipped helpers have no version line; this stub stands in for "older shipped copy"
R=$(mktemp -d); mkdir "$R/scripts"; cp "$here/usage-cache.sh" "$R/scripts/"
sed 's/^# duo-helper-version: .*/# duo-helper-version: 1/' "$here/usage-cache.sh" >"$H/.claude/duo-usage-cache.sh"
sum=$(cksum <"$H/.claude/duo-usage-cache.sh" | awk '{print $1, $2}')
sed "s/\"283769686 2480\") ;;/&\n    \"$sum\") ;;/" "$here/refresh-helper.sh" >"$R/scripts/refresh-helper.sh"
CLAUDE_PLUGIN_ROOT="$here/.." HOME=$H bash "$R/scripts/refresh-helper.sh"; rc=$?
chk "refresh-helper exits 0"         '[ $rc -eq 0 ]'
chk "refresh-helper updates copy"    'cmp -s "$here/usage-cache.sh" "$H/.claude/duo-usage-cache.sh"'
rm -f "$H/.claude/duo-usage-cache.sh"
CLAUDE_PLUGIN_ROOT="$here/.." HOME=$H "$here/refresh-helper.sh"
chk "refresh-helper skips without setup" '[ ! -e "$H/.claude/duo-usage-cache.sh" ]'

# --- refresh-helper never overwrites what it must keep
d="$H/.claude/duo-usage-cache.sh"
refresh() { CLAUDE_PLUGIN_ROOT="$here/.." HOME=$H "$here/refresh-helper.sh"; }
printf 'my own edit\n' >"$d"; note=$(refresh)
chk "refresh keeps edited copy"      '[ "$(cat "$d")" = "my own edit" ]'
chk "refresh prints one notice"      '[ "$(printf "%s\n" "$note" | grep -c "duo: kept")" -eq 1 ]'
{ cat "$here/usage-cache.sh"; echo "# mine"; } >"$d"; cp "$d" "$H/want"; refresh >/dev/null
chk "refresh keeps edited current"   'cmp -s "$d" "$H/want"'
sed 's/^# duo-helper-version: .*/# duo-helper-version: 999/' "$here/usage-cache.sh" >"$d"; cp "$d" "$H/want"; note=$(refresh)
chk "refresh does not downgrade"     'cmp -s "$d" "$H/want" && [ -z "$note" ]'
rm -f "$d"; printf 'target\n' >"$H/target"; ln -s "$H/target" "$d"; note=$(refresh)
chk "refresh keeps symlink"          '[ -L "$d" ] && [ "$(cat "$H/target")" = "target" ] && [ -n "$note" ]'
rm -f "$d"; ln -s "$H/nowhere" "$d"; refresh >/dev/null
chk "refresh keeps dangling symlink" '[ -L "$d" ] && [ ! -e "$H/nowhere" ]'
rm -f "$d"; cp "$here/usage-cache.sh" "$d"; note=$(refresh)
chk "refresh silent when current"    '[ -z "$note" ]'
rm -f "$d"
sum=$(cksum <"$here/usage-cache.sh" | awk '{print $1, $2}')
chk "current helper listed as shipped (add: $sum)" 'grep -qF "\"$sum\")" "$here/refresh-helper.sh"'
chk "helper has a version line"      'grep -Eq "^# duo-helper-version: [0-9]+$" "$here/usage-cache.sh"'
top=$(cd "$here/../../.." && pwd)
if git -C "$top" cat-file -e '9a78407^{commit}' 2>/dev/null; then
  for c in 9a78407 66d5be4 7065d96; do
    git -C "$top" show "$c:plugins/duo/scripts/usage-cache.sh" >"$d"; refresh >/dev/null
    chk "refresh upgrades shipped $c"  'cmp -s "$d" "$here/usage-cache.sh"'
  done
  rm -f "$d"
else
  echo "skip refresh upgrades of shipped copies (no git history)"
fi
out=$("$here/plan-reminder.sh"); rc=$?
chk "plan-reminder exits 0"          '[ $rc -eq 0 ]'
chk "plan-reminder is valid json"    'printf "%s" "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d[\"hookSpecificOutput\"][\"hookEventName\"]==\"SessionStart\""'
chk "plan-reminder names the tool"   'printf "%s" "$out" | grep -q "mcp__duo-progress__progress"'

# --- chained command: one argument runs through bash -c
chain=$(printf '%s' "$in" | HOME=$H "$here/usage-cache.sh" 'cat | head -c 5')
chk "chain with a pipe"              '[ "$chain" = "${in:0:5}" ]'
chain=$(printf '%s' "$in" | HOME=$H "$here/usage-cache.sh" 'V=hello; X=1 sh -c "printf %s \$X-$V"')
chk "chain with VAR=1 prefix"        '[ "$chain" = "1-hello" ]'
printf '%s' "$in" | HOME=$H "$here/usage-cache.sh" 'cat >/dev/null; exit 7' >/dev/null; rc=$?
chk "chain forwards exit status"     '[ $rc -eq 7 ]'
err=$(printf '%s' "$in" | HOME=$H "$here/usage-cache.sh" 'cat >/dev/null; echo oops >&2' 2>&1 >/dev/null)
chk "chain keeps stderr"             '[ "$err" = "oops" ]'

# --- missing five_hour window
rm -f "$H/.claude/duo-usage.json"
out=$(printf '%s' '{"rate_limits":{"seven_day":{"used_percentage":18}}}' | HOME=$H "$here/usage-cache.sh")
chk "no five_hour: prints 7d only"   '[ "$out" = "7d 18%" ]'
chk "no five_hour: file lacks it"    '! grep -q five_hour "$H/.claude/duo-usage.json"'

# --- limit marker "at" is numeric
printf '%s' '{"session_id":"abc"}' | HOME=$H "$here/limit-hit.sh"
chk "limit marker at is numeric"     'grep -Eq "\"at\": *[0-9]+" "$H/.claude/duo-limit-hit.json"'

# --- PATH without jq: python3 fallback; without both: printf fallback
B=$(mktemp -d); trap 'rm -rf "$H" "$B" "$R"' EXIT
mkdir "$B/nojq" "$B/none"
for t in cat date mkdir mktemp mv rm dirname cmp cp chmod head sleep; do
  p=$(command -v "$t") && ln -s "$p" "$B/nojq/$t" && ln -s "$p" "$B/none/$t"
done
if p=$(command -v python3); then ln -s "$p" "$B/nojq/python3"; fi
bashbin=$(command -v bash)
rm -f "$H/.claude/duo-usage.json"
out=$(printf '%s' "$in" | HOME=$H PATH="$B/nojq" "$bashbin" "$here/usage-cache.sh")
chk "python3 fallback prints 5h/7d"  '[ "$out" = "5h 42% · 7d 18%" ]'
chk "python3 fallback writes file"   'grep -q "\"five_hour\"" "$H/.claude/duo-usage.json"'
rm -f "$H/.claude/duo-limit-hit.json"
printf '%s' '{"session_id":"xyz"}' | HOME=$H PATH="$B/nojq" "$bashbin" "$here/limit-hit.sh"
chk "python3 limit-hit has session"  'grep -q xyz "$H/.claude/duo-limit-hit.json"'
rm -f "$H/.claude/duo-limit-hit.json"
printf '%s' '{"session_id":"xyz"}' | HOME=$H PATH="$B/none" "$bashbin" "$here/limit-hit.sh"; rc=$?
chk "no jq/python3: exits 0"         '[ $rc -eq 0 ]'
chk "no jq/python3: marker has at"   'grep -Eq "\"at\": *[0-9]+" "$H/.claude/duo-limit-hit.json"'

# --- usage-cache and limit-hit: the jq and python3 paths agree
# norm <file>: the JSON without timestamps, canonical form; "none" when absent
norm() {
  [ -f "$1" ] || { echo none; return; }
  python3 -c 'import json,sys
def strict(c): raise ValueError(c)
d=json.load(open(sys.argv[1]), parse_constant=strict); d.pop("updated_at",None); d.pop("at",None); print(json.dumps(d,sort_keys=True))' "$1" 2>/dev/null || echo invalid
}
paths="nojq"
if command -v jq >/dev/null 2>&1; then paths="jq nojq"; else echo "skip jq path cases (no jq)"; fi
both() { # both <name> <script> <output file> <input> <expected normalised JSON | none>
  for p in $paths; do
    f="$H/.claude/$3"; rm -f "$f"
    if [ "$p" = jq ]; then pp=$PATH; else pp="$B/nojq"; fi
    printf '%s' "$4" | HOME=$H PATH="$pp" "$bashbin" "$here/$2" >/dev/null 2>&1; rc=$?
    got=$(norm "$f"); want=$5
    chk "$1 ($p)" '[ $rc -eq 0 ] && [ "$got" = "$want" ]'
  done
}
u() { both "usage: $1" usage-cache.sh duo-usage.json "$2" "$3"; }
seven='{"seven_day": {"used_percentage": 5}}'
u "string percentage dropped"  '{"rate_limits":{"five_hour":{"used_percentage":"42"},"seven_day":{"used_percentage":5}}}' "$seven"
u "bool percentage dropped"    '{"rate_limits":{"five_hour":{"used_percentage":true},"seven_day":{"used_percentage":5}}}' "$seven"
u "NaN dropped"                '{"rate_limits":{"five_hour":{"used_percentage":NaN},"seven_day":{"used_percentage":5}}}' "$seven"
u "Infinity dropped"           '{"rate_limits":{"five_hour":{"used_percentage":Infinity},"seven_day":{"used_percentage":5}}}' "$seven"
u "overflow dropped"           '{"rate_limits":{"five_hour":{"used_percentage":-1e999},"seven_day":{"used_percentage":5}}}' "$seven"
u "infinite resets_at dropped" '{"rate_limits":{"seven_day":{"used_percentage":5,"resets_at":Infinity}}}' "$seven"
u "first document only"        '{"rate_limits":{"seven_day":{"used_percentage":5}}} {"rate_limits":{"five_hour":{"used_percentage":9}}}' "$seven"
u "trailing garbage ignored"   '{"rate_limits":{"seven_day":{"used_percentage":5}}} oops' "$seven"
u "second document not used"   '{} {"rate_limits":{"seven_day":{"used_percentage":5}}}' none
u "array input"                '[1,2]' none
u "empty input"                '' none
l() { both "limit-hit: $1" limit-hit.sh duo-limit-hit.json "$2" "{\"session_id\": \"$3\"}"; }
l "string id"          '{"session_id":"abc"}' abc
l "numeric id"         '{"session_id":12}' ""
l "object id"          '{"session_id":{"a":1}}' ""
l "null id"            '{"session_id":null}' ""
l "array input"        '[1,2]' ""
l "string input"       '"abc"' ""
l "number input"       '7' ""
l "empty input"        '' ""
l "garbage input"      'garbage' ""
l "first document"     '{"session_id":"a"} {"session_id":"b"}' a

# --- usage-cache leaves no temp file when killed during the write
mkdir "$B/slow"
for t in "$B/nojq"/*; do ln -s "$(readlink "$t")" "$B/slow/${t##*/}"; done
rm -f "$B/slow/mv"
printf '#!/bin/sh\n: >"%s/in-mv"\nsleep 1\n' "$B" >"$B/slow/mv"; chmod +x "$B/slow/mv"
rm -f "$H/.claude"/duo-usage.json*
printf '%s' "$in" >"$H/in.json"
HOME=$H PATH="$B/slow" "$bashbin" "$here/usage-cache.sh" <"$H/in.json" >/dev/null 2>&1 & pid=$!
n=0; while [ ! -e "$B/in-mv" ] && [ $n -lt 100 ]; do sleep 0.1; n=$((n+1)); done
kill -TERM "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; rc=$?
chk "usage-cache killed: was in write" '[ -e "$B/in-mv" ] && [ $rc -eq 143 ]'
chk "usage-cache killed: no temp left" '[ -z "$(ls "$H/.claude" | grep "^duo-usage.json\.")" ]'

# --- check-versions.sh (only in a repository checkout)
cv="$here/../../../scripts/check-versions.sh"
if [ -f "$cv" ] && command -v git >/dev/null 2>&1; then
  V="$H/repo"; mkdir -p "$V/plugins/p/.claude-plugin" "$V/.claude-plugin"
  g() { git -C "$V" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@" >/dev/null 2>&1; }
  setv() { # setv <plugin.json version> <marketplace version>
    printf '{\n  "name": "p",\n  "version": "%s"\n}\n' "$1" >"$V/plugins/p/.claude-plugin/plugin.json"
    printf '{"plugins": [\n  {\n    "name": "p",\n    "version": "%s"\n  }\n]}\n' "$2" >"$V/.claude-plugin/marketplace.json"
  }
  cvrun() { vout=$(cd "$V" && HOME=$H GITHUB_EVENT_NAME= "$cv" 2>&1); vrc=$?; }
  g init -q; setv 1.10.0 1.10.0; g add -A; g commit -qm one
  cvrun; chk "versions: missing base fails clearly" '[ $vrc -ne 0 ] && printf "%s" "$vout" | grep -q "base ref origin/main not found"'
  vout=$(cd "$V" && HOME=$H GITHUB_EVENT_NAME=push BASE_SHA=0000000 "$cv" 2>&1); vrc=$?
  chk "versions: push without parent fails" '[ $vrc -ne 0 ] && printf "%s" "$vout" | grep -q "base ref HEAD~1 not found"'
  g update-ref refs/remotes/origin/main HEAD
  cvrun; chk "versions: unchanged passes"          '[ $vrc -eq 0 ]'
  setv 1.10.0 1.9.0; g commit -qam two; g update-ref refs/remotes/origin/main HEAD
  cvrun; chk "versions: unchanged mismatch fails"  '[ $vrc -ne 0 ] && printf "%s" "$vout" | grep -q "marketplace.json=1.9.0"'
  setv 1.10.0 1.10.0; g commit -qam three; g update-ref refs/remotes/origin/main HEAD
  setv 1.9.0 1.9.0
  cvrun; chk "versions: downgrade fails"           '[ $vrc -ne 0 ] && printf "%s" "$vout" | grep -q "went down"'
  setv 1.11.0 1.11.0
  cvrun; chk "versions: upgrade passes"            '[ $vrc -eq 0 ]'
else
  echo "skip check-versions cases (not a repository checkout)"
fi

# --- generated and receipt descriptions containing ": " are quoted
unq=$(grep -l '^description: [^"].*: ' "$here/../agents"/*.md "$here/../skills/receipt/SKILL.md" 2>/dev/null)
chk "descriptions with colon are quoted" '[ -z "$unq" ]'

# --- hooks.json: valid, scripts exist and are executable
hooks="$here/../hooks/hooks.json"
chk "hooks.json is valid json"       'python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$hooks"'
missing=$(python3 - "$hooks" "$here/.." <<'PY'
import json, re, sys, os
d = json.load(open(sys.argv[1])); root = sys.argv[2]
for evs in d["hooks"].values():
    for g in evs:
        for h in g["hooks"]:
            for m in re.findall(r'\$\{CLAUDE_PLUGIN_ROOT\}"?/(\S+)', h["command"]):
                f = os.path.join(root, m.strip('"'))
                if not (os.path.isfile(f) and os.access(f, os.X_OK)):
                    print(m)
PY
)
chk "hooks.json scripts executable"  '[ -z "$missing" ]'

# --- the eight worker agents match the body in gen-agents.sh (generated into a temp dir, never into agents/)
G=$(mktemp -d)
mkdir "$G/scripts" "$G/agents"
cp "$here/gen-agents.sh" "$G/scripts/gen-agents.sh"
bash "$G/scripts/gen-agents.sh" >/dev/null 2>&1
drift=""
[ "$(ls "$G"/agents | wc -l)" -eq 8 ] || drift=" (generated count != 8)"
for f in "$G"/agents/duo-*.md; do
  cmp -s "$f" "$here/../agents/$(basename "$f")" || drift="$drift $(basename "$f")"
done
rm -rf "$G"
chk "eight worker agents match gen-agents.sh${drift:+ (drift:$drift)}" '[ -z "$drift" ]'
exit $fail
