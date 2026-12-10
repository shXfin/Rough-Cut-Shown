#!/bin/bash
# setup_cohere.sh <folder>   -> installs Cohere Transcribe 2.0 for tools/transcribe.py on this Mac (Apple silicon).
# Puts everything in <folder> (pick the fastest external drive, not the Mac disk): uv, Python 3.12, an env with
# mlx-audio, and the 8-bit MLX model (2.4 GB download, ~1 GB RAM when running). Then writes the paths into
# ~/.claude-adobe-bridge/config.json as "stt", which makes transcribe.py use Cohere. Safe to re-run.
# Undo: delete the "stt" key from config.json (transcribe.py goes back to Whisper) and the folder.
set -euo pipefail
[ $# -eq 1 ] || { sed -n '2,6p' "$0"; exit 1; }
[ "$(uname -m)" = arm64 ] || { echo "Needs an Apple silicon Mac (MLX)."; exit 1; }
B="$(mkdir -p "$1" && cd "$1" && pwd)"; MODEL=mlx-community/cohere-transcribe-2.0-8bit
export UV_PYTHON_INSTALL_DIR="$B/python" UV_CACHE_DIR="$B/.uv-cache" HF_HOME="$B/hf"

if [ ! -x "$B/bin/uv" ]; then
  echo "== uv (Python installer)"; T="$(mktemp -d)"
  curl -sSLf -o "$T/uv.tar.gz" https://github.com/astral-sh/uv/releases/latest/download/uv-aarch64-apple-darwin.tar.gz
  tar -xzf "$T/uv.tar.gz" -C "$T"; mkdir -p "$B/bin"; cp "$T"/uv-aarch64-apple-darwin/uv* "$B/bin/"; rm -rf "$T"
fi
echo "== Python 3.12 + mlx-audio"
"$B/bin/uv" python install 3.12
[ -x "$B/stt-env/bin/python" ] || "$B/bin/uv" venv --python 3.12 "$B/stt-env"
VIRTUAL_ENV="$B/stt-env" "$B/bin/uv" pip install "mlx-audio>=0.6.10" huggingface_hub numpy
echo "== model $MODEL (2.4 GB)"
"$B/stt-env/bin/hf" download "$MODEL" --local-dir "$B/cohere-transcribe-2.0-8bit"

CFG="$HOME/.claude-adobe-bridge/config.json"; mkdir -p "$(dirname "$CFG")"
"$B/stt-env/bin/python" -I - "$CFG" "$B/stt-env/bin/python" "$B/cohere-transcribe-2.0-8bit" <<'EOF'
import json, sys
f, py, model = sys.argv[1:]
try: c = json.load(open(f))
except Exception: c = {}
c["stt"] = {"engine": "cohere", "python": py, "model": model}
json.dump(c, open(f, "w"), indent=2); open(f, "a").write("\n")
EOF
echo "== check"
"$B/stt-env/bin/python" -I -c "from mlx_audio.stt import load; load('$B/cohere-transcribe-2.0-8bit'); print('Cohere loads OK')"
echo "Done. tools/transcribe.py now uses Cohere on this Mac (STT_ENGINE=whisper to force Whisper)."
