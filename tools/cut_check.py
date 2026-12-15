# cut_check.py work_dir built.xml [--astra] [--write] [--recheck] [--batch 30]
# Listens to every cut in a scrub or rough cut built by build_scrub.py: does a take start or end in the middle of a word?
# The editor: "sometimes the word starts off of a clip being cut off". build_scrub.py already sets each edge at the real
# quiet in the sound; this is the check afterwards, on the sequence exactly as it plays (each take's sound clips).
#   (always)  a sound check: voice right at the first / last 30 ms of a take. Reliable on ends; on starts it also fires
#             on a breath or the director's cue, so starts are only listed for the editor's ear.
#   --astra   GPT-6.3 Astra (through the editor's Codex sign-in) hears the first and last 1.5 s of every take (only the
#             edges, to keep it cheap: about 5 minutes for 130 takes) and says, for each edge: ok,
#             first word cut / starts on another sound (a remnant of an earlier word or another voice), last word cut /
#             runs into the next word, and how much. On a blind test it found 10 of 12 planted problems with no false
#             alarms, and named the chopped word on real scrub cuts. Without Codex the sound check still runs.
#   --write   adds the fixes to work_dir/cut_fixes.json (seconds to move each edge); rebuild with the same build_scrub.py
#             command and it applies them, then run this again with --recheck (Astra hears only the takes it fixed).
#             Nothing in Premiere is touched.
# Writes built.cuts.json next to the XML. The clips sent to Astra are copies of client audio: made in a temp folder and
# deleted straight after. CUT_MODEL / CUT_EFFORT pick the model, CODEX_BIN the Codex program.
import glob, json, os, re, shutil, subprocess, sys, tempfile, time, urllib.parse
sys.stdout.reconfigure(line_buffering=True)   # progress shows while Astra listens
import xml.etree.ElementTree as ET
import numpy as np
from channels import lavs, pan

USAGE = "usage: cut_check.py work_dir built.xml [--astra] [--write] [--recheck] [--batch 30]"
args = sys.argv[1:]
if len(args) < 2 or args[0].startswith("-") or args[1].startswith("-"): sys.exit(USAGE)
W, XML = os.path.abspath(args[0]), os.path.abspath(args[1]); ASTRA, WRITE, RECHECK = "--astra" in args, "--write" in args, "--recheck" in args
try: BATCH = max(1, int(args[args.index("--batch") + 1])) if "--batch" in args else 30
except (IndexError, ValueError): sys.exit(USAGE)
MODEL = os.environ.get("CUT_MODEL", "gpt-6.3-astra"); EFFORT = os.environ.get("CUT_EFFORT", "medium"); SR = 16000; EDGE = 1.5
HOW = {"none": 0.0, "slight": 0.12, "part": 0.3, "most": 0.5}   # seconds to open an edge, by how much of the word is missing

# ---------- the takes as they play ----------
seq = ET.parse(XML).getroot().find(".//sequence")
tb = float(seq.findtext("rate/timebase") or 24); FPS = tb * 1000 / 1001 if (seq.findtext("rate/ntsc") or "").upper() == "TRUE" else tb
files = {}
for f in seq.iter("file"):
    if f.findtext("pathurl"): files[f.get("id")] = urllib.parse.unquote(re.sub(r"^file://(localhost)?", "", f.findtext("pathurl")))
man = {}
for m in glob.glob(XML[:-4] + ".pieces.json"): man.update(json.load(open(m)))
takes = json.load(open(os.path.join(W, "takes.json")))
def take_of(path, a, b):   # (line, take, src) for a sound clip: from the piece list, or by time in the recorder file
    pc = man.get(os.path.basename(path))
    if pc: return pc["line"], pc["take"], pc["src"]
    src = os.path.basename(path)
    best = max((t for t in takes if t["src"] == src), key=lambda t: min(b, t["end"]) - max(a, t["start"]), default=None)
    return (best["line"], best["take"], src) if best and min(b, best["end"]) > max(a, best["start"]) else None
