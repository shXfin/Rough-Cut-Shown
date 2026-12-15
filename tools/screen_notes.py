# screen_notes.py: the hand-over findings as text in the scrub itself, under the picture. handover_check.py uses it.
# The editor works in the sequence, not in the chat, so what is extra, missing or different shows on the clip it is about.
#   EXTRA            a 4th version in the Best 3, or a shot that is no take
#   NOT RECORDED     an alt nobody said (on its main line), or a line or a whole section (on the first clip after it)
#   NO FULL TAKE     only parts, or only flubs and rehearsals
#   SCRIPT DIFFERS   the agent's own short words: handover_check.py work note "L19" "<for the chat>" "<for the screen>"
#   FEWER THAN 3     in the Best 3, and whether more takes exist
# One text graphic per run of clips with the same note, placed by ppro_labels.py on a track above the labels.
import difflib, hashlib, re

COL = {"EXTRA": "#FFE14D", "NOT RECORDED": "#FF7A7A", "NO FULL TAKE": "#FF7A7A", "SCRIPT DIFFERS": "#FFB26B", "FEWER THAN 3": "#FFFFFF"}
TEXT, ROOM = "#F0F0F0", 240   # characters one kind may take before it ends in "and 3 more"
num = lambda L: (re.match(r"L?0*(\w+)", L) or [L, L])[1]
name = lambda L: f"line {num(L)}" + (" alt " + L.split("ALT ", 1)[1] if "ALT " in L else "")
def nth(n): return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"
def join(x): return x[0] if len(x) == 1 else ", ".join(x[:-1]) + " and " + x[-1]
def short(s, n=8): w = s.split(); return " ".join(w[:n]).rstrip(".,;:!?") + ("..." if len(w) > n else "")
bare = lambda x: [re.sub(r"\W", "", w.lower()) for w in x]
def trim(w):   # no quote that ends on "in the"
    while len(w) > 2 and bare(w[-1:])[0] in ("a", "an", "the", "in", "on", "of", "to", "and", "or", "that", "with", "for", "at", "this", "my"): w = w[:-1]
    return " ".join(w).strip(".,;:!?")
