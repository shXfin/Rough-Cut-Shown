# cut_timing.py: how tight does this editor cut? Measured on cuts they finished, and used by the next rough cut.
#   cut_timing.py learn <finished.mp4>...              measure finished cuts and remember them (only cuts the EDITOR made and names)
#   cut_timing.py learn --sequence <project.prproj> "<Sequence>"     the same from a saved project
#   cut_timing.py show                                 what is remembered, and the numbers builds use
#   cut_timing.py compare <cut.mp4>                    this cut against the remembered timing (or --sequence ... as above); saves nothing
#   cut_timing.py forget <number|all>                  take one cut (or everything) out again
# What it measures: the quiet between two sentences, the longest stops left inside a sentence, long holds, shot lengths and where
# picture cuts fall. Quiet is the time between the end of one word and the start of the next, from the transcript; on a cut
# with clean sound it was checked against the real silence (within 0.05 s on a typical pause).
# What uses it: build_scrub.py --rough-cut, from MIN_CUTS cuts and MIN_PAUSES pauses on. It sets the air between two lines and how long a stop inside a line
# may stay. Every cut counts the same, however long it is. It only ever changes quiet: the word edges still come from the
# sound itself, and the numbers stay inside safe limits. The hold at a section change stays what the editor asked for
# (SECTION_HOLD). SHOWN_TIMING_OFF=1 builds with the house numbers. What the editor asks for now always wins.
# Kept in .shown-editor/timing.json beside the checkout (or next to SHOWN_MEMORY_DB): private, on this Mac, never in Git. Only
# numbers, file and folder names are kept, no words and no pictures. Never learn from a cut an agent timed and no editor reworked.
import hashlib, json, os, re, shutil, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pathlib import Path

USAGE = open(__file__).read().split("\nimport ")[0].replace("# ", "")
MIN_CUTS, MIN_PAUSES = 3, 40
AIR, STOP = (0.20, 0.70), (0.20, 0.50)   # the least and the most a build may use, in seconds
def store(): return Path(os.environ.get("SHOWN_TIMING", Path(os.environ.get("SHOWN_MEMORY_DB", Path(__file__).resolve().parents[2] / ".shown-editor" / "x")).expanduser().parent / "timing.json")).expanduser()
def load():
    try: return json.loads(store().read_text())["cuts"]
    except (OSError, ValueError, KeyError): return []
def save(cuts):
    p = store(); p.parent.mkdir(mode=0o700, parents=True, exist_ok=True); t = p.with_suffix(".tmp"); t.write_text(json.dumps(dict(about="How this editor cuts, from tools/cut_timing.py. Private.", cuts=cuts), indent=1)); os.chmod(t, 0o600); os.replace(t, p)

def mid(v, q=50):   # percentile without numpy, so a build can read the timing with any Python
    v = sorted(v)
    if not v: return None
    k = (len(v) - 1) * q / 100; i = int(k); return v[i] + (v[min(i + 1, len(v) - 1)] - v[i]) * (k - i)
def measure(c):   # c from cut_read.read
    import cut_read as cr
    W, T, S, D = c["words"], cr.sentences(c["words"]), c["shots"], c["dur"]
    if len(W) < 10: return None
    between = [max(0.0, b[0]["start"] - a[-1]["end"]) for a, b in zip(T, T[1:])]
    inside = [b["start"] - a["end"] for t in T for a, b in zip(t, t[1:]) if b["start"] - a["end"] >= 0.15]
    cuts = [s["at"] for s in S[1:]]; gaps = [(a["end"], b["start"]) for a, b in zip([dict(end=0.0)] + W, W + [dict(start=D)])]
    def lead(t):   # frames from a picture cut to the next word, when the cut sits in a pause
        g = next((g for g in gaps if g[0] - 0.05 <= t <= g[1] + 0.05), None); return None if g is None else (g[1] - t) * c["fps"]
    L = [x for x in map(lead, cuts) if x is not None]; r = lambda x, n=2: None if x is None else round(x, n)
    return dict(seconds=r(D, 1), words=len(W), sentences=len(T), words_per_min=r(len(W) / D * 60, 0), pauses=len(between), between=r(mid(between)), between_low=r(mid(between, 25)), between_high=r(mid(between, 75)),
                inside=r(mid(inside, 75)), stops=len(inside), holds=sum(g > 1 for g in between), shots=len(S), shot=r(mid([s["end"] - s["at"] for s in S]), 1), cuts_in_pause=r(len(L) / len(cuts)) if cuts else None, frames_before_word=r(mid(L), 0),
                gaps=[r(x) for x in between], inner=[r(x) for x in inside])

