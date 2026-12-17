"""best3.py work_dir [N]   -> work/best3/: the Best 3 as unbroken runs first, single takes for the rest.
The editor always prefers one continuous shot, as long as the lines are right. A run is 2 or more script lines in a row
from one recording, with no flub, no restart and no crew talk inside. Each stretch of lines is one block, best run first
(up to N). Lines no run covers get their N best single takes: top3.json (top3.py) when it's there, else Astra's score.
work/best3/ is a work folder of its own (each block is one "line"), so the scrub tools build it as they are:
  build_scrub.py work/best3 <best3>.xml      cut_check.py work/best3 <best3>.xml --astra      ppro_markers.py work/best3 "<name>"
Runs are found in script order only. It is a first pick, not the last word: read best3/BEST3_PICKS.txt, change blocks by hand, then listen before handing over."""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # finds picture_notes.py under python -I too
import picture_notes
if len(sys.argv) < 2 or not os.path.isdir(sys.argv[1]): sys.exit(__doc__)
W = os.path.abspath(sys.argv[1]); N = int(sys.argv[2]) if len(sys.argv) > 2 else 3; D = os.path.join(W, "best3")
GAP, TALK, LOOSE = 5.0, 2, 6   # seconds and stray words allowed between two lines; how far under the line's best wording still counts as right
def J(n, default=None):
    p = os.path.join(W, n)
    if default is not None and not os.path.exists(p): return default
    return json.load(open(p))
LINES = J("lines.json"); TAKES = J("takes.json"); TAGS = J("take_tags.json", {}); FIX = J("cut_fixes.json", {}); TOP = J("top3.json", {}) if any("rank" in t for t in TAKES) else {}   # top3.py's order means something only after pick.py has ranked the takes
NOTES = J("listen.json", {}).get("lines", {}); CHECK = J("take_check.json", {}).get("takes", {})
INFO = {l["line"]: l for l in LINES}; order = [l["line"] for l in LINES]; main = [l["line"] for l in LINES if l.get("main", True)]
num = lambda L: L[1:].lstrip("0") or "0"
key = lambda t: f'{t["line"]}|{t["take"]}'
same = lambda t, i: len(i or []) >= 2 and i[0] == t["src"] and abs(i[1] - t["start"]) <= 0.05   # takes rebuilt since: the note is for another take
_w = {}
def words(src):
    if src not in _w: _w[src] = J(f"words/{src}.words.json", [])
    return _w[src]
def note(t):
    h = NOTES.get(t["line"], {}).get("takes", {}).get(str(t["take"]))
    return h if h and same(t, h.get("id")) else None
def usable(t, whole=True):   # whole: the line has to be all there (a run), a part is still shown on its own
    tag = TAGS.get(key(t), "")
    if tag in ("FLUB", "REHEARSAL", "LINE FEED", "NOT THIS LINE") or (whole and tag == "PART"): return False
    return not (t.get("off_mic") or t.get("part_feed") or t.get("rank", 0) < -500)
def doubt(t):   # Astra is sure it isn't a full take and nobody has settled it with a tag
    c = CHECK.get(key(t)) or {}
    return c.get("kind") if not TAGS.get(key(t)) and c.get("sure") and c.get("kind") not in (None, "take") and same(t, c.get("id")) else None
by = {}
for t in TAKES: by.setdefault(t["line"], []).append(t)
best = {L: max(t["score"] for t in ts) for L, ts in by.items()}
right = lambda t: usable(t) and (t["score"] >= best[t["line"]] - LOOSE or TAGS.get(key(t)) == "OWN WORDS")
PICTURE = picture_notes.load(W)   # picture_check.py: a take whose every camera is blurred or shaky counts for less
def value(t):   # 0 to 10
    h = note(t); return (h["score"] if h else t["score"] / 10) - 3 * picture_notes.worst(PICTURE, t)
def flows(a, b):
    if a["src"] != b["src"] or not -1.0 <= b["start"] - a["end"] < GAP: return False
    return sum(a["end"] + 0.05 <= w["start"] and w["end"] <= b["start"] - 0.05 for w in words(a["src"])) <= TALK
