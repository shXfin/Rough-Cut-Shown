#!/bin/bash
# check_setup.sh [project folder]   -> read-only check that this Mac can run the rough-cut tools. Changes nothing.
# Prints OK / MISSING for each piece with the command that fixes it. Run it before the first project on a new machine.
# The Python and the program folders come from ~/.shown/python and ~/.shown/path (see tools/_env.sh); PY=path overrides.
HERE="$(cd "$(dirname "$0")/.." && pwd)"; . "$HERE/tools/_env.sh"; PROJ="${1:-}"; bad=0
ok()   { printf "  OK       %s\n" "$1"; }
miss() { printf "  MISSING  %s\n           fix: %s\n" "$1" "$2"; bad=$((bad+1)); }
echo "Machine: $(sysctl -n machdep.cpu.brand_string 2>/dev/null), $(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1073741824 )) GB RAM"
echo "Programs"
FIX="bash \"$HERE/setup.sh\"  (run it for the editor; it gets everything that is missing by itself)"
case "$(cat "$HOME/.shown/agent-setup.status" 2>/dev/null)" in
  getting*) if kill -0 "$(cat "$HOME/.shown/agent-setup.lock/pid" 2>/dev/null || echo 0)" 2>/dev/null; then
      echo "  NOTE     the install is still $(cat "$HOME/.shown/agent-setup.status"): anything MISSING below arrives by itself, check again in a few minutes"; fi ;;
  problem*) echo "  NOTE     the last install stopped: $(cat "$HOME/.shown/agent-setup.status")" ;;
esac
for c in node ffmpeg ffprobe rclone; do
  if command -v $c >/dev/null; then ok "$c"; else miss "$c" "$FIX"; fi
done
FFV="$(ffmpeg -version 2>/dev/null | sed -n '1s/^ffmpeg version n\{0,1\}\([0-9]\{1,3\}\)\..*/\1/p')"
if [ -n "$FFV" ] && [ "$FFV" -lt 9 ]; then echo "  NOTE     ffmpeg is version $FFV, an older one: $FIX"; fi
if command -v rclone >/dev/null; then
  if rclone listremotes 2>/dev/null | grep -qx "gdrive:"; then ok "rclone remote gdrive"; else echo "  NOTE     Google Drive not signed in yet. Only when a project's footage is there: run  rclone config create gdrive drive scope drive.readonly  for the editor; their browser opens, they pick the account and press Allow"; fi
fi
echo "Python ($PY: $("$PY" --version 2>&1))"
for m in numpy rapidfuzz PIL scipy faster_whisper whisperx mediapipe cv2; do
  if "$PY" -c "import $m" 2>/dev/null; then ok "$m"; else
    miss "python package $m" "$FIX"; fi
done
echo "Transcription engine"
STTPY=$("$PY" -c 'import json,os;print((json.load(open(os.path.expanduser("~/.claude-adobe-bridge/config.json"))).get("stt") or {}).get("python",""))' 2>/dev/null)
if [ -n "$STTPY" ] && [ -x "$STTPY" ] && "$STTPY" -c "import mlx_audio" 2>/dev/null; then ok "Cohere Transcribe ($STTPY)"
else echo "  NOTE     Cohere Transcribe not set up: transcribe.py uses Whisper. setup.sh adds it on an Apple silicon Mac with 15 GB free, or tools/setup_cohere.sh <folder> puts it on a drive"; fi
echo "Proxies (footage not on Aspect)"
"$PY" "$HERE/tools/resolve_proxies.py" route
echo "Optional: Astra take check, picture check, listening pass and cut check (tools/take_check.py, tools/picture_check.py, tools/listen.py, tools/cut_check.py --astra)"
CX="${CODEX_BIN:-$(command -v codex)}"
for c in /Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex "$HOME/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" \
         /Applications/Codex.app/Contents/Resources/codex /opt/homebrew/bin/codex /usr/local/bin/codex "$HOME/.npm-global/bin/codex"; do
  [ -z "$CX" ] && [ -x "$c" ] && CX="$c"
done
if [ -z "$CX" ]; then echo "  NOTE     Codex not found: take_check.py and listen.py are skipped and Claude covers their jobs; cut_check.py runs its sound check only and picture_check.py its measurements only. To add it: install the ChatGPT app and sign in"
elif "$CX" login status 2>&1 | grep -qi "not logged in"; then echo "  NOTE     Codex found but not signed in: open the ChatGPT app and sign in (or run: \"$CX\" login)"
else ok "Codex signed in ($CX)"; fi
echo "Files"
[ -s "$HERE/models/face_landmarker.task" ] && ok "face model (eyeline)" || miss "face model" "git pull (it ships in models/)"
"$HERE/tools/check_bridge.sh" || bad=$((bad+1))   # the bridge, its panel and Take Finder against this repo's last commit
if [ -n "$PROJ" ]; then
  mkdir -p "$PROJ" 2>/dev/null
  free=$(df -k "$PROJ" | awk 'NR==2{print int($4/1048576)}'); echo "Space"
  [ "$free" -ge 170 ] && ok "$free GB free at $PROJ" || miss "only $free GB free at $PROJ (a full shoot needs ~170)" "pick a bigger drive"
fi
echo; [ $bad = 0 ] && echo "All good." || echo "$bad thing(s) to fix above, then run this again."
