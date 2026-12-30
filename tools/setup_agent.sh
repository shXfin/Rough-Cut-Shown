#!/bin/bash
# setup_agent.sh   -> everything the rough-cut tools need on top of the bridge, into ~/.shown. setup.sh starts it by
# itself, in the background, so nobody has to run or answer anything. Safe to run again: it only gets what is missing,
# never replaces a Python, rclone or transcriber this Mac already has, and never asks for a password.
#   1. a Python with the tools' packages (about 1.5 GB on disk)
#   2. rclone, for footage on Google Drive (its one sign-in waits until a project needs it)
#   3. Cohere Transcribe on an Apple silicon Mac with room for it (2.4 GB); without it the tools use Whisper
# How far it is: ~/.shown/agent-setup.status (one line, "ready" when done), details in ~/.shown/agent-setup.log.
# For tests: SHOWN_BARE=1 (use nothing this Mac already has), SHOWN_NO_MODEL=1 (skip step 3).
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; MINE="$HOME/.shown"; ENV_DIR="$MINE/tools-env"; STATUS="$MINE/agent-setup.status"
PACKAGES="numpy rapidfuzz PIL faster_whisper whisperx mediapipe cv2 scipy"
mkdir -p "$MINE/bin"
say() { printf '%s\n' "$*"; printf '%s\n' "$*" > "$STATUS"; }
stop() { say "problem: $*. Run setup.sh again; it carries on where it stopped."; exit 1; }

LOCK="$MINE/agent-setup.lock"   # one at a time; a lock whose program is gone doesn't count
if ! mkdir "$LOCK" 2>/dev/null; then
  if kill -0 "$(cat "$LOCK/pid" 2>/dev/null || echo 0)" 2>/dev/null && [ -s "$LOCK/pid" ]; then echo "already running"; exit 0; fi
fi
echo $$ > "$LOCK/pid"; TMP="$(mktemp -d)"; trap 'rm -rf "$TMP" "$LOCK"' EXIT

ARCH=x86_64; [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ] && ARCH=aarch64
free_gb() { df -k "$MINE" | awk 'NR==2{print int($4/1048576)}'; }
has_all() { [ -n "$1" ] && [ -x "$1" ] && "$1" -I - $PACKAGES >/dev/null 2>&1 <<'PY'
import importlib.util, sys
sys.exit(any(importlib.util.find_spec(m) is None for m in sys.argv[1:]))
PY
}

# ---------- 1. Python ----------
NOW="$(cat "$MINE/python" 2>/dev/null | tr -d '\n')"
if [ -z "${SHOWN_BARE:-}" ] && has_all "$NOW"; then echo "Python: $NOW"
elif has_all "$ENV_DIR/bin/python"; then printf '%s' "$ENV_DIR/bin/python" > "$MINE/python"; echo "Python: $ENV_DIR/bin/python"
else
  [ "$(free_gb)" -ge 6 ] || stop "less than 6 GB free on this Mac's disk, the rough-cut tools need room"
  if [ ! -x "$MINE/bin/uv" ]; then
    say "getting the Python installer (step 1 of 3)"
    U="https://github.com/astral-sh/uv/releases/latest/download/uv-$ARCH-apple-darwin.tar.gz"
    curl -fsSL --retry 3 "$U" -o "$TMP/uv.tgz" && curl -fsSL --retry 3 "$U.sha256" -o "$TMP/uv.sum" || stop "GitHub can't be reached"
    [ "$(shasum -a 256 "$TMP/uv.tgz" | cut -d' ' -f1)" = "$(cut -d' ' -f1 "$TMP/uv.sum")" ] || stop "the Python installer's download is damaged"
    mkdir -p "$TMP/uv"; tar -xzf "$TMP/uv.tgz" -C "$TMP/uv" --strip-components 1 && cp "$TMP/uv/uv" "$MINE/bin/uv" || stop "the Python installer didn't unpack"
  fi
  say "getting Python and its packages (step 1 of 3, a few minutes)"
  export UV_PYTHON_INSTALL_DIR="$MINE/uv-python" UV_CACHE_DIR="$MINE/uv-cache" UV_PYTHON_PREFERENCE=only-managed UV_NO_CONFIG=1
  [ -x "$ENV_DIR/bin/python" ] || "$MINE/bin/uv" venv -q --python 3.12 "$ENV_DIR" || stop "Python didn't install"
  "$MINE/bin/uv" pip install -q --python "$ENV_DIR/bin/python" -r "$HERE/tools/requirements.txt" || stop "the Python packages didn't install"
  has_all "$ENV_DIR/bin/python" || stop "a Python package is missing after the install"
  printf '%s' "$ENV_DIR/bin/python" > "$MINE/python"
  rm -rf "$MINE/uv-cache"; echo "Python: $ENV_DIR/bin/python, new"
fi

# ---------- 2. rclone ----------
[ -n "${SHOWN_BARE:-}" ] || PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
if [ -x "$MINE/bin/rclone" ]; then echo "rclone: there"
elif [ -z "${SHOWN_BARE:-}" ] && command -v rclone >/dev/null; then ln -sf "$(command -v rclone)" "$MINE/bin/rclone"; echo "rclone: there"
else
  say "getting rclone (step 2 of 3)"
  A=amd64; [ $ARCH = aarch64 ] && A=arm64
  V="$(curl -fsSL --retry 3 https://downloads.rclone.org/version.txt | sed -n 's/^rclone \(v[0-9.]*\)$/\1/p')"; [ -n "$V" ] || stop "rclone.org can't be reached"
  Z="rclone-$V-osx-$A.zip"
  curl -fsSL --retry 3 "https://downloads.rclone.org/$V/$Z" -o "$TMP/$Z" && curl -fsSL --retry 3 "https://downloads.rclone.org/$V/SHA256SUMS" -o "$TMP/rclone.sum" || stop "the rclone download failed"
  (cd "$TMP" && grep "  $Z\$" rclone.sum | shasum -a 256 -c - >/dev/null 2>&1) || stop "the rclone download is damaged"
  /usr/bin/unzip -q "$TMP/$Z" -d "$TMP" && cp "$TMP/${Z%.zip}/rclone" "$MINE/bin/rclone" || stop "rclone didn't unpack"
  echo "rclone: $V, new"
fi
grep -qF "$MINE/bin" "$MINE/path" 2>/dev/null || { P="$(cat "$MINE/path" 2>/dev/null | tr -d '\n')"; printf '%s' "${P:+$P:}$MINE/bin" > "$MINE/path"; }

# ---------- 3. the transcriber ----------
CFG="$HOME/.claude-adobe-bridge/config.json"
STT="$("$(cat "$MINE/python")" -I -c 'import json,os,sys
c=(json.load(open(sys.argv[1])).get("stt") or {})
print("yes" if os.path.exists(c.get("python") or "") and os.path.exists(c.get("model") or "") else "")' "$CFG" 2>/dev/null || true)"
if [ -n "$STT" ]; then echo "Cohere Transcribe: there"
elif [ -n "${SHOWN_NO_MODEL:-}" ] || [ $ARCH != aarch64 ]; then echo "Cohere Transcribe: skipped, Whisper is used"
elif [ "$(free_gb)" -lt 15 ]; then echo "Cohere Transcribe: skipped (less than 15 GB free), Whisper is used"
else
  say "getting the transcriber (step 3 of 3, 2.4 GB)"
  bash "$HERE/tools/setup_cohere.sh" "$MINE/cohere" || stop "the transcriber didn't install (the tools use Whisper until it does)"
fi
say "ready"
