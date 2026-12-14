#!/bin/bash
# check_bridge.sh   -> is this Mac's Premiere bridge, its panel and Take Finder the latest? Read-only, changes nothing.
# Compares what is installed with this repo's last commit (git's own file hashes, so unfinished edits in the checkout
# don't count), the panel Premiere is running with the one installed, and this repo with the last fetch from GitHub.
# Prints what to tell the editor. Exit 1 when something needs updating. The bridge's adobe_status says the same.
HERE="$(cd "$(dirname "$0")/.." && pwd)"; cd "$HERE" || exit 0
BR="$HOME/.claude-adobe-bridge"; EXT="$HOME/Library/Application Support/Adobe/CEP/extensions"; bad=0
ok()   { printf "  OK       %s\n" "$1"; }
old()  { printf "  UPDATE   %s\n           tell the editor: %s\n" "$1" "$2"; bad=$((bad+1)); }
FIX="run ./install.sh in $HERE"
same() {   # same <repo folder> <installed folder> [only paths matching this]: every committed file installed, unchanged
  git ls-tree -r HEAD -- "$1" | while IFS=$'\t' read -r meta p; do
    if [ -n "$3" ] && ! [[ "$p" =~ $3 ]]; then continue; fi
    f="$2/${p#"$1"/}"
    if [ ! -f "$f" ] || [ "$(git hash-object "$f")" != "${meta##* }" ]; then echo differs; break; fi
  done | grep -q differs && return 1 || return 0
}
ver() { sed -n 's/.*var BRIDGE_VERSION = "\([^"]*\)".*/\1/p' "$1" 2>/dev/null | head -n 1; }

behind=$(git rev-list --count HEAD..origin/main 2>/dev/null || echo 0)
[ "${behind:-0}" -gt 0 ] && old "this repo is $behind commit(s) behind GitHub" "git pull --ff-only, then run this again"
if [ ! -f "$BR/server.mjs" ]; then old "Premiere bridge not installed" "./install.sh"
elif [ "$(git hash-object "$BR/server.mjs")" = "$(git rev-parse HEAD:bridge/server.mjs 2>/dev/null)" ] && same bridge/v2 "$BR/v2" && same bridge/host "$BR/host"; then
  ok "Premiere bridge is the latest"
else old "the Premiere bridge on this Mac is not the latest" "$FIX, then restart Claude Code"; fi
P="$EXT/com.shownmedia.claudebridge"; inst=$(ver "$P/main.js")
if same bridge/cep/com.shownmedia.claudebridge "$P"; then
  run=$(curl -s -m 2 -H "x-bridge-token: $(cat "$BR/token" 2>/dev/null)" http://127.0.0.1:47811/ping 2>/dev/null | sed -n 's/.*"bridgeVersion":"\([^"]*\)".*/\1/p')
  if [ -n "$run" ] && [ "$run" != "$inst" ]; then
    old "Premiere is still running Premiere Bridge $run ($inst is installed)" "close and reopen it (Window > Extensions > Premiere Bridge), or restart Premiere"
  else ok "Premiere Bridge panel $inst is the latest${run:+ and running}"; fi
else old "the Premiere Bridge panel is not the latest (${inst:-not installed}, latest $(git show HEAD:bridge/cep/com.shownmedia.claudebridge/main.js | sed -n 's/.*var BRIDGE_VERSION = "\([^"]*\)".*/\1/p' | head -n 1))" "$FIX, then close and reopen the panel"; fi
if same panel-takefinder "$EXT/com.shownmedia.takefinder" '^panel-takefinder/(index\.html|CSXS/)'; then ok "Take Finder is the latest"
else old "Take Finder is not the latest" "$FIX, then close and reopen Take Finder"; fi
[ $bad = 0 ] || exit 1
