# transcribe.py out_dir prompt file...   -> out_dir/{basename}.words.json (word-level, Socrates format)
# Local port of Socrates phase 3 step 1.
# Engine: Cohere Transcribe 2.0 (MLX, Apple silicon) when this Mac has it set up, else faster-whisper large-v3-turbo.
#   Set up Cohere once per Mac with tools/setup_cohere.sh; it writes "stt" into ~/.claude-adobe-bridge/config.json.
#   STT_ENGINE=whisper forces Whisper (A/B checks, or a Mac without Cohere).
# Cohere vs Whisper (16 min of recorder audio, checked against Scribe v2): 30% fewer mistakes, every take
# found (Whisper dropped 2), most "action" cues and fillers kept (it writes verbatim), word ends early 12% of the
# time instead of 44%, so align.py is not needed on its output. It takes no prompt (names came out right anyway) and
# gives no word confidence: "p" is written as 1.0 so pick.py's clarity term is equal for every take.
import json, os, subprocess, sys, time

OUT, PROMPT, FILES = sys.argv[1], sys.argv[2], sys.argv[3:]
os.makedirs(OUT, exist_ok=True)
CFG = {}
try: CFG = json.load(open(os.path.expanduser("~/.claude-adobe-bridge/config.json")))
except Exception: pass
FFMPEG, FFPROBE = CFG.get("ffmpeg", "ffmpeg"), CFG.get("ffprobe", "ffprobe")
STT = CFG.get("stt") or {}
ENGINE = os.environ.get("STT_ENGINE") or ("cohere" if STT.get("python") and STT.get("model") else "whisper")

if ENGINE == "cohere":
    try:
        import mlx_audio  # noqa: F401
    except ImportError:   # we're in the Whisper env: run this same script under the Cohere env instead
        py = STT.get("python")
        if not py or not os.path.exists(py):
            sys.exit("Cohere is not set up on this Mac (run tools/setup_cohere.sh) or set STT_ENGINE=whisper")
        os.execv(py, [py, "-I", os.path.abspath(__file__)] + sys.argv[1:])

import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # -I leaves this folder out
from channels import live_stream

def load(p):   # decode with ffmpeg: mlx-audio's own loader garbles multi-channel 24-bit recorder WAVs
    raw = subprocess.run([FFMPEG, "-v", "error", "-i", p, "-map", f"0:a:{live_stream(p)}", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)

if ENGINE == "cohere":
    from mlx_audio.stt import load as load_model
    m = load_model(STT["model"])
    def words_of(a):
        r = m.generate(a, sample_rate=16000, language="en", transcript_mode="verbatim", word_timestamps=True)
        return [dict(w=w["word"].strip(), start=round(w["start"], 3), end=round(w["end"], 3), p=1.0)
                for s in r.segments for w in s.get("words", [])]
else:
    from faster_whisper import WhisperModel
    m = WhisperModel("mobiuslabsgmbh/faster-whisper-large-v3-turbo", device="cpu", compute_type="int8")
    def words_of(a):
        segs, _ = m.transcribe(a, language="en", word_timestamps=True, vad_filter=False,
                               condition_on_previous_text=False, initial_prompt=PROMPT)
        return [dict(w=w.word.strip(), start=round(w.start, 3), end=round(w.end, 3), p=round(w.probability, 2))
                for s in segs for w in s.words]
print(f"engine: {ENGINE}", flush=True)

failed = []
for f in FILES:
    dst = os.path.join(OUT, os.path.basename(f) + ".words.json")
    if os.path.exists(dst):
        continue
    t0 = time.time()
    has_audio = subprocess.run([FFPROBE, "-v", "error", "-select_streams", "a", "-show_entries", "stream=index",
                                "-of", "csv=p=0", f], capture_output=True, text=True).stdout.strip()
    if not has_audio:   # silent clip (Notch B cam C001): skip it, never crash the whole batch
        print(f"{os.path.basename(f)}\tno sound, skipped", flush=True); continue
    if live_stream(f): print(f"{os.path.basename(f)}\tthe first audio track is empty or far quieter: using track {live_stream(f) + 1}", flush=True)
    try: words = words_of(load(f))
    except ValueError as e:   # one clip the model can't time (music under fast words): the others still get theirs
        failed.append(os.path.basename(f)); print(f"{os.path.basename(f)}\tcould not be read ({e}), skipped", flush=True); continue
    json.dump(words, open(dst, "w"))
    print(f"{os.path.basename(f)}\t{len(words)} words\t{time.time() - t0:.0f}s", flush=True)
if failed: sys.exit(f"{len(failed)} of {len(FILES)} files could not be read: {', '.join(failed)}")
