# listen.py work_dir [--lines L01,L07] [--redo] [--batch 24]   -> work_dir/listen.json
# Optional listening pass for the scrub card. GPT-6.3 Astra (through the editor's own Codex sign-in) listens to every
# take and writes, per take: a short note for the label, a 1-10 score, and every problem it hears with the second it
# happens (another voice, background noise, hum, mic bump, stumble, distortion, dropout, cut off, reworded line, flat
# energy); per line: its two best options. build_scrub.py puts the note and options on the take labels, ppro_markers.py
# puts the problems on the scrub as orange markers. It never changes the picks: pick.py still ranks.
#
# Why (tested Dec 2026, blind, on two past projects): on 22 lines with the editor's own picks, the editor's take was in
# Astra's two options on 14 (pick.py's top two: 15) and in one or the other on 17, so the card shows both. Its notes
# catch what the numbers miss: the crew's guide reads mixed in with the founder's takes, crew chatter before a read,
# clipped words, reworded lines and wrong lines, and it caught a planted voice, distortion, dropout and mic bump to
# within half a second. It missed a quiet phone ring and a passing car, once reported a knock that wasn't there, and
# can judge the same take differently on another run, so its notes are suggestions ("Astra heard..."), not facts.
#
# Cost: 1 to 2K tokens per take when the takes go in batches (20 to 40K per call of about 20 takes, 1 to 2 minutes).
# It sends the takes' audio (only the takes) to OpenAI. The notes stay in work_dir, which is never committed. Codex runs
# read-only with every MCP server off, in a temp folder holding only the clips; its read-only sandbox could still read
# other files, so the prompt tells it not to, and it never has a reason to.
# Audio: the recorder file from sources.json (AUDIO_DIR=folder if the recorder files moved), else the synced camera's
# audio (sync_a_ok.jsonl / sync_b_ok.jsonl, or work_dir/audio_A/<camera clip>.wav). Each take is cut with 0.3 s of air,
# from the speaker's own channel (the loudest), at the same level for every take.
# SHOWN_LISTEN_OFF=1 turns it off. CODEX_BIN=path picks the Codex program, LISTEN_MODEL / LISTEN_EFFORT the model.
import glob, json, os, random, re, shutil, subprocess, sys, tempfile, time, wave
import numpy as np
from channels import lavs

USAGE = "usage: listen.py work_dir [--lines L01,L07] [--redo] [--batch 24]"
if os.environ.get("SHOWN_LISTEN_OFF"): print("Listening pass is off (SHOWN_LISTEN_OFF)"); sys.exit(0)
args = sys.argv[1:]
if not args or args[0].startswith("-"): sys.exit(USAGE)
W = os.path.abspath(args[0]); REDO = "--redo" in args
def opt(name, default):
    if name not in args: return default
    i = args.index(name) + 1
    if i >= len(args) or args[i].startswith("-"): sys.exit(USAGE)
    return args[i]
ONLY = set(opt("--lines", "").split(",")) - {""} or None
try: BATCH = max(1, int(opt("--batch", "24")))
except ValueError: sys.exit(USAGE)
MODEL = os.environ.get("LISTEN_MODEL", "gpt-6.3-astra"); EFFORT = os.environ.get("LISTEN_EFFORT", "medium")
PAD, SR = 0.3, 16000
OUT = os.path.join(W, "listen.json")
J = lambda n: json.load(open(os.path.join(W, n)))
TYPES = ["background_noise", "other_voice", "stumble", "wording_change", "cut_off", "mic_bump", "wind", "distortion",
         "dropout", "hum", "energy", "other"]