runs, used = [], set()
for i, L in enumerate(main):
    for t in sorted(by.get(L, []), key=lambda t: t["start"]):
        if not right(t) or (L, t["take"], t["src"]) in used: continue
        run = [t]
        for M in main[i + 1:]:
            nx = [x for x in by.get(M, []) if right(x) and flows(run[-1], x)]
            if not nx: break
            run.append(min(nx, key=lambda x: x["start"]))
        if len(run) > 1: runs.append(run); used |= {(x["line"], x["take"], x["src"]) for x in run}
mean = lambda r: sum(map(value, r)) / len(r)
spans = {}
for r in runs: spans.setdefault((r[0]["line"], r[-1]["line"]), []).append(r)
pos = {L: i for i, L in enumerate(order)}
covered = {t["line"] for r in runs for t in r}
blocks = [(pos[a], -len(rs[0]), "run", sorted(rs, key=lambda r: (bool([1 for t in r if doubt(t)]), -mean(r)))[:N]) for (a, _), rs in spans.items()]
for L in order:
    if L in covered or L not in by: continue
    ts = [t for t in by[L] if usable(t, whole=False)]
    if L in TOP: ids = [(k["take"], k["src"]) for k in TOP[L]]; ts = sorted((t for t in ts if (t["take"], t["src"]) in ids), key=lambda t: ids.index((t["take"], t["src"])))
    else: ts = sorted(ts, key=lambda t: (bool(doubt(t)), TAGS.get(key(t)) == "PART", -value(t), -t["score"]))
    if ts: blocks.append((pos[L], 0, "one", [[t] for t in ts[:N]]))
blocks.sort(key=lambda b: b[:2])

os.makedirs(D, exist_ok=True)
for n in ("words", "audio", "sources.json", "sync_a_ok.jsonl", "sync_b_ok.jsonl", "slates.json", "channels.json"):
    if os.path.exists(os.path.join(W, n)) and not os.path.lexists(os.path.join(D, n)): os.symlink(os.path.join(W, n), os.path.join(D, n))