groups, order = {}, []
for c in seq.find("media/audio").findall("track")[0].findall("clipitem"):   # A1: the dialogue
    f = c.find("file"); path = files.get(f.get("id")) if f is not None else None
    if not path or "/fo_wav/" in path or os.path.basename(path).startswith(("FO_", "roomtone")): continue
    a, b = int(c.findtext("in")) / FPS, int(c.findtext("out")) / FPS
    k = take_of(path, a, b)
    if not k: continue
    if k not in groups: groups[k] = []; order.append(k)
    groups[k].append((int(c.findtext("start")), path, a, b))
for k in order: groups[k].sort()

def pcm(path, a, b, band=False):
    own = [] if os.path.basename(path) in man else lavs(W, path)[:1]   # whole recorder file in the timeline: the lav it plays
    af = ",".join(([pan(own)] if own else []) + (["highpass=f=250,lowpass=f=8000"] if band else [])); af = ["-af", af] if af else []
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{a:.3f}", "-t", f"{b - a:.3f}", "-i", path, *af, "-ac", "1", "-ar", str(SR),
                          "-f", "s16le", "-"], capture_output=True).stdout
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768
def plays(k, band=False): return np.concatenate([pcm(p, a, b, band) for _, p, a, b in groups[k]] or [np.zeros(0, np.float32)])
def levels(x):
    m = len(x) // 160
    return 20 * np.log10(np.sqrt((x[:m * 160].reshape(m, 160) ** 2).mean(1)) + 1e-9) if m else np.zeros(0)
def quiet_runs(e, floor, above=8.0, frames=12):
    runs, i = [], 0
    while i < len(e):
        if e[i] < floor + above:
            j = i
            while j < len(e) and e[j] < floor + above: j += 1
            if j - i >= frames: runs.append((i, j))
            i = j
        else: i += 1
    return runs

# ---------- sound check ----------
rows = {}
for k in order:
    e = levels(plays(k, band=True))
    if len(e) < 20: continue
    fl = float(np.percentile(e, 10))
    rows[k] = dict(line=k[0], take=k[1], src=k[2], dur=round(len(e) * 0.01, 2),
                   sound_start="voice at the edge" if np.median(e[:3]) > fl + 12 else "ok",
                   sound_end="voice at the edge" if np.median(e[-3:]) > fl + 12 else "ok", e=e, floor=fl)
print(f"{len(rows)} takes in {os.path.basename(XML)}")

# ---------- Astra ----------
def codex_bin():   # same search as listen.py
    home = os.path.expanduser("~"); cands = [os.environ.get("CODEX_BIN"), shutil.which("codex")]
    for apps in ("/Applications", home + "/Applications"):
        cands += [apps + "/ChatGPT.app/Contents/Resources/codex-cli/bin/codex", apps + "/Codex.app/Contents/Resources/codex"]
        cands += sorted(glob.glob(apps + "/ChatGPT.app/Contents/Resources/*/bin/codex"))
    cands += ["/opt/homebrew/bin/codex", "/usr/local/bin/codex", home + "/.npm-global/bin/codex", home + "/.local/bin/codex"]
    return next((c for c in cands if c and os.path.isfile(c) and os.access(c, os.X_OK)), None)