def codex_bin():   # any Mac: the ChatGPT app's own copy, the Codex app, or the Codex CLI from Homebrew or npm
    home = os.path.expanduser("~"); cands = [os.environ.get("CODEX_BIN"), shutil.which("codex")]
    for apps in ("/Applications", home + "/Applications"):
        cands += [apps + "/ChatGPT.app/Contents/Resources/codex-cli/bin/codex", apps + "/Codex.app/Contents/Resources/codex"]
        cands += sorted(glob.glob(apps + "/ChatGPT.app/Contents/Resources/*/bin/codex"))
    cands += ["/opt/homebrew/bin/codex", "/usr/local/bin/codex", home + "/.npm-global/bin/codex", home + "/.local/bin/codex"]
    for c in cands:
        if c and os.path.isfile(c) and os.access(c, os.X_OK): return c
    sys.exit("Codex isn't on this Mac, so there are no Astra notes this time (the scrub builds without them). To add them: "
             "install the ChatGPT app and sign in, or set CODEX_BIN=path. Nothing was sent.")

def signed_out(c):   # True only when Codex says so; if it can't tell, the call below reports what went wrong
    try: o = subprocess.run([c, "login", "status"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError): return False
    return "not logged in" in (o.stdout + o.stderr).lower()

def no_tools():   # listening needs no tools: switch off every MCP server in the Codex config (Premiere bridge included)
    cfg = os.path.join(os.environ.get("CODEX_HOME", os.path.expanduser("~/.codex")), "config.toml")
    heads = re.findall(r'^\s*\[mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\]', open(cfg).read(), re.M) if os.path.exists(cfg) else []
    names = {q or b for q, b in heads}
    return [x for n in sorted(names) for x in ("-c", f"mcp_servers.{n if re.fullmatch(r'[A-Za-z0-9_-]+', n) else json.dumps(n)}.enabled=false")]

_dur, _chn = {}, {}
def probe(p):
    if p not in _dur:
        o = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channels:format=duration",
                            "-of", "json", p], capture_output=True, text=True)
        d = json.loads(o.stdout or "{}")
        _dur[p] = float(d.get("format", {}).get("duration") or 0); _chn[p] = int((d.get("streams") or [{}])[0].get("channels") or 0)
    return _dur[p], _chn[p]

SRC = {os.path.basename(p): p for p in (J("sources.json") if os.path.exists(os.path.join(W, "sources.json")) else [])}
SYNC = []
for cam in ("a", "b"):
    p = os.path.join(W, f"sync_{cam}_ok.jsonl")
    for l in (open(p) if os.path.exists(p) else []):
        if l.startswith("{"): SYNC.append((cam.upper(), json.loads(l)))

def audio_for(tk):   # (file, offset): the take is at tk start + offset in that file
    src = tk["src"]; p = SRC.get(src)
    if p and os.path.exists(p): return p, 0.0
    if os.environ.get("AUDIO_DIR") and os.path.exists(os.path.join(os.environ["AUDIO_DIR"], src)): return os.path.join(os.environ["AUDIO_DIR"], src), 0.0
    for cam, r in SYNC:
        if os.path.basename(r["other"]) != src: continue
        stem = os.path.splitext(os.path.basename(r["ref"]))[0]
        for c in (r["ref"], os.path.join(W, f"audio_{cam}", stem + ".wav")):
            if os.path.exists(c):
                d, ch = probe(c); a = tk["start"] + r["offset_s"]
                if ch and a - PAD >= 0 and tk["end"] + r["offset_s"] + PAD <= d: return c, r["offset_s"]
    return None, None