lines, takes, tags, fix, lab, txt, shown, times, extra, pic = [], [], {}, {}, {}, [], set(), {}, set(), {}
for i, (_, _, kind, rs) in enumerate(blocks, 1):
    P = f"L{i:02d}"; a, b = rs[0][0]["line"], rs[0][-1]["line"]; info = INFO[a]
    title = f"LINES {num(a)} TO {num(b)}" if kind == "run" else f"LINE {num(a)}"
    said = " ".join(INFO[t["line"]]["text"] for t in rs[0])
    lines.append(dict(info, line=P, text=said, main=True)); txt.append(f"{info.get('beat', '')}, {title}")
    for r in rs:
        for t in r: times[t["line"]] = times.get(t["line"], 0) + 1
        if all(times[t["line"]] > N for t in r): extra.add(id(r))   # every line in it is in the Best 3 N times already
    opts = [r for r in rs if id(r) not in extra]
    for n, r in enumerate(rs, 1):
        s, e, src = r[0]["start"], r[-1]["end"], r[0]["src"]; shown |= {t["line"] for t in r}
        ws = r[0]["words"] if kind == "one" else [w for w in words(src) if w["start"] >= s - 0.02 and w["end"] <= e + 0.02]
        takes.append(dict(r[0], line=P, take=n, pos=n, start=s, end=e, script=said, words=ws,
                          text=r[0]["text"] if kind == "one" else " ".join(w["w"] for w in ws)))
        for c in {c for t in r for c in picture_notes.of(PICTURE, t)}:   # this piece's own picture notes: its takes' notes, in its own time
            z = [(t["start"] - s, picture_notes.of(PICTURE, t).get(c)) for t in r]; bad = [dict(b, kind="face" if b["kind"] == "maybe" else b["kind"], a=round(b["a"] + d, 2), b=round(b["b"] + d, 2)) for d, x in z if x for b in picture_notes.real(x)]
            pic.setdefault(f"{P}|{n}", {})[c] = dict(id=[src, s, e], dur=round(e - s, 2), bad=bad)
        f = {k: FIX[q][k] for k, q in (("in", f'{key(r[0])}|{src}'), ("out", f'{key(r[-1])}|{src}')) if k in FIX.get(q, {})}
        if f: fix[f"{P}|{n}|{src}"] = f
        if kind == "one" and TAGS.get(key(r[0])): tags[f"{P}|{n}"] = TAGS[key(r[0])]
        own = any(TAGS.get(key(t)) in ("OWN WORDS", "IMPROV") for t in r); ask = [f"line {num(t['line'])} {doubt(t).replace('_', ' ')}?" for t in r if doubt(t)]
        sub = ("CONTINUOUS   takes " if kind == "run" else "take ") + ", ".join(str(t["take"]) for t in r); hs = [note(t) for t in r]
        say = (f"Astra {mean(r):.0f}/10 on average" if kind == "run" else f"Astra {hs[0]['score']}/10: {hs[0]['note']}") if all(hs) else ""
        say = ". ".join(x.rstrip(".") for x in ("Check: " + ", ".join(ask) if ask else "", say) if x).replace("?. ", "? ")
        first = len(opts) > 1 and r is opts[0]
        opt = ([f"OPTION {opts.index(r) + 1} OF {len(opts)}" + ", CLAUDE'S PICK" * first] if len(opts) > 1 and id(r) not in extra else []) + ["ONE SHOT, NO CUTS"] * (kind == "run")   # no take numbers on screen: they change with every scene
        lab[f"{P}|{n}"] = dict(top=f"{info.get('beat', '')} - {title}".strip(" -"), sub=("\n" if first else "   ").join(opt), note=say, extra=id(r) in extra)
        txt.append(f"   {n}. {'EXTRA, ' * (id(r) in extra)}{sub.replace('CONTINUOUS   ', 'continuous, ')}, {e - s:.0f} seconds{', own words' if own else ''}. {say}".rstrip())
    txt.append("")
for r in runs:   # same recording, a longer pause or some talk between: the editor may want it as one piece
    for q in runs:
        gap = q[0]["start"] - r[-1]["end"]
        if q[0]["src"] == r[0]["src"] and 0 < gap < 20 and main.index(q[0]["line"]) == main.index(r[-1]["line"]) + 1:
            txt.append(f"NEARLY ONE PIECE: lines {num(r[0]['line'])} to {num(q[-1]['line'])}, {gap:.0f} seconds of pause or talk between line {num(r[-1]['line'])} take {r[-1]['take']} and line {num(q[0]['line'])} take {q[0]['take']}. Join them by hand if it plays well.")
none = [num(L) for L in order if L not in shown]
if none: txt.append("NO USABLE TAKE: line " + ", ".join(none))
count = {L: sum(t["line"] == L for b in blocks for r in b[3] for t in r) for L in order}; over = [f"line {num(L)} ({n} times)" for L, n in count.items() if n > N]
if over: txt.append(f"MORE THAN {N} VERSIONS, long one-shots counted: {', '.join(over)}. Take the weakest out, or tell the editor why it stays.")
for n, o in (("lines.json", lines), ("takes.json", takes), ("take_tags.json", tags), ("cut_fixes.json", fix), ("label_text.json", lab), *([("picture_check.json", dict(takes=pic))] if PICTURE else [])):
    json.dump(o, open(os.path.join(D, n), "w"), indent=1)
open(os.path.join(D, "BEST3_PICKS.txt"), "w").write("\n".join(["Continuous runs come first: one unbroken recording. The first piece in each block is the best.",
                                                               "Take numbers are the ones in the full scrub; the labels on screen say OPTION 1 OF 3 instead.", ""] + txt) + "\n")
print("\n".join(txt)); print(f"{len(blocks)} blocks, {len(takes)} pieces, {sum(len(b[3]) for b in blocks if b[2] == 'run')} continuous runs, {sum(t['end'] - t['start'] for t in takes) / 60:.1f} min -> {D}")
