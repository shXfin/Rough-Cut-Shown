# handover_check.py: the one check that must pass before any scrub or rough cut goes to the editor.
#   handover_check.py <work_dir> <project.prproj> --scrub "Sequence name" ["Another sequence"]
#   handover_check.py <work_dir> <project.prproj> --roughcut "Sequence name"
#   handover_check.py <work_dir> note "L19,L30" "what was said and what it means" ["a few words for the screen"]     ("L02*" = line 2 and its alts)
# Save the project first (premiere_save): this reads the saved file. It changes nothing in Premiere.
# 1. Every script line and alt gets one status: full take, own words only, parts only, flubs or rehearsals only, never
#    recorded. From lines.json, takes.json and take_tags.json.
# 2. What was SAID against the script: numbers, names and the claim right after a number that no full take has, numbers and
#    names the script doesn't have, and stretches of script nobody said. These need the client's OK. (--roughcut: the
#    picked take in picks.json.)
# 3. A line with no full take is searched for in every transcript in work/words* (recorder and camera, crew talk too).
# 4. Silent clips: an audio clip in those sequences with no link to its sound. Premiere's XML import can leave some
#    (normal on the timeline, silent when played).
# 5. Holes: any stretch where no track plays anything. Sequences run clip to clip.
# 6. The Best 3 (the sequence with "best" in its name): how many versions of each line are in it, the ones inside long
#    one-shots too. More than 3, or fewer while usable takes are left over, needs a note saying why. So does a shot that is no take.
# 7. CHOICES: one note with what the agent added, left out or chose for the editor. It stops counting when the sequences change.
# 8. On screen (scrubs): the findings as editable text under the picture, so the editor sees them in the sequence too. It
#    writes the text (screen_notes.py) and prints the ppro_labels.py command; it passes once they are in the saved project.
#    SCRIPT DIFFERS needs the agent's own short words: the third part of a note. "-" = read, same meaning, nothing on screen.
# 9. Blur and shake: a scrub needs picture_check.json for its usable takes (or a note why not). A rough cut needs picture_check.py
#    --sequence passed for exactly the pictures it shows now.
# The comparison only finds WHERE to look. Read each flagged line's takes and write a note in plain words: the check fails until every
# flagged line has one, and a note stops counting when that line's takes change. Silent clips and holes can't be noted away.
# Result: work/handover_scrub.json or handover_roughcut.json, and the list for the chat in the .txt beside it. Paste
# that list into the chat. steps.py refuses "done" on the hand-over steps without a passed, up-to-date result.
import fnmatch, glob, gzip, hashlib, json, os, re, sys, time
import xml.etree.ElementTree as ET
import picture_notes, screen_notes

USAGE = open(__file__).read().split("\nimport ")[0].replace("# ", "")
BAD = {"FLUB", "REHEARSAL", "LINE FEED", "NOT THIS LINE"}
PLAN = set("alt alts alternate other another next second two film filmed filming shoot shooting shot record skip skipping left".split())
OWN = {"OWN WORDS", "IMPROV"}
STOP = set("""a an the and or but so if then than that this these those it its is are was were be been being am i im ive ill id you your youre
 he hes his him she her we weve were our us they them their to of in on at for from with by as into about up out over within around per more just now also very
 really do does did done dont have has had will would can could should not no yes oh ok okay well like what whats who how when where why which
 there theres here lets let go going gonna get got one all any some because cause my me mine too only even still""".split())