def signed_out(c):
    try: o = subprocess.run([c, "login", "status"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError): return False
    return "not logged in" in (o.stdout + o.stderr).lower()
def no_tools():   # listening needs no tools: every MCP server in the Codex config off (the Premiere bridge included)
    cfg = os.path.join(os.environ.get("CODEX_HOME", os.path.expanduser("~/.codex")), "config.toml")
    heads = re.findall(r'^\s*\[mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\]', open(cfg).read(), re.M) if os.path.exists(cfg) else []
    return [x for n in sorted({q or b for q, b in heads}) for x in ("-c", f"mcp_servers.{n if re.fullmatch(r'[A-Za-z0-9_-]+', n) else json.dumps(n)}.enabled=false")]
SCHEMA = {"type": "object", "additionalProperties": False, "required": ["clips"], "properties": {"clips": {"type": "array", "items": {
    "type": "object", "additionalProperties": False, "required": ["clip", "start", "start_how_much", "start_note", "end", "end_how_much", "end_note"],
    "properties": {"clip": {"type": "string"},
                   "start": {"type": "string", "enum": ["ok", "first_word_cut", "starts_on_other_sound"]},
                   "start_how_much": {"type": "string", "enum": list(HOW)},
                   "end": {"type": "string", "enum": ["ok", "last_word_cut", "runs_into_next_word"]},
                   "end_how_much": {"type": "string", "enum": list(HOW)},
                   "start_note": {"type": "string"}, "end_note": {"type": "string"}}}}}}
PROMPT = ("This folder has the edges of {n} clips, takes of a founder's lines cut for a video edit: for each clip NN, "
          "NN_start.wav is its first 1.5 s and NN_end.wav its last 1.5 s, exactly as they play ({names}). Listen to every "
          "file directly with your own audio understanding (no speech-to-text or analysis software). For each clip, the "
          "START (from NN_start.wav, which begins where the clip begins): ok; first_word_cut (the clip begins after the first word had already started, so its "
          "first sound is missing); or starts_on_other_sound (it opens on the tail of an earlier word, a stray fragment or "
          "someone else's voice before the line). The END (from NN_end.wav, which stops where the clip stops): ok; last_word_cut (it stops before the last word finished); or "
          "runs_into_next_word (it ends on the start of another word or voice after the line). A breath, room sound or a "
          "silent pause at an edge is ok. how_much = none, slight (a consonant or less), part (part of a word), most (most "
          "of a word or more). start_note / end_note = a few words naming the word or sound at that edge (empty when ok). "
          "Reply with JSON clips = [{{clip, start, start_how_much, start_note, end, end_how_much, end_note}}], clip = NN. "
          "Do not open files outside this folder.")
heard = {}
if ASTRA and rows:
    C = codex_bin()
    if not C: print("Codex isn't on this Mac: sound check only (install the ChatGPT app and sign in for Astra).")
    elif signed_out(C): print(f"Codex is here but not signed in: sound check only. Open the ChatGPT app and sign in, or run: \"{C}\" login")
    else:
        ks = list(rows); off = no_tools(); calls = 0
        if RECHECK:   # after a rebuild with the fixes: only the takes that were fixed
            _p = os.path.join(W, "cut_fixes.json"); fixed = set(json.load(open(_p))) if os.path.exists(_p) else set()
            ks = [k for k in ks if f"{k[0]}|{k[1]}|{k[2]}" in fixed]; print(f"  Astra rechecks the {len(ks)} takes fixed last time")
        for bi in range(0, len(ks), BATCH):
            batch = ks[bi:bi + BATCH]; tmp = tempfile.mkdtemp(prefix="cutcheck_"); name = {}
            try:
                os.makedirs(os.path.join(tmp, "clips"))
                for i, k in enumerate(batch, 1):
                    x = plays(k); pk = float(np.abs(x).max()) or 1.0; nm = f"{i:02d}"; name[nm] = k; n = int(EDGE * SR)
                    for part, y in (("start", x[:n]), ("end", x[-n:])):   # same gain on both, so a quiet edge stays quiet
                        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(SR), "-ac", "1", "-i", "-", os.path.join(tmp, "clips", f"{nm}_{part}.wav")],
                                       input=(y / pk * 0.5 * 32767).astype(np.int16).tobytes(), check=True)
                json.dump(SCHEMA, open(os.path.join(tmp, "schema.json"), "w"))
                t0 = time.time()
                r = subprocess.run([C, "exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-C", os.path.join(tmp, "clips"),
                                    "-m", MODEL, "-c", f"model_reasoning_effort={EFFORT}", *off, "--output-schema", os.path.join(tmp, "schema.json"),
                                    PROMPT.format(n=len(batch), names=f"01_start.wav, 01_end.wav ... {len(batch):02d}_end.wav")],
                                   capture_output=True, text=True, timeout=1800, stdin=subprocess.DEVNULL)
                try: ans = json.loads(r.stdout[r.stdout.index("{"):r.stdout.rindex("}") + 1])
                except ValueError: print(f"  call {bi // BATCH + 1}: no answer from Codex (exit {r.returncode}): {(r.stderr or '').strip().splitlines()[-1:]}"); continue
                for a in ans.get("clips", []):
                    if a.get("clip") in name: heard[name[a["clip"]]] = a
                calls += 1; print(f"  Astra: {len(batch)} takes in {time.time() - t0:.0f} s")
            finally:
                shutil.rmtree(tmp, ignore_errors=True)   # copies of client audio: never left behind
        if not calls: print("Astra didn't answer (usually out of usage or offline): sound check only this time.")

