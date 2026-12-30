# cut_read.py: a whole cut turned into what a machine can judge: its words with times, its shots, small pictures and its
# sound. Used by second_opinion.py and cut_timing.py; no program of its own. It only reads: Premiere isn't touched.
#   read(video="cut.mp4")                               an exported cut: best, because it has the text, graphics and mix too
#   read(prproj="x.prproj", name="Rough cut")           a sequence in the SAVED project: picture and dialogue clips only
#                                                       (no text, nests, effects or volume changes), with exact cut points
import atexit, fcntl, json, os, re, shutil, subprocess, sys, tempfile, time, wave
from concurrent.futures import ThreadPoolExecutor
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
SR = 16000
tc = lambda s: f"{int(s // 60)}:{s % 60:04.1f}"

def paths():   # this Mac's own program folders, as _env.sh does it for the shell tools
    mine = os.path.expanduser("~/.shown/path"); extra = [open(mine).read().strip()] if os.path.exists(mine) else []
    os.environ["PATH"] = ":".join(extra + [os.environ.get("PATH", ""), "/opt/homebrew/bin", "/usr/local/bin"])
def run(*a): return subprocess.run(list(a), capture_output=True, text=True)
def info(p):
    o = json.loads(run("ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate:format=duration", "-of", "json", p).stdout or "{}")
    v = next((s for s in o.get("streams", []) if s["codec_type"] == "video"), None); a = [s for s in o.get("streams", []) if s["codec_type"] == "audio"]
    n, _, d = (v or {}).get("r_frame_rate", "24/1").partition("/")
    return dict(dur=float(o.get("format", {}).get("duration") or 0), fps=float(n) / float(d or 1) if v and float(d or 1) else 24.0, video=bool(v), sound=bool(a))