def cut(tk, out):   # the take, 0.3 s of air each side, speaker's own channel (the loudest, of the lavs in channels.json when set), peak -6 dB, 16 kHz mono
    path, off = audio_for(tk)
    if not path: return None
    _, ch = probe(path); s0 = max(0.0, tk["start"] + off - PAD); du = tk["end"] - tk["start"] + 2 * PAD
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{s0:.3f}", "-t", f"{du:.3f}", "-i", path, "-map", "0:a:0", "-ar", str(SR),
                          "-f", "s16le", "-"], capture_output=True).stdout
    if not raw or not ch: return None
    x = np.frombuffer(raw[: len(raw) // (2 * ch) * 2 * ch], np.int16).reshape(-1, ch).astype(np.float64)
    lv = (x ** 2).mean(0); y = x[:, max(lavs(W, path) or range(ch), key=lambda c: lv[c])]; y = y * (0.5 * 32767 / max(1.0, np.abs(y).max()))
    with wave.open(out, "wb") as f: f.setnchannels(1); f.setsampwidth(2); f.setframerate(SR); f.writeframes(y.astype(np.int16).tobytes())
    return s0 - off   # clip start in recorder time

def schema(path):
    prob = {"type": "object", "additionalProperties": False, "required": ["type", "at_s", "what"],
            "properties": {"type": {"type": "string", "enum": TYPES}, "at_s": {"type": "number"}, "what": {"type": "string"}}}
    take = {"type": "object", "additionalProperties": False, "required": ["take", "note", "score", "problems"],
            "properties": {"take": {"type": "string"}, "note": {"type": "string"}, "score": {"type": "integer"},
                           "problems": {"type": "array", "items": prob}}}
    line = {"type": "object", "additionalProperties": False, "required": ["q", "options", "takes"],
            "properties": {"q": {"type": "string"}, "options": {"type": "array", "items": {"type": "string"}}, "takes": {"type": "array", "items": take}}}
    json.dump({"type": "object", "additionalProperties": False, "required": ["lines"], "properties": {"lines": {"type": "array", "items": line}}}, open(path, "w"))

PROMPT = ("This folder has {n} subfolders, {qs}. Each holds recorded takes (A.wav, B.wav, ...) of one scripted line from a "
          "founder's video shoot. Script lines: {scripts}. Listen to every take directly with your own audio understanding "
          "(do not use speech-to-text or audio-analysis software). You are writing an editor's scrub card. For each take give: "
          "note (at most 8 words, for the on-screen label), score (1 to 10, how usable it is in the final cut), and problems: "
          "every problem you hear, with at_s = seconds from the start of that file and a few words on what it is. Look for "
          "background noise, another voice, stumble or hesitation, wording change, cut off, mic bump or handling noise, wind, "
          "distortion or clipping, dropout, hum, flat or wrong energy, or anything else. An empty list if the take is clean. "
          "Name each take by its file name without .wav (take = \"A\"). Then options: the best two takes for the editor to choose from, best first (one if there is only one take). "
          "Do not open any files outside this folder.")

def ident(tk): return [tk["src"], round(tk["start"], 2), round(tk["end"], 2)]
def label(i): return chr(65 + i) if i < 26 else chr(65 + i // 26 - 1) + chr(65 + i % 26)   # A..Z, then AA, AB, ...

def main():
    takes = J("takes.json")
    script = {l["line"]: l.get("text", "") for l in (J("lines.json") if os.path.exists(os.path.join(W, "lines.json")) else [])}
    done = json.load(open(OUT)) if os.path.exists(OUT) else {}
    done.setdefault("lines", {})
    done["about"] = "Astra listening notes from tools/listen.py: suggestions to check by ear, not facts. t = seconds into the take."
    by = {}
    for t in takes:
        if ONLY and t["line"] not in ONLY: continue
        by.setdefault(t["line"], []).append(t)
    todo = []
    for L in sorted(by):
        have = done["lines"].get(L, {}).get("takes", {})
        silent = done["lines"].get(L, {}).get("no_audio", [])
        if REDO or any(have.get(str(t["take"]), {}).get("id") != ident(t) and ident(t) not in silent for t in by[L]): todo.append(L)
    if not todo: print("Every take already has notes (--redo to listen again)."); return
    batches, cur, n = [], [], 0
    for L in todo:
        if cur and n + len(by[L]) > BATCH: batches.append(cur); cur, n = [], 0
        cur.append(L); n += len(by[L])
    if cur: batches.append(cur)
    C = codex_bin(); tools_off = no_tools()
    if signed_out(C): sys.exit("Codex is on this Mac but not signed in, so there are no Astra notes this time (the scrub builds "
                               f"without them). Open the ChatGPT app and sign in, or run: \"{C}\" login. Nothing was sent.")
    print(f"{sum(len(by[L]) for L in todo)} takes on {len(todo)} lines, {len(batches)} call(s) to {MODEL}"); answered = 0
    for bi, lines in enumerate(batches, 1):
        tmp = tempfile.mkdtemp(prefix="listen_"); key = {}; noaudio = {}
        try:
            for qi, L in enumerate(lines, 1):
                q = f"q{qi}"; os.makedirs(os.path.join(tmp, "takes", q)); ts = list(by[L]); random.Random(L).shuffle(ts); key[q] = (L, {})
                for i, tk in enumerate(ts):
                    lab = label(i); at = cut(tk, os.path.join(tmp, "takes", q, lab + ".wav"))
                    if at is None:
                        print(f"  {L} take {tk['take']}: no audio found for {tk['src']}, skipped"); noaudio.setdefault(L, []).append(ident(tk)); continue
                    key[q][1][lab] = (tk, at)
            key = {q: v for q, v in key.items() if v[1]}
            if not key: continue
            scripts = " ".join(f'{q}: "{script.get(L) or next(iter(m.values()))[0].get("script", "")}"' for q, (L, m) in key.items())
            schema(os.path.join(tmp, "schema.json"))
            prompt = PROMPT.format(n=len(key), qs=", ".join(key), scripts=scripts)
            t0 = time.time()
            r = subprocess.run([C, "exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-C", os.path.join(tmp, "takes"),
                                "-m", MODEL, "-c", f"model_reasoning_effort={EFFORT}", *tools_off,
                                "--output-schema", os.path.join(tmp, "schema.json"), prompt],
                               capture_output=True, text=True, timeout=1200)
            tok = re.search(r"tokens used\s*\n\s*([\d,]+)", r.stderr or "")
            try: ans = json.loads(r.stdout[r.stdout.index("{"):])
            except ValueError:
                print(f"  call {bi}: no answer from Codex (exit {r.returncode}): {(r.stderr or '').strip().splitlines()[-1:]}"); continue
            for ln in ans.get("lines", []):
                if ln.get("q") not in key: continue
                L, m = key[ln["q"]]; rec = done["lines"][L] = {"takes": {}, "no_audio": noaudio.get(L, [])}
                for tkn in ln.get("takes", []):
                    if tkn.get("take") not in m: continue
                    tk, at = m[tkn["take"]]; dur = tk["end"] - tk["start"] + 2 * PAD
                    rec["takes"][str(tk["take"])] = dict(id=ident(tk), note=tkn["note"].strip(), score=int(tkn["score"]),
                        problems=[dict(type=p["type"], t=round(at + min(max(p["at_s"], 0), dur) - tk["start"], 2), what=p["what"].strip())
                                  for p in tkn.get("problems", [])])
                good = lambda k: rec["takes"].get(str(k), {}).get("score", 0) >= 6   # no "OPTION 2" on a take it scored 1/10
                rec["options"] = list(dict.fromkeys(m[o][0]["take"] for o in ln.get("options", []) if o in m and good(m[o][0]["take"])))[:2]
                print(f"  {L}: options {', '.join('take %d' % k for k in rec['options'])}")
            answered += 1; done["model"] = MODEL; done["made"] = time.strftime("%Y-%m-%d %H:%M")
            json.dump(done, open(OUT + ".tmp", "w"), indent=1); os.replace(OUT + ".tmp", OUT)
            print(f"  call {bi}/{len(batches)}: {sum(len(v[1]) for v in key.values())} takes, {time.time() - t0:.0f} s, {tok.group(1) if tok else '?'} tokens")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)   # the clips are copies of client audio: never left behind
    if not answered:   # signed out, out of usage or offline: nothing breaks, the scrub just has no Astra notes this time
        sys.exit("No notes this time: Codex didn't answer (the reason is above: usually out of usage, offline, or the model "
                 f"isn't on this account; LISTEN_MODEL= picks another). The scrub builds without them; run listen.py again "
                 "later and it listens only to the lines still missing notes.")
    print(f"Notes in {OUT}")

if __name__ == "__main__":
    main()
