#!/bin/bash
# check_setup.sh [project folder]   -> read-only check that this Mac can run the rough-cut tools. Changes nothing.
# Prints OK / MISSING for each piece with the command that fixes it. Run it before the first project on a new machine.
# The Python and the program folders come from ~/.shown/python and ~/.shown/path (see tools/_env.sh); PY=path overrides.
HERE="$(cd "$(dirname "$0")/.." && pwd)"; . "$HERE/tools/_env.sh"; PROJ="${1:-}"; bad=0
ok()   { printf "  OK       %s\n" "$1"; }
miss() { printf "  MISSING  %s\n           fix: %s\n" "$1" "$2"; bad=$((bad+1)); }
echo "Machine: $(sysctl -n machdep.cpu.brand_string 2>/dev/null), $(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1073741824 )) GB RAM"
echo "Programs"
for c in git node ffmpeg ffprobe rclone; do
  if command -v $c >/dev/null; then ok "$c"; else miss "$c" "brew install $c  (or put the folder that has it in ~/.shown/path)"; fi
done
if command -v rclone >/dev/null; then
  if rclone listremotes 2>/dev/null | grep -qx "gdrive:"; then ok "rclone remote gdrive"; else miss "rclone remote gdrive" "rclone config  (new remote, name gdrive, type drive)"; fi
fi
echo "Python ($PY: $("$PY" --version 2>&1))"
[ -s "$HOME/.shown/python" ] || echo "  NOTE     using python3. If the packages below live in another Python, put its full path in ~/.shown/python"
for m in numpy rapidfuzz PIL faster_whisper whisperx mediapipe; do
  if "$PY" -c "import $m" 2>/dev/null; then ok "$m"; else
    pkg=$m; [ $m = PIL ] && pkg=pillow; [ $m = faster_whisper ] && pkg=faster-whisper
    miss "python package $m" "$PY -m pip install $pkg"; fi
done
echo "Transcription engine"
STTPY=$(python3 -c 'import json,os;print((json.load(open(os.path.expanduser("~/.claude-adobe-bridge/config.json"))).get("stt") or {}).get("python",""))' 2>/dev/null)
if [ -n "$STTPY" ] && [ -x "$STTPY" ] && "$STTPY" -c "import mlx_audio" 2>/dev/null; then ok "Cohere Transcribe ($STTPY)"
else echo "  NOTE     Cohere Transcribe not set up: transcribe.py uses Whisper. Better: tools/setup_cohere.sh <folder on a fast drive>"; fi
echo "Optional: Astra take check and listening pass (tools/take_check.py, tools/listen.py)"
CX="${CODEX_BIN:-$(command -v codex)}"
for c in /Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex "$HOME/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" \
         /Applications/Codex.app/Contents/Resources/codex /opt/homebrew/bin/codex /usr/local/bin/codex "$HOME/.npm-global/bin/codex"; do
  [ -z "$CX" ] && [ -x "$c" ] && CX="$c"
done
if [ -z "$CX" ]; then echo "  NOTE     Codex not found: take_check.py and listen.py are skipped and Claude covers their jobs. To add it: install the ChatGPT app and sign in"
elif "$CX" login status 2>&1 | grep -qi "not logged in"; then echo "  NOTE     Codex found but not signed in: open the ChatGPT app and sign in (or run: \"$CX\" login)"
else ok "Codex signed in ($CX)"; fi
echo "Files"
[ -s "$HERE/models/face_landmarker.task" ] && ok "face model (eyeline)" || miss "face model" "git pull (it ships in models/)"
[ -f "$HOME/.claude-adobe-bridge/server.mjs" ] && ok "Premiere bridge installed" || miss "Premiere bridge" "./install.sh"
if [ -f "$HOME/.claude-adobe-bridge/server.mjs" ] && ! cmp -s "$HERE/bridge/server.mjs" "$HOME/.claude-adobe-bridge/server.mjs"; then
  echo "  NOTE     installed bridge differs from this repo: run the v1 check, then ./install.sh (see bridge/README.md)"; fi
if [ -n "$PROJ" ]; then
  mkdir -p "$PROJ" 2>/dev/null
  free=$(df -k "$PROJ" | awk 'NR==2{print int($4/1048576)}'); echo "Space"
  [ "$free" -ge 170 ] && ok "$free GB free at $PROJ" || miss "only $free GB free at $PROJ (a full shoot needs ~170)" "pick a bigger drive"
fi
echo; [ $bad = 0 ] && echo "All good." || echo "$bad thing(s) to fix above, then run this again."
