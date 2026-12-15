# take_check.py work_dir [--doubtful] [--lines L01,L07] [--redo] [--batch 20]   -> work_dir/take_check.json
# Finding takes (runbook step 6), after scrub.py and stumble.py: GPT-6.3 Astra (through the editor's own Codex sign-in)
# listens to every take, with 5 s of sound before it, and says what each really is: a full take, a
# flub (it breaks: stops mid-word, restarts, a swear or "sorry" inside), a part (only part of the line, said cleanly),
# a rehearsal (a repeat-after-me read right after someone says the line, no "action"), a line feed (someone else
# reading it) or not this line at all. Where Astra and the transcript disagree, the take is flagged: the scrub label
# shows Astra's word with a question mark ("FLUB?") and the list below is printed for the hand-over. It never
# changes takes.json, the picks or take_tags.json: the editor (or the agent, from the transcript) decides.
#
# Why (tested Dec 2026 on 81 attempts from a past shoot, labelled from a word-for-word transcript; the transcript
# matching alone calls all of them takes): Astra heard 50 of the 51 broken or partial attempts as not a full take
# (40 of them sure, which is what goes on a label) and called 27 of the 30 full takes full; only 1 full take got a
# sure flag. Its word for what an attempt is (flub, part, rehearsal) is looser than that yes or no: read it as a hint.
# --doubtful checks only the doubtful takes, to save usage: a yellow match, talking no word covers (stumble.py's
# unworded, 0.4 s or more), a line or part feed, much shorter or longer than the line's other takes, or another read
# of the same line ending less than 10 s before it. On the test it would have sent only 16 of the 29 broken attempts
# (without stumble.py's measurements), so the default is every take. Each answer records why a take was doubtful.
#
# Cost: about 1.3K tokens and 3 s per take in batches of 20 (the test: 81 takes, 4 calls, 4 minutes, 105K tokens).
# Only the takes' audio (with the 5 s before and 2 s after) and their script lines are sent to OpenAI; the clips are deleted after each batch
# and the answers stay in work_dir, which is never committed. Codex runs read-only with every MCP server off, in a temp folder holding only the clips.
# Without Codex (not installed, signed out, out of usage, offline) it says so and exits: nothing else changes.
# SHOWN_LISTEN_OFF=1 turns Astra off everywhere. CODEX_BIN, LISTEN_MODEL and LISTEN_EFFORT work as in listen.py.
import glob, json, os, re, shutil, statistics, subprocess, sys, tempfile, time, wave
import numpy as np
from channels import live_stream

USAGE = "usage: take_check.py work_dir [--doubtful] [--lines L01,L07] [--redo] [--batch 20]"
KINDS = ["take", "flub", "part", "rehearsal", "line_feed", "not_the_line"]
GROUP = {"take": "full", "part": "part"}   # everything else: not usable as the line
BEFORE, AFTER, SR = 5.0, 2.0, 16000

def opt(args, name, default):
    if name not in args: return default
    i = args.index(name) + 1
    if i >= len(args) or args[i].startswith("-"): sys.exit(USAGE)
    return args[i]

def codex_bin():   # same search as listen.py: the ChatGPT app's own copy, the Codex app, or the Codex CLI
    home = os.path.expanduser("~"); cands = [os.environ.get("CODEX_BIN"), shutil.which("codex")]
    for apps in ("/Applications", home + "/Applications"):
        cands += [apps + "/ChatGPT.app/Contents/Resources/codex-cli/bin/codex", apps + "/Codex.app/Contents/Resources/codex"]
        cands += sorted(glob.glob(apps + "/ChatGPT.app/Contents/Resources/*/bin/codex"))
    cands += ["/opt/homebrew/bin/codex", "/usr/local/bin/codex", home + "/.npm-global/bin/codex", home + "/.local/bin/codex"]
    for c in cands:
        if c and os.path.isfile(c) and os.access(c, os.X_OK): return c
    sys.exit("Codex isn't on this Mac, so Astra didn't check the takes this time (nothing else changes). To add it: install "
             "the ChatGPT app and sign in, or set CODEX_BIN=path. Nothing was sent.")

def signed_out(c):
    try: o = subprocess.run([c, "login", "status"], capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError): return False
    return "not logged in" in (o.stdout + o.stderr).lower()

