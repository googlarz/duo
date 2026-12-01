#!/usr/bin/env bash
# SessionStart hook: if the user ran /duo:setup, keep their copy of the statusline helper
# in step with the installed plugin. Does nothing when setup was never run. Always exits 0.
# Only an unmodified shipped copy with a lower version is replaced; a symlink or an edited
# copy is kept and reported in one line.
src="${CLAUDE_PLUGIN_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}/scripts/usage-cache.sh"
dst="${HOME}/.claude/duo-usage-cache.sh"

# cksum of every usage-cache.sh ever shipped. Append the new one on each change
# (and raise duo-helper-version); never remove old entries. selftest.sh checks this.
shipped() {
  case "$1" in
    "283769686 2480") ;;
    "2459898139 2476") ;;
    "922667108 2816") ;;
    "3357201233 3544") ;;
    *) return 1 ;;
  esac
}
# version <file>: the duo-helper-version line, 0 when there is none
version() {
  v=$(sed -n 's/^# duo-helper-version: \([0-9][0-9]*\)$/\1/p' "$1" 2>/dev/null | head -1)
  printf '%s' "${v:-0}"
}
keep() { printf 'duo: kept %s (%s); the status-line helper was not updated. Newer copy: %s\n' "$dst" "$1" "$src"; exit 0; }

[ -f "$src" ] || exit 0
if [ -L "$dst" ]; then
  cmp -s "$src" "$dst" || keep "it is a symlink"
  exit 0
fi
[ -f "$dst" ] || exit 0
cmp -s "$src" "$dst" && exit 0
have=$(version "$dst"); want=$(version "$src")
# a newer helper (left by a newer plugin) is never downgraded
[ "$have" -gt "$want" ] && exit 0
shipped "$(cksum <"$dst" 2>/dev/null | awk '{print $1, $2}')" || keep "it differs from every shipped version"
[ "$have" -lt "$want" ] || exit 0
# copy to a temp name, then rename, so a status-line run never sees a half-written helper
tmp="${dst}.tmp.$$"
trap 'rm -f "$tmp" 2>/dev/null' EXIT
trap 'exit 143' HUP INT TERM
cp -f "$src" "$tmp" 2>/dev/null && chmod +x "$tmp" 2>/dev/null && mv -f "$tmp" "$dst" 2>/dev/null
exit 0