def settings(cuts=None):   # what a build uses, or None: not enough learned yet, or switched off
    if os.environ.get("SHOWN_TIMING_OFF"): return None
    C = load() if cuts is None else cuts
    if len(C) < MIN_CUTS or sum(c["pauses"] for c in C) < MIN_PAUSES: return None
    lim = lambda x, k: round(min(max(x, k[0]), k[1]), 2)
    b = [c["between"] for c in C if c["pauses"] >= 3]; s = [c["inside"] for c in C if c["stops"] >= 3]
    if len(b) < MIN_CUTS: return None
    return dict(between=lim(mid(b), AIR), inside=lim(mid(s), STOP) if len(s) >= MIN_CUTS else None, cuts=len(C), pauses=sum(c["pauses"] for c in C))
def say(m): return (f"{m['between']:.2f} s between sentences (usually {m['between_low']:.2f} to {m['between_high']:.2f}), stops inside a sentence up to {m['inside'] or 0:.2f} s, {m['holds']} hold{'s' if m['holds'] != 1 else ''} over 1 s, "
                    f"{m['shots']} shots of about {m['shot']} s, {m['words_per_min']:.0f} words a minute" + (f", {m['cuts_in_pause'] * 100:.0f}% of picture cuts in a pause" if m["cuts_in_pause"] is not None else ""))

def sources(a):
    if "--sequence" in a:
        i = a.index("--sequence")
        if len(a) < i + 3: sys.exit(USAGE)
        return [(a[i + 2], dict(prproj=os.path.abspath(a[i + 1]), name=a[i + 2], media=[os.path.dirname(os.path.abspath(a[i + 1]))]), os.path.abspath(a[i + 1]))]
    what = lambda p: " / ".join([x for x in Path(p).parts[-4:-1] if not re.match(r"(?i)export|final|deliver|output|render|assets?$|volumes$|users$", x)][-1:] + [os.path.basename(p)])   # many are called "Asset 1.mp4"
    return [(what(os.path.abspath(p)), dict(video=os.path.abspath(p)), os.path.abspath(p)) for p in a]
def main(a):
    if not a or a[0] not in ("learn", "show", "compare", "forget"): sys.exit(USAGE)
    C = load()
    if a[0] == "forget":
        if len(a) < 2: sys.exit(USAGE)
        if a[1] == "all": save([]); print("Forgot every cut."); return
        if not a[1].isdigit() or not 1 <= int(a[1]) <= len(C): sys.exit(f"There are {len(C)} cuts: give a number from the list.")
        print("Forgot", C.pop(int(a[1]) - 1)["name"]); save(C)
    elif a[0] in ("learn", "compare"):
        import cut_read as cr
        if len(a) < 2: sys.exit(USAGE)
        todo = sources(a[1:]); many = [h["video"] for _, h, p in todo if "video" in h and os.path.isfile(p)]
        heard = cr.hear(many) if len(many) > 1 else {}
        for name, how, p in todo:
            if not os.path.isfile(p): print(f"{name}: not found"); continue
            t = time.time()
            try: c = cr.read(**how, step=None, heard=heard.get(p))
            except SystemExit as e: print(f"{name}: {e}"); continue
            shutil.rmtree(c["dir"], ignore_errors=True); m = measure(c)
            if not m or m["pauses"] < 3 or m["words_per_min"] < 100: print(f"{name}: too little talking to learn a rhythm from, skipped"); continue
            print(f"{name}: {say(m)}   ({time.time() - t:.0f} s)", flush=True)
            if a[0] == "learn":
                key = hashlib.md5(f"{p}|{how.get('name', '')}".encode()).hexdigest()[:12]; C = [x for x in C if x["key"] != key] + [dict(m, name=name, key=key, learned=time.strftime("%Y-%m-%d"))]; save(C)
            else:
                s = settings()
                if s: d = m["between"] - s["between"]; print(f"The editor usually leaves {s['between']:.2f} s between sentences: this cut is " + ("the same." if abs(d) < 0.06 else f"{abs(d):.2f} s {'looser' if d > 0 else 'tighter'}."))
        if a[0] == "compare": return
    for i, m in enumerate(C, 1): print(f"{i}. {m['name']} ({m['learned']}): {say(m)}")
    s = settings()
    print(f"\nFrom {s['cuts']} cuts and {s['pauses']} pauses, the next rough cut leaves {s['between']:.2f} s between lines" + (f" and shortens stops inside a line to {s['inside']:.2f} s." if s["inside"] else ".") if s
          else f"\nBuilds use the house numbers: {'the timing is switched off' if os.environ.get('SHOWN_TIMING_OFF') else f'it takes {MIN_CUTS} finished cuts with {MIN_PAUSES} pauses in all to learn from'} ({len(C)} so far).")

if __name__ == "__main__": main(sys.argv[1:])