def no_tools():   # listening needs no tools: every MCP server in the Codex config off (Premiere bridge included)
    cfg = os.path.join(os.environ.get("CODEX_HOME", os.path.expanduser("~/.codex")), "config.toml")
    heads = re.findall(r'^\s*\[mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\]', open(cfg).read(), re.M) if os.path.exists(cfg) else []
    names = {q or b for q, b in heads}
    return [x for n in sorted(names) for x in ("-c", f"mcp_servers.{n if re.fullmatch(r'[A-Za-z0-9_-]+', n) else json.dumps(n)}.enabled=false")]

def ident(tk): return [tk["src"], round(tk["start"], 2), round(tk["end"], 2)]
def key(tk): return f'{tk["line"]}|{tk["take"]}'

def ours(tk, tags):   # what the transcript side currently says the take is
    t = (tags.get(key(tk)) or "").upper()
    if t in ("FLUB", "REHEARSAL", "PART"): return t.lower()
    if tk.get("off_mic") or tk.get("part_feed"): return "line_feed"
    return "take"

def disagrees(kind, our):   # usable as the whole line, part of it, or not at all: only a change of group is a flag
    return GROUP.get(kind, "skip") != GROUP.get(our, "skip")

def refresh(done, takes, tags):   # cached answers judged against the CURRENT tags and feed marks
    cur = {key(t): t for t in takes}
    for k, v in done["takes"].items():
        if k in cur and v.get("id") == ident(cur[k]): v["ours"] = ours(cur[k], tags); v["flag"] = disagrees(v["kind"], v["ours"])

def doubts(takes):   # {key: [reasons]} for the takes worth a listen
    out, by = {}, {}
    for t in takes: by.setdefault(t["line"], []).append(t)
    for L, ts in by.items():
        med = statistics.median(t["end"] - t["start"] for t in ts)
        for t in ts:
            why = []
            if t.get("flag") == "yellow": why.append("loose match to the script")
            if t.get("unworded", 0) >= 0.4: why.append(f'{t["unworded"]:.1f} s of talking no word covers')
            if t.get("off_mic"): why.append("marked a line feed")
            if t.get("part_feed"): why.append("marked a part feed")
            d = t["end"] - t["start"]
            if len(ts) > 2 and (d < 0.75 * med or d > 1.4 * med): why.append(f"{d:.1f} s against {med:.1f} s for this line")
            if any(o is not t and o["src"] == t["src"] and 0 <= t["start"] - o["end"] < 10 for o in ts): why.append("right after another read of the line")
            if why: out[key(t)] = why
    return out