def save_wav(p, x):
    with wave.open(p, "wb") as f: f.setnchannels(1); f.setsampwidth(2); f.setframerate(SR); f.writeframes((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes())
def pcm(p, ss=0.0, t=None, more=()):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{ss:.4f}", *(["-t", f"{t:.4f}"] if t else []), "-i", p, "-map", "0:a:0", *more, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True).stdout
    return np.frombuffer(raw[:len(raw) // 4 * 4], np.float32)

def words(wavs, d):   # {wav: words} through transcribe.py (Cohere where this Mac has it, else Whisper), the model loaded once
    with open(os.path.join(tempfile.gettempdir(), "shown_words.lock"), "w") as lock:   # one at a time: two speech models at once filled an 8 GB Mac's memory
        fcntl.flock(lock, fcntl.LOCK_EX); r = run(sys.executable, os.path.join(HERE, "transcribe.py"), d, "", *wavs)
    out = {}
    for w in wavs:
        p = os.path.join(d, os.path.basename(w) + ".words.json")
        if os.path.exists(p): out[w] = [x for x in json.load(open(p)) if x["w"].strip()]
    if not out: sys.exit("The words couldn't be read from this cut: " + " ".join((r.stderr or r.stdout).strip().splitlines()[-1:])[:300])
    return out
def loud(x):   # a steady level to hear it at
    top = float(np.abs(x).max()) if len(x) else 0
    if top < 1e-4: sys.exit("This cut has no sound to go by.")
    return x * (0.7 / top)
def hear(videos):   # {path: words} for many exports in one go
    paths(); out = {}
    with tempfile.TemporaryDirectory(prefix="shown_cut_") as d:
        W = {}
        for i, p in enumerate(videos):
            x = pcm(p)
            if len(x) and np.abs(x).max() >= 1e-4: W[os.path.join(d, f"{i}.wav")] = p; save_wav(os.path.join(d, f"{i}.wav"), loud(x))
        if W: out = {W[k]: v for k, v in words(list(W), d).items()}
    return out

def from_video(p, d, step, wide):   # one pass over the file: the picture cuts and the small pictures together
    i = info(p)
    if not i["video"] or not i["sound"]: sys.exit(f"{os.path.basename(p)} needs both picture and sound.")
    grab = f",select='gte(t,selected_n*{step})'" if step else ""
    out = ["-fps_mode", "passthrough", "-q:v", "3", os.path.join(d, "f%05d.jpg")] if step else ["-f", "null", "-"]
    with ThreadPoolExecutor(2) as ex:
        a = ex.submit(pcm, p); v = ex.submit(run, "ffmpeg", "-hide_banner", "-nostats", "-hwaccel", "videotoolbox", "-i", p, "-an", "-vf", f"scale={wide}:-2,format=yuv420p,scdet=threshold=8{grab}", *out)
        x, log = a.result(), v.result().stderr
    C = [float(t) for t in re.findall(r"lavfi\.scd\.time: ([0-9.]+)", log)]; e = [0.0] + [c for c in C if 0.1 < c < i["dur"] - 0.05] + [i["dur"]]
    shots = [dict(shot=n, at=a, end=b) for n, (a, b) in enumerate(zip(e, e[1:]), 1)]
    F = sorted(f for f in os.listdir(d) if re.fullmatch(r"f\d{5}\.jpg", f))
    return i, x, shots, [(k * step, os.path.join(d, f)) for k, f in enumerate(F)], [], ["picture cuts between two takes framed the same may be missed"]

def from_project(prproj, name, d, step, wide, media):
    import handover_check as hc, picture_notes as pn, picture_check as pc
    tl, _, inf = hc.timeline(prproj, [name])
    if name not in inf: sys.exit(f'No sequence called "{name}" in the saved project. Save it in Premiere first, or check the name.')
    S = pn.shots(tl, name, inf[name]["tick"]); A = [c for c in tl if c["sequence"] == name and c["track"][0] == "A" and not c["off"] and c["path"].startswith("/")]
    if not S or not A: sys.exit(f'"{name}" needs both picture and sound clips (nested sequences aren\'t read: export it and give the video file instead).')
    pc.ROOTS[:] = media; dur = max([s["end"] for s in S] + [c["end"] for c in A]); x = np.zeros(int(dur * SR) + SR, np.float32); lost = set()
    small = {}
    for p in {s["path"] for s in S} | {c["path"] for c in A if not os.path.exists(c["path"])}: small[p] = pc.versions(p)[0]
    def sound(c):
        p = c["path"] if os.path.exists(c["path"]) else small.get(c["path"]); sp = c["speed"] or 1
        if not p or not 0.5 <= sp <= 2: return c, None
        return c, pcm(p, c["src_in"], (c["end"] - c["start"]) * sp, ["-af", f"atempo={sp}"] if abs(sp - 1) > 0.001 else [])
    def still(k):
        t = k * step; s = next((s for s in S if s["at"] <= t < s["end"]), None); p = small.get(s["path"]) if s else None; f = os.path.join(d, f"f{k:05d}.jpg")
        if s and not p: lost.add(s["file"])
        if p: run("ffmpeg", "-v", "error", "-y", "-ss", f"{s['src'] + (t - s['at']) * (s['speed'] or 1):.3f}", "-i", p, "-frames:v", "1", "-vf", f"scale={wide}:-2", "-q:v", "3", f)
        return t, f if os.path.exists(f) else None
    with ThreadPoolExecutor(3) as ex:
        for c, y in ex.map(sound, A):
            if y is None or not len(y): lost.add(c["file"]); continue
            i = int(c["start"] * SR); y = y[:len(x) - i]; x[i:i + len(y)] += y
        F = list(ex.map(still, range(int(dur / step) + 1))) if step else []
    notes = ["text, graphics, nested sequences, effects and volume changes don't show"] + ([f"not on this drive, so missing here: {', '.join(sorted(lost)[:6])}"] if lost else [])
    edits = sorted({round(c[k], 3) for c in A for k in ("start", "end")})
    return dict(dur=dur, fps=1 / inf[name]["tick"], video=True, sound=True), x[:int(dur * SR)], [dict(shot=s["shot"], at=s["at"], end=s["end"]) for s in S], [f for f in F if f[1]], edits, notes

def read(video=None, prproj=None, name=None, step=1.0, wide=480, media=(), most=240, heard=None):
    """-> dict(dur, fps, words, shots, frames [(t, jpg)], edits (where the sound is cut; only known from a project), wav, dir, notes)"""
    paths()   # client pictures and sound: gone when the program ends, and after a crash at the next run
    for f in os.listdir(tempfile.gettempdir()):
        g = os.path.join(tempfile.gettempdir(), f)
        if f.startswith("shown_cut_") and os.path.isdir(g) and time.time() - os.path.getmtime(g) > 6 * 3600: shutil.rmtree(g, ignore_errors=True)
    d = tempfile.mkdtemp(prefix="shown_cut_"); atexit.register(shutil.rmtree, d, True)
    if step:
        if video: L = info(video)["dur"]
        else:
            import handover_check as hc
            L = max([c["end"] for c in hc.timeline(prproj, [name])[0]] or [0])
        step = max(step, round(L / most + 0.049, 1))   # a long cut gets fewer pictures a minute, never more than it can look at
    i, x, S, F, edits, notes = from_video(video, d, step, wide) if video else from_project(prproj, name, d, step, wide, list(media))
    wav = os.path.join(d, "cut.wav"); x = loud(x); save_wav(wav, x)
    return dict(i, words=heard if heard is not None else words([wav], d)[wav], shots=S, frames=F, edits=edits, wav=wav, dir=d, notes=notes, step=step, pcm=x)

def sentences(W):   # [[word, ...], ...]: ends at . ? ! (not "Mr." or "U.S.")
    out, cur = [], []
    for w in W:
        cur.append(w)
        if re.search(r"[.?!][\"')]*$", w["w"]) and not re.fullmatch(r"(Mr|Mrs|Ms|Dr|vs|St|No|[A-Z](\.[A-Z])*)\.", w["w"]): out.append(cur); cur = []
    return out + ([cur] if cur else [])
def line(ws): return " ".join(w["w"] for w in ws)