# ---------- what to change ----------
def head_remnant(r):   # opens on another sound: start after the first quiet stretch in the first 1.5 s
    q = [x for x in quiet_runs(r["e"], r["floor"]) if 0 < x[0] and x[1] * 0.01 < 1.5]
    return round(q[0][1] * 0.01 - 0.1, 2) if q else None
def tail_runon(r):   # runs into the next word: stop in the last quiet stretch of the final 1.5 s
    n = len(r["e"]); q = [x for x in quiet_runs(r["e"], r["floor"]) if x[1] < n and (n - x[0]) * 0.01 < 1.5]
    return round(-((n - q[-1][0]) * 0.01 - 0.12), 2) if q else None
fixes, out = {}, []
for k, r in rows.items():
    a = heard.get(k); d_in = d_out = 0.0; why = []
    if a:
        if a["start"] == "first_word_cut": d_in = -max(HOW[a["start_how_much"]], 0.12); why.append(f"first word cut ({a['start_note']})")
        elif a["start"] == "starts_on_other_sound":
            h = head_remnant(r)
            if h: d_in = h; why.append(f"starts on another sound ({a['start_note']})")
            else: why.append(f"starts on another sound, no quiet gap to cut at: for the editor's ear ({a['start_note']})")
        if a["end"] == "last_word_cut": d_out = max(HOW[a["end_how_much"]], 0.12); why.append(f"last word cut ({a['end_note']})")
        elif a["end"] == "runs_into_next_word":
            tr = tail_runon(r)
            if tr: d_out = tr; why.append(f"runs into the next word ({a['end_note']})")
            else: why.append(f"runs into the next word, no quiet gap to cut at: for the editor's ear ({a['end_note']})")
    else:
        if r["sound_end"] != "ok": d_out = 0.3; why.append("voice right at the end (sound check)")
        if r["sound_start"] != "ok": why.append("voice right at the start (sound check; often a breath or a cue): for the editor's ear")
    r.update(astra=a, move_in=round(d_in, 2), move_out=round(d_out, 2), why=why)
    if d_in or d_out: fixes[f"{k[0]}|{k[1]}|{k[2]}"] = (d_in, d_out, why)
    if why: out.append(f"  {k[0]} take {k[1]}: " + "; ".join(why) + (f"  -> in {d_in:+.2f} s" if d_in else "") + (f"  -> out {d_out:+.2f} s" if d_out else ""))
json.dump([{x: v for x, v in r.items() if x not in ("e", "floor")} for r in rows.values()], open(XML[:-4] + ".cuts.json", "w"), indent=1)
print(f"{'Astra and the sound check' if heard else 'Sound check'}: {len(out)} of {len(rows)} takes to look at, {len(fixes)} with a fix")
if heard:
    n = lambda f, v: sum(1 for a in heard.values() if a[f] == v)
    print(f"  Astra heard {len(heard)} takes: {n('start', 'first_word_cut')} first words cut, {n('end', 'last_word_cut')} last words cut, "
          f"{n('start', 'starts_on_other_sound')} start on another sound, {n('end', 'runs_into_next_word')} run into the next word")
print("\n".join(out) if out else "  every cut is clean")
if WRITE and fixes:
    p = os.path.join(W, "cut_fixes.json"); cur = json.load(open(p)) if os.path.exists(p) else {}
    for key, (di, do, why) in fixes.items():   # adds to what earlier checks already moved
        old = cur.get(key, {}); cur[key] = {"in": round(old.get("in", 0.0) + di, 2), "out": round(old.get("out", 0.0) + do, 2), "why": "; ".join(why)}
    json.dump(cur, open(p + ".tmp", "w"), indent=1); os.replace(p + ".tmp", p)
    print(f"Wrote {len(fixes)} fixes to {p}: rebuild with the same build_scrub.py command (it applies them), then run this again.")
elif fixes: print("Add --write to save these fixes for the next build.")