UNIT = dict(zip("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(), range(20)))
UNIT.update(zip("twenty thirty forty fifty sixty seventy eighty ninety".split(), range(20, 100, 10)))
MULT = {"hundred": 100, "thousand": 1e3, "k": 1e3, "million": 1e6, "billion": 1e9, "trillion": 1e12}

toks = lambda s: re.findall(r"\$?\d[\d,]*(?:\.\d+)?|[^\W\d_]+(?:['’][^\W\d_]+)*|%", s.replace("-", " "))
def clean(s):   # "200 ,000" (how Whisper writes it) -> 200,000; "$100M" -> $100 million
    s = re.sub(r"(\d)\s+,(?=\d{3})", r"\1,", s)
    return re.sub(r"(\d)(m|mm|mn|bn?)\b", lambda m: m[1] + (" million" if m[2].lower()[0] == "m" else " billion"), s, flags=re.I)
low = lambda w: re.sub(r"['’]", "", w.lower())
def stem(w):
    w = low(w)
    for e in ("ing", "ed", "es", "s"):
        if w.endswith(e) and len(w) - len(e) >= 4: w = w[:-len(e)]; break
    return w[:6].rstrip("e")
content = lambda s: [(w, stem(w)) for w in toks(s) if low(w) not in STOP and low(w) not in UNIT and low(w) not in MULT and len(w) > 1 and not w[0].isdigit() and w[0] not in "$%"]

def numbers(s):   # "$40 million", "forty million" and "40,000,000" are the same number; "hundreds of thousands" is its own
    out, t, i = [], [low(x) for x in toks(clean(s))], 0
    while i < len(t):
        w = t[i]
        if w in ("hundreds", "thousands", "millions", "billions", "dozens"):
            if t[i + 1:i + 2] == ["of"] and t[i + 2:i + 3] and t[i + 2] in ("thousands", "millions", "billions"): w += " of " + t[i + 2]; i += 2
            out.append(w); i += 1; continue
        j, total, cur, seen, small = i, 0, 0, False, True
        while j < len(t):
            x = t[j]
            if re.match(r"\$?\d", x):
                if seen and cur: break
                cur = float(x.strip("$").replace(",", "")); seen = True; small = False
            elif x in UNIT and not (cur and (cur % 10 or UNIT[x] >= 10) and cur % 100): cur += UNIT[x]; seen = True; small = small and x in ("one", "zero")
            elif x in MULT and (seen or j > i or (i and t[i - 1] in ("a", "one"))):
                cur = (cur or 1) * MULT[x]; seen = True; small = False
                if MULT[x] >= 1000: total += cur; cur = 0
            elif x == "and" and seen and j + 1 < len(t) and t[j + 1] in UNIT and (total or cur >= 100): pass
            else: break
            j += 1
        if seen and not small: v = total + cur; out.append(f"{int(v):,}" if v == int(v) else f"{v:,}"); i = j   # "part one" is not a number worth checking
        else: i = max(j, i + 1)
    return out
def names(s):   # capitalised words that don't start a sentence
    out = []
    for sent in re.split(r"(?<=[.!?:])\s+|[\"“”]", s):
        w = re.findall(r"(?<![\d\w])[^\W\d_]+(?:['’][^\W\d_]+)*", sent)
        out += [re.sub(r"['’]s$", "", x) for x in w[1:] if x[0].isupper() and not re.match(r"I(['’]|$)", x)]
    return [x for x in out if len(x) > 1 and low(x) not in STOP and x not in ("God", "Jesus", "Christ")]
def spoken(name, text):   # "BigBank" = "Big Bank", "Anna" = "Anna's"
    n, t = low(name), re.sub(r"['’]", "", text.lower())
    return bool(re.search(rf"\b{re.escape(n)}(s|es)?\b", t)) or (len(n) >= 6 and n in re.sub(r"[^\w]", "", t))
def claims(s):   # what a number counts: the two content words right after it ("20,000 customers", "5 million monthly users")
    out = []
    for part in re.split(r"(?<=[.!?;])\s+", clean(s)):
        t, left = toks(part), 0
        for i, w in enumerate(t):
            if w[0].isdigit() or w[0] == "$" or low(w) in MULT or (low(w) in UNIT and low(w) != "one"): left = 2
            elif left and content(w): out += content(w); left -= 1
    return out

def load(work, name, default=None):
    p = os.path.join(work, name)
    return json.load(open(p)) if os.path.exists(p) else default
num = lambda L: (re.match(r"L?0*(\w+)", L) or [L, L])[1]
def title(l):
    L = l["line"]; return f"{l.get('beat', '')}, line {num(L)}" + (" " + L.split(" ", 1)[1] if " " in L else "")
plural = lambda n, w: f"{n} {w}" + ("" if n == 1 else "s")
clock = lambda s: f"{int(s // 60)}:{s % 60:04.1f}"

def check_lines(work, rough):
    lines, takes, tags = load(work, "lines.json"), load(work, "takes.json"), load(work, "take_tags.json", {})
    if lines is None or takes is None: sys.exit(f"{work} needs lines.json and takes.json")
    if isinstance(lines, dict): lines = list(lines.values())
    by = {}
    for t in takes: by.setdefault(t["line"], []).append(t)
    picks = {p["line"]: p for p in (load(work, "picks.json", []) if rough else [])}
    script = " ".join(l["text"] for l in lines); script_names = " ".join(re.sub(r"([a-z])([A-Z])", r"\1 \2", w) for w in script.split()) + " " + script
    res = []
    for l in lines:
        L, T, groups = l["line"], by.get(l["line"], []), {"full": [], "own": [], "part": [], "bad": []}
        for t in T:
            g = tags.get(f"{L}|{t['take']}", "")
            groups["own" if g in OWN else "part" if g == "PART" or (t.get("partial") and not g) else
                   "bad" if g in BAD or t.get("off_mic") or t.get("part_feed") else "full"].append(t)
        status = "full take" if groups["full"] else "own words only" if groups["own"] else "parts only" if groups["part"] else \
                 "flubs or rehearsals only" if groups["bad"] else "never recorded"
        use, which = groups["full"] or groups["own"] or groups["part"] or groups["bad"], "no full take" if groups["full"] else "no take"
        flags, facts = [], []
        if rough and l.get("main", True) and T:
            p = picks.get(L)
            if not p: flags.append("not in the rough cut (no pick)")
            else:
                use, which = [t for t in T if t["take"] == p["take"] and t["src"] == p["src"]] or use, "the picked take doesn't"
        if use:
            text = l["text"]; said = [t.get("text", "") for t in use]; say = which + (" say" if "picked" in which else " says")
            sn, tn = numbers(text), [numbers(x) for x in said]
            for n in dict.fromkeys(sn):
                if not any(n in x for x in tn):
                    new = sorted({y for x in tn for y in x if y not in sn}); facts.append(f"{say} the number {n}" + (f" (they say {', '.join(new)})" if new else ""))
            extra = {y: [t["take"] for t, x in zip(use, tn) if y in x] for x in tn for y in x if y not in sn}
            if extra and not any("the number" in f for f in facts): facts.append("numbers not in the script: " + ", ".join(f"{y} (take {', '.join(map(str, k))})" for y, k in extra.items()))
            have = [{stem(w) for w in toks(x)} for x in said]
            gone = [n for n in dict.fromkeys(names(text)) if not any(spoken(n, x) for x in said)]
            if gone: facts.append(f"{say} the name {', '.join(gone)}")
            newn = {}
            for t, x in zip(use, said):
                for n in names(x):
                    if not spoken(n, script_names): newn.setdefault(n, []).append(t["take"])
            if newn: facts.append("names not in the script: " + ", ".join(f"{n} (take {', '.join(map(str, dict.fromkeys(k)))})" for n, k in newn.items()))
            cl = [w for w, s in dict.fromkeys(claims(text)) if not any(s in h for h in have)]
            if cl: facts.append(f"{say} these words about a number: {', '.join(cl)}")
            ever = {stem(w) for t in (use if rough else T) for w in toks(t.get("text", ""))}; run, runs = [], []
            for w, s in content(text) + [("", None)]:
                if s is not None and s not in ever: run.append(w)
                else:
                    if len(run) >= 3: runs.append(" ".join(run))
                    run = []
            if runs: flags.append(("the picked take leaves out: " if rough else "no take says: ") + "; ".join(f'"{r} ..."' for r in runs))
        res.append(dict(line=L, beat=l.get("beat", ""), title=title(l), script=l["text"], status=status, takes=len(T), facts=facts, flags=flags, hits=[],
                        said=[dict(take=t["take"], tag=tags.get(f"{L}|{t['take']}", ""), src=t["src"], at=t["start"], text=t.get("text", "")) for t in (use if rough else T)]))
    return res, by

def search(work, res, by):   # lines with no full take, in every transcript there is
    files = sorted(glob.glob(os.path.join(work, "words*", "*.json"))); docs = []
    for f in files:
        try: w = json.load(open(f))
        except ValueError: continue
        if isinstance(w, dict): w = w.get("words", [])
        w = [x for x in w if isinstance(x, dict) and "w" in x and "start" in x]
        docs.append((os.path.basename(f).replace(".words.json", "").replace(".json", ""), w, [stem(re.sub(r"[^\w']", "", x["w"])) for x in w]))
    cam = [d for d in docs if re.search(r"\.(mp4|mov|mxf|crm|r3d|braw|avi|mts|m4v)$", d[0], re.I)]
    df = {}
    for _, _, s in docs:
        for x in set(s): df[x] = df.get(x, 0) + 1
    every = [t for L in by for t in by[L]]; known = [{stem(w) for w in toks(t.get("text", ""))} for t in every]
    for r in res:
        if r["status"] == "full take": continue
        want = {x: 1.0 / (1 + df.get(x, 0)) ** 0.5 for _, x in content(r["script"])}; found = []
        parts = [p for p in ([low(x) for x in toks(q)] for q in re.split(r"(?<=[.!?])\s+", r["script"])) if len(p) > 2] or [[low(x) for x in toks(r["script"])]]
        tot = sum(want[y] for y in sorted(want)) or 1; span = max(int(len(toks(r["script"])) * 1.4), 5)
        for name, w, s in docs:
            best = []
            if len(want) <= 3:   # a short line: its words exactly, or every "wait" in the shoot would count
                t = [low(re.sub(r"[^\w'%$.,]", "", x["w"]).strip(".,")) for x in w]
                best = [(1.0, i, set(want)) for i in range(len(t)) if any(t[i:i + len(p)] == p for p in parts)]
            else:
                for i, x in enumerate(s):
                    if x not in want: continue
                    got = {y for y in s[i:i + span] if y in want}; sc = sum(want[y] for y in sorted(got)) / tot
                    if sc >= 0.6: best.append((sc, i, got))
            for sc, i, got in sorted(best, key=lambda b: (-b[0], b[1]))[:3]:
                a, b = w[i]["start"], w[min(i + span, len(w)) - 1]["end"] if "end" in w[0] else w[i]["start"]
                if any(t["src"] == name and t["start"] - 1 <= a <= t["end"] + 1 for t in every): continue   # a take we already have
                if len(want) > 3 and any(got <= k for k in known): continue   # the same take on another microphone, or nothing more than a take has
                found.append((round(sc, 2), name, round(a, 1), " ".join(x["w"].strip() for x in w[max(i - 3, 0):i + span]))); break
        r["hits"] = [dict(match=a, file=b, at=c, text=d) for a, b, c, d in sorted(found, reverse=True)[:4]]
    talk = []   # a whole section without a full take: what the crew said about it (a planned setup can mean a missing card)
    for beat in dict.fromkeys(r["beat"] for r in res):
        if not beat or any(r["status"] == "full take" for r in res if r["beat"] == beat): continue
        m = re.match(r"hook\s*(\d|[ab])?", beat.lower()); n = {"a": 1, "b": 2}.get(m.group(1) or "", m.group(1) or 1) if m else 0
        word = {1: "one first", 2: "two second", 3: "three third", 4: "four fourth"}.get(int(n), "").split() if m else []
        pats = ([["hook", word[0]], ["hook", str(n)], [word[1], "hook"]] if word else []) or [[low(x) for x in toks(beat)]]
        for name, w, _ in docs:
            t = [low(re.sub(r"[^\w']", "", x["w"])) for x in w]
            for i in range(len(t)):
                near = set(t[max(i - 6, 0):i + 7]) & PLAN if m and t[i] in ("hook", "hooks") else 0   # "get one of these alt hooks filmed"
                if any(t[i:i + len(p)] == p for p in pats) or near: talk.append(dict(section=beat, file=name, at=round(w[i]["start"], 1), text=" ".join(x["w"].strip() for x in w[max(i - 8, 0):i + 12])))
    return len(docs), len(cam), talk

TICK = 254016000000   # Premiere's time unit, per second
def timeline(prproj, seqs):   # what is really in those sequences, in the saved project: clips, silent ones, holes
    r = ET.parse(gzip.open(prproj)).getroot()
    I = {e.get("ObjectID"): e for e in r if e.get("ObjectID")}; U = {e.get("ObjectUID"): e for e in r if e.get("ObjectUID")}
    ref = lambda e: None if e is None else I.get(e.get("ObjectRef")) if e.get("ObjectRef") else U.get(e.get("ObjectURef"))
    sec = lambda e, t: int(e.findtext(".//" + t) or 0) / TICK
    clips, quiet, found = [], [], {}
    for seq in (e for e in r if e.tag == "Sequence"):
        name = seq.findtext("Name")
        if name not in seqs: continue
        found[name] = dict(id=seq.get("ObjectUID"), tick=1 / 24, w=1920, h=1080, tracks=0)
        for g in (ref(x) for x in seq.iter("Second")):
            if g is None or g.tag not in ("AudioTrackGroup", "VideoTrackGroup"): continue
            if g.tag[0] == "V":
                box = (g.findtext(".//FrameRect") or "0,0,1920,1080").split(","); found[name].update(tick=int(g.findtext(".//FrameRate") or TICK / 24) / TICK, w=int(box[2]), h=int(box[3]))
            for n, tr in enumerate((ref(t) for t in g.iter("Track")), 1):
                for x in tr.iter("TrackItem") if tr is not None else []:
                    it = ref(x); sc = ref(it.find(".//SubClip")) if it is not None else None
                    cl = ref(sc.find("Clip")) if sc is not None else None
                    if cl is None: continue   # a transition
                    src = ref(cl.find(".//Source")); med = ref(src.find(".//Media")) if src is not None else None
                    path = (med.findtext("FilePath") or "") if med is not None else ""
                    c = dict(sequence=name, track=g.tag[0] + str(n), start=sec(it, "Start"), end=sec(it, "End"), clip=sc.findtext("Name") or "", file=os.path.basename(path) if "/" in path else "", path=path, speed=float(cl.findtext(".//PlaybackSpeed") or 1),
                             src_in=sec(cl, "InPoint"), src_out=sec(cl, "OutPoint"), off=it.findtext(".//IsMuted") == "true", text=med is not None and "/" not in path and not src.find(".//SequenceSource"))
                    clips.append(c)
                    if c["track"][0] == "A":
                        parts = [ref(s) for s in cl.findall(".//SecondaryContentItem")]
                        if any(s is None or s.find("Content") is None or ref(s.find("Content")) is None for s in parts): quiet.append(dict(sequence=name, track=c["track"], at=round(c["start"], 2), clip=c["clip"]))
    return clips, quiet, found
def holes(clips, seqs):   # stretches where no track plays anything. A label hanging over one doesn't fill it; a title card inside it does
    out = []
    for q in seqs:
        mine = [c for c in clips if c["sequence"] == q and not c["off"]]
        def gaps(cs):
            end, g = 0, []
            for a, b in sorted((c["start"], c["end"]) for c in cs):
                if a - end > 0.02: g.append((end, a))
                end = max(end, b)
            return g
        real = [c for c in mine if not c["text"]]; g = gaps(real)
        cards = [c for c in mine if c["text"] and any(a - 0.02 <= c["start"] and c["end"] <= b + 0.02 for a, b in g)]
        out += [dict(sequence=q, start=round(a, 2), end=round(b, 2)) for a, b in (gaps(real + cards) if cards else g)]
    return out
def played(by, clips, seq):   # what plays, piece by piece, with the script lines in each one
    every = [t for L in by for t in by[L]]; stems = {os.path.splitext(t["src"])[0].lower(): t["src"] for t in every}
    mine = sorted((c for c in clips if c["sequence"] == seq and not c["off"] and not c["text"]), key=lambda c: (c["track"], c["start"])); pieces = []
    for c in mine:
        m = max((k for k in stems if c["file"].lower().startswith(k)), key=len, default=None)
        if not m: continue
        p = pieces[-1] if pieces else None   # a trimmed-out breath leaves two clips of the same version
        if p and p["track"] == c["track"] and p["src"] == stems[m] and abs(c["start"] - p["end"]) < 0.05 and -0.1 < c["src_in"] - p["use"][-1][1] < 3: p["use"].append((c["src_in"], c["src_out"])); p["end"] = c["end"]
        else: pieces.append(dict(track=c["track"], src=stems[m], start=c["start"], end=c["end"], use=[(c["src_in"], c["src_out"])]))
    shown, seen = {}, set()
    for p in pieces:
        for t in every:
            if t["src"] != p["src"] or sum(max(0, min(b, t["end"]) - max(a, t["start"])) for a, b in p["use"]) < 0.6 * (t["end"] - t["start"]): continue
            p["take"] = True; k = (t["line"], t["take"], t["src"], round(p["start"], 1))
            if k not in seen: seen.add(k); shown.setdefault(t["line"], []).append(dict(take=t["take"], at=p["start"], n=p))
    for p in pieces: p["lines"] = {L for L, v in shown.items() for x in v if x["n"] is p}
    covered = sorted((p["start"], p["end"]) for p in pieces if p.get("take"))
    extra = [c for c in mine if c["track"][0] == "V" and not any(a < c["end"] - 0.2 and b > c["start"] + 0.2 for a, b in covered)]
    return [p for p in pieces if p["lines"]], shown, extra
def versions(work, res, by, shown):   # the Best 3 as it plays: how often each script line is in it, long one-shots counted too
    if not shown: return None   # the sound on the timeline isn't named after the recordings in takes.json
    tags, rows = load(work, "take_tags.json", {}), []
    for r in res:
        v = sorted(shown.get(r["line"], []), key=lambda x: x["at"]); n = len(v)
        if n == 3 or (not n and not by.get(r["line"])): continue
        good = {(t["take"], t["src"]) for t in by.get(r["line"], []) if tags.get(f"{r['line']}|{t['take']}", "") not in BAD and not t.get("off_mic") and not t.get("part_feed")}
        whole = {(t["take"], t["src"]) for t in by.get(r["line"], []) if (t["take"], t["src"]) in good and tags.get(f"{r['line']}|{t['take']}") != "PART" and not (t.get("partial") and not tags.get(f"{r['line']}|{t['take']}"))}
        good = whole or good   # a part only counts when there is nothing better
        what = ", ".join(f"take {x['take']} at {clock(x['at'])}" + (" in a one-shot" if len(x["n"]["lines"]) > 1 else "") for x in v); left = len(good) - len({(x["take"], x["n"]["src"]) for x in v} & good)
        why = "" if n > 3 else "no usable take" if not good else f"only {plural(len(good), 'usable take')} exist{'s' if len(good) == 1 else ''}" if not left else ""
        rows.append(dict(line=r["line"], title=r["title"], n=n, what=what, why=why, left=left))
    return rows

STEPS = {10: "scrub", 12: "scrub", 14: "roughcut", 15: "roughcut"}   # steps_list.json: what each hand-over step needs
def gate(work, n):   # "" when step n may be marked done, else why not (steps.py asks)
    kind = STEPS.get(n)
    if not kind: return ""
    how = f'handover_check.py "{work}" <project.prproj> --{kind} "<sequence name>"'
    try: d = load(work, f"handover_{kind}.json")
    except ValueError: d = None
    if not d: return f"the hand-over check hasn't run. Run {how}"
    if not d.get("passed"): return f"the hand-over check didn't pass. Read what it lists, then run {how} again"
    for p in [d["prproj"]] + [os.path.join(work, x) for x in ("lines.json", "takes.json", "take_tags.json") + (("picks.json",) if kind == "roughcut" else ())]:
        if os.path.exists(p) and os.path.getmtime(p) > d["at"]: return f"{os.path.basename(p)} changed after the hand-over check. Run it again: {how}"
    if not os.path.exists(d["prproj"]): return f"the checked project isn't there any more: {d['prproj']}"
    return ""

def sig(r): return hashlib.md5(json.dumps([r["status"], r["facts"], r["flags"], r["said"], [[h["file"], h["at"]] for h in r["hits"]]], sort_keys=True).encode()).hexdigest()[:12]
def needs(r): return bool(r["facts"] or r["flags"] or r["hits"] or r["status"] not in ("full take", "never recorded"))
def save(p, d):
    with open(p + ".tmp", "w") as f: f.write(d if isinstance(d, str) else json.dumps(d, indent=1))
    os.replace(p + ".tmp", p)

def main(a):
    if len(a) < 3: sys.exit(USAGE)
    work = os.path.abspath(a[0]); NP = os.path.join(work, "handover_notes.json"); notes = load(work, "handover_notes.json", {})
    if a[1] == "note":
        if len(a) not in (4, 5) or len(a[3].strip()) < 8: sys.exit('note needs the line(s) and what was said, for example: note "L19,L30" "says hundreds of thousands, script says 100,000: client has to OK it"')
        if len(a) == 5 and len(a[4]) > 120: sys.exit(f"The words for the screen are {len(a[4])} characters. Keep them under 120: they sit under the picture.")
        last = [x for x in (load(work, f"handover_{k}.json") for k in ("scrub", "roughcut")) if x]
        if not last: sys.exit("Run the check first, then write notes for what it flags.")
        n = []
        for k in a[2].split(","):   # one note per thing: "L02*" is fine, "L*" would wave everything through unread
            hit = {num(r["line"].replace("BEST3 ", "")) for res in last for r in res["lines"] + res["extra"] if "*" in k and fnmatch.fnmatch(r["line"], k.strip())}
            if len(hit) > 1 or k.strip() == "*": sys.exit(f"{k.strip()} covers {len(hit)} different lines. Read them and note each one; a * is only for one line and its alts.")
        for res in last:
            for r in res["lines"] + res["extra"]:
                if (r in res["extra"] or needs(r)) and any(fnmatch.fnmatch(r["line"], k.strip()) for k in a[2].split(",")): notes[f"{res['kind']}|{r['line']}"] = dict(sig=r["sig"], note=a[3].strip(), screen=a[4].strip() if len(a) == 5 else ""); n.append(r["line"])
        if not n: sys.exit(f"Nothing to note for {a[2]}: not in the last check, or it needs no note.")
        save(NP, notes); print(f"noted: {', '.join(dict.fromkeys(n))}. Run the check again."); return
    kind = "scrub" if "--scrub" in a else "roughcut" if "--roughcut" in a else sys.exit(USAGE)
    prproj, seqs = os.path.abspath(a[1]), [x for x in a[2:] if not x.startswith("--")]
    if not seqs: sys.exit("Name the sequence(s) you are handing over.")
    if not os.path.exists(prproj): sys.exit(f"No project {prproj}")
    res, by = check_lines(work, kind == "roughcut"); docs, cams, talk = search(work, res, by); tl, bad, info = timeline(prproj, seqs); gone = [q for q in seqs if q not in info]
    clips, hole, best = sum(c["track"][0] == "A" for c in tl), holes(tl, seqs), [q for q in seqs if re.search(r"\bbest\b", q, re.I) and q not in gone] if kind == "scrub" else []
    extra, count3, plays = [], [], {q: played(by, tl, q) for q in info}
    def item(key, text): extra.append(dict(line=key, text=text, sig=hashlib.md5(text.encode()).hexdigest()[:12]))
    if talk: item("CREW", "The crew talked about a section with no full take (planned, filmed on a missing card, or dropped?):\n" + "\n".join(f"    {t['section']}: {t['file']} at {clock(t['at'])}: {t['text']}" for t in talk[:12]))
    short = [r for r in res if r["status"] != "full take"]
    if short and not cams: item("CAMERAS", f"{plural(len(short), 'line')} without a full take, and no camera sound has been transcribed to look for them. Transcribe the camera clips into work/words_cam, or say why not")
    for q in best:
        shown, shots = plays[q][1], [f"{c['file'] or c['clip']} at {clock(c['start'])}, {c['end'] - c['start']:.0f} seconds" for c in plays[q][2]]; rows = versions(work, res, by, shown)
        if rows is None: item("BEST3 COUNT", f"Couldn't match the sound in \"{q}\" to the takes, so nobody counted its versions. Count them by hand: at most 3 per line, long one-shots included, and say which lines have more or fewer"); continue
        count3.append((q, rows))
        for v in rows:
            if v["n"] > 3: item(f"BEST3 {v['line']}", f"{v['title']} is in the Best 3 {v['n']} times: {v['what']}. Take one out, or say why it stays")
            elif not v["why"]: item(f"BEST3 {v['line']}", f"{v['title']} is in the Best 3 {plural(v['n'], 'time')}" + (f" ({v['what']})" if v["what"] else "") + f", and {plural(v['left'], 'more usable take')} {'is' if v['left'] == 1 else 'are'} left out. Say why")
        if shots: item("BEST3 SHOTS", "In the Best 3 but not a take of any script line:\n" + "\n".join("    " + x for x in shots))
    item("CHOICES", "Tell the editor what you did that they didn't ask for: anything added, anything left out, any choice made for them in " + ", ".join(f'"{q}"' for q in seqs) + ". Write \"none\" only if that's true")
    extra[-1]["sig"] = hashlib.md5(json.dumps([[c["sequence"], c["track"], round(c["start"], 2), round(c["end"], 2), c["file"], round(c["src_in"], 2)] for c in tl if not c["text"]]).encode()).hexdigest()[:12]
    pics, dark, seen = [], [], picture_notes.load(work)   # blur and shake (picture_check.py): known in the scrub, settled in the rough cut
    if kind == "scrub":
        tags, every = load(work, "take_tags.json", {}), [t for L in by for t in by[L]]; todo = [t for t in every if picture_notes.worth(t, tags) and not picture_notes.of(seen, t)]
        if todo: item("PICTURE", (f"Blur and shake weren't checked on {plural(len(todo), 'take')} (" + ", ".join(f"{t['line']} take {t['take']}" for t in todo[:8]) + (" and more" if len(todo) > 8 else "") + ")" if seen else "Blur and shake weren't checked on any take") + f'. Run picture_check.py "{work}", build the labels again, or say why not')
        dark = [t for t in every if picture_notes.worth(t, tags) and picture_notes.worst(seen, t) > 0]
    else:
        for q in info:
            p, s = picture_notes.load(work, picture_notes.slug(q)), picture_notes.shots(tl, q, info[q]["tick"])
            if not s: continue
            how = f'picture_check.py "{work}" --sequence "{prproj}" "{q}"'
            if not p: pics.append(f"nobody checked {q} for blur and shake. Run {how}")
            elif p.get("sig") != picture_notes.sig(s): pics.append(f"the pictures in {q} changed after the blur and shake check. Run it again (it only looks at the new shots): {how}")
            elif not p.get("passed"): pics.append(f"the blur and shake check of {q} didn't pass. Run {how} and settle what it lists")
    open_ = []
    for r in res:
        r["sig"] = sig(r); n = notes.get(f"{kind}|{r['line']}"); r["note"] = n["note"] if n and n["sig"] == r["sig"] else ""
        if needs(r) and not r["note"]: open_.append(r)
    for e in extra:
        n = notes.get(f"{kind}|{e['line']}"); e["note"] = n["note"] if n and n["sig"] == e["sig"] else ""
    openx = [e for e in extra if not e["note"]]
    screen = {k.split("|", 1)[1]: n.get("screen") or "" for k, n in notes.items() if k.startswith(kind + "|")}; place, words = [], []
    if kind == "scrub":
        words = [r for r in res if r not in open_ and r["status"] == "full take" and (r["facts"] or r["flags"]) and not screen.get(r["line"])]
        for q in info:
            if 2 * len(plays[q][1]) < sum(bool(by.get(r["line"])) for r in res): continue   # b-roll and reactions: no script to compare with
            z = screen_notes.build(res, plays[q][0], dict(count3).get(q), screen, [c for c in plays[q][2]] if q in best else [], info[q]["w"], info[q]["h"], info[q]["tick"])
            have = [(c["clip"], round(c["start"] / info[q]["tick"]), round(c["end"] / info[q]["tick"]), int(c["track"][1:])) for c in tl if c["sequence"] == q and c["text"] and not c["off"]]
            own = [x for x in have if x[0] == "NOTE"]   # written by hand, no code in the name: the agent's own words count where they are
            miss = [x for x in z if not any(n == x["name"] and abs(s - x["start"]) < 2 and abs(e - x["end"]) < 2 for n, s, e, _ in have) and not any(s < x["end"] and e > x["start"] for _, s, e, _ in own)]
            stale = [x for x in have if x[0].startswith("NOTE ") and x[0] not in {y["name"] for y in z}]
            f = os.path.join(work, "handover_onscreen_" + re.sub(r"\W+", "_", q).strip("_") + ".json"); save(f, z)
            if own and miss: place.append(dict(sequence=q, missing=len(miss), old=0, command="", byhand=[f"{clock(x['start'] * info[q]['tick'])} " + " / ".join("".join(y[0] for y in l) for l in x["lines"]) for x in miss]))
            elif miss or stale:
                tr = next((x[3] for x in have if x[0].startswith("NOTE")), None) or max([int(c["track"][1:]) for c in tl if c["sequence"] == q and c["track"][0] == "V"] + [3]) + 1
                place.append(dict(sequence=q, missing=len(miss), old=len(stale), command=f'ppro_labels.py "{prproj}" {info[q]["id"]} "{f}" --track V{tr} --notes'))
    ok = not (open_ or openx or bad or gone or hole or place or words or pics) and clips > 0
    save(os.path.join(work, f"handover_{kind}.json"), dict(kind=kind, passed=ok, at=time.time(), prproj=prproj, sequences=seqs, lines=res, extra=extra, silent=bad, holes=hole, onscreen=place, searched=docs))
    # the list for the chat
    o, count = [], {}
    for r in res: count[r["status"]] = count.get(r["status"], 0) + 1
    o.append(f"Script lines and alts: {len(res)}. " + ", ".join(f"{v} {k}" for k, v in count.items()) + f". Searched {plural(docs, 'transcript')}, {cams} from cameras.")
    def block(head, rows):
        if rows: o.append("\n" + head); o.extend(rows)
    tell = lambda r: (f" {r['note']}" if r["note"] else "")
    block("Changed numbers, names or claims (the client has to OK these):", [f"- {r['title']}:{tell(r)} [{'; '.join(r['facts'])}]" for r in res if r["facts"]])
    for st, head in (("never recorded", "Never recorded:"), ("parts only", "Only parts, no full take:"), ("flubs or rehearsals only", "Only flubs or rehearsals:"), ("own words only", "Only in their own words:")):
        block(head, [f"- {r['title']}: \"{r['script']}\"{tell(r)}" for r in res if r["status"] == st])
    block("Parts of the script left out:" if kind == "roughcut" else "Parts of the script nobody said:", [f"- {r['title']}:{tell(r)} [{'; '.join(r['flags'])}]" for r in res if r["flags"]])
    N = {e["line"]: e["note"] for e in extra}
    for q, rows in count3:
        block(f"{q}: every line that isn't in it exactly 3 times:", [f"- {v['title']}: {v['n']}. " + (v["why"] or N.get(f"BEST3 {v['line']}") or "why is still open") + (f" [{v['what']}]" if v["n"] > 3 else "") for v in rows])
    block("Added, left out or chosen for you:", [f"- {e['note'] or 'still open'}" for e in extra if e["line"] in ("CHOICES", "BEST3 SHOTS", "BEST3 COUNT")])
    block("Also found:", [f"- {e['note'] or e['text']}" for e in extra if e["line"] in ("CREW", "CAMERAS", "PICTURE")])
    block("No camera is clean all the way through (blur, shake or a swing):", [f"- line {num(L)}, take{'s' * (len(z) > 1)} {', '.join(str(t['take']) for t in z)}" for L in by for z in [[t for t in dark if t["line"] == L]] if z])
    if kind == "roughcut" and not pics: o.append("\nBlur and shake: every shot checked.")
    o.append(f"\nSilent clips: " + (f"{len(bad)} of {clips}" if bad else f"none in {clips} audio clips") + f". Gaps: {len(hole) or 'none'} ({', '.join(seqs)}).")
    save(os.path.join(work, f"handover_{kind}.txt"), "\n".join(o) + "\n")
    if ok:
        print("\n".join(o)); print(f"\nPASSED. Put the list above in the chat with the hand-over (also in {os.path.join(work, f'handover_{kind}.txt')})."); return
    print(f"NOT READY TO HAND OVER: {plural(len(open_) + len(openx), 'thing')} to read, {plural(len(bad), 'silent clip')}, {plural(len(hole), 'gap')}" + (f", on-screen notes missing" if place or words else "") + (", the picture isn't checked" if pics else "") + ".\n")
    for s in gone: print(f"No sequence called \"{s}\" in the saved project. Save it in Premiere first, or check the name.")
    if not clips and not gone: print("No audio clips in those sequences: nothing was checked.")
    for b in bad: print(f"SILENT: {b['sequence']}, {b['track']} at {clock(b['at'])}, {b['clip']}. Put that piece in again with premiere_place_clip (node_id of the clip in the project, not a path), save, run this again.")
    for h in hole: print(f"GAP: {h['sequence']}, {clock(h['start'])} to {clock(h['end'])}, nothing plays. Close it with premiere_ripple_delete_ranges (a long label over it comes off first and goes back after), save, run this again.")
    for x in pics: print("PICTURE: " + x)
    if words: print("ON SCREEN: these need a few words of their own for the screen (the third part of the note, for example: he says \"hundreds of thousands\", the script says \"100,000\"; or \"-\" when the meaning is the same):\n    " + ", ".join(r["line"] for r in words))
    if place and not (open_ or openx or words):
        for x in place:
            if x.get("byhand"): print(f"ON SCREEN: {x['sequence']} has notes written by hand (named NOTE), so the tool leaves that track alone. Add these too, named NOTE:\n    " + "\n    ".join(x["byhand"])); continue
            print(f"ON SCREEN: {x['sequence']}: " + " and ".join(([f"{plural(x['missing'], 'note')} not in the sequence yet"] if x["missing"] else []) + ([f"{plural(x['old'], 'old note')} to replace"] if x["old"] else [])) + f". Read the words in the file, then: {x['command']}")
        print("Then run this again.")
    for r in open_:
        print(f"\n{r['line']}  {r['title']}  [{r['status']}]\n    script: {r['script']}")
        for f in r["facts"] + r["flags"]: print(f"    LOOK: {f}")
        for t in r["said"][:8]: print(f"    take {t['take']}{' ' + t['tag'] if t['tag'] else ''}: {t['text']}")
        if len(r["said"]) > 8: print(f"    and {len(r['said']) - 8} more takes")
        for h in r["hits"]: print(f"    FOUND in {h['file']} at {clock(h['at'])} ({h['match']:.0%}): {h['text']}")
    for e in openx: print(f"\n{e['line']}  {e['text']}")
    if open_ or openx: print(f'\nRead each one, then: handover_check.py "{work}" note "<line,line>" "<what was said and what it means>" ["<a few words for the screen>"]')
    sys.exit(1)

if __name__ == "__main__": main(sys.argv[1:])
