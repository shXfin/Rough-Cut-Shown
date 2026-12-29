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
else old "the Premiere bridge on this Mac is not the latest" "$FIX (nothing to restart: Claude picks it up within a minute)"; fi
P="$EXT/com.shownmedia.claudebridge"; inst=$(ver "$P/main.js")
run=$(curl -s -m 2 -H "x-bridge-token: $(cat "$BR/token" 2>/dev/null)" http://127.0.0.1:47811/ping 2>/dev/null | sed -n 's/.*"bridgeVersion":"\([^"]*\)".*/\1/p')
case "$run" in 1.*|2.0.*|2.1.*|2.2.*|2.3.*) selfload=0 ;; "") selfload=0 ;; *) selfload=1 ;; esac   # panel 2.4.0 and later load an install by themselves
if same bridge/cep/com.shownmedia.claudebridge "$P"; then
  if [ -n "$run" ] && [ "$run" != "$inst" ]; then
    case "$run" in
      1.*|2.0.*|2.1.*|2.2.*|2.3.*) old "Premiere is still running Premiere Bridge $run ($inst is installed)" "close and reopen it (Window > Extensions > Premiere Bridge), or restart Premiere, and restart Claude Code. This is the last time: both update themselves from then on" ;;
      *) if [ -n "$(find "$P/main.js" -mmin +5 2>/dev/null)" ]; then old "Premiere is still running Premiere Bridge $run ($inst is installed)" "close and reopen it (Window > Extensions > Premiere Bridge)"
         else ok "Premiere Bridge $inst is installed, the panel loads it by itself in a moment"; fi ;;
    esac
  else ok "Premiere Bridge panel $inst is the latest${run:+ and running}"; fi
else old "the Premiere Bridge panel is not the latest (${inst:-not installed}, latest $(git show HEAD:bridge/cep/com.shownmedia.claudebridge/main.js | sed -n 's/.*var BRIDGE_VERSION = "\([^"]*\)".*/\1/p' | head -n 1))" "$FIX$([ $selfload = 1 ] && echo " (the panel reloads itself)" || echo ", then close and reopen the panel, for the last time: it updates itself from then on")"; fi
if same panel-takefinder "$EXT/com.shownmedia.takefinder" '^panel-takefinder/(index\.html|CSXS/)'; then ok "Take Finder is the latest"
else tf=$(sed -n 's/.*<span class="v">v\([0-9]*\)<.*/\1/p' "$EXT/com.shownmedia.takefinder/index.html" 2>/dev/null | head -n 1)
  if [ "${tf:-0}" -ge 22 ]; then old "Take Finder is not the latest" "$FIX (Take Finder reloads itself within a minute)"
  else old "Take Finder is not the latest" "$FIX, then close and reopen Take Finder, for the last time: it reloads itself from then on"; fi; fi
[ $bad = 0 ] || exit 1