def apart(alts, main):   # for each alt, the words that set it apart from its main line and from the other alts
    b, out = main.split(), []
    for alt in alts:
        a = alt.split(); ops = [o for o in difflib.SequenceMatcher(None, bare(b), bare(a), autojunk=False).get_opcodes() if o[0] != "equal"]
        has = lambda q: sum(" ".join(bare(q)) in " ".join(bare(x.split())) for x in alts)
        new = [(y - x, x, y) for _, _, _, x, y in ops if y > x and has(a[x:y]) <= max(1, len(alts) // 2)]; gone = [(y - x, x, y) for _, x, y, _, _ in ops if y - x > 1]
        if new:
            n, x, y = max(new, key=lambda r: (r[0], -r[1]))
            if n < 4: x, y = max(x - 2, 0), min(y + 3, len(a))
            t = f'"{trim(a[x:min(y, x + 8)])}"'
        elif gone: n, x, y = max(gone, key=lambda r: (r[0], -r[1])); t = f'without "{trim(b[x:min(y, x + 8)])}"'
        elif ops and any(y > x for _, _, _, x, y in ops): x, y = max(((x, y) for _, _, _, x, y in ops), key=lambda r: r[1] - r[0]); t = f'"{trim(a[max(x - 2, 0):min(y + 3, x + 8, len(a))])}"'
        else: t = f'"{short(alt)}"'
        if t not in out: out.append(t)
    return out
def capped(bits, sep="; "):
    out = []
    for i, b in enumerate(bits):
        if out and len(sep.join(out + [b])) > ROOM: return sep.join(out) + f" and {len(bits) - i} more"
        out.append(b)
    return sep.join(out)

def build(res, pieces, rows, screen, shots, w=1920, h=1080, tick=1 / 24):
    """res: every script line with its status; pieces: what plays, each with its lines; rows: the Best 3 count, None in a full scrub"""
    said = lambda L, auto: f"{name(L)}: {screen[L]}" if screen.get(L) else auto
    order = [r["line"] for r in res]; R = {r["line"]: r for r in res}; here = {L for p in pieces for L in p["lines"]}
    none = lambda r: r["line"] not in here and r["status"] in ("never recorded", "flubs or rehearsals only")
    mains = {num(L): L for L in reversed(order) if "ALT" not in L}; on = {}   # line -> [(kind, text)]
    put = lambda L, kind, text: on.setdefault(L, []).append((kind, text))
    after = lambda i: next((L for L in order[i:] if L in here), None) or next((L for L in reversed(order[:i]) if L in here), None)
    beats = {}
    for r in res: beats.setdefault(r["beat"], []).append(r)
    whole = {b for b, rs in beats.items() if b and all(none(r) for r in rs)}; alts, away = {}, {}
    for i, r in enumerate(res):
        L = r["line"]
        if r["beat"] in whole:
            if r is beats[r["beat"]][0] and after(i): away.setdefault((after(i), "before" if order.index(after(i)) > i else "after"), []).append(r["beat"])
        elif none(r):
            m = mains.get(num(L)); m = m if m in here and m != L else None
            if r["status"] != "never recorded": put(m or after(i), "NO FULL TAKE", said(L, f'{name(L)}, only flubs or rehearsals: "{short(r["script"])}"'))
            elif m: alts.setdefault(m, []).append(r["script"])
            elif after(i): put(after(i), "NOT RECORDED", f'{name(L)} "{short(r["script"])}"')
        elif L in here:
            if screen.get(L) == "-": pass   # read, and the same meaning
            elif r["status"] == "parts only": put(L, "NO FULL TAKE", said(L, f"{name(L)} only exists in parts"))
            elif r["status"] == "flubs or rehearsals only": put(L, "NO FULL TAKE", said(L, f"{name(L)} only exists as flubs or rehearsals"))
            elif r["status"] == "own words only": put(L, "SCRIPT DIFFERS", said(L, f"{name(L)} is only in their own words"))
            elif r["facts"] or r["flags"]: put(L, "SCRIPT DIFFERS", said(L, f"{name(L)}: still to be read"))
        elif rows is None: put(after(i), "NO FULL TAKE" if r["status"] != "full take" else "FEWER THAN 3", f"{name(L)} has takes but isn't in this sequence")
    for m, q in alts.items(): put(m, "NOT RECORDED", f"{name(m)} alt{'s' if len(q) > 1 else ''} {capped(apart(q, R[m]['script']), ', ')}")
    for (L, side), q in away.items(): on.setdefault(L, []).insert(0, ("NOT RECORDED", f"all of {join(q)}, which comes {side} this in the script"))
    few, times, out = {}, {}, []
    for v in rows or []:
        if v["n"] == 0 and v["left"] and order: put(after(order.index(v["line"])), "FEWER THAN 3", f"{name(v['line'])} isn't in the Best 3, {v['left']} usable take{'s are' if v['left'] > 1 else ' is'} in the full scrub")
        elif 0 < v["n"] < 3: few[v["line"]] = v
    for p in sorted(pieces + [dict(s, lines=set(), shot=True) for s in shots], key=lambda p: p["start"]):
        kinds = {k: [] for k in COL}; small = {}
        if p.get("shot"): kinds["EXTRA"].append(screen.get("BEST3 SHOTS") or "not a take of any script line")
        for L in sorted(p["lines"], key=order.index):
            times[L] = times.get(L, 0) + 1
            if rows is not None and times[L] > 3: kinds["EXTRA"].append(f"a {nth(times[L])} version of {name(L)}" + (f", {screen[f'BEST3 {L}']}" if screen.get(f"BEST3 {L}") else ""))
            for k, t in on.get(L, []):
                if t not in kinds[k]: kinds[k].append(t)
            if L in few: v = few[L]; small.setdefault((v["n"], v["left"] > 0), []).append(L)
        if kinds["EXTRA"]: kinds["NOT RECORDED"] = []; small = {}   # said on the first three already
        for (n, left), Ls in small.items():
            who = name(Ls[0]) if len(Ls) == 1 else "lines " + join([name(L)[5:] for L in Ls])
            kinds["FEWER THAN 3"].append(f"{n} version{'s' * (n > 1)} of {who} here, " + ("more usable takes are in the full scrub" if left else "no other usable take was recorded"))
        rowsout = [(k, capped(v)) for k, v in kinds.items() if v]
        if not rowsout: continue
        a, b = round(p["start"] / tick), round(p["end"] / tick)
        if out and out[-1]["k"] == rowsout and 0 <= a - out[-1]["end"] <= 1: out[-1]["end"] = b; continue
        out.append(dict(k=rowsout, start=a, end=b))
    for o in out:
        ks = o.pop("k"); o.update(name=f"NOTE {ks[0][0]} " + hashlib.md5(repr(ks).encode()).hexdigest()[:6], x=w // 2, y=round(h * 875 / 1080), size=34, width=w - 220, track=0, lines=[[[k + ":  ", COL[k]], [t, TEXT]] for k, t in ks])
    return out
