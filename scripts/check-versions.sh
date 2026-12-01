#!/usr/bin/env bash
# Fails if a plugin changed since its base but its version did not (`claude plugin update`
# only sees a new version), if a version went down, if plugin.json and marketplace.json
# disagree, or if the base ref is missing. Run before pushing.
# Base is origin/main; on a CI push it is $BASE_SHA (the push's before-SHA), else HEAD~1.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 1
git fetch -q origin main 2>/dev/null
base=origin/main
if [ "${GITHUB_EVENT_NAME:-}" = "push" ]; then
  if [ -n "${BASE_SHA:-}" ] && git cat-file -e "${BASE_SHA}^{commit}" 2>/dev/null; then base=$BASE_SHA
  else base=HEAD~1; fi
fi
if ! git rev-parse -q --verify "${base}^{commit}" >/dev/null 2>&1; then
  echo "FAIL base ref $base not found; cannot compare versions (try: git fetch origin main)"
  exit 1
fi
ver() { # ver <json file or stdin>
  if command -v jq >/dev/null 2>&1; then jq -r '.version // empty' 2>/dev/null
  else sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' | head -1; fi
}
mkver() { # mkver <plugin name>
  if command -v jq >/dev/null 2>&1; then jq -r --arg n "$1" '.plugins[] | select(.name == $n) | .version // empty' .claude-plugin/marketplace.json 2>/dev/null | head -1
  else grep -A4 "\"name\": \"$1\"" .claude-plugin/marketplace.json | sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' | head -1; fi
}
rc=0
for d in plugins/*/; do
  n=$(basename "$d")
  [ -f "$d.claude-plugin/plugin.json" ] || continue
  new=$(ver <"$d.claude-plugin/plugin.json")
  mk=$(mkver "$n")
  if [ -z "$new" ] || [ "$new" != "$mk" ]; then echo "FAIL $n plugin.json=$new marketplace.json=$mk"; rc=1; fi
  old=$(git show "$base:${d}.claude-plugin/plugin.json" 2>/dev/null | ver)
  if [ -n "$old" ] && [ "$new" != "$old" ] &&
     [ "$(printf '%s\n%s\n' "$old" "$new" | sort -V | head -1)" = "$new" ]; then
    echo "FAIL $n version went down: $old -> $new"; rc=1
  fi
  if ! git diff --quiet "$base" -- "$d" || [ -n "$(git status --porcelain -- "$d")" ]; then
    if [ "$new" = "$old" ]; then echo "FAIL $n changed but version still $new"; rc=1; fi
  fi
done
[ $rc -eq 0 ] && echo "versions ok"
exit $rc