class Audio:
    def __init__(self, W):
        sp = os.path.join(W, "sources.json")
        self.src = {os.path.basename(p): p for p in (json.load(open(sp)) if os.path.exists(sp) else [])}
        self.sync = []; self._d = {}
        for cam in ("a", "b"):
            p = os.path.join(W, f"sync_{cam}_ok.jsonl")
            for l in (open(p) if os.path.exists(p) else []):
                if l.startswith("{"): self.sync.append((cam.upper(), json.loads(l)))
        self.W = W
    def dur(self, p):
        if p not in self._d:
            o = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", p], capture_output=True, text=True)
            self._d[p] = float(json.loads(o.stdout or "{}").get("format", {}).get("duration") or 0)
        return self._d[p]
    def find(self, tk):   # (file, offset): the take sits at tk start + offset in that file
        p = self.src.get(tk["src"])
        if p and os.path.exists(p): return p, 0.0
        a = os.environ.get("AUDIO_DIR")
        if a and os.path.exists(os.path.join(a, tk["src"])): return os.path.join(a, tk["src"]), 0.0
        for cam, r in self.sync:
            if os.path.basename(r["other"]) != tk["src"]: continue
            stem = os.path.splitext(os.path.basename(r["ref"]))[0]
            for c in (r["ref"], os.path.join(self.W, f"audio_{cam}", stem + ".wav")):
                if os.path.exists(c) and 0 <= tk["start"] + r["offset_s"] and tk["end"] + r["offset_s"] <= self.dur(c): return c, r["offset_s"]
        return None, None
    def cut(self, tk, out):   # 5 s before to 2 s after, every channel mixed (to hear the crew too), peak -6 dB
        path, off = self.find(tk)
        if not path: return None
        s0 = max(0.0, tk["start"] + off - BEFORE); du = tk["end"] + off + AFTER - s0
        raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{s0:.3f}", "-t", f"{du:.3f}", "-i", path, "-map", f"0:a:{live_stream(path)}", "-ac", "1",
                              "-ar", str(SR), "-f", "s16le", "-"], capture_output=True).stdout
        if not raw: return None
        y = np.frombuffer(raw[: len(raw) // 2 * 2], np.int16).astype(np.float64); y = y * (0.5 * 32767 / max(1.0, np.abs(y).max()))
        with wave.open(out, "wb") as f: f.setnchannels(1); f.setsampwidth(2); f.setframerate(SR); f.writeframes(y.astype(np.int16).tobytes())
        return tk["start"] + off - s0   # where the take starts inside the clip

PROMPT = ("This folder has {n} audio clips from a founder's video shoot. Each clip holds one attempt at a scripted line, "
          "with a few seconds of sound before and after it. For each clip you get the script line and where the attempt "
          "sits in the clip:\n{items}\n"
          "Listen to every clip directly with your own audio understanding (do not use speech-to-text or audio-analysis "
          "software) and say what the attempt is. kind: \"take\" = the whole line read through by the person on camera, "
          "usable even if worded a little differently; \"flub\" = the attempt breaks: it stops mid-word or mid-sentence, the "
          "speaker restarts inside it, swears, laughs it off or says sorry; \"part\" = only part of the line, said cleanly on "
          "its own (a pickup); \"rehearsal\" = a repeat-after-me read right after someone else says the line, with no "
          "\"action\" call in between; \"line_feed\" = someone other than the person on camera reads it (quieter, off mic, "
          "often the director or cameraman); \"not_the_line\" = chatter or a different line. sure = false when you can't "
          "tell. why: at most 12 words on what you heard. restart_at: seconds into the clip of every restart or break "
          "(empty if none). Name each clip by its file name without .wav. Do not open any files outside this folder.")

def schema(path):
    c = {"type": "object", "additionalProperties": False, "required": ["clip", "kind", "sure", "why", "restart_at"],
         "properties": {"clip": {"type": "string"}, "kind": {"type": "string", "enum": KINDS}, "sure": {"type": "boolean"},
                        "why": {"type": "string"}, "restart_at": {"type": "array", "items": {"type": "number"}}}}
    json.dump({"type": "object", "additionalProperties": False, "required": ["clips"],
               "properties": {"clips": {"type": "array", "items": c}}}, open(path, "w"))

def main(args):
    if os.environ.get("SHOWN_LISTEN_OFF"): print("Astra is off (SHOWN_LISTEN_OFF): no take check this time."); return
    if not args or args[0].startswith("-"): sys.exit(USAGE)
    W = os.path.abspath(args[0]); OUT = os.path.join(W, "take_check.json")
    only = set(opt(args, "--lines", "").split(",")) - {""}
    try: batch = max(1, int(opt(args, "--batch", "20")))
    except ValueError: sys.exit(USAGE)
    model = os.environ.get("LISTEN_MODEL", "gpt-6.3-astra"); effort = os.environ.get("LISTEN_EFFORT", "medium")
    takes = json.load(open(os.path.join(W, "takes.json")))
    lp = os.path.join(W, "lines.json"); script = {l["line"]: l.get("text", "") for l in (json.load(open(lp)) if os.path.exists(lp) else [])}
    tp = os.path.join(W, "take_tags.json"); tags = json.load(open(tp)) if os.path.exists(tp) else {}
    done = json.load(open(OUT)) if os.path.exists(OUT) else {}
    done.setdefault("takes", {})
    done["about"] = ("Astra's take check from tools/take_check.py: what it heard each doubtful take to be. A suggestion to "
                     "check by ear, never a fact; flag = it disagrees with the transcript. restart_at = seconds into the take.")
    dz = doubts(takes); few = "--doubtful" in args
    todo = [t for t in takes if (key(t) in dz or not few) and (not only or t["line"] in only)
            and ("--redo" in args or done["takes"].get(key(t), {}).get("id") != ident(t))]
    print(f"{len(takes)} takes, {len(dz)} of them doubtful; {len(todo)} to check{' (doubtful only)' if few else ''}.")
    refresh(done, takes, tags)
    if not todo: save(done, OUT); report(done, takes, OUT); return
    C = codex_bin(); off = no_tools()
    if signed_out(C): sys.exit("Codex is on this Mac but not signed in, so Astra didn't check the takes this time (nothing "
                               f"else changes). Open the ChatGPT app and sign in, or run: \"{C}\" login. Nothing was sent.")
    au = Audio(W); answered = 0; batches = [todo[i:i + batch] for i in range(0, len(todo), batch)]
    for bi, part in enumerate(batches, 1):
        tmp = tempfile.mkdtemp(prefix="takecheck_"); clips = {}
        try:
            os.makedirs(os.path.join(tmp, "clips"))
            for tk in part:
                name = f"c{len(clips) + 1:02d}"; at = au.cut(tk, os.path.join(tmp, "clips", name + ".wav"))
                if at is None: print(f"  {tk['line']} take {tk['take']}: no audio found for {tk['src']}, skipped"); continue
                clips[name] = (tk, at)
            if not clips: continue
            items = "\n".join(f'{n}: "{tk.get("script") or script.get(tk["line"], "")}" - the attempt runs from {at:.1f} s to {at + tk["end"] - tk["start"]:.1f} s'
                              for n, (tk, at) in clips.items())
            schema(os.path.join(tmp, "schema.json")); t0 = time.time()
            try:
                r = subprocess.run([C, "exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-C", os.path.join(tmp, "clips"),
                                    "-m", model, "-c", f"model_reasoning_effort={effort}", *off, "--output-schema",
                                    os.path.join(tmp, "schema.json"), PROMPT.format(n=len(clips), items=items)],
                                   capture_output=True, text=True, timeout=1200, stdin=subprocess.DEVNULL)
            except (OSError, subprocess.SubprocessError) as e:
                print(f"  call {bi}: Codex didn't finish ({e.__class__.__name__}), the next batch goes on"); continue
            tok = re.search(r"tokens used\s*\n\s*([\d,]+)", r.stderr or "")
            try: ans = json.loads(r.stdout[r.stdout.index("{"):])
            except ValueError:
                print(f"  call {bi}: no answer from Codex (exit {r.returncode}): {(r.stderr or '').strip().splitlines()[-1:]}"); continue
            got = set()
            for c in ans.get("clips", []):
                if c.get("clip") not in clips or c.get("kind") not in KINDS or c["clip"] in got: continue
                got.add(c["clip"]); tk, at = clips[c["clip"]]; o = ours(tk, tags); k = c["kind"]
                done["takes"][key(tk)] = dict(id=ident(tk), kind=k, sure=bool(c.get("sure")), why=str(c.get("why", "")).strip(), ours=o,
                    doubt=dz.get(key(tk), []), flag=disagrees(k, o),
                    restart_at=[round(x - at, 2) for x in c.get("restart_at", []) if -1 <= x - at <= tk["end"] - tk["start"] + 1])
            if not got: print(f"  call {bi}: Codex answered but named none of the clips"); continue
            answered += 1; done["model"] = model; done["made"] = time.strftime("%Y-%m-%d %H:%M"); save(done, OUT)
            print(f"  call {bi}/{len(batches)}: {len(got)} of {len(clips)} takes answered, {time.time() - t0:.0f} s, {tok.group(1) if tok else '?'} tokens")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)   # the clips are copies of client audio: never left behind
    if not answered:
        sys.exit("Astra didn't check the takes this time: Codex didn't answer (the reason is above: usually out of usage, "
                 "offline, or the model isn't on this account; LISTEN_MODEL= picks another). Nothing else changes; run "
                 "take_check.py again later and it checks only the takes still missing.")
    report(done, takes, OUT)

def save(done, out):
    with open(out + ".tmp", "w") as f: json.dump(done, f, indent=1)
    os.replace(out + ".tmp", out)

def report(done, takes, out):
    cur = {key(t): t for t in takes}
    fl = [(k, v) for k, v in done["takes"].items() if v.get("flag") and k in cur and v["id"] == ident(cur[k])]
    if not fl: print("Astra agrees with the transcript on every take it checked."); return
    print(f"Astra disagrees on {len(fl)} take(s); the editor decides (scrub labels show it with a question mark):")
    for k, v in sorted(fl):
        L, n = k.split("|")
        print(f"  {L} take {n}: we say {v['ours'].replace('_', ' ')}, Astra hears {v['kind'].replace('_', ' ')}"
              f"{'' if v['sure'] else ' (not sure)'}: {v['why']}")
    print(f"Answers in {out}")

if __name__ == "__main__":
    main(sys.argv[1:])
